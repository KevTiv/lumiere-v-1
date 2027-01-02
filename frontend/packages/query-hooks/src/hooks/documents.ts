"use client"


import { stdbBffCommandPost } from "@lumiere/stdb/commands"
/**
 * Documents hooks — Phase 4 of API Gateway Refactor
 *
 * Wraps REST API calls with React Query for the Documents module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 */


import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'

import { apiFetch, fetchQueryList, type QueryRow, type QueryRows, rqBigIntKey } from "../http"
import {
  companyScopedQueryKey,
  companyScopedQueryPath,
  fetchCompanyScopedQueryList,
  useActiveCompanyScope,
} from "../company-query"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { parseRecordId, scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import type {
  AiDocumentProcessingJob,
  AiInsight,
  CreateDocumentParams,
  CreateKnowledgeArticleParams,
  Document,
  DocumentFolder,
  KnowledgeArticle,
  KnowledgeArticleCategory,
} from "@lumiere/stdb/types"

import { decodeOperationDispatch, decodeQueryListResponse } from "@lumiere/api-client"
import { httpResponseError, responseErrorMessage as parseCallErrorDocuments } from "@lumiere/api-client/response-error"

import { dispatchNamedOperation } from "../operation-dispatch"
import { resolveDocumentVersionEffect } from "./document-version-effect"
import { resolveDocumentCreateEffect } from "./document-create-effect"
import { documentCreateCommand, documentFolderCreateCommand, type DocumentFolderCreateInput } from "./document-create-command"
import { resolveDocumentLockEffect } from "./document-lock-effect"
import { documentReadRefresh } from "./document-read-refresh"
import {
  executeOperationWithCanonicalReadback,
  requireResolvedOperationEffect,
  type CanonicalRecordRef,
} from "./operation-effect"
import {
  resolveArticleMemberRemovalEffect,
  resolveKnowledgeCategoryDeleteEffect,
  resolveKnowledgeCategoryUpdateEffect,
  resolveRetentionPurgeScheduleEffect,
} from "./knowledge-action-effect"

// ── Reads ────────────────────────────────────────────────────────────────────

export function useDocuments(
  organizationId: bigint,
  _initialData?: Document[],
) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId)
  return useQuery<Document[]>({
    queryKey: companyScopedQueryKey('documents', organizationId, companyId),
    queryFn: () =>
      fetchCompanyScopedQueryList('documents', companyId, 'Failed to fetch documents'),
    ...documentReadRefresh,
    staleTime: 30_000,
    enabled,
  })
}

/** Agreements contain signed terms. Scope their cache to the acting user and
 * the active company while keeping the documents invalidation prefix. */
export function useAgreementDocuments(organizationId: number, companyId: number, identity: string) {
  return useQuery<Document[]>({
    queryKey: ['documents', rqBigIntKey(BigInt(organizationId)), 'agreements', companyId, identity],
    queryFn: () => fetchQueryList(
      `/api/query/documents?organizationId=${organizationId}&companyId=${companyId}`,
      'Failed to fetch agreement documents',
    ),
    ...documentReadRefresh,
    refetchOnMount: 'always',
    gcTime: 0,
  })
}

export function useKnowledgeArticles(
  organizationId: bigint,
  initialData?: KnowledgeArticle[],
) {
  return useQuery<KnowledgeArticle[]>({
    queryKey: ['knowledge-articles', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/knowledge-articles', 'Failed to fetch knowledge articles'),
    staleTime: 30_000,
    initialData,
  })
}

export function useKnowledgeCategories(
  organizationId: bigint,
  initialData?: KnowledgeArticleCategory[],
) {
  return useQuery<KnowledgeArticleCategory[]>({
    queryKey: ['knowledge-categories', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/knowledge-categories', 'Failed to fetch knowledge categories'),
    staleTime: 30_000,
    initialData,
  })
}

export function useDocumentFolders(
  organizationId: bigint,
  _initialData?: DocumentFolder[],
) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId)
  return useQuery<DocumentFolder[]>({
    queryKey: companyScopedQueryKey('document-folders', organizationId, companyId),
    queryFn: () =>
      fetchCompanyScopedQueryList(
        'document-folders',
        companyId,
        'Failed to fetch document folders',
      ),
    ...documentReadRefresh,
    staleTime: 30_000,
    enabled,
  })
}

