import { encryptSecret } from "@/lib/secrets";

/** Server-only. Turns the plaintext SNMP secrets a validated config carries into AES-GCM ciphertexts (`authPassword` is sealed by the
 * checks route itself, shared with HTTP basic auth). Applies to snmp_interfaces checks only. */
export function sealSnmpSecrets(checkType: string, config: Record<string, unknown>): void {
  if (checkType === "snmp") { // community is already sealed by validation; only the v3 privacy password remains
    if (typeof config.privPassword === "string" && config.privPassword) config.privPasswordCiphertext = encryptSecret(config.privPassword);
    delete config.privPassword;
    return;
  }
  if (checkType !== "snmp_interfaces") return;
  for (const key of ["community", "privPassword"] as const) {
    const value = config[key];
    if (typeof value === "string" && value) config[`${key}Ciphertext`] = encryptSecret(value);
    delete config[key];
  }
}

/** Removes every SNMP secret from a config before it is returned to a client; flags which ones are set. */
export function scrubSnmpSecrets(config: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!config || typeof config !== "object") return config;
  const { communityCiphertext, privPasswordCiphertext, community, privPassword, ...rest } = config as Record<string, unknown>;
  if (!communityCiphertext && !privPasswordCiphertext && community === undefined && privPassword === undefined) return config;
  return { ...rest, ...(communityCiphertext ? { communityConfigured: true } : {}), ...(privPasswordCiphertext ? { privConfigured: true } : {}) };
}
