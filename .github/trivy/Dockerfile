# Trivy-Scanner für release-image.yml und security.yml.
# Läuft als offizieller Container, per Digest festgelegt, statt über die
# Trivy-GitHub-Actions: deren Versions-Tags wurden im März 2026 gekapert
# (CVE-2026-33634). Neue Versionen schlägt Dependabot vor (.github/dependabot.yml).
FROM aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36
