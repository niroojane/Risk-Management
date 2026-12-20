"""Real-portfolio computations: holdings, positioning vs. the model, P&L.

The computations behind the Crypto App's `get_holdings`, `get_pnl_on_click`,
`check_connection` and `get_ex_post_returns`. Pure functions: the Binance /
GitHub calls stay in the apps.
"""
from typing import Dict, Optional

import numpy as np
import pandas as pd

from .PnL_Computation import get_book_cost, get_pnl

VALUE = 'Current Portfolio in USDT'
WEIGHT = 'Current Weights'
TOTAL = 'Total'
# Rebrands with a share conversion: the new ticker's book cost derives from the old one
TICKER_ALIASES = {'MANTRAUSDT': ('OMUSDT', 1 / 4)}
EXCLUDED_FROM_PNL = ('USDCUSDT',)
STABLECOINS = ('USDT', 'USDC', 'FDUSD')
# Clock of the trade history's 'Date(UTC)' column. Despite its name it holds Paris time:
# trades at 00:xx in summer show in the previous UTC day's account snapshot (23:59:59 UTC).
# Set to 'UTC' if the history is ever exported in UTC.
TRADES_TIMEZONE = 'Europe/Paris'


def trade_days(timestamps) -> pd.DatetimeIndex:
    """UTC day of each trade timestamp, the day of the account snapshot that includes it"""
    ts = pd.DatetimeIndex(pd.to_datetime(timestamps))
    if TRADES_TIMEZONE and TRADES_TIMEZONE != 'UTC':
        ts = (ts.tz_localize(TRADES_TIMEZONE, ambiguous=np.ones(len(ts), dtype=bool), nonexistent='shift_forward')
              .tz_convert('UTC').tz_localize(None))
    return ts.normalize()


def holdings_table(balances: pd.DataFrame, prices: pd.Series) -> pd.DataFrame:
    """Value and weight of each held asset + 'Total' (balances: ticker x free / locked)"""
    units = balances['free'].astype(float) + balances['locked'].astype(float)
    value = (units * prices.reindex(units.index)).fillna(0.0)
    table = pd.DataFrame({VALUE: value, WEIGHT: value / value.sum()})
    table.loc[TOTAL] = table.sum()
    return table.sort_values(by=WEIGHT, ascending=False).round(4)


def positioning_table(holdings: pd.DataFrame, model_weights: pd.Series, value_col: str = VALUE) -> pd.DataFrame:
    """Current holdings vs. the model allocation scaled to the portfolio value

    `holdings`: value (`value_col`) and weight of each held asset + a 'Total' row.
    """
    amount = holdings.loc[TOTAL, value_col]
    current = holdings.loc[holdings.index != TOTAL]

    model_weights = model_weights.fillna(0.0)
    weights = model_weights / model_weights.sum() if model_weights.sum() else model_weights
    out_of_model = current.loc[~current.index.isin(weights.index), value_col].sum()

    model = pd.DataFrame({
        'Model': weights * amount,
        'Model (without out of Model Positions)': weights * (amount - out_of_model),
        'Weights Model': weights,
    })
    table = pd.concat([model, current], axis=1).fillna(0)
    table['Spread'] = table[value_col] - table['Model']
    table.loc[TOTAL] = table.sum(axis=0)
    table = table.loc[~(table == 0).all(axis=1)]
    return table.sort_values(by='Weights Model', ascending=False).round(4)


def trades_in_usdt(trades: pd.DataFrame) -> pd.DataFrame:
    """Price / total / quantity in USDT of each trade, given its 'Pair Price'
    (price of the quote asset in USDT; 1 for USDT markets)"""
    trades = trades.copy()
    trades['Date(UTC)'] = pd.to_datetime(trades['Date(UTC)'])
    price = trades['Price'].astype(float)
    trades['Price in USDT'] = np.where(trades['Market'].str[-4:] == 'USDT', price,
                                       price * trades['Pair Price'].astype(float))
    trades['Total in USDT'] = trades['Price in USDT'] * trades['Amount'].astype(float)
    trades['Pair Quantity'] = trades['Total in USDT'] / trades['Price in USDT']
    return trades


