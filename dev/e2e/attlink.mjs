// Verweise auf Anhänge: Link-Dialog der Beschreibung und Link-Knopf der Kommentar-Leiste bieten die Anhänge der Karte an,
// gespeichert als att:<Id>; Klick auf einen Verweis: Bild → Großansicht, Datei → Download, fehlender Anhang → Toast; Kopieren sperrt „Anhänge“, solange die Beschreibung
// mit Verweisen mitkommt; axe. Bereinigung, Kopieren, Export und Import im Detail: smoke.sh.
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf, quiet, track, until } from './lib.mjs';
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const bob = await bo.get('/api/me').then(j);
const bid = (await a.post('/api/boards', { data: { name: 'Verweis-Test', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
const cid = (await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Verweise' } }).then(j)).id;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const up = async (name, mimeType, buffer) => (await a.post(`/api/cards/${cid}/attachments`, { multipart: { file: { name, mimeType, buffer } } }).then(j)).id;
const img = await up('Bild.png', 'image/png', png), txt = await up('Plan.txt', 'text/plain', Buffer.from('Plan-Inhalt'));
const card = async () => (await a.get(`/api/cards/${cid}`).then(j));

const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async p => (await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const ctx = await b.newContext({ storageState: 'bob.json', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const p = await ctx.newPage(); track(p);
await p.goto(`${BASE}/b/${bid}?karte=${cid}`); await quiet(p);
const dlg = p.getByRole('dialog', { name: 'Verweise' });
const ask = p.getByRole('alertdialog');

{ // Beschreibung: Link-Dialog mit Anhängen, ohne Markierung wird der Name der Linktext
  const ed = dlg.locator('[contenteditable="true"]').first();
  await ed.click(); await p.keyboard.type('Siehe ');
  await dlg.getByRole('toolbar', { name: 'Formatierung', exact: true }).getByRole('button', { name: 'Link einfügen oder bearbeiten' }).click(); await quiet(p);
  const picks = ask.getByRole('group', { name: 'Anhang der Karte' });
  t('Link-Dialog: Anhänge der Karte zur Auswahl', (await picks.getByRole('button').allInnerTexts()).map(s => s.trim()).sort().join(',') === 'Bild.png,Plan.txt');
  const v = await axe(p); t(`axe Link-Dialog: 0 Verstöße ${v}`, !v);
  await picks.getByRole('button', { name: 'Plan.txt' }).click();
  t('… Anhang gewählt: Link „Plan.txt“ im Text, gespeichert als att:<Id>', await until(async () => (await card()).card.description.includes(`href="att:${txt}"`) && (await card()).card.description.includes('>Plan.txt</a>'), 6000), (await card()).card.description);
  t('… Büroklammer vor dem Verweis', await ed.locator(`a[href="att:${txt}"]`).evaluate(e => getComputedStyle(e, '::before').content !== 'none'));
  const dl = p.waitForEvent('download', { timeout: 5000 }).catch(() => null);
  await ed.locator(`a[href="att:${txt}"]`).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  const d = await dl; t('Strg + Klick auf den Verweis: Download der Datei', d?.suggestedFilename() === 'Plan.txt', d?.suggestedFilename());
}

{ // Kommentar: Link-Knopf der Leiste mit Anhang, Klick auf den Verweis öffnet das Bild groß
  const ta = dlg.getByRole('textbox', { name: 'Kommentar schreiben' });
  await ta.click(); await ta.fill('Foto: ');
  await dlg.getByRole('toolbar', { name: 'Formatierung des Kommentars' }).getByRole('button', { name: 'Link einfügen oder bearbeiten' }).click(); await quiet(p);
  await ask.getByRole('group', { name: 'Anhang der Karte' }).getByRole('button', { name: 'Bild.png' }).click();
  t('Kommentar: Verweis als [Bild.png](att:<Id>) eingefügt, Fokus im Feld', (await ta.inputValue()) === `Foto: [Bild.png](att:${img})` && await ta.evaluate(e => e === document.activeElement), await ta.inputValue());
  await dlg.getByRole('button', { name: 'Kommentieren' }).click();
  const link = dlg.locator('li a[data-att]', { hasText: 'Bild.png' });
  t('… gesendet, im Kommentar als Link', await until(async () => (await link.count()) === 1));
  await link.click(); await quiet(p);
  const big = p.locator('img[alt="Bild.png"][src$="/preview"]');
  t('Klick auf den Verweis auf ein Bild: Großansicht', await until(async () => (await big.count()) === 1));
  await p.keyboard.press('Escape'); await quiet(p);
  t('… Esc schließt nur die Großansicht', (await big.count()) === 0 && (await dlg.count()) === 1);
}

{ // fehlender Anhang: Toast statt Seitenwechsel
  await bo.post(`/api/cards/${cid}/comments`, { data: { body: 'Alt: [Weg.pdf](att:0b1c2d3e-4f50-4617-8899-aabbccddeeff)' } });
  const link = dlg.locator('li a[data-att]', { hasText: 'Weg.pdf' });
  await until(async () => (await link.count()) === 1);
  await link.click();
  t('Verweis auf einen fehlenden Anhang: Toast „Anhang gibt es nicht mehr“', await until(async () => (await p.getByRole('status').filter({ hasText: 'Anhang gibt es nicht mehr' }).count()) > 0) && p.url().includes(`/b/${bid}`));
}

{ // Kopieren: Beschreibung verweist auf Anhänge → „Anhänge“ angehakt und gesperrt, ohne Beschreibung frei
  await dlg.getByRole('button', { name: 'Kopieren …' }).click(); await quiet(p);
  const cp = p.getByRole('dialog', { name: 'Karte kopieren' });
  const files = cp.getByRole('checkbox', { name: /Anhänge/ }), desc = cp.getByRole('checkbox', { name: 'Beschreibung', exact: true });
  t('Kopieren: „Anhänge“ angehakt, gesperrt, mit Hinweis', await files.isChecked() && (await files.getAttribute('aria-disabled')) === 'true'
    && (await cp.getByText('Die Beschreibung verweist auf Anhänge.', { exact: false }).count()) === 1);
  await files.click({ force: true }); t('… Klick ändert nichts', await files.isChecked());
  const v = await axe(p); t(`axe Kopieren mit Sperre: 0 Verstöße ${v}`, !v);
  await desc.click();
  t('… ohne Beschreibung frei (nicht angehakt, kein Hinweis)', !(await files.isChecked()) && (await files.getAttribute('aria-disabled')) === null && (await cp.getByText('Die Beschreibung verweist auf Anhänge.', { exact: false }).count()) === 0);
  await desc.click(); await cp.getByRole('button', { name: 'Karte kopieren' }).click();
  const copy = p.getByRole('dialog', { name: 'Verweise' });
  t('… Kopie mit Anhängen, Verweis zeigt auf den kopierten Anhang', await until(async () => {
    const cards = (await a.get(`/api/boards/${bid}`).then(j)).cards.filter(c => c.title === 'Verweise' && c.id !== cid); if (cards.length !== 1) return false;
    const k = await a.get(`/api/cards/${cards[0].id}`).then(j), plan = k.attachments.find(x => x.name === 'Plan.txt');
    return k.attachments.length === 2 && plan && k.card.description.includes(`att:${plan.id}`) && !k.card.description.includes(`att:${txt}`);
  }) && (await copy.count()) === 1);
}

await ctx.close(); await b.close();
await a.delete(`/api/boards/${bid}`);
console.log(fails ? `\n${fails} Fehler` : '\nalles ok'); process.exit(fails ? 1 : 0);
