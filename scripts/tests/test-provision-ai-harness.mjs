import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { httpClient, policyFor, profilesFor, provision, smokePilot, unwrap, validateManifest, verifyMistralCatalog } from '../provision-ai-harness.mjs'

const manifest = () => ({
  version: 1, organizationId: 9, companyId: 3, agentName: 'mistral-pilot',
  policyKey: 'mistral-pilot', policyVersion: 1, currency: 'USD', monthlyLimitUnits: 1_000_000,
  priceReviewedAt: '2026-10-23',
  // Synthetic rates, deliberately unrelated to any provider price list.
  primary: { model: 'fixture-primary', maxTokens: 1024, contextWindow: 32000, timeoutMs: 1000,
    maxConcurrency: 1, inputUnitsPer1k: 100, outputUnitsPer1k: 200 },
  review: { model: 'fixture-review', maxTokens: 1024, contextWindow: 32000, timeoutMs: 1000,
    maxConcurrency: 1, inputUnitsPer1k: 300, outputUnitsPer1k: 400 },
})

function fixture() {
  const tables = { profiles: [], policies: [], agents: [], configs: [], prices: [], budgets: [], calibration: [], surfaces: [], surfaceConfigs: [] }
  const writes = []
  const client = {
    async verifyTarget(org) { assert.equal(org, 9) },
    async runtime(body, models) {
      assert.equal(body.agentId, 12)
      assert.deepEqual(models, ['fixture-primary', 'fixture-review'])
    },
    async sql(sql, role) {
      if (sql.includes('FROM company ')) return [{ id: 3, organization_id: 9 }]
      if (sql.includes('FROM ai_skill ') && !sql.includes("skill_key = 'report_analysis'")) return tables.surfaces
      if (sql.includes('FROM ai_skill ')) return [{ id: 8, skill_key: 'report_analysis', organization_id: 0, is_active: true }]
      if (sql.includes('FROM ai_model_profile ')) return tables.profiles.filter(row => sql.includes(`'${row.profile_key}'`))
      if (sql.includes('FROM ai_intelligence_policy ')) return tables.policies
      if (sql.includes('FROM ai_agent ')) return tables.agents
      if (sql.includes('FROM ai_skill_config ')) return sql.includes('AND skill_id =') ? tables.configs : [...tables.configs, ...tables.surfaceConfigs]
      if (sql.includes('FROM ai_spend_price_snapshot_read ')) {
        assert.equal(role, 'spend')
        return tables.prices.filter(row => sql.includes(`'${row.model}'`))
      }
      if (sql.includes('FROM ai_spend_budget_read ')) { assert.equal(role, 'spend'); return tables.budgets }
      if (sql.includes('FROM ai_calibration_profile ')) return tables.calibration
      throw new Error(`unexpected query: ${sql}`)
    },
    async call(name, args) {
      writes.push(name)
      if (name === 'create_ai_agent') tables.agents.push({ ...args[2], company_id: args[1], id: 12 })
      else if (name === 'register_ai_model_profile') {
        if (!tables.profiles.some(row => row.profile_key === args[1].profile_key)) tables.profiles.push({ ...args[1], is_active: true })
      } else if (name === 'register_ai_intelligence_policy') {
        if (!tables.policies.length) tables.policies.push({ ...args[1], is_active: true })
      } else if (name === 'configure_ai_spend') {
        const params = args[2]
        tables.prices.push({ ...params, version: tables.prices.length + 1 })
        if (!tables.budgets.length) tables.budgets.push({ ...params, settled_units: 77, outstanding_units: 23 })
      } else if (name === 'provision_ai_company_defaults') {
        assert.deepEqual(args, [9, 3, 12, 'mistral-pilot@1'])
        assert.equal(tables.calibration.length, 1, 'bootstrap must register built-ins first')
        assert.equal(tables.budgets.length, 1, 'share the funded agent')
        assert.equal(tables.prices.length, 2, 'pricing must be provisioned first')
        tables.surfaceConfigs = tables.surfaces.map(row => ({ skill_id: row.id, company_id: { some: 3 }, is_enabled: true, config_json: JSON.stringify({ defaultAgentId: 12 }) }))
        tables.agents[0].allowed_actions = ['skill_run', 'chat', 'form_suggest', 'action_draft']
      } else if (name === 'upsert_ai_skill_config') tables.configs.splice(0, 1, { ...args[1] })
      else throw new Error(`unexpected reducer ${name}`)
    },
    async bootstrap(body) {
      writes.push('bootstrap')
      assert.deepEqual(body, { orgId: 9, intelligencePolicyRef: 'mistral-pilot@1' })
      tables.calibration = [{ id: 1 }]
      tables.surfaces = ['rag_generation', 'form_suggestion', 'action_draft_generation'].map((skill_key, index) => ({ id: 20 + index, organization_id: 9, skill_key, is_active: true }))
    },
  }
  return { tables, writes, client }
}

