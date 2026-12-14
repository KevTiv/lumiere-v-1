// Keep this pure. The same reviewed function runs inside QuickJS and verifies
// the provider's proposed release against the broker's authorized source rows.
function expensePostingReview(rows) {
  function add(left, right) {
    const value = left + right;
    if (!Number.isSafeInteger(right) || !Number.isSafeInteger(value)) throw Error('invalid_amount');
    return value;
  }
  const states = ['draft', 'submitted', 'approved', 'posted', 'done', 'refused']
    .map(state => ({ state, count: 0, amountMinorUnits: 0 }));
  const report = { expenseCount: rows.length, totalMinorUnits: 0, states,
    missingReceiptCount: 0, holdCount: 0, postedEvidenceCount: 0, missingPostingCount: 0 };
  for (const row of rows) {
    const bucket = states.find(bucket => bucket.state === row.state);
    if (!bucket) throw Error('invalid_expense_state');
    bucket.count++;
    bucket.amountMinorUnits = add(bucket.amountMinorUnits, row.amountMinorUnits);
    report.totalMinorUnits = add(report.totalMinorUnits, row.amountMinorUnits);
    if (row.missingReceipt) report.missingReceiptCount++;
    if (row.onHold) report.holdCount++;
    if (row.postedEntry) report.postedEvidenceCount++;
    else if (row.state === 'posted' || row.state === 'done') report.missingPostingCount++;
  }
  return report;
}

function expenseArtifact(id, rows) {
  return { name: 'expense-posting-review-v1.json', mimeType: 'application/json',
    content: JSON.stringify(expensePostingReview(rows)), sourceDatasets: [id] };
}

const program = [expensePostingReview.toString(), expenseArtifact.toString(),
  'const [id] = lumiere.datasets.ids;',
  'lumiere.artifacts.emit(expenseArtifact(id, lumiere.datasets.open(id)));'].join('\n');

export function expensePostingReviewDefinition() {
  return {
    id: 'expense_posting_review_v1', program,
    // Six state buckets and one total row with 24 scalar fields altogether.
    outputRows: 7, outputCells: 24,
    validateRows(rows) { expensePostingReview(rows); },
    output(dataset) { return { evidence: [], artifacts: [expenseArtifact(dataset.id, dataset.rows)] }; },
  };
}
