import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import * as paramsJson from "@lumiere/erp-shared/stdb-params-json"
import * as scalar from "@lumiere/erp-shared/u64"

function memberMutation() {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  const invalidations: unknown[][] = []
  const session = { identity: "ab".repeat(32) as string | null }
  const dependencies: Record<string, unknown> = {
    "@lumiere/stdb/commands": { stdbBffCommandPost },
    "@lumiere/stdb/browser-http": {},
    "@tanstack/react-query": {
      useQueryClient: () => ({ invalidateQueries: async ({ queryKey }: { queryKey: readonly unknown[] }) => { invalidations.push(Array.from(queryKey)) } }),
      useMutation: (options: unknown) => options,
      useQuery: (options: unknown) => options,
    },
    "@lumiere/erp-session": { useErpSession: () => session },
    "../../http": {
      apiFetch: async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) })
        return new Response('{"ok":true}')
      },
    },
    "../../operation-dispatch": {
      dispatchNamedOperation: async (...[name, input]: Parameters<typeof stdbBffCommandPost>) => {
        const { urlPath, init } = stdbBffCommandPost(name, input)
        calls.push({ url: urlPath, body: JSON.parse(String(init.body)) })
      },
    },
    "../../subscription-query": {},
    "@lumiere/erp-shared/settings-create-params": {},
    "@lumiere/erp-shared/stdb-params-json": paramsJson,
    "@lumiere/erp-shared/u64": scalar,
    "../auth-role-assignment": {},
  }
  type Mutation = { mutationFn(input: unknown): Promise<void> }
  type AuthHooks = {
    useCurrentUserProfile(enabled?: boolean): { queryKey: readonly unknown[]; enabled: boolean }
    useUpdateUserProfile(org: bigint): Mutation & { onSuccess(): Promise<void> }
    useSetMemberAccess(org: bigint): Mutation
    useCreateRole(org: bigint): Mutation
    useCreateUserInvite(org: bigint): Mutation
    useUpdateRole(org: bigint): Mutation
    useAddOrgMember(org: bigint): Mutation
    useAddUserToOrganization(org: bigint): Mutation
  }
  // Exercise the real auth exports and shared helpers with only external dependencies mocked.
  function loadAuthModule(name: string): unknown {
    if (Object.hasOwn(dependencies, name)) return dependencies[name]
    assert.match(name, /^\.\/[a-z-]+$/, `Unexpected dependency ${name}`)
    const source = readFileSync(new URL(`./auth/${name.slice(2)}.ts`, import.meta.url), "utf8")
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const loaded = { exports: {} }
    dependencies[name] = loaded.exports
    runInNewContext(compiled, {
      module: loaded, exports: loaded.exports, Response, require: loadAuthModule,
    })
    return loaded.exports
  }
  const hooks = loadAuthModule("./index") as AuthHooks
  return { calls, session, invalidations, mutation: hooks.useSetMemberAccess(1n), hooks }
}

test("saving French refreshes the account profile without restarting authority queries", async () => {
  const { calls, invalidations, hooks } = memberMutation()
  const profile = hooks.useUpdateUserProfile(1n)
  await profile.mutationFn({ language: "fr" })
  await profile.onSuccess()
  assert.deepEqual(calls, [{ url: "/api/auth/profile", body: { language: "fr" } }])
  assert.deepEqual(invalidations, [["current-user-profile"]])
})

test("account profile cache separates signed-in identities and preserves the read gate", () => {
  const { session, hooks } = memberMutation()
  const first = hooks.useCurrentUserProfile()
  session.identity = "cd".repeat(32)
  const second = hooks.useCurrentUserProfile()
  assert.notDeepEqual(first.queryKey, second.queryKey)
  assert.equal(first.queryKey[0], "current-user-profile")
  assert.equal(second.queryKey[0], "current-user-profile")
  assert.equal(first.enabled, true)
  assert.equal(second.enabled, true)
  session.identity = null
  const signedOut = hooks.useCurrentUserProfile(false)
  assert.equal(signedOut.enabled, false)
  assert.notDeepEqual(signedOut.queryKey, first.queryKey)
  assert.notDeepEqual(signedOut.queryKey, second.queryKey)
})

test("member access saves encode optional job titles and preserve the optimistic access snapshot", async () => {
  const { calls, mutation } = memberMutation()
  const user = { id: "ab".repeat(32), primaryRoleId: "7", accessRevision: "41", roles: ["7", "8"], status: "active" }
  for (const jobTitle of [undefined, "", "Manager"]) {
    await mutation.mutationFn({ user, primaryRoleId: "7", roleIds: ["7", "9"], isActive: false, jobTitle })
  }
  assert.equal(calls.length, 3)
  for (const [index, call] of calls.entries()) {
    assert.equal(call.url, "/api/operations/erp.set_member_access")
    assert.deepEqual(call.body.userIdentity, { __identity__: `0x${user.id}` })
    assert.deepEqual(call.body.params, {
      primary_role_id: 7, additional_role_ids: [9], expected_primary_role_id: 7,
      expected_role_ids: [7, 8], expected_access_revision: 41, expected_is_active: true, is_active: false,
      job_title: [{ none: [] }, { some: "" }, { some: "Manager" }][index],
    })
  }
})


