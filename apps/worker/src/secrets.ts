import { createDecipheriv } from "node:crypto";

export function decryptSecret(value: string | null) {
  if (!value) return null;
  const keyHex = process.env.MONITOR_ENCRYPTION_KEY;
  if (!keyHex || keyHex.length !== 64) throw new Error("MONITOR_ENCRYPTION_KEY must be a 64-character hex key");
  const [ivHex, tagHex, encryptedHex] = value.split(":");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedHex, "hex")), decipher.final()]).toString("utf8");
}
