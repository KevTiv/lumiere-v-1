"use client"

import type { ComponentProps } from "react"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { useCompanyHandoff } from "@/lib/use-company-handoff"
import { InventoryClient } from "../inventory/inventory-client"

export function ProductsClient(
  props: Omit<ComponentProps<typeof InventoryClient>, "workspace">,
) {
  const switchingCompany = useCompanyHandoff()
  if (switchingCompany) {
    return <PageSkeleton kind="workspace" aria-label="Switching operating company…" />
  }
  return <InventoryClient {...props} workspace="products" />
}
