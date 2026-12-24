#!/usr/bin/env bash
# Alle Browser-Tests auf frischem Stand: Dev-Stack mit dem aktuellen Code neu bauen, warten, Datenbank leeren, einmal seeden, npm run all.
# Aufruf: dev/e2e/fresh.sh   Vor scripts/release.sh ausführen (sonst meldet der Stack eine andere Version als package.json und version.mjs scheitert).
set -euo pipefail
cd "$(dirname "$0")"
DC="docker compose -f ../compose.dev.yml"
$DC up -d --build
wait_for() { for i in $(seq 1 60); do curl -sk -m 3 -o /dev/null -f "$@" && return; sleep 1; done; echo "$1 antwortet nicht" >&2; exit 1; }
wait_for http://127.0.0.1:3000/healthz
wait_for --resolve oidc:8080:127.0.0.1 https://oidc:8080/default/.well-known/openid-configuration
$DC exec -T db psql -U pinak -q -c "TRUNCATE users, boards, projects CASCADE" >/dev/null 2>&1 # zweimal seeden ergibt doppelte Boards
npm run seed
npm run all
