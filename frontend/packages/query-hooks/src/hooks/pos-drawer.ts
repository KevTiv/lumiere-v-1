import { unwrapSome } from '@lumiere/erp-shared/form-coercion';
import { getRowField, type RowValueMap as Row } from '@lumiere/erp-shared/row-values';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { normalizedTag } from '@lumiere/erp-workflows';
import { resolveUniqueRow } from './operation-effect';

type Scope = { organizationId: bigint; companyId: bigint };
export type DrawerDecision = {
  requestId: string;
  status: 'pending' | 'approved' | 'rejected' | 'closed';
  limit: number;
  counted: number;
  expected: number;
  variance: number;
  reason: string;
  requestedBy: string;
  reviewedBy?: string;
  reviewReason?: string;
};

export type DrawerChange = { configId: bigint } & (
  | { kind: 'limit'; previous: number; limit: number }
  | { kind: 'request'; sessionId: bigint; orderCount: number; previousId?: string; decision: DrawerDecision }
  | {
      kind: 'review';
      sessionId: bigint;
      pending: DrawerDecision;
      actor: string;
      approve: boolean;
      reason: string;
    }
);

export function posActorHex(value: unknown): string {
  if (typeof value === 'string') return value.replace(/^0x/i, '').toLowerCase();
  if (value && typeof value === 'object') {
    const row = value as { __identity__?: unknown; hex?: unknown; Hex?: unknown };
    return posActorHex(row.__identity__ ?? row.hex ?? row.Hex);
  }
  return '';
}

function details(row: Row): Row | null {
  const raw = unwrapSome(row.metadata);
  if (raw == null) return {};
  try {
    const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Row) : null;
  } catch {
    return null;
  }
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const amount = (value: unknown): value is number => finite(value) && value >= 0;
const actor = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validReason = (value: unknown, required: boolean): value is string =>
  typeof value === 'string' && value === value.trim() && (!required || !!value) && [...value].length <= 500;

/** Undefined means a standard register. Null means the policy cannot safely be determined. */
export function cashVarianceLimit(config: Row): number | undefined | null {
  const data = details(config);
  const accounting = getRowField(config, 'moduleAccount');
  if (accounting === false) return data?.posEffects === 1 ? null : undefined;
  if (!data || accounting !== true) return null;
  if (data.posEffects == null) {
    return getRowField(config, 'updateStockQuantities') === 'real_time' ? null : undefined;
  }
  if (data.posEffects !== 1) return null;
  if (
    data.cashVarianceCurrencyId != null &&
    data.cashVarianceCurrencyId !== String(getRowField(config, 'currencyId'))
  )
    return null;
  const limit = data.cashVarianceLimit === undefined ? 0 : data.cashVarianceLimit;
  return amount(limit) ? limit : null;
}

export function drawerVariance(counted: number, expected: number, limit: number) {
  // The register supports up to six decimal places. Suppress binary subtraction noise at the limit.
  const variance = Number((counted - expected).toFixed(6));
  return { variance, needsReason: variance !== 0, needsReview: Math.abs(variance) > limit };
}

