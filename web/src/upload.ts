import { confirmDialog, toast } from './dialogs';
import { LOCALE, serverText, t } from './texts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
// Anhänge hochladen: gemeinsam für den Karten-Dialog und das Teilen aus anderen Apps (/teilen)
export function useUploadLimits(): { maxFileBytes: number; maxPerCard: number } {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api('/me') });
  return me.data?.uploadLimits ?? { maxFileBytes: 25 * 1024 * 1024, maxPerCard: 100 };
}
export const fileLimitText = (bytes: number) => `${(bytes / 1024 ** 2).toLocaleString(LOCALE, { maximumFractionDigits: 6 })} MB`;
export const isImgType = (m: string) => /^image\/(png|jpe?g|gif|webp|avif)$/.test(m);

// Screenshots heißen immer „image.png“ – sprechender Name mit Datum und Uhrzeit
export const named = (f: File) => {
  if (f.name && !/^image\.\w+$/i.test(f.name)) return f;
  const ext = ({ 'image/jpeg': 'jpg' } as Record<string, string>)[f.type] ?? (f.type.split('/')[1] ?? 'png').replace(/\+.*/, '');
  return new File([f], `Bild ${new Date().toLocaleString('sv-SE').replace(/:/g, '.')}.${ext}`, { type: f.type });
};

// Bild verkleinert auf ein Canvas zeichnen (längste Seite höchstens max Pixel)
async function scaled(f: File, max: number) {
  const bmp = await createImageBitmap(f), s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(bmp.width * s)); cv.height = Math.max(1, Math.round(bmp.height * s));
  cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close();
  return cv;
}
// kleine Vorschau vor dem Hochladen als data:-URL (die CSP erlaubt keine blob:-Bilder)
export const previewOf = (f: File) => scaled(f, 96).then(cv => cv.toDataURL('image/jpeg', 0.8)).catch(() => null);

// Vorschaubild im Browser erzeugen (max. 480 px), damit Karten nicht das Originalbild laden müssen
async function makeThumb(f: File): Promise<Blob | null> {
  try {
    const cv = await scaled(f, 480);
    const enc = (type: string, q: number) => new Promise<Blob | null>(res => cv.toBlob(res, type, q));
    let b = await enc('image/webp', 0.82);
    if (!b || b.type !== 'image/webp') b = await enc('image/jpeg', 0.85);
    return b;
  } catch { return null; }
}

// Hintergrundbild: im Browser auf höchstens 2560 px verkleinern (WebP, sonst JPEG) und hochladen; for = board (Vorgabe für alle) oder me (nur für mich).
// Ergebnis: null = hochgeladen, sonst die Meldung für die Person.
export const MAX_BG_FILE = 10 * 1024 * 1024;
export async function uploadBackground(boardId: string, scope: 'board' | 'me', f: File): Promise<string | null> {
  if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return t('upload.pickImage');
  if (f.size > MAX_BG_FILE) return t('upload.imageTooBig', { name: f.name });
  let b: Blob | null;
  try {
    const cv = await scaled(f, 2560), enc = (type: string, q: number) => new Promise<Blob | null>(res => cv.toBlob(res, type, q));
    b = await enc('image/webp', 0.82);
    if (!b || b.type !== 'image/webp') b = await enc('image/jpeg', 0.85);
  } catch { b = null; }
  if (!b) return t('upload.notImage', { name: f.name });
  const fd = new FormData(); fd.append('file', b, 'hintergrund');
  let r: Response;
  try { r = await fetch(`/api/boards/${boardId}/background?for=${scope}`, { method: 'POST', headers: { 'x-requested-with': 'pinak' }, body: fd }); }
  catch { return t('upload.offline'); }
  if (r.ok) return null;
  const j = await r.json().catch(() => null), msg = j && serverText(j, '');
  return r.status === 413 ? t('upload.stillTooBig') : msg ? t('upload.rejected', { msg }) : t('upload.failed');
}

// Ergebnis: null = hochgeladen, sonst die Meldung für die Person. Ohne Verbindung wirft fetch (TypeError).
export async function uploadFile(cardId: string, f: File): Promise<string | null> {
  const fd = new FormData(); fd.append('file', f);
  const r = await fetch(`/api/cards/${cardId}/attachments`, { method: 'POST', headers: { 'x-requested-with': 'pinak' }, body: fd });
  if (!r.ok) { const msg = r.status === 400 || r.status === 413 || r.status === 409 || r.status === 507 ? serverText(await r.json().catch(() => null), '') || null : null; return r.status === 413 && !msg ? t('upload.fileTooBig', { name: f.name }) : msg ? t('upload.fileRejected', { name: f.name, msg }) : t('upload.fileFailed', { name: f.name }); } // 409 Speicherplatz des Projekts, 507 Server fast voll
  if (isImgType(f.type)) {
    const { id: aid } = await r.json(), th = await makeThumb(f);
    if (th) { const tf = new FormData(); tf.append('file', th, 'thumb'); await fetch(`/api/attachments/${aid}/thumb`, { method: 'POST', headers: { 'x-requested-with': 'pinak' }, body: tf }); }
  }
  return null;
}

// Anhang öffnen in der installierten iPhone-App: iOS öffnet Links auf die eigene Adresse dort im App-Fenster
// (auch mit target=_blank) und es gibt keinen Weg zurück. Deshalb Datei laden und das Teilen-Menü zeigen, Pinak bleibt offen.
export const iosApp = () => (navigator as { standalone?: boolean }).standalone === true;
export async function shareAttachment(a: { id: string; name: string; mime?: string }) {
  let file: File;
  const slow = setTimeout(() => toast(t('upload.loading', { name: a.name })), 500);
  try {
    const r = await fetch(`/api/attachments/${a.id}/download`);
    if (!r.ok) throw new Error(String(r.status));
    file = new File([await r.blob()], a.name, { type: a.mime || 'application/octet-stream' });
  } catch { toast(t('upload.loadFailed', { name: a.name })); return; } finally { clearTimeout(slow); }
  if (!navigator.canShare?.({ files: [file] })) { toast(t('upload.cannotShare')); return; }
  // Abbrechen im Menü ist AbortError (nichts tun); NotAllowedError = das Tippen liegt zu lange zurück (große Datei), dann neu bestätigen lassen
  const go = () => navigator.share({ files: [file] }).then(() => 'ok', (e: Error) => e?.name);
  if ((await go()) === 'NotAllowedError' && (await confirmDialog(t('upload.loaded', { name: a.name }), { label: t('upload.share'), danger: false })) && (await go()) === 'NotAllowedError') toast(t('upload.shareFailed'));
}
