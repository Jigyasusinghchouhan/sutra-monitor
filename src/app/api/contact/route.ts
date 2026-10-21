import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

// Public endpoint (no session): rate-limited per IP, validated server-side, delivers only when an operator has
// configured both SITE_CONTACT_EMAIL (recipient) and CONTACT_SMTP_URL (nodemailer connection URL). Never reports
// success unless the mail was actually accepted by the SMTP server. Message bodies are never logged.

const LIMITS = { name: 100, email: 254, subject: 150, message: 5000, messageMin: 10 };
const PER_HOUR = 5;
const EMAIL_RE = /^[^\s@<>"',;()]+@[^\s@<>"',;()]+\.[^\s@<>"',;()]+$/;

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const clean = (v: unknown, max: number, multiline = false): string => {
  if (typeof v !== "string") return "";
  let s = v.replace(/\r\n?/g, "\n").replace(CONTROL, "");
  if (!multiline) s = s.replace(/\n/g, " ");
  return s.trim().slice(0, max);
};
const err = (error: string, status: number, headers?: Record<string, string>) =>
  NextResponse.json({ success: false, error, message: error }, { status, headers });

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return err("Invalid request.", 400);

  // Honeypot: bots fill the hidden field. Pretend nothing happened, but send nothing.
  if (typeof body.website === "string" && body.website.trim() !== "") return NextResponse.json({ success: true, message: "Thanks." });

  const limited = rateLimit(`contact:${clientIp(request)}`, PER_HOUR, 60 * 60_000);
  if (!limited.ok) return err("Too many messages from this address. Please try again later.", 429, { "Retry-After": String(limited.retryAfterSec) });

  const name = clean(body.name, LIMITS.name);
  const email = clean(body.email, LIMITS.email);
  const subject = clean(body.subject, LIMITS.subject);
  const message = clean(body.message, LIMITS.message, true);

  // Header injection: CR/LF were already removed from single-line fields, so any remaining attempt shows up as a
  // length change or a bad address; reject outright if the raw value contained line breaks.
  for (const raw of [body.name, body.email, body.subject]) if (typeof raw === "string" && /[\r\n]/.test(raw)) return err("Invalid characters in the form.", 400);

  if (!name) return err("Please enter your name.", 400);
  if (!EMAIL_RE.test(email)) return err("Please enter a valid email address.", 400);
  if (!subject) return err("Please enter a subject.", 400);
  if (message.length < LIMITS.messageMin) return err(`Please write a message of at least ${LIMITS.messageMin} characters.`, 400);

  const to = process.env.SITE_CONTACT_EMAIL?.trim();
  const smtpUrl = process.env.CONTACT_SMTP_URL?.trim();
  if (!to || !smtpUrl) return err("Contact form is not configured yet. Your message was NOT sent.", 503);

  try {
    const mailer = nodemailer.createTransport({ url: smtpUrl, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
    await mailer.sendMail({
      from: to, // fixed, operator-controlled sender; the visitor's address goes in Reply-To only
      to,
      replyTo: { name: name.replace(/["<>]/g, ""), address: email },
      subject: `[Sutra contact] ${subject}`,
      text: `From: ${name} <${email}>\n\n${message}`,
    });
  } catch {
    // Deliberately no details (they could contain the SMTP URL or message content).
    console.error("contact form: delivery failed");
    return err("We could not send your message right now. It was NOT sent. Please try again later.", 502);
  }
  return NextResponse.json({ success: true, message: "Your message was sent." });
}
