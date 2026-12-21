# Role-based workspaces and configuration

**Status** · The implementation covers role editing, personal layouts across all 29 hosts, an opt-in Power view for Accounting and Reports, and synced list views with company and role defaults. The rest of this document describes the longer-term design.

**TODO · Consultants** remain outside this release. There is no consultant role, engagement, setup workspace or new access path. Publishing entire page layouts and assigning full workspaces remain future work.

## Using the accountant pilot

1. In **Settings → Roles**, create a responsibility or edit a non-system role. Add only the suggested grants needed for that job. Review the exact additions and removals, preserved grants and affected modules. A personal layout grant applies across every page the member can read. A finance viewer does not receive posting, export or personal layout rights from that preset.
2. In **Settings → Users**, edit a member and expand **Preview finance access**. Compare active primary and additional roles with the draft. Current temporary assignments display an end time and cannot become the primary role. The preview includes organization overrides when readable and identifies a role-only estimate otherwise. It cannot certify field access, record state, separation of duties or platform superuser access. The server validates changes.
3. In **Accounting** or **Reports**, open **My access** to inspect the signed-in actor's prerequisites. Toggle **Power view** for compact rows and pinned shortcuts. Open **Filters**, **Saved views** or **Columns** as needed. Choose **Edit pins** to set up to five shortcuts. Alt + 1 through Alt + 5 open them in order. Turning the toggle off restores everyday density and hides shortcuts. Explicit column and filter changes remain list preferences.
4. In Accounting, start with overdue invoices or draft bills. Choose **Outstanding balances** to review unpaid amounts or **Document totals** to compare invoices. Bank statements move first for members with the full settlement grants. Opening a queue never posts a payment.
5. In Reports, choose generated or draft reports. Drafts move first for report authors. In Trial balance, switch between **Closing balances** and **Period movement**. Regeneration, archiving and deletion show the eligible count before confirmation. Export, regeneration and archiving currently share `financial_report:write`.

### Personal list views and defaults

1. Select the operating company and open a list. Choose filters and visible columns. Under **Saved views**, give the view a name and choose **Save**. Applying it on another device restores the search, filters and column choices. Sorting, density, selection and pins stay separate.
2. In **Settings → Roles**, use **Personal layouts** to grant `personal_page:write` to members who may save, replace and delete their own views. This existing grant also allows personal page edits. Reading the host module is required for every request. Readers can use existing views and adjust the current list.
3. For an administrator, **List defaults** adds `list_view_default:write` and role read access. Review these grants before saving the role. The API checks both permissions, role field visibility, company membership and any delegated company restriction. It offers only active roles in the organization. No business or administrative grant is created by a list default.
4. In the desired company, open the target list and configure it or apply a personal view. Under **Saved views**, choose **Everyone in this company** or a role in **Audience**. Enter a default name, choose **Use current view** and check the audience, search terms, filters and columns before confirming. Avoid private information in shared names and search terms. **Remove default** restores the next applicable choice.
5. On opening a list, the server selects the primary role first, followed by active additional roles in ascending numeric ID order, then the company. With no applicable default the list uses its ordinary preferences. A linked queue or filter retains its own search and filters. **Apply default** restores the shared settings explicitly. Only currently permitted columns can render.
6. Saved views refresh on open, window focus or **Refresh**. A conflicting save requires a refresh and review. An open list keeps in-progress edits when someone publishes a new default. The next visit uses the new default.

The API stores up to 20 personal views per member, organization, company, module and list. Each company and role has a separate revision for its single default, including after removal. Only the server determines the personal owner and the user's active roles. Previously saved browser views with identifiable user and company scope can be applied and saved explicitly. Older unscoped keys stay on their original device and are never uploaded automatically.

**Module integration.** The module page host supplies the module and page. Entity views use their stable configuration ID. A custom `EntityTable` can set `listId` to a stable identifier within that page. Accounting uses the same boundary and toolbar with its own invoice and bill validators. Keep record identifiers and URL state out of list IDs. Exclude linked filters from saved drafts, filter incoming preferences against the current schema and keep ordinary record authorization in the module.

### Deployment checklist

- Apply additive PostgreSQL migration 73 through the application migration runner before deploying the list view API and web client. Confirm that the API uses the matching catalog checksum from the release manifest. Check that the selected roles have appropriate grants in the intended company. Test a new browser session, a changed role and a different company before rollout.

