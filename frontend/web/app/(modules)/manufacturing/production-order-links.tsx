"use client"

import Link from "next/link"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"

export function OrderLinks({ ids, tab }: { ids: readonly string[]; tab: "workorders" | "materials" }) {
  const page = usePagedRows(ids, undefined, 12)
  return (
    <div className="flex flex-wrap gap-2">
      {page.pageRows.map((id) => (
        <Link
          key={id}
          prefetch={false}
          href={`/manufacturing/orders/${id}?tab=${tab}`}
          className="text-primary hover:underline"
        >
          #{id}
        </Link>
      ))}
      <TablePager {...page} />
    </div>
  )
}