export function useAiDocumentProcessingJobs(
  organizationId: bigint,
  initialData?: AiDocumentProcessingJob[],
) {
  return useQuery<AiDocumentProcessingJob[]>({
    queryKey: ['ai-document-processing-jobs', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/ai-document-processing-jobs',
        'Failed to fetch document processing jobs',
      ),
    staleTime: 30_000,
    initialData,
  })
}

/** Same rows as Settings → AI; shared query key keeps cache in sync across the app. */
export function useAiInsightsForOrg(organizationId: bigint, initialData?: AiInsight[]) {
  return useQuery<AiInsight[]>({
    queryKey: ['ai-insights', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/ai-insights', 'Failed to fetch AI insights'),
    staleTime: 30_000,
    initialData,
  })
}

export function useDocumentVersions(organizationId: bigint, _initialData?: QueryRows) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId)
  return useQuery<QueryRows>({
    queryKey: companyScopedQueryKey('document-versions', organizationId, companyId),
    queryFn: () =>
      fetchQueryList(
        companyScopedQueryPath('document-versions', companyId),
        'Failed to fetch document versions',
      ),
    ...documentReadRefresh,
    staleTime: 30_000,
    enabled,
  })
}

export function documentLegalHoldQueryOptions(
  organizationId: bigint,
  companyId: bigint | undefined,
  actorId: string | null | undefined,
  enabled = true,
) {
  return {
    queryKey: ['document-legal-holds', rqBigIntKey(organizationId), companyId?.toString(), actorId] as const,
    queryFn: async (): Promise<QueryRows> => {
      if (companyId === undefined || !actorId) throw new Error("A company and signed-in user are required to check legal holds")
      const response = await apiFetch(`/api/query/document-legal-holds?companyId=${companyId}`)
      if (!response.ok) throw await httpResponseError(response, "Failed to fetch document legal holds")
      const activeDocuments = new Set<bigint>()
      const holdIds = new Set<bigint>()
      return decodeQueryListResponse(await response.json(), (value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid legal hold response")
        const row = value as QueryRow
        const documentId = parseRecordId(row.documentId ?? row.document_id)
        const holdId = parseRecordId(row.id)
        const active = row.isActive ?? row.is_active
        // Never pick a release target by recency or let a malformed key hide an active hold.
        if (
          !documentId || !holdId || typeof active !== "boolean"
          || (row.document_id !== undefined && parseRecordId(row.document_id) !== documentId)
          || (row.is_active !== undefined && row.is_active !== active)
          || holdIds.has(holdId) || (active && activeDocuments.has(documentId))
        ) {
          throw new Error("Legal hold status could not be verified")
        }
        holdIds.add(holdId)
        if (active) activeDocuments.add(documentId)
        return row
      })
    },
    enabled: enabled && organizationId > 0n && companyId !== undefined && companyId > 0n && Boolean(actorId),
    ...documentReadRefresh,
    staleTime: 30_000,
  }
}

export function useDocumentLegalHolds(...scope: Parameters<typeof documentLegalHoldQueryOptions>) {
  return useQuery(documentLegalHoldQueryOptions(...scope))
}

export function useDocumentSignatureRequests(organizationId: bigint, _initialData?: QueryRows) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId)
  return useQuery<QueryRows>({
    queryKey: companyScopedQueryKey('document-signature-requests', organizationId, companyId),
    queryFn: () =>
      fetchQueryList(
        companyScopedQueryPath('document-signature-requests', companyId),
        'Failed to fetch document signature requests',
      ),
    staleTime: 30_000,
    enabled,
  })
}

