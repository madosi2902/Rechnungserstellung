# Rechnungs-Automatisierung für Lexware Office

Kleines Tool, das über die offizielle **Lexware Office Public API** auf euren Account zugreift:

1. **CSV-Import → Rechnungsentwürfe:** CSV einlesen, Vorschau prüfen, Rechnungen werden in Lexware als **Entwurf** angelegt (nicht finalisiert, nicht versendet).
2. **Rechnung suchen & herunterladen:** nach Nummer, Kunde oder Zeitraum suchen und das PDF herunterladen.
3. **Steuerkanzlei-Export:** alle Rechnungen eines Zeitraums als ZIP (PDFs + `uebersicht.csv`).

## Einrichtung (einmalig)

1. In Lexware Office: **Einstellungen → Erweiterungen → Public API** → API-Schlüssel erzeugen.
2. Python 3.10+ installieren, dann im Projektordner:
   ```bash
   pip install -r requirements.txt
   cp .env.example .env      # und den API-Schlüssel in .env eintragen
   ```
   Die `.env` niemals weitergeben oder ins Git committen (ist in `.gitignore`).

## Bedienung über die Weboberfläche

```bash
python -m lexware_tool web
```
Dann im Browser http://127.0.0.1:5000 öffnen. Die Oberfläche läuft nur lokal auf dem eigenen Rechner.

## Bedienung über die Kommandozeile

```bash
python -m lexware_tool import rechnungen.csv --pruefen   # nur prüfen, nichts senden
python -m lexware_tool import rechnungen.csv             # Entwürfe in Lexware anlegen
python -m lexware_tool suchen --kunde "Muster" --von 2026-11-01
python -m lexware_tool pdf RE0042 -o downloads
python -m lexware_tool export --von 2026-10-01 --bis 2026-10-31 -o Belege_Oktober.zip
```

## CSV-Format

Vorlage: [`beispiele/rechnungen_vorlage.csv`](beispiele/rechnungen_vorlage.csv). Trennzeichen `;` oder `,`, deutsche Zahlen (`1.250,00`) und Datumsangaben (`30.11.2026`) werden erkannt. Eine **Zeile = eine Position**; Zeilen mit gleichem Wert in `rechnung` ergeben eine Rechnung.

| Spalte | Pflicht | Bedeutung |
|---|---|---|
| `rechnung` | ja | Gruppierungsschlüssel (z. B. Auftragsnummer) |
| `kundennummer` | * | Kundennummer eines bestehenden Lexware-Kontakts → Rechnung wird mit dem Kontakt verknüpft |
| `kunde`, `strasse`, `plz`, `ort`, `land` | * | Adresse, falls kein Kontakt verknüpft wird (`land` Standard `DE`) |
| `email` | * | alternativ Kontaktsuche per E-Mail |
| `rechnungsdatum` | nein | Standard: heute |
| `leistungsdatum` | nein | Standard: Rechnungsdatum |
| `position` | ja | Bezeichnung der Leistung |
| `beschreibung` | nein | Zusatztext zur Position |
| `menge` | ja | Anzahl |
| `einheit` | nein | Standard: Stück |
| `einzelpreis` | ja | Nettopreis je Einheit in EUR |
| `ust` | nein | 0, 7 oder 19 (Standard 19) |
| `titel`, `einleitung`, `bemerkung` | nein | Texte auf der Rechnung |

\* mindestens `kundennummer`, `kunde` oder `email`. Wird eine Kundennummer nicht gefunden, wird die Adresse aus der CSV verwendet (sofern `kunde` gefüllt ist).

## Hinweise

- PDFs gibt es nur für **finalisierte** Rechnungen – Entwürfe muss man vorher in Lexware abschließen.
- Lexware erlaubt ca. 2 Anfragen pro Sekunde; das Tool hält das automatisch ein, große Exporte dauern daher etwas.
- Tests: `python -m pytest`

## Handy-App

Im Ordner [`app/`](app/) liegt eine App für den Home-Bildschirm, die die Tennisbase-Abrechnung
direkt in Lexware-Rechnungsentwürfe umwandelt. Einrichtung siehe [`app/README.md`](app/README.md).
