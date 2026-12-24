#!/usr/bin/env bash
# Sicherung von pinak (Postgres + Anhänge) auf dem Docker-Host, z. B. per Cron:
#   17 3 * * *  /pfad/zu/scripts/backup-db.sh >> ~/pinak-backups/backup.log 2>&1
#
# Was passiert:
#   1. pg_dump (Custom-Format) aus dem Postgres-Container, erst als .partial geschrieben, dann umbenannt
#   2. Anhänge (/data/uploads im pinak-Container) als .tar.gz
#   3. Prüfung: Dump lesbar (pg_restore --list) und Probe-Wiederherstellung in eine Wegwerf-Datenbank
#      (gleiche Tabellenzahl wie das Original; die Wegwerf-Datenbank wird sofort wieder gelöscht)
#   4. Aufräumen: Dateien älter als KEEP_DAYS entfernen, aber nie unter MIN_KEEP neueste Dateien je Art
#   5. Optional: Kopie auf einen anderen Rechner (RSYNC_TARGET), damit die Sicherung einen Ausfall des Hosts überlebt
# Läuft nur, wenn sich nichts überschneidet (flock). Beendet sich mit Fehlercode ≠ 0, wenn etwas nicht klappt.
#
# Einstellungen per Umgebungsvariable (alle optional):
#   BACKUP_DIR      Zielordner                       (Standard: ~/pinak-backups, Rechte 700)
#   COMPOSE_PROJECT Name des Compose-Projekts        (Standard: pinak)
#   DB_CONTAINER    Name/ID des Postgres-Containers  (Standard: per Compose-Label gefunden)
#   APP_CONTAINER   Name/ID des pinak-Containers     (Standard: per Compose-Label gefunden)
#   DB_USER / DB_NAME                                (Standard: POSTGRES_USER / POSTGRES_DB des Containers, sonst pinak)
#   KEEP_DAYS=14  MIN_KEEP=3  RESTORE_CHECK=1  RSYNC_TARGET=benutzer@host:/pfad/
#
# Wiederherstellen (in eine leere Datenbank; die App vorher stoppen):
#   (pinak = POSTGRES_USER / POSTGRES_DB aus der .env, sonst den eigenen Wert einsetzen)
#   docker exec -i <db-container> psql -U pinak -d postgres -c "DROP DATABASE pinak" -c "CREATE DATABASE pinak"
#   docker exec -i <db-container> pg_restore -U pinak -d pinak --no-owner < pinak-db-JJJJ-MM-TT_HHMM.dump
#   docker exec -i <app-container> sh -c 'tar xzf - -C /data' < pinak-uploads-JJJJ-MM-TT_HHMM.tar.gz   # nur bei Verlust der Anhänge
# Die Sicherung enthält alle Nutzerdaten (Namen, E-Mail-Adressen, Inhalte): nicht öffentlich ablegen.
set -euo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-$HOME/pinak-backups}"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-pinak}"
KEEP_DAYS="${KEEP_DAYS:-14}"; MIN_KEEP="${MIN_KEEP:-3}"; RESTORE_CHECK="${RESTORE_CHECK:-1}"
log() { echo "$(date '+%F %T') $*"; }
die() { log "FEHLER: $*" >&2; exit 1; }

command -v docker >/dev/null || die "docker nicht gefunden"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ && "$MIN_KEEP" =~ ^[0-9]+$ ]] || die "KEEP_DAYS und MIN_KEEP müssen Zahlen sein"
mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
exec 9>"$BACKUP_DIR/.lock"; flock -n 9 || { log "Läuft schon, übersprungen"; exit 0; }

