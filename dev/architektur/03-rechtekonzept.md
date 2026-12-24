# Rechtekonzept

> **Für:** Entwickler · **Darum geht es:** wie der Server die Rechte berechnet (`board_level`), Besonderheiten, Sichtbarkeit von Personen, Antwortcodes, Schlüssel, Tests

**Auf einen Blick**

- Drei Ebenen: Gruppen im Anmeldedienst, Leitung im Projekt, Rolle im Board.
- Die SQL-Funktion `board_level(board, person)` liefert die Stufe 0 bis 3 (keiner, Betrachter, Bearbeiter, Projektleitung); jede Route prüft über sie.
- Alle Entscheidungen trifft der Server, die Oberfläche blendet nur aus.
- Ohne Zugriff antwortet der Server mit `404`, mit zu niedriger Stufe mit `403` oder `404`.
- API-Schlüssel: höchstens Stufe 2, nur ihr Projekt, nur Routen aus einer festen Liste.

## Die drei Ebenen

```mermaid
flowchart TB
  subgraph Plattform["Plattform: Gruppen im Anmeldedienst"]
    U["Benutzer<br/>Gruppe pinak-users"]
    PL["Projektleiter<br/>Gruppe pinak-projektleiter"]
    AD["Administrator<br/>Gruppe pinak-admins"]
  end
  subgraph Projekt["Projekt"]
    PLead["Projektleitung"]
  end
  subgraph Board["Board: Rolle im Board"]
    E["Bearbeiter"]
    V["Betrachter"]
  end
  U -- "von der Projektleitung<br/>aufgenommen" --> E & V
  PL -- "darf Projekte anlegen,<br/>Leitung wirkt nur mit dieser Gruppe" --> PLead
  PLead -- "Stufe 3 in allen<br/>Boards des Projekts" --> Board
  AD -. "nur Struktur, keine Karteninhalte;<br/>rettet verwaiste Projekte" .-> Projekt
```

| Ebene | Wer legt sie fest | Rollen |
|---|---|---|
| **Plattform** | Der Anmeldedienst (Gruppen im Token) | Benutzer (optional über `OIDC_REQUIRED_GROUP`), Projektleiter, Administrator |
| **Projekt** | Die Projektleitung, bei verwaisten Projekten der Administrator | Leitung (`project_members.role = 'lead'`) |
| **Board** | Die Projektleitung | Bearbeiter, Betrachter (`members.role`) |

Eine Mitgliedschaft im Projekt gibt es nicht: Zum Projekt gehört, wer einen Eintrag in einem seiner Boards hat oder es leitet (View `project_people`). Die Gruppen kommen aus dem Claim `groups` des ID-Tokens und werden bei jeder Anmeldung und bei jeder Sitzungsprüfung gelesen (siehe [Anmeldung und Sitzungen](04-anmeldung-und-sitzungen.md)). Die Namen der Gruppen sind einstellbar (`OIDC_LEAD_GROUP`, `OIDC_ADMIN_GROUP`, `OIDC_REQUIRED_GROUP`).

## Wie die Zugriffsstufe entsteht

Für jedes Board berechnet die Datenbankfunktion `board_level` eine Stufe von 0 bis 3. Jede Route, die ein Board, eine Liste, eine Karte oder einen Anhang berührt, fragt zuerst nach dem zugehörigen Board und dann nach dieser Stufe.

```mermaid
flowchart TD
  S(["Anfrage von Person U zu Board B"]) --> A{"Gehört B zu einem Projekt?"}
  A -- nein --> N0["Stufe 0: kein Zugriff"]
  A -- ja --> B{"Leitet U dieses Projekt?<br/>Projektrolle lead UND Gruppe der Projektleiter"}
  B -- ja --> L3["Stufe 3: Projektleitung"]
  B -- nein --> C{"Hat U einen Eintrag im Board?"}
  C -- nein --> N0
  C -- ja --> D{"Rolle im Board"}
  D -- "editor" --> L2["Stufe 2: Bearbeiter"]
  D -- "viewer" --> L1["Stufe 1: Betrachter"]
```

Daraus folgt:

- **Ein Eintrag im Board genügt.** Er macht die Person zugleich zum Teil des Projekts. Wer aus dem Projekt genommen wird, verliert alle Board-Einträge des Projekts.
- **Die Projektleitung braucht keinen Board-Eintrag.** Sie ist in allen Boards ihres Projekts auf Stufe 3, steht in der Personenliste des Boards mit der Rolle `lead` und lässt sich Karten zuordnen. Ein eigener Eintrag ist nicht möglich (409 `is-lead`).
- **Die Leitung hängt an der Gruppe.** Verliert eine Person die Gruppe der Projektleiter, „ruht“ ihre Leitung: Sie hat nur noch die Stufe aus ihren eigenen Board-Einträgen (ohne Eintrag: keinen Zugriff).
- **Administratoren sehen keine Inhalte.** Die Gruppe der Administratoren gibt keinen Zugriff auf Boards, Karten, Anhänge oder Zeiten.

