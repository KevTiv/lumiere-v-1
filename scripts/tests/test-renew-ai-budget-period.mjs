import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  checkBudgetPeriod,
  createRenewalClient,
  currentUtcPeriod,
  parseArgs,
  planBudgetRenewal,
  renewBudgetPeriod,
  validateOptions,
} from '../renew-ai-budget-period.mjs'

const execFileAsync = promisify(execFile)

const FIXED_NOW = new Date('2026-12-03T12:00:00Z')

function fixture(overrides = {}) {
  const state = {
    org: 4097,
    agentId: 2,
    agent: {
      id: 2,
      organization_id: 4097,
      company_id: { some: 4097 },
      name: 'mistral-mugisha-usd5',
      provider: 'mistral',
      model: 'mistral-small-2603',
      is_active: true,
      allowed_models: ['mistral-small-2603', 'mistral-medium-3-5', 'mistral-embed'],
    },
    budgets: [
      {
        id: 10,
        organization_id: 4097,
        agent_id: 2,
        billing_period: '2026-10',
        currency: 'USD',
        limit_units: 1_000_000,
        settled_units: 120_000,
        outstanding_units: 0,
      },
      {
        id: 11,
        organization_id: 4097,
        agent_id: 2,
        billing_period: '2026-11',
        currency: 'USD',
        limit_units: 5_000_000,
        settled_units: 420_000,
        outstanding_units: 0,
      },
    ],
    owners: [],
    prepaidPrivate: true,
    prepaidAccounts: [],
    snapshots: [
      {
        id: 1,
        organization_id: 4097,
        agent_id: 2,
        provider: 'mistral',
        model: 'mistral-small-2603',
        currency: 'USD',
        input_units_per_1_k: 90,
        output_units_per_1_k: 180,
        version: 1,
      },
      {
        id: 2,
        organization_id: 4097,
        agent_id: 2,
        provider: 'mistral',
        model: 'mistral-small-2603',
        currency: 'USD',
        input_units_per_1_k: 100,
        output_units_per_1_k: 300,
        version: 2,
      },
      {
        id: 3,
        organization_id: 4097,
        agent_id: 2,
        provider: 'mistral',
        model: 'mistral-medium-3-5',
        currency: 'USD',
        input_units_per_1_k: 400,
        output_units_per_1_k: 2000,
        version: 3,
      },
    ],
    managedAllowanceCreatesBudget: false,
    managedAllowanceError: null,
    ...overrides,
  }

  const reads = []
  const writes = []

  const client = {
    async verifyTarget(org) {
      assert.equal(org, state.org)
    },
    async sql(statement, role) {
      reads.push({ statement, role })
      if (statement.includes('FROM ai_agent ')) {
        assert.equal(role, undefined)
        return state.agent ? [structuredClone(state.agent)] : []
      }
      if (statement.includes('FROM ai_owner_configuration_read ')) {
        assert.equal(role, 'spend')
        return structuredClone(state.owners)
      }
      if (statement.includes('FROM ai_prepaid_account ')) {
        if (state.prepaidPrivate) {
          throw new Error('provisioning request failed: HTTP 400')
        }
        return structuredClone(state.prepaidAccounts)
      }
      if (statement.includes('FROM ai_spend_budget_read ')) {
        assert.equal(role, 'spend')
        const periodMatch = statement.match(/billing_period = '([^']+)'/)
        if (periodMatch) {
          return structuredClone(state.budgets.filter(row => row.billing_period === periodMatch[1]))
        }
        return structuredClone(state.budgets)
      }
      if (statement.includes('FROM ai_spend_price_snapshot_read ')) {
        assert.equal(role, 'spend')
        return structuredClone(state.snapshots)
      }
      throw new Error(`unexpected SQL query: ${statement}`)
    },
    async call(name, args) {
      writes.push({ name, args: structuredClone(args) })
      if (name === 'ensure_ai_managed_allowance') {
        if (state.managedAllowanceError) throw state.managedAllowanceError
        if (state.managedAllowanceCreatesBudget) {
          const [org, agentId] = args
          const prior = state.budgets.at(-1)
          const owner = state.owners[0]
          state.budgets.push({
            id: state.budgets.length + 100,
            organization_id: org,
            agent_id: agentId,
            billing_period: '2026-12',
            currency: owner?.currency ?? prior.currency,
            limit_units: owner?.monthly_limit_units ?? prior.limit_units,
            settled_units: 0,
            outstanding_units: 0,
          })
        }
        return
      }
      if (name === 'configure_ai_spend') {
        const [org, agentId, params] = args
        const nextVersion = Math.max(0, ...state.snapshots.map(row => row.version)) + 1
        state.snapshots.push({
          id: state.snapshots.length + 100,
          organization_id: org,
          agent_id: agentId,
          provider: params.provider,
          model: params.model,
          currency: params.currency,
          input_units_per_1_k: params.input_units_per_1_k,
          output_units_per_1_k: params.output_units_per_1_k,
          version: nextVersion,
        })
        const existingIndex = state.budgets.findIndex(row => row.billing_period === params.billing_period)
        if (existingIndex >= 0) {
          state.budgets[existingIndex] = { ...state.budgets[existingIndex], limit_units: params.limit_units }
        } else {
          state.budgets.push({
            id: state.budgets.length + 100,
            organization_id: org,
            agent_id: agentId,
            billing_period: params.billing_period,
            currency: params.currency,
            limit_units: params.limit_units,
            settled_units: 0,
            outstanding_units: 0,
          })
        }
        return
      }
      throw new Error(`unexpected reducer: ${name}`)
    },
  }

  return { state, reads, writes, client }
}

