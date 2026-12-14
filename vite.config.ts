import { defineConfig } from "vite";

// Browser-only app: reading, conversion, XSD + Schematron validation, PDF output and Docling (WebGPU) all run
// client-side. `npm run build` writes a static site to dist/ that any web server (or file host) can serve.
export default defineConfig({
  base: "./",
  build: { outDir: "dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 4000 },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@huggingface/transformers"] },
});
