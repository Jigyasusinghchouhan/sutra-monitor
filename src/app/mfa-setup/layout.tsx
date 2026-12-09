import type { Metadata } from "next";

export const metadata: Metadata = { title: "Set up two-factor authentication", robots: { index: false, follow: false } };

export default function MfaSetupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
