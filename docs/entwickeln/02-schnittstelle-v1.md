# Schnittstelle v1

> **Für:** Administratoren und Entwickler, die andere Systeme an Pinak anbinden · **Darum geht es:** die zugesicherte Schnittstelle `/api/v1`, Anmeldung, Regeln, Vorfälle aus dem Monitoring

**Auf einen Blick**

- `/api/v1` ist die **zugesicherte** Schnittstelle für andere Systeme: Innerhalb von v1 kommen nur Felder und Routen dazu.
- Standardmäßig aus; `API_V1=true` schaltet sie ein (braucht `REVALIDATE_MINUTES`).
- Nur mit API-Schlüssel, je Schlüssel ein Projekt, höchstens Bearbeiter.
- Die vollständige Beschreibung liefert Pinak selbst als OpenAPI 3.1 unter `/api/v1/openapi.json`.

## Anmeldung

Jede Anfrage trägt `Authorization: Bearer pk_…`. Es gibt zwei Arten von Schlüsseln:

- **Schlüssel einer Person** ([Mein Konto → API-Schlüssel](../benutzen/07-konto-und-anbindungen.md#api-schlüssel)): gilt, solange die Person zugelassen ist. Gut für eigene Skripte.
- **Schlüssel einer Anbindung** ([Projekt verwalten → Anbindungen](../projekt-leiten/01-projekt-leiten.md#anbindungen)): gehört zu keiner Person und gilt bis zum Ablauf. **Der richtige Weg für dauerhafte Anbindungen.**

`GET /api/v1/me` nennt Schlüssel, Projekt und Ablauf und eignet sich als Lebenszeichen.

## Routen

| Methode und Pfad | Zweck |
|---|---|
| `GET /api/v1/boards`, `GET /api/v1/boards/{id}` | Boards mit Listen, Labels und Personen |
| `GET /api/v1/boards/{id}/cards` | Karten, blätterbar und filterbar (unter anderem `updatedSince`) |
| `GET`, `POST`, `PATCH`, `DELETE /api/v1/cards/{id}` | Karten lesen, anlegen, ändern, löschen |
| `POST /api/v1/cards/{id}/archive`, `…/unarchive` | archivieren und zurückholen |
| `GET`, `POST /api/v1/cards/{id}/comments` | Kommentare |
| `POST /api/v1/boards/{id}/events` | Vorfall melden oder Entwarnung geben |
| `GET /api/v1/search?q=…` | Karten suchen |

## Regeln

| Thema | Regel |
|---|---|
| Format | Felder englisch in camelCase, Zeiten ISO 8601 (Antworten in UTC) |
| Beschreibung | Antworten als bereinigtes HTML; beim Schreiben `descriptionFormat` `html`, `markdown` oder `text` |
| Listen | `{ "items": [ … ], "next": "…" }`; `next` als `cursor` übergeben |
| Fehler | `{ "code": "…", "error": "…" }`; `code` ist fest |
| Doppel vermeiden | Header `Idempotency-Key`: dieselbe Kennung liefert immer dieselbe Karte |
| Konflikte | `version` der Karte als `If-Match` mitschicken; bei fremder Änderung `412` |
| Grenzen | `API_V1_RATE_LIMIT` je Minute und Schlüssel, darüber `429` mit `Retry-After` |

## Vorfälle aus dem Monitoring

`POST /api/v1/boards/{id}/events` nimmt Meldungen an, die dasselbe Ereignis immer wieder schicken. Jede Meldung trägt eine Kennung (`key`) und `status` `open` oder `resolved`:

- Der erste `open` legt eine Karte an; weitere zählt Pinak in einem Kommentar mit, statt neue Karten anzulegen.
- `resolved` schreibt „Behoben“ auf die Karte; `onResolve` `done` hakt sie ab, `archive` archiviert sie.

**Beispiel Uptime Kuma** (Benachrichtigung vom Typ Webhook, Post URL `https://board.example.com/api/v1/boards/<Board>/events`, Header `{ "Authorization": "Bearer <Schlüssel der Anbindung>" }`, Custom Body):

```json
{
  "key": "kuma-{{ monitorJSON.id }}",
  "status": "{% if heartbeatJSON.status == 1 %}resolved{% else %}open{% endif %}",
  "title": "{{ monitorJSON.name }} nicht erreichbar",
  "text": "{{ msg }}",
  "textFormat": "text",
  "onResolve": "done"
}
```

## Ausprobieren

```bash
curl -H "Authorization: Bearer pk_…" https://board.example.com/api/v1/openapi.json -o pinak.json
```

Die Datei lässt sich in Bruno, Postman oder Insomnia importieren. Jede Anfrage arbeitet mit echten Daten; zum Ausprobieren ein eigenes Testprojekt verwenden.

## Weiterlesen

- [Mein Konto und Anbindungen](../benutzen/07-konto-und-anbindungen.md): API-Schlüssel und MCP
- [Konfiguration](../betreiben/03-konfiguration.md)
