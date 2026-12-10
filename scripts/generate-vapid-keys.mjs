// Generates a VAPID key pair for Web Push: node scripts/generate-vapid-keys.mjs
// Put the two values in the environment of BOTH the web app and the worker (e.g. .env.local), then restart them.
// Keep the private key secret; changing the public key later invalidates every existing device subscription.
import { generateKeyPairSync } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = privateKey.export({ format: "jwk" });
const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url");
void publicKey;
console.log(`MONITOR_VAPID_PUBLIC_KEY=${pub}`);
console.log(`MONITOR_VAPID_PRIVATE_KEY=${jwk.d}`);
console.log("# Optional: MONITOR_VAPID_SUBJECT=mailto:you@example.com (defaults to NEXT_PUBLIC_APP_URL when https)");
