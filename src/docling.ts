// Granite-Docling-258M on WebGPU (transformers.js): page image -> DocTags -> Markdown.
// Only used for scans and images, or when the user picks it: on PDFs with a text layer the text-layer reader is
// faster and far more accurate. The model (~500 MB) is downloaded from Hugging Face once and cached by the browser.
import type { PdfDoc } from "./core/pdf";
import { doctagsToMarkdown } from "./core/doctags";

export const MODEL_ID = "onnx-community/granite-docling-258M-ONNX";

export async function webgpuStatus(): Promise<{ ok: boolean; reason: string }> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return { ok: false, reason: "This browser has no WebGPU (use a current Chrome, Edge or Safari 26+)." };
  try {
    if (!(await gpu.requestAdapter())) return { ok: false, reason: "WebGPU is present but no GPU adapter is available." };
  } catch (e) {
    return { ok: false, reason: `WebGPU adapter request failed: ${(e as Error).message}` };
  }
  return { ok: true, reason: "" };
}

type Progress = (msg: string) => void;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let loaded: Promise<{ tf: any; processor: any; model: any }> | null = null;

function load(progress?: Progress) {
  loaded ??= (async () => {
    const tf = await import("@huggingface/transformers");
    const files = new Map<string, number>();
    const cb = (p: { status: string; file?: string; progress?: number; loaded?: number; total?: number }) => {
      if (p.status === "progress" && p.file) {
        files.set(p.file, p.progress ?? 0);
        const avg = [...files.values()].reduce((a, b) => a + b, 0) / files.size;
        progress?.(`Downloading Granite-Docling model… ${avg.toFixed(0)} %`);
      }
    };
    const processor = await tf.AutoProcessor.from_pretrained(MODEL_ID, { progress_callback: cb });
    const model = await tf.AutoModelForVision2Seq.from_pretrained(MODEL_ID, {
      dtype: { embed_tokens: "fp16", vision_encoder: "fp32", decoder_model_merged: "fp32" },
      device: "webgpu",
      progress_callback: cb,
    });
    return { tf, processor, model };
  })();
  loaded.catch(() => (loaded = null));
  return loaded;
}

async function pageCanvases(input: { bytes: Uint8Array; name: string; pdf?: PdfDoc }, maxPages: number): Promise<HTMLCanvasElement[]> {
  if (!input.pdf) {
    const bmp = await createImageBitmap(new Blob([input.bytes.slice()]));
    const c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    c.getContext("2d")!.drawImage(bmp, 0, 0);
    return [c];
  }
  const out: HTMLCanvasElement[] = [];
  for (let n = 1; n <= Math.min(input.pdf.numPages, maxPages); n++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page: any = await input.pdf.getPage(n);
    const vp = page.getViewport({ scale: 2 }); // ~144 dpi: enough for the processor's 512 px tiles
    const c = document.createElement("canvas");
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    out.push(c);
  }
  return out;
}

/** Markdown for an image or the pages of a PDF. */
export async function doclingMarkdown(input: { bytes: Uint8Array; name: string; pdf?: PdfDoc }, progress?: Progress, maxPages = 10): Promise<string> {
  const st = await webgpuStatus();
  if (!st.ok) throw new Error(st.reason);
  progress?.("Loading Granite-Docling (WebGPU)…");
  const { tf, processor, model } = await load(progress);
  const pages = await pageCanvases(input, maxPages);
  const parts: string[] = [];
  for (const [i, canvas] of pages.entries()) {
    progress?.(`Docling: reading page ${i + 1} of ${pages.length}…`);
    const image = await tf.RawImage.fromCanvas(canvas);
    const messages = [{ role: "user", content: [{ type: "image" }, { type: "text", text: "Convert this page to docling." }] }];
    const text = processor.apply_chat_template(messages, { add_generation_prompt: true });
    const inputs = await processor(text, [image], { do_image_splitting: true });
    let tokens = 0;
    const streamer = new tf.TextStreamer(processor.tokenizer, {
      skip_prompt: true, skip_special_tokens: false,
      callback_function: () => { if (++tokens % 64 === 0) progress?.(`Docling: page ${i + 1}/${pages.length}, ${tokens} tokens…`); },
    });
    const generated = await model.generate({ ...inputs, max_new_tokens: 4096, streamer });
    const prompt = inputs.input_ids.dims.at(-1);
    const doctags: string = processor.batch_decode(generated.slice(null, [prompt, null]), { skip_special_tokens: false })[0];
    parts.push(doctagsToMarkdown(doctags));
  }
  if (input.pdf && input.pdf.numPages > maxPages) parts.push(`(Only the first ${maxPages} pages were read.)`);
  return parts.join("\n\n---\n\n");
}
