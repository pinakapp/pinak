# Schnittstelle der Oberfläche (API)

> **Für:** Entwickler und alle, die Programme anbinden · **Darum geht es:** Routen, Schutz, API-Schlüssel, MCP-Endpunkt, Export und Import, Konflikterkennung (Nachschlagewerk)

**Auf einen Blick**

- Die Oberfläche spricht über eine JSON-Schnittstelle unter `/api` mit dem Server; diese Seite listet die Routen mit Mindeststufe.
- Sie ist **nicht als stabile öffentliche API** zugesichert. Für die dauerhafte Anbindung anderer Systeme gibt es die [Schnittstelle v1](07-schnittstelle-v1.md).
- Angemeldet wird per Sitzungs-Cookie; ein [API-Schlüssel](#api-schlüssel) darf nur eine feste Liste von Karten-Routen.
- Fehler kommen als `{ code, error }`: `code` für Programme, `error` als deutscher Text.
- Der [MCP-Endpunkt](#mcp-endpunkt) für KI-Assistenten ruft intern dieselben Routen auf, ohne eigenen Rechte-Pfad.

> **Hinweis:** Diese Schnittstelle ist für die Oberfläche gebaut und **nicht als stabile öffentliche API** zugesichert. Routen, Felder und Fehlermeldungen können sich zwischen Versionen ändern. Programme benutzen sie mit einer Browser-Sitzung oder für einen Teil der Routen mit einem [API-Schlüssel](#api-schlüssel). Für die dauerhafte Anbindung anderer Systeme gibt es die stabile, beschriebene [Schnittstelle v1](07-schnittstelle-v1.md).

## Grundlagen

| Thema | Regel |
|---|---|
| Authentifizierung | Sitzungs-Cookie (`__Host-pinak_sid`). Ohne gültige Sitzung antwortet jede Route unter `/api` mit `401 {"error":"unauthenticated","code":"unauthenticated","message":"…"}`. |
| Schutz vor Cross-Site-Anfragen | Jede Anfrage außer GET, HEAD und OPTIONS braucht den Header `x-requested-with: pinak`, sonst `403 {"error":"csrf","code":"csrf",…}`. |
| Format | JSON (`content-type: application/json`), Zeiten als ISO-8601 mit Zeitzone (`2026-10-26T08:00:00.000Z`), IDs als UUID |
| Erfolg | Ändernde Routen antworten meist mit `204` ohne Inhalt. Anlegen liefert das neue Objekt. |
| Fehler | `{"code":"lists-locked","error":"Die Listen sind gesperrt. …"}` mit passendem Statuscode. `code` ist fest und für Programme gedacht, `error` ist ein deutscher Text für Menschen (MCP, Skripte, Kurzbefehle); Werte zu Platzhaltern stehen als eigene Felder dabei (zum Beispiel `max`). Die Oberfläche zeigt zum `code` ihren eigenen Text. Alle Codes und Texte stehen in `server/texts.ts`. Bei `400` ohne Details (`invalid`), bei `5xx` nie mit internen Angaben (`internal`), bei `429` `rate-limit`. Die Kennwerte `unauthenticated`, `forbidden`, `csrf` und `conflict` stehen weiter auch in `error`. |
| Konflikt | `409 {"error":"conflict","code":"conflict","field":"title\|description","current":"…"}` bei veralteter Basis (siehe [Konflikte](05-echtzeit-und-offline.md)) |
| Grenzen | Standard 300 Anfragen pro Minute und Adresse (`RATE_LIMIT`), `/auth/*` 20 pro Minute, Vorschläge 120, Uploads und Vorschaubilder 30, Suche (`/api/search`, `/api/boards/:id/search`, `/api/share/cards`) 60 pro Minute. Bei Überschreitung `429`. Ganze Boards (`GET /api/boards/:id` ohne `304`, `/details`), Export und Import-Vorschau laufen nur zu wenigen zugleich (nach dem Arbeitsspeicher, 2 bis 8; Export und Import allein); darüber nach bis zu 5 Sekunden Warten bzw. ab 8 offenen je Person `503 busy` mit `Retry-After`. Auch bei kurz nicht erreichbarer Datenbank `503 busy` (`Retry-After: 5`) statt `500`. Texte mit NUL-Zeichen (`\u0000`) lehnt der Server mit `400 invalid` ab. Abgewiesene Anfragen (`401`/`403`, etwa falscher Schlüssel oder abgelaufene Sitzung) zählen mit, auf Routen mit eigener Grenze ins allgemeine Limit. |
| Größen | Anfrage-Körper höchstens 256 KB, Datei gemäß `UPLOAD_MAX_FILE_MB` (Standard 25 MB) |
| Rechte | Mindeststufe je Route siehe unten und im [Rechtekonzept](03-rechtekonzept.md). Fehlt jeder Zugriff, antwortet der Server mit `404`. |

Stufen: **B** = Betrachter (1), **Bearb.** = Bearbeiter (2), **PL** = Projektleitung (3). Wer das Board sieht, aber eine zu niedrige Stufe hat, bekommt `403`.

## Anmeldung und Allgemeines

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `GET /auth/login` | Anmeldung starten (Weiterleitung zum Anmeldedienst); `?next=` nur `/b/<UUID>` (optional mit `?karte=<UUID>`) oder `/teilen` | öffentlich |
| `GET /auth/callback` | Rückkehr des Anmeldedienstes | öffentlich |
| `POST /teilen` | Nur Rückfall, wenn der Service Worker das Teilen aus einer anderen App nicht angenommen hat: leitet mit 303 auf `/teilen` (der Inhalt wird nicht gelesen), siehe [Teilen aus anderen Apps](05-echtzeit-und-offline.md#teilen-aus-anderen-apps) | öffentlich |
| `GET /healthz` | Bereitschaft: `200 ok`, bei nicht erreichbarer Datenbank `503` | öffentlich |
| `GET /api/version` | Version des Servers | angemeldet |
| `POST /api/client-errors` | Absturz der Oberfläche melden: `area` (`app`, `view`, `card`), `message`, optional `stack`, `component`, `path`, `version`; Pinak kürzt die Werte, entfernt die Query aus `path` und schreibt eine Warnung „Fehler in der Oberfläche“ mit Person und Browser ins Protokoll. Antwort `204`, höchstens 10 je Minute und Adresse. Nicht mit API-Schlüssel | angemeldet |
| `GET /api/me` | Angemeldete Person (unter anderem `id`, `name`, `email`, `defaultBoard`, `canLead`, `isAdmin`, `trashDays`, `historyDays`, `notifications`) | angemeldet |
| `GET /api/notifications?limit=&unread=1` | Eigene [Benachrichtigungen](../../docs/benutzen/06-zusammenarbeiten.md) (mit `NOTIFICATIONS=false` nicht vorhanden): `items` (neueste zuerst, `limit` 1–500, Standard 30) mit `id`, `kind`, `data`, `count`, `at`, `read`, `cardId`, `commentId`, `actorId`, `name`, `color`, `avatar`, `keyName`, `title`, `gone`, `list`, `boardId`, `board`; nur aus Boards, die die Person jetzt sieht (in der Zusammenfassung werden Karten ohne Zugriff ausgeblendet). Dazu `more`, `unread`. Nicht mit API-Schlüssel | angemeldet |
| `GET /api/notifications/count?seen=1&ids=1` | `{ unread }`; `seen=1` = Pinak ist gerade sichtbar offen (dann 90 Sekunden kein Push), `ids=1` liefert dazu die Ids der ungelesenen (höchstens 500) | angemeldet |
| `POST /api/notifications/read` | Gelesen markieren: `ids`, `cardId` (alle zu einer Karte) oder `all: true` | angemeldet |
| `DELETE /api/notifications/:id` | Eigene Benachrichtigung löschen (fremde: wirkungslos) | angemeldet |
| `GET /api/push` | [Push-Mitteilungen](../../docs/benutzen/06-zusammenarbeiten.md) (nur mit `PUSH_VAPID_*`): `devices` (`id`, `tag` = Kennung der Adresse, `browser`, `os`, `createdAt`, `lastOkAt`), `off`, `quiet` (`night`, `from`, `to` in Minuten nach Mitternacht, `weekend`), `gap`, `max`, `maxDevices`. `GET /api/me` nennt dafür `pushKey` (öffentlicher Schlüssel, sonst `null`). Nicht mit API-Schlüssel | angemeldet |
| `POST /api/push/devices` | Push auf diesem Gerät: `endpoint`, `keys` (`p256dh`, `auth`) aus `pushManager.subscribe`, `tz`; nur bekannte Push-Dienste (sonst `400` `push-host`), höchstens 10 Geräte (`409` `push-devices`), gleiche Adresse = dasselbe Gerät, 30 je Minute | angemeldet |
| `DELETE /api/push/devices/:id`, `POST /api/push/forget` | Eigenes Gerät entfernen bzw. dieses Gerät über seine Adresse austragen (`endpoint`, beim Ausschalten und Abmelden) | angemeldet |
| `PUT /api/push/prefs` | `off` (Teilmenge von `mention`, `member`, `due`) und `quiet` | angemeldet |
| `POST /api/push/devices/:id/test` | Testmitteilung an ein eigenes Gerät (ohne Bremsen), `502` `push-failed`, wenn der Dienst sie nicht annimmt; 3 je Minute | angemeldet |
| `POST /api/push/away` | Pinak ist auf diesem Gerät nicht mehr sichtbar (ab jetzt wieder Push) | angemeldet |
| `GET/PUT /api/me/notify-prefs` | Abgeschaltete Anlässe `off` (`mention`, `member`, `comment`, `change`, `due`) | angemeldet |
| `POST /api/logout` | Sitzung beenden, liefert die Adresse für die Abmeldung beim Anmeldedienst | angemeldet |
| `PUT /api/me/default-board` | Standard-Board setzen oder entfernen | angemeldet |
| `PUT /api/me/lang` | Sprache wählen: `{ "lang": "de" }` oder `null` für „Automatisch“; unbekannte Sprache `400`. `GET /api/me` liefert dazu `lang` (Wahl oder `null`) und `defaultLang` (`DEFAULT_LANGUAGE`). Nicht mit API-Schlüssel | angemeldet |
| `GET /api/users/:id/avatar?v=<Prüfsumme>` | [Foto-Avatar](../../docs/betreiben/06-sicherheit-und-datenschutz.md) einer Person (privat 1 Tag gecacht). Sichtbar für die Person selbst, Projektleiter, Administratoren und Personen mit gemeinsamem Projekt, sonst `404`. Nicht mit API-Schlüssel | angemeldet |

`GET /api/me` liefert bei Sitzungen zusätzlich `uploadLimits: { maxFileBytes, maxPerCard }` für die Upload-Anzeige und Dateiauswahl. Bei API-Schlüsseln bleibt die Antwort auf Kennung und Namen beschränkt.

## API-Schlüssel

Schlüssel verwalten geht nur mit Sitzung (ein Schlüssel bekommt hier `403`). Einen Schlüssel benutzt man mit `Authorization: Bearer pk_…`, ohne Cookie und ohne CSRF-Header. Erlaubt sind für Schlüssel nur diese Routen: `GET /api/me`, `/api/boards`, `/api/boards/:id`, `/api/boards/:id/details`, `/api/cards/:id`, `/api/search`, `/api/share/lists`, `/api/share/cards`, `/api/boards/:id/trash`; `POST /api/lists/:id/cards`, `/api/cards/:id/checklists`, `/api/checklists/:id/items`, `/api/cards/:id/attachments` (ohne Vorschaubild, Bilder zeigt Pinak dann aus dem Original), `/api/cards/:id/text`, `/api/cards/:id/comments` (nur schreiben), `/api/cards/:id/restore` (endgültig löschen und leeren bleiben gesperrt); `DELETE /api/checklists/:id` und `/api/items/:id` (ohne Löschfreigabe); `PATCH /api/cards/:id`, `/api/items/:id`; `PUT` und `DELETE /api/cards/:id/labels/:lid` und `/api/cards/:id/members/:uid`; `DELETE /api/cards/:id` nur mit dem Recht „Karten löschen“. Alles andere antwortet mit `403 {"error":"forbidden"}`, ein ungültiger, abgelaufener, widerrufener oder gesperrter Schlüssel mit `401`.

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `GET /api/keys` | Eigene Schlüssel (ohne Klartext) mit Status, `revokedAt` und `hideAt` (Datum, ab dem ein ungültiger Schlüssel nicht mehr in der Liste steht), dazu `enabled`, `locked`, `checkMinutes`, `graceMinutes`, `revokedDays` (`KEY_REVOKED_DAYS`); seit länger als `KEY_REVOKED_DAYS` ungültige fehlen | angemeldet |
| `POST /api/keys` | Schlüssel erstellen (`name`, `projectId`, `days` 1 bis 365 oder `null` = unbegrenzt (`expiresAt` ist dann `null`), Standard 90, `canDelete`); die Antwort enthält den Schlüssel **einmalig** als `key`. Höchstens 20 aktive, nur für Projekte, die die Person leitet oder in deren Boards sie ist. `409`, wenn `REVALIDATE_MINUTES` fehlt | angemeldet |
| `DELETE /api/keys/:id` | Eigenen Schlüssel widerrufen | angemeldet |

## Verbundene Apps

Nur mit `WIKI_URL`, sonst `404`. Ablauf und Sicherheit: [Anmeldung und Sitzungen](04-anmeldung-und-sitzungen.md#verbundene-apps).

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `GET /oauth/authorize` | Zustimmung (HTML); ohne Sitzung zur Anmeldung | Person im Browser |
| `POST /oauth/authorize` | Entscheidung (Formular): Code oder `access_denied` an das Wiki | Person im Browser |
| `POST /oauth/token` | `authorization_code` oder `refresh_token` gegen Schlüssel (Formular, Antwort JSON nach RFC 6749) | App-Anmeldung |
| `GET /api/apps` | Eigene Verbindungen: `id`, `client`, `url`, `createdAt`, `lastUsedAt` | angemeldet |
| `DELETE /api/apps/:id` | Eigene Verbindung trennen | angemeldet |
| `PUT /api/apps/key` | Schlüssel `dk_…` des Wikis für diese Person hinterlegen (`{ key }`), `204` | Zugangsschlüssel `pa_…` |
| `POST /api/apps/refs/:ref` | Erwähnungen der Seite `ref` (Kennung der Seite im Wiki, Buchstaben und Ziffern) melden: `{ cards: [Id …] }` (höchstens 100); Antwort `{ linked }` = erwähnte Karten (nur solche, die die Person sieht, ab Betrachter, auch archivierte). 600 Aufrufe je Minute und Verbindung | Zugangsschlüssel mit `cards:link` |
| `PUT /oauth/refs/:ref` | Aufräumen: `{ keep: [Id …] }` (höchstens 1.000); alle übrigen Erwähnungen dieser Seite entfallen, leer = Seite gelöscht. `204` | App-Anmeldung (Basic) |
| `GET /api/cards/:id/refs` | Erwähnungen für den Kartendialog: `titles` (`ok`, `notConnected`, `unavailable`), `refs` mit `ref`, `url` (`<WIKI_URL>/p/<ref>`), `visible`, `title`, `space` | ab Betrachter; nur Sitzung |
| `GET /api/cards/:id/preview` | Vorschau einer Karte: `id`, `title`, `url`, `board {id, name}`, `list {id, name, done}`, `due`, `done`, `archived`, `state` (`done`, `overdue`, `soon` oder `null`), `members` (Namen), `people` (`name`, `key` = HMAC-SHA256 der E-Mail-Adresse mit dem App-Geheimnis oder `null`), `labels` (`name`, `color`); ohne Beschreibung, Kommentare, Anhänge, Zeiten. 600 Aufrufe je Minute und Verbindung | ab Betrachter; Sitzung oder Zugangsschlüssel `pa_…` |

## Anbindungen (Dienstkonten)

Nur mit Sitzung und nur für die wirksame Projektleitung des Projekts (nicht für API-Schlüssel). Die Schlüssel der Anbindungen gelten nur an der [Schnittstelle v1](07-schnittstelle-v1.md). Anlegen und Schlüssel erzeugen antworten mit `409 services-off`, solange `API_V1` aus ist.

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `GET /api/projects/:id/services` | Anbindungen des Projekts mit Boards (Rolle) und Schlüssel (`prefix`, `expiresAt`, `canDelete`, `lastUsedAt`, `expired`), dazu `enabled` (`API_V1`) und `max` (10) | PL |
| `POST /api/projects/:id/services` | Anbindung anlegen: `name` (1–60, im Projekt eindeutig, sonst `409 service-name-taken`), `boards: [{ boardId, role: viewer \| editor }]` (Boards anderer Projekte werden übergangen); höchstens 10, sonst `400 max-services` | PL |
| `PATCH /api/services/:id` | `name` und/oder `boards` (ersetzt die Menge; wegfallende Boards wie beim Entfernen einer Person) | PL |
| `POST /api/services/:id/key` | Schlüssel erzeugen: `days` 1–365 oder `null` (unbegrenzt), Standard 365, `canDelete` (Standard `false`); widerruft den bisherigen, die Antwort enthält den Schlüssel **einmalig** als `key` | PL |
| `DELETE /api/services/:id/key` | Schlüssel widerrufen | PL |
| `DELETE /api/services/:id` | Anbindung entfernen: Schlüssel widerrufen, aus allen Boards nehmen; der Eintrag bleibt für Verlauf und Kommentare | PL |

Dienstkonten stehen in `GET /api/boards/:id` unter `members` mit `service: true`, ebenso an Kommentaren und Benachrichtigungen (`service`). Aufnehmen, Rolle ändern und Entfernen über die Routen für Personen antworten mit `400 service-managed`, Zuordnen an Karten mit `400 service-not-assignable`. Im [Export](#projekt-exportieren) stehen sie unter `people` mit `service: true`; beim Wiederherstellen entstehen sie neu im neuen Projekt, ohne Schlüssel. 14 und 3 Tage vor dem Ablauf eines Schlüssels bekommen die Leitungen eine Benachrichtigung `service_key` (ohne Karte, ohne Push).

## Kalender-Abo

Die Routen gibt es nur mit `CALENDAR_FEEDS=true` (sonst `404`, auch für `/kalender/…`; `GET /api/me` meldet den Stand als `calendarFeeds`). Abos verwalten geht nur mit Sitzung (ein API-Schlüssel bekommt `403`). Sie sind aus, solange `REVALIDATE_MINUTES` fehlt.

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `GET /api/calendar-feeds` | Eigene Abos (ohne Adresse) mit Umfang (`projectId`/`projectName` oder `boardId`/`boardName`, `boardName` fehlt bei gelöschtem Board), `allDay`, `status` (`active`, `expired`, `revoked`), `lastUsedAt`, `lastAgent` (App aus dem User-Agent, zum Beispiel „iOS-Kalender“), `emptyUntil` (Ende des leeren Kalenders), dazu `enabled`, `locked`, `revokedDays` | angemeldet |
| `POST /api/calendar-feeds` | Abo anlegen (`name` 1 bis 60 Zeichen, `projectId` oder `null` = alle Projekte, `boardId` (ein Board mit Zugriff, sonst `404`; geht vor `projectId`) und `allDay` (Standard `false`), `onlyMine` Standard `true`, `months` `3`, `6`, `12` (Standard) oder `null` = unbegrenzt); die Antwort enthält die Adresse **einmalig** als `url`. Höchstens 10 aktive, Projekt nur, wenn die Person es leitet oder in einem seiner Boards ist. `409` ohne `REVALIDATE_MINUTES` | angemeldet |
| `POST /api/calendar-feeds/:id/rotate` | Neue Adresse: widerruft das Abo und legt in derselben Anweisung ein neues mit denselben Einstellungen und demselben Ablauf an; Antwort mit `url`. `404` für fremde, widerrufene oder abgelaufene Abos | angemeldet |
| `PATCH /api/calendar-feeds/:id` | `{ "allDay": true/false }` ohne neue Adresse umstellen; `404` für fremde, widerrufene oder abgelaufene Abos | angemeldet |
| `DELETE /api/calendar-feeds/:id` | Eigenes Abo widerrufen | angemeldet |
| `GET /kalender/<ck_…>.ics` | Die Kalender-Datei (iCalendar, `server/ics.ts`) | nur die geheime Adresse |

**Abruf:** `/kalender/…` liegt außerhalb von `/api` und prüft selbst (wie `/mcp`): Hash der Adresse nachschlagen, Gruppenprüfung wie bei API-Schlüsseln (fail-closed), dann die offenen Karten mit Fälligkeit von vor 30 Tagen bis in einem Jahr aus den Boards mit `board_level` ≥ 1 (Vorauswahl `VISIBLE`), höchstens 1.000. Je Karte ein `VEVENT` mit `UID` = Karten-Id, 15 Minuten ab der Fälligkeit (UTC), `SUMMARY` Titel, `LOCATION` „Board · Liste“, `DESCRIPTION` Projekt, Board, Liste, Labels, Personen, Checkliste und Link, `URL` auf `/b/<Board>?karte=<Karte>`, `TRANSP:TRANSPARENT`, ohne `VALARM`. Antwort `text/calendar; charset=utf-8`, `Cache-Control: private, no-cache`, `ETag` (ohne `DTSTAMP` gebildet, unverändert = `304`). Unbekannt, falsch geformt, gesperrt oder nach `CALENDAR_REVOKED_DAYS`: `404` ohne Unterschied. Widerrufen oder abgelaufen innerhalb der Frist: `200` mit einem ganztägigen Hinweis-Termin. Mehr als 60 Abrufe je Abo und Stunde: `429` mit `Retry-After`. Das Protokoll kürzt den Pfad auf `/kalender/…`, auch in kodierter Form. Ein stündliches Aufräumen löscht Abos nach der Frist.

## MCP-Endpunkt

`POST /mcp` ist ein MCP-Server (Streamable HTTP, **zustandslos**: nur POST mit JSON, keine Sitzungen, kein Ereignisstrom; `GET` und `DELETE` antworten `405`). Er liegt in `server/mcp.ts` und ist selbst gebaut (JSON-RPC 2.0 mit `initialize`, `ping`, `tools/list`, `tools/call`; Stapel bis 20 Nachrichten), ohne das MCP-SDK, damit keine schweren Abhängigkeiten dazukommen.

- **Abschalten:** `MCP=false` registriert die Route nicht; `/mcp` antwortet dann schlicht `404` (auch `/mcp/`, nie `index.html`). API-Schlüssel und `KEY_ROUTES` bleiben unverändert.
- **Anmeldung:** nur `Authorization: Bearer pk_…`, nie Cookies. Ohne passenden Schlüssel `401`. Ein `Origin`-Header, der nicht die eigene Adresse ist, ergibt `403` (Schutz vor DNS-Rebinding).
- **Rechte:** Die Werkzeuge rufen intern die REST-API auf (`app.inject`, mit demselben Header und der echten Client-Adresse). Damit gelten Schlüsselprüfung, Gruppenprüfung, Allowlist (`KEY_ROUTES`), Projekt-Scope, Stufe Bearbeiter und die Freigabe zum Löschen unverändert. Es gibt keinen zweiten Rechte-Pfad. Fehler der API werden zu Werkzeugfehlern (`isError`) mit deutschem Text; ein `401` im Innern ergibt auch hier `401`.
- **Neue Werkzeuge** brauchen eine Route in `KEY_ROUTES`. Ein Werkzeug ohne freigegebene Route scheitert mit einem Werkzeugfehler.
- **Rate-Limit:** Jeder POST an `/mcp` zählt einmal in das Limit je IP (`RATE_LIMIT`). Zusätzlich gilt je **Person** (über alle ihre Schlüssel) `MCP_RATE_LIMIT` Werkzeugaufrufe pro Minute (Standard 120); `initialize`, `ping` und `tools/list` zählen nicht. Ein Werkzeug zählt einmal, egal wie viele interne API-Aufrufe es braucht. Die Nachrichten eines Stapels laufen der Reihe nach und die Werkzeuge einer Person nie gleichzeitig, auch nicht aus mehreren gleichzeitigen Anfragen (sie warten aufeinander): Ein Werkzeug wie `set_card_labels` kann bis zu 100 interne Aufrufe brauchen, parallel belegte eine Person sonst die Datenbank für alle; diese internen Aufrufe tragen ein Kennzeichen, das bei jedem Start zufällig erzeugt wird, und zählen nicht ins Limit je IP (ein Header von außen kennt es nicht). Ist die Grenze beim Eintreffen schon ausgeschöpft, antwortet der Endpunkt mit `429`, `Retry-After` und einem JSON-RPC-Fehler; wird sie erst innerhalb eines Stapels erreicht, liefern die übrigen Werkzeuge einen Werkzeugfehler „Zu viele Werkzeugaufrufe (höchstens … pro Minute), bitte in … s erneut versuchen.“. Ein unbekannter, widerrufener oder abgelaufener Schlüssel wird schon vor dem Zählen mit `401` abgewiesen. Die Zähler liegen im Arbeitsspeicher (wie das Limit je IP).
- **Werkzeuge:** siehe [API-Schlüssel](../../docs/benutzen/07-konto-und-anbindungen.md).
- **Dateien anhängen:** `add_attachment` nimmt `name` und den Inhalt als `text` (UTF-8) oder `base64` und schickt ihn als `multipart/form-data` an `POST /api/cards/:id/attachments`, die Route der Oberfläche. Rechte, `UPLOAD_MAX_FILE_MB`, `UPLOAD_MAX_PER_CARD`, `UPLOAD_QUOTA_GB`, `UPLOAD_MIN_FREE_MB`, Verlauf und `notify` gelten damit unverändert. Über MCP zusätzlich höchstens 25 MB je Datei (`MCP_FILE_MAX`): Der Inhalt kommt base64 im JSON und liegt mehrfach im Arbeitsspeicher. Deshalb nimmt `/mcp` Anfragen bis etwa 34 MB an. Ohne `mime` gilt der Typ nach der Endung, sonst `application/octet-stream`. Auch `409`-Antworten mit eigenem Code (etwa `archived`, `quota`) und `507 disk` zu Werkzeugfehlern mit ihrem Text; `404` an einer lesbaren Karte meldet `add_attachment` als „nur Betrachter“. **Prüfsumme:** Optional `size` (Bytes) und `sha256` (64 Hex-Zeichen, Groß- und Kleinschreibung egal); weicht die dekodierte Datei ab, endet das Werkzeug mit einem Fehler, der beide Werte nennt, und ruft die Upload-Route nicht auf. Die Antwort nennt immer `id`, `name`, `size` und `sha256` der gespeicherten Datei. Grund: In langem base64 kann ein Zeichen verloren gehen; ein falsches Zeichen ergibt oft trotzdem gültiges base64 und sonst eine still beschädigte Datei.
- **Upload-Link:** Große Dateien eignen sich nicht als base64 im Werkzeugaufruf. `create_upload_link` (`cardId`, `name`, `size`, `sha256` Pflicht, `mime` optional) ruft `POST /api/cards/:id/upload-links` und liefert `url`, `command` (`curl -sS --fail-with-body -T DATEI '<url>'`), `expiresAt`, `tries`. Der MCP-Client schickt die Datei dann selbst per `PUT /api/uploads/:token`; die Bytes stehen nicht im Werkzeugaufruf. Die Links liegen im Arbeitsspeicher (`server/upload-links.ts`, nach einem Neustart weg): Token `pu_` + 43 Zeichen, gespeichert nur als Hash, gebunden an Schlüssel, Karte, Name, Typ, Größe und sha256, 15 Minuten, höchstens 3 Versuche (nur solche, deren `Content-Length` passt), höchstens 5 offene je Schlüssel (`409 upload-links`; ein Link mit laufender Übertragung zählt mit, auch abgelaufen). Eine Übertragung dauert höchstens 15 Minuten und höchstens 60 Sekunden ohne Daten (sonst wird die Verbindung getrennt), in der Instanz laufen höchstens 20 gleichzeitig (`503 uploads-full`, `Retry-After`). `curl --fail-with-body` endet bei einer Ablehnung mit einem Fehlercode und zeigt die Meldung. Die Route zum Anlegen nimmt nur interne Aufrufe aus MCP mit Schlüssel an (Sitzung, Schlüssel von außen und v1: `403`) und prüft vorab Rechte, archiviert, `UPLOAD_MAX_FILE_MB`, Anzahl je Karte und Kontingent. Die 25 MB von `add_attachment` gelten hier nicht: Die Datei wird gestreamt. Den Upload beschreibt die Tabelle unter [Anhänge](#anhänge).
- **Markdown:** `create_card` und `update_card` wandeln die Beschreibung mit `format: "markdown"` vor dem internen `PATCH` in HTML um, mit derselben Funktion wie die Oberfläche beim Einfügen (`markdownToHtml` aus `web/src/pasteMarkdown.ts`, `marked`); danach bereinigt `clean()` wie immer. Die REST-API selbst nimmt weiter nur HTML. `base.description` bleibt das gespeicherte HTML.
- **Verweise auf Anhänge:** Beschreibung und Kommentar verweisen auf einen Anhang mit der Adresse `att:<Id>`: in HTML `<a href="att:<Id>">Name</a>`, in Markdown (Kommentare, `format: "markdown"`) `[Name](att:<Id>)`. Die Id liefern `add_attachment`, `create_upload_link` (Antwort von `curl`) und `get_card`. `clean()` lässt das Schema `att` nur mit einer UUID zu, sonst entfällt die Adresse und der Text bleibt.

## Projekte

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `GET /api/projects` | Projekte der Person (Leitung, auch ruhend, oder Eintrag in einem Board; Administratoren: alle) mit `myRole` (`lead`, `member`, `null`), `timeTracking`, `lead` (wirksam), `memberCount`, `boardCount`, `leads` (wirksame), `orphaned`, `canCreateBoards`; für wirksame Leitung und Administratoren zusätzlich `storage` (`used`, `quota` in Byte, `quota` 0 = keine Grenze, `free` = kleinerer Wert aus Rest des Kontingents und Platz auf dem Datenträger abzüglich `UPLOAD_MIN_FREE_MB`, `null` = unbegrenzt, `diskLow` = Datenträger knapper als das Kontingent bzw. ohne Kontingent unter 1 GB) | angemeldet |
| `POST /api/projects` | Projekt anlegen; die Person leitet es | Gruppe der Projektleiter |
| `GET /api/projects/:id` | Projekt mit `timeTracking`, `runningTimers` (laufende Timer, nur für die Leitung, sonst 0), `exportBytes` (Größe der Dateien für den Export, nur für die Leitung, sonst `null`), `leads` (`active` = in der Gruppe), `boards` (Leitung und Administrator: alle, sonst die eigenen), `people` (wer in welchem Board ist; nur Leitung und Administrator, sonst leer), `orphaned` | wer dazugehört, Administrator |
| `PATCH /api/projects/:id` | `name`, `timeTracking` und/oder `reportPeople` (Zeitauswertung nach Personen); Ausschalten der Zeiterfassung beendet laufende Timer des Projekts in derselben Transaktion | PL |
| `DELETE /api/projects/:id` | Projekt löschen (nur ohne Boards, sonst `409`) | PL |
| `GET /api/projects/:id/export/check` | Ob ein Export jetzt möglich ist: `204`, sonst `409 export-running` (einer läuft schon) oder `429 export-limit` (5 je Stunde und Person) | PL |
| `GET /api/projects/:id/export?attachments=0\|1&history=0\|1` | ZIP des Projekts (siehe unten); Standard mit Anhängen, ohne Verlauf; nicht mit API-Schlüssel | PL |
| `GET /api/projects/:id/lead-suggestions?q=` | Personen der Gruppe der Projektleiter, die das Projekt noch nicht leiten | PL, Administrator bei verwaistem Projekt |
| `POST /api/projects/:id/leads` | Leitung ernennen (`userId` oder `email`); ohne Gruppe der Projektleiter `409 not-lead-group` | PL, Administrator bei verwaistem Projekt |
| `DELETE /api/projects/:id/leads/:uid` | Leitung entziehen oder selbst abgeben; die letzte wirksame Leitung nicht (`400`) | PL, oder selbst |
| `DELETE /api/projects/:id/people/:uid` | Aus allen Boards des Projekts nehmen (Zuordnungen und laufende Timer enden); `404`, wenn die Person in keinem Board ist | PL, oder selbst |

### Projekt exportieren

Die ZIP-Datei entsteht beim Senden, ohne Zwischendatei, mit ZIP64 für große Projekte. Die Daten stammen aus einem einheitlichen Stand (eine Transaktion `REPEATABLE READ`), die Dateien werden danach gelesen; fehlt eine, steht sie in `LIESMICH.txt`. Jeder Export steht im Protokoll (`Projekt exportiert` bzw. `Projekt-Export abgebrochen` mit Größe und Dauer).

| Datei | Inhalt |
|---|---|
| `LIESMICH.txt` | Stand, Optionen, fehlende Dateien |
| `projekt.json` | `format: "pinak-export"`, `version: 2` (`EXPORT_FORMAT`; Format 1 wird weiter gelesen), `app`, `exportedAt`, `exportedBy`, `options`, `people` (`id`, `name`, `email`), `project` (`name`, `timeTracking`, `reportPeople`, `leads`), `boards` → `lists` → `cards` |
| `uebersicht.html` | Lesbare Fassung ohne Skripte (eigene CSP) |
| `anhaenge/<id>/<Name>`, `hintergruende/<Board>.<Endung>` | Dateien; Namen bereinigt (keine Pfadtrenner, Steuerzeichen, führenden Punkte) |

Eine Karte in `projekt.json` hat `id`, `title`, `descriptionHtml`, `descriptionText`, `pos`, `due`, `dueDone`, `doneAt`, `createdAt`, `archivedAt`, `archivedBy`, `archivedAuto`, `externalId` (Kennung aus einem anderen System über die [Schnittstelle v1](07-schnittstelle-v1.md#vorfälle-melden) oder `null`; fehlt in älteren Exporten), `eventResolvedAt` (Zeitpunkt der Entwarnung eines Vorfalls oder `null`; fehlt in älteren Exporten), `labels` (Kennungen der Labels des Boards), `members`, `checklists` (mit `items`), `attachments` (`id`, `name`, `mime`, `size`, `onCard`, `uploadedBy`, `file` oder `null`; Verweise `att:<Id>` in `descriptionHtml` und Kommentaren nennen diese `id`; beim Wiederherstellen bekommen sie die neuen Kennungen, die Übersicht `uebersicht.html` zeigt auf die Datei im ZIP), `comments` (ohne gelöschte), `timeEntries` (alle Personen), `repeat` (Regel einer wiederkehrenden Karte wie bei `PUT …/repeat` oder `null`; beim Wiederherstellen ruht sie) und mit `history=1` `history` (`user`, `viaKey`, `at`, `kind`, `cause`, `data`). Boards tragen Aussehen, `listsLocked`, `archiveDays`, `dueSoonHours` (fehlt in älteren Exporten = Standard), `members`, `labelGroups`, `labels` und `background`. Listen haben `id`, `name`, `pos`, `done` und seit Format 2 `deleted`: `true` bei einer gelöschten Liste, die noch archivierte Karten hält; sie bringt nur diese Karten mit und wird beim Wiederherstellen wieder als gelöschte Liste angelegt (Format 1 ohne das Feld gilt als `false`). Kennungen bleiben erhalten, Zeiten in UTC. Nicht enthalten: Papierkorb (Karten und Listen), Benachrichtigungen, Beobachten, persönliche Ansicht und Hintergründe, Schlüssel und Abos.

### Projekt aus Export wiederherstellen

`server/import.ts`, Routen in `server/routes/imports.ts`. Legt aus einer ZIP-Datei von „Projekt exportieren“ immer ein **neues** Projekt an, mit neuen Kennungen für alles. Nur mit Sitzung (nicht für API-Schlüssel), nur Personen aus der Gruppe der Projektleiter; sie leiten das neue Projekt, dazu die Leitungen aus dem Export, soweit es sie gibt.

| Methode und Pfad | Zweck |
|---|---|
| `POST /api/imports` | ZIP hochladen (multipart, höchstens `IMPORT_MAX_GB`, 20 je Stunde und Adresse) und prüfen; Antwort ist die Vorschau mit `id`, Zahlen (`boards`, `cards`, `archived`, `comments`, `attachments`, `bytes`, `times`, `history`), `people` (aufgenommen, mit `role` und `boards`), `unknown`, `skipped` (`files`, `times`, `running`) und `problems` (Ablehnungen mit `code`, sperren das Wiederherstellen). Ungültige Datei `400` mit `import-format`, `import-version`, `import-invalid` oder `import-json-size`; Upload im Browser abgeschaltet `403 import-off` |
| `POST /api/imports/:id/run` | Wiederherstellen starten (`name`), Antwort `202`; eine Wiederherstellung zur Zeit (`409 import-running`), Vorschau weg oder schon verwendet `404 import-gone` |
| `GET /api/imports/:id` | Stand: `state` = `running`, `done` (mit `projectId`, `boardId`) oder `failed` (mit `error`) |
| `DELETE /api/imports/:id` | Vorschau verwerfen (Datei löschen) |

Ablauf im Server: ZIP mit `yauzl` lesen (ZIP64; Einträge mit `..` oder absolutem Pfad lehnt es ab), `projekt.json` mit Größengrenze lesen (ein Siebtel der Heap-Grenze, höchstens 128 MB, sonst `import-json-size`; vor `JSON.parse` höchstens ein Objekt oder eine Liste je 256 Byte Heap, sonst `import-json-complex`) und mit zod prüfen (Formatversion bis `EXPORT_FORMAT`), Personen über die Kennung, sonst über eine eindeutige E-Mail zuordnen, Grenzen prüfen. Ein Upload je Person zur Zeit (ein zweiter gleichzeitig: `409 import-running`); der Platz der Datei zählt während des Hochladens zur Reserve `UPLOAD_MIN_FREE_MB`. Danach die Dateien unter neuen Namen nach `UPLOAD_DIR` entpacken und alles in **einer** Transaktion schreiben (stapelweise über `json_to_recordset`); bei einem Fehler bleibt nichts zurück. Beschreibungen laufen durch `clean()`; zuordnen und erwähnen nur Personen mit Zugriff aufs Board (nach der Zuordnung über Kennung bzw. E-Mail); aus einer „nur eins“-Gruppe nur das erste Label (Position, Name); Zeiten unbekannter Personen und laufende Timer entfallen. Verlauf aus dem Export (innerhalb `CARD_HISTORY_DAYS`) und je Karte ein Eintrag `imported`; keine Benachrichtigungen. 20.000 Karten mit Verlauf: rund 20 Sekunden.

Befehl im Container für Administratoren: `node dist/import.js <Datei | -> --lead <E-Mail> [--name …] [--yes]` (siehe [Updates und Sicherung](../../docs/betreiben/04-updates-und-sicherung.md)).

## Boards und Mitglieder

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `GET /api/boards` | Boards der Person mit Projekt und Rolle (`viewer`, `editor`, `lead`) | angemeldet |
| `POST /api/boards` | Board anlegen (`name`, `projectId`), höchstens 100 je Projekt | PL des Projekts |
| `GET /api/boards/:id` | Board mit Listen (mit `archived` = Karten der Liste im Archiv), Karten (ohne archivierte), `archived` (Karten des Boards im Archiv, auch aus gelöschten Listen), Labels (mit `groupId`, nach Gruppe sortiert; `uses` zählt archivierte Karten mit, `archived` davon im Archiv), `labelGroups`, Mitgliedern (Einträge des Boards und die wirksame Projektleitung mit Rolle `lead`; `email` nur für die Projektleitung), `role`, `lead`, `timeTracking` (aus: Karten mit `timeSec` 0 und ohne `running`) und `dueSoon` (`hours` = wirksame Stunden vor der Fälligkeit für „bald fällig“, eigener Wert `board.dueSoonHours` oder `DUE_SOON_HOURS`; `standard` = `DUE_SOON_HOURS`). Mit `ETag`; `If-None-Match` mit dem aktuellen Wert ergibt `304` (siehe [Echtzeit](05-echtzeit-und-offline.md#echtzeit-aktualisierung-sse)) | B |
| `GET /api/boards/:id/details` | Alle Karten-Details des Boards (für die Offline-Vorladung) | B |
| `PATCH /api/boards/:id` | Name, Icon, Farben, Sperre, `archiveDays`, `dueSoonHours` (0–720 Stunden vor der Fälligkeit für „bald fällig“, `0` = nie, `null` = Standard) | PL |
| `DELETE /api/boards/:id` | Board löschen | PL |
| `PUT /api/boards/:id/prefs` | Persönliche Ansicht: `listWidth`, `bg`, `cardBg`, `scroll` (nur die gesendeten Felder; Farbschlüssel, `none` = Standard, `null` = Vorgabe des Boards; `scroll` = `board` für einen gemeinsamen Scrollbereich, `list` oder `null` = jede Liste einzeln) | B |
| `POST /api/boards/:id/background?for=board\|me` | Hintergrundbild hochladen (multipart, WebP oder JPEG bis 4 MB; der Browser verkleinert vorher). `board` = Vorgabe für alle, `me` = nur für mich; ersetzt das bisherige und wählt es (`bg = 'image'`). Zählt zum Speicher des Projekts (409), 10 je Minute | `board`: Projektleitung, `me`: ab Betrachter |
| `DELETE /api/boards/:id/background?for=board\|me` | Hintergrundbild entfernen, die Wahl `image` fällt auf die Vorgabe zurück | wie oben |
| `GET /api/backgrounds/:id` | Bild ausliefern (inline, Sandbox, lange cachebar). `GET /api/boards/:id` nennt die Ids in `board.bgImage` und `prefs.bgImage` | Bild des Boards: ab Betrachter; eigenes Bild: nur die Person |
| `PUT /api/lists/:id/prefs` | Sortierung einer Liste nur für mich: `sort` = `due_asc`, `due_desc` oder `null` (eigene Reihenfolge). `GET /api/boards/:id` liefert sie in `prefs.listSort` (Liste → Sortierung) | ab Betrachter |
| `GET /api/boards/:id/events` | Echtzeit-Meldungen (SSE) | B |
| `POST /api/boards/:id/members` | Person aufnehmen (`userId` oder `email`, `role` = `editor` oder `viewer`); die Projektleitung selbst nicht (`409 is-lead`) | PL |
| `GET /api/boards/:id/member-suggestions?q=` | Alle bekannten Personen, die noch nicht im Board sind (ohne Projektleitung); `inProject` = schon in einem anderen Board des Projekts, diese zuerst | PL |
| `PATCH /api/boards/:id/members/:uid` | Rolle ändern (`editor`, `viewer`) | PL |
| `DELETE /api/boards/:id/members/:uid` | Person entfernen (sich selbst darf jedes Mitglied); Zuordnungen und laufender Timer im Board enden | PL, oder selbst |

## Listen, Karten, Inhalte

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `POST /api/boards/:id/lists` | Liste anlegen (nicht bei gesperrten Listen) | PL |
| `PATCH /api/lists/:id` | Name, Position, `done` (Endliste; Einschalten hakt die Karten der Liste ab); nicht bei gesperrten Listen | PL |
| `DELETE /api/lists/:id` | Liste löschen; ihre Karten kommen in den Papierkorb, die Liste bleibt unsichtbar (`deleted_at`), bis keine Karte mehr auf sie zeigt (ohne Karten gleich ganz weg); nicht bei gesperrten Listen | PL |
| `POST /api/lists/:id/cards` | Karte anlegen (in einer Endliste gleich erledigt): `title` oder `text` (Klartext bis 20.000 Zeichen: erste Zeile wird Titel, über 120 Zeichen gekürzt mit „…“ und dann ganz in die Beschreibung, sonst der Rest als Beschreibung; mit `title` und `text` wird `text` die Beschreibung). `top: true` legt sie oben statt unten in der Liste an. Liefert die Karte mit `id` | Bearb. |
| `GET /api/share/lists` | Auswahl für den [iPhone-Kurzbefehl](../../docs/benutzen/06-zusammenarbeiten.md): Wörterbuch „Board › Liste“ → Listen-Id, nur Boards ab Bearbeiter (bei Schlüsseln im Projekt des Schlüssels) | angemeldet |
| `GET /api/share/cards?q=` | Wie oben für Karten: „Titel · Board › Liste“ → Karten-Id, Suche in Titel, Beschreibung und Kommentaren (alle Wörter), ohne `q` die neuesten, höchstens 25. Gleiche Anzeigen bekommen „(2)“ usw. | angemeldet |
| `GET /api/cards/:id` | Karte mit Beschreibung, Checklisten, Anhängen, Zeiten und `comments` (alle, neueste zuerst: `id`, `userId`, `name`, `color`, `avatar`, `body`, `createdAt`, `editedAt`) | B |
| `GET /api/search?q=…&boardId=…` | Karten suchen: alle Wörter (höchstens 10) müssen in Titel, Beschreibung oder einem Kommentar der Karte vorkommen (ohne HTML, Groß-/Kleinschreibung egal, `%` und `_` sind keine Platzhalter); ohne `boardId` in allen Boards der Person, mit Schlüssel nur im Projekt des Schlüssels; je Aufruf höchstens 25 Treffer (`limit` 1–26, Standard 25, und `offset` 0–475 zum Blättern, Reihenfolge Board, Liste, Position) mit `id`, `title`, `board`, `boardId`, `list`, `excerpt`, dazu `inComment: true`, wenn mindestens ein Wort nur in einem Kommentar steht. Außerdem `project` und `projectId` sowie `snippet`: etwa 160 Zeichen um die Fundstelle (mit „…“, wo der Text weitergeht), bei `inComment` aus dem neuesten passenden Kommentar mit `commentBy` (Name des Verfassers), fehlt bei Treffern nur im Titel. Auch archivierte Karten (nach den übrigen, mit `archived: true`); `archived=exclude` lässt sie weg (Teilen-Dialog), `archived=only` sucht nur im Archiv. Board ohne Zugriff: `404`. Genutzt vom MCP-Werkzeug `search_cards` | B |
| `POST /api/cards/:id/text` | Klartext (`text`, höchstens 20.000 Zeichen) ans Ende der Beschreibung anhängen; Pinak macht daraus Absätze (Leerzeile), Zeilenumbrüche und klickbare Links und bereinigt wie jede Beschreibung. Mit `format: "markdown"` (Standard `"text"`) wird `text` wie beim Einfügen von Markdown umgewandelt; bleibt nach dem Bereinigen nichts übrig, `400 text-missing`. Anhängen in einer Anweisung, ohne `base` und ohne `409`; `400`, wenn die Beschreibung 100.000 Zeichen überschritte. Für Skripte und den [iPhone-Kurzbefehl](../../docs/benutzen/06-zusammenarbeiten.md) | Bearb. |
| `PATCH /api/cards/:id` | Titel, Beschreibung, Liste, Position, Fälligkeit, Erledigt (`dueDone`); optional `base` für die Konflikterkennung. Mit Endliste im Board setzt eine Verschiebung `dueDone` nach der Zielliste, und `dueDone` allein verschiebt die Karte (siehe unten) | Bearb. |
| `DELETE /api/cards/:id` | Karte in den Papierkorb legen (`deleted_at`, `deleted_by`); ein laufender Timer darauf endet. Danach antworten alle Routen an der Karte, ihren Checklisten, Anhängen und Zeiteinträgen mit `404`, und sie fehlt in Board, Details, Suche, Teilen und Kalender-Abo | Bearb. |
| `GET /api/boards/:id/trash` | Papierkorb: `days` (`TRASH_DAYS`), `total`, `firstList` (Ziel für Karten gelöschter Listen) und `cards` (höchstens 500, neueste zuerst) mit `title`, `list`, `listGone`, `deletedAt`, `deletedBy`, `labelIds`, `atts`, `chkTotal`/`chkDone`, `timeSec` (nur mit Zeiterfassung), `purgeAt`. Betrachter `403` | Bearb. |
| `POST /api/cards/:id/restore` | Aus dem Papierkorb holen: oben in die alte Liste, ist sie gelöscht, in die erste Liste (mit Endlisten passt `dueDone` zur Zielliste). Liefert `listId`, `list`, `moved`. Board ohne Liste `409 {code: 'no-list'}`, nicht im Papierkorb `404` | Bearb. |
| `DELETE /api/trash/:id`, `DELETE /api/boards/:id/trash` | Eine Karte bzw. den ganzen Papierkorb endgültig löschen, samt Dateien | PL |
| `POST /api/cards/:id/copy` | Karte kopieren (Kern in `server/copy.ts`): `title`, `listId` (Ziel, auch in einem anderen Board oder Projekt), `position` (`below` nur in der eigenen Liste, sonst `top`/`bottom`), `reopen` (Checklisten-Punkte offen, Standard `true`), `parts` mit `description`, `checklists`, `labels`, `members`, `due`, `attachments` (alle Pflicht). Labels in einem anderen Board über Name + Gruppenname (ohne Groß-/Kleinschreibung, ohne Namen über die Farbe; aus exklusiven Gruppen das erste), Personen nur mit Zugang zum Ziel, Anhänge als neue Dateien unter der Speichergrenze des Ziel-Projekts (`409 copy-quota`, `507 disk`). Nie: Kommentare, Verlauf, Zeiten, Häkchen (außer in einer Endliste), Beobachter; keine Benachrichtigung, Verlauf der Kopie `copied`. Auch archivierte Karten. Liefert `id`, `boardId`; Ziel ohne Recht oder gelöscht `404`. 30/min | Bearb. in Quelle und Ziel (nicht mit Schlüssel) |
| `GET /api/cards/:id/repeat`, `PUT …`, `DELETE …` | Wiederkehrende Karte (Routen `routes/repeats.ts`, Termine `web/src/recur.ts`). `GET` (ab Betr.): `repeat` (oder `null`) mit `rule`, `startsAt`, `listId`, `dueDays`, `dueTime`, `whenOpen`, `endsAt`, `maxRuns`, `runs`, `nextAt`, `paused`, `upcoming` (nächste 5) und `timezone`. `PUT` (Bearb., nicht archiviert): `rule` = `{freq:'day',every}` · `{freq:'workday'}` · `{freq:'week',every,days:[1–7]}` · `{freq:'month',every,day:1–31\|-1}` · `{freq:'month',every,nth:1–4\|-1,weekday}` · `{freq:'year',month,day}`, `startsAt` (Tag und Uhrzeit der ersten Karte in `TIMEZONE`), `listId` (im selben Board, keine Endliste, sonst `400 repeat-list`), `dueDays` 0–60 + `dueTime` `HH:MM` oder beide `null`, `whenOpen` `skip`/`create`, `endsAt`, `maxRuns` 1–1000; ohne künftigen Termin `400 repeat-no-dates`, mehr als 50 je Board `400 repeat-max`; liefert `nextAt`, setzt `runs` zurück und weckt eine ruhende Regel. `DELETE` (Bearb., auch archiviert). Der Lauf (alle 30 s) legt Runden über `copyInTx` an, ohne Benachrichtigung, Verlauf `repeated` (`cause: 'auto'`, ohne Person) | Bearb. (lesen Betr.; nicht mit Schlüssel) |
| `POST /api/boards/:id/cards/bulk` | Mehrere Karten auf einmal: `ids` (1 bis 200 Karten dieses Boards) und `action`: `move` mit `list` (ans Ende, Reihenfolge des Boards, Endliste wie beim Einzelverschieben), `archive`, `delete`, `unarchive`, `restore` („Rückgängig“: Stelle bleibt, Liste gelöscht → oben in die erste), `member` mit `user` und `on`, `due` mit `due` (ISO oder `null`). Alles oder nichts: eine Karte aus einem anderen Board oder unbekannt `400 bulk-cards`, im falschen Zustand (archiviert, gelöscht) `409 bulk-changed`. Verlauf je Karte mit `cause: 'bulk'` und `data.bulk` (Zahl), keine Benachrichtigungen außer einer gebündelten Zuordnung je Person (`kind: 'member'`, `count` = Zahl der Karten, an der ersten Karte). Liefert `n` (geänderte Karten). 60/min | Bearb. (nicht mit Schlüssel) |
| `POST /api/cards/:id/archive` | Karte archivieren: `archived_at`, `archived_by`; ein laufender Timer darauf endet, keine Benachrichtigung. Danach fehlt sie in Board, Details, Kalender, Teilen und Abo; lesen geht weiter, alle ändernden Routen antworten `409 {code: 'archived'}`. Zweimal: `204` ohne Änderung | Bearb. (auch Schlüssel ohne Löschfreigabe) |
| `POST /api/cards/:id/unarchive` | Zurückholen: oben in die alte Liste, mit `keepPos: true` an die alte Stelle („Rückgängig“); ist die Liste gelöscht, oben in die erste Liste (mit Endlisten passt `dueDone`). Liefert `listId`, `list`, `moved`. Nicht im Archiv `404 {code: 'not-archived'}`, Board ohne Liste `409 no-list` | Bearb. (auch Schlüssel) |
| `POST /api/lists/:id/archive` | Alle Karten der Liste archivieren (auch bei gesperrten Listen); liefert `batch` (Kennung, `null` ohne Karten) und `n`. Bearbeiter `403 archive-list-lead-only` | PL |
| `POST /api/boards/:id/unarchive` | `{ batch }`: Karten dieser Massenaktion zurückholen, die noch archiviert und nicht im Papierkorb sind, an ihre alte Stelle (gelöschte Liste: oben in die erste Liste). Liefert `n`, `list`, `moved` | PL |
| `GET /api/boards/:id/archive/preview?days=` | Automatisch archivieren: `n` = so viele Karten kämen bei `days` (7, 14, 30, 90) jetzt ins Archiv, `noDate` = abgehakt ohne Zeitpunkt (bleiben). Eingeschaltet wird mit `PATCH /api/boards/:id {archiveDays}` (`null` = nie); das archiviert gleich, danach stündlich (`archived_auto`, Verlauf mit `cause: 'auto'`) | PL |
| `GET /api/boards/:id/search?q=…` | Kennungen der Karten des Boards (ohne Archiv, höchstens 5.000), auf die alle Wörter wie bei `/api/search` passen, auch in der ganzen Beschreibung und in Kommentaren. Für die Suche im Board-Filter; Grenze wie die Suche; nicht mit Schlüssel | B |
| `GET /api/boards/:id/archive?q=&list=&offset=` | Archiv des Boards: `total`, `more`, `cards` (50 je Seite, neueste zuerst: `title`, `dueDone`, `archivedAt`, `archivedBy`, `list`, `listGone`, `labelIds`), `lists` (Listen mit archivierten Karten, auch gelöschte, mit `n`) und für die Projektleitung `lastBatch` (`batch`, `n`, `at`, `by`, `list`). Suche wie `/api/search`. Nicht mit Schlüssel | B |
| `POST /api/cards/:id/comments` | Kommentar schreiben: `body` (Klartext, getrimmt, 1 bis 10.000 Zeichen, sonst `400`; die Oberfläche zeigt Markdown darin formatiert, gespeichert bleibt der Text), optional `id` (vom Client, gleiche Id noch einmal = `204` ohne Änderung), `at` (Zeitpunkt des Schreibens, gilt nur 2 Minuten bis 7 Tage zurück) und `mentions` (Ids erwähnter Personen; nur Personen mit Zugriff aufs Board bleiben, höchstens 20). Wer schreibt, beobachtet die Karte danach. Höchstens 1.000 je Karte (`409`), 30 je Minute und IP. Auch mit API-Schlüssel | Bearb. |
| `PATCH /api/comments/:id` | Eigenen Kommentar ändern (`body`, optional `mentions`; nur neu Erwähnte werden benachrichtigt), setzt `editedAt`; fremde `403`, auch für die Projektleitung | Bearb., nur eigene |
| `DELETE /api/comments/:id` | Kommentar löschen (`deleted_at`, nach einem Tag endgültig) | Bearb. für eigene, PL für fremde |
| `POST /api/comments/:id/restore` | Gelöschten Kommentar zurückholen („Rückgängig“), mit seinem Zeitstempel | wie Löschen |
| `GET /api/cards/:id/watch`, `PUT …` | Beobachten lesen (`watching`: ausdrückliche Wahl, sonst „zugeordnet“) bzw. setzen (`on`); die Wahl bleibt gespeichert, auch das Aus. Nicht mit API-Schlüssel | B |
| `GET /api/cards/:id/history` | [Verlauf](../../docs/benutzen/03-karten.md) der Karte: `days` (`CARD_HISTORY_DAYS`), `since` (Beginn der Aufzeichnung), `created` (Karte angelegt), `more` (mehr als 500) und `events` (neueste zuerst, höchstens 500) mit `id`, `at`, `kind`, `cause`, `data`, `userId`, `name`, `color`, `avatar`, `keyName`. Nicht mit API-Schlüssel (`403`), Karte im Papierkorb `404`; mit `CARD_HISTORY_DAYS=0` gibt es die Route nicht | B |
| `POST /api/boards/:id/labels` | Label anlegen | PL |
| `PATCH /api/labels/:id`, `DELETE /api/labels/:id` | Label ändern (Name, Farbe, Position, `groupId`; Gruppe eines anderen Boards `400`) oder löschen. In eine exklusive Gruppe verschoben: ans Ende, Karten mit einem Label dieser Gruppe verlieren das verschobene | PL |
| `POST /api/boards/:id/label-groups` | Label-Gruppe anlegen (`name`, optional `exclusive`; höchstens 20, sonst `409`) | PL |
| `PATCH /api/label-groups/:id`, `DELETE …` | Gruppe ändern (`name`, `exclusive`, `pos`) oder löschen (Labels bleiben ohne Gruppe). `exclusive: true` bereinigt: jede Karte behält das erste Label der Gruppe nach Reihenfolge | PL |
| `PUT /api/cards/:id/labels/:lid`, `DELETE …` | Label zuordnen oder lösen; aus einer exklusiven Gruppe ersetzt es das bisherige (unter Sperre des Boards, auch bei gleichzeitigen Anfragen genau eines) | Bearb. |
| `PUT /api/cards/:id/members/:uid`, `DELETE …` | Person der Karte zuordnen (jede Person mit Zugriff auf das Board, auch die Projektleitung) oder lösen | Bearb. |
| `POST /api/cards/:id/checklists` | Checkliste anlegen | Bearb. |
| `DELETE /api/checklists/:id` | Checkliste löschen | Bearb. |
| `POST /api/checklists/:id/items` | Eintrag anlegen | Bearb. |
| `PATCH /api/items/:id`, `DELETE /api/items/:id` | Eintrag ändern (Text, erledigt) oder löschen | Bearb. |

**Endlisten** (`lists.done`, Regel `doneRule` in `server/routes/cards.ts`): Hat das Board mindestens eine Endliste, schreibt der Server Liste und `dueDone` immer gemeinsam (in einer Transaktion, die Kartenzeile gesperrt):

- `listId` in eine andere Liste: `dueDone` = `done` der Zielliste. Umsortieren in derselben Liste ändert `dueDone` nicht.
- `dueDone: true` ohne `listId`, Karte in normaler Liste: Verschiebung an den Anfang der ersten Endliste (nach `pos`), die Herkunft steht in `done_from`.
- `dueDone: false` ohne `listId`, Karte in Endliste: Verschiebung an den Anfang von `done_from` (falls noch vorhanden und keine Endliste), sonst der ersten normalen Liste; gibt es keine, bleibt die Karte.
- `done_at` wird bei jedem Wechsel von `dueDone` gesetzt bzw. geleert, auch ohne Endliste.

Clients senden nur die Absicht (`listId` bzw. `dueDone`), nie eine selbst berechnete Zielliste; die Oberfläche nimmt das Ergebnis nur vorweg (`doneRule` in `web/src/offline.ts`). So gelten die Regeln gleich für Oberfläche, Warteschlange, API-Schlüssel und MCP. `GET /api/boards/:id` liefert je Liste `done` und je Karte `doneFrom`, `GET /api/cards/:id` zusätzlich `doneAt`.

## Anhänge

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `POST /api/cards/:id/attachments` | Datei hochladen (Formular, eine Datei, `UPLOAD_MAX_FILE_MB` (Standard 25 MB), `UPLOAD_MAX_PER_CARD` (Standard 100 je Karte)). Die angekündigte Größe (ohne `Content-Length` die größte erlaubte Datei) zählt bis zum Ende des Schreibens zur Reserve `UPLOAD_MIN_FREE_MB` (`507 disk`); wird die Karte währenddessen archiviert oder gelöscht, `409 archived` bzw. `404`. Auch für API-Schlüssel (iPhone-Kurzbefehl, MCP `add_attachment`) | Bearb. |
| `POST /api/cards/:id/upload-links` | Upload-Link anlegen (nur MCP `create_upload_link`): `{ name, mime, size, sha256 }` → `{ url, expiresAt, tries }`. Nur interner Aufruf aus MCP mit Schlüssel, sonst `403`; `413` über `UPLOAD_MAX_FILE_MB`, `400 max-attachments`, `409 quota`, `409 archived`, `409 upload-links` (mehr als 5 offene je Schlüssel) | Bearb. |
| `PUT /api/uploads/:token` | Datei über einen Upload-Link: Rumpf = die Datei (kein Formular, Typ egal), `Content-Length` muss genau der angekündigten Größe entsprechen (sonst `422 upload-length`, zählt nicht als Versuch). Der Hook in `auth.ts` löst das Token auf und prüft den Schlüssel des Links wie bei jedem Aufruf (Ablauf, Widerruf, Prüfung der Person; Dienstkonten nie); Sitzung und `Authorization` zählen nicht. Unbekannt, abgelaufen, verbraucht, ausgeschöpft oder Schlüssel ungültig: `404 not-found` ohne Unterschied. Gespeichert wird über denselben Kern wie beim Formular (`storeAttachment`: Rechte, Anzahl, Kontingent, Reserve, Nachprüfung unter der Projektsperre, Verlauf `file`, `notify`); stimmen Größe oder sha256 nicht, wird die Datei gelöscht (`422 upload-mismatch` mit `size`, `sha256`). Ein Link zur Zeit nur eine Übertragung (`409 upload-busy`), in der Instanz höchstens 20 (`503 uploads-full`, zählt nicht als Versuch); Zeitgrenze 15 Minuten insgesamt und 60 Sekunden ohne Daten (dann Verbindung getrennt, Datei gelöscht). Unter der Projektsperre prüft Pinak auch den Schlüssel erneut (widerrufen oder abgelaufen: `404`). Antwort `{ id, name, size, sha256 }`. 30 je Minute und Adresse; das Protokoll kürzt den Pfad auf `/api/uploads/…` | Token |
| `GET /api/attachments/:id/download` | Herunterladen (immer als Download, nie im Browser dargestellt) | B |
| `GET /api/attachments/:id/preview` | Bild ansehen (nur Rasterbilder PNG, JPEG, GIF, WebP, AVIF, mit abgeschirmter Auslieferung) | B |
| `GET /api/attachments/:id/thumb`, `POST …` | Vorschaubild abrufen oder vom Browser nachreichen (`POST` nur einmal je Anhang und nur von der Person, die ihn hochgeladen hat, sonst `403`) | B |
| `PATCH /api/attachments/:id` | Bild auf der Karte im Board zeigen: `{ onCard: true \| false }` (nur Bilder, sonst `400 not-image`; höchstens 4 je Karte, sonst `409 max-on-card`; mit Verlaufseintrag `oncard`, auch für API-Schlüssel, MCP `set_card_images`) | Bearb. |
| `DELETE /api/attachments/:id` | Anhang löschen | Bearb. |

## Zeiterfassung

| Methode und Pfad | Zweck | Recht |
|---|---|---|
| `POST /api/cards/:id/timer/start` | Timer starten (beendet einen anderen laufenden Timer derselben Person) | Bearb. |
| `POST /api/cards/:id/timer/stop` | Eigenen Timer beenden | Bearb. |
| `POST /api/cards/:id/time-entries` | Zeit nachtragen (`startedAt`, `endedAt`, optional `userId` für andere, dann mit Vermerk `editedBy`) | Bearb., für andere PL |
| `PATCH /api/time-entries/:id` | Beginn oder Ende ändern, laufenden Timer mit Ende beenden; bei fremden Einträgen Vermerk `editedBy`/`editedAt`, bei eigenen wird er geleert | Bearb. für eigene, PL für fremde |
| `DELETE /api/time-entries/:id` | Eintrag löschen | eigene oder PL |

Ist die Zeiterfassung im Projekt ausgeschaltet, antworten Starten, Nachtragen, Ändern und Löschen mit `409` `{ code: 'time-off' }`; Stoppen geht immer. `GET /api/cards/:id` und `/details` liefern dann keine `timeEntries` (die Daten bleiben gespeichert, auch MCP sieht sie nicht). Starten sperrt die Projektzeile geteilt, Ausschalten exklusiv: Nach dem Ausschalten läuft im Projekt kein Timer.

Zeitauswertung (nur mit Sitzung, nicht für API-Schlüssel, 60 Anfragen je Minute; nur mit `TIME_REPORTS=true`, sonst gibt es die Routen nicht und `/api/me` liefert `timeReports: false`, `timeViews: null`):

| Route | Beschreibung | Wer |
|---|---|---|
| `GET /api/time/report?scope=me\|project&project=&from=&to=&tz=&bucket=day\|month` | Summen je Tag bzw. Monat (in der Zeitzone `tz`, an den Grenzen geschnitten), Karte und Person: `facts` (`d`, `c`, `u`, `s` Sekunden, `m` davon nachgetragen, `r` läuft), dazu `cards`, `boards`, `groups` (exklusive Label-Gruppen), `users`, `trashed` (Sekunden auf Karten im Papierkorb), `people`. Zeitraum höchstens 400 Tage (`day`) bzw. 10 Jahre (`month`), sonst `400 report-range`; mehr als 50.000 Zeilen `400 report-too-large` | `me`: alle (eigene Zeiten, sichtbare Boards); `project`: wirksame PL, Projekt mit Zeiterfassung, sonst `403 report-lead-only` |
| `GET /api/time/entries?…&card=` | Einzelne Einträge (`cardId`, `userId`, `name`, `startedAt`, `endedAt`, `manual`, `editedBy`), höchstens 20.000; bei `reportPeople` aus `403 report-people-off` | wie oben |

`/api/me` liefert `timeViews` (`mine`, `projects` mit `people`).

Sichtbarkeit: Ohne Projektleitung enthalten `timeSec`, `running` (Board), `timeEntries` (Karte, `/details`) und `timeSec` (Papierkorb) nur die Zeiten der anfragenden Person, die Projektleitung bekommt alle. Mit API-Schlüssel immer nur die eigenen.

Prüfregeln für Zeiten: Ende nach Beginn, nicht in der Zukunft, höchstens 24 Stunden, keine Überschneidung mit anderen Einträgen derselben Person (`409`).

## Beispiel: Karte mit Konfliktprüfung ändern

```http
PATCH /api/cards/6a5c…  HTTP/1.1
x-requested-with: pinak
content-type: application/json

{ "description": "<p>Neuer Text</p>", "base": { "description": "<p>Alter Text</p>" } }
```

Antwort bei erfolgreicher Änderung: `204`. Hat inzwischen jemand anderes geändert: `409` mit

```json
{ "error": "conflict", "field": "description", "current": "<p>Text der anderen Person</p>" }
```

## Weiterlesen

- [Schnittstelle für andere Systeme (API v1)](07-schnittstelle-v1.md)
- [Mein Konto: API-Schlüssel](../../docs/benutzen/07-konto-und-anbindungen.md)
- [Anmeldung und Sitzungen](04-anmeldung-und-sitzungen.md)
- [Echtzeit und Offline](05-echtzeit-und-offline.md)