def book_cost_and_pnl(trades: pd.DataFrame):
    """(average book cost history, realized P&L per asset)"""
    book_cost = get_book_cost(trades)
    for ticker, (source, ratio) in TICKER_ALIASES.items():
        if source in book_cost.columns:
            book_cost[ticker] = book_cost[source] * ratio
    realized, _ = get_pnl(book_cost, trades)
    return book_cost, realized


def pnl_table(book_cost: pd.DataFrame, realized: pd.DataFrame, holdings: pd.DataFrame,
              free_units: pd.Series) -> pd.DataFrame:
    """Average cost, book cost, value, realized and unrealized P&L per held asset"""
    last_cost = book_cost.iloc[-1] if not book_cost.empty else pd.Series(dtype=float)
    current = holdings.loc[holdings.index != TOTAL]

    pnl = pd.concat([last_cost, last_cost, current[VALUE], current[WEIGHT], realized['Realized PnL']], axis=1)
    pnl.columns = ['Average Cost', 'Book Cost', 'Price in USDT', 'Weights', 'Realized P&L']
    pnl['Book Cost'] = (pnl['Book Cost'] * free_units.astype(float)).fillna(0)
    pnl['Unrealized P&L'] = (pnl['Price in USDT'] - pnl['Book Cost']).round(2)
    pnl = pnl.fillna(0)
    pnl['Weights'] = pnl['Weights'].round(4)
    pnl['Total P&L'] = pnl['Unrealized P&L']  # realized P&L intentionally excluded

    pnl.loc[TOTAL] = pnl.sum()
    pnl.loc[TOTAL, 'Average Cost'] = np.nan
    pnl.loc[TOTAL, 'Book Cost'] = pnl.loc[TOTAL, 'Price in USDT'] - pnl.loc[TOTAL, 'Total P&L']
    total_cost = pnl.loc[TOTAL, 'Book Cost']
    pnl['Total P&L %'] = pnl['Total P&L'] / total_cost * 100 if total_cost else 0
    return pnl.sort_values(by='Weights', ascending=False).round(4)


def merge_history(saved: Optional[pd.DataFrame], recent: Optional[pd.DataFrame], prefer_recent: bool = True,
                  with_total: bool = False) -> pd.DataFrame:
    """Saved history (GitHub files) + recent Binance snapshots, one row per day"""
    frames = [f.copy() for f in (saved, recent) if f is not None and not f.empty]
    if not frames:
        return pd.DataFrame()
    for frame in frames:
        frame.index = pd.to_datetime(frame.index)
    merged = pd.concat(frames).sort_index()
    merged = merged.loc[~merged.index.duplicated(keep='last' if prefer_recent else 'first')]
    if with_total:
        merged[TOTAL] = merged.loc[:, merged.columns != TOTAL].sum(axis=1)
    return merged


def snapshot_positions(snapshots: list, prices: pd.DataFrame):
    """(positions, quantities) per day from Binance account snapshots"""
    holdings: Dict[str, Dict[str, float]] = {}
    for snapshot in snapshots:
        day = pd.Timestamp(snapshot['date']).strftime('%Y-%m-%d')
        holdings[day] = {b['asset'] + 'USDT': float(b['total']) for b in snapshot['balances']}
    quantities = pd.DataFrame(holdings).T
    if quantities.empty:
        return pd.DataFrame(), pd.DataFrame()
    quantities.index = pd.to_datetime(quantities.index)
    prices = prices.loc[~prices.index.duplicated(keep='last')]
    positions = (quantities * prices.reindex(index=quantities.index, columns=quantities.columns))
    return positions.groupby(level=0).sum(), quantities


