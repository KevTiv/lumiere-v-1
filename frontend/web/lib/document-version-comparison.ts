import {
  DocumentCsvError,
  DocumentViewerError,
  decodeDocumentCsv,
  documentPreview,
  documentPreviewKind,
  readDocumentOfficePreview,
  readDocumentPdfText,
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
  csvRows?: string[][]
  pdfText?: string | null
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
  comparePdf: boolean,
): Promise<ComparisonSide> {
  const kind = documentPreviewKind(source.mimeType)
  if (kind === "xlsx" || kind === "docx") {
    const preview = await readDocumentOfficePreview(source, scope, fetcher, signal)
    return { source, preview }
  }
  const { bytes, blob } = await readDocumentViewerFile(source, fetcher, signal)
  if (kind === "csv") {
    const text = decodeDocumentCsv(bytes).input
    // Keep literal lines available even when quoting or delimiter detection
    // makes positional cell comparison unreliable.
    const side: ComparisonSide = { source, preview: { kind: "text", text } }
    try {
      const parsed = documentPreview(source.mimeType, bytes)
      if (parsed.kind === "csv" && parsed.diagnostics.length === 0)
        side.csvRows = parsed.rows
    } catch (error) {
      if (!(error instanceof DocumentCsvError)) throw error
    }
    return side
  }
  const preview = documentPreview(source.mimeType, bytes)
  if (preview.kind === "csv") throw new DocumentViewerError("invalid")
  return {
    source,
    preview,
    pdfText: comparePdf
      ? await readDocumentPdfText(source, scope, fetcher, signal)
      : undefined,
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
  const comparePdf =
    before.checksum !== after.checksum &&
    before.mimeType === "application/pdf" &&
    after.mimeType === "application/pdf"
  const [left, right] = await Promise.all([
    readSide(before, scope, fetcher, signal, comparePdf),
    readSide(after, scope, fetcher, signal, comparePdf),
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
function changeGroups(before: string, after: string): LineChange[][] | null {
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

  const groups: LineChange[][] = []
  let changes: LineChange[] = []
  let i = 0
  let j = 0
  while (i < left.length || j < right.length) {
    const cell = i * width + j
    if (left[i] === right[j]) {
      if (changes.length) groups.push(changes)
      changes = []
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
  if (changes.length) groups.push(changes)
  return groups
}

export function changedLines(before: string, after: string): LineChange[] | null {
  return changeGroups(before, after)?.flat() ?? null
}

type ComparedValue = { before?: string; after?: string }
export type PassageChange = ComparedValue & { earlierLine?: number; laterLine?: number }
export type CellChange = ComparedValue & { sheet: string; row: number; column: number }

function extractedText(side: ComparisonSide): string | null {
  if (side.preview.kind === "pdf") return side.pdfText ?? null
  if (side.preview.kind !== "docx" || side.preview.truncated) return null
  const lines = side.preview.blocks.flatMap((block) =>
    block.kind === "paragraph" ? [block.text] : block.rows.map((row) => row.join("\t")),
  )
  return lines.join("\n")
}

/** Pair neighboring replacements for the same word highlighting as ERP records.
 * Matched lines end a group so separated additions and removals stay distinct.
 */
export function changedPassages(before: ComparisonSide, after: ComparisonSide) {
  const left = extractedText(before)
  const right = extractedText(after)
  if (left === null || right === null) return null
  const groups = changeGroups(left, right)
  if (!groups) return null
  const changes: PassageChange[] = []
  for (const group of groups) {
    const removed = group.filter((entry) => entry.kind === "removed")
    const added = group.filter((entry) => entry.kind === "added")
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      changes.push({
        before: removed[i]?.text,
        earlierLine: removed[i]?.line,
        after: added[i]?.text,
        laterLine: added[i]?.line,
      })
    }
  }
  return changes
}

function sheets(side: ComparisonSide) {
  if (side.preview.kind === "xlsx") return side.preview.sheets
  if (side.csvRows) return [{ name: "", rows: side.csvRows, truncated: false }]
  return null
}

/** Compare saved values by sheet name and physical cell address. Reordered
 * worksheets do not cause false edits. Clipped values are never compared.
 */
export function changedCells(before: ComparisonSide, after: ComparisonSide) {
  const left = sheets(before)
  const right = sheets(after)
  if (!left || !right || before.preview.kind !== after.preview.kind) return null
  const earlier = new Map(left.map((sheet) => [sheet.name, sheet]))
  const later = new Map(right.map((sheet) => [sheet.name, sheet]))
  if (earlier.size !== left.length || later.size !== right.length) return null
  const changes: CellChange[] = []
  const addedSheets: string[] = []
  const removedSheets: string[] = []
  const skippedSheets: string[] = []
  let count = 0
  let characters = 0
  for (const name of new Set([...earlier.keys(), ...later.keys()])) {
    const a = earlier.get(name)
    const b = later.get(name)
    if (!a) addedSheets.push(name)
    if (!b) removedSheets.push(name)
    if (a?.truncated || b?.truncated) {
      skippedSheets.push(name)
      continue
    }
    const rows = Math.max(a?.rows.length ?? 0, b?.rows.length ?? 0)
    for (let row = 0; row < rows; row++) {
      const first = a?.rows[row] ?? []
      const second = b?.rows[row] ?? []
      for (let column = 0; column < Math.max(first.length, second.length); column++) {
        const oldValue = first[column]
        const newValue = second[column]
        if (oldValue === newValue || (!oldValue && !newValue)) continue
        count++
        characters += (oldValue?.length ?? 0) + (newValue?.length ?? 0)
        if (changes.length < 200 && characters <= 200_000) {
          changes.push({ sheet: name, row, column, before: oldValue, after: newValue })
        }
      }
    }
  }
  return { changes, count, addedSheets, removedSheets, skippedSheets }
}
