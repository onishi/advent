import type { ArticleWithCount, DaySettings, Idea } from "../db";
import { METRIC_DAYS } from "../metrics";
import { formatJst } from "../time";
import { DayChart, type DayChartAxes } from "./day-chart";
import { DAYS, displayTitle } from "./public";

function decemberDay(year: number, day: number): string {
  const weekday = "日月火水木金土"[new Date(Date.UTC(year, 11, day)).getUTCDay()];
  return `${day}(${weekday})`;
}

export interface Flash {
  kind: "info" | "error";
  message: string;
}

export function FlashBox({ flash }: { flash?: Flash | null }) {
  if (!flash) return null;
  return (
    <div class={`flash ${flash.kind === "error" ? "error" : ""}`} role={flash.kind === "error" ? "alert" : "status"}>
      {flash.message}
    </div>
  );
}

function MetricsStatus({ a, compact }: { a: ArticleWithCount; compact?: boolean }) {
  return (
    <>
      {a.bookmark_count === null ? <span class="muted">未取得</span> : <b>{a.bookmark_count}</b>}
      {!compact && <div class="small muted">最終成功 {formatJst(a.bookmark_observed_at)}</div>}
      {a.metrics_error &&
        (compact ? (
          <div class="small err" title={a.metrics_error}>
            取得失敗 {formatJst(a.metrics_attempted_at)}
          </div>
        ) : (
          <div class="small err">
            失敗: {a.metrics_error}（{formatJst(a.metrics_attempted_at)}）
          </div>
        ))}
    </>
  );
}

