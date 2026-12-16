import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const dir = "gen/mcp";
await mkdir(dir, { recursive: true });
const bundle = { bundle: true, minify: true, jsx: "automatic", target: "es2022", legalComments: "none" };
await build({ ...bundle, entryPoints: ["scripts/mcp/host.mjs"], outfile: dir + "/host.js" });
const { outputFiles } = await build({ ...bundle, entryPoints: ["frontend/mcp-entry.tsx"], write: false });
const css = (await readFile(dir + "/style.css", "utf8")).replaceAll(
  "./Geist.woff2",
  "data:font/woff2;base64," + (await readFile("ui/Geist.woff2")).toString("base64"),
);
for (const view of ["jobs", "candidates", "log"]) {
  await writeFile(
    dir + "/" + view + ".html",
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Applyst · 模拟投递</title>
<style>${css}html,body{overflow:auto}</style><body data-view="${view}"><div id="app">正在打开模拟批次…</div><script>${outputFiles[0].text.replaceAll("</script", "<\\/script")}</script></body></html>`,
  );
}
