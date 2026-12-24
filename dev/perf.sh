#!/usr/bin/env bash
# Lastmessung im Dev-Stack: legt (einmalig) einen großen Bestand an und misst die teuren Routen als alice.
#   ./perf.sh          Bestand anlegen (falls noch nicht da) und messen
#   ./perf.sh clean    Bestand wieder entfernen (Projekte „Last“ und „Last fremd“ samt Boards)
# Voraussetzung: Dev-Stack läuft und ist geseedet (dev/e2e: npm run seed, legt alice.json an).
# Bestand: Board „Last 20k“ (5 Listen × 4.000 Karten, Beschreibungen ~1,5 KB mit Überschriften und Links, je 4. Karte eine Checkliste mit 5 Punkten,
# 8 Labels an jeder 2. Karte, je 10. Karte 2 Anhänge, je 20. Karte ein Zeiteintrag, je 5. Karte 2 Kommentare) im Projekt „Last“ (alice leitet), dazu 300 Boards im Projekt „Last fremd“ (bob leitet, alice nicht drin).
set -euo pipefail
cd "$(dirname "$0")"
DC="docker compose -f compose.dev.yml"; B=http://127.0.0.1:3000
q() { $DC exec -T db psql -U pinak -v ON_ERROR_STOP=1 -qAt "$@"; }
if [ "${1:-}" = clean ]; then
  q -c "DELETE FROM boards WHERE project_id IN (SELECT id FROM projects WHERE name IN ('Last','Last fremd')); DELETE FROM projects WHERE name IN ('Last','Last fremd');"
  echo "Bestand entfernt"; exit 0
fi
SID=$(python3 -I -c "import json;print([c['value'] for c in json.load(open('e2e/alice.json'))['cookies'] if c['name']=='pinak_sid'][0])")
if [ -z "$(q -c "SELECT 1 FROM projects WHERE name='Last'")" ]; then
  echo "Lege Bestand an (dauert etwa eine Minute) …"
  q <<'SQL'
SET statement_timeout = 0;
DO $$
DECLARE a uuid := (SELECT id FROM users WHERE email='alice@test.local'); bo uuid := (SELECT id FROM users WHERE email='bob@test.local'); p uuid; pf uuid; b uuid; i int;
BEGIN
  INSERT INTO projects(name, time_tracking) VALUES ('Last', true) RETURNING id INTO p;
  INSERT INTO project_members VALUES (p, a, 'lead');
  INSERT INTO boards(name, project_id, icon_bg) VALUES ('Last 20k', p, 'blau') RETURNING id INTO b;
  INSERT INTO lists(board_id, name, pos) SELECT b, 'Liste ' || n, n * 1024 FROM generate_series(1, 5) n;
  INSERT INTO labels(board_id, name, color, pos) SELECT b, 'Label ' || n, '#2563eb', n * 1024 FROM generate_series(1, 8) n;
  INSERT INTO cards(list_id, title, description, pos)
    SELECT l.id, 'Karte ' || g || ' wort' || (g % 997), '<h4>Abschnitt ' || g || '</h4>' || repeat('<p>Lorem <strong>ipsum</strong> dolor sit amet, alpha' || (g % 1000) || ' beta' || (g % 37) || ' <a href="https://example.com/' || g || '">Link</a> consectetur adipiscing elit &amp; mehr.</p>', 10), g * 1024
    FROM generate_series(1, 20000) g JOIN LATERAL (SELECT id FROM lists WHERE board_id = b ORDER BY pos OFFSET (g % 5) LIMIT 1) l ON true;
  INSERT INTO checklists(card_id, title, pos) SELECT c.id, 'Aufgaben', 1024 FROM cards c JOIN lists l ON l.id = c.list_id WHERE l.board_id = b AND c.pos::bigint % (4 * 1024) = 0;
  INSERT INTO checklist_items(checklist_id, text, done, pos) SELECT k.id, 'Punkt ' || n, n % 2 = 0, n * 1024 FROM checklists k JOIN cards c ON c.id = k.card_id JOIN lists l ON l.id = c.list_id, generate_series(1, 5) n WHERE l.board_id = b;
  INSERT INTO card_labels SELECT c.id, (SELECT id FROM labels WHERE board_id = b ORDER BY pos OFFSET (c.pos::bigint / 1024 % 8) LIMIT 1) FROM cards c JOIN lists l ON l.id = c.list_id WHERE l.board_id = b AND c.pos::bigint % 2048 = 0;
  INSERT INTO attachments(id, card_id, name, mime, size, path) SELECT gen_random_uuid(), c.id, 'datei' || n || CASE n WHEN 1 THEN '.png' ELSE '.pdf' END, CASE n WHEN 1 THEN 'image/png' ELSE 'application/pdf' END, 1000, '/nicht/vorhanden' FROM cards c JOIN lists l ON l.id = c.list_id, generate_series(1, 2) n WHERE l.board_id = b AND c.pos::bigint % (10 * 1024) = 0;
  INSERT INTO time_entries(card_id, user_id, started_at, ended_at) SELECT c.id, a, now() - make_interval(days => (c.pos::bigint / 1024 / 20)::int + 1), now() - make_interval(days => (c.pos::bigint / 1024 / 20)::int + 1) + interval '30 minutes' FROM cards c JOIN lists l ON l.id = c.list_id WHERE l.board_id = b AND c.pos::bigint % (20 * 1024) = 0;
  INSERT INTO comments(id, card_id, user_id, body, created_at) SELECT gen_random_uuid(), c.id, a, 'Telefonat ' || n || ' zu Karte ' || (c.pos::bigint / 1024) || ': ruf' || (c.pos::bigint / 1024 % 991) || ' zurück, alles besprochen.', now() - make_interval(hours => n) FROM cards c JOIN lists l ON l.id = c.list_id, generate_series(1, 2) n WHERE l.board_id = b AND c.pos::bigint % (5 * 1024) = 0;
  INSERT INTO projects(name) VALUES ('Last fremd') RETURNING id INTO pf;
  INSERT INTO project_members VALUES (pf, bo, 'lead');
  FOR i IN 1..300 LOOP INSERT INTO boards(name, project_id, icon_bg) VALUES ('Fremd ' || i, pf, 'rot'); END LOOP;
