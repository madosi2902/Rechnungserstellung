"""Schlanker Client für die öffentliche Lexware Office API (ehemals lexoffice).

Authentifizierung per API-Schlüssel, den man in Lexware Office unter
Einstellungen -> Erweiterungen -> Public API erzeugt.
"""
from __future__ import annotations

import os
import time
from typing import Any, Iterator

import requests

DEFAULT_BASE_URL = "https://api.lexware.io"

# Lexware erlaubt ca. 2 Anfragen pro Sekunde.
MIN_INTERVAL_SECONDS = 0.55


class LexwareError(Exception):
    def __init__(self, message: str, status: int | None = None, details: Any = None):
        super().__init__(message)
        self.status = status
        self.details = details

    def __str__(self) -> str:
        base = super().__str__()
        if self.status:
            base = f"[HTTP {self.status}] {base}"
        if self.details:
            base = f"{base} – {self.details}"
        return base


class LexwareClient:
    def __init__(self, api_key: str | None = None, base_url: str | None = None,
                 session: requests.Session | None = None):
        self.api_key = api_key or os.environ.get("LEXWARE_API_KEY", "")
        if not self.api_key:
            raise LexwareError(
                "Kein API-Schlüssel gefunden. Bitte LEXWARE_API_KEY in der .env-Datei setzen.")
        self.base_url = (base_url or os.environ.get("LEXWARE_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self.session = session or requests.Session()
        self._last_call = 0.0

    # ------------------------------------------------------------------ intern
    def _request(self, method: str, path: str, *, accept: str = "application/json",
                 params: dict | None = None, json: Any = None, retries: int = 4) -> requests.Response:
        headers = {"Authorization": f"Bearer {self.api_key}", "Accept": accept}
        if json is not None:
            headers["Content-Type"] = "application/json"
        url = f"{self.base_url}{path}"
        for attempt in range(retries + 1):
            wait = MIN_INTERVAL_SECONDS - (time.monotonic() - self._last_call)
            if wait > 0:
                time.sleep(wait)
            self._last_call = time.monotonic()
            resp = self.session.request(method, url, headers=headers, params=params,
                                        json=json, timeout=60)
            if resp.status_code == 429 and attempt < retries:
                time.sleep(2 ** attempt)
                continue
            if resp.status_code >= 400:
                try:
                    details = resp.json()
                except ValueError:
                    details = resp.text[:500]
                msg = {
                    401: "API-Schlüssel ungültig oder abgelaufen",
                    403: "Keine Berechtigung für diese Aktion",
                    404: "Nicht gefunden",
                    406: "Format nicht verfügbar (z. B. Entwurf ohne PDF)",
                }.get(resp.status_code, "Anfrage an Lexware fehlgeschlagen")
                raise LexwareError(msg, resp.status_code, details)
            return resp
        raise LexwareError("Zu viele Anfragen (Rate-Limit)", 429)

    # ---------------------------------------------------------------- Kontakte
    def find_contacts(self, *, name: str | None = None, email: str | None = None,
                      number: str | int | None = None) -> list[dict]:
        params: dict[str, Any] = {"customer": "true"}
        if name:
            params["name"] = name
        if email:
            params["email"] = email
        if number:
            params["number"] = number
        return self._request("GET", "/v1/contacts", params=params).json().get("content", [])

    # --------------------------------------------------------------- Rechnungen
    def create_invoice(self, payload: dict, finalize: bool = False) -> dict:
        """Legt eine Rechnung an. Ohne finalize landet sie als Entwurf in Lexware."""
        params = {"finalize": "true"} if finalize else None
        return self._request("POST", "/v1/invoices", params=params, json=payload).json()

    def get_invoice(self, invoice_id: str) -> dict:
        return self._request("GET", f"/v1/invoices/{invoice_id}").json()

    def download_invoice_pdf(self, invoice_id: str) -> bytes:
        """Lädt das PDF einer (finalisierten) Rechnung."""
        try:
            return self._request("GET", f"/v1/invoices/{invoice_id}/file",
                                 accept="application/pdf").content
        except LexwareError as err:
            if err.status not in (404, 405):
                raise
        # Fallback auf den älteren Weg: Dokument rendern lassen -> Datei laden.
        doc = self._request("GET", f"/v1/invoices/{invoice_id}/document").json()
        file_id = doc.get("documentFileId")
        if not file_id:
            raise LexwareError("Lexware hat keine PDF-Datei geliefert", details=doc)
        return self._request("GET", f"/v1/files/{file_id}", accept="application/pdf").content

    # ------------------------------------------------------------- Belegliste
    def iter_vouchers(self, *, voucher_type: str = "invoice",
                      status: str = "open,paid,paidoff,voided",
                      voucher_number: str | None = None, contact_name: str | None = None,
                      date_from: str | None = None, date_to: str | None = None,
                      page_size: int = 100) -> Iterator[dict]:
        """Durchsucht die Belegliste (alle Seiten). Datumsangaben im Format JJJJ-MM-TT."""
        params: dict[str, Any] = {"voucherType": voucher_type, "voucherStatus": status,
                                  "size": page_size, "sort": "voucherDate,DESC"}
        if voucher_number:
            params["voucherNumber"] = voucher_number
        if contact_name:
            params["contactName"] = contact_name
        if date_from:
            params["voucherDateFrom"] = date_from
        if date_to:
            params["voucherDateTo"] = date_to
        page = 0
        while True:
            params["page"] = page
            data = self._request("GET", "/v1/voucherlist", params=params).json()
            yield from data.get("content", [])
            if data.get("last", True) or page + 1 >= data.get("totalPages", 1):
                break
            page += 1
