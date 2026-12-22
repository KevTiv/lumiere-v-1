# Lumiere Desktop

The GPUI workspace implements the native client foundation from the Finance Alpha parity plan. It uses the web release at `42913d3` (#507) as its reference for account admission, company scope and ERP operations. The first verification target is Linux x86_64. The supported customer OS matrix is a release decision. [Parity plan](../docs/plans/gpui-desktop-alpha-parity.md)

## Build and run

The desktop has its own Cargo workspace and lockfile. Install the system dependencies for your platform and use a Rust toolchain compatible with the lockfile. The first build uses GPUI 0.2.2 and Rust 1.99.1. Linux needs a working desktop display, a Vulkan driver, and the XCB, XKB, Wayland, Fontconfig and FreeType development libraries. On Debian, the development packages are `libxcb1-dev`, `libxkbcommon-dev`, `libxkbcommon-x11-dev`, `libwayland-dev`, `libfontconfig-dev` and `libfreetype-dev`. Persistent sign-in uses the desktop session’s Secret Service. [GPUI dependencies](https://docs.rs/crate/gpui/0.2.2/source/README.md)

From the desktop workspace with Rust 1.99.1 installed:

```sh
cd desktop
cargo build --locked
cargo test --locked --workspace
cargo run --locked
```

The production configuration uses the Lumiere gateway and its public WorkOS client ID. For development, configure `LUMIERE_API_ORIGIN` and `LUMIERE_WORKOS_CLIENT_ID` together for the target deployment. Set `LUMIERE_WEB_ORIGIN` for pasted links if that deployment serves the web app on another host. The desktop uses WorkOS device authorization. The user compares the code shown in the app with the system browser and confirms there. The app establishes the Lumiere session only after authenticated scope checks against the gateway. [WorkOS device authorization](https://workos.com/docs/authkit/cli-auth)

## Workspace builders

| Builder | Responsibility |
|---|---|
| [PageBuilder](src/ui/page.rs) | Workspace navigation, company context, page actions and a scrollable content area. |
| [ViewBuilder and DetailBuilder](src/ui/view.rs) | Typed list columns, row selection and keyboard activation, empty and error states, and record fields. |
| [FormBuilder](src/ui/form.rs) | Field descriptors, editable text, date and decimal validation, choice controls and field errors. |
| [ModalViewBuilder](src/ui/modal.rs) | Modal layout, primary and secondary actions, keyboard focus order, Escape and focus return. |

Accounting uses these builders for the General Ledger, date and period filters, and source journal entries with related lines. The client preserves decimal text and large identifiers and uses authorized account and currency labels where available. The list paginates locally over the bounded company snapshot. When available, native realtime notices trigger a scoped refresh.

Expenses uses the same workspace, table, detail and modal components for Standard out-of-pocket expenses with an optional receipt. The system picker accepts PDF, PNG, JPEG and WebP. The client checkpoints the request and its upload progress without persisting the selected path or bytes. After a restart, it can check the original request and resume an incomplete upload with the same file. A successful save requires exact expense and receipt readback. Expense Reports opens existing company reports and supports authorized submission, approval, and refusal. It distinguishes a verified queued approval from a completed decision and can check saved operations after relaunch. Linked expense lines require the updated API's related-line projection.

Approvals lists the company Finance Work Board and opens exact assignments. The available actions follow the active principal and server eligibility. Claim, approve, reject, complete and comment use a saved checkpoint and authoritative confirmation. The review shows workflow revisions and prompts for required reasons. It links supported source records through the active company's record views.

Products, CRM Contacts, Sales Orders, Purchasing Orders, Fleet, Subscriptions, Stock Transfers and Warehouse Locations share a searchable record list and exact detail flow. Purchasing can create a draft order from authorized vendor, price list and payment-term choices. Check or retry an interrupted creation with its existing operation key. Accounting displays customer invoices, vendor bills and payments, including authorized allocation rows. Data import shows exact job diagnostics and saved assessments. Documents previews authorized text, CSV, JSON, supported images and structured Office content, and saves verified current or historical files through the system save dialog. Use **Open record link** to paste supported links from the active Lumiere environment and company.

## Session and data

- The WorkOS client polls at the provider's interval, backs off on transient failures and stops at expiration. It exchanges refresh credentials as a public client.
- The HTTP client resolves the authenticated organization, role and eligible company list. Scoped responses carry the session generation so a window can discard results after company switch, session replacement or sign-out.
- The credentials crate uses the OS credential store. Access tokens stay in process memory. The app can show a temporary session when persistent credentials are unavailable.
- The native realtime endpoint uses the same server-side session, placement, resource and company checks as the browser subscription path. The Rust client has a scoped invalidation feed with reconnect and expiration handling. The ledger subscribes while Accounting is open and supports manual refresh when the feed is unavailable. Deployed realtime requires the candidate API.

The [endpoint map](endpoint-map.md) records the first ledger and expense workflows, including the web-owned behavior the desktop will need to reproduce.

## Verification scope

All 21 server realtime tests passed, including native bearer admission and browser Origin enforcement. Reproduce from the repository root with `bash scripts/prepare-vendored-contracts-rust.sh`, then `cargo test --locked -p api-server --lib realtime::`.

The locked desktop workspace passed 97 tests on Rust 1.99.1. Linux fixtures exercised the exact ledger journal, retained expense drafts, interrupted receipt uploads, saved approval and expense report outcomes, and company-scoped Sales and Payments links. The Documents fixture opened historical text, DOCX paragraphs and tables, and an exact XLSX version with worksheet navigation. The Data import fixture opened saved assessments and paged through masked job diagnostics. A keyed purchase order transport test confirmed the saved order after a lost response. [Linux sign-in capture](../docs/evidence/gpui-desktop-foundation/linux-sign-in.png)

Local tests use synthetic credentials and fixtures. A Linux Secret Service smoke test restored a synthetic refresh token across GNOME Keyring restarts, confirmed isolation from other account and environment slots, and verified deletion after another restart. The 1:1 release still requires paired-client qualification with an admitted Alpha account and an authorized test company, plus the outstanding workflows in the [parity plan](../docs/plans/gpui-desktop-alpha-parity.md). These include expense report creation from selected lines, expense posting and reimbursement, other expense variants, accounting and order mutations, document editing and PDF preview, import assessment creation and confirmation, report workflows, remaining workspaces, installer and OS support, and accessibility and localization qualification.
