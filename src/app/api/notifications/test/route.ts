import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { safeFetch } from "../../../../../apps/worker/src/safe-fetch";
import { validateResolvedTarget, validateTargetHost } from "../../../../../apps/worker/src/net-guard";
import { db } from "@/lib/db";
import { authorize } from "@/lib/authz";
import { decryptSecret } from "@/lib/secrets";

export const runtime = "nodejs";

type Settings = {
  teamsWebhook: string | null; smtpHost: string | null; smtpPort: number; smtpSecure: boolean;
  smtpUser: string | null; smtpPassword: string | null; smtpFrom: string | null; smtpTo: string | null;
  powerAutomateUrl: string | null; escalationTeamsWebhook: string | null;
};

/** Optional `channel` body param: test ONE channel. Omitted = the original behaviour (Teams, SMTP, Power Automate).
 * "email" is accepted as an alias of "smtp". Only the saved (configured) destinations are ever used. */
type TestChannel = "teams" | "smtp" | "power_automate" | "escalation";
const CHANNEL_ALIASES = new Map<string, TestChannel>([["teams", "teams"], ["smtp", "smtp"], ["email", "smtp"], ["power_automate", "power_automate"], ["escalation", "escalation"]]);

const GOOD = "#1f9d5c";

/** Same visual language as the real incident templates in apps/worker/src/notifications.ts —
 * colored header, FactSet, no action button since there's no real incident to link to — just
 * relabeled as a connectivity check rather than an alert. Teams "Workflows" webhooks require a
 * full Adaptive Card body, not a plain {text} payload — a plain body fails downstream even though
 * the trigger itself returns 202. */
