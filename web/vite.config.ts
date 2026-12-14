import { defineConfig } from "vite";

// Dev: `npm run dev` (port 5173) proxies /api to the Python backend (`uv run src/webapp.py --no-browser`, port 8765).
// Build: written to ../src/static, which the Python app and the .mcpb extension serve as-is (no Node needed there).
export default defineConfig({
  server: { proxy: { "/api": "http://127.0.0.1:8765" } },
  build: { outDir: "../src/static", emptyOutDir: true },
});
