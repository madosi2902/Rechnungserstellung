// Rechnungsempfänger (Zahler): mehrere Spieler – z. B. Geschwister – zahlt eine Person.
// settings.payers   = { id: { name, contactId?, contactName?, street?, zip?, city? } }
// settings.mappings = { "Name aus der Stundenliste": payerId }

export const newPayerId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Ältere Zuordnungen ({contactId, name} je Spieler) in Empfänger umwandeln. */
export function migrate(settings) {
  const payers = { ...(settings.payers || {}) };
  const mappings = {};
  const byContact = {};
  for (const p of Object.entries(payers)) if (p[1].contactId) byContact[p[1].contactId] = p[0];
  for (const [name, m] of Object.entries(settings.mappings || {})) {
    if (typeof m === "string") { if (payers[m]) mappings[name] = m; continue; }
    if (!m?.contactId) continue;
    let id = byContact[m.contactId];
    if (!id) {
      id = newPayerId();
      payers[id] = { name: m.name, contactId: m.contactId, contactName: m.name };
      byContact[m.contactId] = id;
    }
    mappings[name] = id;
  }
  return { ...settings, payers, mappings };
}

export function payerOf(settings, name) {
  const id = settings.mappings?.[name];
  return typeof id === "string" && settings.payers?.[id] ? { id, ...settings.payers[id] } : null;
}

/** Nachname eines Eintrags; bei "Elias Wagner Benjamin Wagner" → "Wagner". Nur Vorname → null. */
export function lastName(name) {
  const t = String(name).trim().split(/\s+/);
  return t.length < 2 ? null : t.at(-1);
}

/**
 * Familien-Vorschläge: noch nicht zugeordnete Rechnungen mit gleichem Nachnamen.
 * Liefert [{ nachname, namen: [...], groups: [...] }].
 */
export function familySuggestions(groups, dismissed = []) {
  const buckets = new Map();
  for (const g of groups) {
    if (g.payerId) continue;
    const ln = lastName(g.kunde);
    if (!ln) continue;
    const k = ln.toLocaleLowerCase("de");
    if (dismissed.includes(k)) continue;
    if (!buckets.has(k)) buckets.set(k, { nachname: ln, groups: [] });
    buckets.get(k).groups.push(g);
  }
  return [...buckets.values()]
    .filter((b) => b.groups.length > 1)
    .map((b) => ({ ...b, namen: b.groups.flatMap((g) => g.namen) }))
    .sort((a, b) => b.groups.length - a.groups.length || a.nachname.localeCompare(b.nachname, "de"));
}

/** Weist alle Namen einem Empfänger zu (legt ihn bei Bedarf an). Gibt neue Settings + id zurück. */
export function assignNames(settings, names, { payerId, payer } = {}) {
  const payers = { ...settings.payers };
  const id = payerId || newPayerId();
  payers[id] = { ...(payers[id] || {}), ...(payer || {}) };
  const mappings = { ...settings.mappings };
  for (const n of names) mappings[n] = id;
  return { settings: cleanup({ ...settings, payers, mappings }), id };
}

export function unassignName(settings, name) {
  const mappings = { ...settings.mappings };
  delete mappings[name];
  return cleanup({ ...settings, mappings });
}

export function deletePayer(settings, id) {
  const payers = { ...settings.payers };
  delete payers[id];
  const mappings = Object.fromEntries(Object.entries(settings.mappings).filter(([, v]) => v !== id));
  return { ...settings, payers, mappings };
}

/** Entfernt Empfänger ohne Spieler und ohne eigene Daten (Name genügt nicht). */
function cleanup(settings) {
  const used = new Set(Object.values(settings.mappings));
  const payers = Object.fromEntries(Object.entries(settings.payers)
    .filter(([id, p]) => used.has(id) || p.contactId || p.street));
  return { ...settings, payers };
}

/** Rechnungsadresse für den Server. */
export function recipientOf(group) {
  const p = group.payer;
  if (p?.contactId) return { contactId: p.contactId };
  return { name: group.kunde, street: p?.street || undefined, zip: p?.zip || undefined, city: p?.city || undefined };
}
