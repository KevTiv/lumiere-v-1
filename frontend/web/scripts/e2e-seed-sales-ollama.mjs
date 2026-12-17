/**
 * Synthetic metering for tests/e2e/sales-ollama-fixture.ts.
 * Run after e2e-seed-fixture on a disposable loopback database. Never change
 * an existing allowance, renewal plan, or model price.
 */
import assert from 'node:assert/strict'

const {
  STDB_HOST: host, STDB_MODULE: moduleName, STDB_SERVER_TOKEN: token,
  OLLAMA_URL, E2E_SALES_OLLAMA_PORT, KONG_LLM_URL, LUMIERE_E2E,
} = process.env
const port = Number(E2E_SALES_OLLAMA_PORT)
assert(LUMIERE_E2E === '1' && !KONG_LLM_URL, 'Use an isolated E2E stack without Kong routing')
assert(Number.isInteger(port) && port >= 1024 && port <= 65535 &&
  OLLAMA_URL === `http://127.0.0.1:${port}`, 'Point OLLAMA_URL at the local Sales fixture')
assert(token && /^http:\/\/127\.0\.0\.1:\d+$/.test(host) && /^[a-z0-9][a-z0-9-]+$/.test(moduleName ?? ''),
  'Set the disposable STDB_HOST, STDB_MODULE and STDB_SERVER_TOKEN explicitly')

async function post(path, body) {
  const response = await fetch(`${host}/v1/database/${moduleName}/${path}`, {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': path === 'sql' ? 'text/plain' : 'application/json' },
    body,
  })
  if (!response.ok) throw new Error(`Local Sales fixture ${path} failed with HTTP ${response.status}`)
  return response
}

async function rows(statement) {
  const [result] = await (await post('sql', statement)).json()
  assert(Array.isArray(result.rows))
  return result.rows
}

const organizations = await rows('SELECT id, name, code FROM organization')
const [[org, name, code] = []] = organizations
assert(organizations.length === 1 && name === 'Lumiere Demo Corp' && code === 'DEMO', 'Expected the isolated demo organization')
const agents = await rows('SELECT id, organization_id, provider, model FROM ai_agent WHERE is_default = true AND is_active = true')
const [[agent, scope, provider, model] = []] = agents
assert(agents.length === 1 && scope === org && provider === 'Ollama' && model === 'gemma4:e2b-mlx', 'Expected the default demo Ollama agent')

const params = {
  billing_period: new Date().toISOString().slice(0, 7), currency: 'USD', limit_units: 100_000,
  provider: 'ollama', model, input_units_per_1_k: 1, output_units_per_1_k: 1,
}
async function ready() {
  const budgets = await rows('SELECT organization_id, agent_id, billing_period, currency, limit_units FROM ai_spend_budget')
  const prices = await rows('SELECT organization_id, agent_id, provider, model, currency, input_units_per_1_k, output_units_per_1_k FROM ai_price_snapshot')
  if (!budgets.length && !prices.length) return false
  assert.deepEqual(budgets, [[org, agent, params.billing_period, params.currency, params.limit_units]], 'Use a fresh disposable budget')
  assert.deepEqual(prices, [[org, agent, params.provider, model, params.currency, 1, 1]], 'Use a fresh disposable price')
  return true
}

if (!await ready()) {
  await post('call/configure_ai_spend', JSON.stringify([org, agent, params]))
  assert(await ready(), 'No local meter was provisioned')
}
console.log('Verified synthetic metering for the local Sales Ollama fixture.')
