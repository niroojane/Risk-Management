import type { Schedule, Weights } from '@/types/workspace';

export const round4 = (weights: Weights): Weights =>
  Object.fromEntries(Object.entries(weights).map(([s, w]) => [s, Math.round(w * 1e4) / 1e4]));

/**
 * The real portfolio's weights rescaled to 100% over the held assets the universe has prices
 * for (cash and the assets without a price are left out), and the held assets left out.
 * `weights` is null when none of them has a price.
 */
export const currentWeights = (
  held: Weights,
  symbols: string[]
): { weights: Weights | null; missing: string[] } => {
  const positive = Object.entries(held).filter(([, w]) => w > 0);
  const priced = positive.filter(([t]) => symbols.includes(t));
  const total = priced.reduce((sum, [, w]) => sum + w, 0);
  return {
    weights: total > 0 ? round4(Object.fromEntries(priced.map(([t, w]) => [t, w / total]))) : null,
    missing: positive.filter(([t]) => !symbols.includes(t)).map(([t]) => t),
  };
};

/** Weights of the last rebalancing date of a schedule ({date: weights}), or null when empty */
export const latestWeights = (schedule: Schedule | undefined): Weights | null => {
  const dates = Object.keys(schedule ?? {}).sort();
  return dates.length ? (schedule as Schedule)[dates[dates.length - 1]] : null;
};
