/* Sutra service worker. Deliberately minimal:
 *  - caches ONLY the static offline page (never API responses, never authenticated pages);
 *  - navigations go to the network; if the network is down the offline page is shown;
 *  - receives Web Push and handles the notification click / Acknowledge action. */
const CACHE = "sutra-offline-v1";
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(new Request(OFFLINE_URL, { cache: "reload" }))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Only top-level page loads. Everything else (API, assets, RSC payloads) is untouched: no respondWith, no cache.
  if (request.mode !== "navigate" || request.method !== "GET") return;
  event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL).then((r) => r || Response.error())));
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: "Sutra", body: event.data ? event.data.text() : "" }; }
  const title = data.title || "Sutra";
  const options = {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/favicon-32x32.png",
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    requireInteraction: data.ack === true,
    data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/", incidentId: data.incidentId || null },
    actions: data.ack && data.incidentId ? [{ action: "ack", title: "Acknowledge" }, { action: "open", title: "Open" }] : [],
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

async function acknowledge(incidentId) {
  const response = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}`, {
    method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "acknowledge" }),
  });
  return response.ok;
}

self.addEventListener("notificationclick", (event) => {
  const { url, incidentId } = event.notification.data || { url: "/" };
  event.notification.close();
  event.waitUntil((async () => {
    if (event.action === "ack" && incidentId) {
      let done = false;
      try { done = await acknowledge(incidentId); } catch { done = false; }
      if (done) {
        await self.registration.showNotification("Incident acknowledged", { body: "You acknowledged this incident.", icon: "/icon-192.png", tag: `ack-${incidentId}`, data: { url, incidentId: null } });
        return;
      }
      // Not signed in, read-only role or offline: fall through and open the incident page so the user can act (or sign in).
    }
    const target = new URL(url, self.location.origin).href;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.startsWith(self.location.origin) && "focus" in client) { await client.focus(); if ("navigate" in client) await client.navigate(target); return; }
    }
    await self.clients.openWindow(target);
  })());
});
