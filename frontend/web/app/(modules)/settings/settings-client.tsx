"use client"

import { commaSeparatedList as csvList } from "@lumiere/erp-shared/form-coercion"

import { useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { useTranslation, i18n } from "@lumiere/i18n"
import {
  Activity,
  Building2,
  ClipboardCheck,
  Database,
  FileSearch,
  KeyRound,
  Plug,
  ShieldCheck,
  Sliders,
  UserCheck,
  Users,
} from "lucide-react"
import { DashboardHeader, FormModal, MissingOrganization, SettingsModule, useRBAC, type FormConfig, type SettingsExtraSection } from "@lumiere/ui"
import {
  toCreateWhatsAppBusinessAccountParams,
} from "@lumiere/erp-shared/settings-create-params"
import {
  createGoogleDriveConnection,
  createWhatsAppBusinessAccount,
  deleteIntegration,
  deleteWhatsAppBusinessAccount,
  setWhatsAppPrimaryAccount,
  updateGoogleDriveConnection,
  updateWhatsAppBusinessAccount,
} from "@lumiere/stdb/client-ui-bridge"
import {
  useUpdateGoogleDriveCredentials,
  useUpdateWhatsappCredentials,
} from "@lumiere/query-hooks/hooks/auth"
import { useVocabularySections } from "../../../lib/product-vocabulary-panel"
import { dataImportSection } from "./data-import-section"
import { mobileMoneySection } from "./mobile-money-section"
import { CompanySetupWorkspace } from "@/lib/company-setup-workspace"
import { useSettingsModuleSubscription } from "@/lib/module-subscription-hooks"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { recordOptions, withLinkedPickers } from "@/lib/linked-options"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useCalendarTimezone } from "@/lib/use-calendar-timezone"
import { uploadDocumentBlob } from "@/lib/document-blob-upload"
import { connectWhatsApp } from "@/lib/whatsapp-dispatch"
import { TenantPrivacyPanel } from "../ai-harness/tenant-privacy-panel"
import { RunLifecyclePanel } from "../ai-harness/run-lifecycle-panel"
import { savedLifecycleRun } from "../ai-harness/run-lifecycle"
import { EvidenceReviewerPanel } from "../ai-harness/evidence-reviewer-panel"
import { SearchIndexingPanel } from "../ai-harness/search-indexing-panel"
import { PlatformAiProfilePanel } from "../ai-harness/platform-ai-profile-panel"
import {
  AuditRulesPanel,
  OrgPermissionsPanel,
  PrivacyConsentPanel,
  UserSessionsPanel,
} from "./admin-governance-panels"

async function uploadInvoiceLogo(file: File, companyId: string | null): Promise<string> {
  if (companyId !== null && (!/^[1-9]\d*$/.test(companyId) || !Number.isSafeInteger(Number(companyId)))) {
    throw new Error("This company identifier cannot be safely used for logo upload")
  }
  const uploaded = await uploadDocumentBlob({ file, companyId: companyId === null ? undefined : BigInt(companyId), purpose: "branding" })
  return `${uploaded.url}?sha256=${uploaded.checksum}`
}

type IntegrationSettingsAction =
  | "googleDriveCredentials"
  | "whatsappCredentials"
  | "createGoogleDriveConnection"
  | "updateGoogleDriveConnection"
  | "deleteIntegration"
  | "createWhatsappBusinessAccount"
  | "connectWhatsapp"
  | "updateWhatsappBusinessAccount"
  | "deleteWhatsappBusinessAccount"
  | "setWhatsappPrimaryAccount"

const syncDirectionOptions = [
  { value: "UploadOnly", label: "Upload only" },
  { value: "DownloadOnly", label: "Download only" },
  { value: "Bidirectional", label: "Bidirectional" },
]

const integrationTypeOptions = [
  { value: "GoogleDrive", label: "Google Drive" },
  { value: "WhatsAppBusiness", label: "WhatsApp Business" },
]

