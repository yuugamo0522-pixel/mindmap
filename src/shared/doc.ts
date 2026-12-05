/**
 * マップ1枚の保存の形。
 * まん中(root)の言葉は title。ほかの箱は平らな並び nodes に、親より後ろの順で入る
 * (ゆうのロジックツリー・N1マップと同じ形。深いマップでも入れ子の上限に当たらない)。
 */
export interface MapNode {
  /** 箱の id(英数字と - _・24字まで) */
  i: string;
  /** 親の id。まん中の直下は "root" */
  p: string;
  /** 箱の言葉 */
  t: string;
  /** 色(0〜7)。無ければ親から受け継ぐ */
  c?: number;
  /** まん中の直下だけ: 左右どちらに出すか */
  s?: "l" | "r";
}

export type Layout = "both" | "right";

export interface MapDoc {
  v: 1;
  title: string;
  nodes: MapNode[];
  layout?: Layout;
  /** たたんでいる箱の id */
  collapsed?: string[];
}

/** 一覧のカードに描く小さな形(文字なし) */
export interface MapPreview {
  /** まん中の直下の枝ごとの、その先の箱の数(最大12本) */
  b: number[];
  /** 枝の色 */
  c: number[];
  /** 枝の左右 */
  s: ("l" | "r")[];
}

export const COLOR_COUNT = 8;
export const MAX_NODES = 5000;
export const MAX_TEXT = 500;
export const MAX_DOC_BYTES = 900_000;
const ID_RE = /^[A-Za-z0-9_-]{1,24}$/;

export function emptyDoc(title = ""): MapDoc {
  return { v: 1, title, nodes: [], layout: "both", collapsed: [] };
}

function cleanText(v: unknown): string {
  return String(v ?? "")
    .replace(/\r/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .slice(0, MAX_TEXT);
}

/** 受け取った物を、壊れていない形に直す。直せない時は Error */
export function sanitizeDoc(input: unknown): MapDoc {
  if (!input || typeof input !== "object") throw new Error("doc must be an object");
  const raw = input as Record<string, unknown>;
  const list = Array.isArray(raw.nodes) ? raw.nodes : [];
  if (list.length > MAX_NODES) throw new Error("too many nodes");
  const seen = new Set<string>(["root"]);
  const nodes: MapNode[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const i = String(r.i ?? "");
    const p = String(r.p ?? "root");
    if (!ID_RE.test(i) || seen.has(i)) continue;
    // 親は前に出ている箱だけ(輪にならない)
    if (!seen.has(p)) continue;
    const n: MapNode = { i, p, t: cleanText(r.t) };
    if (typeof r.c === "number" && Number.isInteger(r.c) && r.c >= 0 && r.c < COLOR_COUNT) n.c = r.c;
    if (p === "root" && (r.s === "l" || r.s === "r")) n.s = r.s;
    seen.add(i);
    nodes.push(n);
  }
  const collapsed = Array.isArray(raw.collapsed)
    ? [...new Set(raw.collapsed.map(String).filter((id) => seen.has(id) && id !== "root"))]
    : [];
  return {
    v: 1,
    title: cleanText(raw.title),
    nodes,
    layout: raw.layout === "right" ? "right" : "both",
    collapsed,
  };
}

export function previewOf(doc: MapDoc): MapPreview {
  const top = doc.nodes.filter((n) => n.p === "root").slice(0, 12);
  const parent = new Map<string, string>();
  for (const n of doc.nodes) parent.set(n.i, n.p);
  const count = new Map<string, number>();
  for (const n of doc.nodes) {
    // その箱が属する一番上の枝を探す
    let id = n.i;
    let p = n.p;
    while (p !== "root") {
      id = p;
      p = parent.get(p) ?? "root";
    }
    if (id !== n.i) count.set(id, (count.get(id) ?? 0) + 1);
  }
  const half = Math.ceil(top.length / 2);
  return {
    b: top.map((n) => Math.min(count.get(n.i) ?? 0, 99)),
    c: top.map((n, k) => (typeof n.c === "number" ? n.c : k % COLOR_COUNT)),
    s: top.map((n, k) => (doc.layout === "right" ? "r" : n.s ?? (k < half ? "r" : "l"))),
  };
}

export function newId(): string {
  const a = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}
