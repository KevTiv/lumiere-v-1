import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { DatasetBroker } from '../src/broker.mjs';
import { SandboxController } from '../src/controller.mjs';
import { ExecutionJournal } from '../src/journal.mjs';
import { getReviewedComputation, reviewedComputationIds } from '../src/reviewed-computations.mjs';
import { runJavaScript } from '../src/runtime/index.mjs';

const cases = JSON.parse(await readFile(new URL('./fixtures/product-discount-comparison.json', import.meta.url), 'utf8'));
const reviewed = getReviewedComputation('product_discount_comparison_v1');
const scope = { actorIdentity: 'synthetic-actor', organizationId: '1', companyId: '1',
  runId: '1', policyGeneration: 'synthetic-catalog-v1' };

function setup(t) {
  const journal = new ExecutionJournal(':memory:');
  t.after(() => journal.close());
  const grants = new Set([reviewed.id, ...reviewed.sourceCapabilities]);
  const authorize = async ({ scope: current, computationId, sourceCapabilities }) =>
    Object.keys(scope).every(key => current[key] === scope[key]) &&
    (!computationId || (grants.has(computationId) && sourceCapabilities.every(key => grants.has(key))));
  const broker = new DatasetBroker({ store: journal, authorize, reviewedComputations: reviewedComputationIds });
  const provider = {
    profileHash: 'a'.repeat(64),
    async create({ onCreated }) {
      const handle = { id: 'synthetic-vm', expiresAt: Date.now() + 60_000 };
      await onCreated(handle);
      return handle;
    },
    async execute(_handle, { input, onSession, signal }) {
      await onSession('synthetic-session');
      return runJavaScript(input, { signal });
    },
    async destroy() { return { status: 'destroyed' }; },
  };
  const controller = new SandboxController({ journal, broker, provider, authorize, mode: 'synthetic' });
  return { journal, broker, controller, provider, grants, authorize,
    async issue(fixture, patch = {}) {
      return broker.issue({ scope, schema: reviewed.schema, rows: fixture.rows.map(row =>
        Object.fromEntries(reviewed.schema.fields.map(({ name }) => [name, row[name]]))),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      disclosurePolicy: reviewed.id, sourceCapabilities: reviewed.sourceCapabilities, ...patch });
    },
    request(dataset) { return { scope, requestKey: randomBytes(32).toString('hex'), datasetIds: [dataset.id],
      profileRef: 'sha256:' + provider.profileHash, computationId: reviewed.id }; },
  };
}

test('pinned product comparison matches each Rust fixture and releases only the actor-scoped result', async t => {
  const f = setup(t);
  for (const fixture of cases) {
    const dataset = await f.issue(fixture);
    const request = f.request(dataset);
    const result = await f.controller.execute(request);
    assert.equal(result.status, 'completed', fixture.case);
    assert.equal(result.programHash, reviewed.programHash);
    const expected = { outcome: fixture.expected.outcome };
    if (expected.outcome === 'winner') expected.index = fixture.rows.findIndex(row => row.id === fixture.expected.product.id);
    assert.deepEqual(result.evidence, []);
    assert.equal(result.artifacts.length, 1);
    const [artifact] = result.artifacts;
    assert.deepEqual(JSON.parse(artifact.content), expected, fixture.case);
    assert.deepEqual(artifact.sourceDatasets, [dataset.id]);
    assert.deepEqual(f.journal.getDataset(dataset.id).rows, []);
    assert.deepEqual((await f.controller.readArtifact({ ...request, artifactHash: artifact.sha256 })).artifact, artifact);
  }
  assert.deepEqual(f.journal.listUnsettled(), []);
});

test('protected comparison inputs require the original grant, schema and versioned formula', async t => {
  const f = setup(t);
  const dataset = await f.issue(cases[0]);
  const { computationId, ...request } = f.request(dataset);
  await assert.rejects(f.controller.execute({ ...request, program: reviewed.program }), { code: 'reviewed_dataset_mismatch' });
  f.grants.add('expense_posting_review_v1');
  f.grants.add('hr_expense:read').add('account_move:read').add('expense_sheet:read');
  await assert.rejects(f.controller.execute({ ...request, computationId: 'expense_posting_review_v1' }), { code: 'reviewed_dataset_mismatch' });
  await assert.rejects(f.issue(cases[0], { disclosurePolicy: 'finance-aggregate-v1' }), { code: 'reviewed_dataset_mismatch' });
  await assert.rejects(f.issue({ rows: [cases[0].rows[0]] }), { code: 'reviewed_dataset_mismatch' });
  const ordinaryBroker = new DatasetBroker({ store: f.journal, authorize: f.authorize });
  assert.throws(() => ordinaryBroker.reviewedComputation(computationId), { code: 'reviewed_computation_unavailable' });
  const production = new SandboxController({ journal: f.journal, broker: f.broker, provider: f.provider, authorize: f.authorize });
  await assert.rejects(production.execute({ ...request, computationId }), { code: 'sandbox_production_uncertified' });
  f.grants.delete(computationId);
  await assert.rejects(f.controller.execute({ ...request, computationId }), { code: 'authorization_denied' });
});

test('an incorrect winner and an extra price field each fail canonical output verification', async t => {
  const f = setup(t);
  const execute = f.provider.execute;
  for (const content of [{ outcome: 'winner', index: 0 }, { outcome: 'winner', index: 2, price: 42 }]) {
    f.provider.execute = async (...args) => {
      const output = await execute(...args);
      output.artifacts[0].content = JSON.stringify(content);
      return output;
    };
    const dataset = await f.issue(cases[0]);
    const result = await f.controller.execute(f.request(dataset));
    assert.equal(result.status, 'failed');
    assert.equal(result.artifacts, undefined);
    assert.equal(f.journal.getExecution(result.requestKey).artifacts, undefined);
    assert.deepEqual(f.journal.getDataset(dataset.id).rows, []);
  }
});
