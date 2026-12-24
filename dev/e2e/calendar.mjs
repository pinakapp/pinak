// Mein Konto → Reiter „Kalender-Abo“ (nur mit CALENDAR_FEEDS): anlegen, vom Board aus (Umfang Board, ganztägig, umstellen, Hinweis in den Benachrichtigungen), einmalige Anzeige, Abruf ohne Anmeldung, Anleitung, neue Adresse, widerrufen, Handy, Dunkel, Barrierefreiheit
import { launch, BASE, api, layerGone } from './lib.mjs';
import { request } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, n) => { const r = await new AxeBuilder({ page: p }).analyze(); t(`${n}: Barrierefreiheit 0 Verstöße`, r.violations.length === 0, r.violations.map(v => v.id + '×' + v.nodes.length).join(', ')); };
const anon = await request.newContext({ baseURL: BASE });
const feed = async url => { const r = await anon.get(new URL(url).pathname); return { status: r.status(), type: r.headers()['content-type'], text: await r.text() }; };
const open = async (dev = {}) => { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 }, ...dev }); const p = await ctx.newPage();
  await p.goto(BASE); await p.waitForTimeout(1500); await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(400);
  await p.getByRole('button', { name: /^Mein Konto:/ }).click(); await p.waitForTimeout(600);
  await p.getByRole('dialog', { name: 'Mein Konto' }).getByRole('tab', { name: 'Kalender-Abo' }).click(); await p.waitForTimeout(500); return { ctx, p, d: p.getByRole('dialog', { name: 'Mein Konto' }) }; };
