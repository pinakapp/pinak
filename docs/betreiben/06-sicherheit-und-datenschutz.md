# Sicherheit und Datenschutz

> **Für:** Administratoren und Datenschutzverantwortliche · **Darum geht es:** Schutzmaßnahmen, gespeicherte Daten und Fristen, was nach außen geht, Pflichten des Betreibers

**Auf einen Blick**

- Anmeldung nur über den Anmeldedienst (OpenID Connect mit PKCE); Pinak speichert keine Passwörter.
- Rechte prüft der Server bei jeder Anfrage; ohne Zugriff antwortet er mit `404`.
- Administratoren in Pinak sehen keine Karteninhalte. Wer Zugriff auf Host, Datenbank oder Sicherungen hat, sieht dagegen alles.
- Keine Werbung, kein Tracking, keine Schriften oder Skripte von fremden Servern.

## Schutzmaßnahmen

| Bereich | Maßnahme |
|---|---|
| Anmeldung | Authorization Code mit PKCE, `state` und `nonce`; das ID-Token wird vollständig geprüft |
| Sitzung | zufälliges Token, in der Datenbank nur als Hash; Cookie `HttpOnly`, `Secure`, `SameSite=Lax`; feste Dauer |
| Zugang | Gruppe als Voraussetzung, regelmäßige Prüfung beim Anmeldedienst, sofortiger Entzug mit `scripts/revoke-sessions.sh` |
| Eingaben | alle geprüft; HTML auf dem Server bereinigt und im Browser erneut gefiltert |
| Dateien | nur als Download; Bilder nur als Rasterformat, nie SVG oder HTML |
| API-Schlüssel | nur als Hash, je Schlüssel ein Projekt, höchstens Bearbeiter |
| Browser | strenge Content Security Policy, HSTS, `Referrer-Policy: no-referrer` |
| Container | schreibgeschützt, keine Linux-Fähigkeiten, nicht als root; Datenbank ohne Internetzugang |
| Geheimnisse | Refresh-Token verschlüsselt (AES-256-GCM); Geheimnisse nur in der `.env` |

## Gespeicherte Daten

| Daten | Frist |
|---|---|
| Kennung, Name, E-Mail-Adresse, Foto der Personen | bis zur Löschung der Person |
| Projekte, Boards, Karten, Kommentare, Anhänge | bis zur Löschung, danach `TRASH_DAYS` im Papierkorb; archivierte Karten ohne Frist |
| Zeiteinträge | bis zur Löschung der Karte bzw. Person |
| Verlauf je Karte | `CARD_HISTORY_DAYS` (Standard 180 Tage), abschaltbar |
| Benachrichtigungen | gelesene 30, ungelesene 90 Tage |
| Sitzungen, API-Schlüssel, Kalender-Abos | bis zum Ablauf bzw. Widerruf |
| Zugriffsprotokoll | nach der Protokoll-Rotation des Containers |

## Was nach außen geht

| Ziel | Was |
|---|---|
| Anmeldedienst | Anmeldung und Prüfung der Sitzungen |
| Foto-Host (`AVATAR_HOSTS`) | Abruf des Fotos durch den Server; Browser kontaktieren keinen Bilddienst |
| Push-Dienste | verschlüsselte Mitteilung mit Kartentitel, nie Kommentar oder Beschreibung; nur wenn Personen Push einschalten |
| Kalender-Apps | Titel, Fälligkeit, Board, Liste, Labels; nur für eigene Abos |

Die geheime Adresse eines Kalender-Abos schreibt Pinak nicht ins Protokoll. Das Zugriffsprotokoll des Reverse Proxys enthält sie, wenn es den vollen Pfad schreibt; dort den Pfad weglassen.

## Für die Datenschutz-Dokumentation

- **Zeiterfassung** zeichnet Arbeitszeit je Person auf und kann im Beschäftigungskontext mitbestimmungspflichtig sein. Jede Person sieht nur ihre eigenen Zeiten, die Projektleitung alle ihres Projekts. Ranglisten und Vergleiche zwischen Personen gibt es nicht.
- **Personen löschen:** nach einer Sicherung `DELETE FROM users WHERE id = '<Id>';`. Mitgelöscht werden Mitgliedschaften, Sitzungen, Schlüssel und Zeiteinträge; ihre Karten und Kommentare bleiben unter „Ehemalige Person“. Vorher das Konto im Anmeldedienst sperren.

## Pflichten des Betreibers

- HTTPS erzwingen und `TRUST_PROXY` auf das Netz des Reverse Proxys setzen.
- Geheimnisse schützen, nie in ein Repository legen.
- Mehrfaktor-Anmeldung im Anmeldedienst einschalten.
- Gruppen der Projektleiter und Administratoren klein halten.
- Sichern, auch außerhalb des Hosts, und die Wiederherstellung üben.
- Updates zeitnah einspielen, Systemzeit synchron halten.

## Weiterlesen

- [Wer darf was](../rechte.md)
- [Anmeldedienst und Zugänge](02-anmeldedienst-und-zugaenge.md)
