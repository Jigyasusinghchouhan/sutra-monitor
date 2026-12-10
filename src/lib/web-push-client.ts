// Browser-side helpers for Web Push. Pure (no DOM access) so they can be unit-tested and imported by client components.

/** VAPID public key (base64url) -> the Uint8Array pushManager.subscribe expects. */
export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export type PushSupport = { supported: boolean; needsInstall: boolean; reason: string | null };

/** iOS only delivers web push to a PWA added to the Home Screen (iOS/iPadOS 16.4+); other browsers need the three APIs. */
export function pushSupport(env: { hasServiceWorker: boolean; hasPushManager: boolean; hasNotification: boolean; userAgent: string; standalone: boolean; secure: boolean }): PushSupport {
  const ios = /iPhone|iPad|iPod/.test(env.userAgent);
  if (!env.secure) return { supported: false, needsInstall: false, reason: "Push notifications need a secure connection (https)." };
  if (ios && !env.standalone) return { supported: false, needsInstall: true, reason: "On iPhone and iPad, add Sutra to your Home Screen first (Share, then Add to Home Screen), open it from there, then enable notifications. Requires iOS 16.4 or later." };
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) return { supported: false, needsInstall: false, reason: "This browser does not support push notifications." };
  return { supported: true, needsInstall: false, reason: null };
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
