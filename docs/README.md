# `docs/` — Architecture, Runbooks, Guides & Plans

## Canonical Documentation

Start here for current system architecture, local setup, security, and production operations:

| Document | Topic |
| --- | --- |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | System topology, SpacetimeDB/BFF/PG/AI boundaries, and contract flow. |
| [`DOCKER_DEVELOPMENT.md`](DOCKER_DEVELOPMENT.md) | Local Docker Compose stack setup and daily workflow. |
| [`ENVIRONMENT.md`](ENVIRONMENT.md) | Environment variables across services (`.env.docker.example` reference). |
| [`SECURITY.md`](SECURITY.md) | Auth, tenant isolation, RBAC, and secrets boundaries. |
| [`PRODUCTION_DEPLOY.md`](PRODUCTION_DEPLOY.md) | Production deployment architecture and checklists. |
| [`PRODUCTION_IDENTITY_BOOTSTRAP.md`](PRODUCTION_IDENTITY_BOOTSTRAP.md) | Provisioning and rotating production service identities. |
| [`PILOT_RUNBOOK.md`](PILOT_RUNBOOK.md), [`C11_OPERATIONS_RUNBOOK.md`](C11_OPERATIONS_RUNBOOK.md) | Pilot operations, incident playbooks, and synthetic checks. |
| [`organization-reconstruction.md`](organization-reconstruction.md) | Cold-tier organization reconstruction and fencing procedure. |
| [`railway-main-releases.md`](railway-main-releases.md), [`railway-stdb-recovery.md`](railway-stdb-recovery.md) | Railway release workflow and SpacetimeDB recovery runbook. |
| [`MODULAR_MODULE_PAGES.md`](MODULAR_MODULE_PAGES.md) | Composed module page architecture and layout contracts. |
| [`V1_ROADMAP.md`](V1_ROADMAP.md) | V1 production roadmap and milestone tracking. |

## Directory Index

| Directory | Role | Notes |
| --- | --- | --- |
| [`guides/`](guides/) | **Developer & Operator Guides** | Focused how-tos: [`build-and-ci-dx.md`](guides/build-and-ci-dx.md), [`circleci.md`](guides/circleci.md), [`code-ownership-and-shared-behavior.md`](guides/code-ownership-and-shared-behavior.md), [`tenant-scoping-organization-vs-company.md`](guides/tenant-scoping-organization-vs-company.md), [`shared-state-registry.md`](guides/shared-state-registry.md), [`messaging-calendar-pilot.md`](guides/messaging-calendar-pilot.md), [`whatsapp-history.md`](guides/whatsapp-history.md), [`spacetimedb-http-sql-limitations.md`](guides/spacetimedb-http-sql-limitations.md). |
| [`plans/`](plans/) | **Active Plans (preferred for new plans)** | Active refactoring and architecture plans, including [`plans/god-file-refactoring-plan.md`](plans/god-file-refactoring-plan.md). |
| [`plan/`](plan/) | **Legacy / Historical Plans** | Historical wave trackers and completed alpha implementation plans. Place new plans in `plans/` rather than `plan/`. |
| [`evidence/`](evidence/) | **Verification & Audit Evidence** | Release drills, alpha rehearsals, and contract migration fork records (see [`evidence/contract-migration-forks/README.md`](evidence/contract-migration-forks/README.md)). |
| [`schemas/`](schemas/) | **JSON Schemas** | Formality pack/binding schemas (`formality-pack-v1.json`, `formality-bindings-v1.json`, `formality-example.json`). |
| [`integrity/`](integrity/) | **Relational Integrity Baselines** | Module integrity baselines and identity verification contracts. |
| [`accounting/`](accounting/) | **Rwanda Alpha Accounting** | Country-specific accounting packs and rehearsal assets (`accounting/rwanda-alpha/`). |
| [`api/`](api/), [`skill-candidates/`](skill-candidates/) | **API & AI Skill Drafts** | API specs and candidate ERP AI skill definitions. |

## Domain Investigations & Generated Matrices

- **Module gap investigations:** Top-level `*_INVESTIGATION.md` files (e.g., [`EXPENSES_INVESTIGATION.md`](EXPENSES_INVESTIGATION.md), [`HR_PAYROLL_INVESTIGATION.md`](HR_PAYROLL_INVESTIGATION.md), [`PROJECTS_PSA_INVESTIGATION.md`](PROJECTS_PSA_INVESTIGATION.md)) capture domain deep-dives and remediation backlogs.
- **Generated coverage reports:** [`reducer-coverage-matrix.md`](reducer-coverage-matrix.md) and [`operation-classification-census.md`](operation-classification-census.md) are generated via `pnpm --dir frontend/web analyze:coverage`.
