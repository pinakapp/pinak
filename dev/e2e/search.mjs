// Suche über alle Boards: Taste S, Hauptmenü, Startseite, Link im Filter; Treffer aus allen Projekten mit „Projekt › Board · Liste“, Ausschnitt mit Markierung,
// „im Kommentar“, archivierte am Ende, Tastatur (↑ ↓ Enter), Karte in anderem Board öffnen, „Nur dieses Board“, Board-Filter findet über Kommentare (Server), offline nur Gerätespeicher, keine Treffer zu einer früheren Eingabe, Handy als Vollbild, axe hell und dunkel
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, quiet, track, until, layerGone } from './lib.mjs';
const a = await api('alice.json');
const j = async r => { if (!r.ok()) throw new Error(`${r.status()} ${await r.text()}`); return r.status() === 204 ? null : r.json(); };
const home = (await j(await a.get('/api/boards'))).find(b => b.name === 'Produkt-Launch Q4').id;
// zweites Projekt mit Board: Karte mit dem Wort tief in der Beschreibung, Karte mit dem Wort nur im Kommentar, archivierte Karte
const pr = await j(await a.post('/api/projects', { data: { name: 'Suchprojekt' } }));
const bd = await j(await a.post('/api/boards', { data: { name: 'Suchboard', projectId: pr.id } }));
const list = (await j(await a.get(`/api/boards/${bd.id}`))).lists[0] ?? await j(await a.post(`/api/boards/${bd.id}/lists`, { data: { name: 'Offen' } }));
const card = async (title, description) => { const c = await j(await a.post(`/api/lists/${list.id}/cards`, { data: { title } })); if (description) await j(await a.patch(`/api/cards/${c.id}`, { data: { description } })); return c; };
const deep = await card('Gehege planen', `<p>${'Vorbereitung '.repeat(60)}dann kommt das Quokka in das neue Gehege ${'Nachsatz '.repeat(40)}</p>`);
const talk = await card('Futterplan');
await j(await a.post(`/api/cards/${talk.id}/comments`, { data: { body: 'Der **Wombat** frisst nur Gras' } }));
const old = await card('Altes Quokka-Gehege');
await j(await a.post(`/api/cards/${old.id}/archive`));

