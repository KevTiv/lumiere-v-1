'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useErpSession } from '@lumiere/erp-session';
import { workspaceOwner } from '@lumiere/ui/lib/workspace-position';
import { readRecordListContext } from '@lumiere/ui/lib/record-list-context';
import { buildRecordNavigation, type RecordNavigationInput } from '@/lib/record-navigation';

/**
 * Previous / next for a record page. Follows the list the user opened the record from (its
 * filters, search, sort and grouping) when that list published one, else the default order.
 */
export function useRecordNavigation<T>(input: RecordNavigationInput<T>) {
  const { rows, currentId, basePath, returnHref } = input;
  const owner = workspaceOwner(useErpSession());
  const [context, setContext] = useState<{ basePath: string; owner?: string; ids?: string[] }>();
  useEffect(() => {
    setContext({ basePath, owner, ids: readRecordListContext(basePath, undefined, Date.now(), owner) });
  }, [basePath, owner]);
  const contextIds = context?.basePath === basePath && context.owner === owner ? context.ids : undefined;
  const latest = useRef(input);
  latest.current = input;
  return useMemo(
    () => buildRecordNavigation({ ...latest.current, rows, currentId, basePath, contextIds, returnHref }),
    [rows, currentId, basePath, contextIds, returnHref],
  );
}
