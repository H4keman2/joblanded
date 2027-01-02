import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  addApplication,
  listApplications,
  updateApplicationFollowUp,
  updateApplicationStatus,
  STATUS_LABELS,
  type ApplicationStatus,
} from "@/lib/applications.functions";
import { formatDate, todayStr } from "@/lib/dates";
import { getApplicationStats } from "@/lib/account.functions";
import { getLatestResume } from "@/lib/resume.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Hint } from "@/components/ui/hint";
import { POSTING_TEXT_MAX, setJobArchived } from "@/lib/jobs.functions";
import { RejectArchiveDialog } from "@/components/jobs/RejectArchiveDialog";
import { ProAssist } from "@/components/applications/ProAssist";
import { InboxPanel } from "@/components/applications/InboxPanel";
import { EVENT_LABELS, type ApplicationEventType } from "@/lib/inbox";
import { toast } from "sonner";
import { Loader2, Plus, FileText, Briefcase, ClipboardList } from "lucide-react";

// The server checks the link too, but a bare "example.com/jobs" is almost always
// a missing https:// rather than a real posting — catch it here with copy a person
// can act on instead of surfacing the validator's raw JSON in a toast.
function isFullUrl(value: string) {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

// Editing an existing follow-up date used to mutate on every keystroke, but a
// native date input reports "" while the new date is still incomplete — so the
// first digit typed sent follow_up_date: null and wiped the saved date. Hold
// the edit in local state and commit on blur instead. An empty draft only
// clears when the user deliberately deleted a complete date (Backspace/Delete
// on a filled input, with no retyping after); abandoning a half-typed date
// just restores the saved one.
function FollowUpDateInput({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: string | null;
  disabled: boolean;
  onCommit: (next: string | null) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const lastKey = useRef<string | null>(null);
  const pendingClear = useRef(false);

  // A failed write must not leave the input showing a date that was never
  // saved — restore the saved value. The mutation's onError already toasts,
  // so the restore itself stays silent.
  const commit = (next: string | null) => {
    void onCommit(next).catch(() => setDraft(value ?? ""));
  };

  return (
    <Input
      type="date"
      aria-label={label}
      value={draft}
      disabled={disabled}
      className="h-7 w-[10.5rem] text-xs"
      onFocus={() => {
        lastKey.current = null;
        pendingClear.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "Backspace" || e.key === "Delete") lastKey.current = "delete";
        else if (e.key.length === 1) lastKey.current = "other";
      }}
      onChange={(e) => {
        const next = e.target.value;
        // Going from a complete date to "" only happens by deleting it — a
        // digit key mid-edit leaves the draft empty already, so this can't
        // fire on partial typing.
        if (next === "" && draft !== "" && lastKey.current === "delete") {
          pendingClear.current = true;
        } else if (next !== "") {
          pendingClear.current = false;
        }
        setDraft(next);
      }}
      onBlur={() => {
        if (draft !== "" && draft !== (value ?? "")) {
          commit(draft);
        } else if (draft === "" && pendingClear.current && lastKey.current === "delete") {
          pendingClear.current = false;
          commit(null);
        } else if (draft === "") {
          setDraft(value ?? "");
        }
      }}
    />
  );
}

export const Route = createFileRoute("/_authenticated/applications")({
  head: () => ({
    meta: [
      { title: "Application Tracker — JobLanded" },
      {
        name: "description",
        content:
          "Your job search at a glance: resume status, saved jobs, application status and follow-ups due.",
      },
      { property: "og:title", content: "Application Tracker — JobLanded" },
      {
        property: "og:description",
        content: "Stats, status, notes and follow-ups for every application.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ApplicationsPage,
});

// The application funnel bar — saved → applied → interviewing → offer, in the
// order a role actually progresses. Rejected is an exit rather than a step
// forward, but it gets its own segment so the bar always adds up.
const FUNNEL_STAGES = [
  { key: "saved", label: "Saved", barClass: "bg-secondary-foreground/20" },
  { key: "applied", label: "Applied", barClass: "bg-primary/50" },
  { key: "interviewing", label: "Interviewing", barClass: "bg-amber-500" },
  { key: "offer", label: "Offer", barClass: "bg-primary" },
  { key: "rejected", label: "Rejected", barClass: "bg-destructive/60" },
] as const;

type JobInfo = {
  title: string;
  company: string | null;
  location: string | null;
  pay_min: number | null;
  pay_max: number | null;
  source_url: string | null;
};

type ApplicationRow = {
  id: string;
  status: string;
  date_applied: string | null;
  follow_up_date: string | null;
  follow_up_sent: boolean;
  notes: string | null;
  created_at: string;
  job_id: string;
  application_url?: string | null;
  last_event?: { event_type: string; event_date: string | null } | null;
  jobs: JobInfo | JobInfo[] | null;
};

function jobOf(app: ApplicationRow): JobInfo | null {
  return Array.isArray(app.jobs) ? (app.jobs[0] ?? null) : app.jobs;
}

function payLine(job: JobInfo | null) {
  if (!job) return "";
  const parts = [job.company, job.location].filter(Boolean).join(" · ") || "No company listed";
  // Legacy rows can hold pay_min > pay_max (the edit dialog only rejects that
  // from here on), so sort the pair at display rather than printing it backwards.
  const values = [job.pay_min, job.pay_max].filter((v): v is number => Boolean(v));
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pay = values.length
    ? ` · $${lo.toLocaleString()}${values.length > 1 && lo !== hi ? `–$${hi.toLocaleString()}` : ""}`
    : "";
  return parts + pay;
}

function ApplicationsPage() {
  const qc = useQueryClient();
  const fetchApplications = useServerFn(listApplications);
  const fetchStats = useServerFn(getApplicationStats);
  const fetchResume = useServerFn(getLatestResume);
  const create = useServerFn(addApplication);
  const setStatus = useServerFn(updateApplicationStatus);
  const setFollowUp = useServerFn(updateApplicationFollowUp);

  const [description, setDescription] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [open, setOpen] = useState(false);

  const today = todayStr();

  const applications = useQuery({
    queryKey: ["applications"],
    queryFn: async () => (await fetchApplications()) as unknown as ApplicationRow[],
  });

  const {
    data: stats,
    isLoading: loadingStats,
    isError: statsError,
    isFetching: fetchingStats,
    refetch: refetchStats,
  } = useQuery({
    queryKey: ["application-stats", today],
    queryFn: () => fetchStats({ data: { today } }),
  });

  const {
    data: resume,
    isLoading: loadingResume,
    isError: resumeError,
    isFetching: fetchingResume,
    refetch: refetchResume,
  } = useQuery({
    queryKey: ["latest-resume"],
    queryFn: () => fetchResume(),
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ["applications"] });
    void qc.invalidateQueries({ queryKey: ["jobs"] });
    void qc.invalidateQueries({ queryKey: ["application-stats"] });
  };

  // Latest form values, so a save landing late only clears the form if it
  // still holds the posting that was submitted — not the next one the user
  // started typing while the save was in flight.
  const addFormRef = useRef({ description, sourceUrl });
  addFormRef.current = { description, sourceUrl };

  const addMutation = useMutation({
    mutationFn: (input: { description: string; sourceUrl: string }) => create({ data: input }),
    onSuccess: (_result, input) => {
      toast.success("Application added");
      const current = addFormRef.current;
      if (current.description.trim() === input.description) setDescription("");
      if (current.sourceUrl.trim() === input.sourceUrl) setSourceUrl("");
      if (
        current.description.trim() === input.description &&
        current.sourceUrl.trim() === input.sourceUrl
      ) {
        setOpen(false);
      }
      invalidateAll();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const statusMutation = useMutation({
    mutationFn: (input: { id: string; status: ApplicationStatus }) =>
      setStatus({ data: { ...input, appliedDate: todayStr() } }),
    // Update the list and the funnel instantly; the server refetch on success
    // is the source of truth and a failure rolls everything back.
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: ["applications"] });
      await qc.cancelQueries({ queryKey: ["application-stats"] });
      const prevApps = qc.getQueryData(["applications"]);
      const prevApp = Array.isArray(prevApps)
        ? (prevApps as { id: string; status: string }[]).find((a) => a.id === input.id)
        : undefined;
      qc.setQueryData(["applications"], (old: unknown) =>
        Array.isArray(old)
          ? old.map((a: { id: string }) => (a.id === input.id ? { ...a, status: input.status } : a))
          : old,
      );
      if (prevApp && prevApp.status !== input.status) {
        qc.setQueryData(["application-stats", today], (old: unknown) => {
          if (!old || typeof old !== "object") return old;
          const o = old as { applications: Record<string, number> };
          const applications = { ...o.applications };
          const from = applications[prevApp.status];
          const to = applications[input.status];
          if (typeof from === "number") applications[prevApp.status] = from - 1;
          if (typeof to === "number") applications[input.status] = to + 1;
          return { ...o, applications };
        });
      }
      return { prevStatus: prevApp?.status };
    },
    onError: (e: Error, input, ctx) => {
      // Targeted rollback: restoring whole-cache snapshots would also revert
      // another row's status change that succeeded while this one was in
      // flight. Undo only this row (if it still shows the optimistic status)
      // and the inverse funnel delta.
      const prevStatus = ctx?.prevStatus;
      if (prevStatus && prevStatus !== input.status) {
        qc.setQueryData(["applications"], (old: unknown) =>
          Array.isArray(old)
            ? old.map((a: { id: string; status: string }) =>
                a.id === input.id && a.status === input.status ? { ...a, status: prevStatus } : a,
              )
            : old,
        );
        qc.setQueryData(["application-stats", today], (old: unknown) => {
          if (!old || typeof old !== "object") return old;
          const o = old as { applications: Record<string, number> };
          const applications = { ...o.applications };
          const from = applications[input.status];
          const to = applications[prevStatus];
          if (typeof from === "number") applications[input.status] = from - 1;
          if (typeof to === "number") applications[prevStatus] = to + 1;
          return { ...o, applications };
        });
      }
      toast.error(e.message || "Couldn't update the status — try again.");
    },
    onSuccess: invalidateAll,
  });

  const followUpMutation = useMutation({
    mutationFn: (input: {
      id: string;
      follow_up_date?: string | null;
      follow_up_sent?: boolean;
      notes?: string | null;
    }) => setFollowUp({ data: input }),
    onSuccess: invalidateAll,
    onError: (e: Error) => toast.error(e.message),
  });

  const archiveFn = useServerFn(setJobArchived);
  const archiveMutation = useMutation({
    mutationFn: (input: { id: string; archived: boolean }) => archiveFn({ data: input }),
    onSuccess: (_r, v) => {
      if (v.archived) toast.success("Posting archived");
      invalidateAll();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const [rejectTarget, setRejectTarget] = useState<{
    appId: string;
    jobId: string;
    title: string;
  } | null>(null);

  // Which row is revealing the date picker to (re-)add a follow-up reminder.
  const [addingFollowUpId, setAddingFollowUpId] = useState<string | null>(null);
  // The date picked in that row's picker, held in state so a failed save
  // doesn't lose it: the input used to be hardcoded to value="" and the
  // picked date vanished with the failed attempt.
  const [draftFollowUpDate, setDraftFollowUpDate] = useState("");

  // Which row is revealing the notes editor, and the draft text held in
  // state so a failed save doesn't lose it (same discipline as the
  // follow-up date above).
  const [editingNotesId, setEditingNotesId] = useState<string | null>(null);
  const [draftNotes, setDraftNotes] = useState("");

  // Latest editor state for save callbacks: both editors share one slot, so
  // a save landing after the user opened another row's editor (or reopened
  // this one and typed) must not close/clear that newer draft.
  const followUpEditorRef = useRef({ id: addingFollowUpId, draft: draftFollowUpDate });
  followUpEditorRef.current = { id: addingFollowUpId, draft: draftFollowUpDate };
  const notesEditorRef = useRef({ id: editingNotesId, draft: draftNotes });
  notesEditorRef.current = { id: editingNotesId, draft: draftNotes };

  async function handleRejectDecide(archiveIt: boolean) {
    if (!rejectTarget) return;
    // Sequence the writes and close the dialog only once they land: firing
    // both mutations in parallel and closing immediately left a failed
    // archive (or status) stranded with the dialog already gone, and the
    // dialog's pending spinner could never show.
    const target = rejectTarget;
    try {
      await statusMutation.mutateAsync({ id: target.appId, status: "rejected" });
      if (archiveIt) {
        await archiveMutation.mutateAsync({ id: target.jobId, archived: true });
      } else {
        // Success toast only after the write resolves — a premature toast plus a
        // failure rollback would show contradictory feedback on a dropped connection.
        toast.success("Marked rejected");
      }
      setRejectTarget(null);
    } catch {
      // The failed mutation's onError already toasted; leave the dialog open
      // so the user can retry instead of losing the choice.
    }
  }

  const funnelTotal = stats
    ? FUNNEL_STAGES.reduce((sum, s) => sum + stats.applications[s.key], 0)
    : 0;

  const heroLine = !stats
    ? "Every job you save opens an application automatically — track status and follow-ups here."
    : stats.applications.offer > 0
      ? "You've got an offer on the table — congratulations."
      : stats.applications.interviewing > 0
        ? `${stats.applications.interviewing} interview${stats.applications.interviewing === 1 ? "" : "s"} in motion. Keep the momentum going.`
        : stats.applications.applied > 0
          ? `${stats.applications.applied} application${stats.applications.applied === 1 ? "" : "s"} out there. Add more roles to improve your odds.`
          : stats.jobsCount > 0
            ? "Roles saved and ready — tailor a resume and apply to get moving."
            : "Start with your resume — everything else builds on it.";

  return (
    <div className="space-y-6">
      <ProAssist />

      <InboxPanel
        suppressUpsell
        applications={(applications.data ?? []).map((app) => {
          const job = jobOf(app);
          return {
            id: app.id,
            title: job?.title ?? "Untitled role",
            company: job?.company ?? null,
            status: app.status,
          };
        })}
      />

      <div className="panel p-5 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">Application Tracker</h1>
            <p className="mt-2 max-w-xl text-sm text-muted-foreground">{heroLine}</p>
          </div>
          <Button
            onClick={() => setOpen((o) => !o)}
            variant={open ? "ghost" : "default"}
            aria-pressed={open}
          >
            {open ? (
              "Cancel"
            ) : (
              <>
                <Plus aria-hidden="true" className="mr-1.5 h-4 w-4" /> Add application
              </>
            )}
          </Button>
        </div>

        {open && (
          <form
            className="mt-6 space-y-4 border-t border-border pt-6"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              const link = sourceUrl.trim();
              if (!description.trim() && !link) {
                toast.error("Add a job description or a posting link first.");
                return;
              }
              if (link && !isFullUrl(link)) {
                toast.error("That link needs a full address — paste it starting with https://");
                return;
              }
              if (description.trim().length < 80 && !link) {
                toast.error(
                  "Paste the full posting — at least 80 characters — or add a posting link instead.",
                );
                return;
              }
              addMutation.mutate({ description: description.trim(), sourceUrl: link });
            }}
          >
            <div>
              <Label htmlFor="app-description">Job description (optional if you add a URL)</Label>
              <Textarea
                id="app-description"
                autoFocus
                maxLength={POSTING_TEXT_MAX}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={10}
                placeholder="Paste the full posting text here…"
                aria-describedby={
                  description.trim().length < 80 && !sourceUrl.trim()
                    ? "app-description-hint"
                    : undefined
                }
                className="mt-1.5"
              />
              {description.trim().length < 80 && !sourceUrl.trim() && (
                <p id="app-description-hint" className="mt-1.5 text-xs text-muted-foreground">
                  {80 - description.trim().length} more characters needed — paste the full posting,
                  or add a posting link instead.
                </p>
              )}
            </div>
            <div>
              <Label htmlFor="app-sourceUrl">Posting URL</Label>
              <Input
                id="app-sourceUrl"
                type="url"
                inputMode="url"
                autoComplete="url"
                maxLength={2000}
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://…"
                className="mt-1.5"
              />
              <p className="mt-1.5 text-xs text-muted-foreground">
                No link handy? Leave this blank and paste the posting text above instead.
              </p>
            </div>
            <Button type="submit" disabled={addMutation.isPending}>
              {addMutation.isPending && (
                <Loader2 aria-hidden="true" className="mr-1.5 h-4 w-4 animate-spin" />
              )}
              Save & add application
            </Button>
            {addMutation.isPending && (
              <span className="sr-only" role="status">
                Adding application…
              </span>
            )}
          </form>
        )}
      </div>

      {resumeError ? (
        <div className="panel flex flex-wrap items-center gap-3 p-5">
          <p className="text-sm text-muted-foreground">
            We couldn&apos;t load your resume status. Your connection may have dropped.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void refetchResume()}
            disabled={fetchingResume}
          >
            Try again
          </Button>
        </div>
      ) : (
        !loadingResume &&
        !resume && (
          <div className="panel flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold">Upload your resume</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                We&apos;ll extract your skills, titles and experience so jobs can be matched.
              </p>
            </div>
            <Button asChild>
              <Link to="/resume">Add resume</Link>
            </Button>
          </div>
        )
      )}

      {statsError ? (
        <div className="panel flex flex-wrap items-center gap-3 p-5">
          <p className="text-sm text-muted-foreground">
            We could not load your tracker summary. Your connection may have dropped.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void refetchStats()}
            disabled={fetchingStats}
          >
            Try again
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-3">
          <StatCard
            icon={FileText}
            label="Resume"
            value={
              loadingStats
                ? "…"
                : stats && stats.resumesCount > 0
                  ? `${stats.resumesCount} uploaded`
                  : "Not added"
            }
            sublabel={
              !loadingStats && stats && stats.tailoredVersionsCount > 0
                ? `${stats.tailoredVersionsCount} tailored version${stats.tailoredVersionsCount === 1 ? "" : "s"} created`
                : undefined
            }
            to="/resume"
          />
          <StatCard
            icon={Briefcase}
            label="Jobs"
            value={loadingStats ? "…" : `${stats?.jobsCount ?? 0} saved`}
            sublabel={
              !loadingStats && stats && stats.jobsAddedThisWeek > 0
                ? `+${stats.jobsAddedThisWeek} this week`
                : undefined
            }
            to="/jobs"
          />
          <StatCard
            icon={ClipboardList}
            label="Applications"
            value={loadingStats ? "…" : `${stats?.applications.total ?? 0} total`}
            sublabel={
              !loadingStats && stats && stats.applicationsThisWeek > 0
                ? `+${stats.applicationsThisWeek} this week`
                : undefined
            }
          />
        </div>
      )}

      {!loadingStats && stats && stats.applications.total > 0 && (
        <div className="panel space-y-3 p-5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Application funnel
            </h2>
          </div>

          {funnelTotal > 0 && (
            <div
              className="flex h-3 w-full overflow-hidden rounded-full bg-secondary"
              role="img"
              aria-label={`Application funnel: ${FUNNEL_STAGES.filter(
                (s) => stats.applications[s.key] > 0,
              )
                .map((s) => `${stats.applications[s.key]} ${s.label}`)
                .join(", ")}`}
            >
              {FUNNEL_STAGES.filter((s) => stats.applications[s.key] > 0).map((s) => (
                <div
                  key={s.key}
                  className={s.barClass}
                  style={{
                    width: `${(stats.applications[s.key] / funnelTotal) * 100}%`,
                  }}
                  title={`${s.label}: ${stats.applications[s.key]}`}
                  aria-hidden="true"
                />
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
            {FUNNEL_STAGES.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5 text-muted-foreground">
                <span className={`size-2 rounded-full ${s.barClass}`} />
                {stats.applications[s.key]} {s.label}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="panel p-5 sm:p-8">
        {applications.isLoading ? (
          <p className="text-sm text-muted-foreground" role="status">
            Loading your applications…
          </p>
        ) : applications.isError ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              We couldn't load your applications. Your connection may have dropped.
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void applications.refetch()}
              disabled={applications.isFetching}
            >
              Try again
            </Button>
          </div>
        ) : (applications.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">
            No applications yet. Save a job on the{" "}
            <Link to="/jobs" className="text-primary underline">
              Jobs
            </Link>{" "}
            page, or add one above, and it'll show up here.
          </p>
        ) : (
          <div aria-label="Applications" className="max-h-[560px] overflow-y-auto pr-1">
            <ul className="divide-y divide-border">
              {applications.data!.map((app) => {
                const job = jobOf(app);
                const submitted = app.status !== "saved";
                // Rejected rows keep their applied date but no follow-up
                // nag, even if a follow-up date was stamped before the
                // rejection landed.
                const showFollowUp = app.status !== "rejected";
                const overdue =
                  showFollowUp &&
                  !app.follow_up_sent &&
                  !!app.follow_up_date &&
                  app.follow_up_date < today;
                return (
                  <li key={app.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <Link
                          to="/jobs/$jobId"
                          params={{ jobId: app.job_id }}
                          className="font-medium hover:text-primary"
                        >
                          {job?.title ?? "Untitled role"}
                        </Link>
                        <p className="text-xs text-muted-foreground">{payLine(job)}</p>
                        {(app.application_url || job?.source_url) && (
                          <a
                            href={app.application_url ?? job!.source_url!}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`${app.application_url ? "View application" : "View posting"} (opens in new tab)`}
                            className="text-xs text-primary underline"
                          >
                            {app.application_url ? "View application" : "View posting"}
                          </a>
                        )}
                      </div>

                      <div className="flex items-center gap-3">
                        <Hint tip="Rewrite your resume for this specific posting.">
                          <Button asChild size="sm" variant="outline">
                            <Link
                              to="/jobs/$jobId"
                              params={{ jobId: app.job_id }}
                              aria-label={`Tailor resume for ${job?.title ?? "Untitled role"}`}
                            >
                              Tailor
                            </Link>
                          </Button>
                        </Hint>
                        <div
                          className="flex flex-wrap items-center gap-1"
                          role="group"
                          aria-label={`Status for ${job?.title ?? "Untitled role"}`}
                        >
                          {(
                            [
                              {
                                s: "applied",
                                tip: "You've sent the application — we'll remind you to follow up in 2 business days.",
                              },
                              {
                                s: "interviewing",
                                tip: "You're talking to them — track it here through to a decision.",
                              },
                              {
                                s: "offer",
                                tip: "They made an offer — time to weigh it and reply.",
                              },
                              {
                                s: "rejected",
                                tip: "Didn't get it — marks the application rejected and offers to archive the posting.",
                              },
                            ] as const
                          ).map(({ s, tip }) => (
                            <Hint key={s} tip={tip}>
                              <Button
                                size="sm"
                                variant={app.status === s ? "default" : "outline"}
                                className="h-8 text-xs"
                                disabled={
                                  statusMutation.isPending &&
                                  statusMutation.variables?.id === app.id
                                }
                                aria-pressed={app.status === s}
                                aria-label={`Set status to ${STATUS_LABELS[s]} for ${job?.title ?? "Untitled role"}`}
                                onClick={() =>
                                  s === "rejected"
                                    ? setRejectTarget({
                                        appId: app.id,
                                        jobId: app.job_id,
                                        title: job?.title ?? "Untitled role",
                                      })
                                    : statusMutation.mutate({ id: app.id, status: s })
                                }
                              >
                                {STATUS_LABELS[s]}
                              </Button>
                            </Hint>
                          ))}
                        </div>
                      </div>
                    </div>

                    {app.last_event && (
                      <p className="text-xs text-muted-foreground">
                        Last update:{" "}
                        {EVENT_LABELS[app.last_event.event_type as ApplicationEventType] ??
                          "Update"}
                        {app.last_event.event_date
                          ? ` · ${formatDate(app.last_event.event_date)}`
                          : ""}
                      </p>
                    )}

                    {editingNotesId === app.id ? (
                      <div className="space-y-2">
                        <Label htmlFor={`notes-${app.id}`} className="text-xs">
                          Notes for {job?.title ?? "Untitled role"}
                        </Label>
                        <Textarea
                          id={`notes-${app.id}`}
                          value={draftNotes}
                          onChange={(e) => setDraftNotes(e.target.value)}
                          placeholder="Interview time, recruiter name, next steps…"
                          maxLength={2000}
                          rows={3}
                          className="text-xs"
                          disabled={
                            followUpMutation.isPending && followUpMutation.variables?.id === app.id
                          }
                        />
                        {draftNotes.length >= 1800 && (
                          <p className="text-[11px] text-muted-foreground">
                            {draftNotes.length.toLocaleString()} / 2,000 characters
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={
                              (followUpMutation.isPending &&
                                followUpMutation.variables?.id === app.id) ||
                              draftNotes.trim() === (app.notes ?? "")
                            }
                            onClick={() =>
                              followUpMutation.mutate(
                                {
                                  id: app.id,
                                  notes: draftNotes.trim() ? draftNotes.trim() : null,
                                },
                                {
                                  // Stay open on failure so the error toast
                                  // isn't the end of the attempt. The draft
                                  // stays in state, so the user can retry
                                  // it as-is. On success, close only if this
                                  // row's editor still holds what was saved.
                                  onSuccess: () => {
                                    const cur = notesEditorRef.current;
                                    if (cur.id === app.id && cur.draft === draftNotes) {
                                      setEditingNotesId(null);
                                      setDraftNotes("");
                                    }
                                  },
                                },
                              )
                            }
                          >
                            {followUpMutation.isPending && followUpMutation.variables?.id === app.id
                              ? "Saving…"
                              : "Save notes"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => {
                              setEditingNotesId(null);
                              setDraftNotes("");
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div>
                        {app.notes && (
                          <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                            {app.notes}
                          </p>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-0 text-xs text-primary"
                          onClick={() => {
                            setDraftNotes(app.notes ?? "");
                            setEditingNotesId(app.id);
                          }}
                        >
                          {app.notes ? "Edit notes" : "Add notes"}
                        </Button>
                      </div>
                    )}

                    {submitted && (app.date_applied || (showFollowUp && app.follow_up_date)) && (
                      <div className="flex flex-wrap items-center gap-3 rounded-md bg-secondary/40 px-3 py-2 text-xs">
                        {app.date_applied && (
                          <span className="text-muted-foreground">
                            Applied {formatDate(app.date_applied)}
                          </span>
                        )}
                        {showFollowUp && app.follow_up_date && (
                          <>
                            <span
                              className={
                                app.follow_up_sent
                                  ? "text-muted-foreground"
                                  : overdue
                                    ? "font-medium text-destructive"
                                    : "font-medium text-amber-600"
                              }
                            >
                              {app.follow_up_sent
                                ? `Follow-up sent for ${formatDate(app.follow_up_date)} check-in`
                                : overdue
                                  ? `Follow-up overdue — was due ${formatDate(app.follow_up_date)}`
                                  : `Follow up by ${formatDate(app.follow_up_date)}`}
                            </span>
                            <Hint tip="Recommended 2 business days after you applied. Toggle on once you've actually sent the follow-up email.">
                              <label className="flex items-center gap-1.5 font-medium text-muted-foreground">
                                <Switch
                                  aria-label={`Mark follow-up sent for ${job?.title ?? "Untitled role"}`}
                                  checked={app.follow_up_sent}
                                  disabled={
                                    followUpMutation.isPending &&
                                    followUpMutation.variables?.id === app.id
                                  }
                                  onCheckedChange={(checked) =>
                                    followUpMutation.mutate({
                                      id: app.id,
                                      follow_up_sent: checked,
                                    })
                                  }
                                />
                                {followUpMutation.isPending &&
                                  followUpMutation.variables?.id === app.id && (
                                    <span className="sr-only" role="status">
                                      Marking follow-up sent…
                                    </span>
                                  )}
                                {app.follow_up_sent ? "Sent" : "Mark sent"}
                              </label>
                            </Hint>
                            {!app.follow_up_sent && (
                              <FollowUpDateInput
                                label={`Follow-up date for ${job?.title ?? "Untitled role"}`}
                                value={app.follow_up_date}
                                disabled={
                                  followUpMutation.isPending &&
                                  followUpMutation.variables?.id === app.id
                                }
                                onCommit={(next) =>
                                  followUpMutation.mutateAsync({
                                    id: app.id,
                                    follow_up_date: next,
                                  })
                                }
                              />
                            )}
                          </>
                        )}
                        {showFollowUp &&
                          !app.follow_up_date &&
                          (addingFollowUpId === app.id ? (
                            <span className="flex items-center gap-1">
                              <Input
                                type="date"
                                aria-label={`Follow-up date for ${job?.title ?? "Untitled role"}`}
                                value={draftFollowUpDate}
                                disabled={
                                  followUpMutation.isPending &&
                                  followUpMutation.variables?.id === app.id
                                }
                                className="h-7 w-[10.5rem] text-xs"
                                onChange={(e) => {
                                  const next = e.target.value;
                                  if (!next) return;
                                  setDraftFollowUpDate(next);
                                  followUpMutation.mutate(
                                    {
                                      id: app.id,
                                      follow_up_date: next,
                                    },
                                    {
                                      // Stay open on failure so the error
                                      // toast isn't the end of the attempt.
                                      // The picked date stays in state, so
                                      // the user can retry it as-is. On
                                      // success, close only if this row's
                                      // picker still holds what was saved.
                                      onSuccess: () => {
                                        const cur = followUpEditorRef.current;
                                        if (cur.id === app.id && cur.draft === next) {
                                          setAddingFollowUpId(null);
                                          setDraftFollowUpDate("");
                                        }
                                      },
                                    },
                                  );
                                }}
                              />
                              {followUpMutation.isError &&
                                followUpMutation.variables?.id === app.id &&
                                draftFollowUpDate && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 text-xs"
                                    onClick={() =>
                                      followUpMutation.mutate(
                                        {
                                          id: app.id,
                                          follow_up_date: draftFollowUpDate,
                                        },
                                        {
                                          onSuccess: () => {
                                            const cur = followUpEditorRef.current;
                                            if (
                                              cur.id === app.id &&
                                              cur.draft === draftFollowUpDate
                                            ) {
                                              setAddingFollowUpId(null);
                                              setDraftFollowUpDate("");
                                            }
                                          },
                                        },
                                      )
                                    }
                                  >
                                    Retry
                                  </Button>
                                )}
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-7 text-xs"
                                onClick={() => {
                                  setAddingFollowUpId(null);
                                  setDraftFollowUpDate("");
                                }}
                              >
                                Cancel
                              </Button>
                            </span>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs"
                              onClick={() => {
                                setDraftFollowUpDate("");
                                setAddingFollowUpId(app.id);
                              }}
                            >
                              Add follow-up
                            </Button>
                          ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      <RejectArchiveDialog
        open={Boolean(rejectTarget)}
        onOpenChange={(o) => !o && setRejectTarget(null)}
        jobTitle={rejectTarget?.title ?? ""}
        pending={statusMutation.isPending || archiveMutation.isPending}
        onDecide={handleRejectDecide}
      />
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  sublabel,
  to,
}: {
  icon: typeof FileText;
  label: string;
  value: string;
  sublabel?: string | undefined;
  to?: string | undefined;
}) {
  const body = (
    <>
      <Icon aria-hidden="true" className="size-5 text-primary" />
      <p className="mt-3 text-sm text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold">{value}</p>
      {sublabel && <p className="mt-0.5 text-xs text-muted-foreground">{sublabel}</p>}
    </>
  );

  if (!to) {
    return <div className="panel p-5">{body}</div>;
  }

  return (
    <Link to={to} className="panel block p-5 transition-colors hover:border-primary/40">
      {body}
    </Link>
  );
}