def merge_aliases(quantities: pd.DataFrame, prices: pd.DataFrame):
    """(quantities, prices) with each rebranded ticker folded into its new one (TICKER_ALIASES).

    A rebrand is a swap, not a trade: the old units count as new units (old / ratio)
    priced at old price x ratio, so the book cost (old cost x ratio, see
    book_cost_and_pnl) carries over and the swap adds no P&L. The days between the
ticker and the first of the new one (coins in transit, no    last day of the old 
    price) keep the last units and price.
    `prices` must be aligned on the index of `quantities`.
    """
    quantities, prices = quantities.copy(), prices.copy()
    for target, (source, ratio) in TICKER_ALIASES.items():
        if source not in quantities.columns:
            continue
        old_units = quantities[source].fillna(0.0) / ratio
        new_units = quantities[target].fillna(0.0) if target in quantities.columns \
            else pd.Series(0.0, index=quantities.index)
        old_price = prices[source] * ratio if source in prices.columns else pd.Series(np.nan, index=prices.index)
        new_price = prices[target] if target in prices.columns else pd.Series(np.nan, index=prices.index)
        price = new_price.fillna(old_price)

        held_old = old_units.index[old_units.abs() > 1e-12]
        if len(held_old):
            last_old = held_old.max()
            later_new = new_units.index[(new_units.abs() > 1e-12) & (new_units.index > last_old)]
            if len(later_new):
                transit = (quantities.index > last_old) & (quantities.index < later_new.min())
                old_units[transit] = old_units[last_old]
                price[transit] = price.ffill()[transit]

        quantities[target] = new_units + old_units
        prices[target] = price
        quantities = quantities.drop(columns=source)
        prices = prices.drop(columns=source, errors='ignore')
    return quantities, prices


def _fold_aliases(frame: pd.DataFrame) -> pd.DataFrame:
    """Columns of rebranded tickers added to their new ticker (amounts in USDT)"""
    renamed = frame.rename(columns={source: target for target, (source, _) in TICKER_ALIASES.items()})
    return renamed.T.groupby(level=0).sum().T


def _asof_days(per_day: pd.DataFrame, index) -> pd.DataFrame:
    """Running total of `per_day` (trade days x assets) as of each date of `index`"""
    running = per_day.groupby(level=0).sum().sort_index().cumsum()
    return running.reindex(running.index.union(index)).ffill().reindex(index).fillna(0.0)


def trade_fees(trades: pd.DataFrame, book_cost: pd.DataFrame, prices: pd.DataFrame, held) -> pd.Series:
    """Cost in USDT of each trade's fee, indexed like `trades`.

    A fee paid in a held coin removes units from the holdings, which already takes
    their unrealized P&L out of the history: what is left to charge is their book
    cost. A fee paid in any other coin (EUR from a card, ...) costs its market value.
    """
    fees = pd.Series(0.0, index=trades.index)
    if 'Fee' not in trades.columns or 'Fee Coin' not in trades.columns:
        return fees
    costs = {c: book_cost[c].sort_index() for c in book_cost.columns}
    for i, row in trades.iterrows():
        amount, coin = float(row['Fee'] or 0), str(row['Fee Coin'])
        if not amount or coin == 'nan':
            continue
        ticker, market, ts = coin + 'USDT', row['Market'], pd.Timestamp(row['Date(UTC)'])
        if coin in STABLECOINS:
            unit = 1.0
        elif ticker in held and ticker in costs:
            unit = costs[ticker].asof(ts)          # cost after the trade (a fee taken from the coin bought)
        elif market.startswith(coin):
            unit = float(row['Price in USDT'])
        elif market.endswith(coin):
            unit = float(row['Pair Price'])
        elif ticker in prices.columns:
            unit = prices[ticker].asof(trade_days([ts])[0])
        else:
            unit = np.nan
        fees[i] = amount * (0.0 if pd.isna(unit) else unit)
    return fees


