"use client"

import { useEffect, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { I18nProvider, useTranslation } from "@lumiere/i18n"
import { RBACProvider } from "../../../../../packages/ui/src/lib/rbac-context"
import { ThemeProvider, useTheme } from "../../../../../packages/ui/src/components/theme-provider"
import { Button } from "../../../../../packages/ui/src/components/button"
import { FormModal } from "../../../../../packages/ui/src/forms/form-modal"
import { newPricelistItemForm, newSaleOrderForm } from "../../../../../packages/ui/src/lib/sales-form-configs"
import { newProductForm, newProductPackagingForm, newReplenishmentRuleForm } from "../../../../../packages/ui/src/lib/inventory-form-configs"
import { newFleetVehicleForm } from "../../../../../packages/ui/src/lib/fleet-form-configs"
import { mergeSelectOptionsForFields } from "../../../../../packages/ui/src/lib/form-config-merge"
import { withFormChoiceSetup } from "../../../../../packages/ui/src/lib/form-choice-setup"
import { WorkflowSetup, BatchProgress } from "../../../../app/(modules)/farm-batches/batch-workflows"
import { CreateFarmBatchForm, FarmEventForm } from "../../../../app/(modules)/farm-batches/farm-forms"


function UsabilityForms() {
  const { t } = useTranslation()
  const { setTheme, resolvedTheme } = useTheme()
  const [hydrated, setHydrated] = useState(false)
  const [active, setActive] = useState<"quotation" | "product" | "vehicle" | "pricing" | "replenishment" | "packaging" | "split" | null>(null)
  const [farm, setFarm] = useState<"batch" | "event" | null>(null)
  const workflow = {
    id: "8", name: "Bakery", kind: "production" as const,
    steps: [{ name: "Mix", unit: "" }, { name: "Bake", unit: "kg" }],
  }
  const [automation, setAutomation] = useState<"ready" | "uncertain" | "verified">()
  const [service, setService] = useState(false)
  const [production, setProduction] = useState(false)
  const [attempts, setAttempts] = useState(0)
  useEffect(() => setHydrated(true), [])
  const one = [{ value: "7", label: "Synthetic available choice" }]
  const pricing = newPricelistItemForm(t)
  for (const section of pricing.sections) {
    section.fields = section.fields.map((field) => field.name === "productId"
      ? { ...field, label: "Produto específico selecionado para aplicação desta regra de preço" }
      : field)
  }
  const forms = {
    quotation: withFormChoiceSetup(mergeSelectOptionsForFields(newSaleOrderForm(t), {
      partnerId: one, warehouseId: one,
    }), {
      pricelistId: {
        ready: true,
        message: "Create a price list in a separate tab, then return. Your quotation stays open.",
        action: { href: "/usability-forms?setup=pricelists", label: "Open price lists" },
      },
    }),
    product: mergeSelectOptionsForFields(newProductForm(t), {
      categId: one, uomId: one, uomPoId: one, pricelistId: one,
    }),
    vehicle: newFleetVehicleForm(t),
    pricing,
    split: pricing,
    replenishment: newReplenishmentRuleForm(t),
    packaging: newProductPackagingForm(t),
  }
  return <main className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
    <p data-testid="usability-forms-disclosure" data-hydrated={hydrated} className="text-sm text-muted-foreground">Synthetic production forms — no ERP requests or saved records</p>
    <h1 className="text-2xl font-semibold">Alpha form usability review</h1>
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => setActive("quotation")}>New quotation</Button>
      <Button onClick={() => setActive("product")}>New product</Button>
      <Button onClick={() => setActive("vehicle")}>Add vehicle</Button>
      <Button onClick={() => setActive("pricing")}>Price rule columns</Button>
      <Button onClick={() => setActive("split")}>Price rule review</Button>
      <Button onClick={() => setActive("replenishment")}>Replenishment columns</Button>
      <Button onClick={() => setActive("packaging")}>Packaging columns</Button>
      <Button onClick={() => setFarm("batch")}>New farm batch fixture</Button>
      <Button onClick={() => setFarm("event")}>Record farm event fixture</Button>
      <Button variant="outline" onClick={() => setTheme("light")}>Light theme</Button>
      <Button variant="outline" onClick={() => setTheme("dark")}>Dark theme</Button>
    </div>
    <WorkflowSetup companyId="1" workflows={[workflow]} onSaved={() => {}} />
    <Button onClick={() => setProduction(true)}>New production batch fixture</Button>
    {production && <CreateFarmBatchForm companyId="1" workflows={[workflow]}
      onClose={() => setProduction(false)} onSaved={() => setProduction(false)} />}
    <Button onClick={() => setService(true)}>Service job fixture</Button>
    <Button onClick={() => setAutomation("ready")}>Payroll step fixture</Button>
    {automation ? <BatchProgress companyId="1" locale="en" canComplete canReview
      onSaved={() => setAutomation(automation === "ready" ? "uncertain" : "verified")} batch={{
      id: "5", revision: 3, reference: "S5", productName: "Repairs", location: "Workshop",
      workflow: {
        id: "10", name: "Team payroll", kind: "service", steps: [
          { name: "Review work", unit: "" },
          { name: "Post wages", unit: "", automation: { kind: "payroll" }, review: true },
        ],
      }, liveHeadcount: null, startDate: "2026-01-01", asOf: "2026-01-03", events: [],
      completions: [{ stepNumber: 1, businessDate: "2026-01-02", quantity: null, note: null },
        ...(automation === "ready" ? [] : [{
          stepNumber: 2, businessDate: "2026-01-03", quantity: null, note: null,
          automation: { kind: "payroll" as const, status: automation, resultId: automation === "verified" ? "48" : null },
          details: { record: { source: "payslip" as const, id: "91" } },
        }])],
    }} /> : service ? <BatchProgress companyId="1" locale="en" canComplete onSaved={() => {}} batch={{
      id: "4", revision: 2, reference: "S4", productName: "Repairs", location: "Workshop",
      workflow: {
        id: "9", name: "Repairs", kind: "service", steps: [
          { name: "Inspect", unit: "" },
          { name: "Deliver", unit: "", fields: [{ label: "Report", kind: "text" }], source: "task" },
        ],
      }, liveHeadcount: null, startDate: "2026-01-01", asOf: "2026-01-03", events: [],
      completions: [{ stepNumber: 1, businessDate: "2026-01-02", quantity: null, note: null }],
    }} /> : <BatchProgress companyId="1" locale="en" canComplete onSaved={() => {}} batch={{
      id: "3", revision: 2, reference: "B3", productName: "Bread", location: "Kitchen",
      workflow, liveHeadcount: null, startDate: "2026-01-01", asOf: "2026-01-03", events: [],
      completions: [{ stepNumber: 1, businessDate: "2026-01-02", quantity: null, note: "Mixed" }],
    }} />}
    <output data-testid="usability-forms-theme">{resolvedTheme}</output>
    <output data-testid="usability-forms-attempts">{attempts} synthetic save attempts</output>
    {active ? <FormModal
      open
      config={forms[active]}
      renderPreview={active === "split" ? () => <p>Example price rule</p> : undefined}
      onOpenChange={(open) => { if (!open) setActive(null) }}
      draft={false}
      showSubmitSuccessToast={false}
      onSubmit={async () => { setAttempts((count) => count + 1); throw new Error("Synthetic save rejected; keep the entered values.") }}
    /> : null}
    {farm === "batch" ? <CreateFarmBatchForm companyId="1" onClose={() => setFarm(null)} onSaved={() => setFarm(null)} /> : null}
    {farm === "event" ? <FarmEventForm
      companyId="1"
      batch={{ id: "2", reference: "Synthetic batch", species: "poultry", startDate: "2026-11-01", location: "House A", revision: 1, liveHeadcount: 40 }}
      initialKind="mortality"
      prefill={{ businessDate: "2026-11-09", count: 1 }}
      onClose={() => setFarm(null)}
      onSaved={() => setFarm(null)}
    /> : null}
  </main>
}

export default function UsabilityFormsFixture() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return <QueryClientProvider client={client}><I18nProvider language="en"><RBACProvider useDefaultFixtures><ThemeProvider defaultTheme="light" storageKey="usability-fixture-theme"><UsabilityForms /></ThemeProvider></RBACProvider></I18nProvider></QueryClientProvider>
}
