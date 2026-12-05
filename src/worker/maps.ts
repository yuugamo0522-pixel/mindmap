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
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface MapSummary {
  id: string;
  title: string;
  preview: MapPreview;
  updatedAt: number;
}

export interface MapFull {
  id: string;
  title: string;
  doc: MapDoc;
  version: number;
  shareToken: string | null;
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

function full(r: Row): MapFull {
  let doc: MapDoc;
  try {
    doc = sanitizeDoc(JSON.parse(r.doc));
  } catch {
    doc = emptyDoc(r.title);
  }
  return { id: r.id, title: r.title, doc, version: r.version, shareToken: r.share_token, updatedAt: r.updated_at };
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
  const { results } = await env.DB.prepare(
    `SELECT id, title, preview, updated_at FROM maps
      WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 500`,
  )
    .bind(userId)
    .all<Pick<Row, "id" | "title" | "preview" | "updated_at">>();
  return results.map((r) => ({ id: r.id, title: r.title, preview: parsePreview(r.preview), updatedAt: r.updated_at }));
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
  return { id, title: doc.title, doc, version: 1, shareToken: null, updatedAt: now };
}

async function own(env: Env, userId: string, id: string): Promise<Row> {
  checkId(id);
  const row = await env.DB.prepare(`SELECT * FROM maps WHERE id = ? AND user_id = ?`).bind(id, userId).first<Row>();
  if (!row) throw new HttpError(404, "not found");
  return row;
}

export async function getMap(env: Env, userId: string, id: string): Promise<MapFull> {
  const row = await own(env, userId, id);
  if (row.deleted_at) throw new HttpError(404, "not found");
  return full(row);
}

/** 書き換え。version が今の版と違えば 409 で今の中身を返す(別の端末の書き込みを消さない) */
export async function saveMap(
  env: Env,
  userId: string,
  id: string,
  body: { doc?: unknown; version?: unknown },
): Promise<{ version: number; updatedAt: number }> {
  checkId(id);
  const doc = sanitizeDoc(body.doc);
  const json = JSON.stringify(doc);
  if (json.length > MAX_DOC_BYTES) throw new HttpError(413, "map is too large");
  const base = Number(body.version);
  if (!Number.isInteger(base)) throw new HttpError(400, "version is required");
  const now = Date.now();
  const res = await env.DB.prepare(
    `UPDATE maps SET doc = ?, title = ?, preview = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND user_id = ? AND version = ? AND deleted_at IS NULL`,
  )
    .bind(json, doc.title, JSON.stringify(previewOf(doc)), now, id, userId, base)
    .run();
  if (!res.meta.changes) {
    const row = await own(env, userId, id);
    if (row.deleted_at) throw new HttpError(404, "not found");
    throw new ConflictError(full(row));
  }
  return { version: base + 1, updatedAt: now };
}

export class ConflictError extends HttpError {
  constructor(public map: MapFull) {
    super(409, "version conflict");
  }
}

export async function deleteMap(env: Env, userId: string, id: string) {
  await own(env, userId, id);
  await env.DB.prepare(`UPDATE maps SET deleted_at = ?, share_token = NULL WHERE id = ? AND user_id = ?`)
    .bind(Date.now(), id, userId)
    .run();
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
  const m = full(row);
  return { title: m.title, doc: m.doc, updatedAt: m.updatedAt };
}
