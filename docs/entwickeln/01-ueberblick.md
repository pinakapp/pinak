# Überblick für Entwickler

> **Für:** Entwickler · **Darum geht es:** Aufbau, Technologien, Entwicklungsstack, Tests

**Auf einen Blick**

- Pinak ist **ein** Node.js-Server (Fastify, TypeScript) mit PostgreSQL 18 und einer React-Oberfläche, die er selbst ausliefert.
- Die Oberfläche ist eine installierbare Web-App mit Offline-Warteschlange; Änderungen anderer kommen per Server-Sent Events.
- Anmeldung nur über OpenID Connect; Rechte berechnet die Datenbank an einer Stelle.
- Pinak läuft als eine Instanz: Echtzeit-Verteilung und Grenzen liegen im Arbeitsspeicher.

## Aufbau

```mermaid
flowchart LR
  UI["Browser oder App<br/>React, Service Worker, IndexedDB"] -- "HTTPS: /api, SSE" --> PROXY["Reverse Proxy"]
  PROXY --> APP["Pinak-Server<br/>Node.js, Fastify"]
  APP --> DB[("PostgreSQL 18")]
  APP --> VOL[("Volume uploads")]
  APP -- "OpenID Connect" --> IDP["Anmeldedienst"]
```

| Teil | Technologie |
|---|---|
| Server (`server/`) | Node.js 26, Fastify 5, TypeScript, zod, `pg`, `openid-client` |
| Oberfläche (`web/`) | React 19, Vite, Tailwind CSS 4, TanStack Query, dnd-kit, Tiptap |
| Datenbank | PostgreSQL 18 mit `pg_trgm`; fehlende Tabellen und Spalten legt der Server beim Start an (nur additiv) |
| Texte | `web/src/texts/<Sprache>.ts` (Deutsch, Englisch), Server-Texte in `server/texts.ts` |
| Tests | Bash-Smoketest gegen die Schnittstelle, Playwright mit axe-core im Browser, Logik-Tests mit Node |

Schriften und Icons sind selbst gehostet; die Oberfläche lädt nichts von fremden Servern.

## Entwicklungsstack

```bash
npm install
npm run typecheck
npm run build

cd dev
./setup.sh                                          # Zertifikate und dev/.env
docker compose -f compose.dev.yml up -d --build     # App unter http://localhost:3000
```

Auf dem Rechner mit dem Browser `127.0.0.1 oidc` in `/etc/hosts` eintragen. Beim Test-Anmeldedienst ist jeder Name erlaubt; im Feld „claims“ lassen sich Gruppen mitgeben, zum Beispiel `{"groups":["pinak-projektleiter"]}`.

## Tests

| Test | Aufruf |
|---|---|
| Smoketest der Schnittstelle | `dev/smoke.sh` |
| Alle Browser-Tests auf frischem Stand | `dev/e2e/fresh.sh` |
| Einzelne Browser-Tests | `cd dev/e2e && node run-all.mjs --only <Name>` |
| Logik | `node dev/<Name>-test.mjs` |
| Texte in allen Sprachen | `node dev/texts-check.mjs --langs` |
| Dokumentation | `dev/docs-check.mjs` (Einrichtung im Kopf der Datei) |

Nach jeder Änderung `npm run typecheck` und `npm run build`, dann die betroffenen Tests. Neue Oberflächen werden mit axe auf Barrierefreiheit geprüft (Ziel: 0 Verstöße).

Ausführliche Unterlagen zu Datenmodell, Rechtekonzept, Anmeldung, Echtzeit und interner API liegen unter `dev/architektur/`.

## Weiterlesen

- [Schnittstelle v1](02-schnittstelle-v1.md)
- [Installation](../betreiben/01-installation.md)
