# Entwicklung und Tests

> **Für:** Entwickler · **Darum geht es:** Entwicklungsstack, Tests (Smoketest, Browser, Logik), Releases, Dokumentation und Bildschirmfotos

**Auf einen Blick**

- Nach jeder Änderung: `npm run typecheck` und `npm run build`, dann die betroffenen Tests.
- Der Entwicklungsstack unter `dev/` bringt PostgreSQL, einen Test-Anmeldedienst und die App mit.
- `dev/smoke.sh` prüft die Schnittstelle, `dev/e2e` die Oberfläche im Browser samt Barrierefreiheit (Ziel: 0 Verstöße).
- Vor jedem Release: Stack neu bauen, Smoketest, Datenbank leeren und seeden, alle Browser-Tests, erst dann `scripts/release.sh`.
- Die Version steht nur in `package.json` und ist zugleich der Tag des Images.

## Entwicklungsstack

1. Abhängigkeiten installieren und bauen:

```bash
npm install
npm run typecheck
npm run build        # Oberfläche (Vite) und Server (esbuild) nach dist/
```

2. Den Stack starten:

```bash
cd dev
./setup.sh                                          # erzeugt Zertifikate und dev/.env
docker compose -f compose.dev.yml up -d --build     # App unter http://localhost:3000
```

3. Auf dem Rechner mit dem Browser `127.0.0.1 oidc` in `/etc/hosts` eintragen.
4. `http://localhost:3000` öffnen und anmelden. Auf der Seite des Test-Anmeldedienstes ist jeder Name erlaubt; im Feld „claims“ lassen sich Angaben mitgeben, zum Beispiel `{"groups":["pinak-projektleiter"]}`.

Der Stack setzt `REVALIDATE_MINUTES=60`, hohe Grenzen und `SSE_PING_MS=1000`, damit Tests schnell laufen. Die Datenbank leert `TRUNCATE users, boards, projects CASCADE`.

## Tests

| Test | Aufruf | Was geprüft wird |
|---|---|---|
| Smoketest | `dev/smoke.sh` | Mehrere hundert Prüfungen gegen den laufenden Stack, in Abschnitten je Funktion: Anmeldung mit Fehlerpfaden, Rechte-Matrix mit neun Rollen, Konflikte, Verlauf, Zeiten, Anhänge, Sitzungsprüfung, Konfiguration beim Start, Sicherheits-Header. Dauer etwa 15 Minuten. |
| Browser-Tests | `dev/e2e/fresh.sh` (baut den Stack neu, leert, seedet, startet alles) oder `cd dev/e2e && npm run seed && npm run all` | Playwright: Handy und Desktop, Ziehen, Kartendialog, Zeiten, Projekte, zwei Browser gleichzeitig, offline, mit axe-core die Barrierefreiheit. Einzeln mit `--only`, ab einer Datei mit `--from`. |
| Firefox und WebKit | im Playwright-Container, siehe Kopf von `dev/e2e/glass-browsers.mjs` | Darstellung in anderen Browsern |
| Logik | `node dev/<Name>-test.mjs` | ohne Browser und Datenbank, zum Beispiel `datetime`, `recur`, `ics`, `markdown-paste`, `push`, `time-report`, `logsafe`; `dev/merge-test.sh` für die Zusammenführung |
| Upload-Grenzen | `node --test dev/upload-test.mjs` nach `npm run build` | Prüfung der Einstellungen; mit `TEST_DATABASE_URL` zusätzlich echte Uploads in einer eigenen Wegwerf-Datenbank (Konto braucht `CREATEDB`) |
| Texte | `node dev/texts-check.mjs`, `--langs`, `--server` | keine Texte im Code, alle Schlüssel in allen Sprachen, Server-Codes vollständig |
| Sicherheitsprüfung | `dev/audit/run.sh` (leert die Datenbank) | Kopfzeilen, Umgehungen, CSRF, Eingaben, Uploads, Rechte-Fuzzer über alle Routen; Ergebnis zum Durchsehen. Dazu Werkzeuge für Last und Ausfälle (Kopf von `run.sh`). |
| Skripte | `dev/backup-test.sh`, `dev/pg-upgrade-test.sh` | Sicherung mit Probe-Wiederherstellung und Fehlerfällen; Wechsel der Postgres-Hauptversion mit Rückweg |

**Regeln**

