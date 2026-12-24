# Konfiguration

> **Für:** Administratoren · **Darum geht es:** alle Einstellungen mit Standardwerten, feste Grenzen, Beispiel-`.env`, Meldungen beim Start (Nachschlagewerk)

**Auf einen Blick**

- Pinak wird nur über Umgebungsvariablen eingestellt, im Compose-Betrieb über die Datei `.env`. Die Vorlage `.env.example` erklärt jede Zeile.
- Änderungen wirken erst, wenn der Container **neu angelegt** wird (`docker compose up -d`, in grafischen Werkzeugen „neu deployen“); ein bloßer Neustart liest die `.env` nicht immer neu.
- Ein ungültiger Wert verhindert den Start mit einer Meldung `Konfigurationsfehler: …`. Pinak läuft nie still mit einem falschen Wert.
- Schalter verstehen `true`/`false`, `1`/`0`, `on`/`off` und `yes`/`no`.

## Pflichtangaben

| Variable | Bedeutung |
|---|---|
| `BASE_URL` | Öffentliche Adresse, zum Beispiel `https://board.example.com`. Muss mit `https://` beginnen (`http://` nur für `localhost`); ein Schrägstrich am Ende wird entfernt. Daraus entstehen die Rückruf-Adresse `…/auth/callback` und die Art des Cookies. |
| `SESSION_SECRET` | Geheimnis für Signaturen und die Verschlüsselung der Refresh-Token. Mindestens 16 Zeichen, empfohlen 64 (`openssl rand -hex 32`); unter 32 Zeichen warnt Pinak. **Nicht ohne Not ändern:** Danach sind gespeicherte Refresh-Token unlesbar; Sitzungen bleiben gültig, werden aber erst nach einer neuen Anmeldung wieder geprüft, API-Schlüssel sind bis dahin gesperrt. |
| `POSTGRES_PASSWORD` | Passwort der Datenbank, empfohlen 48 Zeichen (`openssl rand -hex 24`). Nur Buchstaben und Ziffern, sonst stimmt `DATABASE_URL` nicht. |
| `OIDC_ISSUER` | Adresse des Anmeldedienstes, bei Authentik `https://auth.example.com/application/o/<Slug>/`. Muss mit `https://` beginnen. |
| `OIDC_CLIENT_ID` | Client-ID der Anwendung beim Anmeldedienst |
| `OIDC_CLIENT_SECRET` | Client-Secret der Anwendung beim Anmeldedienst |

Dazu kommen zwei Angaben, die meist nicht geändert werden:

| Variable | Bedeutung |
|---|---|
| `DATABASE_URL` | Verbindung zu PostgreSQL. Die Vorlage setzt sie selbst zusammen: `postgres://${POSTGRES_USER:-pinak}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB:-pinak}`. |
| `POSTGRES_USER`, `POSTGRES_DB` | Datenbankkonto und -name, Standard jeweils `pinak`. Wirken nur beim ersten Start mit leerem Volume; bei bestehender Datenbank nicht ändern. Die Skripte unter `scripts/` lesen sie aus dem Datenbank-Container. |

## Anmeldung und Sitzungen

| Variable | Standard | Bedeutung |
|---|---|---|
| `OIDC_REQUIRED_GROUP` | leer (aus) | Nur Mitglieder dieser Gruppe dürfen hinein; mehrere kommagetrennt, eine genügt. Geprüft bei der Anmeldung und bei jeder Sitzungsprüfung. |
| `OIDC_LEAD_GROUP` | `pinak-projektleiter` | Gruppe der Projektleiter: darf Projekte anlegen; die Projektrolle „Leitung“ wirkt nur mit dieser Gruppe. |
| `OIDC_ADMIN_GROUP` | `pinak-admins` | Gruppe der Administratoren: überblickt die Projektstruktur, sieht nie Karteninhalte. |
| `SESSION_DAYS` | `7` | So viele Tage gilt eine Anmeldung, fest ab der Anmeldung (keine Verlängerung durch Benutzung). Wirkt auf neue Anmeldungen. Über 7 nur zusammen mit `REVALIDATE_MINUTES`. `1` bis `90`. |
| `REVALIDATE_MINUTES` | `0` (aus) | Alle so viele Minuten prüft Pinak beim Anmeldedienst, ob die Person noch zugelassen ist und welche Gruppen sie hat. **Empfohlen: `720`.** Braucht den Scope `offline_access`. Ohne diese Prüfung gibt es keine API-Schlüssel und keine Kalender-Abos. |
| `AVATAR_HOSTS` | `www.gravatar.com` | Hosts, von denen Pinak das Foto aus dem Claim `picture` laden darf (kommagetrennt, nur `https`). Der Host des Anmeldedienstes ist immer erlaubt; leer = nur dieser. |

