import { expect, test } from "@playwright/test";

// 本番だけで確かめること(npm run test:prod)。マップは作らない。
// 別の場所(会社など)を確かめる時は MM_BASE・MM_CLIENT_ID・MM_PRIVACY_URL で差し替える
const CLIENT_ID = process.env.MM_CLIENT_ID || "5260208994-rbq4bvb546l1sk6rmlacv7t2bsj9eiuo.apps.googleusercontent.com";
const PRIVACY_URL = process.env.MM_PRIVACY_URL || "https://mindmap.jikanwari.workers.dev/privacy";

test("ログイン画面は Google のボタンだけで、横にはみ出さず、エラーも出ない", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/\b401\b|Unauthorized/.test(m.text())) errors.push(m.text());
  });
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Googleでログイン" })).toBeVisible();
  expect((await page.locator("main").innerText()).replace(/\s+/g, "")).toBe("Googleでログイン");
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(w[0]).toBeLessThanOrEqual(w[1]);
  expect(errors).toEqual([]);
});

test("Google へ本番のクライアント ID と戻り口で送り、Google 側で設定の誤りが出ない", async ({ page, baseURL }) => {
  const res = await page.request.get("/api/auth/login", { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  const q = new URL(res.headers()["location"]).searchParams;
  expect(q.get("client_id")).toBe(CLIENT_ID);
  expect(q.get("redirect_uri")).toBe(`${baseURL}/api/auth/callback`);
  expect(q.get("response_type")).toBe("id_token");
  expect(q.get("response_mode")).toBe("form_post");
  expect(q.get("scope")).toBe("openid email profile");

  // 本物の Google の画面を開く: 戻り口の登録漏れ(redirect_uri_mismatch)などがあれば、ここでエラーの画面になる
  await page.goto("/api/auth/login");
  await page.waitForURL(/accounts\.google\.com/);
  await expect(page.getByRole("textbox", { name: /メールアドレス|Email/ })).toBeVisible();
  // 同意画面のプライバシーの案内が、このアプリのページを指している
  await expect(page.locator(`a[href="${PRIVACY_URL}"]`)).toHaveCount(1);
  const text = await page.locator("body").innerText();
  expect(text).not.toMatch(/redirect_uri_mismatch|invalid_client|invalid_request|Error 400|エラー 400|アクセスをブロック/);
});

test("試し用ログインは本番では閉じていて、ログイン前は何も読めない", async ({ page }) => {
  expect((await page.request.post("/api/auth/dev", { data: { email: "x@example.test" } })).status()).toBe(404);
  expect((await page.request.get("/api/me")).status()).toBe(401);
  expect((await page.request.get("/api/maps")).status()).toBe(401);
  // 偽の証明書は入れない
  const r = await page.request.post("/api/auth/callback", {
    form: { state: "abc", id_token: "eyJhbGciOiJSUzI1NiJ9.e30.c2ln" },
    headers: { Cookie: "mm_oidc=abc.nonce1" },
    maxRedirects: 0,
  });
  expect(new URL(r.headers()["location"]).search).toBe("?login=error");
  expect((await page.request.get("/api/me")).status()).toBe(401);
});

test("一緒に書く: ログイン前は部屋にも入れず、書けるリンクはログインの後にそのリンクへ戻る", async ({ page }) => {
  const id = "abcdefgh12345678";
  const token = "A".repeat(24);
  expect((await page.request.get(`/api/maps/${id}/live`)).status()).toBe(401);
  expect((await page.request.post(`/api/maps/${id}/ops`, { headers: { "X-MM": "1" }, data: { batches: [] } })).status()).toBe(401);
  expect((await page.request.post(`/api/join/${token}`, { headers: { "X-MM": "1" } })).status()).toBe(401);
  // 書けるリンクから来た人は、Google から戻った後にそのリンクへ戻る(戻り先は決まった形だけ)
  const go = await page.request.get(`/api/auth/login?r=${encodeURIComponent(`/j/${token}`)}`, { maxRedirects: 0 });
  expect(go.status()).toBe(302);
  expect(go.headers()["set-cookie"]).toContain(`~j~${token}`);
  const bad = await page.request.get(`/api/auth/login?r=${encodeURIComponent("https://evil.example/")}`, { maxRedirects: 0 });
  expect(bad.headers()["set-cookie"]).not.toContain("evil");
  // 書けるリンクの画面は、ログインのボタンだけ
  await page.goto(`/j/${token}`);
  await expect(page.getByRole("link", { name: "Googleでログイン" })).toHaveAttribute("href", `/api/auth/login?r=${encodeURIComponent(`/j/${token}`)}`);
});

test("守りの印・プライバシーのページ・アプリのアイコンが出ている", async ({ page }) => {
  const home = await page.request.get("/");
  const h = home.headers();
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["x-content-type-options"]).toBe("nosniff");

  const privacy = await page.request.get("/privacy");
  expect(privacy.status()).toBe(200);
  expect(await privacy.text()).toContain("プライバシーについて");
  expect(await privacy.text()).toContain("一緒に書く");

  for (const p of ["/manifest.webmanifest", "/icon.svg", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"]) {
    expect((await page.request.get(p)).status(), p).toBe(200);
  }
});
