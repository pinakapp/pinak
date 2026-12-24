# Schnittstelle für andere Systeme (API v1)

> **Für:** Administratoren und Entwickler, die andere Systeme an Pinak anbinden · **Darum geht es:** stabile Schnittstelle `/api/v1`, Anmeldung mit API-Schlüssel, Format, Blättern, Idempotenz, Konflikte, Vorfälle, OpenAPI-Beschreibung

**Auf einen Blick**

- `/api/v1` ist die **zugesicherte** Schnittstelle für andere Systeme: innerhalb von v1 kommen nur Felder und Routen dazu.
- Standardmäßig aus (`API_V1=true` schaltet sie ein), nur mit API-Schlüssel, höchstens Bearbeiter in einem Projekt.
- Für dauerhafte Anbindungen gibt es Dienstkonten mit eigenem Schlüssel (Projekt verwalten → Anbindungen).
- Die vollständige Beschreibung liefert Pinak selbst als OpenAPI 3.1 unter `/api/v1/openapi.json`.
- Idempotente Anlage über eine eigene Kennung, Konflikterkennung über `version`/`If-Match`, Vorfälle über `POST …/events`.

Pinak bietet unter `/api/v1` eine Schnittstelle für andere Systeme, zum Beispiel ein Monitoring, ein Ticketsystem, Automatisierungen mit n8n oder Node-RED oder eigene Skripte. Anders als die [Schnittstelle der Oberfläche](06-api.md) ist sie **zugesichert**: Innerhalb von v1 kommen nur Felder und Routen dazu, nichts fällt weg und nichts ändert seine Bedeutung. Brüche gibt es erst mit einer v2; v1 bleibt danach mindestens 6 Monate erhalten, angekündigt in den [Versionen](../../docs/versionen.md).

Die vollständige Beschreibung aller Routen, Felder und Fehler liefert Pinak selbst als OpenAPI 3.1 unter `GET /api/v1/openapi.json`. Diese Seite erklärt die Regeln dahinter.

## Einschalten

Die Schnittstelle ist ausgeschaltet, bis der Administrator sie einschaltet:

