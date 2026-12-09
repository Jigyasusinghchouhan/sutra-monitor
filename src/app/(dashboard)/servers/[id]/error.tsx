"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/ui";

/**
 * More specific than (dashboard)/error.tsx: catches a crash in a single server's detail page (dashboard tab,
 * checks tab, configuration tab, and every F03/F05/F06/F07/F09 widget mounted there) without taking down the
 * Servers list or any other server's page. Same `retry` re-render / `error.digest` pairing as the parent.
 */
export default function ServerDetailError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => { console.error("[server detail] page crashed:", error); }, [error]);

  return (
    <div className="page">
      <ErrorState
        title="This server's page hit a problem"
        description="It's still being monitored in the background — this only affects viewing it here. Try reloading."
        details={error.digest ? `${error.message}\n(ref: ${error.digest})` : error.message}
        onRetry={retry}
        action={{ label: "Back to Servers", href: "/servers", variant: "secondary" }}
      />
    </div>
  );
}
