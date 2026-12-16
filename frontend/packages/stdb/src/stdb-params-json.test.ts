import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  camelToSnakeIdentifier,
  encodeIdentity,
  encodeOptionalString,
  encodeOptionalTimestamp,
  encodeReducerCallArgs,
  encodeTaggedUnitEnum,
  stdbParamsToJson,
} from "./stdb-params-json"

describe("stdbParamsToJson", () => {
  it("encodes keyed and legacy return creation with an explicit Option", () => {
    const legacy = stdbParamsToJson({ partnerId: 1n, lines: [] }, "CreateReturnOrderParams")
    assert.deepEqual(legacy.idempotency_key, { none: [] })
    const keyed = stdbParamsToJson(
      { partnerId: 1n, lines: [], idempotencyKey: "return-1" },
      "CreateReturnOrderParams",
    )
    assert.deepEqual(keyed.idempotency_key, { some: "return-1" })
  })

  it("encodes complete update_role compatibility params for revocation and clearing", () => {
    for (const permissions of [["organization:read"], []]) {
      assert.deepEqual(encodeReducerCallArgs("update_role", [7, {
        permissions: { some: permissions },
      }]), [7, {
        permissions: { some: permissions },
        name: { none: [] },
        description: { none: [] },
        is_active: { none: [] },
        metadata: { none: [] },
      }])
    }
  })

  it("encodes requisition line optional fields for typed commands and compat calls", () => {
    const params = {
      lines: [
        { productId: 7n, productUom: 1n, productUomQty: 2, name: "Laptop", sequence: 10 },
        { productId: 8n, productUom: 1n, productUomQty: 1 },
      ],
    }
    const expected = [
      { product_id: 7, product_uom: 1, product_uom_qty: 2, name: { some: "Laptop" }, sequence: { some: 10 } },
      { product_id: 8, product_uom: 1, product_uom_qty: 1, name: { none: [] }, sequence: { none: [] } },
    ]
    assert.deepEqual(stdbParamsToJson(params, "CreatePurchaseRequisitionParams").lines, expected)
    const encoded = encodeReducerCallArgs("create_purchase_requisition", [1, params])
    assert.deepEqual((encoded[1] as Record<string, unknown>).lines, expected)
  })

  it("preserves optional permission-list presence, including an explicit clear", () => {
    for (const permissions of [["contact:read"], []]) {
      assert.deepEqual(stdbParamsToJson({ permissions }, "UpdateRoleParams").permissions, { some: permissions })
      assert.deepEqual(stdbParamsToJson({ permissions }, "CreateRoleParams").permissions, permissions)
      assert.deepEqual(stdbParamsToJson({ permissions: { some: permissions } }, "UpdateRoleParams").permissions, { some: permissions })
    }
    assert.deepEqual(stdbParamsToJson({}, "UpdateRoleParams").permissions, { none: [] })
    assert.deepEqual(stdbParamsToJson({ permissions: null }, "UpdateRoleParams").permissions, { none: [] })
    assert.deepEqual(stdbParamsToJson({ roleIds: [1n, 2n] }), { role_ids: [1, 2] })
  })

  it("encodes optional POS order line and payment values for checkout", () => {
    const params = stdbParamsToJson({
      sessionId: 7n,
      lines: [{ productId: 9n, name: "Laptop", fullProductName: "Demo laptop", loyaltyPoints: 0 }],
      payments: [{ paymentMethodId: 5n, amount: 49.99, transactionId: "POS-1" }],
    }, "CreatePosOrderParams")

    assert.deepEqual(params, {
      session_id: 7,
      partner_id: { none: [] },
      lines: [{
        product_id: 9,
        name: { some: "Laptop" },
        full_product_name: { some: "Demo laptop" },
        customer_note: { none: [] },
        reward_id: { none: [] },
        coupon_id: { none: [] },
        refunded_orderline_id: { none: [] },
        loyalty_points: { some: 0 },
      }],
      payments: [{
        payment_method_id: 5,
        amount: 49.99,
        transaction_id: { some: "POS-1" },
        card_type: { none: [] },
        cardholder_name: { none: [] },
        card_number: { none: [] },
      }],
    })
  })

  it("fills every Option field of nested BOM lines", () => {
    const params = stdbParamsToJson(
      {
        productId: 5n,
        lines: [{ productId: 7n, productQty: 2, productUomId: 1n, operationId: 9n }],
      },
      "CreateBomParams",
    )
    assert.deepEqual(params.lines, [
      {
        product_id: 7,
        product_qty: 2,
        product_uom_id: 1,
        operation_id: { some: 9 },
        child_bom_id: { none: [] },
        metadata: { none: [] },
      },
    ])
  })

  it("encodes statement import row decimal amounts, timestamps, zero and missing values as SATS Options", () => {
    const timestamp = { microsSinceUnixEpoch: 1_791_244_800_000_000n }
    const params = stdbParamsToJson({
      fileName: "bank.csv", idempotencyKey: "bank-reviewed-key", openingBalance: 10,
      rows: [
        { rowNumber: 2, date: timestamp, amount: 125.5, reference: "TX-1", description: "Transfer" },
        { rowNumber: 3, amount: 0 },
        { rowNumber: 4 },
      ],
    }, "StageBankStatementImportParams")
    assert.deepEqual(params.rows, [
      { row_number: 2, date: { some: { __timestamp_micros_since_unix_epoch__: 1_791_244_800_000_000 } }, amount: { some: 125.5 }, reference: { some: "TX-1" }, description: { some: "Transfer" } },
      { row_number: 3, amount: { some: 0 }, date: { none: [] }, reference: { none: [] }, description: { none: [] } },
      { row_number: 4, date: { none: [] }, amount: { none: [] }, reference: { none: [] }, description: { none: [] } },
    ])
    assert.deepEqual(params.file_name, { some: "bank.csv" })
    assert.equal(params.opening_balance, 10)
    assert.deepEqual(stdbParamsToJson(params, "StageBankStatementImportParams"), params)
  })

  it("fills every Option field of nested purchase requisition lines", () => {
    const params = stdbParamsToJson(
      {
        lines: [{ productId: 7n, productUom: 1n, productUomQty: 2, name: "Bolts", sequence: 10 }],
      },
      "CreatePurchaseRequisitionParams",
    )
    assert.deepEqual(params.lines, [
      { product_id: 7, product_uom: 1, product_uom_qty: 2, name: { some: "Bolts" }, sequence: { some: 10 } },
    ])
  })

  it("converts top-level camelCase keys to snake_case", () => {
    assert.deepEqual(
      stdbParamsToJson({ contactName: "Ada", partnerId: 1n }),
      { contact_name: "Ada", partner_id: 1 },
    )
  })

  it("wraps Option fields when structName is provided", () => {
    const out = stdbParamsToJson(
      { contactName: "Ada", email: undefined, partnerId: 1n },
      "CreateLeadParams",
    )
    assert.deepEqual(out.contact_name, { some: "Ada" })
    assert.deepEqual(out.partner_id, { some: 1 })
    assert.deepEqual(out.email, { none: [] })
    assert.deepEqual(out.phone, { none: [] })
  })

  it("emits explicit none for every missing Option field in a struct", () => {
    const out = stdbParamsToJson(
      {
        name: "Smoke Lead",
        priority: "Medium",
        state: "new",
        expectedRevenue: 1000,
        probability: 0,
        tagIds: [],
        contactName: "Ada",
        email: "ada@example.test",
      },
      "CreateLeadParams",
    )
    assert.deepEqual(out.phone, { none: [] })
    assert.deepEqual(out.mobile, { none: [] })
    assert.deepEqual(out.company_name, { none: [] })
    assert.deepEqual(out.email, { some: "ada@example.test" })
  })

  it("encodes Option<u64> zero as none for struct fields", () => {
    const out = stdbParamsToJson({ companyId: 0n }, "CreateContactParams")
    assert.deepEqual(out.company_id, { none: [] })
    assert.deepEqual(out.phone, { none: [] })
  })

  it("preserves zero and negative scalar Option values", () => {
    const validation = stdbParamsToJson(
      { minLength: 0, min: -25.5, max: 0 },
      "FieldValidation",
    )
    assert.deepEqual(validation.min_length, { some: 0 })
    assert.deepEqual(validation.min, { some: -25.5 })
    assert.deepEqual(validation.max, { some: 0 })
    assert.deepEqual(validation.max_length, { none: [] })
    const update = stdbParamsToJson(
      { expectedRevenue: 0, probability: 0 },
      "UpdateOpportunityParams",
    )
    assert.deepEqual(update.expected_revenue, { some: 0 })
    assert.deepEqual(update.probability, { some: 0 })
  })

  it("distinguishes optional u64 counters from relation IDs", () => {
    for (const durationMs of [0, 0n, 25n]) {
      const out = stdbParamsToJson({ durationMs }, "AppendAiChatMessageParams")
      assert.deepEqual(out.duration_ms, { some: Number(durationMs) })
    }
    for (const companyId of [0, 0n, -1, -1n]) {
      const out = stdbParamsToJson({ companyId }, "CreateContactParams")
      assert.deepEqual(out.company_id, { none: [] })
    }
  })

  it("honors explicitly encoded presence for numeric values and relation IDs", () => {
    assert.deepEqual(
      stdbParamsToJson({ companyId: { some: 0n } }, "CreateContactParams").company_id,
      { some: 0 },
    )
    const out = stdbParamsToJson(
      { min: { some: -5 }, max: { some: 0 }, minLength: { none: [] } },
      "FieldValidation",
    )
    assert.deepEqual(out.min, { some: -5 })
    assert.deepEqual(out.max, { some: 0 })
    assert.deepEqual(out.min_length, { none: [] })
  })

  it("serializes signed optional integers without losing zero or negative values", () => {
    for (const value of [0n, -1n, -1_700_000_000_000_000n]) {
      for (const expectedUpdatedAtMicros of [value, { some: value }]) {
        const out = stdbParamsToJson({ expectedUpdatedAtMicros }, "PublishFormConfigurationParams")
        assert.deepEqual(out.expected_updated_at_micros, { some: Number(value) })
      }
    }
    assert.throws(
      () => stdbParamsToJson({ expectedUpdatedAtMicros: -9_007_199_254_740_992n }, "PublishFormConfigurationParams"),
      /exceeds Number.MAX_SAFE_INTEGER/,
    )
  })

  it("preserves nested form validation bounds and false options", () => {
    const out = encodeReducerCallArgs("publish_form_configuration", [7, {
      fields: [{ validation: { required: false, minLength: 0, min: -5, max: 0 } }],
      roleConfigs: [],
    }])[1] as Record<string, unknown>
    const field = (out.fields as Record<string, unknown>[])[0]
    assert.deepEqual(field.validation, {
      required: false,
      min_length: { some: 0 },
      max_length: { none: [] },
      min: { some: -5 },
      max: { some: 0 },
      pattern: { none: [] },
      message: { none: [] },
    })
    assert.deepEqual(
      stdbParamsToJson({ active: false }, "UpdateAccountTaxParams").active,
      { some: false },
    )
  })

  it("does not send a row-only asset field in the create contract", () => {
    const out = stdbParamsToJson({ name: "Machine" }, "CreateAccountAssetParams")
    assert.equal("salvage_move_id" in out, false)
    assert.deepEqual(out.depreciation_schedule, { none: [] })
    assert.deepEqual(stdbParamsToJson({}, "AccountAsset").salvage_move_id, { none: [] })
  })

  it("wraps an end-contact-role reason as an optional string", () => {
    const out = stdbParamsToJson(
      { reason: "test correction" },
      "EndContactRoleParams",
    )
    assert.deepEqual(out.reason, { some: "test correction" })
  })

  it("encodeReducerCallArgs SATS-encodes the trailing params object", () => {
    const encoded = encodeReducerCallArgs("create_lead", [
      1,
      { name: "L", contactName: "L", email: "a@b.test", tagIds: [] },
    ])
    assert.equal(encoded[0], 1)
    const params = encoded[1] as Record<string, unknown>
    assert.equal(params.name, "L")
    assert.deepEqual(params.contact_name, { some: "L" })
    assert.deepEqual(params.email, { some: "a@b.test" })
    assert.deepEqual(params.tag_ids, [])
    assert.deepEqual(params.phone, { none: [] })
    assert.deepEqual(params.stage_id, { none: [] })
  })

  it("encodeReducerCallArgs SATS-encodes CreateAccountAccountParams fixtures", () => {
    const encoded = encodeReducerCallArgs("create_account_account", [
      9,
      {
        company_id: 28,
        code: "PTESTD",
        name: "Permission test debit account",
        user_type_id: 7,
        currency_id: null,
        internal_type: { tag: "Expense" },
        internal_group: { tag: "Expense" },
        group_id: null,
        reconcile: false,
        tax_ids: [],
        note: null,
        opening_debit: 0,
        opening_credit: 0,
        allowed_journal_ids: [],
        non_trade: false,
        is_off_balance: false,
        metadata: JSON.stringify({ test: "auth-permission-enforcement" }),
      },
    ])

    assert.equal(encoded[0], 9)
    assert.deepEqual(encoded[1], {
      company_id: { some: 28 },
      code: "PTESTD",
      name: "Permission test debit account",
      user_type_id: 7,
      currency_id: { none: [] },
      internal_type: { some: { expense: [] } },
      internal_group: { some: { expense: [] } },
      group_id: { none: [] },
      reconcile: false,
      tax_ids: [],
      note: { none: [] },
      opening_debit: 0,
      opening_credit: 0,
      allowed_journal_ids: [],
      non_trade: false,
      is_off_balance: false,
      metadata: { some: JSON.stringify({ test: "auth-permission-enforcement" }) },
    })
  })

  it("encodeReducerCallArgs SATS-encodes convert_lead_to_customer params", () => {
    const encoded = encodeReducerCallArgs("convert_lead_to_customer", [
      1,
      42,
      {
        createContact: true,
        createOpportunity: true,
        opportunityStageId: 7,
      },
    ])
    assert.equal(encoded[0], 1)
    assert.equal(encoded[1], 42)
    const params = encoded[2] as Record<string, unknown>
    assert.equal(params.create_contact, true)
    assert.equal(params.create_opportunity, true)
    assert.deepEqual(params.opportunity_stage_id, { some: 7 })
    assert.deepEqual(params.company_id, { none: [] })
    assert.deepEqual(params.contact_type, { none: [] })
    assert.deepEqual(params.metadata, { none: [] })
  })

  it("encodeReducerCallArgs snake_cases convert_opportunity_to_sale_order params", () => {
    const encoded = encodeReducerCallArgs("convert_opportunity_to_sale_order", [
      99,
      { pricelistId: 3, warehouseId: 5 },
    ])
    assert.equal(encoded[0], 99)
    const params = encoded[1] as Record<string, unknown>
    assert.equal(params.pricelist_id, 3)
    assert.equal(params.warehouse_id, 5)
  })

  it("encodeReducerCallArgs SATS-encodes create_sale_order params without camelCase companyId", () => {
    const encoded = encodeReducerCallArgs("create_sale_order", [
      1,
      {
        company_id: 28,
        partner_id: 2,
        partner_invoice_id: 2,
        partner_shipping_id: 2,
        pricelist_id: 1,
        currency_id: 1,
        warehouse_id: 1,
        order_lines: [],
        origin: "perm-so",
      },
    ])
    const params = encoded[1] as Record<string, unknown>
    assert.deepEqual(params.company_id, { some: 28 })
    assert.deepEqual(params.proposal_id, { none: [] })
    assert.deepEqual(params.order_lines, [])
    assert.equal("companyId" in params, false)
  })

  it("encodeReducerCallArgs encodes contact identity fields and optional values", () => {
    assert.deepEqual(
      encodeReducerCallArgs("create_contact_identity", [1, {
        contactId: 2,
        companyId: 3,
        kind: { tag: "Primary" },
        rawValue: "+12025550101",
        isPreferred: true,
        verificationState: null,
        metadata: null,
      }]),
      [1, {
      contact_id: 2,
      company_id: { some: 3 },
      kind: { primary: [] },
      raw_value: "+12025550101",
      is_preferred: true,
      verification_state: { none: [] },
      metadata: { none: [] },
      }],
    )
  })

  it("encodeReducerCallArgs SATS-encodes nested return order line Option fields", () => {
    const encoded = encodeReducerCallArgs("create_return_order", [
      1,
      28,
      {
        partnerId: 5n,
        saleOrderId: 8n,
        returnReason: "defective",
        lines: [
          {
            productId: 3n,
            productUom: 1n,
            productUomQty: 1,
            priceUnit: 1200,
            toRefund: true,
          },
        ],
      },
    ])
    const params = encoded[2] as Record<string, unknown>
    const line = (params.lines as Record<string, unknown>[])[0]
    assert.deepEqual(params.sale_order_id, { some: 8 })
    assert.deepEqual(params.return_reason, { some: "defective" })
    assert.deepEqual(line.sale_order_line_id, { none: [] })
    assert.equal(line.product_id, 3)
  })

  it("stdbParamsToJson SATS-encodes nested purchase requisition line Option fields", () => {
    const params = stdbParamsToJson({
      lines: [{
        productId: 3n,
        productUom: 1n,
        productUomQty: 2,
        name: "Operator requisition",
        sequence: 10,
      }],
    }, "CreatePurchaseRequisitionParams")
    const line = (params.lines as Record<string, unknown>[])[0]
    assert.deepEqual(line.name, { some: "Operator requisition" })
    assert.deepEqual(line.sequence, { some: 10 })
    assert.equal(line.product_id, 3)
  })

  it("encodeReducerCallArgs SATS-encodes CreateCreditNoteFromReturnOrderParams metadata", () => {
    const encoded = encodeReducerCallArgs("create_credit_note_from_return_order", [
      1,
      28,
      9,
      {
        journalId: 2n,
        defaultIncomeAccountId: 3n,
        receivableLine: {
          accountId: 4n,
          debit: 100,
          credit: 0,
          name: "Receivable",
        },
        incomeLine: {
          accountId: 5n,
          debit: 0,
          credit: 100,
          name: "Income",
        },
      },
    ])
    const params = encoded[3] as Record<string, unknown>
    assert.deepEqual(params.metadata, { none: [] })
  })

  it("encodeReducerCallArgs encodes CreateProposalParams struct for create_proposal", () => {
    const encoded = encodeReducerCallArgs("create_proposal", [
      1,
      2,
      {
        title: "Title",
        clientName: "Client",
        currencyId: 1,
        value: 5000,
        deadline: null,
        description: null,
        templateId: null,
        partnerId: null,
        documentFolderId: null,
        metadata: null,
      },
    ])
    const params = encoded[2] as Record<string, unknown>
    assert.equal(params.title, "Title")
    assert.equal(params.client_name, "Client")
    assert.equal(params.currency_id, 1)
    assert.deepEqual(params.deadline, { none: [] })
    assert.deepEqual(params.description, { none: [] })
    assert.deepEqual(params.template_id, { none: [] })
    assert.deepEqual(params.partner_id, { none: [] })
    assert.deepEqual(params.document_folder_id, { none: [] })
    assert.deepEqual(params.metadata, { none: [] })
  })

  it("encodeReducerCallArgs SATS-encodes flat Option args for update_payment_term", () => {
    const encoded = encodeReducerCallArgs("update_payment_term", [
      1,
      42,
      null,
      null,
      false,
    ])
    assert.deepEqual(encoded[2], { none: [] })
    assert.deepEqual(encoded[3], { none: [] })
    assert.deepEqual(encoded[4], { some: false })
  })

  it("encodeOptionalString treats empty string as none", () => {
    assert.deepEqual(encodeOptionalString(""), { none: [] })
    assert.deepEqual(encodeOptionalString("notes"), { some: "notes" })
  })

  it("encodeOptionalTimestamp encodes Date values for SpacetimeDB HTTP", () => {
    const d = new Date("2026-01-15T12:00:00.000Z")
    const encoded = encodeOptionalTimestamp(d)
    assert.ok(encoded && typeof encoded === "object" && "some" in encoded)
    const ts = (encoded as { some: Record<string, unknown> }).some
    assert.equal(
      ts.__timestamp_micros_since_unix_epoch__,
      Number(BigInt(d.getTime()) * 1000n),
    )
  })

  it("encodes timestamps for SpacetimeDB HTTP", () => {
    assert.deepEqual(
      stdbParamsToJson({
        dateFrom: { microsSinceUnixEpoch: 1_700_000_000_000_000n },
      }),
      {
        date_from: { __timestamp_micros_since_unix_epoch__: 1_700_000_000_000_000 },
      },
    )
  })

  it("wraps present optional timestamps using SATS Option JSON", () => {
    assert.deepEqual(
      stdbParamsToJson(
        {
          date: { microsSinceUnixEpoch: 1_700_000_000_000_000n },
        },
        "CreatePaymentParams",
      ).date,
      {
        some: {
          __timestamp_micros_since_unix_epoch__: 1_700_000_000_000_000,
        },
      },
    )
  })

  it("encodes payment transaction timestamps through compatibility reducer calls", () => {
    const encoded = encodeReducerCallArgs("create_payment_transaction", [
      42,
      {
        companyId: 7,
        occurredAt: {
          some: { microsSinceUnixEpoch: 1_700_000_000_000_000n },
        },
      },
    ])
    const params = encoded[1] as Record<string, unknown>
    assert.equal(params.company_id, 7)
    assert.deepEqual(params.occurred_at, {
      some: {
        __timestamp_micros_since_unix_epoch__: 1_700_000_000_000_000,
      },
    })
  })

  it("encodeReducerCallArgs SATS-encodes update_sale_order params", () => {
    const encoded = encodeReducerCallArgs("update_sale_order", [
      42,
      { clientOrderRef: "SO-UPDATED" },
    ])
    assert.equal(encoded[0], 42)
    const params = encoded[1] as Record<string, unknown>
    assert.deepEqual(params.client_order_ref, { some: "SO-UPDATED" })
    assert.deepEqual(params.note, { none: [] })
  })

  it("encodes tagged unit enums as SATS sum JSON", () => {
    assert.deepEqual(
      stdbParamsToJson({ discountPolicy: { tag: "WithDiscount" } }),
      { discount_policy: { withDiscount: [] } },
    )
  })

  it("encodes CreateEmployeeParams enums and option fields through reducer calls", () => {
    const encoded = encodeReducerCallArgs("create_employee", [
      7,
      {
        companyId: 11,
        employmentType: { tag: "FullTime" },
        name: "Ada Lovelace",
        isActive: true,
      },
    ])
    const params = encoded[1] as Record<string, unknown>
    assert.deepEqual(params.company_id, { some: 11 })
    assert.equal(params.name, "Ada Lovelace")
    assert.deepEqual(params.employment_type, { fullTime: [] })
    assert.equal(params.is_active, true)
    assert.deepEqual(params.job_id, { none: [] })
    assert.deepEqual(params.metadata, { none: [] })
  })

  it("encodes CreateTaskParams state enums and option fields through reducer calls", () => {
    const encoded = encodeReducerCallArgs("create_task", [
      7,
      {
        companyId: 11,
        state: { tag: "InProgress" },
        name: "Prepare shipment",
      },
    ])
    const params = encoded[1] as Record<string, unknown>
    assert.deepEqual(params.company_id, { some: 11 })
    assert.deepEqual(params.state, { inProgress: [] })
    assert.equal(params.name, "Prepare shipment")
    assert.deepEqual(params.project_id, { none: [] })
    assert.deepEqual(params.metadata, { none: [] })
  })

  it("encodes tagged payload enums and optional analytics/AI fields", () => {
    const widget = encodeReducerCallArgs("create_dashboard_widget", [
      1,
      { name: "KPI", widgetType: { tag: "Kpi" }, model: "sale_order", fields: [] },
    ])[1] as Record<string, unknown>
    assert.deepEqual(widget.widget_type, { kpi: [] })
    assert.deepEqual(widget.metadata, { none: [] })

    const insight = encodeReducerCallArgs("create_ai_insight", [
      1,
      { tag: "High" },
      { severity: { tag: "High" }, title: "Alert", description: "Details" },
    ])[2] as Record<string, unknown>
    assert.deepEqual(insight.severity, { high: [] })
    assert.deepEqual(insight.metadata, { none: [] })
  })

  it("encodes publish_form_configuration and its nested form structs", () => {
    const encoded = encodeReducerCallArgs("publish_form_configuration", [
      7,
      {
        moduleId: "crm",
        formId: "new-lead",
        name: "New Lead",
        description: "Create a lead",
        isSystemDefault: true,
        fields: [
          {
            fieldId: "lead_source",
            name: "lead_source",
            label: "Lead Source",
            fieldType: { tag: "Select" },
            options: [{ value: "website", label: "Website", color: "blue" }],
            validation: { required: true, minLength: 1 },
            aiSuggestions: [],
            order: 1,
            isSystem: true,
            isEnabled: true,
            showInList: true,
            width: { tag: "Half" },
          },
        ],
        roleConfigs: [],
        replaceMissingFields: false,
      },
    ])

    const params = encoded[1] as Record<string, unknown>
    assert.deepEqual(params.description, { some: "Create a lead" })
    assert.deepEqual(params.expected_updated_at_micros, { none: [] })
    const field = (params.fields as Record<string, unknown>[])[0]
    assert.deepEqual(field.field_type, { select: [] })
    assert.deepEqual(field.description, { none: [] })
    assert.deepEqual(field.visibility_json, { none: [] })
    assert.deepEqual(field.width, { half: [] })
    assert.deepEqual(field.validation, {
      required: true,
      min_length: { some: 1 },
      max_length: { none: [] },
      min: { none: [] },
      max: { none: [] },
      pattern: { none: [] },
      message: { none: [] },
    })
    assert.deepEqual(field.options, [
      { value: "website", label: "Website", color: { some: "blue" }, icon: { none: [] } },
    ])
  })

  it("encodes set_record_custom_field_values and its nested entries", () => {
    const encoded = encodeReducerCallArgs("set_record_custom_field_values", [
      7,
      19,
      {
        model: "lead",
        recordId: 41n,
        entries: [{ fieldKey: "custom:region", valueJson: '"north"' }],
      },
    ])

    assert.deepEqual(encoded[2], {
      model: "lead",
      record_id: 41,
      entries: [{ field_key: "custom:region", value_json: '"north"' }],
    })
  })

  it("converts nested object keys recursively", () => {
    assert.deepEqual(
      stdbParamsToJson({
        autoPost: true,
        lineIds: [{ productId: 2, taxIds: [1, 2] }],
      }),
      {
        auto_post: true,
        line_ids: [{ product_id: 2, tax_ids: [1, 2] }],
      },
    )
  })

  it("emits explicit none for CreatePaymentTermParams option fields", () => {
    const out = stdbParamsToJson({ name: "Net 30" }, "CreatePaymentTermParams")
    assert.equal(out.name, "Net 30")
    assert.deepEqual(out.note, { none: [] })
  })

  it("wraps Option<TicketPriority> on UpdateTicketParams", () => {
    const out = stdbParamsToJson(
      { name: "Updated", priority: { tag: "High" } },
      "UpdateTicketParams",
    )
    assert.deepEqual(out.name, { some: "Updated" })
    assert.deepEqual(out.priority, { some: { high: [] } })
    assert.deepEqual(out.description, { none: [] })
    assert.deepEqual(out.stage_id, { none: [] })
  })

  it("leaves already snake_case keys unchanged", () => {
    assert.deepEqual(stdbParamsToJson({ company_id: 7, active: false }), {
      company_id: 7,
      active: false,
    })
  })

  it("encodes subscription invoice option fields", () => {
    assert.deepEqual(
      stdbParamsToJson(
        {
          invoiceDate: { microsSinceUnixEpoch: 1_790_985_600_000_000n },
          billingRunKey: "run-41",
          incomeAccountId: 807n,
          receivableAccountId: 805n,
        },
        "GenerateSubscriptionInvoiceParams",
      ),
      {
        invoice_date: {
          __timestamp_micros_since_unix_epoch__: 1_790_985_600_000_000,
        },
        billing_run_key: { some: "run-41" },
        journal_id: { none: [] },
        income_account_id: 807,
        receivable_account_id: 805,
        tax_account_id: { none: [] },
      },
    )
  })

  it("emits every optional subscription payment field", () => {
    assert.deepEqual(
      stdbParamsToJson(
        {
          invoiceMoveId: 41n,
          paymentJournalId: 7n,
          bankAccountId: 1200n,
          receivableAccountId: 805n,
          cogsAccountId: 808n,
          inventoryAccountId: 809n,
        },
        "ApplySubscriptionInvoicePaymentParams",
      ),
      {
        invoice_move_id: 41,
        payment_journal_id: 7,
        bank_account_id: 1200,
        receivable_account_id: 805,
        amount: { none: [] },
        payment_date: { none: [] },
        cogs_account_id: 808,
        inventory_account_id: 809,
        ref: { none: [] },
        memo: { none: [] },
      },
    )
  })
})

