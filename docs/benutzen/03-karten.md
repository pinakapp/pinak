# Karten

> **Für:** alle, die Pinak benutzen · **Darum geht es:** Karten anlegen, lesen und bearbeiten, verschieben, mehrere auf einmal ändern, kopieren und wiederholen

**Auf einen Blick**

- Karten anlegen und ändern dürfen **Bearbeiter** und die **Projektleitung**; Betrachter sehen alles, ändern nichts.
- Ein Klick auf eine Karte öffnet den **Kartendialog**. Alles darin wird automatisch gespeichert.
- Die **Beschreibung** hält den aktuellen Stand fest, **Kommentare** das Besprochene, der **Verlauf** jede Änderung.
- Eine Karte lässt sich kopieren oder als Vorlage für **wiederkehrende Karten** nutzen.

## Anlegen

1. Unter einer Liste **+ Karte hinzufügen** wählen (das **+** im Listenkopf legt oben an).
2. In der leeren Karte den Titel eingeben und Enter drücken (am Handy **Hinzufügen**). Die leere Karte bleibt für die nächste offen.
3. Esc schließt sie (am Handy **Abbrechen**).

## Was auf einer Karte steht

![Karten mit Labels, Fälligkeit, Checklisten und Zeiten](../images/board-desktop.png)

| Element | Bedeutung |
|---|---|
| Getönte Marken | die Labels |
| Graue Zeile | Anfang der Beschreibung |
| **Uhr** mit Datum | Fälligkeit: **gelb** = bald fällig, **rot** = überfällig, **grün** = erledigt |
| **Stoppuhr** | gebuchte Zeit, **rot**, wenn der eigene Timer hier läuft |
| **☑ 2/4** | erledigte Punkte der Checklisten; ein Klick zeigt sie zum Abhaken |
| Bild, Büroklammer, Sprechblase | Bilder, Anhänge, Kommentare |
| Runde Symbole rechts | zugeordnete Personen |
| 🔁 | Vorlage einer [wiederkehrenden Karte](#wiederkehrende-karten) |

Die **Kompaktansicht** (Taste **K**) zeigt kleinere Karten mit Labels als Farbstreifen.

## Verschieben

- **Ziehen:** Karte anfassen und ziehen, am Handy erst kurz gedrückt halten.
- **Im Kartendialog:** unter dem Titel **in Liste …** wählen.
- In eine [Endliste](02-boards-und-listen.md#endlisten) oder heraus: Das Häkchen **Erledigt** folgt der Liste.

## Der Kartendialog

![Der Kartendialog am Desktop](../images/karte-desktop.png)

Oben stehen Titel, **in Liste …**, **Beobachten** (Auge) und **Link zur Karte kopieren**. Links folgen Beschreibung, Anhänge und Checklisten, rechts Fälligkeit, Labels, Mitglieder und Zeiterfassung, darunter die Reiter **Kommentare** und **Verlauf**. Am Handy ist der Dialog ein Vollbild mit einklappbaren Bereichen.

| Bereich | So geht es |
|---|---|
| **Titel** | anklicken, ändern, Enter |
| **Beschreibung** | Texteditor mit Überschriften, Listen, Tabellen, Code und Links; eingefügtes Markdown wird formatiert |
| **Anhänge** | **+ Datei hochladen**, Dateien hineinziehen oder Bild einfügen. Bilder lassen sich **Auf der Karte** zeigen. Standardgrenze 25 MB je Datei. |
| **Checklisten** | **+ Neue Checkliste**, **+ Eintrag**, abhaken mit dem Kästchen |
| **Fälligkeit** | Datum und Uhrzeit wählen; daneben das Kästchen **Erledigt** |
| **Labels** | ein Klick setzt oder entfernt ein Label des Boards |
| **Mitglieder** | ein Klick ordnet eine Person zu; sie wird benachrichtigt |
| **Zeiterfassung** | Timer und Zeiteinträge, siehe [Zeiten](05-zeiten.md) |

**Kommentare** sind Notizen mit Zeitstempel. Senden mit **Kommentieren** oder Strg/⌘ + Enter; `@Name` erwähnt eine Person. Markdown wird formatiert. Eigene Kommentare lassen sich bearbeiten und löschen.

Der **Verlauf** zeigt, wer wann was an der Karte geändert hat: Anlegen, Verschieben, Titel, Fälligkeit, Labels, Personen, Checklisten, Anhänge. Ihn kann niemand ändern.

Ganz unten stehen **Kopieren …**, **Wiederholen …**, **Archivieren** und **Karte löschen**.

## Mehrere Karten auf einmal ändern

Ab Bearbeiter lassen sich mehrere Karten eines Boards gemeinsam ändern.

- **Auswählen am Desktop:** Strg/⌘ oder Umschalt + Klick, oder oben **Karten auswählen**.
- **Auswählen am Handy:** oben **Karten auswählen**, dann die Karten antippen.

![Drei ausgewählte Karten und unten die Leiste mit den Aktionen](../images/auswahl-desktop.png)

Die Leiste unten bietet **Verschieben**, **Zuordnen**, **Fälligkeit**, **Archivieren** und **Löschen**; ein Hinweis bietet danach **Rückgängig** an.

## Karte kopieren

**Kopieren …** im Kartendialog legt eine neue Karte an, auch in einem anderen Board. Wählbar ist, was mitkommt: Beschreibung, Checklisten (auf Wunsch wieder offen), Labels, Personen, Fälligkeit, Anhänge. Kommentare, Verlauf und Zeiten bleiben bei der ursprünglichen Karte.

## Wiederkehrende Karten

Für Routinen („jeden Montag Wochenplanung“) legt Pinak zu festen Terminen selbst eine neue Karte an. Die Karte mit der Regel ist die **Vorlage** (🔁).

1. Die Vorlage öffnen und **Wiederholen …** wählen.
2. **Rhythmus** (täglich, werktags, wöchentlich, monatlich, jährlich), **Erste Karte am**, Zielliste und auf Wunsch eine Fälligkeit wählen.
3. Ein **Ende** wählen (nie, Datum oder Anzahl) und **Wiederholung speichern**.

Jede neue Karte übernimmt Titel, Beschreibung, Checklisten, Labels und Personen der Vorlage. In der Vorlage zeigt ein Band die Regel mit **Ändern …** und **Beenden**.

## Weiterlesen

- [Archiv und Papierkorb](04-archiv-und-papierkorb.md)
- [Zusammenarbeiten](06-zusammenarbeiten.md): gleichzeitig bearbeiten, Benachrichtigungen
- [Tastatur](08-tastatur.md)
