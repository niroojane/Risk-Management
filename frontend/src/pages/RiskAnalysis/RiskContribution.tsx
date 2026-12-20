import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { Panel, RangeFields, RunButton, SelectField, Toolbar, ViewStatus } from '@/components/ui';
import { DataTable, PALETTE, formatValue } from '@/components/data';
import { useAllocationMap, useView } from '@/hooks/useWorkspace';
import { useSeriesPair } from '@/hooks/useSeriesPair';
import { workspaceService } from '@/services/workspaceService';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { Frame, RebalancingFrequency, Weights } from '@/types/workspace';
import { cn } from '@/utils/cn';
import { frameValue } from '@/utils/frame';
import { RequireAllocations } from '../shared/Guards';
import { PairSelect } from '../shared/PairSelect';
import { ExAnteScatter, FrameBars, RiskDecompositionChart } from './components/ContributionCharts';
import type { BarSeries } from './components/contributionOptions';
import { DisplaySection } from './components/DisplaySection';

const FREQUENCIES: RebalancingFrequency[] = ['Yearly', 'Quarterly', 'Monthly'];
const PNL_SERIES: BarSeries[] = [
  { name: 'Buy and hold', column: 'Profit and Loss (Buy and Hold)' },
  { name: 'Rebalanced', column: 'Profit and Loss (Rebalanced)' },
];
const BETA_SERIES: BarSeries[] = [{ name: 'Beta contribution', column: 'Beta Contribution' }];
const EX_ANTE_BETA_SERIES: BarSeries[] = [{ name: 'Beta', column: 'Beta Ex Ante' }];
const BETA_COLORS = [PALETTE[4]];

/** Plot height of every chart of the tab, so charts side by side line up */
const CHART_HEIGHT = 380;

/** 'Total: x' from the frame's 'Total' row */
const totalLine = (frame: Frame, column: string) => {
  const total = frameValue(frame, 'Total', column);
  return typeof total === 'number' ? `Total: ${formatValue(total, 'number')}` : undefined;
};

/** 'Total: buy and hold x · rebalanced y' */
const pnlLine = (frame: Frame) => {
  const [held, rebalanced] = PNL_SERIES.map((s) => frameValue(frame, 'Total', s.column!));
  return typeof held === 'number' && typeof rebalanced === 'number'
    ? `Total: buy and hold ${formatValue(held, 'number')} · rebalanced ${formatValue(rebalanced, 'number')}`
    : undefined;
};

/** Charts of one section in a row on wide screens (2 or 3 columns), stacked on narrow ones */
const ChartGrid = ({ columns = 2, children }: { columns?: 2 | 3; children: ReactNode }) => (
  <div className={cn('grid gap-6', columns === 3 ? 'xl:grid-cols-3' : 'xl:grid-cols-2')}>
    {children}
  </div>
);

/** '<label>: x.xx%' of `fund` in the ex-ante table, when there */
const exAnteLine = (frame: Frame, fund: string, column: string, label: string) => {
  const value = frameValue(frame, fund, column);
  return typeof value === 'number' ? `${label}: ${formatValue(value, 'percent')}` : undefined;
};

