import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { matchPostings } from "@/lib/postings.functions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Hint } from "@/components/ui/hint";
import { ProUpsell } from "@/components/ProUpsell";
import { usePro, toastProError } from "@/lib/pro-store";
import { Loader2, Search } from "lucide-react";

export const Route = createFileRoute("/_authenticated/posting-search")({
  head: () => ({
    meta: [
      { title: "Posting search — JobLanded" },
      {
        name: "description",
        content:
          "Paste several job postings at once and see which roles each section of your resume matches best.",
      },
      { property: "og:title", content: "Posting search — JobLanded" },
      {
        property: "og:description",
        content: "Compare several postings against every section of your resume in one pass.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: PostingSearchPage,
});

function scoreTone(score: number) {
  if (score >= 75) return "bg-primary/15 text-primary";
  if (score >= 50) return "bg-secondary text-foreground";
  return "bg-muted text-muted-foreground";
}

function PostingSearchPage() {
  const run = useServerFn(matchPostings);
  const [text, setText] = useState("");
  const pro = usePro();

  const match = useMutation({
    mutationFn: (value: string) => run({ data: { text: value, licenseKey: pro.key ?? "" } }),
    onError: (error) => {
      toastProError(error);
    },
  });

  const result = match.data;
  // Hoisted: inside the `result &&` branch below, TS narrows `match` to its
  // success variant, so `match.isError` / `match.mutate` read as `never`
  // there. Capture the pieces the stale-result note needs up front.
  const compareFailed = match.isError;
  const comparePending = match.isPending;
  const retryCompare = () => match.mutate(text);

  return (
    <div className="space-y-6">
      <div className="panel p-5 sm:p-8">
        <h1 className="text-2xl font-semibold">Posting search</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          Paste up to 8 postings at once, separated by a line with three dashes (
          <code className="rounded bg-secondary px-1">---</code>). You'll get a grid showing which
          role each part of your resume — summary, skills, experience, achievements, education —
          speaks to best.
        </p>

        {pro.loaded && !pro.isPro ? (
          <div className="mt-6">
            <ProUpsell feature="Posting search" />
          </div>
        ) : (
          <form
            className="mt-6 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              match.mutate(text);
            }}
          >
            <div>
              <Label htmlFor="postings">Job postings</Label>
              <Textarea
                id="postings"
                aria-describedby={text.trim().length < 80 ? "postings-hint" : undefined}
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={14}
                placeholder={"Paste posting one…\n\n---\n\nPaste posting two…"}
                className="mt-1.5"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={match.isPending || text.trim().length < 80}>
                {match.isPending ? (
                  <Loader2 aria-hidden="true" className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Search aria-hidden="true" className="mr-1.5 h-4 w-4" />
                )}
                Compare postings
              </Button>
              {(text !== "" || match.data || match.isError) && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={match.isPending}
                  onClick={() => {
                    setText("");
                    match.reset();
                  }}
                >
                  Start over
                </Button>
              )}
            </div>
            {text.trim().length < 80 && (
              <p id="postings-hint" className="text-xs text-muted-foreground">
                {80 - text.trim().length} more characters needed — paste a fuller posting to
                compare.
              </p>
            )}
          </form>
        )}
      </div>

      {match.isError && !result && (
        <div className="panel space-y-2 p-5 sm:p-8">
          <p className="text-sm text-muted-foreground">
            We couldn&apos;t compare those postings. Your connection may have dropped.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => match.mutate(text)}
            disabled={match.isPending}
          >
            Try again
          </Button>
        </div>
      )}

      {match.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {result ? "Comparing your new postings…" : "Comparing your postings…"}
        </p>
      )}

      {result && (
        <>
          {compareFailed && (
            <div className="panel space-y-2 p-5 sm:p-8">
              <p className="text-sm text-muted-foreground">
                We couldn&apos;t refresh the comparison — showing your last results. Your connection
                may have dropped.
              </p>
              <Button
                size="sm"
                variant="secondary"
                onClick={retryCompare}
                disabled={comparePending}
              >
                Try again
              </Button>
            </div>
          )}
          <div
            className={`panel overflow-x-auto p-5 sm:p-8 ${match.isPending ? "opacity-60" : ""}`}
            aria-busy={match.isPending || undefined}
          >
            <h2 className="text-lg font-semibold">Section-by-section fit</h2>
            <p role="status" className="mt-1 text-sm text-muted-foreground">
              {result.postings.length} posting{result.postings.length === 1 ? "" : "s"} compared
              against {result.sections.length} resume sections. The strongest role for each section
              is outlined.
              {result.dropped > 0 &&
                ` ${result.dropped} more posting${result.dropped === 1 ? " was" : "s were"} past the 8-posting limit and not compared — run them in a second batch.`}
            </p>

            <table className="mt-6 w-full min-w-[640px] border-separate border-spacing-1 text-sm">
              <thead>
                <tr>
                  <th scope="col" className="text-left font-medium text-muted-foreground">
                    Resume section
                  </th>
                  {result.postings.map((p) => (
                    <th key={p.index} scope="col" className="text-left font-medium">
                      <div>{p.title}</div>
                      <div className="text-xs font-normal text-muted-foreground">
                        {p.company ?? "Company not stated"} · overall {p.overall}%
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.sections.map((section) => {
                  const best = Math.max(
                    ...result.postings.map(
                      (p) => p.sections.find((s) => s.section === section)?.score ?? 0,
                    ),
                  );
                  return (
                    <tr key={section}>
                      <th
                        scope="row"
                        className="whitespace-nowrap pr-4 text-left align-top font-medium"
                      >
                        {section}
                      </th>
                      {result.postings.map((p) => {
                        const cell = p.sections.find((s) => s.section === section);
                        const score = cell?.score ?? 0;
                        const isBest = score === best && best > 0;
                        return (
                          <td key={p.index} className="align-top">
                            <Hint
                              tip={
                                cell?.evidence.length
                                  ? `Matches on: ${cell.evidence.join("; ")}`
                                  : "No clear supporting evidence found in this section."
                              }
                            >
                              <div
                                tabIndex={0}
                                className={`rounded-md px-3 py-2 ${scoreTone(score)} ${
                                  isBest ? "ring-2 ring-primary" : ""
                                }`}
                              >
                                <div className="font-semibold">{score}%</div>
                                {isBest && <span className="sr-only">, strongest match</span>}
                                {cell?.gap && (
                                  <div className="mt-1 text-xs opacity-80">Missing: {cell.gap}</div>
                                )}
                              </div>
                            </Hint>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="panel p-5 sm:p-8">
            <h2 className="text-lg font-semibold">Where each section lands best</h2>
            <ul className="mt-4 space-y-3">
              {result.sections.map((section) => {
                const ranked = result.postings
                  .map((p) => ({ p, cell: p.sections.find((s) => s.section === section) }))
                  .sort((a, b) => (b.cell?.score ?? 0) - (a.cell?.score ?? 0));
                const top = ranked[0];
                if (!top) return null;
                // A 0% top score means no posting supports this section — don't
                // crown one as its best landing spot.
                if ((top.cell?.score ?? 0) === 0) {
                  return (
                    <li
                      key={section}
                      className="border-b border-border pb-3 last:border-0 last:pb-0"
                    >
                      <p className="text-sm font-medium">
                        {section} →{" "}
                        <span className="text-muted-foreground">No strong match yet</span>
                      </p>
                    </li>
                  );
                }
                return (
                  <li key={section} className="border-b border-border pb-3 last:border-0 last:pb-0">
                    <p className="text-sm font-medium">
                      {section} → {top.p.title}
                      <span className="ml-2 text-muted-foreground">{top.cell?.score ?? 0}%</span>
                    </p>
                    {top.cell?.evidence.length ? (
                      <p className="mt-1 text-sm text-muted-foreground">
                        Because of: {top.cell.evidence.join(", ")}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