export function useDocumentExternalRefs(organizationId: bigint, _initialData?: QueryRows) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId)
  return useQuery<QueryRows>({
    queryKey: companyScopedQueryKey('document-external-refs', organizationId, companyId),
    queryFn: () =>
      fetchQueryList(
        companyScopedQueryPath('document-external-refs', companyId),
        'Failed to fetch document external references',
      ),
    staleTime: 30_000,
    enabled,
  })
}

export function useDeletedDocuments(organizationId: bigint, enabled: boolean, scopeKey: string) {
  const { companyId, enabled: companyEnabled } = useActiveCompanyScope(organizationId)
  const queryEnabled = enabled && companyEnabled
  return useQuery<QueryRows>({
    enabled: queryEnabled,
    queryKey: [
      ...companyScopedQueryKey('documents-deleted', organizationId, companyId),
      queryEnabled ? scopeKey : null,
    ],
    gcTime: 0,
    queryFn: () =>
      fetchQueryList(
        companyScopedQueryPath('documents-deleted', companyId),
        'Failed to fetch deleted documents',
      ),
    ...documentReadRefresh,
    staleTime: 0,
  })
}

// ── Mutations ────────────────────────────────────────────────────────────────

export function useCreateDocument(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateDocumentParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = documentCreateCommand(companyId, params)
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create document')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] }),
  })
}

/**
 * `create_document` returns nothing, so this reads `documents` before and after and resolves the
 * created row (new id, same blob url + checksum, same host record). Resolves its `{resource,id}`.
 */
export function useCreateDocumentWithRef(organizationId: bigint, companyId: bigint, options?: { mayDispatch?: () => boolean }) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, CreateDocumentParams>({
    mutationFn: async (params) => {
      const before = await fetchQueryList("/api/query/documents", "Failed to read documents")
      if (options?.mayDispatch && !options.mayDispatch()) throw new Error("Document scope or permissions changed before submission")
      const { urlPath, init } = documentCreateCommand(companyId, params)
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
      const after = await fetchQueryList("/api/query/documents", "Failed to read documents")
      const p = params as { url?: unknown; checksum?: unknown; resModel?: unknown; resId?: unknown }
      let submissionId: string | undefined
      if (params.metadata) {
        try {
          const metadata: unknown = JSON.parse(params.metadata)
          if (metadata !== null && typeof metadata === "object" && "uploadSubmissionId" in metadata && typeof metadata.uploadSubmissionId === "string") submissionId = metadata.uploadSubmissionId
        } catch { /* Unstructured legacy metadata is not a replay receipt. */ }
      }
      const effect = resolveDocumentCreateEffect(before, after, organizationId, {
        url: typeof p.url === "string" ? p.url : "",
        checksum: typeof p.checksum === "string" ? p.checksum : "",
        resModel: typeof p.resModel === "string" ? p.resModel : undefined,
        resId: p.resId == null ? undefined : toScalarU64(p.resId as ScalarId),
        submissionId,
      })
      if (!effect) throw new Error("Document did not read back")
      return effect
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] }),
  })
}

