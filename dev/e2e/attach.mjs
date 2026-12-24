// Anhänge öffnen: in der installierten iPhone-App (navigator.standalone) Teilen-Menü statt Seitenwechsel (kein Weg zurück in iOS),
// mit Name, Typ und Inhalt der Datei; zu spätes Teilen (NotAllowedError) → Rückfrage, dann erneut; Abbrechen ohne Meldung;
// Bildansicht „Teilen / Sichern“; Desktop/Browser unverändert (Download, Seite bleibt); axe
// Bilder auf der Karte: Standard nur Symbol mit Anzahl, Kästchen „Auf der Karte“ im Dialog und in der Großansicht, höchstens 4, Verlauf
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), j = r => r.json();
const bid = (await (await a.post('/api/boards', { data: { name: 'Anhang-Test', projectId: await projectOf(a) } })).json()).id;
const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
const card = await (await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Karte mit Anhang' } })).json();
const pdf = Buffer.from('%PDF-1.4\n% Pinak-Test\n' + 'x'.repeat(5000) + '\n%%EOF\n');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const up = (name, mimeType, buffer) => a.post(`/api/cards/${card.id}/attachments`, { multipart: { file: { name, mimeType, buffer } } });
t0(await up('Prospekt Ä.pdf', 'application/pdf', pdf)); t0(await up('Foto.png', 'image/png', png));
function t0(r) { if (!r.ok()) throw new Error('Upload ' + r.status()); }

const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const phone = { storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
// iPhone-App nachstellen; mode: 'ok' | 'late' (erstes Teilen ohne frisches Tippen abgelehnt) | 'cancel'
const ios = mode => () => {
  Object.defineProperty(navigator, 'standalone', { get: () => true });
  window.__shared = []; let n = 0;
  navigator.canShare = d => !!d?.files?.length;
  navigator.share = async d => {
    n++;
    if (window.__mode === 'late' && n === 1) throw new DOMException('no activation', 'NotAllowedError');
    if (window.__mode === 'cancel') throw new DOMException('abort', 'AbortError');
    const f = d.files[0]; window.__shared.push({ name: f.name, type: f.type, size: f.size, head: await f.slice(0, 8).text() });
  };
};
// iPhone-App: /b/<Board> beim Laden gilt als Start der App (öffnet Standard-Board/Startseite), deshalb das Board dort innerhalb der App öffnen
const open = async (p, app = false) => { if (app) { await p.goto(`${BASE}/`); await p.waitForTimeout(1000); await p.evaluate(id => { history.pushState(null, '', `/b/${id}`); dispatchEvent(new PopStateEvent('popstate')); }, bid); } else await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500); await p.getByText('Karte mit Anhang', { exact: true }).click(); await p.waitForTimeout(900); };
try {
  for (const mode of ['ok', 'late', 'cancel']) {
    console.log(`== iPhone-App: ${mode}`);
    const ctx = await b.newContext(phone), p = await ctx.newPage();
    await p.addInitScript(m => { window.__mode = m; }, mode); await p.addInitScript(ios(mode));
    await open(p, true);
    const url = p.url();
    await p.getByRole('link', { name: 'Prospekt Ä.pdf' }).click(); await p.waitForTimeout(1200);
    if (mode === 'late') {
      const ask = p.getByRole('alertdialog');
      t('zu spät: Rückfrage „… ist geladen“', (await ask.innerText().catch(() => '')).includes('„Prospekt Ä.pdf“ ist geladen.'));
      await ask.getByRole('button', { name: 'Teilen / Sichern' }).click(); await p.waitForTimeout(600);
    }
    const sh = await p.evaluate(() => window.__shared);
    t('Seite bleibt (keine Navigation zum Download)', p.url() === url && await p.getByText('Karte mit Anhang').count() > 0, p.url());
    if (mode === 'cancel') t('Abbrechen: nichts geteilt, keine Fehlermeldung', sh.length === 0 && await p.getByText(/nicht möglich|nicht geladen/).count() === 0);
    else t('Teilen mit Name, Typ und Inhalt', sh.length === 1 && sh[0].name === 'Prospekt Ä.pdf' && sh[0].type === 'application/pdf' && sh[0].size === pdf.length && sh[0].head === '%PDF-1.4', JSON.stringify(sh));
    if (mode === 'ok') {
      t('axe: Kartendialog in der iPhone-App', (await axe(p)) === '', await axe(p));
      await p.getByRole('button', { name: 'Foto.png' }).click(); await p.waitForTimeout(600);
      const link = p.getByRole('link', { name: 'Teilen / Sichern' });
      t('Bildansicht: „Teilen / Sichern“ statt „Herunterladen“', await link.count() === 1);
      await link.click(); await p.waitForTimeout(800);
      const s2 = await p.evaluate(() => window.__shared);
      t('Bild geteilt als image/png, Seite bleibt', s2.length === 2 && s2[1].name === 'Foto.png' && s2[1].type === 'image/png' && p.url() === url, JSON.stringify(s2));
    }
    await ctx.close();
  }

  console.log('== Bilder auf der Karte (Kästchen „Auf der Karte“)');
  for (const n of [2, 3, 4, 5]) t0(await up(`Bild ${n}.png`, 'image/png', png));
  for (const vp of [{ viewport: { width: 1440, height: 900 } }, phone]) {
    const w = vp.viewport.width, ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...vp }), p = await ctx.newPage();
    await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
    const tile = p.locator('[role=group][aria-label="Karte mit Anhang"]');
    t(`${w} px: Standard ohne Bild auf der Karte, Symbol „5 Bilder“`, await tile.locator('img').count() === 0 && (await tile.innerText()).includes('5'), await tile.innerText());
    await tile.click(); await p.waitForTimeout(900);
    const box = n => p.getByRole('checkbox', { name: `Auf der Karte: ${n}` });
    t(`${w} px: je Bild ein Kästchen, keins gewählt`, await p.getByRole('checkbox', { name: /^Auf der Karte/ }).count() === 5 && !(await box('Foto.png').isChecked()));
    if (w > 600) t('axe: Kartendialog mit Kästchen', (await axe(p)) === '', await axe(p));
    await box('Foto.png').check(); await p.waitForTimeout(700);
    t(`${w} px: Board zeigt das gewählte Bild`, await tile.locator('img').count() === 1);
    for (const n of [2, 3, 4]) { await box(`Bild ${n}.png`).check(); await p.waitForTimeout(500); }
    t(`${w} px: bei 4 ist das fünfte gesperrt, mit Hinweis`, await box('Bild 5.png').isDisabled() && await p.getByText('Höchstens 4 Bilder auf der Karte.').count() === 1);
    t(`${w} px: Board zeigt 4 Bilder`, await tile.locator('img').count() === 4);
    await p.getByRole('button', { name: 'Foto.png' }).click(); await p.waitForTimeout(600);
    const lb = p.getByRole('checkbox', { name: 'Auf der Karte: Foto.png' });
    t(`${w} px: Großansicht mit Kästchen (gewählt)`, await lb.count() === 2 && await lb.last().isChecked());
    await lb.last().uncheck(); await p.waitForTimeout(700);
    t(`${w} px: in der Großansicht abgewählt → Board 3 Bilder, Bild 5 wieder wählbar`, await tile.locator('img').count() === 3 && !(await box('Bild 5.png').first().isDisabled()));
    if (w > 600) t('axe: Großansicht mit Kästchen', (await axe(p)) === '', await axe(p));
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    for (const n of ['Bild 2.png', 'Bild 3.png', 'Bild 4.png']) { await box(n).uncheck(); await p.waitForTimeout(400); }
    if (w > 600) { // im Verlauf (gebündelte Einträge aufklappen)
      await p.getByRole('tab', { name: 'Verlauf' }).click(); await p.waitForTimeout(600);
      for (const g of await p.getByRole('button', { name: /Alice hat \d+ Änderungen gemacht/ }).all()) { await g.click(); await p.waitForTimeout(200); }
      t('Verlauf: „Foto.png“ auf die Karte gesetzt und wieder von der Karte genommen', await p.getByText(/„Foto\.png“ auf die Karte gesetzt/).count() >= 1 && await p.getByText(/„Foto\.png“ von der Karte genommen/).count() >= 1, await p.getByRole('tabpanel').last().innerText());
    }
    await ctx.close();
  }

  console.log('== Browser (nicht installiert): Download wie bisher');
  for (const vp of [{ viewport: { width: 1440, height: 900 } }, phone]) {
    const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', acceptDownloads: true, ...vp }), p = await ctx.newPage();
    await open(p); const url = p.url();
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.getByRole('link', { name: 'Prospekt Ä.pdf' }).click()]);
    t(`${vp.viewport.width} px: Download „Prospekt Ä.pdf“, Seite bleibt`, dl.suggestedFilename() === 'Prospekt Ä.pdf' && p.url() === url, dl.suggestedFilename());
    await ctx.close();
  }
} catch (e) { console.log('  FAIL Abbruch:', e.message.split('\n')[0]); fails++; } finally {
  await b.close(); await a.delete(`/api/boards/${bid}`);
  console.log(fails ? `\n${fails} Fehler` : '\nalles ok'); process.exit(fails ? 1 : 0);
}
