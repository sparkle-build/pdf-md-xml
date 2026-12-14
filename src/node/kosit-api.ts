// HTTP endpoint the browser UI uses to get the official KoSIT (Java) result next to its own:
//   GET  /api/kosit  -> { available, info } (starts the daemon)
//   POST /api/kosit  (body: the XML) -> { available, info, result } | { available: false, error }
// Served by the Claude extension's local UI server and by `npm run dev` / `npm run preview`.
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseKositReport } from "../core/kosit";
import type { KositDaemon } from "./kosit-java";

export function kositHandler(daemon: KositDaemon) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const json = (code: number, body: unknown) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return json(403, { error: "forbidden" });
    try {
      if (req.method === "GET") { await daemon.start(); return json(200, { available: true, info: daemon.info }); }
      if (req.method !== "POST") return json(405, { error: "method not allowed" });
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const { reportXml: _drop, ...result } = parseKositReport((await daemon.validate(Buffer.concat(chunks))).reportXml);
      void _drop;
      json(200, { available: true, info: daemon.info, result });
    } catch (e) {
      json(200, { available: false, error: (e as Error).message });
    }
  };
}
