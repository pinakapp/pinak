#!/usr/bin/env bash
# Sicherheitsprüfung gegen den Dev-Stack: Kopfzeilen, Umgehung, CSRF, Eingaben, Uploads (probe.mjs) und Rechte-Fuzzer
# (idor.mjs: jede /api-Route mit allen fremden Kennungen, je Rolle). Kein bestanden/fehlgeschlagen: das Ergebnis ist eine Liste zum Durchsehen
# (erfolgreiche Zugriffe und Abweichungen gegenüber einer Zufallskennung; erwartet sind nur Routen auf die eigene Person und erlaubte Rollenrechte).
#   ./run.sh            Datenbank leeren (!), Personen anmelden, Testdaten anlegen, alle Prüfungen
#   AUDIT_STATE=/pfad   Ablage für Cookies und Kennungen (Standard /tmp/pinak-audit)
# Weitere Werkzeuge (einzeln, nach ./run.sh):
#   node chaos.mjs <gleichzeitig> <sekunden> [titel]   Dauerlast auf GET /api/boards mit Codes je Sekunde (zum Beispiel während docker restart pinak-dev-db-1)
#   node sse.mjs                                         500 Echtzeit-Verbindungen (25 Personen u01…u25, vorher anmelden und ins Board aufnehmen)
#   ./par.sh <n> <pfad>                                  n gleichzeitige Abrufe als alice, zählt Codes und Neustarts des Containers
# Speichergrenze wie in der Produktion: docker update --memory 512m --memory-swap 512m pinak-dev-pinak-1 && docker restart pinak-dev-pinak-1
# (zurück: docker compose -f ../compose.dev.yml up -d --force-recreate pinak)
set -euo pipefail
cd "$(dirname "$0")"
export AUDIT_STATE=${AUDIT_STATE:-/tmp/pinak-audit}; mkdir -p "$AUDIT_STATE"
DB="docker exec pinak-dev-db-1 psql -U pinak -qAt"
$DB -c "TRUNCATE users, boards, projects CASCADE" 2>/dev/null
for u in alice:'["pinak-projektleiter"]' bob:'[]' carol:'[]' mallory:'[]' eve:'["pinak-projektleiter"]' root:'["pinak-admins"]'; do ./login.sh "${u%%:*}" "${u#*:}"; done
node fixture.mjs
# alle Kennungen aus Alices Projekt (Eves Board nicht: sie darf ihr eigenes ändern)
$DB -c "SELECT json_agg(id) FROM (SELECT b.id::text FROM boards b JOIN projects p ON p.id=b.project_id WHERE p.name='Audit'
  UNION ALL SELECT l.id::text FROM lists l JOIN boards b ON b.id=l.board_id JOIN projects p ON p.id=b.project_id WHERE p.name='Audit'
  UNION ALL SELECT id::text FROM cards UNION ALL SELECT id::text FROM checklists UNION ALL SELECT id::text FROM checklist_items UNION ALL SELECT id::text FROM labels
  UNION ALL SELECT id::text FROM attachments UNION ALL SELECT id::text FROM comments UNION ALL SELECT id::text FROM time_entries UNION ALL SELECT id::text FROM projects WHERE name='Audit'
  UNION ALL SELECT id::text FROM api_keys UNION ALL SELECT id::text FROM users WHERE name='alice' UNION ALL SELECT id::text FROM notifications) x" > "$AUDIT_STATE/allids.json"
# alle Routen aus dem Quelltext (auch die der Schnittstelle v1 über ihre Liste ROUTES werden nicht erfasst: v1 prüft smoke.sh)
grep -ohE "\b(app|f)\.(get|post|put|patch|delete)\('[^']+'" ../../server/*.ts ../../server/routes/*.ts | sed -E "s/^(app|f)\.//; s/\('/ /; s/'$//" | awk '{print toupper($1), $2}' | sort -u > "$AUDIT_STATE/routes.txt"
echo "== Einzelprüfungen"; node probe.mjs
echo "== Rechte-Fuzzer"
for who in mallory eve root; do node idor.mjs $who; done
SKIPLEAVE=1 node idor.mjs carol   # Betrachterin, ohne die Routen zum Verlassen (sonst ist sie danach außen vor)
node idor.mjs alice key           # API-Schlüssel von alice (Projekt Audit, Bearbeiter, ohne Löschfreigabe)
