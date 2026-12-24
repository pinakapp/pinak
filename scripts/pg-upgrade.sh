#!/usr/bin/env bash
# Umstieg der Pinak-Datenbank auf eine neue Postgres-Hauptversion (z. B. 17 → 18) per Dump und Wiederherstellung.
# Läuft auf dem Docker-Host, braucht nur docker (keine Zugangsdaten, kein Repo: die Datei allein genügt).
#
# Ablauf:
#   1. Prüfen: Postgres-Container läuft, Hauptversion kleiner als die des neuen Images, neues Volume gibt es noch nicht
#   2. Pinak-Container stoppen (sonst gingen Änderungen nach dem Dump verloren)
#   3. pg_dump (Custom-Format) nach BACKUP_DIR (bleibt liegen, zugleich die Sicherung vor dem Umstieg) und Zeilen je Tabelle zählen
#   4. Neues Volume <Projekt>_pgdata anlegen (mit Compose-Labels), darin mit dem neuen Image eine Datenbank einrichten
#      (Standard: gleicher Benutzer, gleiches Passwort, gleicher Name; mit NEW_DB_USER/NEW_DB_NAME neue Werte und ein
#      neu erzeugtes Passwort), Dump wiederherstellen, Statistiken neu berechnen
#   5. Vergleich: gleiche Tabellen, gleiche Zeilenzahl je Tabelle, gleiche Erweiterungen; Hilfscontainer entfernen
# Das alte Volume und der alte Container bleiben unverändert. Bei einem Fehler wird das neue Volume entfernt und
# Pinak wieder gestartet. Nach Erfolg bleibt Pinak gestoppt, bis die compose-Datei umgestellt ist:
#     image: postgres:18-alpine
#     volumes: [pgdata:/var/lib/postgresql]      # ab 18: Volume auf /var/lib/postgresql, nicht mehr …/data
#   und unter volumes: auf oberster Ebene  pgdata:  ergänzen (db: stehen lassen, das ist der Rückweg).
#   Mit neuem Benutzer oder Namen zugleich POSTGRES_USER, POSTGRES_PASSWORD und POSTGRES_DB in der .env ersetzen
#   (das Skript gibt die Zeilen aus und legt sie als pinak-pg<neu>-env-….txt neben den Dump).
#   Dann den Stack neu ausrollen (docker compose up -d).
# Rückweg: compose-Datei zurück auf postgres:17-alpine und db:/var/lib/postgresql/data, bei neuem Benutzer oder Namen
#   auch die alten Werte in der .env, neu ausrollen (Änderungen seit dem Umstieg fehlen dann). Altes Volume erst löschen, wenn alles läuft (docker volume rm <Projekt>_db).
#
# Einstellungen per Umgebungsvariable (alle optional):
#   COMPOSE_PROJECT Name des Compose-Projekts        (Standard: pinak)
#   DB_CONTAINER / APP_CONTAINER                     (Standard: per Compose-Label gefunden, Dienste db und pinak)
#   DB_USER / DB_NAME                                (Standard: POSTGRES_USER / POSTGRES_DB des Containers, sonst pinak)
#   NEW_IMAGE       neues Postgres-Image             (Standard: postgres:18-alpine; dasselbe wie danach in der compose-Datei)
#   NEW_VOLUME      Schlüssel des neuen Volumes      (Standard: pgdata → Volume <Projekt>_pgdata)
#   NEW_DB_USER / NEW_DB_NAME  Benutzer und Name der neuen Datenbank (Standard: wie bisher; nur a–z, 0–9, _)
#                   Weicht einer davon ab, erzeugt das Skript ein neues Passwort (48 Hex-Zeichen).
#   BACKUP_DIR      Ablage für den Dump              (Standard: ~/pinak-backups)
# Dauer: wenige Sekunden bis Minuten (je nach Datenmenge); so lange ist Pinak nicht erreichbar.
# Die Sicherung der Anhänge (Volume uploads) ist davon nicht betroffen; vorher trotzdem scripts/backup-db.sh laufen lassen.
set -euo pipefail
umask 077

COMPOSE_PROJECT="${COMPOSE_PROJECT:-pinak}"
NEW_IMAGE="${NEW_IMAGE:-postgres:18-alpine}"
NEW_VOLUME="${NEW_VOLUME:-pgdata}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/pinak-backups}"
VOL="${COMPOSE_PROJECT}_${NEW_VOLUME}"
TMP_CT="pinak-pg-upgrade-$$"
log() { echo "$(date '+%F %T') $*"; }
die() { log "FEHLER: $*" >&2; exit 1; }

