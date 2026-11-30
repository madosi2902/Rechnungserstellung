// Liest die Abrechnungs-CSV (z. B. "Tennisbase Coach - Abrechnung") und baut daraus
// Rechnungen: eine Rechnung pro Spieler/Kunde, eine Position pro Termin.
// Läuft im Browser und in Node (Tests).

const ALIASES = {
  datum: ["datum", "date", "tag"],
  kunde: ["spieler", "kunde", "kundenname", "name", "teilnehmer"],
  dauer: ["dauer (min)", "dauer", "minuten", "dauer_min"],
  stunden: ["stunden", "std", "stunden (h)"],
  art: ["art", "tätigkeit", "taetigkeit", "leistung", "position"],
  notiz: ["notiz", "bemerkung", "beschreibung", "kommentar"],
  satz: ["stundensatz", "satz", "preis/std"],
  betrag: ["betrag", "summe", "preis", "betrag (€)"],
};

export class TimesheetError extends Error {}

const norm = (s) => String(s ?? "").replace(/^﻿/, "").trim().toLowerCase();

export function parseNumber(v) {
  let s = String(v ?? "").replace(/[€\s]/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseDate(v) {
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  return null;
}

export const formatDateDE = (iso) => iso.split("-").reverse().join(".");

function splitLine(line, delim) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

/** Sucht die Kopfzeile (überspringt Vorspann wie "Zeitraum: ..."). */
function findHeader(lines) {
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    for (const d of [";", ",", "\t"]) {
      const cells = splitLine(lines[i], d).map(norm);
      if (cells.length < 3) continue;
      const map = {};
      for (const [key, names] of Object.entries(ALIASES)) {
        const idx = cells.findIndex((c) => names.includes(c));
        if (idx >= 0) map[key] = idx;
      }
      if ("datum" in map && "kunde" in map && ("betrag" in map || "satz" in map)) {
        return { index: i, delim: d, map };
      }
    }
  }
  throw new TimesheetError(
    "Keine Kopfzeile gefunden. Erwartet werden Spalten wie Datum; Spieler; Dauer (Min); Art; Betrag.");
}

/** CSV-Text -> Liste von Einträgen {datum, kunde, minuten, art, notiz, betrag, zeile}. */
export function parseTimesheet(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const meta = {};
  const { index, delim, map } = findHeader(lines);
  for (const l of lines.slice(0, index)) {
    const m = l.match(/^Zeitraum:\s*(\S+)\s*bis\s*(\S+)/i);
    if (m) meta.zeitraum = { von: parseDate(m[1]), bis: parseDate(m[2]) };
  }
  const entries = [], warnings = [];
  let fileTotal = null;
  for (let i = index + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const c = splitLine(lines[i], delim);
    const get = (k) => (k in map ? c[map[k]] ?? "" : "");
    if (/^gesamt|^summe/i.test(c[0])) {
      fileTotal = parseNumber(c.filter(Boolean).at(-1));
      continue;
    }
    const datum = parseDate(get("datum"));
    const kunde = get("kunde").replace(/\s+/g, " ").trim();
    if (!datum || !kunde) {
      warnings.push(`Zeile ${i + 1} übersprungen (kein Datum/Name): ${lines[i].slice(0, 60)}`);
      continue;
    }
    let minuten = parseNumber(get("dauer"));
    if (minuten == null && "stunden" in map) minuten = Math.round((parseNumber(get("stunden")) ?? 0) * 60);
    let betrag = parseNumber(get("betrag"));
    const satz = parseNumber(get("satz"));
    if ((betrag == null || betrag === 0) && satz && minuten) betrag = Math.round(satz * minuten / 60 * 100) / 100;
    if (betrag == null) {
      warnings.push(`Zeile ${i + 1}: kein Betrag – übersprungen`);
      continue;
    }
    entries.push({ datum, kunde, minuten: minuten ?? 0, art: get("art") || "Training",
                   notiz: get("notiz"), betrag, zeile: i + 1 });
  }
  if (!entries.length) throw new TimesheetError("Die Datei enthält keine Einträge.");
  const sum = round2(entries.reduce((s, e) => s + e.betrag, 0));
  if (fileTotal != null && Math.abs(fileTotal - sum) > 0.01) {
    warnings.push(`Achtung: Summe der Einträge (${sum.toFixed(2)} €) weicht von „Gesamt“ (${fileTotal.toFixed(2)} €) ab.`);
  }
  return { entries, warnings, meta, fileTotal, sum };
}

export const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Gruppiert Einträge zu Rechnungen – eine pro Rechnungsempfänger.
 * mappings: { "Name aus Liste": payerId } mit payers: { payerId: { name, contactId, ... } }.
 * Mehrere Namen (z. B. Geschwister) mit demselben Empfänger landen auf einer Rechnung.
 * Ältere Form { "Name": { contactId, name } } wird ebenfalls verstanden.
 * Ohne Zuordnung wird der Name aus der Liste als Empfänger verwendet.
 */
export function groupByCustomer(entries, { von, bis, mappings = {}, payers = {} } = {}) {
  const groups = new Map();
  for (const e of entries) {
    if (von && e.datum < von) continue;
    if (bis && e.datum > bis) continue;
    const m = mappings[e.kunde];
    const payerId = typeof m === "string" && payers[m] ? m : null;
    const payer = payerId ? payers[payerId] : (m?.contactId ? { name: m.name, contactId: m.contactId } : null);
    const key = payerId ? `p:${payerId}` : payer ? `c:${payer.contactId}` : `n:${e.kunde}`;
    if (!groups.has(key)) {
      groups.set(key, { key, kunde: payer?.name || e.kunde, contactId: payer?.contactId || null,
                        payerId, payer, namen: new Set(), entries: [] });
    }
    const g = groups.get(key);
    g.namen.add(e.kunde);
    g.entries.push(e);
  }
  return [...groups.values()]
    .map((g) => {
      g.entries.sort((a, b) => a.datum.localeCompare(b.datum));
      return { ...g, namen: [...g.namen], summe: round2(g.entries.reduce((s, e) => s + e.betrag, 0)),
               von: g.entries[0].datum, bis: g.entries.at(-1).datum };
    })
    .sort((a, b) => a.kunde.localeCompare(b.kunde, "de"));
}

/** Rechnungspositionen für Lexware aus einer Gruppe. */
export function toLineItems(group, { taxMode = "gross", taxRate = 19 } = {}) {
  const rate = taxMode === "vatfree" ? 0 : taxRate;
  const priceKey = taxMode === "net" ? "netAmount" : "grossAmount";
  return group.entries.map((e) => {
    const name = `${e.art} am ${formatDateDE(e.datum)}${e.minuten ? ` (${e.minuten} Min.)` : ""}`;
    const multi = group.namen.length > 1 || e.kunde !== group.kunde;
    const desc = [multi ? `Spieler: ${e.kunde}` : "", e.notiz].filter(Boolean).join(" – ");
    const item = {
      type: "custom", name, quantity: 1, unitName: "Einheit",
      unitPrice: { currency: "EUR", [priceKey]: e.betrag, taxRatePercentage: rate },
    };
    if (taxMode === "vatfree") item.unitPrice = { currency: "EUR", netAmount: e.betrag, taxRatePercentage: 0 };
    if (desc) item.description = desc;
    return item;
  });
}
