import { COLOR_COUNT, newId, type Layout, type MapDoc, type MapNode } from "../../shared/doc";
import { applyOps, type Op } from "../../shared/ops";

/**
 * マップを描いて動かす部分(画面の外側は React、ここは素の DOM で速く動かす)。
 * 編集の仕組み(平らな並びの木・足す/消す/付け替え・元に戻す・指とキーの操作・日本語入力中の Enter の扱い)は
 * 「ゆうのロジックツリー」(ops/self/logic_tree/logic_tree.html)から写し、
 * 並べ方を左右に広がるマインドマップに、線を太さの変わる曲線に、動きをばねに変えた。
 */

export const PALETTE = ["#4F7DFF", "#8B5CF6", "#F0509A", "#FF8A3D", "#14B89A", "#E9A70E", "#2BA8E8", "#5DB548"];

type Side = "l" | "r";

interface V {
  x: number;
  y: number;
  s: number;
  o: number;
  vx: number;
  vy: number;
  vs: number;
  vo: number;
  delay: number;
}

interface N {
  i: string;
  t: string;
  c?: number;
  s?: Side;
  kids: N[];
  parent: N | null;
  depth: number;
  root: boolean;
  // 見た目
  el?: HTMLDivElement;
  tx?: HTMLSpanElement;
  fold?: HTMLButtonElement;
  /** 他の人が選んでいる印 */
  peer?: HTMLSpanElement;
  edge?: SVGPathElement;
  w: number;
  h: number;
  x: number;
  y: number;
  side: Side;
  color: number;
  v?: V;
}

interface Ghost {
  el: HTMLDivElement;
  edge?: SVGPathElement;
  v: V;
  w: number;
  h: number;
  side: Side;
  depth: number;
  to: () => { x: number; y: number };
  from: () => { x: number; y: number; w: number; h: number; s: number } | null;
}

export interface SelInfo {
  id: string;
  root: boolean;
  depth: number;
  hasKids: boolean;
  collapsed: boolean;
  color: number;
  text: string;
}

/** 同じマップを開いている他の人(選んでいる箱に、その人の色の輪を付ける) */
export interface PeerMark {
  sel: string;
  color: string;
  label: string;
  name: string;
}

export interface EngineOpts {
  readOnly?: boolean;
  onChange?: (doc: MapDoc) => void;
  onSelect?: (s: SelInfo | null) => void;
  onEditing?: (editing: boolean) => void;
  onHistory?: (h: { canUndo: boolean; canRedo: boolean }) => void;
  onRemoved?: (count: number) => void;
}

const GAP1 = 64;
const GAP = 34;
const VG1 = 22;
const VG = 10;
const SPRING_K = 210;
const SPRING_C = 24;

