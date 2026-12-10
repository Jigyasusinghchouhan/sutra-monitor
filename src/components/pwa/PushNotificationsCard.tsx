"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { CardHeader, CardContent } from "@/components/ui/card";
import { pushSupport, sha256Hex, urlBase64ToUint8Array, type PushSupport } from "@/lib/web-push-client";

type Device = { id: string; endpointHash: string; device: string | null; createdAt: string; lastSuccessAt: string | null; lastError: string | null };
type PushState = { configured: boolean; publicKey: string | null; devices: Device[] };
type Envelope<T> = { success: boolean; data: T | null; message: string | null };

async function call<T>(method: string, url: string, body?: unknown): Promise<Envelope<T>> {
  const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json().catch(() => null) as Envelope<T> | null;
  return json ?? { success: false, data: null, message: `Request failed (${r.status}).` };
}

export function PushNotificationsCard() {
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [state, setState] = useState<PushState | null>(null);
  const [thisHash, setThisHash] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "critical"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const s = pushSupport({
      hasServiceWorker: "serviceWorker" in navigator, hasPushManager: "PushManager" in window, hasNotification: "Notification" in window, userAgent: navigator.userAgent,
      standalone: window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true, secure: window.isSecureContext,
    });
    setSupport(s);
    const res = await call<PushState>("GET", "/api/me/push");
    if (res.success && res.data) setState(res.data); else setMessage({ tone: "critical", text: res.message ?? "Could not load your devices." });
    if (!s.supported) return;
    setPermission(Notification.permission);
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    setThisHash(sub ? await sha256Hex(sub.endpoint) : null);
  }, []);

  useEffect(() => { void refresh().catch((e) => setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not check push support." })); }, [refresh]);

  const subscribed = Boolean(thisHash && state?.devices.some((d) => d.endpointHash === thisHash));

  async function enable() {
    if (!state?.publicKey) return;
    setBusy(true); setMessage(null);
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== "granted") { setMessage({ tone: "critical", text: result === "denied" ? "Notifications are blocked for this site. Allow them in your browser or device settings, then try again." : "Permission was not granted." }); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(state.publicKey) });
      const res = await call("POST", "/api/me/push", sub.toJSON());
      if (!res.success) { await sub.unsubscribe().catch(() => false); setMessage({ tone: "critical", text: res.message ?? "Could not save the subscription." }); return; }
      setMessage({ tone: "good", text: "Notifications enabled on this device." });
      await refresh();
    } catch (e) { setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not enable notifications." }); }
    finally { setBusy(false); }
  }

  async function disable() {
    setBusy(true); setMessage(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        const res = await call("DELETE", "/api/me/push", { endpoint: sub.endpoint });
        if (!res.success) { setMessage({ tone: "critical", text: res.message ?? "Could not remove the subscription." }); return; }
        await sub.unsubscribe();
      }
      setMessage({ tone: "good", text: "Notifications disabled on this device." });
      await refresh();
    } catch (e) { setMessage({ tone: "critical", text: e instanceof Error ? e.message : "Could not disable notifications." }); }
    finally { setBusy(false); }
  }

  async function sendTest() {
    setBusy(true); setMessage(null);
    const res = await call<{ sent: number; expired: number; failed: number }>("POST", "/api/me/push/test");
    setBusy(false);
    if (res.success) setMessage({ tone: res.data && res.data.sent > 0 ? "good" : "critical", text: res.data && res.data.sent > 0 ? `Test sent to ${res.data.sent} device${res.data.sent === 1 ? "" : "s"}.` : "No device accepted the test (expired subscriptions were removed). Enable notifications again." });
    else setMessage({ tone: "critical", text: res.message ?? "Test failed." });
    await refresh().catch(() => undefined);
  }

  return (
    <section className="card">
      <CardHeader><h2>Notifications on this device</h2></CardHeader>
      <CardContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13, color: "var(--text-faint)" }}>Get a push notification when an incident opens or resolves, with a one-tap Acknowledge. Works on phones once Sutra is installed (see docs/MOBILE.md).</p>
        {state && !state.configured && <p role="status" style={{ margin: 0, fontSize: 12, color: "var(--critical-text)" }}>Push is not configured on this server. An administrator must set MONITOR_VAPID_PUBLIC_KEY and MONITOR_VAPID_PRIVATE_KEY.</p>}
        {support && !support.supported && <p role="status" style={{ margin: 0, fontSize: 12, color: "var(--critical-text)" }}>{support.reason}</p>}
        {support?.supported && permission === "denied" && <p role="status" style={{ margin: 0, fontSize: 12, color: "var(--critical-text)" }}>Notifications are blocked for this site in your browser settings.</p>}
        {message && <p role="status" style={{ margin: 0, fontSize: 12, color: message.tone === "good" ? "var(--good-text)" : "var(--critical-text)" }}>{message.text}</p>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {!subscribed
            ? <Button variant="primary" type="button" disabled={busy || !support?.supported || !state?.configured} onClick={() => void enable()}>Enable notifications on this device</Button>
            : <Button variant="secondary" type="button" disabled={busy} onClick={() => void disable()}>Disable on this device</Button>}
          <Button variant="secondary" type="button" disabled={busy || !state || state.devices.length === 0} onClick={() => void sendTest()}>Send test notification</Button>
        </div>
        {state && state.devices.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
            {state.devices.map((d) => (
              <li key={d.id}>{d.device ?? "Unknown device"}{d.endpointHash === thisHash ? " (this device)" : ""}, added {new Date(d.createdAt).toLocaleDateString()}{d.lastError ? `, last error: ${d.lastError}` : ""}</li>
            ))}
          </ul>
        )}
      </CardContent>
    </section>
  );
}
