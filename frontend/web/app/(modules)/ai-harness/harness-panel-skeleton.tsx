import { Skeleton } from "@lumiere/ui/components/skeleton"

export function HarnessPanelSkeleton() {
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  )
}
