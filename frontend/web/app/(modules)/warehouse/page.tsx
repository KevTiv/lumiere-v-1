import Link from "next/link"
import { ArrowUpRight } from "lucide-react"
import { PageChangesetInsights } from "../../../components/changeset-insights"
import { getStdbSession } from "@/lib/api-session"
import { serverPrefetchQueryLists } from "@/lib/server-query"
import { InventoryClient } from "../inventory/inventory-client"

export default async function WarehousePage() {
  const session = await getStdbSession()
  if (!session?.organizationId) return <InventoryClient workspace="warehouse" />

  const [products, uoms] = await serverPrefetchQueryLists(session, ["products", "uoms"] as const)
  return (
    <div className="min-w-0 space-y-3">
      <PageChangesetInsights organizationId={session.organizationId} surface="warehouse" />
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) border border-border bg-muted/25 px-3.5 py-2 text-xs text-muted-foreground"
        data-testid="warehouse-full-inventory-link-bar"
      >
        <span>
          Need routing, barcodes, quality alerts, or the 3D warehouse view?
        </span>
        <Link
          href="/inventory"
          data-testid="warehouse-open-full-inventory"
          className="inline-flex h-7 items-center gap-1 rounded-(--control-radius) border border-ctl-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Full inventory
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>
      <InventoryClient
        workspace="warehouse"
        organizationId={session.organizationId}
        initialProducts={products}
        initialUoms={uoms}
      />
    </div>
  )
}
