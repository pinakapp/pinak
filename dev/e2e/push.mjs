// Push-Mitteilungen: Bereich in Mein Konto → Benachrichtigungen (einschalten, Gerät „dieses Gerät“, Anlässe, Ruhezeit, Testmitteilung, ausschalten),
// Hinweis am iPhone ohne installierte App, axe hell/dunkel/Handy. Den Service Worker (push, notificationclick) prüft node dev/sw-push-test.mjs.
// Chromium ohne Google-Dienste kann sich nicht beim echten Push-Dienst anmelden: pushManager wird durch ein Abo beim nachgebauten Dienst (dev/push-mock.mjs) ersetzt.
import { AxeBuilder } from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { launch, BASE, api, track, quiet, until } from './lib.mjs';
const sh = (args, input) => execFileSync('docker', args, { input, encoding: 'utf8' });
const CT = sh(['compose', '-f', '../compose.dev.yml', 'ps', '-q', 'pinak']).trim();
sh(['exec', '-i', CT, 'sh', '-c', 'cat > /tmp/key.pem'], readFileSync('../certs/key.pem')); sh(['exec', '-i', CT, 'sh', '-c', 'cat > /tmp/push-mock.mjs'], readFileSync('../push-mock.mjs'));
sh(['exec', '-d', CT, 'sh', '-c', 'node /tmp/push-mock.mjs > /tmp/push-mock.log 2>&1']);
const pm = path => JSON.parse(sh(['exec', CT, 'wget', '-qO-', `http://127.0.0.1:8099${path}`]));
await until(async () => { try { pm('/log'); return true; } catch { return false; } });
const SUB = pm('/new'); pm('/clear');
const bo = await api('bob.json'), j = r => r.json();
const me = await bo.get('/api/me').then(j);
for (const d of (await bo.get('/api/push').then(j)).devices) await bo.delete(`/api/push/devices/${d.id}`);
await bo.put('/api/push/prefs', { data: { off: [], quiet: { night: true, from: 1200, to: 420, weekend: true } } });
await bo.put('/api/me/notify-prefs', { data: { off: [] } });

