import { applyPrices, DEFAULT_PRICES, formatDateDE, groupByCustomer, parseRows, toLineItems } from "./timesheet.js";
import { readAnyFile } from "./readers.js";
import { assignNames, deletePayer, familySuggestions, lastName, migrate, recipientOf, unassignName } from "./payers.js";

// ---------------------------------------------------------------- Hilfsmittel
const $view = document.getElementById("view");
const $tabs = document.getElementById("tabs");
const $sheet = document.getElementById("sheet");
const $toast = document.getElementById("toast");
const euro = (n) => (n ?? 0).toLocaleString("de-DE", { style: "currency", currency: "EUR" });

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (["value", "checked", "selected", "disabled"].includes(k) || (k in el && typeof v !== "string")) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

function toast(text, ms = 2600) {
  $toast.textContent = text;
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), ms);
}

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

async function api(path, { method = "GET", body, raw = false } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${store.get("token") || ""}`,
               ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && path !== "/login") { store.set("token", null); showLogin(); throw new Error("Bitte neu anmelden"); }
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e.error || `Fehler ${res.status}`);
  }
  return raw ? res : res.json();
}

function openSheet(...content) {
  const card = $sheet.firstElementChild;
  card.replaceChildren(...content.flat().filter((x) => x != null && x !== false && x !== ""));
  $sheet.hidden = false;
}
const closeSheet = () => { $sheet.hidden = true; };
$sheet.addEventListener("click", (e) => { if (e.target === $sheet) closeSheet(); });

async function saveOrShare(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(blob);
  h("a", { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60e3);
}

// -------------------------------------------------------------------- Zustand
const state = {
  tab: "import",
  settings: null,
  sheet: null,      // geparste Stundenliste
  fileName: "",
  von: "", bis: "",
  excluded: new Set(),
  results: null,
};

async function ensureSettings() {
  if (!state.settings) state.settings = migrate(await api("/settings"));
  return state.settings;
}
// Nur die geänderten Felder senden – der Server führt sie mit dem gespeicherten Stand zusammen.
async function saveSettings(patch) {
  state.settings = migrate(await api("/settings", { method: "PUT", body: patch }));
}
// Änderungen an Zahlern immer auf dem neuesten Stand ausführen (andere Geräte könnten gespeichert haben).
async function mutate(fn) {
  let fresh = migrate(await api("/settings"));
  // Falls der Server (noch) einen älteren Stand liefert als den, den wir schon haben: eigenen nehmen
  if ((Number(fresh.rev) || 0) < (Number(state.settings?.rev) || 0)) fresh = state.settings;
  const next = fn(fresh);
  await saveSettings({ payers: next.payers, mappings: next.mappings, dismissed: next.dismissed });
}

// ---------------------------------------------------------------------- Login
async function showLogin() {
  $tabs.hidden = true;
  let status = {};
  try { status = await (await fetch("/api/status")).json(); } catch {}
  const pw = h("input", { type: "password", autocomplete: "current-password", placeholder: "Passwort" });
  const err = h("div");
  const form = h("form", { class: "card", onsubmit: async (e) => {
    e.preventDefault();
    try {
      const { token } = await api("/login", { method: "POST", body: { password: pw.value } });
      store.set("token", token);
      start();
    } catch (ex) { err.replaceChildren(h("div", { class: "msg err" }, ex.message)); }
  } },
    h("h2", {}, "Anmelden"),
    h("p", { class: "muted small" }, "Verbindung zu eurem Lexware Office Konto."),
    err, h("div", { class: "field" }, pw), h("button", { class: "btn" }, "Anmelden"));
  const warn = status.ready === false && h("div", { class: "msg warn" },
    "Die App ist noch nicht fertig eingerichtet: ",
    !status.passwordSet && "APP_PASSWORD fehlt. ", !status.lexwareKeySet && "LEXWARE_API_KEY fehlt. ",
    "Bitte in Netlify unter Site configuration → Environment variables eintragen.");
  $view.replaceChildren(warn || "", form);
  pw.focus();
}

// --------------------------------------------------------------------- Import
function currentGroups() {
  const { entries } = state.sheet;
  const { mappings, payers } = state.settings;
  return groupByCustomer(entries, { von: state.von, bis: state.bis, mappings, payers });
}

function renderImport() {
  if (state.results) return renderResults();
  if (!state.sheet) {
    const input = h("input", { type: "file", onchange: onFile,
      accept: ".csv,.txt,.xlsx,.xls,.xlsm,.ods,.docx,.pdf,text/csv,text/plain,application/pdf" });
    $view.replaceChildren(
      h("div", { class: "card" },
        h("h2", {}, "Stundenliste importieren"),
        h("p", { class: "muted small" }, "Stundenliste als PDF, Excel, Word oder CSV auswählen. Datum, Uhrzeit, Dauer, Namen und Beträge werden automatisch erkannt. Pro Zahler wird ein ",
          h("b", {}, "Entwurf"), " in Lexware Office angelegt – nichts wird automatisch versendet."),
        h("label", { class: "file-drop" }, input, h("strong", {}, "Datei wählen"), "PDF · Excel · Word · CSV")));
    return;
  }
  const groups = currentGroups();
  const chosen = groups.filter((g) => !state.excluded.has(g.key));
  const total = chosen.reduce((s, g) => s + g.summe, 0);
  const unmatched = groups.filter((g) => !g.contactId).length;

  const dateInput = (key) => h("input", { type: "date", value: state[key], onchange: (e) => {
    state[key] = e.target.value; renderImport(); } });

  $view.replaceChildren(
    h("div", { class: "card" },
      h("div", { class: "row" },
        h("div", { class: "grow" }, h("h2", {}, state.fileName),
          h("div", { class: "muted small" }, `${state.format} · ${state.sheet.entries.length} Einträge · Summe ${euro(state.sheet.sum)}`)),
        h("button", { class: "btn small secondary", onclick: () => { state.sheet = null; renderImport(); } }, "Andere")),
      state.sheet.warnings.map((w) => h("div", { class: "msg warn", style: "margin:10px 0 0" }, w)),
      h("div", { class: "grid2", style: "margin-top:12px" },
        h("div", {}, h("label", {}, "Leistung von"), dateInput("von")),
        h("div", {}, h("label", {}, "bis"), dateInput("bis")))),
    state.sheet.needsPrices ? priceCard() : "",
    h("div", { class: "card" },
      h("label", {}, "Zusatz auf jeder Position (optional)"),
      h("input", { value: state.zusatz, placeholder: "z. B. Trainer: Max Trainer",
        onchange: (e) => { state.zusatz = e.target.value.trim(); } })),
    unmatched ? h("div", { class: "card" },
      h("button", { class: "btn secondary", onclick: () => openHints(groups) }, "Zahler aus bisherigen Lexware-Rechnungen vorschlagen"),
      h("p", { class: "muted small", style: "margin:8px 0 0" }, "Sucht in euren letzten Rechnungen, an wen für diese Spieler schon abgerechnet wurde.")) : "",
    suggestionsCard(groups),
    unmatched ? h("p", { class: "muted small" },
      `${unmatched} Rechnungen ohne Lexware-Kontakt – dort wird der angezeigte Name als neue Adresse verwendet. Antippen, um Zahler festzulegen, zusammenzuführen oder umzubenennen.`) : "",
    h("div", { class: "card" },
      h("div", { class: "row" },
        h("h2", { class: "grow" }, `${groups.length} Rechnungen`),
        h("button", { class: "btn small secondary", onclick: () => {
          if (state.excluded.size) state.excluded.clear(); else groups.forEach((g) => state.excluded.add(g.key));
          renderImport(); } }, state.excluded.size ? "Alle" : "Keine")),
      h("ul", { class: "list" }, groups.map((g) => h("li", { class: "item" },
        h("input", { type: "checkbox", checked: !state.excluded.has(g.key), "aria-label": `${g.kunde} abrechnen`,
          onchange: (e) => { e.target.checked ? state.excluded.delete(g.key) : state.excluded.add(g.key); renderImport(); } }),
        h("button", { class: "grow pick", style: "border:0;padding:0", onclick: () => openGroup(g) },
          h("div", { class: "name" }, g.kunde),
          h("div", { class: "muted small" }, `${g.entries.length} Einheiten · ${formatDateDE(g.von)}–${formatDateDE(g.bis)}`,
            g.namen.length > 1 || g.namen[0] !== g.kunde ? ` · ${g.namen.join(", ")}` : ""),
          h("span", { class: `chip ${g.contactId ? "ok" : g.payerId ? "" : "warn"}` },
            g.contactId ? "Lexware-Kontakt" : g.payerId ? "Gespeicherter Zahler" : "Neue Adresse")),
        h("div", { class: "amount" }, euro(g.summe)))))),
    h("div", { class: "sticky-action" },
      h("button", { class: "btn", disabled: !chosen.length, onclick: () => createDrafts(chosen) },
        `${chosen.length} Entwürfe anlegen · ${euro(total)}`)));
}

async function onFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    $view.replaceChildren(h("div", { class: "card center" }, h("p", { class: "muted" }, `${file.name} wird gelesen …`)));
    await ensureSettings();
    const { rows, format } = await readAnyFile(file);
    state.sheet = parseRows(rows);
    state.format = format;
    state.zusatz = "";
    state.kategorie = state.settings.kategorie || "B";
    repriceSheet();
    state.fileName = file.name;
    state.von = state.sheet.meta.zeitraum?.von || state.sheet.entries.reduce((m, x) => (x.datum < m ? x.datum : m), "9999");
    state.bis = state.sheet.meta.zeitraum?.bis || state.sheet.entries.reduce((m, x) => (x.datum > m ? x.datum : m), "");
    state.excluded.clear();
    renderImport();
  } catch (ex) {
    state.sheet = null;
    renderImport();
    $view.prepend(h("div", { class: "msg err" }, ex.message));
  }
}

function priceTable() {
  const p = state.settings.preise || {};
  return Object.fromEntries(["A", "B", "C"].map((k) => [k, { ...DEFAULT_PRICES[k], ...(p[k] || {}) }]));
}

function repriceSheet() {
  if (state.sheet?.needsPrices) applyPrices(state.sheet, priceTable(), state.kategorie);
}

/** Preise für Listen ohne Beträge: Kategorie + Preis pro Person/60 Min. je Gruppengröße. */
function priceEditor(kat, onChange) {
  const p = priceTable()[kat];
  return h("div", { class: "grid4" }, [1, 2, 3, 4].map((n) => h("div", {},
    h("label", {}, n === 1 ? "Einzel" : `${n}er${n === 4 ? "+" : ""}`),
    h("input", { type: "number", inputmode: "decimal", step: "0.5", min: "0", value: p[n] ?? "",
      onchange: async (e) => {
        const table = priceTable();
        table[kat] = { ...table[kat], [n]: Number(e.target.value || 0) };
        await saveSettings({ preise: table });
        onChange?.();
      } }))));
}

function priceCard() {
  const sizes = {};
  for (const e of state.sheet.entries) if (e.gruppe) sizes[e.gruppe] = (sizes[e.gruppe] || 0) + 1;
  const katSel = h("select", { onchange: async (e) => {
    state.kategorie = e.target.value; repriceSheet(); renderImport();
    await saveSettings({ kategorie: state.kategorie });
  } }, ["A", "B", "C"].map((k) => h("option", { value: k, selected: state.kategorie === k }, `Kategorie ${k}`)));
  const missing = state.sheet.missingPrices || [];
  return h("div", { class: "card" },
    h("h2", {}, "Preise für diese Liste"),
    h("p", { class: "muted small", style: "margin-top:0" },
      "Die Liste enthält keine Beträge. Preis pro Person und 60 Minuten (brutto, wie die Lexware-Artikel); längere Einheiten werden anteilig berechnet. ",
      Object.entries(sizes).map(([n, c]) => `${n === "1" ? "Einzel" : `${n}er`}: ${c}×`).join(" · ")),
    h("div", { class: "field" }, katSel),
    priceEditor(state.kategorie, () => { repriceSheet(); renderImport(); }),
    missing.length ? h("div", { class: "msg err", style: "margin:10px 0 0" },
      `Für ${missing.map((n) => (n === 1 ? "Einzel" : `${n}er`)).join(", ")} ist in Kategorie ${state.kategorie} kein Preis hinterlegt – bitte eintragen.`) : "");
}

/** Zahler-Vorschläge aus bisherigen Lexware-Rechnungen anzeigen und übernehmen. */
async function openHints(groups) {
  const names = [...new Set(groups.filter((g) => !g.payerId && !g.contactId).flatMap((g) => g.namen))];
  openSheet(h("h2", {}, "Zahler aus Lexware"), h("p", { class: "muted center" }, "Durchsuche die letzten Rechnungen …"));
  let hints;
  try { hints = await api("/payer-hints", { method: "POST", body: { names } }); }
  catch (ex) { openSheet(h("h2", {}, "Zahler aus Lexware"), h("div", { class: "msg err" }, ex.message),
    h("button", { class: "btn secondary", onclick: closeSheet }, "Schließen")); return; }
  const rows = names.filter((n) => hints[n]).map((n) => {
    const x = hints[n];
    const box = h("input", { type: "checkbox", checked: x.sicher });
    const input = h("input", { value: x.payer, style: "padding:8px" });
    return { n, box, input, el: h("div", { class: "entry", style: "align-items:center;gap:10px" }, box,
      h("div", { class: "grow" }, h("div", { class: "name" }, n),
        h("div", { class: "muted small" }, `zuletzt ${x.nummer} vom ${formatDateDE(x.datum)}${x.sicher ? "" : " – bitte prüfen"}`),
        h("div", { style: "margin-top:4px" }, input))) };
  });
  const missing = names.filter((n) => !hints[n]);
  openSheet(
    h("h2", {}, "Zahler aus Lexware"),
    h("p", { class: "muted small", style: "margin-top:0" },
      rows.length ? `Für ${rows.length} von ${names.length} Spielern gibt es frühere Rechnungen. Sichere Treffer sind angehakt; Namen lassen sich vor dem Übernehmen ändern.`
        : "Keine früheren Rechnungen für diese Spieler gefunden."),
    h("div", { style: "max-height:52vh;overflow:auto" }, rows.map((r) => r.el)),
    missing.length ? h("p", { class: "muted small" }, `Ohne Treffer: ${missing.join(", ")}`) : "",
    rows.length ? h("button", { class: "btn", style: "margin-top:12px", onclick: async () => {
      const chosen = rows.filter((r) => r.box.checked && r.input.value.trim());
      if (!chosen.length) { toast("Nichts ausgewählt"); return; }
      await mutate((st) => {
        let cur = st;
        const byPayer = new Map();
        for (const r of chosen) {
          const name = r.input.value.trim();
          if (!byPayer.has(name)) byPayer.set(name, []);
          byPayer.get(name).push(r.n);
        }
        for (const [name, spieler] of byPayer) {
          const existing = Object.entries(cur.payers || {}).find(([, p]) =>
            String(p.name).toLocaleLowerCase("de") === name.toLocaleLowerCase("de"))?.[0];
          cur = assignNames(cur, spieler, { payerId: existing, payer: existing ? {} : { name } }).settings;
        }
        return cur;
      });
      closeSheet(); toast(`${chosen.length} Spieler zugeordnet`); renderImport();
    } }, "Ausgewählte übernehmen") : "",
    h("button", { class: "btn secondary", style: "margin-top:8px", onclick: closeSheet }, "Abbrechen"));
}

function suggestionsCard(groups) {
  const sugg = familySuggestions(groups, state.settings.dismissed || []);
  if (!sugg.length) return "";
  return h("div", { class: "card" },
    h("h2", {}, "Familien erkannt"),
    h("p", { class: "muted small", style: "margin-top:0" },
      "Gleicher Nachname – sollen diese Spieler über einen Zahler (z. B. Vater oder Mutter) abgerechnet werden?"),
    h("ul", { class: "list" }, sugg.map((sg) => h("li", { class: "item" },
      h("div", { class: "grow" }, h("div", { class: "name" }, sg.nachname),
        h("div", { class: "muted small" }, sg.namen.join(" · "))),
      h("div", { class: "center" },
        h("button", { class: "btn small", onclick: () => openMerge(sg.groups, `Familie ${sg.nachname}`) }, "Zusammenführen"),
        h("button", { class: "btn small secondary", style: "margin-top:4px", onclick: async () => {
          await mutate((st) => ({ ...st, dismissed: [...(st.dismissed || []), sg.nachname.toLocaleLowerCase("de")] }));
          renderImport();
        } }, "Nein"))))));
}

/** Detailansicht einer Rechnung: Zahler, Spieler, Einheiten. */
function openGroup(g) {
  const p = g.payer;
  openSheet(
    h("h2", {}, g.kunde),
    h("p", { class: "muted small", style: "margin-top:0" },
      `${g.entries.length} Einheiten · ${euro(g.summe)} · Spieler: ${g.namen.join(", ")}`),
    h("div", { class: "card", style: "margin:12px 0" },
      h("div", { class: "muted small" }, "Rechnung geht an"),
      h("div", { class: "name", style: "font-size:18px" }, g.kunde),
      h("div", { class: "muted small" }, p?.contactId ? `Lexware-Kontakt: ${p.contactName || p.name}`
        : p?.street ? `${p.street}, ${p.zip || ""} ${p.city || ""}` : "Noch keine Adresse – neuer Kontakt in Lexware"),
      h("div", { class: "grid2", style: "margin-top:12px" },
        h("button", { class: "btn small", onclick: () => editPayer(g) }, "Zahler bearbeiten"),
        h("button", { class: "btn small secondary", onclick: () => openMerge([g], g.payerId ? g.kunde : "") }, "Zusammenführen"))),
    g.payerId && g.namen.length > 1 ? h("div", {}, h("label", {}, "Spieler auf dieser Rechnung"),
      g.namen.map((n) => h("div", { class: "entry" }, h("div", { class: "grow" }, n),
        h("button", { class: "btn small secondary", onclick: async () => {
          await mutate((st) => unassignName(st, n)); closeSheet(); toast(`„${n}“ abgetrennt`); renderImport();
        } }, "Abtrennen")))) : "",
    h("details", { style: "margin-top:12px" }, h("summary", {}, "Einheiten anzeigen"),
      g.entries.map((e) => h("div", { class: "entry" },
        h("div", { class: "grow" }, `${formatDateDE(e.datum)} · ${e.art} · ${e.minuten} Min.`,
          g.namen.length > 1 ? h("div", { class: "muted small" }, e.kunde) : "",
          e.notiz ? h("div", { class: "muted small" }, e.notiz) : ""),
        h("div", { class: "amount" }, euro(e.betrag))))),
    h("button", { class: "btn", style: "margin-top:14px", onclick: closeSheet }, "Fertig"));
}

/** Mehrere Rechnungen zu einem Zahler zusammenführen. */
function openMerge(preselected, suggestedName = "") {
  const groups = currentGroups();
  const pre = new Set(preselected.map((g) => g.key));
  const ln = lastName(preselected[0]?.kunde || "")?.toLocaleLowerCase("de");
  const sorted = [...groups].sort((a, b) => {
    const score = (g) => (pre.has(g.key) ? 0 : ln && lastName(g.kunde)?.toLocaleLowerCase("de") === ln ? 1 : 2);
    return score(a) - score(b) || a.kunde.localeCompare(b.kunde, "de");
  });
  const existing = preselected.find((g) => g.payerId);
  const name = h("input", { value: existing?.kunde || suggestedName, placeholder: "z. B. Peter Muster",
                            autocomplete: "off" });
  const boxes = sorted.map((g) => ({ g, box: h("input", { type: "checkbox", checked: pre.has(g.key) }) }));
  openSheet(
    h("h2", {}, "Zusammenführen"),
    h("div", { class: "field" }, h("label", {}, "Wer bezahlt? (Name auf der Rechnung)"), name),
    h("label", {}, "Diese Spieler kommen auf die Rechnung:"),
    h("div", { style: "max-height:42vh;overflow:auto" }, boxes.map(({ g, box }) => h("label", { class: "entry", style: "align-items:center;color:var(--text)" },
      box, h("div", { class: "grow" }, g.kunde, g.namen.length > 1 || g.namen[0] !== g.kunde
        ? h("div", { class: "muted small" }, g.namen.join(", ")) : ""),
      h("div", { class: "amount" }, euro(g.summe))))),
    h("button", { class: "btn", style: "margin-top:14px", onclick: async () => {
      const chosen = boxes.filter((b) => b.box.checked).map((b) => b.g);
      const n = name.value.trim();
      if (!n) { name.focus(); toast("Bitte den Namen des Zahlers eingeben"); return; }
      if (!chosen.length) { toast("Bitte mindestens einen Spieler auswählen"); return; }
      const target = chosen.find((g) => g.payerId);
      await mutate((st) => assignNames(st, chosen.flatMap((g) => g.namen),
        { payerId: target?.payerId && st.payers[target.payerId] ? target.payerId : undefined, payer: { name: n } }).settings);
      closeSheet(); toast(`${chosen.flatMap((g) => g.namen).length} Spieler → ${n} gespeichert`); renderImport();
    } }, "Speichern"),
    h("button", { class: "btn secondary", style: "margin-top:8px", onclick: closeSheet }, "Abbrechen"));
  if (!existing) { name.focus(); name.select(); }
}

/** Zahler anlegen/bearbeiten: Name, Adresse oder Lexware-Kontakt. */
function editPayer(g, { onDone = renderImport } = {}) {
  const p = g.payer || {};
  const f = (k, label, attrs = {}) => {
    const el = h("input", { value: p[k] || "", ...attrs });
    return [el, h("div", { class: "field" }, h("label", {}, label), el)];
  };
  const [name, nameF] = f("name", "Name auf der Rechnung", { value: g.kunde, placeholder: "z. B. Dr. Eva Beispiel" });
  const [street, streetF] = f("street", "Straße und Hausnummer", { autocomplete: "street-address" });
  const [zip, zipF] = f("zip", "PLZ", { inputmode: "numeric", autocomplete: "postal-code" });
  const [city, cityF] = f("city", "Ort", { autocomplete: "address-level2" });
  let contact = p.contactId ? { id: p.contactId, name: p.contactName || p.name } : null;
  const contactBox = h("div");
  const drawContact = () => contactBox.replaceChildren(contact
    ? h("div", { class: "entry", style: "align-items:center" },
        h("div", { class: "grow" }, h("div", { class: "name" }, contact.name), h("span", { class: "chip ok" }, "Lexware-Kontakt – Adresse kommt aus Lexware")),
        h("button", { class: "btn small secondary", onclick: () => { contact = null; drawContact(); } }, "Lösen"))
    : h("button", { class: "btn secondary", onclick: () => searchContact(name.value, (c) => { contact = c; reopen(); }) },
        "Mit Lexware-Kontakt verknüpfen"));
  const save = async () => {
    const n = name.value.trim();
    if (!n) { toast("Bitte einen Namen eingeben"); return; }
    const payer = { name: n, street: street.value.trim(), zip: zip.value.trim(), city: city.value.trim(),
                    contactId: contact?.id || "", contactName: contact?.name || "" };
    await mutate((st) => assignNames(st, g.namen,
      { payerId: g.payerId && st.payers[g.payerId] ? g.payerId : undefined, payer }).settings);
    closeSheet(); toast(`Gespeichert: ${n}`); onDone();
  };
  const form = [
    h("h2", {}, "Zahler bearbeiten"),
    h("p", { class: "muted small", style: "margin-top:0" }, `Für: ${g.namen.join(", ")}`),
    nameF,
    h("label", {}, "Lexware-Kontakt"), contactBox,
    h("p", { class: "muted small" }, "Ohne Lexware-Kontakt wird mit dieser Adresse ein neuer Empfänger angelegt:"),
    streetF, h("div", { class: "grid2" }, zipF, cityF),
    h("button", { class: "btn", onclick: save }, "Speichern"),
    g.payerId ? h("button", { class: "btn secondary", style: "margin-top:8px", onclick: async () => {
      await mutate((st) => deletePayer(st, g.payerId)); closeSheet(); toast("Zahler gelöscht"); onDone();
    } }, "Zahler löschen (Spieler wieder einzeln)") : "",
    h("button", { class: "btn secondary", style: "margin-top:8px", onclick: closeSheet }, "Abbrechen"),
  ];
  const reopen = () => { openSheet(...form); drawContact(); };
  reopen();
}

/** Lexware-Kontakt suchen; ruft onPick({id, name}) auf. */
function searchContact(initial, onPick) {
  const search = h("input", { type: "search", placeholder: "Name, Kundennummer oder E-Mail", value: lastName(initial) || initial || "" });
  const list = h("div");
  const card = $sheet.firstElementChild;
  const back = [...card.childNodes];
  const restore = () => card.replaceChildren(...back);
  card.replaceChildren(h("h2", {}, "Lexware-Kontakt suchen"),
    h("div", { class: "field" }, search), list,
    h("button", { class: "btn secondary", style: "margin-top:12px", onclick: restore }, "Zurück"));
  let seq = 0, timer;
  const draw = async () => {
    const q = search.value.trim();
    const my = ++seq;
    if (q.length < 3 && !/^\d+$/.test(q)) {
      list.replaceChildren(h("p", { class: "muted center" }, "Mindestens 3 Zeichen eingeben."));
      return;
    }
    list.replaceChildren(h("p", { class: "muted center" }, "Suche in Lexware …"));
    let hits;
    try { hits = await api(`/contacts?q=${encodeURIComponent(q)}`); }
    catch (ex) { if (my === seq) list.replaceChildren(h("div", { class: "msg err" }, ex.message)); return; }
    if (my !== seq) return;
    list.replaceChildren(...(hits.length ? hits.map((c) => h("button", { class: "pick", onclick: () => { restore(); onPick(c); } },
      h("div", { class: "name" }, c.name),
      h("div", { class: "muted small" }, [c.number && `Kd.-Nr. ${c.number}`, c.email].filter(Boolean).join(" · ")))) :
      [h("p", { class: "muted center" }, "Kein Kontakt gefunden. Ohne Verknüpfung wird mit Name und Adresse ein neuer Kontakt angelegt.")]));
  };
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(draw, 350); });
  search.focus();
  draw();
}

async function createDrafts(groups) {
  const s = state.settings;
  const bar = h("div"), label = h("p", { class: "muted center" }, "Starte …");
  $view.replaceChildren(h("div", { class: "card" }, h("h2", {}, "Entwürfe werden angelegt"),
    h("div", { class: "progress" }, bar), label,
    h("p", { class: "muted small center" }, "Bitte die App geöffnet lassen.")));
  document.querySelector(".sticky-action")?.remove();
  const results = [];
  for (const [i, g] of groups.entries()) {
    label.textContent = `${i + 1} von ${groups.length}: ${g.kunde}`;
    try {
      const r = await api("/invoices", { method: "POST", body: {
        recipient: recipientOf(g),
        lineItems: toLineItems(g, { taxMode: s.taxMode, taxRate: s.taxRate, zusatz: state.zusatz,
          sammeln: s.sammelpositionen !== false }), von: g.von, bis: g.bis } });
      results.push({ g, ok: true, id: r.id });
    } catch (ex) {
      results.push({ g, ok: false, error: ex.message });
    }
    bar.style.width = `${((i + 1) / groups.length) * 100}%`;
  }
  state.results = results;
  renderImport();
}

function renderResults() {
  const r = state.results, ok = r.filter((x) => x.ok);
  $view.replaceChildren(
    h("div", { class: `msg ${ok.length === r.length ? "ok" : "warn"}` },
      `${ok.length} von ${r.length} Entwürfen in Lexware Office angelegt (${euro(ok.reduce((s, x) => s + x.g.summe, 0))}).`),
    h("div", { class: "card" }, h("ul", { class: "list" }, r.map((x) => h("li", { class: "item" },
      h("div", { class: "grow" }, h("div", { class: "name" }, x.g.kunde),
        h("span", { class: `chip ${x.ok ? "ok" : "err"}` }, x.ok ? "Entwurf angelegt" : x.error)),
      h("div", { class: "amount" }, euro(x.g.summe)))))),
    h("p", { class: "muted small" }, "In Lexware Office unter Verkauf → Rechnungen → Entwürfe prüfen, finalisieren und versenden."),
    r.some((x) => !x.ok) ? h("button", { class: "btn", style: "margin-bottom:10px",
      onclick: () => { const failed = r.filter((x) => !x.ok).map((x) => x.g); state.results = null; createDrafts(failed); } },
      "Fehlgeschlagene erneut versuchen") : "",
    h("button", { class: "btn secondary", onclick: () => { state.results = null; state.sheet = null; renderImport(); } },
      "Neue Liste importieren"));
}

// ----------------------------------------------------------------- Rechnungen
function renderRechnungen() {
  const q = state.q || (state.q = { kunde: "", nummer: "", von: "", bis: "" });
  const out = h("div");
  const inp = (k, attrs) => h("input", { ...attrs, value: q[k], oninput: (e) => (q[k] = e.target.value) });
  const run = async (e) => {
    e?.preventDefault();
    out.replaceChildren(h("p", { class: "muted center" }, "Suche …"));
    try {
      const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
      const list = await api(`/invoices?${params}`);
      out.replaceChildren(h("div", { class: "card" },
        h("p", { class: "muted small", style: "margin:0" }, `${list.length} Treffer`),
        h("ul", { class: "list" }, list.map((v) => h("li", { class: "item" },
          h("div", { class: "grow" }, h("div", { class: "name" }, v.kunde || "–"),
            h("div", { class: "muted small" }, `${v.nummer || "Entwurf"} · ${v.datum ? formatDateDE(v.datum) : ""}`),
            h("span", { class: `chip ${v.status === "paid" || v.status === "paidoff" ? "ok" : v.status === "draft" ? "warn" : ""}` },
              statusText(v.status))),
          h("div", { class: "center" }, h("div", { class: "amount" }, euro(v.brutto)),
            v.status !== "draft" ? h("button", { class: "btn small", style: "margin-top:4px",
              onclick: () => downloadPdf(v) }, "PDF") : ""))))));
    } catch (ex) { out.replaceChildren(h("div", { class: "msg err" }, ex.message)); }
  };
  $view.replaceChildren(
    h("form", { class: "card", onsubmit: run },
      h("div", { class: "field" }, h("label", {}, "Kunde"), inp("kunde", { type: "search", placeholder: "Name" })),
      h("div", { class: "field" }, h("label", {}, "Rechnungsnummer"), inp("nummer", { placeholder: "z. B. RE0042" })),
      h("div", { class: "grid2 field" },
        h("div", {}, h("label", {}, "Von"), inp("von", { type: "date" })),
        h("div", {}, h("label", {}, "Bis"), inp("bis", { type: "date" }))),
      h("button", { class: "btn" }, "Suchen")),
    out);
  run();
}

const statusText = (s) => ({ draft: "Entwurf", open: "Offen", paid: "Bezahlt", paidoff: "Bezahlt",
  voided: "Storniert", overdue: "Überfällig" }[s] || s);

const pdfName = (v) => `${v.datum}_${(v.nummer || v.id).replace(/[^\w-]/g, "_")}_${(v.kunde || "").replace(/[^\wäöüÄÖÜß-]+/g, "_")}.pdf`;

async function downloadPdf(v) {
  toast("PDF wird geladen …");
  try {
    const res = await api(`/invoices/${v.id}/pdf`, { raw: true });
    await saveOrShare(await res.blob(), pdfName(v));
  } catch (ex) { toast(ex.message, 4000); }
}

// --------------------------------------------------------- Export Steuerbüro
function renderExport() {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const von = h("input", { type: "date", value: iso(prev) });
  const bis = h("input", { type: "date", value: iso(new Date(now.getFullYear(), now.getMonth(), 0)) });
  const out = h("div");
  $view.replaceChildren(
    h("div", { class: "card" },
      h("h2", {}, "Belege für die Steuerkanzlei"),
      h("p", { class: "muted small" }, "Alle finalisierten Rechnungen des Zeitraums als PDF in einer ZIP-Datei, plus Übersicht (CSV)."),
      h("div", { class: "grid2 field" }, h("div", {}, h("label", {}, "Von"), von), h("div", {}, h("label", {}, "Bis"), bis)),
      h("button", { class: "btn", onclick: () => runExport(von.value, bis.value, out) }, "ZIP erstellen")),
    out);
}

async function runExport(von, bis, out) {
  const bar = h("div"), label = h("p", { class: "muted center" }, "Suche Rechnungen …");
  out.replaceChildren(h("div", { class: "card" }, h("div", { class: "progress" }, bar), label));
  try {
    const list = (await api(`/invoices?${new URLSearchParams({ von, bis })}`)).filter((v) => v.status !== "draft");
    if (!list.length) { out.replaceChildren(h("div", { class: "msg warn" }, "Keine Rechnungen im Zeitraum.")); return; }
    const { zipSync, strToU8 } = await import("./vendor/fflate.js");
    const files = {}, errors = [];
    const rows = [["Rechnungsnummer", "Datum", "Kunde", "Brutto", "Status", "Datei"]];
    for (const [i, v] of list.entries()) {
      label.textContent = `PDF ${i + 1} von ${list.length}`;
      let name = pdfName(v);
      try {
        const res = await api(`/invoices/${v.id}/pdf`, { raw: true });
        files[name] = new Uint8Array(await res.arrayBuffer());
      } catch (ex) { errors.push(`${v.nummer}: ${ex.message}`); name = "FEHLER"; }
      rows.push([v.nummer, v.datum, v.kunde, String(v.brutto ?? "").replace(".", ","), statusText(v.status), name]);
      bar.style.width = `${((i + 1) / list.length) * 100}%`;
    }
    const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
    files["uebersicht.csv"] = strToU8("﻿" + csv);
    if (errors.length) files["fehler.txt"] = strToU8(errors.join("\n"));
    const zip = new Blob([zipSync(files, { level: 6 })], { type: "application/zip" });
    const fname = `Belege_${von}_bis_${bis}.zip`;
    out.replaceChildren(h("div", { class: `msg ${errors.length ? "warn" : "ok"}` },
      `${list.length - errors.length} von ${list.length} PDFs im ZIP.`),
      h("button", { class: "btn", onclick: () => saveOrShare(zip, fname) }, "ZIP speichern / teilen"));
    saveOrShare(zip, fname);
  } catch (ex) { out.replaceChildren(h("div", { class: "msg err" }, ex.message)); }
}

// --------------------------------------------------------------- Einstellungen
async function renderEinstellungen() {
  const s = await ensureSettings();
  const tax = h("select", {},
    h("option", { value: "gross", selected: s.taxMode === "gross" }, "Beträge sind Brutto (inkl. USt)"),
    h("option", { value: "net", selected: s.taxMode === "net" }, "Beträge sind Netto (zzgl. USt)"),
    h("option", { value: "vatfree", selected: s.taxMode === "vatfree" }, "Kleinunternehmer (§ 19 UStG, ohne USt)"));
  const rate = h("select", {}, [19, 7, 0].map((r) => h("option", { value: r, selected: Number(s.taxRate) === r }, `${r} %`)));
  const title = h("input", { value: s.title });
  const intro = h("textarea", { value: s.intro });
  const remark = h("textarea", { value: s.remark });
  const sammeln = h("input", { type: "checkbox", checked: s.sammelpositionen !== false });
  const payerList = Object.entries(s.payers || {}).map(([id, p]) => ({ id, ...p,
    namen: Object.entries(s.mappings || {}).filter(([, v]) => v === id).map(([n]) => n) }))
    .sort((a, b) => a.name.localeCompare(b.name, "de"));
  $view.replaceChildren(
    h("form", { class: "card", onsubmit: async (e) => {
      e.preventDefault();
      await saveSettings({ taxMode: tax.value, taxRate: Number(rate.value), title: title.value,
                           intro: intro.value, remark: remark.value, sammelpositionen: sammeln.checked });
      toast("Gespeichert");
    } },
      h("h2", {}, "Rechnung"),
      h("div", { class: "field" }, h("label", {}, "Umsatzsteuer"), tax),
      h("div", { class: "field" }, h("label", {}, "Steuersatz"), rate),
      h("div", { class: "field" }, h("label", {}, "Titel"), title),
      h("div", { class: "field" }, h("label", {}, "Einleitungstext"), intro),
      h("div", { class: "field" }, h("label", {}, "Schlusstext"), remark),
      h("label", { class: "row field", style: "color:var(--text);font-size:15px" }, sammeln,
        h("span", {}, "Gleiche Leistungen zusammenfassen (z. B. „4 × 2er Training Kat. B … am 09.11., 16.11., …“)")),
      h("button", { class: "btn" }, "Speichern")),
    h("div", { class: "card" },
      h("h2", {}, "Trainingspreise"),
      h("p", { class: "muted small", style: "margin-top:0" },
        "Brutto pro Person und 60 Minuten – für Stundenlisten ohne Beträge. Werte aus den Lexware-Artikeln Kat. A/B/C."),
      ["A", "B", "C"].map((k) => h("div", { class: "field" }, h("label", {}, `Kategorie ${k}`), priceEditor(k, () => toast("Gespeichert"))))),
    h("div", { class: "card" },
      h("h2", {}, `Rechnungsempfänger (${payerList.length})`),
      payerList.length ? h("ul", { class: "list" }, payerList.map((p) => h("li", { class: "item" },
        h("button", { class: "grow pick", style: "border:0;padding:0", onclick: () =>
          editPayer({ payerId: p.id, payer: p, kunde: p.name, namen: p.namen }, { onDone: renderEinstellungen }) },
          h("div", { class: "name" }, p.name),
          h("div", { class: "muted small" }, p.namen.length ? `zahlt für: ${p.namen.join(", ")}` : "noch keine Spieler"),
          h("span", { class: `chip ${p.contactId ? "ok" : ""}` }, p.contactId ? "Lexware-Kontakt" : p.street ? "mit Adresse" : "ohne Adresse")))))
        : h("p", { class: "muted small" }, "Noch keine. Beim Import eine Rechnung antippen → „Zahler bearbeiten“ oder „Zusammenführen“.")),
    h("div", { class: "card" },
      h("button", { class: "btn secondary", style: "margin-bottom:8px", onclick: async () => {
        try { const r = await api("/ping"); toast(`Verbunden ✓ ${r.customers ?? ""} Kunden in Lexware`, 4000); }
        catch (ex) { toast(ex.message, 4000); } } }, "Verbindung zu Lexware testen"),
      h("button", { class: "btn secondary", onclick: () => { store.set("token", null); showLogin(); } }, "Abmelden")));
}

// -------------------------------------------------------------------- Start
const VIEWS = { import: renderImport, rechnungen: renderRechnungen, export: renderExport, einstellungen: renderEinstellungen };
const TITLES = { import: "Import", rechnungen: "Rechnungen", export: "Steuerbüro", einstellungen: "Einstellungen" };

function show(tab) {
  state.tab = tab;
  document.getElementById("title").textContent = TITLES[tab];
  for (const b of $tabs.querySelectorAll("button")) b.classList.toggle("on", b.dataset.tab === tab);
  closeSheet();
  window.scrollTo(0, 0);
  Promise.resolve(VIEWS[tab]()).catch((ex) => $view.replaceChildren(h("div", { class: "msg err" }, ex.message)));
}
$tabs.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) show(b.dataset.tab); });

async function start() {
  if (!store.get("token")) return showLogin();
  $tabs.hidden = false;
  try { await ensureSettings(); } catch { return; }
  show(state.tab);
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
start();
