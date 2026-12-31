"use client"

import { useMemo } from "react"
import { Building2, Folder, UserRound } from "lucide-react"
import { useErpSession } from "@lumiere/erp-session"
import { getRowField } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useTranslation } from "@lumiere/i18n"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { taskIdentityHex } from "@lumiere/query-hooks/hooks/task-assignment"
import { FileIdentity } from "@lumiere/ui/components/file-identity"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { documentFileIdentity, documentText } from "../app/(modules)/documents/document-presentation"
import { documentRecordHref } from "../app/(modules)/documents/document-record"

interface DocumentLibraryProps {
  organizationId: bigint
  companyId: bigint
  documents: readonly EntityRow[]
  folders: readonly EntityRow[]
  identityLabels?: ReadonlyMap<string, string>
}

// Keep unrecognized attachment types in Documents without displaying raw model names.
const modules = new Map([
  ["sale_order", "sales"], ["purchase_order", "purchasing"], ["account_move", "accounting"],
  ["hr_employee", "hr"], ["hr_contract", "hr"], ["hr_payslip", "hr"],
  ["contact", "crm"], ["product", "inventory"], ["project_project", "projects"],
  ["project_task", "projects"], ["helpdesk_ticket", "helpdesk"], ["mrp_production", "manufacturing"],
  ["hr_expense", "expenses"], ["expense_sheet", "expenses"], ["subscription", "subscriptions"],
  ["proposal", "proposals"],
])

interface Category {
  path: string[]
  files: { id: string; row: EntityRow }[]
}

/** Rebuild names from visible ancestors only. Cached parent paths and folder totals may contain hidden data. */
function folderPath(folders: ReadonlyMap<bigint, EntityRow>, id: bigint): string[] | undefined {
  const seen = new Set<bigint>()
  const path: string[] = []
  while (seen.size < 128 && !seen.has(id)) {
    seen.add(id)
    const folder = folders.get(id)
    if (!folder) return
    const name = documentText(folder.name)
    if (!name) return
    path.push(name)
    const parent = getRowField(folder, "parentId")
    if (parent == null) return path.reverse()
    const next = parseStrictU64(parent)
    if (!next) return
    id = next
  }
}

function libraryGroups({ documents, folders, companyId, organizationId }: DocumentLibraryProps, actor: string) {
  const active = (row: EntityRow) => parseStrictU64(getRowField(row, "organizationId")) === organizationId
    && !getRowField(row, "isDeleted")
  const visible = new Map<bigint, EntityRow>()
  for (const folder of folders) {
    const id = parseStrictU64(folder.id)
    const company = getRowField(folder, "companyId")
    if (id && active(folder) && !getRowField(folder, "isHidden")
      && (company === null || parseStrictU64(company) === companyId)) visible.set(id, folder)
  }

  const groups = new Map<string, Map<string, Category>>()
  for (const row of documents) {
    const id = parseStrictU64(row.id)
    if (!id || !active(row) || parseStrictU64(getRowField(row, "companyId")) !== companyId
      || taskIdentityHex(getRowField(row, "ownerId")) !== actor) continue
    const model = documentText(getRowField(row, "resModel")) ?? ""
    const moduleId = modules.get(model) ?? "documents"
    const folder = getRowField(row, "folderId")
    const folderId = parseStrictU64(folder)
    if (folder != null && !folderId) continue
    const categoryId = folderId?.toString() ?? "root"
    const categories = groups.get(moduleId) ?? new Map<string, Category>()
    let category = categories.get(categoryId)
    if (!category) {
      const path = folderId ? folderPath(visible, folderId) : []
      if (!path) continue
      category = { path, files: [] }
      categories.set(categoryId, category)
      groups.set(moduleId, categories)
    }
    category.files.push({ id: String(id), row })
  }
  return groups
}

/** A personal view of the existing authorized rows. It never grants access or changes storage paths. */
export function DocumentLibraryTree(props: DocumentLibraryProps) {
  const { organizationId, companyId, documents, folders, identityLabels } = props
  const { t } = useTranslation()
  const session = useErpSession()
  const { currentUser, permissionsReady, checkPermission } = useRBAC()
  const actor = taskIdentityHex(session.identity)
  const ready = !!actor && taskIdentityHex(currentUser?.id) === actor && permissionsReady === true
    && session.activeCompanyReady === true && parseStrictU64(session.organizationId) === organizationId
    && organizationId > 0n && companyId > 0n && parseStrictU64(session.activeCompanyId) === companyId
    && session.companyIds?.includes(Number(companyId)) === true
    && checkPermission("document", "read").allowed
  const companies = useCompanies(Number(organizationId), ready)
  const canReadFolders = ready && checkPermission("document_folder", "read").allowed
  const groups = useMemo(() => ready
    ? libraryGroups({ organizationId, companyId, documents, folders: canReadFolders ? folders : [] }, actor)
    : null, [ready, actor, documents, folders, canReadFolders, companyId, organizationId])

  if (!groups || !actor) return <p role="status">{t("documents.library.unavailable")}</p>
  const labels = companies.isSuccess ? companies.data.filter(row =>
    parseStrictU64(row.organizationId) === organizationId && !row.deletedAt
    && session.companyIds?.some(id => parseStrictU64(id) === parseStrictU64(row.id))) : []
  const company = labels.find(row => parseStrictU64(row.id) === companyId)
  const parent = labels.find(row => parseStrictU64(row.id) === parseStrictU64(company?.parentId) && row !== company)
  const owner = identityLabels?.get(actor)?.trim() || currentUser?.name.trim() || t("documents.library.me")

  return (
    <section className="min-w-0 space-y-3" aria-label={t("documents.library.title")}>
      <h3 className="flex flex-wrap items-center gap-2 font-semibold [overflow-wrap:anywhere]">
        <Building2 aria-hidden className="size-4 text-muted-foreground" />
        <span className="text-muted-foreground">{parent?.name || t("documents.library.organization")}</span>
        <span aria-hidden className="text-muted-foreground">/</span>
        <span>{company?.name || t("documents.library.company")}</span>
      </h3>
      {!groups.size && <p role="status" className="text-sm text-muted-foreground">{t("documents.library.empty")}</p>}
      {[...groups].map(([moduleId, categories]) => (
        <details key={moduleId} open className="min-w-0 rounded-(--panel-radius) border">
          <summary className="cursor-pointer rounded-lg bg-muted/40 px-4 py-3 font-medium">
            {t(`nav.${moduleId}`)}
          </summary>
          <div className="divide-y ps-3 sm:ps-6">
            {[...categories].map(([id, category]) => (
              <details key={id} open>
                <summary className="cursor-pointer px-3 py-3 text-sm [overflow-wrap:anywhere]">
                  <Folder aria-hidden className="me-2 inline size-4 text-muted-foreground" />
                  {category.path.join(" / ") || t("documents.library.unfiled")}
                  <span className="ms-2 text-xs tabular-nums text-muted-foreground">({category.files.length})</span>
                </summary>
                <div className="ms-3 min-w-0 space-y-2 border-s px-3 pb-3 sm:ms-6">
                  <h4 className="flex items-center gap-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">
                    <UserRound aria-hidden className="size-4 shrink-0" />{owner}
                  </h4>
                  <ul className="min-w-0 divide-y">
                    {category.files.map(({ id, row }) => (
                      <li key={id} className="min-w-0 py-2">
                        <FileIdentity {...documentFileIdentity(row)} href={documentRecordHref({ id })} />
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            ))}
          </div>
        </details>
      ))}
    </section>
  )
}
