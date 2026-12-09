import type { ServerDto } from "@/lib/api-types";

/** "Notifications paused" tag: shown only while a server's working-hours schedule is suppressing alerts. It says nothing about health. */
export function NotificationsPausedBadge({ schedule, compact = false }: { schedule: ServerDto["notificationSchedule"]; compact?: boolean }) {
  if (!schedule?.enabled || !schedule.paused) return null;
  const label = compact ? "Notifs paused" : "Notifications paused";
  return (
    <span className="notif-paused" role="status" title={`Alerts for this server are not sent outside working hours (${schedule.description}). Monitoring and incidents continue, so the health shown is still real.`}>
      <span aria-hidden="true">⏸</span> {label}
    </span>
  );
}
