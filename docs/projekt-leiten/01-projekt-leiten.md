# Projekt leiten

> **Für:** Projektleiter · **Darum geht es:** die Rolle der Projektleitung, Projekt anlegen und verwalten, Boards anlegen, Personen aufnehmen, Anbindungen, typische Abläufe

**Auf einen Blick**

- Ein **Projekt** fasst Boards zusammen. Personen kommen direkt **in Boards**, als **Bearbeiter** oder **Betrachter**.
- Die **Projektleitung** ist automatisch in allen Boards ihres Projekts und sieht alle Inhalte. Sie gestaltet Boards, Listen, Labels und nimmt Personen auf.
- Leiten kann nur, wer im Anmeldedienst in der **Gruppe der Projektleiter** ist. Ohne die Gruppe **ruht** die Leitung.
- Jedes Projekt braucht mindestens eine wirksame Leitung.
- Pinak kennt eine Person erst nach ihrer **ersten Anmeldung**.

![Die Startseite mit zwei Projekten](../images/startseite-projekte.png)

## Projekt anlegen

1. Im Hauptmenü **Projekte** wählen.
2. Ins Feld **+ Neues Projekt** den Namen tippen und Enter drücken. Wer anlegt, leitet das Projekt.
3. Auf der Startseite im Abschnitt des Projekts mit **+ Neues Board** das erste Board anlegen.

Ein neues Board startet mit den Listen „Zu erledigen“, „In Arbeit“ und „Erledigt“. Welche davon [Endlisten](../benutzen/02-boards-und-listen.md#endlisten) sind, legt das Menü **…** im Listenkopf fest.

## Projekt verwalten

Das **Regler-Symbol** neben dem Projektnamen (Hauptmenü oder Startseite) öffnet **Projekt verwalten**.

![Projekt verwalten, Reiter Einstellungen](../images/projekt-einstellungen.png)

| Reiter | Inhalt |
|---|---|
| **Einstellungen** | Projektname, **Zeiterfassung verwenden** (neue Projekte starten ohne), **Zeiten nach Personen auswerten**, [Projekt exportieren](03-auswerten-und-exportieren.md#export-und-wiederherstellen), Projekt löschen |
| **Boards** | alle Boards des Projekts, **Board hinzufügen** |
| **Leitung** | weitere Leitungen ernennen, Leitung entziehen oder abgeben |
| **Mitglieder** | wer in welchem Board mit welcher Rolle ist; **Aus dem Projekt nehmen** entfernt eine Person aus allen Boards |
| **Anbindungen** | Zugänge für andere Systeme (wenn der Betreiber die Schnittstelle v1 eingeschaltet hat) |

Ein Projekt lässt sich erst löschen, wenn es keine Boards mehr hat. Ein Board löscht man unter **Board verwalten → Board → Gefahrenzone**.

## Personen ins Board aufnehmen

1. Im Board die **Avatare** oben rechts öffnen.
2. Die Person mit **Name oder E-Mail suchen …** finden.
3. **Bearbeiter** (arbeitet mit Karten) oder **Betrachter** (liest nur) wählen und **Hinzufügen** klicken.

Fehlt jemand in den Vorschlägen, hat sich die Person noch nie angemeldet. Darunter lässt sich die Rolle ändern oder eine Person entfernen. Soll jemand Listen, Labels und Personen mitgestalten, die Person zur Leitung ernennen.

## Anbindungen

Eine **Anbindung** ist ein Zugang für ein anderes System, zum Beispiel ein Monitoring, das bei einem Ausfall eine Karte anlegt. Sie hängt an keiner Person und läuft weiter, wenn jemand das Team verlässt.

1. **Projekt verwalten → Anbindungen** öffnen, Namen eingeben.
2. Je Board **Betrachter** oder **Bearbeiter** wählen und **Anbindung anlegen**.
3. **Schlüssel erzeugen** und sofort ins andere System kopieren; er erscheint nur einmal.

Wie ein System die Schnittstelle nutzt, steht unter [Schnittstelle v1](../entwickeln/02-schnittstelle-v1.md).

## Typische Abläufe

**Neues Team starten:** alle einmal anmelden lassen → Projekt anlegen → Boards anlegen → Listen, Endliste, Labels und Aussehen einrichten → Personen aufnehmen → bei Bedarf die Listen sperren.

**Leitung übergeben:** Die Nachfolge muss in der Gruppe der Projektleiter sein. Unter **Leitung** ernennen, prüfen, dass nicht „Leitung ruht“ dabei steht, dann bei sich selbst **Abgeben**.

**Person geht:** **Mitglieder → Aus dem Projekt nehmen**; ihre Karten bleiben, ihre Zuordnungen enden. Verlässt sie die Organisation, sperrt der Administrator ihr Konto im Anmeldedienst.

**Gast soll nur lesen:** in genau die passenden Boards als **Betrachter** aufnehmen.

**Projekt abschließen:** zum Aufbewahren alle Personen auf **Betrachter** stellen; zum Aufräumen exportieren, Boards löschen, dann das Projekt löschen.

| Problem | Lösung |
|---|---|
| **+ Neues Projekt** fehlt | nicht in der Gruppe der Projektleiter, oder seit der Zuweisung nicht neu angemeldet |
| „Leitung ruht“ | die Gruppe der Projektleiter fehlt; den Administrator fragen |
| **Abgeben** ist gesperrt | letzte wirksame Leitung; zuerst eine weitere ernennen |

## Weiterlesen

- [Board verwalten](02-board-verwalten.md)
- [Auswerten und exportieren](03-auswerten-und-exportieren.md)
- [Wer darf was](../rechte.md)
