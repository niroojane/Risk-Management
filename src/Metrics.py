# Copyright (c) 2025 Niroojane Selvam
# Licensed under the MIT License. See LICENSE file in the project root for full license information.


#!/usr/bin/env python
# coding: utf-8


import pandas as pd
import random
import numpy as np
import datetime
from scipy.stats import norm, chi2,gumbel_l

# Charts and Jupyter display: used by the notebooks / Streamlit only. Optional, so the
# web app backend can use the calculations below without installing them.
try:
    import matplotlib.pyplot as plt
except ImportError:
    plt = None
try:
    import seaborn as sns
except ImportError:
    sns = None
try:
    import plotly.express as px
    import plotly.graph_objects as go
except ImportError:
    px = go = None
try:
    from IPython.display import HTML
except ImportError:
    HTML = None

from io import BytesIO
from html import escape as _escape
import requests
from requests.exceptions import RequestException
import base64

from .RiskMetrics import *
from .Rebalancing import *


# =============================================================================
# Asset names: under the tickers in the tables, and in the chart tooltips
# (the web app's AssetLabel / useAssetNames)
# =============================================================================
ASSET_NAMES = {}


def set_asset_names(names):
    """Adds the full name of some tickers ({'BTCUSDT': 'Bitcoin', 'CSPX.L': 'iShares Core
    S&P 500 UCITS ETF'}, a dict or a Series) to the names already known. Empty names and
    names equal to their ticker are skipped."""
    for ticker, name in dict(names).items():
        if isinstance(ticker, str) and isinstance(name, str) and name.strip() and name.strip() != ticker:
            ASSET_NAMES[ticker] = name.strip()


def asset_name(label):
    """Full name of a ticker, None when unknown"""
    return ASSET_NAMES.get(label) if isinstance(label, str) else None


def _with_asset_names(df):
    """(df with each known ticker label replaced by a placeholder, {placeholder: html of the
    ticker with its name under it}). The placeholders are swapped for the html after
    to_html, so everything else in the table stays escaped."""
    labels = {}

    def relabel(index):
        if isinstance(index, pd.MultiIndex) or not any(asset_name(l) for l in index):
            return index
        new = []
        for label in index:
            name = asset_name(label)
            if not name:
                new.append(label)
                continue
            key = f'__asset_label_{len(labels)}__'
            labels[key] = (
                f'{_escape(label)}<div title="{_escape(name)}" style="font-size:10px;font-weight:normal;'
                f'color:#9ca3af;max-width:14em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'
                f'{_escape(name)}</div>')
            new.append(key)
        return pd.Index(new, name=index.name)

    if not ASSET_NAMES:
        return df, labels
    df = df.copy()
    df.index = relabel(df.index)
    df.columns = relabel(df.columns)
    return df, labels


def pair_hover(fig):
    """Tooltip of a correlation matrix drawn with px.imshow: the pair under the mouse, each
    ticker with its full name when known, then the correlation"""
    heatmap = fig.data[0]
    rows, columns = list(heatmap.y), list(heatmap.x)

    def asset(label):
        name = asset_name(label)
        return f'<b>{_escape(str(label))}</b>' + (f' {_escape(name)}' if name else '')

    pairs = [[f'{asset(r)}<br>{asset(c)}' for c in columns] for r in rows]
    fig.update_traces(customdata=pairs, hovertemplate='%{customdata}<br>Correlation: %{z:.2f}<extra></extra>',
                      selector={'type': 'heatmap'})
    return fig


def pair_regression(returns, asset1, asset2, periods=252):
    """Linear regression of asset2's daily returns on asset1's, and both assets'
    cumulative performance (base 100), over the dates of `returns`.

    Returns 'pair_returns' (the points), 'regression' (one row: Beta, Alpha
    annualized over `periods`, R², Correlation, Observations) and
    'cumulative_performance'."""
    pair = returns[[asset1, asset2]].dropna()
    if len(pair) < 3:
        raise ValueError(f"Not enough common returns for {asset1} and {asset2} ({len(pair)} days)")
    x, y = pair[asset1], pair[asset2]
    variance = x.var()
    beta = x.cov(y) / variance if variance > 0 else np.nan
    alpha = y.mean() - beta * x.mean()
    correlation = x.corr(y)
    regression = pd.DataFrame(
        [[beta, alpha * periods, correlation ** 2, correlation, len(pair)]],
        index=[f"{asset2} on {asset1}"],
        columns=['Beta', 'Alpha', 'R²', 'Correlation', 'Observations'],
    )
    return {
        'pair_returns': pair,
        'regression': regression,
        'cumulative_performance': (1 + pair).cumprod() * 100,
    }


def rolling_regression(returns, asset1, asset2, window=252):
    """Rolling beta and R² of asset2's daily returns on asset1's over `window` days"""
    x, y = returns[asset1], returns[asset2]
    rolling = x.rolling(window)
    return pd.DataFrame({
        'Beta': rolling.cov(y) / rolling.var(),
        'R²': rolling.corr(y) ** 2,
    }).dropna(how='all')


def cluster_order(correlation):
    """Assets of a correlation matrix in the order of a hierarchical clustering
    (average linkage on the distance sqrt((1 - correlation) / 2)), so that assets
    that move together sit next to each other."""
    labels = list(correlation.index)
    if len(labels) < 3:
        return labels
    from scipy.cluster.hierarchy import leaves_list, linkage
    from scipy.spatial.distance import squareform
    c = correlation.loc[labels, labels].to_numpy(dtype=float, copy=True)
    c = np.nan_to_num((c + c.T) / 2, nan=0.0).clip(-1, 1)
    distance = np.sqrt((1 - c) / 2)
    np.fill_diagonal(distance, 0)
    tree = linkage(squareform(distance, checks=False), method='average', optimal_ordering=True)
    return [labels[i] for i in leaves_list(tree)]


def regime_state_labels(regimes, index):
    """Regime known on each date of `index` (the last one up to that date), as 'R<k>'"""
    regimes = regimes.dropna().astype(int).sort_index()
    on_dates = regimes.reindex(regimes.index.union(index)).ffill().reindex(index).dropna()
    return ('R' + on_dates.astype(int).astype(str)).rename('State')


def _average_correlation(matrix):
    values = matrix.to_numpy(dtype=float)
    off = values[~np.eye(len(values), dtype=bool)]
    off = off[np.isfinite(off)]
    return off.mean() if off.size else np.nan