test('plan validates org, agent, and strict YYYY-MM period with zero network calls', () => {
  assert.equal(currentUtcPeriod(FIXED_NOW), '2026-12')

  const parsedDefault = parseArgs(['--plan', '--org', '4097', '--agent', '2'], FIXED_NOW)
  assert.deepEqual(parsedDefault, { mode: '--plan', organizationId: 4097, agentId: 2, period: '2026-12' })

  const parsedExplicit = parseArgs(['--check', '--org', '4097', '--agent', '2', '--period', '2027-01'], FIXED_NOW)
  assert.deepEqual(parsedExplicit, { mode: '--check', organizationId: 4097, agentId: 2, period: '2027-01' })

  const plan = planBudgetRenewal(parsedDefault)
  assert.equal(plan.mode, 'plan')
  assert.equal(plan.organizationId, 4097)
  assert.equal(plan.agentId, 2)
  assert.equal(plan.billingPeriod, '2026-12')
  assert.equal(plan.billableCalls, 0)
  assert.deepEqual(plan.writes, [])
  assert.ok(plan.plannedChecks.some(line => line.includes('ai_spend_budget_read')))
  assert.ok(plan.plannedChecks.some(line => line.includes('ai_spend_price_snapshot_read')))
  assert.ok(plan.plannedChecks.some(line => line.includes('ai_owner_configuration_read')))

  for (const badArgv of [
    ['--org', '4097', '--agent', '2'],
    ['--plan', '--check', '--org', '4097', '--agent', '2'],
    ['--plan', '--org', '0', '--agent', '2'],
    ['--plan', '--org', '-5', '--agent', '2'],
    ['--plan', '--org', '4097', '--agent', '0'],
    ['--plan', '--org', '4097', '--agent', '2.5'],
    ['--plan', '--org', '4097; DROP TABLE ai_agent', '--agent', '2'],
    ['--plan', '--org', '4097', '--agent', '2', '--period', '2026-00'],
    ['--plan', '--org', '4097', '--agent', '2', '--period', '2026-13'],
    ['--plan', '--org', '4097', '--agent', '2', '--period', '2026-12-01'],
    ['--plan', '--org', '4097', '--agent', '2', '--period', '26-12'],
    ['--plan', '--org', '4097', '--agent', '2', '--unknown', 'x'],
    ['--plan', '--org', '4097', '--agent', '2', '--org', '4097'],
  ]) {
    assert.throws(() => parseArgs(badArgv, FIXED_NOW), undefined, JSON.stringify(badArgv))
  }

  assert.throws(() => validateOptions({ organizationId: 0, agentId: 2, period: '2026-12' }), /organizationId/)
  assert.throws(() => validateOptions({ organizationId: 4097, agentId: -1, period: '2026-12' }), /agentId/)
  assert.throws(() => validateOptions({ organizationId: 4097, agentId: 2, period: '2026-99' }), /period/)
})

