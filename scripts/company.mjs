#!/usr/bin/env node
/**
 * 同じアプリを、もう1つ別の Cloudflare アカウント(会社など)に置く。
 * いつもの Cloudflare のログインとは混ぜない(ログインの置き場を ~/.mindmap-company に分ける)。
 *
 *   node scripts/company.mjs login                 その Cloudflare にログイン(ブラウザが開く)
 *   node scripts/company.mjs whoami                いまどのアカウントか
 *   node scripts/company.mjs setup <Google のクライアント ID>
 *                                                  データベースを作り、表を作り、設定 wrangler.company.jsonc を書く
 *   node scripts/company.mjs deploy                公開する(住所は workers.dev のその人の名前の下)
 *
 * wrangler.company.jsonc は公開リポジトリに入れない(.gitignore)。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOME = path.join(homedir(), ".mindmap-company");
const CONFIG = path.join(ROOT, "wrangler.company.jsonc");
const bin = (name) => path.join(ROOT, "node_modules", ".bin", name);

mkdirSync(HOME, { recursive: true, mode: 0o700 });
const env = { ...process.env, HOME, CI: "1" };

function run(cmd, args, { capture = false, extraEnv = {} } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    env: { ...env, ...extraEnv },
    stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
  });
  if (r.status !== 0) {
    if (capture && r.stdout) process.stdout.write(r.stdout);
    process.exit(r.status ?? 1);
  }
  return r.stdout ?? "";
}

/** いつもの wrangler.jsonc を元に、データベースとクライアント ID だけ替えた設定を書く */
function writeConfig(databaseId, clientId) {
  const base = readFileSync(path.join(ROOT, "wrangler.jsonc"), "utf8")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  const c = JSON.parse(base);
  c.$schema = "node_modules/wrangler/config-schema.json";
  c.d1_databases[0].database_id = databaseId;
  c.d1_databases[0].migrations_dir = "migrations";
  c.vars.GOOGLE_CLIENT_ID = clientId;
  writeFileSync(CONFIG, JSON.stringify(c, null, 2) + "\n");
}

const [cmd, arg] = process.argv.slice(2);

if (cmd === "login") {
  run(bin("wrangler"), ["login"], { extraEnv: { CI: "" } });
} else if (cmd === "whoami") {
  run(bin("wrangler"), ["whoami"]);
} else if (cmd === "setup") {
  if (!arg || !/\.apps\.googleusercontent\.com$/.test(arg)) {
    console.error("Google の OAuth クライアント ID(…apps.googleusercontent.com)を渡してください");
    process.exit(1);
  }
  let databaseId = "";
  if (existsSync(CONFIG)) databaseId = JSON.parse(readFileSync(CONFIG, "utf8")).d1_databases?.[0]?.database_id ?? "";
  if (!databaseId) {
    const out = run(bin("wrangler"), ["d1", "create", "mindmap"], { capture: true });
    databaseId = /"?database_id"?\s*[:=]\s*"([0-9a-f-]{36})"/.exec(out)?.[1] ?? "";
    if (!databaseId) {
      process.stdout.write(out);
      console.error("データベースの id を読み取れませんでした");
      process.exit(1);
    }
  }
  writeConfig(databaseId, arg);
  run(bin("wrangler"), ["d1", "migrations", "apply", "mindmap", "--remote", "-c", CONFIG]);
  console.log(`\n準備できました(${path.basename(CONFIG)})。次は: node scripts/company.mjs deploy`);
} else if (cmd === "deploy") {
  if (!existsSync(CONFIG)) {
    console.error("先に setup をしてください");
    process.exit(1);
  }
  // 表の追加があれば先に当てる(何も無ければ何もしない)
  run(bin("wrangler"), ["d1", "migrations", "apply", "mindmap", "--remote", "-c", CONFIG]);
  run(bin("vite"), ["build"], { extraEnv: { MM_CONFIG: CONFIG } });
  run(bin("wrangler"), ["deploy"]);
} else {
  console.log(readFileSync(import.meta.filename, "utf8").split("\n").slice(1, 14).join("\n"));
}
