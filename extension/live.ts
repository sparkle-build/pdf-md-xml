// The overview as a live local page: a small HTTP server on 127.0.0.1 inside the MCP server, so the page can save
// fields the user types (rebuild + both validators + overwrite the XML next to the invoice). Every request needs the
// random token from the URL, and the Host header must be this server (no DNS rebinding). While it runs, its address is
// in <store>/live.json, which the band reads to open the live page instead of the static Uebersicht.html.
import { randomBytes } from "node:crypto";
import { unlinkSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";

export interface Live { url: string }
export interface LiveHandlers {
  page(token: string): Promise<string>;
  save(xml: string, fields: Record<string, string>): Promise<unknown>;
}

export async function startLive(storeDir: string, h: LiveHandlers): Promise<Live> {
  const token = randomBytes(18).toString("base64url");
  let host = "";
  const server = http.createServer(async (req, res) => {
    const send = (code: number, type: string, body: string) => {
      res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
      res.end(body);
    };
    try {
      const u = new URL(req.url || "/", `http://${host}`);
      if (req.headers.host !== host || u.searchParams.get("t") !== token) return send(403, "text/plain", "forbidden");
      if (req.method === "GET" && u.pathname === "/") return send(200, "text/html; charset=utf-8", await h.page(token));
      if (req.method === "POST" && u.pathname === "/api/save") {
        if (!String(req.headers["content-type"]).startsWith("application/json")) return send(415, "text/plain", "json expected");
        let body = "";
        for await (const c of req) { body += c; if (body.length > 1e6) return send(413, "text/plain", "too large"); }
        const { xml, fields } = JSON.parse(body) as { xml: string; fields: Record<string, string> };
        if (typeof xml !== "string" || typeof fields !== "object" || !fields) return send(400, "text/plain", "bad request");
        return send(200, "application/json", JSON.stringify(await h.save(xml, fields)));
      }
      send(404, "text/plain", "not found");
    } catch (e) {
      send(500, "application/json", JSON.stringify({ error: (e as Error).message }));
    }
  });
  await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", () => ok()); });
  server.unref();
  host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  const url = `http://${host}/?t=${token}`;
  const file = path.join(storeDir, "live.json");
  await fs.mkdir(storeDir, { recursive: true });
  await fs.writeFile(file, JSON.stringify({ url, pid: process.pid }), "utf8");
  // remove the address on exit, unless another instance (Claude Desktop and Claude Code at once) wrote its own since
  process.on("exit", () => {
    try { if (JSON.parse(readFileSync(file, "utf8")).pid === process.pid) unlinkSync(file); } catch { /* gone */ }
  });
  return { url };
}
