#!/usr/bin/env bash
# Integrationstest gegen den Dev-Stack (compose.dev.yml). Meldet sich über den Mock-OIDC-Provider an.
# Aufruf: ./smoke.sh   (Stack muss laufen: docker compose -f compose.dev.yml up -d --build)
cd "$(dirname "$0")"
B=http://127.0.0.1:3000; DC="docker compose -f compose.dev.yml"; T=$(mktemp -d); trap 'rm -rf $T' EXIT
pass=0; fail=0
ok() { echo "  ok   $1"; pass=$((pass+1)); }
ko() { echo "  FAIL $1"; fail=$((fail+1)); }
eq() { [ "$2" = "$3" ] && ok "$1" || ko "$1 (erwartet '$3', war '$2')"; }
J() { python3 -I -c "import sys,json; d=json.load(sys.stdin); print($1)"; }

api() { # jar METHOD pfad [json]  -> CODE, BODY
  local out; out=$(curl -s -m 15 -b "$1" -X "$2" -H 'x-requested-with: pinak' ${4:+-H 'content-type: application/json' -d "$4"} -w '\n%{http_code}' "$B/api$3")
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}
}
login() { # user jar [zusätzliche Claims als JSON-Teil, z. B. ,"email_verified":false] [Gruppen als JSON-Liste]
  rm -f "$2"
  # jede Anmeldung kommt von einer eigenen Test-Adresse (der Dev-Stack vertraut X-Forwarded-For), damit die Limits von /auth/login und /auth/callback (je 20/min und IP) nicht über den ganzen Lauf zählen und kein Warten nötig ist; Zähler in einer Datei, weil login auch in Subshells läuft
  local loc cb gr="${4:-}" n; n=$(( $(cat $T/login-n 2>/dev/null || echo 0) + 1 )); echo $n > $T/login-n; local ip="10.88.$((n / 250)).$((n % 250 + 1))"
  if [ -z "$gr" ]; then case $1 in alice|wera|kira|lars) gr='["pinak-projektleiter"]';; root) gr='["pinak-admins"]';; *) gr='[]';; esac; fi
  loc=$(curl -s -m 10 -H "X-Forwarded-For: $ip" -c "$2" -b "$2" -o /dev/null -w '%{redirect_url}' $B/auth/login)
  cb=$(curl -sk -m 10 --resolve oidc:8080:127.0.0.1 -o /dev/null -w '%{redirect_url}' --data-urlencode "username=$1" \
       --data-urlencode "claims={\"email\":\"$1@test.local\",\"name\":\"$1\",\"groups\":$gr${3}}" "$loc")
  curl -s -m 10 -H "X-Forwarded-For: $ip" -c "$2" -b "$2" -o /dev/null "$B${cb#http://localhost:3000}"
}
code() { curl -s -m 10 -o /dev/null -w '%{http_code}' "$@"; }

# der Mock-Anmeldedienst (Java) braucht nach einem Neustart einige Sekunden: erst starten, wenn er antwortet (sonst scheitern die ersten Anmeldungen)
for i in $(seq 1 60); do curl -sk -m 3 -o /dev/null -f --resolve oidc:8080:127.0.0.1 https://oidc:8080/default/.well-known/openid-configuration && break; sleep 1; done
# … und auf die App (direkt nach „up -d --build“ läuft noch die Migration)
for i in $(seq 1 90); do [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' $B/healthz)" = 200 ] && break; sleep 1; done
# ein direkt vorausgegangener Lauf kann das Limit für /auth/login (20 pro Minute) ausgeschöpft haben: warten, bis es wieder frei ist
for i in $(seq 1 70); do [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' $B/auth/login)" != 429 ] && [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$B/auth/callback?code=x&state=abcdefghijkl")" != 429 ] && break; sleep 1; done
# sauberer Ausgangszustand (der Test hinterlässt Daten, z.B. 100 Boards für das Limit)
$DC exec -T db psql -U pinak -q -c "TRUNCATE users, boards, projects CASCADE" >/dev/null 2>&1
$DC exec -T pinak sh -c 'rm -f /data/uploads/*' >/dev/null 2>&1

echo "== Auth-Umgehung"
eq "GET /api/boards ohne Login"            "$(code $B/api/boards)" 401
eq "GET /%61pi/boards ohne Login"          "$(code $B/%61pi/boards)" 401
eq "GET /%61pi/me ohne Login"              "$(code $B/%61pi/me)" 401
eq "POST /%61pi/boards ohne Login/CSRF"    "$(code -X POST -H 'content-type: application/json' -d '{"name":"x"}' $B/%61pi/boards)" 403
eq "POST /%61pi/boards mit CSRF, ohne Login" "$(code -X POST -H 'x-requested-with: pinak' -H 'content-type: application/json' -d '{"name":"x"}' $B/%61pi/boards)" 401
eq "/healthz bleibt öffentlich"            "$(code $B/healthz)" 200
eq "Startseite bleibt öffentlich"          "$(code $B/)" 200

echo "== Login"
A=$T/a.jar; Bo=$T/b.jar
login alice "$A"; api "$A" GET /me
eq "alice angemeldet" "$CODE" 200
login bob "$Bo"; api "$Bo" GET /me
eq "bob angemeldet" "$CODE" 200
BOB=$(echo "$BODY" | J "d['id']"); [ -n "$BOB" ] || { echo "Login fehlgeschlagen, Abbruch"; exit 1; }
api "$A" GET /me; ALICE=$(echo "$BODY" | J "d['id']")
api "$A" POST /projects '{"name":"Smoke-Projekt"}'; eq "alice (Gruppe der Projektleiter) legt ein Projekt an" "$CODE" 200; PRJ=$(echo "$BODY" | J "d['id']")
api "$A" GET /projects/$PRJ; eq "neues Projekt startet ohne Zeiterfassung" "$(echo "$BODY" | J "d['timeTracking']")" False
api "$A" PATCH /projects/$PRJ '{"timeTracking":true}'; eq "Projektleitung schaltet die Zeiterfassung ein" "$CODE" 204
api "$A" GET /projects; eq "… die Projektliste nennt es" "$(echo "$BODY" | J "[p['timeTracking'] for p in d if p['id']=='$PRJ'][0]")" True

echo "== Browser-Härtung: CSP ohne fremde Styles/Schriften, Permissions-Policy"
HD=$(curl -s -m 10 -D - -o /dev/null $B/ | tr -d '\r')
CSP=$(echo "$HD" | sed -n 's/^content-security-policy: //Ip')
eq "CSP: style-src nur self + unsafe-inline" "$(echo "$CSP" | tr ';' '\n' | grep '^style-src')" "style-src 'self' 'unsafe-inline'"
eq "CSP: font-src nur self + data:" "$(echo "$CSP" | tr ';' '\n' | grep '^font-src')" "font-src 'self' data:"
eq "CSP: kein https: als Quelle" "$(echo "$CSP" | grep -c 'https:')" 0
eq "Permissions-Policy auf der Seite" "$(echo "$HD" | sed -n 's/^permissions-policy: //Ip')" "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
eq "Permissions-Policy auch an der Schnittstelle" "$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/me | tr -d '\r' | grep -ci '^permissions-policy: camera=()')" 1
echo "== Fehlerantworten"
api "$A" POST /boards "{\"name\":\"\",\"projectId\":\"$PRJ\"}"
eq "ungültige Eingabe -> 400" "$CODE" 400
eq "ohne Details, mit Code und deutschem Rückfall" "$BODY" '{"code":"invalid","error":"Die Eingabe ist ungültig."}'
api "$A" GET /cards/00000000-0000-4000-8000-000000000000; eq "unbekannte Karte -> 404 mit Code" "$CODE:$(echo "$BODY" | J "d['code']")" "404:not-found"
api "$A" GET /gibt-es-nicht; eq "unbekannte Route -> 404 mit Code" "$CODE:$(echo "$BODY" | J "d['code']")" "404:not-found"
eq "ohne Anmeldung: error bleibt Kennwert (Protokoll), dazu code" "$(curl -s $B/api/me | J "d['error']+'|'+d['code']")" "unauthenticated|unauthenticated"
api "$A" PATCH /cards/not-a-uuid '{}'
eq "ungültige UUID -> 400" "$CODE" 400

echo "== Board, Listen, Karten"
api "$A" POST /boards "{\"name\":\"Smoke\",\"projectId\":\"$PRJ\"}"; BID=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$BID
LID=$(echo "$BODY" | J "d['lists'][0]['id']"); L2=$(echo "$BODY" | J "d['lists'][1]['id']")
eq "3 Standardlisten" "$(echo "$BODY" | J "len(d['lists'])")" 3
api "$A" POST /lists/$LID/cards '{"title":"Karte 1"}'; C1=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$LID/cards '{"title":"Karte 2"}'; C2=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$LID/cards '{"title":"Oben","top":true}'; CT=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$BID; eq "top: true legt die Karte oben in der Liste an (Knopf „+“ im Listenkopf)" "$(echo "$BODY" | J "','.join(c['title'] for c in sorted([c for c in d['cards'] if c['listId']=='$LID'], key=lambda c: c['pos']))")" "Oben,Karte 1,Karte 2"
api "$A" DELETE /cards/$CT
api "$A" PATCH /cards/$C1 '{}'
eq "PATCH Karte mit leerem Body -> 204 (früher 500)" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"description":"<p>hi</p><script>alert(1)</script><img src=x onerror=alert(1)>"}'
api "$A" GET /cards/$C1
echo "$BODY" | J "d['card']['description']" | grep -q -E 'script|onerror' && ko "Beschreibung bereinigt" || ok "Beschreibung bereinigt"

echo "== API-Schlüssel: Bearer, Scope, Allowlist, Gruppenfrist"
psql_() { $DC exec -T db psql -U pinak -q -t -A -c "$1" 2>&1; }
dbq0() { $DC exec -T db psql -U pinak -Atc "$1"; }
kapi() { # key METHOD pfad [json]  -> CODE, BODY (ohne Cookie, ohne CSRF-Header)
  local out; out=$(curl -s -m 15 -X "$2" -H "Authorization: Bearer $1" ${4:+-H 'content-type: application/json' -d "$4"} -w '\n%{http_code}' "$B/api$3")
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}
}
mkkey() { # klartext userid projekt can_delete [expires_sql]  (nur Hash in die Datenbank)
  psql_ "INSERT INTO api_keys(user_id,name,key_hash,prefix,project_id,can_delete,expires_at) VALUES('$2','t','$(printf %s "$1" | sha256sum | cut -d' ' -f1)','${1:0:7}','$3',$4,${5:-now()+interval '1 day'}) ON CONFLICT (key_hash) DO NOTHING" >/dev/null
}
K1=pk_$(printf 'A%.0s' $(seq 1 43)); K2=pk_$(printf 'B%.0s' $(seq 1 43)); K3=pk_$(printf 'C%.0s' $(seq 1 43)); K4=pk_$(printf 'D%.0s' $(seq 1 43))
api "$A" POST /projects '{"name":"Smoke-Projekt 2"}'; PRJ2=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Außerhalb\",\"projectId\":\"$PRJ2\"}"; BID2=$(echo "$BODY" | J "d['id']")
mkkey "$K1" "$ALICE" "$PRJ" false; mkkey "$K2" "$ALICE" "$PRJ" true; mkkey "$K3" "$ALICE" "$PRJ" false "now()-interval '1 minute'"; mkkey "$K4" "$ALICE" "$PRJ" false
psql_ "UPDATE api_keys SET revoked_at=now() WHERE key_hash='$(printf %s "$K4" | sha256sum | cut -d' ' -f1)'" >/dev/null
psql_ "UPDATE users SET group_ok_until=NULL, refresh_token=NULL WHERE id='$ALICE'" >/dev/null
kapi "$K1" GET /boards; eq "Schlüssel ohne bestätigte Zugehörigkeit (group_ok_until leer) -> 401" "$CODE" 401
psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE id='$ALICE'" >/dev/null
kapi "$K1" GET /boards; eq "Schlüssel mit bestätigter Zugehörigkeit -> 200" "$CODE" 200
eq "Boardliste enthält nur das Projekt des Schlüssels" "$(echo "$BODY" | J "sorted(set(b['projectId'] for b in d)) == ['$PRJ']")" True
eq "Rolle ist auf Bearbeiter begrenzt (alice ist Leiterin)" "$(echo "$BODY" | J "sorted(set(b['role'] for b in d))")" "['editor']"
kapi "$K1" GET /boards/$BID; eq "Board im Projekt lesbar" "$CODE" 200
eq "Rolle im Board ist Bearbeiter" "$(echo "$BODY" | J "d['role']")" editor
kapi "$K1" GET /boards/$BID2; eq "Board außerhalb des Projekts -> 404" "$CODE" 404
kapi "$K1" GET /me; eq "/me liefert nur Kennung und Name" "$(echo "$BODY" | J "sorted(d)")" "['id', 'name']"
kapi "$K1" POST /lists/$LID/cards '{"title":"Per Schlüssel"}'; eq "Karte anlegen ohne CSRF-Header" "$CODE" 200; KC=$(echo "$BODY" | J "d['id']")
kapi "$K1" PATCH /cards/$KC "{\"listId\":\"$L2\"}"; eq "Karte verschieben" "$CODE" 204
kapi "$K1" POST /cards/$KC/checklists '{"title":"Liste"}'; eq "Checkliste anlegen" "$CODE" 204
kapi "$K1" GET /cards/$KC; eq "Kartendetails ohne eigenen Timer-Hinweis" "$(echo "$BODY" | J "d['myTimer']")" None
kapi "$K1" DELETE /cards/$KC; eq "Löschen ohne Erlaubnis -> 403" "$CODE" 403
kapi "$K2" DELETE /cards/$KC; eq "Löschen mit Erlaubnis -> 204" "$CODE" 204
# Anhänge per Schlüssel: gleiche Prüfungen wie mit Sitzung (Stufe Bearbeiter, Projekt des Schlüssels, Grenzen)
kup() { local out; out=$(curl -s -m 15 -H "Authorization: Bearer $1" -F "file=@$2;filename=${3:-$(basename "$2")}" -w '\n%{http_code}' "$B/api/cards/$4/attachments"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
printf 'Notiz per Schlüssel' > $T/k.txt
kapi "$K1" POST /lists/$LID/cards '{"title":"Anhang per Schlüssel"}'; KA=$(echo "$BODY" | J "d['id']")
kup "$K1" $T/k.txt notiz.txt "$KA"; eq "Anhang per Schlüssel hochladen -> 200" "$CODE" 200; KAID=$(echo "$BODY" | J "d['id']")
kapi "$K1" GET /cards/$KA; eq "… erscheint an der Karte, hochgeladen von alice" "$(echo "$BODY" | J "[(a['name'], a['size']) for a in d['attachments']]")" "[('notiz.txt', 20)]"
eq "… in der Datenbank alice als Urheberin" "$(psql_ "SELECT uploaded_by='$ALICE' FROM attachments WHERE id='$KAID'")" t
api "$A" GET /attachments/$KAID/download; eq "… Inhalt unverändert (mit Sitzung geladen)" "$BODY" "Notiz per Schlüssel"
api "$A" POST /boards/$BID2/lists '{"name":"L"}'; api "$A" GET /boards/$BID2; L3=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$A" POST /lists/$L3/cards '{"title":"Fremdes Projekt"}'; KX=$(echo "$BODY" | J "d['id']")
kup "$K1" $T/k.txt x.txt "$KX"; eq "Anhang an Karte außerhalb des Projekts des Schlüssels -> 404" "$CODE" 404
kup "$K3" $T/k.txt x.txt "$KA"; eq "Anhang mit abgelaufenem Schlüssel -> 401" "$CODE" 401
for r in "GET /attachments/$KAID/download" "DELETE /attachments/$KAID" "POST /attachments/$KAID/thumb" "GET /attachments/$KAID/thumb"; do
  set -- $r; kapi "$K2" "$1" "$2"; eq "für Schlüssel weiter gesperrt: $1 /attachments/…" "$CODE" 403
done
kapi "$K2" POST /cards/$KA/copy "{\"title\":\"x\",\"listId\":\"$LID\",\"parts\":{\"description\":true,\"checklists\":true,\"labels\":true,\"members\":true,\"due\":true,\"attachments\":false}}"; eq "für Schlüssel gesperrt: Karte kopieren (nicht in KEY_ROUTES)" "$CODE" 403
# Text anhängen (Kurzbefehl): Pinak wandelt Klartext in Absätze, Zeilenumbrüche und Links, hängt ohne Basis an
kapi "$K1" POST /cards/$KA/text '{"text":"Zeile 1\r\nZeile <2>\n\nhttps://x.example/a?b=1&c=2"}'; eq "Text anhängen per Schlüssel -> 204" "$CODE" 204
kapi "$K1" POST /cards/$KA/text '{"text":"Noch was"}'; kapi "$K1" GET /cards/$KA
eq "… als Absätze mit Zeilenumbruch, maskiert, Link klickbar, zweiter Text dahinter" "$(echo "$BODY" | J "d['card']['description']")" '<p>Zeile 1<br />Zeile &lt;2&gt;</p><p><a href="https://x.example/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer nofollow">https://x.example/a?b=1&amp;c=2</a></p><p>Noch was</p>'
kapi "$K1" POST /cards/$KA/text '{"text":"  \n "}'; eq "nur Leerraum -> 400" "$CODE" 400
kapi "$K1" POST /cards/$KX/text '{"text":"x"}'; eq "Text an Karte außerhalb des Projekts -> 404" "$CODE" 404
api "$A" POST /cards/$KA/text '{"text":"mit Sitzung"}'; eq "Text anhängen geht auch mit Sitzung" "$CODE" 204
kapi "$K1" POST /cards/$KA/text '{"text":"x","format":"rtf"}'; eq "unbekanntes format -> 400" "$CODE" 400
# Kurzbefehl: Auswahllisten als Wörterbuch „Anzeige → Id“, Karte direkt aus Text
kapi "$K1" GET /share/lists; eq "Auswahl Board › Liste per Schlüssel" "$CODE" 200
eq "… nur Listen im Projekt des Schlüssels, Werte sind Listen-Ids" "$(echo "$BODY" | J "len(d)>0 and '$LID' in d.values() and '$L3' not in d.values()")" True
eq "… Anzeige „Board › Liste“" "$(echo "$BODY" | J "any(k.endswith(' › ' + n) for k in d for n in ['Zu erledigen','In Arbeit','Erledigt'])")" True
kapi "$K1" GET "/share/cards?q=Anhang%20Schl%C3%BCssel"; eq "Auswahl Karte per Suche" "$(echo "$BODY" | J "list(d.values())")" "['$KA']"
eq "… Anzeige „Titel · Board › Liste“" "$(echo "$BODY" | J "list(d)[0].startswith('Anhang per Schlüssel · ')")" True
kapi "$K1" GET /share/cards; eq "ohne Suchbegriff: neueste Karten, höchstens 25" "$(echo "$BODY" | J "0 < len(d) <= 25 and '$KX' not in d.values()")" True
kapi "$K1" POST /lists/$LID/cards '{"text":"Erste Zeile\r\nzweite <b>\n\nhttps://x.example"}'; NK=$(echo "$BODY" | J "d['id']"); kapi "$K1" GET /cards/$NK
eq "Karte aus Text: Titel = erste Zeile, Rest als Beschreibung" "$(echo "$BODY" | J "(d['card']['title'], d['card']['description'])")" "('Erste Zeile', '<p>zweite &lt;b&gt;</p><p><a href=\"https://x.example\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">https://x.example</a></p>')"
L=$(python3 -c "print('Wort '*40)"); kapi "$K1" POST /lists/$LID/cards "{\"text\":\"$L\"}"; NK2=$(echo "$BODY" | J "d['id']"); kapi "$K1" GET /cards/$NK2
eq "lange erste Zeile: Titel gekürzt mit …, ganzer Text in der Beschreibung" "$(echo "$BODY" | J "d['card']['title'].endswith(' …') and len(d['card']['title']) <= 82 and d['card']['description'].count('Wort') == 40")" True
kapi "$K1" POST /lists/$LID/cards '{"title":"Foto","text":"Notiz"}'; NK3=$(echo "$BODY" | J "d['id']"); kapi "$K1" GET /cards/$NK3; eq "Titel und Text: Text wird Beschreibung" "$(echo "$BODY" | J "(d['card']['title'], d['card']['description'])")" "('Foto', '<p>Notiz</p>')"
kapi "$K1" POST /lists/$LID/cards '{"text":" \n "}'; eq "ohne Titel und ohne Text -> 400" "$CODE" 400
kapi "$K1" POST /lists/$L3/cards '{"text":"x"}'; eq "Liste außerhalb des Projekts -> 404" "$CODE" 404
for c in $NK $NK2 $NK3; do kapi "$K2" DELETE /cards/$c; done
kapi "$K2" DELETE /cards/$KA; api "$A" DELETE /cards/$KX
eq "gelöschte Karte: Anhang bleibt im Papierkorb erhalten" "$(psql_ "SELECT count(*) FROM attachments WHERE id='$KAID'")" 1
api "$A" DELETE /boards/$BID/trash
eq "Testkarte samt Anhang nach dem Leeren des Papierkorbs weg (Datenbank und Datei)" "$(psql_ "SELECT count(*) FROM attachments WHERE id='$KAID'")$($DC exec -T pinak ls /data/uploads 2>/dev/null | grep -c "$KAID")" 00
kapi "$K1" POST /boards/$BID/lists '{"name":"x"}'; eq "Liste anlegen ist für Schlüssel gesperrt (Listen gestaltet die Projektleitung) -> 403" "$CODE" 403
for r in "GET /projects" "POST /projects {}" "POST /boards {}" "DELETE /boards/$BID" "PATCH /boards/$BID {}" "POST /boards/$BID/members {}" "GET /boards/$BID/events" "PUT /me/default-board {}" "PUT /me/lang {}" "POST /logout" "POST /cards/$C1/timer/start" "DELETE /lists/$LID"; do
  set -- $r; kapi "$K2" "$1" "$2" "${3:-}"; eq "gesperrte Route für Schlüssel: $1 $2" "$CODE" 403
done
kapi "$K3" GET /boards; eq "abgelaufener Schlüssel -> 401" "$CODE" 401
kapi "$K4" GET /boards; eq "widerrufener Schlüssel -> 401" "$CODE" 401
kapi "pk_x" GET /boards; eq "falsch geformter Schlüssel -> 401" "$CODE" 401
eq "ungültiger Schlüssel mit gültigem Cookie -> 401 (Cookie wird ignoriert)" "$(code -b "$A" -H "Authorization: Bearer $K3" $B/api/boards)" 401
eq "Schlüssel gilt nicht für /events ohne Route-Freigabe (kein Cookie nötig)" "$(code -H "Authorization: Bearer $K1" $B/api/boards/$BID/events)" 403
psql_ "UPDATE users SET group_ok_until=now()-interval '1 second', refresh_token=NULL WHERE id='$ALICE'" >/dev/null
kapi "$K1" GET /boards; eq "abgelaufene Gruppenfrist ohne Token zur Prüfung sperrt den Schlüssel -> 401" "$CODE" 401
login alice "$A"; psql_ "UPDATE users SET group_ok_until=now()-interval '1 second' WHERE id='$ALICE'" >/dev/null
kapi "$K1" GET /boards; eq "abgelaufene Gruppenfrist, Anmeldedienst bestätigt die Zugehörigkeit -> Schlüssel gilt wieder (200)" "$CODE" 200
eq "… und die Frist ist erneuert" "$(psql_ "SELECT group_ok_until > now() + interval '295 minutes' FROM users WHERE id='$ALICE'")" t
api "$A" GET /boards; eq "Sitzung von alice bleibt davon unberührt" "$CODE" 200
psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE id='$ALICE'" >/dev/null

echo "== MCP-Endpunkt (/mcp): Schlüssel, Protokoll, Werkzeuge"
mcp() { # key json -> CODE, BODY (ohne Cookie)
  local out; out=$(curl -s -m 15 ${1:+-H "Authorization: Bearer $1"} -H 'content-type: application/json' ${3:+-H "$3"} -d "$2" -w '\n%{http_code}' "$B/mcp")
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}
}
MN=0
tool() { # key name argsjson -> CODE, BODY, TXT (Text der Antwort), ERR (True/False)
  MN=$((MN+1)); mcp "$1" "{\"jsonrpc\":\"2.0\",\"id\":$MN,\"method\":\"tools/call\",\"params\":{\"name\":\"$2\",\"arguments\":${3:-{\}}}}"
  TXT=$(echo "$BODY" | J "d['result']['content'][0]['text'] if 'result' in d else d['error']['message']" 2>/dev/null); ERR=$(echo "$BODY" | J "d.get('result',{}).get('isError',False)" 2>/dev/null)
}
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
mcp "" "$INIT"; eq "ohne Schlüssel -> 401" "$CODE" 401
eq "nur Cookie, kein Schlüssel -> 401" "$(code -b "$A" -H 'content-type: application/json' -d "$INIT" $B/mcp)" 401
mcp "pk_x" "$INIT"; eq "falsch geformter Schlüssel -> 401" "$CODE" 401
mcp "$K3" "$INIT"; eq "abgelaufener Schlüssel -> 401 (initialize)" "$CODE" 401
mcp "$K4" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; eq "widerrufener Schlüssel -> 401 (tools/list)" "$CODE" 401
mcp "$K1" "$INIT" "Origin: https://fremd.example"; eq "fremder Origin -> 403" "$CODE" 403
eq "GET /mcp -> 405" "$(code -H "Authorization: Bearer $K1" $B/mcp)" 405
mcp "$K1" "$INIT"; eq "initialize -> 200" "$CODE" 200
eq "… Protokollversion wird bestätigt" "$(echo "$BODY" | J "d['result']['protocolVersion']")" 2025-06-18
eq "… Serverkennung" "$(echo "$BODY" | J "d['result']['serverInfo']['name']")" pinak
mcp "$K1" '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"1999-01-01"}}'; eq "unbekannte Protokollversion -> neueste des Servers" "$(echo "$BODY" | J "d['result']['protocolVersion']")" 2025-11-25
mcp "$K1" '{"jsonrpc":"2.0","method":"notifications/initialized"}'; eq "Benachrichtigung -> 202 ohne Antwort" "$CODE:$BODY" "202:"
mcp "$K1" '{"jsonrpc":"2.0","id":7,"method":"ping"}'; eq "ping" "$BODY" '{"jsonrpc":"2.0","id":7,"result":{}}'
mcp "$K1" '{"jsonrpc":"2.0","id":8,"method":"gibt/es/nicht"}'; eq "unbekannte Methode -> -32601" "$(echo "$BODY" | J "d['error']['code']")" -32601
mcp "$K1" '{"jsonrpc":"1.0","id":8,"method":"ping"}'; eq "falsches jsonrpc -> -32600" "$(echo "$BODY" | J "d['error']['code']")" -32600
mcp "$K1" '[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"},{"jsonrpc":"2.0","id":2,"method":"ping"}]'; eq "Stapel: nur die Anfragen werden beantwortet" "$(echo "$BODY" | J "[x['id'] for x in d]")" "[1, 2]"
mcp "$K1" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
eq "Werkzeugliste" "$(echo "$BODY" | J "sorted(t['name'] for t in d['result']['tools'])")" "['add_attachment', 'add_checklist', 'add_checklist_item', 'add_comment', 'append_to_card', 'archive_card', 'create_card', 'create_upload_link', 'delete_card', 'delete_checklist', 'delete_checklist_item', 'get_board', 'get_card', 'get_comments', 'list_boards', 'list_trash', 'move_card', 'restore_card', 'search_cards', 'set_card_images', 'set_card_labels', 'set_card_members', 'unarchive_card', 'update_card', 'update_checklist_item']"
eq "… jedes mit Eingabeschema (Objekt)" "$(echo "$BODY" | J "all(t['inputSchema']['type']=='object' for t in d['result']['tools'])")" True
tool "$K1" nichtda; eq "unbekanntes Werkzeug -> -32602" "$(echo "$BODY" | J "d['error']['code']")" -32602
tool "$K1" list_boards; eq "list_boards: nur das Projekt des Schlüssels, Rolle Bearbeiter" "$(echo "$TXT" | J "sorted(set(b['role'] for b in d)), any(b['id']=='$BID2' for b in d)")" "['editor'] False"
tool "$K1" get_board "{\"boardId\":\"$BID\"}"; eq "get_board: Listen und Karten" "$(echo "$TXT" | J "len(d['lists']) >= 3 and d['id']=='$BID'")" True
tool "$K1" get_board "{\"boardId\":\"$BID2\"}"; eq "get_board außerhalb des Projekts -> Werkzeugfehler" "$ERR" True
tool "$K1" get_board '{"boardId":"kein-uuid"}'; eq "ungültige Id -> Werkzeugfehler" "$ERR" True
tool "$K1" create_list "{\"boardId\":\"$BID\",\"name\":\"MCP-Liste\"}"; eq "create_list gibt es nicht mehr (Listen gestaltet die Projektleitung) -> -32602" "$(echo "$BODY" | J "d['error']['code']")" -32602
tool "$K1" create_card "{\"listId\":\"$L2\",\"title\":\"MCP-Karte\",\"description\":\"<p>Hallo</p><script>alert(1)</script>\"}"; eq "create_card" "$ERR" False; MC=$(echo "$TXT" | J "d['id']")
tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "get_card: Beschreibung bereinigt" "$(echo "$TXT" | J "d['description']")" "<p>Hallo</p>"
tool "$K1" create_card "{\"listId\":\"$L2\",\"title\":\"MCP-Markdown\",\"format\":\"markdown\",\"description\":\"# Wetter\\n\\n| Ort | Grad |\\n|---|---|\\n| Garten | 6,7 °C |\\n| Alm | < 1 |\"}"; MD=$(echo "$TXT" | J "d['id']")
tool "$K1" get_card "{\"cardId\":\"$MD\"}"; eq "create_card mit format markdown -> Überschrift und Tabelle" "$(echo "$TXT" | J "d['description']")" "<h3>Wetter</h3><table><thead><tr><th>Ort</th><th>Grad</th></tr></thead><tbody><tr><td>Garten</td><td>6,7 °C</td></tr><tr><td>Alm</td><td>&lt; 1</td></tr></tbody></table>"
BASE=$(echo "$TXT" | J "json.dumps(d['description'])")
tool "$K1" update_card "{\"cardId\":\"$MD\",\"format\":\"markdown\",\"description\":\"- a\\n- **b**\",\"base\":{\"description\":$BASE}}"; tool "$K1" get_card "{\"cardId\":\"$MD\"}"
eq "update_card mit format markdown und HTML als Basis" "$(echo "$TXT" | J "d['description']")" "<ul><li>a</li><li><strong>b</strong></li></ul>"
tool "$K1" update_card "{\"cardId\":\"$MD\",\"description\":\"| a |\\n|---|\"}"; tool "$K1" get_card "{\"cardId\":\"$MD\"}"; eq "update_card ohne format: Markdown bleibt Text" "$(echo "$TXT" | J "'<table>' in d['description']")" False
tool "$K1" update_card "{\"cardId\":\"$MD\",\"format\":\"rtf\",\"description\":\"x\"}"; eq "unbekanntes format -> Werkzeugfehler" "$ERR" True
tool "$K1" update_card "{\"cardId\":\"$MC\",\"title\":\"MCP-Karte 2\",\"due\":\"2030-01-01T12:00:00Z\",\"base\":{\"title\":\"MCP-Karte\"}}"; eq "update_card mit passender Basis" "$ERR" False
tool "$K1" update_card "{\"cardId\":\"$MC\",\"title\":\"Anderer\",\"base\":{\"title\":\"veraltet\"}}"; eq "update_card mit veralteter Basis -> Konflikt mit aktuellem Stand" "$ERR:$(echo "$TXT" | grep -c 'MCP-Karte 2')" "True:1"
tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "… nichts überschrieben, Fälligkeit gesetzt" "$(echo "$TXT" | J "d['title'], d['due'][:10]")" "MCP-Karte 2 2030-01-01"
tool "$K1" update_card "{\"cardId\":\"$MC\",\"due\":null}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "update_card: Fälligkeit entfernen" "$(echo "$TXT" | J "d['due']")" None
# append_to_card hängt in einem Schritt an (Klartext oder Markdown), ohne base
tool "$K1" append_to_card "{\"cardId\":\"$MC\",\"text\":\"Notiz 1\\n\\nNotiz <2>\"}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "append_to_card: Klartext als Absätze" "$ERR:$(echo "$TXT" | J "d['description']")" "False:<p>Hallo</p><p>Notiz 1</p><p>Notiz &lt;2&gt;</p>"
tool "$K1" append_to_card "{\"cardId\":\"$MC\",\"format\":\"markdown\",\"text\":\"- a\\n- **b**\"}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "append_to_card mit format markdown" "$(echo "$TXT" | J "d['description']")" "<p>Hallo</p><p>Notiz 1</p><p>Notiz &lt;2&gt;</p><ul><li>a</li><li><strong>b</strong></li></ul>"
eq "… im Verlauf als text mit Schlüssel" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$MC' AND kind='text' AND key_id IS NOT NULL")" 2
tool "$K1" append_to_card "{\"cardId\":\"$MC\",\"format\":\"markdown\",\"text\":\"<script>x</script>\"}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "… HTML im Markdown bleibt maskierter Text" "$(echo "$TXT" | J "d['description'].endswith('<p>&lt;script&gt;x&lt;/script&gt;</p>')")" True
tool "$K1" append_to_card "{\"cardId\":\"$MC\",\"text\":\"   \"}"; eq "… leer -> Werkzeugfehler" "$ERR" True
tool "$K1" append_to_card "{\"cardId\":\"$KX\",\"text\":\"x\"}"; eq "… Karte außerhalb des Projekts -> Werkzeugfehler" "$ERR" True
api "$A" PATCH /cards/$MC '{"description":"<p>Hallo</p>"}'
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$LID\",\"position\":\"top\"}"; eq "move_card nach oben" "$ERR" False
api "$A" GET /boards/$BID; eq "… steht vor allen anderen Karten der Liste" "$(echo "$BODY" | J "sorted([c for c in d['cards'] if c['listId']=='$LID'], key=lambda c:c['pos'])[0]['id']=='$MC'")" True
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$L2\"}"; api "$A" GET /boards/$BID; eq "move_card ans Ende einer anderen Liste" "$(echo "$BODY" | J "sorted([c for c in d['cards'] if c['listId']=='$L2'], key=lambda c:c['pos'])[-1]['id']=='$MC'")" True
tool "$K1" add_checklist "{\"cardId\":\"$MC\",\"title\":\"Schritte\",\"items\":[\"eins\",\"zwei\"]}"; eq "add_checklist mit Punkten" "$ERR" False; MK=$(echo "$TXT" | J "d['id']")
tool "$K1" add_checklist_item "{\"checklistId\":\"$MK\",\"text\":\"drei\"}"
tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "… drei Punkte" "$(echo "$TXT" | J "[i['text'] for i in d['checklists'][0]['items']]")" "['eins', 'zwei', 'drei']"
MI=$(echo "$TXT" | J "d['checklists'][0]['items'][0]['id']")
tool "$K1" update_checklist_item "{\"itemId\":\"$MI\",\"done\":true}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "update_checklist_item: abgehakt" "$(echo "$TXT" | J "d['checklists'][0]['items'][0]['done']")" True
# Punkte und Checklisten löschen, ab Bearbeiter (K1 hat keine Löschfreigabe)
tool "$K1" delete_checklist_item "{\"itemId\":\"$MI\"}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "delete_checklist_item (ohne Löschfreigabe)" "$ERR:$(echo "$TXT" | J "[i['text'] for i in d['checklists'][0]['items']]")" "False:['zwei', 'drei']"
tool "$K1" delete_checklist_item "{\"itemId\":\"$MI\"}"; eq "… zweimal -> Werkzeugfehler" "$ERR" True
tool "$K1" add_checklist "{\"cardId\":\"$MC\",\"title\":\"Weg\",\"items\":[\"a\"]}"; MK2=$(echo "$TXT" | J "d['id']")
tool "$K1" delete_checklist "{\"checklistId\":\"$MK2\"}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "delete_checklist samt Punkten" "$ERR:$(echo "$TXT" | J "[k['title'] for k in d['checklists']]"):$(psql_ "SELECT count(*) FROM checklist_items WHERE checklist_id='$MK2'")" "False:['Schritte']:0"
eq "… im Verlauf mit Schlüssel" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$MC' AND kind='checklist' AND data->>'on'='false' AND key_id IS NOT NULL")" 1
tool "$K1" delete_checklist "{\"checklistId\":\"11111111-1111-4111-8111-111111111111\"}"; eq "delete_checklist unbekannt -> Werkzeugfehler" "$ERR" True
# Kommentare seitenweise
psql_ "INSERT INTO comments(id,card_id,user_id,body,created_at) SELECT gen_random_uuid(),'$MC','$ALICE','Notiz '||g, now() - (g || ' minutes')::interval FROM generate_series(1,55) g" >/dev/null
tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "get_card: 50 Kommentare und commentsTotal" "$(echo "$TXT" | J "(len(d['comments']), d['commentsTotal'], d['comments'][0]['text'])")" "(50, 55, 'Notiz 1')"
tool "$K1" get_comments "{\"cardId\":\"$MC\",\"offset\":50}"; eq "get_comments ab 50: die ältesten 5, kein nextOffset" "$(echo "$TXT" | J "(d['total'], [c['text'] for c in d['comments']], 'nextOffset' in d)")" "(55, ['Notiz 51', 'Notiz 52', 'Notiz 53', 'Notiz 54', 'Notiz 55'], False)"
tool "$K1" get_comments "{\"cardId\":\"$MC\"}"; eq "get_comments ohne offset: 50 neueste, nextOffset 50" "$(echo "$TXT" | J "(len(d['comments']), d['nextOffset'])")" "(50, 50)"
psql_ "DELETE FROM comments WHERE card_id='$MC'" >/dev/null
# gezielt einsortieren (after/before)
api "$A" POST /lists/$L2/cards '{"title":"Nachbar A"}'; MA=$(echo "$BODY" | J "d['id']"); api "$A" POST /lists/$L2/cards '{"title":"Nachbar B"}'; MB=$(echo "$BODY" | J "d['id']")
order() { api "$A" GET /boards/$BID; echo "$BODY" | J "''.join({'$MC':'C','$MA':'A','$MB':'B'}[c['id']] for c in sorted(d['cards'], key=lambda c:c['pos']) if c['id'] in ('$MC','$MA','$MB'))"; }
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$L2\",\"after\":\"$MA\"}"; eq "move_card after: zwischen zwei Karten" "$ERR:$(order)" "False:ACB"
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$L2\",\"after\":\"$MB\"}"; eq "move_card after der letzten" "$ERR:$(order)" "False:ABC"
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$L2\",\"before\":\"$MA\"}"; eq "move_card before" "$ERR:$(order)" "False:CAB"
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$LID\",\"after\":\"$MA\"}"; eq "move_card after: Karte nicht in der Zielliste -> Werkzeugfehler" "$ERR:$(order)" "True:CAB"
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$L2\",\"after\":\"$MA\",\"position\":\"top\"}"; eq "move_card: position und after zugleich -> Werkzeugfehler" "$ERR" True
tool "$K1" move_card "{\"cardId\":\"$MC\",\"listId\":\"$L2\",\"after\":\"$MC\"}"; eq "move_card: after = dieselbe Karte -> Werkzeugfehler" "$ERR" True
api "$A" DELETE /cards/$MA; api "$A" DELETE /cards/$MB
api "$A" POST /boards/$BID/labels '{"name":"MCP","color":"#2563eb"}'; ML1=$(echo "$BODY" | J "d['id']")
tool "$K1" set_card_labels "{\"cardId\":\"$MC\",\"labelIds\":[\"$ML1\"]}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "set_card_labels setzt" "$(echo "$TXT" | J "d['labelIds']==['$ML1']")" True
tool "$K1" set_card_labels "{\"cardId\":\"$MC\",\"labelIds\":[]}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "set_card_labels entfernt" "$(echo "$TXT" | J "d['labelIds']")" "[]"
api "$A" POST /boards/$BID/label-groups '{"name":"Status","exclusive":true}'; MG=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$BID/labels "{\"name\":\"Offen\",\"color\":\"#2563eb\",\"groupId\":\"$MG\"}"; ML2=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$BID/labels "{\"name\":\"Fertig\",\"color\":\"#2563eb\",\"groupId\":\"$MG\"}"; ML3=$(echo "$BODY" | J "d['id']")
tool "$K1" get_board "{\"boardId\":\"$BID\"}"; eq "get_board: Gruppe und exclusive am Label" "$(echo "$TXT" | J "[(l.get('group'), l.get('exclusive')) for l in d['labels'] if l['id'] in ('$ML1','$ML2')]")" "[('Status', True), (None, None)]"
tool "$K1" set_card_labels "{\"cardId\":\"$MC\",\"labelIds\":[\"$ML1\",\"$ML2\",\"$ML3\"]}"; eq "set_card_labels: zwei aus exklusiver Gruppe -> Werkzeugfehler" "$ERR:$(echo "$TXT" | grep -c 'Status')" "True:1"
tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "… und nichts gesetzt" "$(echo "$TXT" | J "d['labelIds']")" "[]"
tool "$K1" set_card_labels "{\"cardId\":\"$MC\",\"labelIds\":[\"$ML1\",\"$ML2\"]}"; tool "$K1" set_card_labels "{\"cardId\":\"$MC\",\"labelIds\":[\"$ML1\",\"$ML3\"]}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"
eq "set_card_labels: Wechsel innerhalb der exklusiven Gruppe" "$(echo "$TXT" | J "sorted(d['labelIds']) == sorted(['$ML1','$ML3'])")" True
api "$A" DELETE /label-groups/$MG; api "$A" DELETE /labels/$ML2; api "$A" DELETE /labels/$ML3
tool "$K1" set_card_members "{\"cardId\":\"$MC\",\"userIds\":[\"$ALICE\"]}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "set_card_members setzt" "$(echo "$TXT" | J "d['memberIds']==['$ALICE']")" True
tool "$K1" set_card_members "{\"cardId\":\"$MC\",\"userIds\":[\"11111111-1111-4111-8111-111111111111\"]}"; eq "set_card_members: Person ohne Board-Mitgliedschaft -> Werkzeugfehler" "$ERR" True
# Bilder „Auf der Karte“: get_card mit id/image/onCard, set_card_images setzt genau die angegebenen, Verlauf „oncard“
printf '\x89PNG\r\n\x1a\n' > $T/mi.png; head -c 200 /dev/zero >> $T/mi.png; echo "kein Bild" > $T/mi.txt
MI=(); for i in 1 2 3 4 5; do MI+=("$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/mi.png;type=image/png;filename=m$i.png" $B/api/cards/$MC/attachments | J "d['id']")"); done
MIT=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/mi.txt;type=text/plain" $B/api/cards/$MC/attachments | J "d['id']")
mion() { tool "$K1" get_card "{\"cardId\":\"$MC\"}"; echo "$TXT" | J "''.join(str(x['onCard'])[0] for x in d['attachments'])"; }
tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "get_card: Anhänge mit id, image und onCard" "$(echo "$TXT" | J "[(x['id'] in ('${MI[0]}','$MIT'), x['image'], x['onCard']) for x in d['attachments']][::5]")" "[(True, True, False), (True, False, False)]"
tool "$K1" set_card_images "{\"cardId\":\"$MC\",\"attachmentIds\":[\"${MI[0]}\",\"${MI[1]}\"]}"; eq "set_card_images: zwei Bilder auf der Karte" "$ERR:$(mion)" "False:TTFFFF"
tool "$K1" set_card_images "{\"cardId\":\"$MC\",\"attachmentIds\":[\"${MI[1]}\",\"${MI[2]}\",\"${MI[3]}\",\"${MI[4]}\"]}"; eq "… tauschen bis zur Grenze von 4 (erst abwählen, dann wählen)" "$ERR:$(mion)" "False:FTTTTF"
tool "$K1" set_card_images "{\"cardId\":\"$MC\",\"attachmentIds\":[\"${MI[0]}\",\"${MI[1]}\",\"${MI[2]}\",\"${MI[3]}\",\"${MI[4]}\"]}"; eq "… 5 Bilder -> Werkzeugfehler, nichts geändert" "$ERR:$(mion)" "True:FTTTTF"
tool "$K1" set_card_images "{\"cardId\":\"$MC\",\"attachmentIds\":[\"$MIT\"]}"; eq "… kein Bild -> Werkzeugfehler mit Namen, nichts geändert" "$ERR:$(echo "$TXT" | grep -c 'mi.txt'):$(mion)" "True:1:FTTTTF"
tool "$K1" set_card_images "{\"cardId\":\"$MC\",\"attachmentIds\":[\"11111111-1111-4111-8111-111111111111\"]}"; eq "… fremde Id -> Werkzeugfehler" "$ERR:$(mion)" "True:FTTTTF"
tool "$K1" set_card_images "{\"cardId\":\"$MC\",\"attachmentIds\":[]}"; eq "… leer: alle von der Karte, Anhänge bleiben" "$ERR:$(mion)" "False:FFFFFF"
eq "… Verlauf: je Änderung ein Eintrag „oncard“ (2 + 1 ab/3 an + 4 ab), ohne Schlüssel kein Eintrag bei gleichem Stand" "$(psql_ "SELECT count(*) FILTER (WHERE data->>'on'='true')||':'||count(*) FILTER (WHERE data->>'on'='false') FROM card_events WHERE card_id='$MC' AND kind='oncard'")" "5:5"
api "$A" POST /cards/$MC/archive; tool "$K1" set_card_images "{\"cardId\":\"$MC\",\"attachmentIds\":[\"${MI[0]}\"]}"; eq "… archivierte Karte -> Werkzeugfehler" "$ERR" True
api "$A" POST /cards/$MC/unarchive
for x in "${MI[@]}" $MIT; do api "$A" DELETE /attachments/$x; done
# Dateien anhängen: add_attachment über die Upload-Route (Rechte, Grenzen, Kontingent wie dort), Text oder base64, Download unverändert
targs() { python3 -I -c "import json,sys,base64; a=json.loads(sys.argv[1]); f=sys.argv[2:]; a.update({'text': open(f[0],encoding='utf-8').read()} if f and f[0].endswith('.md') else {'base64': base64.encodebytes(open(f[0],'rb').read()).decode()} if f else {}); print(json.dumps(a))" "$@"; }
printf '# Bericht Größe 2.0\n\nÄnderungen „gut“ – €, 日本\n\n| a | b |\n|---|---|\n| 1 | 2 |\n' > $T/pb.md
{ printf '%%PDF-1.4\n%%\xe2\xe3\xcf\xd3\n'; head -c 4000 /dev/urandom; printf '\n%%%%EOF\n'; } > $T/pb.pdf
tool "$K1" add_attachment "$(targs "{\"cardId\":\"$MC\",\"name\":\"Bericht Größe 2.0.md\"}" $T/pb.md)"; eq "add_attachment: Markdown als text" "$ERR" False; AMD=$(echo "$TXT" | J "d['id']")
tool "$K1" add_attachment "$(targs "{\"cardId\":\"$MC\",\"name\":\"bericht \\\"2.0\\\" (final).pdf\"}" $T/pb.pdf)"; eq "add_attachment: PDF als base64 (mit Zeilenumbrüchen)" "$ERR" False; APDF=$(echo "$TXT" | J "d['id']")
tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "… beide in get_card mit Namen, Typ und Größe" "$(echo "$TXT" | J "sorted((x['name'], x['mime'], x['size']) for x in d['attachments'] if x['id'] in ('$AMD','$APDF'))")" "[('Bericht Größe 2.0.md', 'text/markdown', $(wc -c < $T/pb.md)), ('bericht \"2.0\" (final).pdf', 'application/pdf', $(wc -c < $T/pb.pdf))]"
eq "… Download liefert beide Dateien unverändert" "$(curl -s -b "$A" $B/api/attachments/$AMD/download | sha256sum | cut -c1-16):$(curl -s -b "$A" $B/api/attachments/$APDF/download | sha256sum | cut -c1-16)" "$(sha256sum < $T/pb.md | cut -c1-16):$(sha256sum < $T/pb.pdf | cut -c1-16)"
eq "… Dateiname im Download" "$(curl -s -o /dev/null -D - -b "$A" $B/api/attachments/$AMD/download | grep -i '^content-disposition' | tr -d '\r')" "content-disposition: attachment; filename*=UTF-8''Bericht%20Gr%C3%B6%C3%9Fe%202.0.md"
eq "… Verlauf „file“ unter der Person des Schlüssels" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$MC' AND kind='file' AND user_id='$ALICE' AND data->>'name' IN ('Bericht Größe 2.0.md','bericht \"2.0\" (final).pdf')")" 2
api "$A" GET /boards/$BID; eq "… im Board gezählt (Kartendialog liest dieselben Anhänge)" "$(echo "$BODY" | J "[c['atts'] for c in d['cards'] if c['id']=='$MC'][0] >= 2")" True
tool "$K1" append_to_card "{\"cardId\":\"$MC\",\"format\":\"markdown\",\"text\":\"Siehe [Bericht](att:$AMD)\"}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"
eq "Verweis auf den Anhang: Markdown [Name](att:<Id>) wird Link att:<Id>" "$(echo "$TXT" | J "'<a href=\"att:$AMD\" target=\"_blank\" rel=\"noopener noreferrer nofollow\">Bericht</a>' in d['description']")" True
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"x.bin\",\"base64\":\"AAAA\",\"mime\":\"application/x-test\"}"; tool "$K1" get_card "{\"cardId\":\"$MC\"}"; eq "… mime ausdrücklich" "$(echo "$TXT" | J "[x['mime'] for x in d['attachments'] if x['name']=='x.bin']")" "['application/x-test']"
# Prüfsumme: size und sha256 optional; weicht etwas ab, wird nichts gespeichert; die Antwort nennt immer Größe und sha256
S3=$(printf '\0\0\0' | sha256sum | cut -d' ' -f1)
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"s0.bin\",\"base64\":\"AAAA\"}"; eq "… ohne Angaben: Antwort nennt Größe und sha256" "$ERR:$(echo "$TXT" | J "(d['size'], d['sha256'])")" "False:(3, '$S3')"
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"s1.bin\",\"base64\":\"AAAA\",\"size\":3,\"sha256\":\"${S3^^}\"}"; eq "… passende Größe und sha256 (auch groß geschrieben) -> angehängt, sha256 in der Antwort" "$ERR:$(echo "$TXT" | J "(d['size'], d['sha256'])")" "False:(3, '$S3')"
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"s2.bin\",\"base64\":\"AAAA\",\"size\":4}"; eq "… falsche Größe -> Werkzeugfehler mit beiden Werten" "$ERR:$(echo "$TXT" | grep -c "erwartet 4 Bytes, angekommen 3 Bytes sha256 $S3")" "True:1"
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"s3.bin\",\"base64\":\"AAAB\",\"sha256\":\"$S3\"}"; eq "… verfälschtes base64 (falsche sha256) -> Werkzeugfehler" "$ERR:$(echo "$TXT" | grep -c 'kam anders an')" "True:1"
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"s4.bin\",\"base64\":\"AAAA\",\"sha256\":\"abc\"}"; eq "… ungültige sha256 -> Eingabefehler" "$ERR:$(echo "$TXT" | grep -c 'Ungültige Eingabe: sha256')" "True:1"
eq "… nur die passenden angehängt" "$(psql_ "SELECT string_agg(name, ',' ORDER BY name) FROM attachments WHERE card_id='$MC' AND name LIKE 's_.bin'")" "s0.bin,s1.bin"
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"a.txt\"}"; eq "… weder text noch base64 -> Werkzeugfehler" "$ERR:$TXT" "True:Bitte genau eines von text und base64 angeben."
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"a.txt\",\"text\":\"a\",\"base64\":\"YQ==\"}"; eq "… beides -> Werkzeugfehler" "$ERR" True
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"a.pdf\",\"base64\":\"%%%\"}"; eq "… ungültiges base64 -> Werkzeugfehler" "$ERR:$(echo "$TXT" | grep -c 'base64 ist ungültig')" "True:1"
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"a.txt\",\"text\":\"\"}"; eq "… leere Datei -> Werkzeugfehler" "$ERR" True
tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"../a.txt\",\"text\":\"a\"}"; eq "… Pfad im Namen -> Werkzeugfehler" "$ERR" True
tool "$K1" add_attachment "{\"cardId\":\"$BID2\",\"name\":\"a.txt\",\"text\":\"a\"}"; eq "… unbekannte Karte -> Werkzeugfehler" "$ERR" True
python3 -I -c "import json,base64,sys; print(json.dumps({'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'add_attachment','arguments':{'cardId':sys.argv[1],'name':'gross.bin','base64':base64.b64encode(b'\0'*(25*1024*1024+1)).decode()}}}))" "$MC" > $T/big.json
out=$(curl -s -m 60 -H "Authorization: Bearer $K1" -H 'content-type: application/json' --data-binary @$T/big.json -w '\n%{http_code}' $B/mcp); eq "… über 25 MB -> Werkzeugfehler mit Grenze" "${out##*$'\n'}:$(echo "${out%$'\n'*}" | J "(d['result']['isError'], 'höchstens 25 MB' in d['result']['content'][0]['text'])")" "200:(True, True)"
# Origin und Schlüssel vor dem Rumpf (onRequest): kaputtes JSON ohne gültigen Schlüssel -> 401/403 statt 400, der große Rumpf wird nicht gelesen
eq "/mcp: kaputtes JSON mit unbekanntem Schlüssel -> 401 (vor dem Parsen)" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer pk_$(printf 'Q%.0s' $(seq 1 43))" -H 'content-type: application/json' --data '{kaputt' $B/mcp)" 401
eq "… ohne Schlüssel -> 401" "$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' --data '{kaputt' $B/mcp)" 401
eq "… fremde Origin mit gültigem Schlüssel -> 403 (vor dem Parsen)" "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $K1" -H 'origin: https://evil.example' -H 'content-type: application/json' --data '{kaputt' $B/mcp)" 403
eq "… 34 MB mit unbekanntem Schlüssel -> 401" "$(curl -s -m 60 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer pk_$(printf 'Q%.0s' $(seq 1 43))" -H 'content-type: application/json' --data-binary @$T/big.json $B/mcp)" 401
api "$A" POST /cards/$MC/archive; tool "$K1" add_attachment "{\"cardId\":\"$MC\",\"name\":\"a.txt\",\"text\":\"a\"}"; eq "… archivierte Karte -> verständlicher Werkzeugfehler" "$ERR:$TXT" "True:Die Karte ist archiviert und lässt sich nicht ändern; erst mit unarchive_card zurückholen."
api "$A" POST /cards/$MC/unarchive
K6=pk_$(printf 'F%.0s' $(seq 1 43)); api "$A" POST /boards/$BID/members "{\"userId\":\"$BOB\",\"role\":\"viewer\"}"; psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE id='$BOB'" >/dev/null; mkkey "$K6" "$BOB" "$PRJ" false
tool "$K6" add_attachment "{\"cardId\":\"$MC\",\"name\":\"a.txt\",\"text\":\"a\"}"; eq "… als Betrachter -> Werkzeugfehler „nur Betrachter“" "$ERR:$(echo "$TXT" | grep -c 'nur Betrachter')" "True:1"
# Upload-Link: create_upload_link + PUT /api/uploads/:token, Datei direkt per curl -T; Schlüssel gilt weiter, Größe und sha256 müssen genau passen
# mit Schlüsseln von bob (erst Betrachter, dann Bearbeiter): die vielen Werkzeugaufrufe zählen nicht in alices Grenze MCP_RATE_LIMIT
ULR=$BOB; tool "$K6" create_upload_link "{\"cardId\":\"$MC\",\"name\":\"foto.jpg\",\"size\":1,\"sha256\":\"$(printf 'a%.0s' $(seq 1 64))\"}"; eq "create_upload_link als Betrachter -> Werkzeugfehler „nur Betrachter“" "$ERR:$(echo "$TXT" | grep -c 'nur Betrachter')" "True:1"
api "$A" PATCH /boards/$BID/members/$BOB '{"role":"editor"}'
KU=pk_$(printf 'u%.0s' $(seq 1 43)); mkkey "$KU" "$ULR" "$PRJ" false
head -c 300000 /dev/urandom > $T/foto.jpg; FS=$(wc -c < $T/foto.jpg); FH=$(sha256sum < $T/foto.jpg | cut -d' ' -f1)
head -c 300000 /dev/urandom > $T/falsch.jpg
ul() { # [schlüssel] [karte] [größe] -> TXT, ERR, UL (Adresse für $B), TOK
  tool "${1:-$KU}" create_upload_link "{\"cardId\":\"${2:-$MC}\",\"name\":\"foto.jpg\",\"size\":${3:-$FS},\"sha256\":\"$FH\"}"
  UL=$(echo "$TXT" | J "d['url'].replace('http://localhost:3000','$B')" 2>/dev/null); TOK=${UL##*/}
}
put() { local out; out=$(curl -s -m 30 -T "$2" -w '\n%{http_code}' "${@:3}" "$1"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
ul; eq "create_upload_link: Link mit pu_-Token, Befehl mit curl -T, 3 Versuche, etwa 15 Minuten" "$ERR:$(echo "$TXT" | J "(d['url'].startswith('http://localhost:3000/api/uploads/pu_'), len(d['url'].rsplit('/',1)[1]), d['command']==\"curl -sS --fail-with-body -T DATEI '\"+d['url']+\"'\", d['tries'], 14 <= (__import__('datetime').datetime.fromisoformat(d['expiresAt'].replace('Z','+00:00')) - __import__('datetime').datetime.now(__import__('datetime').timezone.utc)).total_seconds()/60 <= 15)")" "False:(True, 46, True, 3, True)"
put "$UL" $T/foto.jpg; ULID=$(echo "$BODY" | J "d['id']"); eq "… PUT mit der Datei -> 200 mit id, Name, Größe und sha256" "$CODE:$(echo "$BODY" | J "(d['name'], d['size'], d['sha256'])")" "200:('foto.jpg', $FS, '$FH')"
eq "… Download unverändert" "$(curl -s -b "$A" $B/api/attachments/$ULID/download | sha256sum | cut -d' ' -f1)" "$FH"
tool "$KU" get_card "{\"cardId\":\"$MC\"}"; eq "… in get_card als Bild (Typ nach der Endung)" "$(echo "$TXT" | J "[(x['mime'], x['image']) for x in d['attachments'] if x['id']=='$ULID']")" "[('image/jpeg', True)]"
eq "… Verlauf „file“ unter der Person des Schlüssels" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$MC' AND kind='file' AND user_id='$ULR' AND data->>'name'='foto.jpg'")" 1
put "$UL" $T/foto.jpg; eq "… derselbe Link ein zweites Mal -> 404 (verbraucht)" "$CODE:$(echo "$BODY" | J "d['code']")" "404:not-found"
eq "… Token nicht im Protokoll, Pfad gekürzt" "$(docker logs pinak-dev-pinak-1 2>&1 | grep -c "$TOK"):$([ "$(docker logs --since 2m pinak-dev-pinak-1 2>&1 | grep -c '/api/uploads/…')" -gt 0 ] && echo gekürzt)" "0:gekürzt"
ul; put "$UL" $T/falsch.jpg; eq "… andere Datei gleicher Größe -> 422 upload-mismatch mit Größe und sha256, nichts gespeichert" "$CODE:$(echo "$BODY" | J "(d['code'], d['size'], d['sha256']=='$(sha256sum < $T/falsch.jpg | cut -d' ' -f1)')")" "422:('upload-mismatch', $FS, True)"
put "$UL" $T/pb.pdf; eq "… andere Größe -> 422 upload-length (zählt nicht als Versuch)" "$CODE:$(echo "$BODY" | J "(d['code'], d['size'])")" "422:('upload-length', $FS)"
put "$UL" - < $T/foto.jpg; eq "… ohne Content-Length (chunked) -> 422 upload-length" "$CODE:$(echo "$BODY" | J "d['code']")" "422:upload-length"
put "$UL" $T/foto.jpg; eq "… danach die richtige Datei -> 200" "$CODE" 200
ul; for i in 1 2 3; do put "$UL" $T/falsch.jpg; done; eq "… drei falsche Versuche -> 422" "$CODE" 422
put "$UL" $T/foto.jpg; eq "… danach ist der Link ausgeschöpft -> 404" "$CODE" 404
put "$B/api/uploads/pu_$(printf 'x%.0s' $(seq 1 43))" $T/foto.jpg; eq "… unbekanntes Token -> 404" "$CODE:$(echo "$BODY" | J "d['code']")" "404:not-found"
put "$B/api/uploads/kaputt" $T/foto.jpg; eq "… ungültiges Token -> 404" "$CODE" 404
ul; put "$B/%61pi/uploads/$TOK" $T/foto.jpg; eq "… kodierter Pfad (/%61pi/…) -> gleiche Prüfung, gilt" "$CODE" 200
put "$B/%61pi/uploads/pu_$(printf 'y%.0s' $(seq 1 43))" $T/foto.jpg; eq "… kodierter Pfad mit unbekanntem Token -> 404" "$CODE:$(echo "$BODY" | J "d['code']")" "404:not-found"
ul; put "$UL" $T/foto.jpg -H "Authorization: Bearer $K4" -b "$A"; eq "… fremder Header und Cookie ändern nichts (zählt nur das Token)" "$CODE" 200
K7=pk_$(printf 'v%.0s' $(seq 1 43)); mkkey "$K7" "$ULR" "$PRJ" false
ul "$K7"; psql_ "UPDATE api_keys SET revoked_at=now() WHERE key_hash='$(printf %s "$K7" | sha256sum | cut -d' ' -f1)'" >/dev/null
put "$UL" $T/foto.jpg; eq "… Schlüssel inzwischen widerrufen -> 404, offener Link wertlos" "$CODE" 404
# langsame Übertragung (300 KB mit 100 KB/s, etwa 3 s): zweite Anfrage am selben Link -> 409; Widerruf während der Übertragung -> 404, nichts eingetragen
ul; (curl -s -m 30 --limit-rate 100k -T $T/foto.jpg -o /dev/null -w '%{http_code}' "$UL" > $T/slow.code) & SLOW=$!; sleep 1
put "$UL" $T/foto.jpg; eq "… zweite Anfrage während der Übertragung -> 409 upload-busy" "$CODE:$(echo "$BODY" | J "d['code']")" "409:upload-busy"
wait $SLOW; eq "… die langsame Übertragung kommt an -> 200" "$(cat $T/slow.code)" 200
put "$UL" $T/foto.jpg; eq "… danach verbraucht -> 404" "$CODE" 404
K9=pk_$(printf 'x%.0s' $(seq 1 43)); mkkey "$K9" "$ULR" "$PRJ" false; ul "$K9"; N0=$(psql_ "SELECT count(*) FROM attachments WHERE card_id='$MC'")
(curl -s -m 30 --limit-rate 100k -T $T/foto.jpg -o /dev/null -w '%{http_code}' "$UL" > $T/slow.code) & SLOW=$!; sleep 1
psql_ "UPDATE api_keys SET revoked_at=now() WHERE key_hash='$(printf %s "$K9" | sha256sum | cut -d' ' -f1)'" >/dev/null; wait $SLOW
eq "… Schlüssel während der Übertragung widerrufen -> 404, kein Anhang" "$(cat $T/slow.code):$(psql_ "SELECT count(*) FROM attachments WHERE card_id='$MC'")" "404:$N0"
ul; api "$A" POST /cards/$MC/archive; put "$UL" $T/foto.jpg; eq "… Karte inzwischen archiviert -> 409 archived" "$CODE:$(echo "$BODY" | J "d['code']")" "409:archived"
api "$A" POST /cards/$MC/unarchive; put "$UL" $T/foto.jpg; eq "… zurückgeholt: derselbe Link gilt noch -> 200" "$CODE" 200
api "$A" POST /cards/$MC/upload-links "{\"name\":\"a.jpg\",\"mime\":\"image/jpeg\",\"size\":1,\"sha256\":\"$FH\"}"; eq "… Route mit Sitzung -> 403" "$CODE" 403
kapi "$KU" POST /cards/$MC/upload-links "{\"name\":\"a.jpg\",\"mime\":\"image/jpeg\",\"size\":1,\"sha256\":\"$FH\"}"; eq "… Route mit Schlüssel direkt (nicht über MCP) -> 403" "$CODE" 403
ul "$KU" "$MC" $((25*1024*1024+1)); eq "… größer als UPLOAD_MAX_FILE_MB -> Werkzeugfehler mit Grenze" "$ERR:$(echo "$TXT" | grep -c 'zu groß (höchstens 25 MB)')" "True:1"
ul "$KU" "$BID2"; eq "… unbekannte Karte -> Werkzeugfehler" "$ERR" True
tool "$KU" create_upload_link "{\"cardId\":\"$MC\",\"name\":\"a.jpg\",\"size\":1,\"sha256\":\"abc\"}"; eq "… ohne gültige sha256 -> Eingabefehler" "$ERR:$(echo "$TXT" | grep -c 'Ungültige Eingabe: sha256')" "True:1"
tool "$KU" create_upload_link "{\"cardId\":\"$MC\",\"name\":\"../a.jpg\",\"size\":1,\"sha256\":\"$FH\"}"; eq "… Pfad im Namen -> Werkzeugfehler" "$ERR" True
K8=pk_$(printf 'w%.0s' $(seq 1 43)); mkkey "$K8" "$ULR" "$PRJ" false; for i in 1 2 3 4 5; do ul "$K8"; done; eq "… fünf offene Links je Schlüssel" "$ERR" False
ul "$K8"; eq "… der sechste -> Werkzeugfehler mit Grenze" "$ERR:$(echo "$TXT" | grep -c 'Höchstens 5 offene Upload-Links')" "True:1"
eq "… Anhänge über Links: genau die erfolgreichen" "$(psql_ "SELECT count(*) FROM attachments WHERE card_id='$MC' AND name='foto.jpg'")" 6
api "$A" DELETE /boards/$BID/members/$BOB
eq "… abgelehnte Aufrufe ohne Anhang" "$(psql_ "SELECT count(*) FROM attachments WHERE card_id='$MC' AND name IN ('a.txt','a.pdf','gross.bin')")" 0
for x in $(psql_ "SELECT id FROM attachments WHERE card_id='$MC'"); do api "$A" DELETE /attachments/$x; done
tool "$K1" search_cards '{"query":"mcp-karte"}'; eq "search_cards findet nach Titel (ohne Groß-/Kleinschreibung)" "$(echo "$TXT" | J "[h['id'] for h in d['hits']]==['$MC']")" True
tool "$K1" search_cards "{\"query\":\"mcp\",\"boardId\":\"$BID2\"}"; eq "search_cards in fremdem Board -> Werkzeugfehler" "$ERR" True
# Suche läuft in der Datenbank (GET /api/search): Beschreibung ohne HTML, alle Wörter, LIKE-Zeichen maskiert, Projekt des Schlüssels
tool "$K1" update_card "{\"cardId\":\"$MC\",\"description\":\"<p><strong>Wo</strong>rtsuche</p><p>zweiter&amp;teil</p>\"}"
tool "$K1" search_cards '{"query":"wortsuche"}'; eq "search_cards: Wort über Formatierung hinweg (<strong>Wo</strong>rt…)" "$(echo "$TXT" | J "[h['id'] for h in d['hits']]==['$MC']")" True
tool "$K1" search_cards '{"query":"zweiter&teil"}'; eq "search_cards: Entity &amp; wird als & gefunden" "$(echo "$TXT" | J "[h['id'] for h in d['hits']]==['$MC']")" True
tool "$K1" search_cards '{"query":"MCP-KARTE wortsuche"}'; eq "search_cards: alle Wörter (Titel + Beschreibung)" "$(echo "$TXT" | J "[h['id'] for h in d['hits']]==['$MC']")" True
tool "$K1" search_cards '{"query":"mcp-karte fehlt"}'; eq "search_cards: ein fehlendes Wort -> kein Treffer" "$TXT" '{"hits":[]}'
tool "$K1" search_cards '{"query":"strong"}'; eq "search_cards: Tag-Namen zählen nicht" "$TXT" '{"hits":[]}'
tool "$K1" search_cards '{"query":"%"}'; eq "search_cards: % ist kein Platzhalter" "$TXT" '{"hits":[]}'
tool "$K1" search_cards '{"query":"mcp-karte"}'; eq "search_cards: Treffer nennt Board und Liste" "$(echo "$TXT" | J "bool(d['hits'][0]['board']) and bool(d['hits'][0]['list']) and d['hits'][0]['boardId']=='$BID'")" True
api "$A" POST /lists/$(api "$A" GET /boards/$BID2; echo "$BODY" | J "d['lists'][0]['id']")/cards '{"title":"MCP-Karte außerhalb"}'
api "$A" GET "/search?q=mcp-karte"; eq "Suche mit Sitzung: findet in allen eigenen Projekten" "$(echo "$BODY" | J "len(d)")" 2
eq "Suche mit Schlüssel: nur im Projekt des Schlüssels" "$(curl -s -H "Authorization: Bearer $K1" "$B/api/search?q=mcp-karte" | J "[h['id'] for h in d]==['$MC']")" True
api "$Bo" GET "/search?q=mcp-karte"; eq "Suche als Bob (kein Mitglied): keine Treffer" "$BODY" "[]"
api "$Bo" GET "/search?q=x&boardId=$BID"; eq "Suche als Bob in fremdem Board -> 404" "$CODE" 404
api "$A" GET "/search?q="; eq "Suche ohne Wort -> 400" "$CODE" 400
# Ausschnitt um den Treffer (snippet), Projekt je Treffer, Treffer im Kommentar mit Verfasser; Suche im Board-Filter (/api/boards/:id/search)
api "$A" GET /boards/$BID; SL=$(echo "$BODY" | J "d['lists'][0]['id']"); api "$A" POST /lists/$SL/cards '{"title":"Suchkarte"}'; SC=$(echo "$BODY" | J "d['id']")
LONGD=$(python3 -I -c "print('<p>' + ' '.join(['Fuellwort']*120) + ' mitten steht <strong>Zebra</strong>streifen im Text ' + ' '.join(['Ende']*60) + '</p>')")
api "$A" PATCH /cards/$SC "$(python3 -I -c "import json,sys; print(json.dumps({'description': sys.argv[1]}))" "$LONGD")"
api "$A" GET "/search?q=zebrastreifen"; eq "Suche: snippet zeigt die Stelle mitten in langer Beschreibung (mit … davor und danach)" "$(echo "$BODY" | J "(d[0]['snippet'].startswith('… ') and d[0]['snippet'].endswith(' …') and 'Zebrastreifen im Text' in d[0]['snippet'] and len(d[0]['snippet']) < 180)")" True
eq "… nennt Projekt und projectId" "$(echo "$BODY" | J "bool(d[0]['project']) and len(d[0]['projectId'])==36")" True
api "$A" GET "/search?q=mcp-karte"; eq "… Treffer nur im Titel: kein snippet" "$(echo "$BODY" | J "[('snippet' in h) for h in d if h['id']=='$MC']")" "[False]"
api "$A" POST /cards/$SC/comments '{"body":"Bitte **Giraffenhals** im [Plan](https://example.com) prüfen"}'
api "$A" GET "/search?q=giraffenhals"; eq "… Treffer im Kommentar: snippet aus dem Kommentar (ohne Markdown), commentBy" "$(echo "$BODY" | J "(d[0]['inComment'], d[0]['snippet'], d[0]['commentBy'])")" "(True, 'Bitte Giraffenhals im Plan prüfen', 'alice')"
api "$A" GET "/search?q=giraffenhals%20zebrastreifen"; eq "… Wörter in Kommentar und Beschreibung: snippet aus dem Kommentar" "$(echo "$BODY" | J "d[0]['snippet']")" "Bitte Giraffenhals im Plan prüfen"
api "$A" GET "/boards/$BID/search?q=giraffenhals"; eq "Board-Suche: findet über den Kommentar (Kennungen)" "$CODE:$BODY" "200:[\"$SC\"]"
api "$A" GET "/boards/$BID/search?q=zebrastreifen%20fuellwort"; eq "… alle Wörter in der ganzen Beschreibung" "$BODY" "[\"$SC\"]"
api "$A" GET "/boards/$BID/search?q=gibtsnicht"; eq "… ohne Treffer -> []" "$BODY" "[]"
api "$Bo" GET "/boards/$BID/search?q=giraffenhals"; eq "… Bob (kein Mitglied) -> 404" "$CODE" 404
api "$A" GET "/boards/$BID/search?q="; eq "… ohne Wort -> 400" "$CODE" 400
kapi "$K1" GET "/boards/$BID/search?q=giraffenhals"; eq "… mit Schlüssel gesperrt (nicht in KEY_ROUTES) -> 403" "$CODE" 403
psql_ "DELETE FROM cards WHERE id='$SC'" >/dev/null # wieder weg, damit spätere Zählungen im Board stimmen
# Blättern (offset), höchstens bis Treffer 500
psql_ "INSERT INTO cards(list_id,title,pos) SELECT '$L2', 'Blaettern '||g, 100000+g FROM generate_series(1,30) g" >/dev/null
tool "$K1" search_cards '{"query":"blaettern"}'; P1=$(echo "$TXT" | J "[h['id'] for h in d['hits']]"); eq "search_cards: 25 Treffer und nextOffset" "$(echo "$TXT" | J "(len(d['hits']), d.get('nextOffset'))")" "(25, 25)"
tool "$K1" search_cards '{"query":"blaettern","offset":25}'; eq "… mit offset 25: die restlichen 5, ohne nextOffset, keine doppelt" "$(echo "$TXT" | J "(len(d['hits']), 'nextOffset' in d, not set(h['id'] for h in d['hits']) & set($P1))")" "(5, False, True)"
api "$A" GET "/search?q=blaettern"; eq "Suche ohne offset/limit: weiter 25 (Oberfläche unverändert)" "$(echo "$BODY" | J "len(d)")" 25
api "$A" GET "/search?q=blaettern&offset=476"; eq "Suche offset über 475 -> 400" "$CODE" 400
psql_ "DELETE FROM cards WHERE title LIKE 'Blaettern %'" >/dev/null
tool "$K1" delete_card "{\"cardId\":\"$MC\"}"; eq "delete_card ohne Freigabe -> Werkzeugfehler" "$ERR" True
tool "$K2" delete_card "{\"cardId\":\"$MC\"}"; eq "delete_card mit Freigabe" "$ERR" False
tool "$K2" get_card "{\"cardId\":\"$MC\"}"; eq "… Karte ist weg" "$ERR" True
psql_ "UPDATE users SET group_ok_until=NULL, refresh_token=NULL WHERE id='$ALICE'" >/dev/null
mcp "$K1" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; eq "Gruppenprüfung gilt auch für /mcp (Zugehörigkeit unbestätigt -> 401)" "$CODE" 401
psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE id='$ALICE'" >/dev/null
mcp "$K1" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; eq "… danach wieder 200" "$CODE" 200

echo "== Schnittstelle v1 (/api/v1): nur Schlüssel, Rechte, Format, Spezifikation"
api "$A" POST /boards "{\"name\":\"V1-Board\",\"projectId\":\"$PRJ\"}"; VB=$(echo "$BODY" | J "d['id']"); api "$A" GET /boards/$VB; VL1=$(echo "$BODY" | J "d['lists'][0]['id']"); VL2=$(echo "$BODY" | J "d['lists'][1]['id']") # eigenes Board: Labels und Karten stören spätere Abschnitte nicht
v1() { # key METHOD pfad [json] [header] -> CODE, BODY, HDR (Kopfzeilen, kleingeschrieben)
  local out; out=$(curl -s -m 15 -D $T/v1h -X "$2" ${1:+-H "Authorization: Bearer $1"} ${4:+-H 'content-type: application/json' -d "$4"} ${5:+-H "$5"} -w '\n%{http_code}' "$B/api/v1$3")
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; HDR=$(tr -d '\r' < $T/v1h | tr 'A-Z' 'a-z')
}
v1s() { # Schema-Name: prüft BODY gegen components.schemas.<Name> der ausgelieferten Spezifikation (JSON Schema 2020-12)
  echo "$BODY" | python3 -I -c "import sys,json,jsonschema; s=json.load(open('$T/spec.json')); jsonschema.Draft202012Validator({'\$ref':'#/components/schemas/$1','components':s['components']}).validate(json.load(sys.stdin)); print('ok')" 2>&1 | tail -1
}
v1 "" GET /me; eq "ohne Schlüssel -> 401 mit WWW-Authenticate: Bearer" "$CODE:$(echo "$HDR" | grep -c '^www-authenticate: bearer')" "401:1"
eq "nur mit Sitzung (Cookie) -> 401 (v1 ist nur für Schlüssel)" "$(code -b "$A" $B/api/v1/me)" 401
v1 "$K3" GET /me; eq "abgelaufener Schlüssel -> 401" "$CODE" 401
v1 "$K4" GET /me; eq "widerrufener Schlüssel -> 401" "$CODE" 401
eq "Spezifikation ohne Schlüssel -> 401" "$(code $B/api/v1/openapi.json)" 401
v1 "$K1" GET /openapi.json; eq "Spezifikation mit Schlüssel -> 200, OpenAPI 3.1" "$CODE:$(echo "$BODY" | J "d['openapi']")" "200:3.1.0"; echo "$BODY" > $T/spec.json
eq "… beschreibt genau diese Routen" "$(echo "$BODY" | J "' '.join(sorted(m.upper()+':'+p for p,o in d['paths'].items() for m in o))")" "DELETE:/api/v1/cards/{id} GET:/api/v1/boards GET:/api/v1/boards/{id} GET:/api/v1/boards/{id}/cards GET:/api/v1/cards/{id} GET:/api/v1/cards/{id}/comments GET:/api/v1/me GET:/api/v1/openapi.json GET:/api/v1/search PATCH:/api/v1/cards/{id} POST:/api/v1/boards/{id}/events POST:/api/v1/cards POST:/api/v1/cards/{id}/archive POST:/api/v1/cards/{id}/comments POST:/api/v1/cards/{id}/unarchive"
eq "… jede Route mit operationId, Antworten mit Schema und Fehler 401/429" "$(echo "$BODY" | J "all(o.get('operationId') and '401' in o['responses'] and ('429' in o['responses'] or p.endswith('openapi.json')) for p,ops in d['paths'].items() for o in ops.values())")" True
eq "… alle Verweise auf Schemas lösen sich auf" "$(echo "$BODY" | J "(lambda refs: all(r.split('/')[-1] in d['components']['schemas'] for r in refs))(__import__('re').findall(r'#/components/schemas/(\w+)', json.dumps(d)))")" True
eq "… Antworten nicht als abgeschlossen beschrieben (v1 darf Felder ergänzen)" "$(echo "$BODY" | grep -c '"additionalProperties":false')" 0
v1 "$K1" GET /me; eq "GET /me: Schlüssel, Person, Projekt" "$CODE:$(echo "$BODY" | J "(d['project']['id']=='$PRJ', d['user']['id']=='$ALICE', d['key']['canDelete'], d['requestsPerMinute'])")" "200:(True, True, False, 120)"; eq "… passt zum Schema Me" "$(v1s Me)" ok
v1 "$K1" GET /boards; eq "GET /boards: nur das Projekt des Schlüssels, Rolle Bearbeiter" "$(echo "$BODY" | J "(all(b['projectId']=='$PRJ' for b in d['items']), sorted(set(b['role'] for b in d['items'])), d['next'])")" "(True, ['editor'], None)"; eq "… Schema BoardPage" "$(v1s BoardPage)" ok
v1 "$K1" GET /boards/$BID2; eq "Board außerhalb des Projekts -> 404 mit Code" "$CODE:$(echo "$BODY" | J "d['code']")" "404:not-found"; eq "… Schema Error" "$(v1s Error)" ok
api "$A" POST /boards/$VB/label-groups '{"name":"Prio","exclusive":true}'; VG=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$VB/labels "{\"name\":\"hoch\",\"color\":\"#dc2626\",\"groupId\":\"$VG\"}"; VLH=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$VB/labels "{\"name\":\"niedrig\",\"color\":\"#16a34a\",\"groupId\":\"$VG\"}"; VLN=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$VB/labels '{"name":"Bug","color":"#2563eb"}'; VLB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$BID2/labels '{"name":"fremd","color":"#2563eb"}'; VLX=$(echo "$BODY" | J "d['id']")
v1 "$K1" GET /boards/$VB; eq "GET /boards/{id}: Listen, Labels mit Gruppe, Gruppen, Personen ohne E-Mail" "$(echo "$BODY" | J "(len(d['lists'])>=3, [l['groupId']=='$VG' for l in d['labels'] if l['id']=='$VLH'], d['labelGroups'][0]['exclusive'], all('email' not in m for m in d['members']), d['role'])")" "(True, [True], True, True, 'editor')"; eq "… Schema Board" "$(v1s Board)" ok
NV=$(psql_ "SELECT count(*) FROM cards")
v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"V1\",\"labels\":[\"$VLH\",\"$VLN\"]}"; eq "zwei Labels einer exklusiven Gruppe -> 400 label-group mit Name" "$CODE:$(echo "$BODY" | J "d['code']+'|'+d['group']")" "400:label-group|Prio"
v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"V1\",\"labels\":[\"$VLX\"]}"; eq "Label eines anderen Boards -> 400" "$CODE:$(echo "$BODY" | J "d['code']")" "400:label-other-board"
v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"V1\",\"members\":[\"$BOB\"]}"; eq "Person ohne Zugang zum Board -> 400" "$CODE:$(echo "$BODY" | J "d['code']")" "400:not-member"
v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"\",\"due\":\"morgen\"}"; eq "ungültige Eingabe -> 400 invalid mit issues (Feldpfad)" "$CODE:$(echo "$BODY" | J "d['code']+'|'+','.join(sorted(i['path'] for i in d['issues']))")" "400:invalid|body.due,body.title"; eq "… Schema Error" "$(v1s Error)" ok
v1 "$K1" POST /cards '{"listId":"x"}' ; eq "… ungültige Kennung ebenso" "$CODE:$(echo "$BODY" | J "d['issues'][0]['path']")" "400:body.listId"
eq "abgewiesene Anfragen legen keine Karte an" "$(psql_ "SELECT count(*) FROM cards")" "$NV"
v1 "$K1" POST /cards "{\"listId\":\"$L3\",\"title\":\"V1\"}"; eq "Liste außerhalb des Projekts -> 404" "$CODE" 404
v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"V1-Karte\",\"description\":\"# Kopf\\n\\n- **a**\",\"descriptionFormat\":\"markdown\",\"due\":\"2026-12-01T10:00:00+01:00\",\"labels\":[\"$VLH\",\"$VLB\",\"$VLB\"],\"members\":[\"$ALICE\"],\"position\":\"top\"}" "Idempotency-Key: smoke-1"
eq "POST /cards -> 201 mit Location" "$CODE:$(echo "$HDR" | grep -c "^location: /api/v1/cards/")" "201:1"; VC=$(echo "$BODY" | J "d['id']"); eq "… Schema Card" "$(v1s Card)" ok
eq "… Markdown als HTML, Fälligkeit in UTC, Labels ohne Doppel, Person, oben in der Liste" "$(echo "$BODY" | J "(d['description'], d['due'], sorted(d['labels'])==sorted(['$VLH','$VLB']), d['members']==['$ALICE'], d['url'].endswith('/b/$VB?karte=$VC'))")" "('<h3>Kopf</h3><ul><li><strong>a</strong></li></ul>', '2026-12-01T09:00:00.000Z', True, True, True)"
api "$A" GET /boards/$VB; eq "… steht oben in der Liste" "$(echo "$BODY" | J "sorted([c for c in d['cards'] if c['listId']=='$VL1'], key=lambda c: c['pos'])[0]['id']=='$VC'")" True
eq "… Verlauf: angelegt, mit Schlüssel" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$VC' AND kind='created' AND key_id IS NOT NULL")" 1
v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"anders\"}" "Idempotency-Key: smoke-1"; eq "gleicher Idempotency-Key -> 200, dieselbe Karte, Idempotent-Replayed" "$CODE:$(echo "$BODY" | J "d['id']=='$VC' and d['title']=='V1-Karte'"):$(echo "$HDR" | grep -c '^idempotent-replayed: true')" "200:True:1"
v1 "$K2" POST /cards "{\"listId\":\"$VL1\",\"title\":\"V1 K2\"}" "Idempotency-Key: smoke-1"; eq "… gleicher Wert mit anderem Schlüssel -> neue Karte" "$CODE:$(echo "$BODY" | J "d['id']!='$VC'")" "201:True"; VC2=$(echo "$BODY" | J "d['id']")
v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"x\"}" "Idempotency-Key: mit leerzeichen"; eq "ungültiger Idempotency-Key -> 400" "$CODE:$(echo "$BODY" | J "d['issues'][0]['path']")" "400:header.Idempotency-Key"
v1 "$K1" GET /cards/$VC; VV=$(echo "$BODY" | J "d['version']"); eq "GET /cards/{id}: ETag = version" "$(echo "$HDR" | sed -n 's/^etag: //p')" "\"$VV\""
v1 "$K1" PATCH /cards/$VC '{"title":"V1 neu"}' 'If-Match: "0000000000000000"'; eq "PATCH mit falscher Version -> 412 mit aktueller" "$CODE:$(echo "$BODY" | J "d['code']+'|'+d['version']")" "412:version-mismatch|$VV"
v1 "$K1" PATCH /cards/$VC '{"title":"V1 neu"}' "If-Match: \"$VV\""; eq "PATCH mit passender Version -> 200, neue Version" "$CODE:$(echo "$BODY" | J "d['title']=='V1 neu' and d['version']!='$VV'")" "200:True"; eq "… Schema Card" "$(v1s Card)" ok
v1 "$K1" PATCH /cards/$VC '{"description":"x","descriptionFormat":"text"}' "If-Match: \"$VV\""; eq "… mit der alten Version -> 412" "$CODE" 412
v1 "$K1" PATCH /cards/$VC '{"description":"Zeile 1\nZeile <2>","descriptionFormat":"text"}'; eq "ohne If-Match: Klartext als Absatz mit Zeilenumbruch" "$(echo "$BODY" | J "d['description']")" "<p>Zeile 1<br />Zeile &lt;2&gt;</p>"
v1 "$K1" PATCH /cards/$VC "{\"labels\":[\"$VLN\"],\"members\":[]}"; eq "labels/members ersetzen die Menge (Gruppe getauscht, Person entfernt)" "$(echo "$BODY" | J "(d['labels']==['$VLN'], d['members'])")" "(True, [])"
v1 "$K1" PATCH /cards/$VC "{\"listId\":\"$VL2\"}"; eq "verschieben: ans Ende der Zielliste" "$(echo "$BODY" | J "d['listId']=='$VL2'"):$(api "$A" GET /boards/$VB; echo "$BODY" | J "sorted([c for c in d['cards'] if c['listId']=='$VL2'], key=lambda c: c['pos'])[-1]['id']=='$VC'")" "True:True"
v1 "$K1" PATCH /cards/$VC '{"position":"top"}'; eq "position top in der eigenen Liste" "$(api "$A" GET /boards/$VB; echo "$BODY" | J "sorted([c for c in d['cards'] if c['listId']=='$VL2'], key=lambda c: c['pos'])[0]['id']=='$VC'")" True
v1 "$K1" PATCH /cards/$VC "{\"listId\":\"$L3\"}"; eq "Liste eines anderen Boards -> 400" "$CODE:$(echo "$BODY" | J "d['code']")" "400:list-other-board"
v1 "$K1" PATCH /cards/$VC '{"done":true,"due":null}'; eq "erledigt (ohne Endliste bleibt die Liste), Fälligkeit entfernt" "$(echo "$BODY" | J "(d['done'], d['doneAt'] is not None, d['due'], d['listId']=='$VL2')")" "(True, True, None, True)"
eq "Verlauf: Titel, Beschreibung, Labels, Verschieben, Erledigt mit Schlüssel (Fälligkeit und Person hin und zurück fasst er zusammen)" "$(psql_ "SELECT string_agg(DISTINCT kind, ',' ORDER BY kind) FROM card_events WHERE card_id='$VC' AND key_id IS NOT NULL")" "created,desc,done,label,move,title"
# updatedAt: Trigger an der Karte und an Labels, Personen, Checklisten, Anhängen
U0=$(psql_ "SELECT updated_at FROM cards WHERE id='$VC'"); sleep 0.05; api "$A" PUT /cards/$VC/labels/$VLB
eq "updatedAt: Label setzen (auch über die Oberfläche) zählt als Änderung" "$(psql_ "SELECT updated_at > '$U0' FROM cards WHERE id='$VC'")" t
U0=$(psql_ "SELECT updated_at FROM cards WHERE id='$VC'"); api "$A" POST /cards/$VC/checklists '{"title":"T"}'; K_=$(api "$A" GET /cards/$VC; echo "$BODY" | J "d['checklists'][0]['id']"); api "$A" POST /checklists/$K_/items '{"text":"p"}'
eq "… Checkliste und Punkt ebenso" "$(psql_ "SELECT updated_at > '$U0' FROM cards WHERE id='$VC'")" t
U0=$(psql_ "SELECT updated_at FROM cards WHERE id='$VC'"); psql_ "UPDATE cards SET title=title WHERE id='$VC'" >/dev/null
eq "… unveränderte Felder zählen nicht" "$(psql_ "SELECT updated_at = '$U0' FROM cards WHERE id='$VC'")" t
v1 "$K1" GET /cards/$VC; eq "… Karte zeigt Checkliste mit Punkt" "$(echo "$BODY" | J "[(k['title'], [i['text'] for i in k['items']]) for k in d['checklists']]")" "[('T', ['p'])]"
# Liste mit Filtern und Blättern (nach updatedAt, kein Eintrag doppelt)
for i in 1 2 3; do v1 "$K1" POST /cards "{\"listId\":\"$VL1\",\"title\":\"V1 Seite $i\"}"; done
SINCE=$(psql_ "SELECT to_char(min(updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') FROM cards WHERE title LIKE 'V1 Seite %'")
v1 "$K1" GET "/boards/$VB/cards?updatedSince=$SINCE&limit=2"; P1=$(echo "$BODY" | J "[c['id'] for c in d['items']]"); NX=$(echo "$BODY" | J "d['next']")
eq "Karten seit updatedSince, Seite 1: 2 und next" "$(echo "$BODY" | J "(len(d['items']), d['next'] is not None)")" "(2, True)"; eq "… Schema CardPage" "$(v1s CardPage)" ok
v1 "$K1" GET "/boards/$VB/cards?updatedSince=$SINCE&limit=2&cursor=$NX"; eq "… Seite 2: der Rest, ohne Doppel, älteste Änderung zuerst" "$(echo "$BODY" | J "(len(d['items']), d['next'], not set(c['id'] for c in d['items']) & set($P1), [c['title'] for c in d['items']][-1])")" "(1, None, True, 'V1 Seite 3')"
v1 "$K1" GET "/boards/$VB/cards?cursor=kaputt"; eq "ungültiger Cursor -> 400" "$CODE:$(echo "$BODY" | J "d['issues'][0]['path']")" "400:query.cursor"
v1 "$K1" GET "/boards/$VB/cards?label=$VLN&limit=200"; eq "Filter label" "$(echo "$BODY" | J "[c['id'] for c in d['items']]==['$VC']")" True
v1 "$K1" GET "/boards/$VB/cards?list=$VL2&done=true"; eq "Filter list + done" "$(echo "$BODY" | J "[c['id'] for c in d['items']]==['$VC']")" True
v1 "$K1" GET "/boards/$VB/cards?limit=201"; eq "limit über 200 -> 400" "$CODE" 400
v1 "$K1" GET "/boards/$BID2/cards"; eq "Karten eines fremden Boards -> 404" "$CODE" 404
# Kommentare
v1 "$K1" POST /cards/$VC/comments '{"text":"Erster **Hinweis**"}' "Idempotency-Key: c-1"; eq "Kommentar schreiben -> 201" "$CODE:$(echo "$BODY" | J "(d['text'], d['author']['id']=='$ALICE')")" "201:('Erster **Hinweis**', True)"; eq "… Schema Comment" "$(v1s Comment)" ok; VK=$(echo "$BODY" | J "d['id']")
v1 "$K1" POST /cards/$VC/comments '{"text":"egal"}' "Idempotency-Key: c-1"; eq "… gleicher Idempotency-Key -> 200, derselbe Kommentar" "$CODE:$(echo "$BODY" | J "d['id']=='$VK'")" "200:True"
v1 "$K1" POST /cards/$VC2/comments '{"text":"egal"}' "Idempotency-Key: c-1"; eq "… derselbe Wert an einer anderen Karte -> 409" "$CODE:$(echo "$BODY" | J "d['code']")" "409:idempotency-used"
v1 "$K1" POST /cards/$VC/comments '{"text":"Zweiter"}'; v1 "$K1" GET "/cards/$VC/comments?limit=1"; eq "Kommentare: neueste zuerst, blättern" "$(echo "$BODY" | J "([c['text'] for c in d['items']], d['next'] is not None)")" "(['Zweiter'], True)"; eq "… Schema CommentPage" "$(v1s CommentPage)" ok
v1 "$K1" GET "/cards/$VC/comments?limit=1&cursor=$(echo "$BODY" | J "d['next']")"; eq "… Seite 2" "$(echo "$BODY" | J "([c['text'] for c in d['items']], d['next'])")" "(['Erster **Hinweis**'], None)"
v1 "$K1" GET /cards/$VC; eq "… commentCount" "$(echo "$BODY" | J "d['commentCount']")" 2
# Archiv und Papierkorb
v1 "$K1" POST /cards/$VC/archive; eq "archivieren -> 200, archived" "$CODE:$(echo "$BODY" | J "(d['archived'], d['archivedAt'] is not None)")" "200:(True, True)"
v1 "$K1" PATCH /cards/$VC '{"title":"x"}'; eq "archivierte Karte ändern -> 409 archived" "$CODE:$(echo "$BODY" | J "d['code']")" "409:archived"
v1 "$K1" POST /cards/$VC/comments '{"text":"x"}'; eq "… kommentieren -> 409" "$CODE" 409
v1 "$K1" GET "/boards/$VB/cards?archived=only"; eq "Filter archived=only" "$(echo "$BODY" | J "'$VC' in [c['id'] for c in d['items']] and all(c['archived'] for c in d['items'])")" True
v1 "$K1" GET "/boards/$VB/cards?limit=200"; eq "… ohne Angabe ohne archivierte" "$(echo "$BODY" | J "'$VC' in [c['id'] for c in d['items']]")" False
v1 "$K1" POST /cards/$VC/unarchive; eq "zurückholen -> 200" "$CODE:$(echo "$BODY" | J "d['archived']")" "200:False"
v1 "$K1" DELETE /cards/$VC2; eq "löschen ohne Freigabe -> 403" "$CODE:$(echo "$BODY" | J "d['code']")" "403:forbidden"
v1 "$K2" DELETE /cards/$VC2; eq "löschen mit Freigabe -> 204" "$CODE" 204
v1 "$K1" GET /cards/$VC2; eq "… danach 404" "$CODE" 404
v1 "$K2" POST /cards "{\"listId\":\"$VL1\",\"title\":\"egal\"}" "Idempotency-Key: smoke-1"; eq "Idempotency-Key einer gelöschten Karte -> 409" "$CODE:$(echo "$BODY" | J "d['code']")" "409:idempotency-used"
# parallel: derselbe Idempotency-Key genau einmal 201, sonst 200 mit Idempotent-Replayed; dieselbe Version für Titel und Beschreibung nur einmal 200
par() { for i in 1 2 3 4 5 6 7 8; do curl -s -m 15 -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $K2" -H 'content-type: application/json' -H "Idempotency-Key: $2" -d "$3" $B/api/v1$1 & done; wait; }
cnt() { sort | uniq -c | awk '{printf "%s×%s ", $1, $2}'; }
eq "8 parallele POST /cards mit demselben Idempotency-Key -> einmal 201, sonst 200; eine Karte, ein Label, einmal „angelegt“" "$(par /cards par-1 "{\"listId\":\"$VL1\",\"title\":\"Parallel\",\"labels\":[\"$VLH\"]}" | cnt):$(psql_ "SELECT count(*), sum((SELECT count(*) FROM card_labels x WHERE x.card_id=c.id)), sum((SELECT count(*) FROM card_events e WHERE e.card_id=c.id AND e.kind='created')) FROM cards c WHERE list_id='$VL1' AND title='Parallel'")" "7×200 1×201 :1|1|1"
eq "8 parallele Kommentare mit demselben Idempotency-Key -> einmal 201, sonst 200; ein Kommentar" "$(par /cards/$VC/comments par-c '{"text":"Parallel"}' | cnt):$(psql_ "SELECT count(*) FROM comments WHERE card_id='$VC' AND body='Parallel'")" "7×200 1×201 :1"
v1 "$K2" GET /cards/$VC; VV=$(echo "$BODY" | J "d['version']")
eq "Titel und Beschreibung gleichzeitig mit derselben Version (If-Match) -> einmal 200, einmal 412" "$({ for f in '{"title":"P-Titel"}' '{"description":"P-Text","descriptionFormat":"text"}'; do curl -s -m 15 -o /dev/null -w '%{http_code}\n' -X PATCH -H "Authorization: Bearer $K2" -H 'content-type: application/json' -H "If-Match: \"$VV\"" -d "$f" $B/api/v1/cards/$VC & done; wait; } | cnt)" "1×200 1×412 "
# Suche
v1 "$K1" GET "/search?q=v1%20seite&limit=2"; eq "Suche: Seite 1 mit next" "$(echo "$BODY" | J "(len(d['items']), d['next'] is not None, d['items'][0]['boardId']=='$VB')")" "(2, True, True)"; eq "… Schema SearchPage" "$(v1s SearchPage)" ok
v1 "$K1" GET "/search?q=v1%20seite&limit=2&cursor=$(echo "$BODY" | J "d['next']")"; eq "… Seite 2" "$(echo "$BODY" | J "(len(d['items']), d['next'])")" "(1, None)"
v1 "$K1" GET "/search?q=v1&boardId=$BID2"; eq "Suche in fremdem Board -> 404" "$CODE" 404
v1 "$K1" GET "/search"; eq "Suche ohne q -> 400" "$CODE:$(echo "$BODY" | J "d['issues'][0]['path']")" "400:query.q"
# Rechte: Betrachter
K5=pk_$(printf 'E%.0s' $(seq 1 43)); api "$A" POST /boards/$VB/members "{\"userId\":\"$BOB\",\"role\":\"viewer\"}"; psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE id='$BOB'" >/dev/null; mkkey "$K5" "$BOB" "$PRJ" true
v1 "$K5" GET /boards/$VB; eq "Schlüssel eines Betrachters: Board lesbar, Rolle viewer" "$CODE:$(echo "$BODY" | J "d['role']")" "200:viewer"
v1 "$K5" PATCH /cards/$VC '{"title":"x"}'; eq "… Karte ändern -> 404 (wie überall: keine Schreibrechte)" "$CODE" 404
v1 "$K5" POST /cards "{\"listId\":\"$VL1\",\"title\":\"x\"}"; eq "… Karte anlegen -> 404" "$CODE" 404
v1 "$K5" DELETE /cards/$VC; eq "… löschen trotz Freigabe -> 404" "$CODE" 404
api "$A" DELETE /boards/$VB/members/$BOB
# Grenze je Schlüssel (API_V1_RATE_LIMIT, Standard 120): K5 hat bis hier 4 Anfragen
N=0; for i in $(seq 1 120); do [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $K5" $B/api/v1/me)" = 429 ] && N=$((N+1)); done
eq "höchstens 120 Anfragen je Schlüssel und Minute (danach 429)" "$N" 4
v1 "$K5" GET /me; eq "… 429 mit Retry-After und Code" "$CODE:$(echo "$BODY" | J "d['code']"):$(echo "$HDR" | grep -c '^retry-after: ')" "429:rate-limit:1"
v1 "$K1" GET /me; eq "… andere Schlüssel sind davon unberührt" "$CODE" 200
api "$A" DELETE /labels/$VLX; api "$A" DELETE /boards/$VB; psql_ "DELETE FROM api_keys WHERE user_id='$BOB'" >/dev/null # aufräumen: spätere Abschnitte zählen Boards, Labels und Schlüssel

echo "== Dienstkonten (Anbindungen): anlegen, ein Schlüssel, nur v1, Rechte, nicht zuordnen, entfernen"
api "$A" POST /boards "{\"name\":\"SV-Board\",\"projectId\":\"$PRJ\"}"; SB=$(echo "$BODY" | J "d['id']"); api "$A" GET /boards/$SB; SL=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$Bo" POST /projects/$PRJ/services '{"name":"x"}'; eq "fremde Person (nicht im Projekt) -> 404" "$CODE" 404
api "$A" POST /projects/$PRJ/services "{\"name\":\"Monitoring\",\"boards\":[{\"boardId\":\"$SB\",\"role\":\"editor\"},{\"boardId\":\"$BID2\",\"role\":\"editor\"}]}"; eq "Projektleitung legt eine Anbindung an" "$CODE" 200; SV=$(echo "$BODY" | J "d['id']")
eq "… als Konto ohne Anmeldung, ohne Leitung, im Projekt, nur im eigenen Board (Board aus anderem Projekt übergangen)" "$(psql_ "SELECT sub LIKE 'pinak-service:%', can_lead, service_project='$PRJ', (SELECT string_agg(board_id::text, ',') FROM members WHERE user_id=u.id)='$SB' FROM users u WHERE id='$SV'")" "t|f|t|t"
api "$A" POST /projects/$PRJ/services '{"name":"monitoring"}'; eq "gleicher Name (ohne Groß-/Kleinschreibung) -> 409" "$CODE:$(echo "$BODY" | J "d['code']")" "409:service-name-taken"
kapi "$K1" GET /projects/$PRJ/services; eq "mit API-Schlüssel gesperrt (nur mit Sitzung)" "$CODE" 403
api "$A" POST /services/$SV/key '{"days":30}'; SK1=$(echo "$BODY" | J "d['key']"); eq "Schlüssel erzeugen: einmal im Klartext, 30 Tage" "$CODE:$(echo "$BODY" | J "d['key'].startswith('pk_') and len(d['key'])==46 and d['canDelete'] is False")" "200:True"
v1 "$SK1" GET /me; eq "… gilt ohne Prüfung beim Anmeldedienst, Kennzeichen service" "$CODE:$(echo "$BODY" | J "(d['user']['service'], d['user']['id']=='$SV', d['key']['expiresAt'] is not None)")" "200:(True, True, True)"; eq "… Schema Me" "$(v1s Me)" ok
api "$A" POST /services/$SV/key '{"days":null,"canDelete":true}'; SK=$(echo "$BODY" | J "d['key']"); eq "neuer Schlüssel ohne Ablauf, mit Löschfreigabe" "$CODE:$(echo "$BODY" | J "(d['expiresAt'], d['canDelete'])")" "200:(None, True)"
v1 "$SK1" GET /me; eq "… der vorige gilt sofort nicht mehr (genau einer je Anbindung)" "$CODE" 401
api "$A" GET /projects/$PRJ/services; eq "Liste: Board mit Rolle, Schlüssel ohne Ablauf, noch nie benutzt" "$(echo "$BODY" | J "[(s['name'], [b['role'] for b in s['boards']], s['key']['expiresAt'], s['key']['lastUsedAt']) for s in d['items']]")" "[('Monitoring', ['editor'], None, None)]"
v1 "$SK" GET /boards; eq "v1: sieht nur das Board der Anbindung, als Bearbeiter" "$(echo "$BODY" | J "[(b['id']=='$SB', b['role']) for b in d['items']]")" "[(True, 'editor')]"
v1 "$SK" POST /cards "{\"listId\":\"$SL\",\"title\":\"Ausfall\"}" "Idempotency-Key: sv-1"; SC=$(echo "$BODY" | J "d['id']"); eq "v1: Karte anlegen" "$CODE" 201
eq "… Verlauf mit der Anbindung als Person und ihrem Schlüssel" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$SC' AND user_id='$SV' AND key_id IS NOT NULL AND kind='created'")" 1
api "$A" GET /projects/$PRJ/services; eq "… zuletzt benutzt gesetzt" "$(echo "$BODY" | J "d['items'][0]['key']['lastUsedAt'] is not None")" True
v1 "$SK" POST /cards/$SC/comments '{"text":"Server antwortet nicht"}'; eq "v1: Kommentar schreiben" "$CODE" 201
eq "… die Anbindung beobachtet die Karte nicht" "$(psql_ "SELECT count(*) FROM card_watchers WHERE user_id='$SV'")" 0
api "$A" GET /cards/$SC; eq "… Kommentar mit Kennzeichen service" "$(echo "$BODY" | J "[(c['name'], c['service']) for c in d['comments']]")" "[('Monitoring', True)]"
kapi "$SK" GET /boards; eq "Schlüssel einer Anbindung: übrige Schlüssel-Routen gesperrt (nur v1)" "$CODE" 403
kapi "$SK" PATCH /cards/$SC '{"title":"x"}'; eq "… auch zum Schreiben" "$CODE" 403
mcp "$SK" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; eq "… und am MCP-Endpunkt (401)" "$CODE" 401
curl -s -m 10 -o /dev/null -H "Authorization: Bearer $SK" -H "x-pinak-via: v1" $B/api/boards -w '%{http_code}' > $T/via; eq "… ein selbst gesetztes x-pinak-via hilft nicht" "$(cat $T/via)" 403
api "$A" PUT /cards/$SC/members/$SV; eq "Anbindung einer Karte zuordnen -> 400" "$CODE:$(echo "$BODY" | J "d['code']")" "400:service-not-assignable"
v1 "$SK" POST /cards "{\"listId\":\"$SL\",\"title\":\"x\",\"members\":[\"$SV\"]}"; eq "… auch über v1, vor dem Anlegen geprüft" "$CODE:$(echo "$BODY" | J "d['code']"):$(psql_ "SELECT count(*) FROM cards c WHERE c.list_id='$SL' AND c.title='x'")" "400:service-not-assignable:0"
api "$A" POST /cards/$SC/comments "{\"body\":\"@Monitoring bitte\",\"mentions\":[\"$SV\"]}"; eq "erwähnen bleibt ohne Meldung" "$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$SV'")" 0
api "$A" GET /boards/$SB; eq "Personen im Board: Anbindung mit service, Projektleitung ohne" "$(echo "$BODY" | J "sorted((m['name'], m['role'], m['service']) for m in d['members'])")" "[('Monitoring', 'editor', True), ('alice', 'lead', False)]"
api "$A" POST /boards/$SB/members "{\"userId\":\"$SV\",\"role\":\"viewer\"}"; eq "Anbindung wie eine Person aufnehmen -> 404 (unbekannt)" "$CODE" 404
api "$A" PATCH /boards/$SB/members/$SV '{"role":"viewer"}'; eq "Rolle im Board ändern -> 400 service-managed" "$CODE:$(echo "$BODY" | J "d['code']")" "400:service-managed"
api "$A" DELETE /boards/$SB/members/$SV; eq "… aus dem Board nehmen ebenso" "$CODE" 400
api "$A" DELETE /projects/$PRJ/people/$SV; eq "… aus dem Projekt nehmen ebenso" "$CODE" 400
api "$A" GET "/boards/$SB/member-suggestions?q=moni"; eq "nicht unter den Vorschlägen zum Aufnehmen" "$BODY" "[]"
api "$A" GET /projects/$PRJ; eq "nicht unter den Personen des Projekts" "$(echo "$BODY" | J "any(p['userId']=='$SV' for p in d['people'])")" False
api "$A" PATCH /services/$SV "{\"name\":\"Uptime\",\"boards\":[{\"boardId\":\"$SB\",\"role\":\"viewer\"}]}"; eq "ändern: Name und Rolle" "$CODE:$(psql_ "SELECT u.name, m.role FROM users u JOIN members m ON m.user_id=u.id WHERE u.id='$SV'")" "204:Uptime|viewer"
v1 "$SK" PATCH /cards/$SC '{"title":"x"}'; eq "… als Betrachter nicht mehr schreiben (404)" "$CODE" 404
api "$A" PATCH /services/$SV '{"boards":[]}'; v1 "$SK" GET /boards/$SB; eq "ohne Board: kein Zugriff mehr" "$CODE" 404
api "$A" PATCH /services/$SV "{\"boards\":[{\"boardId\":\"$SB\",\"role\":\"editor\"}]}"
for i in $(seq 2 10); do api "$A" POST /projects/$PRJ/services "{\"name\":\"S$i\"}"; done; eq "höchstens 10 Anbindungen je Projekt: die zehnte geht" "$CODE" 200
api "$A" POST /projects/$PRJ/services '{"name":"S11"}'; eq "… die elfte -> 400 max-services" "$CODE:$(echo "$BODY" | J "d['code']")" "400:max-services"
for s in $(psql_ "SELECT id FROM users WHERE service_project='$PRJ' AND name LIKE 'S%' AND name <> 'SV'"); do api "$A" DELETE /services/$s; done
api "$A" POST /projects/$PRJ/services '{"name":"S11"}'; eq "… entfernte zählen nicht mehr" "$CODE" 200; S11=$(echo "$BODY" | J "d['id']"); api "$A" DELETE /services/$S11
api "$A" DELETE /services/$SV/key; eq "Schlüssel widerrufen" "$CODE" 204; v1 "$SK" GET /me; eq "… danach 401" "$CODE" 401
api "$A" POST /services/$SV/key '{}'; SK=$(echo "$BODY" | J "d['key']"); eq "Standard beim neuen Schlüssel: 365 Tage, ohne Löschfreigabe" "$(echo "$BODY" | J "(round((__import__('datetime').datetime.fromisoformat(d['expiresAt'].replace('Z','+00:00')) - __import__('datetime').datetime.now(__import__('datetime').timezone.utc)).days / 5) * 5, d['canDelete'])")" "(365, False)"
api "$A" DELETE /services/$SV; eq "Anbindung entfernen" "$CODE" 204; v1 "$SK" GET /me; eq "… Schlüssel gilt nicht mehr" "$CODE" 401
eq "… aus den Boards genommen, Eintrag bleibt (Verlauf und Kommentar mit Namen)" "$(psql_ "SELECT (SELECT count(*) FROM members WHERE user_id='$SV'), service_removed_at IS NOT NULL, (SELECT count(*) FROM comments WHERE user_id='$SV') FROM users WHERE id='$SV'")" "0|t|1"
api "$A" GET /projects/$PRJ/services; eq "… nicht mehr in der Liste" "$(echo "$BODY" | J "len(d['items'])")" 0
api "$A" PATCH /services/$SV '{"name":"neu"}'; eq "… und nicht mehr änderbar (404)" "$CODE" 404
SVJ=$T/svc.jar; login "pinak-service:$SV" "$SVJ"; eq "Anmeldung mit der Kennung eines Dienstkontos scheitert" "$(code -b "$SVJ" $B/api/me)" 401
api "$A" DELETE /boards/$SB

echo "== Vorfälle (POST /api/v1/boards/{id}/events): eine Karte je offenem Vorfall, erneut gemeldet gebündelt, behoben, Endliste, Archiv, gleichzeitig, Rechte"
api "$A" POST /boards "{\"name\":\"EV-Board\",\"projectId\":\"$PRJ\"}"; EB=$(echo "$BODY" | J "d['id']"); api "$A" GET /boards/$EB
EL1=$(echo "$BODY" | J "d['lists'][0]['id']"); EL2=$(echo "$BODY" | J "d['lists'][1]['id']"); EL3=$(echo "$BODY" | J "d['lists'][2]['id']"); api "$A" PATCH /lists/$EL3 '{"done":true}'
api "$A" POST /projects/$PRJ/services "{\"name\":\"Kuma\",\"boards\":[{\"boardId\":\"$EB\",\"role\":\"editor\"}]}"; ESV=$(echo "$BODY" | J "d['id']"); api "$A" POST /services/$ESV/key '{}'; EK=$(echo "$BODY" | J "d['key']")
ev() { v1 "$EK" POST /boards/$EB/events "$1"; }
ev '{"key":"nc-down","status":"open","title":"Nextcloud nicht erreichbar","text":"Timeout nach **30 s**","textFormat":"markdown"}'
EC=$(echo "$BODY" | J "d['card']['id']"); eq "open ohne offene Karte -> 201 created, Location" "$CODE:$(echo "$BODY" | J "d['action']"):$(echo "$HDR" | grep -c "^location: /api/v1/cards/$EC")" "201:created:1"; eq "… Schema EventResult" "$(v1s EventResult)" ok
eq "… Karte in der ersten Liste, Titel, Beschreibung, externalId" "$(echo "$BODY" | J "(d['card']['listId']=='$EL1', d['card']['title'], d['card']['description'], d['card']['externalId'])")" "(True, 'Nextcloud nicht erreichbar', '<p>Timeout nach <strong>30 s</strong></p>', 'nc-down')"
api "$A" GET /cards/$EC; eq "… Kartendialog-Antwort trägt externalId" "$(echo "$BODY" | J "d['card']['externalId']")" "nc-down"
api "$A" POST /lists/$EL1/cards '{"title":"ohne"}'; EO=$(echo "$BODY" | J "d['id']"); api "$A" GET /cards/$EO; eq "… andere Karten ohne das Feld" "$(echo "$BODY" | J "'externalId' in d['card']")" False
api "$A" GET /boards/$EB/details; eq "… auch die Details zum Vorladen (offline) tragen externalId, andere Karten ohne das Feld" "$(echo "$BODY" | J "sorted((x['card'].get('externalId') or '-') for x in d if x['card']['id'] in ('$EC', '$EO'))")" "['-', 'nc-down']"
ev '{"key":"nc-down","status":"open","title":"anders"}'; eq "open erneut -> 200 updated, dieselbe Karte, Titel bleibt" "$CODE:$(echo "$BODY" | J "(d['action'], d['card']['id']=='$EC', d['card']['title'])")" "200:('updated', True, 'Nextcloud nicht erreichbar')"; eq "… Schema EventResult" "$(v1s EventResult)" ok
eq "… Kommentar „erneut gemeldet“" "$(psql_ "SELECT count(*), bool_and(body LIKE 'Erneut gemeldet um %') FROM comments WHERE card_id='$EC'")" "1|t"
ev '{"key":"nc-down","status":"open"}'; ev '{"key":"nc-down","status":"open"}'
eq "… weitere Meldungen in 30 Minuten: derselbe Kommentar mit Zähler, nicht als bearbeitet" "$(psql_ "SELECT count(*), max(body) LIKE 'Erneut gemeldet: 3 Mal zwischen %', bool_and(edited_at IS NULL) FROM comments WHERE card_id='$EC'")" "1|t|t"
psql_ "UPDATE comments SET created_at=now()-interval '31 minutes' WHERE card_id='$EC'" >/dev/null; ev '{"key":"nc-down","status":"open"}'
eq "… nach 30 Minuten ein neuer Kommentar, Zähler von vorn" "$(psql_ "SELECT count(*), sum((body LIKE 'Erneut gemeldet um %')::int) FROM comments WHERE card_id='$EC'")" "2|1"
eq "keine zweite Karte mit der Kennung" "$(psql_ "SELECT count(*) FROM cards WHERE external_id='nc-down'")" 1
v1 "$EK" GET "/boards/$EB/cards?externalId=nc-down"; eq "listCards mit Filter externalId" "$(echo "$BODY" | J "[c['id']=='$EC' for c in d['items']]")" "[True]"
ev '{"key":"nc-down","status":"resolved","text":"<p>wieder da &amp; schnell</p>"}'; eq "resolved -> 200 resolved, Kommentar mit Text ohne HTML, Karte bleibt offen (Standard comment)" "$CODE:$(echo "$BODY" | J "(d['action'], d['card']['done'], d['card']['archived'])"):$(psql_ "SELECT body FROM comments WHERE card_id='$EC' ORDER BY created_at DESC LIMIT 1" | tr '\n' '|')" "200:('resolved', False, False):Behoben:||wieder da & schnell|"
eq "… Bündelung zurückgesetzt, Vorfall beendet" "$(psql_ "SELECT (SELECT count(*) FROM event_repeats WHERE card_id='$EC'), event_resolved_at IS NOT NULL FROM cards WHERE id='$EC'")" "0|t"
ev '{"key":"nc-down","status":"resolved"}'; eq "… erneut resolved -> 200 ignored, card null" "$CODE:$(echo "$BODY" | J "(d['action'], d['card'])")" "200:('ignored', None)"; eq "… Schema EventResult" "$(v1s EventResult)" ok
N0=$(psql_ "SELECT count(*) FROM comments WHERE card_id='$EC'"); ev '{"key":"nc-down","status":"open"}'; ECR=$(echo "$BODY" | J "d['card']['id']"); eq "nach der Entwarnung (comment) legt open eine neue Karte an, die alte bleibt ohne weiteren Kommentar" "$CODE:$(echo "$BODY" | J "d['card']['id']!='$EC'"):$(psql_ "SELECT count(*) - $N0 FROM comments WHERE card_id='$EC'")" "201:True:0"
ev '{"key":"nc-down","status":"resolved","onResolve":"done"}'; eq "… resolved mit done: erledigt, in der Endliste" "$(echo "$BODY" | J "(d['action'], d['card']['done'], d['card']['listId']=='$EL3', d['card']['id']=='$ECR')")" "('resolved', True, True, True)"
api "$A" PATCH /cards/$ECR '{"dueDone":false}'; ev '{"key":"nc-down","status":"open"}'; EC2=$(echo "$BODY" | J "d['card']['id']"); eq "wieder geöffnete Karte nach Entwarnung gilt nicht als offen: open -> neue Karte" "$CODE:$(echo "$BODY" | J "d['card']['id'] not in ('$EC','$ECR')")" "201:True"
ev '{"key":"nc-down","status":"resolved","onResolve":"archive"}'; eq "resolved mit archive: archiviert" "$(echo "$BODY" | J "(d['action'], d['card']['archived'], d['card']['id']=='$EC2')")" "('resolved', True, True)"
ev '{"key":"nc-down","status":"open"}'; EC3=$(echo "$BODY" | J "d['card']['id']"); api "$A" PATCH /cards/$EC3 '{"dueDone":true}'
ev '{"key":"nc-down","status":"open"}'; eq "von Hand erledigte Karte gilt nicht als offen: open -> neue Karte" "$CODE:$(echo "$BODY" | J "d['card']['id'] not in ('$EC','$ECR','$EC2','$EC3')")" "201:True"; EC3=$(echo "$BODY" | J "d['card']['id']"); api "$A" DELETE /cards/$EC3
ev '{"key":"nc-down","status":"open"}'; eq "Karte im Papierkorb gilt nicht als offen: open -> neue Karte" "$CODE:$(echo "$BODY" | J "d['card']['id']!='$EC3'")" "201:True"; EC4=$(echo "$BODY" | J "d['card']['id']")
eq "Verlauf: angelegt, Beschreibung, erledigt (in die Endliste verschoben), archiviert mit dem Schlüssel der Anbindung" "$(psql_ "SELECT string_agg(DISTINCT kind, ',' ORDER BY kind) FROM card_events WHERE card_id IN ('$EC','$ECR','$EC2') AND user_id='$ESV' AND key_id IS NOT NULL")" "archived,created,desc,done,move"
for i in 1 2 3 4 5; do curl -s -m 15 -o /dev/null -H "Authorization: Bearer $EK" -H 'content-type: application/json' -d '{"key":"gleichzeitig","status":"open"}' $B/api/v1/boards/$EB/events & done; wait
eq "5 gleichzeitige open mit derselben Kennung -> eine Karte, ein Kommentar mit 4" "$(psql_ "SELECT count(*), (SELECT string_agg(body, '') FROM comments cm WHERE cm.card_id=min(c.id::text)::uuid) LIKE 'Erneut gemeldet: 4 Mal%' FROM cards c WHERE external_id='gleichzeitig' AND deleted_at IS NULL")" "1|t"
ev "{\"key\":\"mit-liste\",\"status\":\"open\",\"listId\":\"$EL2\",\"labels\":[],\"members\":[\"$ALICE\"]}"; eq "listId und members beim Anlegen, Titel = Kennung" "$CODE:$(echo "$BODY" | J "(d['card']['listId']=='$EL2', d['card']['members']==['$ALICE'], d['card']['title'])")" "201:(True, True, 'mit-liste')"
ev "{\"key\":\"x\",\"status\":\"open\",\"listId\":\"$EL3\"}"; eq "Endliste als listId -> 400 event-done-list" "$CODE:$(echo "$BODY" | J "d['code']")" "400:event-done-list"
ev "{\"key\":\"x\",\"status\":\"open\",\"listId\":\"$L3\"}"; eq "Liste eines anderen Boards -> 400" "$CODE:$(echo "$BODY" | J "d['code']")" "400:list-other-board"
ev "{\"key\":\"x\",\"status\":\"open\",\"members\":[\"$ESV\"]}"; eq "Anbindung zuordnen -> 400, keine Karte" "$CODE:$(echo "$BODY" | J "d['code']"):$(psql_ "SELECT count(*) FROM cards WHERE external_id='x'")" "400:service-not-assignable:0"
ev '{"key":"","status":"kaputt"}'; eq "ungültige Meldung -> 400 invalid mit Pfaden" "$CODE:$(echo "$BODY" | J "','.join(sorted(i['path'] for i in d['issues']))")" "400:body.key,body.status"
v1 "$EK" POST /boards/$BID2/events '{"key":"x","status":"open"}'; eq "fremdes Board -> 404" "$CODE" 404
api "$A" PATCH /services/$ESV "{\"boards\":[{\"boardId\":\"$EB\",\"role\":\"viewer\"}]}"; ev '{"key":"x","status":"open"}'; eq "als Betrachter -> 404" "$CODE" 404
api "$A" PATCH /services/$ESV "{\"boards\":[{\"boardId\":\"$EB\",\"role\":\"editor\"}]}"
for l in $EL1 $EL2; do api "$A" DELETE /lists/$l; done; ev '{"key":"neu","status":"open"}'; eq "Board nur mit Endliste -> 409 event-no-list" "$CODE:$(echo "$BODY" | J "d['code']")" "409:event-no-list"
v1 "$EK" POST /cards "{\"listId\":\"$EL3\",\"title\":\"per POST\",\"externalId\":\"ticket-7\"}"; eq "POST /cards mit externalId" "$CODE:$(echo "$BODY" | J "d['externalId']")" "201:ticket-7"; EC5=$(echo "$BODY" | J "d['id']")
api "$A" POST /cards/$EC5/copy "{\"title\":\"Kopie\",\"listId\":\"$EL3\",\"parts\":{\"description\":true,\"checklists\":true,\"labels\":true,\"members\":true,\"due\":true,\"attachments\":false}}"; eq "Karte kopieren übernimmt die Kennung nicht" "$(psql_ "SELECT count(*) FROM cards WHERE external_id='ticket-7'")" 1
api "$A" DELETE /services/$ESV; api "$A" DELETE /boards/$EB

echo "== Sprache: Wahl in Mein Konto, Server-Texte nach Person bzw. Accept-Language, Listen neuer Boards"
api "$A" GET /me; eq "/api/me: ohne Wahl lang=null, Standardsprache de" "$(echo "$BODY" | J "(d['lang'], d['defaultLang'])")" "(None, 'de')"
api "$A" PUT /me/lang '{"lang":"xx"}'; eq "unbekannte Sprache -> 400" "$CODE" 400
api "$A" PUT /me/lang '{"lang":"de"}'; eq "Sprache wählen -> 204" "$CODE" 204
api "$A" GET /me; eq "… steht in /api/me und users.lang" "$(echo "$BODY" | J "d['lang']")$(psql_ "SELECT lang FROM users WHERE id='$ALICE'")" dede
api "$A" PUT /me/lang '{"lang":null}'; api "$A" GET /me; eq "„Automatisch“ setzt die Wahl zurück" "$(echo "$BODY" | J "d['lang']")" None
psql_ "UPDATE users SET lang='xx' WHERE id='$ALICE'" >/dev/null; api "$A" GET /me; eq "nicht mehr vorhandene Sprache in der Datenbank gilt als keine Wahl" "$(echo "$BODY" | J "d['lang']")" None
api "$A" POST /boards "{\"name\":\"Sprache\",\"projectId\":\"$PRJ\"}"; LBID=$(echo "$BODY" | J "d['id']"); api "$A" GET /boards/$LBID
eq "neues Board: erste Listen in der Sprache der Person (sonst Standard)" "$(echo "$BODY" | J "[l['name'] for l in d['lists']]")" "['Zu erledigen', 'In Arbeit', 'Erledigt']"
api "$A" DELETE /boards/$LBID
api "$A" PUT /me/lang '{"lang":"en"}'; api "$A" POST /boards "{\"name\":\"Language\",\"projectId\":\"$PRJ\"}"; LBID=$(echo "$BODY" | J "d['id']"); api "$A" GET /boards/$LBID
eq "… mit Wahl Englisch: englische Listen" "$(echo "$BODY" | J "[l['name'] for l in d['lists']]")" "['To do', 'In progress', 'Done']"
api "$A" DELETE /boards/$LBID; api "$A" PUT /me/lang '{"lang":null}'
OUT=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -H 'content-type: application/json' -H 'Accept-Language: en-US,en;q=0.9' -d "{\"name\":\"Browser\",\"projectId\":\"$PRJ\"}" $B/api/boards); LBID=$(echo "$OUT" | J "d['id']"); api "$A" GET /boards/$LBID
eq "… ohne Wahl: Sprache des Browsers (Accept-Language)" "$(echo "$BODY" | J "d['lists'][0]['name']")" "To do"
api "$A" DELETE /boards/$LBID; psql_ "UPDATE users SET lang=NULL WHERE id='$ALICE'" >/dev/null
P=$(curl -s -m 10 -H 'X-Forwarded-For: 10.77.0.9' -H 'Accept-Language: el-GR,el;q=0.9,fr;q=0.8' "$B/auth/callback?code=x&state=abcdefghijklmnop")
eq "Anmeldeseite: fremde Browsersprache -> Standardsprache (lang=\"de\")" "$(echo "$P" | grep -c '<html lang="de">.*Anmeldung nicht möglich')" 1
eq "Anmeldeseite: Knopf „Erneut anmelden“ statt Platzhalter" "$(echo "$P" | grep -c '>Erneut anmelden</a>')$(echo "$P" | grep -c 'AUTH.retry')" 10
P=$(curl -s -m 10 -H 'X-Forwarded-For: 10.77.0.9' -H 'Accept-Language: fr;q=0.9, en-GB;q=0.8, de;q=0.5' "$B/auth/callback?code=x&state=abcdefghijklmnop")
eq "Anmeldeseite: Englisch nach Gewichtung (q) vor Deutsch" "$(echo "$P" | grep -c '<html lang="en">.*Sign-in not possible.*>Sign in again</a>')" 1
P=$(curl -s -m 10 -H 'X-Forwarded-For: 10.77.0.9' -H 'Accept-Language: ;q=x,,de;q=abc,*' "$B/auth/callback?code=x&state=abcdefghijklmnop" -w '|%{http_code}')
eq "Anmeldeseite: kaputtes Accept-Language stört nicht" "$(echo "$P" | grep -c 'Anmeldung nicht möglich.*|400')" 1

echo "== Foto-Avatar (Claim picture, Sichtbarkeit)"
PIC='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
AVX=$T/avx.jar; AVY=$T/avy.jar; AVZ=$T/avz.jar; ROOT=$T/avroot.jar
login avx "$AVX" ",\"picture\":\"data:image/png;base64,$PIC\""; api "$AVX" GET /me
AVXID=$(echo "$BODY" | J "d['id']"); eq "Foto aus dem Claim gespeichert (Prüfsumme in /me)" "$(echo "$BODY" | J "bool(d['avatarSha'])")" True
login avy "$AVY"; login avz "$AVZ"; login root "$ROOT"; api "$AVY" GET /me; AVYID=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Nachbar\",\"projectId\":\"$PRJ\"}"; AVB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$BID/members "{\"userId\":\"$AVXID\",\"role\":\"viewer\"}"; api "$A" POST /boards/$AVB/members "{\"userId\":\"$AVYID\",\"role\":\"viewer\"}"
av() { curl -s -m 10 -b "$1" -o $T/av.out -D $T/av.hdr -w '%{http_code}' "$B/api/users/$AVXID/avatar"; }
eq "eigenes Foto: 200" "$(av "$AVX")" 200
eq "Typ image/png" "$(tr -d '\r' < $T/av.hdr | grep -i '^content-type:' | awk '{print $2}')" image/png
eq "privat zwischengespeichert" "$(tr -d '\r' < $T/av.hdr | grep -ic '^cache-control: private')" 1
eq "Bild unverändert" "$(base64 -w0 < $T/av.out)" "$PIC"
eq "Person in einem anderen Board desselben Projekts: 200" "$(av "$AVY")" 200
eq "Projektleiter (Gruppe): 200" "$(av "$A")" 200
eq "Administrator: 200" "$(av "$ROOT")" 200
eq "Person ohne gemeinsames Projekt: 404" "$(av "$AVZ")" 404
eq "ohne Anmeldung: 401" "$(code $B/api/users/$AVXID/avatar)" 401
eq "ungültige Kennung: 400" "$(code -b "$AVX" $B/api/users/xyz/avatar)" 400
api "$A" GET /projects/$PRJ; eq "Personen des Projekts liefern das Kennzeichen avatar" "$(echo "$BODY" | python3 -I -c "import sys,json; d=json.load(sys.stdin); print([m['avatar'] is not None for m in d['people'] if m['userId']=='$AVXID'])")" "[True]"
login avx "$AVX" ',"picture":"http://example.com/x.png"'; api "$AVX" GET /me; eq "unerlaubte Adresse: Foto gelöscht" "$(echo "$BODY" | J "d['avatarSha']")" None
eq "gelöschtes Foto: 404" "$(av "$AVX")" 404
login avx "$AVX" ",\"picture\":\"data:image/png;base64,$PIC\""; api "$AVX" GET /me; eq "wieder mit Foto" "$(echo "$BODY" | J "bool(d['avatarSha'])")" True
login avx "$AVX" ',"picture":"data:image/png;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="'; api "$AVX" GET /me; eq "kein Bild (HTML als data:): kein Foto" "$(echo "$BODY" | J "d['avatarSha']")" None
$DC exec -T db psql -U pinak -q -c "DELETE FROM users WHERE name IN ('avx','avy','avz','root')" >/dev/null 2>&1; api "$A" DELETE /boards/$AVB # Testpersonen entfernen (sonst stören sie spätere Abschnitte)

echo "== Positionen: Neu-Durchnummerierung"
api "$A" PATCH /cards/$C1 '{"pos":1}'
api "$A" PATCH /cards/$C2 '{"pos":1.0000001}'
api "$A" GET /boards/$BID
P=$(echo "$BODY" | J "sorted(c['pos'] for c in d['cards'] if c['listId']=='$LID')")
eq "Positionen neu verteilt" "$P" "[1024, 2048]"

echo "== Endlisten (Liste und Häkchen gehören zusammen)"
api "$A" POST /boards "{\"name\":\"Erledigt\",\"projectId\":\"$PRJ\"}"; DB_=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$DB_; eq "neues Board: keine Endliste" "$(echo "$BODY" | J "[(l['name'],l['done']) for l in d['lists']]")" "[('Zu erledigen', False), ('In Arbeit', False), ('Erledigt', False)]"
D1=$(echo "$BODY" | J "d['lists'][0]['id']"); D2=$(echo "$BODY" | J "d['lists'][1]['id']"); D3=$(echo "$BODY" | J "d['lists'][2]['id']")
api "$A" PATCH /lists/$D3 '{"done":true}'; eq "„Erledigt“ als Endliste festlegen" "$CODE" 204
card() { # Karte -> (Liste, erledigt, steht oben)
  api "$A" GET /boards/$DB_; echo "$BODY" | J "(lambda c: ({'$D1':'D1','$D2':'D2','$D3':'D3'}.get(c['listId'],'?'), c['dueDone'], min((x for x in d['cards'] if x['listId']==c['listId']), key=lambda x:x['pos'])['id']==c['id']))(next(c for c in d['cards'] if c['id']=='$1'))"; }
doneat() { api "$A" GET /cards/$1; echo "$BODY" | J "d['card']['doneAt'] is not None"; }
api "$A" POST /lists/$D3/cards '{"title":"schon da"}'; DX=$(echo "$BODY" | J "d['id']")
eq "Karte in Endliste angelegt: erledigt" "$(card $DX)" "('D3', True, True)"
api "$A" POST /lists/$D2/cards '{"title":"oben"}'
api "$A" POST /lists/$D2/cards '{"title":"Aufgabe"}'; DC1=$(echo "$BODY" | J "d['id']")
eq "Karte in normaler Liste: offen" "$(card $DC1 | cut -d, -f2)" " False"
api "$A" PATCH /cards/$DC1 "{\"listId\":\"$D3\",\"pos\":99999}"; eq "in Endliste gezogen: abgehakt" "$(card $DC1)" "('D3', True, False)"
eq "… mit Zeitpunkt" "$(doneat $DC1)" True
api "$A" PATCH /cards/$DC1 "{\"listId\":\"$D1\",\"pos\":99999}"; eq "herausgezogen: wieder offen" "$(card $DC1 | cut -d, -f1-2)" "('D1', False"
eq "… Zeitpunkt entfernt" "$(doneat $DC1)" False
api "$A" PATCH /cards/$DC1 "{\"listId\":\"$D2\",\"pos\":99999}"
api "$A" PATCH /cards/$DC1 '{"dueDone":true}'; eq "abgehakt: oben in die Endliste" "$(card $DC1)" "('D3', True, True)"
api "$A" GET /boards/$DB_; eq "… Herkunft gemerkt" "$(echo "$BODY" | J "[c['doneFrom'] for c in d['cards'] if c['id']=='$DC1'][0]=='$D2'")" True
api "$A" PATCH /cards/$DC1 '{"dueDone":false}'; eq "Häkchen entfernt: oben zurück in die Herkunftsliste" "$(card $DC1)" "('D2', False, True)"
api "$A" PATCH /cards/$DC1 '{"dueDone":false}'; eq "nochmals entfernen ändert nichts" "$(card $DC1)" "('D2', False, True)"
api "$A" POST /boards/$DB_/lists '{"name":"Zwischen"}'; DL=$(echo "$BODY" | J "d['id']")
api "$A" PATCH /cards/$DC1 "{\"listId\":\"$DL\",\"pos\":1}"; api "$A" PATCH /cards/$DC1 '{"dueDone":true}'
api "$A" DELETE /lists/$DL; api "$A" PATCH /cards/$DC1 '{"dueDone":false}'; eq "Herkunftsliste gelöscht: in die erste normale Liste" "$(card $DC1 | cut -d, -f1-2)" "('D1', False"
api "$A" PATCH /lists/$D1 '{"done":true}'; eq "Liste als Endliste markieren" "$CODE" 204
eq "… ihre Karten sind abgehakt" "$(card $DC1 | cut -d, -f1-2)" "('D1', True"
eq "… mit Zeitpunkt" "$(doneat $DC1)" True
api "$A" PATCH /cards/$DC1 "{\"listId\":\"$D3\",\"pos\":1}"; eq "Wechsel zwischen Endlisten: bleibt abgehakt" "$(card $DC1 | cut -d, -f1-2)" "('D3', True"
api "$A" PATCH /cards/$DC1 '{"dueDone":false}'; eq "… Rückweg zur ersten normalen Liste (Herkunft war schon erledigt)" "$(card $DC1 | cut -d, -f1-2)" "('D2', False"
api "$A" PATCH /lists/$D1 '{"done":false}'; api "$A" PATCH /lists/$D3 '{"done":false}'
eq "Ausschalten lässt die Häkchen stehen" "$(card $DX | cut -d, -f2)" " True"
api "$A" PATCH /cards/$DC1 '{"dueDone":true}'; eq "ohne Endliste: Häkchen frei, Karte bleibt" "$(card $DC1 | cut -d, -f1-2)" "('D2', True"
api "$A" PATCH /lists/$D3 '{"done":true}'
api "$A" PATCH /cards/$DC1 "{\"listId\":\"$D2\",\"pos\":-5}"; eq "Umsortieren in derselben Liste ändert das Häkchen nicht" "$(card $DC1 | cut -d, -f1-2)" "('D2', True"
api "$A" PATCH /boards/$DB_ '{"listsLocked":true}'; api "$A" PATCH /lists/$D2 '{"done":true}'; eq "gesperrte Listen: Schalter -> 403" "$CODE" 403
api "$A" PATCH /cards/$DC1 '{"dueDone":false}'; eq "… Abhaken/Verschieben von Karten geht trotzdem" "$(card $DC1 | cut -d, -f2)" " False"
api "$A" PATCH /boards/$DB_ '{"listsLocked":false}'
api "$Bo" PATCH /lists/$D2 '{"done":true}'; eq "fremde Person: Schalter -> 404" "$CODE" 404
api "$A" PATCH /lists/$D2 '{"done":"ja"}'; eq "ungültiger Wert -> 400" "$CODE" 400
tool "$K1" get_board "{\"boardId\":\"$DB_\"}"; eq "MCP get_board: Endliste und erledigte Karte" "$(echo "$TXT" | J "[l.get('done',False) for l in d['lists']], d['lists'][2]['cards'][0].get('done')")" "[False, False, True] True"
tool "$K1" update_card "{\"cardId\":\"$DC1\",\"dueDone\":true}"; eq "MCP update_card dueDone: verschiebt in die Endliste" "$(card $DC1)" "('D3', True, True)"
tool "$K1" move_card "{\"cardId\":\"$DC1\",\"listId\":\"$D1\"}"; eq "MCP move_card heraus: offen" "$(card $DC1 | cut -d, -f1-2)" "('D1', False"
tool "$K1" get_card "{\"cardId\":\"$DC1\"}"; eq "MCP get_card: doneAt" "$(echo "$TXT" | J "'doneAt' in d")" True

echo "== Papierkorb: Löschen, unsichtbar überall, Wiederherstellen, endgültig löschen, Listen"
api "$A" POST /boards "{\"name\":\"Papierkorb\",\"projectId\":\"$PRJ\"}"; PB=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$PB; P1=$(echo "$BODY" | J "d['lists'][0]['id']"); P2=$(echo "$BODY" | J "d['lists'][1]['id']"); P3=$(echo "$BODY" | J "d['lists'][2]['id']")
api "$A" POST /boards/$PB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"
api "$A" POST /boards/$PB/labels '{"name":"Wichtig","color":"#ef4444"}'; PLB=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$P1/cards '{"title":"Altpapier Zebrafink"}'; T1=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$P1/cards '{"title":"Bleibt"}'
api "$A" PUT /cards/$T1/labels/$PLB; api "$A" POST /cards/$T1/checklists '{"title":"CL"}'
api "$A" GET /cards/$T1; PCL=$(echo "$BODY" | J "d['checklists'][0]['id']"); api "$A" POST /checklists/$PCL/items '{"text":"Punkt"}'
api "$A" GET /cards/$T1; PIT=$(echo "$BODY" | J "d['checklists'][0]['items'][0]['id']")
echo "Papier" > $T/pk.txt
PAT=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/pk.txt;type=text/plain" $B/api/cards/$T1/attachments | J "d['id']")
api "$A" POST /cards/$T1/timer/start
api "$Bo" DELETE /cards/$T1; eq "Bearbeiter löscht eine Karte -> 204" "$CODE" 204
api "$A" GET /boards/$PB; eq "… nicht mehr im Board" "$(echo "$BODY" | J "[c['title'] for c in d['cards']]")" "['Bleibt']"
eq "… Label zählt sie nicht mehr" "$(echo "$BODY" | J "d['labels'][0]['uses']")" 0
eq "… laufender Timer darauf beendet" "$(psql_ "SELECT count(*) FROM time_entries WHERE card_id='$T1' AND ended_at IS NULL")" 0
api "$A" GET /cards/$T1; eq "… Karte öffnen -> 404" "$CODE" 404
api "$A" GET "/search?q=Zebrafink"; eq "… Suche findet sie nicht" "$(echo "$BODY" | J "len(d)")" 0
api "$A" GET "/share/cards?q=Zebrafink"; eq "… Teilen (Kurzbefehl) findet sie nicht" "$BODY" "{}"
api "$A" GET /boards/$PB/details; eq "… nicht in den Details (offline)" "$(echo "$BODY" | J "[x['card']['title'] for x in d]")" "['Bleibt']"
eq "… Anhang-Download -> 404" "$(code -b "$A" $B/api/attachments/$PAT/download)" 404
r404() { api "$A" "$1" "$2" "$3"; [ "$CODE" = 404 ] || echo "$1 $2 -> $CODE"; }
OUT=$( r404 PATCH /cards/$T1 '{"title":"x"}'; r404 POST /cards/$T1/text '{"text":"x"}'; r404 POST /cards/$T1/checklists '{"title":"x"}'
  r404 POST /checklists/$PCL/items '{"text":"x"}'; r404 PATCH /items/$PIT '{"done":true}'; r404 DELETE /items/$PIT; r404 DELETE /checklists/$PCL
  r404 PUT /cards/$T1/labels/$PLB; r404 DELETE /cards/$T1/labels/$PLB; r404 PUT /cards/$T1/members/$ALICE; r404 DELETE /cards/$T1/members/$ALICE
  r404 POST /cards/$T1/timer/start; r404 POST /cards/$T1/timer/stop; r404 POST /cards/$T1/time-entries '{"startedAt":"2026-01-01T10:00:00Z","endedAt":"2026-01-01T11:00:00Z"}'
  r404 DELETE /attachments/$PAT; r404 GET /attachments/$PAT/preview; r404 GET /attachments/$PAT/thumb; r404 DELETE /cards/$T1 )
eq "… alle Routen an der Karte und ihren Teilen -> 404" "$OUT" ""
PTE=$(psql_ "SELECT id FROM time_entries WHERE card_id='$T1' LIMIT 1")
api "$A" PATCH /time-entries/$PTE '{"startedAt":"2026-01-01T10:00:00Z"}'; eq "… Zeiteintrag ändern -> 404" "$CODE" 404
api "$A" DELETE /time-entries/$PTE; eq "… Zeiteintrag löschen -> 404" "$CODE" 404
api "$Bo" GET /boards/$PB/trash; eq "Bearbeiter sieht den Papierkorb" "$(echo "$BODY" | J "(d['days'], d['total'], d['cards'][0]['title'], d['cards'][0]['list'], d['cards'][0]['deletedBy'], d['cards'][0]['atts'], d['cards'][0]['chkTotal'], d['cards'][0]['labelIds']=='$PLB'.split())")" "(30, 1, 'Altpapier Zebrafink', 'Zu erledigen', 'bob', 1, 1, True)"
eq "… mit Zeitpunkt der endgültigen Löschung (30 Tage)" "$(echo "$BODY" | J "__import__('datetime').datetime.fromisoformat(d['cards'][0]['purgeAt'].replace('Z','+00:00')) - __import__('datetime').datetime.fromisoformat(d['cards'][0]['deletedAt'].replace('Z','+00:00'))")" "30 days, 0:00:00"
api "$Bo" DELETE /trash/$T1; eq "Bearbeiter: endgültig löschen -> 403" "$CODE" 403
api "$Bo" DELETE /boards/$PB/trash; eq "Bearbeiter: Papierkorb leeren -> 403" "$CODE" 403
api "$A" PATCH /boards/$PB/members/$BOB '{"role":"viewer"}'
api "$Bo" GET /boards/$PB/trash; eq "Betrachter: Papierkorb -> 403" "$CODE" 403
api "$Bo" POST /cards/$T1/restore; eq "Betrachter: wiederherstellen -> 404" "$CODE" 404
api "$A" PATCH /boards/$PB/members/$BOB '{"role":"editor"}'
kapi "$K1" GET /boards/$PB/trash; eq "API-Schlüssel (ohne Löschfreigabe): Papierkorb sehen -> 200" "$CODE:$(echo "$BODY" | J "d['total']")" "200:1"
kapi "$K2" DELETE /trash/$T1; eq "API-Schlüssel: endgültig löschen gesperrt -> 403" "$CODE" 403
kapi "$K2" DELETE /boards/$PB/trash; eq "API-Schlüssel: Papierkorb leeren gesperrt -> 403" "$CODE" 403
kapi "$K1" GET /boards/$BID2/trash; eq "API-Schlüssel: Papierkorb außerhalb des Projekts -> 404" "$CODE" 404
api "$Bo" POST /cards/$T1/restore; eq "Bearbeiter stellt wieder her" "$(echo "$BODY" | J "(d['list'], d['moved'])")" "('Zu erledigen', False)"
api "$A" GET /boards/$PB; eq "… oben in der alten Liste, mit Label, Checkliste und Anhang" "$(echo "$BODY" | J "(lambda c: (c['title'], c['labelIds']=='$PLB'.split(), c['chkTotal'], c['atts']))(min((c for c in d['cards'] if c['listId']=='$P1'), key=lambda c: c['pos']))")" "('Altpapier Zebrafink', True, 1, 1)"
api "$Bo" POST /cards/$T1/restore; eq "… zweimal wiederherstellen -> 404" "$CODE" 404
api "$Bo" GET /boards/$PB/trash; eq "… Papierkorb wieder leer" "$(echo "$BODY" | J "d['total']")" 0
api "$Bo" DELETE /cards/$T1; api "$A" DELETE /trash/$T1; eq "Projektleitung löscht endgültig -> 204" "$CODE" 204
eq "… Karte und Anhang weg (Datenbank und Datei)" "$(psql_ "SELECT count(*) FROM cards WHERE id='$T1'")$(psql_ "SELECT count(*) FROM attachments WHERE id='$PAT'")$($DC exec -T pinak ls /data/uploads 2>/dev/null | grep -c "$PAT")" 000
api "$A" DELETE /trash/$T1; eq "… danach -> 404" "$CODE" 404
api "$Bo" POST /lists/$P2/cards '{"title":"In Liste 2 a"}'; T2=$(echo "$BODY" | J "d['id']")
api "$Bo" POST /lists/$P2/cards '{"title":"In Liste 2 b"}'; T3=$(echo "$BODY" | J "d['id']")
api "$A" DELETE /lists/$P2; eq "Liste löschen -> 204" "$CODE" 204
api "$A" GET /boards/$PB; eq "… Liste und Karten nicht mehr im Board" "$(echo "$BODY" | J "(len(d['lists']), sorted(c['title'] for c in d['cards']))")" "(2, ['Bleibt'])"
api "$A" GET /boards/$PB/trash; eq "… beide Karten im Papierkorb, Liste als gelöscht markiert, Ziel = erste Liste" "$(echo "$BODY" | J "(d['total'], [c['listGone'] for c in d['cards']], d['firstList'])")" "(2, [True, True], 'Zu erledigen')"
api "$A" GET /share/lists; eq "… Kurzbefehl kennt die Liste nicht mehr" "$(echo "$BODY" | J "'$P2' in d.values()")" False
api "$A" POST /lists/$P2/cards '{"title":"x"}'; eq "… Karte in gelöschter Liste anlegen -> 404" "$CODE" 404
api "$A" GET /boards/$PB; PK=$(echo "$BODY" | J "d['cards'][0]['id']")
api "$A" PATCH /cards/$PK "{\"listId\":\"$P2\",\"pos\":1}"; eq "… Karte in gelöschte Liste verschieben -> 400" "$CODE" 400
api "$A" PATCH /lists/$P2 '{"name":"x"}'; eq "… Liste umbenennen -> 404" "$CODE" 404
api "$Bo" POST /cards/$T2/restore; eq "Karte aus gelöschter Liste: in die erste Liste" "$(echo "$BODY" | J "(d['list'], d['moved'])")" "('Zu erledigen', True)"
eq "… die gelöschte Liste bleibt, solange noch eine Karte im Papierkorb auf sie zeigt" "$(psql_ "SELECT count(*) FROM lists WHERE id='$P2'")" 1
api "$Bo" POST /cards/$T3/restore; eq "… nach der letzten ist sie ganz weg" "$(psql_ "SELECT count(*) FROM lists WHERE id='$P2'")" 0
api "$A" POST /boards/$PB/lists '{"name":"Leer"}'; PL=$(echo "$BODY" | J "d['id']")
api "$A" DELETE /lists/$PL; eq "leere Liste löschen: gleich ganz weg" "$(psql_ "SELECT count(*) FROM lists WHERE id='$PL'")" 0
api "$A" PATCH /lists/$P1 '{"done":true}'
api "$A" POST /boards/$PB/lists '{"name":"Später"}'; PL=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$PL/cards '{"title":"Offen"}'; T4=$(echo "$BODY" | J "d['id']")
api "$A" DELETE /lists/$PL; api "$A" POST /cards/$T4/restore
api "$A" GET /boards/$PB; eq "Endliste als erste Liste: wiederhergestellte Karte ist dort erledigt" "$(echo "$BODY" | J "[(c['listId']=='$P1', c['dueDone']) for c in d['cards'] if c['id']=='$T4'][0]")" "(True, True)"
api "$A" PATCH /lists/$P1 '{"done":false}'
api "$A" DELETE /cards/$T4; api "$A" DELETE /lists/$P1; api "$A" DELETE /lists/$P3
api "$A" POST /cards/$T4/restore; eq "Board ohne Liste: wiederherstellen -> 409" "$CODE:$(echo "$BODY" | J "d['code']")" "409:no-list"
api "$A" DELETE /boards/$PB/trash; eq "Projektleitung leert den Papierkorb -> 204" "$CODE" 204
api "$A" GET /boards/$PB/trash; eq "… leer, gelöschte Listen ohne Karten entfernt" "$(echo "$BODY" | J "d['total']"):$(psql_ "SELECT count(*) FROM lists WHERE board_id='$PB'")" "0:0"
api "$Bo" GET /boards/$BID/trash; eq "fremdes Board: Papierkorb -> 404" "$CODE" 404
api "$A" POST /lists/$LID/cards '{"title":"Per MCP gelöscht"}'; TM=$(echo "$BODY" | J "d['id']")
tool "$K2" delete_card "{\"cardId\":\"$TM\"}"; api "$A" GET /boards/$BID/trash; eq "MCP delete_card: in den Papierkorb" "$(echo "$BODY" | J "'Per MCP gelöscht' in [c['title'] for c in d['cards']]")" True
tool "$K2" get_card "{\"cardId\":\"$TM\"}"; eq "… get_card danach: Werkzeugfehler" "$ERR" True
tool "$K1" list_trash "{\"boardId\":\"$BID\"}"; eq "MCP list_trash (auch ohne Löschfreigabe)" "$ERR:$(echo "$TXT" | J "[(c['title'], c['list'], c['deletedBy'], 'purgeAt' in c) for c in d['cards'] if c['id']=='$TM']")" "False:[('Per MCP gelöscht', 'Zu erledigen', 'alice', True)]"
tool "$K1" list_trash "{\"boardId\":\"$BID2\"}"; eq "… außerhalb des Projekts: Werkzeugfehler" "$ERR" True
tool "$K1" restore_card "{\"cardId\":\"$TM\"}"; eq "MCP restore_card" "$ERR:$(echo "$TXT" | J "(d['list'], d['moved'])")" "False:('Zu erledigen', False)"
eq "… Verlauf: wiederhergestellt mit Schlüssel" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$TM' AND kind='restored' AND key_id IS NOT NULL")" 1
tool "$K1" get_card "{\"cardId\":\"$TM\"}"; eq "… get_card wieder möglich" "$ERR" False
tool "$K1" restore_card "{\"cardId\":\"$TM\"}"; eq "… zweimal wiederherstellen: Werkzeugfehler" "$ERR" True
tool "$K2" delete_card "{\"cardId\":\"$TM\"}"
api "$A" DELETE /boards/$BID/trash

echo "== Archiv: archivieren, nur lesbar, unsichtbar im Board, Zurückholen, Liste archivieren (Projektleitung), Papierkorb, Suche, Rechte, MCP"
api "$A" POST /boards "{\"name\":\"Archiv\",\"projectId\":\"$PRJ\"}"; AB=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$AB; A1=$(echo "$BODY" | J "d['lists'][0]['id']"); A2=$(echo "$BODY" | J "d['lists'][1]['id']"); A3=$(echo "$BODY" | J "d['lists'][2]['id']")
api "$A" POST /boards/$AB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"
api "$A" POST /boards/$AB/labels '{"name":"Fertig","color":"#22c55e"}'; ALB=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$A1/cards '{"title":"Kranich Archivkarte"}'; R1=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$A1/cards '{"title":"Bleibt im Board"}'; R0=$(echo "$BODY" | J "d['id']")
api "$A" PUT /cards/$R1/labels/$ALB; api "$A" POST /cards/$R1/checklists '{"title":"CL"}'
api "$A" GET /cards/$R1; ACL=$(echo "$BODY" | J "d['checklists'][0]['id']"); api "$A" POST /checklists/$ACL/items '{"text":"Punkt"}'
api "$A" GET /cards/$R1; AIT=$(echo "$BODY" | J "d['checklists'][0]['items'][0]['id']")
echo "Archiv" > $T/ar.txt
AAT=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/ar.txt;type=text/plain" $B/api/cards/$R1/attachments | J "d['id']")
api "$A" POST /cards/$R1/comments '{"body":"Notiz zum Kranich"}'; ACM=$(psql_ "SELECT id FROM comments WHERE card_id='$R1' LIMIT 1")
api "$A" POST /cards/$R1/time-entries '{"startedAt":"2025-03-03T09:00:00Z","endedAt":"2025-03-03T10:00:00Z"}'; ATE=$(psql_ "SELECT id FROM time_entries WHERE card_id='$R1' LIMIT 1")
api "$Bo" POST /cards/$R1/timer/start
ET1=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$AB | grep -i '^etag' | tr -d '\r')
api "$Bo" POST /cards/$R1/archive; eq "Bearbeiter archiviert eine Karte -> 204" "$CODE" 204
ET2=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$AB | grep -i '^etag' | tr -d '\r')
[ "$ET1" != "$ET2" ] && ok "… ETag des Boards ändert sich" || ko "… ETag des Boards ändert sich ($ET1)"
api "$Bo" POST /cards/$R1/archive; eq "… zweimal archivieren: harmlos (204)" "$CODE" 204
api "$A" GET /boards/$AB; eq "… nicht mehr im Board, Zahl im Board und an der Liste" "$(echo "$BODY" | J "([c['title'] for c in d['cards']], d['archived'], d['lists'][0]['archived'], d['lists'][1]['archived'])")" "(['Bleibt im Board'], 1, 1, 0)"
eq "… Label zählt sie weiter, davon 1 im Archiv" "$(echo "$BODY" | J "(d['labels'][0]['uses'], d['labels'][0]['archived'])")" "(1, 1)"
eq "… laufender Timer darauf beendet" "$(psql_ "SELECT count(*) FROM time_entries WHERE card_id='$R1' AND ended_at IS NULL")" 0
api "$Bo" GET /cards/$R1; eq "… Karte öffnen: lesbar mit archivedAt und Person" "$CODE:$(echo "$BODY" | J "(bool(d['card']['archivedAt']), d['card']['archivedBy'], d['card']['archivedById']=='$BOB', d['labelIds']=='$ALB'.split(), len(d['comments']))")" "200:(True, 'bob', True, True, 1)"
api "$A" GET /cards/$R0; eq "… andere Karte ohne Archiv-Felder" "$(echo "$BODY" | J "'archivedAt' in d['card']")" False
eq "… Anhang laden geht" "$(code -b "$A" $B/api/attachments/$AAT/download)" 200
api "$A" GET /cards/$R1/history; eq "… Verlauf: archiviert (von bob, mit Liste)" "$(echo "$BODY" | J "[(e['name'], e['data']['list']) for e in d['events'] if e['kind']=='archived']")" "[('bob', 'Zu erledigen')]"
r409() { api "$Bo" "$1" "$2" "$3"; [ "$CODE:$(echo "$BODY" | J "d.get('code')" 2>/dev/null)" = 409:archived ] || echo "$1 $2 -> $CODE"; }
OUT=$( r409 PATCH /cards/$R1 '{"title":"x"}'; r409 PATCH /cards/$R1 '{"dueDone":true}'; r409 PATCH /cards/$R1 "{\"listId\":\"$A2\",\"pos\":1}"; r409 POST /cards/$R1/text '{"text":"x"}'
  r409 POST /cards/$R1/checklists '{"title":"x"}'; r409 POST /checklists/$ACL/items '{"text":"x"}'; r409 PATCH /items/$AIT '{"done":true}'; r409 DELETE /items/$AIT; r409 DELETE /checklists/$ACL
  r409 PUT /cards/$R1/labels/$ALB; r409 DELETE /cards/$R1/labels/$ALB; r409 PUT /cards/$R1/members/$BOB; r409 DELETE /cards/$R1/members/$BOB
  r409 POST /cards/$R1/timer/start; r409 POST /cards/$R1/time-entries '{"startedAt":"2025-03-04T09:00:00Z","endedAt":"2025-03-04T10:00:00Z"}'
  r409 DELETE /attachments/$AAT; r409 PATCH /attachments/$AAT '{"onCard":true}'; r409 POST /cards/$R1/comments '{"body":"neu"}' )
eq "… alle ändernden Routen an der Karte und ihren Teilen -> 409 archived" "$OUT" ""
eq "… Anhang hochladen -> 409" "$(code -b "$Bo" -H 'x-requested-with: pinak' -F "file=@$T/ar.txt;type=text/plain" $B/api/cards/$R1/attachments)" 409
api "$A" PATCH /comments/$ACM '{"body":"geändert"}'; eq "… Kommentar ändern -> 409" "$CODE" 409
api "$A" DELETE /comments/$ACM; eq "… Kommentar löschen -> 409" "$CODE" 409
api "$A" PATCH /time-entries/$ATE '{"startedAt":"2025-03-03T08:00:00Z"}'; eq "… Zeiteintrag ändern -> 409" "$CODE" 409
api "$A" DELETE /time-entries/$ATE; eq "… Zeiteintrag löschen -> 409" "$CODE" 409
api "$Bo" POST /cards/$R1/timer/stop; eq "… Timer stoppen bleibt erlaubt" "$CODE" 204
api "$Bo" PUT /cards/$R1/watch '{"on":true}'; eq "… Beobachten bleibt erlaubt" "$CODE" 204
eq "… Verlauf: nach dem Archivieren nichts weiter geschrieben" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$R1' AND at > (SELECT max(at) FROM card_events WHERE card_id='$R1' AND kind='archived')")" 0
api "$A" GET "/search?q=Kranich"; eq "Suche findet sie mit Kennzeichen" "$(echo "$BODY" | J "[(h['title'], h.get('archived')) for h in d]")" "[('Kranich Archivkarte', True)]"
api "$A" GET "/search?q=Kranich&archived=exclude"; eq "… archived=exclude: nicht" "$(echo "$BODY" | J "len(d)")" 0
api "$A" GET "/search?q=Kranich&boardId=$AB&archived=only"; eq "… archived=only: die archivierte" "$(echo "$BODY" | J "len(d)")" 1
api "$A" GET "/search?q=Bleibt&boardId=$AB&archived=only"; eq "… archived=only: Karten im Board nicht" "$(echo "$BODY" | J "len(d)")" 0
api "$A" GET "/search?q=Notiz+Kranich"; eq "… auch über den Kommentar" "$(echo "$BODY" | J "[(h['title'], h.get('inComment'), h.get('archived')) for h in d]")" "[('Kranich Archivkarte', True, True)]"
api "$A" GET "/share/cards?q=Kranich"; eq "… Teilen (Kurzbefehl) findet sie nicht" "$BODY" "{}"
api "$A" GET /boards/$AB/details; eq "… nicht in den Details (offline)" "$(echo "$BODY" | J "[x['card']['title'] for x in d]")" "['Bleibt im Board']"
api "$A" GET "/time/report?scope=me&from=2025-03-01T00:00:00Z&to=2025-03-31T00:00:00Z&tz=Europe/Vienna"; eq "… Zeitauswertung zählt sie mit, mit Kennzeichen" "$(echo "$BODY" | J "[(c['title'], c['archived']) for c in d['cards'] if c['id']=='$R1']"):$(echo "$BODY" | J "sum(f['s'] for f in d['facts'] if f['c']=='$R1')")" "[('Kranich Archivkarte', True)]:3600"
api "$Bo" GET /boards/$AB/archive; eq "Archiv des Boards (Bearbeiter)" "$(echo "$BODY" | J "(d['total'], d['more'], [(c['title'], c['list'], c['archivedBy'], c['listGone'], c['labelIds']=='$ALB'.split()) for c in d['cards']], [l['n'] for l in d['lists']], d['lastBatch'])")" "(1, False, [('Kranich Archivkarte', 'Zu erledigen', 'bob', False, True)], [1], None)"
api "$Bo" GET "/boards/$AB/archive?q=kranich"; eq "… Suche im Archiv" "$(echo "$BODY" | J "d['total']")" 1
api "$Bo" GET "/boards/$AB/archive?q=gibtsnicht"; eq "… Suche ohne Treffer" "$(echo "$BODY" | J "(d['total'], d['cards'])")" "(0, [])"
api "$Bo" GET "/boards/$AB/archive?list=$A2"; eq "… Filter nach Liste" "$(echo "$BODY" | J "d['total']")" 0
api "$A" PATCH /boards/$AB/members/$BOB '{"role":"viewer"}'
api "$Bo" GET /boards/$AB/archive; eq "Betrachter sieht das Archiv" "$CODE:$(echo "$BODY" | J "d['total']")" "200:1"
api "$Bo" POST /cards/$R1/unarchive; eq "… Betrachter: zurückholen -> 404" "$CODE" 404
api "$Bo" POST /cards/$R0/archive; eq "… Betrachter: archivieren -> 404" "$CODE" 404
api "$A" PATCH /boards/$AB/members/$BOB '{"role":"editor"}'
kapi "$K1" POST /cards/$R1/unarchive; eq "API-Schlüssel (ohne Löschfreigabe): zurückholen -> 200" "$CODE" 200
kapi "$K1" POST /cards/$R1/archive; eq "API-Schlüssel (ohne Löschfreigabe): archivieren -> 204" "$CODE" 204
kapi "$K1" GET /boards/$AB/archive; eq "API-Schlüssel: Archiv-Liste gesperrt -> 403" "$CODE" 403
kapi "$K1" POST /lists/$A1/archive; eq "API-Schlüssel: Liste archivieren gesperrt -> 403" "$CODE" 403
api "$A" POST /boards/$BID2/lists '{"name":"Draußen"}'; XL=$(echo "$BODY" | J "d['id']"); api "$A" POST /lists/$XL/cards '{"title":"Draußen"}'; XC=$(echo "$BODY" | J "d['id']")
kapi "$K1" POST /cards/$XC/archive; eq "API-Schlüssel: Karte außerhalb des Projekts -> 404" "$CODE" 404
api "$Bo" POST /cards/$R1/unarchive '{}'; eq "Bearbeiter holt zurück" "$CODE:$(echo "$BODY" | J "(d['list'], d['moved'])")" "200:('Zu erledigen', False)"
api "$A" GET /boards/$AB; eq "… oben in der alten Liste, mit Label, Checkliste und Anhang; Archiv leer" "$(echo "$BODY" | J "(lambda c: (c['title'], c['labelIds']=='$ALB'.split(), c['chkTotal'], c['atts'], d['archived']))(min((c for c in d['cards'] if c['listId']=='$A1'), key=lambda c: c['pos']))")" "('Kranich Archivkarte', True, 1, 1, 0)"
api "$Bo" POST /cards/$R1/unarchive; eq "… zweimal zurückholen -> 404 not-archived" "$CODE:$(echo "$BODY" | J "d['code']")" "404:not-archived"
api "$A" PATCH /cards/$R1 '{"title":"Kranich wieder da"}'; eq "… danach wieder änderbar" "$CODE" 204
eq "Verlauf: je Route genau ein Eintrag (archiviert 2, zurückgeholt 2, zwei davon über den Schlüssel)" "$(psql_ "SELECT sum((kind='archived')::int) || ':' || sum((kind='unarchived')::int) || ':' || sum((key_id IS NOT NULL)::int) FROM card_events WHERE card_id='$R1' AND kind IN ('archived','unarchived')")" "2:2:2"
PB0=$(psql_ "SELECT pos FROM cards WHERE id='$R0'")
api "$Bo" POST /cards/$R0/archive; api "$Bo" POST /cards/$R0/unarchive '{"keepPos":true}'; eq "keepPos (Rückgängig): alte Position bleibt" "$(psql_ "SELECT pos FROM cards WHERE id='$R0'")" "$PB0"
api "$Bo" POST /cards/$R0/archive; api "$Bo" DELETE /cards/$R0; eq "archivierte Karte löschen -> 204" "$CODE" 204
api "$Bo" GET /boards/$AB/trash; eq "… im Papierkorb mit Herkunft Archiv" "$(echo "$BODY" | J "[(c['title'], c['fromArchive']) for c in d['cards']]")" "[('Bleibt im Board', True)]"
api "$Bo" GET /boards/$AB/archive; eq "… nicht mehr im Archiv" "$(echo "$BODY" | J "d['total']")" 0
api "$Bo" POST /cards/$R0/restore; eq "… wiederherstellen: zurück ins Archiv" "$(echo "$BODY" | J "(d['archived'], d['list'])")" "(True, 'Zu erledigen')"
api "$A" GET /boards/$AB; eq "… nicht im Board, Archiv zählt sie" "$(echo "$BODY" | J "('Bleibt im Board' in [c['title'] for c in d['cards']], d['archived'])")" "(False, 1)"
api "$Bo" POST /cards/$R0/unarchive; api "$Bo" POST /cards/$R0/restore; eq "… zurückholen geht danach" "$(psql_ "SELECT archived_at IS NULL AND deleted_at IS NULL FROM cards WHERE id='$R0'")" t
for i in 1 2 3; do api "$A" POST /lists/$A2/cards "{\"title\":\"Massen $i\"}"; done
api "$Bo" POST /lists/$A2/archive; eq "Bearbeiter: alle Karten einer Liste archivieren -> 403" "$CODE:$(echo "$BODY" | J "d['code']")" "403:archive-list-lead-only"
api "$A" POST /lists/$A2/archive; BAT=$(echo "$BODY" | J "d['batch']"); eq "Projektleitung archiviert die Liste" "$(echo "$BODY" | J "d['n']")" 3
api "$A" GET /boards/$AB; eq "… Liste leer, Zahl an der Liste" "$(echo "$BODY" | J "(len([c for c in d['cards'] if c['listId']=='$A2']), d['lists'][1]['archived'])")" "(0, 3)"
eq "… Verlauf: je Karte ein Eintrag (Liste)" "$(psql_ "SELECT count(*) FROM card_events e JOIN cards c ON c.id=e.card_id WHERE c.list_id='$A2' AND e.kind='archived' AND e.cause='list'")" 3
api "$A" POST /lists/$A2/archive; eq "… leere Liste noch einmal: nichts (batch null)" "$(echo "$BODY" | J "(d['batch'], d['n'])")" "(None, 0)"
api "$A" GET /boards/$AB/archive; eq "… letzte Massenaktion für die Projektleitung" "$(echo "$BODY" | J "(d['lastBatch']['batch']=='$BAT', d['lastBatch']['n'], d['lastBatch']['list'], d['lastBatch']['by'])")" "(True, 3, 'In Arbeit', 'alice')"
api "$Bo" GET /boards/$AB/archive; eq "… Bearbeiter sieht sie nicht" "$(echo "$BODY" | J "d['lastBatch']")" None
M1=$(psql_ "SELECT id FROM cards WHERE archived_batch='$BAT' ORDER BY pos LIMIT 1")
api "$Bo" POST /cards/$M1/unarchive; api "$A" GET /boards/$AB/archive; eq "… einzeln zurückgeholt zählt nicht mehr mit" "$(echo "$BODY" | J "d['lastBatch']['n']")" 2
api "$Bo" POST /boards/$AB/unarchive "{\"batch\":\"$BAT\"}"; eq "… Bearbeiter: alle zurückholen -> 403" "$CODE" 403
PM=$(psql_ "SELECT string_agg(pos::text, ',' ORDER BY pos) FROM cards WHERE archived_batch='$BAT'")
api "$A" POST /boards/$AB/unarchive "{\"batch\":\"$BAT\"}"; eq "Projektleitung holt alle zurück" "$(echo "$BODY" | J "(d['n'], d['list'], d['moved'])")" "(2, 'In Arbeit', 0)"
eq "… an ihre alten Positionen" "$(psql_ "SELECT string_agg(pos::text, ',' ORDER BY pos) FROM cards WHERE list_id='$A2' AND id<>'$M1'")" "$PM"
api "$A" POST /boards/$AB/unarchive "{\"batch\":\"$BAT\"}"; eq "… zweimal -> 404" "$CODE" 404
api "$A" POST /lists/$A2/archive; BAT2=$(echo "$BODY" | J "d['batch']")
api "$A" POST /lists/$A2/cards '{"title":"Nicht archiviert"}'
api "$A" DELETE /lists/$A2; api "$A" GET /boards/$AB/trash; eq "Liste löschen: nur Karten im Board in den Papierkorb" "$(echo "$BODY" | J "[c['title'] for c in d['cards']]")" "['Nicht archiviert']"
api "$A" GET /boards/$AB/archive; eq "… archivierte bleiben im Archiv (Liste gelöscht)" "$(echo "$BODY" | J "(d['total'], set(c['listGone'] for c in d['cards']))")" "(3, {True})"
eq "… die Liste bleibt unsichtbar bestehen" "$(psql_ "SELECT count(*) FROM lists WHERE id='$A2' AND deleted_at IS NOT NULL")" 1
api "$A" DELETE /boards/$AB/trash
api "$A" POST /boards/$AB/unarchive "{\"batch\":\"$BAT2\"}"; eq "… alle zurückholen: oben in die erste Liste" "$(echo "$BODY" | J "(d['n'], d['list'], d['moved'])")" "(3, 'Zu erledigen', 3)"
eq "… die gelöschte Liste ist danach ganz weg" "$(psql_ "SELECT count(*) FROM lists WHERE id='$A2'")" 0
api "$A" POST /lists/$A3/cards '{"title":"Offen archiviert"}'; R3=$(echo "$BODY" | J "d['id']"); api "$A" POST /cards/$R3/archive
api "$A" PATCH /lists/$A3 '{"done":true}'; eq "Endliste einschalten: archivierte Karte bleibt offen" "$(psql_ "SELECT due_done FROM cards WHERE id='$R3'")" f
api "$A" DELETE /lists/$A3; api "$A" POST /cards/$R3/unarchive; eq "Zurückholen aus gelöschter Liste: erste Liste" "$(echo "$BODY" | J "(d['list'], d['moved'])")" "('Zu erledigen', True)"
api "$A" POST /lists/$A1/cards '{"title":"MCP-Archiv Pelikan"}'; RM=$(echo "$BODY" | J "d['id']")
tool "$K1" archive_card "{\"cardId\":\"$RM\"}"; eq "MCP archive_card (ohne Löschfreigabe)" "$ERR" False
tool "$K1" get_board "{\"boardId\":\"$AB\"}"; eq "… get_board ohne die Karte, Zahl an der Liste" "$(echo "$TXT" | J "('MCP-Archiv Pelikan' in [c['title'] for l in d['lists'] for c in l['cards']], d['lists'][0].get('archived'))")" "(False, 1)"
tool "$K1" get_card "{\"cardId\":\"$RM\"}"; eq "… get_card mit archivedAt" "$ERR:$(echo "$TXT" | J "bool(d.get('archivedAt'))")" "False:True"
tool "$K1" update_card "{\"cardId\":\"$RM\",\"title\":\"x\"}"; eq "… update_card: Werkzeugfehler mit Hinweis" "$ERR:$(echo "$TXT" | grep -c 'zurückholen')" "True:1"
tool "$K1" search_cards "{\"query\":\"Pelikan\",\"archived\":\"only\"}"; eq "… search_cards archived only" "$(echo "$TXT" | J "[(h['title'], h.get('archived')) for h in d['hits']]")" "[('MCP-Archiv Pelikan', True)]"
tool "$K1" unarchive_card "{\"cardId\":\"$RM\"}"; eq "MCP unarchive_card" "$ERR:$(echo "$TXT" | J "(d['list'], d['moved'])")" "False:('Zu erledigen', False)"
api "$A" DELETE /boards/$AB

echo "== Automatisch archivieren: Einstellung je Board, Vorschau-Zahl, Lauf beim Einschalten und beim Start, Frist nach dem Zurückholen"
api "$A" POST /boards "{\"name\":\"Auto-Archiv\",\"projectId\":\"$PRJ\"}"; AU=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$AU; AUL=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$A" POST /boards/$AU/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"
api "$A" POST /boards "{\"name\":\"Auto-Archiv aus\",\"projectId\":\"$PRJ\"}"; AU2=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$AU2; AU2L=$(echo "$BODY" | J "d['lists'][0]['id']")
mk() { api "$A" POST /lists/$1/cards "{\"title\":\"$2\"}"; echo "$BODY" | J "d['id']"; }
U1=$(mk $AUL "Alt erledigt"); U2=$(mk $AUL "Frisch erledigt"); U3=$(mk $AUL "Offen alt"); U4=$(mk $AUL "Alt, zurückgeholt"); U5=$(mk $AUL "Ohne Zeitpunkt"); U6=$(mk $AU2L "Anderes Board alt")
psql_ "UPDATE cards SET due_done=true, done_at=now()-interval '40 days' WHERE id IN ('$U1','$U4','$U6'); UPDATE cards SET due_done=true, done_at=now()-interval '5 days' WHERE id='$U2';
  UPDATE cards SET created_at=now()-interval '60 days' WHERE id='$U3'; UPDATE cards SET returned_at=now()-interval '2 days' WHERE id='$U4'; UPDATE cards SET due_done=true, done_at=NULL WHERE id='$U5'" >/dev/null
api "$A" POST /cards/$U1/timer/start
api "$Bo" PATCH /boards/$AU '{"archiveDays":30}'; eq "Bearbeiter: Automatik einstellen -> 404" "$CODE" 404
api "$A" PATCH /boards/$AU '{"archiveDays":15}'; eq "… nur 7/14/30/90 Tage -> 400" "$CODE" 400
api "$Bo" GET "/boards/$AU/archive/preview?days=30"; eq "Bearbeiter: Vorschau-Zahl -> 403" "$CODE" 403
api "$A" GET "/boards/$AU/archive/preview?days=30"; eq "Vorschau: eine Karte käme ins Archiv, eine ohne Zeitpunkt bleibt" "$(echo "$BODY" | J "(d['n'], d['noDate'])")" "(1, 1)"
api "$A" GET "/boards/$AU/archive/preview?days=3"; eq "… nicht erlaubte Tage -> 400" "$CODE" 400
api "$A" PATCH /boards/$AU '{"archiveDays":30}'; eq "Projektleitung schaltet ein (30 Tage)" "$CODE" 204
for i in $(seq 1 50); do [ "$(psql_ "SELECT archived_at IS NOT NULL FROM cards WHERE id='$U1'")" = t ] && break; sleep 0.1; done
eq "… gleich archiviert: nur die alte erledigte Karte, automatisch, ohne Person" "$(psql_ "SELECT string_agg(title || ':' || (archived_at IS NOT NULL)::text || ':' || archived_auto::text || ':' || (archived_by IS NULL)::text, ',' ORDER BY title) FROM cards WHERE id IN ('$U1','$U2','$U3','$U4','$U5','$U6')")" "Alt erledigt:true:true:true,Alt, zurückgeholt:false:false:true,Anderes Board alt:false:false:true,Frisch erledigt:false:false:true,Offen alt:false:false:true,Ohne Zeitpunkt:false:false:true"
eq "… laufender Timer darauf beendet" "$(psql_ "SELECT count(*) FROM time_entries WHERE card_id='$U1' AND ended_at IS NULL")" 0
eq "… Verlauf: automatisch, ohne Person, mit Frist" "$(psql_ "SELECT count(*) || ':' || max(cause) || ':' || bool_and(user_id IS NULL) || ':' || max(data->>'days') FROM card_events WHERE card_id='$U1' AND kind='archived'")" "1:auto:true:30"
eq "… keine Benachrichtigung" "$(psql_ "SELECT count(*) FROM notifications WHERE card_id='$U1' AND at > now() - interval '1 minute'")" 0
api "$A" GET /boards/$AU; eq "Board-Antwort: archiveDays" "$(echo "$BODY" | J "d['board']['archiveDays']")" 30
api "$Bo" GET /cards/$U1; eq "Karte: archivedAuto" "$(echo "$BODY" | J "(d['card']['archivedAuto'], d['card'].get('archivedBy'))")" "(True, None)"
api "$Bo" GET /boards/$AU/archive; eq "Archiv: archivedAuto" "$(echo "$BODY" | J "[(c['title'], c['archivedAuto']) for c in d['cards']]")" "[('Alt erledigt', True)]"
api "$Bo" POST /cards/$U1/unarchive; api "$A" PATCH /boards/$AU '{"archiveDays":30}'; sleep 1
eq "Zurückgeholt: bleibt trotz Automatik im Board (Frist zählt neu)" "$(psql_ "SELECT archived_at IS NULL AND archived_auto = false AND returned_at IS NOT NULL FROM cards WHERE id='$U1'")" t
psql_ "UPDATE cards SET returned_at=now()-interval '31 days' WHERE id='$U1'" >/dev/null
api "$A" PATCH /boards/$AU '{"archiveDays":30}'; for i in $(seq 1 50); do [ "$(psql_ "SELECT archived_at IS NOT NULL FROM cards WHERE id='$U1'")" = t ] && break; sleep 0.1; done
eq "… nach Ablauf der neuen Frist wieder archiviert" "$(psql_ "SELECT archived_at IS NOT NULL FROM cards WHERE id='$U1'")" t
api "$A" PATCH /boards/$AU '{"archiveDays":null}'; api "$A" GET /boards/$AU; eq "Ausschalten" "$(echo "$BODY" | J "d['board']['archiveDays']")" None
# „Bald fällig“ je Board in Stunden: Standard DUE_SOON_HOURS (48), nur die Projektleitung ändert, 0–720 Stunden, null = zurück zum Standard
eq "Bald fällig: ohne eigenen Wert Standard 48 Stunden" "$(echo "$BODY" | J "(d['board']['dueSoonHours'], d['dueSoon'])")" "(None, {'hours': 48, 'standard': 48})"
api "$Bo" PATCH /boards/$AU '{"dueSoonHours":12}'; eq "… Bearbeiter -> 404" "$CODE" 404
api "$A" PATCH /boards/$AU '{"dueSoonHours":721}'; eq "… 721 Stunden -> 400" "$CODE" 400
api "$A" PATCH /boards/$AU '{"dueSoonHours":1.5}'; eq "… keine ganze Zahl -> 400" "$CODE" 400
api "$A" PATCH /boards/$AU '{"dueSoonHours":720}'; eq "… 720 Stunden erlaubt" "$CODE" 204
api "$A" PATCH /boards/$AU '{"dueSoonHours":0}'; api "$Bo" GET /boards/$AU; eq "… 0 (nie gelb) gilt für alle im Board" "$(echo "$BODY" | J "(d['board']['dueSoonHours'], d['dueSoon'])")" "(0, {'hours': 0, 'standard': 48})"
api "$A" PATCH /boards/$AU '{"dueSoonHours":null}'; api "$Bo" GET /boards/$AU; eq "… null = wieder Standard" "$(echo "$BODY" | J "d['dueSoon']['hours']")" 48
psql_ "UPDATE cards SET done_at=now()-interval '40 days' WHERE id='$U2'; UPDATE boards SET archive_days=7 WHERE id='$AU'" >/dev/null
$DC restart pinak >/dev/null 2>&1; for i in $(seq 1 60); do [ "$(code $B/healthz)" = 200 ] && break; sleep 1; done
for i in $(seq 1 50); do [ "$(psql_ "SELECT archived_at IS NOT NULL FROM cards WHERE id='$U2'")" = t ] && break; sleep 0.2; done
eq "Lauf beim Start: Board mit Automatik archiviert, Board ohne nicht" "$(psql_ "SELECT string_agg(title || ':' || (archived_at IS NOT NULL)::text, ',' ORDER BY title) FROM cards WHERE id IN ('$U2','$U6')")" "Anderes Board alt:false,Frisch erledigt:true"
api "$A" DELETE /boards/$AU; api "$A" DELETE /boards/$AU2

echo "== Karte kopieren: Position, Teile, Endliste, Anhänge, Labels und Personen über Boards und Projekte, Rechte, Verlauf ohne Benachrichtigung"
CP_KO=$T/ko.jar; CP_KI=$T/ki.jar
login kora "$CP_KO" '' '["pinak-projektleiter"]'; api "$CP_KO" GET /me; CP_KORA=$(echo "$BODY" | J "d['id']")
login kim "$CP_KI"; api "$CP_KI" GET /me; CP_KIM=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Kopieren\",\"projectId\":\"$PRJ\"}"; CP_KB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"; api "$A" POST /boards/$CP_KB/members "{\"userId\":\"$CP_KIM\",\"role\":\"viewer\"}"
api "$A" GET /boards/$CP_KB; CP_KL1=$(echo "$BODY" | J "d['lists'][0]['id']"); CP_KL2=$(echo "$BODY" | J "d['lists'][1]['id']"); CP_KL3=$(echo "$BODY" | J "d['lists'][2]['id']")
api "$A" POST /boards/$CP_KB/labels '{"name":"Rot","color":"#ef4444"}'; CP_KLR=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KB/labels '{"name":"","color":"#123456"}'; CP_KLU=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KB/label-groups '{"name":"Typ"}'; CP_KGT=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KB/labels "{\"name\":\"A\",\"color\":\"#22c55e\",\"groupId\":\"$CP_KGT\"}"; CP_KLA=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KB/labels "{\"name\":\"B\",\"color\":\"#3b82f6\",\"groupId\":\"$CP_KGT\"}"; CP_KLB=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$CP_KL1/cards '{"title":"Vorlage"}'; CP_KV=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$CP_KL1/cards '{"title":"Danach"}'
api "$A" PATCH /cards/$CP_KV '{"description":"<p>Text <strong>fett</strong></p>","due":"2026-12-24T10:00:00.000Z"}'
for l in $CP_KLR $CP_KLU $CP_KLA $CP_KLB; do api "$A" PUT /cards/$CP_KV/labels/$l; done
for u in $ALICE $BOB $CP_KIM; do api "$A" PUT /cards/$CP_KV/members/$u; done
api "$A" POST /cards/$CP_KV/checklists '{"title":"Schritte"}'; CP_KK=$(psql_ "SELECT id FROM checklists WHERE card_id='$CP_KV'")
api "$A" POST /checklists/$CP_KK/items '{"text":"eins"}'; api "$A" POST /checklists/$CP_KK/items '{"text":"zwei"}'
psql_ "UPDATE checklist_items SET done=true WHERE checklist_id='$CP_KK' AND text='eins'" >/dev/null
api "$A" POST /cards/$CP_KV/comments '{"body":"Kommentar zur Vorlage"}'
api "$A" POST /cards/$CP_KV/time-entries '{"startedAt":"2025-03-03T09:00:00Z","endedAt":"2025-03-03T10:00:00Z"}'
api "$A" PUT /cards/$CP_KV/watch '{"on":true}'
printf 'Kopie-Inhalt' > $T/kv.txt
CP_KAT=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/kv.txt;type=text/plain" $B/api/cards/$CP_KV/attachments | J "d['id']")
CP_ALL='{"description":true,"checklists":true,"labels":true,"members":true,"due":true,"attachments":false}'
CP_NONE='{"description":false,"checklists":false,"labels":false,"members":false,"due":false,"attachments":false}'
CP_FILES='{"description":false,"checklists":false,"labels":false,"members":false,"due":false,"attachments":true}'
cp_() { api "$1" POST /cards/$2/copy "{\"title\":\"$3\",\"listId\":\"$4\",\"position\":\"${5:-top}\",\"parts\":${6:-$CP_ALL}${7:+,\"reopen\":$7}}"; }
order() { api "$A" GET /boards/$CP_KB; echo "$BODY" | J "','.join(c['title'] for c in sorted([c for c in d['cards'] if c['listId']=='$1'], key=lambda c: c['pos']))"; }
CP_EV0=$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$CP_KV'")
CP_ET1=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$CP_KB | grep -i '^etag' | tr -d '\r')
cp_ "$Bo" $CP_KV "Kopie 1" $CP_KL1 below; eq "Bearbeiter kopiert eine Karte -> 200 mit Id und Board" "$CODE:$(echo "$BODY" | J "d['boardId']=='$CP_KB'")" "200:True"; CP_K1=$(echo "$BODY" | J "d['id']")
CP_ET2=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$CP_KB | grep -i '^etag' | tr -d '\r')
[ "$CP_ET1" != "$CP_ET2" ] && ok "… ETag des Boards ändert sich" || ko "… ETag des Boards ändert sich ($CP_ET1)"
eq "… direkt unter der Vorlage" "$(order $CP_KL1)" "Vorlage,Kopie 1,Danach"
api "$Bo" GET /cards/$CP_K1
eq "… Beschreibung, Fälligkeit, Labels, Personen, Checkliste mit offenen Punkten" "$(echo "$BODY" | J "(d['card']['description'], d['card']['due'], sorted(d['labelIds'])==sorted('$CP_KLR $CP_KLU $CP_KLA $CP_KLB'.split()), sorted(d['memberIds'])==sorted('$ALICE $BOB $CP_KIM'.split()), [(k['title'], [(i['text'], i['done']) for i in k['items']]) for k in d['checklists']])")" "('<p>Text <strong>fett</strong></p>', '2026-12-24T10:00:00.000Z', True, True, [('Schritte', [('eins', False), ('zwei', False)])])"
eq "… ohne Häkchen und Anhänge" "$(echo "$BODY" | J "(d['card']['dueDone'], len(d['attachments']))")" "(False, 0)"
eq "… ohne Kommentare, Zeiten und Beobachter" "$(psql_ "SELECT (SELECT count(*) FROM comments WHERE card_id='$CP_K1')||':'||(SELECT count(*) FROM time_entries WHERE card_id='$CP_K1')||':'||(SELECT count(*) FROM card_watchers WHERE card_id='$CP_K1')")" "0:0:0"
eq "… niemand benachrichtigt (auch nicht die zugeordneten Personen)" "$(psql_ "SELECT count(*) FROM notifications WHERE card_id='$CP_K1'")" 0
eq "… Verlauf der Kopie: genau „copied“ von bob mit Liste und Vorlage" "$(psql_ "SELECT count(*)||':'||max(kind)||':'||max(data->>'list')||':'||max(data->>'from')||':'||bool_and(user_id='$BOB') FROM card_events WHERE card_id='$CP_K1'")" "1:copied:Zu erledigen:Vorlage:true"
eq "… an der Vorlage kein neuer Eintrag" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$CP_KV'")" "$CP_EV0"
cp_ "$Bo" $CP_KV "Kopie 2" $CP_KL1 bottom "$CP_ALL" false; CP_K2=$(echo "$BODY" | J "d['id']")
api "$Bo" GET /cards/$CP_K2; eq "reopen: false -> erledigte Punkte bleiben erledigt" "$(echo "$BODY" | J "[i['done'] for i in d['checklists'][0]['items']]")" "[True, False]"
eq "… position bottom: ans Ende der Liste" "$(order $CP_KL1)" "Vorlage,Kopie 1,Danach,Kopie 2"
cp_ "$Bo" $CP_KV "Kopie oben" $CP_KL1 top "$CP_NONE"; eq "… position top: an den Anfang" "$(order $CP_KL1)" "Kopie oben,Vorlage,Kopie 1,Danach,Kopie 2"
cp_ "$Bo" $CP_KV "Kopie leer" $CP_KL2 below "$CP_NONE"; CP_K3=$(echo "$BODY" | J "d['id']")
api "$Bo" GET /cards/$CP_K3; eq "nichts mitkopiert: nur der Titel, in der gewählten Liste (below in fremder Liste = oben)" "$(echo "$BODY" | J "(d['card']['title'], d['card']['listId']=='$CP_KL2', d['card']['description'], d['card']['due'], d['labelIds'], d['memberIds'], d['checklists'])")" "('Kopie leer', True, '', None, [], [], [])"
api "$A" PATCH /lists/$CP_KL3 '{"done":true}'
cp_ "$Bo" $CP_KV "Kopie erledigt" $CP_KL3; CP_K4=$(echo "$BODY" | J "d['id']")
api "$Bo" GET /cards/$CP_K4; eq "in eine Endliste: gleich erledigt" "$(echo "$BODY" | J "(d['card']['dueDone'], bool(d['card']['doneAt']))")" "(True, True)"
api "$A" PATCH /lists/$CP_KL3 '{"done":false}'
cp_ "$Bo" $CP_KV "Kopie mit Anhang" $CP_KL2 top "$CP_FILES"; CP_K5=$(echo "$BODY" | J "d['id']")
api "$Bo" GET /cards/$CP_K5; CP_KA5=$(echo "$BODY" | J "d['attachments'][0]['id']")
eq "Anhänge: mit neuer Id, gleichem Namen und gleicher Größe" "$(echo "$BODY" | J "[(a['name'], a['size'], a['id']!='$CP_KAT') for a in d['attachments']]")" "[('kv.txt', 12, True)]"
api "$Bo" GET /attachments/$CP_KA5/download; eq "… Inhalt gleich" "$BODY" "Kopie-Inhalt"
eq "… eigene Datei, hochgeladen von bob" "$(psql_ "SELECT count(DISTINCT path)||':'||bool_or(uploaded_by='$BOB' AND id='$CP_KA5') FROM attachments WHERE id IN ('$CP_KAT','$CP_KA5')")" "2:true"
api "$Bo" DELETE /attachments/$CP_KA5; api "$A" GET /attachments/$CP_KAT/download; eq "… Anhang der Kopie löschen lässt das Original unberührt" "$BODY" "Kopie-Inhalt"
# Verweise auf Anhänge (att:<Id>): Bereinigung lässt nur att:<UUID> stehen; Kopie mit Anhängen zeigt auf die neuen, ohne auf die der Vorlage
api "$A" PATCH /cards/$CP_KV "{\"description\":\"<p>Siehe <a href=\\\"att:$CP_KAT\\\">kv.txt</a> <a href=\\\"att:kaputt\\\">x</a> <a href=\\\"javascript:alert(1)\\\">j</a></p>\"}"
api "$A" GET /cards/$CP_KV; eq "Verweis: att:<Id> bleibt, att: ohne Id und javascript: verlieren die Adresse (Text bleibt)" "$(echo "$BODY" | J "(d['card']['description'].count('href='), 'href=\"att:$CP_KAT\"' in d['card']['description'], 'kaputt' in d['card']['description'])")" "(1, True, False)"
api "$A" GET /cards/$CP_KV; eq "… Linktexte bleiben" "$(echo "$BODY" | J "[x in d['card']['description'] for x in ('>kv.txt<', '>x<', '>j<')]")" "[True, True, True]"
CP_DA='{"description":true,"checklists":false,"labels":false,"members":false,"due":false,"attachments":true}'; CP_DN='{"description":true,"checklists":false,"labels":false,"members":false,"due":false,"attachments":false}'
cp_ "$Bo" $CP_KV "Mit Verweis" $CP_KL2 top "$CP_DA"; CP_K9=$(echo "$BODY" | J "d['id']"); api "$Bo" GET /cards/$CP_K9
eq "… Kopie mit Anhängen: Verweis zeigt auf den kopierten Anhang" "$(echo "$BODY" | J "('att:' + d['attachments'][0]['id'] in d['card']['description'], 'att:$CP_KAT' in d['card']['description'])")" "(True, False)"
cp_ "$Bo" $CP_KV "Ohne Anhänge" $CP_KL2 top "$CP_DN"; api "$Bo" GET /cards/$(echo "$BODY" | J "d['id']")
eq "… Kopie ohne Anhänge: Verweis bleibt auf dem Anhang der Vorlage" "$(echo "$BODY" | J "('att:$CP_KAT' in d['card']['description'], len(d['attachments']))")" "(True, 0)"
api "$A" PATCH /cards/$CP_KV '{"description":"<p>Text <strong>fett</strong></p>"}'
# anderes Board im selben Projekt: Labels über Name und Gruppe, Personen nur mit Zugang
api "$A" POST /boards "{\"name\":\"Kopieziel\",\"projectId\":\"$PRJ\"}"; CP_KZ=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KZ/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"
api "$A" GET /boards/$CP_KZ; CP_KZL=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$A" POST /boards/$CP_KZ/labels '{"name":"rot","color":"#000000"}'; CP_KZR=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KZ/label-groups '{"name":"TYP","exclusive":true}'; CP_KZG=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KZ/labels "{\"name\":\"a\",\"color\":\"#22c55e\",\"groupId\":\"$CP_KZG\"}"; CP_KZA=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$CP_KZ/labels "{\"name\":\"b\",\"color\":\"#3b82f6\",\"groupId\":\"$CP_KZG\"}"
cp_ "$Bo" $CP_KV "Ins andere Board" $CP_KZL below; eq "in ein anderes Board des Projekts -> 200 mit dessen Id" "$CODE:$(echo "$BODY" | J "d['boardId']=='$CP_KZ'")" "200:True"; CP_K6=$(echo "$BODY" | J "d['id']")
api "$Bo" GET /cards/$CP_K6
eq "… Labels über Name und Gruppe (Groß-/Kleinschreibung egal), aus exklusiver Gruppe nur das erste, ohne Namen entfällt" "$(echo "$BODY" | J "sorted(d['labelIds'])==sorted('$CP_KZR $CP_KZA'.split())")" True
eq "… Personen nur mit Zugang zum Ziel: alice (Projektleitung) und bob, kim entfällt" "$(echo "$BODY" | J "sorted(d['memberIds'])==sorted('$ALICE $BOB'.split())")" True
# anderes Projekt: bob ist dort Bearbeiter
api "$CP_KO" POST /projects '{"name":"Kopier-Projekt"}'; CP_KP=$(echo "$BODY" | J "d['id']")
api "$CP_KO" POST /boards "{\"name\":\"Fremdziel\",\"projectId\":\"$CP_KP\"}"; CP_KPB=$(echo "$BODY" | J "d['id']")
api "$CP_KO" POST /boards "{\"name\":\"Nur lesen\",\"projectId\":\"$CP_KP\"}"; CP_KPV=$(echo "$BODY" | J "d['id']")
api "$CP_KO" POST /boards/$CP_KPB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"; api "$CP_KO" POST /boards/$CP_KPV/members "{\"userId\":\"$BOB\",\"role\":\"viewer\"}"
api "$CP_KO" GET /boards/$CP_KPB; CP_KPL=$(echo "$BODY" | J "d['lists'][0]['id']"); api "$CP_KO" GET /boards/$CP_KPV; CP_KPVL=$(echo "$BODY" | J "d['lists'][0]['id']")
cp_ "$Bo" $CP_KV "Ins andere Projekt" $CP_KPL; eq "in ein Board eines anderen Projekts (dort Bearbeiter) -> 200" "$CODE" 200; CP_K7=$(echo "$BODY" | J "d['id']")
api "$CP_KO" GET /cards/$CP_K7; eq "… dort sichtbar, Personen nur bob" "$CODE:$(echo "$BODY" | J "d['memberIds']=='$BOB'.split()")" "200:True"
cp_ "$Bo" $CP_KV "x" $CP_KPVL; eq "Ziel nur als Betrachter -> 404" "$CODE" 404
cp_ "$CP_KI" $CP_KV "x" $CP_KL1; eq "Betrachter der Vorlage -> 404" "$CODE" 404
cp_ "$CP_KO" $CP_KV "x" $CP_KPL; eq "Vorlage ohne Zugang -> 404" "$CODE" 404
cp_ "$Bo" $CP_KV "x" "$(python3 -c 'import uuid; print(uuid.uuid4())')"; eq "unbekannte Liste -> 404" "$CODE" 404
api "$A" POST /boards/$CP_KB/lists '{"name":"Weg"}'; CP_KLW=$(echo "$BODY" | J "d['id']"); api "$A" DELETE /lists/$CP_KLW
cp_ "$Bo" $CP_KV "x" $CP_KLW; eq "gelöschte Liste -> 404" "$CODE" 404
cp_ "$Bo" $CP_KV "" $CP_KL1; eq "leerer Titel -> 400" "$CODE" 400
api "$Bo" POST /cards/$CP_KV/copy "{\"title\":\"x\",\"listId\":\"$CP_KL1\"}"; eq "ohne parts -> 400" "$CODE" 400
api "$A" POST /lists/$CP_KL2/cards '{"title":"Im Archiv"}'; CP_KR=$(echo "$BODY" | J "d['id']"); api "$A" POST /cards/$CP_KR/archive
cp_ "$Bo" $CP_KR "Aus dem Archiv" $CP_KL2; eq "archivierte Vorlage lässt sich kopieren -> 200" "$CODE" 200; CP_K8=$(echo "$BODY" | J "d['id']")
api "$Bo" GET /cards/$CP_K8; eq "… die Kopie ist aktiv" "$(echo "$BODY" | J "'archivedAt' in d['card']")" False
api "$A" DELETE /cards/$CP_KR; cp_ "$Bo" $CP_KR "x" $CP_KL2; eq "Vorlage im Papierkorb -> 404" "$CODE" 404
api "$A" DELETE /boards/$CP_KB; api "$A" DELETE /boards/$CP_KZ; eq "aufräumen: Boards samt Anhängen gelöscht" "$(psql_ "SELECT count(*) FROM attachments a JOIN cards c ON c.id=a.card_id JOIN lists l ON l.id=c.list_id WHERE l.board_id IN ('$CP_KB','$CP_KZ')")" 0 # „Anhänge“ erwartet einen leeren Speicher
psql_ "DELETE FROM boards WHERE project_id='$CP_KP'; DELETE FROM projects WHERE id='$CP_KP'; DELETE FROM users WHERE id IN ('$CP_KORA','$CP_KIM')" >/dev/null # spätere Abschnitte (Vorschläge) erwarten nur ihre eigenen Personen

echo "== Wiederkehrende Karten: Regel einrichten, Prüfungen, Rechte, Lauf (Kopie, auslassen, ruhen, Ende, Ersatzliste), beenden, Archiv-Automatik ohne Vorlagen, Grenze, Export/Import"
RP_VI=$T/rpv.jar; login rita "$RP_VI"; api "$RP_VI" GET /me; RP_RITA=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Routinen\",\"projectId\":\"$PRJ\"}"; RP_B=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$RP_B/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"; api "$A" POST /boards/$RP_B/members "{\"userId\":\"$RP_RITA\",\"role\":\"viewer\"}"
api "$A" GET /boards/$RP_B; RP_L1=$(echo "$BODY" | J "d['lists'][0]['id']"); RP_L2=$(echo "$BODY" | J "d['lists'][1]['id']"); RP_L3=$(echo "$BODY" | J "d['lists'][2]['id']")
api "$A" PATCH /lists/$RP_L3 '{"done":true}'
api "$A" POST /boards/$RP_B/labels '{"name":"Routine","color":"#22c55e"}'; RP_LB=$(echo "$BODY" | J "d['id']")
rpc() { api "$A" POST /lists/$RP_L1/cards "{\"title\":\"$1\"}"; echo "$BODY" | J "d['id']"; }
RP_T=$(rpc "Wochenplanung"); RP_T2=$(rpc "Anlegen trotz offen"); RP_T3=$(rpc "Archivierte Vorlage"); RP_T4=$(rpc "Nur einmal"); RP_T5=$(rpc "Liste weg")
api "$A" PATCH /cards/$RP_T '{"description":"<p>Ablauf</p>"}'; api "$A" PUT /cards/$RP_T/labels/$RP_LB; api "$A" PUT /cards/$RP_T/members/$BOB
api "$A" POST /cards/$RP_T/checklists '{"title":"Schritte"}'; RP_K=$(psql_ "SELECT id FROM checklists WHERE card_id='$RP_T'"); api "$A" POST /checklists/$RP_K/items '{"text":"Termine prüfen"}'
psql_ "UPDATE checklist_items SET done=true WHERE checklist_id='$RP_K'" >/dev/null
RP_START=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone.utc)+d.timedelta(days=1)).replace(microsecond=0).isoformat())")
rpj() { echo "{\"rule\":$1,\"startsAt\":\"$RP_START\",\"listId\":\"${2:-$RP_L2}\",\"dueDays\":${3:-null},\"dueTime\":${4:-null},\"whenOpen\":\"${5:-skip}\",\"endsAt\":${6:-null},\"maxRuns\":${7:-null}}"; }
WEEK='{"freq":"week","every":1,"days":[1]}'
api "$Bo" GET /cards/$RP_T/repeat; eq "ohne Regel: repeat null, mit Zeitzone" "$CODE:$(echo "$BODY" | J "(d['repeat'], bool(d['timezone']))")" "200:(None, True)"
api "$RP_VI" PUT /cards/$RP_T/repeat "$(rpj "$WEEK")"; eq "Betrachter darf keine Wiederholung einrichten -> 404" "$CODE" 404
kapi "$K1" PUT /cards/$RP_T/repeat "$(rpj "$WEEK")"; eq "API-Schlüssel gesperrt (nicht in KEY_ROUTES)" "$CODE" 403
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" $RP_L3)"; eq "Endliste als Ziel -> 400 repeat-list" "$CODE:$(echo "$BODY" | J "d['code']")" "400:repeat-list"
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" $LID)"; eq "Liste eines anderen Boards -> 400 repeat-list" "$CODE:$(echo "$BODY" | J "d['code']")" "400:repeat-list"
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj '{"freq":"week","every":1,"days":[]}')"; eq "Woche ohne Tage -> 400" "$CODE" 400
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj '{"freq":"month","every":1,"nth":5,"weekday":2}')"; eq "5. Dienstag gibt es nicht als Wahl -> 400" "$CODE" 400
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" "" 0)"; eq "Fälligkeit ohne Uhrzeit -> 400" "$CODE" 400
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" "" null null skip "\"2020-01-01T00:00:00Z\"")"; eq "Ende vor dem Beginn -> 400 repeat-no-dates" "$CODE:$(echo "$BODY" | J "d['code']")" "400:repeat-no-dates"
ET1=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$RP_B | grep -i '^etag' | tr -d '\r')
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" "" 2 '"17:00"')"; eq "Bearbeiter richtet „wöchentlich am Montag“ ein -> 200 mit nextAt" "$CODE:$(echo "$BODY" | J "bool(d['nextAt'])")" "200:True"
ET2=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$RP_B | grep -i '^etag' | tr -d '\r')
[ "$ET1" != "$ET2" ] && ok "… ETag des Boards ändert sich" || ko "… ETag des Boards ändert sich"
api "$RP_VI" GET /cards/$RP_T/repeat; eq "… Betrachter liest sie: 5 Termine, montags, je 7 Tage" "$(echo "$BODY" | J "(lambda u: (len(u), len({__import__('datetime').datetime.fromisoformat(x.replace('Z','+00:00')).astimezone(__import__('zoneinfo').ZoneInfo(d['timezone'])).weekday() for x in u}), d['repeat']['dueDays'], d['repeat']['paused']))(d['repeat']['upcoming'])")" "(5, 1, 2, False)"
api "$A" GET /boards/$RP_B; eq "… Board: Kennzeichen nur an der Vorlage" "$(echo "$BODY" | J "sorted(c['title'] for c in d['cards'] if c['repeat'])")" "['Wochenplanung']"
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" "" 2 '"17:00"')"
eq "… Verlauf der Vorlage: eingerichtet, dann geändert (ohne Benachrichtigung)" "$(psql_ "SELECT string_agg((data->>'on')||'/'||(data->>'changed'), ',' ORDER BY id) FROM card_events WHERE card_id='$RP_T' AND kind='repeat'")" "true/false,true/true"
# zweite bis fünfte Vorlage: anlegen trotz offener Runde, archiviert, nur einmal, Zielliste gelöscht
api "$Bo" PUT /cards/$RP_T2/repeat "$(rpj '{"freq":"day","every":1}' "" null null create)"
api "$Bo" PUT /cards/$RP_T3/repeat "$(rpj '{"freq":"day","every":1}')"; api "$Bo" POST /cards/$RP_T3/archive
api "$Bo" PUT /cards/$RP_T4/repeat "$(rpj '{"freq":"day","every":1}' "" null null skip null 1)"
api "$A" POST /boards/$RP_B/lists '{"name":"Bald weg"}'; RP_LW=$(echo "$BODY" | J "d['id']"); api "$Bo" PUT /cards/$RP_T5/repeat "$(rpj '{"freq":"workday"}' $RP_LW)"; api "$A" DELETE /lists/$RP_LW
api "$Bo" PUT /cards/$RP_T3/repeat "$(rpj '{"freq":"day","every":1}')"; eq "archivierte Vorlage: Regel ändern -> 409 archived" "$CODE" 409
rpwave() { psql_ "UPDATE card_repeats SET next_at=now()-interval '1 minute' WHERE card_id IN (SELECT r.card_id FROM card_repeats r JOIN cards k ON k.id=r.card_id JOIN lists l ON l.id=k.list_id WHERE l.board_id='$RP_B') AND next_at IS NOT NULL" >/dev/null
  for i in $(seq 1 45); do [ "$(psql_ "SELECT count(*) FROM card_repeats WHERE next_at <= now() AND NOT paused")" = 0 ] && break; sleep 1; done; }
rpn() { psql_ "SELECT count(*) FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id='$RP_B' AND c.title='$1' AND c.deleted_at IS NULL"; }
api "$A" POST /lists/$RP_L2/cards '{"title":"Schon in der Liste"}' # Runden kommen dahinter
rpwave
eq "Lauf: je Vorlage eine Karte (Wochenplanung, trotz offen, nur einmal, Liste weg; archivierte nicht)" "$(rpn Wochenplanung):$(rpn 'Anlegen trotz offen'):$(rpn 'Nur einmal'):$(rpn 'Liste weg'):$(rpn 'Archivierte Vorlage')" "2:2:2:2:1"
RP_R=$(psql_ "SELECT last_card FROM card_repeats WHERE card_id='$RP_T'")
api "$Bo" GET /cards/$RP_R
eq "… Runde: Titel, Beschreibung, Label, Person, Punkte offen, in der gewählten Liste" "$(echo "$BODY" | J "(d['card']['title'], d['card']['description'], d['labelIds']==['$RP_LB'], d['memberIds']==['$BOB'], [i['done'] for k in d['checklists'] for i in k['items']], d['card']['listId']=='$RP_L2', d['card']['dueDone'])")" "('Wochenplanung', '<p>Ablauf</p>', True, True, [False], True, False)"
eq "… Runde steht am Ende ihrer Liste (hinter allen Karten, die keine Runden sind)" "$(psql_ "SELECT (count(*) > 0 AND bool_and(o.pos < c.pos))::text FROM cards c JOIN cards o ON o.list_id=c.list_id AND o.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM card_events e WHERE e.card_id=o.id AND e.kind='repeated') WHERE c.id='$RP_R' GROUP BY c.id")" "true"
eq "… Fälligkeit 2 Tage nach dem Termin um 17:00 Ortszeit" "$(psql_ "SELECT ((c.due AT TIME ZONE 'Europe/Vienna')::time)::text || ':' || ((c.due AT TIME ZONE 'Europe/Vienna')::date - (now() AT TIME ZONE 'Europe/Vienna')::date) FROM cards c WHERE c.id='$RP_R'")" "17:00:00:2"
eq "… Verlauf: „repeated“ ohne Person, Regel als Ursache" "$(psql_ "SELECT string_agg(kind||':'||COALESCE(cause,'')||':'||(user_id IS NULL)::text, ',') FROM card_events WHERE card_id='$RP_R'")" "repeated:auto:true"
eq "… niemand benachrichtigt (auch nicht bob als zugeordnete Person)" "$(psql_ "SELECT count(*) FROM notifications WHERE card_id IN (SELECT card_id FROM card_events WHERE kind='repeated')")" 0
eq "… Regel: nächster Termin in der Zukunft, 1 Runde, letzte Karte gemerkt" "$(psql_ "SELECT (next_at > now())::text||':'||runs FROM card_repeats WHERE card_id='$RP_T'")" "true:1"
eq "… „nur einmal“: danach beendet (next_at leer)" "$(psql_ "SELECT (next_at IS NULL)::text||':'||runs FROM card_repeats WHERE card_id='$RP_T4'")" "true:1"
eq "… Zielliste gelöscht: Runde in der Liste der Vorlage" "$(psql_ "SELECT count(*) FROM cards WHERE title='Liste weg' AND list_id='$RP_L1' AND deleted_at IS NULL")" 2
eq "… archivierte Vorlage: Termin verstreicht ohne Karte" "$(psql_ "SELECT (next_at > now())::text||':'||runs FROM card_repeats WHERE card_id='$RP_T3'")" "true:0"
rpwave
eq "zweiter Lauf: vorige Runde offen + auslassen -> keine Karte, „trotzdem anlegen“ -> neue Karte" "$(rpn Wochenplanung):$(rpn 'Anlegen trotz offen')" "2:3"
api "$Bo" PATCH /cards/$RP_R '{"dueDone":true}'; rpwave
eq "dritter Lauf: vorige Runde erledigt -> neue Karte" "$(rpn Wochenplanung)" 3
# Ändern: angelegte Karten bleiben, Zählung läuft weiter, gleicher Rhythmus behält den Termin, Verlauf mit den geänderten Teilen
rplast() { psql_ "SELECT data->>'parts' FROM card_events WHERE card_id='$RP_T' AND kind='repeat' ORDER BY id DESC LIMIT 1"; }
RP_NX=$(psql_ "SELECT next_at FROM card_repeats WHERE card_id='$RP_T'")
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" $RP_L1 2 '"17:00"')"; eq "Ändern nur der Liste: Termin und Zählung bleiben" "$CODE:$(psql_ "SELECT (next_at='$RP_NX')::text||':'||runs||':'||(list_id='$RP_L1')::text FROM card_repeats WHERE card_id='$RP_T'")" "200:true:2:true"
eq "… Verlauf nennt den Teil" "$(rplast)" '["list"]'
eq "… schon angelegte Karten unverändert" "$(rpn Wochenplanung)" 3
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj '{"freq":"day","every":2}' $RP_L1 2 '"17:00"' skip null 2)"; eq "Ende nach 2 Karten bei 2 angelegten: endet beim Speichern" "$CODE:$(echo "$BODY" | J "d['nextAt']"):$(psql_ "SELECT (next_at IS NULL)::text||':'||runs FROM card_repeats WHERE card_id='$RP_T'")" "200:None:true:2"
eq "… Verlauf: Rhythmus und Ende" "$(rplast)" '["rule", "end"]'
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj '{"freq":"day","every":2}' $RP_L1 2 '"17:00"' skip null 2 | sed 's/}$/,"restart":true}/')"; eq "Zählung neu beginnen: 0 Runden, nächster Termin geplant" "$CODE:$(psql_ "SELECT (next_at > now())::text||':'||runs FROM card_repeats WHERE card_id='$RP_T'")" "200:true:0"
eq "… Verlauf: Zählung neu begonnen" "$(rplast)" '["restart"]'
api "$RP_VI" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" "" 2 '"17:00"')"; eq "… Betrachter darf nicht ändern -> 404" "$CODE" 404
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK" "" 2 '"17:00"')"; eq "… zurück auf wöchentlich: Rhythmus, Liste, Ende" "$CODE:$(rplast)" '200:["rule", "list", "end"]'
api "$Bo" POST /cards/$RP_T/copy "{\"title\":\"Kopie der Vorlage\",\"listId\":\"$RP_L1\",\"parts\":{\"description\":true,\"checklists\":true,\"labels\":true,\"members\":true,\"due\":true,\"attachments\":false}}"
eq "Karte kopieren übernimmt die Regel nicht" "$(psql_ "SELECT count(*) FROM card_repeats WHERE card_id='$(echo "$BODY" | J "d['id']")'")" 0
# Export/Import: Regel kommt mit, ruht nach dem Wiederherstellen
curl -s -m 60 -b "$A" -o $T/rp.zip "$B/api/projects/$PRJ/export?attachments=0&history=0"
eq "Export: Regel an der Vorlage" "$(python3 -I -c "import zipfile,json; d=json.loads(zipfile.ZipFile('$T/rp.zip').read('projekt.json')); print([(c['repeat']['rule']['freq'], c['repeat']['dueDays']) for b in d['boards'] if b['name']=='Routinen' for l in b['lists'] for c in l['cards'] if c['title']=='Wochenplanung' and c.get('repeat')])")" "[('week', 2)]"
api "$Bo" DELETE /cards/$RP_T/repeat; eq "Bearbeiter beendet die Wiederholung -> 204" "$CODE" 204
eq "… Regel weg, Verlauf „beendet“, Vorlage bleibt" "$(psql_ "SELECT (SELECT count(*) FROM card_repeats WHERE card_id='$RP_T')||':'||(SELECT data->>'on' FROM card_events WHERE card_id='$RP_T' AND kind='repeat' ORDER BY id DESC LIMIT 1)||':'||(SELECT count(*) FROM cards WHERE id='$RP_T' AND deleted_at IS NULL)")" "0:false:1"
api "$A" GET /boards/$RP_B; eq "… Kennzeichen im Board weg" "$(echo "$BODY" | J "[c['title'] for c in d['cards'] if c['repeat'] and c['title']=='Wochenplanung']")" "[]"
api "$Bo" DELETE /cards/$RP_T3/repeat; eq "… auch an einer archivierten Vorlage -> 204" "$CODE" 204
# Archiv-Automatik: abgehakte Vorlage bleibt im Board, die abgehakte Runde daneben kommt ins Archiv
RP_R5=$(psql_ "SELECT id FROM cards WHERE title='Liste weg' AND id<>'$RP_T5' AND deleted_at IS NULL LIMIT 1")
api "$Bo" PATCH /cards/$RP_T5 '{"dueDone":true}'; api "$Bo" PATCH /cards/$RP_R5 '{"dueDone":true}'
psql_ "UPDATE cards SET done_at=now()-interval '40 days' WHERE id IN ('$RP_T5','$RP_R5')" >/dev/null
api "$A" GET "/boards/$RP_B/archive/preview?days=7"; eq "Automatik: Vorschau zählt die Vorlage nicht mit" "$(echo "$BODY" | J "d['n']")" 1
api "$A" PATCH /boards/$RP_B '{"archiveDays":7}'; for i in $(seq 1 50); do [ "$(psql_ "SELECT archived_at IS NOT NULL FROM cards WHERE id='$RP_R5'")" = t ] && break; sleep 0.1; done
eq "… Lauf: Runde archiviert, Vorlage bleibt im Board" "$(psql_ "SELECT string_agg((id='$RP_T5')::text||':'||(archived_at IS NOT NULL)::text, ',' ORDER BY (id='$RP_T5')) FROM cards WHERE id IN ('$RP_T5','$RP_R5')")" "false:true,true:false"
api "$A" PATCH /boards/$RP_B '{"archiveDays":null}'
# Grenze je Board
psql_ "INSERT INTO cards(list_id,title,pos) SELECT '$RP_L1', 'Füllvorlage '||g, 900000+g FROM generate_series(1,50) g; INSERT INTO card_repeats(card_id, rule, starts_at, next_at) SELECT id, '{\"freq\":\"day\",\"every\":1}', now(), now()+interval '1 day' FROM cards WHERE title LIKE 'Füllvorlage %' AND list_id='$RP_L1' AND (SELECT count(*) FROM card_repeats r JOIN cards k ON k.id=r.card_id JOIN lists l ON l.id=k.list_id WHERE l.board_id='$RP_B') < 50 LIMIT 47" >/dev/null
api "$Bo" PUT /cards/$RP_T/repeat "$(rpj "$WEEK")"; eq "50 je Board: eine weitere -> 400 repeat-max" "$CODE:$(echo "$BODY" | J "(d['code'], d['max'])")" "400:('repeat-max', 50)"
api "$Bo" PUT /cards/$RP_T2/repeat "$(rpj '{"freq":"day","every":2}')"; eq "… eine vorhandene ändern geht weiter" "$CODE" 200
# Wiederherstellen: Regel ruht
RP_IMP=$(curl -s -m 60 -b "$A" -H 'x-requested-with: pinak' -H "X-Forwarded-For: 10.77.0.1" -F "file=@$T/rp.zip;type=application/zip" $B/api/imports | J "d['id']")
api "$A" POST /imports/$RP_IMP/run '{"name":"Routinen-Kopie"}'
for i in $(seq 1 60); do api "$A" GET /imports/$RP_IMP; [ "$(echo "$BODY" | J "d['state']")" = done ] && break; sleep 1; done; RP_P2=$(echo "$BODY" | J "d['projectId']")
eq "Wiederhergestellt: Regel ruht (paused, ohne Termin), Liste umgeschrieben" "$(psql_ "SELECT r.paused::text||':'||(r.next_at IS NULL)::text||':'||(l.board_id=k2.board_id)::text FROM card_repeats r JOIN cards c ON c.id=r.card_id JOIN lists k2 ON k2.id=c.list_id JOIN boards b ON b.id=k2.board_id LEFT JOIN lists l ON l.id=r.list_id WHERE b.project_id='$RP_P2' AND c.title='Wochenplanung'")" "true:true:true"
RP_IC=$(psql_ "SELECT c.id FROM card_repeats r JOIN cards c ON c.id=r.card_id JOIN lists k ON k.id=c.list_id JOIN boards b ON b.id=k.board_id WHERE b.project_id='$RP_P2' AND c.title='Wochenplanung'")
api "$A" GET /cards/$RP_IC/repeat; eq "… GET meldet paused, keine Termine" "$(echo "$BODY" | J "(d['repeat']['paused'], d['repeat']['upcoming'])")" "(True, [])"
RP_IL=$(psql_ "SELECT list_id FROM card_repeats WHERE card_id='$RP_IC'")
api "$A" PUT /cards/$RP_IC/repeat "$(rpj "$WEEK" $RP_IL)"; api "$A" GET /cards/$RP_IC/repeat; eq "… Fortsetzen (PUT) weckt sie" "$(echo "$BODY" | J "(d['repeat']['paused'], len(d['repeat']['upcoming']))")" "(False, 5)"
psql_ "DELETE FROM card_repeats WHERE card_id='$RP_IC'" >/dev/null
api "$A" DELETE /cards/$RP_T2; psql_ "DELETE FROM cards WHERE id='$RP_T2'" >/dev/null; eq "Vorlage endgültig gelöscht -> Regel weg (CASCADE)" "$(psql_ "SELECT count(*) FROM card_repeats WHERE card_id='$RP_T2'")" 0
for b in $(psql_ "SELECT id FROM boards WHERE project_id='$RP_P2'"); do api "$A" DELETE /boards/$b; done; api "$A" DELETE /projects/$RP_P2
api "$A" DELETE /boards/$RP_B; psql_ "DELETE FROM users WHERE id='$RP_RITA'" >/dev/null

echo "== Kommentare: schreiben, Zeitstempel, Rechte, bearbeiten, löschen, Rückgängig, Suche, MCP"
api "$A" POST /boards "{\"name\":\"Kommentare\",\"projectId\":\"$PRJ\"}"; KB=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$KB; KL=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$A" POST /boards/$KB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"
api "$A" POST /lists/$KL/cards '{"title":"Angebot Druckerei"}'; KC=$(echo "$BODY" | J "d['id']")
ET0=$(curl -s -D - -o /dev/null -b "$A" $B/api/boards/$KB | tr -d '\r' | sed -n 's/^etag: //Ip')
CM1=$(python3 -c 'import uuid; print(uuid.uuid4())')
api "$A" POST /cards/$KC/comments "{\"id\":\"$CM1\",\"body\":\"  Telefonat mit Frau Kiebitz\\r\\nRückruf Montag  \"}"; eq "Projektleitung schreibt einen Kommentar -> 204" "$CODE" 204
api "$A" POST /cards/$KC/comments "{\"id\":\"$CM1\",\"body\":\"doppelt gesendet\"}"; eq "… dieselbe Id noch einmal (Warteschlange) -> 204, nichts doppelt" "$CODE:$(psql_ "SELECT count(*) FROM comments WHERE card_id='$KC'")" "204:1"
api "$A" POST /lists/$L3/cards '{"title":"Kommentar-Kennung fremd"}'; KCX=$(echo "$BODY" | J "d['id']")
api "$A" POST /cards/$KCX/comments "{\"id\":\"$CM1\",\"body\":\"fremde Kennung\"}"; eq "… dieselbe Id an einer anderen Karte -> 400, nichts angelegt" "$CODE:$(psql_ "SELECT count(*) FROM comments WHERE card_id='$KCX'")" "400:0"
api "$A" DELETE /cards/$KCX
api "$A" GET /cards/$KC; eq "… Text getrimmt, Zeilenumbruch normalisiert, Person" "$(echo "$BODY" | J "(d['comments'][0]['body'], d['comments'][0]['name'], d['comments'][0]['userId']=='$ALICE', d['comments'][0]['editedAt'])")" "('Telefonat mit Frau Kiebitz\nRückruf Montag', 'alice', True, None)"
eq "… Zeitstempel vom Server" "$(echo "$BODY" | J "abs(__import__('datetime').datetime.fromisoformat(d['comments'][0]['createdAt'].replace('Z','+00:00')).timestamp() - __import__('time').time()) < 60")" True
eq "… ETag des Boards ändert sich" "$([ "$(curl -s -D - -o /dev/null -b "$A" $B/api/boards/$KB | tr -d '\r' | sed -n 's/^etag: //Ip')" != "$ET0" ] && echo neu)" neu
OLD=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(hours=3)).isoformat())")
FUT=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone.utc)+d.timedelta(hours=3)).isoformat())")
VOLD=$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(days=8)).isoformat())")
api "$Bo" POST /cards/$KC/comments "{\"body\":\"offline geschrieben\",\"at\":\"$OLD\"}"; eq "Bearbeiter schreibt (offline, vor 3 Stunden) -> 204" "$CODE" 204
api "$Bo" POST /cards/$KC/comments "{\"body\":\"Uhr geht vor\",\"at\":\"$FUT\"}"
api "$Bo" POST /cards/$KC/comments "{\"body\":\"zu alt\",\"at\":\"$VOLD\"}"
eq "… at gilt nur zwischen 2 Minuten und 7 Tagen zurück, sonst Zeit des Servers" "$(psql_ "SELECT string_agg(body || ':' || (created_at < now() - interval '1 hour'), ',' ORDER BY lower(body)) FROM comments WHERE card_id='$KC' AND user_id='$BOB'")" "offline geschrieben:true,Uhr geht vor:false,zu alt:false"
api "$A" GET /cards/$KC; eq "… neueste zuerst" "$(echo "$BODY" | J "[c['body'] for c in d['comments']][-1]")" "offline geschrieben"
api "$A" GET /boards/$KB; eq "Zähler auf der Karte im Board" "$(echo "$BODY" | J "d['cards'][0]['comments']")" 4
api "$A" GET /boards/$KB/details; eq "… und in den Details (offline)" "$(echo "$BODY" | J "len(d[0]['comments'])")" 4
api "$A" POST /cards/$KC/comments '{"body":"   "}'; eq "leerer Kommentar -> 400" "$CODE:$(echo "$BODY" | J "d['code']")" "400:comment-empty"
api "$A" POST /cards/$KC/comments "{\"body\":\"$(python3 -c "print('x'*10001)")\"}"; eq "zu lang (10.001 Zeichen) -> 400" "$CODE:$(echo "$BODY" | J "d['code']+'|'+str(d['max'])+'|'+d['error']")" "400:comment-too-long|10000|Ein Kommentar darf höchstens 10.000 Zeichen lang sein."
api "$A" POST /cards/$KC/comments "{\"body\":\"$(python3 -c "print('y'*10000)")\"}"; eq "genau 10.000 Zeichen -> 204" "$CODE" 204
BC=$(psql_ "SELECT id FROM comments WHERE card_id='$KC' AND body='offline geschrieben'")
api "$A" PATCH /comments/$BC '{"body":"übernommen"}'; eq "fremden Kommentar bearbeiten (auch Projektleitung) -> 403" "$CODE" 403
api "$Bo" PATCH /comments/$CM1 '{"body":"übernommen"}'; eq "Bearbeiter: fremden bearbeiten -> 403" "$CODE" 403
api "$Bo" DELETE /comments/$CM1; eq "Bearbeiter: fremden löschen -> 403" "$CODE" 403
api "$Bo" PATCH /comments/$BC '{"body":"offline geschrieben, ergänzt"}'; eq "eigenen bearbeiten -> 204" "$CODE" 204
api "$A" GET /cards/$KC; eq "… mit Vermerk bearbeitet, Zeitstempel bleibt" "$(echo "$BODY" | J "[(c['body'], c['editedAt'] is not None) for c in d['comments'] if c['id']=='$BC'][0]")$(psql_ "SELECT created_at < now() - interval '1 hour' FROM comments WHERE id='$BC'")" "('offline geschrieben, ergänzt', True)t"
api "$Bo" PATCH /comments/$BC '{"body":" "}'; eq "… leer bearbeiten -> 400" "$CODE" 400
api "$A" DELETE /comments/$BC; eq "Projektleitung löscht fremden Kommentar -> 204" "$CODE" 204
api "$A" GET /boards/$KB; eq "… nicht mehr gezählt" "$(echo "$BODY" | J "d['cards'][0]['comments']")" 4
api "$A" GET /cards/$KC; eq "… nicht mehr in der Karte" "$(echo "$BODY" | J "'$BC' in [c['id'] for c in d['comments']]")" False
api "$Bo" PATCH /comments/$BC '{"body":"x"}'; eq "… gelöschten bearbeiten -> 404" "$CODE" 404
api "$Bo" DELETE /comments/$BC; eq "… zweimal löschen -> 404" "$CODE" 404
api "$Bo" POST /comments/$BC/restore; eq "Rückgängig durch die Person selbst -> 204" "$CODE" 204
api "$A" GET /cards/$KC; eq "… wieder da, mit altem Zeitstempel" "$(echo "$BODY" | J "'$BC' in [c['id'] for c in d['comments']]")$(psql_ "SELECT created_at < now() - interval '1 hour' FROM comments WHERE id='$BC'")" "Truet"
api "$Bo" DELETE /comments/$BC; eq "eigenen löschen -> 204" "$CODE" 204; api "$Bo" POST /comments/$BC/restore
api "$A" PATCH /boards/$KB/members/$BOB '{"role":"viewer"}'
api "$Bo" GET /cards/$KC; eq "Betrachter liest Kommentare" "$CODE:$(echo "$BODY" | J "len(d['comments'])")" "200:5"
api "$Bo" POST /cards/$KC/comments '{"body":"darf ich?"}'; eq "Betrachter: schreiben -> 404" "$CODE" 404
api "$Bo" PATCH /comments/$BC '{"body":"x"}'; eq "Betrachter: eigenen bearbeiten -> 403" "$CODE" 403
api "$Bo" DELETE /comments/$BC; eq "Betrachter: eigenen löschen -> 403" "$CODE" 403
api "$A" PATCH /boards/$KB/members/$BOB '{"role":"editor"}'
api "$A" GET /boards/$BID2; KFL=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$A" POST /lists/$KFL/cards '{"title":"Fremd"}'; KF=$(echo "$BODY" | J "d['id']")
api "$A" POST /cards/$KF/comments '{"body":"intern"}'; KFC=$(psql_ "SELECT id FROM comments WHERE card_id='$KF'")
api "$Bo" GET /cards/$KF; eq "ohne Zugang zum Board: Karte -> 404" "$CODE" 404
OUT=$(for r in "POST /cards/$KF/comments" "PATCH /comments/$KFC" "DELETE /comments/$KFC" "POST /comments/$KFC/restore"; do api "$Bo" ${r% *} ${r#* } '{"body":"x"}'; [ "$CODE" = 404 ] || echo "$r -> $CODE"; done)
eq "… alle Kommentar-Routen -> 404" "$OUT" ""
api "$A" GET "/search?q=kiebitz"; eq "Suche findet die Karte über den Kommentar (inComment)" "$(echo "$BODY" | J "[(h['title'], h.get('inComment')) for h in d]")" "[('Angebot Druckerei', True)]"
api "$A" GET "/search?q=druckerei%20kiebitz"; eq "… Wörter aus Titel und Kommentar zusammen" "$(echo "$BODY" | J "[(h['title'], h.get('inComment')) for h in d]")" "[('Angebot Druckerei', True)]"
api "$A" GET "/search?q=druckerei"; eq "… nur im Titel: ohne inComment" "$(echo "$BODY" | J "[(h['title'], h.get('inComment')) for h in d]")" "[('Angebot Druckerei', None)]"
api "$A" GET "/share/cards?q=kiebitz"; eq "… auch im Kurzbefehl (share/cards)" "$(echo "$BODY" | J "list(d.values())")" "['$KC']"
api "$A" DELETE /comments/$CM1; api "$A" GET "/search?q=kiebitz"; eq "… gelöschter Kommentar wird nicht gefunden" "$(echo "$BODY" | J "len(d)")" 0
api "$A" POST /comments/$CM1/restore
kapi "$K1" POST /cards/$KC/comments '{"body":"per Schlüssel"}'; eq "API-Schlüssel: schreiben -> 204" "$CODE" 204
kapi "$K1" PATCH /comments/$CM1 '{"body":"x"}'; eq "API-Schlüssel: bearbeiten gesperrt -> 403" "$CODE" 403
kapi "$K2" DELETE /comments/$CM1; eq "API-Schlüssel (mit Löschen): Kommentar löschen gesperrt -> 403" "$CODE" 403
tool "$K1" add_comment "{\"cardId\":\"$KC\",\"text\":\"Notiz vom Assistenten: Angebot ist da\"}"; eq "MCP add_comment" "$ERR" False
tool "$K1" get_card "{\"cardId\":\"$KC\"}"; eq "MCP get_card: Kommentare, neueste zuerst, mit Person" "$(echo "$TXT" | J "(d['comments'][0]['text'], d['comments'][0]['person'], len(d['comments']))")" "('Notiz vom Assistenten: Angebot ist da', 'alice', 7)"
tool "$K1" search_cards '{"query":"assistenten"}'; eq "MCP search_cards findet über Kommentare" "$(echo "$TXT" | J "[(h['title'], h.get('inComment')) for h in d['hits']]")" "[('Angebot Druckerei', True)]"
tool "$K1" add_comment "{\"cardId\":\"$KF\",\"text\":\"x\"}"; eq "MCP add_comment außerhalb des Projekts: Werkzeugfehler" "$ERR" True
psql_ "INSERT INTO comments(id,card_id,user_id,body) SELECT gen_random_uuid(),'$KC','$ALICE','Füller ' || g FROM generate_series(1, 1000 - (SELECT count(*) FROM comments WHERE card_id='$KC' AND deleted_at IS NULL)) g" >/dev/null
api "$A" POST /cards/$KC/comments '{"body":"einer zu viel"}'; eq "höchstens 1.000 Kommentare je Karte -> 409" "$CODE:$(echo "$BODY" | J "d['code']")" "409:max-comments"
psql_ "DELETE FROM comments WHERE body LIKE 'Füller %'" >/dev/null
api "$A" DELETE /cards/$KC
api "$A" GET /cards/$KC; eq "Karte im Papierkorb: öffnen -> 404" "$CODE" 404
OUT=$(for r in "POST /cards/$KC/comments" "PATCH /comments/$CM1" "DELETE /comments/$CM1" "POST /comments/$CM1/restore"; do api "$A" ${r% *} ${r#* } '{"body":"x"}'; [ "$CODE" = 404 ] || echo "$r -> $CODE"; done)
eq "Karte im Papierkorb: alle Kommentar-Routen -> 404" "$OUT" ""
api "$A" POST /cards/$KC/restore; api "$A" GET /cards/$KC; eq "… wiederhergestellt: Kommentare sind wieder da" "$(echo "$BODY" | J "len(d['comments'])")" 7
api "$A" DELETE /cards/$KC; api "$A" DELETE /trash/$KC; eq "endgültig gelöscht: Kommentare mit weg" "$(psql_ "SELECT count(*) FROM comments WHERE card_id='$KC'")" 0
api "$A" DELETE /boards/$KB

echo "== Verlauf je Karte: jede Kartenroute schreibt genau ihren Eintrag, Zusammenfassen, Regeln, Schlüssel, Rechte"
api "$A" POST /boards "{\"name\":\"Verlauf\",\"projectId\":\"$PRJ\"}"; VB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$VB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"
api "$A" GET /boards/$VB; VL1=$(echo "$BODY" | J "d['lists'][0]['id']"); VL2=$(echo "$BODY" | J "d['lists'][1]['id']")
api "$A" POST /boards/$VB/labels '{"name":"Rot","color":"#ef4444"}'; VLB=$(echo "$BODY" | J "d['id']")
api "$A" POST /lists/$VL1/cards '{"title":"Verlauf A"}'; VC=$(echo "$BODY" | J "d['id']")
ev() { psql_ "SELECT count(*) FROM card_events WHERE card_id='$VC'"; } # Anzahl Einträge der Karte
last() { psql_ "SELECT kind || ':' || COALESCE(cause,'') FROM card_events WHERE card_id='$VC' ORDER BY id DESC LIMIT 1"; }
age() { psql_ "UPDATE card_events SET at=at-interval '20 minutes' WHERE card_id='$VC'" >/dev/null; } # aus dem Fenster fürs Zusammenfassen schieben
eq "Anlegen -> created mit Liste" "$(ev):$(psql_ "SELECT kind || ':' || (data->>'list') FROM card_events WHERE card_id='$VC'")" "1:created:Zu erledigen"
# Route -> genau ein neuer Eintrag dieser Art (jeweils außerhalb des Zusammenfassens)
step() { local n0; n0=$(ev); age; api "$1" $2 "$3" "$4"; eq "$5" "$CODE:$(( $(ev) - n0 )):$(last)" "$6"; }
step "$Bo" PATCH /cards/$VC '{"title":"Verlauf B"}' "Titel -> title" "204:1:title:"
step "$Bo" PATCH /cards/$VC '{"description":"<p>neu</p>"}' "Beschreibung -> desc" "204:1:desc:"
step "$Bo" PATCH /cards/$VC '{"due":"2026-12-24T10:00:00Z"}' "Fälligkeit -> due" "204:1:due:"
step "$Bo" PATCH /cards/$VC '{"dueDone":true}' "Erledigt (ohne Endliste) -> done" "204:1:done:"
step "$Bo" PATCH /cards/$VC "{\"listId\":\"$VL2\",\"pos\":1}" "Verschieben -> move" "204:1:move:"
step "$Bo" PATCH /cards/$VC '{"pos":5}' "nur Umsortieren -> kein Eintrag" "204:0:move:"
step "$Bo" PUT /cards/$VC/labels/$VLB '' "Label setzen -> label" "204:1:label:"
step "$Bo" PUT /cards/$VC/labels/$VLB '' "… schon gesetzt -> kein Eintrag" "204:0:label:"
step "$Bo" DELETE /cards/$VC/labels/$VLB '' "Label entfernen -> label" "204:1:label:"
step "$Bo" PUT /cards/$VC/members/$ALICE '' "Person zuordnen -> member" "204:1:member:"
step "$Bo" DELETE /cards/$VC/members/$ALICE '' "Person entfernen -> member" "204:1:member:"
step "$Bo" POST /cards/$VC/checklists '{"title":"Liste"}' "Checkliste anlegen -> checklist" "204:1:checklist:"
VK=$(psql_ "SELECT id FROM checklists WHERE card_id='$VC'")
step "$Bo" POST /checklists/$VK/items '{"text":"Punkt"}' "Punkt anlegen -> kein Eintrag" "204:0:checklist:"
VI=$(psql_ "SELECT id FROM checklist_items WHERE checklist_id='$VK'")
step "$Bo" PATCH /items/$VI '{"done":true}' "Punkt abhaken -> item" "204:1:item:"
step "$Bo" PATCH /items/$VI '{"text":"Punkt neu"}' "Punkttext ändern -> kein Eintrag" "204:0:item:"
step "$Bo" DELETE /checklists/$VK '' "Checkliste löschen -> checklist" "204:1:checklist:"
step "$Bo" POST /cards/$VC/text '{"text":"angehängt"}' "Text anhängen -> text" "204:1:text:"
echo "Verlauf" > $T/v.txt; n0=$(ev); age; VAT=$(curl -s -m 15 -b "$Bo" -H 'x-requested-with: pinak' -F "file=@$T/v.txt;type=text/plain" $B/api/cards/$VC/attachments | J "d['id']"); eq "Anhang hochladen -> file mit Name" "$(( $(ev) - n0 )):$(last):$(psql_ "SELECT data->>'name' FROM card_events WHERE card_id='$VC' ORDER BY id DESC LIMIT 1")" "1:file::v.txt"
step "$Bo" PATCH /attachments/$VAT '{"onCard":false}' "„Auf der Karte“ unverändert -> kein Eintrag" "204:0:file:"
printf '\x89PNG\r\n\x1a\n' > $T/v.png; head -c 200 /dev/zero >> $T/v.png; VIM=$(curl -s -m 15 -b "$Bo" -H 'x-requested-with: pinak' -F "file=@$T/v.png;type=image/png" $B/api/cards/$VC/attachments | J "d['id']")
step "$Bo" PATCH /attachments/$VIM '{"onCard":true}' "Bild „Auf der Karte“ -> oncard" "204:1:oncard:"
step "$Bo" PATCH /attachments/$VIM '{"onCard":true}' "… noch einmal gleich -> kein Eintrag" "204:0:oncard:"
api "$Bo" DELETE /attachments/$VIM
step "$Bo" DELETE /attachments/$VAT '' "Anhang löschen -> file" "204:1:file:"
n0=$(ev); age; api "$Bo" POST /cards/$VC/copy "{\"title\":\"Verlauf Kopie\",\"listId\":\"$VL1\",\"parts\":{\"description\":true,\"checklists\":true,\"labels\":true,\"members\":true,\"due\":true,\"attachments\":false}}"; VCC=$(echo "$BODY" | J "d['id']")
eq "Kopieren -> an der Vorlage kein Eintrag, an der Kopie copied" "$CODE:$(( $(ev) - n0 )):$(psql_ "SELECT string_agg(kind, ',') FROM card_events WHERE card_id='$VCC'")" "200:0:copied"
step "$Bo" PUT /cards/$VC/repeat "{\"rule\":{\"freq\":\"day\",\"every\":1},\"startsAt\":\"2030-01-01T08:00:00Z\",\"listId\":\"$VL1\",\"dueDays\":null,\"dueTime\":null,\"whenOpen\":\"skip\",\"endsAt\":null,\"maxRuns\":null}" "Wiederholung einrichten -> repeat" "200:1:repeat:"
step "$Bo" DELETE /cards/$VC/repeat '' "Wiederholung beenden -> repeat" "204:1:repeat:"
step "$Bo" DELETE /cards/$VC '' "Löschen -> deleted" "204:1:deleted:"
step "$Bo" POST /cards/$VC/restore '' "Wiederherstellen -> restored" "200:1:restored:"
CI=$(python3 -c 'import uuid; print(uuid.uuid4())')
step "$Bo" POST /cards/$VC/comments "{\"id\":\"$CI\",\"body\":\"Kommentar\"}" "Kommentar -> kein Eintrag (eigener Reiter)" "204:0:restored:"
step "$Bo" POST /boards/$VB/cards/bulk "{\"ids\":[\"$VC\"],\"action\":\"due\",\"due\":\"2027-01-01T10:00:00Z\"}" "Mehrere Karten (Fälligkeit) -> due mit cause bulk" "200:1:due:bulk"
n0=$(ev); api "$Bo" POST /cards/$VC/time-entries "{\"startedAt\":\"$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(hours=2)).isoformat())")\",\"endedAt\":\"$(python3 -c "import datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(hours=1)).isoformat())")\"}"; eq "Zeit nachtragen -> kein Eintrag" "$CODE:$(( $(ev) - n0 ))" "204:0"
eq "… alle Einträge mit Person, ohne Schlüssel" "$(psql_ "SELECT count(*) FILTER (WHERE user_id IS NULL OR key_id IS NOT NULL) FROM card_events WHERE card_id='$VC' AND kind<>'created'")" 0
# Zusammenfassen: dieselbe Person, dasselbe Feld, innerhalb von 15 Minuten
age; n0=$(ev)
api "$Bo" PATCH /cards/$VC '{"title":"Verlauf C"}'; api "$Bo" PATCH /cards/$VC '{"title":"Verlauf D"}'
eq "zweimal Titel in 15 Minuten -> ein Eintrag, alter Wert bleibt" "$(( $(ev) - n0 )):$(psql_ "SELECT (data->>'from') || '>' || (data->>'to') FROM card_events WHERE card_id='$VC' ORDER BY id DESC LIMIT 1")" "1:Verlauf B>Verlauf D"
api "$Bo" PATCH /cards/$VC '{"title":"Verlauf B"}'; eq "… zurück zum alten Wert -> Eintrag verschwindet" "$(( $(ev) - n0 ))" 0
api "$A" PATCH /cards/$VC '{"title":"Verlauf E"}'; api "$Bo" PATCH /cards/$VC '{"title":"Verlauf F"}'; eq "… andere Person: eigener Eintrag" "$(( $(ev) - n0 ))" 2
age; n0=$(ev); api "$Bo" PUT /cards/$VC/labels/$VLB; api "$Bo" DELETE /cards/$VC/labels/$VLB; eq "Label gesetzt und gleich wieder entfernt -> kein Eintrag" "$(( $(ev) - n0 ))" 0
# Regeln der Endliste: Folge mit cause, Massenänderung je Karte
api "$A" PATCH /lists/$VL2 '{"done":false}'; api "$A" POST /boards/$VB/lists '{"name":"Fertig"}'; VLD=$(echo "$BODY" | J "d['id']")
api "$A" PATCH /lists/$VLD '{"done":true}'; api "$Bo" PATCH /cards/$VC '{"dueDone":false}'
age; n0=$(ev); api "$Bo" PATCH /cards/$VC '{"dueDone":true}'
eq "Abhaken mit Endliste: done (gewollt) + move (Folge, cause endlist)" "$(( $(ev) - n0 )):$(psql_ "SELECT string_agg(kind || ':' || COALESCE(cause,''), ',' ORDER BY kind) FROM card_events WHERE card_id='$VC' AND at > now() - interval '1 minute'")" "2:done:,move:endlist"
api "$A" POST /lists/$VL1/cards '{"title":"Masse 1"}'; VM1=$(echo "$BODY" | J "d['id']"); api "$A" POST /lists/$VL1/cards '{"title":"Masse 2"}'; VM2=$(echo "$BODY" | J "d['id']")
api "$A" PATCH /lists/$VL1 '{"done":true}'
eq "Liste als Endliste: je Karte done mit cause endlist und Listenname" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$VM1','$VM2') AND kind='done' AND cause='endlist' AND data->>'list'='Zu erledigen'")" 2
api "$A" DELETE /lists/$VL1
eq "Liste löschen: je Karte deleted mit cause list" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$VM1','$VM2') AND kind='deleted' AND cause='list'")" 2
api "$A" POST /cards/$VM1/restore; eq "… Wiederherstellen in normale Liste: restored + Häkchen weg (cause endlist)" "$(psql_ "SELECT string_agg(kind || ':' || COALESCE(cause,'') || ':' || COALESCE(data->>'to',''), ',' ORDER BY id) FROM card_events WHERE card_id='$VM1' AND id > (SELECT max(id) FROM card_events WHERE card_id='$VM1' AND kind='deleted')")" "restored::,done:endlist:false"
# Schlüssel und MCP: key_id gesetzt, Person bleibt die Inhaberin
age; kapi "$K1" PATCH /cards/$VC '{"title":"per Schlüssel"}'
eq "Änderung per API-Schlüssel: Eintrag mit Schlüssel und Person" "$CODE:$(psql_ "SELECT (key_id IS NOT NULL) || ':' || (user_id='$ALICE') FROM card_events WHERE card_id='$VC' ORDER BY id DESC LIMIT 1")" "204:true:true"
tool "$K1" update_card "{\"cardId\":\"$VC\",\"title\":\"per MCP\"}"; eq "… über MCP: ebenso (zusammengefasst mit dem Schlüssel-Eintrag)" "$ERR:$(psql_ "SELECT count(*) || ':' || max(data->>'to') FROM card_events WHERE card_id='$VC' AND key_id IS NOT NULL")" "False:1:per MCP"
api "$A" GET /cards/$VC/history; eq "Route: Einträge mit Name und Schlüsselname, neueste zuerst, days/since/created" "$CODE:$(echo "$BODY" | J "(d['events'][0]['kind'], d['events'][0]['name'], d['events'][0]['keyName'], d['days'], d['since'] is not None, d['created'] is not None, d['more'])")" "200:('title', 'alice', 't', 180, True, True, False)"
kapi "$K1" GET /cards/$VC/history; eq "… nicht für API-Schlüssel (MCP ohne Verlauf)" "$CODE" 403
api "$A" PATCH /boards/$VB/members/$BOB '{"role":"viewer"}'
api "$Bo" GET /cards/$VC/history; eq "Betrachter liest den Verlauf" "$CODE" 200
api "$A" PATCH /boards/$VB/members/$BOB '{"role":"editor"}'
api "$A" GET /boards/$BID2; VFL=$(echo "$BODY" | J "d['lists'][0]['id']"); api "$A" POST /lists/$VFL/cards '{"title":"Fremd"}'; VF=$(echo "$BODY" | J "d['id']")
api "$Bo" GET /cards/$VF/history; eq "ohne Zugang zum Board -> 404" "$CODE" 404
api "$A" DELETE /cards/$VC; api "$A" GET /cards/$VC/history; eq "Karte im Papierkorb -> 404" "$CODE" 404
api "$A" DELETE /trash/$VC; eq "endgültig gelöscht: Verlauf mit weg" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$VC'")" 0
api "$A" GET /me; eq "/api/me liefert historyDays" "$(echo "$BODY" | J "d['historyDays']")" 180
api "$A" DELETE /boards/$VB

echo "== Mehrfachauswahl (POST /api/boards/:id/cards/bulk): alles oder nichts, Rechte, Endliste, Verlauf, gebündelte Zuordnung, Rückgängig"
api "$A" POST /boards "{\"name\":\"Auswahl\",\"projectId\":\"$PRJ\"}"; MB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$MB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"
api "$A" GET /boards/$MB; ML1=$(echo "$BODY" | J "d['lists'][0]['id']"); ML2=$(echo "$BODY" | J "d['lists'][1]['id']"); ML3=$(echo "$BODY" | J "d['lists'][2]['id']")
mk_() { api "$A" POST /lists/$1/cards "{\"title\":\"$2\"}"; echo "$BODY" | J "d['id']"; }
M1=$(mk_ $ML1 A); M2=$(mk_ $ML1 B); M3=$(mk_ $ML1 C); M4=$(mk_ $ML2 D); mk_ $ML3 Z >/dev/null
mb() { api "$1" POST /boards/$MB/cards/bulk "$2"; }
ids_() { local o=""; for x in "$@"; do o="$o,\"$x\""; done; echo "[${o#,}]"; }
mcode() { echo "$CODE:$(echo "$BODY" | J "d.get('code', d.get('n'))")"; }
in3() { api "$A" GET /boards/$MB; echo "$BODY" | J "[c['title'] for c in sorted([c for c in d['cards'] if c['listId']=='$1'], key=lambda c: c['pos'])]"; }
mb "$Bo" "{\"ids\":$(ids_ $M4 $M2 $M1),\"action\":\"move\",\"list\":\"$ML3\"}"; eq "Bearbeiter verschiebt 3 Karten aus zwei Listen -> 200, n=3" "$(mcode)" "200:3"
eq "… ans Ende der Zielliste, in der Reihenfolge des Boards (Liste, dann Position)" "$(in3 $ML3)" "['Z', 'A', 'B', 'D']"
eq "… Verlauf je Karte: move mit cause bulk und Zahl der Karten" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$M1','$M2','$M4') AND kind='move' AND cause='bulk' AND (data->>'bulk')::int=3")" 3
api "$A" PATCH /lists/$ML2 '{"done":true}'
mb "$Bo" "{\"ids\":$(ids_ $M1 $M2),\"action\":\"move\",\"list\":\"$ML2\"}"
eq "in eine Endliste: Häkchen bei jeder Karte (doneRule), Folge im Verlauf mit cause endlist" "$(psql_ "SELECT count(*) FROM cards WHERE id IN ('$M1','$M2') AND due_done AND done_at IS NOT NULL")-$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$M1','$M2') AND kind='done' AND cause='endlist'")" "2-2"
api "$A" GET /boards/$BID; MF=$(echo "$BODY" | J "d['cards'][0]['id']")
mb "$Bo" "{\"ids\":$(ids_ $M3 $MF),\"action\":\"archive\"}"; eq "Karte aus einem anderen Board dabei -> 400 bulk-cards" "$(mcode)" "400:bulk-cards"
eq "… nichts geändert (alles oder nichts)" "$(psql_ "SELECT count(*) FROM cards WHERE id IN ('$M3','$MF') AND archived_at IS NOT NULL")" 0
mb "$Bo" "{\"ids\":$(ids_ $M3 $(python3 -c 'import uuid; print(uuid.uuid4())')),\"action\":\"delete\"}"; eq "unbekannte Karte dabei -> 400 bulk-cards" "$(mcode)" "400:bulk-cards"
mb "$Bo" "{\"ids\":$(ids_ $M3),\"action\":\"move\",\"list\":\"$(api "$A" GET /boards/$BID >/dev/null; echo "$BODY" | J "d['lists'][0]['id']")\"}"; eq "Liste eines anderen Boards -> 400 list-other-board" "$(mcode)" "400:list-other-board"
api "$Bo" POST /cards/$M3/archive
mb "$Bo" "{\"ids\":$(ids_ $M3 $M4),\"action\":\"move\",\"list\":\"$ML1\"}"; eq "archivierte Karte dabei -> 409 bulk-changed" "$(mcode)" "409:bulk-changed"
eq "… die andere Karte bleibt, wo sie ist" "$(psql_ "SELECT list_id FROM cards WHERE id='$M4'")" "$ML3"
mb "$Bo" "{\"ids\":$(python3 -c 'import json,uuid; print(json.dumps([str(uuid.uuid4()) for _ in range(201)]))'),\"action\":\"archive\"}"; eq "mehr als 200 Karten -> 400 invalid" "$(mcode)" "400:invalid"
mb "$Bo" "{\"ids\":$(ids_ $M4),\"action\":\"label\"}"; eq "unbekannte Aktion (Labels gibt es noch nicht) -> 400 invalid" "$(mcode)" "400:invalid"
api "$A" PATCH /boards/$MB/members/$BOB '{"role":"viewer"}'
mb "$Bo" "{\"ids\":$(ids_ $M4),\"action\":\"archive\"}"; eq "Betrachter -> 404" "$CODE" 404
api "$A" PATCH /boards/$MB/members/$BOB '{"role":"editor"}'
kapi "$K1" POST /boards/$MB/cards/bulk "{\"ids\":$(ids_ $M4),\"action\":\"archive\"}"; eq "API-Schlüssel (nicht in KEY_ROUTES, kein MCP) -> 403" "$CODE" 403
psql_ "INSERT INTO time_entries(card_id,user_id,started_at) VALUES('$M1','$BOB',now()-interval '5 minutes')" >/dev/null
P1=$(psql_ "SELECT pos FROM cards WHERE id='$M1'")
mb "$Bo" "{\"ids\":$(ids_ $M1 $M2),\"action\":\"archive\"}"; eq "2 Karten archivieren -> n=2, aus dem Board, Zahl im Archiv" "$(mcode):$(api "$A" GET /boards/$MB >/dev/null; echo "$BODY" | J "(len([c for c in d['cards'] if c['id'] in ('$M1','$M2')]), d['archived'])")" "200:2:(0, 3)"
eq "… laufender Timer endet, Verlauf archived mit cause bulk" "$(psql_ "SELECT count(*) FROM time_entries WHERE card_id='$M1' AND ended_at IS NULL")-$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$M1','$M2') AND kind='archived' AND cause='bulk'")" "0-2"
mb "$Bo" "{\"ids\":$(ids_ $M1 $M2),\"action\":\"archive\"}"; eq "… noch einmal archivieren -> 409 bulk-changed" "$(mcode)" "409:bulk-changed"
mb "$Bo" "{\"ids\":$(ids_ $M1 $M2),\"action\":\"unarchive\"}"; eq "Rückgängig (unarchive) -> zurück an dieselbe Stelle" "$(mcode):$(psql_ "SELECT list_id='$ML2' AND pos=$P1 AND archived_at IS NULL FROM cards WHERE id='$M1'")" "200:2:t"
mb "$Bo" "{\"ids\":$(ids_ $M1 $M2),\"action\":\"delete\"}"; eq "2 Karten löschen -> Papierkorb mit Person" "$(mcode):$(psql_ "SELECT count(*) FROM cards WHERE id IN ('$M1','$M2') AND deleted_at IS NOT NULL AND deleted_by='$BOB'")" "200:2:2"
mb "$Bo" "{\"ids\":$(ids_ $M1 $M2),\"action\":\"restore\"}"; eq "Rückgängig (restore) -> wieder im Board, Verlauf restored" "$(mcode):$(psql_ "SELECT count(*) FROM cards WHERE id IN ('$M1','$M2') AND deleted_at IS NULL AND list_id='$ML2'"):$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$M1','$M2') AND kind='restored' AND cause='bulk'")" "200:2:2:2"
mbn() { psql_ "SELECT count(*) || ':' || COALESCE(max(count),0) || ':' || COALESCE(bool_and(card_id='$M1'),false) FROM notifications WHERE user_id='$BOB' AND kind='member' AND card_id IN ('$M1','$M2','$M4') AND read_at IS NULL"; }
mb "$A" "{\"ids\":$(ids_ $M4 $M2 $M1),\"action\":\"member\",\"user\":\"$BOB\",\"on\":true}"; eq "3 Karten bob zuordnen -> n=3" "$(mcode)" "200:3"
eq "… eine gebündelte Meldung für bob (count 3, an der ersten Karte im Board)" "$(mbn)" "1:3:true"
eq "… Verlauf je Karte: member mit cause bulk" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$M1','$M2','$M4') AND kind='member' AND cause='bulk' AND data->>'id'='$BOB'")" 3
mb "$A" "{\"ids\":$(ids_ $M4 $M2 $M1),\"action\":\"member\",\"user\":\"$BOB\",\"on\":true}"; eq "… noch einmal -> n=0, keine weitere Meldung" "$(mcode):$(mbn)" "200:0:1:3:true"
mb "$A" "{\"ids\":$(ids_ $M4 $M2 $M1),\"action\":\"member\",\"user\":\"$BOB\",\"on\":false}"; eq "wieder entfernen -> n=3, ungelesene Meldung verschwindet" "$(mcode):$(mbn)" "200:3:0:0:false"
mb "$Bo" "{\"ids\":$(ids_ $M4 $M1),\"action\":\"member\",\"user\":\"$BOB\",\"on\":true}"; eq "sich selbst zuordnen -> keine Meldung" "$(mcode):$(mbn)" "200:2:0:0:false"
mb "$A" "{\"ids\":$(ids_ $M4),\"action\":\"member\",\"user\":\"$(python3 -c 'import uuid; print(uuid.uuid4())')\",\"on\":true}"; eq "Person ohne Zugang zum Board -> 400 not-member" "$(mcode)" "400:not-member"
mb "$Bo" "{\"ids\":$(ids_ $M1 $M4),\"action\":\"due\",\"due\":\"2027-02-01T09:00:00Z\"}"; eq "Fälligkeit für 2 Karten -> n=2" "$(mcode):$(psql_ "SELECT count(*) FROM cards WHERE id IN ('$M1','$M4') AND due='2027-02-01T09:00:00Z'")" "200:2:2"
mb "$Bo" "{\"ids\":$(ids_ $M1 $M4),\"action\":\"due\",\"due\":\"2027-02-01T09:00:00Z\"}"; eq "… gleiche Fälligkeit noch einmal -> n=0" "$(mcode)" "200:0"
mb "$Bo" "{\"ids\":$(ids_ $M1 $M4),\"action\":\"due\",\"due\":null}"; eq "… entfernen -> n=2, Verlauf due mit cause bulk" "$(mcode):$(psql_ "SELECT count(*) FROM card_events WHERE card_id IN ('$M1','$M4') AND kind='due' AND cause='bulk' AND data->>'to' IS NULL")" "200:2:2"
ET1=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$MB | grep -i '^etag' | tr -d '\r')
mb "$Bo" "{\"ids\":$(ids_ $M4),\"action\":\"move\",\"list\":\"$ML1\"}"
ET2=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$MB | grep -i '^etag' | tr -d '\r')
[ -n "$ET1" ] && [ "$ET1" != "$ET2" ] && ok "… ETag des Boards ändert sich (notify)" || ko "… ETag des Boards ändert sich ($ET1)"
api "$A" DELETE /boards/$MB

echo "== Benachrichtigungen: Empfänger, Bündeln, Regeln, Kommentare, Erwähnungen, Beobachten, Einstellungen, Rechte, Routen"
NRJ=$T/nora.jar; login nora "$NRJ"; api "$NRJ" GET /me; NORA=$(echo "$BODY" | J "d['id']")
OJ=$T/otto.jar; login otto "$OJ"; api "$OJ" GET /me; OTTO=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Meldungen\",\"projectId\":\"$PRJ\"}"; NTB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$NTB/members "{\"userId\":\"$BOB\",\"role\":\"editor\"}"; api "$A" POST /boards/$NTB/members "{\"userId\":\"$NORA\",\"role\":\"editor\"}"
api "$A" GET /boards/$NTB; NL1=$(echo "$BODY" | J "d['lists'][0]['id']"); NL2=$(echo "$BODY" | J "d['lists'][1]['id']")
api "$A" POST /lists/$NL1/cards '{"title":"Melde A"}'; NC=$(echo "$BODY" | J "d['id']")
nn() { psql_ "SELECT count(*) FROM notifications WHERE user_id='$1' AND card_id='$NC'${2:+ AND kind='$2'}"; } # Anzahl Meldungen der Person zur Karte (optional einer Art)
age_n() { psql_ "UPDATE notifications SET at=at-interval '2 hours' WHERE card_id='$NC'" >/dev/null; }
nid() { python3 -c 'import uuid; print(uuid.uuid4())'; }
eq "Karte anlegen: keine Meldung (noch niemand zugeordnet)" "$(psql_ "SELECT count(*) FROM notifications WHERE card_id='$NC'")" 0
api "$A" PUT /cards/$NC/members/$BOB; eq "zugeordnet -> Meldung nur an die zugeordnete Person" "$(nn $BOB member):$(nn $ALICE)" "1:0"
api "$A" DELETE /cards/$NC/members/$BOB; eq "… gleich wieder entfernt (ungelesen): Meldung verschwindet, keine Meldung fürs Entfernen" "$(nn $BOB)" 0
api "$A" PUT /cards/$NC/members/$BOB; api "$Bo" PUT /cards/$NC/members/$BOB; eq "schon zugeordnet (eigener Versuch): keine weitere Meldung" "$(nn $BOB member)" 1
api "$A" PATCH /cards/$NC '{"due":"2026-12-24T10:00:00Z"}'; api "$A" PATCH /cards/$NC '{"due":"2026-12-25T10:00:00Z"}'
eq "Fälligkeit zweimal in 15 Minuten -> eine Meldung, alter Wert bleibt" "$(nn $BOB due):$(psql_ "SELECT COALESCE(data->>'from','null') || '>' || (data->>'to') FROM notifications WHERE user_id='$BOB' AND card_id='$NC' AND kind='due'")" "1:null>2026-12-25T10:00:00.000Z"
api "$A" PATCH /cards/$NC '{"due":null}'; eq "… zurück zum alten Wert -> Meldung verschwindet (wie im Verlauf)" "$(nn $BOB due)" 0
api "$A" PATCH /cards/$NC '{"title":"Melde B"}'; eq "Titel -> Meldung an Zugeordnete" "$(nn $BOB title)" 1
api "$Bo" PATCH /cards/$NC '{"title":"Melde C"}'; eq "eigene Änderung -> keine Meldung an sich, niemand sonst betroffen" "$(nn $BOB title):$(nn $ALICE)" "1:0"
api "$A" PATCH /cards/$NC '{"description":"<p>x</p>"}'; api "$A" POST /cards/$NC/checklists '{"title":"L"}'
eq "Beschreibung und Checkliste -> keine Meldung" "$(psql_ "SELECT count(*) FROM notifications WHERE card_id='$NC' AND kind NOT IN ('member','title')")" 0
api "$A" POST /boards/$NTB/lists '{"name":"Fertig"}'; NLD=$(echo "$BODY" | J "d['id']"); api "$A" PATCH /lists/$NLD '{"done":true}'
api "$A" PATCH /cards/$NC "{\"listId\":\"$NLD\",\"pos\":1}"
eq "in die Endliste gezogen: eine Meldung (move), das Abhaken als Folge nicht" "$(nn $BOB move):$(nn $BOB done)" "1:0"
api "$A" PATCH /cards/$NC '{"dueDone":false}'; eq "„Erledigt“ zurück: Meldung done, Verschieben als Folge nicht" "$(nn $BOB done):$(nn $BOB move)" "1:1"
# Kommentare und Erwähnungen
api "$NRJ" POST /cards/$NC/comments "{\"id\":\"$(nid)\",\"body\":\"Erster\"}"
eq "Kommentar -> „kommentiert“ an Zugeordnete, Schreiberin beobachtet danach" "$(nn $BOB comment):$(psql_ "SELECT watch FROM card_watchers WHERE card_id='$NC' AND user_id='$NORA'")" "1:t"
api "$NRJ" POST /cards/$NC/comments "{\"id\":\"$(nid)\",\"body\":\"Zweiter\"}"
eq "zweiter Kommentar (ungelesen, innerhalb 60 min) -> dieselbe Zeile, Zähler 2, neuester Auszug" "$(nn $BOB comment):$(psql_ "SELECT count || ':' || (data->>'excerpt') FROM notifications WHERE user_id='$BOB' AND card_id='$NC' AND kind='comment'")" "1:2:Zweiter"
api "$Bo" POST /cards/$NC/comments "{\"id\":\"$(nid)\",\"body\":\"Antwort\"}"; eq "… Bob antwortet: Nora (beobachtet) bekommt es, Bob nicht" "$(nn $NORA comment):$(nn $BOB comment)" "1:1"
NCM=$(nid); api "$NRJ" POST /cards/$NC/comments "{\"id\":\"$NCM\",\"body\":\"@alice @otto schaut mal\",\"mentions\":[\"$ALICE\",\"$OTTO\",\"$NORA\"]}"
eq "Erwähnung -> nur Personen mit Zugriff, nie sich selbst; gespeichert ohne Fremde" "$(nn $ALICE mention):$(nn $OTTO):$(nn $NORA mention):$(psql_ "SELECT array_length(mentions,1) FROM comments WHERE id='$NCM'")" "1:0:0:2"
eq "… Erwähnte bekommt kein zusätzliches „kommentiert“" "$(nn $ALICE comment)" 0
api "$A" GET /cards/$NC; eq "Kommentare liefern mentions" "$(echo "$BODY" | J "sorted([c for c in d['comments'] if c['id']=='$NCM'][0]['mentions']) == sorted(['$ALICE','$NORA'])")" True
api "$NRJ" PATCH /comments/$NCM "{\"body\":\"@alice @bob schaut mal\",\"mentions\":[\"$ALICE\",\"$BOB\"]}"
eq "bearbeitet: nur neu Erwähnte (bob) bekommen eine Meldung, alice nicht noch einmal" "$(nn $BOB mention):$(nn $ALICE mention)" "1:1"
api "$NRJ" DELETE /comments/$NCM; eq "Kommentar gelöscht -> ungelesene Erwähnungen verschwinden, gebündeltes „kommentiert“ zählt herunter" "$(nn $BOB mention):$(nn $ALICE mention):$(psql_ "SELECT count || ':' || COALESCE(data->>'excerpt','-') FROM notifications WHERE user_id='$BOB' AND card_id='$NC' AND kind='comment'")" "0:0:2:-"
# Beobachten
api "$Bo" GET /cards/$NC/watch; eq "zugeordnet: beobachtet von selbst" "$(echo "$BODY" | J "d['watching']")" True
api "$Bo" PUT /cards/$NC/watch '{"on":false}'; api "$Bo" GET /cards/$NC/watch; eq "… abgeschaltet" "$(echo "$BODY" | J "d['watching']")" False
psql_ "UPDATE notifications SET read_at=now() WHERE user_id='$BOB'" >/dev/null
api "$NRJ" POST /cards/$NC/comments "{\"id\":\"$(nid)\",\"body\":\"Dritter\"}"; api "$A" PATCH /cards/$NC '{"title":"Melde D"}'
eq "… dann keine Meldungen über Kommentare und Änderungen mehr" "$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB' AND card_id='$NC' AND read_at IS NULL")" 0
api "$Bo" POST /cards/$NC/comments "{\"id\":\"$(nid)\",\"body\":\"Trotzdem\"}"; api "$Bo" GET /cards/$NC/watch; eq "ausdrückliches Aus bleibt auch nach eigenem Kommentar" "$(echo "$BODY" | J "d['watching']")" False
api "$Bo" PUT /cards/$NC/watch '{"on":true}'
api "$NRJ" GET /cards/$NC/watch; eq "Nora (kommentiert) beobachtet" "$(echo "$BODY" | J "d['watching']")" True
api "$Bo" PUT /cards/$NC/watch '{"on":"ja"}'; eq "Beobachten: ungültiger Wert -> 400" "$CODE" 400
api "$OJ" PUT /cards/$NC/watch '{"on":true}'; eq "Beobachten ohne Zugriff -> 404" "$CODE" 404
# Einstellungen
api "$Bo" PUT /me/notify-prefs '{"off":["comment","change"]}'; api "$Bo" GET /me/notify-prefs; eq "Einstellungen speichern und lesen" "$(echo "$BODY" | J "sorted(d['off'])")" "['change', 'comment']"
psql_ "UPDATE notifications SET read_at=now() WHERE user_id='$BOB'" >/dev/null
api "$NRJ" POST /cards/$NC/comments "{\"id\":\"$(nid)\",\"body\":\"Vierter\"}"; api "$A" PATCH /cards/$NC '{"title":"Melde E"}'
eq "… abgeschaltete Anlässe melden nichts" "$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB' AND read_at IS NULL")" 0
api "$Bo" PUT /me/notify-prefs '{"off":["unbekannt"]}'; eq "unbekannter Anlass -> 400" "$CODE" 400
api "$Bo" PUT /me/notify-prefs '{"off":[]}'
# Massenänderungen melden nichts
api "$A" POST /lists/$NL2/cards '{"title":"Masse"}'; NMC=$(echo "$BODY" | J "d['id']"); api "$A" PUT /cards/$NMC/members/$BOB
api "$A" PATCH /lists/$NL2 '{"done":true}'; api "$A" DELETE /lists/$NL2
eq "Liste als Endliste und Liste löschen -> keine Meldungen" "$(psql_ "SELECT count(*) FROM notifications WHERE card_id='$NMC' AND kind<>'member'")" 0
# Schlüssel und MCP
age_n; kapi "$K1" PATCH /cards/$NC '{"title":"per Schlüssel"}'
eq "Änderung per Schlüssel: Meldung mit Person und Schlüssel" "$CODE:$(psql_ "SELECT (actor_id='$ALICE') || ':' || (key_id IS NOT NULL) FROM notifications WHERE user_id='$BOB' AND card_id='$NC' AND kind='title' ORDER BY id DESC LIMIT 1")" "204:true:true"
tool "$K1" add_comment "{\"cardId\":\"$NC\",\"text\":\"@bob bitte\",\"mentions\":[\"$BOB\"]}"; eq "MCP add_comment mit mentions -> Erwähnung" "$ERR:$(nn $BOB mention)" "False:1"
kapi "$K1" GET /notifications; eq "Schlüssel lesen keine Benachrichtigungen -> 403" "$CODE" 403
# Routen
api "$Bo" GET /notifications; eq "Liste: eigene, neueste zuerst, mit Karte, Board, Liste und Auslöser" "$CODE:$(echo "$BODY" | J "(d['items'][0]['kind'], d['items'][0]['title'], d['items'][0]['board'], d['items'][0]['name'], d['items'][0]['keyName'], d['unread'] > 0)")" "200:('mention', 'per Schlüssel', 'Meldungen', 'alice', 't', True)"
api "$Bo" GET "/notifications?unread=1&limit=1"; eq "… nur ungelesene, mit Grenze" "$(echo "$BODY" | J "(len(d['items']), all(not x['read'] for x in d['items']))")" "(1, True)"
api "$Bo" GET "/notifications?limit=0"; eq "… ungültige Grenze -> 400" "$CODE" 400
api "$Bo" POST /notifications/read "{\"cardId\":\"$NC\"}"; api "$Bo" GET /notifications/count; eq "Karte geöffnet: ihre Meldungen gelesen" "$(echo "$BODY" | J "d['unread']"):$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB' AND card_id='$NC' AND read_at IS NULL")" "$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB' AND read_at IS NULL"):0"
NID=$(psql_ "SELECT id FROM notifications WHERE user_id='$BOB' ORDER BY id DESC LIMIT 1")
api "$A" DELETE /notifications/$NID; eq "fremde Meldung löschen: wirkt nicht" "$(psql_ "SELECT count(*) FROM notifications WHERE id=$NID")" 1
api "$Bo" DELETE /notifications/$NID; eq "eigene löschen" "$CODE:$(psql_ "SELECT count(*) FROM notifications WHERE id=$NID")" "204:0"
api "$Bo" DELETE /notifications/abc; eq "… ungültige Id -> 400" "$CODE" 400
api "$Bo" POST /notifications/read '{"all":true}'; api "$Bo" GET /notifications/count; eq "alle gelesen" "$(echo "$BODY" | J "d['unread']")" 0
api "$A" GET /me; eq "/api/me liefert notifications" "$(echo "$BODY" | J "d['notifications']")" True
# Zugriff entzogen: Meldungen und Beobachten verschwinden
api "$A" PATCH /cards/$NC '{"title":"Melde F"}'; eq "vor dem Entzug: Nora hat ungelesene Meldung" "$(psql_ "SELECT count(*) > 0 FROM notifications WHERE user_id='$NORA' AND card_id='$NC' AND read_at IS NULL")" t
api "$A" DELETE /boards/$NTB/members/$NORA
eq "aus dem Board genommen -> Meldungen und Beobachten weg" "$(nn $NORA):$(psql_ "SELECT count(*) FROM card_watchers WHERE user_id='$NORA' AND card_id='$NC'")" "0:0"
# Karte für den Test ohne Verlauf (unten) und die Zusammenfassung: Bob zugeordnet, Fälligkeit jetzt
api "$A" POST /lists/$NL1/cards '{"title":"Heute fällig"}'; NH=$(echo "$BODY" | J "d['id']"); api "$A" PUT /cards/$NH/members/$BOB
api "$A" POST /lists/$NL1/cards '{"title":"Gestern fällig"}'; NY=$(echo "$BODY" | J "d['id']"); api "$A" PUT /cards/$NY/members/$BOB
api "$A" POST /lists/$NL1/cards '{"title":"Erledigt fällig"}'; NDN=$(echo "$BODY" | J "d['id']"); api "$A" PUT /cards/$NDN/members/$BOB
psql_ "UPDATE cards SET due=now() WHERE id IN ('$NH','$NDN'); UPDATE cards SET due=now()-interval '24 hours' WHERE id='$NY'; UPDATE cards SET due_done=true WHERE id='$NDN'" >/dev/null
psql_ "DELETE FROM users WHERE id IN ('$NORA','$OTTO')" >/dev/null # spätere Abschnitte (Vorschläge) erwarten nur ihre eigenen Personen

echo "== Push-Mitteilungen: Abo, erlaubte Dienste, Inhalt, Bremsen (Fenster, Erwähnung, ungelesen, offen, Ruhezeit, Tagesgrenze), 410/429, Grenzen, Austragen"
PCT=$($DC ps -q pinak)
docker exec -i $PCT sh -c 'cat > /tmp/key.pem' < certs/key.pem; docker exec -i $PCT sh -c 'cat > /tmp/push-mock.mjs' < push-mock.mjs
docker exec -d $PCT sh -c 'node /tmp/push-mock.mjs > /tmp/push-mock.log 2>&1'
pm() { docker exec $PCT wget -qO- "http://127.0.0.1:8099$1" 2>/dev/null; }
for i in $(seq 1 30); do pm /log >/dev/null && break; sleep 0.2; done
plog() { pm /log | J "$1"; }
pwait() { for i in $(seq 1 40); do [ "$(pm /log | J 'len(d)')" -ge "$1" ] && return; sleep 0.2; done; }
pdev() { api "$PJ" GET /push; echo "$BODY" | J "len(d['devices'])"; }
sub() { echo "$1" | J "json.dumps({'endpoint': d['endpoint'], 'keys': d['keys'], 'tz': 'Europe/Vienna'})"; }
api "$A" GET /me; eq "/api/me nennt den öffentlichen Schlüssel" "$(echo "$BODY" | J "len(d['pushKey']) > 40")" True
PJ=$T/paula.jar; login paula "$PJ"; api "$PJ" GET /me; PAULA=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Push\",\"projectId\":\"$PRJ\"}"; PB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$PB/members "{\"userId\":\"$PAULA\",\"role\":\"editor\"}"
api "$A" GET /boards/$PB; PL=$(echo "$BODY" | J "d['lists'][0]['id']")
pc() { api "$A" POST /lists/$PL/cards "{\"title\":\"$1\"}"; echo "$BODY" | J "d['id']"; }
P1=$(pc "Push A"); P2=$(pc "Push B"); P3=$(pc "Push C"); P4=$(pc "Push D"); P5=$(pc "Push E"); P6=$(pc "Push F"); P7=$(pc "Push G"); P8=$(pc "Push H"); P9=$(pc "Push I")
api "$PJ" GET /push; eq "ohne Gerät: keine Geräte, Standards (alle Anlässe, Ruhezeit 20–7 und Wochenende, 10 Minuten, 10 am Tag)" "$(echo "$BODY" | J "(d['devices'], d['off'], d['quiet'], d['gap'], d['max'], d['maxDevices'])")" "([], [], {'night': True, 'from': 1200, 'to': 420, 'weekend': True}, 10, 10, 10)"
KEYS='"keys":{"p256dh":"BHKB_5-wZ9TmwUuZp1gd1nMViOZpu2tc6tsf-xZ2OQ5N-zIAGKzEqLvlIyeGakAMOMinNDj-YT1OILAoT37PDDk","auth":"Tj1lnrnT7DZfvCeBtFFhcQ"}'
api "$PJ" POST /push/devices "{\"endpoint\":\"https://evil.example/push/x\",$KEYS}"; eq "fremder Push-Dienst -> 400 push-host" "$CODE:$(echo "$BODY" | J "d['code']")" "400:push-host"
api "$PJ" POST /push/devices "{\"endpoint\":\"http://localhost:8443/push/x\",$KEYS}"; eq "ohne https -> 400" "$CODE" 400
api "$PJ" POST /push/devices "{\"endpoint\":\"https://localhost:8443/push/x\",\"keys\":{\"p256dh\":\"x\",\"auth\":\"y\"}}"; eq "ungültige Schlüssel -> 400" "$CODE" 400
kapi "$K1" GET /push; eq "API-Schlüssel: Push-Routen gesperrt (403)" "$CODE" 403
S1=$(pm /new); api "$PJ" POST /push/devices "$(sub "$S1")"; eq "Gerät eintragen -> 200 mit Id und Kennung" "$CODE:$(echo "$BODY" | J "len(d['tag'])")" "200:16"
D1=$(echo "$BODY" | J "d['id']")
api "$PJ" POST /push/devices "$(sub "$S1")"; eq "dieselbe Adresse noch einmal -> dasselbe Gerät" "$(echo "$BODY" | J "d['id']"):$(pdev)" "$D1:1"
eq "Zeitzone des Geräts gespeichert" "$(psql_ "SELECT tz FROM push_prefs WHERE user_id='$PAULA'")" "Europe/Vienna"
api "$PJ" PUT /push/prefs '{"off":[],"quiet":{"night":true,"from":1440,"to":0,"weekend":false}}'; eq "Ruhezeit außerhalb des Tages -> 400" "$CODE" 400
api "$PJ" PUT /push/prefs '{"off":["comment"],"quiet":{"night":false,"from":1200,"to":420,"weekend":false}}'; eq "Kommentare gibt es nicht als Push-Anlass -> 400" "$CODE" 400
quiet() { api "$PJ" PUT /push/prefs "{\"off\":${2:-[]},\"quiet\":$1}"; }
quiet '{"night":false,"from":1200,"to":420,"weekend":false}'; eq "Ruhezeit für den Test ausschalten -> 204" "$CODE" 204
reset_win() { psql_ "UPDATE push_prefs SET loud_at=NULL, broke_at=NULL, sent=0, capped=false WHERE user_id='$PAULA'" >/dev/null; }
api "$A" PUT /cards/$P1/members/$PAULA; pwait 1
eq "Zuordnung -> eine Mitteilung: Kartentitel, Satz, mit Ton, Link zur Karte" "$(plog "(len(d), d[0]['payload']['t'], d[0]['payload']['b'], d[0]['payload']['silent'], d[0]['payload']['url'] == '/b/$PB?karte=$P1', d[0]['payload']['n'])")" "(1, 'Push A', 'alice hat dich zugeordnet', False, True, 1)"
eq "… VAPID mit Kontaktangabe, hohe Dringlichkeit, Thema = Karte, 24 h, aes128gcm" "$(plog "(d[0]['vapid']['sub'], d[0]['vapid']['aud'], d[0]['vapid']['exp'], d[0]['urgency'], d[0]['topic'] == '$P1'.replace('-',''), d[0]['ttl'], d[0]['encoding'])")" "('mailto:dev@pinak.invalid', 'https://localhost:8443', True, 'high', True, '86400', 'aes128gcm')"
eq "… Gerät: zuletzt zugestellt" "$(psql_ "SELECT last_ok_at IS NOT NULL FROM push_subscriptions WHERE id='$D1'")" t
api "$A" PUT /cards/$P2/members/$PAULA; sleep 1
eq "zweite Meldung im Zeitfenster -> keine Mitteilung (wird gesammelt)" "$(plog 'len(d)')" 1
api "$A" POST /cards/$P2/comments "{\"id\":\"$(nid)\",\"body\":\"@paula Geheimtext 4711\",\"mentions\":[\"$PAULA\"]}"; pwait 2
eq "Erwähnung durchbricht das Fenster einmal, ohne Kommentartext" "$(plog "(len(d), d[1]['payload']['t'], d[1]['payload']['b'], d[1]['payload']['silent'], 'Geheimtext' in json.dumps(d))")" "(2, 'Push B', 'alice hat dich erwähnt', False, False)"
api "$A" POST /cards/$P3/comments "{\"id\":\"$(nid)\",\"body\":\"@paula noch eins\",\"mentions\":[\"$PAULA\"]}"; sleep 1
eq "… eine zweite Erwähnung im selben Fenster wartet" "$(plog 'len(d)')" 2
psql_ "UPDATE push_prefs SET loud_at=now()-interval '11 minutes' WHERE user_id='$PAULA'; UPDATE notifications SET at=at-interval '11 minutes' WHERE user_id='$PAULA' AND push_at IS NULL; UPDATE push_subscriptions SET created_at=created_at-interval '1 hour' WHERE user_id='$PAULA'" >/dev/null
api "$A" PATCH /cards/$P1 '{"title":"Push A2"}'; pwait 3
eq "nach dem Fenster: beide Gesammelten still als eine Mitteilung" "$(plog "(len(d), d[2]['payload']['b'], d[2]['payload']['silent'], d[2]['payload']['tag'], d[2]['urgency'])")" "(3, '2 neue Benachrichtigungen', True, 'summary', 'normal')"
eq "… Titeländerung (Änderung) kommt nie als Push" "$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$PAULA' AND kind='title' AND push_at IS NULL")" 1
api "$A" POST /cards/$P1/comments "{\"id\":\"$(nid)\",\"body\":\"ohne Erwähnung\"}"; sleep 1
eq "… Kommentar ohne Erwähnung kommt nie als Push" "$(plog 'len(d)')" 3
reset_win; api "$A" POST /cards/$P1/comments "{\"id\":\"$(nid)\",\"body\":\"@paula\",\"mentions\":[\"$PAULA\"]}"; pwait 4
eq "Karte mit noch ungelesener Mitteilung: die neue ersetzt sie still" "$(plog "(len(d), d[3]['payload']['silent'], d[3]['payload']['tag'] == 'card-$P1')")" "(4, True, True)"
api "$PJ" POST /notifications/read "{\"cardId\":\"$P1\"}"; reset_win; api "$A" POST /cards/$P1/comments "{\"id\":\"$(nid)\",\"body\":\"@paula\",\"mentions\":[\"$PAULA\"]}"; pwait 5
eq "… gelesen: die nächste wieder mit Ton" "$(plog "d[4]['payload']['silent']")" False
reset_win; api "$PJ" GET "/notifications/count?seen=1"
api "$A" PUT /cards/$P4/members/$PAULA; sleep 1
eq "Pinak sichtbar offen (?seen=1): keine Mitteilung, auch nicht später" "$(plog 'len(d)'):$(psql_ "SELECT push_at IS NOT NULL FROM notifications WHERE user_id='$PAULA' AND card_id='$P4'")" "5:t"
api "$PJ" POST /push/away; eq "Pinak verlassen -> 204" "$CODE" 204
quiet '{"night":true,"from":0,"to":1439,"weekend":true}'; api "$A" PUT /cards/$P5/members/$PAULA; sleep 1
eq "Ruhezeit: keine Mitteilung, nichts nachgeholt" "$(plog 'len(d)'):$(psql_ "SELECT push_at IS NOT NULL FROM notifications WHERE user_id='$PAULA' AND card_id='$P5'")" "5:t"
quiet '{"night":false,"from":1200,"to":420,"weekend":false}' '["member"]'; api "$A" PUT /cards/$P6/members/$PAULA; sleep 1
eq "Anlass „Zuordnung“ per Push aus: keine Mitteilung, Meldung in Pinak bleibt" "$(plog 'len(d)'):$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$PAULA' AND card_id='$P6'")" "5:1"
quiet '{"night":false,"from":1200,"to":420,"weekend":false}'
psql_ "UPDATE push_prefs SET sent=10, capped=false, loud_at=NULL, day=(now() AT TIME ZONE 'Europe/Vienna')::date WHERE user_id='$PAULA'" >/dev/null
api "$A" PUT /cards/$P7/members/$PAULA; pwait 6
eq "Tagesgrenze erreicht: einmal still „weitere in Pinak“" "$(plog "(len(d), d[5]['payload']['tag'], d[5]['payload']['silent'], 'keine Mitteilungen mehr' in d[5]['payload']['b'])")" "(6, 'cap', True, True)"
api "$A" PUT /cards/$P8/members/$PAULA; sleep 1; eq "… danach heute nichts mehr" "$(plog 'len(d)')" 6
psql_ "UPDATE push_prefs SET day=day-1 WHERE user_id='$PAULA'" >/dev/null; api "$A" PUT /cards/$P9/members/$PAULA; pwait 7
eq "… am nächsten Tag zählt es neu" "$(plog "(len(d), d[6]['payload']['t'], d[6]['payload']['silent'])")" "(7, 'Push I', False)"
api "$PJ" POST /push/devices/$D1/test; pwait 8; eq "Testmitteilung an das eigene Gerät -> 204, kommt an" "$CODE:$(plog "d[7]['payload']['tag']")" "204:test"
api "$A" POST /push/devices/$D1/test; eq "… an ein fremdes Gerät -> 404" "$CODE" 404
api "$PJ" PUT /me/lang '{"lang":"en"}'; api "$PJ" POST /push/devices/$D1/test; pwait 9
eq "Push in der Sprache der Person (Englisch gewählt)" "$(plog "d[-1]['payload']['b']")" "Test notification: push notifications arrive on this device."
api "$PJ" PUT /me/lang '{"lang":null}'
SG=$(pm '/new?mode=gone'); api "$PJ" POST /push/devices "$(sub "$SG")"; eq "zweites Gerät -> 2 Geräte" "$(pdev)" 2
reset_win; api "$A" DELETE /cards/$P9/members/$PAULA; api "$A" PUT /cards/$P9/members/$PAULA
for i in $(seq 1 30); do [ "$(pdev)" = 1 ] && break; sleep 0.2; done
eq "Dienst meldet 410 -> dieses Abo entfernt, das andere Gerät hat sie bekommen" "$(pdev):$(plog "sorted(x['status'] for x in d[-2:])")" "1:[201, 410]"
SB=$(pm '/new?mode=busy'); api "$PJ" POST /push/devices "$(sub "$SB")"; SBID=$(echo "$SB" | J "d['endpoint'].split('/')[-1]")
reset_win; api "$PJ" POST /notifications/read '{"all":true}'; api "$A" DELETE /cards/$P8/members/$PAULA; api "$A" PUT /cards/$P8/members/$PAULA
for i in $(seq 1 40); do [ "$(plog "[x['status'] for x in d if x['id']=='$SBID']")" = "[429, 201]" ] && break; sleep 0.2; done
eq "Dienst überlastet (429 mit Retry-After) -> ein zweiter Versuch kommt an" "$(plog "[x['status'] for x in d if x['id']=='$SBID']")" "[429, 201]"
for i in $(seq 1 8); do api "$PJ" POST /push/devices "$(sub "$(pm /new)")"; done; eq "bis zu 10 Geräte" "$CODE:$(pdev)" "200:10"
api "$PJ" POST /push/devices "$(sub "$(pm /new)")"; eq "11. Gerät -> 409 push-devices" "$CODE:$(echo "$BODY" | J "d['code']")" "409:push-devices"
api "$Bo" POST /push/devices "$(sub "$S1")"; eq "gleiche Adresse bei anderer Person (Gerät gewechselt) -> gehört jetzt ihr" "$CODE:$(pdev):$(psql_ "SELECT count(*) FROM push_subscriptions WHERE user_id='$BOB'")" "200:9:1"
api "$PJ" POST /push/forget "$(echo "$SB" | J "json.dumps({'endpoint': d['endpoint']})")"; eq "dieses Gerät austragen (Abmelden) -> weg" "$CODE:$(pdev)" "204:8"
api "$PJ" DELETE /push/devices/$(api "$PJ" GET /push; echo "$BODY" | J "d['devices'][0]['id']"); eq "Gerät entfernen -> weg" "$CODE:$(pdev)" "204:7"
api "$Bo" DELETE /push/devices/$(api "$PJ" GET /push; echo "$BODY" | J "d['devices'][0]['id']"); eq "… fremdes Gerät entfernen: ohne Wirkung" "$(pdev)" 7
psql_ "DELETE FROM push_subscriptions; DELETE FROM boards WHERE id='$PB'; DELETE FROM users WHERE id='$PAULA'" >/dev/null; docker exec $PCT sh -c 'pkill -f push-mock.mjs; rm -f /tmp/key.pem' >/dev/null 2>&1 # paula stört sonst spätere Vorschlagslisten

echo "== Eingabevalidierung (zod)"
api "$A" PATCH /cards/$C1 '{"due":"2026-10-24T12:00:00Z"}'; eq "Fälligkeit gültig" "$CODE" 204
api "$A" GET /cards/$C1; eq "Fälligkeit gespeichert" "$(echo "$BODY" | J "d['card']['due'][:10]")" 2026-10-24
api "$A" PATCH /cards/$C1 '{"due":null}'; eq "Fälligkeit löschen" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"due":"morgen"}'; eq "Fälligkeit ungültig -> 400" "$CODE" 400
api "$A" PATCH /cards/$C1 '{"title":""}'; eq "leerer Titel -> 400" "$CODE" 400
# NUL-Zeichen speichert Postgres nicht: vorher 500 mit Fehler im Protokoll
api "$A" PATCH /cards/$C1 '{"title":"a\u0000b"}'; eq "NUL im Titel -> 400 invalid" "$CODE:$(echo "$BODY" | J "d['code']")" "400:invalid"
api "$A" POST /cards/$C1/comments '{"body":"x\u0000"}'; eq "NUL im Kommentar -> 400" "$CODE" 400
eq "NUL in der Suche -> 400" "$(code -b "$A" "$B/api/search?q=a%00b")" 400
# Beschreibung an der Grenze mit Zeichen aus 3 Bytes (mit Basis-Prüfung): über 256 KB im Body (vorher 400 wegen der allgemeinen Body-Grenze)
api "$A" PATCH /cards/$C1 '{"description":""}'
python3 -I -c "import json; d='<p>'+'€'*99993+'</p>'; print(json.dumps({'description': d, 'base': {'description': ''}}, ensure_ascii=False))" > $T/long.json
eq "Beschreibung mit 100.000 Zeichen à 3 Bytes (über 256 KB) -> 204" "$(curl -s -m 15 -o /dev/null -w '%{http_code}' -b "$A" -X PATCH -H 'x-requested-with: pinak' -H 'content-type: application/json' --data-binary @$T/long.json $B/api/cards/$C1)" 204
eq "… gespeichert" "$(psql_ "SELECT length(description) FROM cards WHERE id='$C1'")" 100000
python3 -I -c "import json; print(json.dumps({'description': '<p>'+'€'*99994+'</p>'}, ensure_ascii=False))" > $T/long.json
eq "… ein Zeichen mehr -> 400" "$(curl -s -m 15 -o /dev/null -w '%{http_code}' -b "$A" -X PATCH -H 'x-requested-with: pinak' -H 'content-type: application/json' --data-binary @$T/long.json $B/api/cards/$C1)" 400
api "$A" PATCH /cards/$C1 '{"description":""}'
api "$A" PUT /boards/$BID/prefs '{"listWidth":300}'; eq "Listenbreite gültig" "$CODE" 204
api "$A" PUT /boards/$BID/prefs '{"listWidth":9999}'; eq "Listenbreite zu groß -> 400" "$CODE" 400
api "$A" PUT /boards/$BID/prefs '{"listWidth":null}'; eq "Listenbreite null" "$CODE" 204
api "$A" PATCH /boards/$BID '{"bg":"blue","cardBg":"#aabbcc","listsLocked":false}'; eq "Board-Design gültig" "$CODE" 204
api "$A" PATCH /boards/$BID '{"cardBg":"nicht gültig!"}'; eq "Farbe ungültig -> 400" "$CODE" 400
api "$A" PATCH /boards/$BID '{"cardBg":"blau","cardFg":null}'; eq "Kartenfarbe als Voreinstellung" "$CODE" 204
api "$A" GET /boards/$BID; eq "Voreinstellung gespeichert" "$(echo "$BODY" | J "d['board']['cardBg']")" blau
api "$A" PATCH /boards/$BID '{"cardBg":null}'; eq "Kartenfarbe zurücksetzen" "$CODE" 204
api "$A" POST /boards/$BID/members '{"email":"kein-email","role":"editor"}'; eq "E-Mail ungültig -> 400" "$CODE" 400
api "$A" POST /boards/$BID/members '{"email":"x@test.local","role":"admin"}'; eq "Rolle ungültig -> 400" "$CODE" 400
CU=$(python3 -I -c "import uuid;print(uuid.uuid4())")
api "$A" POST /lists/$LID/cards "{\"title\":\"Offline-Karte\",\"id\":\"$CU\"}"; eq "Karte mit Client-UUID" "$CODE" 200
api "$A" POST /lists/$LID/cards "{\"title\":\"Doppelt\",\"id\":\"$CU\"}"; eq "gleiche Client-UUID idempotent" "$CODE" 200
echo "-- Kennungen und Positionen"
api "$A" POST /boards "{\"name\":\"Kennungen\",\"projectId\":\"$PRJ\"}"; KB=$(echo "$BODY" | J "d['id']"); api "$A" GET /boards/$KB; KL=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$A" POST /lists/$L2/cards "{\"title\":\"Wieder\",\"id\":\"$CU\"}"; eq "gleiche Client-UUID über eine andere Liste desselben Boards: bestätigt" "$CODE:$(echo "$BODY" | J "d['id']")" "200:$CU"
api "$A" POST /lists/$KL/cards "{\"title\":\"Fremd\",\"id\":\"$CU\"}"; eq "Client-UUID einer Karte aus einem anderen Board -> 400 (verrät die Karte nicht)" "$CODE:$(echo "$BODY" | J "d['code']")" "400:invalid"
eq "… die Karte bleibt, wo sie war" "$(dbq0 "SELECT l.board_id FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id='$CU'")" "$BID"
api "$A" POST /boards/$KB/lists "{\"name\":\"Fremd\",\"id\":\"$LID\"}"; eq "Client-UUID einer Liste aus einem anderen Board -> 400" "$CODE" 400
KL2=$(python3 -I -c "import uuid;print(uuid.uuid4())"); api "$A" POST /boards/$KB/lists "{\"name\":\"Neu\",\"id\":\"$KL2\"}"; api "$A" POST /boards/$KB/lists "{\"name\":\"Neu\",\"id\":\"$KL2\"}"; eq "gleiche Client-UUID einer Liste im selben Board idempotent" "$CODE" 200
api "$A" POST /lists/$KL/cards '{"title":"Pos"}'; KC=$(echo "$BODY" | J "d['id']")
api "$A" PATCH /cards/$KC '{"pos":1e308}'; eq "Kartenposition 1e308 -> 400" "$CODE" 400
api "$A" PATCH /cards/$KC '{"pos":1000000000000}'; eq "Kartenposition 1e12 (Grenze) -> 204" "$CODE" 204
api "$A" PATCH /lists/$KL '{"pos":-1e13}'; eq "Listenposition -1e13 -> 400" "$CODE" 400
api "$A" POST /boards/$KB/labels '{"name":"P","color":"#112233"}'; KLB=$(echo "$BODY" | J "d['id']")
api "$A" PATCH /labels/$KLB '{"pos":1e300}'; eq "Labelposition 1e300 -> 400" "$CODE" 400
api "$A" POST /boards/$KB/label-groups '{"name":"G"}'; KG=$(echo "$BODY" | J "d['id']")
api "$A" PATCH /label-groups/$KG '{"pos":1e300}'; eq "Gruppenposition 1e300 -> 400" "$CODE" 400
api "$A" PATCH /cards/$KC '{"title":"xy Kurzwortsuche"}'; api "$A" POST /cards/$KC/comments '{"body":"qq notiert"}'
srch() { api "$A" GET "/search?boardId=$KB&q=$1"; echo "$BODY" | J "len(d), [h.get('inComment', False) for h in d]"; }
eq "Suche mit kurzem Wort (2 Zeichen, ohne Trigramm-Index) findet die Karte" "$(srch xy)" "1 [False]"
eq "… zusammen mit einem langen Wort" "$(srch 'xy+kurzwortsuche')" "1 [False]"
eq "… kurzes Wort nur im Kommentar" "$(srch 'qq+kurzwortsuche')" "1 [True]"
eq "… kurzes Wort, das nicht vorkommt" "$(srch 'xz+kurzwortsuche')" "0 []"
api "$A" DELETE /boards/$KB; eq "… Testboard entfernt" "$CODE" 204

echo "== Labels, Checklisten, Zeiterfassung"
api "$A" POST /boards/$BID/labels '{"name":"L","color":"#112233"}'; LB=$(echo "$BODY" | J "d['id']")
api "$A" PUT /cards/$C1/labels/$LB; eq "Label zuordnen" "$CODE" 204
api "$A" POST /cards/$C1/checklists '{"title":"Todo"}'; eq "Checkliste" "$CODE" 204
api "$A" POST /cards/$C1/timer/start; eq "Timer start" "$CODE" 204
api "$A" POST /cards/$C1/timer/stop;  eq "Timer stop" "$CODE" 204
ET=$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$BID | tr -d '\r' | awk -F': ' 'tolower($1)=="etag"{print $2}')
api "$A" POST /cards/$C1/timer/stop; eq "Timer stoppen ohne laufenden Timer: Board unverändert (304)" "$CODE $(code -b "$A" -H "If-None-Match: $ET" $B/api/boards/$BID)" "204 304"
# gleichzeitige Starts (Doppelklick, zwei Geräte): alle 204, danach genau ein laufender Timer
for i in 1 2 3 4 5; do curl -s -m 10 -o /dev/null -w '%{http_code}' -b "$A" -H 'x-requested-with: pinak' -X POST $B/api/cards/$C1/timer/start > $T/ts$i & done; wait
eq "5 gleichzeitige Timer-Starts -> alle 204" "$(cat $T/ts1 $T/ts2 $T/ts3 $T/ts4 $T/ts5)" "204204204204204"
api "$A" GET /cards/$C1; eq "danach genau ein laufender Timer" "$(echo "$BODY" | J "sum(1 for t in d['timeEntries'] if t['endedAt'] is None)")" 1
api "$A" POST /cards/$C1/timer/stop
echo "== Parallele Bearbeitung (Basis-Prüfung bei Titel/Beschreibung)"
api "$A" PATCH /cards/$C1 '{"description":"<p>Eins</p>"}'; eq "Beschreibung setzen (ohne Basis, wie bisher)" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"description":"<p>Eins</p><p>Zwei</p>","base":{"description":"<p>Eins</p>"}}'; eq "mit passender Basis -> 204" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"description":"<p>Alice</p>","base":{"description":"<p>Eins</p>"}}'; eq "veraltete Basis -> 409" "$CODE" 409
eq "409 nennt Feld und aktuellen Stand" "$(echo "$BODY" | J "d['error']+'|'+d['field']+'|'+d['current']")" "conflict|description|<p>Eins</p><p>Zwei</p>"
api "$A" GET /cards/$C1; eq "bei 409 bleibt der gespeicherte Wert unverändert" "$(echo "$BODY" | J "d['card']['description']")" "<p>Eins</p><p>Zwei</p>"
api "$A" PATCH /cards/$C1 '{"description":"<p>Drei</p>","base":{"description":"<p onclick=\"x()\">Eins</p><p>Zwei</p>"}}'; eq "Basis wird wie beim Speichern bereinigt verglichen -> 204" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"description":"<p>Vier</p>"}'; eq "ohne Basis weiterhin: letzter gewinnt -> 204" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"title":"Titel A","base":{"title":"Karte 1"}}'; eq "Titel mit passender Basis -> 204" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"title":"Titel B","base":{"title":"Karte 1"}}'; eq "Titel mit veralteter Basis -> 409" "$CODE" 409
eq "409 für den Titel nennt Feld und Stand" "$(echo "$BODY" | J "d['field']+'|'+d['current']")" "title|Titel A"
api "$A" PATCH /cards/$C1 '{"title":"Titel C","base":{"title":"  Titel A  "}}'; eq "Titel-Basis wird getrimmt verglichen -> 204" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"title":"Titel D","description":"<p>Fünf</p>","base":{"title":"Titel C","description":"<p>falsch</p>"}}'; eq "mehrere Felder: ein veraltetes genügt -> 409, nichts wird geschrieben" "$CODE" 409
api "$A" GET /cards/$C1; eq "nichts geschrieben" "$(echo "$BODY" | J "d['card']['title']+'|'+d['card']['description']")" "Titel C|<p>Vier</p>"
api "$A" PATCH /cards/$C1 '{"dueDone":true,"base":{"title":"egal"}}'; eq "Basis ohne passendes Feld wird ignoriert -> 204" "$CODE" 204
api "$A" PATCH /cards/$C1 '{"dueDone":false}'
api "$A" PATCH /cards/$C1 '{"title":"x","base":{"title":1}}'; eq "ungültige Basis -> 400" "$CODE" 400
api "$A" PATCH /cards/00000000-0000-4000-8000-000000000000 '{"title":"x","base":{"title":"y"}}'; eq "unbekannte Karte -> 404" "$CODE" 404
api "$A" PATCH /cards/$C1 '{"title":"Karte 1"}'

echo "== Zeiteinträge nachtragen und korrigieren"
ts() { python3 -I -c "import datetime as d,sys; print((d.datetime.now(d.timezone.utc)+d.timedelta(minutes=float(sys.argv[1]))).strftime('%Y-%m-%dT%H:%M:%S.000Z'))" "$1"; }
S1=$(ts -300); E1=$(ts -240)
api "$A" POST /cards/$C1/time-entries "{\"startedAt\":\"$S1\",\"endedAt\":\"$E1\"}"; eq "Zeit nachtragen" "$CODE" 204
api "$A" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -270)\",\"endedAt\":\"$(ts -250)\"}"; eq "Überschneidung -> 409 time-overlap" "$CODE:$(echo "$BODY" | J "d['code']")" "409:time-overlap"
api "$A" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -100)\",\"endedAt\":\"$(ts -200)\"}"; eq "Ende vor Beginn -> 400" "$CODE" 400
api "$A" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -10)\",\"endedAt\":\"$(ts 120)\"}"; eq "Ende in der Zukunft -> 400" "$CODE" 400
api "$A" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -3000)\",\"endedAt\":\"$(ts -1500)\"}"; eq "länger als 24 Stunden -> 400" "$CODE" 400
api "$A" POST /cards/$C1/time-entries '{"startedAt":"gestern","endedAt":"heute"}'; eq "ungültiges Datum -> 400" "$CODE" 400
PS=$(ts -2900) PE=$(ts -2890); for i in 1 2 3 4 5; do curl -s -m 10 -o /dev/null -w '%{http_code}' -b "$A" -H 'x-requested-with: pinak' -H 'content-type: application/json' -X POST -d "{\"startedAt\":\"$PS\",\"endedAt\":\"$PE\"}" $B/api/cards/$C1/time-entries > $T/te$i & done; wait
eq "5 gleichzeitige gleiche Nachträge: genau einer gespeichert, die anderen 409" "$(cat $T/te1 $T/te2 $T/te3 $T/te4 $T/te5 | fold -w3 | sort | uniq -c | awk '{print $2"x"$1}' | paste -sd' ')" "204x1 409x4"
api "$A" GET /cards/$C1; TE=$(echo "$BODY" | J "[e['id'] for e in d['timeEntries'] if e['endedAt'] and e['startedAt'][:16]=='${S1:0:16}'][0]")
api "$A" PATCH /time-entries/$TE "{\"endedAt\":\"$(ts -230)\"}"; eq "Eintrag korrigieren" "$CODE" 204
api "$A" PATCH /time-entries/$TE "{\"startedAt\":\"$(ts -100)\"}"; eq "Beginn nach Ende -> 400" "$CODE" 400
api "$A" PATCH /time-entries/$TE '{}'; eq "nichts zu ändern -> 400" "$CODE" 400
api "$A" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -200)\",\"endedAt\":\"$(ts -190)\"}"
api "$A" PATCH /time-entries/$TE "{\"endedAt\":\"$(ts -195)\"}"; eq "Korrektur darf andere Einträge nicht überlappen -> 409" "$CODE" 409
api "$A" POST /cards/$C1/timer/start
api "$A" GET /cards/$C1; RUN=$(echo "$BODY" | J "[e['id'] for e in d['timeEntries'] if not e['endedAt']][0]")
sleep 1.2; api "$A" PATCH /time-entries/$RUN "{\"endedAt\":\"$(ts 0)\"}"; eq "laufenden Timer mit Ende beenden" "$CODE" 204
api "$A" GET /cards/$C1; eq "kein Timer läuft mehr" "$(echo "$BODY" | J "len([e for e in d['timeEntries'] if not e['endedAt']])")" 0
api "$A" GET /cards/$C2; eq "ohne laufenden Timer: myTimer ist leer" "$(echo "$BODY" | J "d['myTimer']")" None
api "$A" POST /cards/$C1/timer/start
api "$A" GET /cards/$C2; eq "Timer läuft auf anderer Karte: myTimer nennt deren Titel" "$(echo "$BODY" | J "d['myTimer']['title']")" "Karte 1"
api "$A" GET /cards/$C1; eq "auf der eigenen Karte kein myTimer" "$(echo "$BODY" | J "d['myTimer']")" None
api "$A" POST /cards/$C1/timer/stop

echo "== Anhänge"
echo "Hallo Welt" > $T/x.txt
UP=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/x.txt;type=text/plain" $B/api/cards/$C1/attachments); AID=$(echo "$UP" | J "d['id']")
[ -n "$AID" ] && ok "Upload" || ko "Upload ($UP)"
# Dateityp vom Browser nur in der Form typ/untertyp, kleingeschrieben; sonst application/octet-stream
MIDS=""; for ty in 'Image/PNG' "image/$(printf 'a%.0s' $(seq 1 300))" 'kein-typ'; do MIDS="$MIDS $(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -H 'X-Forwarded-For: 10.89.0.7' -F "file=@$T/x.txt;type=$ty" $B/api/cards/$C1/attachments | J "d['id']")"; done
eq "Dateityp: normalisiert bzw. application/octet-stream" "$(for m in $MIDS; do psql_ "SELECT mime FROM attachments WHERE id='$m'"; done | paste -sd,)" "image/png,application/octet-stream,application/octet-stream"
for m in $MIDS; do api "$A" DELETE /attachments/$m; done
H=$(curl -s -m 10 -b "$A" -D - -o $T/dl "$B/api/attachments/$AID/download")
echo "$H" | grep -qi 'content-disposition: attachment' && ok "Download als attachment" || ko "Download als attachment"
eq "Download-Inhalt" "$(cat $T/dl)" "Hallo Welt"
eq "Vorschau für Text -> 415" "$(code -b "$A" $B/api/attachments/$AID/preview)" 415
eq "bob (kein Mitglied) -> 404" "$(code -b "$Bo" $B/api/attachments/$AID/download)" 404
$DC exec -T pinak ls /data/uploads > $T/ls1 2>/dev/null; eq "1 Datei im Speicher" "$(grep -c . $T/ls1)" 1
printf '\xff\xd8\xff\xe0' > $T/th.jpg; head -c 2000 /dev/zero >> $T/th.jpg
head -c 1100000 /dev/zero > $T/big.jpg
thumb() { code -b "$A" -H 'x-requested-with: pinak' -F "file=@$1;type=image/jpeg" $B/api/attachments/$AID/thumb; }
eq "Vorschaubild über 1 MB -> 413" "$(thumb $T/big.jpg)" 413
dbq0 "UPDATE attachments SET uploaded_by='$BOB' WHERE id='$AID'" >/dev/null
eq "Vorschaubild für den Anhang einer anderen Person -> 403" "$(thumb $T/th.jpg)" 403
dbq0 "UPDATE attachments SET uploaded_by='$ALICE' WHERE id='$AID'" >/dev/null
eq "Vorschaubild (JPEG) speichern -> 204" "$(thumb $T/th.jpg)" 204
eq "… nur einmal: ein zweites -> 403" "$(thumb $T/th.jpg)" 403
eq "… das erste bleibt" "$(curl -s -m 10 -b "$A" -o /dev/null -w '%{http_code}:%{size_download}' $B/api/attachments/$AID/thumb)" "200:$(stat -c %s $T/th.jpg)"
api "$A" DELETE /attachments/$AID; eq "Anhang löschen" "$CODE" 204
$DC exec -T pinak ls /data/uploads > $T/ls2 2>/dev/null; eq "Datei entfernt" "$(grep -c . $T/ls2)" 0
MID=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/x.txt;type=text/plain" $B/api/cards/$C1/attachments | J "d['id']")
$DC exec -T pinak sh -c "printf kurz > /data/uploads/$MID"
eq "Download: Länge von der Datei selbst (weicht die Datenbank ab, hängt nichts)" "$(curl -s -m 5 -b "$A" -o $T/dl2 -w '%{http_code}:%{size_download}' $B/api/attachments/$MID/download):$(cat $T/dl2)" "200:4:kurz"
$DC exec -T pinak sh -c "rm -f /data/uploads/$MID"
eq "Download: Datei fehlt -> 404 statt 500" "$(code -b "$A" $B/api/attachments/$MID/download)" 404
api "$A" DELETE /attachments/$MID
echo "-- Bilder auf der Karte"
printf '\x89PNG\r\n\x1a\n' > $T/p.png; head -c 200 /dev/zero >> $T/p.png
IMG=(); for i in 1 2 3 4 5; do IMG+=("$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/p.png;type=image/png;filename=b$i.png" $B/api/cards/$C1/attachments | J "d['id']")"); done
TXA=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/x.txt;type=text/plain" $B/api/cards/$C1/attachments | J "d['id']")
imgs() { api "$A" GET /boards/$BID; echo "$BODY" | J "([c for c in d['cards'] if c['id']=='$C1'][0]['images'], [c for c in d['cards'] if c['id']=='$C1'][0]['nimg'])"; }
eq "Standard: kein Bild auf der Karte, nimg zählt alle" "$(imgs)" "([], 5)"
api "$A" GET /cards/$C1; eq "Karte liefert onCard je Anhang (Standard false)" "$(echo "$BODY" | J "sorted(set(a['onCard'] for a in d['attachments']))")" "[False]"
for i in 3 0; do api "$A" PATCH /attachments/${IMG[$i]} '{"onCard":true}'; done; eq "Bild auswählen -> 204" "$CODE" 204
eq "… nur die gewählten auf der Karte, in der Reihenfolge der Anhänge" "$(imgs)" "(['${IMG[0]}', '${IMG[3]}'], 5)"
api "$A" GET /boards/$BID/details; eq "… /details liefert onCard" "$(echo "$BODY" | J "sum(1 for c in d if c['card']['id']=='$C1' for a in c['attachments'] if a.get('onCard'))")" 2
api "$A" PATCH /attachments/$TXA '{"onCard":true}'; eq "Datei (kein Bild) -> 400 not-image" "$CODE:$(echo "$BODY" | J "d['code']")" "400:not-image"
api "$A" PATCH /attachments/${IMG[0]} '{"onCard":"ja"}'; eq "ungültiger Wert -> 400" "$CODE" 400
for i in 1 2; do api "$A" PATCH /attachments/${IMG[$i]} '{"onCard":true}'; done
api "$A" PATCH /attachments/${IMG[4]} '{"onCard":true}'; eq "5. Bild -> 409 max-on-card" "$CODE:$(echo "$BODY" | J "d['code']+'|'+str(d['max'])")" "409:max-on-card|4"
api "$A" PATCH /attachments/${IMG[1]} '{"onCard":true}'; eq "schon gewähltes erneut wählen bei 4 -> 204" "$CODE" 204
api "$A" PATCH /attachments/${IMG[1]} '{"onCard":false}'; eq "abwählen -> 204" "$CODE" 204
for i in 1 4; do curl -s -m 10 -o /dev/null -w '%{http_code}\n' -b "$A" -H 'x-requested-with: pinak' -H 'content-type: application/json' -X PATCH -d '{"onCard":true}' $B/api/attachments/${IMG[$i]} & done > $T/par; wait
eq "zwei gleichzeitig für den letzten Platz: einer 204, einer 409" "$(sort $T/par | tr '\n' ' ')" "204 409 "
eq "… höchstens 4 gewählt" "$(dbq0 "SELECT count(*) FROM attachments WHERE card_id='$C1' AND on_card")" 4
eq "bob (kein Mitglied) -> 404" "$(code -b "$Bo" -H 'x-requested-with: pinak' -H 'content-type: application/json' -X PATCH -d '{"onCard":false}' $B/api/attachments/${IMG[0]})" 404
api "$A" POST /boards/$BID/members "{\"userId\":\"$BOB\",\"role\":\"viewer\"}"
eq "bob (Betrachter) -> 404" "$(code -b "$Bo" -H 'x-requested-with: pinak' -H 'content-type: application/json' -X PATCH -d '{"onCard":false}' $B/api/attachments/${IMG[0]})" 404
api "$A" PATCH /boards/$BID/members/$BOB '{"role":"editor"}'
eq "bob (Bearbeiter) wählt ab -> 204" "$(code -b "$Bo" -H 'x-requested-with: pinak' -H 'content-type: application/json' -X PATCH -d '{"onCard":false}' $B/api/attachments/${IMG[0]})" 204
api "$A" DELETE /boards/$BID/members/$BOB >/dev/null
for a in "${IMG[@]}" $TXA; do api "$A" DELETE /attachments/$a; done
eq "… Testbilder entfernt" "$(dbq0 "SELECT count(*) FROM attachments WHERE card_id='$C1'")" 0
echo "-- Upload-Rate-Limit (30/min)"
last=0; for i in $(seq 1 32); do last=$(curl -s -m 15 -o /dev/null -w '%{http_code}' -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/x.txt;type=text/plain" $B/api/cards/$C1/attachments); done
eq "32. Upload in einer Minute -> 429" "$last" 429

echo "== Hintergrundbilder"
{ printf 'RIFF\x00\x00\x00\x00WEBPVP8 '; head -c 3000 /dev/urandom; } > $T/bg.webp
{ printf 'GIF89a'; head -c 100 /dev/zero; } > $T/bg.gif
{ printf 'RIFF\x00\x00\x00\x00WEBPVP8 '; head -c 4300000 /dev/urandom; } > $T/bg-big.webp
bgup() { curl -s -m 20 -o $T/bgr -w '%{http_code}' -b "$1" -H 'x-requested-with: pinak' -F "file=@$3;type=image/webp" "$B/api/boards/${4:-$BID}/background?for=$2"; }
inup() { $DC exec -T pinak ls /data/uploads 2>/dev/null | grep -c "$1"; }
eq "Bild für alle hochladen (Projektleitung) -> 200" "$(bgup "$A" board $T/bg.webp)" 200; BGA=$(J "d['id']" < $T/bgr)
api "$A" GET /boards/$BID; eq "… gleich gewählt und im Board genannt" "$(echo "$BODY" | J "(d['board']['bg'], d['board']['bgImage'] == '$BGA')")" "('image', True)"
eq "… ausgeliefert als WebP, inline mit Sandbox, lange cachebar" "$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/backgrounds/$BGA | grep -ciE '^content-type: image/webp|^content-security-policy: .*sandbox|^cache-control: private, max-age=31536000, immutable')" 3
eq "bob (kein Mitglied): Bild -> 404" "$(code -b "$Bo" $B/api/backgrounds/$BGA)" 404
eq "bob (kein Mitglied): eigenes Bild hochladen -> 404" "$(bgup "$Bo" me $T/bg.webp)" 404
api "$A" POST /boards/$BID/members "{\"userId\":\"$BOB\",\"role\":\"viewer\"}"
eq "bob (Betrachter): Bild für alle -> 404 (nur Projektleitung)" "$(bgup "$Bo" board $T/bg.webp)" 404
eq "bob (Betrachter): eigenes Bild -> 200" "$(bgup "$Bo" me $T/bg.webp)" 200; BGB=$(J "d['id']" < $T/bgr)
api "$Bo" GET /boards/$BID; eq "… bob sieht sein Bild als eigene Wahl und das Bild des Boards" "$(echo "$BODY" | J "(d['prefs']['bg'], d['prefs']['bgImage'] == '$BGB', d['board']['bgImage'] == '$BGA')")" "('image', True, True)"
eq "… bob lädt das Bild des Boards" "$(code -b "$Bo" $B/api/backgrounds/$BGA)" 200
eq "… alice sieht bobs Bild nicht (404)" "$(code -b "$A" $B/api/backgrounds/$BGB)" 404
api "$A" GET /boards/$BID; eq "… und bekommt es nicht im Board genannt" "$(echo "$BODY" | J "d['prefs']['bgImage']")" None
eq "GIF -> 400 (nur WebP oder JPEG)" "$(bgup "$A" board $T/bg.gif)" 400
eq "über 4 MB -> 413" "$(bgup "$A" board $T/bg-big.webp)" 413
eq "ohne gültiges for -> 400" "$(bgup "$A" alle $T/bg.webp)" 400
eq "neues Bild für alle ersetzt das alte -> 200" "$(bgup "$A" board $T/bg.webp)" 200; BGA2=$(J "d['id']" < $T/bgr)
eq "… alte Datei und Zeile weg, eine Zeile je Board und Person" "$(inup $BGA)$(dbq0 "SELECT count(*) FROM backgrounds WHERE board_id='$BID' AND user_id IS NULL")" 01
api "$Bo" DELETE "/boards/$BID/background?for=me"; eq "bob entfernt sein Bild -> 204" "$CODE" 204
api "$Bo" GET /boards/$BID; eq "… Wahl zurück auf Vorgabe, Datei weg" "$(echo "$BODY" | J "(d['prefs']['bg'], d['prefs']['bgImage'])")$(inup $BGB)" "(None, None)0"
api "$Bo" DELETE "/boards/$BID/background?for=board"; eq "bob darf das Bild für alle nicht entfernen -> 404" "$CODE" 404
api "$A" DELETE /boards/$BID/members/$BOB >/dev/null
api "$A" DELETE "/boards/$BID/background?for=board"; eq "Projektleitung entfernt das Bild für alle -> 204" "$CODE" 204
api "$A" GET /boards/$BID; eq "… Board ohne Hintergrund, Datei weg" "$(echo "$BODY" | J "(d['board']['bg'], d['board']['bgImage'])")$(inup $BGA2)" "(None, None)0"
api "$A" POST /boards "{\"name\":\"Bild weg\",\"projectId\":\"$PRJ\"}"; BGX=$(echo "$BODY" | J "d['id']")
bgup "$A" board $T/bg.webp $BGX >/dev/null; BGF=$(J "d['id']" < $T/bgr)
api "$A" DELETE /boards/$BGX; eq "Board löschen entfernt auch die Hintergrundbilder (Zeile und Datei)" "$(dbq0 "SELECT count(*) FROM backgrounds WHERE id='$BGF'")$(inup $BGF)" 00

echo "== Mitglieder-Vorschläge (Autovervollständigung)"
CJ=$T/c.jar; login carol "$CJ"; api "$CJ" GET /me; CAROL=$(echo "$BODY" | J "d['id']")
names() { echo "$BODY" | J "[u['name'] for u in d]"; }
api "$A" GET "/boards/$BID/member-suggestions?q=bo"; eq "Suche „bo“ findet nur bob" "$(names)" "['bob']"
api "$A" GET "/boards/$BID/member-suggestions?q=CAROL@TEST"; eq "Suche in der E-Mail, ohne Beachtung der Schreibweise" "$(names)" "['carol']"
api "$A" GET "/boards/$BID/member-suggestions?q="; eq "ohne Eingabe: alle Nicht-Mitglieder, sortiert" "$(names)" "['bob', 'carol']"
api "$A" GET "/boards/$BID/member-suggestions?q=%25"; eq "„%“ ist kein Platzhalter" "$(names)" "[]"
api "$A" GET "/boards/$BID/member-suggestions?q=_"; eq "„_“ ist kein Platzhalter" "$(names)" "[]"
api "$A" GET "/boards/$BID/member-suggestions?q=zzzz"; eq "keine Treffer -> leere Liste" "$(names)" "[]"
api "$Bo" GET "/boards/$BID/member-suggestions?q=a"; eq "Nicht-Mitglied bekommt keine Vorschläge (403)" "$CODE" 403
api "$A" POST /boards/$BID/members "{\"userId\":\"$CAROL\",\"role\":\"viewer\"}"; eq "Einladen per Benutzer-ID" "$CODE" 204
api "$A" GET "/boards/$BID/member-suggestions?q=car"; eq "Mitglieder tauchen nicht mehr auf" "$(names)" "[]"
api "$A" POST /boards/$BID/members '{"userId":"4a8b1f0e-1111-4222-8333-944444444444","role":"viewer"}'; eq "unbekannte Benutzer-ID -> 404" "$CODE" 404
api "$A" POST /boards/$BID/members '{"role":"viewer"}'; eq "weder E-Mail noch ID -> 400" "$CODE" 400
api "$A" DELETE /boards/$BID/members/$CAROL; eq "carol wieder entfernen" "$CODE" 204

echo "== Board-Icon, Label-Reihenfolge und -Nutzung"
api "$A" PATCH /boards/$BID '{"icon":"rocket"}'; eq "Icon setzen" "$CODE" 204
api "$A" PATCH /boards/$BID '{"listsLocked":true}'; eq "Board sperren" "$CODE" 204
api "$A" PATCH /boards/$BID '{"name":"Umbenannt"}'; eq "gesperrt: Umbenennen bleibt möglich" "$CODE" 204
api "$A" PATCH /boards/$BID '{"icon":"rocket"}'; eq "gesperrt: Icon ändern bleibt möglich" "$CODE" 204
api "$A" PATCH /boards/$BID '{"name":"Umbenannt","listsLocked":false}'; eq "Entsperren und Umbenennen in einem Schritt" "$CODE" 204
api "$A" GET /boards/$BID; eq "Icon im Board" "$(echo "$BODY" | J "d['board']['icon']")" rocket
api "$A" GET /boards; eq "Icon und Hintergrund in der Boardliste" "$(echo "$BODY" | J "[b['icon'] for b in d if b['id']=='$BID'][0]")" rocket
api "$A" PATCH /boards/$BID '{"icon":"Kein Icon!"}'; eq "ungültiger Icon-Name -> 400" "$CODE" 400
api "$A" PATCH /boards/$BID '{"icon":null}'; eq "Icon entfernen" "$CODE" 204
api "$A" PATCH /boards/$BID '{"iconBg":"orange"}'; eq "Icon-Farbe setzen" "$CODE" 204
api "$A" GET /boards/$BID; eq "Icon-Farbe im Board" "$(echo "$BODY" | J "d['board']['iconBg']")" orange
api "$A" GET /boards; eq "Icon-Farbe in der Boardliste" "$(echo "$BODY" | J "[b['iconBg'] for b in d if b['id']=='$BID'][0]")" orange
api "$A" PATCH /boards/$BID '{"iconBg":"neon"}'; eq "unbekannte Icon-Farbe -> 400" "$CODE" 400
api "$A" PATCH /boards/$BID '{"iconBg":"braun"}'; eq "Icon-Farbe Braun" "$CODE" 204
api "$A" PATCH /boards/$BID '{"iconBg":null}'; eq "Icon-Farbe entfernen gibt es nicht mehr (kein Automatisch) -> 400" "$CODE" 400
api "$A" GET /boards/$BID; eq "… Farbe bleibt" "$(echo "$BODY" | J "d['board']['iconBg']")" braun
# neue Boards: die im Projekt am wenigsten genutzte Icon-Farbe, bei Gleichstand Blau, Grün, Orange, …
api "$A" POST /projects '{"name":"Icon-Farben"}'; IPRJ=$(echo "$BODY" | J "d['id']"); IB=()
for n in 1 2 3; do api "$A" POST /boards "{\"name\":\"Kachel $n\",\"projectId\":\"$IPRJ\"}"; IB+=("$(echo "$BODY" | J "d['id']")"); done
icons() { api "$A" GET /projects/$IPRJ; echo "$BODY" | J "[b['iconBg'] for b in d['boards']]"; }
eq "neue Boards bekommen verschiedene Icon-Farben" "$(icons)" "['blau', 'gruen', 'orange']"
api "$A" PATCH /boards/${IB[0]} '{"iconBg":"gruen"}'; api "$A" POST /boards "{\"name\":\"Kachel 4\",\"projectId\":\"$IPRJ\"}"; IB+=("$(echo "$BODY" | J "d['id']")")
eq "… die am wenigsten genutzte zuerst (Blau wieder frei)" "$(icons)" "['gruen', 'gruen', 'orange', 'blau']"
for x in "${IB[@]}"; do api "$A" DELETE /boards/$x; done; api "$A" DELETE /projects/$IPRJ; eq "Testprojekt aufgeräumt" "$CODE" 204

echo "== Label-Gruppen (exklusiv: höchstens ein Label je Karte)"
api "$A" POST /boards/$BID/label-groups '{"name":"Priorität"}'; eq "Gruppe anlegen" "$CODE" 200; G1=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$BID/label-groups '{"name":""}'; eq "Gruppe ohne Namen -> 400" "$CODE" 400
api "$A" POST /boards/$BID2/label-groups '{"name":"Fremd"}'; GF=$(echo "$BODY" | J "d['id']")
mk() { api "$A" POST /boards/$BID/labels "{\"name\":\"$1\",\"color\":\"#112233\"${2:+,\"groupId\":\"$2\"}}"; echo "$BODY" | J "d['id']"; }
PH=$(mk Hoch $G1); PM=$(mk Mittel $G1); PN=$(mk Niedrig $G1); PX=$(mk Extra)
api "$A" POST /boards/$BID/labels "{\"name\":\"X\",\"color\":\"#112233\",\"groupId\":\"$GF\"}"; eq "Label mit Gruppe eines anderen Boards -> 400" "$CODE" 400
api "$A" PATCH /labels/$PX "{\"groupId\":\"$GF\"}"; eq "Label in Gruppe eines anderen Boards verschieben -> 400" "$CODE" 400
gl() { api "$A" GET /cards/$1; echo "$BODY" | J "sorted(x for x in d['labelIds'] if x in '$PH $PM $PN $PX'.split())" | tr -d "' "; }
api "$A" PUT /cards/$C1/labels/$PM; api "$A" PUT /cards/$C1/labels/$PN; api "$A" PUT /cards/$C1/labels/$PX
eq "nicht exklusiv: mehrere Labels einer Gruppe" "$(gl $C1)" "$(python3 -I -c "print(sorted(['$PM','$PN','$PX']))" | tr -d "' ")"
api "$A" GET /boards/$BID; eq "Board liefert Gruppen und groupId" "$(echo "$BODY" | J "[(g['name'], g['exclusive'], 'noneLabel' in g) for g in d['labelGroups']], [l['groupId']=='$G1' for l in d['labels'] if l['id'] in ('$PH','$PX')]")" "[('Priorität', False, False)] [True, False]"
eq "Gruppenlabels vor Labels ohne Gruppe" "$(echo "$BODY" | J "[l['name'] for l in d['labels'] if l['id'] in '$PH $PM $PN $PX'.split()]")" "['Hoch', 'Mittel', 'Niedrig', 'Extra']"
api "$A" PATCH /label-groups/$G1 '{"exclusive":true}'; eq "exklusiv schalten" "$CODE" 204
eq "Einschalten bereinigt: das erste nach Reihenfolge bleibt, fremde Gruppen unberührt" "$(gl $C1)" "$(python3 -I -c "print(sorted(['$PM','$PX']))" | tr -d "' ")"
api "$A" PUT /cards/$C1/labels/$PH; eq "exklusives Label setzen" "$CODE" 204
eq "… ersetzt das bisherige der Gruppe" "$(gl $C1)" "$(python3 -I -c "print(sorted(['$PH','$PX']))" | tr -d "' ")"
api "$A" DELETE /cards/$C1/labels/$PH; eq "„keins“: Label entfernen" "$(gl $C1)" "[$PX]"
for l in $PH $PM $PN $PH $PM $PN; do curl -s -m 10 -o /dev/null -b "$A" -H 'x-requested-with: pinak' -X PUT $B/api/cards/$C2/labels/$l & done; wait
eq "6 gleichzeitige Zuordnungen -> genau ein Label der Gruppe" "$(api "$A" GET /cards/$C2; echo "$BODY" | J "len([x for x in d['labelIds'] if x in '$PH $PM $PN'.split()])")" 1
api "$A" DELETE /cards/$C2/labels/$PH; api "$A" DELETE /cards/$C2/labels/$PM; api "$A" DELETE /cards/$C2/labels/$PN
api "$A" PUT /cards/$C2/labels/$PM; api "$A" PUT /cards/$C2/labels/$PX
api "$A" PATCH /labels/$PX "{\"groupId\":\"$G1\"}"; eq "Label in exklusive Gruppe verschieben" "$CODE" 204
eq "… Karte behält das bisherige Label der Gruppe" "$(gl $C2)" "[$PM]"
eq "… und das verschobene steht am Ende der Gruppe" "$(api "$A" GET /boards/$BID; echo "$BODY" | J "[l['name'] for l in d['labels'] if l['groupId']=='$G1']")" "['Hoch', 'Mittel', 'Niedrig', 'Extra']"
api "$A" PATCH /labels/$PX '{"groupId":null}'; eq "Label aus der Gruppe nehmen" "$CODE" 204
api "$A" POST /boards/$BID/label-groups '{"name":"Zweite"}'; G2=$(echo "$BODY" | J "d['id']")
api "$A" PATCH /label-groups/$G2 '{"pos":1}'; eq "Gruppen ordnen" "$(api "$A" GET /boards/$BID; echo "$BODY" | J "[g['name'] for g in d['labelGroups']]")" "['Zweite', 'Priorität']"
api "$A" PATCH /label-groups/$G1 '{"noneLabel":"Ohne Priorität"}'; eq "Text für „keins“ (entfallen) wird ignoriert" "$CODE:$(api "$A" GET /boards/$BID; echo "$BODY" | J "any('noneLabel' in g for g in d['labelGroups'])")" "204:False"
api "$A" DELETE /label-groups/$G1; eq "Gruppe löschen" "$CODE" 204
eq "… Labels bleiben ohne Gruppe, Zuordnungen bleiben" "$(api "$A" GET /boards/$BID; echo "$BODY" | J "sorted(l['groupId'] is None for l in d['labels'] if l['id'] in '$PH $PM $PN'.split())"):$(gl $C2)" "[True, True, True]:[$PM]"
for n in $(seq 2 21); do api "$A" POST /boards/$BID/label-groups "{\"name\":\"G$n\"}"; done; eq "höchstens 20 Gruppen je Board" "$CODE" 409
api "$A" GET /boards/$BID; for g in $(echo "$BODY" | J "' '.join(g['id'] for g in d['labelGroups'])"); do api "$A" DELETE /label-groups/$g; done
for l in $PH $PM $PN $PX; do api "$A" DELETE /labels/$l; done
api "$A" DELETE /label-groups/$GF; eq "Testgruppen aufgeräumt" "$CODE" 204

echo "== Meine Ansicht: eigene Farben je Person und Board"
api "$A" POST /boards/$BID/members "{\"userId\":\"$CAROL\",\"role\":\"viewer\"}"
api "$A" PATCH /boards/$BID '{"bg":"minze","cardBg":"blau"}'
api "$CJ" PUT /boards/$BID/prefs '{"listWidth":320}'; eq "Betrachterin setzt die Listenbreite" "$CODE" 204
api "$CJ" PUT /boards/$BID/prefs '{"bg":"nacht","cardBg":"none"}'; eq "… und eigene Farben" "$CODE" 204
prefs() { api "$1" GET /boards/$BID; echo "$BODY" | J "d['prefs']['listWidth'], d['prefs']['bg'], d['prefs']['cardBg'], d['board']['bg']"; }
eq "eigene Farben gespeichert, Listenbreite bleibt, Board unverändert" "$(prefs "$CJ")" "320 nacht none minze"
eq "die Projektleitung sieht die Vorgabe (keine fremden Vorlieben)" "$(prefs "$A")" "None None None minze"
api "$CJ" PUT /boards/$BID/prefs '{"cardBg":null}'; eq "nur eine Farbe zurücksetzen (wie das Board)" "$(prefs "$CJ")" "320 nacht None minze"
api "$CJ" PUT /boards/$BID/prefs '{"bg":"Nicht gültig!"}'; eq "ungültiger Farbschlüssel -> 400" "$CODE" 400
api "$CJ" PUT /boards/$BID/prefs '{"cardBg":"#aabbcc"}'; eq "freie Farbwerte gibt es hier nicht -> 400" "$CODE" 400
api "$CJ" PUT /boards/$BID/prefs '{}'; eq "leere Anfrage ändert nichts" "$(prefs "$CJ")" "320 nacht None minze"
api "$CJ" PATCH /boards/$BID '{"bg":"nacht"}'; eq "die Vorgabe für alle bleibt der Projektleitung vorbehalten" "$CODE" 404
api "$CJ" PUT /boards/$BID2/prefs '{"bg":"nacht"}'; eq "fremdes Board -> 404" "$CODE" 404
api "$A" PATCH /boards/$BID '{"listStyle":"glass"}'; eq "Listen als Glas (Vorgabe für alle)" "$CODE" 204
api "$CJ" PUT /boards/$BID/prefs '{"listStyle":"solid"}'; eq "Betrachterin wählt für sich deckend" "$CODE" 204
ls_() { api "$1" GET /boards/$BID; echo "$BODY" | J "d['board']['listStyle'], d['prefs']['listStyle']"; }
eq "… gespeichert, Vorgabe bleibt" "$(ls_ "$CJ")" "glass solid"
api "$CJ" PUT /boards/$BID/prefs '{"listStyle":null}'; eq "… zurück zur Vorgabe" "$(ls_ "$CJ")" "glass None"
api "$CJ" PUT /boards/$BID/prefs '{"listStyle":"milchig"}'; eq "unbekannter Listenstil (eigene Wahl) -> 400" "$CODE" 400
api "$A" PATCH /boards/$BID '{"listStyle":"milchig"}'; eq "unbekannter Listenstil (Vorgabe) -> 400" "$CODE" 400
api "$CJ" PATCH /boards/$BID '{"listStyle":"glass"}'; eq "Vorgabe für die Listen nur durch die Projektleitung" "$CODE" 404
api "$A" PATCH /boards/$BID '{"listStyle":null}'; eq "Vorgabe zurück auf deckend" "$(ls_ "$CJ")" "None None"
api "$A" DELETE /boards/$BID/members/$CAROL; api "$A" PATCH /boards/$BID '{"bg":null,"cardBg":null}'
api "$A" POST /boards/$BID/labels '{"name":"Eins","color":"#112233"}'; L1=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$BID/labels '{"name":"Zwei","color":"#112233"}'; L2=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$BID/labels '{"name":"Drei","color":"#112233"}'; L3=$(echo "$BODY" | J "d['id']")
lbl() { api "$A" GET /boards/$BID; echo "$BODY" | J "[l['name'] for l in d['labels'] if l['name'] in ('Eins','Zwei','Drei')]"; }
eq "neue Labels stehen in Anlege-Reihenfolge" "$(lbl)" "['Eins', 'Zwei', 'Drei']"
api "$A" GET /boards/$BID; P1=$(echo "$BODY" | J "[l['pos'] for l in d['labels'] if l['name']=='Eins'][0]")
api "$A" PATCH /labels/$L3 "{\"pos\":$(python3 -I -c "print($P1 - 1)")}"; eq "Label verschieben (pos)" "$CODE" 204
eq "Reihenfolge geändert" "$(lbl)" "['Drei', 'Eins', 'Zwei']"
api "$A" PUT /cards/$C1/labels/$L2; api "$A" PUT /cards/$C2/labels/$L2
api "$A" GET /boards/$BID; eq "Nutzung wird gezählt (2 Karten)" "$(echo "$BODY" | J "[l['uses'] for l in d['labels'] if l['name']=='Zwei'][0]")" 2
api "$A" DELETE /labels/$L1; api "$A" DELETE /labels/$L2; api "$A" DELETE /labels/$L3

echo "== Avatar-Farben je Person (in allen Boards gleich)"
api "$A" POST /boards "{\"name\":\"Farben\",\"projectId\":\"$PRJ\"}"; FB=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Farben 2\",\"projectId\":\"$PRJ\"}"; FB2=$(echo "$BODY" | J "d['id']")
colors() { api "$A" GET /boards/$1; echo "$BODY" | J "{m['name']: m['color'] for m in d['members']}"; }
DJ=$T/d.jar; login dave "$DJ"
for au in bob carol dave; do api "$A" POST /boards/$FB/members "{\"email\":\"$au@test.local\",\"role\":\"editor\"}"; done
for au in dave carol; do api "$A" POST /boards/$FB2/members "{\"email\":\"$au@test.local\",\"role\":\"viewer\"}"; done
AC1=$(colors $FB); AC2=$(colors $FB2)
api "$A" GET /boards/$FB
eq "alle vier Personen haben eine Farbe (0 bis 15)" "$(echo "$BODY" | J "all(isinstance(m['color'], int) and 0 <= m['color'] < 16 for m in d['members'])")" True
eq "vier Personen, vier verschiedene Farben" "$(echo "$BODY" | J "len({m['color'] for m in d['members']})")" 4
eq "dave und carol haben im zweiten Board dieselbe Farbe wie im ersten" "$(echo "$AC1 $AC2" | python3 -I -c "
import sys,ast
t=sys.stdin.read().replace('} {','}|{').split('|'); a,b=ast.literal_eval(t[0]),ast.literal_eval(t[1]); print(all(a[k]==b[k] for k in b))")" True
api "$A" DELETE /boards/$FB/members/$BOB
eq "Austritt aus einem Board ändert keine Farbe" "$(colors $FB2)" "$AC2"
api "$A" POST /boards/$FB/members '{"email":"bob@test.local","role":"viewer"}'
eq "Wiedereintritt: gleiche Farben wie vorher" "$(colors $FB)" "$AC1"
api "$A" GET /me; ME_COLOR=$(echo "$BODY" | J "d['color']")
eq "/api/me liefert dieselbe Farbe wie die Mitgliederliste" "$(echo "$AC1" | grep -o "'alice': [0-9]*" | grep -o '[0-9]*$')" "$ME_COLOR"
api "$A" DELETE /boards/$FB; eq "Test-Board löschen" "$CODE" 204; api "$A" DELETE /boards/$FB2; eq "Test-Board 2 löschen" "$CODE" 204
# weitere Benutzer direkt anlegen (die Anmeldung ist auf 20 Versuche pro Minute begrenzt)
$DC exec -T db psql -U pinak -q -c "INSERT INTO users(sub,name,email,color) SELECT 'u'||g, 'u'||g, 'u'||g||'@test.local', g % 16 FROM generate_series(1,15) g" >/dev/null

echo "== Personen im Board, fremde Zeiten nur durch die Projektleitung (mit Vermerk)"
api "$A" POST /boards/$BID/members '{"email":"bob@test.local","role":"editor"}'; eq "bob einladen" "$CODE" 204
api "$Bo" PATCH /time-entries/$TE "{\"endedAt\":\"$(ts -231)\"}"; eq "Bearbeiter darf fremden Eintrag nicht ändern -> 403" "$CODE" 403
api "$Bo" DELETE /time-entries/$TE; eq "Bearbeiter darf fremden Eintrag nicht löschen -> 403" "$CODE" 403
api "$Bo" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -400)\",\"endedAt\":\"$(ts -380)\",\"userId\":\"$ALICE\"}"; eq "Bearbeiter darf keine Zeit für andere eintragen -> 403" "$CODE" 403
api "$Bo" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -400)\",\"endedAt\":\"$(ts -380)\"}"; eq "Bearbeiter trägt eigene Zeit nach" "$CODE" 204
api "$A" GET /cards/$C1; BE=$(echo "$BODY" | J "[e['id'] for e in d['timeEntries'] if e['name']=='bob'][0]")
eq "eigener Eintrag ohne Vermerk" "$(echo "$BODY" | J "[e['editedBy'] for e in d['timeEntries'] if e['id']=='$BE'][0]")" None
api "$A" PATCH /time-entries/$BE "{\"endedAt\":\"$(ts -385)\"}"; eq "Projektleitung korrigiert Eintrag eines anderen" "$CODE" 204
api "$Bo" GET /cards/$C1; eq "… mit Vermerk „geändert von alice“ (auch für bob sichtbar)" "$(echo "$BODY" | J "[(e['editedBy'], e['editedAt'] is not None) for e in d['timeEntries'] if e['id']=='$BE'][0]")" "('alice', True)"
api "$Bo" GET /boards/$BID/details; eq "… auch in den Board-Details (Offline)" "$(echo "$BODY" | J "[e['editedBy'] for c in d for e in c['timeEntries'] if e['id']=='$BE'][0]")" alice
api "$Bo" PATCH /time-entries/$BE "{\"endedAt\":\"$(ts -386)\"}"; api "$Bo" GET /cards/$C1; eq "ändert die Person selbst, entfällt der Vermerk" "$(echo "$BODY" | J "[(e['editedBy'], e['editedAt']) for e in d['timeEntries'] if e['id']=='$BE'][0]")" "(None, None)"
api "$A" DELETE /time-entries/$BE; eq "Projektleitung löscht Eintrag eines anderen" "$CODE" 204
api "$A" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -400)\",\"endedAt\":\"$(ts -385)\",\"userId\":\"$BOB\"}"; eq "Projektleitung stellt Eintrag für Bob wieder her (Rückgängig)" "$CODE" 204
api "$A" GET /cards/$C1; eq "… mit Vermerk" "$(echo "$BODY" | J "[e['editedBy'] for e in d['timeEntries'] if e['name']=='bob'][0]")" alice
echo "-- Zeiten sieht jede Person nur von sich, die Projektleitung alle"
api "$A" POST /cards/$C1/timer/start
api "$Bo" GET /cards/$C1; eq "Karte: Bearbeiter sieht nur eigene Einträge" "$(echo "$BODY" | J "str(len(d['timeEntries'])>0)+'|'+str(all(e['userId']=='$BOB' for e in d['timeEntries']))")" "True|True"
api "$A" GET /cards/$C1; eq "Karte: Projektleitung sieht alle" "$(echo "$BODY" | J "sorted(set(e['name'] for e in d['timeEntries']))")" "['alice', 'bob']"
SB=$(dbq0 "SELECT COALESCE(sum(extract(epoch from (ended_at-started_at))),0)::int FROM time_entries WHERE card_id='$C1' AND user_id='$BOB' AND ended_at IS NOT NULL")
SA=$(dbq0 "SELECT COALESCE(sum(extract(epoch from (ended_at-started_at))),0)::int FROM time_entries WHERE card_id='$C1' AND ended_at IS NOT NULL")
api "$Bo" GET /boards/$BID; eq "Board: Bearbeiter sieht nur eigene Zeit und keinen fremden Timer" "$(echo "$BODY" | J "[str(c['timeSec'])+'|'+str(len(c['running'])) for c in d['cards'] if c['id']=='$C1'][0]")" "$SB|0"
api "$A" GET /boards/$BID; eq "Board: Projektleitung sieht Gesamtzeit und den laufenden Timer" "$(echo "$BODY" | J "[str(c['timeSec'])+'|'+str(len(c['running'])) for c in d['cards'] if c['id']=='$C1'][0]")" "$SA|1"
api "$Bo" GET /boards/$BID/details; eq "Board-Details (Offline): nur eigene Einträge" "$(echo "$BODY" | J "str(sum(len(c['timeEntries']) for c in d)>0)+'|'+str(all(e['userId']=='$BOB' for c in d for e in c['timeEntries']))")" "True|True"
api "$A" POST /cards/$C1/timer/stop
api "$Bo" GET /boards/$BID; eq "bob sieht Board" "$CODE" 200
eq "… als Bearbeiter" "$(echo "$BODY" | J "d['role']+'|'+str(d['lead'])")" "editor|False"
api "$A" GET /boards/$BID; eq "die Projektleitung steht ohne Eintrag als lead in der Personenliste" "$(echo "$BODY" | J "d['role']+'|'+str(d['lead'])+'|'+[m['role'] for m in d['members'] if m['userId']=='$ALICE'][0]")" "lead|True|lead"
api "$Bo" POST /boards/$BID/members '{"email":"carol@test.local","role":"viewer"}'; eq "Bearbeiter darf nicht einladen" "$CODE" 403
api "$A" POST /boards/$BID/members '{"email":"carol@test.local","role":"owner"}'; eq "Rolle Eigentümer gibt es nicht mehr -> 400" "$CODE" 400
api "$A" PATCH /boards/$BID/members/$BOB '{"role":"owner"}'; eq "… auch nicht beim Ändern -> 400" "$CODE" 400
api "$A" POST /boards/$BID/members "{\"userId\":\"$ALICE\",\"role\":\"editor\"}"; eq "Projektleitung lässt sich nicht ins Board aufnehmen (ist schon dabei) -> 409" "$CODE:$(echo "$BODY" | J "d['code']")" "409:is-lead"
api "$A" DELETE /boards/$BID/members/$ALICE; eq "Projektleitung hat keinen Eintrag zum Entfernen -> 404" "$CODE" 404
api "$Bo" POST /cards/$C1/timer/start; eq "bob startet als Bearbeiter einen Timer" "$CODE" 204
api "$A" PATCH /boards/$BID/members/$BOB '{"role":"viewer"}'; eq "Projektleitung stuft bob zum Betrachter" "$CODE" 204
api "$Bo" POST /lists/$LID/cards '{"title":"nein"}'; eq "… Betrachter darf keine Karte anlegen" "$CODE" 404
api "$Bo" POST /cards/$C1/timer/start; eq "… Betrachter darf keinen Timer starten" "$CODE" 404
api "$Bo" POST /cards/$C1/timer/stop; eq "… den eigenen laufenden Timer aber stoppen" "$CODE:$(dbq0 "SELECT count(*) FROM time_entries WHERE user_id='$BOB' AND ended_at IS NULL")" "204:0"
api "$A" PATCH /boards/$BID/members/$BOB '{"role":"editor"}'
api "$A" PUT /cards/$C1/members/$BOB; api "$Bo" POST /cards/$C1/timer/start
api "$Bo" DELETE /boards/$BID/members/$BOB; eq "bob verlässt das Board selbst" "$CODE" 204
api "$Bo" GET /boards/$BID; eq "… und sieht es nicht mehr" "$CODE" 404
eq "… Zuordnung zur Karte weg, Timer beendet" "$(api "$A" GET /cards/$C1; echo "$BODY" | J "'$BOB' in d['memberIds']"):$(dbq0 "SELECT count(*) FROM time_entries WHERE user_id='$BOB' AND ended_at IS NULL")" "False:0"
api "$A" POST /boards/$BID/members '{"email":"bob@test.local","role":"editor"}'; eq "bob wieder aufnehmen" "$CODE" 204
echo "-- Board mit ETag: unverändert 304, jede Änderung, persönliche Einstellung, andere Person oder Stufe ergibt 200"
etag() { curl -s -m 10 -D - -o /dev/null "$@" | tr -d '\r' | sed -n 's/^etag: //Ip'; }
rev() { curl -s -m 10 -o /dev/null -w '%{http_code}' -H "if-none-match: $2" "${@:3}" "$B/api/boards/$1"; }
E1=$(etag -b "$A" $B/api/boards/$BID)
[ -n "$E1" ] && ok "Board liefert ein ETag" || ko "Board liefert ein ETag"
eq "… mit Cache-Control private, no-cache" "$(curl -s -m 10 -D - -o /dev/null -b "$A" $B/api/boards/$BID | tr -d '\r' | sed -n 's/^cache-control: //Ip')" "private, no-cache"
eq "unverändert mit If-None-Match -> 304" "$(rev $BID "$E1" -b "$A")" 304
eq "anderes ETag -> 200" "$(rev $BID '"x"' -b "$A")" 200
api "$A" PATCH /boards/$BID '{"dueSoonHours":12}'; eq "„Bald fällig“ geändert: altes ETag -> 200 (neuer Stand)" "$(rev $BID "$E1" -b "$A")" 200
api "$A" PATCH /boards/$BID '{"dueSoonHours":null}'; E1=$(etag -b "$A" $B/api/boards/$BID)
eq "dasselbe ETag als andere Person (bob) -> 200" "$(rev $BID "$E1" -b "$Bo")" 200
api "$A" GET /cards/$C1; TT=$(echo "$BODY" | J "d['card']['title']"); api "$A" PATCH /cards/$C1 '{"title":"ETag geändert"}'
eq "nach einer Änderung an einer Karte -> 200" "$(rev $BID "$E1" -b "$A")" 200
E2=$(etag -b "$A" $B/api/boards/$BID); eq "… neues ETag, damit wieder 304" "$(rev $BID "$E2" -b "$A")" 304
api "$A" PUT /boards/$BID/prefs '{"listWidth":300}'
eq "nach einer persönlichen Einstellung -> 200" "$(rev $BID "$E2" -b "$A")" 200
E3=$(etag -b "$A" $B/api/boards/$BID); api "$A" PUT /lists/$LID/prefs '{"sort":"due_asc"}'
eq "nach Sortieren einer Liste (nur für mich) -> 200" "$(rev $BID "$E3" -b "$A")" 200
api "$A" PUT /lists/$LID/prefs '{"sort":null}'; api "$A" PUT /boards/$BID/prefs '{"listWidth":null}'
api "$A" PATCH /cards/$C1 "{\"title\":\"$TT\"}"
EB=$(etag -b "$Bo" $B/api/boards/$BID); api "$A" PATCH /boards/$BID/members/$BOB '{"role":"viewer"}'
eq "bob wird Betrachter: sein altes ETag gilt nicht mehr -> 200" "$(rev $BID "$EB" -b "$Bo")" 200
eq "… und die Antwort nennt die neue Rolle" "$(api "$Bo" GET /boards/$BID; echo "$BODY" | J "d['role']")" viewer
api "$A" PATCH /boards/$BID/members/$BOB '{"role":"editor"}'

echo "== Zeiterfassung je Projekt ein/aus"
NTE=$(dbq0 "SELECT count(*) FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id WHERE l.board_id='$BID'")
api "$Bo" POST /cards/$C1/timer/start
api "$A" GET /projects/$PRJ; eq "Projekt nennt der Leitung die laufenden Timer" "$(echo "$BODY" | J "str(d['timeTracking'])+'|'+str(d['runningTimers'])")" "True|1"
api "$Bo" PATCH /projects/$PRJ '{"timeTracking":false}'; eq "Bearbeiter darf die Zeiterfassung nicht schalten -> 403" "$CODE" 403
api "$A" PATCH /projects/$PRJ '{}'; eq "nichts zu ändern -> 400" "$CODE" 400
api "$A" PATCH /projects/$PRJ '{"timeTracking":"nein"}'; eq "ungültiger Wert -> 400" "$CODE" 400
api "$A" PATCH /projects/$PRJ '{"timeTracking":false}'; eq "Projektleitung schaltet die Zeiterfassung aus" "$CODE" 204
eq "… laufende Timer beendet, kein Eintrag gelöscht" "$(dbq0 "SELECT count(*) FILTER (WHERE t.ended_at IS NULL)||'|'||count(*) FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id WHERE l.board_id='$BID'")" "0|$((NTE+1))"
api "$Bo" GET /boards/$BID; eq "Board: timeTracking aus, keine Zeiten an den Karten" "$(echo "$BODY" | J "str(d['timeTracking'])+'|'+str(sum(c['timeSec'] for c in d['cards']))+'|'+str(sum(len(c['running']) for c in d['cards']))")" "False|0|0"
api "$Bo" GET /cards/$C1; eq "Karte: keine Zeiteinträge" "$(echo "$BODY" | J "len(d['timeEntries'])")" 0
api "$Bo" GET /boards/$BID/details; eq "Board-Details (Offline): keine Zeiteinträge" "$(echo "$BODY" | J "sum(len(c['timeEntries']) for c in d)")" 0
api "$Bo" POST /cards/$C1/timer/start; eq "Timer starten -> 409 time-off" "$CODE:$(echo "$BODY" | J "d['code']")" "409:time-off"
api "$Bo" POST /cards/$C1/time-entries "{\"startedAt\":\"$(ts -50)\",\"endedAt\":\"$(ts -40)\"}"; eq "Zeit nachtragen -> 409" "$CODE" 409
api "$A" PATCH /time-entries/$TE "{\"endedAt\":\"$(ts -232)\"}"; eq "Eintrag ändern -> 409" "$CODE" 409
api "$A" DELETE /time-entries/$TE; eq "Eintrag löschen -> 409" "$CODE" 409
api "$Bo" POST /cards/$C1/timer/stop; eq "Stoppen geht immer" "$CODE" 204
api "$A" PATCH /projects/$PRJ '{"timeTracking":true}'; eq "wieder einschalten" "$CODE" 204
api "$A" GET /cards/$C1; eq "… alle Einträge wieder da" "$(echo "$BODY" | J "len(d['timeEntries'])")" "$((NTE+1))"
api "$Bo" POST /cards/$C1/timer/start; eq "… Timer starten geht wieder" "$CODE" 204
api "$Bo" POST /cards/$C1/timer/stop
# Start und Ausschalten gleichzeitig: danach läuft im ausgeschalteten Projekt nie ein Timer (Projektzeile gesperrt)
race=""
for i in 1 2 3 4 5; do
  api "$A" PATCH /projects/$PRJ '{"timeTracking":true}'
  curl -s -m 10 -o /dev/null -b "$Bo" -H 'x-requested-with: pinak' -X POST $B/api/cards/$C1/timer/start & curl -s -m 10 -o /dev/null -b "$A" -H 'x-requested-with: pinak' -H 'content-type: application/json' -X PATCH -d '{"timeTracking":false}' $B/api/projects/$PRJ & wait
  race+=$(dbq0 "SELECT count(*) FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id WHERE l.board_id='$BID' AND t.ended_at IS NULL")
done
eq "5× Start und Ausschalten gleichzeitig: nie ein laufender Timer" "$race" 00000
api "$A" PATCH /projects/$PRJ '{"timeTracking":true}'
api "$A" PATCH /projects/$PRJ '{"name":"Smoke-Projekt"}'; eq "Umbenennen ändert die Zeiterfassung nicht" "$(api "$A" GET /projects/$PRJ; echo "$BODY" | J "d['timeTracking']")" True

echo "== Zeitauswertung: Meine Zeiten, Projektzeiten, Rechte, Schnitt über Mitternacht, Papierkorb, Personen aus"
rq() { python3 -I -c "import urllib.parse,sys; print(urllib.parse.urlencode(dict(a.split('=',1) for a in sys.argv[1:])))" "$@"; }
FR=$(ts -20000); TO=$(ts 60)
api "$A" GET "/time/report?$(rq scope=me from=$FR to=$TO tz=Europe/Vienna)"; eq "Meine Zeiten: 200, nur eigene" "$CODE:$(echo "$BODY" | J "all(f['u']=='$ALICE' for f in d['facts']) and len(d['facts'])>0")" "200:True"
api "$A" GET "/time/report?$(rq scope=project project=$PRJ from=$FR to=$TO tz=Europe/Vienna)"; eq "Projektzeiten der Leitung: mit Personen, auch bob" "$CODE:$(echo "$BODY" | J "str(d['people'])+'|'+str(any(f['u']=='$BOB' for f in d['facts']))")" "200:True|True"
api "$Bo" GET "/time/report?$(rq scope=project project=$PRJ from=$FR to=$TO tz=Europe/Vienna)"; eq "Projektzeiten für Bearbeiter -> 403 report-lead-only" "$CODE:$(echo "$BODY" | J "d['code']")" "403:report-lead-only"
api "$Bo" GET "/time/entries?$(rq scope=project project=$PRJ from=$FR to=$TO tz=Europe/Vienna)"; eq "Einträge des Projekts für Bearbeiter -> 403" "$CODE" 403
api "$Bo" GET "/time/report?$(rq scope=me from=$FR to=$TO tz=Europe/Vienna)"; eq "bob: Meine Zeiten nur eigene" "$CODE:$(echo "$BODY" | J "all(f['u']=='$BOB' for f in d['facts'])")" "200:True"
api "$Bo" GET /me; eq "/api/me: bob nur Meine Zeiten" "$(echo "$BODY" | J "str(d['timeViews']['mine'])+'|'+str(len(d['timeViews']['projects']))")" "True|0"
api "$A" GET /me; eq "/api/me: alice mit Projektzeiten" "$(echo "$BODY" | J "'$PRJ' in [p['id'] for p in d['timeViews']['projects']]")" True
api "$A" GET "/time/report?$(rq scope=me from=$TO to=$FR tz=Europe/Vienna)"; eq "Ende vor Beginn -> 400 report-range" "$CODE:$(echo "$BODY" | J "d['code']")" "400:report-range"
api "$A" GET "/time/report?$(rq scope=me from=2024-01-01T00:00:00Z to=2026-01-01T00:00:00Z tz=UTC)"; eq "Tage über mehr als 400 Tage -> 400" "$CODE" 400
api "$A" GET "/time/report?$(rq scope=me from=2024-01-01T00:00:00Z to=2026-01-01T00:00:00Z tz=UTC bucket=month)"; eq "… in Monaten erlaubt" "$CODE" 200
api "$A" GET "/time/report?$(rq scope=me from=$FR to=$TO tz=Mars/Basis)"; eq "unbekannte Zeitzone -> 400" "$CODE" 400
api "$A" GET "/time/report?$(rq scope=project from=$FR to=$TO tz=UTC)"; eq "Projektzeiten ohne Projekt -> 403" "$CODE" 403
eq "API-Schlüssel: Auswertung gesperrt" "$(code -H "Authorization: Bearer $K1" "$B/api/time/report?$(rq scope=me from=$FR to=$TO tz=UTC)")" 403
# Schnitt über Mitternacht in der Zeitzone des Geräts: 23:30–00:30 Wiener Zeit = je 30 min an zwei Tagen
api "$A" POST /lists/$LID/cards '{"title":"Auswertung Mitternacht"}'; RC=$(echo "$BODY" | J "d['id']")
api "$A" POST /cards/$RC/time-entries '{"startedAt":"2026-01-05T22:30:00Z","endedAt":"2026-01-05T23:30:00Z"}'; eq "Eintrag über Mitternacht nachgetragen" "$CODE" 204
api "$A" GET "/time/report?$(rq scope=me from=2026-01-04T23:00:00Z to=2026-01-06T23:00:00Z tz=Europe/Vienna)"; eq "Wien: je 30 min am 5. und 6. Jänner" "$(echo "$BODY" | J "sorted((f['d'],f['s'],f['m']) for f in d['facts'] if f['c']=='$RC')")" "[('2026-01-05', 1800, 1800), ('2026-01-06', 1800, 1800)]"
api "$A" GET "/time/report?$(rq scope=me from=2026-01-05T00:00:00Z to=2026-01-07T00:00:00Z tz=UTC)"; eq "UTC: ganze Stunde am 5. Jänner" "$(echo "$BODY" | J "[(f['d'],f['s']) for f in d['facts'] if f['c']=='$RC']")" "[('2026-01-05', 3600)]"
api "$A" GET "/time/report?$(rq scope=me from=2025-12-31T23:00:00Z to=2026-01-31T23:00:00Z tz=Europe/Vienna bucket=month)"; eq "Monate: eine Stunde im Jänner" "$(echo "$BODY" | J "[(f['d'],f['s']) for f in d['facts'] if f['c']=='$RC']")" "[('2026-01-01', 3600)]"
api "$A" GET "/time/report?$(rq scope=me from=2026-01-05T23:00:00Z to=2026-01-06T23:00:00Z tz=Europe/Vienna)"; eq "Zeitraum schneidet den Eintrag ab" "$(echo "$BODY" | J "[f['s'] for f in d['facts'] if f['c']=='$RC']")" "[1800]"
api "$A" GET "/time/entries?$(rq scope=me from=2026-01-04T23:00:00Z to=2026-01-06T23:00:00Z tz=Europe/Vienna card=$RC)"; eq "Einträge einer Karte" "$CODE:$(echo "$BODY" | J "len(d)")" "200:1"
# Papierkorb: Zeit fehlt in der Auswertung, wird aber genannt
api "$A" DELETE /cards/$RC
api "$A" GET "/time/report?$(rq scope=me from=2026-01-04T23:00:00Z to=2026-01-06T23:00:00Z tz=Europe/Vienna)"; eq "Karte im Papierkorb: nicht enthalten, als trashed genannt" "$(echo "$BODY" | J "str(any(f['c']=='$RC' for f in d['facts']))+'|'+str(d['trashed'])")" "False|3600"
api "$A" DELETE /trash/$RC; eq "… endgültig gelöscht (räumt für die folgenden Abschnitte auf)" "$CODE" 204
# Auswertung nach Personen aus
api "$Bo" PATCH /projects/$PRJ '{"reportPeople":false}'; eq "Bearbeiter darf „nach Personen“ nicht schalten -> 403" "$CODE" 403
api "$A" PATCH /projects/$PRJ '{"reportPeople":false}'; eq "Projektleitung schaltet „nach Personen“ aus" "$CODE" 204
api "$A" GET /projects/$PRJ; eq "… Projekt meldet reportPeople" "$(echo "$BODY" | J "d['reportPeople']")" False
api "$A" GET "/time/report?$(rq scope=project project=$PRJ from=$FR to=$TO tz=Europe/Vienna)"; eq "… Summen ohne Person, keine Personenliste" "$(echo "$BODY" | J "str(d['people'])+'|'+str(all(f['u'] is None for f in d['facts']))+'|'+str(len(d['users']))")" "False|True|0"
api "$A" GET "/time/entries?$(rq scope=project project=$PRJ from=$FR to=$TO tz=Europe/Vienna)"; eq "… Einträge des Projekts -> 403 report-people-off" "$CODE:$(echo "$BODY" | J "d['code']")" "403:report-people-off"
api "$A" GET "/time/report?$(rq scope=me from=$FR to=$TO tz=Europe/Vienna)"; eq "… Meine Zeiten unverändert" "$(echo "$BODY" | J "all(f['u']=='$ALICE' for f in d['facts'])")" True
api "$A" GET /cards/$C1; eq "… Kartendialog der Leitung zeigt weiter Namen" "$(echo "$BODY" | J "any(e['name']=='bob' for e in d['timeEntries'])")" True
api "$A" PATCH /projects/$PRJ '{"reportPeople":true}'
# Zeiterfassung aus: Projekt fällt aus beiden Sichten
api "$A" PATCH /projects/$PRJ '{"timeTracking":false}'
api "$A" GET "/time/report?$(rq scope=project project=$PRJ from=$FR to=$TO tz=Europe/Vienna)"; eq "Zeiterfassung aus: Projektzeiten -> 403" "$CODE" 403
api "$A" GET "/time/report?$(rq scope=me from=$FR to=$TO tz=Europe/Vienna)"; eq "… Meine Zeiten ohne das Projekt" "$(echo "$BODY" | J "any(c['board']=='$BID' for c in d['cards'])")" False
api "$A" GET /me; eq "… nicht mehr unter den Projekten der Auswertung" "$(echo "$BODY" | J "'$PRJ' in [p['id'] for p in d['timeViews']['projects']]")" False
api "$A" PATCH /projects/$PRJ '{"timeTracking":true}'

dbq() { $DC exec -T db psql -U pinak -Atc "$1"; }
echo "== Projekte und Rechte: Matrix über alle Routen (9 Akteure)"
# alice = Projektleitung (Gruppe + Projektrolle lead) von P; lead2 = zweite Projektleitung; pm/pv = im Board Bearbeiter/Betrachter;
# pn = nur in einem anderen Board des Projekts; ou = außerhalb; rl = Projektleiter (Gruppe), aber nur eines anderen Projekts; ad = Administrator (Gruppe), nicht im Projekt;
# fl = Projektrolle lead, aber nicht (mehr) in der Gruppe der Projektleiter (ruhende Leitung, wirkt nicht); tg = Wegwerf-Person, tg2 = Wegwerf-Person aus der Gruppe der Projektleiter
names=(alice lead2 pm pv pn ou rl ad fl); declare -A J ID LV GR
J[alice]=$A; LV=([alice]=3 [lead2]=3 [pm]=2 [pv]=1 [pn]=0 [ou]=0 [rl]=0 [ad]=0 [fl]=0)
GR=([lead2]='["pinak-projektleiter"]' [rl]='["pinak-projektleiter"]' [ad]='["pinak-admins"]' [tg2]='["pinak-projektleiter"]')
for n in lead2 pm pv pn ou rl ad fl tg tg2; do J[$n]=$T/m-$n.jar; login $n "${J[$n]}" "" "${GR[$n]:-[]}"; api "${J[$n]}" GET /me; ID[$n]=$(echo "$BODY" | J "d['id']"); done
ID[alice]=$ALICE
api "${J[rl]}" POST /projects '{"name":"Anderes Projekt"}'; QRJ=$(echo "$BODY" | J "d['id']")
api "$A" POST /projects/$PRJ/leads "{\"userId\":\"${ID[lead2]}\"}"; eq "Projektleitung ernennt eine zweite Leitung (aus der Gruppe)" "$CODE" 204
api "$A" POST /projects/$PRJ/leads "{\"userId\":\"${ID[fl]}\"}"; eq "Person ohne Gruppe der Projektleiter kann nicht leiten -> 409" "$CODE:$(echo "$BODY" | J "d['code']")" "409:not-lead-group"
dbq "INSERT INTO project_members(project_id,user_id,role) VALUES('$PRJ','${ID[fl]}','lead')" >/dev/null # ruhende Leitung (früher ernannt, Gruppe seither verloren)
api "$A" POST /boards "{\"name\":\"Matrix\",\"projectId\":\"$PRJ\"}"; X=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Nebenboard\",\"projectId\":\"$PRJ\"}"; X2=$(echo "$BODY" | J "d['id']")
for r in "pm editor" "pv viewer"; do set -- $r; api "$A" POST /boards/$X/members "{\"userId\":\"${ID[$1]}\",\"role\":\"$2\"}"; done
api "$A" POST /boards/$X2/members "{\"userId\":\"${ID[pn]}\",\"role\":\"editor\"}"
eq "Personen im Board: zwei wirksame Leitungen und zwei Einträge (die ruhende Leitung nicht)" "$(api "$A" GET /boards/$X; echo "$BODY" | J "sorted((m['name'], m['role']) for m in d['members'])")" "[('alice', 'lead'), ('lead2', 'lead'), ('pm', 'editor'), ('pv', 'viewer')]"
api "$A" GET /boards/$X; eq "E-Mail-Adressen: die Projektleitung sieht sie" "$(echo "$BODY" | J "sorted(m.get('email') or '-' for m in d['members'])")" "['alice@test.local', 'lead2@test.local', 'pm@test.local', 'pv@test.local']"
for n in pm pv; do api "${J[$n]}" GET /boards/$X; eq "… $n (Stufe ${LV[$n]}): Personen ohne Feld email" "$CODE:$(echo "$BODY" | J "len(d['members']), any('email' in m for m in d['members'])")" "200:4 False"; done
KR=pk_$(printf 'R%.0s' $(seq 1 43)); mkkey "$KR" "${ID[lead2]}" "$PRJ" false
kapi "$KR" GET /boards/$X; eq "… API-Schlüssel der Projektleitung (wirkt als Bearbeiter): ohne email" "$CODE:$(echo "$BODY" | J "any('email' in m for m in d['members'])")" "200:False"
api "${J[pm]}" GET /projects/$PRJ; eq "… Projekt: Bearbeiter sieht die Leitungen ohne Adresse" "$CODE:$(echo "$BODY" | J "len(d['leads']), set(l['email'] for l in d['leads'])")" "200:3 {None}"
for n in alice ad; do api "${J[$n]}" GET /projects/$PRJ; eq "… Projekt: $n sieht die Adressen der Leitungen" "$(echo "$BODY" | J "all(l['email'] for l in d['leads'])")" True; done
api "$A" GET /boards/$X; LX=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$A" POST /lists/$LX/cards '{"title":"Matrix-Karte"}'; CX=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$X/labels '{"name":"M","color":"#112233"}'; LB=$(echo "$BODY" | J "d['id']")
api "$A" POST /cards/$CX/checklists '{"title":"K"}'; api "$A" GET /cards/$CX; K=$(echo "$BODY" | J "d['checklists'][-1]['id']")
api "$A" POST /checklists/$K/items '{"text":"E"}'; api "$A" GET /cards/$CX; IX=$(echo "$BODY" | J "[i for k in d['checklists'] if k['id']=='$K' for i in k['items']][-1]['id']")
# eigene Test-Adresse: das Upload-Limit (30/min und IP) ist von den Anhang-Tests davor verbraucht, die Matrix lädt etwa 20 Mal hoch
upl() { curl -s -m 15 -b "$1" -H 'x-requested-with: pinak' -H 'X-Forwarded-For: 10.89.0.1' -F "file=@$T/x.txt;type=text/plain" $B/api/cards/$2/attachments; }
upl "$A" $CX >/dev/null; api "$A" GET /cards/$CX; AX=$(echo "$BODY" | J "d['attachments'][-1]['id']")

# route NAME BEDARF(1-3) METHODE PFAD [BODY] [ERZEUGER] [AUFRÄUMEN]: jeder Akteur ruft auf; ab der nötigen Stufe 2xx, sonst 403/404. @E@ im Pfad = vom Erzeuger angelegtes frisches Objekt.
route() {
  local name=$1 need=$2 meth=$3 path=$4 body=${5:-} creator=${6:-} after=${7:-} n bad="" p
  for n in "${names[@]}"; do
    E=""; [ -n "$creator" ] && eval "$creator"; p=${path//@E@/$E}
    api "${J[$n]}" "$meth" "$p" "$body"
    if [ "${LV[$n]}" -ge "$need" ]; then case $CODE in 2??) ;; *) bad="$bad $n:$CODE";; esac
    else case $CODE in 403|404) ;; *) bad="$bad $n:$CODE";; esac; fi
    case $CODE in 2??) [ -n "$after" ] && eval "$after";; esac
  done
  if [ -z "$bad" ]; then ok "$name"; else ko "$name – abweichend:$bad"; fi
}
c_list() { api "$A" POST /boards/$X/lists '{"name":"F"}'; E=$(echo "$BODY" | J "d['id']"); }
c_card() { api "$A" POST /lists/$LX/cards '{"title":"F"}'; E=$(echo "$BODY" | J "d['id']"); }
c_label() { api "$A" POST /boards/$X/labels '{"name":"F","color":"#445566"}'; E=$(echo "$BODY" | J "d['id']"); }
c_group() { api "$A" POST /boards/$X/label-groups '{"name":"F"}'; E=$(echo "$BODY" | J "d['id']"); }
c_chk() { api "$A" POST /cards/$CX/checklists '{"title":"F"}'; api "$A" GET /cards/$CX; E=$(echo "$BODY" | J "d['checklists'][-1]['id']"); }
c_item() { api "$A" POST /checklists/$K/items '{"text":"F"}'; api "$A" GET /cards/$CX; E=$(echo "$BODY" | J "[i for k in d['checklists'] if k['id']=='$K' for i in k['items']][-1]['id']"); }
c_att() { upl "$A" $CX >/dev/null; api "$A" GET /cards/$CX; E=$(echo "$BODY" | J "d['attachments'][-1]['id']"); }
TEC=0
c_te() { TEC=$((TEC + 1)); local m=$((70000 + TEC * 60)) b; api "$A" GET /cards/$CX; b=$(echo "$BODY" | J "' '.join(e['id'] for e in d['timeEntries'])"); api "$A" POST /cards/$CX/time-entries "{\"startedAt\":\"$(ts -$m)\",\"endedAt\":\"$(ts -$((m - 30)))\"}"; api "$A" GET /cards/$CX; E=$(echo "$BODY" | J "[e['id'] for e in d['timeEntries'] if e['id'] not in '$b'.split()][0]"); }
c_tg() { api "$A" POST /boards/$X/members "{\"userId\":\"${ID[tg]}\",\"role\":\"viewer\"}"; E=${ID[tg]}; }

echo "-- Board und Personen"
route "Board lesen (ab Betrachter)" 1 GET /boards/$X
route "Board-Details lesen (ab Betrachter)" 1 GET /boards/$X/details
route "Persönliche Einstellung (ab Betrachter)" 1 PUT /boards/$X/prefs '{"listWidth":300}'
route "Board ändern (nur Projektleitung)" 3 PATCH /boards/$X '{"icon":"rocket"}'
route "Board sperren/entsperren (nur Projektleitung)" 3 PATCH /boards/$X '{"listsLocked":false}'
route "Person ins Board aufnehmen (nur Projektleitung)" 3 POST /boards/$X/members "{\"userId\":\"${ID[tg]}\",\"role\":\"viewer\"}" "" 'api "$A" DELETE /boards/$X/members/${ID[tg]} >/dev/null'
route "Vorschläge für das Board (nur Projektleitung)" 3 GET "/boards/$X/member-suggestions?q=a"
route "Rolle im Board ändern (nur Projektleitung)" 3 PATCH /boards/$X/members/${ID[pv]} '{"role":"viewer"}'
route "Person aus dem Board entfernen (nur Projektleitung)" 3 DELETE /boards/$X/members/@E@ "" c_tg
echo "-- Echtzeit-Verbindung"
bad=""; for n in "${names[@]}"; do c=$(code -m 2 -b "${J[$n]}" $B/api/boards/$X/events); if [ "${LV[$n]}" -ge 1 ]; then [ "$c" = 200 ] || bad="$bad $n:$c"; else case $c in 403|404) ;; *) bad="$bad $n:$c";; esac; fi; done
[ -z "$bad" ] && ok "Echtzeit-Verbindung (ab Betrachter)" || ko "Echtzeit-Verbindung – abweichend:$bad"
echo "-- Listen und Labels (Projektleitung), Karten, Checklisten, Zuordnung, Zeiten, Anhänge (ab Bearbeiter)"
route "Liste anlegen (nur Projektleitung)" 3 POST /boards/$X/lists '{"name":"M"}'
route "Liste umbenennen (nur Projektleitung)" 3 PATCH /lists/$LX '{"name":"Liste A"}'
route "Liste löschen (nur Projektleitung)" 3 DELETE /lists/@E@ "" c_list
route "Karte anlegen (ab Bearbeiter)" 2 POST /lists/$LX/cards '{"title":"M"}'
route "Karte lesen (ab Betrachter)" 1 GET /cards/$CX
route "Karte ändern (ab Bearbeiter)" 2 PATCH /cards/$CX '{"dueDone":false}'
route "Karte löschen (ab Bearbeiter)" 2 DELETE /cards/@E@ "" c_card
route "Checkliste anlegen (ab Bearbeiter)" 2 POST /cards/$CX/checklists '{"title":"M"}'
route "Checkliste löschen (ab Bearbeiter)" 2 DELETE /checklists/@E@ "" c_chk
route "Eintrag anlegen (ab Bearbeiter)" 2 POST /checklists/$K/items '{"text":"x"}'
route "Eintrag ändern (ab Bearbeiter)" 2 PATCH /items/$IX '{"done":false}'
route "Eintrag löschen (ab Bearbeiter)" 2 DELETE /items/@E@ "" c_item
route "Label anlegen (nur Projektleitung)" 3 POST /boards/$X/labels '{"name":"M","color":"#112233"}'
route "Label ändern (nur Projektleitung)" 3 PATCH /labels/$LB '{"name":"neu"}'
route "Label löschen (nur Projektleitung)" 3 DELETE /labels/@E@ "" c_label
route "Label zuordnen (ab Bearbeiter)" 2 PUT /cards/$CX/labels/$LB
route "Label lösen (ab Bearbeiter)" 2 DELETE /cards/$CX/labels/$LB
c_group; GX=$E
route "Label-Gruppe anlegen (nur Projektleitung)" 3 POST /boards/$X/label-groups '{"name":"M"}'
route "Label-Gruppe ändern (nur Projektleitung)" 3 PATCH /label-groups/$GX '{"name":"neu","exclusive":true}'
route "Label-Gruppe löschen (nur Projektleitung)" 3 DELETE /label-groups/@E@ "" c_group
route "Label in eine Gruppe verschieben (nur Projektleitung)" 3 PATCH /labels/$LB "{\"groupId\":\"$GX\"}"
route "Label in exklusiver Gruppe zuordnen (ab Bearbeiter)" 2 PUT /cards/$CX/labels/$LB
route "Person der Karte zuordnen (ab Bearbeiter)" 2 PUT /cards/$CX/members/${ID[pm]}
route "Projektleitung der Karte zuordnen (ohne Eintrag im Board, ab Bearbeiter)" 2 PUT /cards/$CX/members/${ID[lead2]}
route "Zuordnung lösen (ab Bearbeiter)" 2 DELETE /cards/$CX/members/${ID[pm]}
api "$A" PUT /cards/$CX/members/${ID[fl]}; eq "ruhende Leitung ist nicht zuweisbar -> 400" "$CODE" 400
api "$A" PUT /cards/$CX/members/${ID[pn]}; eq "Person aus einem anderen Board ist nicht zuweisbar -> 400" "$CODE" 400
route "Timer starten (ab Bearbeiter)" 2 POST /cards/$CX/timer/start "" "" 'api "${J[$n]}" POST /cards/$CX/timer/stop >/dev/null'
route "Zeit nachtragen (ab Bearbeiter)" 2 POST /cards/$CX/time-entries "{\"startedAt\":\"$(ts -$((2*43200)))\",\"endedAt\":\"$(ts -$((2*43200-30)))\"}"
route "Fremden Zeiteintrag löschen (nur Projektleitung)" 3 DELETE /time-entries/@E@ "" c_te
route "Anhang herunterladen (ab Betrachter)" 1 GET /attachments/$AX/download
route "Anhang löschen (ab Bearbeiter)" 2 DELETE /attachments/@E@ "" c_att
# Uploads haben eine Grenze je IP (30/min, eigener Test oben); alle Testpersonen teilen sich hier eine IP. Auf schnellen Rechnern fällt die Prüfung sonst
# noch in die Minute früherer Uploads: bei 429 die Retry-After-Zeit abwarten und einmal wiederholen (geprüft werden hier nur die Rechte).
upx() { curl -s -m 15 -o /dev/null -D $T/upx.h -w '%{http_code}' -b "$1" -H 'x-requested-with: pinak' -F "file=@$T/x.txt;type=text/plain" $B/api/cards/$CX/attachments; }
bad=""; for n in "${names[@]}"; do c=$(upx "${J[$n]}"); if [ "$c" = 429 ]; then w=$(grep -i '^retry-after:' $T/upx.h | tr -dc 0-9); sleep $(( ${w:-60} + 1 )); c=$(upx "${J[$n]}"); fi
  if [ "${LV[$n]}" -ge 2 ]; then case $c in 2??) ;; *) bad="$bad $n:$c";; esac; else case $c in 403|404) ;; *) bad="$bad $n:$c";; esac; fi; done
[ -z "$bad" ] && ok "Anhang hochladen (ab Bearbeiter)" || ko "Anhang hochladen – abweichend:$bad"
api "$A" PATCH /boards/$X '{"listsLocked":true}'
api "$A" POST /boards/$X/lists '{"name":"gesperrt"}'; eq "Schloss: auch die Projektleitung legt erst nach dem Entsperren Listen an -> 403" "$CODE" 403
api "$A" PATCH /lists/$LX '{"name":"gesperrt"}'; eq "Schloss: Umbenennen einer Liste -> 403" "$CODE" 403
api "${J[pm]}" PATCH /cards/$CX "{\"listId\":\"$LX\"}"; eq "Schloss: Karten bleiben für Bearbeiter beweglich" "$CODE" 204
api "$A" PATCH /boards/$X '{"listsLocked":false}'

echo "-- Listen: wer welche Boards und Projekte sieht"
for n in "${names[@]}"; do api "${J[$n]}" GET /boards; want=$([ "${LV[$n]}" -ge 1 ] && echo 1 || echo 0); got=$(echo "$BODY" | J "len([b for b in d if b['id']=='$X'])"); [ "$got" = "$want" ] && ok "$n: Board in der Boardliste = $want" || ko "$n: Board in der Boardliste war $got, erwartet $want"; done
api "${J[pn]}" GET /boards; eq "pn sieht im Projekt nur sein eigenes Board" "$(echo "$BODY" | J "[b['name'] for b in d if b['projectId']=='$PRJ']")" "['Nebenboard']"
PW="alice lead2 pm pv pn fl ad"
for n in "${names[@]}"; do api "${J[$n]}" GET /projects; want=0; case " $PW " in *" $n "*) want=1;; esac; got=$(echo "$BODY" | J "len([p for p in d if p['id']=='$PRJ'])"); [ "$got" = "$want" ] && ok "$n: Projekt in der Projektliste = $want" || ko "$n: Projekt in der Projektliste war $got, erwartet $want"; done
api "${J[pn]}" GET /projects/$PRJ; eq "pn (nur Nebenboard): Rolle member, nur das eigene Board, keine Personenliste" "$(echo "$BODY" | J "d['myRole'], [b['name'] for b in d['boards']], d['people'], d['canCreateBoards']")" "member ['Nebenboard'] [] False"
eq "… sieht aber die Leitungen (wen fragen)" "$(echo "$BODY" | J "[(l['name'], l['active']) for l in d['leads']]")" "[('alice', True), ('lead2', True), ('fl', False)]"
api "$A" GET /projects/$PRJ; eq "Projektleitung: alle Boards und die Personen mit ihren Boards" "$(echo "$BODY" | J "d['myRole'], d['lead'], d['canCreateBoards'], [(p['name'], [b['name'] for b in p['boards']]) for p in d['people'] if p['name'] in ('pm','pn')]")" "lead True True [('pm', ['Matrix']), ('pn', ['Nebenboard'])]"
api "$A" GET /projects; eq "Projektliste nennt die wirksamen Leitungen (nicht die ruhende)" "$(echo "$BODY" | J "sorted([p for p in d if p['id']=='$PRJ'][0]['leads']), [p for p in d if p['id']=='$PRJ'][0]['orphaned']")" "['alice', 'lead2'] False"
SW="alice lead2 ad"  # Speicher nur für wirksame Leitung und Administratoren (rl leitet ein anderes Projekt und sieht dort seinen)
for n in "${names[@]}"; do api "${J[$n]}" GET /projects; want=False; case " $SW " in *" $n "*) want=True;; esac; got=$(echo "$BODY" | J "any('storage' in p for p in d if p['id']=='$PRJ')"); [ "$got" = "$want" ] && ok "$n: Speicher in der Projektliste = $want" || ko "$n: Speicher in der Projektliste war $got, erwartet $want"; done
api "${J[rl]}" GET /projects; eq "rl sieht den Speicher seines eigenen Projekts" "$(echo "$BODY" | J "'storage' in [p for p in d if p['id']=='$QRJ'][0]")" True

echo "-- Sortierung einer Liste nur für mich (list_prefs)"
api "${J[pv]}" PUT /lists/$LX/prefs '{"sort":"due_asc"}'; eq "Betrachter sortiert eine Liste nach Fälligkeit -> 204" "$CODE" 204
api "${J[pv]}" GET /boards/$X; eq "… das Board nennt seine Sortierung" "$(echo "$BODY" | J "d['prefs']['listSort'].get('$LX')")" due_asc
api "${J[pm]}" GET /boards/$X; eq "… andere sehen sie nicht" "$(echo "$BODY" | J "d['prefs']['listSort'].get('$LX')")" None
api "${J[pv]}" PUT /lists/$LX/prefs '{"sort":"due_desc"}'; api "${J[pv]}" GET /boards/$X; eq "… umstellen auf späteste zuerst" "$(echo "$BODY" | J "d['prefs']['listSort'].get('$LX')")" due_desc
api "${J[pv]}" PUT /lists/$LX/prefs '{"sort":"title"}'; eq "… unbekannte Sortierung -> 400" "$CODE" 400
api "${J[ou]}" PUT /lists/$LX/prefs '{"sort":"due_asc"}'; eq "… Person außerhalb des Boards -> 404" "$CODE" 404
api "${J[ad]}" PUT /lists/$LX/prefs '{"sort":"due_asc"}'; eq "… Administrator ohne Board-Zugriff -> 404" "$CODE" 404
api "${J[pv]}" PUT /lists/$LX/prefs '{"sort":null}'; api "${J[pv]}" GET /boards/$X; eq "… null = eigene Reihenfolge (Eintrag entfernt)" "$CODE-$(echo "$BODY" | J "d['prefs']['listSort'].get('$LX')")-$(dbq "SELECT count(*) FROM list_prefs WHERE list_id='$LX'")" "200-None-0"
api "${J[pv]}" PUT /lists/$LX/prefs '{"sort":"due_asc"}'; api "$A" PUT /lists/$LX/prefs '{"sort":"due_desc"}'; eq "… je Person eigene Sortierung" "$(dbq "SELECT string_agg(sort, ',' ORDER BY sort) FROM list_prefs WHERE list_id='$LX'")" "due_asc,due_desc"
api "$A" PUT /lists/$LX/prefs '{"sort":null}'; api "${J[pv]}" PUT /lists/$LX/prefs '{"sort":null}'

# proj NAME ERLAUBT(Liste) METHODE PFAD [BODY] [ERZEUGER] [AUFRÄUMEN] [ERWARTET]: nur die Erlaubten bekommen den Erfolgscode (Standard 2xx), alle anderen 403/404
proj() {
  local name=$1 allow=" $2 " meth=$3 path=$4 body=${5:-} creator=${6:-} after=${7:-} okc=${8:-2??} n bad="" p
  for n in "${names[@]}"; do
    E=""; [ -n "$creator" ] && eval "$creator"; p=${path//@E@/$E}
    api "${J[$n]}" "$meth" "$p" "$body"
    case "$allow" in *" $n "*) case $CODE in $okc) ;; *) bad="$bad $n:$CODE";; esac;; *) case $CODE in 403|404) ;; *) bad="$bad $n:$CODE";; esac;; esac
    case $CODE in 2??) [ -n "$after" ] && eval "$after";; esac
  done
  if [ -z "$bad" ]; then ok "$name"; else ko "$name – abweichend:$bad"; fi
}
d_lead() { api "$A" DELETE /projects/$PRJ/leads/${ID[tg2]} >/dev/null; }
c_lead() { api "$A" POST /projects/$PRJ/leads "{\"userId\":\"${ID[tg2]}\"}"; E=${ID[tg2]}; }
c_person() { api "$A" POST /boards/$X2/members "{\"userId\":\"${ID[tg]}\",\"role\":\"viewer\"}"; E=${ID[tg]}; }
d_board() { api "$A" DELETE /boards/$(echo "$BODY" | J "d['id']") >/dev/null; }
echo "-- Projekte"
proj "Projekt lesen (wer dazugehört, auch die ruhende Leitung, und Administratoren)" "alice lead2 pm pv pn fl ad" GET /projects/$PRJ
proj "Projekt umbenennen (nur Projektleitung, nicht der Administrator)" "alice lead2" PATCH /projects/$PRJ '{"name":"Smoke-Projekt"}'
proj "Vorschläge für Leitungen (nur Projektleitung, solange nicht verwaist)" "alice lead2" GET "/projects/$PRJ/lead-suggestions?q=t"
proj "Leitung ernennen (nur Projektleitung, solange nicht verwaist)" "alice lead2" POST /projects/$PRJ/leads "{\"userId\":\"${ID[tg2]}\"}" "" d_lead
proj "Leitung entziehen (nur Projektleitung)" "alice lead2" DELETE /projects/$PRJ/leads/@E@ "" c_lead
proj "Person aus dem Projekt nehmen (nur Projektleitung)" "alice lead2" DELETE /projects/$PRJ/people/@E@ "" c_person
proj "Projekt mit Boards löschen: Projektleitung bekommt 409, alle anderen nichts" "alice lead2" DELETE /projects/$PRJ "" "" "" 409
proj "Board anlegen (nur Projektleitung)" "alice lead2" POST /boards "{\"name\":\"Probe\",\"projectId\":\"$PRJ\"}" "" d_board
d_lead; api "$A" DELETE /projects/$PRJ/people/${ID[tg]} >/dev/null # Reste der abgelehnten Versuche (Erzeuger lief, Aufräumen nur bei Erfolg)
api "$A" PATCH /projects/$PRJ '{"boardsByMembers":true}'; eq "nur noch der Name ist änderbar (die Einstellung „Mitglieder dürfen Boards anlegen“ gibt es nicht mehr) -> 400" "$CODE" 400
api "$A" GET /projects/$PRJ/lead-suggestions; eq "Vorschläge für Leitungen: nur Personen aus der Gruppe, noch ohne Leitung" "$(echo "$BODY" | J "sorted(u['name'] for u in d if u['name'] in ('rl','tg2','pm','alice','lead2'))")" "['rl', 'tg2']"
api "$A" POST /boards "{\"name\":\"Fremd\",\"projectId\":\"$QRJ\"}"; eq "Board in einem fremden Projekt anlegen -> 404" "$CODE" 404
api "$A" POST /boards/$X/members/all '{"role":"viewer"}'; eq "Sammelaufnahme gibt es nicht mehr -> 404" "$CODE" 404
api "$A" GET /projects/$PRJ/members/${ID[pm]}/boards; eq "alte Projektmitglieder-Routen gibt es nicht mehr -> 404" "$CODE" 404
echo "-- Gruppen wirken: Projektleitung nur mit Gruppe"
login lead2 "${J[lead2]}" "" '[]'; api "${J[lead2]}" GET /boards/$X; eq "lead2 ohne Gruppe der Projektleiter: Leitung ruht, Board nicht mehr sichtbar" "$CODE" 404
api "${J[lead2]}" POST /projects '{"name":"Nicht erlaubt"}'; eq "… und darf keine Projekte mehr anlegen" "$CODE" 403
login lead2 "${J[lead2]}" "" '["pinak-projektleiter"]'; api "${J[lead2]}" GET /boards/$X; eq "lead2 wieder in der Gruppe: Zugriff wieder da" "$CODE" 200
api "${J[ou]}" POST /projects '{"name":"Nein"}'; eq "Person ohne Gruppe darf kein Projekt anlegen -> 403" "$CODE" 403
api "${J[ad]}" POST /projects '{"name":"Nein"}'; eq "Administrator (ohne Gruppe der Projektleiter) darf kein Projekt anlegen -> 403" "$CODE" 403
echo "-- Aufnehmen ins Board: jede bekannte Person (gehört dann zum Projekt)"
api "$A" GET "/boards/$X/member-suggestions?q="; eq "Vorschläge: Personen aus anderen Boards des Projekts zuerst, ohne Leitungen" "$(echo "$BODY" | J "[x['inProject'] for x in d]==sorted([x['inProject'] for x in d], reverse=True), 'pn' in [x['name'] for x in d if x['inProject']], any(x['name'] in ('alice','lead2') for x in d)")" "True True False"
api "$A" GET "/boards/$X/member-suggestions?q=ou"; eq "… auch Außenstehende (nicht im Projekt)" "$(echo "$BODY" | J "[(x['name'],x['inProject']) for x in d]")" "[('ou', False)]"
api "$A" POST /boards/$X/members "{\"userId\":\"${ID[ou]}\",\"role\":\"editor\"}"; eq "Projektleitung nimmt eine Außenstehende ins Board auf" "$CODE" 204
api "${J[ou]}" GET /boards/$X; eq "… sie sieht das Board" "$CODE" 200
api "${J[ou]}" GET /projects; eq "… und gehört damit zum Projekt" "$(echo "$BODY" | J "[p['myRole'] for p in d if p['id']=='$PRJ']")" "['member']"
api "$A" POST /boards/$X/members "{\"userId\":\"${ID[lead2]}\",\"role\":\"viewer\"}"; eq "Projektleitung lässt sich nicht als Betrachter eintragen -> 409" "$CODE" 409
echo "-- Aus dem Projekt nehmen: aus allen Boards"
api "$A" POST /boards/$X2/members "{\"userId\":\"${ID[ou]}\",\"role\":\"viewer\"}"
api "$A" PUT /cards/$CX/members/${ID[ou]}; api "${J[ou]}" POST /cards/$CX/timer/start
eq "ou: Timer läuft" "$(dbq "SELECT count(*) FROM time_entries WHERE user_id='${ID[ou]}' AND ended_at IS NULL")" 1
api "$A" DELETE /projects/$PRJ/people/${ID[ou]}; eq "ou aus dem Projekt nehmen" "$CODE" 204
api "${J[ou]}" GET /boards/$X; eq "… ou sieht das Board nicht mehr" "$CODE" 404
eq "… ist in keinem Board des Projekts mehr" "$(dbq "SELECT count(*) FROM members m JOIN boards b ON b.id=m.board_id WHERE b.project_id='$PRJ' AND m.user_id='${ID[ou]}'")" 0
eq "… die Zuordnung zur Karte ist weg" "$(api "$A" GET /cards/$CX; echo "$BODY" | J "len([m for m in d['memberIds'] if m=='${ID[ou]}'])")" 0
eq "… der laufende Timer ist beendet" "$(dbq "SELECT count(*) FROM time_entries WHERE user_id='${ID[ou]}' AND ended_at IS NULL")" 0
api "${J[ou]}" GET /projects; eq "… und das Projekt ist aus ihrer Liste" "$(echo "$BODY" | J "len([p for p in d if p['id']=='$PRJ'])")" 0
api "$A" DELETE /projects/$PRJ/people/${ID[ou]}; eq "nochmals (in keinem Board) -> 404" "$CODE" 404
api "${J[pn]}" DELETE /projects/$PRJ/people/${ID[pn]}; eq "Person nimmt sich selbst aus dem Projekt" "$CODE" 204
api "$A" POST /boards/$X2/members "{\"userId\":\"${ID[pn]}\",\"role\":\"editor\"}"
echo "-- Leitungen: abgeben, letzte wirksame Leitung, ruhende Leitung"
api "$A" PUT /cards/$CX/members/${ID[lead2]}
api "${J[lead2]}" DELETE /projects/$PRJ/leads/${ID[lead2]}; eq "lead2 gibt die Leitung selbst ab" "$CODE" 204
api "${J[lead2]}" GET /boards/$X; eq "… sieht die Boards des Projekts nicht mehr" "$CODE" 404
eq "… die Zuordnung zur Karte ist weg" "$(api "$A" GET /cards/$CX; echo "$BODY" | J "'${ID[lead2]}' in d['memberIds']")" False
api "$A" POST /projects/$PRJ/leads "{\"userId\":\"${ID[lead2]}\"}"; eq "alice ernennt lead2 wieder" "$CODE" 204
api "$A" POST /projects '{"name":"Zweitprojekt"}'; ZP=$(echo "$BODY" | J "d['id']")
dbq "INSERT INTO project_members(project_id,user_id,role) VALUES('$ZP','${ID[fl]}','lead')" >/dev/null
api "$A" DELETE /projects/$ZP/leads/$ALICE; eq "letzte wirksame Leitung entfernen -> 400 (die ruhende zählt nicht)" "$CODE" 400
api "$A" DELETE /projects/$ZP/leads/${ID[fl]}; eq "ruhende Leitung lässt sich immer entfernen" "$CODE" 204
api "$A" DELETE /projects/$ZP; eq "Projekt ohne Boards löschen -> 204" "$CODE" 204
api "$A" GET /projects/$ZP; eq "… und es ist weg -> 404" "$CODE" 404
echo "-- Administrator: Struktur ohne Inhalte, Rettung verwaister Projekte"
api "${J[ad]}" GET /projects/$PRJ; eq "Administrator sieht die Projektstruktur" "$CODE" 200
eq "… die Boards (nur Namen) und Personen" "$(echo "$BODY" | J "len(d['boards']) > 0 and len(d['people']) > 0")" True
api "${J[ad]}" GET /boards/$X; eq "… aber nicht die Karteninhalte (Board lesen) -> 404" "$CODE" 404
api "${J[ad]}" GET /cards/$CX; eq "… auch nicht die Karte -> 404" "$CODE" 404
api "${J[ad]}" POST /projects/$PRJ/leads "{\"userId\":\"${ID[tg2]}\"}"; eq "Projekt mit wirksamer Leitung: Administrator ernennt nicht -> 403" "$CODE" 403
api "$A" POST /projects '{"name":"Verwaist"}'; OP=$(echo "$BODY" | J "d['id']")
dbq "INSERT INTO project_members(project_id,user_id,role) VALUES('$OP','${ID[fl]}','lead'); DELETE FROM project_members WHERE project_id='$OP' AND user_id='$ALICE'" >/dev/null
api "${J[ad]}" GET /projects; eq "verwaistes Projekt ist in der Übersicht gekennzeichnet" "$(echo "$BODY" | J "[p['orphaned'] for p in d if p['id']=='$OP']")" "[True]"
api "${J[ad]}" GET "/projects/$OP/lead-suggestions?q=lead2"; eq "Administrator: Vorschläge für ein verwaistes Projekt" "$(echo "$BODY" | J "[u['name'] for u in d]")" "['lead2']"
api "${J[ad]}" POST /projects/$OP/leads "{\"userId\":\"${ID[ou]}\"}"; eq "Rettung nur mit einer Person aus der Gruppe -> 409" "$CODE" 409
api "${J[ad]}" POST /projects/$OP/leads "{\"userId\":\"${ID[ad]}\"}"; eq "Administrator ohne Gruppe der Projektleiter kann sich nicht selbst ernennen -> 409" "$CODE" 409
api "${J[ad]}" POST /projects/$OP/leads "{\"userId\":\"${ID[lead2]}\"}"; eq "Administrator ernennt lead2 für das verwaiste Projekt" "$CODE" 204
api "${J[ad]}" POST /projects/$OP/leads "{\"userId\":\"${ID[tg2]}\"}"; eq "… danach ist es nicht mehr verwaist: weitere Ernennung -> 403" "$CODE" 403
api "${J[ad]}" DELETE /projects/$OP/leads/${ID[fl]}; eq "Administrator räumt die ruhende Leitung nicht auf -> 403" "$CODE" 403
api "${J[ad]}" PATCH /projects/$OP '{"name":"x"}'; eq "Administrator benennt nicht um -> 403" "$CODE" 403
api "${J[ad]}" DELETE /projects/$OP; eq "Administrator löscht nicht -> 403" "$CODE" 403
api "${J[lead2]}" DELETE /projects/$OP/leads/${ID[fl]}; eq "die neue Leitung räumt die ruhende auf" "$CODE" 204
api "${J[lead2]}" DELETE /projects/$OP; eq "… und darf das Projekt löschen" "$CODE" 204

echo "== SSE und Verbindungslimit"
H=$(curl -s -m 2 -b "$A" -D - -o /dev/null $B/api/boards/$BID/events)
echo "$H" | grep -qi 'text/event-stream' && ok "SSE verbindet" || ko "SSE verbindet"
# gebündelte Meldungen: 6 schnelle Änderungen -> die erste sofort, der Rest gesammelt (höchstens alle 250 ms); Board-Änderungen melden „board“
curl -s -N -m 10 -b "$A" $B/api/boards/$BID/events > $T/sse1 & SSE1=$!; sleep 1
api "$A" GET /boards/$BID; BN=$(echo "$BODY" | J "d['board']['name']"); LN=$(echo "$BODY" | J "[l['name'] for l in d['lists'] if l['id']=='$LID'][0]")
for i in 1 2 3 4 5 6; do api "$A" PATCH /lists/$LID "{\"name\":\"$LN\"}"; done; sleep 0.6
api "$A" PATCH /boards/$BID "{\"name\":\"$BN\"}"; sleep 2.5; kill $SSE1 2>/dev/null; wait $SSE1 2>/dev/null; sleep 0.5 # Verbindung schließen, bevor das Verbindungslimit geprüft wird
N1=$(grep -c '^data: 1$' $T/sse1); NB=$(grep -c '^data: board' $T/sse1)
[ "$N1" -ge 1 ] && [ "$N1" -le 3 ] && ok "6 schnelle Änderungen -> $N1 Meldung(en) (gebündelt, 1 bis 3)" || ko "6 schnelle Änderungen -> 1 bis 3 Meldungen (war $N1)"
eq "Board-Änderung meldet „board“ (Boardliste neu laden)" "$NB" 1
for i in $(seq 1 20); do curl -s -N -m 8 -b "$A" -o /dev/null $B/api/boards/$BID/events & done; sleep 2
eq "21. SSE-Verbindung -> 429" "$(code -m 3 -b "$A" $B/api/boards/$BID/events)" 429
eq "… mit Code" "$(curl -s -m 3 -b "$A" $B/api/boards/$BID/events | J "d['code']")" "too-many-connections"
wait

echo "== Board-Limit (100 je Projekt)"
api "$A" POST /projects '{"name":"Viele Boards"}'; VP=$(echo "$BODY" | J "d['id']")
$DC exec -T db psql -U pinak -q -c "INSERT INTO boards(name,project_id) SELECT 'x'||g, '$VP' FROM generate_series(1,100) g" >/dev/null
api "$A" POST /boards "{\"name\":\"zu viel\",\"projectId\":\"$VP\"}"; eq "101. Board im Projekt -> 400" "$CODE" 400
api "$A" POST /boards "{\"name\":\"anderes Projekt\",\"projectId\":\"$PRJ2\"}"; eq "… in einem anderen Projekt geht es weiter (Grenze je Projekt)" "$CODE" 200

echo "== Höchstgrenzen bei gleichzeitigen Anfragen"
KJ=$T/kim.jar; login kim "$KJ" "" '["pinak-projektleiter"]'; KIM=$(psql_ "SELECT id FROM users WHERE sub='kim'")
api "$KJ" POST /projects '{"name":"Kim"}'; KP=$(echo "$BODY" | J "d['id']")
par() { # jar METHOD pfad json n: n gleichzeitige Anfragen, je eigene Test-Adresse
  for i in $(seq 1 $5); do curl -s -m 30 -o /dev/null -b "$1" -H 'x-requested-with: pinak' -H "X-Forwarded-For: 10.90.$RANDOM.$i" -H 'content-type: application/json' -X $2 -d "$4" $B/api$3 & done; wait; }
psql_ "INSERT INTO boards(name,project_id) SELECT 'k'||g, '$KP' FROM generate_series(1,95) g" >/dev/null
par "$KJ" POST /boards "{\"name\":\"p\",\"projectId\":\"$KP\"}" 10
eq "10 gleichzeitige Boards bei 95 vorhandenen: genau 100" "$(psql_ "SELECT count(*) FROM boards WHERE project_id='$KP'")" 100
par "$KJ" POST /keys "{\"name\":\"k\",\"projectId\":\"$KP\"}" 25
eq "25 gleichzeitige API-Schlüssel: genau 20 aktiv" "$(psql_ "SELECT count(*) FROM api_keys WHERE user_id='$KIM' AND revoked_at IS NULL")" 20
par "$KJ" POST /calendar-feeds "{\"name\":\"f\",\"projectId\":\"$KP\"}" 15
eq "15 gleichzeitige Kalender-Abos: genau 10" "$(psql_ "SELECT count(*) FROM calendar_feeds WHERE user_id='$KIM' AND revoked_at IS NULL")" 10
psql_ "WITH p AS (INSERT INTO projects(name) SELECT 'kp'||g FROM generate_series(1,45) g RETURNING id) INSERT INTO project_members SELECT id, '$KIM', 'lead' FROM p" >/dev/null
par "$KJ" POST /projects '{"name":"q"}' 10
eq "10 gleichzeitige Projekte bei 46 geleiteten: genau 50" "$(psql_ "SELECT count(*) FROM project_members WHERE user_id='$KIM' AND role='lead'")" 50
psql_ "DELETE FROM api_keys WHERE user_id='$KIM'; DELETE FROM calendar_feeds WHERE user_id='$KIM'; DELETE FROM boards WHERE project_id IN (SELECT project_id FROM project_members WHERE user_id='$KIM'); DELETE FROM projects WHERE id IN (SELECT project_id FROM project_members WHERE user_id='$KIM')" >/dev/null

echo "== Schwere Antworten: wenige zugleich, kein Absturz"
api "$A" POST /boards "{\"name\":\"Groß\",\"projectId\":\"$PRJ\"}"; GB=$(echo "$BODY" | J "d['id']"); api "$A" GET /boards/$GB; GL=$(echo "$BODY" | J "d['lists'][0]['id']")
psql_ "INSERT INTO cards(list_id,title,description,pos) SELECT '$GL', 'Karte '||g, repeat('<p>Etwas Text zur Karte '||g||'.</p>', 40), g*1024 FROM generate_series(1,2000) g" >/dev/null
RCH=$($DC ps -q pinak | xargs docker inspect -f '{{.RestartCount}}')
for i in $(seq 1 40); do curl -s -m 30 -o $T/hv$i -w '%{http_code}\n' -b "$A" -H "X-Forwarded-For: 10.91.0.$i" $B/api/boards/$GB/details > $T/hc$i & done; wait
eq "40 gleichzeitige /details einer Person (2.000 Karten): nur 200 und 503" "$(cat $T/hc* | sort -u | tr '\n' ' ')" "200 503 "
chk "… 503 mit Code busy" "grep -l '\"code\":\"busy\"' $T/hv* >/dev/null"
eq "… Prozess läuft weiter (kein Neustart)" "$($DC ps -q pinak | xargs docker inspect -f '{{.RestartCount}}')" "$RCH"
H=""; for i in $(seq 1 10); do H="$H$(code -b "$A" $B/api/boards/$GB/details)"; done
eq "… danach sind alle Plätze wieder frei (10 Abrufe nacheinander)" "$H" "$(printf '200%.0s' $(seq 1 10))"
# abgebrochene Anfragen (Navigation, abgebrochene Abfrage): auch wenn die Verbindung schon vor dem Platz zu ist, bleibt nichts belegt (sonst später alle Boards und der Export gesperrt)
for t in 0.001 0.003 0.006 0.01 0.02 0.05; do for i in $(seq 1 10); do curl -s -m $t -o /dev/null -b "$A" -H "X-Forwarded-For: 10.92.0.$i" $B/api/boards/$GB/details; curl -s -m $t -o /dev/null -b "$A" -H "X-Forwarded-For: 10.92.1.$i" $B/api/boards/$GB; done; done; sleep 1
eq "… nach 120 abgebrochenen Abrufen weiter frei" "$(code -m 20 -b "$A" $B/api/boards/$GB/details)" 200
eq "… Board mit ETag weiter 304 ohne Platz" "$(ET=$(curl -s -D - -o /dev/null -b "$A" $B/api/boards/$GB | tr -d '\r' | awk -F': ' 'tolower($1)=="etag"{print $2}'); code -b "$A" -H "If-None-Match: $ET" $B/api/boards/$GB)" 304
api "$A" DELETE /boards/$GB >/dev/null

echo "== Ausfallsicherheit"
RC0=$($DC ps -q pinak | xargs docker inspect -f '{{.RestartCount}}')
$DC restart db >/dev/null 2>&1; sleep 6
api "$Bo" GET /boards; eq "nach DB-Neustart wieder erreichbar" "$CODE" 200
eq "pinak wurde nicht neu gestartet" "$($DC ps -q pinak | xargs docker inspect -f '{{.RestartCount}}')" "$RC0"
# Aufräumen beim Start: Hintergrundbilder bleiben (nicht gelöscht, sobald älter als 1 Stunde), echte Leichen verschwinden
api "$A" POST /boards "{\"name\":\"Bild bleibt\",\"projectId\":\"$PRJ\"}"; BGK=$(echo "$BODY" | J "d['id']")
bgup "$A" board $T/bg.webp $BGK >/dev/null; BGKF=$(J "d['id']" < $T/bgr); LEICHE=$(python3 -c 'import uuid; print(uuid.uuid4())')
$DC exec -T pinak node -e "const fs=require('fs'),d='/data/uploads',t=Date.now()/1e3-7200; fs.writeFileSync(d+'/$LEICHE',''); for (const n of fs.readdirSync(d)) fs.utimesSync(d+'/'+n,t,t)"
# Papierkorb: nach TRASH_DAYS (30) beim Start bzw. stündlich endgültig gelöscht, samt Datei; jüngere bleiben
api "$A" POST /lists/$LID/cards '{"title":"Alt im Papierkorb"}'; TO=$(echo "$BODY" | J "d['id']")
TOA=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/x.txt;type=text/plain" $B/api/cards/$TO/attachments | J "d['id']")
api "$A" POST /lists/$LID/cards '{"title":"Jung im Papierkorb"}'; TY=$(echo "$BODY" | J "d['id']")
api "$A" DELETE /cards/$TO; api "$A" DELETE /cards/$TY
psql_ "UPDATE cards SET deleted_at=now()-interval '31 days' WHERE id='$TO'; UPDATE cards SET deleted_at=now()-interval '29 days' WHERE id='$TY'" >/dev/null
# gelöschte Kommentare: nach einem Tag endgültig weg, jüngere bleiben für Rückgängig
api "$A" POST /lists/$LID/cards '{"title":"Kommentare aufräumen"}'; TKC=$(echo "$BODY" | J "d['id']")
CA=$(python3 -c 'import uuid; print(uuid.uuid4())'); CY=$(python3 -c 'import uuid; print(uuid.uuid4())')
api "$A" POST /cards/$TKC/comments "{\"id\":\"$CA\",\"body\":\"alt gelöscht\"}"; api "$A" POST /cards/$TKC/comments "{\"id\":\"$CY\",\"body\":\"jung gelöscht\"}"
api "$A" DELETE /comments/$CA; api "$A" DELETE /comments/$CY
psql_ "UPDATE comments SET deleted_at=now()-interval '25 hours' WHERE id='$CA'" >/dev/null
# Verlauf: Einträge älter als CARD_HISTORY_DAYS (180) beim Start gelöscht, jüngere bleiben
psql_ "INSERT INTO card_events(card_id,user_id,kind,at) VALUES('$TKC','$ALICE','desc',now()-interval '181 days'),('$TKC','$ALICE','title',now()-interval '179 days')" >/dev/null
# Kennzeichen und hochgeladener Export eines abgebrochenen Laufs (Absturz): verschwinden beim Start
RM=$(python3 -c 'import uuid; print(uuid.uuid4())'); $DC exec -T pinak sh -c "touch /data/uploads/.restore-$RM /data/uploads/import-$RM.zip"
$DC stop oidc >/dev/null 2>&1; $DC restart pinak >/dev/null 2>&1
for i in $(seq 1 20); do [ "$(code $B/healthz)" = 200 ] && break; sleep 1; done
eq "pinak startet ohne IdP" "$(code $B/healthz)" 200
eq "Start räumt .restore-… und import-….zip eines abgebrochenen Laufs weg" "$($DC exec -T pinak sh -c "ls -a /data/uploads | grep -c $RM")" 0
sleep 2; eq "Papierkorb nach 30 Tagen beim Start geleert (Karte, Anhang, Datei), jüngere bleibt" "$(psql_ "SELECT count(*) FROM cards WHERE id='$TO'")$(psql_ "SELECT count(*) FROM attachments WHERE id='$TOA'")$(inup $TOA)$(psql_ "SELECT count(*) FROM cards WHERE id='$TY'")" 0001
eq "gelöschte Kommentare nach einem Tag beim Start entfernt, jüngere bleiben" "$(psql_ "SELECT count(*) FROM comments WHERE id='$CA'")$(psql_ "SELECT count(*) FROM comments WHERE id='$CY'")" 01
eq "Verlauf: nach 180 Tagen beim Start entfernt, jüngere bleiben" "$(psql_ "SELECT string_agg(kind, ',') FROM card_events WHERE card_id='$TKC' AND at < now() - interval '1 day'")" title
sleep 2; eq "Aufräumen beim Start: Hintergrundbild bleibt und lädt, verwaiste Datei weg" "$(inup $BGKF)$(code -b "$A" $B/api/backgrounds/$BGKF)$(inup $LEICHE)" 12000
$DC exec -T pinak rm -f /data/uploads/$BGKF
eq "Datei fehlt: 404 statt 500" "$(code -b "$A" $B/api/backgrounds/$BGKF)" 404
api "$A" DELETE /boards/$BGK >/dev/null
eq "Login meldet 503 solange IdP fehlt" "$(code $B/auth/login)" 503
$DC start oidc >/dev/null 2>&1; sleep 6
eq "Login geht wieder, sobald IdP da ist" "$(code $B/auth/login)" 302
S=$(date +%s); $DC stop pinak >/dev/null 2>&1; E=$(date +%s)
[ $((E-S)) -le 5 ] && ok "sauberes Herunterfahren ($((E-S)) s)" || ko "Herunterfahren dauerte $((E-S)) s"
$DC start pinak >/dev/null 2>&1

# aufräumen: sonst bleiben z. B. die 100 Boards des Limit-Tests liegen (und blockieren das Anlegen der Beispieldaten für die Browser-Tests)
for i in $(seq 1 30); do [ "$(curl -s -m 2 -o /dev/null -w '%{http_code}' $B/healthz)" = 200 ] && break; sleep 1; done
echo "== email_verified"
UJ=$T/u.jar; login erin "$UJ" ',"email_verified":false'; api "$UJ" GET /me; eq "unbestätigte E-Mail wird nicht gespeichert" "$(echo "$BODY" | J "d['email']")" None
api "$A" POST /boards/$BID/members '{"email":"erin@test.local","role":"viewer"}'; eq "unbestätigte Adresse nicht einladbar -> 404" "$CODE" 404
VJ=$T/v.jar; login frank "$VJ" ',"email_verified":true'; api "$VJ" GET /me; eq "bestätigte E-Mail wird gespeichert" "$(echo "$BODY" | J "d['email']")" frank@test.local
echo "== Anmeldung: Härtung"
hdr() { curl -s -m 10 -D - -o /dev/null "$@"; }
cbof() { curl -sk -m 10 --resolve oidc:8080:127.0.0.1 -o /dev/null -w '%{redirect_url}' --data-urlencode "username=$1" --data-urlencode "claims=${3:-{\"email\":\"$1@test.local\",\"name\":\"$1\"\}}" "$2"; }
fin() { curl -s -m 10 -c "$1" -b "$1" -o /dev/null -w '%{http_code}' "$B${2#http://localhost:3000}"; }
PJ=$T/p.jar; rm -f $PJ
l1=$(curl -s -m 10 -c $PJ -b $PJ -o /dev/null -w '%{redirect_url}' $B/auth/login); l2=$(curl -s -m 10 -c $PJ -b $PJ -o /dev/null -w '%{redirect_url}' $B/auth/login)
c1=$(cbof pat "$l1"); c2=$(cbof pat "$l2")
eq "zwei gleichzeitig gestartete Anmeldungen: erste schließt ab" "$(fin $PJ "$c1")" 302
eq "zwei gleichzeitig gestartete Anmeldungen: zweite schließt ab" "$(fin $PJ "$c2")" 302
OUT=$(curl -s -m 10 -w '|%{http_code}' "$B/auth/callback?code=x&state=abcdefghijklmnop"); eq "Rückkehr ohne Anmelde-Cookie -> 400 mit deutscher Seite" "$(echo "$OUT" | grep -c 'Anmeldung nicht möglich.*|400')" 1
loc=$(curl -s -m 10 -c $PJ -b $PJ -o /dev/null -w '%{redirect_url}' $B/auth/login); cb=$(cbof pat2 "$loc"); bad=$(echo "$cb" | sed 's/state=[^\&]*/state=falschfalschfalsch/')
eq "falscher state -> 400" "$(curl -s -m 10 -b $PJ -o /dev/null -w '%{http_code}' "$B${bad#http://localhost:3000}")" 400
eq "dieselbe Rückkehr-Adresse noch einmal (Replay) -> 400" "$(fin $PJ "$cb")$(fin $PJ "$cb")" 302400
# Rücksprung nach der Anmeldung nur auf Board-Links und die Seite zum Teilen (/teilen), sonst auf /
nx() { local l c; l=$(curl -s -m 10 -c $PJ -b $PJ -o /dev/null -w '%{redirect_url}' "$B/auth/login?next=$1"); c=$(cbof pat "$l"); curl -s -m 10 -c $PJ -b $PJ -o /dev/null -w '%{redirect_url}' "$B${c#http://localhost:3000}"; }
eq "Rücksprung nach der Anmeldung auf /teilen" "$(nx %2Fteilen)" "$B/teilen"
eq "fremder Rücksprung wird zu /" "$(nx %2F%2Fevil.example%2Fteilen)" "$B/"
U1=11111111-2222-3333-4444-555555555555; U2=66666666-7777-8888-9999-000000000000
eq "Rücksprung auf einen Karten-Link (/b/…?karte=…)" "$(nx "%2Fb%2F$U1%3Fkarte%3D$U2")" "$B/b/$U1?karte=$U2"
eq "Rücksprung auf die Zeitauswertung (/zeiten?…, TIME_REPORTS=true im Dev-Stack)" "$(nx "%2Fzeiten%3Fv%3Dprojekt")" "$B/zeiten?v=projekt"
eq "Teilen ohne Service Worker: POST /teilen -> 303 auf /teilen (ohne Anmeldung, ohne Schutz-Header)" "$(curl -s -m 10 -o /dev/null -w '%{http_code} %{redirect_url}' -F text=hallo -F files=@smoke.sh $B/teilen)" "303 $B/teilen"
eq "GET /teilen liefert die App" "$(curl -s -m 10 $B/teilen | grep -c '<div id="root"></div>')" 1
XB=$(printf 'a%.0s' $(seq 1 63))$'\xe9'; R=$(code -H "x-pinak-internal: $XB" $B/api/version)
eq "x-pinak-internal mit 64 Zeichen, eins außerhalb von ASCII -> kein 500" "$([ "$R" = 500 ] && echo 500 || echo anders)" anders
code "$B/%61uth/callback?code=kodiertgeheim&state=kodiertstate" >/dev/null
LOGS=$($DC logs --no-log-prefix pinak 2>&1)
eq "Protokoll enthält keinen Anmelde-Code" "$(echo "$LOGS" | grep -c 'code=[A-Za-z0-9_-]\{16,\}')" 0
eq "Protokoll enthält keinen state-Wert" "$(echo "$LOGS" | grep -c 'state=[A-Za-z0-9_-]\{16,\}')" 0
chk() { if eval "$2"; then ok "$1"; else ko "$1"; fi; }
chk "… kodierter Pfad /%61uth/… ist im Protokoll ebenfalls gekürzt" "echo \"\$LOGS\" | grep -q '%61uth/callback?…' && ! echo \"\$LOGS\" | grep -q kodiertgeheim"
chk "Protokollzeile der Rückkehr ist gekürzt (callback?…)" "echo \"\$LOGS\" | grep -q 'auth/callback?…'"
eq "HEAD auf /api ohne Anmeldung -> 401 (nicht 403)" "$(code -I $B/api/me)" 401
chk "API-Antworten: Cache-Control no-store" "hdr -b $A -H 'x-requested-with: pinak' $B/api/me | grep -qi '^cache-control: no-store'"
chk "Anmeldung: Cache-Control no-store" "hdr $B/auth/login | grep -qi '^cache-control: no-store'"
python3 -I -c "import base64,sys; sys.stdout.buffer.write(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='))" > $T/p.png
PID=$(curl -s -m 15 -b "$A" -H 'x-requested-with: pinak' -F "file=@$T/p.png;type=image/png" $B/api/cards/$C1/attachments | J "d['id']")
chk "Bildvorschau behält ihr eigenes Cache-Control (private), nicht no-store" "hdr -b $A $B/api/attachments/$PID/preview | grep -qi '^cache-control: private, max-age=3600'"
api "$A" DELETE /attachments/$PID >/dev/null
chk "Startseite behält ihr Cache-Control (nicht no-store)" "! hdr $B/ | grep -qi '^cache-control: no-store'"
HZ=$(date -u +%Y-%m-%dT%H:%M:%SZ); sleep 1
eq "/healthz mit Datenbank -> 200" "$(code $B/healthz)" 200
curl -s -o /dev/null $B/api/version; sleep 1
chk "/healthz schreibt keine Protokollzeile (andere Anfragen schon)" "L=\$($DC logs --no-log-prefix --since $HZ pinak 2>&1); ! echo \"\$L\" | grep -q '/healthz' && echo \"\$L\" | grep -q '/api/version'"
$DC stop db >/dev/null 2>&1; sleep 1; eq "/healthz ohne Datenbank -> 503" "$(code $B/healthz)" 503
api "$A" GET /boards; eq "API ohne Datenbank -> 503 busy mit Retry-After statt 500" "$CODE:$(echo "$BODY" | J "d['code']"):$(hdr -b "$A" $B/api/boards | grep -ci '^retry-after: 5')" "503:busy:1"
chk "… und meldet den Ausfall als Warnung im Protokoll" "$DC logs --no-log-prefix --since $HZ pinak 2>&1 | grep '\"level\":40' | grep -q 'Gesundheitsprüfung: Datenbank nicht erreichbar'"
$DC start db >/dev/null 2>&1; for i in $(seq 1 30); do [ "$(code $B/healthz)" = 200 ] && break; sleep 1; done; eq "/healthz nach Neustart der Datenbank -> 200" "$(code $B/healthz)" 200
$DC exec -T db psql -U pinak -q -c "INSERT INTO users(sub,name,email) VALUES('dupa','Dup A','dup@test.local'),('dupb','Dup B','dup@test.local')" >/dev/null
api "$A" POST /boards/$BID/members '{"email":"dup@test.local","role":"viewer"}'; eq "Einladung per E-Mail bei zwei Konten mit gleicher Adresse -> 409" "$CODE" 409
chk "409 erklärt es auf Deutsch" "echo '$BODY' | grep -q 'mehreren Konten'"
DUP=$($DC exec -T db psql -U pinak -Atc "SELECT id FROM users WHERE sub='dupb'"); api "$A" POST /boards/$BID/members "{\"userId\":\"$DUP\",\"role\":\"viewer\"}"; eq "Einladung über die Auswahl (userId) klappt trotzdem" "$CODE" 204
$DC exec -T db psql -U pinak -q -c "DELETE FROM users WHERE sub IN ('dupa','dupb')" >/dev/null
NJ=$T/n.jar; cb=$(cbof leer "$(curl -s -m 10 -c $NJ -b $NJ -o /dev/null -w '%{redirect_url}' $B/auth/login)" '{"email":"leer@test.local","name":"   "}'); fin $NJ "$cb" >/dev/null; api "$NJ" GET /me; eq "leerer Name -> E-Mail-Adresse als Anzeigename" "$(echo "$BODY" | J "d['name']")" leer@test.local
LONG=$(printf 'x%.0s' $(seq 1 300)); LJ=$T/l.jar; cb=$(cbof lang "$(curl -s -m 10 -c $LJ -b $LJ -o /dev/null -w '%{redirect_url}' $B/auth/login)" "{\"email\":\"lang@test.local\",\"name\":\"$LONG\"}"); fin $LJ "$cb" >/dev/null; api "$LJ" GET /me; eq "sehr langer Name wird auf 100 Zeichen gekürzt" "$(echo "$BODY" | J "len(d['name'])")" 100

echo "== Anmeldung: Start-Prüfung der Konfiguration und HTTPS-Modus"
PW=$(grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2-); S40=$(printf 'a%.0s' $(seq 1 40))
cfg() { docker run --rm -e DATABASE_URL=postgres://x:y@127.0.0.1:1/x -e BASE_URL=https://board.test -e SESSION_SECRET=$S40 -e OIDC_ISSUER=https://oidc:8080/default -e OIDC_CLIENT_ID=x -e OIDC_CLIENT_SECRET=x "$@" pinak:dev 2>&1; }
chk "leeres SESSION_SECRET: klare Meldung statt späterem 500" "cfg -e SESSION_SECRET= | grep -q 'Missing env SESSION_SECRET'"
chk "zu kurzes SESSION_SECRET (8 Zeichen) -> Konfigurationsfehler" "cfg -e SESSION_SECRET=abcdefgh | grep -q 'SESSION_SECRET ist zu kurz'"
chk "SESSION_SECRET mit 20 Zeichen: Start mit Warnung" "O=\$(cfg -e SESSION_SECRET=abcdefghijklmnopqrst); echo \"\$O\" | grep -q 'kürzer als 32' && ! echo \"\$O\" | grep -q Konfigurationsfehler"
chk "REVALIDATE_MINUTES=12h -> Konfigurationsfehler statt still aus" "cfg -e REVALIDATE_MINUTES=12h | grep -q 'REVALIDATE_MINUTES muss eine ganze Zahl ab 0'"
chk "KEY_GRACE_MINUTES=0 -> Konfigurationsfehler" "cfg -e KEY_GRACE_MINUTES=0 | grep -q 'KEY_GRACE_MINUTES muss eine ganze Zahl ab 1'"
chk "RATE_LIMIT=1.5 -> Konfigurationsfehler" "cfg -e RATE_LIMIT=1.5 | grep -q 'RATE_LIMIT muss eine ganze Zahl ab 1'"
chk "PORT=70000 -> Konfigurationsfehler" "cfg -e PORT=70000 | grep -q 'PORT muss eine ganze Zahl von 1 bis 65535'"
chk "BASE_URL mit http:// (nicht localhost) -> Konfigurationsfehler" "cfg -e BASE_URL=http://board.test | grep -q 'BASE_URL muss mit https'"
chk "BASE_URL mit http://localhost bleibt erlaubt" "! cfg -e BASE_URL=http://localhost:3000 | grep -q 'BASE_URL muss mit https'"
chk "OIDC_ISSUER mit http:// -> Konfigurationsfehler" "cfg -e OIDC_ISSUER=http://oidc:8080/default | grep -q 'OIDC_ISSUER muss mit https'"
chk "gültige Konfiguration: kein Konfigurationsfehler" "! cfg | grep -q Konfigurationsfehler"
chk "DUE_SOON_HOURS=721 -> Konfigurationsfehler" "cfg -e DUE_SOON_HOURS=721 | grep -q 'DUE_SOON_HOURS muss eine ganze Zahl von 0 bis 720'"
chk "DUE_SOON_HOURS=0 ist erlaubt" "! cfg -e DUE_SOON_HOURS=0 | grep -q Konfigurationsfehler"
chk "TRASH_DAYS=0 -> Konfigurationsfehler" "cfg -e TRASH_DAYS=0 | grep -q 'TRASH_DAYS muss eine ganze Zahl von 1 bis 365'"
chk "TRASH_DAYS=abc -> Konfigurationsfehler" "cfg -e TRASH_DAYS=abc | grep -q 'TRASH_DAYS muss'"
docker rm -f pinak-https-test >/dev/null 2>&1
$DC run -d --no-deps --name pinak-https-test -e BASE_URL=https://board.test pinak >/dev/null 2>&1
for i in $(seq 1 30); do docker exec pinak-https-test node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null && break; sleep 1; done
CK=$(docker exec pinak-https-test node -e "fetch('http://127.0.0.1:3000/auth/login',{redirect:'manual'}).then(r=>console.log(r.headers.getSetCookie().join('\n')))" 2>&1)
chk "HTTPS-Modus: Anmelde-Cookie heißt __Host-pinak_oidc_…" "echo \"\$CK\" | grep -q '^__Host-pinak_oidc_'"
chk "HTTPS-Modus: Anmelde-Cookie mit Secure, HttpOnly, Path=/, ohne Domain" "echo \"\$CK\" | grep -q 'Path=/;' && echo \"\$CK\" | grep -q 'Secure' && echo \"\$CK\" | grep -q 'HttpOnly' && ! echo \"\$CK\" | grep -qi 'Domain='"
docker rm -f pinak-https-test >/dev/null 2>&1

echo "== Sitzungsprüfung beim Anmeldedienst (Refresh-Token)"
dbq() { $DC exec -T db psql -U pinak -Atc "$1"; }
sealed() { $DC exec -T pinak node -e "const c=require('node:crypto'),k=c.createHash('sha256').update('pinak-refresh-token:'+process.env.SESSION_SECRET).digest(),iv=c.randomBytes(12),x=c.createCipheriv('aes-256-gcm',k,iv),e=Buffer.concat([x.update(process.argv[1],'utf8'),x.final()]);console.log([iv,x.getAuthTag(),e].map(b=>b.toString('base64url')).join('.'))" "$1" | tr -d '\r'; }
due() { dbq "UPDATE sessions SET checked_at = now() - interval '2 hours' WHERE user_id=(SELECT id FROM users WHERE name='$1')" >/dev/null; }
checked() { dbq "SELECT extract(epoch FROM checked_at)::bigint FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='$1') LIMIT 1"; }
RJ=$T/rita.jar; login rita "$RJ"
chk "Login fragt den Scope offline_access an" "hdr $B/auth/login | grep -i '^location:' | grep -q 'offline_access'"
eq "Refresh-Token ist bei der Person gespeichert, nicht im Klartext (3 verschlüsselte Teile)" "$(dbq "SELECT (refresh_token IS NOT NULL) AND array_length(string_to_array(refresh_token,'.'),1)=3 AND refresh_token NOT LIKE 'ey%' FROM users WHERE name='rita'")" t
eq "… und nicht mehr an der Sitzung (ein Token je Person)" "$(dbq "SELECT bool_and(refresh_token IS NULL) FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='rita')")" t
C0=$(checked rita); sleep 1; api "$RJ" GET /me; eq "nicht fällig: Anfrage geht durch, kein Anruf beim Anmeldedienst (checked_at gleich)" "$CODE-$(checked rita)" "200-$C0"
due rita; D0=$(checked rita); api "$RJ" GET /me; eq "fällig: Anfrage geht durch und die Prüfung beim Anmeldedienst klappt" "$CODE" 200
chk "fällig: checked_at wurde erneuert" "[ $(checked rita) -gt $D0 ]"
dbq "UPDATE users SET refresh_token='$(sealed kaputt)' WHERE name='rita'" >/dev/null; due rita
dbq "INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth) SELECT id,'https://localhost:8443/push/rita','x','y' FROM users WHERE name='rita'" >/dev/null
api "$RJ" GET /me; eq "Anmeldedienst lehnt das Token ab (invalid_grant) -> 401" "$CODE" 401
eq "… und die Sitzung ist in der Datenbank gelöscht" "$(dbq "SELECT count(*) FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='rita')")" 0
eq "… und ihre Push-Abos sind entfernt" "$(dbq "SELECT count(*) FROM push_subscriptions WHERE endpoint='https://localhost:8443/push/rita'")" 0
login rita "$RJ"; api "$RJ" GET /me; eq "danach ist eine neue Anmeldung möglich" "$CODE" 200
SJ=$T/sven.jar; login sven "$SJ"; due sven; $DC stop oidc >/dev/null 2>&1
S0=$(date +%s%N); api "$SJ" GET /me; MS=$(( ($(date +%s%N) - S0) / 1000000 ))
eq "Anmeldedienst nicht erreichbar: Sitzung bleibt gültig (fail-open)" "$CODE" 200
chk "… und die Anfrage wartet höchstens ~3 s (${MS} ms)" "[ $MS -lt 4500 ]"
S0=$(date +%s%N); api "$SJ" GET /me; MS2=$(( ($(date +%s%N) - S0) / 1000000 )); chk "… weitere Anfragen sind danach sofort wieder schnell (${MS2} ms, Pause bis zum nächsten Versuch)" "[ $CODE = 200 ] && [ $MS2 -lt 1500 ]"
chk "… die Störung steht als Warnung im Protokoll (sobald der Versuch endet, spätestens nach dem Zeitlimit von 10 s)" "( for i in \$(seq 1 14); do $DC logs --no-log-prefix pinak 2>&1 | grep -q 'Sitzungsprüfung beim Anmeldedienst nicht möglich' && exit 0; sleep 1; done; exit 1 )"
$DC start oidc >/dev/null 2>&1; sleep 6
TJ=$T/tina.jar; login tina "$TJ"; dbq "UPDATE users SET refresh_token='a.b.c' WHERE name='tina'" >/dev/null; due tina
api "$TJ" GET /me; eq "unlesbares Token (z. B. SESSION_SECRET geändert): Sitzung bleibt, wird nicht mehr geprüft" "$CODE-$(dbq "SELECT refresh_token IS NULL FROM users WHERE name='tina'")" "200-t"
UJ=$T/uma.jar; login uma "$UJ"; dbq "UPDATE sessions SET refresh_token=(SELECT refresh_token FROM users WHERE name='uma') WHERE user_id=(SELECT id FROM users WHERE name='uma'); UPDATE users SET refresh_token=NULL WHERE name='uma'" >/dev/null; due uma
api "$UJ" GET /me; eq "Sitzung aus einem alten Stand (Token an der Sitzung): wird geprüft, das Token wandert zur Person" "$CODE-$(dbq "SELECT u.refresh_token IS NOT NULL AND s.refresh_token IS NULL FROM users u JOIN sessions s ON s.user_id=u.id WHERE u.name='uma'")" "200-t"
chk "ohne REVALIDATE_MINUTES (Container im HTTPS-Modus mit 0): Login ohne offline_access" "docker rm -f pinak-off-test >/dev/null 2>&1; $DC run -d --no-deps --name pinak-off-test -e BASE_URL=https://board.test -e REVALIDATE_MINUTES=0 pinak >/dev/null 2>&1; for i in \$(seq 1 30); do docker exec pinak-off-test node -e \"fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\" 2>/dev/null && break; sleep 1; done; L=\$(docker exec pinak-off-test node -e \"fetch('http://127.0.0.1:3000/auth/login',{redirect:'manual'}).then(r=>console.log(r.headers.get('location')))\" 2>&1); docker rm -f pinak-off-test >/dev/null 2>&1; echo \"\$L\" | grep -q 'scope=openid+profile+email&' && ! echo \"\$L\" | grep -q offline_access"
echo "== API-Schlüssel: Gruppenprüfung (Refresh-Token je Person, Frist, Karenz)"
ukey() { dbq "SELECT $2 FROM users WHERE name='$1'"; }
KJ=$T/kira.jar; login kira "$KJ"; api "$KJ" POST /projects '{"name":"Schlüssel-Projekt"}'; KP=$(echo "$BODY" | J "d['id']"); KID=$(ukey kira id)
KK=pk_$(printf 'K%.0s' $(seq 1 43)); mkkey "$KK" "$KID" "$KP" false
eq "Login speichert das Refresh-Token der Person verschlüsselt (3 Teile)" "$(ukey kira "refresh_token IS NOT NULL AND array_length(string_to_array(refresh_token,'.'),1)=3 AND refresh_token NOT LIKE 'ey%'")" t
eq "Login bestätigt die Zugehörigkeit (Frist ≈ 300 Minuten)" "$(ukey kira "group_ok_until > now() + interval '295 minutes' AND group_ok_until < now() + interval '301 minutes'")" t
kapi "$KK" GET /me; eq "Schlüssel gilt nach dem Login" "$CODE" 200
G0=$(ukey kira "extract(epoch FROM group_checked_at)::bigint"); sleep 1; kapi "$KK" GET /me
eq "nicht fällig: kein Anruf beim Anmeldedienst (group_checked_at gleich)" "$CODE-$(ukey kira "extract(epoch FROM group_checked_at)::bigint")" "200-$G0"
dbq "UPDATE users SET group_checked_at=now()-interval '2 hours' WHERE name='kira'" >/dev/null; kapi "$KK" GET /me
eq "fällig: Prüfung beim Anmeldedienst klappt, Schlüssel gilt" "$CODE" 200
chk "… group_checked_at wurde erneuert" "[ \$(ukey kira \"extract(epoch FROM group_checked_at)::bigint\") -gt \$(( \$(date +%s) - 30 )) ]"
eq "… die Frist ist wieder ≈ 300 Minuten" "$(ukey kira "group_ok_until > now() + interval '295 minutes'")" t
dbq "UPDATE users SET refresh_token='$(sealed kaputt)', group_checked_at=now()-interval '2 hours' WHERE name='kira'" >/dev/null; kapi "$KK" GET /me
eq "Anmeldedienst lehnt das Token ab (invalid_grant): Schlüssel gesperrt -> 401" "$CODE" 401
eq "… Frist und Token der Person sind gelöscht" "$(ukey kira "group_ok_until IS NULL AND refresh_token IS NULL")" t
eq "… und ihre Leitung ruht bis zur nächsten Anmeldung (sonst wird ihr Projekt nie verwaist)" "$(ukey kira can_lead)" f
api "$KJ" GET /me; eq "… und die Sitzungen der Person sind beendet (eine Sperre gilt für Sitzungen und Schlüssel)" "$CODE" 401
kapi "$KK" GET /me; eq "… der Schlüssel bleibt gesperrt" "$CODE" 401
login kira "$KJ"; kapi "$KK" GET /me; eq "neue Anmeldung hebt die Sperre auf (derselbe Schlüssel gilt wieder)" "$CODE-$(ukey kira can_lead)" "200-t"
dbq "UPDATE users SET refresh_token='a.b.c', group_checked_at=now()-interval '2 hours' WHERE name='kira'" >/dev/null; kapi "$KK" GET /me
eq "unlesbares Token: Schlüssel gesperrt (fail-closed)" "$CODE" 401
login kira "$KJ"
dbq "UPDATE users SET group_checked_at=now()-interval '2 hours' WHERE name='kira'" >/dev/null; $DC stop oidc >/dev/null 2>&1
S0=$(date +%s%N); kapi "$KK" GET /me; MS=$(( ($(date +%s%N) - S0) / 1000000 ))
eq "Anmeldedienst nicht erreichbar: Schlüssel gilt in der Karenz weiter" "$CODE" 200
chk "… die Anfrage wartet höchstens ~3 s (${MS} ms)" "[ $MS -lt 4500 ]"
kapi "$KK" GET /me; eq "… weitere Anfragen laufen ohne neuen Versuch weiter" "$CODE" 200
dbq "UPDATE users SET group_ok_until=now()-interval '1 second' WHERE name='kira'" >/dev/null; kapi "$KK" GET /me
eq "Karenz abgelaufen: Schlüssel gesperrt -> 401" "$CODE" 401
$DC start oidc >/dev/null 2>&1; sleep 6; login kira "$KJ"; kapi "$KK" GET /me; eq "nach der Anmeldung gilt der Schlüssel wieder" "$CODE" 200
OUT=$(COMPOSE_PROJECT=pinak-dev ../scripts/revoke-sessions.sh kira 2>&1); chk "revoke-sessions.sh sperrt auch die Schlüssel" "echo \"\$OUT\" | grep -q 'API-Schlüssel gesperrt'"
kapi "$KK" GET /me; eq "… der Schlüssel ist danach gesperrt (401)" "$CODE" 401

echo "== API-Schlüssel: Verwaltung (Routen)"
LJ=$T/lars.jar; login lars "$LJ"; api "$LJ" POST /projects '{"name":"Lars-Projekt"}'; LP=$(echo "$BODY" | J "d['id']")
api "$LJ" GET /keys; eq "Liste anfangs leer, Schlüssel eingeschaltet, nicht gesperrt" "$(echo "$BODY" | J "[d['enabled'], d['locked'], d['keys']]")" "[True, False, []]"
eq "Prüfintervall und Karenz stehen in der Antwort" "$(echo "$BODY" | J "[d['checkMinutes'], d['graceMinutes']]")" "[60, 240]"
api "$LJ" POST /keys "{\"name\":\"Skript\",\"projectId\":\"$LP\"}"; eq "Schlüssel erstellen" "$CODE" 200
NK=$(echo "$BODY" | J "d['key']"); NID=$(echo "$BODY" | J "d['id']")
chk "Schlüssel hat die Form pk_ + 43 Zeichen" "echo '$NK' | grep -qE '^pk_[A-Za-z0-9_-]{43}\$'"
eq "Antwort enthält Präfix, Projekt und Standard ohne Löschen" "$(echo "$BODY" | J "[d['prefix'] == d['key'][:7], d['projectId'] == '$LP', d['canDelete']]")" "[True, True, False]"
eq "In der Datenbank steht nur der Hash, nicht der Schlüssel" "$(psql_ "SELECT key_hash = '$(printf %s "$NK" | sha256sum | cut -d' ' -f1)' AND key_hash <> '$NK' FROM api_keys WHERE id='$NID'")" t
eq "Standardablauf ≈ 90 Tage" "$(psql_ "SELECT expires_at > now() + interval '89 days' AND expires_at < now() + interval '91 days' FROM api_keys WHERE id='$NID'")" t
api "$LJ" GET /keys; eq "Liste zeigt den Schlüssel ohne Klartext" "$(echo "$BODY" | J "[len(d['keys']), 'key' in d['keys'][0], d['keys'][0]['status'], d['keys'][0]['projectName']]")" "[1, False, 'active', 'Lars-Projekt']"
kapi "$NK" GET /boards; eq "der neue Schlüssel funktioniert" "$CODE" 200
kapi "$NK" GET /keys; eq "mit einem Schlüssel ist die Schlüsselliste gesperrt" "$CODE" 403
kapi "$NK" POST /keys "{\"name\":\"x\",\"projectId\":\"$LP\"}"; eq "mit einem Schlüssel lässt sich kein Schlüssel erstellen" "$CODE" 403
kapi "$NK" DELETE /keys/$NID; eq "mit einem Schlüssel lässt sich kein Schlüssel widerrufen" "$CODE" 403
api "$LJ" POST /keys "{\"name\":\"x\",\"projectId\":\"$PRJ\"}"; eq "Projekt ohne Mitgliedschaft -> 404" "$CODE" 404
api "$LJ" POST /keys "{\"name\":\"\",\"projectId\":\"$LP\"}"; eq "leerer Name -> 400" "$CODE" 400
api "$LJ" POST /keys "{\"name\":\"x\",\"projectId\":\"$LP\",\"days\":366}"; eq "mehr als 1 Jahr -> 400" "$CODE" 400
api "$LJ" POST /keys "{\"name\":\"x\",\"projectId\":\"$LP\",\"days\":0}"; eq "0 Tage -> 400" "$CODE" 400
api "$LJ" POST /keys "{\"name\":\"Mit Löschen\",\"projectId\":\"$LP\",\"canDelete\":true,\"days\":30}"; eq "Schlüssel mit Löschrecht und 30 Tagen" "$CODE-$(echo "$BODY" | J "d['canDelete']")" "200-True"
api "$LJ" POST /keys "{\"name\":\"Unbegrenzt\",\"projectId\":\"$LP\",\"days\":null}"; eq "Schlüssel ohne Ablaufdatum (days: null)" "$CODE-$(echo "$BODY" | J "d['expiresAt']")" "200-None"
UK=$(echo "$BODY" | J "d['key']"); UID_=$(echo "$BODY" | J "d['id']")
eq "… in der Datenbank ohne expires_at" "$(psql_ "SELECT expires_at IS NULL FROM api_keys WHERE id='$UID_'")" t
kapi "$UK" GET /boards; eq "… funktioniert an der API" "$CODE" 200
mcp "$UK" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; eq "… und am MCP-Endpunkt" "$CODE" 200
api "$LJ" GET /keys; eq "… Liste: aktiv, ohne Ablaufdatum" "$(echo "$BODY" | J "[(k['status'], k['expiresAt']) for k in d['keys'] if k['id']=='$UID_'][0]")" "('active', None)"
psql_ "UPDATE users SET group_ok_until=NULL, refresh_token=NULL WHERE name='lars'" >/dev/null
kapi "$UK" GET /boards; eq "… Gruppenprüfung gilt auch für ihn (Zugehörigkeit unbestätigt -> 401)" "$CODE" 401
psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE name='lars'" >/dev/null
api "$A" DELETE /keys/$NID; eq "fremder Schlüssel lässt sich nicht widerrufen -> 404" "$CODE" 404
api "$LJ" DELETE /keys/$NID; eq "eigenen Schlüssel widerrufen -> 204" "$CODE" 204
kapi "$NK" GET /boards; eq "widerrufener Schlüssel -> 401" "$CODE" 401
api "$LJ" DELETE /keys/$NID; eq "zweites Widerrufen -> 404" "$CODE" 404
api "$LJ" GET /keys; eq "Liste zeigt widerrufen und aktiv" "$(echo "$BODY" | J "sorted(k['status'] for k in d['keys'])")" "['active', 'active', 'revoked']"
psql_ "INSERT INTO api_keys(user_id,name,key_hash,prefix,project_id,expires_at) SELECT user_id,'f'||g,md5(g::text||'x'),'pk_fill',project_id,now()+interval '1 day' FROM api_keys, generate_series(1,18) g WHERE name='Mit Löschen' AND project_id='$LP'" >/dev/null
api "$LJ" POST /keys "{\"name\":\"zuviel\",\"projectId\":\"$LP\"}"; eq "höchstens 20 aktive Schlüssel (der unbegrenzte zählt mit) -> 400" "$CODE" 400
# Ausblenden (KEY_REVOKED_DAYS, Standard 30): ungültige bleiben so lange in der Liste, mit Datum
api "$LJ" DELETE /keys/$UID_; eq "unbegrenzten Schlüssel widerrufen" "$CODE" 204
api "$LJ" GET /keys; eq "Liste: revokedDays, widerrufene mit Widerrufs- und Ausblenddatum, gültige ohne" "$(echo "$BODY" | J "[d['revokedDays']] + sorted((k['name'], k['status'], k['revokedAt'] is not None, k['hideAt'] is not None) for k in d['keys'] if k['name'] in ('Skript','Unbegrenzt','f1'))")" "[30, ('Skript', 'revoked', True, True), ('Unbegrenzt', 'revoked', True, True), ('f1', 'active', False, False)]"
eq "… Ausblenddatum = Widerruf + 30 Tage" "$(echo "$BODY" | J "[__import__('datetime').datetime.fromisoformat(k['hideAt'].replace('Z','+00:00')) - __import__('datetime').datetime.fromisoformat(k['revokedAt'].replace('Z','+00:00')) == __import__('datetime').timedelta(days=30) for k in d['keys'] if k['id']=='$NID'][0]")" True
psql_ "UPDATE api_keys SET revoked_at=now()-interval '29 days' WHERE id='$NID'; UPDATE api_keys SET revoked_at=now()-interval '31 days' WHERE id='$UID_'; UPDATE api_keys SET expires_at=now()-interval '1 day' WHERE name='f1' AND project_id='$LP'; UPDATE api_keys SET expires_at=now()-interval '31 days' WHERE name='f2' AND project_id='$LP'" >/dev/null
api "$LJ" GET /keys; eq "… 29 Tage nach Widerruf noch da, nach 31 Tagen weg (auch unbegrenzte und abgelaufene)" "$(echo "$BODY" | J "sorted((k['name'], k['status']) for k in d['keys'] if k['name'] in ('Skript','Unbegrenzt','f1','f2'))")" "[('Skript', 'revoked'), ('f1', 'expired')]"
eq "… ausgeblendete bleiben in der Datenbank" "$(psql_ "SELECT count(*) FROM api_keys WHERE id IN ('$UID_') OR (name='f2' AND project_id='$LP')")" 2
eq "ohne Anmeldung kein Zugriff auf /keys" "$(code $B/api/keys)" 401

echo "== Echtzeit-Verbindung schließt bei Abmelden und Entfernen"
WJ=$T/wera.jar; login wera "$WJ"; api "$WJ" POST /projects '{"name":"SSE-Projekt"}'; WP=$(echo "$BODY" | J "d['id']"); api "$WJ" POST /boards "{\"name\":\"SSE-Test\",\"projectId\":\"$WP\"}"; WB=$(echo "$BODY" | J "d['id']")
S0=$(date +%s); curl -s -N -b "$WJ" -H 'x-requested-with: pinak' --max-time 20 $B/api/boards/$WB/events > /dev/null 2>&1 & SP=$!; sleep 1.5
api "$WJ" POST /logout >/dev/null; wait $SP 2>/dev/null; EL=$(( $(date +%s) - S0 )); chk "nach dem Abmelden schließt sich die Echtzeit-Verbindung innerhalb weniger Sekunden (${EL} s)" "[ $EL -lt 8 ]"
login wera "$WJ"; login uwe "$T/uwe.jar"; UID2=$(api "$T/uwe.jar" GET /me; echo "$BODY" | J "d['id']"); api "$WJ" POST /boards/$WB/members "{\"userId\":\"$UID2\",\"role\":\"viewer\"}" >/dev/null
S0=$(date +%s); curl -s -N -b "$T/uwe.jar" -H 'x-requested-with: pinak' --max-time 20 $B/api/boards/$WB/events > /dev/null 2>&1 & SP=$!; sleep 1.5
api "$WJ" DELETE /boards/$WB/members/$UID2 >/dev/null; wait $SP 2>/dev/null; EL=$(( $(date +%s) - S0 )); chk "nach dem Entfernen aus dem Board schließt sich die Verbindung (${EL} s)" "[ $EL -lt 8 ]"
# die Anmeldungen der Schlüssel-Abschnitte haben das Limit für /auth/login (20 pro Minute) fast ausgeschöpft: warten, bis es wieder frei ist
for i in $(seq 1 70); do [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' $B/auth/login)" != 429 ] && [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$B/auth/callback?code=x&state=abcdefghijkl")" != 429 ] && break; sleep 1; done
echo "== Sofortiger Entzug (scripts/revoke-sessions.sh)"
export COMPOSE_PROJECT=pinak-dev; RV=../scripts/revoke-sessions.sh
login rev "$T/rev.jar" "" '["pinak-projektleiter","pinak-admins"]'; login rev "$T/rev2.jar" "" '["pinak-projektleiter","pinak-admins"]'
dbq "INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth) SELECT id,'https://localhost:8443/push/rev','x','y' FROM users WHERE sub='rev'" >/dev/null
OUT=$($RV rev@test.local 2>&1); eq "beendet alle Sitzungen einer Person (zwei Geräte)" "$(echo "$OUT" | grep -c '2 Sitzung(en) von „rev“')" 1
eq "… und entfernt ihre Push-Abos" "$(echo "$OUT" | grep -c '1 Push-Abo(s) entfernt'):$(dbq "SELECT count(*) FROM push_subscriptions WHERE endpoint='https://localhost:8443/push/rev'")" "1:0"
api "$T/rev.jar" GET /me; eq "… danach ist die Person abgemeldet (401)" "$CODE" 401
eq "… und ihre Gruppenrechte sind entzogen (Leitung ruht, kein Administrator)" "$(dbq "SELECT can_lead::text || is_admin::text FROM users WHERE sub='rev'")" falsefalse
eq "Suche nach dem Namen funktioniert (ohne Beachtung der Schreibweise)" "$(login rev "$T/rev.jar"; $RV REV 2>&1 | grep -c '1 Sitzung(en)')" 1
$RV nobody@test.local >/dev/null 2>&1; eq "unbekannte Person: Fehlercode 1" "$?" 1
dbq "INSERT INTO users(sub,name,email) VALUES('zw1','Zwilling','z1@test.local'),('zw2','Zwilling','z2@test.local')" >/dev/null
OUT=$($RV Zwilling 2>&1); RC=$?; chk "mehrdeutiger Name: Fehlercode 2 und Liste statt Löschen" "[ $RC = 2 ] && echo \"\$OUT\" | grep -q 'z1@test.local' && echo \"\$OUT\" | grep -q 'z2@test.local'"
eq "Suche nach sub" "$($RV zw1 2>&1 | grep -c '0 Sitzung(en)')" 1
dbq "DELETE FROM users WHERE sub IN ('zw1','zw2')" >/dev/null; unset COMPOSE_PROJECT

echo "== Anmeldung: fehlerhafte Tokens werden abgelehnt (Mock stellt sie mit überschriebenen Claims aus)"
n=0; tokfail() { # Name, Claims (JSON), erwartetes Teilstück der Fehlermeldung im Log
  n=$((n+1)); local jar=$T/tf$n.jar ip="10.77.0.$n"; rm -f "$jar"
  loc=$(curl -s -m 10 -H "X-Forwarded-For: $ip" -c "$jar" -b "$jar" -o /dev/null -w '%{redirect_url}' $B/auth/login)
  cb=$(curl -sk -m 10 --resolve oidc:8080:127.0.0.1 -o /dev/null -w '%{redirect_url}' --data-urlencode "username=tokx$n" --data-urlencode "claims=$2" "$loc")
  local out; out=$(curl -s -m 10 -H "X-Forwarded-For: $ip" -c "$jar" -b "$jar" -w '|%{http_code}' "$B${cb#http://localhost:3000}")
  eq "$1: 400 mit deutscher Fehlerseite" "$(echo "$out" | grep -c 'Anmeldung fehlgeschlagen.*|400')" 1
  chk "$1: keine Sitzung" "! grep -q 'pinak_sid' $jar"
  chk "$1: Grund steht im Protokoll ($3)" "$DC logs --no-log-prefix pinak 2>&1 | grep 'OIDC-Anmeldung fehlgeschlagen' | grep -qE '$3'"
}
tokfail "falsche Zielgruppe (aud)" '{"email":"tx@test.local","name":"tx","aud":"anderer-client"}' 'audience'
tokfail "falscher Aussteller (iss)" '{"email":"tx@test.local","name":"tx","iss":"https://evil.example/"}' 'issuer'
tokfail "falsche nonce" '{"email":"tx@test.local","name":"tx","nonce":"falsch"}' 'nonce'
tokfail "Token bereits abgelaufen (exp)" '{"email":"tx@test.local","name":"tx","exp":1000000000}' 'expires_in|exp'
tokfail "leerer sub" '{"email":"tx@test.local","name":"tx","sub":""}' 'ungültiger sub'
tokfail "zu langer sub (300 Zeichen)" "{\"email\":\"tx@test.local\",\"name\":\"tx\",\"sub\":\"$(printf 'x%.0s' $(seq 1 300))\"}" 'ungültiger sub'
eq "Abgelehnte Anmeldungen legen kein Konto an" "$(dbq "SELECT count(*) FROM users WHERE name='tx' OR sub='' OR email='tx@test.local'")" 0

echo "== Erforderliche Gruppe (OIDC_REQUIRED_GROUP, Claim groups)"
ct_up() { docker rm -f "$1" >/dev/null 2>&1; $DC run -d --no-deps --name "$1" -p 127.0.0.1:$2:3000 -e BASE_URL=http://localhost:$2 -e OIDC_REQUIRED_GROUP="$3" pinak >/dev/null 2>&1; for i in $(seq 1 40); do curl -s -o /dev/null -f http://localhost:$2/healthz && break; sleep 1; done; }
loginat() { local base=$1 jar=$3 loc cb; rm -f "$jar"; loc=$(curl -s -m 10 -c "$jar" -b "$jar" -o /dev/null -w '%{redirect_url}' $base/auth/login); cb=$(curl -sk -m 10 --resolve oidc:8080:127.0.0.1 -o /dev/null -w '%{redirect_url}' --data-urlencode "username=$2" --data-urlencode "claims=$4" "$loc"); curl -s -m 10 -c "$jar" -b "$jar" -o /dev/null -w '%{http_code}' "$base${cb#$base}"; }
ct_up pinak-grp1 3001 "zzz, pinak-users"; ct_up pinak-grp2 3002 "andere-gruppe"
G1=http://localhost:3001; G2=http://localhost:3002; GJ=$T/g.jar
eq "Mitglied der Gruppe (Liste „zzz, pinak-users“, mit Leerzeichen) kann sich anmelden" "$(loginat $G1 gu $GJ '{"email":"gu@test.local","name":"gu","groups":["pinak-users","weitere"]}')" 302
eq "… und die Sitzung gilt" "$(curl -s -o /dev/null -b $GJ -H 'x-requested-with: pinak' -w '%{http_code}' $G1/api/me)" 200
eq "Person aus einer anderen Gruppe: 403" "$(loginat $G1 gx $T/gx.jar '{"email":"gx@test.local","name":"gx","groups":["andere"]}')" 403
eq "Token ohne groups-Claim: 403" "$(loginat $G1 gy $T/gy.jar '{"email":"gy@test.local","name":"gy"}')" 403
eq "Abgelehnte Anmeldungen legen kein Konto an" "$(dbq "SELECT count(*) FROM users WHERE name IN ('gx','gy')")" 0
loginbody() { local base=$1 jar=$3 loc cb; rm -f "$jar"; loc=$(curl -s -m 10 -c "$jar" -b "$jar" -o /dev/null -w '%{redirect_url}' $base/auth/login); cb=$(curl -sk -m 10 --resolve oidc:8080:127.0.0.1 -o /dev/null -w '%{redirect_url}' --data-urlencode "username=$2" --data-urlencode "claims=$4" "$loc"); curl -s -m 10 -c "$jar" -b "$jar" "$base${cb#$base}"; }
P403=$(loginbody $G1 gz $T/gz.jar '{"email":"gz@test.local","name":"gz","groups":["andere"]}')
chk "Abgelehnt: deutsche Seite „Kein Zugang“ ohne „Erneut anmelden“-Knopf" "echo \"\$P403\" | grep -q 'Kein Zugang' && echo \"\$P403\" | grep -q 'nicht für Pinak freigegeben' && ! echo \"\$P403\" | grep -q 'Erneut anmelden'"
due gu; eq "Prüfung fällig, Person noch in der Gruppe: bleibt angemeldet" "$(curl -s -o /dev/null -b $GJ -H 'x-requested-with: pinak' -w '%{http_code}' $G1/api/me)" 200
chk "… und checked_at wurde erneuert" "[ \$(checked gu) -gt \$(( \$(date +%s) - 30 )) ]"
due gu; eq "Dieselbe Sitzung bei einem Betrieb mit anderer Gruppe (Person nicht mehr in der Gruppe): 401" "$(curl -s -o /dev/null -b $GJ -H 'x-requested-with: pinak' -w '%{http_code}' $G2/api/me)" 401
eq "… die Sitzung ist gelöscht" "$(dbq "SELECT count(*) FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='gu')")" 0
chk "… der Grund steht im Protokoll" "docker logs pinak-grp2 2>&1 | grep -q 'nicht mehr in der erforderlichen Gruppe'"
G1K=pk_$(printf 'G%.0s' $(seq 1 43)); loginat $G1 gu $GJ '{"email":"gu@test.local","name":"gu","groups":["pinak-users"]}' >/dev/null; mkkey "$G1K" "$(ukey gu id)" "$PRJ" false
eq "Schlüssel einer Person in der erforderlichen Gruppe gilt" "$(curl -s -o /dev/null -H "Authorization: Bearer $G1K" -w '%{http_code}' $G1/api/me)" 200
dbq "UPDATE users SET group_checked_at=now()-interval '2 hours' WHERE name='gu'" >/dev/null
eq "Betrieb mit anderer Gruppe (Person nicht mehr in der Gruppe): Schlüssel gesperrt -> 401" "$(curl -s -o /dev/null -H "Authorization: Bearer $G1K" -w '%{http_code}' $G2/api/me)" 401
chk "… der Grund steht im Protokoll" "docker logs pinak-grp2 2>&1 | grep -q 'nicht mehr in der erforderlichen Gruppe'"
eq "… der Schlüssel bleibt auch im ersten Betrieb gesperrt" "$(curl -s -o /dev/null -H "Authorization: Bearer $G1K" -w '%{http_code}' $G1/api/me)" 401
chk "Warnung beim Start, wenn die Gruppe ohne Sitzungsprüfung gesetzt ist" "docker run --rm -e DATABASE_URL=postgres://x:y@127.0.0.1:1/x -e BASE_URL=https://board.test -e SESSION_SECRET=\$S40 -e OIDC_ISSUER=https://oidc:8080/default -e OIDC_CLIENT_ID=x -e OIDC_CLIENT_SECRET=x -e OIDC_REQUIRED_GROUP=g -e REVALIDATE_MINUTES=0 pinak:dev 2>&1 | grep -q 'wirkt nur bei der Anmeldung'"
docker rm -f pinak-grp1 pinak-grp2 >/dev/null 2>&1

echo "== Speichergrenzen für Anhänge (UPLOAD_QUOTA_GB je Projekt, UPLOAD_MIN_FREE_MB)"
chk "ungültige UPLOAD_QUOTA_GB -> Konfigurationsfehler" "cfg -e UPLOAD_QUOTA_GB=abc | grep -q 'UPLOAD_QUOTA_GB muss eine Zahl'"
chk "negative UPLOAD_MIN_FREE_MB -> Konfigurationsfehler" "cfg -e UPLOAD_MIN_FREE_MB=-1 | grep -q 'UPLOAD_MIN_FREE_MB muss eine Zahl'"
ct_env() { docker rm -f "$1" >/dev/null 2>&1; $DC run -d --no-deps --name "$1" -p 127.0.0.1:$2:3000 -e BASE_URL=http://localhost:$2 "${@:3}" pinak >/dev/null 2>&1; for i in $(seq 1 40); do curl -s -o /dev/null -f http://localhost:$2/healthz && break; sleep 1; done; }
ct_env pinak-quota 3003 -e UPLOAD_QUOTA_GB=0.0001; ct_env pinak-disk 3004 -e UPLOAD_MIN_FREE_MB=100000000
QB=http://localhost:3003; QJ=$T/q.jar
loginat $QB qa $QJ '{"email":"qa@test.local","name":"qa","groups":["pinak-projektleiter"]}' >/dev/null
qapi() { local out; out=$(curl -s -m 15 -b "$QJ" -X "$1" -H 'x-requested-with: pinak' ${3:+-H 'content-type: application/json' -d "$3"} -w '\n%{http_code}' "$QB/api$2"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
qcard() { qapi POST /projects "{\"name\":\"$1\"}"; local p; p=$(echo "$BODY" | J "d['id']"); qapi POST /boards "{\"name\":\"$1\",\"projectId\":\"$p\"}"; local b; b=$(echo "$BODY" | J "d['id']")
  qapi GET /boards/$b; local l; l=$(echo "$BODY" | J "d['lists'][0]['id']"); qapi POST /lists/$l/cards '{"title":"Q"}'; echo "$BODY" | J "d['id']"; }
QC=$(qcard Quota1); QC2=$(qcard Quota2)
head -c 61440 /dev/urandom > $T/q60.bin
qup() { curl -s -m 15 -o ${3:-/dev/null} -w '%{http_code}' -b "$QJ" -H 'x-requested-with: pinak' -F "file=@$T/q60.bin" ${2:-$QB}/api/cards/$1/attachments; }
eq "Grenze 0,0001 GB (≈ 105 KB): erster Anhang mit 60 KB -> 200" "$(qup $QC '' $T/q1)" 200
QA1=$(J "d['id']" < $T/q1)
eq "zweiter Anhang mit 60 KB im selben Projekt -> 409" "$(qup $QC '' $T/q2)" 409
chk "… mit deutscher Meldung und belegtem Speicher" "grep -q 'Speicherplatz für Anhänge ausgeschöpft' $T/q2 && grep -q '\"code\":\"quota\"' $T/q2"
eq "anderes Projekt hat seine eigene Grenze -> 200" "$(qup $QC2)" 200
qapi GET /projects; eq "Projektliste: belegter und freier Speicher je Projekt (Projektleitung)" "$(echo "$BODY" | J "[(p['storage']['used'], p['storage']['quota'], p['storage']['free'], p['storage']['diskLow']) for p in d if p['name']=='Quota1'][0]")" "(61440, 107374, 45934, False)"
qapi DELETE /attachments/$QA1; eq "Anhang löschen gibt Platz frei" "$CODE" 204
for i in 1 2 3; do qup $QC > $T/qp$i & done; wait
eq "3 gleichzeitige Uploads bei Platz für einen: genau einer angenommen" "$(cat $T/qp1 $T/qp2 $T/qp3 | grep -o 200 | wc -l | tr -d ' ')" 1
eq "… und genau ein Anhang gespeichert" "$(dbq "SELECT count(*) FROM attachments a JOIN cards c ON c.id=a.card_id WHERE c.id='$QC'")" 1
QBID=$(curl -s -b "$QJ" $QB/api/boards | J "[b['id'] for b in d if b['name']=='Quota1'][0]")
{ printf 'RIFF\x00\x00\x00\x00WEBPVP8 '; head -c 61440 /dev/urandom; } > $T/qbg.webp
eq "Hintergrundbild zählt zum Speicher des Projekts: kein Platz mehr -> 409" "$(curl -s -m 15 -o $T/qb -w '%{http_code}' -b "$QJ" -H 'x-requested-with: pinak' -F "file=@$T/qbg.webp" "$QB/api/boards/$QBID/background?for=board")" 409
qapi GET /cards/$QC; QCL=$(echo "$BODY" | J "d['card']['listId']")
qapi POST /cards/$QC/copy "{\"title\":\"Q2\",\"listId\":\"$QCL\",\"parts\":{\"description\":true,\"checklists\":true,\"labels\":true,\"members\":true,\"due\":true,\"attachments\":true}}"
eq "Karte mit Anhängen kopieren über die Grenze -> 409 copy-quota" "$CODE:$(echo "$BODY" | J "d['code']")" "409:copy-quota"
qapi POST /cards/$QC/copy "{\"title\":\"Q3\",\"listId\":\"$QCL\",\"parts\":{\"description\":true,\"checklists\":true,\"labels\":true,\"members\":true,\"due\":true,\"attachments\":false}}"; eq "… ohne Anhänge -> 200" "$CODE" 200
eq "abgelehnte Uploads hinterlassen keine Dateien" "$($DC exec -T pinak sh -c "ls /data/uploads | wc -l" | tr -d ' ')" "$(dbq "SELECT (SELECT count(*) + count(thumb_mime) FROM attachments) + (SELECT count(*) FROM backgrounds)")"
eq "Datenträger fast voll (UPLOAD_MIN_FREE_MB): 507" "$(qup $QC2 http://localhost:3004 $T/qd)" 507
chk "… mit deutscher Meldung und Warnung im Protokoll" "grep -q 'Speicher des Servers ist fast voll' $T/qd && docker logs pinak-disk 2>&1 | grep -q 'Datenträger fast voll'"
eq "… die Projektliste meldet den Server als knapp (frei 0)" "$(curl -s -b "$QJ" http://localhost:3004/api/projects | J "[(p['storage']['free'], p['storage']['diskLow']) for p in d if p['name']=='Quota2'][0]")" "(0, True)"
# MCP add_attachment mit denselben Grenzen: Kontingent, Datenträger, Dateigröße, Anhänge je Karte
qapi GET /me; QAID=$(echo "$BODY" | J "d['id']"); psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE id='$QAID'" >/dev/null
QC3=$(qcard Quota3); QK=pk_$(printf 'T%.0s' $(seq 1 43)); mkkey "$QK" "$QAID" "$(dbq "SELECT b.project_id FROM cards c JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id WHERE c.id='$QC3'")" false
q64() { python3 -I -c "import json,base64,sys; print(json.dumps({'cardId':sys.argv[1],'name':'q.bin','base64':base64.b64encode(open(sys.argv[2],'rb').read()).decode()}))" "$1" "$2"; }
B0=$B; B=$QB; tool "$QK" add_attachment "$(q64 $QC3 $T/q60.bin)"; eq "MCP add_attachment: 60 KB im Kontingent -> angehängt" "$ERR" False
tool "$QK" add_attachment "$(q64 $QC3 $T/q60.bin)"; eq "… zweite Datei über dem Kontingent -> Werkzeugfehler mit Meldung" "$ERR:$(echo "$TXT" | grep -c 'Speicherplatz für Anhänge ausgeschöpft')" "True:1"
QK2=pk_$(printf 'U%.0s' $(seq 1 43)); mkkey "$QK2" "$QAID" "$(dbq "SELECT b.project_id FROM cards c JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id WHERE c.id='$QC2'")" false
B=http://localhost:3004; tool "$QK2" add_attachment "{\"cardId\":\"$QC2\",\"name\":\"a.txt\",\"text\":\"a\"}"; eq "… Datenträger fast voll -> Werkzeugfehler mit Meldung" "$ERR:$(echo "$TXT" | grep -c 'Speicher des Servers ist fast voll')" "True:1"
B=$B0
docker rm -f pinak-quota pinak-disk >/dev/null 2>&1

ct_env pinak-mcpf 3006 -e UPLOAD_MAX_FILE_MB=0.01 -e UPLOAD_MAX_PER_CARD=1
B0=$B; B=http://localhost:3006; FJ=$T/f.jar; loginat $B qa $FJ '{"email":"qa@test.local","name":"qa","groups":["pinak-projektleiter"]}' >/dev/null
fapi() { local out; out=$(curl -s -m 15 -b "$FJ" -X "$1" -H 'x-requested-with: pinak' ${3:+-H 'content-type: application/json' -d "$3"} -w '\n%{http_code}' "$B/api$2"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
fapi POST /projects '{"name":"MCP-Grenzen"}'; FP=$(echo "$BODY" | J "d['id']"); fapi POST /boards "{\"name\":\"MCP-Grenzen\",\"projectId\":\"$FP\"}"; fapi GET /boards/$(echo "$BODY" | J "d['id']")
fapi POST /lists/$(echo "$BODY" | J "d['lists'][0]['id']")/cards '{"title":"F"}'; FC=$(echo "$BODY" | J "d['id']")
FK=pk_$(printf 'S%.0s' $(seq 1 43)); mkkey "$FK" "$QAID" "$FP" false
tool "$FK" add_attachment "{\"cardId\":\"$FC\",\"name\":\"gross.txt\",\"text\":\"$(head -c 20000 /dev/zero | tr '\0' x)\"}"; eq "MCP add_attachment über UPLOAD_MAX_FILE_MB -> Werkzeugfehler mit Grenze" "$ERR:$(echo "$TXT" | grep -c 'zu groß (höchstens 0.01 MB)')" "True:1"
tool "$FK" add_attachment "{\"cardId\":\"$FC\",\"name\":\"a.txt\",\"text\":\"a\"}"; eq "… kleine Datei -> angehängt" "$ERR" False
tool "$FK" add_attachment "{\"cardId\":\"$FC\",\"name\":\"b.txt\",\"text\":\"b\"}"; eq "… über UPLOAD_MAX_PER_CARD -> Werkzeugfehler mit Grenze" "$ERR:$(echo "$TXT" | grep -c 'Höchstens 1 Anhänge je Karte')" "True:1"
eq "… abgelehnte Dateien nicht gespeichert" "$(dbq "SELECT string_agg(name, ',') FROM attachments WHERE card_id='$FC'")" a.txt
B=$B0; docker rm -f pinak-mcpf >/dev/null 2>&1

echo "== MCP: Grenze je Person (MCP_RATE_LIMIT), interne Aufrufe nicht im Limit je IP"
chk "ungültige MCP_RATE_LIMIT -> Konfigurationsfehler" "cfg -e MCP_RATE_LIMIT=abc | grep -q 'MCP_RATE_LIMIT muss eine ganze Zahl'"
chk "MCP_RATE_LIMIT=0 -> Konfigurationsfehler" "cfg -e MCP_RATE_LIMIT=0 | grep -q 'MCP_RATE_LIMIT muss eine ganze Zahl'"
ct_env pinak-mcpl 3005 -e RATE_LIMIT=30 -e MCP_RATE_LIMIT=3
MB=http://localhost:3005; MJ=$T/m.jar
loginat $MB ma $MJ '{"email":"ma@test.local","name":"ma","groups":["pinak-projektleiter"]}' >/dev/null
loginat $MB mb $T/mb.jar '{"email":"mb@test.local","name":"mb","groups":[]}' >/dev/null
mapi() { local out; out=$(curl -s -m 15 -b "$MJ" -X "$1" -H 'x-requested-with: pinak' ${3:+-H 'content-type: application/json' -d "$3"} -w '\n%{http_code}' "$MB/api$2"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
mapi POST /projects '{"name":"MCP-Limit"}'; MP=$(echo "$BODY" | J "d['id']")
mapi POST /boards "{\"name\":\"MCP-Limit\",\"projectId\":\"$MP\"}"; MBD=$(echo "$BODY" | J "d['id']")
mapi GET /boards/$MBD; mapi POST /lists/$(echo "$BODY" | J "d['lists'][0]['id']")/cards '{"title":"Limit"}'; MCD=$(echo "$BODY" | J "d['id']")
MK1=pk_$(printf 'L%.0s' $(seq 1 43)); MK2=pk_$(printf 'M%.0s' $(seq 1 43)); MK3=pk_$(printf 'N%.0s' $(seq 1 43))
mkkey "$MK1" "$(dbq "SELECT id FROM users WHERE name='ma'")" "$MP" false; mkkey "$MK2" "$(dbq "SELECT id FROM users WHERE name='ma'")" "$MP" false; mkkey "$MK3" "$(dbq "SELECT id FROM users WHERE name='mb'")" "$MP" false
OB=$B; B=$MB # mcp()/tool() gegen den Container mit kleinen Grenzen
ITEMS=$(python3 -I -c "import json; print(json.dumps(['P%d' % i for i in range(50)]))")
tool "$MK1" add_checklist "{\"cardId\":\"$MCD\",\"title\":\"Viele\",\"items\":$ITEMS}"; eq "add_checklist mit 50 Punkten (52 interne Aufrufe bei RATE_LIMIT=30) gelingt: interne Aufrufe zählen nicht je IP" "$ERR" False
tool "$MK1" get_card "{\"cardId\":\"$MCD\"}"; eq "… alle 50 Punkte angelegt (2. Werkzeugaufruf)" "$(echo "$TXT" | J "len(d['checklists'][0]['items'])")" 50
tool "$MK1" list_boards; eq "3. Werkzeugaufruf (Grenze 3) gelingt" "$ERR" False
eq "4. Werkzeugaufruf -> 429" "$(curl -s -m 15 -D $T/mh -o $T/mbody -w '%{http_code}' -H "Authorization: Bearer $MK1" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"list_boards","arguments":{}}}' $MB/mcp)" 429
chk "… mit Retry-After und deutscher Meldung samt Wartezeit" "grep -qi '^retry-after: [0-9]' $T/mh && grep -q 'höchstens 3 pro Minute), bitte in [0-9]* s erneut' $T/mbody"
mcp "$MK2" '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_boards","arguments":{}}}'; eq "anderer Schlüssel derselben Person: ebenfalls 429 (Grenze je Person)" "$CODE" 429
mcp "$MK1" '{"jsonrpc":"2.0","id":1,"method":"ping"}'; eq "ping zählt nicht und geht weiter" "$CODE" 200
mcp "$MK1" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; eq "tools/list zählt nicht und geht weiter" "$CODE" 200
mapi GET /me; eq "Browser derselben Adresse arbeitet weiter" "$CODE" 200
mcp "$MK3" "[$(for i in 1 2 3 4; do printf '{"jsonrpc":"2.0","id":%d,"method":"tools/call","params":{"name":"list_boards","arguments":{}}}' $i; [ $i -lt 4 ] && printf ,; done)]"
eq "andere Person: eigene Grenze, Stapel mit 4 Aufrufen -> 3 gelingen, der 4. ist ein Werkzeugfehler" "$CODE:$(echo "$BODY" | J "[x['result'].get('isError', False) for x in sorted(d, key=lambda x: x['id'])]")" "200:[False, False, False, True]"
chk "… mit deutscher Meldung" "echo '$BODY' | grep -q 'Zu viele Werkzeugaufrufe'"
B=$OB
eq "gefälschter Header x-pinak-internal umgeht das Limit je IP nicht" "$(for i in $(seq 1 35); do code -b "$MJ" -H "x-pinak-internal: $(printf 'a%.0s' $(seq 1 64))" $MB/api/version; echo; done | grep -c 429 | awk '{print ($1>0)}')" 1
docker rm -f pinak-mcpl >/dev/null 2>&1
echo "== MCP-Endpunkt abschalten (MCP=false)"
chk "ungültiges MCP -> Konfigurationsfehler" "cfg -e MCP=vielleicht | grep -q 'MCP muss true oder false sein'"
ct_env pinak-mcp0 3012 -e MCP=false
eq "MCP=false: POST /mcp mit gültigem Schlüssel -> 404" "$(curl -s -m 10 -o $T/m0 -w '%{http_code}' -H "Authorization: Bearer $MK1" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' http://localhost:3012/mcp)" 404
chk "… schlichtes 404, nicht die Seite der App" "! grep -qi '<html' $T/m0"
eq "… GET /mcp und /mcp/ -> 404" "$(code http://localhost:3012/mcp):$(code http://localhost:3012/mcp/)" "404:404"
eq "… API-Schlüssel gehen weiter (Kurzbefehl-Route)" "$(code -H "Authorization: Bearer $MK1" http://localhost:3012/api/share/lists)" 200
docker rm -f pinak-mcp0 >/dev/null 2>&1
mcp "$MK1" '{"jsonrpc":"2.0","id":1,"method":"ping"}'; eq "Standard (ohne MCP): Endpunkt antwortet" "$CODE" 200

echo "== Limit je IP zählt auch abgewiesene Anfragen (401/403)"
# /healthz beim Start zählt mit (1–2 Anfragen), daher Bereiche statt genauer Zahlen
ct_env pinak-rl1 3006 -e RATE_LIMIT=12; ct_env pinak-rl2 3007 -e RATE_LIMIT=6
loginat http://localhost:3006 rl $T/rl.jar '{"email":"rl@test.local","name":"rl","groups":[]}' >/dev/null
eq "4 × Upload ohne Anmeldung (Route mit eigener Grenze) -> 401" "$(for i in 1 2 3 4; do code -X POST -H 'x-requested-with: pinak' http://localhost:3006/api/cards/00000000-0000-0000-0000-000000000000/attachments; echo; done | sort -u)" 401
N200=$(for i in $(seq 1 12); do code -b $T/rl.jar http://localhost:3006/api/me; echo; done | grep -c 200)
chk "… zählen ins Limit je IP, Anfragen mit Sitzung zählen einmal: 5–8 von 12 gehen noch durch (war $N200; ohne Zählen der Abgewiesenen 11, doppelt gezählt ≤ 4)" "[ $N200 -ge 5 ] && [ $N200 -le 8 ]"
WK=pk_$(printf 'W%.0s' $(seq 1 43))
R=$(for i in $(seq 1 8); do code -H "Authorization: Bearer $WK" http://localhost:3007/api/me; echo; done)
chk "falscher Schlüssel: nach höchstens 6 × 401 kommt 429 (bisher immer 401)" "[ \$(echo '$R' | grep -c 401) -le 6 ] && echo '$R' | grep -q 429"
eq "… und dann auch ohne Schlüssel und Cookie: 429" "$(code http://localhost:3007/api/me)" 429
eq "… mit Code und deutschem Text statt der Meldung des Plugins" "$(curl -s -m 10 http://localhost:3007/api/me | J "d['code']+'|'+d['error']")" "rate-limit|Zu viele Anfragen. Bitte eine Minute warten."
docker rm -f pinak-rl1 pinak-rl2 >/dev/null 2>&1

echo "== Anbieter mit Rotation (jedes Refresh-Token nur einmal gültig) und Gruppen über UserInfo"
# zweiter Mock mit rotateRefreshToken hinter dev/strict-oidc.mjs (als https://oidc:8080): ein schon eingelöstes Refresh-Token ergibt invalid_grant
python3 -I -c "import json,sys; d=json.load(open('mock-config.json')); d['rotateRefreshToken']=True; json.dump(d,open(sys.argv[1],'w'))" $T/rot.json
docker rm -f pinak-oidc-real pinak-oidc-strict pinak-rg >/dev/null 2>&1
docker run -d --name pinak-oidc-real --network pinak-dev_default --network-alias oidc-real -e JSON_CONFIG_PATH=/config/c.json -e JAVA_TOOL_OPTIONS='-Xmx128m -XX:+UseSerialGC' -v "$PWD/certs:/certs:ro" -v "$T/rot.json:/config/c.json:ro" ghcr.io/navikt/mock-oauth2-server:2.1.10 >/dev/null
$DC stop oidc >/dev/null 2>&1
docker run -d --name pinak-oidc-strict --network pinak-dev_default --network-alias oidc -p 127.0.0.1:8080:8080 -v "$PWD/certs:/certs:ro" -v "$PWD/strict-oidc.mjs:/s.mjs:ro" --entrypoint node pinak:dev /s.mjs >/dev/null
for i in $(seq 1 60); do curl -sk --resolve oidc:8080:127.0.0.1 -o /dev/null -f https://oidc:8080/default/.well-known/openid-configuration && break; sleep 1; done
sx() { curl -sk -m 5 --resolve oidc:8080:127.0.0.1 -X "${2:-GET}" "https://oidc:8080/__$1"; }; xs() { sx stats | J "d['$1']"; }
kdue() { dbq "UPDATE users SET group_checked_at=now()-interval '2 hours' WHERE name='$1'" >/dev/null; }
XJ=$T/xena.jar; login xena "$XJ" "" '["pinak-projektleiter"]'; api "$XJ" GET /me; eq "Anmeldung über den strengen Anbieter" "$CODE" 200
XK=pk_$(printf 'X%.0s' $(seq 1 43)); mkkey "$XK" "$(ukey xena id)" "$PRJ" false
R0=$(ukey xena refresh_token); kdue xena; kapi "$XK" GET /me; eq "Rotation: Schlüsselprüfung klappt" "$CODE" 200
chk "… das neue Token ist bei der Person gespeichert" "[ \"\$(ukey xena refresh_token)\" != \"$R0\" ]"
due xena; api "$XJ" GET /me; eq "… danach Sitzungsprüfung mit dem neuen Token: bleibt angemeldet" "$CODE" 200
kdue xena; kapi "$XK" GET /me; eq "… danach wieder Schlüsselprüfung" "$CODE" 200
due xena; api "$XJ" GET /me; eq "… und wieder Sitzungsprüfung" "$CODE" 200
eq "… kein Token wurde zweimal eingelöst" "$(xs reused)" 0
N0=$(xs refresh); due xena; kdue xena
for i in 1 2 3 4 5; do api "$XJ" GET /me >/dev/null & kapi "$XK" GET /me >/dev/null & done; wait
api "$XJ" GET /me; A1=$CODE; kapi "$XK" GET /me; eq "10 gleichzeitige Anfragen (Sitzung und Schlüssel fällig): danach beide gültig" "$A1-$CODE" "200-200"
eq "… nur eine Anfrage beim Anmeldedienst, keine Wiederverwendung" "$(( $(xs refresh) - N0 ))-$(xs reused)" "1-0"
XJ2=$T/xena2.jar; login xena "$XJ2" "" '["pinak-projektleiter"]'; due xena; api "$XJ" GET /me; B1=$CODE; api "$XJ2" GET /me
eq "zwei Geräte: die neueste Anmeldung liefert das Token, beide Sitzungen bleiben gültig" "$B1-$CODE" "200-200"
eq "… eine Prüfung gilt für alle Sitzungen der Person" "$(dbq "SELECT count(*) >= 2 AND bool_and(checked_at > now()-interval '1 minute') FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='xena')")" t
api "$XJ2" POST /logout; kdue xena; kapi "$XK" GET /me; eq "nach dem Abmelden auf einem Gerät gilt der Schlüssel weiter" "$CODE" 200
sx "mode?m=noid" POST >/dev/null; U0=$(xs userinfo); due xena; api "$XJ" GET /me
eq "Refresh-Antwort ohne ID-Token: Sitzung bleibt, Gruppen kommen aus UserInfo" "$CODE-$(ukey xena can_lead)" "200-t"
chk "… UserInfo wurde abgefragt" "[ \$(xs userinfo) -gt $U0 ]"
sx "mode?m=dropgroups" POST >/dev/null; due xena; api "$XJ" GET /me; eq "… UserInfo ohne die Gruppe der Projektleiter: Recht entzogen" "$CODE-$(ukey xena can_lead)" "200-f"
sx "mode?m=reset" POST >/dev/null; sx "mode?m=revoke" POST >/dev/null; due xena; api "$XJ" GET /me
eq "Anbieter sperrt die Person (invalid_grant bei der Sitzungsprüfung) -> 401" "$CODE" 401
eq "… alle Sitzungen der Person beendet" "$(dbq "SELECT count(*) FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='xena')")" 0
kapi "$XK" GET /me; eq "… und der Schlüssel sofort gesperrt, ohne eigene Prüfung" "$CODE" 401
sx "mode?m=reset" POST >/dev/null; login xena "$XJ" "" '["pinak-projektleiter"]'; kapi "$XK" GET /me; eq "nach neuer Anmeldung gilt der Schlüssel wieder" "$CODE" 200
# Leitungen ohne eigene Anfrage (sweepLeads, 10 s nach dem Start, dann alle 10 Minuten): ein eigener Container prüft gleich nach dem Start
xses() { dbq "SELECT count(*) FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='xena')"; }
lwait() { for i in $(seq 1 40); do [ "$(ukey xena "$1")" = "$2" ] && break; sleep 1; done; ukey xena "$1"; }
dbq "UPDATE users SET group_checked_at=now() WHERE name<>'xena' AND (can_lead OR is_admin)" >/dev/null # nur xena ist fällig (andere Tokens kennt der strenge Anbieter nicht)
sx "mode?m=noid" POST >/dev/null; sx "mode?m=dropgroups" POST >/dev/null; kdue xena; ct_env pinak-lead 3017
eq "Leitung verliert die Gruppe und öffnet Pinak nicht: die Prüfung im Hintergrund lässt die Leitung ruhen" "$(lwait can_lead f)" f
chk "… ihre Sitzungen bleiben (nur die Gruppe fehlt)" "[ \$(xses) -gt 0 ]"
sx "mode?m=reset" POST >/dev/null; login xena "$XJ" "" '["pinak-projektleiter"]'; sx "mode?m=revoke" POST >/dev/null; kdue xena; docker restart pinak-lead >/dev/null
eq "Anbieter sperrt die Leitung: die Prüfung im Hintergrund entzieht die Leitung …" "$(lwait can_lead f)" f
eq "… und beendet ihre Sitzungen" "$(xses)" 0
sx "mode?m=reset" POST >/dev/null; login xena "$XJ" "" '["pinak-projektleiter"]'; G0=$(ukey xena "extract(epoch FROM group_checked_at)::bigint"); docker restart pinak-lead >/dev/null; sleep 15
eq "Leitung kürzlich geprüft: keine Prüfung im Hintergrund (group_checked_at gleich, Leitung wirkt)" "$(ukey xena "extract(epoch FROM group_checked_at)::bigint")-$(ukey xena can_lead)" "$G0-t"
docker rm -f pinak-lead >/dev/null 2>&1
docker rm -f pinak-rg >/dev/null 2>&1; $DC run -d --no-deps --name pinak-rg -p 127.0.0.1:3005:3000 -e BASE_URL=http://localhost:3005 -e OIDC_REQUIRED_GROUP=pinak-users pinak >/dev/null 2>&1; for i in $(seq 1 40); do curl -s -o /dev/null -f http://localhost:3005/healthz && break; sleep 1; done
YJ=$T/yuri.jar; eq "Erforderliche Gruppe beim strengen Anbieter: Anmeldung" "$(loginat http://localhost:3005 yuri $YJ '{"email":"yuri@test.local","name":"yuri","groups":["pinak-users"]}')" 302
sx "mode?m=noid" POST >/dev/null; due yuri; eq "… Prüfung ohne ID-Token, Gruppe laut UserInfo vorhanden: bleibt angemeldet" "$(curl -s -o /dev/null -b $YJ -w '%{http_code}' http://localhost:3005/api/me)" 200
sx "mode?m=dropgroups" POST >/dev/null; due yuri; eq "… Gruppe laut UserInfo verloren: abgemeldet" "$(curl -s -o /dev/null -b $YJ -w '%{http_code}' http://localhost:3005/api/me)" 401
chk "… der Grund steht im Protokoll" "docker logs pinak-rg 2>&1 | grep -q 'nicht mehr in der erforderlichen Gruppe'"
docker rm -f pinak-rg pinak-oidc-strict pinak-oidc-real >/dev/null 2>&1; $DC start oidc >/dev/null 2>&1; sleep 6

echo "== API-Schlüssel aufräumen (KEY_REVOKED_DAYS): löschen erst ohne Verweise aus Verlauf und Benachrichtigungen"
chk "ungültige KEY_REVOKED_DAYS -> Konfigurationsfehler" "cfg -e KEY_REVOKED_DAYS=abc | grep -q 'KEY_REVOKED_DAYS muss eine ganze Zahl'"
chk "KEY_REVOKED_DAYS=366 -> Konfigurationsfehler" "cfg -e KEY_REVOKED_DAYS=366 | grep -q 'KEY_REVOKED_DAYS muss eine ganze Zahl'"
# eigene Schlüssel von lars: alt = seit 31 Tagen widerrufen (ohne Verweis, mit Verlaufseintrag, mit Benachrichtigung), neu = seit 1 Tag abgelaufen, gültig
psql_ "INSERT INTO api_keys(user_id,name,key_hash,prefix,project_id,expires_at,revoked_at) SELECT u.id, x.n, md5(x.n||random()), 'pk_sw', '$LP', now() + x.e, now() + x.r FROM users u, (VALUES ('sw-alt', interval '1 day', interval '-31 days'), ('sw-verlauf', interval '1 day', interval '-31 days'), ('sw-meldung', NULL::interval, interval '-31 days'), ('sw-neu', interval '-1 day', NULL::interval), ('sw-gueltig', interval '1 day', NULL::interval)) x(n,e,r) WHERE u.name='lars'" >/dev/null
SW() { psql_ "SELECT string_agg(name, ',' ORDER BY name) FROM api_keys WHERE name LIKE 'sw-%'"; }
eq "Verlaufseintrag und Benachrichtigung mit Schlüssel angelegt" "$(psql_ "WITH a AS (INSERT INTO card_events(card_id,user_id,key_id,kind) SELECT (SELECT id FROM cards WHERE deleted_at IS NULL LIMIT 1), NULL, id, 'title' FROM api_keys WHERE name='sw-verlauf' RETURNING 1), b AS (INSERT INTO notifications(user_id,key_id,kind) SELECT user_id, id, 'due_digest' FROM api_keys WHERE name='sw-meldung' RETURNING 1) SELECT (SELECT count(*) FROM a) || '/' || (SELECT count(*) FROM b)")" 1/1
ct_env pinak-keys0 3008
KS=; for i in $(seq 1 20); do KS=$(SW); [ "$KS" = "sw-gueltig,sw-meldung,sw-neu,sw-verlauf" ] && break; sleep 0.5; done
eq "Aufräumen beim Start (Standard 30): alter Schlüssel ohne Verweise gelöscht, mit Verlauf/Benachrichtigung bleibt er, neuer und gültiger bleiben" "$KS" "sw-gueltig,sw-meldung,sw-neu,sw-verlauf"
docker rm -f pinak-keys0 >/dev/null 2>&1
psql_ "DELETE FROM card_events WHERE key_id IN (SELECT id FROM api_keys WHERE name='sw-verlauf'); DELETE FROM notifications WHERE key_id IN (SELECT id FROM api_keys WHERE name='sw-meldung')" >/dev/null
ct_env pinak-keys0 3008 -e KEY_REVOKED_DAYS=0
KS=; for i in $(seq 1 20); do KS=$(SW); [ "$KS" = "sw-gueltig" ] && break; sleep 0.5; done
eq "KEY_REVOKED_DAYS=0: ohne Verweise sofort gelöscht (auch der erst gestern abgelaufene), der gültige bleibt" "$KS" "sw-gueltig"
docker rm -f pinak-keys0 >/dev/null 2>&1
psql_ "DELETE FROM api_keys WHERE name LIKE 'sw-%'" >/dev/null

echo "== Kalender-Abo: geheime Adresse, Inhalt, Rechte, Widerruf, neue Adresse"
psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour', group_checked_at=now() WHERE id IN ('$ALICE','$BOB')" >/dev/null
calget() { # url [User-Agent] [If-None-Match] -> CODE, BODY, Kopfzeilen in $T/calh
  local out; out=$(curl -s -m 15 -A "${2:-smoke}" ${3:+-H "If-None-Match: $3"} -D $T/calh -w '\n%{http_code}' "$B${1#http://localhost:3000}")
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}
}
calh() { tr -d '\r' < $T/calh | sed -n "s/^$1: //Ip"; }
unf() { echo "$BODY" | tr -d '\r' | sed -e ':a' -e '$!N;s/\n //;ta' -e 'P;D'; } # Faltung aufheben (Folgezeilen beginnen mit Leerzeichen)
api "$A" GET /calendar-feeds; eq "Liste anfangs leer, eingeschaltet, Frist 30 Tage" "$(echo "$BODY" | J "[d['enabled'], d['locked'], d['revokedDays'], d['feeds']]")" "[True, False, 30, []]"
api "$A" POST /boards "{\"name\":\"Kalender-Board\",\"projectId\":\"$PRJ\"}"; KB=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$KB; KL=$(echo "$BODY" | J "d['lists'][0]['id']"); KLN=$(echo "$BODY" | J "d['lists'][0]['name']")
api "$A" POST /boards/$KB/members "{\"userId\":\"$BOB\",\"role\":\"viewer\"}"
in2=$(date -u -d '+2 days' +%FT%T.000Z); in3=$(date -u -d '+3 days' +%FT%T.000Z); ago40=$(date -u -d '-40 days' +%FT%T.000Z); in400=$(date -u -d '+400 days' +%FT%T.000Z)
mkc() { api "$A" POST /lists/$KL/cards "{\"title\":$1}"; local id; id=$(echo "$BODY" | J "d['id']"); api "$A" PATCH /cards/$id "{\"due\":\"$2\"}"; [ "${3:-}" = mine ] && api "$A" PUT /cards/$id/members/$ALICE; echo "$id"; }
KC1=$(mkc '"Mein Termin"' "$in2" mine); KC2=$(mkc '"Fremder Termin"' "$in3"); KC3=$(mkc '"Erledigt"' "$in2" mine); KC4=$(mkc '"Zu alt"' "$ago40" mine); KC5=$(mkc '"Zu weit"' "$in400" mine)
KC6=$(mkc '"Komma, Semikolon; Rückstrich \\ ok"' "$in3" mine)
api "$A" PATCH /cards/$KC3 '{"dueDone":true}'
api "$A" POST /boards/$KB/labels '{"name":"Bug","color":"#dc2626"}'; KLB=$(echo "$BODY" | J "d['id']"); api "$A" PUT /cards/$KC1/labels/$KLB
api "$A" POST /cards/$KC1/checklists '{"title":"T"}'; api "$A" GET /cards/$KC1; KCL=$(echo "$BODY" | J "d['checklists'][0]['id']")
api "$A" POST /checklists/$KCL/items '{"text":"a"}'; api "$A" POST /checklists/$KCL/items '{"text":"b"}'; api "$A" GET /cards/$KC1; KI=$(echo "$BODY" | J "d['checklists'][0]['items'][0]['id']"); api "$A" PATCH /items/$KI '{"done":true}'

api "$A" POST /calendar-feeds '{"name":"iPhone"}'; eq "Abo erstellen" "$CODE" 200
F1=$(echo "$BODY" | J "d['url']"); F1ID=$(echo "$BODY" | J "d['id']"); F1T=$(echo "$F1" | sed 's|.*/kalender/||; s|\.ics$||')
chk "Adresse: BASE_URL/kalender/ck_ + 43 Zeichen + .ics" "echo '$F1' | grep -qE '^http://localhost:3000/kalender/ck_[A-Za-z0-9_-]{43}\.ics\$'"
eq "Standard: alle Projekte, nur mir zugewiesene, 1 Jahr" "$(echo "$BODY" | J "[d['projectId'], d['onlyMine'], d['status']]")" "[None, True, 'active']"
eq "… Ablauf ≈ 1 Jahr" "$(psql_ "SELECT expires_at > now() + interval '364 days' AND expires_at < now() + interval '367 days' FROM calendar_feeds WHERE id='$F1ID'")" t
eq "In der Datenbank steht nur der Hash" "$(psql_ "SELECT token_hash = '$(printf %s "$F1T" | sha256sum | cut -d' ' -f1)' AND prefix = '${F1T:0:7}' FROM calendar_feeds WHERE id='$F1ID'")" t
api "$A" GET /calendar-feeds; eq "Liste enthält die Adresse nicht" "$(echo "$BODY" | J "['url' in f for f in d['feeds']]")" "[False]"
calget "$F1" 'iOS/18.1 (22B83) dataaccessd/1.0'; eq "Abruf ohne Anmeldung -> 200" "$CODE" 200
eq "… als text/calendar" "$(calh content-type)" "text/calendar; charset=utf-8"
eq "… nicht zwischenspeichern ohne Nachfrage" "$(calh cache-control)" "private, no-cache"
U=$(unf)
chk "… Kalendername „Pinak – iPhone“" "echo \"\$U\" | grep -qx 'X-WR-CALNAME:Pinak – iPhone'"
chk "… meine offene Karte ist drin" "echo \"\$U\" | grep -qx 'SUMMARY:Mein Termin'"
chk "… fremde Karte nicht (nur mir zugewiesene)" "! echo \"\$U\" | grep -q 'Fremder Termin'"
chk "… erledigte Karte nicht" "! echo \"\$U\" | grep -qx 'SUMMARY:Erledigt'"
chk "… Fälligkeit vor mehr als 30 Tagen und in mehr als 1 Jahr nicht" "! echo \"\$U\" | grep -q 'Zu alt' && ! echo \"\$U\" | grep -q 'Zu weit'"
chk "… Sonderzeichen maskiert" "echo \"\$U\" | grep -qF 'SUMMARY:Komma\\, Semikolon\; Rückstrich \\\\ ok'"
chk "… Ort = Board · Liste" "echo \"\$U\" | grep -qxF 'LOCATION:Kalender-Board · $KLN'"
chk "… Notiz mit Projekt, Labels, Personen, Checkliste und Link" "echo \"\$U\" | grep -F 'DESCRIPTION:Projekt: Smoke-Projekt\\nBoard: Kalender-Board\\nListe: $KLN\\nLabels: Bug\\nPersonen: alice\\nCheckliste: 1/2\\n\\nKarte öffnen: http://localhost:3000/b/$KB?karte=$KC1' >/dev/null"
chk "… URL zur Karte und UID = Karten-Id" "echo \"\$U\" | grep -qx 'URL:http://localhost:3000/b/$KB?karte=$KC1' && echo \"\$U\" | grep -qx 'UID:$KC1@localhost:3000'"
api "$A" PUT /me/lang '{"lang":"en"}'; calget "$F1"; U=$(unf)
chk "… in der Sprache der Person, der das Abo gehört (Englisch)" "echo \"\$U\" | grep -F 'DESCRIPTION:Project: Smoke-Projekt\\nBoard: Kalender-Board\\nList: $KLN' >/dev/null && echo \"\$U\" | grep -qF 'Open card: '"
api "$A" PUT /me/lang '{"lang":null}'; calget "$F1"; U=$(unf) # wieder auf Deutsch (Stand für die ETag-Prüfung)
chk "… 15 Minuten Dauer" "python3 -I -c \"import sys,re;u=sys.argv[1];s=re.search(r'UID:$KC1@[^\\n]*\\nDTSTAMP:[^\\n]*\\nDTSTART:(\\S+)\\nDTEND:(\\S+)',u);from datetime import datetime as D;f='%Y%m%dT%H%M%SZ';sys.exit(0 if (D.strptime(s[2],f)-D.strptime(s[1],f)).seconds==900 else 1)\" \"\$U\""
chk "… ohne Beschreibung der Karte und ohne Erinnerung" "! echo \"\$U\" | grep -q VALARM"
ET=$(calh etag); calget "$F1" 'iOS/18.1 (22B83) dataaccessd/1.0' "$ET"; eq "gleicher Stand mit If-None-Match -> 304" "$CODE" 304
eq "HEAD geht auch" "$(curl -s -m 10 -o /dev/null -w '%{http_code}' -I -A 'iOS/18.1 (22B83) dataaccessd/1.0' "$B${F1#http://localhost:3000}")" 200
api "$A" GET /calendar-feeds; eq "zuletzt abgerufen mit App-Namen" "$(echo "$BODY" | J "[d['feeds'][0]['lastUsedAt'] is not None, d['feeds'][0]['lastAgent']]")" "[True, 'iOS-Kalender']"
api "$A" PATCH /cards/$KC1 '{"title":"Mein Termin neu"}'; calget "$F1" x "$ET"; eq "nach einer Änderung: neuer Stand statt 304" "$CODE" 200
api "$A" POST /calendar-feeds '{"name":"Alle","onlyMine":false,"months":3}'; F2=$(echo "$BODY" | J "d['url']"); F2ID=$(echo "$BODY" | J "d['id']")
eq "… Ablauf 3 Monate" "$(psql_ "SELECT expires_at > now() + interval '88 days' AND expires_at < now() + interval '93 days' FROM calendar_feeds WHERE id='$F2ID'")" t
calget "$F2"; chk "Abo „alle Karten“ enthält auch fremde Karten" "unf | grep -qx 'SUMMARY:Fremder Termin'"
api "$A" POST /calendar-feeds "{\"name\":\"Projekt\",\"projectId\":\"$PRJ2\",\"onlyMine\":false,\"months\":null}"; F3=$(echo "$BODY" | J "d['url']")
eq "Abo für ein Projekt, unbegrenzt" "$(echo "$BODY" | J "[d['projectName'], d['expiresAt']]")" "['Smoke-Projekt 2', None]"
calget "$F3"; chk "… enthält keine Karten anderer Projekte" "! unf | grep -q 'Termin'"
api "$A" POST /calendar-feeds "{\"name\":\"x\",\"projectId\":\"$LP\"}"; eq "Projekt ohne Zugang -> 404" "$CODE" 404
api "$A" POST /calendar-feeds '{"name":"x","months":5}'; eq "ungültige Gültigkeit -> 400" "$CODE" 400
api "$A" POST /calendar-feeds '{"name":" "}'; eq "leerer Name -> 400" "$CODE" 400
api "$Bo" POST /calendar-feeds '{"name":"Bob","onlyMine":false}'; FB=$(echo "$BODY" | J "d['url']")
calget "$FB"; chk "Betrachter sieht Karten des Boards" "unf | grep -qx 'SUMMARY:Mein Termin neu'"
api "$A" DELETE /boards/$KB/members/$BOB; calget "$FB"; chk "nach dem Entfernen aus dem Board: Karten sofort weg" "[ $CODE = 200 ] && ! unf | grep -q 'Termin'"
psql_ "UPDATE users SET group_ok_until=NULL, refresh_token=NULL WHERE id='$BOB'" >/dev/null
calget "$FB"; eq "Zugehörigkeit nicht bestätigt (gesperrt, Gruppe weg) -> 404" "$CODE" 404
api "$Bo" GET /calendar-feeds; eq "… die Liste meldet das" "$(echo "$BODY" | J "d['locked']")" True
psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour', group_checked_at=now() WHERE id='$BOB'" >/dev/null
api "$Bo" DELETE /calendar-feeds/$F1ID; eq "fremdes Abo widerrufen -> 404" "$CODE" 404

api "$A" POST /calendar-feeds/$F1ID/rotate; eq "Neue Adresse erzeugen" "$CODE" 200
F1N=$(echo "$BODY" | J "d['url']"); F1NID=$(echo "$BODY" | J "d['id']")
eq "… mit denselben Einstellungen und Ablauf" "$(psql_ "SELECT n.name=o.name AND n.only_mine=o.only_mine AND n.project_id IS NOT DISTINCT FROM o.project_id AND n.expires_at=o.expires_at AND o.revoked_at IS NOT NULL FROM calendar_feeds n, calendar_feeds o WHERE n.id='$F1NID' AND o.id='$F1ID'")" t
calget "$F1N"; chk "… die neue Adresse liefert die Termine" "[ $CODE = 200 ] && unf | grep -qx 'SUMMARY:Mein Termin neu'"
calget "$F1"; U=$(unf); chk "… die alte liefert einen leeren Kalender mit Hinweis „widerrufen“" "[ $CODE = 200 ] && echo \"\$U\" | grep -qx 'SUMMARY:Pinak-Abo widerrufen' && [ \$(echo \"\$U\" | grep -c '^BEGIN:VEVENT') = 1 ] && echo \"\$U\" | grep -q '^DTSTART;VALUE=DATE:'"
api "$A" POST /calendar-feeds/$F1ID/rotate; eq "widerrufenes Abo lässt sich nicht erneuern -> 404" "$CODE" 404
api "$A" DELETE /calendar-feeds/$F2ID; eq "Abo widerrufen -> 204" "$CODE" 204
calget "$F2"; chk "… leerer Kalender mit Hinweis" "unf | grep -qx 'SUMMARY:Pinak-Abo widerrufen' && [ \$(unf | grep -c '^BEGIN:VEVENT') = 1 ]"
api "$A" DELETE /calendar-feeds/$F2ID; eq "zweites Widerrufen -> 404" "$CODE" 404
api "$A" GET /calendar-feeds; eq "Liste: widerrufen mit Frist für den leeren Kalender" "$(echo "$BODY" | J "[(f['status'], f['emptyUntil'] is not None) for f in d['feeds'] if f['id']=='$F2ID'][0]")" "('revoked', True)"
psql_ "UPDATE calendar_feeds SET expires_at=now()-interval '1 day' WHERE id='$F1NID'" >/dev/null
calget "$F1N"; chk "abgelaufenes Abo: leerer Kalender mit Hinweis „abgelaufen“" "unf | grep -qx 'SUMMARY:Pinak-Abo abgelaufen'"
psql_ "UPDATE calendar_feeds SET revoked_at=now()-interval '31 days' WHERE id='$F2ID'" >/dev/null
calget "$F2"; eq "nach CALENDAR_REVOKED_DAYS (30): 404" "$CODE" 404
calget "http://localhost:3000/kalender/ck_$(printf 'Z%.0s' $(seq 1 43)).ics"; eq "unbekannte Adresse -> 404" "$CODE" 404
calget "http://localhost:3000/kalender/ck_kurz.ics"; eq "falsch geformte Adresse -> 404" "$CODE" 404
calget "http://localhost:3000/%6Balender/${F3##*/}"; eq "kodierter Pfad trifft dieselbe Route" "$CODE" 200
mkkey "pk_$(printf 'Q%.0s' $(seq 1 43))" "$ALICE" "$PRJ" false; kapi "pk_$(printf 'Q%.0s' $(seq 1 43))" GET /calendar-feeds; eq "API-Schlüssel dürfen Abos nicht verwalten -> 403" "$CODE" 403
eq "ohne Anmeldung keine Verwaltung" "$(code $B/api/calendar-feeds)" 401
F3T=${F3##*/kalender/}; F3T=${F3T%.ics}
chk "das Geheimnis steht nicht im Protokoll (auch nicht beim kodierten Pfad)" "L=\$($DC logs --no-log-prefix pinak 2>&1); ! echo \"\$L\" | grep -q '$F1T' && ! echo \"\$L\" | grep -q '$F3T' && echo \"\$L\" | grep -q '/kalender/…'"
N=0; for i in $(seq 1 62); do [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$B${F3#http://localhost:3000}")" = 429 ] && N=$((N+1)); done
chk "höchstens 60 Abrufe je Abo und Stunde (danach 429, war $N × 429 nach 3 vorigen Abrufen)" "[ $N -ge 4 ] && [ $N -le 6 ]"
echo "== Kalender-Abo: ein Board, ganztägig, Hinweis bei neuer App, Board gelöscht"
api "$A" POST /calendar-feeds "{\"name\":\"Board-Abo\",\"boardId\":\"$KB\",\"onlyMine\":false,\"allDay\":true}"; FBD=$(echo "$BODY" | J "d['url']"); FBDID=$(echo "$BODY" | J "d['id']")
eq "Abo für ein Board, ganztägig" "$CODE:$(echo "$BODY" | J "[d['boardId']=='$KB', d['boardName'], d['projectId'], d['allDay']]")" "200:[True, 'Kalender-Board', None, True]"
calget "$FBD" 'iOS/18.1 (22B83) dataaccessd/1.0'; U=$(unf)
KDAY=$(python3 -I -c "from datetime import datetime;from zoneinfo import ZoneInfo;print(datetime.fromisoformat('$in3'.replace('Z','+00:00')).astimezone(ZoneInfo('Europe/Vienna')).strftime('%Y%m%d'))")
KHM=$(python3 -I -c "from datetime import datetime;from zoneinfo import ZoneInfo;print(datetime.fromisoformat('$in3'.replace('Z','+00:00')).astimezone(ZoneInfo('Europe/Vienna')).strftime('%H:%M'))")
chk "… ganztägig am Tag in TIMEZONE, Uhrzeit vorn im Titel" "echo \"\$U\" | grep -A4 '^UID:$KC2@' | grep -qx 'DTSTART;VALUE=DATE:$KDAY' && echo \"\$U\" | grep -qx 'SUMMARY:$KHM Fremder Termin'"
chk "… Ende am Folgetag, keine Uhrzeit-Termine" "echo \"\$U\" | grep -A5 '^UID:$KC2@' | grep -q '^DTEND;VALUE=DATE:' && ! echo \"\$U\" | grep -q '^DTSTART:'"
chk "… nur Karten dieses Boards (keine anderen Termine)" "[ \$(echo \"\$U\" | grep -c '^BEGIN:VEVENT') = \$(psql_ \"SELECT count(*) FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id='$KB' AND NOT c.due_done AND c.deleted_at IS NULL AND c.archived_at IS NULL AND c.due >= now() - interval '30 days' AND c.due < now() + interval '1 year'\") ]"
api "$Bo" POST /calendar-feeds "{\"name\":\"x\",\"boardId\":\"$KB\"}"; eq "Board ohne Zugang -> 404" "$CODE" 404
api "$A" PATCH /calendar-feeds/$FBDID '{"allDay":false}'; eq "Termine umstellen ohne neue Adresse" "$CODE:$(echo "$BODY" | J "d['allDay']")" "200:False"
calget "$FBD" 'iOS/18.1 (22B83) dataaccessd/1.0'; U=$(unf); chk "… wieder zur Uhrzeit, Titel ohne Uhrzeit" "echo \"\$U\" | grep -qx 'SUMMARY:Fremder Termin' && ! echo \"\$U\" | grep -q 'VALUE=DATE'"
api "$Bo" PATCH /calendar-feeds/$FBDID '{"allDay":true}'; eq "… fremdes Abo -> 404" "$CODE" 404
api "$A" PATCH /calendar-feeds/$FBDID '{"allDay":"ja"}'; eq "… ungültiger Wert -> 400" "$CODE" 400
api "$A" PATCH /calendar-feeds/$F2ID '{"allDay":true}'; eq "… widerrufenes Abo -> 404" "$CODE" 404
fcn() { psql_ "SELECT count(*) FROM notifications WHERE user_id='$ALICE' AND kind='feed_client' AND data->>'feedId'='$1'"; }
eq "Hinweis: erster Abruf meldet einmal (Bestätigung), gleiche App nicht noch einmal" "$(fcn $FBDID):$(psql_ "SELECT data->>'app', data->>'first' FROM notifications WHERE kind='feed_client' AND data->>'feedId'='$FBDID'")" "1:iOS-Kalender|true"
calget "$FBD" 'Google-Calendar-Importer'; eq "… neue App meldet (ohne „erster“)" "$(fcn $FBDID):$(psql_ "SELECT data->>'app', data->>'first' FROM notifications WHERE kind='feed_client' AND data->>'feedId'='$FBDID' ORDER BY id DESC LIMIT 1")" "2:Google Kalender|false"
api "$A" GET /notifications; eq "… in der Liste der Benachrichtigungen (ohne Karte)" "$(echo "$BODY" | J "[n['kind'] for n in d['items'] if n['kind']=='feed_client' and n['data']['feedId']=='$FBDID'].__len__()")" 2
psql_ "UPDATE calendar_feeds SET agents='{}', last_agent='iOS/18.1 (22B83) dataaccessd/1.0' WHERE id='$FBDID'" >/dev/null
calget "$FBD" 'iOS/18.1 (22B83) dataaccessd/1.0'; eq "… früher schon abgerufen: zuletzt gesehene App gilt still als bekannt" "$(fcn $FBDID):$(psql_ "SELECT agents FROM calendar_feeds WHERE id='$FBDID'")" "2:{iOS-Kalender}"
N2=$(fcn $F2ID); calget "$F2" 'Thunderbird/128'; eq "… widerrufenes Abo (leerer Kalender) meldet nichts" "$(fcn $F2ID)" "$N2"
api "$A" POST /calendar-feeds/$FBDID/rotate; FBDN=$(echo "$BODY" | J "d['id']")
eq "Neue Adresse: Board und Termine bleiben, bekannte Apps beginnen neu" "$(psql_ "SELECT n.board_id='$KB' AND n.all_day=o.all_day AND n.agents='{}' FROM calendar_feeds n, calendar_feeds o WHERE n.id='$FBDN' AND o.id='$FBDID'")" t
api "$A" POST /boards "{\"name\":\"Abo-Board weg\",\"projectId\":\"$PRJ\"}"; KBX=$(echo "$BODY" | J "d['id']")
api "$A" POST /calendar-feeds "{\"name\":\"Weg\",\"boardId\":\"$KBX\"}"; FX=$(echo "$BODY" | J "d['url']"); FXID=$(echo "$BODY" | J "d['id']")
api "$A" DELETE /boards/$KBX; calget "$FX"; U=$(unf)
chk "Board gelöscht: Abo gilt als widerrufen (leerer Kalender mit Hinweis)" "[ $CODE = 200 ] && echo \"\$U\" | grep -qx 'SUMMARY:Pinak-Abo widerrufen'"
api "$A" GET /calendar-feeds; eq "… Liste: widerrufen, Board ohne Namen" "$(echo "$BODY" | J "[(f['status'], f['boardId']=='$KBX', f['boardName']) for f in d['feeds'] if f['id']=='$FXID'][0]")" "('revoked', True, None)"
psql_ "UPDATE calendar_feeds SET revoked_at=now() WHERE id='$FBDN'" >/dev/null
psql_ "INSERT INTO calendar_feeds(user_id,name,token_hash,prefix) SELECT '$ALICE','f'||g,md5(g::text||'cal'),'ck_fill' FROM generate_series(1,9) g" >/dev/null
api "$A" POST /calendar-feeds '{"name":"zuviel"}'; eq "höchstens 10 aktive Abos -> 400" "$CODE" 400
chk "ungültige CALENDAR_REVOKED_DAYS -> Konfigurationsfehler" "cfg -e CALENDAR_REVOKED_DAYS=abc | grep -q 'CALENDAR_REVOKED_DAYS muss eine ganze Zahl'"
chk "CALENDAR_REVOKED_DAYS=366 -> Konfigurationsfehler" "cfg -e CALENDAR_REVOKED_DAYS=366 | grep -q 'CALENDAR_REVOKED_DAYS muss eine ganze Zahl'"
ct_env pinak-cal0 3008 -e CALENDAR_REVOKED_DAYS=0
chk "CALENDAR_REVOKED_DAYS=0: widerrufenes Abo sofort 404" "[ \$(curl -s -m 10 -o /dev/null -w '%{http_code}' http://localhost:3008${F1#http://localhost:3000}) = 404 ]"
docker rm -f pinak-cal0 >/dev/null 2>&1
ct_env pinak-cal1 3008 -e REVALIDATE_MINUTES=0
chk "ohne REVALIDATE_MINUTES: Abos aus (Abruf 404)" "[ \$(curl -s -m 10 -o /dev/null -w '%{http_code}' http://localhost:3008${F3#http://localhost:3000}) = 404 ]"
docker rm -f pinak-cal1 >/dev/null 2>&1
echo "== Kalender-Abo ein/aus (CALENDAR_FEEDS, Standard aus)"
api "$A" GET /me; eq "eingeschaltet: /api/me meldet calendarFeeds" "$(echo "$BODY" | J "d['calendarFeeds']")" True
ct_env pinak-cal2 3008 -e CALENDAR_FEEDS=
eq "ohne CALENDAR_FEEDS: Verwaltung gibt es nicht (404 statt 401)" "$(code http://localhost:3008/api/calendar-feeds)" 404
eq "… gültige Adresse eines Abos -> 404" "$(curl -s -m 10 -o $T/c2 -w '%{http_code}' http://localhost:3008${F3#http://localhost:3000})" 404
chk "… schlichtes 404, nicht die Seite der App" "! grep -qi '<html' $T/c2"
eq "… auch kodiert (/%6Balender/…) -> 404" "$(code http://localhost:3008/%6Balender/${F3##*/})" 404
eq "eingeschaltet: ohne Anmeldung 401 an der Verwaltung" "$(code $B/api/calendar-feeds)" 401
docker rm -f pinak-cal2 >/dev/null 2>&1
ct_env pinak-cal3 3008 -e CALENDAR_FEEDS=false
eq "CALENDAR_FEEDS=false: aus" "$(code http://localhost:3008${F3#http://localhost:3000})" 404
docker rm -f pinak-cal3 >/dev/null 2>&1
chk "ungültiges CALENDAR_FEEDS -> Konfigurationsfehler" "cfg -e CALENDAR_FEEDS=vielleicht | grep -q 'CALENDAR_FEEDS muss true oder false sein'"
chk "eingeschaltet ohne REVALIDATE_MINUTES: Hinweis beim Start" "cfg -e CALENDAR_FEEDS=true -e REVALIDATE_MINUTES=0 | grep -q 'CALENDAR_FEEDS ist eingeschaltet, Kalender-Abos bleiben aber aus'"
chk "ausgeschaltet: kein Hinweis" "! cfg -e REVALIDATE_MINUTES=0 | grep -q 'CALENDAR_FEEDS ist eingeschaltet'"

echo "== Sitzungsdauer (SESSION_DAYS)"
sdays() { awk '$6 ~ /pinak_sid$/ {printf "%.2f", ($5 - systime()) / 86400}' "$1"; } # Restlaufzeit des Cookies im Jar in Tagen
sdb() { psql_ "SELECT round((extract(epoch FROM max(s.expires_at) - now()) / 86400)::numeric, 2) FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.name='$1'"; }
inday() { awk -v v="$1" -v d="$2" 'BEGIN { exit !(v > d - 0.01 && v <= d) }'; }
SJ=$T/sess7.jar; login sess7 "$SJ"
chk "ohne SESSION_DAYS: Cookie gilt 7 Tage (war $(sdays $SJ))" "inday $(sdays $SJ) 7"
chk "… und expires_at in der Datenbank 7 Tage (war $(sdb sess7))" "inday $(sdb sess7) 7"
ct_env pinak-sess30 3014 -e SESSION_DAYS=30
S30=$T/sess30.jar; loginat http://localhost:3014 sess30 $S30 '{"email":"sess30@test.local","name":"sess30","groups":[]}' >/dev/null
eq "SESSION_DAYS=30: angemeldet" "$(code -b $S30 http://localhost:3014/api/me)" 200
chk "… Cookie gilt 30 Tage (war $(sdays $S30))" "inday $(sdays $S30) 30"
chk "… expires_at 30 Tage (war $(sdb sess30))" "inday $(sdb sess30) 30"
eq "bestehende Sitzung (7 Tage) gilt auch dort" "$(code -b $SJ http://127.0.0.1:3014/api/me)" 200
chk "… und behält ihren Ablauf, Benutzung verlängert nichts (war $(sdb sess7))" "inday $(sdb sess7) 7"
for i in 1 2 3; do code -b $S30 http://localhost:3014/api/me >/dev/null; done
chk "Benutzung verlängert auch die neue Sitzung nicht (war $(sdb sess30))" "inday $(sdb sess30) 30"
psql_ "DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE name='sess30')" >/dev/null
eq "Entzug wie revoke-sessions.sh wirkt sofort (401)" "$(code -b $S30 http://localhost:3014/api/me)" 401
docker rm -f pinak-sess30 >/dev/null 2>&1
chk "SESSION_DAYS=0 -> Konfigurationsfehler" "cfg -e SESSION_DAYS=0 | grep -q 'SESSION_DAYS muss eine ganze Zahl von 1 bis 90'"
chk "SESSION_DAYS=91 -> Konfigurationsfehler" "cfg -e SESSION_DAYS=91 | grep -q 'SESSION_DAYS muss eine ganze Zahl von 1 bis 90'"
chk "SESSION_DAYS=abc -> Konfigurationsfehler" "cfg -e SESSION_DAYS=abc | grep -q 'SESSION_DAYS muss eine ganze Zahl von 1 bis 90'"
chk "SESSION_DAYS=30 ohne REVALIDATE_MINUTES: Hinweis beim Start" "cfg -e SESSION_DAYS=30 -e REVALIDATE_MINUTES=0 | grep -q 'Hinweis: SESSION_DAYS=30 ohne REVALIDATE_MINUTES'"
chk "SESSION_DAYS=30 mit REVALIDATE_MINUTES: kein Hinweis" "! cfg -e SESSION_DAYS=30 -e REVALIDATE_MINUTES=720 | grep -q 'Hinweis: SESSION_DAYS'"
chk "SESSION_DAYS=7 ohne REVALIDATE_MINUTES: kein Hinweis" "! cfg -e SESSION_DAYS=7 -e REVALIDATE_MINUTES=0 | grep -q 'Hinweis: SESSION_DAYS'"

echo "== Zeitauswertung ein/aus (TIME_REPORTS, Standard aus)"
api "$A" GET /me; eq "eingeschaltet: /api/me meldet timeReports und timeViews" "$(echo "$BODY" | J "str(d['timeReports'])+'|'+str(d['timeViews'] is not None)")" "True|True"
ct_env pinak-rep0 3013 -e TIME_REPORTS=
RJ=$T/rep0.jar; loginat http://localhost:3013 alice $RJ '{"email":"alice@test.local","name":"alice","groups":["pinak-projektleiter"]}' >/dev/null
eq "ohne TIME_REPORTS: /api/me ohne Zeitauswertung" "$(curl -s -m 10 -b $RJ http://localhost:3013/api/me | J "str(d['timeReports'])+'|'+str(d['timeViews'])")" "False|None"
eq "… /api/time/report und /api/time/entries gibt es nicht (404)" "$(code -b $RJ "http://localhost:3013/api/time/report?scope=me"):$(code -b $RJ "http://localhost:3013/api/time/entries?scope=me")" "404:404"
eq "… Rücksprung auf /zeiten nach der Anmeldung wird zu /" "$(l=$(curl -s -m 10 -c $RJ -b $RJ -o /dev/null -w '%{redirect_url}' 'http://localhost:3013/auth/login?next=%2Fzeiten'); c=$(curl -sk -m 10 --resolve oidc:8080:127.0.0.1 -o /dev/null -w '%{redirect_url}' --data-urlencode username=alice --data-urlencode 'claims={"email":"alice@test.local","name":"alice","groups":["pinak-projektleiter"]}' "$l"); curl -s -m 10 -c $RJ -b $RJ -o /dev/null -w '%{redirect_url}' "http://localhost:3013${c#http://localhost:3013}")" "http://localhost:3013/"
eq "… Zeiterfassung an der Karte bleibt (Timer-Route antwortet, nur ohne Karte 404 statt 401)" "$(code -b $RJ -X POST -H 'x-requested-with: pinak' http://localhost:3013/api/cards/00000000-0000-0000-0000-000000000000/timer/start)" 404
docker rm -f pinak-rep0 >/dev/null 2>&1
chk "ungültiges TIME_REPORTS -> Konfigurationsfehler" "cfg -e TIME_REPORTS=vielleicht | grep -q 'TIME_REPORTS muss true oder false sein'"
echo "== Schnittstelle v1 ein/aus (API_V1, Standard aus)"
psql_ "UPDATE users SET group_ok_until=now()+interval '1 hour' WHERE id='$ALICE'" >/dev/null; mkkey "$K1" "$ALICE" "$PRJ" false
ct_env pinak-v1off 3015 -e API_V1=
eq "ohne API_V1: /api/v1/me mit Schlüssel -> 404" "$(code -H "Authorization: Bearer $K1" http://localhost:3015/api/v1/me)" 404
eq "… auch die Spezifikation" "$(code -H "Authorization: Bearer $K1" http://localhost:3015/api/v1/openapi.json)" 404
eq "… die übrigen Schlüssel-Routen gehen weiter" "$(code -H "Authorization: Bearer $K1" http://localhost:3015/api/boards)" 200
docker rm -f pinak-v1off >/dev/null 2>&1
# Warnung vor dem Ablauf (D8): Lauf beim Start eines zweiten Containers (dieselbe Datenbank), danach stündlich
api "$A" POST /projects/$PRJ/services '{"name":"Ablauf"}'; SVA=$(echo "$BODY" | J "d['id']"); api "$A" POST /services/$SVA/key '{"days":30}'
psql_ "UPDATE api_keys SET expires_at=now()+interval '10 days' WHERE user_id='$SVA'" >/dev/null
ct_env pinak-svwarn 3016; sleep 2; docker rm -f pinak-svwarn >/dev/null 2>&1
eq "Schlüssel läuft in 10 Tagen ab: eine Benachrichtigung an die Projektleitung (ohne Push)" "$(psql_ "SELECT count(*), bool_and(push_at IS NULL) FROM notifications WHERE kind='service_key' AND user_id='$ALICE' AND data->>'serviceId'='$SVA'")" "1|t"
ct_env pinak-svwarn 3016; sleep 2; docker rm -f pinak-svwarn >/dev/null 2>&1
eq "… beim nächsten Lauf nicht noch einmal" "$(psql_ "SELECT count(*) FROM notifications WHERE kind='service_key' AND user_id='$ALICE' AND data->>'serviceId'='$SVA'")" 1
psql_ "UPDATE api_keys SET expires_at=now()+interval '2 days' WHERE user_id='$SVA'" >/dev/null; ct_env pinak-svwarn 3016; sleep 2; docker rm -f pinak-svwarn >/dev/null 2>&1
eq "… 3 Tage vorher die zweite" "$(psql_ "SELECT (SELECT count(*) FROM notifications WHERE kind='service_key' AND user_id='$ALICE' AND data->>'serviceId'='$SVA'), (SELECT warned FROM api_keys WHERE user_id='$SVA' AND revoked_at IS NULL)")" "2|3"
api "$A" GET "/notifications?limit=50"; eq "… in der Inbox mit Name und Projekt" "$(echo "$BODY" | J "[(n['data']['service'], n['data']['project']) for n in d['items'] if n['kind']=='service_key'][0]")" "('Ablauf', 'Smoke-Projekt')"
api "$A" DELETE /services/$SVA
chk "ungültiges API_V1 -> Konfigurationsfehler" "cfg -e API_V1=vielleicht | grep -q 'API_V1 muss true oder false sein'"
chk "API_V1_RATE_LIMIT=0 -> Konfigurationsfehler" "cfg -e API_V1_RATE_LIMIT=0 | grep -q 'API_V1_RATE_LIMIT muss eine ganze Zahl ab 1'"
echo "== Verlauf aus (CARD_HISTORY_DAYS=0) und Konfiguration"
chk "CARD_HISTORY_DAYS=abc -> Konfigurationsfehler" "cfg -e CARD_HISTORY_DAYS=abc | grep -q 'CARD_HISTORY_DAYS muss eine ganze Zahl von 0 bis 3650'"
chk "CARD_HISTORY_DAYS=3651 -> Konfigurationsfehler" "cfg -e CARD_HISTORY_DAYS=3651 | grep -q 'CARD_HISTORY_DAYS muss'"
ct_env pinak-hist0 3009 -e CARD_HISTORY_DAYS=0
HJ=$T/h0.jar; loginat http://localhost:3009 alice $HJ '{"email":"alice@test.local","name":"alice","groups":["pinak-projektleiter"]}' >/dev/null
happ() { local out; out=$(curl -s -m 15 -b "$HJ" -X "$1" -H 'x-requested-with: pinak' ${3:+-H 'content-type: application/json' -d "$3"} -w '\n%{http_code}' "http://localhost:3009/api$2"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
happ GET /me; eq "aus: /api/me meldet historyDays 0" "$(echo "$BODY" | J "d['historyDays']")" 0
happ GET /boards/$BID; HL=$(echo "$BODY" | J "d['lists'][0]['id']")
happ POST /lists/$HL/cards '{"title":"Ohne Verlauf"}'; HC=$(echo "$BODY" | J "d['id']"); happ PATCH /cards/$HC '{"title":"Ohne Verlauf 2"}'
eq "aus: nichts geschrieben" "$(psql_ "SELECT count(*) FROM card_events WHERE card_id='$HC'")" 0
happ GET /cards/$HC/history; eq "aus: Route gibt es nicht -> 404" "$CODE" 404
happ PATCH /cards/$NH '{"title":"Heute fällig (ohne Verlauf)"}'
eq "Verlauf aus: Benachrichtigungen kommen trotzdem" "$CODE:$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB' AND card_id='$NH' AND kind='title'")" "204:1"
docker rm -f pinak-hist0 >/dev/null 2>&1
echo "== Benachrichtigungen aus (NOTIFICATIONS=false), TIMEZONE und tägliche Zusammenfassung"
chk "ungültiges NOTIFICATIONS -> Konfigurationsfehler" "cfg -e NOTIFICATIONS=vielleicht | grep -q 'NOTIFICATIONS muss true oder false sein'"
VAP="-e PUSH_VAPID_PUBLIC=BElzoHpGPu8PrwGJjpPeDcwVlOD-2NnQBBVrQGL9fNo9UZKMTsUNdIRfFtaBY0TONEECcR32OIXXpzJgbl4KTwg -e PUSH_VAPID_PRIVATE=O78h_gXDLMVn1Ww9A2R3FYx7_pUYnY1biqU_2iaJ1FU"
chk "Push: nur ein VAPID-Schlüssel -> Konfigurationsfehler" "cfg -e PUSH_VAPID_PUBLIC=BElzoHpGPu8PrwGJjpPeDcwVlOD-2NnQBBVrQGL9fNo9UZKMTsUNdIRfFtaBY0TONEECcR32OIXXpzJgbl4KTwg | grep -q 'gehören zusammen'"
chk "Push: ungültige VAPID-Schlüssel -> Konfigurationsfehler" "cfg -e PUSH_VAPID_PUBLIC=abc -e PUSH_VAPID_PRIVATE=def | grep -q 'PUSH_VAPID_PUBLIC/PUSH_VAPID_PRIVATE sind ungültig'"
chk "Push: PUSH_CONTACT ohne mailto:/https: -> Konfigurationsfehler" "cfg $VAP -e PUSH_CONTACT=kontakt | grep -q 'PUSH_CONTACT muss mit mailto: oder https:// beginnen'"
chk "Push: PUSH_HOSTS mit Unsinn -> Konfigurationsfehler" "cfg -e 'PUSH_HOSTS=push.example.com,ab/c' | grep -q 'PUSH_HOSTS: „ab/c“ ist kein Hostname'"
chk "Push: PUSH_GAP_MINUTES keine Zahl -> Konfigurationsfehler" "cfg -e PUSH_GAP_MINUTES=10m | grep -q 'PUSH_GAP_MINUTES muss eine ganze Zahl von 0 bis 1440 sein'"
chk "Push: PUSH_DAILY_MAX 0 -> Konfigurationsfehler" "cfg -e PUSH_DAILY_MAX=0 | grep -q 'PUSH_DAILY_MAX muss eine ganze Zahl von 1 bis 1000 sein'"
chk "Push: mit https-BASE_URL ohne PUSH_CONTACT kein Fehler beim Prüfen der Konfiguration" "! cfg $VAP | grep -q 'Konfigurationsfehler'"
chk "unbekannte DEFAULT_LANGUAGE -> Konfigurationsfehler" "cfg -e DEFAULT_LANGUAGE=xx | grep -q 'DEFAULT_LANGUAGE muss eine dieser Sprachen sein: de, en'"
chk "ungültige TIMEZONE -> Konfigurationsfehler" "cfg -e TIMEZONE=Mars/Olymp | grep -q 'TIMEZONE muss eine Zeitzone wie Europe/Vienna sein'"
ct_env pinak-noti0 3010 -e NOTIFICATIONS=false
NJ0=$T/n0.jar; loginat http://localhost:3010 alice $NJ0 '{"email":"alice@test.local","name":"alice","groups":["pinak-projektleiter"]}' >/dev/null
napp() { local out; out=$(curl -s -m 15 -b "$NJ0" -X "$1" -H 'x-requested-with: pinak' ${3:+-H 'content-type: application/json' -d "$3"} -w '\n%{http_code}' "http://localhost:3010/api$2"); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
napp GET /me; eq "aus: /api/me meldet notifications false" "$(echo "$BODY" | J "d['notifications']")" False
napp GET /notifications/count; eq "aus: Routen gibt es nicht -> 404" "$CODE" 404
n0=$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB'"); napp PATCH /cards/$NH '{"title":"Heute fällig (aus)"}'
eq "aus: nichts geschrieben" "$CODE:$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB'")" "204:$n0"
docker rm -f pinak-noti0 >/dev/null 2>&1
# Zusammenfassung: eine Zeitzone wählen, in der es gerade zwischen 8 und 20 Uhr ist (der Lauf beginnt erst ab 7:00 Ortszeit)
TZX=$(python3 -c "import datetime as d; h=d.datetime.now(d.timezone.utc).hour; print(next('Etc/GMT%+d' % -o for o in range(-12, 15) if 8 <= (h + o) % 24 < 20))")
psql_ "DELETE FROM notify_runs; DELETE FROM notifications WHERE kind='due_digest'" >/dev/null
ct_env pinak-due 3011 -e TIMEZONE=$TZX
for i in $(seq 1 20); do [ "$(psql_ "SELECT count(*) FROM notify_runs")" -gt 0 ] && break; sleep 0.5; done; sleep 1
eq "Zusammenfassung ($TZX): eine Meldung für Bob, heute 1 und überfällig 1, Erledigtes nicht" "$(psql_ "SELECT count(*) || ':' || max((data->>'today') || '/' || (data->>'overdue')) FROM notifications WHERE user_id='$BOB' AND kind='due_digest'")" "1:1/1"
eq "… nur zugeordnete Personen (alice hat keine)" "$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$ALICE' AND kind='due_digest'")" 0
docker rm -f pinak-due >/dev/null 2>&1; ct_env pinak-due 3011 -e TIMEZONE=$TZX; sleep 2
eq "… Neustart am selben Tag: keine zweite" "$(psql_ "SELECT count(*) FROM notifications WHERE user_id='$BOB' AND kind='due_digest'")" 1
docker rm -f pinak-due >/dev/null 2>&1
api "$Bo" GET /notifications; eq "Liste: Zusammenfassung mit den Karten" "$(echo "$BODY" | J "sorted(c['title'] for x in d['items'] if x['kind']=='due_digest' for c in x['data']['cards'])")" "['Gestern fällig', 'Heute fällig (aus)']"
psql_ "DELETE FROM members WHERE board_id='$NTB' AND user_id='$BOB'" >/dev/null; api "$Bo" GET /notifications; eq "… ohne Zugriff aufs Board (beim Lesen geprüft): Karten ausgeblendet, Zeile entfällt" "$(echo "$BODY" | J "[x for x in d['items'] if x['kind']=='due_digest']")" "[]"


echo "== Abstürze der Oberfläche melden (POST /api/client-errors)"
CE=$T/ce.jar; login crashy "$CE"
ceip() { curl -s -m 10 -o /dev/null -w '%{http_code}' -b "$CE" -H "X-Forwarded-For: $1" -H 'x-requested-with: pinak' -H 'content-type: application/json' -d "$2" $B/api/client-errors; }
eq "Meldung mit Sitzung: 204" "$(ceip 10.77.0.1 '{"area":"view","message":"smoke-absturz","path":"/b/x?karte=geheim"}')" 204
sleep 1; L=$($DC logs --no-log-prefix --since 2m pinak 2>&1 | grep 'smoke-absturz' | tail -1)
eq "… steht im Protokoll, Pfad ohne Query" "$(echo "$L" | grep -o '"path":"[^"]*"')" '"path":"/b/x"'
eq "… mit Person" "$(echo "$L" | grep -c '"uid":"')" 1
eq "ohne Sitzung: 401" "$(code -X POST -H 'x-requested-with: pinak' -H 'content-type: application/json' -d '{"area":"app","message":"x"}' $B/api/client-errors)" 401
eq "ohne CSRF-Header: 403" "$(code -X POST -b "$CE" -H 'content-type: application/json' -d '{"area":"app","message":"x"}' $B/api/client-errors)" 403
eq "falscher Bereich: 400" "$(ceip 10.77.0.2 '{"area":"server","message":"x"}')" 400
eq "ohne Meldung: 400" "$(ceip 10.77.0.2 '{"area":"app"}')" 400
CEK=pk_$(printf 'E%.0s' $(seq 1 43)); mkkey "$CEK" "$(psql_ "SELECT id FROM users WHERE name='crashy'")" "$PRJ2" false
kapi "$CEK" POST /client-errors '{"area":"app","message":"x"}'; eq "API-Schlüssel: gesperrt (403)" "$CODE" 403
R=""; for i in $(seq 1 11); do R="$R $(ceip 10.77.0.3 '{"area":"app","message":"flut"}')"; done
eq "höchstens 10 je Minute und IP, dann 429" "$(echo $R | tr ' ' '\n' | sort | uniq -c | awk '{printf "%sx%s ", $2, $1}')" "204x10 429x1 "

echo "== Projekt exportieren (GET /api/projects/:id/export)"
EA=$T/ex-a.jar; EB=$T/ex-b.jar; EC=$T/ex-c.jar; ER=$T/ex-r.jar; ED=$T/ex-d.jar
login exa "$EA" "" '["pinak-projektleiter"]'; login exb "$EB"; login exc "$EC"; login exr "$ER" "" '["pinak-admins"]'; login exd "$ED"
api "$EA" POST /projects '{"name":"Export Test"}'; EXP=$(echo "$BODY" | J "d['id']"); api "$EA" PATCH /projects/$EXP '{"timeTracking":true}'
api "$EA" POST /boards "{\"name\":\"Ex-Board\",\"projectId\":\"$EXP\"}"; EXB=$(echo "$BODY" | J "d['id']"); api "$EA" PATCH /boards/$EXB '{"dueSoonHours":36}'
EXBU=$(psql_ "SELECT id FROM users WHERE name='exb'"); EXCU=$(psql_ "SELECT id FROM users WHERE name='exc'")
api "$EA" POST /boards/$EXB/members "{\"userId\":\"$EXBU\",\"role\":\"editor\"}"; api "$EA" POST /boards/$EXB/members "{\"userId\":\"$EXCU\",\"role\":\"viewer\"}"
api "$EA" POST /boards/$EXB/lists '{"name":"Offen"}'; api "$EA" GET /boards/$EXB; EXL=$(echo "$BODY" | J "d['lists'][0]['id']")
exc_() { api "$EA" POST /lists/$EXL/cards "{\"title\":\"$1\"}"; echo "$BODY" | J "d['id']"; }
EK1=$(exc_ Normal); EK2=$(exc_ Archiviert); EK3=$(exc_ Papierkorb)
api "$EB" POST /cards/$EK1/comments '{"body":"Kommentar von exb"}'
api "$EB" POST /cards/$EK1/time-entries '{"startedAt":"2026-01-05T09:00:00Z","endedAt":"2026-01-05T10:00:00Z"}'
api "$EA" POST /cards/$EK1/time-entries '{"startedAt":"2026-01-05T11:00:00Z","endedAt":"2026-01-05T11:30:00Z"}'
head -c 20000000 /dev/urandom > $T/ex.bin; printf 'Inhalt' > $T/ex.txt
EAT=$(curl -s -m 15 -b "$EA" -H 'x-requested-with: pinak' -F "file=@$T/ex.txt;type=text/plain" $B/api/cards/$EK1/attachments | J "d['id']")
psql_ "UPDATE attachments SET name='../../böse.txt' WHERE id='$EAT'" >/dev/null
# Verweise auf den Anhang (att:<Id>) in Beschreibung und Kommentar: Export behält sie, die Übersicht zeigt auf die Datei, der Import setzt die neue Kennung ein
api "$EA" PATCH /cards/$EK1 "{\"description\":\"<p>Siehe <a href=\\\"att:$EAT\\\">Datei</a></p>\"}"; psql_ "UPDATE comments SET body=body || ' [Datei](att:$EAT)' WHERE card_id='$EK1'" >/dev/null # Name wie aus einem fremden Upload: darf beim Entpacken nicht ausbrechen
curl -s -m 30 -b "$EA" -H 'x-requested-with: pinak' -F "file=@$T/ex.bin;type=application/octet-stream" $B/api/cards/$EK1/attachments >/dev/null
api "$EA" POST /cards/$EK2/archive; api "$EA" DELETE /cards/$EK3
# archivierte Karte einer gelöschten Liste kommt mit; zugeordnete Person und Erwähnung für die Zuordnung über die E-Mail
api "$EA" POST /boards/$EXB/lists '{"name":"Weg"}'; api "$EA" GET /boards/$EXB; EXL2=$(echo "$BODY" | J "[l['id'] for l in d['lists'] if l['name']=='Weg'][0]")
api "$EA" POST /lists/$EXL2/cards '{"title":"ArchivWeg"}'; EK4=$(echo "$BODY" | J "d['id']"); api "$EA" POST /cards/$EK4/archive; api "$EA" DELETE /lists/$EXL2
psql_ "INSERT INTO card_members(card_id, user_id) VALUES('$EK1', '$EXBU'); UPDATE comments SET mentions=ARRAY['$EXBU']::uuid[] WHERE card_id='$EK1'" >/dev/null
exchk() { code -b "$1" $B/api/projects/$EXP/export/check; }
eq "Prüfung: Projektleitung 204" "$(exchk "$EA")" 204
eq "Prüfung: Bearbeiter, Betrachter, Administrator ohne Leitung 403; fremde Person 404" "$(exchk "$EB") $(exchk "$EC") $(exchk "$ER") $(exchk "$ED")" "403 403 403 404"
eq "Export: Bearbeiter 403, fremde Person 404, ohne Anmeldung 401" "$(code -b "$EB" $B/api/projects/$EXP/export) $(code -b "$ED" $B/api/projects/$EXP/export) $(code $B/api/projects/$EXP/export)" "403 404 401"
EXK=pk_$(printf 'X%.0s' $(seq 1 43)); mkkey "$EXK" "$(psql_ "SELECT id FROM users WHERE name='exa'")" "$EXP" true
kapi "$EXK" GET /projects/$EXP/export; eq "API-Schlüssel der Leitung: gesperrt (403)" "$CODE" 403
exget() { rm -rf $T/exz; mkdir -p $T/exz; curl -s -m 60 -b "$EA" -D $T/exz/h -o $T/exz/x.zip -w '%{http_code}' "$B/api/projects/$EXP/export$1"; }
exzip() { python3 -I - "$T/exz/x.zip" "$1" <<'PY'
import sys, zipfile, json
z = zipfile.ZipFile(sys.argv[1]); names = z.namelist(); d = json.loads(z.read('projekt.json'))
cards = {c['title']: c for b in d['boards'] for l in b['lists'] for c in l['cards']}
print(eval(sys.argv[2]))
PY
}
eq "Export: 200 als ZIP" "$(exget '') $(grep -ci '^content-type: application/zip' $T/exz/h)" "200 1"
eq "… Dateiname mit Projekt und Datum" "$(grep -io "filename\*=UTF-8''pinak-Export-Test-[0-9-]*\.zip" $T/exz/h | wc -l)" 1
eq "… ZIP fehlerfrei" "$(exzip "z.testzip()")" None
eq "… LIESMICH, projekt.json, uebersicht.html" "$(exzip "sorted(n for n in names if '/' not in n)")" "['LIESMICH.txt', 'projekt.json', 'uebersicht.html']"
eq "… Format und Optionen" "$(exzip "(d['format'], d['version'], d['options'])")" "('pinak-export', 2, {'attachments': True, 'history': False})"
eq "… Karten mit Archiv, ohne Papierkorb" "$(exzip "sorted(cards)")" "['ArchivWeg', 'Archiviert', 'Normal']"
eq "… gelöschte Liste nur mit ihrer archivierten Karte (deleted)" "$(exzip "[(l['name'], [c['title'] for c in l['cards']]) for b in d['boards'] for l in b['lists'] if l['deleted']]")" "[('Weg', ['ArchivWeg'])]"
eq "… archivierte Karte mit Datum" "$(exzip "cards['Archiviert']['archivedAt'] is not None and cards['Normal']['archivedAt'] is None")" True
eq "… Zeiten aller Personen" "$(exzip "len(cards['Normal']['timeEntries'])")" 2
eq "… Kommentar mit Verfasser" "$(exzip "[c['body'] for c in cards['Normal']['comments']]==['Kommentar von exb [Datei](att:$EAT)'] and cards['Normal']['comments'][0]['user']=='$EXBU'")" True
eq "… Personen mit E-Mail" "$(exzip "sorted(p['email'] for p in d['people'])")" "['exa@test.local', 'exb@test.local', 'exc@test.local']"
eq "… ohne Verlauf (Standard)" "$(exzip "'history' in cards['Normal']")" False
eq "… Anhänge byte-gleich" "$(exzip "sorted(z.read(a['file'])==open(p,'rb').read() for a,p in zip(sorted(cards['Normal']['attachments'],key=lambda a:a['size']),['$T/ex.txt','$T/ex.bin']))")" "[True, True]"
eq "… Dateiname bereinigt (kein ..-Pfad, kein absoluter Pfad)" "$(exzip "[n.split('/')[-1] for n in names if n.startswith('anhaenge/') and n.endswith('.txt')]==['_.._böse.txt'] and not any(n.startswith('/') or '..' in n.split('/') for n in names)")" True
eq "… Übersicht ohne Skript, mit Karte" "$(exzip "(b'<script' in z.read('uebersicht.html'), b'Normal' in z.read('uebersicht.html'))")" "(False, True)"
eq "… Verweis in der Beschreibung bleibt att:<Id>, die Übersicht zeigt auf die Datei im ZIP (Beschreibung und Kommentar)" "$(exzip "('att:$EAT' in cards['Normal']['descriptionHtml'], 'att:' in z.read('uebersicht.html').decode(), z.read('uebersicht.html').decode().count('href=\"anhaenge/'))")" "(True, False, 4)"
eq "… Übersicht nennt die gelöschte Liste" "$(exzip "'gelöschte Liste' in z.read('uebersicht.html').decode()")" True
eq "ohne Anhänge: keine Dateien, Hinweis in LIESMICH" "$(exget '?attachments=0') $(exzip "(any(n.startswith('anhaenge/') for n in names), cards['Normal']['attachments'][0]['file'], 'abgewählt' in z.read('LIESMICH.txt').decode())")" "200 (False, None, True)"
eq "mit Verlauf: Einträge je Karte" "$(exget '?history=1') $(exzip "len(cards['Normal']['history']) > 0")" "200 True"
cp $T/exz/x.zip $T/ex-full.zip # für „Projekt wiederherstellen“ (mit Anhängen und Verlauf)
eq "ungültige Option: 400" "$(code -b "$EA" "$B/api/projects/$EXP/export?history=ja")" 400
# laufender Export: höchstens einer je Person; Abbruch gibt ihn frei
curl -s -m 60 --limit-rate 20k -b "$EA" -o /dev/null "$B/api/projects/$EXP/export" & EXPID=$!
for i in $(seq 1 30); do [ "$(exchk "$EA")" = 409 ] && break; sleep 0.2; done
api "$EA" GET /projects/$EXP/export/check; eq "während ein Export läuft: 409 export-running" "$CODE:$(echo "$BODY" | J "d['code']")" "409:export-running"
kill $EXPID 2>/dev/null; wait $EXPID 2>/dev/null
for i in $(seq 1 30); do [ "$(exchk "$EA")" = 204 ] && break; sleep 0.2; done
eq "… nach Abbruch des Downloads wieder frei" "$(exchk "$EA")" 204
EXF=$(psql_ "SELECT path FROM attachments WHERE id='$EAT'"); $DC exec -T pinak rm -f "$EXF"
eq "fehlende Datei: Export trotzdem vollständig, Datei in LIESMICH" "$(exget '') $(exzip "(z.testzip(), '_.._böse.txt' in z.read('LIESMICH.txt').decode(), [a['file'] for a in cards['Normal']['attachments'] if a['name']=='../../böse.txt'])")" "200 (None, True, [None])"
api "$EA" GET /projects/$EXP/export/check; eq "höchstens 5 Exporte je Stunde, dann 429 export-limit" "$CODE:$(echo "$BODY" | J "d['code']")" "429:export-limit"
sleep 1; EXLOG=$($DC logs --no-log-prefix --since 3m pinak 2>&1 | grep "\"project\":\"$EXP\"")
eq "Protokoll: 4 vollständige Exporte, 1 abgebrochener" "$(echo "$EXLOG" | grep -c '"msg":"Projekt exportiert"') $(echo "$EXLOG" | grep -c '"msg":"Projekt-Export abgebrochen"')" "4 1"
api "$EA" GET /projects/$EXP; eq "Projektdetails nennen der Leitung die Größe der Dateien" "$(echo "$BODY" | J "d['exportBytes'] >= 20000000")" True
api "$EB" GET /projects/$EXP; eq "… anderen nicht" "$(echo "$BODY" | J "d['exportBytes']")" None
echo "-- Dateien: unlesbare Datei beim Export, Upload auf eine inzwischen archivierte Karte, Upload ohne Größenangabe"
EE=$T/ex-e.jar; login exe "$EE" "" '["pinak-projektleiter"]'
api "$EE" POST /projects '{"name":"Export Absturz"}'; EXP2=$(echo "$BODY" | J "d['id']")
api "$EE" POST /boards "{\"name\":\"Ab\",\"projectId\":\"$EXP2\"}"; EXB2=$(echo "$BODY" | J "d['id']")
api "$EE" POST /boards/$EXB2/lists '{"name":"L"}'; api "$EE" GET /boards/$EXB2; EXL3=$(echo "$BODY" | J "d['lists'][0]['id']")
api "$EE" POST /lists/$EXL3/cards '{"title":"K"}'; EK5=$(echo "$BODY" | J "d['id']")
EAT2=$(curl -s -m 15 -b "$EE" -H 'x-requested-with: pinak' -F "file=@$T/ex.txt;type=text/plain" $B/api/cards/$EK5/attachments | J "d['id']")
$DC exec -T pinak chmod 000 "$(psql_ "SELECT path FROM attachments WHERE id='$EAT2'")" # stat gelingt, Lesen nicht (Fehler meldet yazl am ZipFile)
curl -s -m 30 -b "$EE" -o /dev/null "$B/api/projects/$EXP2/export"; sleep 1
eq "unlesbare Datei: Export bricht ab, Server läuft weiter" "$(code $B/healthz) $($DC logs --no-log-prefix --since 1m pinak 2>&1 | grep "\"project\":\"$EXP2\"" | grep -c '"msg":"Projekt-Export abgebrochen"')" "200 1"
head -c 300000 /dev/urandom > $T/slow.bin
curl -s -m 60 --limit-rate 60k -b "$EE" -H 'x-requested-with: pinak' -F "file=@$T/slow.bin;type=application/octet-stream" -o $T/slow.out -w '%{http_code}' $B/api/cards/$EK5/attachments > $T/slow.code & SLPID=$!
sleep 1.5; api "$EE" POST /cards/$EK5/archive; wait $SLPID
eq "Upload, während die Karte archiviert wird: 409 archived, nichts eingetragen" "$(cat $T/slow.code):$(J "d['code']" < $T/slow.out):$(psql_ "SELECT count(*) FROM attachments WHERE card_id='$EK5'")" "409:archived:1"
api "$EE" POST /cards/$EK5/unarchive
eq "Upload ohne Content-Length (chunked): angenommen" "$(curl -s -m 15 -b "$EE" -H 'x-requested-with: pinak' -H 'Transfer-Encoding: chunked' -F "file=@$T/ex.txt;type=text/plain" -o /dev/null -w '%{http_code}' $B/api/cards/$EK5/attachments)" 200
eq "… zusammen zwei Anhänge (der abgelehnte fehlt)" "$(psql_ "SELECT count(*) FROM attachments WHERE card_id='$EK5'")" 2

echo "== Projekt aus Export wiederherstellen (POST /api/imports)"
# Grundlage: der Export mit Anhängen und Verlauf aus dem Abschnitt davor ($T/ex-full.zip); zipmod schreibt projekt.json bzw. weitere Einträge um
zipmod() { python3 -I - "$1" "$2" "$3" <<'PY'
import sys, zipfile, json, uuid
src, dst, code = sys.argv[1:4]; z = zipfile.ZipFile(src); d = json.loads(z.read('projekt.json')); extra = {}
cards = {c['title']: c for b in d['boards'] for l in b['lists'] for c in l['cards']}
exec(code)
with zipfile.ZipFile(dst, 'w') as o:
  for n in z.namelist():
    if n != 'projekt.json': o.writestr(n, z.read(n))
  o.writestr('projekt.json', json.dumps(d))
  for n, v in extra.items(): o.writestr(n, v)
PY
}
IMA=$T/im-a.jar; login ima "$IMA" "" '["pinak-projektleiter"]'
imup() { local out n; n=$(( $(cat $T/imup-n 2>/dev/null || echo 0) + 1 )); echo $n > $T/imup-n # eigene Test-Adresse je Upload (Grenze 20 je Stunde und IP)
  out=$(curl -s -m 60 -b "$1" -H "X-Forwarded-For: 10.89.0.$n" -H 'x-requested-with: pinak' -F "file=@$2;type=application/zip" -w '\n%{http_code}' $B/api/imports); CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
imrun() { api "$1" POST /imports/$2/run "{\"name\":\"$3\"}"; local c=$CODE; for i in $(seq 1 100); do api "$1" GET /imports/$2; [ "$(echo "$BODY" | J "d['state']")" = running ] || break; sleep 0.2; done; RUNCODE=$c; }
eq "ohne Anmeldung 401" "$(code -X POST -H 'x-requested-with: pinak' -F "file=@$T/ex-full.zip" $B/api/imports)" 401
imup "$EB" $T/ex-full.zip; eq "ohne Gruppe der Projektleiter 403 projects-lead-group" "$CODE:$(echo "$BODY" | J "d['code']")" "403:projects-lead-group"
imup "$ER" $T/ex-full.zip; eq "Administrator ohne Gruppe der Projektleiter: 403" "$CODE" 403
kapi "$EXK" POST /imports '{}'; eq "API-Schlüssel: gesperrt (403)" "$CODE" 403
imup "$IMA" $T/ex.txt; eq "keine ZIP-Datei: 400 import-format" "$CODE:$(echo "$BODY" | J "d['code']")" "400:import-format"
python3 -I -c "import zipfile; zipfile.ZipFile('$T/im-nojson.zip','w').writestr('LIESMICH.txt','x')"
imup "$IMA" $T/im-nojson.zip; eq "ZIP ohne projekt.json: 400 import-format" "$CODE:$(echo "$BODY" | J "d['code']")" "400:import-format"
zipmod $T/ex-full.zip $T/im-v.zip "d['version'] = 99"; imup "$IMA" $T/im-v.zip; eq "neueres Format: 400 import-version mit Version" "$CODE:$(echo "$BODY" | J "d['code'], d['version']")" "400:import-version 99"
zipmod $T/ex-full.zip $T/im-bad.zip "cards['Normal']['due'] = 'morgen'"; imup "$IMA" $T/im-bad.zip; eq "ungültige Daten: 400 import-invalid mit Stelle" "$CODE:$(echo "$BODY" | J "d['code'], d['where'].endswith('.due')")" "400:import-invalid True"
python3 -I -c "
import zipfile; z = zipfile.ZipFile('$T/ex-full.zip'); o = zipfile.ZipFile('$T/im-slip.zip', 'w')
[o.writestr(n, z.read(n)) for n in z.namelist()]; o.writestr('../../ausbruch.txt', 'x')"
imup "$IMA" $T/im-slip.zip; eq "Eintrag mit ../ in der ZIP: 400 import-format" "$CODE:$(echo "$BODY" | J "d['code']")" "400:import-format"
NODES=$(( $($DC exec -T pinak node -e "console.log(Math.floor(require('v8').getHeapStatistics().heap_size_limit/256))" | tr -d '\r') + 1000 ))
python3 -I -c "import zipfile; zipfile.ZipFile('$T/im-nodes.zip','w',zipfile.ZIP_DEFLATED).writestr('projekt.json','{\"format\":\"pinak-export\",\"version\":2,\"x\":[' + '{},'*$NODES + '{}]}')"
RCI=$($DC ps -q pinak | xargs docker inspect -f '{{.RestartCount}}')
imup "$IMA" $T/im-nodes.zip; eq "kleine ZIP-Bombe aus Millionen leerer Objekte: 400 import-json-complex, ohne Absturz" "$CODE:$(echo "$BODY" | J "d['code']"):$($DC ps -q pinak | xargs docker inspect -f '{{.RestartCount}}')" "400:import-json-complex:$RCI"
imup "$IMA" $T/ex-full.zip; IMID=$(echo "$BODY" | J "d['id']")
eq "Vorschau: 200 mit Projekt, Zahlen und ohne Probleme" "$CODE:$(echo "$BODY" | J "d['name'], d['boards'], d['cards'], d['archived'], d['comments'], d['times'], d['attachments'], d['problems'], d['unknown']")" "200:Export Test 1 3 2 1 2 2 [] []"
eq "… Personen: ich als Leitung, exa als Leitung, exb Bearbeiter, exc Betrachter" "$(echo "$BODY" | J "[(p['name'], p['role'], p['me']) for p in d['people']]")" "[('ima', 'lead', True), ('exa', 'lead', False), ('exb', 'editor', False), ('exc', 'viewer', False)]"
eq "… Verlauf aus dem Export gezählt" "$(echo "$BODY" | J "d['history'] > 0 and d['options']")" "{'attachments': True, 'history': True}"
eq "… nichts angelegt (nur Vorschau)" "$(psql_ "SELECT count(*) FROM projects WHERE name='Export Test'")" 1
eq "… Datei als import-<id>.zip abgelegt" "$($DC exec -T pinak sh -c "ls /data/uploads | grep -c '^import-$IMID.zip$'")" 1
api "$EA" POST /imports/$IMID/run '{"name":"Fremd"}'; eq "fremde Vorschau starten: 404 import-gone" "$CODE:$(echo "$BODY" | J "d['code']")" "404:import-gone"
imrun "$IMA" $IMID "Export Test (wiederhergestellt)"
eq "Wiederherstellen: 202, danach fertig mit neuem Projekt" "$RUNCODE $(echo "$BODY" | J "d['state'], len(d['projectId']), len(d['boardId'])")" "202 done 36 36"
IMP=$(echo "$BODY" | J "d['projectId']"); IMB=$(echo "$BODY" | J "d['boardId']")
eq "… Projekt mit neuem Namen, Zeiterfassung wie im Export" "$(psql_ "SELECT name, time_tracking FROM projects WHERE id='$IMP'")" "Export Test (wiederhergestellt)|t"
eq "… Leitung: ich und exa" "$(psql_ "SELECT string_agg(u.name, ',' ORDER BY u.name) FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id='$IMP' AND pm.role='lead'")" "exa,ima"
eq "… Personen im Board mit ihrer Rolle" "$(psql_ "SELECT string_agg(u.name || ':' || m.role, ',' ORDER BY u.name) FROM members m JOIN users u ON u.id=m.user_id WHERE m.board_id='$IMB'")" "exb:editor,exc:viewer"
api "$IMA" GET /boards/$IMB
eq "… Board lesbar, Karte Normal im Board, Archiviert im Archiv, gelöschte Liste unsichtbar" "$CODE:$(echo "$BODY" | J "[c['title'] for c in d['cards']], 'Weg' in [l['name'] for l in d['lists']]")" "200:['Normal'] False"
eq "… „bald fällig“ des Boards übernommen" "$(echo "$BODY" | J "d['dueSoon']['hours']")" 36
IMK=$(echo "$BODY" | J "d['cards'][0]['id']")
eq "… ArchivWeg archiviert in einer gelöschten Liste" "$(psql_ "SELECT l.deleted_at IS NOT NULL, c.archived_at IS NOT NULL FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id='$IMB' AND c.title='ArchivWeg'")" "t|t"
eq "… neue Kennungen (Karte nicht die aus dem Export)" "$([ "$IMK" != "$EK1" ] && psql_ "SELECT count(*) FROM cards WHERE id IN ('$EK1','$EK2')")" 2
eq "… zugeordnete Person und Erwähnung (gleiche Kennungen)" "$(psql_ "SELECT (SELECT string_agg(u.name, ',') FROM card_members m JOIN users u ON u.id=m.user_id WHERE m.card_id='$IMK') || '|' || (SELECT count(*) FROM comments WHERE card_id='$IMK' AND mentions = ARRAY['$EXBU']::uuid[])")" "exb|1"
eq "… Kommentar von exb, Zeiten beider Personen" "$(psql_ "SELECT (SELECT string_agg(u.name || ':' || cm.body, ',') FROM comments cm JOIN users u ON u.id=cm.user_id WHERE cm.card_id='$IMK') || '|' || (SELECT count(*) FROM time_entries WHERE card_id='$IMK')")" "exb:Kommentar von exb [Datei](att:$(psql_ "SELECT id FROM attachments WHERE card_id='$IMK' AND size=6"))|2"
eq "… Verweis in der Beschreibung zeigt auf den neuen Anhang" "$(psql_ "SELECT c.description LIKE '%att:' || a.id || '%' FROM cards c JOIN attachments a ON a.card_id=c.id AND a.size=6 WHERE c.id='$IMK'")" t
eq "… Anhänge byte-gleich unter neuem Namen" "$(for a in $(psql_ "SELECT id FROM attachments WHERE card_id='$IMK'"); do curl -s -m 30 -b "$IMA" $B/api/attachments/$a/download | sha256sum | cut -c1-64; done | sort | tr '\n' ' ')" "$(sha256sum $T/ex.txt $T/ex.bin | cut -c1-64 | sort | tr '\n' ' ')"
eq "… Verlauf aus dem Export und „aus einem Export wiederhergestellt“ von mir" "$(psql_ "SELECT count(*) FILTER (WHERE kind='created') || ':' || count(*) FILTER (WHERE kind='imported' AND user_id=(SELECT id FROM users WHERE name='ima')) FROM card_events WHERE card_id='$IMK'")" "1:1"
eq "… keine Benachrichtigungen" "$(psql_ "SELECT count(*) FROM notifications WHERE card_id IN (SELECT c.id FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id='$IMB')")" 0
eq "… hochgeladene Datei entfernt" "$($DC exec -T pinak sh -c "ls /data/uploads | grep -c '^import-' || true")" 0
api "$IMA" POST /imports/$IMID/run '{"name":"Noch mal"}'; eq "zweites Mal: 404 import-gone" "$CODE:$(echo "$BODY" | J "d['code']")" "404:import-gone"
api "$EB" GET /boards/$IMB; eq "exb sieht das neue Board als Bearbeiter" "$CODE:$(echo "$BODY" | J "d['role']")" "200:editor"
# Personen über die E-Mail (Export aus einem anderen Pinak: andere Kennungen) und unbekannte Personen
zipmod $T/ex-full.zip $T/im-mail.zip "
m = {p['id']: str(uuid.uuid4()) for p in d['people']}
s = json.dumps(d)
for a, b in m.items(): s = s.replace(a, b)
d.clear(); d.update(json.loads(s))
for p in d['people']:
  if p['name'] == 'exc': p['email'] = 'unbekannt@test.local'
c = [c for b in d['boards'] for l in b['lists'] for c in l['cards'] if c['title'] == 'Normal'][0]
c['descriptionHtml'] = '<p>gut</p><script>alert(1)</script><img src=x onerror=alert(1)>'
c['attachments'].append(dict(c['attachments'][0], id=str(uuid.uuid4()), file='../../etc/passwd'))
c['attachments'].append(dict(c['attachments'][0], id=str(uuid.uuid4()))) # dieselbe Datei ein zweites Mal: zählt nur einmal
c['timeEntries'].append({'user': [p['id'] for p in d['people'] if p['name'] == 'exc'][0], 'startedAt': '2026-01-06T09:00:00Z', 'endedAt': '2026-01-06T10:00:00Z'})
b = d['boards'][0]; g, l1, l2 = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4()) # zwei Labels aus einer „nur eins“-Gruppe (gibt es in echten Exporten nicht)
b['labelGroups'].append({'id': g, 'name': 'Prio', 'exclusive': True, 'pos': 1})
b['labels'] += [{'id': l1, 'name': 'Hoch', 'color': '#dc2626', 'pos': 1, 'groupId': g}, {'id': l2, 'name': 'Tief', 'color': '#16a34a', 'pos': 2, 'groupId': g}]
c['labels'] += [l2, l1]"
imup "$IMA" $T/im-mail.zip; IMID2=$(echo "$BODY" | J "d['id']")
eq "andere Kennungen: Zuordnung über die E-Mail, exc unbekannt" "$(echo "$BODY" | J "sorted(p['name'] for p in d['people']), [p['name'] for p in d['unknown']]")" "['exa', 'exb', 'ima'] ['exc']"
eq "… ausgelassen: Anhang ohne Datei, zweiter Verweis auf dieselbe Datei, Zeit der unbekannten Person" "$(echo "$BODY" | J "d['skipped'], d['attachments']")" "{'files': 2, 'times': 1, 'running': 0} 2"
imrun "$IMA" $IMID2 "Per E-Mail"; IMB2=$(echo "$BODY" | J "d['boardId']"); IMP2=$(echo "$BODY" | J "d['projectId']")
eq "… exb aufgenommen, exc nicht" "$(psql_ "SELECT string_agg(u.name, ',') FROM members m JOIN users u ON u.id=m.user_id WHERE m.board_id='$IMB2'")" exb
eq "… Beschreibung bereinigt" "$(psql_ "SELECT description FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id='$IMB2' AND c.title='Normal'")" "<p>gut</p>"
IMK2=$(psql_ "SELECT c.id FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id='$IMB2' AND c.title='Normal'"); EXBU2=$(psql_ "SELECT id FROM users WHERE name='exb'")
eq "… zugeordnete Person und Erwähnung über die E-Mail übernommen" "$(psql_ "SELECT (SELECT string_agg(u.name, ',') FROM card_members m JOIN users u ON u.id=m.user_id WHERE m.card_id='$IMK2') || '|' || (SELECT count(*) FROM comments WHERE card_id='$IMK2' AND mentions = ARRAY['$EXBU2']::uuid[])")" "exb|1"
eq "… aus der „nur eins“-Gruppe nur das erste Label" "$(psql_ "SELECT string_agg(l.name, ',') FROM card_labels cl JOIN labels l ON l.id=cl.label_id WHERE cl.card_id='$IMK2'")" Hoch
api "$IMA" DELETE /imports/$IMID2; eq "Abbrechen: 204" "$CODE" 204
python3 -I -c "
import zipfile; z = zipfile.ZipFile('$T/ex-full.zip'); o = zipfile.ZipFile('$T/im-small.zip', 'w')
[o.writestr(n, z.read(n)) for n in z.namelist() if not n.startswith(('anhaenge/', 'hintergruende/'))]"
for n in 1 2 3; do curl -s -m 60 --limit-rate 8k -b "$IMA" -H "X-Forwarded-For: 10.88.0.$n" -H 'x-requested-with: pinak' -F "file=@$T/im-small.zip;type=application/zip" -o /dev/null -w '%{http_code}\n' $B/api/imports > $T/par-$n & done; wait
eq "drei gleichzeitige Uploads derselben Person: einer angenommen, zwei 409" "$(cat $T/par-1 $T/par-2 $T/par-3 | sort | tr '\n' ' ')" "200 409 409 "
eq "… nur eine Datei abgelegt" "$($DC exec -T pinak sh -c "ls /data/uploads | grep -c '^import-' || true")" 1
imup "$IMA" $T/ex-full.zip; IMID3=$(echo "$BODY" | J "d['id']"); api "$IMA" DELETE /imports/$IMID3 # ersetzt auch die Vorschau aus den gleichzeitigen Uploads
eq "abgebrochene Vorschau: Datei weg, Starten 404" "$($DC exec -T pinak sh -c "ls /data/uploads | grep -c '^import-' || true") $(api "$IMA" POST /imports/$IMID3/run '{"name":"x"}'; echo $CODE)" "0 404"
# Befehl im Container (für Administratoren, ohne Größengrenze): ohne --yes nur Vorschau
CLI=$($DC exec -T pinak node dist/import.js - --lead ima@test.local < $T/ex-full.zip 2>&1)
eq "Befehl ohne --yes: Vorschau, nichts angelegt" "$(echo "$CLI" | grep -c 'Personen, die aufgenommen werden') $(psql_ "SELECT count(*) FROM projects WHERE name='Export Test'")" "1 1"
CLI=$($DC exec -T pinak node dist/import.js - --lead exb@test.local --yes < $T/ex-full.zip 2>&1)
eq "Befehl mit Leitung ohne Gruppe: abgelehnt" "$(echo "$CLI" | grep -c 'nicht in der Gruppe der Projektleiter') $(psql_ "SELECT count(*) FROM projects WHERE name='Export Test'")" "1 1"
CLI=$($DC exec -T pinak node dist/import.js - --lead ima@test.local --name "Per Befehl" --yes < $T/ex-full.zip 2>&1)
eq "Befehl mit --yes: Projekt angelegt, Leitung ima" "$(echo "$CLI" | grep -c 'Wiederhergestellt als neues Projekt') $(psql_ "SELECT count(*) FROM projects p JOIN project_members pm ON pm.project_id=p.id JOIN users u ON u.id=pm.user_id WHERE p.name='Per Befehl' AND u.name='ima'")" "1 1"
eq "… keine Datei übrig" "$($DC exec -T pinak sh -c "ls /data/uploads | grep -c '^import-' || true")" 0
sleep 1; eq "Protokoll: 2 Wiederherstellungen über den Browser" "$($DC logs --no-log-prefix --since 3m pinak 2>&1 | grep '"msg":"Projekt wiederhergestellt"' | grep -c "\"project\":\"\($IMP\|$IMP2\)\"")" 2
# Anbindungen im Export und beim Wiederherstellen (D14): gekennzeichnet; entstehen neu im neuen Projekt, ohne Schlüssel
api "$IMA" POST /projects '{"name":"SV-Export"}'; SXP=$(echo "$BODY" | J "d['id']"); api "$IMA" POST /boards "{\"name\":\"SVX\",\"projectId\":\"$SXP\"}"; SXB=$(echo "$BODY" | J "d['id']")
api "$IMA" POST /projects/$SXP/services "{\"name\":\"Ticketsystem\",\"boards\":[{\"boardId\":\"$SXB\",\"role\":\"editor\"}]}"; SXS=$(echo "$BODY" | J "d['id']"); api "$IMA" POST /services/$SXS/key '{}'
api "$IMA" GET /boards/$SXB; api "$IMA" POST /lists/$(echo "$BODY" | J "d['lists'][0]['id']")/cards '{"title":"Vorfall"}'; psql_ "UPDATE cards SET external_id='kuma-1' WHERE id='$(echo "$BODY" | J "d['id']")'" >/dev/null # Kennung von außen
curl -s -m 60 -b "$IMA" -o $T/sv-ex.zip "$B/api/projects/$SXP/export?attachments=0&history=0"
eq "Export: Anbindung unter den Personen mit service: true" "$(python3 -I -c "import zipfile,json; d=json.loads(zipfile.ZipFile('$T/sv-ex.zip').read('projekt.json')); print([(p['name'], p.get('service')) for p in d['people'] if p.get('service')])")" "[('Ticketsystem', True)]"
imup "$IMA" $T/sv-ex.zip; SXI=$(echo "$BODY" | J "d['id']"); eq "… Vorschau nennt sie als Anbindung" "$(echo "$BODY" | J "[(p['name'], p['role'], p.get('service')) for p in d['people'] if p.get('service')]")" "[('Ticketsystem', 'editor', True)]"
imrun "$IMA" $SXI "SV-Kopie"; SXP2=$(echo "$BODY" | J "d['projectId']")
eq "… neues Dienstkonto im neuen Projekt (nicht das alte), Bearbeiter im Board, ohne Schlüssel" "$(psql_ "SELECT u.name, u.id<>'$SXS', m.role, (SELECT count(*) FROM api_keys k WHERE k.user_id=u.id) FROM users u JOIN members m ON m.user_id=u.id JOIN boards b ON b.id=m.board_id AND b.project_id='$SXP2' WHERE u.service_project='$SXP2'")" "Ticketsystem|t|editor|0"
eq "externalId im Export und wiederhergestellt" "$(python3 -I -c "import zipfile,json; d=json.loads(zipfile.ZipFile('$T/sv-ex.zip').read('projekt.json')); print([c['externalId'] for b in d['boards'] for l in b['lists'] for c in l['cards']])"):$(psql_ "SELECT c.external_id FROM cards c JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id WHERE b.project_id='$SXP2'")" "['kuma-1']:kuma-1"
eq "… das alte bleibt in seinem Projekt (nicht im neuen Board)" "$(psql_ "SELECT count(*) FROM members m JOIN boards b ON b.id=m.board_id WHERE m.user_id='$SXS' AND b.project_id='$SXP2'")" 0
chk "IMPORT_MAX_GB=abc -> Konfigurationsfehler" "cfg -e IMPORT_MAX_GB=abc | grep -q 'IMPORT_MAX_GB muss eine Zahl ab 0'"

echo "== Verbundene Apps (Wiki): Zustimmung, Code, Schlüssel, Vorschau, Rechte, Gruppenprüfung, Trennen"
DSEC=dev-only-wiki-secret-0123456789abcdef; DCB=http://localhost:3100/api/integrations/oauth/pinak/callback; ORG=http://localhost:3000
AQ="response_type=code&client_id=wiki&redirect_uri=http%3A%2F%2Flocalhost%3A3100%2Fapi%2Fintegrations%2Foauth%2Fpinak%2Fcallback&state=st-1&scope=cards%3Aread"
qv() { python3 -I -c "import sys,urllib.parse as u; print(u.parse_qs(u.urlsplit(sys.argv[1]).query).get(sys.argv[2],[''])[0])" "$1" "$2"; }
# Zustimmung holen und entscheiden: jar entscheidung [zusätzliche Felder] -> Location
consent() {
  local pg mac exp; pg=$(curl -s -m 10 -b "$1" "$B/oauth/authorize?$AQ")
  mac=$(echo "$pg" | sed -n 's/.*name="mac" value="\([^"]*\)".*/\1/p'); exp=$(echo "$pg" | sed -n 's/.*name="exp" value="\([^"]*\)".*/\1/p')
  curl -s -m 10 -b "$1" -o /dev/null -w '%{http_code} %{redirect_url}' -H "Origin: $ORG" --data "$AQ&exp=$exp&mac=$mac&decision=$2${3:-}" $B/oauth/authorize
}
tok() { curl -s -m 10 -w '\n%{http_code}' "$@" $B/oauth/token; } # -> Rumpf + Code in der letzten Zeile
login alice "$A"; api "$A" GET /me; APPALICE=$(echo "$BODY" | J "d['id']"); eq "GET /api/me meldet connectedApps" "$(echo "$BODY" | J "d['connectedApps']")" True
api "$A" POST /projects '{"name":"Apps-Projekt"}'; APRJ=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards "{\"name\":\"Apps\",\"projectId\":\"$APRJ\"}"; ABID=$(echo "$BODY" | J "d['id']")
api "$A" GET /boards/$ABID; AL=$(echo "$BODY" | J "d['lists'][0]['id']");
api "$A" POST /lists/$AL/cards '{"title":"Vorschau <b>Karte</b>"}'; AC=$(echo "$BODY" | J "d['id']")
api "$A" POST /boards/$ABID/labels '{"name":"Wichtig","color":"#dc2626"}'; ALB=$(echo "$BODY" | J "d['id']"); api "$A" PUT /cards/$AC/labels/$ALB
api "$A" PUT /cards/$AC/members/$APPALICE
api "$A" PATCH /cards/$AC '{"due":"2020-01-01T10:00:00Z"}'
login bob "$Bo"
# Anfrage prüfen: ungültige App oder Rücksprungadresse = Fehlerseite in Pinak, nie eine Weiterleitung
loc=$(curl -s -m 10 -o /dev/null -w '%{redirect_url}' "$B/oauth/authorize?$AQ")
eq "ohne Sitzung: zur Anmeldung mit Rücksprung zur Zustimmung" "$(echo "$loc" | grep -c '/auth/login?next=%2Foauth%2Fauthorize%3F')" 1
loc=$(curl -s -m 10 -o /dev/null -w '%{redirect_url}' "$B/auth/login?next=$(python3 -I -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=''))" "/oauth/authorize?$AQ")")
eq "… /auth/login nimmt den Rücksprung an (Anmeldung startet)" "$(echo "$loc" | grep -c 'oidc:8080')" 1
eq "fremde redirect_uri -> 400 statt Weiterleitung" "$(code -b $A "$B/oauth/authorize?${AQ/localhost%3A3100/evil.test}")" 400
eq "fremde client_id -> 400" "$(code -b $A "$B/oauth/authorize?${AQ/client_id=wiki/client_id=evil}")" 400
eq "unbekannter Scope -> zurück an die App mit invalid_scope" "$(qv "$(curl -s -m 10 -b $A -o /dev/null -w '%{redirect_url}' "$B/oauth/authorize?${AQ/cards%3Aread/cards%3Awrite}")" error)" invalid_scope
eq "code_challenge_method plain -> invalid_request" "$(qv "$(curl -s -m 10 -b $A -o /dev/null -w '%{redirect_url}' "$B/oauth/authorize?$AQ&code_challenge=$(printf 'a%.0s' {1..43})&code_challenge_method=plain")" error)" invalid_request
PG=$(curl -s -m 10 -b $A -D $T/apps.h "$B/oauth/authorize?$AQ")
eq "Zustimmung nennt die Person" "$(echo "$PG" | grep -c '<strong>alice</strong>')" 1
eq "… CSP erlaubt das Formular nur an Pinak und den Rücksprung zum Wiki" "$(grep -i '^content-security-policy' $T/apps.h | grep -c "form-action 'self' http://localhost:3100;")" 1
eq "… und verbietet das Einbetten" "$(grep -i '^content-security-policy' $T/apps.h | grep -c "frame-ancestors 'none'")" 1
eq "… Referrer-Policy same-origin (sonst schickt der Browser Origin: null)" "$(grep -ic "^referrer-policy: same-origin" $T/apps.h)" 1
# Entscheidung: Prüfwert gehört zu Sitzung und Anfrage
R=$(consent "$A" deny); eq "Ablehnen -> 303 mit access_denied und state" "${R%% *}:$(qv "${R#* }" error):$(qv "${R#* }" state)" "303:access_denied:st-1"
PGM=$(echo "$PG" | sed -n 's/.*name="mac" value="\([^"]*\)".*/\1/p'); PGE=$(echo "$PG" | sed -n 's/.*name="exp" value="\([^"]*\)".*/\1/p')
eq "Prüfwert einer anderen Sitzung -> 400" "$(code -b $Bo -H "Origin: $ORG" --data "$AQ&exp=$PGE&mac=$PGM&decision=allow" $B/oauth/authorize)" 400
eq "geänderte Anfrage (state) -> 400" "$(code -b $A -H "Origin: $ORG" --data "${AQ/st-1/st-2}&exp=$PGE&mac=$PGM&decision=allow" $B/oauth/authorize)" 400
eq "fremder Origin -> 400" "$(code -b $A -H 'Origin: https://evil.test' --data "$AQ&exp=$PGE&mac=$PGM&decision=allow" $B/oauth/authorize)" 400
eq "ohne Sitzung -> 400" "$(code -H "Origin: $ORG" --data "$AQ&exp=$PGE&mac=$PGM&decision=allow" $B/oauth/authorize)" 400
R=$(consent "$A" allow); CODE1=$(qv "${R#* }" code)
eq "Erlauben -> 303 zur Rücksprungadresse mit Code und state" "${R%% *}:$(echo "${R#* }" | cut -d'?' -f1):$(qv "${R#* }" state):${#CODE1}" "303:$DCB:st-1:43"
# Code gegen Schlüssel tauschen
O=$(tok -d grant_type=authorization_code -d "code=$CODE1" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=falsch-falsch-falsch-falsch-falsch-00)
eq "falsches App-Geheimnis -> 401 invalid_client" "${O##*$'\n'}:$(echo "${O%$'\n'*}" | J "d['error']")" "401:invalid_client"
O=$(tok -d grant_type=authorization_code -d "code=$CODE1" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=$DSEC)
eq "… ohne gültige App-Anmeldung bleibt der Code unverbraucht" "${O##*$'\n'}" 200
O=$(tok -d grant_type=authorization_code -d "code=$CODE1" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=$DSEC)
eq "… danach ist er verbraucht (einmalig)" "${O##*$'\n'}:$(echo "${O%$'\n'*}" | J "d['error']")" "400:invalid_grant"
R=$(consent "$A" allow); CODE1=$(qv "${R#* }" code)
O=$(tok -d grant_type=authorization_code -d "code=$CODE1" --data-urlencode "redirect_uri=http://localhost:3100/anders" -d client_id=wiki -d client_secret=$DSEC)
eq "andere redirect_uri beim Tausch -> invalid_grant" "${O##*$'\n'}:$(echo "${O%$'\n'*}" | J "d['error']")" "400:invalid_grant"
R=$(consent "$A" allow); CODE1=$(qv "${R#* }" code)
O=$(tok -u "wiki:$DSEC" -d grant_type=authorization_code -d "code=$CODE1" --data-urlencode "redirect_uri=$DCB" -D $T/tok.h)
eq "Tausch mit Basic-Anmeldung -> 200" "${O##*$'\n'}" 200
TB=${O%$'\n'*}; AT=$(echo "$TB" | J "d['access_token']"); RT=$(echo "$TB" | J "d['refresh_token']")
eq "… Zugangsschlüssel pa_, Erneuerungsschlüssel pr_, 1 Stunde, Bearer, cards:read" "$(echo "$TB" | J "d['access_token'][:3]+d['refresh_token'][:3]+str(d['expires_in'])+d['token_type']+d['scope']")" "pa_pr_3600Bearercards:read"
eq "… Antwort mit Cache-Control: no-store" "$(grep -ic '^cache-control: no-store' $T/tok.h)" 1
eq "… gespeichert nur als Hash" "$(dbq0 "SELECT count(*) FROM app_tokens WHERE token_hash='$AT'")$(dbq0 "SELECT count(*) FROM app_grants WHERE refresh_hash='$RT'")" "00"
O=$(tok -d grant_type=password -d client_id=wiki -d client_secret=$DSEC)
eq "unbekannter grant_type -> unsupported_grant_type" "$(echo "${O%$'\n'*}" | J "d['error']")" unsupported_grant_type
# Zugangsschlüssel: nur /api/me und die Vorschau
kapi "$AT" GET /me; eq "Zugangsschlüssel: /api/me nur Kennung und Name" "$CODE:$(echo "$BODY" | J "','.join(sorted(d))")" "200:id,name"
kapi "$AT" GET /cards/$AC/preview; eq "Vorschau -> 200" "$CODE" 200
eq "… Titel, Board, Liste, Adresse" "$(echo "$BODY" | J "d['title']+'|'+d['board']['name']+'|'+str(d['list']['done'])+'|'+d['url']")" "Vorschau <b>Karte</b>|Apps|False|http://localhost:3000/b/$ABID?karte=$AC"
eq "… überfällig, Personen, Labels, nicht archiviert" "$(echo "$BODY" | J "str(d['state'])+'|'+','.join(d['members'])+'|'+','.join(l['name']+l['color'] for l in d['labels'])+'|'+str(d['archived'])+'|'+str(d['done'])")" "overdue|alice|Wichtig#dc2626|False|False"
eq "… ohne Beschreibung, Kommentare, Anhänge" "$(echo "$BODY" | J "','.join(k for k in ('description','comments','attachments','checklists') if k in d)")" ""
AMAIL=$(dbq0 "SELECT lower(trim(email)) FROM users WHERE name='alice'"); AKEY=$(printf %s "$AMAIL" | openssl dgst -sha256 -hmac "$DSEC" | awk '{print $NF}')
eq "… Personen mit Schlüssel aus der E-Mail (HMAC mit dem App-Geheimnis), ohne die Adresse" "$(echo "$BODY" | J "d['people'][0]['name']+'|'+d['people'][0]['key']+'|'+str('@' in json.dumps(d))")" "alice|$AKEY|False"
api "$A" PATCH /cards/$AC "{\"due\":\"$(date -u -d '+3 hours' +%Y-%m-%dT%H:%M:%SZ)\"}"; kapi "$AT" GET /cards/$AC/preview; eq "… bald fällig (innerhalb DUE_SOON_HOURS)" "$(echo "$BODY" | J "d['state']")" soon
api "$A" PATCH /cards/$AC '{"dueDone":true}'; kapi "$AT" GET /cards/$AC/preview; eq "… erledigt" "$(echo "$BODY" | J "str(d['state'])+str(d['done'])")" doneTrue
api "$A" PATCH /cards/$AC '{"dueDone":false,"due":null}'; kapi "$AT" GET /cards/$AC/preview; eq "… ohne Fälligkeit kein Status" "$(echo "$BODY" | J "str(d['state'])")" None
api "$A" POST /cards/$AC/archive; kapi "$AT" GET /cards/$AC/preview; eq "… archivierte Karte mit archived: true" "$CODE:$(echo "$BODY" | J "d['archived']")" "200:True"
api "$A" POST /cards/$AC/unarchive
api "$A" POST /lists/$AL/cards '{"title":"Weg"}'; AGONE=$(echo "$BODY" | J "d['id']"); api "$A" DELETE /cards/$AGONE
kapi "$AT" GET /cards/$AGONE/preview; eq "… Karte im Papierkorb -> 404" "$CODE" 404
login bob "$Bo"; api "$Bo" GET /me; BOBID=$(echo "$BODY" | J "d['id']")
R=$(consent "$Bo" allow); O=$(tok -d grant_type=authorization_code -d "code=$(qv "${R#* }" code)" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=$DSEC); BAT=$(echo "${O%$'\n'*}" | J "d['access_token']")
kapi "$BAT" GET /cards/$AC/preview; eq "Vorschau einer Karte, die die Person nicht sieht -> 404" "$CODE" 404
for r in "GET /boards" "GET /cards/$AC" "GET /search?q=Karte" "GET /apps" "PATCH /cards/$AC" "DELETE /cards/$AC" "GET /keys"; do kapi "$AT" $r '{}'; eq "Zugangsschlüssel: $r -> 403" "$CODE" 403; done
eq "Zugangsschlüssel an /mcp -> 401" "$(code -H "Authorization: Bearer $AT" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' $B/mcp)" 401
eq "Zugangsschlüssel an /api/v1 -> 401" "$(code -H "Authorization: Bearer $AT" $B/api/v1/boards)" 401
eq "erfundener Zugangsschlüssel -> 401 mit invalid_token" "$(curl -s -m 10 -D - -o /dev/null -H "Authorization: Bearer pa_$(printf 'x%.0s' {1..43})" $B/api/cards/$AC/preview | grep -ic 'www-authenticate: Bearer error="invalid_token"')" 1
api "$A" GET /cards/$AC/preview; eq "Vorschau auch mit Sitzung" "$CODE" 200
api "$A" GET /apps; eq "Mein Konto: GET /api/apps listet die Verbindung" "$CODE:$(echo "$BODY" | J "str(len(d['apps']))+d['apps'][0]['client']+d['apps'][0]['url']")" "200:1wikihttp://localhost:3100"
# Erneuern
O=$(tok -d grant_type=refresh_token -d "refresh_token=$RT" -d client_id=wiki -d client_secret=$DSEC); AT2=$(echo "${O%$'\n'*}" | J "d['access_token']")
eq "Erneuern -> neuer Zugangsschlüssel ohne neuen Erneuerungsschlüssel" "${O##*$'\n'}:$(echo "${O%$'\n'*}" | J "str('refresh_token' in d)")" "200:False"
kapi "$AT2" GET /cards/$AC/preview; eq "… der neue gilt" "$CODE" 200
kapi "$AT" GET /cards/$AC/preview; eq "… der alte gilt bis zu seinem Ablauf weiter" "$CODE" 200
O=$(tok -d grant_type=refresh_token -d "refresh_token=$RT" -d client_id=wiki -d client_secret=falsch-falsch-falsch-falsch-falsch-00); eq "Erneuern ohne App-Geheimnis -> 401" "${O##*$'\n'}" 401
dbq0 "UPDATE app_tokens SET expires_at=now()-interval '1 second' WHERE grant_id=(SELECT id FROM app_grants WHERE user_id='$APPALICE')" >/dev/null
kapi "$AT2" GET /cards/$AC/preview; eq "abgelaufener Zugangsschlüssel -> 401" "$CODE" 401
O=$(tok -d grant_type=refresh_token -d "refresh_token=$RT" -d client_id=wiki -d client_secret=$DSEC); AT=$(echo "${O%$'\n'*}" | J "d['access_token']")
eq "… abgelaufene werden beim nächsten Ausstellen gelöscht" "$(dbq0 "SELECT count(*) FROM app_tokens WHERE expires_at < now()")" 0
for i in 1 2 3 4 5 6; do tok -d grant_type=refresh_token -d "refresh_token=$RT" -d client_id=wiki -d client_secret=$DSEC >/dev/null; done
eq "… höchstens 5 gültige je Verbindung" "$(dbq0 "SELECT count(*) FROM app_tokens t JOIN app_grants g ON g.id=t.grant_id WHERE g.user_id='$APPALICE'")" 5
O=$(tok -d grant_type=refresh_token -d "refresh_token=$RT" -d client_id=wiki -d client_secret=$DSEC); AT=$(echo "${O%$'\n'*}" | J "d['access_token']")
# Gruppenprüfung wie bei API-Schlüsseln: nicht bestätigt = 403 (das Wiki verwirft die Verbindung nicht)
dbq0 "UPDATE users SET group_ok_until=NULL, group_checked_at=now()-interval '2 hours', refresh_token=NULL WHERE id='$APPALICE'" >/dev/null
kapi "$AT" GET /cards/$AC/preview; eq "Person nicht bestätigt (Gruppenprüfung) -> 403, nicht 401" "$CODE" 403
login alice "$A"; kapi "$AT" GET /cards/$AC/preview; eq "… nach erneuter Anmeldung gilt der Schlüssel wieder" "$CODE" 200
# neue Verbindung ersetzt die alte
R=$(consent "$A" allow); O=$(tok -d grant_type=authorization_code -d "code=$(qv "${R#* }" code)" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=$DSEC); AT3=$(echo "${O%$'\n'*}" | J "d['access_token']"); RT3=$(echo "${O%$'\n'*}" | J "d['refresh_token']")
kapi "$AT" GET /cards/$AC/preview; eq "neue Verbindung: alter Zugangsschlüssel -> 401" "$CODE" 401
O=$(tok -d grant_type=refresh_token -d "refresh_token=$RT" -d client_id=wiki -d client_secret=$DSEC); eq "… alter Erneuerungsschlüssel -> invalid_grant" "$(echo "${O%$'\n'*}" | J "d['error']")" invalid_grant
api "$A" GET /apps; eq "… weiter genau eine Verbindung" "$(echo "$BODY" | J "len(d['apps'])")" 1; # Erwähnungen im Wiki: Recht cards:link, Schlüssel des Wikis, melden, aufräumen, anzeigen
kapi "$AT3" POST /apps/refs/Seite1 "{\"cards\":[\"$AC\"]}"; eq "Erwähnungen melden ohne Recht cards:link -> 403" "$CODE" 403
AQ0=$AQ; AQ="${AQ0/scope=cards%3Aread/scope=cards%3Aread%20cards%3Alink}"
eq "Zustimmung mit cards:link nennt die Erwähnungen" "$(curl -s -m 10 -b $A "$B/oauth/authorize?$AQ" | grep -c 'auf welchen seiner Seiten')" 1
eq "… ohne cards:link nicht" "$(curl -s -m 10 -b $A "$B/oauth/authorize?$AQ0" | grep -c 'auf welchen seiner Seiten')" 0
R=$(consent "$A" allow); O=$(tok -d grant_type=authorization_code -d "code=$(qv "${R#* }" code)" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=$DSEC)
LAT=$(echo "${O%$'\n'*}" | J "d['access_token']"); LRT=$(echo "${O%$'\n'*}" | J "d['refresh_token']")
eq "… Schlüssel mit scope cards:read cards:link" "$(echo "${O%$'\n'*}" | J "d['scope']")" "cards:read cards:link"
O=$(tok -d grant_type=refresh_token -d "refresh_token=$LRT" -d client_id=wiki -d client_secret=$DSEC); eq "… Erneuern behält das Recht" "$(echo "${O%$'\n'*}" | J "d['scope']")" "cards:read cards:link"
R=$(consent "$Bo" allow); O=$(tok -d grant_type=authorization_code -d "code=$(qv "${R#* }" code)" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=$DSEC); BLAT=$(echo "${O%$'\n'*}" | J "d['access_token']")
AQ=$AQ0
DK="dk_$(printf 'k%.0s' {1..43})"
kapi "$LAT" PUT /apps/key "{\"key\":\"$DK\"}"; eq "Schlüssel des Wikis hinterlegen -> 204" "$CODE" 204
eq "… verschlüsselt gespeichert" "$(dbq0 "SELECT count(*) FROM app_grants WHERE user_id='$APPALICE' AND back_key IS NOT NULL AND position('$DK' in back_key)=0")" 1
kapi "$LAT" PUT /apps/key '{"key":"dk_kurz"}'; eq "… ungültiger Schlüssel -> 400" "$CODE" 400
api "$A" PUT /apps/key "{\"key\":\"$DK\"}"; eq "… mit Sitzung -> 403" "$CODE" 403
api "$A" POST /lists/$AL/cards '{"title":"Zweite Karte"}'; AC2=$(echo "$BODY" | J "d['id']")
kapi "$LAT" POST /apps/refs/Seite1 "{\"cards\":[\"$AC\",\"$AC2\",\"$AC\"]}"; eq "Erwähnungen melden -> beide Karten" "$CODE:$(echo "$BODY" | J "len(d['linked'])")" "200:2"
kapi "$LAT" POST /apps/refs/Seite1 "{\"cards\":[\"$AC\"]}"; eq "… erneut melden legt nichts doppelt an" "$CODE:$(dbq0 "SELECT count(*) FROM card_refs WHERE ref='Seite1'")" "200:2"
kapi "$LAT" POST /apps/refs/Seite2 "{\"cards\":[\"$AC\"]}"
kapi "$LAT" POST /apps/refs/Seite3 "{\"cards\":[\"$AGONE\",\"00000000-0000-4000-8000-000000000000\"]}"; eq "… Karte im Papierkorb oder unbekannt: nicht erwähnt" "$CODE:$(echo "$BODY" | J "len(d['linked'])")" "200:0"
kapi "$LAT" POST /apps/refs/Seite-1 '{"cards":[]}'; eq "… ungültige Kennung der Seite -> 400" "$CODE" 400
kapi "$BLAT" POST /apps/refs/Seite4 "{\"cards\":[\"$AC\"]}"; eq "… Karte, die die Person nicht sieht: nicht erwähnt" "$(echo "$BODY" | J "len(d['linked'])")" 0
api "$A" POST /boards/$ABID/members "{\"userId\":\"$BOBID\",\"role\":\"viewer\"}"
kapi "$BLAT" POST /apps/refs/Seite4 "{\"cards\":[\"$AC\"]}"; eq "… als Betrachter erwähnt" "$(echo "$BODY" | J "len(d['linked'])")" 1
eq "… mit Person, die erwähnt hat" "$(dbq0 "SELECT created_by FROM card_refs WHERE ref='Seite4'")" "$BOBID"
api "$A" GET /boards/$ABID; eq "Board: Zahl der Erwähnungen je Karte" "$(echo "$BODY" | J "[c['refs'] for c in d['cards'] if c['id']=='$AC'][0]")" 3
api "$A" GET /cards/$AC/refs; eq "Kartendialog: Erwähnungen mit Adresse im Wiki, Titel fehlen, solange das Wiki nicht erreichbar ist" "$CODE:$(echo "$BODY" | J "d['titles']+'|'+','.join(r['ref'] for r in d['refs'])+'|'+d['refs'][0]['url']+'|'+str(d['refs'][0]['visible'])+str(d['refs'][0]['title'])")" "200:unavailable|Seite1,Seite2,Seite4|http://localhost:3100/p/Seite1|FalseNone"
api "$Bo" GET /cards/$AC/refs; eq "… ohne Schlüssel des Wikis: notConnected" "$(echo "$BODY" | J "d['titles']")" notConnected
kapi "$LAT" GET /cards/$AC/refs; eq "… nicht mit Zugangsschlüssel" "$CODE" 403
api "$Bo" GET /cards/$AGONE/refs; eq "… Karte im Papierkorb -> 404" "$CODE" 404
eq "Aufräumen ohne App-Anmeldung -> 401" "$(code -X PUT -H 'content-type: application/json' -d '{"keep":[]}' $B/oauth/refs/Seite1)" 401
eq "… mit falschem Geheimnis -> 401" "$(code -u wiki:falsch-falsch-falsch-falsch-falsch-00 -X PUT -H 'content-type: application/json' -d '{"keep":[]}' $B/oauth/refs/Seite1)" 401
eq "… mit Zugangsschlüssel -> 401" "$(code -H "Authorization: Bearer $LAT" -X PUT -H 'content-type: application/json' -d '{"keep":[]}' $B/oauth/refs/Seite1)" 401
eq "… behält die genannten Karten (204)" "$(code -u "wiki:$DSEC" -X PUT -H 'content-type: application/json' -d "{\"keep\":[\"$AC\"]}" $B/oauth/refs/Seite1):$(dbq0 "SELECT string_agg(card_id::text, ',') FROM card_refs WHERE ref='Seite1'")" "204:$AC"
eq "… Seite gelöscht: alle Erwähnungen weg" "$(code -u "wiki:$DSEC" -X PUT -H 'content-type: application/json' -d '{"keep":[]}' $B/oauth/refs/Seite2):$(dbq0 "SELECT count(*) FROM card_refs WHERE ref='Seite2'")" "204:0"
eq "… ungültige Kennung -> 400" "$(code -u "wiki:$DSEC" -X PUT -H 'content-type: application/json' -d '{"keep":[]}' "$B/oauth/refs/a%20b")" 400
R=$(consent "$A" allow); O=$(tok -d grant_type=authorization_code -d "code=$(qv "${R#* }" code)" --data-urlencode "redirect_uri=$DCB" -d client_id=wiki -d client_secret=$DSEC)
AT3=$(echo "${O%$'\n'*}" | J "d['access_token']"); RT3=$(echo "${O%$'\n'*}" | J "d['refresh_token']") # für das Trennen unten
eq "neue Verbindung vergisst den Schlüssel des Wikis (das Wiki schickt einen neuen)" "$(dbq0 "SELECT count(*) FROM app_grants WHERE user_id='$APPALICE' AND back_key IS NOT NULL")" 0
api "$A" DELETE /boards/$ABID/members/$BOBID
api "$A" GET /apps; GID=$(echo "$BODY" | J "d['apps'][0]['id']")
# Trennen
api "$Bo" DELETE /apps/$GID; eq "fremde Verbindung trennen -> 404" "$CODE" 404
kapi "$AT3" DELETE /apps/$GID; eq "Trennen mit Zugangsschlüssel -> 403" "$CODE" 403
api "$A" DELETE /apps/$GID; eq "Trennen in Mein Konto -> 204" "$CODE" 204
kapi "$AT3" GET /cards/$AC/preview; eq "… Zugangsschlüssel gilt nicht mehr" "$CODE" 401
O=$(tok -d grant_type=refresh_token -d "refresh_token=$RT3" -d client_id=wiki -d client_secret=$DSEC); eq "… Erneuern -> invalid_grant (das Wiki bittet um neue Verbindung)" "${O##*$'\n'}:$(echo "${O%$'\n'*}" | J "d['error']")" "400:invalid_grant"
eq "Protokoll ohne Codes und Schlüssel" "$($DC logs pinak 2>&1 | grep -c -e "$CODE1" -e "$RT3" -e "$AT3")" 0
# ausgeschaltet (ohne WIKI_URL): keine Zustimmung, keine Verwaltung, kein Reiter
ct_env pinak-appsoff 3017 -e WIKI_URL= -e WIKI_CLIENT_ID= -e WIKI_CLIENT_SECRET=
eq "ohne WIKI_URL: /oauth/authorize und /oauth/token -> schlichtes 404" "$(code "http://localhost:3017/oauth/authorize?$AQ"):$(code -X POST -d grant_type=refresh_token http://localhost:3017/oauth/token)" "404:404"
eq "… /api/apps und die Vorschau gibt es nicht" "$(code -b $A http://127.0.0.1:3017/api/apps):$(code -b $A http://127.0.0.1:3017/api/cards/$AC/preview)" "404:404"
eq "… /api/me ohne connectedApps" "$(curl -s -m 10 -b $A http://127.0.0.1:3017/api/me | J "d['connectedApps']")" False
docker rm -f pinak-appsoff >/dev/null 2>&1
DV="-e REVALIDATE_MINUTES=60 -e WIKI_URL=https://wiki.test -e WIKI_CLIENT_ID=wiki -e WIKI_CLIENT_SECRET=$S40"
chk "WIKI_URL ohne Zugangsdaten -> Konfigurationsfehler" "cfg -e WIKI_URL=https://wiki.test | grep -q 'gehören zusammen'"
chk "WIKI_CLIENT_SECRET zu kurz -> Konfigurationsfehler" "cfg $DV -e WIKI_CLIENT_SECRET=kurz | grep -q 'WIKI_CLIENT_SECRET ist zu kurz'"
chk "WIKI_URL mit Pfad -> Konfigurationsfehler" "cfg $DV -e WIKI_URL=https://wiki.test/wiki | grep -q 'ohne Pfad'"
chk "WIKI_URL mit http:// (nicht localhost) -> Konfigurationsfehler" "cfg $DV -e WIKI_URL=http://wiki.test | grep -q 'WIKI_URL muss mit https'"
chk "WIKI_CLIENT_ID mit Leerzeichen -> Konfigurationsfehler" "cfg $DV -e 'WIKI_CLIENT_ID=a b' | grep -q 'WIKI_CLIENT_ID darf nur'"
chk "gültig ohne REVALIDATE_MINUTES: Hinweis, Verbindung bleibt aus" "O=\$(cfg $DV -e REVALIDATE_MINUTES=); echo \"\$O\" | grep -q 'Verbindung mit dem Wiki bleibt aber aus' && ! echo \"\$O\" | grep -q Konfigurationsfehler"
chk "gültige Verbindung mit dem Wiki: kein Konfigurationsfehler" "! cfg $DV | grep -q Konfigurationsfehler"
chk "WIKI_API_URL ohne WIKI_URL -> Konfigurationsfehler" "cfg -e WIKI_API_URL=http://wiki:3000 | grep -q 'WIKI_API_URL braucht WIKI_URL'"
chk "WIKI_API_URL mit Pfad -> Konfigurationsfehler" "cfg $DV -e WIKI_API_URL=http://wiki:3000/x | grep -q 'WIKI_API_URL ist nur eine Adresse'"
chk "gültige WIKI_API_URL: kein Konfigurationsfehler" "! cfg $DV -e WIKI_API_URL=http://wiki:3000 | grep -q Konfigurationsfehler"

$DC exec -T db psql -U pinak -q -c "TRUNCATE users, boards, projects CASCADE" >/dev/null 2>&1
$DC exec -T pinak sh -c 'rm -f /data/uploads/*' >/dev/null 2>&1

echo; echo "Ergebnis: $pass ok, $fail fehlgeschlagen"; [ $fail -eq 0 ]
