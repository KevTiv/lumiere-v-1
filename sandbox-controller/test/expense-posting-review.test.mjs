import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatasetBroker } from '../src/broker.mjs';
import { createActorAuthorizer } from '../src/authority.mjs';
import { loadRuntimeProfile } from '../src/bundle.mjs';
import { SandboxController } from '../src/controller.mjs';
import { dispatchControllerRequest } from '../src/dispatch.mjs';
import { getReviewedComputation } from '../src/reviewed-computations.mjs';
import { ExecutionJournal } from '../src/journal.mjs';
import { runJavaScript } from '../src/runtime/index.mjs';

const expenseReviewId = 'expense_posting_review_v1';
const fixture = JSON.parse(await readFile(new URL('./fixtures/expense-posting-review-v1.json', import.meta.url), 'utf8'));
const parity = JSON.parse(await readFile(new URL('./fixtures/expense-symbolic-parity-v1.json', import.meta.url), 'utf8'));
const reviewed = getReviewedComputation(expenseReviewId);
const profile = await loadRuntimeProfile({ region: 'eu-west4-drams3a' });
const scope = { actorIdentity: 'synthetic-finance-reviewer', organizationId: '1', companyId: '2',
  runId: '3', policyGeneration: 'synthetic-expenses-v1' };

async function setup(t, actorAuthorizer) {
  const root = await mkdtemp(join(tmpdir(), 'expense-review-'));
  const path = join(root, 'journal.sqlite');
  const grants = new Set([expenseReviewId, ...reviewed.sourceCapabilities]);
  const calls = { create: 0, execute: 0, destroy: 0 };
  const provider = {
    profileHash: profile.digest,
    async create({ onCreated }) {
      calls.create++;
      const handle = { id: 'synthetic-vm', expiresAt: Date.now() + 60_000 };
      await onCreated(handle);
      return handle;
    },
    async execute(_handle, { input, signal, onSession }) {
      calls.execute++;
      await onSession('synthetic-session');
      return runJavaScript(input, { signal });
    },
    async destroy() { calls.destroy++; return { status: 'destroyed' }; },
  };
  const authorize = actorAuthorizer ?? (async ({ computationId, sourceCapabilities }) => {
    if (computationId === undefined) return true;
    return computationId === expenseReviewId && grants.has(computationId)
      && sourceCapabilities.length === reviewed.sourceCapabilities.length
      && sourceCapabilities.every(capability => grants.has(capability));
  });
  const f = {
    provider, calls, grants, authorize,
    open() {
      this.journal?.close();
      this.journal = new ExecutionJournal(path);
      this.broker = new DatasetBroker({ store: this.journal, authorize, reviewedComputations: [expenseReviewId] });
      this.controller = new SandboxController({ journal: this.journal, broker: this.broker, provider, authorize, mode: 'synthetic' });
    },
    call(method, path, body) {
      return dispatchControllerRequest({ method, url: new URL(path, 'http://controller.invalid'), body,
        broker: this.broker, controller: this.controller });
    },
    async issue(patch = {}) {
      const result = await this.call('POST', '/v1/datasets', { scope, schema: reviewed.schema,
        disclosurePolicy: expenseReviewId, sourceCapabilities: reviewed.sourceCapabilities, rows: fixture.rows,
        expiresAt: new Date(Date.now() + 60_000).toISOString(), ...patch });
      return result.dataset;
    },
    request(dataset) { return { scope, requestKey: randomBytes(32).toString('hex'), computationId: expenseReviewId,
      datasetIds: [dataset.id], profileRef: 'sha256:' + profile.digest }; },
    async execute(request) { return (await this.call('POST', '/v1/executions', request)).execution; },
  };
  f.open();
  t.after(async () => { f.journal.close(); await rm(root, { recursive: true, force: true }); });
  return f;
}

// The native report owns scope, currency, excluded rows and private wording.
// Expand only the fixture shorthand before submitting the five reviewed fields.
function normalizedRows(vector) {
  return vector.rows.flatMap(({ repeat = 1, ...row }) =>
    Array.from({ length: repeat }, () => ({ ...row })));
}

