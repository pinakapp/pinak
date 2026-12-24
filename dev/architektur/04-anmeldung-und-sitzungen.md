# Anmeldung und Sitzungen

> **Für:** Entwickler und Administratoren · **Darum geht es:** Anmeldeablauf, Sitzung und Cookies, CSRF-Schutz, Sitzungsprüfung per Refresh-Token, API-Schlüssel, Abmelden, Entzug

**Auf einen Blick**

- Anmeldung über **OpenID Connect** (Authorization Code mit PKCE, `state`, `nonce`); keine eigenen Passwörter, keine eigene Benutzerverwaltung.
- Sitzung: zufälliges Token im Cookie `__Host-pinak_sid`, in der Datenbank nur als Hash, feste Dauer `SESSION_DAYS`.
- Ändernde Anfragen brauchen den Header `x-requested-with: pinak`.
- Mit `REVALIDATE_MINUTES` prüft Pinak Sitzungen und API-Schlüssel regelmäßig per Refresh-Token: Sitzungen fail-open, Schlüssel fail-closed.
- Nur eine eindeutige Ablehnung (`invalid_grant`) oder ein Gruppenverlust beendet Sitzungen.

## Anmeldung

```mermaid
sequenceDiagram
  autonumber
  actor B as Browser
  participant S as Pinak-Server
  participant I as Anmeldedienst
  B->>S: GET /auth/login
  S->>S: PKCE-Verifier, state und nonce erzeugen
  S-->>B: Weiterleitung zum Anmeldedienst<br/>und Cookie __Host-pinak_oidc_… mit Signatur, 10 Minuten
  B->>I: Anmeldung (Passwort, eventuell zweiter Faktor)
  I-->>B: Weiterleitung auf /auth/callback mit code und state
  B->>S: GET /auth/callback?code=...&state=...
  S->>S: Cookie dieser Anmeldung finden und Signatur prüfen
  S->>I: Code gegen Token tauschen, mit PKCE-Verifier
  I-->>S: ID-Token und Refresh-Token
  S->>S: ID-Token prüfen (Signatur, Aussteller, Zielgruppe, Ablauf, nonce, sub)
  S->>S: Gruppen prüfen (OIDC_REQUIRED_GROUP), Gruppen für Leitung und Administration lesen
  S->>S: Person anlegen oder aktualisieren, Sitzung in der Datenbank speichern
  S-->>B: Cookie __Host-pinak_sid (SESSION_DAYS, Standard 7 Tage) und Weiterleitung auf Board oder Startseite
```

Der Server lehnt die Anmeldung mit einer deutschen Fehlerseite ab (HTTP 400), wenn

- das Cookie dieser Anmeldung fehlt, abgelaufen oder manipuliert ist (zum Beispiel nach dem Zurück-Knopf oder nach mehr als 10 Minuten),
- `state`, `nonce`, Aussteller (`iss`), Zielgruppe (`aud`) oder Ablauf (`exp`) nicht stimmen,
- die Kennung `sub` leer oder länger als 255 Zeichen ist,
- der Rückkehr-Link ein zweites Mal verwendet wird.

Ist `OIDC_REQUIRED_GROUP` gesetzt und die Person nicht in der Gruppe (oder fehlt der Claim `groups`), zeigt der Server „Kein Zugang“ (HTTP 403). Es entsteht dann kein Konto und keine Sitzung.

Der Rücksprung nach der Anmeldung (`/auth/login?next=…`) ist auf Board-Links der Form `/b/<UUID>` (auch mit `?karte=<UUID>`) und die Seite zum Teilen `/teilen` beschränkt, andere Adressen werden ignoriert (kein offener Weiterleitungs-Angriff).

### Was Pinak aus dem Token übernimmt

| Angabe | Verwendung |
|---|---|
| `sub` | Dauerhafte Kennung der Person. Ändert sich `sub` (zum Beispiel durch Umstellen der Subject-Mode in Authentik), entsteht ein neues Konto ohne die bisherigen Boards. |
| `name`, sonst `preferred_username`, `email`, `sub` | Anzeigename (höchstens 100 Zeichen) |
| `email` und `email_verified` | Die Adresse wird nur gespeichert, wenn sie nicht ausdrücklich als unbestätigt gemeldet ist. Ohne Adresse lässt sich die Person nicht per E-Mail einladen. |
| `groups` | Gruppen der Zugangsprüfung, der Projektleiter und der Administratoren |

