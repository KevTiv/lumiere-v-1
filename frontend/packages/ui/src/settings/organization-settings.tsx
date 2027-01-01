"use client"
import { organizationCsvImportTable, trackedImportCompanyId } from "./organization-csv-import"

import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useConfirmDialog } from "@lumiere/ui/hooks/use-confirm-dialog"
import { toCreateCompanyParams } from "@lumiere/erp-shared/settings-create-params"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "sonner"
import { Building, Save, Cloud, MessageCircle, ExternalLink, Upload, Trash2 } from "lucide-react"
import { Spinner } from "@lumiere/ui/components/spinner"
import {
  useDelegatedAdminScopes,
  useGrantDelegatedAdminScope,
  useRevokeDelegatedAdminScope,
  useSettingsUsers,
} from "@lumiere/query-hooks/hooks/auth"
import { useOrgMasterCsvImportMutations } from "@lumiere/query-hooks/hooks/org-master-csv-imports"
import {
  useCompanies,
  useCompanyCountryPacks,
  useCountryPackCatalog,
  useCreateCompany,
  useCreateDataClassification,
  useCreateDataClassificationRule,
  useDataClassificationRules,
  useDataClassifications,
  useDeleteCompany,
  useExecuteRetentionPurge,
  useSetCompanyCountryPack,
  useUpdateCompany,
  useUpdateCompanyAddress,
  useUpdateCompanyBusiness,
  useUpdateCompanyHierarchy,
} from "@lumiere/query-hooks/hooks/organization-company"
import {
  useOrganization,
  useCurrencies,
  useUpdateOrganization,
  useUpsertOrganizationSettings,
  useCreateCountry,
  useCreateCurrency,
} from "@lumiere/query-hooks/hooks/settings"
import { useErpSession } from "@lumiere/erp-session"
import { CSV_IMPORT_CONTRACTS, CsvImportModal, csvImportForm, FormModal } from "@lumiere/ui"
import { hasValidOrganizationId } from "@/lib/org-scoped"
import { ModularForm } from "../forms/modular-form"
import { mergeFieldDefaultValues, mergeSelectOptionsByFieldName } from "../lib/form-config-merge"
import {
  organizationCompanyAddressForm,
  organizationCompanyBusinessForm,
  organizationCompanyCreateForm,
  organizationCompanyHierarchyForm,
  organizationCompanyLegalNameForm,
  organizationCompanyPickerForm,
  organizationPrivacyClassificationForm,
  organizationPrivacyRuleForm,
  withCompanyIdField,
} from "../lib/organization-company-form-configs"
import { createCountryForm, createCurrencyForm } from "../lib/settings-platform-form-configs"
import { useRBAC } from "@/lib/rbac-context"
import { useWorkspaceProfile } from "../lib/workspace-profile-context"
import { cn } from "@/lib/utils"
import { mergeModuleStates, moduleQueryState } from "../lib/module-data-state"
import { CountryPackReadinessPanel } from "./country-pack-readiness-panel"
import { InvoicePersonalizationSettings, type UploadInvoiceLogo } from "./invoice-personalization-settings"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select"

type OrgMasterCsvKind =
  | "country"
  | "currency"
  | "currencyRate"
  | "company"
  | "role"
  | "aiAgent"

function strVal(v: unknown): string {
  return v == null ? "" : String(v)
}

function normalizeIdentityKey(value: string): string {
  return value.trim().toLowerCase().replace(/^0x/, "")
}

function companyIdFromForm(data: Record<string, unknown>): string {
  return String(data.companyId ?? "").trim()
}

/**
 * Organization Settings Component
 *
 * Manages organization-level settings via the upsert_organization_settings reducer.
 * This connects to SpacetimeDB for persistent organization configuration.
 */
