import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentAdmin } from "@/lib/auth";
import { LoginForm } from "@/components/LoginForm";
import { CompactFooter } from "@/components/site/SiteFooter";
import { SITE_CATEGORY, SITE_HEADLINE, SITE_NAME, SITE_TAGLINE } from "@/lib/site";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

/* eslint-disable @next/next/no-img-element -- plain <img>: no next/image optimizer (sharp) in this self-hosted image */
export default async function LoginPage() {
  const admin = await getCurrentAdmin();
  if (admin) redirect("/");

  return (
    <div className="flex min-h-screen flex-col bg-[var(--surface-1)]">
      <div className="grid flex-1 lg:grid-cols-2">
        <main className="flex flex-col px-6 py-8 sm:px-12">
          <div className="mx-auto my-auto w-full max-w-md py-6">
            <div className="mb-8 flex flex-col items-center gap-3 text-center lg:hidden">
              <img src="/favicon.svg" alt="" width={48} height={48} className="h-12 w-12" />
              <div>
                <p className="text-2xl font-semibold text-[var(--accent)]">{SITE_NAME}</p>
                <p className="text-sm text-[var(--text-secondary)]">{SITE_CATEGORY}</p>
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-6 shadow-sm sm:p-8 lg:border-0 lg:p-0 lg:shadow-none">
              <LoginForm />
            </div>
            <p className="mt-6 text-center text-xs text-[var(--text-secondary)]">
              Accounts are created by an administrator.
            </p>
          </div>
        </main>
        <aside aria-label="About Sutra" className="relative hidden items-center justify-center overflow-hidden bg-[#1C503E] p-12 text-white lg:flex">
          <div className="absolute h-[520px] w-[520px] rounded-full border border-white/10" />
          <div className="absolute h-[380px] w-[380px] rounded-full border border-white/10" />
          <div className="relative max-w-sm">
            <img src="/favicon.svg" alt="" width={72} height={72} className="h-[72px] w-[72px] rounded-2xl" />
            <p className="mt-6 text-4xl font-bold">{SITE_NAME}</p>
            <p className="mt-1 text-sm font-medium uppercase tracking-wide text-[#9FE0BE]">{SITE_CATEGORY}</p>
            <h2 className="mt-8 text-2xl font-semibold">{SITE_HEADLINE}</h2>
            <p className="mt-2 text-sm leading-relaxed text-white/80">{SITE_TAGLINE}</p>
          </div>
        </aside>
      </div>
      <CompactFooter />
    </div>
  );
}
