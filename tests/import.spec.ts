import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, login, node, noOverflow, tap, test } from "./helpers";

const DIR = path.join(import.meta.dirname, "fixtures", "import");
const FILES = ["旅行.md", "一日.md", "アイデア.mm", "本.opml", "地図.mind", "考え.xmind", "まとめ.zip", "壊れ.mind"].map((f) => path.join(DIR, f));

type Doc = { title: string; nodes: { i: string; p: string; t: string; c?: number; s?: string }[]; collapsed?: string[] };

async function docsByTitle(page: Page) {
  const list = (await (await page.request.get("/api/maps")).json()) as { maps: { id: string; title: string }[] };
  const out = new Map<string, Doc & { id: string }>();
  for (const m of list.maps) {
    const r = (await (await page.request.get(`/api/maps/${m.id}`)).json()) as { map: { doc: Doc } };
    out.set(m.title, { ...r.map.doc, id: m.id });
  }
  return out;
}

/** 親をたどった道(まん中は含めない)。例: 清水寺 → ["行き先", "京都", "清水寺"] */
function pathOf(doc: Doc, text: string) {
  const byId = new Map(doc.nodes.map((n) => [n.i, n]));
  let n = doc.nodes.find((x) => x.t === text);
  const out: string[] = [];
  while (n) {
    out.unshift(n.t);
    n = byId.get(n.p);
  }
  return out;
}

test("取り込む: MindMeister・XMind・FreeMind・OPML・Markdown・zip をまとめて選ぶと、1つずつマップになる", async ({ page, errors }) => {
  await login(page, "import");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "新しいマップ" })).toBeVisible();

  // 右上のメニュー → 取り込む → ファイルを選ぶ画面
  await tap(page, page.getByRole("button", { name: "アカウント" }));
  const chooser = page.waitForEvent("filechooser");
  await tap(page, page.getByRole("menuitem", { name: "取り込む" }));
  const fc = await chooser;
  expect(fc.isMultiple()).toBe(true);
  await fc.setFiles(FILES);

  // 8枚できて、壊れた1つは読めなかったと知らせる
  await expect(page.locator(".toast")).toContainText("8枚 取り込み・1個は読めませんでした");
  await expect(page.getByRole("status", { name: "取り込み中" })).toHaveCount(0);
  for (const t of ["旅行", "一日", "アイデア", "本棚", "MindMeister の地図", "XMindの考え", "zipの中のmind", "zipの中のmm"]) {
    await expect(page.getByRole("button", { name: t, exact: true })).toBeVisible();
  }
  await noOverflow(page);

  const docs = await docsByTitle(page);
  expect(docs.size).toBe(8);
  // Markdown: 見出しと箇条書きの段がそのまま枝になる。飾り(太字・リンク)は外す
  const trip = docs.get("旅行")!;
  expect(pathOf(trip, "清水寺")).toEqual(["行き先", "京都", "清水寺"]);
  expect(pathOf(trip, "宿")).toEqual(["予算", "宿"]);
  expect(pathOf(trip, "交通費")).toEqual(["予算", "交通費"]);
  // まん中の直下は色が付き、左右に分かれる
  expect(trip.nodes.filter((n) => n.p === "root").map((n) => [n.t, n.c, n.s])).toEqual([
    ["行き先", 0, "r"],
    ["予算", 1, "l"],
  ]);
  // 見出しが ## から始まる時は、ファイル名がまん中、見出しどうしは兄弟
  expect(pathOf(docs.get("一日")!, "寝る")).toEqual(["夜", "寝る"]);
  // FreeMind: たたんでいた枝はたたんだまま
  const idea = docs.get("アイデア")!;
  expect(pathOf(idea, "A")).toEqual(["商品", "A"]);
  expect(idea.collapsed).toEqual([idea.nodes.find((n) => n.t === "商品")!.i]);
  // OPML: 一番上が2つなら、題名がまん中
  expect(pathOf(docs.get("本棚")!, "小説")).toEqual(["読みたい", "小説"]);
  // MindMeister(.mind): HTML の印を外し、たたみも持ってくる
  const mm = docs.get("MindMeister の地図")!;
  expect(pathOf(mm, "太字&記号")).toEqual(["枝1", "太字&記号"]);
  expect(mm.collapsed).toEqual([mm.nodes.find((n) => n.t === "枝2")!.i]);
  // 画面の位置(pos)どおり: 上から順に並び、左にあった枝は左。箱の中の改行もそのまま
  expect(mm.nodes.filter((n) => n.p === "root").map((n) => [n.t, n.c, n.s])).toEqual([
    ["枝2", 0, "r"],
    ["左の枝\n2行目", 1, "l"],
    ["枝1", 2, "r"],
  ]);
  const left = mm.nodes.find((n) => n.t === "左の枝\n2行目")!;
  expect(mm.nodes.filter((n) => n.p === left.i).map((n) => n.t)).toEqual(["上", "下"]);
  // XMind
  expect(pathOf(docs.get("XMindの考え")!, "時間")).toEqual(["気になること", "時間"]);
  // zip の中の .mind と .mm(画像と __MACOSX は飛ばす)
  expect(pathOf(docs.get("zipの中のmind")!, "中1")).toEqual(["中1"]);
  expect(pathOf(docs.get("zipの中のmm")!, "中2")).toEqual(["中2"]);

  // 開くと、そのまま書ける地図になっている
  await tap(page, page.getByRole("button", { name: "旅行", exact: true }));
  await expect(node(page, "清水寺")).toBeVisible();
  await expect(node(page, "交通費")).toBeVisible();

  // 改行の入った箱は、2行のまま見える
  await page.goto(`/m/${mm.id}`);
  const two = page.locator(".mm-node:not(.leaving) .mm-tx", { hasText: "左の枝" }).first();
  await expect(two).toBeAttached();
  await expect(two).toHaveText("左の枝\n2行目", { useInnerText: true });
  // 地図は縮めて見せることがあるので、縮める前の高さ(offsetHeight)で、1行の箱「枝1」と比べる
  const one = node(page, "枝1").first();
  const lh = await two.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 19);
  const h2 = await two.evaluate((el) => (el.closest(".mm-node") as HTMLElement).offsetHeight);
  const h1 = await one.evaluate((el) => (el as HTMLElement).offsetHeight);
  expect(h2).toBeGreaterThanOrEqual(h1 + lh * 0.8);
  expect(errors).toEqual([]);
});

test("取り込む: 読めるファイルが1つも無い時は、何も作らずに知らせる", async ({ page, errors }) => {
  await login(page, "import-none");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "新しいマップ" })).toBeVisible();
  await page.getByTestId("import-input").setInputFiles(path.join(DIR, "壊れ.mind"));
  await expect(page.locator(".toast")).toContainText("読めませんでした");
  expect(((await (await page.request.get("/api/maps")).json()) as { maps: unknown[] }).maps).toHaveLength(0);
  expect(errors).toEqual([]);
});
