"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

type Provider = "google" | "microsoft" | "okta" | "keycloak" | "custom";
type View = {
  configured: boolean; redirectUri: string | null; envDomainRestriction: string | null;
  presets: Record<Provider, { label: string; issuerHint: string }>;
  config: { enabled: boolean; provider: Provider; issuerUrl: string; clientId: string; hasClientSecret: boolean; allowedDomains: string[]; defaultRole: "viewer" | "admin"; enforceSso: boolean; updatedAt: string; updatedBy: string | null } | null;
};

/** Admin page for OpenID Connect single sign-on (Google, Microsoft Entra, Okta, Keycloak or any OIDC provider). */
export function SsoSection() {
  const [view, setView] = useState<View | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<Provider>("google");
  const [issuerUrl, setIssuerUrl] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [domains, setDomains] = useState("");
  const [defaultRole, setDefaultRole] = useState<"viewer" | "admin">("viewer");
  const [enforce, setEnforce] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/sso/config");
      const j = await r.json().catch(() => ({})) as View & { error?: string };
      if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status})`);
      setView(j);
      if (j.config) {
        setEnabled(j.config.enabled); setProvider(j.config.provider); setIssuerUrl(j.config.issuerUrl); setClientId(j.config.clientId);
        setDomains(j.config.allowedDomains.join(", ")); setDefaultRole(j.config.defaultRole); setEnforce(j.config.enforceSso);
      }
    } catch (e) { setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not load SSO settings." }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMessage(null);
    try {
      const r = await fetch("/api/sso/config", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, provider, issuerUrl, clientId, clientSecret: clientSecret || undefined, allowedDomains: domains, defaultRole, enforceSso: enforce }),
      });
      const j = await r.json().catch(() => ({})) as { error?: string };
      if (!r.ok) { setMessage({ tone: "critical", text: j.error ?? "Could not save." }); return; }
      setClientSecret("");
      setMessage({ tone: "good", text: "Single sign-on settings saved." });
      await load();
    } catch { setMessage({ tone: "critical", text: "Could not reach the server." }); } finally { setBusy(false); }
  }

  if (!view) return <section className="card"><CardContent>{message?.text ?? "Loading…"}</CardContent></section>;
  const presets = view.presets;

  return (
    <Card>
      <CardHeader><h2>Single sign-on (OpenID Connect)</h2></CardHeader>
      <CardContent>
        <form onSubmit={save} style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 640 }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            Register this application at your identity provider as a web app with the redirect URI below, then enter the issuer and client credentials.
          </p>
          <div className="field">
            <Label htmlFor="sso-redirect">Redirect URI (register this at the provider)</Label>
            <Input id="sso-redirect" readOnly value={view.redirectUri ?? "Set NEXT_PUBLIC_APP_URL to the public https URL of this app"} onFocus={(e) => e.currentTarget.select()} />
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
            <input type="checkbox" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); if (!e.target.checked) setEnforce(false); }} /> Enable single sign-on
          </label>
          <div className="field">
            <Label htmlFor="sso-provider">Provider</Label>
            <NativeSelect id="sso-provider" value={provider} onChange={(e) => setProvider(e.target.value as Provider)}>
              {(Object.keys(presets) as Provider[]).map((p) => <option key={p} value={p}>{presets[p].label}</option>)}
            </NativeSelect>
          </div>
          <div className="field">
            <Label htmlFor="sso-issuer">Issuer URL <span className="hint">e.g. {presets[provider].issuerHint}</span></Label>
            <Input id="sso-issuer" value={issuerUrl} onChange={(e) => setIssuerUrl(e.target.value)} placeholder={presets[provider].issuerHint} required />
          </div>
          <div className="field"><Label htmlFor="sso-client">Client ID</Label><Input id="sso-client" value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" /></div>
          <div className="field">
            <Label htmlFor="sso-secret">Client secret <span className="hint">{view.config?.hasClientSecret ? "(stored encrypted; leave blank to keep it)" : "(stored encrypted)"}</span></Label>
            <Input id="sso-secret" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="new-password" required={!view.config} />
          </div>
          <div className="field">
            <Label htmlFor="sso-domains">Allowed email domains <span className="hint">(comma separated; empty = any domain the provider vouches for)</span></Label>
            <Input id="sso-domains" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="example.com" />
            {view.envDomainRestriction && <p className="hint" style={{ margin: "4px 0 0" }}>This deployment also restricts all accounts to @{view.envDomainRestriction} (MONITOR_ALLOWED_EMAIL_DOMAIN); that applies to SSO too.</p>}
          </div>
          <div className="field">
            <Label htmlFor="sso-role">Role for people who sign in for the first time</Label>
            <NativeSelect id="sso-role" value={defaultRole} onChange={(e) => setDefaultRole(e.target.value as "viewer" | "admin")}>
              <option value="viewer">Viewer (read-only)</option>
              <option value="admin">Administrator (full access)</option>
            </NativeSelect>
            {defaultRole === "admin" && <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--critical-text)" }}>Everyone the provider allows (and the domain list permits) becomes an administrator. Prefer Viewer and promote people under Users.</p>}
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
            <input type="checkbox" checked={enforce} disabled={!enabled} onChange={(e) => setEnforce(e.target.checked)} style={{ marginTop: 3 }} />
            <span>Enforce SSO: password sign-in is refused for viewers and for anyone who has signed in with SSO. Administrators who have never used SSO keep password sign-in as a break-glass path, so a provider outage cannot lock everyone out.</span>
          </label>
          <div style={{ fontSize: 12, lineHeight: 1.5, border: "1px solid var(--line, #ddd)", borderRadius: 8, padding: "10px 12px" }}>
            <strong>How this interacts with two-factor authentication.</strong> SSO sign-in does not ask for the local authenticator code: your identity provider is trusted to
            perform MFA, so enable MFA there. If &quot;Require MFA for administrators&quot; is on (System tab), administrators still have to enroll a local authenticator before using the dashboard,
            even after SSO. Local MFA for password sign-in is unchanged. Existing accounts are linked to the provider only when it reports a verified email address; the match is by the provider&apos;s
            stable user ID after that.
          </div>
          {message && <p role="status" style={{ margin: 0, fontSize: 13, color: message.tone === "good" ? "var(--good-text)" : "var(--critical-text)" }}>{message.text}</p>}
          <div><Button variant="primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save SSO settings"}</Button></div>
          {view.config && <p className="hint" style={{ margin: 0 }}>Last changed {new Date(view.config.updatedAt).toLocaleString()}{view.config.updatedBy ? ` by ${view.config.updatedBy}` : ""}.</p>}
        </form>
      </CardContent>
    </Card>
  );
}
