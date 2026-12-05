# マインドマップ

考えを枝分かれの図にして書く、スマホ向けのウェブアプリ。白いガラスの見た目と、ばねの動きで、文字を少なく・迷わず使えることを大事にしている。

https://mindmap.jikanwari.workers.dev

<p>
  <img src="docs/screen-mobile.png" alt="スマホの画面" width="260">
  <img src="docs/screen-desktop.png" alt="パソコンの画面" width="520">
  <img src="docs/screen-share.png" alt="一緒に書く(共有の画面)" width="260">
</p>

## 使い方

- ＋ → 新しいマップ。まん中に書いて、下に出る道具で枝を足す
- 箱を押す → 選ぶ(下に道具が出る)。もう一度押す → 書き直す
- 道具: 右に足す・下に足す・AIで広げる・色・消す
- 指で長押しして引っぱる → 別の枝へ付け替える(マウスはそのまま引っぱる)
- 2本の指 → 拡大・縮小。⛶ → 全体を見る
- 右上の … → 並べ方(左右・右だけ)、共有、マップを削除
- 共有 → 「一緒に書く」をオンにして、書けるリンクを送る。開いた人は Google でログインすると同じマップを同時に書ける。いま開いている人の顔が右上に、その人が選んでいる箱に色の輪が出る。オフにすると、入った人は外れる
- 共有 → 「見るだけ」をオンにすると、ログインなしで見るだけのリンクになる
- 書けるリンクで入ったマップは、一覧に持ち主の顔が付く。… → 抜ける で一覧から外れる
- 右上の自分の顔 → 取り込む → ほかのアプリの書き出しファイルをまとめて選ぶ(1ファイル=1マップ)。MindMeister(.mind)・XMind(.xmind)・FreeMind(.mm)・OPML・Markdown・字下げの文に対応。zip のまま選んでもよい。文字とたたみ方を持ってくる(画像・メモ・リンクは持ってこない)
- パソコンのキーボード: Tab=右に足す、Enter=下に足す、矢印=移動、Delete=消す、⌘Z=元に戻す

## 使っている技術と、選んだ理由

| 場所 | 使った物 | 選んだ理由 |
| --- | --- | --- |
| サーバー | Cloudflare Workers + Hono | 世界中の近い場所で動き、使わない間は0円。Hono は Workers 向けの軽い道具で、API の書き方が短い |
| 画面の配信 | Workers Static Assets | 画面と API を同じ住所・1つの Worker で出せる。ログインのクッキーがそのまま効き、別のサーバーが要らない |
| データ | Cloudflare D1(SQLite) | マップは「人ごとの一覧」と「1枚の中身」を引くだけなので、表のデータベースで足りる。Workers から鍵なしで呼べる。中身は1枚=1行の JSON にして、部屋(下の Durable Objects)が書き換えのたびにすぐ写す |
| 同時に書く部屋 | Cloudflare Durable Objects(SQLite 型)+ WebSocket | マップ1枚に部屋を1つ置き、開いている人の通信をそこへ集める。部屋が届いた順に変更を当てて全員へ配るので、何人で書いても全員の画面が同じ形にそろう。人がいない間は眠る(Hibernation)ので費用がかからない。無料プランで使える |
| 同時に書く決まり | 箱ごと・項目ごとの小さな変更(自作 `src/shared/ops.ts`・`sync.ts`) | 1枚まるごとでなく「この箱の文字」「この箱の親と並び」だけを送る。違う箱・違う項目を同時に書いても両方残り、同じ所は後に届いた方になる。まだ届いていない自分の変更は、届いた他の人の変更の上に重ね直すので、手元の書きかけが消えない。切れてもつなぎ直して送り直し、部屋は同じ変更を2回当てない。「元に戻す」は自分の変更だけを戻す |
| 書ける人 | 書けるリンク(推測できない長い文字列)+ D1 の参加者の表 | Google ドキュメントのリンク共有と同じ形で、相手のメールアドレスを聞かずに送れる。開いた人は Google でログインしてから入るので、だれが書いたかが分かる。オフにすると、入った人を部屋から外し、表からも消す |
| AI | Workers AI(`@cf/meta/llama-4-scout-17b-16e-instruct`) | Cloudflare の中で動くので、外の AI の鍵を置かなくてよい。日本語が読め、返す形(JSON の型)を指定できるので、箱にそのまま並べられる。1人1日200回までに絞り、費用が膨らまないようにした |
| ログイン | Google ログインのみ(OpenID Connect・ID トークンだけを受け取る形) | Google の合言葉(クライアントシークレット)を使わないので、サーバーに置く秘密が無い。Google から戻った証明(ID トークン)は Google の公開鍵で確かめる(`jose`)。行き来の印(state・nonce)は短い命のクッキーに入れ、なりすましと使い回しを防ぐ。同じ画面で Google へ行って戻る形なので、iPhone のホーム画面アプリでも止まらない |
| ログインの保ち方 | HttpOnly クッキー + D1 のセッション表 | 画面の JavaScript から読めない所に置き、盗まれにくくする。書き込みは画面からの合図(`X-MM` の印)がある時だけ通す(別のサイトからの書き込みを断る) |
| 画面 | React 19 + Vite | 一覧・地図・共有の画面を部品に分けて作りやすい。Vite は手元の起動が速く、Cloudflare の公式の Vite 部品で、画面と Worker を1つの手元サーバーで同時に動かせる |
| 地図の部品 | 自作(`src/client/engine/`) | 前に作ったロジックツリーの仕組みを移した。箱は HTML なので日本語の変換と文字がくっきりし、枝は SVG で太さが根元から先へ細くなる。箱ごとにばねで動き、出る・消える・並び替えが滑らかに続く。既製の道具(React Flow・markmap・jsMind)は、汎用の図向きで重い・見るだけ・見た目を変えにくい、のどれかで合わなかった |
| 動き | Motion(旧 Framer Motion) | 画面の出入り・ボタンの押し心地・知らせを、ばねで同じ手ざわりにそろえる。端末の「視差効果を減らす」設定にも合わせる |
| 見た目 | 手書きの CSS(リキッドグラス) | すりガラス(`backdrop-filter`)・光の縁・ゆっくり動く背景の色を重ねて、白いガラスを作る。Chrome 系では SVG の歪みで縁の光の屈折も足す。部品の道具を足さないので軽い |
| アイコン | lucide-react | 線の太さがそろった細いアイコンで、文字を出さなくても意味が伝わる。使う分だけ読み込まれる |
| 取り込み | 自作(`src/client/importer.ts`) | 書き出しファイルを画面の中(ブラウザ)で読んでマップに直すので、サーバーにファイルを送らない。zip はブラウザに元からある展開の仕組み(DecompressionStream)で開くので、道具を足さない。形の分からない JSON も「文字の欄と子の欄」を探して広く読む |
| 試し | Playwright | 本物のブラウザで、Android(Chrome)・iPhone(Safari の WebKit)・パソコンの3つを通しで操作して確かめる |

