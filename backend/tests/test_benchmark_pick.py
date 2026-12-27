"""The benchmark ticker picked in Investment Universe names the benchmark series"""
from tests.test_workspace_endpoints import client, frame, WINDOW  # noqa: F401


def test_picked_benchmark_replaces_the_default(client):
    r = client.post("/api/v1/risk/trajectory", json={**WINDOW, "window": 120, "benchmark_ticker": "ethusdt"})
    assert r.status_code == 200, r.text
    cols = frame(r.json()["data"]["volatility"]).columns.tolist()
    assert "Benchmark" in cols and "Bitcoin" not in cols
    r = client.post("/api/v1/risk/trajectory", json={**WINDOW, "window": 120})
    assert "Bitcoin" in frame(r.json()["data"]["volatility"]).columns
