import type { FlowerInstanceStatus } from "@/lib/flower-monitor";

/** Celery/Flower instance status. Throws when the monitor can't be read, so "unreachable" is never shown as "no instances". */
export async function loadCelery(): Promise<FlowerInstanceStatus[]> {
  const res = await fetch("/api/flower", { cache: "no-store" });
  if (!res.ok) throw new Error("Celery status unavailable");
  const body = await res.json() as { instances?: FlowerInstanceStatus[] };
  return body.instances ?? [];
}

/** An instance counts as down when Flower says so, or its HTTP endpoint can't be reached. */
export const isCeleryDown = (c: FlowerInstanceStatus): boolean => c.down || !c.httpReachable;