## API-Schlüssel und Kalender-Abos

| Variable | Standard | Bedeutung |
|---|---|---|
| `KEY_CHECK_MINUTES` | `60` | Abstand, in dem Pinak bei Nutzung eines Schlüssels die Zugehörigkeit der Person beim Anmeldedienst prüft. Wer aus der Gruppe fällt, kann seine Schlüssel höchstens so lange weiter nutzen. Ab `1`. |
| `KEY_GRACE_MINUTES` | `240` | Antwortet der Anmeldedienst nicht, gilt ein Schlüssel so lange nach der letzten bestätigten Prüfung weiter, danach ist er gesperrt, bis die Prüfung wieder gelingt. Ab `1`. |
| `KEY_REVOKED_DAYS` | `30` | So lange stehen abgelaufene oder widerrufene Schlüssel noch eingeklappt in „Mein Konto“. Gelöscht werden sie erst, wenn kein Verlauf und keine Benachrichtigung sie mehr nennt. `0` bis `365`. |
| `CALENDAR_REVOKED_DAYS` | `30` | So lange liefert ein widerrufenes, ersetztes oder abgelaufenes Kalender-Abo noch einen leeren Kalender, damit die Kalender-Apps die Termine löschen; danach `404`. `0` bis `365`. |

## Schalter für Funktionen

„Aus“ heißt jeweils: Die Funktion fehlt in der Oberfläche, ihre Adressen antworten mit `404`. Gespeicherte Daten bleiben erhalten und gelten wieder, sobald sie eingeschaltet wird.

| Variable | Standard | Funktion |
|---|---|---|
| `NOTIFICATIONS` | `true` | [Benachrichtigungen](../../docs/benutzen/06-zusammenarbeiten.md), tägliche Zusammenfassung und Push |
| `CALENDAR_FEEDS` | `false` | [Kalender-Abo](../../docs/benutzen/07-konto-und-anbindungen.md); braucht `REVALIDATE_MINUTES` |
| `TIME_REPORTS` | `false` | Zeitauswertung: [Meine Zeiten](../../docs/benutzen/05-zeiten.md) und [Projektzeiten](../../docs/projekt-leiten/03-auswerten-und-exportieren.md). Die Zeiterfassung auf den Karten bleibt davon unberührt. |
| `MCP` | `true` | [MCP-Endpunkt](../../docs/benutzen/07-konto-und-anbindungen.md) `/mcp` für KI-Assistenten. API-Schlüssel, Kurzbefehle und eigene Skripte gehen auch ohne. |
| `API_V1` | `false` | [Schnittstelle v1](07-schnittstelle-v1.md) `/api/v1` für andere Systeme, mit OpenAPI-Beschreibung unter `/api/v1/openapi.json`; braucht `REVALIDATE_MINUTES` |

## Verbindung mit dem Wiki

Alle drei Werte gehören zusammen; ohne sie ist die Verbindung aus (kein Reiter „Verbundene Apps“, `/oauth/…` und die Vorschau antworten mit `404`). Sie braucht `REVALIDATE_MINUTES`. Einrichtung Schritt für Schritt: [Wiki anbinden](wiki-anbinden.md).

