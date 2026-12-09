"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

export type Density = "compact" | "comfortable";

export const DENSITY_STORAGE_KEY = "Sutra_density";

function getSnapshot(): Density {
  if (typeof window === "undefined") return "compact";
  const stored = localStorage.getItem(DENSITY_STORAGE_KEY);
  return stored === "comfortable" ? "comfortable" : "compact";
}

function getServerSnapshot(): Density {
  return "compact";
}

function subscribe(callback: () => void) {
  if (typeof window === "undefined") return () => { };
  window.addEventListener("storage", callback);
  window.addEventListener("Sutra:density-change", callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener("Sutra:density-change", callback);
  };
}

export function useDensity(): [Density, (next: Density) => void] {
  const density = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const setDensity = (next: Density) => {
    if (typeof window === "undefined") return;
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, next);
      document.documentElement.setAttribute("data-density", next);
      window.dispatchEvent(new Event("Sutra:density-change"));
    } catch {
      /* ignore */
    }
  };

  return [density, setDensity];
}

export function DensityToggle() {
  const [density, setDensity] = useDensity();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    document.documentElement.setAttribute("data-density", density);
  }, [density]);

  if (!mounted) return null;

  const toggle = () => {
    setDensity(density === "compact" ? "comfortable" : "compact");
  };

  const isCompact = density === "compact";

  return (
    <Button
      variant="icon"
      size="sm"
      onClick={toggle}
      title={isCompact ? "Current density: Compact (32px rows). Click for Comfortable (40px)" : "Current density: Comfortable (40px rows). Click for Compact (32px)"}
      aria-label={isCompact ? "Switch to comfortable table density" : "Switch to compact table density"}
      style={{ display: "inline-flex", alignItems: "center", gap: 3, padding: "0 6px", width: "auto", height: 28 }}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <line x1="2" y1="3" x2="14" y2="3" />
        <line x1="2" y1={isCompact ? "8" : "9"} x2="14" y2={isCompact ? "8" : "9"} />
        <line x1="2" y1={isCompact ? "13" : "15"} x2="14" y2={isCompact ? "13" : "15"} />
      </svg>
      <span style={{ fontSize: 10.5, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-faint)" }}>
        {isCompact ? "Cmp" : "Comf"}
      </span>
    </Button>
  );
}
