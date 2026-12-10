// Delivers scheduled SLA reports by email. Runs from the worker's main process (single instance, lock-protected).
// The schedule's next_run_at is advanced BEFORE sending, so a crash can skip one report but never spam recipients in a loop;
// the outcome (sent / failed + error) is always written back so the admin UI shows failures.
import type { Pool } from "pg";
import { loadSmtpConfig, sendEmail } from "./channels.js";
import { resolveRange } from "./sla-math.js";
import { buildSlaReport, reportToHtml } from "./sla-report.js";
import { cadencePreset, nextRunAfter, type Cadence } from "./sla-schedule.js";

type ScheduleRow = { id: string; name: string; cadence: Cadence; recipients: string[]; manual: boolean };

export async function runReportSchedules(pool: Pool, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  const due = await pool.query(
    `SELECT id, name, cadence, recipients, (send_now_requested_at IS NOT NULL) AS manual FROM report_schedules
     WHERE (enabled AND next_run_at <= $1) OR send_now_requested_at IS NOT NULL ORDER BY next_run_at LIMIT 20`, [now]);
  let sent = 0, failed = 0;
  for (const s of due.rows as ScheduleRow[]) {
    if (s.manual) await pool.query(`UPDATE report_schedules SET send_now_requested_at = NULL WHERE id = $1`, [s.id]);
    else await pool.query(`UPDATE report_schedules SET next_run_at = $2 WHERE id = $1`, [s.id, nextRunAfter(s.cadence, now)]);
    try {
      const range = resolveRange(cadencePreset(s.cadence), now);
      if ("error" in range) throw new Error(range.error);
      const report = await buildSlaReport(pool, range, { title: `${s.name}: SLA and uptime report` });
      const smtp = await loadSmtpConfig(pool);
      const html = reportToHtml(report, { forEmail: true });
      await sendEmail(smtp, s.recipients, {
        subject: `[Sutra] ${s.name}: uptime ${report.from.slice(0, 10)} to ${report.to.slice(0, 10)}`,
        text: `${report.title}\nPeriod ${report.from} to ${report.to}\nOverall uptime ${report.overall.uptimePct === null ? "n/a" : report.overall.uptimePct.toFixed(3) + "%"}, ${report.overall.outageCount} outage(s).\nOpen this email in an HTML-capable client for the full report.`,
        html,
      });
      await pool.query(`UPDATE report_schedules SET last_run_at = now(), last_status = 'sent', last_error = NULL WHERE id = $1`, [s.id]);
      sent += 1;
    } catch (error) {
      failed += 1;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      await pool.query(`UPDATE report_schedules SET last_run_at = now(), last_status = 'failed', last_error = $2 WHERE id = $1`, [s.id, message]);
      console.error(JSON.stringify({ event: "report_schedule_failed", scheduleId: s.id, error: message }));
    }
  }
  return { sent, failed };
}
