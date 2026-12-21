import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { originRewriter } from "./devProxy.ts";

const apiPort = Number(process.env["POWSY_PORT"] ?? "4317");
const devPort = 5173;
const apiOrigin = `http://127.0.0.1:${String(apiPort)}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: devPort,
    strictPort: true,
    proxy: {
      "/api": {
        target: apiOrigin,
        // The API only answers to its own loopback Host, so the proxy rewrites it.
        changeOrigin: true,
        // Writes need the API's own Origin; see devProxy.ts. The server guard is unchanged.
        configure: (proxy) => {
          proxy.on("proxyReq", originRewriter(devPort, apiOrigin));
        },
      },
    },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: true },
});
