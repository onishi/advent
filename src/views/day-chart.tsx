import type { ArticleWithCount } from "../db";
import { formatNumber } from "../stats";
import { niceCeil } from "./chart";
import { DAYS } from "./public";

export type DayMetric = "characters" | "bookmark" | "star";

/** 折れ線は左軸、棒は右軸 */
export interface DayChartAxes {
  line: DayMetric;
  bar: DayMetric;
}

const METRICS: Record<DayMetric, { name: string; value: (a: ArticleWithCount) => number | null }> = {
  characters: { name: "文字数", value: (a) => a.character_count },
  bookmark: { name: "ブックマーク数", value: (a) => a.bookmark_count },
  star: { name: "スター数", value: (a) => a.star_count },
};

const DEFAULT_AXES: DayChartAxes = { line: "characters", bar: "bookmark" };
const PAIRS: DayChartAxes[] = [DEFAULT_AXES, { line: "characters", bar: "star" }, { line: "star", bar: "bookmark" }];

const isMetric = (v: string | undefined): v is DayMetric => v !== undefined && Object.hasOwn(METRICS, v);

/** クエリから2つの数を決める。不正なときや同じ数を2つ選んだときは、初めの組にする */
export function dayChartAxes(line: string | undefined, bar: string | undefined): DayChartAxes {
  return isMetric(line) && isMetric(bar) && line !== bar ? { line, bar } : DEFAULT_AXES;
}

/** 連続した日ごとに分ける。数のない日をまたいで線を引かない */
function runs(points: { day: number; value: number }[]): { day: number; value: number }[][] {
  const result: { day: number; value: number }[][] = [];
  for (const point of points) {
    const current = result[result.length - 1];
    if (current && current[current.length - 1].day === point.day - 1) current.push(point);
    else result.push([point]);
  }
  return result;
}

const LEFT = 60;
const RIGHT = 660;
const TOP = 24;
const BOTTOM = 264;
const SLOT = (RIGHT - LEFT) / DAYS.length;
const BAR_WIDTH = 14;
const centerOf = (day: number) => LEFT + (day - 0.5) * SLOT;

