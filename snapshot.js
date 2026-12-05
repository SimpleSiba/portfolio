// Tablet snapshot, version 1 (pure). Field-by-field contract: docs/TABLET_SNAPSHOT.md.
// Never change the meaning of a v1 field. Adding a field is fine; anything else needs "v": 2.
import { txType } from './calc.js';
import { cpiOn, dividendForecast, sellAllEstimate, IL_CG_RATE } from './tax.js';

const rd = (v, d = 2) => (v == null || !isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

// pf: portfolio(); txns: all transactions; cash: meta.cash; fx: {rate, date, source}; hist: buildHistory() or null;
// rate(date): official rate lookup or null-returning; cpi: {'YYYY-MM': index} or null; today: 'YYYY-MM-DD'.
export function buildSnapshot({ pf, txns, cash, fx, hist, rate, cpi, today, madeAt = new Date().toISOString() }) {
  const open = pf.holdings.filter((h) => !h.closed);
  const cpiNow = cpiOn(cpi, today);
  const positions = open.map((h) => ({
    ticker: h.ticker,
    shares: rd(h.shares, 6),
    costUsd: rd(h.costUsd),
    costIls: rd(h.costIls),
    lots: h.lots.map((m) => {
      const cB = cpiOn(cpi, m.lot.date);
      return {
        date: m.lot.date,
        shares: rd(m.openShares, 6),
        costUsd: rd(m.costUsd),
        costIls: rd(m.costIls),
        taxCostIls: rd(m.costUsd * (rate(m.lot.date) || m.lot.fxAtBuy)),
        cpiFactor: cB > 0 && cpiNow > 0 ? rd(Math.max(1, cpiNow / cB), 6) : null,
      };
    }).sort((a, b) => a.date.localeCompare(b.date)),
  }));

  const t = pf.total;
  const totals = {
    openCostUsd: rd(t.costUsd), openCostIls: rd(t.costIls),
    realizedUsd: rd(t.realizedUsd), realizedIls: rd(t.realizedIls),
    dividendsUsd: rd(t.divUsd), dividendsIls: rd(t.divIls),
    investedAllUsd: rd(t.investedAllUsd), investedAllIls: rd(t.investedAllIls),
  };

  const payments = txns.filter((x) => txType(x) === 'div').sort((a, b) => a.date.localeCompare(b.date)).map((x) => ({
    date: x.date, ticker: x.ticker, grossUsd: rd(x.grossUsd), taxUsd: rd(x.taxUsd || 0), rate: rd(rate(x.date) || x.fx, 4),
  }));
  const sharesNow = Object.fromEntries(open.map((h) => [h.ticker, h.shares]));
  const perTicker = Object.fromEntries(Object.entries(dividendForecast(txns, sharesNow, today)).map(([k, v]) => [k, rd(v)]));
  const nextUsd = Object.values(perTicker).reduce((a, v) => a + v, 0);

  let history = null;
  if (hist && hist.dates?.length) {
    const n = hist.dates.filter((d) => d < today).length; // closed days only: the tablet adds today itself
    const cut = (arr, d = 2) => arr.slice(0, n).map((v) => rd(v, d));
    history = {
      benchmark: 'SPY', benchmarkTotalReturn: !!hist.benchTr, missing: hist.missing || [],
      dates: hist.dates.slice(0, n),
      valueUsd: cut(hist.valueUsd), valueIls: cut(hist.valueIls),
      investedUsd: cut(hist.investedUsd), investedIls: cut(hist.investedIls),
      profitUsd: cut(hist.profitUsd), profitIls: cut(hist.profitIls),
      twrUsd: cut(hist.twrUsd, 4), twrIls: cut(hist.twrIls, 4),
      benchIdxUsd: cut(hist.benchIdxUsd, 4), benchIdxIls: cut(hist.benchIdxIls, 4),
    };
  }

  let taxEstimate = null;
  if (fx?.rate > 0) {
    const lots = open.flatMap((h) => h.lots.map((m) => ({ ticker: h.ticker, date: m.lot.date, shares: m.openShares, costUsd: m.costUsd, fxAtBuy: m.lot.fxAtBuy })));
    const prices = Object.fromEntries(open.filter((h) => h.price > 0).map((h) => [h.ticker, h.price]));
    const e = sellAllEstimate(lots, prices, fx.rate, rate, cpi, today);
    taxEstimate = { prices, usdIls: fx.rate, valueIls: rd(e.value), gainIls: rd(e.gain), taxIls: rd(e.tax), afterTaxIls: rd(e.after),
      taxRate: IL_CG_RATE, usedCpi: e.usedCpi, lotsWithoutPrice: e.missing };
  }

  return {
    v: 1,
    madeAt,
    fx: fx?.rate > 0 ? { usdIls: fx.rate, date: fx.date || null, source: fx.source || null } : null,
    positions,
    cash: cash ? { usd: rd(cash.USD || 0), ils: rd(cash.ILS || 0), asOf: cash.asOf || null } : null,
    totals,
    dividends: { payments, forecastNext12mUsd: { total: rd(nextUsd), perTicker } },
    taxEstimate,
    history,
  };
}

// What decides whether the snapshot changed (time and live-price parts left out).
export const snapshotKey = (s) => JSON.stringify({ ...s, madeAt: null, taxEstimate: s.taxEstimate ? 1 : 0, fx: s.fx ? 1 : 0 });