export function AdminYearPage(props: {
  year: number;
  years: number[];
  startableYear: number | null;
  articles: ArticleWithCount[];
  settings: DaySettings[];
  ideas: Idea[];
  calendarTitle: string | null;
  defaultDay: number;
  flash?: Flash | null;
}) {
  const byDay = new Map(props.articles.map((a) => [a.calendar_day, a]));
  const { year, defaultDay } = props;
  const settingsByDay = new Map(props.settings.map((settings) => [settings.day, settings]));
  return (
    <>
      <FlashBox flash={props.flash} />
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined&icon_names=refresh&display=block" />
      <script type="module" src="/assets/admin-move.js"></script>
      <div id="move-status" class="sr" role="status"></div>
      <div class="row items-center mb-12">
        <h2 class="m-0">{props.year} 年</h2>
        <form method="get" action="/admin" class="row shrink">
          <label class="shrink">
            <span class="sr">年を選ぶ</span>
            <select name="year">
              {props.years.map((y) => (
                <option value={String(y)} selected={y === props.year}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <button class="btn shrink" type="submit">
            切替
          </button>
        </form>
        <a class="shrink small" href={`/${props.year}`}>
          公開ページ
        </a>
      </div>

      {props.startableYear !== null && (
        <details class="mb-16">
          <summary>{props.startableYear} 年を始める</summary>
          <form method="post" action={`/admin/calendars/${props.startableYear}/start`}>
            <p class="small">管理画面で最初に表示する年を {props.startableYear} 年に替えます。これまでの年は、年の切替で開けます。</p>
            <button class="btn" type="submit">始める</button>
          </form>
        </details>
      )}

      <div class="row justify-start mb-16 items-center">
        <form method="post" action={`/admin/calendars/${props.year}/refresh-metrics`} class="shrink">
          <button class="btn" type="submit">
            ブックマーク数を一括取得（{METRIC_DAYS}日以内）
          </button>
        </form>
        <a class="btn shrink" href={`/admin/bulk?year=${props.year}`}>
          一括登録
        </a>
        <a class="btn shrink" href={`/admin/markdown?year=${props.year}`}>
          まとめ Markdown
        </a>
        <a class="btn shrink" href={`/admin/markdown?year=${props.year}&format=hatena`}>
          まとめ はてな記法
        </a>
        <a class="btn shrink" href={`/admin/chart?year=${props.year}`}>
          グラフ
        </a>
        <span class="shrink small">
          エクスポート: <a href={`/admin/export.csv?year=${props.year}`}>CSV</a> /{" "}
          <a href={`/admin/export.json?year=${props.year}`}>JSON</a> /{" "}
          <a href="/admin/export.csv">全年 CSV</a> / <a href="/admin/export.json">全年 JSON</a>
        </span>
      </div>

      <form method="post" action={`/admin/calendars/${props.year}`} class="row mb-16">
        <label>
          カレンダーのタイトル（任意）
          <input type="text" name="title" value={props.calendarTitle ?? ""} maxlength={100} />
        </label>
        <button class="btn shrink" type="submit">
          更新
        </button>
      </form>

      <div class="table-scroll" id="day-list">
        <table class="admin-day-table">
          <thead>
            <tr>
              <th>日</th>
              <th>ネタ</th>
              <th>記事</th>
              <th>状態</th>
              <th class="num">B!</th>
              <th class="num">★</th>
              <th class="num">文字数</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {DAYS.map((d) => {
              const a = byDay.get(d);
              const articleTitle = a?.title?.trim() || "タイトル未取得";
              const settings = settingsByDay.get(d);
              const editUrl = a ? `/admin/articles/${a.id}` : `/admin/days/${year}/${d}`;
              const deleteUrl = a?.is_public === 1
                ? `/admin/articles/${a.id}#delete-article`
                : settings ? `/admin/days/${year}/${d}/delete` : null;
              const canMove = a?.is_public !== 1 && Boolean(settings);
              const canMoveUp = d > 1 && byDay.get(d - 1)?.is_public !== 1;
              const canMoveDown = d < 25 && byDay.get(d + 1)?.is_public !== 1;
              return (
                <tr id={`admin-day-${d}`}>
                  <td>
                    <a class="day-state" href={editUrl}><b>{decemberDay(year, d)}</b></a>
                  </td>
                  <td class="wrap-anywhere">{settings?.idea || "—"}</td>
                  {a ? (
                    <>
                      <td class="wrap-anywhere">
                        {a.is_public === 1 ? <a href={`/${a.calendar_year}/${d}`}>{articleTitle}</a> : articleTitle}
                        {a.is_public === 0 && <DraftLinks item={settings} />}
                        {a.metadata_error && (
                          <div class="small err" title={a.metadata_error}>
                            メタデータ取得失敗
                          </div>
                        )}
                      </td>
                      <td class="day-state">{a.is_public === 1 ? <strong>公開</strong> : <span class="muted">非公開</span>}</td>
                      <td class="num">
                        <MetricsStatus a={a} compact />
                      </td>
                      <td class="num">{a.star_count ?? "未取得"}</td>
                      <td class="num">
                        {a.character_count === null ? (a.is_public === 0 && settings?.preview_url ? null : "未取得") : a.character_count.toLocaleString("ja-JP")}
                        {a.is_public === 0 && <PreviewCount item={settings} year={year} />}
                      </td>
                    </>
                  ) : (
                    <>
                      <td>
                        {settings?.draft_url || settings?.preview_url
                          ? <DraftLinks item={settings} />
                          : <span class="muted">未登録</span>}
                      </td>
                      <td class="day-state muted">{settings?.is_public === 0 ? "非公開" : "—"}</td>
                      <td />
                      <td />
                      <td class="num"><PreviewCount item={settings} year={year} /></td>
                    </>
                  )}
                  <td>
                    <div class={deleteUrl ? "day-actions" : "day-actions no-day-delete"}>
                      {canMove && (canMoveUp || canMoveDown) && (
                        <form method="post" action={`/admin/days/${year}/${d}/move`} class="day-move" data-admin-move="day">
                          <button class="btn" name="direction" value="up" disabled={!canMoveUp} aria-label={`12月${d}日の項目を前の日へ`}>↑</button>
                          <button class="btn" name="direction" value="down" disabled={!canMoveDown} aria-label={`12月${d}日の項目を次の日へ`}>↓</button>
                        </form>
                      )}
                      {canMove && <ReturnToIdeas year={year} day={d} compact />}
                      <a class="btn day-action" href={editUrl}>
                        編集
                      </a>
                      {deleteUrl && (
                        <a class="btn day-action" href={deleteUrl} aria-label={`12月${d}日の${a?.is_public === 1 ? "記事" : "登録内容"}を削除`}>
                          削除
                        </a>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <IdeaBook ideas={props.ideas} year={year} defaultDay={defaultDay} settingsByDay={settingsByDay} />
    </>
  );
}

/** 日付を決めていないネタ。年をまたいで共通で、割り当てるとネタ帳から消える */
function IdeaBook(props: { ideas: Idea[]; year: number; defaultDay: number; settingsByDay: Map<number, DaySettings> }) {
  const { year } = props;
  const availableDays = DAYS.filter((day) => !props.settingsByDay.has(day));
  return (
    <section class="panel mt-24" id="ideas" aria-labelledby="ideas-h">
      <h2 id="ideas-h" class="mt-0">ネタ帳</h2>
      <form method="post" action="/admin/ideas" class="idea-fields idea-add">
        <input type="hidden" name="year" value={String(year)} />
        <label>
          <span class="sr">新しいネタ</span>
          <input type="text" name="body" maxlength={2000} placeholder="新しいネタ" />
        </label>
        <DraftInputs compact />
        <button class="btn primary" type="submit">追加</button>
      </form>
      {props.ideas.length > 0 && availableDays.length === 0 && <p class="small muted">割り当てられる日がありません。</p>}
      {props.ideas.length === 0 ? (
        <p class="small muted">ネタはまだありません。</p>
      ) : (
        <div class="table-scroll mt-12">
          <table class="admin-day-table admin-idea-table">
            <thead>
              <tr>
                <th scope="col">ネタ</th>
                <th scope="col">記事</th>
                <th scope="col" class="num">文字数</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {props.ideas.map((idea, index) => (
                <tr id={`idea-${idea.id}`}>
                  <td class="wrap-anywhere">{idea.body || "—"}</td>
                  <td>
                    {idea.url && <a href={idea.url} rel="noreferrer">記事</a>}
                    <DraftLinks item={idea} />
                    {!idea.url && !idea.draft_url && !idea.preview_url && <span class="muted">未登録</span>}
                  </td>
                  <td class="num"><PreviewCount item={idea} year={year} /></td>
                  <td>
                    <div class="day-actions">
                      {props.ideas.length > 1 && (
                        <form method="post" action={`/admin/ideas/${idea.id}/move`} class="day-move" data-admin-move="idea">
                          <input type="hidden" name="year" value={String(year)} />
                          <button class="btn" name="direction" value="up" disabled={index === 0} aria-label="上へ移動">↑</button>
                          <button class="btn" name="direction" value="down" disabled={index === props.ideas.length - 1} aria-label="下へ移動">↓</button>
                        </form>
                      )}
                      {availableDays.length > 0 && <form method="post" action={`/admin/ideas/${idea.id}/assign`} class="day-move">
                        <input type="hidden" name="year" value={String(year)} />
                        <label>
                          <span class="sr">割り当てる日付</span>
                          <select name="day">
                            {availableDays.map((day) => (
                              <option value={String(day)} selected={day === props.defaultDay}>
                                {year}/12/{decemberDay(year, day)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button class="btn day-action" type="submit">割り当て</button>
                      </form>}
                        <a class="btn day-action" href={`/admin/ideas/${idea.id}/edit?year=${year}`}>編集</a>
                        {idea.url ? (
                        <a class="btn day-action" href={`/admin/ideas/${idea.id}/delete?year=${year}`}>削除</a>
                      ) : (
                        <form method="post" action={`/admin/ideas/${idea.id}/delete`}>
                          <input type="hidden" name="year" value={String(year)} />
                          <button class="btn day-action" type="submit">削除</button>
                        </form>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function AdminIdeaEditPage({ idea, year }: { idea: Idea & { memo: string }; year: number | null }) {
  const back = `/admin${year === null ? "" : `?year=${year}`}#idea-${idea.id}`;
  return (
    <section class="panel">
      <h1 class="admin-heading">ネタを編集</h1>
      <form method="post" action={`/admin/ideas/${idea.id}/edit`} class="stack">
        <input type="hidden" name="year" value={year === null ? "" : String(year)} />
        <label>
          ネタ
          <input type="text" name="body" maxlength={2000} value={idea.body} />
        </label>
        <MemoInput memo={idea.memo} />
        <DraftInputs item={idea} />
        <DraftLinks item={idea} />
        <div class="row justify-start">
          <button class="btn primary shrink" type="submit">保存</button>
          <a class="shrink" href={back}>キャンセル</a>
        </div>
      </form>
    </section>
  );
}

export interface EditValues {
  year: string;
  day: string;
  url: string;
  title: string;
  description: string;
  image_url: string;
  metrics_url: string;
  character_count: string;
}

export function valuesFromArticle(a: ArticleWithCount): EditValues {
  return {
    year: String(a.calendar_year),
    day: String(a.calendar_day),
    url: a.url,
    title: a.title ?? "",
    description: a.description ?? "",
    image_url: a.image_url ?? "",
    metrics_url: a.metrics_url,
    character_count: a.character_count === null ? "" : String(a.character_count),
  };
}

function DayNavigation({ year, day }: { year: number; day: number }) {
  return (
    <nav class="day-picker-nav small mb-12" aria-label="日付の移動">
      <a href={`/admin?year=${year}#day-list`}>← {year} 年の一覧</a>
      {day > 1 && <a href={`/admin/days/${year}/${day - 1}`}>← 前の日（12/{decemberDay(year, day - 1)}）</a>}
      {day < 25 && <a href={`/admin/days/${year}/${day + 1}`}>次の日（12/{decemberDay(year, day + 1)}） →</a>}
    </nav>
  );
}

function ReturnToIdeas({ year, day, compact = false }: { year: number; day: number; compact?: boolean }) {
  return (
    <form method="post" action={`/admin/days/${year}/${day}/return`}>
      <button class={compact ? "btn day-action" : "btn return-to-ideas"} type="submit">ネタに戻す</button>
    </form>
  );
}

type DraftUrls = Pick<DaySettings, "draft_url" | "preview_url">;

function DraftInputs({ item, compact = false }: { item?: DraftUrls | null; compact?: boolean }) {
  return (
    <>
      <label>
        <span class={compact ? "sr" : undefined}>下書きURL</span>
        <input type="url" name="draft_url" value={item?.draft_url ?? ""} placeholder={compact ? "下書きURL" : undefined} />
      </label>
      <label>
        <span class={compact ? "sr" : undefined}>プレビューURL</span>
        <input type="url" name="preview_url" value={item?.preview_url ?? ""} placeholder={compact ? "プレビューURL" : undefined} />
      </label>
    </>
  );
}

function DraftLinks({ item }: { item?: DraftUrls | null }) {
  if (!item?.draft_url && !item?.preview_url) return null;
  return (
    <div class="draft-links">
      {item.draft_url && <a href={item.draft_url} rel="noreferrer">下書き</a>}
      {item.preview_url && <a href={item.preview_url} rel="noreferrer">プレビュー</a>}
    </div>
  );
}

function PreviewCount({ item, year }: {
  item?: Pick<Idea, "id" | "preview_url" | "preview_character_count"> | null;
  year: number;
}) {
  if (!item?.preview_url) return null;
  const count = item.preview_character_count;
  return (
    <form method="post" action={`/admin/items/${item.id}/preview-count`} class={count === null ? undefined : "preview-count"}>
      <input type="hidden" name="year" value={String(year)} />
      <button class="btn day-action" type="submit"
        title={count === null ? undefined : "プレビューの文字数を再取得"}
        aria-label={count === null ? "プレビューから文字数を取得" : "プレビューの文字数を再取得"}>
        {count === null ? "仮文字数を取得" : <span class="preview-refresh-icon" aria-hidden="true">refresh</span>}
      </button>
      {count !== null && <span class="small muted" title="プレビューの文字数">{count.toLocaleString("ja-JP")}</span>}
    </form>
  );
}

function DaySettingsForm({ year, day, settings, articleId }: {
  year: number;
  day: number;
  settings: DaySettings | null;
  articleId?: number;
}) {
  return (
    <form method="post" action={`/admin/days/${year}/${day}`} class="stack">
      {articleId === undefined ? (
        <label>
          記事URL
          <input type="url" name="url" placeholder="https://..." />
        </label>
      ) : <input type="hidden" name="article_id" value={String(articleId)} />}
      <label>
        ネタ（管理用）
        <input type="text" name="idea" maxlength={2000} value={(settings?.idea ?? "").replace(/\s*[\r\n]+\s*/g, " ")} />
      </label>
      <DraftInputs item={settings} />
      <DraftLinks item={settings} />
      <div><button class="btn primary" type="submit">{articleId === undefined ? "保存" : "ネタ・下書きを保存"}</button></div>
    </form>
  );
}

function MemoInput({ memo }: { memo: string }) {
  return (
    <label>
      メモ（管理用）
      <textarea name="memo" rows={8} maxlength={10000} placeholder="記事の構成、参考URL、調べたいことなど">{"\n" + memo}</textarea>
      <span class="small muted">管理画面の個別編集だけに表示され、記事を公開しても公開されません。</span>
    </label>
  );
}

function AssignedMemoForm({ id, memo }: { id: number; memo: string }) {
  return (
    <section class="panel" id="item-memo">
      <form method="post" action={`/admin/items/${id}/memo`} class="stack">
        <MemoInput memo={memo} />
        <div><button class="btn primary" type="submit">メモを保存</button></div>
      </form>
    </section>
  );
}

export function AdminDayPage({ year, day, settings, memo, flash }: {
  year: number;
  day: number;
  settings: DaySettings | null;
  memo: string | null;
  flash: Flash | null;
}) {
  return (
    <>
      <DayNavigation year={year} day={day} />
      <FlashBox flash={flash} />
      <h1 class="admin-heading">{year}年12月{decemberDay(year, day)}の記事</h1>
      <section class="panel">
        <DaySettingsForm year={year} day={day} settings={settings} />
        {settings && <ReturnToIdeas year={year} day={day} />}
      </section>
      {settings && memo !== null && <AssignedMemoForm id={settings.id} memo={memo} />}
    </>
  );
}

export function AdminEditPage(props: {
  article: ArticleWithCount;
  values: EditValues;
  settings: DaySettings | null;
  memo: string | null;
  metricCount: number;
  metricsEnded: boolean;
  needsHistoryChoice?: boolean;
  flash?: Flash | null;
}) {
  const { article: a, values: v } = props;
  return (
    <>
      <DayNavigation year={a.calendar_year} day={a.calendar_day} />
      <FlashBox flash={props.flash} />
      <h1 class="admin-heading">
        {a.calendar_year}/12/{decemberDay(a.calendar_year, a.calendar_day)} — {displayTitle(a)}
      </h1>

      <form method="post" action={`/admin/articles/${a.id}/visibility`} class="row items-center mb-12">
        <span class="small shrink">{a.is_public ? "公開中" : "非公開"}</span>
        <button class={a.is_public ? "btn shrink" : "btn primary shrink"} type="submit" name="visibility" value={a.is_public ? "private" : "public"}>
          {a.is_public ? "非公開に戻す" : "公開する"}
        </button>
      </form>

      <section class="panel">
        <form id="refresh-metadata" method="post" action={`/admin/articles/${a.id}/refresh-metadata`} />
        <form method="post" action={`/admin/articles/${a.id}`} class="stack">
          <div class="row">
            <label class="shrink">
              年
              <input type="number" name="year" value={v.year} min="2000" max="2100" required class="year-input" />
            </label>
            <label class="shrink">
              日付
              <select name="day">
                {DAYS.map((d) => (
                  <option value={String(d)} selected={String(d) === v.day}>
                    12/{d}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div class="row">
            <label>
              URL
              <input type="url" name="url" value={v.url} required />
            </label>
            <button class="btn shrink" type="submit" form="refresh-metadata"
              title="登録済みのURLからタイトル・概要・OGP画像・文字数を再取得して上書き">
              URLから再取得（上書き）
            </button>
          </div>
          {props.needsHistoryChoice && (
            <fieldset class="flash error">
              <legend>URL が変わります。既存の反響履歴（{props.metricCount} 件）をどうしますか？</legend>
              <label class="option-label">
                <input type="radio" name="history" value="reset" required /> 別の記事なので履歴を削除して計測し直す（公開から{METRIC_DAYS}日まで）
              </label>
              <label class="option-label">
                <input type="radio" name="history" value="keep" /> 同じ記事の URL 修正なので履歴を残す
              </label>
            </fieldset>
          )}
          <label>
            タイトル（空なら URL を表示）
            <input type="text" name="title" value={v.title} maxlength={300} />
          </label>
          <label>
            概要
            <textarea name="description" rows={3} maxlength={500}>
              {v.description}
            </textarea>
          </label>
          <label>
            OGP 画像 URL
            <input type="url" name="image_url" value={v.image_url} />
          </label>
          <details>
            <summary>詳細</summary>
            <div class="stack mt-12">
              <label>
                反響取得用 URL（空なら URL と同じ）
                <input type="url" name="metrics_url" value={v.metrics_url} />
              </label>
              <label>
                文字数
                <input type="number" name="character_count" value={v.character_count} min="0" />
              </label>
            </div>
          </details>
          <div>
            <button class="btn primary" type="submit">
              保存
            </button>
          </div>
        </form>
      </section>

      <section class="panel" id="day-settings">
        <h2 class="mt-0">ネタ・下書き</h2>
        <DaySettingsForm year={a.calendar_year} day={a.calendar_day} settings={props.settings} articleId={a.id} />
        {a.is_public === 0 && <ReturnToIdeas year={a.calendar_year} day={a.calendar_day} />}
      </section>

      {props.memo !== null && <AssignedMemoForm id={a.id} memo={props.memo} />}

      <section class="panel">
        <h2 class="mt-0">反響・メタデータ</h2>
        <dl class="kv">
          <dt>ブックマーク数</dt>
          <dd>
            <MetricsStatus a={a} />
          </dd>
          <dt>スター数</dt>
          <dd>{a.star_count ?? "未取得"}</dd>
          <dt>履歴件数</dt>
          <dd>{props.metricCount}</dd>
          <dt>メタデータ取得</dt>
          <dd>
            {formatJst(a.metadata_fetched_at)}
            {a.metadata_error && <div class="small err">{a.metadata_error}</div>}
          </dd>
          <dt>ブログ公開日時</dt>
          <dd>{formatJst(a.published_at)}</dd>
        </dl>
        {props.metricsEnded ? (
          <p class="small muted">公開から{METRIC_DAYS}日を過ぎたため、ブックマーク数とスター数は取得しません。</p>
        ) : (
          <div class="row justify-start">
            <form method="post" action={`/admin/articles/${a.id}/refresh-metrics`} class="shrink">
              <button class="btn" type="submit">
                ブックマーク数を今すぐ取得
              </button>
            </form>
          </div>
        )}
      </section>

      <section class="panel" id="delete-article">
        <h2 class="mt-0">記事の削除</h2>
        <form method="post" action={`/admin/articles/${a.id}/delete`} class="stack">
          <label class="option-label">
            <input type="checkbox" name="confirm" value="yes" required /> この記事と反響履歴を削除する
          </label>
          <div>
            <button class="btn danger" type="submit">
              削除
            </button>
          </div>
        </form>
      </section>
    </>
  );
}

export interface BulkResult {
  line: number;
  raw: string;
  ok: boolean;
  message: string;
  articleId?: number;
}

export function AdminBulkPage(props: { year: number; input: string; results: BulkResult[] | null; error?: string }) {
  const okCount = props.results?.filter((r) => r.ok).length ?? 0;
  return (
    <>
      <p class="small">
        <a href={`/admin?year=${props.year}`}>← {props.year} 年の一覧</a>
      </p>
      <h1 class="admin-heading">過去記事の一括登録</h1>
      {props.error && <FlashBox flash={{ kind: "error", message: props.error }} />}
      {props.results && (
        <section class="panel">
          <h2 class="mt-0">
            結果: {okCount} 件登録 / {props.results.length - okCount} 件スキップ
          </h2>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>行</th>
                  <th>入力</th>
                  <th>結果</th>
                </tr>
              </thead>
              <tbody>
                {props.results.map((r) => (
                  <tr>
                    <td>{r.line}</td>
                    <td class="break-all">{r.raw}</td>
                    <td class={r.ok ? "" : "err"}>
                      {r.message}
                      {r.articleId && (
                        <>
                          {" "}
                          <a href={`/admin/articles/${r.articleId}`}>編集</a>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {okCount > 0 && <p class="small muted">公開から{METRIC_DAYS}日までの記事のブックマーク数をまとめて取得しています。少し待ってから一覧を確認してください。</p>}
        </section>
      )}
      <section class="panel">
        <form method="post" action="/admin/bulk" class="stack">
          <label class="shrink">
            年
            <input type="number" name="year" value={String(props.year)} min="2000" max="2100" required class="year-input" />
          </label>
          <label>
            1 行に「日 URL」（最大 25 行。区切りは空白・タブ・カンマ。日は 1 / 12/1 / 2025-12-01 の形式）
            <textarea name="lines" rows={12} required placeholder={"1 https://example.com/entry/1\n2 https://example.com/entry/2"}>
              {props.input}
            </textarea>
          </label>
          <p class="small muted m-0">
            登録済みの日付や URL は上書きせずスキップします。スキップした行は再入力用に残ります。
          </p>
          <div>
            <button class="btn primary" type="submit">
              一括登録
            </button>
          </div>
        </form>
      </section>
    </>
  );
}

export function AdminChartPage(props: { year: number; years: number[]; articles: ArticleWithCount[]; axes: DayChartAxes }) {
  const { year, axes } = props;
  return (
    <>
      <p class="small">
        <a href={`/admin?year=${year}`}>← {year} 年の一覧</a>
      </p>
      <h1 class="admin-heading">{year} 年の日付ごとのグラフ</h1>
      <form method="get" action="/admin/chart" class="row justify-start mb-16">
        <input type="hidden" name="line" value={axes.line} />
        <input type="hidden" name="bar" value={axes.bar} />
        <label class="shrink">
          <span class="sr">年を選ぶ</span>
          <select name="year">
            {props.years.map((y) => <option value={String(y)} selected={y === year}>{y}</option>)}
          </select>
        </label>
        <button class="btn shrink" type="submit">切替</button>
      </form>
      <DayChart year={year} articles={props.articles} axes={axes} />
    </>
  );
}

export function AdminMarkdownPage(props: { year: number; markdown: string; withCounts: boolean }) {
  return (
    <>
      <p class="small">
        <a href={`/admin?year=${props.year}`}>← {props.year} 年の一覧</a>
      </p>
      <h1 class="admin-heading">{props.year} 年のまとめ Markdown</h1>
      <p class="small">
        <a href={`/admin/markdown?year=${props.year}&format=hatena`}>はてな記法にする</a> /{" "}
        {props.withCounts ? (
          <a href={`/admin/markdown?year=${props.year}`}>ブックマーク数なし</a>
        ) : (
          <a href={`/admin/markdown?year=${props.year}&counts=1`}>ブックマーク数を付ける</a>
        )}
      </p>
      <label>
        <span class="sr">Markdown</span>
        <textarea rows={30} readonly class="markdown-output">
          {props.markdown}
        </textarea>
      </label>
    </>
  );
}

export function AdminHatenaPage(props: { year: number; hatena: string }) {
  return (
    <>
      <p class="small">
        <a href={`/admin?year=${props.year}`}>← {props.year} 年の一覧</a>
      </p>
      <h1 class="admin-heading">{props.year} 年のまとめ はてな記法</h1>
      <p class="small">
        <a href={`/admin/markdown?year=${props.year}`}>Markdown にする</a>
      </p>
      {props.hatena ? (
        <label>
          <span class="sr">はてな記法</span>
          <textarea rows={30} readonly class="markdown-output">
            {props.hatena}
          </textarea>
        </label>
      ) : (
        <p>この年の記事はまだありません。</p>
      )}
    </>
  );
}
