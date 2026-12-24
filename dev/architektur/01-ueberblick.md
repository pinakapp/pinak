# Überblick

> **Für:** Entwickler und Administratoren, die den Aufbau verstehen wollen · **Darum geht es:** Bausteine, Technologien, Netze, Aufbau des Repositorys

**Auf einen Blick**

- Pinak ist **ein** Node.js-Server (Fastify, TypeScript) mit PostgreSQL 18 und einer React-Oberfläche, die er selbst ausliefert.
- Die Oberfläche ist eine installierbare Web-App mit Offline-Warteschlange; Änderungen anderer kommen per SSE.
- Anmeldung nur über OpenID Connect, Rechte an einer Stelle in der Datenbank (`board_level`).
- Pinak läuft als eine Instanz: Echtzeit-Verteilung und Grenzen liegen im Arbeitsspeicher.

## Bausteine

```mermaid
flowchart LR
  subgraph Client["Browser oder installierte App (PWA)"]
    UI["React-Oberfläche<br/>Vite, Tailwind, TanStack Query"]
    SW["Service Worker<br/>App-Hülle im Cache"]
    IDB[("IndexedDB<br/>Daten-Cache und Warteschlange")]
    UI --- SW
    UI --- IDB
  end
  subgraph Host["Docker-Host"]
    PROXY["Reverse Proxy<br/>zum Beispiel Traefik"]
    subgraph Stack["Compose-Stack"]
      APP["Pinak-Server<br/>Node.js, Fastify"]
      DB[("PostgreSQL 18")]
      VOL[("Volume uploads<br/>Anhänge")]
    end
  end
  IDP["Anmeldedienst OIDC<br/>zum Beispiel Authentik"]
  UI -- "HTTPS: REST unter /api, SSE" --> PROXY
  PROXY --> APP
  UI -. "Weiterleitung beim Anmelden" .-> IDP
  APP --> DB
  APP --> VOL
  APP -- "Token-Austausch, Sitzungsprüfung" --> IDP
```

| Baustein | Aufgabe |
|---|---|
| **Oberfläche** (`web/`) | Einseitige Anwendung (React). Zeigt Boards, Karten und Dialoge, hält einen Daten-Cache und stellt Änderungen offline in eine Warteschlange. |
| **Service Worker** | Legt die App-Hülle (HTML, Skripte, Schrift) in den Cache, damit die Oberfläche auch ohne Verbindung startet; nimmt geteilte Inhalte und Push-Mitteilungen an. |
| **Pinak-Server** (`server/`) | Liefert die Oberfläche aus, bietet die Schnittstelle unter `/api` (dazu `/api/v1`, `/mcp` und `/kalender/…`), wickelt die Anmeldung unter `/auth` ab und schickt Änderungsmeldungen per SSE. |
| **PostgreSQL** | Speichert alle Daten außer den Dateien. Beim Start legt der Server fehlende Tabellen und Spalten selbst an (additive Migration ohne Werkzeug). |
| **Volume `uploads`** | Hochgeladene Dateien, Vorschaubilder und Hintergrundbilder (`/data/uploads` im Container) |
| **Anmeldedienst** | Ein OpenID-Connect-Anbieter (erprobt mit Authentik). Pinak speichert keine Passwörter. |
| **Reverse Proxy** | Terminiert TLS, komprimiert und leitet an Pinak weiter. Pinak vertraut ihm für die Client-Adresse (`TRUST_PROXY`). |

## Technologien

| Bereich | Eingesetzt |
|---|---|
| Server | Node.js 26, Fastify 5, TypeScript, zod (Eingabeprüfung), Drizzle-Schema und rohe `pg`-Abfragen, `openid-client` 6, `sanitize-html`, Helmet, `@fastify/rate-limit`, `@fastify/multipart`, `web-push` |
| Oberfläche | React 19, Vite, Tailwind CSS 4, TanStack Query, Zustand, dnd-kit (Ziehen), Tiptap (Texteditor), marked (Markdown) |
| Datenbank | PostgreSQL 18 mit `pg_trgm` für die Suche |
| Auslieferung | Docker-Image `ghcr.io/pinakapp/pinak:<Version>` (mehrstufig gebaut, Basis `node:26-alpine`; gebaut und geprüft von GitHub Actions) |
| Tests | Bash-Smoketest gegen die Schnittstelle, Playwright mit axe-core (Barrierefreiheit) im Browser, Logik-Tests mit Node |

Schriften (Inter und DSEG7, SIL OFL) und Icons (Lucide, ISC) sind selbst gehostet bzw. eingebettet. Die Oberfläche lädt keine Inhalte von fremden Servern (strenge Content Security Policy).

## Wichtige Eigenschaften

