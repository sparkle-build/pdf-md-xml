import { defineConfig, type Plugin } from "vite";
import path from "node:path";

// Browser-only app: reading, conversion, the app's own validation, PDF output and Docling (WebGPU) run client-side.
// `npm run build` writes a static site to dist/. The official KoSIT validator (Java) cannot run in a browser: the dev
// and preview servers (and the Claude extension) serve /api/kosit, which runs it locally next to the app's engine.
function kositApi(): Plugin {
  let handler: ((req: never, res: never) => Promise<void>) | null = null;
  const mw = async (req: { url?: string }, res: unknown, next: () => void) => {
    if (!req.url?.startsWith("/api/kosit")) return next();
    if (!handler) {
      const { KositDaemon } = await import("./src/node/kosit-java");
      const { kositHandler } = await import("./src/node/kosit-api");
      const d = new KositDaemon({ configDir: path.resolve(__dirname, "kosit/config"),
        jar: path.resolve(__dirname, "build/cache/validator-1.6.3-standalone.jar"), log: (m) => console.log(`[kosit] ${m}`) });
      process.on("exit", () => d.stop());
      handler = kositHandler(d) as never;
    }
    await handler!(req as never, res as never);
  };
  return {
    name: "kosit-java-api",
    configureServer: (s) => { s.middlewares.use(mw as never); },
    configurePreviewServer: (s) => { s.middlewares.use(mw as never); },
  };
}

export default defineConfig({
  base: "./",
  plugins: [kositApi()],
  build: { outDir: "dist", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 4000 },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@huggingface/transformers"] },
});