/** Risk Analysis > Volatility Analysis > Risk Contribution */
const RiskContributionPage = () => {
  const universe = useWorkspaceStore((s) => s.universe)!;
  const range = useWorkspaceStore((s) => s.ranges.risk);
  const pnlFrequency = useWorkspaceStore((s) => s.pnlFrequency);
  const setPnlFrequency = useWorkspaceStore((s) => s.setPnlFrequency);
  const allocations = useAllocationMap();
  const names = Object.keys(allocations);
  const pair = useSeriesPair('risk-contribution', names, 'Optimal Portfolio', 'Equal Weighted');

  const params = useMemo(
    () => ({
      symbols: universe.symbols,
      start_date: range.start,
      end_date: range.end,
      allocations,
      fund: pair.fund,
      benchmark: pair.benchmark,
      frequency: pnlFrequency,
    }),
    [universe, range, allocations, pair.fund, pair.benchmark, pnlFrequency]
  );
  const view = useView('risk-contribution', params, workspaceService.riskContribution);
  const data = view.data;

  const fundWeights = useMemo(() => allocations[pair.fund] ?? {}, [allocations, pair.fund]);
  const activeWeights = useMemo(() => {
    const bench = allocations[pair.benchmark] ?? {};
    const assets = new Set([...Object.keys(fundWeights), ...Object.keys(bench)]);
    return Object.fromEntries(
      [...assets].map((a) => [a, (fundWeights[a] ?? 0) - (bench[a] ?? 0)])
    ) as Weights;
  }, [allocations, pair.benchmark, fundWeights]);

  return (
    <Panel>
      <Toolbar>
        <RangeFields rangeKey="risk" />
        <PairSelect
          names={names}
          fund={pair.fund}
          benchmark={pair.benchmark}
          onFund={pair.setFund}
          onBenchmark={pair.setBenchmark}
        />
        <SelectField
          label="Frequency"
          value={pnlFrequency}
          options={FREQUENCIES}
          onChange={setPnlFrequency}
        />
        <RunButton onClick={view.run} loading={view.isFetching}>
          Refresh
        </RunButton>
      </Toolbar>
      <ViewStatus {...view} />
      {data && (
        <div className="space-y-8">
          <DisplaySection
            id="risk-contribution"
            title="Performance and Risk Contribution"
            subtitle={exAnteLine(data.ex_ante, pair.fund, 'Vol Ex Ante', 'Ex-ante volatility')}
            chart={
              <ChartGrid>
                <RiskDecompositionChart
                  id="risk-contribution-volatility"
                  title="Volatility contribution: idiosyncratic and correlation"
                  frame={data.contribution}
                  weights={fundWeights}
                  weightName="Weight"
                  totalName="Volatility contribution"
                  height={CHART_HEIGHT}
                />
                <FrameBars
                  frame={data.contribution}
                  title="P&L by asset"
                  subtitle={pnlLine(data.contribution)}
                  series={PNL_SERIES}
                  height={CHART_HEIGHT}
                />
              </ChartGrid>
            }
            table={<DataTable frame={data.contribution} decimals={2} />}
          />
          <DisplaySection
            id="risk-contribution-excess"
            title="Excess P&L and TE Contribution"
            subtitle={exAnteLine(
              data.ex_ante,
              pair.fund,
              'Tracking Error Ex Ante',
              `Ex-ante tracking error to ${pair.benchmark}`
            )}
            chart={
              <ChartGrid columns={3}>
                <RiskDecompositionChart
                  id="risk-contribution-tracking-error"
                  title="Tracking error contribution"
                  frame={data.excess}
                  weights={activeWeights}
                  weightName="Active weight"
                  totalName="Tracking error contribution"
                  height={CHART_HEIGHT}
                />
                <FrameBars
                  frame={data.excess}
                  title={`Excess P&L vs ${pair.benchmark}`}
                  subtitle={pnlLine(data.excess)}
                  series={PNL_SERIES}
                  height={CHART_HEIGHT}
                />
                <FrameBars
                  frame={data.excess}
                  title="Beta contribution"
                  subtitle={totalLine(data.excess, 'Beta Contribution')}
                  series={BETA_SERIES}
                  colors={BETA_COLORS}
                  height={CHART_HEIGHT}
                />
              </ChartGrid>
            }
            table={<DataTable frame={data.excess} decimals={2} />}
          />
          <DisplaySection
            id="risk-contribution-ex-ante"
            title="Ex Ante Metrics"
            chart={
              <ChartGrid>
                <ExAnteScatter
                  frame={data.ex_ante}
                  fund={pair.fund}
                  benchmark={pair.benchmark}
                  height={CHART_HEIGHT}
                />
                <FrameBars
                  frame={data.ex_ante}
                  title="Beta by allocation"
                  subtitle={`Ex-ante beta to ${pair.benchmark}`}
                  series={EX_ANTE_BETA_SERIES}
                  group={false}
                  colors={BETA_COLORS}
                  height={CHART_HEIGHT}
                />
              </ChartGrid>
            }
            table={
              <DataTable
                frame={data.ex_ante}
                format={(column) => (column === 'Beta Ex Ante' ? 'number' : 'percent')}
              />
            }
          />
        </div>
      )}
    </Panel>
  );
};

const RiskContribution = () => (
  <RequireAllocations>
    <RiskContributionPage />
  </RequireAllocations>
);

export default RiskContribution;
