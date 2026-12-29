/** Builds the npm package into package/dist: `yarn build:package`. */
import path from "path";
import { defineConfig, Plugin, transformWithEsbuild } from "vite";

/** Vite does not make a library small. This one is also used straight from a CDN. */
const minify = (): Plugin => ({
  name: "minify-package",
  async generateBundle(_, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === "chunk") file.code = (await transformWithEsbuild(file.code, file.fileName, { minify: true, target: "es2022", legalComments: "none", sourcemap: false })).code;
    }
  },
});

export default defineConfig({
  plugins: [minify()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  publicDir: false,
  build: {
    target: "es2022",
    outDir: "package/dist",
    emptyOutDir: true,
    minify: false,
    lib: { entry: "src/embed/package.ts", formats: ["es"] },
    // Everything goes in: there is nothing else to install, and no version of xterm to agree on.
    rollupOptions: { output: { entryFileNames: "index.js", chunkFileNames: "[name]-[hash].js" } },
  },
});
