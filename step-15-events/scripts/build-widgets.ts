// Turns each folder in widgets/ into one self-contained HTML file, dist/widgets/<name>/index.html.
// Everything goes inside the file (React, our code, the styles), because the frame a widget
// runs in may not load anything from another address.
import { statSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const WIDGETS = ["orders-table", "sales-chart", "order-form", "task-status"];
const step = join(import.meta.dirname, "..");

for (const name of WIDGETS) {
  const outDir = join(step, "dist", "widgets", name);
  await build({
    configFile: false,
    logLevel: "warn",
    root: join(step, "widgets", name),
    plugins: [viteSingleFile()],
    build: {
      outDir,
      emptyOutDir: true,
      // Browsers that know light-dark(). For older ones Vite rewrites it to follow the computer's
      // theme, and then a light chat on a dark computer gets white text on white.
      cssTarget: ["chrome123", "firefox120", "safari17.5"],
    },
  });
  console.log(`${name}: ${Math.round(statSync(join(outDir, "index.html")).size / 1024)} KB`);
}
