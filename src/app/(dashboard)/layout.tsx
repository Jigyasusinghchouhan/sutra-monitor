import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentAdmin } from "@/lib/auth";
import { CriticalAlertSignal } from "@/components/features/f09-alert-signal";
import { KeyboardShortcuts } from "@/components/features/f11-shortcuts";
import Sidebar from "@/components/Sidebar";
import { Topbar } from "@/components/Topbar";
import { CommandPalette } from "@/components/CommandPalette";
import { AttentionBar } from "@/components/features/f01-attention/AttentionBar";
import { OfflineBanner } from "@/components/features/f13-states/OfflineBanner";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const admin = await getCurrentAdmin();
  if (!admin) redirect("/login");
  if (admin.mustChangePassword) redirect("/change-password");
  if ((admin as { mfaEnrollmentRequired?: boolean }).mfaEnrollmentRequired) redirect("/mfa-setup");
  // A wall-display account only ever sees the TV page.
  if (admin.role === "tv") redirect("/tv");

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">Skip to content</a>
      <KeyboardShortcuts />
      <OfflineBanner />
      <Sidebar />
      <div className="app-main-wrap" style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, width: "100%", maxWidth: "100%" }}>
        <Topbar />
        <AttentionBar />
        <main id="main-content" tabIndex={-1} className="fade-in" style={{ flex: 1, minWidth: 0, width: "100%", outline: "none" }}>{children}</main>
      </div>
      <CommandPalette />
      <CriticalAlertSignal mode="dashboard" />
    </div>
  );
}
