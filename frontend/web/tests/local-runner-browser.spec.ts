import { expect, test } from '@playwright/test'
import type { RunnerDevice, RunnerEvent } from '../lib/local-runner-state'

const gateway = '/api/ai/local-runner'
const runId = '9007199254740993'
const fixtureDevice: RunnerDevice = {
  deviceId: 'fixture-device', label: 'Fixture laptop', state: 'online',
  providers: [{ provider: 'codex', state: 'ready', capabilities: ['mcp', 'usage'], funding: 'unknown' }],
}

function eventStream(events: RunnerEvent[], after: number) {
  return {
    contentType: 'text/event-stream',
    body: events.filter(event => event.seq > after).map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
  }
}

const stockEvidence = { seq: 1, type: 'activity', message: 'Checking stock evidence' } satisfies RunnerEvent
const activity: RunnerEvent[] = [
  stockEvidence,
  { seq: 2, type: 'tool', toolId: 'tool-1', name: 'Inventory evidence', status: 'completed' },
  { seq: 3, type: 'usage', scope: 'turn', metric: 'total_tokens', value: 24 },
]

test('local runner keeps activity with its thread and reattaches on refresh', async ({ page }) => {
  let starts = 0
  let backgroundActivity = false
  let complete = false
  const cursors: number[] = []
  await page.route(`**${gateway}/devices?*`, route => route.fulfill({
    json: { version: 1, enabled: true, devices: [fixtureDevice] },
  }))
  await page.route(`**${gateway}/runs`, async route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({
      companyId: 4097, conversationId: 'fixture-thread', requestId: 'fixture-request', deviceId: 'fixture-device',
      provider: 'codex', prompt: 'Why is this item low on stock?',
    })
    starts++
    await route.fulfill({ json: { runId, attemptId: 'fixture-attempt' } })
  })
  await page.route(`**${gateway}/runs/${runId}/events?*`, route => {
    const query = new URL(route.request().url()).searchParams
    expect(query.get('companyId')).toBe('4097')
    const after = Number(query.get('after'))
    cursors.push(after)
    const events = [...activity]
    if (backgroundActivity) events.push({ seq: 4, type: 'tool', toolId: 'tool-2', name: 'Background verification', status: 'completed' })
    if (complete) events.push({ seq: 5, type: 'verified', answer: 'The warehouse has verified low stock.' })
    return route.fulfill(eventStream(events, after))
  })

  await page.goto('/local-runner')
  await page.getByText('Local agents', { exact: true }).click()
  await expect(page.getByText('Fixture laptop · Online')).toBeVisible()
  const agents = page.getByRole('combobox', { name: 'Agent' })
  await expect(agents).toHaveValue('default')
  await expect(page.getByRole('button', { name: 'Start fixture run' })).toHaveCount(0)
  await agents.selectOption({ label: 'Codex on Fixture laptop' })
  await page.getByRole('button', { name: 'Start fixture run' }).click()
  const timeline = page.getByRole('region', { name: 'Local runner activity' })
  await expect(timeline.getByText('Inventory evidence · completed')).toBeVisible()
  await expect(timeline.getByText('turn 24 tokens')).toBeVisible()
  await expect(timeline.getByText('Codex on Fixture laptop · Funding unknown')).toBeVisible()
  await expect(timeline.getByText('Reconnecting to run activity…')).toBeVisible()
  await expect.poll(() => cursors.includes(3)).toBe(true)
  expect(starts).toBe(1)

  await page.getByRole('button', { name: 'Other thread' }).click()
  await expect(timeline).toHaveCount(0)
  backgroundActivity = true
  await expect.poll(() => cursors.includes(4)).toBe(true)
  await expect(timeline).toHaveCount(0)
  await page.getByRole('button', { name: 'Runner thread' }).click()
  await expect(timeline.getByText('Background verification · completed')).toBeVisible()

  const initialRequests = cursors.length
  await page.reload({ waitUntil: 'domcontentloaded' })
  complete = true
  await expect(timeline.getByText('Answer verified')).toBeVisible()
  await expect(page.getByText('The warehouse has verified low stock.')).toBeVisible()
  expect(cursors.slice(initialRequests)).toContain(0)
  expect(starts).toBe(1)
})

