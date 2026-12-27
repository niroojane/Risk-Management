import { useEffect, useMemo, useRef } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { useWorkspaceStore } from '@/store/workspaceStore';
import { useProfile } from '@/hooks/useProfile';
import { workspaceService } from '@/services/workspaceService';
import { currentWeights, latestWeights, round4 } from '@/utils/weights';
import type { DateRange, RangeKey } from '@/store/workspaceStore';
import type {
  Frame,
  RebalancingFrequency,
  ViewResponse,
  Weights,
  WorkspacePayload,
} from '@/types/workspace';

export const HISTORICAL = 'Historical Portfolio';

/**
 * Benchmark series: the ticker picked in Investment Universe, else the market's ('Bitcoin' /
 * BTCUSDT, 'Benchmark' / CSPX.L). A picked ticker other than the market's is named 'Benchmark'.
 */
export const useBenchmark = () => {
  const { benchmark_label, benchmark_ticker } = useProfile();
  const picked = useWorkspaceStore((s) => s.benchmarkTicker);
  const ticker = picked ?? benchmark_ticker;
  return {
    ticker,
    label: ticker === benchmark_ticker ? benchmark_label : 'Benchmark',
    defaultTicker: benchmark_ticker,
  };
};

/** Allocation grid as {name: weights} */
export const useAllocationMap = (): Record<string, Weights> => {
  const allocations = useWorkspaceStore((s) => s.allocations);
  return useMemo(
    () => Object.fromEntries(allocations.map((row) => [row.name, row.weights])),
    [allocations]
  );
};

export const CURRENT_WEIGHTS = 'Current Weights';

/** The real portfolio from the account (one request shared by every page) */
export const useHoldings = () =>
  useQuery({
    queryKey: ['account-holdings'],
    queryFn: async () => (await workspaceService.holdings()).data,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

/**
 * Keeps two reference rows in the allocation grid, so they are in the Strategy table and in
 * every list built from the grid (Rebalanced / Buy and Hold series, risk views) without running
 * 'Optimize Portfolio' again:
 * - 'Current Weights': the real portfolio's weights over the loaded universe;
 * - the benchmark ('Benchmark' / 'Bitcoin'): 100% in the benchmark picked in Investment Universe.
 */
export const useSyncReferenceRows = () => {
  const holdings = useHoldings();
  const benchmark = useBenchmark();
  const { benchmark_label } = useProfile();
  const universe = useWorkspaceStore((s) => s.universe);
  const allocations = useWorkspaceStore((s) => s.allocations);
  const setAllocations = useWorkspaceStore((s) => s.setAllocations);
  useEffect(() => {
    if (!universe) return;
    const onUniverse = (weights: Weights) =>
      round4(Object.fromEntries(universe.symbols.map((s) => [s, weights[s] ?? 0])));
    let next = [...allocations];
    const upsert = (name: string, weights: Weights) => {
      const row = { name, weights: onUniverse(weights) };
      next = next.some((r) => r.name === name)
        ? next.map((r) => (r.name === name ? row : r))
        : [...next, row];
    };

    if (holdings.data) {
      const { weights } = currentWeights(holdings.data.weights, universe.symbols);
      if (weights) upsert(CURRENT_WEIGHTS, weights);
    }
    // a previous benchmark's row goes when the benchmark (and maybe its name) changes
    const benchmarkNames = new Set([benchmark_label, 'Benchmark']);
    next = next.filter((r) => !benchmarkNames.has(r.name) || r.name === benchmark.label);
    if (universe.symbols.includes(benchmark.ticker)) {
      upsert(benchmark.label, { [benchmark.ticker]: 1 });
    } else {
      next = next.filter((r) => r.name !== benchmark.label);
    }

    if (JSON.stringify(next) !== JSON.stringify(allocations)) setAllocations(next);
  }, [
    holdings.data,
    universe,
    allocations,
    setAllocations,
    benchmark.ticker,
    benchmark.label,
    benchmark_label,
  ]);
};

/**
 * Allocations offered by the risk views (Risk Contribution, Value at Risk): the allocation
 * grid, then the latest weights of the backtest's optimization (Fund / Core / Overlay, the
 * weights of their last rebalancing) and the real portfolio's Current Weights from the
 * account, when the grid does not have them already.
 */
export const useRiskAllocations = (): Record<string, Weights> => {
  const grid = useAllocationMap();
  const backtest = useWorkspaceStore((s) => s.backtest);
  const universe = useWorkspaceStore((s) => s.universe);
  const holdings = useHoldings();
  return useMemo(() => {
    const allocations: Record<string, Weights> = { ...grid };
    for (const name of ['Fund', 'Core', 'Overlay']) {
      const weights = latestWeights(backtest?.schedules[name]);
      if (weights && !(name in allocations)) allocations[name] = weights;
    }
    if (holdings.data && universe && !(CURRENT_WEIGHTS in allocations)) {
      const { weights } = currentWeights(holdings.data.weights, universe.symbols);
      if (weights) allocations[CURRENT_WEIGHTS] = weights;
    }
    return allocations;
  }, [grid, backtest, holdings.data, universe]);
};

/**
 * Names of the series the backend builds, in its order: Historical Portfolio,
 * Fund / Core / Overlay, 'Rebalanced X' / 'Buy and Hold X' per allocation, the benchmark.
 */
export const useSeriesNames = (includeHistorical: boolean): string[] => {
  const allocations = useWorkspaceStore((s) => s.allocations);
  const backtest = useWorkspaceStore((s) => s.backtest);
  const universe = useWorkspaceStore((s) => s.universe);
  const benchmark = useBenchmark();
  return useMemo(() => {
    const names: string[] = includeHistorical ? [HISTORICAL] : [];
    if (backtest) names.push(...Object.keys(backtest.schedules));
    for (const row of allocations) names.push(`Rebalanced ${row.name}`, `Buy and Hold ${row.name}`);
    if (universe?.symbols.includes(benchmark.ticker)) names.push(benchmark.label);
    return names;
  }, [includeHistorical, allocations, backtest, universe, benchmark.ticker, benchmark.label]);
};

/** Payload of the workspace views for a date range, or null until prices are loaded */
export const useWorkspacePayload = (
  rangeKey: RangeKey,
  frequency: RebalancingFrequency,
  includeHistorical: boolean
): WorkspacePayload | null => {
  const universe = useWorkspaceStore((s) => s.universe);
  const range = useWorkspaceStore((s) => s.ranges[rangeKey]);
  const backtest = useWorkspaceStore((s) => s.backtest);
  const allocations = useAllocationMap();
  const benchmark = useBenchmark();

  return useMemo(() => {
    if (!universe) return null;
    return {
      symbols: universe.symbols,
      benchmark_ticker: benchmark.ticker,
      benchmark_label: benchmark.label,
      history_start: universe.start,
      start_date: range.start < universe.start ? universe.start : range.start,
      end_date: range.end,
      allocations,
      frequency,
      strategies: backtest?.schedules ?? {},
      include_bitcoin: true,
      include_historical: includeHistorical,
    };
  }, [
    universe,
    range,
    backtest,
    allocations,
    frequency,
    includeHistorical,
    benchmark.ticker,
    benchmark.label,
  ]);
};

/** Readable message from an API error (message + detail of the backend's error body) */
export const apiErrorMessage = (error: unknown): string => {
  if (error instanceof AxiosError) {
    const body = error.response?.data;
    if (body?.message) {
      const detail = typeof body.detail === 'string' ? body.detail : '';
      return detail && detail !== body.message ? `${body.message} — ${detail}` : body.message;
    }
    if (Array.isArray(body?.detail)) return JSON.stringify(body.detail);
    return error.message;
  }
  return error instanceof Error ? error.message : 'An unexpected error occurred';
};

/**
 * Button-driven view, like the notebook's 'Refresh' / 'Get ...' buttons: nothing runs
 * until `run()`, results are cached per parameters and kept on screen when the
 * parameters change (`stale` tells they no longer match).
 */
export const useView = <P, T>(
  key: string,
  params: P | null,
  fetcher: (params: P) => Promise<ViewResponse<T>>,
  /** Fetch on its own whenever the parameters change (for quick views) */
  auto = false
) => {
  const query = useQuery({
    queryKey: ['view', key, params],
    queryFn: () => fetcher(params as P),
    enabled: auto && params !== null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 60 * 60 * 1000,
    retry: false,
  });

  return {
    data: query.data?.data,
    warnings: query.data?.warnings ?? [],
    isFetching: query.isFetching,
    error: query.error ? apiErrorMessage(query.error) : null,
    stale: query.isPlaceholderData && !!query.data,
    run: () => {
      if (params) void query.refetch();
    },
  };
};

const isFrame = (value: object): value is Frame =>
  'index' in value && 'columns' in value && 'data' in value && Array.isArray(value.index);

/** Rows of every date-indexed frame of a view within [start, end] (yyyy-MM-dd) */
const sliceFrames = (value: unknown, start: string, end: string): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  if (isFrame(value)) {
    const rows = value.index.flatMap((date, i) => {
      const day = date.slice(0, 10);
      return day >= start && day <= end ? [i] : [];
    });
    return {
      ...value,
      index: rows.map((i) => value.index[i]),
      data: rows.map((i) => value.data[i]),
    };
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sliceFrames(v, start, end)]));
};

