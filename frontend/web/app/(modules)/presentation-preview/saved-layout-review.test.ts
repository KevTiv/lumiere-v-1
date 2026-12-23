import assert from 'node:assert/strict'
import test from 'node:test'
import type { SavedDraft } from '@lumiere/presentation-core'
import { createInitialDraft, stateAfterConflict, stateAfterSave, stateFromSavedDraft, updateDraft } from './draft-state'
import { savedLayoutChanges } from './saved-layout-review'

const options = { applicationContract: 'contract', fields: ['id', 'name', 'state'] }

function snapshot(revision: string, fields: string[]): SavedDraft {
  const definition = createInitialDraft(options.applicationContract)
  definition.baseRevision = revision
  definition.pages[0]!.nodes[0]!.fields = fields
  definition.pages[0]!.nodes[1]!.fields = ['id']
  return { definition, revision, moduleKey: definition.moduleId, definitionHash: 'a'.repeat(64) }
}

const loaded = stateFromSavedDraft(snapshot('9007199254740992', ['id', 'name']))
const edited = updateDraft(loaded, { ...loaded.definition, title: 'Local edit' })
const next = () => snapshot('9007199254740993', ['name', 'id'])

test('uses the loaded version, preserves order and omits local edits and evidence', () => {
  const server = next()
  server.definition.evidenceBinding = { companyId: '4', decisionIds: ['123'], claimIds: [] }
  const conflict = stateAfterConflict(edited, null)
  assert.deepEqual(savedLayoutChanges(conflict, server, options, '4'), [
    { field: 'collectionFields', before: 'id → name', after: 'name → id' },
  ])
  assert.equal(conflict.definition.title, 'Local edit')
  assert.equal(conflict.revision, '9007199254740992')
})

test('advances the baseline to the saved response even while a later edit stays dirty', () => {
  const newer = updateDraft(edited, { ...edited.definition, title: 'Later edit' })
  const saved = next()
  saved.definition.title = 'Local edit'
  const state = stateAfterSave(newer, saved, edited.definition)
  const latest = snapshot('9007199254740994', ['name', 'id'])
  latest.definition.title = 'New title'
  latest.definition.pages[0]!.nodes[1]!.fields.push('state')
  assert.deepEqual(savedLayoutChanges(state, latest, options, '4'), [
    { field: 'moduleTitle', before: 'Local edit', after: 'New title' },
    { field: 'detailFields', before: 'id', after: 'id → state' },
  ])
  assert.equal(state.definition.title, 'Later edit')
})

test('skips missing, stale, unauthorized, ambiguous and incompatible layouts', () => {
  const compare = (server: SavedDraft) => savedLayoutChanges(edited, server, options, '4')
  assert.deepEqual(savedLayoutChanges({ ...edited, baseline: null }, next(), options, '4'), [])
  assert.deepEqual(compare(snapshot(loaded.revision!, ['state'])), [])
  assert.deepEqual(compare(snapshot('1', ['state'])), [])
  assert.deepEqual(compare({ ...next(), moduleKey: 'other' }), [])
  for (const change of [
    { applicationContract: 'other' }, { componentCatalogVersion: 2 }, { baseRevision: '1' },
    { evidenceBinding: { companyId: '5', decisionIds: ['2'], claimIds: [] } },
    { pages: [...next().definition.pages, ...next().definition.pages] },
  ]) assert.deepEqual(compare({ ...next(), definition: { ...next().definition, ...change } }), [])
  for (const fields of [['restricted'], ['id', 'id']]) assert.deepEqual(compare(snapshot(next().revision, fields)), [])
  const otherNode = next()
  otherNode.definition.pages[0]!.nodes[1]!.id = 'different'
  assert.deepEqual(compare(otherNode), [])
  assert.deepEqual(savedLayoutChanges(edited, next(), { ...options, fields: ['id'] }, '4'), [])
})
