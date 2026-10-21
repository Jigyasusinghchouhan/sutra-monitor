"use client";

import { Fragment } from "react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { IconX } from "@/components/icons";
import { SEQUENCE_TIMEOUT_MS, SHORTCUT_HELP } from "@/lib/features/f11-shortcuts";
import "./f11.css";

/** shadcn Dialog listing every keyboard shortcut (opened with `?` or the CommandPalette entry). */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const groups = Array.from(new Set(SHORTCUT_HELP.map((s) => s.group)));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent variant="Sutra" className="modal f11-dialog" style={{ maxWidth: 520 }}>
        <div className="modal-head">
          <div>
            <DialogTitle variant="Sutra">Keyboard shortcuts</DialogTitle>
            <DialogDescription className="f11-desc">
              Shortcuts are ignored while typing in a field. For &ldquo;g&rdquo; shortcuts, press the second key within {SEQUENCE_TIMEOUT_MS / 1000}s.
            </DialogDescription>
          </div>
          <DialogClose asChild><Button type="button" variant="icon" aria-label="Close"><IconX /></Button></DialogClose>
        </div>
        <div className="modal-body f11-body">
          {groups.map((group) => (
            <section key={group} className="f11-group" aria-label={group}>
              <h3 className="f11-group-label">{group}</h3>
              <dl className="f11-list">
                {SHORTCUT_HELP.filter((s) => s.group === group).map((s) => (
                  <div key={s.keys.join("+") + s.label} className="f11-row">
                    <dt className="f11-label">{s.label}</dt>
                    <dd className="f11-keys">
                      <KbdGroup>
                        {s.keys.map((k, i) => (
                          <Fragment key={`${k}-${i}`}>
                            {i > 0 && <span className="f11-sep">{s.keys[0] === "g" ? "then" : "+"}</span>}
                            <Kbd className="f11-kbd">{k}</Kbd>
                          </Fragment>
                        ))}
                      </KbdGroup>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
