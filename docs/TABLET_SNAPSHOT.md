# Tablet snapshot — contract

How the Portfolio phone app publishes an encrypted snapshot of the portfolio, and how a reader (the Flutter
"Tablet Control Center") fetches and decrypts it. This file is the full spec: a reader needs nothing else.

**Versioning rule.** A published version is never changed incompatibly. Inside a version, fields may only be
*added* (readers must ignore unknown fields). Removing a field, renaming it or changing its meaning or unit needs a
new version (`"v": 2`), published to a new document path (see §1) next to the old one for as long as old readers exist.

| Version | Status | Path |
|---|---|---|
| 1 | current | `snapshots/{syncId}` |

---

## 1. Where it is stored

Google Cloud Firestore, accessed with the plain REST API (no Firebase SDK, no sign-in).

- Project id: **`<FIREBASE_PROJECT_ID>`** (also the constant `FIRESTORE_PROJECT` in `sync.js`)
- Document: `snapshots/{syncId}`
- Read it with one HTTPS GET:

```
GET https://firestore.googleapis.com/v1/projects/<FIREBASE_PROJECT_ID>/databases/(default)/documents/snapshots/{syncId}
```

Responses:
- `200` → JSON. The envelope (§3) is the **string** at `fields.env.stringValue`; parse that string as JSON.
- `404` → nothing published (sync is off, or the code is wrong).
- `403` → the code has an invalid format.

```json
{ "name": "projects/…/documents/snapshots/k7m2x9qa…", "fields": { "env": { "stringValue": "{\"v\":1,\"alg\":\"AES-256-GCM\",…}" } },
  "createTime": "…", "updateTime": "2026-12-05T10:00:00.123Z" }
```

`updateTime` is when the phone last published it; poll with GET (once every few minutes is plenty) and skip
decryption when `updateTime` is unchanged.

