"use client";

import "./f01.css";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api-client";
import { useLiveData } from "@/lib/useLiveData";
import { attentionText, deriveAttention } from "@/lib/features/f01-attention";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { IconAlertTriangle, IconChevronDown } from "@/components/icons";

const PHONE_QUERY = "(max-width: 640px)";
/** Extra poll on top of useLiveUpdates (SSE + its own 7 s/30 s polling), in case every live path is stalled. */
const FALLBACK_POLL_MS = 60_000;

function useIsPhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const sync = () => setPhone(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return phone;
}

/**
 * F01 — needs-attention strip under the Topbar. Hidden while everything is fine (or before the first load /
 * when the summary can't be loaded), live via useLiveUpdates, wraps on tablets, a tappable pill on phones.
 */
export function AttentionBar() {
  const { data, reload } = useLiveData(() => api.dashboardSummary(), "f01-attention");
  const state = useMemo(() => deriveAttention(data), [data]);
  const isPhone = useIsPhone();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void reload(); }, FALLBACK_POLL_MS);
    return () => window.clearInterval(t);
  }, [reload]);

  const summary = attentionText(state);
  const open = !isPhone || expanded;

  return (
    // The live region stays mounted (empty when all is well) so screen readers announce it when problems appear.
    <div className="f01-root" role="status" aria-live="polite" aria-atomic="false">
      {state.visible && (
        <Collapsible open={open} onOpenChange={setExpanded} className={`f01-bar f01-tone-${state.tone}`} data-phone={isPhone ? "true" : "false"}>
          <Link href="/incidents" className="f01-lead" hidden={isPhone} title="View incidents requiring attention">
            <IconAlertTriangle className="f01-icon" />
            <span className="f01-title">Needs attention</span>
          </Link>
          {isPhone && (
            <CollapsibleTrigger className="f01-pill" aria-label={`Needs attention: ${summary}`}>
              <IconAlertTriangle className="f01-icon" />
              <span className="f01-pill-text">{summary}</span>
              <IconChevronDown className="f01-chevron" />
            </CollapsibleTrigger>
          )}
          <CollapsibleContent asChild>
            <ul className="f01-parts" aria-label="Needs attention">
              {state.parts.map((p, i) => (
                <li key={p.key} className={`f01-part f01-tone-${p.tone}`}>
                  {i > 0 && <span className="f01-sep" aria-hidden="true">·</span>}
                  <Link href={p.href} className="f01-link" onClick={() => setExpanded(false)}>
                    <strong className="tabular">{p.count}</strong> {p.label}
                    {p.detail && <span className="f01-detail"> ({p.detail})</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

export default AttentionBar;
