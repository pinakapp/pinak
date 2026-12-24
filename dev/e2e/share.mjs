// Teilen aus anderen Apps (share_target): Der Test schickt dasselbe Formular, das Android an die installierte PWA sendet (POST /teilen, multipart),
// der Service Worker legt es ab, /teilen legt eine neue Karte an oder ergänzt eine bestehende (Text in die Beschreibung, Dateien als Anhänge).
import { AxeBuilder } from '@axe-core/playwright';
import { BASE, api, launch, projectOf } from './lib.mjs';
const br = await launch(); let fail = 0;
const t = (n, ok, d = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : d); if (!ok) fail++; };
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length} ${v.nodes.map(n => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(' / ')}`).join(', ');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

const a = await api('alice.json'), pid = await projectOf(a);
const board = await (await a.post('/api/boards', { data: { name: `Teilen ${Date.now() % 100000}`, projectId: pid } })).json();
const lists = (await (await a.get(`/api/boards/${board.id}`)).json()).lists;

// Service Worker muss die Seite steuern (wie bei der installierten PWA)
const ready = async p => { await p.goto(BASE); await p.evaluate(() => navigator.serviceWorker.ready); if (!(await p.evaluate(() => !!navigator.serviceWorker.controller))) await p.reload(); await p.waitForFunction(() => !!navigator.serviceWorker.controller); };
// files: [{ name, type, b64 } | { name, type, size }] (size = so viele Null-Bytes)
const share = async (p, data) => {
  await p.evaluate(({ title = '', text = '', url = '', files = [] }) => {
    const f = Object.assign(document.createElement('form'), { method: 'POST', action: '/teilen', enctype: 'multipart/form-data' });
    for (const [k, v] of Object.entries({ title, text, url })) f.append(Object.assign(document.createElement('input'), { type: 'hidden', name: k, value: v }));
    const fi = Object.assign(document.createElement('input'), { type: 'file', name: 'files', multiple: true }), dt = new DataTransfer();
    for (const x of files) dt.items.add(new File([x.b64 ? Uint8Array.from(atob(x.b64), c => c.charCodeAt(0)) : new Uint8Array(x.size)], x.name, { type: x.type }));
    fi.files = dt.files; f.append(fi); document.body.append(f); f.submit();
  }, data);
  await p.waitForURL(u => u.pathname === '/teilen'); await p.waitForLoadState('networkidle');
};
const dlg = p => p.getByRole('dialog', { name: 'In Pinak ablegen' });
const cardsOf = async () => (await (await a.get(`/api/boards/${board.id}`)).json()).cards;
const cardOf = async id => (await (await a.get(`/api/cards/${id}`)).json());

{
  const ctx = await br.newContext({ storageState: 'alice.json', viewport: { width: 1280, height: 900 } }), p = await ctx.newPage();
  await ready(p);
  // 1. Text mit Link als neue Karte
  await share(p, { text: 'Einkaufen für Montag\nMilch und Brot\n\nhttps://example.com/a?b=1&c=2' });
  const d = dlg(p);
  await d.waitFor();
  t('Dialog „In Pinak ablegen“ erscheint', await d.isVisible());
  t('Titel = erste Zeile', await d.getByLabel('Titel').inputValue() === 'Einkaufen für Montag');
  t('Beschreibung = Rest', (await d.getByLabel('Beschreibung').inputValue()).startsWith('Milch und Brot'));
  await d.getByLabel('Board').selectOption(board.id);
  await p.waitForTimeout(400);
  t('Liste: erste offene Liste vorgewählt', await d.getByLabel('Liste').inputValue() === lists[0].id);
  await d.getByLabel('Liste').selectOption(lists[1].id);
  let v = await axe(p); t('axe Desktop: 0 Verstöße', v === '', v);
  await p.screenshot({ path: 'shots/share-new.png' });
  await d.getByRole('button', { name: 'Karte anlegen' }).click();
  await p.waitForURL(u => u.pathname === `/b/${board.id}`, { timeout: 8000 });
  await p.waitForTimeout(800);
  const c1 = (await cardsOf()).find(c => c.title === 'Einkaufen für Montag');
  t('Karte in der gewählten Liste angelegt', c1?.listId === lists[1].id, JSON.stringify(c1));
  const desc = c1 && (await cardOf(c1.id)).card.description;
  t('Beschreibung mit Absätzen, Zeilenumbruch und klickbarem Link', /<p>Milch und Brot<\/p><p><a [^>]*href="https:\/\/example\.com\/a\?b=1&amp;c=2"/.test(desc ?? ''), JSON.stringify(desc));
  t('Karte öffnet sich danach', await p.getByRole('dialog', { name: 'Einkaufen für Montag' }).isVisible());
  t('geteilter Inhalt gelöscht', !(await p.evaluate(() => caches.has('share-v1'))));
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);

  // 2. Bild + PDF + Text zur bestehenden Karte (zuletzt geöffnet), eine Datei abgewählt
  await share(p, { title: 'Seite', text: 'Notiz vom Termin', files: [{ name: 'foto.png', type: 'image/png', b64: PNG }, { name: 'plan.pdf', type: 'application/pdf', b64: btoa('%PDF-1.4 test') }, { name: 'egal.txt', type: 'text/plain', b64: btoa('x') }] });
  t('Ziel des letzten Mals vorgewählt (Board und Liste)', await d.getByLabel('Board').inputValue() === board.id && await d.getByLabel('Liste').inputValue() === lists[1].id);
  t('drei Anhänge mit Vorschau für das Bild', await d.getByRole('checkbox').count() === 3 && await d.locator('img').count() === 1 && await d.locator('img').evaluate(i => i.complete && i.naturalWidth > 0));
  await d.getByRole('radio', { name: 'Zu bestehender Karte' }).click();
  t('zuletzt geöffnete Karte wird angeboten', await d.getByRole('radio', { name: /Einkaufen für Montag/ }).isVisible());
  await d.getByLabel('Karte suchen').fill('Einkaufen Mont'); await p.waitForTimeout(800);
  t('Suche findet die Karte', await d.getByRole('heading', { name: 'Treffer' }).isVisible() && await d.getByRole('radio', { name: /Einkaufen für Montag/ }).count() === 1);
  await d.getByRole('radio', { name: /Einkaufen für Montag/ }).check();
  t('Text zum Anhängen enthält geteilten Titel und Text', await d.getByLabel('An die Beschreibung anhängen').inputValue() === 'Seite\nNotiz vom Termin');
  await d.getByRole('checkbox', { name: /egal\.txt/ }).uncheck();
  v = await axe(p); t('axe „Zu bestehender Karte“: 0 Verstöße', v === '', v);
  await p.screenshot({ path: 'shots/share-existing.png' });
  await d.getByRole('button', { name: 'Hinzufügen' }).click();
  await p.waitForURL(u => u.pathname === `/b/${board.id}`, { timeout: 15000 }); await p.waitForTimeout(800);
  const k = await cardOf(c1.id);
  t('Text an die Beschreibung angehängt (alter Text bleibt)', k.card.description.startsWith('<p>Milch und Brot</p><p><a ') && /<p>Seite<br ?\/?>Notiz vom Termin<\/p>$/.test(k.card.description), k.card.description);
  t('zwei Anhänge (abgewählte Datei nicht)', k.attachments.length === 2 && k.attachments.map(x => x.name).sort().join() === 'foto.png,plan.pdf', JSON.stringify(k.attachments.map(x => x.name)));
  const img = k.attachments.find(x => x.name === 'foto.png');
  const th = await a.get(`/api/attachments/${img?.id}/thumb`); t('Bild hat ein Vorschaubild', th.headers()['x-pinak-thumb'] === '1', `${th.status()} ${JSON.stringify(th.headers())}`);
  // Upload im Karten-Dialog (gleicher Code, nach upload.ts verschoben)
  await p.getByRole('dialog', { name: 'Einkaufen für Montag' }).locator('input[type=file]').setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
  await p.waitForTimeout(1500);
  const k2 = await cardOf(c1.id), up = k2.attachments.find(x => x.name === 'image.png');
  t('Karten-Dialog: Upload mit Vorschaubild', !!up && (await a.get(`/api/attachments/${up.id}/thumb`)).headers()['x-pinak-thumb'] === '1', JSON.stringify(k2.attachments.map(x => x.name)));
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);

  // 3. zu große Datei, nur Datei (Titel aus dem Dateinamen), ohne Verbindung
  await share(p, { files: [{ name: 'riesig.mov', type: 'video/quicktime', size: 26 * 1024 * 1024 }, { name: 'Bericht.pdf', type: 'application/pdf', b64: btoa('%PDF') }] });
  t('Titel aus dem Dateinamen', await d.getByLabel('Titel').inputValue() === 'riesig');
  t('zu große Datei markiert und nicht wählbar', await d.getByText('zu groß (max. 25 MB)').isVisible() && await d.getByRole('checkbox', { name: /riesig/ }).isDisabled());
  await ctx.setOffline(true); await p.evaluate(() => dispatchEvent(new Event('offline'))); await p.waitForTimeout(300);
  t('offline mit Anhang: Hinweis, Knopf gesperrt', await d.getByText(/Anhänge gehen nur mit Verbindung/).isVisible() && await d.getByRole('button', { name: 'Karte anlegen' }).isDisabled());
  await d.getByRole('checkbox', { name: /Bericht/ }).uncheck();
  t('offline ohne Anhang: Anlegen möglich', await d.getByRole('button', { name: 'Karte anlegen' }).isEnabled());
  await ctx.setOffline(false); await p.evaluate(() => dispatchEvent(new Event('online')));
  // 4. Schließen verwirft
  await d.getByRole('button', { name: 'Schließen' }).click(); await p.waitForTimeout(500);
  t('Schließen: zurück zur Startseite, Inhalt verworfen', new URL(p.url()).pathname === '/' && !(await p.evaluate(() => caches.has('share-v1'))) && !(await d.count()));
  // 5. /teilen ohne Inhalt
  await p.goto(BASE + '/teilen'); await p.waitForLoadState('networkidle');
  t('ohne Inhalt: Hinweis „nichts angekommen“', await dlg(p).getByText(/Es ist nichts zum Ablegen angekommen/).isVisible());
  await ctx.close();
}
{ // Karten-Link: /b/<Board>?karte=<Karte> öffnet die Karte; „Link zur Karte kopieren“ im Kartendialog
  const lk = await (await a.post(`/api/lists/${lists[0].id}/cards`, { data: { title: 'Per Link geöffnet' } })).json();
  const ctx = await br.newContext({ storageState: 'alice.json', viewport: { width: 1280, height: 900 } }), p = await ctx.newPage();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await p.goto(`${BASE}/b/${board.id}?karte=${lk.id}`); await p.waitForLoadState('networkidle');
  const kd = p.getByRole('dialog', { name: 'Per Link geöffnet' });
  t('Karten-Link öffnet das Board mit der Karte', await kd.isVisible() && new URL(p.url()).pathname === `/b/${board.id}`);
  t('… der Parameter verschwindet aus der Adresse', !new URL(p.url()).searchParams.has('karte'), p.url());
  await kd.getByRole('button', { name: 'Link zur Karte kopieren' }).click(); await p.waitForTimeout(300);
  t('„Link zur Karte kopieren“ legt den Link in die Zwischenablage', await p.evaluate(() => navigator.clipboard.readText()) === `${BASE}/b/${board.id}?karte=${lk.id}`);
  t('… mit Bestätigung', await p.getByText('Link zur Karte kopiert').isVisible());
  const v = await axe(p); t('axe Kartendialog mit Link-Knopf: 0 Verstöße', v === '', v);
  await p.keyboard.press('Escape'); // schließt per history.go(-1) (layers.ts); erst abwarten, sonst bricht der Rückschritt das folgende goto ab
  await kd.waitFor({ state: 'detached' }); await p.waitForFunction(() => !history.state?.layer); await p.waitForTimeout(200);
  const other = (await (await a.get('/api/boards')).json()).find(b => b.id !== board.id && b.role !== 'viewer');
  await p.goto(`${BASE}/b/${other.id}?karte=${lk.id}`); await p.waitForLoadState('networkidle'); await p.waitForTimeout(600);
  t('Karte aus einem anderen Board: nicht geöffnet, Hinweis', !(await p.getByRole('dialog', { name: 'Per Link geöffnet' }).count()) && await p.getByText('Diese Karte gibt es in diesem Board nicht (mehr).').isVisible());
  await p.goto(`${BASE}/b/${board.id}?karte=00000000-0000-0000-0000-000000000000`); await p.waitForLoadState('networkidle'); await p.waitForTimeout(600);
  t('gelöschte Karte: Hinweis statt Fehler', await p.getByText(/nicht (mehr )?vorhanden|gibt es in diesem Board nicht/i).first().isVisible());
  await ctx.close();
  const c2 = await br.newContext({ ignoreHTTPSErrors: true }), q = await c2.newPage();
  await q.goto(`${BASE}/b/${board.id}?karte=${lk.id}`);
  t('nicht angemeldet: Anmeldung führt zurück zum Karten-Link', (await q.getByRole('link', { name: /mit sso anmelden/i }).getAttribute('href')) === `/auth/login?next=${encodeURIComponent(`/b/${board.id}?karte=${lk.id}`)}`);
  await c2.close();
}
{ // Handy
  const ctx = await br.newContext({ storageState: 'alice.json', ...phone }), p = await ctx.newPage();
  await ready(p);
  await share(p, { text: 'Vom Handy geteilt', files: [{ name: 'foto.png', type: 'image/png', b64: PNG }] });
  await dlg(p).waitFor();
  const v = await axe(p); t('axe Handy: 0 Verstöße', v === '', v);
  const small = await dlg(p).evaluate(d => [...d.querySelectorAll('button, select, input:not([type=checkbox]):not([type=radio]), textarea')].filter(e => e.getBoundingClientRect().height < 44).map(e => e.textContent || e.getAttribute('aria-label') || e.id));
  t('Handy: Bedienelemente mindestens 44 px hoch', !small.length, small.join(' | '));
  await p.screenshot({ path: 'shots/share-mobile.png' });
  await ctx.close();
}
{ // ohne Service Worker (noch nicht aktiv): der Server leitet auf /teilen, die Seite sagt, dass nichts angekommen ist
  const ctx = await br.newContext({ storageState: 'alice.json', serviceWorkers: 'block' }), p = await ctx.newPage();
  await p.goto(BASE); await p.waitForLoadState('networkidle');
  await share(p, { text: 'geht verloren' });
  t('ohne Service Worker: Hinweis statt Fehler', await dlg(p).getByText(/Es ist nichts zum Ablegen angekommen/).isVisible());
  await ctx.close();
}
{ // nicht angemeldet: nach der Anmeldung zurück zu /teilen, der Inhalt ist noch da
  const ctx = await br.newContext({ ignoreHTTPSErrors: true }), p = await ctx.newPage();
  await ready(p);
  await share(p, { text: 'Erst anmelden' });
  const link = p.getByRole('link', { name: /mit sso anmelden/i });
  t('Anmeldelink führt zurück zu /teilen', (await link.getAttribute('href')) === '/auth/login?next=%2Fteilen');
  await link.click();
  await p.waitForSelector('input[name=username]', { timeout: 20000 });
  await p.fill('input[name=username]', 'alice');
  const claims = p.locator('textarea[name=claims]');
  if (await claims.count()) await claims.fill(JSON.stringify({ email: 'alice@test.local', name: 'Alice', groups: ['pinak-projektleiter'] }));
  await p.click('input[type=submit], button[type=submit]');
  await p.waitForURL(u => u.origin === BASE && u.pathname === '/teilen', { timeout: 20000 }); await p.waitForLoadState('networkidle');
  t('nach der Anmeldung: Dialog mit dem geteilten Text', await dlg(p).getByLabel('Titel').inputValue() === 'Erst anmelden');
  await ctx.close();
}
await a.delete(`/api/boards/${board.id}`);
await br.close(); console.log(fail ? `${fail} FAIL` : 'alles ok'); process.exit(fail ? 1 : 0);
