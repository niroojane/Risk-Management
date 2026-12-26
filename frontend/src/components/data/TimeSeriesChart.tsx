import { useEffect, useMemo, useRef, useState } from 'react';
import { ColorType, HistogramSeries, LineSeries, createChart } from 'lightweight-charts';
import type { IChartApi, ISeriesApi, MouseEventParams, Time } from 'lightweight-charts';
import { cn } from '@/utils/cn';
import { regimesOfDates } from '@/utils/regimes';
import { useAssetNames } from '@/hooks/useAssetNames';
import type { Frame, RegimeBands } from '@/types/workspace';
import { useChartTheme } from '@/hooks/useTheme';
import { formatValue, seriesColor } from './theme';
import type { ValueFormat } from './theme';

/** How close (in pixels) the mouse must be to a line to show its card */
const HOVER_DISTANCE_PX = 14;

interface LineTip {
  column: string;
  value: number;
  time: string;
  /** Mouse position in the chart, and the chart's width (to keep the card inside) */
  x: number;
  y: number;
  width: number;
}

export interface TimeSeriesChartProps {
  frame: Frame;
  title: string;
  /** Series shown at first; the others start hidden and can be toggled from the legend */
  visible?: string[];
  format?: ValueFormat;
  height?: number;
  /** HMM regimes shaded behind the lines */
  regimes?: RegimeBands | null;
}

/** Opacity (hex alpha) of the regime shading */
const REGIME_ALPHA = '2e';

/** Colour of the regime of each date, or null before the first regime */
const regimeColors = (times: string[], bands: RegimeBands): (string | null)[] =>
  regimesOfDates(times, bands).map((regime) => {
    const color = regime === null ? undefined : bands.colors[regime % bands.colors.length];
    return color ? color + REGIME_ALPHA : null;
  });

/**
 * Date-indexed lines drawn with TradingView Lightweight Charts, with a clickable
 * legend (show / hide a series) that also displays the values under the crosshair.
 */
