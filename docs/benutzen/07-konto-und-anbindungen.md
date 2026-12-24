# Mein Konto und Anbindungen

> **Für:** alle, die Pinak benutzen · **Darum geht es:** Profil, Farbschema und Sprache, Kalender-Abo, API-Schlüssel und KI-Assistenten (MCP), Abmelden

**Auf einen Blick**

- **Mein Konto** öffnet sich über den eigenen Namen im Hauptmenü.
- Name, E-Mail-Adresse und Foto kommen aus dem Anmeldedienst.
- Ein **Kalender-Abo** bringt Fälligkeiten in den Kalender von Handy oder Computer.
- Ein **API-Schlüssel** lässt ein Programm oder einen KI-Assistenten im eigenen Namen auf ein Projekt zugreifen.

## Profil

![Mein Konto, Reiter Profil](../images/konto-profil.png)

- **Farbschema:** System, Hell oder Dunkel (für dieses Gerät).
- **Sprache:** Deutsch, English oder Automatisch (für alle eigenen Geräte).
- Name, E-Mail-Adresse und Foto lassen sich nur im Anmeldedienst ändern.

![Ein Board im Dunkelmodus](../images/board-dunkel.png)

## Kalender-Abo

Ein Abo ist eine **geheime Adresse**, die eine Kalender-App regelmäßig abruft. Wer sie kennt, sieht diese Termine; deshalb nicht weitergeben. Das Abo schaltet der Betreiber ein.

![Mein Konto, Reiter Kalender-Abo](../images/konto-kalender.png)

1. **Mein Konto → Kalender-Abo** öffnen.
2. Namen, Projekte oder Board, **Nur mir zugeordnete** oder alle Karten und die Gültigkeit wählen.
3. **Abo erstellen** wählen. Pinak zeigt die Adresse nur dieses eine Mal.
4. Im Kalender abonnieren: iPhone und Mac mit **Im Kalender öffnen**; Google Kalender, Outlook und Thunderbird über „Kalender per URL hinzufügen“.

Im Kalender stehen die offenen Karten mit Fälligkeit, mit Board, Liste und Link zur Karte, aber ohne Beschreibung. **Neue Adresse** oder **Widerrufen** macht die alte Adresse sofort ungültig.

## API-Schlüssel

![Mein Konto, Reiter API-Schlüssel](../images/konto-schluessel.png)

1. **Mein Konto → API-Schlüssel** öffnen.
2. Namen, **Projekt** und Gültigkeit wählen (Standard 90 Tage). Nur bei Bedarf **Karten löschen erlauben**.
3. **Schlüssel erstellen** und den Schlüssel sofort kopieren; er erscheint nur einmal.

Das Programm schickt ihn im Header `Authorization: Bearer pk_…` mit. Ein Schlüssel handelt als die eigene Person, sieht nie mehr als sie und hat höchstens die Rechte eines Bearbeiters: Karten lesen, anlegen, ändern, verschieben, kommentieren, Anhänge hochladen. Boards, Listen, Mitglieder und Zeiten ändert er nicht. Seine Änderungen stehen im Verlauf mit dem Namen des Schlüssels.

Ein Schlüssel gilt nur, solange die Person zu Pinak gehört. Deshalb **mindestens alle paar Wochen einmal in Pinak anmelden**, sonst sperrt Pinak die Schlüssel bis zur nächsten Anmeldung. **Widerrufen** beendet einen Schlüssel sofort.

Für die dauerhafte Anbindung anderer Systeme gibt es die [Schnittstelle v1](../entwickeln/02-schnittstelle-v1.md).

## KI-Assistenten (MCP)

Pinak spricht das **Model Context Protocol (MCP)**. Ein KI-Assistent braucht dafür die Adresse `https://<Adresse von Pinak>/mcp` und den Header `Authorization: Bearer pk_…`. Viele Assistenten lesen das aus einer Konfigurationsdatei, meist in dieser Form:

```json
{
  "mcpServers": {
    "pinak": {
      "type": "http",
      "url": "https://<Adresse von Pinak>/mcp",
      "headers": { "Authorization": "Bearer pk_…" }
    }
  }
}
```

Der Assistent kann Boards lesen, Karten suchen, anlegen und ändern, Checklisten, Labels, Personen und Kommentare pflegen und Anhänge hochladen, mit genau den Rechten seines Schlüssels. Ändert jemand gleichzeitig dieselbe Karte, bekommt er einen Konflikt gemeldet und überschreibt nichts.

## Abmelden

**Hauptmenü → Abmelden** beendet die Sitzung und löscht die gespeicherten Daten auf dem Gerät. Beim Anmeldedienst bleibt man meist angemeldet; auf fremden Geräten dort ebenfalls abmelden.

## Weiterlesen

- [Zusammenarbeiten](06-zusammenarbeiten.md): Benachrichtigungen und Push
- [Wer darf was](../rechte.md)
