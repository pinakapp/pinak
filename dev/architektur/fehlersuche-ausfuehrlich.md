# Fehlersuche

> **Für:** Administratoren · **Darum geht es:** Meldungen und Beobachtungen mit Ursache und Abhilfe: Start, Anmeldung, Gruppen, Sitzungsprüfung, Grenzen je Adresse, Anwendung, Sicherung

**Auf einen Blick**

- Zuerst ins Protokoll sehen: `docker compose logs --tail 200 pinak`. Fehler und Warnungen tragen einen deutschen Text im Feld `msg`.
- Startet der Container immer wieder neu, fehlt meist eine Einstellung oder sie ist ungültig.
- Sind **alle** Personen von `429` betroffen, stimmt meist `TRUST_PROXY` nicht.
- Kommt die Anmeldung nicht zustande, zuerst `BASE_URL`, `OIDC_ISSUER` und die Rückruf-Adresse vergleichen.

## Protokoll und Datenbank

```bash
docker compose logs --tail 200 pinak    # die letzten Zeilen
docker compose logs -f pinak            # laufend mitlesen
```

### An die Datenbank

Einige Prüfungen brauchen eine Abfrage in der Datenbank:

```bash
docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

Vor Änderungen von Hand eine [Sicherung](../../docs/betreiben/04-updates-und-sicherung.md) ziehen.

## Start und Erreichbarkeit

| Beobachtung | Ursache | Abhilfe |
|---|---|---|
| Container startet immer wieder neu, im Protokoll `Missing env …` oder `Konfigurationsfehler: …` | Pflichtangabe fehlt oder ein Wert ist ungültig | Wert nach [Meldungen beim Start](konfiguration-ausfuehrlich.md#meldungen-beim-start) korrigieren, Container neu anlegen |
| `/healthz` liefert `503`, im Protokoll „Gesundheitsprüfung: Datenbank nicht erreichbar (…)“ | Datenbank nicht erreichbar, Grund in Klammern | `docker compose ps`, Protokoll der Datenbank, Netz `intern`, `POSTGRES_PASSWORD` prüfen |
| `502` oder `504` vom Reverse Proxy | Pinak ist nicht bereit, oder der Proxy erreicht Port 3000 nicht | `docker compose ps`, Netz `proxy`, Label `loadbalancer.server.port=3000` |
| gelegentlich `502` ohne erkennbaren Grund | Leerlauf-Frist des Proxys kürzer als die des Servers (120 Sekunden) | Frist im Proxy prüfen |
| `pg pool error` | Verbindung zur Datenbank unterbrochen | meist vorübergehend; Pinak verbindet sich neu |
| `timeout exceeded when trying to connect`, Personen sehen „Auf dem Server ist ein Fehler aufgetreten“ | alle 10 Datenbankverbindungen 5 Sekunden lang belegt, oder die Datenbank antwortet nicht | Datenbank prüfen; hält es an, nach langen Abfragen suchen (nächste Zeile) |
| „Datenbank-Pool ausgelastet“ | alle Verbindungen bei einer Stichprobe belegt | einzelne harmlos; häufen sie sich, mit `waitingMax` in der Zeile `Betrieb` vergleichen |
| `canceling statement due to statement timeout` oder `… idle-in-transaction timeout` | Abfrage länger als 15 Sekunden bzw. Transaktion 30 Sekunden ohne Fortschritt | Einzelfälle harmlos; wiederholt: die Zeile beim Melden mitschicken |

## Speicher

| Beobachtung | Ursache | Abhilfe |
|---|---|---|
| „Datenträger wird knapp: Uploads werden bald abgelehnt“ | weniger als das Doppelte von `UPLOAD_MIN_FREE_MB` frei | rechtzeitig Platz schaffen oder den Datenträger vergrößern |
| Upload: „Der Speicher des Servers ist fast voll“ (`507`) | es bliebe weniger als `UPLOAD_MIN_FREE_MB` frei | Platz schaffen (alte Images, Sicherungen, Protokolle); die Grenze nur senken, wenn Datenbank und System genug Reserve haben |
| Upload: „Das Projekt hat seinen Speicherplatz für Anhänge ausgeschöpft“ (`409`) | Kontingent `UPLOAD_QUOTA_GB` des Projekts erreicht | Anhänge löschen lassen oder die Grenze erhöhen |
| Hochladen schlägt fehl | Datei über `UPLOAD_MAX_FILE_MB`, `UPLOAD_MAX_PER_CARD` erreicht, oder der Proxy begrenzt Größe oder Dauer | Grenzen prüfen; der Proxy muss die Dateigröße samt Overhead zulassen |

## Anmeldung

| Beobachtung | Ursache | Abhilfe |
|---|---|---|
| „Anmeldedienst nicht erreichbar“ (`503`), im Protokoll `OIDC-Discovery fehlgeschlagen` | Pinak erreicht den Anmeldedienst nicht | `OIDC_ISSUER` (mit Slug und `/` am Ende), DNS, TLS und ausgehendes HTTPS des Containers prüfen |
| „Anmeldung nicht möglich … nicht gestartet oder abgelaufen“ (`400`) | Cookie der Anmeldung fehlt: Zurück-Knopf, über 10 Minuten, Cookies blockiert, oder andere Adresse als `BASE_URL` | neu anmelden; Pinak nur unter `BASE_URL` aufrufen |
| „Anmeldung fehlgeschlagen“ (`400`) | Token-Austausch oder Prüfung gescheitert | Protokoll `OIDC-Anmeldung fehlgeschlagen`, Ursache im Feld `err` (Tabelle unten) |
| nach der Anmeldung sofort wieder die Anmeldeseite | Sitzungs-Cookie wird nicht gespeichert | über HTTPS unter `BASE_URL` aufrufen, nicht über IP-Adresse oder anderen Namen |
| „Kein Zugang“ (`403`), im Protokoll `Anmeldung abgelehnt: nicht in der erforderlichen Gruppe` | nicht in `OIDC_REQUIRED_GROUP`, oder das Token enthält keine Gruppen | Gruppe prüfen, [Gruppen im Token ansehen](#gruppen-im-token-ansehen) |
| Authentik zeigt „Erlaubnis verweigert“ | nicht in der an die Anwendung gebundenen Gruppe | Gruppe zuweisen |
| `429` bei der Anmeldung | über 20 Versuche je Minute von einer Adresse | eine Minute warten; betrifft es alle, [`TRUST_PROXY` prüfen](#grenzen-je-adresse) |
| E-Mail-Adresse fehlt, im Protokoll `E-Mail nicht bestätigt …` | Anmeldedienst meldet `email_verified: false` | Adresse dort als bestätigt kennzeichnen; bis dahin nur Einladen über den Namen |

**Ursachen im Feld `err`:**

| Meldung (sinngemäß) | Bedeutung |
|---|---|
| `unexpected JWT "aud" (audience) claim value` | Client-ID passt nicht zum Token |
| `unexpected JWT "iss" (issuer) claim value` | `OIDC_ISSUER` weicht vom Aussteller im Token ab |
| `unexpected ID Token "nonce" claim value` | vertauschter oder manipulierter Ablauf |
| Fehler der Zeitprüfung | Uhr von Host oder Anmeldedienst geht falsch (NTP) |
| `invalid_grant`, `redirect_uri` | Rückruf-Adresse stimmt nicht (genau `BASE_URL` + `/auth/callback`) oder Code schon benutzt |
| `ungültiger sub-Claim` | Anmeldedienst liefert eine leere oder überlange Kennung |

## Gruppen, Leitung und Rechte

| Beobachtung | Ursache | Abhilfe |
|---|---|---|
| „Projekte“ oder „+ Neues Projekt“ fehlt | nicht in `pinak-projektleiter` bzw. `pinak-admins`, oder Gruppe noch nicht gelesen | Gruppe zuweisen, neu anmelden |
| Projektleitung sieht ein Board nicht mehr | ihre Leitung ruht, weil die Gruppe fehlt | Gruppe wieder zuweisen |
| „Leiten kann nur, wer in der Gruppe der Projektleiter ist“ | Person nicht in `pinak-projektleiter` oder seitdem nicht neu angemeldet | Gruppe zuweisen, neu anmelden |
| Person lässt sich nicht aufnehmen, nicht zu finden | sie hat sich noch nie angemeldet | Person bitten, Pinak einmal zu öffnen |
| Projekt mit „Keine wirksame Leitung“ | verwaist | [Verwaiste Projekte](../../docs/betreiben/02-anmeldedienst-und-zugaenge.md) |

### Gruppen im Token ansehen

Das ID-Token der letzten Sitzung liegt in der Datenbank. Dieser Befehl zeigt nur die Namen der Claims und die Gruppen (braucht `python3` auf dem Host):

```bash
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$0"' \
  "SELECT s.id_token FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.email='person@example.com' ORDER BY s.expires_at DESC LIMIT 1" \
 | cut -d. -f2 | tr '_-' '/+' | awk '{ while (length($0)%4) $0=$0"="; print }' | base64 -d 2>/dev/null \
 | python3 -c "import sys,json; d=json.load(sys.stdin); print('Claims:', sorted(d.keys())); print('groups:', d.get('groups'))"
