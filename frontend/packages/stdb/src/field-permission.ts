import type { FieldPermissionLike } from './field-policy'

/** STDB actions arrive as strings or a unit enum keyed by the action. */
export function fieldPermissionActionLabel(action: FieldPermissionLike['action']): string {
  if (typeof action === 'string') return action.toLowerCase()
  if (action && typeof action === 'object') {
    const key = Object.keys(action)[0]
    if (key) return key.toLowerCase()
  }
  return ''
}