## 手元で動かす

```bash
npm install
npm run db:local          # 手元のデータベースを作る
npm run dev               # http://localhost:5190(Cloudflare にログインしていれば AI も動く)
MM_LOCAL_ONLY=1 npm run dev   # Cloudflare につながずに動かす(AI は使えない)
```

`.dev.vars` に `DEV_LOGIN=1` と書くと、手元(localhost)だけで Google を通さない試し用ログインが開く。本番では開かない。

## 試す

```bash
npx playwright install chromium webkit
npm test                  # Android・iPhone・パソコンの3つで全部(AI は決まった答えで試す)
MM_REAL_AI=1 npm test     # 本物の Workers AI につないで試す
```

## 公開する

```bash
npx wrangler d1 create mindmap     # 出た database_id を wrangler.jsonc に書く
npm run db:remote
npm run deploy
```

Google Cloud で「ウェブ アプリケーション」の OAuth クライアントを作り、次を登録して、クライアント ID を `wrangler.jsonc` の `GOOGLE_CLIENT_ID` に書く(公開してよい値。シークレットは使わない)。

- 承認済みの JavaScript 生成元: `https://<あなたの住所>`
- 承認済みのリダイレクト URI: `https://<あなたの住所>/api/auth/callback`

入れる人を絞りたい時は、`ALLOWED_EMAILS` にメールアドレスをカンマ区切りで入れる(空なら、Google アカウントを持つ人なら誰でも)。

```bash
npx wrangler secret put ALLOWED_EMAILS
```

## 別の Cloudflare アカウント(会社など)にも置く

いつもの Cloudflare のログインと混ぜずに、同じアプリをもう1つ置ける(ログインの置き場を `~/.mindmap-company` に分ける)。

```bash
node scripts/company.mjs login                          # その Cloudflare にログイン(ブラウザが開く)
node scripts/company.mjs setup <Google のクライアント ID>  # データベースと表を作り、wrangler.company.jsonc を書く
node scripts/company.mjs deploy                         # 公開する
```

Google の OAuth クライアントには、新しい住所の「承認済みの JavaScript 生成元」と「…/api/auth/callback」を足しておく。`wrangler.company.jsonc` は公開リポジトリに入れない。

## 費用の目安

Cloudflare の無料の枠で動く大きさにしている。

- Workers: 1日10万回まで無料
- D1: 5GB まで無料
- Durable Objects: 無料プランで使える。人がいない間は眠るので、開いている間の分だけ
- Workers AI: 1日1万ニューロンまで無料(超えた分は従量。1人1日200回で止める)

## プライバシー

[/privacy](https://mindmap.jikanwari.workers.dev/privacy) に、受け取る情報と使い方を書いている。
