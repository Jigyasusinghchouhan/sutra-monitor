import type { ExternalTicketDto } from "@/lib/api-types";
import { TICKET_LABEL } from "@/lib/ticket-kinds";

/** One-line list of the tickets created for an incident (render with `incident.externalTickets`); renders nothing when there are none. */
export function ExternalTicketLinks({ tickets }: { tickets: ExternalTicketDto[] | undefined | null }) {
  if (!tickets || tickets.length === 0) return null;
  return (
    <span style={{ display: "inline-flex", gap: 10, flexWrap: "wrap", fontSize: 12.5 }}>
      {tickets.map((t) => {
        const label = `${TICKET_LABEL[t.kind]} ${t.key ?? ""}`.trim();
        if (t.url && (t.status === "open" || t.status === "closed")) {
          return <a key={t.id} href={t.url} target="_blank" rel="noopener noreferrer" title={t.integration}>{label}{t.status === "closed" ? " (closed)" : ""}</a>;
        }
        return <span key={t.id} title={t.error ?? t.integration} style={{ color: "var(--text-faint)" }}>{TICKET_LABEL[t.kind]}: {t.status === "failed" ? "ticket failed" : "creating ticket"}</span>;
      })}
    </span>
  );
}
