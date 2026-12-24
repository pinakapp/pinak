# Pinak

Selbst gehostete Kanban-Anwendung für Teams: **Boards**, **Listen** und **Karten**, gegliedert in **Projekte**. Pinak läuft im Browser, lässt sich als App installieren, aktualisiert sich live und funktioniert in Teilen auch offline. Die Anmeldung läuft über OpenID Connect (getestet mit Authentik). Die Oberfläche gibt es auf Deutsch und Englisch, die Dokumentation ist deutsch.

![Ein Board in Pinak](docs/images/board-desktop.png)

## Funktionen

- **Boards in Echtzeit:** Karten ziehen und ablegen mit Maus, Touch oder Tastatur, Änderungen erscheinen sofort bei allen
- **Karten mit allem Nötigen:** Beschreibung, Checklisten, Anhänge, Labels, Fälligkeit, Personen, Kommentare, Verlauf
- **Projekte und Rollen:** Projektleitung, Bearbeiter und Betrachter
- **Überblick:** Suche, Filter, Kalender, Benachrichtigungen, Zeiterfassung
- **Unterwegs:** als App installierbar, für das Handy gestaltet, in Teilen offline
- **Anbindungen:** API-Schlüssel, Schnittstelle für andere Systeme, MCP, Kalender-Abo
- **Eigene Daten:** selbst gehostet, Export und Import, Anmeldung über OpenID Connect

## Dokumentation

Die Dokumentation liegt unter **[docs/](docs/README.md)**:

| Zielgruppe | Einstieg |
|---|---|
| Benutzer (auch Betrachter) | [Erste Schritte](docs/benutzen/01-erste-schritte.md) |
| Projektleiter | [Projekt leiten](docs/projekt-leiten/01-projekt-leiten.md) |
| Administratoren | [Installation](docs/betreiben/01-installation.md) |
| Entwickler | [Überblick](docs/entwickeln/01-ueberblick.md) |

## Schnellstart (Produktion)

Voraussetzungen: Docker mit Compose, ein Reverse Proxy mit HTTPS, ein OpenID-Connect-Anbieter.

```bash
cp compose.example.yaml compose.yaml     # Host, Image-Version und Netze anpassen
cp .env.example .env                     # Geheimnisse und Anbieter eintragen
docker compose up -d
```

Schritt für Schritt, auch mit der Einrichtung des Anmeldedienstes: [Installation](docs/betreiben/01-installation.md).

Das Image heißt `ghcr.io/pinakapp/pinak:<Version>`. Immer eine feste Version verwenden, nie `latest`.

## Entwicklung

Aufbau, Entwicklungsstack und Tests beschreibt der [Überblick für Entwickler](docs/entwickeln/01-ueberblick.md), Fehler und Wünsche melden: [CONTRIBUTING.md](CONTRIBUTING.md).

## Lizenz

Copyright (c) 2026 Die Pinak-Autoren. Pinak ist freie Software unter der **GNU Affero General Public License, Version 3** (AGPL-3.0-only, Volltext in [LICENSE](LICENSE)), ohne jede Gewährleistung. Wer eine geänderte Fassung anderen über das Netz anbietet, muss ihnen auch den geänderten Quelltext zugänglich machen.

Enthalten sind die Schriften [Inter](web/src/fonts/Inter-OFL.txt) und [DSEG7 Classic](web/src/fonts/DSEG-OFL.txt) (SIL Open Font License) sowie Icons aus [Lucide](web/src/icons.LICENSE.txt) (ISC-Lizenz).
