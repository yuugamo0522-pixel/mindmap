import { defineConfig, devices } from "@playwright/test";

// テストは毎回まっさらなデータベースで、手元の別のポートに立てたサーバーに対して行う
const PORT = 5191;
const STATE = ".wrangler/test-state";

export default defineConfig({
  testDir: "tests",
  testMatch: /.*\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
  },
  projects: [
    { name: "android", use: { ...devices["Pixel 7"] } },
    { name: "iphone", use: { ...devices["iPhone 15"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: `rm -rf ${STATE} && CI=1 npx wrangler d1 migrations apply mindmap --local --persist-to ${STATE} && npx vite --bypass-lock`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { MM_TEST: "1", MM_STATE: STATE, PORT: String(PORT), MM_LOCAL_ONLY: process.env.MM_REAL_AI === "1" ? "" : "1" },
  },
});
