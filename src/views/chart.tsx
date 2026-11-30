import type { MetricPoint } from "../db";
import { formatJst } from "../time";

/** ブックマーク数の時系列を軽量な SVG で描く */
export function BookmarkChart({ points }: { points: MetricPoint[] }) {
  const W = 640;
  const H = 220;
  const pad = { l: 44, r: 12, t: 12, b: 28 };
  const ts = points.map((p) => Date.parse(p.observed_at));
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts);
  const vMax = Math.max(1, ...points.map((p) => p.value));
  const niceMax = niceCeil(vMax);
  const x = (t: number) => pad.l + (t1 === t0 ? (W - pad.l - pad.r) / 2 : ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v / niceMax) * (H - pad.t - pad.b);
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(ts[i]).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const ticks = [0, niceMax / 2, niceMax];
  const label = `ブックマーク数の推移: ${points
    .slice(-1)
    .map((p) => `${formatJst(p.observed_at)} 時点で ${p.value}`)
    .join("")}`;
  return (
    <svg class="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {ticks.map((v) => (
        <g>
          <line class="axis" x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} />
          <text x={pad.l - 6} y={y(v) + 4} text-anchor="end">
            {Math.round(v)}
          </text>
        </g>
      ))}
      <text x={pad.l} y={H - 8}>
        {formatJst(points[0].observed_at)}
      </text>
      {t1 !== t0 && (
        <text x={W - pad.r} y={H - 8} text-anchor="end">
          {formatJst(points[points.length - 1].observed_at)}
        </text>
      )}
      <path class="line" d={d} />
      {points.length <= 60 && points.map((p, i) => <circle class="pt" cx={x(ts[i])} cy={y(p.value)} r="3" />)}
    </svg>
  );
}

function niceCeil(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
