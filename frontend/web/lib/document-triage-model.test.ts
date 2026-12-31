import assert from "node:assert/strict"
import test from "node:test"

import { deriveReviewedPlanViewModel } from "@/components/ai-chat/plans/reviewed-plan-view-model"
import type { DocumentTriageAnalysis } from "@lumiere/query-hooks/hooks/document-triage"
import type { ReviewedPlanDto } from "@lumiere/query-hooks/hooks/reviewed-plans"

import {
  buildDocumentTriagePlanInput,
  buildInitialAttachExistingDraft,
  buildInitialExpenseDraft,
  buildInitialVendorBillDraft,
  collectTriageGuardrailAlerts,
  computeVendorBillTotals,
  filterUnlinkedDocuments,
  mapReviewedPlanToCardData,
  resolveProposalSummary,
  validateTriageDraft,
} from "./document-triage-model"

function sampleAnalysis(
  overrides: Partial<DocumentTriageAnalysis> = {},
): DocumentTriageAnalysis {
  return {
    documentId: 42,
    versionId: 10,
    companyId: 7,
    fileName: "acme-invoice-2026-009.pdf",
    mimeType: "application/pdf",
    checksum: "abc123",
    pageCount: 1,
    extractedText: "Acme Supplies Ltd\nInvoice INV-2026-009\nTotal Due: USD 1,416.00",
    proposal: {
      recommendedTarget: "vendor_bill",
      intentMode: "create_new",
      multiDocumentWarning: false,
      extractionMode: "llm_governed",
      confidence: 0.92,
      candidates: [
        {
          targetKey: "vendor_bill",
          rationale: "Header shows supplier invoice with VAT and line breakdown.",
          citations: [{ pageIndex: 0, quote: "Total Due: USD 1,416.00" }],
        },
      ],
      extracted: {
        vendorBill: {
          vendorName: "Acme Supplies Ltd",
          invoiceNumber: "INV-2026-009",
          invoiceDate: "2026-04-15",
          dueDate: "2026-05-15",
          currencyCode: "USD",
          subtotal: 1200,
          taxTotal: 216,
          grandTotal: 1416,
          lines: [
            {
              description: "Cloud hosting April",
              quantity: 2,
              unitPrice: 600,
              discount: 0,
              taxRateHint: 18,
              accountHint: "IT Hosting",
            },
          ],
          citations: {
            grandTotal: { pageIndex: 0, quote: "Total Due: USD 1,416.00" },
          },
        },
        employeeExpense: {
          merchantName: "Acme Supplies Ltd",
          description: "Cloud hosting April",
          date: "2026-04-15",
          currencyCode: "USD",
          totalAmount: 1416,
          categoryHint: "Software",
        },
        employeeName: "Alice M.",
      },
    },
    grounding: {
      vendors: [
        { candidateId: "v-low", entityType: "res_partner", recordId: 101, label: "Beta Corp", score: 0.35 },
        { candidateId: "v-high", entityType: "res_partner", recordId: 205, label: "Acme Supplies Ltd", score: 0.96 },
      ],
      journals: [
        { candidateId: "j-1", entityType: "account_journal", recordId: 11, label: "Vendor Bills", score: 0.9 },
      ],
      payableAccounts: [
        { candidateId: "ap-1", entityType: "account_account", recordId: 2100, label: "2100 Accounts Payable", score: 0.95 },
      ],
      expenseAccounts: [
        { candidateId: "exp-1", entityType: "account_account", recordId: 6100, label: "6100 Office Supplies", score: 0.4 },
        { candidateId: "exp-2", entityType: "account_account", recordId: 6200, label: "6200 IT Hosting", score: 0.85 },
      ],
      taxes: [
        { candidateId: "tax-1", entityType: "account_tax", recordId: 31, label: "VAT 18%", reference: "VAT18", score: 0.9 },
      ],
      currencies: [
        { candidateId: "cur-eur", entityType: "res_currency", recordId: 2, label: "Euro", reference: "EUR", score: 0.8 },
        { candidateId: "cur-usd", entityType: "res_currency", recordId: 1, label: "US Dollar", reference: "USD", score: 0.7 },
      ],
      employees: [
        { candidateId: "emp-1", entityType: "hr_employee", recordId: 88, label: "Alice M.", score: 0.94 },
      ],
      expenseCategories: [
        { candidateId: "cat-1", entityType: "product_product", recordId: 501, label: "Software Subscriptions", score: 0.88 },
      ],
      expenseSheets: [
        { candidateId: "sheet-1", entityType: "hr_expense_sheet", recordId: 77, label: "April 2026 Expenses", score: 0.7 },
      ],
      existingRecords: [
        { candidateId: "po-9", entityType: "purchase_order", recordId: 9, label: "PO-0009 (Acme Supplies)", score: 0.82 },
      ],
    },
    warnings: {},
    ...overrides,
  }
}

