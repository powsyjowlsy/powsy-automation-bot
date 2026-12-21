import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiPort = Number(process.env["POWSY_PORT"] ?? "4317");

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // The API only answers to its own loopback Host, so the proxy rewrites it.
    proxy: { "/api": { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true } },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: true },
});
