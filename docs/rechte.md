# Wer darf was

> **Für:** alle · **Darum geht es:** die Rechte in Pinak auf einer Seite, vom Betrachter bis zum Administrator

**Auf einen Blick**

- Drei Rollen im Board: **Betrachter** lesen, **Bearbeiter** arbeiten mit Karten, die **Projektleitung** gestaltet Boards und nimmt Personen auf.
- Projekte anlegen und leiten darf nur, wer im Anmeldedienst in der Gruppe der Projektleiter ist.
- **Administratoren** sehen die Struktur aller Projekte, aber keine Karteninhalte, Anhänge oder Zeiten.
- Zeiten sieht jede Person nur von sich; die Projektleitung sieht alle ihres Projekts.

Rechte hängen an der **Gruppe im Anmeldedienst** (Voreinstellung `pinak-users`, `pinak-projektleiter`, `pinak-admins`) und an der **Rolle im Board**. Zu einem Projekt gehört, wer in mindestens einem seiner Boards ist.

## Im Board

| Aktion | Betrachter | Bearbeiter | Projektleitung |
|---|:-:|:-:|:-:|
| Board, Karten, Anhänge, Kommentare und Verlauf ansehen | ✔ | ✔ | ✔ |
| Eigene Ansicht: Filter, Kompaktansicht, Sortieren | ✔ | ✔ | ✔ |
| Eigene Farben (nur für sich) | ✔ | ✔ | – (legt sie für alle fest) |
| Benachrichtigungen, Push, Kalender-Abo | ✔ | ✔ | ✔ |
| Karten anlegen, ändern, verschieben, archivieren, löschen | – | ✔ | ✔ |
| Checklisten, Labels und Personen an Karten setzen | – | ✔ | ✔ |
| Anhänge hochladen, Kommentare schreiben | – | ✔ | ✔ |
| Gelöschte Karten wiederherstellen | – | ✔ | ✔ |
| Eigene Zeit buchen und ändern | – | ✔ | ✔ |
| Zeiten **aller** Personen sehen und korrigieren | – | – | ✔ |
| Kommentare anderer löschen | – | – | ✔ |
| Papierkorb endgültig leeren | – | – | ✔ |
| Listen, Labels, Aussehen und Name des Boards, Listen sperren | – | – | ✔ |
| Sich selbst aus dem Board nehmen | ✔ | ✔ | – (gibt die Leitung ab) |
| Personen aufnehmen, Rollen ändern, entfernen | – | – | ✔ |
| Board anlegen und löschen | – | – | ✔ |

Die Projektleitung ist automatisch in allen Boards ihres Projekts. E-Mail-Adressen anderer sieht nur sie. Wer aus dem Projekt genommen wird, verliert alle seine Boards; Karten und Zeiten bleiben erhalten.

## Im Projekt

| Aktion | Person in einem Board | Projektleitung | Administrator |
|---|:-:|:-:|:-:|
| Boards des Projekts sehen | nur die eigenen | alle | nur die Namen |
| Sehen, wer in welchem Board ist | – | ✔ | ✔ |
| Weitere Leitungen ernennen | – | ✔ | nur bei verwaisten Projekten |
| Projekt umbenennen, Zeiterfassung schalten, exportieren, löschen | – | ✔ | – |
| Neues Projekt anlegen, aus Export wiederherstellen | – | mit der Gruppe der Projektleiter | mit der Gruppe der Projektleiter |

Die Leitung wirkt nur zusammen mit der Gruppe der Projektleiter; ohne sie „ruht“ sie. Die letzte wirksame Leitung kann nicht abgeben. Administratoren öffnen keine Boards; ein Projekt ohne wirksame Leitung (verwaist) bekommt von ihnen eine neue, aber nur aus der Gruppe der Projektleiter.

## API-Schlüssel und Anbindungen

Ein [API-Schlüssel](benutzen/07-konto-und-anbindungen.md#api-schlüssel) handelt als die Person, der er gehört, aber enger: genau ein Projekt, höchstens Bearbeiter, Karten löschen nur mit Erlaubnis. Listen, Labels, Personen, Papierkorb und Zeiten verwaltet er nie, Karten kopiert er nicht.

Eine [Anbindung](projekt-leiten/01-projekt-leiten.md#anbindungen) ist ein Zugang für ein anderes System ohne Person dahinter. Sie sieht nur die gewählten Boards, als Betrachter oder Bearbeiter, und arbeitet nur über die [Schnittstelle v1](entwickeln/02-schnittstelle-v1.md). Anbindungen verwaltet nur die Projektleitung.

## Kalender-Abo

Ein [Kalender-Abo](benutzen/07-konto-und-anbindungen.md#kalender-abo) liefert nur lesend die offenen Karten mit Fälligkeit aus Boards, die die Person beim Abruf sieht. Wer die Adresse kennt, sieht diese Termine.

## Weiterlesen

- [Projekt leiten](projekt-leiten/01-projekt-leiten.md)
- [Anmeldedienst und Zugänge](betreiben/02-anmeldedienst-und-zugaenge.md)
