'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import {
  dashboardActivityRanges,
  newActivityForm,
  newContactForm,
  newLeadForm,
  newOpportunityForm,
  percentChange,
  useCurrencyFormat,
  type EntityRow,
  type FormConfig,
  type ModuleConfig,
  type TimeRangeValue,
} from '@lumiere/ui';
import { mapDashboardWidgets, withDashboardSections } from '@lumiere/ui/lib/dashboard-sections';
import { moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import type { KpiTileDef } from '@lumiere/ui/lib/kpi-tiles';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { stbTimestampFromDate } from '@lumiere/erp-shared/stb-timestamp';
import type { CreateCrmForecastSnapshotParams } from '@lumiere/stdb/types';
import { contactPrimaryLabel } from '@lumiere/stdb/read-models';
import { groupBy } from '@/lib/utils';
import { crmContactListRow, crmLeadListRow } from '@/lib/crm-list-rows';
import type { InsightPeriodRange } from '../../../../components/module-insights';
import { opportunityKpis } from '../opportunity-kpis';
import { leadStageLabel, leadStateRaw, oppIsClosed } from '../lib/crm-row-helpers';
import type { CrmDataState } from '../hooks/use-crm-data';
import type { CrmFormsState } from '../hooks/use-crm-forms';

export interface UseCrmDashboardSectionsParams {
  moduleConfig: ModuleConfig;
  orgId: bigint;
  operatingCompanyId: bigint;
  dashboardTimeRange: TimeRangeValue;
  insightPeriodRange: InsightPeriodRange | null;
  crmData: CrmDataState;
  crmForms: CrmFormsState;
  navigateToLeadsByState: (category: string) => void;
  setQuickActionForm: (value: { form: FormConfig; action: string } | null) => void;
}

export function useCrmDashboardSections({
  moduleConfig,
  orgId,
  operatingCompanyId,
  dashboardTimeRange,
  insightPeriodRange,
  crmData,
  crmForms,
  navigateToLeadsByState,
  setQuickActionForm,
}: UseCrmDashboardSectionsParams) {
  const { t } = useTranslation();
  const { locale } = useCurrencyFormat();
  const {
    leads,
    opportunitiesRead,
    opportunities,
    opportunitiesLoading,
    opportunityLines,
    contacts,
    contactNamesForLists,
    contactTags,
    contactCategories,
    contactSegments,
    activities,
    opportunityStages,
    stageById,
    enrichedOpportunities,
    currenciesQuery,
    kpiCurrencies,
    forecastSnapshotsQuery,
    createForecastSnapshot,
  } = crmData;
  const { opportunityStageOptions } = crmForms;

  const liveSections = useMemo(() => {
    const { startMs, endMs, previousRange, inCurrentRange, inPreviousRange } =
      dashboardActivityRanges(dashboardTimeRange);

    const isActiveLead = (row: EntityRow) => {
      const s = leadStateRaw(row);
      return s !== 'lost' && s !== 'won' && s !== 'converted';
    };

    const currentActiveLeads = leads.filter(
      (l) => isActiveLead(l as EntityRow) && inCurrentRange(l as EntityRow),
    ).length;
    const previousActiveLeads = leads.filter(
      (l) => isActiveLead(l as EntityRow) && inPreviousRange(l as EntityRow),
    ).length;

    const currentOpenOpportunities = opportunities.filter(
      (o) => !oppIsClosed(o as EntityRow) && inCurrentRange(o as EntityRow),
    );
    const previousOpenOpportunities = opportunities.filter(
      (o) => !oppIsClosed(o as EntityRow) && inPreviousRange(o as EntityRow),
    );

    const currentPipelineValue = currentOpenOpportunities.reduce(
      (s, o) => s + Number(o.expectedRevenue ?? 0),
      0,
    );
    const previousPipelineValue = previousOpenOpportunities.reduce(
      (s, o) => s + Number(o.expectedRevenue ?? 0),
      0,
    );
    const currentWeightedPipeline = currentOpenOpportunities.reduce((s, o) => {
      const revenue = Number(o.expectedRevenue ?? 0);
      const probability = Number(o.probability ?? 0);
      return s + revenue * (probability / 100);
    }, 0);
    const wonWithCampaign = opportunities.filter((o) => {
      const row = o as EntityRow;
      return (
        (row.isWon === true || row.is_won === true) &&
        inCurrentRange(row) &&
        (row.campaignId ?? row.campaign_id) != null
      );
    });
    const attributionByCampaign = Object.entries(
      groupBy(wonWithCampaign, (o) =>
        String((o as EntityRow).campaignId ?? (o as EntityRow).campaign_id ?? '—'),
      ),
    )
      .map(([campaignId, items]) => ({
        label: `Campaign ${campaignId}`,
        value: items.reduce(
          (sum, item) =>
            sum + Number((item as EntityRow).expectedRevenue ?? (item as EntityRow).expected_revenue ?? 0),
          0,
        ),
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 4);

    const openOpportunities = currentOpenOpportunities;
    return mapDashboardWidgets(moduleConfig, (w) => {
      if (w.type === 'stat-cards') {
        return {
          ...w,
          data: {
            stats: [
              {
                label: t('crm.dashboard.activeLeads'),
                value: String(currentActiveLeads),
                change: previousRange
                  ? percentChange(currentActiveLeads, previousActiveLeads)
                  : undefined,
                icon: 'Users',
              },
              {
                label: t('crm.dashboard.pipelineValue'),
                value: `$${currentPipelineValue.toLocaleString()}`,
                change: previousRange
                  ? percentChange(currentPipelineValue, previousPipelineValue)
                  : undefined,
                icon: 'TrendingUp',
              },
              {
                label: t('crm.dashboard.weightedPipeline', 'Weighted pipeline'),
                value: `$${Math.round(currentWeightedPipeline).toLocaleString()}`,
                icon: 'Target',
              },
              {
                label: t('crm.dashboard.openOpportunities'),
                value: String(openOpportunities.length),
                change: previousRange
                  ? percentChange(currentOpenOpportunities.length, previousOpenOpportunities.length)
                  : undefined,
                icon: 'Users',
              },
            ],
          },
        };
      }
      if (w.type === 'quick-actions') {
        const handlers: Record<string, () => void> = {
          create_lead: () => setQuickActionForm({ form: newLeadForm(t), action: 'createLead' }),
          create_opportunity: () =>
            setQuickActionForm({
              form: newOpportunityForm(t, opportunityStageOptions),
              action: 'createOpportunity',
            }),
          create_contact: () =>
            setQuickActionForm({ form: newContactForm(t), action: 'createContact' }),
          log_activity: () =>
            setQuickActionForm({ form: newActivityForm(t), action: 'createActivity' }),
          create_forecast_snapshot: () => {
            if (!operatingCompanyId || operatingCompanyId === 0n || createForecastSnapshot.isPending)
              return;
            const snapshotStart = insightPeriodRange?.startMs ?? startMs;
            const snapshotEnd = insightPeriodRange?.endMs ?? endMs;
            if (
              !Number.isFinite(snapshotStart) ||
              !Number.isFinite(snapshotEnd) ||
              snapshotEnd <= snapshotStart
            ) {
              showWorkflowToast({
                kind: 'error',
                title: t('common.error.title'),
                description: t('moduleInsights.forecastFinitePeriod', {
                  defaultValue:
                    'Choose a custom date range or a calendar preset before creating a forecast snapshot.',
                }),
              });
              return;
            }
            createForecastSnapshot
              .mutateAsync({
                companyId: operatingCompanyId,
                params: {
                  periodStart: stbTimestampFromDate(new Date(snapshotStart)),
                  periodEnd: stbTimestampFromDate(new Date(snapshotEnd)),
                  ownerId: undefined,
                  metadata: undefined,
                } satisfies CreateCrmForecastSnapshotParams,
              })
              .then(() => {
                showWorkflowToast({
                  kind: 'success',
                  title: t('crm.dashboard.forecastSaved', {
                    defaultValue: 'Forecast snapshot saved',
                  }),
                });
                return forecastSnapshotsQuery.refetch();
              })
              .catch((error: unknown) => {
                showWorkflowToast({
                  kind: 'error',
                  title: t('common.error.title'),
                  description: error instanceof Error ? error.message : String(error),
                });
              });
          },
        };
        return {
          ...w,
          data: {
            ...w.data,
            actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
          },
        };
      }
      if (w.id === 'crm-by-stage') {
        const stageGroups = groupBy(leads, (l) => leadStageLabel(l as EntityRow));
        const stageValues = Object.entries(stageGroups)
          .map(([stage, items]) => ({ stage, Count: items.length }))
          .sort((a, b) => b.Count - a.Count);
        return {
          ...w,
          data: {
            ...(w.data as EntityRow),
            values: stageValues,
            onCategoryClick: navigateToLeadsByState,
          },
        };
      }
      if (w.id === 'crm-opportunity-funnel') {
        const funnelColors = [
          'hsl(var(--chart-1))',
          'hsl(var(--chart-2))',
          'hsl(var(--chart-3))',
          'hsl(var(--chart-4))',
          'hsl(var(--chart-5))',
          'hsl(var(--destructive))',
        ];
        const orderedStages = [...opportunityStages]
          .filter((s) => {
            const row = s as EntityRow;
            return row.isActive !== false && row.is_active !== false;
          })
          .sort(
            (a, b) =>
              Number((a as EntityRow).sequence ?? 0) - Number((b as EntityRow).sequence ?? 0),
          );
        const oppByStageId = groupBy(openOpportunities, (o) =>
          String((o as EntityRow).stageId ?? (o as EntityRow).stage_id ?? ''),
        );
        const stages = orderedStages.map((s, index) => {
          const row = s as EntityRow;
          const stageId = String(row.id ?? '');
          return {
            name: String(row.name ?? '—'),
            value: (oppByStageId[stageId] ?? []).length,
            color: funnelColors[index % funnelColors.length],
          };
        });
        return {
          ...w,
          title: t('crm.dashboard.opportunityFunnel'),
          data: { stages },
        };
      }
      if (w.id === 'crm-pipeline-health') {
        const stageGroups = groupBy(openOpportunities, (o) =>
          String((o as EntityRow).stageId ?? '0'),
        );
        const stages = Object.entries(stageGroups)
          .map(([stageId, items]) => ({
            label: stageById.get(stageId) ?? '—',
            count: items.length,
          }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 4);
        const attributionMetrics = attributionByCampaign.map((row, i) => ({
          label: row.label,
          value: Math.round(row.value),
          max: Math.max(attributionByCampaign[0]?.value ?? 1, 1),
          color: ['hsl(var(--chart-3))', 'hsl(var(--chart-1))', 'hsl(var(--chart-2))', 'hsl(var(--chart-4))'][i] ?? 'hsl(var(--chart-3))',
        }));
        const colors = ['hsl(var(--chart-1))', 'hsl(var(--chart-2))', 'hsl(var(--chart-3))', 'hsl(var(--chart-4))'];
        const maxCount = stages[0]?.count ?? 1;
        const metrics = [
          ...stages.map((s, i) => ({
            label: s.label,
            value: s.count,
            max: maxCount,
            color: colors[i] ?? 'hsl(var(--chart-1))',
          })),
          ...attributionMetrics,
        ];
        return {
          ...w,
          title: t('crm.dashboard.pipelineHealthAttribution', 'Pipeline & attribution'),
          data: { metrics },
        };
      }
      if (w.id === 'crm-recent-contacts') {
        const recentRows = contacts.slice(0, 4).map((c) => {
          const row = c as EntityRow;
          const primary = contactPrimaryLabel(row).trim();
          const companyRow =
            c.companyId != null
              ? contacts.find((other) => String(other.id) === String(c.companyId))
              : undefined;
          return {
            name: primary || String(c.name ?? ''),
            company: companyRow
              ? contactPrimaryLabel(companyRow as EntityRow).trim() || '—'
              : '—',
            stage: '—',
            value: '—',
            lastContact: '—',
          };
        });
        return { ...w, data: { ...(w.data as EntityRow), rows: recentRows } };
      }
      return w;
    });
  }, [
    leads,
    opportunities,
    contacts,
    moduleConfig,
    opportunityStageOptions,
    stageById,
    dashboardTimeRange,
    insightPeriodRange,
    t,
    navigateToLeadsByState,
    opportunityStages,
    forecastSnapshotsQuery.refetch,
    createForecastSnapshot,
    operatingCompanyId,
    setQuickActionForm,
  ]);

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: withDashboardSections(moduleConfig, liveSections).tabs,
      }) as ModuleConfig,
    [moduleConfig, liveSections],
  );

  const opportunityNames = useMemo(
    () => new Map(enrichedOpportunities.map((row) => [String(row.id), row.name])),
    [enrichedOpportunities],
  );
  const data = useMemo(
    () => ({
      leads: leads.map((row) =>
        crmLeadListRow(row, contactNamesForLists),
      ) as unknown as EntityRow[],
      opportunities: enrichedOpportunities,
      'opportunity-lines': opportunityLines.map((row) => ({
        ...row,
        opportunityName: opportunityNames.get(String(row.opportunityId ?? row.opportunity_id ?? '')),
      })),
      contacts: contacts.map((row) =>
        crmContactListRow(row, contactNamesForLists),
      ) as unknown as EntityRow[],
      activities: activities as unknown as EntityRow[],
      'contact-tags': contactTags as unknown as EntityRow[],
      'contact-categories': contactCategories as unknown as EntityRow[],
      'contact-segments': contactSegments as unknown as EntityRow[],
    }),
    [
      leads,
      enrichedOpportunities,
      opportunityLines,
      opportunityNames,
      contacts,
      contactNamesForLists,
      activities,
      contactTags,
      contactCategories,
      contactSegments,
    ],
  );

  const kpiStrips = useMemo<Record<string, { tiles: KpiTileDef[]; loading?: boolean }>>(
    () => ({
      opportunities: {
        tiles: opportunityKpis(enrichedOpportunities, {
          t,
          now: new Date(),
          locale,
          currencyRows: kpiCurrencies,
          sourceState: opportunitiesRead.state,
          currencyState: moduleQueryState(currenciesQuery),
          scope: { organizationId: orgId, companyId: operatingCompanyId },
        }),
        loading: opportunitiesLoading,
      },
    }),
    [
      enrichedOpportunities,
      kpiCurrencies,
      opportunitiesLoading,
      opportunitiesRead.state,
      currenciesQuery,
      orgId,
      operatingCompanyId,
      t,
      locale,
    ],
  );

  return { liveSections, config, data, kpiStrips };
}
