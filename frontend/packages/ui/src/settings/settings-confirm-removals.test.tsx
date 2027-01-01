import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  removeCustomField: vi.fn(),
  revokeDelegatedAdmin: vi.fn(),
  deleteAllowlist: vi.fn(),
  dismissInsight: vi.fn(),
  refetchScopes: vi.fn(),
}))

const stableT = (key: string, opts?: Record<string, unknown>) => {
  let text = (opts?.defaultValue as string | undefined) ?? key
  for (const [k, v] of Object.entries(opts ?? {})) {
    if (k !== "defaultValue") text = text.replace(`{{${k}}}`, String(v))
  }
  return text
}
const stableTranslation = { t: stableT }
const stableCompanies = [{ id: 1, name: "Lumiere HQ", code: "HQ", isParent: true }]
const stableEmpty: never[] = []
const stableScopes = [{ id: "scope-1", companyId: "1", userIdentity: "0xabc123", isActive: true }]
const stableUsers = [
  {
    id: "0xabc123",
    userOrgId: "1",
    primaryRoleId: "1",
    name: "Amina Uwase",
    email: "amina@lumiere.test",
    status: "active" as const,
    roles: ["1"],
    roleAssignments: [],
    createdAt: "",
    updatedAt: "",
  },
]

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => stableTranslation,
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ organizationId: 7, activeCompanyId: 1, activeCompanyReady: true }),
}))
vi.mock("@/lib/rbac-context", () => ({
  useRBAC: () => ({
    isAdmin: () => true,
    checkPermission: () => ({ allowed: true }),
  }),
}))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock("@lumiere/ui", async () => {
  const { mergeFieldDefaultValues } = await import("../lib/form-config-merge")
  return {
    CSV_IMPORT_CONTRACTS: {
      country: { resource: "country" },
      currency: { resource: "currency" },
      currencyRate: { resource: "currency_rate" },
      company: { resource: "company" },
      role: { resource: "role" },
      aiAgent: { resource: "ai_agent" },
    },
    CsvImportModal: () => null,
    csvImportForm: () => ({ id: "csv", title: "CSV", sections: [] }),
    FormModal: () => null,
    mergeFieldDefaultValues,
  }
})
vi.mock("@/lib/ai-agent-form-configs", () => ({
  aiAgentCreateFormConfig: () => ({ id: "create-agent", title: "Create agent", sections: [] }),
  aiAgentEditFormConfig: () => ({ id: "edit-agent", title: "Edit agent", sections: [] }),
}))
vi.mock("@/lib/ai-reducer-allowlist-form-configs", () => ({
  aiReducerAllowlistCreateFormConfig: () => ({ id: "create-allowlist", title: "Allowlist", sections: [] }),
}))
vi.mock("@lumiere/stdb/browser-http", () => ({
  stdbBrowserQuery: async () => [
    { id: 1, organizationId: 7, moduleId: "accounting", formId: "invoice", name: "Invoice", isActive: true },
  ],
}))
vi.mock("../forms/hooks/use-form-config", () => ({
  useUserCustomFields: () => ({
    customFields: [
      { fieldId: "custom:notes", name: "notes", label: "Customer Notes", type: "Text", isEnabled: true, order: 1 },
    ],
    addCustomField: vi.fn(),
    removeCustomField: mocks.removeCustomField,
    isLoading: false,
  }),
}))
vi.mock("@lumiere/query-hooks/hooks/auth", () => ({
  useDelegatedAdminScopes: () => ({
    data: stableScopes,
    refetch: mocks.refetchScopes,
  }),
  useGrantDelegatedAdminScope: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRevokeDelegatedAdminScope: () => ({ mutateAsync: mocks.revokeDelegatedAdmin, isPending: false }),
  useSettingsUsers: () => ({
    data: stableUsers,
  }),
}))
vi.mock("@lumiere/query-hooks/hooks/org-master-csv-imports", () => ({
  useOrgMasterCsvImportMutations: () => ({
    importCountry: { mutateAsync: vi.fn() },
    importCurrency: { mutateAsync: vi.fn() },
    importCurrencyRate: { mutateAsync: vi.fn() },
    importCompany: { mutateAsync: vi.fn() },
    importRole: { mutateAsync: vi.fn() },
    importAiAgent: { mutateAsync: vi.fn() },
  }),
}))
vi.mock("@lumiere/query-hooks/hooks/organization-company", () => ({
  useCompanies: () => ({ data: stableCompanies, isLoading: false }),
  useCompanyCountryPacks: () => ({ data: stableEmpty }),
  useCountryPackCatalog: () => ({ data: stableEmpty }),
  useCreateCompany: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateDataClassification: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateDataClassificationRule: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDataClassificationRules: () => ({ data: stableEmpty }),
  useDataClassifications: () => ({ data: stableEmpty }),
  useDeleteCompany: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useExecuteRetentionPurge: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSetCompanyCountryPack: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCompany: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCompanyAddress: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCompanyBusiness: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateCompanyHierarchy: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock("@lumiere/query-hooks/hooks/settings", () => ({
  useOrganization: () => ({ data: null }),
  useCurrencies: () => ({ data: [] }),
  useUpdateOrganization: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpsertOrganizationSettings: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateCountry: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateCurrency: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock("./country-pack-readiness-panel", () => ({ CountryPackReadinessPanel: () => null }))
vi.mock("./invoice-personalization-settings", () => ({ InvoicePersonalizationSettings: () => null }))
vi.mock("../forms/modular-form", () => ({ ModularForm: () => null }))
vi.mock("@lumiere/query-hooks/hooks/ai-agents", () => ({
  useAiAgents: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
  useCreateAiAgent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateAiTeamMember: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDismissAiInsight: () => ({ mutateAsync: mocks.dismissInsight, isPending: false }),
  useSetAiAgentActive: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSetAiAgentAction: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateAiAgent: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock("@lumiere/query-hooks/hooks/ai-reducer-allowlist", () => ({
  useAiReducerAllowlist: () => ({
    data: [
      {
        id: 14,
        reducerName: "create_sale_order",
        permissionResource: "sale_order",
        permissionAction: "create",
        enabled: true,
      },
    ],
    isLoading: false,
    refetch: vi.fn(),
  }),
  useCreateAiReducerAllowlist: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteAiReducerAllowlist: () => ({ mutateAsync: mocks.deleteAllowlist, isPending: false }),
  useSetAiReducerAllowlistEnabled: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock("@lumiere/query-hooks/hooks/ai-memory", () => ({
  useAiGatewayHealth: () => ({ mutate: vi.fn(), isPending: false }),
  useAiMemoryIngest: () => ({ mutate: vi.fn(), isPending: false }),
  useAiMemorySearch: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock("@/lib/api-fetch", () => ({
  apiFetch: async (url: string) => ({
    ok: true,
    json: async () => ({
      data: url.includes("ai-insights")
        ? [{ id: 99, title: "Slow moving stock", description: "Review warehouse A", severity: "Medium", dismissed: false }]
        : [],
    }),
  }),
}))

import { UserCustomFields } from "./user-custom-fields"
import { OrganizationSettings } from "./organization-settings"
import { AiSettings } from "./ai-settings"

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", RO)
  Element.prototype.scrollIntoView = () => {}
})
beforeEach(() => {
  mocks.removeCustomField.mockReset().mockResolvedValue(undefined)
  mocks.revokeDelegatedAdmin.mockReset().mockResolvedValue(undefined)
  mocks.deleteAllowlist.mockReset().mockResolvedValue(undefined)
  mocks.dismissInsight.mockReset().mockResolvedValue(undefined)
  mocks.refetchScopes.mockReset().mockResolvedValue(undefined)
})
afterEach(cleanup)

describe("Settings removal confirmation dialogs (#32)", () => {
  it("requires confirmation before deleting a personal custom field", async () => {
    render(<UserCustomFields />)
    const deleteBtn = await screen.findByRole("button", { name: "Delete Customer Notes" })
    fireEvent.click(deleteBtn)
    expect(mocks.removeCustomField).not.toHaveBeenCalled()

    const dialog = await screen.findByTestId("confirm-dialog")
    expect(dialog.textContent).toContain("Customer Notes")

    fireEvent.click(screen.getByTestId("confirm-dialog-cancel"))
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull())
    expect(mocks.removeCustomField).not.toHaveBeenCalled()

    fireEvent.click(deleteBtn)
    await screen.findByTestId("confirm-dialog")
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm"))
    await waitFor(() => expect(mocks.removeCustomField).toHaveBeenCalledExactlyOnceWith("custom:notes"))
  })

  it("names the person in the confirmation dialog before revoking delegated admin access", async () => {
    render(<OrganizationSettings />)
    const revokeBtn = await screen.findByRole("button", { name: "settings.organization.privacy.delegatedAdminRevoke" })
    fireEvent.click(revokeBtn)
    expect(mocks.revokeDelegatedAdmin).not.toHaveBeenCalled()

    const dialog = await screen.findByTestId("confirm-dialog")
    expect(dialog.textContent).toContain("Amina Uwase (amina@lumiere.test)")
    expect(dialog.textContent).toContain("Lumiere HQ")

    fireEvent.click(screen.getByTestId("confirm-dialog-cancel"))
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull())
    expect(mocks.revokeDelegatedAdmin).not.toHaveBeenCalled()

    fireEvent.click(revokeBtn)
    await screen.findByTestId("confirm-dialog")
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm"))
    await waitFor(() => expect(mocks.revokeDelegatedAdmin).toHaveBeenCalledExactlyOnceWith("scope-1"))
  })

  it("requires confirmation before deleting an AI allowlist entry or dismissing an insight", async () => {
    render(<AiSettings />)

    // 1. Allowlist entry removal
    const removeAllowlistBtn = await screen.findByRole("button", {
      name: "Remove create_sale_order from allowlist",
    })
    fireEvent.click(removeAllowlistBtn)
    expect(mocks.deleteAllowlist).not.toHaveBeenCalled()

    const allowlistDialog = await screen.findByTestId("confirm-dialog")
    expect(allowlistDialog.textContent).toContain("create_sale_order")
    fireEvent.click(screen.getByTestId("confirm-dialog-cancel"))
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull())
    expect(mocks.deleteAllowlist).not.toHaveBeenCalled()

    fireEvent.click(removeAllowlistBtn)
    await screen.findByTestId("confirm-dialog")
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm"))
    await waitFor(() => expect(mocks.deleteAllowlist).toHaveBeenCalledExactlyOnceWith(14))

    // 2. Insight dismissal
    const dismissBtn = await screen.findByRole("button", { name: "settings.ai.dismiss" })
    fireEvent.click(dismissBtn)
    expect(mocks.dismissInsight).not.toHaveBeenCalled()

    const insightDialog = await screen.findByTestId("confirm-dialog")
    expect(insightDialog.textContent).toContain("Slow moving stock")
    fireEvent.click(screen.getByTestId("confirm-dialog-confirm"))
    await waitFor(() =>
      expect(mocks.dismissInsight).toHaveBeenCalledExactlyOnceWith({ companyId: null, insightId: 99 }),
    )
  })
})
