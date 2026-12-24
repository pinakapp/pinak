// Foto-Avatar: Foto aus dem Claim picture erscheint im Menü und im Konto-Dialog; ohne Foto und bei ladefehler bleiben die Initialen
import { launch, login } from './lib.mjs';
const PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const br = await launch(); let fail = 0;
const t = (n, ok, d = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : d); if (!ok) fail++; };
const open = async p => { await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(500); return p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Mein Konto:/ }); };
{
  const { ctx, page: p } = await login(br, 'fotoa', {}, ['pinak-projektleiter'], { picture: PIC });
  const row = await open(p), img = row.locator('img');
  await img.waitFor({ timeout: 5000 }).catch(() => {});
  t('Foto im Board-Menü sichtbar und geladen', await img.count() === 1 && await img.evaluate(i => i.complete && i.naturalWidth > 0), await img.count());
  t('Bild kommt von der eigenen Adresse', (await img.getAttribute('src')).startsWith('/api/users/'));
  t('Foto ist rund beschnitten (Initialen darunter)', await row.locator('span').first().evaluate(s => getComputedStyle(s).overflow === 'hidden' && getComputedStyle(s).borderRadius !== '0px'));
  await row.click(); await p.waitForTimeout(400);
  t('Foto im Konto-Dialog', await p.getByRole('dialog').locator('img[src^="/api/users/"]').count() === 1);
  await ctx.close();
}
{
  const { ctx, page: p } = await login(br, 'fotob');
  const row = await open(p);
  t('ohne Foto: keine Bildanfrage, Initialen sichtbar', await row.locator('img').count() === 0 && /FB|F/.test(await row.locator('span').first().innerText()));
  await ctx.close();
}
{
  const { ctx, page: p } = await login(br, 'fotoc', {}, ['pinak-projektleiter'], { picture: PIC });
  await p.route('**/api/users/*/avatar*', r => r.abort());
  await p.reload(); await p.waitForLoadState('networkidle');
  const row = await open(p); await p.waitForTimeout(800);
  t('Bild nicht ladbar: Rückfall auf Initialen', await row.locator('img').count() === 0 && (await row.locator('span').first().innerText()).trim().startsWith('F'), await row.innerText());
  await ctx.close();
}
await br.close(); console.log(fail ? `${fail} FAIL` : 'alles ok'); process.exit(fail ? 1 : 0);