describe("workflow subject snapshot reducer params", () => {
  it("encodes the generated params struct with SATS snake_case fields", () => {
    assert.deepEqual(
      encodeReducerCallArgs("request_workflow_subject_snapshot", [
        2n,
        3n,
        {
          subjectModel: "sale_order",
          subjectId: 5n,
          workflowVersionId: 7n,
        },
      ]),
      [
        2n,
        3n,
        {
          subject_model: "sale_order",
          subject_id: 5,
          workflow_version_id: 7,
        },
      ],
    )
  })
})

describe("encodeTaggedUnitEnum", () => {
  it("lowercases the first character of the tag", () => {
    assert.deepEqual(encodeTaggedUnitEnum({ tag: "Percent" }), { percent: [] })
    assert.deepEqual(encodeTaggedUnitEnum({ tag: "PythonCode" }), { pythonCode: [] })
  })
})

describe("encodeReducerCallArgs grant_permission", () => {
  it("SATS-encodes permission subject and action enums", () => {
    const encoded = encodeReducerCallArgs("grant_permission", [
      1,
      {
        subject: { tag: "Role", value: 42 },
        resource: "account_move",
        action: { tag: "Write" },
        effect: { tag: "Allow" },
      },
    ])
    assert.deepEqual(encoded[1], {
      subject: { role: 42 },
      resource: "account_move",
      action: { write: [] },
      effect: { allow: [] },
    })
  })
})

