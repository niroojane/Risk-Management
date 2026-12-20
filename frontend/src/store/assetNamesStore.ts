import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { profileService } from '@/services/profileService';

/**
 * Looks like a ticker ('BTCUSDT', 'CSPX.L', '^GSPC', 'BZ=F'): no spaces or lowercase, so
 * row / series labels such as 'Total' or 'Rebalanced Fund' are never looked up.
 */
const TICKER = /^(?=.*[A-Z])[A-Z0-9^][A-Z0-9.^=-]{1,19}$/; // a letter: dates aren't tickers

const BATCH_DELAY_MS = 50;

interface AssetNamesState {
  /** ticker -> full name; null once looked up without a name (kept for this session only) */
  names: Record<string, string | null>;
  /** Look up the tickers among `labels` not known yet, in one batched request */
  request: (labels: string[]) => void;
}

const queued = new Set<string>();
const inFlight = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Full names of the tickers shown in tables and legends, kept in this browser */
export const useAssetNamesStore = create<AssetNamesState>()(
  persist(
    (set, get) => ({
      names: {},
      request: (labels) => {
        const known = get().names;
        labels
          .filter((l) => TICKER.test(l) && !(l in known) && !inFlight.has(l))
          .forEach((l) => queued.add(l));
        if (queued.size === 0 || timer) return;
        timer = setTimeout(async () => {
          timer = null;
          const tickers = [...queued];
          queued.clear();
          tickers.forEach((t) => inFlight.add(t));
          try {
            const found = await profileService.names(tickers);
            set((state) => ({ names: { ...state.names, ...found } }));
          } catch {
            // no names: the tickers are shown alone, and asked again on the next page
          } finally {
            tickers.forEach((t) => inFlight.delete(t));
          }
        }, BATCH_DELAY_MS);
      },
    }),
    {
      name: 'risk-management-asset-names',
      // only names found: a ticker Yahoo didn't know today is asked again next session
      partialize: (state) => ({
        names: Object.fromEntries(Object.entries(state.names).filter(([, v]) => v !== null)),
      }),
    }
  )
);