export function useUpdateDocument(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      documentId,
      params,
    }: {
      documentId: bigint | number | string
      params: Record<string, unknown>
    }) => {
      const { urlPath, init } = stdbBffCommandPost("update_document", { documentId: toScalarU64(documentId), params: stdbParamsToJson(params as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update document')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] }),
  })
}

export function useDeleteDocument(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (documentId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("delete_document", { documentId: toScalarU64(documentId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to delete document')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['documents', k] })
      void qc.invalidateQueries({ queryKey: ['documents-deleted', k] })
      void qc.invalidateQueries({ queryKey: ['document-folders', k] })
    },
  })
}

export function useRestoreDocument(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (documentId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("restore_document", { documentId: toScalarU64(documentId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['documents', k] })
      void qc.invalidateQueries({ queryKey: ['documents-deleted', k] })
      void qc.invalidateQueries({ queryKey: ['document-folders', k] })
    },
  })
}

export function useLockDocument(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<
    CanonicalRecordRef,
    Error,
    ScalarId | { documentId: ScalarId; leaseSeconds?: number | null }
  >({
    mutationFn: async (input) => {
      const rawId =
        typeof input === "object" && input !== null && "documentId" in input
          ? input.documentId
          : input
      const leaseSeconds =
        typeof input === "object" && input !== null && "documentId" in input
          ? (input.leaseSeconds ?? null)
          : null
      const documentId = toScalarU64(rawId)
      const { urlPath, init } = stdbBffCommandPost("lock_document", { documentId, leaseSeconds: leaseSeconds == null ? null : Number(leaseSeconds) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
      const rows = await fetchQueryList("/api/query/documents", "Failed to read document")
      const effect = resolveDocumentLockEffect(rows, organizationId, documentId, "locked")
      if (!effect) throw new Error("Document did not read back as locked")
      return effect
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] }),
  })
}

export function useUnlockDocument(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, ScalarId>({
    mutationFn: async (rawId) => {
      const documentId = toScalarU64(rawId)
      const { urlPath, init } = stdbBffCommandPost("unlock_document", { documentId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
      const rows = await fetchQueryList("/api/query/documents", "Failed to read document")
      const effect = resolveDocumentLockEffect(rows, organizationId, documentId, "unlocked")
      if (!effect) throw new Error("Document did not read back as unlocked")
      return effect
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] }),
  })
}

export function useAddDocumentVersion(organizationId: bigint, options?: { mayDispatch?: () => boolean }) {
  const qc = useQueryClient()
  return useMutation<
    CanonicalRecordRef,
    Error,
    { documentId: bigint | number | string; params: Record<string, unknown> }
  >({
    mutationFn: async ({ documentId: rawId, params }) => {
      const documentId = toScalarU64(rawId)
      const url = typeof params.url === "string" ? params.url : ""
      const checksum = typeof params.checksum === "string" ? params.checksum : ""
      const before = await fetchQueryList("/api/query/document-versions", "Failed to read document versions")
      if (options?.mayDispatch && !options.mayDispatch()) throw new Error("Document scope or permissions changed before version submission")
      const { urlPath, init } = stdbBffCommandPost("add_document_version", { documentId, params: stdbParamsToJson(params as object, "AddDocumentVersionParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
      const after = await fetchQueryList("/api/query/document-versions", "Failed to read document versions")
      const effect = resolveDocumentVersionEffect(before, after, organizationId, documentId, { url, checksum })
      if (!effect) throw new Error("Document version did not read back")
      return effect
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] })
      qc.invalidateQueries({ queryKey: ['document-versions', rqBigIntKey(organizationId)] })
    },
  })
}

export function useRecordDocumentView(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (documentId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("record_document_view", { documentId: toScalarU64(documentId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to record document view')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] }),
  })
}

export function useIngestDocumentEvidence(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      companyId,
      documentId,
      objectKey,
      language,
    }: {
      companyId: bigint | number | string
      documentId?: bigint | number | string
      objectKey?: string
      language?: string
    }) => {
      const r = await apiFetch("/api/ai/evidence/ingestion/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: Number(toScalarU64(companyId)),
          ...(documentId !== undefined
            ? { documentId: Number(toScalarU64(documentId)) }
            : {}),
          ...(objectKey ? { objectKey } : {}),
          ...(language ? { language } : {}),
        }),
      })
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] })
      qc.invalidateQueries({ queryKey: ['ai-evidence'] })
    },
  })
}

