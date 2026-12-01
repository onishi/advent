# onishi advent calendar

毎年12月1日〜25日に書いたブログ記事を、アドベントカレンダー形式で公開する個人用 Web サービス。

- 記事は管理画面から **年・日付・URL を手動登録** する（自動収集はしない）
- 日ごとにネタと下書きURLを記事登録前から保存できる。両項目は管理画面専用。公開設定を非公開にすると、記事は公開ページ・アーカイブ・ランキングから除外される
- 登録 URL のタイトル・概要・OGP 画像を補完（失敗しても登録は成功する）
- はてなブックマーク数を初回・定期（Cron）・手動で取得し、観測履歴を D1 に保存する

構成: Cloudflare Workers + Hono (JSX) + D1 + Cron Triggers + Cloudflare Access

## 画面

| URL | 内容 |
| --- | --- |
| `/` | 今年のカレンダー（1〜11月で今年の記事がなければ直近の公開年。12月は当年を空でも表示） |
| `/:year` | 指定年のカレンダー |
| `/:year/:day` | 記事詳細・ブックマーク数とスター数の推移・昨年同日の記事 |
| `/archive` | 過去のカレンダー一覧 |
| `/ranking` | 歴代ランキングと年別集計（合計・平均・中央値） |
| `/admin` | 管理画面（Cloudflare Access で保護） |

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

スキーマ: `calendars`（年）、`articles`（記事。`(calendar_year, calendar_day)` と `(calendar_year, url)` が一意）、`article_metrics`（観測履歴。`(article_id, metric_type, collection_slot)` が一意、記事削除で連動削除）。日時はすべて UTC の ISO 文字列で保存し、表示と日付判定は JST。

## 反響の計測

- Cron は毎時17分に起動（`wrangler.jsonc` の `triggers.crons`）
- 公開から24時間未満は毎時、24〜72時間未満は3時間ごと、72〜168時間未満は6時間ごと、以降は JST の1日1回。公開日時が不明な記事は登録日時が基準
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

登録済みの日付・URL は上書きせずスキップし、スキップした行は再入力用に残る。新規分のブックマーク数はまとめて 1 リクエストで取得する。当時のブックマーク推移は推測せず、登録以降の観測値だけを記録する。架空の記事や数値は投入しない。

## 管理画面のその他の機能

- **ブックマーク数の一括取得**: 年ごとの「全記事のブックマーク数を一括取得」。50 URL ごとに 1 リクエスト。取得できなかった記事は既存値を維持する
- **エクスポート**: `/admin/export.csv?year=YYYY`（Excel 向け BOM 付き、数式インジェクション対策済み）、`/admin/export.json?year=YYYY`（観測履歴を含む）、`/admin/export.json`（全年）
- **まとめ Markdown**: `/admin/markdown?year=YYYY`（`&counts=1` でブックマーク数付き）

## 次段階（未実装）

- **経過時間をそろえた前年比較**: 2025 年分の観測履歴が貯まってから
- 文字数の自動計測、PV 等の追加指標