- Before enabling the stricter save path, inventory roles using the personal page impact preview. Grant `personal_page:write` through existing role administration only to reviewed editors. No role data is automatically changed. A wildcard can already cover the grant. Explicit denials continue to apply.
- Deploy the matching native and API checks together at the reviewed cutover, then the UI. A reader without the additional grant retains saved layouts and loses the ability to save or reset. An older client can receive a denial on save. No rewrite of stored layouts is required.
- Check authenticated viewer and editor sessions in each target company, including role revocation during editing. Validate existing field restrictions and workflow actions before activating the pilot for that tenant.

## What should change for users

An accountant opens Accounting and goes straight to the work due today. A consultant helping the same company opens a setup checklist and can propose a better layout using sample records. A finance lead reviews the proposal and publishes it for the intended team. The accountant's existing personal page survives the change.

Use the same [page editor](../PAGE_EDITOR_PLAN.md) and module routes for everyone. Start with Accounting and Reports, then register the other [business page hosts](../MODULAR_MODULE_PAGES.md). Make **Power view** a reversible choice about how much detail to show. Switching views must produce zero changes to effective permissions.

## Four decisions at sign-in

| Decision | Owner | Example |
| --- | --- | --- |
| Who is working, for which company and until when? | The authenticated membership and any time-limited engagement | An external consultant sponsored by the finance lead for one company |
| What work have they been assigned? | Primary role and active additional roles, presented as responsibilities | Accountant with bank reconciliation for this month |
| What can they actually read or change? | Server policy, record ownership, field rules, workflow state and separation of duties | Can match bank lines, cannot reverse payments |
| What should appear first? | Published workspace defaults followed by allowed personal choices | Banking queue, compact table, saved views and shortcuts |

Use **Employee** and **External consultant** as initial relationship types. Bookkeeper, accountant, reviewer and administrator describe jobs or responsibilities. The same accountant can be an employee at one company and an external adviser at another. Keep the relationship on the membership or engagement, never on a global identity. Job titles, display names, email domains, URL parameters and chosen views carry no authority.

## Proposed experiences

These are starter configurations for customer approval. They do not describe grants currently held by users. Use the existing [accounting role matrix](../accounting/rwanda-alpha/role-matrix.md) for the finance acceptance baseline.

| Starting role | Home and primary work | Personal tools | Shared configuration and operations |
| --- | --- | --- | --- |
| Finance viewer | Authorized reports, balances and permitted drill-downs | View published pages and switch detail level | No saved edits, exports, transactions or setup changes by default |
| Bookkeeper | Draft invoices and bills, missing documents, assigned follow-ups | Personal page and saved list preferences | Prepare drafts. Posting, reconciliation, import commits and rollback require separate authority |
| Accountant | Open items, aging by currency, ledger, close checklist and exceptions | Power view, saved views, personal layouts and authorized report authoring | Add payment posting, reconciliation, reversal or period close only for assigned duties. No automatic tax, company or user administration |
| Implementation consultant | Assigned setup checks, approved configuration summaries and change history | Power view with sample records, scope and expiry always visible | May prepare a page proposal with a design assignment. No live ledger, export, production configuration writes, publishing or access administration by default |
| Finance lead | Review queue, exceptions and team defaults | Accountant tools where granted | May review submitted layouts and publish with a separate release assignment. Financial approval still requires its own authority |
| Access administrator | Users, roles, conflicts, expiring assignments and access history | Inspect effective access and preview a synthetic workspace | Manage only the people, companies and grants within delegated authority. Business transactions require their own grants |

### How the interface should work

1. **Home and navigation.** Put the user's current company and workspace beside the page title. Show priority queues and pin frequently used tabs. Keep other permitted destinations in **All workspaces** and command search, subject to the existing release profile. Preserve canonical deep links, assigned tasks and in-progress workflow handoffs. Each count links to its filtered list. A failed or restricted read must never appear as a zero balance.
2. **Everyday and Power views.** Everyday shows the next task, key fields and one primary action. Power adds compact rows, column presets, advanced filters, keyboard commands, side-by-side evidence and drill-downs where available. Authorized multi-record actions show a count and confirmation. A user can choose the simpler view at any time. Remember the choice per user, company and workspace.
3. **Work and configuration.** Separate **Work** from **Configuration** in each module. Offer distinct actions to view settings, propose changes, apply a specific setting, and inspect its history. Show the company, scope and owner of each change. Keep read-only settings legible. Where the user can see a setting but cannot change it, explain which responsibility is required. Omit inaccessible data, names and counts entirely.
4. **Page editor.** The default edit target is **My page**. With team authoring access, offer **Propose a team layout** as a separate entry with the intended audience always visible. Change the primary action to **Submit for review**. Use **Reset to team default** for personal pages, with a preview of the result. Keep required native work blocks intact.
5. **Preview.** A reviewer can compare the current and proposed layout at desktop and phone widths, see changed widgets and affected audiences, and check a sample member's available controls. Use synthetic values and disabled actions. No impersonation token, live client data, hidden field names or mutations. A live preview of the actor's own data follows ordinary permissions.

