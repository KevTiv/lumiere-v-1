# Lumiere desktop (prototype)

A [Tauri 2](https://v2.tauri.app) shell that opens the hosted ERP web app in a desktop window. It contains no ERP
screens: `shell/` holds only the start page, which checks the connection and offers a retry.

It is a separate Cargo workspace and is not a pnpm package, so server builds and CI don't need WebView libraries.

## Run it

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), start the web app
(`pnpm --dir frontend web`), then:

```bash
cd frontend/desktop/src-tauri
cargo run
```

## Settings

Each setting is read from the environment when the app starts, then from its value at build time.

| Variable | Default | Purpose |
| --- | --- | --- |
| `LUMIERE_DESKTOP_URL` | `http://localhost:3000` | Address of the ERP. Must be HTTPS unless it is on this machine. |
| `LUMIERE_DESKTOP_SIGN_IN_ORIGINS` | none | Comma-separated origins of hosted sign-in pages that may load in the app. |

## Build an installer

Set the address at build time, or the installed app will look for the ERP on `localhost`:

```bash
cargo install tauri-cli --version '^2' --locked
cd frontend/desktop
LUMIERE_DESKTOP_URL=https://erp.example.com cargo tauri build
```

Tauri builds for the system it runs on. Installers are not signed yet.

## What the hosted app can do

- **Commands:** pages on the ERP origin can call `desktop_info` (app version and operating system) and nothing else.
  Sign-in pages can call nothing. New commands must be listed in both `src-tauri/build.rs` and the `hosted-erp`
  capability in `src-tauri/src/main.rs`.
- **Links:** ERP links that open a new tab open a new app window. Other sites, `mailto:` and `tel:` open in the
  system browser or mail client. `file:` and other schemes are blocked. See `src-tauri/src/navigation.rs`.
- **Downloads:** files go to the Downloads folder (the home folder on Linux systems that have none configured) and are
  then shown in the file manager.

## Not done yet

- **Single sign-on:** some providers, including Google, refuse to sign in inside an embedded WebView. WorkOS
  sign-in needs a system-browser flow that returns to the app.
- **Local file access:** Agent DF in `docs/plans/ai-unified-execution-capabilities-subagent-plan.md`.
- **Offline data:** the native SQLite adapter in `docs/plans/offline-changeset-sync.md`.
- Code signing, automatic updates, CI builds and translation of the start page.
