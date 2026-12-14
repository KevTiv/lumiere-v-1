import {
  DocumentViewerError,
  decodeDocumentCsv,
  documentPreview,
  documentPreviewKind,
  readDocumentOfficePreview,
  readDocumentViewerFile,
  readDocumentViewerManifest,
  type DocumentPreview,
  type DocumentViewerFetch,
  type DocumentViewerScope,
  type DocumentViewerSource,
} from "./document-viewer"

export type VersionChoice = DocumentViewerSource & {
  versionId: string
  versionNumber: number
}

export type ComparisonSide = {
  source: VersionChoice
  preview: Exclude<DocumentPreview, { kind: "csv" }>
  blob?: Blob
}

export type VersionPair = { beforeVersionId?: string; afterVersionId?: string }

export type VersionComparison = {
  name: string
  versions: VersionChoice[]
  before: ComparisonSide
  after: ComparisonSide
}

async function readSide(
  source: VersionChoice,
  scope: DocumentViewerScope,
  fetcher: DocumentViewerFetch,
  signal: AbortSignal,
): Promise<ComparisonSide> {
  const kind = documentPreviewKind(source.mimeType)
  if (kind === "xlsx" || kind === "docx") {
    const preview = await readDocumentOfficePreview(source, scope, fetcher, signal)
    return { source, preview }
  }
  const { bytes, blob } = await readDocumentViewerFile(source, fetcher, signal)
  // Compare physical CSV lines literally. Inferring record keys from column positions
  // would misidentify changes when the supplier reorders its rows.
  if (kind === "csv") {
    return { source, preview: { kind: "text", text: decodeDocumentCsv(bytes).input } }
  }
  const preview = documentPreview(source.mimeType, bytes)
  if (preview.kind === "csv") throw new DocumentViewerError("invalid")
  return {
    source,
    preview,
    blob: preview.kind === "pdf" || preview.kind === "image" ? blob : undefined,
  }
}

/** Resolve both exact versions in one fresh, scoped manifest. Never use cached table rows. */
export async function readDocumentVersionComparison({
  scope,
  documentId,
  beforeVersionId,
  afterVersionId,
  fetcher,
  signal,
}: VersionPair & {
  scope: DocumentViewerScope
  documentId: string
  fetcher: DocumentViewerFetch
  signal: AbortSignal
}): Promise<VersionComparison> {
  const manifest = await readDocumentViewerManifest({
    scope,
    documentId,
    includeVersions: true,
    fetcher,
    signal,
  })
  const versions = manifest.versions.filter(
    (source): source is VersionChoice =>
      source.versionNumber !== undefined && source.versionId !== undefined,
  )
  if (new Set(versions.map((v) => v.versionNumber)).size !== versions.length)
    throw new DocumentViewerError("integrity")
  const after =
    afterVersionId === undefined
      ? versions.find((v) => v.isCurrent)
      : versions.find((v) => v.versionId === afterVersionId)
  if (!after) throw new DocumentViewerError("unavailable")
  const before =
    beforeVersionId === undefined
      ? versions.find((v) => v.versionNumber < after.versionNumber)
      : versions.find((v) => v.versionId === beforeVersionId)
  if (!before || before.versionNumber >= after.versionNumber)
    throw new DocumentViewerError("unavailable")
  const [left, right] = await Promise.all([
    readSide(before, scope, fetcher, signal),
    readSide(after, scope, fetcher, signal),
  ])
  signal.throwIfAborted()
  return { name: manifest.name, versions, before: left, after: right }
}

export type LineChange = {
  kind: "added" | "removed"
  line: number
  text: string
}

/** A bounded longest common subsequence keeps insertions from shifting the entire diff.
 * Return null for oversized comparisons so the UI can offer both paged originals.
 */
export function changedLines(before: string, after: string): LineChange[] | null {
  const limit = 1_000
  if (before.length + after.length > 200_000) return null
  const left = before ? before.split(/\r\n?|\n/, limit + 1) : []
  const right = after ? after.split(/\r\n?|\n/, limit + 1) : []
  if (left.length > limit || right.length > limit) return null

  const width = right.length + 1
  const lengths = new Uint16Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      const cell = i * width + j
      lengths[cell] =
        left[i] === right[j]
          ? 1 + lengths[cell + width + 1]
          : Math.max(lengths[cell + width], lengths[cell + 1])
    }
  }

  const changes: LineChange[] = []
  let i = 0
  let j = 0
  while (i < left.length || j < right.length) {
    const cell = i * width + j
    if (left[i] === right[j]) {
      i++
      j++
    } else if (
      j === right.length ||
      (i < left.length && lengths[cell + width] >= lengths[cell + 1])
    ) {
      changes.push({ kind: "removed", line: i + 1, text: left[i] })
      i++
    } else {
      changes.push({ kind: "added", line: j + 1, text: right[j] })
      j++
    }
  }
  return changes
}