for (const vector of parity.accepted) {
  test('symbolic expense parity with Rust: ' + vector.name, async t => {
    const f = await setup(t);
    const rows = normalizedRows(vector);
    const dataset = await f.issue({ rows });
    const request = f.request(dataset);
    const execute = f.provider.execute;
    let guestInput;
    f.provider.execute = (handle, options) => {
      guestInput = structuredClone(options.input);
      return execute(handle, options);
    };

    const result = await f.execute(request);
    assert.equal(result.status, 'completed');
    assert.equal(result.profileRef, 'sha256:' + profile.digest);
    assert.equal(result.programHash, reviewed.programHash);
    assert.equal(guestInput.program, reviewed.program);
    assert.deepEqual(Object.keys(guestInput).sort(), ['datasets', 'limits', 'program']);
    assert.deepEqual(guestInput.datasets, [{ id: dataset.id, rows }]);
    assert.deepEqual(result.evidence, []);
    assert.equal(result.artifacts.length, 1);
    const [artifact] = result.artifacts;
    assert.equal(artifact.name, reviewed.artifactName);
    assert.equal(artifact.mimeType, 'application/json');
    assert.equal(artifact.sha256, createHash('sha256').update(artifact.content).digest('hex'));
    assert.deepEqual(JSON.parse(artifact.content), vector.report);
    assert.deepEqual(artifact.sourceDatasets, [dataset.id]);

    f.open();
    assert.deepEqual(f.journal.getDataset(dataset.id).rows, []);
    assert.deepEqual(f.journal.listUnsettled(), []);
    const reopen = { scope, requestKey: request.requestKey, artifactHash: artifact.sha256 };
    assert.deepEqual((await f.controller.readArtifact(reopen)).artifact, artifact);
    await assert.rejects(f.controller.readArtifact({ ...reopen, scope: { ...scope, actorIdentity: 'other' } }),
      { code: 'execution_not_found' });
    assert.deepEqual(f.calls, { create: 1, execute: 1, destroy: 1 });
  });
}

test('symbolic expense parity rejects unsafe running totals and state subtotals before dispatch', async t => {
  const f = await setup(t);
  assert.ok(parity.accepted.length && parity.rejected.length);
  for (const vector of parity.rejected) {
    await assert.rejects(f.issue({ rows: normalizedRows(vector) }), { code: 'reviewed_dataset_mismatch' }, vector.name);
  }
  assert.deepEqual(f.calls, { create: 0, execute: 0, destroy: 0 });
  assert.deepEqual(f.journal.listUnsettled(), []);
});

test('the pinned report executes, survives destruction and reopens without rerunning after restart', async t => {
  const f = await setup(t);
  const dataset = await f.issue();
  const request = f.request(dataset);
  const result = await f.execute(request);
  assert.equal(result.status, 'completed');
  assert.equal(result.programHash, reviewed.programHash);
  assert.deepEqual(result.evidence, []);
  assert.equal(result.artifacts.length, 1);
  const [artifact] = result.artifacts;
  assert.deepEqual(JSON.parse(artifact.content), fixture.report);
  assert.deepEqual(artifact.sourceDatasets, [dataset.id]);
  assert.deepEqual(f.calls, { create: 1, execute: 1, destroy: 1 });
  f.open();
  assert.deepEqual(f.journal.getDataset(dataset.id).rows, []);
  assert.deepEqual(f.journal.listUnsettled(), []);
  const path = '/v1/executions/' + request.requestKey + '/artifacts/' + artifact.sha256;
  const restored = await f.call('GET', path + '?' + new URLSearchParams(scope));
  assert.deepEqual(restored.artifact, artifact);
  assert.deepEqual(await f.execute(request), result);
  await assert.rejects(f.call('GET', path + '?' + new URLSearchParams({ ...scope, companyId: '4' })),
    { code: 'execution_not_found' });
  assert.equal(f.calls.create, 1);
  const empty = await f.issue({ rows: [] });
  await assert.rejects(f.execute({ ...request, datasetIds: [empty.id] }), { code: 'execution_identity_conflict' });
  const second = await f.execute(f.request(empty));
  assert.equal(second.programHash, result.programHash);
  const emptyReport = JSON.parse(second.artifacts[0].content);
  assert.equal(emptyReport.expenseCount, 0);
  assert.ok(emptyReport.states.every(state => state.count === 0 && state.amountMinorUnits === 0));
});