const b = await launch({ de: true }); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).include('[role=dialog][aria-label="Suchen"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}`).join(', ')); };
const base = { storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce' };
const dlg = p => p.getByRole('dialog', { name: 'Suchen' }), box = p => dlg(p).getByRole('combobox', { name: 'Suchbegriff' }), opts = p => dlg(p).getByRole('option');
const go = async (p, path = `/b/${home}`) => { track(p); await p.goto(BASE + path); await p.waitForSelector(path === '/' ? 'h1' : '[role=group]'); await quiet(p); };
// Esc schließt den Dialog; seine Ebene für die Zurück-Taste geht danach verzögert per history.go(-1) weg (layers.ts) – erst dann weiter navigieren, sonst bricht goto ab
const closeDlg = async p => { await p.keyboard.press('Escape'); await until(async () => !(await dlg(p).count()) && !(await p.evaluate(() => history.state?.layer))); };
const search = async (p, q, n) => { await box(p).fill(q); return until(async () => (await opts(p).count()) === n && (await dlg(p).getByRole('status').innerText()).length > 0); };

try {
  { // Desktop
    const ctx = await b.newContext({ ...base, viewport: { width: 1280, height: 900 } }), p = await ctx.newPage(); await go(p);
    await p.keyboard.press('s');
    t('Taste S öffnet die Suche, Fokus im Feld', await until(() => dlg(p).isVisible()) && await box(p).evaluate(e => e === document.activeElement));
    t('… Hinweis bei weniger als 2 Zeichen', (await dlg(p).getByRole('status').innerText()) === 'Mindestens 2 Zeichen eingeben.');
    await p.keyboard.type('s');
    t('… S im Suchfeld wird getippt, öffnet nichts weiter', (await box(p).inputValue()) === 's' && (await p.getByRole('dialog').count()) === 1);
    t('„quokka“: zwei Treffer', await search(p, 'quokka', 2));
    const texts = await opts(p).allInnerTexts();
    t('… archivierte Karte am Ende mit Kennzeichen', texts[0].startsWith('Gehege planen') && texts[1].startsWith('Altes Quokka-Gehege') && /archiviert/.test(texts[1]), texts.join(' / '));
    t('… zwei Projekte: „Suchprojekt › Suchboard · Offen“', texts[0].includes('Suchprojekt › Suchboard · ' + list.name), texts[0]);
    t('… Ausschnitt mitten aus der Beschreibung, Wort markiert', /… .*Quokka in das neue Gehege.* …/.test(texts[0]) && (await opts(p).first().locator('mark', { hasText: /^Quokka$/ }).count()) >= 1, texts[0]);
    t('… Zahl „2 Karten gefunden“', (await dlg(p).getByRole('status').innerText()) === '2 Karten gefunden');
    t('… erster Treffer ausgewählt (aria-activedescendant)', (await box(p).getAttribute('aria-activedescendant')) === await opts(p).first().getAttribute('id') && (await opts(p).first().getAttribute('aria-selected')) === 'true');
    await p.keyboard.press('ArrowDown');
    t('↓ wählt den nächsten', (await opts(p).nth(1).getAttribute('aria-selected')) === 'true');
    await p.keyboard.press('ArrowUp');
    t('↑ zurück', (await opts(p).first().getAttribute('aria-selected')) === 'true');
    await axe(p, 'Desktop hell');
    await p.keyboard.press('Enter');
    t('Enter öffnet die Karte im anderen Board', await until(async () => new URL(p.url()).pathname === `/b/${bd.id}` && await p.getByRole('dialog', { name: 'Gehege planen' }).isVisible()) && (await dlg(p).count()) === 0);
    await p.keyboard.press('Escape'); await until(async () => !(await p.getByRole('dialog', { name: 'Gehege planen' }).count())); await quiet(p);

    await p.getByRole('button', { name: /Hauptmenü/ }).click();
    const entry = p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Suchen' });
    t('Hauptmenü: „Suchen“ mit aria-keyshortcuts', (await entry.getAttribute('aria-keyshortcuts')) === 's');
    await entry.click();
    t('… öffnet die Suche, Menü zu', await until(() => dlg(p).isVisible()) && (await p.getByRole('dialog', { name: 'Hauptmenü' }).count()) === 0);
    t('„wombat“: Treffer nur im Kommentar', await search(p, 'wombat', 1));
    const w = await opts(p).first().innerText();
    t('… Kennzeichen „im Kommentar“ und Ausschnitt mit Verfasser, ohne Markdown', /im Kommentar/.test(w) && w.includes('Alice: Der Wombat frisst nur Gras'), w);
    await dlg(p).getByRole('button', { name: 'Nur dieses Board' }).click();
    t('Umfang „Nur dieses Board“ (aria-pressed), im Suchboard weiter gefunden', (await dlg(p).getByRole('button', { name: 'Nur dieses Board' }).getAttribute('aria-pressed')) === 'true' && await until(async () => (await opts(p).count()) === 1));
    await closeDlg(p);
    await go(p);
    await p.keyboard.press('s'); await until(() => dlg(p).isVisible());
    await dlg(p).getByRole('button', { name: 'Nur dieses Board' }).click();
    await box(p).fill('wombat');
    t('… im anderen Board: „Keine Karte gefunden“', await until(async () => (await dlg(p).getByRole('status').innerText()).startsWith('Keine Karte gefunden')) && (await opts(p).count()) === 0);
    await dlg(p).getByRole('button', { name: 'Alle Boards' }).click();
    t('… „Alle Boards“ findet wieder', await until(async () => (await opts(p).count()) === 1));
    await closeDlg(p);

    await go(p, `/b/${bd.id}`);
    await p.keyboard.press('/'); await p.keyboard.type('wombat');
    t('Board-Filter: findet die Karte über den Kommentar (Server)', await until(async () => (await p.locator('[role=group]', { hasText: 'Futterplan' }).count()) === 1 && (await p.locator('[role=group]', { hasText: 'Gehege planen' }).count()) === 0));
    const link = p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: /In allen Boards nach „wombat“ suchen/ });
    t('Filter: Link „In allen Boards nach „wombat“ suchen“', (await link.count()) === 1);
    await link.click();
    t('… öffnet die Suche mit dem Text', await until(() => dlg(p).isVisible()) && (await box(p).inputValue()) === 'wombat' && await until(async () => (await opts(p).count()) === 1));
    await closeDlg(p);
    await p.getByRole('button', { name: /^Filter/ }).click(); await p.getByRole('button', { name: 'Zurücksetzen' }).click(); await p.keyboard.press('Escape');
    await layerGone(p); // Filter hat eine Zurück-Ebene

    await go(p, '/');
    await p.getByRole('button', { name: 'Karten in allen Boards suchen …' }).click();
    t('Startseite: Feld öffnet die Suche', await until(() => dlg(p).isVisible()));
    await closeDlg(p);

    await go(p, `/b/${home}`);
    await ctx.setOffline(true);
    await p.keyboard.press('s'); await until(() => dlg(p).isVisible());
    t('Offline: Hinweis und Treffer aus dem Gerätespeicher (Beschreibung)', await search(p, 'quokka', 1) && await dlg(p).getByText('Offline: Gesucht wird nur in den Boards auf diesem Gerät').isVisible() && (await opts(p).first().innerText()).startsWith('Gehege planen'));
    t('… ohne Kommentare', await search(p, 'wombat', 0));
    await ctx.setOffline(false);
    await ctx.close();
  }
  { // Treffer zu einer früheren Eingabe lassen sich nicht öffnen (neue Eingabe mit ausstehender Antwort, leeres Feld, anderer Umfang)
    const ctx = await b.newContext({ ...base, viewport: { width: 1280, height: 900 } }), p = await ctx.newPage(); await go(p, `/b/${bd.id}`);
    let release; const held = new Promise(r => { release = r; });
    await ctx.route('**/api/search?*', async r => { if (new URL(r.request().url()).searchParams.get('q') === 'wombat') await held; await r.continue(); });
    const noCard = async () => (await dlg(p).isVisible()) && (await p.getByRole('dialog').count()) === 1;
    await p.keyboard.press('s'); await until(() => dlg(p).isVisible());
    await search(p, 'quokka', 2);
    await box(p).fill('wombat');
    t('Neue Eingabe: alte Treffer sofort weg', (await opts(p).count()) === 0);
    await p.keyboard.press('Enter');
    t('… Enter bei ausstehender Antwort öffnet keine Karte', await noCard());
    release();
    t('… neue Treffer kommen', await until(async () => (await opts(p).count()) === 1 && (await opts(p).first().innerText()).startsWith('Futterplan')));
    await p.keyboard.press('Enter');
    t('… dann öffnet Enter den neuen Treffer', await until(() => p.getByRole('dialog', { name: 'Futterplan' }).isVisible()) && (await dlg(p).count()) === 0);
    await p.keyboard.press('Escape'); await until(async () => !(await p.getByRole('dialog', { name: 'Futterplan' }).count()));
    await p.keyboard.press('s'); await until(() => dlg(p).isVisible());
    await search(p, 'quokka', 2);
    await box(p).press('ControlOrMeta+a'); await box(p).press('Backspace'); await p.keyboard.press('Enter');
    t('Feld geleert + sofort Enter: keine Karte, keine Treffer', await noCard() && (await opts(p).count()) === 0);
    await search(p, 'wombat', 1);
    await dlg(p).getByRole('button', { name: 'Nur dieses Board' }).click();
    t('Anderer Umfang: alte Treffer sofort weg, danach neu geladen', (await opts(p).count()) === 0 && await until(async () => (await opts(p).count()) === 1));
    await ctx.close();
  }
  { // dunkel: axe
    const ctx = await b.newContext({ ...base, viewport: { width: 1280, height: 900 }, colorScheme: 'dark' }), p = await ctx.newPage(); await go(p);
    await p.keyboard.press('s'); await until(() => dlg(p).isVisible()); await search(p, 'quokka', 2);
    await axe(p, 'Desktop dunkel');
    await ctx.close();
  }
  { // Handy: Vollbild, Eintrag im Hauptmenü, ohne Tastenhinweis
    const ctx = await b.newContext({ ...base, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), p = await ctx.newPage(); await go(p);
    await p.getByRole('button', { name: /Hauptmenü/ }).click();
    const entry = p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Suchen' });
    t('Handy: „Suchen“ ohne Tastenhinweis', (await entry.count()) === 1 && !(await entry.getAttribute('aria-keyshortcuts')) && (await entry.locator('kbd').count()) === 0);
    await entry.click(); await until(() => dlg(p).isVisible());
    const r = await dlg(p).boundingBox();
    t(`… Vollbild (${Math.round(r.width)}×${Math.round(r.height)})`, r.width >= 389 && r.height >= 840);
    t('… Feld mit 16 px (kein Zoom unter iOS)', (await box(p).evaluate(e => getComputedStyle(e).fontSize)) === '16px');
    await search(p, 'quokka', 2);
    t('… ohne Hinweis zu den Tasten', (await dlg(p).getByText('↑ ↓ auswählen').count()) === 0);
    await axe(p, 'Handy');
    await opts(p).nth(1).click();
    t('… Tippen öffnet die archivierte Karte (nur lesbar)', await until(() => p.getByRole('dialog', { name: 'Altes Quokka-Gehege' }).isVisible()));
    await ctx.close();
  }
} finally {
  await b.close();
  await a.delete(`/api/boards/${bd.id}`); await a.delete(`/api/projects/${pr.id}`);
}
console.log(fails ? `${fails} Fehler` : 'alle ok'); process.exit(fails ? 1 : 0);
