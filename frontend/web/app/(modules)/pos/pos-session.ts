import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { variantTag } from '@lumiere/erp-workflows';
import { canCountDrawer } from '@lumiere/query-hooks/hooks/pos-drawer';
import type { RBACContext } from '@lumiere/ui/lib/rbac-types';

type Row = Record<string, unknown>;
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** Match the session reducer: another cashier's session does not block this cashier. */
export function registerSetup(
  configs: readonly { id: unknown; isActive: boolean }[],
  ownSessions: readonly { configId: unknown; state: unknown }[],
) {
  const occupied = new Set(ownSessions
    .filter((row) => variantTag(row.state).toLowerCase() !== 'closed')
    .map((row) => String(row.configId)));
  const available = configs.filter((config) => config.isActive === true && !occupied.has(String(config.id)));
  if (available.length) return { action: 'openSession' as const, available };
  if (!configs.length) return { action: 'createConfig' as const, available };
  if (configs.every((config) => config.isActive === false)) return { action: 'activateConfig' as const, available };
  return { action: null, available };
}

/** Where a POS session's page lives. */
export function posSessionHref(session: Row): string | undefined {
  return session.id == null ? undefined : `/pos/sessions/${String(session.id)}`;
}

export function posHourlySalesHref(sessionId: string): string | undefined {
  const id = parseStrictU64(sessionId);
  return id ? `${posSessionHref({ id })}?tab=orders&view=hourly` : undefined;
}

/** New → opening control → open → closing control → closed. */
export function posSessionStatusBar(
  session: Row,
  t: Translate,
): { steps: Array<{ id: string; label: string }>; current: string } {
  return {
    steps: [
      { id: 'newsession', label: t('pos.session.states.new', { defaultValue: 'New' }) },
      { id: 'openingcontrol', label: t('pos.session.states.openingControl', { defaultValue: 'Opening control' }) },
      { id: 'opened', label: t('pos.session.states.opened', { defaultValue: 'Open' }) },
      { id: 'closingcontrol', label: t('pos.session.states.closingControl', { defaultValue: 'Closing control' }) },
      { id: 'closed', label: t('pos.session.states.closed', { defaultValue: 'Closed' }) },
    ],
    current: variantTag(session.state).toLowerCase().replace(/[^a-z]/g, ''),
  };
}

/** A session can be closed or recounted until it is closed. */
export function isPosSessionOpen(session: Row): boolean {
  const state = variantTag(session.state).toLowerCase();
  return state === 'opened' || state === 'closingcontrol' || state === 'openingcontrol';
}

/** A pending drawer can only be released by manager review. */
export const posSessionCanClose = canCountDrawer;

/** General cashier grants must not expose the independent drawer controls. */
export function canManageDrawer({ checkPermission, isAdmin, permissionsReady }: Pick<RBACContext, 'checkPermission' | 'isAdmin' | 'permissionsReady'>) {
  if (permissionsReady === false || !checkPermission('pos_config', 'write').allowed) return false;
  const approval = checkPermission('pos_session', 'approve');
  return approval.allowed && (isAdmin() || approval.rule?.resource === 'pos_session');
}

/** Cash counted at close minus cash at open, when the session has been counted. */
export function cashDifference(session: Row): number | null {
  const start = Number(session.cashRegisterBalanceStart ?? session.cash_register_balance_start);
  const end = Number(session.cashRegisterBalanceEndReal ?? session.cash_register_balance_end_real);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.round((end - start) * 100) / 100;
}
