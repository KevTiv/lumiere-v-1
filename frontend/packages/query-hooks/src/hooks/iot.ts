'use client';

import { stdbBffCommandPost } from '@lumiere/stdb/commands';
/**
 * IoT hooks — Phase 4 of API Gateway Refactor
 *
 * Wraps REST API calls with React Query for the IoT module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 *
 * Telemetry (`record_telemetry`, `record_telemetry_batch`): intended callers are the **IoT hub /
 * gateway** (devices → hub → SpacetimeDB). The web UI exposes the same reducers for **admin
 * debugging or demos** only; production ingestion should not rely on browser POST volume.
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import { apiFetch, fetchQueryList, rqBigIntKey } from '../http';
import { companyScopedListQueryOptions, useActiveCompanyScope } from '../company-query';
import { toCreateActionParams } from '@lumiere/erp-shared/iot-create-params';
import { stdbParamsToJson } from '@lumiere/erp-shared/stdb-params-json';
import { i18n } from '@lumiere/i18n';
import type {
  IoTAction,
  IoTAlert,
  IoTDevice,
  IoTHub,
  IoTPairingToken,
  IoTTelemetry,
  IoTThreshold,
} from '@lumiere/stdb/types';

type ScalarId = bigint | number | string;

import { responseErrorMessage as parseCallError } from '@lumiere/api-client/response-error';
import { decodeOperationDispatch } from '@lumiere/api-client';
import { scalarToU64 } from '@lumiere/erp-shared/u64';
import { resolveResolvedIotAlertEffect } from './iot-alert-resolution';
import { resolveAcknowledgedIotActionEffect } from './partial-slice-effects';
import {
  executeOperationWithCanonicalReadback,
  requireResolvedOperationEffect,
} from './operation-effect';

// ── Reads ────────────────────────────────────────────────────────────────────

export function useIotDevices(organizationId: bigint, _initialData?: IoTDevice[]) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<IoTDevice[]>({
    ...companyScopedListQueryOptions('iot-devices', organizationId, 'Failed to fetch IoT devices', companyId),
    enabled,
  });
}

export function useIotHubs(organizationId: bigint, _initialData?: IoTHub[]) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<IoTHub[]>({
    ...companyScopedListQueryOptions('iot-hubs', organizationId, 'Failed to fetch IoT hubs', companyId),
    enabled,
  });
}

export function useIotPairingTokens(
  organizationId: bigint,
  _initialData?: IoTPairingToken[],
) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<IoTPairingToken[]>({
    ...companyScopedListQueryOptions(
      'iot-pairing-tokens',
      organizationId,
      'Failed to fetch IoT pairing tokens',
      companyId,
      { staleTime: 15_000 },
    ),
    enabled,
  });
}

export function useIotAlerts(organizationId: bigint, _initialData?: IoTAlert[]) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<IoTAlert[]>({
    ...companyScopedListQueryOptions('iot-alerts', organizationId, 'Failed to fetch IoT alerts', companyId),
    enabled,
  });
}

export function useIotActions(organizationId: bigint, _initialData?: IoTAction[]) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<IoTAction[]>({
    ...companyScopedListQueryOptions('iot-actions', organizationId, 'Failed to fetch IoT actions', companyId),
    enabled,
  });
}

export function useIotTelemetry(
  organizationId: bigint,
  _initialData?: IoTTelemetry[],
) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<IoTTelemetry[]>({
    ...companyScopedListQueryOptions('iot-telemetry', organizationId, 'Failed to fetch IoT telemetry', companyId),
    enabled,
  });
}

export function useIotThresholds(
  organizationId: bigint,
  _initialData?: IoTThreshold[],
) {
  const { companyId, enabled } = useActiveCompanyScope(organizationId);
  return useQuery<IoTThreshold[]>({
    ...companyScopedListQueryOptions('iot-thresholds', organizationId, 'Failed to fetch IoT thresholds', companyId),
    enabled,
  });
}

// ── Query invalidation helper ───────────────────────────────────────────────

async function invalidateIotQueries(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
): Promise<void> {
  const k = rqBigIntKey(organizationId);
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['iot-devices', k] }),
    qc.invalidateQueries({ queryKey: ['iot-hubs', k] }),
    qc.invalidateQueries({ queryKey: ['iot-pairing-tokens', k] }),
    qc.invalidateQueries({ queryKey: ['iot-alerts', k] }),
    qc.invalidateQueries({ queryKey: ['iot-actions', k] }),
    qc.invalidateQueries({ queryKey: ['iot-telemetry', k] }),
    qc.invalidateQueries({ queryKey: ['iot-thresholds', k] }),
  ]);
}

// ── Mutations ────────────────────────────────────────────────────────────────

/** Creates a pairing token row; read the token from {@link useIotPairingTokens}. */
export function useGenerateHubPairingToken(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      if (companyId == null || companyId <= 0n)
        throw new Error('A selected company is required');
      const { urlPath, init } = stdbBffCommandPost(
        'generate_hub_pairing_token',
        { companyId },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useRegisterIotHub(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient();
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null || companyId <= 0n)
        throw new Error('A selected company is required');
      const { urlPath, init } = stdbBffCommandPost('register_iot_hub', {
        companyId,
        params: stdbParamsToJson(params as object, 'RegisterHubParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useDeleteIotHub(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (hubId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost('delete_iot_hub', {
        hubId: hubId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useRegisterIotDevice(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { hubId: ScalarId; params: Record<string, unknown> }
  >({
    mutationFn: async ({ hubId, params }) => {
      if (companyId == null || companyId <= 0n)
        throw new Error('A selected company is required');
      const { urlPath, init } = stdbBffCommandPost('register_iot_device', {
        companyId,
        hubId,
        params: stdbParamsToJson(params as object, 'RegisterDeviceParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useDeleteIotDevice(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (deviceId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost('delete_iot_device', {
        deviceId: deviceId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useLinkDeviceToLocation(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { deviceId: ScalarId; locationId: ScalarId }) => {
      const { urlPath, init } = stdbBffCommandPost('link_device_to_location', {
        deviceId: args.deviceId,
        locationId: args.locationId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useLinkDeviceToPos(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { deviceId: ScalarId; posConfigId: ScalarId }) => {
      const { urlPath, init } = stdbBffCommandPost('link_device_to_pos', {
        deviceId: args.deviceId,
        posConfigId: args.posConfigId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useUnlinkDevice(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (deviceId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost('unlink_device', {
        deviceId: deviceId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useUpdateHubHeartbeat(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      hubId: ScalarId;
      ipAddress?: string | null;
      firmwareVersion?: string | null;
      connectivityQuality?: string | null;
    }) => {
      const { urlPath, init } = stdbBffCommandPost('update_hub_heartbeat', {
        hubId: args.hubId,
        ipAddress: args.ipAddress ?? null,
        firmwareVersion: args.firmwareVersion ?? null,
        connectivityQuality: args.connectivityQuality ?? null,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useSyncHubDevices(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      hubId: ScalarId;
      detected: Array<{
        identifier: string;
        name: string;
        device_type: string;
        capabilities: string[];
      }>;
    }) => {
      const { urlPath, init } = stdbBffCommandPost('sync_hub_devices', {
        hubId: args.hubId,
        detected: stdbParamsToJson(args.detected as unknown as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useUpdateDeviceStatus(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { deviceId: ScalarId; status: string }) => {
      const { urlPath, init } = stdbBffCommandPost('update_device_status', {
        deviceId: args.deviceId,
        status: args.status,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export type RecordTelemetryParamsSnake = {
  sensor_type: string;
  value: number;
  raw_value?: string | null;
  unit: string;
  quality: string;
};

const encodeReading = (reading: RecordTelemetryParamsSnake) =>
  stdbParamsToJson(reading, 'RecordTelemetryParams');

export function useRecordTelemetry(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      deviceId: ScalarId;
      params: RecordTelemetryParamsSnake;
    }) => {
      const { urlPath, init } = stdbBffCommandPost('record_telemetry', {
        deviceId: args.deviceId,
        params: encodeReading(args.params),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useRecordTelemetryBatch(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      deviceId: ScalarId;
      readings: RecordTelemetryParamsSnake[];
    }) => {
      const { urlPath, init } = stdbBffCommandPost('record_telemetry_batch', {
        deviceId: args.deviceId,
        readings: args.readings.map(encodeReading),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useMarkActionSent(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (actionId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost('mark_action_sent', {
        actionId: actionId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useCreateIotAction(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    {
      deviceId: ScalarId;
      action_type: string;
      payload: string;
      triggered_by: string;
    }
  >({
    mutationFn: async (body) => {
      const { deviceId, action_type, payload, triggered_by } = body;
      const params = toCreateActionParams({
        actionType: action_type,
        action_type,
        payload,
        triggeredBy: triggered_by,
        triggered_by,
      });
      if (!params)
        throw new Error(i18n.t('common.paramsMapper.invalidIotAction'));
      const { urlPath, init } = stdbBffCommandPost('create_iot_action', {
        deviceId: deviceId,
        params: stdbParamsToJson(params as object),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useAcknowledgeIotAction(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (actionId: ScalarId) => {
      const id = scalarToU64(actionId);
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveAcknowledgedIotActionEffect(
            await fetchQueryList(
              '/api/query/iot-actions',
              'Failed to read IoT actions',
            ),
            organizationId,
            id,
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost(
            'acknowledge_iot_action',
            { actionId: id, resultPayload: null },
          );
          return decodeOperationDispatch(
            await apiFetch(urlPath, init),
            'Failed to acknowledge IoT action',
          );
        },
        afterDispatch: () => invalidateIotQueries(qc, organizationId),
        readbackAttempts: 6,
        readbackDelayMs: 150,
      });
      return requireResolvedOperationEffect(outcome);
    },
  });
}

export function useFailIotAction(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      actionId: ScalarId;
      reason?: string | null;
    }) => {
      const { urlPath, init } = stdbBffCommandPost('fail_iot_action', {
        actionId: args.actionId,
        error: args.reason ?? null,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useRetryIotAction(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (actionId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost('retry_iot_action', {
        actionId: actionId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useCreateIotAlert(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      deviceId: ScalarId;
      alert_type: string;
      severity: string;
      message: string;
    }) => {
      const { urlPath, init } = stdbBffCommandPost('create_iot_alert', {
        deviceId: args.deviceId,
        alertType: args.alert_type,
        severity: args.severity,
        message: args.message,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useResolveIotAlert(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (alertId: ScalarId) => {
      const id = scalarToU64(alertId);
      const { urlPath, init } = stdbBffCommandPost('resolve_iot_alert', {
        alertId: id,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
      const rows = await fetchQueryList('/api/query/iot-alerts', 'Failed to read IoT alert');
      const effect = resolveResolvedIotAlertEffect(rows, organizationId, id);
      if (!effect) throw new Error('IoT alert did not read back as resolved');
      return effect;
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useSetIotThreshold(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      deviceId: ScalarId;
      sensor_type: string;
      min_value: number | null;
      max_value: number | null;
      severity: string;
    }) => {
      const { urlPath, init } = stdbBffCommandPost('set_iot_threshold', {
        deviceId: args.deviceId,
        sensorType: args.sensor_type,
        minValue: args.min_value,
        maxValue: args.max_value,
        severity: args.severity,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

export function useTestIotDevice(organizationId: bigint) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (deviceId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost('test_iot_device', {
        deviceId: deviceId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error(await parseCallError(r));
    },
    onSuccess: () => invalidateIotQueries(qc, organizationId),
  });
}

// ── Types (re-exported so client components import from one place) ────────────
export type {
  IoTAction,
  IoTAlert,
  IoTDevice,
  IoTHub,
  IoTPairingToken,
  IoTTelemetry,
  IoTThreshold,
} from '@lumiere/stdb/types';
