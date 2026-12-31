import json
import os
import re
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class RailwayStackWorkflowTests(unittest.TestCase):
    def test_project_token_access_uses_explicit_scope_without_account_linking(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        access = workflow.split("- name: Verify Railway access and context", 1)[1].split("- name:", 1)[0]
        self.assertNotIn("railway link", access)
        self.assertNotIn("railway whoami", access)
        self.assertIn("railway service list", access)
        self.assertIn('--project "$RAILWAY_PROJECT_ID"', access)
        self.assertIn('--environment "$RAILWAY_ENVIRONMENT"', access)
        self.assertIn("set -euo pipefail", access)

    def test_project_access_inventory_preserves_authorization_failures(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        access = workflow.split("- name: Verify Railway access and context", 1)[1].split("- name:", 1)[0]
        script = textwrap.dedent(access.split("run: |", 1)[1])
        with tempfile.TemporaryDirectory() as directory:
            railway = Path(directory) / "railway"
            railway.write_text('''#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" > "$TEST_CALLS_FILE"
[[ "$*" == 'service list --project project-test --environment production --json' ]] || exit 91
if [[ "$TEST_ACCESS_EXIT" != 0 ]]; then exit "$TEST_ACCESS_EXIT"; fi
printf '[{"id":"service-test","name":"api-server"}]\\n'
''')
            railway.chmod(0o755)
            calls = Path(directory) / "calls"
            env = {**os.environ, "PATH": directory + os.pathsep + os.environ["PATH"],
                   "RAILWAY_PROJECT_ID": "project-test", "RAILWAY_ENVIRONMENT": "production",
                   "TEST_CALLS_FILE": str(calls)}
            for exit_code in (0, 47):
                with self.subTest(exit_code=exit_code):
                    result = subprocess.run(["bash", "-c", script], cwd=ROOT,
                                            env={**env, "TEST_ACCESS_EXIT": str(exit_code)},
                                            capture_output=True, text=True, check=False)
                    self.assertEqual(result.returncode, exit_code, result.stderr)
                    self.assertEqual(calls.read_text().strip(),
                                     "service list --project project-test --environment production --json")
                    if exit_code == 0:
                        self.assertEqual(json.loads(result.stdout), [{"id": "service-test", "name": "api-server"}])

    def test_release_phases_remain_ordered(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        phases = [
            "Phase 1 — gate EU infrastructure",
            "Pre-write gate — recheck superseded main and exact-commit CI + E2E",
            "Phase 2 — publish and verify SpacetimeDB module",
            "Phase 3 — apply PostgreSQL storage migrations",
            "Phase 4 — deploy Chromium worker",
            "Phase 4 gate — Chromium readiness",
            "Phase 5 — deploy API server",
            "Phase 5 gate — API readiness",
            "Phase 6 — deploy AI gateway",
            "Phase 6 gate — AI readiness",
            "Phase 7 — deploy projection worker",
            "Phase 7 gate — projection readiness",
            "Phase 8 — deploy workflow and owner-report workers from shared runtime image",
            "Phase 8 gate — workflow and owner-report readiness",
            "Phase 9 — deploy production integration workers",
            "Phase 9 gate — production integration-worker readiness",
            "Phase 10 — deploy web",
            "Phase 10 gate — web readiness",
            "Phase 11 — deploy API gateway last",
            "Phase 11 gate — public edge readiness",
        ]
        offsets = [workflow.index(phase) for phase in phases]
        self.assertEqual(offsets, sorted(offsets))

    def test_prewrite_gate_rechecks_superseded_main_and_enforces_exact_commit_gates(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        self.assertIn("actions: read", workflow)
        self.assertIn("require_release_gates:", workflow)
        prewrite = workflow.split(
            "- name: Pre-write gate — recheck superseded main and exact-commit CI + E2E", 1
        )[1].split("- name: Phase 2", 1)[0]
        self.assertIn("git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main", prewrite)
        self.assertIn('inputs.require_current_main', prewrite)
        self.assertIn('scripts/verify-release-gates.py', prewrite)
        self.assertIn('--mode enforce', prewrite)

    def test_all_topology_services_are_explicit(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        for service in (
            "Postgres",
            "kong-postgres",
            "qdrant",
            "spacetimedb",
            "spacetimedb-publisher",
            "storage-migrate",
            "api-server",
            "ai-gateway",
            "chromium-worker",
            "owner-report-worker",
            "workflow-worker",
            "projection-worker",
            "expense-integration-worker",
            "hr-integration-worker",
            "project-integration-worker",
            "whatsapp-inbox-worker",
            "payment-integration-worker",
            "web",
            "api-gateway",
        ):
            self.assertIn(service, workflow)

    def test_publisher_verifies_canonical_schema_shape(self):
        publisher = (ROOT / "scripts/railway-publish-spacetimedb.sh").read_text()
        for key in ("reducers", "tables", "types", "typespace"):
            self.assertIn(f'has("{key}")', publisher)
        self.assertIn('canonical_table_name == "organization"', publisher)
        self.assertIn("SpacetimeDB publish and schema verification passed", publisher)
        self.assertNotIn("sleep infinity", publisher)

    def test_downstream_services_are_not_deployed_in_the_same_phase(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        self.assertIn("Postgres spacetimedb kong-postgres", workflow)
        self.assertIn("gate qdrant", workflow)
        self.assertNotIn("deploy api-server ai-gateway", workflow)
        self.assertNotIn("deploy web api-gateway", workflow)
        self.assertIn("redeploy-source workflow-worker", workflow)
        self.assertIn("redeploy-source owner-report-worker", workflow)
        commands = [
            "promote-publisher spacetimedb-publisher",
            "redeploy-storage storage-migrate",
            'promote-image chromium-worker "$CHROMIUM_IMAGE"',
            "redeploy-source api-server",
            "redeploy-source ai-gateway",
            "redeploy-source projection-worker",
            "redeploy-source workflow-worker",
            "redeploy-source owner-report-worker",
            "expense-integration-worker hr-integration-worker project-integration-worker",
            "redeploy-source whatsapp-inbox-worker",
            "redeploy-source payment-integration-worker",
            'promote-image web "$WEB_IMAGE"',
            'promote-image api-gateway "$API_GATEWAY_IMAGE"',
        ]
        offsets = [workflow.index(command) for command in commands]
        self.assertEqual(offsets, sorted(offsets))

    def test_storage_migration_requires_positive_marker(self):
        binary = (ROOT / "api-server/src/bin/storage-migrate.rs").read_text()
        orchestrator = (ROOT / "scripts/railway-stack-release.sh").read_text()
        marker = "PostgreSQL storage migrations applied and verified successfully"
        self.assertIn(marker, binary)
        self.assertIn(marker, orchestrator)
        self.assertIn("redeploy-storage storage-migrate", (
            ROOT / ".github/workflows/release-railway-stack.yml"
        ).read_text())

    def test_runtime_image_is_pull_gated_and_promoted_atomically(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        orchestrator = (ROOT / "scripts/railway-stack-release.sh").read_text()

        resolver = (ROOT / "scripts/railway-release-images.sh").read_text()
        self.assertIn('docker pull --quiet "$image"', resolver)
        self.assertIn('org.opencontainers.image.revision', resolver)
        self.assertIn('"$image_revision" == "$RELEASE_SHA"', resolver)
        self.assertIn("bash scripts/railway-release-images.sh", workflow)
        self.assertIn("railway environment edit", orchestrator)
        self.assertIn('--project "$RAILWAY_PROJECT_ID"', orchestrator)
        self.assertIn('--environment "$RAILWAY_ENVIRONMENT"', orchestrator)
        self.assertIn("repo: null", orchestrator)
        self.assertIn("branch: null", orchestrator)
        self.assertIn("commitSha: null", orchestrator)
        self.assertIn("upstreamUrl: null", orchestrator)

    def test_ai_is_explicitly_disabled_by_default(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        self.assertIn("enable_ai:", workflow)
        self.assertIn("default: false", workflow)
        self.assertIn("if: inputs.enable_ai", workflow)

        topology = json.loads((ROOT / "infra/railway/production-eu-services.json").read_text())
        qdrant = next(service for service in topology["services"] if service["name"] == "qdrant")
        self.assertEqual(qdrant["featureGate"], "RAILWAY_ENABLE_AI")
        self.assertFalse(qdrant["required"])

    def test_integration_activation_remains_an_explicit_release_gate(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        self.assertIn("enable_integrations:", workflow)
        self.assertIn("RAILWAY_ENABLE_INTEGRATIONS: ${{ inputs.enable_integrations }}", workflow)
        self.assertIn("if: inputs.environment == 'production' && inputs.enable_integrations", workflow)

    def test_whatsapp_and_momo_stay_off_until_selected(self):
        workflow = (ROOT / ".github/workflows/release-railway-stack.yml").read_text()
        main = (ROOT / ".github/workflows/release-main.yml").read_text()
        manifest = json.loads(
            (ROOT / "infra/railway/production-eu-services.json").read_text()
        )
        services = {service["name"]: service for service in manifest["services"]}
        features = {feature["selectionVariable"]: feature["requiredVariables"]
                    for feature in services["api-server"]["optionalFeatures"]}
        for name, gate, flag in (
            ("whatsapp-inbox-worker", "RAILWAY_ENABLE_WHATSAPP", "enable_whatsapp"),
            ("payment-integration-worker", "RAILWAY_ENABLE_MOMO", "enable_momo"),
        ):
            with self.subTest(service=name):
                service = services[name]
                self.assertFalse(service["required"])
                self.assertEqual(service["featureGate"], gate)
                self.assertEqual(service["runtimeBinary"], name)
                self.assertIn(f"{gate}: ${{{{ inputs.{flag} }}}}", workflow)
                self.assertIn(f"if: inputs.{flag}\n", workflow)
                self.assertIn(f"{flag}: ${{{{ vars.{gate} == 'true' }}}}", main)
                # The worker writes as the identity the API linked.
                self.assertEqual(features[gate]["STDB_SERVER_TOKEN"]["kind"], "secret")
                self.assertEqual(service["requiredVariables"]["STDB_SERVER_TOKEN"]["kind"], "secret")
        self.assertEqual(
            services["payment-integration-worker"]["requiredVariables"]
            ["STDB_PAYMENT_WORKER_TOKEN"]["kind"], "empty")

    def test_production_manifest_covers_exact_runtime_workers(self):
        manifest = json.loads(
            (ROOT / "infra/railway/production-eu-services.json").read_text()
        )
        services = {service["name"]: service for service in manifest["services"]}
        self.assertEqual(manifest["environment"], "production")
        self.assertEqual(manifest["expectedRegion"], "europe-west4-drams3a")
        self.assertEqual(manifest["configurationRegion"], "europe-west4")
        self.assertFalse(services["ai-gateway"]["required"])
        self.assertEqual(services["ai-gateway"]["featureGate"], "RAILWAY_ENABLE_AI")
        for domain, port in (("expense", 8092), ("hr", 8094), ("project", 8093)):
            service = services[f"{domain}-integration-worker"]
            self.assertEqual(service["runtimeBinary"], f"{domain}-integration-worker")
            self.assertEqual(service["healthPort"], port)
            variables = service["requiredVariables"]
            self.assertEqual(variables[f"STDB_{domain.upper()}_WORKER_TOKEN"]["kind"], "secret")
            self.assertEqual(
                variables[f"LUMIERE_{domain.upper()}_WORKER_ORG_IDS"]["kind"],
                "optional-positive-id-list",
            )
        enrollment = next(feature for feature in services["api-server"]["optionalFeatures"]
                          if feature["name"] == "tenant-integrations")
        self.assertEqual(enrollment["selectionVariable"], "RAILWAY_ENABLE_INTEGRATIONS")
        self.assertEqual(set(enrollment["requiredVariables"]["LUMIERE_TENANT_SERVICE_IDENTITIES"]["services"]),
                         {"expense_integration_worker", "hr_integration_worker", "project_integration_worker"})

    def test_document_blobs_use_persistent_single_replica_api_storage(self):
        manifest = json.loads(
            (ROOT / "infra/railway/production-eu-services.json").read_text()
        )
        api = next(service for service in manifest["services"] if service["name"] == "api-server")
        storage = api["localStorage"]
        self.assertEqual(storage["mountPath"], "/data")
        self.assertEqual(storage["maxReplicas"], 1)
        self.assertTrue(storage["directory"].startswith(storage["mountPath"] + "/"))
        self.assertEqual(api["requiredVariables"]["LUMIERE_DOCUMENT_BLOB_DIR"], {
            "kind": "exact", "value": storage["directory"],
        })
        compose = (ROOT / "docker-compose.yml").read_text()
        api_config = compose.split("  api-server:\n", 1)[1].split("  chromium-worker:\n", 1)[0]
        self.assertIn("LUMIERE_DOCUMENT_BLOB_DIR: /var/lib/lumiere/document-blobs", api_config)
        self.assertIn("document-blobs:/var/lib/lumiere/document-blobs", api_config)
        self.assertIn("  document-blobs:\n", compose.split("\nvolumes:\n", 1)[1])

    def test_web_release_resolves_production_service_by_name(self):
        workflow = (ROOT / ".github/workflows/release-railway-web.yml").read_text()
        self.assertIn("RAILWAY_ENVIRONMENT: production", workflow)
        self.assertIn("RAILWAY_SERVICE_NAME: web", workflow)
        self.assertIn("railway service list", workflow)
        self.assertNotIn("23ee8acf-1b14-4b1c-b6f5-ce8fd2ed683c", workflow)

    def test_web_dockerfile_uses_only_railway_supported_mounts(self):
        dockerfile = (ROOT / "frontend/web/Dockerfile").read_text()
        instructions = "\n".join(
            line for line in dockerfile.splitlines()
            if not line.lstrip().startswith("#")
        )
        for mount in re.findall(r"--mount=([^\s\\]+)", instructions):
            options = dict(option.split("=", 1) for option in mount.split(",") if "=" in option)
            self.assertEqual(options.get("type"), "cache", f"unsupported Railway mount: {mount}")

    def test_web_dockerfile_retains_certificate_and_install_safeguards(self):
        dockerfile = (ROOT / "frontend/web/Dockerfile").read_text()
        self.assertIn("ca-certificates", dockerfile)
        self.assertIn("--strict-ssl=true", dockerfile)
        self.assertIn("pnpm install --frozen-lockfile", dockerfile)
        self.assertIn("node ./scripts/verify-vendored-contracts.mjs", dockerfile)
        for insecure_option in (
            "--strict-ssl=false",
            "NODE_TLS_REJECT_UNAUTHORIZED=0",
            "GIT_SSL_NO_VERIFY",
        ):
            self.assertNotIn(insecure_option, dockerfile)


if __name__ == "__main__":
    unittest.main()
