import type { EChartsCoreOption } from 'echarts/core';
import { PALETTE, formatValue } from '@/components/data';
import type { ChartTheme } from '@/components/data';
import type { Frame } from '@/types/workspace';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Average pairwise correlation of the universe and the pair's correlation, on all the days
 * then on the days of each HMM regime.
 * `stateColors`: colour of each state's label (the regime colours), when there is one.
 */
export const conditionalOption = (
  summary: Frame,
  pair: string,
  theme: ChartTheme,
  stateColors: Record<string, string> = {}
): EChartsCoreOption => {
  const col = (name: string) => summary.columns.indexOf(name);
  const [days, share] = [col('Days'), col('Share of Days')];
  const series = [
    { column: 'Average Correlation', name: 'Average correlation' },
    { column: 'Pair Correlation', name: `${pair} correlation` },
  ].filter((s) => col(s.column) >= 0);
  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (
        params: { dataIndex: number; marker: string; seriesName: string; value: unknown }[]
      ) => {
        const i = params[0]?.dataIndex ?? 0;
        const row = summary.data[i] ?? [];
        const count = num(row[days]);
        const fraction = num(row[share]);
        const head =
          `<b>${summary.index[i]}</b>` +
          (count !== null
            ? ` · ${count} days${fraction !== null ? ` (${formatValue(fraction, 'percent')})` : ''}`
            : '');
        const lines = params.map((p) => {
          const value = num(p.value);
          return `${p.marker}${p.seriesName}: ${value === null ? '—' : value.toFixed(2)}`;
        });
        return [head, ...lines].join('<br/>');
      },
    },
    legend: { bottom: 0, textStyle: { color: theme.text } },
    grid: { left: 8, right: 16, top: 16, bottom: 40, containLabel: true },
    xAxis: {
      type: 'category',
      data: summary.index,
      axisLabel: {
        color: theme.muted,
        // a regime's label in its colour, like the shading of the charts
        rich: Object.fromEntries(
          Object.entries(stateColors).map(([state, color]) => [
            state.replace(/\W/g, ''),
            { color, fontWeight: 'bold' },
          ])
        ),
        formatter: (label: string) =>
          stateColors[label] ? `{${label.replace(/\W/g, '')}|${label}}` : label,
      },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: theme.muted, formatter: (v: number) => v.toFixed(2) },
      splitLine: { lineStyle: { color: theme.grid } },
    },
    series: series.map((s, k) => ({
      name: s.name,
      type: 'bar',
      itemStyle: { color: PALETTE[k] },
      data: summary.data.map((row) => num(row[col(s.column)])),
    })),
  };
};
