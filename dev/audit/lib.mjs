import { readFileSync } from 'node:fs';
export const ST = process.env.AUDIT_STATE || '/tmp/pinak-audit';
export const B = 'http://127.0.0.1:3000';
export const sid = u => readFileSync(`${ST}/jars/${u}.sid`, 'utf8').trim();
let ipn = 0; export const ip = () => `10.99.${(ipn >> 8) & 255}.${ipn++ & 255}`;
export async function req(user, method, path, body, extra = {}) {
  const h = { 'x-requested-with': 'pinak', 'x-forwarded-for': extra.ip ?? ip(), ...(user ? { cookie: `pinak_sid=${typeof user === 'string' && user.length > 20 ? user : sid(user)}` } : {}), ...(extra.headers ?? {}) };
  let payload;
  if (body !== undefined && !(body instanceof FormData)) { h['content-type'] = 'application/json'; payload = typeof body === 'string' ? body : JSON.stringify(body); } else payload = body;
  const t = performance.now();
  const r = await fetch(B + path, { method, headers: h, body: payload, redirect: 'manual' });
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch {}
  return { status: r.status, text, json, headers: r.headers, ms: performance.now() - t };
}
