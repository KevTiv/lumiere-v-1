import { useTranslation } from '@lumiere/i18n';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { usePosPaymentMethods } from '@lumiere/query-hooks/hooks/sales';
import { useCurrencyFormat } from '@lumiere/ui';
import type { DrawerMethod } from '../../pos-effects';

interface DrawerProps {
  organizationId: bigint;
  companyId: bigint;
  currencyId?: bigint;
  methods: DrawerMethod[];
  showNames: boolean;
}

export function DrawerMethods(props: DrawerProps) {
  return props.showNames ? <NamedMethods {...props} /> : <MethodTotals {...props} />;
}

function NamedMethods(props: DrawerProps) {
  const methods = usePosPaymentMethods(props.companyId);
  const names = new Map(
    (methods.isSuccess ? methods.data : [])
      .filter(
        (row) =>
          parseStrictU64(row.organizationId) === props.organizationId &&
          parseStrictU64(row.companyId) === props.companyId,
      )
      .map((row) => [String(row.id), row.name]),
  );
  return <MethodTotals {...props} names={names} />;
}

function MethodTotals({ methods, currencyId, names }: DrawerProps & { names?: Map<string, string> }) {
  const { t } = useTranslation();
  const { money } = useCurrencyFormat();
  return (
    <section className="rounded-(--panel-radius) border p-(--panel-padding)" data-testid="pos-session-methods">
      <h3 className="text-sm font-semibold">
        {t('pos.session.methodTotals', { defaultValue: 'Net payments by method' })}
      </h3>
      <dl className="mt-2 divide-y text-sm">
        {methods.map(({ methodId, net }) => (
          <div className="flex items-center justify-between gap-3 py-2" key={String(methodId)}>
            <dt className="break-words">
              {names?.get(String(methodId))}{' '}
              <span className="text-muted-foreground">#{String(methodId)}</span>
            </dt>
            <dd className="tabular-nums">{money(net, currencyId)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
