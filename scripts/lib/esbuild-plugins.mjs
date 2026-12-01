// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Inline `input-switch-polyfill.css` into `input-switch-polyfill.js` at build time
 * so IIFE extension bundles never execute `fetch(import.meta.resolve(...))` or emit
 * external CSS requests.
 */
export function inputSwitchPolyfillPlugin() {
  return {
    name: "inline-input-switch-polyfill-css",
    setup(build) {
      build.onLoad(
        { filter: /input-switch-polyfill[\\/]input-switch-polyfill\.js$/ },
        (args) => {
          const js = readFileSync(args.path, "utf8");
          const css = readFileSync(
            join(dirname(args.path), "input-switch-polyfill.css"),
            "utf8",
          );
          const fetchPattern =
            /fetch\(\s*import\.meta\.resolve\(['"]\.\/input-switch-polyfill\.css['"]\)\s*\)\s*\.then\(\(r\)\s*=>\s*r\.text\(\)\)/;
          if (!fetchPattern.test(js)) {
            throw new Error(
              `Expected fetch(import.meta.resolve('./input-switch-polyfill.css')) pattern in ${args.path}`,
            );
          }
          const patched = js.replace(
            fetchPattern,
            `Promise.resolve(${JSON.stringify(css)})`,
          );
          return { contents: patched, loader: "js" };
        },
      );
    },
  };
}

/**
 * Strip Chrome Web Store "Blue Argon" remotely-hosted-code patterns from
 * tesseract.js when bundling into offscreen.js:
 *  - Replace CDN default `workerPath` (`https://cdn.jsdelivr.net/...`) with `""`
 *    and set `workerBlobURL: false`.
 *  - Replace `spawnWorker.js` (`importScripts("${workerPath}")` Blob wrapper)
 *    with a direct `new Worker(workerPath)` restricted to packaged extension URLs.
 *
 * Refusing to proceed if upstream tesseract.js changes those files prevents
 * CDN defaults from ever slipping back into dist/offscreen.js on dependency updates.
 */
export function tesseractOfflineOnlyPlugin() {
  return {
    name: "tesseract-offline-only",
    setup(build) {
      build.onLoad(
        { filter: /tesseract\.js[\\/]src[\\/]worker[\\/]browser[\\/]defaultOptions\.js$/ },
        (args) => {
          const src = readFileSync(args.path, "utf8");
          if (!/cdn\.jsdelivr\.net\/npm\/tesseract\.js/.test(src)) {
            throw new Error(`Expected tesseract.js CDN workerPath default in ${args.path}`);
          }
          const patched = [
            "'use strict';",
            "const defaultOptions = require('../../constants/defaultOptions');",
            "module.exports = {",
            "  ...defaultOptions,",
            "  workerBlobURL: false,",
            "  workerPath: '',",
            "};",
            "",
          ].join("\n");
          return { contents: patched, loader: "js" };
        },
      );

      build.onLoad(
        { filter: /tesseract\.js[\\/]src[\\/]worker[\\/]browser[\\/]spawnWorker\.js$/ },
        (args) => {
          const src = readFileSync(args.path, "utf8");
          if (!/importScripts\s*\(/.test(src)) {
            throw new Error(`Expected importScripts Blob worker loader in ${args.path}`);
          }
          const patched = [
            "'use strict';",
            "module.exports = ({ workerPath }) => {",
            "  if (",
            "    typeof workerPath !== 'string' ||",
            "    !/^(chrome|moz|safari-web)-extension:\\/\\//.test(workerPath)",
            "  ) {",
            "    throw new Error('Refusing to load Tesseract worker outside packaged extension assets');",
            "  }",
            "  return new Worker(workerPath);",
            "};",
            "",
          ].join("\n");
          return { contents: patched, loader: "js" };
        },
      );
    },
  };
}

/**
 * Copy `tesseract.js/dist/worker.min.js` into the built assets directory with
 * all CDN fallback URLs and Webpack `new Function("return this")()` shims
 * removed, and wrap `importScripts(l)` behind a strict extension-origin guard.
 */
export function copyPatchedTesseractWorker(srcPath, destPath) {
  let worker = readFileSync(srcPath, "utf8");

  const replacements = [
    {
      name: "default langPath CDN fallback",
      target: '"https://cdn.jsdelivr.net/npm/@tesseract.js-data/".concat(i,m?"/4.0.0_best_int":"/4.0.0")',
      replacement: '(()=>{throw new Error("Offline OCR requires packaged langPath")})()',
    },
    {
      name: "default corePath CDN fallback",
      target: '"https://cdn.jsdelivr.net/npm/tesseract.js-core@v".concat(h.substring(1))',
      replacement: '(()=>{throw new Error("Offline OCR requires packaged corePath")})()',
    },
    {
      name: "importScripts extension-origin guard",
      target: "r.g.importScripts(l)",
      replacement:
        '((u)=>{if(typeof u!=="string"||!/^(chrome|moz|safari-web)-extension:\\/\\//.test(u))throw new Error("Refusing remote importScripts");return r.g.importScripts(u)})(l)',
    },
    {
      name: "Webpack globalThis new Function shim",
      target: 'try{return this||new Function("return this")()}catch(t){if("object"==typeof window)return window}',
      replacement: "return globalThis",
    },
  ];

  for (const { name, target, replacement } of replacements) {
    if (!worker.includes(target)) {
      throw new Error(`Expected ${name} snippet in ${srcPath}; refusing unpatched copy.`);
    }
    worker = worker.replaceAll(target, replacement);
  }

  const forbidden =
    /cdn\.jsdelivr\.net|unpkg\.com|cdn\.skypack\.dev|ajax\.googleapis\.com|gstatic\.com|https?:\/\/|\bnew\s+Function\s*\(/i;
  const leftover = worker.match(forbidden);
  if (leftover) {
    throw new Error(`Patched tesseract worker still contains forbidden pattern: ${leftover[0]}`);
  }

  writeFileSync(destPath, worker, "utf8");
}