export function useSetDocumentRetention(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      documentId,
      params,
    }: {
      documentId: bigint | number | string
      params: { classificationId?: bigint; retentionDays?: number }
    }) => {
      const { urlPath, init } = stdbBffCommandPost("set_document_retention", { documentId: toScalarU64(documentId), params: stdbParamsToJson(params as object, "SetDocumentRetentionParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['documents', k] })
      void qc.invalidateQueries({ queryKey: ['documents-deleted', k] })
    },
  })
}

export function usePurgeExpiredDocuments(organizationId: bigint, mayDispatch?: () => boolean) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (documentIds: readonly string[]) => {
      if (mayDispatch && !mayDispatch()) throw new Error("Document scope or permissions changed. Reopen the purge preview.")
      const { urlPath, init } = stdbBffCommandPost("purge_reviewed_expired_documents", { documentIds: documentIds.map(toScalarU64) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['documents', k] })
      void qc.invalidateQueries({ queryKey: ['documents-deleted', k] })
      void qc.invalidateQueries({ queryKey: ['document-folders', k] })
    },
  })
}

export function useScheduleDocumentRetentionPurge(organizationId: bigint, mayDispatch?: () => boolean) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params?: { delaySeconds?: number }) => {
      if (mayDispatch && !mayDispatch()) throw new Error("Document scope or permissions changed. Reopen the purge preview.")
      const k = rqBigIntKey(organizationId)
      const before = await fetchQueryList(
        "/api/query/document-retention-purge-jobs",
        "Failed to read retention purge jobs",
      )
      const beforeIds = new Set(
        before.flatMap((row) => {
          try {
            return [BigInt(String(row.scheduledId))]
          } catch {
            return []
          }
        }),
      )
      const outcome = await executeOperationWithCanonicalReadback({
        resolveBeforeDispatch: false,
        resolveEffect: async () =>
          resolveRetentionPurgeScheduleEffect(
            beforeIds,
            await fetchQueryList(
              "/api/query/document-retention-purge-jobs",
              "Failed to read retention purge jobs",
            ),
            organizationId,
          ),
        dispatch: async () => {
          if (mayDispatch && !mayDispatch()) throw new Error("Document scope or permissions changed. Reopen the purge preview.")
          const { urlPath, init } = stdbBffCommandPost("schedule_document_retention_purge", {
            params: stdbParamsToJson(
              { delaySeconds: params?.delaySeconds ?? 60 } as object,
              "ScheduleDocumentRetentionPurgeParams",
            ),
          })
          return decodeOperationDispatch(
            await apiFetch(urlPath, init),
            "Failed to schedule retention purge",
          )
        },
        afterDispatch: () => {
          void qc.invalidateQueries({ queryKey: ["documents", k] })
          void qc.invalidateQueries({ queryKey: ["documents-deleted", k] })
          void qc.invalidateQueries({ queryKey: ["document-retention-purge-jobs", k] })
        },
        readbackAttempts: 6,
        readbackDelayMs: 150,
      })
      return requireResolvedOperationEffect(outcome)
    },
  })
}

export function useApplyDocumentLegalHold(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      documentId,
      reason,
    }: {
      documentId: bigint | number | string
      reason: string
    }) => {
      const { urlPath, init } = stdbBffCommandPost("apply_document_legal_hold", { documentId: toScalarU64(documentId), params: stdbParamsToJson({ reason, metadata: undefined } as object, "ApplyDocumentLegalHoldParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['documents', k] })
      void qc.invalidateQueries({ queryKey: ['document-legal-holds', k] })
    },
  })
}

export function useReleaseDocumentLegalHold(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      holdId,
      metadata,
    }: {
      holdId: bigint | number | string
      metadata?: string
    }) => {
      await dispatchNamedOperation(
        "release_document_legal_hold",
        { holdId: toScalarU64(holdId), params: stdbParamsToJson({ metadata } as object, "ReleaseDocumentLegalHoldParams") },
        "Failed to release legal hold",
      )
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['documents', k] })
      void qc.invalidateQueries({ queryKey: ['document-legal-holds', k] })
    },
  })
}

