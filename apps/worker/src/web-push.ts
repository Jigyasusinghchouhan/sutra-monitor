// Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291), implemented on node:crypto only.
// Why not the `web-push` npm package: it is ~10 small steps of standard crypto (ECDH, HKDF, AES-GCM, ES256), we already
// ship an SSRF-guarded HTTP client that every outbound call must use (the package brings its own https agent), and one
// less runtime dependency keeps the worker image and supply-chain surface small. The pure parts are unit-tested with a
// decrypting round trip (tests/web-push.test.ts).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";
import { safeFetch } from "./safe-fetch.js";

export type VapidKeys = { publicKey: string; privateKey: string; subject: string };
export type PushSubscriptionKeys = { endpoint: string; p256dh: string; auth: string };
export type PushPayload = {
  title: string; body: string; url: string; tag: string; incidentId?: string;
  /** Show the Acknowledge action (open incidents only). */
  ack?: boolean; event?: string;
};

const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");
const MAX_PLAINTEXT = 3993; // 4096 record - 16 tag - 1 delimiter - header(86): a single record always fits one push message

/** Reads the VAPID configuration from the environment, or null when web push is not configured. */
export function vapidFromEnv(env: NodeJS.ProcessEnv = process.env): VapidKeys | null {
  const publicKey = env.MONITOR_VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.MONITOR_VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const app = (env.NEXT_PUBLIC_APP_URL ?? "").trim();
  const subject = env.MONITOR_VAPID_SUBJECT?.trim() || (/^https:\/\//i.test(app) ? app : "mailto:admin@example.com");
  return { publicKey, privateKey, subject };
}

export function validateVapidKeys(keys: VapidKeys): string | null {
  const pub = fromB64u(keys.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) return "MONITOR_VAPID_PUBLIC_KEY must be a base64url uncompressed P-256 point (65 bytes). Generate keys with: node scripts/generate-vapid-keys.mjs";
  if (fromB64u(keys.privateKey).length !== 32) return "MONITOR_VAPID_PRIVATE_KEY must be a base64url 32-byte P-256 scalar.";
  return null;
}

/** ES256 VAPID JWT for the push service that owns `endpoint`. */
export function vapidJwt(endpoint: string, keys: VapidKeys, nowSeconds: number = Math.floor(Date.now() / 1000)): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: nowSeconds + 12 * 3600, sub: keys.subject })));
  const pub = fromB64u(keys.publicKey);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: "jwk" });
  const sig = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${b64u(sig)}`;
}

/** RFC 8291 aes128gcm body (single record). `ephemeral` and `salt` are injectable for tests only. */
export function encryptPayload(plaintext: Buffer, sub: Pick<PushSubscriptionKeys, "p256dh" | "auth">, ephemeral?: { ecdh: ReturnType<typeof createECDH>; salt: Buffer }): Buffer {
  if (plaintext.length > MAX_PLAINTEXT) throw new Error("push payload too large");
  const uaPublic = fromB64u(sub.p256dh);
  const authSecret = fromB64u(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error("malformed push subscription keys");
  const ecdh = ephemeral?.ecdh ?? createECDH("prime256v1");
  if (!ephemeral) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const salt = ephemeral?.salt ?? randomBytes(16);
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0); header.writeUInt32BE(4096, 16); header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, encrypted]);
}

export function buildPushRequest(sub: PushSubscriptionKeys, payload: PushPayload, keys: VapidKeys, options: { ttlSeconds?: number; urgency?: "very-low" | "low" | "normal" | "high" } = {}) {
  const body = encryptPayload(Buffer.from(JSON.stringify(payload), "utf8"), sub);
  return {
    url: sub.endpoint,
    body,
    headers: {
      "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
      TTL: String(options.ttlSeconds ?? 3600), Urgency: options.urgency ?? "high",
      Authorization: `vapid t=${vapidJwt(sub.endpoint, keys)}, k=${keys.publicKey}`,
    } as Record<string, string>,
  };
}

export type PushResult = { ok: true } | { ok: false; expired: boolean; error: string };

/** The push service says the subscription is gone for good: 404 Not Found or 410 Gone. */
export const isExpiredStatus = (status: number) => status === 404 || status === 410;

export async function sendPush(sub: PushSubscriptionKeys, payload: PushPayload, keys: VapidKeys): Promise<PushResult> {
  try {
    const req = buildPushRequest(sub, payload, keys);
    const res = await safeFetch(req.url, { method: "POST", headers: req.headers, body: req.body, followRedirects: false, timeoutMs: 10_000 });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, expired: isExpiredStatus(res.status), error: `push service returned ${res.status}` };
  } catch (error) {
    return { ok: false, expired: false, error: error instanceof Error ? error.message : String(error) };
  }
}
