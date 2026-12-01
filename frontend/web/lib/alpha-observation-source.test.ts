import assert from 'node:assert/strict'
import test from 'node:test'
import { loadAlphaObservationSource } from './alpha-observation-source'

const taskId = 'a'.repeat(32)
const scope = { companyId: 7, module: 'warehouse' as const, taskId }
const receipt = {
  id: '9007199254740993',
  batchId: '23',
  itemId: '42',
  sourceRevision: 2,
  sourceFile: 'original.xlsx',
  sourceWorksheet: 'Warehouse 1',
  sourceRow: 1168,
}
const record = { ...receipt, facts: { kind: 'warehouse' } }
const evidence = {
  documentId: '9007199254740994',
  versionId: '18446744073709551615',
  documentCompanyId: '7',
  sourceWorksheet: 'Warehouse 1',
  sourceRow: 1168,
}

test('opens the exact observation in its company and task without rounding IDs', async () => {
  const signal = new AbortController().signal
  const result = await loadAlphaObservationSource(
    async (href, options) => {
      const { pathname, searchParams } = new URL(href, 'https://app.test')
      assert.equal(pathname, '/api/module-backfill/warehouse')
      assert.deepEqual(Object.fromEntries(searchParams), {
        companyId: '7',
        recordId: receipt.id,
        includeSource: 'true',
        taskId,
      })
      assert.equal(options?.signal, signal)
      assert.equal(options?.cache, 'no-store')
      return Response.json({
        data: [record],
        sourceTaskId: taskId,
        sourceEvidence: evidence,
      })
    },
    scope,
    receipt,
    signal,
  )
  assert.deepEqual(result, { sourceTaskId: taskId, sourceEvidence: evidence })
})

test('preserves task navigation when the original document is unavailable', async () => {
  const result = await loadAlphaObservationSource(
    async () =>
      Response.json({
        data: [record],
        sourceTaskId: taskId,
        sourceEvidence: null,
      }),
    scope,
    receipt,
  )
  assert.deepEqual(result, { sourceTaskId: taskId, sourceEvidence: null })
})

test('rejects a stale receipt, foreign company, and changed source coordinates', async () => {
  for (const payload of [
    { data: [{ ...record, sourceRevision: 3 }], sourceEvidence: evidence },
    { data: [record], sourceEvidence: { ...evidence, documentCompanyId: '8' } },
    { data: [record], sourceEvidence: { ...evidence, sourceRow: 1169 } },
    { data: [record], sourceTaskId: '>bad' },
  ]) {
    await assert.rejects(
      loadAlphaObservationSource(
        async () => Response.json(payload),
        scope,
        receipt,
      ),
      /could not be verified|does not match/,
    )
  }
})