test("mapReviewedPlanToCardData handles document_triage flow safely without crashing deriveReviewedPlanViewModel", () => {
  const plan: ReviewedPlanDto = {
    schemaVersion: 1,
    planId: "triage-doc-42",
    organizationId: 1,
    companyId: 7,
    runId: 19,
    flow: "document_triage",
    title: "Create Vendor Bill from acme-invoice-2026-009.pdf",
    summary: "Create draft vendor bill and attach source document #42",
    actorIdentity: "actor-1",
    status: "awaiting_approval",
    currentStepIndex: 0,
    steps: [
      {
        stepId: "create_vendor_bill",
        stepIndex: 0,
        title: "Create vendor bill",
        description: "Post draft vendor bill for Acme Supplies Ltd",
        kind: "write",
        nativeCommand: "create_account_move",
        status: "awaiting_approval",
        estimate: {
          affectedRecordCount: 2,
          monetaryImpact: {
            amountMinor: 141600,
            currency: "USD",
            direction: "debit",
          },
          stockImpact: {
            productId: 5,
            warehouseId: 2,
            quantityDelta: 10,
            unit: "units",
          },
          requiredPermissions: [
            { resource: "account_move", action: "create" },
            { resource: "document", action: "write" },
          ],
          budgetConstraint: {
            budgetKey: "opex-q2",
            limitMinor: 100000,
            committedMinor: 20000,
            currency: "USD",
            escalationRole: "controller",
          },
        },
        disambiguation: {
          promptKey: "vendor",
          fieldName: "partnerId",
          prompt: "Confirm vendor",
          entityType: "res_partner",
          candidates: [
            {
              candidateId: "v-high",
              organizationId: 1,
              companyId: 7,
              entityType: "res_partner",
              recordId: 205,
              label: "Acme Supplies Ltd",
              reference: "ACME",
            },
          ],
        },
        requestKey: "plan:1:7:step:0:abcdef",
        recordLinks: [
          {
            module: "accounting",
            entityType: "vendor_bill",
            recordId: 901,
            companyId: 7,
            label: "Vendor Bill #901",
            href: "/accounting/bills/901",
          },
        ],
      },
    ],
    lineage: {
      sequence: 4,
      concurrencyVersion: 2,
      checkpointHash: "a".repeat(64),
      updatedAtMicros: 1_700_000_000_000,
    },
    createdAtMicros: 1_700_000_000_000,
    updatedAtMicros: 1_700_000_000_000,
  }

  const cardData = mapReviewedPlanToCardData(plan)
  const vm = deriveReviewedPlanViewModel(cardData)

  assert.ok(vm.flowLabel.length > 0)
  assert.equal(cardData.checkpointSequence, 4)
  assert.equal(cardData.steps[0].monetaryLabel, "-1416.00 USD")
  assert.equal(cardData.steps[0].stockLabel, "+10 units (WH #2)")
  assert.deepEqual(cardData.steps[0].requiredPermissions, [
    "account_move:create",
    "document:write",
  ])
  assert.match(cardData.steps[0].budgetWarning ?? "", /opex-q2/)
  assert.equal(cardData.steps[0].requiresEscalationApprover, true)
  assert.equal(vm.requiresEscalationInput, true)
  assert.equal(cardData.steps[0].candidates.length, 1)
  assert.equal(cardData.steps[0].recordLinks[0].href, "/accounting/bills/901")
})

