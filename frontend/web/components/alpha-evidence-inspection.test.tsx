import React from 'react'
import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { i18n } from '@lumiere/i18n'
import {
  AlphaEvidenceInspection,
  type AlphaEvidenceInspectionModel,
} from './alpha-evidence-inspection'

// Shared UI dependencies also support the classic JSX transform used by the Node test loader.
Object.assign(globalThis, { React })

const renderEvidence = (evidence: AlphaEvidenceInspectionModel) =>
  renderToStaticMarkup(<AlphaEvidenceInspection evidence={evidence} />)

test('presents the supplied Warehouse observation and exact next step without claiming a verified effect', () => {
  const html = renderEvidence({
    state: 'blocked',
    facts: [
      { label: 'Pieces', value: 0 },
      { label: 'Kilograms', value: '12.25' },
    ],
    blockers: ['Map the observed location.'],
    source: { label: 'Shop counts.csv · row 17' },
    next: { label: 'Open locations', href: '/inventory?tab=stock-locations' },
  })

  assert.ok(
    html.includes(
      i18n.t('alphaEvidence.blocked', { defaultValue: 'Needs review' }),
    ),
  )
  assert.match(html, /<dt[^>]*>Pieces<\/dt><dd[^>]*>0<\/dd>/)
  assert.match(html, /<dt[^>]*>Kilograms<\/dt><dd[^>]*>12\.25<\/dd>/)
  assert.match(html, /<li>Map the observed location\.<\/li>/)
  assert.match(html, /<span[^>]*>Shop counts\.csv · row 17<\/span>/)
  assert.match(
    html,
    /href="\/inventory\?tab=stock-locations">Open locations<\/a>/,
  )
  assert.doesNotMatch(html, />Verified</)
})

test('shows only supplied pinned source and task links for a verified Sales receipt', () => {
  const html = renderEvidence({
    state: 'verified',
    facts: [{ label: 'Exact line reference', value: 'INV-23-L1' }],
    blockers: [],
    source: {
      label: 'Shop sales.xlsx / Sales · row 42 · Revision 3',
      href: '/settings?section=imports#source-review-history',
      action: <button type="button">Preview pinned file</button>,
    },
    next: {
      label: 'Open saved task',
      href: '/settings?section=imports#import-task',
    },
  })

  assert.ok(
    html.includes(
      i18n.t('alphaEvidence.verified', { defaultValue: 'Verified' }),
    ),
  )
  assert.match(html, /INV-23-L1/)
  assert.match(html, /href="\/settings\?section=imports#source-review-history"/)
  assert.match(html, /<button type="button">Preview pinned file<\/button>/)
  assert.match(
    html,
    /href="\/settings\?section=imports#import-task">Open saved task<\/a>/,
  )
  assert.doesNotMatch(html, /<ul/)
})
