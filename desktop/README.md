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

The production configuration uses the Lumiere gateway and its public WorkOS client ID. For development, configure `LUMIERE_API_ORIGIN` and `LUMIERE_WORKOS_CLIENT_ID` together for the target deployment. The desktop uses WorkOS device authorization. The user compares the code shown in the app with the system browser and confirms there. The app establishes the Lumiere session only after authenticated scope checks against the gateway. [WorkOS device authorization](https://workos.com/docs/authkit/cli-auth)

## Workspace builders

| Builder | Responsibility |
|---|---|
| [PageBuilder](src/ui/page.rs) | Workspace navigation, company context, page actions and a scrollable content area. |
| [ViewBuilder and DetailBuilder](src/ui/view.rs) | Typed list columns, row selection and keyboard activation, empty and error states, and record fields. |
| [FormBuilder](src/ui/form.rs) | Field descriptors, editable text, date and decimal validation, choice controls and field errors. |
| [ModalViewBuilder](src/ui/modal.rs) | Modal layout, primary and secondary actions, keyboard focus order, Escape and focus return. |

Accounting uses these builders for the General Ledger, date and period filters, and source journal entries with related lines. The client preserves decimal text and large identifiers and uses authorized account and currency labels where available. The list paginates locally over the bounded company snapshot. When available, native realtime notices trigger a scoped refresh.

Expenses uses the same workspace, table, detail and modal components. The current create form supports Standard out-of-pocket expenses without a receipt. Closing a modified form keeps an editable draft in the running session. Submitting writes an immutable local checkpoint before dispatch. A successful response is confirmed through the exact expense readback. A subsequent launch can check the original request and, if the check finds no saved record, explicitly retry with the same request ID.

## Session and data

- The WorkOS client polls at the provider's interval, backs off on transient failures and stops at expiration. It exchanges refresh credentials as a public client.
- The HTTP client resolves the authenticated organization, role and eligible company list. Scoped responses carry the session generation so a window can discard results after company switch, session replacement or sign-out.
- The credentials crate uses the OS credential store. Access tokens stay in process memory. The app can show a temporary session when persistent credentials are unavailable.
- The native realtime endpoint uses the same server-side session, placement, resource and company checks as the browser subscription path. The Rust client has a scoped invalidation feed with reconnect and expiration handling. The ledger subscribes while Accounting is open and supports manual refresh when the feed is unavailable. Deployed realtime requires the candidate API.

The [endpoint map](endpoint-map.md) records the first ledger and expense workflows, including the web-owned behavior the desktop will need to reproduce.

## Verification scope

All 21 server realtime tests passed, including native bearer admission and browser Origin enforcement. Reproduce from the repository root with `bash scripts/prepare-vendored-contracts-rust.sh`, then `cargo test --locked -p api-server --lib realtime::`.

The locked desktop workspace passed 33 tests on Rust 1.99.1. The Linux native fixture run opened the ledger, filtered by reference, and opened the exact source journal. It switched to Expenses, reopened a hidden draft with its values intact, and submitted it once. The fixture returned HTTP 502 after saving. The app confirmed success from scoped, exact record readback. The foundation sign-in window rendered under X11 and Openbox with software Vulkan and exited cleanly on Alt+F4. [Linux sign-in capture](../docs/evidence/gpui-desktop-foundation/linux-sign-in.png)

Local tests use synthetic credentials and fixtures. A Linux Secret Service smoke test restored a synthetic refresh token across GNOME Keyring restarts, confirmed isolation from other account and environment slots, and verified deletion after another restart. Production proof requires a device sign-in with an admitted alpha account, a company-scoped ledger read, an authorized subscription against the updated API, and a standard expense saved in an authorized test company and read back on web. Receipt capture, additional expense variants and the other inventory workflows remain open. Release qualification covers the supported OS matrix, assistive technology, invitations, deep links, expiry, revoked access, company switching and cross-client record readback.
