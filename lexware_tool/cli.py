"""Kommandozeile:

  python -m lexware_tool import rechnungen.csv [--pruefen]
  python -m lexware_tool suchen --nummer RE0042
  python -m lexware_tool pdf RE0042 [-o ordner]
  python -m lexware_tool export --von 2026-10-01 --bis 2026-10-31 [-o belege.zip]
  python -m lexware_tool web
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .client import LexwareClient, LexwareError
from .config import load_env
from .csv_import import CsvError, build_drafts, import_drafts, read_csv
from .export import build_zip, pdf_filename, search


def cmd_import(args) -> int:
    drafts = build_drafts(read_csv(Path(args.datei).read_bytes()))
    print(f"{len(drafts)} Rechnung(en) in der CSV erkannt:")
    for d in drafts:
        print(f"  • {d.key}: {d.customer_label} – {len(d.payload['lineItems'])} Pos., "
              f"netto {d.net_total:.2f} €")
    if args.pruefen:
        if args.json:
            print(json.dumps([d.payload for d in drafts], indent=2, ensure_ascii=False))
        print("\nNur geprüft – nichts an Lexware gesendet.")
        return 0
    results = import_drafts(LexwareClient(), drafts)
    for r in results:
        print(f"  {'✔' if r.ok else '✘'} {r.key} ({r.customer}): {r.message}"
              + (f" [ID {r.invoice_id}]" if r.invoice_id else ""))
    ok = sum(r.ok for r in results)
    print(f"\n{ok} von {len(results)} Entwürfen angelegt. Bitte in Lexware Office unter "
          "Rechnungen → Entwürfe prüfen und finalisieren.")
    return 0 if ok == len(results) else 1


def _filters(args) -> dict:
    return {"voucher_number": getattr(args, "nummer", None), "contact_name": getattr(args, "kunde", None),
            "date_from": getattr(args, "von", None), "date_to": getattr(args, "bis", None)}


def cmd_search(args) -> int:
    found = search(LexwareClient(), **_filters(args))
    for v in found:
        print(f"{v.get('voucherNumber') or '(Entwurf)':<12} {(v.get('voucherDate') or '')[:10]}  "
              f"{v.get('totalAmount', 0):>10.2f} €  {v.get('voucherStatus'):<8} {v.get('contactName')}")
    print(f"\n{len(found)} Treffer")
    return 0


def cmd_pdf(args) -> int:
    client = LexwareClient()
    found = search(client, voucher_number=args.nummer)
    if not found:
        print(f"Rechnung {args.nummer} nicht gefunden.")
        return 1
    out = Path(args.ordner)
    out.mkdir(parents=True, exist_ok=True)
    for v in found:
        path = out / pdf_filename(v)
        path.write_bytes(client.download_invoice_pdf(v["id"]))
        print(f"Gespeichert: {path}")
    return 0


def cmd_export(args) -> int:
    client = LexwareClient()
    found = search(client, **_filters(args))
    if not found:
        print("Keine Rechnungen im Zeitraum gefunden.")
        return 1
    data, errors = build_zip(client, found)
    Path(args.ausgabe).write_bytes(data)
    print(f"{len(found) - len(errors)} PDF(s) in {args.ausgabe} gespeichert.")
    for e in errors:
        print(f"  ✘ {e}")
    return 0


def cmd_web(args) -> int:
    from .web import create_app
    create_app().run(host=args.host, port=args.port)
    return 0


def main(argv=None) -> int:
    load_env()
    p = argparse.ArgumentParser(prog="lexware_tool", description="Lexware Office Rechnungs-Automatisierung")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("import", help="CSV einlesen und Rechnungsentwürfe anlegen")
    s.add_argument("datei")
    s.add_argument("--pruefen", action="store_true", help="nur prüfen, nichts senden")
    s.add_argument("--json", action="store_true", help="mit --pruefen: erzeugte Daten anzeigen")
    s.set_defaults(func=cmd_import)

    for name, func, hlp in (("suchen", cmd_search, "Rechnungen suchen"),
                            ("export", cmd_export, "PDFs eines Zeitraums als ZIP (Steuerkanzlei)")):
        s = sub.add_parser(name, help=hlp)
        s.add_argument("--nummer")
        s.add_argument("--kunde")
        s.add_argument("--von", help="JJJJ-MM-TT")
        s.add_argument("--bis", help="JJJJ-MM-TT")
        if name == "export":
            s.add_argument("-o", "--ausgabe", default="belege.zip")
        s.set_defaults(func=func)

    s = sub.add_parser("pdf", help="PDF einer Rechnung herunterladen")
    s.add_argument("nummer")
    s.add_argument("-o", "--ordner", default="downloads")
    s.set_defaults(func=cmd_pdf)

    s = sub.add_parser("web", help="Weboberfläche starten")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=5000)
    s.set_defaults(func=cmd_web)

    args = p.parse_args(argv)
    try:
        return args.func(args)
    except (CsvError, LexwareError) as err:
        print(f"Fehler: {err}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
