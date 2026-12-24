# Echtzeit, Offline-Betrieb und Bearbeitungskonflikte

> **Für:** Entwickler · **Darum geht es:** wie Pinak Änderungen live verteilt (SSE), offline zwischenspeichert und gleichzeitige Änderungen zusammenführt

**Auf einen Blick**

- Jedes offene Board hält eine SSE-Verbindung; der Server meldet nur „geändert“, die Oberfläche lädt über die normale Schnittstelle nach.
- Unveränderte Boards beantwortet der Server mit `304` über ein ETag, ohne Datenbank.
- Änderungen gehen sofort in eine Warteschlange in IndexedDB und werden in Reihenfolge gesendet; neue Karten und Listen tragen eine Kennung vom Gerät.
- Grundsatz „letzter Schreiber gewinnt, je Feld“; Titel und Beschreibung haben zusätzlich eine Konflikterkennung mit Drei-Wege-Zusammenführung.
- Verteilung und Zähler liegen im Arbeitsspeicher: nur eine Server-Instanz.

## Echtzeit-Aktualisierung (SSE)

Jedes geöffnete Board hält eine Verbindung zu `GET /api/boards/:id/events` (Server-Sent Events). Wenn irgendjemand etwas am Board ändert, sendet der Server eine Meldung ohne Inhalt. Die Oberfläche lädt daraufhin das Board und die geöffnete Karte neu; betrifft die Änderung auch die Boardliste (Name, Icon, Hintergrund, Mitglieder oder Rollen), heißt die Meldung `board`, und nur dann lädt die Oberfläche auch die Boardliste neu.

```mermaid
sequenceDiagram
  participant A as Browser Alice
  participant S as Pinak-Server
  participant B as Browser Bob
  A->>S: Verbindung zu /api/boards/ID/events
  B->>S: Verbindung zu /api/boards/ID/events
  A->>S: PATCH /api/cards/ID (Karte ändern)
  S-->>A: 204 Änderung gespeichert
  S-->>B: Meldung "Board hat sich geändert"
  B->>S: GET /api/boards/ID und GET /api/cards/ID
  S-->>B: aktueller Stand
  Note over B: Bob sieht die Änderung ohne Neuladen
```

