// Liest beliebige Stundenlisten-Dateien und liefert einheitlich Tabellenzeilen:
//   { rows: string[][], format }  – jede Zeile ist eine Liste von Zellen.
// Unterstützt: CSV/TXT, Excel (xlsx/xls/ods), Word (docx), PDF (mit Text, kein Scan).

const loaded = {};
function loadScript(src, globalName) {
  if (globalThis[globalName]) return Promise.resolve(globalThis[globalName]);
  loaded[src] ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve(globalThis[globalName]);
    s.onerror = () => reject(new Error(`Bibliothek konnte nicht geladen werden: ${src}`));
    document.head.append(s);
  });
  return loaded[src];
}

export class ReadError extends Error {}

const ext = (name) => (name.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";

/** Text (CSV) in Zeilen und Zellen zerlegen; Trennzeichen wird erkannt. */
export function csvToRows(text) {
  const lines = String(text).replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const sample = lines.slice(0, 40).join("\n");
  const count = (d) => (sample.match(new RegExp(d === "\t" ? "\t" : `\\${d}`, "g")) || []).length;
  const delim = [";", "\t", ","].sort((a, b) => count(b) - count(a))[0];
  return lines.map((line) => {
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === delim) { out.push(cur.trim()); cur = ""; }
      else cur += c;
    }
    out.push(cur.trim());
    return out;
  });
}

function decodeText(buf) {
  const t = new TextDecoder("utf-8").decode(buf);
  return t.includes("�") ? new TextDecoder("windows-1252").decode(buf) : t;
}

async function readExcel(buf) {
  const XLSX = await loadScript("/js/vendor/xlsx.full.min.js", "XLSX");
  const wb = XLSX.read(new Uint8Array(buf), { type: "array", cellDates: true });
  const rows = [];
  for (const name of wb.SheetNames) {
    const sheet = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: "", dateNF: "dd.mm.yyyy" });
    for (const r of sheet) rows.push(r.map((c) => String(c ?? "").trim()));
    rows.push([]);
  }
  return rows;
}

/** Word: Tabellenzeilen als Zellen, normale Absätze als einzelne Zeilen. */
async function readDocx(buf) {
  const { unzipSync, strFromU8 } = await import("./vendor/fflate.js");
  let xml;
  try { xml = strFromU8(unzipSync(new Uint8Array(buf), { filter: (f) => f.name === "word/document.xml" })["word/document.xml"]); }
  catch { throw new ReadError("Die Word-Datei konnte nicht geöffnet werden (nur .docx wird unterstützt)."); }
  if (!xml) throw new ReadError("Die Word-Datei enthält keinen Text.");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const text = (el) => [...el.getElementsByTagNameNS(W, "p")].map((p) =>
    [...p.getElementsByTagNameNS(W, "t")].map((t) => t.textContent).join("")).join(" ").trim();
  const rows = [];
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  for (const node of body.children) {
    if (node.localName === "tbl") {
      for (const tr of node.getElementsByTagNameNS(W, "tr")) {
        rows.push([...tr.children].filter((c) => c.localName === "tc").map(text));
      }
    } else if (node.localName === "p") {
      const t = text(node);
      if (t) rows.push(...csvToRows(t));
    }
  }
  return rows;
}

/**
 * PDF: Textstücke nach Zeilen (y) gruppieren und anhand von Lücken (x) in Zellen teilen.
 * Gescannte PDFs (nur Bild) enthalten keinen Text und können nicht gelesen werden.
 */
async function readPdf(buf) {
  const pdfjs = await loadScript("/js/vendor/pdf.min.js", "pdfjsLib");
  pdfjs.GlobalWorkerOptions.workerSrc = "/js/vendor/pdf.worker.min.js";
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  const rows = [];
  let chars = 0;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    rows.push(...pdfItemsToRows(content.items));
    chars += content.items.reduce((n, it) => n + (it.str || "").trim().length, 0);
  }
  if (chars < 10) {
    throw new ReadError("Das PDF enthält keinen lesbaren Text (vermutlich ein Scan/Foto). Bitte die Originaldatei (Excel/Word/PDF aus dem Programm) verwenden.");
  }
  return rows;
}

/** Exportiert für Tests: pdf.js-Textstücke -> Zeilen mit Zellen. */
export function pdfItemsToRows(items) {
  const parts = items
    .filter((it) => (it.str || "").trim())
    .map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width || it.str.length * 4,
                    h: Math.abs(it.transform[3]) || it.height || 10 }));
  parts.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of parts) {
    const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2.5, it.h * 0.35));
    if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map((l) => {
    l.items.sort((a, b) => a.x - b.x);
    const cells = [];
    let cur = null;
    for (const it of l.items) {
      const gap = cur ? it.x - cur.end : Infinity;
      if (cur && gap < Math.max(4, it.h * 0.6)) {
        cur.text += (gap > it.h * 0.15 && !cur.text.endsWith(" ") ? " " : "") + it.s;
        cur.end = it.x + it.w;
      } else {
        cur = { text: it.s, end: it.x + it.w };
        cells.push(cur);
      }
    }
    return cells.map((c) => c.text.replace(/\s+/g, " ").trim());
  });
}

/** Einstieg: Datei (File) -> { rows, format } */
export async function readAnyFile(file) {
  const buf = await file.arrayBuffer();
  const e = ext(file.name);
  const head = new Uint8Array(buf.slice(0, 5));
  const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46; // %PDF
  const isZip = head[0] === 0x50 && head[1] === 0x4b;                                         // PK
  const isOle = head[0] === 0xd0 && head[1] === 0xcf;                                         // altes .xls/.doc

  if (isPdf || e === "pdf") return { rows: await readPdf(buf), format: "PDF" };
  if (e === "docx" || (isZip && e !== "xlsx" && e !== "ods" && e !== "xlsm")) {
    try { return { rows: await readDocx(buf), format: "Word" }; }
    catch (err) { if (e === "docx") throw err; }
  }
  if (["xlsx", "xlsm", "xls", "ods", "numbers"].includes(e) || isZip || isOle) {
    if (e === "doc") throw new ReadError("Alte Word-Dateien (.doc) bitte als .docx oder PDF speichern.");
    return { rows: await readExcel(buf), format: "Excel" };
  }
  if (["jpg", "jpeg", "png", "heic", "webp"].includes(e)) {
    throw new ReadError("Fotos/Bilder können noch nicht gelesen werden. Bitte die Liste als PDF, Excel, Word oder CSV hochladen.");
  }
  return { rows: csvToRows(decodeText(buf)), format: "CSV/Text" };
}