def conditional_correlations(returns, states, asset1=None, asset2=None):
    """Correlation matrix of the days of each market state (HMM regime), and a summary: days, average pairwise correlation and the pair's correlation,
    first on all the days then per state.

    Returns {'summary': DataFrame (states x columns), 'matrices': {state: DataFrame}}."""
    states = states.reindex(returns.index).dropna()
    returns = returns.loc[states.index]
    groups = {'All Days': returns}
    for state in sorted(states.unique(), key=lambda s: (len(str(s)), str(s))):
        groups[state] = returns.loc[states == state]
    matrices, rows = {}, {}
    for state, days in groups.items():
        matrix = days.corr(min_periods=3)
        matrices[state] = matrix
        row = {'Days': len(days), 'Share of Days': len(days) / max(len(returns), 1),
               'Average Correlation': _average_correlation(matrix)}
        if asset1 in matrix.index and asset2 in matrix.columns:
            row['Pair Correlation'] = matrix.loc[asset1, asset2]
        rows[state] = row
    summary = pd.DataFrame.from_dict(rows, orient='index')
    return {'summary': summary, 'matrices': {k: v.round(2) for k, v in matrices.items()}}


REGIME_COLORS = ['#16a34a', '#84cc16', '#eab308', '#f97316', '#dc2626', '#7f1d1d']


def regime_colors(n_states):
    """One colour per regime, from green (regime 0, the calmest) to red"""
    if n_states <= 1:
        return REGIME_COLORS[:1]
    last = len(REGIME_COLORS) - 1
    return [REGIME_COLORS[round(k * last / (n_states - 1))] for k in range(n_states)]


def add_regime_shading(fig, periods, n_states=None, opacity=0.25):
    """Shades the periods of each HMM regime behind a date-indexed Plotly figure
    (periods: Regime.regime_periods), clipped to the figure's dates, with a legend entry per regime."""
    if periods is None or len(periods) == 0:
        return fig
    n_states = n_states or int(periods['Regime'].max()) + 1
    colors = regime_colors(n_states)
    dates = [pd.Timestamp(v) for trace in fig.data for v in (trace.x if trace.x is not None else [])]
    if dates:
        first, last = min(dates), max(dates)
        periods = periods[(pd.to_datetime(periods['End']) >= first) & (pd.to_datetime(periods['Start']) <= last)]
    shapes = [dict(type='rect', xref='x', yref='paper', x0=row.Start, x1=row.End, y0=0, y1=1,
                   fillcolor=colors[int(row.Regime) % len(colors)], opacity=opacity, line_width=0, layer='below')
              for row in periods.itertuples()]
    fig.update_layout(shapes=list(fig.layout.shapes or []) + shapes)
    for k in sorted(periods['Regime'].astype(int).unique()):
        fig.add_trace(go.Scatter(x=[None], y=[None], mode='markers', name=f'R{k}', showlegend=True,
                                 marker=dict(size=10, symbol='square', color=colors[k % len(colors)]),
                                 hoverinfo='skip'))
    return fig


def line_figure(frame, title, pct=False, periods=None, n_states=None, visible=None, width=800, height=400):
    """Date-indexed lines on the notebooks' black theme, with the HMM regimes shaded when given"""
    fig = px.line(frame, render_mode='svg')
    _dark(fig, title, width, height)
    fig.update_layout(xaxis_title=None, yaxis_title=None)
    if pct:
        fig.update_layout(yaxis_tickformat='.2%')
    if visible is not None:
        fig.update_traces(visible='legendonly', selector=lambda t: t.name not in visible)
    return add_regime_shading(fig, periods, n_states)


def conditional_summary_figure(summary, pair=None, note=None, width=800, height=400):
    """Average pairwise correlation and the pair's correlation, on all days and per market state"""
    columns = [c for c in ['Average Correlation', 'Pair Correlation'] if c in summary.columns]
    names = {'Pair Correlation': f'{pair} Correlation' if pair else 'Pair Correlation'}
    fig = go.Figure([
        go.Bar(x=list(summary.index), y=summary[c], name=names.get(c, c),
               marker_color=['#2563eb', '#f97316'][i],
               customdata=np.stack([summary['Days'], summary['Share of Days']], axis=1),
               hovertemplate='%{x}<br>' + names.get(c, c) + ': %{y:.2f}<br>%{customdata[0]} days '
                             '(%{customdata[1]:.0%})<extra></extra>')
        for i, c in enumerate(columns)
    ])
    _dark(fig, 'Correlation by Market State' + (f'<br><sup>{_escape(note)}</sup>' if note else ''), width, height)
    fig.update_layout(barmode='group', yaxis_tickformat='.2f')
    return fig


def correlation_matrix_figure(matrices, order=None, width=800, height=400):
    """Correlation matrices (All Days first, then one per market state) in one Plotly figure, with
    buttons to switch between them; `order`: the assets' order (e.g. cluster_order)"""
    fig = go.Figure()
    states = list(matrices)
    low = min(float(np.nanmin(m.to_numpy(dtype=float))) for m in matrices.values() if m.size)
    for i, state in enumerate(states):
        matrix = matrices[state]
        labels = order or list(matrix.index)
        matrix = matrix.loc[labels, labels]

        def asset(label):
            name = asset_name(label)
            return f'<b>{_escape(str(label))}</b>' + (f' {_escape(name)}' if name else '')

        pairs = [[f'{asset(r)}<br>{asset(c)}' for c in labels] for r in labels]
        fig.add_trace(go.Heatmap(z=matrix.to_numpy(), x=labels, y=labels, colorscale='Blues', zmin=low, zmax=1,
                                 xgap=2, ygap=2, texttemplate='%{z:.2f}', customdata=pairs, visible=i == 0,
                                 hovertemplate='%{customdata}<br>Correlation: %{z:.2f}<extra></extra>'))
    _dark(fig, f'Correlation Matrix: {states[0]}', width, height)
    fig.update_yaxes(autorange='reversed')
    if len(states) > 1:
        buttons = [dict(label=state, method='update',
                        args=[{'visible': [j == i for j in range(len(states))]},
                              {'title': f'Correlation Matrix: {state}'}])
                   for i, state in enumerate(states)]
        fig.update_layout(updatemenus=[dict(type='buttons', direction='right', buttons=buttons, x=1, xanchor='right',
                                            y=1.12, yanchor='bottom', bgcolor='#d4d4d4', bordercolor='#737373',
                                            font=dict(color='#111111', size=11))])
    return fig


def _dark(fig, title, width, height):
    fig.update_layout(title=title, plot_bgcolor='black', paper_bgcolor='black', font_color='white',
                      width=width, height=height, legend_title_text=None,
                      xaxis=dict(gridcolor='#333333'), yaxis=dict(gridcolor='#333333'))
    return fig


