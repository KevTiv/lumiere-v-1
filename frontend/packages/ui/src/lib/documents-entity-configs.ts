import { entityColumnLayouts } from "./entity-column-layouts"
import { i18n as uiI18n } from "@lumiere/i18n"
import type { ReactNode } from "react"
import { i18n } from "@lumiere/i18n"
import { formatFileSize } from "./file-kind"
import { formatFileDate } from "./file-metadata"
import type { TFunction } from "i18next"
import type { EntityViewConfig } from "./entity-view-types"

/** Human-readable SpacetimeDB sum/enum JSON from SQL (e.g. `{ Pending: [] }` or `{ tag: "Pending" }`). */
export function formatStdbTaggedValue(v: unknown): string {
  if (v == null || v === "") return ""
  if (typeof v === "string") return v
  if (typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    if (typeof o.tag === "string") return o.tag
    const keys = Object.keys(o)
    if (keys.length === 1) return keys[0]
  }
  return String(v)
}

// ── Documents ─────────────────────────────────────────────────────────────────
export const documentsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "documents-table",
  title: t("documents.documents.title"),
  description: t("documents.documents.description"),
  view: {
    mode: "table",
    // Document names and filenames can contain confidential or personal information.
    // Generic CSV has no dedicated export authorization; keep this list in the app.
    allowExport: false,
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("documents.documents.searchPlaceholder"),
    searchKeys: [
      "name",
      "fileName",
      "resName",
      "description",
      "fiscalKind",
      "residencyRegion",
    ],
    filters: [
      {
        key: "isDeleted",
        label: t("documents.documents.filters.isDeleted.label"),
        type: "select",
        options: [
          { value: "false", label: t("documents.documents.filters.isDeleted.options.false") },
          { value: "true", label: t("documents.documents.filters.isDeleted.options.true") },
        ],
      },
    ],
    columns: [
      { key: "name", sensitive: true, label: t("documents.documents.columns.name"), width: "min-w-48" },
      { key: "fileName", sensitive: true, label: t("documents.documents.columns.fileName"), width: "min-w-36" },
      { key: "mimetype", label: t("documents.documents.columns.mimetype"), width: "min-w-24" },
      { key: "fileSize", label: t("documents.documents.columns.fileSize"), type: "number", align: "right", render: formatFileSize },
      { key: "fiscalKind", label: t("documents.documents.columns.fiscalKind"), width: "min-w-28" },
      { key: "residencyRegion", label: t("documents.documents.columns.residencyRegion"), width: "min-w-20" },
      { key: "retentionDays", label: t("documents.documents.columns.retentionDays"), type: "number", align: "right" },
      { key: "isFavorite", label: t("documents.documents.columns.isFavorite"), type: "boolean" },
      { key: "isShared", label: t("documents.documents.columns.isShared"), type: "boolean" },
      { key: "versionCount", label: t("documents.documents.columns.versionCount"), type: "number", align: "right" },
      { key: "createDate", label: t("documents.documents.columns.createDate"), type: "date", render: (value) => formatFileDate(value, i18n.resolvedLanguage ?? i18n.language) },
    ],
    emptyMessage: t("documents.documents.emptyMessage"),
  },
})

// ── Knowledge Articles ────────────────────────────────────────────────────────
export const knowledgeArticlesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "knowledge-articles-table",
  title: t("documents.knowledgeBase.title"),
  description: t("documents.knowledgeBase.description"),
  view: {
    mode: "table",
    // Article names and descriptions may contain unpublished confidential content.
    // Generic CSV has no dedicated export authorization; keep this list in the app.
    allowExport: false,
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("documents.knowledgeBase.searchPlaceholder"),
    searchKeys: ["name", "description"],
    filters: [
      {
        key: "isPublished",
        label: t("documents.knowledgeBase.filters.isPublished.label"),
        type: "select",
        options: [
          { value: "true", label: t("documents.knowledgeBase.filters.isPublished.options.true") },
          { value: "false", label: t("documents.knowledgeBase.filters.isPublished.options.false") },
        ],
      },
    ],
    columns: [
      { key: "name", sensitive: true, label: t("documents.knowledgeBase.columns.name"), width: "min-w-48" },
      { key: "description", type: "markdown", sensitive: true, label: t("documents.knowledgeBase.columns.description"), layout: entityColumnLayouts.description },
      { key: "isPublished", label: t("documents.knowledgeBase.columns.isPublished"), type: "boolean" },
      { key: "articleItemCount", label: t("documents.knowledgeBase.columns.articleItemCount"), type: "number", align: "right" },
      { key: "articleMemberCount", label: t("documents.knowledgeBase.columns.articleMemberCount"), type: "number", align: "right" },
      { key: "createDate", label: t("documents.knowledgeBase.columns.createDate"), type: "date" },
    ],
    emptyMessage: t("documents.knowledgeBase.emptyMessage"),
  },
})

