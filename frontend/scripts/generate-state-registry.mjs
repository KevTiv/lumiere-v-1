import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const output = resolve(frontend, "packages/erp-shared/src/state-registry.ts")

// Reviewed field ownership and historical spellings only. All IDs come from the contract.
const cancellation = { Cancel: "Cancelled" }
const fields = {
  accountPeriodState: ["account_period.state", "PeriodState"],
  accountBudgetState: ["crossovered_budget.state", "BudgetState"],
  accountAssetState: ["account_asset.state", "AssetState"],
  accountPaymentState: ["account_payment.state", "PaymentState"],
  paymentTransactionStatus: ["payment_transaction.status", "PaymentTransactionStatus"],
  paymentDirection: ["payment_transaction.direction", "PaymentDirection"],
  paymentProviderCode: ["payment_account.provider_code", "PaymentProviderCode"],
  accountMoveType: ["account_move.move_type", "MoveType"],
  landedCostState: ["stock_landed_cost.state", "LandedCostState"],
  supplierIntakeState: ["supplier_intake_request.state", "IntakeState"],
  manufacturingWorkorderState: ["mrp_workorder.state", "WorkorderState"],
  humanTaskStatus: ["workflow_human_task.status", "WorkflowHumanTaskStatus"],
  humanTaskAssignment: ["workflow_human_task.assignment", "WorkflowTaskAssignment"],
  humanTaskDecision: ["workflow_human_task.decision", "WorkflowHumanTaskDecision"],
  messageBatchStatus: ["message_batch.status", "MessageBatchStatus"],
  messageBatchChannel: ["message_batch.channel", "MessageChannel"],
  operationalMessageStatus: ["operational_message.status", "OperationalMessageStatus"],
  operationalMessageChannel: ["operational_message.channel", "MessageChannel"],
  contactIdentityKind: ["contact_phone_identity.kind", "ContactIdentityKind"],
  contactVerificationState: ["contact_phone_identity.verification_state", "ContactVerificationState"],
  crmConversationChannel: ["crm_conversation.channel", "MessageChannel"],
  helpdeskTicketState: ["helpdesk_ticket.state", "HelpdeskTicketState"],
  ticketPriority: ["helpdesk_ticket.priority", "TicketPriority"],
  saleOrderState: ["sale_order.state", "SaleState", cancellation],
  fiscalYearState: ["account_fiscal_year.state", "FiscalYearState"],
  posOrderState: ["pos_order.state", "PosOrderState", cancellation],
  accountMoveState: ["account_move.state", "AccountMoveState", cancellation],
  purchaseOrderState: ["purchase_order.state", "PoState", cancellation],
  purchaseOrderLineState: ["purchase_order_line.state", "LineState"],
  purchaseRequisitionState: ["purchase_requisition.state", "RequisitionState"],
  purchaseInvoiceStatus: ["purchase_order.invoice_status", "PoInvoiceStatus"],
  expenseState: ["hr_expense.state", "ExpenseState"],
  expenseSheetState: ["expense_sheet.state", "ExpenseSheetState"],
  reportState: ["financial_report.state", "ReportState"],
  manufacturingOrderState: ["mrp_production.state", "MoState", cancellation],
  fleetVehicleStatus: ["fleet_vehicle.status", "VehicleStatus"],
  fleetInspectionOutcome: ["fleet_inspection.outcome", "FleetInspectionOutcome"],
  hrLeaveState: ["hr_leave.state", "HrLeaveState"],
  hrContractState: ["hr_contract.state", "ContractState"],
  hrPayslipState: ["hr_payslip.state", "PayslipState"],
  projectTaskState: ["project_task.state", "TaskState"],
  workflowInstanceState: [
    "workflow_instance.state",
    "WorkflowInstanceState",
    { Complete: "Completed", Exception: "Failed" },
  ],
  workflowVersionStatus: ["workflow_version.status", "WorkflowVersionStatus"],
}

