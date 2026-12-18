import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("dist/console", { recursive: true });

await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "cjs",
  external: ["obsidian"],
  target: "es2020",
  minify: true,
  outfile: "dist/main.js"
});

for (const file of ["manifest.json", "styles.css"]) {
  copyFileSync(file, `dist/${file}`);
}

await build({
  entryPoints: ["src/console.ts"],
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: true,
  outfile: "dist/console/index.js"
});

for (const file of ["index.html", "styles.css"]) {
  copyFileSync(`console/${file}`, `dist/console/${file}`);
}
