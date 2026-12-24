#!/usr/bin/env bash
# Test der Absatz-Zusammenführung (web/src/merge3.ts), ohne Browser und Datenbank
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
npx esbuild web/src/merge3.ts --bundle --format=esm --outfile="$T/merge3.mjs" --log-level=warning
cat > "$T/test.mjs" <<'J'
import { merge3 } from './merge3.mjs';
let pass = 0, fail = 0; const eq = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : `\n     erwartet ${JSON.stringify(want)}\n     war      ${JSON.stringify(got)}`); };
const B = ['A', 'B', 'C'];
eq('nichts geändert', merge3(B, B, B), { clean: true, blocks: B, conflicts: 0 });
eq('nur die andere Person ändert', merge3(B, B, ['A', 'B2', 'C']).blocks, ['A', 'B2', 'C']);
eq('nur ich ändere', merge3(B, ['A', 'B', 'C2'], B).blocks, ['A', 'B', 'C2']);
eq('verschiedene Absätze → automatisch zusammengeführt', merge3(B, ['A2', 'B', 'C'], ['A', 'B', 'C2']), { clean: true, blocks: ['A2', 'B', 'C2'], conflicts: 0 });
eq('beide ergänzen am Ende (verschiedene Zeilen) → Konflikt', merge3(B, [...B, 'mein'], [...B, 'dein']).clean, false);
eq('beide ergänzen denselben Absatz am Ende → keine Doppelung', merge3(B, [...B, 'X'], [...B, 'X']).blocks, [...B, 'X']);
eq('ich füge vorn ein, die andere Person ändert hinten', merge3(B, ['neu', ...B], ['A', 'B', 'C2']).blocks, ['neu', 'A', 'B', 'C2']);
eq('ich lösche B, die andere Person ändert C (unveränderter Absatz dazwischen)', merge3(['A', 'B', 's', 'C'], ['A', 's', 'C'], ['A', 'B', 's', 'C2']).blocks, ['A', 's', 'C2']);
eq('direkt benachbarte Änderungen ohne Absatz dazwischen sind ein gemeinsamer Abschnitt → Konflikt (wie bei Git)', merge3(B, ['A', 'C'], ['A', 'B', 'C2']).clean, false);
eq('ich lösche B, die andere Person ändert B → Konflikt', merge3(B, ['A', 'C'], ['A', 'B2', 'C']).clean, false);
eq('beide löschen B', merge3(B, ['A', 'C'], ['A', 'C']).blocks, ['A', 'C']);
eq('beide ändern denselben Absatz gleich', merge3(B, ['A', 'B2', 'C'], ['A', 'B2', 'C']).blocks, ['A', 'B2', 'C']);
const c = (p) => merge3(B, ['A', 'B-mein', 'C'], ['A', 'B-dein', 'C'], p);
eq('Konflikt: mine gewinnt am Konflikt', c('mine').blocks, ['A', 'B-mein', 'C']);
eq('Konflikt: theirs gewinnt am Konflikt', c('theirs').blocks, ['A', 'B-dein', 'C']);
eq('Konflikt: beide untereinander (andere zuerst)', c('both').blocks, ['A', 'B-dein', 'B-mein', 'C']);
eq('Konflikt zählt', c('both').conflicts, 1);
const D = ['A', 's1', 'B', 's2', 'C'], d = (p) => merge3(D, ['A-mein', 's1', 'B-mein', 's2', 'C'], ['A', 's1', 'B-dein', 's2', 'C2'], p);
eq('mine gewinnt nur am Konflikt, fremde Änderung an C bleibt', d('mine').blocks, ['A-mein', 's1', 'B-mein', 's2', 'C2']);
eq('theirs gewinnt nur am Konflikt, meine Änderung an A bleibt', d('theirs').blocks, ['A-mein', 's1', 'B-dein', 's2', 'C2']);
eq('leere Basis, beide schreiben', merge3([], ['mein'], ['dein']).clean, false);
eq('leere Basis, nur ich', merge3([], ['mein'], []).blocks, ['mein']);
eq('leere Basis, nur die andere Person', merge3([], [], ['dein']).blocks, ['dein']);
eq('ich leere alles, die andere Person ändert nichts', merge3(B, [], B).blocks, []);
eq('ich leere alles, die andere Person ändert B → Konflikt', merge3(B, [], ['A', 'B2', 'C']).clean, false);
eq('Reihenfolge bleibt bei zwei Einfügungen an verschiedenen Stellen', merge3(B, ['x', ...B], [...B, 'y']).blocks, ['x', 'A', 'B', 'C', 'y']);
const big = Array.from({ length: 400 }, (_, i) => 'P' + i), t0 = Date.now(); const r = merge3(big, big.map((x, i) => (i === 10 ? 'm' : x)), big.map((x, i) => (i === 390 ? 't' : x)));
eq('400 Absätze: richtig und schnell (< 500 ms)', [r.blocks[10], r.blocks[390], Date.now() - t0 < 500], ['m', 't', true]);
console.log(`\nErgebnis: ${pass} ok, ${fail} fehlgeschlagen`); process.exit(fail ? 1 : 0);
J
node "$T/test.mjs"
