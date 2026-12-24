# Zusammenarbeiten

> **Für:** alle, die Pinak benutzen · **Darum geht es:** Mitglieder, gleichzeitig bearbeiten, offline arbeiten, Benachrichtigungen und Push, Inhalte vom Handy an Pinak teilen

**Auf einen Blick**

- Änderungen anderer erscheinen **sofort**, ohne neu zu laden.
- Schreiben zwei Personen gleichzeitig an derselben Beschreibung, führt Pinak beide Fassungen zusammen oder fragt nach. Nichts wird still überschrieben.
- **Offline** gehen viele Änderungen weiter; sie werden gesendet, sobald die Verbindung zurück ist.
- **Benachrichtigungen** melden Erwähnungen, Zuordnungen, Kommentare und Änderungen, auf Wunsch als **Push** aufs Gerät.

## Mitglieder

Ein Klick auf die Avatare in der Kopfzeile zeigt die Mitglieder mit ihrer Rolle: **Bearbeiter** (alles mit Karten) oder **Betrachter** (nur lesen). Personen aufnehmen kann nur die Projektleitung; mit **Verlassen** nimmt sich jede Person selbst aus dem Board.

![Mitgliederliste eines Boards](../images/board-mitglieder.png)

## Gleichzeitig bearbeiten

- Ändern zwei Personen **verschiedene Felder** einer Karte, bleiben beide Änderungen erhalten.
- An der **Beschreibung** führt Pinak Änderungen an verschiedenen Absätzen zusammen. Bei demselben Absatz fragt Pinak, welche Fassung gilt; empfohlen ist **Beide Fassungen untereinander behalten**.
- Beim **Titel** fragt Pinak beim Speichern nach, wenn ihn jemand währenddessen geändert hat.

![Dialog bei einem Bearbeitungskonflikt](../images/konflikt.png)

## Offline arbeiten

Ohne Verbindung lassen sich geladene Boards lesen und Karten anlegen, verschieben, ändern, abhaken und kommentieren. Anhänge, Labels, Zuordnungen, Checklisten anlegen und die Zeiterfassung brauchen eine Verbindung.

Unten zeigt eine Anzeige, wie viele Änderungen auf Synchronisierung warten. Ist die Verbindung zurück, sendet Pinak sie in der richtigen Reihenfolge.

## Benachrichtigungen

Gibt es Ungelesenes, steht eine rote Zahl am Hauptmenü; **Benachrichtigungen** öffnet die Liste.

| Anlass | Wer sie bekommt |
|---|---|
| Erwähnung (`@Name`) | die erwähnte Person |
| Zuordnung zu einer Karte | die zugeordnete Person |
| Kommentar oder Änderung an einer Karte | wer zugeordnet ist oder sie **beobachtet** (Auge im Kartendialog) |
| Fällige Karten | jeden Morgen eine Zusammenfassung |

Eigene Änderungen meldet Pinak nicht. Unter **Mein Konto → Benachrichtigungen** lassen sich die Anlässe einzeln abschalten. E-Mails verschickt Pinak nicht.

### Push-Mitteilungen

