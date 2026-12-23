// Serves the built browser edition the way GitHub Pages does, to try it locally: node browser/serve.mjs [port]
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(dirname(fileURLToPath(import.meta.url))), "out"), base = process.env.NEXT_PUBLIC_BASE_PATH ?? "", port = Number(process.argv[2] ?? 3000);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };
const file = (p) => stat(p).then((s) => (s.isDirectory() ? "dir" : s), () => null);

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://x"), path = decodeURIComponent(pathname);
  if (path === "/" && base) return res.writeHead(302, { location: base + "/" }).end();
  let at = path.startsWith(base + "/") ? join(root, normalize(path.slice(base.length))) : join(root, "404.html"), code = path.startsWith(base + "/") ? 200 : 404;
  let s = await file(at);
  if (s === "dir") {
    if (!path.endsWith("/")) return res.writeHead(301, { location: pathname + "/" + new URL(req.url, "http://x").search }).end();
    s = await file((at = join(at, "index.html")));
  }
  if (!s || s === "dir") { at = join(root, "404.html"); s = await file(at); code = 404; }
  res.writeHead(code, { "content-type": types[extname(at)] ?? "application/octet-stream", "content-length": s.size, "cache-control": "max-age=600" });
  createReadStream(at).pipe(res);
}).listen(port, "0.0.0.0", () => console.log(`http://localhost:${port}${base}/`));
