// Builds index.html: a single self-contained page with React and the whole
// instrument inlined, so it runs from GitHub Pages, from a static host, or by
// double-clicking the file. No network access at runtime.
import * as esbuild from "esbuild";
import { writeFileSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");

const shared = {
  bundle: true,
  format: "iife",
  jsx: "automatic",
  target: ["es2020"],
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "none",
  logLevel: "info",
};

const PAGE = (js) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#F5C518">
<meta name="description" content="BIGGIE SIZE MEAL - an evolving arpeggio synthesizer with a clip-proof signal chain.">
<title>Biggie Size Meal</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23F5C518'/%3E%3Cpath d='M8 21V11h3.2l2.3 5 2.3-5H19v10h-2.6v-5.6L14.6 19h-2.2l-1.8-3.6V21z' fill='%23B81111'/%3E%3C/svg%3E">
<style>
  html,body{margin:0;padding:0;background:#F5C518;}
  body{-webkit-text-size-adjust:100%;overscroll-behavior:none;}
  #root{min-height:100vh;}
  #boot{font:900 13px 'Arial Black',sans-serif;color:#B81111;text-align:center;padding:40px 16px;letter-spacing:2px;}
</style>
</head>
<body>
<div id="root"><div id="boot">BIGGIE SIZE MEAL &mdash; LOADING&hellip;</div></div>
<script>${js}</script>
</body>
</html>
`;

async function build() {
  const out = await esbuild.build({
    ...shared,
    entryPoints: ["src/main.jsx"],
    minify: true,
    write: false,
    outfile: "app.js",
  });
  writeFileSync("index.html", PAGE(out.outputFiles[0].text));

  // Unminified ESM copy of the instrument, used by the test suite.
  mkdirSync("build", { recursive: true });
  await esbuild.build({
    ...shared,
    entryPoints: ["test/harness.js"],
    format: "esm",
    minify: false,
    external: ["react", "react-dom", "react-dom/client", "react/jsx-runtime"],
    outfile: "build/harness.mjs",
  });

  // Self-contained page that renders the signal chain through an
  // OfflineAudioContext and reports true peak levels (see test/render.test.mjs).
  const probe = await esbuild.build({
    ...shared,
    entryPoints: ["test/probe.js"],
    minify: false,
    write: false,
    outfile: "probe.js",
  });
  writeFileSync("build/probe.html",
    `<!doctype html><meta charset=utf-8><title>probe</title><script>${probe.outputFiles[0].text}</script>`);
}

if (watch) {
  const ctx = await esbuild.context({ ...shared, entryPoints: ["src/main.jsx"], outfile: "build/app.js" });
  await ctx.watch();
  console.log("watching src/ ...");
} else {
  await build();
  console.log("wrote index.html");
}
