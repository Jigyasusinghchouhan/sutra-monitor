"use client";

import { HTTP_METHODS, WebsiteOptions } from "@/lib/website-config";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";

export function WebsiteAdvancedFields({ options, onChange, authConfigured }: { options: WebsiteOptions; onChange: (next: WebsiteOptions) => void; authConfigured?: boolean }) {
  const set = <K extends keyof WebsiteOptions>(key: K, value: WebsiteOptions[K]) => onChange({ ...options, [key]: value });
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8 }}>
      <div className="form-grid-2">
        <div className="field" style={{ marginBottom: 0 }}><Label>Method</Label><NativeSelect value={options.method} onChange={(e) => set("method", e.target.value)}>{HTTP_METHODS.map((m) => <NativeSelectOption key={m} value={m}>{m}</NativeSelectOption>)}</NativeSelect></div>
        <div className="field" style={{ marginBottom: 0 }}><Label>Accepted status codes</Label><Input value={options.acceptedStatusCodes} onChange={(e) => set("acceptedStatusCodes", e.target.value)} placeholder="200-299,301" /></div>
      </div>
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
        <Label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}><Checkbox checked={options.followRedirects} onCheckedChange={(checked) => set("followRedirects", checked === true)} /> Follow redirects</Label>
        <Label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}><Checkbox checked={options.ignoreTlsErrors} onCheckedChange={(checked) => set("ignoreTlsErrors", checked === true)} /> Ignore TLS/SSL errors</Label>
      </div>
      <div className="form-grid-2">
        <div className="field" style={{ marginBottom: 0 }}><Label>Keyword</Label><Input value={options.keyword} onChange={(e) => set("keyword", e.target.value)} placeholder="Optional — assert response body text" /></div>
        <div className="field" style={{ marginBottom: 0 }}><Label>Keyword mode</Label><NativeSelect value={options.keywordType} onChange={(e) => set("keywordType", e.target.value as "contains" | "not_contains")}><NativeSelectOption value="contains">Contains</NativeSelectOption><NativeSelectOption value="not_contains">Does not contain</NativeSelectOption></NativeSelect></div>
      </div>
      <div className="form-grid-2">
        <div className="field" style={{ marginBottom: 0 }}><Label>JSON path</Label><Input value={options.jsonPath} onChange={(e) => set("jsonPath", e.target.value)} placeholder="Optional — e.g. data.status" /></div>
        <div className="field" style={{ marginBottom: 0 }}><Label>Expected value</Label><Input value={options.jsonExpectedValue} onChange={(e) => set("jsonExpectedValue", e.target.value)} placeholder="ok" /></div>
      </div>
      <div className="field" style={{ marginBottom: 0 }}><Label>Request headers (JSON)</Label><Textarea style={{ minHeight: 60, resize: "vertical", fontFamily: "monospace", fontSize: 12 }} value={options.headersText} onChange={(e) => set("headersText", e.target.value)} placeholder={'{"X-Api-Key": "secret"}'} /></div>
      {options.method !== "GET" && options.method !== "HEAD" && (
        <div className="field" style={{ marginBottom: 0 }}><Label>Request body</Label><Textarea style={{ minHeight: 60, resize: "vertical", fontFamily: "monospace", fontSize: 12 }} value={options.body} onChange={(e) => set("body", e.target.value)} /></div>
      )}
      <div className="form-grid-2">
        <div className="field" style={{ marginBottom: 0 }}><Label>Basic auth username</Label><Input value={options.authUsername} onChange={(e) => set("authUsername", e.target.value)} placeholder="Optional" /></div>
        <div className="field" style={{ marginBottom: 0 }}>
          <Label>Basic auth password{authConfigured && <span style={{ marginLeft: 6, fontSize: 11, color: "var(--good-text)" }}>&#10003; Configured</span>}</Label>
          <Input type="password" value={options.authPassword} onChange={(e) => set("authPassword", e.target.value)} placeholder={authConfigured ? "Leave blank to keep" : ""} />
        </div>
      </div>
    </div>
  );
}