test('check reports missing prerequisites without making writes', async () => {
  const { client, writes } = fixture()
  const result = await provision(manifest(), client)
  assert.equal(result.readyForKey, false)
  assert.ok(result.missing.includes('current-period spend budget'))
  assert.ok(result.missing.includes('governed bootstrap'))
  assert.deepEqual(writes, [])
})

test('apply is idempotent, preserves counters and scoped settings, and verifies read-back', async () => {
  const { client, tables, writes } = fixture()
  tables.configs.push({ company_id: { some: 3 }, is_enabled: true, config_json: '{"max_output_rows":25}',
    tool_overrides: ['existing-reviewed-override'], custom_instructions: { some: 'preserve this' }, metadata: { none: [] } })
  const first = await provision(manifest(), client, true)
  assert.equal(first.applied, true)
  assert.equal(first.readyForKey, true)
  assert.equal(first.agentId, 12)
  assert.equal(writes.at(-1), 'provision_ai_company_defaults')
  assert.ok(tables.agents[0].allowed_actions.includes('chat'))
  const state = structuredClone(tables)
  writes.length = 0
  assert.equal((await provision(manifest(), client, true)).readyForKey, true)
  assert.deepEqual(tables, state)
  assert.ok(!writes.includes('create_ai_agent'))
  assert.ok(!writes.includes('configure_ai_spend'))
  assert.equal(tables.budgets[0].settled_units, 77)
  assert.equal(tables.budgets[0].outstanding_units, 23)
  assert.equal(JSON.parse(tables.configs[0].config_json).max_output_rows, 25)
  assert.deepEqual(tables.configs[0].tool_overrides, ['existing-reviewed-override'])
})

test('wrong company, immutable drift, disabled skill and unregistered reader fail before writes', async () => {
  for (const kind of ['company', 'profile', 'policy', 'disabled', 'reader', 'catalog-disabled', 'inherited-disabled', 'price', 'budget']) {
    const { client, tables, writes } = fixture()
    if (kind === 'company') { const base = client.sql; client.sql = async (...args) => args[0].includes('FROM company ') ? [{ id: 3, organization_id: 10 }] : base(...args) }
    if (kind === 'profile') tables.profiles.push({ ...profilesFor(manifest())[0], model: 'different', is_active: true })
    if (kind === 'policy') tables.policies.push({ ...policyFor(manifest()), default_review_profile: 'unreviewed@1', is_active: true })
    if (kind === 'disabled') tables.configs.push({ company_id: [0, 3], is_enabled: false, config_json: '{}' })
    if (kind === 'inherited-disabled') tables.configs.push({ company_id: { none: [] }, is_enabled: false, config_json: '{}' })
    if (kind === 'reader') client.verifyTarget = async () => { throw new Error('reader not registered') }
    if (kind === 'catalog-disabled') {
      const base = client.sql
      client.sql = async (...args) => args[0].includes("skill_key = 'report_analysis'") ? [
        { id: 8, skill_key: 'report_analysis', organization_id: 0, is_active: true },
        { id: 10, skill_key: 'report_analysis', organization_id: 9, is_active: false },
      ] : base(...args)
    }
    if (kind === 'price' || kind === 'budget') {
      await provision(manifest(), client, true)
      writes.length = 0
      if (kind === 'price') tables.prices[0].input_units_per_1_k = 999
      else tables.budgets[0].limit_units = 999
    }
    await assert.rejects(provision(manifest(), client, true), undefined, kind)
    assert.deepEqual(writes, [], kind)
  }
})

