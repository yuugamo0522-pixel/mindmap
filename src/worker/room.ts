import { DurableObject } from "cloudflare:workers";
import { MAX_DOC_BYTES, MAX_NODES, emptyDoc, previewOf, sanitizeDoc, type MapDoc } from "../shared/doc";
import { applyOps, cleanOps, diffOps, docKey } from "../shared/ops";
import { batchId } from "../shared/sync";
import type { Env } from "./env";

/**
 * マップ1枚ごとの「部屋」(Durable Object)。
 * - そのマップを開いている人の通信(WebSocket)をまとめて持つ。
 * - 届いた変更を届いた順に当て、同じ順で全員へ配る(全員の画面が同じ形にそろう)。
 * - 当てた形は、まず部屋の置き場(Durable Object のストレージ)へ残し、すぐ D1 へも書く。
 *   D1 は一覧・見るだけのリンク用。書けなかった時は、少し後の目覚まし(alarm)で書き直す。
 * - 人がいない間は眠る(WebSocket Hibernation)。眠っている間は費用がかからない。
 */

interface Att {
  cid: string;
  mapId: string;
  uid: string;
  name: string;
  pic: string;
  sel: string | null;
}

interface Saved {
  mapId: string;
  doc: MapDoc;
  version: number;
  /** 最近当てた変更のまとまりの id(同じ物を2回当てないため) */
  recent: string[];
}

const RECENT = 300;
const json = (data: unknown, status = 200) => Response.json(data, { status });

