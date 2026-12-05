import type { MapDoc, MapPreview } from "../shared/doc";

export interface User {
  id: string;
  email: string;
  name: string;
  picture: string;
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
  members?: number;
}

export interface MapFull {
  id: string;
  title: string;
  doc: MapDoc;
  version: number;
  role: "owner" | "edit";
  shareToken: string | null;
  editToken: string | null;
  owner: Person;
  members: Person[];
  updatedAt: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public data: Record<string, unknown>,
  ) {
    super(String(data?.error ?? status));
  }
}

async function req<T>(method: string, path: string, body?: unknown, opts: { keepalive?: boolean } = {}): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "X-MM": "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    keepalive: opts.keepalive,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

export const api = {
  me: () => req<{ user: User }>("GET", "/api/me"),
  logout: () => req<{ ok: true }>("POST", "/api/auth/logout"),
  list: () => req<{ maps: MapSummary[] }>("GET", "/api/maps"),
  create: (doc?: MapDoc) => req<{ map: MapFull }>("POST", "/api/maps", doc ? { doc } : {}),
  get: (id: string) => req<{ map: MapFull }>("GET", `/api/maps/${id}`),
  save: (id: string, doc: MapDoc, version: number, keepalive = false) =>
    req<{ version: number; updatedAt: number }>("PUT", `/api/maps/${id}`, { doc, version }, { keepalive }),
  remove: (id: string) => req<{ ok: true; done: "deleted" | "left" }>("DELETE", `/api/maps/${id}`),
  restore: (id: string) => req<{ ok: true }>("POST", `/api/maps/${id}/restore`),
  share: (id: string, on: boolean) => req<{ shareToken: string | null }>("POST", `/api/maps/${id}/share`, { on }),
  editShare: (id: string, on: boolean) => req<{ editToken: string | null }>("POST", `/api/maps/${id}/edit-share`, { on }),
  join: (token: string) => req<{ id: string }>("POST", `/api/join/${token}`),
  shared: (token: string) => req<{ title: string; doc: MapDoc; updatedAt: number }>("GET", `/api/share/${token}`),
  ideas: (body: { path: string[]; existing: string[]; mode: "one" | "tree" }) =>
    req<{ ideas: { t: string; c?: string[] }[] }>("POST", "/api/ai/ideas", body),
};
