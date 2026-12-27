"""Reference allocations shared by the notebooks and the backend (src/Allocations.py)"""
import numpy as np
import pandas as pd
import pytest

from src.Allocations import (CURRENT_WEIGHTS, benchmark_name, benchmark_names, current_weight_row,
                             latest_weights, optimization_columns, risk_allocations,
                             series_allocations, with_reference_rows)
from src.Backtest import run_backtest

COLUMNS = ['CSPX.L', 'EQQQ.L', '^GSPC']


def test_benchmark_name():
    assert benchmark_name('BTCUSDT', 'BTCUSDT', 'Bitcoin') == 'Bitcoin'
    assert benchmark_name('ETHUSDT', 'BTCUSDT', 'Bitcoin') == 'Benchmark'
    assert benchmark_names('Bitcoin') == {'Bitcoin', 'Benchmark'}


def test_optimization_columns_keep_the_picked_tickers():
    assert optimization_columns(['CSPX.L', 'EQQQ.L'], COLUMNS) == ['CSPX.L', 'EQQQ.L']
    # fewer than two picked assets with prices: every loaded asset
    assert optimization_columns(['CSPX.L'], COLUMNS) == COLUMNS


def test_current_weights_are_rescaled_over_the_priced_assets():
    held = pd.Series({'^GSPC': 0.6, 'CSPX.L': 0.2, 'UNPRICED': 0.2})
    row = current_weight_row(held, COLUMNS)
    assert row.to_dict() == {'CSPX.L': 0.25, 'EQQQ.L': 0.0, '^GSPC': 0.75}
    assert current_weight_row(pd.Series({'UNPRICED': 1.0}), COLUMNS) is None
    assert current_weight_row(None, COLUMNS) is None


def test_latest_weights():
    schedule = pd.DataFrame({'A': [0.2, 0.7], 'B': [0.8, 0.3]},
                            index=pd.to_datetime(['2024-02-29', '2024-01-31']))
    assert latest_weights(schedule).to_dict() == {'A': 0.2, 'B': 0.8}
    assert latest_weights(None) is None


class TestReferenceRows:
    held = pd.Series({'^GSPC': 1.0})

    def test_rows_added_to_an_empty_grid(self):
        grid = with_reference_rows(pd.DataFrame(), COLUMNS, self.held, ('Benchmark', 'CSPX.L'))
        assert list(grid.index) == [CURRENT_WEIGHTS, 'Benchmark']
        assert grid.loc['Benchmark'].to_dict() == {'CSPX.L': 1.0, 'EQQQ.L': 0.0, '^GSPC': 0.0}

    def test_grid_follows_the_universe_and_keeps_its_rows(self):
        grid = pd.DataFrame([[0.5, 0.5]], columns=['CSPX.L', 'EQQQ.L'], index=['Min Variance'])
        grid = with_reference_rows(grid, COLUMNS, self.held, ('Benchmark', '^GSPC'))
        assert list(grid.columns) == COLUMNS
        assert grid.loc['Min Variance', '^GSPC'] == 0.0
        assert grid.loc[CURRENT_WEIGHTS, '^GSPC'] == 1.0

    def test_previous_benchmark_row_goes(self):
        grid = with_reference_rows(pd.DataFrame(), ['BTCUSDT', 'ETHUSDT'], None, ('Bitcoin', 'BTCUSDT'))
        grid = with_reference_rows(grid, ['BTCUSDT', 'ETHUSDT'], None, ('Benchmark', 'ETHUSDT'),
                                   old_benchmarks=benchmark_names('Bitcoin'))
        assert 'Bitcoin' not in grid.index
        assert grid.loc['Benchmark'].to_dict() == {'BTCUSDT': 0.0, 'ETHUSDT': 1.0}

    def test_unloaded_benchmark_has_no_row(self):
        grid = with_reference_rows(pd.DataFrame(), COLUMNS, None, ('Benchmark', 'IWDA.L'))
        assert 'Benchmark' not in grid.index


def test_risk_allocations_add_schedules_and_current_weights_once():
    grid = pd.DataFrame([[1.0, 0.0, 0.0]], columns=COLUMNS, index=['Model'])
    latest = {'Fund': pd.Series({'CSPX.L': 0.4, 'EQQQ.L': 0.6}), 'Overlay': None}
    allocations = risk_allocations(grid, latest, pd.Series({'^GSPC': 1.0}))
    assert list(allocations.index) == ['Model', 'Fund', CURRENT_WEIGHTS]
    assert allocations.loc['Fund', '^GSPC'] == 0.0
    # a grid row of the same name wins
    grid.loc['Fund'] = [1.0, 0.0, 0.0]
    assert risk_allocations(grid, latest).loc['Fund', 'CSPX.L'] == 1.0


def test_series_allocations_skip_the_benchmark_row():
    grid = pd.DataFrame(index=['Min Variance', CURRENT_WEIGHTS, 'Benchmark'])
    assert series_allocations(grid, 'Benchmark') == ['Min Variance', CURRENT_WEIGHTS]


def test_backtest_takes_the_benchmark_prices_apart():
    """A benchmark outside the optimized assets still gets its series in the backtest tables"""
    rng = np.random.default_rng(1)
    index = pd.bdate_range('2022-01-03', periods=400)
    prices = pd.DataFrame(100 * np.exp(np.cumsum(rng.normal(0.0003, 0.01, (400, 3)), axis=0)),
                          index=index, columns=['A', 'B', 'C'])
    bench = pd.Series(100 * np.exp(np.cumsum(rng.normal(0.0002, 0.01, 400))), index=index)
    result = run_backtest(prices, 'minimum_variance', frequency='Quarterly',
                          benchmark=('Benchmark', 'IDX'), benchmark_prices=bench)
    assert 'Benchmark' in result['values'].columns
    assert result['values']['Benchmark'].iloc[-1] == pytest.approx(bench.iloc[-1])
    assert set(result['schedules']['Fund'].columns) == {'A', 'B', 'C'}
