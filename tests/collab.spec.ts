import type { Browser, Page } from "@playwright/test";
import { closeSheet, createMap, expect, getMap, login, node, noOverflow, select, settle, tap, test, waitSaved, type SampleNode } from "./helpers";

const TRIP: SampleNode[] = [
  { i: "a", p: "root", t: "行き先", c: 0, s: "r" },
  { i: "a1", p: "a", t: "京都" },
  { i: "a2", p: "a", t: "金沢" },
  { i: "b", p: "root", t: "予算", c: 4, s: "r" },
  { i: "b1", p: "b", t: "宿" },
  { i: "c", p: "root", t: "持ち物", c: 2, s: "l" },
  { i: "c1", p: "c", t: "カメラ" },
];

const editing = (page: Page) => page.locator(".mm-node.editing .mm-tx");
const peopleHere = (page: Page) => page.getByRole("group", { name: "いま開いている人" }).getByRole("img");

/** 持ち主がマップを開き、「一緒に書く」をオンにして、書けるリンクを返す */
async function ownerShares(page: Page, tag: string) {
  await login(page, tag);
  const map = await createMap(page, "旅行", TRIP);
  await page.goto(`/m/${map.id}`);
  await expect(node(page, "京都")).toBeVisible();
  await settle(page);
  await tap(page, page.getByRole("button", { name: "メニュー" }));
  await tap(page, page.getByRole("menuitem", { name: "共有" }));
  const sw = page.getByRole("dialog", { name: "共有" }).getByRole("switch", { name: "一緒に書く" });
  await tap(page, sw);
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("button", { name: "書けるリンクを送る" })).toBeVisible();
  const token = (await getMap(page, map.id)).editToken!;
  expect(token).toBeTruthy();
  // 送ろうとしたリンク(スマホは共有の画面・パソコンはコピー)が、書けるリンクになっている
  const shared = await page.evaluate(() => (window as unknown as { __shared?: string[] }).__shared ?? []);
  if (shared.length) expect(shared.at(-1)).toBe(`${new URL(page.url()).origin}/j/${token}`);
  await closeSheet(page);
  return { id: map.id, token };
}

/** 2人目(別のブラウザ)が書けるリンクから入る */
async function friendJoins(browser: Browser, token: string, id: string, tag: string) {
  const ctx = await browser.newContext({ ...(test.info().project.use as object) });
  const p2 = await ctx.newPage();
  await p2.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => {} });
  });
  await login(p2, tag);
  await p2.goto(`/j/${token}`);
  await expect(p2).toHaveURL(new RegExp(`/m/${id}$`));
  await expect(node(p2, "京都")).toBeVisible();
  await settle(p2);
  return { ctx, p2 };
}

test("一緒に書く: 書けるリンクで入った人と、書いた物がすぐ互いの画面に出る", async ({ page, browser, errors }) => {
  const { id, token } = await ownerShares(page, "owner");
  const { ctx, p2 } = await friendJoins(browser, token, id, "friend");
  const p2errors: string[] = [];
  p2.on("pageerror", (e) => p2errors.push(e.message));

  // いま開いている人の顔が、互いに出る
  await expect(peopleHere(page)).toHaveCount(1);
  await expect(peopleHere(p2)).toHaveCount(1);
  // 入った人のメニューには「抜ける」だけ(消す・共有は無い)
  await tap(p2, p2.getByRole("button", { name: "メニュー" }));
  await expect(p2.getByRole("menuitem", { name: "抜ける" })).toBeVisible();
  await expect(p2.getByRole("menuitem", { name: "マップを削除" })).toHaveCount(0);
  await expect(p2.getByRole("menuitem", { name: "共有" })).toHaveCount(0);
  await tap(p2, p2.getByRole("button", { name: "メニュー" }));

  // 2人目が選んだ箱に、持ち主の画面で色の輪が付く
  await select(p2, node(p2, "予算"));
  await expect(node(page, "予算")).toHaveClass(/\bpeer\b/);

  // 2人目が足す → 持ち主の画面にすぐ出る
  await tap(p2, p2.getByRole("button", { name: "右に足す" }));
  await expect(editing(p2)).toBeFocused();
  await p2.keyboard.type("交通費");
  await p2.keyboard.press("Enter");
  await p2.keyboard.press("Escape");
  await expect(node(page, "交通費")).toBeVisible();

  // 持ち主が書き換える → 2人目の画面にすぐ出る
  await select(page, node(page, "京都"));
  await tap(page, node(page, "京都"));
  await expect(editing(page)).toBeFocused();
  await page.keyboard.type("と奈良");
  await page.keyboard.press("Enter");
  await expect(node(p2, "京都と奈良")).toBeVisible();

  await waitSaved(page);
  await waitSaved(p2);
  const saved = await getMap(page, id);
  expect(saved.doc.nodes.map((n) => n.t)).toEqual(expect.arrayContaining(["交通費", "京都と奈良"]));
  expect(saved.members.map((m) => m.name)).toHaveLength(1);
  expect((await getMap(p2, id)).role).toBe("edit");

  // 持ち主の共有のシートに、入った人の顔が出る
  await tap(page, page.getByRole("button", { name: "メニュー" }));
  await tap(page, page.getByRole("menuitem", { name: "共有" }));
  await expect(page.getByRole("group", { name: "書ける人" }).getByRole("img")).toHaveCount(2);
  await noOverflow(page);

  // オフにすると、開いていた2人目は一覧へ戻され、もう入れない
  await tap(page, page.getByRole("switch", { name: "一緒に書く" }));
  await expect(p2).toHaveURL(/\/$/);
  await expect(p2.locator(".toast")).toContainText("書けなくなりました");
  await expect(p2.locator(".card")).toHaveCount(0);
  await p2.goto(`/j/${token}`);
  await expect(p2.getByText("このリンクは使えません")).toBeVisible();
  expect((await p2.request.get(`/api/maps/${id}`)).status()).toBe(404);
  expect(p2errors).toEqual([]);
  await ctx.close();
  expect(errors).toEqual([]);
});

