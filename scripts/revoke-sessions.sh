#!/usr/bin/env bash
# Beendet sofort alle Sitzungen einer Person in Pinak, sperrt ihre API-Schlüssel (bis zur nächsten Anmeldung), entfernt ihre Push-Abos und lässt ihre Leitungen ruhen
# (Gruppenrechte bis zur nächsten Anmeldung entzogen; ein Projekt ohne andere Leitung ist dann verwaist), z. B. nach dem Sperren in Authentik.
# Aufruf auf dem Docker-Host der Produktion:   scripts/revoke-sessions.sh <E-Mail | Name | sub>
# Die Person bleibt mit ihren Boards und Mitgliedschaften bestehen; ist sie in Authentik gesperrt, kommt sie nicht wieder hinein.
# Offene Echtzeit-Verbindungen (Live-Aktualisierung) schließen sich innerhalb von etwa 25 Sekunden.
# Einstellungen per Umgebungsvariable (optional): COMPOSE_PROJECT (Standard pinak), DB_CONTAINER, DB_USER/DB_NAME (Standard: POSTGRES_USER/POSTGRES_DB des Containers, sonst pinak)
set -euo pipefail
WHO="${1:-}"; [ -n "$WHO" ] || { echo "Aufruf: $0 <E-Mail | Name | sub>" >&2; exit 64; }
COMPOSE_PROJECT="${COMPOSE_PROJECT:-pinak}"
DB_CT="${DB_CONTAINER:-$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --filter "label=com.docker.compose.service=db" | head -n1)}"
[ -n "$DB_CT" ] || { echo "Postgres-Container nicht gefunden (COMPOSE_PROJECT=$COMPOSE_PROJECT; sonst DB_CONTAINER setzen)" >&2; exit 1; }
envof() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DB_CT" 2>/dev/null | sed -n "s/^$1=//p" | head -n1 || true; }   # Werte aus dem Postgres-Container
DB_USER="${DB_USER:-$(envof POSTGRES_USER)}"; DB_USER="${DB_USER:-pinak}"; DB_NAME="${DB_NAME:-$(envof POSTGRES_DB)}"; DB_NAME="${DB_NAME:-$DB_USER}"
q() { docker exec -i "$DB_CT" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -v w="$WHO" "$@" -qAt; }
MATCH=$(q <<'SQL'
SELECT id || '|' || name || '|' || coalesce(email, '(keine E-Mail)') FROM users WHERE lower(email) = lower(:'w') OR lower(name) = lower(:'w') OR sub = :'w' ORDER BY name;
SQL
)
N=$(printf '%s' "$MATCH" | grep -c . || true)
[ "$N" -ge 1 ] || { echo "Niemand gefunden für „$WHO“ (gesucht in E-Mail, Name und sub)." >&2; exit 1; }
if [ "$N" -gt 1 ]; then echo "Mehrdeutig, bitte genauer angeben (E-Mail oder sub):" >&2; printf '%s\n' "$MATCH" | sed 's/^[^|]*|/  /; s/|/  /' >&2; exit 2; fi
UID_="${MATCH%%|*}"; REST="${MATCH#*|}"
COUNT=$(q -v uid="$UID_" <<'SQL'
WITH k AS (UPDATE users SET group_ok_until = NULL, refresh_token = NULL, can_lead = false, is_admin = false WHERE id = :'uid'::uuid), d AS (DELETE FROM sessions WHERE user_id = :'uid'::uuid RETURNING 1) SELECT count(*) FROM d;
SQL
)
# Push-Abos
PUSHN=0
if [ -n "$(q -c "SELECT to_regclass('push_subscriptions')")" ]; then
PUSHN=$(q -v uid="$UID_" <<'SQL'
WITH d AS (DELETE FROM push_subscriptions WHERE user_id = :'uid'::uuid RETURNING 1) SELECT count(*) FROM d;
SQL
)
fi
echo "${COUNT} Sitzung(en) von „${REST%%|*}“ (${REST#*|}) beendet, API-Schlüssel gesperrt und Gruppenrechte entzogen (bis zur nächsten Anmeldung), ${PUSHN} Push-Abo(s) entfernt."
