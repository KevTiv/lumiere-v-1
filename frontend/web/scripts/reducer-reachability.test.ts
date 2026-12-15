import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { reducerReachability } from './reducer-reachability'

const page = 'frontend/web/app/orders/page.tsx'
const client = 'frontend/web/app/orders/client.tsx'
const hooks = 'frontend/packages/query-hooks/src/hooks/orders.ts'

function scan(fixture: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'reducer-trace-'))
  try {
    const files = Object.entries(fixture).map(([name, text]) => {
      const file = path.join(root, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, text)
      return file
    })
    return reducerReachability(root, files)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('resolves imported command callbacks, helper arguments and conditional names through mounted components', () => {
  const result = scan({
    [page]: 'import { Orders } from "./client"; export default function Page() { return <Orders /> }',
    [client]:
      'import { useOrders as submit } from "@lumiere/query-hooks/hooks/orders"; export function Orders() { return submit() }',
    [hooks]: `
      import { save } from "../operations/commands"
      export function useOrders() { return useMutation({ mutationFn: save }) }
    `,
    'frontend/packages/query-hooks/src/operations/commands.ts': `
      async function send(operation: string) { return stdbBffCommandPost(operation, {}) }
      export const save = (backorder: boolean) => send(backorder ? "save_partial" : "save_all")
      export const unused = () => send("must_not_count")
    `,
  })
  for (const reducer of ['save_partial', 'save_all']) {
    assert.deepEqual(result.hooks.get(reducer), new Set([hooks + '#useOrders']))
    assert.deepEqual(result.uiCallers.get(reducer), new Set([client]))
  }
  assert.equal(result.uiCallers.has('must_not_count'), false)
  assert.equal(result.mountedBy(hooks, 'useOrders', client), true)
})

test('traces an imported command alias through the mounted filtered menu and its nested action lists', () => {
  const catalog = 'frontend/web/lib/catalog.ts'
  const nested = 'frontend/web/lib/nested.ts'
  const result = scan({
    [page]: `import { choices } from "@/lib/catalog"
      export default function Page() { return choices().map(item => <button onClick={item.build} />) }`,
    [catalog]: `
      import { stdbBffCommandPost as command } from "@lumiere/stdb/commands"
      import { extra } from "./nested"
      const actions = [
        { build: () => command("resolve_inventory_exception", {}) },
        { build: () => command("activate_consignment_agreement", {}) },
        ...extra,
      ]
      const hidden = [{ build: () => command("unmounted", {}) }]
      export function choices() {
        const command = () => null
        command("shadowed", {})
        return actions.filter(item => item.visible)
      }`,
    [nested]: `
      import { stdbBffCommandPost as send } from "@lumiere/stdb/commands"
      import { stdbBffCommandPost as other } from "./unrelated"
      export const extra = [
        { build: () => send("receive_consignment_stock", {}) },
        { build: () => send("reopen_timesheets", {}) },
        { build: () => other("unrelated", {}) },
      ]`,
  })
  assert.deepEqual(result.uiCallers, new Map([
    ['resolve_inventory_exception', new Set([catalog])],
    ['activate_consignment_agreement', new Set([catalog])],
    ['receive_consignment_stock', new Set([nested])],
    ['reopen_timesheets', new Set([nested])],
  ]))
})

test('ignores generated literals, imports, type references, tests, and unmounted hook calls', () => {
  const result = scan({
    [page]: `
      import { useDelete, useSave, useAudit } from "@lumiere/query-hooks/hooks/orders"
      import { Unused } from "./client"
      type DeleteResult = ReturnType<typeof useDelete>
      export default function Orders() {
        const name = "delete_order"
        // useAudit()
        return useSave()
      }
    `,
    [hooks]: `
      export function useSave() { return apiFetch("/api/operations/erp.save_order", {}) }
      export function useDelete() { return dispatchNamedOperation("delete_order", {}) }
      export function useAudit() { return stdbBffCommandPost("audit_order", {}) }
    `,
    [client]:
      'import { useDelete } from "@lumiere/query-hooks/hooks/orders"; export function Unused() { return useDelete() }',
    'frontend/web/lib/reducer-names.ts': 'export const ALL = ["audit_order", "delete_order"]',
    'frontend/web/app/test-only.test.tsx': 'export function Mock() { return useStdbReducer("test_only") }',
  })
  assert.deepEqual([...result.uiCallers.keys()], ['save_order'])
  assert.deepEqual(result.hooks.get('delete_order'), new Set([hooks + '#useDelete']))
  assert.equal(result.hooks.has('test_only'), false)
  assert.equal(result.mountedBy(hooks, 'useDelete', client), false)
})

test('does not attribute a private dispatch to the preceding exported hook or a namesake from another module', () => {
  const result = scan({
    [page]:
      'import { useOrders } from "@lumiere/query-hooks/hooks/orders"; export default function Page() { return useOrders() }',
    [hooks]: `
      export function useOrders() { return [] }
      async function write() { return dispatchNamedOperation("private_write", {}) }
    `,
    'frontend/packages/query-hooks/src/hooks/unused.ts':
      'export function useOrders() { return dispatchNamedOperation("unrelated_write", {}) }',
  })
  assert.equal(result.uiCallers.size, 0)
  assert.equal(result.hooks.has('private_write'), false)
})

test('resolves a typed SDK method without inferring other operations from the same factory', () => {
  const result = scan({
    [page]:
      'import { useOrders } from "@lumiere/query-hooks/hooks/orders"; export default function Page() { return useOrders() }',
    [hooks]: `
      import { createStdbSdk } from "@lumiere/stdb/sdk"
      export function useOrders() {
        const sdk = createStdbSdk()
        return sdk.forCompany(1).orders.create()
      }
    `,
    'frontend/packages/stdb/src/sdk.ts': `
      export function createStdbSdk() {
        return { forCompany() { return { orders: {
          create: () => execute("create_order", {}),
          delete: () => execute("delete_order", {}),
        } } } }
      }
    `,
  })
  assert.deepEqual([...result.uiCallers.keys()], ['create_order'])
  assert.deepEqual(result.hooks.get('create_order'), new Set([hooks + '#useOrders']))
})

test('Next lazy imports follow just the selected component and its mounted transport', () => {
  const result = scan({
    [page]: `
      const Panel = dynamic(() => import("./client").then(module => module.Orders))
      export default function Page() { return <Panel /> }
    `,
    [client]: `
      import { save } from "@lumiere/query-hooks/hooks/orders"
      const transport = { create: save }
      export function Orders() { return run(transport) }
      export function Hidden() { return useStdbReducer("unmounted") }
    `,
    [hooks]: 'export async function save() { return dispatchNamedOperation("save_order", {}) }',
  })
  assert.equal(result.mountedBy(hooks, 'save', client), true)
  assert.deepEqual([...result.uiCallers.keys()], ['save_order'])
})

test('tracks the scoped Sales write through a mounted helper and excludes receipt reads', () => {
  const operation = 'execute_reviewed_sale_step'
  const route = '`/api/accounting/reviewed-sales/${company}/${order}`'
  const receipt = '`/api/accounting/reviewed-sales/${company}/${order}/returns/${sequence}`'
  const run = (call: string) => scan({
    [page]: 'import { save } from "./client"; export default function Page() { return save() }',
    [client]: 'export function save() { return ' + call + ' }',
  }).uiCallers.get(operation)
  assert.deepEqual(run(`apiFetch(${route}, { method: "POST" })`), new Set([client]))
  assert.equal(run(`apiFetch(${route})`), undefined)
  assert.equal(run(`apiFetch(${receipt}, { method: "POST" })`), undefined)
})
