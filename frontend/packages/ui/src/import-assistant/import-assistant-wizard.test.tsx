import { createHash, webcrypto } from "node:crypto"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ModuleDataState } from "../lib/module-data-state"
import { ImportAssistantWizard } from "./import-assistant-wizard"
import { SALE_ORDER_IMPORT_BUNDLE } from "@lumiere/erp-shared/csv-import-bundles"

const hooks = vi.hoisted(() => {
  const mutation = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false, reset: vi.fn() })
  return {
    analyze: mutation(), preview: mutation(), save: mutation(), remove: mutation(), finalize: mutation(), rollback: mutation(),
    templates: { data: [], isLoading: false, refetch: vi.fn() },
    jobs: {
      data: [
        { id: 42, organizationId: 1, status: "success", tableName: "contact" },
        { id: 41, organizationId: 1, status: "success", tableName: "contact" },
        { id: 22, organizationId: 1, status: "success", tableName: "sale_order" },
        { id: 23, organizationId: 1, status: "success", tableName: "sale_order_line" },
      ],
      isLoading: false,
      refetch: vi.fn(),
    },
    errors: { data: [], isLoading: false, refetch: vi.fn() },
  }
})

vi.mock("@lumiere/i18n", async (importOriginal) => ({ ...(await importOriginal<typeof import("@lumiere/i18n")>()), useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }) }))
vi.mock("@lumiere/query-hooks/hooks/ai-import-mapping", () => ({
  useAnalyzeImportMapping: () => ({ ...hooks.analyze }),
  usePreviewImportMapping: () => ({ ...hooks.preview }),
}))
vi.mock("@lumiere/query-hooks/hooks/import-mapping-templates", () => ({
  importMappingTemplateMatchesHeaders: () => false,
  templatesForEntity: () => [],
  useImportMappingTemplates: () => hooks.templates,
  useSaveImportMappingTemplate: () => hooks.save,
  useDeleteImportMappingTemplate: () => hooks.remove,
  useFinalizeImportAssistantJob: () => hooks.finalize,
}))
vi.mock("@lumiere/query-hooks/hooks/import-jobs", () => ({
  errorsForJob: () => [],
  jobsForEntity: (rows: unknown[]) => rows,
  useImportJobs: () => hooks.jobs,
  useImportJobErrors: () => hooks.errors,
  useRollbackImportJob: () => hooks.rollback,
}))
vi.mock("./import-mapping-table", () => ({
  headersForMapping: (headers: string[]) => headers,
  lineAnalysisFromBundle: () => null,
  mappingRecordFromAnalysis: () => ({ name: "name" }),
  mappingRecordFromLineBundle: () => ({}),
  ImportMappingTable: () => <div>Draft mapping</div>,
}))
vi.mock("./import-template-controls", () => ({
  selectedTemplateRow: () => null, priorMappingsFromTemplate: () => undefined,
  ImportTemplateControls: () => null,
}))
vi.mock("./import-preview-grid", () => ({ ImportPreviewGrid: () => <div>Unsubmitted CSV preview</div> }))
vi.mock("./import-job-history-panel", () => ({ ImportJobHistoryPanel: () => null }))
vi.mock("./import-job-status-panel", () => ({
  ImportJobStatusPanel: ({ job }: { job?: { id: number } }) => <div>Submitted job {job?.id}</div>,
}))

const retry = { fileName: "contacts.csv", headers: ["name"], rows: [["Ada"]], mapping: { name: "name" } }
const ready = { status: "ready" } as const
const denied = { status: "denied" } as const

function wizard(sourceState: ModuleDataState, onImport = vi.fn().mockResolvedValue(undefined), extra = {}) {
  return <ImportAssistantWizard open onOpenChange={vi.fn()} organizationId={1} targetEntity="contact"
    title="Import contacts" onImport={onImport} initialRetry={retry} sourceState={sourceState} {...extra} />
}

async function preview() {
  fireEvent.click(await screen.findByRole("button", { name: "common.importAssistant.preview" }))
  await screen.findByText("Unsubmitted CSV preview")
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("crypto", webcrypto)
  hooks.jobs.refetch.mockReset().mockResolvedValue({ data: [] })
  hooks.preview.mutateAsync.mockResolvedValue({ validation_errors: [] })
})
afterEach(cleanup)
afterEach(() => vi.unstubAllGlobals())

function stampedJob(tableName: string, id: number, csv: string) {
  return {
    id, organizationId: 1, tableName, status: "success",
    metadata: JSON.stringify({ sha256: createHash("sha256").update(csv).digest("hex") }),
  }
}

