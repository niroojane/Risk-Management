/** A pandas DataFrame in the backend's split layout */
export type Cell = number | string | null;

export interface Frame {
  index: string[];
  columns: string[];
  data: Cell[][];
}

export interface ViewResponse<T> {
  success: boolean;
  data: T;
  warnings?: string[];
  message?: string;
}

export type Weights = Record<string, number>;
/** {date: {symbol: weight}} */
export type Schedule = Record<string, Weights>;

export type ConstraintSign = '=' | '>=' | '<=';
export type RebalancingFrequency = 'Weekly' | 'Monthly' | 'Quarterly' | 'Yearly';
export type Objective =
  | 'minimum_variance'
  | 'sharpe_ratio'
  | 'risk_parity'
  | 'maximum_diversification'
  | 'eigenportfolio'
  | 'tracking_error'
  | 'information_ratio';
/** A scenario of the HMM Regime App used as a strategy (multi-asset profile) */
export type RegimeStrategy = `regime:${string}`;
/** Strategy of the rolling backtest: an optimization objective or a regime scenario */
export type StrategyKey = Objective | RegimeStrategy;
export type RiskType = 'beta' | 'volatility' | 'tracking_error' | 'information_ratio';
export type VaRMethod =
  | 'multivariate'
  | 'gaussian_copula'
  | 't_copula'
  | 'gumbel_copula'
  | 'monte_carlo';

export interface WeightConstraint {
  asset: string;
  sign: ConstraintSign;
  limit: number;
}

export interface RiskConstraintRow {
  risk: RiskType;
  sign: ConstraintSign;
  limit: number;
}

export interface OverlayRow {
  objective: StrategyKey;
  limit: number;
}

export interface RegimeScenario {
  key: RegimeStrategy;
  /** 'Regime · <scenario>' */
  label: string;
  description: string;
}

export interface AnalyticsPayload {
  symbols: string[];
  start_date: string;
  end_date: string;
  /** Benchmark picked in Investment Universe (the profile's when left out) */
  benchmark_ticker?: string;
  benchmark_label?: string;
}

export interface WorkspacePayload extends AnalyticsPayload {
  history_start: string;
  allocations: Record<string, Weights>;
  frequency: RebalancingFrequency;
  strategies: Record<string, Schedule>;
  include_bitcoin: boolean;
  include_historical: boolean;
}

// ---------------------------------------------------------------- view results

export interface BacktestResult {
  schedules: Record<string, Schedule>;
  tables: Record<string, Frame>;
  model: Weights;
  /** Fund units held since the last rebalancing, and the last prices valuing them */
  model_units: Weights;
  model_prices: Weights;
  metrics: Frame;
  symbols: string[];
}

export interface PerformanceView {
  levels: Frame;
  drawdown: Frame;
  rolling_volatility: Frame;
  returns_table: Frame;
  risk_table: Frame;
  frontier: { indicators: Frame; frontier: Frame; constrained: Frame | null } | null;
}

export interface CalendarView {
  returns: Frame;
  volatility: Frame;
  tracking_error: Frame;
  sharpe_ratio: Frame;
}

export interface ReturnAnalysisView {
  contribution: Frame;
  benchmark_contribution: Frame;
  active_contribution: Frame;
  drawdown: Frame;
}

export interface BetaView {
  asset_beta: Frame;
  weights: Frame;
  portfolio_beta: Frame;
  beta_contribution: Frame;
}

export interface PnLAnalysisView {
  positions: Frame;
  cumulative_contribution: Frame;
  daily_pnl: Frame;
  cumulative_return: Frame;
  history_start: string;
}

export interface RiskContributionView {
  contribution: Frame;
  excess: Frame;
  ex_ante: Frame;
}

export interface DecompositionView {
  vol_contribution: Frame;
  correlation_contribution: Frame;
  idiosyncratic_contribution: Frame;
}

/** Every series is decomposed, so switching the fund needs no request */
export interface RiskTrajectoryView {
  volatility: Frame;
  decomposition: Record<string, DecompositionView>;
}

export interface TrackingErrorView {
  tracking_error: Frame;
  decomposition: Record<string, DecompositionView>;
}

export interface VaRHistoryView {
  var: Frame;
  cvar: Frame;
  /** Per-asset VaR / CVaR of every series ('Portfolio' = total) */
  contributions: Record<string, { var: Frame; cvar: Frame }>;
}

export interface StressPreview {
  moments: Frame;
  correlation: Frame;
  stressed_correlation: Frame;
}

export interface VaRMethodResult {
  var: number | null;
  cvar: number | null;
  var_contribution?: Record<string, number | null> | null;
  cvar_contribution?: Record<string, number | null> | null;
  histogram?: { counts: number[]; bin_edges: number[] } | null;
}

export type VaRResult = Record<string, { methods: Record<string, VaRMethodResult> }>;

export interface PCAView {
  components: string[];
  component: string;
  variance_explained: Frame;
  eigen_weights: Frame;
  eigen_index: Frame;
  similarity: Frame;
}

export interface CorrelationView {
  rolling_correlation: Frame;
  rolling_mean_returns: Frame;
  first_component: Frame;
  matrix: Frame;
  /** Daily returns of the pair over the date range (asset 1, asset 2) */
  pair_returns: Frame;
  /** One row: Beta, Alpha (annualized), R², Correlation, Observations of asset 2 on asset 1 */
  regression: Frame;
  /** Both assets' performance, base 100 */
  cumulative_performance: Frame;
  /** Rolling Beta and R² of asset 2 on asset 1 */
  rolling_regression: Frame;
  /** The assets in the order of a hierarchical clustering of the matrix */
  cluster_order: string[];
  /** With an HMM scenario: the matrix of each regime ('All Days' first) and a summary per regime */
  conditional: { summary: Frame; matrices: Record<string, Frame> } | null;
}

/** Periods of each regime of an HMM scenario (index: start; columns End, Regime) */
export interface RegimeView {
  periods: Frame;
  n_states: number;
  order_by: string;
}

/** Regimes shaded behind the date-indexed charts */
export interface RegimeBands {
  periods: { start: string; end: string; regime: number }[];
  /** One colour per regime, regime 0 first */
  colors: string[];
}

export interface MarketDriversView {
  performance: Frame;
  drivers: Frame;
  correlation_contribution: Frame;
  vol_contribution: Frame;
  idiosyncratic_contribution: Frame;
  weights: Frame;
}

export interface HoldingsView {
  holdings: Frame;
  /** Held assets, cash / stablecoins excluded */
  tickers: string[];
  /** Current weights of `tickers` */
  weights: Weights;
  base_currency?: string;
}

export interface UploadResult {
  files: Record<string, string>;
  /** What 'Update Files' added (multi-asset) */
  messages: string[];
}

export interface PositioningView {
  positioning: Frame;
  holdings: Frame;
}

export interface AccountPnLView {
  pnl: Frame;
  trades: Frame;
}

export interface OptimizeResult {
  allocations: Record<string, Weights>;
  metrics: Record<string, Record<string, number | null>>;
  warnings: string[];
}
