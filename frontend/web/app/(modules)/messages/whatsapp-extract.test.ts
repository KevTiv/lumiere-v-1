import { test } from "node:test"
import assert from "node:assert/strict"
import { extractWhatsApp } from "./whatsapp-extract"
import type { Mapping } from "./whatsapp-history-types"

function extract(text: string, order: "DMY" | "MDY" = "DMY", timestamp = "4/5/26, 10:43:32 PM", mappings: Mapping[] = []) {
  return extractWhatsApp({ text, timestamp, occurrence: 1, sender: "Ann" }, order, mappings)
}

test("closing reports retain explicit amounts, store and local business date", () => {
  for (const [text, amount, currency] of [
    ["Closing cash RWF 485,000", "485000", "RWF"],
    ["Cash register 2: 100 000 FRW", "100000", "RWF"],
    ["Caisse : 100\u202f000 Frw", "100000", "RWF"],
    ["Solde de caisse : 1.235,60 €", "1235.6", "EUR"],
    ["Fedha taslimu Ksh 3,500.00", "3500", "KES"],
    ["Till count: 0000", "0", ""],
    ["Cash on hand $34.56", "34.56", ""],
  ] as const) {
    const report = extract("Store: Downtown\n" + text)
    assert.equal(report.module, "pos", text)
    assert.equal(report.amount, amount, text)
    assert.equal(report.currency, currency)
    assert.equal(report.store, "Downtown")
    assert.equal(report.date, "2026-05-04")
    assert.equal(report.time, "")
  }
})

test("quantity keeps the reported unit, ignores dates, and does not invent a product match", () => {
  for (const [text, module, quantity, item] of [
    ["Received 12 bags of rice", "inventory", "12", "bags of rice"],
    ["Stock rice: 20 bags", "inventory", "20", "rice"],
    ["Stoo: 12 kg mchele zimebaki", "inventory", "12", "kg mchele"],
    ["Order 12 bags of flour from Alan", "purchasing", "12", "bags of flour"],
    ["Commande 5,50 kg de café demain", "purchasing", "5.5", "kg de café"],
    ["Agiza 10 kg sukari kesho", "purchasing", "10", "kg sukari"],
    ["Stock 12 apples, 9 bananas", "inventory", "", ""],
    ["Stock: 10,20,30", "inventory", "", ""],
    ["Purchase order #932", "purchasing", "", ""],
  ] as const) {
    const result = extract(text)
    assert.equal(result.module, module, text)
    assert.equal(result.quantity, quantity, text)
    assert.equal(result.item, item, text)
    assert.equal(result.amount, "")
  }
})

test("payments and expenses have independent signals and explicit references", () => {
  const payment = extract("Payment received EUR 1.234,56 ref: INV-0002")
  assert.equal(payment.module, "payment")
  assert.equal(payment.reference, "INV-0002")
  assert.equal(payment.amount, "1234.56")
  assert.equal(extract("Nimelipa Ksh 300").module, "payment")
  assert.equal(extract("Paiement reçu de 5000 RWF").module, "payment")
  assert.equal(extract("Cash received 2,000 RWF").module, "payment")
  assert.equal(extract("Spent US$45.98 on fuel").module, "expense")
  assert.equal(extract("Dépense: 2000 RWF pour le taxi").module, "expense")
  assert.equal(extract("Nimetumia TZS 10 000").module, "expense")
})

test("scheduled activities and attendance only use explicit wall times", () => {
  const meeting = extract("Réunion demain à 14h30")
  assert.equal(meeting.module, "calendar")
  assert.equal(meeting.date, "2026-05-05")
  assert.equal(meeting.time, "14:30")
  assert.equal(extract("Mkutano kesho saa 10:00").time, "10:00")
  assert.equal(extract("Appointment 12 am").time, "00:00")
  assert.equal(extract("Meet today at 9:15 pm").time, "21:15")
  assert.equal(extract("Meet 25:30").time, "")
  assert.equal(extract("Meeting at 09:00 or 11:00").time, "")
  assert.equal(extract("Call supervisor").module, "task")
  assert.equal(extract("Call supervisor").date, "")
  assert.equal(extract("Kumbusha Juma kesho").module, "task")
  assert.equal(extract("Nimefika kazini 08:15").module, "attendance")
  assert.equal(extract("Clocked in").time, "")
  assert.equal(extract("Pointage hier à 8h").date, "2026-05-03")
})

