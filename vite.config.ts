import preact from "@preact/preset-vite";
import { defineConfig } from "vite";

// `npm run dev` also starts Wrangler, which runs the server on 8787.
export default defineConfig({
  plugins: [preact()],
  server: { proxy: { "/api": { target: "http://localhost:8787", ws: true } } },
});
