import { defineConfig } from "@playwright/test";

const executablePath =
  process.env.LUMIERE_CHROMIUM_PATH ||
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 30_000,
  use: {
    browserName: "chromium",
    launchOptions: { executablePath },
  },
  webServer: {
    command: "node --import tsx tests/browser/server.ts",
    url: "http://127.0.0.1:4179",
    reuseExistingServer: false,
  },
});
