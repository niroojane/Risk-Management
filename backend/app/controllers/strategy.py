"""Strategy tab: portfolio optimization and the rolling backtest"""
import logging
from datetime import datetime, timezone
from typing import List

import pandas as pd

from app.common import frame_to_dict, to_payload
from app.controllers.base import AnalyticsController
from app.core.exceptions import DataValidationError
from app.core.market import MULTI_ASSET, benchmark_of, get_profile
from app.schemas.analytics import WeightConstraint
from app.schemas.strategy import BacktestRequest, OptimizationData, OptimizationRequest, OptimizationResponse
from app.schemas.workspace import ViewResponse
from src import PortfolioAnalytics as analytics
from src import Regime
from src.Backtest import run_backtest
from src.Rebalancing import rebalanced_portfolio
from src.Workspace import clean_prices

logger = logging.getLogger(__name__)


def _weight_rows(constraints: List[WeightConstraint]):
    return [(c.asset, c.sign.solver_sign, c.limit) for c in constraints]


class StrategyController(AnalyticsController):
    """Controller orchestrating portfolio optimization"""

    @staticmethod
    def regime_scenarios() -> List[dict]:
        """Key, label and summary of each scenario of the HMM Regime App"""
        rows = []
        for name, s in Regime.regime_scenarios().items():
            key = Regime.regime_key(name)
            per_regime = ', '.join(f"R{k} {v}" for k, v in sorted(s['strategies'].items()))
            rows.append({'key': key, 'label': Regime.regime_label(key),
                         'description': f"{s['n_states']} regimes of {s['index']} ({s['universe']}): {per_regime}"})
        return rows

    async def optimize(self, request: OptimizationRequest) -> OptimizationResponse:
        """Optimal allocation for each objective under the requested constraints"""
        prices = await self._load_prices(request)
        returns = analytics.to_returns(prices)
        bench_weights = (
            pd.Series(request.benchmark, dtype=float).reindex(returns.columns).fillna(0.0)
            if request.benchmark else None
        )
        objectives = [o.value for o in request.objectives]
        risk_constraints = request.risk_constraints.as_dict() if request.risk_constraints else None

        def run():
            bench_returns = None
            if bench_weights is not None and request.benchmark_frequency is not None:
                bench_returns = rebalanced_portfolio(
                    prices, bench_weights, frequency=request.benchmark_frequency.value
                ).sum(axis=1).pct_change()
            constraints = analytics.build_constraints(
                returns, _weight_rows(request.constraints), risk_constraints, bench_weights, bench_returns
            )
            allocations, warnings = analytics.optimize_allocations(returns, objectives, constraints, bench_weights)
            metrics = analytics.expected_metrics(returns, allocations)
            return allocations, metrics, warnings

        allocations, metrics, warnings = await self._compute(run)

        data = OptimizationData(
            allocations={
                name: {symbol: round(float(w), 6) for symbol, w in row.items()}
                for name, row in allocations.iterrows()
            },
            metrics=frame_to_dict(metrics),
            warnings=warnings,
        )

        return OptimizationResponse(
            success=True,
            data=data,
            message=f"Optimized {len(objectives)} objectives over {returns.shape[1]} symbols",
            timestamp=datetime.now(timezone.utc),
        )

    async def backtest(self, request: BacktestRequest) -> ViewResponse:
        """Rolling optimization of the core strategy blended with the overlays"""
        profile = get_profile()
        prices = clean_prices(await self._load_prices(request), excluded=profile.excluded_symbols)
        bench_weights = (
            pd.Series(request.benchmark, dtype=float).reindex(prices.columns).fillna(0.0)
            if request.benchmark else None
        )

        # The benchmark series even when its ticker is not optimized (e.g. a held asset picked as
        # the benchmark): its prices are loaded on their own
        benchmark = benchmark_of(request)
        benchmark_prices = None
        if benchmark[1] not in prices.columns:
            try:
                extra = await self._price_service.get_price_frame(
                    symbols=[benchmark[1]], start_date=request.start_date,
                    end_date=request.end_date, use_cache=request.use_cache)
                if benchmark[1] in extra.columns:
                    benchmark_prices = extra[benchmark[1]].astype(float).sort_index()
            except Exception as exc:  # the backtest runs without the benchmark series
                logger.warning("Benchmark %s prices not loaded: %s", benchmark[1], exc)

        # Regime strategies: weights from their scenario's regime model, blended as the others
        wanted = [request.objective] + [o.objective for o in request.overlays]
        regime_messages, schedules = [], {}
        if any(Regime.is_regime_key(key) for key in wanted):
            if not profile.regime_strategies:
                raise DataValidationError("Regime strategies are only available in the multi-asset profile")
            schedules, regime_messages = await self._compute(Regime.regime_schedules, prices, wanted)

        result = await self._compute(
            run_backtest,
            prices,
            request.objective,
            frequency=request.frequency.value,
            overlays=[(o.objective, o.limit) for o in request.overlays],
            weight_constraints=_weight_rows(request.constraints),
            risk_constraints=request.risk_constraints.as_dict() if request.risk_constraints else None,
            bench_weights=bench_weights,
            benchmark=benchmark,
            benchmark_prices=benchmark_prices,
            calendar_annualization=profile.name == MULTI_ASSET,
            schedules=schedules,
        )

        schedules = {name: frame for name, frame in result['schedules'].items() if frame is not None}
        data = {
            'schedules': {name: frame_to_dict(frame.round(6)) for name, frame in schedules.items()},
            'tables': to_payload(schedules),
            'model': {symbol: round(float(w), 6) for symbol, w in result['model'].items()},
            # Positioning: units held since the last rebalancing, valued at these prices or live ones
            'model_units': {symbol: float(q) for symbol, q in result['quantities']['Fund'].iloc[-1].items()},
            'model_prices': {symbol: float(p) for symbol, p in prices.ffill().iloc[-1].dropna().items()},
            'metrics': to_payload(result['metrics']),
            'symbols': list(prices.columns),
        }
        return ViewResponse(
            success=True,
            data=data,
            warnings=regime_messages + result['warnings'],
            message=f"Rolling {request.objective} over {len(next(iter(schedules.values())))} periods",
            timestamp=datetime.now(timezone.utc),
        )