### Three flows worth prototyping first

**Accountant handling a bank exception.** Open Banking from today's queue, compare statement and ledger side by side, save the filtered view and match permitted items. Show an explanation if posting requires a colleague. Losing reconciliation access while the panel is open must block submission and refresh the available actions.

**Consultant setting up a client.** An administrator selects a company, sponsor, end time and allowed tasks. The consultant sees a setup summary and the approved widget catalog. They use sample data to draft a receivables page, submit it and see the decision. An authorized internal reviewer can publish that exact version. The consultant never needs accounting module read access to mock up the page. A different assignment is required to inspect any real records.

**One person with two responsibilities.** An accountant also covering purchasing switches from Close to Supplier follow-ups. The pinned queues and columns change. The same server checks run in both workspaces. A purchasing assignment that expires today removes those destinations and cached results without disturbing the accountant's own work.

## How an administrator sets this up

| Place | Interaction | Guardrail |
| --- | --- | --- |
| Settings → Users → Access | Select membership, company, relationship, primary role, additional responsibilities and dates. Show sponsor and review date for external work | Show the before/after list of granted and removed actions, company scope, conflicts and earliest expiry before saving |
| Settings → Roles → Responsibilities | Start from an editable job template. Expand a duty such as bank reconciliation to inspect exact resources, actions, prerequisites and fields | Use existing roles for bundles. Save only reviewed differences. Preserve unrelated permissions, wildcards, metadata and explicit denies |
| Settings → Workspaces | Bind a published workspace to a company and role, choose landing page, navigation order and editable areas | Binding a workspace changes no permissions. Preview missing prerequisites before release |
| Member → Effective access | Inspect a specific member, company, module and action. Show the deciding role or denial, expiry and relevant field restrictions | Require scoped access-review rights. Offer a limited self-service explanation for the signed-in user |
| Team page → Review | Inspect revision, audience, required data sources and changes. Publish, return for edits or restore a previous version | Reviewers cannot approve their own submission in the pilot. Changing the content or audience invalidates the approval |

Define each responsibility as an existing role with a reviewed list of permissions. A reusable starter is a versioned suggestion. Cloning or updating a starter shows a diff and requires an authorized save. Never silently update a tenant's access when a product starter changes.

## Permission design

### Baseline before the pilot

- [Effective roles and duty conflicts](../../spacetimedb/src/core/permissions.rs) use a single active membership, an active primary role and active, unexpired additional assignments. [The policy engine](../../crates/policy-core/src/lib.rs) handles resource aliases, applicable module rules and explicit denials for ordinary users. Preserve its platform superuser semantics separately from tenant roles.
- [Member access](../../spacetimedb/src/core/access_lifecycle.rs) already provides an atomic edit with a revision check, delegated scope, conflict checks, audit and last-administrator protection. New additional roles written there use `expires_at: None`. The separate assignment operation supports expiry. Extend the atomic path so changing a title or role cannot turn temporary access into permanent access.
- The original [role editor](../../frontend/packages/ui/src/settings/role-management.tsx) reconstructed selections from [displayed resources](../../frontend/packages/ui/src/lib/rbac-defaults.ts). The pilot now applies reviewed deltas to the original grants, with tests for wildcards, duplicates and unknown values.
- The [module shell](../../frontend/web/app/(modules)/modules-shell.tsx) supplies the [finance-alpha discovery profile](../../frontend/packages/ui/src/lib/workspace-profile.ts). Keep release eligibility and first-organization admission separate from each user's workspace choices.
- The [web page host](../../frontend/web/lib/module-page-composition.tsx), [personal page API](../../api-server/src/routes/presentation/personal_pages.rs) and [native save](../../spacetimedb/src/presentation/personal_pages.rs) previously allowed personal layout saves with the host's read permission and applicable scope checks. Reusable widgets also require the widget and source checks. The pilot adds the independent edit grant at all three boundaries.

### Proposed capabilities

The new names below are proposed contract keys. Register them in the existing permission catalog, role editor, API and native checks. Use supported actions on distinct resources. Scope template actions to the specific company, module, page and permitted audience on the server. An organization-wide role alone cannot express that scope.

