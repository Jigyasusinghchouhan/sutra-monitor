import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { hashSecret } from "@/lib/agent-crypto";
import { applyInboundAlert, type AlertSource } from "@/lib/inbound-alert-store";
import { parseCloudWatchAlarm, parseInbound, type NormalizedAlert, type ParseResult, type SourceKind } from "@/lib/inbound-alerts";
import { isSnsUrl, parseSnsMessage, snsTimestampFresh, verifySnsSignature } from "@/lib/sns-verify";
import { safeFetch } from "../../../../../../apps/worker/src/safe-fetch";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 1_048_576;

// Intentionally unauthenticated by session: the unguessable per-source token in the URL IS the credential (monitoring tools cannot log in).
// Only its SHA-256 is stored; an unknown, disabled or malformed token is 404. Per-IP rate limited, body size capped, strict parsing.
// AWS SNS messages are additionally verified against AWS's signing certificate (host-pinned to sns.<region>.amazonaws.com) before anything is acted on.
// Every outbound request (certificate, subscription confirmation) goes through the SSRF-guarded safeFetch.

const certCache = new Map<string, { pem: string; at: number }>();
async function signingCert(url: string): Promise<string> {
  const hit = certCache.get(url);
  if (hit && Date.now() - hit.at < 6 * 3_600_000) return hit.pem;
  const res = await safeFetch(url, { method: "GET", followRedirects: false, timeoutMs: 8_000, readBody: true, maxBodyBytes: 64 * 1024 });
  if (res.status !== 200 || !res.bodyText.includes("BEGIN CERTIFICATE")) throw new Error(`could not fetch the SNS signing certificate (HTTP ${res.status})`);
  if (certCache.size > 50) certCache.clear();
  certCache.set(url, { pem: res.bodyText, at: Date.now() });
  return res.bodyText;
}

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

async function recordSource(id: string, error: string | null) {
  await db.query("UPDATE alert_sources SET last_received_at = now(), last_error = $2 WHERE id = $1", [id, error]).catch((e) => console.error(JSON.stringify({ event: "alert_source_update_failed", error: e instanceof Error ? e.message : String(e) })));
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const limited = rateLimit(`inbound-alerts:${clientIp(request)}`, 300, 60_000);
  if (!limited.ok) return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } });
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(token)) return fail("Unknown alert source.", 404);

  const found = await db.query(
    `SELECT id, name, kind, default_severity AS "defaultSeverity", sns_topic_arn AS "snsTopicArn" FROM alert_sources WHERE token_hash = $1 AND enabled = true`,
    [hashSecret(token)]);
  const source = found.rows[0] as AlertSource | undefined;
  if (!source) return fail("Unknown alert source.", 404);

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return fail("Payload too large.", 413);
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return fail("Payload too large.", 413);
  let body: unknown;
  try { body = JSON.parse(text); } catch { await recordSource(source.id, "Last request was not valid JSON."); return fail("The body must be JSON.", 400); }

  let parsed: ParseResult;
  if (source.kind === "aws_sns") {
    const sns = parseSnsMessage(body);
    if (!sns) { await recordSource(source.id, "Last request was not a valid SNS message."); return fail("Not a valid SNS message.", 400); }
    if (source.snsTopicArn && sns.TopicArn !== source.snsTopicArn) { await recordSource(source.id, "Rejected a message from an unexpected SNS topic."); return fail("Topic not allowed for this source.", 403); }
    if (!isSnsUrl(sns.SigningCertURL, true) || !snsTimestampFresh(sns)) { await recordSource(source.id, "Rejected an SNS message with a bad certificate URL or stale timestamp."); return fail("Invalid SNS message.", 400); }
    let verified = false;
    try { verified = verifySnsSignature(sns, await signingCert(sns.SigningCertURL)); }
    catch (error) { await recordSource(source.id, `SNS certificate fetch failed: ${error instanceof Error ? error.message : "error"}`.slice(0, 300)); return fail("Could not verify the SNS signature.", 502); }
    if (!verified) { await recordSource(source.id, "Rejected an SNS message with an invalid signature."); return fail("Invalid SNS signature.", 403); }

    if (sns.Type === "SubscriptionConfirmation") {
      if (!isSnsUrl(sns.SubscribeURL)) return fail("Invalid SubscribeURL.", 400);
      try {
        const res = await safeFetch(sns.SubscribeURL as string, { method: "GET", followRedirects: false, timeoutMs: 8_000, readBody: false });
        if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
      } catch (error) { await recordSource(source.id, `SNS subscription confirmation failed: ${error instanceof Error ? error.message : "error"}`.slice(0, 300)); return fail("Subscription confirmation failed.", 502); }
      await recordSource(source.id, null);
      return NextResponse.json({ ok: true, confirmed: true });
    }
    if (sns.Type === "UnsubscribeConfirmation") { await recordSource(source.id, "SNS reported this subscription was removed."); return NextResponse.json({ ok: true, ignored: "unsubscribe" }); }
    let message: unknown = null;
    try { message = JSON.parse(sns.Message); } catch { /* not JSON: not a CloudWatch alarm */ }
    parsed = parseCloudWatchAlarm(message, sns.TopicArn);
    if (!parsed.ok) { await recordSource(source.id, null); return NextResponse.json({ ok: true, ignored: "not a CloudWatch alarm message" }); }
  } else {
    parsed = parseInbound(source.kind as Exclude<SourceKind, "aws_sns">, body);
    if (!parsed.ok) { await recordSource(source.id, parsed.error.slice(0, 300)); return fail(parsed.error, 400); }
  }

  const alerts: NormalizedAlert[] = parsed.alerts;
  let firing = 0, resolved = 0, ignored = 0;
  try {
    for (const alert of alerts) {
      const outcome = await applyInboundAlert(source, alert);
      if (outcome === "opened_or_updated") firing += 1; else if (outcome === "resolved") resolved += 1; else ignored += 1;
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "inbound_alert_error", source: source.name, error: error instanceof Error ? error.message : String(error) }));
    await recordSource(source.id, "Processing failed on the server; see logs.");
    return fail("Could not process the alerts.", 500);
  }
  await recordSource(source.id, null);
  return NextResponse.json({ ok: true, firing, resolved, ignored });
}
