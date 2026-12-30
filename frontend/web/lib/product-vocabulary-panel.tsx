"use client"

import { useId, useRef, useState } from "react"
import { BookOpen } from "lucide-react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { useProducts } from "@lumiere/query-hooks/hooks/inventory"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import type { SettingsExtraSection } from "@lumiere/ui"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { apiFetch } from "./api-fetch"
import type { ReviewSource } from "./import-review-model"
import {
  type DictionaryScope,
  type ProductVocabulary,
  type VocabularyChange,
  VocabularyRequestError,
  findProductTerm,
  prepareVocabularyDraft,
  productTermKey,
  publishProductTerm,
} from "./product-vocabulary"
import { useCompanyHandoff } from "./use-company-handoff"
import { useProductVocabulary, useVocabularyAdmin } from "./use-product-vocabulary"
import {
  useVocabularyHistory,
  VocabularyHistory,
  VocabularyImpact,
  VocabularyRestorePreview,
  type VocabularyEdit,
} from "./product-vocabulary-history"

export function useVocabularySections(organizationId?: number): SettingsExtraSection[] {
  const { t } = useTranslation()
  const enabled = useVocabularyAdmin()
  if (!enabled || !organizationId) return []
  return [
    {
      id: "vocabulary",
      groupId: "data",
      title: t("productVocabulary.title"),
      description: t("productVocabulary.description"),
      icon: BookOpen,
      content: <ScopedVocabulary organizationId={organizationId} />,
    },
  ]
}

export function ReviewVocabulary({
  source,
  organizationId,
  companyId,
}: {
  source: ReviewSource
  organizationId: number
  companyId: number
}) {
  const { t } = useTranslation()
  const enabled = useVocabularyAdmin()
  const [open, setOpen] = useState(false)
  const term = source.fields.find((field) => field.key === "product_label")?.sourceValue
  const evidence = source.productVocabulary
  return (
    <div className="space-y-2 text-sm">
      {evidence && (
        <p>
          {t("productVocabulary.evidence", {
            product: evidence.productId,
            revision: evidence.revision,
          })}
        </p>
      )}
      {enabled && term?.trim() && (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t("productVocabulary.remember")}
          </Button>
          {open && (
            <ScopedVocabulary
              organizationId={organizationId}
              companyId={companyId}
              initialTerm={term}
            />
          )}
        </>
      )}
    </div>
  )
}

function ScopedVocabulary({
  organizationId,
  companyId: expected,
  initialTerm,
}: {
  organizationId: number
  companyId?: number
  initialTerm?: string
}) {
  const { t } = useTranslation()
  const companyId = useOperatingCompanyId(organizationId)
  const session = useErpSession()
  const switching = useCompanyHandoff()
  const enabled = useVocabularyAdmin()
  if (
    !enabled ||
    !session.identity ||
    session.organizationId !== organizationId ||
    !companyId ||
    switching ||
    !session.activeCompanyReady ||
    (expected != null && companyId !== expected)
  )
    return <p role="status">{t("settings.importReview.companyRequired")}</p>
  const scope = { companyId, organizationId, identity: session.identity }
  return <VocabularyPanel key={JSON.stringify(scope)} scope={scope} initialTerm={initialTerm} />
}

function VocabularyPanel({ scope, initialTerm }: { scope: DictionaryScope; initialTerm?: string }) {
  const { t } = useTranslation()
  const query = useProductVocabulary(scope)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  async function save(change: VocabularyChange) {
    setBusy(true)
    setMessage("")
    try {
      await publishProductTerm(apiFetch, scope, change)
      setMessage(t("productVocabulary.saved"))
    } catch (error) {
      setMessage(
        error instanceof VocabularyRequestError && error.status === 409
          ? t("productVocabulary.conflict")
          : t("productVocabulary.unverified"),
      )
    } finally {
      await query.refetch()
      setBusy(false)
    }
  }
  return (
    <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <p>{t("productVocabulary.description")}</p>
      {message && <p role="status">{message}</p>}
      {query.isError ? (
        <p role="alert">{t("productVocabulary.unavailable")}</p>
      ) : query.data ? (
        <VocabularyForm
          key={query.data.revision}
          scope={scope}
          data={query.data}
          initialTerm={initialTerm}
          busy={busy || query.isFetching}
          save={save}
          recheck={async () => {
            setMessage("")
            const latest = await query.refetch()
            if (latest.isError) return false
            if (latest.data?.revision !== query.data?.revision) {
              setMessage(t("productVocabulary.conflict"))
              return false
            }
            return true
          }}
        />
      ) : (
        <p role="status">{t("common.loading")}</p>
      )}
      <Button
        size="sm"
        type="button"
        variant="outline"
        disabled={busy || query.isFetching}
        onClick={() => {
          setMessage("")
          void query.refetch()
        }}
      >
        {t("productVocabulary.refresh")}
      </Button>
    </section>
  )
}