export const knowledgeCategoriesTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "knowledge-categories-table",
  title: t("documents.knowledgeCategories.title"),
  description: t("documents.knowledgeCategories.description"),
  view: {
    mode: "table",
    // Reviewed for generic CSV: sensitive columns are excluded from the file.
    allowExport: true,
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("documents.knowledgeCategories.searchPlaceholder"),
    searchKeys: ["name", "description"],
    columns: [
      { key: "name", label: t("documents.knowledgeCategories.columns.name"), width: "min-w-48" },
      { key: "description", type: "markdown", label: t("documents.knowledgeCategories.columns.description"), layout: entityColumnLayouts.description },
      { key: "articleCount", label: t("documents.knowledgeCategories.columns.articleCount"), type: "number", align: "right" },
      { key: "sequence", label: t("documents.knowledgeCategories.columns.sequence"), type: "number", align: "right" },
      { key: "createDate", label: t("documents.knowledgeCategories.columns.createDate"), type: "date" },
    ],
    emptyMessage: t("documents.knowledgeCategories.emptyMessage"),
  },
})

export const documentFoldersTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "document-folders-table",
  title: t("documents.folders.title"),
  description: t("documents.folders.description"),
  view: {
    mode: "table",
    // Reviewed for generic CSV: sensitive columns are excluded from the file.
    allowExport: true,
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("documents.folders.searchPlaceholder"),
    searchKeys: ["name", "description", "parentPath"],
    columns: [
      { key: "name", sensitive: true, label: t("documents.folders.columns.name"), width: "min-w-48" },
      { key: "parentPath", sensitive: true, label: t("documents.folders.columns.parentPath"), width: "min-w-36" },
      { key: "documentCount", label: t("documents.folders.columns.documentCount"), type: "number", align: "right" },
      { key: "isFavorite", label: t("documents.folders.columns.isFavorite"), type: "boolean" },
      { key: "isHidden", label: t("documents.folders.columns.isHidden"), type: "boolean" },
      { key: "createDate", label: t("documents.folders.columns.createDate"), type: "date" },
    ],
    emptyMessage: t("documents.folders.emptyMessage"),
  },
})

export const documentProcessingJobsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "document-processing-jobs-table",
  title: t("documents.processing.title"),
  description: t("documents.processing.description"),
  view: {
    mode: "table",
    // Reviewed for generic CSV: sensitive columns are excluded from the file.
    allowExport: true,
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("documents.processing.searchPlaceholder"),
    searchKeys: ["documentType", "jobType", "status", "modelUsed", "errorMessage"],
    filters: [
      {
        key: "isApproved",
        label: t("documents.processing.filters.isApproved.label"),
        type: "select",
        options: [
          { value: "false", label: t("documents.processing.filters.isApproved.options.no") },
          { value: "true", label: t("documents.processing.filters.isApproved.options.yes") },
        ],
      },
    ],
    columns: [
      { key: "id", label: t("documents.processing.columns.id"), type: "number", align: "right" },
      { key: "documentType", label: t("documents.processing.columns.documentType"), width: "min-w-28" },
      { key: "jobType", label: t("documents.processing.columns.jobType"), width: "min-w-28" },
      {
        key: "status",
        label: t("documents.processing.columns.status"),
        render: (_v, row): ReactNode => formatStdbTaggedValue(row.status),
      },
      {
        key: "isApproved",
        label: t("documents.processing.columns.approved"),
        type: "boolean",
      },
      {
        key: "confidenceScore",
        label: t("documents.processing.columns.confidence"),
        type: "number",
        align: "right",
      },
      { key: "modelUsed", label: t("documents.processing.columns.modelUsed"), width: "min-w-24" },
      { key: "createDate", label: t("documents.processing.columns.created"), type: "date" },
    ],
    emptyMessage: t("documents.processing.emptyMessage"),
  },
})

export const documentAiInsightsTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "document-ai-insights-table",
  title: t("documents.insights.title"),
  description: t("documents.insights.description"),
  view: {
    mode: "table",
    // Generated insight titles may reproduce confidential document content.
    // Generic CSV has no dedicated export authorization; keep this list in the app.
    allowExport: false,
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("documents.insights.searchPlaceholder"),
    searchKeys: ["title", "description", "relatedModel", "tags"],
    filters: [
      {
        key: "dismissed",
        label: t("documents.insights.filters.dismissed.label"),
        type: "select",
        options: [
          { value: "false", label: t("documents.insights.filters.dismissed.options.open") },
          { value: "true", label: t("documents.insights.filters.dismissed.options.dismissed") },
        ],
      },
      {
        key: "isAcknowledged",
        label: t("documents.insights.filters.isAcknowledged.label"),
        type: "select",
        options: [
          { value: "false", label: t("documents.insights.filters.isAcknowledged.options.no") },
          { value: "true", label: t("documents.insights.filters.isAcknowledged.options.yes") },
        ],
      },
    ],
    columns: [
      { key: "title", sensitive: true, label: t("documents.insights.columns.title"), width: "min-w-40" },
      {
        key: "severity",
        label: t("documents.insights.columns.severity"),
        render: (_v, row): ReactNode => formatStdbTaggedValue(row.severity),
      },
      { key: "relatedModel", label: t("documents.insights.columns.relatedModel"), width: "min-w-28" },
      { key: "isAcknowledged", label: t("documents.insights.columns.acknowledged"), type: "boolean" },
      { key: "dismissed", label: t("documents.insights.columns.dismissed"), type: "boolean" },
      { key: "generatedAt", label: t("documents.insights.columns.generatedAt"), type: "datetime" },
    ],
    emptyMessage: t("documents.insights.emptyMessage"),
  },
})

