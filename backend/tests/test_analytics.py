"""Tests for the analytics library (app.services.analytics)"""
import numpy as np
import pandas as pd
import pytest

from app.common import frame_to_dict, series_to_dict, to_json_value
from src import Account as account
from src import PnL_Computation as pnl
from src.RiskMetrics import (
    RiskAnalysis,
    first_pca_over_time,
    get_correlation_contribution,
    get_ex_ante_vol,
    get_ex_ante_vol_decomposition,
)
from src import PortfolioAnalytics as analytics
from src.Rebalancing import get_rebalancing_dates, rebalanced_portfolio

SYMBOLS = ["BTCUSDT", "ETHUSDT", "BNBUSDT"]


@pytest.fixture
def prices():
    """Two years of correlated daily prices"""
    rng = np.random.default_rng(7)
    dates = pd.date_range("2023-01-01", "2024-12-31", freq="D")
    cov = np.array([[4, 3, 2], [3, 6, 2], [2, 2, 5]]) * 1e-4
    rets = rng.multivariate_normal([0.001, 0.0012, 0.0008], cov, len(dates))
    return pd.DataFrame(100 * np.exp(np.cumsum(rets, axis=0)), index=dates, columns=SYMBOLS)


@pytest.fixture
def returns(prices):
    return analytics.to_returns(prices)


@pytest.fixture
def allocations():
    return analytics.allocation_frame(
        {"Fund": {"BTCUSDT": 0.5, "ETHUSDT": 0.3, "BNBUSDT": 0.2}, "Bitcoin": {"BTCUSDT": 1.0}}, SYMBOLS
    )


class TestOptimization:
    @pytest.mark.parametrize("objective", analytics.ABSOLUTE_OBJECTIVES)
    def test_weights_are_long_only_and_fully_invested(self, returns, objective):
        weights = RiskAnalysis(returns).optimize(objective)
        assert weights.min() >= 0
        assert weights.sum() == pytest.approx(1.0)

    def test_minimum_variance_beats_equal_weight(self, returns):
        portfolio = RiskAnalysis(returns)
        min_var = portfolio.optimize("minimum_variance")
        assert portfolio.variance(min_var) <= portfolio.variance(np.full(3, 1 / 3)) + 1e-9

    def test_weight_constraints_hold(self, returns):
        constraints = analytics.build_constraints(returns, [("All", "≤", 0.5), ("BNBUSDT", "≥", 0.2)])
        allocations, _ = analytics.optimize_allocations(returns, ["sharpe_ratio"], constraints)
        weights = allocations.loc["sharpe_ratio"]
        assert weights.max() <= 0.5 + 1e-6
        assert weights["BNBUSDT"] >= 0.2 - 1e-6

    def test_relative_objective_needs_benchmark(self, returns):
        with pytest.raises(ValueError, match="benchmark"):
            analytics.optimize_allocations(returns, ["tracking_error"])

    def test_tracking_error_objective_replicates_benchmark(self, returns):
        bench = pd.Series({"BTCUSDT": 0.6, "ETHUSDT": 0.4, "BNBUSDT": 0.0})
        allocations, _ = analytics.optimize_allocations(returns, ["tracking_error"], bench_weights=bench)
        np.testing.assert_allclose(allocations.loc["tracking_error"].to_numpy(), bench.to_numpy(), atol=1e-3)

    def test_equal_weight_is_added(self, returns):
        allocations, _ = analytics.optimize_allocations(returns, ["minimum_variance"])
        np.testing.assert_allclose(allocations.loc["equal_weight"].to_numpy(), np.full(3, 1 / 3))


class TestRebalancing:
    def test_rebalancing_dates_exclude_last_day(self, prices):
        dates = get_rebalancing_dates(prices, "Monthly")
        assert dates[0] == prices.index[0]
        assert prices.index[-1] not in dates

    def test_rebalanced_weights_reset_after_rebalance(self, prices):
        weights = np.array([0.5, 0.3, 0.2])
        values = rebalanced_portfolio(prices, weights, frequency="Monthly")
        # the day after a month end, holdings are back to the target weights (at the previous close)
        day = pd.Timestamp("2023-02-01")
        quantities = values.loc[day] / prices.loc[day]
        prev_value = (quantities * prices.loc[pd.Timestamp("2023-01-31")])
        np.testing.assert_allclose((prev_value / prev_value.sum()).to_numpy(), weights)

