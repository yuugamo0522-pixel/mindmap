import type { MapDoc } from "./doc";
import { applyOps, diffOps, docKey, type Op } from "./ops";

export interface Batch {
  /** 変更のまとまりの id(同じまとまりを2回送っても、サーバーは1回しか当てない) */
  b: string;
  ops: Op[];
}

export function batchId(): string {
  const a = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(a, (x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
}

/**
 * 1台の画面の「同時に書く」の芯(画面や通信を持たない。テストで何千通りも試せる)。
 *
 * - confirmed: サーバーで決まった形(サーバーから届いた変更を、届いた順に当てた物)
 * - sent: 送ったが、まだサーバーから戻ってきていない自分の変更(送った順)
 * - local: 今、画面に出ている形
 *
 * サーバーは届いた順に当てるので、まだ戻らない自分の変更は、いま届いた他の人の変更の「後」に当たる。
 * だから画面には「confirmed に sent を順に当てた形」を出せば、サーバーと同じ形に向かう。
 */
export class SyncCore {
  confirmed: MapDoc;
  local: MapDoc;
  sent: Batch[] = [];

  constructor(doc: MapDoc) {
    this.confirmed = doc;
    this.local = doc;
  }

  expected(): MapDoc {
    let d = this.confirmed;
    for (const x of this.sent) d = applyOps(d, x.ops);
    return d;
  }

  /** 画面で書き換えた */
  setLocal(doc: MapDoc) {
    this.local = doc;
  }

  /** まだ送っていない書き換えを、1つのまとまりにして返す(無ければ null) */
  takeBatch(id = batchId()): Batch | null {
    const ops = diffOps(this.expected(), this.local);
    if (!ops.length) return null;
    const batch = { b: id, ops };
    this.sent.push(batch);
    return batch;
  }

  pending(): boolean {
    return this.sent.length > 0 || docKey(this.expected()) !== docKey(this.local);
  }

  /**
   * サーバーから変更が届いた(自分の物なら mine)。先に takeBatch で手元の書き換えを出しておくこと。
   * 画面を変える必要があれば、その形を返す。
   */
  receive(b: string, ops: Op[], mine: boolean): MapDoc | null {
    if (mine) {
      const j = this.sent.findIndex((x) => x.b === b);
      if (j >= 0) this.sent.splice(j, 1);
    }
    this.confirmed = applyOps(this.confirmed, ops);
    return this.reconcile();
  }

  /** つなぎ直した時: サーバーの今の形を受け取る(送り切れていない変更は sent に残り、送り直す) */
  hello(doc: MapDoc): MapDoc | null {
    this.confirmed = doc;
    return this.reconcile();
  }

  private reconcile(): MapDoc | null {
    const view = this.expected();
    if (docKey(view) === docKey(this.local)) return null;
    this.local = view;
    return view;
  }
}
