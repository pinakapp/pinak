# Betrieb und Fehlersuche

> **Für:** Administratoren · **Darum geht es:** Zustand überwachen, häufige Probleme mit Ursache und Abhilfe

**Auf einen Blick**

- `GET /healthz` antwortet `200 ok`, solange Pinak und die Datenbank laufen, sonst `503`.
- Pinak schreibt JSON-Zeilen nach stdout, stündlich eine Zeile `Betrieb` mit Kennzahlen.
- Zuerst ins Protokoll sehen: `docker compose logs --tail 200 pinak`.
- Pinak läuft als **eine** Instanz; mehrere hinter einem Lastverteiler sind nicht vorgesehen.

## Überwachen

Alarmieren lohnt sich bei:

- Container `unhealthy` oder ständig neu gestartet,
- `/healthz` mit `503`,
- Dienst `backup` `unhealthy` (letzte Sicherung älter als 26 Stunden, Grund in `docker compose logs backup`) oder Fehlercode von `scripts/backup-db.sh`,
- den Warnungen „Datenbank-Pool ausgelastet“ und „Datenträger wird knapp“.

Die Zeile `Betrieb` nennt Datenbankverbindungen, offene Echtzeit-Verbindungen, freien Platz (`diskFreeMb`) und Arbeitsspeicher (`rssMb`). Die Vorlage begrenzt Pinak auf 1 GB; steigt `rssMb` dauerhaft in die Nähe, die Grenze erhöhen.

Pinak räumt selbst auf: abgelaufene Sitzungen, den Papierkorb nach `TRASH_DAYS`, den Verlauf nach `CARD_HISTORY_DAYS`, alte Benachrichtigungen und verwaiste Dateien.

## Häufige Probleme

| Beobachtung | Ursache | Abhilfe |
|---|---|---|
| Container startet immer wieder neu, `Konfigurationsfehler: …` | Einstellung fehlt oder ist ungültig | Wert korrigieren, Container neu anlegen |
| `/healthz` liefert `503` | Datenbank nicht erreichbar | `docker compose ps`, Protokoll der Datenbank, `POSTGRES_PASSWORD` |
| `502`/`504` vom Proxy | Pinak nicht bereit oder Port 3000 nicht erreichbar | Netz `proxy` und Port prüfen |
| „Anmeldedienst nicht erreichbar“ | `OIDC_ISSUER` falsch oder nicht erreichbar | Adresse (mit `/` am Ende), DNS, TLS prüfen |
| „Anmeldung fehlgeschlagen“ | Client-ID, Issuer oder Rückruf-Adresse passen nicht, oder die Uhr geht falsch | Protokoll `OIDC-Anmeldung fehlgeschlagen`, Feld `err` |
| Nach der Anmeldung sofort wieder die Anmeldeseite | Cookie wird nicht gespeichert | Pinak nur über HTTPS unter `BASE_URL` aufrufen |
| „Kein Zugang“ (`403`) | nicht in `OIDC_REQUIRED_GROUP`, oder das Token enthält keine Gruppen | Gruppe und Claim `groups` prüfen |
| `Der Anmeldedienst hat kein Refresh-Token geliefert` | Scope `offline_access` fehlt | Scope am Provider ergänzen |
| Alle Personen bekommen `429` | `TRUST_PROXY` stimmt nicht; alle teilen sich eine Adresse | Subnetz des Proxys eintragen |
| Änderungen anderer erscheinen erst nach Neuladen | Proxy puffert die Echtzeit-Verbindung | Pufferung und Kompression für `text/event-stream` abschalten |
| Upload schlägt fehl | Datei zu groß, Speicher des Projekts voll, oder der Proxy begrenzt Größe oder Dauer | Grenzen in der [Konfiguration](03-konfiguration.md#anhänge-und-speicher) und im Proxy prüfen |
| „Datenträger wird knapp“ | weniger als das Doppelte von `UPLOAD_MIN_FREE_MB` frei | Platz schaffen |
| `Probe-Wiederherstellung fehlgeschlagen` beim Sichern | Dump unbrauchbar | **nicht ignorieren**, Ursache klären |

An die Datenbank kommt man mit `docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`. Vor Änderungen von Hand eine Sicherung ziehen.

## Einen Fehler melden

Hilfreich sind Version (unten im Hauptmenü), Uhrzeit, Gerät und Browser, die Protokollzeilen zum Zeitpunkt des Fehlers und die Einstellungen, jeweils **ohne Geheimnisse und persönliche Daten**.

## Weiterlesen

- [Konfiguration](03-konfiguration.md)
- [Updates und Sicherung](04-updates-und-sicherung.md)
