import { notFound, redirect } from 'next/navigation'
import { getBrowserStdbSession } from '@/lib/browser-session'
import { resolveApiServerBaseUrl } from '@/lib/api-server-forward'
import { canInspectDemo } from '@/lib/demo-access-policy'
import { DemoReadinessView, type DemoReadinessCheck, type DemoReadinessResult } from './demo-readiness-view'

export const dynamic = 'force-dynamic'

const modules = [
  ['CRM', '/crm', ['contacts', 'leads', 'opportunities']],
  ['Sales', '/sales', ['sale-orders', 'sale-order-lines']],
  ['Purchasing', '/purchasing', ['purchase-orders', 'purchase-order-lines']],
  ['Inventory / WMS', '/inventory', ['products', 'warehouses', 'stock-quants']],
  ['Manufacturing', '/manufacturing', ['mrp-boms', 'mrp-productions', 'mrp-workorders']],
  ['Accounting', '/accounting', ['account-accounts', 'account-journals', 'account-moves']],
  ['HR / Payroll', '/hr', ['employees', 'contracts', 'payslips']],
  ['Projects / Tasks', '/projects', ['projects', 'tasks', 'timesheets']],
  ['Expenses', '/expenses', ['expenses', 'expense-sheets']],
  ['Reports', '/reports', ['financial-reports', 'saved-reports']],
  ['Documents', '/documents', ['documents', 'knowledge-articles']],
  ['Approvals / Workflows', '/workflows', ['workflows', 'workflow-human-tasks-inbox']],
  ['Forms / Imports', '/settings', ['form-configs', 'import-jobs']],
  ['Settings / Auth', '/settings', ['roles', 'companies']],
  ['Helpdesk', '/helpdesk', ['helpdesk-tickets']],
  ['Fleet', '/fleet', ['fleet-vehicles']],
  ['POS', '/pos', ['pos-configs']],
  ['Subscriptions', '/subscriptions', ['subscription-plans']],
] as const

export default async function DemoReadinessPage() {
  const session = await getBrowserStdbSession()
  if (!session) redirect('/sign-in?callbackUrl=%2Fdemo-readiness')
  if (!canInspectDemo(process.env.LUMIERE_DEMO_ORGANIZATION_ID, session.organizationId, session.fieldAccess?.roleName)) notFound()
  const base = resolveApiServerBaseUrl()
  if (!base) throw new Error('Demo diagnostics require the configured API server')

  const checks: DemoReadinessCheck[] = []
  // Bounded concurrency: at most three tenant-authorized reads at once.
  for (const [name, href, resources] of modules) {
    const results = await Promise.all(resources.map(async (resource): Promise<DemoReadinessResult> => {
      try {
        const response = await fetch(`${base}/v1/query/${resource}`, {
          headers: { Authorization: `Bearer ${session.stdbToken}` },
          cache: 'no-store', signal: AbortSignal.timeout(10000),
        })
        if (!response.ok) return { resource, kind: 'httpError', status: response.status, ready: false }
        const body: unknown = await response.json()
        const rows = body && typeof body === 'object' && 'data' in body ? body.data : undefined
        if (!Array.isArray(rows)) return { resource, kind: 'unexpected', ready: false }
        return rows.length
          ? { resource, kind: 'rows', count: rows.length, ready: true }
          : { resource, kind: 'empty', ready: false }
      } catch {
        return { resource, kind: 'unavailable', ready: false }
      }
    }))
    checks.push({ name, href, results })
  }

  return <DemoReadinessView checks={checks} />
}
