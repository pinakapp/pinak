#!/usr/bin/env bash
# Test für den Dienst backup aus compose.example.yaml (Profil backup) in einem eigenen Compose-Projekt:
# erste Sicherung beim Start, Probe-Wiederherstellung, Uhrzeit und Zeitzone aus der .env, Rotation, Fehlerfälle,
# Wiederherstellen (Datenbank und Anhänge mit Eigentümer). Braucht den laufenden Dev-Stack (Daten und Anhänge werden kopiert).
set -uo pipefail
cd "$(dirname "$0")/.."
P=pinak-bstest; T=$(mktemp -d); mkdir -p "$T/backups"
cp compose.example.yaml "$T/compose.yaml"
printf 'networks:\n  proxy:\n    external: false\n' > "$T/override.yaml"   # im Test gibt es kein Netz eines Reverse Proxys
printf 'POSTGRES_PASSWORD=bstest-%s\nCOMPOSE_PROFILES=backup\nBACKUP_DIR=%s/backups\nBACKUP_TIME=03:15\nBACKUP_KEEP_DAYS=14\nTIMEZONE=America/New_York\n' "$RANDOM" "$T" > "$T/.env"
dc() { docker compose -p "$P" --project-directory "$T" -f "$T/compose.yaml" -f "$T/override.yaml" "$@"; }
in_b() { dc exec -T backup sh -c "$1"; }
pass=0; fail=0; ok() { echo "  ok   $1"; pass=$((pass+1)); }; ko() { echo "  FAIL $1"; fail=$((fail+1)); }
chk() { if eval "$2"; then ok "$1"; else ko "$1"; fi; }
bye() { dc down -v --remove-orphans >/dev/null 2>&1; docker run --rm -v "$T:/t" alpine sh -c 'rm -rf /t/backups' >/dev/null 2>&1; rm -rf "$T"; }
trap bye EXIT
wait_log() { for _ in $(seq 1 90); do dc logs backup 2>/dev/null | grep -q "$1" && return 0; sleep 2; done; return 1; }
dirs() { in_b 'ls -1d /backups/20* 2>/dev/null | wc -l'; }

echo "== Vorbereitung: Daten und Anhänge aus dem Dev-Stack"
dc up -d --wait db >/dev/null 2>&1 || { echo "db startet nicht"; exit 1; }
docker exec pinak-dev-db-1 pg_dump -U pinak -Fc pinak | dc exec -T db pg_restore -U pinak -d pinak --no-owner >/dev/null 2>&1
CARDS=$(dc exec -T db psql -U pinak -qAt -c 'SELECT count(*) FROM cards')
dc run --rm --no-deps -v pinak-dev_uploads:/src:ro --entrypoint sh backup -c \
  'cp -a /src/. /data/ && mkdir -p /data/uploads && echo test > /data/uploads/marker.txt && chown 1000:1000 /data/uploads/marker.txt && chmod 600 /data/uploads/marker.txt' >/dev/null 2>&1
chk "Testdaten geladen ($CARDS Karten)" "[ \"${CARDS:-0}\" -gt 0 ]"

echo "== Erster Start"
dc up -d backup >/dev/null 2>&1
chk "sichert beim ersten Start sofort" "wait_log 'Nächste Sicherung'"
OUT=$(dc logs backup 2>&1)
chk "Probe-Wiederherstellung mit allen Karten" "grep -q 'Probe ok: [1-9][0-9]* Tabellen, $CARDS Karten' <<<\"\$OUT\""
chk "ein Ordner mit pinak.dump und uploads.tar.gz" "[ \"\$(dirs)\" = 1 ] && in_b 'd=\$(ls -1d /backups/20*); [ -s \$d/pinak.dump ] && [ -s \$d/uploads.tar.gz ]'"
chk "Anhänge im Archiv (mit Testdatei)" "in_b 'tar -tzf /backups/20*/uploads.tar.gz | grep -q uploads/marker.txt'"
chk "Wegwerf-Datenbank wieder gelöscht" "! dc exec -T db psql -U pinak -d postgres -qAt -c 'SELECT datname FROM pg_database' | grep -q restorecheck"
chk "Dateien nur für den Eigentümer lesbar" "in_b '[ -z \"\$(find /backups/20* -type f ! -perm 600)\" ]'"
chk "Uhrzeit aus BACKUP_TIME in der Zeitzone aus TIMEZONE" "grep -q 'Nächste Sicherung: [0-9-]* 03:15' <<<\"\$OUT\" && in_b '[ \"\$(date +%Z)\" = EST ] || [ \"\$(date +%Z)\" = EDT ]'"
HC='test -n "$(find /backups/.last-success -mmin -1560 2>/dev/null)"'
chk "Gesundheitsprüfung: frische Sicherung = gesund" "in_b '$HC'"
in_b 'touch -d "$(date -d @$(( $(date +%s) - 27*3600 )) "+%Y-%m-%d %H:%M")" /backups/.last-success'
chk "Gesundheitsprüfung: älter als 26 Stunden = ungesund" "! in_b '$HC'"

