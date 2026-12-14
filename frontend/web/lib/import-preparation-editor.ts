import type { ChatImportTask } from "./chat-import-task"
import {
  importPreparationIdentity,
  importPreparationSchema,
  importPreparationTextFields,
  type ImportPreparation,
  type ImportPreparationRules,
  type ImportPreparationSection,
  type ImportRecipe,
} from "./import-preparation"

export const preparationFieldLabels = {
  capacity: "Capacity",
  code: "Code",
  time_efficiency: "Time efficiency",
  oee_target: "OEE target",
  product_id: "Product ID",
  product_qty: "Product quantity",
  product_uom_id: "Unit ID",
  location_src_id: "Source location ID",
  location_dest_id: "Destination location ID",
  picking_type_id: "Operation type ID",
  warehouse_id: "Warehouse ID",
  date_planned_start: "Planned start",
  date_planned_finished: "Planned finish",
  origin: "Origin",
  bom_id: "Bill of materials ID",
  date_deadline: "Deadline",
  currency_id: "Currency ID",
  partner_id: "Contact ID",
  date_start: "Start date",
  date_end: "End date",
  project_id: "Project ID",
  parent_id: "Parent task ID",
  stage_id: "Stage ID",
  planned_hours: "Planned hours",
  employee_id: "Employee ID",
  unit_amount: "Hours worked",
  task_id: "Task ID",
  validation_status: "Validation status",
  wage: "Wage",
  department_id: "Department ID",
  job_id: "Job position ID",
  leave_type_id: "Leave type ID",
  date_from: "From",
  date_to: "To",
  number_of_days: "Number of days",
  state: "Status",
  struct_id: "Salary structure ID",
  basic_wage: "Base pay",
  gross_wage: "Gross pay",
  net_wage: "Net pay",
  number: "Payslip number",
  contract_id: "Contract ID",
  name: "Name",
  description: "Description",
  internal_reference: "Product reference",
  barcode: "Barcode",
  sale_price: "Sale price",
  cost_price: "Cost price",
  uom_id: "Sales unit ID",
  uom_po_id: "Purchase unit ID",
  category_id: "Product category ID",
  active: "Active record",
  can_be_sold: "Available for sale",
  can_be_purchased: "Available for purchase",
  type_field: "Product type",
  weight: "Weight",
  volume: "Volume",
  first_name: "First name",
  last_name: "Last name",
  title: "Title",
  email: "Email",
  email_secondary: "Secondary email",
  phone: "Phone",
  mobile: "Mobile phone",
  fax: "Fax",
  website: "Website",
  street: "Street",
  street2: "Address line 2",
  city: "City",
  state_code: "Region code",
  zip: "Postal code",
  country_code: "Country code",
  tax_id: "Tax identifier",
  company_registry: "Company registration",
  industry: "Industry",
  employees_count: "Employee count",
  annual_revenue: "Annual revenue",
  notes: "Notes",
  color: "Color",
  is_customer: "Customer role",
  is_vendor: "Vendor role",
  is_employee: "Employee role",
  is_prospect: "Prospect role",
  is_partner: "Partner role",
  type_: "Contact type",
  company_id: "Company ID",
  usage: "Location use",
  complete_name: "Full location name",
  is_scrap: "Scrap location",
  date: "Source date",
  business_date: "Transaction date",
  as_of: "Snapshot date",
  invoice_date: "Invoice date",
  count_date: "Stock count date",
  balance_date: "Balance date",
  amount: "Amount",
  quantity: "Quantity",
  pieces: "Quantity in pieces",
  kilograms: "Quantity in kilograms",
  debit: "Debit amount",
  credit: "Credit amount",
  product_label: "Product label",
  shop: "Shop",
  sale_date: "Sale date",
  sold_quantity: "Sold quantity",
  sale_unit_price: "Historical unit price",
  sale_amount: "Recorded sale amount",
  currency_code: "Sale currency",
  source_unit: "Reported quantity unit",
  sale_line_reference: "External sale line reference",
  sale_line_issuer: "Sale line reference issuer",
  category: "Expense or source category",
  counterparty: "Customer, vendor or other party",
  document_reference: "Document reference",
  external_reference: "External record reference",
  currency: "Currency code",
  unit: "Source unit",
  reported_method: "Reported payment method",
  reported_destination: "Reported payment destination",
  business_interpretation: "Business meaning",
  observation_kind: "Historical fact type",
  flock_reference: "Flock reference",
  event_reference: "Event reference",
  event_kind: "Event type",
  species: "Species",
  location: "Farm or house",
  count: "Headcount",
  sample_count: "Birds weighed",
  total_weight_kg: "Total sample weight (kg)",
  feed_product: "Feed product",
  quantity_kg: "Feed consumed (kg)",
  live_weight_kg: "Live input weight (kg)",
  sellable_weight_kg: "Sellable weight (kg)",
  from_exclusive: "Feed coverage start date (exclusive)",
  journal_line_id: "Posted journal line ID",
  cost_kind: "Cost source type",
  expense_report_id: "Expense report ID",
  allocation_basis: "Cost allocation basis",
} as const

