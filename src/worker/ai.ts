import { HttpError, type Env } from "./env";

/**
 * AI で枝を広げる(Workers AI)。
 * - one: 選んだ箱の右に、ちがう切り口の短い言葉を4つ
 * - tree: まん中しか無い時だけ、枝5本×その先3つ
 * 答えは JSON の形を決めて受け取り、長さ・重なり・数をサーバーで整える。
 */

export interface Idea {
  t: string;
  c?: string[];
}

const ONE_SCHEMA = {
  type: "object",
  properties: { ideas: { type: "array", items: { type: "string" } } },
  required: ["ideas"],
};

const TREE_SCHEMA = {
  type: "object",
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        properties: { t: { type: "string" }, c: { type: "array", items: { type: "string" } } },
        required: ["t", "c"],
      },
    },
  },
  required: ["ideas"],
};

function clip(s: string, n: number) {
  return s.length > n ? s.slice(0, n) : s;
}

function clean(s: unknown): string {
  return clip(
    String(s ?? "")
      .replace(/^[\s\-・*•\d.、)）]+/, "")
      .replace(/[。.]+$/, "")
      .replace(/\s+/g, " ")
      .trim(),
    40,
  );
}

function extract(out: unknown): Record<string, unknown> | null {
  let data: unknown = (out as { response?: unknown })?.response ?? out;
  if (typeof data === "string") {
    const m = data.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      data = JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
  return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
}

function uniq(list: string[], avoid: string[]): string[] {
  const seen = new Set(avoid.map((s) => s.toLowerCase()));
  const out: string[] = [];
  for (const s of list) {
    const k = s.toLowerCase();
    if (!s || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

function prompt(mode: "one" | "tree", path: string[], existing: string[]): string {
  const chain = path.map((t, i) => `${"  ".repeat(i)}- ${t || "(空)"}`).join("\n");
  const ex = existing.length ? existing.map((t) => `- ${t}`).join("\n") : "(なし)";
  const lang = "マップの言葉と同じ言語で書く(日本語なら日本語)。";
  if (mode === "tree") {
    return `あなたはマインドマップの発想を手伝う係です。
まん中のテーマ:
${chain}

決まり:
- テーマを、重ならない5つの切り口(枝)に分ける。
- 各枝に、その先の具体的な言葉を3つ付ける。
- 1つの言葉は短く(日本語なら2〜12文字)。名詞か短い句。文にしない。番号や記号を付けない。
- ${lang}

JSON だけを返す。形: {"ideas":[{"t":"枝","c":["","",""]}]}`;
  }
  return `あなたはマインドマップの発想を手伝う係です。
まん中から選んだ箱までのつながり(下ほど深い):
${chain}

選んだ箱の右に、もうある言葉:
${ex}

決まり:
- 一番下の箱「${path[path.length - 1] || ""}」から広がる、新しい言葉を4つ出す。
- 上のつながりの流れに合わせる。もうある言葉と同じ・似た物は出さない。
- 4つは互いにちがう切り口にする。
- 1つの言葉は短く(日本語なら2〜12文字)。名詞か短い句。文にしない。番号や記号を付けない。
- ${lang}

JSON だけを返す。形: {"ideas":["","","",""]}`;
}

function mock(mode: "one" | "tree", path: string[], existing: string[]): Idea[] {
  const base = path[path.length - 1] || "テーマ";
  if (mode === "tree") {
    return ["A", "B", "C", "D", "E"].map((k) => ({ t: `${base}-${k}`, c: [1, 2, 3].map((j) => `${k}${j}`) }));
  }
  const n = existing.length;
  return [1, 2, 3, 4].map((j) => ({ t: `${base}の案${n + j}` }));
}

export async function aiIdeas(env: Env, body: { path?: unknown; existing?: unknown; mode?: unknown }): Promise<Idea[]> {
  const path = (Array.isArray(body.path) ? body.path : []).slice(-8).map((s) => clip(String(s ?? ""), 120));
  const existing = (Array.isArray(body.existing) ? body.existing : []).slice(0, 40).map((s) => clip(String(s ?? ""), 60));
  const mode = body.mode === "tree" ? "tree" : "one";
  if (!path.length || !path.some((s) => s.trim())) throw new HttpError(400, "path is required");
  if (env.AI_MOCK === "1") return mock(mode, path, existing);

  const model = env.AI_MODEL || "@cf/meta/llama-4-scout-17b-16e-instruct";
  let out: unknown;
  try {
    out = await env.AI.run(model as Parameters<Ai["run"]>[0], {
      messages: [
        { role: "system", content: prompt(mode, path, existing) },
        { role: "user", content: path[path.length - 1] || path[0] },
      ],
      response_format: { type: "json_schema", json_schema: mode === "tree" ? TREE_SCHEMA : ONE_SCHEMA },
      max_tokens: mode === "tree" ? 900 : 300,
      temperature: 0.7,
    } as never);
  } catch (e) {
    console.error("ai error", e instanceof Error ? e.message : e);
    throw new HttpError(502, "AI is not available right now");
  }
  const data = extract(out);
  const raw = Array.isArray(data?.ideas) ? (data!.ideas as unknown[]) : [];
  let ideas: Idea[];
  // まん中やつながりの言葉をそのまま返してくる事があるので、それは枝にしない(本番の AI で 12/5 に見つけた)
  const above = path.map(clean);
  if (mode === "tree") {
    let tops = uniq(
      raw.map((r) => clean(typeof r === "object" && r ? (r as Idea).t : r)),
      above,
    );
    if (!tops.length) {
      // まん中の言葉1つの下に枝を入れて返してきた時は、その中身を枝にする
      const echo = raw.find((r) => typeof r === "object" && r && Array.isArray((r as Idea).c)) as Idea | undefined;
      tops = uniq((echo?.c ?? []).map(clean), above);
      ideas = tops.slice(0, 6).map((t) => ({ t, c: [] }));
    } else {
      ideas = tops.slice(0, 6).map((t) => {
        const item = raw.find((r) => typeof r === "object" && r && clean((r as Idea).t) === t) as Idea | undefined;
        const kids = uniq((Array.isArray(item?.c) ? item!.c : []).map(clean), [t, ...above]).slice(0, 4);
        return { t, c: kids };
      });
    }
  } else {
    ideas = uniq(
      raw.map((r) => clean(typeof r === "object" && r ? (r as Idea).t : r)),
      [...existing, ...above],
    )
      .slice(0, 5)
      .map((t) => ({ t }));
  }
  if (!ideas.length) throw new HttpError(422, "AI returned nothing");
  return ideas;
}

/** 1人1日の回数を数え、上限を超えたら 429 */
export async function countAiUse(env: Env, userId: string) {
  const limit = Number(env.AI_DAILY_LIMIT || "200");
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare(
    `INSERT INTO ai_usage (user_id, day, count) VALUES (?, ?, 1)
       ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1
     RETURNING count`,
  )
    .bind(userId, day)
    .first<{ count: number }>();
  if (row && row.count > limit) throw new HttpError(429, "daily AI limit reached");
}