| Ability | Proposed check | Important boundary |
| --- | --- | --- |
| Open a page and follow a default | Existing `PersonalPageModule.permission_resource()` read plus applicable record and field checks | Use the [canonical mapping](../../crates/presentation-core/src/personal_page_layout.rs). Several pages share a parent resource |
| Save or reset a personal layout | Existing page checks plus new `personal_page:write` for the actor's own page | Gate UI, assistant actions, API and reducer together. Keep read and write separate |
| Add a saved widget or create a reusable one | Existing `dashboard_widget:read` and source permissions, plus `dashboard_widget:create` for creation | A personal layout editor cannot automatically create shared definitions. Validate allowed fields, filters, aggregates, drill-downs and exports |
| Inspect setup without records | New `workspace_catalog:read` for approved design metadata. Use a separate allowlisted projection for any setup-read summary | Never substitute broad `module:accounting:read` for a consultant's metadata access |
| Prepare a team page | New `workspace_template:read` and `workspace_template:write` with an authoring scope | Only draft or submit. Reference registered blocks and approved definitions. Sample data stays local to preview |
| Release or roll back a version | New `workspace_release:create` for an authorized reviewer of the submitted revision | Recheck author, audience, scope, prerequisites and revision at publication. Rollback creates a new audited release |
| Choose recipients and defaults | New `workspace_binding:write` for authorized audiences | Cannot assign roles or rewrite private layouts. An audience change requires a fresh review |
| Change ERP setup or execute transactions | Existing domain checks per operation, with explicit prerequisites, state and field checks | No blanket configuration switch. Retain tenant-admin rules for company, tax, country pack and fiscal setup in the accounting pilot |
| Grant rights | Existing membership, role, field permission and delegated administration commands | No workspace author, template or assistant can grant a privilege |

Treat viewing, exporting, creating, editing, posting, reconciling, reversing, approving and applying configuration as independent decisions. For example, `account_payment:write` is insufficient to post a payment. Evaluate `payment:post` and the operation's other prerequisites. Inventory any operations that currently share broader grants. Where separate enforcement is missing, keep the proposed narrower role unavailable until the server can enforce it.

### External access

- Bind each engagement to a named sponsor, one organization, one permitted company, approved responsibilities, start and end instants, and a reason. Require a reviewed renewal. Disallow wildcard roles, unrestricted memberships and role administration for this pilot. Use a minimal primary role with no continuing client-data rights.
- Existing additional role assignments are organization-scoped. Start with company-bound external memberships. Do not model two different company scopes using two ordinary additive roles. Broader deployments need company-aware authorization on every read, subscription, export, background job and command first.
- Enforce membership and engagement validity on the server, including active sessions, cached policy snapshots and native operations. End access at the exact expiry even if no cleanup job ran. Test direct grants, inherited module access and role promotions so expiry cannot leave a permanent path to the client.
- Permit simulated page design before offering live configuration access. Later setup proposals should show a typed change diff and pass through the existing domain-specific validation and authorized approval path. A layout release cannot apply a tax or ledger change.

## Workspace resolution and persistence

1. Resolve the authenticated actor, organization, company, current effective role IDs, policy revision and earliest expiry on the server. Reject missing or ambiguous authority. Never derive role priority from label text, array order, job title or the UI's synthetic effective-access role.
2. Intersect the release catalog with authorized destinations. Resolve only published bindings for eligible roles in that company. Choose a valid saved workspace choice first, then the primary-role default, then the highest-priority eligible additional-role default, then the company default and finally the existing module home. Reject equal-priority competing defaults at configuration time. Fall back safely if the chosen destination becomes unavailable.
3. Present one active workspace at a time. Other eligible workspaces remain switchable. Picking a workspace changes the arrangement and task focus only. A real restricted session, if introduced later, needs its own server policy.
4. Choose the active role template for the page, then company default, then the host's built-in layout. Apply a valid personal layout for that workspace. Keep existing personal layouts as the user's original page preference until they choose a workspace-specific change. A reset follows the current default. An empty array remains intentionally empty apart from required blocks.
5. Recheck every widget, field, action and linked record for the viewer. Preserve personal arrangements across template revisions. Offer **Compare changes** and **Use team layout**. Do not merge arrays by position or silently overwrite a user's layout. When a required component changes, repair it through the host's required-block rule.
6. On company switch, role changes, revocation or expiry, invalidate affected requests, subscriptions, previews, drafts and cached results. Re-evaluate the current route, search, assistant offers and editor controls. While authority is unknown, withhold protected content. Distinguish an unavailable policy service from a missing optional template.

### Records and interfaces to introduce

