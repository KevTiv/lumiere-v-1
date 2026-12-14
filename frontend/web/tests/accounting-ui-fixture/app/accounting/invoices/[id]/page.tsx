import OrderFlowFixture from "../../../order-flow/page"
import AccountingFixture from "../../../page"
import { returnJourneyRows } from "../../../../return-navigation-fixtures"
import ReturnRecordFixture from "./record"

export default async function InvoiceFixtureRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (id === "31") return <OrderFlowFixture />
  return returnJourneyRows.some((row) => String(row.id) === id) ? <ReturnRecordFixture recordId={id} /> : <AccountingFixture />
}