## Rechte im Board

Was jede Stufe darf, steht in [Wer darf was](../../docs/rechte.md). Stufe 1 ist Betrachter, 2 Bearbeiter, 3 Projektleitung. Bearbeiter arbeiten mit Karten; die Struktur des Boards (Listen, Labels, Aussehen, Schloss, Personen, Board löschen) verlangt Stufe 3. Ein Betrachter oder Bearbeiter bekommt dort **403** „Nur die Projektleitung darf das“, wer das Board nicht sieht, **404**.

Besonderheiten:

- **Gesperrte Listen** betreffen nur die Listen: Sie lassen sich nicht anlegen, umbenennen, verschieben oder löschen, auch nicht von der Projektleitung. Der Name des Boards bleibt änderbar, Karten bleiben frei beweglich.
- **Zuordnung zu Karten** ist für alle mit Stufe ≥ 1 im Board möglich, also auch für die Projektleitung, nicht aber für eine ruhende Leitung ohne Eintrag.
- **Zeiten:** Jede Person sieht nur ihre eigenen Zeiten, die Projektleitung (Stufe 3) alle. Der Server filtert in `GET /api/boards/:id` (`timeSec`, `running`), `GET /api/cards/:id`, `/details` und im Papierkorb (`timeOf(level, req)`); Schlüssel wirken höchstens als Bearbeiter und sehen deshalb nur die Zeiten ihrer Person. Eine Person hat höchstens einen laufenden Timer. Die Projektleitung darf Zeiten anderer korrigieren, weil sonst vergessene Timer nicht behebbar wären. Ändert oder trägt sie für eine andere Person ein, setzt der Server `time_entries.edited_by` und `edited_at`; ändert die Person den Eintrag danach selbst, leert er beide. Löschen hinterlässt keinen Vermerk.
- **Papierkorb:** Löschen ist für Bearbeiter nicht endgültig. Die Karte bekommt `deleted_at` und ist danach für alle Routen außer denen des Papierkorbs nicht vorhanden (`404`); die zentralen Abfragen (`Q.card`, `boardOfCard`, `boardOfList` …) filtern das. Wiederherstellen dürfen Bearbeiter, endgültig löschen und leeren nur die Projektleitung, damit ein Bearbeiter nichts ohne Rückweg entfernen kann. API-Schlüssel kommen an den Papierkorb nicht heran.
- **Archiv:** Archivierte Karten sind nur lesbar. Die Lookups einer Karte (`Q.card`, `Q.chk`, `Q.item`, `Q.att`, `COMMENT`, Zeiteinträge) liefern `arch`; `guard` antwortet beim Ändern (Stufe 2) mit `409 {code: 'archived'}`, erst nach der Rechteprüfung. Ausgenommen sind nur Archivieren, Löschen (in den Papierkorb), das Vorschaubild eines Anhangs und Timer stoppen; neue Karten-Routen sind damit automatisch geschützt. Archivieren und Zurückholen dürfen Bearbeiter, auch per API-Schlüssel ohne Löschfreigabe (es ist umkehrbar). Alle Karten einer Liste archivieren und diese Aktion zurücknehmen darf nur die Projektleitung: Was eine ganze Liste betrifft, bleibt bei ihr (unabhängig vom Schloss der Listen). Ansehen dürfen alle ab Betrachter.
- **Entfernen aus dem Board** (auch selbst verlassen) hebt die Zuordnungen der Person zu Karten dieses Boards auf und beendet einen laufenden Timer dort, sofern sie das Board danach nicht mehr sieht (`dropLeftovers`).

## Rechte im Projekt

Die Tabelle steht in [Wer darf was](../../docs/rechte.md).

Besonderheiten:

- **Mindestens eine wirksame Leitung.** Die letzte Leitung mit Gruppe lässt sich weder entziehen noch kann sie abgeben (400). Ruhende Leitungen zählen nicht und lassen sich immer entfernen. Die Prüfung läuft unter einer Sperre der Projektzeile (`lockProject`).
- **Leitung ernennen** darf die Projektleitung, und zwar nur Personen mit der Gruppe der Projektleiter (sonst 409 `not-lead-group`). Ein **Administrator** darf das nur, solange das Projekt **verwaist** ist (keine wirksame Leitung); auch er nur mit Personen aus der Gruppe, sich selbst also nur, wenn er selbst darin ist. Dann ist er Projektleitung und sieht die Inhalte. Ruhende Leitungen räumt danach die neue Leitung auf, nicht der Administrator.
- **Projekt umbenennen und löschen** darf nur die Projektleitung, nicht der Administrator. Löschen geht erst ohne Boards (409); das schützt vor dem versehentlichen Löschen vieler Boards auf einmal.
- **Aus dem Projekt nehmen** (`DELETE /api/projects/:id/people/:uid`) entfernt die Person aus allen Boards des Projekts. Karten und Zeiten bleiben erhalten, Zuordnungen zu Karten werden aufgehoben und laufende Timer in diesen Boards beendet. Jede Person darf das für sich selbst.
- **Leitung entziehen oder abgeben** räumt ebenso auf: Zuordnungen und Timer in Boards, die die Person danach nicht mehr sieht, enden.