## Die Sitzung

| Eigenschaft | Wert |
|---|---|
| Cookie | `__Host-pinak_sid` hinter HTTPS (im Entwicklungsstack ohne HTTPS `pinak_sid`) |
| Cookie-Attribute | `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, ohne `Domain` |
| Inhalt | Ein zufälliges Token mit 256 Bit. Die Datenbank speichert nur dessen SHA-256-Hash. |
| Dauer | `SESSION_DAYS` (Standard 7, 1–90) Tage fest ab der Anmeldung, gleich für den Ablauf in der Datenbank (`sessions.expires_at`) und das Cookie (`Max-Age`); keine Verlängerung durch Benutzung. Eine geänderte Einstellung gilt nur für neue Anmeldungen. |
| Mehrere Geräte | Jedes Gerät hat eine eigene Sitzung |
| Aufräumen | Abgelaufene Sitzungen werden bei jeder Anmeldung gelöscht |

Das Präfix `__Host-` sorgt dafür, dass der Browser das Cookie nur mit `Secure` und `Path=/` und ohne `Domain` annimmt. Dadurch kann keine andere Subdomain der gleichen Domain das Cookie setzen oder überschreiben. Dasselbe gilt für das kurzlebige Anmelde-Cookie `__Host-pinak_oidc_…`; es trägt pro Anmeldung einen eigenen Namen, damit zwei gleichzeitig begonnene Anmeldungen (zwei Tabs) sich nicht stören.

### Schutz vor Cross-Site-Anfragen

Alle Anfragen unter `/api`, die etwas ändern, brauchen den Header `x-requested-with: pinak`. Ein fremder Server kann diesen Header in einem Browser nicht setzen. Zusätzlich gilt `SameSite=Lax` für das Cookie.

## Sitzungsprüfung beim Anmeldedienst (optional)

Ohne weitere Maßnahmen gilt eine Sitzung bis zu ihrem Ablauf (`SESSION_DAYS`, Standard 7 Tage), auch wenn die Person in dieser Zeit im Anmeldedienst gesperrt wird. Mit der Einstellung `REVALIDATE_MINUTES` (Standard: aus) fragt Pinak regelmäßig nach, ob die Person noch zugelassen ist:

```mermaid
flowchart TD
  R["Anfrage mit Sitzungs-Cookie"] --> V{"Sitzung vorhanden<br/>und nicht abgelaufen?"}
  V -- nein --> U["401 nicht angemeldet"]
  V -- ja --> P{"Prüfung aktiv, Refresh-Token vorhanden<br/>und Prüfung fällig?"}
  P -- nein --> OK["Anfrage wird bearbeitet"]
  P -- ja --> G["Refresh-Token der Person einlösen<br/>(eine Prüfung je Person, auch für ihre Schlüssel)<br/>Wartezeit höchstens 3 Sekunden"]
  G --> Q{"Antwort"}
  Q -- "abgelehnt: invalid_grant" --> D["alle Sitzungen der Person löschen,<br/>ihre Schlüssel sperren, Leitung und<br/>Administration ruhen lassen, dann 401"]
  Q -- "Netzfehler, Zeitüberschreitung, 5xx" --> F["Sitzung bleibt gültig,<br/>nächster Versuch nach 1 Minute,<br/>Warnung im Protokoll"]
  F --> OK
  Q -- "Erfolg" --> N["neues Refresh-Token sofort speichern (Rotation);<br/>Gruppen aus dem neuen ID-Token, sonst aus UserInfo"]
  N --> H{"OIDC_REQUIRED_GROUP gesetzt und<br/>Person nicht mehr in der Gruppe?"}
  H -- ja --> D
  H -- nein --> M["Gruppen für Leitung und Administration<br/>aktualisieren, Prüfzeit aller Sitzungen<br/>und Frist der Schlüssel erneuern"]
  M --> OK
