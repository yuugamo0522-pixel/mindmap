import { expect, test } from "@playwright/test";
import { sanitizeDoc, type MapDoc, type MapNode } from "../src/shared/doc";
import { applyOps, cleanOps, diffOps, docKey, type Op } from "../src/shared/ops";
import { SyncCore, type Batch } from "../src/shared/sync";

// 画面を使わない試し(1回だけ流せば足りるので、パソコンの見本でだけ動かす)
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop", "画面を使わない試しは1回だけ");
});

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 画面での書き換えと同じ種類の書き換えを、でたらめに1つ行う(木の形は壊さない) */
function mutate(doc: MapDoc, r: () => number, tag: string): MapDoc {
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const nodes = doc.nodes.map((n) => ({ ...n }));
  const byId = new Map(nodes.map((n) => [n.i, n]));
  const kids = (p: string) => nodes.filter((n) => n.p === p);
  const under = (id: string, anc: string) => {
    for (let cur: string | undefined = id; cur && cur !== "root"; cur = byId.get(cur)?.p) if (cur === anc) return true;
    return false;
  };
  // 親子の並びを保ったまま、平らな並び(親が先)に直す
  const rebuild = (list: MapNode[]) => {
    const out: MapNode[] = [];
    const walk = (p: string) => list.filter((n) => n.p === p).forEach((n) => (out.push(n), walk(n.i)));
    walk("root");
    return out;
  };
  let title = doc.title;
  let layout = doc.layout;
  let collapsed = [...(doc.collapsed ?? [])];
  let list = nodes;
  const roll = r();
  if (roll < 0.3 || !nodes.length) {
    const parent = nodes.length && r() < 0.8 ? pick(nodes).i : "root";
    const n: MapNode = { i: `${tag}${Math.floor(r() * 1e9).toString(36)}`, p: parent, t: `${tag}${Math.floor(r() * 100)}` };
    if (parent === "root") {
      n.s = r() < 0.5 ? "l" : "r";
      n.c = Math.floor(r() * 8);
    }
    const sib = kids(parent);
    const at = Math.floor(r() * (sib.length + 1));
    const ref = sib[at];
    const idx = ref ? list.indexOf(ref) : list.length;
    list = [...list.slice(0, idx), n, ...list.slice(idx)];
  } else if (roll < 0.42) {
    const n = pick(nodes);
    const gone = new Set(nodes.filter((x) => under(x.i, n.i)).map((x) => x.i));
    list = nodes.filter((x) => !gone.has(x.i));
  } else if (roll < 0.62) {
    const n = pick(nodes);
    const targets = ["root", ...nodes.filter((x) => !under(x.i, n.i)).map((x) => x.i)];
    const p = pick(targets);
    n.p = p;
    if (p === "root") {
      n.s = n.s ?? "r";
      n.c = n.c ?? 0;
    } else delete n.s;
    const rest = list.filter((x) => x !== n);
    const sib = rest.filter((x) => x.p === p);
    const ref = sib[Math.floor(r() * (sib.length + 1))];
    const idx = ref ? rest.indexOf(ref) : rest.length;
    list = [...rest.slice(0, idx), n, ...rest.slice(idx)];
  } else if (roll < 0.8) {
    pick(nodes).t = `${tag}${Math.floor(r() * 1000)}`;
  } else if (roll < 0.87) {
    const n = pick(nodes);
    if (r() < 0.3) delete n.c;
    else n.c = Math.floor(r() * 8);
  } else if (roll < 0.92) {
    const n = pick(nodes);
    collapsed = collapsed.includes(n.i) ? collapsed.filter((x) => x !== n.i) : [...collapsed, n.i];
  } else if (roll < 0.96) {
    title = `${tag}題${Math.floor(r() * 50)}`;
  } else {
    layout = layout === "right" ? "both" : "right";
  }
  return sanitizeDoc({ v: 1, title, nodes: rebuild(list), layout, collapsed });
}

const base: MapDoc = sanitizeDoc({
  v: 1,
  title: "旅行",
  layout: "both",
  nodes: [
    { i: "a", p: "root", t: "行き先", c: 0, s: "r" },
    { i: "a1", p: "a", t: "京都" },
    { i: "a2", p: "a", t: "金沢" },
    { i: "b", p: "root", t: "予算", c: 4, s: "r" },
    { i: "b1", p: "b", t: "宿" },
    { i: "c", p: "root", t: "持ち物", c: 2, s: "l" },
  ],
  collapsed: [],
});

test("差分: a に当てると、ちょうど b になる(でたらめな書き換え3000通り)", () => {
  const r = rng(7);
  let a = base;
  for (let k = 0; k < 3000; k++) {
    let b = a;
    const steps = 1 + Math.floor(r() * 4);
    for (let s = 0; s < steps; s++) b = mutate(b, r, "x");
    const ops = diffOps(a, b);
    expect(docKey(applyOps(a, ops)), `回 ${k}`).toBe(docKey(b));
    // サーバーの形の絞り込みを通しても同じ
    expect(docKey(applyOps(a, cleanOps(JSON.parse(JSON.stringify(ops)))))).toBe(docKey(b));
    // 変わっていなければ、変更は空
    expect(diffOps(b, b)).toEqual([]);
    a = b;
  }
});

