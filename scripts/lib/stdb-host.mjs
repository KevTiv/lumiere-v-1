export function isLocalStdbHost(hostUrl) {
  try {
    const u = new URL(hostUrl.startsWith('http') ? hostUrl : `https://${hostUrl}`)
    const h = u.hostname.toLowerCase()
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
  } catch {
    return false
  }
}
