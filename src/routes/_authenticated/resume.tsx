import { createFileRoute } from "@tanstack/react-router";
import { Children, cloneElement, isValidElement, useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  getLatestResume,
  parseResume,
  RESUME_TEXT_MAX,
  saveParsedResume,
} from "@/lib/resume.functions";
import { extractPdfText } from "@/lib/pdf-text";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { ResumeReview } from "@/components/resume/ResumeReview";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { Upload, Sparkles, Loader2, X } from "lucide-react";

export const Route = createFileRoute("/_authenticated/resume")({
  head: () => ({
    meta: [
      { title: "Your Resume — JobLanded" },
      {
        name: "description",
        content:
          "Upload a PDF or paste your resume text, then review and edit the skills, titles and experience we extracted.",
      },
      { property: "og:title", content: "Your Resume — JobLanded" },
      {
        property: "og:description",
        content: "Upload, parse and review your structured resume profile.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ResumePage,
});

// Generous for a resume (even a heavily-formatted one rarely exceeds a
// couple MB), but caps how much a single upload can force the browser tab
// to hold in memory and run through pdf.js before we know it's readable.
const MAX_RESUME_FILE_BYTES = 8_000_000;

type Education = { school?: string; degree?: string; year?: string | null };
type Parsed = {
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  location?: string | null;
  skills?: string[];
  titles?: string[];
  years_experience?: number | null;
  education?: Education[];
  achievements?: string[];
  keywords?: string[];
  summary?: string;
};

// parsed_json is raw model output stored verbatim, so its shape can drift
// (skills as a comma string, education as null entries, ...). The form
// below calls .join/.map/.trim on these fields, so a malformed latest row
// would crash the page on every visit with no way to re-parse out of it.
// Coerce each known field to the shape the form expects; unknown fields
// pass through untouched so a save doesn't drop them.
function normalizeParsed(raw: unknown): Parsed {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const p = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const list = (v: unknown, separator: RegExp): string[] =>
    Array.isArray(v)
      ? v.filter((s): s is string => typeof s === "string")
      : typeof v === "string"
        ? v
            .split(separator)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
  const years =
    typeof p["years_experience"] === "number" && Number.isFinite(p["years_experience"])
      ? p["years_experience"]
      : typeof p["years_experience"] === "string" && p["years_experience"].trim()
        ? Number(p["years_experience"])
        : null;
  const { summary: rawSummary, ...rest } = p;
  return {
    ...rest,
    full_name: str(p["full_name"]),
    email: str(p["email"]),
    phone: str(p["phone"]),
    location: str(p["location"]),
    skills: list(p["skills"], /,/),
    titles: list(p["titles"], /,/),
    years_experience: years !== null && Number.isFinite(years) ? years : null,
    education: Array.isArray(p["education"])
      ? p["education"]
          .filter((ed): ed is Record<string, unknown> => !!ed && typeof ed === "object")
          .map((ed) => ({
            ...(typeof ed["school"] === "string" ? { school: ed["school"] } : {}),
            ...(typeof ed["degree"] === "string" ? { degree: ed["degree"] } : {}),
            year:
              typeof ed["year"] === "string" || typeof ed["year"] === "number"
                ? String(ed["year"])
                : null,
          }))
      : [],
    achievements: list(p["achievements"], /\n/),
    keywords: list(p["keywords"], /,/),
    ...(typeof rawSummary === "string" ? { summary: rawSummary } : {}),
  };
}

function ResumePage() {
  const queryClient = useQueryClient();
  const fetchResume = useServerFn(getLatestResume);
  const runParse = useServerFn(parseResume);
  const runSave = useServerFn(saveParsedResume);
  const fileRef = useRef<HTMLInputElement>(null);
  // Id of the resume row the form was last hydrated from. Background
  // refetches (window-focus, reconnect — QueryClient defaults) return a
  // fresh object for the same row; re-hydrating on those would silently
  // wipe unsaved profile edits and disarm the beforeunload guard.
  const loadedId = useRef<string | null>(null);

  const [rawText, setRawText] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [draft, setDraft] = useState<Parsed | null>(null);
  const [resumeId, setResumeId] = useState<string | null>(null);
  // JSON.stringify(draft) as of the last load/parse/save; used to detect
  // unsaved profile edits. rawText is deliberately not covered — the form
  // already tells users raw-text edits need a re-parse, not a save.
  const [snapshot, setSnapshot] = useState<string | null>(null);
  // Raw text for the comma/line-separated list fields while editing. The
  // draft arrays are re-derived (trimmed, empties dropped) on each
  // keystroke, so binding the textareas straight to join(", ") ate the
  // separator the user just typed ("React," snapped back to "React").
  const [listText, setListText] = useState<
    Partial<Record<"skills" | "titles" | "keywords" | "achievements", string>>
  >({});

  const {
    data: resume,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["latest-resume"],
    queryFn: () => fetchResume(),
  });

  useEffect(() => {
    // Hydrate only when a different resume row loads. Same-id refetches
    // (background refetch of the row already on screen) must not touch the
    // form — the parse/save mutations already sync draft/snapshot locally
    // in their onSuccess handlers.
    if (resume && resume.id !== loadedId.current) {
      loadedId.current = resume.id;
      setResumeId(resume.id);
      const parsed = normalizeParsed(resume.parsed_json);
      setDraft(parsed);
      setSnapshot(JSON.stringify(parsed));
      setRawText((resume.raw_text ?? "").slice(0, RESUME_TEXT_MAX));
      setListText({});
    }
  }, [resume]);

  const isDirty = snapshot !== null && JSON.stringify(draft) !== snapshot;

  useEffect(() => {
    if (!isDirty) return;
    const guard = (e: BeforeUnloadEvent) => {
      // Both calls are needed: Chrome requires returnValue, Firefox
      // requires preventDefault, to actually show the browser's warning.
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [isDirty]);

  const parseMutation = useMutation({
    mutationFn: (text: string) => runParse({ data: { rawText: text } }),
    onSuccess: (row) => {
      // parseResume INSERTs a new row, so the invalidated refetch returns
      // a new id — without this, the hydrate effect would re-run and wipe
      // any profile edit made between parse success and the refetch.
      loadedId.current = row.id;
      setResumeId(row.id);
      const parsed = normalizeParsed(row.parsed_json);
      setDraft(parsed);
      setSnapshot(JSON.stringify(parsed));
      setListText({});
      void queryClient.invalidateQueries({ queryKey: ["latest-resume"] });
      toast.success("Resume parsed — review the details below.");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  // Re-parsing replaces the profile form wholesale, so unsaved edits need
  // an explicit go-ahead first instead of vanishing on parse success.
  const [pendingParse, setPendingParse] = useState<string | null>(null);
  function requestParse(text: string) {
    if (isDirty) setPendingParse(text);
    else parseMutation.mutate(text);
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const parsed = (draft ?? {}) as Record<string, unknown>;
      await runSave({ data: { id: resumeId!, parsed } });
      return parsed;
    },
    onSuccess: (parsed) => {
      setSnapshot(JSON.stringify(parsed));
      void queryClient.invalidateQueries({ queryKey: ["latest-resume"] });
      toast.success("Profile saved.");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  // The server stores whatever is typed, so catch a typoed address here before
  // it lands in tailored resumes and PDFs. Same check the account page uses.
  function handleSave() {
    const email = (draft?.email ?? "").trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error("That doesn't look like an email address — check it and try again.");
      return;
    }
    saveMutation.mutate();
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_RESUME_FILE_BYTES) {
      toast.error(
        `That file is too large (${(file.size / 1_000_000).toFixed(1)} MB). Resumes should be under ${MAX_RESUME_FILE_BYTES / 1_000_000} MB — try exporting a smaller PDF or paste the text instead.`,
      );
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    // The accept attribute is bypassable via the picker's "All files" option,
    // so a .docx (a zip archive) would otherwise feed binary text into the parser.
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith(".pdf") && !lowerName.endsWith(".txt") && !lowerName.endsWith(".md")) {
      toast.error("Word files aren't supported yet — export as PDF or paste the text instead.");
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setExtracting(true);
    try {
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      const extracted = isPdf ? await extractPdfText(file) : await file.text();
      if (extracted.trim().length < 30)
        throw new Error("Couldn't read enough text from that file.");
      // The parser only reads the first RESUME_TEXT_MAX characters; keep
      // the form (and the stored row) to that instead of holding a
      // multi-MB text file whole.
      const text = extracted.slice(0, RESUME_TEXT_MAX);
      if (text.length < extracted.length)
        toast.info(
          `That file had more text than a resume needs — using the first ${RESUME_TEXT_MAX.toLocaleString()} characters.`,
        );
      setRawText(text);
      if (isPdf) {
        requestParse(text);
      } else {
        toast.success("Text extracted — now parse it.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not read that file");
    } finally {
      setExtracting(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function update<K extends keyof Parsed>(key: K, value: Parsed[K]) {
    setDraft((d) => ({ ...(d ?? {}), [key]: value }));
  }

  const listValue = (v?: string[]) => (v ?? []).join(", ");
  const editList = (key: "skills" | "titles" | "keywords", text: string) => {
    setListText((t) => ({ ...t, [key]: text }));
    update(key, toList(text));
  };
  const toList = (v: string) =>
    v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  return (
    <div className="space-y-8">
      <AlertDialog
        open={pendingParse !== null}
        onOpenChange={(open) => {
          if (!open) setPendingParse(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your unsaved profile edits?</AlertDialogTitle>
            <AlertDialogDescription>
              You have profile changes that haven't been saved. Parsing again rebuilds the profile
              from the resume text and discards those edits. Save changes first if you want to keep
              them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingParse !== null) parseMutation.mutate(pendingParse);
                setPendingParse(null);
              }}
            >
              Parse and discard edits
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div>
        <h1 className="text-3xl font-semibold">Your resume</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Upload a PDF or paste the text. We extract a structured profile you can edit.
        </p>
      </div>

      <ResumeReview
        resumeId={resumeId}
        hasResume={Boolean(draft && resumeId)}
        onUseSummary={(s) => {
          update("summary", s);
          document
            .getElementById("resume-summary")
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }}
      />

      <section className="panel space-y-4 p-6">
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.txt,.md"
            className="hidden"
            onChange={onFile}
          />
          <Hint tip="Upload a PDF, TXT or Markdown file — we pull the text out automatically.">
            <Button
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={extracting}
            >
              {extracting ? (
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <Upload aria-hidden="true" className="size-4" />
              )}
              Upload file
            </Button>
          </Hint>
          <span className="text-sm text-muted-foreground">or paste the text below</span>
        </div>

        {draft ? (
          <details className="rounded-md border border-border/60 p-3">
            <summary className="cursor-pointer text-sm text-muted-foreground">
              View extracted text
            </summary>
            <div className="mt-3 space-y-3">
              <Textarea
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Paste your resume text here…"
                aria-label="Resume text"
                maxLength={RESUME_TEXT_MAX}
                className="min-h-56 text-sm leading-relaxed"
              />
              <p className="text-xs text-muted-foreground">
                Edits here take effect when you re-parse below — Save changes saves the profile
                fields, not this text.
              </p>
              <Hint tip="Reads your resume text and builds the structured profile used for matching.">
                <Button
                  onClick={() => requestParse(rawText)}
                  disabled={parseMutation.isPending || rawText.trim().length < 30}
                >
                  {parseMutation.isPending ? (
                    <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                  ) : (
                    <Sparkles aria-hidden="true" className="size-4" />
                  )}
                  {parseMutation.isPending ? "Parsing…" : "Parse resume again"}
                </Button>
              </Hint>
              {rawText.trim().length < 30 && !parseMutation.isPending && (
                <p className="text-xs text-muted-foreground">
                  {30 - rawText.trim().length} more characters needed — paste your full resume text
                  to parse.
                </p>
              )}
            </div>
          </details>
        ) : (
          <>
            <Textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Paste your resume text here…"
              aria-label="Resume text"
              maxLength={RESUME_TEXT_MAX}
              className="min-h-56 text-sm leading-relaxed"
            />

            <Hint tip="Reads your resume text and builds the structured profile used for matching.">
              <Button
                onClick={() => requestParse(rawText)}
                disabled={parseMutation.isPending || rawText.trim().length < 30}
              >
                {parseMutation.isPending ? (
                  <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                ) : (
                  <Sparkles aria-hidden="true" className="size-4" />
                )}
                {parseMutation.isPending ? "Parsing…" : "Parse resume"}
              </Button>
            </Hint>
            {rawText.trim().length < 30 && !parseMutation.isPending && (
              <p className="text-xs text-muted-foreground">
                {30 - rawText.trim().length} more characters needed — paste your full resume text to
                parse.
              </p>
            )}
          </>
        )}
      </section>

      {isError && (
        <div className="panel flex flex-wrap items-center gap-3 p-6">
          <p className="text-sm text-muted-foreground">
            We could not load your resume profile. Your connection may have dropped.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            Try again
          </Button>
        </div>
      )}

      {isLoading && (
        <p className="text-sm text-muted-foreground" role="status">
          Loading your profile…
        </p>
      )}

      {draft && resumeId && (
        // Disabled while a re-parse is in flight: parse success replaces the
        // draft wholesale, so edits typed during the wait would vanish.
        <fieldset disabled={parseMutation.isPending} className="panel min-w-0 space-y-6 p-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-xl font-semibold">Review your profile</h2>
            <div className="flex items-center gap-3">
              {isDirty && (
                <span className="text-xs text-muted-foreground" aria-live="polite">
                  Unsaved changes
                </span>
              )}
              <Button onClick={handleSave} disabled={saveMutation.isPending}>
                {saveMutation.isPending ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name">
              <Input
                type="text"
                autoComplete="name"
                value={draft.full_name ?? ""}
                onChange={(e) => update("full_name", e.target.value)}
              />
            </Field>
            <Field label="Years of experience">
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                value={draft.years_experience ?? ""}
                onChange={(e) => {
                  const n = e.target.value === "" ? null : Number(e.target.value);
                  if (n !== null && !Number.isFinite(n)) {
                    // "e" or an out-of-range exponent parses to NaN/Infinity,
                    // which would serialize to null on save with no feedback.
                    // Only toast on the transition in, so typing more digits
                    // doesn't spam toasts.
                    if (draft.years_experience != null) {
                      toast.error("Years of experience needs a valid number.");
                    }
                    update("years_experience", null);
                    return;
                  }
                  if (n !== null && n < 0) {
                    // Explain the clear instead of silently blanking the field;
                    // only toast on the transition in, so typing more digits
                    // doesn't spam toasts.
                    if (draft.years_experience != null) {
                      toast.error("Years of experience can't be negative.");
                    }
                    update("years_experience", null);
                    return;
                  }
                  update("years_experience", n);
                }}
              />
            </Field>
            <Field label="Email">
              <Input
                type="email"
                inputMode="email"
                autoComplete="email"
                value={draft.email ?? ""}
                onChange={(e) => update("email", e.target.value)}
              />
            </Field>
            <Field label="Phone">
              <Input
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={draft.phone ?? ""}
                onChange={(e) => update("phone", e.target.value)}
              />
            </Field>
            <Field label="Location">
              <Input
                autoComplete="address-level2"
                value={draft.location ?? ""}
                onChange={(e) => update("location", e.target.value)}
                placeholder="City, State"
              />
              <p className="mt-1.5 text-xs text-muted-foreground">
                Used to find nearby job recommendations on the Jobs page.
              </p>
            </Field>
          </div>

          <div id="resume-summary">
            <Field label="Summary">
              <Textarea
                value={draft.summary ?? ""}
                onChange={(e) => update("summary", e.target.value)}
                className="min-h-24"
              />
            </Field>
          </div>

          <Field label="Skills (comma separated)">
            <Textarea
              value={listText.skills ?? listValue(draft.skills)}
              onChange={(e) => editList("skills", e.target.value)}
              className="min-h-20"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(draft.skills ?? []).slice(0, 24).map((s) => (
                <Badge key={s} variant="secondary">
                  {s}
                </Badge>
              ))}
              {(draft.skills ?? []).length > 24 && (
                <span className="text-xs text-muted-foreground">
                  +{(draft.skills ?? []).length - 24} more
                </span>
              )}
            </div>
          </Field>

          <Field label="Job titles held (comma separated)">
            <Textarea
              value={listText.titles ?? listValue(draft.titles)}
              onChange={(e) => editList("titles", e.target.value)}
              className="min-h-16"
            />
          </Field>

          <Field label="Key achievements (one per line)">
            <Textarea
              value={listText.achievements ?? (draft.achievements ?? []).join("\n")}
              onChange={(e) => {
                setListText((t) => ({ ...t, achievements: e.target.value }));
                update(
                  "achievements",
                  e.target.value.split("\n").filter((l) => l.trim()),
                );
              }}
              className="min-h-28"
            />
          </Field>

          <Field label="Education" group>
            <div className="space-y-2">
              {(draft.education ?? []).map((ed, i) => (
                <div key={i} className="flex items-start gap-2">
                  <div className="grid flex-1 gap-2 sm:grid-cols-3">
                    <Input
                      value={ed.school ?? ""}
                      aria-label={`Education row ${i + 1}: school`}
                      placeholder="School"
                      onChange={(e) => {
                        const next = [...(draft.education ?? [])];
                        next[i] = { ...next[i], school: e.target.value };
                        update("education", next);
                      }}
                    />
                    <Input
                      value={ed.degree ?? ""}
                      aria-label={`Education row ${i + 1}: degree`}
                      placeholder="Degree"
                      onChange={(e) => {
                        const next = [...(draft.education ?? [])];
                        next[i] = { ...next[i], degree: e.target.value };
                        update("education", next);
                      }}
                    />
                    <Input
                      value={ed.year ?? ""}
                      aria-label={`Education row ${i + 1}: year`}
                      placeholder="Year"
                      inputMode="numeric"
                      onChange={(e) => {
                        const next = [...(draft.education ?? [])];
                        next[i] = {
                          ...next[i],
                          year: e.target.value.replace(/[^0-9]/g, "").slice(0, 4),
                        };
                        update("education", next);
                      }}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove education row ${i + 1}`}
                    onClick={() =>
                      update(
                        "education",
                        (draft.education ?? []).filter((_, j) => j !== i),
                      )
                    }
                    className="mt-0.5 shrink-0"
                  >
                    <X aria-hidden="true" className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => update("education", [...(draft.education ?? []), {}])}
              >
                Add education
              </Button>
            </div>
          </Field>

          <Field label="Keywords (comma separated)">
            <Textarea
              value={listText.keywords ?? listValue(draft.keywords)}
              onChange={(e) => editList("keywords", e.target.value)}
              className="min-h-16"
            />
          </Field>

          <div className="flex justify-end pt-2">
            <Button onClick={handleSave} disabled={saveMutation.isPending}>
              {saveMutation.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

function Field({
  label,
  children,
  group = false,
}: {
  label: string;
  children: React.ReactNode;
  group?: boolean;
}) {
  const id = useId();
  if (group) {
    return (
      <fieldset className="min-w-0 space-y-2">
        <legend className="text-sm font-medium leading-none">{label}</legend>
        {children}
      </fieldset>
    );
  }
  const [first, ...rest] = Children.toArray(children);
  const control = isValidElement(first)
    ? cloneElement(first as React.ReactElement<{ id?: string }>, { id })
    : first;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {control}
      {rest}
    </div>
  );
}
