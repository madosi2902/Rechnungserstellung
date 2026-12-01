// Nachgebaute Lexware-API für Tests und lokale Vorschau.
export function fakeLexwareFetch() {
  const calls = [];
  const invoices = [
    { id: "i1", voucherNumber: "RE0101", voucherDate: "2026-10-31T00:00:00.000+01:00", contactName: "Familie Muster",
      totalAmount: 1379, voucherStatus: "paid" },
    { id: "i2", voucherNumber: "RE0102", voucherDate: "2026-10-31T00:00:00.000+01:00", contactName: "Finn Beispiel",
      totalAmount: 416, voucherStatus: "open" },
  ];
  const contacts = [
    { id: "c-muster", roles: { customer: { number: 10001 } }, person: { firstName: "Familie", lastName: "Muster" } },
    { id: "c-finn", roles: { customer: { number: 10002 } }, person: { firstName: "Finn", lastName: "Beispiel" },
      emailAddresses: { private: ["finn@example.com"] } },
    { id: "c-tc", roles: { customer: { number: 10003 } }, company: { name: "TC Grün-Weiß e.V." } },
  ];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: u.pathname, params: Object.fromEntries(u.searchParams), body,
                 auth: init.headers.Authorization });
    const ok = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    if (u.pathname === "/v1/contacts") {
      const name = u.searchParams.get("name")?.toLowerCase(), number = u.searchParams.get("number");
      const hits = contacts.filter((c) => (!name || JSON.stringify(c).toLowerCase().includes(name))
        && (!number || String(c.roles.customer.number) === number));
      return ok({ content: hits, last: true, totalPages: 1, totalElements: contacts.length });
    }
    if (u.pathname === "/v1/invoices" && init.method === "POST") {
      if (!body.address?.contactId && !body.address?.name) return ok({ message: "address missing" }, 400);
      return ok({ id: `new-${calls.length}` }, 201);
    }
    if (u.pathname === "/v1/credit-notes" && init.method === "POST") return ok({ id: "cn-1" }, 201);
    if (u.pathname === "/v1/voucherlist") {
      // wie die echte API: contactName wird ignoriert, voucherNumber filtert
      const nr = u.searchParams.get("voucherNumber");
      return ok({ content: invoices.filter((v) => !nr || v.voucherNumber === nr), last: true, totalPages: 1 });
    }
    if (u.pathname === "/v1/invoices/i1/file") return new Response("%PDF-1.4 i1", { headers: { "Content-Type": "application/pdf" } });
    if (u.pathname === "/v1/invoices/i2/file") return ok({ message: "nf" }, 404);
    if (u.pathname === "/v1/invoices/i2/document") return ok({ documentFileId: "f2" });
    if (u.pathname === "/v1/files/f2") return new Response("%PDF-1.4 i2", { headers: { "Content-Type": "application/pdf" } });
    return ok({ message: "unknown" }, 404);
  };
  return { fetchImpl, calls };
}
