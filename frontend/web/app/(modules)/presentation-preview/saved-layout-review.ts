import type { SavedDraft } from '@lumiere/presentation-core'
import type { ModuleDraft } from '@lumiere/presentation-core/module-contract'
import type { PreviewOptions } from '@lumiere/presentation-core/preview-contract'
import type { DraftEditorState } from './draft-state'

interface LayoutChange {
  field: 'moduleTitle' | 'collectionFields' | 'detailFields'
  before: string
  after: string
}

// This editor controls one accounting collection and its linked detail.
// More complex drafts still use the existing reopen flow.
function layout(definition: ModuleDraft, options: PreviewOptions, companyId: string) {
  const page = definition.pages[0]
  if (!page || definition.pages.length !== 1 || page.nodes.length !== 2 ||
      definition.applicationContract !== options.applicationContract ||
      (definition.evidenceBinding && definition.evidenceBinding.companyId !== companyId)) return null

  const collection = page.nodes.find(node => node.kind === 'collection')
  const detail = page.nodes.find(node => node.kind === 'detail')
  if (!collection || !detail || collection.resource !== 'account-moves' ||
      detail.sourceNodeId !== collection.id || collection.id === detail.id) return null
  for (const node of [collection, detail]) {
    if (new Set(node.fields).size !== node.fields.length ||
        node.fields.some(field => !options.fields.includes(field))) return null
  }
  return { page, collection, detail }
}

/** Compare two saved revisions. A conflict response alone contains no layout. */
export function savedLayoutChanges(
  { baseline, revision }: DraftEditorState,
  saved: SavedDraft,
  options: PreviewOptions,
  companyId: string,
): LayoutChange[] {
  const next = saved.definition
  if (!baseline || !revision || !companyId || baseline.baseRevision !== revision ||
      next.baseRevision !== saved.revision || BigInt(saved.revision) <= BigInt(revision) ||
      baseline.moduleId !== saved.moduleKey || next.moduleId !== saved.moduleKey ||
      baseline.schemaVersion !== next.schemaVersion ||
      baseline.componentCatalogVersion !== next.componentCatalogVersion) return []

  const from = layout(baseline, options, companyId)
  const to = layout(next, options, companyId)
  if (!from || !to || from.page.id !== to.page.id) return []
  const changes: LayoutChange[] = []
  if (baseline.title !== next.title) {
    changes.push({ field: 'moduleTitle', before: baseline.title, after: next.title })
  }
  for (const kind of ['collection', 'detail'] as const) {
    const before = from[kind]
    const after = to[kind]
    if (before.id !== after.id || before.slot !== after.slot ||
        before.component.id !== after.component.id || before.component.version !== after.component.version) return []
    if (before.fields.length !== after.fields.length || before.fields.some((field, i) => after.fields[i] !== field)) {
      changes.push({
        field: kind === 'collection' ? 'collectionFields' : 'detailFields',
        before: before.fields.join(' → ').replaceAll('_', ' '),
        after: after.fields.join(' → ').replaceAll('_', ' '),
      })
    }
  }
  return changes
}