test("buildInitialVendorBillDraft and resolveProposalSummary select highest-ranked grounded candidates and citations", () => {
  const analysis = sampleAnalysis()
  const summary = resolveProposalSummary(analysis)
  assert.equal(summary.predictedTarget, "vendor_bill")
  assert.match(summary.rationale ?? "", /supplier invoice/i)
  assert.ok(summary.citations.length >= 1)
  assert.equal(summary.citations[0].pageNumber, 1)

  const draft = buildInitialVendorBillDraft(analysis)
  assert.equal(draft.partnerId, "205")
  assert.equal(draft.journalId, "11")
  assert.equal(draft.payableAccountId, "2100")
  assert.equal(draft.currencyId, "1")
  assert.equal(draft.invoiceDate, "2026-04-15")
  assert.equal(draft.dueDate, "2026-05-15")
  assert.equal(draft.reference, "INV-2026-009")
  assert.equal(draft.lines.length, 1)
  assert.equal(draft.lines[0].expenseAccountId, "6200")
  assert.equal(draft.lines[0].taxId, "31")
  assert.equal(draft.lines[0].quantity, "2")
  assert.equal(draft.lines[0].unitPrice, "600")
})

test("buildInitialVendorBillDraft and buildInitialExpenseDraft never fabricate IDs when grounding candidates are empty", () => {
  const emptyGrounding = sampleAnalysis({
    grounding: {
      vendors: [],
      journals: [],
      payableAccounts: [],
      expenseAccounts: [],
      taxes: [],
      currencies: [],
      employees: [],
      expenseCategories: [],
      expenseSheets: [],
      existingRecords: [],
    },
  })

  const billDraft = buildInitialVendorBillDraft(emptyGrounding)
  assert.equal(billDraft.partnerId, "")
  assert.equal(billDraft.journalId, "")
  assert.equal(billDraft.payableAccountId, "")
  assert.equal(billDraft.currencyId, "")
  assert.equal(billDraft.lines[0].expenseAccountId, "")
  assert.equal(billDraft.lines[0].taxId, "")

  const expenseDraft = buildInitialExpenseDraft(emptyGrounding)
  assert.equal(expenseDraft.employeeId, "")
  assert.equal(expenseDraft.currencyId, "")
  assert.equal(expenseDraft.categoryId, "")
  assert.equal(expenseDraft.expenseSheetId, "")

  const attachDraft = buildInitialAttachExistingDraft(emptyGrounding)
  assert.equal(attachDraft.resModel, "")
  assert.equal(attachDraft.resId, "")
})

