import { cn } from "@lumiere/ui/lib/utils"

export function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("min-w-0 max-w-full rounded-(--control-radius) bg-muted motion-safe:animate-pulse", className)}
      {...props}
    />
  )
}

type PageSkeletonProps = React.ComponentProps<"div"> & {
  kind: "workspace" | "record"
  "aria-label": string
}

export function PageSkeleton({ kind, className, ...props }: PageSkeletonProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn("@container/loading w-full min-w-0 space-y-(--section-gap)", className)}
      {...props}
    >
      {kind === "record" && <Skeleton className="h-3 w-1/3" />}
      <div className="flex items-center justify-between gap-(--section-gap)">
        <Skeleton className="h-6 w-full max-w-64" />
        <Skeleton className="h-(--control-height) w-20 shrink-0" />
      </div>
      <div className="grid max-w-sm grid-cols-3 gap-(--control-gap)">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-(--control-height)" />
        ))}
      </div>
      {kind === "record" ? (
        <div className="grid gap-x-(--group-gap) gap-y-(--form-row-gap) @min-[26rem]/loading:grid-cols-2">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="space-y-1">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-5 w-3/4" />
            </div>
          ))}
        </div>
      ) : (
        <TableSkeleton />
      )}
    </div>
  )
}

export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="divide-y divide-border/60">
      <Skeleton className="h-(--table-head-height)" />
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center justify-between py-(--table-cell-y)">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-4 w-1/4" />
        </div>
      ))}
    </div>
  )
}
