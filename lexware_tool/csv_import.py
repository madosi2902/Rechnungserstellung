"""CSV einlesen und in Lexware-Rechnungsentwürfe umwandeln.

Eine Zeile = eine Rechnungsposition. Zeilen mit derselben Spalte ``rechnung``
werden zu einer Rechnung zusammengefasst. Siehe beispiele/rechnungen_vorlage.csv.
"""
from __future__ import annotations

import csv
import io
from dataclasses import dataclass, field
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from .client import LexwareClient, LexwareError

TZ = ZoneInfo("Europe/Berlin")

# Spaltenname -> erlaubte Alternativen (alles klein, ohne Leerzeichen verglichen)
COLUMNS = {
    "rechnung": ["rechnung", "rechnungsgruppe", "gruppe", "referenz", "auftrag"],
    "kundennummer": ["kundennummer", "kunden_nr", "kundennr"],
    "kunde": ["kunde", "kundenname", "firma", "name"],
    "email": ["email", "e-mail", "mail"],
    "strasse": ["strasse", "straße", "adresse"],
    "plz": ["plz", "postleitzahl"],
    "ort": ["ort", "stadt"],
    "land": ["land", "laendercode", "ländercode"],
    "rechnungsdatum": ["rechnungsdatum", "datum"],
    "leistungsdatum": ["leistungsdatum", "lieferdatum"],
    "position": ["position", "artikel", "leistung", "bezeichnung"],
    "beschreibung": ["beschreibung", "details"],
    "menge": ["menge", "anzahl"],
    "einheit": ["einheit"],
    "einzelpreis": ["einzelpreis", "einzelpreis_netto", "preis", "nettopreis"],
    "ust": ["ust", "mwst", "steuersatz", "ust_satz"],
    "titel": ["titel"],
    "einleitung": ["einleitung"],
    "bemerkung": ["bemerkung", "schlusstext"],
}
REQUIRED = ["rechnung", "position", "menge", "einzelpreis"]


class CsvError(Exception):
    pass


@dataclass
class InvoiceDraft:
    key: str
    payload: dict
    customer_label: str
    rows: list[int] = field(default_factory=list)
    net_total: Decimal = Decimal("0")
    contact_lookup: dict | None = None  # Suchkriterien für einen Lexware-Kontakt


def _norm(s: str) -> str:
    return s.strip().lower().replace(" ", "_").lstrip("﻿")


def _map_header(header: list[str]) -> dict[str, str]:
    mapping: dict[str, str] = {}
    normalized = {_norm(h): h for h in header}
    for key, aliases in COLUMNS.items():
        for alias in aliases:
            if alias in normalized:
                mapping[key] = normalized[alias]
                break
    missing = [c for c in REQUIRED if c not in mapping]
    if missing:
        raise CsvError(f"Pflichtspalten fehlen: {', '.join(missing)}. Gefunden: {', '.join(header)}")
    if not any(k in mapping for k in ("kundennummer", "kunde", "email")):
        raise CsvError("Es wird mindestens eine der Spalten kundennummer, kunde oder email benötigt.")
    return mapping


def parse_decimal(value: str, what: str, line: int) -> Decimal:
    v = (value or "").strip().replace("€", "").replace("%", "").replace(" ", "")
    if not v:
        raise CsvError(f"Zeile {line}: {what} ist leer")
    if "," in v:  # deutsches Format 1.234,56
        v = v.replace(".", "").replace(",", ".")
    try:
        return Decimal(v)
    except InvalidOperation:
        raise CsvError(f"Zeile {line}: {what} '{value}' ist keine gültige Zahl") from None


def parse_date(value: str, line: int) -> date | None:
    v = (value or "").strip()
    if not v:
        return None
    for fmt in ("%d.%m.%Y", "%Y-%m-%d", "%d.%m.%y", "%d/%m/%Y"):
        try:
            return datetime.strptime(v, fmt).date()
        except ValueError:
            pass
    raise CsvError(f"Zeile {line}: Datum '{value}' nicht erkannt (erwartet TT.MM.JJJJ)")


def to_lexware_datetime(d: date) -> str:
    dt = datetime.combine(d, time(0, 0), tzinfo=TZ)
    return dt.isoformat(timespec="milliseconds")


def read_csv(content: bytes | str) -> list[dict]:
    if isinstance(content, bytes):
        for enc in ("utf-8-sig", "cp1252"):
            try:
                content = content.decode(enc)
                break
            except UnicodeDecodeError:
                continue
    sample = content[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=";,\t")
    except csv.Error:
        dialect = csv.excel
        dialect.delimiter = ";"
    reader = csv.DictReader(io.StringIO(content), dialect=dialect)
    if not reader.fieldnames:
        raise CsvError("CSV-Datei ist leer")
    mapping = _map_header(list(reader.fieldnames))
    rows = []
    for i, raw in enumerate(reader, start=2):
        if not any((v or "").strip() for v in raw.values()):
            continue
        row = {k: (raw.get(col) or "").strip() for k, col in mapping.items()}
        row["_line"] = i
        rows.append(row)
    if not rows:
        raise CsvError("CSV enthält keine Datenzeilen")
    return rows