test('local agent selection reports offline and missing state without changing the selected agent', async ({ page }) => {
  const otherDevice: RunnerDevice = {
    deviceId: 'fixture-desktop', label: 'Fixture desktop', state: 'online',
    providers: [
      { provider: 'claude', state: 'ready', capabilities: ['mcp'], funding: 'api' },
      { provider: 'vibe', state: 'ready', capabilities: [] },
      { provider: 'antigravity', state: 'signInRequired', capabilities: [] },
    ],
  }
  let devices = [fixtureDevice, otherDevice]
  await page.route(`**${gateway}/devices?*`, route => route.fulfill({
    json: { version: 1, enabled: true, devices },
  }))

  await page.goto('/local-runner')
  await page.getByText('Local agents', { exact: true }).click()
  const agents = page.getByRole('combobox', { name: 'Agent' })
  await agents.selectOption({ label: 'Codex on Fixture laptop' })
  await expect(page.getByText('Codex on Fixture laptop · Ready · Funding unknown')).toBeVisible()
  await expect(page.getByText('Mistral Vibe · Ready on device; not available in chat · Funding unknown')).toBeVisible()
  await expect(page.getByText('Antigravity · Sign in on device · Funding unknown')).toBeVisible()
  await expect(agents.getByRole('option', { name: 'Mistral Vibe on Fixture desktop' })).toHaveCount(0)

  devices = [{ ...fixtureDevice, state: 'offline' }, otherDevice]
  await page.getByRole('button', { name: 'Refresh devices' }).click()
  await expect(page.getByText('Fixture laptop · Offline')).toBeVisible()
  await expect(page.getByText('Last reported on this device:')).toBeVisible()
  await expect(page.getByText('Codex on Fixture laptop · Device offline.', { exact: false })).toBeVisible()
  await expect(agents).toHaveValue('local:codex:fixture-device')
  await expect(page.getByRole('button', { name: 'Start fixture run' })).toHaveCount(0)

  devices = [otherDevice]
  await page.getByRole('button', { name: 'Refresh devices' }).click()
  await expect(page.getByText('Codex · Device status unknown.', { exact: false })).toBeVisible()
  await agents.selectOption({ label: 'Claude Code on Fixture desktop' })
  await expect(page.getByText('Claude Code on Fixture desktop · Ready · Reported funding: Provider API billing')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start fixture run' })).toBeVisible()
})

test('a stop response does not confirm cancellation; reattaching shows the terminal event', async ({ page }) => {
  let starts = 0
  let stops = 0
  let publishTerminal = false
  const cursors: number[] = []
  await page.route(`**${gateway}/devices?*`, route => route.fulfill({
    json: { version: 1, enabled: true, devices: [fixtureDevice] },
  }))
  await page.route(`**${gateway}/runs`, route => {
    expect(route.request().method()).toBe('POST')
    starts++
    return route.fulfill({ json: { runId, attemptId: 'fixture-attempt' } })
  })
  await page.route(`**${gateway}/runs/${runId}/events?*`, route => {
    const after = Number(new URL(route.request().url()).searchParams.get('after'))
    cursors.push(after)
    if (publishTerminal) {
      return route.fulfill(eventStream([stockEvidence, { seq: 2, type: 'cancelled' }], after))
    }
    if (after === 0) return route.fulfill(eventStream([stockEvidence], after))
    // The attachment becomes unavailable after the first event, without a terminal result.
    return route.fulfill({ status: 410 })
  })
  await page.route(`**${gateway}/runs/${runId}/cancel`, route => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ companyId: 4097 })
    stops++
    return route.fulfill({ status: stops === 1 ? 503 : 204 })
  })

  await page.goto('/local-runner')
  await page.getByRole('combobox', { name: 'Agent' }).selectOption({ label: 'Codex on Fixture laptop' })
  await page.getByRole('button', { name: 'Start fixture run' }).click()
  const timeline = page.getByRole('region', { name: 'Local runner activity' })
  const stop = timeline.getByRole('button', { name: 'Stop run' })
  await expect(timeline.getByText('Disconnected from run activity. Outcome unknown.')).toBeVisible()
  await expect(timeline.getByText('Usage not reported')).toBeVisible()

  await stop.click()
  await expect(timeline.getByText('Stop could not be confirmed.', { exact: false })).toBeVisible()
  await stop.click()
  await expect(stop).toBeDisabled()
  await expect(timeline.getByText('Stop requested. Waiting for the run outcome.')).toBeVisible()
  await expect(timeline.getByText('Cancelled', { exact: true })).toHaveCount(0)

  publishTerminal = true
  await timeline.getByRole('button', { name: 'Reconnect to run' }).click()
  await expect(timeline.getByText('Cancelled', { exact: true })).toBeVisible()
  await expect(timeline.getByText('Stop requested.', { exact: false })).toHaveCount(0)
  await expect(stop).toHaveCount(0)
  expect(cursors).toEqual([0, 1, 0])
  expect(starts).toBe(1)
  expect(stops).toBe(2)
})