```

Wichtige Eigenschaften:

- **Fail-open.** Eine Störung des Anmeldedienstes meldet niemanden ab. Die Sitzung gilt weiter, bis die Prüfung wieder klappt.
- **Nur eindeutige Ablehnung beendet die Sitzung.** `invalid_grant` (Konto gesperrt, gelöscht, Token widerrufen oder abgelaufen) beendet die Sitzungen der Person. Alle anderen Fehler tun es nicht.
- **Eine Sperre entzieht auch die Gruppenrechte.** `can_lead` und `is_admin` stehen danach auf `false`, bis die nächste Anmeldung die Gruppen neu liest. Die Leitungen der Person ruhen also; war sie die einzige Leitung, ist das Projekt verwaist, und ein Administrator kann eine neue ernennen.
- **Leitungen und Administratoren auch ohne eigene Anfrage.** Sonst fiele eine ausgeschiedene Leitung, die Pinak nicht mehr öffnet, nie auf: Ihre Leitung bliebe wirksam, und ihr Projekt würde nie verwaist. Deshalb prüft Pinak 10 Sekunden nach dem Start und danach alle 10 Minuten jede Person mit `can_lead` oder `is_admin`, deren letzte Prüfung länger als `REVALIDATE_MINUTES` zurückliegt, eine nach der anderen. Fehlt die Gruppe, ruht die Leitung; lehnt der Anmeldedienst ab, gilt die Sperre wie oben. Nach drei nicht bestätigten Prüfungen in Folge (Störung des Anmeldedienstes) bricht der Lauf bis zum nächsten ab. Personen ohne gespeichertes Refresh-Token lassen sich so nicht prüfen (siehe [Leitung und Gruppen](../../docs/betreiben/02-anmeldedienst-und-zugaenge.md)).
- **Ein Refresh-Token je Person.** Das Token der letzten Anmeldung liegt in `users.refresh_token`, nicht an der Sitzung. Alle Sitzungen der Person (mehrere Geräte) und ihre API-Schlüssel prüfen damit; je Person läuft höchstens eine Prüfung gleichzeitig, alle Wartenden bekommen dasselbe Ergebnis. Eine erfolgreiche Prüfung gilt für alle Sitzungen und verlängert die Frist der Schlüssel; eine Ablehnung beendet alle Sitzungen und sperrt die Schlüssel. Eine neue Anmeldung ersetzt das Token. Abmelden auf einem Gerät lässt es stehen (Schlüssel arbeiten weiter).
- **Anbieter mit und ohne Rotation.** Schickt der Anbieter beim Einlösen ein neues Refresh-Token, speichert Pinak es sofort, und zwar nur, wenn noch das eingelöste gespeichert ist (eine Anmeldung in der Zwischenzeit gewinnt). Damit funktionieren auch Anbieter, die ein Token nur einmal zulassen. Geht die Antwort genau nach einer Rotation verloren (Netzabbruch), muss sich die Person einmal neu anmelden.
- **Verschlüsselte Ablage.** Das Refresh-Token liegt mit AES-256-GCM verschlüsselt in der Datenbank. Der Schlüssel wird aus `SESSION_SECRET` abgeleitet. Ändert sich `SESSION_SECRET`, sind gespeicherte Tokens nicht mehr lesbar; die Sitzungen bleiben gültig, werden aber nicht mehr geprüft, und die API-Schlüssel sind gesperrt, bis sich die Person neu anmeldet.
- **Der Anmeldedienst muss `offline_access` ausgeben.** Sonst steht im Protokoll „Der Anmeldedienst hat kein Refresh-Token geliefert“, und diese Sitzung wird nicht geprüft.
- **Bestehende Sitzungen** aus der Zeit vor dem Einschalten haben kein Refresh-Token und werden erst nach einer neuen Anmeldung geprüft.
- **Die Gruppenmitgliedschaft wird mitgeprüft.** Authentik prüft beim Einlösen des Refresh-Tokens nur, ob das Konto aktiv ist, nicht die Zugriffsregel der Anwendung. Deshalb liest Pinak die Gruppen aus dem neuen ID-Token und beendet die Sitzungen, wenn die Person nicht mehr in `OIDC_REQUIRED_GROUP` ist. Schickt der Anbieter beim Refresh kein ID-Token oder keinen `groups`-Claim darin, fragt Pinak den UserInfo-Endpunkt. Nennt auch der keine Gruppen, wird die Gruppenprüfung übersprungen (Warnung im Protokoll); Sitzungen bleiben, API-Schlüssel gelten dann als nicht bestätigt.
- **Ein Tab ohne Aktivität** löst die Prüfung erst bei der nächsten Anfrage aus. Die Echtzeit-Verbindung prüft bei jedem Ping (alle 25 Sekunden), ob Sitzung und Mitgliedschaft noch gelten, und schließt sich sonst.

## API-Schlüssel

Ein Schlüssel (`Authorization: Bearer pk_…`, 43 Zeichen nach `pk_`) ersetzt die Sitzung: Der Hook sucht den SHA-256 des Schlüssels in `api_keys` und ignoriert das Cookie; der CSRF-Header entfällt. Der Schlüssel gilt nur, solange er nicht widerrufen oder abgelaufen ist und `users.group_ok_until` in der Zukunft liegt. Schlüssel werden mit **derselben Prüfung und demselben Token der Person** geprüft wie die Sitzungen (siehe oben), nur häufiger und strenger:

- **Anmeldung:** Pinak speichert das Refresh-Token der Anmeldung verschlüsselt in `users.refresh_token`, setzt `group_checked_at` auf jetzt und `group_ok_until` auf jetzt plus `KEY_CHECK_MINUTES` plus `KEY_GRACE_MINUTES`. Das hebt eine Sperre auf. Ohne `REVALIDATE_MINUTES` passiert das nicht, und Schlüssel sind ausgeschaltet.
- **Benutzung:** Ist die letzte Prüfung älter als `KEY_CHECK_MINUTES` oder die Frist abgelaufen, löst die Anfrage einen Refresh-Grant aus (höchstens eine Prüfung je Person gleichzeitig, die Anfrage wartet höchstens 3 Sekunden).
- **Ergebnis:** *bestätigt* (Frist erneuert, ein neues Refresh-Token gespeichert, Gruppen aktualisiert), *abgelehnt* (`invalid_grant`, Person nicht mehr in `OIDC_REQUIRED_GROUP`, Antwort einer anderen Person: Token und Frist gelöscht, alle Sitzungen beendet, Schlüssel gesperrt bis zur nächsten Anmeldung; ein unlesbares Token sperrt nur die Schlüssel) oder *nicht bestätigbar* (Netz, Zeitüberschreitung, 5xx, weder ID-Token noch UserInfo nennen Gruppen: Der Schlüssel gilt bis zum Ende der Frist weiter, danach ist er gesperrt, bis eine Prüfung gelingt). Nächster Versuch nach 1 beziehungsweise 5 Minuten. Das ist **fail-closed** nach der Karenz, anders als bei Sitzungen.
- **Eine Sperre gilt für beides:** Ob die Ablehnung bei einer Sitzung, einem Schlüssel oder der Prüfung der Leitungen auffällt, sie beendet die Sitzungen und sperrt die Schlüssel sofort. `scripts/revoke-sessions.sh` macht dasselbe von Hand.

Die Gültigkeit des gespeicherten Refresh-Tokens (Authentik: „Refresh token validity“, Standard 30 Tage) bestimmt, wie lange sich eine Person nicht anmelden muss.

## Verbundene Apps

Mit `WIKI_URL` (und `REVALIDATE_MINUTES`) ist Pinak ein kleiner OAuth-Anbieter für das Wiki (`server/routes/apps.ts`, Code-Fluss nach RFC 6749 mit vertraulichem Client):

- **Zustimmung:** `GET /oauth/authorize` prüft `client_id` und `redirect_uri` (genau `<WIKI_URL>/api/integrations/oauth/pinak/callback`, sonst Fehlerseite statt Weiterleitung), Scope `cards:read`, optional PKCE mit `S256`. Ohne Sitzung geht es über `/auth/login?next=…` zurück hierher. Das Formular trägt einen HMAC über Sitzung, Anfrage und Ablauf (10 Minuten); `POST /oauth/authorize` prüft ihn und den Header `Origin`. Die Seite hat eine eigene CSP (`form-action 'self' <WIKI_URL>`, `frame-ancestors 'none'`) und `Referrer-Policy: same-origin` (bei `no-referrer` schickt der Browser `Origin: null`).
- **Code:** zufällig, im Arbeitsspeicher, 60 Sekunden, einmalig (ein Prozess, wie die Upload-Links).
- **Schlüssel:** `POST /oauth/token` mit Basic- oder Formular-Anmeldung der App. `authorization_code` legt die Zustimmung in `app_grants` an (eine je Person und App, eine neue ersetzt die alte samt Zugangsschlüsseln) und gibt einen Erneuerungsschlüssel `pr_…` und einen Zugangsschlüssel `pa_…` (1 Stunde, `app_tokens`) aus; `refresh_token` gibt nur einen neuen Zugangsschlüssel aus (höchstens 5 gültige je Zustimmung). Gespeichert werden nur SHA-256-Hashes.
- **Benutzung:** `Authorization: Bearer pa_…` erlaubt nur die Routen in `APP_ROUTES` (`auth.ts`): `GET /api/me` und `GET /api/cards/:id/preview`. Die Person wird wie bei API-Schlüsseln geprüft (`keyChecked`, fail-closed nach `KEY_GRACE_MINUTES`); unbekannt oder abgelaufen = `401` mit `WWW-Authenticate: Bearer error="invalid_token"`, Person nicht bestätigt = `403` (das Wiki verwirft die Verbindung dann nicht). Nie MCP, `/api/v1` oder die übrigen Schlüssel-Routen.
- **Trennen:** `DELETE /api/apps/:id` (nur mit Sitzung) löscht die Zustimmung samt Zugangsschlüsseln; das Wiki bekommt beim nächsten Erneuern `invalid_grant`.
- **Erwähnungen:** Scope `cards:link` (zusätzlich zu `cards:read`, gespeichert in `app_grants.scope`, ältere Zustimmungen nur Lesen) erlaubt `POST /api/apps/refs/:ref`. Mit jedem Zugangsschlüssel darf das Wiki `PUT /api/apps/key` den Schlüssel `dk_…` hinterlegen, den das Wiki für diese Person ausgestellt hat (`app_grants.back_key`, mit `seal` verschlüsselt, eine neue Zustimmung löscht ihn). Damit fragt Pinak `POST <WIKI_API_URL>/api/integrations/pinak/pages` nach Titeln; das Wiki antwortet nur mit Seiten, die die Person öffnen darf, `401` = Schlüssel ungültig, Pinak vergisst ihn. Aufräumen `PUT /oauth/refs/:ref` nur mit der Anmeldung der App (Basic), ohne Person.

## Abmelden

```mermaid
sequenceDiagram
  autonumber
  actor B as Browser
  participant S as Pinak-Server
  participant I as Anmeldedienst
  B->>S: POST /api/logout
  S->>S: Sitzung in der Datenbank löschen
  S-->>B: Cookie löschen, Adresse des Abmelde-Endpunkts
  B->>B: Offline-Cache und Warteschlange leeren
  B->>I: Weiterleitung zum Abmelde-Endpunkt mit id_token_hint
  I-->>B: Seite „von Pinak abgemeldet“
