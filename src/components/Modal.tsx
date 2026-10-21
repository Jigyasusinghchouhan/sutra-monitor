"use client";

import type { ReactNode } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { IconX } from "./icons";

const FIRST_FIELD = "input,select,textarea,button:not(.icon-btn)";

/** Sutra modal on shadcn <Dialog> (Radix: focus trap, Escape, outside-click, scroll lock, focus return).
 *  Mounted = open; closing calls `onClose`. Same props as before. */
export function Modal({ title, onClose, children, footer, maxWidth = 520, onSubmit }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; maxWidth?: number; onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void }) {
  const body = (
    <>
      <div className="modal-head">
        <DialogTitle variant="Sutra">{title}</DialogTitle>
        <DialogClose asChild><Button type="button" variant="icon" aria-label="Close"><IconX /></Button></DialogClose>
      </div>
      <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </>
  );
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        variant="Sutra"
        className="modal"
        style={{ maxWidth }}
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).querySelector<HTMLElement>(FIRST_FIELD)?.focus(); }}
      >
        {onSubmit ? <form onSubmit={onSubmit}>{body}</form> : body}
      </DialogContent>
    </Dialog>
  );
}
