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

## Session and data

- The WorkOS client polls at the provider's interval, backs off on transient failures and stops at expiration. It exchanges refresh credentials as a public client.
- The HTTP client resolves the authenticated organization, role and eligible company list. Scoped responses carry the session generation so a window can discard results after company switch, session replacement or sign-out.
- The credentials crate uses the OS credential store. Access tokens stay in process memory. The app can show a temporary session when persistent credentials are unavailable.
- The native realtime endpoint uses the same server-side session, placement, resource and company checks as the browser subscription path. The Rust client has a scoped invalidation feed with reconnect and expiration handling. The window reads the ledger sample on demand. A deployed native realtime feed requires the candidate API and connection to the ledger view.

The [endpoint map](endpoint-map.md) records the first ledger and expense workflows, including the web-owned behavior the desktop will need to reproduce.

## Verification scope

All 21 server realtime tests passed, including native bearer admission and browser Origin enforcement. Reproduce from the repository root with `bash scripts/prepare-vendored-contracts-rust.sh`, then `cargo test --locked -p api-server --lib realtime::`.

The locked desktop workspace passed 17 tests on Rust 1.99.1. Four cover WorkOS device polling, refresh and logout URL construction. Nine exercise the HTTP and WebSocket clients with a local server. Four cover credential storage scope and errors. The 960 × 680 GPUI sign-in window rendered under X11 and Openbox with software Vulkan, showed keyboard focus and exited cleanly on Alt+F4. [Linux sign-in capture](../docs/evidence/gpui-desktop-foundation/linux-sign-in.png)

Local tests use synthetic credentials and fixtures. A Linux Secret Service smoke test restored a synthetic refresh token across GNOME Keyring restarts, confirmed isolation from other account and environment slots, and verified deletion after another restart. Production proof requires a device sign-in with an admitted alpha account, a company-scoped ledger read and an authorized subscription against the updated API. Release qualification covers the supported OS matrix, assistive technology, invitations, deep links, expiry, revoked access, company switching and cross-client record readback.