test('ambiguous create is not retried or followed by another mutation', async () => {
  const { client, writes } = fixture()
  client.call = async name => { writes.push(name); throw new Error('response lost') }
  await assert.rejects(provision(manifest(), client, true), /response lost/)
  assert.deepEqual(writes, ['create_ai_agent'])
})

test('manifest rejects secrets, SQL injection, unsafe amounts and non-independent review', () => {
  const bad = [
    { ...manifest(), apiKey: 'never-in-manifest' }, { ...manifest(), organizationId: 0 },
    { ...manifest(), agentName: "x' OR true" }, { ...manifest(), monthlyLimitUnits: 1.5 },
    { ...manifest(), primary: { ...manifest().primary, timeoutMs: 0 } },
    { ...manifest(), review: { ...manifest().review, model: manifest().primary.model } },
  ]
  for (const config of bad) assert.throws(() => validateManifest(config))
  assert.equal(unwrap([0, 42]), 42)
  assert.equal(unwrap([1, []]), null)
  assert.equal(unwrap({ some: 42 }), 42)
})

test('HTTP transport routes private spend reads correctly and never follows redirects or leaks bodies', async () => {
  const requests = []
  const env = { STDB_HOST: 'http://127.0.0.1:3000', STDB_MODULE: 'fixture', STDB_SERVER_TOKEN: 'owner-secret',
    AI_SPEND_READ_STDB_TOKEN: 'reader-secret', STDB_TOKEN: 'gateway-secret', AI_GATEWAY_URL: 'http://127.0.0.1:8090',
    LUMIERE_AI_GATEWAY_INTERNAL_SECRET: 'internal-secret' }
  const client = httpClient(env, async (url, init) => {
    requests.push({ url, ...init })
    if (url.endsWith('/sql')) return Response.json([{ schema: { elements: [{ name: { some: 'id' } }] }, rows: [[42]] }])
    return new Response('private-token-in-error-body', { status: 403 })
  })
  assert.deepEqual(await client.sql('SELECT id FROM ai_spend_budget_read', 'spend'), [{ id: 42 }])
  assert.equal(requests[0].headers.Authorization, 'Bearer reader-secret')
  assert.equal(requests[0].redirect, 'error')
  await assert.rejects(client.call('create_ai_agent', []), error => error.message === 'provisioning request failed: HTTP 403')
  assert.throws(() => httpClient({ ...env, AI_SPEND_READ_STDB_TOKEN: env.STDB_SERVER_TOKEN }), /dedicated/)
  assert.throws(() => httpClient({ ...env, STDB_HOST: 'http://untrusted.example' }), /HTTPS/)
})

