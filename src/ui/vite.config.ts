import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "src/ui",
  envDir: "../..",
  plugins: [react()],
  build: {
    outDir: "../../dist/ui",
    emptyOutDir: true,
  },
  server: {
    port: 4401,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4400",
      },
    },
  },
});
