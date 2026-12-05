import { expect, login, noOverflow, test } from "./helpers";

test("ログイン画面は Google のボタンだけ", async ({ page, errors }) => {
  await page.goto("/");
  const btn = page.getByRole("link", { name: "Googleでログイン" });
  await expect(btn).toBeVisible();
  await expect(btn).toHaveAttribute("href", "/api/auth/login");
  // 余計な文は置かない: 見える文字はボタンの中だけ
  const text = (await page.locator("main").innerText()).replace(/\s+/g, "");
  expect(text).toBe("Googleでログイン");
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test("ログインの入口は Google へ正しい印を付けて送る(合言葉=シークレットは使わない)", async ({ page, baseURL }) => {
  const res = await page.request.get("/api/auth/login", { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  const loc = new URL(res.headers()["location"]);
  expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  const q = loc.searchParams;
  expect(q.get("client_id")).toBeTruthy();
  expect(q.get("redirect_uri")).toBe(`${baseURL}/api/auth/callback`);
  expect(q.get("response_type")).toBe("id_token");
  expect(q.get("response_mode")).toBe("form_post");
  expect(q.get("scope")).toBe("openid email profile");
  expect(q.get("state")?.length).toBeGreaterThan(15);
  expect(q.get("nonce")?.length).toBeGreaterThan(15);
  const cookie = res.headers()["set-cookie"];
  expect(cookie).toContain(`mm_oidc=${q.get("state")}.${q.get("nonce")}`);
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=None");
  expect(cookie).toContain("Secure");
});

test("戻り口は、印が合わない・偽の証明書・取り消しを入れない", async ({ page }) => {
  const post = (form: Record<string, string>, cookie?: string) =>
    page.request.post("/api/auth/callback", {
      form,
      headers: cookie ? { Cookie: `mm_oidc=${cookie}` } : {},
      maxRedirects: 0,
    });
  const where = (r: Awaited<ReturnType<typeof post>>) => new URL(r.headers()["location"]).search;

  let r = await post({ state: "abc", id_token: "x" });
  expect(r.status()).toBe(303);
  expect(where(r)).toBe("?login=error");

  r = await post({ state: "zzz", id_token: "x" }, "abc.nonce1");
  expect(where(r)).toBe("?login=error");

  r = await post({ state: "abc", id_token: "eyJhbGciOiJSUzI1NiJ9.e30.c2ln" }, "abc.nonce1");
  expect(where(r)).toBe("?login=error");

  r = await post({ state: "abc", error: "access_denied" }, "abc.nonce1");
  expect(where(r)).toBe("?login=cancel");

  // セッションは作られていない
  expect((await page.request.get("/api/me")).status()).toBe(401);
});

test("ログインに失敗した時は、短い知らせだけ出してアドレスを戻す", async ({ page }) => {
  await page.goto("/?login=error");
  await expect(page.getByText("ログインできませんでした")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/?login=cancel");
  await expect(page.getByRole("link", { name: "Googleでログイン" })).toBeVisible();
  await expect(page.getByText("ログインできませんでした")).toHaveCount(0);
});

test("ログインした人はアカウントの丸からログアウトできる", async ({ page, errors }) => {
  await login(page, "logout");
  await page.goto("/");
  await page.getByRole("button", { name: "アカウント" }).click();
  await page.getByRole("menuitem", { name: "ログアウト" }).click();
  await expect(page.getByRole("link", { name: "Googleでログイン" })).toBeVisible();
  expect((await page.request.get("/api/me")).status()).toBe(401);
  expect(errors).toEqual([]);
});

test("ログインしていない人と、合図の無い書き換えは断る", async ({ page, browser }) => {
  expect((await page.request.get("/api/maps")).status()).toBe(401);
  await login(page, "csrf");
  const created = await page.request.post("/api/maps", { data: {}, headers: { "X-MM": "1" } });
  const { map } = await created.json();
  // 合図(X-MM)の無い書き換え = 別のサイトからの送信 → 断る
  const noHeader = await page.request.put(`/api/maps/${map.id}`, { data: { doc: map.doc, version: map.version } });
  expect(noHeader.status()).toBe(403);
  // 別の人には見えない・書けない
  const other = await browser.newContext();
  const op = await other.newPage();
  await login(op, "other");
  expect((await op.request.get(`/api/maps/${map.id}`)).status()).toBe(404);
  expect(
    (await op.request.put(`/api/maps/${map.id}`, { data: { doc: map.doc, version: map.version }, headers: { "X-MM": "1" } })).status(),
  ).toBe(404);
  expect((await op.request.delete(`/api/maps/${map.id}`, { headers: { "X-MM": "1" } })).status()).toBe(404);
  const list = await (await op.request.get("/api/maps")).json();
  expect(list.maps.map((m: { id: string }) => m.id)).not.toContain(map.id);
  await other.close();
});
