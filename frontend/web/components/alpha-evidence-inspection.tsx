'use client'

import { useId, type ReactNode } from 'react'
import { useTranslation } from '@lumiere/i18n'
import { Badge } from '@lumiere/ui/components/badge'

export type AlphaEvidenceInspectionModel = {
  state: 'observed' | 'blocked' | 'ready' | 'verified'
  facts: readonly { label: string; value: ReactNode }[]
  blockers: readonly string[]
  /** Source text and controls resolved through the active company readback. */
  source?: { label: string; href?: string; action?: ReactNode }
  /** The existing in-app task or setup destination for this evidence. */
  next?: { label: string; href: string }
}

const states = {
  observed: { variant: 'outline', label: 'Observed' },
  blocked: { variant: 'warning', label: 'Needs review' },
  ready: { variant: 'info', label: 'Ready for review' },
  verified: { variant: 'success', label: 'Verified' },
} as const

/** Present scoped evidence without deriving eligibility or successful effects from its contents. */
export function AlphaEvidenceInspection({
  evidence,
}: {
  evidence: AlphaEvidenceInspectionModel
}) {
  const { t } = useTranslation()
  const headingId = useId()
  const { state, facts, blockers, source, next } = evidence
  const status = states[state]

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 space-y-3 rounded-md border border-border p-3"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-medium">
          {t('alphaEvidence.title', { defaultValue: 'Evidence' })}
        </h3>
        <Badge variant={status.variant}>
          {t(`alphaEvidence.${state}`, { defaultValue: status.label })}
        </Badge>
      </header>
      {facts.length > 0 && (
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {facts.map(({ label, value }) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs font-medium text-muted-foreground">
                {label}
              </dt>
              <dd className="break-words text-sm tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {blockers.length > 0 && (
        <ul
          aria-label={t('alphaEvidence.blockers', {
            defaultValue: 'What needs attention',
          })}
          className="list-disc space-y-1 break-words ps-4 text-sm text-muted-foreground"
        >
          {blockers.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {source && (
        <dl className="min-w-0 space-y-1 border-t border-border pt-3">
          <dt className="text-xs font-medium text-muted-foreground">
            {t('moduleRecords.source')}
          </dt>
          <dd className="flex flex-wrap items-center gap-x-3 gap-y-2 break-words text-sm">
            {source.href ? (
              <a
                className="min-w-0 underline underline-offset-4"
                href={source.href}
              >
                {source.label}
              </a>
            ) : (
              <span className="min-w-0">{source.label}</span>
            )}
            {source.action}
          </dd>
        </dl>
      )}
      {next && (
        <a
          className="inline-block break-words text-sm font-medium underline underline-offset-4"
          href={next.href}
        >
          {next.label}
        </a>
      )}
    </section>
  )
}
