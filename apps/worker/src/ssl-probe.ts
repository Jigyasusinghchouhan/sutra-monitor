import tls from "node:tls";
import type { Check } from "./incidents.js";
import { guardedLookup, validateTargetHost } from "./net-guard.js";

const EXPIRY_WARNING_DAYS = 14; // default; a check can override with config.warnDays (1-90)

/** rejectUnauthorized is deliberately false — an expired/untrusted cert must still let us read its
 * valid_to date and report *why* it's bad, rather than just throwing a generic handshake error. */
export async function sslProbe(check: Check): Promise<{ status: "ok" | "fail"; latencyMs: number; detail: Record<string, unknown> }> {
  const hostname = check.config.hostname as string | undefined;
  if (!hostname) return { status: "fail", latencyMs: 0, detail: { error: "Hostname is missing" } };
  const port = Number(check.config.port ?? 443);
  const started = Date.now();
  const target = validateTargetHost(hostname);
  if (!target.ok || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { status: "fail", latencyMs: 0, detail: { error: target.ok ? "Invalid port" : "Target blocked by network policy (private/internal destination)" } };
  }

  return new Promise((resolve) => {
    const socket = tls.connect({ host: hostname, port, servername: hostname, timeout: 10_000, rejectUnauthorized: false, lookup: guardedLookup as never }, () => {
      const cert = socket.getPeerCertificate();
      const authorized = socket.authorized;
      const authorizationError = socket.authorizationError?.message;
      socket.end();

      if (!cert || !cert.valid_to) {
        resolve({ status: "fail", latencyMs: Date.now() - started, detail: { error: "Server returned no certificate" } });
        return;
      }

      const validTo = new Date(cert.valid_to);
      const daysRemaining = Math.floor((validTo.getTime() - Date.now()) / 86_400_000);
      const expired = validTo.getTime() <= Date.now();
      const warnDays = Math.min(Math.max(Number(check.config.warnDays ?? EXPIRY_WARNING_DAYS) || EXPIRY_WARNING_DAYS, 1), 90);
      const expiringSoon = daysRemaining <= warnDays;

      resolve({
        status: expired || expiringSoon || !authorized ? "fail" : "ok",
        latencyMs: Date.now() - started,
        detail: {
          validTo: cert.valid_to,
          daysRemaining,
          issuer: cert.issuer?.O ?? cert.issuer?.CN ?? null,
          expired,
          expiringSoon,
          authorized,
          authorizationError: authorized ? null : authorizationError ?? "Not trusted",
        },
      });
    });

    socket.once("error", (error) => {
      resolve({ status: "fail", latencyMs: Date.now() - started, detail: { error: error.message } });
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve({ status: "fail", latencyMs: Date.now() - started, detail: { error: "Connection timed out" } });
    });
  });
}
