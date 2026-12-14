import assert from "node:assert/strict"
import test from "node:test"

import {
  formConfigVersion,
  resolveAssistantImportJob,
  resolveFormPublishEffect,
  resolveImportCommitEffect,
  sha256Hex,
} from "./form-import-effect"
import { AmbiguousOperationEffectError } from "./operation-effect"

const form = (id: bigint, org: bigint, moduleId: string, formId: string, version: number, isActive = true) => ({
  id,
  organizationId: org,
  moduleId,
  formId,
  configVersion: version,
  isActive,
})

test("first publish resolves the exact form at config_version 1", () => {
  assert.deepEqual(resolveFormPublishEffect([form(3n, 1n, "crm", "new-lead", 1)], 1n, "crm", "new-lead", null), {
    resource: "form-configs",
    id: "3",
  })
})

test("republish requires exactly the next version", () => {
  const rows = [form(3n, 1n, "crm", "new-lead", 2)]
  assert.deepEqual(resolveFormPublishEffect(rows, 1n, "crm", "new-lead", 1), { resource: "form-configs", id: "3" })
  assert.equal(resolveFormPublishEffect(rows, 1n, "crm", "new-lead", 2), null)
  assert.equal(resolveFormPublishEffect(rows, 1n, "crm", "new-lead", 0), null)
})

test("other forms, other organizations and inactive rows never prove the effect", () => {
  assert.equal(resolveFormPublishEffect([form(3n, 1n, "crm", "other", 1)], 1n, "crm", "new-lead", null), null)
  assert.equal(resolveFormPublishEffect([form(3n, 2n, "crm", "new-lead", 1)], 1n, "crm", "new-lead", null), null)
  assert.equal(resolveFormPublishEffect([form(3n, 1n, "crm", "new-lead", 1, false)], 1n, "crm", "new-lead", null), null)
})

test("accepts snake_case rows and reports the prior version", () => {
  const rows = [{ id: "3", organization_id: "1", module_id: "crm", form_id: "new-lead", config_version: 4, is_active: true }]
  assert.equal(formConfigVersion(rows, 1n, "crm", "new-lead"), 4)
  assert.equal(formConfigVersion(rows, 1n, "crm", "missing"), null)
  assert.deepEqual(resolveFormPublishEffect(rows, 1n, "crm", "new-lead", 3), { resource: "form-configs", id: "3" })
})

test("duplicate form rows are an invariant failure, not newest-wins", () => {
  const rows = [form(3n, 1n, "crm", "new-lead", 1), form(4n, 1n, "crm", "new-lead", 2)]
  assert.throws(() => resolveFormPublishEffect(rows, 1n, "crm", "new-lead", 1), AmbiguousOperationEffectError)
})

const job = (id: bigint, org: bigint, table: string, status: string, sha: string | null) => ({
  id,
  organizationId: org,
  tableName: table,
  status,
  metadata: sha === null ? null : JSON.stringify({ sha256: sha }),
})

test("sha256Hex matches the standard test vector", async () => {
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
})

test("import commit resolves the exact job stamped with the file hash", () => {
  const jobs = [job(7n, 1n, "hr_payslip", "success", "aa"), job(8n, 1n, "hr_payslip", "success", "bb")]
  assert.deepEqual(resolveImportCommitEffect(jobs, 1n, "hr_payslip", "bb"), {
    resource: "import-jobs",
    id: "8",
    href: "/settings/import-jobs/8",
  })
})

test("failed, pending, foreign-org, wrong-entity and unstamped jobs do not prove a commit", () => {
  assert.equal(resolveImportCommitEffect([job(7n, 1n, "hr_payslip", "failed", "aa")], 1n, "hr_payslip", "aa"), null)
  assert.equal(resolveImportCommitEffect([job(7n, 1n, "hr_payslip", "pending", "aa")], 1n, "hr_payslip", "aa"), null)
  assert.equal(resolveImportCommitEffect([job(7n, 2n, "hr_payslip", "success", "aa")], 1n, "hr_payslip", "aa"), null)
  assert.equal(resolveImportCommitEffect([job(7n, 1n, "hr_leave", "success", "aa")], 1n, "hr_payslip", "aa"), null)
  assert.equal(resolveImportCommitEffect([job(7n, 1n, "hr_payslip", "success", null)], 1n, "hr_payslip", "aa"), null)
})

