// Board-Ansicht: Desktop standardmäßig jede Liste mit eigener Scrollleiste, Umschalter „Scrollen“ in Meine Ansicht;
// mit „Ganzes Board“ ein Scrollbereich für alle Listen, Listenköpfe bleiben oben stehen (auch bei kurzen Listen), Schatten erst beim Scrollen,
// Fokus nicht unter dem Kopf, „+“ im Kopf legt Karten oben an; Filter hinter dem Filter-Symbol: „/“ öffnet mit Fokus in der Suche, Trefferzahl, Esc/Klick daneben;
// Handy: Listen scrollen einzeln, Kopfzeile bleibt stehen, keine Filterzeile, Filter-Symbol öffnet ein Sheet mit Suche und allen Filtern; axe hell/dunkel
import { launch, BASE, api, projectOf, until } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json');
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}: ${v.nodes.slice(0, 3).map(n => n.target).join(' ; ')}`).join(' | ')); };
const board = await a.post('/api/boards', { data: { name: 'Scroll-Test', projectId: await projectOf(a) } }).then(j), bid = board.id;
try {
  await a.patch(`/api/boards/${bid}`, { data: { bg: 'nebel' } }).then(j);
  const L1 = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
  const L2 = (await a.post(`/api/boards/${bid}/lists`, { data: { name: 'Kurz' } }).then(j)).id, L3 = (await a.post(`/api/boards/${bid}/lists`, { data: { name: 'Leer' } }).then(j)).id;
  for (let i = 1; i <= 24; i++) {
    const c = await a.post(`/api/lists/${L1}/cards`, { data: { title: `Karte ${i}` } }).then(j);
    if (i === 3) await a.patch(`/api/cards/${c.id}`, { data: { due: new Date(Date.now() - 864e5).toISOString() } }).then(j);
  }
  for (const title of ['Kurz A', 'Kurz B']) await a.post(`/api/lists/${L2}/cards`, { data: { title } }).then(j);
  const L1name = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].name;
  const order = async l => (await a.get(`/api/boards/${bid}`).then(j)).cards.filter(c => c.listId === l).sort((x, y) => x.pos - y.pos).map(c => c.title);

  {
    console.log('== Desktop Standard: jede Liste einzeln');
    const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 800 } }), p = await ctx.newPage();
    await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
    const lists = p.locator('section[data-list]'), first = p.locator('[data-cards]').first(), heads = p.locator('section[data-list] > div:first-child');
    t('kein gemeinsamer Bereich, Listen mit eigener Scrollleiste', await p.locator('[data-board-scroll]').count() === 0 && await first.evaluate(e => getComputedStyle(e).overflowY) === 'auto' && await first.evaluate(e => e.scrollHeight > e.clientHeight + 100));
    const hs = await lists.evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().height)));
    t('kurze Listen bleiben kurz', hs[1] < hs[0] - 200, String(hs));
    const box = await first.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + 200); await p.mouse.wheel(0, 700); await p.waitForTimeout(500);
    const y0 = await heads.evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().y)));
    t('Mausrad scrollt nur die Liste darunter', await first.evaluate(e => e.scrollTop) > 300 && new Set(y0).size === 1, String(y0));
    await p.getByRole('button', { name: `Karte oben in „${L1name}“ hinzufügen` }).click(); await p.waitForTimeout(400);
    t('„+“ scrollt die Liste nach oben', await first.evaluate(e => e.scrollTop) === 0);
    await p.keyboard.press('Escape');
    // Ziehen am Hintergrund (unter einer kurzen Liste) verschiebt das Board waagrecht
    const row = lists.first().locator('xpath=..'), sb = await lists.nth(1).boundingBox();
    t('Board ist breiter als das Fenster', await row.evaluate(e => e.scrollWidth > e.clientWidth));
    await p.mouse.move(sb.x + sb.width / 2, 700); await p.mouse.down(); await p.mouse.move(sb.x + sb.width / 2 - 250, 700, { steps: 8 });
    t('beim Ziehen Cursor „grabbing“', await row.evaluate(e => getComputedStyle(e).cursor) === 'grabbing');
    await p.mouse.up();
    const sl = await row.evaluate(e => e.scrollLeft);
    t('Ziehen am Hintergrund scrollt waagrecht', sl > 200 && sl < 300, String(sl));
    t('… ohne Text zu markieren', await p.evaluate(() => String(getSelection())) === '');
    await row.evaluate(e => { e.scrollLeft = 0; });
    // Klick auf den Hintergrund schließt ein offenes „Karte hinzufügen“ (das preventDefault fürs Verschieben verhinderte den Fokuswechsel, Feld blieb offen)
    await lists.nth(1).getByRole('button', { name: 'Karte hinzufügen', exact: true }).click();
    const addInp = p.getByPlaceholder('Titel der Karte');
    t('„Karte hinzufügen“ offen', await addInp.count() === 1 && await addInp.evaluate(e => e === document.activeElement));
    await p.mouse.click(sb.x + sb.width / 2, 760); await p.waitForTimeout(200);
    t('Klick auf den Hintergrund schließt „Karte hinzufügen“ (breites Board)', await addInp.count() === 0);
    const cb = await lists.first().getByText('Karte 2', { exact: true }).boundingBox();
    await p.mouse.move(cb.x + 5, cb.y + 5); await p.mouse.down(); await p.mouse.move(cb.x - 200, cb.y + 5, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(800);
    t('Ziehen auf einer Karte verschiebt das Board nicht', await row.evaluate(e => e.scrollLeft) === 0);
    // auch auf der Liste selbst (Rand neben den Karten und Listenkopf), ohne dass danach etwas geöffnet wird
    const lb = await lists.first().boundingBox();
    await p.mouse.move(lb.x + 5, lb.y + 300); await p.mouse.down(); await p.mouse.move(lb.x - 195, lb.y + 300, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(300);
    const sl2 = await row.evaluate(e => e.scrollLeft);
    t('Ziehen auf der Liste (nicht auf einer Karte) scrollt waagrecht', sl2 > 150, String(sl2));
    await row.evaluate(e => { e.scrollLeft = 0; });
    const nb = await lists.first().locator('h2').boundingBox();
    await p.mouse.move(nb.x + 10, nb.y + nb.height / 2); await p.mouse.down(); await p.mouse.move(nb.x - 190, nb.y + nb.height / 2, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(300);
    t('Ziehen am Listennamen scrollt, ohne den Namen zu bearbeiten', await row.evaluate(e => e.scrollLeft) > 150 && await lists.first().locator('h2 input').count() === 0 && await p.getByRole('dialog').count() === 0);
    await row.evaluate(e => { e.scrollLeft = 0; });
    await p.mouse.move(640, 790);
    t('Menü „…“ ist ohne Mauszeiger sichtbar', (await p.getByRole('button', { name: /^Aktionen für Liste/ }).evaluateAll(es => es.map(e => getComputedStyle(e).opacity))).every(o => o === '1'));
    await p.screenshot({ path: 'shots/scroll-einzeln.png' });
    // Umschalter in Meine Ansicht (Alice leitet: Reiter Darstellung)
    await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click();
    const sw = p.getByRole('radiogroup', { name: /Scrollen/ });
    t('Umschalter „Scrollen“: Standard „Jede Liste einzeln“', await sw.getByRole('radio', { name: 'Jede Liste einzeln' }).getAttribute('aria-checked') === 'true');
    await sw.getByRole('radio', { name: 'Ganzes Board' }).click(); await p.waitForTimeout(800);
    await axe(p, 'Meine Ansicht mit Umschalter');
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    t('„Ganzes Board“ wirkt sofort', await p.locator('[data-board-scroll]').count() === 1 && await first.evaluate(e => getComputedStyle(e).overflowY) === 'visible');
    t('… und ist gespeichert', (await a.get(`/api/boards/${bid}`).then(j)).prefs.scroll === 'board');
    await ctx.close();
  }
  t('ungültiger Wert abgelehnt', (await a.put(`/api/boards/${bid}/prefs`, { data: { scroll: 'quer' } })).status() === 400);

  for (const scheme of ['light', 'dark']) {
    console.log(`== Desktop (${scheme === 'light' ? 'hell' : 'dunkel'})`);
    const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 800 }, colorScheme: scheme }), p = await ctx.newPage();
    await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
    const sc = p.locator('[data-board-scroll]'), heads = p.locator('section[data-list] > div:first-child');
    const gap0 = Math.round((await heads.first().boundingBox()).y - await p.locator('header').first().evaluate(e => e.getBoundingClientRect().bottom));
    t('ein gemeinsamer Scrollbereich, Listen ohne eigene Scrollleiste', await sc.count() === 1 && (await p.locator('[data-cards]').evaluateAll(es => es.map(e => getComputedStyle(e).overflowY))).every(o => o === 'visible'));
    t('alle Spalten so hoch wie die längste', new Set((await p.locator('section[data-list]').evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().height))))).size === 1);
    t('ohne Scrollen kein Schatten unter den Köpfen', (await heads.first().evaluate(e => getComputedStyle(e).boxShadow)) === 'none');
    if (scheme === 'light') await p.screenshot({ path: 'shots/scroll-oben.png' });
    // Mausrad über der kurzen Liste scrollt das ganze Board
    const kurz = await p.locator('section[data-list]').nth(1).boundingBox();
    await p.mouse.move(kurz.x + kurz.width / 2, kurz.y + 200); await p.mouse.wheel(0, 700); await p.waitForTimeout(500);
    const top = await sc.evaluate(e => e.scrollTop), scY = (await sc.boundingBox()).y;
    t('Mausrad über der kurzen Liste scrollt das Board', top > 300, String(top));
    const ys = await heads.evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().y)));
    t('alle Listenköpfe stehen oben (auch „Kurz“ und „Leer“)', ys.every(y => Math.abs(y - scY) <= 1), `${ys} vs ${scY}`);
    t('Schatten unter den festen Köpfen', !/^none$/.test(await heads.first().evaluate(e => getComputedStyle(e).boxShadow)));
    const gap = async () => Math.round((await heads.first().boundingBox()).y - await p.locator('header').first().evaluate(e => e.getBoundingClientRect().bottom));
    t('Abstand Kopfzeile – Listenköpfe bleibt beim Scrollen gleich', await gap() === gap0, `${gap0} → ${await gap()}`);
    const covered = await heads.first().evaluate(h => { const r = h.getBoundingClientRect(), el = document.elementFromPoint(r.x + 30, r.bottom - 2); return h.contains(el); });
    t('der Kopf verdeckt die Karten darunter (deckend)', covered);
    if (scheme === 'light') await p.screenshot({ path: 'shots/scroll-gescrollt.png' });
    // Fokus per Tastatur bleibt unter dem Kopf sichtbar (scroll-margin)
    const hidden = await p.evaluate(() => { const h = document.querySelector('section[data-list] > div:first-child').getBoundingClientRect(), cs = [...document.querySelectorAll('section[data-list]')[0].querySelectorAll('[role=group][aria-label]')];
      const c = cs.find(x => x.getBoundingClientRect().top > h.bottom) ?? cs[0]; c.scrollIntoView({ block: 'start' }); return c.getBoundingClientRect().top - h.bottom; });
    t('eine nach oben gescrollte Karte liegt nicht unter dem Kopf', hidden >= 0, String(hidden));
    // „+“: Karte oben anlegen, auch aus der gescrollten Ansicht
    await p.getByRole('button', { name: `Karte oben in „${L1name}“ hinzufügen` }).click(); await p.waitForTimeout(400);
    const inp = p.getByPlaceholder('Titel der Karte');
    t('„+“ scrollt nach oben und öffnet das Feld unter dem Kopf', await sc.evaluate(e => e.scrollTop) === 0 && await inp.evaluate(e => e === document.activeElement));
    if (scheme === 'light') {
      await inp.fill('Oben eins'); await p.keyboard.press('Enter'); await p.waitForTimeout(300); await inp.fill('Oben zwei'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200);
      const o = await order(L1); t('Karten landen oben in der Liste (gespeichert)', o[0] === 'Oben zwei' && o[1] === 'Oben eins' && o.at(-1) === 'Karte 24', o.slice(0, 3).join(' | '));
      const shown = await p.locator('section[data-list]').first().locator('[role=group][aria-label]').evaluateAll(es => es.slice(0, 2).map(e => e.getAttribute('aria-label')));
      t('… und werden oben angezeigt', shown.join() === 'Oben zwei,Oben eins', shown.join());
    }
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    t('Esc schließt das Feld', await inp.count() === 0);
    if (scheme === 'light') {
      // Menü „…“ aus dem festen Kopf liegt über den Karten
      await sc.evaluate(e => { e.scrollTop = 400; }); await p.waitForTimeout(300);
      await p.getByRole('button', { name: `Aktionen für Liste „${L1name}“` }).click(); await p.waitForTimeout(300);
      const it = p.getByRole('menuitemradio').first(), ib = await it.boundingBox();
      t('Menü „…“ im festen Kopf liegt über den Karten', await it.evaluate((e, [x, y]) => e.contains(document.elementFromPoint(x, y)), [ib.x + 20, ib.y + ib.height / 2]));
      await p.keyboard.press('Escape'); await p.waitForTimeout(200);
      // Ziehen: am unteren Rand scrollt der gemeinsame Bereich mit, Ablegen in der kurzen Liste
      await sc.evaluate(e => { e.scrollTop = 0; }); await p.waitForTimeout(300);
      const card = await p.locator('section[data-list]').first().getByText('Karte 5', { exact: true }).boundingBox(), kz = await p.locator('section[data-list]').nth(1).boundingBox(); // Mitte: am rechten Rand scrollt das Board auch waagrecht
      await p.mouse.move(card.x + 20, card.y + 10); await p.mouse.down(); await p.mouse.move(card.x + 40, card.y + 30, { steps: 5 });
      await p.mouse.move(kz.x + kz.width / 2, 790, { steps: 10 }); await p.waitForTimeout(1200);
      const auto = await sc.evaluate(e => e.scrollTop);
      t('Ziehen an den unteren Rand scrollt das Board', auto > 50, String(auto));
      await p.mouse.move(kz.x + kz.width / 2, 300, { steps: 8 }); await p.waitForTimeout(400);
      const hb = await p.locator('section[data-list]').nth(1).locator('> div').first().evaluate(e => getComputedStyle(e).backgroundColor);
      t('Ablageziel: Kopf deckend getönt', !/\/|rgba|transparent/.test(hb), hb);
      await p.screenshot({ path: 'shots/scroll-ziehen.png' });
      await p.mouse.up(); await p.waitForTimeout(1200);
      const L0 = (await a.get(`/api/boards/${bid}`).then(j)).lists[1].id;
      t('Karte landet in der Liste darunter', (await order(L0)).includes('Karte 5'), (await order(L0)).join(' | '));
      await sc.evaluate(e => { e.scrollTop = 0; });
      // Ziehen in der Lücke zwischen zwei Listen verschiebt das Board waagrecht, nicht senkrecht
      const s1 = await p.locator('section[data-list]').first().boundingBox();
      await p.mouse.move(s1.x + s1.width + 8, 400); await p.mouse.down(); await p.mouse.move(s1.x + s1.width - 192, 300, { steps: 8 }); await p.mouse.up();
      const pos = await sc.evaluate(e => [e.scrollLeft, e.scrollTop]);
      t('Ziehen am Hintergrund scrollt das Board waagrecht', pos[0] > 150 && pos[1] === 0, String(pos));
      await sc.evaluate(e => { e.scrollLeft = 0; });
    }

    // Filter (auch am Desktop hinter dem Filter-Symbol)
    const total = (await a.get(`/api/boards/${bid}`).then(j)).cards.length;
    t('keine Filterzeile am Desktop', await p.getByRole('group', { name: 'Filter' }).count() === 0 && await p.getByRole('textbox', { name: 'Karten durchsuchen' }).count() === 0);
    await p.locator('body').click({ position: { x: 1200, y: 780 } }); await p.keyboard.press('/'); await p.waitForTimeout(300);
    const pop = p.getByRole('dialog', { name: 'Filter' }), fbtn = await p.getByRole('button', { name: 'Filter', exact: true }).boundingBox();
    t('„/“ öffnet die Filterliste mit Fokus im Suchfeld', await pop.isVisible() && await pop.getByRole('textbox', { name: 'Karten durchsuchen' }).evaluate(e => e === document.activeElement));
    const pb = await pop.boundingBox();
    t('Liste steht unter dem Filter-Symbol (nicht als Sheet)', pb.y > fbtn.y + fbtn.height && pb.width < 400 && Math.abs(pb.x + pb.width - (fbtn.x + fbtn.width)) < 2, JSON.stringify([pb, fbtn]));
    t('Trefferzahl ohne Filter', (await pop.innerText()).includes(`${total} Karten`), await pop.innerText());
    // alle Wörter wie die Suche im Server: „Karte 2“ trifft auch „Karte 12“; die Zahl kommt aus der Board-Suche (Titel, Beschreibung, Kommentare)
    const n2 = (await a.get(`/api/boards/${bid}/search?q=${encodeURIComponent('Karte 2')}`).then(j)).length;
    await p.keyboard.type('Karte 2');
    t(`Suche filtert nach allen Wörtern, Zahl „${n2} von …“`, n2 >= 6 && await until(async () => (await pop.innerText()).includes(`${n2} von ${total} Karten`)), await pop.innerText());
    await pop.getByRole('button', { name: 'Suche leeren' }).click();
    await pop.getByRole('checkbox', { name: 'Überfällig' }).click(); await p.waitForTimeout(300);
    t('Kästchen meldet den Zustand', await pop.getByRole('checkbox', { name: 'Überfällig' }).getAttribute('aria-checked') === 'true');
    t('nur die überfällige Karte sichtbar', await p.locator('section [role=group][aria-label]').count() === 1 && (await pop.innerText()).includes(`1 von ${total} Karten`));
    t('Mitglieder: ich stehe zuerst', /\(ich\)$/.test(await pop.getByRole('checkbox').first().innerText()));
    if (scheme === 'light') await p.screenshot({ path: 'shots/scroll-filter.png' });
    await axe(p, `Desktop ${scheme} Filterliste`);
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    t('Esc schließt, Fokus zurück auf das Symbol', !(await pop.isVisible().catch(() => false)) && await p.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Filter (1 aktiv)'));
    t('aktiver Filter: Symbol blau mit Zahl', /rgb\(37, 99, 235\)|oklch/.test(await p.getByRole('button', { name: 'Filter (1 aktiv)' }).evaluate(e => getComputedStyle(e).backgroundColor)));
    await p.getByRole('button', { name: 'Filter (1 aktiv)' }).click(); await p.waitForTimeout(300);
    await p.mouse.click(300, 780); await p.waitForTimeout(300);
    t('Klick daneben schließt die Liste', await pop.count() === 0);
    if (scheme === 'dark') await p.screenshot({ path: 'shots/scroll-dunkel.png' });
    await axe(p, `Desktop ${scheme}`);
    await p.getByRole('button', { name: 'Filter (1 aktiv)' }).click(); await p.waitForTimeout(300);
    await pop.getByRole('button', { name: 'Zurücksetzen' }).click(); await p.waitForTimeout(300);
    t('Zurücksetzen zeigt wieder alle Karten', (await pop.innerText()).includes(`${total} Karten`) && !(await pop.innerText()).includes(' von '));
    await pop.getByRole('button', { name: 'Fertig' }).click(); await p.waitForTimeout(200);
    await ctx.close();
  }

  console.log('== Handy');
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }), p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  const cards = p.locator('[data-cards]').first(), wrap = p.locator('header').locator('xpath=..');
  t('Listen scrollen einzeln (kein gemeinsamer Bereich)', await p.locator('[data-board-scroll]').count() === 0 && await cards.evaluate(e => getComputedStyle(e).overflowY) === 'auto');
  t('keine Filterzeile am Handy', await p.getByRole('textbox', { name: 'Karten durchsuchen' }).count() === 0);
  await p.screenshot({ path: 'shots/scroll-handy.png' });
  const head0 = await wrap.boundingBox();
  const step = async y => { await cards.evaluate((e, y) => { e.scrollTop = y; }, y); await p.waitForTimeout(120); };
  for (const y of [40, 80, 120, 160, 200]) await step(y);
  await p.waitForTimeout(400);
  const head1 = await wrap.boundingBox();
  t('Runterscrollen: Kopfzeile bleibt stehen', Math.abs(head1.height - head0.height) < 1 && Math.abs(head1.y - head0.y) < 1 && await wrap.getAttribute('inert') === null, JSON.stringify([head0, head1]));
  t('Reiter bleiben', await p.getByRole('tablist', { name: 'Listen' }).isVisible());
  const fb = p.getByRole('button', { name: 'Filter', exact: true }), fbox = await fb.boundingBox();
  t('Filter-Symbol in der Kopfzeile, mindestens 44 px', fbox.width >= 44 && fbox.height >= 44, JSON.stringify(fbox));
  await fb.tap(); await p.waitForTimeout(500);
  const sheet = p.getByRole('dialog', { name: 'Filter' }), sb = await sheet.boundingBox();
  t('Filter-Symbol öffnet ein Sheet von unten', sb && Math.abs(sb.y + sb.height - 844) < 2 && sb.width >= 388, JSON.stringify(sb));
  t('Sheet enthält Suche und alle Bereiche', await sheet.getByRole('textbox', { name: 'Karten durchsuchen' }).count() === 1 && (await sheet.locator('h3').allInnerTexts()).map(x => x.toLowerCase()).join() === 'mitglieder,fälligkeit,status', (await sheet.locator('h3').allInnerTexts()).join());
  const tiny = await sheet.getByRole('checkbox').evaluateAll(es => es.filter(e => e.getBoundingClientRect().height < 44).length);
  t('Kästchen im Sheet mindestens 44 px hoch', tiny === 0, String(tiny));
  await sheet.getByRole('checkbox', { name: 'Überfällig' }).tap(); await p.waitForTimeout(300);
  await p.screenshot({ path: 'shots/scroll-handy-sheet.png' });
  await axe(p, 'Handy Sheet');
  await sheet.getByRole('button', { name: 'Fertig' }).tap(); await p.waitForTimeout(300);
  t('„Fertig“ schließt das Sheet', await p.getByRole('dialog', { name: 'Filter' }).count() === 0);
  t('aktiver Filter: Symbol zeigt „1 aktiv“', await p.getByRole('button', { name: 'Filter (1 aktiv)' }).count() === 1);
  t('Reiter zeigen gefilterte Zahl', /\d\/\d/.test(await p.getByRole('tablist', { name: 'Listen' }).innerText()));
  await p.getByRole('button', { name: 'Filter (1 aktiv)' }).tap(); await p.waitForTimeout(400);
  await p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: 'Zurücksetzen' }).tap(); await p.waitForTimeout(300);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  t('Zurücksetzen und Esc: kein Filter, Sheet zu', await p.getByRole('button', { name: 'Filter', exact: true }).count() === 1 && await p.getByRole('dialog', { name: 'Filter' }).count() === 0);
  await axe(p, 'Handy');
  await ctx.close();
} finally {
  await a.delete(`/api/boards/${bid}`);
  await b.close();
}
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalles ok'); process.exit(fails ? 1 : 0);
