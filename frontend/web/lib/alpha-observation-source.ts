import {
  isModuleBackfillRecordId,
  moduleBackfillTabs,
  type BackfillModule,
} from '@lumiere/erp-shared/record-links'
import { parseStrictU64 } from '@lumiere/erp-shared/u64'
import { z } from 'zod'
import type { ImportTaskFetch } from './chat-import-task'
import {
  moduleBackfillRecordKind,
  type ModuleBackfillRecord,
} from './module-backfill-record'

export type AlphaObservationSource = {
  sourceEvidence: {
    documentId: string
    versionId: string
    documentCompanyId: string | null
    sourceRow: number
    sourceWorksheet: string | null
  } | null
  sourceTaskId: string | null
}

type Scope = {
  companyId: number
  module: BackfillModule
  taskId?: string
}

type Receipt = Pick<
  ModuleBackfillRecord,
  | 'id'
  | 'batchId'
  | 'itemId'
  | 'sourceRevision'
  | 'sourceFile'
  | 'sourceRow'
  | 'sourceWorksheet'
>

const taskIdPattern = /^[a-f0-9]{32}$/
const versionedId = z.string().refine((value) => {
  const parsed = parseStrictU64(value)
  return parsed !== undefined && parsed > 0n && parsed.toString() === value
})
const sourcePage = z.object({
  data: z.tuple([
    z.object({
      id: z.string(),
      batchId: z.string(),
      itemId: z.string(),
      sourceRevision: z.number(),
      sourceFile: z.string(),
      sourceRow: z.number(),
      sourceWorksheet: z.string().nullish(),
      facts: z.object({ kind: z.string() }),
    }),
  ]),
  sourceEvidence: z.unknown(),
  sourceTaskId: z.unknown(),
})
const sourceDocument = z.object({
  documentId: versionedId,
  versionId: versionedId,
  documentCompanyId: versionedId.nullable(),
  sourceRow: z.number(),
  sourceWorksheet: z.string().nullable(),
})

function parseSource(
  payload: unknown,
  scope: Scope,
  receipt: Receipt,
): AlphaObservationSource {
  const parsedPage = sourcePage.safeParse(payload)
  if (!parsedPage.success)
    throw new Error('The saved observation source could not be verified.')
  const page = parsedPage.data
  const [saved] = page.data
  if (
    saved.id !== receipt.id ||
    saved.batchId !== receipt.batchId ||
    saved.itemId !== receipt.itemId ||
    saved.sourceRevision !== receipt.sourceRevision ||
    saved.sourceFile !== receipt.sourceFile ||
    saved.sourceRow !== receipt.sourceRow ||
    (saved.sourceWorksheet ?? null) !== (receipt.sourceWorksheet ?? null) ||
    saved.facts.kind !== moduleBackfillRecordKind[scope.module]
  ) {
    throw new Error('The saved observation source could not be verified.')
  }

  const { sourceTaskId } = page
  if (
    sourceTaskId != null &&
    (typeof sourceTaskId !== 'string' || !taskIdPattern.test(sourceTaskId))
  ) {
    throw new Error('The originating task could not be verified.')
  }
  const evidence = page.sourceEvidence
  if (evidence == null)
    return { sourceEvidence: null, sourceTaskId: sourceTaskId ?? null }
  const parsedDocument = sourceDocument.safeParse(evidence)
  const document = parsedDocument.success ? parsedDocument.data : null
  if (
    !document ||
    (document.documentCompanyId !== null &&
      document.documentCompanyId !== String(scope.companyId)) ||
    document.sourceRow !== receipt.sourceRow ||
    document.sourceWorksheet !== (receipt.sourceWorksheet ?? null)
  ) {
    throw new Error('The source document does not match the saved observation.')
  }
  return {
    sourceTaskId: sourceTaskId ?? null,
    sourceEvidence: document,
  }
}

/** Recheck access on demand before opening an exact document version or task. */
export async function loadAlphaObservationSource(
  fetcher: ImportTaskFetch,
  scope: Scope,
  receipt: Receipt,
  signal?: AbortSignal,
): Promise<AlphaObservationSource> {
  if (
    !Object.hasOwn(moduleBackfillTabs, scope.module) ||
    !Number.isSafeInteger(scope.companyId) ||
    scope.companyId <= 0 ||
    !isModuleBackfillRecordId(receipt.id) ||
    !isModuleBackfillRecordId(receipt.batchId) ||
    !isModuleBackfillRecordId(receipt.itemId) ||
    !Number.isSafeInteger(receipt.sourceRow) ||
    receipt.sourceRow <= 0 ||
    !Number.isInteger(receipt.sourceRevision) ||
    receipt.sourceRevision <= 0 ||
    (scope.taskId !== undefined && !taskIdPattern.test(scope.taskId))
  ) {
    throw new Error('Select a valid saved observation.')
  }
  const params = new URLSearchParams({
    companyId: String(scope.companyId),
    recordId: receipt.id,
    includeSource: 'true',
  })
  if (scope.taskId) params.set('taskId', scope.taskId)
  const response = await fetcher(
    `/api/module-backfill/${scope.module}?${params}`,
    {
      cache: 'no-store',
      signal,
    },
  )
  if (!response.ok)
    throw new Error('The saved observation source is unavailable.')
  return parseSource(await response.json(), scope, receipt)
}
