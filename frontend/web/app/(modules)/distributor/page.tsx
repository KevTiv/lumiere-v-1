import type { Metadata } from "next"
import { DistributorClient } from "./distributor-client"

export const metadata: Metadata = {
  title: "Distributor",
}

export default function DistributorPage() {
  return <DistributorClient />
}