def pair_regression_figure(result, regimes=None, n_states=None, sample=None, width=800, height=400):
    """Scatter of the pair's daily returns with the fitted line (result of pair_regression).

    With `regimes` (HMM regime of each date), the points are coloured by regime, one legend
    entry each. `sample`: the regimes ('R0'..., 'No regime') the regression is fitted on
    (default all); the others start hidden in the legend."""
    pair, stats = result['pair_returns'], result['regression'].iloc[0]
    asset1, asset2 = pair.columns
    hover = ('%{customdata}<br>' + f'{_escape(asset1)}: ' + '%{x:.2%}<br>'
             + f'{_escape(asset2)}: ' + '%{y:.2%}<extra></extra>')
    dates = pair.index.strftime('%Y-%m-%d')
    with_regimes = regimes is not None and len(regimes.dropna()) > 0
    if with_regimes:
        labels = regime_state_labels(regimes, pair.index).reindex(pair.index)
        n_states = n_states or int(regimes.max()) + 1
        colors = regime_colors(n_states)
        groups = [(f'R{k}', colors[k], (labels == f'R{k}').to_numpy()) for k in range(n_states)]
        groups.append(('No regime', MUTED_COLOR, labels.isna().to_numpy()))
        groups = [g for g in groups if g[2].any()]
        line_color = 'white'
    else:
        groups = [('Daily returns', '#2563eb', np.ones(len(pair), dtype=bool))]
        line_color = '#f97316'
    names = [g[0] for g in groups]
    chosen = names if sample is None or not with_regimes else [n for n in names if n in set(sample)]
    partial = len(chosen) < len(names)
    in_sample = np.zeros(len(pair), dtype=bool)
    for name, _, mask in groups:
        if name in chosen:
            in_sample |= mask
    if partial:
        # fitted on the regimes chosen only
        fit = pair_regression(pair[in_sample], asset1, asset2)['regression'].iloc[0] if in_sample.sum() >= 3 else None
    else:
        fit = stats

    traces = []
    for name, color, mask in groups:
        suffix = f' · {name}' if name.startswith('R') else ''
        traces.append(go.Scattergl(x=pair[asset1][mask], y=pair[asset2][mask], mode='markers', name=name,
                                   visible=True if name in chosen else 'legendonly',
                                   marker=dict(size=5, color=color, opacity=0.75 if with_regimes else 0.55),
                                   customdata=[d + suffix for d in dates[mask]], hovertemplate=hover))
    if fit is not None:
        x = pair[asset1].to_numpy()[in_sample]
        line_x = np.array([x.min(), x.max()])
        traces.append(go.Scatter(x=line_x, y=fit['Alpha'] / 252 + fit['Beta'] * line_x, mode='lines',
                                 name='Regression', line=dict(color=line_color, width=2), hoverinfo='skip'))
    fig = go.Figure(traces)
    if fit is None:
        title = f'{asset2} vs {asset1} (not enough days in the regimes chosen for a regression)'
    else:
        title = (f"{asset2} vs {asset1} (β {fit['Beta']:.2f}, R² {fit['R²']:.2f}, "
                 f"α {fit['Alpha']:.2%} a year" + (f", on {', '.join(chosen)}" if partial else '') + ')')
    _dark(fig, title, width, height)
    fig.update_layout(xaxis_title=f'{asset1} daily return', yaxis_title=f'{asset2} daily return',
                      xaxis_tickformat='.1%', yaxis_tickformat='.1%',
                      legend=dict(orientation='h', yanchor='top', y=-0.18, x=0))
    return fig


def cumulative_performance_figure(result, width=800, height=400):
    """Cumulative performance (base 100) of the pair (result of pair_regression)"""
    fig = px.line(result['cumulative_performance'], render_mode='svg',
                  color_discrete_sequence=['#2563eb', '#f97316'])
    _dark(fig, 'Cumulative Performance', width, height)
    fig.update_layout(xaxis_title=None, yaxis_title=None)
    return fig


def display_scrollable_df(df, max_height="50vh", max_width="90vw"):
    df, labels = _with_asset_names(df)
    table = df.to_html(classes='table', border=0, index=True)
    for key, html in labels.items():
        table = table.replace(key, html)
    style = f"""
    <div style="
        display: flex;
        justify-content: center;
        padding: 20px;
    ">
        <div style="
            overflow: auto;
            max-height: {max_height};
            max-width: {max_width};
            width: 100%;
            border: 1px solid #444;
            padding: 10px;
            background-color: #000;
            color: #eee;
            font-family: 'Arial Narrow', Arial, sans-serif;
            box-sizing: border-box;
        ">
            {table}
        </div>
    </div>
    """
    return HTML(style)


# =============================================================================
# Risk Contribution charts (Risk Analysis > Volatility Analysis > Risk Contribution),
# as in the web app: risk decomposition bars, P&L / beta bars, ex-ante scatter
# =============================================================================
CHART_PALETTE = ['#2563eb', '#f97316', '#16a34a', '#dc2626', '#9333ea', '#0891b2',
                 '#ca8a04', '#db2777', '#4b5563', '#65a30d', '#7c3aed', '#0d9488']
WEIGHT_COLOR = '#dc2626'
MUTED_COLOR = '#9ca3af'
# Bars shown before the smallest rows are grouped as 'Others'
TOP_ROWS = 15


def contribution_rows(frame, series, group=True, top=TOP_ROWS, sort_by=None):
    """One row per row of `frame` ('Total' left out) and one column per series, largest
    first. A series is a dict: 'name', 'column', and 'scale' (the column is divided by it)
    or 'share_of' (divided by the 'Total' row of that column: the parts then add up to 1).
    Rows that are 0 in every series are dropped. With `group`, the rows after the first
    top - 1 are added up into one 'Others (n)' row. With `sort_by` (a series name), the rows
    kept are then ordered from the highest value of that series to the lowest (largest
    contributor first, hedges last), 'Others' at the end."""
    total = frame.loc['Total'] if 'Total' in frame.index else None
    if isinstance(total, pd.DataFrame):
        total = total.iloc[0]
    body = frame.drop(index='Total', errors='ignore')
    data = {}
    for s in series:
        column = s['column']
        values = pd.to_numeric(body[column], errors='coerce') if column in body.columns \
            else pd.Series(0.0, index=body.index)
        divisor = s.get('scale', 1)
        share_of = s.get('share_of')
        if share_of and total is not None and share_of in frame.columns:
            t = pd.to_numeric(total[share_of], errors='coerce')
            if pd.notna(t) and t != 0:
                divisor = t
        data[s['name']] = values.fillna(0.0) / divisor
    rows = pd.DataFrame(data, index=body.index)
    rows = rows.loc[(rows != 0).any(axis=1)]
    rows = rows.loc[rows.abs().max(axis=1).sort_values(ascending=False, kind='stable').index]
    def ordered(kept):
        return kept if sort_by is None else kept.sort_values(sort_by, ascending=False, kind='stable')

    if group and len(rows) > top:
        rest = rows.iloc[top - 1:]
        return pd.concat([ordered(rows.iloc[:top - 1]), rest.sum().to_frame(f'Others ({len(rest)})').T])
    return ordered(rows)


def _hover(labels, rows, value_format, label_key):
    """(customdata, hovertemplate) showing, for the row under the mouse, its label, its
    full name when known and its value in every column of `rows` (the web app's tooltip)"""
    names = [asset_name(l) for l in labels]
    customdata = [[f'{_escape(n)}<br>' if n else ''] + [float(v) for v in values]
                  for n, values in zip(names, rows.to_numpy())]
    lines = '<br>'.join(f'{_escape(str(c))}: %{{customdata[{i + 1}]:{value_format}}}' for i, c in enumerate(rows.columns))
    return customdata, f'<b>%{{{label_key}}}</b><br>%{{customdata[0]}}{lines}<extra></extra>'


