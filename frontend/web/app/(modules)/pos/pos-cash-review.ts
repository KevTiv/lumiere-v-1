import { paymentMoneyMinor } from '@lumiere/erp-shared/payment-allocation-projection';
import { parseStrictU64, type ScalarId } from '@lumiere/erp-shared/u64';
import { variantTag } from '@lumiere/erp-workflows';

/** CRM receives unsigned IDs and group and history rows use signed PostgreSQL BIGINTs. */
export function cashReportMessageId(value: string | null): string | null {
  if (!value || value.length > 27) return null;
  const digits = value.replace(/^(group|history)-/, '');
  const id = parseStrictU64(digits);
  if (!id || id.toString() !== digits || (digits !== value && id > 9223372036854775807n)) return null;
  return value;
}

interface OrganizationScope {
  organizationId?: ScalarId;
  organization_id?: ScalarId;
}

interface DrawerSession extends OrganizationScope {
  configId?: ScalarId;
  config_id?: ScalarId;
}

interface CompanyRow {
  id?: ScalarId;
  companyId?: ScalarId;
  company_id?: ScalarId;
}

interface DrawerPaymentMethod extends CompanyRow {
  name?: string;
  paymentMethodType?: string | { tag: string };
  payment_method_type?: string | { tag: string };
  isCashCount?: boolean;
  is_cash_count?: boolean;
  isCardPayment?: boolean;
  is_card_payment?: boolean;
}

interface CurrencyRow {
  id?: ScalarId;
  code?: string;
  decimalPlaces?: number;
  decimal_places?: number;
}

export interface DrawerCurrency {
  code: string;
  decimals: number;
}

export function matchesDrawerScope(session: DrawerSession, config: (CompanyRow & OrganizationScope) | undefined, organizationId: bigint, companyId?: bigint): boolean {
  const configId = parseStrictU64(session.configId ?? session.config_id);
  return Boolean(config && companyId && configId &&
    parseStrictU64(session.organizationId ?? session.organization_id) === organizationId &&
    parseStrictU64(config.id) === configId &&
    parseStrictU64(config.organizationId ?? config.organization_id) === organizationId &&
    parseStrictU64(config.companyId ?? config.company_id) === companyId);
}

/** Payment methods are hints for reviewing the till slip, never evidence of a sale. */
export function drawerCashMethods(methods: readonly DrawerPaymentMethod[], methodIds: readonly unknown[], companyId: bigint): string[] {
  const allowed = new Set(methodIds.map(parseStrictU64).filter((id) => id != null && id > 0n));
  return methods.flatMap((row) => {
    const id = parseStrictU64(row.id);
    if (!id || !allowed.has(id) || parseStrictU64(row.companyId ?? row.company_id) !== companyId ||
        variantTag(row.paymentMethodType ?? row.payment_method_type).toLowerCase() !== 'cash' ||
        (row.isCashCount ?? row.is_cash_count) !== true || (row.isCardPayment ?? row.is_card_payment) === true ||
        typeof row.name !== 'string' || !row.name.trim()) return [];
    return [row.name];
  });
}

/** Match a known register currency exactly. For restricted configs the reviewer must choose a currency. */
export function drawerCurrency(currencies: readonly CurrencyRow[], id: unknown): DrawerCurrency | null {
  const target = parseStrictU64(id);
  if (!target) return null;
  const rows = currencies.filter((row) => parseStrictU64(row.id) === target);
  if (rows.length !== 1) return null;
  const code = String(rows[0]?.code ?? '').toUpperCase();
  const decimals = rows[0]?.decimalPlaces ?? rows[0]?.decimal_places;
  if (!/^[A-Z]{3}$/.test(code) || typeof decimals !== 'number' ||
      !Number.isInteger(decimals) || decimals < 0 || decimals > 6) return null;
  return { code, decimals };
}

