'use client';

import { useCallback, useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { orderDocumentHref } from '../lib/record-list-route';
import { Workflow } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import { Button, SmartButtons, type SmartButtonsProps } from '@lumiere/ui';

/** A shortcut opens the right inspector in one navigation and keeps the originating list. */
export function useOrderTabs(tabs: readonly string[]) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const requested = params.get('tab');
  const activeTab =
    requested && tabs.includes(requested) ? requested : 'overview';
  const setActiveTab = useCallback(
    (tab: string, recordId?: string | null) => {
      const next = new URLSearchParams(params.toString());
      if (tab === 'overview') next.delete('tab');
      else next.set('tab', tab);
      if (tab === 'handoffs' && recordId) next.set('relatedRecord', recordId);
      else next.delete('relatedRecord');
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    },
    [params, pathname, router],
  );
  const selectRelatedRecord = useCallback(
    (id: string | null) => setActiveTab('handoffs', id),
    [setActiveTab],
  );
  return { activeTab, setActiveTab, selectRelatedRecord };
}

export function useOrderDocumentHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (href: string) => orderDocumentHref(href, pathname, params.get('returnTo'));
}

/** Wait for all source reads, including the ones only enabled on the flow tab. */
export function useOrderSelection<T extends { id: string }>(
  records: readonly T[],
  selectedId: string | null,
  settled: boolean,
  onSelect: (id: string | null) => void,
) {
  const selected = records.find(({ id }) => id === selectedId);
  useEffect(() => {
    if (settled && selectedId !== null && !selected) onSelect(null);
  }, [settled, selectedId, selected, onSelect]);
  return selected;
}

export function OrderFlowActions({
  onViewFlow,
  ...props
}: SmartButtonsProps & { onViewFlow?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SmartButtons {...props} />
      {onViewFlow && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:min-h-11"
          data-testid={`${props.testIdPrefix}-view-flow`}
          onClick={onViewFlow}
        >
          <Workflow aria-hidden="true" className="size-4" />
          {t('recordGraph.viewFlow', { defaultValue: 'View flow' })}
        </Button>
      )}
    </div>
  );
}
