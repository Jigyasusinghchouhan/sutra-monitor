import Link from "next/link";
import type { Metadata } from "next";
import { SITE_HEADLINE, SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: "Page not found", robots: { index: false, follow: false } };

const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-600";

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-1 items-center justify-center bg-white px-6 py-16">
      <div className="max-w-md text-center">
        {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark */}
        <img src="/favicon.svg" alt="" width={56} height={56} className="mx-auto mb-6 h-14 w-14" />
        <p className="text-sm font-semibold text-accent-600">404</p>
        <h1 className="mt-2 text-3xl font-bold text-ink">Page not found</h1>
        <p className="mt-3 text-sm text-ink-600">
          The page you are looking for does not exist or has moved. {SITE_NAME}: {SITE_HEADLINE}
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/" className={`rounded-lg bg-accent-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-700 ${focus}`}>Go to home</Link>
          <Link href="/about" className={`rounded-lg border border-line bg-white px-5 py-2.5 text-sm font-semibold text-ink hover:bg-brand-50 ${focus}`}>About {SITE_NAME}</Link>
        </div>
      </div>
    </main>
  );
}
