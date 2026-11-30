"""Kleine lokale Weboberfläche (nur für den eigenen Rechner gedacht)."""
from __future__ import annotations

import secrets
from datetime import date

from flask import Flask, Response, redirect, render_template, request, url_for

from .client import LexwareClient, LexwareError
from .csv_import import CsvError, build_drafts, import_drafts, read_csv
from .export import build_zip, pdf_filename, search

_PENDING: dict[str, list] = {}  # Vorschau-Token -> Entwürfe


def create_app(client_factory=LexwareClient) -> Flask:
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 5 * 1024 * 1024

    def page(**ctx):
        ctx.setdefault("tab", "import")
        ctx.setdefault("today", date.today().isoformat())
        ctx.setdefault("month_start", date.today().replace(day=1).isoformat())
        return render_template("index.html", **ctx)

    @app.get("/")
    def index():
        return page(tab=request.args.get("tab", "import"))

    @app.post("/import/vorschau")
    def import_preview():
        f = request.files.get("csv")
        if not f or not f.filename:
            return page(error="Bitte eine CSV-Datei auswählen.")
        try:
            drafts = build_drafts(read_csv(f.read()))
        except CsvError as err:
            return page(error=str(err))
        token = secrets.token_urlsafe(16)
        _PENDING[token] = drafts
        return page(drafts=drafts, token=token, filename=f.filename)

    @app.post("/import/senden")
    def import_send():
        drafts = _PENDING.pop(request.form.get("token", ""), None)
        if not drafts:
            return page(error="Vorschau abgelaufen – bitte CSV erneut hochladen.")
        try:
            results = import_drafts(client_factory(), drafts)
        except LexwareError as err:
            return page(error=str(err))
        return page(results=results)

    def _filters():
        a = request.args
        return {"voucher_number": a.get("nummer") or None, "contact_name": a.get("kunde") or None,
                "date_from": a.get("von") or None, "date_to": a.get("bis") or None}

    @app.get("/suchen")
    def search_view():
        if not any(_filters().values()):
            return page(tab="suchen")
        try:
            found = search(client_factory(), **_filters())
        except LexwareError as err:
            return page(tab="suchen", error=str(err), q=request.args)
        return page(tab="suchen", vouchers=found, q=request.args)

    @app.get("/pdf/<invoice_id>")
    def pdf(invoice_id: str):
        client = client_factory()
        try:
            data = client.download_invoice_pdf(invoice_id)
        except LexwareError as err:
            return page(tab="suchen", error=f"PDF nicht verfügbar: {err}")
        name = pdf_filename({"voucherNumber": request.args.get("nr", invoice_id),
                             "voucherDate": request.args.get("datum", ""),
                             "contactName": request.args.get("kunde", "")})
        return Response(data, mimetype="application/pdf",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    @app.get("/export")
    def export_zip():
        f = _filters()
        if not (f["date_from"] and f["date_to"]):
            return redirect(url_for("index", tab="export"))
        client = client_factory()
        try:
            found = search(client, **f)
            if not found:
                return page(tab="export", error="Keine Rechnungen im gewählten Zeitraum.")
            data, _ = build_zip(client, found)
        except LexwareError as err:
            return page(tab="export", error=str(err))
        name = f"Belege_{f['date_from']}_bis_{f['date_to']}.zip"
        return Response(data, mimetype="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    return app
