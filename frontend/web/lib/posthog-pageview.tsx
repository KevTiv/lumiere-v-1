"use client"

import { usePathname } from "next/navigation"
import { useEffect } from "react"
import { initializeBrowserAnalytics, phCapture } from "./posthog-browser"
import { analyticsRouteGroup } from "./posthog-event-privacy"
import type { PostHogBrowserConfig } from "./posthog-config"

/** Only coarse route groups are captured; no full URL or actor identifier. */
export function PostHogPageView({ config }: { config?: PostHogBrowserConfig }) {
  const pathname = usePathname()
  useEffect(() => {
    initializeBrowserAnalytics(config)
    if (pathname) phCapture("$pageview", { route_group: analyticsRouteGroup(pathname) })
  }, [config, pathname])

  return null
}