def _aligned_zero(a, b):
    """Ranges of two value axes with zero at the same height: each keeps its own scale, the
    one with the smaller share below zero is extended down to the other's"""
    def below(lo, hi):
        return -lo / (hi - lo) if hi - lo > 0 else 0

    share = min(max(below(*a), below(*b)), 0.95)

    def fit(lo, hi):
        height = max(hi, (-lo * (1 - share)) / (share or 1), 1e-9) / (1 - share) * 1.08
        return [-share * height, (1 - share) * height]

    return fit(*a), fit(*b)


def _panel(title, subtitle=None, legend=True):
    """One chart of a section: traces ((trace, on the right axis), ...) and axis settings,
    placed side by side with the others by section_figure"""
    return {'title': title, 'subtitle': subtitle, 'legend': legend, 'traces': [],
            'xaxis': {}, 'yaxis': {}, 'yaxis2': None, 'rotated': False,
            # room the chart's left axis labels take, in pixels (between it and the previous chart)
            'left_px': 50}


def risk_decomposition_panel(frame, weight_column, weight_name, total_name, title, scale='Normalized'):
    """Risk contribution of each asset, stacked in its idiosyncratic and correlation parts
    ('Idiosyncratic Risk' + 'Correlation' = 'Vol Contribution', in % points), a dot at the
    total and a red dot at the weight (`weight_column`, in %).
    Normalized: shares of the portfolio's risk (adding up to 100%), on the weights' scale.
    Actual: volatility (or tracking error) points, adding up to the portfolio's, with the
    weight on its own axis on the right."""
    normalized = str(scale).lower() == 'normalized'

    def part(name, column):
        return {'name': name, 'column': column, 'share_of': 'Vol Contribution'} if normalized \
            else {'name': name, 'column': column, 'scale': 100}

    series = [part('Idiosyncratic', 'Idiosyncratic Risk'), part('Correlation', 'Correlation'),
              part(total_name, 'Vol Contribution'), {'name': weight_name, 'column': weight_column, 'scale': 100}]
    # highest risk contributor first
    rows = contribution_rows(frame, series, sort_by=total_name)
    labels = list(rows.index)
    customdata, template = _hover(labels, rows, '.2%', 'x')
    separate = not normalized

    if normalized:
        subtitle = f'Shares of the total; red dot: {weight_name.lower()}'
    else:
        total = _total(frame, 'Vol Contribution')
        subtitle = (f'Total {total / 100:.2%}; ' if total is not None else '') \
            + f'red dot: {weight_name.lower()} (right axis)'
    panel = _panel(title, subtitle)

    # stacked by hand (the figure groups its bars, for the P&L charts): the correlation part
    # starts where the idiosyncratic one ends, on the same side of zero
    idio, corr = rows['Idiosyncratic'], rows['Correlation']
    corr_base = np.where(corr >= 0, idio.clip(lower=0), idio.clip(upper=0))
    common = {'x': labels, 'customdata': customdata, 'hovertemplate': template}
    panel['traces'] = [
        (go.Bar(y=idio, name='Idiosyncratic', marker_color=CHART_PALETTE[5], offsetgroup='risk', **common), False),
        (go.Bar(y=corr, base=corr_base, name='Correlation', marker_color=CHART_PALETTE[6], offsetgroup='risk',
                **common), False),
        (go.Scatter(y=rows[total_name], name=total_name, mode='markers',
                    marker={'color': 'white', 'size': 9, 'line': {'color': 'black', 'width': 1}}, **common), False),
        (go.Scatter(y=rows[weight_name], name=weight_name, mode='markers',
                    marker={'color': WEIGHT_COLOR, 'size': 9, 'line': {'color': 'black', 'width': 1}}, **common),
         separate),
    ]
    panel['rotated'] = len(labels) > 6
    panel['xaxis'] = {'type': 'category', 'tickangle': -45 if panel['rotated'] else 0}
    panel['yaxis'] = {'tickformat': '.1%'}
    if separate and len(rows):
        risk = pd.concat([idio.clip(upper=0) + corr.clip(upper=0), idio.clip(lower=0) + corr.clip(lower=0),
                          rows[total_name]])
        weights = rows[weight_name]
        left, right = _aligned_zero((min(0, risk.min()), max(0, risk.max())),
                                    (min(0, weights.min()), max(0, weights.max())))
        panel['yaxis']['range'] = left
        panel['yaxis2'] = {'tickformat': '.1%', 'range': right, 'showgrid': False, 'zeroline': False,
                           'tickfont': {'color': WEIGHT_COLOR}}
    return panel


def frame_bars_panel(frame, series, title, subtitle=None, group=True, colors=None, value_format=',.2f',
                     sort_by=None):
    """Horizontal bars of some columns of a table (series: see contribution_rows), one
    group of bars per row, largest row at the top; the smallest rows grouped as 'Others'"""
    rows = contribution_rows(frame, series, group=group, sort_by=sort_by)
    labels = list(rows.index)
    customdata, template = _hover(labels, rows, value_format, 'y')
    colors = colors or CHART_PALETTE
    panel = _panel(title, subtitle, legend=len(series) > 1)
    panel['traces'] = [
        (go.Bar(y=labels, x=rows[s['name']], name=s['name'], orientation='h', offsetgroup=str(k),
                marker_color=colors[k % len(colors)], customdata=customdata, hovertemplate=template), False)
        for k, s in enumerate(series)]
    panel['xaxis'] = {'tickformat': value_format}
    panel['yaxis'] = {'type': 'category', 'autorange': 'reversed'}
    panel['left_px'] = 7 * max((len(str(l)) for l in labels), default=4) + 15
    return panel


def ex_ante_scatter_panel(ex_ante, fund, benchmark):
    """Every allocation by ex-ante volatility (x) and tracking error to the benchmark (y),
    the fund in orange and the benchmark in grey, beta in the tooltip"""
    colors = [CHART_PALETTE[1] if n == fund else MUTED_COLOR if n == benchmark else CHART_PALETTE[0]
              for n in ex_ante.index]
    beta = ex_ante['Beta Ex Ante'] if 'Beta Ex Ante' in ex_ante.columns else pd.Series(np.nan, index=ex_ante.index)
    vol, te = ex_ante['Vol Ex Ante'].astype(float), ex_ante['Tracking Error Ex Ante'].astype(float)

    def fitted(values, right=0.1):
        """Range of the points with a tenth of their spread on each side (more on the right of
        the volatility axis, for the names next to the points)"""
        lo, hi = values.min(), values.max()
        pad = (hi - lo) * 0.1 or abs(hi) * 0.1 or 0.01
        return [lo - pad, hi + pad + (hi - lo) * right]

    panel = _panel('Volatility vs tracking error', f'{fund} in orange, {benchmark} in grey', legend=False)
    panel['traces'] = [(go.Scatter(
        x=vol, y=te, mode='markers+text', text=list(ex_ante.index), textposition='middle right',
        textfont={'size': 11, 'color': 'white'}, marker={'color': colors, 'size': 12}, customdata=beta,
        cliponaxis=False,
        hovertemplate='<b>%{text}</b><br>Volatility: %{x:.2%}<br>Tracking error: %{y:.2%}'
                      '<br>Beta: %{customdata:.2f}<extra></extra>'), False)]
    panel['xaxis'] = {'tickformat': '.1%', 'title': {'text': 'Volatility'}, 'range': fitted(vol, right=0.3)}
    panel['yaxis'] = {'tickformat': '.1%', 'title': {'text': 'Tracking error'}, 'range': fitted(te)}
    panel['left_px'] = 80
    return panel


