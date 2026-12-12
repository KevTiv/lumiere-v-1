import { parseStrictU64 } from "@lumiere/erp-shared/u64"

type Move = {
  readonly id?: unknown
  readonly organizationId?: unknown
  readonly companyId?: unknown
  readonly productionId?: unknown
}

type Order = {
  readonly id?: unknown
  readonly organizationId?: unknown
  readonly companyId?: unknown
  readonly moveRawIds?: readonly unknown[]
  readonly moveFinishedIds?: readonly unknown[]
  readonly moveRawCount?: unknown
  readonly moveFinishedCount?: unknown
}

export function readManufacturingStockMoves<Row extends Move>(
  order: Order,
  moves: readonly Row[],
  organizationId: bigint,
  companyId: bigint,
) {
  const productionId = parseStrictU64(order.id)
  if (productionId == null || productionId === 0n ||
      parseStrictU64(order.organizationId) !== organizationId ||
      parseStrictU64(order.companyId) !== companyId) {
    return { status: "unavailable" } as const
  }

  const ownedMoves = new Map<bigint, Row[]>()
  for (const move of moves) {
    if (parseStrictU64(move.organizationId) !== organizationId ||
        parseStrictU64(move.companyId) !== companyId ||
        parseStrictU64(move.productionId) !== productionId) continue
    const id = parseStrictU64(move.id)
    if (id == null || id === 0n) continue
    const matches = ownedMoves.get(id) ?? []
    matches.push(move)
    ownedMoves.set(id, matches)
  }

  const seen = new Set<bigint>()
  const rows: { id: string; kind: "material" | "output"; move: Row }[] = []
  const relations = [
    { ids: order.moveRawIds, count: order.moveRawCount, kind: "material" },
    { ids: order.moveFinishedIds, count: order.moveFinishedCount, kind: "output" },
  ] as const

  for (const { ids, count, kind } of relations) {
    if (!Array.isArray(ids) || parseStrictU64(count) !== BigInt(ids.length)) return { status: "unavailable" } as const
    for (const rawId of ids) {
      const id = parseStrictU64(rawId)
      if (id == null || id === 0n || seen.has(id)) return { status: "unavailable" } as const
      const matches = ownedMoves.get(id)
      if (matches?.length !== 1) return { status: "unavailable" } as const
      seen.add(id)
      rows.push({ id: id.toString(), kind, move: matches[0]! })
    }
  }
  return { status: "ready", rows } as const
}