export type PreparationField = keyof typeof preparationFieldLabels

/** Mirrors the bounded preparation contract; this is not the ERP write catalog. */
export const preparationTargetFields: Record<
  ImportPreparationSection["targetEntity"],
  readonly PreparationField[]
> = {
  mrp_workcenter: [
    "name",
    "capacity",
    "code",
    "time_efficiency",
    "oee_target",
    "active",
  ],
  mrp_bom: [
    "type_",
    "product_id",
    "product_qty",
    "product_uom_id",
    "warehouse_id",
    "location_src_id",
    "location_dest_id",
    "picking_type_id",
  ],
  mrp_production: [
    "product_id",
    "product_qty",
    "product_uom_id",
    "warehouse_id",
    "location_src_id",
    "location_dest_id",
    "picking_type_id",
    "date_planned_start",
    "date_planned_finished",
    "origin",
    "bom_id",
    "date_deadline",
  ],
  project_project: [
    "name",
    "currency_id",
    "description",
    "partner_id",
    "date_start",
    "date_end",
  ],
  project_task: [
    "name",
    "project_id",
    "description",
    "parent_id",
    "stage_id",
    "planned_hours",
    "date_start",
    "date_deadline",
  ],
  project_timesheet: [
    "project_id",
    "employee_id",
    "date",
    "unit_amount",
    "currency_id",
    "task_id",
    "name",
    "validation_status",
  ],
  hr_contract: [
    "company_id",
    "state",
    "name",
    "employee_id",
    "date_start",
    "wage",
    "currency_id",
    "department_id",
    "job_id",
    "date_end",
    "notes",
  ],
  hr_leave: [
    "company_id",
    "employee_id",
    "leave_type_id",
    "date_from",
    "date_to",
    "number_of_days",
    "name",
    "notes",
    "state",
  ],
  hr_payslip: [
    "company_id",
    "employee_id",
    "struct_id",
    "date_from",
    "date_to",
    "basic_wage",
    "gross_wage",
    "net_wage",
    "name",
    "number",
    "contract_id",
    "notes",
    "state",
  ],
  product: [
    "name",
    "internal_reference",
    "barcode",
    "sale_price",
    "cost_price",
    "uom_id",
    "uom_po_id",
    "category_id",
    "description",
    "active",
    "can_be_sold",
    "can_be_purchased",
    "type_field",
    "weight",
    "volume",
  ],
  contact: [
    "name",
    "first_name",
    "last_name",
    "title",
    "email",
    "email_secondary",
    "phone",
    "mobile",
    "fax",
    "website",
    "street",
    "street2",
    "city",
    "state_code",
    "zip",
    "country_code",
    "tax_id",
    "company_registry",
    "industry",
    "employees_count",
    "annual_revenue",
    "notes",
    "color",
    "is_customer",
    "is_vendor",
    "is_employee",
    "is_prospect",
    "is_partner",
    "type_",
    "company_id",
  ],
  stock_location: [
    "name",
    "usage",
    "complete_name",
    "barcode",
    "active",
    "is_scrap",
  ],
  farm_event: [
    "flock_reference",
    "event_reference",
    "event_kind",
    "business_date",
    "species",
    "location",
    "count",
    "sample_count",
    "total_weight_kg",
    "feed_product",
    "quantity_kg",
    "live_weight_kg",
    "sellable_weight_kg",
    "from_exclusive",
    "journal_line_id",
    "cost_kind",
    "expense_report_id",
    "allocation_basis",
  ],
  source_observation: [
    "date",
    "business_date",
    "as_of",
    "invoice_date",
    "count_date",
    "balance_date",
    "description",
    "name",
    "product_label",
    "internal_reference",
    "barcode",
    "shop",
    "sale_date",
    "sold_quantity",
    "sale_unit_price",
    "sale_amount",
    "currency_code",
    "source_unit",
    "sale_line_reference",
    "sale_line_issuer",
    "category",
    "counterparty",
    "document_reference",
    "external_reference",
    "currency",
    "unit",
    "reported_method",
    "reported_destination",
    "business_interpretation",
    "observation_kind",
    "amount",
    "quantity",
    "pieces",
    "kilograms",
    "debit",
    "credit",
  ],
}

