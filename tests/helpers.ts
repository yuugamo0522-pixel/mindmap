import { expect, test as base, type Locator, type Page } from "@playwright/test";

let seq = 0;
export function uniqueEmail(tag: string) {
  return `${tag}-${Date.now()}-${seq++}@example.test`;
}

/** 試し用ログイン(手元のテストだけで開く口)で入る */
export async function login(page: Page, tag = "u") {
  const email = uniqueEmail(tag);
  const res = await page.request.post("/api/auth/dev", { data: { email, name: "ゆう" } });
  expect(res.ok()).toBeTruthy();
  return email;
}

export interface SampleNode {
  i: string;
  p: string;
  t: string;
  c?: number;
  s?: "l" | "r";
}

/** API でマップを1枚作る */
export async function createMap(page: Page, title: string, nodes: SampleNode[] = [], layout: "both" | "right" = "both") {
  const res = await page.request.post("/api/maps", {
    data: { doc: { v: 1, title, nodes, layout } },
    headers: { "X-MM": "1" },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).map as { id: string; version: number };
}

export async function getMap(page: Page, id: string) {
  const res = await page.request.get(`/api/maps/${id}`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()).map as {
    id: string;
    title: string;
    version: number;
    role: "owner" | "edit";
    shareToken: string | null;
    editToken: string | null;
    members: { id: string; name: string }[];
    doc: { title: string; nodes: SampleNode[]; layout?: string; collapsed?: string[] };
  };
}

export const node = (page: Page, text: string) =>
  page.locator(".mm-node:not(.leaving)").filter({ has: page.locator(".mm-tx", { hasText: new RegExp(`^${text}$`) }) });

/** 出てくる途中・動いている途中に押さないよう、位置が2回続けて同じになるまで待つ */
/** 動きが止まり、まん中が画面の中にある所まで待つ(下から上がってくるシートなどを、出切る前に押さない) */
async function stableBox(page: Page, target: Locator, onScreen = true) {
  const vp = onScreen ? page.viewportSize() : null;
  const inside = (b: { x: number; y: number; width: number; height: number }) =>
    !vp || (b.x + b.width / 2 >= 0 && b.x + b.width / 2 <= vp.width && b.y + b.height / 2 >= 0 && b.y + b.height / 2 <= vp.height);
  let box = await target.boundingBox();
  let same = 0;
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(50);
    const next = await target.boundingBox();
    if (box && next && Math.abs(box.x - next.x) < 0.5 && Math.abs(box.y - next.y) < 0.5 && Math.abs(box.width - next.width) < 0.5) same++;
    else same = 0;
    box = next;
    if (box && same >= 2 && inside(box)) return box;
  }
  return box;
}

/**
 * 箱が画面の外(や上下のボタンの下)にある時は、人と同じように何も無い所を引っぱって地図をずらす。
 * ずらした時は true。
 */
export async function bringIntoView(page: Page, target: Locator) {
  const vp = await page.locator(".mm-viewport").boundingBox();
  const b = await stableBox(page, target, false);
  if (!vp || !b) throw new Error("no box");
  const left = vp.x + 16;
  const right = vp.x + vp.width - 16;
  const top = vp.y + 96;
  const bottom = vp.y + vp.height - 160;
  let dx = 0;
  let dy = 0;
  if (b.x < left) dx = left - b.x;
  else if (b.x + b.width > right) dx = right - (b.x + b.width);
  if (b.y < top) dy = top - b.y;
  else if (b.y + b.height > bottom) dy = bottom - (b.y + b.height);
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return false;
  // 小さすぎると「押した」扱いになるので、10px より短い時は少し多めにずらす
  if (dx && Math.abs(dx) < 10) dx = Math.sign(dx) * 10;
  if (dy && Math.abs(dy) < 10) dy = Math.sign(dy) * 10;
  const start = await page.evaluate(
    ({ dx, dy }) => {
      const vpEl = document.querySelector(".mm-viewport")!;
      const W = innerWidth;
      const H = innerHeight;
      const empty = (x: number, y: number) => {
        const el = document.elementFromPoint(x, y);
        return !!el && (el === vpEl || el.classList.contains("mm-world") || el.classList.contains("mm-layer") || !!el.closest(".mm-links"));
      };
      for (let y = 110; y < H - 170; y += 20) {
        for (let x = 20; x < W - 20; x += 20) {
          const ex = x + dx;
          const ey = y + dy;
          if (ex < 8 || ex > W - 8 || ey < 100 || ey > H - 170) continue;
          if (empty(x, y)) return { x, y };
        }
      }
      return null;
    },
    { dx, dy },
  );
  if (!start) throw new Error("地図をずらす場所が見つかりません");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(start.x + (dx * i) / 8, start.y + (dy * i) / 8);
  await page.mouse.up();
  await settle(page);
  return true;
}

