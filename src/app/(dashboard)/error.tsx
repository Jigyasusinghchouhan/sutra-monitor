"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/ui";

/**
 * Route-segment error boundary for everything under the dashboard chrome (page.js and nested layout.js —
 * NOT the (dashboard)/layout.tsx itself, so Sidebar/Topbar/CommandPalette/keyboard shortcuts stay interactive
 * even when a page's own content throws). Without this file a client-render error in any page had no
 * recovery path: React unmounts the failed tree and the page's interactive elements (menus, buttons) go
 * dead with no on-screen sign anything failed — exactly what a silently-unresponsive "Actions" button looks
 * like. A more specific error.tsx deeper in a route (e.g. servers/[id]/error.tsx) takes over for that segment.
 *
 * Next's App Router passes `retry` (re-fetch + re-render the boundary's children), not the older `reset`.
 */
export default function DashboardError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => { console.error("[dashboard] page crashed:", error); }, [error]);

  return (
    <div className="page">
      <ErrorState
        title="This page hit a problem"
        description="The rest of the app keeps working — monitoring and alerts are unaffected. Try reloading this page."
        details={error.digest ? `${error.message}\n(ref: ${error.digest})` : error.message}
        onRetry={retry}
        action={{ label: "Dashboard", href: "/", variant: "secondary" }}
      />
    </div>
  );
}
