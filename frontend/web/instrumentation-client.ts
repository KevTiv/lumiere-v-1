import posthog from "posthog-js"
import { privateProductEvent } from "./lib/posthog-event-privacy"

const token = process.env.NEXT_PUBLIC_POSTHOG_TOKEN
if (typeof token === "string" && token.length > 0) {
  /** In-app PostHog UI (session replay links, toolbar), not the ingestion API host. */
  const uiHost =
    process.env.NEXT_PUBLIC_POSTHOG_UI_HOST?.replace(/\/$/, "") ?? "https://eu.posthog.com"

  posthog.init(token, {
    api_host: "/ingest",
    ui_host: uiHost,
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
}