test("同時に書く: 3人がでたらめな順で書いても、最後は全員とサーバーが同じ形になる(400通り)", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed);
    let server = base;
    const seen = new Set<string>();
    const clients = ["p", "q", "z"].map((tag) => ({ tag, core: new SyncCore(base), inbox: [] as { b: string; ops: Op[]; from: string }[], online: true }));
    const outbox: { from: string; batch: Batch }[] = [];
    const deliver = (from: string, batch: Batch) => {
      // サーバー: 同じまとまりは1回だけ当てる
      if (seen.has(batch.b)) {
        clients.find((c) => c.tag === from)!.inbox.push({ b: batch.b, ops: [], from });
        return;
      }
      seen.add(batch.b);
      const ops = cleanOps(batch.ops);
      server = applyOps(server, ops);
      for (const c of clients) c.inbox.push({ b: batch.b, ops, from });
    };
    const receiveOne = (c: (typeof clients)[number]) => {
      const m = c.inbox.shift();
      if (!m) return;
      const fresh = c.core.takeBatch();
      if (fresh) outbox.push({ from: c.tag, batch: fresh });
      c.core.receive(m.b, m.ops, m.from === c.tag);
    };
    for (let step = 0; step < 120; step++) {
      const c = clients[Math.floor(r() * clients.length)];
      const roll = r();
      if (roll < 0.35) c.core.setLocal(mutate(c.core.local, r, c.tag));
      else if (roll < 0.55) {
        const b = c.core.takeBatch();
        if (b) outbox.push({ from: c.tag, batch: b });
      } else if (roll < 0.75 && outbox.length) {
        // 送った順に届く(人ごとの順は保たれる)。人と人の間の順はでたらめ
        const who = outbox[Math.floor(r() * outbox.length)].from;
        const j = outbox.findIndex((o) => o.from === who);
        const [o] = outbox.splice(j, 1);
        deliver(o.from, o.batch);
      } else if (roll < 0.97) receiveOne(c);
      else {
        // つなぎ直し: 届いていない知らせは失い、今の形をもらって、送り切れていない物を送り直す
        c.inbox = [];
        for (let j = outbox.length - 1; j >= 0; j--) if (outbox[j].from === c.tag) outbox.splice(j, 1);
        const fresh = c.core.takeBatch();
        void fresh;
        c.core.hello(server);
        for (const b of c.core.sent) outbox.push({ from: c.tag, batch: b });
      }
    }
    // 全部を届け切る
    for (let guard = 0; guard < 10000; guard++) {
      let moved = false;
      for (const c of clients) {
        const b = c.core.takeBatch();
        if (b) {
          outbox.push({ from: c.tag, batch: b });
          moved = true;
        }
      }
      while (outbox.length) {
        const o = outbox.shift()!;
        deliver(o.from, o.batch);
        moved = true;
      }
      for (const c of clients) {
        while (c.inbox.length) {
          receiveOne(c);
          moved = true;
        }
      }
      if (!moved) break;
    }
    for (const c of clients) {
      expect(c.core.sent, `seed ${seed} ${c.tag}`).toEqual([]);
      expect(docKey(c.core.local), `seed ${seed} ${c.tag}`).toBe(docKey(server));
    }
  }
});

test("自分の書き換えは、他の人の書き換えが先に届いても消えない", () => {
  const me = new SyncCore(base);
  // 他の人が「京都」を消した、と同時に、私は「宿」を「宿と温泉」に変えた
  me.setLocal({ ...base, nodes: base.nodes.map((n) => (n.i === "b1" ? { ...n, t: "宿と温泉" } : n)) });
  const mine = me.takeBatch()!;
  const view = me.receive("other", [{ k: "d", i: "a1" }], false)!;
  expect(view.nodes.find((n) => n.i === "b1")!.t).toBe("宿と温泉");
  expect(view.nodes.some((n) => n.i === "a1")).toBe(false);
  // 自分の分が戻ってきても形は変わらない
  expect(me.receive(mine.b, mine.ops, true)).toBeNull();
  expect(me.pending()).toBe(false);
});

test("サーバーの絞り込み: 形の合わない変更は捨てる", () => {
  const ops = cleanOps([
    { k: "n", i: "ok", p: "root", a: null, t: "x\u0001y", c: 3, s: "l" },
    { k: "n", i: "bad id!", p: "root" },
    { k: "n", i: "root", t: "まん中は箱ではない" },
    { k: "d", i: "root" },
    { k: "n", i: "z", p: "../x" },
    { k: "n", i: "c9", c: 99, s: "x", x: "yes" },
    { k: "T", t: "t".repeat(800) },
    { k: "?" },
    "junk",
  ]);
  expect(ops).toEqual([
    { k: "n", i: "ok", p: "root", a: null, t: "xy", c: 3, s: "l" },
    { k: "n", i: "c9" },
    { k: "T", t: "t".repeat(500) },
  ]);
  // 自分の先へは移さない(輪にならない)
  const looped = applyOps(base, [{ k: "n", i: "a", p: "a1", a: null }]);
  expect(looped.nodes.find((n) => n.i === "a")!.p).toBe("root");
  // 親が消えた箱は作らない
  expect(applyOps(base, [{ k: "n", i: "new", p: "nope", t: "x" }]).nodes.some((n) => n.i === "new")).toBe(false);
});
