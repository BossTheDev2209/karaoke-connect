import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(() => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      // kuromoji's DictionaryLoader calls path.join in the browser
      path: "path-browserify",
    },
  },
  optimizeDeps: {
    include: ["kuroshiro", "kuroshiro-analyzer-kuromoji", "kuromoji", "kuromoji/src/loader/BrowserDictionaryLoader"],
  },
}));