/**
 * `useView` for rolling views whose values do not depend on the date range (the
 * first window reaches back before the start date): a range inside the one
 * loaded is a slice of it, without a request. `run()` loads the union of the
 * loaded and the requested ranges, so the loaded range only grows.
 */
export const useRangeView = <P extends { start_date: string; end_date: string }, T>(
  key: string,
  params: P | null,
  fetcher: (params: P) => Promise<ViewResponse<T>>
) => {
  const { range, rest } = useMemo(() => {
    if (!params) return { range: null, rest: null };
    const { start_date, end_date, ...rest } = params;
    return { range: { start: start_date.slice(0, 10), end: end_date.slice(0, 10) }, rest };
  }, [params]);
  const fetchRange = useRef(range);

  const query = useQuery({
    queryKey: ['range-view', key, rest],
    queryFn: async () => {
      const loaded = fetchRange.current as DateRange;
      const response = await fetcher({
        ...(rest as Omit<P, 'start_date' | 'end_date'>),
        start_date: loaded.start,
        end_date: loaded.end,
      } as P);
      return { response, range: loaded };
    },
    enabled: false,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 60 * 60 * 1000,
    retry: false,
  });

  const loaded = query.isPlaceholderData ? undefined : query.data;
  const covered =
    !!loaded && !!range && loaded.range.start <= range.start && loaded.range.end >= range.end;
  const data = useMemo(() => {
    const response = query.data?.response.data;
    if (response === undefined || !covered || !range) return response;
    return sliceFrames(response, range.start, range.end) as T;
  }, [query.data, covered, range]);

  return {
    data,
    warnings: query.data?.response.warnings ?? [],
    isFetching: query.isFetching,
    error: query.error ? apiErrorMessage(query.error) : null,
    stale: !!query.data && !covered,
    run: () => {
      if (!range) return;
      fetchRange.current = loaded
        ? {
            start: loaded.range.start < range.start ? loaded.range.start : range.start,
            end: loaded.range.end > range.end ? loaded.range.end : range.end,
          }
        : range;
      void query.refetch();
    },
  };
};
