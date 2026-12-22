import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, rmSync } from "node:fs";

const { id, version } = JSON.parse(readFileSync("dist/manifest.json", "utf8"));
const name = `${id}-${version}.zip`;
const temp = `.package-${process.pid}.zip`;

try {
  execFileSync(
    "zip",
    [
      "-q",
      `../${temp}`,
      "main.js",
      "manifest.json",
      "styles.css",
      "console/index.html",
      "console/index.js",
      "console/styles.css"
    ],
    { cwd: "dist" }
  );
  renameSync(temp, name);
} finally {
  rmSync(temp, { force: true });
}
