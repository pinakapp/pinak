# Versionen

> **Für:** alle, besonders Administratoren vor einem Update · **Darum geht es:** was sich mit jeder Version geändert hat und was beim Update zu tun ist

**Auf einen Blick**

- Die aktuelle Version steht unten im Hauptmenü und im Tag des Images `ghcr.io/pinakapp/pinak:<Version>`.
- Jede Version nennt ihren Nutzen und unter **Hinweise für Administratoren** neue Einstellungen, Änderungen an der Datenbank und den Rückweg.
- Updates ergänzen Tabellen und Spalten nur; der Rückweg ist in der Regel die vorige Version.

Das Vorgehen beim Update beschreibt [Updates und Sicherung](betreiben/04-updates-und-sicherung.md#updates).

## 1.3.3 – Aktualisierte Bausteine

- **Pinak bleibt auf aktuellem Stand:** Node.js 26.15.1 im Image sowie neue Fehlerkorrekturen für Server, Texteditor und Oberfläche. An Funktionen und Bedienung ändert sich nichts.
- **Sicherheit:** Der Webserver Fastify 5.12.10 schließt eine Lücke bei Verbindungen über HTTP/2 (GHSA-7qrp-hgc9-5878). Pinak war davon nicht betroffen, weil der Server HTTP/2 nicht verwendet.
- **Hinweise für Administratoren:** Es gibt keine neuen Einstellungen und keine Änderungen an der Datenbank. Der Rückweg ist das Image 1.3.2.

## 1.3.2 – Erste öffentliche Version

- **Pinak ist frei verfügbar:** Quelltext und Image sind öffentlich, die Lizenz ist die GNU Affero General Public License 3.0 (AGPL-3.0). Was erlaubt ist, steht in der Datei `LICENSE`; wie sich Fehler und Wünsche melden lassen, in `CONTRIBUTING.md`.
- **Was Pinak bietet:** Boards mit Listen und Karten in Echtzeit, auch offline und als installierte App am Handy, Projekte mit Rollen, Kalender, Zeiterfassung, Suche, Benachrichtigungen, Kalender-Abo, API-Schlüssel und MCP, eine Schnittstelle für andere Systeme, Export und Import, Oberfläche auf Deutsch und Englisch. Einen Überblick gibt die [Dokumentation](README.md).
- **Hinweise für Administratoren:** Die Einrichtung beschreibt die [Installation](betreiben/01-installation.md). Einen Rückweg auf eine frühere Version gibt es nicht, weil dies die erste veröffentlichte ist.

## Weiterlesen

- [Updates und Sicherung](betreiben/04-updates-und-sicherung.md)
- [Konfiguration](betreiben/03-konfiguration.md)
