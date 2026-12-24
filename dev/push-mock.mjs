// Nachgebauter Push-Dienst für smoke.sh (läuft im Pinak-Container, Aufruf: node /tmp/push-mock.mjs).
// HTTPS auf localhost:8443 (Zertifikat des Dev-Stacks, PUSH_HOSTS=localhost:8443) nimmt Mitteilungen an und entschlüsselt sie wie ein Gerät (RFC 8291, aes128gcm).
// Steuerung per HTTP auf 127.0.0.1:8099: GET /new[?mode=gone|busy] = neues Abo (Adresse + Schlüssel wie aus pushManager.subscribe), GET /log = Empfangenes, GET /clear = leeren.
//   gone: antwortet 410 (Abo beim Dienst abgelaufen), busy: erst 429 mit Retry-After: 1, dann 201
import { createServer as https } from 'node:https';
import { createServer as http } from 'node:http';
import { readFileSync } from 'node:fs';
import { createECDH, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const subs = new Map(), log = [];
const b64u = b => Buffer.from(b).toString('base64url');
const hmac = (k, d) => createHmac('sha256', k).update(d).digest();
function decrypt(s, body) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const secret = s.ecdh.computeSecret(asPub), uaPub = s.ecdh.getPublicKey();
  const ikm = hmac(hmac(s.auth, secret), Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])])).subarray(0, 32);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString('utf8'));
}
// VAPID: Authorization „vapid t=<JWT>, k=<öffentlicher Schlüssel>“; aud = Ursprung des Dienstes, sub = Kontaktangabe
function vapid(h) {
  const m = /^vapid t=([^,]+),\s*k=(.+)$/.exec(h ?? ''); if (!m) return null;
  try { const p = JSON.parse(Buffer.from(m[1].split('.')[1], 'base64url').toString()); return { aud: p.aud, sub: p.sub, exp: p.exp > Date.now() / 1000 }; } catch { return null; }
}

https({ cert: readFileSync('/certs/cert.pem'), key: readFileSync('/tmp/key.pem') }, (req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
    const id = req.url.split('/').pop(), s = subs.get(id), e = { id, at: Date.now(), urgency: req.headers.urgency, topic: req.headers.topic ?? null, ttl: req.headers.ttl, encoding: req.headers['content-encoding'], vapid: vapid(req.headers.authorization) };
    if (!s) { res.writeHead(404).end(); return; }
    if (s.mode === 'gone') { log.push({ ...e, status: 410 }); res.writeHead(410).end(); return; }
    if (s.mode === 'busy' && !s.tried) { s.tried = true; log.push({ ...e, status: 429 }); res.writeHead(429, { 'retry-after': '1' }).end(); return; }
    try { log.push({ ...e, status: 201, payload: decrypt(s, Buffer.concat(chunks)) }); res.writeHead(201).end(); }
    catch (x) { log.push({ ...e, status: 400, error: String(x) }); res.writeHead(400).end(); }
  });
}).listen(8443, '127.0.0.1');

http((req, res) => {
  const u = new URL(req.url, 'http://x'), json = v => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  if (u.pathname === '/new') {
    const id = randomBytes(8).toString('hex'), ecdh = createECDH('prime256v1'); ecdh.generateKeys();
    const s = { ecdh, auth: randomBytes(16), mode: u.searchParams.get('mode') }; subs.set(id, s);
    return json({ endpoint: `https://localhost:8443/push/${id}`, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(s.auth) } });
  }
  if (u.pathname === '/log') return json(log);
  if (u.pathname === '/clear') { log.length = 0; return json([]); }
  res.writeHead(404).end();
}).listen(8099, '127.0.0.1');
console.log('push-mock bereit');
