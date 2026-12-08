import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(root, "src/renderer"),
  base: "./",
  plugins: [react()],
  build: {
    outDir: path.join(root, "dist/renderer"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.join(root, "src/renderer/index.html"),
        confirm: path.join(root, "src/renderer/confirm.html"),
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5273,
    strictPort: true,
  },
});
