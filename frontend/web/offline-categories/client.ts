import {
  openBrowserCategoryProjection,
  StorageBusyError,
  type BrowserCategoryProjection,
} from "../../packages/offline/src/browser";
import {
  connectCategoryTransport,
  ProjectionResetError,
  ProjectionUnavailableError,
} from "../../packages/offline/src/http-transport";
import type { ProductCategory } from "../../packages/offline/src/generated/product-category";
import {
  watchOfflineRevocation,
  OFFLINE_REVOCATION_KEY,
} from "../lib/offline-lifecycle";
import { OfflineGrantCache } from "./grant-cache";
import {
  OfflineGrantError,
  type OfflineGrantTrust,
  type OfflineGrantClaims,
} from "../../packages/offline/src/offline-grant";
import {
  scopeKey,
  type ProjectionScope,
  type ProjectionTransport,
} from "../../packages/offline/src/contracts";

declare const __WORKER_URL__: string;
declare const __WASM_URL__: string;
declare const __OFFLINE_GRANT_TRUST__: OfflineGrantTrust | null;
function openGrantCache(): OfflineGrantCache | null {
  try {
    // Access to localStorage itself can throw in restricted browser profiles.
    const storage = window.localStorage;
    storage.getItem(OFFLINE_REVOCATION_KEY);
    return new OfflineGrantCache(
      __OFFLINE_GRANT_TRUST__,
      location.origin,
      storage,
    );
  } catch {
    return null;
  }
}
const grants = openGrantCache();
let lease: Readonly<OfflineGrantClaims> | undefined;
let offlineTransport = false;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const cacheStatus =
  document.querySelector<HTMLParagraphElement>("#cache-status")!;
const search = document.querySelector<HTMLInputElement>("#search")!;
const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
const clear = document.querySelector<HTMLButtonElement>("#clear")!;
const table = document.querySelector<HTMLTableElement>("#table")!;
const body = document.querySelector<HTMLTableSectionElement>("#rows")!;
const freshness = document.querySelector<HTMLParagraphElement>("#freshness")!;
const count = document.querySelector<HTMLParagraphElement>("#count")!;
const scopeLabel = document.querySelector<HTMLParagraphElement>("#scope")!;
let projection: BrowserCategoryProjection | undefined;
let rows: ProductCategory[] = [];
let loaded = false;
let generation = 0;
let busy = false;
let closing = Promise.resolve();
let active: AbortController | undefined;
function marker() {
  try {
    return localStorage.getItem(OFFLINE_REVOCATION_KEY);
  } catch {
    return null;
  }
}
let admittedMarker = marker();

function render() {
  if (lease && grants) {
    try {
      grants.requireCurrent(lease);
    } catch {
      invalidate(
        "Offline access expired or changed. Reconnect to verify your session.",
        false,
      );
      return;
    }
  }
  body.replaceChildren();
  const visible = rows.filter((row) =>
    row.name.toLocaleLowerCase().includes(search.value.toLocaleLowerCase()),
  );
  for (const row of visible) {
    const tr = document.createElement("tr");
    for (const value of [
      row.name,
      row.id,
      row.parent_id ?? "—",
      String(row.sequence),
    ]) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.append(td);
    }
    body.append(tr);
  }
  table.hidden = !loaded;
  search.disabled = clear.disabled = !loaded;
  count.textContent = loaded
    ? `${visible.length} shown${rows.length === 200 ? " · limited to the first 200 saved categories" : ""}`
    : "";
}

/** Hide first, cancel in-flight replies, then clear/close only the scoped projection. */
function invalidate(message: string, erase = true, dropGrant = true) {
  generation++;
  active?.abort();
  const old = projection;
  projection = undefined;
  lease = undefined;
  if (dropGrant && grants) {
    try {
      grants.clear();
    } catch {
      /* Future offline admission will refuse unavailable storage. */
    }
  }
  loaded = false;
  rows = [];
  scopeLabel.textContent = "";
  freshness.textContent = "";
  search.value = "";
  render();
  status.textContent = message;
  if (old)
    closing = closing
      .then(async () => {
        try {
          if (erase) await old.clear();
        } finally {
          await old.close();
        }
      })
      .catch(() => {
        status.textContent =
          "Saved storage could not be cleared. Reconnect before reopening.";
      });
}

