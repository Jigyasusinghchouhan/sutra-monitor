"use client";

import { useState, type FormEvent } from "react";

const MAX = { name: 100, email: 254, subject: 150, message: 5000 };
const MIN_MESSAGE = 10;
const EMAIL_RE = /^[^\s@<>"',;()]+@[^\s@<>"',;()]+\.[^\s@<>"',;()]+$/;

type Fields = { name: string; email: string; subject: string; message: string };
type Status = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; text: string };

const input = "mt-1 block w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-1)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)] aria-[invalid=true]:border-red-500";

function validate(f: Fields): Partial<Record<keyof Fields, string>> {
  const e: Partial<Record<keyof Fields, string>> = {};
  const name = f.name.trim(), email = f.email.trim(), subject = f.subject.trim(), message = f.message.trim();
  if (!name) e.name = "Enter your name."; else if (name.length > MAX.name) e.name = `Keep your name under ${MAX.name} characters.`;
  if (!email) e.email = "Enter your email address."; else if (email.length > MAX.email || !EMAIL_RE.test(email)) e.email = "Enter a valid email address.";
  if (!subject) e.subject = "Enter a subject."; else if (subject.length > MAX.subject) e.subject = `Keep the subject under ${MAX.subject} characters.`;
  if (message.length < MIN_MESSAGE) e.message = `Write at least ${MIN_MESSAGE} characters.`; else if (message.length > MAX.message) e.message = `Keep the message under ${MAX.message} characters.`;
  return e;
}

export function ContactForm() {
  const [f, setF] = useState<Fields>({ name: "", email: "", subject: "", message: "" });
  const [trap, setTrap] = useState("");
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const set = (k: keyof Fields) => (ev: { target: { value: string } }) => setF((p) => ({ ...p, [k]: ev.target.value }));

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (status.kind === "sending") return;
    const e = validate(f);
    setErrors(e);
    if (Object.keys(e).length) { setStatus({ kind: "error", text: "Please fix the highlighted fields. Your message has NOT been sent." }); return; }
    setStatus({ kind: "sending" });
    try {
      const res = await fetch("/api/contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...f, website: trap }) });
      const data = await res.json().catch(() => null) as { success?: boolean; error?: string } | null;
      if (res.ok && data?.success === true) {
        setStatus({ kind: "sent" });
        setF({ name: "", email: "", subject: "", message: "" });
      } else {
        setStatus({ kind: "error", text: data?.error ?? "Something went wrong. Your message was NOT sent." });
      }
    } catch {
      setStatus({ kind: "error", text: "Could not reach the server. Your message was NOT sent." });
    }
  }

  const field = (k: keyof Fields, label: string, props: { type?: string; autoComplete?: string }, multiline = false) => (
    <div>
      <label htmlFor={`c-${k}`} className="block text-sm font-medium text-[var(--text-primary)]">{label}</label>
      {multiline
        ? <textarea id={`c-${k}`} name={k} rows={7} maxLength={MAX.message} required value={f[k]} onChange={set(k)} aria-invalid={!!errors[k]} aria-describedby={errors[k] ? `c-${k}-err` : undefined} className={input} />
        : <input id={`c-${k}`} name={k} maxLength={MAX[k as "name"]} required value={f[k]} onChange={set(k)} aria-invalid={!!errors[k]} aria-describedby={errors[k] ? `c-${k}-err` : undefined} className={input} {...props} />}
      {errors[k] && <p id={`c-${k}-err`} className="mt-1 text-xs text-[var(--critical-text)]">{errors[k]}</p>}
    </div>
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Contact form">
      {field("name", "Name", { autoComplete: "name" })}
      {field("email", "Email", { type: "email", autoComplete: "email" })}
      {field("subject", "Subject", {})}
      {field("message", "Message", {}, true)}
      {/* Honeypot: hidden from people and assistive tech; bots tend to fill it. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>Leave this field empty<input tabIndex={-1} autoComplete="off" name="website" value={trap} onChange={(e) => setTrap(e.target.value)} /></label>
      </div>
      <button type="submit" disabled={status.kind === "sending"} className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--text-on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
        {status.kind === "sending" ? "Sending..." : "Send message"}
      </button>
      <div aria-live="polite" role="status" className="min-h-5 text-sm">
        {status.kind === "sent" && <p className="rounded-lg border border-[var(--good-border)] bg-[var(--good-wash)] px-3 py-2 text-[var(--text-primary)]">Your message was sent. Thank you.</p>}
        {status.kind === "error" && <p className="rounded-lg border border-[var(--critical-border)] bg-[var(--critical-wash)] px-3 py-2 text-[var(--text-primary)]">{status.text}</p>}
      </div>
    </form>
  );
}