test("一緒に書く: 同時に書いても全員が同じ形になり、自分の「元に戻す」で相手の書き込みは消えない", async ({ page, browser, errors }) => {
  const { id, token } = await ownerShares(page, "owner2");
  const { ctx, p2 } = await friendJoins(browser, token, id, "friend2");

  // ほぼ同時に、同じ枝へ足す
  await select(page, node(page, "持ち物"));
  await select(p2, node(p2, "持ち物"));
  await tap(page, page.getByRole("button", { name: "右に足す" }));
  await tap(p2, p2.getByRole("button", { name: "右に足す" }));
  await page.keyboard.type("財布");
  await p2.keyboard.type("傘");
  await Promise.all([page.keyboard.press("Enter"), p2.keyboard.press("Enter")]);
  await Promise.all([page.keyboard.press("Escape"), p2.keyboard.press("Escape")]);
  for (const p of [page, p2]) {
    await expect(node(p, "財布")).toBeVisible();
    await expect(node(p, "傘")).toBeVisible();
  }

  // 持ち主が足した物を、2人目が書き換える → 持ち主が「元に戻す」と、自分が足した「財布」だけが消える
  await select(p2, node(p2, "カメラ"));
  await tap(p2, node(p2, "カメラ"));
  await expect(editing(p2)).toBeFocused();
  await p2.keyboard.type("と三脚");
  await p2.keyboard.press("Enter");
  await expect(node(page, "カメラと三脚")).toBeVisible();
  await tap(page, page.getByRole("button", { name: "元に戻す" }));
  for (const p of [page, p2]) {
    await expect(node(p, "財布")).toHaveCount(0);
    await expect(node(p, "カメラと三脚")).toBeVisible();
    await expect(node(p, "傘")).toBeVisible();
  }

  // 片方が枝ごと消す間に、もう片方がその中を書き換えても、最後は同じ形
  await select(p2, node(p2, "金沢"));
  await tap(p2, node(p2, "金沢"));
  await p2.keyboard.type("と能登");
  await select(page, node(page, "行き先"));
  await tap(page, page.getByRole("button", { name: "消す" }));
  await p2.keyboard.press("Enter");
  await waitSaved(page);
  await waitSaved(p2);
  await settle(page);
  await settle(p2);
  const texts = (p: Page) => p.locator(".mm-node:not(.leaving) .mm-tx").allInnerTexts().then((t) => t.sort());
  await expect.poll(async () => JSON.stringify(await texts(p2))).toBe(JSON.stringify(await texts(page)));
  expect(await texts(page)).not.toContain("行き先");
  const server = await getMap(page, id);
  expect(server.doc.nodes.map((n) => n.t).sort()).toEqual((await texts(page)).filter((t) => t !== "旅行"));
  await ctx.close();
  expect(errors).toEqual([]);
});