find_ct() { docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --filter "label=com.docker.compose.service=$1" | head -n1; }
DB_CT="${DB_CONTAINER:-$(find_ct db)}"; APP_CT="${APP_CONTAINER:-$(find_ct pinak)}"
[ -n "$DB_CT" ] || die "Postgres-Container nicht gefunden (COMPOSE_PROJECT=$COMPOSE_PROJECT; sonst DB_CONTAINER setzen)"
[ -n "$APP_CT" ] || die "pinak-Container nicht gefunden (sonst APP_CONTAINER setzen)"
envof() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DB_CT" 2>/dev/null | sed -n "s/^$1=//p" | head -n1 || true; }   # Werte aus dem Postgres-Container
DB_USER="${DB_USER:-$(envof POSTGRES_USER)}"; DB_USER="${DB_USER:-pinak}"; DB_NAME="${DB_NAME:-$(envof POSTGRES_DB)}"; DB_NAME="${DB_NAME:-$DB_USER}"
CHECK_DB="${DB_NAME}_restorecheck"
psql_() { docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$DB_CT" psql -U "$DB_USER" -v ON_ERROR_STOP=1 -qAt "$@"; }

STAMP="$(date +%F_%H%M)"
DUMP="$BACKUP_DIR/pinak-db-$STAMP.dump"; FILES="$BACKUP_DIR/pinak-uploads-$STAMP.tar.gz"
cleanup() { rm -f "$DUMP.partial" "$FILES.partial"; docker exec "$DB_CT" psql -U "$DB_USER" -d postgres -qc "DROP DATABASE IF EXISTS \"$CHECK_DB\"" >/dev/null 2>&1 || true; }
trap cleanup EXIT

log "Sichere Datenbank $DB_NAME aus $DB_CT"
docker exec "$DB_CT" pg_dump -U "$DB_USER" -Fc "$DB_NAME" > "$DUMP.partial"
[ -s "$DUMP.partial" ] || die "Dump ist leer"
docker exec -i "$DB_CT" pg_restore --list < "$DUMP.partial" > /dev/null || die "Dump nicht lesbar (pg_restore --list)"

if [ "$RESTORE_CHECK" = 1 ]; then
  log "Probe-Wiederherstellung in $CHECK_DB"
  psql_ -d postgres -c "DROP DATABASE IF EXISTS \"$CHECK_DB\"" -c "CREATE DATABASE \"$CHECK_DB\"" >/dev/null
  docker exec -i "$DB_CT" pg_restore -U "$DB_USER" -d "$CHECK_DB" --no-owner --exit-on-error < "$DUMP.partial" || die "Probe-Wiederherstellung fehlgeschlagen"
  q="SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"
  live="$(psql_ -d "$DB_NAME" -c "$q")"; chk="$(psql_ -d "$CHECK_DB" -c "$q")"
  [ "$live" = "$chk" ] && [ "$chk" -gt 0 ] || die "Tabellenzahl stimmt nicht (Original $live, Wiederherstellung $chk)"
  log "Probe ok: $chk Tabellen, $(psql_ -d "$CHECK_DB" -c 'SELECT count(*) FROM users') Benutzer, $(psql_ -d "$CHECK_DB" -c 'SELECT count(*) FROM cards') Karten"
fi
mv "$DUMP.partial" "$DUMP"

log "Sichere Anhänge aus $APP_CT"
docker exec "$APP_CT" tar czf - -C /data uploads > "$FILES.partial" || log "Hinweis: tar meldete Warnungen (z. B. Datei während der Sicherung geändert); das Archiv wird geprüft"
tar tzf "$FILES.partial" >/dev/null 2>&1 || die "Anhänge-Archiv nicht lesbar"
mv "$FILES.partial" "$FILES"

# Aufräumen je Art: alles älter als KEEP_DAYS weg, aber die MIN_KEEP neuesten bleiben immer
for kind in db uploads; do
  mapfile -t all < <(ls -1t "$BACKUP_DIR"/pinak-"$kind"-*.* 2>/dev/null || true)
  for ((i = MIN_KEEP; i < ${#all[@]}; i++)); do
    f="${all[$i]}"; [ -n "$(find "$f" -mtime +"$KEEP_DAYS" -print 2>/dev/null)" ] && { rm -f -- "$f"; log "Entfernt (älter als $KEEP_DAYS Tage): $(basename "$f")"; }
  done
done

if [ -n "${RSYNC_TARGET:-}" ]; then
  log "Kopiere nach $RSYNC_TARGET"
  rsync -a --chmod=F600 "$DUMP" "$FILES" "$RSYNC_TARGET" || { log "FEHLER: Kopie nach $RSYNC_TARGET fehlgeschlagen" >&2; exit 3; }
fi
log "Fertig: $(basename "$DUMP") ($(du -h "$DUMP" | cut -f1)), $(basename "$FILES") ($(du -h "$FILES" | cut -f1))"
