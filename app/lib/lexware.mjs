// Zugriff auf die Lexware Office Public API (serverseitig – der Schlüssel verlässt nie den Server).

export class LexwareError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const MIN_INTERVAL = 550; // Lexware erlaubt ca. 2 Anfragen/Sekunde
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createLexware({ apiKey, baseUrl = "https://api.lexware.io", fetchImpl = fetch,
                                minInterval = MIN_INTERVAL } = {}) {
  if (!apiKey) throw new LexwareError("LEXWARE_API_KEY ist auf dem Server nicht gesetzt.", 500);
  let last = 0;

  async function call(method, path, { params, body, accept = "application/json", retries = 4 } = {}) {
    const url = new URL(baseUrl.replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(params || {})) if (v != null && v !== "") url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      const wait = minInterval - (Date.now() - last);
      if (wait > 0) await sleep(wait);
      last = Date.now();
      const res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, Accept: accept,
                   ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 && attempt < retries) { await sleep(1000 * 2 ** attempt); continue; }
      if (!res.ok) {
        let details;
        try { details = await res.json(); } catch { details = undefined; }
        const fieldErrors = (details?.details || details?.IssueList || [])
          .map((d) => [d.field || d.source, d.violation || d.message || d.i18nKey].filter(Boolean).join(": "))
          .filter(Boolean).join("; ");
        const msg = { 401: "Lexware-API-Schlüssel ungültig oder abgelaufen",
                      403: "Keine Berechtigung bei Lexware", 404: "Bei Lexware nicht gefunden" }[res.status]
          || [details?.message || "Anfrage an Lexware fehlgeschlagen", fieldErrors].filter(Boolean).join(" – ");
        throw new LexwareError(msg, res.status, details);
      }
      return res;
    }
  }

  const contactName = (c) => c.company?.name
    || [c.person?.firstName, c.person?.lastName].filter(Boolean).join(" ") || "(ohne Namen)";

  const toContact = (c) => ({ id: c.id, name: contactName(c), number: c.roles?.customer?.number ?? null,
    email: c.emailAddresses?.business?.[0] || c.emailAddresses?.private?.[0] || null });

  return {
    /** Sucht Kunden in Lexware: nach Name (ab 3 Zeichen), Kundennummer oder E-Mail. */
    async searchCustomers(term) {
      const q = String(term || "").trim();
      const params = { customer: "true", page: 0, size: 50 };
      if (/^\d+$/.test(q)) params.number = q;
      else if (q.includes("@")) params.email = q;
      else if (q.length >= 3) params.name = q;
      else return [];
      const data = await (await call("GET", "/v1/contacts", { params })).json();
      return (data.content || []).map(toContact);
    },

    /** Artikel/Leistungen aus Lexware (z. B. Trainingspreise). */
    async listArticles() {
      const out = [];
      for (let page = 0; page < 10; page++) {
        const data = await (await call("GET", "/v1/articles", { params: { page, size: 250 } })).json();
        for (const a of data.content || []) {
          out.push({ id: a.id, titel: a.title, beschreibung: a.description || "", typ: a.type, einheit: a.unitName,
                     netto: a.price?.netPrice ?? null, brutto: a.price?.grossPrice ?? null,
                     steuer: a.price?.taxRate ?? null, nummer: a.articleNumber || "" });
        }
        if (data.last !== false || page + 1 >= (data.totalPages ?? 1)) break;
      }
      return out;
    },

    /** Neueste Rechnungen (für Zahler-Vorschläge): [{ nummer, datum, kunde }] */
    async recentInvoices(pages = 4) {
      const out = [];
      for (let page = 0; page < pages; page++) {
        const data = await (await call("GET", "/v1/voucherlist", { params: {
          voucherType: "invoice", voucherStatus: "any", sort: "voucherDate,DESC", page, size: 250 } })).json();
        for (const v of data.content || []) out.push({ nummer: v.voucherNumber, datum: (v.voucherDate || "").slice(0, 10), kunde: (v.contactName || "").trim() });
        if (data.last !== false || page + 1 >= (data.totalPages ?? 1)) break;
      }
      return out;
    },

    /** Verbindungstest: liefert die Anzahl der Kunden-Kontakte. */
    async ping() {
      const data = await (await call("GET", "/v1/contacts", { params: { customer: "true", page: 0, size: 1 } })).json();
      return { customers: data.totalElements ?? null };
    },

    async createInvoice(payload, { finalize = false } = {}) {
      return (await call("POST", "/v1/invoices",
        { params: finalize ? { finalize: "true" } : undefined, body: payload })).json();
    },

    /** Legt einen Privatkunden-Kontakt an (z. B. für EU-Fernverkauf nötig). */
    async createPersonContact({ firstName, lastName, street, zip, city, countryCode = "DE" }) {
      return (await call("POST", "/v1/contacts", { body: {
        version: 0, roles: { customer: {} },
        person: { firstName: firstName || undefined, lastName },
        addresses: { billing: [{ street, zip, city, countryCode }] } } })).json();
    },

    /** Gutschrift (z. B. Storno) zu einer bestehenden Rechnung – als Entwurf. */
    async createCreditNote(payload, precedingId) {
      const { shippingConditions, ...body } = payload;
      return (await call("POST", "/v1/credit-notes",
        { params: precedingId ? { precedingSalesVoucherId: precedingId } : undefined, body })).json();
    },

    async searchInvoices({ nummer, kunde, von, bis, status = "any" } = {}) {
      // "#5485" oder "5485" -> "RE5485"
      let nr = String(nummer || "").replace(/[#\s]/g, "");
      if (/^\d+$/.test(nr)) nr = `RE${nr}`;
      // Lexware ignoriert den Namensfilter der Belegliste – daher hier selbst filtern.
      const needle = String(kunde || "").trim().toLocaleLowerCase("de");
      const out = [];
      const maxPages = nr || needle || von || bis ? 12 : 1; // ohne Filter: nur die neuesten
      for (let page = 0; page < maxPages; page++) {
        const data = await (await call("GET", "/v1/voucherlist", { params: {
          voucherType: "invoice", voucherStatus: status, voucherNumber: nr || undefined,
          voucherDateFrom: von, voucherDateTo: bis, sort: "voucherDate,DESC", page, size: 250 } })).json();
        out.push(...(data.content || []).filter((v) => !needle
          || String(v.contactName || "").toLocaleLowerCase("de").includes(needle)));
        if (data.last !== false || page + 1 >= (data.totalPages ?? 1)) break;
      }
      return out.map((v) => ({ id: v.id, nummer: v.voucherNumber, datum: (v.voucherDate || "").slice(0, 10),
                               kunde: v.contactName, brutto: v.totalAmount, status: v.voucherStatus }));
    },

    /** Rechnungsdetails inkl. Netto/USt je Steuersatz (auch für Entwürfe). */
    async invoiceDetails(id, kind = "invoices") {
      const v = await (await call("GET", `/v1/${kind}/${id}`)).json();
      return { id: v.id, nummer: v.voucherNumber, datum: (v.voucherDate || "").slice(0, 10), status: v.voucherStatus,
               kunde: v.address?.name, land: v.address?.countryCode, brutto: v.totalPrice?.totalGrossAmount,
               netto: v.totalPrice?.totalNetAmount, ust: v.totalPrice?.totalTaxAmount,
               steuer: (v.taxAmounts || []).map((t) => ({ satz: t.taxRatePercentage, netto: t.netAmount, ust: t.taxAmount })),
               adresse: v.address || null, titel: v.title || "", einleitung: v.introduction || "", bemerkung: v.remark || "",
               positionen: (v.lineItems || []).map((l) => ({ name: l.name, beschreibung: l.description || "",
                 menge: l.quantity, einheit: l.unitName, einzel: l.unitPrice?.grossAmount ?? l.unitPrice?.netAmount ?? null,
                 satz: l.unitPrice?.taxRatePercentage ?? null, summe: l.lineItemAmount ?? null })) };
    },

    async invoicePdf(id, kind = "invoices") {
      try {
        return await (await call("GET", `/v1/${kind}/${id}/file`, { accept: "application/pdf" })).arrayBuffer();
      } catch (e) {
        if (![404, 405].includes(e.status)) throw e;
      }
      const doc = await (await call("GET", `/v1/${kind}/${id}/document`)).json();
      if (!doc.documentFileId) throw new LexwareError("Lexware hat kein PDF geliefert", 502);
      return (await call("GET", `/v1/files/${doc.documentFileId}`, { accept: "application/pdf" })).arrayBuffer();
    },
  };
}

/** Datum JJJJ-MM-TT -> Lexware-Zeitstempel (Mitternacht deutscher Zeit). */
export function lexDate(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  const offset = new Intl.DateTimeFormat("en", { timeZone: "Europe/Berlin", timeZoneName: "shortOffset" })
    .formatToParts(d).find((p) => p.type === "timeZoneName").value; // z. B. "GMT+1"
  const h = Number(offset.replace("GMT", "") || 0);
  return `${iso}T00:00:00.000${h >= 0 ? "+" : "-"}${String(Math.abs(h)).padStart(2, "0")}:00`;
}

export const todayBerlin = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());

