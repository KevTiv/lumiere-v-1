/** A reviewed command may have committed even if the response was lost.
 * Never repeat the write here. Only the authoritative effect confirms it. */
export async function advanceReviewedStep<T>({
  read, check, write, verified,
}: {
  read: () => Promise<T>
  check: (current: T) => void
  write: (current: T) => Promise<void>
  verified: (before: T, after: T) => boolean
}): Promise<T> {
  const before = await read()
  check(before)
  let failure: unknown
  try { await write(before) } catch (error) { failure = error }
  const after = await read()
  if (!verified(before, after)) {
    throw failure ?? new Error("The change is unconfirmed. Check pending approvals and refresh before retrying.")
  }
  return after
}
