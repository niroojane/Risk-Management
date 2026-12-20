import { useEffect, useRef } from 'react';
import * as echarts from 'echarts/core';
import type { EChartsCoreOption } from 'echarts/core';
import { BarChart, HeatmapChart, ScatterChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useChartTheme } from '@/hooks/useTheme';

// Only the chart types the app uses are bundled
echarts.use([
  BarChart,
  HeatmapChart,
  ScatterChart,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer,
]);

const DOUBLE_CLICK_MS = 400;

export interface EChartProps {
  option: EChartsCoreOption;
  /** Shown above the chart, like the Lightweight Charts titles */
  title?: string;
  height?: number;
}

/** Thin wrapper around an ECharts instance: replaces the option on change, resizes with its box */
export const EChart = ({ option, title, height = 400 }: EChartProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const theme = useChartTheme();

  // ECharts takes its theme at init: a light / dark switch makes a new instance
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const chart = echarts.init(element, theme.dark ? 'dark' : undefined);
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element);

    // Double-click on a legend item: show every series, or hide them all when all are shown.
    // ECharts has no legend double-click: two toggles of the same item in a short time make
    // one, and cancel each other out.
    let last = { name: '', time: 0 };
    chart.on('legendselectchanged', (event: unknown) => {
      const { name, selected } = event as { name: string; selected: Record<string, boolean> };
      const now = Date.now();
      if (name !== last.name || now - last.time > DOUBLE_CLICK_MS) {
        last = { name, time: now };
        return;
      }
      last = { name: '', time: 0 };
      const names = Object.keys(selected);
      const show = !names.every((n) => selected[n]);
      chart.setOption({ legend: { selected: Object.fromEntries(names.map((n) => [n, show])) } });
    });

    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, [theme.dark]);

  useEffect(() => {
    chartRef.current?.setOption(
      {
        backgroundColor: 'transparent',
        textStyle: { color: theme.text },
        ...option,
      },
      true
    );
  }, [option, theme]);

  return (
    <div className="space-y-2">
      {title && <h3 className="text-sm font-semibold text-foreground">{title}</h3>}
      <div ref={ref} style={{ width: '100%', height }} />
    </div>
  );
};
