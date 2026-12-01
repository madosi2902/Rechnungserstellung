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

/** Mehrere Spieler aus einem Namensfeld: "Clara,Nico,Jonas Probe", "Lisa u.Tom Muster" … */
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
  const DATE_IN = /\b(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})?)(?=\s|$|,)/;
  const RANGE_IN = /\b([01]?\d|2[0-3])[.:]([0-5]\d)\s*(?:-|–|bis)\s*([01]?\d|2[0-3])[.:]([0-5]\d)(?:\s*uhr)?/i;
  const TIME_IN = /\b([01]?\d|2[0-3])[.:]([0-5]\d)\s*uhr\b/i;
  for (const raw of cells) {
    let c = String(raw ?? "").trim();
    if (!c) continue;
    if (TIME.test(c)) { const m = c.match(TIME); times.push(toMin(m[1], m[2])); continue; }
    if (/€|eur\b/i.test(c) && parseNumber(c) != null) { r.betrag = parseNumber(c); continue; }
    const n = parseNumber(c);
    if (n != null && !parseDate(c, defaultYear)) { (r.zahlen ||= []).push(n); continue; }
    // Datum, Zeitspanne oder Uhrzeit auch innerhalb einer Zelle finden
    const dm = !r.datum && c.match(DATE_IN);
    if (dm) { const d = parseDate(dm[1], defaultYear); if (d) { r.datum = d; c = c.replace(dm[0], " "); } }
    const rg = c.match(RANGE_IN);
    if (rg) { times.push(toMin(rg[1], rg[2]), toMin(rg[3], rg[4])); c = c.replace(rg[0], " "); }
    else { const tm = c.match(TIME_IN); if (tm) { times.push(toMin(tm[1], tm[2])); c = c.replace(tm[0], " "); } }
    c = c.replace(/\s+/g, " ").replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, "").trim();
    if (/[A-Za-zÄÖÜäöüß]{2,}/.test(c) && !/^uhr$/i.test(c)) r.texts.push(c);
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
                     mit: andere.join(", "), notiz, betrag: null });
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

export const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Preise pro Person und 60 Minuten (brutto) nach Kategorie und Gruppengröße –
 * aus den Lexware-Artikeln „Einzelunterricht/2er/3er/4er Training Kat. A/B/C“.
 * In der App unter Einstellungen änderbar.
 */
export const DEFAULT_PRICES = {
  A: { 1: 52, 2: 27, 3: 19, 4: 19 },
  B: { 1: 45, 2: 25, 3: 17, 4: 13 },
  C: { 1: 0, 2: 22, 3: 14, 4: 11 },
};

/** Bezeichnungen wie die Lexware-Artikel („2er Training Kat. B“ / „2er Gruppentraining Kategorie B“). */
export const trainingLabel = (n, kat) =>
  n === 1 ? `Einzelunterricht Kat. ${kat}` : n >= 4 ? `${Math.min(n, 9)}er Gruppentraining Kat. ${kat}` : `${n}er Training Kat. ${kat}`;
export const trainingText = (n, kat) =>
  n === 1 ? `Einzelunterricht Kat. ${kat}` : `${Math.min(n, 9)}er Gruppentraining Kategorie ${kat}`;

/** Setzt Beträge für Einträge ohne Preis: Preis pro Person/Stunde je Gruppengröße × Dauer. */
export function applyPrices(parsed, table = DEFAULT_PRICES, kategorie = "B") {
  const prices = table[kategorie] || DEFAULT_PRICES[kategorie] || {};
  const sizes = Object.keys(prices).map(Number).sort((x, y) => x - y);
  const rate = (n) => Number(prices[n] ?? prices[sizes.filter((k) => k <= n).at(-1)] ?? 0);
  parsed.missingPrices = [];
  for (const e of parsed.entries) {
    if (!e.gruppe) continue;
    const r = rate(e.gruppe);
    if (!r) parsed.missingPrices.push(e.gruppe);
    e.betrag = round2(r * (e.minuten || 60) / 60);
    e.art = trainingLabel(e.gruppe, kategorie);
    e.artText = trainingText(e.gruppe, kategorie);
  }
  parsed.missingPrices = [...new Set(parsed.missingPrices)];
  parsed.sum = round2(parsed.entries.reduce((s, e) => s + (e.betrag || 0), 0));
  return parsed;
}

