'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { useTranslation } from '@lumiere/i18n';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { usePosPaymentMethods } from '@lumiere/query-hooks/hooks/sales';
import { paymentMinorUnitsText, paymentMoneyMinor } from '@lumiere/erp-shared/payment-allocation-projection';
import { Button, useCurrencyFormat } from '@lumiere/ui';
import { Input } from '@lumiere/ui/components/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lumiere/ui/components/select';
import { Textarea } from '@lumiere/ui/components/textarea';
import { drawerCashMethods, drawerCurrency, reviewDrawer, suggestedCashCount, worksheetEntries, registerEntries, type DrawerCurrency, type RegisterHistory, type RegisterEntries } from './pos-cash-review';

export interface CashReviewProps {
  registerCurrencyId: unknown;
  companyId: bigint;
  methodIds?: readonly unknown[];
  opening: unknown;
  onPrefill?: (amount: number) => void;
  canCreateActivity: boolean;
}

export function PosCashReviewPanel({ registerCurrencyId, ...props }: CashReviewProps) {
  const { t } = useTranslation();
  const currencies = useCurrencies();
  const currencyLabelId = useId();
  const [selectedId, setSelectedId] = useState('');
  if (currencies.isLoading) return <p>{t('common.loading', { defaultValue: 'Loading…' })}</p>;
  const rows = currencies.data ?? [];
  const currency = drawerCurrency(rows, registerCurrencyId ?? selectedId);
  if (currencies.isError || !rows.length || (registerCurrencyId != null && !currency)) {
    return <p role="alert">{t('pos.cash.currencyUnavailable', { defaultValue: 'Register currency unavailable. Check your currency settings and refresh.' })}</p>;
  }
  return (
    <div className="max-w-2xl space-y-4 text-sm" data-testid="pos-cash-review">
      {registerCurrencyId == null && (
        <div className="space-y-2">
          <p id={currencyLabelId}>{t('pos.cash.selectCurrency', { defaultValue: 'The register currency is hidden. Select the currency shown on this till.' })}</p>
          <Select value={selectedId} onValueChange={setSelectedId}>
            <SelectTrigger aria-labelledby={currencyLabelId}>
              <SelectValue placeholder={t('pos.cash.choose', { defaultValue: 'Choose a currency' })} />
            </SelectTrigger>
            <SelectContent>
              {rows.map((row) => {
                const option = drawerCurrency([row], row.id);
                return option && <SelectItem key={String(row.id)} value={String(row.id)}>{option.code}</SelectItem>;
              })}
            </SelectContent>
          </Select>
        </div>
      )}
      {currency && (
        <CashWorksheet key={currency.code + currency.decimals} currency={currency} {...props} />
      )}
    </div>
  );
}

function CashMethods({ companyId, methodIds }: { companyId: bigint; methodIds: readonly unknown[] }) {
  const { t } = useTranslation();
  const methods = usePosPaymentMethods(companyId);
  if (!methods.isSuccess) return null;
  const names = drawerCashMethods(methods.data, methodIds, companyId);
  return names.length ? (
    <p>{t('pos.cash.methods', { defaultValue: 'Cash methods on this register' })} · {names.join(', ')}</p>
  ) : null;
}

interface WorksheetProps extends Omit<CashReviewProps, 'registerCurrencyId'> {
  currency: DrawerCurrency;
  history?: RegisterHistory;
  onSave?: (entries: RegisterEntries, reason: string) => void;
  busy?: boolean;
}

