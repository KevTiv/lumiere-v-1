// Inputs are the normalized current records for the two to eight products
// selected by the actor. Only the trusted source adapter knows their IDs/names.
function compareDiscountRoom(rows) {
  const valid = rows.every(row =>
    row.active && row.saleOk && row.currencyId !== '0' && row.currencyId === rows[0].currencyId
    && row.uomId !== '0' && row.uomId === row.uomPoId
    && Number.isFinite(row.listPrice) && row.listPrice > 0
    && Number.isFinite(row.standardPrice) && row.standardPrice > 0);
  let result = { outcome: 'unavailable' };
  let best = 0;
  if (valid) {
    for (const [index, row] of rows.entries()) {
      const points = row.standardPrice >= row.listPrice
        ? 0
        : Math.round((1 - row.standardPrice / row.listPrice) * 10_000);
      if (points > best) {
        best = points;
        result = { outcome: 'winner', index };
      } else if (points > 0 && points === best) {
        result = { outcome: 'tie' };
      }
    }
  }
  return result;
}

function comparisonArtifact(id, rows) {
  return { name: 'product-discount-comparison-v1.json', mimeType: 'application/json',
    content: JSON.stringify(compareDiscountRoom(rows)), sourceDatasets: [id] };
}

const program = [compareDiscountRoom.toString(), comparisonArtifact.toString(),
  'const [id] = lumiere.datasets.ids;',
  'lumiere.artifacts.emit(comparisonArtifact(id, lumiere.datasets.open(id)));'].join('\n');

export function productComparisonDefinition() {
  return {
    id: 'product_discount_comparison_v1', program,
    retiredSchemaRefs: ['synthetic-discount-comparison-v1'],
    outputRows: 1, outputCells: 2,
    validateRows(rows) {
      if (rows.length < 2 || rows.length > 8) throw Error('invalid_selection');
      for (const row of rows) {
        for (const id of [row.currencyId, row.uomId, row.uomPoId]) {
          if (!/^(?:0|[1-9][0-9]{0,19})$/.test(id) || BigInt(id) > 18_446_744_073_709_551_615n) {
            throw Error('invalid_reference');
          }
        }
      }
    },
    output(dataset) { return { evidence: [], artifacts: [comparisonArtifact(dataset.id, dataset.rows)] }; },
  };
}
