"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export default function ChangePasswordPage() {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/auth/me").then((r) => { if (!r.ok) router.push("/login"); }).catch(() => undefined);
  }, [router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (newPassword !== confirmPassword) { setError("New passwords don't match."); return; }
    if (newPassword.length < 12) { setError("New password must be at least 12 characters."); return; }
    setBusy(true);
    const response = await fetch("/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const payload = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) { setError(payload.error ?? "Could not change password."); return; }
    router.push("/"); router.refresh();
  }

  return (
    <main className="grid min-h-screen bg-white lg:grid-cols-2">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex items-end gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- plain <img>: no next/image optimizer (sharp) in this self-hosted image */}
          <img src="/logo.png" alt="Sutra" style={{ width: 110, height: "auto" }} />
          <span className="mb-1 text-xl font-semibold text-accent-600">Monitor</span>
        </div>
        <div className="mx-auto my-auto w-full max-w-md py-10">
          <h1 className="text-3xl font-bold text-ink">Set a new password</h1>
          <p className="mb-8 mt-1 text-sm text-ink-500">For security, you need to set your own password before continuing.</p>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <Label className="block text-sm font-medium text-ink-600">
              Current password
              <Input variant="bare"
                type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required
                className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-ink outline-none focus:border-accent-500 focus:ring-2 focus:ring-accent-100"
              />
            </Label>
            <Label className="block text-sm font-medium text-ink-600">
              New password
              <Input variant="bare"
                type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="At least 12 characters" minLength={12} required
                className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-ink outline-none focus:border-accent-500 focus:ring-2 focus:ring-accent-100"
              />
            </Label>
            <Label className="block text-sm font-medium text-ink-600">
              Confirm new password
              <Input variant="bare"
                type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} minLength={12} required
                className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-ink outline-none focus:border-accent-500 focus:ring-2 focus:ring-accent-100"
              />
            </Label>
            {error && <p className="text-xs text-red-600">{error}</p>}
            <Button variant="unstyled" type="submit"
              disabled={busy}
              className="mt-2 w-full rounded-lg bg-accent-600 py-2.5 text-sm font-semibold text-white transition hover:bg-accent-700 disabled:opacity-60"
            >
              {busy ? "Working…" : "Set password"}
            </Button>
          </form>
          <p className="mt-8 border-t border-line pt-4 text-center text-xs text-ink-400">
            This is a one-time step — you won&rsquo;t see this screen again after setting your own password.
          </p>
        </div>
      </div>
      <div className="relative hidden items-center justify-center overflow-hidden bg-gradient-to-br from-white via-brand-50 to-accent-50 lg:flex">
        <div className="absolute h-[520px] w-[520px] rounded-full border border-brand-100" />
        <div className="absolute h-[380px] w-[380px] rounded-full border border-accent-100" />
        <Card className="relative w-[420px] p-7">
          <h2 className="text-xl font-semibold text-accent-700">Keep your account secure</h2>
          <p className="mt-2 text-sm text-ink-500">Your administrator set a temporary password for you — choose your own before continuing to the dashboard.</p>
          <div className="mt-6 grid grid-cols-3 gap-3 text-center">
            {[
              ["Servers", "bg-blue-500"],
              ["Checks", "bg-amber-400"],
              ["Incidents", "bg-rose-500"],
            ].map(([t, c]) => (
              <div key={t} className="rounded-lg border border-line p-3">
                <div className={`mx-auto mb-2 h-2.5 w-2.5 rounded-full ${c}`} />
                <div className="text-xs font-medium text-ink">{t}</div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </main>
  );
}
