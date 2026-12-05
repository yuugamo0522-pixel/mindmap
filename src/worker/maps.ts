import { MAX_DOC_BYTES, emptyDoc, previewOf, sanitizeDoc, type MapDoc, type MapPreview } from "../shared/doc";
import { randomSecret } from "./auth";
import { HttpError, type Env } from "./env";

interface Row {
  id: string;
  user_id: string;
  title: string;
  doc: string;
  preview: string;
  version: number;
  share_token: string | null;
  edit_token: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface Person {
  id: string;
  name: string;
  picture: string;
}

export interface MapSummary {
  id: string;
  title: string;
  preview: MapPreview;
  updatedAt: number;
  /** 自分のマップでない時は、持ち主 */
  owner?: Person;
  /** 書ける人(持ち主を除く)の数 */
  members: number;
}

export type Role = "owner" | "edit";

export interface MapFull {
  id: string;
  title: string;
  doc: MapDoc;
  version: number;
  role: Role;
  /** 見るだけのリンク(持ち主だけに見える) */
  shareToken: string | null;
  /** 書けるリンク(持ち主だけに見える) */
  editToken: string | null;
  owner: Person;
  members: Person[];
  updatedAt: number;
}

const ID_RE = /^[a-z0-9]{8,32}$/;
const TRASH_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

function parsePreview(s: string): MapPreview {
  try {
    const p = JSON.parse(s) as MapPreview;
    if (Array.isArray(p.b) && Array.isArray(p.c) && Array.isArray(p.s)) return p;
  } catch {
    /* 下へ */
  }
  return { b: [], c: [], s: [] };
}

function docOf(r: Row): MapDoc {
  try {
    return sanitizeDoc(JSON.parse(r.doc));
  } catch {
    return emptyDoc(r.title);
  }
}

/** そのマップの部屋(Durable Object)へ頼む */
export function room(env: Env, id: string, path: string, init: RequestInit = {}) {
  const stub = env.ROOMS.get(env.ROOMS.idFromName(id));
  const headers = new Headers(init.headers);
  headers.set("X-Map", id);
  return stub.fetch(`https://room${path}`, { ...init, headers });
}

function mapId(): string {
  const a = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}

function checkId(id: string) {
  if (!ID_RE.test(id)) throw new HttpError(404, "not found");
}

export async function listMaps(env: Env, userId: string): Promise<MapSummary[]> {
  // 30日より前に消した物は、ここで片づける
  await env.DB.prepare(`DELETE FROM maps WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?`)
    .bind(userId, Date.now() - TRASH_KEEP_MS)
    .run();
  // 自分のマップと、書けるリンクから入ったマップ
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.title, m.preview, m.updated_at, m.user_id, u.name AS owner_name, u.picture AS owner_picture,
            (SELECT COUNT(*) FROM map_members mm WHERE mm.map_id = m.id) AS members
       FROM maps m JOIN users u ON u.id = m.user_id
      WHERE m.deleted_at IS NULL
        AND (m.user_id = ?1 OR m.id IN (SELECT map_id FROM map_members WHERE user_id = ?1))
      ORDER BY m.updated_at DESC LIMIT 500`,
  )
    .bind(userId)
    .all<Pick<Row, "id" | "title" | "preview" | "updated_at" | "user_id"> & { owner_name: string; owner_picture: string; members: number }>();
  return results.map((r) => ({
    id: r.id,
    title: r.title,
    preview: parsePreview(r.preview),
    updatedAt: r.updated_at,
    members: r.members,
    ...(r.user_id === userId ? {} : { owner: { id: r.user_id, name: r.owner_name, picture: r.owner_picture } }),
  }));
}

export async function createMap(env: Env, userId: string, input: unknown): Promise<MapFull> {
  const doc = input ? sanitizeDoc(input) : emptyDoc();
  const json = JSON.stringify(doc);
  if (json.length > MAX_DOC_BYTES) throw new HttpError(413, "map is too large");
  const now = Date.now();
  const id = mapId();
  await env.DB.prepare(
    `INSERT INTO maps (id, user_id, title, doc, preview, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  )
    .bind(id, userId, doc.title, json, JSON.stringify(previewOf(doc)), now, now)
    .run();
  const owner = await env.DB.prepare(`SELECT id, name, picture FROM users WHERE id = ?`).bind(userId).first<Person>();
  return {
    id,
    title: doc.title,
    doc,
    version: 1,
    role: "owner",
    shareToken: null,
    editToken: null,
    owner: owner ?? { id: userId, name: "", picture: "" },
    members: [],
    updatedAt: now,
  };
}

async function own(env: Env, userId: string, id: string): Promise<Row> {
  checkId(id);
  const row = await env.DB.prepare(`SELECT * FROM maps WHERE id = ? AND user_id = ?`).bind(id, userId).first<Row>();
  if (!row) throw new HttpError(404, "not found");
  return row;
}

/** 持ち主か、書けるリンクから入った人なら、そのマップを返す(ほかの人には「無い」と答える) */
export async function access(env: Env, userId: string, id: string): Promise<{ row: Row; role: Role }> {
  checkId(id);
  const row = await env.DB.prepare(
    `SELECT m.* FROM maps m
      WHERE m.id = ?1 AND m.deleted_at IS NULL
        AND (m.user_id = ?2 OR EXISTS (SELECT 1 FROM map_members mm WHERE mm.map_id = m.id AND mm.user_id = ?2))`,
  )
    .bind(id, userId)
    .first<Row>();
  if (!row) throw new HttpError(404, "not found");
  return { row, role: row.user_id === userId ? "owner" : "edit" };
}

async function people(env: Env, row: Row): Promise<{ owner: Person; members: Person[] }> {
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.picture, 0 AS k, 0 AS t FROM users u WHERE u.id = ?1
     UNION ALL
     SELECT u.id, u.name, u.picture, 1 AS k, mm.created_at AS t FROM map_members mm JOIN users u ON u.id = mm.user_id WHERE mm.map_id = ?2
     ORDER BY k, t`,
  )
    .bind(row.user_id, row.id)
    .all<Person & { k: number }>();
  const all = results.map(({ id, name, picture }) => ({ id, name, picture }));
  return { owner: all[0] ?? { id: row.user_id, name: "", picture: "" }, members: all.slice(1) };
}

export async function getMap(env: Env, userId: string, id: string): Promise<MapFull> {
  const { row, role } = await access(env, userId, id);
  // 中身は部屋から(部屋が今いちばん新しい形を持っている)
  let doc = docOf(row);
  let version = row.version;
  const res = await room(env, id, "/get");
  if (res.ok) {
    const live = (await res.json()) as { doc: MapDoc; version: number };
    doc = live.doc;
    version = live.version;
  }
  const { owner, members } = await people(env, row);
  return {
    id: row.id,
    title: doc.title,
    doc,
    version,
    role,
    shareToken: role === "owner" ? row.share_token : null,
    editToken: role === "owner" ? row.edit_token : null,
    owner,
    members,
    updatedAt: row.updated_at,
  };
}

/** まるごとの書き換え(古い入口・試し用)。version が今の版と違えば 409 で今の中身を返す */
export async function saveMap(
  env: Env,
  userId: string,
  id: string,
  body: { doc?: unknown; version?: unknown },
): Promise<{ version: number; updatedAt: number }> {
  await access(env, userId, id);
  const doc = sanitizeDoc(body.doc);
  if (JSON.stringify(doc).length > MAX_DOC_BYTES) throw new HttpError(413, "map is too large");
  const base = Number(body.version);
  if (!Number.isInteger(base)) throw new HttpError(400, "version is required");
  const res = await room(env, id, "/put", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ doc, version: base }),
  });
  const data = (await res.json()) as { version: number; updatedAt: number; doc?: MapDoc; error?: string };
  if (res.status === 409) throw new ConflictError({ ...(await getMap(env, userId, id)), doc: data.doc!, version: data.version });
  if (!res.ok) throw new HttpError(res.status, data.error ?? "save failed");
  return { version: data.version, updatedAt: data.updatedAt };
}

/** 変更のまとまりを部屋へ渡す(画面を閉じる時の最後の送り出し) */
export async function sendOps(env: Env, userId: string, id: string, batches: unknown) {
  await access(env, userId, id);
  const res = await room(env, id, "/ops", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batches: Array.isArray(batches) ? batches.slice(0, 50) : [] }),
  });
  return (await res.json()) as { version: number };
}

export class ConflictError extends HttpError {
  constructor(public map: MapFull) {
    super(409, "version conflict");
  }
}

/** 持ち主なら消す(30日は戻せる)。書けるリンクから入った人なら、自分の一覧から外す */
export async function deleteMap(env: Env, userId: string, id: string): Promise<"deleted" | "left"> {
  const { role } = await access(env, userId, id);
  if (role === "edit") {
    await env.DB.prepare(`DELETE FROM map_members WHERE map_id = ? AND user_id = ?`).bind(id, userId).run();
    await room(env, id, "/kick", { method: "POST", body: JSON.stringify({ drop: [userId] }) });
    return "left";
  }
  await env.DB.prepare(`UPDATE maps SET deleted_at = ?, share_token = NULL WHERE id = ? AND user_id = ?`)
    .bind(Date.now(), id, userId)
    .run();
  await room(env, id, "/kick", { method: "POST", body: JSON.stringify({ all: true }) });
  return "deleted";
}

export async function restoreMap(env: Env, userId: string, id: string) {
  await own(env, userId, id);
  await env.DB.prepare(`UPDATE maps SET deleted_at = NULL WHERE id = ? AND user_id = ?`).bind(id, userId).run();
}

export async function setShare(env: Env, userId: string, id: string, on: boolean): Promise<string | null> {
  const row = await own(env, userId, id);
  if (row.deleted_at) throw new HttpError(404, "not found");
  if (!on) {
    await env.DB.prepare(`UPDATE maps SET share_token = NULL WHERE id = ?`).bind(id).run();
    return null;
  }
  if (row.share_token) return row.share_token;
  const token = randomSecret(18);
  await env.DB.prepare(`UPDATE maps SET share_token = ? WHERE id = ?`).bind(token, id).run();
  return token;
}

export async function getShared(env: Env, token: string): Promise<{ title: string; doc: MapDoc; updatedAt: number }> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw new HttpError(404, "not found");
  const row = await env.DB.prepare(`SELECT * FROM maps WHERE share_token = ? AND deleted_at IS NULL`)
    .bind(token)
    .first<Row>();
  if (!row) throw new HttpError(404, "not found");
  let doc = docOf(row);
  const res = await room(env, row.id, "/get");
  if (res.ok) doc = ((await res.json()) as { doc: MapDoc }).doc;
  return { title: doc.title, doc, updatedAt: row.updated_at };
}

/** 書けるリンク。オフにすると、リンクから入った人は書けなくなる(一覧からも消える) */
export async function setEditShare(env: Env, userId: string, id: string, on: boolean): Promise<string | null> {
  const row = await own(env, userId, id);
  if (row.deleted_at) throw new HttpError(404, "not found");
  if (!on) {
    const { results } = await env.DB.prepare(`SELECT user_id FROM map_members WHERE map_id = ?`).bind(id).all<{ user_id: string }>();
    await env.DB.batch([
      env.DB.prepare(`UPDATE maps SET edit_token = NULL WHERE id = ?`).bind(id),
      env.DB.prepare(`DELETE FROM map_members WHERE map_id = ?`).bind(id),
    ]);
    if (results.length) {
      await room(env, id, "/kick", { method: "POST", body: JSON.stringify({ drop: results.map((r) => r.user_id) }) });
    }
    return null;
  }
  if (row.edit_token) return row.edit_token;
  const token = randomSecret(18);
  await env.DB.prepare(`UPDATE maps SET edit_token = ? WHERE id = ?`).bind(token, id).run();
  return token;
}

/** 書けるリンクから入る */
export async function joinMap(env: Env, userId: string, token: string): Promise<{ id: string }> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw new HttpError(404, "not found");
  const row = await env.DB.prepare(`SELECT id, user_id FROM maps WHERE edit_token = ? AND deleted_at IS NULL`)
    .bind(token)
    .first<{ id: string; user_id: string }>();
  if (!row) throw new HttpError(404, "not found");
  if (row.user_id !== userId) {
    await env.DB.prepare(`INSERT OR IGNORE INTO map_members (map_id, user_id, created_at) VALUES (?, ?, ?)`)
      .bind(row.id, userId, Date.now())
      .run();
  }
  return { id: row.id };
}
