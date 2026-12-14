import { COLOR_COUNT, MAX_NODES, MAX_TEXT, type MapDoc, type MapNode } from "../shared/doc";

/**
 * ほかのマインドマップの書き出しファイルを、このアプリのマップに直す。
 * 受け付ける形: MindMeister(.mind)・XMind(.xmind)・FreeMind(.mm)・OPML・Markdown・字下げの文・JSON。
 * zip にまとめた物は、中のファイルを1つずつ読む(zip の中の zip も読む)。
 * 1ファイル(XMind はシート1枚)= 1マップ。文字だけを持ってくる(画像・メモ・リンクは持ってこない)。
 */

interface Tree {
  t: string;
  k: Tree[];
  /** 元のアプリでたたんでいた */
  x?: boolean;
  /** 元のアプリで、まん中の左右どちらに出ていたか(分かる時だけ) */
  side?: "l" | "r";
}

export interface Imported {
  /** どのファイルから来たか(知らせに使う) */
  from: string;
  doc: MapDoc;
  /** 箱が多すぎて、上限までで切った */
  cut: boolean;
}

export interface ImportResult {
  maps: Imported[];
  /** 読めなかったファイルの名前 */
  failed: string[];
}

export const IMPORT_ACCEPT = ".mind,.xmind,.mm,.opml,.md,.markdown,.txt,.json,.zip";
const MAX_DEPTH = 4; // zip の入れ子

export async function readImportFiles(files: Iterable<File>): Promise<ImportResult> {
  const out: ImportResult = { maps: [], failed: [] };
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    await readOne(f.name, bytes, out, 0);
  }
  return out;
}

/** テストや中身からも呼べる形(名前とバイト) */
export async function readImportBytes(name: string, bytes: Uint8Array): Promise<ImportResult> {
  const out: ImportResult = { maps: [], failed: [] };
  await readOne(name, bytes, out, 0);
  return out;
}

async function readOne(name: string, bytes: Uint8Array, out: ImportResult, depth: number) {
  const base = baseName(name);
  if (!base || base.startsWith(".") || name.includes("__MACOSX/")) return;
  const ext = extOf(name);
  try {
    if (isZip(bytes)) {
      if (depth >= MAX_DEPTH) throw new Error("zip too deep");
      const entries = await unzip(bytes);
      // XMind: 中に content.json(新しい形)か content.xml(古い形)
      const xjson = entries.find((e) => e.name.toLowerCase() === "content.json");
      if (xjson && (ext === "xmind" || !entries.some((e) => isMapFile(e.name)))) {
        const trees = xmindTrees(JSON.parse(text(xjson.data)));
        if (!trees.length) throw new Error("empty xmind");
        trees.forEach((t, k) => push(out, trees.length > 1 ? `${name} #${k + 1}` : name, t, base));
        return;
      }
      // MindMeister(.mind): 中に JSON(地図の形)
      if (ext === "mind" || (ext !== "zip" && entries.some((e) => /\.json$/i.test(e.name)))) {
        const j = entries.find((e) => /(^|\/)map\.json$/i.test(e.name)) ?? entries.find((e) => /\.json$/i.test(e.name));
        if (!j) throw new Error("no json in .mind");
        const t = jsonTree(JSON.parse(text(j.data)));
        if (!t) throw new Error("no map in json");
        push(out, name, t, base);
        return;
      }
      // ただの zip: 中のファイルを1つずつ
      const inner = entries.filter((e) => !e.name.endsWith("/"));
      const before = out.maps.length + out.failed.length;
      for (const e of inner) await readOne(e.name, e.data, out, depth + 1);
      if (out.maps.length + out.failed.length === before) out.failed.push(name);
      return;
    }
    const s = text(bytes);
    let t: Tree | null = null;
    const head = s.trimStart().slice(0, 200).toLowerCase();
    if (ext === "mm" || head.startsWith("<map")) t = freemindTree(s);
    else if (ext === "opml" || head.includes("<opml")) t = opmlTree(s, base);
    else if (ext === "json" || head.startsWith("{") || head.startsWith("[")) t = jsonTree(JSON.parse(s));
    else if (["md", "markdown", "txt", ""].includes(ext)) t = outlineTree(s, base);
    else if (["mind", "xmind", "zip"].includes(ext)) throw new Error("broken archive");
    else return; // 地図でないファイル(画像など)は黙って飛ばす
    if (!t) throw new Error("no map");
    push(out, name, t, base);
  } catch {
    out.failed.push(name);
  }
}

// ---- 木からマップへ ----