- Die Meldung enthält **keine Inhalte**, nur den Hinweis „neu laden“. Der Abruf läuft über die normale Schnittstelle mit allen Rechteprüfungen.
- **Gebündelt:** Die erste Änderung eines Boards meldet der Server sofort. Weitere Änderungen innerhalb der nächsten 250 ms sammelt er und meldet sie am Ende des Fensters als eine Meldung. Beim Ziehen, beim Abhaken mehrerer Punkte oder bei Massenänderungen über die Schnittstelle lädt so nicht jeder Zuschauer für jede Einzeländerung das ganze Board neu (gemessen: 6 schnelle Änderungen ergeben 2 statt 6 Meldungen). Eine einzelne Änderung kommt ohne Verzögerung an.
- Alle 25 Sekunden (`SSE_PING_MS`) sendet der Server einen Ping als Ereignis `ping` mit dem Takt in Millisekunden, den ersten gleich beim Öffnen. Dabei prüft er für alle offenen Verbindungen in einer Abfrage, ob Sitzung und Mitgliedschaft noch gelten, und schließt die Verbindung sonst. Nach dem Abmelden oder Entfernen aus dem Board endet die Aktualisierung also innerhalb weniger Sekunden.
- **Benachrichtigungen:** Über dieselbe Verbindung meldet der Server `inbox`, wenn für die angemeldete Person eine [Benachrichtigung](../../docs/benutzen/06-zusammenarbeiten.md) entsteht, gelesen wird oder verschwindet (ein Kanal je Person im selben Arbeitsspeicher-Verteiler). Die Oberfläche lädt dann nur die Benachrichtigungen neu, nicht das Board. Gemeldet wird erst nach der Antwort der auslösenden Anfrage (`onResponse`), wenn deren Transaktion abgeschlossen ist. Ohne offenes Board (Startseite) und als Rückfall fragt die Oberfläche die Zahl beim Fokus und jede Minute ab, solange das Fenster sichtbar ist. Abfrage-Schlüssel stehen unter `['notifications']`, Beobachten unter `['watch', id]` und die Einstellungen unter `['notify-prefs']`, nie unter `['card']`.
- Je Person sind höchstens 20 gleichzeitige Verbindungen erlaubt (sonst 429).
- Der Browser baut abgebrochene Verbindungen selbst neu auf; danach lädt die Oberfläche Board und Karten nach (in der Zwischenzeit verpasste Meldungen).
- **Herzschlag:** Eine Verbindung, die nur noch schweigt, meldet der Browser nicht als abgebrochen (zum Beispiel Zug-WLAN im Tunnel). Bleibt der Ping länger als zweimal den Takt plus 5 Sekunden aus, prüft die Oberfläche die [Verbindung](#verbindung-erkennen) und baut die Echtzeit-Verbindung neu auf, sobald der Server erreichbar ist (`BoardView.tsx`).
- **Unverändert = 304:** `GET /api/boards/:id` liefert ein `ETag` und `Cache-Control: private, no-cache`. Der Browser fragt beim nächsten Laden mit `If-None-Match`; hat sich nichts geändert, antwortet der Server mit `304` ohne Datenbankabfragen (gemessen 4 ms statt 0,5 s bei 20.000 Karten). Das ETag setzt sich aus einem Stand je Board (zählt bei jeder Meldung und bei persönlichen Einstellungen hoch), einem Stand der Personendaten (Anmeldung, geänderte Gruppen), der Stufe und der Person zusammen; ein Neustart macht alle ungültig. Wer die Datenbank von Hand ändert, sieht das im Browser erst nach der nächsten Änderung am Board oder einem Neustart.
- Die Verteilung läuft im Arbeitsspeicher des Servers. Deshalb ist nur **eine** Server-Instanz vorgesehen.

### Push-Mitteilungen

Eine Benachrichtigung kann zusätzlich als [Push-Mitteilung](../../docs/benutzen/06-zusammenarbeiten.md) aufs Gerät gehen (Web Push mit VAPID und `aes128gcm`, Bibliothek `web-push`, Logik in `server/push.ts`, Test `node dev/push-test.mjs`). Grundsatz: niemand wird überhäuft.

- **Wann entschieden wird:** nach dem Commit der Änderung (`onResponse`-Hook mit den Empfängern aus `req.inbox`, ebenso nach der Zusammenfassung der Fälligkeiten) und jede Minute (Ende eines Zeitfensters, Neustart). Je Person nie gleichzeitig (Warteschlange im Prozess und Sperre der Zeile in `push_prefs`); gesendet wird erst nach dem Ende der Transaktion.
- **Kandidaten:** ungelesene, noch nicht entschiedene Meldungen der Arten `mention`, `member`, `due_digest` mit eingeschaltetem Anlass, aus Boards, die die Person sieht, jünger als das erste Gerät und als `PUSH_GAP_MINUTES` + 15 Minuten.
- **Bremsen** (in dieser Reihenfolge): Ruhezeit der Person und „Pinak sichtbar offen“ (die Oberfläche fragt die Zahl der ungelesenen jede Minute mit `?seen=1` ab und meldet das Verlassen über `/api/push/away`) verwerfen; Tagesgrenze `PUSH_DAILY_MAX`; im Zeitfenster nach einer Mitteilung mit Ton wird gesammelt (eine Erwähnung darf einmal durch); danach geht das Gesammelte still als eine Mitteilung; zu einer Karte mit noch ungelesener Mitteilung mit Ton geht die neue still. Je Karte ersetzt der Service Worker die Mitteilung über `tag`, der Push-Dienst über `Topic`.
- **Zustellung:** an alle Geräte der Person, `TTL` 24 Stunden, `Urgency` hoch für Erwähnung und Zuordnung; `404`/`410` entfernt das Abo, `429`/`5xx`/Zeitüberschreitung ergibt einen zweiten Versuch. Nur an erlaubte Dienste (`PUSH_HOSTS`), ins Protokoll nur der Host.
- **Gerät:** `sw.js` zeigt die Mitteilung (`push`), setzt die Zahl am App-Symbol und öffnet beim Tippen die Karte (`notificationclick`); `web/src/push.ts` schaltet ein und aus, `usePushWatch` schließt Mitteilungen zu gelesenen Meldungen. Abmelden trägt das Gerät vorher aus.

## Offline-Betrieb

Pinak ist eine installierbare Web-App (PWA). Die Oberfläche startet auch ohne Verbindung, geöffnete Boards bleiben lesbar, und viele Änderungen lassen sich offline machen. Sie werden später in der richtigen Reihenfolge gesendet.

```mermaid
flowchart TD
  E["Änderung in der Oberfläche"] --> L["sofort lokal anzeigen<br/>(Daten-Cache)"]
  L --> W0["in die Warteschlange legen<br/>(IndexedDB)"]
  W0 --> Q{"online und keine<br/>älteren Änderungen?"}
  Q -- ja --> S["an den Server senden"]
  S --> R{"Antwort"}
  R -- "Erfolg" --> Done["aus der Warteschlange entfernen"]
  R -- "409 bei Titel oder Beschreibung" --> K["Konflikt lösen, erneut senden"]
  R -- "anderer 4xx-Fehler" --> X["entfernen, Meldung anzeigen,<br/>Daten neu laden"]
  R -- "5xx, 401, kein Netz oder<br/>keine Antwort nach 8 s" --> W
  Q -- nein --> W["bleibt in der Warteschlange"]
  W --> F["senden, sobald die Verbindung wieder da ist<br/>in der Reihenfolge der Änderungen<br/>zusätzlich Prüfung alle 15 Sekunden"]
  F --> R2{"Antwort"}
  R2 -- "Erfolg" --> D2["aus der Warteschlange entfernen"]
  R2 -- "409 bei Titel oder Beschreibung" --> K
  R2 -- "anderer 4xx-Fehler" --> Z["verwerfen und als nicht<br/>übernommen zählen"]
  R2 -- "5xx oder 401" --> F
```

Die Änderung steht schon vor dem Senden in der Warteschlange und wird erst nach der Antwort entfernt. Hängt die Anfrage und wird die App geschlossen, geht sie so nicht verloren. Ein doppeltes Senden ist harmlos: Karten, Listen und Kommentare tragen ihre Kennung vom Gerät, die übrigen Änderungen setzen Werte.

### Verbindung erkennen

`navigator.onLine` meldet nur, ob das Gerät mit einem Netz verbunden ist, nicht ob der Server erreichbar ist. Im Zug-WLAN im Tunnel ist das Gerät verbunden, aber keine Anfrage bekommt eine Antwort; ohne Zeitgrenze hängt sie minutenlang. Deshalb gilt (`offline.ts`):

- **Zeitgrenze:** Jede Anfrage über `net()` bricht ab, wenn nach 8 Sekunden keine Antwort da ist (Schreibanfragen über `api()`, die nur online gehen, nach 30 Sekunden). Die Grenze gilt bis zum Eintreffen der Antwort, nicht für das Laden des Inhalts. Netzfehler und Zeitüberschreitung schalten auf offline.
- **Offline bleibt offline, bis es geprüft ist:** Solange Pinak als offline gilt, gehen Änderungen gleich in die Warteschlange. Alle 15 Sekunden, beim Ereignis `online` und beim Zurückkehren in die App fragt `checkOnline()` `/healthz` ab (Zeitgrenze 5 Sekunden, ohne Protokollzeile). Antwortet der Server, gilt Pinak wieder als online, sendet die Warteschlange und lädt den Serverstand.
- **App-Start:** Der Service Worker wartet beim Öffnen einer Seite höchstens 3 Sekunden auf das Netz und zeigt sonst die App-Hülle aus dem Cache (`sw.js`).
- Der Herzschlag der [Echtzeit-Verbindung](#echtzeit-aktualisierung-sse) erkennt die Stille auch ohne eigene Anfrage.

### Was lokal gespeichert wird

| Speicher | Inhalt |
|---|---|
| Service-Worker-Cache | Die App-Hülle (HTML, Skripte, Schrift, Manifest und alle darin genannten App-Symbole) und die Vorschaubilder der Anhänge. Beim Erscheinen einer neuen Version wird der Cache der alten ersetzt. |
| IndexedDB `cache` | Die zuletzt geladenen Daten (Boards, Karten). Beim Start der App werden alle Boards der Person für die Offline-Nutzung vorgeladen. Die App entfernt ein Board samt Karten und Vorschaubildern vom Gerät, sobald es in einer frisch vom Server geladenen Boardliste fehlt (aus dem Board genommen, Board gelöscht); ein gerade angezeigtes Board erst nach dem Verlassen. Ohne Verbindung bleibt alles erhalten, ebenso die Warteschlange (`pruneBoards` in `offline.ts`). Nicht auf dem Gerät gespeichert wird die Liste „Im Wiki erwähnt“ (Query `refs`): Titel von Wiki-Seiten gibt es nur live für die ansehende Person. |
| IndexedDB `outbox` | Die Warteschlange der noch nicht gesendeten Änderungen |
| Service-Worker-Cache `share-v1` | Ein aus einer anderen App geteilter Inhalt (Text und Dateien), bis er abgelegt oder verworfen ist, siehe [Teilen aus anderen Apps](#teilen-aus-anderen-apps). Wird beim Abmelden gelöscht. |

Neue Karten und Listen erhalten schon auf dem Gerät eine eindeutige ID. Dadurch können weitere Änderungen an einer offline angelegten Karte ebenfalls gleich in die Warteschlange.

Das Android-Symbol steht im Manifest getrennt von den normalen Symbolen mit `purpose: "maskable"`. Eine neue Grafik bekommt immer eine neue Adresse (zurzeit `/icon-maskable-512-v3.png`), damit Chrome unter Android die Änderung sicher erkennt. Alle Symbole entstehen aus einer Quelle: `node dev/app-icon.mjs` erzeugt `icon-192.png`, `icon-512.png` (abgerundet, transparent), `apple-touch-icon.png` (vollflächig, iOS rundet selbst) und das Android-Symbol (vollflächig, Motiv 8 % kleiner für die sichere Zone der runden Maske). iOS übernimmt ein neues Symbol nie von selbst, sondern nur beim erneuten Hinzufügen zum Home-Bildschirm. Der Service Worker lädt alle im Manifest genannten App-Symbole bei der Installation vor. Die Übernahme des Startbildschirm-Symbols erfolgt durch den Browser, siehe [Neue Version](../../docs/benutzen/01-erste-schritte.md).

### Was offline geht und was nicht

| Offline möglich | Nur mit Verbindung |
|---|---|
| Bereits geladene Boards und Karten lesen | Anhänge hochladen, löschen und neu ansehen (Vorschaubilder bereits geöffneter Anhänge bleiben im Cache) |
| Karten anlegen, verschieben und löschen | Labels anlegen, ändern, löschen und Karten zuordnen |
| Titel, Beschreibung, Fälligkeit und „Erledigt“ einer Karte ändern | Personen den Karten zuordnen, Mitglieder und Rollen verwalten |
| Checklisten-Einträge abhaken | Checklisten und ihre Einträge anlegen, umbenennen und löschen |
| Listen anlegen, umbenennen, verschieben und löschen (Projektleitung) | Zeiterfassung: Timer, Nachtragen, Bearbeiten, Löschen |
| Eigene Ansicht einstellen (Farben, Listenbreite) | Projekte und Board-Einstellungen (Name, Icon, Farben, Sperre) |

Im Kartendialog sind die Zeiterfassung offline gesperrt und mit einem Hinweis versehen. Ältere Anhänge ohne Vorschaubild sind offline nicht sichtbar.

### Teilen aus anderen Apps

Das Manifest meldet Pinak als Ziel zum Teilen an (`share_target`, `POST /teilen`, `multipart/form-data` mit `title`, `text`, `url` und `files`). Das Betriebssystem bietet das nur installierten Apps an; Android tut das, iOS nicht. Den Aufruf nimmt der **Service Worker** an: Er legt das Formular unverändert im Cache `share-v1` ab (ein neuer Inhalt ersetzt einen älteren) und leitet mit 303 auf `/teilen` weiter. Die App öffnet dort den Dialog „In Pinak ablegen“ (`ShareDialog.tsx`) und legt mit den üblichen Mitteln ab:

- **Neue Karte:** `ops.addCard` mit einer Client-ID, danach `ops.patchCard` mit der Beschreibung. Geht auch offline.
- **Bestehende Karte:** Die aktuelle Beschreibung wird geladen und der Text mit `base` angehängt. Ändert jemand gleichzeitig die Beschreibung, führt die [Zusammenführung](#zusammenführung-der-beschreibung) beides zusammen.
- **Anhänge:** erst nach `flush()` (die Karte muss auf dem Server sein) über `POST /api/cards/:id/attachments`, mit Vorschaubild wie im Kartendialog (`upload.ts`). Nur mit Verbindung.

Den Text wandelt die App in HTML (Absätze, Zeilenumbrüche, klickbare Links); der Server bereinigt ihn wie jede Beschreibung. Ist der Service Worker noch nicht aktiv, landet der POST beim Server, der ebenfalls auf `/teilen` weiterleitet; der Inhalt ist dann verloren, und die Seite sagt das. Nach der Anmeldung führt `/auth/login?next=/teilen` zurück, der Inhalt liegt dann noch im Cache. Die zuletzt geöffneten Karten für die Auswahl stehen in `localStorage` (`pinak.recentCards`), das letzte Ziel in `pinak.shareTarget`.

### Statusanzeige

Eine kleine Anzeige am unteren Rand zeigt den Zustand: „Offline · n Änderungen warten auf Synchronisierung“, „Synchronisiere …“ oder „n Änderungen konnten nicht übernommen werden“. Der letzte Fall tritt ein, wenn der Server eine Änderung ablehnt, zum Beispiel weil die Karte inzwischen gelöscht wurde oder das Recht fehlt.

### Versionsabgleich

Eine installierte App kann eine ältere Oberfläche aus dem Cache zeigen, obwohl der Server schon aktualisiert wurde. Im Hauptmenü steht deshalb unten die Version der Oberfläche. Weicht sie von der des Servers ab, erscheint „Oberfläche x · Server y“ mit dem Knopf „Neu laden“.

## Gleichzeitige Änderungen

Grundsatz: **Der letzte Schreiber gewinnt, je Feld.** Eine Änderung enthält nur die geänderten Felder. Ändern zwei Personen gleichzeitig verschiedene Felder einer Karte (zum Beispiel Titel und Fälligkeit), bleiben beide Änderungen erhalten.

Für **Titel und Beschreibung** gibt es zusätzlich eine Konflikterkennung, weil dort Text verloren gehen würde:

- Die Oberfläche schickt mit, **auf welchem Stand** ihre Änderung beruht (`base`).
- Der Server vergleicht und schreibt in einer einzigen SQL-Anweisung. Stimmt der gespeicherte Wert nicht mehr, schreibt er nichts und antwortet mit **409** samt dem aktuellen Wert.
- Ohne `base` (ältere Oberflächen, Skripte) gilt weiter „letzter gewinnt“.

```mermaid
sequenceDiagram
  participant A as Alice
  participant S as Server
  participant B as Bob
  Note over A,B: Beide haben die Beschreibung im Stand V1 geöffnet
  A->>S: PATCH description V2 mit base V1
  S-->>A: 204 gespeichert
  S-->>B: Meldung "geändert"
  alt Bob hat noch nichts getippt
    B->>B: Editor zeigt V2 sofort, Schreibposition bleibt
  else Bob hat bereits getippt (Stand V3)
    B->>S: PATCH description V3 mit base V1
    S-->>B: 409 conflict mit aktuellem Wert V2
    B->>B: Drei-Wege-Zusammenführung aus V1, V3 und V2
    alt verschiedene Stellen geändert
      B->>S: PATCH description Ergebnis mit base V2
      Note over B: Hinweis "automatisch zusammengeführt"
    else dieselbe Stelle geändert
      B->>B: Dialog "beide, meine oder die andere Fassung"
      B->>S: PATCH description Ergebnis mit base V2
    end
  end
```

### Zusammenführung der Beschreibung

Die Beschreibung wird in **oberste Blöcke** zerlegt (Absätze, Listen, Tabellen, Überschriften). Aus dem gemeinsamen Ausgangsstand, der eigenen Fassung und dem aktuellen Stand des Servers entsteht ein Ergebnis nach folgenden Regeln:

| Fall | Ergebnis |
|---|---|
| Nur die andere Person hat einen Abschnitt geändert | Die Änderung der anderen Person wird übernommen |
| Nur ich habe einen Abschnitt geändert | Meine Änderung bleibt |
| Beide haben denselben Abschnitt gleich geändert | Keine Doppelung |
| Beide haben verschiedene, nicht benachbarte Abschnitte geändert | Beide Änderungen werden automatisch zusammengeführt |
| Beide haben **denselben oder direkt benachbarte** Abschnitte geändert | Konflikt, die Person entscheidet |

Bei einem Konflikt bietet ein Dialog drei Möglichkeiten an. Sie betreffen nur die Konfliktstellen, alle übrigen Änderungen beider Seiten bleiben immer erhalten:

1. **Beide Fassungen untereinander behalten** (die empfohlene Wahl, nichts geht verloren)
2. **Meine Fassung behalten**
3. **Die andere Fassung übernehmen**

Der Dialog lässt sich nur über einen dieser Knöpfe beenden, Esc oder ein Klick daneben entscheiden nichts.

Beim **Titel** gibt es keine Zusammenführung: Der Dialog zeigt beide Titel, und die Person wählt „Meinen Titel verwenden“ oder „Den aktuellen Titel behalten“.

Der Ablauf gilt genauso für Änderungen aus der Offline-Warteschlange. Hat jemand anderes inzwischen geändert, wird beim Senden zusammengeführt oder gefragt.

### Weitere Eigenschaften

- **Live-Anzeige im Editor.** Solange jemand im Editor nichts Ungespeichertes getippt hat, erscheinen fremde Änderungen sofort, die Schreibposition bleibt erhalten.
- **Nie zwei Speicherungen gleichzeitig.** Der Editor speichert nach einer Sekunde Pause oder beim Verlassen und wartet, bis die vorige Speicherung beendet ist.
- **Titel und Listeneinträge** überschreiben eine laufende Eingabe nicht, wenn sich der Wert von außen ändert.
- **Gelöschte Karten.** Wird die Karte gelöscht, während jemand sie bearbeitet, schließt sich der Dialog mit dem Hinweis „Karte nicht mehr vorhanden – vermutlich von jemand anderem gelöscht.“ Ungespeicherter Text geht dabei verloren.
- **Nicht abgedeckt** (weiterhin „letzter gewinnt“) sind Fälligkeit, Labels, Zuordnung von Personen und der Text desselben Checklisten-Eintrags.

## Weiterlesen

- [Zusammenarbeit](../../docs/benutzen/06-zusammenarbeiten.md): dasselbe aus Sicht der Benutzer
- [Schnittstelle der Oberfläche](06-api.md)
