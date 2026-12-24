# Updates und Sicherung

> **Für:** Administratoren · **Darum geht es:** neue Version einspielen, Datenbank und Anhänge sichern und wiederherstellen, Postgres-Hauptversion wechseln

**Auf einen Blick**

- Update = Image-Zeile ändern und neu deployen. Pinak ergänzt Tabellen und Spalten beim Start selbst, nur additiv.
- **Vorher immer sichern.** Zu sichern sind **Datenbank und Anhänge**, dazu `.env` und `compose.yaml` getrennt.
- Der Dienst `backup` aus `compose.example.yaml` sichert beides täglich, prüft jede Sicherung per Probe-Wiederherstellung und meldet sich als `unhealthy`, wenn die letzte Sicherung älter als 26 Stunden ist.

## Updates

1. In den [Versionen](../versionen.md) die „Hinweise für Administratoren“ aller übersprungenen Versionen lesen.
2. Eine Sicherung ziehen.
3. In `compose.yaml` die Image-Zeile auf die neue Version ändern und `docker compose up -d` ausführen.
4. Prüfen: `docker compose ps` zeigt `healthy`, unten im Hauptmenü steht die neue Version.

**Rückweg:** die vorige Version eintragen und neu deployen. Die Datenbank bleibt gültig, weil Änderungen additiv sind.

## Sicherung

| Was | Wo |
|---|---|
| Datenbank | Volume `pgdata` |
| Anhänge | Volume `uploads`; sie liegen nicht in der Datenbank |
| `.env` und `compose.yaml` | auf dem Host, getrennt und geschützt aufbewahren |

Der Dienst `backup` läuft im Profil `backup` (`COMPOSE_PROFILES=backup` in der `.env`, so voreingestellt). Er sichert täglich Datenbank und Anhänge in einen Ordner je Sicherung (`JJJJ-MM-TT_HHMMSS` mit `pinak.dump` und `uploads.tar.gz`), spielt den Dump zur Probe in eine Wegwerf-Datenbank zurück und räumt alte Sicherungen auf. Beim ersten Start sichert er sofort.

| Einstellung in der `.env` | Standard | Bedeutung |
|---|---|---|
| `BACKUP_DIR` | `/srv/backups/pinak` | Ordner auf dem Host |
| `BACKUP_TIME` | `03:00` | Uhrzeit (HH:MM, Zeitzone aus `TIMEZONE`) |
| `BACKUP_KEEP_DAYS` | `14` | Aufbewahrung in Tagen; die drei neuesten bleiben immer |

Sofort sichern: `docker compose exec backup pinak-backup`. Das Protokoll zeigt `docker compose logs backup`.

Sicherungen enthalten alle personenbezogenen Daten. Erst eine Kopie außerhalb des Hosts schützt vor dessen Ausfall, zum Beispiel eine Sicherung des Hosts, die `BACKUP_DIR` mitnimmt; `BACKUP_TIME` dann davor legen.

**Ohne Compose-Dienst:** `scripts/backup-db.sh` macht dasselbe vom Docker-Host aus, etwa per Cron (`17 3 * * *  /pfad/zu/scripts/backup-db.sh >> ~/pinak-backups/backup.log 2>&1`). Einstellungen stehen im Kopf des Skripts (`BACKUP_DIR`, `COMPOSE_PROJECT`, `KEEP_DAYS`, `RSYNC_TARGET`).

## Wiederherstellung

```bash
docker compose stop pinak
docker compose run --rm backup pinak-restore                       # zeigt die vorhandenen Sicherungen
docker compose run --rm backup pinak-restore JJJJ-MM-TT_HHMMSS ja   # ersetzt Datenbank und Anhänge
docker compose start pinak
```

`pinak-restore` bricht ab, solange Pinak noch mit der Datenbank verbunden ist. Auf einem neuen Server zuerst `compose.yaml`, `.env` und den Sicherungsordner zurückholen, dann `docker compose up -d db` und wie oben wiederherstellen.

Sicherungen von `scripts/backup-db.sh` (Benutzer und Datenbank aus `POSTGRES_USER`/`POSTGRES_DB`, Standard `pinak`):

```bash
docker compose stop pinak
docker exec -i <db-container> psql -U pinak -d postgres -c "DROP DATABASE pinak" -c "CREATE DATABASE pinak"
docker exec -i <db-container> pg_restore -U pinak -d pinak --no-owner < pinak-db-JJJJ-MM-TT_HHMM.dump
docker compose start pinak
docker exec -i <app-container> sh -c 'tar xzf - -C /data' < pinak-uploads-JJJJ-MM-TT_HHMM.tar.gz
```

Danach `/healthz` prüfen und Boards und Anhänge stichprobenartig öffnen. Die Wiederherstellung vor dem Ernstfall einmal auf einem Testrechner üben.

Ein einzelnes Projekt stellt die Projektleitung selbst aus einem Export wieder her. Für sehr große Exporte gibt es denselben Ablauf im Container: `docker exec -i <app-container> node dist/import.js - --lead leitung@example.com < export.zip` (erst Vorschau, dann mit `--yes`).

## Postgres-Hauptversion wechseln

`scripts/pg-upgrade.sh` zieht die Daten per Dump in ein **neues Volume**; das alte bleibt als Rückweg.

```bash
NEW_IMAGE=postgres:<neu>-alpine NEW_VOLUME=pgdata<neu> scripts/pg-upgrade.sh
```

Danach in `compose.yaml` beim Dienst `db` Image und Volume umstellen und neu deployen. Bei einem Fehler startet das Skript Pinak mit der alten Datenbank.

## Weiterlesen

- [Versionen](../versionen.md)
- [Betrieb und Fehlersuche](05-betrieb-und-fehlersuche.md)