/**
 * Gruppiert Einträge zu Rechnungen – eine pro Rechnungsempfänger.
 * mappings: { "Name aus Liste": payerId } mit payers: { payerId: { name, contactId, ... } }.
 * Mehrere Namen (z. B. Geschwister) mit demselben Empfänger landen auf einer Rechnung.
 * Ältere Form { "Name": { contactId, name } } wird ebenfalls verstanden.
 * Ohne Zuordnung wird der Name aus der Liste als Empfänger verwendet.
 */
export function groupByCustomer(entries, { von, bis, mappings = {}, payers = {} } = {}) {
  const groups = new Map();
  // Name aus der Liste = Name eines gespeicherten Zahlers (z. B. Vater spielt selbst) -> gleicher Zahler
  const byName = new Map(Object.entries(payers).map(([id, p]) => [String(p.name || "").toLocaleLowerCase("de"), id]));
  for (const e of entries) {
    if (von && e.datum < von) continue;
    if (bis && e.datum > bis) continue;
    const m = mappings[e.kunde] ?? byName.get(e.kunde.toLocaleLowerCase("de"));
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

/**
 * Rechnungspositionen für Lexware aus einer Gruppe.
 * sammeln=true: gleiche Leistungen zusammenfassen wie bisher in Lexware üblich:
 *   „4 × 2er Training Kat. B – 2er Gruppentraining Kategorie B á 60 Min am 05.10., 12.10., …“
 * sammeln=false: eine Position pro Termin.
 */
export function toLineItems(group, { taxMode = "gross", taxRate = 19, zusatz = "", sammeln = false } = {}) {
  const rate = taxMode === "vatfree" ? 0 : taxRate;
  const price = (b) => (taxMode === "vatfree" ? { currency: "EUR", netAmount: b, taxRatePercentage: 0 }
    : { currency: "EUR", [taxMode === "net" ? "netAmount" : "grossAmount"]: b, taxRatePercentage: rate });
  // „Spieler: …“ nur, wenn mehrere Spieler oder der Spieler nicht der Rechnungsempfänger selbst ist
  const lc = (x) => String(x || "").toLocaleLowerCase("de");
  const multi = group.namen.length > 1 || group.entries.some((e) => !lc(group.kunde).includes(lc(e.kunde)));
  if (sammeln) {
    const buckets = new Map();
    for (const e of group.entries) {
      const key = [e.art, e.minuten, e.betrag, e.notiz || ""].join("|");
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(e);
    }
    return [...buckets.values()].map((list) => {
      const e = list[0];
      const tage = [...new Set(list.map((x) => { const [, m, d] = x.datum.split("-"); return `${d}.${m}.`; }))];
      const spieler = [...new Set(list.map((x) => x.kunde))];
      const text = `${e.artText || e.art}${e.minuten ? ` á ${e.minuten} Min` : ""} am ${tage.join(", ")}`;
      const desc = [zusatz, text, multi ? `Spieler: ${spieler.join(", ")}` : "", e.notiz].filter(Boolean).join(" – ");
      return { type: "custom", name: e.art, description: desc, quantity: list.length, unitName: "Stück", unitPrice: price(e.betrag) };
    });
  }
  return group.entries.map((e) => {
    const name = `${e.art} am ${formatDateDE(e.datum)}${e.zeit ? `, ${e.zeit} Uhr` : ""}${e.minuten ? ` (${e.minuten} Min.)` : ""}`;
    const desc = [zusatz, multi ? `Spieler: ${e.kunde}` : "", e.mit ? `mit ${e.mit}` : "", e.notiz].filter(Boolean).join(" – ");
    const item = { type: "custom", name, quantity: 1, unitName: "Einheit", unitPrice: price(e.betrag) };
    if (desc) item.description = desc;
    return item;
  });
}
