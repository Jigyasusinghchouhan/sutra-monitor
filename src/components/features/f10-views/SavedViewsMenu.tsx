"use client";

import { useId, useState, type FormEvent } from "react";
import "./f10.css";
import { Modal } from "@/components/Modal";
import { ToggleSwitch } from "@/components/ToggleSwitch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import type { SavedViewDto } from "@/lib/features/f10-types";
import { toSavableState, type SavedViewsController } from "@/lib/features/f10-use-saved-views";
import { MAX_VIEW_NAME_LENGTH, describeViewState, validateViewName, viewMatches } from "@/lib/features/f10-views";

// DataTable imports the controller hook through this file so its edit stays one import line.
export { useSavedViews, type SavedViewsController } from "@/lib/features/f10-use-saved-views";

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/** Which option of the "View" select describes what the table shows right now. */
function activeOption(views: SavedViewsController): string {
  const { current, presets, initial } = views;
  const saved = views.views?.find((v) => viewMatches(v.state, current));
  if (saved) return `view:${saved.id}`;
  const preset = presets.find((p) => viewMatches(p.state, current));
  if (preset) return `preset:${preset.id}`;
  if (viewMatches(initial, current)) return "reset";
  return "";
}

/**
 * F10 "View" control for the DataTable toolbar: a select to apply a built-in preset or one of the user's saved views,
 * and a "Views" button opening a dialog to save the current search + filters + sort, rename, overwrite, delete and
 * mark a default (applied automatically when the table mounts).
 */
export function SavedViewsMenu({ views, title }: { views: SavedViewsController; title: string }) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const active = activeOption(views);

  function onSelect(value: string) {
    if (value === "reset") return views.reset();
    if (value.startsWith("preset:")) { const p = views.presets.find((x) => `preset:${x.id}` === value); if (p) views.apply(p.state); return; }
    if (value.startsWith("view:")) { const v = views.views?.find((x) => `view:${x.id}` === value); if (v) views.apply(v.state); }
  }

  if (!views.tableKey) return null;
  const saved = views.views ?? [];

  return (
    <div className="dt-filter f10-views">
      <Label htmlFor={`${uid}-view`}>View</Label>
      <NativeSelect id={`${uid}-view`} value={active} onChange={(e) => onSelect(e.target.value)}>
        {active === "" && <NativeSelectOption value="" disabled>Custom</NativeSelectOption>}
        <NativeSelectOption value="reset">All rows</NativeSelectOption>
        {views.presets.length > 0 && (
          <NativeSelectOptGroup label="Presets">
            {views.presets.map((p) => <NativeSelectOption key={p.id} value={`preset:${p.id}`}>{p.name}</NativeSelectOption>)}
          </NativeSelectOptGroup>
        )}
        {saved.length > 0 && (
          <NativeSelectOptGroup label="My views">
            {saved.map((v) => <NativeSelectOption key={v.id} value={`view:${v.id}`}>{v.isDefault ? `${v.name} (default)` : v.name}</NativeSelectOption>)}
          </NativeSelectOptGroup>
        )}
      </NativeSelect>
      <Button type="button" variant="secondary" size="sm" className="f10-manage" aria-haspopup="dialog" onClick={() => setOpen(true)}>Views…</Button>
      {open && <SavedViewsDialog views={views} title={title} onClose={() => setOpen(false)} />}
    </div>
  );
}

