// Markdown beim Einfügen in die Beschreibung: Klartext mit Markdown wird formatiert (Überschriften zwei Stufen tiefer, Listen, Aufgaben, Tabelle, Code, Umbruch),
// Toast „Als Text einfügen“ stellt den Rohtext her, Strg+Umschalt+V und Codeblock bleiben Rohtext, HTML aus dem Browser unverändert, VS Code wird erkannt; gespeichert; axe; Desktop/Handy
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api } from './lib.mjs';
const a = await api('alice.json'); const board = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4'); const id = board.id;
const lists = (await (await a.get(`/api/boards/${id}`)).json()).lists;
const c = await (await a.post(`/api/lists/${lists[0].id}/cards`, { data: { title: 'Einfüge-Test' } })).json();
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const desc = async () => { const j = await (await a.get(`/api/cards/${c.id}`)).json(); return (j.card ?? j).description ?? ''; };
const MD = '# Plan\n\n## Schritte\n\n- [ ] offen\n- [x] fertig\n\n1. eins\n2. zwei\n\nZeile A\nZeile B\n\n| Wer | Was |\n|---|---|\n| Anna | Test |\n\n```\nlet a = 1 < 2\n```\n\n<b>roh</b>';
// Einfügen wie der Browser: ClipboardEvent mit DataTransfer (optional vorher Strg+Umschalt gedrückt)
const paste = (p, data, shiftKey = false) => p.locator('.rte').evaluate((el, [data, shiftKey]) => {
  if (shiftKey) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', shiftKey: true, ctrlKey: true, bubbles: true }));
  const dt = new DataTransfer(); for (const [k, v] of Object.entries(data)) dt.setData(k, v);
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  if (shiftKey) el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
}, [data, shiftKey]);
const run = async (name, vp) => {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: vp, hasTouch: vp.width < 640 }); const p = await ctx.newPage();
  const clear = async () => { await a.patch(`/api/cards/${c.id}`, { data: { description: '' } }); };
  const open = async () => { await p.goto(`${BASE}/b/${id}?karte=${c.id}`); await p.waitForSelector('.rte'); await p.waitForTimeout(600); await p.locator('.rte').click(); };
  const ed = p.locator('.rte'), toastBtn = p.getByRole('button', { name: 'Als Text einfügen' });
  await clear(); await open();
  await paste(p, { 'text/plain': MD }); await p.waitForTimeout(200);
  t(`${name}: # → Überschrift 3, ## → 4`, (await ed.locator('h3').innerText()) === 'Plan' && (await ed.locator('h4').innerText()) === 'Schritte');
  t(`${name}: Aufgaben als Liste mit Zeichen`, (await ed.locator('ul li').allInnerTexts()).join('|') === '☐ offen|☑ fertig', (await ed.locator('ul li').allInnerTexts()).join('|'));
  t(`${name}: nummerierte Liste`, (await ed.locator('ol li').count()) === 2);
  t(`${name}: Zeilenumbruch bleibt`, (await ed.locator('p br').count()) >= 1 && (await ed.locator('p', { hasText: 'Zeile A' }).innerText()).includes('Zeile B'));
  t(`${name}: Tabelle mit Kopfzeile`, (await ed.locator('table th').count()) === 2 && (await ed.locator('table td').count()) === 2);
  t(`${name}: Codeblock`, (await ed.locator('pre').innerText()).trim() === 'let a = 1 < 2');
  t(`${name}: rohes HTML bleibt Text`, (await ed.locator('b').count()) === 0 && (await ed.innerText()).includes('<b>roh</b>'));
  t(`${name}: Toast mit „Als Text einfügen“`, await toastBtn.isVisible());
  if (vp.width >= 640) { const v = (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', '); t(`${name}: axe mit Toast`, v === '', v); }
  await p.waitForTimeout(1600); await ed.evaluate(e => e.blur()); await p.waitForTimeout(1000);
  const d = await desc(); t(`${name}: formatiert gespeichert`, /<h3>Plan<\/h3>/.test(d) && /<h4>Schritte<\/h4>/.test(d) && /<table>/.test(d) && /<pre><code>/.test(d) && /&lt;b&gt;roh/.test(d), d.slice(0, 300));
  await toastBtn.click(); await p.waitForTimeout(300);
  t(`${name}: „Als Text einfügen“ zeigt den Rohtext`, (await ed.locator('h3, h4, table, pre').count()) === 0 && (await ed.innerText()).includes('# Plan') && (await ed.innerText()).includes('| Wer | Was |'));
  await p.waitForTimeout(1600); await ed.evaluate(e => e.blur()); await p.waitForTimeout(1000);
  t(`${name}: Rohtext gespeichert`, (await desc()).includes('# Plan') && !(await desc()).includes('<h3>'));
  // Rückgängig nimmt das Einfügen als einen Schritt zurück, vorher Getipptes bleibt
  await clear(); await open(); await p.keyboard.type('Vorher'); await p.keyboard.press('Enter');
  await paste(p, { 'text/plain': '- a\n- b' }); await p.waitForTimeout(200);
  t(`${name}: Liste eingefügt`, (await ed.locator('ul li').count()) === 2);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  t(`${name}: Rückgängig entfernt nur das Einfügen`, (await ed.locator('ul').count()) === 0 && (await ed.innerText()).includes('Vorher'));
  // Strg+Umschalt+V: Klartext
  await clear(); await open();
  await paste(p, { 'text/plain': '## Roh\n- a\n- b' }, true); await p.waitForTimeout(200);
  t(`${name}: Strg+Umschalt+V bleibt Rohtext`, (await ed.locator('h4, ul').count()) === 0 && (await ed.innerText()).includes('## Roh'));
  // im Codeblock: Rohtext
  await clear(); await open(); await p.keyboard.type('```'); await p.keyboard.type(' '); 
  if (!(await ed.locator('pre').count())) await p.getByRole('button', { name: 'Codeblock', exact: true }).click();
  await paste(p, { 'text/plain': '# kein Titel\n- a\n- b' }); await p.waitForTimeout(200);
  t(`${name}: im Codeblock bleibt Rohtext`, (await ed.locator('h3, ul').count()) === 0 && (await ed.locator('pre').innerText()).includes('# kein Titel'));
  // HTML aus dem Browser: wie bisher
  await clear(); await open();
  await paste(p, { 'text/plain': '# Titel\n- a\n- b', 'text/html': '<p><strong>Echt</strong> aus dem Browser</p>' }); await p.waitForTimeout(200);
  t(`${name}: HTML aus dem Browser unverändert`, (await ed.locator('strong').innerText()) === 'Echt' && (await ed.locator('h3').count()) === 0);
  // VS Code: eingefärbtes HTML, gemeint ist das Markdown
  await clear(); await open();
  await paste(p, { 'text/plain': '# Aus VS Code\n- a\n- b', 'text/html': '<div style="color:#ccc;font-family:Consolas, monospace"><div><span>#&nbsp;Aus VS Code</span></div></div>', 'vscode-editor-data': '{"mode":"markdown"}' }); await p.waitForTimeout(200);
  t(`${name}: VS Code wird erkannt`, (await ed.locator('h3').innerText()) === 'Aus VS Code' && (await ed.locator('ul li').count()) === 2);
  // normaler Text: unverändert
  await clear(); await open();
  await paste(p, { 'text/plain': 'Hallo,\n- nur ein Strich\nLG' }); await p.waitForTimeout(200);
  t(`${name}: normaler Text ohne Markdown unverändert`, (await ed.locator('ul, h3').count()) === 0 && !(await toastBtn.isVisible()));
  await p.waitForTimeout(1600); await ctx.close();
};
await run('Desktop', { width: 1440, height: 900 });
await run('Handy', { width: 390, height: 780 });
await b.close(); await a.delete(`/api/cards/${c.id}`);
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
