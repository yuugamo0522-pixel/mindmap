import type { MapDoc } from "../shared/doc";
import type { Op } from "../shared/ops";
import { SyncCore, type Batch } from "../shared/sync";

export interface Peer {
  cid: string;
  uid: string;
  name: string;
  pic: string;
  sel: string | null;
}

export type LiveStatus = "saved" | "saving" | "offline";

interface Hooks {
  /** 他の人の書き換え(や、つなぎ直し)で、画面の形が変わる */
  onRemote: (doc: MapDoc, remoteOps: Op[]) => void;
  onStatus: (s: LiveStatus) => void;
  onPeers: (peers: Peer[]) => void;
  /** 書けなくなった(持ち主が書けるリンクを止めた)・マップが消された */
  onGone: (why: "removed" | "deleted") => void;
  onTooLarge: () => void;
}

/**
 * マップ1枚の「みんなで同時に書く」通信。
 * - 書き換えは 0.08 秒ごとにまとめて部屋へ送る。部屋は届いた順に当てて、全員へ配る。
 * - 切れたらつなぎ直し、送り切れていない書き換えを送り直す(部屋は同じ物を2回当てない)。
 * - 画面を閉じる・隠す時は、残りを普通の通信(keepalive)でも送っておく。
 */
export class LiveSync {
  private core: SyncCore;
  private ws: WebSocket | null = null;
  private open = false;
  private closed = false;
  private failures = 0;
  private retryTimer = 0;
  private sendTimer = 0;
  private pingTimer = 0;
  private cid = "";
  private sel: string | null = null;
  private status: LiveStatus = "saved";
  private waiters: (() => void)[] = [];

  constructor(
    private id: string,
    doc: MapDoc,
    private hooks: Hooks,
  ) {
    this.core = new SyncCore(doc);
    window.addEventListener("online", this.wake);
    document.addEventListener("visibilitychange", this.onVis);
    this.connect();
  }

  // ---- 画面から ----
  update(doc: MapDoc) {
    this.core.setLocal(doc);
    this.setStatus();
    clearTimeout(this.sendTimer);
    this.sendTimer = window.setTimeout(() => this.flush(), 80);
  }

  select(id: string | null) {
    if (this.sel === id) return;
    this.sel = id;
    this.send({ t: "sel", id });
  }