function SavedViewsDialog({ views, title, onClose }: { views: SavedViewsController; title: string; onClose: () => void }) {
  const uid = useId();
  const [name, setName] = useState("");
  const [makeDefault, setMakeDefault] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const currentState = toSavableState(views.current);

  async function run(key: string, action: () => Promise<unknown>, done?: string) {
    setBusy(key); setError(null); setNotice(null);
    try { await action(); if (done) setNotice(done); return true; }
    catch (e) { setError(errorText(e)); return false; }
    finally { setBusy(null); }
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const valid = validateViewName(name);
    if (!valid.ok) { setError(valid.error); return; }
    if (await run("save", () => views.save(valid.value, makeDefault), `Saved "${valid.value}".`)) { setName(""); setMakeDefault(false); }
  }

  async function onRename(view: SavedViewDto) {
    if (!renaming) return;
    const valid = validateViewName(renaming.name);
    if (!valid.ok) { setError(valid.error); return; }
    if (valid.value === view.name) { setRenaming(null); return; }
    if (await run(`rename:${view.id}`, () => views.update(view.id, { name: valid.value }), "Renamed.")) setRenaming(null);
  }

  const saved = views.views;
  return (
    <Modal title={`Saved views · ${title}`} onClose={onClose} maxWidth={600} footer={<Button type="button" variant="secondary" onClick={onClose}>Done</Button>}>
      {error && <div className="banner banner-critical f10-banner" role="alert">{error}</div>}
      {!error && notice && <div className="banner banner-good f10-banner" role="status">{notice}</div>}

      <form className="f10-save" onSubmit={(e) => void onSave(e)}>
        <h3 className="f10-heading">Save the current view</h3>
        <p className="f10-summary">{describeViewState(currentState)}</p>
        <div className="field">
          <label htmlFor={`${uid}-name`}>Name</label>
          <Input id={`${uid}-name`} value={name} maxLength={MAX_VIEW_NAME_LENGTH} onChange={(e) => setName(e.target.value)} placeholder="e.g. Failing AWS servers" autoComplete="off" />
        </div>
        <div className="f10-save-row">
          <span className="f10-switch">
            <ToggleSwitch checked={makeDefault} onChange={setMakeDefault} label="Use as my default view" showText={false} />
            <span aria-hidden="true">Use as my default</span>
          </span>
          <Button type="submit" variant="primary" size="sm" disabled={busy !== null || !name.trim()}>{busy === "save" ? "Saving…" : "Save view"}</Button>
        </div>
      </form>

      <section className="f10-section" aria-labelledby={`${uid}-mine`}>
        <h3 className="f10-heading" id={`${uid}-mine`}>Your views</h3>
        {saved === null ? (
          <p className="f10-summary">{views.error ? views.error : "Loading…"}</p>
        ) : saved.length === 0 ? (
          <p className="f10-summary">No saved views yet. Your views are private to you.</p>
        ) : (
          <ul className="f10-list">
            {saved.map((v) => {
              const isActive = viewMatches(v.state, views.current);
              const editing = renaming?.id === v.id;
              return (
                <li key={v.id} className={`f10-row${isActive ? " is-active" : ""}`}>
                  <div className="f10-row-main">
                    {editing ? (
                      <Input aria-label={`New name for ${v.name}`} value={renaming?.name ?? ""} maxLength={MAX_VIEW_NAME_LENGTH} autoFocus
                        onChange={(e) => setRenaming({ id: v.id, name: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void onRename(v); } }} />
                    ) : (
                      <span className="f10-row-name">
                        {v.name}
                        {v.isDefault && <span className="f10-chip">Default</span>}
                        {isActive && <span className="f10-chip f10-chip-active">Showing</span>}
                      </span>
                    )}
                    <span className="f10-summary">{describeViewState(v.state)}</span>
                  </div>
                  <div className="f10-actions">
                    {editing ? (
                      <>
                        <Button type="button" variant="primary" size="sm" disabled={busy !== null} onClick={() => void onRename(v)}>Save</Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setRenaming(null)}>Cancel</Button>
                      </>
                    ) : confirmDelete === v.id ? (
                      <>
                        <Button type="button" variant="danger" size="sm" disabled={busy !== null} onClick={() => void run(`delete:${v.id}`, () => views.remove(v.id), `Deleted "${v.name}".`).then(() => setConfirmDelete(null))}>Delete</Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(null)}>Keep</Button>
                      </>
                    ) : (
                      <>
                        <Button type="button" variant="secondary" size="sm" onClick={() => { views.apply(v.state); onClose(); }}>Apply</Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => { setRenaming({ id: v.id, name: v.name }); setConfirmDelete(null); }}>Rename</Button>
                        <Button type="button" variant="ghost" size="sm" disabled={busy !== null || isActive} title="Replace this view's search, filters and sort with the current ones"
                          onClick={() => void run(`state:${v.id}`, () => views.update(v.id, { state: currentState }), `Updated "${v.name}".`)}>Overwrite</Button>
                        <Button type="button" variant="ghost" size="sm" disabled={busy !== null}
                          onClick={() => void run(`default:${v.id}`, () => views.update(v.id, { isDefault: !v.isDefault }), v.isDefault ? "Default removed." : `"${v.name}" is now your default.`)}>
                          {v.isDefault ? "Unset default" : "Make default"}
                        </Button>
                        <Button type="button" variant="ghost" size="sm" className="f10-danger" onClick={() => { setConfirmDelete(v.id); setRenaming(null); }}>Delete</Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {views.presets.length > 0 && (
        <section className="f10-section" aria-labelledby={`${uid}-presets`}>
          <h3 className="f10-heading" id={`${uid}-presets`}>Built-in</h3>
          <div className="row-wrap">
            {views.presets.map((p) => (
              <Button key={p.id} type="button" variant="secondary" size="sm" onClick={() => { views.apply(p.state); onClose(); }}>{p.name}</Button>
            ))}
          </div>
        </section>
      )}
    </Modal>
  );
}
