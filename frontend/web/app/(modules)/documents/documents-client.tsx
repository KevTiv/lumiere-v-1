"use client"
import { recordOptions, withLinkedPickers } from "@/lib/linked-options"
import { useDataClassifications } from "@lumiere/query-hooks/hooks/organization-company"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"

import { useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import Link from "next/link"
import { guideLibraryHref } from "@/lib/assistant-guides"
import { DocumentUploadReceipts } from "../../../components/document-upload-receipts"
import { useManagedDocumentUpload } from "@/lib/use-managed-document-upload"
import { DocumentPublicationPanel } from "../../../components/document-publication-panel"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { DocumentLibraryTree } from "../../../components/document-library-tree"
import { DocumentArchiveDownload } from "../../../components/document-archive-download"
import { DocumentViewerDialog } from "../../../components/document-viewer-dialog"
import { documentViewerCompanyId } from "@/lib/document-viewer"
import { useDeletedDocumentFolders, useDocumentLocationMutation } from "@lumiere/query-hooks/hooks/document-locations"
import { documentFolderDestinations } from "./document-folder-gates"
import { documentRegistrationFromParams } from "@/lib/document-upload-receipts"
import { readRetentionPreview, type RetentionPreview } from "@lumiere/query-hooks/hooks/document-retention-preview"
import { reviewRetentionPurgeScope, useRetentionPurgeAuthority } from "./retention-purge-review"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import {
  ModuleView,
  FormModal,
  CsvImportModal,
  newDocumentForm,
  newKnowledgeArticleForm,
  newKnowledgeCategoryForm,
  newDocumentFolderForm,
  newDocumentProcessingJobForm,
  newMailTemplateForm,
  uploadDocumentVersionForm,
  editKnowledgeArticleForm,
  editDocumentFolderForm,
  addArticleMemberForm,
  setDocumentRetentionForm,
  MissingOrganization,
  mergeSelectOptionsForFields,
  csvImportForm,
  completeDocumentProcessingJobForm,
  acknowledgeDocumentInsightForm,
  formatStdbTaggedValue,
  useFormDialog,
} from "@lumiere/ui"
import type { EntityAction, EntityViewConfig, FormConfig } from "@lumiere/ui"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { withInlineEdits } from "@lumiere/ui/lib/with-inline-edits"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { canUseModuleData, mergeModuleStates, moduleCollection, moduleQueryState, type ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { documentsModuleConfig } from "@/lib/module-dashboard-configs"
import { useDocumentsModuleSubscription } from "@/lib/module-subscription-hooks"
import {
  useDocuments,
  useDocumentVersions,
  useDeletedDocuments,
  useKnowledgeArticles,
  useKnowledgeCategories,
  useDocumentFolders,
  useUpdateDocument,
  useDeleteDocument,
  useRestoreDocument,
  useLockDocument,
  useUnlockDocument,
  useRecordDocumentView,
  useIngestDocumentEvidence,
  useSetDocumentRetention,
  usePurgeExpiredDocuments,
  useApplyDocumentLegalHold,
  useUpdateDocumentPresence,
  useCreateKnowledgeArticle,
  useUpdateKnowledgeArticle,
  useDeleteKnowledgeArticle,
  useLockKnowledgeArticle,
  useUnlockKnowledgeArticle,
  useSetArticlePublished,
  useAddArticleMember,
  useRemoveArticleMember,
  useUpdateKnowledgeCategory,
  useDeleteKnowledgeCategory,
  useScheduleDocumentRetentionPurge,
  useCreateKnowledgeCategory,
  useCreateDocumentFolder,
  useUpdateDocumentFolder,
  useDocumentsCsvImportMutations,
  useAiDocumentProcessingJobs,
  useAiInsightsForOrg,
  useCreateDocumentProcessingJob,
  useCompleteDocumentProcessingJob,
  useApproveDocumentProcessingJob,
  useAcknowledgeInsight,
} from "@lumiere/query-hooks/hooks/documents"
import type {
  AiDocumentProcessingJob,
  AiInsight,
  Document,
  DocumentFolder,
  KnowledgeArticle,
  KnowledgeArticleCategory,
} from "@lumiere/query-hooks/hooks/documents"
import {
  useDocumentTemplates,
  useMailTemplates,
  useUpdateDocumentTemplate,
  useCreateMailTemplate,
} from "@lumiere/query-hooks/hooks/templates"
import { firstFileFromFormValue } from "@/lib/document-blob-upload"
import {
  toCreateDocumentParams,
  toCreateDocumentFolderParams,
  toCreateDocumentProcessingJobParams,
  toCreateKnowledgeArticleParams,
  toCreateKnowledgeCategoryParams,
  toCreateMailTemplateParams,
  toUpdateKnowledgeArticleParams,
  toUpdateDocumentFolderParams,
  toSetDocumentRetentionParams,
} from "@/lib/documents-create-params"
import { documentRecordHref } from "./document-record"
import { FileIdentity } from "@lumiere/ui/components/file-identity"
import { documentAttachmentLabel, documentFileIdentity, withDocumentsTablePresentation } from "./document-presentation"
import { documentNameFromFile, toBrowserFiles, toBrowserFolders } from "./file-browser-rows"
import { documentBrowserHref, documentBrowserRecordHref, documentBrowserState } from "./document-browser-navigation"
import { FileBrowser } from "@lumiere/ui"
import { useIdentityLabelMap } from "@lumiere/ui/hooks/use-identity-label-map"
import { useAuthorizedPeople } from "@/lib/use-authorized-people"
import { articleMemberOptions, currentArticleMember } from "./article-member-options"
import { withDefaultsFromRow } from "@/lib/prefill-form-config"
import { DocumentTemplateDesignerDialog, customizableDocumentTemplate, type DocumentTemplateDesignSource } from "./document-template-designer-dialog"
import {
  canDeleteKnowledgeCategory,
  canRemoveArticleMember,
  parseRetentionDelaySeconds,
  toKnowledgeCategoryUpdateBody,
} from "./knowledge-actions"
import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useAiAgents } from "@lumiere/query-hooks/hooks/ai-agents"
import { buildEntitySelection } from "@lumiere/query-hooks/ai-ui-context"
import { useOpenErpAiChat } from "@/lib/erp-ai-context"
import {
  documentFolderRowsToSelectOptions,
  knowledgeCategoryRowsToSelectOptions,
  knowledgeArticleRowsToSelectOptions,
  aiAgentRowsToSelectOptions,
} from "@/lib/form-lookup"

export { DOCUMENTS_UI_REDUCERS } from "@/lib/documents-ui-reducers"

type DocumentRowAction =
  | { action: "updateDocument"; row: Record<string, unknown>; form: FormConfig }
  | { action: "uploadVersion"; row: Record<string, unknown>; form: FormConfig }
  | { action: "setRetention"; row: Record<string, unknown>; form: FormConfig }
  | { action: "updateArticle"; row: Record<string, unknown>; form: FormConfig }
  | { action: "updateFolder"; row: Record<string, unknown>; form: FormConfig; scopeKey: string }
  | { action: "addArticleMember"; row: Record<string, unknown>; form: FormConfig }
  | null

interface DocumentsClientProps {
  initialDocuments?: Document[]
  initialArticles?: KnowledgeArticle[]
  initialCategories?: KnowledgeArticleCategory[]
  initialFolders?: DocumentFolder[]
  initialProcessingJobs?: AiDocumentProcessingJob[]
  initialAiInsights?: AiInsight[]
  organizationId?: number
}

type DocumentsClientLoadedProps = Omit<DocumentsClientProps, "organizationId"> & {
  organizationId: number
}

function truthyRowBool(v: unknown): boolean {
  return v === true || v === 1 || v === "1" || v === "true"
}

function withTableActions(
  ec: EntityViewConfig,
  actions: EntityAction[],
  rowSelectionToggleOnClick?: boolean,
): EntityViewConfig {
  if (ec.view.mode !== "table") return ec
  return {
    ...ec,
    view: {
      ...ec.view,
      ...(rowSelectionToggleOnClick !== undefined ? { rowSelectionToggleOnClick } : {}),
      actions,
    },
  }
}

export function DocumentsClient(props: DocumentsClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <DocumentsClientLoaded {...props} organizationId={props.organizationId} />
}

/** Form fields (or browser defaults) that describe an uploaded document. */
interface DocumentUploadFields {
  name?: string
  folderId?: unknown
  residencyRegion?: unknown
  [field: string]: unknown
}

function DocumentsClientLoaded({
  initialDocuments,
  initialArticles,
  initialCategories,
  initialFolders,
  initialProcessingJobs,
  initialAiInsights,
  organizationId,
}: DocumentsClientLoadedProps) {
  useDocumentsModuleSubscription()
  const { t } = useTranslation()
  const moduleConfig = useMemo(() => documentsModuleConfig(t), [t])
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const session = useErpSession()
  const { checkPermission, currentUser, permissionsReady } = useRBAC()
  const templateScope = useMemo(() => ({ identity: session.identity, companyId: session.activeCompanyId }), [session.identity, session.activeCompanyId])
  const templateScopeReady = session.organizationId === organizationId && session.activeCompanyReady === true && Boolean(session.identity) && session.identity !== "unknown" &&
    (session.activeCompanyId === null || (typeof session.activeCompanyId === "number" && Number.isSafeInteger(session.activeCompanyId) && session.activeCompanyId > 0 && session.companyIds?.includes(session.activeCompanyId) === true))
  const templatePermissionsReady = permissionsReady && currentUser?.id === session.identity
  const templateScopeKey = JSON.stringify([organizationId, session.organizationId, session.identity, templateScopeReady, session.activeCompanyId])
  const [templateDesigner, setTemplateDesigner] = useState<{ scopeKey: string; mode: "create" | "edit" | "duplicate"; template?: DocumentTemplateDesignSource } | null>(null)
  useEffect(() => { setTemplateDesigner(null) }, [templateScopeKey])
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string } | null>(null)
  useEffect(() => {
    setQuickActionForm((current) => current && ["createDocument", "uploadDocument", "createDocumentFolder"].includes(current.action) ? null : current)
  }, [templateScopeKey])
  const [csvKind, setCsvKind] = useState<"knowledge_category" | "knowledge_article" | null>(null)
  const [processingToolbarError, setProcessingToolbarError] = useState<string | null>(null)
  const [documentToolbarError, setDocumentToolbarError] = useState<string | null>(null)
  const [viewer, setViewer] = useState<{ scopeKey: string; documentId: string } | null>(null)
  const [locationDialog, setLocationDialog] = useState<{
    scopeKey: string
    kind: "moveFolder" | "restoreFolder" | "moveDocument"
    id: string
    name: string
    parentId: string | null | undefined
  } | null>(null)
  const [locationError, setLocationError] = useState<string | null>(null)
  useEffect(() => { setViewer(null); setLocationDialog(null); setLocationError(null) }, [templateScopeKey])
  const [documentRowAction, setDocumentRowAction] = useState<DocumentRowAction>(null)
  const [documentRowSubmitError, setDocumentRowSubmitError] = useState<string | null>(null)
  useEffect(() => {
    setDocumentRowAction(null)
    setDocumentRowSubmitError(null)
  }, [templateScopeKey])
  const [completeModalRows, setCompleteModalRows] = useState<Record<string, unknown>[] | null>(null)
  const [completeSubmitError, setCompleteSubmitError] = useState<string | null>(null)
  const [ackModalRows, setAckModalRows] = useState<Record<string, unknown>[] | null>(null)
  const [ackSubmitError, setAckSubmitError] = useState<string | null>(null)
  const openErpAiChat = useOpenErpAiChat()
  const searchParams = useSearchParams()
  const browserQuery = searchParams.toString()
  const [browserViewState, setBrowserViewState] = useState(() => documentBrowserState(searchParams))
  useEffect(() => {
    setBrowserViewState(documentBrowserState(new URLSearchParams(browserQuery)))
  }, [browserQuery])
  const identityLabels = useIdentityLabelMap(orgId)
  const articlePeople = useAuthorizedPeople(organizationId)

  const documentsRead = moduleCollection(useDocuments(orgId, initialDocuments))
  const documents = documentsRead.rows
  const viewerDocument = viewer?.scopeKey === templateScopeKey
    ? documents.find((document) => String(document.id) === viewer.documentId)
    : undefined
  const canReadDiscard = templateScopeReady && templatePermissionsReady === true &&
    checkPermission("document", "read").allowed && checkPermission("document", "admin").allowed
  const deletedDocumentsRead = moduleCollection(useDeletedDocuments(orgId, canReadDiscard, templateScopeKey))
  const deletedDocuments = deletedDocumentsRead.rows
  const articlesQuery = useKnowledgeArticles(orgId, initialArticles)
  const articlesRead = moduleCollection(articlesQuery)
  const articles = articlesRead.rows
  const articleMemberAuthority = useRef({ scopeKey: templateScopeKey, allowed: false, mounted: true })
  articleMemberAuthority.current = { ...articleMemberAuthority.current, scopeKey: templateScopeKey,
    allowed: templateScopeReady && templatePermissionsReady === true && checkPermission("knowledge_article", "read").allowed && checkPermission("knowledge_article", "write").allowed }
  useEffect(() => { articleMemberAuthority.current.mounted = true; return () => { articleMemberAuthority.current.mounted = false } }, [])
  const categoriesRead = moduleCollection(useKnowledgeCategories(orgId, initialCategories))
  const categories = categoriesRead.rows
  const foldersRead = moduleCollection(useDocumentFolders(orgId, initialFolders))
  const folders = foldersRead.rows
  const browserScopeReady = templateScopeReady && templatePermissionsReady === true &&
    typeof session.activeCompanyId === "number" && operatingCompanyId === BigInt(session.activeCompanyId)
  const canUploadDocument = browserScopeReady && documentsRead.state.status === "ready" &&
    foldersRead.state.status === "ready" && checkPermission("document", "create").allowed
  const canCreateDocumentFolder = browserScopeReady && foldersRead.state.status === "ready" &&
    checkPermission("document_folder", "create").allowed
  const canReadFolderTrash = browserScopeReady && checkPermission("document_folder", "read").allowed
  const deletedFolderCollection = moduleCollection(useDeletedDocumentFolders(orgId, operatingCompanyId, canReadFolderTrash))
  const deletedFoldersRead: typeof deletedFolderCollection = canReadFolderTrash ? deletedFolderCollection : {
    rows: [],
    state: { status: browserScopeReady ? "denied" : "loading" },
  }
  const canWriteFolders = browserScopeReady && foldersRead.state.status === "ready" && checkPermission("document_folder", "write").allowed
  const canTrashFolders = browserScopeReady && foldersRead.state.status === "ready" && checkPermission("document_folder", "delete").allowed
  const canMoveFiles = browserScopeReady && documentsRead.state.status === "ready" && checkPermission("document", "write").allowed
  const locationAuthority = useRef({ scopeKey: templateScopeKey, canWriteFolders, canTrashFolders, canMoveFiles, mounted: true, generation: 0 })
  if (locationAuthority.current.scopeKey !== templateScopeKey || locationAuthority.current.canWriteFolders !== canWriteFolders ||
    locationAuthority.current.canTrashFolders !== canTrashFolders || locationAuthority.current.canMoveFiles !== canMoveFiles) locationAuthority.current.generation++
  locationAuthority.current = { ...locationAuthority.current, scopeKey: templateScopeKey, canWriteFolders, canTrashFolders, canMoveFiles }
  useEffect(() => {
    locationAuthority.current.mounted = true
    return () => { locationAuthority.current.mounted = false; locationAuthority.current.generation++ }
  }, [])
  const locationGeneration = locationAuthority.current.generation
  const assertLocationCurrent = (kind: "moveFolder" | "restoreFolder" | "moveDocument" | "trashFolder") => {
    const current = locationAuthority.current
    const allowed = kind === "moveDocument" ? current.canMoveFiles : kind === "trashFolder" ? current.canTrashFolders : current.canWriteFolders
    if (!current.mounted || current.scopeKey !== templateScopeKey || current.generation !== locationGeneration || !allowed) {
      throw new Error(t("documents.fileManagement.scopeChanged", { defaultValue: "Your file workspace or permissions changed. Reopen this action." }))
    }
  }
  const locationMutation = useDocumentLocationMutation(orgId, operatingCompanyId, (action) => assertLocationCurrent(action.kind))
  const browserActionScope = useRef({ key: templateScopeKey, upload: false, createFolder: false })
  browserActionScope.current = { key: templateScopeKey, upload: canUploadDocument, createFolder: canCreateDocumentFolder }
  const retentionAuthority = useRetentionPurgeAuthority(
    templateScopeKey,
    browserScopeReady && canReadDiscard,
    browserScopeReady && checkPermission("document", "read").allowed && checkPermission("document", "admin").allowed,
    t("documents.retentionPreview.scopeChanged", { defaultValue: "Your company or document permissions changed. Reopen the purge preview." }),
  )
  const assertBrowserAction = (action: "upload" | "createFolder") => {
    const current = browserActionScope.current
    if (current.key !== templateScopeKey || !current[action]) {
      throw new Error("Your company or document permissions changed. Try again in the current workspace.")
    }
  }
  const processingJobsRead = moduleCollection(useAiDocumentProcessingJobs(orgId, initialProcessingJobs))
  const processingJobs = processingJobsRead.rows
  const aiInsightsRead = moduleCollection(useAiInsightsForOrg(orgId, initialAiInsights))
  const aiInsights = aiInsightsRead.rows
  const canReadTemplates = templateScopeReady && templatePermissionsReady && checkPermission("document_template", "read").allowed
  const templatesQuery = useDocumentTemplates(
    organizationId,
    canReadTemplates,
    templateScope,
  )
  const templateDataState: ModuleDataState = !templateScopeReady || !templatePermissionsReady
    ? { status: "loading" }
    : !canReadTemplates ? { status: "denied", message: t("documents.designer.readDenied", { defaultValue: "You do not have access to this template library." }) }
      : moduleQueryState({ ...templatesQuery, isLoading: templatesQuery.isPending })
  const documentTemplates = canReadTemplates && canUseModuleData(templateDataState) ? templatesQuery.data ?? [] : []
  const templateActionScope = useRef({ key: templateScopeKey, ready: false, create: false, write: false })
  templateActionScope.current = {
    key: templateScopeKey,
    ready: canReadTemplates === true && canUseModuleData(templateDataState) && typeof session.activeCompanyId === "number",
    create: templatePermissionsReady === true && checkPermission("document_template", "create").allowed === true,
    write: templatePermissionsReady === true && checkPermission("document_template", "write").allowed === true,
  }
  const mailTemplatesRead = moduleCollection(useMailTemplates(organizationId))
  const mailTemplates = mailTemplatesRead.rows
  const { data: aiAgents = [] } = useAiAgents(organizationId, organizationId > 0)

  const updateDocument = useUpdateDocument(orgId)
  const deleteDocument = useDeleteDocument(orgId)
  const restoreDocument = useRestoreDocument(orgId)
  const lockDocument = useLockDocument(orgId)
  const unlockDocument = useUnlockDocument(orgId)
  const recordDocumentView = useRecordDocumentView(orgId)
  const ingestDocumentEvidence = useIngestDocumentEvidence(orgId)
  const uploadReceipts = useManagedDocumentUpload(orgId, operatingCompanyId, {
    enabled: browserScopeReady && documentsRead.state.status === "ready" && foldersRead.state.status === "ready",
    contextKey: templateScopeKey,
  })
  const setDocumentRetention = useSetDocumentRetention(orgId)
  const purgeExpiredDocuments = usePurgeExpiredDocuments(orgId, () => retentionAuthority.mayDispatch(0))
  const applyDocumentLegalHold = useApplyDocumentLegalHold(orgId)
  const updateDocumentPresence = useUpdateDocumentPresence(orgId)
  const createKnowledgeArticle = useCreateKnowledgeArticle(orgId, operatingCompanyId)
  const updateKnowledgeArticle = useUpdateKnowledgeArticle(orgId, operatingCompanyId)
  const deleteKnowledgeArticle = useDeleteKnowledgeArticle(orgId)
  const lockKnowledgeArticle = useLockKnowledgeArticle(orgId)
  const unlockKnowledgeArticle = useUnlockKnowledgeArticle(orgId)
  const setArticlePublished = useSetArticlePublished(orgId, operatingCompanyId)
  const addArticleMember = useAddArticleMember(orgId)
  const removeArticleMember = useRemoveArticleMember(orgId)
  const updateKnowledgeCategory = useUpdateKnowledgeCategory(orgId)
  const deleteKnowledgeCategory = useDeleteKnowledgeCategory(orgId)
  const scheduleRetentionPurge = useScheduleDocumentRetentionPurge(orgId, () => retentionAuthority.mayDispatch(1))
  const { askForm, cancelForm, formDialog } = useFormDialog()
  const { confirm: confirmDialog, dismiss: dismissConfirm, dialog: confirmDialogNode } = useConfirmDialog()
  useEffect(() => { dismissConfirm(); cancelForm() }, [templateScopeKey, dismissConfirm, cancelForm])
  const createKnowledgeCategory = useCreateKnowledgeCategory(orgId, operatingCompanyId)
  const createDocumentFolder = useCreateDocumentFolder(orgId)
  const updateDocumentFolder = useUpdateDocumentFolder(orgId)
  const updateDocumentTemplate = useUpdateDocumentTemplate(organizationId, templateScope)
  const createMailTemplate = useCreateMailTemplate(organizationId)
  const createProcessingJob = useCreateDocumentProcessingJob(orgId, operatingCompanyId)
  const completeProcessingJob = useCompleteDocumentProcessingJob(orgId)
  const approveProcessingJob = useApproveDocumentProcessingJob(orgId)
  const acknowledgeInsight = useAcknowledgeInsight(orgId)
  const csvImports = useDocumentsCsvImportMutations(orgId)
  const mailTemplateFormConfig = useMemo(() => newMailTemplateForm(t), [t])
  const articleMemberFormConfig = useMemo<FormConfig>(() => {
    const base = addArticleMemberForm(t)
    return { ...base, description: articlePeople.status !== "ready"
      ? t("peoplePicker.unavailable", { defaultValue: "Named active people could not be verified. Check organization people access and retry." })
      : t("peoplePicker.hint", { defaultValue: "Choose named active members. Access and membership are checked again before saving." }),
      sections: base.sections.map((section) => ({ ...section, fields: section.fields.map((field) => field.name === "member"
        ? { id: field.id, name: field.name, type: "select" as const, searchable: true, required: true, width: field.width, label: t("peoplePicker.member", { defaultValue: "Organization member" }), options: articlePeople.options }
        : field) })) }
  }, [t, articlePeople.status, articlePeople.options])

  /** Run one command from a dialog; the reducer re-validates, so failures surface as an error toast. */
  const runKnowledgeCommand = async (title: string, work: () => Promise<unknown>, doneTitle?: string) => {
    try {
      await work()
      showWorkflowToast({
        kind: "success",
        title: doneTitle ?? t("documents.knowledgeActions.done", { defaultValue: "{{action}} completed", action: title }),
      })
    } catch (error) {
      showWorkflowToast({
        kind: "error",
        title: t("documents.knowledgeActions.failed", { defaultValue: "{{action}} failed", action: title }),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const knowledgeInputError = (title: string, description: string) =>
    showWorkflowToast({
      kind: "error",
      title: t("documents.knowledgeActions.failed", { defaultValue: "{{action}} failed", action: title }),
      description,
    })

  const editCategoryAction: EntityAction = {
    id: "edit-kb-category",
    label: t("documents.knowledgeActions.editCategory", { defaultValue: "Edit category" }),
    requiresSelection: true,
    permission: { resource: "knowledge_article_category", action: "write" },
    onClick: async (rows) => {
      const row = rows[0]
      if (!row) return
      const title = t("documents.knowledgeActions.editCategory", { defaultValue: "Edit category" })
      const values = await askForm({
        title,
        fields: [
          { id: "name", name: "name", label: t("documents.forms.newCategory.fields.name"), type: "text", required: true, defaultValue: String(row.name ?? "") },
          { id: "description", name: "description", label: t("documents.forms.newCategory.fields.description"), type: "textarea", defaultValue: String(row.description ?? "") },
          { id: "sequence", name: "sequence", label: t("documents.forms.newCategory.fields.sequence"), type: "number", min: 0, defaultValue: row.sequence != null ? Number(row.sequence) : 10, width: "1/2" },
          { id: "color", name: "color", label: t("documents.forms.newCategory.fields.color"), type: "number", min: 0, max: 11, defaultValue: row.color != null ? Number(row.color) : undefined, width: "1/2" },
        ],
      })
      if (values == null) return
      const params = toKnowledgeCategoryUpdateBody(values)
      if (params == null) {
        knowledgeInputError(
          title,
          t("documents.knowledgeActions.categoryInvalid", {
            defaultValue: "Enter a name, a colour from 0 to 11 and a whole-number sequence.",
          }),
        )
        return
      }
      await runKnowledgeCommand(title, () =>
        updateKnowledgeCategory.mutateAsync({ categoryId: row.id as string | number, params }),
      )
    },
  }

  const deleteCategoryAction: EntityAction = {
    id: "delete-kb-category",
    label: t("documents.knowledgeActions.deleteCategory", { defaultValue: "Delete category" }),
    variant: "destructive",
    requiresSelection: true,
    permission: { resource: "knowledge_article_category", action: "delete" },
    // The reducer refuses a category that still has articles, so the action stays disabled for one.
    isApplicable: (rows) => rows.every((row) => canDeleteKnowledgeCategory(row)),
    confirm: {
      title: t("documents.knowledgeActions.deleteCategory", { defaultValue: "Delete category" }),
      description: t("documents.knowledgeActions.deleteCategoryConfirm", {
        defaultValue: "Delete this category? Only categories without articles can be deleted, so move or delete their articles first.",
      }),
      confirmLabel: t("common.delete", { defaultValue: "Delete" }),
      cancelLabel: t("common.cancel", { defaultValue: "Cancel" }),
    },
    successMessage: t("common.actionCompleted", {
      action: t("documents.knowledgeActions.deleteCategory", { defaultValue: "Delete category" }),
    }),
    onClick: async (rows) => {
      const row = rows[0]
      if (!row) return
      await deleteKnowledgeCategory.mutateAsync(row.id as string | number)
    },
  }

  const removeMemberAction: EntityAction = {
    id: "remove-article-member",
    label: t("documents.knowledgeActions.removeMember", { defaultValue: "Remove member" }),
    requiresSelection: true,
    permission: { resource: "knowledge_article", action: "write" },
    isApplicable: (rows) => rows.every((row) => canRemoveArticleMember(row)),
    onClick: async (rows) => {
      const row = rows[0]
      if (!row) return
      const title = t("documents.knowledgeActions.removeMember", { defaultValue: "Remove member" })
      const membership = articleMemberOptions(row, organizationId, articlePeople.status === "ready" ? articlePeople.options : [])
      if (!articleMemberAuthority.current.allowed || membership.status !== "ready" || membership.options.length === 0) {
        knowledgeInputError(title, t("peoplePicker.articleMembersUnavailable", { defaultValue: "This article's current member list is empty, unavailable or restricted. Refresh the article or ask an administrator before removing a member." }))
        return
      }
      const values = await askForm({
        title,
        description: t("peoplePicker.articleRemovalHint", { defaultValue: "Choose an existing article member, including a person who has left the organization. Exact member identities distinguish unavailable or same-named profiles. Membership is checked again before removal." }),
        fields: [
          {
            id: "member",
            name: "member",
            label: t("peoplePicker.articleMember", { defaultValue: "Existing article member" }),
            type: "select",
            searchable: true,
            options: membership.options,
            required: true,
          },
        ],
      })
      if (values == null) return
      await runKnowledgeCommand(title, async () => {
        const requireAuthority = () => {
          const current = articleMemberAuthority.current
          if (!current.mounted || current.scopeKey !== templateScopeKey || !current.allowed) throw new Error(t("peoplePicker.articleAccessChanged", { defaultValue: "Your article access changed. Reopen the article before removing a member." }))
        }
        requireAuthority()
        const refreshed = await articlesQuery.refetch()
        requireAuthority()
        const member = !refreshed.isError && refreshed.data ? currentArticleMember(refreshed.data, String(row.id), organizationId, values.member) : null
        if (!member) throw new Error(t("peoplePicker.articleMemberChanged", { defaultValue: "The exact article membership could not be verified. Refresh the article and review its current members before retrying." }))
        return removeArticleMember.mutateAsync({ articleId: row.id as string | number, member })
      })
    },
  }

  const reviewRetentionPurge = (delaySeconds: number): Promise<RetentionPreview | null> => reviewRetentionPurgeScope(retentionAuthority, delaySeconds, {
    read: () => readRetentionPreview(orgId, delaySeconds),
    validate: (preview) => {
      if (!preview.canProceed) throw new Error(t("documents.retentionPreview.hidden", { defaultValue: "{{count}} affected documents cannot be reviewed with your current document access. The organization-wide purge is blocked.", count: preview.unreviewableCount }))
      if (preview.documents.length === 0) throw new Error(t("documents.retentionPreview.empty", { defaultValue: "No reviewable documents are currently eligible for this purge. No purge was requested." }))
    },
    confirm: (preview) => confirmDialog({
      title: t("documents.retentionPreview.title", { defaultValue: "Review documents before permanent purge" }),
      confirmLabel: delaySeconds === 0 ? t("documents.retentionPreview.purge", { defaultValue: "Permanently purge" }) : t("documents.retentionPreview.schedule", { defaultValue: "Schedule purge" }),
      description: <span className="block space-y-3">
        <span className="block">{t("documents.retentionPreview.orgScope", { defaultValue: "This removes eligible document records across the organization. Stored files require separate verified cleanup." })}</span>
        <span className="block">{t("documents.retentionPreview.held", { defaultValue: "{{count}} documents are excluded by active legal holds.", count: preview.heldCount })}</span>
        {delaySeconds > 0 ? <span className="block">{t("documents.retentionPreview.delayed", { defaultValue: "Scheduled in {{seconds}} seconds. This preview includes documents whose retention expires by that time. Eligibility and legal holds are checked again when the job runs; the final set can change.", seconds: delaySeconds })}</span> : null}
        <span role="list" className="block max-h-64 space-y-2 overflow-y-auto">{preview.documents.map((document) => <span role="listitem" key={document.id} className="block break-words rounded-md border border-divider p-2">{document.name} · #{document.id}{document.companyId ? ` · ${t("documents.retentionPreview.company", { defaultValue: "Company" })} #${document.companyId}` : ""}</span>)}</span>
        <span className="block">{t("documents.retentionPreview.finalCheck", { defaultValue: "The scope is refreshed before requesting the purge. Purged documents cannot be restored." })}</span>
      </span>,
    })
  })

  const retentionPurgeAction: EntityAction = {
    id: "run-retention-purge",
    label: t("documents.knowledgeActions.retentionPurge", { defaultValue: "Run retention purge" }),
    requiresSelection: false,
    permission: { resource: "document", action: "admin" },
    onClick: async () => {
      const title = t("documents.knowledgeActions.retentionPurge", { defaultValue: "Run retention purge" })
      const values = await askForm({
        title,
        description: t("documents.knowledgeActions.retentionPurgeHint", {
          defaultValue: "After the delay, remove discarded records whose retention period has ended. Stored files require separate verified cleanup.",
        }),
        fields: [
          {
            id: "delaySeconds",
            name: "delaySeconds",
            label: t("documents.knowledgeActions.delaySeconds", { defaultValue: "Delay (seconds)" }),
            type: "number",
            required: true,
            min: 1,
            defaultValue: 60,
          },
        ],
      })
      if (values == null) return
      const delaySeconds = parseRetentionDelaySeconds(values.delaySeconds)
      if (delaySeconds == null) {
        knowledgeInputError(title, t("documents.knowledgeActions.delayInvalid", { defaultValue: "Enter a whole number of seconds, 1 or more." }))
        return
      }
      if (!(await reviewRetentionPurge(delaySeconds))) return
      await runKnowledgeCommand(
        title,
        () => { retentionAuthority.assertCurrent(delaySeconds); return scheduleRetentionPurge.mutateAsync({ delaySeconds }) },
        t("documents.knowledgeActions.retentionPurgeScheduled", {
          defaultValue: "Retention purge scheduled in {{seconds}} seconds",
          seconds: delaySeconds,
        }),
      )
    },
  }

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    if (csvKind === "knowledge_category") {
      return csvImportForm(t, t("documents.csvImport.categoryTitle"))
    }
    return csvImportForm(t, t("documents.csvImport.articleTitle"))
  }, [csvKind, t])

  const completeFormConfig = useMemo(() => completeDocumentProcessingJobForm(t), [t])
  const acknowledgeFormConfig = useMemo(() => acknowledgeDocumentInsightForm(t), [t])

  const folderSelectOptions = useMemo(
    () => documentFolderRowsToSelectOptions(folders as Record<string, unknown>[]),
    [folders],
  )

  const openLocationDialog = (kind: "moveFolder" | "restoreFolder" | "moveDocument", row: EntityRow) => {
    assertLocationCurrent(kind)
    const parent = kind === "moveDocument" ? row.folderId : row.parentId
    setLocationError(null)
    setLocationDialog({ scopeKey: templateScopeKey, kind, id: String(row.id), name: String(row.name ?? ""), parentId: parent == null ? parent : String(parent) })
  }
  const locationOptions = documentFolderDestinations(folders, locationDialog?.kind === "moveDocument" ? undefined : locationDialog?.id)
  const locationForm: FormConfig = {
    id: "document-location",
    title: locationDialog?.kind === "restoreFolder"
      ? t("documents.fileManagement.restoreFolder", { defaultValue: "Restore folder" })
      : locationDialog?.kind === "moveDocument"
        ? t("documents.fileManagement.moveFile", { defaultValue: "Move file" })
        : t("documents.fileManagement.moveFolder", { defaultValue: "Move folder" }),
    description: locationDialog?.name,
    submitLabel: locationDialog?.kind === "restoreFolder" ? t("common.restore", { defaultValue: "Restore" }) : t("documents.fileManagement.move", { defaultValue: "Move" }),
    sections: [{ id: "destination", fields: [{
      id: "destination", name: "destination", type: "select", required: true,
      label: t("documents.fileManagement.destination", { defaultValue: "Destination" }),
      defaultValue: locationDialog?.parentId === null ? "__root__" : locationOptions.some((option) => option.value === locationDialog?.parentId) ? locationDialog?.parentId : undefined,
      options: [{ value: "__root__", label: t("documents.fileManagement.root", { defaultValue: "Root folder" }) }, ...locationOptions],
    }] }],
  }
  const openFolderEditor = (row: EntityRow) => {
    assertLocationCurrent("moveFolder")
    const form = editDocumentFolderForm(t, row)
    setDocumentRowAction({ action: "updateFolder", row, scopeKey: templateScopeKey, form: { ...form, sections: form.sections.map((section) => ({ ...section, fields: section.fields.filter((field) => field.name !== "parentId") })) } })
  }
  const trashFolder = async (row: EntityRow) => {
    assertLocationCurrent("trashFolder")
    const confirmed = await confirmDialog({
      title: t("documents.fileManagement.trashFolder", { defaultValue: "Move folder to trash?" }),
      description: t("documents.fileManagement.trashDescription", { defaultValue: "This folder and its contents will be hidden until the folder is restored. Existing file versions are retained." }),
      confirmLabel: t("documents.fileManagement.trash", { defaultValue: "Move to trash" }),
      cancelLabel: t("common.cancel", { defaultValue: "Cancel" }),
    })
    if (!confirmed) return
    assertLocationCurrent("trashFolder")
    await locationMutation.mutateAsync({ kind: "trashFolder", id: String(row.id) })
  }

  const categorySelectOptions = useMemo(
    () => knowledgeCategoryRowsToSelectOptions(categories as Record<string, unknown>[]),
    [categories],
  )

  const articleSelectOptions = useMemo(
    () => knowledgeArticleRowsToSelectOptions(articles as Record<string, unknown>[]),
    [articles],
  )

  const aiAgentSelectOptions = useMemo(
    () => aiAgentRowsToSelectOptions(aiAgents as Record<string, unknown>[]),
    [aiAgents],
  )

  const documentFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newDocumentForm(t), {
        folderId: folderSelectOptions,
      }),
    [t, folderSelectOptions],
  )

  const knowledgeArticleFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newKnowledgeArticleForm(t), {
        parentId: articleSelectOptions,
        categoryId: categorySelectOptions,
      }),
    [t, articleSelectOptions, categorySelectOptions],
  )

  const knowledgeCategoryFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newKnowledgeCategoryForm(t), {
        parentId: categorySelectOptions,
      }),
    [t, categorySelectOptions],
  )

  const documentFolderFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newDocumentFolderForm(t), {
        parentId: folderSelectOptions,
      }),
    [t, folderSelectOptions],
  )

  const { data: documentVersions = [] } = useDocumentVersions(orgId)
  const { data: dataClassifications } = useDataClassifications(organizationId, documentRowAction?.action === "setRetention")
  const processingJobFormConfig = useMemo(
    () =>
      withLinkedPickers(
        mergeSelectOptionsForFields(newDocumentProcessingJobForm(t), {
          aiAgentId: aiAgentSelectOptions,
        }),
        {
          documentId: recordOptions(documents as unknown as Record<string, unknown>[], (row) => row.name),
          documentVersionId: recordOptions(documentVersions, (row) => {
            const name = documents.find((document) => String(document.id) === String(row.documentId))?.name
            return [name, row.versionNumber == null ? null : `v${String(row.versionNumber)}`].filter(Boolean).join(" · ")
          }),
        },
      ),
    [t, aiAgentSelectOptions, documents, documentVersions],
  )

  const liveSections = useMemo(() => {
    const shared = documents.filter((d) => d.isShared).length
    const favorites = documents.filter((d) => d.isFavorite).length
    const published = articles.filter((a) => a.isPublished).length

    return mapDashboardWidgets(moduleConfig, (w) => {
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                { label: "Total Documents", value: String(documents.length), icon: "FileText" },
                { label: "Shared", value: String(shared), icon: "Share2" },
                { label: "Favorites", value: String(favorites), icon: "Star" },
                { label: "Published Articles", value: String(published), icon: "BookOpen" },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            upload_document: () => setQuickActionForm({ form: documentFormConfig, action: "uploadDocument" }),
            new_article: () => setQuickActionForm({ form: knowledgeArticleFormConfig, action: "createArticle" }),
            create_article: () => setQuickActionForm({ form: knowledgeArticleFormConfig, action: "createArticle" }),
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
            },
          }
        }
        return w
          })
  }, [documents, articles, moduleConfig, t, documentFormConfig, knowledgeArticleFormConfig])

  const templateDesignerActions = useMemo<EntityAction[]>(() => {
    const companyId = session.activeCompanyId
    if (!templateScopeReady || typeof companyId !== "number" || !templatePermissionsReady || !canReadTemplates || !canUseModuleData(templateDataState)) return []
    // Confirmation dialogs may retain an old action closure across a company
    // switch. Re-check the live scope and permission before dispatching it.
    const assertAction = (action: "create" | "write") => {
      const current = templateActionScope.current
      if (current.key !== templateScopeKey || !current.ready || !current[action]) throw new Error(t("documents.designer.actionScopeChanged", { defaultValue: "Your company or template permissions changed. Select the template again." }))
    }
    const sourceFor = (rows: EntityRow[]) => {
      const row = rows.length === 1 ? documentTemplates.find((item) => String(item.id) === String(rows[0]?.id)) : undefined
      return row ? customizableDocumentTemplate(row, organizationId, companyId) : null
    }
    const openExisting = (rows: EntityRow[], mode: "edit" | "duplicate") => {
      assertAction(mode === "edit" ? "write" : "create")
      const source = sourceFor(rows)
      if (!source) throw new Error(t("documents.designer.selectSupported", { defaultValue: "Select a template created with the visual designer." }))
      setDocumentToolbarError(null)
      setTemplateDesigner({ scopeKey: templateScopeKey, mode, template: source })
    }
    return [
      {
        id: "design-document-template",
        label: t("documents.designer.createAction", { defaultValue: "New template" }),
        variant: "default",
        permission: { resource: "document_template", action: "create" },
        onClick: () => {
          assertAction("create")
          setDocumentToolbarError(null)
          setTemplateDesigner({ scopeKey: templateScopeKey, mode: "create" })
        },
      },
      {
        id: "edit-document-template",
        label: t("documents.designer.editAction", { defaultValue: "Edit template" }),
        requiresSelection: true,
        selection: "single",
        permission: { resource: "document_template", action: "write" },
        isApplicable: (rows) => Boolean(sourceFor(rows)),
        onClick: (rows) => openExisting(rows, "edit"),
      },
      {
        id: "duplicate-document-template",
        label: t("documents.designer.copyAction", { defaultValue: "Duplicate template" }),
        requiresSelection: true,
        selection: "single",
        permission: { resource: "document_template", action: "create" },
        isApplicable: (rows) => Boolean(sourceFor(rows)),
        onClick: (rows) => openExisting(rows, "duplicate"),
      },
      ...([false, true] as const).map((active): EntityAction => ({
        id: active ? "reactivate-document-template" : "deactivate-document-template",
        label: active ? t("documents.designer.reactivate", { defaultValue: "Reactivate" }) : t("documents.designer.deactivate", { defaultValue: "Deactivate" }),
        requiresSelection: true,
        selection: "single",
        permission: { resource: "document_template", action: "write" },
        isApplicable: (rows) => {
          const source = sourceFor(rows)
          return Boolean(source && (source.row.isActive ?? source.row.is_active ?? false) !== active)
        },
        confirm: active ? undefined : {
          title: t("documents.designer.deactivateTitle", { defaultValue: "Deactivate this template?" }),
          description: t("documents.designer.deactivateDescription", { defaultValue: "It will no longer appear in text fields or be available for new document output. Existing content stays unchanged, and you can reactivate it later." }),
          confirmLabel: t("documents.designer.deactivate", { defaultValue: "Deactivate" }),
          cancelLabel: t("common.cancel", { defaultValue: "Cancel" }),
        },
        successMessage: active ? t("documents.designer.reactivated", { defaultValue: "Template reactivated" }) : t("documents.designer.deactivated", { defaultValue: "Template deactivated" }),
        onClick: async (rows) => {
          assertAction("write")
          const source = sourceFor(rows)
          if (!source) throw new Error(t("documents.designer.selectSupported", { defaultValue: "Select a template created with the visual designer." }))
          const sourceCompany = source.row.companyId !== undefined ? source.row.companyId : source.row.company_id
          if (sourceCompany === undefined) throw new Error(t("documents.designer.scopeError", { defaultValue: "This template is no longer available in the current company." }))
          await updateDocumentTemplate.mutateAsync({ templateId: source.row.id, companyId: sourceCompany, params: { isActive: active } })
        },
      })),
    ]
  }, [session.activeCompanyId, templateScopeReady, templatePermissionsReady, canReadTemplates, templateDataState.status, t, checkPermission, templateScopeKey, documentTemplates, organizationId, updateDocumentTemplate])

  const config = useMemo(
    () => ({
      ...moduleConfig,
      tabs: withDashboardSections(moduleConfig, liveSections).tabs.map((baseTab) => {
        const tab = baseTab.entityConfig
          ? { ...baseTab, entityConfig: withDocumentsTablePresentation(baseTab.entityConfig, t) }
          : baseTab
        if (tab.id === "documents" && tab.entityConfig) {
          // Selection-on-click is forced explicitly: `selectionToggleOnRowClick`
          // (EntityTable) defaults to false, so a row click would otherwise
          // never set `data-state="selected"` for the lock actions below.
          return {
            ...tab,
            recordSheet: {
              titleKey: "name",
              auditTableName: "document",
              discussion: {},
              openHref: documentRecordHref,
              detailConfig: {
                mode: "detail" as const,
                sections: [
                  {
                    id: "document",
                    fields: [
                      { key: "fileName", width: "full" as const, label: t("documents.documents.columns.fileName"),
                        render: (_value: unknown, row: EntityRow) => <FileIdentity {...documentFileIdentity(row)} showTitle={false} /> },
                      { key: "resName", label: t("documents.documents.columns.resName", { defaultValue: "Attached to" }),
                        render: (_value: unknown, row: EntityRow) => documentAttachmentLabel(row, t) },
                      { key: "description", width: "full" as const, type: "markdown" as const, label: t("documents.documents.columns.description", { defaultValue: "Description" }) },
                    ],
                  },
                ],
              },
            },
            entityConfig: withInlineEdits(
              withTableActions(
              tab.entityConfig,
              [
                {
                  id: "preview-document",
                  label: t("documents.viewer.open", { defaultValue: "Preview file" }),
                  requiresSelection: true,
                  selection: "single",
                  permission: { resource: "document", action: "read" },
                  onClick: (rows) => { if (rows[0]) setViewer({ scopeKey: templateScopeKey, documentId: String(rows[0].id) }) },
                },
                {
                  id: "move-document",
                  label: t("documents.fileManagement.move", { defaultValue: "Move" }),
                  requiresSelection: true,
                  selection: "single",
                  permission: { resource: "document", action: "write" },
                  onClick: (rows) => { if (rows[0]) openLocationDialog("moveDocument", rows[0]) },
                },
                {
                  id: "lock-document",
                  label: "Lock",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every((row) => !(row.isLocked === true)),
                  successMessage: t("common.actionCompleted", { action: "Lock" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await lockDocument.mutateAsync(row.id as string | number)
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "unlock-document",
                  label: "Unlock",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every((row) => row.isLocked === true),
                  successMessage: t("common.actionCompleted", { action: "Unlock" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await unlockDocument.mutateAsync(row.id as string | number)
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "upload-document-version",
                  label: "Upload version",
                  requiresSelection: true,
                  onClick: (rows) => {
                    if (rows.length !== 1) return
                    setDocumentRowAction({
                      action: "uploadVersion",
                      row: rows[0],
                      form: uploadDocumentVersionForm(t),
                    })
                  },
                },
                {
                  id: "set-document-retention",
                  label: "Set retention",
                  requiresSelection: true,
                  onClick: (rows) => {
                    if (rows.length !== 1) return
                    setDocumentRowAction({
                      action: "setRetention",
                      row: rows[0],
                      form: setDocumentRetentionForm(t),
                    })
                  },
                },
              ],
              true,
            ),
              {
                name: {
                  kind: "text",
                  canEdit: (row) => !truthyRowBool(row.isDeleted) && !truthyRowBool(row.isLocked),
                  save: async (row, value) => {
                    const name = String(value)
                    if (!name) throw new Error("A document needs a name")
                    await updateDocument.mutateAsync({
                      documentId: row.id as string | number,
                      params: { name },
                    })
                  },
                },
              },
            ),
          }
        }
        if (tab.id === "knowledge-base" && tab.entityConfig) {
          const kbImportGroup = { id: "kb-import", label: t("common.importMenu", { defaultValue: "Import" }) }
          const kbManageGroup = { id: "kb-manage", label: "Manage" }
          return {
            ...tab,
            recordSheet: {
              titleKey: "name",
              detailConfig: {
                mode: "detail" as const,
                sections: [{ id: "article", fields: [
                  { key: "description", width: "full" as const, type: "markdown" as const, label: t("documents.knowledgeBase.columns.content", { defaultValue: "Article" }) },
                  { key: "isPublished", type: "boolean" as const, label: t("documents.knowledgeBase.columns.published", { defaultValue: "Published" }) },
                ] }],
              },
            },
            createForm: knowledgeArticleFormConfig,
            createPermission: { resource: "knowledge_article", action: "create" as const },
            entityConfig: withTableActions(
              tab.entityConfig,
              [
                {
                  id: "csv-kb-category",
                  toolbarGroup: kbImportGroup,
                  label: t("documents.toolbar.importCategoryCsv"),
                  onClick: (_rows) => setCsvKind("knowledge_category"),
                },
                {
                  id: "csv-kb-article",
                  toolbarGroup: kbImportGroup,
                  label: t("documents.toolbar.importArticleCsv"),
                  onClick: (_rows) => setCsvKind("knowledge_article"),
                },
                {
                  id: "edit-article",
                  label: "Edit",
                  variant: "default",
                  requiresSelection: true,
                  onClick: (rows) => {
                    if (rows.length !== 1) return
                    setDocumentRowAction({
                      action: "updateArticle",
                      row: rows[0],
                      form: editKnowledgeArticleForm(t, rows[0]),
                    })
                  },
                },
                {
                  id: "publish-article",
                  toolbarGroup: kbManageGroup,
                  label: "Publish",
                  requiresSelection: true,
                  selection: "multiple",
                  successMessage: t("common.actionCompleted", { action: "Publish" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await setArticlePublished.mutateAsync({
                          articleId: row.id as string | number,
                          params: { isPublished: true },
                        })
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "unpublish-article",
                  toolbarGroup: kbManageGroup,
                  label: "Unpublish",
                  requiresSelection: true,
                  selection: "multiple",
                  successMessage: t("common.actionCompleted", { action: "Unpublish" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await setArticlePublished.mutateAsync({
                          articleId: row.id as string | number,
                          params: { isPublished: false },
                        })
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "lock-article",
                  toolbarGroup: kbManageGroup,
                  label: "Lock",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every((row) => !(row.isLocked === true)),
                  successMessage: t("common.actionCompleted", { action: "Lock" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await lockKnowledgeArticle.mutateAsync(row.id as string | number)
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "unlock-article",
                  toolbarGroup: kbManageGroup,
                  label: "Unlock",
                  requiresSelection: true,
                  selection: "multiple",
                  successMessage: t("common.actionCompleted", { action: "Unlock" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await unlockKnowledgeArticle.mutateAsync(row.id as string | number)
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "add-article-member",
                  toolbarGroup: kbManageGroup,
                  label: "Add member",
                  requiresSelection: true,
                  onClick: (rows) => {
                    if (rows.length !== 1) return
                    setDocumentRowAction({
                      action: "addArticleMember",
                      row: rows[0],
                      form: articleMemberFormConfig,
                    })
                  },
                },
                { ...removeMemberAction, toolbarGroup: kbManageGroup },
                {
                  id: "delete-article",
                  toolbarGroup: kbManageGroup,
                  label: "Delete",
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) => rows.every((row) => !truthyRowBool(row.isLocked)),
                  successMessage: t("common.actionCompleted", { action: "Delete" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await deleteKnowledgeArticle.mutateAsync(row.id as string | number)
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
              ],
              false,
            ),
          }
        }
        if (tab.id === "knowledge-categories" && tab.entityConfig) {
          return {
            ...tab,
            createForm: knowledgeCategoryFormConfig,
            entityConfig: withTableActions(
              tab.entityConfig,
              [
                {
                  id: "csv-kb-category-tab",
                  label: t("documents.toolbar.importCategoryCsv"),
                  onClick: (_rows) => setCsvKind("knowledge_category"),
                },
                editCategoryAction,
                deleteCategoryAction,
              ],
              false,
            ),
          }
        }
        if (tab.id === "document-folders" && tab.entityConfig) {
          return {
            ...tab,
            createForm: documentFolderFormConfig,
            entityConfig: withTableActions(
              tab.entityConfig,
              [
                {
                  id: "edit-folder",
                  label: t("documents.fileManagement.editFolder", { defaultValue: "Edit folder" }),
                  requiresSelection: true,
                  selection: "single",
                  permission: { resource: "document_folder", action: "write" },
                  onClick: (rows) => { if (rows[0]) openFolderEditor(rows[0]) },
                },
                {
                  id: "move-folder",
                  label: t("documents.fileManagement.move", { defaultValue: "Move" }),
                  requiresSelection: true,
                  selection: "single",
                  permission: { resource: "document_folder", action: "write" },
                  onClick: (rows) => { if (rows[0]) openLocationDialog("moveFolder", rows[0]) },
                },
                {
                  id: "trash-folder",
                  label: t("documents.fileManagement.trash", { defaultValue: "Move to trash" }),
                  requiresSelection: true,
                  selection: "single",
                  permission: { resource: "document_folder", action: "delete" },
                  onClick: async (rows) => { if (rows[0]) await trashFolder(rows[0]) },
                },
              ],
              true,
            ),
          }
        }
        if (tab.id === "documents-recycle-bin" && tab.entityConfig) {
          const view = tab.entityConfig.view
          return {
            ...tab,
            label: t("documents.archive.discarded"),
            entityConfig: withTableActions(
              { ...tab.entityConfig, view: view.mode === "table" ? {
                ...view,
                columns: [...view.columns, {
                  key: "archive",
                  label: t("documents.archive.label"),
                  render: (_value: unknown, row: EntityRow) => String(row.companyId) === String(operatingCompanyId)
                    ? <DocumentArchiveDownload documentId={String(row.id)} companyId={operatingCompanyId} kind="discard" />
                    : null,
                }],
              } : view },
              [
                {
                  id: "restore-document",
                  label: t("common.restore", { defaultValue: "Restore" }),
                  permission: { resource: "document", action: "write" },
                  requiresSelection: true,
                  selection: "multiple",
                  successMessage: t("common.actionCompleted", { action: "Restore" }),
                  onClick: async (rows) => {
                    setDocumentToolbarError(null)
                    try {
                      for (const row of rows) {
                        await restoreDocument.mutateAsync(row.id as string | number)
                      }
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                {
                  id: "purge-expired",
                  label: "Purge expired",
                  requiresSelection: false,
                  permission: { resource: "document", action: "admin" },
                  successMessage: t("common.actionCompleted", { action: "Purge expired" }),
                  onClick: async () => {
                    setDocumentToolbarError(null)
                    try {
                      const reviewed = await reviewRetentionPurge(0)
                      if (!reviewed) return
                      retentionAuthority.assertCurrent(0)
                      await purgeExpiredDocuments.mutateAsync(reviewed.documents.map((document) => document.id))
                    } catch (e) {
                      setDocumentToolbarError(e instanceof Error ? e.message : String(e))
                      throw e
                    }
                  },
                },
                retentionPurgeAction,
              ],
              true,
            ),
          }
        }
        if (tab.id === "document-templates" && tab.entityConfig) {
          const entityConfig = withTableActions(tab.entityConfig, templateDesignerActions, true)
          return {
            ...tab,
            createForm: undefined,
            createAction: undefined,
            createLabel: undefined,
            entityConfig: entityConfig.view.mode === "table" ? {
              ...entityConfig,
              title: t("documents.designer.libraryTitle", { defaultValue: "Document templates" }),
              description: t("documents.designer.tableDescription", { defaultValue: "Reusable document layouts and text templates." }),
              view: {
                ...entityConfig.view,
                searchPlaceholder: t("documents.designer.searchPlaceholder", { defaultValue: "Search templates…" }),
                emptyState: {
                  title: t("documents.designer.emptyTitle", { defaultValue: "Create your first reusable template" }),
                  description: t("documents.designer.emptyDescription", { defaultValue: "Start with text for editor fields or design a quotation layout." }),
                  primaryActionId: "design-document-template",
                  learnHint: t("documents.designer.textHint", { defaultValue: "Insert active templates from the Templates menu in text fields." }),
                },
                filters: [{ key: "isActive", label: t("documents.designer.status", { defaultValue: "Status" }), type: "select" as const, options: [
                  { value: "true", label: t("common.active", { defaultValue: "Active" }) },
                  { value: "false", label: t("documents.designer.inactive", { defaultValue: "Inactive" }) },
                ] }],
                columns: entityConfig.view.columns.filter((column) => column.key !== "model" && column.key !== "isDefault").map((column) => column.key === "reportType" ? {
                  ...column,
                  label: t("documents.designer.kind", { defaultValue: "Template type" }),
                  render: (value: unknown) => value === "lumiere-rich-text-template-v1"
                    ? t("documents.designer.richText", { defaultValue: "Text for editor fields" })
                    : value === "lumiere-document-layout-v1"
                      ? t("documents.designer.document", { defaultValue: "Document layout" })
                      : t("documents.designer.legacyType", { defaultValue: "Legacy template" }),
                } : { ...column, label: column.key === "name" ? t("documents.documents.columns.name") : column.key === "isActive" ? t("common.active", { defaultValue: "Active" }) : column.label }),
              },
            } : entityConfig,
          }
        }
        if (tab.id === "mail-templates" && tab.entityConfig) {
          return {
            ...tab,
            createForm: mailTemplateFormConfig,
          }
        }
        if (tab.id === "document-processing" && tab.entityConfig) {
          return {
            ...tab,
            createForm: processingJobFormConfig,
            entityConfig: withTableActions(
              tab.entityConfig,
              [
                {
                  id: "complete-job",
                  label: t("documents.processing.actions.recordCompletion"),
                  requiresSelection: true,
                  onClick: (rows) => {
                    setProcessingToolbarError(null)
                    if (rows.length !== 1) {
                      setProcessingToolbarError(t("documents.processing.errors.selectOneJob"))
                      return
                    }
                    setCompleteSubmitError(null)
                    setCompleteModalRows(rows)
                  },
                },
                {
                  id: "approve-job",
                  label: t("documents.processing.actions.approve"),
                  requiresSelection: true,
                  selection: "multiple",
                  isApplicable: (rows) =>
                    rows.some(
                      (r) => formatStdbTaggedValue(r.status) === "Completed" && !truthyRowBool(r.isApproved),
                    ),
                  onClick: async (rows) => {
                    setProcessingToolbarError(null)
                    const eligible = rows.filter(
                      (r) =>
                        formatStdbTaggedValue(r.status) === "Completed" &&
                        !truthyRowBool(r.isApproved),
                    )
                    if (eligible.length === 0) {
                      setProcessingToolbarError(t("documents.processing.errors.noneApprovable"))
                      return
                    }
                    try {
                      for (const row of eligible) {
                        await approveProcessingJob.mutateAsync(row)
                      }
                    } catch (e) {
                      setProcessingToolbarError(e instanceof Error ? e.message : String(e))
                    }
                  },
                },
              ],
              true,
            ),
          }
        }
        if (tab.id === "document-insights" && tab.entityConfig) {
          return {
            ...tab,
            entityConfig: withTableActions(
              tab.entityConfig,
              [
                {
                  id: "ack-insight",
                  label: t("documents.insights.actions.acknowledge"),
                  requiresSelection: true,
                  selection: "multiple",
                  onClick: (rows) => {
                    setProcessingToolbarError(null)
                    const eligible = rows.filter(
                      (r) => !truthyRowBool(r.isAcknowledged) && !truthyRowBool(r.dismissed),
                    )
                    if (eligible.length === 0) {
                      setProcessingToolbarError(t("documents.insights.errors.noneAcknowledgable"))
                      return
                    }
                    setAckSubmitError(null)
                    setAckModalRows(eligible)
                  },
                },
                {
                  id: "ask-ai",
                  label: "Ask AI",
                  onClick: (rows) => {
                    const selection = rows[0]
                      ? buildEntitySelection({
                          activeTab: "document-insights",
                          entityType: "document_insight",
                          row: rows[0],
                        })
                      : {
                          activeTab: "document-insights",
                          entityType: "document_insight",
                          selectionSummary: "Document insights",
                        }
                    openErpAiChat({ selection })
                  },
                },
              ],
              true,
            ),
          }
        }
        return tab
      }),
    }),
    [
      liveSections,
      operatingCompanyId,
      templateScopeKey,
      locationGeneration,
      canWriteFolders,
      canTrashFolders,
      canMoveFiles,
      moduleConfig,
      t,
      approveProcessingJob,
      deleteDocument,
      lockDocument,
      recordDocumentView,
      unlockDocument,
      ingestDocumentEvidence,
      setDocumentRetention,
      purgeExpiredDocuments,
      applyDocumentLegalHold,
      updateDocumentPresence,
      restoreDocument,
      openErpAiChat,
      documentFormConfig,
      knowledgeArticleFormConfig,
      knowledgeCategoryFormConfig,
      documentFolderFormConfig,
      mailTemplateFormConfig,
      templateDesignerActions,
      processingJobFormConfig,
      folders,
    ],
  )

  const folderTableConfig = config.tabs.find((tab) => tab.id === "document-folders")?.entityConfig
  const folderTrashTab = folderTableConfig ? {
    id: "document-folders-trash",
    label: t("documents.fileManagement.folderTrash", { defaultValue: "Folder trash" }),
    type: "entity" as const,
    entityConfig: withTableActions({ ...folderTableConfig,
      id: "document-folders-trash-table",
      title: t("documents.fileManagement.folderTrash", { defaultValue: "Folder trash" }),
      description: t("documents.fileManagement.restoreDescription", { defaultValue: "Restore a folder to make its retained files available again. Choose its original location or another permitted destination." }),
    }, [{
      id: "restore-folder",
      label: t("common.restore", { defaultValue: "Restore" }),
      requiresSelection: true,
      selection: "single",
      permission: { resource: "document_folder", action: "write" },
      onClick: (rows) => { if (rows[0]) openLocationDialog("restoreFolder", rows[0]) },
    }], true),
  } : null

  const data = useMemo(
    () => ({
      documents: documents as unknown as Record<string, unknown>[],
      "knowledge-base": articles as unknown as Record<string, unknown>[],
      "knowledge-categories": categories as unknown as Record<string, unknown>[],
      "document-folders": folders as unknown as Record<string, unknown>[],
      "document-folders-trash": deletedFoldersRead.rows,
      "documents-recycle-bin": deletedDocuments as unknown as Record<string, unknown>[],
      "document-templates": documentTemplates as unknown as Record<string, unknown>[],
      "mail-templates": mailTemplates as unknown as Record<string, unknown>[],
      "document-processing": processingJobs as unknown as Record<string, unknown>[],
      "document-insights": aiInsights as unknown as Record<string, unknown>[],
    }),
    [
      documents,
      deletedDocuments,
      deletedFoldersRead.rows,
      articles,
      categories,
      folders,
      documentTemplates,
      mailTemplates,
      processingJobs,
      aiInsights,
    ],
  )

  const dataState = {
    dashboard: mergeModuleStates([documentsRead.state, articlesRead.state]),
    documents: documentsRead.state,
    "knowledge-base": articlesRead.state,
    "knowledge-categories": categoriesRead.state,
    "document-folders": foldersRead.state,
    "document-folders-trash": deletedFoldersRead.state,
    "documents-recycle-bin": deletedDocumentsRead.state,
    "document-templates": templateDataState,
    "mail-templates": mailTemplatesRead.state,
    "document-processing": processingJobsRead.state,
    "document-insights": aiInsightsRead.state,
  }
  type DocumentsTab = keyof typeof dataState
  const tabUsable = (tab: DocumentsTab | undefined) => tab == null || canUseModuleData(dataState[tab])
  const actionTabs: Record<string, DocumentsTab> = {
    createDocument: "documents", uploadDocument: "documents", createArticle: "knowledge-base",
    createKnowledgeCategory: "knowledge-categories", createDocumentFolder: "document-folders",
    createDocumentTemplate: "document-templates", createMailTemplate: "mail-templates",
    createDocumentProcessingJob: "document-processing",
  }
  const rowActionTabs: Record<NonNullable<DocumentRowAction>["action"], DocumentsTab> = {
    updateDocument: "documents", uploadVersion: "documents", setRetention: "documents",
    updateArticle: "knowledge-base", addArticleMember: "knowledge-base", updateFolder: "document-folders",
  }
  const quickActionUsable = quickActionForm == null || (tabUsable(actionTabs[quickActionForm.action]) &&
    (quickActionForm.action !== "createDocumentFolder" || canCreateDocumentFolder) &&
    (!["createDocument", "uploadDocument"].includes(quickActionForm.action) || canUploadDocument))
  const csvSourceState = csvKind == null ? undefined : dataState[csvKind === "knowledge_category" ? "knowledge-categories" : "knowledge-base"]
  const rowActionUsable = documentRowAction == null || (tabUsable(rowActionTabs[documentRowAction.action]) &&
    (documentRowAction.action !== "updateFolder" || (documentRowAction.scopeKey === templateScopeKey && canWriteFolders)))
  const processingUsable = tabUsable("document-processing")
  const insightsUsable = tabUsable("document-insights")
  // Prompted category/article/retention dialogs read rows from these collections.
  const promptsUsable = tabUsable("documents") && tabUsable("knowledge-base") && tabUsable("knowledge-categories")
  useEffect(() => {
    // Dialogs close when the collection their rows came from is denied or fails.
    if (!quickActionUsable) setQuickActionForm(null)
    if (!rowActionUsable) setDocumentRowAction(null)
    if (!processingUsable) setCompleteModalRows(null)
    if (!insightsUsable) setAckModalRows(null)
    if (!promptsUsable) cancelForm()
  }, [quickActionUsable, rowActionUsable, processingUsable, insightsUsable, promptsUsable, cancelForm])
  /** Stores the bytes, registers the document, then queues its evidence ingestion. */
  const uploadAndRegisterDocument = async (file: File, formData: DocumentUploadFields) => {
    assertBrowserAction("upload")
    const folderId = optionalBigIntU64(formData.folderId)
    const folderResidency =
      folderId != null
        ? folders.find((f) => String(f.id) === String(folderId))?.residencyRegion
        : undefined
    const residency =
      (typeof formData.residencyRegion === "string" && formData.residencyRegion.trim()) ||
      (typeof folderResidency === "string" ? folderResidency : undefined) ||
      undefined
    // Validate and freeze the user's registration choices before storing bytes.
    const params = toCreateDocumentParams({
      ...formData,
      fileName: file.name,
      fileSize: BigInt(file.size),
      mimetype: file.type || "application/octet-stream",
      url: "pending-upload",
      checksum: "pending-upload",
      residencyRegion: formData.residencyRegion ?? residency,
    })
    if (!params) throw new Error("Enter a document name before uploading. Your entries are retained.")
    const receipt = await uploadReceipts.submit(file, documentRegistrationFromParams(params), residency)
    return receipt.documentId ?? undefined
  }

  const browserFiles = useMemo(
    () => toBrowserFiles(documents, identityLabels),
    [documents, identityLabels],
  )
  const browserFolders = useMemo(() => toBrowserFolders(folders, browserFiles), [folders, browserFiles])

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
  ) => {
    if (!tabUsable(actionTabs[action])) throw new Error("Required data is unavailable. Refresh and try again.")
    if (action === "createDocument" || action === "uploadDocument") {
      const file = firstFileFromFormValue(formData.file)
      if (!file) {
        throw new Error(t("documents.forms.newDocument.fields.fileHint"))
      }
      await uploadAndRegisterDocument(file, formData)
    } else if (action === "createArticle") {
      const params = toCreateKnowledgeArticleParams(formData, operatingCompanyId)
      if (!params) throw new Error(t("documents.forms.errors.articleIncomplete", { defaultValue: "Enter an article title and check the article details. Your entries are retained." }))
      await createKnowledgeArticle.mutateAsync(params)
    } else if (action === "createKnowledgeCategory") {
      const params = toCreateKnowledgeCategoryParams(formData, operatingCompanyId)
      if (!params) throw new Error(t("documents.forms.errors.categoryIncomplete", { defaultValue: "Enter a category name before saving. Your entries are retained." }))
      await createKnowledgeCategory.mutateAsync(params)
    } else if (action === "createDocumentFolder") {
      assertBrowserAction("createFolder")
      const params = toCreateDocumentFolderParams(formData, operatingCompanyId)
      if (!params) throw new Error(t("documents.forms.errors.folderIncomplete", { defaultValue: "Enter a folder name and check the folder details. Your entries are retained." }))
      await createDocumentFolder.mutateAsync({
        companyId: operatingCompanyId,
        ...params,
      })
    } else if (action === "createMailTemplate") {
      const params = toCreateMailTemplateParams(formData)
      if (!params) throw new Error("Mail template params incomplete")
      await createMailTemplate.mutateAsync(params)
    } else if (action === "createDocumentProcessingJob") {
      await createProcessingJob.mutateAsync(toCreateDocumentProcessingJobParams(formData))
    }
  }

  const isFormMutationPending =
    uploadReceipts.pending ||
    updateDocument.isPending ||
    deleteDocument.isPending ||
    restoreDocument.isPending ||
    lockDocument.isPending ||
    unlockDocument.isPending ||
    recordDocumentView.isPending ||
    ingestDocumentEvidence.isPending ||
    setDocumentRetention.isPending ||
    purgeExpiredDocuments.isPending ||
    createKnowledgeArticle.isPending ||
    updateKnowledgeArticle.isPending ||
    deleteKnowledgeArticle.isPending ||
    lockKnowledgeArticle.isPending ||
    unlockKnowledgeArticle.isPending ||
    setArticlePublished.isPending ||
    addArticleMember.isPending ||
    removeArticleMember.isPending ||
    updateKnowledgeCategory.isPending ||
    deleteKnowledgeCategory.isPending ||
    scheduleRetentionPurge.isPending ||
    createKnowledgeCategory.isPending ||
    createDocumentFolder.isPending ||
    updateDocumentFolder.isPending ||
    locationMutation.isPending ||
    createMailTemplate.isPending ||
    createProcessingJob.isPending ||
    completeProcessingJob.isPending ||
    approveProcessingJob.isPending ||
    acknowledgeInsight.isPending ||
    csvImports.importKnowledgeCategory.isPending ||
    csvImports.importKnowledgeArticle.isPending

  return (
    <>
      {operatingCompanyId ? (
        <nav
          aria-label="Related document tools"
          className="mb-(--section-gap) flex flex-wrap items-center justify-end gap-x-4 gap-y-1.5 border-b border-divider/60 pb-2 text-sm"
        >
          {templatePermissionsReady && checkPermission("formal_occurrence", "read").allowed ? (
            <Link href="/formalities" className="text-primary underline-offset-4 hover:underline">
              {t("formalities.title", { defaultValue: "Formalities register" })}
            </Link>
          ) : null}
          {templatePermissionsReady && checkPermission("sale_order", "read").allowed ? (
            <Link href={`/documents/workbooks?companyId=${operatingCompanyId}`} className="text-primary underline-offset-4 hover:underline">
              {t("workbookActivity.title", { defaultValue: "Connected Sales workbooks" })}
            </Link>
          ) : null}
          <Link href={guideLibraryHref(String(operatingCompanyId))} className="text-primary underline-offset-4 hover:underline">
            {t("aiChat.guide.savedGuides", { defaultValue: "Saved guides" })}
          </Link>
        </nav>
      ) : null}
      <DocumentUploadReceipts rows={uploadReceipts.rows} error={uploadReceipts.error} onResume={uploadReceipts.resume} />
      {processingToolbarError || documentToolbarError ? (
        <div className="mb-(--section-gap) space-y-2">
          {processingToolbarError ? (
            <div
              className="rounded-(--panel-radius) border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm text-foreground"
              role="alert"
            >
              {processingToolbarError}
            </div>
          ) : null}
          {documentToolbarError ? (
            <div
              className="rounded-(--panel-radius) border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm text-foreground"
              role="alert"
            >
              {documentToolbarError}
            </div>
          ) : null}
        </div>
      ) : null}
      <FormModal
        key={locationDialog ? `${locationDialog.scopeKey}:${locationDialog.kind}:${locationDialog.id}` : "closed-location"}
        open={locationDialog !== null && locationDialog.scopeKey === templateScopeKey}
        onOpenChange={(open) => { if (!open) { setLocationDialog(null); setLocationError(null) } }}
        config={locationForm}
        isPending={locationMutation.isPending}
        closeOnSubmit={false}
        submitError={locationError}
        onSubmit={async (values) => {
          if (!locationDialog) return
          setLocationError(null)
          try {
            assertLocationCurrent(locationDialog.kind)
            const value = values.destination
            if (value !== "__root__" && !locationOptions.some((option) => option.value === value)) {
              throw new Error(t("documents.fileManagement.unavailableDestination", { defaultValue: "Choose an available destination." }))
            }
            const destination = value === "__root__" ? null : String(value)
            await locationMutation.mutateAsync(locationDialog.kind === "moveDocument"
              ? { kind: "moveDocument", id: locationDialog.id, folderId: destination }
              : { kind: locationDialog.kind, id: locationDialog.id, parentId: destination })
            setLocationDialog(null)
          } catch (error) { setLocationError(error instanceof Error ? error.message : String(error)) }
        }}
      />
      <DocumentViewerDialog
        organizationId={orgId}
        documentId={viewer?.scopeKey === templateScopeKey ? viewer.documentId : null}
        documentCompanyId={documentViewerCompanyId(viewerDocument)}
        recordHref={viewer?.scopeKey === templateScopeKey ? documentBrowserRecordHref(viewer.documentId, browserViewState, browserQuery) : undefined}
        onOpenChange={(open) => { if (!open) setViewer(null) }}
      />
      {promptsUsable && formDialog}
      {confirmDialogNode}
      {templateDesigner && templateDesigner.scopeKey === templateScopeKey && templateScopeReady && session.identity && typeof session.activeCompanyId === "number" ? (
        <DocumentTemplateDesignerDialog
          key={`${templateDesigner.scopeKey}:${templateDesigner.mode}:${templateDesigner.template?.row.id ?? "new"}`}
          organizationId={organizationId}
          companyId={session.activeCompanyId}
          identity={session.identity}
          template={templateDesigner.template}
          mode={templateDesigner.mode}
          onClose={() => setTemplateDesigner(null)}
        />
      ) : null}
      <ModuleView
        assistantFormBlocked={quickActionForm !== null || templateDesigner !== null || documentRowAction !== null || viewer !== null || locationDialog !== null || completeModalRows !== null || ackModalRows !== null}
        config={{
          ...config,
          tabs: [
            ...config.tabs.filter((tab) => tab.id !== "documents-recycle-bin" || canReadDiscard),
            ...(browserScopeReady && checkPermission("document", "read").allowed ? [{
              id: "my-files",
              label: t("documents.library.title", { defaultValue: "My files" }),
              type: "custom" as const,
              customContent: documentsRead.state.status === "ready" && foldersRead.state.status === "ready"
                ? <DocumentLibraryTree key={templateScopeKey} organizationId={orgId} companyId={operatingCompanyId}
                    documents={data.documents} folders={data["document-folders"]} identityLabels={identityLabels} />
                : <ModuleDataNotice state={mergeModuleStates([documentsRead.state, foldersRead.state])} />,
            }, ...(checkPermission("document_version", "read").allowed ? [{
              id: "document-publications",
              label: t("documents.archive.publications"),
              type: "custom" as const,
              customContent: <DocumentPublicationPanel organizationId={orgId} companyId={operatingCompanyId} />,
            }] : [])] : []),
            ...(folderTrashTab ? [folderTrashTab] : []),
          ].map((tab) =>
            tab.id === "documents" && tab.type === "entity"
              ? {
                  ...tab,
                  entityAltView: {
                    label: t("documents.browser.viewFiles"),
                    tableLabel: t("documents.browser.viewTable"),
                    content: (
                      <FileBrowser
                        key={templateScopeKey}
                        folders={browserFolders}
                        folderState={foldersRead.state}
                        files={browserFiles}
                        storageKey="lumiere:documents-browser-layout"
                        state={browserViewState}
                        onStateChange={(state) => {
                          setBrowserViewState(state)
                          // Presentation-only changes use Next's patched history API;
                          // typing in search must not wait for a server navigation.
                          window.history.replaceState(null, "", documentBrowserHref(state, browserQuery))
                        }}
                        onOpenFile={(id) => setViewer({ scopeKey: templateScopeKey, documentId: id })}
                        onRenameFolder={canWriteFolders ? (id) => { const row = folders.find((folder) => String(folder.id) === id); if (row) openFolderEditor({ ...row }) } : undefined}
                        onMoveFolder={canWriteFolders ? (id) => { const row = folders.find((folder) => String(folder.id) === id); if (row) openLocationDialog("moveFolder", { ...row }) } : undefined}
                        onTrashFolder={canTrashFolders ? (id) => { const row = folders.find((folder) => String(folder.id) === id); if (row) void trashFolder({ ...row }).catch((error) => setDocumentToolbarError(error instanceof Error ? error.message : String(error))) } : undefined}
                        onCreateFolder={canCreateDocumentFolder ? (parentId) => {
                          const current = browserActionScope.current
                          if (current.key !== templateScopeKey || !current.createFolder) return
                          setQuickActionForm({
                            form: withDefaultsFromRow(documentFolderFormConfig, { parentId: parentId ?? "" }),
                            action: "createDocumentFolder",
                          })
                        } : undefined}
                        onUpload={canUploadDocument ? async (picked, folderId) => {
                          let createdId: string | undefined
                          for (const file of picked) {
                            createdId = await uploadAndRegisterDocument(file, {
                              name: documentNameFromFile(file.name),
                              folderId: folderId ?? undefined,
                            })
                          }
                          return createdId
                        } : undefined}
                      />
                    ),
                  },
                }
              : tab,
          ),
        }}
        data={data}
        dataState={dataState}
        dataLoading={{ "document-templates": templateDataState.status === "loading" }}
        onFormSubmit={handleFormSubmit}
        isPending={isFormMutationPending}
      />
      <FormModal
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? documentFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
      {csvKind && csvFormConfig ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={csvKind === "knowledge_category" ? "knowledge_article_category" : "knowledge_article"}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (csvKind === "knowledge_category") {
              await csvImports.importKnowledgeCategory.mutateAsync(text)
            } else {
              await csvImports.importKnowledgeArticle.mutateAsync(text)
            }
          }}
        />
      ) : null}
      {documentRowAction && rowActionUsable ? (
        <FormModal
          open
          onOpenChange={(o) => {
            if (!o) {
              setDocumentRowAction(null)
              setDocumentRowSubmitError(null)
            }
          }}
          config={documentRowAction.action === "addArticleMember" ? articleMemberFormConfig
            : documentRowAction.action === "setRetention" && dataClassifications
              ? withLinkedPickers(documentRowAction.form, { classificationId: recordOptions(dataClassifications, (row) => row.name) })
              : documentRowAction.form}
          submissionDisabled={documentRowAction.action === "addArticleMember" && (articlePeople.status !== "ready" || articlePeople.options.length === 0)}
          isPending={isFormMutationPending}
          closeOnSubmit={false}
          submitError={documentRowSubmitError}
          onSubmit={async (formData) => {
            setDocumentRowSubmitError(null)
            try {
              if (documentRowAction.action === "updateDocument") {
                await updateDocument.mutateAsync({
                  documentId: documentRowAction.row.id as string | number,
                  params: {
                    name: formData.name,
                    description: formData.description,
                    isFavorite: Boolean(formData.isFavorite),
                    folderId: optionalBigIntU64(formData.folderId),
                  },
                })
              } else if (documentRowAction.action === "uploadVersion") {
                const file = firstFileFromFormValue(formData.file)
                if (!file) throw new Error("Select a file to upload")
                const residency =
                  typeof documentRowAction.row.residencyRegion === "string"
                    ? documentRowAction.row.residencyRegion
                    : undefined
                uploadReceipts.assertCurrent("version")
                const receipt = await uploadReceipts.submit(file, {
                  name: file.name,
                  tagIds: [],
                  isFavorite: false,
                  versionDocumentId: String(documentRowAction.row.id),
                  changesDescription: typeof formData.changesDescription === "string" ? formData.changesDescription.trim() || undefined : undefined,
                }, residency)
                if (!receipt.documentId || !receipt.versionId) throw new Error("The saved version is being checked. Resume its receipt before uploading again.")
                uploadReceipts.assertCurrent("version")
                if (formData.unlockAfter !== false) await uploadReceipts.releaseVersionLock(receipt)
              } else if (documentRowAction.action === "setRetention") {
                await setDocumentRetention.mutateAsync({
                  documentId: documentRowAction.row.id as string | number,
                  params: toSetDocumentRetentionParams(formData),
                })
              } else if (documentRowAction.action === "updateArticle") {
                await updateKnowledgeArticle.mutateAsync({
                  articleId: documentRowAction.row.id as string | number,
                  params: toUpdateKnowledgeArticleParams(formData, operatingCompanyId),
                })
              } else if (documentRowAction.action === "updateFolder") {
                assertLocationCurrent("moveFolder")
                if (documentRowAction.scopeKey !== templateScopeKey) throw new Error(t("documents.fileManagement.scopeChanged", { defaultValue: "Your file workspace or permissions changed. Reopen this action." }))
                await updateDocumentFolder.mutateAsync({
                  folderId: documentRowAction.row.id as string | number,
                  params: toUpdateDocumentFolderParams({ ...formData, parentId: undefined }),
                })
              } else if (documentRowAction.action === "addArticleMember") {
                const [member] = await articlePeople.validateSelection([formData.member])
                await addArticleMember.mutateAsync({
                  articleId: documentRowAction.row.id as string | number,
                  member,
                })
              }
              setDocumentRowAction(null)
            } catch (e) {
              setDocumentRowSubmitError(e instanceof Error ? e.message : String(e))
            }
          }}
        />
      ) : null}
      {completeModalRows?.length === 1 && processingUsable ? (
        <FormModal
          open
          onOpenChange={(o) => {
            if (!o) {
              setCompleteModalRows(null)
              setCompleteSubmitError(null)
            }
          }}
          config={completeFormConfig}
          isPending={isFormMutationPending}
          closeOnSubmit={false}
          submitError={completeSubmitError}
          onSubmit={async (formData) => {
            setCompleteSubmitError(null)
            const row = completeModalRows[0]
            const extractedRaw = typeof formData.extractedData === "string" ? formData.extractedData.trim() : ""
            const errRaw = typeof formData.errorMessage === "string" ? formData.errorMessage.trim() : ""
            const modelUsed =
              typeof formData.modelUsed === "string" && formData.modelUsed.trim() !== ""
                ? formData.modelUsed.trim()
                : null
            const confRaw = formData.confidenceScore
            const confidenceScore =
              confRaw !== "" && confRaw !== undefined && confRaw !== null
                ? Number(confRaw)
                : null
            const tokensRaw = formData.tokensUsed
            const tokensUsed =
              tokensRaw !== "" && tokensRaw !== undefined && tokensRaw !== null
                ? Math.round(Number(tokensRaw))
                : null
            const costRaw = formData.cost
            const cost =
              costRaw !== "" && costRaw !== undefined && costRaw !== null ? Number(costRaw) : null

            if (errRaw === "" && extractedRaw === "") {
              setCompleteSubmitError(t("documents.forms.completeProcessingJob.validation.needResultOrError"))
              return
            }

            try {
              await completeProcessingJob.mutateAsync({
                row,
                extractedData: extractedRaw !== "" ? extractedRaw : null,
                modelUsed,
                confidenceScore:
                  confidenceScore != null && Number.isFinite(confidenceScore) ? confidenceScore : null,
                tokensUsed: tokensUsed != null && Number.isFinite(tokensUsed) ? tokensUsed : null,
                cost: cost != null && Number.isFinite(cost) ? cost : null,
                errorMessage: errRaw !== "" ? errRaw : null,
              })
              setCompleteModalRows(null)
            } catch (e) {
              setCompleteSubmitError(e instanceof Error ? e.message : String(e))
            }
          }}
        />
      ) : null}
      {ackModalRows && ackModalRows.length > 0 && insightsUsable ? (
        <FormModal
          open
          onOpenChange={(o) => {
            if (!o) {
              setAckModalRows(null)
              setAckSubmitError(null)
            }
          }}
          config={acknowledgeFormConfig}
          isPending={isFormMutationPending}
          closeOnSubmit={false}
          submitError={ackSubmitError}
          onSubmit={async (formData) => {
            setAckSubmitError(null)
            const actionTaken =
              typeof formData.actionTaken === "string" && formData.actionTaken.trim() !== ""
                ? formData.actionTaken.trim()
                : null
            try {
              for (const row of ackModalRows) {
                await acknowledgeInsight.mutateAsync({ row, actionTaken })
              }
              setAckModalRows(null)
            } catch (e) {
              setAckSubmitError(e instanceof Error ? e.message : String(e))
            }
          }}
        />
      ) : null}
    </>
  )
}