```

Pinak beendet nur die eigene Sitzung. Ob der Anmeldedienst seine eigene Sitzung ebenfalls beendet, entscheidet dessen Konfiguration (bei Authentik der Invalidation-Flow des Providers). Mit der Standardeinstellung bleibt die Sitzung des Anmeldedienstes bestehen: Ein erneutes „Mit SSO anmelden“ klappt ohne Passwort, solange sie läuft.

Beim Abmelden und beim Wechsel zu einer anderen Person auf demselben Gerät wird der lokale Daten-Cache geleert, damit keine fremden Daten sichtbar bleiben.

## Sofortiger Entzug

Eine Person lässt sich auf drei Wegen sperren:

```mermaid
flowchart LR
  A["Konto im Anmeldedienst deaktivieren"] --> A2["wirkt bei der nächsten Sitzungsprüfung<br/>spätestens nach REVALIDATE_MINUTES"]
  B["Gruppe der Zugangsprüfung entziehen<br/>OIDC_REQUIRED_GROUP"] --> A2
  C["scripts/revoke-sessions.sh"] --> C2["wirkt sofort: alle Sitzungen der Person<br/>werden gelöscht, ihre Leitungen ruhen"]
```

Eine neue Anmeldung verhindert der Anmeldedienst, sobald das Konto gesperrt oder die Anwendung für die Person nicht mehr freigegeben ist. Einzelheiten stehen unter [Personen und Zugänge](../../docs/betreiben/02-anmeldedienst-und-zugaenge.md).

## Weiterlesen

- [Anmeldedienst einrichten](../../docs/betreiben/02-anmeldedienst-und-zugaenge.md)
- [Rechtekonzept](03-rechtekonzept.md)
- [Schnittstelle der Oberfläche](06-api.md)
