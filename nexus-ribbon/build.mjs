import {build} from "esbuild";
import {copyFileSync,readFileSync,renameSync} from "node:fs";
const options={bundle:true,target:"es2020",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},minify:true};
const page=await build({...options,entryPoints:["src/web.tsx"],outfile:"web.js",write:false});
const asset=ext=>page.outputFiles.find(f=>f.path.endsWith(ext)).text;
await build({...options,entryPoints:["src/main.tsx"],external:["obsidian","node:http"],format:"cjs",
  define:{...options.define,__WEB_JS__:JSON.stringify(asset(".js")),__WEB_CSS__:JSON.stringify(asset(".css")+readFileSync("src/web.css","utf8"))},
  outfile:"dist/main.js"});
copyFileSync("manifest.json","dist/manifest.json");
copyFileSync("src/editor/editor.css","dist/styles.css");
await build({...options,entryPoints:["console/index.tsx"],outfile:"dist/console/index.js",write:true});
copyFileSync("console/index.html","dist/console/index.html");
renameSync("dist/console/index.css","dist/console/styles.css");
