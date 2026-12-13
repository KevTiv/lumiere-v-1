import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { readStateRegistry } from "./generate-state-registry.mjs"

const source = new URL("../packages/i18n/src/", import.meta.url)
const output = new URL("generated-state-labels.json", source)
const version = 1

// Only reviewed state fields are input vocabulary. Do not index arbitrary UI strings.
export const namespaces = {
  saleOrderState: { namespace: "sales.salesOrders" },
  fiscalYearState: { namespace: "accounting.entities.fiscalYears" },
  purchaseOrderState: { namespace: "purchasing.purchaseOrders" },
  purchaseInvoiceStatus: { namespace: "purchasing.purchaseOrders", property: "invoiceStatus" },
  purchaseOrderLineState: { namespace: "purchasing.orderLines" },
  purchaseRequisitionState: { namespace: "purchasing.purchaseAgreements" },
  expenseState: { namespace: "expenses.expenses" },
  expenseSheetState: { namespace: "expenses.expenseReports" },
}

function term(key, packs) {
  const translations = {}
  for (const [locale, pack] of Object.entries(packs)) {
    const text = key.split(".").reduce((object, part) => object?.[part], pack)
    if (text === undefined && locale !== "en") continue
    if (typeof text !== "string" || !text.trim() || /{{|}}|<[^>]+>/.test(text)) {
      throw new Error(`Invalid state label ${locale}.${key}`)
    }
    translations[locale] = text
  }
  return { key, translations }
}

export function collectLabels(namespace, { field, aliases, ids }, packs, property = "state") {
  const labelKey = property === "state" ? "states" : property
  const choiceKey = `${property}Choices`
  const entity = namespace.split(".").reduce((object, part) => object?.[part], packs.en)
  const labels = {}
  // Keep the presentation order in the English source, independent of enum order.
  for (const name of Object.keys(entity[labelKey])) {
    const id = aliases[name] ?? name
    if (!ids.includes(id) || Object.hasOwn(labels, id)) {
      throw new Error(`Unrecognized or duplicate state label ${namespace}.${name}`)
    }
    labels[id] = term(`${namespace}.${labelKey}.${name}`, packs)
    if (Object.hasOwn(entity[choiceKey] ?? {}, name)) {
      labels[id].choice = term(`${namespace}.${choiceKey}.${name}`, packs)
    }
  }
  for (const id of ids) {
    if (!Object.hasOwn(labels, id)) throw new Error(`Missing state label ${field}.${id}`)
  }
  const revision = createHash("sha256").update(JSON.stringify({ version, field, labels })).digest("hex")
  return { field, revision, labels }
}

export function generateStateLabels({ check = false } = {}) {
  const { domains } = readStateRegistry()
  // Read actual translations before i18next fills gaps with English.
  const packs = {}
  for (const file of ["en", "fr", "rw", "rw-x-en", "sw", "pt-BR-templates"]) {
    packs[file.replace("-templates", "")] = JSON.parse(
      readFileSync(new URL(`locales/${file}.json`, source), "utf8"),
    )
  }
  const keys = new Set()
  const index = { version, domains: {} }
  for (const [name, { namespace, property }] of Object.entries(namespaces)) {
    index.domains[name] = collectLabels(namespace, domains[name], packs, property)
    for (const label of Object.values(index.domains[name].labels)) {
      keys.add(label.key)
      if (label.choice) keys.add(label.choice.key)
    }
  }
  const contents = JSON.stringify(index, null, 2) + "\n"
  if (!existsSync(output) || contents !== readFileSync(output, "utf8")) {
    if (check) throw new Error("State label drift. Run node scripts/generate-state-labels.mjs in frontend/")
    writeFileSync(output, contents)
  }
  return keys
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generateStateLabels({ check: process.argv.includes("--check") })
}