/** A local suggestion only. Never infer a balance from a till number, timestamp or sales total. */
export function suggestedCashCount(message: string, currency: DrawerCurrency): string | null {
  const text = message.trim();
  if (text.length > 1000 || /[\r\n]/.test(text)) return null;
  const match = /\b(?:counted(?: cash)?|cash (?:counted|count)|closing cash)\s*[:=]?\s*([a-z]{3})\s+((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\.?$/i.exec(text);
  if (!match || match[1]?.toUpperCase() !== currency.code) return null;
  const prefix = text.slice(0, match.index);
  if (/\b(?:counted|cash count|closing cash|correction|[a-z]{3}\s+\d)/i.test(prefix)) return null;
  const value = match[2]!.replaceAll(',', '');
  return paymentMoneyMinor(value, currency.decimals) == null ? null : value;
}

export interface DrawerEntries {
  counted: string;
  receipts: string;
  added: string;
  removed: string;
}

/** All entries are explicit. Net settled cash can be negative after refunds. */
export function reviewDrawer(opening: unknown, values: DrawerEntries, decimals: number) {
  const start = paymentMoneyMinor(opening, decimals);
  const receipts = paymentMoneyMinor(values.receipts, decimals);
  const added = paymentMoneyMinor(values.added, decimals);
  const removed = paymentMoneyMinor(values.removed, decimals);
  const counted = paymentMoneyMinor(values.counted, decimals);
  if (start == null || start < 0n || receipts == null || added == null || added < 0n ||
      removed == null || removed < 0n || counted == null || counted < 0n) return null;
  const expected = start + receipts + added - removed;
  if (expected < 0n || expected > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const closingBalance = Number(values.counted);
  if (paymentMoneyMinor(closingBalance, decimals) !== counted) return null;
  return { expected, counted, variance: counted - expected, closingBalance };
}

/** The close command accepts f64. Empty, malformed or negative input must never become zero. */
export function closingCashAmount(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && amount <= Number.MAX_SAFE_INTEGER ? amount : null;
}

export interface RegisterEntries {
  countedMinor: number;
  receiptsMinor: number;
  addedMinor: number;
  removedMinor: number;
  fromPayments: boolean;
}

export interface RegisterSnapshot {
  currencyId: string;
  code: string;
  decimals: number;
  openingMinor: number;
  orderCount: number;
  entries: RegisterEntries;
  expectedMinor: number;
  varianceMinor: number;
}

export interface RegisterEvent {
  revision: number;
  action: 'submit' | 'correct' | 'review';
  actorId: string;
  reason: string | null;
  recordedAt: string;
  linkedWhatsApp: boolean;
  snapshot: RegisterSnapshot;
}

export interface ImportedReport {
  revision: number;
  source: string;
  timestamp: string;
  proposal: { amount: string; currency: string; date: string; store: string; reference: string };
  token: string;
  alreadyLinked: boolean;
  countedMinor: number;
}

export interface ImportEvidence {
  revision: number | null;
  actorId: string;
  recordedAt: string;
  code: string;
  decimals: number;
  countedMinor: number;
}

export interface RegisterHistory {
  actorId: string;
  canPrefill: boolean;
  organizationId: string;
  companyId: string;
  configId: string;
  sessionId: string;
  currencyId: string;
  code: string;
  decimals: number;
  openingMinor: number;
  orderCount: number;
  netCashMinor: number | null;
  canSave: boolean;
  canReview: boolean;
  source: { id: string; body: string; contact: string; imported?: ImportedReport } | null;
  canAttach?: boolean;
  imports?: ImportEvidence[];
  events: RegisterEvent[];
}

export function minorInput(value: number, decimals: number): string {
  const digits = Math.abs(value).toString().padStart(decimals + 1, '0');
  return (value < 0 ? '-' : '') + (decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits);
}

export function worksheetEntries(history?: RegisterHistory): DrawerEntries {
  const latest = history?.events[0]?.snapshot;
  const previous = latest && history && latest.currencyId === history.currencyId &&
    latest.decimals === history.decimals && latest.code === history.code ? latest.entries : null;
  const input = (amount?: number) => amount == null ? '' : minorInput(amount, history!.decimals);
  return {
    counted: history?.source ? input(history.source.imported?.countedMinor) : input(previous?.countedMinor),
    receipts: input(history?.netCashMinor ?? (latest?.orderCount === history?.orderCount ? previous?.receiptsMinor : undefined)),
    added: input(previous?.addedMinor),
    removed: input(previous?.removedMinor),
  };
}

export function registerEntries(values: DrawerEntries, history: RegisterHistory): RegisterEntries | null {
  const read = (input: string) => paymentMoneyMinor(input, history.decimals);
  const counted = read(values.counted);
  const receipts = read(values.receipts);
  const added = read(values.added);
  const removed = read(values.removed);
  if (counted == null || receipts == null || added == null || removed == null ||
      !reviewDrawer(minorInput(history.openingMinor, history.decimals), values, history.decimals) ||
      (history.source?.imported && Number(counted) !== history.source.imported.countedMinor) ||
      (history.netCashMinor != null && Number(receipts) !== history.netCashMinor)) return null;
  return { countedMinor: Number(counted), receiptsMinor: Number(receipts), addedMinor: Number(added),
    removedMinor: Number(removed), fromPayments: history.netCashMinor != null };
}

export function validImportedReport(history: RegisterHistory): boolean {
  const imported = history.source?.imported;
  if (!history.source?.id.startsWith('history-')) return !imported;
  return Boolean(imported && imported.token && Number.isSafeInteger(imported.revision) && imported.revision > 0 &&
    imported.proposal.currency === history.code &&
    Number.isSafeInteger(imported.countedMinor) && imported.countedMinor >= 0 &&
    paymentMoneyMinor(imported.proposal.amount, history.decimals) === BigInt(imported.countedMinor));
}