export const TimeSeriesChart = ({
  frame,
  title,
  visible,
  format = 'number',
  height = 360,
  regimes,
}: TimeSeriesChartProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<Map<string, ISeriesApi<'Line'>>>(new Map());
  const theme = useChartTheme();
  // Read by the chart-building effect; a light / dark switch recolours the chart in place
  const themeRef = useRef(theme);
  const [shown, setShown] = useState<Set<string>>(
    () => new Set(visible ? frame.columns.filter((c) => visible.includes(c)) : frame.columns)
  );
  // Read by the chart-building effect so a rebuild keeps the series the user toggled
  const shownRef = useRef(shown);
  const [hover, setHover] = useState<Map<string, number> | null>(null);
  // The line under the mouse: shown in a card next to the cursor
  const [tip, setTip] = useState<LineTip | null>(null);

  const columns = frame.columns;
  const names = useAssetNames(columns);
  const lastValues = useMemo(() => {
    const values = new Map<string, number>();
    columns.forEach((column, j) => {
      for (let i = frame.data.length - 1; i >= 0; i -= 1) {
        const v = frame.data[i][j];
        if (typeof v === 'number') {
          values.set(column, v);
          break;
        }
      }
    });
    return values;
  }, [frame, columns]);

  // (Re)build the chart when the data changes
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const colors = themeRef.current;
    const chart: IChartApi = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: colors.text,
        fontSize: 11,
      },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.08 } },
      // The default 0.5px minimum keeps fitContent from showing long daily histories in full
      timeScale: { borderVisible: false, minBarSpacing: 0.001 },
      localization: { priceFormatter: (price: number) => formatValue(price, format) },
    });

    // Regimes first, so the lines are drawn over them: a full-height bar per date on its own scale
    if (regimes && regimes.periods.length) {
      const shading = chart.addSeries(HistogramSeries, {
        priceScaleId: 'regimes',
        priceLineVisible: false,
        lastValueVisible: false,
        base: 0,
        autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 1 } }),
      });
      chart.priceScale('regimes').applyOptions({
        visible: false,
        scaleMargins: { top: 0, bottom: 0 },
      });
      const colors = regimeColors(frame.index, regimes);
      shading.setData(
        frame.index.map((time, i) =>
          colors[i] ? { time: time as Time, value: 1, color: colors[i]! } : { time: time as Time }
        )
      );
    }

    const map = new Map<string, ISeriesApi<'Line'>>();
    frame.columns.forEach((column, j) => {
      const series = chart.addSeries(LineSeries, {
        color: seriesColor(j),
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        visible: shownRef.current.has(column),
      });
      series.setData(
        frame.index.map((time, i) => {
          const value = frame.data[i][j];
          return typeof value === 'number' ? { time: time as Time, value } : { time: time as Time };
        })
      );
      map.set(column, series);
    });
    seriesRef.current = map;
    chartRef.current = chart;
    chart.timeScale().fitContent();

    // The box may only get its final width after the first layout: show the whole history again
    let width = container.clientWidth;
    const observer = new ResizeObserver(() => {
      if (container.clientWidth === width) return;
      width = container.clientWidth;
      chart.timeScale().fitContent();
    });
    observer.observe(container);

    const onMove = (param: MouseEventParams) => {
      if (!param.time || !param.point) {
        setHover(null);
        setTip(null);
        return;
      }
      const values = new Map<string, number>();
      // nearest visible line to the mouse, in pixels on the vertical axis
      let nearest: { column: string; value: number; distance: number } | null = null;
      map.forEach((series, column) => {
        const point = param.seriesData.get(series);
        if (!point || !('value' in point)) return;
        values.set(column, point.value);
        if (!shownRef.current.has(column)) return;
        const y = series.priceToCoordinate(point.value);
        if (y === null) return;
        const distance = Math.abs(y - param.point!.y);
        if (distance <= HOVER_DISTANCE_PX && (!nearest || distance < nearest.distance)) {
          nearest = { column, value: point.value, distance };
        }
      });
      setHover(values);
      const hit = nearest as { column: string; value: number } | null;
      setTip(
        hit
          ? {
              column: hit.column,
              value: hit.value,
              time: String(param.time),
              x: param.point.x,
              y: param.point.y,
              width: container.clientWidth,
            }
          : null
      );
    };
    chart.subscribeCrosshairMove(onMove);

    return () => {
      observer.disconnect();
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = new Map();
    };
  }, [frame, format, regimes]);

  useEffect(() => {
    themeRef.current = theme;
    chartRef.current?.applyOptions({
      layout: { textColor: theme.text },
      grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
    });
  }, [theme]);

  // Visibility changes are applied without rebuilding the chart
  useEffect(() => {
    shownRef.current = shown;
    seriesRef.current.forEach((series, column) =>
      series.applyOptions({ visible: shown.has(column) })
    );
  }, [shown]);

  const toggle = (column: string) =>
    setShown((prev) => {
      const next = new Set(prev);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });

  // Double-click: show every series, or hide them all when all are shown.
  // Its two clicks toggle the same series twice, so they cancel each other out.
  const toggleAll = () => setShown(shown.size < columns.length ? new Set(columns) : new Set());

  const values = hover ?? lastValues;

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <div className="relative">
        <div ref={containerRef} style={{ height }} onMouseLeave={() => setTip(null)} />
        {tip && (
          <div
            className="pointer-events-none absolute z-10 max-w-64 rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
            style={{
              top: tip.y + 14,
              // on the cursor's left near the right edge, so the card stays inside the chart
              ...(tip.x > tip.width - 220
                ? { right: tip.width - tip.x + 14 }
                : { left: tip.x + 14 }),
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <span
                className="inline-block size-2.5 shrink-0 rounded-sm"
                style={{ background: seriesColor(columns.indexOf(tip.column)) }}
              />
              <span className="truncate">{tip.column}</span>
            </div>
            {names[tip.column] && (
              <div className="truncate text-muted-foreground">{names[tip.column]}</div>
            )}
            <div className="mt-0.5 flex justify-between gap-3 tabular-nums">
              <span className="text-muted-foreground">{tip.time}</span>
              <span className="font-medium">{formatValue(tip.value, format)}</span>
            </div>
          </div>
        )}
      </div>
      <div className="flex max-h-28 flex-wrap gap-x-3 gap-y-1 overflow-y-auto text-xs">
        {columns.map((column, j) => {
          const on = shown.has(column);
          const value = values.get(column);
          return (
            <button
              key={column}
              onClick={() => toggle(column)}
              onDoubleClick={toggleAll}
              className={cn(
                'flex select-none items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent',
                !on && 'opacity-40'
              )}
              title={`${names[column] ? `${names[column]}\n` : ''}${on ? 'Hide' : 'Show'} (double-click: show all / hide all)`}
            >
              <span
                className="inline-block size-2.5 rounded-sm"
                style={{ background: seriesColor(j) }}
              />
              <span>{column}</span>
              {on && value !== undefined && (
                <span className="tabular-nums text-muted-foreground">
                  {formatValue(value, format)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
