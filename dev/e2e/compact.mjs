// Kompaktansicht: Standard Normal, Taste K (nicht in Feldern), Speichern je Board auf dem Gerät, kompakte Karte (2 Zeilen Titel, Labels als Streifen),
// Beschreibungs- und Checklisten-Vorschau (verzögert, betretbar, abhaken, Esc, Tastatur, Klick), Hinweis zu „Auf der Karte“ im Kartendialog,
// Abschnitt „Karten“ in der Darstellung, Handy, axe
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf, until } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const bd = await (await a.get(`/api/boards/${id}`)).json(), pic = bd.cards.find(x => x.title === 'Anhänge mit Vorschau'), me = await (await a.get('/api/me')).json();
const LONG = 'Kompakt: ein sehr langer Kartentitel, der in der kompakten Ansicht sicher über mehr als zwei Zeilen laufen würde und deshalb abgeschnitten wird';
const c = await (await a.post(`/api/lists/${bd.lists[0].id}/cards`, { data: { title: LONG, top: true } })).json();
await a.patch(`/api/cards/${c.id}`, { data: { description: '<p>Kompakt-Beschreibung mit Text.</p>' } });
if (bd.labels[0]) await a.put(`/api/cards/${c.id}/labels/${bd.labels[0].id}`);
await a.put(`/api/cards/${c.id}/members/${me.id}`);
await a.post(`/api/cards/${c.id}/checklists`, { data: { title: 'Aufgaben' } });
const k = (await (await a.get(`/api/cards/${c.id}`)).json()).checklists[0];
for (const x of ['Eins', 'Zwei', 'Drei']) await a.post(`/api/checklists/${k.id}/items`, { data: { text: x } });
const items = (await (await a.get(`/api/cards/${c.id}`)).json()).checklists[0].items;
await a.patch(`/api/items/${items[0].id}`, { data: { done: true } });
const other = await (await a.post('/api/boards', { data: { name: 'Kompakt-Test anderes Board', projectId: await projectOf(a) } })).json();
const ol = (await (await a.get(`/api/boards/${other.id}`)).json()).lists[0] ?? await (await a.post(`/api/boards/${other.id}/lists`, { data: { name: 'Liste' } })).json();
await a.post(`/api/lists/${ol.id}/cards`, { data: { title: 'Karte im anderen Board' } });

