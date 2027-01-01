import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { callAI } from "@/lib/ai";

const MAX_POSTINGS = 8;

const matchInput = z.object({
  text: z.string().trim().min(80, "Paste at least one full job posting."),
  licenseKey: z.string(),
});

export interface SectionMatch {
  section: string;
  score: number;
  evidence: string[];
  gap: string | null;
}

export interface PostingMatch {
  index: number;
  title: string;
  company: string | null;
  overall: number;
  sections: SectionMatch[];
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
}

// Postings are pasted one after another; a line of three or more dashes is the
// documented separator, with a blank-line fallback for very short pastes.
export function splitPostings(text: string): string[] {
  return splitPostingsDetailed(text).postings;
}

// Also reports how many usable postings fell past the cap, so the UI can
// say so instead of silently comparing only the first MAX_POSTINGS.
export function splitPostingsDetailed(text: string): { postings: string[]; dropped: number } {
  const parts = text
    .split(/^\s*-{3,}\s*$/m)
    .map((p) => p.trim())
    .filter((p) => p.length >= 60);
  const all =
    parts.length > 1
      ? parts
      : text
          .split(/\n\s*\n\s*\n+/)
          .map((p) => p.trim())
          .filter((p) => p.length >= 60);
  return {
    postings: all.slice(0, MAX_POSTINGS),
    dropped: Math.max(0, all.length - MAX_POSTINGS),
  };
}

// The model's "index" labels each result column and is the React key in
// the comparison table, so it cannot be trusted as-is: a duplicate,
// fractional, or out-of-range value collides keys and mislabels postings
// ("Posting 99" for the second paste). Keep a valid unique index, and
// reassign the rest to their row position when free, else the smallest
// unused slot.
export function normalizePostingIndexes(raw: unknown[], count: number): number[] {
  const used = new Set<number>();
  const result = raw.map((value) => {
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      value < count &&
      !used.has(value)
    ) {
      used.add(value);
      return value;
    }
    return -1;
  });
  return result.map((value, i) => {
    if (value >= 0) return value;
    let next = i < count && !used.has(i) ? i : 0;
    while (used.has(next)) next += 1;
    used.add(next);
    return next;
  });
}

export function buildSections(parsed: Record<string, unknown>, rawText: string) {
  const sections: { name: string; content: string }[] = [];
  const summary = typeof parsed["summary"] === "string" ? parsed["summary"] : "";
  if (summary.trim()) sections.push({ name: "Summary", content: summary });

  const skills = strings(parsed["skills"]).concat(strings(parsed["keywords"]));
  if (skills.length) sections.push({ name: "Skills", content: [...new Set(skills)].join(", ") });

  const titles = strings(parsed["titles"]);
  if (titles.length) sections.push({ name: "Experience & titles", content: titles.join("\n") });

  const achievements = strings(parsed["achievements"]);
  if (achievements.length)
    sections.push({ name: "Achievements", content: achievements.join("\n") });

  // Stored parsed_json is model output: entries can be null or carry
  // non-string fields, which used to crash the compare (null entry) or
  // render "[object Object]". Keep only plain-object entries and
  // string/number fields.
  const education = Array.isArray(parsed["education"])
    ? (parsed["education"] as unknown[])
        .filter(
          (e): e is Record<string, unknown> => !!e && typeof e === "object" && !Array.isArray(e),
        )
        .map((e) =>
          [e["degree"], e["school"], e["year"]]
            .filter(
              (v): v is string | number =>
                (typeof v === "string" && !!v.trim()) ||
                (typeof v === "number" && Number.isFinite(v)),
            )
            .join(" · "),
        )
        .filter(Boolean)
    : [];
  if (education.length) sections.push({ name: "Education", content: education.join("\n") });

  if (!sections.length) sections.push({ name: "Resume", content: rawText.slice(0, 6000) });
  return sections;
}

export const matchPostings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => matchInput.parse(input))
  .handler(async ({ data, context }) => {
    const { requireValidLicense } = await import("@/lib/license.server");
    await requireValidLicense(data.licenseKey);
    const { postings, dropped } = splitPostingsDetailed(data.text);
    if (!postings.length) throw new Error("Could not read any postings from that text.");

    const { data: resume, error } = await context.supabase
      .from("resumes")
      .select("raw_text, parsed_json")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!resume) throw new Error("Upload your resume first, then search postings.");

    const sections = buildSections(
      (resume.parsed_json ?? {}) as Record<string, unknown>,
      resume.raw_text,
    );

    const system = `You compare a candidate's resume, section by section, against several job postings.
Score how well EACH resume section supports EACH posting (0-100). Never invent facts.
Return ONLY JSON:
{"postings":[{"index": number, "title": string, "company": string | null, "overall": number,
"sections":[{"section": string, "score": number, "evidence": string[], "gap": string | null}]}]}
"index" is the posting's zero-based order as given. "section" must exactly match a provided
section name, and every posting must include every section. "evidence" holds up to 3 short
phrases quoted or paraphrased from that resume section that the posting asks for.
"gap" is one short phrase the posting wants but the section lacks, or null.`;

    const user = `RESUME SECTIONS:
${sections.map((s) => `### ${s.name}\n${s.content.slice(0, 4000)}`).join("\n\n")}

JOB POSTINGS:
${postings.map((p, i) => `### POSTING ${i}\n${p.slice(0, 6000)}`).join("\n\n")}`;

    const parsed = await callAI(context.supabase, context.userId, system, user, {
      bucket: "match-postings",
      limit: 15,
      windowMinutes: 60,
    });

    const clamp = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;

    const rows = Array.isArray(parsed["postings"]) ? (parsed["postings"] as unknown[]) : [];
    // Never more results than postings actually sent: extra model rows
    // would render as phantom columns with no posting behind them.
    const keptRows = rows.slice(0, postings.length);
    const indexes = normalizePostingIndexes(
      keptRows.map((row) => ((row ?? {}) as Record<string, unknown>)["index"]),
      postings.length,
    );
    const results: PostingMatch[] = keptRows.map((row, i) => {
      const r = (row ?? {}) as Record<string, unknown>;
      const idx = indexes[i] ?? i;
      const secRows = Array.isArray(r["sections"]) ? (r["sections"] as unknown[]) : [];
      const byName = new Map<string, SectionMatch>();
      for (const s of secRows) {
        const sr = (s ?? {}) as Record<string, unknown>;
        const name = typeof sr["section"] === "string" ? sr["section"] : "";
        if (!name) continue;
        byName.set(name, {
          section: name,
          score: clamp(sr["score"]),
          evidence: strings(sr["evidence"]).slice(0, 3),
          gap: typeof sr["gap"] === "string" && sr["gap"].trim() ? sr["gap"].trim() : null,
        });
      }
      const orderedSections = sections.map(
        (s) => byName.get(s.name) ?? { section: s.name, score: 0, evidence: [], gap: null },
      );
      const overall =
        typeof r["overall"] === "number"
          ? clamp(r["overall"])
          : Math.round(
              orderedSections.reduce((a, s) => a + s.score, 0) / (orderedSections.length || 1),
            );
      return {
        index: idx,
        title:
          typeof r["title"] === "string" && r["title"].trim()
            ? r["title"].trim()
            : `Posting ${idx + 1}`,
        company:
          typeof r["company"] === "string" && r["company"].trim() ? r["company"].trim() : null,
        overall,
        sections: orderedSections,
      };
    });

    return {
      sections: sections.map((s) => s.name),
      postings: results,
      count: postings.length,
      dropped,
    };
  });
