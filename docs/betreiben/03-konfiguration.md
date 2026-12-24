# Konfiguration

> **Für:** Administratoren · **Darum geht es:** alle Einstellungen mit Standardwerten (Nachschlagewerk)

**Auf einen Blick**

- Pinak wird nur über Umgebungsvariablen eingestellt, im Compose-Betrieb über die `.env`. Die Vorlage `.env.example` erklärt jede Zeile.
- Änderungen wirken erst, wenn der Container **neu angelegt** wird (`docker compose up -d`).
- Ein ungültiger Wert verhindert den Start mit `Konfigurationsfehler: …`. Pinak läuft nie still mit einem falschen Wert.

## Pflichtangaben

| Variable | Bedeutung |
|---|---|
| `BASE_URL` | öffentliche Adresse mit `https://` (`http://` nur für `localhost`) |
| `SESSION_SECRET` | Geheimnis für Signaturen und Verschlüsselung, empfohlen 64 Zeichen. Nicht ohne Not ändern. |
| `POSTGRES_PASSWORD` | Passwort der Datenbank, nur Buchstaben und Ziffern |
| `OIDC_ISSUER` | Adresse des Anmeldedienstes |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Zugangsdaten der Anwendung beim Anmeldedienst |

## Anmeldung und Sitzungen

| Variable | Standard | Bedeutung |
|---|---|---|
| `OIDC_REQUIRED_GROUP` | leer | nur Mitglieder dieser Gruppe dürfen hinein |
| `OIDC_LEAD_GROUP` | `pinak-projektleiter` | Gruppe der Projektleiter |
| `OIDC_ADMIN_GROUP` | `pinak-admins` | Gruppe der Administratoren |
| `SESSION_DAYS` | `7` | so viele Tage gilt eine Anmeldung (1 bis 90) |
| `REVALIDATE_MINUTES` | `0` (aus) | Abstand der Prüfung beim Anmeldedienst. **Empfohlen: `720`.** Ohne sie gibt es keine API-Schlüssel, Kalender-Abos und Schnittstelle v1. |
| `AVATAR_HOSTS` | `www.gravatar.com` | Hosts, von denen Pinak das Foto aus dem Claim `picture` laden darf |
| `KEY_CHECK_MINUTES` | `60` | wie oft Pinak bei Nutzung eines API-Schlüssels die Zugehörigkeit der Person prüft |

## Funktionen ein- und ausschalten

| Variable | Standard | Funktion |
|---|---|---|
| `NOTIFICATIONS` | `true` | Benachrichtigungen, tägliche Zusammenfassung und Push |
| `CALENDAR_FEEDS` | `false` | Kalender-Abo |
| `TIME_REPORTS` | `false` | Zeitauswertung (Meine Zeiten, Projektzeiten) |
| `MCP` | `true` | MCP-Endpunkt `/mcp` für KI-Assistenten |
| `API_V1` | `false` | [Schnittstelle v1](../entwickeln/02-schnittstelle-v1.md) `/api/v1` |

Ausgeschaltet fehlt die Funktion in der Oberfläche; gespeicherte Daten bleiben erhalten.

## Fristen, Zeitzone und Sprache

| Variable | Standard | Bedeutung |
|---|---|---|
| `DUE_SOON_HOURS` | `48` | so viele Stunden vorher gilt eine Fälligkeit als „bald“ |
| `TRASH_DAYS` | `30` | Tage im Papierkorb, danach endgültig gelöscht |
| `CARD_HISTORY_DAYS` | `180` | Aufbewahrung des Verlaufs; `0` schaltet ihn ab |
| `TIMEZONE` | `Europe/Vienna` | Zeitzone für „heute“, Zusammenfassung und Ruhezeiten |
| `DEFAULT_LANGUAGE` | `de` | Sprache für Personen ohne eigene Wahl (`de` oder `en`) |

## Push-Mitteilungen

| Variable | Standard | Bedeutung |
|---|---|---|
| `PUSH_VAPID_PUBLIC`, `PUSH_VAPID_PRIVATE` | leer (aus) | Schlüsselpaar, einmal erzeugen mit `npx web-push generate-vapid-keys` und nicht mehr wechseln |
| `PUSH_CONTACT` | `BASE_URL` | Kontakt für die Push-Dienste (`mailto:…`) |
| `PUSH_DAILY_MAX` | `10` | höchstens so viele Mitteilungen je Person und Tag |

Push braucht ausgehende HTTPS-Verbindungen zu den Diensten von Google, Apple, Mozilla und Microsoft.

## Anhänge und Speicher

| Variable | Standard | Bedeutung |
|---|---|---|
| `UPLOAD_MAX_FILE_MB` | `25` | größte Datei je Anhang |
| `UPLOAD_MAX_PER_CARD` | `100` | Anhänge je Karte |
| `UPLOAD_QUOTA_GB` | `5` | Speicher je Projekt, `0` = keine Grenze |
| `UPLOAD_MIN_FREE_MB` | `1024` | so viel muss auf dem Datenträger frei bleiben |
| `IMPORT_MAX_GB` | `2` | größte ZIP-Datei beim Wiederherstellen im Browser |

Der Reverse Proxy muss Dateigröße und Dauer langer Uploads zulassen.

## Netz und Grenzen

| Variable | Standard | Bedeutung |
|---|---|---|
| `TRUST_PROXY` | `true` | **Subnetz des Reverse Proxys eintragen**, sonst lassen sich die Grenzen je Adresse umgehen |
| `RATE_LIMIT` | `300` | Anfragen je Minute und Adresse |
| `MCP_RATE_LIMIT` | `120` | MCP-Aufrufe je Minute und Person |
| `API_V1_RATE_LIMIT` | `120` | Anfragen je Minute und Schlüssel an `/api/v1` |

## Weiterlesen

- [Installation](01-installation.md)
- [Betrieb und Fehlersuche](05-betrieb-und-fehlersuche.md)
