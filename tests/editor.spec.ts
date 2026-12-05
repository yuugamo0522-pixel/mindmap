import type { Page } from "@playwright/test";
import { bringIntoView, createMap, expect, fakeTouch, getMap, isTouch, login, node, noOverflow, select, settle, tap, test, waitSaved, zoomOf, type SampleNode } from "./helpers";

const TRIP: SampleNode[] = [
  { i: "a", p: "root", t: "行き先", c: 0, s: "r" },
  { i: "a1", p: "a", t: "京都" },
  { i: "a2", p: "a", t: "金沢" },
  { i: "b", p: "root", t: "予算", c: 4, s: "r" },
  { i: "b1", p: "b", t: "宿" },
  { i: "c", p: "root", t: "持ち物", c: 2, s: "l" },
  { i: "c1", p: "c", t: "カメラ" },
];

async function openTrip(page: Page, tag: string) {
  await login(page, tag);
  const map = await createMap(page, "旅行", TRIP);
  await page.goto(`/m/${map.id}`);
  await expect(node(page, "京都")).toBeVisible();
  await settle(page);
  return map.id;
}

const editing = (page: Page) => page.locator(".mm-node.editing .mm-tx");

test("新しいマップ: まん中を書き、右に足すと続けて書ける。保存されて一覧に出る", async ({ page, errors }) => {
  await login(page, "new");
  await page.goto("/");
  const fab = page.getByRole("button", { name: "新しいマップ" });
  await expect(fab).toHaveClass(/pulse/);
  await tap(page, fab);
  await expect(page).toHaveURL(/\/m\/[a-z0-9]+$/);
  // まん中がすぐ書ける状態で開く
  await expect(editing(page)).toBeFocused();
  await page.keyboard.type("夏休み");
  await page.keyboard.press("Enter");
  await expect(node(page, "夏休み")).toHaveClass(/sel/);

  await tap(page, page.getByRole("button", { name: "右に足す" }));
  await expect(editing(page)).toBeFocused();
  await page.keyboard.type("海");
  await page.keyboard.press("Enter");
  // 書き終えると、すぐ下に次の箱が出て続けて書ける
  await expect(editing(page)).toBeFocused();
  await page.keyboard.type("山");
  await page.keyboard.press("Enter");
  await expect(editing(page)).toBeFocused();
  // 空のまま閉じると、その箱は消える
  await page.keyboard.press("Escape");
  await expect(page.locator(".mm-node:not(.leaving)")).toHaveCount(3);
  await waitSaved(page);
  await noOverflow(page);

  const id = page.url().split("/").pop()!;
  const saved = await getMap(page, id);
  expect(saved.title).toBe("夏休み");
  expect(saved.doc.nodes.map((n) => n.t)).toEqual(["海", "山"]);

  await page.reload();
  await expect(node(page, "海")).toBeVisible();
  await expect(node(page, "山")).toBeVisible();
  await tap(page, page.getByRole("button", { name: "戻る" }));
  await expect(page.getByRole("button", { name: "夏休み" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("箱を選ぶ → 下に足す・色・消す・元に戻す", async ({ page, errors }) => {
  const id = await openTrip(page, "tools");
  await select(page, node(page, "京都"));
  await expect(page.getByRole("navigation", { name: "選んだ箱" })).toBeVisible();

  await tap(page, page.getByRole("button", { name: "下に足す" }));
  await expect(editing(page)).toBeFocused();
  await page.keyboard.type("奈良");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(node(page, "奈良")).toBeVisible();

  await select(page, node(page, "京都"));
  await tap(page, page.getByRole("button", { name: "色", exact: true }));
  await tap(page, page.getByRole("button", { name: "色5" }));
  await expect(node(page, "京都")).toHaveAttribute("style", /--c:\s*#14B89A/i);
  await tap(page, page.getByRole("button", { name: "閉じる" }));

  await tap(page, page.getByRole("button", { name: "消す" }));
  await expect(node(page, "京都")).toHaveCount(0);
  // 消した直後の知らせから戻せる
  await tap(page, page.locator(".toast").getByRole("button", { name: "元に戻す" }));
  await expect(node(page, "京都")).toBeVisible();
  // 上の「やり直す」でもう一度消え、「元に戻す」でまた戻る
  await tap(page, page.getByRole("button", { name: "やり直す" }));
  await expect(node(page, "京都")).toHaveCount(0);
  await tap(page, page.locator(".topbar").getByRole("button", { name: "元に戻す" }));
  await expect(node(page, "京都")).toBeVisible();

  await waitSaved(page);
  const saved = await getMap(page, id);
  const kyoto = saved.doc.nodes.find((n) => n.t === "京都")!;
  expect(kyoto.c).toBe(4);
  const order = saved.doc.nodes.filter((n) => n.p === "a").map((n) => n.t);
  expect(order).toEqual(["京都", "奈良", "金沢"]);
  expect(errors).toEqual([]);
});

test("選んだ箱をもう一度押すと書き直せる。日本語の変換中の Enter では確定しない", async ({ page, errors }) => {
  const id = await openTrip(page, "rename");
  await select(page, node(page, "金沢"));
  await tap(page, node(page, "金沢"));
  await expect(editing(page)).toBeFocused();
  // 書き始めは文の終わりにカーソルがある
  await page.keyboard.type("と能登");
  await page.keyboard.press("Enter");
  await expect(node(page, "金沢と能登")).toBeVisible();
  await expect(page.locator(".mm-node.editing")).toHaveCount(0);
  await waitSaved(page);
  const saved = await getMap(page, id);
  expect(saved.doc.nodes.find((n) => n.i === "a2")!.t).toBe("金沢と能登");
  expect(errors).toEqual([]);
});

test("たたむ・開く(数が出る)。たたんだ形も保存される", async ({ page, errors }) => {
  const id = await openTrip(page, "fold");
  await select(page, node(page, "行き先"));
  const fold = node(page, "行き先").locator(".mm-fold");
  await expect(fold).toBeVisible();
  await tap(page, fold);
  await expect(node(page, "京都")).toHaveCount(0);
  await expect(fold).toHaveText("2");
  await waitSaved(page);
  expect((await getMap(page, id)).doc.collapsed).toEqual(["a"]);
  await tap(page, fold);
  await expect(node(page, "京都")).toBeVisible();
  expect(errors).toEqual([]);
});

test("箱を引っぱって別の枝へ付け替える(指は長押し・マウスはそのまま)", async ({ page, errors, browserName }) => {
  const id = await openTrip(page, "drag");
  await settle(page);
  await bringIntoView(page, node(page, "京都"));
  await bringIntoView(page, node(page, "予算"));
  const from = await node(page, "京都").boundingBox();
  const to = await node(page, "予算").boundingBox();
  if (!from || !to) throw new Error("no box");
  const x0 = from.x + from.width / 2;
  const y0 = from.y + from.height / 2;
  const x1 = to.x + to.width / 2;
  const y1 = to.y + to.height / 2;
  if ((await isTouch(page)) && browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
    await page.waitForTimeout(520);
    for (let i = 1; i <= 14; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x0 + ((x1 - x0) * i) / 14, y: y0 + ((y1 - y0) * i) / 14 }],
      });
      await page.waitForTimeout(16);
    }
    await expect(node(page, "予算")).toHaveClass(/drop-child/);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else if (browserName === "webkit") {
    // iPhone: 長押ししてから引っぱる
    await fakeTouch(page, "down", [{ id: 1, x: x0, y: y0 }]);
    await page.waitForTimeout(520);
    await expect(page.locator(".mm-node.dragging")).toHaveCount(1);
    for (let i = 1; i <= 14; i++) {
      await fakeTouch(page, "move", [{ id: 1, x: x0 + ((x1 - x0) * i) / 14, y: y0 + ((y1 - y0) * i) / 14 }]);
      await page.waitForTimeout(16);
    }
    await expect(node(page, "予算")).toHaveClass(/drop-child/);
    await fakeTouch(page, "up", [{ id: 1, x: x1, y: y1 }]);
  } else {
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 14; i++) {
      await page.mouse.move(x0 + ((x1 - x0) * i) / 14, y0 + ((y1 - y0) * i) / 14);
      await page.waitForTimeout(16);
    }
    await expect(node(page, "予算")).toHaveClass(/drop-child/);
    await page.mouse.up();
  }
  await waitSaved(page);
  const saved = await getMap(page, id);
  expect(saved.doc.nodes.find((n) => n.t === "京都")!.p).toBe("b");
  expect(errors).toEqual([]);
});

test("AIで広げる: まん中だけなら枝ごと、枝なら案を4つ。上限の時は知らせる", async ({ page, errors }) => {
  await login(page, "ai");
  const map = await createMap(page, "旅行", []);
  await page.goto(`/m/${map.id}`);
  await select(page, page.locator(".mm-node.d0"));
  await tap(page, page.getByRole("button", { name: "AIで広げる" }));
  await expect(node(page, "旅行-A")).toBeVisible();
  await expect(page.locator(".mm-node:not(.leaving)")).toHaveCount(1 + 5 + 15);

  await select(page, node(page, "旅行-B"));
  await tap(page, page.getByRole("button", { name: "AIで広げる" }));
  await expect(node(page, "旅行-Bの案4")).toBeVisible();
  await expect(page.locator(".mm-node:not(.leaving)")).toHaveCount(1 + 5 + 15 + 4);
  await waitSaved(page);
  expect((await getMap(page, map.id)).doc.nodes).toHaveLength(24);

  await page.route("**/api/ai/ideas", (r) => r.fulfill({ status: 429, contentType: "application/json", body: '{"error":"limit"}' }));
  await tap(page, page.getByRole("button", { name: "AIで広げる" }));
  await expect(page.getByText("今日のAIはここまでです")).toBeVisible();
  await expect(page.locator(".mm-node.loading")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("並べ方を「右に広げる」に変えると、全部の枝が右に出る", async ({ page, errors }) => {
  const id = await openTrip(page, "layout");
  await expect(node(page, "持ち物")).toHaveClass(/left/);
  await tap(page, page.getByRole("button", { name: "メニュー" }));
  await tap(page, page.getByRole("menuitemradio", { name: "右に広げる", exact: true }));
  await expect(node(page, "持ち物")).toHaveClass(/right/);
  await expect(page.locator(".mm-node.left")).toHaveCount(0);
  await waitSaved(page);
  expect((await getMap(page, id)).doc.layout).toBe("right");
  expect(errors).toEqual([]);
});

test("拡大・縮小して、「全体を見る」で戻る", async ({ page, errors, browserName }) => {
  await openTrip(page, "zoom");
  const before = await zoomOf(page);
  const vp = (await page.locator(".mm-viewport").boundingBox())!;
  const cx = vp.x + vp.width / 2;
  const cy = vp.y + vp.height / 2;
  if ((await isTouch(page)) && browserName === "chromium") {
    // 2本の指で広げる
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: cx - 30, y: cy, id: 1 },
        { x: cx + 30, y: cy, id: 2 },
      ],
    });
    for (let i = 1; i <= 10; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          { x: cx - 30 - i * 8, y: cy, id: 1 },
          { x: cx + 30 + i * 8, y: cy, id: 2 },
        ],
      });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else if (browserName === "webkit") {
    // iPhone: 2本の指で広げる
    await fakeTouch(page, "down", [
      { id: 1, x: cx - 30, y: cy },
      { id: 2, x: cx + 30, y: cy },
    ]);
    for (let i = 1; i <= 10; i++) {
      await fakeTouch(page, "move", [
        { id: 1, x: cx - 30 - i * 8, y: cy },
        { id: 2, x: cx + 30 + i * 8, y: cy },
      ]);
      await page.waitForTimeout(16);
    }
    await fakeTouch(page, "up", [
      { id: 1, x: cx - 110, y: cy },
      { id: 2, x: cx + 110, y: cy },
    ]);
  } else {
    await page.mouse.move(cx, cy);
    await page.keyboard.down("Control");
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -40);
    await page.keyboard.up("Control");
  }
  await settle(page);
  const zoomed = await zoomOf(page);
  expect(zoomed).toBeGreaterThan(before * 1.2);
  await tap(page, page.getByRole("button", { name: "全体を見る" }));
  await settle(page);
  expect(await zoomOf(page)).toBeLessThan(zoomed);
  // 全部の箱が画面の中に入っている
  const size = page.viewportSize()!;
  for (const b of await page.locator(".mm-node").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.right).toBeLessThanOrEqual(size.width);
    expect(b.top).toBeGreaterThanOrEqual(0);
    expect(b.bottom).toBeLessThanOrEqual(size.height);
  }
  expect(errors).toEqual([]);
});

