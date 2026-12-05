// Encrypted cloud copies: the tablet snapshot and the automatic backup.
// The cloud (Firestore) only ever stores ciphertext. Format: docs/TABLET_SNAPSHOT.md — keep both in step.

// Firebase project id (not a secret: it only names where the encrypted documents live).
export const FIRESTORE_PROJECT = 'portfolio-sync-466a2';
export const configured = () => !!FIRESTORE_PROJECT;
const docUrl = (coll, id) => `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT}/databases/(default)/documents/${coll}/${id}`;

export const ITER = 600000; // PBKDF2-HMAC-SHA256 iterations (OWASP 2023)
const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Sync code: 24 characters from Crockford's base32 alphabet (120 random bits). Shown as 6 groups of 4.
const ALPHA = '0123456789abcdefghjkmnpqrstvwxyz';
export function newSyncId() {
  const r = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(r, (b) => ALPHA[b & 31]).join('');
}
// Accepts what a person types: any case, dashes/spaces, o→0, i/l→1. Returns null if not a valid code.
export function normaliseSyncId(s) {
  const t = String(s || '').toLowerCase().replace(/[\s-]/g, '').replace(/o/g, '0').replace(/[il]/g, '1');
  return /^[0-9a-hjkmnp-tv-z]{24}$/.test(t) ? t : null;
}
export const showSyncId = (id) => id.match(/.{4}/g).join('-');

export const newSalt = () => b64(crypto.getRandomValues(new Uint8Array(16)));

// Non-extractable AES-256-GCM key from the passphrase. The passphrase itself is never stored.
export async function deriveKey(passphrase, saltB64, iter = ITER) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations: iter },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const pipe = async (u8, stream) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer());
const aad = (kind, id) => enc.encode(`portfolio|${kind}|${id}`);

// obj → envelope {v, alg, kdf, iter, salt, iv, z, ct}. kind: 'snapshot' | 'backup'; id: the sync id.
export async function seal(obj, key, { kind, id, salt, iter }) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await pipe(enc.encode(JSON.stringify(obj)), new CompressionStream('gzip'));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(kind, id) }, key, plain));
  return { v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-HMAC-SHA256', iter, salt, iv: b64(iv), z: 'gzip', ct: b64(ct) };
}

export async function unseal(env, key, { kind, id }) {
  if (env?.v !== 1 || env.alg !== 'AES-256-GCM') throw new Error('Unknown cloud format — update the app');
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv), additionalData: aad(kind, id) }, key, unb64(env.ct)); }
  catch { throw new Error('Wrong passphrase or sync code'); }
  const raw = env.z === 'gzip' ? await pipe(new Uint8Array(plain), new DecompressionStream('gzip')) : new Uint8Array(plain);
  return JSON.parse(dec.decode(raw));
}

export async function sha256hex(text) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- Firestore REST (no SDK, no login; the rules allow access by exact document id only) ----------
async function call(url, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'Cloud request timed out' : 'Network error (offline?)'); }
  finally { clearTimeout(timer); }
}
export async function putDoc(coll, id, env) {
  const r = await call(docUrl(coll, id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { env: { stringValue: JSON.stringify(env) } } }) });
  if (!r.ok) throw new Error(`Cloud save failed (HTTP ${r.status})`);
}
export async function getDoc(coll, id) {
  const r = await call(docUrl(coll, id));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Cloud read failed (HTTP ${r.status})`);
  const j = await r.json();
  return JSON.parse(j.fields.env.stringValue);
}
export async function delDoc(coll, id) {
  const r = await call(docUrl(coll, id), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw new Error(`Cloud delete failed (HTTP ${r.status})`);
}
