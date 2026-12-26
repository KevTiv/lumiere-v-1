# Lumiere WebMCP navigation pilot

The pilot is **off by default**. For an explicitly opted-in test build, set
`NEXT_PUBLIC_LUMIERE_WEBMCP_PILOT=true` before starting Next.js or building it.
Omit the variable and rebuild to disable it. The flag is not a permission
grant. A signed-in actor and active company with the corresponding native
permissions are required, and discovery is limited to the destinations the
actor can use in that scope.

| Tool | Input | Native destination |
| --- | --- | --- |
| `open_saved_import_review` | `taskId`: exact saved task request ID, a 32-character lowercase hexadecimal string | Saved import review in the active company |
| `open_inventory_record` | `productId`: positive unsigned 64-bit product ID as a decimal string | Exact inventory product record in the active workspace |

These tools do not search records or accept arbitrary routes, company IDs,
workbooks, or credentials. They cannot approve, execute imports, or perform
ERP writes. They return a navigation status, not record or workbook data. The
[native dispatcher](../frontend/web/lib/assistant-presentation-dispatcher.ts#L240)
checks the current permission and scope and uses the existing unsaved-changes
guard. A `requested` result means Lumiere requested the route; it does **not**
confirm that the destination loaded. Inspect the visible page separately.

Mount the [shell hook](../frontend/web/lib/assistant-webmcp.ts#L159) once per
document and pass discovery permissions from
[`canPresentDestination`](../frontend/web/lib/assistant-presentation-dispatcher.ts#L94).
The pilot does not load or share tools with the
[isolated WebMCP demo](../sandbox-controller/test/webmcp/demo.mjs#L1), register
anything with the [remote MCP endpoint](plans/symbolic-expense-mcp-review.md#71-protocol--transport-matrix),
or expose tools to other origins.

## Browser support and acceptance

Lumiere detects Chrome's experimental
[imperative API](https://developer.chrome.com/docs/ai/webmcp/imperative-api):
`document.modelContext.registerTool()` with an `AbortSignal` to remove tools.
The app does not enroll the origin, ship a trial token, change browser flags,
or fall back to `navigator.modelContext`. An unsupported browser continues
to use the normal UI.

Use a browser and test origin that already have the native API available,
and use seeded test records. Native tool inspection can use
[Chrome DevTools](https://developer.chrome.com/docs/devtools/application/webmcp).

1. In a default build, verify no Lumiere WebMCP tools are discoverable.
2. In the opted-in build, sign in to a company with both tool permissions.
   Verify that exactly the two tools above are discoverable. Invoke them with
   known fixture IDs and record the returned status and the visible destination.
3. Cancel a tool's navigation prompt while an editor has unsaved changes.
   Confirm that the page and the unsaved edits are unchanged.
4. Switch company, lose a permission, and sign out. Confirm the old tool
   registrations disappear, any tools newly discoverable reflect the new
   scope, and old invocations cannot cause a late navigation.

Without a compatible browser, use the registry fixture and label that evidence
**fixture-only**, not native browser acceptance. From `frontend/web` with the
workspace dependencies installed:

```sh
node --import tsx --test lib/assistant-webmcp.test.ts lib/assistant-presentation-dispatcher.test.ts
```

The fixture exercises the two scoped navigation requests through the native
dispatcher and simulates browser tool registration and cancellation. The
isolated demo's browser tests are not acceptance evidence for these ERP tools.
