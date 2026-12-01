import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  listApplications,
  setJobStatus,
  STATUS_LABELS,
  type ApplicationStatus,
} from "@/lib/applications.functions";
import { formatDate, todayStr } from "@/lib/dates";

// Same client-side pre-check as the other posting-link forms: a bare
// "example.com/jobs" is almost always a missing https:// rather than a real
// posting, so catch it here with copy a person can act on.
function isFullUrl(value: string) {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

// Lets the user close the loop from the tailoring workspace: once they've sent
// the tailored resume, mark the posting applied and keep the link to where
// they applied so the tracker can open it later.

export function ApplyPanel({ jobId, sourceUrl }: { jobId: string; sourceUrl: string | null }) {
  const qc = useQueryClient();
  const fetchApps = useServerFn(listApplications);
  const apply = useServerFn(setJobStatus);
  const apps = useQuery({ queryKey: ["applications"], queryFn: () => fetchApps() });
  const app = apps.data?.find((a) => a.job_id === jobId);
  const [url, setUrl] = useState("");
  const [editing, setEditing] = useState(false);

  const mutation = useMutation({
    mutationFn: (input: { applicationUrl?: string | null | undefined; clearing?: boolean }) =>
      apply({
        data: {
          jobId,
          status: app && app.status !== "saved" ? (app.status as "applied") : "applied",
          ...(input.applicationUrl === null
            ? { applicationUrl: null }
            : input.applicationUrl
              ? { applicationUrl: input.applicationUrl }
              : {}),
          appliedDate: todayStr(),
        },
      }),
    onSuccess: async (_r, v) => {
      toast.success(
        v.clearing ? "Application link removed" : "Marked as applied — it's now in your tracker",
      );
      setUrl("");
      setEditing(false);
      await Promise.all(
        ["applications", "jobs", "application-stats"].map((k) =>
          qc.invalidateQueries({ queryKey: [k] }),
        ),
      );
    },
    onError: (e: Error) =>
      toast.error(
        e.message.includes("2000")
          ? "That link is too long to save — paste a shorter link."
          : e.message.includes("url")
            ? "Enter a valid link starting with https://"
            : e.message,
      ),
  });

  if (apps.isLoading) {
    return (
      <div
        role="status"
        className="mt-5 h-16 animate-pulse rounded-lg border border-border bg-secondary/30"
      >
        <span className="sr-only">Loading application status…</span>
      </div>
    );
  }

  if (apps.isError) {
    return (
      <div className="mt-5 rounded-lg border border-border bg-secondary/30 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">
            We couldn't load this posting's application status. Your connection may have dropped.
          </p>
          <Button
            size="sm"
            variant="secondary"
            disabled={apps.isFetching}
            onClick={() => void apps.refetch()}
          >
            Try again
          </Button>
        </div>
      </div>
    );
  }

  const status = app?.status ?? "saved";

  const applied = status !== "saved";
  const link = app?.application_url ?? null;

  return (
    <div className="mt-5 rounded-lg border border-border bg-secondary/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          Status:{" "}
          <span className="text-primary">
            {STATUS_LABELS[status as ApplicationStatus] ?? status}
          </span>
          {app?.date_applied && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              applied {formatDate(app.date_applied)}
            </span>
          )}
        </p>
        {applied && (
          <Link to="/applications" className="text-xs text-primary underline">
            Open in tracker
          </Link>
        )}
      </div>
      {app?.notes && (
        <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">{app.notes}</p>
      )}
      {link && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            aria-label="View application (opens in new tab)"
            className="block max-w-full truncate text-xs text-primary underline"
          >
            {link}
          </a>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs"
            onClick={() => {
              setUrl(link);
              setEditing(true);
            }}
          >
            Edit link
          </Button>
        </div>
      )}
      {(!applied || !link || editing) && (
        <form
          noValidate
          className="mt-3 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            const link = url.trim();
            if (link && !isFullUrl(link)) {
              toast.error("That link needs a full address — paste it starting with https://");
              return;
            }
            // Clearing the field while editing removes the saved link; an
            // empty first save just leaves it unset.
            mutation.mutate({
              applicationUrl: editing && !link ? null : link || undefined,
              clearing: editing && !link,
            });
          }}
        >
          <Input
            type="url"
            inputMode="url"
            autoComplete="url"
            maxLength={2000}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={
              sourceUrl ? `Application link (e.g. ${sourceUrl})` : "Application link (optional)"
            }
            aria-label="Application link"
            className="h-9 text-sm"
          />
          <Button
            type="submit"
            size="sm"
            disabled={mutation.isPending || (applied && !editing && !url.trim())}
          >
            {mutation.isPending && (
              <Loader2 aria-hidden="true" className="mr-1.5 h-4 w-4 animate-spin" />
            )}
            {applied ? (editing && !url.trim() ? "Remove link" : "Save link") : "I applied"}
          </Button>
          {editing && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setUrl(link ?? "");
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          )}
        </form>
      )}
    </div>
  );
}
