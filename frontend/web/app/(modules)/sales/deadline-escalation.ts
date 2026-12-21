/**
 * SALES-02 — Sales Deadline Escalation Model.
 *
 * Mirrors `spacetimedb/src/sales/deadline_escalation.rs` for UI display,
 * timezone-consistent cutoff formatting, early suppression checks,
 * notification dispatch receipts, and chronological resolution history.
 */

export type EscalationStatus =
  | 'scheduled'
  | 'escalated'
  | 'acknowledged'
  | 'reassigned'
  | 'resolved'
  | 'suppressed';

export type DispatchStatus = 'pending' | 'dispatched' | 'suppressed' | 'failed';

export type WatchlistSeverity =
  | 'escalated'
  | 'overdue_pending'
  | 'at_risk'
  | 'on_track'
  | 'suppressed'
  | 'resolved';

export interface SalesDeadlinePolicyView {
  ownerId: string;
  ownerLabel: string | null;
  timezone: string;
  cutoffLocal: string;
  cutoffUtcMicros: number;
  escalationLevel: number;
  notificationChannel: string;
}

export interface EscalationHistoryEntryView {
  seq: number;
  atUtcMicros: number;
  atLocal: string;
  fromStatus: EscalationStatus;
  toStatus: EscalationStatus;
  actor: string;
  ownerId: string;
  reason: string;
  dedupKey: string | null;
}

export interface NotificationDispatchView {
  dedupKey: string;
  orderId: string;
  orderReference: string;
  recipientOwnerId: string;
  channel: string;
  subject: string;
  body: string;
  timezone: string;
  cutoffLocal: string;
  cutoffUtcMicros: number;
  evaluatedAtUtcMicros: number;
  dispatchedAtUtcMicros: number;
  status: DispatchStatus;
  attemptCount: number;
  deliveryRef: string | null;
}

export interface OrderDeadlineEscalationView {
  source: 'persisted' | 'derived';
  orderId: string;
  orderReference: string;
  policy: SalesDeadlinePolicyView;
  status: EscalationStatus;
  severity: WatchlistSeverity;
  dedupKey: string;
  isOverdue: boolean;
  overdueMinutes: number;
  escalatedAtUtcMicros: number | null;
  suppressedAtUtcMicros: number | null;
  resolvedAtUtcMicros: number | null;
  notification: NotificationDispatchView | null;
  history: EscalationHistoryEntryView[];
}

export interface DeadlineOrderInput {
  id: string;
  organizationId?: string;
  companyId?: string;
  reference?: string;
  state?: string;
  ownerId?: string;
  ownerLabel?: string;
  commitmentDateMs?: number | null;
  validityDateMs?: number | null;
  activityDateDeadlineMs?: number | null;
  metadata?: string | null;
}

export const COMMON_ESCALATION_TIMEZONES: readonly string[] = [
  'UTC',
  'Africa/Kigali',
  'Africa/Nairobi',
  'Africa/Johannesburg',
  'Europe/London',
  'Europe/Paris',
  'America/New_York',
  'America/Los_Angeles',
  'Asia/Dubai',
  'Asia/Singapore',
];

const FIXED_OFFSET_RE = /^(?:(?:UTC|GMT)\s*)?([+-])(\d{1,2})(?::?(\d{2}))?$/i;

/**
 * Parses a fixed UTC offset string (`+02:00`, `-05:00`, `+0530`, `UTC+2`, `Z`)
 * into offset minutes east of UTC, or returns null if not a fixed offset.
 */
export function parseFixedOffsetMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^(?:z|utc|gmt)$/i.test(trimmed)) return 0;
  const match = FIXED_OFFSET_RE.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === '+' ? 1 : -1;
  const hours = Number(match[2]);
  const minutes = match[3] ? Number(match[3]) : 0;
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return sign * (hours * 60 + minutes);
}

/**
 * Validates either an explicit IANA timezone (e.g. `Africa/Kigali`, `UTC`,
 * `America/New_York`) or a fixed UTC offset (`+02:00`, `-05:00`, `UTC+2`).
 */
