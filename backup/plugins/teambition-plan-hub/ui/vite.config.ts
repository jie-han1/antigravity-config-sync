import { defineConfig } from "vite"
import vue from "@vitejs/plugin-vue"
import { viteSingleFile } from "vite-plugin-singlefile"
import path from "node:path"

export default defineConfig({
  root: path.resolve(__dirname),
  plugins: [vue(), viteSingleFile()],
  build: {
    outDir: path.resolve(__dirname, "../dist/ui"),
    emptyOutDir: true,
    assetsInlineLimit: 10000000,
    rollupOptions: {
      input: path.resolve(__dirname, "index.html"),
      output: {
        entryFileNames: "app.js",
      },
    },
  },
})