test('CLI --plan works offline without credentials and prints zero billable calls', () => {
  const script = fileURLToPath(new URL('../renew-ai-budget-period.mjs', import.meta.url))
  const output = execFileSync(process.execPath, [script, '--plan', '--org', '4097', '--agent', '2', '--period', '2026-12'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  })
  const parsed = JSON.parse(output)
  assert.equal(parsed.mode, 'plan')
  assert.equal(parsed.organizationId, 4097)
  assert.equal(parsed.agentId, 2)
  assert.equal(parsed.billingPeriod, '2026-12')
  assert.equal(parsed.billableCalls, 0)
  assert.deepEqual(parsed.writes, [])
})

test('check reports needsRenewal=true with inherited latest prior budget and latest primary snapshot when missing', async () => {
  const { client, writes } = fixture()
  const result = await checkBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client)
  assert.equal(result.exists, false)
  assert.equal(result.needsRenewal, true)
  assert.equal(result.ready, false)
  assert.equal(result.billableCalls, 0)
  assert.deepEqual(result.inherited, {
    billingPeriod: '2026-12',
    fromPeriod: '2026-11',
    currency: 'USD',
    limitUnits: 5_000_000,
  })
  assert.equal(result.prepaidCheck.status, 'table_private_not_sql_readable')
  assert.equal(result.selectedPriceSnapshot.model, 'mistral-small-2603')
  assert.equal(result.selectedPriceSnapshot.version, 2)
  assert.equal(result.selectedPriceSnapshot.inputUnitsPer1k, 100)
  assert.equal(result.selectedPriceSnapshot.outputUnitsPer1k, 300)
  assert.equal(result.latestPriceSnapshots.length, 2)
  assert.deepEqual(writes, [])
})

test('check reports needsRenewal=false when target period already exists', async () => {
  const { client, state, writes } = fixture()
  state.budgets.push({
    id: 12,
    organization_id: 4097,
    agent_id: 2,
    billing_period: '2026-12',
    currency: 'USD',
    limit_units: 5_000_000,
    settled_units: 50_000,
    outstanding_units: 10_000,
  })
  const result = await checkBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client)
  assert.equal(result.exists, true)
  assert.equal(result.needsRenewal, false)
  assert.equal(result.ready, true)
  assert.equal(result.targetBudget.id, 12)
  assert.equal(result.targetBudget.limitUnits, 5_000_000)
  assert.equal(result.targetBudget.settledUnits, 50_000)
  assert.equal(result.inherited, null)
  assert.deepEqual(writes, [])
})

test('check rejects inactive agent, wrong org, missing prior budget, missing price snapshot, and prepaid pools', async () => {
  const cases = [
    ['missing agent', { agent: null }, /AI agent must resolve exactly once/],
    ['inactive agent', { agent: { ...fixture().state.agent, is_active: false } }, /active AI agent is required/],
    ['agent wrong org', { agent: { ...fixture().state.agent, organization_id: 9999 } }, /belongs to another organization/],
    ['missing prior budget', { budgets: [] }, /no prior spend budget found/],
    [
      'only future budget exists',
      {
        budgets: [{
          id: 99,
          organization_id: 4097,
          agent_id: 2,
          billing_period: '2027-01',
          currency: 'USD',
          limit_units: 5_000_000,
          settled_units: 0,
          outstanding_units: 0,
        }],
      },
      /no prior spend budget found/,
    ],
    ['missing price snapshot', { snapshots: [] }, /no existing price snapshot found/],
    [
      'price snapshot currency mismatch',
      { snapshots: fixture().state.snapshots.map(row => ({ ...row, currency: 'EUR' })) },
      /no existing price snapshot found/,
    ],
    [
      'enabled prepaid account readable',
      {
        prepaidPrivate: false,
        prepaidAccounts: [{ id: 1, organization_id: 4097, agent_id: 2, currency: 'USD', is_enabled: true }],
      },
      /prepaid account is enabled/,
    ],
    [
      'owner limit exceeds sponsored ceiling (prepaid cutover suspected)',
      {
        owners: [{
          agent_id: 2,
          organization_id: 4097,
          revision: 1,
          monthly_limit_units: 10_000_000,
          sponsored_ceiling_units: 5_000_000,
          currency: 'USD',
        }],
      },
      /exceeds sponsored_ceiling_units/,
    ],
    [
      'another managed monetary pool exists',
      {
        owners: [{
          agent_id: 7,
          organization_id: 4097,
          revision: 0,
          monthly_limit_units: 5_000_000,
          sponsored_ceiling_units: 5_000_000,
          currency: 'USD',
        }],
      },
      /another managed monetary pool exists/,
    ],
    [
      'owner configuration differs from prior spend budget',
      {
        owners: [{
          agent_id: 2,
          organization_id: 4097,
          revision: 1,
          monthly_limit_units: 2_000_000,
          sponsored_ceiling_units: 5_000_000,
          currency: 'USD',
        }],
      },
      /monthly_limit_units differs from prior spend budget/,
    ],
  ]

  for (const [label, overrides, pattern] of cases) {
    const { client, writes } = fixture(overrides)
    await assert.rejects(
      renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client, true),
      pattern,
      label,
    )
    assert.deepEqual(writes, [], `${label} must perform zero writes`)
  }
})