test("validateTriageDraft returns per-field inline errors for vendor bill, employee expense, and attach_existing", () => {
  const invalidBill = validateTriageDraft("vendor_bill", {
    partnerId: "",
    journalId: "",
    payableAccountId: "",
    currencyId: "",
    invoiceDate: "",
    dueDate: "",
    reference: "",
    lines: [
      {
        id: "line-1",
        description: "",
        expenseAccountId: "",
        quantity: "0",
        unitPrice: "-5",
        discount: "0",
        taxId: "",
      },
    ],
  })
  assert.ok(invalidBill.partnerId)
  assert.ok(invalidBill.journalId)
  assert.ok(invalidBill.payableAccountId)
  assert.ok(invalidBill.currencyId)
  assert.ok(invalidBill.invoiceDate)
  assert.ok(invalidBill["lines.0.description"])
  assert.ok(invalidBill["lines.0.expenseAccountId"])
  assert.ok(invalidBill["lines.0.quantity"])
  assert.ok(invalidBill["lines.0.unitPrice"])

  const validBill = validateTriageDraft(
    "vendor_bill",
    buildInitialVendorBillDraft(sampleAnalysis()),
  )
  assert.deepEqual(validBill, {})

  const invalidExpense = validateTriageDraft("employee_expense", {
    employeeId: "",
    description: "   ",
    date: "",
    currencyId: "",
    unitAmount: "0",
    quantity: "0",
    categoryId: "",
    expenseSheetId: "",
    reference: "",
  })
  assert.ok(invalidExpense.employeeId)
  assert.ok(invalidExpense.description)
  assert.ok(invalidExpense.date)
  assert.ok(invalidExpense.currencyId)
  assert.ok(invalidExpense.unitAmount)
  assert.ok(invalidExpense.quantity)

  const validExpense = validateTriageDraft(
    "employee_expense",
    buildInitialExpenseDraft(sampleAnalysis()),
  )
  assert.deepEqual(validExpense, {})

  const invalidAttach = validateTriageDraft("attach_existing", {
    selectedCandidateId: "",
    resModel: "",
    resId: "",
    note: "",
  })
  assert.ok(invalidAttach.resModel)
  assert.ok(invalidAttach.resId)

  const validAttach = validateTriageDraft(
    "attach_existing",
    buildInitialAttachExistingDraft(sampleAnalysis()),
  )
  assert.deepEqual(validAttach, {})

  const validKeep = validateTriageDraft("reference_only", { note: "" })
  assert.deepEqual(validKeep, {})
})

test("computeVendorBillTotals and buildDocumentTriagePlanInput compute accurate amounts and wire payloads", () => {
  const analysis = sampleAnalysis()
  const bill = buildInitialVendorBillDraft(analysis)
  bill.lines.push({
    id: "line-2",
    description: "Support retainer",
    expenseAccountId: "6200",
    quantity: "1",
    unitPrice: "200",
    discount: "10",
    taxId: "",
  })

  const totals = computeVendorBillTotals(bill.lines)
  assert.deepEqual(totals.lineSubtotals, [1200, 180])
  assert.equal(totals.total, 1380)

  const planInput = buildDocumentTriagePlanInput({
    companyId: 7,
    documentId: 42,
    target: "vendor_bill",
    vendorBill: bill,
    expense: buildInitialExpenseDraft(analysis),
    attachExisting: buildInitialAttachExistingDraft(analysis),
    referenceOnly: { note: "" },
  })
  assert.equal(planInput.target, "vendor_bill")
  if (planInput.target === "vendor_bill") {
    assert.equal(planInput.vendorBill.partnerId, 205)
    assert.equal(planInput.vendorBill.lines.length, 2)
    assert.deepEqual(planInput.vendorBill.lines[0].taxIds, [31])
    assert.deepEqual(planInput.vendorBill.lines[1].taxIds, [])
  }
})

test("collectTriageGuardrailAlerts and filterUnlinkedDocuments normalize warnings and unlinked queue", () => {
  const alerts = collectTriageGuardrailAlerts(
    {
      duplicateFileChecksum: {
        message: "Matches existing file #19",
        existingRecordHref: "/documents?id=19",
      },
      duplicateBusinessRecord: "Bill INV-2026-009 already exists",
      arithmeticMismatch: "Line sum differs from printed total by 5.00 USD",
      closedPeriod: "Period 2026-01 is closed",
    },
    true,
  )
  assert.equal(alerts.length, 5)
  assert.equal(alerts[0].href, "/documents?id=19")
  assert.equal(alerts[3].severity, "error")
  assert.equal(alerts[4].id, "multi_document_pdf")

  const unlinked = filterUnlinkedDocuments([
    { id: 1, name: "Unlinked Invoice", fileName: "inv.pdf", mimetype: "application/pdf", fileSize: 2048 },
    { id: 2, name: "Linked Bill", resModel: "account_move", isDeleted: false },
    { id: 3, name: "Deleted File", isDeleted: true },
  ])
  assert.equal(unlinked.length, 1)
  assert.equal(unlinked[0].id, 1)
  assert.equal(unlinked[0].fileName, "inv.pdf")
})
