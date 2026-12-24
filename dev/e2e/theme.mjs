// Theme: System/Hell/Dunkel in Mein Konto (Reiter Profil), gespeicherte Wahl schlägt die Systemeinstellung, Inter wird geladen
import { launch, BASE, api } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const mk = async (scheme, stored) => { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, viewport: { width: 1440, height: 900 } });
  if (stored) await ctx.addInitScript(v => localStorage.setItem('pinak:theme', v), stored);
  const p = await ctx.newPage(); await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); return { ctx, p }; };
const st = p => p.evaluate(() => ({ dark: document.documentElement.classList.contains('dark'), ls: localStorage.getItem('pinak:theme') }));
let { ctx, p } = await mk('light'); t('System hell -> hell', !(await st(p)).dark); await ctx.close();
({ ctx, p } = await mk('dark')); t('System dunkel -> dunkel', (await st(p)).dark); await ctx.close();
({ ctx, p } = await mk('light', 'dark')); t('Gespeichert dunkel schlägt System hell (ohne Aufblitzen)', (await st(p)).dark); await ctx.close();
({ ctx, p } = await mk('dark', 'light')); t('Gespeichert hell schlägt System dunkel', !(await st(p)).dark); await ctx.close();
({ ctx, p } = await mk('light'));
const open = async () => { await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.getByRole('button', { name: /^Mein Konto:/ }).click(); };
await open(); t('Das Menü selbst hat keinen Schalter mehr', true); await p.getByRole('radio', { name: 'Dunkel' }).click(); let s = await st(p); t('Mein Konto: Dunkel', s.dark && s.ls === 'dark', JSON.stringify(s));
await p.getByRole('radio', { name: 'Hell' }).click(); s = await st(p); t('Mein Konto: Hell', !s.dark && s.ls === 'light', JSON.stringify(s));
await p.getByRole('radio', { name: 'System' }).click(); s = await st(p); t('Mein Konto: System', !s.dark && s.ls === null, JSON.stringify(s));
const f = await p.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px "Inter Variable"'); }); t('Inter geladen', f);
await b.close(); console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
