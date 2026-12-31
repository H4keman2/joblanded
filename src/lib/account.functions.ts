import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { isRealDate } from "@/lib/dates";

export const getProfile = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("profiles")
      .select(
        "id, full_name, phone, email_notifications, target_roles, pay_floor, preferred_location, work_style, willing_to_relocate",
      )
      .eq("user_id", context.userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  });

// Full name and phone only — the account's login email lives in Supabase
// Auth (auth.users), not this table, and is changed via supabase.auth.updateUser
// on the client so the confirmation-email flow applies. Keeping a second,
// separately-editable "email" here would let it drift from the real login
// email, which is exactly the confusing case this schema now avoids.
const profileInput = z.object({
  full_name: z.string().max(200).nullable(),
  phone: z.string().max(50).nullable(),
  email_notifications: z.boolean().optional(),
});

export const saveProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => profileInput.parse(input))
  .handler(async ({ data, context }) => {
    const values: {
      full_name?: string | null;
      phone?: string | null;
      email_notifications?: boolean;
    } = {
      full_name: data.full_name || null,
      phone: data.phone || null,
    };
    if (data.email_notifications !== undefined) {
      values.email_notifications = data.email_notifications;
    }

    const { data: existing, error: readError } = await context.supabase
      .from("profiles")
      .select("id")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (readError) throw new Error(readError.message);

    if (existing) {
      // A zero-row update (profile deleted in another tab between the read
      // above and this write) must not report success while the save
      // vanishes — same guard as the jobs/resume updates.
      const { data: row, error } = await context.supabase
        .from("profiles")
        .update(values)
        .eq("id", existing.id)
        .eq("user_id", context.userId)
        .select("id")
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!row) throw new Error("Your profile no longer exists — it may have been deleted.");
    } else {
      const { error } = await context.supabase
        .from("profiles")
        .insert({ ...values, user_id: context.userId });
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });

// Job-search preferences (Account page's "Job preferences" section). Kept
// apart from saveProfile so the contact-details form and the preferences
// form save independently. The Match feed reads these back: pay_floor hides
// postings whose stated pay tops out below it; preferred_location and
// work_style flag cards that don't line up. Everything nullable — unset
// preferences mean the feed applies no filtering or flagging.
const jobPreferencesInput = z.object({
  target_roles: z.string().trim().max(200).nullable(),
  pay_floor: z.number().int().nonnegative().max(10_000_000).nullable(),
  preferred_location: z.string().trim().max(200).nullable(),
  work_style: z.enum(["any", "remote", "hybrid", "onsite"]).nullable(),
  willing_to_relocate: z.boolean(),
});

export const saveJobPreferences = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => jobPreferencesInput.parse(input))
  .handler(async ({ data, context }) => {
    const values = {
      target_roles: data.target_roles || null,
      pay_floor: data.pay_floor,
      preferred_location: data.preferred_location || null,
      work_style: data.work_style === "any" ? null : data.work_style,
      willing_to_relocate: data.willing_to_relocate,
    };

    const { data: existing, error: readError } = await context.supabase
      .from("profiles")
      .select("id")
      .eq("user_id", context.userId)
      .maybeSingle();
    if (readError) throw new Error(readError.message);

    if (existing) {
      // A zero-row update (profile deleted in another tab between the read
      // above and this write) must not report success while the save
      // vanishes — same guard as the jobs/resume updates.
      const { data: row, error } = await context.supabase
        .from("profiles")
        .update(values)
        .eq("id", existing.id)
        .eq("user_id", context.userId)
        .select("id")
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!row) throw new Error("Your profile no longer exists — it may have been deleted.");
    } else {
      const { error } = await context.supabase
        .from("profiles")
        .insert({ ...values, user_id: context.userId });
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });
// self-service "download your data" export. Read-only, scoped to the
// caller's own rows via the authenticated (RLS) client.
export const exportAccountData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    // PostgREST caps a single response (~1000 rows by default), so an
    // unpaged select silently truncates a large account's export. Page
    // through each table in stable id order until a short page arrives.
    const PAGE_SIZE = 1000;
    const fetchAll = async <Row>(
      page: (
        from: number,
        to: number,
      ) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
    ): Promise<Row[]> => {
      const rows: Row[] = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await page(from, from + PAGE_SIZE - 1);
        if (error) throw new Error(error.message);
        rows.push(...(data ?? []));
        if (!data || data.length < PAGE_SIZE) return rows;
      }
    };
    const [profile, resumes, jobs, matches, tailoredDocuments, applications, applicationEvents] =
      await Promise.all([
        supabase.from("profiles").select("*").eq("user_id", userId).maybeSingle(),
        fetchAll((from, to) =>
          supabase.from("resumes").select("*").eq("user_id", userId).order("id").range(from, to),
        ),
        fetchAll((from, to) =>
          supabase.from("jobs").select("*").eq("user_id", userId).order("id").range(from, to),
        ),
        fetchAll((from, to) =>
          supabase.from("matches").select("*").eq("user_id", userId).order("id").range(from, to),
        ),
        fetchAll((from, to) =>
          supabase
            .from("tailored_documents")
            .select("*")
            .eq("user_id", userId)
            .order("id")
            .range(from, to),
        ),
        fetchAll((from, to) =>
          supabase
            .from("applications")
            .select("*")
            .eq("user_id", userId)
            .order("id")
            .range(from, to),
        ),
        // Logged email events are user data too — without them the export
        // silently drops the inbox history behind each application.
        fetchAll((from, to) =>
          supabase
            .from("application_events")
            .select("*")
            .eq("user_id", userId)
            .order("id")
            .range(from, to),
        ),
      ]);
    if (profile.error) throw new Error(profile.error.message);
    return {
      exported_at: new Date().toISOString(),
      profile: profile.data,
      resumes,
      jobs,
      matches,
      tailored_documents: tailoredDocuments,
      applications,
      application_events: applicationEvents,
    };
  });

