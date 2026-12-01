// Zahler-Vorschläge aus bisherigen Lexware-Rechnungen.
// Trainingsrechnungen werden von Hand mit Anrede geschrieben („Herr/Frau/Familie …“),
// Shop-Rechnungen kommen als „Nachname, Vorname“ – daran unterscheiden wir sie.

const clean = (s) => String(s || "").toLocaleLowerCase("de").replace(/[.,()]/g, " ").replace(/\s+/g, " ").trim();
const SALUT = /^(herr|frau|familie|fam)\b/;

export function payerHints(names, invoices) {
  const result = {};
  for (const name of names) {
    const tokens = clean(name).split(" ").filter((t) => t.length >= 2);
    if (!tokens.length) continue;
    const first = tokens[0], last = tokens.length > 1 ? tokens.at(-1) : null;
    const scored = new Map();
    for (const inv of invoices) {
      const k = clean(inv.kunde);
      if (!k) continue;
      const words = k.split(" ");
      const hasLast = last && words.includes(last);
      const hasFirst = words.includes(first);
      const salut = SALUT.test(k);
      let score = 0;
      if (hasLast && hasFirst) score = 5;                    // „Frau Julia Test“ für „Julia Test“
      else if (hasLast && /^(familie|fam)\b/.test(k)) score = 4; // „Familie Probe“ für „Anna Probe“
      else if (hasLast && salut) score = 3;                  // „Herr Karl Demo“ für „Luca Demo“
      else if (!last && hasFirst && salut) score = 2;        // nur Vorname: „Herr Philip Fiktiv“ für „Philip“
      else continue;
      if (!salut && score < 5) continue;                     // Shop-Kunden nur bei vollem Namen
      if (salut) score += 1;
      const key = inv.kunde.replace(/\s+/g, " ").trim();
      const prev = scored.get(key);
      if (!prev) scored.set(key, { payer: key, score, nummer: inv.nummer, datum: inv.datum, anzahl: 1 });
      else { prev.anzahl++; if (inv.datum > prev.datum) Object.assign(prev, { nummer: inv.nummer, datum: inv.datum }); }
    }
    const list = [...scored.values()].sort((a, b) => b.score - a.score || b.datum.localeCompare(a.datum) || b.anzahl - a.anzahl);
    if (!list.length) continue;
    // Bei nur Vornamen: nur eindeutige Treffer vorschlagen
    const best = list[0];
    const tie = list.filter((x) => x.score === best.score).length > 1;
    result[name] = { ...best, sicher: best.score >= 4 && !tie, alternativen: list.slice(1, 4) };
  }
  return result;
}
