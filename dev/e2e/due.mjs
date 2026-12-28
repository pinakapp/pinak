// Fälligkeit auf der Karte: überfällig rot mit eigenem Symbol, in den nächsten 48 Stunden gelb („Bald fällig“, Standard DUE_SOON_HOURS), später grau, erledigt grün;
// Tooltip und Screenreader-Text; Kontrast (axe) auf allen Kartenfarben, hell und dunkel
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), j = r => r.json();
const bid = (await (await a.post('/api/boards', { data: { name: 'Fälligkeit-Test', projectId: await projectOf(a) } })).json()).id;
const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
const mkCard = async title => (await (await a.post(`/api/lists/${lid}/cards`, { data: { title } })).json()).id;
const TINTS = ['blau', 'tuerkis', 'gruen', 'limette', 'gelb', 'orange', 'rot', 'rosa', 'violett', 'sand', 'grau'];
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const ctxOf = scheme => b.newContext({ storageState: 'alice.json', locale: 'de-AT', timezoneId: 'Europe/Vienna', colorScheme: scheme, viewport: { width: 1440, height: 900 } });
const chip = (p, title) => p.locator('section[data-list] .surface-card', { has: p.getByText(title, { exact: true }) }).locator('span.rounded-md').filter({ has: p.locator('svg') }).first();
try {
  let ctx = await ctxOf('light'), p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1000);
  // Zeitpunkte in der Zeitzone des Browsers (Kalendertage)
  const at = await p.evaluate(() => { const n = new Date(), d = (k, h, m = 0) => new Date(n.getFullYear(), n.getMonth(), n.getDate() + k, h, m).toISOString();
    return { late: new Date(n.getTime() - 3600e3).toISOString(), today: new Date(Math.max(n.getTime() + 60e3, Math.min(n.getTime() + 3600e3, new Date(n.getFullYear(), n.getMonth(), n.getDate(), 23, 59).getTime()))).toISOString(), tomorrow: new Date(n.getTime() + 47 * 3600e3).toISOString(), after: new Date(n.getTime() + 49 * 3600e3).toISOString(), later: d(5, 12), yesterday: d(-1, 10), nextYear: new Date(n.getFullYear() + 1, 0, 12, 9).toISOString() }; });
  const ids = {};
  for (const [k, title] of [['late', 'Überfällige Karte'], ['today', 'Heute fällig'], ['tomorrow', 'In 47 Stunden fällig'], ['after', 'In 49 Stunden fällig'], ['later', 'Später fällig'], ['yesterday', 'Gestern fällig'], ['nextYear', 'Nächstes Jahr fällig'], ['done', 'Erledigte Karte']]) {
    ids[k] = await mkCard(title); await a.patch(`/api/cards/${ids[k]}`, { data: k === 'done' ? { due: at.late, dueDone: true } : { due: at[k] } });
  }
  await p.reload(); await p.waitForTimeout(1500);
  console.log('== Zustände');
  const info = async title => chip(p, title).evaluate(e => ({ title: e.getAttribute('title'), text: e.textContent, cls: e.className, sr: e.querySelector('.sr-only')?.textContent ?? '' }));
  const late = await info('Überfällige Karte'), today = await info('Heute fällig'), tom = await info('In 47 Stunden fällig'), after = await info('In 49 Stunden fällig'), later = await info('Später fällig'), done = await info('Erledigte Karte');
  console.log('== Angabe mit Wochentag');
  const want = await p.evaluate(() => { const n = new Date(), l = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 5, 12), WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    return { later: `${WD[l.getDay()]} ${l.getDate()}.${l.getMonth() + 1}.${l.getFullYear() === n.getFullYear() ? '' : String(l.getFullYear()).slice(2)} 12:00`, nextYear: `${WD[new Date(n.getFullYear() + 1, 0, 12).getDay()]} 12.1.${String(n.getFullYear() + 1).slice(2)} 9:00` }; });
  const txt = async title => (await chip(p, title).evaluate(e => { const c = e.cloneNode(true); c.querySelector('.sr-only')?.remove(); return c.textContent; })).trim();
  t('heute: „Heute HH:MM“', /^Heute \d{1,2}:\d{2}$/.test(await txt('Heute fällig')), await txt('Heute fällig'));
  t('gestern: „Gestern 10:00“', (await txt('Gestern fällig')) === 'Gestern 10:00', await txt('Gestern fällig'));
  t('in 5 Tagen: Wochentag, Datum, Uhrzeit', (await txt('Später fällig')) === want.later, `${await txt('Später fällig')} ≠ ${want.later}`);
  t('nächstes Jahr: Jahr zweistellig', (await txt('Nächstes Jahr fällig')) === want.nextYear, `${await txt('Nächstes Jahr fällig')} ≠ ${want.nextYear}`);
  t('überfällig: rot, Tooltip und Screenreader „Überfällig“', late.cls.includes('text-red') && late.title === 'Überfällig' && late.sr === 'Überfällig: ', JSON.stringify(late));
  t('heute: gelb, „Bald fällig“', today.cls.includes('text-amber') && today.title === 'Bald fällig' && today.sr === 'Bald fällig: ', JSON.stringify(today));
  t('in 47 Stunden: gelb', tom.cls.includes('text-amber') && tom.title === 'Bald fällig', JSON.stringify(tom));
  t('in 49 Stunden: grau, ohne Tooltip', !after.cls.includes('amber') && !after.cls.includes('red') && after.title === null && after.sr === '', JSON.stringify(after));
  t('in 5 Tagen: grau', !later.cls.includes('amber') && later.title === null, JSON.stringify(later));
  t('erledigt (Datum vorbei): grün, nicht rot', done.cls.includes('text-green') && done.title === null, JSON.stringify(done));
  const icon = title => chip(p, title).locator('svg path').first().getAttribute('d');
  t('überfällig hat ein anderes Symbol als bald fällig', await icon('Überfällige Karte') !== await icon('Heute fällig'));
  await p.screenshot({ path: 'shots/due-light.png' });
  await ctx.close();

  console.log('== Kontrast auf allen Kartenfarben');
  for (const scheme of ['light', 'dark']) {
    ctx = await ctxOf(scheme); p = await ctx.newPage();
    for (const tint of [null, ...TINTS]) {
      await a.patch(`/api/boards/${bid}`, { data: { cardBg: tint, cardFg: null } });
      await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(900);
      const r = await new AxeBuilder({ page: p }).include('section[data-list]').withRules(['color-contrast']).analyze();
      const bad = r.violations.flatMap(v => v.nodes.map(n => n.any[0]?.data?.contrastRatio + ' ' + n.target.join(' ')));
      t(`${scheme} ${tint ?? 'Standard'}: kein Kontrastfehler`, bad.length === 0, bad.join('; '));
    }
    await p.screenshot({ path: `shots/due-${scheme}-grau.png` });
    await ctx.close();
  }
} catch (e) { console.log('  FAIL Abbruch:', e.message.split('\n')[0]); fails++; } finally {
  await b.close(); await a.delete(`/api/boards/${bid}`);
  console.log(fails ? `\n${fails} Fehler` : '\nalles ok'); process.exit(fails ? 1 : 0);
}
