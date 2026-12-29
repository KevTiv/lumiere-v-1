'use client';

import { useCallback, useMemo, useState } from 'react';
import { useErpSession } from '@lumiere/erp-session';
import Link from 'next/link';
import { AskAboutRecordButton } from '../../../../../components/ask-about-record-button';
import { RecordHeaderActions } from '../../../../../components/record-header-actions';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ClipboardCheck, Wrench } from 'lucide-react';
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
  FormModal,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordPage,
  SmartButtons,
  assignFleetDriverForm,
  buildModuleTabHref,
  fleetInspectionsTableConfig,
  fleetServiceRecordsTableConfig,
  fleetVehiclesTableConfig,
  mergeFieldDefaultValues,
  recordFleetInspectionForm,
  recordFleetServiceForm,
  type EntityViewConfig,
  type FormConfig,
} from '@lumiere/ui';
import { Badge } from '@lumiere/ui/components/badge';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { canUseModuleData } from '@lumiere/ui/lib/module-data-state';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import type { FleetVehicle } from '@lumiere/stdb/types';
import { accountAccountRowsToSelectOptions, accountJournalRowsToSelectOptions } from '@/lib/form-lookup';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { useFleetModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId } from '@/lib/org-scoped';
import { VehicleLocationMap } from './vehicle-location-map';
import { useFleetActions } from '../../fleet-actions';
import { vehicleStatusLabels, vehicleStatusValue } from '@lumiere/ui/lib/fleet-state';
import { rowsOfVehicle } from '../../fleet-record';
import { useFleetWorkspace } from '../../use-fleet-workspace';
import { fleetMaintenanceEntries, fleetVehicleChoiceLabel } from '../../fleet-workspace';
import { FleetDriverPreview } from "../../fleet-driver-preview";
import { FleetRecoveryNotice } from '../../fleet-recovery-notice';
import { canRecordFleetServiceWith } from '../../fleet-service-setup';
import { FleetServiceSetupNotice } from '../../fleet-service-setup-notice';

interface VehiclePageClientProps {
  vehicleId: string;
  initialVehicles?: FleetVehicle[];
  organizationId?: number;
}

type Row = Record<string, unknown>;
type FormKind = 'assign' | 'service' | 'inspection';

