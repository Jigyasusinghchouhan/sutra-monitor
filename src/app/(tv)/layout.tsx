import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { KIOSK_COOKIE } from "@/lib/kiosk";
import { getCurrentAdmin } from "@/lib/auth";

// F08: the TV / NOC view lives in its own route group so it gets no sidebar/topbar chrome, but it enforces
// login exactly like src/app/(dashboard)/layout.tsx (same session check, same redirects). Viewers are allowed:
// the page only reads `monitoring:read` endpoints, which the API authorizes per request anyway.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function TvLayout({ children }: { children: React.ReactNode }) {
  const admin = await getCurrentAdmin();
  // A wall opened from a kiosk link renews its own read-only session; everyone else goes to the login page.
  if (!admin) redirect((await cookies()).has(KIOSK_COOKIE) ? "/api/kiosk/renew" : "/login");
  if (admin.mustChangePassword) redirect("/change-password");

  return <>{children}</>;
}
