// Foto-Avatar: Das Bild kommt aus dem Claim `picture` des Anmeldedienstes und wird serverseitig geladen und in der Datenbank gespeichert
// (die Browser kontaktieren den Bilddienst nie; die CSP erlaubt nur 'self' und data:). Gesperrt: alles außer https, fremde Hosts, private Adressen, Weiterleitungen.
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';

export const MAX_AVATAR = 150 * 1024, TIMEOUT_MS = 3000;
export type Photo = { mime: string; data: Buffer; sha: string };

// Erlaubte Hosts: Host des Anmeldedienstes plus AVATAR_HOSTS (kommagetrennt, Standard www.gravatar.com)
export const allowedHosts = (issuer: string, list = process.env.AVATAR_HOSTS ?? 'www.gravatar.com') =>
  new Set([new URL(issuer).hostname, ...list.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)]);

// Nur öffentliche Adressen (kein Loopback, privat, Link-Local, CGNAT, Multicast, ULA, IPv4-in-IPv6)
export function isPublicIp(ip: string): boolean {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); if (m) ip = m[1];
  if (isIP(ip) === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || (a === 198 && (b === 18 || b === 19)));
  }
  if (isIP(ip) === 6) { const l = ip.toLowerCase(); return !(l === '::' || l === '::1' || /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || l.startsWith('ff') || l.startsWith('64:ff9b') || l.startsWith('2001:db8')); }
  return false;
}

// Typ an den Anfangsbytes erkennen (dem Content-Type der Gegenseite wird nicht vertraut)
export function sniff(b: Buffer): string | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
const photo = (data: Buffer): Photo | null => { const mime = data.length <= MAX_AVATAR ? sniff(data) : null; return mime ? { mime, data, sha: createHash('sha256').update(data).digest('hex') } : null; };

// → Photo, null (kein verwertbares Foto: Claim leer, 404, falscher Typ, zu groß, nicht erlaubt) oder wirft bei Netzstörung (dann das alte Foto behalten)
export async function loadPhoto(picture: unknown, hosts: Set<string>, opts: { allowPrivate?: boolean; allowHttp?: boolean; why?: (reason: string) => void } = {}): Promise<Photo | null> {
  const no = (reason: string) => { opts.why?.(reason); return null; }; // Grund für das Protokoll (ohne die Adresse selbst, sie enthält den Hash der E-Mail-Adresse)
  if (typeof picture !== 'string' || !picture) return no('kein picture-Claim');
  if (picture.length > 4096) return no('picture-Adresse zu lang');
  const d = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(picture);
  if (d) return photo(Buffer.from(d[2], 'base64')) ?? no('eingebettetes Bild ist zu groß oder kein JPEG/PNG/WebP');
  let u: URL; try { u = new URL(picture); } catch { return no('picture ist keine gültige Adresse'); }
  if (u.protocol !== 'https:' && !(opts.allowHttp && u.protocol === 'http:')) return no(`Protokoll ${u.protocol} nicht erlaubt (nur https)`);
  if (u.username || u.password) return no('Zugangsdaten in der Adresse');
  if (!hosts.has(u.hostname.toLowerCase())) return no(`Host ${u.hostname} nicht erlaubt (AVATAR_HOSTS)`);
  const addrs = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true });
  const ok = addrs.filter(a => opts.allowPrivate || isPublicIp(a.address));
  if (!ok.length || ok.length !== addrs.length) return no(`Host ${u.hostname} löst auf eine nicht öffentliche Adresse auf: ${addrs.map(a => a.address).join(', ')}`); // auch eine einzige private Adresse in der Antwort sperrt (DNS-Rebinding)
  const ip = ok[0].address;
  let http: typeof request = request; if (u.protocol === 'http:') http = (await import('node:http')).request as any;
  return new Promise((resolve, reject) => {
    const req = http(u, { lookup: (_h: string, o: any, cb: any) => (o?.all ? cb(null, [{ address: ip, family: isIP(ip) }]) : cb(null, ip, isIP(ip))), // feste, geprüfte Adresse (kein zweiter DNS-Abruf)
      timeout: TIMEOUT_MS, headers: { accept: 'image/jpeg,image/png,image/webp', 'user-agent': 'Pinak' } }, res => {
      if (res.statusCode !== 200) { res.resume(); return resolve(no(res.statusCode === 404 ? 'beim Bilddienst gibt es kein Bild (404)' : `Bilddienst antwortet mit ${res.statusCode}`)); } // 404 (kein Foto), Weiterleitung und alles andere: kein Foto
      const parts: Buffer[] = []; let n = 0;
      res.on('data', (c: Buffer) => { n += c.length; if (n > MAX_AVATAR) { req.destroy(); resolve(no('Bild größer als 150 KB')); } else parts.push(c); });
      res.on('end', () => resolve(photo(Buffer.concat(parts)) ?? no('kein JPEG, PNG oder WebP')));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', reject);
    req.end();
  });
}
