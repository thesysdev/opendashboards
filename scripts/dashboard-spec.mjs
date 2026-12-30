// Writes @openuidev/dashboard-library's spec, prompt options and functions for the server:
// OpenUI Cloud generates dashboards against the first two, and view_dashboard works out what a
// dashboard shows with the third. The library's components are client modules, so the server
// reads these files instead of importing the package. Regenerated, never edited.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const { library, promptOptions } = await import("@openuidev/dashboard-library");
const { preamble, examples, additionalRules } = promptOptions;

const out = "lib/dashboards/generated";
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/dashboard.spec.json`, `${JSON.stringify(library.toSpec(), null, 2)}\n`);
writeFileSync(`${out}/dashboard.prompt.json`, `${JSON.stringify({ preamble, examples, additionalRules }, null, 2)}\n`);

// The functions programs call (@DateRange), without the components around them.
const libraryDir = dirname(fileURLToPath(import.meta.resolve("@openuidev/dashboard-library")));
await build({
  entryPoints: [join(libraryDir, "lib/functions.mjs")],
  outfile: `${out}/dashboard.functions.mjs`,
  bundle: true,
  format: "esm",
  platform: "neutral",
  external: ["zod", "zod/v4", "@openuidev/lang-core"],
  // The same defineFunction, without React.
  alias: { "@openuidev/react-lang": "@openuidev/lang-core" },
  logLevel: "error",
});
const { dashboardFunctions } = await import(`../${out}/dashboard.functions.mjs`);
const missing = Object.keys(library.functions).filter((name) => !dashboardFunctions.some((fn) => fn.name === name));
if (missing.length) throw new Error(`The dashboard library's functions moved: ${missing.join(", ")} not found in lib/functions.mjs`);
writeFileSync(
  `${out}/dashboard.functions.d.mts`,
  "export const dashboardFunctions: { name: string; fn: (args: never) => unknown }[];\n",
);

console.log(`Wrote ${out}: dashboard.spec.json, dashboard.prompt.json and dashboard.functions.mjs`);