async function refreshRows(expected: number) {
  const current = projection;
  if (!current) return;
  const [saved, lastSyncedAt] = await Promise.all([
    current.repository.list(200),
    current.lastSyncedAt(),
  ]);
  if (generation !== expected || projection !== current) return;
  const details =
    lastSyncedAt === null
      ? ["Last sync time unavailable"]
      : [`Last sync ${new Date(lastSyncedAt).toLocaleString()}`];
  if (lease)
    details.push(
      `Offline access until ${new Date(lease.expiresAt * 1000).toLocaleString()}`,
    );
  freshness.textContent = details.join(" · ");
  rows = saved;
  loaded = true;
  render();
}

async function openView(
  scope: ProjectionScope,
  transport: ProjectionTransport,
  expected: number,
) {
  const opened = await openBrowserCategoryProjection({
    scope,
    transport,
    wasmUrl: __WASM_URL__,
    workerUrl: new URL(__WORKER_URL__, location.origin),
  });
  if (generation !== expected) {
    try {
      await opened.clear();
    } finally {
      await opened.close();
    }
    return;
  }
  projection = opened;
  admittedMarker = marker();
  scopeLabel.textContent = `Organization ${opened.scope.organizationId} · Company ${opened.scope.companyId ?? "all authorized companies"}`;
}

async function admitOffline(expected: number, companyId?: string) {
  if (!grants) throw new OfflineGrantError();
  const saved = await grants.load(companyId);
  if (generation !== expected) return;
  if (projection && scopeKey(projection.scope) !== scopeKey(saved.scope))
    throw new OfflineGrantError();
  lease = saved;
  if (!projection) {
    // A signed lease grants local reads only. Replay remains blocked until live discovery.
    const unavailable = async (): Promise<never> => {
      throw new ProjectionUnavailableError();
    };
    await openView(
      saved.scope,
      { snapshot: unavailable, pull: unavailable },
      expected,
    );
  }
  if (generation !== expected || !projection) return;
  const checkpoint = await projection.checkpoint();
  if (generation !== expected) return;
  if (checkpoint === null) {
    invalidate("No saved categories. Reconnect to download them.", false);
    return;
  }
  await refreshRows(expected);
  if (generation === expected)
    status.textContent = "Offline access verified. Showing saved categories.";
}

async function connect() {
  if (busy || !grants) return;
  busy = true;
  refresh.disabled = true;
  const expected = generation;
  active = new AbortController();
  const signal = active.signal;
  let synchronizing = false;
  const companyId =
    new URL(location.href).searchParams.get("companyId") ?? undefined;
  status.textContent = "Verifying your session…";
  try {
    await closing;
    // A URL company is selection intent only. The server supplies the entire trusted scope.
    const connection = await connectCategoryTransport(
      { apiUrl: new URL("/api", location.origin).href, companyId },
      signal,
    );
    if (generation !== expected) return;
    if (
      projection &&
      JSON.stringify(projection.scope) !== JSON.stringify(connection.scope)
    ) {
      invalidate("Your session or company changed. Reconnect to continue.");
      return;
    }
    if (projection && !navigator.onLine) throw new ProjectionUnavailableError();
    // A cold-start offline transport is never reused for network replay.
    if (projection && offlineTransport) {
      const old = projection;
      projection = undefined;
      lease = undefined;
      loaded = false;
      rows = [];
      freshness.textContent = "";
      render();
      await old.close();
      if (generation !== expected) return;
    }
    offlineTransport = false;
    // Only the exclusive SQLite owner may replace the active tab's signed lease.
    if (!projection) {
      await openView(connection.scope, connection.transport, expected);
      if (generation !== expected) return;
    }
    if (grants.trust) {
      try {
        const signed = await connection.grant(signal);
        if (generation !== expected) return;
        lease = await grants.save(signed, connection.scope);
        if (generation !== expected) {
          grants.clear();
          return;
        }
      } catch (error) {
        if (error instanceof ProjectionResetError) throw error;
        lease = undefined;
        try {
          grants.clear();
        } catch {
          /* Fail closed for future offline admission. */
        }
      }
    }
    let result;
    // Bound a refresh to 20 pages; never spin indefinitely on a busy changefeed.
    for (let page = 0; page < 20; page++) {
      if (generation !== expected || !projection) return;
      synchronizing = true;
      result = await projection.sync(signal);
      synchronizing = false;
      if (!result.hasMore) break;
    }
    await refreshRows(expected);
    if (generation === expected)
      status.textContent = result?.hasMore
        ? "More changes are available. Refresh to continue."
        : "Saved categories are up to date.";
  } catch (error) {
    if (generation !== expected) return;
    if (error instanceof StorageBusyError) {
      storageBusy();
    } else if (error instanceof ProjectionResetError) {
      // SyncEngine has already cleared its scope before returning an access reset.
      invalidate(
        "Access changed. Reconnect to verify your session.",
        !synchronizing,
      );
    } else if (error instanceof ProjectionUnavailableError && grants.trust) {
      try {
        await admitOffline(expected, companyId);
        offlineTransport = true;
      } catch (reason) {
        if (generation !== expected) return;
        if (reason instanceof StorageBusyError) storageBusy();
        else
          invalidate(
            "Offline access is unavailable or expired. Reconnect to verify your session.",
            false,
          );
      }
    } else if (projection) {
      if (!loaded) {
        invalidate(
          "Download incomplete. Check your connection and storage, then reconnect.",
          false,
        );
        return;
      }
      if (grants.trust && !lease) {
        invalidate(
          "Connection unavailable. Reconnect to verify access before viewing saved categories.",
          false,
        );
        return;
      }
      status.textContent =
        "Connection unavailable. Showing saved categories from this verified session.";
    } else {
      status.textContent = navigator.onLine
        ? "Unable to open saved categories. Check your access and browser storage, then reconnect."
        : "Reconnect to verify your session before viewing saved categories.";
    }
  } finally {
    busy = false;
    refresh.disabled = false;
    active = undefined;
  }
}

