import type { EChartsCoreOption } from 'echarts/core';
import { PALETTE, formatValue } from '@/components/data';
import type { ChartTheme } from '@/components/data';
import type { Frame, RegimeBands } from '@/types/workspace';
import { regimesOfDates } from '@/utils/regimes';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export interface RegressionStats {
  beta: number | null;
  alpha: number | null;
  r2: number | null;
  observations: number | null;
}

/** The single row of the backend's regression frame */
export const regressionStats = (frame: Frame): RegressionStats => {
  const row = frame.data[0] ?? [];
  const value = (column: string) => num(row[frame.columns.indexOf(column)]);
  return {
    beta: value('Beta'),
    alpha: value('Alpha'),
    r2: value('R²'),
    observations: value('Observations'),
  };
};

/** One line under the chart title: the fitted slope, its fit and the annualized intercept */
export const regressionSubtitle = (stats: RegressionStats): string =>
  [
    stats.beta !== null ? `β ${stats.beta.toFixed(2)}` : null,
    stats.r2 !== null ? `R² ${stats.r2.toFixed(2)}` : null,
    stats.alpha !== null ? `α ${formatValue(stats.alpha, 'percent')} a year` : null,
    stats.observations !== null ? `${stats.observations} days` : null,
  ]
    .filter(Boolean)
    .join(' · ');

type Point = { value: (number | null)[]; date: string; regime: number | null };

/** Least-squares fit of y on x over `points` (alpha annualized over 252 days), null under 3 points */
const fitPoints = (points: Point[]): RegressionStats | null => {
  const n = points.length;
  if (n < 3) return null;
  const xs = points.map((p) => p.value[0] as number);
  const ys = points.map((p) => p.value[1] as number);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  xs.forEach((x, i) => {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (ys[i] - my);
    syy += (ys[i] - my) ** 2;
  });
  if (sxx === 0) return null;
  const beta = sxy / sxx;
  return {
    beta,
    alpha: (my - beta * mx) * 252,
    r2: syy === 0 ? null : (sxy * sxy) / (sxx * syy),
    observations: n,
  };
};

/**
 * Daily returns of asset 2 (y) against asset 1 (x), with the least-squares line, and the
 * subtitle of its fit. `pairReturns` has the two assets as columns, in that order.
 *
 * With `regimes`, the points are coloured by the HMM regime of their date, one series per
 * regime in the legend; the regimes hidden from the legend (`hidden`, series names) leave
 * the regression's sample, so the line and its statistics are those of the regimes shown.
 */
export const regressionView = (
  pairReturns: Frame,
  stats: RegressionStats,
  theme: ChartTheme,
  regimes?: RegimeBands | null,
  hidden: string[] = []
): { option: EChartsCoreOption; subtitle: string } => {
  const [asset1, asset2] = pairReturns.columns;
  const regimeOf = regimes ? regimesOfDates(pairReturns.index, regimes) : null;
  const points: Point[] = pairReturns.data
    .map((row, i) => ({
      value: [num(row[0]), num(row[1])],
      date: pairReturns.index[i],
      regime: regimeOf?.[i] ?? null,
    }))
    .filter((p) => p.value[0] !== null && p.value[1] !== null);
  // one scatter series per regime (in regime order), the days before the first regime apart
  const groups = regimes
    ? [
        ...regimes.colors.map((color, k) => ({
          name: `R${k}`,
          color,
          data: points.filter((p) => p.regime === k),
        })),
        { name: 'No regime', color: theme.muted, data: points.filter((p) => p.regime === null) },
      ].filter((g) => g.data.length)
    : [{ name: 'Daily returns', color: PALETTE[0], data: points }];
  const shown = groups.filter((g) => !hidden.includes(g.name));
  const partial = shown.length < groups.length;
  const sample = partial ? shown.flatMap((g) => g.data) : points;
  // the whole sample: the backend's fit; part of it: fitted here on the regimes shown
  const fitted = partial ? fitPoints(sample) : stats;
  const subtitle = !fitted
    ? 'Not enough days in the regimes shown for a regression'
    : regressionSubtitle(fitted) + (partial ? ` · on ${shown.map((g) => g.name).join(', ')}` : '');
  // the orange line would read as a regime colour: in the text colour then
  const lineColor = regimes ? theme.text : PALETTE[1];
  const xs = sample.map((p) => p.value[0] as number);
  const [low, high] = xs.length ? [Math.min(...xs), Math.max(...xs)] : [0, 0];
  const line =
    fitted && fitted.beta !== null
      ? [low, high].map((x) => ({
          value: [x, (fitted.alpha ?? 0) / 252 + (fitted.beta as number) * x],
        }))
      : [];
  const axis = (name: string, vertical: boolean) => ({
    type: 'value',
    name: `${name} daily return`,
    nameLocation: 'middle',
    nameGap: vertical ? 52 : 26,
    nameRotate: vertical ? 90 : 0,
    nameTextStyle: { color: theme.muted },
    scale: true,
    axisLabel: { color: theme.muted, formatter: (v: number) => formatValue(v, 'percent') },
    splitLine: { lineStyle: { color: theme.grid } },
  });
  const option = {
    tooltip: {
      trigger: 'item',
      formatter: (p: { seriesType: string; data: Point }) =>
        p.seriesType === 'scatter'
          ? `${p.data.date}${p.data.regime !== null ? ` · R${p.data.regime}` : ''}` +
            `<br/>${asset1}: ${formatValue(p.data.value[0] as number, 'percent')}` +
            `<br/>${asset2}: ${formatValue(p.data.value[1] as number, 'percent')}`
          : '',
    },
    legend: {
      bottom: 0,
      textStyle: { color: theme.text },
      // kept when the option is rebuilt for a new fit
      selected: Object.fromEntries(hidden.map((name) => [name, false])),
    },
    grid: { left: 36, right: 16, top: 12, bottom: 56, containLabel: true },
    xAxis: axis(asset1, false),
    yAxis: axis(asset2, true),
    series: [
      ...groups.map((group) => ({
        name: group.name,
        type: 'scatter',
        symbolSize: 5,
        itemStyle: { color: group.color, opacity: regimes ? 0.75 : 0.55 },
        data: group.data,
      })),
      {
        name: 'Regression',
        type: 'line',
        showSymbol: false,
        silent: true,
        lineStyle: { color: lineColor, width: 2 },
        itemStyle: { color: lineColor },
        data: line,
      },
    ],
  };
  return { option, subtitle };
};