echo "== Sofort sichern und Aufräumen"
sleep 1; in_b 'pinak-backup' >/dev/null 2>&1
chk "pinak-backup legt einen zweiten Ordner an" "[ \"\$(dirs)\" = 2 ]"
chk "und erneuert die Gesundheitsprüfung" "in_b '$HC'"
in_b 'old=$(date -d @$(( $(date +%s) - 30*86400 )) "+%Y-%m-%d %H:%M"); for i in 1 2 3 4 5; do mkdir /backups/2020-01-0${i}_000000; touch -d "$old" /backups/2020-01-0${i}_000000; done'
sleep 1; in_b 'pinak-backup' >/dev/null 2>&1
chk "alte Sicherungen über 14 Tage entfernt, neue bleiben" "[ \"\$(dirs)\" = 3 ] && ! in_b 'ls /backups | grep -q ^2020'"
in_b 'old=$(date -d @$(( $(date +%s) - 40*86400 )) "+%Y-%m-%d %H:%M"); for d in /backups/20*; do touch -d "$old" $d; done'
sleep 1; in_b 'pinak-backup' >/dev/null 2>&1
chk "die drei neuesten bleiben immer, auch wenn alles alt ist" "[ \"\$(dirs)\" = 3 ]"

echo "== Fehlerfälle"
N=$(dirs)
OUT=$(dc run --rm -e PGPASSWORD=falsch backup pinak-backup 2>&1); RC=$?
chk "falsches Passwort: Fehlercode ≠ 0, kein neuer Ordner, keine Reste" "[ $RC != 0 ] && [ \"\$(dirs)\" = $N ] && ! in_b 'ls -a /backups | grep -q ^.tmp-'"
OUT=$(dc run --rm -e BACKUP_TIME=25:00 backup 2>&1); RC=$?
chk "ungültige BACKUP_TIME: Dienst bricht mit Hinweis ab" "[ $RC != 0 ] && grep -q 'BACKUP_TIME ungültig' <<<\"\$OUT\""
OUT=$(dc run --rm -e BACKUP_KEEP_DAYS=zwei backup 2>&1); RC=$?
chk "ungültige BACKUP_KEEP_DAYS: Dienst bricht mit Hinweis ab" "[ $RC != 0 ] && grep -q 'BACKUP_KEEP_DAYS ungültig' <<<\"\$OUT\""

echo "== Wiederherstellen"
D=$(in_b 'ls -1 /backups | grep ^20 | sort | tail -1')
OUT=$(in_b "pinak-restore $D" 2>&1); RC=$?
chk "ohne „ja“: nichts passiert, Hinweis" "[ $RC != 0 ] && grep -q 'Zum Bestätigen' <<<\"\$OUT\""
OUT=$(in_b 'pinak-restore 2099-01-01_000000 ja' 2>&1); RC=$?
chk "unbekannter Ordner: Fehler" "[ $RC != 0 ] && grep -q 'nicht gefunden' <<<\"\$OUT\""
dc exec -d db psql -U pinak -d pinak -c 'SELECT pg_sleep(20)' >/dev/null 2>&1; sleep 2
OUT=$(in_b "pinak-restore $D ja" 2>&1); RC=$?
chk "Pinak noch verbunden: Abbruch mit Hinweis" "[ $RC != 0 ] && grep -q 'noch mit der Datenbank verbunden' <<<\"\$OUT\""
for _ in $(seq 1 15); do [ "$(dc exec -T db psql -U pinak -qAt -c "SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%pg_sleep%' AND pid <> pg_backend_pid()")" = 0 ] && break; sleep 2; done
dc exec -T db psql -U pinak -q -c "UPDATE cards SET title = 'kaputt'" >/dev/null
in_b 'rm /data/uploads/marker.txt'
OUT=$(dc run --rm backup pinak-restore "$D" ja 2>&1); RC=$?
chk "Wiederherstellen endet mit 0" "[ $RC = 0 ]" || echo "$OUT" | tail -5
chk "Karten wieder da (Titel und Anzahl)" "[ \"\$(dc exec -T db psql -U pinak -qAt -c \"SELECT count(*) FROM cards WHERE title <> 'kaputt'\")\" = $CARDS ]"
chk "Anhang wieder da, Eigentümer node (1000)" "in_b '[ \"\$(stat -c %u:%g /data/uploads/marker.txt)\" = 1000:1000 ]'"

echo "== Neuer Server: Wiederherstellen in leere Volumes"
dc down -v >/dev/null 2>&1; dc up -d --wait db >/dev/null 2>&1
OUT=$(dc run --rm --no-deps backup pinak-restore "$D" ja 2>&1); RC=$?
chk "Wiederherstellen in eine frische Datenbank endet mit 0" "[ $RC = 0 ]" || echo "$OUT" | tail -5
chk "alle Karten da" "[ \"\$(dc exec -T db psql -U pinak -qAt -c 'SELECT count(*) FROM cards')\" = $CARDS ]"
chk "Pinak (Benutzer node) kann in den Anhänge-Ordner schreiben" "docker run --rm -u node -v ${P}_uploads:/data --entrypoint sh pinak:dev -c 'touch /data/uploads/neu && [ -f /data/uploads/marker.txt ]' >/dev/null 2>&1"

echo "== Neue Installation: noch kein Anhänge-Ordner"
dc run --rm --no-deps --entrypoint sh backup -c 'rm -r /data/uploads' >/dev/null 2>&1
dc up -d backup >/dev/null 2>&1; sleep 1
OUT=$(in_b 'pinak-backup' 2>&1); RC=$?
chk "Sicherung klappt trotzdem" "[ $RC = 0 ]" || echo "$OUT" | tail -5
chk "und legt in /data nichts an" "in_b '[ ! -e /data/uploads ]'"
chk "Archiv enthält den leeren Ordner mit Eigentümer node" "in_b 'tar -tvzf \"/backups/\$(ls /backups | grep ^20 | sort | tail -1)/uploads.tar.gz\" | grep -q \"1000/1000 .* uploads/\$\"'"

echo; echo "Ergebnis: $pass ok, $fail fehlgeschlagen"; [ $fail -eq 0 ]
