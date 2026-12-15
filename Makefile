# Lumiere developer command surface.
#
# Prefer the scoped targets listed by `make help` (for example `local-publish`
# and `stack-up`). The older short targets remain as compatibility aliases for
# existing docs and CI. Override configuration at invocation time, e.g.:
#   make local-publish STDB_MODULE=my-local-db
#   make e2e-single E2E_SPEC=import-rollback.spec.ts

.DEFAULT_GOAL := help
SHELL := /bin/bash

# ── Configuration ────────────────────────────────────────────────────────────

# SpacetimeDB: published database name(s). Override: `make local-publish STDB_MODULE=my-db`
STDB_MODULE        ?= lumiere-v1-j1uo0
STDB_CLOUD_MODULE  ?= lumiere-v1-j1uo0
# Local SpacetimeDB HTTP base (default maincloud; e2e-smoke overrides to local)
STDB_HOST          ?= https://maincloud.spacetimedb.com
STDB_REMOTE_SERVER ?= maincloud
# Local E2E: always use the local SpacetimeDB server (see e2e-smoke target)
E2E_STDB_HOST      ?= http://127.0.0.1:3000
# Local Playwright stack uses its own module name (--no-config) so it is not tied to
# spacetime.local.json / cloud module ownership on 127.0.0.1:3000.
E2E_STDB_MODULE    ?= lumiere-v1-local-e2e
# Local E2E ports. e2e-smoke-test pre-builds Next.js and starts next start; Makefile starts api-server.
E2E_WEB_PORT       ?= 3100
E2E_API_PORT       ?= 8082
# Playwright suite: full (default), p0, or pretenant.
E2E_SUITE          ?= full
# Single-spec iteration (e2e-single-test / e2e-single)
E2E_SPEC           ?= mvp-lead-to-cash.spec.ts
E2E_GREP           ?=
E2E_ONLY_SPEC      ?=
# Space-separated spec paths relative to frontend/web; used by E2E_SUITE=targeted.
E2E_SPEC_FILES     ?=
# Playwright shard for e2e-smoke, e.g. 2/3 (CI splits the p0/full suites across runners).
E2E_SHARD          ?=
E2E_WORKERS        ?= 1
# CI can install a checksum-verified, exact-commit build artifact before it
# starts an isolated runtime for each Playwright shard.
E2E_PREBUILT       ?= 0
RWANDA_ALPHA_EVIDENCE ?=
# Run reducer/domain validation before browser fixture seeding. Set to 0 when
# reducer proof is run separately and the browser suite needs a pristine seed.
E2E_RUN_DOMAIN_TESTS ?= 1
# Some interactive shells in Cursor can inherit a literal "$$PATH"; use a known-good command path for E2E orchestration.
E2E_PATH           ?= /Users/kevintivert/.nvm/versions/node/v21.7.0/bin:/Users/kevintivert/.cargo/bin:/Users/kevintivert/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

DB         := $(STDB_MODULE)
E2E_DB     := $(E2E_STDB_MODULE)
DB_CLOUD   := $(STDB_CLOUD_MODULE)
E2E_STDB_DATA_DIR ?= $(HOME)/.local/share/spacetime/data
MODULE     := ./spacetimedb
LOCAL      := $(STDB_HOST)
# One reducer per domain test case — avoids WASM limits and yields clearer CI errors.
E2E_DOMAIN_TEST_REDUCERS := \
	run_accounting_post_invoice_test \
	run_accounting_payment_reconcile_test \
	run_accounting_payment_multi_invoice_residual_test \
	run_accounting_payment_cancel_test \
	run_accounting_payment_term_update_test \
	run_inventory_product_category_test \
	run_inventory_product_update_test \
	run_inventory_stock_inventory_test \
	run_inventory_adjustment_test \
	run_inventory_stock_quant_test \
	run_inventory_receipt_quant_test \
	run_inventory_delivery_quant_test \
	run_sales_order_invoice_test \
	run_sales_order_delivery_test \
	run_sales_order_update_test \
	run_sales_ghost_product_fail_closed_test \
	run_crm_opportunity_convert_test \
	run_proposals_convert_integrity_test \
	run_crm_contact_update_delete_test \
	run_crm_contact_identity_test \
	run_crm_relational_fk_test \
	run_projects_wave_f_test \
	run_accounting_payment_management_test \
	run_core_operational_messaging_test \
	run_core_sod_test \
	run_core_permissions_test \
	run_queue_foundation_tests \
	run_tenant_isolation_tests \
	run_country_pack_test \
	run_accounting_ic_consolidation_test \
	run_accounting_fx_revaluation_test \
	run_purchasing_bill_balanced_test \
	run_purchasing_lot_receive_test \
	run_helpdesk_ticket_test \
	run_hr_leave_type_test \
	run_hr_wave_a_test \
	run_all_hr_tests \
	run_manufacturing_workcenter_test \
	run_documents_folder_test \
	run_documents_wave_a_tests \
	run_documents_wave_b_tests \
	run_documents_wave_c_tests \
	run_documents_wave_d_tests \
	run_workflow_definition_test \
	run_all_workflow_foundation_tests \
	run_all_workflow_deterministic_core_tests \
	run_workflow_evaluator_simulation_tests \
	run_workflow_runtime_tests \
	run_workflow_authorization_tests \
	run_workflow_human_task_tests \
	run_workflow_action_registry_tests \
	run_workflow_delivery_tests \
	run_all_workflow_human_effect_tests \
	run_subscription_plan_test

.PHONY: \
	help help-e2e \
	setup check check-env check-env-prod build validate-subscriptions \
	start stop publish publish-clear test call-tests logs seed-test-user seed-first-org-personas \
	generate-stdb-ts-sdk generate-stdb-rust-sdk schema-snapshot \
	generate-browser-operation-ids dx-check dx-check-rust dx-check-frontend \
	e2e-smoke e2e-smoke-setup e2e-smoke-test e2e-playwright-only \
	e2e-wipe-local-stdb e2e-single e2e-single-test e2e-p2p e2e-mvp-golden \
	e2e-crm-isolation e2e-dx-test e2e-web-dev e2e-single-running e2e-single-remote e2e-docker \
	e2e-pretenant pretenant-cert-stdb pretenant-cert-native \
	validate-rwanda-alpha-evidence \
	prepare-rwanda-alpha-evidence \
	init-stack refresh-stack-tokens docker-dev docker-dev-iot \
	register-stack-identities \
	generate-stdb-http-option-metadata check-stdb-http-option-metadata \
	codegen check-codegen check-codegen-pinned check-contract-ir check-operation-history check-release-compatibility check-tenant-ownership check-storage-policy check-c2-commit-coverage check-cov00c-correctness-census check-cov00d-evidence-matrix check-cov02-seed-inventory check-cov02-first-org-fixture check-reducer-contracts-drift check-contracts-source-drift check-contracts-drift check-c9-isolation-matrix lint-trusted-route-boundaries \
	clean-contracts-live-staging generate-presentation-schemas generate-presentation-contracts lint-reducer-call-literals api-server-run \
	lint-no-magic-fk-zero lint-accounting-as-unknown-as lint-accounting-currency-refs \
	publish-cloud publish-cloud-clear call-tests-cloud logs-cloud \
	module-check module-build module-generate-ts module-generate-rust \
	local-start local-stop local-publish local-reset local-test local-logs \
	stack-init stack-up stack-up-iot stack-down \
	codegen-all codegen-check api-run \
	cloud-wasm cloud-publish cloud-reset cloud-test cloud-logs \
	identity-bootstrap-plan identity-bootstrap-apply identity-rotate-apply

help-legacy:
	@echo "Usage: make <target>"
	@echo ""
	@echo "  setup                Install wasm32 target, wasm-opt, and wasm-tools (one-time)"
	@echo "  check                Run cargo check (fast type-check, no linking)"
	@echo "  check-env            Print STDB_MODULE / STDB_CLOUD_MODULE / STDB_HOST (Makefile defaults)"
	@echo "  check-env-prod       Validate production env vars (exit 1 if required vars missing)"
	@echo "  build                Compile to WASM (release)"
	@echo ""
	@echo "  --- Local (default) ---"
	@echo "  start                Start local SpacetimeDB (default :3000 — stop Next.js first or use PORT=3001 for web)"
	@echo "  stop                 Stop local SpacetimeDB server"
	@echo "  publish              Publish to local server"
	@echo "  publish-clear        Clear local DB and republish"
	@echo "  test                 Clear DB, republish, and run all tests (clean slate)"
	@echo "  call-tests           Call run_all_core_tests on local"
	@echo "  logs                 Tail logs from local"
	@echo "  seed-test-user       Provision test@email.com + admin org (run e2e-seed-fixture first if DB was cleared)"
	@echo "  e2e-smoke            Full stack: setup + Playwright (E2E_SUITE=full|p0|pretenant, default full)"
	@echo "  e2e-smoke-setup      STDB + publish + seed + api-server only (writes .tmp/e2e/env.sh; module=$(E2E_STDB_MODULE))"
	@echo "  e2e-wipe-local-stdb  Stop local SpacetimeDB and delete ~/.local/share/spacetime/data (destructive)"
	@echo "  e2e-smoke-test       Pre-build Next.js, start web, Playwright (requires setup; E2E_SUITE=full|p0|pretenant)"
	@echo "  e2e-playwright-only  Playwright only when STDB, api-server, and Next.js are already running"
	@echo "  e2e-single           setup + one Playwright spec (E2E_SPEC, E2E_GREP, E2E_WORKERS=1)"
	@echo "  e2e-single-test      one spec; matching local Next builds are reused (--workers=1)"
	@echo "  e2e-web-dev          prepare API/STDB and keep Next dev running in this terminal"
	@echo "  e2e-single-running   one spec against an existing stack; no build/publish/seed"
	@echo "  e2e-single-remote    one spec against PLAYWRIGHT_BASE_URL; preserves caller credentials and service variables"
	@echo "  e2e-p2p              Wave 3 gate: procure-to-pay golden path (mvp-procure-to-pay.spec.ts)"
	@echo "  e2e-mvp-golden       Both MVP golden paths (lead-to-cash + procure-to-pay, fresh DB)"
	@echo "  generate-stdb-rust-sdk  Regenerate api-server Rust STDB client bindings (+ keyword fix)"
	@echo "  init-stack              Create .env.docker, publish the local module, and configure service tokens"
	@echo "  docker-dev              Start the OrbStack local development stack (.env.docker required)"
	@echo "  docker-dev-iot          Start the OrbStack stack with the optional IoT gateway"
	@echo "  contracts-staging-from-pinned  Populate .contracts-staging/ from the pinned lumiere-contracts tag (no spacetime CLI needed; use before codegen/check-codegen/cargo build if you haven't run generate-stdb-rust-sdk)"
	@echo "  schema-snapshot        Fetch the published module schema into .contracts-staging/module-schema.json over CI-safe HTTP"
	@echo "  codegen                 Extract canonical contract IR plus local runtime/audit artifacts"
	@echo "  check-codegen           Fail if generated artifacts drift from sources (CI). Requires .contracts-staging/ (see contracts-staging-from-pinned)"
	@echo "  check-contract-ir       Validate the versioned IR envelope and both SHA-256 hashes"
	@echo "  check-agent-capabilities Validate the live-generated agent capability artifact and checksum"
	@echo "  check-agent-capabilities-pinned Validate capabilities against pinned IR (CI-safe; no live schema)"
	@echo "  check-operation-history Fail on reused operation IDs or unapproved contract-shape changes"
	@echo "  check-release-compatibility Validate pinned IR, contracts, PG migration, services, and deployment generation"
	@echo "  check-tenant-ownership  Validate C0 direct organization ownership (required by check-codegen)"
	@echo "  check-storage-policy    Validate C1 all-table storage census (required by check-codegen)"
	@echo "  check-c2-commit-coverage Validate registered C2 reducer commit coverage (required by check-codegen)"
	@echo "  check-reducer-contracts-drift  CI-safe live-schema drift check for reducer-manifest.json"
	@echo "  check-contracts-drift   Full bindings/manifests drift check (requires spacetime CLI)"
	@echo "  contracts-module-ci     Build the reusable fast-profile contracts WASM"
	@echo "  publish-contracts VERSION=x.y.z  Generate, verify, and publish canonical IR plus generated packages"
	@echo "  publish-contracts-prepared VERSION=x.y.z  Publish an already generated and verified staging tree"
	@echo ""
	@echo "  --- Cloud ---"
	@echo "  publish-cloud        Publish to maincloud"
	@echo "  publish-cloud-clear  Clear cloud DB and republish (destructive!)"
	@echo "  call-tests-cloud     Call run_all_core_tests on cloud"
	@echo "  logs-cloud           Tail logs from cloud"