test('apply is an idempotent no-op when target period already exists', async () => {
  const { client, state, writes } = fixture()
  state.budgets.push({
    id: 12,
    organization_id: 4097,
    agent_id: 2,
    billing_period: '2026-12',
    currency: 'USD',
    limit_units: 5_000_000,
    settled_units: 12_345,
    outstanding_units: 0,
  })
  const before = structuredClone(state)
  const result = await renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client, true)
  assert.equal(result.applied, false)
  assert.equal(result.renewed, false)
  assert.equal(result.method, 'noop_already_exists')
  assert.equal(result.priceSnapshotAppended, false)
  assert.equal(result.ready, true)
  assert.deepEqual(writes, [])
  assert.deepEqual(state, before)
})

test('apply succeeds via ensure_ai_managed_allowance without appending a price snapshot', async () => {
  const { client, state, writes } = fixture({
    managedAllowanceCreatesBudget: true,
    owners: [{
      agent_id: 2,
      organization_id: 4097,
      revision: 0,
      monthly_limit_units: 5_000_000,
      sponsored_ceiling_units: 5_000_000,
      currency: 'USD',
    }],
  })
  const snapshotsBefore = structuredClone(state.snapshots)
  const result = await renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client, true)
  assert.equal(result.applied, true)
  assert.equal(result.renewed, true)
  assert.equal(result.method, 'ensure_ai_managed_allowance')
  assert.equal(result.priceSnapshotAppended, false)
  assert.equal(result.targetBudget.billingPeriod, '2026-12')
  assert.equal(result.targetBudget.currency, 'USD')
  assert.equal(result.targetBudget.limitUnits, 5_000_000)
  assert.equal(result.targetBudget.settledUnits, 0)
  assert.equal(result.targetBudget.outstandingUnits, 0)
  assert.deepEqual(writes, [{ name: 'ensure_ai_managed_allowance', args: [4097, 2] }])
  assert.deepEqual(state.snapshots, snapshotsBefore)
})