export function OrganizationSettings({
  uploadInvoiceLogo,
  onOpenIntegrations,
}: {
  uploadInvoiceLogo?: UploadInvoiceLogo
  onOpenIntegrations?: () => void
} = {}) {
  const { t } = useTranslation()
  const workspaceProfile = useWorkspaceProfile()
  const { confirm: confirmDialog, dialog: confirmDialogNode } = useConfirmDialog()
  const [isLoading, setIsLoading] = useState(false)
  const { organizationId, activeCompanyId, activeCompanyReady } = useErpSession()
  const [csvKind, setCsvKind] = useState<OrgMasterCsvKind | null>(null)
  const [referenceModal, setReferenceModal] = useState<"country" | "currency" | null>(null)
  const [referenceError, setReferenceError] = useState<string | null>(null)

  const orgReady = hasValidOrganizationId(organizationId)
  const orgId = orgReady ? organizationId : 0
  const orgBigInt = orgReady ? BigInt(organizationId) : 0n
  const csvImports = useOrgMasterCsvImportMutations(orgId)

  const { data: organization } = useOrganization(orgBigInt, { enabled: orgReady })
  const { data: currencies = [] } = useCurrencies()
  const { data: companies = [], isLoading: companiesLoading } = useCompanies(orgId, orgReady)
  const { data: dataClassifications = [] } = useDataClassifications(orgId, orgReady)
  const { data: dataClassificationRules = [] } = useDataClassificationRules(orgId, orgReady)

  const createCompany = useCreateCompany(orgId)
  const updateCompany = useUpdateCompany()
  const updateCompanyAddress = useUpdateCompanyAddress()
  const updateCompanyBusiness = useUpdateCompanyBusiness()
  const updateCompanyHierarchy = useUpdateCompanyHierarchy()
  const deleteCompany = useDeleteCompany()
  const setCompanyCountryPack = useSetCompanyCountryPack()
  const createDataClassification = useCreateDataClassification(orgId)
  const createDataClassificationRule = useCreateDataClassificationRule(orgId)
  const executeRetentionPurge = useExecuteRetentionPurge(orgId)
  const grantDelegatedAdmin = useGrantDelegatedAdminScope(orgBigInt)
  const revokeDelegatedAdmin = useRevokeDelegatedAdminScope(orgBigInt)
  const { data: delegatedAdminScopes = [], refetch: refetchDelegatedAdminScopes } =
    useDelegatedAdminScopes(orgBigInt)
  const upsertOrganizationSettings = useUpsertOrganizationSettings(orgBigInt)
  const updateOrganization = useUpdateOrganization(orgBigInt)
  const createCountry = useCreateCountry()
  const createCurrency = useCreateCurrency()
  const { checkPermission, isAdmin } = useRBAC()

  const [selectedCompanyId, setSelectedCompanyId] = useState("")
  const [privacyDcFormKey, setPrivacyDcFormKey] = useState(0)
  const [privacyRuleFormKey, setPrivacyRuleFormKey] = useState(0)
  const [delegatedAdminIdentity, setDelegatedAdminIdentity] = useState("")
  const [delegatedAdminError, setDelegatedAdminError] = useState<string | null>(null)

  const selectedCompany = useMemo(
    () => companies.find((x) => String(x.id) === selectedCompanyId),
    [companies, selectedCompanyId],
  )

  const selectedCompanyBigInt = useMemo(() => {
    if (!selectedCompanyId) return 0n
    try {
      return BigInt(selectedCompanyId)
    } catch {
      return 0n
    }
  }, [selectedCompanyId])

  const countryPackCatalog = useCountryPackCatalog(orgReady)
  const companyCountryPacks = useCompanyCountryPacks(selectedCompanyBigInt, orgReady && selectedCompanyBigInt > 0n)

  const legalNameDefaults = useMemo(
    () => ({ name: strVal(selectedCompany?.name) }),
    [selectedCompany],
  )

  const addressDefaults = useMemo(
    () => ({
      addressStreet: strVal(selectedCompany?.addressStreet),
      addressCity: strVal(selectedCompany?.addressCity),
      addressZip: strVal(selectedCompany?.addressZip),
      addressCountryCode: strVal(selectedCompany?.addressCountryCode),
    }),
    [selectedCompany],
  )

  const businessDefaults = useMemo(
    () => ({
      taxId: strVal(selectedCompany?.taxId),
      companyRegistry: strVal(selectedCompany?.companyRegistry),
    }),
    [selectedCompany],
  )

  const hierarchyDefaults = useMemo(
    () => ({
      isParent: Boolean(selectedCompany?.isParent),
      parentId:
        selectedCompany?.parentId != null ? String(selectedCompany.parentId) : "__none__",
    }),
    [selectedCompany],
  )

  const companyPickerFormConfig = useMemo(() => {
    const opts = companies.map((c) => ({
      value: String(c.id),
      label: `${strVal(c.name)} (${strVal(c.code)})`,
    }))
    const base = mergeSelectOptionsByFieldName(organizationCompanyPickerForm(t), "companyId", opts)
    return mergeFieldDefaultValues(base, {
      companyId: selectedCompanyId || opts[0]?.value || "",
    })
  }, [t, companies, selectedCompanyId])

  const legalNameFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(withCompanyIdField(organizationCompanyLegalNameForm(t)), {
        ...legalNameDefaults,
        companyId: selectedCompanyId,
      }),
    [t, legalNameDefaults, selectedCompanyId],
  )

  const hierarchyFormConfig = useMemo(() => {
    const base = withCompanyIdField(organizationCompanyHierarchyForm(t))
    const withOpts = mergeSelectOptionsByFieldName(base, "parentId", [
      { value: "__none__", label: t("settings.organization.company.noParent") },
      ...companies
        .filter((co) => String(co.id) !== selectedCompanyId)
        .map((co) => ({ value: String(co.id), label: strVal(co.name) })),
    ])
    return mergeFieldDefaultValues(withOpts, {
      ...hierarchyDefaults,
      companyId: selectedCompanyId,
    })
  }, [t, companies, selectedCompanyId, hierarchyDefaults])

  const createCompanyFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(withCompanyIdField(organizationCompanyCreateForm(t)), {
        companyId: selectedCompanyId,
      }),
    [t, selectedCompanyId],
  )

  const companyAddressFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(withCompanyIdField(organizationCompanyAddressForm(t)), {
        ...addressDefaults,
        companyId: selectedCompanyId,
      }),
    [t, addressDefaults, selectedCompanyId],
  )

  const companyBusinessFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(withCompanyIdField(organizationCompanyBusinessForm(t)), {
        ...businessDefaults,
        companyId: selectedCompanyId,
      }),
    [t, businessDefaults, selectedCompanyId],
  )

  const privacyDcFormConfig = useMemo(
    () => ({
      ...mergeFieldDefaultValues(organizationPrivacyClassificationForm(t), {
        name: "",
        level: "2",
        description: "",
        retentionDays: "",
        encryptionRequired: false,
      }),
      submitLabel: t("settings.organization.privacy.classificationTitle"),
    }),
    [t],
  )

  const privacyRuleFormConfig = useMemo(() => {
    const base = organizationPrivacyRuleForm(t)
    const opts = dataClassifications.map((row) => ({
      value: String(row.id),
      label: `${strVal(row.name)} (${t("settings.organization.privacy.ruleLevel", { level: strVal(row.level) })})`,
    }))
    const withOpts = mergeSelectOptionsByFieldName(base, "classificationId", opts)
    return {
      ...mergeFieldDefaultValues(withOpts, {
        tableName: "",
        columnName: "",
        classificationId: "",
        appliesTo: "all",
      }),
      submitLabel: t("settings.organization.privacy.ruleTitle"),
    }
  }, [t, dataClassifications])

  useEffect(() => {
    if (!companies.length) {
      setSelectedCompanyId("")
      return
    }
    if (activeCompanyReady === false) return
    const idSet = new Set(companies.map((c) => String(c.id)))
    if (selectedCompanyId && idSet.has(selectedCompanyId)) return
    if (activeCompanyId != null && idSet.has(String(activeCompanyId))) {
      setSelectedCompanyId(String(activeCompanyId))
      return
    }
    const sorted = [...companies].sort(
      (a, b) => Number(b.isParent) - Number(a.isParent) || Number(a.id) - Number(b.id),
    )
    setSelectedCompanyId(String(sorted[0].id))
  }, [companies, selectedCompanyId, activeCompanyId, activeCompanyReady])

  useEffect(() => {
    const c = companies.find((x) => String(x.id) === selectedCompanyId)
    if (!c) return
    setSettings((s) => ({
      ...s,
      address: {
        street: strVal(c.addressStreet),
        city: strVal(c.addressCity),
        state: s.address.state,
        zip: strVal(c.addressZip),
        country: strVal(c.addressCountryCode),
      },
      taxId: strVal(c.taxId),
      registrationNumber: strVal(c.companyRegistry),
    }))
  }, [selectedCompanyId, companies])

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    const titleKey: Record<OrgMasterCsvKind, string> = {
      country: "settings.organization.csvImport.countriesTitle",
      currency: "settings.organization.csvImport.currenciesTitle",
      currencyRate: "settings.organization.csvImport.currencyRatesTitle",
      company: "settings.organization.csvImport.companiesTitle",
      role: "settings.organization.csvImport.rolesTitle",
      aiAgent: "settings.organization.csvImport.aiAgentsTitle",
    }
    return csvImportForm(t, t(titleKey[csvKind]))
  }, [csvKind, t])

  const countryFormConfig = useMemo(() => createCountryForm(t), [t])
  const currencyFormConfig = useMemo(() => createCurrencyForm(t), [t])
  const canImportCsv = (kind: OrgMasterCsvKind) =>
    checkPermission(CSV_IMPORT_CONTRACTS[kind].resource, "create").allowed
  const canManageReference = isAdmin() || checkPermission("admin:organization", "manage").allowed
  const canManagePrivacyOps = isAdmin() || checkPermission("admin:organization", "manage").allowed
  const { data: orgUsers = [] } = useSettingsUsers(canManagePrivacyOps ? orgBigInt : 0n)
  const userByIdentity = useMemo(() => {
    const map = new Map<string, { name: string; email: string }>()
    for (const user of orgUsers) {
      const key = normalizeIdentityKey(user.id)
      if (key) map.set(key, { name: user.name.trim(), email: user.email.trim() })
    }
    return map
  }, [orgUsers])
  const delegatedAdminUserLabel = (identity: string) => {
    const matched = userByIdentity.get(normalizeIdentityKey(identity))
    if (!matched) return identity
    if (matched.name && matched.email && matched.name !== matched.email) {
      return `${matched.name} (${matched.email})`
    }
    return matched.name || matched.email || identity
  }

  const [settings, setSettings] = useState({
    name: "",
    description: "",
    defaultCurrency: "USD",
    timezone: "UTC",
    fiscalYearEnd: "",
    taxId: "",
    registrationNumber: "",
    address: {
      street: "",
      city: "",
      state: "",
      zip: "",
      country: "",
    },
    contact: {
      email: "",
      phone: "",
      website: "",
    },
  })

  const resolvedOrgCurrencyCode = useMemo(() => {
    const rawCurrencyId = organization?.currencyId ?? organization?.currency_id
    if (rawCurrencyId == null) return undefined
    const match = currencies.find((c) => String(c.id) === String(rawCurrencyId))
    const code = match?.code
    return typeof code === "string" && code.trim() ? code.trim().toUpperCase() : undefined
  }, [organization, currencies])

  useEffect(() => {
    if (!organization) return
    setSettings((s) => ({
      ...s,
      name: typeof organization.name === "string" ? organization.name : s.name,
      description: typeof organization.description === "string" ? organization.description : "",
      timezone:
        typeof organization.timezone === "string" && organization.timezone.trim()
          ? organization.timezone
          : s.timezone,
    }))
  }, [organization])

  useEffect(() => {
    if (!resolvedOrgCurrencyCode) return
    setSettings((s) =>
      s.defaultCurrency === resolvedOrgCurrencyCode
        ? s
        : { ...s, defaultCurrency: resolvedOrgCurrencyCode },
    )
  }, [resolvedOrgCurrencyCode])

  const handleSave = async () => {
    if (!orgReady) {
      toast.error(t("settings.organization.saveError"), {
        description: t("settings.organization.saveErrorDescription"),
      })
      return
    }
    setIsLoading(true)
    try {
      await upsertOrganizationSettings.mutateAsync(settings)

      toast.success(t("settings.organization.saveSuccess"), {
        description: t("settings.organization.saveSuccessDescription"),
      })
    } catch (error) {
      toast.error(t("settings.organization.saveError"), {
        description: error instanceof Error ? error.message : t("settings.organization.saveErrorDescription"),
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleUpdateOrganization = async () => {
    if (!orgReady) {
      toast.error(t("settings.organization.updateError"), {
        description: t("settings.organization.updateErrorDescription"),
      })
      return
    }
    setIsLoading(true)
    try {
      const normalizedCurrencyCode = settings.defaultCurrency.trim().toUpperCase()
      const matchedCurrency = normalizedCurrencyCode
        ? currencies.find(
            (c) =>
              typeof c.code === "string" &&
              c.code.trim().toUpperCase() === normalizedCurrencyCode &&
              c.id != null &&
              Number(c.id) > 0,
          )
        : undefined
      const payload: {
        name: string
        description: string
        timezone?: string
        currencyId?: bigint
      } = {
        name: settings.name,
        description: settings.description,
        timezone: settings.timezone.trim() || undefined,
      }
      if (matchedCurrency?.id != null) {
        payload.currencyId = BigInt(String(matchedCurrency.id))
      }
      await updateOrganization.mutateAsync(payload)

      toast.success(t("settings.organization.updateSuccess"), {
        description: t("settings.organization.updateSuccessDescription"),
      })
    } catch (error) {
      toast.error(t("settings.organization.updateError"), {
        description: error instanceof Error ? error.message : t("settings.organization.updateErrorDescription"),
      })
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className="space-y-(--group-gap)">
      <div className="flex items-center gap-4">
        <div className="p-(--panel-padding) rounded-(--panel-radius) bg-primary/10">
          <Building className="size-5 text-primary" />
        </div>
        <div>
          <h2 className="text-base font-semibold">{t("settings.organization.title")}</h2>
          <p className="text-muted-foreground">{t("settings.organization.description")}</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.organization.generalInfo")}</CardTitle>
          <CardDescription>{t("settings.organization.generalInfoDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="org-name">{t("settings.organization.name")}</Label>
              <Input
                id="org-name"
                value={settings.name}
                onChange={(e) => setSettings({ ...settings, name: e.target.value })}
                placeholder={t("settings.organization.namePlaceholder")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="org-currency">{t("settings.organization.defaultCurrency")}</Label>
              <Input
                id="org-currency"
                value={settings.defaultCurrency}
                onChange={(e) => setSettings({ ...settings, defaultCurrency: e.target.value })}
                placeholder="USD"
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="org-description">{t("settings.organization.description")}</Label>
            <Textarea
              id="org-description"
              value={settings.description}
              onChange={(e) => setSettings({ ...settings, description: e.target.value })}
              placeholder={t("settings.organization.descriptionPlaceholder")}
              rows={3}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={handleUpdateOrganization} disabled={isLoading} variant="outline" size="sm">
              {isLoading ? (
                <>
                  <Spinner aria-hidden="true" className="mr-2" />
                  {t("common.saving")}
                </>
              ) : (
                t("settings.organization.updateOrg")
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      {orgReady ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("settings.organization.company.cardTitle")}</CardTitle>
            <CardDescription>{t("settings.organization.company.cardDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {companiesLoading ? (
              <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
            ) : companies.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("settings.organization.company.empty")}</p>
            ) : (
              <>
                <ModularForm
                  key={`company-picker-${selectedCompanyId}-${companies.map((c) => c.id).join(",")}`}
                  config={companyPickerFormConfig}
                  className="max-w-xl"
                  onValuesChange={(v) => {
                    const id = String(v.companyId ?? "").trim()
                    if (id) setSelectedCompanyId(id)
                  }}
                />
                <div
                  className={cn("max-w-xl", updateCompany.isPending && "pointer-events-none opacity-50")}
                >
                  <ModularForm
                    key={`co-legal-${selectedCompanyId}`}
                    config={legalNameFormConfig}
                    className="max-w-xl"
                    onSubmit={async (data) => {
                      const cid = companyIdFromForm(data)
                      if (!cid) return
                      const name = String(data.name ?? "").trim()
                      await updateCompany.mutateAsync({
                        companyId: BigInt(cid),
                        organizationId: orgId,
                        params: { name },
                      })
                      toast.success(t("settings.organization.company.saveNameSuccess"))
                    }}
                  />
                </div>

                <div className="border-t border-divider pt-4 space-y-3">
                  <h4 className="text-sm font-semibold">{t("settings.organization.company.hierarchyTitle")}</h4>
                  <div
                    className={cn(
                      "max-w-xl",
                      updateCompanyHierarchy.isPending && "pointer-events-none opacity-50",
                    )}
                  >
                    <ModularForm
                      key={`co-hier-${selectedCompanyId}`}
                      config={hierarchyFormConfig}
                      className="max-w-xl"
                      onSubmit={async (data) => {
                        const cid = companyIdFromForm(data)
                        if (!cid) return
                        const raw = String(data.parentId ?? "__none__")
                        const params: { isParent: boolean; parentId?: bigint } = {
                          isParent: Boolean(data.isParent),
                        }
                        if (raw !== "" && raw !== "__none__") {
                          params.parentId = BigInt(raw)
                        }
                        await updateCompanyHierarchy.mutateAsync({
                          companyId: BigInt(cid),
                          organizationId: orgId,
                          params,
                        })
                        toast.success(t("settings.organization.company.saveHierarchySuccess"))
                      }}
                    />
                  </div>
                </div>

                <div className="border-t border-divider pt-4 space-y-3">
                  <h4 className="text-sm font-semibold">{t("settings.organization.company.createTitle")}</h4>
                  <p className="text-sm text-muted-foreground">{t("settings.organization.company.createHint")}</p>
                  <div
                    className={cn("max-w-xl", createCompany.isPending && "pointer-events-none opacity-50")}
                  >
                    <ModularForm
                      key={`co-create-${selectedCompanyId}`}
                      config={createCompanyFormConfig}
                      className="max-w-xl"
                      onSubmit={async (data) => {
                        const cid = companyIdFromForm(data)
                        if (!cid) throw new Error(t("common.formSubmit.validationFailed"))
                        const row = companies.find((c) => String(c.id) === cid)
                        if (row?.currencyId == null) {
                          throw new Error("The parent company does not have a currency")
                        }
                        const cur = BigInt(String(row.currencyId))
                        const params = toCreateCompanyParams(
                          {
                            ...data,
                            parentId: cid,
                            currencyId: cur,
                            fiscalYearEndMonth: 12,
                            fiscalYearEndDay: 31,
                            isParent: false,
                          },
                          { currencyId: cur },
                        )
                        if (!params) throw new Error(t("common.formSubmit.validationFailed"))
                        await createCompany.mutateAsync(params)
                        toast.success(t("settings.organization.company.createSuccess"))
                      }}
                    />
                  </div>
                </div>

                {companies.length > 1 ? (
                  <div className="border-t border-divider pt-4">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="gap-2"
                      disabled={deleteCompany.isPending || !selectedCompanyId}
                      onClick={async () => {
                        if (!selectedCompanyId) return
                        if (!(await confirmDialog({ description: t("settings.organization.company.deleteConfirm") }))) return
                        void deleteCompany
                          .mutateAsync({
                            companyId: BigInt(selectedCompanyId),
                            organizationId: orgId,
                          })
                          .then(() => toast.success(t("settings.organization.company.deleteSuccess")))
                          .catch((e) =>
                            toast.error(t("settings.organization.company.saveError"), {
                              description: e instanceof Error ? e.message : String(e),
                            }),
                          )
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                      {t("settings.organization.company.deleteButton")}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.organization.address")}</CardTitle>
          <CardDescription>{t("settings.organization.company.addressDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {orgReady && selectedCompanyId ? (
            <div
              className={cn(
                "max-w-xl",
                updateCompanyAddress.isPending && "pointer-events-none opacity-50",
              )}
            >
              <ModularForm
                key={`co-addr-${selectedCompanyId}`}
                config={companyAddressFormConfig}
                className="max-w-xl"
                onSubmit={async (data) => {
                  const cid = companyIdFromForm(data)
                  if (!cid) return
                  const street = String(data.addressStreet ?? "").trim()
                  const city = String(data.addressCity ?? "").trim()
                  const zip = String(data.addressZip ?? "").trim()
                  const country = String(data.addressCountryCode ?? "").trim()
                  await updateCompanyAddress.mutateAsync({
                    companyId: BigInt(cid),
                    organizationId: orgId,
                    params: {
                      addressStreet: street,
                      addressCity: city,
                      addressZip: zip,
                      addressCountryCode: country,
                    },
                  })
                  setSettings((s) => ({
                    ...s,
                    address: {
                      ...s.address,
                      street,
                      city,
                      zip,
                      country,
                    },
                  }))
                  toast.success(t("settings.organization.company.saveAddressSuccess"))
                }}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {orgReady
                ? t("settings.organization.company.empty")
                : t("common.noOrganization.description")}
            </p>
          )}
          <div className="space-y-2 max-w-xl pt-2 border-t border-divider">
            <Label htmlFor="org-state">{t("settings.organization.state")}</Label>
            <p className="text-xs text-muted-foreground">{t("settings.organization.stateOrgOnlyHint")}</p>
            <Input
              id="org-state"
              value={settings.address.state}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  address: { ...settings.address, state: e.target.value },
                })
              }
              placeholder={t("settings.organization.statePlaceholder")}
            />
          </div>
        </CardContent>
      </Card>

      {orgReady && selectedCompanyId ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("settings.organization.company.businessTitle")}</CardTitle>
            <CardDescription>{t("settings.organization.company.businessDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 max-w-xl">
            <div className={cn(updateCompanyBusiness.isPending && "pointer-events-none opacity-50")}>
              <ModularForm
                key={`co-biz-${selectedCompanyId}`}
                config={companyBusinessFormConfig}
                className="max-w-xl"
                onSubmit={async (data) => {
                  const cid = companyIdFromForm(data)
                  if (!cid) return
                  const taxId = String(data.taxId ?? "").trim()
                  const companyRegistry = String(data.companyRegistry ?? "").trim()
                  await updateCompanyBusiness.mutateAsync({
                    companyId: BigInt(cid),
                    organizationId: orgId,
                    params: { taxId, companyRegistry },
                  })
                  setSettings((s) => ({
                    ...s,
                    taxId,
                    registrationNumber: companyRegistry,
                  }))
                  toast.success(t("settings.organization.company.saveBusinessSuccess"))
                }}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      {orgReady ? <InvoicePersonalizationSettings organizationId={orgId} companyId={selectedCompanyId || null} companyName={strVal(selectedCompany?.name)} company={selectedCompany} uploadInvoiceLogo={uploadInvoiceLogo} /> : null}

      {orgReady && selectedCompanyId ? (
        <CountryPackReadinessPanel
          definitions={countryPackCatalog.data ?? []}
          activations={companyCountryPacks.data ?? []}
          companyCountryCode={strVal(selectedCompany?.addressCountryCode)}
          dataState={mergeModuleStates([moduleQueryState(countryPackCatalog), moduleQueryState(companyCountryPacks)])}
          isPending={setCompanyCountryPack.isPending}
          onEnabledChange={async (packKey, enabled) => {
            try {
              await setCompanyCountryPack.mutateAsync({
                companyId: selectedCompanyBigInt,
                organizationId: orgId,
                packKey,
                enabled,
              })
              toast.success(t("settings.organization.countryPacks.toggleSuccess"))
            } catch (e) {
              toast.error(t("settings.organization.countryPacks.toggleError"), {
                description: e instanceof Error ? e.message : String(e),
              })
            }
          }}
        />
      ) : null}

      {orgReady ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("settings.organization.privacy.cardTitle")}</CardTitle>
            <CardDescription>{t("settings.organization.privacy.cardDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-(--group-gap)">
            <ModularForm
              key={`privacy-dc-${privacyDcFormKey}`}
              config={privacyDcFormConfig}
              className="max-w-xl"
              onSubmit={async (data) => {
                try {
                  const retentionRaw = data.retentionDays
                  const retentionDays =
                    retentionRaw === "" || retentionRaw == null || Number.isNaN(Number(retentionRaw))
                      ? undefined
                      : Number(retentionRaw)
                  await createDataClassification.mutateAsync({
                    name: String(data.name ?? "").trim(),
                    level: Number(data.level),
                    description: String(data.description ?? "").trim() || undefined,
                    retentionDays,
                    encryptionRequired: Boolean(data.encryptionRequired),
                    metadata: undefined,
                  })
                  setPrivacyDcFormKey((k) => k + 1)
                  toast.success(t("settings.organization.privacy.classificationSuccess"))
                } catch (e) {
                  toast.error(t("settings.organization.company.saveError"), {
                    description: e instanceof Error ? e.message : String(e),
                  })
                }
              }}
            />
            {dataClassifications.length > 0 ? (
              <div className="text-sm space-y-1">
                <p className="font-medium">{t("settings.organization.privacy.classificationsHeading")}</p>
                <ul className="list-disc pl-5 text-muted-foreground">
                  {dataClassifications.map((row) => (
                    <li key={String(row.id)}>
                      {strVal(row.name)} (L{strVal(row.level)})
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("settings.organization.privacy.noClassifications")}
              </p>
            )}

            <div className="border-t border-divider pt-4 space-y-4">
              {dataClassifications.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("settings.organization.privacy.noClassificationsForRules")}
                </p>
              ) : (
                <ModularForm
                  key={`privacy-rule-${privacyRuleFormKey}`}
                  config={privacyRuleFormConfig}
                  className="max-w-xl"
                  onSubmit={async (data) => {
                    try {
                      await createDataClassificationRule.mutateAsync({
                        tableName: String(data.tableName ?? "").trim(),
                        columnName: String(data.columnName ?? "").trim() || undefined,
                        classificationId: BigInt(String(data.classificationId)),
                        appliesTo: String(data.appliesTo ?? "all"),
                        metadata: undefined,
                      })
                      setPrivacyRuleFormKey((k) => k + 1)
                      toast.success(t("settings.organization.privacy.ruleSuccess"))
                    } catch (e) {
                      toast.error(t("settings.organization.company.saveError"), {
                        description: e instanceof Error ? e.message : String(e),
                      })
                    }
                  }}
                />
              )}
            </div>
            {dataClassificationRules.length > 0 ? (
              <div className="text-sm space-y-1">
                <p className="font-medium">{t("settings.organization.privacy.rulesHeading")}</p>
                <ul className="list-disc pl-5 text-muted-foreground">
                  {dataClassificationRules.map((row) => {
                    const cls = dataClassifications.find((c) => String(c.id) === String(row.classificationId))
                    return (
                      <li key={String(row.id)}>
                        {strVal(row.tableName)}
                        {row.columnName != null && strVal(row.columnName) !== ""
                          ? `.${strVal(row.columnName)}`
                          : ""}{" "}
                        → {cls ? strVal(cls.name) : strVal(row.classificationId)}
                      </li>
                    )
                  })}
                </ul>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("settings.organization.privacy.noRules")}</p>
            )}

            {canManagePrivacyOps ? (
              <div className="space-y-4 border-t border-divider pt-6">
                <div>
                  <p className="font-medium">{t("settings.organization.privacy.delegatedAdminHeading")}</p>
                  <p className="text-sm text-muted-foreground">
                    {t("settings.organization.privacy.delegatedAdminDescription")}
                  </p>
                </div>
                <div className="grid max-w-xl gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="delegated-admin-company">{t("settings.organization.privacy.delegatedAdminCompany")}</Label>
                    <Select value={selectedCompanyId} onValueChange={setSelectedCompanyId}>
                      <SelectTrigger id="delegated-admin-company">
                        <SelectValue placeholder={t("settings.organization.privacy.delegatedAdminCompanyPlaceholder")} />
                      </SelectTrigger>
                      <SelectContent>
                        {companies.map((c) => (
                          <SelectItem key={String(c.id)} value={String(c.id)}>
                            {strVal(c.name)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="delegated-admin-identity">{t("settings.organization.privacy.delegatedAdminIdentity")}</Label>
                    <Input
                      id="delegated-admin-identity"
                      value={delegatedAdminIdentity}
                      onChange={(e) => setDelegatedAdminIdentity(e.target.value)}
                      placeholder={t("settings.organization.privacy.delegatedAdminIdentityPlaceholder")}
                    />
                  </div>
                  {delegatedAdminError ? (
                    <p className="text-sm text-destructive">{delegatedAdminError}</p>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    disabled={!selectedCompanyId || !delegatedAdminIdentity.trim() || grantDelegatedAdmin.isPending}
                    onClick={() => {
                      setDelegatedAdminError(null)
                      void grantDelegatedAdmin
                        .mutateAsync({
                          companyId: selectedCompanyId,
                          userIdentity: delegatedAdminIdentity.trim(),
                        })
                        .then(() => {
                          setDelegatedAdminIdentity("")
                          void refetchDelegatedAdminScopes()
                          toast.success(t("settings.organization.privacy.delegatedAdminGrantSuccess"))
                        })
                        .catch((error) => {
                          setDelegatedAdminError(error instanceof Error ? error.message : String(error))
                        })
                    }}
                  >
                    {t("settings.organization.privacy.delegatedAdminGrant")}
                  </Button>
                </div>
                {delegatedAdminScopes.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("settings.organization.privacy.delegatedAdminEmpty")}</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {delegatedAdminScopes.map((row) => {
                      const scopeId = String(row.id ?? "")
                      const companyId = String(row.companyId ?? "")
                      const companyName =
                        companies.find((c) => String(c.id) === companyId)?.name ?? companyId
                      const identity = String(row.userIdentity ?? "")
                      const personLabel = delegatedAdminUserLabel(identity)
                      const hasResolvedPerson = personLabel !== identity
                      const active = row.isActive !== false
                      return (
                        <li
                          key={scopeId}
                          className="flex items-center justify-between gap-3 rounded-(--panel-radius) bg-muted/30 px-3 py-2"
                        >
                          <div>
                            <div className="font-medium">{strVal(companyName)}</div>
                            {hasResolvedPerson ? (
                              <div className="text-sm text-foreground">{personLabel}</div>
                            ) : null}
                            <div className="font-mono text-xs text-muted-foreground">{identity}</div>
                            {!active ? (
                              <Badge variant="secondary" className="mt-1">
                                {t("settings.organization.privacy.delegatedAdminRevoked")}
                              </Badge>
                            ) : null}
                          </div>
                          {active ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={revokeDelegatedAdmin.isPending}
                              onClick={async () => {
                                const confirmed = await confirmDialog({
                                  title: t("settings.organization.privacy.delegatedAdminRevokeConfirmTitle", {
                                    defaultValue: "Revoke delegated administrator?",
                                  }),
                                  description: t("settings.organization.privacy.delegatedAdminRevokeConfirm", {
                                    user: personLabel,
                                    company: strVal(companyName),
                                    defaultValue:
                                      "Remove delegated administrator access for {{user}} on {{company}}?",
                                  }),
                                  confirmLabel: t("settings.organization.privacy.delegatedAdminRevoke", {
                                    defaultValue: "Revoke",
                                  }),
                                })
                                if (!confirmed) return
                                void revokeDelegatedAdmin
                                  .mutateAsync(scopeId)
                                  .then(() => {
                                    void refetchDelegatedAdminScopes()
                                    toast.success(t("settings.organization.privacy.delegatedAdminRevokeSuccess"))
                                  })
                                  .catch((error) => {
                                    toast.error(t("settings.organization.privacy.delegatedAdminRevokeError"), {
                                      description: error instanceof Error ? error.message : String(error),
                                    })
                                  })
                              }}
                            >
                              {t("settings.organization.privacy.delegatedAdminRevoke")}
                            </Button>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                )}

                <div className="space-y-2 border-t border-divider pt-6">
                  <p className="font-medium">{t("settings.organization.privacy.retentionPurgeHeading")}</p>
                  <p className="text-sm text-muted-foreground">
                    {t("settings.organization.privacy.retentionPurgeDescription")}
                  </p>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={executeRetentionPurge.isPending}
                    onClick={async () => {
                      if (!(await confirmDialog({ description: t("settings.organization.privacy.retentionPurgeConfirm") }))) return
                      void executeRetentionPurge
                        .mutateAsync()
                        .then(() => {
                          toast.success(t("settings.organization.privacy.retentionPurgeSuccess"))
                        })
                        .catch((error) => {
                          toast.error(t("settings.organization.privacy.retentionPurgeError"), {
                            description: error instanceof Error ? error.message : String(error),
                          })
                        })
                    }}
                  >
                    {executeRetentionPurge.isPending ? (
                      <>
                        <Spinner aria-hidden="true" className="mr-2" />
                        {t("settings.organization.privacy.retentionPurgeRunning")}
                      </>
                    ) : (
                      t("settings.organization.privacy.retentionPurgeAction")
                    )}
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("settings.organization.contact")}</CardTitle>
          <CardDescription>{t("settings.organization.contactDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="org-email">{t("settings.organization.email")}</Label>
              <Input
                id="org-email"
                type="email"
                value={settings.contact.email}
                onChange={(e) => setSettings({
                  ...settings,
                  contact: { ...settings.contact, email: e.target.value }
                })}
                placeholder={t("settings.organization.emailPlaceholder")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="org-phone">{t("settings.organization.phone")}</Label>
              <Input
                id="org-phone"
                value={settings.contact.phone}
                onChange={(e) => setSettings({
                  ...settings,
                  contact: { ...settings.contact, phone: e.target.value }
                })}
                placeholder={t("settings.organization.phonePlaceholder")}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="org-website">{t("settings.organization.website")}</Label>
            <Input
              id="org-website"
              value={settings.contact.website}
              onChange={(e) => setSettings({
                ...settings,
                contact: { ...settings.contact, website: e.target.value }
              })}
              placeholder={t("settings.organization.websitePlaceholder")}
            />
          </div>
        </CardContent>
      </Card>

      {hasValidOrganizationId(organizationId) ? (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-primary/10">
                <Upload className="h-5 w-5 text-primary" />
              </div>
              <div>
                <CardTitle>{t("settings.organization.csvImport.sectionTitle")}</CardTitle>
                <CardDescription>{t("settings.organization.csvImport.sectionDescription")}</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {canImportCsv("country") ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCsvKind("country")}>
                {t("settings.organization.csvImport.toolbarCountries")}
              </Button>
            ) : null}
            {canImportCsv("currency") ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCsvKind("currency")}>
                {t("settings.organization.csvImport.toolbarCurrencies")}
              </Button>
            ) : null}
            {canManageReference ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setReferenceError(null)
                    setReferenceModal("country")
                  }}
                >
                  {t("settings.adminOps.reference.createCountryButton")}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setReferenceError(null)
                    setReferenceModal("currency")
                  }}
                >
                  {t("settings.adminOps.reference.createCurrencyButton")}
                </Button>
              </>
            ) : null}
            {canImportCsv("currencyRate") ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCsvKind("currencyRate")}>
                {t("settings.organization.csvImport.toolbarCurrencyRates")}
              </Button>
            ) : null}
            {canImportCsv("company") ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCsvKind("company")}>
                {t("settings.organization.csvImport.toolbarCompanies")}
              </Button>
            ) : null}
            {canImportCsv("role") ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCsvKind("role")}>
                {t("settings.organization.csvImport.toolbarRoles")}
              </Button>
            ) : null}
            {workspaceProfile === "full" && canImportCsv("aiAgent") ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCsvKind("aiAgent")}>
                {t("settings.organization.csvImport.toolbarAiAgents")}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* Integrations */}
      <Card>
        <CardHeader>
          <CardTitle>{t("settings.organization.integrations.title")}</CardTitle>
          <CardDescription>{t("settings.organization.integrations.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-(--group-gap)">
          {/* Google Drive Integration */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between p-(--panel-padding) bg-muted/30 rounded-(--panel-radius)">
            <div className="flex items-start gap-4">
              <div className="p-2 rounded-md bg-info/10">
                <Cloud className="h-5 w-5 text-info" />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <h4 className="font-semibold">{t("settings.organization.integrations.googleDrive.title")}</h4>
                  <Badge variant="secondary">
                    {t("settings.organization.integrations.vaultManaged", { defaultValue: "Secret reference required" })}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t("settings.organization.integrations.googleDrive.description")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("settings.organization.integrations.googleDrive.inlineDisabledNotice", {
                    defaultValue:
                      "Inline raw-token storage is disabled because credentials require a server-side secret reference (vault route) and an existing Google Drive connection ID. Create or update connections in Settings → Integrations.",
                  })}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={onOpenIntegrations}
              disabled={!onOpenIntegrations}
            >
              <ExternalLink className="h-4 w-4 mr-2" />
              {onOpenIntegrations
                ? t("settings.organization.integrations.openIntegrations", { defaultValue: "Open Integrations" })
                : t("settings.organization.integrations.manageInIntegrations", { defaultValue: "Manage in Integrations" })}
            </Button>
          </div>

          {/* WhatsApp Integration */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between p-(--panel-padding) bg-muted/30 rounded-(--panel-radius)">
            <div className="flex items-start gap-4">
              <div className="p-2 rounded-md bg-success/10">
                <MessageCircle className="h-5 w-5 text-success" />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <h4 className="font-semibold">{t("settings.organization.integrations.whatsapp.title")}</h4>
                  <Badge variant="secondary">
                    {t("settings.organization.integrations.vaultManaged", { defaultValue: "Secret reference required" })}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t("settings.organization.integrations.whatsapp.description")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("settings.organization.integrations.whatsapp.inlineDisabledNotice", {
                    defaultValue:
                      "Inline raw API key storage is disabled because credentials require server-side secret references (vault route for credentials and webhook secret) and an existing WhatsApp Business account ID. Create or update accounts in Settings → Integrations.",
                  })}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={onOpenIntegrations}
              disabled={!onOpenIntegrations}
            >
              <ExternalLink className="h-4 w-4 mr-2" />
              {onOpenIntegrations
                ? t("settings.organization.integrations.openIntegrations", { defaultValue: "Open Integrations" })
                : t("settings.organization.integrations.manageInIntegrations", { defaultValue: "Manage in Integrations" })}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={isLoading} size="lg">
          {isLoading ? (
            <>
              <Spinner aria-hidden="true" className="mr-2" />
              {t("common.saving")}
            </>
          ) : (
            <>
              <Save className="mr-2 h-4 w-4" />
              {t("settings.organization.saveSettings")}
            </>
          )}
        </Button>
      </div>

      {csvKind && csvFormConfig && hasValidOrganizationId(organizationId) ? (
        <CsvImportModal
          organizationId={orgBigInt}
          tableName={organizationCsvImportTable(csvKind)}
          trackedImport={{
            companyId: trackedImportCompanyId(activeCompanyId, activeCompanyReady),
          }}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          columns={CSV_IMPORT_CONTRACTS[csvKind]}
          templateFileName={`organization-${csvKind}-import-template.csv`}
          onImport={async (text) => {
            if (csvKind === "country") await csvImports.importCountry.mutateAsync(text)
            else if (csvKind === "currency") await csvImports.importCurrency.mutateAsync(text)
            else if (csvKind === "currencyRate") await csvImports.importCurrencyRate.mutateAsync(text)
            else if (csvKind === "company") await csvImports.importCompany.mutateAsync(text)
            else if (csvKind === "role") await csvImports.importRole.mutateAsync(text)
            else await csvImports.importAiAgent.mutateAsync(text)
            toast.success(t("settings.organization.csvImport.successTitle"), {
              description: t("settings.organization.csvImport.successDescription"),
            })
          }}
        />
      ) : null}

      {referenceModal ? (
        <FormModal
          open
          onOpenChange={(open) => {
            if (!open) {
              setReferenceModal(null)
              setReferenceError(null)
            }
          }}
          config={referenceModal === "country" ? countryFormConfig : currencyFormConfig}
          isPending={createCountry.isPending || createCurrency.isPending}
          closeOnSubmit={false}
          submitError={referenceError}
          onSubmit={async (data) => {
            setReferenceError(null)
            try {
              if (referenceModal === "country") {
                await createCountry.mutateAsync({
                  code: String(data.code ?? ""),
                  params: {
                    name: String(data.name ?? ""),
                    iso3: String(data.iso3 ?? ""),
                    numcode: Number(data.numcode ?? 0),
                    phoneCode: String(data.phoneCode ?? ""),
                    officialName: null,
                    currencyId: null,
                    languageCodes: [],
                    isActive: Boolean(data.isActive),
                    metadata: null,
                  },
                })
              } else {
                await createCurrency.mutateAsync({
                  code: String(data.code ?? ""),
                  params: {
                    name: String(data.name ?? ""),
                    symbol: String(data.symbol ?? ""),
                    decimalPlaces: Number(data.decimalPlaces ?? 2),
                    roundingFactor: 0.01,
                    position: String(data.position ?? "before"),
                    active: Boolean(data.active),
                    metadata: null,
                  },
                })
              }
              toast.success(t("settings.adminOps.success"))
              setReferenceModal(null)
            } catch (e) {
              setReferenceError(e instanceof Error ? e.message : String(e))
            }
          }}
        />
      ) : null}
      {confirmDialogNode}
    </div>
  )
}