test('output withheld during uncertain destruction recovers after journal restart without redispatch', async t => {
  const f = await setup(t);
  const dataset = await f.issue();
  const request = f.request(dataset);
  const destroy = f.provider.destroy;
  f.provider.destroy = async () => ({ status: 'unknown' });
  const pending = await f.execute(request);
  assert.equal(pending.status, 'cleanup_pending');
  assert.equal(pending.artifacts, undefined);
  assert.deepEqual(f.journal.listUnsettled().map(record => record.requestKey), [request.requestKey]);
  const stored = f.journal.getExecution(request.requestKey).artifacts[0];
  const artifactRequest = { scope, requestKey: request.requestKey, artifactHash: stored.sha256 };
  await assert.rejects(f.controller.readArtifact(artifactRequest), { code: 'artifact_not_available' });
  f.open();
  f.provider.destroy = destroy;
  assert.equal((await f.controller.reconcile(request)).status, 'completed');
  assert.deepEqual(f.journal.getDataset(dataset.id).rows, []);
  assert.deepEqual(f.journal.listUnsettled(), []);
  assert.deepEqual(JSON.parse((await f.controller.readArtifact(artifactRequest)).artifact.content), fixture.report);
  assert.deepEqual(f.calls, { create: 1, execute: 1, destroy: 1 });
});

test('loss of a source grant during destruction denies every subsequent output path', async t => {
  const f = await setup(t);
  const request = f.request(await f.issue());
  const destroy = f.provider.destroy;
  f.provider.destroy = async handle => {
    f.grants.delete('account_move:read');
    return destroy(handle);
  };
  await assert.rejects(f.execute(request), { code: 'authorization_denied' });
  f.open();
  assert.equal(f.journal.getExecution(request.requestKey).status, 'completed');
  const hash = f.journal.getExecution(request.requestKey).artifacts[0].sha256;
  for (const method of ['execute', 'inspect', 'cancel', 'reconcile']) {
    await assert.rejects(f.controller[method](request), { code: 'authorization_denied' });
  }
  await assert.rejects(f.controller.readArtifact({ ...request, artifactHash: hash }), { code: 'authorization_denied' });
  assert.equal(f.calls.create, 1);
});

test('scope mismatch cannot erase a foreign dataset, and invented or handwritten formulas cannot run with a report handle', async t => {
  const f = await setup(t);
  const dataset = await f.issue();
  const request = f.request(dataset);
  const foreign = { ...scope, organizationId: '4' };
  await assert.rejects(f.execute({ ...request, scope: foreign }), { code: 'handle_scope_mismatch' });
  assert.deepEqual(f.journal.getDataset(dataset.id).rows, fixture.rows);
  assert.equal(f.calls.execute, 0);
  await assert.rejects(f.execute({ ...request, program: 'return 1' }), { code: 'invalid_request' });
  await assert.rejects(f.execute({ ...request, computationId: 'unknown' }), { code: 'reviewed_computation_unavailable' });
  const { computationId, ...regular } = f.request(dataset);
  await assert.rejects(f.execute({ ...regular, program: reviewed.program }), { code: 'reviewed_dataset_mismatch' });
  assert.equal(f.calls.create, 0);
  assert.deepEqual(f.journal.getDataset(dataset.id).rows, fixture.rows);
});

test('broker requires the reviewed schema, safe cent amounts and all actor grants', async t => {
  const f = await setup(t);
  for (const patch of [
    { rows: [{ ...fixture.rows[0], state: 'other' }] },
    { rows: [{ ...fixture.rows[0], amountMinorUnits: 1.5 }] },
    { rows: [Number.MAX_SAFE_INTEGER, 1].map(amountMinorUnits => ({ ...fixture.rows[0], amountMinorUnits })) },
    { sourceCapabilities: ['hr_expense.read'] },
    { schema: { ...reviewed.schema, ref: 'arbitrary' } },
    { disclosurePolicy: 'finance-aggregate-v1' },
  ]) await assert.rejects(f.issue(patch), { code: 'reviewed_dataset_mismatch' });
  await assert.rejects(f.issue({ rows: [{ ...fixture.rows[0], receiptText: 'synthetic' }] }), { code: 'invalid_fields' });
  f.grants.delete(expenseReviewId);
  await assert.rejects(f.issue(), { code: 'authorization_denied' });
});