1. In der Umgebung `API_V1=true` setzen ([Konfiguration](konfiguration-ausfuehrlich.md#schalter-für-funktionen)).
2. Pinak neu starten.

Sie braucht API-Schlüssel, also auch `REVALIDATE_MINUTES`. Ausgeschaltet antwortet jede Adresse unter `/api/v1` mit `404`; die übrigen Routen für API-Schlüssel, die iPhone-Kurzbefehle und der MCP-Endpunkt bleiben davon unberührt.

## Anmeldung und Rechte

- **Nur mit API-Schlüssel:** jede Anfrage mit `Authorization: Bearer pk_…`. Eine Browser-Sitzung gilt hier nicht (`401`). Einen Schlüssel legt eine Person unter [Mein Konto → API-Schlüssel](../../docs/benutzen/07-konto-und-anbindungen.md) an.
- **Ein Projekt, höchstens Bearbeiter:** Ein Schlüssel sieht nur die Boards seines Projekts, in denen seine Person steht, und hat dort höchstens das Recht eines Bearbeiters. Listen, Labels und Boards gestaltet weiter die Projektleitung in Pinak. Löschen geht nur mit einem Schlüssel, der „Karten löschen“ erlaubt.
- **Gleiche Prüfungen wie überall:** v1 schreibt über dieselben Wege wie die Oberfläche. Verlauf, Benachrichtigungen, Endlisten, Label-Gruppen und Echtzeit verhalten sich deshalb genau gleich; im Verlauf steht die Person des Schlüssels mit dem Namen des Schlüssels.
- **Zwei Arten von Schlüsseln:**
  - Der **Schlüssel einer Person** (unter Mein Konto) gilt, solange er nicht abgelaufen oder widerrufen ist und die Person beim Anmeldedienst zugelassen ist. Pinak prüft das über ihre letzte Anmeldung; meldet sie sich längere Zeit nicht an, sperrt Pinak ihre Schlüssel nach der Gültigkeit des Refresh-Tokens (in Authentik standardmäßig 30 Tage, siehe [Anmeldedienst einrichten](../../docs/betreiben/02-anmeldedienst-und-zugaenge.md)). Gut für eigene Skripte.
  - Der **Schlüssel einer Anbindung** (unter Projekt verwalten → [Anbindungen](../../docs/projekt-leiten/01-projekt-leiten.md)) gehört zu einem Dienstkonto ohne Person. Er gilt nur bis zum Ablauf oder Widerruf, ohne Prüfung beim Anmeldedienst, und nur hier unter `/api/v1`. Die Projektleitung wählt die Boards und die Rolle. **Für die dauerhafte Anbindung anderer Systeme ist das der richtige Weg.** `GET /api/v1/me` meldet dann `user.service: true`.
- **Lebenszeichen:** `GET /api/v1/me` eignet sich, um regelmäßig zu prüfen, ob die Anbindung noch gilt. Es nennt Schlüssel, Person, Projekt und Ablaufdatum und antwortet mit `401`, sobald der Schlüssel nicht mehr gilt.

## Routen

| Methode und Pfad | Zweck |
|---|---|
| `GET /api/v1/me` | Schlüssel, Person, Projekt, Ablauf, Grenze je Minute |
| `GET /api/v1/boards` | Boards des Projekts mit Rolle des Schlüssels |
| `GET /api/v1/boards/{id}` | Board mit Listen, Labels, Label-Gruppen und Personen (ohne Karten) |
| `GET /api/v1/boards/{id}/cards` | Karten eines Boards, blätterbar, mit Filtern `list`, `externalId`, `label`, `member`, `done`, `dueBefore`, `dueAfter`, `updatedSince`, `archived` |
| `GET /api/v1/cards/{id}` | Karte mit Labels, Personen, Checklisten, Anhängen (nur Angaben) und Version |
| `POST /api/v1/cards` | Karte anlegen, auf Wunsch mit Beschreibung, Fälligkeit, Labels, Personen, eigener Kennung (`externalId`) und oben in der Liste |
| `PATCH /api/v1/cards/{id}` | Karte ändern, verschieben, erledigen; Labels und Personen als ganze Menge |
| `DELETE /api/v1/cards/{id}` | Karte in den Papierkorb (nur mit Löschfreigabe) |
| `POST /api/v1/cards/{id}/archive`, `…/unarchive` | archivieren und zurückholen |
| `GET /api/v1/cards/{id}/comments` | Kommentare, neueste zuerst, blätterbar |
| `POST /api/v1/cards/{id}/comments` | Kommentar schreiben (Klartext, Markdown erscheint in Pinak formatiert) |
| `POST /api/v1/boards/{id}/events` | Vorfall melden oder Entwarnung geben (siehe [unten](#vorfälle-melden)) |
| `GET /api/v1/search?q=…` | Karten suchen (Titel, Beschreibung, Kommentare), blätterbar |
| `GET /api/v1/openapi.json` | diese Beschreibung als OpenAPI 3.1 |

Bewusst nicht enthalten sind Listen, Labels und Boards anlegen, Personen aufnehmen, Anhänge hoch- und herunterladen, Zeiterfassung, Verlauf und Benachrichtigungen.

## Format

| Thema | Regel |
|---|---|
| Felder | englisch, camelCase; Kennungen als UUID; leere Werte als `null` |
| Zeiten | ISO 8601. Anfragen dürfen eine Zeitzone tragen (`2026-12-01T10:00:00+01:00`), Antworten stehen immer in UTC (`2026-12-01T09:00:00.000Z`) |
| Beschreibung | Antworten liefern bereinigtes HTML. Beim Schreiben bestimmt `descriptionFormat` die Form: `html` (Standard, bereinigt), `markdown` (wie beim Einfügen in Pinak) oder `text` (Absätze, Zeilenumbrüche, klickbare Links). Ein Verweis auf einen Anhang der Karte hat die Adresse `att:<Id>`, in Kommentaren `[Name](att:<Id>)` |
| Antworten | Anlegen `201` mit dem Objekt und `Location`, Ändern `200` mit dem geänderten Objekt, Löschen `204` |
| Listen | `{ "items": [ … ], "next": "…" }`; `next` als `cursor` der nächsten Anfrage übergeben, `null` heißt letzte Seite. `limit` bis 200 (Suche bis 25) |
| Fehler | `{ "code": "…", "error": "…" }` wie überall in Pinak; `code` ist fest, `error` ein deutscher Text für Menschen. Bei `400 invalid` nennt `issues` jedes abgelehnte Feld (`body.title`, `query.cursor`, `header.Idempotency-Key`) |
| Grenzen | `API_V1_RATE_LIMIT` Anfragen pro Minute und Schlüssel (Standard 120), zusätzlich `RATE_LIMIT` je Adresse; darüber `429` mit `Retry-After` |

Antworten können in späteren Versionen weitere Felder tragen. Programme sollten unbekannte Felder deshalb übergehen.

## Änderungen abholen

`GET /api/v1/boards/{id}/cards` sortiert nach `updatedAt`, die älteste Änderung zuerst. `updatedAt` ändert sich bei jeder Änderung an der Karte selbst und an ihren Labels, Personen, Checklisten und Anhängen. Ein Abgleich merkt sich deshalb nur den Zeitpunkt des letzten Abrufs:

1. `GET /api/v1/boards/{id}/cards?updatedSince=<letzter Abruf>&archived=include` abrufen.
2. Solange `next` nicht `null` ist, mit `cursor=<next>` weiterblättern.
3. Den Zeitpunkt vor Schritt 1 als neuen „letzten Abruf“ merken.

Karten im Papierkorb erscheinen dabei nicht; eine gelöschte Karte antwortet bei `GET /api/v1/cards/{id}` mit `404`.

## Idempotenz: Wiederholen ohne Doppel

Schickt ein System eine Anfrage nach einem Netzfehler erneut, darf daraus keine zweite Karte entstehen. Dafür trägt die Anfrage den Header `Idempotency-Key` mit einem beliebigen eindeutigen Wert (1–200 sichtbare ASCII-Zeichen), zum Beispiel die Kennung des Vorfalls im Ursprungssystem:

```bash
curl -X POST https://pinak.example/api/v1/cards \
  -H "Authorization: Bearer pk_…" -H "Content-Type: application/json" \
  -H "Idempotency-Key: ticket-4711" \
  -d '{"listId":"…","title":"Drucker im 2. Stock","description":"Papierstau, **dringend**","descriptionFormat":"markdown"}'
```

Dieselbe Kennung mit demselben Schlüssel liefert immer dieselbe Karte: beim ersten Mal `201`, danach `200` mit dem Header `Idempotent-Replayed: true` und ohne Änderung an der Karte. Das gilt auch für gleichzeitige Anfragen: Genau eine bekommt `201`, alle anderen `200` mit `Idempotent-Replayed: true` (davor konnten gleichzeitige Anfragen alle `201` melden, angelegt wurde trotzdem nur eine Karte). Liegt die Karte inzwischen im Papierkorb oder in einem anderen Board, antwortet Pinak mit `409 idempotency-used`. Für Kommentare gilt dasselbe.

## Konflikte erkennen

Jede Karte trägt eine `version`, die sich mit Titel oder Beschreibung ändert (auch im Header `ETag` von `GET /api/v1/cards/{id}`). Wer sie bei `PATCH` als `If-Match` mitschickt, überschreibt keine fremde Änderung: Wurden Titel oder Beschreibung inzwischen geändert, antwortet Pinak mit `412 version-mismatch` und nennt die aktuelle `version`. Ändert die Anfrage Titel oder Beschreibung, prüft Pinak beide in einem Schritt mit dem Schreiben; von zwei gleichzeitigen Änderungen mit derselben `version` gelingt so nur eine, auch wenn die eine den Titel und die andere die Beschreibung ändert. Für die übrigen Felder gilt wie in der Oberfläche: Die letzte Änderung zählt.

## Vorfälle melden

`POST /api/v1/boards/{id}/events` nimmt Meldungen von Quellen an, die dasselbe Ereignis immer wieder schicken, zum Beispiel ein Monitoring. Jede Meldung trägt eine eigene Kennung des Vorfalls (`key`, bis 200 Zeichen) und `status` `open` (Vorfall, auch erneut) oder `resolved` (Entwarnung):

```bash
curl -X POST https://pinak.example/api/v1/boards/<Board>/events \
  -H "Authorization: Bearer pk_…" -H "Content-Type: application/json" \
  -d '{"key":"nextcloud-down","status":"open","title":"Nextcloud nicht erreichbar","text":"Timeout nach 30 s","textFormat":"text"}'
```

Die Kennung steht an der Karte als `externalId` und im Kartendialog als kleine Zeile „Kennung von außen: …“. Eine Karte gilt als **offen**, solange sie nicht erledigt, archiviert oder im Papierkorb ist und keine Entwarnung bekommen hat.

| Lage | `open` | `resolved` |
|---|---|---|
| keine offene Karte mit dieser Kennung im Board | neue Karte, `201` mit `action: "created"` | nichts, `200` mit `action: "ignored"` |
| offene Karte vorhanden | keine zweite Karte; Kommentar „Erneut gemeldet“, `200` mit `action: "updated"` | Kommentar „Behoben“, danach je nach `onResolve`, `200` mit `action: "resolved"` |

- **Neue Karte:** Titel aus `title` (sonst die Kennung), Beschreibung aus `text` mit `textFormat` wie bei `descriptionFormat`, dazu wahlweise `labels` und `members`. Sie landet in `listId` oder in der ersten Liste, die keine Endliste ist. Eine Endliste als `listId` lehnt Pinak ab (`400 event-done-list`), weil eine Karte dort sofort erledigt wäre; ein Board ohne passende Liste antwortet mit `409 event-no-list`.
- **Erneut gemeldet:** Damit niemand mit Kommentaren überhäuft wird, schreibt Pinak höchstens einen Kommentar je 30 Minuten und zählt weitere Meldungen darin mit („Erneut gemeldet: 4 Mal zwischen 14:05 und 14:31.“).
- **Entwarnung:** Der Kommentar „Behoben“ nimmt `text` mit auf (HTML ohne Tags). `onResolve` bestimmt, was danach passiert: `comment` (Standard, nur der Kommentar), `done` (erledigt, mit Endliste in die Endliste) oder `archive` (archivieren). In jedem Fall ist der Vorfall damit beendet: Das nächste `open` mit derselben Kennung legt eine neue Karte an, auch wenn die alte offen bleibt (`comment`) oder später wieder geöffnet wird (davor setzte `open` nach `comment` die alte Karte fort).
- **Gleichzeitig:** Meldungen mit derselben Kennung im selben Board verarbeitet Pinak nacheinander; zwei gleichzeitige `open` ergeben eine Karte.
- **Feste Formate:** Tools mit festem Format (zum Beispiel Prometheus Alertmanager) brauchen eine Übersetzung außerhalb von Pinak, etwa mit n8n oder einem kleinen Skript. Ein Beispiel für Uptime Kuma steht unter [Vorfälle aus dem Monitoring](09-vorfaelle-aus-dem-monitoring.md).

Die Kennung lässt sich auch beim Anlegen über `POST /api/v1/cards` als `externalId` setzen; ändern lässt sie sich nicht. Beim Kopieren einer Karte geht sie nicht mit, im Export und beim Wiederherstellen bleibt sie erhalten.

## Beschreibung abrufen und testen

Die OpenAPI-Beschreibung gibt es nur mit Schlüssel. Zum Ausprobieren eignen sich Programme wie Bruno, Postman oder Insomnia:

1. Die Beschreibung laden: `curl -H "Authorization: Bearer pk_…" https://pinak.example/api/v1/openapi.json -o pinak.json`.
2. `pinak.json` im Programm importieren.
3. Den Schlüssel als Bearer-Token eintragen.

Jede Anfrage arbeitet mit echten Daten. Zum Ausprobieren am besten ein eigenes Testprojekt mit einem eigenen Schlüssel verwenden. Ein Swagger-Editor auf einer fremden Website kann Pinak nicht aufrufen (der Browser verhindert Anfragen an eine andere Adresse), und der Schlüssel gehört nicht in fremde Seiten.

## Technik

- Routen und Beschreibung entstehen in `server/routes/v1.ts` aus derselben Tabelle: Die Spezifikation kann keine Route vergessen. Dieselben zod-Schemas prüfen die Eingaben und beschreiben sie.
- Lesen läuft über eigene Abfragen mit denselben Rechten (`board_level`), Schreiben über die bestehenden Routen mit demselben Schlüssel, so wie beim MCP-Endpunkt. Die internen Aufrufe zählen nicht ins Limit je Adresse.
- `cards.updated_at` setzen Trigger in der Datenbank (Karte, Labels, Personen, Checklisten, Anhänge). Ältere Karten tragen als ersten Wert den Zeitpunkt, zu dem die Spalte entstand.
- Vorfälle: `cards.external_id` mit Index, die Bündelung „Erneut gemeldet“ in `event_repeats` (Karte, Kommentar, Zähler). Die Reihenfolge je Board und Kennung hält der Prozess im Speicher (Pinak läuft als ein Prozess).
- Der Smoketest (`dev/smoke.sh`, Abschnitte „Schnittstelle v1“ und „Vorfälle“) prüft jede Route, die Rechte und jede Antwort gegen die ausgelieferte Beschreibung.

## Weiterlesen

- [Schnittstelle der Oberfläche (API)](06-api.md)
- [Vorfälle aus dem Monitoring](09-vorfaelle-aus-dem-monitoring.md): Beispiel Uptime Kuma
- [Mein Konto: API-Schlüssel](../../docs/benutzen/07-konto-und-anbindungen.md)
- [Konfiguration](konfiguration-ausfuehrlich.md)
- [Rechtekonzept](03-rechtekonzept.md)
