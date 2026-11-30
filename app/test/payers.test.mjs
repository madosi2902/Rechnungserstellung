import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupByCustomer, parseTimesheet } from "../public/js/timesheet.js";
import { assignNames, deletePayer, familySuggestions, lastName, migrate, recipientOf, unassignName } from "../public/js/payers.js";
import { buildInvoicePayload } from "../lib/lexware.mjs";

const csv = readFileSync(new URL("./fixtures/abrechnung_beispiel.csv", import.meta.url), "utf8");
const { entries } = parseTimesheet(csv);
const base = { payers: {}, mappings: {}, dismissed: [] };
const group = (s) => groupByCustomer(entries, { mappings: s.mappings, payers: s.payers });

test("Nachname: auch bei kombinierten Namen, nicht bei Vornamen allein", () => {
  assert.equal(lastName("Anna Beispiel Ben Beispiel"), "Beispiel");
  assert.equal(lastName("Fabian"), null);
});

test("Familien-Vorschläge nach Nachname", () => {
  const sugg = familySuggestions(group(base));
  assert.deepEqual(sugg.map((s) => s.nachname), ["Beispiel"]);
  assert.deepEqual(sugg[0].namen.sort(), ["Anna Beispiel Ben Beispiel", "Ben Beispiel"]);
  assert.deepEqual(familySuggestions(group(base), ["beispiel"]), [], "abgelehnte Vorschläge verschwinden");
});

test("Zusammenführen zu Zahler, umbenennen, abtrennen, löschen", () => {
  let { settings: s, id } = assignNames(base, ["Anna Beispiel Ben Beispiel", "Ben Beispiel"], { payer: { name: "Richard Beispiel" } });
  let g = group(s).find((x) => x.payerId === id);
  assert.equal(g.kunde, "Richard Beispiel");
  assert.equal(g.entries.length, 2);
  assert.equal(g.summe, 106);
  assert.deepEqual(familySuggestions(group(s)), [], "zugeordnete Familie wird nicht mehr vorgeschlagen");

  ({ settings: s } = assignNames(s, ["Ben Beispiel"], { payerId: id, payer: { name: "Dr. Richard Beispiel", street: "Weg 1", zip: "80331", city: "München" } }));
  g = group(s).find((x) => x.payerId === id);
  assert.equal(g.kunde, "Dr. Richard Beispiel");
  assert.deepEqual(recipientOf(g), { name: "Dr. Richard Beispiel", street: "Weg 1", zip: "80331", city: "München" });

  s = unassignName(s, "Ben Beispiel");
  assert.equal(group(s).find((x) => x.payerId === id).entries.length, 1);
  s = deletePayer(s, id);
  assert.deepEqual(s.mappings, {});
  assert.ok(!group(s).some((x) => x.payerId));
});

test("Zahler mit Lexware-Kontakt -> contactId auf der Rechnung", () => {
  const { settings: s, id } = assignNames(base, ["Carla Muster"], { payer: { name: "Mia Muster", contactId: "c-1", contactName: "Mia Muster" } });
  assert.deepEqual(recipientOf(group(s).find((x) => x.payerId === id)), { contactId: "c-1" });
});

test("Alte Zuordnungen (Name -> Kontakt) werden übernommen", () => {
  const s = migrate({ ...base, mappings: { "Ben Beispiel": { contactId: "c-9", name: "Fam. B" }, "Anna Beispiel Ben Beispiel": { contactId: "c-9", name: "Fam. B" } } });
  assert.equal(Object.keys(s.payers).length, 1);
  const g = group(s).find((x) => x.contactId === "c-9");
  assert.equal(g.entries.length, 2);
});

test("Rechnungsadresse mit Straße/PLZ/Ort an Lexware", () => {
  const p = buildInvoicePayload({ recipient: { name: "Dr. Tore Z.", street: "Weg 1", zip: "80331", city: "München" },
    lineItems: [{}], settings: {}, today: "2026-11-30" });
  assert.deepEqual(p.address, { name: "Dr. Tore Z.", street: "Weg 1", zip: "80331", city: "München", countryCode: "DE" });
});
