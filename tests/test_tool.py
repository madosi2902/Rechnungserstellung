import io
import zipfile
from datetime import date
from pathlib import Path

import pytest

from lexware_tool import client as client_mod
from lexware_tool.client import LexwareClient, LexwareError
from lexware_tool.csv_import import CsvError, build_drafts, import_drafts, read_csv
from lexware_tool.export import build_zip
from lexware_tool.web import create_app

VORLAGE = Path(__file__).parent.parent / "beispiele" / "rechnungen_vorlage.csv"


class FakeResp:
    def __init__(self, status=200, json=None, content=b""):
        self.status_code, self._json, self.content = status, json, content
        self.text = str(json)

    def json(self):
        if self._json is None:
            raise ValueError
        return self._json


class FakeSession:
    """Simuliert die Lexware-Endpunkte, die das Tool nutzt."""

    def __init__(self):
        self.calls = []

    def request(self, method, url, headers=None, params=None, json=None, timeout=None):
        path = url.split("api.lexware.io")[1]
        self.calls.append((method, path, params, json))
        assert headers["Authorization"] == "Bearer test-key"
        if path == "/v1/contacts":
            if params.get("number") == "10003":
                return FakeResp(json={"content": [{"id": "contact-10003"}]})
            return FakeResp(json={"content": []})
        if path == "/v1/invoices" and method == "POST":
            if not json["lineItems"]:
                return FakeResp(400, {"message": "invalid"})
            return FakeResp(201, {"id": f"inv-{len(self.calls)}"})
        if path == "/v1/voucherlist":
            return FakeResp(json={"content": [
                {"id": "i1", "voucherNumber": "RE0001", "voucherDate": "2026-11-02T00:00:00.000+01:00",
                 "contactName": "Muster GmbH", "totalAmount": 119.0, "voucherStatus": "open"},
                {"id": "i2", "voucherNumber": "RE0002", "voucherDate": "2026-11-05T00:00:00.000+01:00",
                 "contactName": "Beispiel AG", "totalAmount": 238.0, "voucherStatus": "paid"},
            ], "last": True, "totalPages": 1})
        if path.endswith("/file"):
            if "i2" in path:
                return FakeResp(404, {"message": "not found"})
            return FakeResp(content=b"%PDF-1.4 i1")
        if path == "/v1/invoices/i2/document":
            return FakeResp(json={"documentFileId": "f2"})
        if path == "/v1/files/f2":
            return FakeResp(content=b"%PDF-1.4 i2")
        return FakeResp(404, {"message": "unknown"})


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(client_mod, "MIN_INTERVAL_SECONDS", 0)


@pytest.fixture
def fake():
    s = FakeSession()
    return s, LexwareClient("test-key", session=s)


def test_csv_wird_gruppiert_und_umgerechnet():
    drafts = build_drafts(read_csv(VORLAGE.read_bytes()))
    assert [d.key for d in drafts] == ["A-001", "A-002"]
    a = drafts[0]
    assert len(a.payload["lineItems"]) == 2
    assert a.net_total == 8 * 95 + 45
    assert a.payload["voucherDate"] == "2026-11-30T00:00:00.000+01:00"
    assert a.payload["shippingConditions"]["shippingDate"].startswith("2026-11-28")
    assert a.payload["address"]["city"] == "Berlin"
    assert a.contact_lookup is None
    b = drafts[1]
    assert b.payload["lineItems"][0]["unitPrice"]["netAmount"] == 1250.0
    assert b.contact_lookup == {"number": "10003", "email": None}


def test_komma_csv_und_fehlende_spalte():
    rows = read_csv("rechnung,kunde,position,menge,einzelpreis\n1,X,Y,2,10.5\n")
    d = build_drafts(rows, today=date(2026, 1, 15))[0]
    assert d.net_total == 21
    assert d.payload["voucherDate"].startswith("2026-01-15")
    with pytest.raises(CsvError, match="Pflichtspalten"):
        read_csv("kunde;menge\nA;1\n")
    with pytest.raises(CsvError, match="USt-Satz"):
        build_drafts(read_csv("rechnung;kunde;position;menge;einzelpreis;ust\n1;A;B;1;1;16\n"))


def test_import_legt_entwuerfe_an(fake):
    session, client = fake
    results = import_drafts(client, build_drafts(read_csv(VORLAGE.read_bytes())))
    assert all(r.ok for r in results)
    posts = [c for c in session.calls if c[0] == "POST"]
    assert len(posts) == 2
    assert all(c[2] is None for c in posts), "darf nicht finalisieren"
    assert posts[1][3]["address"] == {"contactId": "contact-10003"}


def test_unbekannter_kontakt_ohne_name_schlaegt_fehl(fake):
    _, client = fake
    drafts = build_drafts(read_csv("rechnung;kundennummer;position;menge;einzelpreis\n1;999;X;1;5\n"))
    [r] = import_drafts(client, drafts)
    assert not r.ok and "nicht gefunden" in r.message


def test_fehlermeldung_bei_401():
    class S:
        def request(self, *a, **k):
            return FakeResp(401, {"message": "unauthorized"})
    with pytest.raises(LexwareError, match="API-Schlüssel"):
        LexwareClient("x", session=S()).find_contacts(name="a")


def test_zip_export_mit_fallback(fake):
    _, client = fake
    data, errors = build_zip(client, list(client.iter_vouchers()))
    assert errors == []
    zf = zipfile.ZipFile(io.BytesIO(data))
    names = zf.namelist()
    assert "2026-11-02_RE0001_Muster_GmbH.pdf" in names
    assert zf.read("2026-11-05_RE0002_Beispiel_AG.pdf") == b"%PDF-1.4 i2"
    assert "RE0001" in zf.read("uebersicht.csv").decode("utf-8-sig")


def test_weboberflaeche(fake):
    session, client = fake
    app = create_app(client_factory=lambda: client)
    c = app.test_client()
    assert c.get("/").status_code == 200
    r = c.post("/import/vorschau", data={"csv": (io.BytesIO(VORLAGE.read_bytes()), "r.csv")},
               content_type="multipart/form-data")
    html = r.get_data(as_text=True)
    assert "A-001" in html and "805.00" in html
    token = html.split('name="token" value="')[1].split('"')[0]
    r = c.post("/import/senden", data={"token": token})
    assert r.get_data(as_text=True).count("Entwurf angelegt") == 2
    r = c.get("/suchen?kunde=Muster")
    assert "RE0001" in r.get_data(as_text=True)
    r = c.get("/pdf/i1?nr=RE0001")
    assert r.data.startswith(b"%PDF") and r.mimetype == "application/pdf"
    r = c.get("/export?von=2026-11-01&bis=2026-11-30")
    assert r.mimetype == "application/zip"