def section_figure(panels, height=520, page_px=1000):
    """The charts of one section side by side in one figure (the web app's grid of 2 or 3
    charts), each with its title, subtitle and legend; the figure fills the page width.
    The gap between charts leaves room, on a page of `page_px` pixels, for the right axis of
    a chart and the left axis labels of the next one (plotly doesn't size it by itself)."""
    from plotly.subplots import make_subplots
    n = len(panels)
    gap = max([(55 if before['yaxis2'] is not None else 15) + after['left_px']
               for before, after in zip(panels, panels[1:])] or [0])
    titles = [f"<b>{_escape(p['title'])}</b>"
              + (f"<br><span style='font-size:11px;color:{MUTED_COLOR}'>{_escape(p['subtitle'])}</span>"
                 if p['subtitle'] else '') for p in panels]
    fig = make_subplots(rows=1, cols=n, subplot_titles=titles, horizontal_spacing=min(max(gap / page_px, 0.05), 0.2),
                        specs=[[{'secondary_y': p['yaxis2'] is not None} for p in panels]])
    rotated = any(p['rotated'] for p in panels)
    for k, p in enumerate(panels, start=1):
        legend = 'legend' if k == 1 else f'legend{k}'
        secondary = p['yaxis2'] is not None
        for trace, right in p['traces']:
            trace.update(legend=legend, showlegend=p['legend'])
            fig.add_trace(trace, row=1, col=k, secondary_y=right if secondary else None)
        fig.update_xaxes(p['xaxis'], row=1, col=k)
        fig.update_yaxes(p['yaxis'], row=1, col=k, secondary_y=False)
        if secondary:
            fig.update_yaxes(p['yaxis2'], row=1, col=k, secondary_y=True)
        # its legend under the chart, below the slanted asset names when there are some
        domain = fig.get_subplot(1, k).xaxis.domain
        fig.update_layout({legend: {'orientation': 'h', 'x': domain[0], 'xanchor': 'left',
                                    'y': -0.3 if p['rotated'] else -0.1, 'yanchor': 'top',
                                    'bgcolor': 'rgba(0,0,0,0)'}})
    fig.update_annotations(font_size=13, yshift=8)
    fig.update_xaxes(gridcolor='#333', zerolinecolor='#555', automargin=True)
    fig.update_yaxes(gridcolor='#333', zerolinecolor='#555', automargin=True)
    # showlegend: with a chart without legend (one series), plotly would hide all the others
    fig.update_layout(height=height, barmode='group', bargap=0.25, hovermode='closest', showlegend=True,
                      plot_bgcolor='black', paper_bgcolor='black', font_color='white',
                      margin={'l': 10, 'r': 10, 't': 80, 'b': 130 if rotated else 70})
    return fig


PNL_SERIES = [{'name': 'Buy and hold', 'column': 'Profit and Loss (Buy and Hold)'},
              {'name': 'Rebalanced', 'column': 'Profit and Loss (Rebalanced)'}]


def _pnl_line(frame):
    """'Total: buy and hold x · rebalanced y' from the 'Total' row"""
    try:
        held, rebalanced = (frame.loc['Total', s['column']] for s in PNL_SERIES)
        return f'Total: buy and hold {held:,.2f} · rebalanced {rebalanced:,.2f}'
    except (KeyError, TypeError, ValueError):
        return None


def _total(frame, column):
    try:
        value = frame.loc['Total', column]
        return float(value) if pd.notna(value) else None
    except (KeyError, TypeError, ValueError):
        return None


def display_risk_contribution(contribution, excess, benchmark, mode='Chart', scale='Normalized'):
    """Sections 'Performance and Risk Contribution' and 'Excess P&L and TE Contribution',
    as charts or tables. `contribution`: Weight, P&L (buy and hold, rebalanced), Vol
    Contribution, Idiosyncratic Risk, Correlation, with a 'Total' row; `excess`: Active
    Weight, excess P&L, the tracking-error parts and Beta Contribution."""
    from IPython.display import Markdown, display
    charts = str(mode).lower() == 'chart'

    vol = _total(contribution, 'Vol Contribution')
    display(Markdown('### Performance and Risk Contribution'
                     + (f'\nEx-ante volatility: {vol / 100:.2%}' if vol is not None else '')))
    if charts:
        section_figure([
            risk_decomposition_panel(contribution, 'Weight', 'Weight', 'Volatility contribution',
                                     'Volatility contribution: idiosyncratic and correlation', scale),
            frame_bars_panel(contribution, PNL_SERIES, 'P&L by asset', _pnl_line(contribution)),
        ]).show()
    else:
        display(display_scrollable_df(contribution))

    te = _total(excess, 'Vol Contribution')
    display(Markdown('### Excess P&L and TE Contribution'
                     + (f'\nEx-ante tracking error to {benchmark}: {te / 100:.2%}' if te is not None else '')))
    if charts:
        beta = _total(excess, 'Beta Contribution')
        section_figure([
            risk_decomposition_panel(excess, 'Active Weight', 'Active weight', 'Tracking error contribution',
                                     'Tracking error contribution', scale),
            frame_bars_panel(excess, PNL_SERIES, f'Excess P&L vs {benchmark}', _pnl_line(excess)),
            frame_bars_panel(excess, [{'name': 'Beta contribution', 'column': 'Beta Contribution'}],
                             'Beta contribution', f'Total: {beta:,.2f}' if beta is not None else None,
                             colors=[CHART_PALETTE[4]], sort_by='Beta contribution'),
        ]).show()
    else:
        display(display_scrollable_df(excess))


def display_ex_ante(ex_ante, fund, benchmark, mode='Chart'):
    """Section 'Ex Ante Metrics': volatility vs tracking error of every allocation, and
    their beta to the benchmark, as charts or a table"""
    from IPython.display import Markdown, display
    display(Markdown('### Ex Ante Metrics'))
    if str(mode).lower() == 'chart':
        section_figure([
            ex_ante_scatter_panel(ex_ante, fund, benchmark),
            frame_bars_panel(ex_ante, [{'name': 'Beta', 'column': 'Beta Ex Ante'}], 'Beta by allocation',
                             f'Ex-ante beta to {benchmark}', group=False, colors=[CHART_PALETTE[4]]),
        ]).show()
    else:
        display(display_scrollable_df(ex_ante))


