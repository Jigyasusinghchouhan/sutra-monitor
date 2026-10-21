"use client";

import { useEffect, useState } from "react";
import { legacyGet } from "@/lib/api-client";

/**
 * True once /api/auth/me confirms the signed-in user is an admin. Starts (and stays on failure)
 * false, so viewers — and anyone whose role is not known yet — get the read-only UI. The server
 * still enforces permissions on every write; this only decides what to show.
 */
export function useIsAdmin(): boolean {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let alive = true;
    legacyGet<{ admin?: { role?: string } }>("/auth/me")
      .then((p) => { if (alive) setIsAdmin(p.admin?.role === "admin"); })
      .catch(() => { if (alive) setIsAdmin(false); });
    return () => { alive = false; };
  }, []);
  return isAdmin;
}
