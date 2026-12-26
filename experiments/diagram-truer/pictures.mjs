// Side by side pictures of two versions, drawn by the site's own compiler and
// Mermaid settings: bun --conditions=react-server experiments/diagram-truer/pictures.mjs <old tag@model> <new tag@model> <repo,...>
import { build } from "esbuild";
import puppeteer from "puppeteer-core";
import { compileDiagramGraph } from "~/server/generate/graph";
import { fileOf, OUT, slugsOf } from "./load";
const [before, after, which] = process.argv.slice(2);
const chrome = process.env.CHROME;
const { outputFiles } = await build({
  stdin: {
    contents: `import mermaid from "mermaid"; import { buildMermaidConfig } from "~/features/diagram/mermaid-config";
      window.draw = async (id, chart) => { mermaid.initialize({ ...buildMermaidConfig({ isDark: false }), htmlLabels: false }); const { svg } = await mermaid.render("d" + id, chart); document.getElementById(id).innerHTML = svg; };`,
    resolveDir: `${import.meta.dir}/../..`,
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  tsconfig: `${import.meta.dir}/../../tsconfig.json`,
  define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ["--no-sandbox"],
});
for (const slug of await slugsOf(which)) {
  const [username, repo] = slug.split("/");
  const page = await browser.newPage();
  await page.setViewport({ width: 2600, height: 1400, deviceScaleFactor: 1.5 });
  await page.setContent(`<style>body{margin:0;font-family:Archivo,"Inter",Helvetica,sans-serif;background:#fff;color:#0f172a}
    h1{font-size:30px;margin:28px 32px 6px}main{display:grid;grid-template-columns:1fr 1fr;gap:28px;padding:16px 32px 32px}
    section{border:1px solid #cbd5e1;border-radius:12px;padding:18px;overflow:hidden}h2{font-size:24px;margin:0 0 4px}p{margin:0 0 14px;color:#475569;font-size:18px}
    section svg{width:100%!important;max-width:none!important;height:auto}</style>
    <h1>${slug}</h1><main><section><h2>Before</h2><p id="ta"></p><div id="a"></div></section><section><h2>After</h2><p id="tb"></p><div id="b"></div></section></main>`);
  await page.addScriptTag({ content: outputFiles[0].text });
  for (const [id, arm] of [
    ["a", before],
    ["b", after],
  ]) {
    const graph = await Bun.file(
      `${OUT}/runs/${arm}/${fileOf(slug)}__1.graph.json`,
    ).json();
    const chart = compileDiagramGraph({
      graph,
      username,
      repo,
      branch: "HEAD",
    });
    await page.evaluate(
      async (i, c, t) => {
        await window.draw(i, c);
        document.getElementById("t" + i).textContent = t;
      },
      id,
      chart,
      `${graph.nodes.length} parts, ${graph.edges.length} arrows`,
    );
  }
  const file = `${OUT}/pics/${fileOf(slug)}.png`;
  await page.screenshot({ path: file, fullPage: true });
  console.log(file);
  await page.close();
}
await browser.close();