// Permanently deletes everything the account owns, then the Supabase Auth
// user itself. Jobs and resumes are deleted first — matches, tailored
// documents and applications all carry ON DELETE CASCADE foreign keys back
// to jobs/resumes. Application events and rate-limit events have no such
// cascade (unmatched inbox events have a null application_id; rate-limit
// rows have no FK at all), so they are deleted explicitly. Deleting
// the auth user needs the service-role admin client (a normal user token
// can't remove its own auth.users row), imported dynamically per this
// project's convention for *.functions.ts files, which ship to the client
// bundle and so can't safely top-level-import a service-role module.
export const deleteAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;

    const { error: jobsError } = await supabase.from("jobs").delete().eq("user_id", userId);
    if (jobsError) throw new Error(jobsError.message);

    const { error: resumesError } = await supabase.from("resumes").delete().eq("user_id", userId);
    if (resumesError) throw new Error(resumesError.message);

    const { error: eventsError } = await supabase
      .from("application_events")
      .delete()
      .eq("user_id", userId);
    if (eventsError) throw new Error(eventsError.message);

    const { error: rateLimitError } = await supabase
      .from("rate_limit_events")
      .delete()
      .eq("user_id", userId);
    if (rateLimitError) throw new Error(rateLimitError.message);

    const { error: profileError } = await supabase.from("profiles").delete().eq("user_id", userId);
    if (profileError) throw new Error(profileError.message);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (authError) throw new Error(authError.message);

    return { ok: true };
  });

export const getApplicationStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        today: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .refine(isRealDate, "Not a real calendar date")
          .optional(),
      })
      .optional()
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // "This week" = the last 7 calendar days including today — gives the
    // stats strip something to say about recent momentum, not just totals.
    // Anchored on the caller's local date, not the server's UTC date: after
    // 7pm ET the UTC calendar day is already tomorrow, which used to drop
    // the oldest day's additions a day early.
    const today = data?.today ?? new Date().toISOString().slice(0, 10);
    const sevenDaysAgo = new Date(new Date(`${today}T00:00:00Z`).getTime() - 6 * 86_400_000)
      .toISOString()
      .slice(0, 10);

    // Per-status exact counts, not a status-column fetch: PostgREST caps a
    // response at ~1000 rows, so counting fetched rows would silently
    // under-report the funnel for a large tracker.
    const statuses = ["saved", "applied", "interviewing", "offer", "rejected"] as const;
    const [resumes, tailored, jobs, statusCounts, jobsThisWeek, applicationsThisWeek] =
      await Promise.all([
        supabase.from("resumes").select("id", { count: "exact", head: true }).eq("user_id", userId),
        supabase
          .from("tailored_documents")
          .select("id", { count: "exact", head: true })
          .eq("user_id", userId)
          .eq("type", "tailor_version"),
        supabase.from("jobs").select("id", { count: "exact", head: true }).eq("user_id", userId),
        Promise.all(
          statuses.map((status) =>
            supabase
              .from("applications")
              .select("id", { count: "exact", head: true })
              .eq("user_id", userId)
              .eq("status", status),
          ),
        ),
        supabase
          .from("jobs")
          .select("id", { count: "exact", head: true })
          .eq("user_id", userId)
          .gte("date_added", sevenDaysAgo),
        supabase
          .from("applications")
          .select("id", { count: "exact", head: true })
          .eq("user_id", userId)
          .neq("status", "saved")
          .gte("date_applied", sevenDaysAgo),
      ]);

    if (resumes.error) throw new Error(resumes.error.message);
    if (tailored.error) throw new Error(tailored.error.message);
    if (jobs.error) throw new Error(jobs.error.message);
    for (const result of statusCounts) {
      if (result.error) throw new Error(result.error.message);
    }
    if (jobsThisWeek.error) throw new Error(jobsThisWeek.error.message);
    if (applicationsThisWeek.error) throw new Error(applicationsThisWeek.error.message);

    const byStatus = { saved: 0, applied: 0, interviewing: 0, offer: 0, rejected: 0 };
    statuses.forEach((status, i) => {
      byStatus[status] = statusCounts[i]?.count ?? 0;
    });
    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);

    return {
      resumesCount: resumes.count ?? 0,
      tailoredVersionsCount: tailored.count ?? 0,
      jobsCount: jobs.count ?? 0,
      jobsAddedThisWeek: jobsThisWeek.count ?? 0,
      applicationsThisWeek: applicationsThisWeek.count ?? 0,
      applications: { ...byStatus, total },
    };
  });
