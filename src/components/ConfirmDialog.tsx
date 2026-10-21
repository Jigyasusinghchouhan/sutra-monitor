"use client";

import { type ReactNode, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { IconAlertTriangle, IconX } from "./icons";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  confirmVariant?: "danger" | "primary";
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  confirmVariant = "danger",
  cancelLabel = "Cancel",
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  async function handleConfirm() {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      onClose();
    }
  }

  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen && !busy) onClose(); }}>
      <DialogContent variant="Sutra" asChild aria-describedby={undefined}>
        <section className="modal" style={{ maxWidth: 440 }}>
          <div className="modal-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {confirmVariant === "danger" && (
                <IconAlertTriangle className="icon-svg" style={{ color: "var(--critical)", width: 18, height: 18 }} />
              )}
              <DialogTitle variant="Sutra">{title}</DialogTitle>
            </div>
            <Button variant="icon" aria-label="Close" disabled={busy} onClick={onClose}>
              <IconX />
            </Button>
          </div>
          <div className="modal-body" style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5 }}>
            {description}
          </div>
          <div className="modal-foot">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {cancelLabel}
            </Button>
            <Button
              type="button"
              variant={confirmVariant}
              disabled={busy}
              onClick={() => void handleConfirm()}
            >
              {busy ? "Working…" : confirmLabel}
            </Button>
          </div>
        </section>
      </DialogContent>
    </Dialog>
  );
}
