# onishi advent calendar

毎年12月1日〜25日に書いたブログ記事を、アドベントカレンダー形式で公開する個人用 Web サービス。

- 記事は管理画面から **年・日付・URL を手動登録** する（自動収集はしない）
- ネタ・下書きURL（編集画面）・プレビューURL・記事URLを1つの項目に保存する。日付を決める前はネタ帳で管理でき、下書きURLやプレビューURLだけでも登録できる
- 日付一覧では1日につき1項目を管理する。空いている日への割り当てや日付変更、隣の非公開日との入れ替えでは、反響履歴を含めて項目全体が移動する
- 非公開の項目は「ネタに戻す」で日付を外し、ネタ帳の先頭に戻せる。公開中の場合は先に「非公開に戻す」を押す。公開には日付と記事URLが必要で、ネタ、下書きURL、プレビューURLは管理画面だけに表示する
- 非公開の日付一覧からの削除は項目ごと削除する。記事編集画面からの削除は記事情報と反響履歴を消し、ネタ、下書きURL、プレビューURLを残す
- 登録 URL のタイトル・概要・OGP 画像を補完（失敗しても登録は成功する）
- はてなブックマーク数を初回・定期（Cron）・手動で取得し、観測履歴を D1 に保存する

構成: Cloudflare Workers + Hono (JSX) + D1 + Cron Triggers + Cloudflare Access

## 画面

| URL | 内容 |
| --- | --- |
| `/` | 今年のカレンダー（1〜11月で今年の記事がなければ直近の公開年。12月は当年を空でも表示） |
| `/:year` | 指定年のカレンダー |
| `/:year/:day` | 記事詳細・ブックマーク数とスター数の推移（公開から30日まで）・昨年同日の記事 |
| `/archive` | 過去のカレンダー一覧 |
| `/ranking` | 歴代ランキングと年別集計（合計・平均・中央値） |
| `/admin` | 管理画面（Cloudflare Access で保護）。年を指定しないときは、始めた年のうちいちばん新しい年 |
| `/admin/chart` | 日付ごとの文字数・ブックマーク数・スター数から2つを選ぶグラフ |

## ディレクトリ

```
src/
  index.tsx     公開ルートと scheduled ハンドラ
  admin.tsx     管理画面（認可・CSRF・登録/編集/削除/再取得）
  auth.ts       Cloudflare Access JWT の検証
  db.ts         D1 クエリ
  metrics.ts    公開からの経過時間に応じた計測スケジュール
  hatena.ts     はてなブックマーク件数 API
  metadata.ts   OGP 等の抽出
  fetcher.ts    SSRF 対策付き fetch（リダイレクト検証・タイムアウト・サイズ上限）
  url.ts        URL 検証
  time.ts       JST の日付判定
  views/        JSX ビュー
migrations/     D1 マイグレーション
test/           Vitest（Workers ランタイム + ローカル D1 上で実行）
```

## ローカル開発

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

```bash
npm run db:migrate:local
```

```bash
npm run dev
```

http://localhost:8787/ が公開画面、http://localhost:8787/admin が管理画面。
`.dev.vars` の `DEV_AUTH_BYPASS=true` は **ホスト名が localhost / 127.0.0.1 のときだけ** 認証を省略する（本番ドメインでは無効）。本番に `DEV_AUTH_BYPASS` を設定しないこと。

Cron の動作確認:

```bash
npx wrangler dev --test-scheduled
```

```bash
curl "http://localhost:8787/__scheduled?cron=17+*+*+*+*"
```

> npm 10 系でピア依存の解決エラー（`Cannot read properties of null (reading 'edgesOut')`）が出るため、`.npmrc` で `legacy-peer-deps=true` を指定している。

