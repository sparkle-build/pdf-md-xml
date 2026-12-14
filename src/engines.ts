// Browser engines for the validator: SaxonJS, xmllint-wasm (libxml2), and the KoSIT files under /kosit.
//
// SaxonJS: npm only ships the Node build (SaxonJS2N.js). It runs in the browser when loaded unmodified as a classic
// script (sloppy mode: it assigns a few implicit globals) with stand-ins for the Node modules it requires. Those
// are only used to load files or URLs, which this app never asks it to do: stylesheets are passed as compiled SEF
// objects and documents as DOM nodes.
import { validateXML } from "xmllint-wasm";
import { Validator, type Engines } from "./core/validator";

const base = import.meta.env.BASE_URL;

function loadSaxon(): Promise<Engines["saxon"]> {
  const w = window as unknown as Record<string, unknown>;
  if (w.SaxonJS) return Promise.resolve(w.SaxonJS as Engines["saxon"]);
  const no = (what: string) => () => { throw new Error(`${what} is not available in the browser`); };
  const shims: Record<string, unknown> = {
    fs: { readFileSync: no("fs.readFileSync"), existsSync: () => false, writeFileSync: no("fs.writeFileSync"), createWriteStream: no("fs.createWriteStream") },
    path: { resolve: (...p: string[]) => p.join("/"), join: (...p: string[]) => p.join("/"), dirname: (p: string) => p.replace(/\/[^/]*$/, ""), sep: "/", isAbsolute: (p: string) => p.startsWith("/") },
    url: { URL, fileURLToPath: (u: string) => String(u).replace(/^file:\/\//, ""), pathToFileURL: (p: string) => new URL("file://" + p) },
    util: { format: (...a: unknown[]) => a.map(String).join(" "), inspect: String, promisify: (f: unknown) => f, TextDecoder, TextEncoder },
    stream: { Stream: class {}, Readable: class {}, Writable: class {} },
    axios: { get: no("axios.get"), request: no("axios.request") },
  };
  const module = { exports: {} as unknown };
  w.module = module;
  w.exports = module.exports;
  w.require = (name: string) => {
    if (name in shims) return shims[name];
    throw new Error(`SaxonJS asked for the Node module ${name}`);
  };
  w.global ??= window;
  w.process ??= { platform: "browser", env: {}, stdout: { write: (s: string) => console.log(s) } };
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = base + "saxon/SaxonJS2N.js";
    s.onload = () => {
      const sx = (module.exports as { transform?: unknown }).transform ? module.exports : w.SaxonJS;
      delete w.module; delete w.exports; delete w.require;
      if (!sx) return reject(new Error("SaxonJS did not initialise"));
      w.SaxonJS = sx;
      resolve(sx as Engines["saxon"]);
    };
    s.onerror = () => reject(new Error("Could not load SaxonJS (saxon/SaxonJS2N.js)"));
    document.head.appendChild(s);
  });
}

let v: Promise<Validator> | null = null;
export function browserValidator(): Promise<Validator> {
  v ??= (async () => Validator.create({
    saxon: await loadSaxon(),
    validateXML: validateXML as unknown as Engines["validateXML"],
    load: async (p) => {
      const r = await fetch(base + "kosit/" + p);
      if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
      return r.text();
    },
  }))();
  v.catch(() => (v = null));
  return v;
}
