#!/usr/bin/env node
// Operator budget-period renewal for an existing AI agent pool.
// Never invents prices, raises caps, or creates sponsored budgets for prepaid pools.
import { pathToFileURL } from 'node:url'
import { httpClient, unwrap } from './provision-ai-harness.mjs'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const CURRENCY_RE = /^[A-Z]{3}$/
const POSITIVE_INT_RE = /^[1-9]\d*$/
const MAX_PRICE_UNITS_PER_1K = 1_000_000_000_000
const MODES = new Set(['--plan', '--check', '--apply'])
const USAGE = 'usage: node scripts/renew-ai-budget-period.mjs --plan|--check|--apply --org <orgId> --agent <agentId> [--period YYYY-MM]'

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

function positiveInt(value, name) {
  const num = typeof value === 'string'
    ? (requireValue(POSITIVE_INT_RE.test(value), `invalid ${name}`), Number(value))
    : value
  requireValue(Number.isSafeInteger(num) && num > 0, `invalid ${name}`)
  return num
}

function nonNegativeInt(value, name, max = Number.MAX_SAFE_INTEGER) {
  requireValue(value !== null && value !== undefined && value !== '', `invalid ${name}`)
  const num = typeof value === 'number' ? value : Number(value)
  requireValue(Number.isSafeInteger(num) && num >= 0 && num <= max, `invalid ${name}`)
  return num
}

function exactlyOne(rows, kind) {
  requireValue(Array.isArray(rows) && rows.length === 1, `${kind} must resolve exactly once`)
  return rows[0]
}

export function currentUtcPeriod(now = new Date()) {
  requireValue(now instanceof Date && Number.isFinite(now.getTime()), 'invalid current date')
  return now.toISOString().slice(0, 7)
}

export function validateOptions(options) {
  requireValue(options && typeof options === 'object' && !Array.isArray(options), 'invalid options')
  const organizationId = positiveInt(options.organizationId, 'organizationId')
  const agentId = positiveInt(options.agentId, 'agentId')
  const period = options.period
  requireValue(typeof period === 'string' && PERIOD_RE.test(period), 'period must match YYYY-MM (01-12)')
  return { organizationId, agentId, period }
}

export function parseArgs(argv, now = new Date()) {
  let mode = null
  let orgRaw
  let agentRaw
  let periodRaw
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (MODES.has(arg)) {
      requireValue(mode === null, `multiple modes specified; ${USAGE}`)
      mode = arg
    } else if (arg === '--org') {
      requireValue(orgRaw === undefined && i + 1 < argv.length, USAGE)
      orgRaw = argv[++i]
    } else if (arg === '--agent') {
      requireValue(agentRaw === undefined && i + 1 < argv.length, USAGE)
      agentRaw = argv[++i]
    } else if (arg === '--period') {
      requireValue(periodRaw === undefined && i + 1 < argv.length, USAGE)
      periodRaw = argv[++i]
    } else {
      throw new Error(`unknown argument ${arg}; ${USAGE}`)
    }
  }
  requireValue(mode !== null && orgRaw !== undefined && agentRaw !== undefined, USAGE)
  const validated = validateOptions({
    organizationId: orgRaw,
    agentId: agentRaw,
    period: periodRaw ?? currentUtcPeriod(now),
  })
  return { mode, ...validated }
}

export function planBudgetRenewal(options) {
  const { organizationId, agentId, period } = validateOptions(options)
  return {
    mode: 'plan',
    organizationId,
    agentId,
    billingPeriod: period,
    billableCalls: 0,
    writes: [],
    selectors: {
      agent: { table: 'ai_agent', organizationId, agentId },
      budgets: { view: 'ai_spend_budget_read', role: 'spend', organizationId, agentId, billingPeriod: period },
      ownerConfiguration: { view: 'ai_owner_configuration_read', role: 'spend', organizationId },
      prepaidAccount: { table: 'ai_prepaid_account', organizationId, optionalPrivateProbe: true },
      priceSnapshots: { view: 'ai_spend_price_snapshot_read', role: 'spend', organizationId, agentId },
    },
    plannedChecks: [
      `verifyTarget(${organizationId}) via active ai_spend_reader identity`,
      `SELECT * FROM ai_agent WHERE organization_id = ${organizationId} AND id = ${agentId}`,
      `SELECT * FROM ai_spend_budget_read WHERE organization_id = ${organizationId} AND agent_id = ${agentId}`,
      `SELECT * FROM ai_owner_configuration_read WHERE organization_id = ${organizationId}`,
      `SELECT id, organization_id, agent_id, currency, is_enabled FROM ai_prepaid_account WHERE organization_id = ${organizationId} (if SQL-readable)`,
      `SELECT * FROM ai_spend_price_snapshot_read WHERE organization_id = ${organizationId} AND agent_id = ${agentId}`,
    ],
    plannedApplyOrder: [
      'noop if target billing_period already exists in ai_spend_budget_read',
      `ensure_ai_managed_allowance([${organizationId}, ${agentId}]) + readback verification`,
      `fallback configure_ai_spend([${organizationId}, ${agentId}, <preserved limit, currency & latest price snapshot>]) + readback verification`,
    ],
  }
}