## テスト・型チェック・ビルド

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run build
```

テストは外部通信をすべてモックしている。はてなブックマーク API・実ブログへの実通信は自動テストでは検証していない。

## 環境変数

`wrangler.jsonc` の `vars`（または `wrangler secret put`）で設定する。

| 名前 | 必須 | 内容 |
| --- | --- | --- |
| `SITE_URL` | 推奨 | canonical / og:url に使う公開 URL（例 `https://advent.wagaya.org`） |
| `ACCESS_TEAM_DOMAIN` | 必須 | `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | 必須 | Access アプリケーションの Application Audience (AUD) タグ |
| `ADMIN_EMAILS` | 必須 | 管理を許可するメールアドレス（カンマ区切り） |
| `METADATA_ALLOWED_HOSTS` | 推奨 | メタデータ取得を許可するホスト（カンマ区切り、サブドメイン含む）。空なら公開ホスト全般 |
| `DEV_AUTH_BYPASS` | ローカルのみ | `.dev.vars` で `true`。本番では設定しない |

`ACCESS_*` / `ADMIN_EMAILS` のいずれかが空だと管理画面は常に 403 になる（fail closed）。

## 認証（Cloudflare Access）

1. Cloudflare Zero Trust → Access → Applications で Self-hosted アプリを作成
   - ドメイン: `advent.wagaya.org`、パス: `admin`（`/admin` 以下すべてが対象になる）
   - ポリシー: Allow、Include → Emails → 本人のメールアドレス
   - ログイン方法: Google 等
2. アプリの **AUD タグ** を `ACCESS_AUD` に、チームドメインを `ACCESS_TEAM_DOMAIN` に設定
3. `ADMIN_EMAILS` に同じメールアドレスを設定

Worker 側でも `Cf-Access-Jwt-Assertion`（または `CF_Authorization` Cookie）の署名・`aud`・`iss`・有効期限・メールアドレスを検証するので、Access 側の設定漏れがあっても管理画面は開かない。管理画面の POST は Origin / Sec-Fetch-Site を検査して CSRF を防ぐ。`noindex` は付けているが、認証の代わりではない。

## D1

```bash
npx wrangler d1 create advent
```

出力された `database_id` を `wrangler.jsonc` に設定してから:

```bash
npm run db:migrate:remote
```

- `calendars` は年とカレンダーのタイトルを保持する。
- `started_years` は管理画面で始めた年を保持する。`/admin` 以下で年を指定しないと、このうちいちばん新しい年を使う。暦が変わっても自動では切り替わらず、管理画面の「○年を始める」で次の年に進める。公開ページの年の決め方には影響しない。
- `articles` は項目のネタ、下書きURL、プレビューURL、記事情報、日付、公開状態、ネタ帳の並び順を保持する。ネタ帳の項目の年と日は両方 `NULL` になる。日付のある項目は同じ年・日や同じ年・記事URLで重複できない。
- `article_metrics` は記事と同じIDで観測履歴を参照する。`(article_id, metric_type, collection_slot)` は一意で、項目を削除すると履歴も削除される。
- `0005` は既存の記事IDと履歴を引き継ぎ、旧 `day_settings` と `ideas` の内容を項目へ移す。旧テーブルは保存される。
- `0006` はパスが `/draft/` で始まる既存の下書きURLをプレビューURL欄に移す。以後は管理画面で両方の URL を別々に登録する。

日時は UTC の ISO 文字列で保存し、表示と日付判定は JST。

## 反響の計測

- Cron は毎時17分に起動（`wrangler.jsonc` の `triggers.crons`）
- 公開から24時間未満は毎時、24〜72時間未満は3時間ごと、72〜168時間未満は6時間ごと、以降は JST の1日1回。公開日時が不明な記事は登録日時が基準
- 取得するのは公開から30日（720時間）未満の記事だけ。過ぎた記事は、定期・手動・一括・登録直後のどれでも取得しない。公開日時が不明な記事は、登録日時とカレンダーの日付の遅いほうから数える
- 推移のグラフに出すのも公開から30日までの記録だけ。その期間の記録が1件もなければ、グラフの代わりに、いちばん古い記録の数と取得日を出す。それより後の記録は消さずに残し、JSON エクスポートには含める。一覧やランキングの数は、最後に取得した値を使う
- 同じ時間枠・同じ日の再実行では重複保存しない（`collection_slot` = `h:YYYY-MM-DDTHH` / `d:YYYY-MM-DD`）
- 1リクエスト最大50 URL、クエリ長でも分割して `https://bookmark.hatenaapis.com/count/entries` を呼ぶ
- 失敗・タイムアウト・429・レスポンス欠測は **0 として保存しない**。既存の値を残し、エラーと試行時刻を記録して次の Cron で再試行する
- 件数が減っても実測値として保存する
- はてなスターは黄色とカラースターの合計を同じ周期で計測し、カレンダーと記事詳細に表示する
- 公開ページは D1 の保存値だけを使う（閲覧ごとに外部 API を呼ばない）
- 定期処理は登録済み記事の計測だけを行い、記事を探したり登録したりはしない