Wenn der Betreiber Push eingerichtet hat: **Mein Konto → Benachrichtigungen → Push auf diesem Gerät einschalten**. Am iPhone geht Push nur in der [installierten App](01-erste-schritte.md#als-app-installieren). Pinak hält eine Ruhezeit ein (Standard 20:00 bis 7:00 und Wochenende) und schickt höchstens 10 Mitteilungen am Tag.

## Vom Handy teilen

**Android:** Die installierte App steht im Teilen-Menü anderer Apps. Text, Links, Fotos und Dateien werden eine neue Karte oder kommen an eine bestehende.

**iPhone und iPad:** iOS bietet Web-Apps im Teilen-Menü nicht an. Zwei Kurzbefehle übernehmen das mit einem [API-Schlüssel](07-konto-und-anbindungen.md#api-schlüssel):

- **Pinak Text** für Text und Links,
- **Pinak Datei** für Fotos, Videos, PDFs und andere Dateien.

Beim Übernehmen fragt ein Kurzbefehl nach der Adresse von Pinak (ohne `/` am Ende) und dem Schlüssel `pk_…`.

<details>
<summary>Kurzbefehle selbst bauen (iOS 27)</summary>

Aktionen kommen über das Suchfeld unten im Editor hinzu. „Variable“ heißt: das Ergebnis einer früheren Aktion auswählen.

**Anlegen (für beide gleich):**

1. In der App **Kurzbefehle** auf **+** tippen, dann oben rechts **Bearbeiten**.
2. Oben auf den Namen tippen: **Umbenennen** (zum Beispiel **Pinak Text**) und **Symbol wählen**.
3. Erste Aktion **Text**, Inhalt: der eigene Schlüssel `pk_…`.
4. Zweite Aktion **Text**, Inhalt: die Adresse von Pinak, ohne `/` am Ende.

Jede Aktion **Inhalte von URL abrufen** bekommt denselben Header: aufklappen, unter **Header** den Schlüssel `Authorization` mit dem Wert `Bearer ` (mit Leerzeichen) und der Variable aus Schritt 3. `Adresse` steht unten für die Variable aus Schritt 4.

**Pinak Text:**

| # | Aktion | Einstellung |
|---|---|---|
| 5 | **Aus Menü auswählen** | Frage „Wohin?“, Punkte **Neue Karte** und **Zu bestehender Karte** |
| | *im Punkt „Neue Karte“:* | |
| 6 | **Inhalte von URL abrufen** | `Adresse` + `/api/share/lists`, Header |
| 7 | **Wörterbuchwert abrufen** | **Alle Schlüssel** in **Inhalt der URL** (aus 6) |
| 8 | **Aus Liste auswählen** | Liste: **Wörterbuchwert** (aus 7), Frage „Board und Liste“ |
| 9 | **Wörterbuchwert abrufen** | **Wert** für **Ausgewähltes Objekt** (aus 8) in **Inhalt der URL** (aus 6) |
| 10 | **Nach Eingabe fragen** | Frage „Titel der neuen Karte“, Standardantwort „Neue Textkarte“ |
| 11 | **Inhalte von URL abrufen** | `Adresse` + `/api/lists/` + Wörterbuchwert (aus 9) + `/cards`; **POST**; Header; **JSON** mit `title` = **Eingabe bereitgestellt** (aus 10) und `text` = **Kurzbefehleingabe** |
| | *im Punkt „Zu bestehender Karte“:* | |
| 12 | **Nach Eingabe fragen** | Frage „Karte suchen (leer = Liste der neuesten)“ |
| 13 | **Inhalte von URL abrufen** | `Adresse` + `/api/share/cards?q=` + **Eingabe bereitgestellt** (aus 12), Header |
| 14 | **Wörterbuchwert abrufen** | **Alle Schlüssel** in **Inhalt der URL** (aus 13) |
| 15 | **Aus Liste auswählen** | Liste: **Wörterbuchwert** (aus 14), Frage „Welche Karte?“ |
| 16 | **Wörterbuchwert abrufen** | Wert für **Ausgewähltes Objekt** (aus 15) in **Inhalt der URL** (aus 13) |
| 17 | **Inhalte von URL abrufen** | `Adresse` + `/api/cards/` + Wörterbuchwert (aus 16) + `/text`; **POST**; Header; **JSON** mit `text` = **Kurzbefehleingabe** |
| | *nach „Menü beenden“:* | |
| 18 | **Mitteilung anzeigen** | „In Pinak abgelegt“ |

Zum Schluss im Block **„… von … erhalten“** ganz oben **Share-Sheet** wählen, im ersten Feld nur **Text** und **URLs**, und **Wenn es keine Eingabe gibt: Anhalten**.

**Pinak Datei** (Schritte 1 bis 4 wie oben, Name **Pinak Datei**):

| # | Aktion | Einstellung |
|---|---|---|
| 5–10 | wie bei Pinak Text | Standardantwort in 10: „Neue Fotokarte“ |
| 11 | **Inhalte von URL abrufen** | `Adresse` + `/api/lists/` + Wörterbuchwert (aus 9) + `/cards`; **POST**; Header; **JSON** mit `title` = **Eingabe bereitgestellt** (aus 10) |
| 12 | **Wörterbuchwert abrufen** | Wert für `id` in **Inhalt der URL** (aus 11) |
| 13 | **Variable festlegen** | Name `Karte`, Wert: Wörterbuchwert (aus 12) |
| | *im Punkt „Zu bestehender Karte“:* | |
| 14–18 | wie 12–16 bei Pinak Text | |
| 19 | **Variable festlegen** | Name `Karte`, Wert: Wörterbuchwert (aus 18) |
| | *nach „Menü beenden“:* | |
| 20 | **Mit jedem Objekt aus … wiederholen** | **Kurzbefehleingabe** |
| 21 | ↳ **Inhalte von URL abrufen** | `Adresse` + `/api/cards/` + `Karte` + `/attachments`; **POST**; Header; **Formular** mit Feld `file`, Typ **Datei**, Wert **Wiederholungsobjekt** |
| 22 | **Wiederholung beenden** | |
| 23 | **Mitteilung anzeigen** | „In Pinak abgelegt“ |

Im Block **„… von … erhalten“**: **Share-Sheet**, im ersten Feld **Bilder**, **Medien**, **Dateien** und **PDFs**, **Wenn es keine Eingabe gibt: Anhalten**.

**Weitergeben:** **ⓘ** → **Importfragen** → je eine Frage für das Textfeld aus Schritt 4 (Adresse) und aus Schritt 3 (API-Schlüssel) hinzufügen. Beide Felder leeren, dann über den Namen → **Teilen** den iCloud-Link erzeugen. So enthält der Link weder Schlüssel noch Adresse.

</details>

## Weiterlesen

- [Mein Konto und Anbindungen](07-konto-und-anbindungen.md)
- [Wer darf was](../rechte.md)
