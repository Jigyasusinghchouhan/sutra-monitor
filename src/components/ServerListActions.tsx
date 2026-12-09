"use client";

import { useRouter } from "next/navigation";
import type { SyntheticEvent } from "react";
import type { ServerDto } from "@/lib/api-types";
import { copyText } from "@/lib/ui-format";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconMoreHorizontal, IconTrash } from "@/components/icons";

const stop = (e: SyntheticEvent) => { e.stopPropagation(); };

/**
 * "⋯" actions menu for a server row / card on the Servers list. Rendered inline (never an overlay), so it
 * cannot cover card content; the trigger stops propagation because both the card (a Link) and the table row
 * (onRowClick) navigate. Destructive and admin-only items are gated by `isAdmin` (the API enforces it too).
 */
export function ServerListActions({ server, isAdmin, onRemove, onEnroll, onNotice }: {
  server: ServerDto;
  isAdmin: boolean;
  onRemove: (server: ServerDto) => void;
  onEnroll: (server: ServerDto) => void;
  onNotice: (notice: { tone: "good" | "critical"; text: string }) => void;
}) {
  const router = useRouter();

  async function copy(label: string, value: string | null) {
    if (!value) { onNotice({ tone: "critical", text: `No ${label} reported for ${server.name}.` }); return; }
    onNotice(await copyText(value) ? { tone: "good", text: `Copied ${label}: ${value}` } : { tone: "critical", text: `Could not copy the ${label}.` });
  }

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="icon" size="icon-sm" aria-label={`Actions for ${server.name}`} title="Actions" onClick={stop}>
          <IconMoreHorizontal className="icon-svg" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} aria-label={`Actions for ${server.name}`} className="w-auto min-w-[190px]" onClick={stop}>
        <DropdownMenuLabel aria-hidden="true">{server.name}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => router.push(`/servers/${server.id}`)}>Open server</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copy("hostname", server.agent.hostname ?? server.hostLabel)}>Copy hostname</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copy("IP", server.agent.ip)}>Copy IP</DropdownMenuItem>
        {isAdmin && server.agentStatus === "pending" && (
          <DropdownMenuItem onSelect={() => onEnroll(server)}>Enrollment token…</DropdownMenuItem>
        )}
        {isAdmin && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-[var(--critical-text)] focus:text-[var(--critical-text)]" onSelect={() => onRemove(server)}>
            <IconTrash className="icon-svg" /> Remove server…
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