const integrationActionForms: Record<IntegrationSettingsAction, FormConfig> = {
  googleDriveCredentials: {
    id: "settings-google-drive-credentials",
    title: "Update Google Drive Credentials",
    submitLabel: "Save credentials",
    sections: [
      {
        id: "credentials",
        fields: [
          { id: "connection", type: "number", name: "connectionId", label: "Connection ID", required: true, width: "full" },
          { id: "credentials-ref", type: "text", name: "credentialsReference", label: "Credentials reference", required: true, width: "full" },
        ],
      },
    ],
  },
  whatsappCredentials: {
    id: "settings-whatsapp-credentials",
    title: "Update WhatsApp Credentials",
    submitLabel: "Save credentials",
    sections: [
      {
        id: "credentials",
        fields: [
          { id: "account", type: "number", name: "accountId", label: "Account ID", required: true, width: "full" },
          { id: "credentials-ref", type: "text", name: "credentialsReference", label: "Credentials reference", required: true, width: "1/2" },
          { id: "webhook-secret", type: "text", name: "webhookSecretReference", label: "Webhook secret reference", required: true, width: "1/2" },
        ],
      },
    ],
  },
  createGoogleDriveConnection: {
    id: "settings-create-google-drive-connection",
    title: "Create Google Drive Connection",
    submitLabel: "Create connection",
    sections: [
      {
        id: "connection",
        fields: [
          { id: "name", type: "text", name: "name", label: "Name", required: true, width: "1/2" },
          { id: "account-email", type: "email", name: "accountEmail", label: "Account email", required: true, width: "1/2" },
          { id: "account-id", type: "text", name: "accountId", label: "Account ID", required: true, width: "1/2" },
          { id: "credentials-ref", type: "text", name: "credentialsReference", label: "Credentials reference", required: true, width: "1/2" },
          { id: "root-folder", type: "text", name: "rootFolderId", label: "Root folder ID", width: "1/2" },
          { id: "shared-drive", type: "text", name: "sharedDriveId", label: "Shared drive ID", width: "1/2" },
          { id: "sync-enabled", type: "switch", name: "syncEnabled", label: "Sync enabled", defaultValue: true, width: "1/3" },
          { id: "webhook-enabled", type: "switch", name: "webhookEnabled", label: "Webhook enabled", width: "1/3" },
          { id: "sync-direction", type: "select", name: "syncDirection", label: "Sync direction", defaultValue: "Bidirectional", options: syncDirectionOptions, width: "1/3" },
          { id: "webhook-url", type: "url", name: "webhookUrl", label: "Webhook URL", width: "1/2" },
          { id: "webhook-secret", type: "text", name: "webhookSecretReference", label: "Webhook secret reference", width: "1/2" },
          { id: "sync-frequency", type: "number", name: "syncFrequencyMinutes", label: "Sync frequency minutes", defaultValue: 60, width: "1/2" },
          { id: "max-file-size", type: "number", name: "maxFileSizeMb", label: "Max file size MB", defaultValue: 50, width: "1/2" },
          { id: "file-types", type: "text", name: "allowedFileTypes", label: "Allowed file types (CSV)", defaultValue: "pdf,docx,xlsx", width: "full" },
        ],
      },
    ],
  },
  updateGoogleDriveConnection: {
    id: "settings-update-google-drive-connection",
    title: "Update Google Drive Connection",
    submitLabel: "Update connection",
    sections: [
      {
        id: "connection",
        fields: [
          { id: "connection-id", type: "number", name: "connectionId", label: "Connection ID", required: true, width: "1/2" },
          { id: "name", type: "text", name: "name", label: "Name", width: "1/2" },
          { id: "root-folder", type: "text", name: "rootFolderId", label: "Root folder ID", width: "1/2" },
          { id: "shared-drive", type: "text", name: "sharedDriveId", label: "Shared drive ID", width: "1/2" },
          { id: "sync-enabled", type: "switch", name: "syncEnabled", label: "Sync enabled", width: "1/3" },
          { id: "auto-sync", type: "switch", name: "autoSyncFiles", label: "Auto sync files", width: "1/3" },
          { id: "webhook-enabled", type: "switch", name: "webhookEnabled", label: "Webhook enabled", width: "1/3" },
          { id: "webhook-url", type: "url", name: "webhookUrl", label: "Webhook URL", width: "1/2" },
          { id: "sync-direction", type: "select", name: "syncDirection", label: "Sync direction", defaultValue: "Bidirectional", options: syncDirectionOptions, width: "1/2" },
          { id: "sync-frequency", type: "number", name: "syncFrequencyMinutes", label: "Sync frequency minutes", width: "1/2" },
          { id: "max-file-size", type: "number", name: "maxFileSizeMb", label: "Max file size MB", width: "1/2" },
          { id: "file-types", type: "text", name: "allowedFileTypes", label: "Allowed file types (CSV)", width: "full" },
        ],
      },
    ],
  },
  deleteIntegration: {
    id: "settings-delete-integration",
    title: "Delete Integration",
    submitLabel: "Delete integration",
    sections: [{ id: "integration", fields: [
      { id: "integration-id", type: "number", name: "integrationId", label: "Integration ID", required: true, width: "1/2" },
      { id: "integration-type", type: "select", name: "integrationType", label: "Integration type", defaultValue: "GoogleDrive", options: integrationTypeOptions, width: "1/2" },
    ] }],
  },
  createWhatsappBusinessAccount: {
    id: "settings-create-whatsapp-business-account",
    title: "Create WhatsApp Business Account",
    submitLabel: "Create account",
    sections: [
      {
        id: "account",
        fields: [
          { id: "name", type: "text", name: "name", label: "Name", required: true, width: "1/2" },
          { id: "phone", type: "text", name: "phoneNumber", label: "Phone number", required: true, width: "1/2" },
          { id: "company-id", type: "number", name: "companyId", label: "Company (required for Meta webhooks)", width: "1/2" },
          { id: "phone-id", type: "text", name: "phoneNumberId", label: "Phone number ID", required: true, width: "1/2" },
          { id: "business-id", type: "text", name: "businessAccountId", label: "Business account ID", required: true, width: "1/2" },
          { id: "display-name", type: "text", name: "displayName", label: "Display name", required: true, width: "1/2" },
          { id: "language", type: "text", name: "defaultLanguage", label: "Default language", defaultValue: "en", width: "1/2" },
          { id: "credentials-ref", type: "text", name: "credentialsReference", label: "Credentials reference", required: true, width: "1/2" },
          { id: "webhook-secret", type: "text", name: "webhookSecretReference", label: "Webhook secret reference", required: true, width: "1/2" },
          { id: "messaging", type: "switch", name: "messagingEnabled", label: "Messaging", defaultValue: true, width: "1/4" },
          { id: "notifications", type: "switch", name: "notificationsEnabled", label: "Notifications", defaultValue: true, width: "1/4" },
          { id: "templates", type: "switch", name: "templateMessagingEnabled", label: "Templates", defaultValue: true, width: "1/4" },
          { id: "interactive", type: "switch", name: "interactiveMessagingEnabled", label: "Interactive", defaultValue: true, width: "1/4" },
          { id: "primary", type: "switch", name: "isPrimary", label: "Primary account", width: "1/3" },
          { id: "webhook-enabled", type: "switch", name: "webhookEnabled", label: "Webhook enabled", width: "1/3" },
          { id: "daily-limit", type: "number", name: "dailyMessageLimit", label: "Daily message limit", defaultValue: 1000, width: "1/3" },
          { id: "webhook-url", type: "url", name: "webhookUrl", label: "Webhook URL", width: "1/2" },
          { id: "events", type: "text", name: "subscribedWebhookEvents", label: "Subscribed events (CSV)", defaultValue: "messages,message_status,account_alerts", width: "1/2" },
          { id: "namespace", type: "text", name: "templateNamespace", label: "Template namespace", width: "1/2" },
          { id: "media", type: "text", name: "mediaProvider", label: "Media provider", width: "1/2" },
          { id: "metadata", type: "textarea", name: "metadata", label: "Metadata JSON/string", rows: 3, width: "full" },
        ],
      },
    ],
  },
  updateWhatsappBusinessAccount: {
    id: "settings-update-whatsapp-business-account",
    title: "Update WhatsApp Business Account",
    submitLabel: "Update account",
    sections: [{ id: "account", fields: [
      { id: "account-id", type: "number", name: "accountId", label: "Account ID", required: true, width: "1/2" },
      { id: "name", type: "text", name: "name", label: "Name", width: "1/2" },
      { id: "display-name", type: "text", name: "displayName", label: "Display name", width: "1/2" },
      { id: "language", type: "text", name: "defaultLanguage", label: "Default language", width: "1/2" },
      { id: "messaging", type: "switch", name: "messagingEnabled", label: "Messaging", width: "1/4" },
      { id: "notifications", type: "switch", name: "notificationsEnabled", label: "Notifications", width: "1/4" },
      { id: "templates", type: "switch", name: "templateMessagingEnabled", label: "Templates", width: "1/4" },
      { id: "interactive", type: "switch", name: "interactiveMessagingEnabled", label: "Interactive", width: "1/4" },
      { id: "webhook-enabled", type: "switch", name: "webhookEnabled", label: "Webhook enabled", width: "1/2" },
      { id: "daily-limit", type: "number", name: "dailyMessageLimit", label: "Daily message limit", width: "1/2" },
      { id: "webhook-url", type: "url", name: "webhookUrl", label: "Webhook URL", width: "1/2" },
      { id: "events", type: "text", name: "subscribedWebhookEvents", label: "Subscribed events (CSV)", width: "1/2" },
      { id: "namespace", type: "text", name: "templateNamespace", label: "Template namespace", width: "1/2" },
      { id: "media", type: "text", name: "mediaProvider", label: "Media provider", width: "1/2" },
    ] }],
  },
  deleteWhatsappBusinessAccount: {
    id: "settings-delete-whatsapp-business-account",
    title: "Delete WhatsApp Business Account",
    submitLabel: "Delete account",
    sections: [{ id: "account", fields: [{ id: "account-id", type: "number", name: "accountId", label: "Account ID", required: true }] }],
  },
  connectWhatsapp: {
    id: "settings-connect-whatsapp",
    title: "Connect WhatsApp",
    submitLabel: "Connect",
    sections: [{ id: "account", fields: [
      { id: "account-id", type: "number", name: "accountId", label: "Account ID", required: true, width: "1/2" },
      { id: "company-id", type: "number", name: "companyId", label: "Company", required: true, width: "1/2" },
    ] }],
  },
  setWhatsappPrimaryAccount: {
    id: "settings-set-whatsapp-primary-account",
    title: "Set WhatsApp Primary Account",
    submitLabel: "Set primary",
    sections: [{ id: "account", fields: [{ id: "account-id", type: "number", name: "accountId", label: "Account ID", required: true }] }],
  },
}