test('the provider cannot alter the amount, format, lineage or release additional private data', async t => {
  const f = await setup(t);
  const execute = f.provider.execute;
  for (const patch of [
    { content: JSON.stringify({ ...fixture.report, totalMinorUnits: fixture.report.totalMinorUnits + 1 }) },
    { content: JSON.stringify({ ...fixture.report, summary: 'private-test-canary' }) },
    { name: 'other.json' },
    { mimeType: 'text/plain' },
    { sourceDatasets: [] },
  ]) {
    const dataset = await f.issue();
    const request = f.request(dataset);
    f.provider.execute = async (...args) => {
      const proposed = await execute(...args);
      Object.assign(proposed.artifacts[0], patch);
      return proposed;
    };
    const result = await f.execute(request);
    assert.equal(result.status, 'failed');
    assert.equal(result.artifacts, undefined);
    assert.equal(result.evidence, undefined);
    assert.equal(f.journal.getExecution(request.requestKey).artifacts, undefined);
    assert.deepEqual(f.journal.getDataset(dataset.id).rows, []);
    assert.deepEqual(f.journal.listUnsettled(), []);
  }
});

test('the ordinary broker and production controller keep reviewed execution closed', async t => {
  const f = await setup(t);
  const broker = new DatasetBroker({ store: f.journal, authorize: f.authorize });
  assert.throws(() => broker.reviewedComputation(expenseReviewId), { code: 'reviewed_computation_unavailable' });
  const production = new SandboxController({ journal: f.journal, broker: f.broker, provider: f.provider, authorize: f.authorize });
  await assert.rejects(production.execute(f.request(await f.issue())), { code: 'sandbox_production_uncertified' });
  assert.equal(f.calls.create, 0);
});

test('native actor authority admits the reviewed path through cleanup and denies a stale privacy revision on reopen', async t => {
  const base = { placementGeneration: 1, policySnapshotHash: 'synthetic-policy', capabilityGrantsHash: 'synthetic-grants' };
  const generation = { ...base, computationId: expenseReviewId, privacyRevision: 1 };
  const reviewedScope = { ...scope, policyGeneration: createHash('sha256').update(JSON.stringify(generation)).digest('hex') };
  let revision = 1;
  const authorize = createActorAuthorizer({ apiBaseUrl: 'https://authority.invalid', actorToken: 'synthetic-token',
    scope: reviewedScope, requiredCapabilities: ['synthetic.execution'], fetchImpl: async (url) => {
      const owner = { actorIdentity: scope.actorIdentity, organizationId: scope.organizationId, companyId: scope.companyId };
      if (url === 'https://authority.invalid/v1/ai/capability-grants?companyId=2') {
        return Response.json({ ...owner, ...base, grants: [{ capabilityKey: 'synthetic.execution', maxRows: 1000, maxBytes: 65536 }] });
      }
      if (url === 'https://authority.invalid/v1/ai/harness/privacy-policy/effective?companyId=2&operation=expense_posting_review_v1') {
        return Response.json({ ...owner, privacy: { revision, allowedOperations: [expenseReviewId] }, operation: {
          id: expenseReviewId, allowed: true, externalRelease: false, placementGeneration: 1, policyRevision: revision,
        } });
      }
      return Response.json({}, { status: 404 });
    } });
  const f = await setup(t, authorize);
  const dataset = await f.issue({ scope: reviewedScope });
  const request = { ...f.request(dataset), scope: reviewedScope };
  const result = await f.execute(request);
  assert.equal(result.status, 'completed');
  f.open();
  assert.deepEqual(await f.controller.inspect(request), result);
  revision++;
  await assert.rejects(f.controller.readArtifact({ ...request, artifactHash: result.artifacts[0].sha256 }), { code: 'authorization_denied' });
});
