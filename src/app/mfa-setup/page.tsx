"use client";

import { useRouter } from "next/navigation";
import { MfaCard } from "@/components/security/MfaCard";
import { Button } from "@/components/ui/button";

/** Reached when MFA enforcement is on and this admin has not enrolled yet; everything else is blocked until they do. */
export default function MfaSetupPage() {
  const router = useRouter();
  return (
    <div style={{ maxWidth: 520, margin: "48px auto", padding: "0 16px", display: "flex", flexDirection: "column", gap: 16 }}>
      <h1>Set up two-factor authentication</h1>
      <MfaCard />
      <div style={{ display: "flex", gap: 8 }}>
        <Button variant="primary" onClick={() => { router.push("/"); router.refresh(); }}>Continue to dashboard</Button>
        <Button variant="secondary" onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.push("/login"); }}>Sign out</Button>
      </div>
    </div>
  );
}
