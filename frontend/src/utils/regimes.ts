import type { RegimeBands } from '@/types/workspace';

/**
 * Regime of each date (the period that started last on or before it), or null before the
 * first period. `times` are yyyy-MM-dd strings in ascending order.
 */
export const regimesOfDates = (times: string[], bands: RegimeBands): (number | null)[] => {
  const periods = bands.periods;
  let k = -1;
  return times.map((time) => {
    while (k + 1 < periods.length && periods[k + 1].start <= time) k += 1;
    return k < 0 ? null : periods[k].regime;
  });
};
