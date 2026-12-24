#!/usr/bin/env bash
# Test für scripts/backup-db.sh gegen den Dev-Stack (muss laufen, mit Daten): Sicherung, Probe-Wiederherstellung, Rotation, Fehlerfälle, Sperre
set -uo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d); export BACKUP_DIR="$T" COMPOSE_PROJECT=pinak-dev
pass=0; fail=0; ok() { echo "  ok   $1"; pass=$((pass+1)); }; ko() { echo "  FAIL $1"; fail=$((fail+1)); }
chk() { if eval "$2"; then ok "$1"; else ko "$1"; fi; }
run() { scripts/backup-db.sh "$@" 2>&1; }

echo "== Sicherung"
OUT=$(run); RC=$?
chk "Lauf endet mit 0" "[ $RC = 0 ]"
chk "Dump und Anhänge-Archiv liegen da" "[ \$(ls $T/pinak-db-*.dump 2>/dev/null | wc -l) = 1 ] && [ \$(ls $T/pinak-uploads-*.tar.gz 2>/dev/null | wc -l) = 1 ]"
chk "Probe-Wiederherstellung meldet Tabellen und Benutzer" "grep -q 'Probe ok: [1-9][0-9]* Tabellen' <<<\"\$OUT\""
chk "Rechte: Ordner 700, Dateien 600" "[ \$(stat -c %a $T) = 700 ] && [ -z \"\$(find $T -type f ! -perm 600)\" ]"
chk "Wegwerf-Datenbank wurde wieder gelöscht" "! docker exec pinak-dev-db-1 psql -U pinak -d postgres -Atc 'SELECT datname FROM pg_database' | grep -q restorecheck"
chk "keine .partial-Dateien" "[ -z \"\$(ls $T | grep partial)\" ]"

echo "== Aufräumen (KEEP_DAYS=14, MIN_KEEP=3)"
for i in 30 31 32 33 34; do touch -d "$i days ago" "$T/pinak-db-old$i.dump" "$T/pinak-uploads-old$i.tar.gz"; done
touch -d "3 days ago" "$T/pinak-db-neu3.dump"
OUT=$(run); RC=$?
chk "alte Dateien über der Mindestanzahl entfernt" "[ \$(ls $T/pinak-db-*.dump | wc -l) = 3 ] && [ ! -e $T/pinak-db-old34.dump ] && [ -e $T/pinak-db-neu3.dump ]"
chk "die 3 neuesten je Art bleiben immer" "[ \$(ls $T/pinak-uploads-*.tar.gz | wc -l) = 3 ]"
for f in "$T"/pinak-db-*.dump; do touch -d "40 days ago" "$f"; done
run >/dev/null; chk "nie unter MIN_KEEP, auch wenn alles alt ist" "[ \$(ls $T/pinak-db-*.dump | wc -l) -ge 3 ]"

echo "== Fehlerfälle"
OUT=$(DB_CONTAINER=gibtsnicht run); RC=$?; chk "falscher Container: Fehlercode ≠ 0" "[ $RC != 0 ]"
OUT=$(COMPOSE_PROJECT=nix run); RC=$?; chk "unbekanntes Projekt: Fehlercode ≠ 0 mit Hinweis" "[ $RC != 0 ] && grep -q 'Postgres-Container nicht gefunden' <<<\"\$OUT\""
OUT=$(DB_NAME=nix run); RC=$?; chk "falsche Datenbank: Fehlercode ≠ 0" "[ $RC != 0 ]"
chk "nach Fehlern keine .partial-Dateien" "[ -z \"\$(ls $T | grep partial)\" ]"
OUT=$(KEEP_DAYS=abc run); RC=$?; chk "ungültiges KEEP_DAYS wird abgelehnt" "[ $RC != 0 ]"

echo "== Sperre"
( exec 9>"$T/.lock"; flock 9; sleep 4 ) & sleep 1
OUT=$(run); RC=$?; chk "parallel laufender Lauf wird übersprungen (Code 0)" "[ $RC = 0 ] && grep -q 'Läuft schon' <<<\"\$OUT\""; wait

rm -rf "$T"; echo; echo "Ergebnis: $pass ok, $fail fehlgeschlagen"; [ $fail -eq 0 ]