- **Eine Instanz.** Änderungsmeldungen (SSE) und Grenzen für Anfragen leben im Arbeitsspeicher. Mehrere Pinak-Server hinter einem Lastverteiler sind nicht vorgesehen.
- **Zustand in der Datenbank.** Sitzungen stehen in der Tabelle `sessions`; ein Neustart meldet niemanden ab, Echtzeit-Verbindungen bauen sich selbst wieder auf.
- **Kein eigenes Benutzerverzeichnis.** Personen entstehen beim ersten Login aus den Angaben des Anmeldedienstes (`sub`, Name, E-Mail, Gruppen).
- **Rechte an einer Stelle.** Die Datenbankfunktion `board_level` berechnet für jede Anfrage die Zugriffsstufe (siehe [Rechtekonzept](03-rechtekonzept.md)).
- **Mehrsprachig.** Alle Texte der Oberfläche stehen in `web/src/texts/<Sprache>.ts` (zurzeit Deutsch und Englisch), Server-Texte in `server/texts.ts`; der Server liefert für Fehler nur einen `code`.
- **Container gehärtet.** Schreibgeschütztes Dateisystem, keine zusätzlichen Linux-Fähigkeiten, `no-new-privileges`; beschreibbar sind nur `/tmp` (tmpfs) und das Volume.

## Auslieferung und Netze

```mermaid
flowchart TB
  Internet(("Internet / Netzwerk"))
  T["Reverse Proxy"]
  B["pinak"]
  P[("db")]
  subgraph proxy["Docker-Netz proxy (extern)"]
    T
    B
  end
  subgraph intern["Docker-Netz intern (ohne Internetzugang)"]
    P
  end
  Internet --> T
  T -- "Port 3000" --> B
  B -- "auch in intern" --> P
  B -. "HTTPS ausgehend über proxy" .-> Auth["Anmeldedienst"]
```

Die Datenbank ist nur im internen Netz erreichbar. Der Pinak-Container hängt an beiden Netzen und braucht ausgehendes HTTPS zum Anmeldedienst (und, falls eingeschaltet, zu den Push-Diensten). Eine lauffähige Vorlage steht in `compose.example.yaml`, die Einrichtung beschreibt [Installation](../../docs/betreiben/01-installation.md).

## Aufbau des Repositorys

| Pfad | Inhalt |
|---|---|
| `server/` | `index.ts` (Start, Reihenfolge der Routen, Hintergrundläufe), `config.ts` (Einstellungen), `app.ts` (Fastify, Kopfzeilen, Echtzeit-Meldungen), `core.ts` (Rechte, gemeinsame Prüfungen, Sperren), `history.ts` (Verlauf, Benachrichtigungen), `db.ts` (Migration, Rechtefunktion), `schema.ts` (Drizzle-Schema), `mcp.ts` (MCP-Endpunkt), `texts.ts` und `lang.ts` (Server-Texte), `copy.ts` und `repeat.ts` (Karten kopieren, Wiederholungen), `import.ts` (Projekt wiederherstellen, auch als Befehl `dist/import.js`), `ics.ts`, `push.ts`, `avatar.ts`, `upload-limits.ts`, `upload-links.ts` |
| `server/routes/` | Routen je Bereich: `auth`, `account`, `projects`, `services`, `boards`, `cards`, `bulk`, `repeats`, `trash`, `labels`, `files`, `time`, `comments`, `notifications`, `events`, `feeds`, `export`, `imports`, `v1` |
| `web/src/` | Oberfläche: `App.tsx` (Rahmen, Anmeldeseite), `BoardView.tsx` mit `BoardList.tsx`, `BoardCard.tsx`, `BoardFilter.tsx` und `boardDnd.ts`, `MainMenu.tsx`, `Home.tsx`, `nav.ts` (Adresse und Ansicht), `CardDialog.tsx`, `ManageDialog.tsx`, `ProjectDialog.tsx`, `offline.ts` (Warteschlange), `conflict.ts` und `merge3.ts` (Konflikte), `RichText.tsx` (Editor), `DateTimeField.tsx`, `CalendarView.tsx`, `Comments.tsx`, `History.tsx`, `Inbox.tsx`, `dialogs.tsx`, `ui.tsx`, `texts/` (Sprachen) |
| `web/public/` | Service Worker, Manifest, App-Symbole |
| `scripts/` | `release.sh` (Release vorbereiten), `backup-db.sh` (Sicherung), `pg-upgrade.sh` (Postgres-Hauptversion wechseln), `revoke-sessions.sh` (Sitzungen einer Person beenden) |
| `dev/` | Entwicklungsstack, `smoke.sh`, Logik-Tests (`*-test.mjs`), `e2e/` (Browser-Tests), `audit/` (Sicherheitsprüfung), `docs-check.mjs`, `texts-check.mjs` |
| `docs/` | Diese Dokumentation |

## Weiterlesen

- [Datenmodell](02-datenmodell.md)
- [Rechtekonzept](03-rechtekonzept.md)
- [Entwicklung und Tests](08-entwicklung-und-tests.md)
