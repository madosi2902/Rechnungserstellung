// Liest Stundenlisten in (fast) beliebiger Form und baut daraus Rechnungen:
// eine Rechnung pro Spieler/Zahler, eine Position pro Termin.
// Eingabe sind Tabellenzeilen (aus CSV, Excel, Word oder PDF – siehe readers.js).
// Läuft im Browser und in Node (Tests).
import { csvToRows } from "./readers.js";

const ALIASES = {
  datum: ["datum", "date", "tag"],
  kunde: ["spieler", "kunde", "kundenname", "name", "namen", "teilnehmer", "schüler", "schueler", "spieler/in"],
  von: ["von", "beginn", "start", "uhrzeit von", "zeit von", "anfang"],
  bis: ["bis", "ende", "uhrzeit bis", "zeit bis"],
  uhrzeit: ["uhrzeit", "zeit", "zeitraum"],
  dauer: ["dauer (min)", "dauer", "minuten", "dauer_min", "min"],
  stunden: ["stunden", "std", "std.", "stunden (h)", "h", "anzahl std", "einheiten"],
  art: ["art", "tätigkeit", "taetigkeit", "leistung", "position", "training"],
  notiz: ["notiz", "bemerkung", "beschreibung", "kommentar", "info"],
  satz: ["stundensatz", "satz", "preis/std", "€/std"],
  betrag: ["betrag", "summe", "preis", "betrag (€)", "kosten", "€"],
};

export class TimesheetError extends Error {}

const norm = (s) => String(s ?? "").replace(/^﻿/, "").trim().toLowerCase();

