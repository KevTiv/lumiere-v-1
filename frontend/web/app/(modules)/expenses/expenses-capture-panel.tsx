"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { calendarDayKey } from "@lumiere/ui/lib/calendar-dates"
import { useErpSession } from "@lumiere/erp-session"
import {
  createExpenseReceiptAndResolveId,
  useCreateExpense,
  useExpenseMileageRates,
  useExpensePerDiemRates,
} from "@lumiere/query-hooks/hooks/expenses"
import { fetchQueryList } from "@lumiere/query-hooks/http"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useEmployees } from "@lumiere/query-hooks/hooks/hr"
import { usePricelists } from "@lumiere/query-hooks/hooks/sales"
import { Button } from "@lumiere/ui/components/button"
import { FileUploadField } from "@lumiere/ui/components/file-upload-field"
import { Textarea } from "@lumiere/ui/components/textarea"
import { Input } from "@lumiere/ui/components/input"
import { Checkbox } from "@lumiere/ui/components/checkbox"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@lumiere/ui/components/field"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lumiere/ui/components/card"
import { Alert, AlertDescription } from "@lumiere/ui/components/alert"
import { Badge } from "@lumiere/ui/components/badge"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { expenseRateRowsToSelectOptions } from "../../../lib/form-lookup"
import { uploadDocumentBlob } from "../../../lib/document-blob-upload"
import {
  discardExpenseCapture,
  getOrCreateExpenseCaptureDeviceId,
  listQueuedExpenseCaptures,
  newExpenseClientRequestId,
  readExpenseCaptureOutbox,
  saveExpenseCaptureCheckpoint,
  type ExpenseCaptureOutboxItem,
  type ExpenseCapturePayload,
} from "../../../lib/expense-capture-outbox"
import { newExpenseReceiptClientRequestId } from "../../../lib/expenses-create-params"
import { expenseCompanyLookupRows, expenseCreateContext, expenseDefaultEmployee, expensePricelistLookupRows } from "./expense-capture-input"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { readExpenseReceipt, removeExpenseReceipt, storeExpenseReceipt } from "../../../lib/expense-receipt-storage"
import { enqueueRetainedExpense, syncRetainedExpense, withExpenseOutboxLock } from "./retained-expense-receipt"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { FinanceReviewWorkspace } from "@lumiere/ui/composed/finance-review-workspace"
import { EXPENSE_RECEIPT_ACCEPT, expenseReceiptContentType } from "./expense-receipt-file"
import { CaptureAttachmentPreview } from "./capture-attachment-preview"
import { DatePicker } from "@lumiere/ui/components/date-picker"
import { useExplainErpError } from "@/lib/erp-ai-context"