## デプロイ

```bash
npx wrangler login
```

```bash
npm run deploy
```

### GitHub Actions から反映する

Mac がなくても、GitHub の Actions の「本番に反映（手動）」から `main` を反映できる。「本番に反映する」を外したまま実行すると、本番を変えずに状態だけを確かめる。

反映は `scripts/deploy-production.mjs` が、新しい版のアップロードと設定の確認、D1 の bookmark の記録、マイグレーション、公開、件数と公開ページの確認の順に行う。途中で失敗したら止まり、自動では戻さない。公開だけに失敗したときは、もう一度実行すれば続けられる。リポジトリが公開なので、バックアップのファイルは作らず、bookmark を使って D1 の Time Travel で戻す。

準備は、リポジトリの Settings → Environments に `production` を作り、`main` だけを許可して、次の Environment secrets を登録する。

| 名前 | 内容 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID |
| `CLOUDFLARE_API_TOKEN` | 対象のアカウントだけに絞った API トークン。権限は Workers Scripts の編集、D1 の編集、Account Settings の読み取り |

この方法では、`wrangler.jsonc` の `routes` と `triggers` の変更は反映されない。変えたときは手元で `npm run deploy` を実行する。

カスタムドメインは Cloudflare ダッシュボードの Workers → Settings → Domains & Routes で `advent.wagaya.org` を追加する（DNS 変更を伴う）。

## バックアップ

```bash
npx wrangler d1 export advent --remote --output backup-$(date +%Y%m%d).sql
```

D1 の Time Travel で過去30日以内の任意時点に戻すこともできる:

```bash
npx wrangler d1 time-travel info advent
```

## 2025年分の登録（一括登録）

管理画面の「一括登録」（`/admin/bulk`）で、1 行に「日 URL」を最大 25 行貼り付けて登録できる。

```
1 https://example.hatenablog.com/entry/2025/12/01/000000
12/2 https://example.hatenablog.com/entry/2025/12/02/000000
2025-12-03,https://example.hatenablog.com/entry/2025/12/03/000000
```

登録済みの日付・URL は上書きせずスキップし、スキップした行は再入力用に残る。新規分のうち公開から30日までの記事のブックマーク数は、まとめて 1 リクエストで取得する。30日を過ぎた記事は取得しないので「未取得」になる。当時のブックマーク推移は推測せず、登録以降の観測値だけを記録する。架空の記事や数値は投入しない。

## 管理画面のその他の機能

- **ブックマーク数の一括取得**: 年ごとの「ブックマーク数を一括取得（30日以内）」。公開から30日までの記事が対象。50 URL ごとに 1 リクエスト。取得できなかった記事は既存値を維持する
- **エクスポート**: `/admin/export.csv?year=YYYY`（Excel 向け BOM 付き、数式インジェクション対策済み）、`/admin/export.json?year=YYYY`（観測履歴を含む）、`/admin/export.csv` と `/admin/export.json`（全年）。日付のない記事は全年の CSV・JSON に年と日を空欄または `null` として含める
- **まとめ Markdown**: `/admin/markdown?year=YYYY`（`&counts=1` でブックマーク数付き）。年別 CSV・JSON と同じく、指定年の日付がある記事を対象とする
- **まとめ はてな記法**: `/admin/markdown?year=YYYY&format=hatena`。同じ記事を `+ [URL:title=題:bookmark:star]` の形で1行ずつ並べる。記事がない日は行を作らない。題の `[` `]` `<` `>` は記法が壊れないように全角へ替える

- **日付ごとのグラフ**: `/admin/chart?year=YYYY`。文字数・ブックマーク数・スター数から2つを選び、折れ線（左軸）と棒（右軸）で比べる。`line` と `bar` に `characters`・`bookmark`・`star` を指定する。平均の線は折れ線の数の平均。値は一覧と同じ保存済みのもので、記事のない日と未取得の日は 0 とせずに空ける

## 次段階（未実装）

- **経過時間をそろえた前年比較**: 2025 年分の観測履歴が貯まってから
- 文字数の自動計測、PV 等の追加指標
