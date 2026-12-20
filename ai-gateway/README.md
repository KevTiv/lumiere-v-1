# `ai-gateway/` — Governed AI Chat, RAG & Harness Service

Rust/Axum service (`gateway` binary) orchestrating grounded ERP chat, semantic retrieval (Qdrant), LLM/vision provider routing, spend admission, governed skill execution, harness certification, and sandbox/local-runner dispatch.

## Source Map

| Path | Purpose |
| --- | --- |
| [`src/main.rs`](src/main.rs), [`src/lib.rs`](src/lib.rs), [`src/state.rs`](src/state.rs) | Service startup (`gateway`), shared app state, config (`config.rs`), and error mapping (`error.rs`). |
| [`src/routes/`](src/routes/) | HTTP endpoints for RAG chat (`rag*.rs`), actions, evidence, skills, workbook actions, OCR, search, read plans, reports, and local-runner pairing. |
| [`src/orchestrator/`](src/orchestrator/) | Agent loop, governed programs (`governed_program.rs`), answer/output gates, spend admission (`spend_admission.rs`), graduation, evidence inspection, and review queues. |
| [`src/harness/`](src/harness/) | Harness certification (`certification.rs`), policy engine, privacy guard, action draft bridge, entity registry, and domain read skills. |
| [`src/providers/`](src/providers/) | LLM (`llm.rs`), embeddings (`embed.rs`), vision (`vision.rs`), web search, and provider factory/privacy enforcement. |
| [`src/tools/`](src/tools/) | Tool registry (`registry.rs`), scoped SQL, ERP search/snapshot, finance review, formality preview, purchasing reconciliation, and tenant file tools. |
| [`src/skills/`](src/skills/) | Markdown skill loader (`md_loader.rs`) reading [`../erp-skills/`](../erp-skills/README.md), plus briefing, insights, and import skills. |
| [`src/sandbox/`](src/sandbox/) | Client and protocol for [`../sandbox-controller/`](../sandbox-controller/README.md). |
| [`src/qdrant_client.rs`](src/qdrant_client.rs), [`src/reindex.rs`](src/reindex.rs), [`src/retrieval_policy.rs`](src/retrieval_policy.rs) | Qdrant semantic indexing, background worker (`worker.rs`, `context_worker.rs`), and tenant retrieval/privacy policies (`tenant_privacy.rs`). |
| [`src/local_runner.rs`](src/local_runner.rs), [`src/local_runner_pairing.rs`](src/local_runner_pairing.rs) | Pairing and execution bridge for [`../local-runner/`](../local-runner/README.md). |

## Key Commands

Run from the repository root (materialize vendored contracts first):

```bash
bash scripts/prepare-vendored-contracts-rust.sh
cargo check --locked -p ai-gateway
cargo test --locked -p ai-gateway

# Include Phase 4 acceptance tests
cargo test --locked -p ai-gateway --features phase4-acceptance
```
