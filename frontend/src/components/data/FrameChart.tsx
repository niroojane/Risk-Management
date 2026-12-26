import { useMemo } from 'react';
import type { ReactNode } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import type { Frame, RegimeBands } from '@/types/workspace';
import { useAssetNames } from '@/hooks/useAssetNames';
import { useChartTheme } from '@/hooks/useTheme';
import { EChart } from './EChart';
import { TimeSeriesChart } from './TimeSeriesChart';
import { PALETTE, formatValue } from './theme';
import type { ValueFormat } from './theme';

export interface FrameChartProps {
  frame: Frame | null | undefined;
  title: string;
  kind?: 'line' | 'bar';
  /** Series shown at first; the others start hidden and can be toggled from the legend */
  visible?: string[];
  format?: ValueFormat;
  barmode?: 'group' | 'relative' | 'stack';
  height?: number;
  /** HMM regimes shaded behind the lines (line charts only) */
  regimes?: RegimeBands | null;
}

/**
 * One series per column of a frame, x = index.
 * Lines over dates use TradingView Lightweight Charts, bars use ECharts.
 */
export const FrameChart = ({
  frame,
  title,
  kind = 'line',
  visible,
  format = 'number',
  barmode = 'group',
  height,
  regimes,
}: FrameChartProps) => {
  if (!frame || frame.index.length === 0) return null;
  if (kind === 'line') {
    return (
      <TimeSeriesChart
        // a new set of series starts again from the default visibility
        key={frame.columns.join('|')}
        frame={frame}
        title={title}
        visible={visible}
        format={format}
        height={height}
        regimes={regimes}
      />
    );
  }
  return (
    <BarFrameChart
      frame={frame}
      title={title}
      visible={visible}
      format={format}
      barmode={barmode}
      height={height}
    />
  );
};

const BarFrameChart = ({
  frame,
  title,
  visible,
  format = 'number',
  barmode,
  height = 400,
}: FrameChartProps & { frame: Frame }) => {
  // Compared by content: pages pass a new array on every render, and rebuilding the
  // option would undo the series the user toggled in the legend
  const visibleKey = visible?.join('\u0000');
  const theme = useChartTheme();
  const names = useAssetNames([...frame.index, ...frame.columns]);
  const option = useMemo<EChartsCoreOption>(() => {
    const shown = visibleKey?.split('\u0000');
    const long = frame.index.length > 60;
    const stacked = barmode === 'relative' || barmode === 'stack';
    return {
      color: PALETTE,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        // the full name of a ticker next to it, for the bar group and for each series
        formatter: (
          params: { axisValue: string; marker: string; seriesName: string; value: unknown }[]
        ) => {
          const label = params[0]?.axisValue ?? '';
          const withName = (t: string) =>
            names[t] ? `${t} <span style="opacity:.7">${names[t]}</span>` : t;
          const lines = params.map(
            (p) =>
              `${p.marker}${withName(p.seriesName)}: ` +
              (typeof p.value === 'number' ? formatValue(p.value, format) : '—')
          );
          return [`<b>${withName(label)}</b>`, ...lines].join('<br/>');
        },
      },
      legend: {
        type: 'scroll',
        bottom: 0,
        textStyle: { color: theme.text },
        selected: shown
          ? Object.fromEntries(frame.columns.map((c) => [c, shown.includes(c)]))
          : undefined,
      },
      grid: { left: 64, right: 16, top: 16, bottom: long ? 84 : 48 },
      xAxis: { type: 'category', data: frame.index, axisLabel: { color: theme.muted } },
      yAxis: {
        type: 'value',
        axisLabel: {
          color: theme.muted,
          formatter: (v: number) => formatValue(v, format),
        },
        splitLine: { lineStyle: { color: theme.grid } },
      },
      dataZoom: long ? [{ type: 'inside' }, { type: 'slider', bottom: 28, height: 18 }] : undefined,
      series: frame.columns.map((column, j) => ({
        name: column,
        type: 'bar',
        stack: stacked ? 'total' : undefined,
        stackStrategy: barmode === 'relative' ? 'samesign' : undefined,
        large: long,
        data: frame.data.map((row) => row[j]),
      })),
    };
  }, [frame, visibleKey, format, barmode, theme, names]);

  return <EChart option={option} title={title} height={height} />;
};

export interface HeatmapChartProps {
  frame: Frame | null | undefined;
  title: string;
  height?: number;
  /** Click on a cell: its row and column labels */
  onCellClick?: (row: string, column: string) => void;
  /** Row and column outlined (with the symmetric cell), e.g. the selected pair */
  selected?: [string, string];
  /** Shown under the title (default: the click hint when cells are clickable) */
  subtitle?: string;
  /** Controls at the right of the title */
  actions?: ReactNode;
}

type HeatCell = {
  value: [number, number, number | null];
  label?: { color: string };
};

const OUTLINE_COLOR = '#f97316';

/** Colours of the heatmap, light to dark; a value in the darker part is written in white */
const HEAT_COLORS = ['#f7fbff', '#6baed6', '#08306b'];
const DARK_FROM = 0.55;