export function useUpdateDocumentPresence(_organizationId: bigint) {
  return useMutation({
    mutationFn: async ({
      documentId,
      userName,
    }: {
      documentId: bigint | number | string
      userName: string
    }) => {
      const { urlPath, init } = stdbBffCommandPost("update_document_presence", { documentId: toScalarU64(documentId), userName: userName })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
  })
}

export function useCreateDocumentSignatureRequest(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      documentId,
      params,
    }: {
      documentId: bigint | number | string
      params: {
        provider: string
        externalEnvelopeId: string
        signersJson?: string
        metadata?: string
      }
    }) => {
      const { urlPath, init } = stdbBffCommandPost("create_document_signature_request", { documentId: toScalarU64(documentId), params: stdbParamsToJson(params as object, "CreateDocumentSignatureRequestParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', rqBigIntKey(organizationId)] }),
  })
}

export function useCreateDocumentFolder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, DocumentFolderCreateInput>({
    mutationFn: async (params) => {
      const { urlPath, init } = documentFolderCreateCommand(params)
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create document folder')
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['document-folders', rqBigIntKey(organizationId)] }),
  })
}

export function useUpdateDocumentFolder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      folderId,
      params,
    }: {
      folderId: ScalarId
      params: Record<string, unknown>
    }) => {
      const { urlPath, init } = stdbBffCommandPost("update_document_folder", { folderId: toScalarU64(folderId), params: stdbParamsToJson(params, "UpdateDocumentFolderParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['document-folders', rqBigIntKey(organizationId)] }),
  })
}

export function useDeleteDocumentFolder(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (folderId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_document_folder", { folderId: toScalarU64(folderId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['document-folders', rqBigIntKey(organizationId)] }),
  })
}

