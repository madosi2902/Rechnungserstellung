// Hilfsfunktion für Tests: PDF in Node mit pdf.js lesen und wie im Browser in Zeilen zerlegen.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pdfItemsToRows } from "../public/js/readers.js";
const require = createRequire(import.meta.url);

export async function pdfRows(path) {
  const pdfjs = require("pdfjs-dist/legacy/build/pdf.js");
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), isEvalSupported: false }).promise;
  const rows = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const c = await (await pdf.getPage(p)).getTextContent();
    rows.push(...pdfItemsToRows(c.items));
  }
  return rows;
}