function storageBusy() {
  // A second tab must not revoke the active reader or erase its grant.
  invalidate(
    "Saved categories are open in another tab. Close it and reconnect here.",
    false,
    false,
  );
}

if (grants)
  watchOfflineRevocation(() =>
    invalidate("Session or company changed. Reconnect to verify your access."),
  );
search.addEventListener("input", render);
refresh.addEventListener("click", () => void connect());
clear.addEventListener("click", () =>
  invalidate("Saved categories cleared. Reconnect to download them again."),
);
window.addEventListener("online", () => void connect());
window.addEventListener("offline", () => {
  if (projection && grants?.trust) {
    if (lease) render();
    else
      invalidate(
        "Reconnect to obtain offline access before viewing saved categories.",
        false,
      );
  } else if (projection)
    status.textContent =
      "Offline. Showing saved categories from this verified session.";
});
window.addEventListener("focus", () => {
  render();
  if (marker() !== admittedMarker)
    invalidate("Session changed. Reconnect to verify your access.");
  else if (navigator.onLine) void connect();
});
window.addEventListener("pagehide", () =>
  invalidate("Reconnect to verify your session.", false, false),
);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) void connect();
});
setInterval(() => {
  if (lease && grants) {
    try {
      grants.requireCurrent(lease);
    } catch {
      invalidate(
        "Offline access expired or changed. Reconnect to verify your session.",
        false,
      );
    }
  }
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) render();
});
setInterval(() => {
  if (navigator.onLine && !document.hidden && projection) void connect();
}, 60_000);

async function prepareOfflineShell() {
  if (!("serviceWorker" in navigator)) {
    cacheStatus.textContent = "Offline startup is unavailable in this browser.";
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register(
      "/offline/categories/sw.js",
      { scope: "/offline/categories/", updateViaCache: "none" },
    );
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Offline install timed out")),
          10_000,
        );
      }),
    ]).finally(() => clearTimeout(timeout));
    cacheStatus.textContent = ready.active
      ? grants?.trust
        ? "Offline startup ready. A valid grant is required to reopen without a connection."
        : "Offline startup ready. A new session needs a connection to verify access."
      : "Preparing offline startup…";
    if (registration.waiting)
      cacheStatus.textContent =
        "An update is ready. Close category tabs and reopen to install it.";
    registration.addEventListener("updatefound", () => {
      registration.installing?.addEventListener("statechange", () => {
        if (registration.waiting)
          cacheStatus.textContent =
            "An update is ready. Close category tabs and reopen to install it.";
      });
    });
  } catch {
    cacheStatus.textContent =
      "Offline startup is unavailable. Reconnect to prepare it.";
  }
}
if (grants) {
  void prepareOfflineShell();
  void connect();
} else {
  refresh.disabled = true;
  status.textContent =
    "Browser storage is blocked. Allow site storage and reload, or return to inventory.";
  cacheStatus.textContent = "Offline startup is unavailable.";
}