test('apply falls back to configure_ai_spend preserving exact limit, currency, and latest price snapshot with readback', async () => {
  const { client, state, writes } = fixture({ managedAllowanceCreatesBudget: false })
  const result = await renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client, true)
  assert.equal(result.applied, true)
  assert.equal(result.renewed, true)
  assert.equal(result.method, 'configure_ai_spend')
  assert.equal(result.priceSnapshotAppended, true)
  assert.equal(result.targetBudget.billingPeriod, '2026-12')
  assert.equal(result.targetBudget.currency, 'USD')
  assert.equal(result.targetBudget.limitUnits, 5_000_000)
  assert.equal(result.targetBudget.settledUnits, 0)
  assert.equal(result.targetBudget.outstandingUnits, 0)

  assert.equal(writes.length, 2)
  assert.deepEqual(writes[0], { name: 'ensure_ai_managed_allowance', args: [4097, 2] })
  assert.deepEqual(writes[1], {
    name: 'configure_ai_spend',
    args: [4097, 2, {
      billing_period: '2026-12',
      currency: 'USD',
      limit_units: 5_000_000,
      provider: 'mistral',
      model: 'mistral-small-2603',
      input_units_per_1_k: 100,
      output_units_per_1_k: 300,
    }],
  })

  // Verify configure_ai_spend payload keys match the released contract pin.
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const version = JSON.parse(readFileSync(`${root}/release-compatibility-manifest.json`, 'utf8')).lumiere_contracts.version
  const archive = `${root}/vendor/lumiere-contracts-rust-${version}.tar.gz`
  const source = execFileSync('tar', [
    '-xOf', archive,
    'lumiere-contracts/crates/lumiere-contracts/src/bindings/configure_ai_spend_params_type.rs',
  ], { encoding: 'utf8' })
  const expectedFields = [...source.matchAll(/^    pub (\w+):/gm)].map(match => match[1]).sort()
  assert.deepEqual(Object.keys(writes[1].args[2]).sort(), expectedFields)

  // Re-running --apply must be a strict idempotent no-op.
  const stateAfterFirst = structuredClone(state)
  writes.length = 0
  const second = await renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client, true)
  assert.equal(second.applied, false)
  assert.equal(second.method, 'noop_already_exists')
  assert.deepEqual(writes, [])
  assert.deepEqual(state, stateAfterFirst)
})

test('apply falls back on ensure_ai_managed_allowance HTTP 403/400 rejection, but aborts on transport error', async () => {
  const f1 = fixture({ managedAllowanceError: new Error('provisioning request failed: HTTP 403') })
  const res = await renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, f1.client, true)
  assert.equal(res.method, 'configure_ai_spend')
  assert.match(res.managedAllowanceFallbackReason, /HTTP 403/)
  assert.equal(f1.writes.length, 2)

  const f2 = fixture({ managedAllowanceError: new Error('provisioning transport failed; check durable state before retry') })
  await assert.rejects(
    renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, f2.client, true),
    /transport failed/,
  )
  assert.deepEqual(f2.writes, [{ name: 'ensure_ai_managed_allowance', args: [4097, 2] }])
})

test('apply fails closed if readback after configure_ai_spend is missing or inconsistent', async () => {
  const { client, state } = fixture()
  const baseCall = client.call
  client.call = async (name, args) => {
    if (name === 'configure_ai_spend') {
      state.budgets.push({
        id: 200,
        organization_id: 4097,
        agent_id: 2,
        billing_period: '2026-12',
        currency: 'USD',
        limit_units: 5_000_000,
        settled_units: 1,
        outstanding_units: 0,
      })
      return
    }
    return baseCall(name, args)
  }
  await assert.rejects(
    renewBudgetPeriod({ organizationId: 4097, agentId: 2, period: '2026-12' }, client, true),
    /settled_units must be 0/,
  )
})

test('createRenewalClient works with STDB-only env vars, separates spend reader, and redacts errors', async () => {
  const requests = []
  const env = {
    STDB_HOST: 'http://127.0.0.1:3000',
    STDB_MODULE: 'lumiere-prod',
    STDB_SERVER_TOKEN: 'owner-secret-token',
    AI_SPEND_READ_STDB_TOKEN: 'reader-secret-token',
  }
  const client = createRenewalClient(env, async (url, init) => {
    requests.push({ url, ...init })
    if (url.endsWith('/sql')) {
      return Response.json([{ schema: { elements: [{ name: { some: 'id' } }] }, rows: [[4097]] }])
    }
    return new Response('owner-secret-token-leaked-in-body', { status: 403 })
  })
  assert.deepEqual(await client.sql('SELECT id FROM ai_spend_budget_read', 'spend'), [{ id: 4097 }])
  assert.equal(requests[0].headers.Authorization, 'Bearer reader-secret-token')
  assert.equal(requests[0].redirect, 'error')
  await assert.rejects(
    client.call('ensure_ai_managed_allowance', [4097, 2]),
    error => error.message === 'provisioning request failed: HTTP 403' && !error.message.includes('secret'),
  )
  assert.throws(
    () => createRenewalClient({ ...env, AI_SPEND_READ_STDB_TOKEN: env.STDB_SERVER_TOKEN }),
    /dedicated/,
  )
})