test("member access cannot save a row without its server revision", async () => {
  const { calls, mutation } = memberMutation()
  await assert.rejects(mutation.mutationFn({ user: {}, primaryRoleId: "7", roleIds: ["7"], isActive: true }), /Reload users/)
  assert.equal(calls.length, 0)
})

test("role creation and permission edits send the distinct required and optional list contracts", async () => {
  const { calls, hooks } = memberMutation()
  await hooks.useCreateRole(1n).mutationFn({ name: "Operators", permissions: ["contact:read"] })
  await hooks.useUpdateRole(1n).mutationFn({ roleId: "7", params: { permissions: ["contact:write"] } })
  await hooks.useUpdateRole(1n).mutationFn({ roleId: "7", params: { permissions: [] } })
  assert.deepEqual(calls.map(c => c.url), ["/api/operations/erp.create_role", "/api/operations/erp.update_role", "/api/operations/erp.update_role"])
  assert.deepEqual(calls.map(c => (c.body.params as Record<string, unknown>).permissions), [
    ["contact:read"], { some: ["contact:write"] }, { some: [] },
  ])
})


test("Settings role and default membership forms encode metadata and identity without a setup lease", async () => {
  const { calls, hooks } = memberMutation()
  const permissions = ["dashboard:settings:read"]
  const metadata = JSON.stringify({ color: "blue", uiPermissions: permissions })
  const identity = "ab".repeat(32)
  await hooks.useCreateRole(1n).mutationFn({ name: "Viewer", permissions, metadata })
  await hooks.useAddUserToOrganization(1n).mutationFn({
    userIdentity: identity, roleId: "7", companyId: "12", isDefault: true,
  })
  assert.deepEqual(calls, [
    {
      url: "/api/operations/erp.create_role",
      body: { params: {
        name: "Viewer", permissions, metadata: { some: metadata }, is_active: true,
        description: { none: [] }, parent_id: { none: [] },
      } },
    },
    {
      url: "/api/operations/erp.add_user_to_organization",
      body: {
        userIdentity: { __identity__: `0x${identity}` },
        params: {
          role_id: 7, company_id: { some: 12 }, is_active: true, is_default: true,
          metadata: { none: [] }, job_title: { none: [] }, department_id: { none: [] }, employee_id: { none: [] },
        },
      },
    },
  ])
})

test("Settings invitations require one initial role and send the scoped request without client credentials", async () => {
  const { calls, hooks } = memberMutation()
  const invitation = hooks.useCreateUserInvite(9n)
  const email = "operator@example.test"
  await assert.rejects(invitation.mutationFn({ email }), /roleId is required/)
  await assert.rejects(invitation.mutationFn({ email, roleId: "0" }), /positive number/)
  assert.equal(calls.length, 0)
  await invitation.mutationFn({ email: ` ${email} `, roleId: "7", organizationId: "999" })
  assert.deepEqual(calls, [{ url: "/api/auth/invite", body: { email, roleId: 7, organizationId: 9 } }])
})

test("both member entry paths encode one-hour company-scoped setup leases", async () => {
  const { calls, hooks } = memberMutation()
  const input = { userIdentity: "ab".repeat(32), roleId: "7", roleName: "Setup", companyId: "1", temporarySetupAccess: true }
  await hooks.useAddOrgMember(1n).mutationFn(input)
  await hooks.useAddUserToOrganization(1n).mutationFn(input)
  for (const call of calls) {
    const params = call.body.params as Record<string, unknown>
    assert.deepEqual(call.body.userIdentity, { __identity__: `0x${input.userIdentity}` })
    assert.deepEqual(params.company_id, { some: 1 })
    assert.deepEqual(params.metadata, { some: "lumiere-platform-bootstrap-request-v1" })
    assert.deepEqual(params.job_title, { none: [] })
    assert.deepEqual(params.department_id, { none: [] })
    assert.deepEqual(params.employee_id, { none: [] })
    assert.equal(params.is_superuser, undefined)
  }
})

test("setup membership rejects missing scope or conflicting metadata before dispatch", async () => {
  const { calls, hooks } = memberMutation()
  const hook = hooks.useAddUserToOrganization(1n)
  const input = { userIdentity: "ab".repeat(32), roleId: "7", temporarySetupAccess: true }
  await assert.rejects(hook.mutationFn(input), /Select a company/)
  await assert.rejects(hook.mutationFn({ ...input, companyId: "1", metadata: "keep" }), /cannot replace/)
  assert.equal(calls.length, 0)
})
