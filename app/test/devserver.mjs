// Lokale Vorschau mit nachgebauter Lexware-API:  APP_PASSWORD=test node test/devserver.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { handle } from "../netlify/functions/api.mjs";
import { createLexware } from "../lib/lexware.mjs";
import { fakeLexwareFetch } from "./fake-lexware.mjs";

process.env.APP_PASSWORD ||= "test";
process.env.LEXWARE_API_KEY ||= "fake";
const { fetchImpl } = fakeLexwareFetch();
const lexwareFactory = (o) => createLexware({ ...o, fetchImpl, minInterval: 0 });
const root = new URL("../public/", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
                ".webmanifest": "application/manifest+json" };

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname.startsWith("/api/")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await handle(new Request(url, { method: req.method, headers: req.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined }), { lexwareFactory });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  const file = join(root, normalize(url.pathname === "/" ? "/index.html" : url.pathname));
  try {
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" });
    res.end(await readFile(file));
  } catch { res.writeHead(404).end(); }
}).listen(process.env.PORT || 8888, () => console.log(`http://localhost:${process.env.PORT || 8888}`));