test("date order is explicit and invalid or conflicting dates stay unresolved", () => {
  assert.equal(extract("Paid 32 USD", "MDY").date, "2026-04-05")
  assert.equal(extract("Meet 03/04/2026", "MDY").date, "2026-03-04")
  assert.equal(extract("Meet 03/04/2026", "DMY").date, "2026-04-03")
  assert.equal(extract("Meet tomorrow", "DMY", "2024-02-28 23:59").date, "2024-02-29")
  assert.equal(extract("Meet tomorrow", "MDY", "12/31/25, 11:59 pm").date, "2026-01-01")
  assert.equal(extract("Expense 23 USD on 31/02/26").date, "")
  assert.equal(extract("Spent 23 USD on 04/05").date, "")
  assert.equal(extract("Meeting 01-02-26 or 02-02-26").date, "")
  assert.equal(extract("Paid USD 200", "MDY", "31/03/26, 12:00").date, "")
})

test("ambiguous, negated, malformed and unbounded values never become positive amounts", () => {
  for (const value of ["RWF 1,20,000", "485k", "-120 EUR", "-RWF 25", "20 USD + 30 EUR",
    "RWF 1.500.00", "12,34,567 RWF", "RWF 10M", "1000000000000000 RWF", "10%", "50 USD and 5 USD"]) {
    assert.equal(extract("Cash drawer " + value).amount, "", value)
  }
  for (const value of ["Payment failed USD 123", "Paid 50 USD?", "Not paid", "Just checking", "hello 0700123456", "Meet cancelled"]) {
    assert.equal(extract(value).module, "other")
    assert.equal(extract(value).amount, "")
  }
  assert.equal(extract("x".repeat(9000)).title.length, 160)
})

test("only explicit, unique, exact sender mappings suggest IDs; no transcript or file is copied into notes", () => {
  const mapping = { sender: "Ann", contactId: "9007199254740993", store: "Market" }
  const map = (mappings: Mapping[]) => extract("Cash count 12 USD", "DMY", "", mappings)
  assert.equal(map([mapping]).contactId, mapping.contactId)
  assert.equal(map([mapping]).store, "Market")
  assert.equal(map([mapping, mapping]).contactId, "")
  assert.equal(map([{ ...mapping, sender: "ANN" }]).contactId, "")
  assert.equal(map([{ ...mapping, contactId: "18446744073709551616" }]).contactId, "")
  assert.equal(map([mapping]).notes, "")
})

test("separates counts and prices and disambiguates cash, deposits and purchase expenses", () => {
  const purchase = extract("Please order 25 bags of sugar for RWF 10,500")
  assert.equal(purchase.item, "bags of sugar")
  assert.equal(purchase.amount, "10500")
  assert.equal(purchase.quantity, "25")
  assert.equal(extract("Received 8 units of coffee worth 9000 RWF").module, "inventory")
  assert.equal(extract("Paid USD 200 for fuel").module, "expense")
  assert.equal(extract("Paid 500 EUR for invoice #4").module, "payment")
  assert.equal(extract("Cash deposit 1100 USD").module, "payment")
  const pos = extract("Store: Grand West POS 10,000")
  assert.equal(pos.module, "pos")
  assert.equal(pos.store, "Grand West")
  assert.equal(pos.amount, "10000")
})

test("links, file names and invalid dates cannot introduce a business report", () => {
  for (const value of ["<attached: payment 500 USD.pdf>", "Payment 500 USD.pdf (file attached)", "https://example.test/expense/100USD"]) {
    assert.equal(extract(value).module, "other")
  }
  assert.equal(extract("Meeting 0000-03-03").date, "")
})