function toBigIntId(value: unknown, label: string): bigint {
  const raw = String(value ?? "").trim()
  if (!raw) throw new Error(`${label} is required`)
  return BigInt(raw)
}

function optionalText(value: unknown): string | null {
  const raw = String(value ?? "").trim()
  return raw ? raw : null
}

function useSettingsCompanies(organizationId: number) {
  const { data: companyRows = [] } = useCompanies(organizationId, true)
  return useMemo(
    () => companyRows.map(({ id, name }) => ({ id, name })),
    [companyRows],
  )
}

function SettingsTenantPrivacyContent({ organizationId }: { organizationId: number }) {
  const companies = useSettingsCompanies(organizationId)
  return (
    <TenantPrivacyPanel
      key={organizationId}
      organizationId={String(organizationId)}
      companies={companies}
      hideTitle
    />
  )
}

function SettingsAiRunsContent({ organizationId }: { organizationId: number }) {
  const companies = useSettingsCompanies(organizationId)
  const calendarTimezone = useCalendarTimezone()
  const searchParams = useSearchParams()
  const savedRun = savedLifecycleRun(searchParams)
  return (
    <RunLifecyclePanel
      key={savedRun ? `${savedRun.companyId}:${savedRun.runId}` : `runs:${organizationId}`}
      companies={companies}
      timeZone={calendarTimezone.timeZone}
      savedRun={savedRun}
    />
  )
}

