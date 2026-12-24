// Nur für smoke.sh: ein „strenger“ Anmeldedienst. Sitzt als https://oidc:8080 vor einem zweiten Mock (UPSTREAM, mit rotateRefreshToken)
// und lässt jedes Refresh-Token nur einmal zu (wie Anbieter mit Rotation und Erkennung der Wiederverwendung): ein zweites Einlösen ergibt invalid_grant.
// Steuerung über POST /__mode?m=… (revoke: alle Refresh-Anfragen invalid_grant; noid: Refresh-Antworten ohne id_token; dropgroups: UserInfo ohne Gruppen; reset)
// und GET /__stats (Zahl der Refresh-Anfragen, abgelehnte Wiederverwendungen, UserInfo-Abrufe). Start: node strict-oidc.mjs (Zertifikat aus /certs).
import { createServer, request } from 'node:https';
import { readFileSync } from 'node:fs';

const UP = new URL(process.env.UPSTREAM ?? 'https://oidc-real:8080');
const used = new Set(), mode = new Set(), stats = { refresh: 0, reused: 0, userinfo: 0 };
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

createServer({ key: readFileSync('/certs/key.pem'), cert: readFileSync('/certs/cert.pem') }, (req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c)).on('end', () => {
    const body = Buffer.concat(chunks), url = new URL(req.url, 'https://oidc:8080');
    if (url.pathname === '/__mode') { const m = url.searchParams.get('m'); if (m === 'reset') mode.clear(); else mode.add(m); return json(res, 200, [...mode]); }
    if (url.pathname === '/__stats') return json(res, 200, stats);
    const refresh = req.method === 'POST' && url.pathname.endsWith('/token') && new URLSearchParams(body.toString()).get('grant_type') === 'refresh_token';
    if (refresh) {
      stats.refresh++;
      const rt = new URLSearchParams(body.toString()).get('refresh_token');
      if (mode.has('revoke')) return json(res, 400, { error: 'invalid_grant', error_description: 'gesperrt (Test)' });
      if (used.has(rt)) { stats.reused++; return json(res, 400, { error: 'invalid_grant', error_description: 'Refresh-Token schon benutzt (Test)' }); }
      used.add(rt);
    }
    const userinfo = url.pathname.endsWith('/userinfo');
    if (userinfo) stats.userinfo++;
    const up = request({ host: UP.hostname, port: UP.port, path: req.url, method: req.method, headers: { ...req.headers, host: 'oidc:8080' }, rejectUnauthorized: false }, r => {
      const out = [];
      r.on('data', c => out.push(c)).on('end', () => {
        let data = Buffer.concat(out);
        const edit = (refresh && mode.has('noid')) || (userinfo && mode.has('dropgroups'));
        if (edit && r.statusCode === 200) {
          const d = JSON.parse(data.toString());
          if (refresh) delete d.id_token; else d.groups = [];
          data = Buffer.from(JSON.stringify(d));
        }
        const h = { ...r.headers, 'content-length': data.length }; delete h['transfer-encoding'];
        res.writeHead(r.statusCode, h); res.end(data);
      });
    });
    up.on('error', e => json(res, 502, { error: String(e) }));
    up.end(body);
  });
}).listen(8080, () => console.log('strenger Anmeldedienst bereit'));