export function createRenewalClient(env, fetcher = fetch) {
  // Reuse provision-ai-harness.mjs transport, origin guards, and identity checks
  // without requiring AI gateway variables for SpacetimeDB-only budget operations.
  const base = httpClient({
    ...env,
    AI_GATEWAY_URL: env.AI_GATEWAY_URL?.trim() || 'http://127.0.0.1:8080',
    LUMIERE_AI_GATEWAY_INTERNAL_SECRET: env.LUMIERE_AI_GATEWAY_INTERNAL_SECRET?.trim() || 'unused-stdb-only',
  }, fetcher)
  return {
    sql: (statement, role) => base.sql(statement, role),
    call: (name, args) => base.call(name, args),
    verifyTarget: organizationId => base.verifyTarget(organizationId),
  }
}

function isClientRejection(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /HTTP (400|403|404)\b/.test(message)
    || /private|not found|unknown table|cannot query|permission denied/i.test(message)
}

function normalizeBudget(row, org, agentId) {
  requireValue(positiveInt(Number(row.organization_id), 'budget organization_id') === org, 'budget organization scope mismatch')
  requireValue(positiveInt(Number(row.agent_id), 'budget agent_id') === agentId, 'budget agent scope mismatch')
  requireValue(typeof row.billing_period === 'string' && PERIOD_RE.test(row.billing_period), 'invalid budget billing_period')
  requireValue(typeof row.currency === 'string' && CURRENCY_RE.test(row.currency), 'invalid budget currency')
  return {
    id: positiveInt(Number(row.id), 'budget id'),
    organizationId: org,
    agentId,
    billingPeriod: row.billing_period,
    currency: row.currency,
    limitUnits: positiveInt(Number(row.limit_units), 'budget limit_units'),
    settledUnits: nonNegativeInt(row.settled_units, 'budget settled_units'),
    outstandingUnits: nonNegativeInt(row.outstanding_units, 'budget outstanding_units'),
  }
}

function normalizeOwnerConfig(row, org) {
  requireValue(positiveInt(Number(row.organization_id), 'owner configuration organization_id') === org, 'owner configuration organization scope mismatch')
  requireValue(typeof row.currency === 'string' && CURRENCY_RE.test(row.currency), 'invalid owner configuration currency')
  return {
    agentId: positiveInt(Number(row.agent_id), 'owner configuration agent_id'),
    organizationId: org,
    revision: nonNegativeInt(row.revision, 'owner configuration revision'),
    monthlyLimitUnits: positiveInt(Number(row.monthly_limit_units), 'owner configuration monthly_limit_units'),
    sponsoredCeilingUnits: nonNegativeInt(row.sponsored_ceiling_units, 'owner configuration sponsored_ceiling_units'),
    currency: row.currency,
  }
}