- Echte Fehler bekommen einen Regressionstest; neue Oberflächen werden mit axe geprüft.
- In Browser-Tests nie feste Wartezeiten, sondern auf Beobachtbares warten (`quiet`, `until` in `dev/e2e/lib.mjs`). Fehlerfälle über manipulierte Antworten, nie über Testhaken im Code.
- Neue e2e-Dateien gehören in die Liste `ALL` von `dev/e2e/run-all.mjs` und in `dev/e2e/package.json`.
- Neue Datenbankspalten nur additiv in `server/db.ts` (`ALTER TABLE … ADD COLUMN IF NOT EXISTS`), jeder neue Fremdschlüssel mit Index.
- Jede Route prüft Rechte über `guard()`/`can()` und Eingaben mit zod; neue Routen sind für API-Schlüssel gesperrt, bis sie in `KEY_ROUTES` stehen.
- Neue Texte in allen Sprachen; neue Einstellungen in `.env.example`, der [Konfiguration](konfiguration-ausfuehrlich.md) und im Smoketest.

## Releases

Images baut und prüft GitHub Actions, nicht der eigene Rechner.

1. `docs/versionen.md` ergänzen: Abschnitt `## X.Y.Z – Titel` mit Nutzen und „Hinweise für Administratoren“ mit Rückweg. Daraus entstehen die Release-Notizen.
2. Das Release anstoßen:

```bash
scripts/release.sh X.Y.Z     # prüft Typen und Build, setzt die Version, committet, Tag vX.Y.Z; nach Rückfrage Push
```

3. GitHub Actions prüft das Tag (`.github/workflows/release-image.yml`, etwa eine Stunde):
   - `verify.yml`: Typen, Build, Logik-Tests (`dev/*-test.mjs`), Texte, Doku, `dev/smoke.sh` gegen den Dev-Stack und alle Browser-Tests,
   - `npm audit` (HIGH und höher),
   - Trivy auf dem fertigen Image (HIGH/CRITICAL mit verfügbarer Korrektur).

   Scheitern einzelne Browser-Testdateien, wiederholt GitHub nur diese einmal und zeigt eine Warnung „Wackliger Browser-Test“; solche Tests reparieren (meist fehlt ein Warten auf Beobachtbares). Erst wenn alles grün ist, liegt das Image als `ghcr.io/pinakapp/pinak:X.Y.Z`, `X.Y` und `latest` in der GitHub Container Registry. Zuletzt entsteht das GitHub-Release mit den Notizen aus dem Tag.
4. Die Image-Zeile in `compose.example.yaml` auf die neue Version setzen; `security.yml` prüft diese Version jeden Montag erneut.

Bei jedem Push auf `main` und bei Pull Requests läuft `verify.yml` ohne Browser-Tests. Dependabot schlägt wöchentlich Updates vor (`.github/dependabot.yml`). Lokal vorher `dev/smoke.sh` und `dev/e2e/fresh.sh` laufen zu lassen spart Actions-Minuten, wenn etwas kaputt ist; die beiden nie gleichzeitig starten, sie teilen sich die Datenbank.

Die Version in `package.json` ist die einzige Quelle: Die Oberfläche bekommt sie beim Bauen, der Server liefert sie unter `GET /api/version`. Weichen beide ab, zeigt das Hauptmenü „Oberfläche x · Server y“ mit **Neu laden**.

## Dokumentation und Bildschirmfotos

- Jede Änderung an Rechten, Einstellungen, Abläufen oder Texten der Oberfläche pflegt die betroffene Seite unter `docs/` mit.
- Seitenaufbau: „Für … · Darum geht es …“, **Auf einen Blick**, Inhalt, „Weiterlesen“; jedes Thema steht an genau einer Stelle.
- Diagramme sind Mermaid-Blöcke. `dev/docs-check.mjs` prüft Diagramme, Links, Anker und Bilder (Einrichtung im Kopf der Datei).
- Bildschirmfotos entstehen aus dem Entwicklungsstack mit Beispieldaten:

```bash
cd dev/e2e
npm run seed                    # auf leerer Datenbank
node docs-screenshots.mjs       # schreibt nach docs/images/
```

## Weiterlesen

- [Überblick](01-ueberblick.md)
- [Schnittstelle v1](07-schnittstelle-v1.md)
- [Versionen](../../docs/versionen.md)