def get_expected_metrics(returns,dataframe):
    portfolio=RiskAnalysis(returns)
    allocation_dict={}

    for idx in dataframe.index:
        allocation_dict[idx]=dataframe.loc[idx].to_numpy()

    metrics={}
    metrics['Expected Returns']={}
    metrics['Expected Volatility']={}
    metrics['Sharpe Ratio']={}

    for key in allocation_dict:

        metrics['Expected Returns'][key]=(np.round(portfolio.performance(allocation_dict[key]), 4))
        metrics['Expected Volatility'][key]=(np.round(portfolio.variance(allocation_dict[key]), 4))
        sharpe_ratio=np.round(portfolio.performance(allocation_dict[key])/portfolio.variance(allocation_dict[key]),2)
        metrics['Sharpe Ratio'][key]=sharpe_ratio

    indicators = pd.DataFrame(metrics,index=allocation_dict.keys())

    return indicators.T.round(4)
    
def rebalanced_time_series(prices,dataframe,frequency='Monthly'):

    portfolio_returns=pd.DataFrame()

    for key in dataframe.index:
        portfolio_returns['Buy and Hold '+key]=buy_and_hold(prices, dataframe.loc[key]).sum(axis=1)
        portfolio_returns['Rebalanced '+key]=rebalanced_portfolio(prices, dataframe.loc[key],frequency=frequency).sum(axis=1)

    portfolio_returns.index.name='Date'
    
    return portfolio_returns

def _ytd_return(levels):
    """Return since the previous year's last close (YTD includes the first
    trading day of the year). Falls back to the first close of the year when
    the history starts this year."""
    year_start = datetime.datetime(max(levels.index.year), 1, 1)
    this_year = levels.loc[year_start:]
    before = levels[levels.index < year_start]
    base = before.ffill().iloc[-1] if len(before) else this_year.iloc[0]
    if isinstance(base, pd.Series):
        base = base.fillna(this_year.bfill().iloc[0])
    return this_year.iloc[-1] / base - 1


def rebalanced_metrics(portfolio_returns):

    ret=portfolio_returns.iloc[-1]/portfolio_returns.iloc[0]-1
    ytd=(1+ret)**(365/(portfolio_returns.index[-1]-portfolio_returns.index[0]).days)-1
    ret_ytd=_ytd_return(portfolio_returns)

    perfs=pd.concat([ret,ret_ytd,ytd],axis=1)
    perfs.columns=['Returns since '+ pd.to_datetime(portfolio_returns.index[0], format='%Y-%d-%m').strftime("%Y-%m-%d"),
              'Returns since '+datetime.datetime(max(portfolio_returns.index.year), 1, 1).strftime("%Y-%m-%d"),
              'Annualized Returns']
    
    return perfs.T.round(4)

    
def get_portfolio_risk(dataframe,prices,portfolio_returns,benchmark):

    allocation_dict={}
    
    returns=prices.pct_change(fill_method=None)
    
    for idx in dataframe.index:
        allocation_dict[idx]=dataframe.loc[idx].to_numpy()


    tracking_error_daily={}
    tracking_error_monthly={}
    monthly_returns=prices.resample('ME').last().iloc[-180:].pct_change()

    # Realized (ex-post) tracking error of each 'Buy and Hold X' / 'Rebalanced X'
    # series vs the benchmark's series of the same kind -- the two differ once
    # weights drift. Ex-ante (static weights on asset returns) only when the
    # series aren't in portfolio_returns.
    daily_levels = portfolio_returns.pct_change(fill_method=None)
    monthly_levels = portfolio_returns.resample('ME').last().pct_change(fill_method=None)

    for key in allocation_dict:
        if key not in allocation_dict or benchmark not in allocation_dict:
            continue

        for kind in ('Buy and Hold ', 'Rebalanced '):
            name, bench_name = kind + key, kind + benchmark
            if name in portfolio_returns.columns and bench_name in portfolio_returns.columns:
                tracking_error_daily[name] = (daily_levels[name] - daily_levels[bench_name]).std() * np.sqrt(252)
                tracking_error_monthly[name] = (monthly_levels[name] - monthly_levels[bench_name]).std() * np.sqrt(12)
            else:
                active = allocation_dict[key] - allocation_dict[benchmark]
                tracking_error_daily[name] = RiskAnalysis(returns).variance(active)
                tracking_error_monthly[name] = RiskAnalysis(monthly_returns).variance(active)/np.sqrt(252)*np.sqrt(12)

    tracking_error_daily=pd.DataFrame(tracking_error_daily.values(),index=tracking_error_daily.keys(),columns=['Tracking Error (daily)'])
    tracking_error_monthly=pd.DataFrame(tracking_error_monthly.values(),index=tracking_error_monthly.keys(),columns=['Tracking Error (Monthly)'])

    dates_drawdown=((portfolio_returns-portfolio_returns.cummax())/portfolio_returns.cummax()).idxmin().dt.date

    vol=portfolio_returns.pct_change(fill_method=None).iloc[:].std()*np.sqrt(252)
    monthly_vol=portfolio_returns.resample('ME').last().iloc[:].pct_change(fill_method=None).std()*np.sqrt(12)

    drawdown=pd.DataFrame((((portfolio_returns-portfolio_returns.cummax()))/portfolio_returns.cummax()).min())
    Q=0.05
    cvar=-monthly_vol*norm.pdf(norm.ppf(Q))/Q    # normal expected shortfall, closed form

    risk=pd.concat([vol,tracking_error_daily,monthly_vol,tracking_error_monthly,cvar,drawdown,dates_drawdown],axis=1).round(4)
    risk.columns=['Annualized Volatility (daily)','TEV (daily)',
                  'Annualized Volatility (Monthly)','TEV (Monthly)',
                  'CVar Parametric '+str(int((1-Q)*100))+'%',
                  'Max Drawdown','Date of Max Drawdown']
    
    return risk.T.round(4)
    
def get_asset_returns(prices):
    
    ret=prices.iloc[-1]/prices.iloc[0]-1
    ytd=(1+ret)**(365/(prices.index[-1]-prices.index[0]).days)-1
    ret_ytd=_ytd_return(prices)

    perfs=pd.concat([ret,ret_ytd,ytd],axis=1)
    perfs.columns=['Returns since '+ pd.to_datetime(prices.index[0], format='%Y-%d-%m').strftime("%Y-%m-%d"),
              'Returns since '+datetime.datetime(max(prices.index.year), 1, 1).strftime("%Y-%m-%d"),
              'Annualized Returns']
    
    return perfs.T.round(4)