function push(out: ImportResult, from: string, tree: Tree, fallbackTitle: string) {
  const r = toDoc(tree, fallbackTitle);
  out.maps.push({ from, doc: r.doc, cut: r.cut });
}

export function toDoc(tree: Tree, fallbackTitle: string): { doc: MapDoc; cut: boolean } {
  const nodes: MapNode[] = [];
  const collapsed: string[] = [];
  let cut = false;
  let n = 0;
  const id = () => `im${(++n).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const top = tree.k;
  const half = Math.ceil(top.length / 2);
  const walk = (list: Tree[], parent: string, d1: boolean) => {
    for (let k = 0; k < list.length; k++) {
      if (nodes.length >= MAX_NODES) {
        cut = true;
        return;
      }
      const c = list[k];
      const node: MapNode = { i: id(), p: parent, t: clipText(c.t) };
      if (d1) {
        node.c = k % COLOR_COUNT;
        node.s = c.side ?? (k < half ? "r" : "l");
      }
      nodes.push(node);
      if (c.x && c.k.length) collapsed.push(node.i);
      walk(c.k, node.i, false);
    }
  };
  walk(top, "root", true);
  return { doc: { v: 1, title: clipLine(tree.t) || clipLine(fallbackTitle), nodes, layout: "both", collapsed }, cut };
}

/** 題名: 1行にまとめる */
function clipLine(s: string) {
  return s.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

/** 箱の文字: 改行は残す(続く空行は1つまで) */
function clipText(s: string) {
  return s.replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT);
}

// ---- 形ごとの読み方 ----

const TEXT_KEYS = ["title", "text", "name", "topic", "content", "label", "value"];
const KID_KEYS = ["children", "ideas", "nodes", "topics", "subtopics", "items", "attached"];

/** JSON の中から地図の木を探す(MindMeister・MindMup・XMind など、よくある形を広く受ける) */
export function jsonTree(j: unknown): Tree | null {
  if (Array.isArray(j)) {
    const x = xmindTrees(j);
    if (x.length) return x[0];
    for (const v of j) {
      const t = jsonTree(v);
      if (t) return t;
    }
    return null;
  }
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  for (const key of ["root", "rootTopic", "rootNode", "map", "mindmap", "data"]) {
    const v = o[key];
    if (v && typeof v === "object") {
      const t = jsonTree(v);
      if (t) return t;
    }
  }
  if (nodeText(o) !== null) return jsonNode(o, 0);
  for (const v of Object.values(o)) {
    if (v && typeof v === "object") {
      const t = jsonTree(v);
      if (t) return t;
    }
  }
  return null;
}

function nodeText(o: Record<string, unknown>): string | null {
  for (const k of TEXT_KEYS) {
    const v = o[k];
    if (typeof v === "string") return plain(v);
    // MindMup などは { title } の下に入れ子
    if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>).text === "string") {
      return plain(String((v as Record<string, unknown>).text));
    }
  }
  return null;
}

function kidsOf(o: Record<string, unknown>): Record<string, unknown>[] {
  for (const k of KID_KEYS) {
    const v = o[k];
    if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
    if (v && typeof v === "object") {
      const inner = v as Record<string, unknown>;
      // XMind: children.attached
      if (Array.isArray(inner.attached)) return kidsOf(inner);
      // MindMup: ideas は {"1": {...}, "2": {...}}(番号の順)
      const vals = Object.entries(inner)
        .filter(([, x]) => x && typeof x === "object" && !Array.isArray(x))
        .sort(([a], [b]) => Number(a) - Number(b));
      if (vals.length && vals.every(([key]) => !Number.isNaN(Number(key)))) return vals.map(([, x]) => x as Record<string, unknown>);
    }
  }
  return [];
}

function jsonNode(o: Record<string, unknown>, depth: number): Tree {
  const closed = o.closed === true || o.collapsed === true || o.folded === true || o.branch === "folded";
  const raw = depth > 200 ? [] : kidsOf(o);
  let kids = raw.map((c) => jsonNode(c, depth + 1));
  // MindMeister: 箱ごとに画面の位置 pos [x, y] がある → 見た目の上から順に並べ、まん中の直下は左右も合わせる
  const pos = raw.map((c) => posOf(c));
  if (kids.length > 1 && pos.every((p) => p)) {
    kids = kids.map((k, n) => ({ k, p: pos[n]! })).sort((a, b) => a.p[1] - b.p[1]).map((e) => e.k);
  }
  if (depth === 0 && pos.every((p) => p)) {
    const order = raw.map((c, n) => ({ c, p: pos[n]! })).sort((a, b) => a.p[1] - b.p[1]);
    order.forEach((e, n) => (kids[n].side = e.p[0] < 0 ? "l" : "r"));
  }
  return { t: nodeText(o) ?? "", k: kids, x: closed || undefined };
}

function posOf(o: Record<string, unknown>): [number, number] | null {
  const p = o.pos;
  return Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number" ? [p[0], p[1]] : null;
}

function xmindTrees(j: unknown): Tree[] {
  if (!Array.isArray(j)) return [];
  const out: Tree[] = [];
  for (const sheet of j) {
    const root = sheet && typeof sheet === "object" ? (sheet as Record<string, unknown>).rootTopic : null;
    if (root && typeof root === "object") out.push(jsonNode(root as Record<string, unknown>, 0));
  }
  return out;
}

function parseXml(s: string) {
  const d = new DOMParser().parseFromString(s, "application/xml");
  if (d.getElementsByTagName("parsererror").length) throw new Error("bad xml");
  return d;
}

/** FreeMind・Freeplane(.mm) */
export function freemindTree(s: string): Tree | null {
  const d = parseXml(s);
  const root = Array.from(d.documentElement.children).find((e) => e.tagName === "node");
  if (!root) return null;
  const walk = (e: Element, depth: number): Tree => {
    let t = e.getAttribute("TEXT") ?? "";
    if (!t) {
      const rich = Array.from(e.children).find((c) => c.tagName === "richcontent" && c.getAttribute("TYPE") !== "NOTE");
      if (rich) t = rich.textContent ?? "";
    }
    const kids = depth > 200 ? [] : Array.from(e.children).filter((c) => c.tagName === "node");
    return { t: plain(t), k: kids.map((c) => walk(c, depth + 1)), x: e.getAttribute("FOLDED") === "true" || undefined };
  };
  return walk(root, 0);
}

/** OPML(アウトラインの共通の形) */
export function opmlTree(s: string, fallback: string): Tree | null {
  const d = parseXml(s);
  const body = d.getElementsByTagName("body")[0];
  if (!body) return null;
  const walk = (e: Element, depth: number): Tree => ({
    t: plain(e.getAttribute("text") ?? e.getAttribute("title") ?? ""),
    k: depth > 200 ? [] : Array.from(e.children).filter((c) => c.tagName === "outline").map((c) => walk(c, depth + 1)),
  });
  const tops = Array.from(body.children).filter((c) => c.tagName === "outline").map((c) => walk(c, 0));
  if (!tops.length) return null;
  if (tops.length === 1) return tops[0];
  const title = d.getElementsByTagName("title")[0]?.textContent?.trim() || fallback;
  return { t: title, k: tops };
}

/** Markdown(見出しと箇条書き)や、字下げした文 */
export function outlineTree(s: string, fallback: string): Tree | null {
  // 空行・区切り線・表・コードの枠は飛ばす
  const lines = s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim() && !/^\s*(```|---+\s*$|\*\*\*+\s*$|\|)/.test(l));
  if (!lines.length) return null;
  const headLevel = (l: string) => {
    const m = /^\s*(#{1,6})\s+/.exec(l);
    return m ? m[1].length : 0;
  };
  const levels = lines.map(headLevel).filter((n) => n > 0);
  const minH = levels.length ? Math.min(...levels) : 0;
  // 一番上の段の見出しが1つだけで、それが最初の行なら、それがまん中
  const rootIsHead = minH > 0 && levels.filter((n) => n === minH).length === 1 && headLevel(lines[0]) === minH;
  // 字下げの1段の幅(一番小さい字下げ)
  const indents = lines.filter((l) => !headLevel(l)).map(indentOf).filter((n) => n > 0);
  const unit = indents.length ? Math.min(...indents) : 2;

  const root: Tree = { t: "", k: [] };
  const stack: { d: number; node: Tree }[] = []; // d = 深さ(0 = まん中の直下)
  let headDepth = -1; // 直前の見出しの深さ
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n];
    const h = headLevel(raw);
    let d: number;
    let t: string;
    if (h) {
      t = raw.replace(/^\s*#{1,6}\s+/, "").replace(/\s+#+\s*$/, "");
      if (rootIsHead && n === 0) {
        root.t = plain(t);
        continue;
      }
      d = h - minH - (rootIsHead ? 1 : 0);
      headDepth = d;
    } else {
      const m = /^\s*(?:[-*+・]|\d+[.)])\s+(.*)$/.exec(raw);
      t = m ? m[1] : raw.trim();
      d = headDepth + 1 + Math.round(indentOf(raw) / unit);
    }
    // 親が無い深さは、いま一番深い所の1つ下までに縮める
    const deepest = stack.length ? stack[stack.length - 1].d : -1;
    d = Math.max(0, Math.min(d, deepest + 1));
    while (stack.length && stack[stack.length - 1].d >= d) stack.pop();
    const node: Tree = { t: plain(t.replace(/^\[[ xX]\]\s+/, "")), k: [] };
    (stack.length ? stack[stack.length - 1].node : root).k.push(node);
    stack.push({ d, node });
  }
  if (!rootIsHead) {
    // 一番上の段が1つだけなら、それがまん中
    if (root.k.length === 1) return root.k[0];
    root.t = fallback;
  }
  return root;
}

