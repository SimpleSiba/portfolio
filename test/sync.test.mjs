// Run: node test/sync.test.mjs  — checks the snapshot builder and that the encryption matches
// docs/TABLET_SNAPSHOT.md, by decrypting with Node's own crypto (an independent implementation, like the Dart side).
import { pbkdf2Sync, createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { portfolio } from '../calc.js';
import { buildSnapshot, snapshotKey } from '../snapshot.js';
import * as cloud from '../sync.js';

const txns = [
  { id: 'a', type: 'buy', ticker: 'VOO', date: '2025-01-10', shares: 10, priceUsd: 500, feesUsd: 1, fxAtBuy: 3.6 },
  { id: 'b', type: 'buy', ticker: 'VOO', date: '2025-06-10', shares: 5, priceUsd: 520, feesUsd: 1, fxAtBuy: 3.5 },
  { id: 'c', type: 'sell', ticker: 'VOO', date: '2025-09-01', shares: 3, priceUsd: 560, feesUsd: 1, fx: 3.4 },
  { id: 'd', type: 'div', ticker: 'VOO', date: '2025-12-20', grossUsd: 20, taxUsd: 5, fx: 3.3 },
];
const quotes = { VOO: { price: 600, prevClose: 595 } };
const fx = { rate: 3.29, date: '2026-12-04', source: 'boi' };
const pf = portfolio(txns, quotes, fx.rate, '2026-12-05');
const rate = (d) => (d < '2025-06-01' ? 3.61 : d < '2025-08-01' ? 3.49 : 3.4);
const cpi = { '2024-11': 100, '2025-05': 101, '2026-10': 103 };
const hist = { dates: ['2026-12-03', '2026-12-04', '2026-12-05'], valueUsd: [1, 2, 3], valueIls: [1, 2, 3], investedUsd: [1, 1, 1], investedIls: [1, 1, 1],
  profitUsd: [0, 1, 2], profitIls: [0, 1, 2], twrUsd: [100, 101, 102], twrIls: [100, 101, 102], benchIdxUsd: [100, 100, 100], benchIdxIls: [100, 100, 100], missing: [], benchTr: true };
const snap = buildSnapshot({ pf, txns, cash: { USD: 12.5, ILS: 100, asOf: '2026-11-30' }, fx, hist, rate, cpi, today: '2026-12-05', madeAt: '2026-12-05T10:00:00.000Z' });

assert.equal(snap.v, 1);
assert.equal(snap.positions.length, 1);
const p = snap.positions[0];
assert.equal(p.ticker, 'VOO'); assert.equal(p.shares, 12);
assert.equal(p.lots.length, 2); assert.equal(p.lots[0].shares, 7); // FIFO: 3 sold from the first lot
assert.equal(p.lots[0].taxCostIls, Math.round(7 * (5001 / 10) * 3.61 * 100) / 100);
assert.equal(p.lots[0].cpiFactor, 1.03); // known index on 2025-01-10 = Nov 2024 (100); on 2026-12-05 = Oct 2026 (103)
assert.deepEqual(snap.history.dates, ['2026-12-03', '2026-12-04']); // today left out
assert.equal(snap.dividends.payments[0].taxUsd, 5);
assert.equal(snap.cash.usd, 12.5);
assert.ok(snap.taxEstimate.taxIls > 0);
// live-price changes must not count as a change
const snap2 = buildSnapshot({ pf: portfolio(txns, { VOO: { price: 610 } }, 3.3, '2026-12-05'), txns, cash: { USD: 12.5, ILS: 100, asOf: '2026-11-30' }, fx: { ...fx, rate: 3.3 }, hist, rate, cpi, today: '2026-12-05' });
assert.equal(snapshotKey(snap), snapshotKey(snap2));

// ---- encryption round trip ----
const id = cloud.newSyncId();
assert.equal(cloud.normaliseSyncId(cloud.showSyncId(id).toUpperCase()), id);
assert.equal(cloud.normaliseSyncId('abc'), null);
const pass = 'correct horse battery staple ✓';
const salt = cloud.newSalt();
const key = await cloud.deriveKey(pass, salt, 1000); // low count only to keep the test fast
const env = await cloud.seal(snap, key, { kind: 'snapshot', id, salt, iter: 1000 });
assert.deepEqual(Object.keys(env).sort(), ['alg', 'ct', 'iter', 'iv', 'kdf', 'salt', 'v', 'z']);

// independent decrypt, exactly as the spec describes
const k = pbkdf2Sync(Buffer.from(pass.normalize('NFC'), 'utf8'), Buffer.from(env.salt, 'base64'), env.iter, 32, 'sha256');
const ct = Buffer.from(env.ct, 'base64');
const d = createDecipheriv('aes-256-gcm', k, Buffer.from(env.iv, 'base64'));
d.setAAD(Buffer.from(`portfolio|snapshot|${id}`, 'utf8'));
d.setAuthTag(ct.subarray(ct.length - 16));
const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
assert.deepEqual(JSON.parse(gunzipSync(plain).toString('utf8')), snap);

// app's own unseal; wrong kind (AAD) and wrong passphrase must fail
assert.deepEqual(await cloud.unseal(env, key, { kind: 'snapshot', id }), snap);
await assert.rejects(cloud.unseal(env, key, { kind: 'backup', id }), /Wrong passphrase/);
await assert.rejects(cloud.unseal(env, await cloud.deriveKey('nope', salt, 1000), { kind: 'snapshot', id }), /Wrong passphrase/);

console.log('ok — snapshot', JSON.stringify(snap).length, 'bytes, envelope', JSON.stringify(env).length, 'bytes');