function SettingsAiEvidenceContent({ organizationId }: { organizationId: number }) {
  const companies = useSettingsCompanies(organizationId)
  return <EvidenceReviewerPanel companies={companies} />
}

function SettingsAiSearchIndexContent({ organizationId }: { organizationId: number }) {
  const companies = useSettingsCompanies(organizationId)
  return <SearchIndexingPanel companies={companies} />
}

export function SettingsClient({
  organizationId,
  firstOrgProfile = false,
  financeSetup = false,
  canManagePlatformProfile = false,
}: {
  organizationId?: number
  firstOrgProfile?: boolean
  financeSetup?: boolean
  canManagePlatformProfile?: boolean
}) {
  const { t } = useTranslation()
  const { checkPermission, isAdmin, permissionsReady } = useRBAC()
  const vocabularySections = useVocabularySections(organizationId)
  if (!hasValidOrganizationId(organizationId)) return <MissingOrganization />

  const canManageOrg = permissionsReady && checkPermission("organization", "write").allowed
  const canManageAiOps = permissionsReady && (isAdmin() || canManageOrg || checkPermission("ai_agent", "read").allowed)

  const aiAdminSections: SettingsExtraSection[] = [
    ...(canManageAiOps
      ? [
          {
            id: "ai-runs",
            groupId: "platform" as const,
            title: t("settings.aiOperations.runs.title", { defaultValue: "AI runs" }),
            description: t("settings.aiOperations.runs.description", {
              defaultValue: "Inspect AI run history, lifecycle steps, lineage, and usage across companies.",
            }),
            icon: Activity,
            content: <SettingsAiRunsContent organizationId={organizationId} />,
          },
          {
            id: "ai-evidence",
            groupId: "platform" as const,
            title: t("settings.aiOperations.evidence.title", { defaultValue: "AI evidence" }),
            description: t("settings.aiOperations.evidence.description", {
              defaultValue: "Verify claims, inspect supporting evidence, and work through evidence review queues.",
            }),
            icon: FileSearch,
            content: <SettingsAiEvidenceContent organizationId={organizationId} />,
          },
          {
            id: "ai-search-index",
            groupId: "platform" as const,
            title: t("settings.aiOperations.searchIndex.title", { defaultValue: "AI search index" }),
            description: t("settings.aiOperations.searchIndex.description", {
              defaultValue: "Preview and refresh indexed catalog and workspace records used by AI retrieval.",
            }),
            icon: Database,
            content: <SettingsAiSearchIndexContent organizationId={organizationId} />,
          },
        ]
      : []),
    ...(canManagePlatformProfile
      ? [
          {
            id: "ai-profile",
            groupId: "platform" as const,
            title: t("settings.aiOperations.profile.title", { defaultValue: "Platform AI profile" }),
            description: t("settings.aiOperations.profile.description", {
              defaultValue: "Publish default AI generation and review models and shared tenant usage limits.",
            }),
            icon: Sliders,
            content: <PlatformAiProfilePanel organizationId={BigInt(organizationId)} />,
          },
        ]
      : []),
    ...(canManageOrg
      ? [
          {
            id: "tenant-privacy",
            groupId: "platform" as const,
            title: t("settings.tenantPrivacy.title", { defaultValue: "Tenant AI privacy" }),
            description: t("settings.tenantPrivacy.settingsDescription", {
              defaultValue:
                "Control AI processing modes, sensitive field disclosure, and protected calculation overrides for your organization.",
            }),
            icon: ShieldCheck,
            content: <SettingsTenantPrivacyContent organizationId={organizationId} />,
          },
        ]
      : []),
  ]

  const dataSections = [dataImportSection(organizationId), ...vocabularySections, ...aiAdminSections]
  if (firstOrgProfile && financeSetup) {
    return (
      <FinanceAlphaSetup
        organizationId={organizationId}
        dataSections={dataSections}
        title={t("settings.page.title")}
        description={t("settings.page.description")}
      />
    )
  }
  if (firstOrgProfile) {
    return (
      <div className="space-y-(--group-gap)">
        <DashboardHeader title={t("settings.page.title")} description={t("settings.page.description")} />
        <SettingsModule firstOrgProfile extraSections={dataSections} />
      </div>
    )
  }
  return (
    <SettingsLoaded
      dataSections={dataSections}
      organizationId={organizationId}
      title={t("settings.page.title")}
      description={t("settings.page.description")}
    />
  )
}

