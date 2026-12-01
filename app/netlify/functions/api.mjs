// Ein einziger Endpunkt für alle Server-Aufgaben der App: /api/*
import { checkPassword, issueToken, verifyToken } from "../../lib/auth.mjs";
import { buildInvoicePayload, createLexware, LexwareError } from "../../lib/lexware.mjs";
import { loadSettings, saveSettings } from "../../lib/store.mjs";
import { payerHints } from "../../lib/hints.mjs";

const env = (k) => globalThis.Netlify?.env?.get?.(k) ?? process.env[k];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json",
                                                           "Cache-Control": "no-store" } });

export async function handle(req, { lexwareFactory } = {}) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";
  const password = env("APP_PASSWORD");
  const secret = env("APP_SECRET") || password;

  if (path === "/status") {
    return json({ ready: Boolean(password && env("LEXWARE_API_KEY")), passwordSet: Boolean(password),
                  lexwareKeySet: Boolean(env("LEXWARE_API_KEY")) });
  }
  if (path === "/login" && req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    if (!checkPassword(body.password, password)) {
      await new Promise((r) => setTimeout(r, 800)); // bremst Passwort-Raten
      return json({ error: "Falsches Passwort" }, 401);
    }
    return json({ token: issueToken(secret) });
  }

  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!verifyToken(token, secret)) return json({ error: "Bitte neu anmelden" }, 401);

  const lexware = () => (lexwareFactory || createLexware)({
    apiKey: env("LEXWARE_API_KEY"), baseUrl: env("LEXWARE_BASE_URL") || undefined });

  try {
    if (path === "/settings" && req.method === "GET") return json(await loadSettings());
    if (path === "/settings" && req.method === "PUT") {
      return json(await saveSettings(await req.json()));
    }

    if (path === "/contacts" && req.method === "GET") {
      return json(await lexware().searchCustomers(url.searchParams.get("q")));
    }

    if (path === "/payer-hints" && req.method === "POST") {
      const { names = [] } = await req.json();
      return json(payerHints(names.slice(0, 300), await lexware().recentInvoices(4)));
    }

    if (path === "/articles" && req.method === "GET") return json(await lexware().listArticles());

    if (path === "/ping" && req.method === "GET") return json(await lexware().ping());

    if (path === "/invoices" && req.method === "POST") {
      const body = await req.json();
      const settings = await loadSettings();
      const payload = buildInvoicePayload({ ...body, settings });
      const created = await lexware().createInvoice(payload, { finalize: false });
      return json({ id: created.id, ok: true });
    }

    if (path === "/contacts" && req.method === "POST") {
      return json(await lexware().createPersonContact(await req.json()));
    }

    if (path === "/credit-notes" && req.method === "POST") {
      const body = await req.json();
      const payload = buildInvoicePayload({ ...body, settings: await loadSettings() });
      const created = await lexware().createCreditNote(payload, body.precedingId);
      return json({ id: created.id, ok: true });
    }

    if (path === "/invoices" && req.method === "GET") {
      const p = Object.fromEntries(url.searchParams);
      return json(await lexware().searchInvoices(p));
    }

    const det = path.match(/^\/(invoices|credit-notes)\/([\w-]+)$/);
    if (det && req.method === "GET") return json(await lexware().invoiceDetails(det[2], det[1]));

    const pdf = path.match(/^\/(invoices|credit-notes)\/([\w-]+)\/pdf$/);
    if (pdf && req.method === "GET") {
      const data = await lexware().invoicePdf(pdf[2], pdf[1]);
      return new Response(data, { headers: { "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="Beleg_${pdf[2]}.pdf"`, "Cache-Control": "no-store" } });
    }

    return json({ error: "Unbekannte Adresse" }, 404);
  } catch (err) {
    if (err instanceof LexwareError) {
      return json({ error: err.message, details: err.details }, err.status >= 400 && err.status < 600 ? err.status : 502);
    }
    console.error(err);
    return json({ error: "Interner Fehler" }, 500);
  }
}

export default (req) => handle(req);

export const config = { path: "/api/*" };
