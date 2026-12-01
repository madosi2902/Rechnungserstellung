import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupByCustomer, parseTimesheet, toLineItems, parseNumber, parseDate } from "../public/js/timesheet.js";
import { buildInvoicePayload, createLexware, lexDate } from "../lib/lexware.mjs";
import { handle } from "../netlify/functions/api.mjs";
import { fakeLexwareFetch } from "./fake-lexware.mjs";

const csv = readFileSync(new URL("./fixtures/abrechnung_beispiel.csv", import.meta.url), "utf8");

test("Stundenliste: Vorspann, Kopfzeile und Gesamt-Zeile werden erkannt", () => {
  const r = parseTimesheet(csv);
  assert.equal(r.entries.length, 7);
  assert.equal(r.sum, 412);
  assert.equal(r.fileTotal, 412);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.meta.zeitraum, { von: "2026-11-01", bis: "2026-11-30" });
  assert.equal(r.entries[1].notiz, "+ Halle 15€");
});

test("Abweichende Gesamtsumme erzeugt Warnung", () => {
  const r = parseTimesheet(csv.replace("412.00", "999.00"));
  assert.match(r.warnings[0], /weicht/);
});

test("Zahlen und Datum in deutschem Format", () => {
  assert.equal(parseNumber("1.250,50 €"), 1250.5);
  assert.equal(parseNumber("54.00"), 54);
  assert.equal(parseDate("03.11.2026"), "2026-11-03");
});

test("Gruppierung pro Empfänger, Zeitraumfilter und Zuordnungen", () => {
  const { entries } = parseTimesheet(csv);
  const plain = groupByCustomer(entries, { von: "2026-11-01", bis: "2026-11-30" });
  assert.equal(plain.find((g) => g.kunde === "Carla Muster").entries.length, 2); // 30.10. rausgefiltert
  const mapped = groupByCustomer(entries, { mappings: {
    "Anna Beispiel Ben Beispiel": { contactId: "c-fam", name: "Familie Beispiel" },
    "Ben Beispiel": { contactId: "c-fam", name: "Familie Beispiel" },
    "Dennis P.": { contactId: "c-dp", name: "Dennis Probe" },
    "Dennis Probe": { contactId: "c-dp", name: "Dennis Probe" },
  } });
  const fam = mapped.find((g) => g.contactId === "c-fam");
  assert.equal(fam.entries.length, 2);
  assert.equal(fam.summe, 106);
  assert.equal(mapped.find((g) => g.contactId === "c-dp").summe, 135);
  assert.equal(mapped.length, 3);
});

test("Positionen: Brutto, Netto, Kleinunternehmer", () => {
  const [g] = groupByCustomer(parseTimesheet(csv).entries).filter((x) => x.kunde === "Carla Muster");
  const gross = toLineItems(g);
  assert.equal(gross[0].name, "Einzeltraining am 30.10.2026 (60 Min.)");
  assert.deepEqual(gross[2].unitPrice, { currency: "EUR", grossAmount: 67, taxRatePercentage: 19 });
  assert.equal(gross[2].description, "+ Halle 15€");
  assert.deepEqual(toLineItems(g, { taxMode: "net" })[0].unitPrice, { currency: "EUR", netAmount: 52, taxRatePercentage: 19 });
  assert.deepEqual(toLineItems(g, { taxMode: "vatfree" })[0].unitPrice, { currency: "EUR", netAmount: 52, taxRatePercentage: 0 });
});

test("Lexware-Datum mit Sommer-/Winterzeit", () => {
  assert.equal(lexDate("2026-11-30"), "2026-11-30T00:00:00.000+01:00");
  assert.equal(lexDate("2026-07-01"), "2026-07-01T00:00:00.000+02:00");
});

test("Rechnungs-Payload: Kontakt oder neue Adresse, Leistungszeitraum", () => {
  const settings = { taxMode: "vatfree", title: "Rechnung", intro: "Hallo", remark: "Danke" };
  const p = buildInvoicePayload({ recipient: { contactId: "c1" }, lineItems: [{}], von: "2026-11-01", bis: "2026-11-27",
                                  settings, today: "2026-11-30" });
  assert.deepEqual(p.address, { contactId: "c1" });
  assert.equal(p.taxConditions.taxType, "vatfree");
  assert.equal(p.shippingConditions.shippingType, "serviceperiod");
  assert.equal(p.shippingConditions.shippingEndDate, "2026-11-27T00:00:00.000+01:00");
  const q = buildInvoicePayload({ recipient: { name: "Carla Muster" }, lineItems: [{}], settings });
  assert.deepEqual(q.address, { name: "Carla Muster", countryCode: "DE" });
  assert.throws(() => buildInvoicePayload({ recipient: {}, lineItems: [{}], settings }), /empfänger/i);
});

// ------------------------------------------------------------- Server-Funktion
process.env.APP_PASSWORD = "geheim-123";
process.env.LEXWARE_API_KEY = "lex-key";

function setup() {
  const fake = fakeLexwareFetch();
  const lexwareFactory = (o) => createLexware({ ...o, fetchImpl: fake.fetchImpl, minInterval: 0 });
  const call = async (path, { method = "GET", body, token } = {}) => {
    const res = await handle(new Request(`http://x/api${path}`, { method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined }), { lexwareFactory });
    return res;
  };
  return { fake, call };
}

