#!/usr/bin/env bash
# Release: scripts/release.sh 1.4.0
# Prüft kurz (Typen, Build), setzt die Version, committet und legt das Tag vX.Y.Z
# mit den Notizen aus docs/versionen.md an. Nach Rückfrage pusht es main und das
# Tag. GitHub Actions (release-image.yml) prüft dann alles (Smoketest, alle
# Browser-Tests, Abhängigkeiten, Trivy), legt erst danach das Image
# ghcr.io/pinakapp/pinak:X.Y.Z (+ X.Y, latest) ab und zuletzt das GitHub-Release
# mit den Notizen aus dem Tag an.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=ghcr.io/pinakapp/pinak
REPO=https://github.com/pinakapp/pinak
V="${1:-}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Aufruf: scripts/release.sh <x.y.z>" >&2; exit 1; }

[ "$(git branch --show-current)" = main ] || { echo "Nicht auf main." >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Arbeitsverzeichnis nicht sauber." >&2; exit 1; }
! git rev-parse -q --verify "refs/tags/v$V" >/dev/null || { echo "Tag v$V existiert schon." >&2; exit 1; }
git fetch -q origin main
git merge-base --is-ancestor origin/main HEAD || { echo "main ist hinter origin/main: erst pullen." >&2; exit 1; }

ask() { read -r -p "$1 [j/N] " a; [[ "$a" =~ ^[jJyY]$ ]]; }

# Release-Notizen: der Abschnitt „## X.Y.Z – …“ aus docs/versionen.md, ohne die
# Überschrift. Relative Links zeigen im GitHub-Release auf die Doku dieser Version.
NOTES="$(mktemp)"; trap 'rm -f "$NOTES"' EXIT
TITLE="$(grep -m1 -F "## $V " docs/versionen.md | sed -E 's/^## //' || true)"
[ -n "$TITLE" ] || { echo "docs/versionen.md hat keinen Abschnitt „## $V – …“." >&2; exit 1; }
awk -v v="$V" '/^## / { if (on) exit; if (index($0, "## " v " ") == 1) { on = 1; next } } on' docs/versionen.md \
  | sed -E "s#\]\(([^)h\#][^)]*)\)#](${REPO}/blob/v${V}/docs/\1)#g; s#\]\((\#[^)]*)\)#](${REPO}/blob/v${V}/docs/versionen.md\1)#g" \
  | sed -e '/./,$!d' -e :a -e '/^\n*$/{$d;N;ba' -e '}' > "$NOTES"
[ -s "$NOTES" ] || { echo "Der Abschnitt zu $V in docs/versionen.md ist leer." >&2; exit 1; }
echo "Release-Notizen ($TITLE):"; echo "-----"; cat "$NOTES"; echo "-----"

npm run typecheck
npm run build

if [ "$(node -p "require('./package.json').version")" != "$V" ]; then
  npm version "$V" --no-git-tag-version >/dev/null
  git add package.json package-lock.json
  git commit -q -m "Version auf $V setzen"
fi
# Die Tag-Nachricht zeigt GitHub beim Tag als Beschreibung.
{ printf 'Pinak %s\n\n' "$TITLE"; cat "$NOTES"; } | git tag -a "v$V" --cleanup=whitespace -F -

echo; echo "Bereit: v$V (Commit $(git rev-parse --short HEAD))"
if ask "main und v$V pushen? GitHub Actions prüft dann alles und baut $IMAGE:$V"; then
  git push origin main "v$V"
  echo; echo "Prüfung und Build verfolgen (etwa eine Stunde): $REPO/actions"
  echo "Danach compose.example.yaml auf $IMAGE:$V setzen"
else
  echo "Nicht gepusht. Später: git push origin main v$V"
  echo "Rückgängig: git tag -d v$V && git reset --hard HEAD~1 (falls ein Versions-Commit entstand)"
fi
