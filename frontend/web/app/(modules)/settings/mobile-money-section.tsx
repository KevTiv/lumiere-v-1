"use client"

import { useMemo, useRef, useState } from "react"
import {
  CheckCircle2Icon,
  CopyIcon,
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Smartphone,
  Trash2Icon,
} from "lucide-react"

import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import {
  useArchivePaymentAccount,
  useMobileMoneyConnections,
  useMtnLiveCollectionEnabled,
  useRotateMobileMoneyWebhook,
  useSandboxProvisionMomo,
  useSetupMobileMoney,
  useTestMobileMoneyConnection,
  useUpdateMobileMoneyConnection,
  type MobileMoneyConnectionView,
} from "@lumiere/query-hooks/hooks/accounting"
import { FormModal, InlineMeta, ProviderLogo, type SettingsExtraSection } from "@lumiere/ui"
import { momoRwandaSetupForm, momoWalletEditForm } from "@lumiere/ui/lib/accounting-form-configs"
import { mergeFieldDefaultValues } from "@lumiere/ui/lib/form-config-merge"
import { mergeModuleStates, moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { useCompanyHandoff } from "../../../lib/use-company-handoff"

/** Settings section builder matching `dataImportSection` (`SettingsExtraSection`). */
export function mobileMoneySection(): SettingsExtraSection {
  return {
    id: "mobile-money",
    groupId: "data",
    title: "Mobile Money",
    description:
      "MTN MoMo Rwanda: enter your wallet number or MoMoPay code, auto-provision accounting journals, and connect Direct API keys.",
    icon: Smartphone,
    content: <MobileMoneySection />,
  }
}

function asTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function isDirectApi(conn: MobileMoneyConnectionView): boolean {
  return conn.mode.toLowerCase() === "directapi" || conn.mode === "direct_api"
}

function isLive(conn: MobileMoneyConnectionView): boolean {
  return isDirectApi(conn) && conn.environment.toLowerCase() === "live"
}

type WalletEditFields = {
  mode?: unknown
  displayName?: unknown
  accountHolderName?: unknown
  showOnInvoices?: unknown
  subscriptionKey?: unknown
  apiUser?: unknown
  apiKey?: unknown
  approvalReference?: unknown
  approvedBy?: unknown
  evidenceReference?: unknown
  sandboxVerified?: unknown
}

type WalletSetupFields = {
  mode?: unknown
  environment?: unknown
  identifierKind?: unknown
  identifier?: unknown
  displayName?: unknown
  accountHolderName?: unknown
  showOnInvoices?: unknown
  enableInPos?: unknown
  autoProvisionAccounting?: unknown
  subscriptionKey?: unknown
  apiUser?: unknown
  apiKey?: unknown
}

function MobileMoneySection() {
  const { t } = useTranslation()
  const switchingCompany = useCompanyHandoff()
  const session = useErpSession()
  const organizationId = session.organizationId ? BigInt(session.organizationId) : 0n
  const companyId = session.activeCompanyId ? Number(session.activeCompanyId) : null

  const connectionsQuery = useMobileMoneyConnections(companyId)
  const connectionsState = moduleQueryState({
    ...connectionsQuery,
    isLoading: connectionsQuery.isPending,
  })
  const setupMutation = useSetupMobileMoney()
  const updateMutation = useUpdateMobileMoneyConnection()
  const liveEnabled = useMtnLiveCollectionEnabled(companyId).data === true
  const provisionSandbox = useSandboxProvisionMomo()
  const testMutation = useTestMobileMoneyConnection()
  const rotateWebhook = useRotateMobileMoneyWebhook()
  const archiveAccount = useArchivePaymentAccount(organizationId)

  const [setupOpen, setSetupOpen] = useState(false)
  const [formRevision, setFormRevision] = useState(0)
  const [formDefaults, setFormDefaults] = useState<WalletSetupFields>({})
  const liveValuesRef = useRef<WalletSetupFields>({})
  const [liveMode, setLiveMode] = useState<string>("manual")
  const [liveEnv, setLiveEnv] = useState<string>("sandbox")

  const [editing, setEditing] = useState<MobileMoneyConnectionView | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<number, { ok: boolean; text: string }>>({})
  const [copiedId, setCopiedId] = useState<number | null>(null)

  const setupConfig = useMemo(
    () => mergeFieldDefaultValues(momoRwandaSetupForm(t), formDefaults),
    [formDefaults, t],
  )

  // MTN's sandbox only takes EUR wallets and live collection only takes RWF.
  const editEnvironment = editing?.currencyCode === "EUR"
    ? "sandbox"
    : editing && (liveEnabled || isLive(editing)) ? "live" : null
  const editConfig = useMemo(
    () =>
      editing
        ? mergeFieldDefaultValues(
            momoWalletEditForm(t, {
              directApi: editEnvironment,
              needsEvidence: !isLive(editing),
              hasCredentials: editing.credentialsConfigured,
            }),
            {
              displayName: editing.displayName,
              accountHolderName: editing.accountHolderName ?? "",
              showOnInvoices: editing.showOnInvoices,
              mode: isDirectApi(editing) ? "direct_api" : "manual",
            },
          )
        : null,
    [editEnvironment, editing, t],
  )

  if (switchingCompany) {
    return <p role="status">{t("common.loading")}</p>
  }

  if (!companyId || !Number.isFinite(companyId) || companyId <= 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Select an active company to configure mobile-money wallets.
      </p>
    )
  }

  const connections = connectionsState.status === "ready" ? (connectionsQuery.data ?? []) : []

  const openSetupModal = () => {
    setFormError(null)
    setFormDefaults({})
    liveValuesRef.current = {}
    setLiveMode("manual")
    setLiveEnv("sandbox")
    setFormRevision((r) => r + 1)
    setSetupOpen(true)
  }

  const handleGenerateSandbox = async () => {
    setFormError(null)
    const current = liveValuesRef.current
    const subscriptionKey = asTrimmed(current.subscriptionKey)
    if (!subscriptionKey) {
      setFormError("Paste your MTN MoMo Sandbox Collections Primary Key first.")
      return
    }
    try {
      const res = await provisionSandbox.mutateAsync({ companyId, subscriptionKey })
      setFormDefaults({
        ...current,
        mode: "direct_api",
        environment: "sandbox",
        subscriptionKey,
        ...(res.apiUser ? { apiUser: res.apiUser } : {}),
        ...(res.apiKey ? { apiKey: res.apiKey } : {}),
      })
      setFormRevision((r) => r + 1)
      setNotice("Sandbox API User and API Key generated. Review and click Save MTN MoMo wallet.")
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to generate sandbox credentials.")
    }
  }

  const handleSetupSubmit = async (data: WalletSetupFields) => {
    setFormError(null)
    setNotice(null)
    const mode = asTrimmed(data.mode) === "direct_api" ? "direct_api" : "manual"
    const environment = asTrimmed(data.environment) === "live" ? "live" : "sandbox"
    const identifierKind = asTrimmed(data.identifierKind) === "merchant_code" ? "merchant_code" : "msisdn"
    const identifier = asTrimmed(data.identifier)
    if (!identifier) {
      const msg = "Enter a phone number or MoMoPay merchant code."
      setFormError(msg)
      throw new Error(msg)
    }
    try {
      await setupMutation.mutateAsync({
        companyId,
        providerCode: "Mtn",
        displayName: asTrimmed(data.displayName) || "MTN MoMo Rwanda",
        identifierKind,
        identifier,
        accountHolderName: asTrimmed(data.accountHolderName) || undefined,
        countryCode: "RW",
        currencyCode: mode === "direct_api" && environment === "sandbox" ? "EUR" : "RWF",
        mode,
        environment,
        showOnInvoices: data.showOnInvoices !== false,
        enableInPos: data.enableInPos === true,
        autoProvisionAccounting: data.autoProvisionAccounting !== false,
        credentials:
          mode === "direct_api"
            ? {
                subscriptionKey: asTrimmed(data.subscriptionKey),
                apiUser: asTrimmed(data.apiUser),
                apiKey: asTrimmed(data.apiKey),
              }
            : undefined,
      })
      setSetupOpen(false)
      setNotice(
        mode === "direct_api"
          ? "MTN MoMo wallet saved and credentials encrypted. Use Test connection below to verify."
          : "MTN MoMo wallet saved in Manual mode. You can add API keys anytime once MTN Rwanda approves Go-Live.",
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to save MTN MoMo wallet."
      setFormError(msg)
      throw err
    }
  }

  const handleEditSubmit = async (data: WalletEditFields) => {
    if (!editing) return
    setFormError(null)
    setNotice(null)
    const fail = (message: string) => {
      setFormError(message)
      throw new Error(message)
    }
    const direct = asTrimmed(data.mode) === "direct_api"
    if (direct && !editEnvironment) fail("Payment prompts are not switched on for this wallet.")
    const credentials = {
      subscriptionKey: asTrimmed(data.subscriptionKey) || undefined,
      apiUser: asTrimmed(data.apiUser) || undefined,
      apiKey: asTrimmed(data.apiKey) || undefined,
    }
    const entered = Object.values(credentials).filter(Boolean).length
    if (direct && !editing.credentialsConfigured && entered < 3) {
      fail("Enter the Primary Key, API User and API Key from your MTN MoMo account.")
    }
    const goingLive = direct && editEnvironment === "live" && !isLive(editing)
    if (goingLive && data.sandboxVerified !== true) {
      fail("Test a sandbox payment before taking real payments, then confirm it here.")
    }
    try {
      await updateMutation.mutateAsync({
        paymentAccountId: editing.paymentAccountId,
        companyId,
        displayName: asTrimmed(data.displayName) || editing.displayName,
        accountHolderName: asTrimmed(data.accountHolderName) || undefined,
        showOnInvoices: data.showOnInvoices === true,
        mode: direct ? "direct_api" : "manual",
        ...(direct && editEnvironment ? { environment: editEnvironment } : {}),
        ...(direct && entered > 0 ? { credentials } : {}),
        ...(goingLive
          ? {
              liveActivationEvidence: {
                approvalReference: asTrimmed(data.approvalReference),
                approvedBy: asTrimmed(data.approvedBy),
                evidenceReference: asTrimmed(data.evidenceReference),
                sandboxVerified: true,
              },
            }
          : {}),
      })
      setEditing(null)
      setNotice(direct ? "Wallet saved. Use Test connection below to check it with MTN." : "Wallet saved.")
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Unable to save the wallet.")
      throw err
    }
  }

  const handleTest = async (conn: MobileMoneyConnectionView) => {
    setActionError(null)
    try {
      const res = await testMutation.mutateAsync({
        paymentAccountId: conn.paymentAccountId,
        companyId,
      })
      setTestResults((prev) => ({
        ...prev,
        [conn.id]: res.ok
          ? {
              ok: true,
              text: `Connected (${res.data?.targetEnvironment ?? conn.targetEnvironment}${res.data?.currency ? ` · ${res.data.currency}` : ""})`,
            }
          : { ok: false, text: res.error ?? "Verification failed" },
      }))
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [conn.id]: { ok: false, text: err instanceof Error ? err.message : "Verification failed" },
      }))
    }
  }

  const handleCopyWebhook = async (conn: MobileMoneyConnectionView) => {
    if (!conn.webhookUrl) return
    await navigator.clipboard.writeText(conn.webhookUrl)
    setCopiedId(conn.id)
    setTimeout(() => setCopiedId((curr) => (curr === conn.id ? null : curr)), 2000)
  }

  const handleRotateWebhook = async (conn: MobileMoneyConnectionView) => {
    setActionError(null)
    try {
      await rotateWebhook.mutateAsync({ paymentAccountId: conn.paymentAccountId, companyId })
      setNotice("Webhook token rotated. Update the callback URL in your MTN Partner Portal.")
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to rotate webhook token.")
    }
  }

  const handleArchive = async (conn: MobileMoneyConnectionView) => {
    if (organizationId <= 0n) return
    setActionError(null)
    try {
      await archiveAccount.mutateAsync(BigInt(conn.paymentAccountId))
      void connectionsQuery.refetch()
      setNotice(`Archived ${conn.displayName}.`)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to archive payment account.")
    }
  }

  return (
    <div className="space-y-(--group-gap)">
      {notice ? (
        <div role="status" className="rounded-(--panel-radius) border border-success/25 bg-success/10 px-3 py-2 text-sm text-success">
          {notice}
        </div>
      ) : null}
      {actionError ? (
        <div role="alert" className="rounded-(--panel-radius) border border-destructive/35 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {actionError}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ProviderLogo provider="mtn-momo" size="md" />
              MTN MoMo Rwanda wallets
            </CardTitle>
            <CardDescription>
              API keys are stored encrypted and never returned to the browser.
            </CardDescription>
          </div>
          <CardAction>
            <Button size="sm" onClick={openSetupModal}>
              <PlusIcon data-icon="inline-start" />
              Add wallet
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-3">
          {connectionsState.status !== "ready" ? (
            connectionsState.status === "loading" ? (
              <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p>
            ) : (
              <ModuleDataNotice state={mergeModuleStates([connectionsState])} />
            )
          ) : connections.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon"><ProviderLogo provider="mtn-momo" size="lg" /></EmptyMedia>
                <EmptyTitle>No mobile-money wallets</EmptyTitle>
                <EmptyDescription>
                  Add your MTN MoMo phone number or MoMoPay code in Manual mode today, or connect Direct API keys for Request-to-Pay prompts.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button size="sm" onClick={openSetupModal}>
                  <PlusIcon data-icon="inline-start" />
                  Add MTN MoMo wallet
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            connections.map((conn) => {
              const test = testResults[conn.id]
              const isDirect = isDirectApi(conn)
              return (
                <div key={conn.id} className="space-y-2 rounded-(--panel-radius) bg-muted/30 p-(--panel-padding)">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <InlineMeta className="gap-x-2.5">
                        <p className="font-medium">{conn.displayName}</p>
                        {!conn.isActive ? (
                          <Badge variant="warning">{conn.status || "Inactive"}</Badge>
                        ) : null}
                        <span className="text-xs text-muted-foreground">
                          {isDirect ? `Direct API (${conn.environment})` : "Manual"}
                        </span>
                        <span className="font-mono text-xs text-muted-foreground">{conn.currencyCode}</span>
                      </InlineMeta>
                      <InlineMeta className="mt-1 text-sm text-muted-foreground">
                        <span>{conn.identifierKind === "merchant_code" ? "MoMoPay" : "Number"}: {conn.displayNumber}</span>
                        {conn.accountHolderName ? <span>{conn.accountHolderName}</span> : null}
                        {conn.showOnInvoices ? <span>Shown on invoices</span> : null}
                      </InlineMeta>
                      {conn.credentialsConfigured ? (
                        <InlineMeta className="mt-1 text-xs text-muted-foreground">
                          <span>API User: {conn.apiUserMasked ?? "configured"}</span>
                          <span>Subscription Key: {conn.subscriptionKeyHint ?? "configured"}</span>
                        </InlineMeta>
                      ) : null}
                      {conn.lastError ? (
                        <p className="mt-1 text-xs text-destructive">Last error: {conn.lastError}</p>
                      ) : null}
                      {test ? (
                        <p className={`mt-1 text-xs ${test.ok ? "text-success" : "text-destructive"}`}>
                          {test.ok ? <CheckCircle2Icon className="mr-1 inline size-3.5" /> : null}
                          {test.text}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {isDirect ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={testMutation.isPending}
                          onClick={() => void handleTest(conn)}
                        >
                          <ShieldCheckIcon data-icon="inline-start" />
                          Test connection
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setFormError(null)
                          setEditing(conn)
                        }}
                      >
                        <PencilIcon data-icon="inline-start" />
                        {t("common.edit")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={archiveAccount.isPending}
                        onClick={() => void handleArchive(conn)}
                      >
                        <Trash2Icon data-icon="inline-start" />
                        Archive
                      </Button>
                    </div>
                  </div>
                  {isDirect && conn.webhookUrl ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs">
                      <span className="font-medium">Webhook URL:</span>
                      <code className="truncate font-mono">{conn.webhookUrl}</code>
                      <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => void handleCopyWebhook(conn)}>
                        <CopyIcon className="mr-1 size-3.5" />
                        {copiedId === conn.id ? "Copied" : "Copy"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2"
                        disabled={rotateWebhook.isPending}
                        onClick={() => void handleRotateWebhook(conn)}
                      >
                        <RefreshCwIcon className="mr-1 size-3.5" />
                        Rotate
                      </Button>
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </CardContent>
      </Card>

      <FormModal
        key={`momo-setup-${formRevision}`}
        open={setupOpen}
        onOpenChange={(open) => {
          if (!open) setSetupOpen(false)
        }}
        config={setupConfig}
        draft={false}
        closeOnSubmit={false}
        isPending={setupMutation.isPending}
        submitError={setupOpen ? formError : null}
        onValuesChange={(values) => {
          liveValuesRef.current = values
          const m = asTrimmed(values.mode) || "manual"
          const e = asTrimmed(values.environment) || "sandbox"
          if (m !== liveMode) setLiveMode(m)
          if (e !== liveEnv) setLiveEnv(e)
        }}
        formLeadingActions={
          liveMode === "direct_api" && liveEnv === "sandbox" ? (
            <Button
              type="button"
              variant="outline"
              disabled={provisionSandbox.isPending || setupMutation.isPending}
              onClick={() => void handleGenerateSandbox()}
            >
              <KeyRoundIcon data-icon="inline-start" />
              {provisionSandbox.isPending ? "Generating…" : "Generate Sandbox API User & Key"}
            </Button>
          ) : undefined
        }
        onSubmit={handleSetupSubmit}
      />

      {editing && editConfig ? (
        <FormModal
          key={`momo-edit-${editing.id}`}
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null)
          }}
          config={editConfig}
          // Carries API keys; keep them out of browser storage.
          draft={false}
          closeOnSubmit={false}
          isPending={updateMutation.isPending}
          submitError={formError}
          onSubmit={handleEditSubmit}
        />
      ) : null}
    </div>
  )
}
