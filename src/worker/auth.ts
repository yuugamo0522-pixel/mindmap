import { createRemoteJWKSet, jwtVerify } from "jose";
import { HttpError, type Env, type User } from "./env";

/**
 * Google ログイン(OpenID Connect・合言葉なし)。
 * 1. /api/auth/login で state と nonce をクッキーに置き、Google のアカウント選びへ送る
 * 2. Google が本人確認の札(id_token)を /api/auth/callback へ POST で返す(form_post)
 * 3. 札の署名を Google の公開鍵で確かめ、宛先(aud)・発行元(iss)・期限・nonce を照らす
 * クライアントシークレットを使わないので、鍵を保存・受け渡しする場面が無い。
 */

export const SESSION_COOKIE = "mm_session";
export const OIDC_COOKIE = "mm_oidc";
const SESSION_DAYS = 60;
const DAY = 24 * 60 * 60 * 1000;

const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomSecret(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function googleAuthUrl(env: Env, origin: string, state: string, nonce: string): string {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  u.searchParams.set("redirect_uri", `${origin}/api/auth/callback`);
  u.searchParams.set("response_type", "id_token");
  u.searchParams.set("response_mode", "form_post");
  u.searchParams.set("scope", "openid email profile");
  u.searchParams.set("state", state);
  u.searchParams.set("nonce", nonce);
  u.searchParams.set("prompt", "select_account");
  return u.toString();
}

export async function verifyIdToken(env: Env, idToken: string, nonce: string) {
  if (!env.GOOGLE_CLIENT_ID) throw new HttpError(503, "Google login is not configured");
  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, GOOGLE_JWKS, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: env.GOOGLE_CLIENT_ID,
    }));
  } catch {
    throw new HttpError(401, "invalid id_token");
  }
  if (!nonce || payload.nonce !== nonce) throw new HttpError(401, "nonce mismatch");
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (!email || payload.email_verified !== true) throw new HttpError(401, "email not verified");
  return {
    email,
    name: typeof payload.name === "string" ? payload.name : "",
    picture: typeof payload.picture === "string" ? payload.picture : "",
  };
}

export function canSignIn(env: Env, email: string): boolean {
  const list = (env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length === 0 || list.includes(email.toLowerCase());
}

export async function upsertUser(env: Env, p: { email: string; name: string; picture: string }): Promise<User> {
  const existing = await env.DB.prepare(`SELECT id, email, name, picture FROM users WHERE email = ?`)
    .bind(p.email)
    .first<User>();
  if (existing) {
    if (existing.name !== p.name || existing.picture !== p.picture) {
      await env.DB.prepare(`UPDATE users SET name = ?, picture = ? WHERE id = ?`)
        .bind(p.name, p.picture, existing.id)
        .run();
    }
    return { ...existing, name: p.name, picture: p.picture };
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO users (id, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(id, p.email, p.name, p.picture, Date.now())
    .run();
  return { id, ...p };
}

export async function createSession(env: Env, userId: string): Promise<string> {
  const secret = randomSecret();
  await env.DB.prepare(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`)
    .bind(await sha256(secret), userId, Date.now() + SESSION_DAYS * DAY)
    .run();
  return secret;
}

export async function userFromSession(env: Env, secret: string): Promise<User | null> {
  const id = await sha256(secret);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.picture, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  )
    .bind(id)
    .first<User & { expires_at: number }>();
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at < now) {
    await env.DB.prepare(`DELETE FROM sessions WHERE id = ?`).bind(id).run();
    return null;
  }
  // 使っている間は伸ばす(残り30日を切ったら)
  if (row.expires_at - now < (SESSION_DAYS / 2) * DAY) {
    await env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE id = ?`)
      .bind(now + SESSION_DAYS * DAY, id)
      .run();
  }
  return { id: row.id, email: row.email, name: row.name, picture: row.picture };
}

export async function deleteSession(env: Env, secret: string) {
  await env.DB.prepare(`DELETE FROM sessions WHERE id = ?`).bind(await sha256(secret)).run();
}

export function sessionCookie(secret: string, secure: boolean, maxAgeSec = SESSION_DAYS * 86400) {
  return [
    `${SESSION_COOKIE}=${secret}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * Google からの戻り(form_post)は別サイトからの POST なので、SameSite=Lax のクッキーは届かない。
 * state と nonce を入れる短い命のクッキーだけ SameSite=None; Secure にする(localhost も Secure を受け付ける)。
 */
export function oidcCookie(value: string, maxAgeSec = 600) {
  return [`${OIDC_COOKIE}=${value}`, "Path=/api/auth", "HttpOnly", "SameSite=None", "Secure", `Max-Age=${maxAgeSec}`].join(
    "; ",
  );
}