function teamsAdaptiveCard(summary: string, sentBy: string) {
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.4",
    body: [
      { type: "Container", style: "good", bleed: true, items: [{ type: "TextBlock", text: "TEST NOTIFICATION", weight: "Bolder", size: "Small", spacing: "None" }] },
      { type: "TextBlock", text: "Monitor notification test", weight: "Bolder", size: "Medium", wrap: true, spacing: "Medium" },
      { type: "TextBlock", text: summary, wrap: true, isSubtle: true, spacing: "Small" },
      { type: "FactSet", spacing: "Medium", facts: [{ title: "Sent by", value: sentBy }, { title: "Sent at", value: new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC" }] },
    ],
  };
}

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function emailHtml(summaryRaw: string, sentByRaw: string): string {
  const summary = esc(summaryRaw); const sentBy = esc(sentByRaw);
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;">
  <div style="background:${GOOD};color:#fff;padding:10px 16px;border-radius:8px 8px 0 0;font-weight:700;font-size:12px;letter-spacing:.04em;text-transform:uppercase;">Test notification</div>
  <div style="border:1px solid #E6E7EC;border-top:none;border-radius:0 0 8px 8px;padding:20px;">
    <div style="font-size:18px;font-weight:700;color:#1E1B2E;">Monitor notification test</div>
    <div style="color:#4B4860;font-size:13px;margin-top:6px;">${summary}</div>
    <table style="width:100%;margin-top:16px;font-size:12.5px;color:#4B4860;border-collapse:collapse;">
      <tr><td style="padding:4px 0;color:#9A98AA;">Sent by</td><td style="padding:4px 0;text-align:right;font-weight:600;">${sentBy}</td></tr>
      <tr><td style="padding:4px 0;color:#9A98AA;">Sent at</td><td style="padding:4px 0;text-align:right;font-weight:600;">${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC</td></tr>
    </table>
  </div>
</div>`;
}

async function loadSettings(): Promise<Settings> {
  const result = await db.query(
    "SELECT teams_webhook_ciphertext, smtp_host_ciphertext, smtp_port, smtp_secure, smtp_user_ciphertext, smtp_password_ciphertext, smtp_from, smtp_to_ciphertext, power_automate_url_ciphertext, escalation_teams_webhook_ciphertext FROM notification_settings WHERE id = true",
  );
  const row = result.rows[0];
  return {
    teamsWebhook: row ? decryptSecret(row.teams_webhook_ciphertext) : process.env.MONITOR_TEAMS_WEBHOOK_URL ?? null,
    smtpHost: row ? decryptSecret(row.smtp_host_ciphertext) : process.env.MONITOR_SMTP_HOST ?? null,
    smtpPort: row?.smtp_port ?? Number(process.env.MONITOR_SMTP_PORT ?? 587),
    smtpSecure: row?.smtp_secure ?? process.env.MONITOR_SMTP_SECURE === "true",
    smtpUser: row ? decryptSecret(row.smtp_user_ciphertext) : process.env.MONITOR_SMTP_USER ?? null,
    smtpPassword: row ? decryptSecret(row.smtp_password_ciphertext) : process.env.MONITOR_SMTP_PASSWORD ?? null,
    smtpFrom: row?.smtp_from ?? process.env.MONITOR_SMTP_FROM ?? null,
    smtpTo: row ? decryptSecret(row.smtp_to_ciphertext) : process.env.MONITOR_SMTP_TO ?? null,
    powerAutomateUrl: row ? decryptSecret(row.power_automate_url_ciphertext) : process.env.MONITOR_POWER_AUTOMATE_URL ?? null,
    escalationTeamsWebhook: row ? decryptSecret(row.escalation_teams_webhook_ciphertext) : null,
  };
}

export async function POST(request: NextRequest) {
  const authz = await authorize("settings:manage"); if ("error" in authz) return authz.error;
  const admin = authz.admin;

  // No body (the original "Send test notification" button) or no `channel` = every channel, as before.
  const body = await request.json().catch(() => null) as { channel?: unknown } | null;
  const requested = body && typeof body === "object" ? body.channel : undefined;
  let only: TestChannel | null = null;
  if (requested !== undefined && requested !== null && requested !== "") {
    only = typeof requested === "string" ? CHANNEL_ALIASES.get(requested) ?? null : null;
    if (!only) return NextResponse.json({ error: "channel must be one of: teams, email, power_automate, escalation." }, { status: 400 });
  }

  const settings = await loadSettings();
  const subject = "[test] Monitor notification test";
  const summary = `Triggered manually by ${admin.email} to confirm delivery is working.`;
  const text = `${subject}\n\n${summary}`;

  const results: { channel: TestChannel; ok: boolean; error?: string }[] = [];

  if (only === null || only === "teams") {
    if (settings.teamsWebhook) {
      try {
        const response = await safeFetch(settings.teamsWebhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(teamsAdaptiveCard(summary, admin.email)), followRedirects: false, timeoutMs: 10_000 });
        if (response.status < 200 || response.status >= 300) throw new Error(`Teams returned ${response.status}`);
        results.push({ channel: "teams", ok: true });
      } catch (error) {
        results.push({ channel: "teams", ok: false, error: error instanceof Error ? error.message : "Send failed." });
      }
    } else {
      results.push({ channel: "teams", ok: false, error: "Not configured." });
    }
  }

  if (only === null || only === "smtp") {
    if (settings.smtpHost && settings.smtpFrom && settings.smtpTo) {
      try {
        const hostCheck = validateTargetHost(settings.smtpHost);
        if (!hostCheck.ok) throw new Error(hostCheck.error);
        const resolved = await validateResolvedTarget(settings.smtpHost);
        if (!resolved.ok) throw new Error(resolved.error);
        const mailer = nodemailer.createTransport({
          connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
          host: settings.smtpHost, port: settings.smtpPort, secure: settings.smtpSecure,
          auth: settings.smtpUser ? { user: settings.smtpUser, pass: settings.smtpPassword ?? undefined } : undefined,
        });
        await mailer.sendMail({ from: settings.smtpFrom, to: settings.smtpTo, subject: "[test] Monitor notification test", text, html: emailHtml(summary, admin.email) });
        results.push({ channel: "smtp", ok: true });
      } catch (error) {
        results.push({ channel: "smtp", ok: false, error: error instanceof Error ? error.message : "Send failed." });
      }
    } else {
      results.push({ channel: "smtp", ok: false, error: "Not configured." });
    }
  }

  if (only === null || only === "power_automate") {
    if (settings.powerAutomateUrl) {
      try {
        const response = await safeFetch(settings.powerAutomateUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eventType: "failure", severity: "info", checkName: "Test", summary: text, subject: "[test] Monitor notification test", occurredAt: new Date().toISOString() }),
          followRedirects: false, timeoutMs: 10_000,
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Power Automate returned ${response.status}`);
        results.push({ channel: "power_automate", ok: true });
      } catch (error) {
        results.push({ channel: "power_automate", ok: false, error: error instanceof Error ? error.message : "Send failed." });
      }
    } else {
      results.push({ channel: "power_automate", ok: false, error: "Not configured." });
    }
  }

  // The escalation webhook is only tested when asked for explicitly (never part of the no-param run, which stays as before).
  if (only === "escalation") {
    if (settings.escalationTeamsWebhook) {
      try {
        const response = await safeFetch(settings.escalationTeamsWebhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(teamsAdaptiveCard(`${summary} (escalation channel)`, admin.email)), followRedirects: false, timeoutMs: 10_000 });
        if (response.status < 200 || response.status >= 300) throw new Error(`Escalation webhook returned ${response.status}`);
        results.push({ channel: "escalation", ok: true });
      } catch (error) {
        results.push({ channel: "escalation", ok: false, error: error instanceof Error ? error.message : "Send failed." });
      }
    } else {
      results.push({ channel: "escalation", ok: false, error: "Not configured." });
    }
  }

  return NextResponse.json({ results });
}
