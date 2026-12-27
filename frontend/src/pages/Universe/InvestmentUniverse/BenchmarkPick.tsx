import { useBenchmark } from '@/hooks/useWorkspace';
import { useWorkspaceStore } from '@/store/workspaceStore';

/** Row of the benchmark in the Investment Universe tables */
export const BENCHMARK_ROW = 'bg-amber-500/15 hover:bg-amber-500/25';

const usePick = () => {
  const benchmark = useBenchmark();
  const setBenchmarkTicker = useWorkspaceStore((s) => s.setBenchmarkTicker);
  // the market's own benchmark is stored as 'no pick', so it follows the profile
  const pick = (ticker: string) =>
    setBenchmarkTicker(ticker === benchmark.defaultTicker ? null : ticker);
  return { benchmark, pick };
};

/** Benchmark column: the row picked is the benchmark series of every view */
export const BenchmarkRadio = ({ ticker }: { ticker: string }) => {
  const { benchmark, pick } = usePick();
  return (
    <input
      type="radio"
      name="benchmark"
      checked={benchmark.ticker === ticker}
      onChange={() => pick(ticker)}
      aria-label={`Use ${ticker} as the benchmark`}
    />
  );
};

/** Which ticker is the benchmark, and a way back to the market's default */
export const BenchmarkNote = () => {
  const { benchmark, pick } = usePick();
  const isDefault = benchmark.ticker === benchmark.defaultTicker;
  return (
    <p className="text-xs text-muted-foreground">
      Benchmark: <span className="font-semibold text-foreground">{benchmark.ticker}</span> (shown as
      &apos;{benchmark.label}&apos;). Pick another row in the Benchmark column; it is loaded by Get
      Prices even when it is not selected, then click Get Prices.{' '}
      {!isDefault && (
        <button type="button" className="underline" onClick={() => pick(benchmark.defaultTicker)}>
          Back to {benchmark.defaultTicker}
        </button>
      )}
    </p>
  );
};
