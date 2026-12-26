"use client"

import type { SVGProps } from "react"
import { cn } from "../lib/utils"

export type ProviderId =
  | "whatsapp"
  | "google-drive"
  | "google-calendar"
  | "google"
  | "microsoft"
  | "icloud"
  | "mtn-momo"
  | "workos"
  | "stripe"
  | "mistral"
  | "openai"
  | "anthropic"

export interface ProviderLogoProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  provider: ProviderId
  /** Accessible label. Omit when accompanied by visible text (renders aria-hidden). */
  label?: string
  size?: "sm" | "md" | "lg"
}

const SIZE_CLASSES: Record<NonNullable<ProviderLogoProps["size"]>, string> = {
  sm: "size-4",
  md: "size-5",
  lg: "size-6",
}

const DEFAULT_LABELS: Record<ProviderId, string> = {
  whatsapp: "WhatsApp",
  "google-drive": "Google Drive",
  "google-calendar": "Google Calendar",
  google: "Google",
  microsoft: "Microsoft",
  icloud: "iCloud",
  "mtn-momo": "MTN MoMo",
  workos: "WorkOS",
  stripe: "Stripe",
  mistral: "Mistral",
  openai: "OpenAI",
  anthropic: "Anthropic",
}

/**
 * Shared brand/provider logo marks so integrations display recognizable logos instead of plain text labels.
 */
