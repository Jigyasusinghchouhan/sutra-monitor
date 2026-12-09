"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui";

type PageItem = { checkId: string; displayName: string; checkName?: string };
type Page = { id: string; slug: string; title: string; description: string | null; published: boolean; items: PageItem[] };
type CheckOpt = { id: string; name: string };
type Envelope<T> = { success?: boolean; data?: T; message?: string | null };
type Draft = { id: string | null; slug: string; title: string; description: string; published: boolean; items: PageItem[] };
const EMPTY: Draft = { id: null, slug: "", title: "", description: "", published: false, items: [] };

/** Admin management of public status pages. Each included check needs a PUBLIC display name, so internal names never leak. */
export function StatusPagesSection() {
  const [pages, setPages] = useState<Page[] | null>(null);
  const [checks, setChecks] = useState<CheckOpt[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const [pr, cr] = await Promise.all([fetch("/api/status-pages", { cache: "no-store" }), fetch("/api/checks", { cache: "no-store" })]);
    if (!pr.ok) { setPages([]); setError("Could not load status pages."); return; }
    setPages(((await pr.json()) as Envelope<{ pages: Page[] }>).data?.pages ?? []);
    if (cr.ok) setChecks((((await cr.json()) as { checks?: CheckOpt[] }).checks ?? []).map((c) => ({ id: c.id, name: c.name })));
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setError("");
    const payload = { slug: draft.slug, title: draft.title, description: draft.description, published: draft.published, items: draft.items.map((i) => ({ checkId: i.checkId, displayName: i.displayName })) };
    const res = await fetch(draft.id ? `/api/status-pages/${draft.id}` : "/api/status-pages", { method: draft.id ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    if (!res.ok) { const b = await res.json().catch(() => ({})) as Envelope<unknown>; setError(b.message ?? "Could not save the page."); return; }
    setDraft(null);
    void load();
  }

  async function remove(p: Page) {
    if (!window.confirm(`Delete the status page "${p.title}"? Its public URL stops working immediately.`)) return;
    const res = await fetch(`/api/status-pages/${p.id}`, { method: "DELETE" });
    if (!res.ok) setError("Could not delete the page."); else void load();
  }

  const toggleCheck = (c: CheckOpt) => setDraft((d) => d && ({ ...d, items: d.items.some((i) => i.checkId === c.id) ? d.items.filter((i) => i.checkId !== c.id) : [...d.items, { checkId: c.id, displayName: "" }] }));
  const rename = (checkId: string, displayName: string) => setDraft((d) => d && ({ ...d, items: d.items.map((i) => (i.checkId === checkId ? { ...i, displayName } : i)) }));

  return (
    <Card style={{ marginTop: 16 }}>
      <CardHeader>
        <h2>Public status pages</h2>
        {!draft && <Button variant="primary" size="sm" onClick={() => { setError(""); setDraft(EMPTY); }}>New page</Button>}
      </CardHeader>
      <CardContent>
        <p style={{ color: "var(--text-secondary)", fontSize: 12.5, margin: "0 0 12px" }}>
          Anyone with the link can view a published page at <span className="mono">/status/&lt;slug&gt;</span>, with no sign-in. It shows only the public name you give each check,
          its current state, 30/90-day uptime, recent incidents and any incident updates you mark as public.
        </p>
        {error && <div role="alert" style={{ color: "var(--critical-text)", fontSize: 12, marginBottom: 8 }}>{error}</div>}

        {draft && (
          <form onSubmit={save} style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 620, marginBottom: 16 }}>
            <div className="field"><Label>Slug</Label><Input value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value.toLowerCase() })} placeholder="e.g. main" maxLength={50} required /></div>
            <div className="field"><Label>Title</Label><Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} maxLength={120} required /></div>
            <div className="field"><Label>Description (optional)</Label><Textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={500} style={{ minHeight: 50 }} /></div>
            <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
              <input type="checkbox" checked={draft.published} onChange={(e) => setDraft({ ...draft, published: e.target.checked })} /> Published (visible to anyone with the link)
            </label>
            <div>
              <Label>Checks shown on this page</Label>
              {checks.length === 0 && <div style={{ color: "var(--text-faint)", fontSize: 12 }}>No checks available.</div>}
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6, maxHeight: 280, overflow: "auto" }}>
                {checks.map((c) => {
                  const item = draft.items.find((i) => i.checkId === c.id);
                  return (
                    <div key={c.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <label style={{ display: "flex", gap: 6, alignItems: "center", flex: "0 0 220px", fontSize: 12.5 }}>
                        <input type="checkbox" checked={Boolean(item)} onChange={() => toggleCheck(c)} /> <span>{c.name}</span>
                      </label>
                      {item && <Input value={item.displayName} onChange={(e) => rename(c.id, e.target.value)} placeholder="Public display name (required)" maxLength={120} required aria-label={`Public name for ${c.name}`} />}
                    </div>
                  );
                })}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Button type="submit" variant="primary" size="sm">{draft.id ? "Save changes" : "Create page"}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </form>
        )}

        {(pages ?? []).length === 0 && <div style={{ color: "var(--text-faint)", fontSize: 12.5 }}>{pages === null ? "Loading…" : "No status pages yet."}</div>}
        {(pages ?? []).map((p) => (
          <div key={p.id} style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "10px 0", borderTop: "1px solid var(--border)" }}>
            <div style={{ flex: "1 1 220px" }}>
              <div className="cell-title">{p.title}</div>
              <a className="mono" style={{ fontSize: 11.5 }} href={`/status/${p.slug}`} target="_blank" rel="noreferrer">/status/{p.slug}</a>
              <span style={{ color: "var(--text-faint)", fontSize: 11.5, marginLeft: 8 }}>{p.items.length} check(s)</span>
            </div>
            <StatusBadge status={p.published ? "good" : "unknown"} label={p.published ? "Published" : "Draft"} />
            <Button size="sm" variant="secondary" onClick={() => { setError(""); setDraft({ id: p.id, slug: p.slug, title: p.title, description: p.description ?? "", published: p.published, items: p.items }); }}>Edit</Button>
            <Button size="sm" variant="danger" onClick={() => void remove(p)}>Delete</Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
