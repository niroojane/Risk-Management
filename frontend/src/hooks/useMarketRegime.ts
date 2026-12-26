import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useProfile } from '@/hooks/useProfile';
import { workspaceService } from '@/services/workspaceService';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type { RegimeBands } from '@/types/workspace';

/** Display key of the scenario whose regimes shade the Market Risk charts ('' = none) */
const REGIME_KEY = 'market-regime';

/** Regime colours, green (regime 0, the calmest) to red, spread over the number of regimes */
const REGIME_COLORS = ['#16a34a', '#84cc16', '#eab308', '#f97316', '#dc2626', '#7f1d1d'];

export const regimeColors = (states: number): string[] => {
  if (states <= 1) return REGIME_COLORS.slice(0, 1);
  const last = REGIME_COLORS.length - 1;
  return Array.from(
    { length: states },
    (_, k) => REGIME_COLORS[Math.round((k * last) / (states - 1))]
  );
};

/**
 * HMM scenario picked to shade the Market Risk charts (shared by its sub-tabs), and its
 * regime periods. Only in the multi-asset profile. The first fit of a scenario takes a
 * few minutes on the backend, then it is cached there.
 */
export const useMarketRegime = () => {
  const { regime_strategies: available } = useProfile();
  const stored = useWorkspaceStore((s) => s.displayModes[REGIME_KEY]) ?? '';
  const setDisplayMode = useWorkspaceStore((s) => s.setDisplayMode);
  const key = available ? stored : '';

  const scenarios = useQuery({
    queryKey: ['regime-scenarios'],
    queryFn: workspaceService.regimeScenarios,
    enabled: available,
    // read again on each visit: a scenario saved in the HMM Regime App shows up without a reload
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const periods = useQuery({
    queryKey: ['market-regimes', key],
    queryFn: async () => (await workspaceService.regimes({ regime: key })).data,
    enabled: Boolean(key),
    staleTime: Infinity,
    retry: false,
  });

  const bands = useMemo<RegimeBands | null>(() => {
    const view = key ? periods.data : undefined;
    if (!view) return null;
    const end = view.periods.columns.indexOf('End');
    const regime = view.periods.columns.indexOf('Regime');
    return {
      colors: regimeColors(view.n_states),
      periods: view.periods.index.map((start, i) => ({
        start,
        end: String(view.periods.data[i][end]).slice(0, 10),
        regime: Number(view.periods.data[i][regime]),
      })),
    };
  }, [key, periods.data]);

  return {
    available,
    key,
    setKey: (value: string) => setDisplayMode(REGIME_KEY, value),
    scenarios: scenarios.data ?? [],
    bands,
    /** How the regimes are numbered, e.g. 'Volatility (low → high)' */
    orderBy: key ? periods.data?.order_by : undefined,
    loading: Boolean(key) && periods.isFetching,
    error: key ? periods.error : null,
  };
};

export type MarketRegime = ReturnType<typeof useMarketRegime>;