| Variable | Standard | Bedeutung |
|---|---|---|
| `WIKI_URL` | leer (aus) | Adresse des Wikis ohne Pfad, zum Beispiel `https://wiki.example.org`. `https://` Pflicht außer für `localhost`. Pinak springt nach der Zustimmung nur zu `<WIKI_URL>/api/integrations/oauth/pinak/callback` zurück. |
| `WIKI_CLIENT_ID` | leer | Name der App, derselbe Wert wie im Wiki, zum Beispiel `wiki`. Buchstaben, Ziffern, Punkt, Binde- und Unterstrich. |
| `WIKI_API_URL` | leer (= `WIKI_URL`) | Nur nötig, wenn Pinak das Wiki von Server zu Server unter einer anderen Adresse erreicht, zum Beispiel `http://wiki:3000` im selben Docker-Netz. Pinak fragt dort die Titel von Seiten ab, die eine Karte erwähnen ([Erwähnungen im Wiki](wiki-anbinden.md#erwähnungen-im-wiki)). `http://` oder `https://`, ohne Pfad. |
| `WIKI_CLIENT_SECRET` | leer | Geheimnis der App, derselbe Wert wie im Wiki; mindestens 32 Zeichen (`openssl rand -hex 32`). Ein neuer Wert trennt keine Verbindung, aber das Wiki kann erst mit dem neuen Wert wieder Schlüssel erneuern. |

## Fristen, Zeitzone und Sprache

| Variable | Standard | Bedeutung |
|---|---|---|
| `DUE_SOON_HOURS` | `48` | So viele Stunden vor der Fälligkeit erscheint sie **gelb** („bald fällig“); `0` = nie. Die Projektleitung kann den Wert je Board überschreiben ([Board verwalten](../../docs/projekt-leiten/02-board-verwalten.md)). `0` bis `720`. |
| `TRASH_DAYS` | `30` | So lange bleiben gelöschte Karten im [Papierkorb](../../docs/benutzen/04-archiv-und-papierkorb.md); danach löscht Pinak sie endgültig samt Anhängen. Anhänge im Papierkorb zählen zum Speicher des Projekts. `1` bis `365`. |
| `CARD_HISTORY_DAYS` | `180` | So lange bleiben Einträge im [Verlauf](../../docs/benutzen/03-karten.md) einer Karte. `0` schaltet den Verlauf ab und löscht vorhandene Einträge. `0` bis `3650`. |
| `TIMEZONE` | `Europe/Vienna` | Zeitzone (IANA-Name), nach der Pinak „heute“ rechnet, zum Beispiel für die tägliche Zusammenfassung ab 7:00 und die Tagesgrenze für Push. Unabhängig von `TZ` des Containers. |
| `DEFAULT_LANGUAGE` | `de` | Sprache für Personen ohne eigene Wahl: Oberfläche (wenn der Browser keine passende Sprache meldet), Push und Kalender-Abo; außerdem für Kommentare zu [Vorfällen](07-schnittstelle-v1.md#vorfälle-melden). `de` oder `en`. |

## Push-Mitteilungen

| Variable | Standard | Bedeutung |
|---|---|---|
| `PUSH_VAPID_PUBLIC`, `PUSH_VAPID_PRIVATE` | leer (Push aus) | Schlüsselpaar für [Push-Mitteilungen](../../docs/benutzen/06-zusammenarbeiten.md); nur beide zusammen. Einmal erzeugen mit `npx web-push generate-vapid-keys` und **nicht mehr wechseln**, sonst muss jede Person Push neu einschalten. Den privaten Schlüssel wie `SESSION_SECRET` behandeln. |
| `PUSH_CONTACT` | `BASE_URL` | Kontakt für die Push-Dienste (`mailto:…` oder `https://…`). Lehnt Apple die Adresse ab (im Protokoll `BadJwtToken`), eine `mailto:`-Adresse eintragen. |
| `PUSH_GAP_MINUTES` | `10` | Nach einer Mitteilung mit Ton sammelt Pinak so lange und schickt das Gesammelte still als eine Mitteilung; eine Erwähnung darf das einmal durchbrechen. `0` bis `1440`. |
| `PUSH_DAILY_MAX` | `10` | Höchstens so viele Mitteilungen je Person und Tag, danach einmal „Weitere Benachrichtigungen stehen in Pinak“. `1` bis `1000`. |
| `PUSH_HOSTS` | leer | Weitere erlaubte Push-Dienste (Hostnamen, `*.example.com`, anderer Port nur ausdrücklich). Die Dienste von Google, Apple, Mozilla und Microsoft sind immer erlaubt; meist nicht nötig. |

Push braucht ausgehende HTTPS-Verbindungen zu `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com` und `*.notify.windows.com`. Mit `NOTIFICATIONS=false` bleibt Push aus.

## Anhänge und Speicher

| Variable | Standard | Bedeutung |
|---|---|---|
| `UPLOAD_MAX_FILE_MB` | `25` | Größte Datei je Anhang in MB, Kommazahl mit Punkt erlaubt |
| `UPLOAD_MAX_PER_CARD` | `100` | Höchstzahl der Anhänge je Karte; vorhandene bleiben bei einer Senkung |
| `UPLOAD_QUOTA_GB` | `5` | Speicher für Anhänge und Hintergrundbilder **je Projekt** in GB (zum Beispiel `0.5`), `0` = keine Grenze. Ist er voll, lehnt Pinak weitere Uploads im Projekt ab. |
| `UPLOAD_MIN_FREE_MB` | `1024` | Pinak nimmt keinen Upload an, wenn auf dem Datenträger danach weniger frei bliebe; schützt Datenbank und System. Ab dem Doppelten warnt das Protokoll. `0` = keine Prüfung. |
| `IMPORT_MAX_GB` | `2` | Größte ZIP-Datei beim [Wiederherstellen eines Projekts](../../docs/projekt-leiten/03-auswerten-und-exportieren.md) im Browser; `0` = nur über den [Befehl im Container](../../docs/betreiben/04-updates-und-sicherung.md) |
| `UPLOAD_DIR` | `/data/uploads` | Ablage der Dateien im Container; muss auf dem Volume liegen |

Die Grenzen gelten für die Oberfläche und für API-Schlüssel gleichermaßen. Der Reverse Proxy muss die Dateigröße und die Dauer langer Uploads zulassen (Traefik: `respondingTimeouts.readTimeout` am Entrypoint, Standard 60 Sekunden).

## Netz und Grenzen

| Variable | Standard | Bedeutung |
|---|---|---|
| `TRUST_PROXY` | `true` | Wem Pinak für `X-Forwarded-For` vertraut: `true` = jedem, `false` = niemandem, oder ein Subnetz. **Das Subnetz des Reverse Proxys eintragen**, sonst lassen sich die Grenzen je Adresse mit gefälschten Headern umgehen; bei `true` warnt Pinak beim Start. |
| `RATE_LIMIT` | `300` | Anfragen je Minute und Adresse. Strenger: Anmeldung 20, Uploads und Vorschaubilder 30, Suche 60, Vorschläge 120. Abgewiesene Anfragen zählen mit. |
| `MCP_RATE_LIMIT` | `120` | Werkzeugaufrufe je Minute und **Person** am MCP-Endpunkt, über alle ihre Schlüssel |
| `API_V1_RATE_LIMIT` | `120` | Anfragen je Minute und **Schlüssel** an `/api/v1`, zusätzlich zu `RATE_LIMIT` |
| `PORT` | `3000` | Port im Container |
| `SSE_PING_MS` | `25000` | Abstand der Pings der Echtzeit-Verbindung; nur für Tests ändern |

## Feste Grenzen

| Grenze | Wert |
|---|---|
| Dauer eines Anmeldevorgangs | 10 Minuten |
| Boards je Projekt, Projekte je Leitung | 100, 50 |
| API-Schlüssel je Person | 20 gültige |
| Kalender-Abos je Person, Abrufe je Abo | 10 gültige, 60 je Stunde |
| Termine je Kalender-Abo | 1.000, Fälligkeit von vor 30 Tagen bis in 1 Jahr |
| Echtzeit-Verbindungen je Person | 20 |
| Anfrage-Körper (ohne Uploads) | 256 KB |

Textlängen stehen im [Datenmodell](02-datenmodell.md).

## Beispiel `.env`

```ini
# Pflicht
BASE_URL=https://board.example.com
SESSION_SECRET=<openssl rand -hex 32>
POSTGRES_PASSWORD=<openssl rand -hex 24>
OIDC_ISSUER=https://auth.example.com/application/o/pinak/
OIDC_CLIENT_ID=<aus dem Anmeldedienst>
OIDC_CLIENT_SECRET=<aus dem Anmeldedienst>

# Zugang und Sitzungsprüfung
OIDC_REQUIRED_GROUP=pinak-users
REVALIDATE_MINUTES=720

# Netz
TRUST_PROXY=<Subnetz des Reverse Proxys>

# Funktionen nach Bedarf
# CALENDAR_FEEDS=true
# TIME_REPORTS=true
# API_V1=true

# Verbindung mit dem Wiki (siehe „Wiki anbinden“)
# WIKI_URL=https://wiki.example.org
# WIKI_CLIENT_ID=wiki
# WIKI_CLIENT_SECRET=<openssl rand -hex 32, derselbe Wert wie im Wiki>
# WIKI_API_URL=http://wiki:3000   # nur, wenn Pinak das Wiki intern anders erreicht

# Push (einmal erzeugen: npx web-push generate-vapid-keys)
# PUSH_VAPID_PUBLIC=<öffentlicher Schlüssel>
# PUSH_VAPID_PRIVATE=<privater Schlüssel>
# PUSH_CONTACT=mailto:<Adresse des Betreibers>
```

## Meldungen beim Start

| Meldung | Bedeutung |
|---|---|
| `Missing env X (nicht gesetzt oder leer)` | Pflichtangabe fehlt |
| `Konfigurationsfehler: X muss …` | ungültiger Wert; die Meldung nennt den erlaubten Bereich, zum Beispiel bei `REVALIDATE_MINUTES=12h` |
| `Konfigurationsfehler: SESSION_SECRET ist zu kurz …` | weniger als 16 Zeichen |
| `Konfigurationsfehler: BASE_URL muss mit https:// beginnen …` | `http://` für eine andere Adresse als `localhost` |
| `Konfigurationsfehler: TIMEZONE … kennt die Datenbank nicht` | unbekannte Zeitzone |
| `Konfigurationsfehler: PUSH_VAPID_PUBLIC und PUSH_VAPID_PRIVATE gehören zusammen …` | nur einer der beiden Schlüssel gesetzt |
| `Konfigurationsfehler: WIKI_URL, WIKI_CLIENT_ID und WIKI_CLIENT_SECRET gehören zusammen …` | nur ein Teil der Verbindung mit dem Wiki gesetzt |
| `Konfigurationsfehler: WIKI_URL ist nur die Adresse des Wikis ohne Pfad …` | `WIKI_URL` mit Pfad, Query oder Anmeldedaten |
| `Konfigurationsfehler: WIKI_CLIENT_SECRET ist zu kurz …` | weniger als 32 Zeichen |
| `Konfigurationsfehler: WIKI_API_URL braucht WIKI_URL …` | `WIKI_API_URL` ohne die Verbindung mit dem Wiki |
| `Konfigurationsfehler: WIKI_API_URL ist nur eine Adresse …` | `WIKI_API_URL` mit Pfad, Query, Anmeldedaten oder ohne `http(s)://` |
| `Konfigurationsfehler: PUSH_VAPID_… sind ungültig …` | Schlüssel unvollständig kopiert oder vertauscht |
| `Warnung: SESSION_SECRET ist kürzer als 32 Zeichen …` | läuft, sollte aber länger sein |
| `Warnung: TRUST_PROXY ist nicht gesetzt oder true …` | Subnetz des Proxys eintragen |
| `Warnung: OIDC_REQUIRED_GROUP wirkt nur bei der Anmeldung …` | `REVALIDATE_MINUTES` einschalten |
| `Hinweis: API-Schlüssel sind ausgeschaltet, solange REVALIDATE_MINUTES nicht gesetzt ist …` | ebenso Kalender-Abos und Schnittstelle v1 |
| `Hinweis: CALENDAR_FEEDS ist eingeschaltet, Kalender-Abos bleiben aber aus …` | `CALENDAR_FEEDS=true` ohne `REVALIDATE_MINUTES` |
| `Hinweis: WIKI_URL ist gesetzt, die Verbindung mit dem Wiki bleibt aber aus …` | Verbindung mit dem Wiki ohne `REVALIDATE_MINUTES` |
| `Hinweis: SESSION_DAYS=… ohne REVALIDATE_MINUTES …` | eine Sperre im Anmeldedienst wirkt erst nach Ablauf der Sitzung, sofort nur mit `scripts/revoke-sessions.sh` |
| `Hinweis: PUSH_VAPID_* ist gesetzt, aber NOTIFICATIONS=false …` | Push braucht die Benachrichtigungen |
| `OIDC-Discovery fehlgeschlagen, neuer Versuch beim nächsten Login` | Anmeldedienst beim Start nicht erreichbar; Pinak läuft, die Anmeldung antwortet mit 503, bis er erreichbar ist |

## Weiterlesen

- [Installation](../../docs/betreiben/01-installation.md)
- [Anmeldedienst einrichten](../../docs/betreiben/02-anmeldedienst-und-zugaenge.md)
- [Fehlersuche](fehlersuche-ausfuehrlich.md#start-und-erreichbarkeit)
