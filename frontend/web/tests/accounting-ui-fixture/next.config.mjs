export default {
  devIndicators: false,
  // `pnpm typecheck` already covers the fixture.
  typescript: { ignoreBuildErrors: true },
  transpilePackages: ["@lumiere/ui", "@lumiere/i18n", "@lumiere/query-hooks", "@lumiere/erp-session", "@lumiere/erp-shared", "@lumiere/stdb"],
  // Turbopack can crash while saving its dev cache, and a one-off test server never reuses it.
  experimental: { externalDir: true, turbopackFileSystemCacheForDev: false },
}