const cleanup = async () => {
  for (const f of (await (await a.get('/api/calendar-feeds')).json()).feeds) if (f.status === 'active') await a.delete(`/api/calendar-feeds/${f.id}`);
  // Hinweise „zum ersten Mal abgerufen“ wieder weg, sonst zählen spätere Tests (notify.mjs) sie mit
  for (const n of (await (await a.get('/api/notifications?limit=500')).json()).items) if (n.kind === 'feed_client') await a.delete(`/api/notifications/${n.id}`);
};
await cleanup();
try {
  console.log('== Desktop');
  let { ctx, p, d } = await open();
  t('Reiter „Kalender-Abo“ ist gewählt, Hinweis „Wer die Adresse kennt …“ steht drin', await d.getByRole('tab', { name: 'Kalender-Abo' }).getAttribute('aria-selected') === 'true' && /Wer die Adresse kennt, sieht diese Termine/.test(await d.innerText()));
  const create = d.getByRole('button', { name: 'Abo erstellen' });
  t('Erstellen ist ohne Namen gesperrt', await create.isDisabled());
  t('Vorgaben: alle meine Projekte, nur mir zugeordnete, 1 Jahr, zur Uhrzeit', await d.getByLabel('Umfang').inputValue() === '' && await d.getByLabel('Karten').inputValue() === 'mine' && await d.getByLabel('Gültig für').inputValue() === '12' && await d.getByLabel('Termine', { exact: true }).inputValue() === 'time');
  t('Umfang: alle Projekte, dann Gruppen „Ein Projekt“ und „Ein Board“', JSON.stringify(await d.getByLabel('Umfang').locator('optgroup').evaluateAll(g => g.map(x => x.label))) === JSON.stringify(['Ein Projekt', 'Ein Board']));
  t('Gültigkeit: 3 Monate, 6 Monate, 1 Jahr, Unbegrenzt', JSON.stringify(await d.getByLabel('Gültig für').locator('option').allInnerTexts()) === JSON.stringify(['3 Monate', '6 Monate', '1 Jahr', 'Unbegrenzt']));
  await axe(p, 'leer');
  await d.getByLabel('Name').fill('Test-iPhone'); await create.click(); await p.waitForTimeout(900);
  const url = await d.getByRole('textbox', { name: 'Adresse des Abos' }).inputValue();
  t('Adresse wird einmal angezeigt (…/kalender/ck_ + 43 Zeichen .ics)', /\/kalender\/ck_[\w-]{43}\.ics$/.test(url), url);
  t('„Im Kalender öffnen“ ist ein webcal-Link auf dieselbe Adresse', await d.getByRole('link', { name: 'Im Kalender öffnen' }).getAttribute('href') === url.replace(/^https?:/, 'webcal:'));
  t('Hinweis „nur dieses eine Mal“ und zu Google/Outlook im Web', await d.getByText(/nur dieses eine Mal/).count() === 1 && /Per URL hinzufügen/.test(await d.innerText()));
  t('Liste: Name, Präfix, Umfang, Ablauf, noch nie abgerufen', (await d.locator('li', { hasText: 'Test-iPhone' }).innerText()).match(/ck_.{4}…[\s\S]*Alle meine Projekte · nur mir zugeordnete Karten · zur Uhrzeit[\s\S]*Aktiv, läuft ab am [\s\S]*noch nie abgerufen/) !== null);
  t('Adresse steht nicht in der Liste', (await d.locator('li').allInnerTexts()).every(x => !x.includes(url.split('/').pop())));
  await axe(p, 'nach dem Anlegen');
  await p.screenshot({ path: 'shots/calendar-desktop.png' });
  const f1 = await feed(url);
  t('Abruf ohne Anmeldung: Kalender-Datei', f1.status === 200 && /^text\/calendar/.test(f1.type) && f1.text.startsWith('BEGIN:VCALENDAR') && /X-WR-CALNAME:Pinak – Test-iPhone/.test(f1.text), `${f1.status} ${f1.type}`);
  const help = d.getByRole('button', { name: 'So wird das Abo eingerichtet' });
  t('Anleitung eingeklappt', await help.getAttribute('aria-expanded') === 'false');
  await help.click(); await p.waitForTimeout(300); const helpText = await d.innerText();
  t('… aufgeklappt mit iPhone, Google, Outlook, Thunderbird, Android', await help.getAttribute('aria-expanded') === 'true' && ['iPhone, iPad, Mac:', 'Google Kalender:', 'Outlook:', 'Thunderbird:', 'Android:'].every(x => helpText.includes(x)));
  await axe(p, 'Anleitung offen');

  console.log('== Neue Adresse');
  await p.getByRole('button', { name: 'Neue Adresse für Abo Test-iPhone' }).click(); await p.waitForTimeout(400);
  const al = p.getByRole('alertdialog');
  t('Rückfrage nennt die Folgen', /funktioniert sofort nicht mehr[\s\S]*Name und Einstellungen bleiben/.test(await al.innerText()));
  await al.getByRole('button', { name: 'Neue Adresse erzeugen' }).click(); await p.waitForTimeout(900);
  const url2 = await d.getByRole('textbox', { name: 'Adresse des Abos' }).inputValue();
  t('neue Adresse wird angezeigt und ist eine andere', /\/kalender\/ck_[\w-]{43}\.ics$/.test(url2) && url2 !== url && /Neue Adresse für „Test-iPhone“ erzeugt/.test(await d.innerText()));
  const old = await feed(url), neu = await feed(url2);
  t('alte Adresse: leerer Kalender mit Hinweis „widerrufen“', old.status === 200 && /SUMMARY:Pinak-Abo widerrufen/.test(old.text) && old.text.match(/BEGIN:VEVENT/g)?.length === 1);
  t('neue Adresse: liefert den Kalender', neu.status === 200 && !/Pinak-Abo widerrufen/.test(neu.text));
  t('genau ein gültiges Abo, das alte steht eingeklappt darunter', await p.getByRole('button', { name: /^Neue Adresse für Abo/ }).count() === 1 && await d.getByRole('button', { name: 'Widerrufen oder abgelaufen (1)' }).count() === 1);

  console.log('== Widerrufen');
  await p.getByRole('button', { name: 'Abo Test-iPhone widerrufen' }).click(); await p.waitForTimeout(400);
  t('Rückfrage zum Widerrufen', /Kalender, die sie noch nutzen, werden beim nächsten Abruf geleert/.test(await p.getByRole('alertdialog').innerText()));
  await p.getByRole('alertdialog').getByRole('button', { name: 'Widerrufen' }).click(); await p.waitForTimeout(800);
  t('Bestätigung als Meldung, kein gültiges Abo mehr', await p.getByText('Abo „Test-iPhone“ widerrufen').count() >= 1 && /Kein gültiges Abo/.test(await d.innerText()));
  const oldBtn = d.getByRole('button', { name: 'Widerrufen oder abgelaufen (2)' });
  await oldBtn.click(); await p.waitForTimeout(300);
  t('aufgeklappt: „Widerrufen am …“ mit Frist für den leeren Kalender', await oldBtn.getAttribute('aria-expanded') === 'true' && /Widerrufen am [\d.]+ · liefert bis [\d.]+ einen leeren Kalender/.test(await d.innerText()));
  t('… ohne Knöpfe in den widerrufenen Einträgen', await p.getByRole('button', { name: /^Neue Adresse für Abo|widerrufen$/ }).count() === 0);
  t('… und mit „zuletzt abgerufen“ (Abruf von vorhin)', /zuletzt abgerufen heute, \d\d:\d\d/.test(await d.innerText()));
  await axe(p, 'widerrufen aufgeklappt');
  t('die neue Adresse liefert jetzt ebenfalls den Hinweis', /Pinak-Abo widerrufen/.test((await feed(url2)).text));
  await p.keyboard.press('Escape'); await p.waitForTimeout(400); t('Esc schließt den Dialog', await d.count() === 0);
  await ctx.close();

  console.log('== Vom Board aus');
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }); const p = await ctx.newPage();
    const board = (await (await a.get('/api/boards')).json()).find(x => x.name === 'Produkt-Launch Q4');
    await p.goto(`${BASE}/b/${board.id}`); await p.waitForSelector('[role=group]'); await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(400);
    const sub = p.getByRole('button', { name: 'Abonnieren …' });
    t('Kalenderansicht: Knopf „Abonnieren …“', await sub.count() === 1);
    await sub.click(); await p.waitForTimeout(600);
    const d = p.getByRole('dialog', { name: 'Mein Konto' });
    t('… öffnet Mein Konto im Reiter Kalender-Abo', await d.getByRole('tab', { name: 'Kalender-Abo' }).getAttribute('aria-selected') === 'true');
    t('… Name = Boardname, Umfang = dieses Board', await d.getByLabel('Name').inputValue() === board.name && await d.getByLabel('Umfang').inputValue() === `b:${board.id}`);
    await d.getByLabel('Termine', { exact: true }).selectOption('day'); await d.getByLabel('Karten').selectOption('all');
    await d.getByRole('button', { name: 'Abo erstellen' }).click(); await p.waitForTimeout(900);
    const url = await d.getByRole('textbox', { name: 'Adresse des Abos' }).inputValue(), row = d.locator('li', { hasText: board.name });
    t('Liste: Board · alle Karten · ganztägig', new RegExp(`${board.name} · alle Karten · ganztägig`).test(await row.innerText()), await row.innerText());
    const ics = (await feed(url)).text.replace(/\r\n /g, '');
    t('Abruf: ganztägige Termine mit Uhrzeit im Titel', /DTSTART;VALUE=DATE:\d{8}/.test(ics) && /SUMMARY:\d\d:\d\d /.test(ics) && !/DTSTART:\d/.test(ics));
    await axe(p, 'Board-Abo angelegt');
    await row.getByRole('combobox', { name: `Termine von Abo ${board.name}` }).selectOption('time'); await p.waitForTimeout(700);
    t('Termine umstellen: Meldung, Liste „zur Uhrzeit“, Abruf wieder mit Uhrzeit', await p.getByText(`Termine von „${board.name}“ geändert`).count() >= 1 && /zur Uhrzeit/.test(await row.innerText()) && /DTSTART:\d{8}T/.test((await feed(url)).text));
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    await p.getByRole('button', { name: /Hauptmenü/ }).click(); await p.getByRole('button', { name: /^Benachrichtigungen/ }).click(); await p.waitForTimeout(600);
    const inbox = p.getByRole('dialog', { name: 'Benachrichtigungen' });
    t('Benachrichtigung „zum ersten Mal abgerufen … Das Abo ist eingerichtet.“', new RegExp(`Kalender-Abo „${board.name}“[\\s\\S]*Zum ersten Mal von .* abgerufen\\. Das Abo ist eingerichtet\\.`).test(await inbox.innerText()), await inbox.innerText());
    await axe(p, 'Benachrichtigung zum Abo');
    await ctx.close(); }

  console.log('== Ausgeschaltet (CALENDAR_FEEDS)');
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
    await p.route('**/api/me', async r => { const res = await r.fetch(); r.fulfill({ response: res, json: { ...(await res.json()), calendarFeeds: false, connectedApps: false } }); }); // ohne Verbindung mit dem Wiki auch kein Reiter „Verbundene Apps“
    await p.goto(BASE); await p.waitForTimeout(1500); await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(400);
    await p.getByRole('button', { name: /^Mein Konto:/ }).click(); await p.waitForTimeout(600);
    const d = p.getByRole('dialog', { name: 'Mein Konto' });
    t('Server meldet „aus“ (auch WIKI_URL): kein Reiter Kalender-Abo oder Verbundene Apps, nur Profil, Benachrichtigungen und API-Schlüssel', await d.getByRole('tab').count() === 3 && await d.getByRole('tab', { name: 'Kalender-Abo' }).count() === 0);
    await p.keyboard.press('Escape'); await layerGone(p); const bid = (await (await a.get('/api/boards')).json())[0].id;
    await p.goto(`${BASE}/b/${bid}`); await p.waitForSelector('[role=group]'); await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(400);
    t('… und kein „Abonnieren …“ in der Kalenderansicht', await p.getByRole('button', { name: 'Abonnieren …' }).count() === 0);
    await ctx.close(); }

  console.log('== Dunkel');
  ({ ctx, p, d } = await open({ colorScheme: 'dark' }));
  await d.getByLabel('Name').fill('Dunkel'); await d.getByRole('button', { name: 'Abo erstellen' }).click(); await p.waitForTimeout(900);
  t('Dunkelmodus aktiv', await p.evaluate(() => document.documentElement.classList.contains('dark')));
  await axe(p, 'dunkel mit frischer Adresse');
  await ctx.close();

  console.log('== Handy (Touch)');
  ({ ctx, p, d } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }));
  await d.getByLabel('Name').fill('Handy'); await d.getByRole('button', { name: 'Abo erstellen' }).tap(); await p.waitForTimeout(900);
  t('Vollbild-Sheet ohne horizontales Überlaufen', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const h = async l => (await l.boundingBox()).height;
  t('Touch-Ziele ≥ 44 px (Erstellen, Kopieren, Im Kalender öffnen, Neue Adresse, Widerrufen, Anleitung)', await h(d.getByRole('button', { name: 'Abo erstellen' })) >= 44 && await h(d.getByRole('button', { name: 'Kopieren' })) >= 44 && await h(d.getByRole('link', { name: 'Im Kalender öffnen' })) >= 44
    && await h(p.getByRole('button', { name: 'Neue Adresse für Abo Handy' })) >= 44 && await h(p.getByRole('button', { name: 'Abo Handy widerrufen' })) >= 44 && await h(d.getByRole('button', { name: 'So wird das Abo eingerichtet' })) >= 44 && await h(p.getByRole('combobox', { name: 'Termine von Abo Handy' })) >= 44);
  await axe(p, 'Handy');
  await p.screenshot({ path: 'shots/calendar-handy.png', fullPage: true });
  await ctx.close();
} finally {
  await cleanup(); await anon.dispose(); await b.close();
}
console.log(fails ? `\n${fails} FEHLER` : '\nalles ok'); process.exit(fails ? 1 : 0);