define print-command
	@printf "  %-24s %s\n" "$(1)" "$(2)"
endef

help:
	@printf "Usage: make <target> [VARIABLE=value]\n\n"
	@printf "Setup and diagnostics\n"
	$(call print-command,setup,Install the stable WASM target, wasm-opt, and wasm-tools.)
	$(call print-command,check-env,Print the resolved SpacetimeDB module and host variables.)
	$(call print-command,api-run,Run only the Rust API using api-server/.env.local.)
	@printf "\n"
	@printf "Module and local SpacetimeDB\n"
	$(call print-command,module-check,Fast Rust type-check for the SpacetimeDB module.)
	$(call print-command,module-build,Build the release WASM module.)
	$(call print-command,local-start,Start the local SpacetimeDB server on port 3000.)
	$(call print-command,local-stop,Stop the local SpacetimeDB server.)
	$(call print-command,local-publish,Publish the module to the local server; preserves data.)
	$(call print-command,local-reset,DESTRUCTIVE: clear the local database and republish.)
	$(call print-command,local-test,Clear then republish and run core reducer tests.)
	$(call print-command,local-logs,Tail logs for the local module.)
	$(call print-command,seed-test-user,Seed the browser test user after fixture seeding.)
	$(call print-command,seed-first-org-personas,Seed all seven named first-org personas and verify fixture health.)
	@printf "\nCode generation\n"
	$(call print-command,module-generate-ts,Regenerate TypeScript client bindings from the module.)
	$(call print-command,module-generate-rust,Regenerate Rust API-server bindings and apply keyword fixes.)
	$(call print-command,codegen-all,Regenerate query registry and SQL metadata.)
	$(call print-command,codegen-check,Fail when generated artifacts have drifted.)
	$(call print-command,generate-browser-operation-ids,Refresh browser operation IDs from the installed pinned contracts.)
	$(call print-command,dx-check,Check Rust generation and frontend contracts without a live database.)
	$(call print-command,dx-check-rust,Test Rust codegen and SDK generation wrappers.)
	$(call print-command,dx-check-frontend,Check browser operation IDs and run frontend transport tests.)
	@printf "\nDocker / OrbStack\n"
	$(call print-command,stack-init,Create .env.docker then publish local SpacetimeDB and configure tokens.)
	$(call print-command,stack-up,Start the development stack.)
	$(call print-command,stack-up-iot,Start the development stack with the optional IoT gateway.)
	$(call print-command,stack-down,Stop the development stack; preserves volumes.)
	@printf "\nEnd-to-end testing\n"
	$(call print-command,help-e2e,Show E2E commands and their important inputs.)
	@printf "\nCloud / production\n"
	$(call print-command,check-env-prod,Validate required production environment variables.)
	$(call print-command,cloud-publish,Publish to SpacetimeDB Maincloud.)
	$(call print-command,cloud-reset,DESTRUCTIVE: clear the Maincloud database and republish.)
	$(call print-command,cloud-test,Run core reducer tests against Maincloud.)
	$(call print-command,cloud-logs,Tail Maincloud module logs.)
	$(call print-command,identity-bootstrap-plan,Validate and print the redacted production identity plan.)
	$(call print-command,identity-bootstrap-apply,Mint and publish initial production service identities.)
	$(call print-command,identity-rotate-apply,Rotate drained production service identities.)
	@printf "\nCompatibility aliases: check, build, start, stop, publish, publish-clear, test, logs,\n"
	@printf "generate-stdb-ts-sdk, generate-stdb-rust-sdk, init-stack, docker-dev, and publish-cloud.\n"

identity-bootstrap-plan:
	node scripts/bootstrap-production-identities.mjs --mode bootstrap

identity-bootstrap-apply:
	node scripts/bootstrap-production-identities.mjs --apply --mode bootstrap

identity-rotate-apply:
	node scripts/bootstrap-production-identities.mjs --apply --mode rotate

help-e2e:
	@printf "E2E commands (all use local SpacetimeDB and write logs under .tmp/e2e):\n"
	$(call print-command,e2e-smoke,Full setup and Playwright run; E2E_SUITE=full|p0|pretenant.)
	$(call print-command,e2e-smoke-setup,Database publish plus reducer checks fixture seed and API only.)
	$(call print-command,e2e-smoke-test,Build web and run Playwright; requires e2e-smoke-setup.)
	$(call print-command,e2e-playwright-only,Run Playwright against already-running services.)
	$(call print-command,e2e-web-dev,Prepare API/STDB then keep Next dev running in this terminal.)
	$(call print-command,e2e-single-running,One spec against a running stack without building or seeding.)
	$(call print-command,e2e-single-remote,One spec against PLAYWRIGHT_BASE_URL without local health checks or environment overrides.)
	$(call print-command,e2e-single,Setup plus one spec; E2E_SPEC=<file> and E2E_GREP=<pattern>.)
	$(call print-command,e2e-single-test,One spec against an existing E2E setup.)
	$(call print-command,e2e-p2p,Procure-to-pay golden-path spec.)
	$(call print-command,e2e-mvp-golden,Lead-to-cash and procure-to-pay gates.)
	$(call print-command,e2e-crm-isolation,Fresh live CRM organization/company read-isolation gate.)
	$(call print-command,e2e-dx-test,Validate local E2E fingerprint and API binary helpers.)
	$(call print-command,e2e-wipe-local-stdb,DESTRUCTIVE: delete all local SpacetimeDB data.)
	$(call print-command,validate-rwanda-alpha-evidence,Validate a Rwanda rehearsal bundle; set RWANDA_ALPHA_EVIDENCE=<manifest.json>.)
	@printf "\nUseful inputs: E2E_CLEAR_DB=1, E2E_SUITE=p0, E2E_SPEC=<file>, E2E_GREP=<pattern>.\n"

# ── Module build and environment checks ──────────────────────────────────────

setup:
	rustup target add wasm32-unknown-unknown --toolchain stable
	brew install binaryen || true
	brew install wasm-tools || true

check-env:
	@echo "STDB_MODULE=$(STDB_MODULE)"
	@echo "STDB_CLOUD_MODULE=$(STDB_CLOUD_MODULE)"
	@echo "STDB_HOST=$(STDB_HOST)"
	@echo "STDB_REMOTE_SERVER=$(STDB_REMOTE_SERVER)"
	@echo "DB (local publish target)=$(DB)"
	@echo "DB_CLOUD=$(DB_CLOUD)"

check-env-prod:
	@bash scripts/check-prod-env.sh

check:
	cd $(MODULE) && cargo check --tests

validate-subscriptions:
	node scripts/validate-subscription-org-filters.mjs

build:
	cd $(MODULE) && cargo build --target wasm32-unknown-unknown --release

# ── Local ─────────────────────────────────────────────────────────────────────

start:
	spacetime start

stop:
	spacetime stop