/**
 * Playwright の WebKit(iPhone の見本)は指の合図(touch・pointer の touch)を出せないので、
 * iPhone の Safari が出すのと同じ pointer の合図(pointerType: "touch")を画面の中で作って送る。
 */
export async function fakeTouch(page: Page, kind: "down" | "move" | "up", pts: { id: number; x: number; y: number }[]) {
  await page.evaluate(
    ({ kind, pts }) => {
      const vp = document.querySelector(".mm-viewport")!;
      for (const p of pts) {
        const target = kind === "down" ? (document.elementFromPoint(p.x, p.y) ?? vp) : vp;
        target.dispatchEvent(
          new PointerEvent(`pointer${kind}`, {
            pointerId: p.id,
            pointerType: "touch",
            isPrimary: p.id === 1,
            clientX: p.x,
            clientY: p.y,
            buttons: kind === "up" ? 0 : 1,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    },
    { kind, pts },
  );
}

/** スマホは本物の指で、パソコンはマウスで押す */
export async function tap(page: Page, target: Locator) {
  await target.waitFor({ state: "visible" });
  if (await target.evaluate((el) => el.classList.contains("mm-node"))) await bringIntoView(page, target);
  const box = await stableBox(page, target);
  if (!box) throw new Error("no box");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (await isTouch(page)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

export async function isTouch(page: Page) {
  return page.evaluate(() => navigator.maxTouchPoints > 0);
}

/** 横にはみ出していないか */
export async function noOverflow(page: Page) {
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(w[0]).toBeLessThanOrEqual(w[1]);
}

/** 地図のカメラと箱の動き(ばね)が止まり、0.3秒たっても動き出さないところまで待つ */
export async function settle(page: Page) {
  let still = 0;
  const t0 = Date.now();
  while (still < 4) {
    if (Date.now() - t0 > 10_000) throw new Error("地図の動きが止まりません");
    const moving = await page.evaluate(() => !!document.querySelector(".mm-viewport")?.hasAttribute("data-moving"));
    still = moving ? 0 : still + 1;
    await page.waitForTimeout(80);
  }
}

/** 箱を選ぶ(もう選んでいる時は押さない。押すと書く状態になるため) */
export async function select(page: Page, target: Locator) {
  await settle(page);
  if (!/\bsel\b/.test((await target.getAttribute("class")) ?? "")) await tap(page, target);
  await expect(target).toHaveClass(/\bsel\b/);
}

/** 地図の今の拡大率 */
export async function zoomOf(page: Page) {
  return page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector(".mm-world")!).transform).a);
}

export function isChromium(page: Page) {
  return page.context().browser()?.browserType().name() === "chromium";
}

/** 保存が終わるのを待つ(右上の点が緑) */
export async function waitSaved(page: Page) {
  await expect(page.getByRole("img", { name: "保存済み" })).toBeVisible();
  await page.waitForTimeout(900);
  await expect(page.getByRole("img", { name: "保存済み" })).toBeVisible();
}

/** 画面のエラーを集めて、最後に0件か確かめる */
/** 共有のシートを閉じる(シートの外の上の方を押す) */
export async function closeSheet(page: Page) {
  if (await isTouch(page)) await page.touchscreen.tap(30, 70);
  else await page.mouse.click(30, 70);
  await expect(page.getByRole("dialog", { name: "共有" })).toHaveCount(0);
}

export const test = base.extend<{ errors: string[] }>({
  page: async ({ page }, use) => {
    // スマホの「共有」画面(navigator.share)は、試しでは開かずに、送ろうとしたリンクを控える
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (d: { url?: string }) => {
          (window as unknown as { __shared: string[] }).__shared = [...((window as unknown as { __shared?: string[] }).__shared ?? []), d.url ?? ""];
        },
      });
    });
    await use(page);
  },
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => {
      // Playwright 自身が押す前に「押す先」を調べる処理(expectHitTarget)が WebKit で出すエラーは、アプリの物ではない
      if (/expectHitTarget/.test(e.stack ?? "")) return;
      errors.push(`pageerror: ${e.message}`);
    });
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const t = m.text();
      // ログイン前の 401・消したマップの 404・わざと返す 429 は想定どおり
      if (/\b(401|404|409|429)\b/.test(t) || t.includes("Unauthorized") || t.includes("Not Found")) return;
      errors.push(`console: ${t}`);
    });
    await use(errors);
    expect(errors, errors.join("\n")).toEqual([]);
  },
});

export { expect };
