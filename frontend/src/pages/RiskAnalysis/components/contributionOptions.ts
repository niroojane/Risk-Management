import type { EChartsCoreOption } from 'echarts/core';
import type { ChartTheme, ValueFormat } from '@/components/data';
import { PALETTE, formatValue } from '@/components/data';
import type { Frame, Weights } from '@/types/workspace';

/** Bars shown before the smallest rows are grouped as 'Others' */
export const TOP_ROWS = 15;

/**
 * One bar per row of a frame: a column divided by `scale`, or by the 'Total' row of
 * `shareOf` (a column of the frame: the parts of that total then add up to 100%),
 * or a weight per row label
 */
export interface BarSeries {
  name: string;
  column?: string;
  scale?: number;
  shareOf?: string;
  weights?: Weights;
}

export interface BarRow {
  label: string;
  values: number[];
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Rows of `frame` ('Total' left out) with one value per series, largest first. With
 * `group`, the rows after the first TOP_ROWS - 1 are added up into one 'Others' bar.
 * With `sortBy` (a series index), the rows kept are then ordered from the highest value of
 * that series to the lowest (largest contributor first, hedges last), 'Others' at the end.
 */
export const barRows = (
  frame: Frame,
  series: BarSeries[],
  group = true,
  sortBy?: number
): BarRow[] => {
  const totalRow = frame.index.indexOf('Total');
  const divisor = (s: BarSeries) => {
    const j = s.shareOf ? frame.columns.indexOf(s.shareOf) : -1;
    const total = totalRow >= 0 && j >= 0 ? num(frame.data[totalRow][j]) : 0;
    return total !== 0 ? total : (s.scale ?? 1);
  };
  const rows = frame.index
    .map((label, i) => ({
      label,
      values: series.map((s) => {
        if (s.weights) return s.weights[label] ?? 0;
        const j = s.column ? frame.columns.indexOf(s.column) : -1;
        return j < 0 ? 0 : num(frame.data[i][j]) / divisor(s);
      }),
    }))
    .filter((r) => r.label !== 'Total' && r.values.some((v) => v !== 0));
  const size = (r: BarRow) => Math.max(...r.values.map(Math.abs));
  rows.sort((a, b) => size(b) - size(a));
  const ordered = (kept: BarRow[]) =>
    sortBy === undefined ? kept : [...kept].sort((a, b) => b.values[sortBy] - a.values[sortBy]);
  if (!group || rows.length <= TOP_ROWS) return ordered(rows);
  const rest = rows.slice(TOP_ROWS - 1);
  return [
    ...ordered(rows.slice(0, TOP_ROWS - 1)),
    {
      label: `Others (${rest.length})`,
      values: series.map((_, k) => rest.reduce((sum, r) => sum + r.values[k], 0)),
    },
  ];
};

export const barHeight = (rows: BarRow[], seriesCount: number) =>
  Math.max(200, rows.length * (14 + 12 * seriesCount) + 70);

/** Horizontal bars, one per series and row, largest row at the top */
export const barOption = (
  rows: BarRow[],
  seriesNames: string[],
  format: ValueFormat,
  theme: ChartTheme,
  names: Record<string, string | null>,
  colors: string[] = PALETTE,
  stacked = false
): EChartsCoreOption => ({
  color: colors,
  tooltip: {
    trigger: 'axis',
    axisPointer: { type: 'shadow' },
    formatter: (
      params: { axisValue: string; marker: string; seriesName: string; value: number }[]
    ) => {
      const label = params[0]?.axisValue ?? '';
      const head = names[label] ? `<b>${label}</b> ${names[label]}` : `<b>${label}</b>`;
      const lines = params.map(
        (p) => `${p.marker}${p.seriesName}: ${formatValue(p.value, format)}`
      );
      const sum = params.reduce((total, p) => total + (Number(p.value) || 0), 0);
      if (stacked) lines.push(`<b>Total: ${formatValue(sum, format)}</b>`);
      return [head, ...lines].join('<br/>');
    },
  },
  legend: seriesNames.length > 1 ? { bottom: 0, textStyle: { color: theme.text } } : undefined,
  grid: { left: 8, right: 24, top: 8, bottom: seriesNames.length > 1 ? 32 : 8, containLabel: true },
  xAxis: {
    type: 'value',
    axisLabel: { color: theme.muted, formatter: (v: number) => formatValue(v, format) },
    splitLine: { lineStyle: { color: theme.grid } },
  },
  yAxis: {
    type: 'category',
    inverse: true,
    data: rows.map((r) => r.label),
    axisLabel: { color: theme.text },
    axisTick: { show: false },
  },
  series: seriesNames.map((name, k) => ({
    name,
    type: 'bar',
    barGap: '10%',
    stack: stacked ? 'total' : undefined,
    data: rows.map((r) => r.values[k]),
  })),
});

/**
 * Vertical bars, one per asset: the first two series stacked (parts of the risk), the
 * third a dot at their total, an optional fourth a diamond (the weight, to compare with
 * the normalized risk)
 */
/** Red of the weight dots */
const WEIGHT_COLOR = '#dc2626';

/** Lowest and highest point of a value axis, zero included */
const extent = (values: number[]): [number, number] => [
  Math.min(0, ...values),
  Math.max(0, ...values),
];

/**
 * Ranges of two value axes with their zero at the same height: each axis keeps its own
 * scale, and the one with the smaller share below zero is extended down to the other's.
 */
const alignedZero = (a: [number, number], b: [number, number]) => {
  const below = ([lo, hi]: [number, number]) => (hi - lo > 0 ? -lo / (hi - lo) : 0);
  const share = Math.min(Math.max(below(a), below(b)), 0.95);
  const fit = ([lo, hi]: [number, number]) => {
    const height = Math.max(hi, (-lo * (1 - share)) / (share || 1), 1e-9) / (1 - share);
    return { min: -share * height, max: (1 - share) * height };
  };
  return [fit(a), fit(b)];
};

/**
 * Stacked bars of the two risk parts, a dot at their total and a red dot at the weight. With
 * `weightAxis`, the weight has its own axis on the right (actual figures are in risk points,
 * not on the scale of the weights), with zero at the same height as the left axis.
 */
export const decompositionOption = (
  rows: BarRow[],
  seriesNames: string[],
  theme: ChartTheme,
  names: Record<string, string | null>,
  weightAxis = false
): EChartsCoreOption => {
  const [first, second, total, weight] = seriesNames;
  const markers = (k: number, color: string, name: string, yAxisIndex = 0) => ({
    name,
    type: 'scatter',
    symbol: 'circle',
    symbolSize: 9,
    z: 5,
    yAxisIndex,
    itemStyle: { color, borderColor: theme.dark ? '#0a0a0a' : '#ffffff', borderWidth: 1 },
    data: rows.map((r) => [r.label, r.values[k]]),
  });
  const valueAxis = {
    type: 'value',
    axisLabel: { color: theme.muted, formatter: (v: number) => formatValue(v, 'percent') },
    splitLine: { lineStyle: { color: theme.grid } },
  };
  const separate = weightAxis && Boolean(weight);
  let yAxis: object | object[] = valueAxis;
  if (separate) {
    const risk = rows.flatMap((r) => {
      const [a, b, t] = r.values.map((v) => v ?? 0);
      return [Math.min(a, 0) + Math.min(b, 0), Math.max(a, 0) + Math.max(b, 0), t];
    });
    const [left, right] = alignedZero(extent(risk), extent(rows.map((r) => r.values[3] ?? 0)));
    yAxis = [
      { ...valueAxis, ...left },
      {
        ...valueAxis,
        ...right,
        name: weight,
        nameTextStyle: { color: WEIGHT_COLOR },
        axisLabel: { ...valueAxis.axisLabel, color: WEIGHT_COLOR },
        splitLine: { show: false },
      },
    ];
  }
  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (
        params: {
          axisValue: string;
          marker: string;
          seriesName: string;
          value: number | [string, number];
        }[]
      ) => {
        const label = params[0]?.axisValue ?? '';
        const head = names[label] ? `<b>${label}</b> ${names[label]}` : `<b>${label}</b>`;
        const lines = params.map((p) => {
          const value = Array.isArray(p.value) ? p.value[1] : p.value; // markers carry [asset, value]
          return `${p.marker}${p.seriesName}: ${formatValue(value, 'percent')}`;
        });
        return [head, ...lines].join('<br/>');
      },
    },
    legend: { bottom: 0, textStyle: { color: theme.text } },
    grid: {
      left: 8,
      right: separate ? 8 : 16,
      top: separate ? 28 : 16,
      bottom: 40,
      containLabel: true,
    },
    xAxis: {
      type: 'category',
      data: rows.map((r) => r.label),
      axisLabel: { color: theme.text, interval: 0, rotate: rows.length > 8 ? 40 : 0 },
      axisTick: { show: false },
    },
    yAxis,
    series: [
      {
        name: first,
        type: 'bar',
        stack: 'risk',
        color: PALETTE[5],
        data: rows.map((r) => r.values[0]),
      },
      {
        name: second,
        type: 'bar',
        stack: 'risk',
        color: PALETTE[6],
        data: rows.map((r) => r.values[1]),
      },
      markers(2, theme.text, total),
      ...(weight ? [markers(3, WEIGHT_COLOR, weight, separate ? 1 : 0)] : []),
    ],
  };
};

