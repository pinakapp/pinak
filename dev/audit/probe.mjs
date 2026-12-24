// Einzelprüfungen: Kopfzeilen, Routing-Umgehung, CSRF, Weiterleitung, Eingaben (NUL, Surrogate, XSS), Uploads, Größen
import { req, B, sid, ST } from './lib.mjs';
import { readFileSync } from 'node:fs';
const ids = JSON.parse(readFileSync(ST + '/ids.json'));
const out = (name, v) => console.log(`${name.padEnd(62)} ${v}`);
const raw = async (path, init = {}) => { const r = await fetch(B + path, { redirect: 'manual', ...init }); return { status: r.status, headers: r.headers, text: await r.text() }; };
if (!process.argv[2]) {
console.log('== Kopfzeilen');
for (const p of ['/', '/api/me', '/healthz', '/auth/login']) {
  const r = await raw(p, { headers: { cookie: `pinak_sid=${sid('alice')}` } }); const h = r.headers;
  out(`${p} ${r.status}`, ['content-security-policy', 'strict-transport-security', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy', 'permissions-policy', 'cache-control', 'x-powered-by', 'server'].map(k => `${k.replace(/^(x-|cross-origin-)/, '')}=${h.get(k) ? (k === 'content-security-policy' ? 'ja' : h.get(k).slice(0, 40)) : '—'}`).join(' | '));
}
console.log((await raw('/')).headers.get('content-security-policy'));
console.log('== Routing-Umgehung ohne Anmeldung');
for (const p of ['/api/boards', '/%61pi/boards', '/API/boards', '//api/boards', '/api//boards', '/api/./boards', '/api/boards/', '/api/boards?x=1', '/api%2fboards', '/api/boards%00', '/api/boards;x', '/.%2e/api/boards', '/api/v1/me', '/api/v1/openapi.json', '/mcp', '/%6Dcp', '/kalender/x.ics', '/api/uploads/pu_' + 'a'.repeat(43)])
  out('GET ' + p, (await raw(p)).status);
out('HEAD /api/boards', (await raw('/api/boards', { method: 'HEAD' })).status);
out('OPTIONS /api/boards', (await raw('/api/boards', { method: 'OPTIONS' })).status);
out('OPTIONS /api/boards mit Sitzung', (await raw('/api/boards', { method: 'OPTIONS', headers: { cookie: `pinak_sid=${sid('alice')}` } })).status);
out('CORS: Origin evil bei /api/me', JSON.stringify((await raw('/api/me', { headers: { origin: 'https://evil.example', cookie: `pinak_sid=${sid('alice')}` } })).headers.get('access-control-allow-origin')));
console.log('== CSRF');
const c = { cookie: `pinak_sid=${sid('alice')}`, 'content-type': 'application/json' };
out('POST ohne x-requested-with', (await raw('/api/boards', { method: 'POST', headers: c, body: '{"name":"x"}' })).status);
out('POST x-requested-with: PINAK', (await raw('/api/boards', { method: 'POST', headers: { ...c, 'x-requested-with': 'PINAK' }, body: '{}' })).status);
out('POST text/plain (einfache Anfrage) ohne Kopf', (await raw('/api/boards', { method: 'POST', headers: { cookie: c.cookie, 'content-type': 'text/plain' }, body: '{"name":"x"}' })).status);
out('POST mit X-HTTP-Method-Override, GET', (await raw('/api/boards/' + ids.board, { method: 'GET', headers: { cookie: c.cookie, 'x-http-method-override': 'DELETE' } })).status);
out('Logout per GET', (await raw('/api/logout', { headers: { cookie: c.cookie } })).status);
console.log('== Offene Weiterleitung');
for (const n of ['//evil.example', 'https://evil.example', '/\\evil.example', '/b/00000000-0000-0000-0000-000000000000/../../x', '/zeiten?x=1%0d%0aSet-Cookie:a=b'])
  out('login?next=' + n, (await raw('/auth/login?next=' + encodeURIComponent(n))).headers.get('set-cookie')?.match(/next%22%3A%22([^%]*)/)?.[1] ?? 'cookie signiert, siehe Text');
console.log('== Sitzung');
out('ungültiges Cookie', (await raw('/api/me', { headers: { cookie: 'pinak_sid=xyz' } })).status);
out('Cookie 10 KB', (await raw('/api/me', { headers: { cookie: 'pinak_sid=' + 'a'.repeat(10000) } })).status);
out('Cookie 100 KB (Kopfzeilengrenze)', await raw('/api/me', { headers: { cookie: 'pinak_sid=' + 'a'.repeat(100000) } }).then(r => r.status).catch(e => 'Abbruch ' + e.cause?.code));
}
console.log('== Eingaben');
const A = (m, p, b) => req('alice', m, '/api' + p, b);
for (const [n, t] of [['NUL im Titel', 'a\u0000b'], ['einzelnes Surrogat', 'a\ud800b'], ['RTL/Steuerzeichen', 'a‮b\u0007'], ['10.000 Zeichen', 'x'.repeat(10000)], ['Emoji', '👩‍💻'], ["SQL '", "x' OR 1=1 --"]]) {
  const r = await A('POST', `/lists/${ids.list}/cards`, { title: t }); out(`Karte anlegen: ${n}`, `${r.status} ${r.json?.code ?? ''}`);
}
for (const [n, b] of [['Kommentar NUL', { body: 'a\u0000' }], ['Kommentar Surrogat', { body: '\udfff' }]]) { const r = await A('POST', `/cards/${ids.card}/comments`, b); out(n, `${r.status} ${r.json?.code ?? ''}`); }
const r1 = await A('PATCH', '/cards/' + ids.card2, { description: '<img src=x onerror=alert(1)><a href="javascript:alert(1)">j</a><a href=" JaVaScRiPt:alert(1)">k</a><svg onload=alert(1)></svg><a href="att:../../etc">a</a><a href="data:text/html,x">d</a><p style="x" onclick="y">p</p><iframe src=//e></iframe><math><mi xlink:href="javascript:1">m</mi></math>' });
out('XSS in Beschreibung', r1.status); out('… gespeichert', JSON.stringify((await A('GET', '/cards/' + ids.card2)).json?.card?.description));
for (const q of ["'", '\\', '%', '_', '%%%%', "') OR 1=1--", 'a'.repeat(5000), Array(50).fill('ab').join(' '), '\u0000', '\ud800', '(((((((((((', '.*.*.*.*.*.*.*.*.*a']) { const r = await A('GET', '/search?q=' + (q === '\ud800' ? '%ED%A0%80' : encodeURIComponent(q))); out('Suche ' + JSON.stringify(q.slice(0, 20)), `${r.status} ${Math.round(r.ms)} ms ${r.json?.code ?? ''}`); }
for (const p of [1e308, -1e308, 1e12, 'NaN', null]) { const r = await A('PATCH', '/cards/' + ids.card2, { pos: p }); out('pos ' + p, r.status); }
console.log('== Größen');
out('JSON 300 KB', (await A('PATCH', '/cards/' + ids.card2, { description: 'x'.repeat(300000) })).status);
out('JSON 200 KB Beschreibung', (await A('PATCH', '/cards/' + ids.card2, { description: '<p>' + 'x'.repeat(200000) + '</p>' })).status);
out('JSON tief verschachtelt (5000)', (await A('PATCH', '/cards/' + ids.card2, '['.repeat(5000) + ']'.repeat(5000))).status);
out('kaputtes JSON', (await A('PATCH', '/cards/' + ids.card2, '{"a":')).status);
out('JSON mit __proto__', (await A('PATCH', '/cards/' + ids.card2, '{"__proto__":{"admin":true},"title":"p"}')).status);
out('JSON constructor.prototype', (await A('PATCH', '/cards/' + ids.card2, '{"constructor":{"prototype":{"x":1}}}')).status);
console.log('== Uploads');
const up = async (name, type, data, card = ids.card2) => { const fd = new FormData(); fd.append('file', new Blob([data], { type }), name); return req('alice', 'POST', `/api/cards/${card}/attachments`, fd); };
for (const [n, t, d] of [['x.html', 'text/html', '<script>alert(1)</script>'], ['x.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'], ['fake.png', 'image/png', '<html><script>alert(1)</script>'], ['a"\r\nX-Evil: 1.txt', 'text/plain', 'x'], ['../../../etc/passwd', 'text/plain', 'x'], ['n.txt', 'text/html; charset=utf-7', 'x'], ['m.txt', 'x'.repeat(300) + '/y', 'x']]) {
  const r = await up(n, t, d); if (r.status >= 300) { out('Upload ' + JSON.stringify(n), r.status); continue; }
  const id = r.json.id, dl = await raw(`/api/attachments/${id}/download`, { headers: { cookie: `pinak_sid=${sid('alice')}` } }), pv = await raw(`/api/attachments/${id}/preview`, { headers: { cookie: `pinak_sid=${sid('alice')}` } });
  out('Upload ' + JSON.stringify(n.slice(0, 30)), `dl ${dl.status} ${dl.headers.get('content-type')} disp=${dl.headers.get('content-disposition')?.slice(0, 50)} | preview ${pv.status} ${pv.headers.get('content-type')} csp=${pv.headers.get('content-security-policy') ?? '—'}`);
}
const big = Buffer.alloc(26 * 1024 * 1024); const r2 = await up('big.bin', 'application/octet-stream', big); out('Upload 26 MB (Grenze 25)', `${r2.status} ${r2.json?.code}`);