function VocabularyForm({
  scope,
  data,
  initialTerm,
  busy: pending,
  save,
  recheck,
}: {
  scope: DictionaryScope
  data: ProductVocabulary
  initialTerm?: string
  busy: boolean
  save: (change: VocabularyChange) => Promise<void>
  recheck: () => Promise<boolean>
}) {
  const { t } = useTranslation()
  const uid = useId()
  const products = useProducts(BigInt(data.organizationId))
  const [term, setTerm] = useState(initialTerm ?? "")
  const [productId, setProductId] = useState("")
  const [reason, setReason] = useState("")
  const [search, setSearch] = useState("")
  const current = findProductTerm(data.entries, term)
  const [historyOpen, setHistoryOpen] = useState(false)
  const history = useVocabularyHistory(
    scope,
    data,
    initialTerm == null && (!!current || historyOpen),
  )
  const reasonInput = useRef<HTMLInputElement>(null)
  const [checking, setChecking] = useState(false)
  const [restoreRevision, setRestoreRevision] = useState<number>()
  const busy = pending || checking
  const restore =
    restoreRevision == null
      ? undefined
      : history.data?.pages
          .flatMap((page) => page.changes)
          .find((edit) => edit.revision === restoreRevision && edit.action === "revoke")

  const options = (products.isError ? [] : (products.data ?? [])).filter(
    (product) => product.active && String(product.organizationId) === data.organizationId,
  )
  const selected = options.find((product) => String(product.id) === productId)
  const canRevoke = current && initialTerm == null && restoreRevision == null
  const restoreReady =
    restore &&
    !history.isError &&
    !history.isFetching &&
    !current &&
    !products.isFetching &&
    restore.term === term &&
    restore.productId === productId &&
    selected?.name === restore.label
  async function prepareRestore(entry: VocabularyEdit) {
    setChecking(true)
    try {
      // The history list can stay open across dictionary or catalog changes.
      const [unchanged] = await Promise.all([recheck(), products.refetch()])
      if (!unchanged) return
      chooseTerm(entry.term)
      setRestoreRevision(entry.revision)
      setProductId(entry.productId)
      setHistoryOpen(false)
      requestAnimationFrame(() => reasonInput.current?.focus())
    } finally {
      setChecking(false)
    }
  }
  const change = prepareVocabularyDraft({
    expectedRevision: data.revision,
    companyId: Number(data.companyId),
    term: current?.term ?? term.trim(),
    productId: canRevoke ? null : selected ? String(selected.id) : "",
    reason: reason.trim(),
  })
  function chooseTerm(value: string) {
    setRestoreRevision(undefined)
    setTerm(value)
    setProductId("")
    setReason("")
  }
  const visible = data.entries.filter((entry) =>
    productTermKey(entry.term + " " + entry.label + " " + entry.productId).includes(
      productTermKey(search),
    ),
  )
  return (
    <div className="space-y-3">
      <p className="font-medium">
        {t("productVocabulary.scope", {
          company: data.companyId,
          revision: data.revision,
          used: data.entries.length,
        })}
      </p>
      <div className="space-y-1">
        <label htmlFor={uid + "-term"}>{t("productVocabulary.term")}</label>
        <Input
          id={uid + "-term"}
          value={term}
          onChange={(event) => chooseTerm(event.target.value)}
          disabled={busy}
        />
      </div>
      {current ? (
        <p className="break-words" role="status">
          {current.term} → {current.label} (#{current.productId})
        </p>
      ) : (
        <div className="space-y-1">
          <label htmlFor={uid + "-product"}>{t("productVocabulary.product")}</label>
          <Select
            disabled={busy || products.isError || !options.length}
            value={selected ? productId : ""}
            onValueChange={(value) => {
              setRestoreRevision(undefined)
              setProductId(value)
              setReason("")
            }}
          >
            <SelectTrigger id={uid + "-product"}>
              <SelectValue placeholder={t("productVocabulary.choose")} />
            </SelectTrigger>
            <SelectContent>
              {options.map((product) => (
                <SelectItem key={String(product.id)} value={String(product.id)}>
                  {product.name} · #{String(product.id)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {products.isError && <p role="alert">{t("productVocabulary.unavailable")}</p>}
        </div>
      )}
      {canRevoke && current && <VocabularyImpact query={history} entry={current} />}
      {restoreRevision != null &&
        (restore && restoreReady ? (
          <VocabularyRestorePreview edit={restore} />
        ) : history.isFetching || products.isFetching ? (
          <p role="status">{t("common.loading")}</p>
        ) : (
          <p role="alert">{t("productVocabulary.conflict")}</p>
        ))}
      {(!current || canRevoke) && (
        <>
          <div className="space-y-1">
            <label htmlFor={uid + "-reason"}>{t("productVocabulary.reason")}</label>
            <Input
              ref={reasonInput}
              id={uid + "-reason"}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={busy}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant={canRevoke ? "destructive" : "default"}
            disabled={
              busy ||
              !change ||
              (restoreRevision != null && !restoreReady) ||
              (!canRevoke && (products.isError || data.entries.length >= 100))
            }
            onClick={() => {
              if (change)
                void save({ ...change, requestId: crypto.randomUUID().replaceAll("-", "") })
            }}
          >
            {canRevoke ? t("productVocabulary.revoke") : t("productVocabulary.publish")}
          </Button>
        </>
      )}
      {initialTerm == null && data.entries.length > 0 && (
        <>
          <Input
            type="search"
            aria-label={t("productVocabulary.search")}
            placeholder={t("productVocabulary.search")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <ul className="max-h-64 divide-y overflow-y-auto">
            {visible.map((entry) => (
              <li key={entry.term}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => chooseTerm(entry.term)}
                  className="w-full break-words py-2 text-left hover:underline"
                >
                  {entry.term} → {entry.label} (#{entry.productId})
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {initialTerm == null && data.revision > 0 && (
        <div className="space-y-2 border-t pt-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            {t("productVocabulary.history")}
          </Button>
          {historyOpen && (
            <VocabularyHistory
              query={history}
              data={data}
              busy={busy}
              available={(entry) =>
                !products.isError &&
                data.entries.length < 100 &&
                options.some(
                  (product) =>
                    String(product.id) === entry.productId && product.name === entry.label,
                )
              }
              onRestore={(entry) => void prepareRestore(entry)}
            />
          )}
        </div>
      )}
    </div>
  )
}
