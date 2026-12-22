import { defineConfig } from "@playwright/test"

const baseURL = "http://127.0.0.1:3111"

export default defineConfig({
  testDir: "./tests/visual",
  snapshotPathTemplate: "{testDir}/baselines/{arg}{ext}",
  updateSnapshots: "none",
  workers: 1,
  timeout: 150_000,
  expect: {
    timeout: 30_000,
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      scale: "css",
      maxDiffPixelRatio: 0.001,
    },
  },
  use: {
    baseURL,
    browserName: "chromium",
    locale: "en-US",
    timezoneId: "Europe/Amsterdam",
    contextOptions: { reducedMotion: "reduce" },
    colorScheme: "light",
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node node_modules/next/dist/bin/next dev tests/accounting-ui-fixture --turbopack --hostname 127.0.0.1 --port 3111",
    url: baseURL + "/productivity?panel=files",
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
  },
})
