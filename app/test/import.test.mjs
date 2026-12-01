import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPrices, groupByCustomer, parseRows, splitPlayers, toLineItems } from "../public/js/timesheet.js";
import { csvToRows } from "../public/js/readers.js";
import { pdfRows } from "./pdf-node.mjs";

test("Spieler aufteilen: Kommas, 'u.', gemeinsamer Nachname", () => {
  assert.deepEqual(splitPlayers("Clara,Nico,Jonas Probe"), ["Clara Probe", "Nico Probe", "Jonas Probe"]);
  assert.deepEqual(splitPlayers("Lisa u.Tom Muster"), ["Lisa Muster", "Tom Muster"]);
  assert.deepEqual(splitPlayers("Paul Beispiel,Maria Test"), ["Paul Beispiel", "Maria Test"]);
  assert.deepEqual(splitPlayers("Philip,Dominik"), ["Philip", "Dominik"]);
  assert.deepEqual(splitPlayers("Clara & Dora Probe"), ["Clara Probe", "Dora Probe"]);
  assert.deepEqual(splitPlayers("Oliver"), ["Oliver"]);
});

test("PDF-Stundenliste: Kopf, fortgeschriebenes Datum, Seitenumbruch, Gruppen", async () => {
  const rows = await pdfRows(new URL("./fixtures/stundenliste_beispiel.pdf", import.meta.url).pathname);
  const p = applyPrices(parseRows(rows), undefined, "B");
  assert.deepEqual(p.warnings, []);
  assert.ok(p.needsPrices);
  const s = p.entries.map((e) => `${e.datum} ${e.zeit} ${e.kunde} ${e.gruppe} ${e.minuten} ${e.betrag}`);
  assert.deepEqual(s, [
    "2026-11-02 10:00–11:00 Anna Muster 2 60 25",
    "2026-11-02 10:00–11:00 Bernd Beispiel 2 60 25",
    "2026-11-02 11:00–12:00 Clara Probe 3 60 17",
    "2026-11-02 11:00–12:00 Dora Probe 3 60 17",
    "2026-11-02 11:00–12:00 Emil Probe 3 60 17",
    "2026-11-02 14:00–15:30 Felix Test 1 90 67.5",
    "2026-11-04 17:00–18:00 Gina Demo 2 60 25",
    "2026-11-04 17:00–18:00 Hans Demo 2 60 25",
    "2026-11-04 18:00–19:00 Ida 2 60 25",       // Seite 2, Datum vom 04.11. fortgeschrieben
    "2026-11-04 18:00–19:00 Jan 2 60 25",
    "2026-11-05 09:00–10:00 Kai 1 60 45",
  ]);
  assert.equal(p.entries[0].art, "2er Training Kat. B");
  assert.equal(p.entries[0].mit, "Bernd Beispiel");
  assert.equal(p.sum, 313.5);
});

test("Preiskategorien und fehlende Preise", () => {
  const rows = csvToRows("Datum;von;bis;Name\n01.11.2026;10:00;11:00;A X\n;11:00;12:00;B Y, C Z");
  const p = parseRows(rows);
  applyPrices(p, undefined, "A");
  assert.deepEqual(p.entries.map((e) => e.betrag), [52, 27, 27]);
  applyPrices(p, undefined, "C");
  assert.deepEqual(p.missingPrices, [1], "Einzel Kat. C hat keinen Preis");
  applyPrices(p, { B: { 1: 50, 2: 30 } }, "B");
  assert.deepEqual(p.entries.map((e) => e.betrag), [50, 30, 30]);
});

test("Liste ohne Kopfzeile: Datum, Zeitspanne und Name in freier Form", () => {
  const rows = csvToRows("Stunden Oktober\n03.10.2026 15:00 - 16:00 Uhr;Max Mustermann\n17:00-18:00;Eva u. Tom Beispiel");
  const p = applyPrices(parseRows(rows), undefined, "B");
  assert.deepEqual(p.entries.map((e) => `${e.datum} ${e.zeit} ${e.kunde} ${e.betrag}`), [
    "2026-10-03 15:00–16:00 Max Mustermann 45",
    "2026-10-03 17:00–18:00 Eva Beispiel 25",
    "2026-10-03 17:00–18:00 Tom Beispiel 25",
  ]);
});

test("Kein „Spieler:“-Zusatz, wenn der Spieler selbst der Empfänger ist", async () => {
  const { assignNames } = await import("../public/js/payers.js");
  const p = applyPrices(parseRows(csvToRows("Datum;von;bis;Name\n09.11.26;10.00;11.00;Julia Test")), undefined, "B");
  const { settings } = assignNames({ payers: {}, mappings: {} }, ["Julia Test"], { payer: { name: "Frau Julia Test" } });
  const [g] = groupByCustomer(p.entries, settings);
  assert.equal(toLineItems(g, { sammeln: true })[0].description, "Einzelunterricht Kat. B á 60 Min am 09.11.");
});

test("Positionstext mit Uhrzeit und Zusatz", () => {
  const p = applyPrices(parseRows(csvToRows("Datum;von;bis;Name\n09.11.26;10.00;11.00;Anna Muster")), undefined, "B");
  const [g] = groupByCustomer(p.entries);
  const [item] = toLineItems(g, { zusatz: "Trainer: Beispiel" });
  assert.equal(item.name, "Einzelunterricht Kat. B am 09.11.2026, 10:00–11:00 Uhr (60 Min.)");
  const rows2 = csvToRows("Datum;von;bis;Name\n09.11.26;10.00;11.00;Anna Muster,Bernd Beispiel\n16.11.26;10.00;11.00;Anna Muster,Bernd Beispiel\n17.11.26;12.00;13.00;Anna Muster");
  const [ga] = groupByCustomer(applyPrices(parseRows(rows2), undefined, "B").entries).filter((x) => x.kunde === "Anna Muster");
  const items = toLineItems(ga, { sammeln: true });
  assert.deepEqual(items.map((i) => [i.quantity, i.name, i.description, i.unitPrice.grossAmount]), [
    [2, "2er Training Kat. B", "2er Gruppentraining Kategorie B á 60 Min am 09.11., 16.11.", 25],
    [1, "Einzelunterricht Kat. B", "Einzelunterricht Kat. B á 60 Min am 17.11.", 45],
  ]);
  assert.equal(item.description, "Trainer: Beispiel");
  assert.equal(item.unitPrice.grossAmount, 45);
});
