import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** Reverse-proxy PostHog ingestion + asset CDN (must match `NEXT_PUBLIC_POSTHOG_HOST` region). */
function posthogRewrites() {
  const apiHost = (
    process.env.NEXT_PUBLIC_POSTHOG_HOST ?? 'https://eu.i.posthog.com'
  ).replace(/\/$/, '')
  const assetsHost = (
    process.env.NEXT_PUBLIC_POSTHOG_ASSETS_HOST ??
    (apiHost.includes('us.i.posthog')
      ? 'https://us-assets.i.posthog.com'
      : 'https://eu-assets.i.posthog.com')
  ).replace(/\/$/, '')

  return [
    {
      source: '/ingest/static/:path*',
      destination: `${assetsHost}/static/:path*`,
    },
    {
      source: '/ingest/array/:path*',
      destination: `${assetsHost}/array/:path*`,
    },
    {
      source: '/ingest/:path*',
      destination: `${apiHost}/:path*`,
    },
  ]
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // Keep workspace packages imported by the web app inside the standalone
  // server bundle. The release workflow copies this traced tree verbatim.
  outputFileTracingRoot: path.resolve(__dirname, '../..'),
  experimental: {
    // Preserve the base64 JSON body of a bounded 20 MB chat import through AuthKit proxying.
    proxyClientMaxBodySize: '28mb',
    // Next 16.1 requires opt-in to write the compiler cache restored by Actions.
    turbopackFileSystemCacheForBuild: process.env.GITHUB_ACTIONS === 'true',
  },
  skipTrailingSlashRedirect: true,
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
        // Browsers ignore HSTS over plain HTTP, so local development is unaffected.
        { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        // Only our own pages may frame the app (document previews do).
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
      ],
    }]
  },
  async rewrites() {
    return [
      // Browsers request this path independently of metadata. Serve an existing
      // static icon instead of rendering not-found through the authenticated layout.
      { source: '/favicon.ico', destination: '/icon.svg' },
      { source: '/offline/categories/', destination: '/offline/categories/index.html' },
      ...posthogRewrites(),
    ]
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  transpilePackages: ["@lumiere/ui", "@lumiere/stdb", "@lumiere/presentation-core"],
  // Next owns React aliases for each rendering layer. Pointing them at the
  // workspace package splits React from Next's server renderer during prerender.
  turbopack: {
    root: path.resolve(__dirname, '../..'),
  },
}

export default nextConfig
