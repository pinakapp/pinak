// Kommentare: schreiben mit Strg+Enter, Sprechblase mit Zahl auf der Karte (normal und kompakt), Links klickbar, live beim zweiten Browser,
// eigenen bearbeiten (Esc bricht ab, ohne den Dialog zu schließen) und löschen mit „Rückgängig“, Projektleitung löscht fremde, Betrachter nur lesen,
// Markdown formatiert (mit Erwähnung, rohes HTML bleibt Text), Formatleiste und 10.000 Zeichen, Entwurf bleibt beim Schließen, „Alle … anzeigen“, offline schreiben, Handy (Bereich zuerst offen), axe hell/dunkel
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const bob = await bo.get('/api/me').then(j);
const bid = (await a.post('/api/boards', { data: { name: 'Kommentar-Test', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
const [todo] = (await a.get(`/api/boards/${bid}`).then(j)).lists.map(l => l.id);
const add = async t => (await a.post(`/api/lists/${todo}/cards`, { data: { title: t } }).then(j)).id;
const cid = await add('Angebot Druckerei'), lid = await add('Lange Geschichte'), mid = await add('Markdown-Notiz');
const server = async id => (await a.get(`/api/cards/${id}`).then(j)).comments;
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const open = async (p, title) => { await p.getByText(title, { exact: true }).first().click(); await p.waitForTimeout(800); return p.getByRole('dialog', { name: title }); };
const desk = { locale: 'de-AT', viewport: { width: 1440, height: 1000 } };

{ // Bearbeiter am Desktop, Projektleitung im zweiten Browser
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk }); const p = await ctx.newPage();
  const ctxA = await b.newContext({ storageState: 'alice.json', ...desk }); const pa = await ctxA.newPage();
  await p.goto(`${BASE}/b/${bid}`); await pa.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  t('ohne Kommentare: keine Sprechblase', (await p.locator('[role=group][aria-label="Angebot Druckerei"] [title$="Kommentar"], [role=group][aria-label="Angebot Druckerei"] [title$="Kommentare"]').count()) === 0);
  const dlgA = await open(pa, 'Angebot Druckerei');
  const dlg = await open(p, 'Angebot Druckerei');
  t('Reiter „Kommentare“ (gewählt) im Abschnitt am Ende, vor „Karte löschen“', (await dlg.getByRole('tab', { name: 'Kommentare' }).getAttribute('aria-selected')) === 'true' && await dlg.evaluate(d => { const s = d.querySelector('section[aria-label="Kommentare und Verlauf"]'), del = [...d.querySelectorAll('button')].find(x => x.textContent === 'Karte löschen'); return !!s && !!(s.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING); }));
  t('… leer: „Noch keine Kommentare.“', (await dlg.getByText('Noch keine Kommentare.').count()) === 1);
  const field = dlg.getByRole('textbox', { name: 'Kommentar schreiben' });
  const send = dlg.getByRole('button', { name: 'Kommentieren' });
  t('… Knopf ohne Text gesperrt', await send.isDisabled());
  await field.fill('Telefonat mit Frau Kiebitz:\nAngebot kommt bis Freitag, Infos unter https://example.org/angebot.'); await field.press('Control+Enter'); await p.waitForTimeout(1200);
  const first = dlg.locator('ol > li').first();
  t('Strg+Enter sendet: oben in der Zeitleiste, mit „(ich)“ und Uhrzeit', (await first.innerText()).includes('Bob (ich)') && /\d\d:\d\d/.test(await first.innerText()) && (await field.inputValue()) === '' && (await server(cid)).length === 1, await first.innerText());
  t('… Zeilenumbruch bleibt, Link klickbar (neues Fenster)', (await first.locator('a[href="https://example.org/angebot"][target=_blank]').count()) === 1 && (await first.innerText()).includes('Kiebitz:\nAngebot'));
  t('… Tagesüberschrift „Heute“, Ansage für Screenreader', (await dlg.getByRole('heading', { name: 'Heute', level: 4 }).count()) === 1 && (await dlg.locator('[aria-live=polite]').innerText()) === 'Kommentar gespeichert');
  t('… Fokus bleibt im Feld', await field.evaluate(e => e === document.activeElement));
  t('… Reiter zählt mit', (await dlg.getByRole('tab', { name: 'Kommentare (1)' }).count()) === 1);
  await pa.waitForTimeout(1500);
  t('zweiter Browser sieht den Kommentar live', (await dlgA.getByText('Angebot kommt bis Freitag', { exact: false }).count()) === 1);
  t('Projektleitung: fremden löschen ja, bearbeiten nein', (await dlgA.getByRole('button', { name: /^Kommentar von .* löschen$/ }).count()) === 1 && (await dlgA.getByRole('button', { name: /^Kommentar von .* bearbeiten$/ }).count()) === 0);
  await ctxA.close();
  const v = await axe(p); t(`axe Kartendialog mit Kommentar: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/kommentare-desktop.png' });

  // bearbeiten: Esc bricht ab (Dialog bleibt), Strg+Enter speichert
  await dlg.getByRole('button', { name: /^Kommentar von .* bearbeiten$/ }).click(); await p.waitForTimeout(200);
  const ed = dlg.getByRole('textbox', { name: /^Kommentar von .* bearbeiten$/ });
  t('Bearbeiten: Feld mit Text, fokussiert', (await ed.inputValue()).startsWith('Telefonat mit Frau Kiebitz') && await ed.evaluate(e => e === document.activeElement));
  await ed.press('Escape'); await p.waitForTimeout(300);
  t('… Esc bricht ab, Dialog bleibt offen', (await ed.count()) === 0 && (await dlg.count()) === 1);
  await dlg.getByRole('button', { name: /^Kommentar von .* bearbeiten$/ }).click(); await ed.fill('Telefonat mit Frau Kiebitz: Angebot ist da.'); await ed.press('Control+Enter'); await p.waitForTimeout(1000);
  t('… Strg+Enter speichert, Vermerk „bearbeitet“', (await first.innerText()).includes('Angebot ist da.') && (await first.innerText()).includes('bearbeitet') && (await server(cid))[0].body === 'Telefonat mit Frau Kiebitz: Angebot ist da.');

  // löschen mit Rückgängig
  await dlg.getByRole('button', { name: /^Kommentar von .* löschen$/ }).click(); await p.waitForTimeout(1000);
  const st = p.getByRole('status').filter({ hasText: /Kommentar von \d\d:\d\d gelöscht/ });
  t('Löschen: ohne Rückfrage, Hinweis mit „Rückgängig“', (await p.getByRole('alertdialog').count()) === 0 && (await st.count()) === 1 && (await server(cid)).length === 0 && (await dlg.getByText('Noch keine Kommentare.').count()) === 1);
  await st.getByRole('button', { name: 'Rückgängig' }).click(); await p.waitForTimeout(1200);
  t('… Rückgängig: wieder da', (await server(cid)).length === 1 && (await dlg.getByText('Angebot ist da.', { exact: false }).count()) === 1);

  // Entwurf bleibt beim Schließen
  await field.fill('Noch nicht fertig'); await dlg.getByRole('button', { name: 'Schließen' }).click(); await p.waitForTimeout(500);
  t('Sprechblase mit Zahl auf der Karte', (await p.locator('[role=group][aria-label="Angebot Druckerei"] [title="1 Kommentar"]').innerText()).replace(/\s+/g, ' ').trim() === '1 1 Kommentar');
  const dlg2 = await open(p, 'Angebot Druckerei');
  t('Entwurf bleibt beim Schließen erhalten', (await dlg2.getByRole('textbox', { name: 'Kommentar schreiben' }).inputValue()) === 'Noch nicht fertig');
  await dlg2.getByRole('textbox', { name: 'Kommentar schreiben' }).fill(''); await dlg2.getByRole('button', { name: 'Schließen' }).click(); await p.waitForTimeout(300);

  // viele Kommentare: zuerst 10
  for (let i = 1; i <= 12; i++) await a.post(`/api/cards/${lid}/comments`, { data: { body: `Eintrag ${i}` } });
  await p.waitForTimeout(1200);
  const dl = await open(p, 'Lange Geschichte');
  t('12 Kommentare: zuerst 10, neueste oben', (await dl.locator('ol > li').count()) === 10 && (await dl.locator('ol > li').first().innerText()).includes('Eintrag 12'));
  await dl.getByRole('button', { name: 'Alle 12 Kommentare anzeigen' }).click(); await p.waitForTimeout(300);
  t('… „Alle 12 Kommentare anzeigen“ zeigt den Rest', (await dl.locator('ol > li').count()) === 12);
  t('… fremde Kommentare ohne Knöpfe (Bearbeiter)', (await dl.getByRole('button', { name: /^Kommentar von / }).count()) === 0);
  await dl.getByRole('button', { name: 'Schließen' }).click(); await p.waitForTimeout(300);

  // offline schreiben: sofort sichtbar mit „wird gesendet“, nach dem Verbinden auf dem Server
  const dlo = await open(p, 'Angebot Druckerei');
  await ctx.setOffline(true); await p.waitForTimeout(300);
  await dlo.getByRole('textbox', { name: 'Kommentar schreiben' }).fill('Offline notiert'); await dlo.getByRole('button', { name: 'Kommentieren' }).click(); await p.waitForTimeout(800);
  t('offline: sofort in der Zeitleiste mit „wird gesendet“', (await dlo.locator('ol > li').first().innerText()).includes('wird gesendet') && (await dlo.locator('ol > li').first().innerText()).includes('Offline notiert'));
  t('… Bearbeiten/Löschen offline gesperrt', await dlo.locator('ol > li').nth(1).getByRole('button', { name: /löschen$/ }).isDisabled());
  await ctx.setOffline(false); await p.evaluate(() => dispatchEvent(new Event('online'))); await p.waitForTimeout(2500);
  t('… nach dem Verbinden gesendet', (await server(cid)).some(c => c.body === 'Offline notiert') && (await dlo.locator('ol > li').getByText('· wird gesendet').count()) === 0); // nicht die Ansage für Screenreader (die nennt es auch)
  await dlo.getByRole('button', { name: 'Schließen' }).click(); await p.waitForTimeout(300);

  // Kompaktansicht: Sprechblase in der Meta-Zeile
  await p.evaluate(id => localStorage.setItem(`pinak:density:${id}`, 'compact'), bid); await p.reload(); await p.waitForTimeout(1500);
  t('Kompaktansicht: Sprechblase mit Zahl', (await p.locator('[role=group][aria-label="Lange Geschichte"] [title="12 Kommentare"]').count()) === 1);
  await p.evaluate(id => localStorage.removeItem(`pinak:density:${id}`), bid);
  await ctx.close();
}

{ // Markdown: Feld bleibt Klartext ohne Formatleiste, die Anzeige formatiert; Erwähnung hervorgehoben, rohes HTML bleibt Text
  const al = await a.get('/api/me').then(j);
  await bo.post(`/api/cards/${mid}/comments`, { data: { body: `Hallo @${al.name}, siehe **Punkte**:\n\n- erstens ~~alt~~\n- zweitens mit \`code\`\n\n<img src=x onerror="window.xss=1"> und [Doku](https://example.org/doku)`, mentions: [al.id] } });
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  const dlg = await open(p, 'Markdown-Notiz'), li = dlg.locator('ol > li').first();
  t('Markdown: fett, Liste, durchgestrichen, Code, Link', (await li.locator('strong', { hasText: 'Punkte' }).count()) === 1 && (await li.locator('ul > li').count()) === 2 && (await li.locator('s', { hasText: 'alt' }).count()) === 1
    && (await li.locator('code', { hasText: 'code' }).count()) === 1 && (await li.locator('a[href="https://example.org/doku"][target=_blank]', { hasText: 'Doku' }).count()) === 1, await li.innerHTML());
  t('… Erwähnung hervorgehoben', (await li.locator('span.font-semibold', { hasText: `@${al.name}` }).count()) === 1);
  t('… rohes HTML als Text, kein Bild', (await li.locator('img').count()) === 0 && (await li.innerText()).includes('<img src=x') && !(await p.evaluate(() => window.xss)));
  t('… Formatleiste am Feld, Hinweis „Markdown wird formatiert“', (await dlg.getByRole('toolbar', { name: 'Formatierung des Kommentars' }).count()) === 1 && (await dlg.getByText('Markdown wird formatiert').count()) === 1);
  { // Formatleiste: setzt Markdown-Zeichen, Kürzel wie in der Beschreibung, Strg+Z nimmt es zurück, Grenze 10.000 Zeichen
    const f = dlg.getByRole('textbox', { name: 'Kommentar schreiben' }), bar = dlg.getByRole('toolbar', { name: 'Formatierung des Kommentars' }), k = n => bar.getByRole('button', { name: n, exact: true });
    await f.fill('Angebot prüfen'); await f.evaluate(el => el.setSelectionRange(0, 7)); await k('Fett').click();
    t('Leiste: Fett umschließt die Auswahl, Fokus bleibt im Feld', await f.inputValue() === '**Angebot** prüfen' && await f.evaluate(el => document.activeElement === el && el.value.slice(el.selectionStart, el.selectionEnd) === 'Angebot'));
    await k('Fett').click(); t('… zweiter Klick nimmt es weg', await f.inputValue() === 'Angebot prüfen');
    await p.keyboard.press('Control+i'); t('… Strg+I kursiv', await f.inputValue() === '*Angebot* prüfen');
    await p.keyboard.press('Control+z'); t('… Strg+Z nimmt es zurück', await f.inputValue() === 'Angebot prüfen', await f.inputValue());
    await f.fill('eins\nzwei'); await f.evaluate(el => el.setSelectionRange(0, el.value.length)); await k('Aufzählung').click();
    t('… Aufzählung je Zeile', await f.inputValue() === '- eins\n- zwei');
    await k('Nummerierte Liste').click(); t('… Nummerierte Liste ersetzt sie', await f.inputValue() === '1. eins\n2. zwei');
    await f.fill('Doku'); await f.evaluate(el => el.setSelectionRange(0, 4)); await p.keyboard.press('Control+k'); await p.keyboard.type('https://example.org');
    t('… Strg+K: Link mit ausgewählter Adresse', await f.inputValue() === '[Doku](https://example.org)', await f.inputValue());
    await f.fill('x'.repeat(10000)); t('… 10.000 Zeichen erlaubt', !(await dlg.getByText(/^Zu lang/).count()) && await dlg.getByRole('button', { name: 'Kommentieren' }).isEnabled());
    await f.fill('x'.repeat(10001)); t('… 10.001 zu lang', (await dlg.getByText(/^Zu lang \(höchstens 10.000 Zeichen\)$/).count()) === 1 && await dlg.getByRole('button', { name: 'Kommentieren' }).isDisabled());
    await f.fill('');
  }
  await dlg.getByRole('button', { name: /^Kommentar von .* bearbeiten$/ }).click();
  t('… Bearbeiten zeigt den Markdown-Text', (await dlg.getByRole('textbox', { name: /^Kommentar von .* bearbeiten$/ }).inputValue()).includes('**Punkte**'));
  await p.keyboard.press('Escape');
  const v = await axe(p); t(`axe Kommentar mit Markdown: 0 Verstöße ${v}`, !v);
  await ctx.close();
}