export function useCreateKnowledgeArticle(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateKnowledgeArticleParams>({
    mutationFn: async (params) => {
      const payload = {
        ...params,
        ...(params.companyId == null && companyId != null ? { companyId } : {}),
      }
      const { urlPath, init } = stdbBffCommandPost("create_knowledge_article", { params: stdbParamsToJson(payload as object, "CreateKnowledgeArticleParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create knowledge article')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useUpdateKnowledgeArticle(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      articleId,
      params,
    }: {
      articleId: bigint | number | string
      params: Record<string, unknown>
    }) => {
      const payload = {
        ...params,
        ...(params['companyId'] == null && companyId != null ? { companyId } : {}),
      }
      const { urlPath, init } = stdbBffCommandPost("update_knowledge_article", { articleId: toScalarU64(articleId), params: stdbParamsToJson(payload as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update knowledge article')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useDeleteKnowledgeArticle(organizationId: bigint, _companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (articleId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("delete_knowledge_article", { articleId: toScalarU64(articleId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to delete knowledge article')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useLockKnowledgeArticle(organizationId: bigint, _companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (articleId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("lock_knowledge_article", { articleId: toScalarU64(articleId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to lock knowledge article')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useUnlockKnowledgeArticle(organizationId: bigint, _companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (articleId: bigint | number | string) => {
      const { urlPath, init } = stdbBffCommandPost("unlock_knowledge_article", { articleId: toScalarU64(articleId) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to unlock knowledge article')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useSetArticlePublished(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      articleId,
      params,
    }: {
      articleId: bigint | number | string
      params: Record<string, unknown>
    }) => {
      const payload = {
        ...params,
        ...(params['companyId'] == null && companyId != null ? { companyId } : {}),
      }
      const { urlPath, init } = stdbBffCommandPost("set_article_published", { articleId: toScalarU64(articleId), params: stdbParamsToJson(payload as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update article publication state')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useAddArticleMember(organizationId: bigint, _companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      articleId,
      member,
    }: {
      articleId: bigint | number | string
      member: string
    }) => {
      const { urlPath, init } = stdbBffCommandPost("add_article_member", { articleId: toScalarU64(articleId), member: member })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to add article member')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useRemoveArticleMember(organizationId: bigint, _companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      articleId,
      member,
    }: {
      articleId: bigint | number | string
      member: string
    }) => {
      const id = toScalarU64(articleId)
      const k = rqBigIntKey(organizationId)
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveArticleMemberRemovalEffect(
            await fetchQueryList("/api/query/knowledge-articles", "Failed to read knowledge article"),
            organizationId,
            id,
            member,
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost("remove_article_member", {
            articleId: id,
            member,
          })
          return decodeOperationDispatch(await apiFetch(urlPath, init), "Failed to remove article member")
        },
        afterDispatch: () => {
          void qc.invalidateQueries({ queryKey: ["knowledge-categories", k] })
          void qc.invalidateQueries({ queryKey: ["knowledge-articles", k] })
        },
        readbackAttempts: 6,
        readbackDelayMs: 150,
      })
      return requireResolvedOperationEffect(outcome)
    },
  })
}

export function useCreateKnowledgeCategory(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const payload = {
        ...params,
        ...(params['companyId'] == null && companyId != null ? { companyId } : {}),
      }
      const { urlPath, init } = stdbBffCommandPost("create_knowledge_category", { params: stdbParamsToJson(payload as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create knowledge category')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['knowledge-categories', k] })
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', k] })
    },
  })
}

export function useUpdateKnowledgeCategory(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      categoryId,
      params,
    }: {
      categoryId: bigint | number | string
      params: Record<string, unknown>
    }) => {
      const payload = {
        ...params,
        ...(params['companyId'] == null && companyId != null ? { companyId } : {}),
      }
      const id = toScalarU64(categoryId)
      const k = rqBigIntKey(organizationId)
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveKnowledgeCategoryUpdateEffect(
            await fetchQueryList("/api/query/knowledge-categories", "Failed to read knowledge category"),
            organizationId,
            id,
            payload,
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost("update_knowledge_category", {
            categoryId: id,
            params: stdbParamsToJson(payload as object),
          })
          return decodeOperationDispatch(await apiFetch(urlPath, init), "Failed to update knowledge category")
        },
        afterDispatch: () => {
          void qc.invalidateQueries({ queryKey: ["knowledge-categories", k] })
          void qc.invalidateQueries({ queryKey: ["knowledge-articles", k] })
        },
        readbackAttempts: 6,
        readbackDelayMs: 150,
      })
      return requireResolvedOperationEffect(outcome)
    },
  })
}

export function useDeleteKnowledgeCategory(organizationId: bigint, _companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (categoryId: bigint | number | string) => {
      const id = toScalarU64(categoryId)
      const k = rqBigIntKey(organizationId)
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveKnowledgeCategoryDeleteEffect(
            await fetchQueryList("/api/query/knowledge-categories", "Failed to read knowledge categories"),
            organizationId,
            id,
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost("delete_knowledge_category", { categoryId: id })
          return decodeOperationDispatch(await apiFetch(urlPath, init), "Failed to delete knowledge category")
        },
        afterDispatch: () => {
          void qc.invalidateQueries({ queryKey: ["knowledge-categories", k] })
          void qc.invalidateQueries({ queryKey: ["knowledge-articles", k] })
        },
        readbackAttempts: 6,
        readbackDelayMs: 150,
      })
      return requireResolvedOperationEffect(outcome)
    },
  })
}

function useImportKnowledgeCategoryCsv(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_knowledge_category_csv", { csvData: csvData })
      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorDocuments(res))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', rqBigIntKey(organizationId)] }),
  })
}

function useImportKnowledgeArticleCsv(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_knowledge_article_csv", { csvData: csvData })
      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorDocuments(res))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['knowledge-articles', rqBigIntKey(organizationId)] }),
  })
}

/** Knowledge base CSV import mutations (org-scoped reducers). */
export function useDocumentsCsvImportMutations(organizationId: bigint) {
  return {
    importKnowledgeCategory: useImportKnowledgeCategoryCsv(organizationId),
    importKnowledgeArticle: useImportKnowledgeArticleCsv(organizationId),
  }
}

