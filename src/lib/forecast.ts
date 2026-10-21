/** Least-squares forecast of when a 0–100 % series reaches 100 %. `values` are evenly spaced; `stepHours` is their spacing. */
export function hoursUntilFull(values: number[], stepHours: number): number | null {
  const n = values.length;
  if (n < 4 || stepHours <= 0) return null;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  values.forEach((y, x) => { num += (x - meanX) * (y - meanY); den += (x - meanX) ** 2; });
  const slope = num / den; // percent per step
  const last = values[n - 1];
  if (!(slope > 0.01) || last >= 100) return last >= 100 ? 0 : null;
  return ((100 - last) / slope) * stepHours;
}

export function forecastLabel(hours: number | null): string | null {
  if (hours === null) return null;
  if (hours <= 0) return "full now";
  if (hours < 48) return `full in ~${Math.max(1, Math.round(hours))}h`;
  const days = hours / 24;
  return days > 365 ? null : `full in ~${Math.round(days)}d`;
}
