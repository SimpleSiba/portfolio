# Portfolio PWA

Personal stock-portfolio tracker for an Israeli investor (IBKR, USD stocks, results in ILS).
Preact + htm, plain ES modules, **no build step**, no npm. All user data stays on the phone (IndexedDB).

## Files
- `index.html` → loads `app.js` (module). `preact-htm.mjs` = vendored Preact+htm bundle (don't edit).
- `app.js` — all UI (Home, Holdings, Detail, Charts, TxForm, Import, Dividends, TaxReport, Settings) + `App` state, refresh, import/export. Hash routing (`#home`, `#t/AAPL`, `#tx/new/buy`, `#tax`…).
- `calc.js` — pure maths: lot metrics, FIFO sells, XIRR, FIFO shekel cost from conversions.
- `history.js` — day-by-day value history (charts), time-weighted index vs SPY.
- `tax.js` — Israeli tax: FIFO sale lots, CPI real gain, sell-all estimate (25%), dividend forecast, accountant CSV.
- `api.js` — network adapters: Finnhub / Twelve Data quotes, Twelve Data daily closes, USD/ILS (Bank of Israel via Frankfurter v2 `providers=BOI`, ECB fallback), CBS CPI.
- `ibkr.js` — IBKR Activity Statement CSV parser + import planning. `xlsx.js` — minimal XLSX reader.
- `db.js` — IndexedDB: store `lots` (all transactions: buy/sell/div/fx), store `kv` (`settings`, `quotes`, `fx`, `meta`, `hist`, `cpi`, `undo`).
- `charts.js` — SVG line/bar charts. `styles.css`. `sw.js` — service worker (cache-first, background refresh).

## Rules
- External APIs must send CORS headers (static site, no server). Test from the live origin.
- API keys live only in IndexedDB settings; never in the repo, never in backups.
- **Releasing a version: bump all three** — `VERSION` in `app.js`, `CACHE` in `sw.js`, `version.json`. New JS files must be added to `SHELL` in `sw.js` and to the file list in `applyUpdate()` in `app.js`.

## Run locally
```
cd D:\Dev\portfolio
python -m http.server 8000
```
Open http://localhost:8000/ (service worker is off on http unless `?sw` is in the URL).

## Publish
Push to `main` on GitHub (`simplesiba/portfolio`). `.github/workflows/deploy.yml` deploys to GitHub Pages
(https://simplesiba.github.io/portfolio/) in ~1 min. It also unpacks any uploaded `.zip` (old web-upload flow).
Everything except `.git`, `.github`, `README.md`, `CLAUDE.md`, `docs/`, `test/`, `firestore.rules` is published, so don't commit private files.

## Tests
`node test/sync.test.mjs` (snapshot + encryption). `node test/read-cloud.mjs <sync-code> <passphrase> [snapshot|backup]` decrypts a live cloud copy like the tablet does.
Cloud: Firebase project `portfolio-sync-466a2`, rules in `firestore.rules` (paste in console → Firestore → Rules). Tablet contract: `docs/TABLET_SNAPSHOT.md` (v1 frozen).