describe("encodeReducerCallArgs create_saved_report", () => {
  it("emits explicit none for optional saved report fields", () => {
    const encoded = encodeReducerCallArgs("create_saved_report", [
      1,
      2,
      {
        name: "Pivot Smoke",
        model: "trial_balance",
        rowDimension: "accountCode",
        measureField: "closingDebit",
        measureOp: "sum",
        isActive: true,
      },
    ])
    assert.equal(encoded[0], 1)
    assert.equal(encoded[1], 2)
    const params = encoded[2] as Record<string, unknown>
    assert.equal(params.name, "Pivot Smoke")
    assert.deepEqual(params.column_dimension, { none: [] })
    assert.deepEqual(params.filter_json, { none: [] })
    assert.deepEqual(params.metadata, { none: [] })
  })
})

describe("encodeReducerCallArgs claim_workflow_human_task", () => {
  it("emits explicit none for optional acting_for", () => {
    const encoded = encodeReducerCallArgs("claim_workflow_human_task", [
      1,
      {
        companyId: 2,
        taskId: 10,
        expectedRevision: 1,
        actingFor: null,
        idempotencyKey: "claim-1",
        correlationId: "corr-1",
      },
    ])
    assert.equal(encoded[0], 1)
    const params = encoded[1] as Record<string, unknown>
    assert.equal(params.task_id, 10)
    assert.equal(params.expected_revision, 1)
    assert.deepEqual(params.acting_for, { none: [] })
  })
})

