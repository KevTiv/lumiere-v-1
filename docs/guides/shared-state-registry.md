# Reading ERP states in the frontend

Read state IDs at the domain boundary. Keep IDs in filters, routes, action predicates and readback. A localized label belongs to the presentation layer. A phrase entered by an operator can suggest a choice, but it cannot prove the current state of a record.

## Decode a value

```ts
import { saleOrderState } from "@lumiere/erp-shared/state-registry"

const state = saleOrderState.decode(row.state)
if (state.kind === "unknown") return unavailable()
return state.id
```

The example assumes a caller with an unavailable result. Unknown, malformed and future states must leave actions unavailable. Readback must still verify the exact record. The server validates every transition against current state, access and business requirements.

The registry accepts explicit wire forms of one field at a time. For example, the old Sales tag `Cancel` decodes to `Cancelled`. Aliases apply only to registered fields. Incoming labels, typo suggestions and organization-specific terms have no effect on these decoders.

## Adding a domain

1. Inspect the released field and enum in the pinned schema. Add its field and type to the reviewed map in `frontend/scripts/generate-state-registry.mjs`. Document and test any historical aliases.
2. Run `pnpm states:generate` from `frontend`. Commit the generated TypeScript file together with the mapping. The generator checks both vendored releases and rejects payload variants, mismatched pins and aliases to missing IDs.
3. Use `.ids` for completeness and the typed ID union to check action groups. Keep business-specific ordering and eligibility with the consuming workflow.
4. Test current, legacy, malformed, unknown and translated inputs. Run `pnpm states:check` and `pnpm --dir packages/erp-shared test` from `frontend`. The i18n CI job also runs the registry check.

The generator runs in a repository checkout and reads the vendored archives. Importing the generated file in a browser requires neither archive nor a running database.