function FinanceAlphaSetup({
  organizationId,
  dataSections,
  title,
  description,
}: {
  organizationId: number
  dataSections: SettingsExtraSection[]
  title: string
  description: string
}) {
  return (
    <div className="space-y-(--group-gap)">
      <DashboardHeader title={title} description={description} />
      <CompanySetupWorkspace organizationId={organizationId} />
      <SettingsModule firstOrgProfile extraSections={dataSections} />
    </div>
  )
}

function SettingsLoaded({
  organizationId,
  dataSections,
  title,
  description,
}: {
  organizationId: number
  dataSections: SettingsExtraSection[]
  title: string
  description: string
}) {
  const { t } = useTranslation()
  const { checkPermission, isAdmin, permissionsReady } = useRBAC()
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog()
  useSettingsModuleSubscription()
  const { orgId } = orgBigInts(organizationId)
  const [activeAction, setActiveAction] = useState<IntegrationSettingsAction | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  const { data: companyRows = [] } = useCompanies(organizationId, true)
  const linkedOptions = useMemo(() => {
    const companyOptions = recordOptions(companyRows as unknown as Record<string, unknown>[], (row) => row.name)
    return {
      companyId: companyOptions,
    }
  }, [companyRows])

  const updateGoogleDriveCredentials = useUpdateGoogleDriveCredentials(orgId)
  const updateWhatsappCredentials = useUpdateWhatsappCredentials(orgId)

  const isPending =
    updateGoogleDriveCredentials.isPending ||
    updateWhatsappCredentials.isPending

  const integrationActions: Array<{ id: IntegrationSettingsAction; title: string; description: string }> = [
    { id: "googleDriveCredentials", title: "Google Drive", description: "Update credentials reference for an existing connection." },
    { id: "whatsappCredentials", title: "WhatsApp", description: "Update credentials and webhook secret references." },
    { id: "createGoogleDriveConnection", title: "Create Google Drive", description: "Create a Google Drive connection record." },
    { id: "updateGoogleDriveConnection", title: "Update Google Drive", description: "Patch Google Drive sync and webhook settings." },
    { id: "deleteIntegration", title: "Delete integration", description: "Soft-delete a supported integration." },
    { id: "createWhatsappBusinessAccount", title: "Create WhatsApp account", description: "Create a WhatsApp Business connection." },
    { id: "connectWhatsapp", title: "Connect WhatsApp", description: "Link this system to an account, or list what is still missing." },
    { id: "updateWhatsappBusinessAccount", title: "Update WhatsApp account", description: "Patch WhatsApp Business settings." },
    { id: "deleteWhatsappBusinessAccount", title: "Delete WhatsApp account", description: "Soft-delete a WhatsApp Business account." },
    { id: "setWhatsappPrimaryAccount", title: "Primary WhatsApp account", description: "Set the organization primary account." },
  ]

  const handleSubmit = async (formData: Record<string, unknown>) => {
    if (!activeAction) return
    setSubmitError(null)
    setSuccessMessage(null)
    try {
      const submittedAction = activeAction
      let outcome: string | null = null
      if (activeAction === "googleDriveCredentials") {
        const credentialsReference = String(formData.credentialsReference ?? "").trim()
        if (!credentialsReference) throw new Error("Credentials reference is required")
        await updateGoogleDriveCredentials.mutateAsync({
          connectionId: formData.connectionId as string | number,
          credentialsReference,
        })
      } else if (activeAction === "whatsappCredentials") {
        const credentialsReference = String(formData.credentialsReference ?? "").trim()
        const webhookSecretReference = String(formData.webhookSecretReference ?? "").trim()
        if (!credentialsReference) throw new Error("Credentials reference is required")
        if (!webhookSecretReference) throw new Error("Webhook secret reference is required")
        await updateWhatsappCredentials.mutateAsync({
          accountId: formData.accountId as string | number,
          credentialsReference,
          webhookSecretReference,
        })
      } else if (activeAction === "createGoogleDriveConnection") {
        await createGoogleDriveConnection(orgId, {
          name: String(formData.name ?? ""),
          accountEmail: String(formData.accountEmail ?? ""),
          accountId: String(formData.accountId ?? ""),
          credentialsReference: String(formData.credentialsReference ?? ""),
          rootFolderId: optionalText(formData.rootFolderId),
          sharedDriveId: optionalText(formData.sharedDriveId),
          syncEnabled: Boolean(formData.syncEnabled),
          webhookEnabled: Boolean(formData.webhookEnabled),
          webhookUrl: optionalText(formData.webhookUrl),
          webhookSecretReference: optionalText(formData.webhookSecretReference),
          syncDirection: String(formData.syncDirection ?? "Bidirectional") as "UploadOnly" | "DownloadOnly" | "Bidirectional",
          syncFrequencyMinutes: Number(formData.syncFrequencyMinutes ?? 60),
          allowedFileTypes: csvList(formData.allowedFileTypes),
          maxFileSizeMb: Number(formData.maxFileSizeMb ?? 50),
        })
      } else if (activeAction === "updateGoogleDriveConnection") {
        await updateGoogleDriveConnection(orgId, toBigIntId(formData.connectionId, "Connection ID"), {
          name: optionalText(formData.name) ?? undefined,
          rootFolderId: optionalText(formData.rootFolderId),
          sharedDriveId: optionalText(formData.sharedDriveId),
          syncEnabled: formData.syncEnabled === undefined ? undefined : Boolean(formData.syncEnabled),
          autoSyncFiles: formData.autoSyncFiles === undefined ? undefined : Boolean(formData.autoSyncFiles),
          allowedFileTypes: csvList(formData.allowedFileTypes).length ? csvList(formData.allowedFileTypes) : undefined,
          maxFileSizeMb: formData.maxFileSizeMb === undefined || formData.maxFileSizeMb === "" ? undefined : Number(formData.maxFileSizeMb),
          webhookEnabled: formData.webhookEnabled === undefined ? undefined : Boolean(formData.webhookEnabled),
          webhookUrl: optionalText(formData.webhookUrl),
          syncDirection: formData.syncDirection ? (String(formData.syncDirection) as "UploadOnly" | "DownloadOnly" | "Bidirectional") : undefined,
          syncFrequencyMinutes:
            formData.syncFrequencyMinutes === undefined || formData.syncFrequencyMinutes === "" ? undefined : Number(formData.syncFrequencyMinutes),
        })
      } else if (activeAction === "deleteIntegration") {
        if (!(await confirmDialog({ description: "Delete this integration?" }))) return
        await deleteIntegration(
          orgId,
          toBigIntId(formData.integrationId, "Integration ID"),
          String(formData.integrationType ?? "GoogleDrive") as "GoogleDrive" | "WhatsAppBusiness",
        )
      } else if (activeAction === "createWhatsappBusinessAccount") {
        const params = toCreateWhatsAppBusinessAccountParams(formData)
        if (!params) throw new Error(i18n.t("common.paramsMapper.invalidWhatsappAccount"))
        await createWhatsAppBusinessAccount(orgId, params)
      } else if (activeAction === "updateWhatsappBusinessAccount") {
        const events = csvList(formData.subscribedWebhookEvents)
        await updateWhatsAppBusinessAccount(orgId, toBigIntId(formData.accountId, "Account ID"), {
          name: optionalText(formData.name) ?? undefined,
          displayName: optionalText(formData.displayName) ?? undefined,
          messagingEnabled: formData.messagingEnabled === undefined ? undefined : Boolean(formData.messagingEnabled),
          notificationsEnabled: formData.notificationsEnabled === undefined ? undefined : Boolean(formData.notificationsEnabled),
          templateMessagingEnabled: formData.templateMessagingEnabled === undefined ? undefined : Boolean(formData.templateMessagingEnabled),
          interactiveMessagingEnabled: formData.interactiveMessagingEnabled === undefined ? undefined : Boolean(formData.interactiveMessagingEnabled),
          defaultLanguage: optionalText(formData.defaultLanguage) ?? undefined,
          webhookEnabled: formData.webhookEnabled === undefined ? undefined : Boolean(formData.webhookEnabled),
          webhookUrl: optionalText(formData.webhookUrl),
          subscribedWebhookEvents: events.length ? events : undefined,
          dailyMessageLimit:
            formData.dailyMessageLimit === undefined || formData.dailyMessageLimit === "" ? undefined : Number(formData.dailyMessageLimit),
          templateNamespace: optionalText(formData.templateNamespace),
          mediaProvider: optionalText(formData.mediaProvider),
        })
      } else if (activeAction === "deleteWhatsappBusinessAccount") {
        if (!(await confirmDialog({ description: "Delete this WhatsApp Business account?" }))) return
        await deleteWhatsAppBusinessAccount(orgId, toBigIntId(formData.accountId, "Account ID"))
      } else if (activeAction === "connectWhatsapp") {
        outcome = await connectWhatsApp(
          toBigIntId(formData.accountId, "Account ID").toString(),
          toBigIntId(formData.companyId, "Company").toString(),
        )
      } else if (activeAction === "setWhatsappPrimaryAccount") {
        await setWhatsAppPrimaryAccount(orgId, toBigIntId(formData.accountId, "Account ID"))
      }
      const completed = integrationActions.find((action) => action.id === submittedAction)
      setSuccessMessage(outcome ?? `${completed?.title ?? "Settings action"} completed.`)
      setActiveAction(null)
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : String(e))
    }
  }

  const openAction = (id: IntegrationSettingsAction) => {
    setSubmitError(null)
    setSuccessMessage(null)
    setActiveAction(id)
  }

  const actionCards = (list: typeof integrationActions) => (
    <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
      {list.map((action) => (
        <button
          key={action.id}
          type="button"
          className="rounded-(--control-radius) border border-border bg-background px-(--panel-padding) py-(--item-padding) text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => openAction(action.id)}
        >
          <p className="text-sm font-medium">{action.title}</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{action.description}</p>
        </button>
      ))}
    </div>
  )

  const canManageAuditRules = permissionsReady && (isAdmin() || checkPermission("audit_rule", "read").allowed)
  const canManageSessions = permissionsReady && isAdmin()
  const canManageConsent = permissionsReady && (isAdmin() || checkPermission("privacy_consent", "read").allowed)
  const canManageOrgPermissions = permissionsReady && (isAdmin() || checkPermission("org_permission", "read").allowed)

  const governanceSections: SettingsExtraSection[] = [
    ...(canManageOrgPermissions
      ? [
          {
            id: "org-permissions",
            groupId: "organization" as const,
            title: t("settings.adminGovernance.permissions.sectionTitle", { defaultValue: "Direct permissions" }),
            description: t("settings.adminGovernance.permissions.description", {
              defaultValue:
                "Review and revoke explicit resource permission overrides. Use User Management and Roles & Permissions for standard role assignments.",
            }),
            icon: KeyRound,
            content: <OrgPermissionsPanel organizationId={organizationId} />,
          },
        ]
      : []),
    ...(canManageSessions
      ? [
          {
            id: "sessions",
            groupId: "organization" as const,
            title: t("settings.adminGovernance.sessions.title", { defaultValue: "User sessions" }),
            description: t("settings.adminGovernance.sessions.description", {
              defaultValue: "Review active and recent sign-in sessions across your organization and revoke access when needed.",
            }),
            icon: Users,
            content: <UserSessionsPanel organizationId={organizationId} />,
          },
        ]
      : []),
    ...(canManageConsent
      ? [
          {
            id: "privacy-consent",
            groupId: "organization" as const,
            title: t("settings.adminGovernance.consent.title", { defaultValue: "Privacy consent" }),
            description: t("settings.adminGovernance.consent.description", {
              defaultValue: "Track and update contact consent decisions for marketing and data processing.",
            }),
            icon: UserCheck,
            content: <PrivacyConsentPanel organizationId={organizationId} />,
          },
        ]
      : []),
    ...(canManageAuditRules
      ? [
          {
            id: "audit-rules",
            groupId: "platform" as const,
            title: t("settings.adminGovernance.auditRules.title", { defaultValue: "Audit rules" }),
            description: t("settings.adminGovernance.auditRules.description", {
              defaultValue: "Configure which tables and operations are automatically logged to the audit trail.",
            }),
            icon: ClipboardCheck,
            content: <AuditRulesPanel organizationId={organizationId} />,
          },
        ]
      : []),
  ]

  const extraSections: SettingsExtraSection[] = [
    {
      id: "finance-setup",
      groupId: "organization",
      title: "Company setup",
      description: "Review country, currency, units, VAT and historical-data choices together.",
      icon: Building2,
      content: <CompanySetupWorkspace organizationId={organizationId} />,
    },
    ...governanceSections,
    ...dataSections,
    mobileMoneySection(),
    {
      id: "integrations",
      groupId: "data",
      title: "Integrations",
      description:
        "Google Drive & WhatsApp Business: connect credentials, manage sync health, verification state, and primary WhatsApp accounts.",
      icon: Plug,
      content: (
        <section className="space-y-3 rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)">
          <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
            These administration forms use existing account IDs and credential references. Have them ready before configuring a connection.
          </p>
          {actionCards(integrationActions)}
        </section>
      ),
    },
  ]

  return (
    <div className="space-y-(--group-gap)">
      <DashboardHeader title={title} description={description} />
      {successMessage ? (
        <div role="status" className="rounded-(--panel-radius) border border-success/25 bg-success/10 px-3 py-2 text-sm text-success">
          {successMessage}
        </div>
      ) : null}
      <SettingsModule extraSections={extraSections} uploadInvoiceLogo={uploadInvoiceLogo} />

      {activeAction ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setActiveAction(null)
              setSubmitError(null)
            }
          }}
          config={withLinkedPickers(integrationActionForms[activeAction], linkedOptions)}
          // Connector forms carry account ids and credential references; keep them out of browser storage.
          draft={false}
          isPending={isPending}
          closeOnSubmit={false}
          submitError={submitError}
          onSubmit={handleSubmit}
        />
      ) : null}
      {confirmDialogNode}
    </div>
  )
}
