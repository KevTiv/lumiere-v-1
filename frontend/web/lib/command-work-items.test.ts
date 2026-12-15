import assert from "node:assert/strict"
import test from "node:test"
import { readCommandResponse } from "./command-record-search"
import { parseWorkItemCommand, resolveWorkItem } from "./command-work-items"

const scope = { organizationId: 9, companyId: 7, actorIdentity: "actor" }
const signal = new AbortController().signal
const fallback = (_key: string, { defaultValue }: { defaultValue: string }) => defaultValue

function command(query: string) {
  const result = parseWorkItemCommand(query, fallback)
  assert.ok(result)
  return result
}

function lookup(query: string, path: string, response: Response) {
  return resolveWorkItem(command(query), scope, signal, async (input, init) => {
    assert.equal(input, path)
    assert.equal(init?.method ?? "GET", "GET")
    assert.equal(init?.cache, "no-store")
    assert.equal(init?.signal, signal)
    return response
  })
}

test("work commands require a targeted phrase and preserve localized references", () => {
  for (const query of ["42", "review approval", "import jobs", "find approval 42"]) {
    assert.equal(parseWorkItemCommand(query, fallback), undefined)
  }
  const match = parseWorkItemCommand("  examiner   proposition  P-É17 ", (key, options) =>
    key.endsWith("reviewProposal.aliases") ? "examiner proposition" : options.defaultValue)
  assert.equal(match?.command.key, "reviewProposal")
  assert.equal(match?.reference, "P-É17")
})

test("invalid references make no requests", async () => {
  for (const query of ["import job foo", "review approval -42", "import job 0", "review proposal 18446744073709551616", "review proposal " + "é".repeat(81)]) {
    assert.equal(await resolveWorkItem(command(query), scope, signal, () => assert.fail("unexpected request")), null)
  }
})

test("expired searches never start a lookup", async () => {
  await assert.rejects(resolveWorkItem(command("review approval 42"), scope, AbortSignal.abort(), () => {
    assert.fail("unexpected request")
  }), { name: "AbortError" })
})

test("nested u64 record references retain all digits without changing other fields", async () => {
  const body = '{"data":[{"id":7,"orderId":9007199254740993,"company_id":18446744073709551615,"amount":42.1}]}'
  assert.deepEqual(await readCommandResponse(new Response(body)), {
    data: [{ id: 7, orderId: "9007199254740993", company_id: "18446744073709551615", amount: 42.1 }],
  })
  await assert.rejects(readCommandResponse(new Response('{"id":18446744073709551616}')), /Unverifiable record ID/)
})

const approval = {
  id: 42, companyId: 7, organizationId: 9, workModule: "purchasing", workAssignedToMe: false,
  workSourceTitle: "Office supplies", workTeamRefs: [], workActions: [], status: { tag: "Open" },
}
const taskPath = "/api/query/workflow-human-tasks?companyId=7&workScope=finance&workView=eligible&limit=50&taskId=42"

test("approval lookup opens only one exact eligible task in the current company", async () => {
  const page = (data: unknown[]) => Response.json({ data, nextCursor: null, complete: true })
  assert.deepEqual(await lookup("review approval #42", taskPath, page([approval])), {
    href: "/approvals?taskId=42&taskCompany=7", detail: "#42 · Office supplies",
  })
  for (const rows of [[], [approval, approval], [{ ...approval, id: 43 }]]) {
    assert.equal(await lookup("review approval 42", taskPath, page(rows)), null)
  }
  await assert.rejects(lookup("review approval 42", taskPath, page([{ ...approval, companyId: 8 }])), /out-of-scope/)
})

const jobPath = "/api/query/import-jobs?companyId=7&jobId=42"

test("import jobs use an exact read and the company-bound job page", async () => {
  const page = (id: string) => Response.json({ data: [{ id, status: "success" }] })
  assert.deepEqual(await lookup("import job 42", jobPath, page("42")), {
    href: "/settings/import-jobs/42?companyId=7", detail: "#42",
  })
  await assert.rejects(lookup("import job 42", jobPath, page("41")), /could not be verified/)
})

const proposalPath = "/api/authoritative-search/proposals?companyId=7&label=P-17"

test("proposal labels preserve exact large IDs and ambiguous labels lead to the list", async () => {
  const found = new Response('{"status":"match","id":9007199254740993}')
  assert.deepEqual(await lookup("review proposal P-17", proposalPath, found), {
    href: "/proposals/9007199254740993", detail: "P-17 · #9007199254740993",
  })
  assert.deepEqual(await lookup("review proposal P-17", proposalPath, Response.json({ status: "ambiguous" })), {
    href: "/proposals?tab=proposals", ambiguous: true,
  })
  const path = "/api/authoritative-search/proposals?companyId=7&recordId=42"
  await assert.rejects(lookup("review proposal #42", path, Response.json({ status: "match", id: 43 })), /Unverified/)
})

test("access denial or absence yields no destination, failures remain distinguishable", async () => {
  for (const [query, path] of [["review approval 42", taskPath], ["import job 42", jobPath], ["review proposal P-17", proposalPath]]) {
    for (const status of [403, 404]) {
      assert.equal(await lookup(query, path, new Response(null, { status })), null)
    }
    await assert.rejects(lookup(query, path, new Response(null, { status: 500 })))
  }
})
