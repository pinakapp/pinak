// App-Symbol (Π aus Karten) als SVG und daraus die PNG-Dateien in web/public erzeugen.
// Dasselbe Motiv steht als Inline-SVG im Logo des Hauptmenüs (web/src/MainMenu.tsx); bei Änderungen beide anpassen.
// Aufruf: node dev/app-icon.mjs [Zielordner]   (Standard web/public; nutzt Playwright aus dev/e2e; vorher dort npm install)
// Neue Grafik fürs Android-Symbol immer unter neuer Adresse (icon-maskable-512-vN.png) ablegen und Manifest + sw.js anpassen,
// sonst übernehmen installierte Apps sie nicht zuverlässig (dev/architektur/05-echtzeit-und-offline.md).
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';

const require = createRequire(new URL('./e2e/package.json', import.meta.url));
const { chromium } = require('playwright');
const out = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'public');

const W = '#fff', A = '#fbbf24', B = '#2563eb';
// Kartenstapel: Karten gleich hoch zwischen y0 und y1, Fuge g
const col = (x, y0, y1, cards, g = 7) => {
  const h = (y1 - y0 - g * (cards.length - 1)) / cards.length;
  return cards.map(([f, o], i) => `<rect x="${x}" y="${y0 + i * (h + g)}" width="66" height="${h}" rx="14" fill="${f}" fill-opacity="${o}"/>`).join('');
};
const motif = `<rect x="96" y="122" width="320" height="58" rx="29" fill="${W}"/>`
  + [138, 170, 202].map(cx => `<circle cx="${cx}" cy="151" r="11" fill="${B}"/>`).join('')
  + col(136, 189, 392, [[W, 1], [W, .7]])
  + col(310, 189, 392, [[A, 1], [W, .75], [W, .5]]);
// round = abgerundete Ecken mit Transparenz (normale Symbole), sonst vollflächig (iOS rundet selbst, Android maskiert)
const svg = ({ round = false, scale = 1 } = {}) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b82f6"/><stop offset="1" stop-color="#1d4ed8"/></linearGradient></defs>
<rect width="512" height="512" ${round ? 'rx="112"' : ''} fill="url(#g)"/>
<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${motif}</g></svg>`;

const files = [
  ['icon-192.png', 192, svg({ round: true })],
  ['icon-512.png', 512, svg({ round: true })],
  ['apple-touch-icon.png', 180, svg()],
  // Motiv 8 % kleiner: der überstehende Balken bleibt in der sicheren Zone der runden Maske (Radius 40 %)
  ['icon-maskable-512-v3.png', 512, svg({ scale: .92 })],
];

const b = await chromium.launch();
for (const [name, size, s] of files) {
  const p = await b.newPage({ viewport: { width: size, height: size } });
  await p.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${s}`);
  await p.screenshot({ path: path.join(out, name), omitBackground: true });
  await p.close();
  console.log(name, size);
}
await b.close();
