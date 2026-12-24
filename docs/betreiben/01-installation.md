# Installation

> **Für:** Administratoren, die Pinak neu aufsetzen · **Darum geht es:** Voraussetzungen, Compose-Stack und `.env`, erster Start

**Auf einen Blick**

- Pinak läuft als Docker-Compose-Stack (Pinak und PostgreSQL 18) hinter einem Reverse Proxy mit HTTPS.
- Angemeldet wird über einen OpenID-Connect-Anmeldedienst; erprobt ist **Authentik**.
- Vorlagen im Repository: `compose.example.yaml` und `.env.example`. Sechs Pflichtwerte genügen für den Start.

## Voraussetzungen

| Voraussetzung | Hinweis |
|---|---|
| Docker mit Compose | Die Vorlage nutzt die Dienste `pinak`, `db` und `backup` (tägliche Sicherung). |
| Reverse Proxy mit TLS | Pinak spricht intern HTTP auf Port 3000; HTTPS ist Pflicht. Die Vorlage zeigt Traefik. |
| Eigene Adresse | zum Beispiel `board.example.com` |
| OpenID-Connect-Anmeldedienst | siehe [Anmeldedienst und Zugänge](02-anmeldedienst-und-zugaenge.md) |
| Genaue Uhrzeit | den Host per NTP synchron halten; die Prüfung der Token hängt daran |

## Einrichten

**1. Dateien anlegen**

```bash
mkdir pinak && cd pinak
cp <Repository>/compose.example.yaml compose.yaml
cp <Repository>/.env.example .env
chmod 600 .env
```

**2. `compose.yaml` anpassen** (Stellen mit `←` markiert):

- **Image** mit fester Version (siehe [Versionen](../versionen.md)), nie `latest`.
- **Adresse** in `traefik.http.routers.pinak.rule=Host(…)`; sie muss zu `BASE_URL` passen.
- **Proxy:** Zertifikats-Resolver und Netz `proxy` wie beim eigenen Traefik.

Die Vorlage bringt einen gehärteten Container mit (schreibgeschützt, ohne Linux-Fähigkeiten, beschreibbar nur das Volume `uploads`), eine Datenbank in einem Netz ohne Internetzugang, Speichergrenzen und Kompression im Proxy. Mit einem anderen Reverse Proxy dort gzip oder Brotli einschalten und `text/event-stream` davon ausnehmen.

**3. `.env` ausfüllen**

```bash
openssl rand -hex 32     # SESSION_SECRET
openssl rand -hex 24     # POSTGRES_PASSWORD
```

```ini
BASE_URL=https://board.example.com
SESSION_SECRET=<64 Zeichen>
POSTGRES_PASSWORD=<48 Zeichen>
OIDC_ISSUER=https://auth.example.com/application/o/pinak/
OIDC_CLIENT_ID=<aus dem Anmeldedienst>
OIDC_CLIENT_SECRET=<aus dem Anmeldedienst>

# empfohlen
REVALIDATE_MINUTES=720
OIDC_REQUIRED_GROUP=pinak-users
TRUST_PROXY=<Subnetz des Netzes proxy>

# Sicherung (so in der Vorlage)
COMPOSE_PROFILES=backup
```

`TRUST_PROXY` zeigt `docker network inspect proxy` unter `Subnet`. Ordner, Uhrzeit und Aufbewahrung der Sicherung stehen unter [Updates und Sicherung](04-updates-und-sicherung.md#sicherung). Alle weiteren Einstellungen stehen in der [Konfiguration](03-konfiguration.md).

**4. Anmeldedienst einrichten** wie unter [Anmeldedienst und Zugänge](02-anmeldedienst-und-zugaenge.md). Die Rückruf-Adresse lautet `<BASE_URL>/auth/callback`.

**5. Starten und prüfen**

```bash
docker compose up -d
docker compose logs -f pinak          # bis „Server listening“
docker compose ps                     # pinak, db und backup: healthy
```

Beim ersten Start legt Pinak die Tabellen selbst an.

**6. Erste Anmeldung:** Eine Person aus der Gruppe der Projektleiter legt unter **Projekte → + Neues Projekt** das erste Projekt an, siehe [Projekt leiten](../projekt-leiten/01-projekt-leiten.md). Personen erscheinen in Pinak erst nach ihrer ersten Anmeldung.

## Zum Ausprobieren

Für einen Versuch auf dem eigenen Rechner gibt es `compose.yml` (baut das Image selbst, nur auf `127.0.0.1`) und den Entwicklungsstack mit Test-Anmeldedienst, siehe [Entwickeln](../entwickeln/01-ueberblick.md). Beides ist nicht für den Betrieb gedacht.

## Weiterlesen

- [Anmeldedienst und Zugänge](02-anmeldedienst-und-zugaenge.md)
- [Konfiguration](03-konfiguration.md)
- [Updates und Sicherung](04-updates-und-sicherung.md)