/** Font size and decimals of the values written in the cells, smaller as the matrix grows */
const cellText = (size: number) => {
  if (size <= 10) return { fontSize: 12, decimals: 2 };
  if (size <= 16) return { fontSize: 11, decimals: 2 };
  if (size <= 24) return { fontSize: 9, decimals: 2 };
  if (size <= 32) return { fontSize: 8, decimals: 2 };
  return { fontSize: 7, decimals: 1 };
};

/** Height (px) that leaves each row of the matrix room for its value */
const heatmapHeight = (rows: number, minimum: number) => Math.max(minimum, rows * 24 + 110);

/** Annotated heatmap (correlation matrices) */
export const HeatmapChart = ({
  frame,
  title,
  height = 450,
  onCellClick,
  selected,
  subtitle,
  actions,
}: HeatmapChartProps) => {
  const theme = useChartTheme();
  const names = useAssetNames(frame ? [...frame.index, ...frame.columns] : []);
  const [selectedRow, selectedColumn] = selected ?? [];
  const option = useMemo<EChartsCoreOption | null>(() => {
    if (!frame) return null;
    const isSelected = (row: string, column: string) =>
      (row === selectedRow && column === selectedColumn) ||
      (row === selectedColumn && column === selectedRow);
    const numbers = frame.data.flat().filter((v): v is number => typeof v === 'number');
    const min = Math.min(...numbers);
    const max = Math.max(...numbers);
    const { fontSize, decimals } = cellText(Math.max(frame.index.length, frame.columns.length));
    const cells: HeatCell[] = [];
    // the selected cells are outlined by a series drawn over the matrix: an outline on the
    // cell itself would be partly covered by the neighbours drawn after it
    const outlined: [number, number, number][] = [];
    frame.data.forEach((row, y) =>
      row.forEach((value, x) => {
        const v = typeof value === 'number' ? value : null;
        const dark = v !== null && max > min && (v - min) / (max - min) >= DARK_FROM;
        cells.push({ value: [x, y, v], label: { color: dark ? '#ffffff' : '#0f172a' } });
        if (isSelected(frame.index[y], frame.columns[x])) outlined.push([x, y, v ?? 0]);
      })
    );
    return {
      // the pair under the mouse: each ticker with its full name, then the correlation
      tooltip: {
        formatter: (p: { value: [number, number, number | null] }) => {
          const asset = (t: string) =>
            names[t] ? `<b>${t}</b> <span style="opacity:.7">${names[t]}</span>` : `<b>${t}</b>`;
          const value = p.value[2];
          return [
            asset(frame.index[p.value[1]]),
            asset(frame.columns[p.value[0]]),
            `Correlation: ${typeof value === 'number' ? value.toFixed(2) : '—'}`,
          ].join('<br/>');
        },
      },
      grid: { left: 90, right: 16, top: 8, bottom: 70 },
      xAxis: {
        type: 'category',
        data: frame.columns,
        axisLabel: { color: theme.muted, rotate: 45 },
        splitArea: { show: true },
      },
      yAxis: {
        type: 'category',
        data: frame.index,
        inverse: true,
        axisLabel: { color: theme.muted },
        splitArea: { show: true },
      },
      // colour only: every cell is labelled with its value
      visualMap: [
        { show: false, min, max, seriesIndex: 0, inRange: { color: HEAT_COLORS } },
        // ECharts needs a visualMap on every heatmap: the outline series gets a transparent fill
        {
          show: false,
          min,
          max,
          seriesIndex: 1,
          inRange: { color: ['rgba(0,0,0,0)'] },
          outOfRange: { color: ['rgba(0,0,0,0)'] },
        },
      ],
      series: [
        {
          type: 'heatmap',
          data: cells,
          label: {
            show: true,
            fontSize,
            formatter: (p: { value: [number, number, number | null] }) =>
              p.value[2]?.toFixed(decimals) ?? '',
          },
          itemStyle: { borderColor: 'transparent', borderWidth: 2 },
          cursor: onCellClick ? 'pointer' : 'default',
        },
        {
          type: 'heatmap',
          data: outlined,
          silent: true,
          z: 3,
          label: { show: false },
          itemStyle: { color: 'rgba(0,0,0,0)', borderColor: OUTLINE_COLOR, borderWidth: 2.5 },
          emphasis: { disabled: true },
        },
      ],
    };
  }, [frame, theme, names, selectedRow, selectedColumn, onCellClick]);

  if (!option || !frame) return null;
  const handleClick = onCellClick
    ? (event: { componentSubType?: string; value?: unknown }) => {
        if (event.componentSubType !== 'heatmap' || !Array.isArray(event.value)) return;
        const [x, y] = event.value as [number, number];
        onCellClick(frame.index[y], frame.columns[x]);
      }
    : undefined;
  return (
    <EChart
      option={option}
      title={title}
      subtitle={subtitle ?? (onCellClick ? 'Click a cell to select the pair' : undefined)}
      actions={actions}
      height={heatmapHeight(frame.index.length, height)}
      onClick={handleClick}
    />
  );
};
