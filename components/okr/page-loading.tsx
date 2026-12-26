import { PageSkeleton } from "@/components/motion/motion";
import { Skeleton } from "@/components/ui/skeleton";

function Rows({ count }: { count: number }) {
  return (
    <div className="divide-y rounded-xl border bg-card">
      {Array.from({ length: count }, (_, row) => (
        <div key={row} className="flex h-14 items-center gap-4 px-4">
          <Skeleton className="size-8 shrink-0 rounded-full" />
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="ml-auto h-4 w-1/5" />
        </div>
      ))}
    </div>
  );
}

function Cards({ count }: { count: number }) {
  return (
    <div className="space-y-6">
      {Array.from({ length: count }, (_, card) => (
        <div key={card} className="space-y-6 rounded-xl border bg-card p-6">
          <Skeleton className="h-4 w-32" />
          <div className="space-y-4">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function RowsLoading({ label, count = 6 }: { label: string; count?: number }) {
  return <PageSkeleton label={label}><Rows count={count} /></PageSkeleton>;
}

export function CardsLoading({ label, count = 3 }: { label: string; count?: number }) {
  return <PageSkeleton label={label}><Cards count={count} /></PageSkeleton>;
}

const cardPages = ["/dashboard", "/dashboard/check-in-queue", "/dashboard/insights", "/dashboard/reports"];

/** The incoming page's shape: its heading, a row of controls, then cards or a table. */
export function PageLoading({ path }: { path: string }) {
  return (
    <PageSkeleton label="Loading page">
      <div className="space-y-6">
        <div className="space-y-2">
          <Skeleton className="h-7 w-36" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-9 w-full sm:w-72" />
        {cardPages.includes(path) ? <Cards count={3} /> : <Rows count={8} />}
      </div>
    </PageSkeleton>
  );
}
