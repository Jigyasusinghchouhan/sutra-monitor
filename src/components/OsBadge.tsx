"use client";

import { Badge } from "@/components/ui/badge";
import { OS_FAMILY_EMOJI, OS_FAMILY_SHORT, isOsFamily } from "@/lib/os-family";

/** Small badge for a server's OS family. Renders nothing when the OS was never set (servers created before it existed). */
export function OsBadge({ value }: { value: string | null | undefined }) {
  if (!isOsFamily(value)) return null;
  return (
    <Badge variant="tag" className={`tag-os-${value}`} title={`Operating system: ${OS_FAMILY_SHORT[value]}`}>
      <span aria-hidden="true">{OS_FAMILY_EMOJI[value]}</span> {OS_FAMILY_SHORT[value]}
    </Badge>
  );
}
