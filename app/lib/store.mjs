// Einstellungen + Namenszuordnungen dauerhaft speichern (Netlify Blobs).
// Lokal (Tests/Entwicklung) wird ein Speicher im Arbeitsspeicher verwendet.

const memory = new Map();

export const DEFAULT_SETTINGS = {
  taxMode: "gross",          // gross = Beträge sind Brutto inkl. 19 % | net | vatfree = Kleinunternehmer
  taxRate: 19,
  title: "Rechnung",
  intro: "Vielen Dank für Ihr Training. Wir berechnen Ihnen folgende Einheiten:",
  remark: "Bitte überweisen Sie den Betrag innerhalb von 14 Tagen. Sportliche Grüße!",
  payers: {},                // Rechnungsempfänger: id -> { name, contactId?, street?, zip?, city? }
  mappings: {},              // "Name aus Liste" -> payerId
  dismissed: [],             // abgelehnte Familien-Vorschläge (Nachnamen)
  kategorie: "B",
  sammelpositionen: true,    // gleiche Leistungen als eine Position mit Datumsliste (wie bisherige Rechnungen)            // Preiskategorie für Listen ohne Preise
  preise: {                  // brutto pro Person / 60 Min. (aus Lexware-Artikeln)
    A: { 1: 52, 2: 27, 3: 19, 4: 19 },
    B: { 1: 45, 2: 25, 3: 17, 4: 13 },
    C: { 1: 0, 2: 22, 3: 14, 4: 11 },
  },
};

async function blobStore() {
  try {
    const { getStore } = await import("@netlify/blobs");
    // "strong": nach dem Speichern immer den neuesten Stand lesen (sonst ~2 s veraltete Kopien)
    return getStore({ name: "rechnungs-app", consistency: "strong" });
  } catch {
    return null;
  }
}

export async function loadSettings() {
  const store = await blobStore();
  let data = null;
  try {
    data = store ? await store.get("settings", { type: "json", consistency: "strong" }) : memory.get("settings");
  } catch {
    data = memory.get("settings");
  }
  return { ...DEFAULT_SETTINGS, ...(data || {}) };
}

export async function saveSettings(settings) {
  // Mit dem gespeicherten Stand zusammenführen: fehlende Felder bleiben erhalten.
  const current = await loadSettings();
  const clean = { ...current, ...settings, rev: (Number(current.rev) || 0) + 1 };
  if (!["gross", "net", "vatfree"].includes(clean.taxMode)) clean.taxMode = "gross";
  if (![0, 7, 19].includes(Number(clean.taxRate))) clean.taxRate = 19;
  const store = await blobStore();
  try {
    if (store) await store.setJSON("settings", clean);
    else memory.set("settings", clean);
  } catch {
    memory.set("settings", clean);
  }
  return clean;
}