test('CLI --check exits 1 when missing, --apply renews and exits 0, and subsequent --check exits 0 without leaking secrets', async () => {
  const readerIdentity = 'ab'.repeat(32)
  const ownerToken = 'super-secret-owner-token-999'
  const readerToken = 'super-secret-reader-token-888'
  const f = fixture()

  const toSqlJson = rows => {
    const keys = rows.length ? Object.keys(rows[0]) : ['id']
    return JSON.stringify([{
      schema: { elements: keys.map(name => ({ name: { some: name } })) },
      rows: rows.map(row => keys.map(key => row[key])),
    }])
  }

  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    const auth = req.headers.authorization

    if (req.url === '/v1/database/lumiere-prod/sql') {
      if (body.includes('FROM organization ')) {
        assert.equal(auth, `Bearer ${readerToken}`)
        res.writeHead(200, { 'Content-Type': 'application/json', 'spacetime-identity': readerIdentity })
        res.end(toSqlJson([{ id: 4097 }]))
        return
      }
      if (body.includes('FROM cold_tier_service_identity ')) {
        assert.equal(auth, `Bearer ${ownerToken}`)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(toSqlJson([{ identity: [`0x${readerIdentity}`] }]))
        return
      }
      if (body.includes('FROM ai_prepaid_account ')) {
        res.writeHead(400, { 'Content-Type': 'text/plain' })
        res.end('table ai_prepaid_account is private')
        return
      }
      const role = auth === `Bearer ${readerToken}` ? 'spend' : undefined
      const rows = await f.client.sql(body, role)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(toSqlJson(rows))
      return
    }

    if (req.url?.startsWith('/v1/database/lumiere-prod/call/')) {
      assert.equal(auth, `Bearer ${ownerToken}`)
      const reducer = req.url.split('/').pop()
      await f.client.call(reducer, JSON.parse(body))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
      return
    }

    res.writeHead(404)
    res.end()
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const script = fileURLToPath(new URL('../renew-ai-budget-period.mjs', import.meta.url))
  const env = {
    PATH: process.env.PATH,
    STDB_HOST: `http://127.0.0.1:${port}`,
    STDB_MODULE: 'lumiere-prod',
    STDB_SERVER_TOKEN: ownerToken,
    AI_SPEND_READ_STDB_TOKEN: readerToken,
  }

  try {
    // 1. --check exits 1 with needsRenewal=true
    let checkMissingError
    try {
      await execFileAsync(process.execPath, [script, '--check', '--org', '4097', '--agent', '2', '--period', '2026-12'], { env })
    } catch (error) {
      checkMissingError = error
    }
    assert.ok(checkMissingError, '--check must exit non-zero when target period is missing')
    assert.equal(checkMissingError.code, 1)
    assert.ok(!checkMissingError.stdout.includes(ownerToken) && !checkMissingError.stdout.includes(readerToken))
    const checkMissingJson = JSON.parse(checkMissingError.stdout)
    assert.equal(checkMissingJson.needsRenewal, true)
    assert.equal(checkMissingJson.inherited.limitUnits, 5_000_000)

    // 2. --apply creates the period and exits 0
    const applyRes = await execFileAsync(process.execPath, [script, '--apply', '--org', '4097', '--agent', '2', '--period', '2026-12'], { env })
    assert.ok(!applyRes.stdout.includes(ownerToken) && !applyRes.stdout.includes(readerToken))
    const applyJson = JSON.parse(applyRes.stdout)
    assert.equal(applyJson.applied, true)
    assert.equal(applyJson.method, 'configure_ai_spend')
    assert.equal(applyJson.targetBudget.limitUnits, 5_000_000)
    assert.equal(applyJson.targetBudget.settledUnits, 0)

    // 3. Subsequent --check exits 0 with needsRenewal=false
    const checkPresentRes = await execFileAsync(process.execPath, [script, '--check', '--org', '4097', '--agent', '2', '--period', '2026-12'], { env })
    const checkPresentJson = JSON.parse(checkPresentRes.stdout)
    assert.equal(checkPresentJson.exists, true)
    assert.equal(checkPresentJson.needsRenewal, false)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