export function normalizedPreparationHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
}

export function mappedPreparationFields(
  section: ImportPreparationSection,
): PreparationField[] {
  const allowed = preparationTargetFields[section.targetEntity]
  const mapped = new Set(
    section.expectedHeaders.map(
      (header) =>
        section.headerMap?.[header] ?? normalizedPreparationHeader(header),
    ),
  )
  return allowed.filter((field) => mapped.has(field))
}

export function editablePreparationTextFields(
  section: ImportPreparationSection,
): PreparationField[] {
  return mappedPreparationFields(section).filter((field) =>
    importPreparationTextFields.has(field),
  )
}

export function identityPreparationFields(
  section: ImportPreparationSection,
): PreparationField[] {
  const references = new Set([
    "name",
    "internal_reference",
    "barcode",
    "email",
    "phone",
    "mobile",
    "tax_id",
    "company_registry",
    "document_reference",
    "external_reference",
    "product_label",
    "counterparty",
    "complete_name",
  ])
  return mappedPreparationFields(section).filter((field) =>
    references.has(field),
  )
}

/** Changing a source mapping drops dependent rules that no longer have a column. */
export function prunePreparationSection(
  section: ImportPreparationSection,
): ImportPreparationSection {
  const available = new Set(mappedPreparationFields(section))
  const identityFields = section.identityFields?.filter((field) =>
    available.has(field as PreparationField),
  )
  return {
    ...section,
    aliases: section.aliases?.filter((rule) =>
      available.has(rule.field as PreparationField),
    ),
    transforms: section.transforms?.filter((rule) =>
      available.has(rule.field as PreparationField),
    ),
    identityFields,
    identityNamespace: identityFields?.length
      ? section.identityNamespace
      : undefined,
  }
}

export function savedPreparationRules(
  task: ChatImportTask,
): Record<string, ImportPreparationRules> {
  const rules: Record<string, ImportPreparationRules> = Object.fromEntries(
    (task.preparation?.files ?? []).map(
      ({ fileName, sourceSha256: _digest, ...options }) => [fileName, options],
    ),
  )
  if (task.initialMode !== "assess_import") return rules
  for (const { fileName } of task.files) {
    if (rules[fileName]?.worksheetNames) continue
    const worksheetNames = task.coverage?.files.flatMap((entry) =>
      entry.fileName === fileName && entry.availableWorksheets && entry.worksheet !== null
        ? [entry.worksheet]
        : [],
    )
    if (worksheetNames?.length) rules[fileName] = { ...rules[fileName], worksheetNames }
  }
  return rules
}

