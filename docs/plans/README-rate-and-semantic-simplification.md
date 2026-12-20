# Datastore simplification decisions

**Status:** Partially superseded — updated 2026-12-17 (originally 2026-08-24)

> **Current state (2026-12-17):**
> - **Redis is already removed.** Kong uses its bundled PostgreSQL-backed `rate-limiting` plugin (`policy: cluster`, dedicated `kong-postgres` database) rather than local counters, superseding `kong-local-rate-limit-redis-removal-plan.md`. See [PRODUCTION_DEPLOY.md](../PRODUCTION_DEPLOY.md#gateway-counters-and-ingress-fencing).
> - **Qdrant remains active** in code, Docker Compose, and CI; the PostgreSQL + `pgvector` replacement below has not been executed yet.

Historical / planned implementation plans:

- [postgres-semantic-index-plan.md](./postgres-semantic-index-plan.md) — **planned (not yet executed):** replace Qdrant with PostgreSQL + `pgvector`/FTS and remove Qdrant from baseline deployment. Qdrant currently remains active in code, compose, and CI.
- [kong-local-rate-limit-redis-removal-plan.md](./kong-local-rate-limit-redis-removal-plan.md) — **superseded:** proposed replacing Kong Redis-backed counters with local counters. Redis has been removed, and Kong instead uses PostgreSQL-backed `policy: cluster` counters.

Original target architecture rule (2026-08-24):

```text
Cloudflare / Kong local -> coarse ingress protection (currently Kong PG-backed cluster policy)
SpacetimeDB             -> hot operational state + business admission/quota authority
PostgreSQL              -> durable history + semantic index + usage/audit history (Qdrant still active for semantic index)
Object Storage          -> large/binary artifacts
```

Specialized Redis/vector infrastructure should be reintroduced only from measured production evidence, not as a default baseline dependency.