function indentOf(l: string) {
  const m = /^[ \t　]*/.exec(l)![0];
  let n = 0;
  for (const ch of m) n += ch === "\t" ? 4 : ch === "　" ? 2 : 1;
  return n;
}

/** HTML の印や Markdown の飾りを外した、ただの文字(改行は残す) */
function plain(s: string): string {
  let t = s.replace(/\r\n?/g, "\n");
  if (/<[a-z/!]/i.test(t)) {
    t = t.replace(/\n/g, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n");
    t = new DOMParser().parseFromString(t, "text/html").body.textContent ?? "";
  } else if (/&(#\d+|#x[0-9a-f]+|[a-z]+);/i.test(t)) {
    t = new DOMParser().parseFromString(t, "text/html").body.textContent ?? "";
  }
  t = t
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~(.+?)~~/g, "$1");
  return t
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

// ---- 小さな道具 ----

function baseName(path: string) {
  const b = path.split("/").pop() ?? "";
  return b.replace(/\.[^.]+$/, "") || b;
}

function extOf(path: string) {
  const b = path.split("/").pop() ?? "";
  const m = /\.([^.]+)$/.exec(b);
  return m ? m[1].toLowerCase() : "";
}

function isMapFile(name: string) {
  return /\.(mind|xmind|mm|opml|md|markdown|txt)$/i.test(name);
}

function text(b: Uint8Array) {
  // 先頭の BOM は外す
  return new TextDecoder("utf-8").decode(b).replace(/^﻿/, "");
}

function isZip(b: Uint8Array) {
  return b.length > 22 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6);
}

interface Entry {
  name: string;
  data: Uint8Array;
}

/** zip を開く(しまっただけ・deflate の2つ。ブラウザの DecompressionStream を使う) */
export async function unzip(b: Uint8Array): Promise<Entry[]> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip");
  const MAX32 = 0xffffffff;
  const u64 = (at: number) => v.getUint32(at, true) + v.getUint32(at + 4, true) * 2 ** 32;
  let count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  // ZIP64(MindMeister の .mind はこの書き方): 数と場所は別の記録にある
  if ((count === 0xffff || p === MAX32) && eocd >= 20 && v.getUint32(eocd - 20, true) === 0x07064b50) {
    const rec = u64(eocd - 20 + 8);
    if (rec + 56 <= b.length && v.getUint32(rec, true) === 0x06064b50) {
      count = u64(rec + 32);
      p = u64(rec + 48);
    }
  }
  const out: Entry[] = [];
  const dec = new TextDecoder("utf-8");
  for (let k = 0; k < count; k++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    let csize = v.getUint32(p + 20, true);
    const usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true);
    const elen = v.getUint16(p + 30, true);
    const clen = v.getUint16(p + 32, true);
    let local = v.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    // ZIP64 の追加欄(id 1): 足りない数だけ、元の大きさ・しまった大きさ・場所の順に入る
    if (csize === MAX32 || usize === MAX32 || local === MAX32) {
      let q = p + 46 + nlen;
      const end = q + elen;
      while (q + 4 <= end) {
        const id = v.getUint16(q, true);
        const size = v.getUint16(q + 2, true);
        if (id === 1) {
          let f = q + 4;
          if (usize === MAX32) f += 8;
          if (csize === MAX32) (csize = u64(f)), (f += 8);
          if (local === MAX32) local = u64(f);
          break;
        }
        q += 4 + size;
      }
    }
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue;
    const ln = v.getUint16(local + 26, true);
    const le = v.getUint16(local + 28, true);
    const start = local + 30 + ln + le;
    const raw = b.subarray(start, start + csize);
    if (method === 0) out.push({ name, data: raw });
    else if (method === 8) out.push({ name, data: await inflate(raw) });
  }
  return out;
}

async function inflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