| Record | Purpose and constraints |
| --- | --- |
| Engagement | Membership ID, company, sponsor, relationship, validity interval, reason, active state and access revision. Bind temporary responsibilities to the existing assignment IDs |
| Workspace definition and immutable versions | Organization, company, stable workspace key, module/page IDs, approved navigation, page placements, required blocks, author and revision. Store inert references only |
| Review and release | Exact version, audience, reviewer, decision, release time, prior version and audit event. Store team defaults under company ownership so a departing author does not own the team's workspace |
| Audience binding | Company, real role ID or company default, published version, priority, effective dates and revision. Keep access rules out of the layout document |
| Personal preference | Actor, organization, company, workspace, module and page, chosen detail level, layout and base template revision. Extend the owner-scoped contract compatibly and preserve the original preference on migration |

Add a scoped read for the current user's eligible workspaces, defaults, permitted actions, policy revision and expiry. Add a separate, restricted explanation read for administrators. Use dedicated audited commands for draft, submission, review, release, binding and rollback. Require expected revisions, idempotent retries and exact readback. Keep the [owner-scoped snapshot store](../../spacetimedb/src/presentation/mod.rs) private. Keep general module publication disabled. Generate and pin shared contracts before enabling a new client.

Use one registry of existing page, tab, widget and operation identifiers. Reuse it for navigation, search, forms, page composition, assistant suggestions and administrative preview. Each entry declares required permissions, a safe fallback and its native owner. The server remains the final authority for every operation. Use the [session provider](../../frontend/web/app/providers.tsx) and [expiry refresh](../../frontend/web/lib/session-company-scope.ts) to keep the displayed decisions current.

## Delivery order

| Stage | Work | Exit condition |
| --- | --- | --- |
| 1 · Inventory and access preview | Map all 29 hosts to real page permissions, sources and sensitive commands. Trace Accounting and Reports end to end. Preserve unknown grants and wildcards in the role editor. Add a read-only effective access preview | A role opened and saved unchanged retains every grant. A proposed edit shows its exact impact, including denials, expiry and delegated scope |
| 2 · Separate view and edit | Add the personal save permission and scope-aware session decisions. Compare existing and proposed decisions without changing access. Let each tenant review migration impact before enforcement | A viewer can read an authorized page and cannot save or reset it through any path. An authorized editor can save and reopen the same page. Existing personal pages survive |
| 3 · Accountant pilot | Introduce Everyday and Power views, responsibility-based home, queue links, column presets and contextual configuration for Accounting and Reports | An accountant can move from an exception to its source, change the view and return without losing context. Switching detail levels changes no grants |
| 4 · TODO, consultant pilot | Extend atomic member editing with expiry and engagement controls. Add the metadata-only setup workspace and synthetic designer | An external consultant can inspect assigned setup and draft a page without live records. Expiry, revocation and wrong-company requests block reads and writes immediately |
| 5 · Shared defaults | Add reviewer workflow, publication, bindings, personal comparison and rollback | A second authorized person can publish one version to the intended audience. Other companies, roles and personal layouts remain unaffected |
| 6 · Module rollout | Apply the same registry to Sales and Purchasing, then operations, support and remaining hosts. Keep role-specific landing content with each module owner | Every registered host has a tested view-only case, permitted-edit case, denied-source case and safe fallback. Dedicated hosts and operational areas keep their native workflows |

**Migration policy.** Existing tenants keep their present personal editing behavior until the reviewed cutover. No automatic grant to every module reader. New shared configuration and publishing start disabled. Roll out contract, native checks and API before the UI. A UI rollback must retain server checks, previously saved pages and a working built-in home.

### Release evidence

- Run the same decision cases through the policy library, authenticated API, native commands and UI. Include explicit denies, inactive roles, expired additions, a missing primary role, conflicting duties, stale revisions and delegated administration. Verify denied commands leave state unchanged.
- Test each pilot identity in separate authenticated sessions. Check a deep link, search, export, assistant action, saved widget, field-restricted source, phone view and keyboard path. Neither a hidden button nor a synthetic preview proves server enforcement.
- Verify client A to client B isolation, end-of-engagement access, open-tab revocation, queued exports and stale cached counts. Record who changed access, what changed, the affected company, reason, expiry and revision.
- Measure time from sign-in to first useful action, time to configure a member, failed permission checks, repeated support requests and recovery after a template change. Compare against the current experience before expanding beyond the pilot.

**Pilot acceptance** · Demonstrate one company with a finance viewer, a bookkeeper and an accountant with temporary reconciliation responsibility. Show the same Accounting page, explain each difference and verify which commands the server accepts.