{ // Betrachter: nur lesen
  await a.patch(`/api/boards/${bid}/members/${bob.id}`, { data: { role: 'viewer' } });
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  const dlg = await open(p, 'Angebot Druckerei');
  t('Betrachter: liest, kein Feld, keine Knöpfe', (await dlg.locator('ol > li').count()) === 2 && (await dlg.getByRole('textbox', { name: 'Kommentar schreiben' }).count()) === 0 && (await dlg.getByRole('button', { name: /^Kommentar von / }).count()) === 0);
  await ctx.close();
  await a.patch(`/api/boards/${bid}/members/${bob.id}`, { data: { role: 'editor' } });
}

for (const dark of [false, true]) { // Handy: Reiter „Kommentare“ gewählt (kein einklappbarer Bereich)
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: dark ? 'dark' : 'light' }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  await p.getByText('Angebot Druckerei', { exact: true }).first().click(); await p.waitForTimeout(800);
  const dlg = p.getByRole('dialog');
  const tab = dlg.getByRole('tab', { name: /^Kommentare/ });
  if (!dark) {
    t('Handy: Reiter Kommentare gewählt, Feld da', (await tab.getAttribute('aria-selected')) === 'true' && (await dlg.getByRole('textbox', { name: 'Kommentar schreiben' }).count()) === 1);
    const box = await dlg.getByRole('button', { name: 'Kommentieren' }).boundingBox(), del = await dlg.getByRole('button', { name: /^Kommentar von .* löschen$/ }).first().boundingBox();
    t('… Knöpfe mindestens 44 px', box.height >= 44 && del.height >= 44 && del.width >= 44, JSON.stringify([box, del]));
    t('… Feld mit 16 px (kein Zoom unter iOS)', (await dlg.getByRole('textbox', { name: 'Kommentar schreiben' }).evaluate(e => parseFloat(getComputedStyle(e).fontSize))) >= 16);
    t('… Reiter mit Zahl', (await dlg.getByRole('tab', { name: 'Kommentare (2)' }).count()) === 1, await tab.textContent());
    { // Formatleiste am Handy erst mit Fokus, Knöpfe 44 px
      const f = dlg.getByRole('textbox', { name: 'Kommentar schreiben' }), bar = dlg.getByRole('toolbar', { name: 'Formatierung des Kommentars' });
      const hidden = !(await bar.isVisible()); await f.tap(); await bar.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
      const fb = await bar.getByRole('button', { name: 'Fett', exact: true }).boundingBox();
      t('… Formatleiste erst mit Fokus, Knöpfe 44 px', hidden && fb && fb.height >= 44 && fb.width >= 44, JSON.stringify(fb));
      await bar.getByRole('button', { name: 'Fett', exact: true }).tap(); t('… Tippen auf Fett: Zeichen im Feld, Fokus bleibt', await f.inputValue() === '****' && await f.evaluate(el => document.activeElement === el));
      await f.fill('');
    }
  }
  await dlg.getByRole('textbox', { name: 'Kommentar schreiben' }).scrollIntoViewIfNeeded();
  const v = await axe(p); t(`axe Handy${dark ? ' dunkel' : ''}: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: `shots/kommentare-handy${dark ? '-dunkel' : ''}.png` });
  await ctx.close();
}

await a.delete(`/api/boards/${bid}`);
await b.close();
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