test("一緒に書く: 入った人の一覧に印付きで出て、抜けると消える。ログイン前はログインの後に戻る", async ({ page, browser, errors }) => {
  const { id, token } = await ownerShares(page, "owner3");
  const { ctx, p2 } = await friendJoins(browser, token, id, "friend3");
  await tap(p2, p2.getByRole("button", { name: "戻る" }));
  await expect(p2.locator(".card.shared")).toHaveCount(1);
  await tap(p2, p2.locator(".card.shared"));
  await expect(p2).toHaveURL(new RegExp(`/m/${id}$`));
  await tap(p2, p2.getByRole("button", { name: "メニュー" }));
  await tap(p2, p2.getByRole("menuitem", { name: "抜ける" }));
  await expect(p2).toHaveURL(/\/$/);
  await expect(p2.locator(".card")).toHaveCount(0);
  // 持ち主のマップは残る
  expect((await getMap(page, id)).doc.nodes.length).toBe(TRIP.length);
  expect((await getMap(page, id)).members).toHaveLength(0);
  await ctx.close();

  // ログインしていない人が書けるリンクを開く → Google のボタンが、ログインの後にこのリンクへ戻る
  const g = await browser.newContext({ ...(test.info().project.use as object) });
  const gp = await g.newPage();
  await gp.goto(`/j/${token}`);
  const btn = gp.getByRole("link", { name: "Googleでログイン" });
  await expect(btn).toBeVisible();
  expect(await btn.getAttribute("href")).toBe(`/api/auth/login?r=${encodeURIComponent(`/j/${token}`)}`);
  const res = await gp.request.get(`/api/auth/login?r=${encodeURIComponent(`/j/${token}`)}`, { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers()["set-cookie"]).toContain(`~j~${token}`);
  // 決まった形でない戻り先は使わない
  const bad = await gp.request.get(`/api/auth/login?r=${encodeURIComponent("//evil.example/x")}`, { maxRedirects: 0 });
  expect(bad.headers()["set-cookie"]).not.toContain("evil");
  // ログインしないと、入れない・つなげない
  expect((await gp.request.post(`/api/join/${token}`, { headers: { "X-MM": "1" } })).status()).toBe(401);
  await g.close();
  expect(errors).toEqual([]);
});

test("一緒に書く: 部屋の通信は、ほかのサイトの画面や、入っていない人からはつながらない", async ({ page, browser, errors }) => {
  const { id } = await ownerShares(page, "owner4");
  const stranger = await browser.newContext();
  const sp = await stranger.newPage();
  await login(sp, "stranger");
  const base = new URL(page.url()).origin;
  const live = `${base.replace(/^http/, "ws")}/api/maps/${id}/live`;
  // 入っていない人
  await sp.goto(base + "/privacy");
  const strangerResult = await sp.evaluate(
    (url) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(url);
        ws.onmessage = () => resolve("message");
        ws.onclose = (e) => resolve(`close ${e.code}`);
        setTimeout(() => resolve("timeout"), 5000);
      }),
    live,
  );
  expect(strangerResult).not.toBe("message");
  expect((await sp.request.get(`/api/maps/${id}`)).status()).toBe(404);
  expect((await sp.request.post(`/api/maps/${id}/ops`, { data: { batches: [{ b: "x1", ops: [{ k: "T", t: "乗っ取り" }] }] }, headers: { "X-MM": "1" } })).status()).toBe(404);
  // 持ち主のクッキーでも、別のサイト(Origin が違う)からはつながらない。同じサイトからならつながる
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const tryLive = (origin: string) =>
    new Promise<string>((resolve) => {
      const WS = globalThis.WebSocket as unknown as new (u: string, o: unknown) => WebSocket;
      const ws = new WS(live, { headers: { Cookie: cookie, Origin: origin } });
      ws.onmessage = (e) => {
        resolve(String(e.data).startsWith('{"t":"hello"') ? "hello" : "message");
        ws.close();
      };
      ws.onerror = () => resolve("error");
      setTimeout(() => resolve("timeout"), 5000);
    });
  expect(await tryLive("https://evil.example")).toBe("error");
  expect(await tryLive(base)).toBe("hello");
  expect((await getMap(page, id)).title).toBe("旅行");
  await stranger.close();
  expect(errors).toEqual([]);
});