def build_drafts(rows: list[dict], today: date | None = None) -> list[InvoiceDraft]:
    """Wandelt CSV-Zeilen in Rechnungs-Payloads um (ohne API-Aufruf)."""
    today = today or date.today()
    groups: dict[str, list[dict]] = {}
    for r in rows:
        if not r.get("rechnung"):
            raise CsvError(f"Zeile {r['_line']}: Spalte 'rechnung' ist leer")
        groups.setdefault(r["rechnung"], []).append(r)

    drafts = []
    for key, items in groups.items():
        head = items[0]
        line = head["_line"]
        inv_date = parse_date(head.get("rechnungsdatum", ""), line) or today
        svc_date = parse_date(head.get("leistungsdatum", ""), line) or inv_date

        line_items, net = [], Decimal("0")
        for r in items:
            qty = parse_decimal(r["menge"], "Menge", r["_line"])
            price = parse_decimal(r["einzelpreis"], "Einzelpreis", r["_line"])
            tax = parse_decimal(r.get("ust") or "19", "USt-Satz", r["_line"])
            if tax not in (Decimal(0), Decimal(7), Decimal(19)):
                raise CsvError(f"Zeile {r['_line']}: USt-Satz {tax} – erlaubt sind 0, 7 oder 19")
            item = {
                "type": "custom",
                "name": r["position"],
                "quantity": float(qty),
                "unitName": r.get("einheit") or "Stück",
                "unitPrice": {"currency": "EUR", "netAmount": float(price),
                              "taxRatePercentage": int(tax)},
            }
            if r.get("beschreibung"):
                item["description"] = r["beschreibung"]
            line_items.append(item)
            net += qty * price

        payload = {
            "voucherDate": to_lexware_datetime(inv_date),
            "lineItems": line_items,
            "totalPrice": {"currency": "EUR"},
            "taxConditions": {"taxType": "net"},
            "shippingConditions": {"shippingDate": to_lexware_datetime(svc_date),
                                   "shippingType": "service"},
            "title": head.get("titel") or "Rechnung",
            "introduction": head.get("einleitung") or "Unsere Leistungen stellen wir Ihnen wie folgt in Rechnung.",
            "remark": head.get("bemerkung") or "Vielen Dank für die gute Zusammenarbeit.",
        }

        lookup = None
        if head.get("kundennummer") or (head.get("email") and not head.get("strasse")):
            lookup = {"number": head.get("kundennummer") or None,
                      "email": None if head.get("kundennummer") else head.get("email")}
        if not lookup and not head.get("kunde"):
            raise CsvError(f"Zeile {line}: Kundenname oder Kundennummer fehlt")
        payload["address"] = {
            "name": head.get("kunde") or "",
            "street": head.get("strasse") or None,
            "zip": head.get("plz") or None,
            "city": head.get("ort") or None,
            "countryCode": (head.get("land") or "DE").upper(),
        }
        payload["address"] = {k: v for k, v in payload["address"].items() if v}

        drafts.append(InvoiceDraft(
            key=key, payload=payload, rows=[r["_line"] for r in items], net_total=net,
            customer_label=head.get("kunde") or head.get("kundennummer") or head.get("email"),
            contact_lookup=lookup))
    return drafts


def resolve_contact(client: LexwareClient, draft: InvoiceDraft) -> None:
    """Verknüpft den Entwurf mit einem bestehenden Lexware-Kontakt, falls angegeben."""
    if not draft.contact_lookup:
        return
    found = client.find_contacts(**{k: v for k, v in draft.contact_lookup.items() if v})
    if len(found) != 1:
        if draft.payload["address"].get("name"):
            return  # Fallback: manuelle Adresse aus der CSV
        crit = draft.contact_lookup.get("number") or draft.contact_lookup.get("email")
        raise LexwareError(f"Kontakt '{crit}' in Lexware {'nicht gefunden' if not found else 'mehrdeutig'}")
    draft.payload["address"] = {"contactId": found[0]["id"]}


@dataclass
class ImportResult:
    key: str
    customer: str
    ok: bool
    message: str
    invoice_id: str | None = None


def import_drafts(client: LexwareClient, drafts: list[InvoiceDraft]) -> list[ImportResult]:
    results = []
    for d in drafts:
        try:
            resolve_contact(client, d)
            created = client.create_invoice(d.payload, finalize=False)
            results.append(ImportResult(d.key, d.customer_label, True,
                                        "Entwurf angelegt", created.get("id")))
        except LexwareError as err:
            results.append(ImportResult(d.key, d.customer_label, False, str(err)))
    return results
