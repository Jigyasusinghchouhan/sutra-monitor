// Dev-only: renders every alert-email event type with SYNTHETIC sample data and screenshots it with Playwright
// (700px desktop light + dark, 375px mobile light + dark). Not part of the test suite and not used in production.
//   node scripts/preview-email.mjs   ->  /home/ubuntu/ui-shots/emailchk/*.{html,png}
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = process.env.OUT_DIR ?? "/home/ubuntu/ui-shots/emailchk";
mkdirSync(out, { recursive: true });
process.env.NEXT_PUBLIC_APP_URL = "https://monitor.example.test";

const bundle = path.join(out, ".formatters.bundle.mjs");
await build({ entryPoints: [path.join(root, "apps/worker/src/formatters.ts")], bundle: true, platform: "node", format: "esm", outfile: bundle, logLevel: "error" });
const { emailHtml, emailSubject, emailText } = await import(pathToFileURL(bundle).href);

const base = {
  id: "n1", channel: "smtp", attempts: 1, maxAttempts: 5, incidentStatus: "open", message: null, checkName: "nginx.service", checkType: "systemd_service",
  serverId: "srv-1", serverName: "prod-api-01", summary: "nginx.service is not active (failed)", severity: "critical", incidentId: "0b9f1c52-7d1e-4a8a-9d55-2f6a1c0e7a11",
  openedAt: new Date(Date.now() - 2 * 3600e3 - 14 * 60e3).toISOString(), environment: "aws", config: { unit: "nginx.service" }, image: null, resolvedAt: null, autoResolved: false,
  failureDetail: { state: "failed", reason: "exit-code 1", restarts: 3, recentLogs: ["Starting A high performance web server...", "nginx: [emerg] bind() to 0.0.0.0:443 failed (98: Address already in use)", "nginx.service: Main process exited, code=exited, status=1/FAILURE"] },
};
const longName = "customer-reporting-and-billing-reconciliation-worker-eu-west-1-primary.service";
const samples = {
  failure: { ...base, eventType: "failure", openedAt: new Date().toISOString() },
  warning: { ...base, eventType: "failure", severity: "warning", checkType: "website", checkName: "Marketing site", config: { url: "https://www.example.test/" }, summary: "Responded HTTP 503", openedAt: new Date().toISOString(), failureDetail: { statusCode: 503, error: "Service Unavailable" } },
  recovery: { ...base, eventType: "recovery", incidentStatus: "resolved", resolvedAt: new Date().toISOString(), autoResolved: true, summary: "nginx.service is active again" },
  reminder: { ...base, eventType: "reminder" },
  escalation: { ...base, eventType: "escalation" },
  delivery_failure: { ...base, eventType: "delivery_failure", message: "Teams webhook returned 500 after 5 attempts", failureDetail: null, summary: "n/a" },
  longnames: { ...base, eventType: "failure", checkName: longName, config: { unit: longName }, serverName: "ip-10-24-118-203.eu-west-1.compute.internal.example.test", failureDetail: { error: "x".repeat(40) + " connection refused ".repeat(60), recentLogs: [] } },
};

const require = createRequire("/home/ubuntu/ui-shots/");
const { chromium } = require("playwright");
const browser = await chromium.launch();
for (const [name, n] of Object.entries(samples)) {
  const subject = emailSubject(n);
  const html = emailHtml(n, subject);
  writeFileSync(path.join(out, `${name}.html`), html);
  writeFileSync(path.join(out, `${name}.txt`), emailText(n, subject));
  for (const [w, h] of [[700, 900], [375, 800]]) {
    for (const scheme of ["light", "dark"]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await page.setContent(html, { waitUntil: "load" });
      await page.screenshot({ path: path.join(out, `${name}-${w}-${scheme}.png`), fullPage: true });
      await ctx.close();
    }
  }
}
await browser.close();
console.log("wrote previews to", out);
