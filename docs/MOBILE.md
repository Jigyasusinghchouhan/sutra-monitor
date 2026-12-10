# Mobile app experience (PWA and push notifications)

Sutra is an installable Progressive Web App. Installed, it opens full screen from your home screen and can push incident alerts to your phone.

## Install

- **Android (Chrome, Edge, Samsung Internet):** open Sutra over https, use the browser menu, Install app (or Add to Home screen).
- **iPhone / iPad:** Safari only. Requires **iOS / iPadOS 16.4 or later**. Tap Share, then **Add to Home Screen**, and open Sutra from that icon. Web push does not work in a normal Safari tab on iOS; it works only from the installed Home Screen app.
- **Desktop (Chrome, Edge):** the install icon in the address bar.

The install needs a secure origin (https, or `localhost` for development). The manifest is served at `/manifest.webmanifest` (`src/app/manifest.ts`).

## What the service worker does (and does not)

`public/sw.js` is deliberately minimal. It caches one file, `/offline.html`, and shows it when a page load fails because you are offline. It never caches API responses or any authenticated page, so no monitoring data is stored on the device by the app. It also receives push messages and handles taps on them.

## Web push

1. Generate VAPID keys once: `node scripts/generate-vapid-keys.mjs`.
2. Set `MONITOR_VAPID_PUBLIC_KEY` and `MONITOR_VAPID_PRIVATE_KEY` (and optionally `MONITOR_VAPID_SUBJECT`, a `mailto:` or https URL; it defaults to `NEXT_PUBLIC_APP_URL`) in the environment of **both** the web app and the worker, then restart them. Changing the public key later invalidates all subscriptions.
3. Apply migration `180_web_push.sql`.
4. Each user opens **Profile, Notifications on this device** and presses *Enable notifications on this device*, accepts the browser permission prompt, and can press *Send test notification*. *Disable on this device* removes it.

The first subscription creates a **Web Push (mobile / browser)** channel under Configuration, Alert routing. It behaves like any other channel: disable it, make it policy-only, or use it in an escalation policy. It sends to every subscribed device when an incident opens (and for escalations and reminders) and when it resolves. Tapping a notification opens the incident page. On an open incident the **Acknowledge** button acknowledges it directly; if your session has expired, or your role cannot manage incidents, the incident page opens instead.

## Security notes

- Each device's push endpoint and keys are stored encrypted with `MONITOR_ENCRYPTION_KEY`; only a SHA-256 of the endpoint is kept in clear.
- Pushes are sent from the worker through the same SSRF-guarded HTTP client as other outbound calls.
- A push service answering 404 or 410 means the subscription is gone; the row is deleted automatically. Other failures are recorded on the device and make the delivery fail (and retry) only if no device could be reached.
- Payloads are end-to-end encrypted to the device (RFC 8291, aes128gcm) and authenticated to the push service with VAPID (RFC 8292). The implementation uses `node:crypto` only (no `web-push` dependency).
- Up to 10 devices per user. Audit log entries: `push_subscription.create`, `.delete`, `.test`.

## Limitations

- Icons are the standard (non-maskable) set, so Android may show the icon inside a white circle.
- Notification delivery is best effort and depends on the platform's push service; keep a second channel (email, Slack, PagerDuty) for critical alerts.
