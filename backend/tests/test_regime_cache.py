"""HMM regime fits and index prices cached on disk (src/Regime.py), so a restarted backend or
notebook kernel doesn't refit"""
import numpy as np
import pandas as pd
import pytest

from src import Regime


@pytest.fixture
def disk_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(Regime, 'CACHE_DIR', str(tmp_path))
    Regime._regime_cache.clear()
    yield tmp_path
    Regime._regime_cache.clear()


@pytest.fixture
def index_prices():
    dates = pd.bdate_range('2015-01-01', periods=600)
    return pd.Series(100 * np.exp(np.cumsum(np.random.default_rng(0).normal(0, 0.01, 600))), index=dates)


def test_fit_is_reused_after_a_restart(disk_cache, index_prices, monkeypatch):
    fits = []

    def fake_model(features, ref, *args, **kwargs):
        fits.append(1)
        return {'regimes': pd.Series(0, index=features.index)}

    monkeypatch.setattr(Regime, 'run_regime_model', fake_model)
    settings = Regime.default_settings()
    first = Regime.fit_regimes(settings, index_prices=index_prices)
    Regime._regime_cache.clear()   # as a restarted backend / kernel
    second = Regime.fit_regimes(settings, index_prices=index_prices)
    assert len(fits) == 1
    pd.testing.assert_series_equal(first['regimes'], second['regimes'])

    # new index data: the fit is computed again
    Regime.fit_regimes(settings, index_prices=index_prices.iloc[:-1])
    assert len(fits) == 2


def test_damaged_cache_file_is_refitted(disk_cache, index_prices, monkeypatch):
    monkeypatch.setattr(Regime, 'run_regime_model',
                        lambda features, *a, **k: {'regimes': pd.Series(1, index=features.index)})
    Regime.fit_regimes(Regime.default_settings(), index_prices=index_prices)
    for path in disk_cache.iterdir():
        path.write_bytes(b'not a pickle')
    Regime._regime_cache.clear()
    assert Regime.fit_regimes(Regime.default_settings(), index_prices=index_prices)['regimes'].eq(1).all()


def test_index_prices_loaded_once_a_day(disk_cache, index_prices, monkeypatch):
    calls = []

    def fake_close(tickers, start, end):
        calls.append(tickers)
        return index_prices.to_frame('^GSPC')

    monkeypatch.setattr(Regime.Yahoo_API, 'get_close', fake_close)
    a = Regime.load_index_prices('^GSPC', '2005-01-01')
    b = Regime.load_index_prices('^GSPC', '2005-01-01')
    assert len(calls) == 1
    pd.testing.assert_series_equal(a, b)
    Regime.clear_regime_cache()
    assert list(disk_cache.iterdir()) == []


def _walk_forward_settings():
    s = Regime.default_settings()
    s.update(n_init=1, n_iter=50, refit='Monthly', train_start='2015-01-01', train_end='2017-12-31')
    return s


def _index(days):
    dates = pd.bdate_range('2015-01-01', '2018-03-30')[:days]
    rng = np.random.default_rng(7)
    return pd.Series(100 * np.exp(np.cumsum(rng.normal(0.0003, 0.011, len(dates)))), index=dates)


def test_new_day_reuses_the_earlier_fits_and_matches_a_full_refit(disk_cache, monkeypatch):
    """A new day inside a month: every HMM fit is reused, only the filtering runs again, and the
    regimes are the same as those of a refit from scratch"""
    calls = []
    real_fit = Regime.fit_hmm

    def counting_fit(*args, **kwargs):
        calls.append(1)
        return real_fit(*args, **kwargs)

    monkeypatch.setattr(Regime, 'fit_hmm', counting_fit)
    full = _index(10_000)                    # up to 2018-03-30
    settings = _walk_forward_settings()
    Regime.fit_regimes(settings, index_prices=full.iloc[:-1])
    fits_before = len(calls)
    assert fits_before >= 3                  # the training fit + the monthly refits of 2018

    incremental = Regime.fit_regimes(settings, index_prices=full)
    assert len(calls) == fits_before         # 2018-03-30 adds no refit date: nothing refitted

    Regime.clear_regime_cache()              # from scratch
    scratch = Regime.fit_regimes(settings, index_prices=full)
    assert len(calls) == 2 * fits_before
    pd.testing.assert_series_equal(incremental['regimes'], scratch['regimes'])
    pd.testing.assert_frame_equal(incremental['probs'], scratch['probs'])


def test_new_refit_date_fits_only_the_new_model(disk_cache, monkeypatch):
    calls = []
    real_fit = Regime.fit_hmm
    monkeypatch.setattr(Regime, 'fit_hmm', lambda *a, **k: calls.append(1) or real_fit(*a, **k))
    full = _index(10_000)
    settings = _walk_forward_settings()
    Regime.fit_regimes(settings, index_prices=full.loc[:'2018-02-27'])
    before = len(calls)
    Regime.fit_regimes(settings, index_prices=full.loc[:'2018-03-01'])   # crosses the February month end
    assert len(calls) == before + 1


def test_fast_forward_filter_matches_the_log_space_filter():
    from scipy.special import logsumexp
    rng = np.random.default_rng(3)
    X = np.concatenate([rng.normal(0, 1, (300, 2)), rng.normal(3, 2, (300, 2)), rng.normal(-2, 0.5, (300, 2))])
    model, scaler, _ = Regime.fit_hmm(X, 3, n_iter=50, n_init=1)
    Z = scaler.transform(X)
    log_b = Regime.emission_loglik(model, Z)
    log_a = np.log(np.maximum(model.transmat_, 1e-300))
    log_alpha = np.empty_like(log_b)
    a = np.log(np.maximum(model.startprob_, 1e-300)) + log_b[0]
    log_alpha[0] = a - logsumexp(a)
    for t in range(1, len(Z)):
        a = logsumexp(log_alpha[t - 1][:, None] + log_a, axis=0) + log_b[t]
        log_alpha[t] = a - logsumexp(a)
    np.testing.assert_allclose(Regime.forward_filter(model, Z), np.exp(log_alpha), atol=1e-10)
