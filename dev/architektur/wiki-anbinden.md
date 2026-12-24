# Wiki anbinden

> **Für:** Administratoren · **Darum geht es:** Pinak mit einem Wiki verbinden, damit das Wiki Links auf Pinak-Karten als Vorschau zeigt und Pinak an der Karte zeigt, wo sie im Wiki erwähnt wird

**Auf einen Blick**

- Die Verbindung ist für ein Wiki gedacht, das die unten beschriebenen Aufrufe unterstützt ([Was das Wiki können muss](#was-das-wiki-können-muss)).
- Das Wiki meldet sich bei Pinak an wie eine App bei einem Anmeldedienst (OAuth): Jede Person erlaubt es einmal, danach liest das Wiki Karten in ihrem Namen.
- Das Wiki sieht nie mehr als die Person: nur Karten, die sie sehen darf, und davon nur Titel, Board, Liste, Fälligkeit, zugeordnete Personen und Labels. Ändern kann das Wiki nichts.
- Das Wiki kann die zugeordneten Personen seinen eigenen Konten zuordnen und mit deren Profilbild zeigen. Dafür schickt Pinak je Person einen Schlüssel: HMAC-SHA256 der E-Mail-Adresse (klein geschrieben) mit dem gemeinsamen Geheimnis. Die Adresse selbst geht nicht an das Wiki, und ohne das Geheimnis lässt sich aus dem Schlüssel nichts ablesen.
- Das Wiki meldet außerdem, auf welchen Seiten eine Karte erwähnt wird. Pinak zeigt das im Kartendialog unter **Im Wiki erwähnt**; den Titel einer Seite sieht nur, wer sie im Wiki öffnen darf ([Erwähnungen im Wiki](#erwähnungen-im-wiki)).
- Nötig: `REVALIDATE_MINUTES`, ein gemeinsames Geheimnis in den `.env` beider Apps, beide per HTTPS erreichbar.
- Rückweg: die drei Werte `WIKI_*` aus Pinaks `.env` nehmen.

## So funktioniert es

```mermaid
sequenceDiagram
  participant B as Browser der Person
  participant D as Wiki
  participant P as Pinak
  B->>D: „Verbinden“ bei Pinak
  D->>B: weiter zu Pinak /oauth/authorize
  B->>P: Zustimmung (angemeldet über den Anmeldedienst)
  P->>B: zurück zum Wiki mit einem Code
  B->>D: Code
  D->>P: Code und Geheimnis der App
  P-->>D: Zugangsschlüssel (1 Stunde) und Erneuerungsschlüssel
  D->>P: Vorschau einer Karte mit dem Zugangsschlüssel
  P-->>D: Titel, Board, Liste, Status (nur mit dem Recht der Person)
```

- Ein Code gilt 60 Sekunden und einmal. Zugangsschlüssel gelten 1 Stunde; neue holt das Wiki mit dem Erneuerungsschlüssel und dem Geheimnis der App. Pinak speichert von beiden nur einen Hash.
- Bei jeder Anfrage prüft Pinak die Rechte der Person am Board und, wie bei API-Schlüsseln, ob sie noch zugelassen ist (`KEY_CHECK_MINUTES`, `KEY_GRACE_MINUTES`). Ist sie es nicht, zeigt das Wiki einfache Links.
- Je Person gibt es eine Verbindung; eine neue Zustimmung ersetzt die alte. Trennen lässt sie sich in Pinak unter **Mein Konto → Verbundene Apps**.

## Erwähnungen im Wiki

So erfährt Pinak, welche Seiten eine Karte erwähnen:

```mermaid
sequenceDiagram
  participant D as Wiki
  participant P as Pinak
  participant B as Browser einer Person in Pinak
  D->>P: beim Verbinden: Schlüssel des Wikis für diese Person
  D->>P: Seite gespeichert: Seite X erwähnt Karten (Zugang der Person, die gespeichert hat)
  P-->>D: erwähnt sind die Karten, die diese Person sieht
  D->>P: Link entfernt oder Seite gelöscht: nur noch diese Karten (Geheimnis der App)
  B->>P: Kartendialog öffnen
  P->>D: Titel der Seiten (Schlüssel des Wikis der ansehenden Person)
  D-->>P: nur Seiten, die diese Person öffnen darf
```

- **Melden:** Nach dem Speichern einer Seite meldet das Wiki die Pinak-Karten auf der Seite (eingebettete Karten, Erwähnungen im Text, gewöhnliche Links) mit dem Zugang einer Person, die die Seite bearbeitet hat. Pinak legt nur Erwähnungen von Karten an, die diese Person sieht (ab Betrachter). Hat niemand davon Pinak verbunden, holt das Wiki das beim nächsten Speichern nach oder wenn sich jemand verbindet.
- **Aufräumen:** Wird ein Link entfernt, die Seite in den Papierkorb gelegt oder gelöscht, nimmt das Wiki die Erwähnung mit dem Geheimnis der App zurück (`PUT /oauth/refs/<Seite>`). Wird die Seite wiederhergestellt, meldet das Wiki sie neu.
- **Anzeigen:** Pinak speichert nur die Kennung der Seite, nie ihren Titel. Den fragt es beim Öffnen des Kartendialogs mit dem Schlüssel des Wikis der ansehenden Person ab und merkt ihn sich 5 Minuten im Arbeitsspeicher. Personen ohne Zugriff auf die Seite sehen „Wiki-Seite“ ohne Titel; der Link führt zum Wiki, das dort selbst über den Zugriff entscheidet.
- **Nur mit dem passenden Recht:** Fragt das Wiki bei der Zustimmung nur nach `cards:read`, gibt es keine Erwähnungen und Titel. Dafür braucht es zusätzlich `cards:link`; ein Wechsel verlangt eine neue Zustimmung.
- Pinak fragt das Wiki von Server zu Server unter `WIKI_URL`. Erreicht Pinak das Wiki intern nur unter einer anderen Adresse (zum Beispiel im selben Docker-Netz), diese in `WIKI_API_URL` eintragen.

## Einrichten

1. Ein Geheimnis erzeugen: `openssl rand -hex 32`.
2. In Pinaks `.env` eintragen und Pinak neu starten (`REVALIDATE_MINUTES` muss gesetzt sein):
   ```bash
   WIKI_URL=https://wiki.example.org
   WIKI_CLIENT_ID=wiki
   WIKI_CLIENT_SECRET=<Geheimnis>
   ```
3. Im Wiki die Adresse von Pinak, dieselbe ID und dasselbe Geheimnis eintragen.
4. Im Wiki die Verbindung starten und ihr in Pinak zustimmen.
5. Prüfen: einen Link auf eine Pinak-Karte (**Link zur Karte kopieren** im Kartendialog) in eine Wiki-Seite einfügen. Das Wiki zeigt Titel, Board und Liste.

Alle anderen Personen verbinden sich im Wiki selbst.

## Was das Wiki können muss

| Aufruf | Wozu |
|---|---|
| `GET <WIKI_URL>/api/integrations/oauth/pinak/callback` | Rücksprung nach der Zustimmung mit `code` und `state` (oder `error`) |
| `GET <WIKI_URL>/p/<Kennung>` | Adresse einer Seite, Ziel der Links unter **Im Wiki erwähnt** |
| `POST <WIKI_API_URL>/api/integrations/pinak/pages` | Titel von Seiten für die Person, deren Schlüssel mitgeschickt wird; nur Seiten, die sie öffnen darf |

Die Aufrufe des Wikis an Pinak beschreibt [API: Verbundene Apps](06-api.md).

## Wenn etwas nicht klappt

| Beobachtung | Ursache und Abhilfe |
|---|---|
| Pinak zeigt „Verbindung nicht möglich“ | `WIKI_URL` passt nicht zur Adresse, unter der das Wiki läuft, oder `WIKI_CLIENT_ID` weicht von der ID im Wiki ab |
| Das Wiki meldet nach der Zustimmung einen Fehler, Pinaks Protokoll zeigt „Token-Anfrage mit falschen App-Zugangsdaten“ | Geheimnis in Pinak und im Wiki verschieden |
| Bei einer Person fehlt die Vorschau | Sie sieht die Karte in Pinak nicht, hat sich nicht verbunden, hat getrennt oder ist nicht mehr zugelassen |
| Kein Reiter „Verbundene Apps“ in Pinak | `REVALIDATE_MINUTES` fehlt, siehe Hinweis beim Start |
| Keine Erwähnungen in Pinak | Die Personen, die die Seite bearbeitet haben, sind nur mit dem Recht zum Lesen verbunden oder sehen die Karte nicht: einmal neu verbinden, Seite erneut speichern |
| „Das Wiki ist gerade nicht erreichbar“ im Kartendialog, Protokoll „Wiki für Titel von Seiten nicht erreichbar“ | Pinak erreicht das Wiki unter `WIKI_URL` nicht von Server zu Server: `WIKI_API_URL` setzen |

Pinak schreibt „Wiki verbunden“ und „Verbindung mit dem Wiki getrennt“ ins Protokoll, nie Codes oder Schlüssel.

## Rückweg

Die Werte `WIKI_*` aus der `.env` nehmen und Pinak neu starten. Die Verbindungen und Erwähnungen bleiben in der Datenbank (Tabellen `app_grants`, `card_refs`), gelten aber nicht, solange die Verbindung aus ist. Ganz entfernen lassen sie sich mit `DELETE FROM app_grants; DELETE FROM card_refs;`.

## Weiterlesen

- [Konfiguration: Verbindung mit dem Wiki](konfiguration-ausfuehrlich.md#verbindung-mit-dem-wiki)
- [Mein Konto: Verbundene Apps](../../docs/benutzen/07-konto-und-anbindungen.md)
- [Anmeldung und Sitzungen: Verbundene Apps](04-anmeldung-und-sitzungen.md#verbundene-apps)