```

Fehlt `groups`, liefert der Provider die Gruppen nicht ins ID-Token.

## Sitzungsprüfung

| Protokollzeile | Bedeutung |
|---|---|
| `Der Anmeldedienst hat kein Refresh-Token geliefert …` | Scope `offline_access` fehlt; die Person wird nicht geprüft, ihre API-Schlüssel gehen nicht |
| `Sitzungsprüfung beim Anmeldedienst nicht möglich: Sitzungen bleiben vorerst gültig …` | Anmeldedienst nicht erreichbar; neuer Versuch nach 1 Minute |
| `Anmeldedienst lässt die Person nicht mehr zu (invalid_grant) …` | Konto gesperrt oder Token abgelaufen; alle Sitzungen beendet, Schlüssel bis zur nächsten Anmeldung gesperrt. Trifft es viele Personen nach einem Update des Anmeldedienstes, dort Lebensdauer und Rotation der Refresh-Token prüfen. |
| `Person ist nicht mehr in der erforderlichen Gruppe …` | Gruppe entzogen |
| `Refresh-Token nicht lesbar (SESSION_SECRET geändert?) …` | Sitzungen bleiben, werden aber nicht geprüft; Schlüssel gesperrt bis zur nächsten Anmeldung |
| `UserInfo des Anmeldedienstes nicht abrufbar` | Refresh-Antwort ohne Gruppen, UserInfo antwortet nicht |
| `Weder die Antwort des Anmeldedienstes noch UserInfo enthalten einen groups-Claim …` | Gruppen nur bei der Anmeldung geliefert; im Anmeldedienst auch für UserInfo freigeben |

## Grenzen je Adresse

Welche Adresse Pinak sieht:

```bash
docker compose logs --since 10m pinak | grep '"msg":"incoming request"' | tail -5
```

Im Feld `remoteAddress` muss die **Adresse des Geräts** stehen. Steht dort eine Adresse aus dem Netz des Proxys, teilen sich alle Personen die Grenzen: `TRUST_PROXY` stimmt nicht, oder der Proxy reicht die Adresse nicht weiter.

Ob ein gefälschter Header die Grenze umgeht (von einem Rechner außerhalb des eigenen Netzes):

```bash
for i in $(seq 1 25); do curl -s -o /dev/null -w '%{http_code} ' -H "X-Forwarded-For: 198.51.100.$i" https://board.example.com/auth/login; done; echo
```

Erwartet: etwa 20 Mal `302`, danach `429`. Nur `302` heißt: Pinak vertraut gefälschten Headern. Danach ist die eigene Adresse etwa eine Minute für die Anmeldung gesperrt.

## Anwendung

| Beobachtung | Ursache | Abhilfe |
|---|---|---|
| Änderungen anderer erscheinen erst nach Neuladen | der Proxy puffert die Echtzeit-Verbindung oder trennt sie zu früh | Pufferung für `text/event-stream` abschalten, Frist über 25 Sekunden, keine Kompression dafür |
| „Diese Ansicht lässt sich gerade nicht anzeigen“, im Protokoll `Fehler in der Oberfläche` | die Oberfläche ist abgestürzt; das Feld `clientError` nennt Bereich, Meldung, Pfad, Version und Browser | **Neu laden** lassen; wiederholt es sich, die Zeile beim Melden mitschicken |
| Export bricht ab, im Protokoll `Projekt-Export abgebrochen` | Download unterbrochen oder Proxy begrenzt die Dauer von Antworten | erneut exportieren (höchstens 5 je Stunde); im Proxy keine Grenze für die Dauer einer Antwort (Traefik: `respondingTimeouts.writeTimeout: 0`) |
| Wiederherstellen: „Die Datei ließ sich nicht hochladen“ | Proxy begrenzt die Dauer einer Anfrage (Traefik: `readTimeout`, Standard 60 Sekunden) | Frist erhöhen oder [Befehl im Container](../../docs/betreiben/04-updates-und-sicherung.md) |
| `Projekt-Wiederherstellung fehlgeschlagen` | Fehler beim Einspielen, angelegt wurde nichts | Fehler in der Zeile prüfen, erneut versuchen |
| „Oberfläche x · Server y“ im Menü | installierte App zeigt eine ältere Oberfläche | **Neu laden** |
| viele „Änderungen konnten nicht übernommen werden“ | während der Offline-Zeit Rechte entzogen oder Karten gelöscht | normal bei Konflikten; neu laden lassen |

## Sicherung

| Meldung von `backup-db.sh` | Ursache | Abhilfe |
|---|---|---|
| `Postgres-Container nicht gefunden (COMPOSE_PROJECT=…)` | anderer Projektname | `COMPOSE_PROJECT` oder `DB_CONTAINER` und `APP_CONTAINER` setzen |
| `Dump ist leer`, `Dump nicht lesbar` | `pg_dump` gescheitert | Zugang und Namen prüfen, `docker exec` von Hand versuchen |
| `Probe-Wiederherstellung fehlgeschlagen`, `Tabellenzahl stimmt nicht` | Dump lässt sich nicht einspielen | **nicht ignorieren**: Die Sicherung ist unbrauchbar. |
| `Läuft schon, übersprungen` | ein anderer Lauf ist aktiv | normal bei überschneidenden Läufen |
| Fehlercode 3 | Kopie nach `RSYNC_TARGET` gescheitert | Erreichbarkeit und Rechte des Ziels prüfen |

## Postgres-Hauptversion wechseln

Bei jedem Fehler entfernt `scripts/pg-upgrade.sh` das neue Volume und startet Pinak mit der alten Datenbank.

| Meldung | Ursache | Abhilfe |
|---|---|---|
| Protokoll der Datenbank: `… configured to store database data in a format …` | `compose.yaml` zeigt mit dem neuen Image auf das alte Volume | erst das Skript laufen lassen, dann umstellen |
| `Pinak-Container nicht gefunden oder nicht gestartet` | Pinak ist gestoppt, oft nach einem schon gelungenen Lauf | dann `compose.yaml` umstellen; sonst Pinak starten und erneut versuchen |
| `Ungültiger Name …` | `NEW_DB_USER`/`NEW_DB_NAME` mit anderen Zeichen als `a`–`z`, `0`–`9`, `_` oder `postgres` | anderen Namen wählen |
| nach dem Deploy `password authentication failed` | neue Werte fehlen in der `.env` | die drei Zeilen aus der Datei neben dem Dump übernehmen |
| `Datenbank läuft bereits mit Postgres …: nichts zu tun` | Wechsel schon erledigt | – |
| `Volume … gibt es schon` | Rest eines früheren Laufs | prüfen (`docker volume inspect`), dann entfernen |
| `Weitere Datenbanken gefunden` | im Container liegt mehr als Pinak | andere Datenbanken von Hand umziehen |
| `Noch … Verbindung(en) zu … offen` | etwas anderes nutzt die Datenbank, zum Beispiel eine Sicherung | warten, dann erneut starten |
| `Zeilenzahlen weichen ab`, `Wiederherstellung fehlgeschlagen` | Dump nicht vollständig eingespielt | Ausgabe aufheben, nicht umstellen; die alte Datenbank läuft weiter |

## Einen Fehler melden

Hilfreich sind die Angaben aus [Hilfe: Einen Fehler melden](../../docs/hilfe.md), dazu die Protokollzeilen zum Zeitpunkt des Fehlers und die Einstellungen, jeweils **ohne Geheimnisse und persönliche Daten**.

## Weiterlesen

- [Konfiguration](konfiguration-ausfuehrlich.md)
- [Überwachung und Wartung](../../docs/betreiben/05-betrieb-und-fehlersuche.md)
- [Hilfe](../../docs/hilfe.md): Antworten für Personen, die Pinak benutzen
