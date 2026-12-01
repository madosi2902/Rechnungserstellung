import { test } from "node:test";
import assert from "node:assert/strict";
import { payerHints } from "../lib/hints.mjs";

const inv = [
  { nummer: "RE9633", datum: "2026-11-09", kunde: "Herr Philip Fiktiv" },
  { nummer: "RE9775", datum: "2026-06-04", kunde: "Beispiel, Philip" },
  { nummer: "RE9628", datum: "2026-11-09", kunde: "Familie Probe" },
  { nummer: "RE9631", datum: "2026-11-09", kunde: "Herr Karl Demo" },
  { nummer: "RE9642", datum: "2026-11-09", kunde: "Frau Mia Lin" },
  { nummer: "RE9368", datum: "2026-09-04", kunde: "Muster, Robin" },
];

test("Zahler-Vorschläge aus bisherigen Rechnungen", () => {
  const h = payerHints(["Anna Probe", "Luca Demo", "Mya Lin", "Philip", "Max Muster", "Niemand Hier"], inv);
  assert.equal(h["Anna Probe"].payer, "Familie Probe");
  assert.ok(h["Anna Probe"].sicher);
  assert.equal(h["Luca Demo"].payer, "Herr Karl Demo");
  assert.equal(h["Mya Lin"].payer, "Frau Mia Lin", "Tippfehler im Vornamen, Nachname passt");
  assert.equal(h.Philip.payer, "Herr Philip Fiktiv");
  assert.equal(h.Philip.sicher, false, "nur Vorname -> nicht automatisch");
  assert.equal(h["Max Muster"], undefined, "Shop-Kunde ohne Anrede und anderer Vorname -> kein Vorschlag");
  assert.equal(h["Niemand Hier"], undefined);
});
