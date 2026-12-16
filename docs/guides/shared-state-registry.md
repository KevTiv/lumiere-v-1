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

## Use an ID or a term

| Input | Operation | Handling |
| --- | --- | --- |
| Server or read-model value | `.decode(value)` or `.id(value)` | Accept registered wire shapes and field-specific aliases. The short form returns `undefined` on failure. |
| Selected option or action argument | `.isId(value)` | Require an exact ID, then apply the workflow’s allowed choices and the server’s transition checks. |
| A translated filter, badge or picker | `.options(t)`, `.badges(t)` or `.label(id, t)` on the field’s label catalog | Pass the ID through navigation. Keep legacy saved filter values in the relevant adapter. |
| Typed wording | `.resolve(text, languages)` on the field’s label catalog | Offer candidates with their locale, source key and revision. Ask the user to choose if more than one ID matches. |
| Read-only table search | `.searchValues(text)` on the field’s label catalog | Search all matching IDs in the selected column. Convert IDs to the row projection if the table stores legacy spellings. |

For example, a French-speaking operator can find a posted journal entry while using the English interface.

```ts
import { accountMoveLabels } from "@lumiere/i18n/state-labels"

const match = accountMoveLabels.resolve("Comptabilisé", ["fr", "en"])
if (match.kind === "matched") {
  // match.id is "Posted". This is suitable for a filter.
  setJournalFilter(match.id)
}
```

The generated labels cover every field in the pinned state registry. Some application fields use a different contract. For example, CRM stages come from records and need a lookup within the actor’s visible stages. Keep those IDs, step revisions and permissions with their owning workflow. Company product terms are a separate vocabulary. They can provide evidence for record selection and duplicate review. They cannot establish a posting, approval or payment state.

## Adding a domain

1. Inspect the released field and enum in the pinned schema. Add its field and type to the reviewed map in `frontend/scripts/generate-state-registry.mjs`. Document and test any historical aliases.
2. Register the source keys in `frontend/scripts/generate-state-labels.mjs` and export the corresponding catalog in `frontend/packages/i18n/src/state-labels.ts`. Restrict keys to complete labels. Keep sentences, action verbs and interpolated messages outside the index. English fallback retains its original source.
3. Run `pnpm states:generate` from `frontend`. Commit both generated files. The generators check the pinned releases, enum membership, label coverage and aliases. Changing a label updates its catalog revision independently of the schema.
4. Use `.ids` for completeness and the typed ID union to check action groups. Keep business-specific ordering and eligibility with the consuming workflow.
5. Test current, legacy, malformed, unknown, ambiguous and translated inputs. Verify filters and badges agree after switching languages. Run `pnpm i18n:check` and `pnpm --dir packages/erp-shared test` from `frontend`.

The generator runs in a repository checkout and reads the vendored archives. Importing the generated file in a browser requires neither archive nor a running database.
