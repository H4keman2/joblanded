import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { usePro } from "@/lib/pro-store";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  deleteAccount,
  exportAccountData,
  getProfile,
  saveJobPreferences,
  saveProfile,
} from "@/lib/account.functions";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Hint } from "@/components/ui/hint";
import { PASSWORD_HINT, passwordIssue } from "@/lib/password";
import { todayStr } from "@/lib/dates";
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
import { Download, Eye, EyeOff, Loader2 } from "lucide-react";

export const Route = createFileRoute("/_authenticated/account")({
  head: () => ({
    meta: [
      { title: "Account — JobLanded" },
      {
        name: "description",
        content:
          "Update your name and phone number, change your email or password, download your data, or delete your account.",
      },
      { property: "og:title", content: "Account — JobLanded" },
      { property: "og:description", content: "Manage your JobLanded profile and account." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AccountPage,
});

function downloadJson(payload: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function AccountPage() {
  const fetchProfile = useServerFn(getProfile);
  const persistProfile = useServerFn(saveProfile);
  const runExport = useServerFn(exportAccountData);
  const runDeleteAccount = useServerFn(deleteAccount);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const {
    data: profile,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["profile"],
    queryFn: () => fetchProfile(),
  });

  const { data: authUser, isError: authUserError } = useQuery({
    queryKey: ["auth-user"],
    queryFn: async () => {
      const { data, error } = await supabase.auth.getUser();
      if (error) throw error;
      return data.user;
    },
  });

  const [form, setForm] = useState({ full_name: "", phone: "", email_notifications: true });
  // Latest form values, so onSave can tell edits made while a save was in
  // flight apart from the values it submitted.
  const formRef = useRef(form);
  formRef.current = form;
  const [saving, setSaving] = useState(false);
  // JSON.stringify(form) as of the last load/save; used to detect unsaved
  // profile edits. Scoped to the Profile section only — email/password,
  // sessions, and the danger zone are separate flows.
  const [snapshot, setSnapshot] = useState<string | null>(null);

  // Hydrate the form once only: a background refetch (window focus,
  // reconnect, or saving Job Preferences below) must not overwrite
  // unsaved edits or disarm the beforeunload guard. Mirrors the
  // JobPreferencesSection guard in this file and the resume.tsx fix.
  const [profileLoaded, setProfileLoaded] = useState(false);

  useEffect(() => {
    if (profile && !profileLoaded) {
      const initial = {
        full_name: profile.full_name ?? "",
        phone: profile.phone ?? "",
        email_notifications: profile.email_notifications ?? true,
      };
      setForm(initial);
      setSnapshot(JSON.stringify(initial));
      setProfileLoaded(true);
    }
  }, [profile, profileLoaded]);

  const isDirty = snapshot !== null && JSON.stringify(form) !== snapshot;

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

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const submitted = form;
      const saved = {
        full_name: submitted.full_name.trim(),
        phone: submitted.phone.trim(),
        email_notifications: submitted.email_notifications,
      };
      await persistProfile({
        data: saved,
      });
      // Only adopt the trimmed saved values if the form still holds what
      // was submitted — edits typed while the save was in flight must not
      // be wiped. The snapshot always advances to the saved state, so any
      // such edits correctly read as unsaved.
      if (JSON.stringify(formRef.current) === JSON.stringify(submitted)) {
        setForm(saved);
      }
      setSnapshot(JSON.stringify(saved));
      await queryClient.invalidateQueries({ queryKey: ["profile"] });
      toast.success("Profile updated");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save your profile");
    } finally {
      setSaving(false);
    }
  }

  // --- Email ---
  const [changingEmail, setChangingEmail] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const newEmailRef = useRef(newEmail);
  newEmailRef.current = newEmail;
  const emailMutation = useMutation({
    mutationFn: async (email: string) => {
      const { error } = await supabase.auth.updateUser({ email });
      if (error) throw error;
    },
    onSuccess: (_r, email) => {
      toast.success(`Confirmation link sent to ${email}. Click it to finish changing your email.`);
      // Only close/clear if the field still holds what was submitted —
      // a correction typed while the request was in flight must survive.
      if (newEmailRef.current === email) {
        setChangingEmail(false);
        setNewEmail("");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // --- Password ---
  const [changingPassword, setChangingPassword] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const newPasswordRef = useRef(newPassword);
  newPasswordRef.current = newPassword;
  const passwordMutation = useMutation({
    mutationFn: async (password: string) => {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
    },
    onSuccess: (_r, password) => {
      toast.success("Password updated");
      // Same mid-flight guard as the email form: edits typed while the
      // update was in flight are a new intended password, not leftovers.
      if (newPasswordRef.current === password) {
        setChangingPassword(false);
        setNewPassword("");
        setConfirmPassword("");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  function onSubmitPassword(e: React.FormEvent) {
    e.preventDefault();
    const issue = passwordIssue(newPassword);
    if (issue) {
      toast.error(issue);
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords don't match.");
      return;
    }
    passwordMutation.mutate(newPassword);
  }

  // --- Sessions ---
  const [signingOut, setSigningOut] = useState(false);
  async function signOut() {
    setSigningOut(true);
    await queryClient.cancelQueries();
    queryClient.clear();
    try {
      await supabase.auth.signOut({ scope: "local" });
    } finally {
      setSigningOut(false);
      navigate({ to: "/auth", replace: true });
    }
  }

  const signOutEverywhereMutation = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.auth.signOut({ scope: "global" });
      if (error) throw error;
    },
    onSuccess: async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      navigate({ to: "/auth", replace: true });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // --- Export ---
  const exportMutation = useMutation({
    mutationFn: () => runExport(),
    onSuccess: (payload) => {
      downloadJson(payload, `joblanded-export-${todayStr()}.json`);
      toast.success("Your data was downloaded.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // --- Delete account ---
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const deleteMutation = useMutation({
    mutationFn: () => runDeleteAccount(),
    onSuccess: async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      await supabase.auth.signOut({ scope: "local" });
      toast.success("Your account and data have been deleted.");
      navigate({ to: "/", replace: true });
    },
    onError: (e: Error) => {
      // Keep the dialog open on failure: closing it also wipes the typed email
      // confirmation (onOpenChange clears it), forcing the user to retype it.
      toast.error(e.message);
    },
  });

  const canConfirmDelete =
    !!authUser?.email && deleteConfirmText.trim().toLowerCase() === authUser.email.toLowerCase();

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-semibold">Account</h1>
        <p className="mt-1 text-sm text-muted-foreground">Manage your profile, login and data.</p>
      </div>

      <ProLicenseSection />

      <section className="panel max-w-xl space-y-1 p-6">
        <h2 className="text-lg font-semibold">Profile</h2>
        <p className="text-sm text-muted-foreground">
          Your name and phone are used when tailoring resumes and cover letters.
        </p>
        {isError && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">
              We could not load your profile. Your connection may have dropped.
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
        <form onSubmit={onSave} className="mt-4 space-y-5">
          <div className="space-y-2">
            <Label htmlFor="full_name">Full name</Label>
            <Input
              id="full_name"
              autoComplete="name"
              maxLength={200}
              value={form.full_name}
              onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))}
              placeholder={isLoading ? "Loading…" : "Jane Doe"}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="phone">Phone</Label>
            <Input
              id="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              maxLength={50}
              value={form.phone}
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
              placeholder="+1 555 000 1234"
            />
          </div>
          <div className="flex items-start gap-3">
            <input
              id="email_notifications"
              type="checkbox"
              className="mt-1 h-4 w-4 accent-primary"
              checked={form.email_notifications}
              onChange={(e) => setForm((f) => ({ ...f, email_notifications: e.target.checked }))}
            />
            <div>
              <Label htmlFor="email_notifications">Follow-up reminder emails</Label>
              <p className="text-sm text-muted-foreground">
                Email me when an application follow-up is due.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={saving || isLoading || isError}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
            {isDirty && (
              <span className="text-xs text-muted-foreground" aria-live="polite">
                Unsaved changes
              </span>
            )}
          </div>
        </form>
      </section>

      <JobPreferencesSection />

      <section className="panel max-w-xl space-y-5 p-6">
        <div>
          <h2 className="text-lg font-semibold">Login &amp; security</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Your email is what you sign in with — changing it requires confirming the new address.
          </p>
        </div>

        <div className="space-y-2 border-t border-border pt-5">
          <Label>Email address</Label>
          <p className="text-sm text-foreground">
            {authUser?.email ?? (authUserError ? "Couldn't load your sign-in email." : "Loading…")}
          </p>
          {changingEmail ? (
            <form
              className="mt-2 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const email = newEmail.trim();
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                  toast.error("That doesn't look like an email address — check it and try again.");
                  return;
                }
                emailMutation.mutate(email);
              }}
            >
              <Input
                type="email"
                aria-label="New email address"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="new@email.com"
                inputMode="email"
                autoComplete="email"
              />
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={emailMutation.isPending || !newEmail.trim()}
                >
                  {emailMutation.isPending ? (
                    <Loader2 aria-hidden="true" className="mr-1.5 size-4 animate-spin" />
                  ) : null}
                  Send confirmation
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setChangingEmail(false);
                    setNewEmail("");
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-1"
              onClick={() => setChangingEmail(true)}
            >
              Change email
            </Button>
          )}
        </div>

        <div className="space-y-2 border-t border-border pt-5">
          <Label>Password</Label>
          {changingPassword ? (
            <form onSubmit={onSubmitPassword} className="mt-2 space-y-3">
              <div className="relative">
                <Input
                  type={showPassword ? "text" : "password"}
                  aria-label="New password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password"
                  autoComplete="new-password"
                  className="pr-10"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{PASSWORD_HINT}</p>
              <div className="relative">
                <Input
                  type={showPassword ? "text" : "password"}
                  aria-label="Confirm new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  autoComplete="new-password"
                  className="pr-10"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </Button>
              </div>
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={passwordMutation.isPending}>
                  {passwordMutation.isPending ? (
                    <Loader2 aria-hidden="true" className="mr-1.5 size-4 animate-spin" />
                  ) : null}
                  Update password
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setChangingPassword(false);
                    setNewPassword("");
                    setConfirmPassword("");
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <div>
              <p className="text-sm text-muted-foreground">••••••••</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => setChangingPassword(true)}
              >
                Change password
              </Button>
            </div>
          )}
        </div>
      </section>

      <section className="panel max-w-xl space-y-4 p-6">
        <div>
          <h2 className="text-lg font-semibold">Sessions</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Sign out of this browser, or everywhere you're currently signed in.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={signOut} disabled={signingOut}>
            {signingOut ? (
              <Loader2 aria-hidden="true" className="mr-1.5 size-4 animate-spin" />
            ) : null}
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
          <AlertDialog>
            <Hint tip="Ends every active session for your account, on every device.">
              <AlertDialogTrigger asChild>
                <Button variant="outline" disabled={signOutEverywhereMutation.isPending}>
                  {signOutEverywhereMutation.isPending ? (
                    <Loader2 aria-hidden="true" className="mr-1.5 size-4 animate-spin" />
                  ) : null}
                  Sign out everywhere
                </Button>
              </AlertDialogTrigger>
            </Hint>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Sign out everywhere?</AlertDialogTitle>
                <AlertDialogDescription>
                  You&apos;ll be signed out on this device and every other device, and will need to
                  sign in again.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => signOutEverywhereMutation.mutate()}>
                  Sign out everywhere
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </section>

      <section className="panel max-w-xl space-y-4 p-6">
        <div>
          <h2 className="text-lg font-semibold">Your data</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Download a copy of everything JobLanded has for your account: your profile, resumes,
            saved jobs, matches, tailored documents and applications.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => exportMutation.mutate()}
          disabled={exportMutation.isPending}
        >
          {exportMutation.isPending ? (
            <Loader2 aria-hidden="true" className="mr-1.5 size-4 animate-spin" />
          ) : (
            <Download aria-hidden="true" className="mr-1.5 size-4" />
          )}
          Download your data
        </Button>
      </section>

      <section
        className="panel max-w-xl space-y-4 p-6"
        style={{ borderColor: "var(--destructive)" }}
      >
        <div>
          <h2 className="text-lg font-semibold text-destructive">Danger zone</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Permanently deletes your account and every resume, job, match, tailored document and
            application tied to it. This can't be undone.
          </p>
        </div>
        <AlertDialog
          open={deleteDialogOpen}
          onOpenChange={(open) => {
            setDeleteDialogOpen(open);
            if (!open) setDeleteConfirmText("");
          }}
        >
          <AlertDialogTrigger asChild>
            <Button variant="destructive">Delete account</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete your account?</AlertDialogTitle>
              <AlertDialogDescription>
                This permanently deletes your profile, resumes, saved jobs, matches, tailored
                documents and applications, and signs you out everywhere. This can't be undone.{" "}
                {authUserError ? (
                  "Your sign-in email could not be loaded — refresh the page before deleting your account."
                ) : (
                  <>
                    Type <span className="font-medium text-foreground">{authUser?.email}</span> to
                    confirm.
                  </>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <Input
              aria-label="Type your email address to confirm deletion"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder={authUser?.email ?? ""}
              autoComplete="off"
            />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleteMutation.isPending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={!canConfirmDelete || deleteMutation.isPending}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={(e) => {
                  e.preventDefault();
                  if (!canConfirmDelete) return;
                  deleteMutation.mutate();
                }}
              >
                {deleteMutation.isPending ? (
                  <Loader2 aria-hidden="true" className="mr-1.5 size-4 animate-spin" />
                ) : null}
                Delete my account
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>
    </div>
  );
}

function ProLicenseSection() {
  const pro = usePro();
  const [value, setValue] = useState("");
  return (
    <section className="panel max-w-xl space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold">JobLanded Pro</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {pro.isPro
            ? "Pro is active on this device. AI tailoring, match scores, recommendations and posting search are unlocked."
            : "Paste the license key from your Gumroad receipt to unlock AI features."}{" "}
          {!pro.isPro && (
            <Link to="/pro" className="text-primary underline">
              Haven't bought yet? See Pro
            </Link>
          )}
        </p>
      </div>
      {pro.isPro ? (
        <div className="flex items-center gap-3">
          <code className="rounded bg-secondary px-2 py-1 text-xs">
            {pro.key?.slice(0, 4)}…{pro.key?.slice(-4)}
          </code>
          <Button variant="outline" size="sm" onClick={pro.deactivate}>
            Deactivate
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await pro.activate(value.trim().toUpperCase())) {
              setValue("");
              toast.success("JobLanded Pro activated");
            }
          }}
        >
          <Label htmlFor="license-key" className="sr-only">
            License key
          </Label>
          <Input
            id="license-key"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              pro.clearError();
            }}
            placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX"
            className="min-w-0 flex-1"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <Button type="submit" disabled={pro.checking || value.trim().length < 8}>
            {pro.checking && <Loader2 aria-hidden="true" className="mr-1.5 h-4 w-4 animate-spin" />}
            Activate
          </Button>
        </form>
      )}
      {pro.error && (
        <p role="alert" className="text-sm text-destructive">
          {pro.error}
        </p>
      )}
    </section>
  );
}

