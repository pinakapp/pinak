// Prüft die Dokumentation: Mermaid-Diagramme (Syntax), Links, Anker und Bilder in README.md und docs/.
// Mermaid und jsdom gehören nicht zum Projekt. Zum Prüfen das Skript in ein Wegwerfverzeichnis kopieren:
//   mkdir /tmp/docs-check && cd /tmp/docs-check && npm init -y && npm i mermaid jsdom && cp <repo>/dev/docs-check.mjs . && node docs-check.mjs <repo>
// (Bare Imports löst Node relativ zum Ort des Skripts auf, deshalb die Kopie.) Endet mit Exit-Code 1, wenn etwas nicht stimmt.
import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
globalThis.window = dom.window; globalThis.document = dom.window.document;
try { Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true }); } catch {}
const { default: mermaid } = await import('mermaid'); mermaid.initialize({ startOnLoad: false });
const root = process.argv[2] ?? '.'; // Wurzel des Repositorys
const files = [join(root, 'README.md')]; (function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.md')) files.push(p); } })(join(root, 'docs'));
const slug = h => h.trim().toLowerCase().replace(/[`*_~]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
const anchors = new Map(); for (const f of files) { const set = new Set(); for (const l of readFileSync(f, 'utf8').split('\n')) { const m = l.match(/^#{1,6}\s+(.*)$/); if (m) set.add(slug(m[1])); } anchors.set(f, set); }
let bad = 0, nd = 0, nl = 0, ni = 0;
for (const f of files) {
  const s = readFileSync(f, 'utf8'), rel = f.replace(root + '/', '');
  const blocks = [...s.matchAll(/```mermaid\n([\s\S]*?)```/g)];
  for (const [i, m] of blocks.entries()) { nd++; try { await mermaid.parse(m[1]); } catch (e) { bad++; console.log(`DIAGRAMM ${rel} #${i + 1}: ${String(e.message).split('\n').slice(0, 3).join(' | ').slice(0, 200)}`); } }
  const text = s.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, ''); // Codeblöcke und Inline-Code sind keine Links
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const url = m[1]; if (/^(https?:|mailto:)/.test(url)) continue;
    const [path, anchor] = url.split('#'); const target = path ? resolve(dirname(f), path) : f;
    if (m[0].startsWith('!')) ni++; else nl++;
    if (!existsSync(target)) { bad++; console.log(`LINK ${rel}: ${url} -> Datei fehlt`); continue; }
    if (anchor && target.endsWith('.md') && !anchors.get(target)?.has(decodeURIComponent(anchor))) { bad++; console.log(`ANKER ${rel}: ${url} -> Überschrift nicht gefunden (vorhanden: ${[...(anchors.get(target) ?? [])].slice(0, 4).join(', ')} …)`); }
  }
}
console.log(`\n${files.length} Dateien, ${nd} Diagramme, ${nl} Links, ${ni} Bilder geprüft, ${bad} Probleme`);
process.exit(bad ? 1 : 0);