export function CashWorksheet({ currency, opening, onPrefill, canCreateActivity, methodIds, companyId, history, onSave, busy }: WorksheetProps) {
  const { t } = useTranslation();
  const { locale } = useCurrencyFormat();
  const [report, setReport] = useState(history?.source?.body ?? '');
  const [reason, setReason] = useState('');
  const correction = Boolean(history?.events.length);
  const fromPayments = history?.netCashMinor != null;
  const [verified, setVerified] = useState(false);
  const [entries, setEntries] = useState(() => worksheetEntries(history));
  const start = paymentMoneyMinor(opening, currency.decimals);
  if (start == null || start < 0n) {
    return <p role="alert">{t('pos.cash.noFloat', { defaultValue: 'Opening cash is unavailable for this register.' })}</p>;
  }
  const format = (amount: bigint) => `${paymentMinorUnitsText(amount, currency.decimals, locale)} ${currency.code}`;
  const suggestion = suggestedCashCount(report, currency);
  const review = reviewDrawer(opening, entries, currency.decimals);
  const setAmount = (key: keyof typeof entries, value: string) => {
    setVerified(false);
    setEntries((current) => ({ ...current, [key]: value }));
  };
  const labels = {
    counted: t('pos.session.cashEnd', { defaultValue: 'Counted cash' }),
    receipts: t('pos.cash.receipts', { defaultValue: 'Net cash receipts' }),
    added: t('pos.cash.added', { defaultValue: 'Other cash added' }),
    removed: t('pos.cash.removed', { defaultValue: 'Cash drops and payouts' }),
  };
  return (
    <>
      <div>
        <p className="font-medium">{t('pos.session.cashStart', { defaultValue: 'Opening cash' })} · {format(start)}</p>
        {methodIds?.length ? <CashMethods companyId={companyId} methodIds={methodIds} /> : null}
        <p className="mt-1 text-muted-foreground">{fromPayments ? t('pos.cash.settled', {
          defaultValue: 'Net receipts include settled cash payments and cash refunds only. Enter 0 for no additional movements.',
        }) : t('pos.cash.manual', {
          defaultValue: 'The payment breakdown could not be verified. Enter settled cash after refunds and change. Exclude cards and mobile money. Enter 0 for no movement.',
        })}</p>
      </div>
      {!history?.source?.imported && <details className="rounded-(--panel-radius) border p-(--panel-padding)" open={history?.source ? true : undefined}>
        <summary className="cursor-pointer font-medium">{history?.source
          ? t('pos.cash.verifiedSource', { defaultValue: 'Received via WhatsApp' }) + ' · ' + history.source.contact
          : t('pos.cash.paste', { defaultValue: 'Paste a WhatsApp cash report' })}</summary>
        <Textarea
          readOnly={Boolean(history?.source)}
          variant="plain"
          className="my-2"
          autoComplete="off"
          spellCheck={false}
          aria-label={t('pos.cash.report', { defaultValue: 'Single cash report' })}
          placeholder={t('pos.cash.example', { defaultValue: 'Till 2, counted RWF 485,000' })}
          value={report}
          onChange={(event) => {
            setReport(event.target.value);
            setAmount('counted', '');
          }}
        />
        <p className="text-muted-foreground">{history?.source ?
          t('pos.cash.linkSource', { defaultValue: 'Saving links this message to the report. Verify the sender, date, till and amount.' }) :
          t('pos.cash.local', { defaultValue: 'Pasted text stays on your device. Check the reporter, date and till before using a count.' })}</p>
        {report.trim() && (suggestion == null ? (
          <p className="mt-2">{t('pos.cash.unclear', { defaultValue: 'No single matching cash count found. Verify the amount and enter it manually.' })}</p>
        ) : (
          <Button className="mt-2" size="sm" variant="outline" type="button" onClick={() => setAmount('counted', suggestion)}>
            {t('pos.cash.useCount', { defaultValue: 'Use reported count' })} · {suggestion} {currency.code}
          </Button>
        ))}
      </details>}
      <div className="grid gap-3 sm:grid-cols-2">
        {(Object.keys(labels) as (keyof typeof entries)[]).map((key) => {
          const value = paymentMoneyMinor(entries[key], currency.decimals);
          const invalid = !!entries[key] && (value == null || (key !== 'receipts' && value < 0n));
          return (
            <label key={key} className="space-y-1">
              <span>{labels[key]} ({currency.code})</span>
              <Input readOnly={(key === 'receipts' && fromPayments) || (key === 'counted' && Boolean(history?.source?.imported))} value={entries[key]} onChange={(event) => setAmount(key, event.target.value)}
                maxLength={24} inputMode={key === 'receipts' ? 'text' : 'decimal'} autoComplete="off" aria-invalid={invalid} />
              {invalid && <span className="text-xs text-destructive">{t('pos.cash.invalid', { defaultValue: 'Check the sign and precision. Use a decimal point without grouping.' })}</span>}
            </label>
          );
        })}
      </div>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={verified} disabled={!review}
          onChange={(event) => setVerified(event.target.checked)} />
        {t('pos.cash.verify', { defaultValue: 'I verified the count, register, currency and all cash movements for this session.' })}
      </label>
      <div className="space-y-2 rounded-(--panel-radius) bg-muted/50 p-(--panel-padding) tabular-nums" aria-live="polite">
        {verified && review ? (
          <>
            <p>{labels.counted} · {format(review.counted)}</p>
            <p>{t('pos.cash.expected', { defaultValue: 'Expected cash from your entries' })} · {format(review.expected)}</p>
            <p className="font-medium">{review.variance === 0n
              ? t('pos.cash.balanced', { defaultValue: 'Cash matches' })
              : review.variance < 0n
                ? t('pos.cash.short', { defaultValue: 'Short by {{amount}}', amount: format(-review.variance) })
                : t('pos.cash.over', { defaultValue: 'Over by {{amount}}', amount: format(review.variance) })}</p>
          </>
        ) : (
          <p>{t('pos.cash.incomplete', { defaultValue: 'Expected cash unavailable. Complete and verify the entries. The expected balance must be at least zero.' })}</p>
        )}
      </div>
      {onSave && correction && (
        <label className="block space-y-1">
          <span>{t('pos.cash.reason', { defaultValue: 'Reason for correction' })}</span>
          <Input maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {onSave && history && (
          <Button type="button" disabled={busy || !verified || !review || (correction && !reason.trim())} onClick={() => {
            const values = registerEntries(entries, history);
            if (values && verified && (!correction || reason.trim())) onSave(values, reason.trim());
          }}>
            {correction ? t('pos.cash.correct', { defaultValue: 'Save correction' }) : t('pos.cash.submit', { defaultValue: 'Save report' })}
          </Button>
        )}
        {onPrefill && (
          <Button type="button" disabled={busy || !verified || !review} onClick={() => verified && review && onPrefill(review.closingBalance)}>
            {t('pos.cash.prefill', { defaultValue: 'Review closing balance' })}
          </Button>
        )}
        {canCreateActivity && (
          <Button nativeButton={false} render={<Link href="/calendar?tab=activities&create=activity&source=register-review" target="_blank" rel="noopener noreferrer" />} variant="outline">
            {t('pos.cash.followUp', { defaultValue: 'Plan a follow-up' })}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{onSave ? t('pos.cash.noPostSaved', {
        defaultValue: 'Saving records the figures in report history. The register stays open and the ledger is unchanged.',
      }) : t('pos.cash.noPost', {
        defaultValue: 'This worksheet is temporary. Only the session opener can submit the counted balance in the close form.',
      })}</p>
    </>
  );
}
