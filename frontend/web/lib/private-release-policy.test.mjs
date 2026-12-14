import assert from 'node:assert/strict'
import test from 'node:test'
import { requiresPrivatePageLogin } from './private-release-policy.ts'

test('anonymous production traffic cannot render ERP, onboarding or signup pages', () => {
  for (const path of ['/', '/overview', '/crm', '/accounting', '/onboarding', '/sign-up', '/sign-in-not-real']) {
    assert.equal(requiresPrivatePageLogin(path, true, false), true, path)
  }
})

test('public authentication and static resources remain reachable', () => {
  for (const path of ['/sign-in', '/forgot-password', '/reset-password', '/accept-invite', '/auth/invite/prepare', '/auth/callback',
    '/api/health', '/api/auth/signin', '/_next/static/chunk.js', '/robots.txt', '/favicon.ico']) {
    assert.equal(requiresPrivatePageLogin(path, true, false), false, path)
  }
})

test('session-bearing requests still reach real session authorization; dev is unchanged', () => {
  assert.equal(requiresPrivatePageLogin('/overview', true, true), false)
  assert.equal(requiresPrivatePageLogin('/overview', false, false), false)
})

test('the offline shell can precache without cookies but arbitrary reader paths stay private', () => {
  const hash = 'a'.repeat(20)
  for (const name of ['', 'sw.js', 'index.html', `client-${hash}.js`, `worker-${hash}.js`,
    `sqlite3-${hash}.wasm`, `style-${hash}.css`, `shell-${hash}.html`]) {
    assert.equal(requiresPrivatePageLogin('/offline/categories/' + name, true, false), false, name)
  }
  for (const name of ['private.json', 'data', 'index.html/private', 'client-bad.js', 'foo.js']) {
    assert.equal(requiresPrivatePageLogin('/offline/categories/' + name, true, false), true, name)
  }
})
