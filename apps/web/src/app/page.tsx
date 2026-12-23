export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6 py-16">
      <p className="text-sm font-semibold uppercase tracking-[0.2em] text-emerald-700">
        Phase 1 foundation
      </p>
      <h1 className="text-4xl font-bold tracking-tight text-slate-950">Twiggy Genie</h1>
      <p className="text-lg leading-8 text-slate-700">
        The workspace, shared packages, database baseline, and service foundations are in place.
        Commerce and agent features are intentionally not implemented yet.
      </p>
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Foundation services</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-slate-700">
          <li>Web app — Next.js App Router</li>
          <li>Commerce API — Fastify</li>
          <li>MCP server — Node.js and official MCP SDK scaffold</li>
          <li>Database — PostgreSQL with Prisma migrations</li>
        </ul>
      </div>
    </main>
  );
}