test('catalog verification requires account-visible tool support and sufficient context without generation', async () => {
  const config = manifest()
  const catalog = { data: [config.primary, config.review].map(profile => ({
    id: profile.model, max_context_length: 32000,
    capabilities: { completion_chat: true, function_calling: true },
  })) }
  const requests = []
  const fetcher = async (url, options) => { requests.push({ url, options }); return Response.json(catalog) }
  assert.deepEqual(await verifyMistralCatalog(config, 'private-key', fetcher), { catalogVerified: true, billableCalls: 0 })
  assert.equal(requests[0].url, 'https://api.mistral.ai/v1/models')
  assert.equal(requests[0].options.body, undefined)
  assert.equal(requests[0].options.redirect, 'error')
  await assert.rejects(verifyMistralCatalog(config, '', fetcher), /missing MISTRAL_API_KEY/)
  catalog.data[1].capabilities.function_calling = false
  await assert.rejects(verifyMistralCatalog(config, 'key', fetcher), /function calling/)
  catalog.data[1].capabilities.function_calling = true
  catalog.data[1].max_context_length = 1000
  await assert.rejects(verifyMistralCatalog(config, 'key', fetcher), /context/)
})

test('BFF smoke requires durable matching settlement, never retries and redacts content', async () => {
  const { client } = fixture()
  const config = manifest()
  await provision(config, client, true)
  const sql = client.sql
  let state = 'settled'
  let stepNumbers = [1, 2]
  let duplicateAttempt = false
  client.sql = async (statement, role) => {
    if (statement.includes('FROM ai_agent_run ')) return [{ id: 42, company_id: 3, agent_id: 12, status: 'completed' }]
    if (statement.includes('FROM ai_agent_run_step ')) return stepNumbers.map(step_no => ({ step_no }))
    if (statement.includes('FROM ai_provider_attempt_read ')) return Array.from({ length: duplicateAttempt ? 2 : 1 }, () => ({ reservation_id: 8, request_key: 'exact',
      company_id: 3, agent_id: 12, provider: 'mistral', model: 'fixture-primary', status: 'succeeded', input_tokens: 11, output_tokens: 12 }))
    if (statement.includes('FROM ai_spend_reservation_read ')) return [{ id: 8, request_key: 'exact', status: state,
      company_id: 3, agent_id: 12, provider: 'mistral', model: 'fixture-primary',
      settled_input_tokens: 11, settled_output_tokens: 12 }]
    return sql(statement, role)
  }
  let calls = 0
  const fetcher = async (url, options) => {
    calls++
    assert.equal(url, 'http://127.0.0.1:3100/api/ai/skills/report-analysis')
    assert.equal(JSON.parse(options.body).agentId, 12)
    assert.equal(options.headers.Cookie, 'private-cookie')
    assert.equal(options.redirect, 'error')
    return Response.json({ run: { run_id: 42, status: 'completed', summary: 'private-prose' } })
  }
  const env = { AI_HARNESS_WEB_URL: 'http://127.0.0.1:3100', AI_HARNESS_SESSION_COOKIE: 'private-cookie' }
  assert.deepEqual(await smokePilot(config, client, env, fetcher), {
    runId: 42, organizationId: 9, companyId: 3, providerAttempts: 1, durableSteps: 2, settled: true,
  })
  assert.equal(calls, 1)
  for (const invalid of [[1, 1], [1, 3], [0, 1]]) {
    stepNumbers = invalid
    await assert.rejects(smokePilot(config, client, env, fetcher), /pilot (lacks ordered|step number)/)
  }
  stepNumbers = [1, 2]
  duplicateAttempt = true
  await assert.rejects(smokePilot(config, client, env, fetcher), /provider\/spend evidence|duplicate provider/)
  duplicateAttempt = false
  state = 'reserved'
  await assert.rejects(smokePilot(config, client, env, fetcher), /settlement mismatch/)
  const before = calls
  await assert.rejects(smokePilot(config, client, env, async () => { calls++; throw new Error('private failure') }), /inspect run history/)
  assert.equal(calls, before + 1)
})

