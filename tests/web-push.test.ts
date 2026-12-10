import { createDecipheriv, createECDH, hkdfSync, randomBytes, createPublicKey, verify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildPushRequest, encryptPayload, isExpiredStatus, validateVapidKeys, vapidFromEnv, vapidJwt, type VapidKeys } from "../apps/worker/src/web-push";
import { pushPayloadFor } from "../apps/worker/src/web-push-delivery";
import { describeUserAgent, endpointHash, parseSubscription } from "../src/lib/web-push-subscription";
import { pushSupport, urlBase64ToUint8Array } from "../src/lib/web-push-client";

function newKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
  return { publicKey: pub, privateKey: jwk.d!, subject: "mailto:ops@example.com" };
}

// Browser side of RFC 8291, to prove the body decrypts with the subscription's keys.
function decryptAsBrowser(body: Buffer, ua: ReturnType<typeof createECDH>, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idLen = body[20];
  const asPublic = body.subarray(21, 21 + idLen);
  const cipherText = body.subarray(21 + idLen);
  const shared = ua.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cipherText.subarray(cipherText.length - 16));
  const plain = Buffer.concat([d.update(cipherText.subarray(0, cipherText.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1);
}

describe("web push crypto", () => {
  const ua = createECDH("prime256v1"); ua.generateKeys();
  const authSecret = randomBytes(16);
  const sub = { endpoint: "https://push.example.com/send/abc", p256dh: ua.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") };

  it("encrypts so that the subscription's private key recovers the payload (RFC 8291)", () => {
    const text = JSON.stringify({ title: "Critical: db", body: "héllo ✓" });
    const body = encryptPayload(Buffer.from(text), sub);
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(body[20]).toBe(65);
    expect(decryptAsBrowser(body, ua, authSecret).toString("utf8")).toBe(text);
  });
  it("uses a fresh salt and key each time", () => {
    expect(encryptPayload(Buffer.from("x"), sub).equals(encryptPayload(Buffer.from("x"), sub))).toBe(false);
  });
  it("rejects malformed keys and oversized payloads", () => {
    expect(() => encryptPayload(Buffer.from("x"), { p256dh: "AAAA", auth: sub.auth })).toThrow();
    expect(() => encryptPayload(Buffer.alloc(4000), sub)).toThrow(/too large/);
  });
  it("builds a VAPID-signed request whose JWT verifies with the public key", () => {
    const keys = newKeys();
    const req = buildPushRequest(sub, { title: "t", body: "b", url: "/incidents/1", tag: "x" }, keys);
    expect(req.headers["Content-Encoding"]).toBe("aes128gcm");
    const m = req.headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(m[2]).toBe(keys.publicKey);
    const [h, c, s] = m[1].split(".");
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toMatchObject({ aud: "https://push.example.com", sub: "mailto:ops@example.com" });
    const pub = Buffer.from(keys.publicKey, "base64url");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
    expect(vapidJwt(sub.endpoint, keys, 1000)).toContain(".");
  });
  it("validates VAPID configuration", () => {
    expect(validateVapidKeys(newKeys())).toBeNull();
    expect(validateVapidKeys({ publicKey: "abc", privateKey: "def", subject: "x" })).toMatch(/VAPID_PUBLIC_KEY/);
    expect(vapidFromEnv({} as NodeJS.ProcessEnv)).toBeNull();
    expect(vapidFromEnv({ MONITOR_VAPID_PUBLIC_KEY: "a", MONITOR_VAPID_PRIVATE_KEY: "b", NEXT_PUBLIC_APP_URL: "https://m.example.com" } as unknown as NodeJS.ProcessEnv)?.subject).toBe("https://m.example.com");
  });
  it("treats only 404 and 410 as expired", () => {
    expect([404, 410].every(isExpiredStatus)).toBe(true);
    expect([200, 201, 400, 401, 413, 429, 500].some(isExpiredStatus)).toBe(false);
  });
});

describe("push payloads and subscriptions", () => {
  const base = { checkName: "API", serverName: "web-1", summary: "HTTP 500", severity: "critical", incidentId: "abc", incidentStatus: "open" } as const;
  it("deep-links to the incident and offers Acknowledge only on open incidents", () => {
    const open = pushPayloadFor({ ...base, eventType: "failure" });
    expect(open).toMatchObject({ url: "/incidents/abc", ack: true, tag: "incident-abc", title: "Critical: API on web-1" });
    const resolved = pushPayloadFor({ ...base, eventType: "recovery", incidentStatus: "resolved" });
    expect(resolved.ack).toBe(false);
    expect(resolved.title).toBe("Resolved: API on web-1");
    expect(pushPayloadFor({ ...base, eventType: "escalation", incidentStatus: "acknowledged" }).ack).toBe(false);
  });
  it("parses and validates a browser subscription", () => {
    const good = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") } };
    expect(parseSubscription(good).ok).toBe(true);
    expect(parseSubscription({ ...good, endpoint: "http://x.test/a" }).ok).toBe(false);
    expect(parseSubscription({ ...good, endpoint: "https://u:p@x.test/a" }).ok).toBe(false);
    expect(parseSubscription({ ...good, keys: { ...good.keys, auth: "short" } }).ok).toBe(false);
    expect(parseSubscription(null).ok).toBe(false);
    expect(endpointHash("a")).toHaveLength(64);
    expect(describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit Safari/604.1")).toBe("Safari on iOS");
  });
  it("client helpers: key decoding and iOS install requirement", () => {
    expect(Array.from(urlBase64ToUint8Array("AQID"))).toEqual([1, 2, 3]);
    const env = { hasServiceWorker: true, hasPushManager: true, hasNotification: true, userAgent: "iPhone", standalone: false, secure: true };
    expect(pushSupport(env).needsInstall).toBe(true);
    expect(pushSupport({ ...env, standalone: true }).supported).toBe(true);
    expect(pushSupport({ ...env, userAgent: "Chrome", hasPushManager: false }).supported).toBe(false);
    expect(pushSupport({ ...env, secure: false, standalone: true }).supported).toBe(false);
  });
});