/**
 * Axis range fitted to the points, with a margin of a tenth of their spread on each side
 * (ECharts' own range starts at zero or rounds out far beyond the points)
 */
const fitted = ({ min, max }: { min: number; max: number }) => {
  const pad = (max - min) * 0.1 || Math.abs(max) * 0.1 || 0.01;
  return { min: min - pad, max: max + pad };
};

/** Ex-ante volatility (x) vs tracking error (y) of every allocation, beta in the tooltip */
export const exAnteScatterOption = (
  frame: Frame,
  fund: string,
  benchmark: string,
  theme: ChartTheme
): EChartsCoreOption => {
  const col = (name: string) => frame.columns.indexOf(name);
  const [vol, te, beta] = [col('Vol Ex Ante'), col('Tracking Error Ex Ante'), col('Beta Ex Ante')];
  const colorOf = (name: string) =>
    name === fund ? PALETTE[1] : name === benchmark ? theme.muted : PALETTE[0];
  return {
    tooltip: {
      formatter: (p: { data: { name: string; value: number[] } }) =>
        `<b>${p.data.name}</b><br/>Volatility: ${formatValue(p.data.value[0], 'percent')}` +
        `<br/>Tracking error: ${formatValue(p.data.value[1], 'percent')}` +
        `<br/>Beta: ${p.data.value[2].toFixed(2)}`,
    },
    // containLabel leaves room for the tick labels but not the axis names: margins for those,
    // and on the right for the allocation names next to the points
    grid: { left: 28, right: 96, top: 12, bottom: 36, containLabel: true },
    xAxis: {
      type: 'value',
      name: 'Volatility',
      nameLocation: 'middle',
      nameGap: 26,
      nameTextStyle: { color: theme.muted },
      min: (v: { min: number; max: number }) => fitted(v).min,
      max: (v: { min: number; max: number }) => fitted(v).max,
      axisLabel: { color: theme.muted, formatter: (v: number) => formatValue(v, 'percent') },
      splitLine: { lineStyle: { color: theme.grid } },
    },
    yAxis: {
      type: 'value',
      name: 'Tracking error',
      nameLocation: 'middle',
      nameRotate: 90,
      nameGap: 50,
      nameTextStyle: { color: theme.muted },
      min: (v: { min: number; max: number }) => fitted(v).min,
      max: (v: { min: number; max: number }) => fitted(v).max,
      axisLabel: { color: theme.muted, formatter: (v: number) => formatValue(v, 'percent') },
      splitLine: { lineStyle: { color: theme.grid } },
    },
    series: [
      {
        type: 'scatter',
        symbolSize: 12,
        data: frame.index.map((name, i) => ({
          name,
          value: [num(frame.data[i][vol]), num(frame.data[i][te]), num(frame.data[i][beta])],
          itemStyle: { color: colorOf(name) },
        })),
        label: {
          show: true,
          position: 'right',
          color: theme.text,
          fontSize: 11,
          formatter: (p: { data: { name: string } }) => p.data.name,
        },
        labelLayout: { hideOverlap: true },
      },
    ],
  };
};