END $$;
ANALYZE;
SQL
fi
BIG=$(q -c "SELECT id FROM boards WHERE name='Last 20k'")
echo "Board „Last 20k“: $(q -c "SELECT count(*) FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id='$BIG'") Karten, Boards insgesamt: $(q -c "SELECT count(*) FROM boards")"
# Median aus 5 Läufen (nach einem Aufwärmlauf): Zeit in ms und Größe in KB
m() { local name=$1 url=$2 t s; curl -s -o /dev/null -b "pinak_sid=$SID" "$B$url"
  t=$(for i in 1 2 3 4 5; do curl -s -o /dev/null -b "pinak_sid=$SID" -w '%{time_total}\n' "$B$url"; done | sort -n | sed -n 3p)
  s=$(curl -s -o /dev/null -b "pinak_sid=$SID" -w '%{size_download} %{http_code}' "$B$url")
  awk -v n="$name" -v t="$t" -v b="${s% *}" -v c="${s#* }" 'BEGIN { printf "%-42s %7.0f ms  %8.0f KB  (HTTP %s)\n", n, t * 1000, b / 1024, c }'; }
m "GET /api/boards" /api/boards
m "GET /api/boards/:id (20k Karten)" /api/boards/$BIG
m "GET /api/boards/:id/details (20k)" /api/boards/$BIG/details
m "GET /api/search (seltenes Wort)" "/api/search?q=wort123"
m "GET /api/search (zwei Wörter)" "/api/search?q=alpha512%20beta13"
m "GET /api/search (kein Treffer)" "/api/search?q=gibtesnicht"
m "GET /api/search (nur im Kommentar)" "/api/search?q=ruf123"
m "GET /api/search (Titel + Kommentar)" "/api/search?q=wort123%20ruf123"
m "GET /api/share/cards (seltenes Wort)" "/api/share/cards?q=wort123"
m "GET /api/share/lists" /api/share/lists
m "GET /api/projects" /api/projects
# Revalidierung: mit dem ETag der letzten Antwort (vorher kein ETag, also immer 200)
E=$(curl -s -D - -o /dev/null -b "pinak_sid=$SID" "$B/api/boards/$BIG" | tr -d '\r' | sed -n 's/^etag: //Ip')
if [ -n "$E" ]; then
  t=$(for i in 1 2 3 4 5; do curl -s -o /dev/null -b "pinak_sid=$SID" -H "if-none-match: $E" -w '%{time_total} %{http_code}\n' "$B/api/boards/$BIG"; done | sort -n | sed -n 3p)
  awk -v t="${t% *}" -v c="${t#* }" 'BEGIN { printf "%-42s %7.0f ms  (HTTP %s)\n", "GET /api/boards/:id mit If-None-Match", t * 1000, c }'
else echo "GET /api/boards/:id liefert kein ETag"; fi