describe("workflow task optional identities", () => {
  const rawIdentity = "AB".repeat(32)
  const encodedIdentity = encodeIdentity(rawIdentity)
  const tasks = [
    ["claim_workflow_human_task", "ClaimWorkflowHumanTaskParams"],
    ["decide_workflow_human_task", "DecideWorkflowHumanTaskParams"],
  ] as const

  for (const [reducer, structName] of tasks) {
    it(`${reducer} encodes raw and encoded identities with exactly one Some wrapper`, () => {
      for (const identity of [rawIdentity, `0x${rawIdentity}`, encodedIdentity]) {
        for (const actingFor of [identity, { some: identity }]) {
          const input = { taskId: 10n, expectedRevision: 1n, actingFor }
          const params = stdbParamsToJson(input, structName)
          assert.deepEqual(params.acting_for, { some: encodedIdentity })
          assert.deepEqual(encodeReducerCallArgs(reducer, [1, input]), [1, params])
          assert.deepEqual(stdbParamsToJson(params, structName), params)
          assert.deepEqual(encodeReducerCallArgs(reducer, [1, params]), [1, params])
        }
      }
    })

    it(`${reducer} preserves absent and explicit None identities`, () => {
      for (const input of [{}, { actingFor: null }, { actingFor: undefined }, { actingFor: { none: [] } }]) {
        const params = stdbParamsToJson(input, structName)
        assert.deepEqual(params.acting_for, { none: [] })
        assert.deepEqual(encodeReducerCallArgs(reducer, [1, input]), [1, params])
        assert.deepEqual(stdbParamsToJson(params, structName), params)
      }
    })
  }

  it("preserves required identity struct fields and flat arguments without Option wrapping", () => {
    const params = stdbParamsToJson({
      delegatorIdentity: encodedIdentity,
      delegateeIdentity: encodedIdentity,
    }, "CreateWorkflowDelegationParams")
    assert.deepEqual(params.delegator_identity, encodedIdentity)
    assert.deepEqual(params.delegatee_identity, encodedIdentity)
    assert.deepEqual(stdbParamsToJson(params, "CreateWorkflowDelegationParams"), params)
    for (const identity of [rawIdentity, encodedIdentity]) {
      assert.deepEqual(encodeReducerCallArgs("assign_role", [identity, {}])[0], encodedIdentity)
      assert.deepEqual(encodeReducerCallArgs("add_org_member", [identity, {}])[0], encodedIdentity)
    }
  })
})

describe("camelToSnakeIdentifier", () => {
  it("handles Odoo-style relation suffixes", () => {
    assert.equal(camelToSnakeIdentifier("showLotsM2O"), "show_lots_m2o")
    assert.equal(camelToSnakeIdentifier("partnerM2M"), "partner_m2m")
  })

  it("handles numeric image field suffixes", () => {
    assert.equal(camelToSnakeIdentifier("image1920Url"), "image_1920_url")
    assert.equal(camelToSnakeIdentifier("image128Url"), "image_128_url")
  })

  it("preserves the generated 1K acronym boundary", () => {
    assert.equal(camelToSnakeIdentifier("costPer1KTokens"), "cost_per_1k_tokens")
    assert.equal(
      camelToSnakeIdentifier("inputCostPer1KMicrounits"),
      "input_cost_per_1k_microunits",
    )
    assert.equal(
      camelToSnakeIdentifier("outputCostPer1KMicrounits"),
      "output_cost_per_1k_microunits",
    )
  })
})