export function isValidEscalationTimezone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (!trimmed) return false;
  if (parseFixedOffsetMinutes(trimmed) !== null) return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function pad2(n: number): string {
  return String(Math.abs(Math.trunc(n))).padStart(2, '0');
}

function formatFixedOffsetIso(utcMs: number, offsetMinutes: number): string {
  const shifted = new Date(utcMs + offsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = pad2(shifted.getUTCMonth() + 1);
  const day = pad2(shifted.getUTCDate());
  const hour = pad2(shifted.getUTCHours());
  const minute = pad2(shifted.getUTCMinutes());
  const second = pad2(shifted.getUTCSeconds());
  if (offsetMinutes === 0) {
    return `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
  }
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const oh = pad2(Math.floor(abs / 60));
  const om = pad2(abs % 60);
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${sign}${oh}:${om}`;
}

/**
 * Formats a UTC millisecond instant in the explicit timezone (IANA or fixed offset).
 */
export function formatUtcMsInTimezone(utcMs: number, timezone: string): string {
  if (!Number.isFinite(utcMs)) return '—';
  const trimmed = timezone.trim() || 'UTC';
  const fixedMinutes = parseFixedOffsetMinutes(trimmed);
  if (fixedMinutes !== null) {
    return formatFixedOffsetIso(utcMs, fixedMinutes);
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: trimmed,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'shortOffset',
    }).formatToParts(new Date(utcMs));
    const lookup = new Map(parts.map((p) => [p.type, p.value]));
    const y = lookup.get('year') ?? '0000';
    const m = lookup.get('month') ?? '01';
    const d = lookup.get('day') ?? '01';
    const h = lookup.get('hour') ?? '00';
    const min = lookup.get('minute') ?? '00';
    const s = lookup.get('second') ?? '00';
    const tzName = lookup.get('timeZoneName') ?? '';
    return `${y}-${m}-${d} ${h}:${min}:${s} ${tzName}`.trim();
  } catch {
    return new Date(utcMs).toISOString();
  }
}

export function buildEscalationDedupKey(
  organizationId: string,
  companyId: string,
  orderId: string,
  cutoffUtcMicros: number,
  level = 1,
): string {
  return `sales-sla:${organizationId}:${companyId}:${orderId}:${Math.trunc(cutoffUtcMicros)}:L${Math.max(1, level)}`;
}

// ── Metadata Parsing ──────────────────────────────────────────────────────────

interface RawJsonMap {
  [key: string]: unknown;
}

function asMap(value: unknown): RawJsonMap | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as RawJsonMap;
  }
  return null;
}

function asStr(value: unknown, fallback = ''): string {
  return value == null ? fallback : String(value);
}

