import type { ReactNode } from "react";

export function PageHeader({ title, lead }: { title: string; lead?: string }) {
  return (
    <header className="border-b border-[var(--border)] bg-[var(--surface-1)]">
      <div className="mx-auto max-w-4xl px-6 py-12">
        <h1 className="text-3xl font-bold tracking-tight text-[var(--text-primary)] sm:text-4xl">{title}</h1>
        {lead && <p className="mt-3 max-w-2xl text-base text-[var(--text-secondary)]">{lead}</p>}
      </div>
    </header>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      <h2 className="text-xl font-semibold text-[var(--text-primary)]">{title}</h2>
      <div className="mt-3 space-y-3 text-sm leading-6 text-[var(--text-secondary)] [&_a]:text-[var(--accent)] [&_a]:underline [&_a]:underline-offset-4 [&_code]:rounded [&_code]:bg-[var(--surface-2)] [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs [&_li]:ml-5 [&_li]:list-disc [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-[var(--border)] [&_pre]:bg-[var(--surface-2)] [&_pre]:p-3 [&_pre]:text-xs">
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
    <p role="note" className="rounded-lg border border-[var(--warning-border)] bg-[var(--warning-wash)] px-3 py-2 text-xs text-[var(--text-primary)]">
      <strong>To be confirmed:</strong> {children}
    </p>
  );
}

export function Pill({ kind }: { kind: "implemented" | "planned" }) {
  return kind === "implemented"
    ? <span className="rounded-full bg-[var(--accent-wash)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">Implemented</span>
    : <span className="rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">Planned</span>;
}
