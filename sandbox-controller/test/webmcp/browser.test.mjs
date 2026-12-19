// Opt-in native trace with the frontend's Playwright dependency, from repo root:
// WEBMCP_CHROMIUM=/usr/bin/chromium node --test sandbox-controller/test/webmcp/browser.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const { chromium } = createRequire(new URL('../../../frontend/web/package.json', import.meta.url))('playwright');
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const base = '../../../api-server/src/reports/symbolic/';
const contract = await read(base + 'mcp/public-tool-v1.json');
const proposal = JSON.parse(await read(base + 'fixtures/monthly-expense-review-v1.json'));
const input = { requestId: '4bf1218c-89e2-490b-801e-c70e73fd7f84', proposal };
const marker = 'private-input-must-not-be-echoed';
const origin = 'https://webmcp-test.invalid';
const assets = new Map([
  [origin + '/', ['text/html', await read('index.html')]],
  [origin + '/demo.mjs', ['text/javascript', await read('demo.mjs')]],
  [origin + '/contract.mjs', ['text/javascript', 'export default ' + contract]],
]);

async function openDemo(t, args, policy = 'tools=(self)') {
  const browser = await chromium.launch({ executablePath: process.env.WEBMCP_CHROMIUM, args });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(4000);
  const traffic = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if ([marker, input.requestId].some(value => message.text().includes(value))) errors.push('input logged');
  });
  // No listener or deployed route. Fulfill just three static assets and deny
  // every other request, including requests to the synthetic origin itself.
  await page.context().route('**/*', async route => {
    const request = route.request();
    const url = request.url();
    traffic.push([url, request.method(), await request.headerValue('cookie'), await request.headerValue('authorization')]);
    if (!assets.has(url)) return route.abort();
    const [contentType, body] = assets.get(url);
    await route.fulfill({ contentType, body, headers: {
      'Cache-Control': 'no-store',
      'Permissions-Policy': policy,
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer',
    } });
  });
  await page.goto(origin);
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(traffic, [...assets.keys()].map(url => [url, 'GET', null, null]));
  });
  t.diagnostic('Chromium ' + browser.version() + ' ' + args.join(' '));
  return page;
}

const webmcp = ['--enable-blink-features=WebMCP'];
const names = page => page.evaluate(async () => (await document.modelContext.getTools()).map(tool => tool.name));
const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
const waitForStatus = (page, message) => page.getByText(message, { exact: true }).waitFor();

// Invoke a discovered browser tool, never a page helper or a DOM substitute.
function invoke(page, args = input, abortable = false) {
  return page.evaluate(async ({ args, abortable }) => {
    const context = document.modelContext;
    const [tool] = await context.getTools();
    const controller = new AbortController();
    if (abortable) window.abortInvocation = () => controller.abort();
    // Chromium 154 uses JSON strings. Newer drafts take objects directly.
    const payload = typeof tool.inputSchema === 'string' ? JSON.stringify(args) : args;
    try {
      const result = await context.executeTool(tool, payload, { signal: controller.signal });
      return typeof result === 'string' ? JSON.parse(result) : result;
    } catch (error) {
      return { browserError: error.name };
    }
  }, { args, abortable });
}

function assertReply(result, text, isError = true) {
  assert.deepEqual(result, { content: [{ type: 'text', text }], isError });
}

test('default browser feature detection leaves the tool off', async t => {
  const page = await openDemo(t, []);
  const available = await page.evaluate(() => typeof document.modelContext?.registerTool === 'function');
  t.diagnostic('document.modelContext.registerTool available by default = ' + available);
  assert.equal(await page.locator('#toggle').isDisabled(), !available);
  if (available) assert.deepEqual(await names(page), []);
  else await waitForStatus(page, 'WebMCP unavailable.');
});

test('browser permissions policy can deny registration', async t => {
  const page = await openDemo(t, webmcp, 'tools=()');
  if (await page.locator('#toggle').isDisabled()) return;
  await click(page, 'Enable demo tool');
  await waitForStatus(page, 'Demo tool unavailable.');
});

test('native discovery, consent, cancellation, abort and scope cleanup', { timeout: 30000 }, async t => {
  const page = await openDemo(t, webmcp);
  const dialog = page.getByRole('dialog');
  assert.deepEqual(await names(page), []);
  await page.locator('#toggle').evaluate(element => element.click());
  assert.deepEqual(await names(page), []);
  await click(page, 'Enable demo tool');
  await waitForStatus(page, 'Demo tool ready.');
  assert.deepEqual(await names(page), ['lumiere_propose_expense_review']);
  const schema = await page.evaluate(async () => (await document.modelContext.getTools())[0].inputSchema);
  assert.deepEqual(typeof schema === 'string' ? JSON.parse(schema) : schema, JSON.parse(contract).inputSchema);

  for (const invalid of [
    { ...input, requestId: input.requestId.toUpperCase() },
    { ...input, requestId: input.requestId.replace('-4', '-3') },
    { ...input, additional: marker },
    { ...input, proposal: { ...proposal, blocks: proposal.blocks.map(() => proposal.blocks[0]) } },
    { ...input, proposal: { ...proposal, blocks: [{ ...proposal.blocks[0], note: marker }, ...proposal.blocks.slice(1)] } },
  ]) {
    assertReply(await invoke(page, invalid), 'Invalid demo layout.');
    assert.equal(await dialog.isVisible(), false);
    assert.equal((await page.content()).includes(marker), false);
  }

  const confirmed = invoke(page);
  await dialog.waitFor();
  assert.deepEqual(await dialog.locator('li').allTextContents(),
    ['Posting evidence', 'Expense count and total', 'Missing receipts']);
  await page.locator('#confirm').evaluate(element => element.click());
  assert.equal(await dialog.isVisible(), true);
  await click(page, 'Confirm demo');
  assertReply(await confirmed, 'Local demo confirmed. Nothing submitted.', false);

  const cancel = invoke(page, { ...input, proposal: { ...proposal, blocks: proposal.blocks.toReversed() } });
  await dialog.waitFor();
  assert.equal(await dialog.locator('li').first().textContent(), 'Missing receipts');
  await click(page, 'Cancel');
  assertReply(await cancel, 'Demo cancelled. Nothing submitted.');

  const first = invoke(page);
  await dialog.waitFor();
  assertReply(await invoke(page), 'Demo cancelled. Nothing submitted.');
  assert.equal(await dialog.isVisible(), true);
  await page.keyboard.press('Escape');
  assertReply(await first, 'Demo cancelled. Nothing submitted.');

  const abort = invoke(page, input, true);
  await dialog.waitFor();
  await page.evaluate(() => window.abortInvocation());
  assert.deepEqual(await abort, { browserError: 'AbortError' });
  await dialog.waitFor({ state: 'hidden' });
  await click(page, 'Disable demo tool');
  assert.deepEqual(await names(page), []);

  await click(page, 'Enable demo tool');
  await waitForStatus(page, 'Demo tool ready.');
  const leaving = invoke(page);
  await dialog.waitFor();
  await page.evaluate(() => { location.hash = 'out-of-scope'; });
  await dialog.waitFor({ state: 'hidden' });
  assertReply(await leaving, 'Demo cancelled. Nothing submitted.');
  assert.deepEqual(await names(page), []);
  assert.equal(await page.locator('#toggle').isDisabled(), true);
  assert.deepEqual(await page.context().storageState(), { cookies: [], origins: [] });
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  assert.equal((await page.content()).includes(input.requestId), false);

  await page.evaluate(() => { location.hash = ''; });
  assert.equal(await page.locator('#toggle').isDisabled(), true);
});
