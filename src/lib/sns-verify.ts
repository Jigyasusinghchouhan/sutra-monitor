// AWS SNS HTTP(S) message verification (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html). Pure except fetchSigningCert,
// which goes through the worker's SSRF-guarded safeFetch. A message is trusted only if its signature verifies against a certificate served
// from an sns.<region>.amazonaws.com HTTPS URL; nothing about the payload is acted on before that.
import { createVerify } from "node:crypto";

export type SnsMessage = {
  Type: string; MessageId: string; TopicArn: string; Message: string; Timestamp: string; SignatureVersion: string; Signature: string; SigningCertURL: string;
  Subject?: string; SubscribeURL?: string; Token?: string; UnsubscribeURL?: string;
};

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** True only for an https URL on an official SNS regional host (optionally ending .pem for certificates). */
export function isSnsUrl(raw: unknown, pemOnly = false): boolean {
  if (typeof raw !== "string") return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  if (!SNS_HOST.test(u.hostname)) return false;
  return !pemOnly || u.pathname.endsWith(".pem");
}

export function parseSnsMessage(body: unknown): SnsMessage | null {
  if (typeof body !== "object" || body === null) return null;
  const m = body as Record<string, unknown>;
  for (const k of ["Type", "MessageId", "TopicArn", "Message", "Timestamp", "SignatureVersion", "Signature", "SigningCertURL"]) if (typeof m[k] !== "string" || m[k] === "") return null;
  if (!["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(m.Type as string)) return null;
  return m as unknown as SnsMessage;
}

/** The canonical string AWS signed: "Key\nValue\n" pairs in a fixed per-type order (Subject only when present). */
export function snsStringToSign(m: SnsMessage): string | null {
  const keys = m.Type === "Notification"
    ? ["Message", "MessageId", ...(m.Subject !== undefined ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"]
    : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  let out = "";
  for (const k of keys) {
    const v = (m as unknown as Record<string, unknown>)[k];
    if (typeof v !== "string") return null;
    out += `${k}\n${v}\n`;
  }
  return out;
}

/** `pem` is the certificate (or public key) from SigningCertURL. Version 1 = SHA1withRSA, version 2 = SHA256withRSA. */
export function verifySnsSignature(m: SnsMessage, pem: string): boolean {
  const toSign = snsStringToSign(m);
  if (toSign === null) return false;
  const algorithm = m.SignatureVersion === "1" ? "RSA-SHA1" : m.SignatureVersion === "2" ? "RSA-SHA256" : null;
  if (!algorithm) return false;
  try {
    const verifier = createVerify(algorithm);
    verifier.update(toSign, "utf8");
    return verifier.verify(pem, m.Signature, "base64");
  } catch { return false; }
}

/** SNS signatures are replay-able, so reject messages whose Timestamp is more than `maxAgeMs` old (default 1 h) or in the future. */
export function snsTimestampFresh(m: SnsMessage, now = Date.now(), maxAgeMs = 3_600_000): boolean {
  const t = Date.parse(m.Timestamp);
  return Number.isFinite(t) && now - t <= maxAgeMs && t - now <= 5 * 60_000;
}
