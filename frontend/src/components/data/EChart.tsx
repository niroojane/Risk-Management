import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { ChartHeader } from './ChartHeader';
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
import { LabelLayout } from 'echarts/features';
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
  LabelLayout,
  CanvasRenderer,
]);

const DOUBLE_CLICK_MS = 400;

export interface EChartProps {
  option: EChartsCoreOption;
  /** Shown above the chart, like the Lightweight Charts titles */
  title?: string;
  /** One line under the title (a total, a legend note); charts in a row keep aligned plots */
  subtitle?: string;
  /** Controls shown at the right of the title (a switch) */
  actions?: ReactNode;
  height?: number;
  /** Click on a data item (a bar, a heatmap cell...): ECharts' event parameters */
  onClick?: (params: echarts.ECElementEvent) => void;
}

/** Thin wrapper around an ECharts instance: replaces the option on change, resizes with its box */
export const EChart = ({
  option,
  title,
  subtitle,
  actions,
  height = 400,
  onClick,
}: EChartProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const theme = useChartTheme();
  // Read by the click handler, so a new callback doesn't make a new chart instance
  const onClickRef = useRef(onClick);
  useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  // ECharts takes its theme at init: a light / dark switch makes a new instance
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const chart = echarts.init(element, theme.dark ? 'dark' : undefined);
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(element);

    chart.on('click', (event) => onClickRef.current?.(event as echarts.ECElementEvent));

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
      {title && <ChartHeader title={title} subtitle={subtitle} actions={actions} />}
      <div ref={ref} style={{ width: '100%', height }} />
    </div>
  );
};
