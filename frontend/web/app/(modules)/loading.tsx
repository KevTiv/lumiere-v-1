import { PageSkeleton } from "@lumiere/ui/components/skeleton"

export default function ModulesLoading() {
  return (
    <PageSkeleton
      kind="workspace"
      aria-label="Loading workspace"
      className="mx-auto max-w-[1440px] p-(--panel-padding)"
    />
  )
}
