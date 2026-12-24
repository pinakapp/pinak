// Hauptmenü als Pill (Desktop links mit Logo, „Pinak“, Pfeil; Handy rechts nur ☰), Kopfzeile am Handy (Mitglieder-Knopf so hoch wie die anderen Gruppen, Board-Menü rechts für den Daumen) und Fokus im Beschreibungs-Editor (nur ein runder Rahmen)
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
for (const [name, dev] of [['Handy', phone], ['Desktop', { viewport: { width: 1440, height: 900 } }]]) {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...dev }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500);
  const box = async l => p.getByRole('button', { name: l }).first().boundingBox();
  const menu = await box('Hauptmenü'), people = await box(/Mitglieder/), manage = await box('Board verwalten'), filter = await box(/^Filter/);
  const grpH = (await p.getByRole('button', { name: 'Board verwalten' }).evaluate(e => e.parentElement.getBoundingClientRect().height));
  if (name === 'Handy') {
    t('Handy: Board-Menü sitzt rechts (Daumen)', menu.x + menu.width / 2 > 390 / 2, JSON.stringify(menu));
    t('Handy: Mitglieder-Knopf ist so hoch wie die Gruppen daneben', Math.abs(people.height - grpH) < 1.5, `${people.height} vs ${grpH}`);
    const cy = r => r.y + r.height / 2; t('Handy: Knöpfe der Kopfzeile liegen auf einer Mittellinie', Math.abs(cy(people) - cy(manage)) < 2 && Math.abs(cy(filter) - cy(people)) < 2, JSON.stringify([people, manage, filter]));
    t('Handy: Avatare größer als 28 px', (await p.getByRole('button', { name: /^Mitglieder \(/ }).locator('[aria-hidden=true] > *').first().boundingBox()).width >= 32);
    t('Handy: Hauptmenü ist eine Pill mit Tippfläche ≥ 44 × 44 px, nur ☰ sichtbar', menu.width >= 44 && menu.height >= 44 && !(await p.getByRole('button', { name: 'Hauptmenü' }).getByText('Pinak').isVisible()), JSON.stringify(menu));
    const h1 = await p.locator('header h1').first().boundingBox(); t('Handy: Boardname endet vor der Trennlinie und dem Menü', h1.x + h1.width <= menu.x - 10, JSON.stringify([h1, menu]));
    t('Handy: Board-Menü öffnet und schließt', await (async () => { await p.getByRole('button', { name: 'Hauptmenü' }).tap(); const o = await p.getByRole('dialog', { name: 'Hauptmenü' }).isVisible(); await p.keyboard.press('Escape'); return o && !(await p.getByRole('dialog', { name: 'Hauptmenü' }).isVisible()); })());
  } else {
    t('Desktop: Board-Menü bleibt links', menu.x < 100, JSON.stringify(menu));
    const mb = p.getByRole('button', { name: 'Hauptmenü' });
    t('Desktop: Logo, „Pinak“ und Pfeil liegen in einem Knopf', await mb.getByText('Pinak').isVisible() && await mb.locator('svg').count() === 3);
    const look = () => mb.evaluate(e => ({ bg: getComputedStyle(e).backgroundColor, rot: getComputedStyle(e.lastElementChild.previousElementSibling).rotate }));
    const rest = await look(); await mb.hover(); await p.waitForTimeout(250); const hov = await look();
    t('Desktop: Hover hebt die Pill hervor', rest.bg !== hov.bg, JSON.stringify([rest, hov]));
    await mb.click(); await p.waitForTimeout(400); const open = await look(); await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    t('Desktop: geöffnet dreht sich der Pfeil und die Pill bleibt hervorgehoben', open.rot !== 'none' && open.rot !== rest.rot && open.bg === hov.bg, JSON.stringify(open));
    await p.mouse.move(700, 600); await p.keyboard.press('Tab'); await p.keyboard.press('Shift+Tab'); await p.waitForTimeout(100);
    t('Desktop: Fokus mit der Tastatur ist sichtbar', await mb.evaluate(e => e.matches(':focus-visible') && getComputedStyle(e).outlineStyle !== 'none'));
    t('Desktop: Mitglieder-Knopf so hoch wie die Gruppen', Math.abs(people.height - grpH) < 1.5, `${people.height} vs ${grpH}`);
    await p.getByText('Login-Fehler bei abgelaufener Sitzung').first().click(); await p.waitForTimeout(900);
    const rte = p.locator('[role=dialog][aria-modal=true] [aria-label=Beschreibung]'); await rte.click(); await p.waitForTimeout(300);
    const s = await rte.evaluate(e => { const c = getComputedStyle(e); return { ol: c.outlineStyle, sh: c.boxShadow }; });
    t('Desktop: Editor-Fläche hat bei Fokus keinen eigenen Rahmen', s.ol === 'none' && s.sh === 'none', JSON.stringify(s));
    const ring = await rte.evaluate(e => getComputedStyle(e.closest('.rounded-xl')).boxShadow); t('Desktop: der runde Rahmen um den Editor zeigt den Fokus', /rgb|oklab|color/.test(ring) && ring !== 'none', ring);
  }
  await p.screenshot({ path: `shots/header-${name}.png` }); await ctx.close();
}

