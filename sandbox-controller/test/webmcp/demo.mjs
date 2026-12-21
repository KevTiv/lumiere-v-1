// Test-only document. The test runner supplies the public contract in memory.
import tool from './contract.mjs';

const { requestId, proposal } = tool.inputSchema.properties;
const uuid = new RegExp(requestId.pattern);
const layout = proposal.properties;
const labels = {
  missing_posting_count: 'Posting evidence',
  expense_count_and_total: 'Expense count and total',
  missing_receipt_count: 'Missing receipts',
};

// Match only the finite public examples, ignoring object key order. Never
// traverse an input tree deeper than the known contract or display input text.
function matches(value, expected) {
  if (typeof expected !== 'object') return value === expected;
  return value !== null && typeof value === 'object'
    && Array.isArray(value) === Array.isArray(expected)
    && Object.keys(value).length === Object.keys(expected).length
    && Object.keys(expected).every(key => Object.hasOwn(value, key) && matches(value[key], expected[key]));
}

function preview(input) {
  const body = input?.proposal;
  if (typeof input?.requestId !== 'string' || input.requestId.length !== 36
    || !uuid.test(input.requestId) || Object.keys(input).length !== 2
    || body?.schemaVersion !== layout.schemaVersion.const || body.design !== layout.design.const
    || Object.keys(body).length !== 3 || !Array.isArray(body.blocks)
    || body.blocks.length !== layout.blocks.items.enum.length) return null;

  const sections = body.blocks.map(block => {
    const known = layout.blocks.items.enum.find(item => matches(block, item));
    return labels[known?.phrase ?? known?.then?.phrase];
  });
  if (!sections.every(Boolean) || new Set(sections).size !== sections.length) return null;
  return sections;
}

const dialog = document.querySelector('dialog');
const toggle = document.querySelector('#toggle');
const status = document.querySelector('#status');
const context = document.modelContext;
let registration;

const reply = (text, isError) => ({ content: [{ type: 'text', text }], isError });
const declined = () => reply('Demo cancelled. Nothing submitted.', true);

function execute(input, options, enabled) {
  if (!options?.signal || enabled.aborted || options.signal.aborted || dialog.open) return declined();
  const sections = preview(input);
  if (!sections) return reply('Invalid demo layout.', true);

  const signal = AbortSignal.any([enabled, options.signal]);
  return new Promise(resolve => {
    const listeners = new AbortController();
    const listen = { signal: listeners.signal };
    const list = dialog.querySelector('ol');
    function finish(confirmed) {
      listeners.abort();
      dialog.close();
      list.replaceChildren();
      resolve(confirmed && !signal.aborted
        ? reply('Local demo confirmed. Nothing submitted.', false)
        : declined());
    }
    signal.addEventListener('abort', () => finish(false), listen);
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); }, listen);
    dialog.querySelector('#cancel').addEventListener('click', () => finish(false), listen);
    dialog.querySelector('#confirm').addEventListener('click', event => {
      if (event.isTrusted && navigator.userActivation.isActive) finish(true);
    }, listen);
    for (const section of sections) {
      const item = document.createElement('li');
      item.textContent = section;
      list.append(item);
    }
    dialog.showModal();
  });
}

function disable() {
  registration?.abort();
  registration = undefined;
  toggle.textContent = 'Enable demo tool';
  status.textContent = 'Demo tool off.';
}

if (isSecureContext && top === window && location.href === 'https://webmcp-test.invalid/'
    && typeof context?.registerTool === 'function' && typeof AbortSignal.any === 'function') {
  disable();
  toggle.disabled = false;
  toggle.addEventListener('click', async event => {
    if (!event.isTrusted || !navigator.userActivation.isActive) return;
    if (registration) return disable();
    registration = new AbortController();
    const { signal } = registration;
    toggle.textContent = 'Disable demo tool';
    status.textContent = 'Enabling demo tool…';
    try {
      await context.registerTool({
        name: tool.name,
        description: 'Try a monthly expense layout in a local demo. Nothing is sent or saved.',
        inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: false },
        execute: (input, options) => execute(input, options, signal),
      }, { signal, exposedTo: [] });
      if (!signal.aborted) status.textContent = 'Demo tool ready.';
    } catch {
      if (signal.aborted) return;
      disable();
      status.textContent = 'Demo tool unavailable.';
    }
  });

  // This page has a single synthetic scope. Leaving it requires a fresh opt-in.
  for (const event of ['pagehide', 'hashchange', 'popstate']) {
    window.addEventListener(event, () => { disable(); toggle.disabled = true; });
  }
}