## Wer sieht welche Personen?

| Wer | Sieht |
|---|---|
| Alle | Die Personen der Boards, in denen sie selbst sind (einschließlich der Projektleitung), und die Namen der Leitungen ihrer Projekte |
| Projektleitung und Administratoren | Im Projekt alle Personen mit ihren Boards und Rollen (`people`) |
| Projektleitung | Beim Aufnehmen ins Board alle Personen, die sich schon einmal angemeldet haben (Name und E-Mail); beim Ernennen alle Personen der Gruppe der Projektleiter |
| Administratoren bei verwaisten Projekten | Beim Ernennen alle Personen der Gruppe der Projektleiter |

Die vollständige Nutzerliste sieht also nur, wer Projekte leitet. Die E-Mail-Adresse wird nur gespeichert, wenn der Anmeldedienst sie als bestätigt meldet.

## Antworten des Servers bei fehlendem Recht

- Fehlt jeder Zugriff, antwortet der Server mit **404 „nicht gefunden“**, damit die Existenz eines Boards oder einer Karte nicht verraten wird.
- Hat die Person Zugriff, aber eine zu niedrige Stufe für die Aktion, kommt je nach Route **403** (Code `lead-only`, „Das kann nur die Projektleitung.“) oder ebenfalls 404.
- Ohne gültige Anmeldung antwortet jede Route unter `/api` mit **401**. Anfragen, die ändern (alles außer GET, HEAD, OPTIONS), brauchen zusätzlich den Header `x-requested-with: pinak`, sonst **403** (Schutz vor Cross-Site-Anfragen).

## Rechte eines API-Schlüssels

Ein [API-Schlüssel](04-anmeldung-und-sitzungen.md#api-schlüssel) handelt als die Person, der er gehört, aber enger:

- **Stufe:** `can()` und `levelOf()` bekommen die Anfrage (nicht nur die Person). Für einen Schlüssel gilt `min(board_level, 2)` und **0 außerhalb des Projekts des Schlüssels**. Ein Schlüssel hat also nie mehr als Bearbeiter, auch nicht für die Projektleitung.
- **Erlaubte Routen:** Im `onRequest`-Hook steht eine feste Liste (Methode und gematchte Route), nur Karten-Routen. Alles andere antwortet mit `403 {"error":"forbidden"}`: Projekte, Personen, Boards, Listen, Labels anlegen oder ändern, Anhänge herunterladen oder löschen (hochladen und „Auf der Karte“ sind erlaubt), Zeiterfassung, Live-Verbindung und die Schlüsselverwaltung selbst. Neue Routen sind für Schlüssel deshalb standardmäßig gesperrt. `DELETE /api/cards/:id` ist nur mit dem Recht „Karten löschen“ des Schlüssels erlaubt.
- **Anlegen:** Ein Schlüssel lässt sich nur für ein Projekt anlegen, das die Person leitet oder in dessen Boards sie ist.
- **Daten:** `GET /api/me` liefert nur Kennung und Name, die Karten- und Board-Details enthalten keinen Hinweis auf eigene Timer außerhalb des Projekts, die Boardliste nur Boards des Projekts.
- **Personen mit anderer Stufe** (zum Beispiel beim Eintragen von Zeiten für andere) prüft `canUser(board, uid, min)` ohne Schlüssel.

## Rechte einer verbundenen App

Ein Zugangsschlüssel des [verbundenen Wikis](04-anmeldung-und-sitzungen.md#verbundene-apps) handelt als die Person, die zugestimmt hat, darf aber nur `GET /api/me` (Kennung und Name) und `GET /api/cards/:id/preview` (ab Betrachter, `guard(…, 1)`). Die Stufe ist die der Person in allen ihren Projekten; schreiben kann die App nichts, weil keine andere Route offen ist.

## Wie das Konzept abgesichert ist

Der Smoketest (`dev/smoke.sh`, Abschnitt „Projekte und Rechte“) ruft jede board-, karten- und projektbezogene Route mit neun verschiedenen Personen auf (Projektleitung, zweite Leitung, Bearbeiter, Betrachter, Person nur in einem anderen Board, Außenstehender, Leitung eines anderen Projekts, Administrator, ruhende Leitung) und prüft, dass genau die erlaubten Personen Erfolg haben. Dazu kommen Abläufe für verwaiste Projekte, die letzte wirksame Leitung, das Abgeben der Leitung und das Aufräumen von Zuordnungen und Timern. Der Test wurde mit einem absichtlich eingebauten Fehler in `board_level` geprüft (Bearbeiter auf Stufe 3); er fand ihn.

## Weiterlesen

- [Wer darf was](../../docs/rechte.md): die Rechte aus Sicht der Benutzer
- [Anmeldung und Sitzungen](04-anmeldung-und-sitzungen.md)
- [Schnittstelle der Oberfläche](06-api.md)
