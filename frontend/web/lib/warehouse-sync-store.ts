/** Keep pending work separate from the replaceable offline reading cache. */
const databaseName = "lumiere-warehouse-journal"
const scopeFields = ["organizationId", "companyId", "actorIdentity", "deviceId"]

function openJournal(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Warehouse storage is unavailable on this device"))
      return
    }
    const request = indexedDB.open(databaseName, 1)
    let blocked = false
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore("settings")
      const intents = db.createObjectStore("intents", { keyPath: [...scopeFields, "idempotencyKey"] })
      intents.createIndex("scope", scopeFields)
    }
    request.onblocked = () => {
      blocked = true
      reject(new Error("Close other warehouse tabs before opening storage"))
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

/** Read and modify inside one transaction. A successful put alone is not a commit. */
export async function warehouseTransaction<R, T>(
  name: "settings" | "intents",
  mode: "readonly" | "readwrite",
  read: (store: IDBObjectStore) => IDBRequest<R>,
  update: (value: R, store: IDBObjectStore) => T,
): Promise<T> {
  const db = await openJournal()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode, { durability: "strict" })
      const store = tx.objectStore(name)
      let result: T
      let failure: unknown
      tx.oncomplete = () => resolve(result)
      tx.onabort = () =>
        reject(
          failure ??
            new Error("Warehouse storage failed. Check available space and retry.", { cause: tx.error }),
        )
      const request = read(store)
      request.onsuccess = () => {
        try {
          result = update(request.result, store)
        } catch (error) {
          failure = error
          tx.abort()
        }
      }
    })
  } finally {
    db.close()
  }
}