/** Baut den Rechnungs-Payload für Lexware. */
/**
 * Baut den Rechnungs-Payload für Lexware.
 * Optional (z. B. für Shop-Bestellungen): voucherDate (JJJJ-MM-TT), delivery (Lieferung statt Leistung),
 * taxMode, title, introduction, remark – sonst gelten die App-Einstellungen.
 */
export function buildInvoicePayload({ recipient, lineItems, von, bis, settings, today = todayBerlin(),
                                      voucherDate, delivery, taxMode, taxSubType, title, introduction, remark }) {
  if (!lineItems?.length) throw new LexwareError("Rechnung ohne Positionen", 400);
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (voucherDate && !iso.test(voucherDate)) throw new LexwareError("Ungültiges Rechnungsdatum", 400);
  const address = recipient?.contactId
    ? { contactId: recipient.contactId }
    : Object.fromEntries(Object.entries({
        name: String(recipient?.name || "").trim().slice(0, 200),
        supplement: recipient?.supplement?.trim(),
        street: recipient?.street?.trim(), zip: recipient?.zip?.trim(), city: recipient?.city?.trim(),
        countryCode: (recipient?.countryCode || "DE").toUpperCase() }).filter(([, v]) => v));
  if (!address.contactId && !address.name) throw new LexwareError("Rechnungsempfänger fehlt", 400);
  const day = voucherDate || today;
  const shipping = delivery
    ? { shippingType: "delivery", shippingDate: lexDate(bis || day) }
    : von && bis && von !== bis
      ? { shippingType: "serviceperiod", shippingDate: lexDate(von), shippingEndDate: lexDate(bis) }
      : { shippingType: "service", shippingDate: lexDate(bis || von || day) };
  const mode = ["gross", "net", "vatfree"].includes(taxMode) ? taxMode : settings.taxMode || "gross";
  return {
    voucherDate: lexDate(day),
    address,
    lineItems,
    totalPrice: { currency: "EUR" },
    // taxSubType "distanceSales" = EU-Fernverkauf (OSS), Steuersatz des Ziellands
    taxConditions: taxSubType === "distanceSales" ? { taxType: mode, taxSubType } : { taxType: mode },
    shippingConditions: shipping,
    title: title ?? settings.title ?? "Rechnung",
    introduction: introduction ?? settings.intro ?? "",
    remark: remark ?? settings.remark ?? "",
  };
}
