#!/usr/bin/env bash
# Test für scripts/pg-upgrade.sh (Postgres 17 → 18) in einem eigenen Wegwerf-Projekt pinak-pgtest:
# Postgres 17 mit den Daten aus dem Dev-Stack (pinak-dev-db-1 muss laufen, mit Daten) und einem Platzhalter für Pinak.
# Prüft Umstieg, Umstellung der compose-Datei (ohne Warnung zum Volume), Daten, Rückweg, Fehlerfälle und den Umstieg mit
# neuem Benutzer, Namen und Passwort (samt backup-db.sh und revoke-sessions.sh ohne Angaben). Räumt danach alles weg.
set -uo pipefail
cd "$(dirname "$0")/.."
P=pinak-pgtest; T=$(mktemp -d); export BACKUP_DIR="$T/backups" COMPOSE_PROJECT=$P
pass=0; fail=0; ok() { echo "  ok   $1"; pass=$((pass+1)); }; ko() { echo "  FAIL $1"; fail=$((fail+1)); }
chk() { if eval "$2"; then ok "$1"; else ko "$1"; fi; }
run() { scripts/pg-upgrade.sh "$@" 2>&1; }
compose_file() {   # $1 = Image, $2 = Volume-Eintrag, $3/$4/$5 = Benutzer/Passwort/Datenbank (Standard alt/geheim-pgtest/alt)
  local u="${3:-alt}" pw="${4:-geheim-pgtest}" d="${5:-alt}"
  cat > "$T/compose.yml" <<EOF
name: $P
services:
  pinak:
    image: alpine:3
    command: [sh, -c, 'mkdir -p /data/uploads && exec sleep infinity']
    init: true
    volumes: [uploads:/data]
  db:
    image: $1
    environment: { POSTGRES_USER: $u, POSTGRES_PASSWORD: $pw, POSTGRES_DB: $d }
    volumes: [$2]
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U $u -d $d"], interval: 1s, retries: 60 }
volumes:
  db:
  pgdata:
  uploads:
EOF
}
dc() { docker compose -f "$T/compose.yml" "$@"; }
QU=alt; QD=alt; q() { docker exec "$P-db-1" psql -U "$QU" -d "$QD" -qAt -c "$1"; }
app_running() { [ "$(docker inspect -f '{{.State.Running}}' "$P-pinak-1" 2>/dev/null)" = true ]; }
cleanup() { [ -f "$T/compose.yml" ] && dc down -v >/dev/null 2>&1; docker volume rm "${P}_pgdata" "${P}_db" "${P}_uploads" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
docker volume rm ${P}_uploads >/dev/null 2>&1

echo "== Vorbereitung: Postgres 17 mit Daten aus dem Dev-Stack"
compose_file postgres:17-alpine db:/var/lib/postgresql/data
dc up -d --wait >/dev/null 2>&1 || { echo "Testprojekt startet nicht"; exit 1; }
docker exec pinak-dev-db-1 pg_dump -U pinak -Fc pinak > "$T/dev.dump"
docker exec -i "$P-db-1" pg_restore -U alt -d alt --no-owner --exit-on-error < "$T/dev.dump" || { echo "Daten aus dem Dev-Stack nicht übernehmbar"; exit 1; }
CARDS=$(q "SELECT count(*) FROM cards"); USERS=$(q "SELECT count(*) FROM users")
chk "Testdaten vorhanden ($CARDS Karten, $USERS Personen)" "[ $CARDS -gt 0 ] && [ $USERS -gt 0 ]"
q "SELECT plain FROM cards WHERE plain <> '' LIMIT 1" > "$T/plain17"

echo "== Fehlerfälle vor dem Umstieg (alte Datenbank bleibt, Pinak läuft weiter)"
OUT=$(COMPOSE_PROJECT=nix run); RC=$?; chk "unbekanntes Projekt: Fehler mit Hinweis" "[ $RC != 0 ] && grep -q 'Postgres-Container nicht gefunden' <<<\"\$OUT\""
OUT=$(NEW_IMAGE=postgres:17-alpine run); RC=$?; chk "gleiche Hauptversion: nichts zu tun" "[ $RC != 0 ] && grep -q 'nichts zu tun' <<<\"\$OUT\""
docker volume create "${P}_pgdata" >/dev/null
OUT=$(run); RC=$?; chk "neues Volume gibt es schon: Abbruch vor dem Stoppen" "[ $RC != 0 ] && grep -q 'gibt es schon' <<<\"\$OUT\" && app_running"
docker volume rm "${P}_pgdata" >/dev/null
docker exec "$P-db-1" psql -U alt -d postgres -qc "CREATE DATABASE fremd"
OUT=$(run); RC=$?; chk "weitere Datenbank: Abbruch mit Hinweis" "[ $RC != 0 ] && grep -q 'Weitere Datenbanken' <<<\"\$OUT\" && app_running"
docker exec "$P-db-1" psql -U alt -d postgres -qc "DROP DATABASE fremd"
printf 'FROM alpine:3\nENV PG_MAJOR=18\nCMD ["false"]\n' | docker build -q -t pinak-pgtest-kaputt:18 - >/dev/null
OUT=$(NEW_IMAGE=pinak-pgtest-kaputt:18 run); RC=$?
chk "Fehler nach dem Stoppen: Fehlercode ≠ 0" "[ $RC != 0 ]"
chk "… Pinak läuft wieder" "app_running && grep -q 'Pinak wieder gestartet' <<<\"\$OUT\""
chk "… neues Volume wieder entfernt" "! docker volume inspect ${P}_pgdata >/dev/null 2>&1"
chk "… keine Hilfscontainer und -netze übrig" "[ -z \"\$(docker ps -aq --filter name=pinak-pg-upgrade-)\" ] && [ -z \"\$(docker network ls -q --filter name=pinak-pg-upgrade-)\" ]"
docker rmi -f pinak-pgtest-kaputt:18 >/dev/null
docker exec -d "$P-db-1" psql -U alt -d alt -c "SELECT pg_sleep(60)"; sleep 1
OUT=$(run); RC=$?; chk "offene Verbindung nach dem Stoppen: Abbruch, Pinak läuft wieder" "[ $RC != 0 ] && grep -q 'Verbindung' <<<\"\$OUT\" && app_running"
docker exec "$P-db-1" psql -U alt -d postgres -qAt -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep%' AND pid <> pg_backend_pid()" >/dev/null

echo "== Umstieg"
OUT=$(run); RC=$?
chk "Lauf endet mit 0" "[ $RC = 0 ]" || echo "$OUT"
chk "meldet den Vergleich" "grep -q 'Vergleich ok: [1-9][0-9]* Tabellen' <<<\"\$OUT\""
chk "Pinak bleibt gestoppt" "! app_running"
chk "Hilfsnetz wieder entfernt" "[ -z \"\$(docker network ls -q --filter name=pinak-pg-upgrade-)\" ]"
chk "Dumps liegen in BACKUP_DIR (auch von abgebrochenen Läufen, Rechte 600)" "[ \$(ls $BACKUP_DIR/pinak-pg17-vor-pg18-*.dump | wc -l) -ge 1 ] && [ -z \"\$(ls $BACKUP_DIR | grep partial)\" ] && [ -z \"\$(find $BACKUP_DIR -type f ! -perm 600)\" ]"
chk "Volume mit Compose-Labels" "[ \"\$(docker volume inspect -f '{{index .Labels \"com.docker.compose.project\"}}/{{index .Labels \"com.docker.compose.volume\"}}' ${P}_pgdata)\" = $P/pgdata ]"
chk "alte Datenbank unverändert" "[ \$(q 'SELECT count(*) FROM cards') = $CARDS ]"
chk "kein Passwort in der Ausgabe" "! grep -q geheim-pgtest <<<\"\$OUT\""
OUT2=$(run); RC=$?; chk "zweiter Lauf bei gestopptem Pinak: Abbruch" "[ $RC != 0 ] && grep -q 'nicht gestartet' <<<\"\$OUT2\""
docker start $P-pinak-1 >/dev/null
OUT2=$(run); RC=$?; chk "zweiter Lauf: Volume gibt es schon" "[ $RC != 0 ] && grep -q 'gibt es schon' <<<\"\$OUT2\""
docker stop $P-pinak-1 >/dev/null

echo "== compose-Datei umstellen und neu ausrollen"
compose_file postgres:18-alpine pgdata:/var/lib/postgresql
UP=$(dc up -d --wait 2>&1); RC=$?
chk "Stack startet mit Postgres 18" "[ $RC = 0 ] && q 'SHOW server_version' | grep -q '^18\\.'"
chk "keine Warnung zum vorhandenen Volume" "! grep -qi 'already exists' <<<\"\$UP\"" || echo "$UP"
chk "Pinak-Dienst läuft wieder" "app_running"
chk "gleich viele Karten und Personen" "[ \$(q 'SELECT count(*) FROM cards') = $CARDS ] && [ \$(q 'SELECT count(*) FROM users') = $USERS ]"
chk "berechnete Spalte plain und pg_trgm wie vorher" "[ \"\$(q \"SELECT plain FROM cards WHERE plain <> '' LIMIT 1\")\" = \"\$(cat $T/plain17)\" ] && q \"SELECT extname FROM pg_extension\" | grep -q pg_trgm"
chk "Rechtefunktion board_level vorhanden" "[ \$(q \"SELECT count(*) FROM pg_proc WHERE proname = 'board_level'\") -ge 1 ]"
chk "Anmeldung per Passwort über das Netz (falsches scheitert)" "docker exec -e PGPASSWORD=geheim-pgtest $P-db-1 psql -h db -U alt -d alt -qAt -c 'SELECT 1' | grep -q 1 && ! docker exec -e PGPASSWORD=falsch $P-db-1 psql -h db -U alt -d alt -qAt -c 'SELECT 1' >/dev/null 2>&1"
chk "Daten im Unterordner 18/docker" "docker exec $P-db-1 test -f /var/lib/postgresql/18/docker/PG_VERSION"
BK=$(BACKUP_DIR=$T/b2 scripts/backup-db.sh 2>&1); chk "backup-db.sh läuft mit Postgres 18" "grep -q 'Probe ok' <<<\"\$BK\" && grep -q Fertig <<<\"\$BK\"" || echo "$BK"
OUT=$(run); RC=$?; chk "erneuter Lauf: bereits Postgres 18" "[ $RC != 0 ] && grep -q 'bereits mit Postgres 18' <<<\"\$OUT\""

echo "== Rückweg"
compose_file postgres:17-alpine db:/var/lib/postgresql/data
dc up -d --wait >/dev/null 2>&1; RC=$?
chk "zurück auf 17 mit altem Volume" "[ $RC = 0 ] && q 'SHOW server_version' | grep -q '^17\\.' && [ \$(q 'SELECT count(*) FROM cards') = $CARDS ]"

echo "== Neuer Benutzer, Name und Passwort"
OUT=$(NEW_DB_USER=Pinak-1 run); RC=$?; chk "ungültiger Benutzername: Abbruch vor dem Stoppen" "[ $RC != 0 ] && grep -q 'Ungültiger Name' <<<\"\$OUT\" && app_running"
OUT=$(NEW_DB_NAME=postgres run); RC=$?; chk "Datenbank „postgres“: Abbruch" "[ $RC != 0 ] && grep -q 'nicht möglich' <<<\"\$OUT\" && app_running"
docker volume rm "${P}_pgdata" >/dev/null
OUT=$(NEW_DB_USER=pinak NEW_DB_NAME=pinakdb run); RC=$?
chk "Lauf mit neuen Werten endet mit 0" "[ $RC = 0 ]" || echo "$OUT"
ENVF=$(ls $BACKUP_DIR/pinak-pg18-env-*.txt 2>/dev/null | head -n1)
chk "Datei mit den .env-Zeilen (Rechte 600)" "[ -n \"$ENVF\" ] && [ \$(stat -c %a \"$ENVF\") = 600 ]"
NEWPW=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$ENVF")
chk "neues Passwort: 48 Hex-Zeichen" "[[ \"$NEWPW\" =~ ^[0-9a-f]{48}$ ]]"
chk "Ausgabe nennt die drei Zeilen" "grep -qx 'POSTGRES_USER=pinak' <<<\"\$OUT\" && grep -qx 'POSTGRES_DB=pinakdb' <<<\"\$OUT\" && grep -qx \"POSTGRES_PASSWORD=$NEWPW\" <<<\"\$OUT\""
chk "altes Passwort nicht in der Ausgabe" "! grep -q geheim-pgtest <<<\"\$OUT\""
chk "Ausgabe nennt die .env als Schritt" "grep -q 'In der .env die drei Werte' <<<\"\$OUT\""
compose_file postgres:18-alpine pgdata:/var/lib/postgresql pinak "$NEWPW" pinakdb
dc up -d --wait >/dev/null 2>&1; RC=$?; QU=pinak; QD=pinakdb
chk "Stack startet mit den neuen Werten" "[ $RC = 0 ] && q 'SHOW server_version' | grep -q '^18\\.'"
chk "gleich viele Karten und Personen" "[ \$(q 'SELECT count(*) FROM cards') = $CARDS ] && [ \$(q 'SELECT count(*) FROM users') = $USERS ]"
chk "Tabellen gehören dem neuen Benutzer" "[ \$(q \"SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner <> 'pinak'\") = 0 ]"
chk "Anmeldung mit neuem Passwort über Netz" "docker exec -e PGPASSWORD=$NEWPW $P-db-1 psql -h db -U pinak -d pinakdb -qAt -c 'SELECT 1' | grep -q 1"
chk "altes Passwort gilt nicht" "! docker exec -e PGPASSWORD=geheim-pgtest $P-db-1 psql -h db -U pinak -d pinakdb -qAt -c 'SELECT 1' >/dev/null 2>&1"
chk "Benutzer alt gibt es dort nicht" "[ \$(q \"SELECT count(*) FROM pg_roles WHERE rolname = 'alt'\") = 0 ]"
BK=$(BACKUP_DIR=$T/b3 scripts/backup-db.sh 2>&1); chk "backup-db.sh findet Benutzer und Datenbank selbst" "grep -q 'Sichere Datenbank pinakdb' <<<\"\$BK\" && grep -q 'Probe ok' <<<\"\$BK\" && grep -q Fertig <<<\"\$BK\"" || echo "$BK"
RV=$(scripts/revoke-sessions.sh niemand-pgtest 2>&1); chk "revoke-sessions.sh findet Benutzer und Datenbank selbst" "grep -q 'Niemand gefunden' <<<\"\$RV\"" || echo "$RV"
compose_file postgres:17-alpine db:/var/lib/postgresql/data
dc up -d --wait >/dev/null 2>&1; RC=$?; QU=alt; QD=alt
chk "Rückweg mit den alten Werten: 17, alt" "[ $RC = 0 ] && q 'SHOW server_version' | grep -q '^17\\.' && [ \$(q 'SELECT count(*) FROM cards') = $CARDS ]"

echo; echo "Ergebnis: $pass ok, $fail fehlgeschlagen"; [ $fail -eq 0 ]
