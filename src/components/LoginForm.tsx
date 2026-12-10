"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { emailDomainMessage, isAllowedEmail } from "@/lib/email-domain";

const field =
  "mt-1 w-full rounded-lg border bg-white px-3 py-2.5 text-sm text-ink outline-none focus-visible:border-accent-500 focus-visible:ring-2 focus-visible:ring-accent-500/30";
const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-600";

export function LoginForm() {
  const router = useRouter();
  const [setup, setSetup] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);
  const [mfaStep, setMfaStep] = useState(false);
  const [mfaCode, setMfaCode] = useState("");

  // Single sign-on (OIDC): shown only when an administrator has enabled it; the callback reports failures as ?sso_error=<code>.
  const [sso, setSso] = useState<{ label: string; enforced: boolean } | null>(null);
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("sso_error");
    if (code) setError(({ domain: "Your email domain is not allowed to sign in here.", disabled: "This account is disabled.", denied: "Sign-in was cancelled or denied by the identity provider.", expired: "The sign-in request expired. Please try again.", link: "An account with this email already exists. Ask an administrator to link it (your provider did not confirm the email address).", not_configured: "Single sign-on is not fully configured.", idp_unreachable: "The identity provider could not be reached." } as Record<string, string>)[code] ?? "Single sign-on failed. Please try again.");
    fetch("/api/auth/sso/status").then((r) => (r.ok ? r.json() : null)).then((j) => { if (j?.enabled) setSso({ label: j.label, enforced: Boolean(j.enforced) }); }).catch(() => undefined);
  }, []);

  function validate() {
    const next: { email?: string; password?: string } = {};
    if (!email.trim()) next.email = "Enter your email address.";
    else if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) next.email = "Enter a valid email address.";
    else if (setup && !isAllowedEmail(email)) next.email = emailDomainMessage();
    if (!password) next.password = "Enter your password.";
    else if (password.length < 12) next.password = "Password must be at least 12 characters.";
    setFieldErrors(next);
    return Object.keys(next).length === 0;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(""); setSuccess("");
    if (!mfaStep && !validate()) return;
    setBusy(true);
    try {
      const endpoint = mfaStep ? "/api/auth/mfa" : setup ? "/api/auth/bootstrap" : "/api/auth/login";
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(mfaStep ? { code: mfaCode } : { email, password }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (mfaStep && payload.code === "MFA_EXPIRED") { setMfaStep(false); setMfaCode(""); }
        setError(payload.error ?? "Authentication failed."); return;
      }
      if (payload.mfaRequired) { setMfaStep(true); return; }
      if (setup) { setSetup(false); setPassword(""); setSuccess("Administrator created. Sign in with the new account."); return; }
      router.push(payload.admin?.mustChangePassword ? "/change-password" : "/"); router.refresh();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-ink sm:text-3xl">{setup ? "Create administrator" : "Sign in to Sutra"}</h1>
      <p className="mb-6 mt-1 text-sm text-ink-600">
        {setup ? "Create the first administrator account for this monitoring workspace. Only company email addresses are allowed." : "Enter your details to continue."}
      </p>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <div>
          <Label htmlFor="login-email" className="block text-sm font-medium text-ink-600">Email</Label>
          <Input variant="bare" id="login-email" name="email" type="email" value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com"
            autoComplete={setup ? "email" : "username"} required
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={fieldErrors.email ? "login-email-error" : undefined}
            className={`${field} ${fieldErrors.email ? "border-red-600" : "border-line"}`} />
          {fieldErrors.email && <p id="login-email-error" className="mt-1 text-xs text-red-700">{fieldErrors.email}</p>}
        </div>
        <div>
          <Label htmlFor="login-password" className="block text-sm font-medium text-ink-600">Password</Label>
          <div className="relative">
            <Input variant="bare" id="login-password" name="password" type={showPassword ? "text" : "password"} value={password}
              onChange={(e) => setPassword(e.target.value)} placeholder="At least 12 characters"
              autoComplete={setup ? "new-password" : "current-password"} required
              aria-invalid={fieldErrors.password ? true : undefined}
              aria-describedby={fieldErrors.password ? "login-password-error" : undefined}
              className={`${field} pr-16 ${fieldErrors.password ? "border-red-600" : "border-line"}`} />
            <button type="button" onClick={() => setShowPassword((v) => !v)} aria-pressed={showPassword}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className={`absolute right-2 top-1 flex h-9 items-center rounded-md px-2 text-xs font-medium text-accent-600 hover:text-accent-700 ${focusRing}`}>
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {fieldErrors.password && <p id="login-password-error" className="mt-1 text-xs text-red-700">{fieldErrors.password}</p>}
        </div>
        {mfaStep && (
          <div>
            <Label htmlFor="login-mfa" className="block text-sm font-medium text-ink-600">Authentication code</Label>
            <Input variant="bare" id="login-mfa" name="code" inputMode="text" autoComplete="one-time-code" autoFocus value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)} placeholder="6-digit code or recovery code" required
              className={`${field} border-line`} />
          </div>
        )}
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {success && <p role="status" className="rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-sm text-accent-700">{success}</p>}
        <Button variant="unstyled" type="submit" disabled={busy} aria-busy={busy}
          className={`mt-2 w-full rounded-lg bg-accent-600 py-2.5 text-sm font-semibold text-white transition hover:bg-accent-700 disabled:opacity-60 ${focusRing}`}>
          {busy ? (setup ? "Creating…" : "Signing in…") : setup ? "Create administrator" : "Sign in"}
        </Button>
      </form>
      {sso && !setup && (
        <a href="/api/auth/sso/start" className={`mt-3 block w-full rounded-lg border border-line py-2.5 text-center text-sm font-semibold text-ink hover:bg-ink-50 ${focusRing}`}>
          Sign in with {sso.label}
        </a>
      )}
      <Button variant="unstyled" type="button"
        onClick={() => { setSetup(!setup); setError(""); setSuccess(""); setFieldErrors({}); }}
        className={`mt-4 rounded-sm text-xs font-medium text-accent-600 hover:text-accent-700 ${focusRing}`}>
        {setup ? "Already have an account? Sign in" : "First time here? Create administrator"}
      </Button>
    </div>
  );
}