test("別の端末で先に書き換わっていても、手元の書き換えが消えずに保存される", async ({ page, errors }) => {
  const id = await openTrip(page, "conflict");
  const server = await getMap(page, id);
  // 別の端末が先に保存した
  const other = { ...server.doc, nodes: [...server.doc.nodes, { i: "x1", p: "c", t: "別の端末" }] };
  const r = await page.request.put(`/api/maps/${id}`, { data: { doc: other, version: server.version }, headers: { "X-MM": "1" } });
  expect(r.status()).toBe(200);
  // 古い版のまま手元で書き換える
  await select(page, node(page, "宿"));
  await tap(page, node(page, "宿"));
  await page.keyboard.type("と温泉");
  await page.keyboard.press("Enter");
  await waitSaved(page);
  const saved = await getMap(page, id);
  expect(saved.version).toBeGreaterThan(server.version + 1);
  expect(saved.doc.nodes.find((n) => n.i === "b1")!.t).toBe("宿と温泉");
  expect(errors).toEqual([]);
});

test("一覧: マップを削除しても知らせから戻せる", async ({ page, errors }) => {
  await login(page, "home");
  await createMap(page, "あ", []);
  const b = await createMap(page, "い", []);
  await page.goto("/");
  await expect(page.locator(".card")).toHaveCount(2);
  await tap(page, page.getByRole("button", { name: "い", exact: true }));
  await expect(page).toHaveURL(new RegExp(`/m/${b.id}$`));
  await tap(page, page.getByRole("button", { name: "メニュー" }));
  await tap(page, page.getByRole("menuitem", { name: "マップを削除" }));
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(".card")).toHaveCount(1);
  await tap(page, page.locator(".toast").getByRole("button", { name: "元に戻す" }));
  await expect(page).toHaveURL(new RegExp(`/m/${b.id}$`));
  await tap(page, page.getByRole("button", { name: "戻る" }));
  await expect(page.locator(".card")).toHaveCount(2);
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("見るだけのリンク: オンで誰でも見るだけ、オフで見られない", async ({ page, browser, errors }) => {
  const id = await openTrip(page, "share");
  await tap(page, page.getByRole("button", { name: "メニュー" }));
  await tap(page, page.getByRole("menuitem", { name: "共有" }));
  const sheet = page.getByRole("dialog", { name: "共有" });
  await expect(sheet).toBeVisible();
  await noOverflow(page);
  const view = sheet.getByRole("switch", { name: "見るだけ" });
  await tap(page, view);
  await expect(view).toHaveAttribute("aria-checked", "true");
  await expect(sheet.getByRole("button", { name: "見るリンクを送る" })).toBeVisible();
  const token = (await getMap(page, id)).shareToken;
  expect(token).toBeTruthy();

  const guest = await browser.newContext({ ...(test.info().project.use as object) });
  const gp = await guest.newPage();
  await gp.goto(`/s/${token}`);
  await expect(node(gp, "京都")).toBeVisible();
  await expect(gp.locator("nav.toolbar")).toHaveCount(0);
  // 押してもたたむ・開くだけで、書き換えはできない
  await settle(gp);
  await tap(gp, node(gp, "行き先"));
  await expect(node(gp, "京都")).toHaveCount(0);
  await expect(gp.locator(".mm-node.editing")).toHaveCount(0);
  expect((await gp.request.get(`/api/maps/${id}`)).status()).toBe(401);

  await tap(page, view);
  await expect(view).toHaveAttribute("aria-checked", "false");
  await expect.poll(async () => (await getMap(page, id)).shareToken).toBeNull();
  await gp.goto(`/s/${token}`);
  await expect(gp.getByText("このリンクは使えません")).toBeVisible();
  await guest.close();
  expect(errors).toEqual([]);
});

test("パソコンのキーボード: Tab で右・Enter で下・矢印で移動・Delete で消す・⌘Z で戻す", async ({ page, errors }) => {
  test.skip(await isTouch(page), "キーボードはパソコンだけ");
  const id = await openTrip(page, "keys");
  await page.locator(".mm-viewport").click({ position: { x: 5, y: 300 } });
  await page.keyboard.press("Tab");
  await expect(page.locator(".mm-node.d0")).toHaveClass(/sel/);
  await page.keyboard.press("ArrowRight");
  await expect(node(page, "行き先")).toHaveClass(/sel/);
  await page.keyboard.press("ArrowRight");
  await expect(node(page, "京都")).toHaveClass(/sel/);
  await page.keyboard.press("ArrowDown");
  await expect(node(page, "金沢")).toHaveClass(/sel/);
  await page.keyboard.press("Tab");
  await expect(editing(page)).toBeFocused();
  await page.keyboard.type("兼六園");
  await page.keyboard.press("Tab");
  await expect(editing(page)).toBeFocused();
  await page.keyboard.type("朝");
  await page.keyboard.press("Escape");
  await expect(node(page, "兼六園")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowLeft");
  await expect(node(page, "持ち物")).toHaveClass(/sel/);
  await page.keyboard.press("Delete");
  await expect(node(page, "持ち物")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(node(page, "持ち物")).toBeVisible();
  await waitSaved(page);
  const saved = await getMap(page, id);
  const ken = saved.doc.nodes.find((n) => n.t === "兼六園")!;
  expect(saved.doc.nodes.find((n) => n.i === ken.p)!.t).toBe("金沢");
  expect(saved.doc.nodes.some((n) => n.t === "持ち物")).toBe(true);
  expect(errors).toEqual([]);
});
