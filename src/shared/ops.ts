import { COLOR_COUNT, MAX_TEXT, type Layout, type MapDoc, type MapNode } from "./doc";

/**
 * みんなで同時に書くための「変更」の形と、その当て方。
 *
 * - 変更は「この箱をこの状態にする」「この箱を消す」の並び(Op の配列)。
 *   箱ごと・項目ごと(言葉・色・左右・たたみ・置き場所)に分かれているので、
 *   別の人が別の箱や別の項目を変えても、互いを消さない。同じ項目を同時に変えた時は、
 *   サーバー(Durable Object)に後から届いた方が残る。
 * - サーバーは届いた順に当てて、同じ順で全員へ配る。当て方(applyOps)は決まった手順なので、
 *   同じ形から同じ順で当てれば、全員の画面が同じ形にそろう。
 * - diffOps(a, b) は「a に当てると、ちょうど b になる変更」を作る(テストで確かめている)。
 */

export type Op =
  /** 箱を作る・直す。p(親)と a(すぐ前の兄弟。null は先頭)は、置き場所を変える時だけ入る */
  | { k: "n"; i: string; p?: string; a?: string | null; t?: string; c?: number | null; s?: "l" | "r" | null; x?: boolean }
  /** 箱を、その先の箱ごと消す */
  | { k: "d"; i: string }
  /** まん中の言葉 */
  | { k: "T"; t: string }
  /** 並べ方 */
  | { k: "L"; l: Layout };

interface TNode {
  i: string;
  p: string;
  t: string;
  c?: number;
  s?: "l" | "r";
  x: boolean;
}

interface Tree {
  title: string;
  layout: Layout;
  nodes: Map<string, TNode>;
  kids: Map<string, string[]>;
}

const ID_RE = /^[A-Za-z0-9_-]{1,24}$/;

function kidsOf(t: Tree, p: string): string[] {
  let k = t.kids.get(p);
  if (!k) {
    k = [];
    t.kids.set(p, k);
  }
  return k;
}

function toTree(doc: MapDoc): Tree {
  const collapsed = new Set(doc.collapsed ?? []);
  const t: Tree = { title: doc.title, layout: doc.layout === "right" ? "right" : "both", nodes: new Map(), kids: new Map([["root", []]]) };
  for (const n of doc.nodes) {
    if (t.nodes.has(n.i) || (n.p !== "root" && !t.nodes.has(n.p))) continue;
    const tn: TNode = { i: n.i, p: n.p, t: n.t, x: collapsed.has(n.i) };
    if (typeof n.c === "number") tn.c = n.c;
    if (n.s === "l" || n.s === "r") tn.s = n.s;
    t.nodes.set(n.i, tn);
    kidsOf(t, n.p).push(n.i);
  }
  return t;
}

function toDoc(t: Tree): MapDoc {
  const nodes: MapNode[] = [];
  const collapsed: string[] = [];
  const walk = (p: string) => {
    for (const id of t.kids.get(p) ?? []) {
      const n = t.nodes.get(id)!;
      const o: MapNode = { i: n.i, p, t: n.t };
      if (typeof n.c === "number") o.c = n.c;
      if (p === "root" && n.s) o.s = n.s;
      nodes.push(o);
      if (n.x) collapsed.push(n.i);
      walk(id);
    }
  };
  walk("root");
  return { v: 1, title: t.title, nodes, layout: t.layout, collapsed };
}

/** id の箱が、anc の箱の先(または同じ)にあるか */
function under(t: Tree, id: string, anc: string): boolean {
  for (let cur: string | undefined = id; cur && cur !== "root"; cur = t.nodes.get(cur)?.p) {
    if (cur === anc) return true;
  }
  return false;
}

function place(t: Tree, id: string, p: string, a: string | null | undefined) {
  const list = kidsOf(t, p);
  const at = list.indexOf(id);
  if (at >= 0) list.splice(at, 1);
  let idx = list.length;
  if (a === null) idx = 0;
  else if (typeof a === "string") {
    const j = list.indexOf(a);
    if (j >= 0) idx = j + 1;
  }
  list.splice(idx, 0, id);
}

function removeSubtree(t: Tree, id: string) {
  const n = t.nodes.get(id);
  if (!n) return;
  const siblings = t.kids.get(n.p);
  if (siblings) {
    const j = siblings.indexOf(id);
    if (j >= 0) siblings.splice(j, 1);
  }
  const drop = (x: string) => {
    for (const k of t.kids.get(x) ?? []) drop(k);
    t.kids.delete(x);
    t.nodes.delete(x);
  };
  drop(id);
}

