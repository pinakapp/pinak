// Benachrichtigungen: Zahl am Hauptmenü live (SSE), Eintrag ganz oben im Menü, Liste im selben Panel (‹, Zurück-Taste), Klick öffnet die Karte im Reiter Kommentare
// beim Kommentar (auch aus einem anderen offenen Board), Karte öffnen = gelesen, „Alle gelesen“, Beobachten, @-Erwähnung per Tastatur, Einstellungen in Mein Konto, Handy (Sheet), axe hell/dunkel
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf, track, quiet, until } from './lib.mjs';
import { execSync } from 'node:child_process';
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const alice = await a.get('/api/me').then(j), bob = await bo.get('/api/me').then(j);
const bid = (await a.post('/api/boards', { data: { name: 'Melde-Test', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
const [todo] = (await a.get(`/api/boards/${bid}`).then(j)).lists.map(l => l.id);
const add = async t => (await a.post(`/api/lists/${todo}/cards`, { data: { title: t } }).then(j)).id;
const cid = await add('Druckauftrag'), oid = await add('Flyer falzen');
const count = async ctx => (await ctx.get('/api/notifications/count').then(j)).unread;
await bo.post('/api/notifications/read', { data: { all: true } }); await a.post('/api/notifications/read', { data: { all: true } });
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length} ${v.nodes.map(n => n.target.join(' ')).join(' | ').slice(0, 200)}`).join(', ');
const b = await launch({ de: true }); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const desk = { locale: 'de-AT', viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' };
const menuBtn = p => p.getByRole('button', { name: /^Pinak Hauptmenü/ });

{ // Desktop: Bob sieht die Meldungen, Alice löst sie per API aus
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk }); const p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${bid}`); await quiet(p);
  t('ohne Ungelesenes: Menüknopf ohne Zahl', (await menuBtn(p).getAttribute('aria-label')) === 'Pinak Hauptmenü');
  await a.put(`/api/cards/${cid}/members/${bob.id}`);
  t('zugeordnet: Zahl am Menüknopf erscheint live', await until(async () => (await menuBtn(p).getAttribute('aria-label')) === 'Pinak Hauptmenü, 1 neue Benachrichtigung'), await menuBtn(p).getAttribute('aria-label'));
  t('… sichtbare Zahl an der Logo-Kachel', (await menuBtn(p).locator('span[data-n="1"]').count()) === 1);
  await menuBtn(p).click(); await quiet(p);
  const menu = p.getByRole('dialog', { name: 'Hauptmenü' });
  const entry = menu.getByRole('button', { name: /^Benachrichtigungen/ });
  t('Menü: Eintrag „Benachrichtigungen“ oben (nach „Suchen“) mit Zahl', (await entry.innerText()).includes('1') && await menu.evaluate(d => { const x = [...d.querySelectorAll('button')].map(e => e.textContent ?? ''); return x[0].startsWith('Suchen') && x[1].startsWith('Benachrichtigungen'); }));
  await entry.click(); await quiet(p);
  const list = p.getByRole('dialog', { name: 'Benachrichtigungen' });
  t('Liste im selben Panel, Überschrift hat den Fokus', (await list.count()) === 1 && await list.getByRole('heading', { name: 'Benachrichtigungen' }).evaluate(e => e === document.activeElement));
  const first = list.getByRole('link').first();
  t('… Eintrag mit Karte, Satz und „ungelesen“', /Druckauftrag/.test(await first.innerText()) && /hat dich zugeordnet/.test(await first.innerText()) && /ungelesen/.test(await first.innerText()), await first.innerText());
  let v = await axe(p); t(`axe Liste (hell): 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/notify-liste.png' });
  await p.goBack(); await quiet(p);
  t('Zurück-Taste: zurück zum Menü (nicht geschlossen)', (await p.getByRole('dialog', { name: 'Hauptmenü' }).count()) === 1 && (await list.count()) === 0);
  await p.keyboard.press('Escape'); await quiet(p);
  t('Esc schließt das Menü', (await p.getByRole('dialog', { name: 'Hauptmenü' }).count()) === 0);

  // Erwähnung im Kommentar: Klick öffnet die Karte im Reiter Kommentare beim Kommentar, danach gelesen
  const cmt = crypto.randomUUID();
  await a.post(`/api/cards/${cid}/comments`, { data: { id: cmt, body: `@${bob.name} kannst du das Angebot prüfen?`, mentions: [bob.id] } });
  t('Erwähnung: Zahl steigt auf 2', await until(async () => /2 neue Benachrichtigungen/.test(await menuBtn(p).getAttribute('aria-label'))));
  await menuBtn(p).click(); await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Benachrichtigungen/ }).click(); await quiet(p);
  const m1 = list.getByRole('link').first();
  t('… neueste oben: „hat dich erwähnt“ mit Auszug', /hat dich erwähnt/.test(await m1.innerText()) && /Angebot prüfen/.test(await m1.innerText()), await m1.innerText());
  await m1.click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Druckauftrag' });
  t('Klick öffnet die Karte, Reiter Kommentare', (await dlg.count()) === 1 && (await dlg.getByRole('tab', { name: /^Kommentare/ }).getAttribute('aria-selected')) === 'true');
  t('… der Kommentar ist hervorgehoben, „@Bob“ markiert', (await dlg.locator(`#comment-${cmt}`).getAttribute('class')).includes('ring-2') && (await dlg.locator(`#comment-${cmt} span.font-semibold`, { hasText: `@${bob.name}` }).count()) === 1);
  t('… Karte geöffnet: ihre Meldungen gelten als gelesen', await until(async () => (await count(bo)) === 0) && await until(async () => (await menuBtn(p).getAttribute('aria-label')) === 'Pinak Hauptmenü'));

  // Beobachten
  const watch = dlg.getByRole('button', { name: 'Beobachten' });
  t('zugeordnet: „Beobachten“ ist an', (await watch.getAttribute('aria-pressed')) === 'true');
  await watch.click(); await quiet(p);
  t('… abschalten (Server)', (await watch.getAttribute('aria-pressed')) === 'false' && (await bo.get(`/api/cards/${cid}/watch`).then(j)).watching === false);
  await watch.click(); await quiet(p);

  // @ im Kommentarfeld: Vorschläge per Tastatur, Esc schließt nur die Liste
  const field = dlg.getByRole('textbox', { name: 'Kommentar schreiben' });
  await field.click(); await field.pressSequentially(`Danke @${alice.name.slice(0, 3).toLowerCase()}`);
  const box = p.getByRole('listbox', { name: 'Person erwähnen' });
  t('„@ali“ schlägt Alice vor (nicht sich selbst)', (await box.getByRole('option').count()) >= 1 && /Alice/i.test(await box.innerText()) && !(await box.innerText()).includes(bob.name), await box.innerText().catch(() => ''));
  t('… Feld zeigt auf die gewählte Option (aria-activedescendant)', !!(await field.getAttribute('aria-activedescendant')));
  await field.press('Escape'); await quiet(p);
  t('… Esc schließt nur die Liste, die Karte bleibt offen', (await box.count()) === 0 && (await dlg.count()) === 1);
  await field.press('End'); await field.press('Backspace'); await field.pressSequentially('i'); await field.press('Enter');
  t('… Enter übernimmt „@Alice “', (await field.inputValue()) === `Danke @${alice.name} `, await field.inputValue());
  await field.pressSequentially('passt so'); await field.press('Control+Enter'); await quiet(p);
  t('… gesendet: Alice bekommt die Erwähnung', await until(async () => (await a.get('/api/notifications?unread=1').then(j)).items.some(n => n.kind === 'mention' && n.cardId === cid)));
  v = await axe(p); t(`axe Kartendialog mit Beobachten: 0 Verstöße ${v}`, !v);
  await p.keyboard.press('Escape'); await quiet(p);

  // auf anderem Weg geöffnet: auch gelesen
  await a.patch(`/api/cards/${oid}`, { data: { title: 'Flyer falzen' } }); await a.put(`/api/cards/${oid}/members/${bob.id}`);
  await until(async () => (await count(bo)) === 1);
  await p.getByText('Flyer falzen', { exact: true }).first().click(); await quiet(p);
  t('Karte direkt im Board geöffnet: Meldung gelesen', await until(async () => (await count(bo)) === 0));
  await p.keyboard.press('Escape'); await quiet(p);

  // Alle gelesen, Einstellungen
  await a.patch(`/api/cards/${cid}`, { data: { title: 'Druckauftrag 2' } }); await a.patch(`/api/cards/${cid}`, { data: { title: 'Druckauftrag' } });
  await a.patch(`/api/cards/${cid}`, { data: { due: new Date(Date.now() + 3 * 864e5).toISOString() } });
  await until(async () => (await count(bo)) === 1);
  t('Titel hin und zurück: keine Meldung, Fälligkeit: eine', (await bo.get('/api/notifications?unread=1').then(j)).items.map(n => n.kind).join() === 'due');
  await menuBtn(p).click(); await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Benachrichtigungen/ }).click(); await quiet(p);
  const show = list.getByRole('group', { name: 'Anzeigen' }).getByRole('button');
  t('Beim Öffnen „Ungelesen“ vorgewählt und zuerst, zeigt nur ungelesene', (await show.first().innerText()) === 'Ungelesen (1)' && (await show.first().getAttribute('aria-pressed')) === 'true' && (await list.getByRole('link').count()) === 1);
  await list.getByRole('button', { name: 'Alle', exact: true }).click(); await quiet(p);
  t('„Alle“ zeigt auch gelesene', (await list.getByRole('link').count()) > 1);
  await list.getByRole('button', { name: 'Ungelesen (1)' }).click(); await quiet(p);
  await list.getByRole('button', { name: 'Alle gelesen' }).click(); await quiet(p);
  t('„Alle gelesen“: leerer Zustand verweist auf „Alle“', await until(async () => (await count(bo)) === 0) && (await list.getByText('Nichts Ungelesenes. Gelesene Benachrichtigungen stehen unter „Alle“.').count()) === 1);
  await list.getByRole('button', { name: 'Einstellungen für Benachrichtigungen' }).click(); await quiet(p);
  const acc = p.getByRole('dialog', { name: 'Mein Konto' });
  t('Einstellungen: Mein Konto im Reiter „Benachrichtigungen“', (await acc.getByRole('tab', { name: 'Benachrichtigungen' }).getAttribute('aria-selected')) === 'true');
  const cb = acc.getByRole('checkbox', { name: /Kommentare auf meinen Karten/ });
  await cb.click(); await quiet(p);
  t('… abschalten wird gespeichert', !(await cb.isChecked()) && (await bo.get('/api/me/notify-prefs').then(j)).off.join() === 'comment');
  await cb.click(); await quiet(p);
  v = await axe(p); t(`axe Reiter Benachrichtigungen: 0 Verstöße ${v}`, !v);
  await ctx.close();
}