export function ExpensesCapturePanel({
  organizationId,
}: {
  organizationId: number
}) {
  const { t } = useTranslation()
  const explainError = useExplainErpError()
  const orgId = BigInt(organizationId)
  const companyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const { identity, organizationId: sessionOrganizationId } = useErpSession()
  const { checkPermission, permissionsReady } = useRBAC()
  const canWrite = permissionsReady !== false && sessionOrganizationId === organizationId && Boolean(identity) &&
    companyId > 0n && checkPermission("hr_expense", "create").allowed
  const currentScope = useRef({ identity, sessionOrganizationId, companyId, canWrite })
  currentScope.current = { identity, sessionOrganizationId, companyId, canWrite }
  const assertScope = () => {
    const current = currentScope.current
    if (!identity || current.identity !== identity || current.sessionOrganizationId !== organizationId || current.companyId !== companyId) {
      throw new Error("The signed-in account or company changed")
    }
  }
  const assertWrite = () => {
    assertScope()
    if (!currentScope.current.canWrite) throw new Error("Expense creation is unavailable for this company")
  }
  const createExpense = useCreateExpense(orgId, companyId)
  const employeesQuery = useEmployees(orgId)
  const employees = employeesQuery.data ?? []
  const { data: pricelists = [] } = usePricelists(orgId)
  const { data: currencies = [] } = useCurrencies()
  const currencyLabels = currencyCodeMap(currencies)
  const { data: mileageRates = [] } = useExpenseMileageRates(orgId)
  const { data: perDiemRates = [] } = useExpensePerDiemRates(orgId)
  const scopedEmployees = expenseCompanyLookupRows(employees, orgId, companyId)
  const scopedPricelists = expensePricelistLookupRows(pricelists, orgId, companyId)
  const defaultEmployee = moduleQueryState(employeesQuery).status === "ready"
    ? expenseDefaultEmployee(employees, orgId, companyId, identity) : undefined
  const mileageOptions = expenseRateRowsToSelectOptions(
    expenseCompanyLookupRows(mileageRates, orgId, companyId),
  )
  const dailyOptions = expenseRateRowsToSelectOptions(
    expenseCompanyLookupRows(perDiemRates, orgId, companyId),
  )
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [files, setFiles] = useState<{ scope: string; values: Map<string, File | undefined> }>()
  const scopeKey = JSON.stringify([organizationId, identity, String(companyId), deviceId])
  const localWork = useRef(false)
  useEffect(() => {
    try {
      setDeviceId(getOrCreateExpenseCaptureDeviceId())
    } catch {
      setError(
        t("expenses.capture.attachments.storageUnavailable", {
          defaultValue:
            "Local queue storage is unavailable. No capture can be saved on this device.",
        }),
      )
    }
  }, [t])
  const { queued, hasUnverifiedLegacy } = useMemo(() => {
    const items = deviceId && identity && sessionOrganizationId === organizationId
      ? listQueuedExpenseCaptures(organizationId, deviceId)
      : []
    return {
      queued: items.filter(item => !item.formOrigin && item.actorIdentity === identity),
      hasUnverifiedLegacy: items.some(item => !item.formOrigin && !item.actorIdentity),
    }
  }, [organizationId, sessionOrganizationId, deviceId, identity, tick])
  useEffect(() => {
    let current = true
    void Promise.all(queued.filter(item => item.companyId === String(companyId) && item.receipt && !item.receipt.uploaded).map(async (item) => {
      const file = await readExpenseReceipt(String(organizationId), item).catch(() => undefined)
      return [item.clientRequestId, file] as const
    })).then(entries => {
      if (!current) return
      setFiles({ scope: scopeKey, values: new Map(entries) })
    })
    return () => { current = false }
  }, [queued, companyId, organizationId, scopeKey])
  const [employeeId, setEmployeeId] = useState("")
  const employeeWasChosen = useRef(false)
  const employeeScope = `${identity ?? ""}:${orgId}:${companyId}`
  useEffect(() => {
    employeeWasChosen.current = false
    setEmployeeId("")
  }, [employeeScope])
  useEffect(() => {
    if (defaultEmployee && !employeeWasChosen.current) setEmployeeId((current) => current || defaultEmployee)
  }, [defaultEmployee, employeeScope])
  const [pricelistId, setPricelistId] = useState("")
  const [name, setName] = useState("")
  const [amount, setAmount] = useState("")
  const [date, setDate] = useState(() => calendarDayKey(new Date()))
  const [hasReceipt, setHasReceipt] = useState(true)
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [receiptError, setReceiptError] = useState<string>()
  const [paymentMode, setPaymentMode] = useState<
    "OutOfPocket" | "CorporateCard"
  >("OutOfPocket")
  const [lineKind, setLineKind] =
    useState<ExpenseCapturePayload["lineKind"]>("Standard")
  const [receiptNote, setReceiptNote] = useState("")
  const [mileageDistance, setMileageDistance] = useState("")
  const [mileageRateId, setMileageRateId] = useState("")
  const [perDiemDays, setPerDiemDays] = useState("")
  const [perDiemRateId, setPerDiemRateId] = useState("")
  useEffect(() => {
    setReceiptFile(null)
    setReceiptNote("")
    setReceiptError(undefined)
    setName("")
    setAmount("")
  }, [employeeScope])


  const buildPayload = (): ExpenseCapturePayload | null => {
    const currencyId = scopedPricelists.find(
      (row) => String(row.id) === pricelistId,
    )?.currencyId
    if (
      !scopedEmployees.some((row) => String(row.id) === employeeId) ||
      !currencyId ||
      !name.trim() ||
      companyId <= 0n ||
      !date ||
      !Number.isFinite(new Date(date).getTime())
    )
      return null
    if (
      lineKind === "Standard" &&
      (!amount.trim() || !Number.isFinite(Number(amount)) || Number(amount) < 0)
    )
      return null
    if (
      lineKind === "Mileage" &&
      (!(Number(mileageDistance) > 0) ||
        !mileageOptions.some((option) => option.value === mileageRateId))
    )
      return null
    if (
      lineKind === "PerDiem" &&
      (!(Number(perDiemDays) > 0) ||
        !dailyOptions.some((option) => option.value === perDiemRateId))
    )
      return null
    return {
      employeeId,
      name: name.trim(),
      date,
      unitAmount: lineKind === "Standard" ? Number(amount) : 0,
      quantity: 1,
      currencyId: String(currencyId),
      description: receiptNote.trim() || undefined,
      hasReceipt,
      lineKind,
      paymentMode,
      mileageDistance:
        lineKind === "Mileage" ? Number(mileageDistance) : undefined,
      mileageRateId: lineKind === "Mileage" ? mileageRateId : undefined,
      perDiemDays: lineKind === "PerDiem" ? Number(perDiemDays) : undefined,
      perDiemRateId: lineKind === "PerDiem" ? perDiemRateId : undefined,
    }
  }

  const syncOne = async (item: ExpenseCaptureOutboxItem) => {
    if (!deviceId) return
    setStatus(null)
    try {
      const result = await withExpenseOutboxLock(String(organizationId), deviceId, async () => {
        assertScope()
        return syncRetainedExpense(item, { organizationId: orgId, companyId, actorIdentity: identity }, {
          assertWriteAllowed: assertWrite,
          readExpenses: () => {
            assertScope()
            return fetchQueryList("/api/query/expenses", "Unable to confirm the expense capture")
          },
          readReceipts: () => {
            assertScope()
            return fetchQueryList("/api/query/expense-receipts", "Unable to confirm the receipt")
          },
          upload: (file, scopeCompanyId) => {
            assertWrite()
            return uploadDocumentBlob({ file, companyId: scopeCompanyId, purpose: "expense_receipt" })
          },
          register: (params) => { assertWrite(); return createExpenseReceiptAndResolveId(orgId, params) },
          create: (params) => { assertWrite(); return createExpense.mutateAsync(params) },
          save: (next) => {
            saveExpenseCaptureCheckpoint(organizationId, deviceId, next)
            setTick((value) => value + 1)
          },
        })
      })
      if (result.syncState === "synced") {
        setStatus(
          t("expenses.capture.attachments.confirmed", {
            id: result.expenseId,
            defaultValue: "Expense {{id}} is confirmed in the saved records.",
          }),
        )
      } else if (result.syncState === "rejected") {
        setStatus(null)
        setError(
          result.lastError ??
            t("expenses.capture.attachments.rejected", {
              defaultValue:
                "The server rejected this capture. Retry after the cause is corrected, or discard it and capture corrected values.",
            }),
        )
      } else
        setStatus(
          t("expenses.capture.attachments.outcomeUnknown", {
            defaultValue:
              "The expense result is not confirmed. Check its status; no automatic resend will occur.",
          }),
        )
    } catch (cause) {
      setStatus(null)
      setError(
        cause instanceof Error
          ? cause.message
          : t("expenses.capture.attachments.failed", {
              defaultValue: "Capture failed",
            }),
      )
      setTick((value) => value + 1)
    }
  }

  const captureDelayedSync = async () => {
    try {
      expenseCreateContext({ employeeId, pricelistId }, employees, scopedPricelists, orgId, companyId, t)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("expenses.capture.validation"))
      return
    }
    const payload = buildPayload()
    if (!payload || !deviceId || !identity || !canWrite || localWork.current) {
      setError(t("expenses.capture.validation"))
      return
    }
    if (hasReceipt && !receiptFile) {
      setReceiptError(t("expenses.capture.attachments.fileRequired", {
        defaultValue: "Choose a non-empty image or PDF receipt, or clear the receipt checkbox.",
      }))
      return
    }
    setError(null)
    setStatus(null)
    const clientRequestId = newExpenseClientRequestId()
    localWork.current = true
    setBusy(true)
    try {
      const item = await withExpenseOutboxLock(String(organizationId), deviceId, () => {
        assertWrite()
        return enqueueRetainedExpense(String(organizationId), {
          clientRequestId,
          deviceId,
          actorIdentity: identity,
          companyId: String(companyId),
          payload,
          receipt:
            hasReceipt && receiptFile
              ? {
                  state: "queued",
                  clientRequestId: newExpenseReceiptClientRequestId(),
                  fileName: receiptFile.name,
                  mimeType: receiptFile.type,
                  fileSize: receiptFile.size,
                  lastModified: receiptFile.lastModified,
                }
              : undefined,
        }, hasReceipt ? receiptFile ?? undefined : undefined)
      })
      setTick((value) => value + 1)
      assertScope()
      setName("")
      setAmount("")
      setReceiptNote("")
      setReceiptFile(null)
      setReceiptError(undefined)
      setStatus(
        t("expenses.capture.attachments.queued", {
          defaultValue: "Capture queued on this device.",
        }),
      )
      if (navigator.onLine) await syncOne(item)
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : t("expenses.capture.attachments.queueFailed", {
              defaultValue:
                "The capture could not be saved in the local queue.",
            }),
      )
    } finally {
      localWork.current = false
      setBusy(false)
    }
  }

  const runQueued = async (items: ExpenseCaptureOutboxItem[]) => {
    if (localWork.current) return
    localWork.current = true
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      for (const item of items) await syncOne(item)
    } finally {
      localWork.current = false
      setBusy(false)
    }
  }
  const updateLocalReceipt = async (item: ExpenseCaptureOutboxItem, update: (saved: ExpenseCaptureOutboxItem) => Promise<void>) => {
    if (localWork.current || !deviceId || item.actorIdentity !== identity) return
    localWork.current = true
    setBusy(true)
    setError(null)
    try {
      await withExpenseOutboxLock(String(organizationId), deviceId, async () => {
        assertScope()
        const saved = readExpenseCaptureOutbox(organizationId, deviceId, true).find(row => row.clientRequestId === item.clientRequestId)
        if (!saved || saved.actorIdentity !== identity || saved.companyId !== String(companyId) ||
            saved.syncState === "unknown" || saved.syncState === "submitting" || saved.syncState === "synced") {
          throw new Error("This retained request must be checked before changing its receipt")
        }
        await update(saved)
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      localWork.current = false
      setBusy(false)
      setTick(value => value + 1)
    }
  }

  const receiptFileLimits = t("expenses.capture.attachments.fileLimits", {
    defaultValue: "Choose one PDF up to 16 MiB, or one PNG, JPEG or WebP up to 20 MiB.",
  })

  const reattach = (item: ExpenseCaptureOutboxItem, file: File | undefined) => {
    if (!file || !item.receipt || item.companyId !== String(companyId)) return
    void updateLocalReceipt(item, async saved => {
      if (!saved.receipt?.uploaded) await storeExpenseReceipt(String(organizationId), saved, file)
    })
  }

  const discard = (item: ExpenseCaptureOutboxItem) => {
    if (!deviceId || item.companyId !== String(companyId)) return
    void updateLocalReceipt(item, async saved => {
      if (saved.receipt) await removeExpenseReceipt(String(organizationId), saved)
      discardExpenseCapture(organizationId, deviceId, saved.clientRequestId)
    })
  }

  return (
    <Card
      data-testid="expenses-capture-panel"
      className="min-w-0 max-w-full [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:min-h-7 [&_button:not([role='tab'])]:min-w-0 [&_button]:max-w-full [&_button:not([role='tab'])]:whitespace-normal"
    >
      <CardHeader className="min-w-0 max-w-full">
        <div className="flex min-w-0 max-w-full flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 max-w-full">
            <CardTitle>{t("expenses.capture.title")}</CardTitle>
            <CardDescription>
              {t("expenses.capture.description")}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={
              busy ||
              !queued.some(
                (item) =>
                  item.syncState === "queued" || item.syncState === "error",
              )
            }
            onClick={() =>
              void runQueued(
                queued.filter(
                  (item) =>
                    item.syncState === "queued" || item.syncState === "error",
                ),
              )
            }
            data-testid="expenses-capture-flush"
          >
            {t("expenses.capture.flushQueue")} ({queued.length})
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex min-w-0 max-w-full flex-col gap-4">
        {hasUnverifiedLegacy && (
          <Alert>
            <AlertDescription>{t("expenses.capture.attachments.unverifiedOwner", {
              defaultValue: "An older capture has no verified account on this device. Check saved Expenses before entering it again.",
            })}</AlertDescription>
          </Alert>
        )}
        <Alert>
          <AlertDescription>
            {t("expenses.capture.attachments.persistenceLimit", {
              defaultValue:
                "Queued receipts are saved in this browser until upload is verified. If browser storage was cleared, reattach the original file before syncing.",
            })}
          </AlertDescription>
        </Alert>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription data-testid="expenses-capture-status">
              {error}
              <Button type="button" variant="outline" size="sm" onClick={() => explainError(error)}>{t("common.explainError", { defaultValue: "Explain this error" })}</Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {status ? (
          <p
            role="status"
            className="text-sm text-muted-foreground"
            data-testid="expenses-capture-status"
          >
            {status}
          </p>
        ) : null}
        <FinanceReviewWorkspace
          editorLabel={t("financeReview.expenseDetails", { defaultValue: "Expense details" })}
          previewLabel={t("financeReview.receipt", { defaultValue: "Receipt" })}
          editor={<FieldGroup className="grid min-w-0 grid-cols-1 sm:grid-cols-2">
          <Field orientation="horizontal" className="min-w-0 sm:col-span-2">
            <Checkbox
              id="capture-has-receipt"
              checked={hasReceipt}
              onCheckedChange={(checked) => {
                setHasReceipt(checked === true)
                if (!checked) {
                  setReceiptFile(null)
                  setReceiptError(undefined)
                }
              }}
              data-testid="expenses-capture-has-receipt"
            />
            <FieldLabel htmlFor="capture-has-receipt">
              {t("expenses.forms.newExpense.fields.hasReceipt")}
            </FieldLabel>
          </Field>
          {hasReceipt ? (
            <Field className="min-w-0 sm:col-span-2">
              <FieldLabel htmlFor="capture-file">
                {t("expenses.forms.newExpense.fields.receiptFile")}
              </FieldLabel>
              <FileUploadField
                id="capture-file"
                accept={EXPENSE_RECEIPT_ACCEPT}
                disabled={busy}
                chooseLabel={t("expenses.capture.attachments.choose", { defaultValue: "Choose receipt" })}
                aria-describedby="capture-file-hint"
                onSelect={([file]) => {
                  if (!file) return
                  try {
                    expenseReceiptContentType(file)
                    setReceiptFile(file)
                    setReceiptError(undefined)
                  } catch (cause) {
                    setReceiptFile(null)
                    setReceiptError(cause instanceof Error ? cause.message : t("expenses.capture.attachments.fileRequired"))
                  }
                }}
                files={receiptFile ? [{
                  id: "receipt",
                  name: receiptFile.name,
                  size: receiptFile.size,
                  mimetype: expenseReceiptContentType(receiptFile),
                }] : []}
                onRemove={() => setReceiptFile(null)}
                status={receiptFile ? t("expenses.capture.attachments.selectedLocal", { defaultValue: "Selected on this device. Not yet attached." }) : undefined}
                error={receiptError}
                data-testid="expenses-capture-file"
              />
              <FieldDescription id="capture-file-hint">
                {receiptFileLimits}
              </FieldDescription>
            </Field>
          ) : null}
          <Field className="min-w-0 sm:col-span-2">
            <FieldLabel htmlFor="capture-name">
              {t("expenses.forms.newExpense.fields.name")}
            </FieldLabel>
            <Input
              id="capture-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              data-testid="expenses-capture-name"
            />
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor="capture-date">
              {t("expenses.forms.newExpense.fields.date")}
            </FieldLabel>
            <DatePicker
              id="capture-date"
              value={date}
              onChange={(value) => setDate(value)}
            />
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor="capture-kind">
              {t("expenses.forms.newExpense.fields.lineKind")}
            </FieldLabel>
            <Select
              value={lineKind}
              onValueChange={(value) =>
                setLineKind(value as ExpenseCapturePayload["lineKind"])
              }
            >
              <SelectTrigger
                className="min-w-0 max-w-full"
                id="capture-kind"
                data-testid="expenses-capture-kind"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="Standard">
                    {t("expenses.forms.newExpense.fields.lineKindStandard")}
                  </SelectItem>
                  <SelectItem value="Mileage">
                    {t("expenses.forms.newExpense.fields.lineKindMileage")}
                  </SelectItem>
                  <SelectItem value="PerDiem">
                    {t("expenses.forms.newExpense.fields.lineKindPerDiem")}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor="capture-employee">
              {t("expenses.forms.newExpense.fields.employeeId")}
            </FieldLabel>
            <Select value={employeeId} onValueChange={(value) => { employeeWasChosen.current = true; setEmployeeId(value) }}>
              <SelectTrigger
                className="min-w-0 max-w-full"
                id="capture-employee"
                aria-controls="capture-employee-options"
                data-testid="expenses-capture-employee"
              >
                <SelectValue
                  placeholder={t(
                    "expenses.forms.newExpense.fields.employeePlaceholder",
                  )}
                />
              </SelectTrigger>
              <SelectContent id="capture-employee-options">
                <SelectGroup>
                  {scopedEmployees.map((row) => (
                    <SelectItem key={String(row.id)} value={String(row.id)}>
                      {String(row.name)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>{employeeId && employeeId === defaultEmployee
              ? t("expenses.forms.capture.employeeDefaultHint", { defaultValue: "Selected from the active employee record linked to your signed-in account in this company. Change it if you are entering an expense for someone else." })
              : t("expenses.forms.capture.employeeHint", { defaultValue: "Select the employee who incurred this expense. This is separate from your signed-in account." })}</FieldDescription>
          </Field>
          <Field className="min-w-0">
            <FieldLabel htmlFor="capture-pricelist">
              {t("expenses.forms.newExpense.fields.pricelistId")}
            </FieldLabel>
            <Select value={pricelistId} onValueChange={setPricelistId}>
              <SelectTrigger
                className="min-w-0 max-w-full"
                id="capture-pricelist"
                aria-controls="capture-pricelist-options"
                data-testid="expenses-capture-pricelist"
              >
                <SelectValue
                  placeholder={t(
                    "expenses.forms.newExpense.fields.pricelistPlaceholder",
                  )}
                />
              </SelectTrigger>
              <SelectContent id="capture-pricelist-options">
                <SelectGroup>
                  {scopedPricelists.map((row) => (
                    <SelectItem key={String(row.id)} value={String(row.id)}>
                      {String(row.name)}{currencyLabels.get(String(row.currencyId)) ? ` · ${currencyLabels.get(String(row.currencyId))}` : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>{t("expenses.forms.capture.currencyHint", { defaultValue: "The selected price list supplies the expense currency. Check it before saving." })}</FieldDescription>
          </Field>
          {lineKind === "Standard" ? (
            <Field className="min-w-0">
              <FieldLabel htmlFor="capture-amount">
                {t("expenses.forms.capture.unitAmount", { defaultValue: "Unit amount" })}
              </FieldLabel>
              <Input
                id="capture-amount"
                type="number"
                min="0"
                step="0.01"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                data-testid="expenses-capture-amount"
              />
              <FieldDescription>{t("expenses.forms.capture.singleUnitHint", { defaultValue: "Quick capture records one unit. This amount is the expense amount before any server calculation." })}</FieldDescription>
            </Field>
          ) : null}
          {lineKind === "Mileage" ? (
            <>
              <Field className="min-w-0">
                <FieldLabel htmlFor="capture-distance">
                  {t("expenses.forms.newExpense.fields.mileageDistance")}
                </FieldLabel>
                <Input
                  id="capture-distance"
                  type="number"
                  min="0"
                  step="0.01"
                  value={mileageDistance}
                  onChange={(event) => setMileageDistance(event.target.value)}
                  data-testid="expenses-capture-distance"
                />
              </Field>
              <Field className="min-w-0">
                <FieldLabel htmlFor="capture-mileage-rate">
                  {t("expenses.forms.newExpense.fields.mileageRateId")}
                </FieldLabel>
                <Select value={mileageRateId} onValueChange={setMileageRateId}>
                  <SelectTrigger
                    className="min-w-0 max-w-full"
                    id="capture-mileage-rate"
                    data-testid="expenses-capture-mileage-rate"
                  >
                    <SelectValue
                      placeholder={t(
                        "expenses.forms.newExpense.fields.rateIdPlaceholder",
                      )}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {mileageOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </>
          ) : null}
          {lineKind === "PerDiem" ? (
            <>
              <Field className="min-w-0">
                <FieldLabel htmlFor="capture-days">
                  {t("expenses.forms.newExpense.fields.perDiemDays")}
                </FieldLabel>
                <Input
                  id="capture-days"
                  type="number"
                  min="0"
                  step="0.5"
                  value={perDiemDays}
                  onChange={(event) => setPerDiemDays(event.target.value)}
                  data-testid="expenses-capture-per-diem-days"
                />
              </Field>
              <Field className="min-w-0">
                <FieldLabel htmlFor="capture-daily-rate">
                  {t("expenses.forms.newExpense.fields.perDiemRateId")}
                </FieldLabel>
                <Select value={perDiemRateId} onValueChange={setPerDiemRateId}>
                  <SelectTrigger
                    className="min-w-0 max-w-full"
                    id="capture-daily-rate"
                    data-testid="expenses-capture-per-diem-rate"
                  >
                    <SelectValue
                      placeholder={t(
                        "expenses.forms.newExpense.fields.rateIdPlaceholder",
                      )}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {dailyOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </>
          ) : null}
          <Field className="min-w-0">
            <FieldLabel htmlFor="capture-payment">
              {t("expenses.forms.newExpense.fields.paymentMode")}
            </FieldLabel>
            <Select
              value={paymentMode}
              onValueChange={(value) =>
                setPaymentMode(value as "OutOfPocket" | "CorporateCard")
              }
            >
              <SelectTrigger id="capture-payment">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="OutOfPocket">
                    {t(
                      "expenses.forms.newExpense.fields.paymentModeOutOfPocket",
                    )}
                  </SelectItem>
                  <SelectItem value="CorporateCard">
                    {t(
                      "expenses.forms.newExpense.fields.paymentModeCorporateCard",
                    )}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field className="min-w-0 sm:col-span-2">
            <FieldLabel htmlFor="capture-note">
              {t("expenses.forms.newExpense.fields.description")}
            </FieldLabel>
            <Textarea
              id="capture-note"
              rows={3}
              value={receiptNote}
              onChange={(event) => setReceiptNote(event.target.value)}
            />
          </Field>
        </FieldGroup>}
          preview={<div className="flex flex-col gap-4">
            <Card>
              <CardHeader>
                <CardTitle className="[overflow-wrap:anywhere]">{name || t("financeReview.expenseDraft", { defaultValue: "Expense draft" })}</CardTitle>
                <CardDescription>{t("financeReview.unsaved", { defaultValue: "Unsaved input. The server confirms the saved result." })}</CardDescription>
              </CardHeader>
              <CardContent><dl className="grid grid-cols-2 gap-3 text-sm">
                <dt>{t("financeReview.employee", { defaultValue: "Employee" })}</dt><dd>{String(scopedEmployees.find((row) => String(row.id) === employeeId)?.name ?? "—")}</dd>
                <dt>{lineKind === "Mileage" ? t("financeReview.distance", { defaultValue: "Distance" }) : lineKind === "PerDiem" ? t("financeReview.days", { defaultValue: "Days" }) : t("financeReview.amountInput", { defaultValue: "Entered amount" })}</dt><dd className="text-right tabular-nums">{(lineKind === "Mileage" ? mileageDistance : lineKind === "PerDiem" ? perDiemDays : amount) || "—"}</dd>
              </dl></CardContent>
            </Card>
            {hasReceipt && receiptFile ? <CaptureAttachmentPreview file={receiptFile} /> : <p className="rounded-(--panel-radius) bg-muted/30 px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">{t("financeReview.chooseReceipt", { defaultValue: "Choose a receipt to review it beside the expense details." })}</p>}
          </div>}
        />
        <div>
          <Button
            type="button"
            size="sm"
            disabled={busy || !deviceId || !canWrite}
            onClick={() => void captureDelayedSync()}
            data-testid="expenses-capture-submit"
          >
            {t("expenses.capture.submit")}
          </Button>
        </div>
        {queued.length > 0 ? (
          <ul
            className="flex flex-col gap-3"
            data-testid="expenses-capture-queue"
          >
            {queued.map((item) => {
              const localFiles = files?.scope === scopeKey ? files.values : undefined
              const file = item.receipt?.uploaded ? undefined : localFiles?.get(item.clientRequestId)
              const missing =
                item.payload.hasReceipt && !item.receipt?.uploaded && !file
              const companyMismatch = item.companyId !== String(companyId)
              const canShowRecovery = item.companyId && item.receipt && !item.receipt.uploaded &&
                (companyMismatch || localFiles?.has(item.clientRequestId))
              const unknown =
                item.syncState === "unknown" || item.syncState === "submitting"
              return (
                <li
                  key={item.clientRequestId}
                  className="flex flex-col gap-3 rounded-(--panel-radius) bg-muted/30 px-(--panel-padding) py-(--item-padding)"
                  data-testid={`expenses-capture-item-${item.syncState}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <strong>{item.payload.name}</strong>
                    <Badge
                      variant="outline"
                      className="min-w-0 max-w-full whitespace-normal"
                    >
                      {unknown
                        ? t("expenses.capture.attachments.awaiting", {
                            defaultValue: "Awaiting confirmation",
                          })
                        : item.syncState === "rejected" ||
                            item.syncState === "error" ||
                            item.syncState === "conflict"
                          ? t("expenses.capture.attachments.failed", {
                              defaultValue: "Capture failed",
                            })
                          : t("expenses.capture.attachments.queuedLabel", {
                              defaultValue: "Queued",
                            })}
                    </Badge>
                    {item.receipt ? (
                      <Badge
                        variant="secondary"
                        className="min-w-0 max-w-full whitespace-normal"
                      >
                        {item.receipt.state === "attached"
                          ? t("expenses.capture.attachments.attached", {
                              defaultValue: "Receipt attached",
                            })
                          : item.receipt.state === "uploading" && busy
                            ? t("expenses.capture.attachments.uploading", {
                                defaultValue: "Uploading receipt",
                              })
                            : item.receipt.state === "failed"
                              ? t(
                                  "expenses.capture.attachments.receiptFailed",
                                  { defaultValue: "Receipt failed" },
                                )
                              : t(
                                  "expenses.capture.attachments.receiptQueued",
                                  { defaultValue: "Receipt queued" },
                                )}
                      </Badge>
                    ) : null}
                  </div>
                  {item.receipt ? (
                    <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                      {item.receipt.fileName}
                    </p>
                  ) : null}
                  {!item.companyId ||
                  (item.payload.hasReceipt && !item.receipt) ? (
                    <p className="text-sm text-muted-foreground">
                      {t("expenses.capture.attachments.legacy", {
                        defaultValue:
                          "This older capture cannot be resumed safely. Discard it and capture it again.",
                      })}
                    </p>
                  ) : companyMismatch ? (
                    <p id={`reattach-company-${item.clientRequestId}`} className="text-sm text-muted-foreground">
                      {t("expenses.capture.attachments.companyMismatch", {
                        defaultValue:
                          "Switch to the company saved with this capture before syncing.",
                      })}
                    </p>
                  ) : null}
                  {item.syncState === "rejected" ? (
                    <p className="text-sm text-muted-foreground">
                      {t("expenses.capture.attachments.rejected", {
                        defaultValue:
                          "The server rejected this capture. Retry after the cause is corrected, or discard it and capture corrected values.",
                      })}
                    </p>
                  ) : null}
                  {item.lastError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {item.lastError}
                    </p>
                  ) : null}
                  {missing && !unknown && canShowRecovery ? (
                    <Field className="min-w-0">
                      <FieldLabel htmlFor={`reattach-${item.clientRequestId}`}>
                        {t("expenses.capture.attachments.reattach", {
                          defaultValue: "Reattach the original receipt",
                        })}
                      </FieldLabel>
                      <FileUploadField
                        id={`reattach-${item.clientRequestId}`}
                        accept={EXPENSE_RECEIPT_ACCEPT}
                        disabled={busy || companyMismatch}
                        aria-describedby={[
                          `reattach-hint-${item.clientRequestId}`,
                          companyMismatch ? `reattach-company-${item.clientRequestId}` : null,
                        ].filter(Boolean).join(" ")}
                        chooseLabel={t("expenses.capture.attachments.chooseOriginal", { defaultValue: "Choose original receipt" })}
                        onSelect={([file]) => reattach(item, file)}
                        data-testid="expenses-capture-reattach"
                      />
                      <FieldDescription id={`reattach-hint-${item.clientRequestId}`}>
                        {receiptFileLimits}
                      </FieldDescription>
                    </Field>
                  ) : null}
                  {file ? (
                    <CaptureAttachmentPreview
                      file={file}
                      attached={item.receipt?.state === "attached"}
                    />
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={
                        busy ||
                        item.companyId !== String(companyId) ||
                        (missing && !unknown)
                      }
                      onClick={() => void runQueued([item])}
                      data-testid="expenses-capture-retry"
                    >
                      {unknown
                        ? t("expenses.capture.attachments.checkStatus", {
                            defaultValue: "Check status",
                          })
                        : item.syncState === "rejected"
                          ? t("expenses.capture.attachments.retryRejected", {
                              defaultValue: "Retry rejected capture",
                            })
                          : t("expenses.capture.retry")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy || unknown || item.companyId !== String(companyId)}
                      onClick={() => discard(item)}
                      data-testid="expenses-capture-discard"
                    >
                      {t("expenses.capture.discard")}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  )
}