const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length} ${v.nodes.map(n => n.target.join(' ')).join(' | ').slice(0, 200)}`).join(', ');
const b = await launch({ de: true }); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
// Abo beim nachgebauten Dienst statt beim echten (Zustand über localStorage, damit er ein Neuladen übersteht)
const fake = s => {
  const get = () => localStorage.getItem('test.push') === '1' ? { endpoint: s.endpoint, options: { applicationServerKey: null }, toJSON: () => ({ endpoint: s.endpoint, keys: s.keys }), unsubscribe: async () => { localStorage.removeItem('test.push'); return true; } } : null;
  PushManager.prototype.getSubscription = async () => get();
  PushManager.prototype.subscribe = async () => { localStorage.setItem('test.push', '1'); return get(); };
};
const openPanel = async p => {
  await p.getByRole('button', { name: /^Pinak Hauptmenü/ }).click(); await quiet(p);
  await p.getByRole('button', { name: new RegExp(`^Mein Konto`) }).click(); await quiet(p);
  const acc = p.getByRole('dialog', { name: 'Mein Konto' });
  await acc.getByRole('tab', { name: 'Benachrichtigungen' }).click(); await quiet(p);
  return acc;
};
const desk = { locale: 'de-AT', viewport: { width: 1280, height: 1000 }, reducedMotion: 'reduce' };

{ // Desktop: einschalten, Einstellungen, Testmitteilung, Mitteilung im Service Worker, ausschalten
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk }); await ctx.grantPermissions(['notifications'], { origin: BASE });
  await ctx.addInitScript(fake, SUB);
  const p = await ctx.newPage(); track(p);
  await p.goto(BASE); await quiet(p); await p.evaluate(() => navigator.serviceWorker.ready);
  const acc = await openPanel(p);
  t('Bereich „Push-Mitteilungen“ unter den Anlässen', (await acc.getByRole('heading', { name: 'Push-Mitteilungen' }).count()) === 1);
  t('… zuerst aus, Knopf zum Einschalten, ohne Geräte keine weiteren Einstellungen', (await acc.getByText('Push ist auf diesem Gerät aus.').count()) === 1 && (await acc.getByRole('button', { name: 'Push auf diesem Gerät einschalten' }).count()) === 1 && (await acc.getByText('Ruhezeit').count()) === 0);
  let v = await axe(p); t(`axe aus (hell): 0 Verstöße ${v}`, !v);
  await acc.getByRole('button', { name: 'Push auf diesem Gerät einschalten' }).click(); await quiet(p);
  t('eingeschaltet: Hinweis, Gerät beim Server', await until(async () => (await acc.getByText('Push ist auf diesem Gerät an.').count()) === 1) && (await bo.get('/api/push').then(j)).devices.length === 1);
  t('… Liste nennt „Chrome auf Linux (dieses Gerät)“', (await acc.getByText('Chrome auf Linux (dieses Gerät)').count()) === 1, await acc.innerText());
  const kinds = ['Jemand erwähnt mich', 'Ich werde einer Karte zugeordnet', 'Fälligkeit meiner Karten'];
  const pushBox = n => acc.locator('h4', { hasText: 'Per Push' }).locator('xpath=following-sibling::div[1]').getByRole('checkbox', { name: n });
  t('… „Per Push“: Erwähnung, Zuordnung, Fälligkeit, alle an', (await Promise.all(kinds.map(n => pushBox(n).isChecked()))).every(Boolean));
  await pushBox('Ich werde einer Karte zugeordnet').uncheck(); await quiet(p);
  t('… Zuordnung per Push aus (Server)', JSON.stringify((await bo.get('/api/push').then(j)).off) === '["member"]');
  await pushBox('Ich werde einer Karte zugeordnet').check(); await quiet(p);
  t('Ruhezeit: voreingestellt 20:00 bis 07:00 und Wochenende', (await acc.getByLabel('Von').inputValue()) === '1200' && (await acc.getByLabel('Bis').inputValue()) === '420'
    && await acc.getByRole('checkbox', { name: 'Abends und nachts' }).isChecked() && await acc.getByRole('checkbox', { name: /Am Wochenende/ }).isChecked());
  await acc.getByLabel('Von').selectOption('1290'); await quiet(p);
  t('… „Von“ 21:30 gespeichert', (await bo.get('/api/push').then(j)).quiet.from === 1290);
  await acc.getByRole('checkbox', { name: 'Abends und nachts' }).uncheck(); await quiet(p);
  t('… abends aus: Zeiten gesperrt, gespeichert', await acc.getByLabel('Von').isDisabled() && (await bo.get('/api/push').then(j)).quiet.night === false);
  await acc.getByRole('checkbox', { name: 'Abends und nachts' }).check(); await quiet(p);
  t('… Hinweis zu den Bremsen mit den Werten des Servers', (await acc.getByText(/nach einer Mitteilung 10 Minuten Ruhe/).count()) === 1 && (await acc.getByText(/höchstens 10 Mitteilungen am Tag/).count()) === 1);
  await acc.getByRole('button', { name: 'Testmitteilung senden' }).click(); await quiet(p);
  t('Testmitteilung: Toast, beim Dienst angekommen (entschlüsselt)', (await p.getByText('Testmitteilung gesendet').count()) === 1 && await until(async () => pm('/log').some(x => x.payload?.tag === 'test')));
  v = await axe(p); t(`axe an (hell): 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/push-konto.png', fullPage: true });
  await p.evaluate(() => document.documentElement.classList.add('dark')); v = await axe(p); t(`axe an (dunkel): 0 Verstöße ${v}`, !v);
  await p.evaluate(() => document.documentElement.classList.remove('dark'));

  // Die Mitteilung selbst zeigt der Service Worker; headless Chromium lässt keine zu, daher eigener Test ohne Browser: node dev/sw-push-test.mjs
  await p.reload(); await quiet(p);
  const acc2 = await openPanel(p);
  await acc2.getByRole('button', { name: 'Auf diesem Gerät ausschalten' }).click(); await quiet(p);
  t('ausschalten: Gerät beim Server weg, Knopf zum Einschalten zurück', await until(async () => (await bo.get('/api/push').then(j)).devices.length === 0) && (await acc2.getByRole('button', { name: 'Push auf diesem Gerät einschalten' }).count()) === 1);
  await ctx.close();
}

