import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { readStateRegistry } from "./generate-state-registry.mjs"
import { loadEnLocale } from "./load-en-locale.mjs"

const source = new URL("../packages/i18n/src/", import.meta.url)
const output = new URL("generated-state-labels.json", source)
const version = 1

// Only reviewed state fields are input vocabulary. Do not index arbitrary UI strings.
export const namespaces = {
  accountPeriodState: { namespace: "accounting.entities.accountPeriods" },
  accountBudgetState: { namespace: "accounting.budgets" },
  accountAssetState: { namespace: "accounting.entities.fixedAssets" },
  accountPaymentState: {
    namespace: "accounting.invoices",
    property: "paymentState",
    labelKey: "paymentStates",
    camelCase: true,
    ignoredKeys: ["unpaid", "inPayment"],
  },
  paymentTransactionStatus: { namespace: "accounting.forms.operationalPaymentTransaction", property: "status" },
  paymentDirection: {
    namespace: "accounting.forms.operationalPaymentTransaction",
    property: "direction",
    labelKey: "directions",
  },
  paymentProviderCode: {
    namespace: "accounting.forms.operationalPaymentAccount",
    property: "providerCode",
    labelKey: "providers",
  },
  accountMoveType: { namespace: "accounting.journalEntries", property: "moveType", labelKey: "types", camelCase: true },
  landedCostState: { namespace: "purchasing.landedCosts" },
  supplierIntakeState: { namespace: "purchasing.supplierIntakes" },
  manufacturingWorkorderState: { namespace: "manufacturing.workOrders" },
  humanTaskStatus: { namespace: "workBoard", property: "status" },
  humanTaskAssignment: { namespace: "workBoard", property: "assignment", labelKey: "assignments" },
  humanTaskDecision: { namespace: "workBoard", property: "decision", labelKey: "decisions" },
  messageBatchStatus: { namespace: "messages", property: "batchStatus" },
  messageBatchChannel: { namespace: "messages", property: "channel", labelKey: "channels" },
  operationalMessageStatus: { namespace: "messages", property: "deliveryStatus" },
  operationalMessageChannel: { namespace: "messages", property: "channel", labelKey: "channels" },
  contactIdentityKind: { namespace: "crm.forms.contactIdentity", property: "kind", labelKey: "kinds", camelCase: true },
  contactVerificationState: {
    namespace: "crm.forms.contactIdentity",
    property: "verificationState",
    labelKey: "states",
    camelCase: true,
  },
  crmConversationChannel: { namespace: "messages", property: "channel", labelKey: "channels" },
  helpdeskTicketState: { namespace: "helpdesk.tickets" },
  ticketPriority: { namespace: "helpdesk.tickets", property: "priority", camelCase: true },
  saleOrderState: { namespace: "sales.salesOrders" },
  fiscalYearState: { namespace: "accounting.entities.fiscalYears" },
  posOrderState: { namespace: "pos.orders" },
  accountMoveState: { namespace: "accounting.journalEntries", camelCase: true },
  purchaseOrderState: { namespace: "purchasing.purchaseOrders" },
  purchaseInvoiceStatus: { namespace: "purchasing.purchaseOrders", property: "invoiceStatus" },
  purchaseOrderLineState: { namespace: "purchasing.orderLines" },
  purchaseRequisitionState: { namespace: "purchasing.purchaseAgreements" },
  expenseState: { namespace: "expenses.expenses" },
  expenseSheetState: { namespace: "expenses.expenseReports" },
  reportState: { namespace: "reports.financialReports", camelCase: true },
  manufacturingOrderState: { namespace: "manufacturing.manufacturingOrders" },
  fleetVehicleStatus: { namespace: "fleet.workspace", property: "status", camelCase: true },
  fleetInspectionOutcome: { namespace: "fleet.lifecycle", property: "outcome", labelKey: "outcomes", camelCase: true },
  hrLeaveState: { namespace: "hr.leaveRequests", additional: { Cancelled: "hr.leaveCancellation.cancelled" } },
  hrContractState: { namespace: "hr.contracts" },
  hrPayslipState: { namespace: "hr.payslips" },
  // Changes was a legacy translation key. Only ChangesRequested is a task state.
  projectTaskState: { namespace: "projects.tasks", ignoredKeys: ["Changes"] },
  workflowInstanceState: {
    namespace: "workflows.instances",
    searchAliases: ["Complete", "Exception"],
    ignoredKeys: ["Running", "Error"],
  },
  workflowVersionStatus: { namespace: "workflows.versions", property: "status", labelKey: "states" },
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

export function collectLabels(namespace, { field, aliases = {}, ids }, packs, config = {}) {
  const { property = "state", camelCase = false, additional = {}, ignoredKeys = [], searchAliases = [] } = config
  const labelKey = config.labelKey ?? (property === "state" ? "states" : property)
  const choiceKey = `${property}Choices`
  const entity = namespace.split(".").reduce((object, part) => object?.[part], packs.en)
  const labels = {}
  function add(id, key) {
    if (!ids.includes(id) || Object.hasOwn(labels, id)) {
      throw new Error(`Unrecognized or duplicate state label ${key}`)
    }
    labels[id] = term(key, packs)
  }
  // Keep the presentation order in the English source, independent of enum order.
  for (const name of Object.keys(entity[labelKey])) {
    if (ignoredKeys.includes(name) || searchAliases.includes(name)) continue
    const id = camelCase ? name[0].toUpperCase() + name.slice(1) : aliases[name] ?? name
    add(id, `${namespace}.${labelKey}.${name}`)
    if (Object.hasOwn(entity[choiceKey] ?? {}, name)) {
      labels[id].choice = term(`${namespace}.${choiceKey}.${name}`, packs)
    }
  }
  for (const [id, key] of Object.entries(additional)) add(id, key)
  for (const id of ids) {
    if (!Object.hasOwn(labels, id)) throw new Error(`Missing state label ${field}.${id}`)
  }
  // Legacy labels are searchable only when the field registry confirms their target.
  for (const name of searchAliases) {
    const id = aliases[name]
    if (!Object.hasOwn(aliases, name) || !Object.hasOwn(labels, id)) {
      throw new Error(`Unregistered search alias ${field}.${name}`)
    }
    const terms = (labels[id].searchTerms ??= [])
    terms.push(term(`${namespace}.${labelKey}.${name}`, packs))
  }
  const revision = createHash("sha256").update(JSON.stringify({ version, field, labels })).digest("hex")
  return { field, revision, labels }
}

export function generateStateLabels({ check = false } = {}) {
  const { domains } = readStateRegistry()
  for (const name of Object.keys(domains)) {
    if (!Object.hasOwn(namespaces, name)) throw new Error(`Missing label namespace for ${name}`)
  }
  // Read actual translations before i18next fills gaps with English.
  const packs = { en: loadEnLocale() }
  for (const file of ["fr", "rw", "rw-x-en", "sw", "pt-BR-templates"]) {
    packs[file.replace("-templates", "")] = JSON.parse(
      readFileSync(new URL(`locales/${file}.json`, source), "utf8"),
    )
  }
  const keys = new Set()
  const index = { version, domains: {} }
  for (const [name, config] of Object.entries(namespaces)) {
    if (!Object.hasOwn(domains, name)) throw new Error(`Unknown label domain ${name}`)
    index.domains[name] = collectLabels(config.namespace, domains[name], packs, config)
    for (const label of Object.values(index.domains[name].labels)) {
      keys.add(label.key)
      if (label.choice) keys.add(label.choice.key)
      for (const entry of label.searchTerms ?? []) keys.add(entry.key)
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