const TAB_IDS = ['overview', 'service', 'inspections', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

function recordDetailConfig(table: EntityViewConfig, sectionId: string) {
  const columns = table.view.mode === 'table' ? table.view.columns : [];
  return {
    mode: 'detail' as const,
    sections: [{
      id: sectionId,
      fields: columns
        .filter((column) => column.key !== 'id')
        .map(({ layout: _layout, width: _width, ...field }) => field),
    }],
  };
}

function FleetHistoryRecords({
  config,
  rows,
  recordId,
  state,
}: {
  config: EntityViewConfig;
  rows: Row[];
  recordId: string | null;
  state: ReturnType<typeof useFleetWorkspace>['states']['service'];
}) {
  const selected = rows.find((row) => row.id != null && String(row.id) === recordId);
  return (
    <>
      <ModuleDataNotice state={state} />
      {canUseModuleData(state) && (
        <>
          {selected && (
            <section aria-label={`${config.title} #${recordId}`} data-testid="fleet-timeline-record" className="mb-4 space-y-3">
              <h2 className="text-sm font-semibold">#{recordId}</h2>
              <EntityDetail config={recordDetailConfig(config, 'maintenance')} data={selected} />
            </section>
          )}
          <EntityView config={{ ...config, title: '', description: undefined }} data={rows} useCard={false} />
        </>
      )}
    </>
  );
}

export function VehiclePageClient(props: VehiclePageClientProps) {
  const { identity, activeCompanyId, activeCompanyReady } = useErpSession();
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <VehiclePageLoaded key={`${identity}:${props.organizationId}:${activeCompanyReady}:${activeCompanyId}:${props.vehicleId}`} {...props} organizationId={props.organizationId} />;
}

function VehiclePageLoaded({
  vehicleId,
  initialVehicles,
  organizationId,
}: VehiclePageClientProps & { organizationId: number }) {
  useFleetModuleSubscription();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const workspace = useFleetWorkspace(organizationId, initialVehicles);
  const { orgId, company, vehicles, serviceRecords, inspections, serviceChoices, employeeChoices: employees } = workspace;
  const fleetActions = useFleetActions(orgId, company, employees.map((row) => String(row.id)));
  const { checkPermission, permissionsReady } = useRBAC();
  const canWrite = permissionsReady !== false && checkPermission('fleet_vehicle', 'write').allowed;

  const [form, setForm] = useState<FormKind | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const vehicle = useMemo(
    () => (vehicles as unknown as Row[]).find((row) => String(row.id) === vehicleId),
    [vehicles, vehicleId],
  );
  const ownService = useMemo(() => rowsOfVehicle(serviceRecords as unknown as Row[], vehicleId), [serviceRecords, vehicleId]);
  const ownInspections = useMemo(() => rowsOfVehicle(inspections as unknown as Row[], vehicleId), [inspections, vehicleId]);

  const navigation = useRecordNavigation<Row>({
    rows: vehicles as unknown as Row[],
    currentId: vehicleId,
    basePath: '/fleet/vehicles',
    labelOf: (row) => String(row.name || row.id),
  });

  const requestedTab = searchParams.get('tab');
  const activeTab: TabId = (TAB_IDS as readonly string[]).includes(requestedTab ?? '')
    ? (requestedTab as TabId)
    : 'overview';
  const setActiveTab = useCallback(
    (tab: string) => {
      const next = new URLSearchParams(searchParams.toString());
      next.delete('record');
      if (tab === 'overview') next.delete('tab');
      else next.set('tab', tab);
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  if (workspace.scopeState.status !== 'ready') return workspace.scopeState.status === 'loading'
    ? (
      <div
        role="status"
        aria-busy="true"
        aria-label={t('common.loading', { defaultValue: 'Loading…' })}
        data-testid="vehicle-page-loading"
      >
        <span className="sr-only">{t('common.loading', { defaultValue: 'Loading…' })}</span>
        <PageSkeleton kind="record" aria-label={t('common.loading', { defaultValue: 'Loading…' })} role={undefined} />
      </div>
    )
    : <ModuleDataNotice state={workspace.scopeState} />;
  if (!canUseModuleData(workspace.states.vehicles)) return <ModuleDataNotice state={workspace.states.vehicles} />;

  if (!vehicle) {
    if (workspace.states.vehicles.status === 'partial') return <ModuleDataNotice state={workspace.states.vehicles} />;
    if (workspace.states.vehicles.status === 'loading') {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="vehicle-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="vehicle-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('fleet.page.notFound', { defaultValue: 'Vehicle not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('fleet.page.notFoundHint', { defaultValue: 'It may have been deleted, or belong to another company.' })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={buildModuleTabHref('fleet', 'fleet-vehicles')} />} nativeButton={false}>
            {t('fleet.page.backToVehicles', { defaultValue: 'Back to vehicles' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const id = BigInt(vehicleId);
  const label = String(vehicle.name || '').trim() || `#${vehicleId}`;
  const status = vehicleStatusValue(vehicle.status);
  const licensePlate = String(vehicle.license_plate ?? vehicle.licensePlate ?? '').trim();
  const vehicleType = String(vehicle.vehicle_type ?? vehicle.vehicleType ?? '').trim();
  const driverName = String(vehicle.driver_name ?? vehicle.driverName ?? '').trim();
  const rawOdometer = vehicle.odometer_km ?? vehicle.odometerKm;
  const odometerLabel =
    rawOdometer != null && rawOdometer !== '' && Number.isFinite(Number(rawOdometer))
      ? `${Number(rawOdometer).toLocaleString()} km`
      : '—';
  const rawFuel = vehicle.fuel_level ?? vehicle.fuelLevel;
  const fuelLabel =
    rawFuel != null && rawFuel !== '' && Number.isFinite(Number(rawFuel))
      ? `${Math.round(Number(rawFuel) <= 1 ? Number(rawFuel) * 100 : Number(rawFuel))}%`
      : '—';
  const subtitle = [vehicle.license_plate, vehicle.vehicle_type, vehicle.driver_name]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join(' · ');

  const option = (rows: unknown[], fallback: string) =>
    (rows as Row[]).map((row) => ({ value: String(row.id), label: String(row.name ?? row.display_name ?? row.displayName ?? `${fallback} ${row.id}`) }));
  const thisVehicle = [{ value: vehicleId, label: fleetVehicleChoiceLabel(vehicle) }];
  const forms: Record<FormKind, FormConfig> = {
    assign: mergeFieldDefaultValues(assignFleetDriverForm(t, thisVehicle, option(employees as unknown[], 'Employee')), {
      vehicle_id: vehicleId,
    }),
    service: mergeFieldDefaultValues(
      recordFleetServiceForm(
        t,
        thisVehicle,
        option(serviceChoices.serviceType, 'Service type'),
        accountJournalRowsToSelectOptions(serviceChoices.journal),
        accountAccountRowsToSelectOptions(serviceChoices.expenseAccount),
        accountAccountRowsToSelectOptions(serviceChoices.offsetAccount),
      ),
      { vehicle_id: vehicleId },
    ),
    inspection: mergeFieldDefaultValues(recordFleetInspectionForm(t, thisVehicle, option(employees as unknown[], 'Employee')), {
      vehicle_id: vehicleId,
    }),
  };
  const formAction: Record<FormKind, string> = {
    assign: 'assignFleetDriver',
    service: 'recordFleetService',
    inspection: 'recordFleetInspection',
  };

  const detailConfig = recordDetailConfig(fleetVehiclesTableConfig(t), 'vehicle');
  const recordId = searchParams.get('record');
  const recentMaintenance = activeTab === 'overview'
    ? fleetMaintenanceEntries(
        canUseModuleData(workspace.states.service) ? ownService : [],
        canUseModuleData(workspace.states.inspections) ? ownInspections : [],
      ).slice(0, 8)
    : [];
  const dateFormat = new Intl.DateTimeFormat(i18n?.resolvedLanguage, { dateStyle: 'medium' });

  return (
    <>
      <div className="min-w-0 space-y-(--section-gap)">
      <ModuleDataNotice state={workspace.states.vehicles} />
      <FleetRecoveryNotice key={`${organizationId}:${company}`} actions={fleetActions} />
      <RecordPage
        testIdPrefix="vehicle"
        breadcrumbs={[
          { label: t('nav.fleet', { defaultValue: 'Fleet' }), href: '/fleet' },
          { label: t('fleet.subtitle'), href: buildModuleTabHref('fleet', 'fleet-vehicles') },
          { label },
        ]}
        title={label}
        subtitle={subtitle || undefined}
        badge={status ? <Badge variant="secondary">{vehicleStatusLabels(t)[status]}</Badge> : undefined}
        navigation={navigation}
        smartButtons={
          <SmartButtons
            testIdPrefix="vehicle"
            buttons={[
              ...(workspace.states.service.status === 'ready' ? [{
                id: 'service',
                label: t('fleet.lifecycle.service.title'),
                count: ownService.length,
                icon: <Wrench className="h-4 w-4" />,
                onClick: () => setActiveTab('service'),
              }] : []),
              ...(workspace.states.inspections.status === 'ready' ? [{
                id: 'inspections',
                label: t('fleet.lifecycle.inspections.title'),
                count: ownInspections.length,
                icon: <ClipboardCheck className="h-4 w-4" />,
                onClick: () => setActiveTab('inspections'),
              }] : []),
            ]}
          />
        }
        actions={
          <>
            {workspace.states.vehicles.status === 'ready' ? <AskAboutRecordButton entityType="fleet_vehicle" recordId={vehicleId} label={label} activeTab={activeTab} /> : null}
            {workspace.states.vehicles.status === 'ready' ? <RecordHeaderActions key={`${company}:${vehicleId}`} model="vehicle" record={vehicle} organizationId={orgId} companyId={company} /> : null}
            {canWrite ? <Button variant="outline" size="sm" disabled={!workspace.assignmentReady || fleetActions.isPending} data-testid="vehicle-action-assign" onClick={() => setForm('assign')}>
              {t('fleet.lifecycle.assignments.action')}
            </Button> : null}
            {canWrite ? <Button variant="outline" size="sm" disabled={!workspace.inspectionReady || fleetActions.isPending} data-testid="vehicle-action-inspection" onClick={() => setForm('inspection')}>
              {t('fleet.lifecycle.inspections.action')}
            </Button> : null}
            {canWrite ? <Button size="sm" disabled={!workspace.serviceFormReady || fleetActions.isPending} data-testid="vehicle-action-service" onClick={() => setForm('service')}>
              {t('fleet.lifecycle.service.action')}
            </Button> : null}
          </>
        }
        rail={
          <>
            <section
              className={workspaceStyles.surface}
              aria-label={t('fleet.page.summary', { defaultValue: 'Vehicle summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('fleet.page.summary', { defaultValue: 'Vehicle summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('fleet.table.status')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{status ? vehicleStatusLabels(t)[status] : '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('fleet.table.licensePlate')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{licensePlate || '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('fleet.table.vehicleType')}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{vehicleType || '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('fleet.table.driverName')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{driverName || '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('fleet.table.odometer')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{odometerLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('recordHeader.fuelLevel', { defaultValue: 'Fuel level' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{fuelLabel}</dd>
                </div>
              </dl>
            </section>
            <section
              className={workspaceStyles.surface}
              aria-label={t('common.related', { defaultValue: 'Related' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('common.related', { defaultValue: 'Related' })}
                </h2>
              </div>
              <div className="divide-y divide-divider text-[13px]">
                <button
                  type="button"
                  onClick={() => setActiveTab('service')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('fleet.lifecycle.service.title')}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {workspace.states.service.status === 'ready' ? ownService.length : '—'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('inspections')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('fleet.lifecycle.inspections.title')}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {workspace.states.inspections.status === 'ready' ? ownInspections.length : '—'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('discussion')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('fleet.page.discussion', { defaultValue: 'Discussion' })}</span>
                  <span className="shrink-0 font-medium text-primary">{t('common.open', { defaultValue: 'Open' })}</span>
                </button>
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
            content: (
              <div className="space-y-(--group-gap)">
                <EntityDetail config={detailConfig} data={vehicle} />
                <div className="grid items-start gap-4 xl:grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))]">
                  <VehicleLocationMap vehicle={vehicle as unknown as Row} />
                  {recentMaintenance.length > 0 && (
                    <section className={`${workspaceStyles.surface} min-w-0 space-y-3 p-(--panel-padding)`} aria-labelledby="fleet-maintenance-heading">
                      <h2 id="fleet-maintenance-heading" className="text-sm font-semibold">
                        {t('fleet.maintenanceTimeline', { defaultValue: 'Recent maintenance' })}
                      </h2>
                      <ol className="divide-y" data-testid="fleet-maintenance-timeline">
                        {recentMaintenance.map(({ id: entryId, date, tab, row }) => {
                          const detailParams = new URLSearchParams(searchParams.toString());
                          detailParams.set('tab', tab);
                          detailParams.set('record', entryId);
                          const service = tab === 'service';
                          const entryLabel = service
                            ? String(row.service_type_name || t('fleet.lifecycle.service.title'))
                            : t('fleet.lifecycle.inspections.title');
                          return (
                            <li key={`${tab}:${entryId}`}>
                              <Link
                                href={`${pathname}?${detailParams}`}
                                className="flex items-start gap-3 rounded-sm py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                              >
                                {service
                                  ? <Wrench aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                                  : <ClipboardCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                                <span className="min-w-0 flex-1 wrap-anywhere">
                                  <span className="font-medium underline-offset-4 hover:underline">{entryLabel}</span>{' '}
                                  <span className="text-muted-foreground">#{entryId}</span>
                                </span>
                                <time dateTime={date.toISOString()} className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                  {dateFormat.format(date)}
                                </time>
                              </Link>
                            </li>
                          );
                        })}
                      </ol>
                    </section>
                  )}
                </div>
              </div>
            ),
          },
          {
            id: 'service',
            label: t('fleet.lifecycle.service.title'),
            content: <FleetHistoryRecords config={fleetServiceRecordsTableConfig(t)} rows={ownService} recordId={recordId} state={workspace.states.service} />,
          },
          {
            id: 'inspections',
            label: t('fleet.lifecycle.inspections.title'),
            content: <FleetHistoryRecords config={fleetInspectionsTableConfig(t)} rows={ownInspections} recordId={recordId} state={workspace.states.inspections} />,
          },
          {
            id: 'discussion',
            label: t('fleet.page.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="max-w-2xl" data-testid="vehicle-discussion">
                <RecordChatter organizationId={organizationId} resModel="fleet_vehicle" resId={id} recordTitle={label} />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('businessHistory.title', { defaultValue: 'History & sources' }),
            content: <RecordAuditTab tableName="fleet_vehicle" recordId={vehicleId} />,
          },
        ]}
      />
      </div>

      {form && canWrite && workspace.states.vehicles.status === 'ready' && (form === 'service' ? workspace.serviceFormReady : form === 'inspection' ? workspace.inspectionReady : workspace.assignmentReady) ? (
        <FormModal
          key={`${company}:${vehicleId}:${form}`}
          open
          onOpenChange={(open) => {
            if (!open) {
              setForm(null);
              setFormError(null);
            }
          }}
          config={forms[form]}
          isPending={fleetActions.isPending}
          closeOnSubmit={false}
          renderPreview={form === 'assign'
            ? (values) => values.vehicle_id === vehicleId && values.driver_id
              ? <FleetDriverPreview workspace={workspace} values={values} />
              : null
            : form === 'service' && workspace.needsServiceSetup
              ? () => <FleetServiceSetupNotice workspace={workspace} />
              : undefined}
          submissionDisabled={form === 'service' && workspace.needsServiceSetup}
          submitError={formError}
          onSubmit={async (formData) => {
            setFormError(null);
            try {
              if (form === 'service' && (!workspace.serviceLookupsReady || !canRecordFleetServiceWith(serviceChoices, formData))) {
                throw new Error(t('fleet.workspace.recovery.choicesChanged'));
              }
              await fleetActions.submit(formAction[form], formData);
              showWorkflowToast({ kind: 'success', title: forms[form].title, description: label });
              setForm(null);
            } catch (error) {
              setFormError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}
    </>
  );
}