/** 12月の日付を横軸に、2つの数を左右の軸で比べるグラフ */
export function DayChart({ year, articles, axes }: { year: number; articles: ArticleWithCount[]; axes: DayChartAxes }) {
  const { line, bar } = axes;
  const byDay = new Map(articles.map((a) => [a.calendar_day, a]));
  const pointsOf = (metric: DayMetric) => DAYS.flatMap((day) => {
    const article = byDay.get(day);
    const value = article ? METRICS[metric].value(article) : null;
    return value === null ? [] : [{ day, value }];
  });
  const scaleOf = (points: { value: number }[]) => {
    const max = niceCeil(Math.max(2, ...points.map(({ value }) => value)));
    return { max, y: (value: number) => BOTTOM - value / max * (BOTTOM - TOP) };
  };
  const linePoints = pointsOf(line);
  const barPoints = pointsOf(bar);
  const left = scaleOf(linePoints);
  const right = scaleOf(barPoints);
  const average = linePoints.length === 0 ? null : linePoints.reduce((sum, { value }) => sum + value, 0) / linePoints.length;
  const averageText = formatNumber(average, average !== null && average >= 100 ? 0 : 1);
  const lineName = METRICS[line].name;
  const barName = METRICS[bar].name;
  const href = (next: DayChartAxes) => `/admin/chart?year=${year}&line=${next.line}&bar=${next.bar}`;
  const valueText = (metric: DayMetric, article: ArticleWithCount) => {
    const value = METRICS[metric].value(article);
    return `${METRICS[metric].name} ${value === null ? "未取得" : formatNumber(value)}`;
  };
  const missing = [{ name: lineName, points: linePoints }, { name: barName, points: barPoints }]
    .filter(({ points }) => points.length === 0);

  return (
    <section class="panel" id="day-chart">
      <nav class="view-switch" aria-label="グラフに表示する2つの数">
        {PAIRS.map((pair) => {
          const current = (pair.line === line && pair.bar === bar) || (pair.line === bar && pair.bar === line);
          return <a href={href(pair)} aria-current={current ? "true" : undefined}>{METRICS[pair.line].name}と{METRICS[pair.bar].name}</a>;
        })}
        <a href={href({ line: bar, bar: line })}>棒と折れ線を入れ替える</a>
      </nav>
      {missing.length < 2 && (
        <>
          <ul class="chart-legend day-chart-legend">
            {linePoints.length > 0 && <li class={`key-line ${line}`}>{lineName}（折れ線・左軸）</li>}
            {barPoints.length > 0 && <li class={`key-bar ${bar}`}>{barName}（棒・右軸）</li>}
            {average !== null && <li class={`key-average ${line}`}>{lineName}の平均 {averageText}（左軸）</li>}
          </ul>
          <div class="table-scroll">
            <svg class="chart day-chart" viewBox="0 0 720 310" role="img"
              aria-label={`${year}年12月の日付ごとの${lineName}（折れ線・左軸）と${barName}（棒・右軸）`}>
              {[0, 0.5, 1].map((ratio) => {
                const y = BOTTOM - ratio * (BOTTOM - TOP);
                return (
                  <>
                    <line class="axis" x1={LEFT} x2={RIGHT} y1={y} y2={y} />
                    {linePoints.length > 0 && <text x={LEFT - 8} y={y + 4} text-anchor="end">{formatNumber(left.max * ratio)}</text>}
                    {barPoints.length > 0 && <text x={RIGHT + 8} y={y + 4} text-anchor="start">{formatNumber(right.max * ratio)}</text>}
                  </>
                );
              })}
              {linePoints.length > 0 && <text x={LEFT - 8} y="12" text-anchor="end">{lineName}</text>}
              {barPoints.length > 0 && <text x="716" y="12" text-anchor="end">{barName}</text>}
              {DAYS.map((day) => <text x={centerOf(day)} y={BOTTOM + 18} text-anchor="middle">{day}</text>)}
              <text x={(LEFT + RIGHT) / 2} y={BOTTOM + 38} text-anchor="middle">{year}年12月（記事）</text>
              <g class={bar}>
                {barPoints.map(({ day, value }) => {
                  // 0 の日も薄く描き、棒のない未取得の日と見分けられるようにする
                  const height = Math.max(1.5, BOTTOM - right.y(value));
                  return <rect class="bar" x={centerOf(day) - BAR_WIDTH / 2} y={BOTTOM - height} width={BAR_WIDTH} height={height} rx="2" />;
                })}
              </g>
              <g class={line}>
                {average !== null && <line class="average" x1={LEFT} x2={RIGHT} y1={left.y(average)} y2={left.y(average)} />}
                {runs(linePoints).filter((run) => run.length > 1).map((run) => (
                  <polyline class="line" points={run.map(({ day, value }) => `${centerOf(day)},${left.y(value).toFixed(1)}`).join(" ")} />
                ))}
                {linePoints.map(({ day, value }) => <circle class="pt" cx={centerOf(day)} cy={left.y(value).toFixed(1)} r="4" />)}
              </g>
              {DAYS.map((day) => {
                const article = byDay.get(day);
                return article && (
                  <rect class="hit" x={LEFT + (day - 1) * SLOT} y={TOP} width={SLOT} height={BOTTOM - TOP}>
                    <title>{`12月${day}日 ${valueText(line, article)}、${valueText(bar, article)}`}</title>
                  </rect>
                );
              })}
            </svg>
          </div>
          <p class="small muted">記事のない日と、数が未取得の日は空けています。平均は、数がある日だけで計算しています。</p>
        </>
      )}
      {missing.map(({ name }) => <p class="muted small">{year}年の{name}の記録はありません。</p>)}
    </section>
  );
}
