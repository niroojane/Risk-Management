import { useMemo } from 'react';
import { EChart, formatValue } from '@/components/data';
import type { ValueFormat } from '@/components/data';
import { useAssetNames } from '@/hooks/useAssetNames';
import { useChartTheme } from '@/hooks/useTheme';
import type { Frame } from '@/types/workspace';
import { frameValue } from '@/utils/frame';
import { Segmented } from '@/components/ui';
import { useWorkspaceStore } from '@/store/workspaceStore';
import {
  barHeight,
  barOption,
  barRows,
  decompositionOption,
  exAnteScatterOption,
} from './contributionOptions';
import type { BarSeries } from './contributionOptions';

interface FrameBarsProps {
  frame: Frame;
  title: string;
  /** One bar per row for each series (a column of the frame, or weights) */
  series: BarSeries[];
  format?: ValueFormat;
  /** Group the smallest rows into 'Others' (assets: yes; allocations: no) */
  group?: boolean;
  colors?: string[];
  /** Stack the series (parts adding up to a whole) instead of side by side */
  stacked?: boolean;
  subtitle?: string;
  /** Plot height; by default it grows with the number of rows */
  height?: number;
  /** Order the bars from the highest value of this series to the lowest */
  sortBy?: number;
}

/** Horizontal bars of some columns of a table, one group of bars per row */
export const FrameBars = ({
  frame,
  title,
  series,
  format = 'number',
  group = true,
  colors,
  stacked = false,
  subtitle,
  height,
  sortBy,
}: FrameBarsProps) => {
  const theme = useChartTheme();
  const names = useAssetNames(frame.index);
  const rows = useMemo(() => barRows(frame, series, group, sortBy), [frame, series, group, sortBy]);
  const option = useMemo(
    () =>
      barOption(
        rows,
        series.map((s) => s.name),
        format,
        theme,
        names,
        colors,
        stacked
      ),
    [rows, series, format, theme, names, colors, stacked]
  );
  return (
    <EChart
      option={option}
      title={title}
      subtitle={subtitle}
      height={height ?? barHeight(rows, stacked ? 1 : series.length)}
    />
  );
};

interface ExAnteScatterProps {
  frame: Frame;
  fund: string;
  benchmark: string;
  height?: number;
}

/** Every allocation by ex-ante volatility and tracking error to the benchmark */
export const ExAnteScatter = ({ frame, fund, benchmark, height = 380 }: ExAnteScatterProps) => {
  const theme = useChartTheme();
  const option = useMemo(
    () => exAnteScatterOption(frame, fund, benchmark, theme),
    [frame, fund, benchmark, theme]
  );
  return (
    <EChart
      option={option}
      title="Volatility vs tracking error"
      subtitle={`${fund} in orange, ${benchmark} in grey`}
      height={height}
    />
  );
};

type Scale = 'normalized' | 'actual';

const SCALES: { value: Scale; label: string }[] = [
  { value: 'normalized', label: 'Normalized' },
  { value: 'actual', label: 'Actual' },
];

interface RiskDecompositionChartProps {
  /** Key of the normalized / actual choice, kept in the workspace */
  id: string;
  title: string;
  /** Contribution table: 'Vol Contribution' = 'Idiosyncratic Risk' + 'Correlation', in % points */
  frame: Frame;
  /** Column of the weights in % ('Weight', 'Active Weight') */
  weightColumn: string;
  weightName: string;
  totalName: string;
  height?: number;
}

/**
 * Risk contribution of each asset, stacked in its idiosyncratic and correlation parts with a
 * dot at the total. Normalized: shares of the portfolio's risk (adding up to 100%), next to
 * the weight; actual: volatility (or tracking error) points, adding up to the portfolio's.
 */
export const RiskDecompositionChart = ({
  id,
  title,
  frame,
  weightColumn,
  weightName,
  totalName,
  height = 380,
}: RiskDecompositionChartProps) => {
  const key = `${id}-scale`;
  const scale = (useWorkspaceStore((s) => s.displayModes[key]) ?? 'normalized') as Scale;
  const setMode = useWorkspaceStore((s) => s.setDisplayMode);
  const theme = useChartTheme();
  const names = useAssetNames(frame.index);

  const series = useMemo<BarSeries[]>(() => {
    const part = (name: string, column: string): BarSeries =>
      scale === 'normalized'
        ? { name, column, shareOf: 'Vol Contribution' }
        : { name, column, scale: 100 };
    return [
      part('Idiosyncratic', 'Idiosyncratic Risk'),
      part('Correlation', 'Correlation'),
      part(totalName, 'Vol Contribution'),
      { name: weightName, column: weightColumn, scale: 100 },
    ];
  }, [scale, weightColumn, weightName, totalName]);
  // highest risk contributor first (series 2: the total contribution)
  const rows = useMemo(() => barRows(frame, series, true, 2), [frame, series]);
  const option = useMemo(
    () =>
      decompositionOption(
        rows,
        series.map((s) => s.name),
        theme,
        names,
        scale === 'actual'
      ),
    [rows, series, theme, names, scale]
  );

  const total = frameValue(frame, 'Total', 'Vol Contribution');
  const subtitle =
    scale === 'normalized'
      ? `Shares of the total; red dot: ${weightName.toLowerCase()}`
      : typeof total === 'number'
        ? `${totalName}s add up to ${formatValue(total / 100, 'percent')}; red dot: ${weightName.toLowerCase()} (right axis)`
        : `Red dot: ${weightName.toLowerCase()} (right axis)`;

  return (
    <EChart
      option={option}
      title={title}
      subtitle={subtitle}
      actions={<Segmented value={scale} options={SCALES} onChange={(v) => setMode(key, v)} />}
      height={height}
    />
  );
};
