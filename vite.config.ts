import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

// MM_LOCAL_ONLY=1 の時は、Cloudflare につながず手元だけで動かす(本物の AI は使えない)
const localOnly = process.env.MM_LOCAL_ONLY === "1";
// MM_STATE を渡すと、手元のデータベースの置き場所を変える(テストは毎回まっさらにする)
const statePath = process.env.MM_STATE;
// MM_TEST=1 の時だけ(テスト)、試し用ログインと AI の決まった答えを開ける。本番の設定には入らない
const testMode = process.env.MM_TEST === "1";
const realAi = process.env.MM_REAL_AI === "1";
// MM_CONFIG を渡すと、別の設定(会社用 wrangler.company.jsonc など)で作る
const configPath = process.env.MM_CONFIG;

export default defineConfig({
  plugins: [
    react(),
    cloudflare({
      remoteBindings: !localOnly,
      ...(configPath ? { configPath } : {}),
      ...(statePath ? { persistState: { path: statePath } } : {}),
      ...(testMode
        ? {
            config: (c) => ({
              vars: {
                ...c.vars,
                DEV_LOGIN: "1",
                // ログインの入口が Google へ正しく送るかを確かめるため、空ならテスト用の ID を入れる
                GOOGLE_CLIENT_ID: c.vars?.GOOGLE_CLIENT_ID || "test-client.apps.googleusercontent.com",
                AI_MOCK: realAi ? "" : "1",
                AI_DAILY_LIMIT: process.env.MM_AI_LIMIT || "200",
              },
            }),
          }
        : {}),
    }),
  ],
  server: { port: Number(process.env.PORT || 5190), strictPort: true, host: "127.0.0.1" },
  build: { chunkSizeWarningLimit: 900 },
});