publish:
	cd $(MODULE) && LUMIERE_ENABLE_DEV_REDUCERS=1 cargo build --locked --target wasm32-unknown-unknown --release
	spacetime publish $(DB) --bin-path $(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm --server local -y


generate-stdb-ts-sdk:
	bash scripts/generate-spacetimedb-ts-sdk.sh ".contracts-staging/ts/generated" "$(MODULE)"

publish-clear:
	cd $(MODULE) && LUMIERE_ENABLE_DEV_REDUCERS=1 cargo build --locked --target wasm32-unknown-unknown --release
	spacetime publish $(DB) --bin-path $(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm --server local --clear-database -y

# A test target must terminate. Use `local-logs` separately when diagnosis is
# needed; `logs` intentionally tails forever.
test: publish-clear call-tests

call-tests:
	spacetime call $(DB) run_all_core_tests --server local

logs:
	spacetime logs $(DB) --server local

seed-test-user:
	cd frontend/web && pnpm run seed-test-user

seed-first-org-personas:
	cd frontend/web && pnpm run seed-first-org-personas

# ── End-to-end integration workflows ─────────────────────────────────────────
#
# These recipes intentionally keep their orchestration in one Bash process so
# setup state, temporary credentials, and cleanup traps remain scoped to the
# command that created them. See `make help-e2e` for entry points and inputs.

# Destructive: removes ALL local SpacetimeDB databases (fixes 403 "not authorized to reset database").
e2e-wipe-local-stdb:
	@echo "[e2e] Stopping local SpacetimeDB and removing $(E2E_STDB_DATA_DIR)..."
	spacetime stop >/dev/null 2>&1 || true
	rm -rf "$(E2E_STDB_DATA_DIR)"
	@echo "[e2e] Local SpacetimeDB data wiped. Run make e2e-smoke (or e2e-smoke-setup) to start fresh."

e2e-smoke-setup:
	@env PATH="$(E2E_PATH):$$PATH" /bin/bash -c 'set -euo pipefail; \
		ROOT="$$(pwd)"; \
		LOG_DIR="$$ROOT/.tmp/e2e"; \
		mkdir -p "$$LOG_DIR"; \
		E2E_STDB_HOST="$${E2E_STDB_HOST:-http://127.0.0.1:3000}"; \
		if [ -z "$${STDB_CREDENTIAL_ENCRYPTION_KEY:-}" ] && [ -f "$$LOG_DIR/env.sh" ]; then \
			STDB_CREDENTIAL_ENCRYPTION_KEY="$$(. "$$LOG_DIR/env.sh"; printf "%s" "$${STDB_CREDENTIAL_ENCRYPTION_KEY:-}")"; \
			export STDB_CREDENTIAL_ENCRYPTION_KEY; \
		fi; \
		if [ -z "$${STDB_CREDENTIAL_ENCRYPTION_KEY:-}" ]; then \
			STDB_CREDENTIAL_ENCRYPTION_KEY="$$(openssl rand -hex 32)"; \
			export STDB_CREDENTIAL_ENCRYPTION_KEY; \
			echo "[e2e] Generated ephemeral STDB_CREDENTIAL_ENCRYPTION_KEY for this run."; \
		fi; \
		SPACETIME_STARTED=0; \
		API_PID=""; \
		if [ "$${E2E_DOCKER:-0}" = "1" ]; then \
			echo "[e2e] Ensuring Docker SpacetimeDB is running..."; \
			docker compose --env-file .env.docker -f docker-compose.dev.yml up -d --wait spacetimedb; \
		fi; \
		if ! curl -fsS "$$E2E_STDB_HOST/v1/identity" -X POST >/dev/null 2>&1; then \
			if [ "$${E2E_DOCKER:-0}" = "1" ]; then \
				echo "[e2e] Docker SpacetimeDB did not become reachable at $$E2E_STDB_HOST."; \
				exit 1; \
			fi; \
			echo "[e2e] Starting local SpacetimeDB..."; \
			nohup spacetime start --listen-addr 127.0.0.1:3000 >"$$LOG_DIR/spacetime.log" 2>&1 & \
			disown $$! 2>/dev/null || true; \
			SPACETIME_STARTED=1; \
			for i in {1..60}; do \
				if curl -fsS "$$E2E_STDB_HOST/v1/identity" -X POST >/dev/null 2>&1; then break; fi; \
				sleep 1; \
				if [ "$$i" = "60" ]; then \
					echo "[e2e] SpacetimeDB did not become ready. See $$LOG_DIR/spacetime.log"; \
					exit 1; \
				fi; \
			done; \
		else \
			echo "[e2e] Local SpacetimeDB is already reachable at $$E2E_STDB_HOST."; \
		fi; \
		echo "[e2e] Logging in to local SpacetimeDB (database owner for private-table SQL)..."; \
		E2E_STDB_HOST="$$E2E_STDB_HOST" node "$$ROOT/scripts/e2e-local-stdb-token.mjs" --login-only; \
		STDB_HASH_FILE="$$LOG_DIR/stdb.hash"; \
		CUR_STDB_HASH="$$(E2E_BUILD_MODULE="$(E2E_DB)" E2E_BUILD_HOST="$$E2E_STDB_HOST" "$$ROOT/scripts/e2e-dx.sh" stdb-fingerprint)"; \
		STDB_FAST_PATH=0; \
		if [ "$${E2E_CLEAR_DB:-0}" != "1" ] && [ "$${E2E_FORCE_REBUILD:-0}" != "1" ] && [ "$${E2E_RUN_DOMAIN_AGGREGATES:-0}" != "1" ] && [ -f "$$STDB_HASH_FILE" ] && [ "$$(cat "$$STDB_HASH_FILE")" = "$$CUR_STDB_HASH" ] && spacetime describe "$(E2E_DB)" --json --server local --no-config >/dev/null 2>&1; then \
			STDB_FAST_PATH=1; \
		fi; \
		if [ "$$STDB_FAST_PATH" = "1" ]; then \
			echo "[e2e] spacetimedb/ unchanged since last publish — skipping publish + reducer tests + fixture reseed (set E2E_FORCE_REBUILD=1 or E2E_CLEAR_DB=1 to force)."; \
		else \
			rm -f "$$STDB_HASH_FILE"; \
			echo "[e2e] Publishing local database $(E2E_DB) (--no-config)..."; \
			LUMIERE_ENABLE_DEV_REDUCERS=1 spacetime build --module-path "$(MODULE)"; \
			wasm-tools validate "$(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm"; \
			if [ "$${E2E_CLEAR_DB:-0}" = "1" ]; then \
				echo "[e2e] E2E_CLEAR_DB=1: clearing module data (--clear-database)"; \
				LUMIERE_ENABLE_DEV_REDUCERS=1 spacetime publish "$(E2E_DB)" --bin-path "$(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm" --server local --clear-database -y --no-config; \
			else \
				echo "[e2e] Preserving existing DB (set E2E_CLEAR_DB=1 to wipe + full re-seed)."; \
				LUMIERE_ENABLE_DEV_REDUCERS=1 spacetime publish "$(E2E_DB)" --bin-path "$(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm" --server local -y --no-config; \
			fi; \
			if [ "$${E2E_RUN_DOMAIN_TESTS:-1}" = "1" ]; then \
				if spacetime call "$(E2E_DB)" run_all_core_tests --server local --no-config; then \
					echo "[e2e] Core reducer tests passed."; \
				else \
					echo "[e2e] run_all_core_tests is unavailable or failed; continuing with browser smoke tests."; \
				fi; \
				echo "[e2e] Running domain test reducers (one case per call)..."; \
				for _domain_reducer in $(E2E_DOMAIN_TEST_REDUCERS); do \
					echo "[e2e] Calling $$_domain_reducer..."; \
					if ! spacetime call "$(E2E_DB)" "$$_domain_reducer" --server local --no-config; then \
						echo "[e2e] $$_domain_reducer failed — tail of SpacetimeDB logs:"; \
						spacetime logs "$(E2E_DB)" --server local --no-config 2>/dev/null | tail -40 || true; \
						exit 1; \
					fi; \
				done; \
				echo "[e2e] Domain reducer tests passed."; \
				if [ "$${E2E_RUN_INVENTORY_AGGREGATE:-0}" = "1" ]; then \
					spacetime call "$(E2E_DB)" run_all_inventory_tests --server local --no-config || exit 1; \
				fi; \
				if [ "$${E2E_RUN_DOMAIN_AGGREGATES:-0}" = "1" ]; then \
					for _aggregate_reducer in run_all_inventory_tests run_all_analytics_tests; do \
						echo "[e2e] Calling $$_aggregate_reducer aggregate..."; \
						if ! spacetime call "$(E2E_DB)" "$$_aggregate_reducer" --server local --no-config; then \
							echo "[e2e] $$_aggregate_reducer failed — tail of SpacetimeDB logs:"; \
							spacetime logs "$(E2E_DB)" --server local --no-config 2>/dev/null | tail -80 || true; \
							exit 1; \
						fi; \
					done; \
					echo "[e2e] Inventory and Analytics aggregate tests passed."; \
				fi; \
			else \
				echo "[e2e] Skipping reducer/domain tests; browser fixture will seed a pristine database."; \
			fi; \
		fi; \
		echo "[e2e] Obtaining local SpacetimeDB owner token (with private-table SQL preflight)..."; \
		STDB_SERVER_TOKEN="$$(E2E_STDB_HOST="$$E2E_STDB_HOST" STDB_MODULE="$(E2E_DB)" node "$$ROOT/scripts/e2e-local-stdb-token.mjs")"; \
		if [ -z "$$STDB_SERVER_TOKEN" ]; then \
			echo "[e2e] Failed to obtain local SpacetimeDB owner token (see messages above)"; \
			exit 1; \
		fi; \
		E2E_STDB_TOKEN="$$STDB_SERVER_TOKEN"; \
		if [ "$$STDB_FAST_PATH" = "1" ]; then \
			echo "[e2e] Skipping fixture reseed (spacetimedb/ unchanged; reusing existing DB data)."; \
		else \
			echo "[e2e] Seeding smoke fixture (seed_dev_data)..."; \
			cd "$$ROOT/frontend/web"; \
			STDB_TOKEN_PREFLIGHT_VERIFIED=1 STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" STDB_MODULE="$(E2E_DB)" NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" STDB_HOST="$$E2E_STDB_HOST" NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" pnpm run e2e-seed-fixture; \
			cd "$$ROOT"; \
			echo "$$CUR_STDB_HASH" >"$$STDB_HASH_FILE"; \
		fi; \
		if [ "$${E2E_DOCKER:-0}" = "1" ]; then \
			echo "[e2e] E2E_DOCKER=1: using the Docker api-server and web (no native api-server)."; \
			E2E_STDB_TOKEN="$$E2E_STDB_TOKEN" E2E_STDB_MODULE="$(E2E_DB)" "$$ROOT/scripts/e2e-docker-stack.sh"; \
		else \
		API_HASH_FILE="$$LOG_DIR/api.hash"; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		CUR_API_HASH="$$(STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" E2E_BUILD_MODULE="$(E2E_DB)" E2E_BUILD_HOST="$$E2E_STDB_HOST" E2E_BUILD_API_PORT="$(E2E_API_PORT)" E2E_BUILD_WEB_PORT="$(E2E_WEB_PORT)" "$$ROOT/scripts/e2e-dx.sh" api-fingerprint)"; \
		API_HEALTHY=0; \
		curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1 && API_HEALTHY=1; \
		if [ "$${E2E_FORCE_REBUILD:-0}" != "1" ] && [ "$$API_HEALTHY" = "1" ] && [ -f "$$API_HASH_FILE" ] && [ "$$(cat "$$API_HASH_FILE")" = "$$CUR_API_HASH" ]; then \
			echo "[e2e] api-server unchanged and already running on :$(E2E_API_PORT) — reusing it (set E2E_FORCE_REBUILD=1 to force a rebuild)."; \
			API_PID="$$(cat "$$LOG_DIR/api-server.pid" 2>/dev/null || true)"; \
		else \
			if [ "$$API_HEALTHY" = "1" ]; then \
				echo "[e2e] Stopping existing api-server on :$(E2E_API_PORT) for e2e env..."; \
				lsof -ti:"$(E2E_API_PORT)" | xargs kill >/dev/null 2>&1 || true; \
				sleep 1; \
			fi; \
			echo "[e2e] Building api-server (first run may take a few minutes)..."; \
			scripts/e2e-dx.sh api-build; \
			set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
			echo "[e2e] Starting api-server on :$(E2E_API_PORT)..."; \
			LUMIERE_E2E=1 \
			PORT="$(E2E_API_PORT)" \
			STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
			STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
			STDB_MODULE="$(E2E_DB)" \
			NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
			STDB_HOST="$$E2E_STDB_HOST" \
			NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
			CORS_ORIGINS="http://127.0.0.1:$(E2E_WEB_PORT),http://localhost:$(E2E_WEB_PORT)" \
			nohup scripts/e2e-dx.sh api-run >>"$$LOG_DIR/api-server.log" 2>&1 & \
			API_PID="$$!"; \
			disown "$$API_PID" 2>/dev/null || true; \
			for i in {1..180}; do \
				if curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1; then break; fi; \
				sleep 1; \
				if [ "$$i" = "180" ]; then \
					echo "[e2e] api-server did not become ready. See $$LOG_DIR/api-server.log"; \
					exit 1; \
				fi; \
			done; \
			echo "$$CUR_API_HASH" >"$$API_HASH_FILE"; \
		fi; \
		echo "[e2e] Applying checksum-verified PostgreSQL migrations..."; \
		"$$ROOT/scripts/e2e-dx.sh" storage-migrate; \
		fi; \
		echo "[e2e] Seeding browser test user through the running API server..."; \
		cd "$$ROOT/frontend/web"; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" STDB_TOKEN_PREFLIGHT_VERIFIED=1 STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" STDB_MODULE="$(E2E_DB)" NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" STDB_HOST="$$E2E_STDB_HOST" NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" pnpm run seed-first-org-personas; \
		cd "$$ROOT"; \
		{ \
			printf "export E2E_STDB_TOKEN=%q\n" "$$E2E_STDB_TOKEN"; \
			printf "export STDB_CREDENTIAL_ENCRYPTION_KEY=%q\n" "$$STDB_CREDENTIAL_ENCRYPTION_KEY"; \
			printf "export E2E_STDB_HOST=%q\n" "$$E2E_STDB_HOST"; \
		} >"$$LOG_DIR/env.sh"; \
		echo "$$API_PID" >"$$LOG_DIR/api-server.pid"; \
		echo "$$SPACETIME_STARTED" >"$$LOG_DIR/spacetime-started"; \
		echo "[e2e] Setup complete (env: $$LOG_DIR/env.sh). Run make e2e-smoke-test or make e2e-playwright-only."; \
	'

e2e-smoke-test:
	@env PATH="$(E2E_PATH):$$PATH" E2E_SUITE="$(E2E_SUITE)" E2E_WORKERS="$(E2E_WORKERS)" /bin/bash -c 'set -euo pipefail; \
		ROOT="$$(pwd)"; \
		LOG_DIR="$$ROOT/.tmp/e2e"; \
		mkdir -p "$$LOG_DIR"; \
		if [ ! -f "$$LOG_DIR/env.sh" ]; then \
			echo "[e2e] Missing $$LOG_DIR/env.sh — run make e2e-smoke-setup first."; \
			exit 1; \
		fi; \
		set -a; . "$$LOG_DIR/env.sh"; set +a; \
		WEB_PID=""; \
		cleanup_web() { \
			if [ -n "$$WEB_PID" ] && kill -0 "$$WEB_PID" >/dev/null 2>&1; then \
				kill "$$WEB_PID" >/dev/null 2>&1 || true; \
				wait "$$WEB_PID" >/dev/null 2>&1 || true; \
			fi; \
		}; \
		trap cleanup_web EXIT INT TERM; \
		if ! curl -fsS "$$E2E_STDB_HOST/v1/identity" -X POST >/dev/null 2>&1; then \
			echo "[e2e] SpacetimeDB is down — run make e2e-smoke-setup first."; \
			exit 1; \
		fi; \
		echo "[e2e] Building api-server..."; \
		cd "$$ROOT"; \
		scripts/e2e-dx.sh api-build; \
		if curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1; then \
			echo "[e2e] Restarting api-server on :$(E2E_API_PORT)..."; \
			lsof -ti:"$(E2E_API_PORT)" | xargs kill >/dev/null 2>&1 || true; \
			sleep 1; \
		fi; \
		echo "[e2e] Starting api-server on :$(E2E_API_PORT)..."; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		LUMIERE_E2E=1 \
		PORT="$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		CORS_ORIGINS="http://127.0.0.1:$(E2E_WEB_PORT),http://localhost:$(E2E_WEB_PORT)" \
		nohup scripts/e2e-dx.sh api-run >>"$$LOG_DIR/api-server.log" 2>&1 & \
		for i in {1..60}; do \
			if curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1; then break; fi; \
			sleep 1; \
			if [ "$$i" = "60" ]; then \
				echo "[e2e] api-server did not become ready. See $$LOG_DIR/api-server.log"; \
				exit 1; \
			fi; \
		done; \
		cd "$$ROOT/frontend/web"; \
		if curl -fsS "http://127.0.0.1:$(E2E_WEB_PORT)" >/dev/null 2>&1; then \
			echo "[e2e] Stopping existing Next.js on :$(E2E_WEB_PORT)..."; \
			lsof -ti:"$(E2E_WEB_PORT)" | xargs kill >/dev/null 2>&1 || true; \
			sleep 1; \
		fi; \
		cd "$$ROOT/frontend/web"; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		echo "[e2e] Building Next.js (once, before Playwright)..."; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_DEV_ADMIN="false" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		"$$ROOT/scripts/e2e-dx.sh" frontend-build; \
		echo "[e2e] Starting Next.js on :$(E2E_WEB_PORT)..."; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_DEV_ADMIN="false" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		pnpm exec next start --hostname 127.0.0.1 --port $(E2E_WEB_PORT) >"$$LOG_DIR/next.log" 2>&1 & \
		WEB_PID="$$!"; \
		for i in {1..120}; do \
			if curl -fsS "http://127.0.0.1:$(E2E_WEB_PORT)" >/dev/null 2>&1; then break; fi; \
			sleep 1; \
			if [ "$$i" = "120" ]; then \
				echo "[e2e] Next.js did not become ready. See $$LOG_DIR/next.log"; \
				exit 1; \
			fi; \
		done; \
		echo "[e2e] Running Playwright ($${E2E_SUITE:-full} suite, workers=$$E2E_WORKERS)..."; \
		pnpm exec playwright install chromium; \
		PW_ARGS=(--workers "$$E2E_WORKERS"); \
		if [ "$${E2E_SUITE:-full}" = "p0" ]; then \
			PW_ARGS+=(--grep @p0); \
			if [ "$${E2E_REQUIRE_AI:-0}" = "1" ]; then PW_ARGS+=(--grep-invert @dev-fixture); else PW_ARGS+=(--grep-invert "@dev-fixture|@ai-live"); fi; \
		elif [ "$${E2E_SUITE:-full}" = "pretenant" ]; then \
			PW_ARGS+=(--grep @pretenant); \
		elif [ "$${E2E_REQUIRE_AI:-0}" != "1" ]; then \
			PW_ARGS+=(--grep-invert @ai-live); \
		fi; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		PLAYWRIGHT_BASE_URL="http://127.0.0.1:$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_DEV_ADMIN="false" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		E2E_WORKERS="$$E2E_WORKERS" \
		pnpm exec playwright test "$${PW_ARGS[@]}"; \
		echo "[e2e] Smoke tests passed."; \
	'

e2e-single: e2e-smoke-setup e2e-single-test

# Focused, dependency-free validation of local DX helpers.
e2e-dx-test:
	bash scripts/test-e2e-dx.sh

# Focused generation checks; require Rust/Python and installed frontend packages.
# Keep the lanes sequential so the aggregate is safe on constrained machines.
dx-check:
	$(MAKE) dx-check-rust
	$(MAKE) dx-check-frontend

dx-check-rust:
	cargo test --locked -p lumiere-codegen
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p '*sdk_generation.py'
	bash scripts/test-generate-spacetimedb-rust-sdk.sh

dx-check-frontend:
	cd frontend && pnpm contracts:check-browser-operations
	cd frontend && pnpm --dir packages/stdb test

generate-browser-operation-ids:
	cd frontend && pnpm contracts:generate-browser-operations

# Phase 2 CRM authorization gate: ephemeral tenants, persisted rows, HTTP reads, and WS subscriptions.
e2e-crm-isolation:
	@$(MAKE) e2e-single E2E_CLEAR_DB=1 E2E_SPEC=crm-read-isolation.spec.ts E2E_GREP= E2E_WORKERS=1

# Wave 3 — procure-to-pay UI golden path (see docs/MVP_WORKFLOW_CONTRACT.md secondary path).
e2e-p2p:
	@$(MAKE) e2e-single E2E_SPEC=mvp-procure-to-pay.spec.ts E2E_GREP=

# Full MVP golden-path gate (lead-to-cash then procure-to-pay; reuses one e2e-smoke-setup).
e2e-mvp-golden: e2e-smoke-setup
	@$(MAKE) e2e-single-test E2E_SPEC=mvp-lead-to-cash.spec.ts E2E_GREP="creates CRM"
	@$(MAKE) e2e-single-test E2E_SPEC=mvp-procure-to-pay.spec.ts E2E_GREP=

e2e-single-test:
	@env PATH="$(E2E_PATH):$$PATH" E2E_SPEC="$(E2E_SPEC)" E2E_GREP="$(E2E_GREP)" E2E_WORKERS="$(E2E_WORKERS)" /bin/bash -c 'set -euo pipefail; \
		ROOT="$$(pwd)"; \
		LOG_DIR="$$ROOT/.tmp/e2e"; \
		mkdir -p "$$LOG_DIR"; \
		if [ ! -f "$$LOG_DIR/env.sh" ]; then \
			echo "[e2e] Missing $$LOG_DIR/env.sh — run make e2e-smoke-setup or make e2e-single first."; \
			exit 1; \
		fi; \
		set -a; . "$$LOG_DIR/env.sh"; set +a; \
		WEB_PID=""; \
		cleanup_web() { \
			if [ -n "$$WEB_PID" ] && kill -0 "$$WEB_PID" >/dev/null 2>&1; then \
				kill "$$WEB_PID" >/dev/null 2>&1 || true; \
				wait "$$WEB_PID" >/dev/null 2>&1 || true; \
			fi; \
		}; \
		trap cleanup_web EXIT INT TERM; \
		if ! curl -fsS "$$E2E_STDB_HOST/v1/identity" -X POST >/dev/null 2>&1; then \
			echo "[e2e] SpacetimeDB is down — run make e2e-smoke-setup or make e2e-single first."; \
			exit 1; \
		fi; \
		cd "$$ROOT"; \
		API_HASH_FILE="$$LOG_DIR/api.hash"; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		CUR_API_HASH="$$(STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" E2E_BUILD_MODULE="$(E2E_DB)" E2E_BUILD_HOST="$$E2E_STDB_HOST" E2E_BUILD_API_PORT="$(E2E_API_PORT)" E2E_BUILD_WEB_PORT="$(E2E_WEB_PORT)" "$$ROOT/scripts/e2e-dx.sh" api-fingerprint)"; \
		API_HEALTHY=0; \
		curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1 && API_HEALTHY=1; \
		if [ "$${E2E_FORCE_REBUILD:-0}" != "1" ] && [ "$$API_HEALTHY" = "1" ] && [ -f "$$API_HASH_FILE" ] && [ "$$(cat "$$API_HASH_FILE")" = "$$CUR_API_HASH" ]; then \
			echo "[e2e] api-server unchanged and already running on :$(E2E_API_PORT) — reusing it (set E2E_FORCE_REBUILD=1 to force a rebuild)."; \
		else \
			echo "[e2e] Building api-server..."; \
			scripts/e2e-dx.sh api-build; \
			if [ "$$API_HEALTHY" = "1" ]; then \
				echo "[e2e] Restarting api-server on :$(E2E_API_PORT)..."; \
				lsof -ti:"$(E2E_API_PORT)" | xargs kill >/dev/null 2>&1 || true; \
				sleep 1; \
			fi; \
			echo "[e2e] Starting api-server on :$(E2E_API_PORT)..."; \
			set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
			LUMIERE_E2E=1 \
			PORT="$(E2E_API_PORT)" \
			STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
			STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
			STDB_MODULE="$(E2E_DB)" \
			NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
			STDB_HOST="$$E2E_STDB_HOST" \
			NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
			CORS_ORIGINS="http://127.0.0.1:$(E2E_WEB_PORT),http://localhost:$(E2E_WEB_PORT)" \
			scripts/e2e-dx.sh api-run >"$$LOG_DIR/api-server.log" 2>&1 & \
			for i in {1..60}; do \
				if curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1; then break; fi; \
				sleep 1; \
				if [ "$$i" = "60" ]; then \
					echo "[e2e] api-server did not become ready. See $$LOG_DIR/api-server.log"; \
					exit 1; \
				fi; \
			done; \
			echo "$$CUR_API_HASH" >"$$API_HASH_FILE"; \
		fi; \
		cd "$$ROOT/frontend/web"; \
		if curl -fsS "http://127.0.0.1:$(E2E_WEB_PORT)" >/dev/null 2>&1; then \
			echo "[e2e] Stopping existing Next.js on :$(E2E_WEB_PORT)..."; \
			lsof -ti:"$(E2E_WEB_PORT)" | xargs kill >/dev/null 2>&1 || true; \
			sleep 1; \
		fi; \
		cd "$$ROOT/frontend/web"; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		echo "[e2e] Building Next.js for single-spec run..."; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		NEXT_PUBLIC_DEV_ADMIN="false" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		"$$ROOT/scripts/e2e-dx.sh" frontend-build; \
		echo "[e2e] Starting Next.js on :$(E2E_WEB_PORT)..."; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		pnpm exec next start --hostname 127.0.0.1 --port $(E2E_WEB_PORT) >"$$LOG_DIR/next.log" 2>&1 & \
		WEB_PID="$$!"; \
		for i in {1..120}; do \
			if curl -fsS "http://127.0.0.1:$(E2E_WEB_PORT)" >/dev/null 2>&1; then break; fi; \
			sleep 1; \
			if [ "$$i" = "120" ]; then \
				echo "[e2e] Next.js did not become ready. See $$LOG_DIR/next.log"; \
				exit 1; \
			fi; \
		done; \
		PW_ARGS=(tests/e2e/"$$E2E_SPEC" --workers "$$E2E_WORKERS"); \
		if [ -n "$$E2E_GREP" ]; then PW_ARGS+=(--grep "$$E2E_GREP"); fi; \
		echo "[e2e] Running Playwright single spec: $$E2E_SPEC (workers=$$E2E_WORKERS, grep=$${E2E_GREP:-<none>})..."; \
		pnpm exec playwright install chromium; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		PLAYWRIGHT_BASE_URL="http://127.0.0.1:$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		pnpm exec playwright test "$${PW_ARGS[@]}"; \
		echo "[e2e] Single-spec test passed."; \
	'

e2e-single-running:
	@$(MAKE) e2e-playwright-only E2E_ONLY_SPEC="$(E2E_SPEC)"

# Run one spec against an already-deployed stack. Unlike e2e-single-running,
# this target deliberately preserves the caller's URL, login and optional
# trusted-fixture variables and performs no localhost health checks.
e2e-single-remote:
	@env E2E_SPEC="$(E2E_SPEC)" E2E_GREP="$(E2E_GREP)" E2E_WORKERS="$(E2E_WORKERS)" /bin/bash -c 'set -euo pipefail; \
		: "$${E2E_SPEC:?Set E2E_SPEC to one Playwright spec filename}"; \
		: "$${PLAYWRIGHT_BASE_URL:?Set PLAYWRIGHT_BASE_URL to the isolated tenant URL}"; \
		: "$${E2E_TEST_EMAIL:?Set E2E_TEST_EMAIL for the rehearsal operator}"; \
		if [ -z "$${E2E_TEST_PASSWORD:-}" ]; then echo "Set E2E_TEST_PASSWORD through a secret manager or hidden prompt" >&2; exit 2; fi; \
		case "$$PLAYWRIGHT_BASE_URL" in http://*|https://*) ;; *) echo "PLAYWRIGHT_BASE_URL must be an http(s) URL" >&2; exit 2 ;; esac; \
		PW_ARGS=("tests/e2e/$$E2E_SPEC" --workers "$$E2E_WORKERS"); \
		if [ -n "$$E2E_GREP" ]; then PW_ARGS+=(--grep "$$E2E_GREP"); fi; \
		cd frontend/web; \
		pnpm exec playwright test "$${PW_ARGS[@]}"'

validate-rwanda-alpha-evidence:
	@test -n "$(RWANDA_ALPHA_EVIDENCE)" || { echo "Set RWANDA_ALPHA_EVIDENCE=/path/to/evidence-manifest.json" >&2; exit 2; }
	@node scripts/validate-rwanda-accounting-alpha-evidence.mjs "$(RWANDA_ALPHA_EVIDENCE)"

prepare-rwanda-alpha-evidence:
	@test -n "$(RWANDA_ALPHA_CONTEXT)" || { echo "Set RWANDA_ALPHA_CONTEXT=/path/to/00-rwanda-rehearsal-context.json" >&2; exit 2; }
	@test -n "$(RWANDA_ALPHA_BUNDLE)" || { echo "Set RWANDA_ALPHA_BUNDLE=/secure/path/to/bundle-directory" >&2; exit 2; }
	@node scripts/prepare-rwanda-accounting-alpha-evidence.mjs "$(RWANDA_ALPHA_CONTEXT)" "$(RWANDA_ALPHA_BUNDLE)"

# Foreground development server; Ctrl-C stops only this web process. The API
# and local database prepared by setup remain available for the next session.
e2e-web-dev: e2e-smoke-setup
	@env PATH="$(E2E_PATH):$$PATH" /bin/bash -c 'set -euo pipefail; \
		ROOT="$$(pwd)"; \
		set -a; . "$$ROOT/.tmp/e2e/env.sh"; \
		[ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		cd "$$ROOT/frontend/web"; \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" NEXT_PUBLIC_DEV_ADMIN="false" NEXT_PUBLIC_API_GATEWAY_URL="" \
		pnpm exec next dev --hostname 127.0.0.1 --port $(E2E_WEB_PORT); \
	'

# Pre-tenant adversarial certification (docs/plans/pre-tenant-adversarial-certification.md).
# Browser suite is optional/nightly/manual and needs a running stack (e2e-smoke-setup or e2e-web-dev).
e2e-pretenant:
	@$(MAKE) --no-print-directory e2e-playwright-only E2E_GREP="@pretenant" E2E_ONLY_SPEC="$(E2E_ONLY_SPEC)"

# In-module certification runs inside existing domain test reducers (no new reducers/contracts).
pretenant-cert-stdb:
	spacetime call "$(E2E_DB)" run_core_operational_messaging_test --server local --no-config
	spacetime call "$(E2E_DB)" run_accounting_payment_management_test --server local --no-config

# Native money-representation model and known-defect registry consistency.
pretenant-cert-native:
	cd spacetimedb && python3 ../scripts/run-required-cargo-tests.py --locked --lib pretenant_cert

e2e-playwright-only:
	@env PATH="$(E2E_PATH):$$PATH" E2E_SUITE="$(E2E_SUITE)" E2E_ONLY_SPEC="$(E2E_ONLY_SPEC)" E2E_GREP="$(E2E_GREP)" E2E_WORKERS="$(E2E_WORKERS)" /bin/bash -c 'set -euo pipefail; \
		ROOT="$$(pwd)"; \
		LOG_DIR="$$ROOT/.tmp/e2e"; \
		if [ -f "$$LOG_DIR/env.sh" ]; then set -a; . "$$LOG_DIR/env.sh"; set +a; fi; \
		if ! curl -fsS "http://127.0.0.1:$(E2E_WEB_PORT)" >/dev/null 2>&1; then \
			echo "[e2e] Next.js is not reachable on :$(E2E_WEB_PORT) — start the web stack first."; \
			exit 1; \
		fi; \
		if ! curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1; then \
			echo "[e2e] api-server is not reachable on :$(E2E_API_PORT)."; \
			exit 1; \
		fi; \
		cd "$$ROOT/frontend/web"; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		E2E_PNPM_SCRIPT="test:e2e"; \
		if [ "$${E2E_SUITE:-full}" = "p0" ]; then E2E_PNPM_SCRIPT="test:e2e:p0"; fi; \
		if [ "$${E2E_SUITE:-full}" = "pretenant" ]; then E2E_PNPM_SCRIPT="test:e2e:pretenant"; fi; \
		PW_ARGS=(--workers "$$E2E_WORKERS"); \
		if [ -n "$$E2E_ONLY_SPEC" ]; then PW_ARGS+=("tests/e2e/$$E2E_ONLY_SPEC"); fi; \
		if [ -n "$$E2E_GREP" ]; then PW_ARGS+=(--grep "$$E2E_GREP"); fi; \
		echo "[e2e] Running Playwright only ($${E2E_SUITE:-full} suite)..."; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		PLAYWRIGHT_BASE_URL="http://127.0.0.1:$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$${E2E_STDB_TOKEN:-}" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$${STDB_CREDENTIAL_ENCRYPTION_KEY:-}" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$${E2E_STDB_HOST:-http://127.0.0.1:3000}" \
		NEXT_PUBLIC_STDB_HOST="$${E2E_STDB_HOST:-http://127.0.0.1:3000}" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		pnpm run "$$E2E_PNPM_SCRIPT" "$${PW_ARGS[@]}"; \
		echo "[e2e] Smoke tests passed."; \
	'

# Acceptance proof entirely on the Docker dev stack: SpacetimeDB, api-server, web,
# PostgreSQL, and the Playwright browser run in Compose containers. The host only
# runs the orchestration CLI. Needs `make docker-dev` (or compose up) done once.
#   make e2e-docker E2E_SPEC_FILES="cov05-purchase-order-confirmation.spec.ts cov09-hr-leave-approval.spec.ts"
# Set E2E_CLEAR_DB=1 for a pristine module (clears lumiere-v1-local-e2e only).
e2e-docker:
	@$(MAKE) e2e-smoke-setup E2E_DOCKER=1
	@env PATH="$(E2E_PATH):$$PATH" E2E_SPEC_FILES="$(E2E_SPEC_FILES)" E2E_GREP="$(E2E_GREP)" E2E_WORKERS="$(E2E_WORKERS)" /bin/bash -c 'set -euo pipefail; \
		ROOT="$$(pwd)"; LOG_DIR="$$ROOT/.tmp/e2e"; \
		set -a; . "$$LOG_DIR/env.sh"; set +a; \
		E2E_STDB_MODULE="$(E2E_DB)" "$$ROOT/scripts/e2e-docker-projection.sh" start; \
		COMPOSE=(docker compose --env-file .env.docker -f docker-compose.dev.yml -f docker-compose.e2e.yml --profile e2e); \
		PW_ARGS=(--workers "$$E2E_WORKERS"); \
		for f in $$E2E_SPEC_FILES; do PW_ARGS+=("tests/e2e/$$f"); done; \
		if [ -n "$$E2E_GREP" ]; then PW_ARGS+=(--grep "$$E2E_GREP"); fi; \
		echo "[e2e-docker] Playwright in Docker against web:3000 / api-server:8082 ($${E2E_SPEC_FILES:-full suite})"; \
		"$${COMPOSE[@]}" build e2e-runner; \
		"$${COMPOSE[@]}" run --rm --no-deps e2e-runner "$${PW_ARGS[@]}"; \
		E2E_STDB_MODULE="$(E2E_DB)" "$$ROOT/scripts/e2e-docker-projection.sh" settle; \
	'

e2e-smoke:
	@env PATH="$(E2E_PATH):$$PATH" E2E_SUITE="$(E2E_SUITE)" E2E_WORKERS="$(E2E_WORKERS)" E2E_SPEC_FILES="$(value E2E_SPEC_FILES)" E2E_SHARD="$(E2E_SHARD)" E2E_PREBUILT="$(E2E_PREBUILT)" /bin/bash -c 'set -euo pipefail; \
		ROOT="$$(pwd)"; \
		LOG_DIR="$$ROOT/.tmp/e2e"; \
		mkdir -p "$$LOG_DIR"; \
		E2E_STDB_HOST="$${E2E_STDB_HOST:-http://127.0.0.1:3000}"; \
		if [ -z "$${STDB_CREDENTIAL_ENCRYPTION_KEY:-}" ]; then \
			STDB_CREDENTIAL_ENCRYPTION_KEY="$$(openssl rand -hex 32)"; \
			export STDB_CREDENTIAL_ENCRYPTION_KEY; \
			echo "[e2e] Generated ephemeral STDB_CREDENTIAL_ENCRYPTION_KEY for this run."; \
		fi; \
		SPACETIME_STARTED=0; \
		API_PID=""; \
		WEB_PID=""; \
		cleanup() { \
			if [ -n "$$WEB_PID" ] && kill -0 "$$WEB_PID" >/dev/null 2>&1; then \
				kill "$$WEB_PID" >/dev/null 2>&1 || true; \
				wait "$$WEB_PID" >/dev/null 2>&1 || true; \
			fi; \
			if [ -n "$$API_PID" ] && kill -0 "$$API_PID" >/dev/null 2>&1; then \
				kill "$$API_PID" >/dev/null 2>&1 || true; \
				wait "$$API_PID" >/dev/null 2>&1 || true; \
			fi; \
			if [ "$$SPACETIME_STARTED" = "1" ]; then \
				spacetime stop >/dev/null 2>&1 || true; \
			fi; \
		}; \
		trap cleanup EXIT INT TERM; \
		if ! curl -fsS "$$E2E_STDB_HOST/v1/identity" -X POST >/dev/null 2>&1; then \
			echo "[e2e] Starting local SpacetimeDB..."; \
			nohup spacetime start --listen-addr 127.0.0.1:3000 >"$$LOG_DIR/spacetime.log" 2>&1 & \
			disown $$! 2>/dev/null || true; \
			SPACETIME_STARTED=1; \
			for i in {1..60}; do \
				if curl -fsS "$$E2E_STDB_HOST/v1/identity" -X POST >/dev/null 2>&1; then break; fi; \
				sleep 1; \
				if [ "$$i" = "60" ]; then \
					echo "[e2e] SpacetimeDB did not become ready. See $$LOG_DIR/spacetime.log"; \
					exit 1; \
				fi; \
			done; \
		else \
			echo "[e2e] Local SpacetimeDB is already reachable at $$E2E_STDB_HOST."; \
		fi; \
		echo "[e2e] Logging in to local SpacetimeDB (database owner for private-table SQL)..."; \
		E2E_STDB_HOST="$$E2E_STDB_HOST" node "$$ROOT/scripts/e2e-local-stdb-token.mjs" --login-only; \
		echo "[e2e] Publishing local database $(E2E_DB) (--no-config)..."; \
		if [ "$${E2E_PREBUILT:-0}" = "1" ]; then \
			"$$ROOT/scripts/e2e-ci-artifact.sh" verify "$${E2E_ARTIFACT_EXPECTED_SHA:-}"; \
		else \
			LUMIERE_ENABLE_DEV_REDUCERS=1 spacetime build --module-path "$(MODULE)"; \
			wasm-tools validate "$(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm"; \
		fi; \
		if [ "$${E2E_CLEAR_DB:-0}" = "1" ]; then \
			echo "[e2e] E2E_CLEAR_DB=1: clearing module data (--clear-database)"; \
			LUMIERE_ENABLE_DEV_REDUCERS=1 spacetime publish "$(E2E_DB)" --bin-path "$(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm" --server local --clear-database -y --no-config; \
		else \
			echo "[e2e] Preserving existing DB (set E2E_CLEAR_DB=1 to wipe + full re-seed)."; \
			LUMIERE_ENABLE_DEV_REDUCERS=1 spacetime publish "$(E2E_DB)" --bin-path "$(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.wasm" --server local -y --no-config; \
		fi; \
		if [ "$${E2E_RUN_DOMAIN_TESTS:-1}" = "1" ]; then \
			if spacetime call "$(E2E_DB)" run_all_core_tests --server local --no-config; then \
				echo "[e2e] Core reducer tests passed."; \
			else \
				echo "[e2e] run_all_core_tests is unavailable or failed; continuing with browser smoke tests."; \
			fi; \
			echo "[e2e] Running domain test reducers (one case per call)..."; \
			for _domain_reducer in $(E2E_DOMAIN_TEST_REDUCERS); do \
				echo "[e2e] Calling $$_domain_reducer..."; \
				if ! spacetime call "$(E2E_DB)" "$$_domain_reducer" --server local --no-config; then \
					echo "[e2e] $$_domain_reducer failed — tail of SpacetimeDB logs:"; \
					spacetime logs "$(E2E_DB)" --server local --no-config 2>/dev/null | tail -40 || true; \
					exit 1; \
				fi; \
			done; \
			echo "[e2e] Domain reducer tests passed."; \
			if [ "$${E2E_RUN_INVENTORY_AGGREGATE:-0}" = "1" ]; then \
				spacetime call "$(E2E_DB)" run_all_inventory_tests --server local --no-config || exit 1; \
			fi; \
			if [ "$${E2E_RUN_DOMAIN_AGGREGATES:-0}" = "1" ]; then \
				for _aggregate_reducer in run_all_inventory_tests run_all_analytics_tests; do \
					echo "[e2e] Calling $$_aggregate_reducer aggregate..."; \
					if ! spacetime call "$(E2E_DB)" "$$_aggregate_reducer" --server local --no-config; then \
						echo "[e2e] $$_aggregate_reducer failed — tail of SpacetimeDB logs:"; \
						spacetime logs "$(E2E_DB)" --server local --no-config 2>/dev/null | tail -80 || true; \
						exit 1; \
					fi; \
				done; \
				echo "[e2e] Inventory and Analytics aggregate tests passed."; \
			fi; \
		else \
			echo "[e2e] Skipping reducer/domain tests; browser fixture will seed a pristine database."; \
		fi; \
		echo "[e2e] Obtaining local SpacetimeDB owner token (with private-table SQL preflight)..."; \
		STDB_SERVER_TOKEN="$$(E2E_STDB_HOST="$$E2E_STDB_HOST" STDB_MODULE="$(E2E_DB)" node "$$ROOT/scripts/e2e-local-stdb-token.mjs")"; \
		if [ -z "$$STDB_SERVER_TOKEN" ]; then \
			echo "[e2e] Failed to obtain local SpacetimeDB owner token (see messages above)"; \
			exit 1; \
		fi; \
		echo "[e2e] Seeding smoke fixture (seed_dev_data)..."; \
		cd "$$ROOT/frontend/web"; \
		E2E_STDB_TOKEN="$$STDB_SERVER_TOKEN"; \
		STDB_TOKEN_PREFLIGHT_VERIFIED=1 STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" STDB_MODULE="$(E2E_DB)" NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" STDB_HOST="$$E2E_STDB_HOST" NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" pnpm run e2e-seed-fixture; \
		cd "$$ROOT"; \
		if curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1; then \
			echo "[e2e] Stopping existing api-server on :$(E2E_API_PORT) for e2e env..."; \
			lsof -ti:"$(E2E_API_PORT)" | xargs kill >/dev/null 2>&1 || true; \
			sleep 1; \
		fi; \
		if [ "$${E2E_PREBUILT:-0}" = "1" ]; then echo "[e2e] Loading prebuilt api-server."; else echo "[e2e] Building api-server (first run may take a few minutes)..."; fi; \
		scripts/e2e-dx.sh api-build; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		echo "[e2e] Applying checksum-verified PostgreSQL migrations..."; \
		scripts/e2e-dx.sh storage-migrate; \
		echo "[e2e] Starting api-server on :$(E2E_API_PORT)..."; \
		LUMIERE_E2E=1 \
		PORT="$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		CORS_ORIGINS="http://127.0.0.1:$(E2E_WEB_PORT),http://localhost:$(E2E_WEB_PORT)" \
		scripts/e2e-dx.sh api-run >"$$LOG_DIR/api-server.log" 2>&1 & \
		API_PID="$$!"; \
		for i in {1..180}; do \
			if curl -fsS "http://127.0.0.1:$(E2E_API_PORT)/health" >/dev/null 2>&1; then break; fi; \
			sleep 1; \
			if [ "$$i" = "180" ]; then \
				echo "[e2e] api-server did not become ready. See $$LOG_DIR/api-server.log"; \
				exit 1; \
			fi; \
		done; \
		echo "[e2e] Seeding browser test user through the running API server..."; \
		cd "$$ROOT/frontend/web"; \
		set -a; [ ! -f "$$ROOT/frontend/web/.env.local" ] || . "$$ROOT/frontend/web/.env.local"; set +a; \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" STDB_TOKEN_PREFLIGHT_VERIFIED=1 STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" STDB_MODULE="$(E2E_DB)" NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" STDB_HOST="$$E2E_STDB_HOST" NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" pnpm run seed-first-org-personas; \
		cd "$$ROOT"; \
		if curl -fsS "http://127.0.0.1:$(E2E_WEB_PORT)" >/dev/null 2>&1; then \
			echo "[e2e] Stopping existing Next.js on :$(E2E_WEB_PORT)..."; \
			lsof -ti:"$(E2E_WEB_PORT)" | xargs kill >/dev/null 2>&1 || true; \
			sleep 1; \
		fi; \
		cd "$$ROOT/frontend/web"; \
		if [ "$${E2E_PREBUILT:-0}" = "1" ]; then echo "[e2e] Loading prebuilt Next.js application."; else echo "[e2e] Building Next.js (once, before Playwright)..."; fi; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		NEXT_PUBLIC_DEV_ADMIN="false" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		"$$ROOT/scripts/e2e-dx.sh" frontend-build; \
		echo "[e2e] Starting Next.js on :$(E2E_WEB_PORT)..."; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		pnpm exec next start --hostname 127.0.0.1 --port $(E2E_WEB_PORT) >"$$LOG_DIR/next.log" 2>&1 & \
		WEB_PID="$$!"; \
		for i in {1..120}; do \
			if curl -fsS "http://127.0.0.1:$(E2E_WEB_PORT)" >/dev/null 2>&1; then break; fi; \
			sleep 1; \
			if [ "$$i" = "120" ]; then \
				echo "[e2e] Next.js did not become ready. See $$LOG_DIR/next.log"; \
				exit 1; \
			fi; \
		done; \
		echo "[e2e] Running Playwright ($${E2E_SUITE:-full} suite, workers=$$E2E_WORKERS)..."; \
		if [ "$${E2E_BROWSER_READY:-0}" != "1" ]; then pnpm exec playwright install chromium; fi; \
		PW_ARGS=(--workers "$$E2E_WORKERS"); \
		if [ "$${E2E_SUITE:-full}" = "p0" ]; then \
			PW_ARGS+=(--grep @p0); \
			if [ "$${E2E_REQUIRE_AI:-0}" = "1" ]; then PW_ARGS+=(--grep-invert @dev-fixture); else PW_ARGS+=(--grep-invert "@dev-fixture|@ai-live"); fi; \
		elif [ "$${E2E_SUITE:-full}" = "pretenant" ]; then \
			PW_ARGS+=(--grep @pretenant); \
		elif [ "$${E2E_SUITE:-full}" = "targeted" ]; then \
			read -r -a SPEC_FILES <<< "$${E2E_SPEC_FILES:-}"; \
			if [ "$${#SPEC_FILES[@]}" -eq 0 ]; then echo "[e2e] E2E_SUITE=targeted requires E2E_SPEC_FILES" >&2; exit 1; fi; \
			echo "[e2e] Targeted specs: $${SPEC_FILES[*]}"; \
			if [ "$${E2E_REQUIRE_AI:-0}" != "1" ]; then PW_ARGS+=(--grep-invert @ai-live); fi; \
			PW_ARGS+=("$${SPEC_FILES[@]}"); \
		elif [ "$${E2E_REQUIRE_AI:-0}" != "1" ]; then \
			PW_ARGS+=(--grep-invert @ai-live); \
		fi; \
		if [ "$${E2E_SUITE:-full}" != "targeted" ] && [ -n "$${E2E_SPEC_FILES:-}" ]; then \
			read -r -a SPEC_FILES <<< "$$E2E_SPEC_FILES"; \
			PW_ARGS+=("$${SPEC_FILES[@]}"); \
		fi; \
		if [ -n "$${E2E_SHARD:-}" ]; then echo "[e2e] Shard $$E2E_SHARD"; PW_ARGS+=(--shard "$$E2E_SHARD"); fi; \
		PORT="" \
		PLAYWRIGHT_PORT="$(E2E_WEB_PORT)" \
		PLAYWRIGHT_BASE_URL="http://127.0.0.1:$(E2E_WEB_PORT)" \
		LUMIERE_API_SERVER_URL="http://127.0.0.1:$(E2E_API_PORT)" \
		STDB_SERVER_TOKEN="$$E2E_STDB_TOKEN" \
		STDB_CREDENTIAL_ENCRYPTION_KEY="$$STDB_CREDENTIAL_ENCRYPTION_KEY" \
		STDB_MODULE="$(E2E_DB)" \
		NEXT_PUBLIC_STDB_MODULE="$(E2E_DB)" \
		STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_STDB_HOST="$$E2E_STDB_HOST" \
		NEXT_PUBLIC_API_GATEWAY_URL="" \
		E2E_WORKERS="$$E2E_WORKERS" \
		pnpm exec playwright test "$${PW_ARGS[@]}"; \
		echo "[e2e] Smoke tests passed."; \
	'

# ── Bindings, code generation, and service entry points ───────────────────────
generate-stdb-rust-sdk:
	bash scripts/generate-spacetimedb-rust-sdk.sh ".contracts-staging/bindings" "$(MODULE)"

schema-snapshot:
	STDB_MODULE="$(STDB_MODULE)" bash scripts/schema-snapshot.sh

init-stack:
	STDB_MODULE="$(STDB_MODULE)" bash scripts/init-stack.sh

refresh-stack-tokens:
	bash scripts/init-stack.sh --refresh-tokens

register-stack-identities:
	node scripts/register-local-service-identities.mjs .env.docker

docker-dev:
	docker compose --env-file .env.docker -f docker-compose.dev.yml up --build

docker-dev-iot:
	docker compose --env-file .env.docker -f docker-compose.dev.yml --profile iot up --build

generate-stdb-http-option-metadata:
	python3 scripts/generate-stdb-http-option-metadata.py

check-stdb-http-option-metadata:
	python3 scripts/generate-stdb-http-option-metadata.py --check
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/tests -p test_stdb_http_option_metadata.py

codegen: schema-snapshot
	cargo run -p lumiere-codegen
	python3 scripts/generate-stdb-http-option-metadata.py
	python3 scripts/generate-offline-projection.py .contracts-staging/manifests/lumiere-schema-manifest.json

# Offline artifacts consume the existing Rust schema manifest. Override the
# input for fixture/local checks; production generation uses coherent staging.
.PHONY: generate-offline-projection check-offline-projection
OFFLINE_SCHEMA_MANIFEST ?= .contracts-staging/manifests/lumiere-schema-manifest.json
generate-offline-projection:
	python3 scripts/generate-offline-projection.py $(OFFLINE_SCHEMA_MANIFEST)

check-offline-projection:
	python3 scripts/generate-offline-projection.py $(OFFLINE_SCHEMA_MANIFEST) --check
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest scripts/tests/test_offline_projection.py

check-agent-capabilities: codegen
	python3 scripts/verify-agent-capability-artifact.py .contracts-staging/ir/agent-capability-registry-v1.json
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest scripts/test_verify_agent_capability_artifact.py scripts/test_compare_agent_capability_artifact.py

# CI-safe capability validation for the immutable contracts release. This is
# deliberately separate from `check-agent-capabilities`: the live source gate
# must continue to regenerate every artifact, while this target stages one
# coherent pinned release and emits only the capability artifact from its
# already-pinned canonical IR. Keeping the staging prerequisite here avoids
# mixing live schema output with pinned bindings/manifests/IR.
check-agent-capabilities-pinned: contracts-staging-from-pinned
	cargo run -p lumiere-codegen -- --agent-capabilities-only
	python3 scripts/verify-agent-capability-artifact.py .contracts-staging/ir/agent-capability-registry-v1.json
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest scripts/test_verify_agent_capability_artifact.py scripts/test_compare_agent_capability_artifact.py

check-contract-ir: codegen check-agent-capabilities
	python3 scripts/verify-contract-ir.py .contracts-staging/ir/lumiere-contract-ir-v2.json
	python3 lumiere-codegen/tests/test_contract_ir_pin.py
	python3 scripts/verify-operation-history.py
	python3 scripts/verify-release-manifest.py

check-operation-history:
	python3 scripts/verify-operation-history.py
	python3 -m unittest lumiere-codegen/tests/test_operation_history.py

check-operation-history-pinned:
	python3 scripts/verify-operation-history.py --allow-previous-compatibility
	python3 -m unittest lumiere-codegen/tests/test_operation_history.py

check-c8-contract-ratchet:
	@node scripts/validate-subscription-census.mjs --check
	@node scripts/validate-c8-contract-ratchet.mjs

check-cov00c-correctness-census:
	@python3 scripts/validate-cov00c-correctness-census.py

check-cov00d-evidence-matrix:
	@python3 scripts/validate-cov00d-evidence-matrix.py

check-cov02-seed-inventory:
	@python3 scripts/validate-cov02-seed-inventory.py

check-cov27-launch-manifest:
	@python3 scripts/validate-cov27-launch-manifest.py
	@python3 -m unittest scripts/test_validate_cov27_launch_manifest.py

check-cov02-first-org-fixture:
	@node frontend/web/scripts/seed-test-user.mjs --check-manifest

check-release-compatibility:
	python3 scripts/verify-release-manifest.py
	python3 -m unittest scripts/test_verify_release_manifest.py

check-tenant-ownership:
	python3 scripts/verify-tenant-ownership.py .contracts-staging/manifests/lumiere-schema-manifest.json
	python3 lumiere-codegen/tests/test_tenant_ownership.py

check-storage-policy: codegen
	node scripts/bootstrap-storage-policies.mjs --check

check-c2-commit-coverage:
	python3 scripts/verify-c2-commit-coverage.py
	python3 lumiere-codegen/tests/test_c2_commit_coverage.py

check-codegen: codegen check-contract-ir check-tenant-ownership check-storage-policy check-c2-commit-coverage check-c8-contract-ratchet lint-reducer-call-literals lint-trusted-route-boundaries
	$(MAKE) check-offline-projection
	$(MAKE) check-stdb-http-option-metadata
	@git add -N \
		frontend/packages/offline/src/generated/product-category.ts \
		api-server/src/offline/generated_category.rs \
		frontend/packages/stdb/src/query-resource-row-type.json \
		frontend/packages/stdb/src/query-row-map.ts \
		frontend/packages/stdb/src/stdb-http-option-fields.json \
		frontend/packages/stdb/src/stdb-http-option-types.json \
		frontend/packages/stdb/src/generated/org-subscription-descriptors.ts \
		crates/stdb-client/src/generated_reducer_contract.rs \
		crates/stdb-auth/assets/resource_registry.json \
		crates/stdb-auth/assets/query_exec_non_registry.json \
		2>/dev/null || true
	@git diff --exit-code -- \
		frontend/packages/offline/src/generated/product-category.ts \
		api-server/src/offline/generated_category.rs \
		frontend/packages/stdb/src/query-resource-row-type.json \
		frontend/packages/stdb/src/query-row-map.ts \
		frontend/packages/stdb/src/stdb-http-option-fields.json \
		frontend/packages/stdb/src/stdb-http-option-types.json \
		frontend/packages/stdb/src/generated/org-subscription-descriptors.ts \
		crates/stdb-client/src/generated_reducer_contract.rs \
		crates/stdb-auth/assets/resource_registry.json \
		crates/stdb-auth/assets/query_exec_non_registry.json || \
		(echo "Generated artifacts are out of date. Run: make generate-stdb-ts-sdk && make codegen" && exit 1)

# CI-safe validation for a previously published immutable contract. Source-to-
# contract regeneration belongs to check-contracts-source-drift; this target
# must not couple ordinary Rust checks to whichever module is currently deployed.
check-codegen-pinned: check-agent-capabilities-pinned check-operation-history-pinned check-release-compatibility check-tenant-ownership check-c2-commit-coverage check-c8-contract-ratchet lint-reducer-call-literals lint-trusted-route-boundaries
	$(MAKE) check-stdb-http-option-metadata
	python3 scripts/verify-contract-ir.py .contracts-staging/ir/lumiere-contract-ir-v2.json --require-clean
	$(MAKE) check-offline-projection
	python3 lumiere-codegen/tests/test_contract_ir_pin.py
	node scripts/bootstrap-storage-policies.mjs --check
	@git diff --exit-code -- \
		frontend/packages/stdb/src/query-resource-row-type.json \
		frontend/packages/stdb/src/query-row-map.ts \
		frontend/packages/stdb/src/stdb-http-option-fields.json \
		frontend/packages/stdb/src/stdb-http-option-types.json \
		frontend/packages/stdb/src/generated/org-subscription-descriptors.ts \
		crates/stdb-client/src/generated_reducer_contract.rs \
		crates/stdb-auth/assets/resource_registry.json \
		crates/stdb-auth/assets/query_exec_non_registry.json || \
		(echo "Checked-in generated artifacts are out of date" && exit 1)

# Populates .contracts-staging/{bindings,manifests} from the currently
# pinned, checksum-verified lumiere-contracts release instead of a live
# `spacetime generate` run. Use this when the schema hasn't changed and you
# just need .contracts-staging present to build/check/test.
contracts-staging-from-pinned:
	@bash scripts/prepare-vendored-contracts-rust.sh
	@cargo fetch --quiet
	@set -euo pipefail; \
	CHECKOUT="$$(bash scripts/resolve-pinned-contracts.sh)"; \
	if [ -z "$$CHECKOUT" ] || [ ! -d "$$CHECKOUT/crates/lumiere-contracts/src/bindings" ]; then \
		echo "contracts-staging-from-pinned: could not resolve the pinned lumiere-contracts checkout" >&2; \
		exit 1; \
	fi; \
	if [ ! -d "$$CHECKOUT/packages/contracts/src/generated" ]; then \
		echo "contracts-staging-from-pinned: $$CHECKOUT/packages/contracts/src/generated missing — pinned tag predates the TS package" >&2; \
		exit 1; \
	fi; \
	for generated in query-registry.ts operation-inputs.ts operation-descriptors.ts; do \
		if [ ! -f "$$CHECKOUT/packages/contracts/src/generated/$$generated" ]; then \
			echo "contracts-staging-from-pinned: $$generated missing from pinned contracts package" >&2; \
			exit 1; \
		fi; \
	done; \
	STAGING="$$(mktemp -d)"; \
	trap 'rm -rf "$$STAGING"' EXIT; \
	mkdir -p "$$STAGING/bindings" "$$STAGING/manifests" "$$STAGING/ts/generated" "$$STAGING/ir"; \
	cp -R "$$CHECKOUT/crates/lumiere-contracts/src/bindings/." "$$STAGING/bindings/"; \
	cp -R "$$CHECKOUT/manifests/." "$$STAGING/manifests/"; \
	if [ -d "$$CHECKOUT/ir" ]; then cp -R "$$CHECKOUT/ir/." "$$STAGING/ir/"; fi; \
	V2_PIN="$$CHECKOUT/ir/PIN-v2.json"; \
	if [ ! -f "$$V2_PIN" ]; then V2_PIN="$$CHECKOUT/ir/PIN.json"; fi; \
	python3 scripts/verify-contract-ir.py \
		"$$CHECKOUT/ir/lumiere-contract-ir-v2.json" \
		--require-clean --allow-legacy-v2 --expect-pin-from "$$V2_PIN"; \
	if [ -f "$$CHECKOUT/ir/agent-capability-registry-v1.json" ] || [ -f "$$CHECKOUT/ir/agent-capability-registry-v1.json.sha256" ]; then \
		if [ ! -f "$$CHECKOUT/ir/agent-capability-registry-v1.json" ] || [ ! -f "$$CHECKOUT/ir/agent-capability-registry-v1.json.sha256" ]; then \
			echo "contracts-staging-from-pinned: capability artifact and checksum sidecar must be published together" >&2; \
			exit 1; \
		fi; \
		python3 scripts/verify-agent-capability-artifact.py \
			"$$CHECKOUT/ir/agent-capability-registry-v1.json"; \
	fi; \
	cp -R "$$CHECKOUT/packages/contracts/src/generated/." "$$STAGING/ts/generated/"; \
	cp "$$CHECKOUT/packages/contracts/src/stdb-generated-sql-columns.json" "$$STAGING/ts/"; \
	cp "$$CHECKOUT/packages/contracts/src/stdb-reducer-invalidation.ts" "$$STAGING/ts/"; \
	python3 scripts/sync-directory.py "$$STAGING" .contracts-staging; \
	echo "contracts-staging-from-pinned: populated .contracts-staging/ from $$CHECKOUT"

# CI-safe reducer drift check. Unlike full bindings drift, schema retrieval is
# plain HTTP and does not require the SpacetimeDB CLI.
check-reducer-contracts-drift: schema-snapshot codegen
	@CHECKOUT="$$(bash scripts/resolve-pinned-contracts.sh)"; \
	if [ ! -f "$$CHECKOUT/manifests/reducer-manifest.json" ]; then \
		echo "check-reducer-contracts-drift: pinned contracts predate reducer-manifest.json; publish v0.3.0" >&2; \
		exit 1; \
	fi; \
	diff "$$CHECKOUT/manifests/reducer-manifest.json" .contracts-staging/manifests/reducer-manifest.json

# CI source check that does not depend on a separately deployed module. The
# live deployment compatibility check remains available as check-contracts-drift.
check-contracts-source-drift: clean-contracts-live-staging generate-stdb-rust-sdk generate-stdb-ts-sdk
	@git diff --exit-code -- frontend/packages/stdb/src/stdb-http-option-fields.json || \
		(echo "Generated HTTP option-field registry is out of date. Run: make generate-stdb-ts-sdk" && exit 1)
	@CHECKOUT="$$(bash scripts/resolve-pinned-contracts.sh)"; \
	if [ -z "$$CHECKOUT" ] || [ ! -d "$$CHECKOUT/crates/lumiere-contracts/src/bindings" ]; then \
		echo "check-contracts-source-drift: could not resolve pinned contracts" >&2; \
		exit 1; \
	fi; \
	diff -rq "$$CHECKOUT/crates/lumiere-contracts/src/bindings" .contracts-staging/bindings && \
	diff -rq \
		-x query-registry.ts -x operation-inputs.ts -x operation-descriptors.ts \
		-x agent-capability-registry.ts \
		-x operations.ts -x resources.ts -x resource-codecs.ts -x wire-codecs.ts \
		"$$CHECKOUT/packages/contracts/src/generated" .contracts-staging/ts/generated && \
	echo "check-contracts-source-drift: source bindings match pinned lumiere-contracts release"

# Bindings + the seven generated manifests now live in lumiere-contracts, not in
# this repo. This target regenerates them into .contracts-staging/ from the
# live SpacetimeDB module and diffs that staging output against the
# currently pinned lumiere-contracts tag, so drift between the deployed STDB
# module and the pinned contracts release is caught locally instead of only
# surfacing at runtime. Requires the `spacetime` CLI (not available in CI —
# see `contracts-staging-from-pinned` for the CI-safe path). See
# docs/plans/contracts-extraction-execution-plan.md §5.2, §5.4.
clean-contracts-live-staging:
	rm -rf .contracts-staging

check-contracts-drift: clean-contracts-live-staging generate-presentation-schemas schema-snapshot generate-stdb-rust-sdk generate-stdb-ts-sdk codegen check-contract-ir
	@CHECKOUT="$$(bash scripts/resolve-pinned-contracts.sh)"; \
	if [ -z "$$CHECKOUT" ] || [ ! -d "$$CHECKOUT/crates/lumiere-contracts/src/bindings" ]; then \
		echo "check-contracts-drift: could not resolve the pinned lumiere-contracts checkout (run cargo fetch first); skipping" >&2; \
		exit 0; \
	fi; \
	V2_PIN="$$CHECKOUT/ir/PIN-v2.json"; \
	if [ ! -f "$$V2_PIN" ]; then V2_PIN="$$CHECKOUT/ir/PIN.json"; fi; \
	diff -rq "$$CHECKOUT/crates/lumiere-contracts/src/bindings" .contracts-staging/bindings && \
	while IFS= read -r manifest; do \
		rel="$${manifest#.contracts-staging/manifests/}"; \
		diff "$$CHECKOUT/manifests/$$rel" "$$manifest" || exit 1; \
	done < <(find .contracts-staging/manifests -type f \( -name '*.json' -o -name '*.sql' \) \
		! -name 'application-operations.json' ! -name 'resource-registry.json' | LC_ALL=C sort) && \
	python3 scripts/verify-contract-ir.py .contracts-staging/ir/lumiere-contract-ir-v2.json --require-clean --expect-schema-hash-from "$$CHECKOUT/ir/lumiere-contract-ir-v2.json" && \
	python3 scripts/verify-contract-ir.py "$$CHECKOUT/ir/lumiere-contract-ir-v2.json" --require-clean --expect-pin-from "$$V2_PIN" && \
	if [ -f "$$CHECKOUT/ir/agent-capability-registry-v1.json" ] || [ -f "$$CHECKOUT/ir/agent-capability-registry-v1.json.sha256" ]; then \
		test -f .contracts-staging/ir/agent-capability-registry-v1.json && \
		test -f "$$CHECKOUT/ir/agent-capability-registry-v1.json.sha256" && \
		test -f .contracts-staging/ir/agent-capability-registry-v1.json.sha256 && \
		python3 scripts/verify-agent-capability-artifact.py .contracts-staging/ir/agent-capability-registry-v1.json && \
		python3 scripts/verify-agent-capability-artifact.py "$$CHECKOUT/ir/agent-capability-registry-v1.json" && \
		python3 scripts/compare-agent-capability-artifact.py .contracts-staging/ir/agent-capability-registry-v1.json "$$CHECKOUT/ir/agent-capability-registry-v1.json"; \
	fi && \
	python3 "$$CHECKOUT/scripts/generate-from-ir.py" --check && \
	diff -rq \
		-x query-registry.ts -x operation-inputs.ts -x operation-descriptors.ts \
		-x agent-capability-registry.ts \
		-x operations.ts -x resources.ts -x resource-codecs.ts -x wire-codecs.ts \
		"$$CHECKOUT/packages/contracts/src/generated" .contracts-staging/ts/generated && \
	diff "$$CHECKOUT/packages/contracts/src/stdb-generated-sql-columns.json" .contracts-staging/ts/stdb-generated-sql-columns.json && \
	echo "check-contracts-drift: staging matches pinned lumiere-contracts release" || \
	(echo "Local generation drifted from the pinned lumiere-contracts tag. Push the branch: the Release contracts workflow publishes and pins the next version." && exit 1)

# Publish freshly generated bindings + manifests to lumiere-contracts as a new
# tagged release, then print the Cargo.toml dependency line to bump.
contracts-module-ci:
	mkdir -p .ci
	@cargo build --quiet --manifest-path spacetimedb/Cargo.toml --target wasm32-unknown-unknown --profile ci-contracts \
		2>.ci/contracts-module-build.log || \
		(cat .ci/contracts-module-build.log >&2; exit 1)
	cp spacetimedb/target/wasm32-unknown-unknown/ci-contracts/lumiere_v1.wasm .ci/contracts-module.wasm

contracts-module-production-ci:
	mkdir -p .ci
	@cargo build --quiet --manifest-path spacetimedb/Cargo.toml --target wasm32-unknown-unknown --profile ci-contracts --no-default-features \
		2>.ci/contracts-module-build.log || \
		(cat .ci/contracts-module-build.log >&2; exit 1)
	cp spacetimedb/target/wasm32-unknown-unknown/ci-contracts/lumiere_v1.wasm .ci/contracts-module.wasm

publish-contracts: generate-presentation-contracts schema-snapshot generate-stdb-rust-sdk generate-stdb-ts-sdk codegen
	@if [ -z "$(VERSION)" ]; then echo "usage: make publish-contracts VERSION=x.y.z" >&2; exit 1; fi
	bash scripts/publish-contracts.sh "$(VERSION)"

# Release CI performs two complete generation passes before this target. Keep
# publication separate so a verified staging tree is not regenerated a third
# time. This target is also useful after an explicit local `make check-codegen`.
# The publisher also needs the presentation TypeScript contracts, which the
# generation passes do not emit (schemas only): run `make
# generate-presentation-contracts` first, as release-contracts.yml does.
publish-contracts-prepared:
	@if [ -z "$(VERSION)" ]; then echo "usage: make publish-contracts-prepared VERSION=x.y.z" >&2; exit 1; fi
	@test -f .contracts-staging/ir/lumiere-contract-ir-v2.json || \
		(echo "prepared contracts staging is missing; run make check-codegen first" >&2; exit 1)
	bash scripts/publish-contracts.sh "$(VERSION)"

# Presentation wire contracts are generated from crates/presentation-core Rust
# models. Schemas are released as manifests (checked by contracts drift, which
# needs only cargo); TypeScript types are generated from those schemas for the
# contracts package when publishing.
generate-presentation-schemas:
	node frontend/packages/presentation-core/scripts/generate-module-contract.mjs --out-staging .contracts-staging --schemas-only

generate-presentation-contracts:
	node frontend/packages/presentation-core/scripts/generate-module-contract.mjs --out-staging .contracts-staging

# Fail if coverage/create-params mappers use magic FK sentinels (`?? 0n` / `|| 0n`).
lint-no-magic-fk-zero:
	bash scripts/lint-no-magic-fk-zero.sh

lint-reducer-call-literals:
	bash scripts/lint-reducer-call-literals.sh

lint-trusted-route-boundaries:
	bash scripts/lint-trusted-route-boundaries.sh

check-c9-isolation-matrix:
	node scripts/tests/test_c9_isolation_matrix.mjs
	node scripts/c9-isolation-matrix.mjs --static

# ACC-RI-018: retained accounting double assertions require an adjacent rationale.
lint-accounting-as-unknown-as:
	bash scripts/lint-accounting-as-unknown-as.sh

# Canonical currencies must use persisted IDs, never bridge tables or magic ID 1.
lint-accounting-currency-refs:
	bash scripts/lint-canonical-currency.sh

# Starts only the Rust API with its service-local environment file.
api-server-run:
	source api-server/.env.local && scripts/e2e-dx.sh api-build && scripts/e2e-dx.sh api-run

# ── Cloud / production SpacetimeDB ───────────────────────────────────────────

publish-cloud:
	bash scripts/build-stdb-publish-wasm.sh "$(MODULE)"
	spacetime publish $(DB_CLOUD) --bin-path $(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.publish.wasm --server $(STDB_REMOTE_SERVER)

publish-cloud-clear:
	bash scripts/build-stdb-publish-wasm.sh "$(MODULE)"
	spacetime publish $(DB_CLOUD) --bin-path $(MODULE)/target/wasm32-unknown-unknown/release/lumiere_v1.publish.wasm --server $(STDB_REMOTE_SERVER) --clear-database -y

call-tests-cloud:
	spacetime call $(DB_CLOUD) run_all_core_tests --server $(STDB_REMOTE_SERVER)

logs-cloud:
	spacetime logs $(DB_CLOUD) --server $(STDB_REMOTE_SERVER)

# ── Scoped command names ─────────────────────────────────────────────────────
#
# Keep the original short names above for compatibility. New work should use
# these names: each makes the target's subsystem and side effect explicit.

module-check: check
module-build: build
module-generate-ts: generate-stdb-ts-sdk
module-generate-rust: generate-stdb-rust-sdk
cloud-wasm:
	bash scripts/build-stdb-publish-wasm.sh "$(MODULE)"

local-start: start
local-stop: stop
local-publish: publish
local-reset: publish-clear
local-test: test
local-logs: logs

stack-init: init-stack
stack-up: docker-dev
stack-up-iot: docker-dev-iot
stack-down:
	docker compose --env-file .env.docker -f docker-compose.dev.yml down

codegen-all: codegen
codegen-check: check-codegen
api-run: api-server-run

cloud-publish: publish-cloud
cloud-reset: publish-cloud-clear
cloud-test: call-tests-cloud
cloud-logs: logs-cloud