// iOS zoomt beim Antippen in Felder unter 16 px hinein: auf Touch muss alles ≥ 16 px sein (Beschreibung, Eingaben, Auswahl)
{
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...phone }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByText('Login-Fehler bei abgelaufener Sitzung').first().click(); await p.waitForTimeout(900);
  const sizes = await p.evaluate(() => [...document.querySelectorAll('[role=dialog][aria-modal=true] input:not([type=checkbox]):not([type=radio]), [role=dialog][aria-modal=true] select, [role=dialog][aria-modal=true] textarea, [role=dialog][aria-modal=true] .rte')].map(e => [e.getAttribute('aria-label') || e.className.slice(0, 20), parseFloat(getComputedStyle(e).fontSize)]));
  t(`Handy: ${sizes.length} Felder im Karten-Dialog, alle ≥ 16 px`, sizes.length >= 3 && sizes.every(([, f]) => f >= 16), JSON.stringify(sizes));
  await ctx.close();
}

// gesperrtes Board: Der Name bleibt änderbar (Kopfzeile, Verwalten-Dialog, Server), nur Listen sind gesperrt
{
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  const lock = v => a.patch(`/api/boards/${id}`, { data: { listsLocked: v } });
  await lock(true); await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500);
  await p.locator('header h1').first().getByText('Produkt-Launch Q4').click(); t('gesperrt: Klick auf den Namen öffnet die Eingabe', await p.locator('header h1 input').count() === 1);
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: /Board/ }).click();
  t('gesperrt: Namensfeld im Verwalten-Dialog ist bedienbar', await p.getByRole('textbox', { name: 'Boardname' }).isEnabled());
  t('gesperrt: Kein Sperr-Hinweis am Namensfeld', await p.getByText('gesperrt, erst Listen entsperren').count() === 0);
  const r = await a.patch(`/api/boards/${id}`, { data: { name: 'Produkt-Launch Q4' } }); t('gesperrt: Server erlaubt Umbenennen (204)', r.status() === 204);
  t('gesperrt: Listen anlegen bleibt gesperrt (403)', (await a.post(`/api/boards/${id}/lists`, { data: { name: 'x' } })).status() === 403);
  await lock(false); await ctx.close();
}

// viele Boards: das Menü scrollt, aber die Namenszeile (Mein Konto) behält ihre Höhe, und das Menü enthält keinen Farbschema-Schalter (Desktop und Handy)
{
  for (const o of (await (await a.get('/api/boards')).json()).filter(x => x.name.startsWith('Menütest'))) await a.delete(`/api/boards/${o.id}`); // Reste eines abgebrochenen Laufs
  const made = []; for (let i = 0; i < 18; i++) made.push((await (await a.post('/api/boards', { data: { name: `Menütest ${i}`, projectId: await projectOf(a) } })).json()).id);
  for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 800 } }], ['Handy', phone]]) {
    const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...dev }); const p = await ctx.newPage();
    await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(500);
    const dlg = p.getByRole('dialog', { name: 'Hauptmenü' }), add = await dlg.getByRole('button', { name: /^Mein Konto:/ }).boundingBox(), sw = await dlg.getByRole('radio', { name: 'System' }).count();
    t(`${name}: Namenszeile (Mein Konto) behält ihre Höhe bei vielen Boards (≥ 36 px)`, add.height >= 36, JSON.stringify(add));
    t(`${name}: Farbschema-Schalter ist nicht mehr im Menü`, sw === 0);
    await p.screenshot({ path: `shots/menu-viele-${name}.png` }); await ctx.close();
  }
  for (const m of made) await a.delete(`/api/boards/${m}`);
}
// Kopfzeile: mit mehreren Projekten steht der Projektname über dem Boardnamen, das Icon ist dann 36 px hoch (sonst 28 px); am Desktop abgesetzt vom Menü-Knopf
{
  const before = await a.get('/api/projects'), had = (await before.json()).length;
  const extra = await (await a.post('/api/projects', { data: { name: 'Kopfzeilentest' } })).json();
  for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 800 } }], ['Handy', phone]]) {
    const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...dev }); const p = await ctx.newPage();
    await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500);
    const ic = p.locator('header span.grid.shrink-0.rounded-lg').first(), two = (await p.locator('header h1').first().evaluate(h => !!h.previousElementSibling)), box = await ic.boundingBox();
    t(`${name}: Projektname steht über dem Boardnamen (mehrere Projekte)`, two);
    t(`${name}: Board-Icon ist mit Projektname 36 px hoch`, Math.round(box.height) === 36, JSON.stringify(box));
    if (name === 'Desktop') {
      const mb = await p.getByRole('button', { name: 'Hauptmenü' }).boundingBox(), sep = await p.getByRole('button', { name: 'Hauptmenü' }).locator('xpath=following-sibling::span[1]').boundingBox();
      t('Desktop: Trennlinie mit je 16 px zwischen Menü und Board-Icon', Math.round(sep.x - (mb.x + mb.width)) === 16 && Math.round(box.x - (sep.x + sep.width)) === 16 && Math.round(sep.height) === 26, JSON.stringify([mb, sep, box]));
    }
    await ctx.close();
  }
  await a.delete(`/api/projects/${extra.id}`);
}
await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
