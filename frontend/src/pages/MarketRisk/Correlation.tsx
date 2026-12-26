import { useCallback, useMemo, useState } from 'react';
import { EChart, FrameChart, HeatmapChart } from '@/components/data';
import {
  Grid2,
  Notice,
  NumberField,
  Panel,
  RangeFields,
  RunButton,
  Segmented,
  SelectField,
  Toolbar,
  ViewStatus,
} from '@/components/ui';
import { regimeColors, useMarketRegime } from '@/hooks/useMarketRegime';
import { useChartTheme } from '@/hooks/useTheme';
import { useView } from '@/hooks/useWorkspace';
import { workspaceService } from '@/services/workspaceService';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { reorderMatrix } from '@/utils/frame';
import { RequireUniverse } from '../shared/Guards';
import { RegimeField, RegimeLegend } from '../shared/RegimeField';
import { conditionalOption } from './components/conditionalOption';
import { regressionStats, regressionView } from './components/regressionOption';

const ALL_DAYS = 'All Days';
const NONE_HIDDEN: string[] = [];
const ORDER_KEY = 'correlation-order';
type MatrixOrder = 'assets' | 'clusters';

/** Market Risk > Correlation */
const CorrelationPage = () => {
  const universe = useWorkspaceStore((s) => s.universe)!;
  const range = useWorkspaceStore((s) => s.ranges.market);
  const order = (useWorkspaceStore((s) => s.displayModes[ORDER_KEY]) ?? 'assets') as MatrixOrder;
  const setDisplayMode = useWorkspaceStore((s) => s.setDisplayMode);
  const symbols = universe.symbols;
  const [asset1, setAsset1] = useState(symbols[0]);
  const [asset2, setAsset2] = useState(symbols[1]);
  const [rollingWindow, setRollingWindow] = useState(252);
  const [state, setState] = useState(ALL_DAYS);
  // A pair clicked in the matrix loads on its own; any other change waits for the button
  const [clicked, setClicked] = useState<string | null>(null);
  const regime = useMarketRegime();
  const first = symbols.includes(asset1) ? asset1 : symbols[0];
  const second = symbols.includes(asset2) ? asset2 : symbols[1];

  const params = useMemo(
    () =>
      first !== second && Number.isFinite(rollingWindow)
        ? {
            symbols,
            // the rolling charts reach back one window before the start date
            history_start: universe.start,
            start_date: range.start,
            end_date: range.end,
            asset1: first,
            asset2: second,
            window: rollingWindow,
            // with an HMM scenario: the correlations of each regime too
            regime: regime.key || null,
          }
        : null,
    [symbols, universe.start, range, first, second, rollingWindow, regime.key]
  );
  const settings = (a1: string, a2: string) =>
    [a1, a2, rollingWindow, range.start, range.end, regime.key].join('|');
  const view = useView(
    'correlation',
    params,
    workspaceService.correlation,
    clicked === settings(first, second)
  );
  const data = view.data;
  const theme = useChartTheme();
  // the pair the results are for (the dropdowns may have changed since)
  const [shown1, shown2] = data?.pair_returns?.columns ?? [first, second];

  // Series hidden from the regression's legend: the regimes left out of its sample.
  // Kept for one set of results and regimes, so a new run starts again from all of them.
  const sampleKey = `${shown1}|${shown2}|${regime.key}|${data?.pair_returns?.index.length}`;
  const [legendHidden, setLegendHidden] = useState<{ key: string; names: string[] }>({
    key: '',
    names: [],
  });
  const hidden = legendHidden.key === sampleKey ? legendHidden.names : NONE_HIDDEN;
  const regression = useMemo(() => {
    if (!data?.pair_returns || !data.regression) return null;
    const stats = regressionStats(data.regression);
    return regressionView(data.pair_returns, stats, theme, regime.bands, hidden);
  }, [data, theme, regime.bands, hidden]);
  const onRegressionLegend = useCallback(
    (selected: Record<string, boolean>) =>
      setLegendHidden({
        key: sampleKey,
        names: Object.keys(selected).filter((name) => !selected[name]),
      }),
    [sampleKey]
  );

  const states = data?.conditional ? Object.keys(data.conditional.matrices) : [ALL_DAYS];
  const shownState = states.includes(state) ? state : ALL_DAYS;
  const matrix = useMemo(() => {
    const frame = shownState === ALL_DAYS ? data?.matrix : data?.conditional?.matrices[shownState];
    return frame && order === 'clusters' && data?.cluster_order
      ? reorderMatrix(frame, data.cluster_order)
      : frame;
  }, [data, shownState, order]);

  const conditional = useMemo(() => {
    const summary = data?.conditional?.summary;
    if (!summary) return null;
    // a regime's label in its colour, as in the shading
    const regimes = summary.index.filter((s) => /^R\d+$/.test(s));
    const colors = regime.bands?.colors ?? regimeColors(regimes.length);
    const stateColors = Object.fromEntries(
      regimes.map((s) => [s, colors[Number(s.slice(1)) % colors.length]])
    );
    return conditionalOption(summary, `${shown1}/${shown2}`, theme, stateColors);
  }, [data, theme, regime.bands, shown1, shown2]);

  const selectPair = (row: string, column: string) => {
    if (row === column) return;
    setAsset1(row);
    setAsset2(column);
    setClicked(settings(row, column));
  };

  const stateLabel = `HMM regimes of ${regime.key.replace(/^regime:/, '')}`;

  return (
    <Panel>
      <Toolbar>
        <RangeFields rangeKey="market" />
        <SelectField label="Asset 1" value={first} options={symbols} onChange={setAsset1} />
        <SelectField label="Asset 2" value={second} options={symbols} onChange={setAsset2} />
        <NumberField
          label="Rolling Correlation"
          value={rollingWindow}
          min={2}
          onChange={setRollingWindow}
        />
        <RegimeField regime={regime} />
        <RunButton onClick={view.run} loading={view.isFetching} disabled={!params}>
          Get Correlation
        </RunButton>
      </Toolbar>
      <RegimeLegend regime={regime} />
      {first === second && <Notice>⚠️ Same asset.</Notice>}
      <ViewStatus {...view} />
      {data && (
        <Grid2>
          <FrameChart
            frame={data.rolling_correlation}
            title={`${shown1}/${shown2} Correlation`}
            regimes={regime.bands}
          />
          <FrameChart
            frame={data.first_component}
            title="First principal component (Variance Explained in %)"
            format="percent"
            regimes={regime.bands}
          />
          <FrameChart
            // drawn again for a new pair: the visible series are read when a chart is drawn
            key={`${shown1}|${shown2}`}
            frame={data.rolling_mean_returns}
            title="Mean Return"
            format="percent"
            visible={[shown1, shown2]}
            regimes={regime.bands}
          />
          <HeatmapChart
            frame={matrix}
            title={
              shownState === ALL_DAYS ? 'Correlation Matrix' : `Correlation Matrix: ${shownState}`
            }
            subtitle={`Click a cell to select the pair${shownState === ALL_DAYS ? '' : ` · ${stateLabel}`}`}
            selected={[first, second]}
            onCellClick={selectPair}
            actions={
              <div className="flex items-center gap-2">
                {states.length > 1 && (
                  <select
                    className="h-7 rounded-md border border-border bg-background px-1.5 text-xs"
                    value={shownState}
                    onChange={(e) => setState(e.target.value)}
                    title="Days of the matrix"
                  >
                    {states.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                )}
                <Segmented
                  value={order}
                  options={[
                    { value: 'assets', label: 'Assets' },
                    { value: 'clusters', label: 'Clustered' },
                  ]}
                  onChange={(value) => setDisplayMode(ORDER_KEY, value)}
                />
              </div>
            }
          />
          {data.rolling_regression && (
            <FrameChart
              frame={data.rolling_regression}
              title={`Rolling Beta and R²: ${shown2} on ${shown1}`}
              regimes={regime.bands}
            />
          )}
          {conditional && (
            <EChart
              option={conditional}
              title="Correlation by Market State"
              subtitle={stateLabel}
              height={360}
            />
          )}
          {regression && (
            <EChart
              option={regression.option}
              title={`Linear Regression: ${shown2} on ${shown1}`}
              subtitle={regression.subtitle}
              height={450}
              onLegendSelect={onRegressionLegend}
            />
          )}
          {data.cumulative_performance && (
            <FrameChart
              frame={data.cumulative_performance}
              title="Cumulative Performance"
              regimes={regime.bands}
            />
          )}
        </Grid2>
      )}
    </Panel>
  );
};

const Correlation = () => (
  <RequireUniverse>
    <CorrelationPage />
  </RequireUniverse>
);

export default Correlation;
