import posthog from "posthog-js"
import type { PostHogBrowserConfig } from "./posthog-config"
import { privateProductEvent } from "./posthog-event-privacy"

let enabled = false

/** Runtime configuration is public; all SDK data is filtered at the send boundary. */
export function initializeBrowserAnalytics(config?: PostHogBrowserConfig) {
  if (!config || enabled) return
  try {
    posthog.init(config.token, {
      api_host: "/ingest",
      ui_host: config.uiHost,
      person_profiles: "never",
      persistence: "memory",
      ip: false,
      save_referrer: false,
      save_campaign_params: false,
      capture_pageview: false,
      capture_pageleave: false,
      autocapture: false,
      capture_dead_clicks: false,
      capture_exceptions: false,
      capture_performance: false,
      debug: false,
      enable_heatmaps: false,
      disable_session_recording: true,
      disable_external_dependency_loading: true,
      disable_surveys: true,
      disable_web_experiments: true,
      advanced_disable_flags: true,
      before_send: privateProductEvent,
    })
    enabled = true
  } catch {
    // Product actions must remain available when browser analytics is unavailable.
  }
}

export function phCapture(event: string, properties?: Record<string, unknown>) {
  if (!enabled) return
  try {
    posthog.capture(event, properties)
  } catch {
    // Analytics must not affect a product action.
  }
}

export function phCaptureException() {
  phCapture("application_error")
}

export function phReset() {
  try {
    if (enabled) posthog.reset()
  } catch {
    // Sign-out and local scope revocation must still finish.
  } finally {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("lumiere:posthog-reset"))
    }
  }
}
