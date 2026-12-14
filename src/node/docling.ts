// Docling for the extension: scans and photos (or any file, when the user picks the Docling reader) -> Markdown.
//   1. a locally installed Docling (the `docling` command from `pip install docling`), if found: it reads PDFs and
//      images with its own layout model and OCR;
//   2. otherwise Granite-Docling-258M (ONNX) with transformers.js on onnxruntime-node (CPU), shipped with the
//      extension for macOS on Apple silicon and Windows x64. The model is downloaded once from Hugging Face into the
//      user cache folder.
// Reading takes from seconds to minutes, longer than an MCP tool call may wait. So a run starts in the background:
// read() waits up to `waitMs` and otherwise throws DoclingPending, and the next call for the same file picks up the
// result.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { doctagsToMarkdown } from "../core/doctags";
import { imageAsPdf, scanPageRgb } from "./page-images";

export const MODEL_ID = "onnx-community/granite-docling-258M-ONNX";
const MAX_PAGES = 6;

export class DoclingPending extends Error {
  constructor(message: string) { super(message); this.name = "DoclingPending"; }
}

export interface DoclingResult { markdown: string; via: string }

// ---------------------------------------------------------------- 1. local docling command
const CANDIDATES = process.platform === "win32" ? ["docling.exe"] : ["docling"];
const EXTRA_DIRS = process.platform === "win32" ? [] : [
  "/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local", "bin"),
  ...(process.platform === "darwin" ? [path.join(os.homedir(), "Library", "Python")] : []),
];
let cliPath: string | null | undefined;
/** Path of the `docling` command, if installed (PATH, Homebrew, ~/.local/bin, pipx, ~/Library/Python/x/bin). */
export async function findDoclingCli(): Promise<string | null> {
  if (cliPath !== undefined) return cliPath;
  const dirs = [...(process.env.PATH || "").split(path.delimiter), ...EXTRA_DIRS];
  if (process.platform === "darwin") {
    const py = path.join(os.homedir(), "Library", "Python");
    for (const v of await fs.readdir(py).catch(() => [] as string[])) dirs.push(path.join(py, v, "bin"));
  }
  for (const d of dirs) for (const c of CANDIDATES) if (d && existsSync(path.join(d, c))) return (cliPath = path.join(d, c));
  return (cliPath = null);
}

