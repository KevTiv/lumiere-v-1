import assert from 'node:assert/strict'
import test from 'node:test'

import { executeLifecycleAction, lifecycleRequest, lifecycleRunHref, mapContinuation, mapRunLifecycle, savedLifecycleRun, type LifecycleIntent } from './run-lifecycle'

const continuation = {
  runId: 7,
  checkpointHash: 'a'.repeat(64),
  cursor: 3,
  concurrencyVersion: 2,
}

test('a lifecycle link only reopens a run with both a company and a safe run identifier', () => {
  const href = lifecycleRunHref(7, 42)
  assert.equal(href, '/ai-harness?tab=run-lifecycle&companyId=7&runId=42')
  assert.deepEqual(savedLifecycleRun(new URL(href, 'https://example.test').searchParams), { companyId: 7, runId: 42 })
  for (const search of ['runId=42', 'companyId=7', 'companyId=-7&runId=42', 'companyId=7&runId=9007199254740992']) {
    assert.equal(savedLifecycleRun(new URLSearchParams(search)), undefined)
  }
})

test('maps bounded lifecycle state without exposing answer bodies', () => {
  const view = mapRunLifecycle({
    runId: 7,
    state: 'waiting_input',
    truncated: true,
    continuation,
    questions: [{ id: 9, key: 'currency', prompt: 'Which currency?', status: 'open', required: true, revision: 1, answer: { secret: 'hidden' } }],
    events: [{ id: 11, kind: 'question_asked', fromVersion: 1, toVersion: 2, cursor: 4, createdAt: '2026-09-19T12:00:00Z', payload: { secret: 'hidden' } }],
    comparison: {
      leftRunId: 7,
      rightRunId: 8,
      leftContinuation: continuation,
      rightContinuation: { ...continuation, runId: 8 },
      details: {
        leftStatus: 'completed',
        rightStatus: 'failed',
        leftStepCount: 3,
        rightStepCount: 4,
        leftTokensUsed: 100,
        rightTokensUsed: 120,
        toolsOnlyLeft: ['inventory.read'],
        toolsOnlyRight: ['catalog.read'],
        toolDiffTruncated: false,
      },
    },
  })

  assert.ok(view)
  assert.equal(view.questions[0]?.answered, true)
  assert.equal(view.truncated, true)
  assert.equal('answer' in (view.questions[0] ?? {}), false)
  assert.equal(view.events[0]?.summary, 'Version 1 → 2; cursor 4')
  assert.equal('payload' in (view.events[0] ?? {}), false)
  assert.equal(view.comparison?.rightRunId, 8)
  assert.deepEqual(view.comparison?.details?.toolsOnlyLeft, ['inventory.read'])
  assert.equal(view.comparison?.details?.rightTokensUsed, 120)
})

test('continuations fail closed on malformed lineage or concurrency', () => {
  assert.deepEqual(mapContinuation(continuation), continuation)
  assert.equal(mapContinuation({ ...continuation, checkpointHash: 'forged' }), null)
  assert.equal(mapContinuation({ ...continuation, concurrencyVersion: 0 }), null)
  assert.equal(mapRunLifecycle({ runId: 7, state: 'running', continuation: { ...continuation, cursor: -1 } }), null)
})

test('browser request contains company intent but no authority fields', () => {
  const request = lifecycleRequest(4, { kind: 'resume', continuation, idempotencyKey: 'resume-1' })
  assert.deepEqual(request, { companyId: 4, intent: { kind: 'resume', continuation, idempotencyKey: 'resume-1' } })
  assert.equal('organizationId' in request, false)
  assert.equal('actorIdentity' in request, false)
  assert.equal('token' in request, false)
})


test('metadata-only questions cannot become reply choices or expose authored content', () => {
  const view = mapRunLifecycle({ runId: 8, state: 'waiting_input', questions: [
    { id: 1, key: 'q1', revision: 2, status: 'answered', answered: true },
  ] })
  assert.ok(view)
  assert.equal(view.questions[0]?.contentAvailable, false)
  assert.equal(view.questions[0]?.prompt, '')
  assert.equal(view.questions[0]?.answered, true)
})

const compare = { kind: 'compare', continuation, rightRunId: 8, idempotencyKey: 'comparison-1' } as const
const right = { ...continuation, runId: compare.rightRunId, checkpointHash: 'b'.repeat(64), cursor: 9, concurrencyVersion: 4 }
const receipt = {
  runId: continuation.runId, continuation,
  comparison: { leftRunId: continuation.runId, leftContinuation: continuation, rightRunId: right.runId, rightContinuation: right },
}

test('looking up a saved run sends its scoped checkpoint to the existing checked comparison', async () => {
  const requests: LifecycleIntent[] = []
  const result = await executeLifecycleAction(12, compare, new AbortController().signal, async (url, init) => {
    assert.equal(url, '/api/ai/runs/lifecycle')
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(Object.keys(body), ['companyId', 'intent'])
    assert.equal(body.companyId, 12)
    requests.push(body.intent)
    return Response.json(requests.length === 1 ? { runId: right.runId, continuation: right } : receipt)
  })
  assert.deepEqual(requests, [{ kind: 'inspect', runId: 8 }, { ...compare, right }])
  assert.equal(result.ok && result.data.comparison?.rightRunId, 8)
})

test('denied, unbound, missing or malformed peer checkpoints cannot dispatch the comparison', async () => {
  for (const response of [
    new Response(null, { status: 403 }), Response.json({ runId: 9, continuation: right }),
    Response.json({ runId: 8 }), Response.json({ runId: 8, continuation }),
    Response.json({ runId: 8, continuation: { ...right, checkpointHash: right.checkpointHash + 'x' } }),
  ]) {
    let calls = 0
    const result = await executeLifecycleAction(12, compare, new AbortController().signal, async () => {
      assert.equal(++calls, 1)
      return response
    })
    assert.equal(result.ok, false)
  }
})

test('an aborted selection never submits a checked command after the peer lookup', async () => {
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(executeLifecycleAction(12, compare, controller.signal, async () => {
    assert.equal(++calls, 1)
    controller.abort()
    return Response.json({ runId: right.runId, continuation: right })
  }), { name: 'AbortError' })
})

test('rejects stale comparisons and replies for a different pair of checkpoints without retrying', async () => {
  for (const response of [
    new Response(null, { status: 409 }), Response.json({ runId: 7, continuation }),
    Response.json({ ...receipt, comparison: { ...receipt.comparison, rightRunId: 9 } }),
    Response.json({ ...receipt, comparison: { ...receipt.comparison, leftContinuation: { ...continuation, cursor: 2 } } }),
    Response.json({ ...receipt, comparison: { ...receipt.comparison, rightContinuation: { ...right, concurrencyVersion: 2 } } }),
  ]) {
    const replies = [Response.json({ runId: right.runId, continuation: right }), response]
    const result = await executeLifecycleAction(12, compare, new AbortController().signal, async () => {
      const reply = replies.shift()
      assert.ok(reply)
      return reply
    })
    assert.deepEqual(result, { ok: false, error: response.status === 409 ? 'checkpointChanged' : 'responseIncomplete' })
    assert.equal(replies.length, 0)
  }
})
