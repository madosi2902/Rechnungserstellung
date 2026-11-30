import { formatDateDE, groupByCustomer, parseTimesheet, toLineItems } from "./timesheet.js";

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
  if (!state.settings) state.settings = await api("/settings");
  return state.settings;
}
async function saveSettings(patch) {
  state.settings = await api("/settings", { method: "PUT", body: { ...state.settings, ...patch } });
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
  return groupByCustomer(entries, { von: state.von, bis: state.bis, mappings: state.settings.mappings });
}

function renderImport() {
  if (state.results) return renderResults();
  if (!state.sheet) {
    const input = h("input", { type: "file", accept: ".csv,text/csv,text/plain", onchange: onFile });
    $view.replaceChildren(
      h("div", { class: "card" },
        h("h2", {}, "Stundenliste importieren"),
        h("p", { class: "muted small" }, "Abrechnung als CSV auswählen. Pro Spieler bzw. Rechnungsempfänger wird ein ",
          h("b", {}, "Entwurf"), " in Lexware Office angelegt – nichts wird automatisch versendet."),
        h("label", { class: "file-drop" }, input, h("strong", {}, "CSV-Datei wählen"), "z. B. abrechnung_2026-11.csv")));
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
          h("div", { class: "muted small" }, `${state.sheet.entries.length} Einträge · Summe ${euro(state.sheet.sum)}`)),
        h("button", { class: "btn small secondary", onclick: () => { state.sheet = null; renderImport(); } }, "Andere")),
      state.sheet.warnings.map((w) => h("div", { class: "msg warn", style: "margin:10px 0 0" }, w)),
      h("div", { class: "grid2", style: "margin-top:12px" },
        h("div", {}, h("label", {}, "Leistung von"), dateInput("von")),
        h("div", {}, h("label", {}, "bis"), dateInput("bis")))),
    unmatched ? h("div", { class: "msg warn" },
      `${unmatched} Empfänger noch ohne Lexware-Kontakt. Antippen zum Zuordnen – sonst wird der Name aus der Liste als neue Adresse verwendet. Die Zuordnung wird gespeichert und beim nächsten Mal automatisch genutzt.`) : "",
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
          h("span", { class: `chip ${g.contactId ? "ok" : "warn"}` }, g.contactId ? "Lexware-Kontakt" : "Neue Adresse")),
        h("div", { class: "amount" }, euro(g.summe)))))),
    h("div", { class: "sticky-action" },
      h("button", { class: "btn", disabled: !chosen.length, onclick: () => createDrafts(chosen) },
        `${chosen.length} Entwürfe anlegen · ${euro(total)}`)));
}

async function onFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    let text = new TextDecoder("utf-8").decode(buf);
    if (text.includes("�")) text = new TextDecoder("windows-1252").decode(buf);
    state.sheet = parseTimesheet(text);
    state.fileName = file.name;
    state.von = state.sheet.meta.zeitraum?.von || state.sheet.entries.reduce((m, x) => (x.datum < m ? x.datum : m), "9999");
    state.bis = state.sheet.meta.zeitraum?.bis || state.sheet.entries.reduce((m, x) => (x.datum > m ? x.datum : m), "");
    state.excluded.clear();
    await ensureSettings();
    renderImport();
  } catch (ex) {
    $view.prepend(h("div", { class: "msg err" }, ex.message));
  }
}

