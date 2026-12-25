# Alpha org Mistral 5 pilot proposal

Prepared on 2026-12-24 to upgrade the alpha pilot policy to version 2 using the
Mistral 5 model family (`mistral-5-nano` primary and `mistral-5-flash` review).
This is a repository manifest only; no database configuration was modified and
no billable provider call was made.
The JSON SHA-256 is `cae5e02276c5834cc605d316670c505995eeeb4edb8943965c05197467e855d0`.

- Scope: production organization 1 and company 1, reusing `mistral-alpha-usd1`
  at immutable policy version 2 (`mistral-alpha-usd1@2`).
- Budget: USD 1 per UTC calendar month (`1_000_000` microunits) for the
  dedicated pilot agent. The canonical spend ledger reserves cost before
  dispatch.
- Primary: `mistral-5-nano`, USD 0.105 input / USD 0.30 output per million
  tokens (`105` / `300` USD microunits per 1,000 tokens).
- Review: `mistral-5-flash`, USD 0.21 input / USD 0.60 output per million
  tokens (`210` / `600` USD microunits per 1,000 tokens).
- Both roles use a conservative 131,072-token context allowance (within the 1M
  Mistral 5 context window), 4,096 output tokens (leaving room for native
  thinking alongside structured tool calls), 60-second timeout, one concurrent
  request, and no retries. The roles use distinct model IDs.
- Gateway reasoning env recommendation:
  - `MISTRAL_REASONING_MODELS=mistral-5-nano,mistral-5-flash`
  - `MISTRAL_REASONING_EFFORT=high` (or `low` for latency-sensitive traffic;
    always-reasoning Mistral 5 models reject `none` and `ai-gateway`
    automatically maps `ThinkingMode::Disabled` decision calls to `low`).

Before database apply: verify exact account-visible IDs and live catalog access
with `--check-catalog`, confirm reviewed pricing for your account region, and
ensure `ai-gateway` is deployed with Mistral 5 reasoning effort support.

Offline plan (zero network requests and zero billable calls):

```sh
node scripts/provision-ai-harness.mjs --plan infra/railway/pilots/alpha-org-mistral5-usd1.json
```