/** Never turn a malformed pending count into a fresh count opportunity. */
export function drawerDecision(session: Row): DrawerDecision | undefined | null {
  const data = details(session);
  if (!data) return null;
  const value = data.drawerClose;
  if (value == null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const d = value as Partial<DrawerDecision> & { orderCount?: unknown };
  if (
    typeof d.requestId !== 'string' ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(d.requestId) ||
    !actor(d.requestedBy) ||
    d.requestedBy !== posActorHex(getRowField(session, 'userId')) ||
    !amount(d.limit) ||
    !amount(d.counted) ||
    !amount(d.expected) ||
    !finite(d.variance)
  )
    return null;
  const check = drawerVariance(d.counted, d.expected, d.limit);
  if (d.variance !== check.variance || !validReason(d.reason, check.needsReason)) return null;
  const state = normalizedTag(session.state);
  if (d.status === 'approved' || d.status === 'rejected') {
    if (
      !check.needsReview ||
      !actor(d.reviewedBy) ||
      d.reviewedBy === d.requestedBy ||
      !validReason(d.reviewReason ?? '', d.status === 'rejected') ||
      state !== (d.status === 'approved' ? 'closed' : 'opened')
    )
      return null;
  } else if (d.status === 'pending' || d.status === 'closed') {
    if (
      check.needsReview !== (d.status === 'pending') ||
      d.reviewedBy != null ||
      state !== (d.status === 'pending' ? 'closingcontrol' : 'closed')
    )
      return null;
  } else return null;
  if (state === 'closed' && getRowField(session, 'cashRegisterBalanceEndReal') !== d.counted) return null;
  if (d.status === 'pending') {
    const opening = getRowField(session, 'cashRegisterBalanceStart');
    const net = getRowField(session, 'cashRegisterTotalEntryEncoding');
    if (
      !amount(opening) ||
      !finite(net) ||
      drawerVariance(opening + net, d.expected, 0).variance !== 0 ||
      !Number.isSafeInteger(d.orderCount) ||
      d.orderCount !== getRowField(session, 'orderCount')
    )
      return null;
  }
  return d as DrawerDecision;
}

export function canCountDrawer(session: Row, config?: Row) {
  const decision = drawerDecision(session);
  if (config && cashVarianceLimit(config) === null) return false;
  const state = normalizedTag(session.state);
  if (state === 'closingcontrol')
    return decision === undefined && !!config && cashVarianceLimit(config) === undefined;
  return state === 'opened' && (decision === undefined || decision?.status === 'rejected');
}

export function canReviewDrawer(pending: DrawerDecision, identity: unknown) {
  const reviewer = posActorHex(identity);
  return pending.status === 'pending' && actor(reviewer) && reviewer !== pending.requestedBy;
}

export function configInUse(sessions: readonly Row[], configId: bigint) {
  const wanted = parseStrictU64(configId);
  return (
    !wanted ||
    sessions.some(
      (row) =>
        parseStrictU64(getRowField(row, 'configId')) === wanted && normalizedTag(row.state) !== 'closed',
    )
  );
}

function sameRequest(a: DrawerDecision, b: DrawerDecision) {
  return (
    a.requestId === b.requestId &&
    a.requestedBy === b.requestedBy &&
    a.reason === b.reason &&
    a.expected === b.expected &&
    a.counted === b.counted &&
    a.limit === b.limit &&
    a.variance === b.variance
  );
}

/** Validate fresh server data before dispatch and reconcile the exact request after dispatch. */
export function matchesDrawerChange(
  configs: readonly Row[],
  sessions: readonly Row[],
  scope: Scope,
  change: DrawerChange,
  stage: 'before' | 'after',
): boolean {
  const configId = parseStrictU64(change.configId);
  if (!configId) return false;
  const config = resolveUniqueRow(configs, (row) => parseStrictU64(row.id) === configId);
  if (
    !config ||
    parseStrictU64(getRowField(config, 'organizationId')) !== scope.organizationId ||
    parseStrictU64(getRowField(config, 'companyId')) !== scope.companyId
  )
    return false;
  const limit = cashVarianceLimit(config);
  if (limit == null) return false;
  if (change.kind === 'limit') {
    return (
      amount(change.limit) &&
      (stage === 'after'
        ? limit === change.limit
        : limit === change.previous && !configInUse(sessions, change.configId))
    );
  }
  const sessionId = parseStrictU64(change.sessionId);
  if (!sessionId) return false;
  const session = resolveUniqueRow(sessions, (row) => parseStrictU64(row.id) === sessionId);
  if (
    !session ||
    parseStrictU64(getRowField(session, 'organizationId')) !== scope.organizationId ||
    parseStrictU64(getRowField(session, 'configId')) !== configId
  )
    return false;
  const current = drawerDecision(session);
  if (change.kind === 'review') {
    if (
      !current ||
      !sameRequest(current, change.pending) ||
      !canReviewDrawer(change.pending, change.actor) ||
      !validReason(change.reason, !change.approve)
    )
      return false;
    return stage === 'before'
      ? current.status === 'pending' && limit === current.limit
      : current.status === (change.approve ? 'approved' : 'rejected') &&
          current.reviewedBy === change.actor &&
          (current.reviewReason ?? '') === change.reason;
  }
  const d = change.decision;
  if (stage === 'after')
    return (
      !!current &&
      sameRequest(current, d) &&
      current.status === d.status &&
      getRowField(session, 'orderCount') === change.orderCount
    );
  const opening = getRowField(session, 'cashRegisterBalanceStart');
  const net = getRowField(session, 'cashRegisterTotalEntryEncoding');
  const expected = drawerVariance(d.counted, d.expected, d.limit);
  return (
    amount(d.expected) &&
    d.variance === expected.variance &&
    d.status === (expected.needsReview ? 'pending' : 'closed') &&
    canCountDrawer(session) &&
    current?.requestId === change.previousId &&
    Number.isSafeInteger(change.orderCount) &&
    change.orderCount >= 0 &&
    d.requestId !== change.previousId &&
    limit === d.limit &&
    getRowField(session, 'orderCount') === change.orderCount &&
    d.requestedBy === posActorHex(getRowField(session, 'userId')) &&
    actor(d.requestedBy) &&
    amount(opening) &&
    finite(net) &&
    drawerVariance(opening + net, d.expected, 0).variance === 0 &&
    amount(d.counted) &&
    validReason(d.reason, d.variance !== 0)
  );
}
