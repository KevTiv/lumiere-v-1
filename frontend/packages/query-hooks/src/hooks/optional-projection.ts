/** HTTP reads may contain decoded scalars or a SATS Option wrapper.
 * Preserve malformed objects so they cannot masquerade as absent evidence. */
export function optionalProjection(value: unknown): unknown {
  if (value == null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1)
    return value
  if ("none" in value || "None" in value) {
    const tag = "none" in value ? value.none : value.None
    return tag == null || (Array.isArray(tag) && tag.length === 0) ? undefined : value
  }
  if ("some" in value || "Some" in value) {
    const tag = "some" in value ? value.some : value.Some
    const scalar = Array.isArray(tag) && tag.length === 1 ? tag[0] : tag
    return scalar ?? value
  }
  return value
}