class TestRisk:
    def test_vol_decomposition_sums_to_volatility(self, returns):
        weights = np.array([0.5, 0.3, 0.2])
        portfolio = RiskAnalysis(returns)
        contrib = portfolio.var_contrib(weights)[0]
        assert contrib["Vol Contribution"].sum() == pytest.approx(portfolio.variance(weights))

    def test_rolling_decomposition_matches_each_window(self, returns):
        """The cumulative-sum engine gives var_contrib / variance of every window"""
        returns = returns.iloc[:200].copy()
        returns.iloc[:30, 2] = np.nan  # listed later: pairwise covariance like DataFrame.cov
        returns.iloc[[70, 95], 1] = np.nan
        weights = pd.DataFrame(0.0, index=returns.index, columns=SYMBOLS)
        weights.iloc[:100] = [0.5, 0.3, 0.2]
        weights.iloc[100:] = [0.0, 0.6, 0.4]  # an asset leaves the portfolio
        window = 60
        decomposition = get_ex_ante_vol_decomposition(weights, returns, window)
        vol = get_ex_ante_vol(weights, returns, window).iloc[:, 0]

        for end in (window - 1, 99, 100, 150, 199):
            date = returns.index[end]
            held = weights.loc[date][weights.loc[date] != 0]
            portfolio = RiskAnalysis(returns.iloc[end - window + 1:end + 1][held.index])
            expected = portfolio.var_contrib(held)[0]
            assert vol[date] == pytest.approx(portfolio.variance(held))
            for key, column in [("vol_contribution", "Vol Contribution"),
                                ("correlation_contribution", "Correlation"),
                                ("idiosyncratic_contribution", "Idiosyncratic Risk")]:
                row = decomposition[key].loc[date]
                np.testing.assert_allclose(row[held.index], expected[column])
                assert row.drop(held.index).iloc[:-1].isna().all()  # not held: no contribution
        assert decomposition["vol_contribution"]["Total Vol"].to_numpy() == pytest.approx(vol.to_numpy())
        assert get_correlation_contribution(weights, returns, window).equals(
            decomposition["correlation_contribution"])

    def test_first_pca_over_time_matches_each_window(self, returns):
        returns = returns.iloc[:150].copy()
        returns.iloc[[10, 40], 0] = np.nan
        window = 50
        explained = first_pca_over_time(returns, window)[0]
        assert list(explained.index) == list(returns.index[window - 1:])
        for end in (window - 1, 60, 149):
            eigenvalues = np.linalg.eigvalsh(returns.iloc[end - window + 1:end + 1].cov())
            assert explained.iloc[end - window + 1] == pytest.approx(eigenvalues[-1] / eigenvalues.sum())

    def test_value_at_risk_methods(self, prices, returns, allocations):
        np.random.seed(0)
        result = analytics.value_at_risk(prices, returns, allocations, iterations=2000, backtest_window=60)
        fund = result["Fund"]
        assert set(fund["methods"]) == {"historical", "parametric", *analytics.SIMULATION_METHODS}
        for method, values in fund["methods"].items():
            assert values["var"] < 0, method
            assert values["cvar"] <= values["var"], method
        # the per-asset contributions of a simulated VaR scenario add up to it
        mv = fund["methods"]["multivariate"]
        assert mv["var_contribution"].sum() == pytest.approx(mv["var"])
        assert sum(mv["histogram"]["counts"]) == 2000
        assert list(fund["backtest"]["kupiec"].index) == ["Proportion of failure", "Kupiec Stat", "P-value"]

    def test_value_at_risk_accepts_stress_grid(self, prices, returns, allocations):
        grid = np.eye(3) * 1.5
        grid[1, 0] = 0.2
        result = analytics.value_at_risk(prices, returns, allocations, iterations=500,
                                         stress_factor=grid.tolist(), methods=["gaussian_copula", "gumbel_copula"])
        assert set(result["Fund"]["methods"]) == {"historical", "parametric", "gaussian_copula", "gumbel_copula"}

