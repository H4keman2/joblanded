import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { addJobInput, createJobForUser } from "@/lib/jobs.functions";
import { isRealDate } from "@/lib/dates";

export const APPLICATION_STATUSES = [
  "saved",
  "applied",
  "interviewing",
  "rejected",
  "offer",
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

// One shared wording for every status, so the Dashboard, the Applications
// page and the job workspace all call the same status the same thing.
export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  saved: "Saved",
  applied: "Applied",
  interviewing: "Interviewing",
  offer: "Offer",
  rejected: "Rejected",
};

// Adds `days` business days (Mon–Fri) to a "YYYY-MM-DD" date string, skipping
// weekends. Used to auto-suggest a follow-up date once a role is marked
// applied, so the user isn't left to work that out themselves.
export function addBusinessDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`);
  let remaining = days;
  while (remaining > 0) {
    d.setDate(d.getDate() + 1);
    const day = d.getDay(); // 0 = Sunday, 6 = Saturday
    if (day !== 0 && day !== 6) remaining--;
  }
  return d.toISOString().slice(0, 10);
}

// Dates stamped the first time a role moves past "saved". A straight-to-
// rejected move still records that an application happened, but gets no
// follow-up date — there is nobody left to follow up with, and stamping
// one left a permanent "Follow-up overdue" nag on the rejected row.
export function firstAppliedStamp(status: ApplicationStatus, appliedDate: string) {
  return status === "rejected"
    ? { date_applied: appliedDate }
    : { date_applied: appliedDate, follow_up_date: addBusinessDays(appliedDate, 2) };
}

const APPLICATION_COLUMNS =
  "id, status, date_applied, follow_up_date, follow_up_sent, notes, created_at, job_id, application_url";

export const listApplications = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("applications")
      .select(
        `${APPLICATION_COLUMNS}, jobs(title, company, location, pay_min, pay_max, source_url)`,
      )
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    // No lazy backfill here: a cleared follow_up_date is a deliberate user
    // choice, and re-stamping it on read would silently undo the clear.
    // First moves past "saved" still stamp the date at status-change time
    // (updateApplicationStatus / setJobStatus below).
    const apps = data ?? [];
    // Attach the newest logged email event per application, so the tracker
    // can show "last update" from what actually landed in the inbox rather
    // than only what the user remembered to edit by hand.
    if (apps.length > 0) {
      const { data: events, error: eventsError } = await context.supabase
        .from("application_events")
        .select("application_id, event_type, event_date, created_at")
        .eq("user_id", context.userId)
        .in(
          "application_id",
          apps.map((a) => a.id),
        )
        .order("created_at", { ascending: false });
      // Events are an enhancement, never a dependency: if that query fails
      // (e.g. the table's migration hasn't landed yet), the tracker must
      // still load with no last-event data rather than erroring the list.
      const latestByApp = new Map<string, { event_type: string; event_date: string | null }>();
      if (!eventsError) {
        for (const event of events ?? []) {
          if (event.application_id && !latestByApp.has(event.application_id)) {
            latestByApp.set(event.application_id, {
              event_type: event.event_type,
              event_date: event.event_date,
            });
          }
        }
      }
      return apps.map((app) => ({ ...app, last_event: latestByApp.get(app.id) ?? null }));
    }
    return apps.map((app) => ({ ...app, last_event: null }));
  });

// Lets someone add an application straight from this page (paste a posting, or
// just its URL) instead of going to Jobs first — creates the job and its
// application together. Reuses addJob's validator so both flows accept either
// pasted text or a URL the same way.
export const addApplication = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => addJobInput.parse(input))
  .handler(async ({ data, context }) => {
    const job = await createJobForUser(context.supabase, context.userId, data);

    const { data: application, error } = await context.supabase
      .from("applications")
      .select(
        `${APPLICATION_COLUMNS}, jobs(title, company, location, pay_min, pay_max, source_url)`,
      )
      .eq("user_id", context.userId)
      .eq("job_id", job.id)
      .single();
    if (error) throw new Error(error.message);
    return application;
  });

const updateStatusInput = z.object({
  id: z.string().uuid(),
  status: z.enum(APPLICATION_STATUSES),
  // Client-supplied local calendar date (YYYY-MM-DD); falls back to the
  // server date when absent so older callers keep working.
  appliedDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isRealDate, "Not a real calendar date")
    .optional(),
});

export const updateApplicationStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateStatusInput.parse(input))
  .handler(async ({ data, context }) => {
    const { data: existing, error: existingError } = await context.supabase
      .from("applications")
      .select("id, date_applied")
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (existingError) throw new Error(existingError.message);
    if (!existing) throw new Error("Application not found");

    // First time a role moves past "saved", stamp today as the applied date
    // and recommend a follow-up 2 business days out, so follow-up tracking
    // has a real anchor without asking the user to enter anything.
    const shouldStampApplied = data.status !== "saved" && !existing.date_applied;
    const appliedDate = data.appliedDate ?? new Date().toISOString().slice(0, 10);

    const { data: row, error } = await context.supabase
      .from("applications")
      .update({
        status: data.status,
        ...(shouldStampApplied ? firstAppliedStamp(data.status, appliedDate) : {}),
      })
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .select(APPLICATION_COLUMNS)
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

const jobStatusInput = z.object({
  jobId: z.string().uuid(),
  status: z.enum(APPLICATION_STATUSES),
  applicationUrl: z
    .string()
    .trim()
    .max(2000)
    .url()
    .refine((u) => /^https?:\/\//i.test(u), "Link must start with http(s)://")
    .nullable()
    .optional(),
  // Client-supplied local calendar date (YYYY-MM-DD); falls back to the
  // server date when absent so older callers keep working.
  appliedDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isRealDate, "Not a real calendar date")
    .optional(),
});

// Sets a posting's status straight from the Dashboard, keyed by the job rather
// than the application. Opens the application row if one is somehow missing,
// and stamps the applied / follow-up dates the same way the Applications page
// does the first time a role moves past "saved".
export const setJobStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => jobStatusInput.parse(input))
  .handler(async ({ data, context }) => {
    const { data: job, error: jobError } = await context.supabase
      .from("jobs")
      .select("id")
      .eq("id", data.jobId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (jobError) throw new Error(jobError.message);
    if (!job) throw new Error("Posting not found");

    const { data: existing, error: existingError } = await context.supabase
      .from("applications")
      .select("id, date_applied")
      .eq("job_id", data.jobId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (existingError) throw new Error(existingError.message);

    const appliedDate = data.appliedDate ?? new Date().toISOString().slice(0, 10);
    const shouldStampApplied = data.status !== "saved" && !existing?.date_applied;
    const values = {
      status: data.status,
      ...(data.applicationUrl === null
        ? { application_url: null }
        : data.applicationUrl
          ? { application_url: data.applicationUrl }
          : {}),
      ...(shouldStampApplied ? firstAppliedStamp(data.status, appliedDate) : {}),
    };

    const query = existing
      ? context.supabase
          .from("applications")
          .update(values)
          .eq("id", existing.id)
          .eq("user_id", context.userId)
      : context.supabase
          .from("applications")
          .insert({ ...values, user_id: context.userId, job_id: data.jobId });

    const { data: row, error } = await query.select(APPLICATION_COLUMNS).single();
    if (error) throw new Error(error.message);
    return row;
  });

const followUpInput = z.object({
  id: z.string().uuid(),
  follow_up_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isRealDate, "Not a real calendar date")
    .nullable()
    .optional(),
  follow_up_sent: z.boolean().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

// Lets the user nudge the suggested follow-up date, mark the follow-up as
// actually sent (which the UI shows as done rather than as a still-pending
// date), or keep free-form notes on the application (e.g. interview details).
// Each field is optional so each control on the page can update just the one
// thing it touched.
export const updateApplicationFollowUp = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => followUpInput.parse(input))
  .handler(async ({ data, context }) => {
    const values: {
      follow_up_date?: string | null;
      follow_up_sent?: boolean;
      notes?: string | null;
    } = {};
    if (data.follow_up_date !== undefined) values.follow_up_date = data.follow_up_date;
    if (data.follow_up_sent !== undefined) values.follow_up_sent = data.follow_up_sent;
    if (data.notes !== undefined) values.notes = data.notes;
    if (Object.keys(values).length === 0) throw new Error("Nothing to update");

    const { data: row, error } = await context.supabase
      .from("applications")
      .update(values)
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .select(APPLICATION_COLUMNS)
      .single();
    if (error) throw new Error(error.message);
    return row;
  });
