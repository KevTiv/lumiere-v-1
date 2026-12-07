'use client'

import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { phCapture } from '@/lib/posthog-browser'
import { analyticsRouteGroup } from '@/lib/posthog-event-privacy'

/**
 * SPA `$pageview` events (automatic pageviews are disabled in `instrumentation-client.ts`).
 */
export function PostHogPageView() {
  const pathname = usePathname()
  useEffect(() => {
    if (!pathname) return
    phCapture('$pageview', { route_group: analyticsRouteGroup(pathname) })
  }, [pathname])

  return null
}
