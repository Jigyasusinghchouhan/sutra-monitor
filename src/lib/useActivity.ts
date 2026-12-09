"use client";

import type { StatusEventDto } from "./api-types";
import { api } from "./api-client";
import { useLiveData } from "./useLiveData";

/** The newest `limit` status events (newest first), refreshed on every live update. */
export function useActivity(limit = 30) {
  return useLiveData<StatusEventDto[]>(async () => {
    const latest = await api.changesLatest();
    const { events } = await api.changes(Math.max(0, latest - limit));
    return events.slice(-limit).reverse();
  }, "activity");
}
