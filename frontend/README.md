# `frontend/` — Web, Mobile & Shared TypeScript Workspace

pnpm (`10.31.0`) + Turborepo monorepo (Node `26.x`) housing the Next.js ERP web app, mobile app, 10 shared packages, contract verification scripts, and vendored `@lumiere/lumiere-contracts` archive (`vendor/`).

## Apps

| Path | Purpose |
| --- | --- |
| [`web/`](web/README.md) | Next.js ERP web client: module routes in `web/app/(modules)/`, BFF routes in `web/app/api/`, calendar worker (`calendar:worker`), and Playwright E2E suites in `web/tests/`. |
| [`mobile/`](mobile/README.md) | Mobile companion app. |
| [`desktop/`](desktop/README.md) | Tauri desktop shell (prototype) that opens the hosted web app. Rust only; not a pnpm workspace package. |

## Shared Packages (`packages/`)

| Package | Workspace Name | Purpose |
| --- | --- | --- |
| [`packages/ui/`](packages/ui/README.md) | `@lumiere/ui` | Shared React UI primitives, `ModuleView`, `entity-table`, form/dashboard configs (`src/lib/`), settings, and AI chat panel. |
| [`packages/query-hooks/`](packages/query-hooks/) | `@lumiere/query-hooks` | TanStack Query hooks calling the BFF (`src/hooks/`), operation dispatch, and assistant actions. |
| [`packages/stdb/`](packages/stdb/) | `@lumiere/stdb` | Generated SpacetimeDB TypeScript bindings, browser operation IDs, and HTTP option metadata. |
| [`packages/erp-shared/`](packages/erp-shared/) | `@lumiere/erp-shared` | Shared ERP TypeScript domain types, state registry, and `*CreateParams` mappers. |
| [`packages/erp-session/`](packages/erp-session/) | `@lumiere/erp-session` | Client/server session helpers. |
| [`packages/erp-workflows/`](packages/erp-workflows/) | `@lumiere/erp-workflows` | Workflow designer and runtime UI primitives. |
| [`packages/api-client/`](packages/api-client/) | `@lumiere/api-client` | Typed HTTP client helpers. |
| [`packages/i18n/`](packages/i18n/) | `@lumiere/i18n` | Locale catalogs (`src/locales/{en,fr,rw,sw,pt-BR-templates,rw-x-en}.json`). |
| [`packages/offline/`](packages/offline/README.md) | `@lumiere/offline` | Offline projection store and browser runtime helpers. |
| [`packages/presentation-core/`](packages/presentation-core/README.md) | `@lumiere/presentation-core` | Generated TypeScript types for composed module presentations. |

## Tooling & Key Commands

Supporting scripts live in [`scripts/`](scripts/) (i18n, state registry, opaque-record `type-debt/` ratchet, modal/select lints, vendored contract checks).

```bash
# Typecheck & build across the workspace
pnpm --dir frontend typecheck
pnpm --dir frontend build

# Run Next.js dev server
pnpm --dir frontend web

# Static guardrails & unit tests
pnpm --dir frontend i18n:check
pnpm --dir frontend states:check
pnpm --dir frontend type-debt:check
pnpm --dir frontend/web test:unit
pnpm --dir frontend/web test:e2e:p0
```
