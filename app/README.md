# Handy-App „Rechnungen“ (Lexware Office)

Web-App für den Home-Bildschirm (iPhone & Android). Sie liest die Abrechnung aus
Tennisbase Coach (CSV), macht daraus **eine Rechnung pro Empfänger** und legt sie in
Lexware Office als **Entwurf** an. Außerdem: Rechnungen suchen und als PDF laden sowie
ZIP-Export aller Belege eines Zeitraums für die Steuerkanzlei.

```
Handy (App)  ──Passwort──▶  Netlify-Funktion (/api)  ──API-Schlüssel──▶  Lexware Office
```
Der Lexware-Schlüssel liegt nur auf dem Server, nie auf dem Handy.

## Welche Dateien gehen?

PDF (mit Text, kein Foto/Scan), Excel (.xlsx/.xls/.ods), Word (.docx) und CSV. Die App erkennt
Kopfzeilen wie *Datum / von / bis / Std / Name / Betrag* – oder ohne Kopfzeile anhand des Inhalts:

- Datum steht nur in der ersten Zeile eines Tages → wird für die folgenden Zeilen übernommen (auch über Seitenumbrüche).
- Uhrzeiten „10.00 / 11.00“, „10:00-11:00“, „15:00 - 16:00 Uhr“ → Dauer wird berechnet.
- Mehrere Spieler: „Clara,Nicolas,Jonathan Gostian“, „Lisa u.Fabian Maierhofer“, „Paul Gruber,Maria Moroiu“.
- **Ohne Beträge** (z. B. Trainer-Stundenlisten) rechnet die App mit der Preisliste nach Kategorie
  A/B/C und Gruppengröße (Preis pro Person je 60 Min., brutto – Werte aus den Lexware-Artikeln).
  Kategorie und Preise sind beim Import und unter Einstellungen änderbar.
- Optionaler Zusatz auf jeder Position, z. B. „Trainer: Christoph Meister“.

## So funktioniert der Import

1. Tennisbase-Export (CSV) in der App auswählen. Vorspann und „Gesamt“-Zeile werden erkannt,
   die Summe wird gegen „Gesamt“ geprüft.
2. Pro Name entsteht eine Rechnung, jede Trainingseinheit ist eine Position
   („Einzeltraining am 27.11.2026 (60 Min.)“, Notiz wie „+ Halle 15€“ als Beschreibung).
   Maßgeblich ist die Spalte **Betrag**.
3. Name antippen → **Lexware-Kontakt zuordnen**. Mehrere Namen mit demselben Kontakt
   (z. B. Geschwister, „Leo“/„Leonardo“) landen auf **einer** Rechnung. Die Zuordnung wird
   gespeichert und beim nächsten Import automatisch verwendet.
   Ohne Zuordnung wird der Name aus der Liste als neue Adresse eingetragen.
4. „Entwürfe anlegen“ → in Lexware unter Rechnungen → Entwürfe prüfen und finalisieren.

## Einrichtung auf Netlify (einmalig)

1. Netlify-Site mit diesem GitHub-Repository verbinden (die `netlify.toml` im Hauptordner
   ist schon fertig, es muss nichts eingestellt werden).
2. In Netlify unter **Site configuration → Environment variables** eintragen:

   | Variable | Wert |
   |---|---|
   | `LEXWARE_API_KEY` | Schlüssel aus Lexware Office → Einstellungen → Erweiterungen → Public API |
   | `APP_PASSWORD` | ein langes, eigenes Passwort für die App |
   | `APP_SECRET` | optional: zufällige Zeichenkette; ändern meldet alle Geräte ab |

3. Neu deployen. Die Adresse der Site (z. B. `https://xyz.netlify.app`) auf dem Handy öffnen.

## Auf den Home-Bildschirm legen

- **iPhone (Safari):** Teilen-Symbol → „Zum Home-Bildschirm“.
- **Android (Chrome):** Menü ⋮ → „App installieren“ bzw. „Zum Startbildschirm hinzufügen“.

Danach startet die App wie eine normale App im Vollbild. Die Anmeldung bleibt 30 Tage gültig.

## Einstellungen in der App

- **Umsatzsteuer:** Beträge sind Brutto (Standard), Netto, oder Kleinunternehmer (§ 19 UStG).
- Titel, Einleitungs- und Schlusstext der Rechnung.
- Liste der gespeicherten Namenszuordnungen.

## Entwicklung

```bash
cd app && npm install
npm test                                  # Tests
APP_PASSWORD=test npm run dev             # Vorschau mit nachgebauter Lexware-API: http://localhost:8888
```