  /** 全部が部屋に届くまで待つ(最長 ms ミリ秒)。届かなければ keepalive で送っておく */
  async settle(ms = 4000) {
    this.flush();
    if (!this.core.pending()) return true;
    const ok = await new Promise<boolean>((resolve) => {
      const t = window.setTimeout(() => resolve(false), ms);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve(true);
      });
    });
    if (!ok) this.beacon();
    return ok;
  }

  close() {
    this.flush();
    if (this.core.pending()) this.beacon();
    this.closed = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.sendTimer);
    clearInterval(this.pingTimer);
    window.removeEventListener("online", this.wake);
    document.removeEventListener("visibilitychange", this.onVis);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      // つなぎかけの物を閉じると、ブラウザがエラーを出す。つながり終わってから閉じる
      if (ws.readyState === WebSocket.CONNECTING) ws.onopen = () => ws.close(1000);
      else if (ws.readyState === WebSocket.OPEN) ws.close(1000);
    }
  }

  // ---- 通信 ----
  private connect() {
    if (this.closed) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/api/maps/${this.id}/live`);
    this.ws = ws;
    ws.onmessage = (e) => this.onMessage(ws, e.data);
    ws.onclose = (e) => this.onClose(ws, e.code);
  }

  private send(m: unknown) {
    if (!this.open || !this.ws) return false;
    try {
      this.ws.send(JSON.stringify(m));
      return true;
    } catch {
      return false;
    }
  }

  private sendBatch(b: Batch) {
    this.send({ t: "ops", b: b.b, ops: b.ops });
  }

  private flush() {
    clearTimeout(this.sendTimer);
    const b = this.core.takeBatch();
    if (b) this.sendBatch(b);
    this.setStatus();
  }

  private onMessage(ws: WebSocket, data: unknown) {
    if (ws !== this.ws || typeof data !== "string") return;
    let m: { t?: string; cid?: string; doc?: MapDoc; b?: string; ops?: Op[]; peers?: Peer[]; code?: string };
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (m.t === "hello" && m.doc) {
      this.open = true;
      this.failures = 0;
      this.cid = m.cid ?? "";
      // 手元の書き換えを先にまとめてから、部屋の今の形に、まだ届いていない自分の書き換えを重ねる
      this.core.takeBatch();
      const view = this.core.hello(m.doc);
      if (view) this.hooks.onRemote(view, []);
      for (const b of this.core.sent) this.sendBatch(b);
      if (this.sel) this.send({ t: "sel", id: this.sel });
      clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.send({ t: "ping" }), 25_000);
      this.setStatus();
    } else if (m.t === "ops" && typeof m.b === "string") {
      const mine = this.core.sent.some((x) => x.b === m.b);
      const fresh = this.core.takeBatch();
      if (fresh) this.sendBatch(fresh);
      const ops = Array.isArray(m.ops) ? m.ops : [];
      const view = this.core.receive(m.b, ops, mine);
      if (view) this.hooks.onRemote(view, mine ? [] : ops);
      this.setStatus();
    } else if (m.t === "peers" && Array.isArray(m.peers)) {
      this.hooks.onPeers(m.peers.filter((p) => p.cid !== this.cid));
    } else if (m.t === "err" && m.code === "too_large" && this.core.sent.some((x) => x.b === m.b)) {
      this.hooks.onTooLarge();
    }
  }

  private onClose(ws: WebSocket, code: number) {
    if (ws !== this.ws) return;
    const wasOpen = this.open;
    this.open = false;
    this.ws = null;
    clearInterval(this.pingTimer);
    this.hooks.onPeers([]);
    if (this.closed) return;
    if (code === 4003 || code === 4004) {
      this.closed = true;
      this.hooks.onGone(code === 4003 ? "removed" : "deleted");
      return;
    }
    this.setStatus();
    if (!wasOpen) this.failures++;
    // つながらない時が続いたら、まだ入れるマップか確かめる
    if (this.failures >= 2) {
      void fetch(`/api/maps/${this.id}`, { credentials: "same-origin" })
        .then((r) => {
          if (r.status === 404 && !this.closed) {
            this.closed = true;
            this.hooks.onGone("removed");
          }
        })
        .catch(() => {});
    }
    const delay = Math.min(10_000, 400 * 2 ** Math.min(this.failures, 5));
    clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.connect(), delay);
  }

  private wake = () => {
    if (this.closed || this.open) return;
    clearTimeout(this.retryTimer);
    if (this.ws) {
      // つなぎかけの物は、そのまま待つ
      if (this.ws.readyState === WebSocket.CONNECTING) return;
      this.ws = null;
    }
    this.connect();
  };

  private onVis = () => {
    if (document.visibilityState === "hidden") {
      this.flush();
      if (this.core.pending()) this.beacon();
    } else this.wake();
  };

  /** 普通の通信で、送り切れていない書き換えを部屋へ届ける(画面を閉じても届く) */
  private beacon() {
    this.core.takeBatch();
    if (!this.core.sent.length) return;
    void fetch(`/api/maps/${this.id}/ops`, {
      method: "POST",
      credentials: "same-origin",
      keepalive: true,
      headers: { "X-MM": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ batches: this.core.sent }),
    }).catch(() => {});
  }

  private setStatus() {
    const pending = this.core.pending();
    const s: LiveStatus = pending ? (this.open ? "saving" : "offline") : "saved";
    if (!pending && this.waiters.length) {
      const w = this.waiters;
      this.waiters = [];
      w.forEach((f) => f());
    }
    if (s === this.status) return;
    this.status = s;
    this.hooks.onStatus(s);
  }
}
