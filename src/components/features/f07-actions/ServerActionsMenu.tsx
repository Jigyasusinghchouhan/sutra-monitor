"use client";

import "./f07.css";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ServerDto } from "@/lib/api-types";
import { api, legacyGet } from "@/lib/api-client";
import { copyText } from "@/lib/ui-format";
import { LogsModal } from "@/components/LogsModal";
import { EnrollmentModal } from "@/components/EnrollmentModal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { IconAlertCircle, IconCheckCircle, IconChevronDown, IconMoreHorizontal, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ActionItemBody, ActionMenuList } from "./ActionMenuList";
import { ComponentPicker } from "./ComponentPicker";
import {
  buildActionItems, copyValuesFor, groupActionItems, isAdminRole, monitoringConfirmText, monitoringDoneText, restartConfirmText, restartRequestedText,
  type ActionItem, type LogTargetType, type MonitoringKey, type MonitoringState, type PickerMode, type PickerTarget, type ViewerRole,
} from "./helpers";

/** Same breakpoint as the phone rules in globals.css. */
const PHONE_QUERY = "(max-width: 640px)";
function subscribePhone(onChange: () => void) {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const phoneSnapshot = () => window.matchMedia(PHONE_QUERY).matches;
const phoneServerSnapshot = () => false;

type Toast = { id: number; tone: "good" | "critical"; text: string };
type LogTarget = { targetType: LogTargetType; target: string; checkId?: string };
const TOAST_MS = 4000;

/** Lets a just-closed dialog finish unmounting before the next one opens. */
const afterClose = (fn: () => void) => { window.setTimeout(fn, 0); };

/**
 * F07 — "Actions" menu for the server detail header. Viewers get the read-only items (copy + links); admins also get
 * Restart…, View logs…, per-category monitoring switches and a one-time enrollment token.
 * Desktop: shadcn DropdownMenu under the button. Phones (≤640px): the same items in a bottom Sheet with 44px rows.
 * Items that open a dialog (Restart…, View logs…, a monitoring confirm(), enrollment) run once the menu / sheet has
 * closed and focus is back on the trigger, so that dialog returns focus to the trigger too.
 */
export function ServerActionsMenu({ server, onChanged }: { server: ServerDto; onChanged?: () => void }) {
  const phone = useSyncExternalStore(subscribePhone, phoneSnapshot, phoneServerSnapshot);
  const [role, setRole] = useState<ViewerRole>(null);
  const [open, setOpen] = useState(false);
  const [monitoring, setMonitoring] = useState<MonitoringState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerMode | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogTarget | null>(null);
  const [enrollment, setEnrollment] = useState<{ token: string; expiresAt: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel?: string;
    confirmVariant?: "danger" | "primary";
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** Work queued by onSelect for when the menu / sheet has closed (see onCloseAutoFocus). */
  const afterMenuClose = useRef<(() => void) | null>(null);
  const toastSeq = useRef(0);
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const menuId = `${baseId}-menu`;

  // Same source as the Sidebar / Profile page: GET /api/auth/me → { admin: { role } }. Until it answers, read-only.
  useEffect(() => {
    let cancelled = false;
    legacyGet<{ admin?: { role?: string } }>("/auth/me")
      .then((p) => { if (!cancelled) setRole(p.admin?.role ?? null); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast((cur) => (cur?.id === toast.id ? null : cur)), TOAST_MS);
    return () => window.clearTimeout(t);
  }, [toast]);

  const admin = isAdminRole(role);
  const copy = useMemo(() => copyValuesFor(server), [server]);
  const items = useMemo(() => buildActionItems({ role, copy, monitoring, busy: busy !== null }), [role, copy, monitoring, busy]);

  function showToast(tone: Toast["tone"], text: string) {
    toastSeq.current += 1;
    setToast({ id: toastSeq.current, tone, text });
  }

  function loadMonitoring() {
    api.configuration(server.id)
      .then((cfg) => setMonitoring({ docker: cfg.monitoring.docker, services: cfg.monitoring.services, processes: cfg.monitoring.processes }))
      .catch(() => undefined); // items stay disabled ("Loading…"); the Configuration tab shows the real error
  }

  function setMenuOpen(next: boolean) {
    setOpen(next);
    if (next && admin) loadMonitoring();
  }

  /** Close the menu / sheet; `then` runs after it has unmounted and handed focus back to the trigger. */
  function closeMenu(then?: () => void) {
    afterMenuClose.current = then ?? null;
    setOpen(false);
  }

  /** Radix onCloseAutoFocus of the DropdownMenu content and of the Sheet: focus the trigger, then run queued work. */
  function onCloseAutoFocus(e: Event) {
    const then = afterMenuClose.current;
    afterMenuClose.current = null;
    if (!then) return; // Radix default: back to the trigger (or, after an outside click, wherever the user clicked)
    e.preventDefault();
    triggerRef.current?.focus();
    then();
  }

  async function copyValue(value: string | null, what: string) {
    if (!value) return;
    if (await copyText(value)) showToast("good", `${what} copied: ${value}`);
    else showToast("critical", `Could not copy the ${what.toLowerCase()} — the browser blocked clipboard access.`);
  }

  function toggleMonitoring(key: MonitoringKey) {
    if (!admin || !monitoring || busy) return;
    const next = !monitoring[key];
    setConfirmDialog({
      open: true,
      title: next ? "Enable Monitoring" : "Disable Monitoring",
      description: monitoringConfirmText(key, next, server.name),
      confirmLabel: next ? "Enable" : "Disable",
      confirmVariant: next ? "primary" : "danger",
      onConfirm: async () => {
        const before = monitoring;
        setMonitoring({ ...monitoring, [key]: next });
        setBusy(`monitor:${key}`);
        try {
          // Same request the Configuration tab's category switch sends (PUT /api/servers/{id}/configuration).
          const cfg = await api.updateConfiguration(server.id, { monitoring: { [key]: next } });
          setMonitoring({ docker: cfg.monitoring.docker, services: cfg.monitoring.services, processes: cfg.monitoring.processes });
          showToast("good", monitoringDoneText(key, next));
          onChanged?.();
        } catch (e) {
          setMonitoring(before);
          showToast("critical", e instanceof Error ? e.message : "Could not save.");
        } finally { setBusy(null); }
      },
    });
  }

  async function performGenerateEnrollment() {
    setBusy("enroll");
    try {
      const t = await api.createEnrollment(server.id);
      setEnrollment({ token: t.token, expiresAt: t.expiresAt }); // shown once in EnrollmentModal; never logged or stored
    } catch (e) {
      showToast("critical", e instanceof Error ? e.message : "Could not create enrollment token.");
    } finally { setBusy(null); }
  }

  function generateEnrollment() {
    if (!admin || busy) return;
    if (server.agentStatus !== "pending") {
      setConfirmDialog({
        open: true,
        title: "Regenerate Enrollment Token",
        description: `Generate a new enrollment token for ${server.name}? Whoever holds it can enroll an agent as this server until it expires.`,
        confirmLabel: "Generate Token",
        confirmVariant: "primary",
        onConfirm: () => performGenerateEnrollment(),
      });
      return;
    }
    void performGenerateEnrollment();
  }

  function onSelect(item: ActionItem) {
    if (item.disabled) return;
    if (!item.readOnly && !admin) return; // defence in depth; viewers never get these items
    switch (item.id) {
      case "copy-ip": closeMenu(); void copyValue(copy.ip, "IP address"); return;
      case "copy-hostname": closeMenu(); void copyValue(copy.hostname, "Hostname"); return;
      case "copy-id": closeMenu(); void copyValue(copy.id, "Server id"); return;
      case "open-agents": closeMenu(); return; // the <Link> navigates
      case "restart": case "logs": {
        const mode: PickerMode = item.id === "restart" ? "restart" : "logs";
        closeMenu(() => { setPickerError(null); setPicker(mode); });
        return;
      }
      case "enroll": closeMenu(() => void generateEnrollment()); return;
      default: {
        if (item.id.startsWith("monitor:")) {
          const key = item.id.slice("monitor:".length) as MonitoringKey;
          closeMenu(() => void toggleMonitoring(key));
        }
      }
    }
  }

  function onPick(t: PickerTarget) {
    if (picker === "logs") {
      setPicker(null);
      afterClose(() => setLogs({ targetType: t.logType, target: t.target, checkId: t.checkId ?? undefined }));
      return;
    }
    if (!admin || !t.restart || pendingKey) return;
    setConfirmDialog({
      open: true,
      title: `Restart ${t.label}`,
      description: restartConfirmText(t.label, server.name),
      confirmLabel: "Restart",
      confirmVariant: "danger",
      onConfirm: async () => {
        setPendingKey(t.key);
        setPickerError(null);
        try {
          await api.restart(server.id, t.restart!, t.target);
          setPicker(null);
          showToast("good", restartRequestedText(t.label));
        } catch (e) {
          setPickerError(e instanceof Error ? e.message : "Could not request restart.");
        } finally {
          setPendingKey(null);
        }
      },
    });
  }

  const triggerProps = {
    ref: triggerRef,
    id: triggerId,
    type: "button" as const,
    variant: "secondary" as const,
    size: "sm" as const,
    className: "f07-trigger",
    disabled: busy === "enroll",
    children: <>
      <IconMoreHorizontal className="icon-svg" />
      <span>{busy === "enroll" ? "Generating…" : "Actions"}</span>
      <IconChevronDown className="icon-svg f07-chevron" />
    </>,
  };

  return (
    <div className="f07-root">
      {phone ? <>
        <Button {...triggerProps} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setMenuOpen(!open)} />
        <Sheet open={open} onOpenChange={setMenuOpen}>
          <SheetContent variant="Sutra" side="bottom" className="f07-sheet" overlayClassName="sidebar-sheet-overlay" aria-describedby={undefined}
            onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-f07-item]:not(:disabled)")?.focus(); }}
            onCloseAutoFocus={onCloseAutoFocus}>
            <div className="f07-sheet-grip" aria-hidden="true" />
            <SheetTitle className="f07-sheet-title">Actions · {server.name}</SheetTitle>
            <ActionMenuList id={menuId} labelledBy={triggerId} items={items} onSelect={onSelect} />
            <div className="f07-sheet-foot">
              <Button type="button" variant="secondary" className="f07-sheet-cancel" onClick={() => setOpen(false)}>Cancel</Button>
            </div>
          </SheetContent>
        </Sheet>
      </> : (
        <DropdownMenu open={open} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild><Button {...triggerProps} /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6} collisionPadding={16} className="f07-dropdown" onCloseAutoFocus={onCloseAutoFocus} onFocusOutside={(e) => e.preventDefault()}>
            {groupActionItems(items).map((g, gi) => (
              <DropdownMenuGroup key={g.group} aria-label={g.group}>
                {gi > 0 && <DropdownMenuSeparator className="mx-1.5" />}
                <DropdownMenuLabel aria-hidden="true" className="f07-group-label">{g.group}</DropdownMenuLabel>
                {g.items.map((item) => item.kind === "link" && item.href ? (
                  <DropdownMenuItem key={item.id} asChild className="f07-item" onSelect={() => onSelect(item)}>
                    <Link href={item.href}><ActionItemBody item={item} /></Link>
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem key={item.id} className="f07-item" disabled={item.disabled}
                    role={item.kind === "toggle" ? "menuitemcheckbox" : "menuitem"}
                    aria-checked={item.kind === "toggle" ? item.checked === true : undefined}
                    onSelect={() => onSelect(item)}>
                    <ActionItemBody item={item} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {picker && admin && (
        <ComponentPicker mode={picker} serverId={server.id} serverName={server.name} pendingKey={pendingKey} error={pickerError}
          onPick={(t) => void onPick(t)} onClose={() => { if (!pendingKey) { setPicker(null); setPickerError(null); } }} />
      )}
      {logs && <LogsModal serverId={server.id} targetType={logs.targetType} target={logs.target} checkId={logs.checkId} onClose={() => setLogs(null)} />}
      {enrollment && <EnrollmentModal serverName={server.name} token={enrollment.token} expiresAt={enrollment.expiresAt} onClose={() => setEnrollment(null)} />}
      {confirmDialog && (
        <ConfirmDialog
          open={confirmDialog.open}
          title={confirmDialog.title}
          description={confirmDialog.description}
          confirmLabel={confirmDialog.confirmLabel}
          confirmVariant={confirmDialog.confirmVariant}
          onConfirm={confirmDialog.onConfirm}
          onClose={() => setConfirmDialog(null)}
        />
      )}

      <div className="toast-stack f07-toast-stack" role="status" aria-live="polite">
        {toast && (
          <div key={toast.id} className={`toast f07-toast is-${toast.tone}`}>
            {toast.tone === "good" ? <IconCheckCircle className="icon-svg" /> : <IconAlertCircle className="icon-svg" />}
            <strong>{toast.text}</strong>
            <Button type="button" variant="icon" className="f07-toast-close" aria-label="Dismiss" onClick={() => setToast(null)}><IconX /></Button>
          </div>
        )}
      </div>
    </div>
  );
}