function normalizePriceSnapshot(row, org, agentId) {
  requireValue(positiveInt(Number(row.organization_id), 'price snapshot organization_id') === org, 'price snapshot organization scope mismatch')
  requireValue(positiveInt(Number(row.agent_id), 'price snapshot agent_id') === agentId, 'price snapshot agent scope mismatch')
  requireValue(typeof row.provider === 'string' && row.provider.trim().length > 0, 'invalid price snapshot provider')
  requireValue(typeof row.model === 'string' && row.model.trim().length > 0, 'invalid price snapshot model')
  requireValue(typeof row.currency === 'string' && CURRENCY_RE.test(row.currency), 'invalid price snapshot currency')
  const rawInput = row.input_units_per_1_k ?? row.input_units_per_1k
  const rawOutput = row.output_units_per_1_k ?? row.output_units_per_1k
  return {
    id: positiveInt(Number(row.id), 'price snapshot id'),
    organizationId: org,
    agentId,
    provider: row.provider,
    model: row.model,
    currency: row.currency,
    inputUnitsPer1k: nonNegativeInt(rawInput, 'price snapshot input_units_per_1_k', MAX_PRICE_UNITS_PER_1K),
    outputUnitsPer1k: nonNegativeInt(rawOutput, 'price snapshot output_units_per_1_k', MAX_PRICE_UNITS_PER_1K),
    version: positiveInt(Number(row.version), 'price snapshot version'),
  }
}

async function probePrepaidAccounts(client, org) {
  try {
    const rows = await client.sql(
      `SELECT id, organization_id, agent_id, currency, is_enabled FROM ai_prepaid_account WHERE organization_id = ${org}`,
    )
    requireValue(Array.isArray(rows), 'invalid prepaid account response')
    for (const row of rows) {
      requireValue(positiveInt(Number(row.organization_id), 'prepaid account organization_id') === org, 'prepaid account scope mismatch')
      if (row.is_enabled === true) {
        throw new Error('prepaid account is enabled for this organization; refusing to create a sponsored budget period')
      }
    }
    return { status: 'verified_no_enabled_prepaid', accountCount: rows.length }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('prepaid account')) throw error
    if (isClientRejection(error)) {
      return { status: 'table_private_not_sql_readable', accountCount: null }
    }
    throw error
  }
}

function selectLatestSnapshots(snapshots, provider, allowedModels, currency) {
  const normalizedProvider = provider.toLowerCase()
  const filtered = snapshots.filter(
    row => row.currency === currency
      && row.provider.toLowerCase() === normalizedProvider
      && allowedModels.includes(row.model),
  )
  const seenVersion = new Set()
  const byModel = new Map()
  for (const snapshot of filtered) {
    const versionKey = `${snapshot.provider.toLowerCase()}:${snapshot.model}:${snapshot.currency}:${snapshot.version}`
    requireValue(!seenVersion.has(versionKey), `duplicate price snapshot version for ${snapshot.model}`)
    seenVersion.add(versionKey)
    const current = byModel.get(snapshot.model)
    if (!current || snapshot.version > current.version) {
      byModel.set(snapshot.model, snapshot)
    }
  }
  return [...byModel.values()].sort((a, b) => b.version - a.version || a.model.localeCompare(b.model))
}