def get_asset_risk(prices):

    dates_drawdown=((prices-prices.cummax())/prices.cummax()).idxmin().dt.date
    
    # windows match the labels below: 1Y of daily returns (252 + 1 prices),
    # 3Y of weekly (156 + 1), 5Y of monthly (60 + 1), whole history monthly
    vol=prices.pct_change(fill_method=None).iloc[-253:].std()*np.sqrt(252)
    weekly_vol=prices.resample('W').last().iloc[-157:].pct_change(fill_method=None).std()*np.sqrt(52)
    monthly_vol_5Y=prices.resample('ME').last().iloc[-61:].pct_change(fill_method=None).std()*np.sqrt(12)
    monthly_vol_all=prices.resample('ME').last().pct_change(fill_method=None).std()*np.sqrt(12)

    drawdown=pd.DataFrame((((prices-prices.cummax()))/prices.cummax()).min())
    Q=0.05
    cvar=-monthly_vol_all*norm.pdf(norm.ppf(Q))/Q    # normal expected shortfall, closed form

    risk=pd.concat([vol,weekly_vol,monthly_vol_5Y,monthly_vol_all,cvar,drawdown,dates_drawdown],axis=1).round(4)
    risk.columns=['Annualized Volatility (daily)',
    'Annualized Volatility 3Y (Weekly)',
    'Annualized Volatility 5Y (Monthly)','Annualized Volatility since '+str(prices.index[0].year) +' (Monthly)',
    'CVar Parametric '+str(int((1-Q)*100))+'%','Max Drawdown','Date of Max Drawdown']
    
    
    return risk.T.round(4)

def get_yearly_metrics(portfolio_returns,fund='Fund',bench='Bitcoin'):

    portfolio_returns = portfolio_returns[[fund, bench]].ffill()
    portfolio_returns_pct = portfolio_returns.pct_change(fill_method=None)

    year_returns = {}
    year_vol = {}
    year_tracking_error = {}
    year_sharpe_ratio = {}

    years = sorted(portfolio_returns.index.strftime('%Y').unique())

    for i, year in enumerate(years):
        mask_curr = portfolio_returns.index.strftime('%Y') == year
        temp = portfolio_returns_pct.loc[mask_curr]
        temp_prices = portfolio_returns.loc[mask_curr]

        if len(temp_prices) < 2:
            continue  

        if i > 0:
            prev_mask = portfolio_returns.index.strftime('%Y') == years[i - 1]
            prev_prices = portfolio_returns.loc[prev_mask]
            if not prev_prices.empty:
                first_price = prev_prices.iloc[-1]
            else:
                first_price = temp_prices.iloc[0]
        else:
            first_price = temp_prices.iloc[0]

        last_price = temp_prices.iloc[-1]

        perf_year = last_price / first_price - 1
        year_returns[year] = perf_year

        vol = temp.std() * np.sqrt(252)
        year_vol[year] = vol

        tracking_error = (temp[fund] - temp[bench]).std() * np.sqrt(252)
        year_tracking_error[year] = tracking_error

        sharpe = perf_year / vol
        year_sharpe_ratio[year] = sharpe

    year_returns_df = pd.DataFrame(year_returns).round(4)
    year_vol_df = pd.DataFrame(year_vol).round(4)
    year_tracking_error_df = pd.DataFrame.from_dict(
        year_tracking_error, orient='index', columns=['Tracking Error']
    ).round(4)
    year_sharpe_ratio_df = pd.DataFrame(year_sharpe_ratio).round(4)

    return year_returns_df, year_vol_df, year_tracking_error_df, year_sharpe_ratio_df

def get_monthly_metrics(portfolio_returns, fund='Fund', bench='Bitcoin'):
    portfolio_returns = portfolio_returns[[fund, bench]].ffill()
    portfolio_returns_pct = portfolio_returns.pct_change(fill_method=None)

    month_returns = {}
    month_vol = {}
    month_tracking_error = {}
    month_sharpe_ratio = {}

    month_years = sorted(portfolio_returns.index.strftime('%Y-%m').unique())

    for i, month in enumerate(month_years):

        mask_curr = portfolio_returns.index.strftime('%Y-%m') == month
        temp = portfolio_returns_pct.loc[mask_curr]
        temp_prices = portfolio_returns.loc[mask_curr]

        if len(temp_prices) < 2:
            continue  
        if i > 0:
            prev_mask = portfolio_returns.index.strftime('%Y-%m') == month_years[i - 1]
            prev_prices = portfolio_returns.loc[prev_mask]
            if not prev_prices.empty:
                first_price = prev_prices.iloc[-1]  
            else:
                first_price = temp_prices.iloc[0]
        else:
            first_price = temp_prices.iloc[0]

        last_price = temp_prices.iloc[-1]

        perf_month = last_price / first_price - 1
        month_returns[month] = perf_month

        vol = temp.std() * np.sqrt(252)
        month_vol[month] = vol

        tracking_error = (temp[fund] - temp[bench]).std() * np.sqrt(252)
        month_tracking_error[month] = tracking_error

        # annualize the month's return to match the annualized volatility
        sharpe = ((1 + perf_month) ** 12 - 1) / vol
        month_sharpe_ratio[month] = sharpe

    month_returns_df = pd.DataFrame(month_returns).round(4)
    month_vol_df = pd.DataFrame(month_vol).round(4)
    month_tracking_error_df = pd.DataFrame.from_dict(
        month_tracking_error, orient='index', columns=['Tracking Error']
    ).round(4)
    month_sharpe_ratio_df = pd.DataFrame(month_sharpe_ratio).round(4)

    return month_returns_df, month_vol_df, month_tracking_error_df, month_sharpe_ratio_df
    
def get_calendar_graph(performance_fund,fund='Fund',benchmark='Bitcoin',freq='Year'):

    dico_fig={}
    if freq=='Year':
        metrics = get_yearly_metrics(performance_fund,fund=fund,bench=benchmark)
    else:
        metrics = get_monthly_metrics(performance_fund,fund=fund,bench=benchmark)
        
    titles = [
        f"Returns by {freq}",
        f"Volatility by {freq}",
        f"Tracking Error by {freq}",
        f"Sharpe Ratio by {freq}"
    ]
    
    for i, title in enumerate(titles):
        # returns, volatility and tracking error in %, the Sharpe ratio as a number
        fmt = ".3f" if title == f"Sharpe Ratio by {freq}" else ".2%"

        if title!=f"Tracking Error by {freq}":
            df = metrics[i].T  # <-- no transpose
            fig = px.bar(
                df,
                x=df.index,  # years on x-axis
                y=df.columns,
                barmode="group",
                title=title,
                labels={"value": "Value", "variable": "Asset", "x": "Year"}
            )
    
            fig.update_layout(
                plot_bgcolor="black",
                paper_bgcolor="black",
                font_color="white",
                title_font=dict(size=20),
                legend=dict(title="Legend")
            )
    
            fig.update_traces(
                textfont=dict(family="Arial Narrow", size=15),
                hovertemplate="Year: %{x}<br>%{y:" + fmt + "}<extra></extra>")


        else:
            
            df = metrics[i]
            fig = px.bar(df, x=df.index, y=df.columns,
                         barmode="group",  # use "overlay" to overlap instead
                         title=f"Tracking Error by {freq}",
                         labels={"value": "Value", "Year": "Year", "variable": "Asset"})
            
            # fig.update_layout(xaxis=dict(dtick=1))
            fig.update_layout(
                plot_bgcolor="black",
                paper_bgcolor="black",
                font_color="white",
                title_font=dict(size=20),
                legend=dict(title="Legend")
            )            
            
            fig.update_traces(
                textfont=dict(family="Arial Narrow", size=15),
                hovertemplate="Year: %{x}<br>%{y:" + fmt + "}<extra></extra>")

        fig.update_yaxes(tickformat=fmt)

        dico_fig[title]=fig
        
    return dico_fig
            