function companyIdArg(row: Record<string, unknown>): number | null {
  const v = row.companyId
  if (v == null || v === '') return null
  const n = typeof v === 'bigint' ? Number(v) : Number(v)
  return Number.isFinite(n) ? n : null
}

function rowId(row: Record<string, unknown>): number {
  const v = row.id
  const n = typeof v === 'bigint' ? Number(v) : Number(v)
  if (!Number.isFinite(n)) throw new Error('Invalid row id')
  return n
}

export function useCreateDocumentProcessingJob(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (params: Record<string, unknown>) => {
      const documentType = String(params.documentType ?? "").trim()
      const jobType = String(params.jobType ?? "").trim()
      if (!documentType) throw new Error("documentType is required")
      if (!jobType) throw new Error("jobType is required")

      const aiRaw = params.aiAgentId
      let aiAgentId: bigint | null = null
      if (aiRaw != null && String(aiRaw).trim() !== "") {
        const n = BigInt(String(aiRaw).trim())
        if (n <= 0n) throw new Error("AI agent id must be a positive integer")
        aiAgentId = n
      }
      const { urlPath, init } = stdbBffCommandPost("create_document_processing_job", { companyId: companyId, params: stdbParamsToJson({
          document_type: documentType,
          job_type: jobType,
          ai_agent_id: aiAgentId,
          input_data:
            typeof params.inputData === "string" && params.inputData.trim() !== ""
              ? params.inputData.trim()
              : null,
          metadata:
            typeof params.metadata === "string" && params.metadata.trim() !== ""
              ? params.metadata.trim()
              : null,
        } as object) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['ai-document-processing-jobs', rqBigIntKey(organizationId)] }),
  })
}

export function useCompleteDocumentProcessingJob(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      row,
      extractedData,
      modelUsed,
      confidenceScore,
      tokensUsed,
      cost,
      errorMessage,
    }: {
      row: Record<string, unknown>
      extractedData: string | null
      modelUsed: string | null
      confidenceScore: number | null
      tokensUsed: number | null
      cost: number | null
      errorMessage: string | null
    }) => {
      const jobId = rowId(row)
      const params: Record<string, unknown> = {
        extractedData,
        modelUsed,
        confidenceScore,
        tokensUsed,
        cost,
        errorMessage,
      }
      const { urlPath, init } = stdbBffCommandPost("complete_document_processing_job", { companyId: companyIdArg(row), jobId: jobId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['ai-document-processing-jobs', rqBigIntKey(organizationId)] }),
  })
}

export function useApproveDocumentProcessingJob(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (row: Record<string, unknown>) => {
      const jobId = rowId(row)
      const { urlPath, init } = stdbBffCommandPost("approve_document_processing_job", { companyId: companyIdArg(row), jobId: jobId })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['ai-document-processing-jobs', rqBigIntKey(organizationId)] }),
  })
}

export function useAcknowledgeInsight(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      row,
      actionTaken,
    }: {
      row: Record<string, unknown>
      actionTaken: string | null
    }) => {
      const insightId = rowId(row)
      const { urlPath, init } = stdbBffCommandPost("acknowledge_insight", { companyId: companyIdArg(row), insightId: insightId, actionTaken: actionTaken })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorDocuments(r))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['ai-insights', rqBigIntKey(organizationId)] }),
  })
}

export type DocumentsCsvImportMutations = ReturnType<typeof useDocumentsCsvImportMutations>

// ── Types (re-exported so client components import from one place) ────────────
export type {
  AiDocumentProcessingJob,
  AiInsight,
  CreateDocumentParams,
  CreateKnowledgeArticleParams,
  Document,
  DocumentFolder,
  KnowledgeArticle,
  KnowledgeArticleCategory,
} from '@lumiere/stdb/types'
