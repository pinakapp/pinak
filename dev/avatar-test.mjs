// Test von server/avatar.ts (Laden des Foto-Avatars): Aufruf `node dev/avatar-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
const out = '/tmp/avatar-test.mjs';
await build({ entryPoints: ['server/avatar.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const { loadPhoto, isPublicIp, sniff, allowedHosts } = await import(pathToFileURL(out).href);
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, 'war', a, 'erwartet', b); } };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const big = Buffer.concat([PNG, Buffer.alloc(160 * 1024)]);
const srv = createServer((q, r) => {
  if (q.url === '/ok') return r.end(PNG);
  if (q.url === '/404') { r.statusCode = 404; return r.end(); }
  if (q.url === '/big') return r.end(big);
  if (q.url === '/html') return r.end('<html>x</html>' + ' '.repeat(40));
  if (q.url === '/redir') { r.statusCode = 302; r.setHeader('location', '/ok'); return r.end(); }
  if (q.url === '/slow') return; // antwortet nie
});
await new Promise(r => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
const H = allowedHosts('https://sso.example.com/application/o/x/', 'www.gravatar.com, other.example');
eq('Hosts', [...H].sort(), ['other.example', 'sso.example.com', 'www.gravatar.com']);
eq('IP 127.0.0.1 gesperrt', isPublicIp('127.0.0.1'), false);
for (const ip of ['192.0.0.1', '192.0.2.5', '198.51.100.7', '203.0.113.9', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) eq(`privat ${ip}`, isPublicIp(ip), false);
for (const ip of ['192.0.73.2', '203.0.114.1', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) eq(`öffentlich ${ip}`, isPublicIp(ip), true);
eq('PNG erkannt', sniff(PNG), 'image/png'); eq('HTML nicht erkannt', sniff(Buffer.from('<html>................')), null);
const dev = { allowPrivate: true, allowHttp: true }, local = new Set(['127.0.0.1']), u = p => `http://127.0.0.1:${port}${p}`;
eq('data:-Bild', (await loadPhoto('data:image/png;base64,' + PNG.toString('base64'), H))?.mime, 'image/png');
eq('data: mit falschem Inhalt', await loadPhoto('data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64'), H), null);
eq('leer / kein String', [await loadPhoto('', H), await loadPhoto(undefined, H), await loadPhoto(42, H)], [null, null, null]);
eq('http ohne Freigabe', await loadPhoto(u('/ok'), local), null);
eq('privat ohne Freigabe', await loadPhoto('https://127.0.0.1/x', local), null);
eq('fremder Host', await loadPhoto('https://evil.example/x.png', H), null);
eq('Zugangsdaten in der URL', await loadPhoto('https://u:p@www.gravatar.com/avatar/x', H), null);
eq('file:', await loadPhoto('file:///etc/passwd', H), null);
eq('Bild (Test-Server)', (await loadPhoto(u('/ok'), local, dev))?.mime, 'image/png');
const why = []; eq('404 = kein Foto', await loadPhoto(u('/404'), local, { ...dev, why: r => why.push(r) }), null);
eq('Grund wird gemeldet', why, ['beim Bilddienst gibt es kein Bild (404)']);
const w2 = []; await loadPhoto('https://evil.example/x', H, { why: r => w2.push(r) }); await loadPhoto(undefined, H, { why: r => w2.push(r) });
eq('Gründe: Host, Claim', w2, ['Host evil.example nicht erlaubt (AVATAR_HOSTS)', 'kein picture-Claim']);
eq('zu groß', await loadPhoto(u('/big'), local, dev), null);
eq('kein Bild', await loadPhoto(u('/html'), local, dev), null);
eq('Weiterleitung wird nicht gefolgt', await loadPhoto(u('/redir'), local, dev), null);
const t = Date.now(); let err = null; try { await loadPhoto(u('/slow'), local, dev); } catch (e) { err = e.message; }
eq('Zeitüberschreitung wirft', [err, Date.now() - t < 5000], ['Zeitüberschreitung', true]);
srv.closeAllConnections(); srv.close(); console.log(fail ? `${fail} FAIL` : 'alles ok'); process.exit(fail ? 1 : 0);
