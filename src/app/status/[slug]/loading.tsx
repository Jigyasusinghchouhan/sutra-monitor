export default function Loading() {
  return (
    <main className="mx-auto max-w-3xl px-5 pt-10" aria-busy="true" aria-label="Loading status">
      <div className="h-7 w-56 animate-pulse rounded bg-[var(--surface-3)]" />
      <div className="mt-6 h-20 animate-pulse rounded-[var(--radius-lg)] bg-[var(--surface-3)]" />
      <div className="mt-8 h-48 animate-pulse rounded-[var(--radius-lg)] bg-[var(--surface-2)]" />
    </main>
  );
}