export async function checkBudgetPeriod(options, client) {
  const { organizationId: org, agentId, period } = validateOptions(options)
  await client.verifyTarget(org)

  const agents = await client.sql(`SELECT * FROM ai_agent WHERE organization_id = ${org} AND id = ${agentId}`)
  const agent = exactlyOne(agents, 'AI agent')
  requireValue(positiveInt(Number(agent.organization_id), 'agent organization_id') === org, 'agent belongs to another organization')
  requireValue(positiveInt(Number(agent.id), 'agent id') === agentId, 'agent identity mismatch')
  requireValue(agent.is_active === true, 'active AI agent is required')
  requireValue(typeof agent.provider === 'string' && agent.provider.trim().length > 0, 'agent provider is invalid')
  requireValue(typeof agent.model === 'string' && agent.model.trim().length > 0, 'agent model is invalid')
  requireValue(Array.isArray(agent.allowed_models) && agent.allowed_models.length > 0, 'agent allowed_models is invalid')

  const rawOwners = await client.sql(`SELECT * FROM ai_owner_configuration_read WHERE organization_id = ${org}`, 'spend')
  requireValue(Array.isArray(rawOwners), 'invalid owner configuration response')
  const owners = rawOwners.map(row => normalizeOwnerConfig(row, org))
  requireValue(owners.every(row => row.agentId === agentId), 'another managed monetary pool exists for this organization')
  requireValue(owners.length <= 1, 'duplicate owner configuration')
  const ownerConfiguration = owners[0] ?? null
  if (ownerConfiguration && ownerConfiguration.monthlyLimitUnits > ownerConfiguration.sponsoredCeilingUnits) {
    throw new Error('owner monthly_limit_units exceeds sponsored_ceiling_units (prepaid cutover suspected); refusing sponsored renewal')
  }

  const prepaidCheck = await probePrepaidAccounts(client, org)

  const rawBudgets = await client.sql(
    `SELECT * FROM ai_spend_budget_read WHERE organization_id = ${org} AND agent_id = ${agentId}`,
    'spend',
  )
  requireValue(Array.isArray(rawBudgets), 'invalid spend budget response')
  const budgets = rawBudgets.map(row => normalizeBudget(row, org, agentId))

  const byPeriod = new Map()
  for (const budget of budgets) {
    requireValue(!byPeriod.has(budget.billingPeriod), `duplicate spend budget for period ${budget.billingPeriod}`)
    byPeriod.set(budget.billingPeriod, budget)
  }

  const targetBudget = byPeriod.get(period) ?? null
  const priorBudgets = budgets
    .filter(row => row.billingPeriod < period)
    .sort((a, b) => b.billingPeriod.localeCompare(a.billingPeriod) || b.id - a.id)
  const latestPriorBudget = priorBudgets[0] ?? null

  if (targetBudget && ownerConfiguration) {
    requireValue(
      targetBudget.currency === ownerConfiguration.currency
        && targetBudget.limitUnits === ownerConfiguration.monthlyLimitUnits,
      'existing target-period budget differs from owner configuration',
    )
  }

  const rawSnapshots = await client.sql(
    `SELECT * FROM ai_spend_price_snapshot_read WHERE organization_id = ${org} AND agent_id = ${agentId}`,
    'spend',
  )
  requireValue(Array.isArray(rawSnapshots), 'invalid price snapshot response')
  const snapshots = rawSnapshots.map(row => normalizePriceSnapshot(row, org, agentId))

  const effectiveCurrency = targetBudget?.currency ?? latestPriorBudget?.currency ?? ownerConfiguration?.currency ?? null
  const latestPriceSnapshots = effectiveCurrency
    ? selectLatestSnapshots(snapshots, agent.provider, agent.allowed_models, effectiveCurrency)
    : []
  const selectedPriceSnapshot = latestPriceSnapshots.find(row => row.model === agent.model)
    ?? latestPriceSnapshots[0]
    ?? null

  const agentSummary = {
    id: agentId,
    name: typeof agent.name === 'string' ? agent.name : null,
    provider: agent.provider,
    model: agent.model,
    companyId: unwrap(agent.company_id),
    isActive: true,
  }

  if (targetBudget) {
    return {
      mode: 'check',
      organizationId: org,
      agentId,
      billingPeriod: period,
      exists: true,
      needsRenewal: false,
      ready: true,
      billableCalls: 0,
      agent: agentSummary,
      targetBudget,
      latestPriorBudget,
      ownerConfiguration,
      prepaidCheck,
      inherited: null,
      latestPriceSnapshots,
      selectedPriceSnapshot,
    }
  }

  requireValue(latestPriorBudget !== null, 'no prior spend budget found for agent; refusing to invent budget limits')
  if (ownerConfiguration) {
    requireValue(ownerConfiguration.currency === latestPriorBudget.currency, 'owner configuration currency differs from prior spend budget')
    requireValue(
      ownerConfiguration.monthlyLimitUnits === latestPriorBudget.limitUnits,
      'owner configuration monthly_limit_units differs from prior spend budget; inspect before renewing',
    )
  }
  requireValue(selectedPriceSnapshot !== null, 'no existing price snapshot found for agent and currency; refusing to invent pricing')

  return {
    mode: 'check',
    organizationId: org,
    agentId,
    billingPeriod: period,
    exists: false,
    needsRenewal: true,
    ready: false,
    billableCalls: 0,
    agent: agentSummary,
    targetBudget: null,
    latestPriorBudget,
    ownerConfiguration,
    prepaidCheck,
    inherited: {
      billingPeriod: period,
      fromPeriod: latestPriorBudget.billingPeriod,
      currency: latestPriorBudget.currency,
      limitUnits: latestPriorBudget.limitUnits,
    },
    latestPriceSnapshots,
    selectedPriceSnapshot,
  }
}

async function readTargetBudget(client, org, agentId, period) {
  const rows = await client.sql(
    `SELECT * FROM ai_spend_budget_read WHERE organization_id = ${org} AND agent_id = ${agentId} AND billing_period = '${period}'`,
    'spend',
  )
  requireValue(Array.isArray(rows) && rows.length <= 1, 'duplicate spend budget for target period')
  return rows.length === 1 ? normalizeBudget(rows[0], org, agentId) : null
}

