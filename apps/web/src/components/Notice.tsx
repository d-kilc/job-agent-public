import type { ReactNode } from "react";

/** A centred message for states with nothing else to show (loading, errors, sign-in). */
export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section className="mx-auto max-w-prose px-6 py-16 text-center" role="status">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children !== undefined && <div className="mt-2 text-ink-muted">{children}</div>}
    </section>
  );
}
