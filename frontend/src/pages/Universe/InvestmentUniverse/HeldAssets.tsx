import { Loading, Notice, Panel } from '@/components/ui';
import { apiErrorMessage, useBenchmark, useHoldings } from '@/hooks/useWorkspace';
import { useAssetNames } from '@/hooks/useAssetNames';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { formatPercentage } from '@/utils/formatters';
import { BENCHMARK_ROW, BenchmarkRadio } from './BenchmarkPick';

/**
 * Assets of the portfolio. The ticked ones join 'Get Prices' for the P&L and the risk
 * views (Current Weights), even when they are not in the universe; the optimization
 * stays on the universe's tickers.
 */
export const HeldAssets = () => {
  const heldUnchecked = useWorkspaceStore((s) => s.heldUnchecked);
  const toggleHeld = useWorkspaceStore((s) => s.toggleHeld);
  const universe = useWorkspaceStore((s) => s.universe);
  const holdings = useHoldings();
  const tickers = holdings.data?.tickers ?? [];
  const names = useAssetNames(tickers);
  const benchmarkTicker = useBenchmark().ticker;
  const picked = new Set(universe?.selected ?? []);
  const loaded = new Set(universe?.symbols ?? []);

  return (
    <Panel title="Held Assets">
      <p className="text-xs text-muted-foreground">
        Ticked assets are added to &apos;Get Prices&apos; for the P&amp;L and the risk analysis
        (Current Weights). The optimization uses only the universe above.
      </p>
      {holdings.isLoading && <Loading text="Loading the portfolio..." />}
      {holdings.error && <Notice tone="error">{apiErrorMessage(holdings.error)}</Notice>}
      {holdings.data && tickers.length === 0 && <Notice>The portfolio holds no asset.</Notice>}
      {tickers.length > 0 && (
        <div
          className="overflow-auto rounded-md border border-border"
          style={{ maxHeight: '30vh' }}
        >
          <table className="min-w-full text-xs">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="px-3 py-2 text-left">Included</th>
                <th className="px-3 py-2 text-left">Benchmark</th>
                <th className="px-3 py-2 text-left">Ticker</th>
                <th className="px-3 py-2 text-left">Name</th>
                <th className="px-3 py-2 text-right">Weight</th>
                <th className="px-3 py-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {tickers.map((ticker) => (
                <tr
                  key={ticker}
                  className={ticker === benchmarkTicker ? BENCHMARK_ROW : 'hover:bg-accent/50'}
                >
                  <td className="px-3 py-1.5">
                    <input
                      type="checkbox"
                      checked={!heldUnchecked.includes(ticker)}
                      onChange={() => toggleHeld(ticker)}
                      aria-label={`Include ${ticker}`}
                    />
                  </td>
                  <td className="px-3 py-1.5">
                    <BenchmarkRadio ticker={ticker} />
                  </td>
                  <td className="px-3 py-1.5 font-medium">{ticker}</td>
                  <td className="px-3 py-1.5">{names[ticker] ?? ''}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {formatPercentage(100 * (holdings.data!.weights[ticker] ?? 0))}
                  </td>
                  <td className="px-3 py-1.5 text-muted-foreground">
                    {picked.has(ticker)
                      ? 'In the universe'
                      : loaded.has(ticker)
                        ? 'Held only (loaded)'
                        : 'Held only (not loaded yet: Get Prices)'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
};