function openGroup(g) {
  openSheet(
    h("h2", {}, g.kunde),
    h("p", { class: "muted small" }, `${g.entries.length} Einheiten · ${euro(g.summe)}`),
    h("div", {}, g.entries.map((e) => h("div", { class: "entry" },
      h("div", { class: "grow" }, `${formatDateDE(e.datum)} · ${e.art} · ${e.minuten} Min.`,
        g.namen.length > 1 ? h("div", { class: "muted small" }, e.kunde) : "",
        e.notiz ? h("div", { class: "muted small" }, e.notiz) : ""),
      h("div", { class: "amount" }, euro(e.betrag))))),
    h("div", { style: "margin-top:14px" }),
    g.namen.map((name) => h("button", { class: "btn secondary", style: "margin-bottom:8px",
      onclick: () => pickContact(name) }, `„${name}“ Lexware-Kontakt zuordnen`)),
    g.contactId ? h("button", { class: "btn secondary", style: "margin-bottom:8px", onclick: async () => {
      const m = { ...state.settings.mappings };
      g.namen.forEach((n) => delete m[n]);
      await saveSettings({ mappings: m });
      closeSheet(); renderImport();
    } }, "Zuordnung entfernen") : "",
    h("button", { class: "btn", onclick: closeSheet }, "Fertig"));
}

async function pickContact(name) {
  const search = h("input", { type: "search", placeholder: "Kontakt suchen …", value: name.split(" ").at(-1) });
  const list = h("div");
  openSheet(h("h2", {}, `Empfänger für „${name}“`),
    h("p", { class: "muted small" }, "Name (ab 3 Buchstaben), Kundennummer oder E-Mail suchen. Mehrere Spieler mit demselben Kontakt (z. B. Geschwister) kommen auf eine Rechnung."),
    h("div", { class: "field" }, search), list,
    h("button", { class: "btn secondary", style: "margin-top:12px", onclick: closeSheet }, "Abbrechen"));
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
    list.replaceChildren(...(hits.length ? hits.map((c) => h("button", { class: "pick", onclick: async () => {
      await saveSettings({ mappings: { ...state.settings.mappings, [name]: { contactId: c.id, name: c.name } } });
      closeSheet(); toast(`„${name}“ → ${c.name} gespeichert`); renderImport();
    } }, h("div", { class: "name" }, c.name),
      h("div", { class: "muted small" }, [c.number && `Kd.-Nr. ${c.number}`, c.email].filter(Boolean).join(" · ")))) :
      [h("p", { class: "muted center" }, "Kein Kontakt gefunden. Anderen Teil des Namens versuchen oder Kontakt in Lexware anlegen.")]));
  };
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(draw, 350); });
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
        recipient: g.contactId ? { contactId: g.contactId } : { name: g.kunde },
        lineItems: toLineItems(g, { taxMode: s.taxMode, taxRate: s.taxRate }), von: g.von, bis: g.bis } });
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
    const list = await api(`/invoices?${new URLSearchParams({ von, bis, status: "open,paid,paidoff,voided" })}`);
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
  const maps = Object.entries(s.mappings || {});
  $view.replaceChildren(
    h("form", { class: "card", onsubmit: async (e) => {
      e.preventDefault();
      await saveSettings({ taxMode: tax.value, taxRate: Number(rate.value), title: title.value,
                           intro: intro.value, remark: remark.value });
      toast("Gespeichert");
    } },
      h("h2", {}, "Rechnung"),
      h("div", { class: "field" }, h("label", {}, "Umsatzsteuer"), tax),
      h("div", { class: "field" }, h("label", {}, "Steuersatz"), rate),
      h("div", { class: "field" }, h("label", {}, "Titel"), title),
      h("div", { class: "field" }, h("label", {}, "Einleitungstext"), intro),
      h("div", { class: "field" }, h("label", {}, "Schlusstext"), remark),
      h("button", { class: "btn" }, "Speichern")),
    h("div", { class: "card" },
      h("h2", {}, `Gespeicherte Zuordnungen (${maps.length})`),
      maps.length ? h("ul", { class: "list" }, maps.map(([name, m]) => h("li", { class: "item" },
        h("div", { class: "grow" }, h("div", { class: "name" }, name), h("div", { class: "muted small" }, `→ ${m.name}`)),
        h("button", { class: "btn small secondary", onclick: async () => {
          const next = { ...state.settings.mappings }; delete next[name];
          await saveSettings({ mappings: next }); renderEinstellungen();
        } }, "Entfernen")))) : h("p", { class: "muted small" }, "Noch keine. Beim Import Empfänger antippen, um sie zuzuordnen.")),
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
