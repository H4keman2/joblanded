import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { addJob, POSTING_TEXT_MAX } from "@/lib/jobs.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { launchPath } from "@/lib/launch-path";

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

type SaveSearch = { url?: string | undefined; text?: string | undefined };

export const Route = createFileRoute("/_authenticated/save")({
  validateSearch: (search: Record<string, unknown>): SaveSearch => ({
    url: typeof search["url"] === "string" ? search["url"] : undefined,
    text: typeof search["text"] === "string" ? search["text"] : undefined,
  }),
  // The installed PWA's start_url was /save until Nov 17, so a home-screen
  // icon created before then still cold-starts the app on Quick save even
  // though the manifest now says /dashboard. Bounce that launch to the
  // dashboard — but only a genuine cold launch: share targets (search params),
  // in-app navigation to Quick save, and reloads of it must keep landing here.
  beforeLoad: ({ search }) => {
    if (search.url || search.text) return;
    if (launchPath !== "/save") return;
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (!standalone) return;
    if (document.referrer !== "") return;
    const navType = (
      performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined
    )?.type;
    if (navType !== "navigate") return;
    throw redirect({ to: "/dashboard", replace: true });
  },
  head: () => ({
    meta: [
      { title: "Quick save a posting — JobLanded" },
      {
        name: "description",
        content: "Save a job posting from your phone in one step and pick it up on any device.",
      },
      { property: "og:title", content: "Quick save a posting — JobLanded" },
      {
        property: "og:description",
        content: "Save a job posting from your phone and pick it up on any device.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: QuickSavePage,
});

function QuickSavePage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const create = useServerFn(addJob);

  const [sourceUrl, setSourceUrl] = useState(search.url ?? "");
  // Share-target text bypasses the textarea's maxLength — cap it to what
  // the server keeps so the form never holds text that would be dropped.
  const [description, setDescription] = useState((search.text ?? "").slice(0, POSTING_TEXT_MAX));

  const save = useMutation({
    mutationFn: () =>
      create({ data: { description: description.trim(), sourceUrl: sourceUrl.trim() } }),
    onSuccess: (job) => {
      toast.success(
        job.restored
          ? "Restored from archived — it's on your Jobs page now"
          : job.alreadySaved
            ? "Already saved — it's on your Jobs page now"
            : "Saved — it's on your Jobs page now",
      );
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      void navigate({ to: "/jobs" });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="panel space-y-5 p-6 sm:p-8">
      <div>
        <h1 className="text-2xl font-semibold">Quick save</h1>
        <p className="mt-2 max-w-xl text-sm text-muted-foreground">
          Drop in a posting link — or paste the text if the page needs a login. It's saved to your
          account, so it shows up on your Jobs page wherever you sign in next.
        </p>
      </div>

      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const link = sourceUrl.trim();
          if (!description.trim() && !link) {
            toast.error("Add a posting link or some posting text first.");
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
          save.mutate();
        }}
      >
        <div>
          <Label htmlFor="quick-url">Posting link</Label>
          <Input
            id="quick-url"
            type="url"
            inputMode="url"
            autoComplete="url"
            maxLength={2000}
            autoFocus
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            placeholder="https://…"
            className="mt-1.5"
          />
        </div>
        <div>
          <Label htmlFor="quick-text">Posting text (optional)</Label>
          <Textarea
            id="quick-text"
            rows={6}
            maxLength={POSTING_TEXT_MAX}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Paste the posting here if the link needs a login…"
            className="mt-1.5"
            aria-describedby={
              description.trim().length < 80 && !sourceUrl.trim() ? "quick-text-hint" : undefined
            }
          />
          {description.trim().length < 80 && !sourceUrl.trim() && (
            <p id="quick-text-hint" className="mt-1.5 text-xs text-muted-foreground">
              {80 - description.trim().length} more characters needed — paste the full posting, or
              add a posting link instead.
            </p>
          )}
        </div>
        <Button type="submit" className="w-full sm:w-auto" disabled={save.isPending}>
          {save.isPending && <Loader2 aria-hidden="true" className="mr-1.5 h-4 w-4 animate-spin" />}
          Save posting
        </Button>
        {save.isPending && (
          <span className="sr-only" role="status">
            Saving posting…
          </span>
        )}
      </form>

      <p className="text-xs text-muted-foreground">
        Tip: add this page to your phone's home screen — then saving a posting you spot on the go is
        two taps.
      </p>
    </div>
  );
}
