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
};

async function blobStore() {
  try {
    const { getStore } = await import("@netlify/blobs");
    return getStore("rechnungs-app");
  } catch {
    return null;
  }
}

export async function loadSettings() {
  const store = await blobStore();
  let data = null;
  try {
    data = store ? await store.get("settings", { type: "json" }) : memory.get("settings");
  } catch {
    data = memory.get("settings");
  }
  return { ...DEFAULT_SETTINGS, ...(data || {}) };
}

export async function saveSettings(settings) {
  // Mit dem gespeicherten Stand zusammenführen: fehlende Felder bleiben erhalten.
  const clean = { ...(await loadSettings()), ...settings };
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
