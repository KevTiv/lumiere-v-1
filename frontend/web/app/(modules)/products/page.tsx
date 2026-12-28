import type { Metadata } from "next"
import { redirect } from "next/navigation"

export const metadata: Metadata = {
  title: "Products",
}

type SearchParams = Record<string, string | string[] | undefined>

/** Legacy Products route redirects into the unified Inventory workspace. */
export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const resolved = await searchParams
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(resolved)) {
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, item)
    } else if (value !== undefined) {
      params.set(key, value)
    }
  }
  if (!params.get("tab")) params.set("tab", "products")
  redirect(`/inventory?${params.toString()}`)
}
