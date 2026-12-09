"use client";

import { useEffect } from "react";

/**
 * Last-resort boundary: only fires if the ROOT layout itself throws (everything else is caught by
 * (dashboard)/error.tsx first). Per the Next docs this file replaces the root layout entirely, so it must
 * define its own <html>/<body> and cannot rely on globals.css / theme tokens being applied — inline styles only.
 */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => { console.error("[global] root layout crashed:", error); }, [error]);

  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "system-ui, -apple-system, sans-serif", background: "#F7F8FA", color: "#1A1023" }}>
        <div style={{ maxWidth: 420, padding: 24, textAlign: "center" }}>
          <h1 style={{ fontSize: 18, marginBottom: 8 }}>Sutra hit a problem</h1>
          <p style={{ fontSize: 14, color: "#5A5568", marginBottom: 16 }}>
            Monitoring and alerts keep running in the background. Reloading this page usually fixes it.
          </p>
          {error.digest && <p style={{ fontSize: 11, color: "#918EA6", marginBottom: 16 }}>Reference: {error.digest}</p>}
          <button
            onClick={() => retry()}
            style={{ background: "#1C503E", color: "#fff", border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 14, fontWeight: 600, cursor: "pointer" }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
