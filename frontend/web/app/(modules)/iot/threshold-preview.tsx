import { parseRecordId } from '@lumiere/erp-shared/u64';
import type { useTranslation } from '@lumiere/i18n';
import { HistoryFieldDiff, type HistoryFieldDiffRow } from '@lumiere/ui/entity-views/history-field-diff';

import type { EntityRow as Row } from '@lumiere/ui/lib/entity-view-types';

export function thresholdLimits(values: Row) {
  const min = String(values.min_value ?? '').trim();
  const max = String(values.max_value ?? '').trim();
  if ((!min && !max) || !Number.isFinite(Number(min)) || !Number.isFinite(Number(max)) ||
    (min && max && Number(min) > Number(max))) return null;
  return { min_value: min ? Number(min) : null, max_value: max ? Number(max) : null };
}

/** The reducer replaces one exact device/sensor rule and reactivates it.
 * Only independent telemetry readings carry units, so never compare limits. */
export function thresholdPreview(
  t: ReturnType<typeof useTranslation>['t'],
  scope: { orgId: bigint; companyId?: bigint },
  device: Row | undefined,
  devices: readonly Row[],
  thresholds: readonly Row[],
  values: Row,
  severity: string | undefined,
) {
  const { orgId, companyId } = scope;
  const sensor = values.sensor_type;
  const id = parseRecordId(device?.id);
  if (!orgId || !companyId || !device || !id || !severity || typeof sensor !== 'string' ||
      !sensor.trim() || !thresholdLimits(values)) return null;
  const scoped = (row: Row) =>
    parseRecordId(row.organization_id ?? row.organizationId) === orgId &&
    parseRecordId(row.company_id ?? row.companyId) === companyId;
  if (!scoped(device) || !devices.some(row => parseRecordId(row.id) === id && scoped(row))) return null;
  const matches = thresholds.filter(row =>
    scoped(row) && parseRecordId(row.device_id ?? row.deviceId) === id &&
    (row.sensor_type ?? row.sensorType) === sensor);
  const rule = matches[0];
  if (matches.length !== 1 || !rule || !parseRecordId(rule.id)) return null;

  const fields: HistoryFieldDiffRow[] = [];
  if (typeof rule.severity === 'string' && ['Info', 'Warning', 'Critical'].includes(rule.severity) && rule.severity !== severity) {
    fields.push({
      id: 'severity', label: t('iot.forms.deviceRow.severity'),
      before: { kind: 'value', value: rule.severity }, after: { kind: 'value', value: severity },
    });
  }
  if (rule.active === false) {
    fields.push({
      id: 'active', label: t('iot.table.status'),
      before: { kind: 'value', value: t('common.inactive') }, after: { kind: 'value', value: t('common.active') },
    });
  }
  return (
    <div className="min-w-0 space-y-3 text-sm wrap-anywhere">
      <p className="font-medium">{t('iot.forms.deviceRow.description', { id: String(id) })} · {sensor}</p>
      <HistoryFieldDiff fields={fields} beforeLabel={t('recordChanges.before')} afterLabel={t('recordChanges.after')} />
      <p className="text-muted-foreground">{t('iot.forms.deviceRow.thresholdUnitNotice')}</p>
    </div>
  );
}
