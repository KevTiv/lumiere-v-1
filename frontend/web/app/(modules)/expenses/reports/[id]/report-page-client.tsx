'use client';
import { AskAboutRecordButton } from '../../../../../components/ask-about-record-button';
import { CurrencyFormatProvider } from '@lumiere/ui';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { entityScalarText, formatTimestampLike } from '@lumiere/ui/lib/entity-row-values';
import { formatCurrencyAmount, resolveCurrencyCode } from '@lumiere/ui/lib/entity-row-utils';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { FinanceReviewWorkspace } from '@lumiere/ui/composed/finance-review-workspace';
import { ExpenseSourcePreview } from '../../../../../components/finance-source-preview';
import { SubmissionReview } from '../../../../../components/submission-review';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { FileText, ListOrdered } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import {
  Button,
  EntityDetail,
  EntityView,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  EntityRecordSheet,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordNextStepCard,
  RecordPage,
  SmartButtons,
  StatusBar,
  buildModuleTabHref,
  expenseSheetsTableConfig,
  expensesTableConfig,
} from '@lumiere/ui';
import { Badge } from '@lumiere/ui/components/badge';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { useExpenseReportDecision, type ExpenseReportDecision } from '../../expense-report-decision';
import { companyWorkflowRows, withDraftSheetTotalFallback } from '../../expense-workflow-model';
import { moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { useExpenseSheetApprovalTimeline } from '@lumiere/query-hooks/hooks/approvals';
import { useAccountMoves } from '@lumiere/query-hooks/hooks/accounting';
import {
  expenseJournalLinks,
  expenseSheetJournalLinks,
  type CrossRecordLink,
  type CrossRecordSourceStatus,
} from '@lumiere/query-hooks/hooks/cross-record-links';
import {
  useExpenseSheets,
  useExpenses,
} from '@lumiere/query-hooks/hooks/expenses';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { CrossRecordLinks } from '../../../../../components/order-handoff-links';
import { expenseSheetState } from '@lumiere/erp-shared/state-registry';
import { parseRecordId } from '@lumiere/erp-shared/u64';
import { useErpSession } from '@lumiere/erp-session';
import { mapExpenseRow, mapExpenseSheetRow } from '@/lib/expense-state';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { useExpensesModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { financeKindsFor, type FinanceKind } from '../../expense-report-finance';
import { useExpenseReportFinance } from '../../expense-report-finance-dialogs';
import { currentReportLine, expenseReportStatusBar, expensesOfReport } from '../../expense-report';

interface ExpenseReportPageClientProps {
  sheetId: string;
  initialExpenses?: unknown[];
  initialSheets?: unknown[];
  organizationId?: number;
}

type Row = Record<string, unknown>;

const TAB_IDS = ['overview', 'expenses', 'approvals', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

const MOVE_LABEL: Partial<Record<CrossRecordLink['kind'], string>> = {
  journal: 'Journal entry',
  reimbursement: 'Reimbursement',
  rebill: 'Rebill',
};

export function ExpenseReportPageClient(props: ExpenseReportPageClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <ExpenseReportPageLoaded {...props} organizationId={props.organizationId} />;
}

function ExpenseReportPageLoaded({
  sheetId,
  initialExpenses,
  initialSheets,
  organizationId,
}: ExpenseReportPageClientProps & { organizationId: number }) {
  useExpensesModuleSubscription();
  const { t } = useTranslation();
  const { data: currencies = [] } = useCurrencies();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { orgId } = orgBigInts(organizationId);
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n;
  const { checkPermission, permissionsReady } = useRBAC();
  const canReadAccountMoves = permissionsReady !== false && checkPermission('account_move', 'read').allowed;

  const sheetsRead = moduleCollection(useExpenseSheets(orgId, initialSheets as never));
  const expensesRead = moduleCollection(useExpenses(orgId, initialExpenses as never));
  const accountMovesRead = moduleCollection(
    useAccountMoves(orgId, { enabled: operatingCompanyId > 0n && canReadAccountMoves }),
  );
  const accountMovesAccess: CrossRecordSourceStatus = permissionsReady === false
    ? 'loading'
    : !canReadAccountMoves
      ? 'denied'
      : accountMovesRead.state.status;
  const sheetsRaw = sheetsRead.rows;
  const expensesRaw = expensesRead.rows;
  const isLoading = sheetsRead.state.status === 'loading';
  const sourcesReady = sheetsRead.state.status === 'ready';
  const timeline = useExpenseSheetApprovalTimeline(organizationId, sheetId);

  const finance = useExpenseReportFinance(orgId, operatingCompanyId, sourcesReady);
  const decision = useExpenseReportDecision(orgId, operatingCompanyId, sourcesReady);

  const { identity } = useErpSession();
  const lineScope = JSON.stringify([identity, organizationId, String(operatingCompanyId), sheetId]);
  const [lineSelection, setLineSelection] = useState<{ scope: string; id: bigint } | null>(null);

  const sheets = useMemo(() => sheetsRaw.map((row) => mapExpenseSheetRow(row as Row)), [sheetsRaw]);
  const sheet = useMemo(() => sheets.find((row) => String(row.id) === sheetId), [sheets, sheetId]);
  const journalLinks = useMemo(
    () => sheet
      ? expenseSheetJournalLinks(
          sheet,
          { organizationId: orgId, companyId: operatingCompanyId },
          canReadAccountMoves ? accountMovesRead.rows : undefined,
          { moves: accountMovesAccess },
        )
      : null,
    [sheet, orgId, operatingCompanyId, canReadAccountMoves, accountMovesRead.rows, accountMovesAccess],
  );
  const verifiedMoveLinks = useMemo(
    () => (journalLinks?.status === 'ready' ? journalLinks.links : []),
    [journalLinks],
  );
  const expenses = useMemo(
    () => expensesOfReport(expensesRaw.map((row) => mapExpenseRow(row as Row)), sheetId),
    [expensesRaw, sheetId],
  );
  const canReviewLine = sourcesReady && expensesRead.state.status === 'ready' && identity && permissionsReady === true
    && checkPermission('hr_expense', 'read').allowed && checkPermission('hr_expense_sheet', 'read').allowed;
  const selectedLine = canReviewLine && sheet && lineSelection?.scope === lineScope
    ? currentReportLine(expenses, sheet, lineSelection.id, orgId, operatingCompanyId)
    : null;
  useEffect(() => {
    if (lineSelection && !selectedLine) setLineSelection(null);
  }, [lineSelection, selectedLine]);

  const scopedSheets = useMemo(() => {
    if (operatingCompanyId <= 0n) return sheets;
    const filtered = sheets.filter((row) => {
      const cid = row.companyId ?? row.company_id;
      return cid == null || String(cid) === String(operatingCompanyId);
    });
    return filtered.some((row) => String(row.id) === sheetId) ? filtered : sheets;
  }, [sheets, operatingCompanyId, sheetId]);

  const navigation = useRecordNavigation<Row>({
    rows: scopedSheets as unknown as Row[],
    currentId: sheetId,
    basePath: '/expenses/reports',
    labelOf: (row) => String(row.name || row.id),
  });
  const pager = useMemo(
    () =>
      navigation && navigation.total > 1
        ? {
            current: navigation.position,
            total: navigation.total,
            onPrev: navigation.previous ? () => router.push(navigation.previous!.href) : undefined,
            onNext: navigation.next ? () => router.push(navigation.next!.href) : undefined,
          }
        : undefined,
    [navigation, router],
  );

  const requestedTab = searchParams.get('tab');
  const activeTab: TabId = (TAB_IDS as readonly string[]).includes(requestedTab ?? '')
    ? (requestedTab as TabId)
    : 'overview';
  const setActiveTab = useCallback(
    (tab: string) => {
      const next = new URLSearchParams(searchParams.toString());
      if (tab === 'overview') next.delete('tab');
      else next.set('tab', tab);
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const pendingActionRef = useRef<{
    sheetId: string;
    fromState: string;
    action: ExpenseReportDecision | FinanceKind;
  } | null>(null);
  const prevStateRef = useRef<{ sheetId: string; state: string }>({ sheetId, state: '' });
  const currentState = sheet ? expenseSheetState.id(sheet.state) ?? '' : '';

  useEffect(() => {
    if (prevStateRef.current.sheetId !== sheetId) {
      pendingActionRef.current = null;
      prevStateRef.current = { sheetId, state: currentState };
      return;
    }
    const prevState = prevStateRef.current.state;
    prevStateRef.current = { sheetId, state: currentState };
    const pending = pendingActionRef.current;
    if (!sheet || !pending || pending.sheetId !== sheetId || prevState !== pending.fromState || currentState === prevState) {
      return;
    }
    pendingActionRef.current = null;
    const toastLabel = entityScalarText(sheet.name) ?? `#${sheetId}`;
    const toastMoves = verifiedMoveLinks;

    if (pending.action === 'submit' && currentState === 'Submitted') {
      showWorkflowToast({
        kind: 'success',
        title: t('expenses.workflow.submittedToast', { defaultValue: 'Expense report submitted' }),
        description: toastLabel,
        action: decision.can('approve')
          ? {
              label: t('expenses.workflow.approveReport'),
              onClick: () => {
                pendingActionRef.current = { sheetId, fromState: 'Submitted', action: 'approve' };
                decision.open('approve', sheet);
              },
            }
          : {
              label: t('expenses.workflow.approvalTimeline'),
              onClick: () => setActiveTab('approvals'),
            },
      });
    } else if (pending.action === 'approve' && currentState === 'Approved') {
      showWorkflowToast({
        kind: 'success',
        title: t('expenses.workflow.approvedToast', { defaultValue: 'Expense report approved' }),
        description: toastLabel,
        action: {
          label: t('expenses.workflow.postReport'),
          onClick: () => {
            pendingActionRef.current = { sheetId, fromState: 'Approved', action: 'postReport' };
            finance.open('postReport', sheet);
          },
        },
      });
    } else if (pending.action === 'postReport' && currentState === 'Posted') {
      const postMove = toastMoves.find((m) => m.kind === 'journal') ?? toastMoves[0];
      showWorkflowToast({
        kind: 'success',
        title: t('expenses.workflow.postedToast', { defaultValue: 'Expense report posted' }),
        description: toastLabel,
        action: postMove
          ? {
              label: t('expenses.workflow.viewAccounting', { defaultValue: 'View accounting' }),
              onClick: () => router.push(postMove.href),
            }
          : {
              label: t('expenses.workflow.reimburseReport'),
              onClick: () => {
                pendingActionRef.current = { sheetId, fromState: 'Posted', action: 'reimburseReport' };
                finance.open('reimburseReport', sheet);
              },
            },
      });
    } else if (pending.action === 'reimburseReport' && currentState === 'Done') {
      const reimbMove = toastMoves.find((m) => m.kind === 'reimbursement') ?? toastMoves[0];
      showWorkflowToast({
        kind: 'success',
        title: t('expenses.workflow.reimbursedToast', { defaultValue: 'Reimbursement recorded' }),
        description: toastLabel,
        action: reimbMove
          ? {
              label: t('expenses.workflow.viewAccounting', { defaultValue: 'View accounting' }),
              onClick: () => router.push(reimbMove.href),
            }
          : undefined,
      });
    }
  }, [sheetId, currentState, sheet, verifiedMoveLinks, decision, finance, router, setActiveTab, t]);

  if (!sourcesReady && !isLoading) return <ModuleDataNotice state={sheetsRead.state} />;

  if (!sheet) {
    if (isLoading) {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="expense-report-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="expense-report-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('expenses.page.notFound', { defaultValue: 'Expense report not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('expenses.page.notFoundHint', { defaultValue: 'It may have been deleted, or belong to another organization.' })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={buildModuleTabHref('expenses', 'expense-sheets')} />} nativeButton={false}>
            {t('expenses.page.backToReports', { defaultValue: 'Back to expense reports' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const id = BigInt(sheetId);
  const state = expenseSheetState.id(sheet.state) ?? '';
  const label = entityScalarText(sheet.name) ?? `#${sheetId}`;
  const status = expenseReportStatusBar(sheet, t);

  const sheetTable = expenseSheetsTableConfig(t);
  const sheetColumns = sheetTable.view.mode === 'table' ? sheetTable.view.columns : [];
  const detailConfig = {
    mode: 'detail' as const,
    sections: [{ id: 'report', fields: sheetColumns.filter((column) => column.key !== 'name').map(({ width: _width, ...field }) => field) }],
  };

  const confirmTitle: Record<ExpenseReportDecision, string> = {
    submit: t('expenses.workflow.submitReport'),
    approve: t('expenses.workflow.approveReport'),
    refuse: t('expenses.workflow.refuseReport'),
  };

  const busy = decision.isPending || finance.isPending;
  const financeKinds = financeKindsFor(sheet.state);
  const secondaryFinanceKinds = financeKinds.filter((kind) => kind === 'projectRebill');
  const primaryFinanceKinds = financeKinds.filter((kind) => kind !== 'projectRebill');
  const statusLabel = status.terminal?.label ?? status.steps.find((step) => step.id === status.current)?.label ?? state;
  const sheetCurrencyId = sheet.currencyId ?? sheet.currency_id;
  const sheetCurrencyRow = (currencies as unknown as Row[]).find((row) => String(row.id) === String(sheetCurrencyId));
  const sheetCurrencyCode = resolveCurrencyCode(sheetCurrencyRow?.code ?? sheetCurrencyId);
  const displaySheet = withDraftSheetTotalFallback(sheet, expenses);
  const rawTotalAmount = displaySheet.totalAmount ?? displaySheet.total_amount;
  const totalAmountLabel =
    rawTotalAmount != null && rawTotalAmount !== '' && Number.isFinite(Number(rawTotalAmount))
      ? formatCurrencyAmount(Number(rawTotalAmount), sheetCurrencyCode)
      : '—';
  const formatSheetDate = (value: unknown) =>
    formatTimestampLike(value)?.toLocaleDateString(undefined, { dateStyle: 'medium' }) ?? '—';

  const lineTable = expensesTableConfig(t);
  const lineColumns = lineTable.view.mode === 'table' ? lineTable.view.columns : [];

  const openDecision = (kind: ExpenseReportDecision) => {
    pendingActionRef.current = { sheetId, fromState: state, action: kind };
    decision.open(kind, sheet);
  };
  const openFinance = (kind: FinanceKind) => {
    pendingActionRef.current = { sheetId, fromState: state, action: kind };
    finance.open(kind, sheet);
  };

  const railNextStep =
    state === 'Draft' && decision.can('submit')
      ? {
          title: t('expenses.page.nextStep.submitTitle', { defaultValue: 'Submit for approval' }),
          description: t('expenses.page.nextStep.submitDesc', { defaultValue: 'Send this draft expense report to the approval queue.' }),
          actionLabel: confirmTitle.submit,
          onAction: () => openDecision('submit'),
        }
      : state === 'Submitted' && decision.can('approve')
        ? {
            title: t('expenses.page.nextStep.approveTitle', { defaultValue: 'Approve expense report' }),
            description: t('expenses.page.nextStep.approveDesc', { defaultValue: 'Review submitted expense lines and approve to unlock posting.' }),
            actionLabel: confirmTitle.approve,
            onAction: () => openDecision('approve'),
          }
        : primaryFinanceKinds.includes('postReport')
          ? {
              title: t('expenses.page.nextStep.postTitle', { defaultValue: 'Post journal entry' }),
              description: t('expenses.page.nextStep.postDesc', { defaultValue: 'Post this approved expense report to accounting before reimbursement.' }),
              actionLabel: t('expenses.workflow.postReport'),
              onAction: () => openFinance('postReport'),
            }
          : primaryFinanceKinds.includes('reimburseReport')
            ? {
                title: t('expenses.page.nextStep.reimburseTitle', { defaultValue: 'Reimburse employee' }),
                description: t('expenses.page.nextStep.reimburseDesc', { defaultValue: 'Record the reimbursement payment for this posted expense report.' }),
                actionLabel: t('expenses.workflow.reimburseReport'),
                onAction: () => openFinance('reimburseReport'),
              }
            : null;

  return (
    <CurrencyFormatProvider currencies={currencies} rowCurrencyKey="currencyId">
      <RecordPage
        testIdPrefix="expense-report"
        breadcrumbs={[
          { label: t('nav.expenses', { defaultValue: 'Expenses' }), href: '/expenses' },
          { label: t('expenses.expenseReports.title'), href: buildModuleTabHref('expenses', 'expense-sheets') },
          { label },
        ]}
        title={label}
        subtitle={String(sheet.employeeName ?? '').trim() || undefined}
        badge={
          <Badge variant={status.terminal ? 'destructive' : 'secondary'}>
            {status.terminal?.label ?? status.steps.find((step) => step.id === status.current)?.label ?? state}
          </Badge>
        }
        statusBar={<StatusBar steps={status.steps} current={status.current} terminal={status.terminal} />}
        pager={pager}
        smartButtons={
          <SmartButtons
            testIdPrefix="expense-report"
            buttons={[
              {
                id: 'expenses',
                label: t('expenses.expenses.title', { defaultValue: 'Expenses' }),
                count: expenses.length,
                icon: <ListOrdered className="h-4 w-4" />,
                onClick: () => setActiveTab('expenses'),
              },
              ...verifiedMoveLinks.map((move) => ({
                id: `move-${move.kind}-${move.id}`,
                label: MOVE_LABEL[move.kind] ?? move.kind,
                count: 1,
                icon: <FileText className="h-4 w-4" />,
                href: move.href,
              })),
            ]}
          />
        }
        actions={
          <>
            <AskAboutRecordButton entityType="hr_expense_sheet" recordId={sheetId} label={label} activeTab={activeTab} />
            {state === 'Submitted' ? (
              <Button variant="outline" size="sm" disabled={busy || !decision.can("refuse")} data-testid="expense-report-refuse" onClick={() => openDecision('refuse')}>
                {confirmTitle.refuse}
              </Button>
            ) : null}
            {secondaryFinanceKinds.map((kind) => (
              <Button
                key={kind}
                size="sm"
                variant="outline"
                disabled={busy}
                data-testid="expense-report-rebill"
                onClick={() => openFinance(kind)}
              >
                {t(`expenses.workflow.${kind}`)}
              </Button>
            ))}
            {state === 'Draft' ? (
              <Button size="sm" disabled={busy || !decision.can("submit")} data-testid="expense-report-submit" onClick={() => openDecision('submit')}>
                {confirmTitle.submit}
              </Button>
            ) : null}
            {state === 'Submitted' ? (
              <Button size="sm" disabled={busy || !decision.can("approve")} data-testid="expense-report-approve" onClick={() => openDecision('approve')}>
                {confirmTitle.approve}
              </Button>
            ) : null}
            {primaryFinanceKinds.map((kind) => (
              <Button
                key={kind}
                size="sm"
                variant="default"
                disabled={busy}
                data-testid={`expense-report-${kind === 'postReport' ? 'post' : 'reimburse'}`}
                onClick={() => openFinance(kind)}
              >
                {t(`expenses.workflow.${kind}`)}
              </Button>
            ))}
          </>
        }
        rail={
          <>
            {railNextStep ? (
              <RecordNextStepCard
                testId="expense-report-rail-next-step"
                title={railNextStep.title}
                description={railNextStep.description}
                actionLabel={railNextStep.actionLabel}
                onAction={railNextStep.onAction}
                disabled={busy}
              />
            ) : null}
            <section
              className={workspaceStyles.surface}
              aria-label={t('expenses.page.summary', { defaultValue: 'Report summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-sm font-semibold tracking-[-0.01em] text-foreground">
                  {t('expenses.page.summary', { defaultValue: 'Report summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-sm">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('expenses.expenseReports.columns.employeeId')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">
                    {String(sheet.employeeName ?? '').trim() || '—'}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('expenses.expenseReports.columns.state')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{statusLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('expenses.expenseReports.columns.totalAmount')}</dt>
                  <dd className="min-w-0 truncate text-right font-semibold tabular-nums text-foreground">{totalAmountLabel}</dd>
                </div>
                {sheetCurrencyCode ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('common.currency', { defaultValue: 'Currency' })}</dt>
                    <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{sheetCurrencyCode}</dd>
                  </div>
                ) : null}
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('expenses.expenseReports.columns.accountingDate')}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {formatSheetDate(sheet.accountingDate ?? sheet.accounting_date)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('expenses.expenseReports.columns.createdAt')}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {formatSheetDate(sheet.createdAt ?? sheet.created_at)}
                  </dd>
                </div>
              </dl>
            </section>
            <section
              className={workspaceStyles.surface}
              aria-label={t('common.related', { defaultValue: 'Related' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-sm font-semibold tracking-[-0.01em] text-foreground">
                  {t('common.related', { defaultValue: 'Related' })}
                </h2>
              </div>
              <div className="divide-y divide-divider text-sm">
                <button
                  type="button"
                  onClick={() => setActiveTab('expenses')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('expenses.expenses.title', { defaultValue: 'Expenses' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{expenses.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('approvals')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('expenses.workflow.approvalTimeline')}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {timeline.isLoading ? '…' : timeline.rows.length}
                  </span>
                </button>
                {journalLinks?.status === 'ready' ? (
                  verifiedMoveLinks.map((move) => (
                    <Link
                      key={`${move.kind}-${move.id}`}
                      href={move.href}
                      data-testid={`expense-report-journal-${move.kind}-${move.id}`}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                    >
                      <span className="truncate text-muted-foreground">{MOVE_LABEL[move.kind] ?? move.kind}</span>
                      <span className="shrink-0 font-medium tabular-nums text-primary">{move.label}</span>
                    </Link>
                  ))
                ) : journalLinks ? (
                  <div className="px-4 py-2.5">
                    <CrossRecordLinks testIdPrefix="expense-report-journal" result={journalLinks} />
                  </div>
                ) : null}
              </div>
            </section>
          </>
        }
        activeTab={activeTab}
        onTabChange={setActiveTab}
        tabs={[
          {
            id: 'overview',
            label: t('common.overview', { defaultValue: 'Overview' }),
            content: <EntityDetail config={detailConfig} data={displaySheet} />,
          },
          {
            id: 'expenses',
            label: t('expenses.expenses.title', { defaultValue: 'Expenses' }),
            content: expensesRead.state.status !== 'ready' ? <ModuleDataNotice state={expensesRead.state} /> : (
              <EntityView
                config={{ ...expensesTableConfig(t), title: '', description: undefined }}
                data={expenses}
                useCard={false}
                onRowClick={(row) => {
                  const id = parseRecordId(row.id);
                  if (id && canReviewLine && currentReportLine(expenses, sheet, id, orgId, operatingCompanyId)) {
                    setLineSelection({ scope: lineScope, id });
                  } else {
                    showWorkflowToast({ kind: 'info', title: t('common.recordsUnavailable') });
                  }
                }}
              />
            ),
          },
          {
            id: 'approvals',
            label: t('expenses.workflow.approvalTimeline'),
            content: (
              <div className="max-w-2xl space-y-3" data-testid="expense-report-approvals">
                {state === 'Refused' && <p className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding) text-sm" role="note">{t('expenses.workflow.refusedLines')}</p>}
                {state && state !== 'Draft' && sourcesReady && decision.can('approve') && companyWorkflowRows([sheet], orgId, operatingCompanyId).length === 1 && (
                  <SubmissionReview kind="expense" subjectId={sheetId} organizationId={orgId} companyId={operatingCompanyId} />
                )}
                <div className="rounded-(--panel-radius) border p-(--panel-padding) text-sm space-y-1">
                  <div>
                    <span className="text-muted-foreground">{t('expenses.workflow.timelineSubmittedBy')}: </span>
                    {String(sheet.submittedBy ?? sheet.submitted_by ?? '—')}
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('expenses.workflow.timelineApprover')}: </span>
                    {String(sheet.approverId ?? sheet.approver_id ?? '—')}
                  </div>
                </div>
                {timeline.isLoading ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
                {timeline.isError ? <div role="alert" className="space-y-2">
                  <p>{t('expenses.workflow.timelineUnavailable')}</p>
                  <Button variant="outline" size="sm" onClick={() => { void timeline.refetch() }} disabled={timeline.isFetching}>{t('common.retry')}</Button>
                </div> : null}
                {!timeline.isLoading && !timeline.isError && timeline.rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('expenses.workflow.noApprovalRequests')}</p>
                ) : null}
                {!timeline.isError && timeline.rows.map((row) => (
                  <div key={String(row.id)} className="rounded-(--panel-radius) border p-(--panel-padding) text-sm space-y-1">
                    <div className="font-medium">{String(row.summary ?? row.action ?? 'Approval')}</div>
                    <div className="text-muted-foreground">
                      {String(row.status ?? 'pending')} · {String(row.action ?? '')}
                    </div>
                    {row.rejectReason || row.reject_reason || row.decisionComment || row.decision_comment ?
                      <p className="text-destructive">{String(row.rejectReason ?? row.reject_reason ?? row.decisionComment ?? row.decision_comment)}</p> : null}
                  </div>
                ))}
              </div>
            ),
          },
          {
            id: 'discussion',
            label: t('expenses.page.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="max-w-2xl" data-testid="expense-report-discussion">
                <RecordChatter organizationId={organizationId} resModel="hr_expense_sheet" resId={id} recordTitle={label} />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('businessHistory.title', { defaultValue: 'History & sources' }),
            content: <RecordAuditTab tableName="hr_expense_sheet" recordId={sheetId} />,
          },
        ]}
      />

      <EntityRecordSheet
        open={selectedLine != null}
        onOpenChange={(open) => !open && setLineSelection(null)}
        record={selectedLine}
        config={{
          titleKey: 'name',
          statusKey: 'state',
          wide: true,
          overviewContent: (record) => {
            const lineJournalLinks = expenseJournalLinks(
              record,
              { organizationId: orgId, companyId: operatingCompanyId },
              sheetsRead.rows,
              canReadAccountMoves ? accountMovesRead.rows : undefined,
              { sheets: sheetsRead.state.status, moves: accountMovesAccess },
            );
            return (
              <FinanceReviewWorkspace
                editorLabel={t('financeReview.savedDetails', { defaultValue: 'Saved details' })}
                editor={(
                  <div className="flex flex-col gap-4">
                    <EntityDetail config={{ mode: "detail", sections: [{ id: "line", fields: lineColumns.filter((column) => column.key !== "name").map(({ width: _width, ...field }) => field) }] }} data={record} />
                    <div className="space-y-1.5 rounded-(--panel-radius) border border-border p-2.5" data-testid="expense-line-linked-accounting">
                      <p className="text-xs font-medium text-foreground">
                        {t('expenses.workflow.linkedJournalEntries', { defaultValue: 'Linked accounting entries' })}
                      </p>
                      <CrossRecordLinks
                        testIdPrefix="expense-line-journal-handoff"
                        result={lineJournalLinks}
                        emptyLabel={t('expenses.workflow.noLinkedJournals', { defaultValue: 'No posted journal entries yet' })}
                      />
                    </div>
                  </div>
                )}
                preview={<ExpenseSourcePreview organizationId={orgId} companyId={operatingCompanyId} record={record} />}
              />
            );
          },
          detailConfig: {
            mode: 'detail',
            sections: [
              {
                id: 'line',
                fields: lineColumns
                  .filter((column) => column.key !== 'name')
                  .map(({ width: _width, ...field }) => field),
              },
            ],
          },
          auditTableName: 'hr_expense',
          discussion: { resModel: 'hr_expense' },
        }}
      />

      {finance.modal}

      {decision.error && <p role="alert" className="text-sm text-destructive">{decision.error}</p>}
      {decision.modal}

    </CurrencyFormatProvider>
  );
}
