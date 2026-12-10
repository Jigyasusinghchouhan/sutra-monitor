export default function StatusPageNotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--bg)] px-6 text-center">
      <div>
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">Status page not found</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">It may be unpublished or the address may be mistyped.</p>
      </div>
    </main>
  );
}
