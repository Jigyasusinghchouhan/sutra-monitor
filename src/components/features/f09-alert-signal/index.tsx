"use client";

// F09 — Sound + flash on new critical incidents. Public API (F08's TV view imports CriticalAlertSignal from here).
export { CriticalAlertSignal, type CriticalAlertSignalProps } from "./CriticalAlertSignal";
export { CriticalAlertSettings } from "./CriticalAlertSettings";
export {
  useCriticalAlertSignal, useSignalPresenter,
  type ActiveSignal, type CriticalAlertSignalState, type SignalPresenter,
} from "@/lib/features/f09-use-critical-alert-signal";
