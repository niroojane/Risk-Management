import { SelectField } from '@/components/ui';
import { apiErrorMessage } from '@/hooks/useWorkspace';
import type { MarketRegime } from '@/hooks/useMarketRegime';

const NONE = '';

/** Toolbar field: the HMM scenario whose regimes shade the charts (multi-asset profile only) */
export const RegimeField = ({ regime }: { regime: MarketRegime }) => {
  if (!regime.available) return null;
  return (
    <SelectField
      label="HMM Regimes"
      value={regime.key}
      options={[
        { value: NONE, label: 'None' },
        ...regime.scenarios.map((s) => ({ value: s.key as string, label: s.label })),
      ]}
      onChange={regime.setKey}
    />
  );
};

/** Colour of each regime, and the fit's progress or error */
export const RegimeLegend = ({ regime }: { regime: MarketRegime }) => {
  if (!regime.key) return null;
  if (regime.loading) {
    return (
      <p className="text-xs text-muted-foreground">
        Fitting the HMM regimes (a few minutes the first time)…
      </p>
    );
  }
  if (regime.error) {
    return <p className="text-xs text-destructive">{apiErrorMessage(regime.error)}</p>;
  }
  if (!regime.bands) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <span>HMM regimes{regime.orderBy ? `, by ${regime.orderBy.toLowerCase()}` : ''}:</span>
      {regime.bands.colors.map((color, k) => (
        <span key={k} className="flex items-center gap-1">
          <span className="inline-block size-2.5 rounded-sm" style={{ background: color }} />R{k}
        </span>
      ))}
    </div>
  );
};
