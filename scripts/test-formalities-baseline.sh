#!/usr/bin/env bash
# Run only against an isolated development module. These suites insert test data.
set -euo pipefail
cd "$(dirname "$0")/.."
database="${1:?expected a local formalities-* test database}"
port="${2:-3000}"
if [[ ! "$database" =~ ^formalities-[a-z0-9-]+$ || ! "$port" =~ ^[0-9]{1,5}$ ]]; then
  echo 'Expected a formalities-* database and numeric localhost port.' >&2
  exit 2
fi
python3 -B -m unittest scripts.tests.test_formalities_baseline scripts.tests.test_formalities_migration_preview
(
  cd frontend/web
  node --import tsx --test 'app/(modules)/formalities/register.test.ts' 'app/(modules)/accounting/tax-deadline-actions.test.ts' 'app/(modules)/documents/'*.test.ts
)
failures=0
for suite in run_all_accounting_tests run_documents_wave_{a,b,c,d,e}_tests \
    run_all_workflow_foundation_tests run_all_workflow_deterministic_core_tests \
    run_all_workflow_human_effect_tests; do
  echo "Running $suite"
  if ! "${SPACETIME_CLI:-spacetime}" call "$database" "$suite" \
      --server "http://127.0.0.1:$port" --no-config -y; then
    echo "FAILED $suite" >&2
    failures=$((failures+1))
  fi
done
exit "$failures"