function applyTo(t: Tree, op: Op) {
  switch (op.k) {
    case "T":
      t.title = op.t;
      return;
    case "L":
      t.layout = op.l === "right" ? "right" : "both";
      return;
    case "d":
      removeSubtree(t, op.i);
      return;
    case "n": {
      const cur = t.nodes.get(op.i);
      const parentOk = (p: string) => p === "root" || t.nodes.has(p);
      if (!cur) {
        // 無い箱は、親が今もある時だけ作る(親が別の人に消されていたら、作らない)
        if (op.p === undefined || !parentOk(op.p)) return;
        const n: TNode = { i: op.i, p: op.p, t: op.t ?? "", x: !!op.x };
        if (typeof op.c === "number") n.c = op.c;
        if (op.s === "l" || op.s === "r") n.s = op.s;
        t.nodes.set(op.i, n);
        place(t, op.i, op.p, op.a);
        return;
      }
      if (op.p !== undefined && parentOk(op.p) && op.p !== op.i && !under(t, op.p, op.i)) {
        // 置き場所(親と順番)を変える。自分の先へは移さない(輪になるため)
        place(t, op.i, op.p, op.a);
        if (cur.p !== op.p) {
          const old = t.kids.get(cur.p);
          if (old) {
            const j = old.indexOf(op.i);
            if (j >= 0) old.splice(j, 1);
          }
          cur.p = op.p;
        }
      }
      if (op.t !== undefined) cur.t = op.t;
      if (op.c !== undefined) {
        if (op.c === null) delete cur.c;
        else cur.c = op.c;
      }
      if (op.s !== undefined) {
        if (op.s === null) delete cur.s;
        else cur.s = op.s;
      }
      if (op.x !== undefined) cur.x = op.x;
      return;
    }
  }
}

/** doc に変更を順に当てた、新しい doc を返す(doc 自体は変えない) */
export function applyOps(doc: MapDoc, ops: Op[]): MapDoc {
  if (!ops.length) return doc;
  const t = toTree(doc);
  for (const op of ops) applyTo(t, op);
  return toDoc(t);
}

/** a に当てると b になる変更を作る */
export function diffOps(a: MapDoc, b: MapDoc): Op[] {
  const ops: Op[] = [];
  const w = toTree(a);
  const tb = toTree(b);
  if (w.title !== tb.title) ops.push({ k: "T", t: tb.title });
  if (w.layout !== tb.layout) ops.push({ k: "L", l: tb.layout });
  const emit = (op: Op) => {
    ops.push(op);
    applyTo(w, op);
  };
  // 1. b の箱を、親から順に(兄弟は上から)そろえる。
  //    兄弟を上から置いていくので、そろえ終えた兄弟は、いつも並びの先頭にまとまっている
  const walk = (p: string) => {
    const list = tb.kids.get(p) ?? [];
    list.forEach((id, k) => {
      const nb = tb.nodes.get(id)!;
      const na = w.nodes.get(id);
      const prev = k === 0 ? null : list[k - 1];
      if (!na) {
        const op: Op = { k: "n", i: id, p, a: prev, t: nb.t };
        if (typeof nb.c === "number") op.c = nb.c;
        if (nb.s) op.s = nb.s;
        if (nb.x) op.x = true;
        emit(op);
      } else {
        const op: Op = { k: "n", i: id };
        let any = false;
        if (na.p !== p || (w.kids.get(p) ?? [])[k] !== id) {
          op.p = p;
          op.a = prev;
          any = true;
        }
        if (na.t !== nb.t) {
          op.t = nb.t;
          any = true;
        }
        if (na.c !== nb.c) {
          op.c = typeof nb.c === "number" ? nb.c : null;
          any = true;
        }
        if (na.s !== nb.s) {
          op.s = nb.s ?? null;
          any = true;
        }
        if (na.x !== nb.x) {
          op.x = nb.x;
          any = true;
        }
        if (any) emit(op);
      }
      walk(id);
    });
  };
  walk("root");
  // 2. b に無い箱を消す(上の段の箱だけ消せば、その先も消える)
  for (const id of [...w.nodes.keys()]) {
    const n = w.nodes.get(id);
    if (!n || tb.nodes.has(id)) continue;
    if (n.p === "root" || tb.nodes.has(n.p)) emit({ k: "d", i: id });
  }
  return ops;
}

/** 比べるための決まった形(たたんでいる箱は並びを問わない) */
export function docKey(doc: MapDoc): string {
  return JSON.stringify([doc.title, doc.layout === "right" ? "right" : "both", doc.nodes, [...(doc.collapsed ?? [])].sort()]);
}

function cleanText(v: unknown): string {
  return String(v ?? "")
    .replace(/\r/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .slice(0, MAX_TEXT);
}

/** 外から届いた変更を、正しい形の物だけに絞る(サーバーで使う)。形の合わない物は捨てる */
export function cleanOps(input: unknown, max = 2000): Op[] {
  if (!Array.isArray(input)) return [];
  const out: Op[] = [];
  for (const raw of input.slice(0, max)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const id = (v: unknown) => (typeof v === "string" && (v === "root" || ID_RE.test(v)) ? v : null);
    if (r.k === "T") out.push({ k: "T", t: cleanText(r.t) });
    else if (r.k === "L") out.push({ k: "L", l: r.l === "right" ? "right" : "both" });
    else if (r.k === "d") {
      const i = id(r.i);
      if (i && i !== "root") out.push({ k: "d", i });
    } else if (r.k === "n") {
      const i = id(r.i);
      if (!i || i === "root") continue;
      const op: Op = { k: "n", i };
      if (r.p !== undefined) {
        const p = id(r.p);
        if (!p) continue;
        op.p = p;
        op.a = r.a === null ? null : id(r.a) ?? undefined;
        if (op.a === "root") op.a = undefined;
      }
      if (r.t !== undefined) op.t = cleanText(r.t);
      if (r.c === null) op.c = null;
      else if (typeof r.c === "number" && Number.isInteger(r.c) && r.c >= 0 && r.c < COLOR_COUNT) op.c = r.c;
      if (r.s === null || r.s === "l" || r.s === "r") op.s = r.s;
      if (typeof r.x === "boolean") op.x = r.x;
      out.push(op);
    }
  }
  return out;
}