export class MapRoom extends DurableObject<Env> {
  private st: Saved | null = null;
  private loading: Promise<Saved | null> | null = null;
  private flushing = false;
  private dirty = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 生きているかの合図には、部屋を起こさずに答える
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  private load(mapId: string): Promise<Saved | null> {
    if (this.st) return Promise.resolve(this.st);
    this.loading ??= (async () => {
      const saved = await this.ctx.storage.get<Saved>("s");
      if (saved) return saved;
      if (!mapId) return null;
      const row = await this.env.DB.prepare(`SELECT doc, version FROM maps WHERE id = ? AND deleted_at IS NULL`)
        .bind(mapId)
        .first<{ doc: string; version: number }>();
      if (!row) return null;
      let doc: MapDoc;
      try {
        doc = sanitizeDoc(JSON.parse(row.doc));
      } catch {
        doc = emptyDoc();
      }
      return { mapId, doc, version: row.version, recent: [] };
    })()
      .then((s) => {
        if (s && !this.st) this.st = s;
        return this.st;
      })
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    const mapId = req.headers.get("X-Map") ?? "";
    if (path === "/kick") return this.kick(req);
    const s = await this.load(mapId);
    if (!s) return json({ error: "not found" }, 404);
    if (path === "/live") return this.live(req, s);
    if (path === "/get") return json({ doc: s.doc, version: s.version });
    if (path === "/ops") {
      const body = (await req.json().catch(() => ({}))) as { batches?: { b?: unknown; ops?: unknown }[] };
      for (const x of (body.batches ?? []).slice(0, 50)) {
        if (typeof x?.b === "string") this.apply(s, x.b.slice(0, 40), x.ops);
      }
      return json({ version: s.version });
    }
    if (path === "/put") {
      const body = (await req.json().catch(() => ({}))) as { doc?: unknown; version?: unknown };
      if (Number(body.version) !== s.version) return json({ error: "version conflict", doc: s.doc, version: s.version }, 409);
      let next: MapDoc;
      try {
        next = sanitizeDoc(body.doc);
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : "invalid doc" }, 400);
      }
      if (JSON.stringify(next).length > MAX_DOC_BYTES) return json({ error: "map is too large" }, 413);
      this.apply(s, batchId(), diffOps(s.doc, next), true);
      return json({ version: s.version, updatedAt: Date.now() });
    }
    return json({ error: "not found" }, 404);
  }

  /** 書けなくなった人(drop)・消したマップ(all)の通信を閉じる */
  private async kick(req: Request): Promise<Response> {
    const body = (await req.json().catch(() => ({}))) as { drop?: string[]; all?: boolean };
    const drop = new Set(body.drop ?? []);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Att | null;
      if (body.all) ws.close(4004, "deleted");
      else if (a && drop.has(a.uid)) ws.close(4003, "removed");
    }
    if (body.all) {
      this.st = null;
      await this.ctx.storage.deleteAll();
    }
    this.broadcastPeers();
    return json({ ok: true });
  }

  private live(req: Request, s: Saved): Response {
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const user = JSON.parse(req.headers.get("X-User") || "{}") as { id?: string; name?: string; picture?: string };
    if (!user.id) return new Response("no user", { status: 400 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [user.id]);
    const att: Att = { cid: batchId(), mapId: s.mapId, uid: user.id, name: user.name ?? "", pic: user.picture ?? "", sel: null };
    server.serializeAttachment(att);
    server.send(JSON.stringify({ t: "hello", cid: att.cid, v: s.version, doc: s.doc }));
    this.broadcastPeers();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== "string" || data.length > 1_000_000) return;
    let m: { t?: string; b?: unknown; ops?: unknown; id?: unknown };
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    const a = ws.deserializeAttachment() as Att | null;
    if (!a) return;
    if (m.t === "sel") {
      a.sel = typeof m.id === "string" && m.id.length <= 24 ? m.id : null;
      ws.serializeAttachment(a);
      this.broadcastPeers();
      return;
    }
    if (m.t === "ops" && typeof m.b === "string") {
      const s = await this.load(a.mapId);
      if (!s) {
        ws.close(4004, "deleted");
        return;
      }
      this.apply(s, m.b.slice(0, 40), m.ops);
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code === 1005 ? 1000 : code, reason);
    } catch {
      /* もう閉じている */
    }
    this.broadcastPeers(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.broadcastPeers(ws);
  }

  /** 変更のまとまりを当てて、全員へ配る */
  private apply(s: Saved, b: string, raw: unknown, trusted = false) {
    const ack = (ops: unknown[]) => this.broadcast({ t: "ops", b, ops, v: s.version });
    if (s.recent.includes(b)) return ack([]);
    const ops = trusted ? (raw as ReturnType<typeof cleanOps>) : cleanOps(raw);
    const next = applyOps(s.doc, ops);
    s.recent.push(b);
    if (s.recent.length > RECENT) s.recent.splice(0, s.recent.length - RECENT);
    if (next === s.doc || docKey(next) === docKey(s.doc)) return ack([]);
    if (next.nodes.length > MAX_NODES || JSON.stringify(next).length > MAX_DOC_BYTES) {
      this.broadcast({ t: "err", code: "too_large", b });
      return ack([]);
    }
    s.doc = next;
    s.version += 1;
    // 部屋の置き場へ残してから配る(置き場に書き終えるまで、外への送信は止まる)
    void this.ctx.storage.put("s", s);
    void this.ctx.storage.setAlarm(Date.now() + 5000);
    ack(ops);
    this.scheduleFlush();
  }

  private broadcast(msg: unknown) {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        /* 閉じかけ */
      }
    }
  }

  private broadcastPeers(except?: WebSocket) {
    const socks = this.ctx.getWebSockets().filter((w) => w !== except);
    const peers = socks
      .map((w) => w.deserializeAttachment() as Att | null)
      .filter((a): a is Att => !!a)
      .map(({ cid, uid, name, pic, sel }) => ({ cid, uid, name, pic, sel }));
    const text = JSON.stringify({ t: "peers", peers });
    for (const w of socks) {
      try {
        w.send(text);
      } catch {
        /* 閉じかけ */
      }
    }
  }

  // ---- D1 へ書く(一覧・見るだけのリンクのため) ----
  private scheduleFlush() {
    if (this.flushing) {
      this.dirty = true;
      return;
    }
    this.flushing = true;
    this.ctx.waitUntil(this.flush());
  }

  private async flush() {
    try {
      do {
        this.dirty = false;
        const s = this.st;
        if (!s) return;
        await this.env.DB.prepare(
          `UPDATE maps SET doc = ?, title = ?, preview = ?, version = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
        )
          .bind(JSON.stringify(s.doc), s.doc.title, JSON.stringify(previewOf(s.doc)), s.version, Date.now(), s.mapId)
          .run();
      } while (this.dirty);
    } catch (e) {
      console.error("flush failed", e instanceof Error ? e.message : e);
    } finally {
      this.flushing = false;
    }
  }

  async alarm() {
    // 念のための書き直し(D1 がもう同じ版なら何もしない)
    const s = this.st ?? (await this.ctx.storage.get<Saved>("s")) ?? null;
    if (!s) return;
    this.st ??= s;
    const row = await this.env.DB.prepare(`SELECT version FROM maps WHERE id = ?`).bind(s.mapId).first<{ version: number }>();
    if (row && row.version < s.version) await this.flush();
  }
}