export function ProviderLogo({
  provider,
  label,
  size = "sm",
  className,
  ...props
}: ProviderLogoProps) {
  const accessibleName = label ?? undefined
  const common = {
    viewBox: "0 0 24 24",
    fill: "none",
    role: accessibleName ? ("img" as const) : undefined,
    "aria-label": accessibleName,
    "aria-hidden": accessibleName ? undefined : true,
    "data-provider-logo": provider,
    className: cn("shrink-0", SIZE_CLASSES[size], className),
    ...props,
  }

  switch (provider) {
    case "whatsapp":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10" fill="#25D366" />
          <path
            d="M17.2 14.9c-.2.6-1.2 1.2-1.7 1.2-.4.1-1 .1-1.6-.1-.4-.1-.9-.3-1.5-.6-2.6-1.1-4.3-3.8-4.4-4-.1-.2-1-1.4-1-2.6 0-1.2.6-1.8.9-2.1.2-.2.5-.3.8-.3h.5c.2 0 .4 0 .6.5.2.5.7 1.8.8 1.9.1.1.1.3 0 .5-.1.2-.2.3-.3.4-.2.2-.3.3-.4.5-.1.1-.3.3-.1.6.2.3.7 1.2 1.6 2 1.1 1 2 1.3 2.3 1.4.3.1.5.1.7-.1.2-.2.8-.9 1-1.2.2-.3.4-.2.7-.1.3.1 1.7.8 2 1 .3.1.5.2.6.4.1.2.1.7-.1 1.3z"
            fill="#FFFFFF"
          />
        </svg>
      )
    case "google-drive":
      return (
        <svg {...common}>
          <path d="M8.5 3.5h7l6 10.5h-7L8.5 3.5z" fill="#FFC107" />
          <path d="M2.5 14l6-10.5 3.5 6-6 10.5L2.5 14z" fill="#0F9D58" />
          <path d="M6 20l3.5-6h12L18 20H6z" fill="#4285F4" />
        </svg>
      )
    case "google-calendar":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="3" fill="#4285F4" />
          <rect x="6.5" y="7" width="11" height="10.5" rx="1.5" fill="#FFFFFF" />
          <path d="M10.2 15.2v-4.7h-1.2v-1h2.4v5.7h-1.2zm3.7 0v-1.2h1.2v1.2h-1.2zm0-2.5v-1.2h1.2v1.2h-1.2z" fill="#1A73E8" />
        </svg>
      )
    case "google":
      return (
        <svg {...common}>
          <path d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3z" fill="#4285F4" />
          <path d="M12 22c2.7 0 5-.9 6.6-2.5l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6C4.8 19.8 8.1 22 12 22z" fill="#34A853" />
          <path d="M6.4 13.9c-.2-.6-.3-1.2-.3-1.9s.1-1.3.3-1.9V7.5H3.1C2.4 8.9 2 10.4 2 12s.4 3.1 1.1 4.5l3.3-2.6z" fill="#FBBC05" />
          <path d="M12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.9C17 3 14.7 2 12 2 8.1 2 4.8 4.2 3.1 7.5l3.3 2.6C7.2 7.8 9.4 6 12 6z" fill="#EA4335" />
        </svg>
      )
    case "microsoft":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="8.5" height="8.5" fill="#F25022" />
          <rect x="12.5" y="3" width="8.5" height="8.5" fill="#7FBA00" />
          <rect x="3" y="12.5" width="8.5" height="8.5" fill="#00A4EF" />
          <rect x="12.5" y="12.5" width="8.5" height="8.5" fill="#FFB900" />
        </svg>
      )
    case "icloud":
      return (
        <svg {...common}>
          <path
            d="M7.5 18.5h9.6a3.9 3.9 0 0 0 .5-7.8A5.5 5.5 0 0 0 7 9.4a4.2 4.2 0 0 0 .5 9.1z"
            fill="#3B82F6"
          />
        </svg>
      )
    case "mtn-momo":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="4" fill="#FFCC00" />
          <ellipse cx="12" cy="12" rx="7.2" ry="4.5" stroke="#003D5B" strokeWidth="1.8" />
          <circle cx="12" cy="12" r="2" fill="#003D5B" />
        </svg>
      )
    case "workos":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="4" fill="#6363F1" />
          <path d="M6.5 8.5L9 16l3-5.2L15 16l2.5-7.5" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case "stripe":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="4" fill="#635BFF" />
          <path
            d="M11.3 9.7c0-.7.6-1 1.5-1 1.3 0 2.9.4 4.2 1.1V6.1c-1.4-.5-2.8-.8-4.2-.8-3.4 0-5.7 1.8-5.7 4.7 0 4.6 6.3 3.9 6.3 5.9 0 .8-.7 1.1-1.7 1.1-1.5 0-3.3-.6-4.7-1.4v3.7c1.6.7 3.2 1 4.7 1 3.5 0 5.9-1.7 5.9-4.7 0-5-6.3-4.1-6.3-5.9z"
            fill="#FFFFFF"
          />
        </svg>
      )
    case "mistral":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="3.6" height="3.2" fill="#F59E0B" />
          <rect x="17.4" y="4" width="3.6" height="3.2" fill="#F59E0B" />
          <rect x="3" y="7.2" width="7.2" height="3.2" fill="#F97316" />
          <rect x="13.8" y="7.2" width="7.2" height="3.2" fill="#F97316" />
          <rect x="3" y="10.4" width="18" height="3.2" fill="#EA580C" />
          <rect x="3" y="13.6" width="3.6" height="3.2" fill="#DC2626" />
          <rect x="10.2" y="13.6" width="3.6" height="3.2" fill="#DC2626" />
          <rect x="17.4" y="13.6" width="3.6" height="3.2" fill="#DC2626" />
          <rect x="3" y="16.8" width="5.4" height="3.2" fill="#991B1B" />
          <rect x="15.6" y="16.8" width="5.4" height="3.2" fill="#991B1B" />
        </svg>
      )
    case "openai":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="12" cy="12" r="3.2" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      )
    case "anthropic":
      return (
        <svg {...common}>
          <path d="M8.5 18L13 6h2.2L10.7 18H8.5zm5.2 0l1.9-5.2L17.5 18h-3.8z" fill="currentColor" />
        </svg>
      )
  }
}

export function providerDisplayName(provider: ProviderId): string {
  return DEFAULT_LABELS[provider]
}
