import type { ReactNode } from "react";

export function PageHeader({ title, lead }: { title: string; lead?: string }) {
  return (
    <header className="border-b border-line bg-white">
      <div className="mx-auto max-w-4xl px-6 py-12">
        <h1 className="text-3xl font-bold tracking-tight text-ink sm:text-4xl">{title}</h1>
        {lead && <p className="mt-3 max-w-2xl text-base text-ink-600">{lead}</p>}
      </div>
    </header>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      <h2 className="text-xl font-semibold text-ink">{title}</h2>
      <div className="mt-3 space-y-3 text-sm leading-6 text-ink-600 [&_a]:text-accent-600 [&_a]:underline [&_a]:underline-offset-4 [&_code]:rounded [&_code]:bg-canvas [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs [&_li]:ml-5 [&_li]:list-disc [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-line [&_pre]:bg-canvas [&_pre]:p-3 [&_pre]:text-xs">
        {children}
      </div>
    </section>
  );
}

export function Prose({ children }: { children: ReactNode }) {
  return <div className="mx-auto max-w-4xl px-6 py-10">{children}</div>;
}

/** Marks a detail the operator/legal owner must confirm before the page is relied on. */
export function Confirm({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <strong>To be confirmed:</strong> {children}
    </p>
  );
}

export function Pill({ kind }: { kind: "implemented" | "planned" }) {
  return kind === "implemented"
    ? <span className="rounded-full bg-accent-50 px-2 py-0.5 text-[11px] font-semibold text-accent-700">Implemented</span>
    : <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-ink-600">Planned</span>;
}
