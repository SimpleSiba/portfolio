// Run: node test/read-cloud.mjs <sync-code> <passphrase> [snapshot|backup]
// Fetches and decrypts a cloud document exactly as docs/TABLET_SNAPSHOT.md describes (what the tablet does).
import { pbkdf2Sync, createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const [code, pass, kind = 'snapshot'] = process.argv.slice(2);
const id = code.toLowerCase().replace(/[\s-]/g, '').replace(/o/g, '0').replace(/[il]/g, '1');
const url = `https://firestore.googleapis.com/v1/projects/portfolio-sync-466a2/databases/(default)/documents/${kind}s/${id}`;
const r = await fetch(url);
if (!r.ok) throw new Error(`HTTP ${r.status}`);
const doc = await r.json();
const env = JSON.parse(doc.fields.env.stringValue);
const key = pbkdf2Sync(Buffer.from(pass.normalize('NFC'), 'utf8'), Buffer.from(env.salt, 'base64'), env.iter, 32, 'sha256');
const ct = Buffer.from(env.ct, 'base64');
const d = createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
d.setAAD(Buffer.from(`portfolio|${kind}|${id}`, 'utf8'));
d.setAuthTag(ct.subarray(ct.length - 16));
const data = JSON.parse(gunzipSync(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])).toString('utf8'));
console.log('updateTime', doc.updateTime, '| envelope', Object.keys(env).join(','), '| iter', env.iter);
console.log(JSON.stringify(data, null, 1).slice(0, 1500));
