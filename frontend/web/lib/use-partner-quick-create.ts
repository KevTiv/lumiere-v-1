'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { useCreateContact } from '@lumiere/query-hooks/hooks/crm';
import { useRBAC } from '@lumiere/ui';
import type { SelectField } from '@lumiere/ui/lib/form-types';

/** "Create customer/vendor" for a partner picker; undefined when the user cannot create contacts. */
export function usePartnerQuickCreate(
  organizationId: bigint,
  companyId: bigint | undefined,
  role: 'customer' | 'vendor',
): SelectField['quickCreate'] {
  const { t } = useTranslation();
  const { permissionsReady, checkPermission } = useRBAC();
  const { mutateAsync } = useCreateContact(organizationId, { companyId });
  const allowed =
    permissionsReady === true && !!companyId && checkPermission('contact', 'create').allowed;

  return useMemo(() => {
    if (!allowed) return undefined;
    return {
      label:
        role === 'customer'
          ? t('common.quickCreate.customer', { defaultValue: 'Create customer' })
          : t('common.quickCreate.vendor', { defaultValue: 'Create vendor' }),
      create: (name: string) =>
        mutateAsync({ name, isCustomer: role === 'customer', isVendor: role === 'vendor' }),
    };
  }, [allowed, mutateAsync, role, t]);
}