command -v docker >/dev/null || die "docker nicht gefunden"
find_ct() { docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --filter "label=com.docker.compose.service=$1" | head -n1; }
DB_CT="${DB_CONTAINER:-$(find_ct db)}"; APP_CT="${APP_CONTAINER:-$(find_ct pinak)}"
[ -n "$DB_CT" ] || die "Postgres-Container nicht gefunden (COMPOSE_PROJECT=$COMPOSE_PROJECT; sonst DB_CONTAINER setzen)"
[ -n "$APP_CT" ] || die "Pinak-Container nicht gefunden oder nicht gestartet (sonst APP_CONTAINER setzen)"

envof() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DB_CT" 2>/dev/null | sed -n "s/^$1=//p" | head -n1 || true; }
DB_USER="${DB_USER:-$(envof POSTGRES_USER)}"; DB_USER="${DB_USER:-pinak}"
DB_NAME="${DB_NAME:-$(envof POSTGRES_DB)}"; DB_NAME="${DB_NAME:-$DB_USER}"
DB_PASS="$(envof POSTGRES_PASSWORD)"
[ -n "$DB_PASS" ] || die "POSTGRES_PASSWORD im Postgres-Container nicht gefunden"
NEW_USER="${NEW_DB_USER:-$DB_USER}"; NEW_NAME="${NEW_DB_NAME:-$DB_NAME}"; NEW_PASS="$DB_PASS"
for v in "$NEW_USER" "$NEW_NAME"; do [[ "$v" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "Ungültiger Name „$v“ (erlaubt: a–z, 0–9 und _, nicht mit einer Ziffer beginnend)"; done
case "$NEW_NAME" in postgres|template0|template1) die "„$NEW_NAME“ ist als Name der Datenbank nicht möglich";; esac
CHANGED=0; [ "$NEW_USER" = "$DB_USER" ] && [ "$NEW_NAME" = "$DB_NAME" ] || CHANGED=1
if [ "$CHANGED" = 1 ]; then NEW_PASS="$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')"; [ ${#NEW_PASS} = 48 ] || die "Passwort ließ sich nicht erzeugen"; fi
old_psql() { docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$DB_CT" psql -U "$DB_USER" -v ON_ERROR_STOP=1 -qAt "$@"; }
new_psql() { docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$TMP_CT" psql -U "$NEW_USER" -v ON_ERROR_STOP=1 -qAt "$@"; }

# 1. Prüfen
OLD_NUM="$(old_psql -d "$DB_NAME" -c 'SHOW server_version_num')" || die "Datenbank $DB_NAME im Container $DB_CT nicht erreichbar"
OLD_MAJOR=$((OLD_NUM / 10000))
docker image inspect "$NEW_IMAGE" >/dev/null 2>&1 || { log "Lade $NEW_IMAGE"; docker pull -q "$NEW_IMAGE" >/dev/null || die "Image $NEW_IMAGE nicht ladbar"; }
NEW_MAJOR="$(docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$NEW_IMAGE" | sed -n 's/^PG_MAJOR=//p')"
[[ "$NEW_MAJOR" =~ ^[0-9]+$ ]] || die "Hauptversion von $NEW_IMAGE nicht erkennbar"
[ "$OLD_MAJOR" -lt "$NEW_MAJOR" ] || die "Datenbank läuft bereits mit Postgres $OLD_MAJOR, $NEW_IMAGE ist $NEW_MAJOR: nichts zu tun"
[ "$NEW_MAJOR" -ge 18 ] && MOUNT=/var/lib/postgresql || MOUNT=/var/lib/postgresql/data
! docker volume inspect "$VOL" >/dev/null 2>&1 || die "Volume $VOL gibt es schon (Rest eines früheren Laufs?). Prüfen und mit  docker volume rm $VOL  entfernen"
others="$(old_psql -d postgres -c "SELECT string_agg(datname, ', ') FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres', '$DB_NAME', '${DB_NAME}_restorecheck')")"
[ -z "$others" ] || die "Weitere Datenbanken gefunden ($others); das Skript übernimmt nur $DB_NAME"
mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
STAMP="$(date +%F_%H%M%S)"; DUMP="$BACKUP_DIR/pinak-pg$OLD_MAJOR-vor-pg$NEW_MAJOR-$STAMP.dump"; ENV_OUT="$BACKUP_DIR/pinak-pg$NEW_MAJOR-env-$STAMP.txt"
log "Umstieg Postgres $OLD_MAJOR → $NEW_MAJOR: Datenbank $DB_NAME aus $DB_CT, neues Volume $VOL ($NEW_IMAGE)"
[ "$CHANGED" = 0 ] || log "Neue Datenbank $NEW_NAME mit Benutzer $NEW_USER und neuem Passwort (bisher $DB_NAME / $DB_USER)"

APP_STOPPED=0; VOL_MADE=0; DONE=0
cleanup() {
  docker rm -f "$TMP_CT" >/dev/null 2>&1 || true
  docker network rm "$TMP_CT" >/dev/null 2>&1 || true
  rm -f "$DUMP.partial"
  if [ "$DONE" != 1 ]; then
    [ "$VOL_MADE" = 1 ] && { docker volume rm "$VOL" >/dev/null 2>&1 && log "Neues Volume $VOL wieder entfernt"; }
    [ "$APP_STOPPED" = 1 ] && { docker start "$APP_CT" >/dev/null && log "Pinak wieder gestartet (alte Datenbank unverändert)"; }
  fi
}
trap cleanup EXIT

# 2. Pinak stoppen
log "Stoppe Pinak ($APP_CT)"
docker stop -t 30 "$APP_CT" >/dev/null; APP_STOPPED=1
busy="$(old_psql -d postgres -c "SELECT count(*) FROM pg_stat_activity WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid()")"
[ "$busy" = 0 ] || die "Noch $busy Verbindung(en) zu $DB_NAME offen (läuft noch etwas anderes auf der Datenbank?)"

# 3. Dump und Zählung
COUNT_SQL="SELECT string_agg(format('SELECT %L, count(*) FROM %I.%I', table_name, table_schema, table_name), ' UNION ALL ' ORDER BY table_name) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
counts() { local q; q="$("$1" -d "$2" -c "$COUNT_SQL")"; [ -n "$q" ] || return 1; "$1" -d "$2" -F ' ' -c "$q" | sort; }
EXT_SQL="SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension"
log "Sichere Datenbank nach $DUMP"
docker exec "$DB_CT" pg_dump -U "$DB_USER" -Fc "$DB_NAME" > "$DUMP.partial"
[ -s "$DUMP.partial" ] || die "Dump ist leer"
docker exec -i "$DB_CT" pg_restore --list < "$DUMP.partial" > /dev/null || die "Dump nicht lesbar (pg_restore --list)"
mv "$DUMP.partial" "$DUMP"
OLD_COUNTS="$(counts old_psql "$DB_NAME")" || die "Keine Tabellen in $DB_NAME gefunden"
OLD_EXT="$(old_psql -d "$DB_NAME" -c "$EXT_SQL")"

# 4. Neues Volume und Wiederherstellung
docker volume create --label "com.docker.compose.project=$COMPOSE_PROJECT" --label "com.docker.compose.volume=$NEW_VOLUME" "$VOL" >/dev/null; VOL_MADE=1
log "Richte Postgres $NEW_MAJOR im Volume $VOL ein"
ENVF="$(mktemp)"; printf 'POSTGRES_USER=%s\nPOSTGRES_PASSWORD=%s\nPOSTGRES_DB=%s\n' "$NEW_USER" "$NEW_PASS" "$NEW_NAME" > "$ENVF"
# Eigenes internes Netz (ohne Zugang nach außen): nur darüber prüft Postgres das Passwort, 127.0.0.1 gilt im Image ohne
docker network create --internal "$TMP_CT" >/dev/null || die "Netz für den Hilfscontainer lässt sich nicht anlegen"
docker run -d --name "$TMP_CT" --network "$TMP_CT" --env-file "$ENVF" -v "$VOL:$MOUNT" "$NEW_IMAGE" >/dev/null || { rm -f "$ENVF"; die "Hilfscontainer mit $NEW_IMAGE startet nicht"; }
rm -f "$ENVF"
# Bereit erst, wenn die Einrichtung durch ist: währenddessen lauscht Postgres nur am Socket, nicht auf TCP
for _ in $(seq 120); do
  [ "$(docker inspect -f '{{.State.Running}}' "$TMP_CT")" = true ] || break
  docker exec "$TMP_CT" pg_isready -q -h 127.0.0.1 -U "$NEW_USER" 2>/dev/null && break; sleep 1
done
docker exec "$TMP_CT" pg_isready -q -h 127.0.0.1 -U "$NEW_USER" || { docker logs --tail 20 "$TMP_CT" >&2; die "Postgres $NEW_MAJOR wird nicht bereit"; }
log "Stelle Dump wieder her"
docker exec -i "$TMP_CT" pg_restore -U "$NEW_USER" -d "$NEW_NAME" --no-owner --no-acl --exit-on-error < "$DUMP" || die "Wiederherstellung fehlgeschlagen"
docker exec "$TMP_CT" vacuumdb -q -U "$NEW_USER" -d "$NEW_NAME" --analyze-only || die "Statistiken (ANALYZE) fehlgeschlagen"

# 5. Vergleich
NEW_COUNTS="$(counts new_psql "$NEW_NAME")" || die "Nach der Wiederherstellung keine Tabellen"
if [ "$OLD_COUNTS" != "$NEW_COUNTS" ]; then
  diff <(echo "$OLD_COUNTS") <(echo "$NEW_COUNTS") >&2 || true
  die "Zeilenzahlen weichen ab (links alt, rechts neu)"
fi
NEW_EXT="$(new_psql -d "$NEW_NAME" -c "$EXT_SQL")"
[ "$OLD_EXT" = "$NEW_EXT" ] || die "Erweiterungen weichen ab (alt $OLD_EXT, neu $NEW_EXT)"
VER="$(new_psql -d "$NEW_NAME" -c 'SHOW server_version')"
# Anmeldung wie später Pinak: per Passwort über das Netz (ein falsches muss scheitern, sonst wird gar nicht geprüft)
IP="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$TMP_CT")"
login() { docker exec -e PGPASSWORD="$1" "$TMP_CT" psql -h "$IP" -U "$NEW_USER" -d "$NEW_NAME" -qAtc 'SELECT 1' >/dev/null 2>&1; }
login "$NEW_PASS" || die "Anmeldung an der neuen Datenbank mit Passwort scheitert"
! login "falsch-$NEW_PASS" || die "Die neue Datenbank prüft das Passwort nicht"
docker stop -t 30 "$TMP_CT" >/dev/null || die "Hilfscontainer lässt sich nicht sauber stoppen"
docker rm "$TMP_CT" >/dev/null; docker network rm "$TMP_CT" >/dev/null || true
DONE=1
log "Vergleich ok: $(wc -l <<<"$NEW_COUNTS") Tabellen, $(awk '{s+=$2} END {print s}' <<<"$NEW_COUNTS") Zeilen, Erweiterungen $NEW_EXT"
log "Fertig: Daten liegen mit Postgres $VER im Volume $VOL; Pinak bleibt gestoppt."
if [ "$CHANGED" = 1 ]; then
  printf 'POSTGRES_USER=%s\nPOSTGRES_PASSWORD=%s\nPOSTGRES_DB=%s\n' "$NEW_USER" "$NEW_PASS" "$NEW_NAME" > "$ENV_OUT"
  printf '\nNeue Werte für die .env (POSTGRES_USER, POSTGRES_PASSWORD und POSTGRES_DB ersetzen; auch in %s):\n' "$ENV_OUT"
  cat "$ENV_OUT"
  echo "Die alten Werte aufheben: Sie gehören zum Rückweg."
fi
n=3
echo
echo "Nächste Schritte (compose-Datei des Projekts $COMPOSE_PROJECT):"
echo "  1. Dienst db:  image: $NEW_IMAGE"
echo "                 volumes: [$NEW_VOLUME:$MOUNT]"
echo "  2. Ganz unten unter volumes:  $NEW_VOLUME:  ergänzen (db: stehen lassen = Rückweg)"
[ "$CHANGED" = 0 ] || { echo "  3. In der .env die drei Werte von oben eintragen (zugleich mit der compose-Datei)"; n=4; }
echo "  $n. Neu ausrollen (docker compose up -d), dann anmelden und Boards prüfen."
echo "Ohne Umstellung zurück zur alten Datenbank:  docker start $APP_CT"
echo "Sicherung von vor dem Umstieg: $DUMP"
