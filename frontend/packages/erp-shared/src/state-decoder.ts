type StateResult<Id extends string> = { kind: "known"; id: Id } | { kind: "unknown" }

function isRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

/** SDK tags and HTTP SATS unit variants only. A payload or a second key is not a state. */
function wireTag(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (!isRecord(value)) return undefined
  const keys = Reflect.ownKeys(value)
  if (keys.length !== 1 || typeof keys[0] !== "string") return undefined
  const key = keys[0]
  const payload: unknown = Object.getOwnPropertyDescriptor(value, key)?.value
  if (key === "tag") return typeof payload === "string" ? payload : undefined
  if (Array.isArray(payload)) return payload.length === 0 ? key : undefined
  return isRecord(payload) && Reflect.ownKeys(payload).length === 0 ? key : undefined
}

/** Index exact SDK, SATS, snake_case and compact read-model forms once per field. */
export function defineStateDomain<const Field extends string, const Ids extends readonly string[]>(domain: {
  field: Field
  ids: Ids
  aliases?: Readonly<Record<string, Ids[number]>>
}) {
  const { field, ids, aliases = {} } = domain
  type Id = Ids[number]
  const byTag = new Map<string, Id>()
  const register = (name: string, id: Id) => {
    const camel = name[0].toLowerCase() + name.slice(1)
    const snake = camel.replace(/[A-Z]/g, (letter) => "_" + letter.toLowerCase())
    for (const tag of [name, camel, snake, name.toLowerCase()]) {
      const existing = byTag.get(tag)
      if (existing !== undefined && existing !== id) {
        throw new Error(`Ambiguous wire tag ${tag} for ${field}`)
      }
      byTag.set(tag, id)
    }
  }
  for (const id of ids) register(id, id)
  for (const [alias, id] of Object.entries(aliases)) register(alias, id)

  function canonicalId(value: unknown): Id | undefined {
    const tag = wireTag(value)
    return tag === undefined ? undefined : byTag.get(tag)
  }

  return Object.freeze({
    field,
    ids: Object.freeze(ids),
    /** Accept only an exact registered ID from a controlled choice. */
    isId(value: unknown): value is Id {
      return typeof value === "string" && byTag.get(value) === value
    },
    /** Decode supported read models, returning undefined for unavailable or invalid data. */
    id: canonicalId,
    decode(value: unknown): StateResult<Id> {
      const id = canonicalId(value)
      return id === undefined ? { kind: "unknown" } : { kind: "known", id }
    },
  })
}
