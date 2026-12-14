import { parseRecordId, parseStrictU64 } from "@lumiere/erp-shared/u64"

import { AmbiguousOperationEffectError, type CanonicalRecordRef } from "./operation-effect"

export type FormConfigEffectProjection = {
  readonly id?: unknown
  readonly organizationId?: unknown
  readonly organization_id?: unknown
  readonly moduleId?: unknown
  readonly module_id?: unknown
  readonly formId?: unknown
  readonly form_id?: unknown
  readonly isActive?: unknown
  readonly is_active?: unknown
  readonly configVersion?: unknown
  readonly config_version?: unknown
}

export type ImportJobEffectProjection = {
  readonly id?: unknown
  readonly organizationId?: unknown
  readonly organization_id?: unknown
  readonly tableName?: unknown
  readonly table_name?: unknown
  readonly status?: unknown
  readonly metadata?: unknown
}

export interface ImportJobRecordRef {
  resource: "import-jobs"
  id: string
  href: string
}

/** Exact form configuration identity: (organization, module, form). */
function exactFormConfig(
  rows: readonly FormConfigEffectProjection[],
  organizationId: bigint,
  moduleId: string,
  formId: string,
): FormConfigEffectProjection | null {
  const matches = rows.filter(
    (row) =>
      parseStrictU64(row.organizationId ?? row.organization_id) === organizationId &&
      (row.moduleId ?? row.module_id) === moduleId &&
      (row.formId ?? row.form_id) === formId,
  )
  if (matches.length > 1) {
    throw new AmbiguousOperationEffectError(`Expected one form configuration, found ${matches.length}`)
  }
  return matches[0] ?? null
}

function publishedVersion(row: FormConfigEffectProjection): number {
  const version = parseStrictU64(row.configVersion ?? row.config_version)
  if (version == null || version === 0n || version > 0xffff_ffffn) {
    throw new Error("Invalid published form version")
  }
  return Number(version)
}

/** The published version of a form before a publish, or null when it does not exist yet. */
export function formConfigVersion(
  rows: readonly FormConfigEffectProjection[],
  organizationId: bigint,
  moduleId: string,
  formId: string,
): number | null {
  const row = exactFormConfig(rows, organizationId, moduleId, formId)
  return row ? publishedVersion(row) : null
}

/**
 * COV-22: a publish is proven when the exact (module, form) reads back active at
 * exactly the next config_version (1 for a first publish).
 */
export function resolveFormPublishEffect(
  rows: readonly FormConfigEffectProjection[],
  organizationId: bigint,
  moduleId: string,
  formId: string,
  priorVersion: number | null,
): CanonicalRecordRef | null {
  const row = exactFormConfig(rows, organizationId, moduleId, formId)
  if (!row) return null
  if ((row.isActive ?? row.is_active) !== true) return null
  if (publishedVersion(row) !== (priorVersion ?? 0) + 1) return null
  const id = parseStrictU64(row.id)
  return id ? { resource: "form-configs", id: id.toString() } : null
}

/** Lowercase hex SHA-256 of the exact UTF-8 text sent to the import reducer. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function jobSha256(metadata: unknown): string | null {
  const raw = metadata && typeof metadata === "object" && "some" in metadata && Object.keys(metadata).length === 1
    ? metadata.some
    : metadata
  if (typeof raw !== "string") return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && "sha256" in parsed) {
      const value = (parsed as { sha256?: unknown }).sha256
      return typeof value === "string" ? value : null
    }
  } catch {
    return null
  }
  return null
}

function importJobRef(id: bigint): ImportJobRecordRef {
  return { resource: "import-jobs", id: id.toString(), href: `/settings/import-jobs/${id}` }
}

/**
 * Legacy imports can accept identical files more than once. Only a new,
 * unambiguous job can belong to this dispatch. Include rejected rows in the
 * comparison so a failed submission cannot select a concurrent success.
 */
export function resolveAssistantImportJob(
  before: readonly ImportJobEffectProjection[],
  after: readonly ImportJobEffectProjection[],
  organizationId: bigint,
  tableName: string,
  sha256: string,
): (ImportJobRecordRef & { status: "success" | "partial" | "failed" }) | null {
  const previous = new Set(before.map((job) => parseRecordId(job.id)))
  if (previous.has(undefined) || !/^[a-f0-9]{64}$/.test(sha256)) return null
  // The job history is bounded. If its whole window rolled over, another
  // submission of the same file may be the only one still visible.
  if (previous.size && !after.some((job) => previous.has(parseRecordId(job.id)))) return null
  const candidates = after.filter((job) =>
    !previous.has(parseRecordId(job.id)) &&
    parseRecordId(job.organizationId ?? job.organization_id) === organizationId &&
    (job.tableName ?? job.table_name) === tableName,
  )
  let match: ImportJobEffectProjection | undefined
  for (const job of candidates) {
    const digest = jobSha256(job.metadata)
    if (!digest || !/^[a-f0-9]{64}$/.test(digest)) return null
    if (digest !== sha256) continue
    if (match) return null
    match = job
  }
  const id = parseRecordId(match?.id)
  const status = match?.status
  if (!id || (status !== "success" && status !== "partial" && status !== "failed")) return null
  return { ...importJobRef(id), status }
}

/**
 * COV-22: an import commit is proven by the job stamped with the file's SHA-256
 * for this entity. Jobs that imported nothing (`failed`) are not a commit.
 */
export function resolveImportCommitEffect(
  jobs: readonly ImportJobEffectProjection[],
  organizationId: bigint,
  tableName: string,
  sha256: string,
): ImportJobRecordRef | null {
  const matches = jobs.filter(
    (job) =>
      parseStrictU64(job.organizationId ?? job.organization_id) === organizationId &&
      (job.tableName ?? job.table_name) === tableName &&
      (job.status === "success" || job.status === "partial") &&
      jobSha256(job.metadata) === sha256,
  )
  if (matches.length > 1) {
    throw new AmbiguousOperationEffectError(`Expected one import job, found ${matches.length}`)
  }
  const id = parseRecordId(matches[0]?.id)
  return id ? importJobRef(id) : null
}