{ // Handy: Layout und axe; iPhone im Safari-Tab: Hinweis auf die installierte App
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  await ctx.grantPermissions(['notifications'], { origin: BASE }); await ctx.addInitScript(fake, SUB);
  const p = await ctx.newPage(); track(p); await p.goto(BASE); await quiet(p);
  const acc = await openPanel(p);
  await acc.getByRole('button', { name: 'Push auf diesem Gerät einschalten' }).click(); await quiet(p);
  t('Handy: eingeschaltet, Liste der Geräte', await until(async () => (await acc.getByText(/\(dieses Gerät\)/).count()) === 1));
  const sizes = await acc.getByRole('button', { name: /^(Testmitteilung senden|Auf diesem Gerät ausschalten|Entfernen: )/ }).evaluateAll(es => es.map(e => e.getBoundingClientRect().height));
  t('… Knöpfe mindestens 44 px hoch', sizes.length >= 3 && sizes.every(h => h >= 44), JSON.stringify(sizes));
  const wide = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth); t('… nichts ragt seitlich heraus', wide);
  const v = await axe(p); t(`axe Handy: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/push-handy.png', fullPage: true });
  await acc.getByRole('button', { name: 'Auf diesem Gerät ausschalten' }).click(); await quiet(p);
  await ctx.close();
}
{ // Firefox für Android: nach der Rückfrage zur Erlaubnis liefert subscribe() ohne frische Geste null; Hinweis statt Absturz, zweites Tippen schaltet ein
  const ctx = await b.newContext({ storageState: 'bob.json', ...desk }); await ctx.grantPermissions(['notifications'], { origin: BASE });
  await ctx.addInitScript(fake, SUB);
  await ctx.addInitScript(() => {
    let asked = false; const sub = PushManager.prototype.subscribe;
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => (asked ? 'granted' : 'default') });
    Notification.requestPermission = async () => { const first = !asked; asked = true; PushManager.prototype.subscribe = first ? async () => { PushManager.prototype.subscribe = sub; return null; } : sub; return 'granted'; };
  });
  const p = await ctx.newPage(); track(p); const errs = []; p.on('pageerror', e => errs.push(e.message)); await p.goto(BASE); await quiet(p);
  const acc = await openPanel(p), on = acc.getByRole('button', { name: 'Push auf diesem Gerät einschalten' });
  await on.click(); await quiet(p);
  t('Firefox Android: Hinweis „erneut tippen“ statt technischem Fehler', await until(async () => (await p.getByText('Mitteilungen sind jetzt erlaubt. Zum Einschalten erneut auf „Push auf diesem Gerät einschalten“ tippen.').count()) === 1) && !(await p.getByText(/toJSON/).count()), errs.join(' | '));
  t('… nichts beim Server eingetragen', (await bo.get('/api/push').then(j)).devices.length === 0);
  await on.click(); await quiet(p);
  t('… zweites Tippen schaltet ein', await until(async () => (await acc.getByText(/\(dieses Gerät\)/).count()) === 1));
  await acc.getByRole('button', { name: 'Auf diesem Gerät ausschalten' }).click(); await quiet(p);
  t('… wieder aus', await until(async () => (await bo.get('/api/push').then(j)).devices.length === 0));
  await ctx.close();
}
{
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
  const p = await ctx.newPage(); track(p); await p.goto(BASE); await quiet(p);
  const acc = await openPanel(p);
  t('iPhone im Safari-Tab: Hinweis „Zum Home-Bildschirm“, kein Knopf', (await acc.getByText(/Zum Home-Bildschirm/).count()) === 1 && (await acc.getByRole('button', { name: 'Push auf diesem Gerät einschalten' }).count()) === 0);
  await ctx.close();
}

for (const d of (await bo.get('/api/push').then(j)).devices) await bo.delete(`/api/push/devices/${d.id}`);
try { sh(['exec', CT, 'sh', '-c', 'pkill -f push-mock.mjs; rm -f /tmp/key.pem']); } catch { /* schon beendet */ }
await b.close();
console.log(fails ? `\n${fails} Fehler` : '\nAlles bestanden.'); process.exit(fails ? 1 : 0);