class TestUniverse:
    def test_asset_metrics_columns(self, prices):
        metrics = analytics.asset_metrics(prices)
        assert list(metrics.index) == SYMBOLS
        assert (metrics["max_drawdown"] <= 0).all()


class TestPnL:
    def test_weighted_average_book_cost_and_realized_pnl(self):
        trades = pd.DataFrame({
            "Date(UTC)": pd.to_datetime(["2024-01-01", "2024-01-02", "2024-01-03"]),
            "Market": ["BTCUSDT", "BTCUSDT", "BTCUSDT"],
            "Type": ["BUY", "BUY", "SELL"],
            "Amount": [1.0, 1.0, 1.0],
            "Price in USDT": [100.0, 200.0, 300.0],
            "Total in USDT": [100.0, 200.0, 300.0],
            "Pair Price": [1.0, 1.0, 1.0],
        })
        book_cost = pnl.get_book_cost(trades)
        assert book_cost["BTCUSDT"].iloc[-1] == pytest.approx(150.0)
        realized, _ = pnl.get_pnl(book_cost, trades)
        assert realized.loc["BTCUSDT", "Realized PnL"] == pytest.approx(150.0)

    def test_realized_pnl_of_a_full_close_uses_the_cost_before_the_sell(self):
        trades = pd.DataFrame({
            "Date(UTC)": pd.to_datetime(["2024-01-01", "2024-01-02"]),
            "Market": ["XLMUSDT", "XLMUSDT"],
            "Type": ["BUY", "SELL"],
            "Amount": [10.0, 10.0],
            "Price in USDT": [2.0, 1.5],
            "Total in USDT": [20.0, 15.0],
            "Pair Price": [1.0, 1.0],
        })
        book_cost = pnl.get_book_cost(trades)
        assert book_cost["XLMUSDT"].iloc[-1] == 0  # position closed
        realized, _ = pnl.get_pnl(book_cost, trades)
        assert realized.loc["XLMUSDT", "Realized PnL"] == pytest.approx(-5.0)


class TestPnLHistory:
    """The P&L history moves with the portfolio value, apart from deposits / withdrawals"""

    @staticmethod
    def _trades():
        # Paris time: 2024-07-02 01:30 is 2024-07-01 23:30 UTC, in the 2024-07-01 snapshot
        return account.trades_in_usdt(pd.DataFrame({
            "Date(UTC)": ["2024-06-30 12:00", "2024-07-02 01:30"],
            "Market": ["BTCUSDT", "BTCUSDT"],
            "Type": ["BUY", "SELL"],
            "Price": [100.0, 130.0],
            "Amount": [2.0, 1.0],
            "Pair Price": [1.0, 1.0],
            "Fee": [0.01, 0.5],
            "Fee Coin": ["BTC", "USDT"],
        }))

    def test_trade_days_are_utc_snapshot_days(self):
        days = account.trade_days(["2024-07-02 01:30", "2024-01-02 01:30", "2024-07-02 03:00"])
        assert list(days.strftime("%Y-%m-%d")) == ["2024-07-01", "2024-01-02", "2024-07-02"]

    def test_change_of_the_total_matches_the_change_of_value(self):
        trades = self._trades()
        days = pd.date_range("2024-06-30", "2024-07-03")
        # 2 BTC bought (0.01 paid as fee), 1 sold on 07-01 (UTC); the proceeds stay in USDT
        quantities = pd.DataFrame({"BTCUSDT": [1.99, 0.99, 0.99, 0.99],
                                   "USDTUSDT": [0.0, 129.5, 129.5, 129.5]}, index=days)
        prices = pd.DataFrame({"BTCUSDT": [100.0, 130.0, 120.0, 140.0], "USDTUSDT": 1.0}, index=days)
        book_cost, _ = account.book_cost_and_pnl(trades)
        history, daily = account.pnl_history(quantities, book_cost, prices, trades)

        value = (quantities * prices).sum(axis=1)
        np.testing.assert_allclose(daily.iloc[1:], value.diff().iloc[1:], atol=1e-9)
        # lifetime P&L: value now - cash put in (200 for the BTC)
        assert history["Total"].iloc[-1] == pytest.approx(value.iloc[-1] - 200.0)

    def test_a_rebrand_is_a_swap_without_pnl(self):
        # 100 OM bought at 1.0, swapped 1:4 for MANTRA, one day in transit (no units, no price)
        trades = account.trades_in_usdt(pd.DataFrame({
            "Date(UTC)": ["2024-03-01 12:00"], "Market": ["OMUSDT"], "Type": ["BUY"],
            "Price": [1.0], "Amount": [100.0], "Pair Price": [1.0],
        }))
        days = pd.date_range("2024-03-01", "2024-03-05")
        quantities = pd.DataFrame({"OMUSDT": [100.0, 100.0, 0.0, 0.0, 0.0],
                                   "MANTRAUSDT": [0.0, 0.0, 0.0, 400.0, 400.0]}, index=days)
        prices = pd.DataFrame({"OMUSDT": [1.0, 0.8, np.nan, np.nan, np.nan],
                               "MANTRAUSDT": [np.nan, np.nan, np.nan, 0.2, 0.25]}, index=days)
        book_cost, _ = account.book_cost_and_pnl(trades)
        history, daily = account.pnl_history(quantities, book_cost, prices, trades)

        assert "OMUSDT" not in history.columns
        # market moves only: -20 (OM 1.0 -> 0.8), 0 in transit, 0 at the swap (0.8 / 4 = 0.2), +20
        np.testing.assert_allclose(daily.iloc[1:], [-20.0, 0.0, 0.0, 20.0], atol=1e-9)


