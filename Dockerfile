FROM node:26.15.0-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26.15.0-alpine
LABEL org.opencontainers.image.source="https://github.com/pinakapp/pinak"
WORKDIR /app
ENV NODE_ENV=production
# Jede Version (Build-Argument aus release-image.yml) baut die folgende Schicht neu, holt also aktuelle Alpine-Korrekturen statt sie aus dem Cache zu nehmen
ARG PINAK_VERSION=dev
# Systempakete auf den Stand von Alpine bringen; npm, npx und corepack braucht Pinak zur Laufzeit nicht (nur Angriffsfläche und Scanner-Funde)
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY package.json .
RUN mkdir -p /data/uploads && chown -R node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist/server.js"]
