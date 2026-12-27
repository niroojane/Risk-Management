"""Reference allocations shared by the notebooks and the web app backend.

The allocation grid holds what the user or 'Optimize Portfolio' put there. Next to it, the
apps offer a few reference allocations built here, so every app builds them the same way:
- 'Current Weights': the real portfolio rescaled to 100% over the loaded assets;
- the benchmark row: 100% in the benchmark picked in Investment Universe;
- the latest weights of the backtest's schedules (Fund / Core / Overlay).
"""
from typing import Dict, Iterable, Optional, Sequence, Tuple

import pandas as pd

CURRENT_WEIGHTS = 'Current Weights'
# name of a benchmark other than the market's own (whose name is 'Bitcoin' / 'Benchmark')
PICKED_BENCHMARK_LABEL = 'Benchmark'
SCHEDULE_NAMES = ('Fund', 'Core', 'Overlay')


def benchmark_name(ticker: str, default_ticker: str, default_label: str) -> str:
    """Name of the benchmark series: the market's own name for its default ticker, else 'Benchmark'"""
    return default_label if ticker == default_ticker else PICKED_BENCHMARK_LABEL


def benchmark_names(default_label: str) -> set:
    """Every name a benchmark row can have, to drop the row of a previous benchmark"""
    return {default_label, PICKED_BENCHMARK_LABEL}


def optimization_columns(picked: Iterable[str], columns: Sequence[str]) -> list:
    """Assets of 'Optimize Portfolio' and 'Get Results': the picked tickers that have prices (the
    held assets and the benchmark only join the universe for the P&L and the risk views), or every
    loaded asset when fewer than two picked ones have prices."""
    picked = set(picked)
    kept = [c for c in columns if c in picked]
    return kept if len(kept) >= 2 else list(columns)


def current_weight_row(weights: Optional[pd.Series], columns: Sequence[str]) -> Optional[pd.Series]:
    """The real portfolio's weights rescaled to 100% over the assets of `columns` (cash and assets
    without prices left out), on `columns`; None when no held asset has a price."""
    if weights is None or len(weights) == 0:
        return None
    weights = pd.to_numeric(weights, errors='coerce').fillna(0.0)
    priced = weights[(weights > 0) & weights.index.isin(columns)]
    if priced.sum() <= 0:
        return None
    return (priced / priced.sum()).reindex(columns).fillna(0.0).round(4)


def latest_weights(schedule: Optional[pd.DataFrame]) -> Optional[pd.Series]:
    """Weights of the last rebalancing date of a schedule (index = dates)"""
    if schedule is None or schedule.empty:
        return None
    return schedule.sort_index().iloc[-1]


def with_reference_rows(grid: Optional[pd.DataFrame], columns: Sequence[str],
                        current_weights: Optional[pd.Series] = None,
                        benchmark: Optional[Tuple[str, str]] = None,
                        old_benchmarks: Iterable[str] = ()) -> pd.DataFrame:
    """The allocation grid on `columns` with its reference rows up to date: 'Current Weights'
    (when a held asset has a price) and the benchmark row, `benchmark` = (name, ticker), 100% in
    the ticker when it is loaded. Rows named in `old_benchmarks` (a previous benchmark's) go."""
    grid = pd.DataFrame(grid).copy() if grid is not None and not pd.DataFrame(grid).empty \
        else pd.DataFrame(columns=list(columns), dtype=float)
    # the grid's assets follow the loaded universe (a held asset just loaded gets a column)
    grid = grid.reindex(columns=list(columns), fill_value=0.0)

    row = current_weight_row(current_weights, grid.columns)
    if row is not None:
        grid.loc[CURRENT_WEIGHTS] = row
    if benchmark is not None:
        label, ticker = benchmark
        grid = grid.drop(index=[n for n in set(old_benchmarks) - {label} if n in grid.index])
        if ticker in grid.columns:
            grid.loc[label] = (grid.columns == ticker).astype(float)
        else:
            grid = grid.drop(index=label, errors='ignore')
    return grid


def risk_allocations(grid: Optional[pd.DataFrame], latest: Optional[Dict[str, pd.Series]] = None,
                     current_weights: Optional[pd.Series] = None) -> pd.DataFrame:
    """Allocations of the risk views (Risk Contribution, Ex Ante, Value at Risk): the grid, then the
    latest weights of the backtest's schedules and the Current Weights when the grid has no row of
    that name."""
    if grid is None or pd.DataFrame(grid).empty:
        return pd.DataFrame(grid)
    allocations = pd.DataFrame(grid).copy()
    for name, weights in (latest or {}).items():
        if weights is not None and name not in allocations.index:
            allocations.loc[name] = weights.reindex(allocations.columns).fillna(0.0).round(4)
    if CURRENT_WEIGHTS not in allocations.index:
        row = current_weight_row(current_weights, allocations.columns)
        if row is not None:
            allocations.loc[CURRENT_WEIGHTS] = row
    return allocations


def series_allocations(grid: Optional[pd.DataFrame], benchmark_label: str) -> list:
    """Grid rows that get 'Rebalanced X' / 'Buy and Hold X' series: all but the benchmark row,
    whose series would repeat the benchmark's own"""
    if grid is None:
        return []
    return [name for name in pd.DataFrame(grid).index if name != benchmark_label]
