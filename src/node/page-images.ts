// Scans without a text layer: hand the page images to Claude (who reads them with vision) instead of running OCR here.
// pdf.js decodes each page's largest image; it is scaled down to at most MAX_SIDE pixels and encoded as PNG.
import zlib from "node:zlib";

const MAX_SIDE = 2000;

export interface PageImage { mimeType: string; data: string; page: number; width: number; height: number }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Pdfjs = any;

interface Img { width: number; height: number; data: Uint8Array | Uint8ClampedArray; kind: number }

export async function scanPageImages(pdfjs: Pdfjs, bytes: Uint8Array, maxPages = 4): Promise<PageImage[]> {
  const task = pdfjs.getDocument({ data: bytes.slice(), disableFontFace: true, isOffscreenCanvasSupported: false, useWorkerFetch: false, verbosity: 0 });
  const doc = await task.promise;
  const out: PageImage[] = [];
  try {
    for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
      const page = await doc.getPage(p);
      const ops = await page.getOperatorList();
      let best: Img | null = null;
      for (let i = 0; i < ops.fnArray.length; i++) {
        if (ops.fnArray[i] !== pdfjs.OPS.paintImageXObject) continue;
        const id = ops.argsArray[i][0] as string;
        const objs = id.startsWith("g_") ? page.commonObjs : page.objs;
        const img = await new Promise<Img | null>((resolve) => objs.get(id, resolve));
        if (img?.data && (!best || img.width * img.height > best.width * best.height)) best = img;
      }
      if (best) out.push({ ...encodePng(toRgb(best), best.width, best.height), page: p });
    }
  } finally { await task.destroy(); }
  return out;
}

/** pdf.js image kinds: 1 = 1 bit grey (rows padded to bytes), 2 = RGB, 3 = RGBA. */
function toRgb(img: Img): Uint8Array {
  const { width: w, height: h, data, kind } = img;
  if (kind === 2) return data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.length);
  const rgb = new Uint8Array(w * h * 3);
  if (kind === 3) for (let i = 0, j = 0; i < w * h; i++, j += 4) rgb.set([data[j], data[j + 1], data[j + 2]], i * 3);
  else {
    const stride = (w + 7) >> 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = (data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
      rgb.fill(v, (y * w + x) * 3, (y * w + x) * 3 + 3);
    }
  }
  return rgb;
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(b: Buffer) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Box-filter down to MAX_SIDE, then PNG (8-bit RGB). */
function encodePng(rgb: Uint8Array, w: number, h: number) {
  const f = Math.max(1, Math.ceil(Math.max(w, h) / MAX_SIDE));
  const W = Math.floor(w / f), H = Math.floor(h / f);
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += rgb[((y * f + dy) * w + x * f + dx) * 3 + c];
      raw[y * (W * 3 + 1) + 1 + x * 3 + c] = Math.round(s / (f * f));
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const t = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(t));
    return Buffer.concat([len, t, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
  return { mimeType: "image/png", data: png.toString("base64"), width: W, height: H };
}
