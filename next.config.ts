import type { NextConfig } from "next";

// Defence-in-depth headers set by the app itself so they hold even if the reverse proxy is bypassed or
// misconfigured. HSTS is added by nginx (TLS terminates there). The CSP keeps 'unsafe-inline' for scripts
// and styles because Next.js injects inline bootstrap scripts and the UI uses inline styles; everything
// else (framing, object embeds, base-uri, form targets, outbound connections) is locked down.
// Next.js dev mode (HMR) needs eval; production never gets it.
const isDev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  isDev ? "connect-src 'self' ws: wss:" : "connect-src 'self'",
  "frame-src 'self'", // no third-party embeds; the email preview uses a sandboxed srcdoc iframe
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  devIndicators: false,
  poweredByHeader: false,
  // The worker's modules are written for Node's ESM resolution ("./net-guard.js" that is really net-guard.ts); the web
  // routes that share them (SSRF guard, safeFetch) need webpack to map .js imports back to TypeScript sources.
  webpack(config) {
    config.resolve.extensionAlias = { ...(config.resolve.extensionAlias ?? {}), ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
  // Routes folded into the redesigned navigation (Dashboard, Servers, Agents, Incidents, Notifications, Configuration).
  async redirects() {
    return [
      { source: "/aws-servers", destination: "/servers/aws", permanent: true },
      // Docker/PM2/systemd got a brief fleet-wide page each; removed per product decision (duplicates what
      // each server's own Dashboard tab already shows) — redirect back there instead of a bare 404.
      { source: "/docker", destination: "/servers", permanent: false },
      { source: "/pm2", destination: "/servers", permanent: false },
      { source: "/systemd", destination: "/servers", permanent: false },
      { source: "/services", destination: "/servers", permanent: true },
      { source: "/metrics", destination: "/servers", permanent: true },
      { source: "/uptime", destination: "/configuration?tab=monitoring", permanent: true },
      { source: "/alerts", destination: "/configuration?tab=monitoring", permanent: true },
      { source: "/maintenance", destination: "/configuration?tab=monitoring", permanent: true },
      { source: "/events", destination: "/notifications", permanent: true },
      { source: "/settings", destination: "/configuration", permanent: true },
      { source: "/checks", destination: "/configuration?tab=monitoring", permanent: true },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // API responses carry per-user data: never let a shared cache keep them.
      { source: "/api/((?!status|stream).*)", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default nextConfig;