class TestSerialization:
    def test_json_values(self):
        assert to_json_value(np.float64("nan")) is None
        assert to_json_value(np.inf) is None
        assert to_json_value(pd.Timestamp("2024-01-02")) == "2024-01-02"
        assert to_json_value(pd.NaT) is None
        assert to_json_value(np.int64(3)) == 3
        assert to_json_value(np.complex128(2 + 0j)) == 2.0

    def test_frames(self):
        frame = pd.DataFrame({"a": [1.0, np.nan]}, index=pd.to_datetime(["2024-01-01", "2024-01-02"]))
        assert frame_to_dict(frame) == {"2024-01-01": {"a": 1.0}, "2024-01-02": {"a": None}}
        assert series_to_dict(frame["a"]) == {"2024-01-01": 1.0, "2024-01-02": None}


class TestRegimePeriods:
    def test_runs_of_the_same_regime(self):
        from src.Regime import regime_periods
        dates = pd.bdate_range("2024-01-01", periods=6)
        periods = regime_periods(pd.Series([0, 0, 2, 2, 2, 1], index=dates))
        assert list(periods["Regime"]) == [0, 2, 1]
        assert list(periods["Start"]) == [dates[0], dates[2], dates[5]]
        assert list(periods["End"]) == [dates[2], dates[5], dates[5]]

    def test_regime_known_on_each_date(self):
        from src.Metrics import regime_state_labels
        regimes = pd.Series([1, 3], index=pd.to_datetime(["2024-01-01", "2024-01-04"]))
        days = pd.date_range("2023-12-31", "2024-01-05")
        states = regime_state_labels(regimes, days)
        assert list(states) == ["R1", "R1", "R1", "R3", "R3"]

    def test_correlation_per_regime(self):
        from src.Workspace import correlation_view
        rng = np.random.default_rng(0)
        dates = pd.bdate_range("2023-01-02", periods=300)
        returns = pd.DataFrame(rng.normal(0, 0.01, (300, 3)), index=dates, columns=["A", "B", "C"])
        regimes = pd.Series(np.repeat([0, 2, 1], 100), index=dates)
        data = correlation_view(returns, "A", "B", window=20, regimes=regimes)
        summary = data["conditional"]["summary"]
        assert list(summary.index) == ["All Days", "R0", "R1", "R2"]
        assert list(summary["Days"]) == [300, 100, 100, 100]
        r2 = returns.iloc[100:200]
        assert summary.loc["R2", "Pair Correlation"] == pytest.approx(r2["A"].corr(r2["B"]))
        assert correlation_view(returns, "A", "B", window=20)["conditional"] is None
