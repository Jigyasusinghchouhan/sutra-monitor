// RFC 5545 feed of an on-call schedule: one VEVENT per on-call stretch (rotation shifts with overrides applied). Pure.
import type { OnCallSegment } from "../../apps/worker/src/on-call-rotation";

const pad = (n: number) => String(n).padStart(2, "0");
export const icalDate = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
export const icalEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds a content line at 75 octets (continuation lines start with one space), never splitting a UTF-8 character. */
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > limit) { out.push(current); current = " "; bytes = 1; limit = 75; }
    current += ch; bytes += size;
  }
  out.push(current);
  return out.join("\r\n");
}

export function buildIcal(schedule: { id: string; name: string }, segments: Array<OnCallSegment & { userName: string }>, now: Date = new Date()): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Sutra Monitor//On-call//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${icalEscape(`On-call: ${schedule.name}`)}`];
  for (const seg of segments) {
    lines.push("BEGIN:VEVENT",
      `UID:${schedule.id}-${icalDate(seg.start)}-${seg.userId}@sutra-monitor`,
      `DTSTAMP:${icalDate(now)}`, `DTSTART:${icalDate(seg.start)}`, `DTEND:${icalDate(seg.end)}`,
      `SUMMARY:${icalEscape(`On call: ${seg.userName}${seg.source === "override" ? " (override)" : ""}`)}`,
      `DESCRIPTION:${icalEscape(`${schedule.name} on-call shift`)}`, "TRANSP:TRANSPARENT", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
