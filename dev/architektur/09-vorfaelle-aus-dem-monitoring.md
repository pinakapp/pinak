# Vorfälle aus dem Monitoring

> **Für:** Administratoren und Projektleitung · **Darum geht es:** ein Monitoring so anbinden, dass ein Ausfall eine Karte anlegt und die Entwarnung auf derselben Karte landet, am Beispiel Uptime Kuma

**Auf einen Blick**

- Ein Monitoring meldet Ausfälle über die [Schnittstelle v1](07-schnittstelle-v1.md#vorfälle-melden); Pinak legt dafür eine Karte an.
- Derselbe Ausfall erneut gemeldet ergibt keine zweite Karte, sondern einen Zähler im Kommentar.
- Die Entwarnung schreibt „Behoben“ auf dieselbe Karte und hakt sie auf Wunsch ab oder archiviert sie.
- Nötig: `API_V1=true`, eine Anbindung mit Schlüssel und ein Board für die Vorfälle.

## Voraussetzungen

- Der Betreiber hat die Schnittstelle eingeschaltet (`API_V1=true` und `REVALIDATE_MINUTES`, siehe [Konfiguration](konfiguration-ausfuehrlich.md#schalter-für-funktionen)).
- Es gibt ein Board für die Vorfälle mit mindestens einer Liste, die keine Endliste ist. Mit einer Endliste lassen sich behobene Vorfälle dorthin schieben.
- Das Monitoring kann einen Webhook mit eigenem JSON-Inhalt und eigenem Header schicken, zum Beispiel Uptime Kuma, Zabbix oder Checkmk. Werkzeuge mit festem Format wie Prometheus Alertmanager brauchen eine Übersetzung dazwischen (zum Beispiel n8n, Node-RED oder ein kleines Skript).

## Anbindung anlegen

Das erledigt die Projektleitung:

1. **Projekt verwalten → Anbindungen** öffnen.
2. Eine Anbindung „Monitoring“ anlegen und das Vorfall-Board als **Bearbeiter** anhaken.
3. Einen Schlüssel erzeugen und gleich kopieren; er erscheint nur einmal.
4. Die Kennung des Boards notieren; sie steht in der Adresse des Boards (`/b/<Kennung>`).

Mehr dazu: [Reiter „Anbindungen“](../../docs/projekt-leiten/01-projekt-leiten.md).

## Beispiel: Uptime Kuma

Die Angaben gelten für Uptime Kuma ab Version 1.23 (Vorlagen in Liquid). Die Namen der Platzhalter stehen in der Hilfe neben dem Feld.

1. In Uptime Kuma unter **Einstellungen → Benachrichtigungen** eine Benachrichtigung vom Typ **Webhook** anlegen.
2. Als **Post URL** `https://board.example.com/api/v1/boards/<Kennung des Boards>/events` eintragen.
3. **Request Body** auf **Custom Body** stellen und eintragen:

   ```json
   {
     "key": "kuma-{{ monitorJSON.id }}",
     "status": "{% if heartbeatJSON.status == 1 %}resolved{% else %}open{% endif %}",
     "title": "{{ monitorJSON.name }} nicht erreichbar",
     "text": "{{ msg }}",
     "textFormat": "text",
     "onResolve": "done"
   }
   ```

4. **Additional Headers** einschalten: `{ "Authorization": "Bearer <Schlüssel der Anbindung>" }`
5. Die Benachrichtigung bei den gewünschten Monitoren einschalten und speichern.

| Feld | Wirkung |
|---|---|
| `key` | macht aus jedem Monitor einen eigenen Vorfall |
| `onResolve` | `done` hakt die Karte ab, `archive` archiviert sie, `comment` lässt sie offen (zum Nacharbeiten) |

Der nächste Ausfall legt in jedem Fall eine neue Karte an. Der Knopf **Test** in Uptime Kuma schickt eine Meldung ohne Monitor; sie legt eine Karte „kuma-“ an, die sich danach löschen lässt.

## Prüfen

1. Den Schlüssel testen:

   ```bash
   curl -H "Authorization: Bearer <Schlüssel>" https://board.example.com/api/v1/me
   ```

   Die Antwort nennt die Anbindung mit `"service": true`.
2. Einen Monitor kurz ausfallen lassen: Im Board erscheint eine Karte mit der Zeile „Kennung von außen: kuma-…“.
3. Nach der Entwarnung steht „Behoben“ als Kommentar an der Karte.

| Antwort | Bedeutung |
|---|---|
| `401` | Schlüssel ungültig: abgelaufen, widerrufen oder falsch kopiert |
| `404` | der Anbindung fehlt das Board, oder sie ist dort nur Betrachter; oder `API_V1` ist aus |

Alle Fehlercodes beschreibt die [Schnittstelle v1](07-schnittstelle-v1.md#format).

## Weiterlesen

- [Schnittstelle v1: Vorfälle melden](07-schnittstelle-v1.md#vorfälle-melden)
- [Reiter „Anbindungen“](../../docs/projekt-leiten/01-projekt-leiten.md)
- [Überwachung und Wartung](../../docs/betreiben/05-betrieb-und-fehlersuche.md): Pinak selbst überwachen
