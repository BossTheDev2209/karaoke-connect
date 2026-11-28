// scripts/copy-kuromoji-dict.mjs
// Copies kuromoji's dictionary into public/dict so Vite serves it at /dict/.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let src;
try {
  src = join(dirname(require.resolve("kuromoji/package.json")), "dict");
} catch {
  console.warn("[copy-kuromoji-dict] kuromoji not installed; skipping");
  process.exit(0);
}
const dest = join(process.cwd(), "public", "dict");
if (!existsSync(src)) {
  console.error(`[copy-kuromoji-dict] missing ${src}`);
  process.exit(1);
}
mkdirSync(dest, { recursive: true });
const files = readdirSync(src).filter((f) => f.endsWith(".dat.gz"));
for (const f of files) copyFileSync(join(src, f), join(dest, f));
console.log(`[copy-kuromoji-dict] copied ${files.length} files to public/dict`);
