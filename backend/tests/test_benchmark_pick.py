"""The benchmark ticker picked in Investment Universe names the benchmark series"""
import pandas as pd

from tests.test_workspace_endpoints import client, frame, WINDOW  # noqa: F401


def test_picked_benchmark_replaces_the_default(client):
    r = client.post("/api/v1/risk/trajectory", json={**WINDOW, "window": 120, "benchmark_ticker": "ethusdt"})
    assert r.status_code == 200, r.text
    cols = frame(r.json()["data"]["volatility"]).columns.tolist()
    assert "Benchmark" in cols and "Bitcoin" not in cols
    r = client.post("/api/v1/risk/trajectory", json={**WINDOW, "window": 120})
    assert "Bitcoin" in frame(r.json()["data"]["volatility"]).columns


def test_backtest_shows_a_benchmark_outside_the_optimized_assets(client):
    """The backtest optimizes the picked tickers only; a benchmark outside them still gets its series"""
    r = client.post("/api/v1/strategy/backtest", json={
        "symbols": ["ETHUSDT", "BNBUSDT", "SOLUSDT"], "start_date": WINDOW["history_start"],
        "end_date": WINDOW["end_date"], "objective": "minimum_variance", "frequency": "Quarterly",
        "benchmark_ticker": "BTCUSDT",
    })
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert "Bitcoin" in frame(data["metrics"]).columns
    fund = pd.DataFrame.from_dict(data["schedules"]["Fund"], orient="index")
    assert "BTCUSDT" not in fund.columns