The same project also holds `backups/{syncId}` (the phone's full encrypted backup, `kind = "backup"`). The tablet
does not need it.

### Sync code (`syncId`)

24 characters from the alphabet `0123456789abcdefghjkmnpqrstvwxyz` (Crockford base32, lowercase; 120 random bits).
The phone shows it as 6 groups of 4, e.g. `k7m2-x9qa-…`. When the user types it, normalise like this:
lowercase → remove spaces and `-` → replace `o` with `0`, and `i` / `l` with `1` → must match `^[0-9a-hjkmnp-tv-z]{24}$`.

The tablet needs two things from the user: the **sync code** and the **passphrase**. Store both in secure storage
(e.g. `flutter_secure_storage`), never in source code.

## 2. Encryption

| | |
|---|---|
| Cipher | AES-256-GCM, 12-byte IV, 16-byte tag |
| Key | PBKDF2-HMAC-SHA256(password, salt, iterations = `iter`, 32 bytes) |
| Password bytes | UTF-8 of the passphrase after Unicode NFC normalisation |
| Salt | 16 random bytes, made once when sync is turned on (same for every publish until the user sets up sync again) |
| IV | 12 random bytes, new for every publish |
| AAD (additional authenticated data) | UTF-8 of `portfolio|snapshot|{syncId}` — e.g. `portfolio|snapshot|k7m2x9qa…` (the normalised 24-char code) |
| Plaintext | gzip (RFC 1952) of the UTF-8 JSON in §4 |
| Ciphertext field | ciphertext **with the 16-byte GCM tag appended at the end** (WebCrypto layout) |
| Byte encoding | standard Base64 with padding (RFC 4648 §4), not URL-safe |

To decrypt: key = PBKDF2(…) → split `ct` into `ct[0 : len-16]` and tag `ct[len-16 :]` (or pass it whole if your
library expects the tag appended) → AES-GCM decrypt with `iv` and AAD → gunzip → UTF-8 decode → JSON.
If decryption fails (tag mismatch): wrong passphrase, wrong code, or a tampered document — show
"Wrong passphrase or sync code" and keep the last good snapshot.

PBKDF2 with 600 000 iterations is slow (≈0.3–2 s on a tablet). Derive the key once per (passphrase, salt, iter) and
cache it in memory; re-derive only when `salt` or `iter` in the envelope changes.

## 3. Envelope (the JSON string in `fields.env.stringValue`)

```json
{
  "v": 1,
  "alg": "AES-256-GCM",
  "kdf": "PBKDF2-HMAC-SHA256",
  "iter": 600000,
  "salt": "base64 (16 bytes)",
  "iv": "base64 (12 bytes)",
  "z": "gzip",
  "ct": "base64 (ciphertext + 16-byte tag)"
}
```

Reject anything where `v != 1`, `alg != "AES-256-GCM"` or `kdf != "PBKDF2-HMAC-SHA256"`. `z` is always `"gzip"` in v1.

## 4. Snapshot JSON, version 1

Conventions: dates are `YYYY-MM-DD`; timestamps are ISO 8601 UTC; money is a JSON number (rounded to 2 decimals;
rates and index values to 4; shares to 6). Any number may be `null` when unknown. USD = US dollars, ILS = shekels.

```json
{
  "v": 1,
  "madeAt": "2026-12-05T10:00:00.000Z",
  "fx": { "usdIls": 3.291, "date": "2026-12-04", "source": "boi" },
  "positions": [
    {
      "ticker": "VOO",
      "shares": 12,
      "costUsd": 6030.7,
      "costIls": 21480.2,
      "lots": [
        { "date": "2025-01-10", "shares": 7, "costUsd": 3500.7, "costIls": 12602.52, "taxCostIls": 12637.53, "cpiFactor": 1.03 }
      ]
    }
  ],
  "cash": { "usd": 12.5, "ils": 100, "asOf": "2026-11-30" },
  "totals": {
    "openCostUsd": 6030.7, "openCostIls": 21480.2,
    "realizedUsd": 179, "realizedIls": 523.1,
    "dividendsUsd": 15, "dividendsIls": 49.5,
    "investedAllUsd": 7602, "investedAllIls": 26965.2
  },
  "dividends": {
    "payments": [ { "date": "2025-12-20", "ticker": "VOO", "grossUsd": 20, "taxUsd": 5, "rate": 3.3 } ],
    "forecastNext12mUsd": { "total": 60, "perTicker": { "VOO": 60 } }
  },
  "taxEstimate": {
    "prices": { "VOO": 600 }, "usdIls": 3.29,
    "valueIls": 23688, "gainIls": 1250.4, "taxIls": 312.6, "afterTaxIls": 23375.4,
    "taxRate": 0.25, "usedCpi": true, "lotsWithoutPrice": 0
  },
  "history": {
    "benchmark": "SPY", "benchmarkTotalReturn": true, "missing": [],
    "dates": ["2025-01-10", "…", "2026-12-04"],
    "valueUsd": [], "valueIls": [], "investedUsd": [], "investedIls": [],
    "profitUsd": [], "profitIls": [], "twrUsd": [], "twrIls": [], "benchIdxUsd": [], "benchIdxIls": []
  }
}
```

### Fields

| Field | Meaning |
|---|---|
| `v` | Always `1` for this version. |
| `madeAt` | When the phone built this snapshot. |
| `fx` | Official USD/ILS used on the phone at that time: `usdIls` (ILS per 1 USD), `date` of the rate, `source` = `"boi"` (Bank of Israel representative rate) or `"ecb"` (fallback). May be `null`. |
| `positions[]` | Open holdings only (closed ones are left out). |
| `positions[].ticker` | US ticker as used by Finnhub, e.g. `"VOO"`. |
| `positions[].shares` | Shares held now. |
| `positions[].costUsd` | What the open shares cost in USD, buy commissions included. |
| `positions[].costIls` | Same cost in ILS at each buy's cost rate (the app's setting: official rate of the buy date, or the user's own conversions). This is the basis for the app's ILS return. |
| `positions[].lots[]` | Open buy lots, oldest first (sells consume the oldest first, FIFO). |
| `lots[].date` / `shares` / `costUsd` / `costIls` | Buy date, shares still open from that buy, their cost (commission prorated). |
| `lots[].taxCostIls` | Cost in ILS at the Bank of Israel rate of the buy date (the Israeli tax basis). |
| `lots[].cpiFactor` | Israeli CPI "known index" today ÷ on the buy date, never below 1. `null` if CPI wasn't available. |
| `cash` | Cash at IBKR from the latest imported statement: `usd`, `ils`, statement date `asOf`. `null` if never imported. |
| `totals.openCost*` | Sum of `positions[].cost*`. |
| `totals.realized*` | Realised profit from all past sales (all time). |
| `totals.dividends*` | Dividends received, after tax withheld (all time). ILS at each payment day's rate. |
| `totals.investedAll*` | Everything ever spent on buys (including shares since sold). |
| `dividends.payments[]` | Every dividend, oldest first: `grossUsd`, US `taxUsd` withheld, official `rate` on that day. Net = gross − tax. |
| `dividends.forecastNext12mUsd` | Estimate of the next 12 months, **after** tax withheld: what each stock paid per share in the last 12 months × shares held now. `total` and `perTicker`. |
| `taxEstimate` | "If you sold everything" at the moment `madeAt`: `prices` used (USD), `usdIls`, total `valueIls`, inflation-adjusted `gainIls` (losses offset gains), `taxIls` = max(0, gain) × `taxRate`, `afterTaxIls` = value − tax, `usedCpi`, `lotsWithoutPrice` (left out). An estimate, not tax advice. `null` if no rate. |
| `history` | Daily series used by the phone's charts, one value per entry of `dates` (trading days, **today excluded**). `null` if the phone has no price history yet (needs a Twelve Data key). |
| `history.value*` | Portfolio market value at that day's close. |
| `history.invested*` | Cost of the shares held that day. |
| `history.profit*` | Total profit so far: open gain + realised + dividends. |
| `history.twr*` | Time-weighted "growth of 100" (deposits don't move it). |
| `history.benchIdx*` | The benchmark (`SPY`; total return if `benchmarkTotalReturn`) as growth of 100 from the first date. |
| `history.missing` | Tickers that had no price history (left out of the values). |

## 5. What the tablet computes itself

The phone republishes only when holdings change (and once each time the app is opened), so live numbers are the
tablet's job:

- Live price per ticker: Finnhub `GET https://finnhub.io/api/v1/quote?symbol={ticker}&token={key}` → `c` = price,
  `pc` = previous close. (The tablet's own Finnhub key, kept in its secure storage.)
- Live USD/ILS: `GET https://api.frankfurter.dev/v2/rates?base=USD&quotes=ILS&providers=BOI` → `[0].rate`,
  or fall back to `fx.usdIls`.
- Value: `valueUsd = Σ shares × price`; `valueIls = valueUsd × usdIls`.
- Open profit: `valueUsd − totals.openCostUsd` and `valueIls − totals.openCostIls`.
- All-time profit (ILS): `valueIls − totals.openCostIls + totals.realizedIls + totals.dividendsIls`
  (same in USD). All-time return: that ÷ `totals.investedAllIls`.
- Today: `Σ shares × (price − prevClose)`.
- Tax if sold now, per lot: `proceeds = lot.shares × price × usdIls`; if `proceeds < taxCostIls` → `gain = proceeds − taxCostIls`
  (a loss); else `gain = max(0, proceeds − taxCostIls × (cpiFactor ?? 1))`. Then `tax = max(0, Σ gain) × 0.25`.
- Charts: draw `history`, then append today's live point.

## 6. Dart sketch

Packages: `http`, `cryptography` (+ `cryptography_flutter` for native speed), `dart:io` for gzip.

```dart
import 'dart:convert';
import 'dart:io' show gzip;
import 'package:cryptography/cryptography.dart';
import 'package:http/http.dart' as http;

const project = '<FIREBASE_PROJECT_ID>';

Future<Map<String, dynamic>?> fetchSnapshot(String syncId, String passphrase) async {
  final url = Uri.parse('https://firestore.googleapis.com/v1/projects/$project/databases/(default)/documents/snapshots/$syncId');
  final r = await http.get(url);
  if (r.statusCode == 404) return null;
  if (r.statusCode != 200) throw Exception('HTTP ${r.statusCode}');
  final env = jsonDecode(jsonDecode(r.body)['fields']['env']['stringValue']) as Map<String, dynamic>;
  if (env['v'] != 1 || env['alg'] != 'AES-256-GCM' || env['kdf'] != 'PBKDF2-HMAC-SHA256') throw Exception('Unknown format');

  final pbkdf2 = Pbkdf2(macAlgorithm: Hmac.sha256(), iterations: env['iter'], bits: 256);
  // Passphrase must be NFC-normalised (plain ASCII/Hebrew typed on a keyboard already is).
  final key = await pbkdf2.deriveKey(secretKey: SecretKey(utf8.encode(passphrase)), nonce: base64.decode(env['salt']));

  final ct = base64.decode(env['ct']);
  final box = SecretBox(ct.sublist(0, ct.length - 16),
      nonce: base64.decode(env['iv']), mac: Mac(ct.sublist(ct.length - 16)));
  final plain = await AesGcm.with256bits().decrypt(box, secretKey: key,
      aad: utf8.encode('portfolio|snapshot|$syncId'));   // throws SecretBoxAuthenticationError if wrong
  final snap = jsonDecode(utf8.decode(gzip.decode(plain))) as Map<String, dynamic>;
  if (snap['v'] != 1) throw Exception('Snapshot version ${snap['v']} not supported');
  return snap;
}
```

## 7. Security notes

- The cloud stores only the envelope. Without the passphrase it reveals nothing except its size and update time.
- Anyone who knows the sync code could overwrite or delete the document (there is no login). They still can't
  read it or forge one: AES-GCM rejects any change, and the phone republishes on its next open.
- Choose a passphrase of 4+ random words. A weak passphrase plus a leaked sync code could be guessed offline.
- No API keys, passphrases or raw IBKR files are ever in the snapshot.