test('provisioning payloads match the immutable released parameter contracts', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const version = JSON.parse(readFileSync(`${root}/release-compatibility-manifest.json`, 'utf8')).lumiere_contracts.version
  const archive = `${root}/vendor/lumiere-contracts-rust-${version}.tar.gz`
  const fields = filename => {
    const source = execFileSync('tar', ['-xOf', archive, `lumiere-contracts/crates/lumiere-contracts/src/bindings/${filename}_params_type.rs`], { encoding: 'utf8' })
    return [...source.matchAll(/^    pub (\w+):/gm)].map(match => match[1]).sort()
  }
  const { client } = fixture()
  const call = client.call
  client.call = async (name, args) => {
    if (name !== 'provision_ai_company_defaults') {
      assert.deepEqual(Object.keys(args.at(-1)).sort(), fields(name), name)
    } else {
      assert.deepEqual(args, [9, 3, 12, 'mistral-pilot@1'])
    }
    return call(name, args)
  }
  await provision(manifest(), client, true)
})

test('Railway environment manifest supports plan-only operation without credentials', () => {
  const script = fileURLToPath(new URL('../provision-ai-harness.mjs', import.meta.url))
  const output = execFileSync(process.execPath, [script, '--plan', '--env'], {
    encoding: 'utf8', env: { ...process.env, AI_HARNESS_MANIFEST_JSON: JSON.stringify(manifest()) },
  })
  assert.equal(JSON.parse(output).billableCalls, 0)
  assert.equal(JSON.parse(output).profiles.length, 2)
})

test('placeholder models and rolling aliases cannot be provisioned', () => {
  for (const model of ['ACCOUNT_VISIBLE_PRIMARY_MODEL', 'REPLACE_MODEL', 'PLACEHOLDER', 'mistral-latest']) {
    const config = manifest()
    config.primary.model = model
    assert.throws(() => validateManifest(config), /exact reviewed model id/)
  }
})


test('live SQL identity product is checked against the authenticated reader', async () => {
  const identity = 'ab'.repeat(32)
  const env = { STDB_HOST: 'http://127.0.0.1:3014', STDB_MODULE: 'local-test',
    AI_GATEWAY_URL: 'http://127.0.0.1:8185', STDB_SERVER_TOKEN: 'owner',
    AI_SPEND_READ_STDB_TOKEN: 'reader', LUMIERE_AI_GATEWAY_INTERNAL_SECRET: 'internal' }
  for (const binding of [[`0x${identity}`], { __identity__: `0x${identity}` }, `0x${identity}`]) {
    let matches = true
    const client = httpClient(env, async (_url, options) => {
      const service = options.body.includes('cold_tier_service_identity')
      return Response.json([{
        schema: { elements: [{ name: { some: service ? 'identity' : 'id' } }] },
        rows: [[service ? (matches ? binding : ['0x' + 'cd'.repeat(32)]) : 9]],
      }], { headers: { 'spacetime-identity': identity } })
    })
    await client.verifyTarget(9)
    matches = false
    await assert.rejects(client.verifyTarget(9), /not registered/)
  }
})


test('surface setup read-back detects an unconfirmed reducer and does not retry it', async () => {
  const { client, writes } = fixture()
  const call = client.call
  client.call = async (name, args) => {
    if (name === 'provision_ai_company_defaults') { writes.push(name); return }
    return call(name, args)
  }
  await assert.rejects(provision(manifest(), client, true), /read-back incomplete: surface:/)
  assert.equal(writes.filter(name => name === 'provision_ai_company_defaults').length, 1)
})

test('surface check honors inherited disablement and custom company agent bindings', async () => {
  const { client, tables, writes } = fixture()
  await provision(manifest(), client, true)
  tables.surfaceConfigs[0] = { skill_id: 20, company_id: { none: [] }, is_enabled: false, config_json: '{}' }
  tables.surfaceConfigs[1].config_json = '{"default_agent_id":99}'
  const before = structuredClone(tables)
  writes.length = 0
  assert.equal((await provision(manifest(), client)).readyForKey, true)
  assert.deepEqual(tables, before)
  assert.deepEqual(writes, [])
})


