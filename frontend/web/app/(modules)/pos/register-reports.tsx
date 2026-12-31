'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslation } from '@lumiere/i18n';
import { paymentMinorUnitsText, paymentMoneyMinor } from '@lumiere/erp-shared/payment-allocation-projection';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { Button, useCurrencyFormat } from '@lumiere/ui';
import { HistoryFieldDiff, type HistoryFieldDiffRow } from '@lumiere/ui/entity-views/history-field-diff';
import { apiFetch } from '@/lib/api-fetch';
import { CashWorksheet, PosCashReviewPanel, type CashReviewProps } from './pos-cash-review-panel';
import { cashReportMessageId, minorInput, validImportedReport, type RegisterEntries, type RegisterEvent, type RegisterHistory } from './pos-cash-review';

interface Props extends CashReviewProps {
  organizationId: bigint;
  actorId: string;
  sessionId: string;
  configId: string;
  orderCount?: number;
  open: boolean;
  messageId: string | null;
}

type Load = { status: 'loading' | 'unavailable' | 'error' } | { status: 'ready'; history: RegisterHistory };

function ImportPreview({ history, attach }: { history: RegisterHistory; attach?: () => void }) {
  const { t } = useTranslation();
  const [checked, setChecked] = useState(false);
  const source = history.source;
  if (!source?.imported) return null;
  const { timestamp, proposal, alreadyLinked } = source.imported;
  return (
    <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
      <h3 className="font-semibold">{t('pos.cash.unverified', { defaultValue: 'User-supplied WhatsApp history · Unverified sender' })}</h3>
      <p className="break-words">{[source.imported.source, timestamp, source.contact].filter(Boolean).join(' · ')}</p>
      <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-(--panel-radius) bg-muted/40 px-3 py-2 text-muted-foreground">{source.body}</blockquote>
      <div className="space-y-1">
        <p className="font-medium">{t('pos.cash.reviewedProposal', { defaultValue: 'Reviewed count' })} · {proposal.amount} {proposal.currency}</p>
        <p className="break-words">{[proposal.date, proposal.store, proposal.reference].filter(Boolean).join(' · ')}</p>
      </div>
      {alreadyLinked ? (
        <p role="status">{t('pos.cash.importLinked', { defaultValue: 'This imported count is linked to this session.' })}</p>
      ) : (
        <p>{t('pos.cash.importCheck', { defaultValue: 'Check the original sender, date, store and till. Saving links the approved import to this session.' })}</p>
      )}
      {!alreadyLinked && attach && (
        <div className="space-y-2">
          <p>{t('pos.cash.closedEvidence', { defaultValue: 'The session stays closed. Attaching evidence preserves its recorded balances and review decision.' })}</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
            {t('pos.cash.confirmImport', { defaultValue: 'I checked this historical count against the closed session.' })}
          </label>
          <Button type="button" disabled={!checked} onClick={attach}>
            {t('pos.cash.attachHistory', { defaultValue: 'Attach historical count' })}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Compare only consecutive saved snapshots in the same currency. A review
 * records a decision and is never presented as a correction. */
function CashCorrection({ event, previous }: { event: RegisterEvent; previous?: RegisterEvent }) {
  const { t } = useTranslation();
  const { locale } = useCurrencyFormat();
  if (!previous || event.action !== 'correct' || event.revision !== previous.revision + 1) return null;
  const before = previous.snapshot;
  const after = event.snapshot;
  if (before.currencyId !== after.currencyId || before.decimals !== after.decimals || before.code !== after.code) return null;
  const money = (value: number) => paymentMinorUnitsText(BigInt(value), after.decimals, locale) + ' ' + after.code;
  const fields: HistoryFieldDiffRow[] = [];
  const compare = (id: string, label: string, left: number, right: number) => {
    if (left === right || !Number.isSafeInteger(left) || !Number.isSafeInteger(right)) return;
    fields.push({ id, label, before: { kind: 'value', value: money(left) }, after: { kind: 'value', value: money(right) } });
  };
  compare('opening', t('pos.session.cashStart'), before.openingMinor, after.openingMinor);
  compare('receipts', t('pos.cash.receipts'), before.entries.receiptsMinor, after.entries.receiptsMinor);
  compare('added', t('pos.cash.added'), before.entries.addedMinor, after.entries.addedMinor);
  compare('removed', t('pos.cash.removed'), before.entries.removedMinor, after.entries.removedMinor);
  compare('expected', t('pos.cash.expected'), before.expectedMinor, after.expectedMinor);
  compare('counted', t('pos.session.cashEnd'), before.entries.countedMinor, after.entries.countedMinor);
  compare('variance', t('pos.cash.variance'), before.varianceMinor, after.varianceMinor);
  return (
    <HistoryFieldDiff
      className="my-3"
      beforeLabel={`${t('recordChanges.before')} · #${previous.revision}`}
      afterLabel={`${t('recordChanges.after')} · #${event.revision}`}
      fields={fields}
    />
  );
}

function ReportHistory({ events, imports, allowReview, onReview }: {
  imports: RegisterHistory['imports'];
  events: RegisterEvent[];
  allowReview: boolean;
  onReview: () => void;
}) {
  const { t } = useTranslation();
  const { locale } = useCurrencyFormat();
  const [checked, setChecked] = useState(false);
  const latest = events[0];
  const actions = {
    submit: t('pos.cash.submitted', { defaultValue: 'Submitted' }),
    correct: t('pos.cash.corrected', { defaultValue: 'Corrected' }),
    review: t('pos.cash.reviewed', { defaultValue: 'Reviewed' }),
  };
  return (
    <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <h3 className="font-semibold">{t('pos.cash.history', { defaultValue: 'Report history' })}</h3>
      {imports?.map((evidence) => (
        <div className="rounded-(--panel-radius) bg-muted/50 p-(--panel-padding)" key={evidence.recordedAt + evidence.actorId}>
          <p>{t('pos.cash.importEvidence', { defaultValue: 'User-supplied historical count · Unverified' })}{evidence.revision != null && ' · #' + evidence.revision}</p>
          <p>{paymentMinorUnitsText(BigInt(evidence.countedMinor), evidence.decimals, locale)} {evidence.code}</p>
          <p className="break-all text-xs text-muted-foreground">
            <time dateTime={evidence.recordedAt}>{new Date(evidence.recordedAt).toLocaleString(locale)}</time> · {evidence.actorId}
          </p>
        </div>
      ))}
      {!latest && !imports?.length && <p>{t('pos.cash.empty', { defaultValue: 'No report saved for this session.' })}</p>}
      {events.map(({ snapshot, revision, actorId, action, recordedAt, reason, linkedWhatsApp }, index) => {
        const amount = (value: number) => paymentMinorUnitsText(BigInt(value), snapshot.decimals, locale) + ' ' + snapshot.code;
        const entries = snapshot.entries;
        return (
          <details key={revision} open={index === 0} className="space-y-1">
            <summary className="cursor-pointer font-medium">
              #{revision} · {actions[action]} · <time dateTime={recordedAt}>{new Date(recordedAt).toLocaleString(locale)}</time>
            </summary>
            <p className="break-all text-xs text-muted-foreground">{t('pos.cash.recordedBy', { defaultValue: 'Recorded by' })} · {actorId}</p>
            {action === 'correct' && <CashCorrection event={events[index]!} previous={events[index + 1]} />}
            <p>{t('pos.session.cashStart', { defaultValue: 'Opening cash' })} · {amount(snapshot.openingMinor)}</p>
            <p>{t('pos.cash.receipts', { defaultValue: 'Net cash receipts' })} · {amount(entries.receiptsMinor)} · {entries.fromPayments
              ? t('pos.cash.payments', { defaultValue: 'Settled POS payments' })
              : t('pos.cash.manualInput', { defaultValue: 'Manual entry' })}</p>
            <p>{t('pos.cash.added', { defaultValue: 'Other cash added' })} · {amount(entries.addedMinor)}</p>
            <p>{t('pos.cash.removed', { defaultValue: 'Cash drops and payouts' })} · {amount(entries.removedMinor)}</p>
            <p>{t('pos.cash.expected', { defaultValue: 'Expected cash from your entries' })} · {amount(snapshot.expectedMinor)}</p>
            <p>{t('pos.session.cashEnd', { defaultValue: 'Counted cash' })} · {amount(entries.countedMinor)}</p>
            <p className="font-medium">{t('pos.cash.variance', { defaultValue: 'Variance' })} · {amount(snapshot.varianceMinor)}</p>
            {reason && <p className="break-words">{reason}</p>}
            {linkedWhatsApp && <p>{t('pos.cash.attached', { defaultValue: 'Received WhatsApp message linked' })}</p>}
          </details>
        );
      })}
      {latest && latest.action !== 'review' && allowReview && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex gap-2">
            <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
            {t('pos.cash.markCheck', { defaultValue: 'I checked the saved figures for revision' })} #{latest.revision}
          </label>
          <Button type="button" size="sm" variant="outline" disabled={!checked} onClick={onReview}>
            {t('pos.cash.mark', { defaultValue: 'Mark reviewed' })}
          </Button>
        </div>
      )}
    </section>
  );
}

export function RegisterReports({ organizationId, actorId, configId, sessionId, orderCount, open, messageId, ...props }: Props) {
  const { t } = useTranslation();
  const [result, setResult] = useState<Load>({ status: 'loading' });
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState('');
  const [saved, setSaved] = useState(false);
  const org = String(organizationId);
  const company = String(props.companyId);
  const query = new URLSearchParams({ organizationId: org, companyId: company, configId });
  const base = '/api/register-reports/' + encodeURIComponent(sessionId) + '?' + query;
  const url = messageId == null ? base : base + '&messageId=' + encodeURIComponent(messageId);
  const reset = () => {
    setProblem('');
    setResult({ status: 'loading' });
    setRefresh((n) => n + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      if (messageId != null && !cashReportMessageId(messageId)) throw new Error();
      const response = await apiFetch(url, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) return { status: response.status === 503 ? 'unavailable' : 'error' } as const;
      const data: RegisterHistory = await response.json();
      if (data.actorId !== actorId.replace(/^0x/i, '').toLowerCase() || data.organizationId !== org || data.companyId !== company || data.sessionId !== sessionId ||
          data.configId !== configId || !parseStrictU64(data.currencyId) || !/^[A-Z]{3}$/.test(data.code) ||
          (props.registerCurrencyId != null && String(props.registerCurrencyId) !== data.currencyId) ||
          (data.source?.id ?? null) !== messageId || !validImportedReport(data) || !Array.isArray(data.events) ||
          !Number.isSafeInteger(data.openingMinor) || !Number.isSafeInteger(data.orderCount) ||
          (orderCount != null && orderCount !== data.orderCount) ||
          (data.netCashMinor != null && !Number.isSafeInteger(data.netCashMinor)) ||
          paymentMoneyMinor(props.opening, data.decimals) !== BigInt(data.openingMinor)) throw new Error();
      return { status: 'ready', history: data } as const;
    };
    void load().then((data) => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ status: 'error' });
    });
    return () => controller.abort();
  }, [url, refresh, org, company, actorId, sessionId, configId, orderCount, messageId, props.opening, props.registerCurrencyId]);

  if (result.status === 'loading') return <p role="status">{t('common.loading', { defaultValue: 'Loading…' })}</p>;
  const retry = (
    <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => { setSaved(false); reset(); }}>
      {t('pos.cash.refresh', { defaultValue: 'Reload report' })}
    </Button>
  );
  const withoutSource = messageId != null && (
    <Link className="underline" href={'/pos/sessions/' + sessionId + '?tab=cash-review'}>
      {t('pos.cash.detach', { defaultValue: 'Continue without this message' })}
    </Link>
  );
  if (result.status !== 'ready') {
    const local = result.status === 'unavailable' && messageId == null && open;
    return (
      <div className="space-y-3">
        <p role="alert">{problem || (local
          ? t('pos.cash.offline', { defaultValue: 'Report storage unavailable. Only a temporary worksheet is available.' })
          : messageId?.startsWith('history-')
            ? t('pos.cash.importUnavailable', { defaultValue: 'Check import approval, access and currency. An import can only be linked to one session.' })
            : t('pos.cash.failure', { defaultValue: 'The register or source message could not be verified. Check your access and reload.' }))}</p>
        <div className="flex items-center gap-2">{retry}{withoutSource}</div>
        {local && <PosCashReviewPanel {...props} onPrefill={undefined} />}
      </div>
    );
  }
  const history = result.history;
  const imported = history.source?.imported;
  const latest = history.events[0];
  const stale = latest && (latest.snapshot.orderCount !== history.orderCount ||
    latest.snapshot.currencyId !== history.currencyId || latest.snapshot.decimals !== history.decimals ||
    latest.snapshot.code !== history.code || latest.snapshot.openingMinor !== history.openingMinor ||
    (history.netCashMinor != null && history.netCashMinor !== latest.snapshot.entries.receiptsMinor));
  const save = async (action: 'submit' | 'correct' | 'review' | 'attach', entries?: RegisterEntries, reason?: string) => {
    if (pending || problem) return;
    setPending(true);
    setSaved(false);
    try {
      const response = await apiFetch(action === 'review' ? base : url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action, importToken: action === 'review' ? undefined : imported?.token,
          importRevision: action === 'review' ? undefined : imported?.revision,
          expectedActor: history.actorId, expectedRevision: latest?.revision ?? 0,
          currencyId: history.currencyId, code: history.code, decimals: history.decimals,
          openingMinor: history.openingMinor, orderCount: history.orderCount, entries, reason,
        }),
      });
      if (response.status === 409) {
        if (imported) setResult({ status: 'error' });
        setProblem(t('pos.cash.conflict', { defaultValue: 'The report changed or this message was used for another session. Reload and verify the current revision.' }));
        return;
      }
      if (!response.ok) throw new Error();
      const receipt: { revision: number } = await response.json();
      if (receipt.revision !== (latest?.revision ?? 0) + (action === 'attach' ? 0 : 1)) throw new Error();
      setSaved(true);
      reset();
    } catch {
      if (imported) setResult({ status: 'error' });
      setProblem(t('pos.cash.unknownSave', { defaultValue: 'Save could not be confirmed. Reload history before trying again.' }));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-4 text-sm">
      {saved && <p role="status">{t('pos.cash.saved', { defaultValue: 'Report history updated.' })}</p>}
      {problem && <p role="alert">{problem}</p>}
      {stale && <p role="alert">{t('pos.cash.stale', { defaultValue: 'The saved report no longer matches this session. Check the entries before saving a correction.' })}</p>}
      <div className="flex items-center gap-2">{retry}{withoutSource}</div>
      <fieldset disabled={pending || Boolean(problem)} className="min-w-0 space-y-4">
        {imported && <ImportPreview history={history} attach={!open && history.canAttach ? () => void save('attach') : undefined} />}
        <ReportHistory events={history.events} imports={history.imports} allowReview={!stale && history.canReview} onReview={() => void save('review')} />
        {open && !imported?.alreadyLinked && <CashWorksheet {...props} opening={minorInput(history.openingMinor, history.decimals)}
          currency={{ code: history.code, decimals: history.decimals }} history={history} busy={pending || Boolean(problem)}
          onPrefill={!imported && !stale && history.canPrefill ? props.onPrefill : undefined}
          onSave={history.canSave ? (entries, reason) => void save(latest ? 'correct' : 'submit', entries, reason) : undefined} />}
      </fieldset>
    </div>
  );
}
