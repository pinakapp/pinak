#!/usr/bin/env bash
# login.sh user [groups-json] -> schreibt $ST/jars/<user>.sid (nur der Cookie-Wert)
ST=${AUDIT_STATE:-/tmp/pinak-audit}; mkdir -p $ST/jars; B=http://127.0.0.1:3000; u=$1; gr=${2:-'[]'}; J=$ST/jars/$u.jar
ip="10.77.$((RANDOM % 250)).$((RANDOM % 250 + 1))"; rm -f $J
loc=$(curl -s -m 10 -H "X-Forwarded-For: $ip" -c $J -b $J -o /dev/null -w '%{redirect_url}' $B/auth/login)
cb=$(curl -sk -m 10 --resolve oidc:8080:127.0.0.1 -o /dev/null -w '%{redirect_url}' --data-urlencode "username=$u" \
  --data-urlencode "claims={\"email\":\"$u@test.local\",\"name\":\"$u\",\"groups\":$gr}" "$loc")
curl -s -m 10 -H "X-Forwarded-For: $ip" -c $J -b $J -o /dev/null "$B${cb#http://localhost:3000}"
awk '$6=="pinak_sid"{print $7}' $J > $ST/jars/$u.sid; [ -s $ST/jars/$u.sid ] && echo "$u ok" || echo "$u FEHLER"
