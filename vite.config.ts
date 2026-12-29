import { defineConfig, Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import fs from "fs";
import path from "path";

/**
 * GitHub Pages serves 404.html for any path it cannot map to a file. Copying
 * the built index.html there turns that fallback into the SPA entry point, so
 * deep links like /terminal-playground/linux/lesson/pipes load the app instead
 * of GitHub's 404 page.
 */
const spaFallback = (): Plugin => ({
  name: "spa-404-fallback",
  apply: "build",
  closeBundle() {
    const dist = path.resolve(__dirname, "dist");
    const index = path.join(dist, "index.html");
    if (fs.existsSync(index)) {
      fs.copyFileSync(index, path.join(dist, "404.html"));
    }
  },
});

export default defineConfig({
  base: "/terminal-playground/",
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [react(), spaFallback()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // PGlite finds its files beside its own code, and its worker loads parts of it later.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  worker: { format: "es" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      // embed.html is the page other sites put in an iframe: GitHub Pages serves it at /embed too.
      input: ["index.html", "embed.html"],
      output: {
        // Split the big, rarely-changing libraries into their own chunks so a
        // deploy that only touches app code keeps them cached in the browser.
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          xterm: ["@xterm/xterm", "@xterm/addon-fit"],
          ui: ["@radix-ui/react-dialog", "@radix-ui/react-dropdown-menu", "@radix-ui/react-tooltip", "lucide-react", "sonner"],
        },
      },
    },
  },
});
