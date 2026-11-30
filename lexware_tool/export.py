"""Rechnungen suchen und als PDF / ZIP für die Steuerkanzlei bereitstellen."""
from __future__ import annotations

import csv
import io
import re
import zipfile

from .client import LexwareClient, LexwareError


def safe_name(s: str) -> str:
    return re.sub(r"[^\w.\-]+", "_", s or "").strip("_")[:60] or "unbekannt"


def pdf_filename(voucher: dict) -> str:
    datum = (voucher.get("voucherDate") or "")[:10]
    return f"{datum}_{safe_name(voucher.get('voucherNumber'))}_{safe_name(voucher.get('contactName'))}.pdf"


def search(client: LexwareClient, **filters) -> list[dict]:
    return list(client.iter_vouchers(**filters))


def build_zip(client: LexwareClient, vouchers: list[dict]) -> tuple[bytes, list[str]]:
    """Packt alle PDFs plus eine Übersicht (CSV) in ein ZIP. Gibt (zip, fehler) zurück."""
    errors: list[str] = []
    buf = io.BytesIO()
    overview = io.StringIO()
    w = csv.writer(overview, delimiter=";")
    w.writerow(["Rechnungsnummer", "Datum", "Kunde", "Brutto", "Währung", "Status", "Datei"])
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for v in vouchers:
            name = pdf_filename(v)
            try:
                zf.writestr(name, client.download_invoice_pdf(v["id"]))
            except LexwareError as err:
                errors.append(f"{v.get('voucherNumber') or v['id']}: {err}")
                name = "FEHLER"
            w.writerow([v.get("voucherNumber"), (v.get("voucherDate") or "")[:10],
                        v.get("contactName"), str(v.get("totalAmount", "")).replace(".", ","),
                        v.get("currency", "EUR"), v.get("voucherStatus"), name])
        zf.writestr("uebersicht.csv", "﻿" + overview.getvalue())
        if errors:
            zf.writestr("fehler.txt", "\n".join(errors))
    return buf.getvalue(), errors
