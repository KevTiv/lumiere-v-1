export function farmOperationsAccess({
  companyReady,
  companyId,
  permissionsReady,
  canRead,
}: {
  companyReady: boolean
  companyId: number | null | undefined
  permissionsReady: boolean
  canRead: boolean
}) {
  if (!companyReady || !permissionsReady) return "loading"
  if (!companyId || !Number.isSafeInteger(companyId) || companyId <= 0) return "no-company"
  return canRead ? "enabled" : "denied"
}
