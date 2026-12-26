# Assistant workspace and import review

## What we're improving

The assistant should sit beside the ERP work, make the next review action obvious, and explain what happened when an answer could not be released. In the signed-in baseline test, the import and its exact Decisions view opened correctly, but a generated answer to “What should I review next?” was withheld. Inspect run said that no claims were saved, without showing the run's actual failure reason.

The original implementation started on the November workspace snapshot. This plan tracks the work against the later `main` baseline (`5c0c72e96`), which already includes the resizable dock, new-chat header, and the saved change-set review flow. The follow-ups extend those owners instead of replacing them.

| Area | Already on main | Follow-up |
| --- | --- | --- |
| [Slack-style split view](https://slack.com/help/articles/47144721728275-Use-split-view-in-Slack) | [Bounded, persistent assistant width](../../frontend/packages/ui/src/pages/dashboard-workspace.tsx) with an accessible pointer and keyboard [divider](../../frontend/packages/ui/src/pages/assistant-dock-resizer.tsx), and full workspace when the panes don't fit. | Reuse the shipped layout. Verify that opening review preserves the existing chat and that going full-screen or resizing does not lose either draft. |
| Conversation lifecycle | New chat, saved history, and reversible Archive / Restore. | Make the conversation menu compact and offer Undo for Archive. Discard confirms before clearing unsent text or staged state. Starting a new chat preserves the text and skill choices of a saved thread but does not silently drop staged files. **Permanent deletion is not in scope.** |
| Saved imports | [Saved task](../../frontend/web/lib/saved-import-workspace.tsx), change-set reviews, and exact Decisions links. | “Review next” reads current, authorized task and change-set status without model generation. Show unresolved issues, counts, and links to the same review. Distinguish stale links, missing preparation, and a completed review. Saving a source decision does not import, post, or change stock. |
| Chat and Workbench recovery | Scoped exact-record lookup, sources, and run evidence. | Explain missing record context rather than blaming indexing when there is no record to read. A reply is not a document just because it is long. For a withheld turn, show a safe notice in chat and the exact run reason/available usage in Workbench even with no released claims. |
| Browser tooling | Existing typed presentation dispatcher and an isolated browser API experiment. | Keep [Lumière WebMCP](../assistant-webmcp-pilot.md) navigation-only and off by default. It reuses the same permission and unsaved-work checks. Browser MCP in Dia is acceptance tooling, not a Lumière dependency. |
| Local Runner | Optional managed device discovery and verified inventory readback. | Make selected provider, device, funding and reconnect state clear. Keep activity on the original thread; only acknowledge Stop when the terminal result confirms it. Managed remains the default. Use the [runner pilot matrix](../evidence/local-runner-pilot.md) rather than treating fixture success as production enablement. |

## Acceptance

1. In a signed-in workspace, attach an existing saved import and ask **What should I review next?**. Verify that the response shows the same live decisions and counts as the import owner, and opens the exact task/group beside chat. No approval, ERP write, or paid generation is needed.
2. Resize with pointer and keyboard, switch to a narrow viewport, and return to the dock. Check that the ERP page, chat draft, selected task, and current review remain usable. Start another chat, return to the saved draft, explicitly discard it, and verify Archive / Restore independently of import records.
3. Open an exact blocked run and confirm the recorded reason is separate from claim lineage. Repeat with a released run, a legacy run without an outcome, and denied or unavailable access.
4. On an opted-in compatible browser, compare a WebMCP navigation request with the corresponding native action. Test declining the unsaved-changes guard and losing access before navigation. In a separate opt-in Local Runner pilot, reattach a read-only inventory turn without dispatching it twice, and confirm the explicit cancellation outcome.

Keep exact live task/run identifiers and private workbook examples in private acceptance evidence. The [Shop Sales pilot](./csv-onboarding-delivery-plan.md#L48-L69), verified imports, and guided changes with human approval are separate work. There is no raw workbook indexing, new ERP write authority, or automatic release enablement in this scope.