async function viaCli(cli: string, file: string): Promise<DoclingResult> {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), "docling-"));
  try {
    await new Promise<void>((resolve, reject) => execFile(cli, [file, "--to", "md", "--image-export-mode", "placeholder", "--output", out],
      { timeout: 15 * 60_000, maxBuffer: 32 << 20 }, (e, _o, err) => (e ? reject(new Error(`docling failed: ${(err || e.message).toString().trim().slice(-500)}`)) : resolve())));
    const md = (await fs.readdir(out)).find((f) => f.endsWith(".md"));
    if (!md) throw new Error("docling wrote no Markdown");
    return { markdown: await fs.readFile(path.join(out, md), "utf8"), via: "Docling (installed docling command)" };
  } finally { await fs.rm(out, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- 2. Granite-Docling on onnxruntime-node
/** Is the onnxruntime binary for this platform there? The extension ships it for macOS arm64 and Windows x64. */
let graniteOk: boolean | undefined;
export function graniteSupported(): boolean {
  if (graniteOk !== undefined) return graniteOk;
  try {
    const dir = path.dirname(require.resolve("onnxruntime-node/package.json"));
    graniteOk = existsSync(path.join(dir, "bin", "napi-v6", process.platform, process.arch));
  } catch { graniteOk = false; }
  return graniteOk;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
let granite: Promise<{ tf: Any; processor: Any; model: Any }> | null = null;
function loadGranite(cacheDir: string, progress: (m: string) => void) {
  granite ??= (async () => {
    const tf: Any = require("@huggingface/transformers");
    tf.env.cacheDir = path.join(cacheDir, "models");
    tf.env.allowLocalModels = false;
    const files = new Map<string, number>();
    const cb = (p: { status: string; file?: string; progress?: number }) => {
      if (p.status === "progress" && p.file) {
        files.set(p.file, p.progress ?? 0);
        progress(`downloading the Granite-Docling model (once): ${([...files.values()].reduce((a, b) => a + b, 0) / files.size).toFixed(0)} %`);
      }
    };
    progress("loading the Granite-Docling model");
    const processor = await tf.AutoProcessor.from_pretrained(MODEL_ID, { progress_callback: cb });
    const model = await tf.AutoModelForVision2Seq.from_pretrained(MODEL_ID, {
      dtype: { embed_tokens: "fp16", vision_encoder: "fp32", decoder_model_merged: "fp32" },
      device: "cpu", progress_callback: cb,
    });
    return { tf, processor, model };
  })();
  granite.catch(() => (granite = null));
  return granite;
}

async function viaGranite(file: string, pdfjs: Any, cacheDir: string, progress: (m: string) => void): Promise<DoclingResult> {
  const ext = path.extname(file).toLowerCase();
  let bytes: Uint8Array = new Uint8Array(await fs.readFile(file));
  if ([".png", ".jpg", ".jpeg"].includes(ext)) bytes = await imageAsPdf(bytes, ext);
  else if (ext !== ".pdf") throw new Error(`Granite-Docling reads PDF, PNG and JPEG, not ${ext}`);
  const pages = await scanPageRgb(pdfjs, bytes, MAX_PAGES);
  if (!pages.length) throw new Error("no page images found (Granite-Docling here reads scans and photos; use the text reader for PDFs with text)");
  const { tf, processor, model } = await loadGranite(cacheDir, progress);
  const parts: string[] = [];
  for (const [i, p] of pages.entries()) {
    progress(`reading page ${i + 1} of ${pages.length}`);
    const image = new tf.RawImage(new Uint8ClampedArray(p.rgb.buffer, p.rgb.byteOffset, p.rgb.length), p.width, p.height, 3);
    const messages = [{ role: "user", content: [{ type: "image" }, { type: "text", text: "Convert this page to docling." }] }];
    const prompt = processor.apply_chat_template(messages, { add_generation_prompt: true });
    const inputs = await processor(prompt, [image], { do_image_splitting: true });
    let tokens = 0;
    const streamer = new tf.TextStreamer(processor.tokenizer, {
      skip_prompt: true, skip_special_tokens: false,
      callback_function: () => { if (++tokens % 64 === 0) progress(`reading page ${i + 1} of ${pages.length} (${tokens} tokens)`); },
    });
    const generated = await model.generate({ ...inputs, max_new_tokens: 4096, streamer });
    const n = inputs.input_ids.dims.at(-1);
    parts.push(doctagsToMarkdown(processor.batch_decode(generated.slice(null, [n, null]), { skip_special_tokens: false })[0]));
  }
  return { markdown: parts.join("\n\n---\n\n"), via: "Granite-Docling-258M (built in, CPU)" };
}

// ---------------------------------------------------------------- background runs
interface Run { key: string; status: string; started: number; done: Promise<DoclingResult>; result?: DoclingResult; error?: Error }
const runs = new Map<string, Run>();
let queue: Promise<unknown> = Promise.resolve(); // one Docling run at a time (CPU and memory heavy)

export async function doclingAvailable(): Promise<string | null> {
  if (await findDoclingCli()) return "the installed docling command";
  if (graniteSupported()) return "the built-in Granite-Docling model";
  return null;
}

/** Markdown for a file, read by Docling. Waits up to waitMs, else throws DoclingPending (the run continues). */
export async function readWithDocling(file: string, opts: { pdfjs: Any; cacheDir: string; waitMs: number }): Promise<DoclingResult> {
  const st = await fs.stat(file);
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  let run = runs.get(file);
  if (run && run.key !== key) { runs.delete(file); run = undefined; }
  if (run?.error) { runs.delete(file); throw run.error; }
  if (run?.result) { runs.delete(file); return run.result; }
  if (!run) {
    const cli = await findDoclingCli();
    if (!cli && !graniteSupported()) throw new Error(`Docling is not available on this computer (${process.platform}/${process.arch}): install it with "pip install docling"`);
    const r: Run = { key, status: "starting", started: Date.now(), done: null as never };
    r.status = "waiting for another Docling run";
    r.done = queue.then(() => { r.status = cli ? "running the docling command" : "starting"; r.started = Date.now();
      return cli ? viaCli(cli, file) : viaGranite(file, opts.pdfjs, opts.cacheDir, (m) => (r.status = m)); })
      .then((x) => (r.result = x), (e: Error) => { r.error = e; throw e; });
    queue = r.done.catch(() => undefined);
    r.done.catch(() => undefined);
    runs.set(file, (run = r));
  }
  const timer = new Promise<null>((resolve) => setTimeout(() => resolve(null), opts.waitMs));
  const res = await Promise.race([run.done.catch(() => null), timer]);
  if (run.error) { runs.delete(file); throw run.error; }
  if (res) { runs.delete(file); return res; }
  throw new DoclingPending(`Docling is still reading ${path.basename(file)} (${run.status}, ${Math.round((Date.now() - run.started) / 1000)} s so far).`);
}