const WORK_STYLES = [
  { value: "any", label: "Any work style" },
  { value: "remote", label: "Remote" },
  { value: "hybrid", label: "Hybrid" },
  { value: "onsite", label: "On-site" },
] as const;

type WorkStyleValue = (typeof WORK_STYLES)[number]["value"];

// Job-search preferences that steer the Match feed: the pay floor hides
// below-floor postings there, and location / work style flag cards that
// don't line up. Saved separately from the Profile form above so the two
// never block each other.
function JobPreferencesSection() {
  const fetchProfile = useServerFn(getProfile);
  const persist = useServerFn(saveJobPreferences);
  const queryClient = useQueryClient();

  const {
    data: profile,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["profile"],
    queryFn: () => fetchProfile(),
  });

  const [form, setForm] = useState<{
    target_roles: string;
    pay_floor: string;
    preferred_location: string;
    work_style: WorkStyleValue;
    willing_to_relocate: boolean;
  }>({
    target_roles: "",
    pay_floor: "",
    preferred_location: "",
    work_style: "any",
    willing_to_relocate: false,
  });
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  // Latest form values, so onSave can tell edits made while a save was in
  // flight apart from the values it submitted (mirrors Profile above).
  const formRef = useRef(form);
  formRef.current = form;
  // JSON.stringify(form) as of the last load/save; detects unsaved
  // preference edits for the indicator + beforeunload guard below.
  const [snapshot, setSnapshot] = useState<string | null>(null);

  useEffect(() => {
    if (profile && !loaded) {
      const initial = {
        target_roles: profile.target_roles ?? "",
        pay_floor: profile.pay_floor != null ? String(profile.pay_floor) : "",
        preferred_location: profile.preferred_location ?? "",
        work_style: (WORK_STYLES.some((w) => w.value === profile.work_style)
          ? profile.work_style
          : "any") as WorkStyleValue,
        willing_to_relocate: profile.willing_to_relocate ?? false,
      };
      setForm(initial);
      setSnapshot(JSON.stringify(initial));
      setLoaded(true);
    }
  }, [profile, loaded]);

  const isDirty = snapshot !== null && JSON.stringify(form) !== snapshot;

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

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    const rawPay = form.pay_floor.trim();
    if (rawPay.includes(".")) {
      toast.error("Pay floors are whole dollars — no cents.");
      return;
    }
    // Reject letter-suffixed values like "150k" before the strip below
    // silently mangles them ("150k" -> 150) with no warning — same guard
    // EditJobDialog applies to the pay range fields.
    const hasBadPayChars = /[^0-9,$.\s]/.test(rawPay);
    if (hasBadPayChars) {
      toast.error("Pay floor didn't look like a number — enter digits only.");
      return;
    }
    const digits = rawPay.replace(/[^0-9]/g, "");
    const payFloor = digits ? Number(digits) : null;
    if (payFloor != null && (!Number.isFinite(payFloor) || payFloor > 10_000_000)) {
      toast.error("That pay floor looks too high — check it and try again.");
      return;
    }
    setSaving(true);
    try {
      const submitted = form;
      const saved = {
        target_roles: submitted.target_roles.trim(),
        pay_floor: payFloor != null ? String(payFloor) : "",
        preferred_location: submitted.preferred_location.trim(),
        work_style: submitted.work_style,
        willing_to_relocate: submitted.willing_to_relocate,
      };
      await persist({
        data: {
          target_roles: saved.target_roles || null,
          pay_floor: payFloor,
          preferred_location: saved.preferred_location || null,
          work_style: saved.work_style,
          willing_to_relocate: saved.willing_to_relocate,
        },
      });
      // Only adopt the normalized saved values if the form still holds
      // what was submitted — edits made while the save was in flight must
      // not be wiped. The snapshot always advances to the saved state, so
      // any such edits correctly read as unsaved.
      if (JSON.stringify(formRef.current) === JSON.stringify(submitted)) {
        setForm(saved);
      }
      setSnapshot(JSON.stringify(saved));
      await queryClient.invalidateQueries({ queryKey: ["profile"] });
      toast.success("Preferences saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save your preferences");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel max-w-xl space-y-1 p-6">
      <h2 className="text-lg font-semibold">Job preferences</h2>
      <p className="text-sm text-muted-foreground">
        What you&apos;re aiming for. Your pay floor hides postings that top out below it from the
        Match feed; location and work style flag feed cards that don&apos;t line up.
      </p>
      {isError && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">
            We could not load your preferences. Your connection may have dropped.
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
      <form onSubmit={onSave} className="mt-4 space-y-5">
        <div className="space-y-2">
          <Label htmlFor="target_roles">Target roles</Label>
          <Input
            id="target_roles"
            maxLength={200}
            value={form.target_roles}
            onChange={(e) => setForm((f) => ({ ...f, target_roles: e.target.value }))}
            placeholder={isLoading ? "Loading…" : "Product Manager, Program Manager"}
          />
          <p className="text-xs text-muted-foreground">Comma-separated titles you&apos;re after.</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="pay_floor">Pay floor (annual USD)</Label>
          <Input
            id="pay_floor"
            inputMode="numeric"
            value={form.pay_floor}
            onChange={(e) => setForm((f) => ({ ...f, pay_floor: e.target.value }))}
            placeholder={isLoading ? "Loading…" : "150000"}
          />
          <p className="text-xs text-muted-foreground">
            Leave blank for no floor. Postings with no stated pay are never hidden.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="preferred_location">Preferred location</Label>
          <Input
            id="preferred_location"
            maxLength={200}
            value={form.preferred_location}
            onChange={(e) => setForm((f) => ({ ...f, preferred_location: e.target.value }))}
            placeholder={isLoading ? "Loading…" : "New York, NY"}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="work_style">Work style</Label>
          <Select
            value={form.work_style}
            onValueChange={(v) => setForm((f) => ({ ...f, work_style: v as WorkStyleValue }))}
          >
            <SelectTrigger id="work_style" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WORK_STYLES.map((w) => (
                <SelectItem key={w.value} value={w.value}>
                  {w.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-start gap-3">
          <input
            id="willing_to_relocate"
            type="checkbox"
            className="mt-1 h-4 w-4 accent-primary"
            checked={form.willing_to_relocate}
            onChange={(e) => setForm((f) => ({ ...f, willing_to_relocate: e.target.checked }))}
          />
          <div>
            <Label htmlFor="willing_to_relocate">Open to relocating</Label>
            <p className="text-sm text-muted-foreground">
              Roles outside your preferred location won&apos;t be flagged when this is on.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={saving || isLoading || isError}>
            {saving ? "Saving…" : "Save preferences"}
          </Button>
          {isDirty && (
            <span className="text-xs text-muted-foreground" aria-live="polite">
              Unsaved changes
            </span>
          )}
        </div>
      </form>
    </section>
  );
}
