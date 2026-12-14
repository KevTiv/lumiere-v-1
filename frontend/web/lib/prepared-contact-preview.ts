import { preparedPreview, readPreparedCsv, validateSourceMetadata } from "./local-import-preview"
import { bindContactCompany, contactCsv } from "./contact-import-scope"

const ROLE_FIELDS = ["is_customer", "is_vendor", "is_employee", "is_prospect", "is_partner"]
const REQUIRED = ["name", "type_", ...ROLE_FIELDS]
// Exact native contact importer columns. Parent relationships need reference review.
const OPTIONAL = ["company_id", "first_name", "last_name", "title", "email", "email_secondary", "phone", "mobile", "fax", "website", "street", "street2", "city", "state_code", "zip", "country_code", "tax_id", "company_registry", "industry", "employees_count", "annual_revenue", "notes", "color", "metadata"]

export function previewPreparedContacts(args: { csv: string; companyId: number }) {
  const parsed = readPreparedCsv(args.csv, "contact", REQUIRED, OPTIONAL)
  const sheet = bindContactCompany(parsed, args.companyId)
  const result = preparedPreview("contact", sheet, [...REQUIRED, "company_id"], (value, error) => {
    if (!["contact", "company"].includes(value.type_)) error("type_", "Choose contact or company explicitly.")
    for (const field of ROLE_FIELDS) if (!["true", "false"].includes(value[field])) error(field, "Use true or false explicitly. Unknown roles remain in review.")
    if (value.company_id.trim() && value.company_id !== String(args.companyId)) error("company_id", "Choose the selected operating company. Another company cannot be imported through this preview.")
    if (value.employees_count && (!/^\d+$/.test(value.employees_count) || Number(value.employees_count) > 2_147_483_647)) error("employees_count", "Use an explicit nonnegative whole number within the supported range, or leave it unknown.")
    if (value.annual_revenue && !/^\d{1,12}(?:\.\d{1,6})?$/.test(value.annual_revenue)) error("annual_revenue", "Use an explicit nonnegative amount, or leave it unknown.")
    validateSourceMetadata(value.metadata, error)
  })
  return { csv: contactCsv(sheet), ...result }
}