def pnl_history(quantities: pd.DataFrame, book_cost: pd.DataFrame, prices: pd.DataFrame,
                trades: Optional[pd.DataFrame] = None):
    """(P&L per asset + 'Total' each day, daily change of the total)

    Unrealized P&L of the units held each day (snapshot quantities x (close - average
    cost)). With `trades`, plus the realized P&L of the sells and minus the trading
    fees, both cumulated from the first trade: the change of the total is then the
    change of the portfolio value less deposits and withdrawals.
    Trades are placed on the UTC day of the snapshot that includes them (`trade_days`).
    """
    daily_cost = book_cost.copy()
    daily_cost.index = trade_days(daily_cost.index)
    daily_cost = daily_cost.groupby(level=0).last().sort_index()
    quantities, prices = merge_aliases(quantities, prices.reindex(index=quantities.index))
    cols = [c for c in quantities.columns if c not in EXCLUDED_FROM_PNL]

    cost_history = daily_cost.reindex(daily_cost.index.union(quantities.index)).sort_index().ffill()
    cost_history = cost_history.reindex(index=quantities.index, columns=cols)
    prices = prices.reindex(columns=cols)

    history = (quantities[cols] * (prices - cost_history)).sort_index()

    if trades is not None and not trades.empty:
        trades = trades.reset_index() if 'Date(UTC)' not in trades.columns else trades
        _, per_trade = get_pnl(book_cost, trades)
        realized = pd.DataFrame(index=history.index)
        if per_trade:
            per_day = pd.concat([pd.DataFrame({'Asset': crypto + 'USDT', 'P&L': s.values}, index=trade_days(s.index))
                                 for crypto, s in per_trade.items()])
            per_day = per_day.rename_axis('Day').pivot_table(index='Day', columns='Asset', values='P&L', aggfunc='sum')
            realized = _asof_days(_fold_aliases(per_day.fillna(0.0)), history.index)

        # a rebranded coin is held under its new ticker
        held = cols + [source for target, (source, _) in TICKER_ALIASES.items() if target in cols]
        fees = trade_fees(trades, book_cost, prices, held)
        base = np.where(trades['Market'].str.endswith('USDT'), trades['Market'].str[:-4],
                        trades['Market'].str[:-3]) + 'USDT'
        fees = pd.DataFrame({'Fee': fees.values, 'Asset': base, 'Day': trade_days(trades['Date(UTC)'])}) \
            .pivot_table(index='Day', columns='Asset', values='Fee', aggfunc='sum').fillna(0.0)
        fees = _asof_days(_fold_aliases(fees), history.index)

        history = history.add(realized, fill_value=0.0).sub(fees, fill_value=0.0)
        # unrealized stays NaN where it can't be computed (no price / no cost) -> 0 in the total
        history = history.loc[:, (history.fillna(0) != 0).any() | history.columns.isin(cols)]

    history[TOTAL] = history.sum(axis=1)
    daily = history[TOTAL] - history[TOTAL].shift(1)
    return history, daily


def pnl_analysis(positions: pd.DataFrame, history: pd.DataFrame, daily: pd.Series, start, end) -> dict:
    """Portfolio value, cumulative P&L and P&L contribution over the window (P&L > P&L Analysis)"""
    cumulative = daily.loc[start:end].copy()
    if cumulative.empty:
        raise ValueError("No P&L data in the selected date range")
    cumulative.iloc[0] = 0
    summary = pd.concat([cumulative.cumsum(), history[TOTAL].loc[start:end]], axis=1)
    summary.columns = ['Cumulative P&L', 'Total P&L']

    contribution = (history - history.shift(1)).loc[start:end]
    cumulative_contribution = pd.concat(
        [contribution.loc[:, contribution.columns != TOTAL].cumsum(), summary], axis=1
    )
    return {
        'positions': positions.loc[start:end],
        'cumulative_contribution': cumulative_contribution,
        'daily_pnl': contribution,
    }
