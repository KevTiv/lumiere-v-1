'use client';

import { useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@lumiere/i18n';
import {
  createAccountPaymentCommand,
  invalidateAccountPaymentQueries,
  postAccountPaymentCommand,
  useAccountJournals,
  useAccountPayments,
} from '@lumiere/query-hooks/hooks/accounting';
import type { useInvoiceToPaymentWorkflow } from '@lumiere/query-hooks/hooks/accounting/invoice-workflow';
import { fetchQueryList } from '@lumiere/query-hooks/http';
import { useContacts } from '@lumiere/query-hooks/hooks/crm';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { buildPartnerLabelMap } from '@lumiere/stdb/read-models';
import { useRBAC } from '@lumiere/ui';
import {
  ApplyPostedPaymentDialog,
  type RecordNewPaymentInput,
} from '@lumiere/ui/accounting-components/apply-posted-payment-dialog';
import { calendarDayKey } from '@lumiere/ui/lib/calendar-dates';
import { moduleCollection } from '@lumiere/ui/lib/module-data-state';
import {
  buildNewInvoicePaymentParams,
  canRegisterPayment,
  eligiblePaymentJournalsForMove,
  findCreatedPaymentId,
  paymentJournalOptionLabel,
  paymentOptionLabel,
  registrablePayments,
} from './invoice-actions';

type Row = Record<string, unknown>;

interface RegisterPaymentOnInvoiceDialogProps {
  organizationId: bigint;
  move: Row;
  isBill: boolean;
  registerPayment: ReturnType<typeof useInvoiceToPaymentWorkflow>['registerPayment'];
  isPending: boolean;
  canApply: boolean;
  onClose: () => void;
}

function stateTagLower(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (typeof value === 'object' && !Array.isArray(value) && 'tag' in value) {
    return String((value as { tag?: unknown }).tag ?? '').trim().toLowerCase();
  }
  return String(value).trim().toLowerCase();
}

/**
 * Allows recording a new payment (create -> post -> link) or linking an already-posted payment
 * to this invoice/bill using the same registration transition and canonical readback as Payments.
 */
export function RegisterPaymentOnInvoiceDialog({
  organizationId,
  move,
  isBill,
  registerPayment,
  isPending,
  canApply,
  onClose,
}: RegisterPaymentOnInvoiceDialogProps) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { checkPermission, permissionsReady } = useRBAC();
  const payments = moduleCollection(useAccountPayments(organizationId, { enabled: true }));
  const journals = moduleCollection(useAccountJournals(organizationId, { enabled: true }));
  const contacts = moduleCollection(useContacts(organizationId));
  const currencies = moduleCollection(useCurrencies());
  const pendingAttemptRef = useRef<{
    fingerprint: string;
    idempotencyKey: string;
    paymentId: bigint | null;
  } | null>(null);

  const partnerLabelMap = useMemo(() => {
    const map = new Map(buildPartnerLabelMap(contacts.rows as Row[]));
    const movePartnerId = move.commercialPartnerId ?? move.commercial_partner_id ?? move.partnerId ?? move.partner_id;
    const movePartnerName = String(move.invoicePartnerDisplayName ?? move.invoice_partner_display_name ?? '').trim();
    if (movePartnerId != null && movePartnerName && !map.has(String(movePartnerId))) {
      map.set(String(movePartnerId), movePartnerName);
    }
    return map;
  }, [contacts.rows, move]);

  const currencyLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of currencies.rows as Row[]) {
      if (row.id == null) continue;
      const code = String(row.code ?? row.name ?? '').trim().toUpperCase();
      if (code) map.set(String(row.id), code);
    }
    return map;
  }, [currencies.rows]);

  const rows = payments.state.status === 'ready' ? registrablePayments(payments.rows, move) : [];
  const allowed = canApply && canRegisterPayment(move, isBill ? 'bill' : 'invoice');
  const canRecordNew = allowed
    && permissionsReady !== false
    && checkPermission('payment', 'create').allowed
    && checkPermission('payment', 'post').allowed;

  const eligibleJournals = useMemo(
    () => (journals.state.status === 'ready' ? eligiblePaymentJournalsForMove(journals.rows as Row[], move) : []),
    [journals.rows, journals.state.status, move],
  );
  const journalOptions = useMemo(
    () => eligibleJournals.map((journal) => ({ value: String(journal.id), label: paymentJournalOptionLabel(journal) })),
    [eligibleJournals],
  );

  const moveCurrencyId = move.currencyId ?? move.currency_id;
  const moveCurrencyCode = moveCurrencyId != null ? currencyLabelMap.get(String(moveCurrencyId)) : undefined;
  const movePartnerId = move.commercialPartnerId ?? move.commercial_partner_id ?? move.partnerId ?? move.partner_id;
  const movePartnerName = (movePartnerId != null ? partnerLabelMap.get(String(movePartnerId)) : undefined)
    ?? (String(move.invoicePartnerDisplayName ?? move.invoice_partner_display_name ?? '').trim() || undefined);
  const residualAmount = Number(move.amountResidual ?? move.amount_residual ?? 0);
  const defaultDate = useMemo(() => calendarDayKey(new Date()), []);
  const defaultRef = String(move.name ?? move.paymentReference ?? move.payment_reference ?? '').trim();
  const labels = { partnerLabelMap, currencyLabelMap };

  const handleRecordNew = async (input: RecordNewPaymentInput) => {
    if (!canRecordNew) {
      throw new Error(t('accounting.applyPayment.recordDenied'));
    }
    if (journals.state.status !== 'ready' || !eligibleJournals.some((j) => String(j.id) === input.journalId)) {
      throw new Error(t('accounting.applyPayment.emptyJournalsHint'));
    }

    const fingerprint = JSON.stringify([
      String(move.id ?? ''),
      input.journalId,
      input.amount,
      input.date,
      input.ref,
      input.memo,
    ]);
    if (pendingAttemptRef.current?.fingerprint !== fingerprint) {
      pendingAttemptRef.current = {
        fingerprint,
        idempotencyKey: `invoice-payment:${String(move.id ?? 'doc')}:${crypto.randomUUID()}`,
        paymentId: null,
      };
    }
    const attempt = pendingAttemptRef.current;

    const built = buildNewInvoicePaymentParams(move, isBill, {
      ...input,
      idempotencyKey: attempt.idempotencyKey,
    });
    if (!built.ok) {
      throw new Error(built.error);
    }

    let paymentId = attempt.paymentId;
    let currentState = '';
    if (paymentId == null) {
      const beforeRows = (await fetchQueryList(
        '/api/query/account-payments',
        'Failed to read existing payments before recording a new payment',
      )) as Row[];
      const beforeIds = new Set(beforeRows.map((row) => String(row.id ?? '')));

      await createAccountPaymentCommand(built.params);
      invalidateAccountPaymentQueries(qc, Number(organizationId));

      const afterRows = (await fetchQueryList(
        '/api/query/account-payments',
        'Failed to verify the newly recorded payment',
      )) as Row[];
      const located = findCreatedPaymentId(beforeIds, afterRows, built.params);
      if (!located.ok) {
        throw new Error(located.error);
      }
      paymentId = located.paymentId;
      currentState = located.state;
      attempt.paymentId = paymentId;
    }

    if (stateTagLower(currentState) !== 'paid') {
      await postAccountPaymentCommand(paymentId);
      invalidateAccountPaymentQueries(qc, Number(organizationId));

      const postedRows = (await fetchQueryList(
        '/api/query/account-payments',
        'Failed to confirm the posted payment state',
      )) as Row[];
      const postedRow = postedRows.find((row) => parseStrictU64(row.id) === paymentId);
      const postedState = stateTagLower(postedRow?.state);
      if (postedState !== 'paid') {
        throw new Error(
          t('accounting.applyPayment.awaitingApproval', {
            defaultValue:
              'The payment was recorded and submitted for approval. Once approved and posted in Payments, link it to this document.',
          }),
        );
      }
    }

    await registerPayment({
      paymentId,
      invoiceIds: [BigInt(String(move.id))],
      isBill,
    });
    pendingAttemptRef.current = null;
  };

  return (
    <ApplyPostedPaymentDialog
      options={rows.map((row) => ({ value: String(row.id), label: paymentOptionLabel(row, labels) }))}
      sourceState={payments.state}
      canApply={allowed}
      isPending={isPending}
      onClose={onClose}
      onApply={async (paymentId) => {
        if (!allowed || payments.state.status !== 'ready' || !rows.some((row) => String(row.id) === paymentId)) {
          throw new Error(t('accounting.applyPayment.changed'));
        }
        await registerPayment({ paymentId: BigInt(paymentId), invoiceIds: [BigInt(String(move.id))], isBill });
      }}
      recordNew={{
        journalOptions,
        journalsState: journals.state,
        canRecord: canRecordNew,
        defaultJournalId: journalOptions[0]?.value,
        defaultAmount: Number.isFinite(residualAmount) && residualAmount > 0 ? residualAmount : undefined,
        defaultDate,
        defaultRef,
        currencyCode: moveCurrencyCode,
        partnerName: movePartnerName,
        onRecord: handleRecordNew,
      }}
    />
  );
}