describe("ImportAssistantWizard source readiness", () => {
  it("resets once when closed even as mutation results receive new identities", () => {
    const view = render(wizard(ready))
    view.rerender(wizard(ready, undefined, { open: false }))
    view.rerender(wizard(ready, undefined, { open: false }))

    expect(hooks.analyze.reset).toHaveBeenCalledTimes(1)
    expect(hooks.preview.reset).toHaveBeenCalledTimes(1)
  })

  it("hides an unsubmitted stale preview and prevents another dispatch after access is denied", async () => {
    const onImport = vi.fn().mockResolvedValue(undefined)
    const view = render(wizard(ready, onImport))
    await preview()
    view.rerender(wizard(denied, onImport))
    expect(screen.getByText("You do not have access to these records.")).toBeTruthy()
    expect(screen.queryByText("Unsubmitted CSV preview")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.preview" }))
    expect(hooks.preview.mutateAsync).toHaveBeenCalledTimes(1)
    expect(onImport).not.toHaveBeenCalled()
    view.rerender(wizard(ready, onImport))
    expect(screen.queryByRole("button", { name: "common.importAssistant.confirmImport" })).toBeNull()
    expect(onImport).not.toHaveBeenCalled()
  })

  it("keeps the submitted import mounted until its outcome arrives after source access is denied", async () => {
    let resolveImport!: () => void
    const onImport = vi.fn(async () => {
      await new Promise<void>((resolve) => { resolveImport = resolve })
      return { resource: "import-jobs" as const, id: "41", href: "/settings/import-jobs/41" }
    })
    const onSuccess = vi.fn()
    const view = render(wizard(ready, onImport, { onSuccess }))
    await preview()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.confirmImport" }))
    expect(onImport).toHaveBeenCalledTimes(1)
    view.rerender(wizard(denied, onImport, { onSuccess }))
    expect(screen.getByText("Unsubmitted CSV preview")).toBeTruthy()
    expect(screen.getByText("You do not have access to these records.")).toBeTruthy()
    await act(async () => resolveImport())
    expect(await screen.findByText("Submitted job 41")).toBeTruthy()
    expect(screen.getByTestId("submitted-import-job").getAttribute("href")).toBe("/settings/import-jobs/41")
    expect(onSuccess).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(hooks.finalize.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ jobId: 41n })))
    view.rerender(wizard({ status: "loading" }, onImport, { onSuccess }))
    view.rerender(wizard({ status: "error" }, onImport, { onSuccess }))
    view.rerender(wizard(ready, onImport, { onSuccess }))
    expect(screen.getByText("Submitted job 41")).toBeTruthy()
    expect(onImport).toHaveBeenCalledTimes(1)
    expect(hooks.finalize.mutateAsync).toHaveBeenCalledTimes(1)
  })

  it("refuses to finalize a contact receipt belonging to another entity", async () => {
    const onImport = vi.fn().mockResolvedValue({ resource: "import-jobs", id: "22", href: "/settings/import-jobs/22" })
    render(wizard(ready, onImport))
    await preview()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.confirmImport" }))
    await screen.findByText("Submitted job")
    expect(screen.queryByTestId("submitted-import-job")).toBeNull()
    expect(hooks.finalize.mutateAsync).not.toHaveBeenCalled()
  })

  it("retains recovery after a submitted response fails instead of enabling a new import", async () => {
    let rejectImport!: (error: Error) => void
    const onImport = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectImport = reject }))
    const view = render(wizard(ready, onImport))
    await preview()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.confirmImport" }))
    view.rerender(wizard(denied, onImport))
    await act(async () => rejectImport(new Error("Import response lost")))
    expect(await screen.findByText("Import response lost")).toBeTruthy()
    expect(screen.queryByTestId("submitted-import-job")).toBeNull()
    expect(screen.queryByText(/Submitted job \d+/)).toBeNull()
    view.rerender(wizard(ready, onImport))
    expect(screen.queryByRole("button", { name: "common.importAssistant.confirmImport" })).toBeNull()
    expect(onImport).toHaveBeenCalledTimes(1)
    expect(hooks.finalize.mutateAsync).not.toHaveBeenCalled()
  })

  const orderBundle = {
    targetEntity: "sale_order",
    importBundle: SALE_ORDER_IMPORT_BUNDLE,
    initialRetry: {
      fileName: "orders.csv", headers: ["reference", "product"], rows: [["SO001", "Widget"]],
      mapping: { reference: "client_order_ref" }, lineMapping: { product: "name" },
    },
  }

  it("matches the order and line files independently and finalizes only the parent", async () => {
    const onImport = vi.fn(async (csv: string) => {
      hooks.jobs.refetch.mockResolvedValueOnce({ data: [stampedJob("sale_order", 22, csv)] })
    })
    const onImportLines = vi.fn(async (csv: string) => {
      hooks.jobs.refetch.mockResolvedValueOnce({ data: [stampedJob("sale_order_line", 23, csv)] })
    })
    const resolveOrderIds = vi.fn().mockResolvedValue(new Map([["SO001", "7"]]))
    render(wizard(ready, onImport, { ...orderBundle, onImportLines, resolveOrderIds }))
    await preview()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.confirmImport" }))
    expect(await screen.findByText("Submitted job 22")).toBeTruthy()
    expect(screen.getByTestId("submitted-import-lines").getAttribute("href")).toBe("/settings/import-jobs/23")
    expect(onImportLines).toHaveBeenCalledWith("name,order_id\nWidget,7")
    expect(hooks.finalize.mutateAsync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ jobId: 22n }))
  })

  it("does not dispatch a bundle continuation after the parent settles with unavailable source data", async () => {
    let resolveImport!: () => void
    const onImport = vi.fn((csv: string) => new Promise<void>((resolve) => {
      hooks.jobs.refetch.mockResolvedValueOnce({ data: [stampedJob("sale_order", 22, csv)] })
      resolveImport = resolve
    }))
    const onImportLines = vi.fn().mockResolvedValue(undefined)
    const resolveOrderIds = vi.fn().mockResolvedValue(new Map([["SO001", "7"]]))
    const onSuccess = vi.fn()
    const extra = { ...orderBundle, onImportLines, resolveOrderIds, onSuccess }
    const view = render(wizard(ready, onImport, extra))
    await preview()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.confirmImport" }))
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    view.rerender(wizard(denied, onImport, extra))
    await act(async () => resolveImport())
    expect(await screen.findByText("Submitted job 22")).toBeTruthy()
    expect(resolveOrderIds).not.toHaveBeenCalled()
    expect(onImportLines).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(hooks.finalize.mutateAsync).not.toHaveBeenCalled()
    view.rerender(wizard(ready, onImport, extra))
    expect(onImport).toHaveBeenCalledTimes(1)
    expect(onImportLines).not.toHaveBeenCalled()
  })

  it("does not finalize an older legacy job when the same file is submitted again", async () => {
    const old = stampedJob("sale_order", 22, "name\nAda")
    hooks.jobs.refetch.mockResolvedValue({ data: [old] })
    const onImport = vi.fn().mockResolvedValue(undefined)
    const onSuccess = vi.fn()
    render(wizard(ready, onImport, { targetEntity: "sale_order", onSuccess }))
    await preview()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.confirmImport" }))
    await screen.findByText("common.csvImportDialog.manualResultNotice")
    expect(onImport).toHaveBeenCalledWith("name\nAda")
    expect(screen.queryByTestId("submitted-import-job")).toBeNull()
    expect(hooks.finalize.mutateAsync).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it("ignores a file read that settles after source readiness is lost", async () => {
    let resolveFile!: (text: string) => void
    const file = new File(["name\nAda"], "contacts.csv", { type: "text/csv" })
    Object.defineProperty(file, "text", { value: () => new Promise<string>((resolve) => { resolveFile = resolve }) })
    const view = render(wizard(ready, undefined, { initialRetry: null }))
    fireEvent.change(screen.getByLabelText("common.csvImport.fileLabel"), { target: { files: [file] } })
    view.rerender(wizard(denied, undefined, { initialRetry: null }))
    await act(async () => resolveFile("name\nAda"))
    view.rerender(wizard(ready, undefined, { initialRetry: null }))
    expect(screen.queryByText("contacts.csv")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "common.importAssistant.analyze" }))
    expect(hooks.analyze.mutateAsync).not.toHaveBeenCalled()
  })
})

it("blocks a stale retry mapping before preview or import even without a row error", async () => {
  hooks.preview.mutateAsync.mockResolvedValueOnce({
    mapping_choices: [
      { source_column: "name", column_index: 0, reason: "stale_target", candidate_fields: [] },
    ],
    validation_errors: [],
  })
  const onImport = vi.fn()
  render(wizard(ready, onImport))
  const button = await screen.findByRole("button", { name: "common.importAssistant.preview" })
  fireEvent.click(button)
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true))
  expect(screen.queryByText("Unsubmitted CSV preview")).toBeNull()
  expect(screen.queryByRole("button", { name: "common.importAssistant.confirmImport" })).toBeNull()
  expect(onImport).not.toHaveBeenCalled()
})
