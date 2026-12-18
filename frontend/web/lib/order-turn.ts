// Store only the UUID of an unresolved turn. A new copy of the same request
// in this tab reuses the original UUID until the gateway returns a receipt.
export async function orderTurn(
  scope: string, query: string, turnId: string, recoverOnly: boolean,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([scope, query])))
  const key = "lumiere:pending-order:" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
  const pending = storage.getItem(key)
  // A retry from an earlier transcript must not claim a later turn.
  const id = recoverOnly ? turnId : pending ?? turnId
  if (!recoverOnly && !pending) storage.setItem(key, id)
  return {
    id,
    pending: pending === id,
    finish() {
      if (storage.getItem(key) === id) storage.removeItem(key)
    },
  }
}
