import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { aiIdeas, countAiUse } from "./ai";
import {
  OIDC_COOKIE,
  SESSION_COOKIE,
  canSignIn,
  createSession,
  deleteSession,
  googleAuthUrl,
  oidcCookie,
  randomSecret,
  sessionCookie,
  upsertUser,
  userFromSession,
  verifyIdToken,
} from "./auth";
import { HttpError, type Env, type User } from "./env";
import { ConflictError, createMap, deleteMap, getMap, getShared, listMaps, restoreMap, saveMap, setShare } from "./maps";

type AppEnv = { Bindings: Env; Variables: { user: User } };

const app = new Hono<AppEnv>();

const isLocalHost = (url: string) => {
  const h = new URL(url).hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
};
const isHttps = (url: string) => new URL(url).protocol === "https:";

app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
});

app.onError((err, c) => {
  if (err instanceof ConflictError) return c.json({ error: err.message, map: err.map }, 409);
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

// ---- だれでも見られる口 ----
app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/api/config", (c) =>
  c.json({
    googleReady: !!c.env.GOOGLE_CLIENT_ID,
    devLogin: c.env.DEV_LOGIN === "1" && isLocalHost(c.req.url),
  }),
);

// Google でログイン: ボタン(ただのリンク) → Google でアカウントを選ぶ → 下の戻り口(POST) → 一覧へ
app.get("/api/auth/login", (c) => {
  const origin = new URL(c.req.url).origin;
  if (!c.env.GOOGLE_CLIENT_ID) return c.redirect(`${origin}/?login=off`);
  const state = randomSecret(16);
  const nonce = randomSecret(16);
  c.header("Set-Cookie", oidcCookie(`${state}.${nonce}`));
  return c.redirect(googleAuthUrl(c.env, origin, state, nonce));
});

app.post("/api/auth/callback", async (c) => {
  const origin = new URL(c.req.url).origin;
  const done = (r?: string) => {
    c.header("Set-Cookie", oidcCookie("", 0), { append: true });
    return c.redirect(r ? `${origin}/?login=${r}` : `${origin}/`, 303);
  };
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const [state, nonce] = String(getCookie(c, OIDC_COOKIE) ?? "").split(".");
  if (!state || form.state !== state) return done("error");
  if (form.error) return done("cancel");
  const idToken = typeof form.id_token === "string" ? form.id_token : "";
  if (!idToken) return done("error");
  try {
    const profile = await verifyIdToken(c.env, idToken, nonce ?? "");
    if (!canSignIn(c.env, profile.email)) return done("denied");
    const user = await upsertUser(c.env, profile);
    const secret = await createSession(c.env, user.id);
    c.header("Set-Cookie", sessionCookie(secret, isHttps(c.req.url)), { append: true });
    return done();
  } catch (e) {
    console.error("google login failed", e instanceof Error ? e.message : e);
    return done("error");
  }
});

// 試し用ログイン: DEV_LOGIN=1 かつ localhost の時だけ開く(本番では閉じている)
app.post("/api/auth/dev", async (c) => {
  if (c.env.DEV_LOGIN !== "1" || !isLocalHost(c.req.url)) throw new HttpError(404, "not found");
  const body = await c.req.json<{ email?: string; name?: string }>().catch(() => ({}) as { email?: string; name?: string });
  const email = (body.email || "tester@example.test").toLowerCase();
  const user = await upsertUser(c.env, { email, name: body.name || "テスト", picture: "" });
  const secret = await createSession(c.env, user.id);
  c.header("Set-Cookie", sessionCookie(secret, isHttps(c.req.url)));
  return c.json({ user });
});

app.post("/api/auth/logout", async (c) => {
  if (c.req.header("X-MM") !== "1") throw new HttpError(403, "forbidden");
  const secret = getCookie(c, SESSION_COOKIE);
  if (secret) await deleteSession(c.env, secret);
  c.header("Set-Cookie", sessionCookie("", isHttps(c.req.url), 0));
  return c.json({ ok: true });
});

// 見るだけのリンク(ログインなし)
app.get("/api/share/:token", async (c) => c.json(await getShared(c.env, c.req.param("token"))));

// ---- ここから先はログインが要る ----
async function resolveUser(c: Context<AppEnv>): Promise<boolean> {
  const secret = getCookie(c, SESSION_COOKIE);
  if (!secret) return false;
  const user = await userFromSession(c.env, secret);
  if (!user) return false;
  c.set("user", user);
  return true;
}

app.use("/api/*", async (c, next) => {
  if (!(await resolveUser(c))) return c.json({ error: "unauthorized" }, 401);
  // 書き換えは、同じ画面からの呼び出しだけ通す(CSRF よけ)
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("X-MM") !== "1") {
    return c.json({ error: "forbidden" }, 403);
  }
  await next();
});

app.get("/api/me", (c) => c.json({ user: c.get("user") }));

app.get("/api/maps", async (c) => c.json({ maps: await listMaps(c.env, c.get("user").id) }));

app.post("/api/maps", async (c) => {
  const body = await c.req.json<{ doc?: unknown }>().catch(() => ({}) as { doc?: unknown });
  return c.json({ map: await createMap(c.env, c.get("user").id, body.doc) }, 201);
});

app.get("/api/maps/:id", async (c) => c.json({ map: await getMap(c.env, c.get("user").id, c.req.param("id")) }));

app.put("/api/maps/:id", async (c) => {
  const body = await c.req.json<{ doc?: unknown; version?: unknown }>().catch(() => {
    throw new HttpError(400, "invalid json");
  });
  try {
    return c.json(await saveMap(c.env, c.get("user").id, c.req.param("id"), body));
  } catch (e) {
    if (e instanceof Error && !(e instanceof HttpError)) throw new HttpError(400, e.message);
    throw e;
  }
});

app.delete("/api/maps/:id", async (c) => {
  await deleteMap(c.env, c.get("user").id, c.req.param("id"));
  return c.json({ ok: true });
});

app.post("/api/maps/:id/restore", async (c) => {
  await restoreMap(c.env, c.get("user").id, c.req.param("id"));
  return c.json({ ok: true });
});

app.post("/api/maps/:id/share", async (c) => {
  const body = await c.req.json<{ on?: boolean }>().catch(() => ({}) as { on?: boolean });
  return c.json({ shareToken: await setShare(c.env, c.get("user").id, c.req.param("id"), body.on !== false) });
});

app.post("/api/ai/ideas", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
  await countAiUse(c.env, c.get("user").id);
  return c.json({ ideas: await aiIdeas(c.env, body) });
});

app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

export default app;