function asNum(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asNullableNum(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseStatus(raw: unknown): EscalationStatus {
  const s = asStr(raw).toLowerCase();
  if (
    s === 'scheduled' ||
    s === 'escalated' ||
    s === 'acknowledged' ||
    s === 'reassigned' ||
    s === 'resolved' ||
    s === 'suppressed'
  ) {
    return s;
  }
  return 'scheduled';
}

function parseDispatchStatus(raw: unknown): DispatchStatus {
  const s = asStr(raw).toLowerCase();
  if (s === 'dispatched' || s === 'suppressed' || s === 'failed') return s;
  return 'pending';
}

function isTerminalOrderState(state?: string): boolean {
  const norm = (state ?? '').trim().toLowerCase();
  return norm === 'done' || norm === 'cancelled' || norm === 'cancel';
}

function classifySeverity(
  status: EscalationStatus,
  cutoffUtcMicros: number,
  nowMs: number,
  terminal: boolean,
): { severity: WatchlistSeverity; isOverdue: boolean; overdueMinutes: number } {
  const cutoffMs = cutoffUtcMicros / 1000;
  const deltaMs = nowMs - cutoffMs;
  const overdueMinutes = deltaMs >= 0 ? Math.floor(deltaMs / 60_000) : 0;

  if (status === 'suppressed') {
    return { severity: 'suppressed', isOverdue: false, overdueMinutes: 0 };
  }
  if (status === 'resolved') {
    return { severity: 'resolved', isOverdue: false, overdueMinutes: 0 };
  }
  if (status === 'escalated' || status === 'acknowledged' || status === 'reassigned') {
    return { severity: 'escalated', isOverdue: deltaMs >= 0, overdueMinutes };
  }
  if (terminal) {
    return { severity: 'suppressed', isOverdue: false, overdueMinutes: 0 };
  }
  if (deltaMs >= 0) {
    return { severity: 'overdue_pending', isOverdue: true, overdueMinutes };
  }
  // Within 4 hours of cutoff -> at_risk
  if (cutoffMs - nowMs <= 4 * 3_600_000) {
    return { severity: 'at_risk', isOverdue: false, overdueMinutes: 0 };
  }
  return { severity: 'on_track', isOverdue: false, overdueMinutes: 0 };
}

/**
 * Parses a persisted Rust `OrderEscalationState` from `order.metadata["deadline_escalation"]`,
 * or derives a timezone-aware view from the order's commitment/activity/validity deadline.
 */
export function parseOrderDeadlineEscalation(
  order: DeadlineOrderInput,
  nowMs = Date.now(),
): OrderDeadlineEscalationView | null {
  const terminal = isTerminalOrderState(order.state);
  const orderRef = order.reference?.trim() || `SO/${order.id}`;

  if (typeof order.metadata === 'string' && order.metadata.trim()) {
    try {
      const root = asMap(JSON.parse(order.metadata));
      const raw = asMap(root?.deadline_escalation);
      const rawPolicy = asMap(raw?.policy);
      if (raw && rawPolicy) {
        const timezone = asStr(rawPolicy.timezone, 'UTC');
        const cutoffUtcMicros = asNum(rawPolicy.cutoff_utc_micros);
        const status = parseStatus(raw.status);
        const policy: SalesDeadlinePolicyView = {
          ownerId: asStr(rawPolicy.owner_id, order.ownerId ?? ''),
          ownerLabel: rawPolicy.owner_label != null ? asStr(rawPolicy.owner_label) : null,
          timezone,
          cutoffLocal:
            asStr(rawPolicy.cutoff_local) ||
            formatUtcMsInTimezone(cutoffUtcMicros / 1000, timezone),
          cutoffUtcMicros,
          escalationLevel: Math.max(1, asNum(rawPolicy.escalation_level, 1)),
          notificationChannel: asStr(rawPolicy.notification_channel, 'in_app'),
        };

        const rawNotif = asMap(raw.notification);
        const notification: NotificationDispatchView | null = rawNotif
          ? {
              dedupKey: asStr(rawNotif.dedup_key),
              orderId: asStr(rawNotif.order_id, order.id),
              orderReference: asStr(rawNotif.order_reference, orderRef),
              recipientOwnerId: asStr(rawNotif.recipient_owner_id, policy.ownerId),
              channel: asStr(rawNotif.channel, policy.notificationChannel),
              subject: asStr(rawNotif.subject),
              body: asStr(rawNotif.body),
              timezone: asStr(rawNotif.timezone, timezone),
              cutoffLocal: asStr(rawNotif.cutoff_local, policy.cutoffLocal),
              cutoffUtcMicros: asNum(rawNotif.cutoff_utc_micros, cutoffUtcMicros),
              evaluatedAtUtcMicros: asNum(rawNotif.evaluated_at_utc_micros),
              dispatchedAtUtcMicros: asNum(rawNotif.dispatched_at_utc_micros),
              status: parseDispatchStatus(rawNotif.status),
              attemptCount: asNum(rawNotif.attempt_count, 1),
              deliveryRef: rawNotif.delivery_ref != null ? asStr(rawNotif.delivery_ref) : null,
            }
          : null;

        const rawHistory = Array.isArray(raw.history) ? raw.history : [];
        const history: EscalationHistoryEntryView[] = rawHistory
          .map((item): EscalationHistoryEntryView | null => {
            const h = asMap(item);
            if (!h) return null;
            return {
              seq: asNum(h.seq),
              atUtcMicros: asNum(h.at_utc_micros),
              atLocal: asStr(h.at_local),
              fromStatus: parseStatus(h.from_status),
              toStatus: parseStatus(h.to_status),
              actor: asStr(h.actor),
              ownerId: asStr(h.owner_id, policy.ownerId),
              reason: asStr(h.reason),
              dedupKey: h.dedup_key != null ? asStr(h.dedup_key) : null,
            };
          })
          .filter((entry): entry is EscalationHistoryEntryView => entry !== null);

        const { severity, isOverdue, overdueMinutes } = classifySeverity(
          status,
          cutoffUtcMicros,
          nowMs,
          terminal,
        );

        return {
          source: 'persisted',
          orderId: order.id,
          orderReference: asStr(raw.order_reference, orderRef),
          policy,
          status,
          severity,
          dedupKey:
            asStr(raw.dedup_key) ||
            buildEscalationDedupKey(
              order.organizationId ?? '0',
              order.companyId ?? '0',
              order.id,
              cutoffUtcMicros,
              policy.escalationLevel,
            ),
          isOverdue,
          overdueMinutes,
          escalatedAtUtcMicros: asNullableNum(raw.escalated_at_utc_micros),
          suppressedAtUtcMicros: asNullableNum(raw.suppressed_at_utc_micros),
          resolvedAtUtcMicros: asNullableNum(raw.resolved_at_utc_micros),
          notification,
          history,
        };
      }
    } catch {
      // Ignore non-JSON metadata and fall back to structured deadline timestamps.
    }
  }

  const deadlineMs =
    order.activityDateDeadlineMs ?? order.commitmentDateMs ?? order.validityDateMs ?? null;
  if (deadlineMs == null || !Number.isFinite(deadlineMs)) return null;

  const cutoffUtcMicros = Math.trunc(deadlineMs * 1000);
  const status: EscalationStatus = terminal ? 'suppressed' : 'scheduled';
  const timezone = 'UTC';
  const { severity, isOverdue, overdueMinutes } = classifySeverity(
    status,
    cutoffUtcMicros,
    nowMs,
    terminal,
  );

  return {
    source: 'derived',
    orderId: order.id,
    orderReference: orderRef,
    policy: {
      ownerId: order.ownerId ?? '',
      ownerLabel: order.ownerLabel ?? null,
      timezone,
      cutoffLocal: formatUtcMsInTimezone(deadlineMs, timezone),
      cutoffUtcMicros,
      escalationLevel: 1,
      notificationChannel: 'in_app',
    },
    status,
    severity,
    dedupKey: buildEscalationDedupKey(
      order.organizationId ?? '0',
      order.companyId ?? '0',
      order.id,
      cutoffUtcMicros,
      1,
    ),
    isOverdue,
    overdueMinutes,
    escalatedAtUtcMicros: null,
    suppressedAtUtcMicros: null,
    resolvedAtUtcMicros: null,
    notification: null,
    history: [],
  };
}

/**
 * Evaluates a watchlist of orders sorted deterministically by severity
 * (`escalated` -> `overdue_pending` -> `at_risk` -> `on_track` -> `suppressed` -> `resolved`)
 * then earliest cutoff UTC timestamp, then order ID.
 */
export function evaluateDeadlineWatchlist(
  orders: readonly DeadlineOrderInput[],
  nowMs = Date.now(),
): OrderDeadlineEscalationView[] {
  const rank: { [K in WatchlistSeverity]: number } = {
    escalated: 0,
    overdue_pending: 1,
    at_risk: 2,
    on_track: 3,
    suppressed: 4,
    resolved: 5,
  };

  return orders
    .map((order) => parseOrderDeadlineEscalation(order, nowMs))
    .filter((item): item is OrderDeadlineEscalationView => item !== null)
    .sort((a, b) => {
      if (rank[a.severity] !== rank[b.severity]) return rank[a.severity] - rank[b.severity];
      if (a.policy.cutoffUtcMicros !== b.policy.cutoffUtcMicros) {
        return a.policy.cutoffUtcMicros - b.policy.cutoffUtcMicros;
      }
      return a.orderId.localeCompare(b.orderId);
    });
}
