import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';
// Zeitgrenzen: ohne sie warten Anfragen bei hängender Datenbank, vollem Pool oder einer offen gebliebenen Transaktion unbegrenzt (die App reagiert dann nicht mehr)
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, connectionTimeoutMillis: 5000, statement_timeout: 15000, idle_in_transaction_session_timeout: 30000 });
// ohne Handler beendet ein Fehler auf einer idle Verbindung (z.B. DB-Neustart) den ganzen Prozess
pool.on('error', e => console.error('pg pool error:', e.message));
export const db = drizzle(pool, { schema });
// Anzahl der Avatar-Farben (Position je Mitglied und Board, siehe web/src/ui.tsx)
export const AVATAR_COLORS = 16;
// Klartext einer Beschreibung (HTML aus clean()) als SQL-Ausdruck: Grundlage für Suche und Auszug (berechnete Spalten cards.plain und cards.excerpt)
export const PLAIN_OF = (col: string) => `replace(replace(replace(replace(replace(replace(regexp_replace(regexp_replace(${col}, '</(p|li|h2|h3|h4|h5|tr|td|th|blockquote|pre)>|<br\\s*/?>', ' ', 'g'), '<[^>]*>', '', 'g'), '&nbsp;', ' '), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&#39;', ''''), '&amp;', '&')`;
export const MIGRATION = `
CREATE TABLE IF NOT EXISTS users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sub text UNIQUE NOT NULL, email text, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions(id text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS boards(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS members(board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, role text NOT NULL DEFAULT 'editor', PRIMARY KEY(board_id,user_id));
CREATE TABLE IF NOT EXISTS lists(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE, name text NOT NULL, pos double precision NOT NULL);
CREATE TABLE IF NOT EXISTS cards(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), list_id uuid NOT NULL REFERENCES lists ON DELETE CASCADE, title text NOT NULL, description text NOT NULL DEFAULT '', pos double precision NOT NULL, due timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS cards_list_idx ON cards(list_id);
CREATE INDEX IF NOT EXISTS sessions_exp_idx ON sessions(expires_at);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS id_token text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS refresh_token text;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS checked_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE boards ADD COLUMN IF NOT EXISTS bg text;
ALTER TABLE boards ADD COLUMN IF NOT EXISTS card_bg text;
ALTER TABLE boards ADD COLUMN IF NOT EXISTS card_border text;
ALTER TABLE boards ADD COLUMN IF NOT EXISTS card_fg text;
ALTER TABLE boards ADD COLUMN IF NOT EXISTS lists_locked boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS default_board uuid REFERENCES boards ON DELETE SET NULL;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS due_done boolean NOT NULL DEFAULT false;
-- Endlisten: Karten dort gelten als erledigt (lists.done); done_from = Liste, aus der die Karte kam (Rückweg beim Entfernen des Häkchens), done_at = wann erledigt
ALTER TABLE lists ADD COLUMN IF NOT EXISTS done boolean NOT NULL DEFAULT false;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS done_from uuid REFERENCES lists ON DELETE SET NULL;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS done_at timestamptz;
CREATE TABLE IF NOT EXISTS board_prefs(board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, list_width integer, PRIMARY KEY(board_id,user_id));
-- eigene Farben je Person und Board (leer = wie das Board, 'none' = Standard ohne Farbe)
ALTER TABLE board_prefs ADD COLUMN IF NOT EXISTS bg text;
ALTER TABLE board_prefs ADD COLUMN IF NOT EXISTS card_bg text;
ALTER TABLE board_prefs ADD COLUMN IF NOT EXISTS scroll text;
-- Listen auf Hintergrundbildern: 'glass' = durchscheinend mit Unschärfe, NULL/'solid' = deckend; wirkt nur mit Bild. board_prefs NULL = Vorgabe des Boards
ALTER TABLE boards ADD COLUMN IF NOT EXISTS list_style text;
ALTER TABLE board_prefs ADD COLUMN IF NOT EXISTS list_style text;
-- Hintergrundbilder: user_id NULL = Vorgabe des Boards (Projektleitung), sonst nur für diese Person; eins je Board und Person. Gewählt über bg = 'image' (boards bzw. board_prefs)
CREATE TABLE IF NOT EXISTS backgrounds(id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE, user_id uuid REFERENCES users ON DELETE CASCADE, mime text NOT NULL, size integer NOT NULL, path text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS backgrounds_owner ON backgrounds(board_id, user_id) NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS backgrounds_user ON backgrounds(user_id);
CREATE TABLE IF NOT EXISTS card_members(card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, PRIMARY KEY(card_id,user_id));
CREATE TABLE IF NOT EXISTS time_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
CREATE UNIQUE INDEX IF NOT EXISTS time_running_user ON time_entries(user_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS time_card_idx ON time_entries(card_id);
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS time_user_started ON time_entries(user_id, started_at);
CREATE TABLE IF NOT EXISTS labels(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE, name text NOT NULL DEFAULT '', color text NOT NULL);
CREATE TABLE IF NOT EXISTS card_labels(card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, label_id uuid NOT NULL REFERENCES labels ON DELETE CASCADE, PRIMARY KEY(card_id,label_id));
CREATE TABLE IF NOT EXISTS checklists(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, title text NOT NULL, pos double precision NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS checklist_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), checklist_id uuid NOT NULL REFERENCES checklists ON DELETE CASCADE, text text NOT NULL, done boolean NOT NULL DEFAULT false, pos double precision NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS attachments(id uuid PRIMARY KEY, card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, name text NOT NULL, mime text NOT NULL, size integer NOT NULL, path text NOT NULL, uploaded_by uuid, created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS thumb_mime text;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS on_card boolean NOT NULL DEFAULT false; -- Bild auf der Karte im Board zeigen (höchstens 4 je Karte, Standard aus)
-- Beschreibungen bieten Überschriften 3 bis 5 (unter dem Abschnitt „Beschreibung“ des Kartendialogs, der selbst h3 ist): vorhandene h3 werden einmalig zu h4, h2 zu h3 (Kennzeichen in app_migrations, damit es nie zweimal läuft, auch bei gleichzeitigem Start mehrerer Instanzen)
CREATE TABLE IF NOT EXISTS app_migrations(name text PRIMARY KEY, done_at timestamptz NOT NULL DEFAULT now());
DO $m$ BEGIN
  INSERT INTO app_migrations(name) VALUES ('headings-h3-h5') ON CONFLICT DO NOTHING;
  IF FOUND THEN
    UPDATE cards SET description = replace(replace(description, '<h3', '<h4'), '</h3>', '</h4>') WHERE description LIKE '%<h3%';
    UPDATE cards SET description = replace(replace(description, '<h2', '<h3'), '</h2>', '</h3>') WHERE description LIKE '%<h2%';
  END IF;
END $m$;
ALTER TABLE members ADD COLUMN IF NOT EXISTS color smallint;
-- Nachträge fehlender Werte: nur, wenn es überhaupt eine Zeile ohne Wert gibt (sonst rechnete jeder Start die Nummerierung über die ganze Tabelle)
DO $m$ BEGIN IF EXISTS (SELECT 1 FROM members WHERE color IS NULL) THEN
  UPDATE members m SET color = (r.n % ${AVATAR_COLORS}) FROM (SELECT board_id, user_id, (row_number() OVER (PARTITION BY board_id ORDER BY user_id) - 1) AS n FROM members) r WHERE m.board_id = r.board_id AND m.user_id = r.user_id AND m.color IS NULL;
END IF; END $m$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS color smallint;
DO $m$ BEGIN IF EXISTS (SELECT 1 FROM users WHERE color IS NULL) THEN
  UPDATE users u SET color = (r.n % ${AVATAR_COLORS}) FROM (SELECT id, (row_number() OVER (ORDER BY created_at, id) - 1) AS n FROM users) r WHERE u.id = r.id AND u.color IS NULL;
END IF; END $m$;
ALTER TABLE boards ADD COLUMN IF NOT EXISTS icon text;
ALTER TABLE boards ADD COLUMN IF NOT EXISTS icon_bg text;
-- Jedes Board hat eine Icon-Farbe (kein „Automatisch“): Boards ohne Farbe bekommen einmalig die, die ihrer bisherigen Kachel (Hintergrund, abgedunkelt) am nächsten kommt
UPDATE boards SET icon_bg = CASE bg WHEN 'nebel' THEN 'blau' WHEN 'himmel' THEN 'blau' WHEN 'minze' THEN 'tuerkis' WHEN 'lavendel' THEN 'violett' WHEN 'rosa' THEN 'braun' WHEN 'pfirsich' THEN 'rot'
  WHEN 'sand' THEN 'braun' WHEN 'nacht' THEN 'indigo' WHEN 'tiefsee' THEN 'tuerkis' WHEN 'pflaume' THEN 'pink' WHEN 'graphit' THEN 'schiefer' ELSE 'blau' END WHERE icon_bg IS NULL;
ALTER TABLE labels ADD COLUMN IF NOT EXISTS pos double precision;
DO $m$ BEGIN IF EXISTS (SELECT 1 FROM labels WHERE pos IS NULL) THEN
  UPDATE labels l SET pos = r.n * 1024 FROM (SELECT id, row_number() OVER (PARTITION BY board_id ORDER BY name, id) n FROM labels) r WHERE l.id = r.id AND l.pos IS NULL;
END IF; END $m$;
-- Label-Gruppen: Labels können zu einer Gruppe gehören; aus einer exklusiven Gruppe trägt eine Karte höchstens ein Label (none_label war früher der Text des Chips „keins“, wird nicht mehr gelesen)
CREATE TABLE IF NOT EXISTS label_groups(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), board_id uuid NOT NULL REFERENCES boards ON DELETE CASCADE, name text NOT NULL DEFAULT '', exclusive boolean NOT NULL DEFAULT false, none_label text NOT NULL DEFAULT '', pos double precision NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS label_groups_board_idx ON label_groups(board_id);
ALTER TABLE labels ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES label_groups ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS labels_group_idx ON labels(group_id);
-- Projekte: jedes Board gehört zu genau einem Projekt (die App erzwingt es; die Spalte bleibt nullbar, damit die Migration additiv bleibt)
CREATE TABLE IF NOT EXISTS projects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, boards_by_members boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS project_members(project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, role text NOT NULL DEFAULT 'member' CHECK (role IN ('lead','member')), PRIMARY KEY(project_id,user_id));
CREATE INDEX IF NOT EXISTS project_members_user ON project_members(user_id);
ALTER TABLE boards ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS boards_project_idx ON boards(project_id);
-- Zeiterfassung je Projekt: bestehende Projekte behalten sie (true beim Hinzufügen der Spalte), neue Projekte starten ohne
ALTER TABLE projects ADD COLUMN IF NOT EXISTS time_tracking boolean NOT NULL DEFAULT true;
ALTER TABLE projects ALTER COLUMN time_tracking SET DEFAULT false;
-- Zeitauswertung: Projektzeiten nach Personen auswerten (Schalter der Projektleitung); Index für Abfragen nach Zeitraum
ALTER TABLE projects ADD COLUMN IF NOT EXISTS report_people boolean NOT NULL DEFAULT true;
-- Gruppen aus dem Anmeldedienst (zuletzt bei Anmeldung bzw. Sitzungsprüfung gelesen): Projekte anlegen/leiten, Administration
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_lead boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;
-- API-Schlüssel (Person handelt selbst, ein Projekt, höchstens Bearbeiter) und Gruppenprüfung für Schlüssel: Schlüssel gelten nur, solange group_ok_until in der Zukunft liegt (Anmeldung und Prüfung beim Anmeldedienst setzen es)
ALTER TABLE users ADD COLUMN IF NOT EXISTS refresh_token text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS group_checked_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS group_ok_until timestamptz;
CREATE TABLE IF NOT EXISTS api_keys(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, name text NOT NULL, key_hash text NOT NULL UNIQUE, prefix text NOT NULL, project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE, can_delete boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL, revoked_at timestamptz, last_used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS api_keys_user ON api_keys(user_id);
-- ohne Ablaufdatum = unbegrenzt (gilt bis zum Widerruf; Gruppenprüfung und Sperre wirken weiter)
ALTER TABLE api_keys ALTER COLUMN expires_at DROP NOT NULL;
-- Foto-Avatar (aus dem Claim picture, bei jeder Anmeldung aktualisiert); users.avatar_sha ist die Prüfsumme (Cache-Kennung und Kennzeichen „hat ein Foto“), das Bild selbst liegt getrennt, damit Personenabfragen schlank bleiben
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_sha text;
-- Sprache der Person: NULL = keine Wahl (Oberfläche folgt dem Browser, Server-Texte DEFAULT_LANGUAGE); Werte prüft der Server (server/lang.ts)
ALTER TABLE users ADD COLUMN IF NOT EXISTS lang text;
CREATE TABLE IF NOT EXISTS user_avatars(user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE, mime text NOT NULL, data bytea NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
-- Indizes auf Fremdschlüsseln: ohne sie liest jede Unterabfrage der Board-Ansicht die ganze Tabelle (alle Boards), und Löschen per CASCADE wird langsam
CREATE INDEX IF NOT EXISTS lists_board_idx ON lists(board_id);
CREATE INDEX IF NOT EXISTS checklists_card_idx ON checklists(card_id);
CREATE INDEX IF NOT EXISTS checklist_items_list_idx ON checklist_items(checklist_id);
CREATE INDEX IF NOT EXISTS attachments_card_idx ON attachments(card_id);
CREATE INDEX IF NOT EXISTS labels_board_idx ON labels(board_id);
CREATE INDEX IF NOT EXISTS card_labels_label_idx ON card_labels(label_id);
CREATE INDEX IF NOT EXISTS card_members_user_idx ON card_members(user_id);
CREATE INDEX IF NOT EXISTS members_user_idx ON members(user_id);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS cards_done_from_idx ON cards(done_from);
CREATE INDEX IF NOT EXISTS api_keys_project_idx ON api_keys(project_id);
-- Rechte: am Board nur Bearbeiter und Betrachter, die Projektleitung ist in allen Boards ihres Projekts; eine Projektmitgliedschaft gibt es nicht mehr
-- (zum Projekt gehört, wer in mindestens einem seiner Boards ist). Einmalige Umstellung, bei jedem Start harmlos: Eigentümer werden Bearbeiter, Mitglieder-Zeilen der Projekte entfallen.
-- einmalig über app_migrations (lief vorher bei jedem Start)
DO $m$ BEGIN
  INSERT INTO app_migrations(name) VALUES ('rights-0.11') ON CONFLICT DO NOTHING;
  IF FOUND THEN
    UPDATE members SET role='editor' WHERE role='owner';
    DELETE FROM project_members WHERE role <> 'lead';
  END IF;
END $m$;
-- Fremde Zeiteinträge korrigiert nur die Projektleitung, mit Vermerk „geändert von“ (leer, sobald die Person selbst wieder ändert)
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS edited_by uuid REFERENCES users ON DELETE SET NULL;
ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS edited_at timestamptz;
CREATE INDEX IF NOT EXISTS time_entries_edited_by_idx ON time_entries(edited_by);
CREATE INDEX IF NOT EXISTS time_entries_started_idx ON time_entries(started_at);
-- Sortierung einer Liste je Person: nur die Ansicht, die gespeicherte Reihenfolge (pos) bleibt; keine Zeile = eigene Reihenfolge
CREATE TABLE IF NOT EXISTS list_prefs(list_id uuid NOT NULL REFERENCES lists ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, sort text NOT NULL CHECK (sort IN ('due_asc','due_desc')), PRIMARY KEY(list_id,user_id));
CREATE INDEX IF NOT EXISTS list_prefs_user_idx ON list_prefs(user_id);
-- Nachgetragen: die letzten Fremdschlüssel ohne Index (Person löschen bzw. Board löschen suchten sonst die ganze Tabelle ab)
CREATE INDEX IF NOT EXISTS board_prefs_user_idx ON board_prefs(user_id);
CREATE INDEX IF NOT EXISTS users_default_board_idx ON users(default_board) WHERE default_board IS NOT NULL;
-- Klartext und Auszug der Beschreibung: beim Schreiben berechnet statt bei jedem Laden (der Regex-Auszug kostete in der Board-Ansicht mit 20.000 Karten 2,8 s,
-- jede Suche 2,6 s). plain = wie früher PLAIN in index.ts (Blockenden und Zeilenumbrüche werden zu Leerzeichen, andere Tags verschwinden, Entities zurückübersetzt), excerpt = die ersten 300 Zeichen
-- mit zusammengefassten Leerzeichen. Beide Ausdrücke müssen gleich bleiben (excerpt darf plain nicht verwenden, Postgres erlaubt keine Verweise zwischen berechneten Spalten).
ALTER TABLE cards ADD COLUMN IF NOT EXISTS plain text GENERATED ALWAYS AS (${PLAIN_OF('description')}) STORED;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS excerpt text GENERATED ALWAYS AS (left(btrim(regexp_replace(left(${PLAIN_OF('description')}, 2000), '[[:space:]]+', ' ', 'g')), 300)) STORED;
-- Trigramm-Index für die Suche (Titel und Klartext, ILIKE '%wort%'). pg_trgm gehört zu Postgres und ist „trusted“; fehlt das Recht, startet Pinak trotzdem (Suche dann ohne Index, Warnung im Protokoll)
DO $t$ BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN insufficient_privilege OR undefined_file THEN RAISE WARNING 'pg_trgm nicht verfügbar (%): Suche ohne Index', SQLERRM;
END $t$;
DO $t$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS cards_search_trgm ON cards USING gin ((title || ' ' || plain) gin_trgm_ops);
  END IF;
END $t$;
CREATE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));
-- Kalender-Abo: geheime Adresse je Abo (gespeichert nur der Hash), project_id NULL = alle Projekte der Person, expires_at NULL = unbegrenzt.
-- Widerrufene und abgelaufene liefern noch CALENDAR_REVOKED_DAYS lang einen leeren Kalender, danach werden sie gelöscht
CREATE TABLE IF NOT EXISTS calendar_feeds(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, name text NOT NULL, token_hash text NOT NULL UNIQUE, prefix text NOT NULL,
  project_id uuid REFERENCES projects ON DELETE CASCADE, only_mine boolean NOT NULL DEFAULT true, expires_at timestamptz, revoked_at timestamptz, last_used_at timestamptz, last_agent text, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS calendar_feeds_user_idx ON calendar_feeds(user_id);
CREATE INDEX IF NOT EXISTS calendar_feeds_project_idx ON calendar_feeds(project_id);
-- Erweiterung: Abo für ein Board, ganztägige Termine, bekannte Apps (Hinweis beim ersten Abruf einer App). board_id bewusst ohne Fremdschlüssel:
-- wird das Board gelöscht, widerruft der Trigger das Abo (leerer Kalender mit Hinweis), die Kennung bleibt für die Anzeige „Board gelöscht“; sweepFeeds entfernt es später
ALTER TABLE calendar_feeds ADD COLUMN IF NOT EXISTS board_id uuid;
ALTER TABLE calendar_feeds ADD COLUMN IF NOT EXISTS all_day boolean NOT NULL DEFAULT false;
ALTER TABLE calendar_feeds ADD COLUMN IF NOT EXISTS agents text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS calendar_feeds_board_idx ON calendar_feeds(board_id) WHERE board_id IS NOT NULL;
CREATE OR REPLACE FUNCTION calendar_feeds_board_gone() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE calendar_feeds SET revoked_at=now() WHERE board_id=OLD.id AND revoked_at IS NULL; RETURN OLD; END $$;
CREATE OR REPLACE TRIGGER calendar_feeds_board_gone BEFORE DELETE ON boards FOR EACH ROW EXECUTE FUNCTION calendar_feeds_board_gone();
-- Papierkorb: gelöschte Karten (und Listen, solange noch Karten von ihnen im Papierkorb liegen) bleiben TRASH_DAYS lang erhalten und sind sonst überall unsichtbar;
-- danach löscht sweepTrash sie endgültig samt Dateien. deleted_by nur zur Anzeige („gelöscht von …“)
ALTER TABLE cards ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES users ON DELETE SET NULL;
ALTER TABLE lists ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE INDEX IF NOT EXISTS cards_deleted_by_idx ON cards(deleted_by);
CREATE INDEX IF NOT EXISTS cards_trash_idx ON cards(deleted_at) WHERE deleted_at IS NOT NULL;
-- Kommentare: Klartext je Karte mit Zeitstempel (Zeitleiste im Kartendialog). Id vom Client (Warteschlange offline), user_id NULL = Konto gelöscht („Ehemalige Person“).
-- Löschen setzt deleted_at (Rückgängig), sweepTrash entfernt sie nach einem Tag endgültig; mit der Karte gehen sie per CASCADE
CREATE TABLE IF NOT EXISTS comments(id uuid PRIMARY KEY, card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, user_id uuid REFERENCES users ON DELETE SET NULL, body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), edited_at timestamptz, deleted_at timestamptz);
CREATE INDEX IF NOT EXISTS comments_card_idx ON comments(card_id, created_at);
CREATE INDEX IF NOT EXISTS comments_user_idx ON comments(user_id);
CREATE INDEX IF NOT EXISTS comments_trash_idx ON comments(deleted_at) WHERE deleted_at IS NOT NULL;
DO $t$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS comments_search_trgm ON comments USING gin (body gin_trgm_ops) WHERE deleted_at IS NULL;
  END IF;
END $t$;
-- Verlauf je Karte: wer wann was an einer Karte geändert hat (logCard in history.ts), nie änderbar, nach CARD_HISTORY_DAYS gelöscht (sweepTrash).
-- user_id NULL = Konto gelöscht, key_id = Änderung über einen API-Schlüssel/MCP, cause = Folge einer Regel (Endliste, Liste gelöscht), data = Werte zum Zeitpunkt (Namen, alt/neu)
CREATE TABLE IF NOT EXISTS card_events(id bigserial PRIMARY KEY, card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, user_id uuid REFERENCES users ON DELETE SET NULL,
  key_id uuid REFERENCES api_keys ON DELETE SET NULL, at timestamptz NOT NULL DEFAULT now(), kind text NOT NULL, cause text, data jsonb NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS card_events_card_idx ON card_events(card_id, at DESC);
CREATE INDEX IF NOT EXISTS card_events_user_idx ON card_events(user_id);
CREATE INDEX IF NOT EXISTS card_events_key_idx ON card_events(key_id);
CREATE INDEX IF NOT EXISTS card_events_at_idx ON card_events(at);
-- Beginn der Aufzeichnung: ältere Änderungen sind nicht erfasst (Hinweis im Verlauf)
INSERT INTO app_migrations(name) VALUES ('card-events') ON CONFLICT DO NOTHING;
-- Benachrichtigungen: je Person, nur für sie lesbar; card_id NULL = tägliche Zusammenfassung der Fälligkeiten.
-- actor_id/key_id = wer es ausgelöst hat, comment_id = Kommentar/Erwähnung, data = Werte zum Zeitpunkt (Titel, Listen, alt/neu, Auszug), count = gebündelte Kommentare
CREATE TABLE IF NOT EXISTS notifications(id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, card_id uuid REFERENCES cards ON DELETE CASCADE,
  actor_id uuid REFERENCES users ON DELETE SET NULL, key_id uuid REFERENCES api_keys ON DELETE SET NULL, comment_id uuid REFERENCES comments ON DELETE CASCADE,
  kind text NOT NULL, cause text, data jsonb NOT NULL DEFAULT '{}', count int NOT NULL DEFAULT 1, at timestamptz NOT NULL DEFAULT now(), read_at timestamptz);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id, at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread_idx ON notifications(user_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS notifications_card_idx ON notifications(card_id);
CREATE INDEX IF NOT EXISTS notifications_actor_idx ON notifications(actor_id);
CREATE INDEX IF NOT EXISTS notifications_key_idx ON notifications(key_id);
CREATE INDEX IF NOT EXISTS notifications_comment_idx ON notifications(comment_id);
CREATE INDEX IF NOT EXISTS notifications_at_idx ON notifications(at);
-- Beobachten: watch = true beobachtet, false = ausdrücklich nicht (auch als zugeordnete Person; ein weiterer eigener Kommentar schaltet es nicht wieder ein)
CREATE TABLE IF NOT EXISTS card_watchers(card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, watch boolean NOT NULL, PRIMARY KEY(card_id, user_id));
CREATE INDEX IF NOT EXISTS card_watchers_user_idx ON card_watchers(user_id);
-- Erwähnungen im Kommentar (Ids aus der Auswahl, nur Personen mit Zugriff aufs Board)
ALTER TABLE comments ADD COLUMN IF NOT EXISTS mentions uuid[] NOT NULL DEFAULT '{}';
-- abgeschaltete Anlässe je Person (mention, member, comment, change, due); keine Zeile = alle an
CREATE TABLE IF NOT EXISTS notify_prefs(user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE, off text[] NOT NULL DEFAULT '{}');
-- tägliche Zusammenfassung: ein Eintrag je Tag (in TIMEZONE), damit sie auch bei Neustart oder mehreren Instanzen nur einmal entsteht
CREATE TABLE IF NOT EXISTS notify_runs(day date PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());
-- Push: ein Abo je Gerät (gehört zu Person und Gerät, nicht zur Sitzung); browser/os nur für die Anzeige
CREATE TABLE IF NOT EXISTS push_subscriptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL, auth text NOT NULL, browser text NOT NULL DEFAULT 'other', os text NOT NULL DEFAULT 'other', created_at timestamptz NOT NULL DEFAULT now(), last_ok_at timestamptz);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id);
-- Einstellungen je Person (off: mention, member, due; Ruhezeit in Minuten nach Mitternacht, Zeitzone des Geräts, auf dem Push zuletzt eingeschaltet wurde)
-- und Zustand der Bremsen (gesendet am Tag in TIMEZONE, Tagesgrenze erreicht, letzte Mitteilung mit Ton, letzter Durchbruch einer Erwähnung)
CREATE TABLE IF NOT EXISTS push_prefs(user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE, off text[] NOT NULL DEFAULT '{}',
  night boolean NOT NULL DEFAULT true, quiet_from smallint NOT NULL DEFAULT 1200, quiet_to smallint NOT NULL DEFAULT 420, weekend boolean NOT NULL DEFAULT true, tz text,
  day date, sent int NOT NULL DEFAULT 0, capped boolean NOT NULL DEFAULT false, loud_at timestamptz, broke_at timestamptz);
-- je Meldung: entschieden (gesendet oder bewusst nicht) und ob mit Ton
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_at timestamptz;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push_loud boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS notifications_push_idx ON notifications(at) WHERE push_at IS NULL AND read_at IS NULL;
-- Archiv: archivierte Karten sind aus dem Board genommen, bleiben vollständig erhalten und lassen sich nur lesen
-- (Schreibschutz in guard). archived_by NULL = automatisch oder Konto gelöscht; archived_batch = Kennung von „Alle Karten archivieren …“ (für „Alle zurückholen …“)
ALTER TABLE cards ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS archived_by uuid REFERENCES users ON DELETE SET NULL;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS archived_batch uuid;
CREATE INDEX IF NOT EXISTS cards_archived_by_idx ON cards(archived_by);
CREATE INDEX IF NOT EXISTS cards_archive_idx ON cards(list_id, archived_at DESC) WHERE archived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS cards_archived_batch_idx ON cards(archived_batch) WHERE archived_batch IS NOT NULL;
-- Automatisch archivieren: je Board nach archive_days Tagen seit dem Häkchen (NULL = nie); archived_auto = vom Lauf archiviert (Anzeige „automatisch“);
-- returned_at = zuletzt aus dem Archiv (oder Papierkorb) ins Board zurückgekommen, die Frist zählt dann von dort neu (sonst wäre die Karte nach spätestens einer Stunde wieder weg)
ALTER TABLE boards ADD COLUMN IF NOT EXISTS archive_days int;
-- Fälligkeit „bald“ je Board: Stunden vor dem Zeitpunkt der Fälligkeit (0–720, 0 = nie), NULL = Standard DUE_SOON_HOURS
ALTER TABLE boards ADD COLUMN IF NOT EXISTS due_soon_hours smallint;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS archived_auto boolean NOT NULL DEFAULT false;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS returned_at timestamptz;
-- Fälligkeiten offener Karten: Kalender-Abo, tägliche Zusammenfassung; ohne Index las jede dieser Abfragen alle Karten
CREATE INDEX IF NOT EXISTS cards_due_open_idx ON cards(due) WHERE due IS NOT NULL AND NOT due_done AND deleted_at IS NULL AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS cards_done_at_idx ON cards(done_at) WHERE due_done AND archived_at IS NULL AND deleted_at IS NULL;
-- Wiederkehrende Karten: eine Regel je Vorlage (card_id), Runden sind Kopien (server/repeat.ts, Logik web/src/recur.ts).
-- starts_at = erster Termin (Tag und Uhrzeit in TIMEZONE), next_at = nächster Termin (NULL = beendet), paused = ruht (nach „Projekt wiederherstellen“, bis bestätigt),
-- list_id = Liste der Runden (weg: die Liste der Vorlage), due_days/due_time = Fälligkeit der Runde, when_open = vorige Runde noch offen: 'skip' oder 'create'
CREATE TABLE IF NOT EXISTS card_repeats(card_id uuid PRIMARY KEY REFERENCES cards ON DELETE CASCADE, rule jsonb NOT NULL, starts_at timestamptz NOT NULL,
  list_id uuid REFERENCES lists ON DELETE SET NULL, due_days int, due_time text, when_open text NOT NULL DEFAULT 'skip' CHECK (when_open IN ('skip','create')),
  ends_at timestamptz, max_runs int, runs int NOT NULL DEFAULT 0, next_at timestamptz, paused boolean NOT NULL DEFAULT false,
  last_card uuid REFERENCES cards ON DELETE SET NULL, created_by uuid REFERENCES users ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS card_repeats_next_idx ON card_repeats(next_at) WHERE next_at IS NOT NULL AND NOT paused;
CREATE INDEX IF NOT EXISTS card_repeats_list_idx ON card_repeats(list_id);
CREATE INDEX IF NOT EXISTS card_repeats_last_idx ON card_repeats(last_card);
CREATE INDEX IF NOT EXISTS card_repeats_by_idx ON card_repeats(created_by);
-- Zuletzt geändert (Schnittstelle v1: updatedAt, Filter updatedSince): Trigger statt jeder einzelnen Route, damit keine Änderung fehlt.
-- An der Karte selbst nur bei echten Änderungen (Titel, Beschreibung, Liste, Position, Fälligkeit, Erledigt, Archiv, Papierkorb); Labels, Personen, Checklisten und Anhänge
-- berühren die Karte je Anweisung einmal (Übergangstabellen, auch bei Massenänderungen nur ein UPDATE). Bestehende Karten tragen den Zeitpunkt der Migration.
ALTER TABLE cards ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE OR REPLACE FUNCTION card_touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE OR REPLACE TRIGGER cards_touch BEFORE UPDATE ON cards FOR EACH ROW
  WHEN ((OLD.title, OLD.description, OLD.list_id, OLD.pos, OLD.due, OLD.due_done, OLD.archived_at, OLD.deleted_at) IS DISTINCT FROM (NEW.title, NEW.description, NEW.list_id, NEW.pos, NEW.due, NEW.due_done, NEW.archived_at, NEW.deleted_at))
  EXECUTE FUNCTION card_touch();
CREATE OR REPLACE FUNCTION card_touch_new() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_ARGV[0] = 'item' THEN UPDATE cards SET updated_at = now() WHERE id IN (SELECT k.card_id FROM nt JOIN checklists k ON k.id = nt.checklist_id);
  ELSE UPDATE cards SET updated_at = now() WHERE id IN (SELECT card_id FROM nt); END IF; RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION card_touch_old() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_ARGV[0] = 'item' THEN UPDATE cards SET updated_at = now() WHERE id IN (SELECT k.card_id FROM ot JOIN checklists k ON k.id = ot.checklist_id);
  ELSE UPDATE cards SET updated_at = now() WHERE id IN (SELECT card_id FROM ot); END IF; RETURN NULL; END $$;
CREATE OR REPLACE TRIGGER card_labels_touch_i AFTER INSERT ON card_labels REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('card');
CREATE OR REPLACE TRIGGER card_labels_touch_d AFTER DELETE ON card_labels REFERENCING OLD TABLE AS ot FOR EACH STATEMENT EXECUTE FUNCTION card_touch_old('card');
CREATE OR REPLACE TRIGGER card_members_touch_i AFTER INSERT ON card_members REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('card');
CREATE OR REPLACE TRIGGER card_members_touch_d AFTER DELETE ON card_members REFERENCING OLD TABLE AS ot FOR EACH STATEMENT EXECUTE FUNCTION card_touch_old('card');
CREATE OR REPLACE TRIGGER checklists_touch_i AFTER INSERT ON checklists REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('card');
CREATE OR REPLACE TRIGGER checklists_touch_u AFTER UPDATE ON checklists REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('card');
CREATE OR REPLACE TRIGGER checklists_touch_d AFTER DELETE ON checklists REFERENCING OLD TABLE AS ot FOR EACH STATEMENT EXECUTE FUNCTION card_touch_old('card');
CREATE OR REPLACE TRIGGER checklist_items_touch_i AFTER INSERT ON checklist_items REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('item');
CREATE OR REPLACE TRIGGER checklist_items_touch_u AFTER UPDATE ON checklist_items REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('item');
CREATE OR REPLACE TRIGGER checklist_items_touch_d AFTER DELETE ON checklist_items REFERENCING OLD TABLE AS ot FOR EACH STATEMENT EXECUTE FUNCTION card_touch_old('item');
CREATE OR REPLACE TRIGGER attachments_touch_i AFTER INSERT ON attachments REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('card');
CREATE OR REPLACE TRIGGER attachments_touch_u AFTER UPDATE ON attachments REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION card_touch_new('card');
CREATE OR REPLACE TRIGGER attachments_touch_d AFTER DELETE ON attachments REFERENCING OLD TABLE AS ot FOR EACH STATEMENT EXECUTE FUNCTION card_touch_old('card');
CREATE INDEX IF NOT EXISTS cards_list_updated_idx ON cards(list_id, updated_at, id) WHERE deleted_at IS NULL;
-- Vorfälle (POST /api/v1/boards/:id/events): Kennung von außen an der Karte (nur beim Anlegen gesetzt, nie kopiert); event_repeats bündelt „erneut gemeldet“
-- in höchstens einen Kommentar je 30 Minuten (Zähler n, comment_id ohne Fremdschlüssel, weil Kommentare weich gelöscht werden)
ALTER TABLE cards ADD COLUMN IF NOT EXISTS external_id text;
CREATE INDEX IF NOT EXISTS cards_external_idx ON cards(external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;
-- event_resolved_at: Entwarnung erhalten; die Karte gilt danach nicht mehr als offener Vorfall, auch wenn sie offen bleibt (onResolve comment) oder wieder geöffnet wird
ALTER TABLE cards ADD COLUMN IF NOT EXISTS event_resolved_at timestamptz;
CREATE TABLE IF NOT EXISTS event_repeats(card_id uuid PRIMARY KEY REFERENCES cards ON DELETE CASCADE, comment_id uuid NOT NULL, n int NOT NULL, first_at timestamptz NOT NULL DEFAULT now());
-- Verbundene Apps: eine Zustimmung je Person und App (app_grants, refresh_hash = Hash des Erneuerungsschlüssels),
-- dazu kurzlebige Zugangsschlüssel (app_tokens, 1 Stunde). Trennen löscht die Zeile samt Zugangsschlüsseln; eine neue Zustimmung ersetzt die alte derselben App.
CREATE TABLE IF NOT EXISTS app_grants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, client text NOT NULL,
  refresh_hash text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz);
CREATE UNIQUE INDEX IF NOT EXISTS app_grants_user_client ON app_grants(user_id, client);
CREATE TABLE IF NOT EXISTS app_tokens(token_hash text PRIMARY KEY, grant_id uuid NOT NULL REFERENCES app_grants ON DELETE CASCADE, expires_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS app_tokens_grant_idx ON app_tokens(grant_id);
CREATE INDEX IF NOT EXISTS app_tokens_expires_idx ON app_tokens(expires_at);
-- Es gibt nur eine App, ihre Kennung heißt einheitlich 'wiki' (einmalig über app_migrations)
-- Erwähnungen im Wiki: scope = Rechte der Zustimmung (ältere: nur Lesen), back_key = Schlüssel des Wikis für
-- diese Person (verschlüsselt mit seal), mit dem Pinak die Titel der Seiten erfragt. card_refs: eine Seite im Wiki (ref = Kennung der Seite) erwähnt die Karte. Ohne Titel:
-- den fragt Pinak beim Anzeigen für die ansehende Person nach. Nicht kopiert und nicht exportiert (die Seite erwähnt die ursprüngliche Karte)
ALTER TABLE app_grants ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'cards:read';
ALTER TABLE app_grants ADD COLUMN IF NOT EXISTS back_key text;
CREATE TABLE IF NOT EXISTS card_refs(card_id uuid NOT NULL REFERENCES cards ON DELETE CASCADE, client text NOT NULL, ref text NOT NULL,
  created_by uuid REFERENCES users ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(card_id, client, ref));
CREATE INDEX IF NOT EXISTS card_refs_ref_idx ON card_refs(client, ref);
CREATE INDEX IF NOT EXISTS card_refs_by_idx ON card_refs(created_by) WHERE created_by IS NOT NULL;
DO $$ BEGIN
  INSERT INTO app_migrations(name) VALUES ('app-client-wiki') ON CONFLICT DO NOTHING;
  IF FOUND THEN UPDATE app_grants SET client='wiki' WHERE client<>'wiki'; UPDATE card_refs SET client='wiki' WHERE client<>'wiki'; END IF;
END $$;
-- Dienstkonten: ein Eintrag in users ohne Anmeldung, gehört zu genau einem Projekt (service_project), steht wie eine Person
-- in Boards (members, Rechte weiter über board_level). Nie Projektleitung (can_lead bleibt false), nie Anmeldung (sub 'pinak-service:…'), keine Prüfung beim Anmeldedienst.
-- service_removed_at = entfernt: Schlüssel widerrufen, aus allen Boards genommen, der Eintrag bleibt für Verlauf und Kommentare. api_keys.warned = zuletzt gewarnt (14 bzw. 3 Tage vor Ablauf)
ALTER TABLE users ADD COLUMN IF NOT EXISTS service_project uuid REFERENCES projects ON DELETE CASCADE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS service_by uuid REFERENCES users ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS service_removed_at timestamptz;
CREATE INDEX IF NOT EXISTS users_service_idx ON users(service_project) WHERE service_project IS NOT NULL;
CREATE INDEX IF NOT EXISTS users_service_by_idx ON users(service_by) WHERE service_by IS NOT NULL;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS warned smallint;
-- Wer zu einem Projekt gehört: seine Leitungen (auch ruhende) und alle Personen in mindestens einem seiner Boards
CREATE OR REPLACE VIEW project_people AS
  SELECT project_id, user_id FROM project_members
  UNION SELECT b.project_id, m.user_id FROM members m JOIN boards b ON b.id = m.board_id WHERE b.project_id IS NOT NULL;
-- Zugriffsstufe einer Person auf ein Board (0 keiner, 1 Betrachter, 2 Bearbeiter, 3 Projektleitung): einzige Quelle der Wahrheit für alle Rechteprüfungen.
-- Projektleitung = Projektrolle lead UND in der Gruppe der Projektleiter (users.can_lead), ohne Eintrag im Board; alle anderen brauchen die Mitgliedschaft im Board.
-- Administratoren haben keinen Zugriff auf Karteninhalte.
CREATE OR REPLACE FUNCTION board_level(b uuid, u uuid) RETURNS int LANGUAGE sql STABLE AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN pm.role = 'lead' AND us.can_lead THEN 3
      ELSE (CASE m.role WHEN 'editor' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END)
      END
    FROM boards bo
    JOIN users us ON us.id = u
    LEFT JOIN project_members pm ON pm.project_id = bo.project_id AND pm.user_id = u
    LEFT JOIN members m ON m.board_id = bo.id AND m.user_id = u
    WHERE bo.id = b), 0)
$$;`;
