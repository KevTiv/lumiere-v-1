// stock_move.state is a string in the pinned schema, unlike production and workorder enums.
export function stockMoveIsDone(move: {
  readonly state?: unknown
  readonly isDone?: unknown
  readonly is_done?: unknown
}): boolean {
  return typeof move.state === "string" && move.state.toLowerCase() === "done"
    && (move.isDone ?? move.is_done) !== false
}