{ // Dunkel und Handy
  await a.patch(`/api/cards/${cid}`, { data: { due: null } });
  await a.post(`/api/cards/${cid}/comments`, { data: { id: crypto.randomUUID(), body: 'Bitte bis Freitag.' } });
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk, colorScheme: 'dark' }); const p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${bid}`); await quiet(p);
  await menuBtn(p).click(); await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Benachrichtigungen/ }).click(); await quiet(p);
  const v = await axe(p); t(`axe Liste (dunkel): 0 Verstöße ${v}`, !v);
  await ctx.close();
  const ph = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' }); const q = await ph.newPage(); track(q);
  await q.goto(`${BASE}/b/${bid}`); await quiet(q);
  t('Handy: ☰ mit Zahl im Namen', /neue Benachrichtigung/.test(await menuBtn(q).getAttribute('aria-label')));
  await menuBtn(q).click(); await quiet(q);
  const entry = q.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Benachrichtigungen/ });
  const h = (await entry.boundingBox())?.height ?? 0; t('… Eintrag mindestens 44 px hoch', h >= 44, String(h));
  await entry.click(); await quiet(q);
  const list = q.getByRole('dialog', { name: 'Benachrichtigungen' });
  t('… Liste im Sheet, Kommentar mit Auszug', /kommentiert/.test(await list.innerText()) && /Bitte bis Freitag/.test(await list.innerText()));
  const vv = await axe(q); t(`axe Handy: 0 Verstöße ${vv}`, !vv);
  await q.screenshot({ path: 'shots/notify-handy.png' });
  await list.getByRole('button', { name: 'Zurück zum Menü' }).click(); await quiet(q);
  t('… ‹ führt zum Menü', (await q.getByRole('dialog', { name: 'Hauptmenü' }).count()) === 1);
  await ph.close();
}

{ // Zusammenfassung der Fälligkeiten aufklappen: wird gelesen, bleibt aber unter „Ungelesen“ stehen, bis die Liste zu ist (vorher verschwand sie samt Karten sofort)
  await bo.post('/api/notifications/read', { data: { all: true } });
  const data = JSON.stringify({ day: '2026-11-11', today: 1, overdue: 0, cards: [{ id: cid, title: 'Druckauftrag', due: new Date().toISOString(), boardId: bid, board: 'Melde-Test', list: 'Zu erledigen', overdue: false }] }).replace(/'/g, "''");
  execSync(`docker compose -f ../compose.dev.yml exec -T db psql -U pinak -q -c "INSERT INTO notifications(user_id,kind,data) VALUES('${bob.id}','due_digest','${data.replace(/"/g, '\\"')}'::jsonb)"`, { stdio: 'pipe' });
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk }); const p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${bid}`); await quiet(p);
  await menuBtn(p).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Benachrichtigungen/ }).click(); await quiet(p);
  const list = p.getByRole('dialog', { name: 'Benachrichtigungen' }), sum = list.getByRole('button', { name: /fällig/ });
  t('Zusammenfassung steht unter „Ungelesen“', await sum.count() === 1);
  await sum.click(); await quiet(p);
  t('… aufgeklappt: gelesen (Zahl 0), bleibt aber stehen und zeigt die Karte', await until(async () => await count(bo) === 0) && await sum.count() === 1 && await sum.getAttribute('aria-expanded') === 'true' && await list.getByRole('link', { name: /Druckauftrag/ }).count() === 1);
  t('… ohne Punkt „ungelesen“', !(await list.innerText()).includes('Ungelesen:') && await list.locator('.bg-brand-50').count() === 0);
  await list.getByRole('button', { name: 'Alle', exact: true }).click(); await quiet(p);
  await list.getByRole('button', { name: /^Ungelesen/ }).click(); await quiet(p);
  t('… nach Filterwechsel ist sie unter „Ungelesen“ weg', await sum.count() === 0);
  await ctx.close();
}

{ // Meldung zu einer Karte in einem anderen Board, während ein Board offen ist: wechselt das Board und öffnet die Karte
  const other = (await a.post('/api/boards', { data: { name: 'Melde-Ziel', projectId: await projectOf(a) } }).then(j)).id;
  await a.post(`/api/boards/${other}/members`, { data: { userId: bob.id, role: 'editor' } });
  const ol = (await a.get(`/api/boards/${other}`).then(j)).lists[0].id;
  const oc = (await a.post(`/api/lists/${ol}/cards`, { data: { title: 'Fernkarte' } }).then(j)).id;
  await a.put(`/api/cards/${oc}/members/${bob.id}`);
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }), p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${bid}`); await quiet(p);
  await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /Benachrichtigungen/ }).first().click(); await quiet(p);
  await p.getByText('Fernkarte').first().click(); await quiet(p);
  t('Meldung aus einem anderen Board: Board gewechselt, Karte offen', await until(async () => (await p.getByRole('dialog', { name: 'Fernkarte' }).count()) === 1 && new URL(p.url()).pathname === `/b/${other}`), p.url());
  await ctx.close(); await a.delete(`/api/boards/${other}`);
}

await a.delete(`/api/boards/${bid}`);
await b.close();
console.log(fails ? `${fails} fehlgeschlagen` : 'alles ok'); process.exit(fails ? 1 : 0);
