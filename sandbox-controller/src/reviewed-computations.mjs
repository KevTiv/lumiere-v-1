import { createHash } from 'node:crypto';
import { expensePostingReviewDefinition } from '../programs/expense-posting-review.mjs';
import { productComparisonDefinition } from '../programs/product-discount-comparison.js';
import manifest from '../programs/manifest.json' with { type: 'json' };

const definitions = [expensePostingReviewDefinition, productComparisonDefinition];
const byId = new Map(definitions.map(define => [define().id, define]));
const schemas = new Set(definitions.flatMap(define => {
  const { id, retiredSchemaRefs = [] } = define();
  return [manifest[id].schema.ref, ...retiredSchemaRefs];
}));
export const reviewedComputationIds = Object.freeze([...byId.keys()]);
export const isReviewedSchema = ref => schemas.has(ref);

export function getReviewedComputation(id) {
  const computation = byId.get(id)?.();
  if (!computation || createHash('sha256').update(computation.program).digest('hex') !== manifest[id]?.programHash) {
    const error = new Error('reviewed_computation_unavailable');
    error.code = 'reviewed_computation_unavailable';
    throw error;
  }
  return { ...computation, ...structuredClone(manifest[id]) };
}