function clean(s: string) {
  return String(s || "")
    .replace(/\r/g, "")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isAncestor(a: N, b: N) {
  for (let p: N | null = b; p; p = p.parent) if (p === a) return true;
  return false;
}

function f1(v: number) {
  return Math.round(v * 10) / 10;
}

export class MapEngine {
  private vp: HTMLDivElement;
  private world: HTMLDivElement;
  private links: SVGSVGElement;
  private layer: HTMLDivElement;
  private opts: EngineOpts;
  private readOnly: boolean;
  private reduced: boolean;

  private root!: N;
  private byId = new Map<string, N>();
  private collapsed = new Set<string>();
  private layout: Layout = "both";
  private sel: string | null = null;
  private editing: { id: string; span: HTMLSpanElement; orig: string; isNew: boolean } | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private ghosts: Ghost[] = [];
  private vis: N[] = [];
  private loadingId: string | null = null;

  // 見ている場所
  private tx = 0;
  private ty = 0;
  private sc = 1;
  private cam: { tx: number; ty: number; sc: number; vtx: number; vty: number; vsc: number } | null = null;
  private raf = 0;
  private last = 0;

  // 指
  private ptrs = new Map<number, { x: number; y: number }>();
  private pan: { x: number; y: number; tx: number; ty: number; node: string | null } | null = null;
  private pinch: { d: number; sc: number; tx: number; ty: number; cx: number; cy: number } | null = null;
  private moved = false;
  private down: { id: string | null; fold: boolean; type: string; wasSel: boolean } | null = null;
  private longT = 0;
  private dragArmed = false;
  private dragGhost: HTMLDivElement | null = null;
  private drop: { id: string; mode: "child" | "before" | "after"; side?: Side } | null = null;
  private gesture: { sc: number } | null = null;
  private keysOn = true;
  private disposers: (() => void)[] = [];
  private peers = new Map<string, PeerMark[]>();

  constructor(host: HTMLElement, doc: MapDoc, opts: EngineOpts = {}) {
    this.opts = opts;
    this.readOnly = !!opts.readOnly;
    this.reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.vp = document.createElement("div");
    this.vp.className = "mm-viewport";
    this.vp.setAttribute("role", "application");
    this.vp.setAttribute("aria-label", "マップ");
    this.world = document.createElement("div");
    this.world.className = "mm-world";
    this.links = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.links.setAttribute("class", "mm-links");
    this.links.setAttribute("width", "1");
    this.links.setAttribute("height", "1");
    this.layer = document.createElement("div");
    this.layer.className = "mm-layer";
    this.world.append(this.links, this.layer);
    this.vp.append(this.world);
    host.append(this.vp);

    this.load(doc, false);
    this.bind();
    requestAnimationFrame(() => this.fit(false, true));
  }

  // ---------- 形 ----------
  private build(doc: MapDoc) {
    for (const n of this.byId.values()) {
      n.el?.remove();
      n.edge?.remove();
    }
    this.byId = new Map();
    const root: N = { i: "root", t: doc.title || "", kids: [], parent: null, depth: 0, root: true, w: 0, h: 0, x: 0, y: 0, side: "r", color: -1 };
    this.byId.set("root", root);
    for (const m of doc.nodes) {
      const parent = this.byId.get(m.p) ?? root;
      const n: N = { i: m.i, t: m.t, c: m.c, s: m.s, kids: [], parent, depth: parent.depth + 1, root: false, w: 0, h: 0, x: 0, y: 0, side: "r", color: 0 };
      this.byId.set(n.i, n);
      parent.kids.push(n);
    }
    this.root = root;
    this.layout = doc.layout === "right" ? "right" : "both";
    this.fixTree();
  }

  /** 深さ・左右・色を決め直す。左右と色が無い枝には、ここで値を入れる */
  private fixTree() {
    const tops = this.root.kids;
    const half = Math.ceil(tops.length / 2);
    tops.forEach((k, idx) => {
      if (k.s !== "l" && k.s !== "r") k.s = idx < half ? "r" : "l";
      if (typeof k.c !== "number") k.c = idx % COLOR_COUNT;
    });
    const walk = (n: N, d: number, side: Side, color: number) => {
      n.depth = d;
      n.side = side;
      n.color = n.root ? -1 : typeof n.c === "number" ? n.c : color;
      for (const k of n.kids) {
        k.parent = n;
        const ks: Side = n.root ? (this.layout === "right" ? "r" : (k.s as Side)) : side;
        walk(k, d + 1, ks, n.root ? (k.c as number) : n.color);
      }
    };
    walk(this.root, 0, "r", -1);
  }

  private flat(): MapNode[] {
    const out: MapNode[] = [];
    const w = (n: N) => {
      for (const k of n.kids) {
        const o: MapNode = { i: k.i, p: n.i, t: k.t };
        if (typeof k.c === "number") o.c = k.c;
        if (n.root && k.s) o.s = k.s;
        out.push(o);
        w(k);
      }
    };
    w(this.root);
    return out;
  }

  getDoc(): MapDoc {
    return {
      v: 1,
      title: this.root.t,
      nodes: this.flat(),
      layout: this.layout,
      collapsed: [...this.collapsed].filter((id) => this.byId.has(id)),
    };
  }

  private snapshot() {
    return JSON.stringify({ title: this.root.t, nodes: this.flat(), layout: this.layout });
  }

  load(doc: MapDoc, keepView = true) {
    this.finishEdit(true);
    this.build(doc);
    this.collapsed = new Set((doc.collapsed ?? []).filter((id) => this.byId.has(id)));
    if (this.sel && !this.byId.has(this.sel)) this.sel = null;
    this.undoStack = [];
    this.redoStack = [];
    this.render();
    this.emitHistory();
    this.emitSelect();
    if (!keepView) this.fit(false, true);
  }

  // ---------- 変える(元に戻せる) ----------
  private editable() {
    return !this.readOnly;
  }

  private mutate(fn: () => void) {
    if (!this.editable()) return;
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    fn();
    this.changed();
  }

  private changed(quiet = false) {
    this.fixTree();
    this.render();
    if (!quiet) this.opts.onChange?.(this.getDoc());
    this.emitHistory();
    this.emitSelect();
  }

  private restore(str: string, remote?: { collapsed: string[] }) {
    const d = JSON.parse(str) as { title: string; nodes: MapNode[]; layout: Layout };
    const keepCollapsed = this.collapsed;
    const oldPos = new Map<string, N>();
    for (const n of this.byId.values()) oldPos.set(n.i, n);
    // 前の箱の見た目と位置を引き継ぎ、変わった所だけ動かす(引き継いだ古い箱からは見た目を外す)
    const handOver = (prev: N) => {
      prev.el = undefined;
      prev.edge = undefined;
      prev.tx = undefined;
      prev.fold = undefined;
      prev.peer = undefined;
    };
    const root: N = { ...this.root, t: d.title, kids: [] };
    handOver(this.root);
    const next = new Map<string, N>([["root", root]]);
    for (const m of d.nodes) {
      const parent = next.get(m.p) ?? root;
      const prev = oldPos.get(m.i);
      const n: N = prev
        ? { ...prev, t: m.t, c: m.c, s: m.s, kids: [], parent }
        : { i: m.i, t: m.t, c: m.c, s: m.s, kids: [], parent, depth: 0, root: false, w: 0, h: 0, x: 0, y: 0, side: "r", color: 0 };
      if (prev) handOver(prev);
      next.set(n.i, n);
      parent.kids.push(n);
    }
    this.vis = this.vis.map((n) => next.get(n.i) ?? n);
    // 無くなる箱は消える動きへ
    for (const [id, n] of oldPos) if (!next.has(id)) this.retire(n, next);
    this.byId = next;
    this.root = root;
    this.layout = d.layout === "right" ? "right" : "both";
    this.collapsed = new Set([...(remote ? remote.collapsed : keepCollapsed)].filter((id) => next.has(id)));
    if (this.sel && !next.has(this.sel)) this.sel = null;
    this.changed(!!remote);
  }

  /**
   * 他の人の書き換えを取り込む(変わった所だけが、ばねで動く)。
   * 「元に戻す」の控えにも同じ変更を当てるので、自分の「元に戻す」で他の人の書き換えは消えない。
   */
  applyRemote(doc: MapDoc, remoteOps: Op[]) {
    if (remoteOps.length) {
      const tf = (str: string) => {
        const d = JSON.parse(str) as { title: string; nodes: MapNode[]; layout: Layout };
        const n = applyOps({ v: 1, title: d.title, nodes: d.nodes, layout: d.layout, collapsed: [] }, remoteOps);
        return JSON.stringify({ title: n.title, nodes: n.nodes, layout: n.layout });
      };
      this.undoStack = this.undoStack.map(tf);
      this.redoStack = this.redoStack.map(tf);
    }
    // 書いている途中の箱が消されたら、書くのをやめる(履歴には触らない)
    const ed = this.editing;
    if (ed && ed.id !== "root" && !doc.nodes.some((n) => n.i === ed.id)) {
      this.editing = null;
      ed.span.removeEventListener("keydown", this.onEditKey);
      ed.span.removeEventListener("blur", this.onEditBlur);
      ed.span.removeEventListener("input", this.onEditInput);
      ed.span.removeAttribute("contenteditable");
      ed.span.removeAttribute("role");
      ed.span.removeAttribute("aria-label");
      if (document.activeElement === ed.span) ed.span.blur();
      this.opts.onEditing?.(false);
    }
    this.restore(JSON.stringify({ title: doc.title, nodes: doc.nodes, layout: doc.layout }), { collapsed: doc.collapsed ?? [] });
  }

  /** 他の人が選んでいる箱 */
  setPeers(marks: PeerMark[]) {
    const next = new Map<string, PeerMark[]>();
    for (const m of marks) {
      if (!this.byId.has(m.sel)) continue;
      const list = next.get(m.sel) ?? [];
      list.push(m);
      next.set(m.sel, list);
    }
    const touched = new Set([...this.peers.keys(), ...next.keys()]);
    this.peers = next;
    for (const id of touched) {
      const n = this.byId.get(id);
      if (n?.el) this.paintEl(n);
    }
  }

  undo() {
    if (!this.undoStack.length || !this.editable()) return;
    this.finishEdit(true);
    this.redoStack.push(this.snapshot());
    this.restore(this.undoStack.pop()!);
  }

  redo() {
    if (!this.redoStack.length || !this.editable()) return;
    this.finishEdit(true);
    this.undoStack.push(this.snapshot());
    this.restore(this.redoStack.pop()!);
  }

  private newNode(parent: N): N {
    const n: N = { i: newId(), t: "", kids: [], parent, depth: parent.depth + 1, root: false, w: 0, h: 0, x: 0, y: 0, side: parent.side, color: parent.color };
    if (parent.root) {
      n.s = this.lighterSide();
      n.c = this.nextColor();
    }
    this.byId.set(n.i, n);
    return n;
  }

  private lighterSide(): Side {
    if (this.layout === "right") return "r";
    let r = 0;
    let l = 0;
    for (const k of this.root.kids) {
      const h = this.subH(k) + VG1;
      if (k.s === "l") l += h;
      else r += h;
    }
    return l < r ? "l" : "r";
  }

  private nextColor(): number {
    const used = new Array(COLOR_COUNT).fill(0);
    for (const k of this.root.kids) if (typeof k.c === "number") used[k.c]++;
    const min = Math.min(...used);
    const lastC = this.root.kids.length ? (this.root.kids[this.root.kids.length - 1].c ?? 0) : -1;
    for (let j = 1; j <= COLOR_COUNT; j++) {
      const c = (lastC + j) % COLOR_COUNT;
      if (used[c] === min) return c;
    }
    return 0;
  }

  addChild(id = this.sel) {
    const n = id ? this.byId.get(id) : null;
    if (!n || !this.editable()) return;
    let c: N | undefined;
    this.mutate(() => {
      c = this.newNode(n);
      n.kids.push(c);
      this.collapsed.delete(n.i);
      this.sel = c.i;
    });
    if (c) this.startEdit(c.i, true);
  }

  addSibling(id = this.sel) {
    const n = id ? this.byId.get(id) : null;
    if (!n || !this.editable()) return;
    if (n.root) return this.addChild(id);
    const p = n.parent!;
    let c: N | undefined;
    this.mutate(() => {
      c = this.newNode(p);
      if (p.root) {
        c.s = n.s;
      }
      p.kids.splice(p.kids.indexOf(n) + 1, 0, c);
      this.sel = c.i;
    });
    if (c) this.startEdit(c.i, true);
  }

  remove(id = this.sel) {
    const n = id ? this.byId.get(id) : null;
    if (!n || n.root || !this.editable()) return;
    const p = n.parent!;
    const idx = p.kids.indexOf(n);
    let cnt = 0;
    const count = (x: N) => {
      cnt++;
      x.kids.forEach(count);
    };
    count(n);
    this.mutate(() => {
      p.kids.splice(idx, 1);
      const drop = (x: N) => {
        this.byId.delete(x.i);
        x.kids.forEach(drop);
      };
      drop(n);
      const next = p.kids[idx] ?? p.kids[idx - 1] ?? p;
      this.sel = next.i;
    });
    this.opts.onRemoved?.(cnt);
  }

  move(id: string | null, dir: -1 | 1) {
    const n = id ? this.byId.get(id) : null;
    if (!n || n.root || !this.editable()) return;
    const p = n.parent!;
    const i = p.kids.indexOf(n);
    let j = i + dir;
    // まん中の直下は、同じ側の中で入れ替える
    if (p.root && this.layout === "both") {
      while (j >= 0 && j < p.kids.length && p.kids[j].s !== n.s) j += dir;
    }
    if (j < 0 || j >= p.kids.length) return;
    this.mutate(() => {
      p.kids.splice(i, 1);
      p.kids.splice(j, 0, n);
    });
  }

  outdent(id = this.sel) {
    const n = id ? this.byId.get(id) : null;
    if (!n || n.root || !n.parent || n.parent.root || !this.editable()) return;
    const p = n.parent;
    const gp = p.parent!;
    this.mutate(() => {
      p.kids.splice(p.kids.indexOf(n), 1);
      gp.kids.splice(gp.kids.indexOf(p) + 1, 0, n);
      n.parent = gp;
      if (gp.root) {
        n.s = p.s;
        n.c = n.color;
      }
    });
  }

  private reparent(id: string, targetId: string, mode: "child" | "before" | "after", side?: Side): boolean {
    const n = this.byId.get(id);
    const t = this.byId.get(targetId);
    if (!n || !t || n.root || n === t || isAncestor(n, t)) return false;
    if (mode !== "child" && t.root) return false;
    const newParent = mode === "child" ? t : t.parent!;
    this.mutate(() => {
      const op = n.parent!;
      op.kids.splice(op.kids.indexOf(n), 1);
      if (mode === "child") newParent.kids.push(n);
      else newParent.kids.splice(newParent.kids.indexOf(t) + (mode === "after" ? 1 : 0), 0, n);
      n.parent = newParent;
      if (newParent.root) {
        n.s = mode === "child" ? (side ?? this.lighterSide()) : t.s;
        if (typeof n.c !== "number") n.c = n.color >= 0 ? n.color : this.nextColor();
      } else if (op.root) {
        // 枝の色は引き継がない(行き先の色に合わせる)
        n.c = undefined;
      }
      this.collapsed.delete(newParent.i);
      this.sel = n.i;
    });
    return true;
  }

  setColor(id: string | null, c: number) {
    const n = id ? this.byId.get(id) : null;
    if (!n || n.root || n.c === c) return;
    this.mutate(() => {
      n.c = c;
    });
  }

  setText(id: string, text: string) {
    const n = this.byId.get(id);
    if (!n) return;
    const t = clean(text);
    if (t === n.t) return;
    this.mutate(() => {
      n.t = t;
    });
  }

  setLayout(l: Layout) {
    if (l === this.layout || !this.editable()) return;
    this.mutate(() => {
      this.layout = l;
      if (l === "both") {
        const half = Math.ceil(this.root.kids.length / 2);
        this.root.kids.forEach((k, idx) => (k.s = idx < half ? "r" : "l"));
      }
    });
    setTimeout(() => this.fit(true), 30);
  }

  getLayout() {
    return this.layout;
  }

  toggle(id: string | null) {
    const n = id ? this.byId.get(id) : null;
    if (!n || !n.kids.length || n.root) return;
    if (this.collapsed.has(n.i)) this.collapsed.delete(n.i);
    else this.collapsed.add(n.i);
    this.render();
    this.emitSelect();
    if (this.editable()) this.opts.onChange?.(this.getDoc());
  }

  /** AI の案を足す(1回の「元に戻す」で全部消える) */
  addIdeas(id: string, ideas: { t: string; c?: string[] }[]) {
    const n = this.byId.get(id);
    if (!n || !this.editable() || !ideas.length) return;
    let k = 0;
    this.mutate(() => {
      for (const idea of ideas) {
        const c = this.newNode(n);
        c.t = clean(idea.t);
        n.kids.push(c);
        (c as N & { delay?: number }).delay = 0.07 * k++;
        for (const sub of idea.c ?? []) {
          const g = this.newNode(c);
          g.t = clean(sub);
          c.kids.push(g);
          (g as N & { delay?: number }).delay = 0.07 * k++;
        }
      }
      this.collapsed.delete(n.i);
    });
    setTimeout(() => this.ensureVisible(id, true), 60);
  }

  setLoading(id: string | null) {
    const prev = this.loadingId ? this.byId.get(this.loadingId) : undefined;
    prev?.el?.classList.remove("loading");
    this.loadingId = id;
    const n = id ? this.byId.get(id) : undefined;
    n?.el?.classList.add("loading");
  }

  pathOf(id: string): string[] {
    const out: string[] = [];
    for (let n = this.byId.get(id) ?? null; n; n = n.parent) out.unshift(n.t);
    return out;
  }

  kidsOf(id: string): string[] {
    return (this.byId.get(id)?.kids ?? []).map((k) => k.t);
  }

  getSelected() {
    return this.sel;
  }

  // ---------- 描く ----------
  private visKids(n: N) {
    return n.kids.length && !this.collapsed.has(n.i) ? n.kids : [];
  }

  private subHCache = new Map<string, number>();
  private subH(n: N): number {
    const hit = this.subHCache.get(n.i);
    if (hit !== undefined) return hit;
    const kids = this.visKids(n);
    let v = n.h;
    if (kids.length) {
      const g = n.depth === 0 ? VG1 : VG;
      let s = 0;
      for (const c of kids) s += this.subH(c);
      s += g * (kids.length - 1);
      v = Math.max(n.h, s);
    }
    this.subHCache.set(n.i, v);
    return v;
  }

  private makeEl(n: N) {
    const el = document.createElement("div");
    el.dataset.id = n.i;
    const tx = document.createElement("span");
    tx.className = "mm-tx";
    el.append(tx);
    n.el = el;
    n.tx = tx;
    this.layer.append(el);
  }

  private paintEl(n: N) {
    const el = n.el!;
    const cls = ["mm-node", n.root ? "d0" : n.depth === 1 ? "d1" : "dn", n.side === "l" ? "left" : "right"];
    if (this.sel === n.i) cls.push("sel");
    if (this.collapsed.has(n.i)) cls.push("closed");
    if (this.loadingId === n.i) cls.push("loading");
    if (this.editing?.id === n.i) cls.push("editing");
    if (!n.t && !(this.editing?.id === n.i)) cls.push("empty");
    const pr = this.peers.get(n.i);
    if (pr) cls.push("peer");
    el.className = cls.join(" ");
    if (pr) {
      el.style.setProperty("--pc", pr[0].color);
      if (!n.peer) {
        const b = document.createElement("span");
        b.className = "mm-peer";
        b.setAttribute("aria-hidden", "true");
        el.append(b);
        n.peer = b;
      }
      n.peer.textContent = pr[0].label;
      n.peer.style.background = pr[0].color;
      el.setAttribute("data-peer", pr.map((p) => p.name).join("・"));
    } else if (n.peer) {
      n.peer.remove();
      n.peer = undefined;
      el.removeAttribute("data-peer");
    }
    el.style.setProperty("--c", n.root ? "#6B7280" : PALETTE[n.color % PALETTE.length]);
    if (this.editing?.id !== n.i && n.tx!.textContent !== n.t) n.tx!.textContent = n.t;
    // たたむ丸(子がある時だけ)
    if (n.kids.length && !n.root) {
      if (!n.fold) {
        const b = document.createElement("button");
        b.type = "button";
        b.tabIndex = -1;
        b.className = "mm-fold";
        el.append(b);
        n.fold = b;
      }
      const closed = this.collapsed.has(n.i);
      let cnt = 0;
      const count = (x: N) => x.kids.forEach((k) => (cnt++, count(k)));
      count(n);
      n.fold.textContent = closed ? String(cnt) : "";
      n.fold.setAttribute("aria-label", closed ? `開く(${cnt})` : "たたむ");
    } else if (n.fold) {
      n.fold.remove();
      n.fold = undefined;
    }
    el.setAttribute("aria-selected", this.sel === n.i ? "true" : "false");
  }

  /** 見えなくなる箱を、親の方へ吸い込ませてから消す */
  private retire(n: N, alive?: Map<string, N>) {
    if (!n.el) return;
    const el = n.el;
    const edge = n.edge;
    n.el = undefined;
    n.edge = undefined;
    n.tx = undefined;
    n.fold = undefined;
    n.peer = undefined;
    el.classList.add("leaving");
    el.style.pointerEvents = "none";
    const v = n.v ?? { x: n.x, y: n.y, s: 1, o: 1, vx: 0, vy: 0, vs: 0, vo: 0, delay: 0 };
    v.delay = 0;
    const self = n;
    const anchor = () => {
      // 一番近い、今も見えている祖先
      const map = alive ?? this.byId;
      for (let p = self.parent; p; p = p.parent) {
        const live = map.get(p.i) ?? p;
        if (live.el && live.v) return live;
      }
      return null;
    };
    this.ghosts.push({
      el,
      edge,
      v,
      w: n.w,
      h: n.h,
      side: n.side,
      depth: n.depth,
      to: () => {
        const a = anchor();
        if (!a || !a.v) return { x: v.x, y: v.y };
        return { x: a.v.x + a.w / 2 - n.w / 2, y: a.v.y + a.h / 2 - n.h / 2 };
      },
      from: () => {
        const a = anchor();
        if (!a || !a.v) return null;
        return { x: a.v.x, y: a.v.y, w: a.w, h: a.h, s: a.v.s };
      },
    });
  }

  render() {
    const root = this.root;
    if (!root) return;
    const vis: N[] = [];
    const walk = (n: N) => {
      vis.push(n);
      this.visKids(n).forEach(walk);
    };
    walk(root);
    const visSet = new Set(vis);
    // 見えなくなった箱(消した・たたんだ)
    for (const n of this.vis) if (!visSet.has(n) && n.el) this.retire(n);
    for (const n of this.byId.values()) if (!visSet.has(n) && n.el) this.retire(n);
    // 箱を作る・塗る
    const fresh: N[] = [];
    for (const n of vis) {
      if (!n.el) {
        this.makeEl(n);
        fresh.push(n);
      }
      this.paintEl(n);
    }
    // 大きさを測る
    for (const n of vis) {
      n.w = n.el!.offsetWidth;
      n.h = n.el!.offsetHeight;
    }
    this.subHCache.clear();
    this.place();
    // 新しい箱は、親の位置から生まれる
    for (const n of fresh) {
      const p = n.parent;
      const d = (n as N & { delay?: number }).delay ?? 0;
      delete (n as N & { delay?: number }).delay;
      if (p && p.v && !this.reduced) {
        const px = p.v.x + p.w / 2 - n.w / 2;
        const py = p.v.y + p.h / 2 - n.h / 2;
        n.v = { x: px, y: py, s: 0.35, o: 0, vx: 0, vy: 0, vs: 0, vo: 0, delay: d };
      } else {
        n.v = { x: n.x, y: n.y, s: 1, o: 1, vx: 0, vy: 0, vs: 0, vo: 0, delay: 0 };
      }
      this.applyNode(n);
    }
    // 線
    for (const n of vis) {
      if (n.root) continue;
      if (!n.edge) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("class", "mm-edge");
        this.links.append(path);
        n.edge = path;
      }
      n.edge.style.fill = PALETTE[n.color % PALETTE.length];
    }
    this.vis = vis;
    this.kick();
  }

  private place() {
    const root = this.root;
    root.x = -root.w / 2;
    root.y = -root.h / 2;
    root.side = "r";
    const kids = this.visKids(root);
    const right = this.layout === "right" ? kids : kids.filter((k) => k.s !== "l");
    const left = this.layout === "right" ? [] : kids.filter((k) => k.s === "l");
    const group = (list: N[], side: Side) => {
      if (!list.length) return;
      let total = 0;
      for (const c of list) total += this.subH(c);
      total += VG1 * (list.length - 1);
      let y = -total / 2;
      for (const c of list) {
        this.placeNode(c, side, y, root);
        y += this.subH(c) + VG1;
      }
    };
    group(right, "r");
    group(left, "l");
  }

  private placeNode(n: N, side: Side, top: number, parent: N) {
    const sh = this.subH(n);
    n.side = side;
    n.y = top + (sh - n.h) / 2;
    const gap = n.depth === 1 ? GAP1 : GAP;
    n.x = side === "r" ? parent.x + parent.w + gap : parent.x - gap - n.w;
    const kids = this.visKids(n);
    if (!kids.length) return;
    let total = 0;
    for (const c of kids) total += this.subH(c);
    total += VG * (kids.length - 1);
    let y = n.y + n.h / 2 - total / 2;
    for (const c of kids) {
      this.placeNode(c, side, y, n);
      y += this.subH(c) + VG;
    }
  }

  // ---------- 動き(ばね) ----------
  private kick() {
    // テストや外から「今動いているか」が分かるように印を付ける
    this.vp.dataset.moving = "1";
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  private step(v: V, tx: number, ty: number, ts: number, to: number, dt: number): boolean {
    if (this.reduced) {
      v.x = tx;
      v.y = ty;
      v.s = ts;
      v.o = to;
      return false;
    }
    if (v.delay > 0) {
      v.delay -= dt;
      return true;
    }
    const k = SPRING_K;
    const c = SPRING_C;
    v.vx += (-k * (v.x - tx) - c * v.vx) * dt;
    v.vy += (-k * (v.y - ty) - c * v.vy) * dt;
    v.vs += (-k * (v.s - ts) - c * v.vs) * dt;
    v.vo += (-k * 1.4 * (v.o - to) - c * 1.2 * v.vo) * dt;
    v.x += v.vx * dt;
    v.y += v.vy * dt;
    v.s += v.vs * dt;
    v.o += v.vo * dt;
    const moving =
      Math.abs(v.x - tx) > 0.15 ||
      Math.abs(v.y - ty) > 0.15 ||
      Math.abs(v.s - ts) > 0.002 ||
      Math.abs(v.o - to) > 0.01 ||
      Math.abs(v.vx) + Math.abs(v.vy) > 0.3;
    if (!moving) {
      v.x = tx;
      v.y = ty;
      v.s = ts;
      v.o = to;
      v.vx = v.vy = v.vs = v.vo = 0;
    }
    return moving;
  }

  private applyNode(n: N) {
    const v = n.v!;
    n.el!.style.transform = `translate3d(${f1(v.x)}px,${f1(v.y)}px,0) scale(${Math.max(0.01, v.s).toFixed(3)})`;
    n.el!.style.opacity = String(Math.min(1, Math.max(0, v.o)).toFixed(3));
  }

  private edgePath(px: number, py: number, pw: number, ph: number, ps: number, cx: number, cy: number, cw: number, ch: number, cs: number, side: Side, depth: number) {
    const pcx = px + pw / 2;
    const pcy = py + ph / 2;
    const ccx = cx + cw / 2;
    const ccy = cy + ch / 2;
    const sx = side === "r" ? pcx + (pw * ps) / 2 : pcx - (pw * ps) / 2;
    const ex = side === "r" ? ccx - (cw * cs) / 2 : ccx + (cw * cs) / 2;
    const sy = pcy;
    const ey = ccy;
    const w0 = depth === 1 ? 5 : depth === 2 ? 3 : 2.2;
    const w1 = depth === 1 ? 2.6 : depth === 2 ? 1.8 : 1.4;
    const dx = (ex - sx) * 0.5;
    const c1 = sx + dx;
    const c2 = ex - dx;
    return (
      `M${f1(sx)} ${f1(sy - w0 / 2)}C${f1(c1)} ${f1(sy - w0 / 2)} ${f1(c2)} ${f1(ey - w1 / 2)} ${f1(ex)} ${f1(ey - w1 / 2)}` +
      `L${f1(ex)} ${f1(ey + w1 / 2)}C${f1(c2)} ${f1(ey + w1 / 2)} ${f1(c1)} ${f1(sy + w0 / 2)} ${f1(sx)} ${f1(sy + w0 / 2)}Z`
    );
  }

  private tick(now: number) {
    const dt = Math.min(0.034, Math.max(0.001, (now - this.last) / 1000));
    this.last = now;
    let busy = false;
    for (const n of this.vis) {
      if (!n.v || !n.el) continue;
      const m = this.step(n.v, n.x, n.y, 1, 1, dt);
      busy = busy || m;
      this.applyNode(n);
    }
    // 線は、両端の今の位置から毎回引き直す
    for (const n of this.vis) {
      if (n.root || !n.edge || !n.v || !n.parent?.v) continue;
      const p = n.parent;
      n.edge.setAttribute(
        "d",
        this.edgePath(p.v!.x, p.v!.y, p.w, p.h, p.v!.s, n.v.x, n.v.y, n.w, n.h, n.v.s, n.side, n.depth),
      );
      n.edge.style.opacity = String(Math.min(1, Math.max(0, n.v.o)).toFixed(3));
    }
    // 消えていく箱
    this.ghosts = this.ghosts.filter((g) => {
      const to = g.to();
      const m = this.step(g.v, to.x, to.y, 0.2, 0, dt);
      g.el.style.transform = `translate3d(${f1(g.v.x)}px,${f1(g.v.y)}px,0) scale(${Math.max(0.01, g.v.s).toFixed(3)})`;
      g.el.style.opacity = String(Math.max(0, g.v.o).toFixed(3));
      const from = g.from();
      if (g.edge && from) {
        g.edge.setAttribute("d", this.edgePath(from.x, from.y, from.w, from.h, from.s, g.v.x, g.v.y, g.w, g.h, g.v.s, g.side, g.depth));
        g.edge.style.opacity = String(Math.max(0, g.v.o).toFixed(3));
      }
      if (!m || g.v.o < 0.02) {
        g.el.remove();
        g.edge?.remove();
        return false;
      }
      busy = true;
      return true;
    });
    // 見ている場所
    if (this.cam) {
      const c = this.cam;
      if (this.reduced) {
        this.tx = c.tx;
        this.ty = c.ty;
        this.sc = c.sc;
        this.cam = null;
      } else {
        const k = 160;
        const d = 26;
        c.vtx += (-k * (this.tx - c.tx) - d * c.vtx) * dt;
        c.vty += (-k * (this.ty - c.ty) - d * c.vty) * dt;
        c.vsc += (-k * (this.sc - c.sc) - d * c.vsc) * dt;
        this.tx += c.vtx * dt;
        this.ty += c.vty * dt;
        this.sc += c.vsc * dt;
        if (Math.abs(this.tx - c.tx) < 0.3 && Math.abs(this.ty - c.ty) < 0.3 && Math.abs(this.sc - c.sc) < 0.002) {
          this.tx = c.tx;
          this.ty = c.ty;
          this.sc = c.sc;
          this.cam = null;
        } else busy = true;
      }
      this.applyCam();
    }
    if (busy) this.raf = requestAnimationFrame((t) => this.tick(t));
    else {
      this.raf = 0;
      delete this.vp.dataset.moving;
    }
  }

  // ---------- 見る場所 ----------
  private applyCam() {
    this.world.style.transform = `translate3d(${f1(this.tx)}px,${f1(this.ty)}px,0) scale(${this.sc.toFixed(4)})`;
    this.vp.style.setProperty("--gx", `${f1(this.tx)}px`);
    this.vp.style.setProperty("--gy", `${f1(this.ty)}px`);
    this.vp.style.setProperty("--gs", `${f1(24 * this.sc)}px`);
  }

  private camTo(tx: number, ty: number, sc: number, animate = true) {
    if (!animate || this.reduced) {
      this.cam = null;
      this.tx = tx;
      this.ty = ty;
      this.sc = sc;
      this.applyCam();
      return;
    }
    this.cam = { tx, ty, sc, vtx: this.cam?.vtx ?? 0, vty: this.cam?.vty ?? 0, vsc: this.cam?.vsc ?? 0 };
    this.kick();
  }

  private bounds() {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const n of this.vis) {
      x0 = Math.min(x0, n.x);
      y0 = Math.min(y0, n.y);
      x1 = Math.max(x1, n.x + n.w);
      y1 = Math.max(y1, n.y + n.h);
    }
    return { x0, y0, x1, y1 };
  }

  /**
   * 全体が見えるように。
   * readable=true(開いた時)は、文字が読める大きさ(0.8倍)より小さくしない。はみ出す分は指で動かして見る。
   */
  fit(animate = true, readable = false) {
    if (!this.vis.length) return;
    const vw = this.vp.clientWidth;
    const vh = this.vp.clientHeight;
    const b = this.bounds();
    const padX = 28;
    const padTop = 84;
    const padBottom = 112;
    const w = b.x1 - b.x0;
    const h = b.y1 - b.y0;
    let sc = Math.max(0.3, Math.min(1.15, (vw - padX * 2) / Math.max(w, 1), (vh - padTop - padBottom) / Math.max(h, 1)));
    let cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    if (readable && sc < 0.8) {
      sc = 0.8;
      // 入りきらない時は、まん中の箱を軸に置く
      cx = this.root.x + this.root.w / 2;
    }
    this.camTo(vw / 2 - cx * sc, padTop + (vh - padTop - padBottom) / 2 - cy * sc, sc, animate);
  }

  zoomBy(f: number, cx = this.vp.clientWidth / 2, cy = this.vp.clientHeight / 2) {
    const base = this.cam ?? { tx: this.tx, ty: this.ty, sc: this.sc };
    const ns = Math.min(2.5, Math.max(0.2, base.sc * f));
    this.camTo(cx - (cx - base.tx) * (ns / base.sc), cy - (cy - base.ty) * (ns / base.sc), ns, true);
  }

  private zoomNow(ns: number, cx: number, cy: number, from = { tx: this.tx, ty: this.ty, sc: this.sc }) {
    ns = Math.min(2.5, Math.max(0.2, ns));
    this.cam = null;
    this.tx = cx - (cx - from.tx) * (ns / from.sc);
    this.ty = cy - (cy - from.ty) * (ns / from.sc);
    this.sc = ns;
    this.applyCam();
  }

  ensureVisible(id: string, animate = true) {
    const n = this.byId.get(id);
    if (!n || !n.el) return;
    const vw = this.vp.clientWidth;
    const vvh = window.visualViewport ? Math.min(window.visualViewport.height, this.vp.clientHeight) : this.vp.clientHeight;
    const m = 24;
    const top = 76;
    const bottom = this.editing ? 24 : 120;
    const base = this.cam ?? { tx: this.tx, ty: this.ty, sc: this.sc };
    // 子が増えた時は、子も入るように
    let x0 = n.x;
    let x1 = n.x + n.w;
    let y0 = n.y;
    let y1 = n.y + n.h;
    for (const k of this.visKids(n)) {
      x0 = Math.min(x0, k.x);
      x1 = Math.max(x1, k.x + k.w);
      y0 = Math.min(y0, k.y);
      y1 = Math.max(y1, k.y + k.h);
    }
    const sx0 = base.tx + x0 * base.sc;
    const sx1 = base.tx + x1 * base.sc;
    const sy0 = base.ty + y0 * base.sc;
    const sy1 = base.ty + y1 * base.sc;
    let dx = 0;
    let dy = 0;
    if (sx1 > vw - m) dx = vw - m - sx1;
    if (sx0 + dx < m) dx = m - sx0;
    if (sy1 > vvh - bottom) dy = vvh - bottom - sy1;
    if (sy0 + dy < top) dy = top - sy0;
    if (dx || dy) this.camTo(base.tx + dx, base.ty + dy, base.sc, animate);
  }

  // ---------- 選ぶ ----------
  select(id: string | null) {
    if (id && !this.byId.has(id)) id = null;
    if (this.sel === id) return;
    const prev = this.sel ? this.byId.get(this.sel) : null;
    this.sel = id;
    if (prev?.el) this.paintEl(prev);
    const n = id ? this.byId.get(id) : null;
    if (n?.el) this.paintEl(n);
    this.emitSelect();
  }

  private emitSelect() {
    const n = this.sel ? this.byId.get(this.sel) : null;
    if (!n || this.readOnly) return this.opts.onSelect?.(null);
    this.opts.onSelect?.({
      id: n.i,
      root: n.root,
      depth: n.depth,
      hasKids: n.kids.length > 0,
      collapsed: this.collapsed.has(n.i),
      color: n.color,
      text: n.t,
    });
  }

  private emitHistory() {
    this.opts.onHistory?.({ canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 });
  }

  // ---------- その場で書く ----------
  startEdit(id: string | null = this.sel, isNew = false) {
    if (!id || !this.editable()) return;
    this.finishEdit(false);
    const n = this.byId.get(id);
    if (!n || !n.el || !n.tx) return;
    this.select(id);
    const span = n.tx;
    span.textContent = n.t;
    try {
      span.contentEditable = "plaintext-only";
    } catch {
      span.contentEditable = "true";
    }
    if (span.contentEditable !== "plaintext-only") span.contentEditable = "true";
    span.setAttribute("role", "textbox");
    span.setAttribute("aria-label", n.root ? "まん中" : "言葉");
    span.spellcheck = false;
    this.editing = { id, span, orig: n.t, isNew };
    this.paintEl(n);
    this.opts.onEditing?.(true);
    span.focus({ preventScroll: true });
    const r = document.createRange();
    r.selectNodeContents(span);
    if (!isNew) r.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    span.addEventListener("keydown", this.onEditKey);
    span.addEventListener("blur", this.onEditBlur);
    span.addEventListener("input", this.onEditInput);
    setTimeout(() => this.ensureVisible(id), 30);
  }

  isEditing() {
    return !!this.editing;
  }

  private onEditInput = () => {
    // 文字が増えて箱が大きくなったら並べ直す
    const ed = this.editing;
    if (!ed) return;
    const n = this.byId.get(ed.id);
    if (!n?.el) return;
    const w = n.el.offsetWidth;
    const h = n.el.offsetHeight;
    if (w !== n.w || h !== n.h) {
      this.render();
    }
  };

  private onEditKey = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    const ed = this.editing;
    if (!ed) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const id = ed.id;
      const wasNew = ed.isNew;
      const txt = clean(ed.span.innerText);
      this.finishEdit(false);
      // 新しい箱を書き終えたら、すぐ下にもう1つ(空のまま Enter で終わる)
      const n = this.byId.get(id);
      if (wasNew && txt && n && !n.root) this.addSibling(id);
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.finishEdit(true);
    } else if (e.key === "Tab") {
      e.preventDefault();
      const id = ed.id;
      this.finishEdit(false);
      if (this.byId.has(id)) {
        if (e.shiftKey) this.outdent(id);
        else this.addChild(id);
      }
    }
    e.stopPropagation();
  };

  private onEditBlur = () => {
    setTimeout(() => {
      if (this.editing && document.activeElement !== this.editing.span) this.finishEdit(false);
    }, 0);
  };

  finishEdit(cancel = false) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    ed.span.removeEventListener("keydown", this.onEditKey);
    ed.span.removeEventListener("blur", this.onEditBlur);
    ed.span.removeEventListener("input", this.onEditInput);
    const txt = clean(ed.span.innerText);
    ed.span.removeAttribute("contenteditable");
    ed.span.removeAttribute("role");
    ed.span.removeAttribute("aria-label");
    if (document.activeElement === ed.span) ed.span.blur();
    this.opts.onEditing?.(false);
    const n = this.byId.get(ed.id);
    if (!n) return this.render();
    if (n.root) {
      if (cancel || txt === clean(ed.orig)) {
        n.tx!.textContent = n.t;
        return this.render();
      }
      return this.mutate(() => {
        n.t = txt;
      });
    }
    if (cancel || !txt) {
      if (ed.isNew) {
        // 何も書かずに終えた新しい箱は、無かったことにする
        const prev = this.undoStack.pop();
        if (prev) {
          this.sel = n.parent ? n.parent.i : null;
          this.redoStack = [];
          this.restore(prev);
        }
        return;
      }
      n.tx!.textContent = n.t;
      return this.render();
    }
    if (ed.isNew) {
      n.t = txt;
      return this.changed();
    }
    if (txt === clean(ed.orig)) {
      n.tx!.textContent = n.t;
      return this.render();
    }
    this.mutate(() => {
      n.t = txt;
    });
  }

  // ---------- 指・マウス・キー ----------
  setKeyboard(on: boolean) {
    this.keysOn = on;
  }

  private on<K extends keyof HTMLElementEventMap>(t: EventTarget, type: K | string, fn: (e: never) => void, o?: AddEventListenerOptions) {
    t.addEventListener(type, fn as EventListener, o);
    this.disposers.push(() => t.removeEventListener(type, fn as EventListener, o));
  }

  private bind() {
    const vp = this.vp;
    this.on(vp, "pointerdown", (e: PointerEvent) => this.onDown(e));
    this.on(vp, "pointermove", (e: PointerEvent) => this.onMove(e));
    this.on(vp, "pointerup", (e: PointerEvent) => this.onUp(e));
    this.on(vp, "pointercancel", (e: PointerEvent) => this.onCancel(e));
    this.on(vp, "dblclick", (e: MouseEvent) => {
      if (this.readOnly) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const nodeEl = el?.closest?.(".mm-node") as HTMLElement | null;
      if (!nodeEl || el?.closest?.(".mm-fold")) return;
      if (this.editing?.id === nodeEl.dataset.id) return;
      this.startEdit(nodeEl.dataset.id ?? null);
    });
    this.on(
      vp,
      "wheel",
      (e: WheelEvent) => {
        e.preventDefault();
        const r = vp.getBoundingClientRect();
        if (e.ctrlKey || e.metaKey) this.zoomNow(this.sc * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
        else {
          this.cam = null;
          this.tx -= e.deltaX;
          this.ty -= e.deltaY;
          this.applyCam();
        }
      },
      { passive: false },
    );
    // Safari のトラックパッドの拡大(iPhone の2本指は pointer の側で拡大するので、指が触れている間は使わない)
    this.on(vp, "gesturestart", (e: Event) => {
      e.preventDefault();
      this.gesture = this.ptrs.size ? null : { sc: this.sc };
    });
    this.on(vp, "gesturechange", (e: Event & { scale?: number; clientX?: number; clientY?: number }) => {
      e.preventDefault();
      if (!this.gesture || this.ptrs.size) return;
      const r = vp.getBoundingClientRect();
      this.zoomNow(this.gesture.sc * (e.scale ?? 1), (e.clientX ?? r.width / 2) - r.left, (e.clientY ?? r.height / 2) - r.top);
    });
    this.on(vp, "gestureend", (e: Event) => {
      e.preventDefault();
      this.gesture = null;
    });
    this.on(document, "keydown", (e: KeyboardEvent) => this.onKey(e));
  }

  private onDown(e: PointerEvent) {
    const target = e.target as HTMLElement;
    if (this.editing && target.closest?.(".mm-tx[contenteditable]")) return;
    // 指で押した時、あとから来る「まねのマウス操作」で書き始めのカーソルが押した位置へ動かないようにする
    if (e.pointerType !== "mouse") e.preventDefault();
    if (this.editing) this.finishEdit(false);
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      this.vp.setPointerCapture(e.pointerId);
    } catch {
      /* 無視 */
    }
    this.moved = false;
    this.dragArmed = false;
    clearTimeout(this.longT);
    const nodeEl = target.closest?.(".mm-node") as HTMLElement | null;
    const id = nodeEl?.dataset.id ?? null;
    const fold = !!target.closest?.(".mm-fold");
    this.down = { id, fold, type: e.pointerType, wasSel: !!id && this.sel === id };
    if (this.ptrs.size === 1) {
      this.cam = null;
      const canDrag = !!id && !fold && id !== "root" && this.editable();
      this.pan = { x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty, node: canDrag ? id : null };
      if (canDrag && e.pointerType !== "mouse") {
        // 指は長押しで持ち上げる
        this.longT = window.setTimeout(() => {
          if (this.moved || !this.pan) return;
          this.dragArmed = true;
          navigator.vibrate?.(8);
          this.startDrag(e.clientX, e.clientY);
        }, 380);
      }
    } else if (this.ptrs.size === 2) {
      clearTimeout(this.longT);
      this.endDrag(false);
      const p = [...this.ptrs.values()];
      const r = this.vp.getBoundingClientRect();
      this.pinch = {
        d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1,
        sc: this.sc,
        tx: this.tx,
        ty: this.ty,
        cx: (p[0].x + p[1].x) / 2 - r.left,
        cy: (p[0].y + p[1].y) / 2 - r.top,
      };
      this.pan = null;
      this.moved = true;
    }
  }

  private onMove(e: PointerEvent) {
    if (!this.ptrs.has(e.pointerId)) return;
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pinch && this.ptrs.size >= 2) {
      const p = [...this.ptrs.values()];
      const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      this.zoomNow((this.pinch.sc * d) / this.pinch.d, this.pinch.cx, this.pinch.cy, this.pinch);
      return;
    }
    if (!this.pan) return;
    const dx = e.clientX - this.pan.x;
    const dy = e.clientY - this.pan.y;
    if (!this.moved && Math.hypot(dx, dy) < 6) return;
    if (!this.moved) {
      this.moved = true;
      if (!this.dragArmed) clearTimeout(this.longT);
      if (this.pan.node && this.down?.type === "mouse") this.startDrag(e.clientX, e.clientY);
    }
    if (this.dragGhost) {
      this.moveDrag(e.clientX, e.clientY);
      return;
    }
    this.vp.classList.add("panning");
    this.tx = this.pan.tx + dx;
    this.ty = this.pan.ty + dy;
    this.applyCam();
  }

  private onUp(e: PointerEvent) {
    const wasMoved = this.moved;
    const d = this.down;
    clearTimeout(this.longT);
    this.ptrs.delete(e.pointerId);
    if (this.ptrs.size < 2) this.pinch = null;
    if (this.dragGhost) {
      this.endDrag(true);
      if (!this.ptrs.size) this.pan = null;
      return;
    }
    if (!this.ptrs.size) {
      this.pan = null;
      this.vp.classList.remove("panning");
    }
    if (wasMoved || this.ptrs.size || !d) return;
    if (d.fold && d.id) return this.toggle(d.id);
    if (d.id) {
      // もう選んでいる箱をもう一度押す → 書く(ダブルタップも、1回目で選ばれるので同じ道を通る)
      if (!this.readOnly && d.wasSel) {
        this.startEdit(d.id);
        return;
      }
      if (this.readOnly) {
        const n = this.byId.get(d.id);
        if (n && n.kids.length) this.toggle(d.id);
        return;
      }
      this.select(d.id);
    } else this.select(null);
  }

  private onCancel(e: PointerEvent) {
    clearTimeout(this.longT);
    this.ptrs.delete(e.pointerId);
    if (this.ptrs.size < 2) this.pinch = null;
    if (!this.ptrs.size) {
      this.pan = null;
      this.vp.classList.remove("panning");
    }
    this.endDrag(false);
  }

  private startDrag(x: number, y: number) {
    const id = this.pan?.node;
    const n = id ? this.byId.get(id) : null;
    if (!n || !n.el) return;
    const g = document.createElement("div");
    g.className = "mm-drag";
    g.textContent = n.t || " ";
    g.style.setProperty("--c", PALETTE[n.color % PALETTE.length]);
    document.body.append(g);
    this.dragGhost = g;
    n.el.classList.add("dragging");
    this.moveDrag(x, y);
  }

  private moveDrag(x: number, y: number) {
    const g = this.dragGhost;
    if (!g) return;
    g.style.transform = `translate3d(${x + 14}px,${y - 18}px,0)`;
    const n = this.pan?.node ? this.byId.get(this.pan.node) : null;
    const under = document.elementFromPoint(x, y);
    const tEl = under?.closest?.(".mm-node") as HTMLElement | null;
    const t = tEl?.dataset.id ? this.byId.get(tEl.dataset.id) : null;
    let next: typeof this.drop = null;
    if (n && t && t !== n && !isAncestor(n, t)) {
      const r = tEl!.getBoundingClientRect();
      const ry = (y - r.top) / Math.max(1, r.height);
      let mode: "child" | "before" | "after" = "child";
      if (!t.root) mode = ry < 0.28 ? "before" : ry > 0.72 ? "after" : "child";
      const side: Side | undefined = t.root ? (x < r.left + r.width / 2 && this.layout === "both" ? "l" : "r") : undefined;
      if (!(mode === "child" && t === n.parent && !t.root)) next = { id: t.i, mode, side };
      if (mode === "child" && t.root && n.parent === t && n.s === side) next = null;
    }
    if (this.drop?.id !== next?.id || this.drop?.mode !== next?.mode) {
      if (this.drop) this.byId.get(this.drop.id)?.el?.classList.remove("drop-child", "drop-before", "drop-after");
      this.drop = next;
      if (next) this.byId.get(next.id)?.el?.classList.add(`drop-${next.mode}`);
    } else this.drop = next;
  }

  private endDrag(commit: boolean) {
    const g = this.dragGhost;
    if (!g) return;
    g.remove();
    this.dragGhost = null;
    const id = this.pan?.node;
    const n = id ? this.byId.get(id) : null;
    n?.el?.classList.remove("dragging");
    const drop = this.drop;
    if (drop) this.byId.get(drop.id)?.el?.classList.remove("drop-child", "drop-before", "drop-after");
    this.drop = null;
    this.dragArmed = false;
    if (commit && drop && id) this.reparent(id, drop.id, drop.mode, drop.side);
  }

  private onKey(e: KeyboardEvent) {
    if (!this.keysOn || this.editing || this.readOnly) return;
    const tg = e.target as HTMLElement | null;
    const tag = tg?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tg?.isContentEditable) return;
    if (tag === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && (e.key === "y" || e.key === "Y")) {
      e.preventDefault();
      this.redo();
      return;
    }
    if (!this.sel) {
      if (e.key.startsWith("Arrow") || e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
        this.select("root");
      }
      return;
    }
    const n = this.byId.get(this.sel);
    if (!n) return;
    if (e.key === "Tab") {
      e.preventDefault();
      if (e.shiftKey) this.outdent(n.i);
      else this.addChild(n.i);
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.addSibling(n.i);
    } else if (e.key === "F2" || e.key === " ") {
      e.preventDefault();
      this.startEdit(n.i);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      this.remove(n.i);
    } else if (e.key === "Escape") {
      this.select(null);
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      this.move(n.i, e.key === "ArrowUp" ? -1 : 1);
    } else if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      let go: N | null | undefined = null;
      const sameSide = (list: N[]) => (n.root || !n.parent?.root ? list : list.filter((k) => k.side === n.side));
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (!n.root) {
          const list = sameSide(n.parent!.kids);
          go = list[list.indexOf(n) + (e.key === "ArrowUp" ? -1 : 1)];
        }
      } else {
        const out = (e.key === "ArrowRight") === (n.side === "r");
        if (n.root) {
          const want: Side = e.key === "ArrowRight" ? "r" : "l";
          go = this.visKids(n).find((k) => k.side === want);
        } else if (out) {
          if (n.kids.length) {
            if (this.collapsed.has(n.i)) this.toggle(n.i);
            go = n.kids[0];
          }
        } else go = n.parent;
      }
      if (go) {
        this.select(go.i);
        this.ensureVisible(go.i);
      }
    }
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.longT);
    this.dragGhost?.remove();
    this.disposers.forEach((d) => d());
    this.vp.remove();
  }
}