test("two committed jobs for one hash are an invariant failure", () => {
  const jobs = [job(7n, 1n, "hr_payslip", "success", "aa"), job(8n, 1n, "hr_payslip", "partial", "aa")]
  assert.throws(() => resolveImportCommitEffect(jobs, 1n, "hr_payslip", "aa"), AmbiguousOperationEffectError)
})

test("form version readback enforces the stored positive u32 and the exact scalar identity", () => {
  const published = form(3n, 1n, "crm", "new-lead", 1)
  for (const configVersion of [0, -1, 2 ** 32, true, [1], "1.0", null]) {
    const invalid = [{ ...published, configVersion }]
    assert.throws(() => formConfigVersion(invalid, 1n, "crm", "new-lead"), /Invalid published form version/)
    assert.throws(() => resolveFormPublishEffect(invalid, 1n, "crm", "new-lead", null), /Invalid published form version/)
  }
  for (const change of [{ id: 0 }, { formId: ["new-lead"] }, { moduleId: ["crm"] }]) {
    assert.equal(resolveFormPublishEffect([{ ...published, ...change }], 1n, "crm", "new-lead", null), null)
  }
})

test("only an exact committed file and positive job identity survive ambiguous import retries", async () => {
  const csv = "name,value\r\nÉlectricité,582400\r\n"
  const sha = await sha256Hex(csv)
  const committed = job(9007199254740993n, 1n, "hr_payslip", "partial", sha)
  const failed = job(8n, 1n, "hr_payslip", "failed", sha)
  const retry = resolveImportCommitEffect([failed, committed], 1n, "hr_payslip", sha)
  assert.equal(retry?.id, "9007199254740993")
  assert.equal(resolveImportCommitEffect([committed], 1n, "hr_payslip", await sha256Hex(csv.normalize("NFD"))), null)
  for (const change of [{ id: 0 }, { status: ["partial"] }, { tableName: ["hr_payslip"] }, { metadata: "{" }]) {
    assert.equal(resolveImportCommitEffect([{ ...committed, ...change }], 1n, "hr_payslip", sha), null)
  }
})

test("contact receipts use only the submitted hash even if another import appears first", async () => {
  const sha = await sha256Hex("email,name\nada@example.test,Ada")
  const submitted = job(9007199254740993n, 1n, "contact", "success", sha)
  const rows = [
    job(9007199254740994n, 1n, "contact", "success", await sha256Hex("unrelated")),
    job(9n, 2n, "contact", "success", sha),
    job(8n, 1n, "contact", "rolled_back", sha),
    { ...submitted, metadata: { some: submitted.metadata } },
  ]
  assert.deepEqual(resolveImportCommitEffect(rows, 1n, "contact", sha), {
    resource: "import-jobs",
    id: "9007199254740993",
    href: "/settings/import-jobs/9007199254740993",
  })
})

test("legacy assistant receipts require a new, scoped job for the exact submitted bytes", async () => {
  const csv = "name\r\nÉlectricité  \r\n"
  const hash = await sha256Hex(csv)
  const other = await sha256Hex(csv.trim())
  for (const entity of ["lead", "opportunity", "product", "project_task", "sale_order", "sale_order_line"]) {
    const old = job(2n, 1n, entity, "success", hash)
    const fresh = job(9007199254740993n, 1n, entity, "partial", hash)
    const after = [old, job(4n, 1n, entity, "success", other), job(6n, 2n, entity, "success", hash),
      job(9n, 1n, "unrelated", "success", hash), fresh]
    assert.deepEqual(resolveAssistantImportJob([old], after, 1n, entity, hash), {
      resource: "import-jobs", id: "9007199254740993", href: "/settings/import-jobs/9007199254740993", status: "partial",
    })
    assert.equal(resolveAssistantImportJob(after, after, 1n, entity, hash), null)
    assert.equal(resolveAssistantImportJob([old], [fresh], 1n, entity, hash), null)
    assert.equal(resolveAssistantImportJob([old], [...after, job(7n, 1n, entity, "success", null)], 1n, entity, hash), null)
    const failed = job(12n, 1n, entity, "failed", hash)
    assert.equal(resolveAssistantImportJob([old], [old, failed], 1n, entity, hash)?.status, "failed")
    assert.equal(resolveAssistantImportJob([old], [...after, failed], 1n, entity, hash), null)
    for (const change of [{ id: "0" }, { id: "1 2" }, { metadata: null }, { status: "pending" }, { status: "rolled_back" }]) {
      assert.equal(resolveAssistantImportJob([old], [old, { ...fresh, ...change }], 1n, entity, hash), null)
    }
  }
})