test('explicit policy-only surface override is preserved and reported for review', async () => {
  const { client, tables, writes } = fixture()
  await provision(manifest(), client, true)
  tables.surfaceConfigs[0].config_json = '{"intelligencePolicyRef":"custom@2"}'
  writes.length = 0
  const result = await provision(manifest(), client)
  assert.equal(result.readyForKey, false)
  assert.ok(result.missing.includes('surface:rag_generation:explicit-override-needs-review'))
  assert.deepEqual(result.generationSurfaces[0], { key: 'rag_generation', status: 'blocked_override' })
  assert.deepEqual(writes, [])
})

test('metered embedding provisioning checks, applies idempotently, upgrades existing agents, and rejects rate drift', async () => {
  const { client, tables, writes } = fixture()
  tables.meteredPrices = []
  const baseSql = client.sql
  client.sql = async (sql, role) => {
    if (sql.includes('FROM ai_metered_price_read ')) {
      assert.equal(role, 'spend')
      return tables.meteredPrices
    }
    return baseSql(sql, role)
  }
  const baseCall = client.call
  client.call = async (name, args) => {
    if (name === 'configure_ai_metered_price') {
      writes.push(name)
      const params = args[2]
      tables.meteredPrices.push({
        id: tables.meteredPrices.length + 1, organization_id: args[0], agent_id: args[1],
        ...params, version: tables.meteredPrices.length + 1,
      })
      return
    }
    if (name === 'set_ai_agent_model') {
      writes.push(name)
      if (!tables.agents[0].allowed_models.includes(args[2])) tables.agents[0].allowed_models.push(args[2])
      return
    }
    if (name === 'set_ai_agent_action') {
      writes.push(name)
      if (!tables.agents[0].allowed_actions.includes(args[2])) tables.agents[0].allowed_actions.push(args[2])
      return
    }
    if (name === 'provision_ai_company_defaults') {
      await baseCall(name, args)
      for (const action of ['embedding_query', 'embedding_index']) {
        if (!tables.agents[0].allowed_actions.includes(action)) tables.agents[0].allowed_actions.push(action)
      }
      return
    }
    return baseCall(name, args)
  }
  client.runtime = async (body, models) => {
    assert.equal(body.agentId, 12)
    assert.deepEqual(models, ['fixture-primary', 'fixture-review', 'mistral-embed'])
  }

  const embedManifest = { ...manifest(), embeddingUnitsPer1k: 120 }
  const dryRun = await provision(embedManifest, client)
  assert.equal(dryRun.readyForKey, false)
  assert.ok(dryRun.missing.includes('meter:mistral-embed:tokens'))
  assert.deepEqual(writes, [])

  const applied = await provision(embedManifest, client, true)
  assert.equal(applied.readyForKey, true)
  assert.ok(writes.includes('configure_ai_metered_price'))
  assert.equal(tables.meteredPrices.length, 1)
  assert.equal(tables.meteredPrices[0].units_per_1_k, 120)

  writes.length = 0
  const replay = await provision(embedManifest, client, true)
  assert.equal(replay.readyForKey, true)
  assert.ok(!writes.includes('configure_ai_metered_price'))
  assert.equal(tables.meteredPrices.length, 1)

  // Drift in existing metered price fails closed before writes.
  tables.meteredPrices[0].units_per_1_k = 999
  writes.length = 0
  await assert.rejects(provision(embedManifest, client, true), /metered embedding price differs/)
  assert.deepEqual(writes, [])

  // Upgrading an existing agent missing mistral-embed model/actions and meter.
  tables.meteredPrices = []
  tables.agents[0].allowed_models = ['fixture-primary', 'fixture-review']
  tables.agents[0].allowed_actions = ['skill_run', 'chat', 'form_suggest', 'action_draft']
  const missingUpgrade = await provision(embedManifest, client)
  assert.equal(missingUpgrade.readyForKey, false)
  assert.ok(missingUpgrade.missing.includes('model:mistral-embed'))
  assert.ok(missingUpgrade.missing.includes('action:embedding_query'))
  assert.ok(missingUpgrade.missing.includes('action:embedding_index'))
  assert.ok(missingUpgrade.missing.includes('meter:mistral-embed:tokens'))

  writes.length = 0
  const upgraded = await provision(embedManifest, client, true)
  assert.equal(upgraded.readyForKey, true)
  assert.ok(writes.includes('set_ai_agent_model'))
  assert.ok(writes.includes('set_ai_agent_action'))
  assert.ok(writes.includes('configure_ai_metered_price'))
})

