// Verweise auf Anhänge: gespeichert überall als Adresse „att:<Id>“ – in der Beschreibung <a href="att:…">,
// in Kommentaren und über MCP als Markdown [Name](att:…). Ohne DOM, weil der Server das Modul mitbündelt (Bereinigung, Kopieren, Import, Export).
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const ATT_HREF = new RegExp(`^att:(${UUID})$`, 'i');
const ATT_ANY = new RegExp(`att:(${UUID})`, 'gi');
// Id aus einer Adresse „att:<Id>“ (sonst null)
export const attId = (href: string | null | undefined) => { const m = ATT_HREF.exec((href ?? '').trim()); return m ? m[1].toLowerCase() : null; };
// alle Ids, auf die ein Text verweist
export const attIds = (s: string | null | undefined) => [...new Set([...(s ?? '').matchAll(ATT_ANY)].map(m => m[1].toLowerCase()))];
// Kennungen ersetzen (Kopieren, Import); unbekannte bleiben stehen
export const remapAtt = (s: string, map: Map<string, string>) => s.replace(ATT_ANY, (all, id: string) => { const n = map.get(id.toLowerCase()); return n ? `att:${n}` : all; });
export const attUrl = (id: string) => `/api/attachments/${id}/download`;
