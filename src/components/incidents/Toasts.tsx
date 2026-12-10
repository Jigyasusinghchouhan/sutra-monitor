"use client";

import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { IconX } from "@/components/icons";

export type Toast = { id: number; tone: "good" | "critical"; text: string };

/** Minimal toast queue. Success toasts auto-dismiss; errors stay until dismissed so a failure is never missed. */
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((tone: Toast["tone"], text: string) => {
    const id = next.current++;
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    if (tone === "good") window.setTimeout(() => dismiss(id), 5000);
  }, [dismiss]);
  return { toasts, dismiss, success: (text: string) => push("good", text), error: (text: string) => push("critical", text) };
}

export function ToastRegion({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div aria-live="polite" role="status" style={{ position: "fixed", right: 16, bottom: 16, zIndex: 80, display: "flex", flexDirection: "column", gap: 8, maxWidth: "min(380px, calc(100vw - 32px))" }}>
      {toasts.map((t) => (
        <div key={t.id} className={`banner banner-${t.tone}`} role={t.tone === "critical" ? "alert" : undefined} style={{ display: "flex", alignItems: "center", gap: 8, boxShadow: "0 6px 20px rgba(0,0,0,.25)" }}>
          <span><strong>{t.tone === "good" ? "Done: " : "Failed: "}</strong>{t.text}</span>
          <Button variant="ghost" size="sm" style={{ marginLeft: "auto" }} aria-label="Dismiss notification" onClick={() => onDismiss(t.id)}><IconX style={{ width: 12, height: 12 }} /></Button>
        </div>
      ))}
    </div>
  );
}