function archiveText(path, entry) {
  return execFileSync("tar", ["-xOf", path, entry], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

// Use the pinned schema even when an unrelated live codegen checkout exists.
export function readStateRegistry() {
  const { version } = readJson(resolve(frontend, "../release-compatibility-manifest.json")).lumiere_contracts
  const archive = resolve(frontend, `../vendor/lumiere-contracts-rust-${version}.tar.gz`)
  const schema = JSON.parse(archiveText(archive, "lumiere-contracts/manifests/lumiere-schema-manifest.json"))
  const pkg = resolve(frontend, "packages/stdb/package.json")
  const pin = readJson(pkg).dependencies["@lumiere/contracts"]
  if (!pin.endsWith(`/lumiere-contracts-${version}.tgz`) || !pin.startsWith("file:")) {
    throw new Error("State metadata requires the same browser and Rust contract pins")
  }
  const types = archiveText(resolve(dirname(pkg), pin.slice(5)), "package/src/generated/types.ts")
  return buildRegistry(schema, types)
}

// The schema represents unit and payload variants alike. A state may contain only unit
// variants, so verify their shape in the generated SDK without executing any of its code.
export function readUnitEnum(source, name) {
  const pattern = /^export const (\w+) = __t\.enum\("(\w+)", \{\n([^}]+)\}\);/gm
  const declarations = [...source.matchAll(pattern)].filter(([, key]) => key === name)
  if (declarations.length !== 1 || declarations[0][2] !== name) {
    throw new Error(`Expected one generated unit enum named ${name}`)
  }
  const ids = declarations[0][3]
    .trim()
    .split("\n")
    .map((line) => {
      const variant = /^([A-Z]\w*): __t\.unit\(\),$/.exec(line.trim())
      if (!variant) throw new Error(`Unsupported variant in ${name}: ${line}`)
      return variant[1]
    })
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate variant in ${name}`)
  return ids
}

export function buildRegistry(schema, types, definitions = fields) {
  if (schema.version !== 1) throw new Error("Unsupported Lumière schema version")
  const domains = Object.entries(definitions).map(([domain, [field, type, aliases = {}]]) => {
    const [table, column] = field.split(".")
    const row = schema.tables.find((candidate) => candidate.sql_name === table)
    const source = row?.columns.find((candidate) => candidate.sql_name === column)
    if (source?.ty.Enum !== type) throw new Error(`Expected ${type} for ${field}`)

    const matches = schema.enum_types.filter((entry) => entry.rust_name === type)
    const ids = matches[0]?.variants
    if (matches.length !== 1 || JSON.stringify(ids) !== JSON.stringify(readUnitEnum(types, type))) {
      throw new Error(`Expected the same ${type} variants in both contracts`)
    }
    for (const [alias, target] of Object.entries(aliases)) {
      if (ids.includes(alias) || !ids.includes(target)) {
        throw new Error(`Invalid legacy alias ${domain}.${alias} → ${target}`)
      }
    }
    return [domain, { field, type, ids, aliases }]
  })
  return { version: 1, domains: Object.fromEntries(domains) }
}

export function emitStateRegistry({ version, domains }) {
  const lines = [
    "// Generated from pinned @lumiere/contracts by node scripts/generate-state-registry.mjs.",
    "// Edit the field manifest in the generator. Preserve declaration order from SpacetimeDB.",
    'import { defineStateDomain } from "./state-decoder"',
    "",
    `export const STATE_REGISTRY_VERSION = ${version}`,
  ]
  for (const [name, { field, ids, aliases }] of Object.entries(domains)) {
    const idType = name[0].toUpperCase() + name.slice(1) + "Id"
    const entries = Object.entries(aliases).map(([key, target]) => `${key}: "${target}"`)
    lines.push(
      "",
      `export const ${name} = defineStateDomain({`,
      `  field: "${field}",`,
      `  ids: [${ids.map((id) => JSON.stringify(id)).join(", ")}],`,
      ...(entries.length ? [`  aliases: { ${entries.join(", ")} },`] : []),
      "})",
      `export type ${idType} = (typeof ${name}.ids)[number]`,
    )
  }
  return lines.join("\n") + "\n"
}

function main(args) {
  const check = args[0] === "--check"
  if (args.length > 1 || (args.length && !check)) {
    throw new Error("usage: node scripts/generate-state-registry.mjs [--check]")
  }
  const registry = readStateRegistry()
  const source = emitStateRegistry(registry)
  if (!existsSync(output) || readFileSync(output, "utf8") !== source) {
    if (check) throw new Error("State registry drift. Run node scripts/generate-state-registry.mjs")
    writeFileSync(output, source)
  }
  console.log(`State registry verified for ${Object.keys(registry.domains).length} fields`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}
