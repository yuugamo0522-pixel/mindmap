import { defineConfig, devices } from "@playwright/test";

// 本番(公開した住所)を外から確かめる。データは作らない(ログインした後の操作は、本物の Google ログインで手で確かめる)
export const PROD = process.env.MM_BASE || "https://mindmap.jikanwari.workers.dev";

export default defineConfig({
  testDir: "tests",
  testMatch: /.*\.check\.ts/,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: PROD,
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
});
