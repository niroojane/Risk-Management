"""Market Risk tab: PCA, correlation, market drivers"""
import pandas as pd

from app.controllers.base import WorkspaceController
from app.core.exceptions import DataValidationError
from app.core.market import get_profile
from app.schemas.market_risk import CorrelationViewRequest, MarketDriversRequest, PCAViewRequest, RegimeRequest
from app.schemas.workspace import ViewResponse
from src import Regime
from src import Workspace as ws_analytics


def _scenario_regimes(key: str) -> pd.Series:
    """Regime of each date of an HMM scenario (index features: no universe prices needed)"""
    return Regime.regime_states(Regime.scenario_settings(key))


class MarketRiskController(WorkspaceController):
    """Controller orchestrating market risk analysis"""

    async def get_pca_view(self, request: PCAViewRequest) -> ViewResponse:
        """Variance explained, eigen weights, eigen index and PCA similarity"""
        returns = await self._load_returns(request)
        data = await self._compute(
            ws_analytics.pca_view, returns, request.num_components, request.component, request.num_closest
        )
        return self._response(data, [], f"PCA of {returns.shape[1]} assets")

    async def get_correlation_view(self, request: CorrelationViewRequest) -> ViewResponse:
        """Rolling pair correlation, rolling mean returns, PC1 over time and correlation matrix"""
        # from history_start: the rolling charts reach back one window before start_date
        history_start = request.history_start
        if history_start is None or history_start.date() > request.start_date.date():
            history_start = request.start_date
        returns = await self._load_returns(request.model_copy(update={'start_date': history_start}))
        regimes = await self._regimes(request.regime) if request.regime else None
        data = await self._compute(ws_analytics.correlation_view, returns, request.asset1, request.asset2,
                                   request.window, pd.Timestamp(request.start_date.date()),
                                   pd.Timestamp(request.end_date.date()), regimes)
        return self._response(data, [], f"Correlation of {request.asset1} / {request.asset2}")

    async def _regimes(self, key: str) -> pd.Series:
        if not get_profile().regime_strategies:
            raise DataValidationError("HMM regimes are only available in the multi-asset profile")
        return await self._compute(_scenario_regimes, key)

    async def get_regimes(self, request: RegimeRequest) -> ViewResponse:
        """Periods of each regime of an HMM scenario, to shade the market charts"""
        regimes = await self._regimes(request.regime)
        settings = Regime.scenario_settings(request.regime)
        data = {
            'periods': Regime.regime_periods(regimes).set_index('Start'),
            'n_states': int(settings['n_states']),
            'order_by': settings['order_by'],
        }
        return self._response(data, [], f"{len(data['periods'])} regime periods")

    async def get_market_drivers(self, request: MarketDriversRequest) -> ViewResponse:
        """Eigen-portfolio market index, its drivers and its risk decomposition"""
        warnings = []
        ws = await self._load_workspace(request, warnings)
        start, end = self._window(request)
        data = await self._compute(
            ws_analytics.market_drivers_view, ws, start, end, request.eigen_frequency.value, request.component,
            request.window,
        )
        return self._response(data, warnings, "Market drivers")