test('renewalMode checks surface missing prepaid or managed rollover prerequisites and warnings', async () => {
  const { client, tables, writes } = fixture()
  tables.ownerConfigs = []
  tables.prepaidAccounts = []
  tables.managedEnrollments = []
  const baseSql = client.sql
  client.sql = async (sql, role) => {
    if (sql.includes('FROM ai_owner_configuration_read ')) {
      assert.equal(role, 'spend')
      return tables.ownerConfigs
    }
    if (sql.includes('FROM ai_prepaid_account ')) return tables.prepaidAccounts
    if (sql.includes('FROM ai_managed_enrollment ')) return tables.managedEnrollments
    return baseSql(sql, role)
  }

  // Legacy manifest without embedding/renewalMode stays ready but emits warnings.
  const legacy = await provision(manifest(), client, true)
  assert.equal(legacy.readyForKey, true)
  assert.equal(legacy.warnings.length, 2)

  // Prepaid renewalMode fails check when owner configuration or prepaid account is missing.
  writes.length = 0
  const prepaidCheck = await provision({ ...manifest(), renewalMode: 'prepaid' }, client)
  assert.equal(prepaidCheck.readyForKey, false)
  assert.ok(prepaidCheck.missing.includes('renewal:owner-configuration'))
  assert.ok(prepaidCheck.missing.includes('renewal:prepaid-account'))
  assert.deepEqual(writes, [])

  tables.ownerConfigs.push({ agent_id: 12, organization_id: 9, monthly_limit_units: 1_000_000, currency: 'USD' })
  tables.prepaidAccounts.push({ agent_id: 12, currency: 'USD', is_enabled: true })
  const prepaidReady = await provision({ ...manifest(), renewalMode: 'prepaid' }, client)
  assert.equal(prepaidReady.readyForKey, true)

  // Managed renewalMode checks ai_managed_enrollment.
  const managedCheck = await provision({ ...manifest(), renewalMode: 'managed' }, client)
  assert.equal(managedCheck.readyForKey, false)
  assert.ok(managedCheck.missing.includes('renewal:managed-enrollment'))
  tables.managedEnrollments.push({ agent_id: 12, is_enabled: true })
  const managedReady = await provision({ ...manifest(), renewalMode: 'managed' }, client)
  assert.equal(managedReady.readyForKey, true)
})

test('catalog verification checks mistral-embed when embeddingUnitsPer1k is configured', async () => {
  const config = { ...manifest(), embeddingUnitsPer1k: 120 }
  const baseData = [config.primary, config.review].map(profile => ({
    id: profile.model, max_context_length: 32000,
    capabilities: { completion_chat: true, function_calling: true },
  }))
  await assert.rejects(
    verifyMistralCatalog(config, 'key', async () => Response.json({ data: baseData })),
    /mistral-embed/,
  )
  assert.deepEqual(
    await verifyMistralCatalog(config, 'key', async () => Response.json({ data: [...baseData, { id: 'mistral-embed' }] })),
    { catalogVerified: true, billableCalls: 0 },
  )
  assert.throws(() => validateManifest({ ...manifest(), embeddingUnitsPer1k: 0 }), /embeddingUnitsPer1k/)
  assert.throws(() => validateManifest({ ...manifest(), renewalMode: 'invalid' }), /renewalMode/)
})
