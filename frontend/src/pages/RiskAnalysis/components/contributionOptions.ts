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
 */
export const barRows = (frame: Frame, series: BarSeries[], group = true): BarRow[] => {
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
  if (!group || rows.length <= TOP_ROWS) return rows;
  const rest = rows.slice(TOP_ROWS - 1);
  return [
    ...rows.slice(0, TOP_ROWS - 1),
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
export const decompositionOption = (
  rows: BarRow[],
  seriesNames: string[],
  theme: ChartTheme,
  names: Record<string, string | null>
): EChartsCoreOption => {
  const [first, second, total, weight] = seriesNames;
  const markers = (k: number, symbol: string, color: string, name: string) => ({
    name,
    type: 'scatter',
    symbol,
    symbolSize: symbol === 'diamond' ? 11 : 9,
    z: 5,
    itemStyle: { color, borderColor: theme.dark ? '#0a0a0a' : '#ffffff', borderWidth: 1 },
    data: rows.map((r) => [r.label, r.values[k]]),
  });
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
    grid: { left: 8, right: 16, top: 16, bottom: 40, containLabel: true },
    xAxis: {
      type: 'category',
      data: rows.map((r) => r.label),
      axisLabel: { color: theme.text, interval: 0, rotate: rows.length > 8 ? 40 : 0 },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: theme.muted, formatter: (v: number) => formatValue(v, 'percent') },
      splitLine: { lineStyle: { color: theme.grid } },
    },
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
      markers(2, 'circle', theme.text, total),
      ...(weight ? [markers(3, 'diamond', PALETTE[1], weight)] : []),
    ],
  };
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
      scale: true,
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