export const documentsRecycleBinTableConfig = (t: TFunction): EntityViewConfig => ({
  id: "documents-recycle-bin-table",
  title: t("documents.archive.discarded"),
  description: t("documents.archive.discardHint"),
  view: {
    mode: "table",
    // Deleted document names and filenames remain confidential.
    // Generic CSV has no dedicated export authorization; keep this list in the app.
    allowExport: false,
    rowKey: "id",
    searchable: true,
    searchPlaceholder: t("documents.documents.searchPlaceholder"),
    searchKeys: ["name", "fileName"],
    columns: [
      { key: "name", sensitive: true, label: t("documents.documents.columns.name"), width: "min-w-48" },
      { key: "fileName", sensitive: true, label: t("documents.documents.columns.fileName"), width: "min-w-36" },
      { key: "deletedAt", label: t("documents.builtIn.documentsEntityConfigs.documentsRecycleBinTableConfig.deletedAt.label"), type: "date" },
      { key: "versionCount", label: t("documents.documents.columns.versionCount"), type: "number", align: "right" },
    ],
    emptyMessage: t("documents.archive.empty"),
  },
})

export const documentTemplatesTableConfig = (_t: TFunction): EntityViewConfig => ({
  id: "document-templates-table",
  get title() { return uiI18n.t("documents.designer.libraryTitle") },
  get description() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.documentTemplatesTableConfig.documentTemplatesTable.description") },
  view: {
    mode: "table",
    // Reviewed for generic CSV: sensitive columns are excluded from the file.
    allowExport: true,
    rowKey: "id",
    searchable: true,
    get searchPlaceholder() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.documentTemplatesTableConfig.documentTemplatesTable.searchPlaceholder") },
    searchKeys: ["name", "model"],
    columns: [
      { key: "name", get label() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.documentTemplatesTableConfig.name.label") }, width: "min-w-48" },
      { key: "model", get label() { return uiI18n.t("documents.processing.columns.modelUsed") }, width: "min-w-32" },
      { key: "reportType", get label() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.documentTemplatesTableConfig.reportType.label") }, width: "min-w-28" },
      { key: "isDefault", get label() { return uiI18n.t("documents.studio.default") }, type: "boolean" },
      { key: "isActive", get label() { return uiI18n.t("common.active") }, type: "boolean" },
    ],
    get emptyMessage() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.documentTemplatesTableConfig.documentTemplatesTable.emptyMessage") },
  },
})

export const mailTemplatesTableConfig = (_t: TFunction): EntityViewConfig => ({
  id: "mail-templates-table",
  get title() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.mailTemplatesTableConfig.mailTemplatesTable.title") },
  get description() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.mailTemplatesTableConfig.mailTemplatesTable.description") },
  view: {
    mode: "table",
    // Reviewed for generic CSV: sensitive columns are excluded from the file.
    allowExport: true,
    rowKey: "id",
    searchable: true,
    get searchPlaceholder() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.mailTemplatesTableConfig.mailTemplatesTable.searchPlaceholder") },
    searchKeys: ["name", "model", "subject"],
    columns: [
      { key: "name", get label() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.mailTemplatesTableConfig.name.label") }, width: "min-w-48" },
      { key: "model", get label() { return uiI18n.t("documents.processing.columns.modelUsed") }, width: "min-w-32" },
      { key: "subject", get label() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.mailTemplatesTableConfig.subject.label") }, width: "min-w-40" },
      { key: "isActive", get label() { return uiI18n.t("common.active") }, type: "boolean" },
    ],
    get emptyMessage() { return uiI18n.t("documents.builtIn.documentsEntityConfigs.mailTemplatesTableConfig.mailTemplatesTable.emptyMessage") },
  },
})

// ── Registry ──────────────────────────────────────────────────────────────────
export const documentsEntityConfigs = (t: TFunction): Record<string, EntityViewConfig> => ({
  "documents-table": documentsTableConfig(t),
  "knowledge-articles-table": knowledgeArticlesTableConfig(t),
  "knowledge-categories-table": knowledgeCategoriesTableConfig(t),
  "document-folders-table": documentFoldersTableConfig(t),
  "document-processing-jobs-table": documentProcessingJobsTableConfig(t),
  "document-ai-insights-table": documentAiInsightsTableConfig(t),
  "documents-recycle-bin-table": documentsRecycleBinTableConfig(t),
  "document-templates-table": documentTemplatesTableConfig(t),
  "mail-templates-table": mailTemplatesTableConfig(t),
})

