# Browser-Tests für pinak

Echte Tests im Browser (Chromium headless) gegen den Dev-Stack, inklusive Handy-Format mit Touch und einer
Barrierefreiheits-Prüfung (axe-core). Sie laufen **nicht** im Docker-Image und nicht in der Haupt-`package.json`.

## Einmalig
```bash
sudo apt install libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libxcomposite1 libxdamage1 \
  libxfixes3 libxrandr2 libxext6 libx11-6 libxcb1 libxkbcommon0 libgbm1 libasound2t64 libcups2t64 libpango-1.0-0 \
  libcairo2 libdrm2 fonts-liberation fonts-noto-color-emoji        # Debian 13; Systembibliotheken für Chromium
cd dev/e2e && npm install && npx playwright install chromium-headless-shell
```

## Ablauf
```bash
cd dev && ./setup.sh && docker compose -f compose.dev.yml up -d --build
# Auf dem Host muss "oidc" auf 127.0.0.1 zeigen (nur für den Browser des Menschen; die Tests lösen es selbst auf)
cd e2e && npm run seed        # legt die Beispieldaten an (Board „Produkt-Launch Q4“, Benutzer alice und bob), erzeugt alice.json/bob.json
npm run all                   # alle Tests (run-all.mjs): läuft bei Fehlern weiter, am Ende Dauer und Ergebnis je Datei, Ausgabe in shots/logs/
node run-all.mjs --from time  # ab einer Datei weiter (nach einem Fehler); --only a,b für einzelne
./fresh.sh                    # alles in einem: Stack neu bauen, Datenbank leeren, seed, npm run all (vor jedem Release)
docker run --rm --network host -v "$PWD":/w -w /w mcr.microsoft.com/playwright:v1.65.2-noble node glass-browsers.mjs   # Glas in Firefox und WebKit (Safari), nicht in run-all
docker run --rm --network host -v "$PWD":/w -w /w mcr.microsoft.com/playwright:v1.65.2-noble node ff-perf.mjs bg   # Dialoge/Reiter in Chromium und Firefox messen (Bild + Glas), nicht in run-all
```
- `background.mjs`: Hintergrundbilder (Upload für alle und nur für sich, Verkleinern auf 2560 px, Wahl, Entfernen, Rechte, falsche Datei, axe)
- `compact.mjs`: Kompaktansicht (Standard Normal, Taste K, Speichern je Board auf dem Gerät, gekürzter Titel, Labels als Streifen, Beschreibungs- und Checklisten-Vorschau mit Abhaken/Esc/Tastatur/Klick, Abschnitt „Karten“ in der Darstellung, Handy, axe)
- `layout.mjs`: Handy (Reiter, Menü, Vollbild-Karte, Touch-Größen) und Desktop (Menü, Dialog, Startseite)
- `polish.mjs`: Hinzufügen-Knopf, zwei Spalten im Dialog, Tastatur, Fokus-Ring, „Bewegung reduzieren“
- `dnd.mjs`: Karten und Listen ziehen (Touch am Handy, Maus am Desktop) mit hohen und kleinen Karten
- `tint.mjs`: Kartenfarben-Voreinstellungen (Hell/Dunkel), alter freier Farbwert, Board-Hintergründe
- `due.mjs`: Fälligkeit auf der Karte (überfällig rot, heute/morgen gelb, später grau, erledigt grün; Tooltip, Screenreader-Text, Kontrast auf allen Kartenfarben hell/dunkel)
- `attach.mjs`: Anhänge öffnen; installierte iPhone-App (nachgestellt) über das Teilen-Menü statt Seitenwechsel, sonst Download
- `editor.mjs`: Editor der Beschreibung: Rückgängig/Wiederholen, Ein-/Ausrücken, Codeblock, Trennlinie, Strg+K, Tastenkürzel in den Hinweisen, feste Leiste, Touch-Ziele (Desktop und Handy)
- `shortcuts.mjs`: Übersicht der Tastenkürzel: Taste ? (nicht in Feldern, nicht über Dialogen), Eintrag im Hauptmenü nur am Desktop, Esc und Zurück, Strg bzw. ⌘ je Gerät, Handy als Vollbild, axe
- `members.mjs`: Einladen mit Autovervollständigung (Tastatur, Touch, Esc, keine Treffer, axe)
- `avatars.mjs`: Avatar-Farben (je Person in allen Projekten gleich, lesbar, stabil)
- `manage.mjs`: Verwaltungs-Dialog (Bereiche, Vorschau, Labels, Icon, Löschen, Rechte, Handy, axe)
- `slider.mjs`: Listenbreite-Regler (Ziehen mit der Maus, kein Ersetzen des Elements, wenig Speichern)
- `forms.mjs`: Eingabefelder im Karten-Dialog heben sich ab (Rand ≥ 2,5:1, gemessen an der gerenderten Farbe)
- `header.mjs`: Kopfzeile am Handy (Mitglieder-Knopf gleich hoch, Board-Menü rechts) und Fokus-Rahmen im Beschreibungs-Editor
- `fold.mjs`: Kartendialog am Handy (Reihenfolge auch für Tastatur/Screenreader, Erledigt neben der Fälligkeit, einklappbare Bereiche mit Zusammenfassung und gemerktem Zustand, Desktop unverändert, axe)
- `time.mjs`: Zeiterfassung (Start/Stopp rechts, Einträge nach Tag, nachtragen, Überschneidung, bearbeiten, löschen mit Rückgängig, Hinweis bei vergessenem Timer)
- `lists.mjs`: Kartenzahl im Listenkopf (Marke, langer Name, Kontrast, Screenreader, gefiltert, Handy-Reiter)
- `comments.mjs`: Kommentare (Strg+Enter, Sprechblase mit Zahl normal/kompakt, Links, live im zweiten Browser, bearbeiten/Esc, löschen mit Rückgängig, Projektleitung/Betrachter, Entwurf, „Alle … anzeigen“, offline, Handy offen und einklappbar, axe hell/dunkel)
- `desc.mjs`: Beschreibung auf der Karte (Vorschau am Desktop mit Verzögerung/Esc/scrollbar, Aufklapp-Knopf per Maus/Tastatur/Touch, Tippen öffnet die Karte)
- `version.mjs`: Versionsanzeige im Board-Menü und auf der Anmeldeseite, Abgleich mit `/api/version`
- `parallel.mjs`: zwei Benutzer an derselben Karte (Live-Anzeige, automatisches Zusammenführen, Konflikt-Dialog für Beschreibung und Titel, Löschen, offen geschriebene Änderungen)
- `tunnel.mjs`: Verbindung ohne Antwort (Zug-WLAN im Tunnel): „Offline“ nach der Zeitgrenze, Änderung sofort in der Warteschlange, App-Start aus dem Cache, Herzschlag der Echtzeit-Verbindung, danach Senden und neue Verbindung
- `projects.mjs`: Projekte (Menü/Startseite/Kopfzeile nach Projekt, „Projekt verwalten“ mit Boards, Personen, Leitung, Einstellungen, Aus dem Projekt nehmen mit Rückfrage, Personen im Board nur durch die Projektleitung, Administration mit Rettung verwaister Projekte, leere Zustände; Desktop und Handy; axe)
- `theme.mjs`: System/Hell/Dunkel
- `apps.mjs`: Verbundene Apps (Zustimmung für das Wiki ohne und mit Sitzung, Erlauben, Ablehnen, Reiter in Mein Konto, Trennen, Handy, axe); spielt das Wiki mit einem kleinen Server auf Port 3100 nach
- `axe.mjs`: WCAG-Prüfung in sechs Ansichten; Ziel ist **0 Verstöße**
- Screenshots landen in `shots/`. `../smoke.sh` ist der Backend-Test (`../merge-test.sh` prüft die Absatz-Zusammenführung ohne Browser) (leert die Datenbank, danach neu `npm run seed`).
