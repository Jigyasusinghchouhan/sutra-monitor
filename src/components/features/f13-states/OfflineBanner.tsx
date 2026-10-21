"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { CloudCheck, WifiOff } from "lucide-react";
import { F13_COPY } from "@/lib/features/f13-states";
import "./f13.css";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}
const getSnapshot = () => navigator.onLine;
const getServerSnapshot = () => true; // SSR / first paint: assume online, no flash.

/**
 * Browser offline banner (navigator.onLine + online/offline events). Mount once, in the dashboard
 * layout. Shows while offline, then "Back online" for 4 s after the connection returns.
 */
export function OfflineBanner() {
  const online = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [showBack, setShowBack] = useState(false);

  // "Back online" confirmation: set from the events themselves (not from an effect body).
  useEffect(() => {
    let timer: number | undefined;
    const onOnline = () => {
      setShowBack(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setShowBack(false), 4000);
    };
    const onOffline = () => { window.clearTimeout(timer); setShowBack(false); };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  if (online && !showBack) return null;
  const copy = online ? F13_COPY.backOnline : F13_COPY.offline;
  const Icon = online ? CloudCheck : WifiOff;
  return (
    <div className={`f13-offline ${online ? "is-online" : "is-offline"}`} role="status" aria-live="polite">
      <Icon className="icon-svg" aria-hidden="true" />
      <span><strong>{copy.title}.</strong> {copy.description}</span>
    </div>
  );
}