function assertRenewedBudget(budget, expected) {
  requireValue(budget !== null, 'renewed budget readback missing; inspect durable state before retry')
  requireValue(budget.billingPeriod === expected.billingPeriod, 'renewed budget billing_period mismatch')
  requireValue(budget.currency === expected.currency, 'renewed budget currency mismatch')
  requireValue(budget.limitUnits === expected.limitUnits, 'renewed budget limit_units mismatch')
  requireValue(budget.settledUnits === 0, 'renewed budget settled_units must be 0')
  requireValue(budget.outstandingUnits === 0, 'renewed budget outstanding_units must be 0')
}

export async function renewBudgetPeriod(options, client, apply = false) {
  const checked = await checkBudgetPeriod(options, client)
  if (!apply) return checked

  if (checked.exists) {
    return {
      ...checked,
      mode: 'apply',
      applied: false,
      renewed: false,
      method: 'noop_already_exists',
      priceSnapshotAppended: false,
    }
  }

  const { organizationId: org, agentId, billingPeriod: period, inherited, selectedPriceSnapshot } = checked

  let managedAllowanceFallbackReason = null
  try {
    await client.call('ensure_ai_managed_allowance', [org, agentId])
  } catch (error) {
    if (!isClientRejection(error)) throw error
    managedAllowanceFallbackReason = error instanceof Error ? error.message : String(error)
  }

  const afterManaged = await readTargetBudget(client, org, agentId, period)
  if (afterManaged) {
    assertRenewedBudget(afterManaged, inherited)
    return {
      ...checked,
      mode: 'apply',
      exists: true,
      needsRenewal: false,
      ready: true,
      applied: true,
      renewed: true,
      method: 'ensure_ai_managed_allowance',
      priceSnapshotAppended: false,
      targetBudget: afterManaged,
    }
  }

  const params = {
    billing_period: period,
    currency: inherited.currency,
    limit_units: inherited.limitUnits,
    provider: selectedPriceSnapshot.provider,
    model: selectedPriceSnapshot.model,
    input_units_per_1_k: selectedPriceSnapshot.inputUnitsPer1k,
    output_units_per_1_k: selectedPriceSnapshot.outputUnitsPer1k,
  }
  await client.call('configure_ai_spend', [org, agentId, params])

  const afterConfigure = await readTargetBudget(client, org, agentId, period)
  assertRenewedBudget(afterConfigure, inherited)

  const rawSnapshotsAfter = await client.sql(
    `SELECT * FROM ai_spend_price_snapshot_read WHERE organization_id = ${org} AND agent_id = ${agentId}`,
    'spend',
  )
  requireValue(Array.isArray(rawSnapshotsAfter), 'invalid price snapshot readback')
  const snapshotsAfter = rawSnapshotsAfter.map(row => normalizePriceSnapshot(row, org, agentId))
  const latestAfter = selectLatestSnapshots(
    snapshotsAfter,
    checked.agent.provider,
    [selectedPriceSnapshot.model],
    inherited.currency,
  )[0] ?? null
  requireValue(
    latestAfter !== null
      && latestAfter.currency === selectedPriceSnapshot.currency
      && latestAfter.inputUnitsPer1k === selectedPriceSnapshot.inputUnitsPer1k
      && latestAfter.outputUnitsPer1k === selectedPriceSnapshot.outputUnitsPer1k,
    'price snapshot readback differs from preserved pricing; inspect durable state before retry',
  )

  return {
    ...checked,
    mode: 'apply',
    exists: true,
    needsRenewal: false,
    ready: true,
    applied: true,
    renewed: true,
    method: 'configure_ai_spend',
    priceSnapshotAppended: true,
    ...(managedAllowanceFallbackReason ? { managedAllowanceFallbackReason } : {}),
    targetBudget: afterConfigure,
    selectedPriceSnapshot: latestAfter,
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  const result = parsed.mode === '--plan'
    ? planBudgetRenewal(parsed)
    : await renewBudgetPeriod(parsed, createRenewalClient(process.env), parsed.mode === '--apply')
  console.log(JSON.stringify(result, null, 2))
  if (parsed.mode === '--check' && result.needsRenewal) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
