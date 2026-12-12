import type { QueryClient } from "@tanstack/react-query"
import { rqBigIntKey } from "../http"

const bookings = ["resource-capacity-by-employee", "capacity-forecast-by-employee"]
const timesheets = [...bookings, "resource-utilisation-by-employee"]
const changes = {
  booking: bookings,
  timesheet: timesheets,
  attendance: ["hr-capacity-forecast"],
  schedule: [...timesheets, "hr-capacity-forecast"],
}

/** Refresh only the materialised views rewritten by this mutation, within its organisation. */
export function invalidateCapacity(
  client: QueryClient,
  organizationId: bigint,
  change: keyof typeof changes,
) {
  const org = rqBigIntKey(organizationId)
  return Promise.all(changes[change].map((resource) => client.invalidateQueries({ queryKey: [resource, org] })))
}
