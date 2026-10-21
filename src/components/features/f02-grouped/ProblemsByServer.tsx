"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ComponentType } from "react";
import type { IncidentDto, ServerDto } from "@/lib/api-types";
import { SEVERITY } from "@/lib/status";
import { CATEGORY_LABEL, ageFromIso, fmtDateTime } from "@/lib/ui-format";
import { groupProblemsByServer, summarizeGroups, type F02Category, type F02Chip, type F02Group } from "@/lib/features/f02-grouping";
import { HostingTag, StatusTag } from "@/components/Badges";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { IconActivity, IconAlertCircle, IconBox, IconCheckCircle, IconChevronDown, IconDatabase, IconTerminal, type IconProps } from "@/components/icons";
import "./f02.css";

const STORAGE_KEY = "f02-problems-by-server-open";
const MAX_CHIPS = 12;

const CATEGORY_ICON: Record<F02Category, ComponentType<IconProps>> = {
  service: IconTerminal, docker: IconBox, process: IconActivity, database: IconDatabase, other: IconAlertCircle,
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Chip({ chip, serverId }: { chip: F02Chip; serverId: string }) {
  const Icon = CATEGORY_ICON[chip.category];
  const href = chip.incidentId ? `/incidents/${chip.incidentId}` : `/servers/${serverId}?tab=checks`;
  const sev = chip.severity ? SEVERITY[chip.severity].label : "No incident yet";
  const title = [`${CATEGORY_LABEL[chip.category]}: ${chip.name}`, chip.issue, sev, chip.since ? `since ${fmtDateTime(chip.since)}` : null].filter(Boolean).join(" · ");
  return (
    <li>
      <Link href={href} className={`f02-chip f02-chip-${chip.severity ?? "none"}`} title={title} aria-label={title}>
        <Icon className="icon-svg f02-chip-icon" />
        <span className="f02-chip-name mono">{chip.name}</span>
        {chip.since && <span className="f02-chip-age mono">{ageFromIso(chip.since)}</span>}
      </Link>
    </li>
  );
}

function Row({ g }: { g: F02Group }) {
  const shown = g.chips.slice(0, MAX_CHIPS);
  const more = g.chips.length - shown.length;
  return (
    <li className={`f02-row f02-sev-${g.worstSeverity}`}>
      <span className="f02-accent" aria-hidden />
      <div className="f02-head">
        <Link href={`/servers/${g.serverId}`} className="f02-name" title={`Open ${g.serverName}`}>{g.serverName}</Link>
        <span className="f02-tags">
          <HostingTag value={g.environment} />
          <StatusTag kind="severity" value={g.worstSeverity} />
        </span>
      </div>
      <div className="f02-counts">
        <span className={g.failingCount > 0 ? "f02-count is-bad" : "f02-count"}><strong className="tabular">{g.failingCount}</strong> failing</span>
        <span className={g.openIncidents > 0 ? "f02-count is-bad" : "f02-count"}><strong className="tabular">{g.openIncidents}</strong> open {g.openIncidents === 1 ? "incident" : "incidents"}</span>
      </div>
      {g.chips.length > 0 ? (
        <ul className="f02-chips" aria-label={`Failing components on ${g.serverName}`}>
          {shown.map((c) => <Chip key={c.checkId} chip={c} serverId={g.serverId} />)}
          {more > 0 && <li><Link href={`/servers/${g.serverId}?tab=checks`} className="f02-chip f02-chip-more">+{more} more</Link></li>}
        </ul>
      ) : (
        <div className="f02-chips f02-note">No component failing right now; {g.openIncidents === 1 ? "an incident is" : "incidents are"} still open. <Link href="/incidents">Review incidents</Link></div>
      )}
    </li>
  );
}

/** Dashboard "Problems by server": failing components and open incidents grouped per server, worst first.
 * Fed by the Dashboard's live GET /api/servers + GET /api/incidents (useLiveData), so it refreshes with them. */
export function ProblemsByServer({ servers, incidents }: { servers: ServerDto[] | null; incidents: IncidentDto[] | null }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try { const v = localStorage.getItem(STORAGE_KEY); if (v !== null) setOpen(v === "1"); } catch { /* storage unavailable */ }
  }, []);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    try { localStorage.setItem(STORAGE_KEY, next ? "1" : "0"); } catch { /* storage unavailable */ }
  };

  const groups = useMemo(() => (servers && incidents ? groupProblemsByServer(servers, incidents) : null), [servers, incidents]);
  const totals = useMemo(() => (groups ? summarizeGroups(groups) : null), [groups]);

  if (!groups || !totals) {
    return <div className="f02-loading" aria-busy><Skeleton style={{ height: 52 }} /></div>;
  }

  if (groups.length === 0) {
    return (
      <Card variant="panel" asChild className="f02 f02-ok">
        <section aria-label="Problems by server">
          <IconCheckCircle className="icon-svg" />
          <strong>No problems on any server</strong>
          <span className="muted">Every monitored component is running and no incident is open.</span>
        </section>
      </Card>
    );
  }

  const worst = groups[0].worstSeverity;
  return (
    <Card variant="panel" asChild className={`f02 f02-worst-${worst}`}>
      <section aria-labelledby="f02-title">
        <Collapsible open={open} onOpenChange={onOpenChange}>
          <header className="panel-head f02-panel-head">
            <div className="panel-title f02-title">
              <h2 id="f02-title">
                <CollapsibleTrigger className="f02-toggle">
                  <IconChevronDown className="icon-svg f02-chev" />
                  Problems by server
                </CollapsibleTrigger>
              </h2>
              <Badge variant="count" className="tabular">{totals.servers}</Badge>
            </div>
            <span className="f02-summary">
              <span>{plural(totals.servers, "server", "servers")}</span>
              <span className="sep" />
              <span className={totals.failing > 0 ? "tone-critical" : undefined}>{totals.failing} failing</span>
              <span className="sep" />
              <span className={totals.openIncidents > 0 ? "tone-critical" : undefined}>{plural(totals.openIncidents, "open incident", "open incidents")}</span>
            </span>
          </header>
          <CollapsibleContent className="f02-content">
            <ul className="f02-list">
              {groups.map((g) => <Row key={g.serverId} g={g} />)}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      </section>
    </Card>
  );
}

export default ProblemsByServer;