const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}`).join(', ')); };
const KEY = `pinak:density:${id}`, PREV = '[aria-label="Vorschau der Beschreibung"]';
const dialogs = p => p.locator('[role=dialog][aria-modal=true]').count();
const card = p => p.locator(`[role=group][aria-label="${LONG}"]`);
const peek = p => p.getByRole('region', { name: 'Checkliste', exact: true });
const go = async (p, board = id) => { await p.goto(`${BASE}/b/${board}`); await p.waitForSelector('[role=group]'); await p.waitForTimeout(1000); };
const store = (p, key = KEY) => p.evaluate(k => localStorage.getItem(k), key);
const titleSize = p => card(p).locator('p').first().evaluate(e => getComputedStyle(e).fontSize);
const HINT = 'In der Kompaktansicht zeigt die Karte nur das Bild-Symbol.';
// Kartendialog der geseedeten Karte mit angehaktem Bild öffnen, Hinweis und Kästchen „Auf der Karte“
const openPic = async p => { await p.goto(`${BASE}/b/${id}?karte=${pic.id}`); await p.getByRole('checkbox', { name: /^Auf der Karte: / }).first().waitFor(); };
const hint = p => p.getByRole('dialog').getByText(HINT, { exact: true }).count();
const pinned = async () => (await (await a.get(`/api/cards/${pic.id}`)).json()).attachments.some(x => x.onCard);
const away = async p => { await p.mouse.move(5, 890); await p.waitForTimeout(300); };

{ // Desktop
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); await go(p);
  t('Standard ist Normal (kein Eintrag, Titel 14 px)', (await store(p)) === null && (await titleSize(p)) === '14px');
  const hNormal = (await card(p).boundingBox()).height;
  await p.keyboard.press('/'); await p.keyboard.press('k');
  t('Taste K im Suchfeld schaltet nicht um', (await store(p)) === null && (await p.evaluate(() => document.activeElement?.value)) === 'k');
  await p.keyboard.press('Backspace'); await p.keyboard.press('Escape'); await p.evaluate(() => document.activeElement?.blur()); await p.waitForTimeout(300);
  await p.keyboard.press('k'); await p.waitForTimeout(300);
  t('Taste K schaltet um und meldet „Kompakte Karten“', (await store(p)) === 'compact' && (await p.getByText('Kompakte Karten').count()) === 1 && (await titleSize(p)) === '13px');
  const hCompact = (await card(p).boundingBox()).height;
  t(`Kompakte Karte deutlich niedriger (${Math.round(hNormal)} → ${Math.round(hCompact)} px)`, hCompact < hNormal * 0.7);
  const ttl = card(p).locator('p[title]');
  t('Langer Titel auf 2 Zeilen gekürzt, voller Titel im title und im aria-label', await ttl.evaluate(e => e.scrollHeight > e.clientHeight + 2 && e.clientHeight < parseFloat(getComputedStyle(e).lineHeight) * 2.2) && (await ttl.getAttribute('title')) === LONG && (await card(p).getAttribute('aria-label')) === LONG);
  if (bd.labels[0]) t('Labels als Streifen mit sr-only-Text', (await card(p).locator('.sr-only', { hasText: 'Labels:' }).count()) === 1 && (await card(p).locator('span.h-1\\.5.w-8').count()) === 1);
  t('Avatar bleibt (18 px)', await card(p).evaluate(e => [...e.querySelectorAll('*')].some(x => x.getBoundingClientRect().width === 18 && x.getBoundingClientRect().height === 18)));
  await p.keyboard.press('k'); await p.waitForTimeout(300);
  t('Taste K schaltet zurück („Normale Karten“, Eintrag entfernt)', (await store(p)) === null && (await p.getByText('Normale Karten').count()) === 1);
  await p.keyboard.press('k'); await p.waitForTimeout(300);
  await go(p, other.id); t('Anderes Board bleibt Normal', (await store(p, `pinak:density:${other.id}`)) === null && (await p.locator('[role=group] p').first().evaluate(e => getComputedStyle(e).fontSize)) === '14px');
  await go(p); t('Nach dem Neuladen weiter kompakt', (await store(p)) === 'compact' && (await titleSize(p)) === '13px');

  // Beschreibungsvorschau
  const line = card(p).locator('div.truncate').first(), lb = await line.boundingBox();
  await p.mouse.move(lb.x + 20, lb.y + lb.height / 2); await p.waitForTimeout(650);
  t('Beschreibungsvorschau erscheint auch kompakt', (await p.locator(PREV).count()) === 1);
  await p.keyboard.press('Escape'); await away(p);

  // Checklisten-Vorschau
  const chip = card(p).getByRole('button', { name: '1/3 Checkliste: 1 von 3 erledigt' });
  t('Chip „1/3“ mit aria-label und aria-expanded=false', (await chip.count()) === 1 && (await chip.getAttribute('aria-expanded')) === 'false');
  const cb = await chip.boundingBox(); await p.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
  await p.waitForTimeout(150); t('Hover: nach 150 ms noch keine Checkliste', (await peek(p).count()) === 0);
  await p.waitForTimeout(500); t('Hover: nach 650 ms ist sie da (aria-expanded, aria-controls)', (await peek(p).count()) === 1 && (await chip.getAttribute('aria-expanded')) === 'true' && (await chip.getAttribute('aria-controls')) === (await peek(p).getAttribute('id')));
  const pb = await peek(p).boundingBox(); await p.mouse.move(pb.x + 40, pb.y + 20, { steps: 3 }); await p.waitForTimeout(500);
  t('Bleibt offen, wenn die Maus hineinfährt', (await peek(p).count()) === 1);
  await axe(p, 'Kompakt mit offener Checkliste');
  await peek(p).getByRole('checkbox', { name: 'Zwei' }).click(); await p.waitForTimeout(900);
  const saved = (await (await a.get(`/api/cards/${c.id}`)).json()).checklists[0].items.find(i => i.text === 'Zwei').done;
  t('Abhaken in der Vorschau speichert, Karte bleibt zu, Chip zählt mit', saved === true && (await dialogs(p)) === 0 && (await card(p).getByRole('button', { name: '2/3 Checkliste: 2 von 3 erledigt' }).count()) === 1 && (await peek(p).count()) === 1);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200); t('Esc schließt', (await peek(p).count()) === 0 && (await dialogs(p)) === 0);
  await away(p);
  const chip2 = card(p).getByRole('button', { name: /^\d+\/\d+ Checkliste: / });
  await chip2.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  t('Tastatur: Enter öffnet, Fokus auf dem ersten Kästchen', (await peek(p).count()) === 1 && (await p.evaluate(() => document.activeElement?.type === 'checkbox' && !!document.activeElement.closest('[role=region]'))) && (await dialogs(p)) === 0);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  t('Tastatur: Esc schließt und gibt den Fokus an den Chip zurück', (await peek(p).count()) === 0 && (await p.evaluate(() => document.activeElement?.textContent ?? '')).includes(' Checkliste: '));
  await chip2.click(); await p.waitForTimeout(250); const o1 = await peek(p).count();
  await chip2.click(); await p.waitForTimeout(250); const o2 = await peek(p).count();
  t('Klick öffnet, zweiter Klick schließt (Karte bleibt zu)', o1 === 1 && o2 === 0 && (await dialogs(p)) === 0);
  await chip2.click(); await p.waitForTimeout(250); await p.mouse.click(5, 890); await p.waitForTimeout(250);
  t('Klick daneben schließt', (await peek(p).count()) === 0);
  await axe(p, 'Kompakte Ansicht');
  await ttl.click(); await p.waitForTimeout(700); t('Klick auf den Titel öffnet die Karte', (await dialogs(p)) === 1);
  await p.keyboard.press('Escape'); await p.waitForTimeout(500);

  // Hinweis im Kartendialog: kompakt und ein Bild angehakt
  await openPic(p); const pin = p.getByRole('checkbox', { name: /^Auf der Karte: / }).first();
  t('Kompakt mit angehaktem Bild: Hinweis unter den Bildern', (await pin.isChecked()) && (await hint(p)) === 1);
  await axe(p, 'Kartendialog mit Hinweis zur Kompaktansicht');
  await pin.uncheck();
  t('Ohne angehaktes Bild verschwindet der Hinweis', (await until(async () => (await hint(p)) === 0 && !(await pinned()))));
  await pin.check();
  t('Wieder angehakt: Hinweis erscheint sofort', (await until(async () => (await hint(p)) === 1 && (await pinned()))));
  await p.keyboard.press('Escape'); await p.waitForTimeout(500);

  // Darstellung
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await p.waitForTimeout(300);
  const sec = p.locator('section', { has: p.getByRole('heading', { name: /^Karten/ }) });
  t('Abschnitt „Karten“ mit „auf diesem Gerät“, Kompakt gewählt, unter „Scrollen“', (await sec.getByText('auf diesem Gerät').count()) === 1 && (await sec.getByRole('radio', { name: 'Kompakt' }).getAttribute('aria-checked')) === 'true'
    && await p.evaluate(() => { const h = [...document.querySelectorAll('[role=dialog] h3')].map(x => x.textContent); const i = h.findIndex(x => x.startsWith('Scrollen')); return i >= 0 && h[i + 1].startsWith('Karten') && h[i + 2].startsWith('Listenbreite'); }));
  await axe(p, 'Dialog Darstellung');
  await sec.getByRole('radio', { name: 'Normal' }).click(); await p.waitForTimeout(200);
  t('„Normal“ entfernt den Eintrag, Hinweis passt', (await store(p)) === null && (await sec.getByRole('radio', { name: 'Normal' }).getAttribute('aria-checked')) === 'true' && (await sec.getByText('Karten mit Labels, Beschreibung und Bildern.').count()) === 1);
  await p.keyboard.press('k'); await p.waitForTimeout(200); t('Taste K wirkt nicht über einem Dialog', (await store(p)) === null);
  await openPic(p); t('Normal: kein Hinweis im Kartendialog, obwohl ein Bild angehakt ist', (await pinned()) && (await hint(p)) === 0);
  await ctx.close();
}
{ // Handy
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(k => localStorage.setItem(k, 'compact'), KEY); const p = await ctx.newPage(); await go(p);
  const chip = card(p).getByRole('button', { name: /^\d+\/\d+ Checkliste: / }); await chip.scrollIntoViewIfNeeded(); await chip.tap(); await p.waitForTimeout(400);
  t('Handy: Tippen auf den Chip öffnet die Checkliste, nicht die Karte', (await peek(p).count()) === 1 && (await dialogs(p)) === 0);
  await axe(p, 'Handy kompakt mit offener Checkliste');
  await p.touchscreen.tap(4, 600); await p.waitForTimeout(400);
  t('Handy: Tippen daneben schließt sie', (await peek(p).count()) === 0 && (await dialogs(p)) === 0);
  await p.screenshot({ path: 'shots/compact-Handy.png' }); await ctx.close();
}
await a.delete(`/api/cards/${c.id}`); await a.delete(`/api/boards/${other.id}`);
await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
