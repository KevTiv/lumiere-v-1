import { parseRecordId } from '@lumiere/erp-shared/u64';
import { HistoryFieldDiff } from '@lumiere/ui/entity-views/history-field-diff';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { TFunction } from 'i18next';

interface RenamePreview {
  selection: { id: unknown; name: string };
  categories: readonly EntityRow[];
  organizationId: bigint;
  companyId: bigint;
  name: unknown;
}

/** Mirror the rename command's trimmed input and exact name precondition. */
export function categoryRenamePreview(t: TFunction, { selection, categories, organizationId, companyId, name }: RenamePreview) {
  const proposed = typeof name === 'string' ? name.trim() : '';
  const id = parseRecordId(selection.id);
  if (!id || !proposed || proposed === selection.name) return null;
  const matches = categories.filter((row) => parseRecordId(row.id) === id);
  const category = matches[0];
  if (!category || matches.length !== 1 || category.name !== selection.name ||
      parseRecordId(category.organizationId ?? category.organization_id) !== organizationId ||
      category.deletedAt != null || category.deleted_at != null) return null;
  const owner = category.companyId ?? category.company_id;
  if (owner != null && parseRecordId(owner) !== companyId) return null;

  return (
    <HistoryFieldDiff
      beforeLabel={t('recordChanges.before')}
      afterLabel={t('common.formPreview.label')}
      fields={[{
        id: 'name',
        label: `${t('inventory.forms.newProductCategory.fields.name')} · #${id}`,
        before: { kind: 'value', value: selection.name },
        after: { kind: 'value', value: proposed },
      }]}
    />
  );
}
