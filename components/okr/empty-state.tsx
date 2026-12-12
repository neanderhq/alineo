import type { LucideIcon } from "lucide-react";

/** Centred empty state: one icon, a title, one line of explanation and optional actions. */
export function EmptyState({ icon: Icon, title, description, children }: { icon: LucideIcon; title: string; description: string; children?: React.ReactNode }) {
  return (
    <div className="grid justify-items-center gap-1 rounded-xl border bg-card px-6 py-12 text-center">
      <span className="mb-2 grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground" aria-hidden="true"><Icon className="size-5" /></span>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="max-w-sm text-sm text-muted-foreground">{description}</p>
      {children && <div className="mt-3 flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}