test("API: ohne Login kein Zugriff, falsches Passwort abgelehnt", async () => {
  const { call, fake } = setup();
  assert.equal((await call("/contacts")).status, 401);
  assert.equal((await call("/contacts", { token: "123.abc" })).status, 401);
  assert.equal((await call("/login", { method: "POST", body: { password: "falsch" } })).status, 401);
  assert.equal(fake.calls.length, 0);
  const st = await (await call("/status")).json();
  assert.equal(st.ready, true);
});

test("API: Login, Kontakte, Entwurf anlegen, Suche, PDF", async () => {
  const { call, fake } = setup();
  const { token } = await (await call("/login", { method: "POST", body: { password: "geheim-123" } })).json();
  assert.ok(token);

  const contacts = await (await call("/contacts?q=beispiel", { token })).json();
  assert.deepEqual(contacts.map((c) => c.name), ["Finn Beispiel"]);
  assert.equal(contacts[0].email, "finn@example.com");
  assert.equal(fake.calls.at(-1).params.name, "beispiel");
  assert.deepEqual((await (await call("/contacts?q=10003", { token })).json()).map((c) => c.name), ["TC Grün-Weiß e.V."]);
  assert.deepEqual(await (await call("/contacts?q=ab", { token })).json(), [], "unter 3 Zeichen: keine Anfrage");
  assert.deepEqual(await (await call("/ping", { token })).json(), { customers: 3 });

  const s = await (await call("/settings", { method: "PUT", token, body: { taxMode: "vatfree",
    mappings: { "Ben Beispiel": { contactId: "c-muster", name: "Familie Muster" } } } })).json();
  assert.equal(s.taxMode, "vatfree");
  assert.equal((await (await call("/settings", { token })).json()).mappings["Ben Beispiel"].contactId, "c-muster");
  await call("/settings", { method: "PUT", token, body: { title: "Rechnung Training" } });
  const after = await (await call("/settings", { token })).json();
  assert.equal(after.title, "Rechnung Training");
  assert.equal(after.mappings["Ben Beispiel"].contactId, "c-muster", "Teil-Speichern darf Zuordnungen nicht löschen");

  const r = await call("/invoices", { method: "POST", token, body: {
    recipient: { contactId: "c-muster" }, lineItems: [{ type: "custom", name: "x", quantity: 1 }], von: "2026-11-01", bis: "2026-11-30" } });
  assert.equal(r.status, 200);
  const post = fake.calls.find((c) => c.method === "POST");
  assert.equal(post.auth, "Bearer lex-key");
  assert.deepEqual(post.params, {}, "Entwurf: darf nicht finalisieren");
  assert.equal(post.body.taxConditions.taxType, "vatfree");

  const list = await (await call("/invoices?kunde=Muster", { token })).json();
  assert.deepEqual(list.map((v) => v.nummer), ["RE0101"], "Namensfilter greift");
  assert.deepEqual((await (await call("/invoices?nummer=%230102", { token })).json()).map((v) => v.nummer), ["RE0102"], "#0102 -> RE0102");
  const pdf1 = await call("/invoices/i1/pdf", { token });
  assert.equal(pdf1.headers.get("content-type"), "application/pdf");
  assert.equal(await (await call("/invoices/i2/pdf", { token })).text(), "%PDF-1.4 i2"); // Fallback-Weg
});

test("API: Gutschrift mit Bezug und OSS-Fernverkauf", async () => {
  const { call, fake } = setup();
  const { token } = await (await call("/login", { method: "POST", body: { password: "geheim-123" } })).json();
  const r = await call("/credit-notes", { method: "POST", token, body: { precedingId: "i1", recipient: { name: "A" },
    lineItems: [{ type: "custom", name: "x", quantity: 1 }], voucherDate: "2026-11-30", taxMode: "gross" } });
  assert.equal(r.status, 200);
  const cn = fake.calls.find((c) => c.path === "/v1/credit-notes");
  assert.equal(cn.params.precedingSalesVoucherId, "i1");
  assert.equal(cn.body.shippingConditions, undefined);
  await call("/invoices", { method: "POST", token, body: { recipient: { name: "B", countryCode: "AT" },
    lineItems: [{}], taxMode: "gross", taxSubType: "distanceSales" } });
  const inv = fake.calls.filter((c) => c.path === "/v1/invoices" && c.method === "POST").at(-1);
  assert.deepEqual(inv.body.taxConditions, { taxType: "gross", taxSubType: "distanceSales" });
  assert.equal(inv.body.address.countryCode, "AT");
});

test("API: Lexware-Fehler werden verständlich weitergegeben", async () => {
  const { call } = setup();
  const { token } = await (await call("/login", { method: "POST", body: { password: "geheim-123" } })).json();
  const r = await call("/invoices", { method: "POST", token, body: { recipient: {}, lineItems: [{}] } });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /empfänger/i);
});

test("Einstellungen: jede Speicherung erhöht die Version (Schutz vor veralteten Kopien)", async () => {
  const { saveSettings, loadSettings } = await import("../lib/store.mjs");
  const a = await saveSettings({ title: "A" });
  const b = await saveSettings({ title: "B" });
  assert.equal(b.rev, a.rev + 1);
  assert.equal((await loadSettings()).rev, b.rev);
});