function hasRules(options: ImportPreparationRules): boolean {
  return Object.values(options).some(
    (value) =>
      value !== undefined && (!Array.isArray(value) || value.length > 0),
  )
}

export function preparationForSources(
  task: ChatImportTask,
  rules: Record<string, ImportPreparationRules>,
) {
  return importPreparationSchema.safeParse({
    version: 1,
    files: task.files
      .filter((file) => hasRules(rules[file.fileName] ?? {}))
      .map((file) => ({
        fileName: file.fileName,
        sourceSha256: file.sha256,
        ...rules[file.fileName],
      })),
  })
}

export function preparationHasChanges(
  task: ChatImportTask,
  preparation: ImportPreparation,
): boolean {
  const normalize = (
    value: ImportPreparation | null | undefined,
  ): ImportPreparation => ({
    version: 1,
    files: [...(value?.files ?? [])]
      .filter((file) => {
        const { fileName: _name, sourceSha256: _digest, ...rules } = file
        return hasRules(rules)
      })
      .sort((left, right) =>
        left.fileName < right.fileName
          ? -1
          : left.fileName > right.fileName
            ? 1
            : 0,
      ),
  })
  return (
    importPreparationIdentity(normalize(task.preparation)) !==
    importPreparationIdentity(normalize(preparation))
  )
}

export function canSavePreparationRecipe(task: ChatImportTask): boolean {
  return (
    task.status === "needs_review" &&
    task.decision.selectedOptionId === "prepare_import" &&
    !!task.coverage?.complete &&
    !!task.preparation?.files.length &&
    task.preparation.files.every((file) => {
      const entries =
        task.coverage?.files.filter(
          (source) =>
            source.fileName === file.fileName &&
            source.sourceSha256 === file.sourceSha256 &&
            source.status === "prepared",
        ) ?? []
      const coverage = entries[0]
      const layout = file.worksheetNames
        ? coverage?.workbookLayoutSha256
        : coverage?.layoutSha256
      return (
        !!layout &&
        entries.length === (file.worksheetNames?.length ?? 1) &&
        entries.every(
          (entry) =>
            (!file.worksheetNames ||
              (entry.worksheet != null &&
                file.worksheetNames.includes(entry.worksheet) &&
                entry.workbookLayoutSha256 === layout)) &&
            entry.sections.some((section) => !!section.headerSha256),
        ) &&
        !!(
          file.delimiter ||
          file.decimalSeparator ||
          file.groupingSeparator ||
          file.dateOrder ||
          file.sections?.length ||
          file.worksheetNames?.length
        )
      )
    })
  )
}

export function recipeMatchesPreparation(
  recipe: ImportRecipe,
  task: ChatImportTask,
): boolean {
  if (
    !canSavePreparationRecipe(task) ||
    recipe.slots.length !== task.preparation!.files.length
  )
    return false
  return task.preparation!.files.every((file) => {
    const original = task.files.find(
      (source) =>
        source.fileName === file.fileName &&
        source.sha256 === file.sourceSha256,
    )
    if (!original) return false
    const slot = recipe.slots.find(
      (value) => value.key === `source-${original.ordinal + 1}`,
    )
    const coverage = task.coverage!.files.find(
      (value) => value.fileName === file.fileName,
    )
    if (!slot || slot.label !== file.fileName) return false
    const { fileName, sourceSha256, ...rules } = file
    const identity = (options: ImportPreparationRules) =>
      importPreparationIdentity({
        version: 1,
        files: [{ fileName, sourceSha256, ...options }],
      })
    return (
      identity(slot.options) ===
      identity({
        ...rules,
        expectedLayoutSha256: (file.worksheetNames
          ? coverage!.workbookLayoutSha256
          : coverage!.layoutSha256)!,
      })
    )
  })
}

export function nextPreparationSectionKey(
  sections: readonly ImportPreparationSection[],
): string {
  const keys = new Set(sections.map((section) => section.key))
  for (let index = 1; index <= 51; index++)
    if (!keys.has(`section-${index}`)) return `section-${index}`
  return "section-51"
}
