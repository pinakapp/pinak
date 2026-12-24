#!/usr/bin/env node
// Sucht sichtbare Texte in der Oberfläche, die nicht aus web/src/texts/ kommen.
// Aufruf: node dev/texts-check.mjs [Datei …]   (ohne Angabe: alle Dateien in web/src; --summary = nur Anzahl je Datei; --server = Codes der Server-Meldungen vergleichen;
//   --langs = jede weitere Sprache gegen Deutsch: gleiche Schlüssel, Platzhalter und Mehrzahlformen, nichts leer, in Oberfläche und Server dieselben Sprachen)
// Heuristik: Zeichenketten mit Umlaut/ß oder mindestens zwei Wörtern mit Großbuchstaben, Text zwischen JSX-Tags,
// Attribute aria-label/title/placeholder/label/alt mit festem Text. Kommentare zählen nicht.
// Bewusst ausgenommen: texts/ selbst, boardIcons.ts (erzeugt, Namen/Suchwörter kommen später aus dev/icons/spec.mjs).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('../web/src/', import.meta.url).pathname;
const SKIP = [/^texts\//, /^boardIcons\.ts$/, /\.d\.ts$/];
const CONST = /^[A-Z][A-Z0-9_]+$/; // Umgebungsvariablen u. ä.
const ALLOW = new Set(['Pinak', 'Wiki', 'OK', 'Esc', 'Escape', 'Enter', 'Tab', 'Backspace', 'Delete', 'Home', 'End', 'Space', 'Files']);
const args = process.argv.slice(2), summary = args.includes('--summary');
const files = args.filter(a => !a.startsWith('--'));

// --server: Codes der Server-Meldungen (server/texts.ts, API) und der Oberfläche (de.ts, Bereich server) müssen gleich sein; außerdem
// jeder Code, den der Server (server/*.ts, server/routes/*.ts) mit err('…') sendet, muss in server/texts.ts stehen.
if (args.includes('--server')) {
  const keys = src => [...src.matchAll(/^\s+(?:'([\w-]+)'|([\w]+)):\s*'/gm)].map(m => m[1] ?? m[2]);
  const srv = readFileSync(new URL('../server/texts.ts', import.meta.url), 'utf8'), de = readFileSync(join(root, 'texts/de.ts'), 'utf8');
  const api = new Set(keys(srv.split('export const API = {')[1].split('} as const;')[0]));
  const ui = new Set(keys(de.split('\n  server: {')[1].split('\n  },')[0]));
  const srvDir = new URL('../server/', import.meta.url).pathname, srvFiles = [...readdirSync(srvDir).map(f => join(srvDir, f)), ...readdirSync(join(srvDir, 'routes')).map(f => join(srvDir, 'routes', f))].filter(f => f.endsWith('.ts') && !f.endsWith('/texts.ts'));
  const used = new Set(srvFiles.flatMap(f => [...readFileSync(f, 'utf8').matchAll(/\berr(?:Key)?\('([\w-]+)'/g)].map(m => m[1])));
  const bad = [...[...api].filter(k => !ui.has(k)).map(k => `nur im Server: ${k}`), ...[...ui].filter(k => !api.has(k)).map(k => `nur in de.ts: ${k}`), ...[...used].filter(k => !api.has(k)).map(k => `gesendet, aber ohne Text: ${k}`)];
  console.log(bad.length ? bad.join('\n') : `Server-Codes: ${api.size} in beiden Listen, ${used.size} direkt gesendet.`);
  process.exit(bad.length ? 1 : 0);
}

// --langs: web/src/texts/<sprache>.ts und TEXTS in server/texts.ts gegen Deutsch (Node lädt die TypeScript-Dateien direkt, sie enthalten nur Daten)
if (args.includes('--langs')) {
  const bad = [], ph = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
  const cmp = (ref, other, where) => {
    if (typeof ref === 'string') {
      if (typeof other !== 'string') return bad.push(`${where}: Text fehlt oder hat eine andere Form`);
      if (!other.trim() && ref.trim()) bad.push(`${where}: leer`);
      if (ph(ref) !== ph(other)) bad.push(`${where}: Platzhalter {${ph(other)}} statt {${ph(ref)}}`);
      return;
    }
    if (Array.isArray(ref)) { if (!Array.isArray(other) || other.length !== ref.length) bad.push(`${where}: Liste mit ${ref.length} Einträgen erwartet`); else ref.forEach((r, i) => cmp(r, other[i], `${where}[${i}]`)); return; }
    if (typeof other !== 'object' || other === null || Array.isArray(other)) return bad.push(`${where}: Bereich fehlt`);
    for (const k of Object.keys(ref)) if (k !== 'locale') cmp(ref[k], other[k], where ? `${where}.${k}` : k);
    for (const k of Object.keys(other)) if (!(k in ref)) bad.push(`${where ? `${where}.` : ''}${k}: nur in dieser Sprache`);
  };
  const web = readdirSync(join(root, 'texts')).filter(f => /^[a-z]{2}\.ts$/.test(f)).map(f => f.slice(0, 2)).sort();
  const de = (await import(join(root, 'texts/de.ts'))).default;
  for (const l of web.filter(l => l !== 'de')) cmp(de, (await import(join(root, `texts/${l}.ts`))).default, `${l}.ts:`);
  const { TEXTS } = await import(new URL('../server/texts.ts', import.meta.url).pathname), srv = Object.keys(TEXTS).sort();
  for (const l of srv.filter(l => l !== 'de')) cmp(TEXTS.de, TEXTS[l], `server ${l}:`);
  // Icon-Gruppen: Deutsch = Namen in boardIcons.ts (aus spec.mjs), Reihenfolge der Schlüssel wie ICON_GROUPS in ManageDialog.tsx
  const groups = [...readFileSync(join(root, 'boardIcons.ts'), 'utf8').matchAll(/^  \{ name: '([^']+)', icons:/gm)].map(m => m[1]);
  const order = (readFileSync(join(root, 'ManageDialog.tsx'), 'utf8').match(/const ICON_GROUPS = \[([^\]]*)\]/)?.[1] ?? '').match(/[\w-]+/g) ?? [];
  if (Object.values(de.manage.iconGroups).join('|') !== groups.join('|')) bad.push(`de.ts manage.iconGroups passt nicht zu den Gruppen in boardIcons.ts (${groups.join(', ')})`);
  if (Object.keys(de.manage.iconGroups).join() !== order.join()) bad.push('ICON_GROUPS in ManageDialog.tsx hat andere Schlüssel oder Reihenfolge als manage.iconGroups');
  if (web.join() !== srv.join()) bad.push(`Sprachen der Oberfläche (${web.join(', ')}) und des Servers (${srv.join(', ')}) sind verschieden`);
  console.log(bad.length ? bad.map(b => b.replace(/:\./, ': ')).join('\n') : `Sprachen: ${web.join(', ')} – gleiche Schlüssel und Platzhalter in Oberfläche und Server.`);
  process.exit(bad.length ? 1 : 0);
}

const walk = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|mjs)$/.test(f) ? [p] : []; });
const list = (files.length ? files.map(f => join(process.cwd(), f)) : walk(root)).filter(p => !SKIP.some(r => r.test(relative(root, p))));

// Kommentare entfernen, Zeilen behalten (Zeichenketten bleiben unangetastet)
function strip(src) {
  let out = '', i = 0, q = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (q) { out += c; if (c === '\\') { out += n ?? ''; i += 2; continue; } if (c === q) q = null; i++; continue; }
    if (c === '/' && n === '/' && !/[:"'`]$/.test(out.slice(-1))) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); const part = src.slice(i, e + 2); out += part.replace(/[^\n]/g, ''); i = e + 2; continue; }
    if (c === "'" || c === '"' || c === '`') q = c;
    out += c; i++;
  }
  return out;
}

const german = s => /[äöüÄÖÜß]/.test(s) || /\b[A-ZÄÖÜ][a-zäöüß]{2,}\b.*\s\S*[a-zäöüß]{2,}/.test(s) || /^[A-ZÄÖÜ][a-zäöüß]{3,}$/.test(s);
const code = s => /^[\w.:/#?=&%-]*$/.test(s) && !/^[A-ZÄÖÜ][a-zäöüß]{3,}$/.test(s) || /^(Mod|Control|Shift|Arrow|Page)/.test(s) || /^\s*$/.test(s);
let total = 0; const per = [];
for (const f of list) {
  const lines = strip(readFileSync(f, 'utf8')).split('\n'), hits = [];
  lines.forEach((line, i) => {
    const found = new Set();
    for (const m of line.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
      const s = (m[1] ?? m[2] ?? m[3]).replace(/\$\{[^}]*\}/g, '');
      if (german(s) && !code(s) && !/^(import|from)\b/.test(line.trim()) && !ALLOW.has(s.trim())) found.add(s.trim());
    }
    for (const m of line.matchAll(/(?<![=-])>([^<>{}]*[A-Za-zÄÖÜäöüß]{2,}[^<>{}]*)</g)) { const s = m[1].trim(); if (s && !/[=;()]|=>|&&|^[,:]|\w:$/.test(s) && !ALLOW.has(s) && !CONST.test(s)) found.add(s); }
    for (const m of line.matchAll(/(?<![=-])>([^<>{}]*[A-Za-zÄÖÜäöüß]{2,}[^<>{}=;]*)$/g)) { const s = m[1].trim(); if (s && german(s) && !/=>|&&|\)|\(/.test(s) && !ALLOW.has(s)) found.add(s); }
    for (const s of found) hits.push(`${relative(process.cwd(), f)}:${i + 1}  ${s.slice(0, 110)}`);
  });
  if (hits.length) { per.push([hits.length, relative(process.cwd(), f)]); if (!summary) console.log(hits.join('\n')); }
  total += hits.length;
}
if (summary) per.sort((a, b) => b[0] - a[0]).forEach(([n, f]) => console.log(String(n).padStart(4), f));
console.log(total ? `\n${total} Text(e) außerhalb von web/src/texts/` : 'Keine festen Texte gefunden.');
process.exit(total ? 1 : 0);
