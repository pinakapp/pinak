# Anmeldedienst und Zugänge

> **Für:** Administratoren · **Darum geht es:** Anmeldedienst einrichten (am Beispiel Authentik), Gruppen, Personen zulassen, Zugänge entziehen, verwaiste Projekte

**Auf einen Blick**

- Pinak hat keine eigenen Passwörter: Personen und Gruppen leben im Anmeldedienst.
- Nötig sind ein OpenID-Connect-Provider, eine Anwendung und drei Gruppen (Zugang, Projektleiter, Administratoren).
- Für die laufende Prüfung der Sitzungen braucht der Provider den Scope **`offline_access`**.
- **Nie ändern:** die Kennung `sub` der Personen (in Authentik die Subject mode).
- Administratoren sehen alle Projekte, aber **keine Karteninhalte**.

## Gruppen

| Gruppe (Vorschlag) | Zweck | Einstellung |
|---|---|---|
| `pinak-users` | wer Pinak benutzen darf | `OIDC_REQUIRED_GROUP` |
| `pinak-projektleiter` | wer Projekte anlegen und leiten darf | `OIDC_LEAD_GROUP` |
| `pinak-admins` | wer die Projektstruktur überblickt, ohne Inhalte | `OIDC_ADMIN_GROUP` |

Die Namen sind frei wählbar, müssen aber im Anmeldedienst und in der `.env` übereinstimmen.

## Einrichten in Authentik

Erprobt mit Authentik 2026.8; die Beschriftungen können je nach Version abweichen.

**1. Provider** (*Applications → Providers → Create → OAuth2/OpenID Provider*):

| Feld | Wert |
|---|---|
| Client type | **Confidential** |
| Client ID, Client Secret | kommen in die `.env` |
| Redirect URIs | **Strict**: `https://board.example.com/auth/callback` |
| Scopes | `openid`, `profile`, `email` und **`offline_access`** |
| Subject mode | **Based on the Hashed User ID** (Standard), **nie ändern** |
| Refresh token validity | mindestens so lang wie `SESSION_DAYS` (Standard 7 Tage) |

Das ID-Token muss die Gruppen im Claim `groups` enthalten; Authentik liefert ihn mit dem Scope `profile`.

**2. Anwendung** (*Applications → Applications → Create*) mit dem Provider anlegen. Der Slug steckt in `OIDC_ISSUER=https://auth.example.com/application/o/<Slug>/`. Unter **Policy / Group / User Bindings** die Gruppe `pinak-users` binden.

**3. Gruppen** anlegen (ohne „Is superuser“) und **zuerst das eigene Konto** eintragen, sonst sperrt man sich aus.

**4. Pinak anbinden:**

```ini
OIDC_ISSUER=https://auth.example.com/application/o/pinak/
OIDC_CLIENT_ID=<Client ID>
OIDC_CLIENT_SECRET=<Client Secret>
OIDC_REQUIRED_GROUP=pinak-users
OIDC_LEAD_GROUP=pinak-projektleiter
OIDC_ADMIN_GROUP=pinak-admins
REVALIDATE_MINUTES=720
```

Container neu anlegen (`docker compose up -d`), dann ab- und wieder anmelden. Mehrfaktor-Anmeldung im Anmeldedienst einschalten; Pinak kennt keinen zweiten Faktor.

## Andere Anmeldedienste

Pinak spricht Standard-OpenID-Connect. Der Anbieter braucht:

- Authorization Code mit PKCE (S256) und Discovery (`/.well-known/openid-configuration`),
- die Claims `sub` (fest), `name` oder `preferred_username`, `email` mit `email_verified` und `groups` (Liste der Gruppennamen),
- den Scope `offline_access` mit Refresh-Token; gesperrte Konten lehnt er beim Refresh mit `invalid_grant` ab,
- `groups` auch im erneuerten ID-Token oder im UserInfo-Endpunkt.

## Personen zulassen

1. Konto im Anmeldedienst anlegen und in `pinak-users` aufnehmen.
2. Die Person meldet sich einmal bei Pinak an.
3. Die Projektleitung nimmt sie in die passenden Boards auf.

Wer Projekte leiten soll, kommt zusätzlich in `pinak-projektleiter`. Neue Gruppen wirken nach der nächsten Anmeldung, mit `REVALIDATE_MINUTES` spätestens nach dieser Zeit.

## Zugang entziehen

1. Im Anmeldedienst das Konto sperren oder aus `pinak-users` nehmen. Pinak meldet die Person spätestens nach `REVALIDATE_MINUTES` ab.
2. **Sofort** in Pinak alle Sitzungen beenden und API-Schlüssel sperren:

```bash
scripts/revoke-sessions.sh person@example.com
```

3. Die Projektleitung entfernt die Person aus ihren Projekten.

## Der Dialog „Projekte“ für Administratoren

Administratoren finden **Projekte** im Hauptmenü. Sie sehen alle Projekte mit Personen, Boards, Leitung und Speicher, aber keine Inhalte.

![Der Dialog „Projekte“ für Administratoren](../images/verwaltung.png)

Ein Projekt ohne wirksame Leitung ist **verwaist** (etwa weil die einzige Leitung die Gruppe verloren hat). Dann die Nachfolge in `pinak-projektleiter` aufnehmen, neu anmelden lassen und unter **Projekte** beim Projekt **Leitung ernennen** wählen.

## Weiterlesen

- [Konfiguration](03-konfiguration.md#anmeldung-und-sitzungen)
- [Sicherheit und Datenschutz](06-sicherheit-und-datenschutz.md)
- [Wer darf was](../rechte.md)