def frontier_data(returns, dataframe, cons=None, points=100):
    """Efficient frontier (unconstrained and, with `cons`, constrained) and
    the return / volatility / Sharpe ratio of each allocation of `dataframe`.

    Returns (indicators, frontier, frontier_constrained or None).
    """
    portfolio = RiskAnalysis(returns)
    _, frontier_returns, frontier_risks, frontier_sharpe_ratio = portfolio.efficient_frontier(points=points)

    frontier = pd.DataFrame({
        "Returns": frontier_returns,
        "Volatility": frontier_risks,
        "Sharpe Ratio": frontier_sharpe_ratio,
    })

    frontier_c = None
    if cons:
        _, returns_c, risks_c, sharpe_c = portfolio.efficient_frontier(constraints=cons, points=points)
        frontier_c = pd.DataFrame({
            "Returns": returns_c,
            "Volatility": risks_c,
            "Sharpe Ratio": sharpe_c,
        })

    metrics = {'Returns': {}, 'Volatility': {}, 'Sharpe Ratio': {}}
    for key in dataframe.index:
        weights = dataframe.loc[key].to_numpy()
        metrics['Returns'][key] = np.round(portfolio.performance(weights), 4)
        metrics['Volatility'][key] = np.round(portfolio.variance(weights), 4)
        metrics['Sharpe Ratio'][key] = np.round(metrics['Returns'][key] / metrics['Volatility'][key], 4)

    indicators = pd.DataFrame(metrics, index=dataframe.index).T

    return indicators, frontier, frontier_c


def get_frontier(returns,dataframe,cons=None):
    """frontier_data drawn as a Plotly chart: (indicators, figure)"""
    indicators, frontier, frontier_c = frontier_data(returns, dataframe, cons)
    if frontier_c is None and cons is not None:
        frontier_c = frontier.copy()          # an empty constraint list: same frontier, still drawn
    if frontier_c is not None:
        frontier_c = frontier_c.rename(columns=lambda c: c + " Constrained")
    metrics = {'Returns': indicators.loc['Returns'].to_dict(),
               'Volatility': indicators.loc['Volatility'].to_dict(),
               'Sharpe Ratio': indicators.loc['Sharpe Ratio'].to_dict()}
    weight_matrix = {idx: None for idx in dataframe.index}

    # fig = px.scatter(
    #     frontier,
    #     y="Returns",
    #     x="Volatility",
    #     color="Sharpe Ratio",
    #     color_continuous_scale='blues',
    # )

    
    fig = go.Figure()

    fig.add_scatter(
        x=frontier['Volatility'],
        y=frontier['Returns'],
        mode='markers',
        marker=dict(
            color=frontier['Sharpe Ratio'],
            colorscale='Blues'
        ),
        customdata=frontier[['Sharpe Ratio']],  # 👈 extra data
        hovertemplate=
            "Volatility: %{x}<br>" +
            "Returns: %{y}<br>" +
            "Sharpe: %{customdata[0]}<extra></extra>",
        name='Efficient Frontier'
    )

    if frontier_c is not None:
        fig.add_scatter(
            x=frontier_c['Volatility Constrained'],
            y=frontier_c['Returns Constrained'],
            mode='markers',
            marker=dict(
                color=frontier_c['Sharpe Ratio Constrained'],
                colorscale='Reds',
                size=4,
                opacity=0.6,
                line=dict(width=0.5, color='DarkRed')
            ),
            customdata=frontier_c[['Sharpe Ratio Constrained']],
            hovertemplate=
                "Volatility: %{x}<br>" +
                "Returns: %{y}<br>" +
                "Sharpe: %{customdata[0]:.2f}<extra></extra>",
            name='Frontier Constrained',
            showlegend=True
        )
        
    for key in weight_matrix:
    
        fig.add_scatter(
            x=[metrics["Volatility"][key]],
            y=[metrics["Returns"][key]],
            mode="markers",
            text=[key],  # 👈 pass it here
            customdata=[[metrics['Sharpe Ratio'][key]]],
            hovertemplate=
                "Volatility: %{x}<br>" +
                "Returns: %{y}<br>" +
                "Sharpe: %{customdata[0]:.2f}<br>" +
                "Portfolio: %{text}<extra></extra>",
            marker=dict(color="orange", size=8, symbol="x"),
            name=key,
            showlegend=False
        )
    if 'Optimal Portfolio' in metrics['Volatility']:   # highlighted in red when the grid has it
        fig.add_scatter(
            x=[metrics["Volatility"]['Optimal Portfolio']],
            y=[metrics["Returns"]['Optimal Portfolio']],
            mode="markers",
            text=['Optimal Portfolio'],  # 👈 pass it here
            customdata=[[metrics['Sharpe Ratio']['Optimal Portfolio']]],
            hovertemplate=
                "Volatility: %{x}<br>" +
                "Returns: %{y}<br>" +
                "Sharpe: %{customdata[0]:.2f}<br>" +
                "Portfolio: %{text}<extra></extra>",
            marker=dict(color="red", size=8, symbol="x"),
            name='Optimal Portfolio',
            showlegend=False
        )

    fig.update_layout(
        showlegend=False, 
        hoverlabel_namelength=-1,
        font=dict(
            family="Arial Narrow",
            size=14,
            color="white" 
        ), xaxis_title="Volatility", yaxis_title="Expected Return",
        plot_bgcolor="black", 
        paper_bgcolor="black"  
    )
    
    fig.update_layout(showlegend=True)
    fig.update_layout(hoverlabel_namelength=-1)

    return indicators,fig

def read_excel_from_url(url,index_col=None):
        try:
            response = requests.get(url)
            response.raise_for_status()  # raises HTTPError for 4xx / 5xx
    
            return pd.read_excel(BytesIO(response.content), index_col=index_col)
    
        except requests.exceptions.HTTPError as e:
            # File not found (404) or server error
            print(f"HTTP error while downloading {url}: {e}")
    
        except ValueError as e:
            # File exists but is not a valid Excel file
            print(f"Invalid Excel file at {url}: {e}")
    
        except RequestException as e:
            # Network issues, timeout, DNS, etc.
            print(f"Request failed for {url}: {e}")
    
        return None      