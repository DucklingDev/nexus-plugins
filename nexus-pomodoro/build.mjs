import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("dist", { recursive: true });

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
