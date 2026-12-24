# Datenmodell

> **Für:** Entwickler und Administratoren mit Datenbankzugriff · **Darum geht es:** Tabellen und ihre Beziehungen, wichtige Regeln, Grenzen

**Auf einen Blick**

- Alle Daten außer den Dateien liegen in PostgreSQL; Anhänge liegen im Volume `uploads`.
- Das Schema entsteht beim Start (`server/db.ts`), nur additiv: Tabellen und Spalten kommen hinzu, nichts wird umgebaut oder gelöscht.
- Rechte berechnet allein die SQL-Funktion `board_level`.
- Eine Karte ist im Board, im Archiv oder im Papierkorb; Listen von Karten filtern beides heraus.

Alle Daten liegen in PostgreSQL. Das Schema entsteht beim Start des Servers (`MIGRATION` in `server/db.ts`): fehlende Tabellen und Spalten werden angelegt, vorhandene nie verändert oder gelöscht. Daten gehen dabei nicht verloren, und ein Zurückrollen auf eine ältere Version bleibt möglich, solange die ältere Version die neuen Spalten ignorieren kann.

## Überblick

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : "hat"
  USERS ||--o| USER_AVATARS : "hat"
  USERS ||--o{ API_KEYS : "hat"
  PROJECTS ||--o{ API_KEYS : "begrenzt"
  USERS ||--o{ PROJECT_MEMBERS : "leitet"
  PROJECTS ||--o{ PROJECT_MEMBERS : "wird geleitet"
  PROJECTS ||--o{ BOARDS : "enthält"
  USERS ||--o{ MEMBERS : "ist"
  BOARDS ||--o{ MEMBERS : "hat"
  BOARDS ||--o{ LISTS : "hat"
  BOARDS ||--o{ LABELS : "hat"
  BOARDS ||--o{ LABEL_GROUPS : "hat"
  LABEL_GROUPS ||--o{ LABELS : "ordnet"
  BOARDS ||--o{ BOARD_PREFS : "hat"
  USERS ||--o{ BOARD_PREFS : "stellt ein"
  LISTS ||--o{ CARDS : "enthält"
  CARDS ||--o{ CARD_LABELS : "trägt"
  LABELS ||--o{ CARD_LABELS : "wird vergeben"
  CARDS ||--o{ CARD_MEMBERS : "ist zugewiesen"
  USERS ||--o{ CARD_MEMBERS : "bekommt"
  CARDS ||--o{ CHECKLISTS : "hat"
  CHECKLISTS ||--o{ CHECKLIST_ITEMS : "enthält"
  CARDS ||--o{ ATTACHMENTS : "hat"
  CARDS ||--o{ TIME_ENTRIES : "hat"
  USERS ||--o{ TIME_ENTRIES : "bucht"
  CARDS ||--o{ COMMENTS : "hat"
  USERS ||--o{ COMMENTS : "schreibt"
  CARDS ||--o{ CARD_EVENTS : "hat"
  USERS ||--o{ CARD_EVENTS : "ändert"
```

Wer im Diagramm „hat“ sagt, löscht beim Löschen mit: Ein gelöschtes Board nimmt Listen, Karten, Labels, Mitglieder, Checklisten, Anhänge (auch die Dateien), Zeiten, Kommentare und den Verlauf mit. Wird eine Person gelöscht, bleiben ihre Kommentare und Verlaufseinträge ohne Person (`user_id` leer, angezeigt als „Ehemalige Person“). Die Ausnahme ist die Verbindung **Projekt → Board**: ein Projekt lässt sich nur löschen, wenn es keine Boards mehr hat (`ON DELETE RESTRICT`).

## Tabellen

### Personen und Sitzungen

| Tabelle | Spalten (Auszug) | Bedeutung |
|---|---|---|
| `users` | `id`, `sub` (eindeutig), `email`, `name`, `default_board`, `can_lead`, `is_admin`, `color`, `created_at` | Eine Person pro Kennung (`sub`) des Anmeldedienstes. `email` ist leer, wenn der Anbieter sie nicht als bestätigt meldet. `can_lead` und `is_admin` spiegeln die Gruppen der Projektleiter bzw. Administratoren und werden bei jeder Anmeldung und Sitzungsprüfung neu gesetzt (bei einer Sperre und durch `revoke-sessions.sh` auf `false` bis zur nächsten Anmeldung). `default_board` ist das Standard-Board (wird beim Löschen des Boards auf leer gesetzt). `color` ist die feste Avatar-Farbe (Position 0 bis 15), einmal bei der ersten Anmeldung vergeben und in allen Projekten gleich. |
| `sessions` | `id` (Hash des Tokens), `user_id`, `expires_at`, `id_token`, `refresh_token`, `checked_at` | Eine Zeile je angemeldetem Gerät. Das Sitzungs-Cookie enthält das Token, die Datenbank nur dessen SHA-256-Hash. `refresh_token` ist veraltet und wird nicht mehr geschrieben (das Token gehört der Person, `users.refresh_token`); ältere Sitzungen geben ihres bei der ersten Prüfung an die Person ab. `checked_at` ist der Zeitpunkt der letzten erfolgreichen Prüfung beim Anmeldedienst. |
| `api_keys` | `id`, `user_id`, `name`, `key_hash` (SHA-256, eindeutig), `prefix`, `project_id`, `can_delete`, `expires_at` (leer = unbegrenzt), `revoked_at`, `last_used_at`, `created_at` | Ein API-Schlüssel einer Person für ein Projekt. Den Klartext kennt nur die Person bei der Erstellung. Ungültige werden nach `KEY_REVOKED_DAYS` ausgeblendet und gelöscht, sobald `card_events` und `notifications` nicht mehr auf sie zeigen (`sweepTrash`). |
| `app_grants` | `id`, `user_id`, `client` (`wiki`), `refresh_hash` (SHA-256, eindeutig), `scope`, `back_key` (verschlüsselt), `created_at`, `last_used_at` | Zustimmung einer Person für eine [verbundene App](04-anmeldung-und-sitzungen.md#verbundene-apps), eine je Person und App (eindeutig über `user_id`, `client`). Trennen löscht die Zeile. |
| `app_tokens` | `token_hash` (SHA-256), `grant_id`, `expires_at` | Zugangsschlüssel einer Zustimmung, 1 Stunde gültig; abgelaufene löscht Pinak beim nächsten Ausstellen. |
| `calendar_feeds` | `id`, `user_id`, `name`, `token_hash` (SHA-256, eindeutig), `prefix`, `project_id` (leer = alle Projekte der Person), `only_mine`, `expires_at` (leer = unbegrenzt), `revoked_at`, `last_used_at`, `last_agent`, `created_at` | Ein [Kalender-Abo](../../docs/benutzen/07-konto-und-anbindungen.md). Die Adresse kennt nur die Person bei der Erstellung. Widerrufene und abgelaufene Zeilen werden `CALENDAR_REVOKED_DAYS` nach `revoked_at` bzw. `expires_at` gelöscht. |

Foto-Avatar: `users.avatar_sha` (Anfang der SHA-256-Prüfsumme, leer = kein Foto; Cache-Kennung in der Bildadresse) und die Tabelle `user_avatars` (`user_id`, `mime`, `data`, `updated_at`, getrennt, damit Personenabfragen schlank bleiben). Gesetzt bei jeder Anmeldung aus dem Claim `picture` (`server/avatar.ts`).

Zusätzliche Spalten in `users` für die Prüfung beim Anmeldedienst (Sitzungen und Schlüssel): `refresh_token` (verschlüsselt mit AES-256-GCM, das eine Token der Person aus der letzten Anmeldung), `group_checked_at`, `group_ok_until`. Sie werden von Anmeldung und Prüfung gesetzt und nie an Clients ausgeliefert.

### Projekte, Boards und Rechte

| Tabelle | Spalten (Auszug) | Bedeutung |
|---|---|---|
| `projects` | `id`, `name`, `time_tracking`, `report_people`, `created_at` (dazu `boards_by_members`, ungenutzt) | Ein Projekt. `time_tracking` = Zeiterfassung an (bestehende Projekte bekamen `true`, neue starten mit `false`). `report_people` = Zeitauswertung nach Personen (Standard `true`). |
| `project_members` | `project_id`, `user_id`, `role` (nur `lead`) | Leitung eines Projekts. Sie wirkt nur, solange die Person in der Gruppe der Projektleiter ist. Eine Mitgliedschaft im Projekt gibt es nicht mehr: Zum Projekt gehört, wer in einem seiner Boards ist (View `project_people` = Leitungen und Board-Einträge). |
| `boards` | `id`, `project_id`, `name`, `bg`, `icon`, `icon_bg`, `card_bg`, `card_fg`, `lists_locked`, `archive_days`, `due_soon_hours`, `created_at` | Ein Board. `due_soon_hours`: Stunden vor der Fälligkeit für „bald fällig“ (0–720, 0 = nie), `NULL` = Standard `DUE_SOON_HOURS`. `bg`, `card_bg`, `icon` und `icon_bg` (Farbe der Icon-Kachel) sind Schlüssel der Voreinstellungen (ältere Boards können freie Farbwerte tragen). |
| `members` | `board_id`, `user_id`, `role` (`viewer`, `editor`) | Mitgliedschaft im Board. Die Projektleitung hat keinen Eintrag, sie ist ohne ihn in allen Boards ihres Projekts. Die Spalte `color` ist veraltet und wird nicht mehr gelesen (die Farbe steht in `users.color`). |
| `board_prefs` | `board_id`, `user_id`, `list_width`, `bg`, `card_bg`, `scroll` | Persönliche Ansicht je Board: Listenbreite, Scrollen (`board` = ein Scrollbereich am Desktop, leer/`list` = jede Liste einzeln) und eigene Farben (Schlüssel der Voreinstellungen, `none` = Standard, leer = Vorgabe des Boards). Die eigenen Farben wirken nur ohne Projektleitung; die Oberfläche der Leitung ignoriert sie (die Werte bleiben gespeichert). |

### Inhalt eines Boards

| Tabelle | Spalten (Auszug) | Bedeutung |
|---|---|---|
| `lists` | `id`, `board_id`, `name`, `pos`, `done`, `deleted_at` | Eine Liste. `pos` ist eine Fließkommazahl, neue Positionen sind der Mittelwert der Nachbarn; werden die Abstände zu klein, nummeriert der Server neu durch. `done` = Endliste. `deleted_at`: gelöscht; die Liste ist unsichtbar und bleibt nur, solange Karten von ihr im Papierkorb liegen. |
| `cards` | `id`, `list_id`, `title`, `description`, `plain`, `excerpt`, `pos`, `due`, `due_done`, `done_from`, `done_at`, `deleted_at`, `deleted_by`, `archived_at`, `archived_by`, `archived_batch`, `archived_auto`, `returned_at` | Eine Karte. `description` ist bereinigtes HTML. `plain` (Klartext für die Suche) und `excerpt` (die ersten 300 Zeichen für die Karte) berechnet Postgres beim Schreiben selbst (`GENERATED ALWAYS … STORED`); sie lassen sich nicht setzen. `due_done` ist das Häkchen „Erledigt“ (der Name stammt aus der Zeit, als es zur Fälligkeit gehörte), `done_at` der Zeitpunkt, `done_from` die Liste, aus der die Karte in eine Endliste kam (Rückweg). `deleted_at`/`deleted_by`: im Papierkorb; solche Karten fehlen in allen Abfragen außer denen des Papierkorbs und werden nach `TRASH_DAYS` endgültig gelöscht. `archived_at`/`archived_by`: im [Archiv](../../docs/benutzen/04-archiv-und-papierkorb.md), ohne Frist; `archived_by` leer = Konto gelöscht. `archived_batch` kennzeichnet die Karten einer Aktion „Alle Karten archivieren …“ (für „Alle zurückholen …“). `archived_auto` = vom automatischen Archivieren (`boards.archive_days`, Lauf `sweepArchive` beim Start, stündlich und beim Einschalten), `returned_at` = zuletzt aus Archiv oder Papierkorb ins Board zurückgekommen; die Frist zählt ab `GREATEST(done_at, returned_at)`. Eine Karte im Papierkorb kann zugleich archiviert sein; Wiederherstellen legt sie dann zurück ins Archiv. |
| `labels` | `id`, `board_id`, `name`, `color`, `pos`, `group_id` | Ein Label des Boards. `pos` gilt boardweit, angezeigt wird nach Gruppe, dann `pos`. `group_id` leer = ohne Gruppe (wird beim Löschen der Gruppe geleert). |
| `label_groups` | `id`, `board_id`, `name`, `exclusive`, `none_label`, `pos` | Eine Label-Gruppe. `exclusive` = höchstens ein Label der Gruppe je Karte (der Server ersetzt beim Setzen das bisherige und bereinigt beim Einschalten: das erste nach Reihenfolge bleibt). `none_label` wird nicht mehr gelesen (Spalte bleibt für den Rückweg). |
| `card_labels` | `card_id`, `label_id` | Zuordnung von Labels zu Karten. |
| `card_members` | `card_id`, `user_id` | Personen, die einer Karte zugewiesen sind (müssen das Board sehen: Eintrag im Board oder Projektleitung). |
| `checklists` | `id`, `card_id`, `title`, `pos` | Eine Checkliste. |
| `checklist_items` | `id`, `checklist_id`, `text`, `done`, `pos` | Ein Eintrag einer Checkliste. |
| `attachments` | `id`, `card_id`, `name`, `mime`, `size`, `path`, `thumb_mime`, `uploaded_by`, `created_at` | Metadaten eines Anhangs. Die Datei liegt unter `path` im Volume. |
| `backgrounds` | `id`, `board_id`, `user_id`, `mime`, `size`, `path`, `created_at` | Hintergrundbilder: `user_id` leer = Vorgabe des Boards (Projektleitung), sonst nur für diese Person; eins je Board und Person (eindeutiger Index mit `NULLS NOT DISTINCT`). Gewählt über `bg = 'image'` in `boards` bzw. `board_prefs`. Zählt zu `UPLOAD_QUOTA_GB`; Datei unter `UPLOAD_DIR`, beim Ersetzen, Entfernen und Löschen des Boards gelöscht. |
| `time_entries` | `id`, `card_id`, `user_id`, `started_at`, `ended_at`, `manual`, `edited_by`, `edited_at` | Ein Zeiteintrag. `ended_at` leer = der Timer läuft. `manual` = nachgetragen. `edited_by`/`edited_at`: Die Projektleitung hat den Eintrag einer anderen Person geändert oder für sie nachgetragen (Vermerk „geändert von“, leer, sobald die Person selbst ändert). Ein Index erzwingt höchstens einen laufenden Eintrag je Person. |
| `comments` | `id`, `card_id`, `user_id`, `body`, `created_at`, `edited_at`, `deleted_at`, `mentions` | Ein Kommentar: Klartext bis 10.000 Zeichen, höchstens 1.000 je Karte. Die `id` vergibt der Client (ein erneutes Senden aus der Warteschlange ändert nichts). `created_at` ist die Zeit des Servers, offline geschriebene behalten die Zeit des Geräts, wenn sie 2 Minuten bis 7 Tage zurückliegt. `edited_at` = von der Person selbst geändert. `deleted_at` = gelöscht (für „Rückgängig“); nach einem Tag entfernt sie das stündliche Aufräumen endgültig. |
| `card_repeats` | `card_id` (Vorlage), `rule`, `starts_at`, `list_id`, `due_days`, `due_time`, `when_open`, `ends_at`, `max_runs`, `runs`, `next_at`, `paused`, `last_card`, `created_by`, `created_at` | [Wiederkehrende Karten](../../docs/benutzen/03-karten.md): eine Regel je Vorlage. `next_at` = nächster Termin (`NULL` = beendet), `paused` = ruht nach „Projekt wiederherstellen“, `last_card` = jüngste Runde (für „vorige Karte noch offen“). Der Lauf `sweepRepeats` (alle 30 s) sperrt je fällige Regel mit `SKIP LOCKED` und legt höchstens eine Runde je Termin an. Teilindex auf `next_at`, Indizes auf `list_id`, `last_card`, `created_by`. Im Export je Karte als `repeat`. |
| `card_refs` | `card_id`, `client`, `ref`, `created_by`, `created_at` | Erwähnung einer Karte auf einer Seite einer verbundenen App (`client` = `wiki`, `ref` = Kennung der Seite). Ohne Titel; nicht kopiert, nicht exportiert, kein Verlaufseintrag. |
| `card_events` | `id`, `card_id`, `user_id`, `key_id`, `at`, `kind`, `cause`, `data` | [Verlauf](../../docs/benutzen/03-karten.md) einer Karte. `kind` ist die Art (`created`, `title`, `desc`, `text`, `due`, `done`, `move`, `label`, `member`, `checklist`, `item`, `file`, `deleted`, `restored`, `archived`, `unarchived`, `imported` = aus einem Export wiederhergestellt, `copied` = als Kopie angelegt mit `data.from` = Titel der Vorlage, `repeat` = Wiederholung eingerichtet/geändert/beendet (`on`, `changed`) und `repeated` = Runde einer wiederkehrenden Karte, `cause: 'auto'`, ohne Person), `data` die Werte zum Zeitpunkt (Namen, `from`/`to`; keine Beschreibung), `cause` die Regel, wenn Pinak selbst geändert hat (`endlist`, `list`), `key_id` der API-Schlüssel. Geschrieben in derselben Transaktion wie die Änderung (`logCard`/`logMany` in `server/history.ts`); dieselbe Person ändert dasselbe innerhalb von 15 Minuten erneut → der Eintrag wird aktualisiert, kommt dabei der alte Wert heraus, gelöscht. Indizes auf `(card_id, at)`, `user_id`, `key_id`, `at`; `sweepTrash` löscht nach `CARD_HISTORY_DAYS`. `app_migrations` `card-events` = Beginn der Aufzeichnung. |
| `notifications` | `id`, `user_id`, `card_id`, `actor_id`, `key_id`, `comment_id`, `kind`, `cause`, `data`, `count`, `at`, `read_at`, `push_at`, `push_loud` | [Benachrichtigungen](../../docs/benutzen/06-zusammenarbeiten.md), nur für `user_id`. `kind`: `member`, `move`, `done`, `due`, `title`, `deleted`, `restored` (aus `logCard`, ohne Regel-Folgen und ohne `logMany`), `comment`, `mention` (aus den Kommentar-Routen), `due_digest` (tägliche Zusammenfassung, `card_id` leer, Karten in `data.cards`). Ungelesene derselben Art vom selben Auslöser werden innerhalb von 15 Minuten zusammengefasst (hin und zurück = gelöscht), Kommentare innerhalb von 60 Minuten gebündelt (`count`). Indizes auf `(user_id, at)`, ungelesene je Person, alle Fremdschlüssel und `at`. `push_at` = für Push entschieden (gesendet oder bewusst nicht), `push_loud` = mit Ton gesendet (Teilindex auf `at` für noch nicht entschiedene ungelesene). |
| `card_watchers` | `card_id`, `user_id`, `watch` | Beobachten: `true` = beobachtet, `false` = ausdrücklich nicht (auch als zugeordnete Person; ein eigener Kommentar setzt es nicht wieder auf `true`). |
| `notify_prefs` | `user_id`, `off` | Abgeschaltete Anlässe je Person (`mention`, `member`, `comment`, `change`, `due`). |
| `push_subscriptions` | `id`, `user_id`, `endpoint` (eindeutig), `p256dh`, `auth`, `browser`, `os`, `created_at`, `last_ok_at` | Push-Abo eines Geräts. Gehört zu Person und Gerät, nicht zur Sitzung; entfernt beim Austragen, bei einer Sperre (`block` in der Sitzungsprüfung, `revoke-sessions.sh`) und bei `404`/`410` des Push-Dienstes. Index auf `user_id`. |
| `push_prefs` | `user_id`, `off`, `night`, `quiet_from`, `quiet_to`, `weekend`, `tz`, `day`, `sent`, `capped`, `loud_at`, `broke_at` | Einstellungen (Anlässe per Push, Ruhezeit, Zeitzone des zuletzt eingeschalteten Geräts) und Zustand der Bremsen je Person (gesendet am Tag, Tagesgrenze erreicht, letzte Mitteilung mit Ton, letzter Durchbruch einer Erwähnung). |
| `notify_runs` | `day`, `at` | Ein Eintrag je Tag (in `TIMEZONE`) mit erstellter Zusammenfassung der Fälligkeiten; sorgt dafür, dass sie auch bei Neustart oder mehreren Instanzen nur einmal entsteht. |

## Wichtige Regeln

- **Ein laufender Timer je Person.** Das erzwingt ein eindeutiger Teilindex auf `time_entries(user_id) WHERE ended_at IS NULL`. Wer einen neuen Timer startet, beendet den alten automatisch; Beenden und Starten laufen in einer Transaktion und für dieselbe Person nacheinander.
- **Keine Überschneidungen.** Zeiträume einer Person dürfen sich nicht überlappen, auch nicht über Karten hinweg. Ein Eintrag darf höchstens 24 Stunden lang sein und nicht in der Zukunft enden.
- **Zustände einer Karte.** Eine Karte ist im Board, im Archiv (`archived_at`) oder im Papierkorb (`deleted_at`). Listen von Karten (Board, Kalenderansicht und Kalender-Abo, Teilen, Fälligkeits-Zusammenfassung, Push, Offline-Daten, Positionen) filtern `deleted_at IS NULL AND archived_at IS NULL`; Lookups einer einzelnen Karte filtern nur `deleted_at` und liefern, ob sie archiviert ist (Schreibschutz, siehe [Rechtekonzept](03-rechtekonzept.md)). Suche und Zeitauswertung enthalten archivierte Karten mit Kennzeichen.

```mermaid
stateDiagram-v2
    [*] --> Board: anlegen
    Board --> Archiv: archivieren
    Archiv --> Board: zurückholen
    Board --> Papierkorb: löschen
    Archiv --> Papierkorb: löschen
    Papierkorb --> Board: wiederherstellen (war im Board)
    Papierkorb --> Archiv: wiederherstellen (war im Archiv)
    Papierkorb --> [*]: nach TRASH_DAYS oder endgültig löschen
```

- **Zugriff.** Die Zugriffsstufe einer Person auf ein Board berechnet die SQL-Funktion `board_level(board, person)`. Sie ist die einzige Quelle für Rechteentscheidungen (siehe [Rechtekonzept](03-rechtekonzept.md)).
- **Auswertungen.** Die [Zeitauswertung](../../docs/benutzen/05-zeiten.md) rechnet im Server Summen je Tag bzw. Monat in der Zeitzone des Geräts (`generate_series` über die Tage eines Eintrags, an Zeitraum und Tagesgrenzen geschnitten) je Karte und Person; `manual` liefert den Anteil „nachgetragen“. Indizes `(user_id, started_at)` für Meine Zeiten und `started_at` für Projektzeiten. Berichte, Pivot, Lücke zum Nachtragen und CSV baut die Oberfläche (`timeReport.ts`).
- **Indizes.** Jeder Fremdschlüssel, über den gesucht oder per `CASCADE` gelöscht wird, hat einen Index. Ohne sie liest jede Unterabfrage der Board-Ansicht die ganze Tabelle aller Boards: Gemessen dauerte ein Board mit 400 Karten bei 20.000 Karten insgesamt 3,2 s statt 12 ms. Neue Fremdschlüssel bekommen ihren Index in derselben Migration.
- **Suche und Board-Ansicht.** Die Suche liest `title || ' ' || plain` über einen Trigramm-Index (`pg_trgm`, `cards_search_trgm`), die Board-Ansicht nimmt den Auszug aus `excerpt` und sammelt Zähler und Listen je Tabelle einmal für das ganze Board. Gemessen mit `dev/perf.sh` (Board mit 20.000 Karten, 302 Boards): Board-Ansicht 4,7 s → 0,5 s, Suche 2,7 s → unter 25 ms. Sie sucht auch in Kommentaren (eigener Trigramm-Index `comments_search_trgm`, je Wort Titel/Beschreibung oder ein Kommentar der Karte); mit 8.000 Kommentaren gemessen 21 bis 76 ms, ein Wort auf 540 Karten 53 statt 14 ms. Fehlt das Recht für `CREATE EXTENSION`, startet Pinak trotzdem (Warnung im Protokoll), die Suche ist dann langsamer.
- **Dateien.** Anhänge liegen nicht in der Datenbank. Eine Sicherung braucht deshalb beides: den Datenbank-Dump und das Volume `uploads` (siehe [Updates und Sicherung](../../docs/betreiben/04-updates-und-sicherung.md)).

## Grenzen

| Größe | Grenze |
|---|---|
| Boards je Projekt | 100 |
| Projekte, die eine Person leitet | 50 |
| Anhänge je Karte | `UPLOAD_MAX_PER_CARD` (Standard 100) |
| Dateigröße | `UPLOAD_MAX_FILE_MB` (Standard 25 MB) |
| Beschreibung | 100.000 Zeichen |
| Titel einer Karte | 500 Zeichen |
| Namen von Board, Projekt und Liste | 100 Zeichen |
| Name eines Labels und einer Label-Gruppe | 50 Zeichen |
| Label-Gruppen je Board | 20 |
| Titel einer Checkliste | 200 Zeichen |
| Text eines Checklisten-Eintrags | 500 Zeichen |
| Kommentar | 10.000 Zeichen, höchstens 1.000 je Karte |
| Verlauf | `CARD_HISTORY_DAYS` Tage (Standard 180), die Karte zeigt die neuesten 500 Einträge |
| Benachrichtigungen | gelesene 30, ungelesene 90 Tage, höchstens 500 je Person; Erwähnungen höchstens 20 je Kommentar |

## Weiterlesen

- [Rechtekonzept](03-rechtekonzept.md): `board_level`
- [Updates und Sicherung](../../docs/betreiben/04-updates-und-sicherung.md)
