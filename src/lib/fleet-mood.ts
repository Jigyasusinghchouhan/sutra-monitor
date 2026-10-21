// The fleet "mood": one face that gets sadder as real problems pile up. Pure and explainable — the face is only ever happy when
// there is real data AND nothing is wrong; with no data, or monitoring itself degraded, it says "can't tell" instead of smiling.

export type MoodInput = {
  /** false until the first summary has loaded. */
  loaded: boolean;
  servers: number;
  unhealthyServers: number;
  openIncidents: number;
  criticalIncidents: number;
  failingChecks: number;
  agentsOffline: number;
  agentsStale: number;
  /** null = the website summary is unavailable (not "zero down"). */
  websitesDown: number | null;
  websitesTotal: number;
  /** Celery instances that are down or unreachable; null = the Celery monitor could not be read (unknown, not zero). */
  celeryDown: number | null;
  /** false when the monitoring pipeline itself is degraded or stopped, so "all clear" cannot be trusted. */
  monitoringOk: boolean;
};

export type MoodLevel = "nodata" | "unsure" | "happy" | "fine" | "worried" | "distressed" | "crisis" | "meltdown";
export type Mood = { level: MoodLevel; emoji: string; label: string; detail: string; tone: "good" | "warning" | "critical" | "unknown"; score: number; reasons: string[] };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Weighted count of what is wrong right now. Critical things weigh more than noise. */
export function moodScore(i: MoodInput): number {
  return i.criticalIncidents * 4 + i.unhealthyServers * 3 + i.agentsOffline * 3 + (i.websitesDown ?? 0) * 2 + (i.celeryDown ?? 0) * 3 + i.failingChecks + i.openIncidents + i.agentsStale;
}

export function moodReasons(i: MoodInput): string[] {
  const r: string[] = [];
  if (i.criticalIncidents > 0) r.push(`${plural(i.criticalIncidents, "critical incident")}`);
  if (i.unhealthyServers > 0) r.push(`${plural(i.unhealthyServers, "unhealthy server")}`);
  if (i.agentsOffline > 0) r.push(`${plural(i.agentsOffline, "agent")} offline`);
  if ((i.websitesDown ?? 0) > 0) r.push(`${plural(i.websitesDown ?? 0, "website")} down`);
  if ((i.celeryDown ?? 0) > 0) r.push(`${plural(i.celeryDown ?? 0, "Celery instance")} down`);
  if (i.failingChecks > 0) r.push(`${plural(i.failingChecks, "failing check")}`);
  if (i.openIncidents > i.criticalIncidents) r.push(`${plural(i.openIncidents - i.criticalIncidents, "other open incident")}`);
  if (i.agentsStale > 0) r.push(`${plural(i.agentsStale, "late agent")}`);
  return r;
}

export function fleetMood(i: MoodInput): Mood {
  const score = moodScore(i);
  const reasons = moodReasons(i);
  const base = { score, reasons };
  if (!i.loaded) return { ...base, level: "nodata", emoji: "⏳", label: "Loading…", detail: "Waiting for the first data.", tone: "unknown" };
  if (i.servers === 0 && i.websitesTotal === 0 && i.celeryDown === 0) return { ...base, level: "nodata", emoji: "😴", label: "Nothing is being monitored yet", detail: "Add a server or a website to see its health here.", tone: "unknown" };
  if (score === 0 && !i.monitoringOk) return { ...base, level: "unsure", emoji: "🤔", label: "Can't be sure", detail: "Monitoring itself is degraded, so \"all clear\" can't be trusted.", tone: "warning" };
  if (score === 0 && (i.websitesDown === null || i.celeryDown === null)) return { ...base, level: "unsure", emoji: "🤔", label: "No problems seen", detail: `${i.websitesDown === null ? "Website" : "Celery"} status is unavailable right now.`, tone: "warning" };
  if (score === 0) return { ...base, level: "happy", emoji: "😄", label: "Everything is running great", detail: "All servers, checks and websites are healthy.", tone: "good" };
  if (score <= 3) return { ...base, level: "fine", emoji: "🙂", label: "Mostly fine", detail: "A small issue is open.", tone: "warning" };
  if (score <= 8) return { ...base, level: "worried", emoji: "😟", label: "Needs attention", detail: "Something is failing.", tone: "warning" };
  if (score <= 15) return { ...base, level: "distressed", emoji: "😨", label: "Several things are failing", detail: "Please look at the failures.", tone: "critical" };
  if (score <= 29) return { ...base, level: "crisis", emoji: "😫", label: "Serious trouble", detail: "Many failures at once.", tone: "critical" };
  return { ...base, level: "meltdown", emoji: "😭", label: "Major outage", detail: "A large part of the fleet is failing.", tone: "critical" };
}
