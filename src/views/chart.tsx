import type { MetricPoint } from "../db";
import { METRIC_DAYS } from "../metrics";
import { toJst } from "../time";

export type ChartView = "both" | "bookmark" | "star";

const SERIES = [
  { key: "bookmark", name: "ブックマーク", side: "左軸" },
  { key: "star", name: "スター", side: "右軸" },
] as const;

export function MetricChart({ history, oldest, ended, view }: {
  history: Record<"bookmark" | "star", MetricPoint[]>;
  /** 期間を問わず、いちばん古い記録。期間内の記録がないときに、推移の代わりに出す */
  oldest: Record<"bookmark" | "star", MetricPoint | undefined>;
  /** 取得する期間が終わった記事か */
  ended: boolean;
  view: ChartView;
}) {
  const selected = SERIES.filter(({ key }) => view === "both" || view === key);
  const series = selected.filter(({ key }) => history[key].length > 0);
  const missing = selected.filter(({ key }) => history[key].length === 0);
  const fallback = missing.flatMap(({ key, name }) => {
    const point = oldest[key];
    return point ? [{ name, point }] : [];
  });
  const times = series.flatMap(({ key }) => history[key].map((p) => Date.parse(p.observed_at)));
  const first = Math.min(...times);
  const last = Math.max(...times);
  const x = (t: number) => first === last ? 320 : 48 + (t - first) / (last - first) * 544;
  const showYear = toJst(new Date(first)).year !== toJst(new Date(last)).year;
  const dateLabel = (time: number) => {
    const { year, month, day } = toJst(new Date(time));
    return showYear ? `${year}/${month}/${day}` : `${month}/${day}`;
  };
  const firstDate = dateLabel(first);
  const lastDate = dateLabel(last);

  return (
    <section id="metric-chart">
      <h2 class="mt-24">ブックマーク数とスター数の推移（公開から{METRIC_DAYS}日まで）</h2>
      <nav class="view-switch" aria-label="グラフに表示する項目">
        <a href="?chart=both#metric-chart" aria-current={view === "both" ? "true" : undefined}>両方</a>
        {SERIES.map(({ key, name }) => (
          <a href={`?chart=${key}#metric-chart`} aria-current={view === key ? "true" : undefined}>{name}のみ</a>
        ))}
      </nav>
      {series.length > 0 && (
        <>
          <ul class="chart-legend">
            {series.map(({ key, name, side }) => <li class={key}>{name}（{side}）</li>)}
          </ul>
          <svg class="chart" viewBox="0 0 640 220" role="img" aria-label={series.map(({ key, name, side }) => {
            const point = history[key][history[key].length - 1];
            return `${name}（${side}）: ${dateLabel(Date.parse(point.observed_at))}時点で${point.value}件`;
          }).join("、")}>
            {[16, 102, 188].map((y) => <line class="axis" x1="48" x2="592" y1={y} y2={y} />)}
            {series.map(({ key }) => {
              const points = history[key];
              const max = niceCeil(Math.max(2, ...points.map(({ value }) => value)));
              const y = (value: number) => 188 - value / max * 172;
              const coords = points.map((p) => [x(Date.parse(p.observed_at)), y(p.value)]);
              const left = key === "bookmark";
              return (
                <g class={key}>
                  <line class="axis" x1={left ? 48 : 592} x2={left ? 48 : 592} y1="16" y2="188" />
                  {[0, max / 2, max].map((value) => (
                    <text x={left ? 42 : 598} y={y(value) + 4} text-anchor={left ? "end" : "start"}>{value}</text>
                  ))}
                  <polyline class="line" points={coords.map(([cx, cy]) => `${cx.toFixed(1)},${cy.toFixed(1)}`).join(" ")} />
                  {coords.length <= 60 && coords.map(([cx, cy]) => <circle class="pt" cx={cx} cy={cy} r="3" />)}
                </g>
              );
            })}
            {firstDate === lastDate ? (
              <text x="320" y="212" text-anchor="middle">{firstDate}</text>
            ) : (
              <>
                <text x="48" y="212">{firstDate}</text>
                <text x="592" y="212" text-anchor="end">{lastDate}</text>
              </>
            )}
          </svg>
        </>
      )}
      {fallback.length > 0 && (
        <>
          {fallback.map(({ name, point }) => {
            const { year, month, day } = toJst(new Date(point.observed_at));
            return <p>{name}：<b>{point.value}件</b>（{year}/{month}/{day} 時点）</p>;
          })}
          <p class="muted small">{fallback.map(({ name }) => name).join("と")}は、公開から{METRIC_DAYS}日までの記録がないため、いちばん古い記録を表示しています。</p>
        </>
      )}
      {missing.filter(({ key }) => !oldest[key]).map(({ name }) => (
        <p class="muted small">{ended ? `公開から${METRIC_DAYS}日までの${name}の取得履歴はありません。` : `${name}の取得履歴はまだありません。`}</p>
      ))}
    </section>
  );
}

export function niceCeil(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  // 中間目盛も整数になる上限を選ぶ。
  return [1, 2, 5, 10].map((m) => m * p).find((max) => max >= v && max % 2 === 0) ?? 10 * p;
}
