#!/usr/bin/env bash
# par.sh N url -> N gleichzeitige Abrufe, Codes und Zeiten, Neustarts
ST=${AUDIT_STATE:-/tmp/pinak-audit}; S=$(cat $ST/jars/alice.sid); N=$1; U=$2
r0=$(docker inspect pinak-dev-pinak-1 --format '{{.RestartCount}}')
for i in $(seq $N); do curl -s -o /dev/null -m 120 -b pinak_sid=$S -H "X-Forwarded-For: 10.44.0.$i" -w '%{http_code} %{time_total}\n' "http://127.0.0.1:3000$U" & done | sort | awk '{c[$1]++; t=$2>t?$2:t} END {for (k in c) printf "%s×%d ", k, c[k]; printf "max %.1fs ", t}'
wait; sleep 2; echo "Neustarts $r0 -> $(docker inspect pinak-dev-pinak-1 --format '{{.RestartCount}}')"
