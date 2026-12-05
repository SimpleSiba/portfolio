// Tax-year maths: every sale split into the buy lots it closed (FIFO), dividends, fees.
// Pure functions — rates and CPI are passed in as lookups so this is easy to test.
// Not tax advice: figures are inputs for an accountant, not a filed return.

const EPS = 1e-9;
const ty = (t) => t.type || 'buy';
export const yearOf = (iso) => +iso.slice(0, 4);

// Held "more than one year" (US long-term): sold after the same calendar date one year later.
export function isLongTerm(buyDate, sellDate) {
  const [y, m, d] = buyDate.split('-');
  return sellDate > `${+y + 1}-${m}-${d}`;
}

// Israeli "known index" on a date: the CPI published by then. Index for month M is published on the 15th of M+1.
export function knownCpiMonth(iso) {
  let [y, m, d] = iso.split('-').map(Number);
  m -= d >= 15 ? 1 : 2;
  while (m < 1) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, '0')}`;
}
export const cpiOn = (cpi, iso) => (cpi ? cpi[knownCpiMonth(iso)] ?? null : null);

// Israeli real gain, linear-CPI method (simplified): inflation part of the cost is tax-free;
// it can wipe out a gain but not create a loss. A nominal loss stays as it is.
export function realGainCpi(costIls, proceedsIls, cpiBuy, cpiSell) {
  const nominal = proceedsIls - costIls;
  if (!(cpiBuy > 0) || !(cpiSell > 0)) return { inflation: null, real: null };
  const inflation = Math.max(0, costIls * (cpiSell / cpiBuy - 1));
  const real = nominal < 0 ? nominal : Math.max(0, nominal - inflation);
  return { inflation, real };
}

// rate(date) -> official ILS per USD on that date (or the last business day before). cpi: {'YYYY-MM': index}.
export function taxDetail(txns, rate, cpi = null) {
  const stock = txns.filter((t) => ty(t) === 'buy' || ty(t) === 'sell')
    .sort((a, b) => a.date.localeCompare(b.date) || (ty(a) === 'buy' ? -1 : 1) || (a.time || '').localeCompare(b.time || ''));
  const lots = new Map();
  const sales = [], fees = [];
  for (const t of stock) {
    const fee = t.feesUsd || 0;
    if (fee > 0) fees.push({ date: t.date, ticker: t.ticker, kind: ty(t), usd: fee, ils: fee * (rate(t.date) || 0) });
    if (ty(t) === 'buy') {
      if (!lots.has(t.ticker)) lots.set(t.ticker, []);
      lots.get(t.ticker).push({ t, rem: t.shares, per: (t.shares * t.priceUsd + fee) / t.shares });
      continue;
    }
    const ls = lots.get(t.ticker) || [];
    let q = t.shares;
    const rS = rate(t.date) || t.fx;
    const feePer = fee / t.shares;
    while (q > EPS && ls.length) {
      const l = ls[0], n = Math.min(q, l.rem);
      const rB = rate(l.t.date) || l.t.fxAtBuy;
      const costUsd = n * l.per, proceedsUsd = n * (t.priceUsd - feePer);
      const costIls = costUsd * rB, proceedsIls = proceedsUsd * rS;
      const cB = cpiOn(cpi, l.t.date), cS = cpiOn(cpi, t.date);
      const { inflation, real } = realGainCpi(costIls, proceedsIls, cB, cS);
      sales.push({
        ticker: t.ticker, buyDate: l.t.date, sellDate: t.date, shares: n,
        costUsd, proceedsUsd, gainUsd: proceedsUsd - costUsd, longTerm: isLongTerm(l.t.date, t.date),
        rateBuy: rB, rateSell: rS, costIls, proceedsIls, gainIls: proceedsIls - costIls,
        cpiBuy: cB, cpiSell: cS, inflationIls: inflation, realGainIls: real,
        dollarGainIls: (proceedsUsd - costUsd) * rS, // alternative for dollar assets: gain in USD at the sale-date rate
      });
      l.rem -= n; q -= n;
      if (l.rem <= EPS) ls.shift();
    }
  }
  for (const t of txns) if (ty(t) === 'fx' && t.feesUsd > 0) fees.push({ date: t.date, ticker: 'USD.ILS', kind: 'conversion', usd: t.feesUsd, ils: t.feesUsd * (rate(t.date) || 0) });
  fees.sort((a, b) => a.date.localeCompare(b.date));
  const dividends = txns.filter((t) => ty(t) === 'div').sort((a, b) => a.date.localeCompare(b.date)).map((t) => {
    const r = rate(t.date) || t.fx, tax = t.taxUsd || 0;
    return { date: t.date, ticker: t.ticker, grossUsd: t.grossUsd, taxUsd: tax, netUsd: t.grossUsd - tax, rate: r, grossIls: t.grossUsd * r, taxIls: tax * r };
  });
  return { sales, dividends, fees };
}

const sum = (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0);
export function yearSummary(detail, year) {
  const s = detail.sales.filter((x) => yearOf(x.sellDate) === year);
  const d = detail.dividends.filter((x) => yearOf(x.date) === year);
  const f = detail.fees.filter((x) => yearOf(x.date) === year);
  const hasCpi = s.every((x) => x.realGainIls != null);
  return {
    year, sales: s, dividends: d, fees: f,
    proceedsUsd: sum(s, (x) => x.proceedsUsd), costUsd: sum(s, (x) => x.costUsd), gainUsd: sum(s, (x) => x.gainUsd),
    shortUsd: sum(s.filter((x) => !x.longTerm), (x) => x.gainUsd), longUsd: sum(s.filter((x) => x.longTerm), (x) => x.gainUsd),
    proceedsIls: sum(s, (x) => x.proceedsIls), costIls: sum(s, (x) => x.costIls), gainIls: sum(s, (x) => x.gainIls),
    realGainIls: hasCpi ? sum(s, (x) => x.realGainIls) : null, inflationIls: hasCpi ? sum(s, (x) => x.inflationIls) : null,
    dollarGainIls: sum(s, (x) => x.dollarGainIls),
    divGrossUsd: sum(d, (x) => x.grossUsd), divTaxUsd: sum(d, (x) => x.taxUsd), divGrossIls: sum(d, (x) => x.grossIls), divTaxIls: sum(d, (x) => x.taxIls),
    feesUsd: sum(f, (x) => x.usd), feesIls: sum(f, (x) => x.ils),
  };
}
export const taxYears = (detail) => [...new Set([...detail.sales.map((x) => yearOf(x.sellDate)), ...detail.dividends.map((x) => yearOf(x.date)), ...detail.fees.map((x) => yearOf(x.date))])].sort((a, b) => b - a);

// Rough "if I sold everything today" in ILS: 25% of the combined real gain on open lots (losses offset gains).
// openLots: [{date, shares, costUsd}], price per ticker, today's rate; cpi optional (else nominal gain).
export const IL_CG_RATE = 0.25;
export function sellAllEstimate(openLots, prices, rateNow, rate, cpi, today) {
  let value = 0, gain = 0, missing = 0;
  for (const l of openLots) {
    const p = prices[l.ticker];
    if (!(p > 0)) { missing++; continue; }
    const proceeds = l.shares * p * rateNow, cost = l.costUsd * (rate(l.date) || l.fxAtBuy);
    value += proceeds;
    const { real } = realGainCpi(cost, proceeds, cpiOn(cpi, l.date), cpiOn(cpi, today));
    gain += real ?? proceeds - cost;
  }
  const tax = Math.max(0, gain) * IL_CG_RATE;
  return { value, gain, tax, after: value - tax, missing, usedCpi: !!cpi };
}

// Dividends per share and a next-12-months estimate per ticker (last 12 months' payments per share × shares now).
export function sharesOn(txns, ticker, date) {
  let s = 0;
  for (const t of txns) if (t.ticker === ticker && t.date <= date) { if (ty(t) === 'buy') s += t.shares; else if (ty(t) === 'sell') s -= t.shares; }
  return Math.max(0, s);
}
export function dividendForecast(txns, sharesNow, today) {
  const from = `${+today.slice(0, 4) - 1}${today.slice(4)}`;
  const out = {};
  for (const t of txns) {
    if (ty(t) !== 'div' || t.date <= from || t.date > today) continue;
    // shares held just before the payment (ex-date is a few days earlier; buys in between are rare)
    const held = sharesOn(txns, t.ticker, t.date);
    if (!(held > 0)) continue;
    out[t.ticker] = (out[t.ticker] || 0) + ((t.grossUsd - (t.taxUsd || 0)) / held) * (sharesNow[t.ticker] || 0);
  }
  return out;
}

// CSV for the accountant: one year, every sale lot, dividends, fees, totals. Plain numbers, comma separated.
export function taxCsv(sum, rateSource = 'boi') {
  const n = (v, d = 2) => (v == null || !isFinite(v) ? '' : v.toFixed(d));
  const q = (s) => (/[",\n]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s);
  const L = [];
  const row = (...c) => L.push(c.map((x) => q(String(x ?? ''))).join(','));
  row(`Tax year ${sum.year} — investment summary (prepared by the Portfolio app; check with your accountant)`);
  row(`Rates: ${rateSource === 'ecb' ? 'European Central Bank USD/ILS rate on each date (Bank of Israel was unreachable — ask your accountant to check)' : 'Bank of Israel representative rate on each date'}. CPI: known index on each date. FIFO lots.`);
  row();
  row('SALES (one row per buy lot closed)');
  row('Ticker', 'Buy date', 'Sell date', 'Shares', 'Held >1 year (US)', 'Cost USD', 'Proceeds USD', 'Gain USD', 'Rate at buy', 'Rate at sale', 'Cost ILS', 'Proceeds ILS', 'Nominal gain ILS', 'CPI at buy', 'CPI at sale', 'Inflation amount ILS', 'Real gain ILS (CPI method)', 'Gain ILS (dollar method)');
  for (const s of sum.sales) row(s.ticker, s.buyDate, s.sellDate, n(s.shares, 6), s.longTerm ? 'yes' : 'no', n(s.costUsd), n(s.proceedsUsd), n(s.gainUsd), n(s.rateBuy, 4), n(s.rateSell, 4), n(s.costIls), n(s.proceedsIls), n(s.gainIls), n(s.cpiBuy, 4), n(s.cpiSell, 4), n(s.inflationIls), n(s.realGainIls), n(s.dollarGainIls));
  row('Total', '', '', '', '', n(sum.costUsd), n(sum.proceedsUsd), n(sum.gainUsd), '', '', n(sum.costIls), n(sum.proceedsIls), n(sum.gainIls), '', '', n(sum.inflationIls), n(sum.realGainIls), n(sum.dollarGainIls));
  row('US short-term gain USD', n(sum.shortUsd)); row('US long-term gain USD', n(sum.longUsd));
  row();
  row('DIVIDENDS');
  row('Date', 'Ticker', 'Gross USD', 'Tax withheld USD', 'Net USD', 'Rate', 'Gross ILS', 'Tax withheld ILS');
  for (const d of sum.dividends) row(d.date, d.ticker, n(d.grossUsd), n(d.taxUsd), n(d.netUsd), n(d.rate, 4), n(d.grossIls), n(d.taxIls));
  row('Total', '', n(sum.divGrossUsd), n(sum.divTaxUsd), n(sum.divGrossUsd - sum.divTaxUsd), '', n(sum.divGrossIls), n(sum.divTaxIls));
  row();
  row('COMMISSIONS (buy/sell ones are already included in cost / proceeds above; conversion ones are not)');
  row('Date', 'Ticker', 'Type', 'USD', 'ILS');
  for (const f of sum.fees) row(f.date, f.ticker, f.kind, n(f.usd), n(f.ils));
  row('Total', '', '', n(sum.feesUsd), n(sum.feesIls));
  return '﻿' + L.join('\r\n') + '\r\n';
}
