// Arca Forex Steady — make.fun predicted-forex-week-01 entrypoint.
// The grader sandbox has no network and no secrets: this program only copies
// the bind-by-receipt file PREDICTED.json from the repository root into the
// grader output directory, exactly as the bounty deliverables require.
// The live trading bot itself lives in node/bot.mjs and runs outside the
// sandbox against predicted.gg during the race window.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const candidates = [
  join(here, "PREDICTED.json"),
  join(process.cwd(), "PREDICTED.json"),
  "PREDICTED.json",
];

const source = candidates.find((p) => existsSync(p));
if (!source) {
  console.error("PREDICTED.json not found next to main.ts");
  process.exit(1);
}

const outDir = process.env.OUTPUT_DIR || "/output";
try {
  mkdirSync(outDir, { recursive: true });
} catch {
  // Output directory may already exist and be read-only apart from writes.
}
copyFileSync(source, join(outDir, "PREDICTED.json"));
console.log(`copied ${source} -> ${join(outDir, "PREDICTED.json")}`);
