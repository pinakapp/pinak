#!/usr/bin/env bash
# Erzeugt Zertifikat (Hostname "oidc") und .env mit Zufalls-Secrets. Nur für den lokalen Smoketest.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p certs
if [ ! -f certs/cert.pem ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout certs/key.pem -out certs/cert.pem \
    -subj "/CN=oidc" -addext "subjectAltName=DNS:oidc,DNS:localhost" -addext "basicConstraints=CA:TRUE" 2>/dev/null
  openssl pkcs12 -export -in certs/cert.pem -inkey certs/key.pem -out certs/keystore.p12 -passout pass:changeit -name oidc
  chmod 644 certs/*   # Container-User muss lesen können; Zertifikat ist wertlos außerhalb des Tests
fi
if [ ! -f .env ]; then
  umask 077
  cat > .env <<ENV
BASE_URL=http://localhost:3000
SESSION_SECRET=$(openssl rand -hex 32)
POSTGRES_PASSWORD=$(openssl rand -hex 24)
OIDC_ISSUER=https://oidc:8080/default
OIDC_CLIENT_ID=pinak-dev
OIDC_CLIENT_SECRET=dev-secret-nicht-echt
NODE_EXTRA_CA_CERTS=/certs/cert.pem
ENV
fi
echo "ok"
