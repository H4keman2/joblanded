import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { ArrowLeft, Loader2, Layers, Sparkles, Trash2, Wand2 } from "lucide-react";
import {
  deleteDraft,
  generateDraft,
  getJob,
  listDrafts,
  listJobs,
  rankRoles,
} from "@/lib/jobs.functions";
import { DraftCard, Hint, type TailorDraft } from "@/components/tailor/DraftCard";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { ApplyPanel } from "@/components/jobs/ApplyPanel";
import { ProFeatureSection } from "@/components/ProFeatureSection";
import { usePro, toastProError } from "@/lib/pro-store";

export const Route = createFileRoute("/_authenticated/jobs/$jobId")({
  head: () => ({
    meta: [
      { title: "Tailor & compare — JobLanded" },
      {
        name: "description",
        content:
          "Run your resume against a saved job posting, generate tailored versions, and compare them with inline diff highlighting.",
      },
      { property: "og:title", content: "Tailor & compare — JobLanded" },
      {
        property: "og:description",
        content: "Generate and compare tailored resume versions for a real job posting.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: JobDetailPage,
});

type StoredDraft = { id: string; created_at: string; content: string };

// Same display rule as the Jobs list paySuffix: legacy rows can hold
// pay_min > pay_max, so sort the pair instead of printing "$150,000–$120,000".
function payLine(job: { pay_min?: number | null; pay_max?: number | null } | null | undefined) {
  if (!job) return "";
  const values = [job.pay_min, job.pay_max].filter((v): v is number => Boolean(v));
  if (!values.length) return "";
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  return `$${lo.toLocaleString()}${values.length > 1 && lo !== hi ? `–$${hi.toLocaleString()}` : ""}`;
}

function normalize(content: string): TailorDraft {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(content);
    // Legacy rows stored before the AI-reply object guard can hold "null"
    // (or an array/string); reading fields off null threw at render and
    // bricked the whole job page, delete-version button included. Render
    // those as an empty draft the user can delete instead.
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch {
    raw = {};
  }
  const s = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);
  const nn = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  const arr = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const ats = (raw["ats"] ?? {}) as Record<string, unknown>;
  const kw = (raw["keywords"] ?? {}) as Record<string, unknown>;
  const match = (raw["match"] ?? {}) as Record<string, unknown>;
  const insights = (raw["insights"] ?? {}) as Record<string, unknown>;
  return {
    angle: s(raw["angle"], "Tailored draft"),
    match: { score: n(match["score"]), note: s(match["note"]), before: nn(match["before"]) },
    resume: s(raw["resume"]),
    summary: s(raw["summary"]),
    cover: s(raw["cover"]),
    why: s(raw["why"]),
    insights: {
      strengths: arr(insights["strengths"]),
      gaps: arr(insights["gaps"]),
      suggestions: arr(insights["suggestions"]),
    },
    ats: { score: n(ats["score"]), note: s(ats["note"]), flags: arr(ats["flags"]) },
    keywords: {
      score: n(kw["score"]),
      note: s(kw["note"]),
      hits: arr(kw["hits"]),
      misses: arr(kw["misses"]),
    },
  };
}

function fileNameFor(jobTitle: string | undefined, versionLabel: string): string {
  const base = (jobTitle ?? "resume").trim() || "resume";
  const slug = `${base}-${versionLabel}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "tailored-resume";
}

function JobDetailPage() {
  const { jobId } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fetchJob = useServerFn(getJob);
  const fetchJobs = useServerFn(listJobs);
  const fetchDrafts = useServerFn(listDrafts);
  const fetchFits = useServerFn(rankRoles);
  const generate = useServerFn(generateDraft);
  const removeVersion = useServerFn(deleteDraft);
  const pro = usePro();

  const [selected, setSelected] = useState(0);
  const [compare, setCompare] = useState<number | null>(null);
  const [confirmedRole, setConfirmedRole] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const pickedManually = useRef(false);
  const autoSwitched = useRef(false);

  const job = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => fetchJob({ data: { id: jobId } }),
  });
  const roles = useQuery({ queryKey: ["jobs"], queryFn: () => fetchJobs() });
  const fits = useQuery({
    queryKey: ["role-fit", pro.key],
    queryFn: () => fetchFits({ data: { licenseKey: pro.key ?? "" } }),
    enabled: pro.isPro,
  });
  const drafts = useQuery({
    queryKey: ["drafts", jobId],
    queryFn: () => fetchDrafts({ data: { jobId } }) as Promise<StoredDraft[]>,
  });

  const versions = drafts.data ?? [];

  const fitById = useMemo(() => {
    const map = new Map<string, { fit: number | null; matched: string[] }>();
    for (const f of fits.data ?? []) map.set(f.id, { fit: f.fit, matched: f.matched });
    return map;
  }, [fits.data]);

  const roleOptions = useMemo(() => {
    // Archived postings stay out of the role picker unless the user opened one
    // directly, so the page they're on still renders.
    const list = (roles.data ?? [])
      .filter((r) => r.id === jobId || !r.archived_at)
      .map((r) => ({
        ...r,
        ...(fitById.get(r.id) ?? { fit: null, matched: [] }),
      }));
    return list.sort((a, b) => (b.fit ?? -1) - (a.fit ?? -1));
  }, [roles.data, fitById, jobId]);

  const bestMatch = roleOptions[0]?.fit != null ? roleOptions[0] : undefined;
  const runnerUpFit = roleOptions[1]?.fit ?? null;
  // High confidence = a strong fit that is also clearly ahead of the next role.
  const confident =
    !!bestMatch &&
    (bestMatch.fit ?? 0) >= 70 &&
    (runnerUpFit === null || (bestMatch.fit ?? 0) - runnerUpFit >= 10);

  // Preselect the best-matching role only when we're confident about it.
  useEffect(() => {
    if (autoSwitched.current || pickedManually.current) return;
    if (!bestMatch || bestMatch.id === jobId || !confident) return;
    if (!drafts.isSuccess || versions.length > 0) return;
    autoSwitched.current = true;
    toast.info(`Switched to your best match: ${bestMatch.title}`);
    void navigate({ to: "/jobs/$jobId", params: { jobId: bestMatch.id }, replace: true });
  }, [bestMatch, confident, jobId, drafts.isSuccess, versions.length, navigate]);

  // When confidence is low, ask the user to confirm the role before generating.
  const needsConfirm =
    !confident &&
    !fits.isError &&
    roleOptions.length > 1 &&
    confirmedRole !== jobId &&
    !pickedManually.current &&
    drafts.isSuccess &&
    versions.length === 0;

  const genAll = useMutation({
    mutationFn: async () => {
      const targets = roleOptions.filter((r) => r.id !== jobId);
      const failed: string[] = [];
      let done = 0;
      let firstError: Error | null = null;
      // One role failing must not strand the roles after it, so each generate is
      // reported on its own instead of aborting the whole run.
      for (const r of targets) {
        try {
          await generate({ data: { jobId: r.id, licenseKey: pro.key ?? "" } });
          await qc.invalidateQueries({ queryKey: ["drafts", r.id] });
          done += 1;
        } catch (err) {
          failed.push(r.title);
          firstError ??= err instanceof Error ? err : new Error("Couldn't tailor this role.");
        }
      }
      // Nothing worked: report it exactly as before through onError.
      if (targets.length > 0 && done === 0)
        throw firstError ?? new Error("Couldn't tailor these roles.");
      return { total: targets.length, done, failed };
    },
    onSuccess: ({ total, done, failed }) => {
      if (total === 0) {
        toast.info("Add more roles on the Jobs page to tailor several at once.");
        return;
      }
      if (failed.length === 0) {
        toast.success(`Tailored a new version for ${done} other role${done === 1 ? "" : "s"}`);
        return;
      }
      toast.success(`Tailored ${done} of ${total} roles`);
      const shown = failed.slice(0, 2);
      const extra = failed.length - shown.length;
      toast.error(
        `Couldn't tailor: ${shown.join(", ")}${extra > 0 ? ` + ${extra} more` : ""} — try them individually.`,
      );
    },
    onError: toastProError,
  });

  const gen = useMutation({
    mutationFn: (input: { optimizeFromId?: string }) =>
      generate({
        data: {
          jobId,
          licenseKey: pro.key ?? "",
          ...(input.optimizeFromId ? { optimizeFromId: input.optimizeFromId } : {}),
        },
      }),
    onSuccess: async (_res, input) => {
      // The version was generated — a failed refresh must not swallow the
      // success toast. Fall back to invalidating so the new version arrives
      // on the next render instead.
      let fresh: StoredDraft[];
      try {
        fresh = (await qc.fetchQuery({
          queryKey: ["drafts", jobId],
          queryFn: () => fetchDrafts({ data: { jobId } }) as Promise<StoredDraft[]>,
        })) as StoredDraft[];
      } catch {
        void qc.invalidateQueries({ queryKey: ["drafts", jobId] });
        toast.success(input.optimizeFromId ? "ATS-optimized version ready" : "New version ready");
        return;
      }
      const idx = input.optimizeFromId
        ? fresh.findIndex((d) => d.id === input.optimizeFromId)
        : fresh.length - 1;
      setSelected(idx >= 0 ? idx : Math.max(0, fresh.length - 1));
      setCompare(input.optimizeFromId ? fresh.length - 1 : null);
      toast.success(input.optimizeFromId ? "ATS-optimized version ready" : "New version ready");
    },
    onError: toastProError,
  });

  const deleteVersion = useMutation({
    mutationFn: (id: string) => removeVersion({ data: { id } }),
    onSuccess: (_r, id) => {
      // Keep the selection valid against the post-delete list: deleting the
      // selected version moves to the next one (or the new last), deleting
      // an earlier one shifts the indices down, and a deleted compare
      // target exits compare mode.
      const idx = versions.findIndex((v) => v.id === id);
      const newLength = versions.length - 1;
      setSelected((s) => {
        if (idx === -1) return s;
        if (idx < s) return Math.max(0, s - 1);
        if (idx === s) return Math.min(idx, Math.max(0, newLength - 1));
        return s;
      });
      setCompare((c) => {
        if (c === null || idx === -1) return c;
        if (c === idx) return null;
        if (c > idx) return c - 1;
        return c;
      });
      void qc.invalidateQueries({ queryKey: ["drafts", jobId] });
      toast.success("Version deleted");
    },
    onError: (e: Error) => toast.error(e.message || "Couldn't delete that version — try again."),
  });

  // A background refetch can return a shorter list (versions deleted
  // elsewhere), leaving the stored indices past the end — clamp them at
  // render so the page never claims "No tailored versions yet" while
  // versions exist. A dangling compare target exits compare mode instead
  // of clamping onto the selected version.
  const selectedIndex = Math.min(selected, Math.max(0, versions.length - 1));
  const compareIndex =
    compare === null ? null : Math.min(compare, Math.max(0, versions.length - 1));
  const safeCompare = compareIndex === selectedIndex ? null : compareIndex;
  const primaryEntry = versions[selectedIndex];
  const secondaryEntry = safeCompare === null ? undefined : versions[safeCompare];
  const primary = primaryEntry ? normalize(primaryEntry.content) : null;
  const secondary = secondaryEntry ? normalize(secondaryEntry.content) : null;
  const label = (i: number) => `v${i + 1}`;

  if (job.isError) {
    return (
      <div className="panel p-5 sm:p-8">
        <p className="text-sm text-muted-foreground">
          We couldn&apos;t load this posting. It may have been deleted.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button asChild size="sm">
            <Link to="/jobs">Back to jobs</Link>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void job.refetch()}
            disabled={job.isFetching}
          >
            Try again
          </Button>
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider>
      <div className="space-y-6">
        <div className="panel p-5 sm:p-8">
          <Link
            to="/jobs"
            className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft aria-hidden="true" className="mr-1 h-3.5 w-3.5" /> All jobs
          </Link>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold">{job.data?.title ?? "Loading…"}</h1>
            {roleOptions.length > 1 && (
              <Hint tip="Roles are ranked by how well your parsed resume titles and skills line up with each posting. Each role keeps its own saved versions.">
                <div className="w-full sm:min-w-72">
                  <Select
                    value={jobId}
                    onValueChange={(id) => {
                      if (id === jobId) return;
                      pickedManually.current = true;
                      setSelected(0);
                      setCompare(null);
                      void navigate({ to: "/jobs/$jobId", params: { jobId: id } });
                    }}
                  >
                    <SelectTrigger className="h-9 text-sm" aria-label="Choose a role">
                      <SelectValue placeholder="Choose a role" />
                    </SelectTrigger>
                    <SelectContent>
                      {roleOptions.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          <span className="flex items-center gap-2">
                            <span>
                              {r.title}
                              {r.company ? ` · ${r.company}` : ""}
                            </span>
                            {r.fit != null && (
                              <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
                                {r.fit}% fit
                              </span>
                            )}
                            {bestMatch?.id === r.id && (
                              <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground">
                                Best match
                              </span>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </Hint>
            )}
          </div>
          {[job.data?.company, job.data?.location].filter(Boolean).join(" · ") && (
            <p className="mt-1 text-sm text-muted-foreground">
              {[job.data?.company, job.data?.location].filter(Boolean).join(" · ")}
            </p>
          )}
          {payLine(job.data) && (
            <p className="mt-0.5 text-sm text-muted-foreground">{payLine(job.data)}</p>
          )}

          {job.data?.source_url && (
            <a
              href={job.data.source_url}
              target="_blank"
              rel="noreferrer"
              aria-label="View original posting (opens in new tab)"
              className="mt-2 inline-block text-xs text-primary underline"
            >
              View original posting
            </a>
          )}
          <ApplyPanel jobId={jobId} sourceUrl={job.data?.source_url ?? null} />
          {job.data?.description && (
            <details className="mt-4">
              <summary className="cursor-pointer text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Job description
              </summary>
              <p className="mt-3 whitespace-pre-wrap text-sm text-muted-foreground">
                {job.data.description}
              </p>
            </details>
          )}
        </div>

        {!pro.loaded ? (
          <section className="panel p-6" role="status">
            <p className="text-sm text-muted-foreground">Checking your Pro status…</p>
          </section>
        ) : !pro.isPro ? (
          <ProFeatureSection
            icon={<Wand2 className="h-5 w-5" />}
            title="AI resume tailoring"
            description="Generate tailored resume versions for this posting — each with a different framing angle — and compare them side by side."
            benefits={[
              {
                title: "Framing angles, not just keywords",
                body: "Each version reframes the same resume for this role, so you can pick the story that lands.",
              },
              {
                title: "Side-by-side compare",
                body: "Word-level diffs show exactly what changed between versions.",
              },
              {
                title: "ATS-optimize any draft",
                body: "One tap rewrites a version to fix its weakest readability flags and missing keywords.",
              },
            ]}
            feature="Tailoring for this job"
          />
        ) : (
          <div className="panel p-5 sm:p-8">
            {roles.isError && (
              <div className="mb-5 flex flex-wrap items-center gap-3">
                <p className="text-sm text-muted-foreground">
                  We couldn't load your saved roles right now — your connection may have dropped.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void roles.refetch()}
                  disabled={roles.isFetching}
                >
                  Try again
                </Button>
              </div>
            )}
            {fits.isError && (
              <div className="mb-5 flex flex-wrap items-center gap-3">
                <p className="text-sm text-muted-foreground">
                  We couldn't rank your saved roles right now — your connection may have dropped.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void fits.refetch()}
                  disabled={fits.isFetching}
                >
                  Try again
                </Button>
              </div>
            )}
            {needsConfirm && (
              <div className="mb-5 rounded-lg border border-border bg-secondary/40 p-4">
                <p className="text-sm font-medium">Confirm the role before generating</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {bestMatch && bestMatch.id !== jobId
                    ? `Your resume doesn't clearly favour one posting — ${bestMatch.title} scores ${bestMatch.fit}% fit, close to the others. Tailor for this role or switch?`
                    : "Your resume doesn't clearly favour one posting. Confirm you want to tailor for this role."}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setConfirmedRole(jobId)}>
                    Yes, tailor for {job.data?.title ?? "this role"}
                  </Button>
                  {bestMatch && bestMatch.id !== jobId && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        pickedManually.current = true;
                        setConfirmedRole(bestMatch.id);
                        setSelected(0);
                        setCompare(null);
                        void navigate({ to: "/jobs/$jobId", params: { jobId: bestMatch.id } });
                      }}
                    >
                      Use {bestMatch.title} instead
                    </Button>
                  )}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Version history
              </span>
              {versions.map((v, i) => (
                <Hint
                  key={v.id}
                  tip={`Angle: ${normalize(v.content).angle}. Same resume and posting — only the framing changes.`}
                >
                  <button
                    onClick={() => {
                      setSelected(i);
                      setCompare((c) => (c === i ? null : c));
                    }}
                    aria-pressed={i === selectedIndex}
                    aria-label={`Version ${i + 1}, angle: ${normalize(v.content).angle}${i === selectedIndex ? ", selected" : ""}`}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      i === selectedIndex
                        ? "bg-primary text-primary-foreground"
                        : i === safeCompare
                          ? "bg-secondary text-secondary-foreground ring-1 ring-primary"
                          : "bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {label(i)}
                  </button>
                </Hint>
              ))}

              <>
                <Hint
                  tip={
                    needsConfirm
                      ? "Confirm the role above first."
                      : "Runs your latest parsed resume against this posting and writes a new tailored version with a different framing angle."
                  }
                >
                  <Button
                    size="sm"
                    onClick={() => gen.mutate({})}
                    disabled={gen.isPending || genAll.isPending || needsConfirm}
                  >
                    {gen.isPending ? (
                      <Loader2 aria-hidden="true" className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles aria-hidden="true" className="mr-1.5 h-4 w-4" />
                    )}
                    {versions.length === 0 ? "Generate first version" : "Regenerate"}
                  </Button>
                </Hint>

                {roleOptions.length > 1 && (
                  <Hint tip="Tailors your resume for every other saved role too. Each role's version is saved under that role.">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={gen.isPending || genAll.isPending || needsConfirm}
                      onClick={() => genAll.mutate()}
                    >
                      {genAll.isPending ? (
                        <Loader2 aria-hidden="true" className="mr-1.5 h-4 w-4 animate-spin" />
                      ) : (
                        <Layers aria-hidden="true" className="mr-1.5 h-4 w-4" />
                      )}
                      Tailor all roles
                    </Button>
                  </Hint>
                )}

                {primaryEntry && (
                  <Hint tip="Rewrites the selected version to fix its weakest readability flags and work its missing keywords back in, then opens both side by side.">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={gen.isPending || genAll.isPending}
                      onClick={() => gen.mutate({ optimizeFromId: primaryEntry.id })}
                    >
                      <Wand2 aria-hidden="true" className="mr-1.5 h-4 w-4" />
                      ATS-optimize this draft
                    </Button>
                  </Hint>
                )}

                {primaryEntry && (
                  <AlertDialog>
                    <Hint
                      tip={`Delete ${label(selectedIndex)} — this version's tailored resume and cover opener.`}
                    >
                      <AlertDialogTrigger asChild>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Delete version ${selectedIndex + 1}`}
                          disabled={deleteVersion.isPending}
                        >
                          <Trash2 aria-hidden="true" className="h-4 w-4" />
                        </Button>
                      </AlertDialogTrigger>
                    </Hint>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete this version?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This removes {label(selectedIndex)} (
                          {normalize(primaryEntry.content).angle}) — the tailored resume and cover
                          opener for this framing. This can&apos;t be undone.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        {deleteVersion.isPending && (
                          <span className="sr-only" role="status">
                            Deleting version…
                          </span>
                        )}
                        <AlertDialogCancel disabled={deleteVersion.isPending}>
                          Cancel
                        </AlertDialogCancel>
                        <AlertDialogAction
                          className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                          disabled={deleteVersion.isPending}
                          onClick={() => deleteVersion.mutate(primaryEntry.id)}
                        >
                          {deleteVersion.isPending ? (
                            <Loader2 aria-hidden="true" className="mr-1.5 size-4 animate-spin" />
                          ) : null}
                          Delete version
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}

                {/* These runs can take 30s+; the buttons only swap icons, so
                    announce the pending state for screen-reader users. */}
                {(gen.isPending || genAll.isPending) && (
                  <span className="sr-only" role="status">
                    {genAll.isPending
                      ? "Tailoring all roles — this can take a while."
                      : "Generating a tailored version — this can take a while."}
                  </span>
                )}
              </>

              {versions.length > 1 && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-pressed={safeCompare !== null}
                  onClick={() =>
                    setCompare((c) =>
                      c === null
                        ? (versions.map((_, i) => i).find((i) => i !== selectedIndex) ?? null)
                        : null,
                    )
                  }
                >
                  {safeCompare === null ? "Compare" : "Exit compare"}
                </Button>
              )}

              {safeCompare !== null && (
                <Hint tip="Word-level diff between the two versions: text only in the other version is struck through, text unique to this one is highlighted.">
                  <Button
                    size="sm"
                    variant={showDiff ? "secondary" : "ghost"}
                    aria-pressed={showDiff}
                    onClick={() => setShowDiff((d) => !d)}
                  >
                    {showDiff ? "Hide changes" : "Highlight changes"}
                  </Button>
                </Hint>
              )}
            </div>

            {drafts.isLoading ? (
              <p className="mt-6 text-sm text-muted-foreground" role="status">
                Loading versions…
              </p>
            ) : drafts.isError ? (
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <p className="text-sm text-muted-foreground">
                  We could not load your tailored versions. Your connection may have dropped.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void drafts.refetch()}
                  disabled={drafts.isFetching}
                >
                  Try again
                </Button>
              </div>
            ) : !primary ? (
              <p className="mt-6 max-w-xl text-sm text-muted-foreground">
                No tailored versions yet. Generate one to run your parsed resume against this
                posting — you'll get a rewritten summary, cover opener, ATS readability score and
                keyword coverage. Make sure your{" "}
                <Link to="/resume" className="text-primary underline">
                  resume
                </Link>{" "}
                is uploaded and parsed first.
              </p>
            ) : (
              <div className={`mt-5 grid gap-6 ${secondary ? "md:grid-cols-2" : ""}`}>
                <DraftCard
                  label={label(selectedIndex)}
                  draft={primary}
                  diffAgainst={secondary && showDiff ? secondary : undefined}
                  fileNameHint={fileNameFor(job.data?.title, label(selectedIndex))}
                />
                {secondary && safeCompare !== null && (
                  <div className="border-t border-border pt-6 md:border-l md:border-t-0 md:pt-0 md:pl-6">
                    <div className="mb-3 flex flex-wrap gap-2">
                      {versions.map((v, i) =>
                        i === selectedIndex ? null : (
                          <button
                            key={v.id}
                            onClick={() => setCompare(i)}
                            aria-pressed={i === safeCompare}
                            aria-label={`Compare with version ${i + 1}, angle: ${normalize(v.content).angle}`}
                            className={`rounded-full px-3 py-1 text-xs font-medium ${
                              i === safeCompare
                                ? "bg-secondary text-secondary-foreground ring-1 ring-primary"
                                : "bg-background text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {label(i)}
                          </button>
                        ),
                      )}
                    </div>
                    <DraftCard
                      label={label(safeCompare)}
                      draft={secondary}
                      diffAgainst={showDiff ? primary : undefined}
                      fileNameHint={fileNameFor(job.data?.title, label(safeCompare))}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
