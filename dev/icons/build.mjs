// Erzeugt web/src/boardIcons.ts aus spec.mjs und den SVG-Dateien von lucide-static.
// Aufruf (Lucide in einem Wegwerfordner installieren, nicht ins Projekt):
//   mkdir /tmp/luc && cd /tmp/luc && npm i lucide-static --ignore-scripts
//   node dev/icons/build.mjs /tmp/luc/node_modules/lucide-static/icons > web/src/boardIcons.ts
// Jede Zeichnung steht nur einmal in der Datei; ein Icon in mehreren Gruppen erscheint dort nur als Schlüssel (in spec.mjs als Text).
import { readFileSync } from 'node:fs';
import { GROUPS } from './spec.mjs';
const dir = process.argv[2]; if (!dir) throw new Error('Pfad zu lucide-static/icons fehlt');
const attrs = s => Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
const q = s => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const defs = new Map(), errors = [];
for (const [, icons] of GROUPS) for (const e of icons) if (Array.isArray(e)) {
  const [key, name, kw] = e;
  if (defs.has(key)) { errors.push(`${key} doppelt definiert (weitere Vorkommen nur als Text)`); continue; }
  let svg; try { svg = readFileSync(`${dir}/${key}.svg`, 'utf8'); } catch { errors.push(`${key} fehlt in Lucide`); continue; }
  const nodes = [...svg.matchAll(/<(path|rect|circle|line|polyline|polygon|ellipse)\s+([^>]*?)\/>/g)].map(m => [m[1], attrs(m[2])]);
  if (!nodes.length) { errors.push(`${key} (leer)`); continue; }
  const lit = o => '{' + Object.entries(o).map(([k, v]) => `${/^[a-z]\w*$/i.test(k) ? k : q(k)}: ${q(v)}`).join(', ') + '}';
  defs.set(key, `  ${q(key)}: { key: ${q(key)}, name: ${q(name)}, kw: ${q(kw)}, node: [${nodes.map(([t, a]) => `[${q(t)}, ${lit(a)}]`).join(', ')}] },`);
}
const out = [];
for (const [gname, icons] of GROUPS) {
  const keys = icons.map(e => Array.isArray(e) ? e[0] : e);
  for (const k of keys) if (!defs.has(k) && !errors.some(x => x.startsWith(k + ' '))) errors.push(`${k} in „${gname}“ ohne Definition`);
  if (new Set(keys).size !== keys.length) errors.push(`„${gname}“ enthält ein Icon doppelt`);
  out.push(`  { name: ${q(gname)}, icons: [${keys.map(q).join(', ')}].map(k => BOARD_ICONS[k]) },`);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log(`// Board-Icons: Auswahl aus Lucide (https://lucide.dev, ISC-Lizenz, siehe icons.LICENSE.txt). Nur die hier gelisteten Zeichnungen sind enthalten.
// Erzeugt mit dev/icons/build.mjs aus dev/icons/spec.mjs (nicht von Hand ändern). kw = Suchwörter. Ein Icon kann in mehreren Gruppen stehen.
export type IconNode = [string, Record<string, string>][];
export type BoardIconDef = { key: string; name: string; kw: string; node: IconNode };
export const BOARD_ICONS: Record<string, BoardIconDef> = {
${[...defs.values()].join('\n')}
};
export const BOARD_ICON_GROUPS: { name: string; icons: BoardIconDef[] }[] = [
${out.join('\n')}
];

// Suche: Groß-/Kleinschreibung, Umlaute (ä = a, ß = ss) und Reihenfolge der Wörter spielen keine Rolle; jedes eingegebene Wort muss in Name, Suchwörtern, Schlüssel oder einer Gruppe des Icons vorkommen.
// Jedes Icon erscheint in den Treffern nur einmal (in der ersten passenden Gruppe), sonst stünden mehrere gleiche Auswahlknöpfe nebeneinander.
const fold = (s: string) => s.toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
const HAY = new Map<string, string>();
for (const g of BOARD_ICON_GROUPS) for (const i of g.icons) HAY.set(i.key, (HAY.get(i.key) ?? fold(\`\${i.name} \${i.kw} \${i.key.replace(/-/g, ' ')}\`)) + ' ' + fold(g.name));
export function filterIconGroups(q: string) {
  const words = fold(q).split(/\\s+/).filter(Boolean);
  if (!words.length) return BOARD_ICON_GROUPS;
  const seen = new Set<string>();
  return BOARD_ICON_GROUPS.map(g => ({ ...g, icons: g.icons.filter(i => !seen.has(i.key) && words.every(w => HAY.get(i.key)!.includes(w)) && !!seen.add(i.key)) })).filter(g => g.icons.length);
}`);
