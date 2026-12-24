import {
  documentImportSource,
  type DocumentImportSource,
} from "./document-import-source"
import type { DocumentViewerScope } from "./document-viewer"
import type { ReviewDetail } from "./import-review-model"

type Reference = ReviewDetail["items"][number]["source"]["source"]
type SourceChoice = Omit<DocumentImportSource, "current">
type RequiredSource = {
  key: string
  file: string
  choices: SourceChoice[]
}

function sourceKey(file: string, checksum: string) {
  return JSON.stringify([file, checksum])
}

/** Keep copies with identical bytes distinct. The reviewer selects an exact version. */
export function reviewedSources(
  scope: DocumentViewerScope,
  references: Reference[],
  documents: readonly unknown[],
): RequiredSource[] {
  const sources = new Map<string, RequiredSource>()
  for (const { file, sha256, sheet, rowBasis } of references) {
    if (
      !/\.csv$/i.test(file) ||
      (sheet !== undefined && sheet !== "CSV") ||
      rowBasis === "import_row"
    )
      return []
    const key = sourceKey(file, sha256)
    if (!sources.has(key)) sources.set(key, { key, file, choices: [] })
  }
  for (const row of documents) {
    if (!row || typeof row !== "object" || !("id" in row)) continue
    const name =
      "fileName" in row
        ? row.fileName
        : "file_name" in row
          ? row.file_name
          : null
    if (typeof name !== "string") continue
    const source = documentImportSource(scope, String(row.id), row)
    if (!source) continue
    const { documentId, versionId, checksum } = source
    sources
      .get(sourceKey(name, checksum))
      ?.choices.push({ documentId, versionId, checksum })
  }
  return [...sources.values()]
}

export function connectionTaskId(
  data: unknown,
  companyId: number,
  reviewId: string,
): string | null {
  return data &&
    typeof data === "object" &&
    "companyId" in data &&
    data.companyId === companyId &&
    "reviewId" in data &&
    data.reviewId === reviewId &&
    "taskId" in data &&
    typeof data.taskId === "string" &&
    /^[a-f0-9]{32}$/.test(data.taskId)
    ? data.taskId
    : null
}