export function parseNumber(v) {
  let s = String(v ?? "").replace(/[€\s]/g, "").replace(/eur$/i, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseDate(v, defaultYear) {
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(?:[A-Za-zÄÖÜäöü]{2,3}\.?,?\s*)?(\d{1,2})\.(\d{1,2})\.(\d{2,4})?$/);
  if (m && (m[3] || defaultYear)) {
    const y = !m[3] ? defaultYear : m[3].length === 2 ? `20${m[3]}` : m[3];
    const mo = Number(m[2]), d = Number(m[1]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

export const formatDateDE = (iso) => iso.split("-").reverse().join(".");

const TIME = /^([01]?\d|2[0-3])[.:]([0-5]\d)(?:\s*uhr)?$/i;
const RANGE = /^([01]?\d|2[0-3])[.:]([0-5]\d)\s*(?:-|–|bis)\s*([01]?\d|2[0-3])[.:]([0-5]\d)(?:\s*uhr)?$/i;
const ART = /training|einzel|gruppe|kurs|camp|stunde|probe|match/i;
const toMin = (h, m) => Number(h) * 60 + Number(m);
const fmtTime = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** Mehrere Spieler aus einem Namensfeld: "Clara,Nicolas,Jonathan Gostian", "Lisa u.Fabian Maierhofer" … */
export function splitPlayers(raw) {
  const s = String(raw || "").replace(/\s*(?:\bu\.|\bund\b|&|\+|\/)\s*/gi, ",");
  const parts = s.split(/[,;]/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (parts.length < 2) return parts;
  const last = parts.at(-1).split(" ");
  if (last.length >= 2) {
    const surname = last.at(-1);
    return parts.map((p) => (p.split(" ").length === 1 ? `${p} ${surname}` : p));
  }
  return parts;
}

/** Sucht eine Kopfzeile und liefert die Spaltenzuordnung. */
function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const cells = rows[i].map(norm);
    if (cells.filter(Boolean).length < 2) continue;
    const map = {};
    for (const [key, names] of Object.entries(ALIASES)) {
      const idx = cells.findIndex((c) => names.includes(c));
      if (idx >= 0 && !Object.values(map).includes(idx)) map[key] = idx;
    }
    const hasWhat = ["betrag", "satz", "dauer", "stunden", "von", "uhrzeit"].some((k) => k in map);
    if ("datum" in map && "kunde" in map && hasWhat) {
      return { index: i, map, width: cells.length, filled: cells.filter(Boolean).length };
    }
  }
  return null;
}

/** Inhaltliche Erkennung, wenn Zellen nicht zur Kopfzeile passen (z. B. PDF ohne leere Zellen). */
function classify(cells, defaultYear) {
  const r = { texts: [] };
  const times = [];
  for (const raw of cells) {
    const c = String(raw ?? "").trim();
    if (!c) continue;
    const d = parseDate(c, defaultYear);
    if (d && !r.datum) { r.datum = d; continue; }
    const rg = c.match(RANGE);
    if (rg) { times.push(toMin(rg[1], rg[2]), toMin(rg[3], rg[4])); continue; }
    if (TIME.test(c)) { const m = c.match(TIME); times.push(toMin(m[1], m[2])); continue; }
    if (/€|eur\b/i.test(c) && parseNumber(c) != null) { r.betrag = parseNumber(c); continue; }
    const n = parseNumber(c);
    if (n != null) { (r.zahlen ||= []).push(n); continue; }
    if (/[A-Za-zÄÖÜäöüß]/.test(c)) r.texts.push(c);
  }
  if (times.length >= 2) { r.von = times[0]; r.bis = times[1]; }
  return r;
}

/**
 * Tabellenzeilen -> Einträge.
 * Ergebnis: { entries, warnings, meta, fileTotal, sum, needsPrices }
 * Einträge ohne Betrag werden pro Spieler aufgeteilt (betrag = null) und über applyPrices bepreist.
 */
export function parseRows(rows, { defaultYear } = {}) {
  rows = rows.map((r) => (Array.isArray(r) ? r : [r]).map((c) => String(c ?? "").trim()));
  const header = findHeader(rows);
  const meta = { kopf: [] };
  const startAt = header ? header.index + 1 : 0;
  for (const r of rows.slice(0, header ? header.index : 0)) {
    const line = r.filter(Boolean).join(" ");
    const m = line.match(/Zeitraum:\s*(\S+)\s*bis\s*(\S+)/i);
    if (m) meta.zeitraum = { von: parseDate(m[1]), bis: parseDate(m[2]) };
    if (line) meta.kopf.push(line);
  }
  const yearHint = defaultYear || (meta.kopf.join(" ").match(/\b(20\d{2})\b/) || [])[1];
  const entries = [], warnings = [];
  let fileTotal = null, lastDatum = null, needsPrices = false;

  for (let i = startAt; i < rows.length; i++) {
    const c = rows[i];
    if (!c.some(Boolean)) continue;
    if (/^(gesamt|summe)/i.test(c.find(Boolean) || "")) {
      fileTotal = parseNumber([...c].reverse().find((x) => parseNumber(x) != null));
      continue;
    }
    // Kopfzeile auf Folgeseiten (PDF) überspringen
    if (header && c.map(norm).filter((x) => Object.values(ALIASES).some((a) => a.includes(x))).length >= 2) continue;

    let datum, kunde, minuten = null, betrag = null, art = "", notiz = "", von = null, bis = null, satz = null;
    const mapped = header && c.length >= header.filled && c.length <= header.width + 2;
    if (mapped) {
      const get = (k) => (k in header.map ? c[header.map[k]] ?? "" : "");
      datum = parseDate(get("datum"), yearHint);
      kunde = get("kunde");
      art = get("art"); notiz = get("notiz");
      minuten = parseNumber(get("dauer"));
      if (minuten == null && get("stunden")) minuten = Math.round((parseNumber(get("stunden")) ?? 0) * 60);
      const tv = get("von").match(TIME), tb = get("bis").match(TIME), rg = get("uhrzeit").match(RANGE);
      if (tv && tb) { von = toMin(tv[1], tv[2]); bis = toMin(tb[1], tb[2]); }
      else if (rg) { von = toMin(rg[1], rg[2]); bis = toMin(rg[3], rg[4]); }
      betrag = get("betrag") ? parseNumber(get("betrag")) : null;
      satz = parseNumber(get("satz"));
    } else {
      const r = classify(c, yearHint);
      datum = r.datum; von = r.von ?? null; bis = r.bis ?? null; betrag = r.betrag ?? null;
      const arts = r.texts.filter((t) => ART.test(t) && splitPlayers(t).length === 1 && t.split(" ").length <= 3);
      const names = r.texts.filter((t) => !arts.includes(t));
      kunde = names[0] || ""; art = arts[0] || ""; notiz = names.slice(1).join(" – ");
      const small = (r.zahlen || []).find((n) => n > 0 && n <= 12);
      if (header && ("stunden" in header.map) && small != null) minuten = Math.round(small * 60);
      else if (header && ("dauer" in header.map)) minuten = (r.zahlen || []).find((n) => n >= 10 && n <= 600) ?? null;
    }
    if (von != null && bis != null && bis > von && (minuten == null || minuten === 0)) minuten = bis - von;
    datum ||= lastDatum;
    kunde = String(kunde || "").replace(/\s+/g, " ").trim();
    const hasWork = minuten || von != null || betrag != null;
    if (!datum || !kunde || !hasWork) {
      if (datum || (kunde && hasWork)) warnings.push(`Zeile ${i + 1} übersprungen (${!datum ? "kein Datum" : !kunde ? "kein Name" : "keine Zeit/Betrag"}): ${c.filter(Boolean).join(" ").slice(0, 60)}`);
      if (datum) lastDatum = datum;
      continue;
    }
    lastDatum = datum;
    if ((betrag == null || betrag === 0) && satz && minuten) betrag = round2(satz * minuten / 60);
    const zeit = von != null && bis != null ? `${fmtTime(von)}–${fmtTime(bis)}` : "";
    if (betrag != null) {
      entries.push({ datum, kunde, minuten: minuten ?? 0, art: art || "Training", notiz, betrag, zeit, zeile: i + 1 });
      continue;
    }
    // Ohne Betrag: pro Spieler aufteilen, Preis kommt aus der Preisliste
    needsPrices = true;
    const spieler = splitPlayers(kunde);
    for (const sp of spieler) {
      const andere = spieler.filter((x) => x !== sp);
      entries.push({ datum, kunde: sp, minuten: minuten ?? 60, gruppe: spieler.length, zeit, zeile: i + 1,
                     art: art || (spieler.length === 1 ? "Einzeltraining" : `Gruppentraining (${spieler.length} Pers.)`),
                     notiz: [andere.length ? `mit ${andere.join(", ")}` : "", notiz].filter(Boolean).join(" – "),
                     betrag: null });
    }
  }
  if (!entries.length) {
    throw new TimesheetError("In der Datei wurden keine Termine erkannt. Erwartet werden Zeilen mit Datum, Name und Uhrzeit/Dauer oder Betrag.");
  }
  const sum = round2(entries.reduce((s, e) => s + (e.betrag || 0), 0));
  if (fileTotal != null && !needsPrices && Math.abs(fileTotal - sum) > 0.01) {
    warnings.push(`Achtung: Summe der Einträge (${sum.toFixed(2)} €) weicht von „Gesamt“ (${fileTotal.toFixed(2)} €) ab.`);
  }
  return { entries, warnings, meta, fileTotal, sum, needsPrices };
}

/** CSV-Text -> Einträge (für CSV-Dateien und Tests). */
export function parseTimesheet(text, opts) {
  return parseRows(csvToRows(text), opts);
}

/** Standard-Preise pro Person und Stunde nach Gruppengröße (in den Einstellungen änderbar). */
export const DEFAULT_PRICES = { 1: 52, 2: 27, 3: 19, 4: 19 };

/** Setzt Beträge für Einträge ohne Preis: Preis pro Person/Stunde je Gruppengröße × Dauer. */
export function applyPrices(parsed, prices = DEFAULT_PRICES) {
  const rate = (n) => Number(prices[n] ?? prices[Math.max(...Object.keys(prices).map(Number).filter((k) => k <= n))] ?? 0);
  for (const e of parsed.entries) {
    if (e.gruppe) e.betrag = round2(rate(e.gruppe) * (e.minuten || 60) / 60);
  }
  parsed.sum = round2(parsed.entries.reduce((s, e) => s + (e.betrag || 0), 0));
  return parsed;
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
export function toLineItems(group, { taxMode = "gross", taxRate = 19, zusatz = "" } = {}) {
  const rate = taxMode === "vatfree" ? 0 : taxRate;
  const priceKey = taxMode === "net" ? "netAmount" : "grossAmount";
  return group.entries.map((e) => {
    const name = `${e.art} am ${formatDateDE(e.datum)}${e.zeit ? `, ${e.zeit} Uhr` : ""}${e.minuten ? ` (${e.minuten} Min.)` : ""}`;
    const multi = group.namen.length > 1 || e.kunde !== group.kunde;
    const desc = [zusatz, multi ? `Spieler: ${e.kunde}` : "", e.notiz].filter(Boolean).join(" – ");
    const item = {
      type: "custom", name, quantity: 1, unitName: "Einheit",
      unitPrice: { currency: "EUR", [priceKey]: e.betrag, taxRatePercentage: rate },
    };
    if (taxMode === "vatfree") item.unitPrice = { currency: "EUR", netAmount: e.betrag, taxRatePercentage: 0 };
    if (desc) item.description = desc;
    return item;
  });
}
