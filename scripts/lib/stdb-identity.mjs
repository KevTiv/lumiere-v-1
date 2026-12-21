export function normalizeIdentity(value) {
  if (Array.isArray(value) && value.length === 1) return normalizeIdentity(value[0])
  if (typeof value === 'string') {
    const normalized = value.replace(/^0x/iu, '').toLowerCase()
    return /^[0-9a-f]{64}$/u.test(normalized) ? normalized : ''
  }
  if (value && typeof value === 'object' && '__identity__' in value) {
    return normalizeIdentity(value.__identity__)
  }
  return ''
}

export function elementName(element) {
  const name = element?.name
  return name && typeof name === 'object' && typeof name.some === 'string' ? name.some : ''
}

export function unwrapSats(value) {
  if (Array.isArray(value) && value.length === 2 && value[0] === 0) return unwrapSats(value[1])
  if (Array.isArray(value) && value.length === 1 && value[0] === 1) return undefined
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if ('some' in value) return unwrapSats(value.some)
    if ('none' in value) return undefined
  }
  return value
}
