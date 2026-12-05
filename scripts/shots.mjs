// 手元の画面を、スマホ(Android・iPhone)とパソコンの幅で撮る(見た目の確かめ用)
// 使い方: node scripts/shots.mjs [出力フォルダ] [ベースURL]
import { chromium, webkit, devices } from "@playwright/test";
import { mkdirSync } from "node:fs";

const out = process.argv[2] || "shots";
const base = process.argv[3] || "http://127.0.0.1:5190";
mkdirSync(out, { recursive: true });

const sample = {
  v: 1,
  title: "旅行の計画",
  nodes: [
    { i: "a", p: "root", t: "行き先", c: 0, s: "r" },
    { i: "a1", p: "a", t: "京都" },
    { i: "a2", p: "a", t: "金沢" },
    { i: "a3", p: "a", t: "温泉のある宿" },
    { i: "b", p: "root", t: "予算", c: 4, s: "r" },
    { i: "b1", p: "b", t: "交通 3万円" },
    { i: "b2", p: "b", t: "宿 4万円" },
    { i: "c", p: "root", t: "持ち物", c: 2, s: "l" },
    { i: "c1", p: "c", t: "カメラ" },
    { i: "c2", p: "c", t: "充電器" },
    { i: "d", p: "root", t: "やりたいこと", c: 1, s: "l" },
    { i: "d1", p: "d", t: "朝ごはんの旅館" },
    { i: "d2", p: "d", t: "紅葉を見る" },
  ],
  layout: "both",
};

const runs = [
  ["android", chromium, devices["Pixel 7"]],
  ["iphone", webkit, devices["iPhone 15"]],
  ["desktop", chromium, { viewport: { width: 1280, height: 800 } }],
];

for (const [name, type, dev] of runs.filter(([n]) => !process.env.ONLY || process.env.ONLY.split(",").includes(n))) {
  const browser = await type.launch();
  const ctx = await browser.newContext({ ...dev, locale: "ja-JP" });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("401") && errs.push(m.text()));
  await page.goto(base + "/");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${name}-1-login.png` });
  await page.request.post(base + "/api/auth/dev", { data: { email: `shot-${name}@example.test` } });
  const r = await page.request.post(base + "/api/maps", { data: { doc: sample }, headers: { "X-MM": "1" } });
  const { map } = await r.json();
  await page.goto(base + "/");
  await page.waitForTimeout(1400);
  await page.screenshot({ path: `${out}/${name}-2-home.png` });
  await page.goto(`${base}/m/${map.id}`);
  await page.waitForTimeout(1600);
  await page.screenshot({ path: `${out}/${name}-3-map.png` });
  await page.getByText("京都", { exact: true }).click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/${name}-4-selected.png` });
  await page.getByRole("button", { name: "色" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${name}-5-colors.png` });
  await page.getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "メニュー" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/${name}-6-menu.png` });
  console.log(name, errs.length ? errs : "エラーなし");
  await browser.close();
}
