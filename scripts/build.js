#!/usr/bin/env node
'use strict';
// Builds dist/meridian-stats.user.js: the userscript header, the MIT licence,
// then every module in the order of docs/CONTRACTS.md inside one function
// scope. Deterministic: the same sources always give the same bytes (no
// dates, sorted file lists, LF line endings).
//
//   node scripts/build.js                  full build; fails if a file is missing
//   node scripts/build.js --allow-missing  partial build for development, with
//                                          a comment in place of each missing file

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const REPO_OWNER = 'tacksam';
const OUT = 'dist/meridian-stats.user.js';
const CORE = ['core/stats-core.js', 'core/rows.js', 'core/resolver.js', 'core/store.js', 'core/history.js'];
const APP = ['app/app-logic.js', 'app/app-map.js', 'app/app.js'];
const CSS = 'app/app.css';
const MAIN = 'userscript/main.js';

const lf = s => s.replace(/\r\n?/g, '\n');
const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The inputs in bundle order. app/*.js is listed from disk, sorted.
function inputs(root = ROOT) {
  const appDir = path.join(root, 'app');
  const app = fs.existsSync(appDir)
    ? fs.readdirSync(appDir).filter(f => f.endsWith('.js')).sort(byCodePoint).map(f => `app/${f}`)
    : [];
  return {scripts: [...CORE, ...app], app, css: CSS, main: MAIN};
}

function header(version) {
  const base = `https://github.com/${REPO_OWNER}/meridian-stats`;
  // Download/update URLs point at the latest GitHub release asset; they work
  // once a release carries dist/meridian-stats.user.js.
  const download = `${base}/releases/latest/download/meridian-stats.user.js`;
  return [
    '// ==UserScript==',
    '// @name         Meridian Stats',
    '// @namespace    https://github.com/' + REPO_OWNER + '/meridian-stats',
    `// @version      ${version}`,
    '// @description  Load your GeoGuessr history and see where and why you lose points. Runs in your browser; nothing is uploaded.',
    '// @author       Meridian Stats contributors',
    '// @license      MIT',
    `// @homepageURL  ${base}`,
    `// @supportURL   ${base}/issues`,
    `// @downloadURL  ${download}`,
    `// @updateURL    ${download}`,
    '// @match        https://www.geoguessr.com/*',
    '// @grant        GM_xmlhttpRequest',
    '// @connect      cdn.jsdelivr.net',
    '// @noframes',
    '// @run-at       document-idle',
    '// ==/UserScript==',
    ''
  ].join('\n');
}

function build({root = ROOT, allowMissing = false} = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = pkg.version;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(version))) throw new Error(`package.json version is not semver: ${version}`);

  const list = inputs(root);
  const exists = f => fs.existsSync(path.join(root, f));
  const missing = [...CORE.filter(f => !exists(f)), ...(list.app.length ? APP.filter(f => !list.app.includes(f)) : ['app/*.js']),
    ...[list.css, list.main].filter(f => !exists(f))];
  if (missing.length && !allowMissing) {
    const err = new Error(`Cannot build: missing ${missing.join(', ')}.\n` +
      'The full build needs every module (tracks A and B). For a partial development build run: node scripts/build.js --allow-missing');
    err.missing = missing;
    throw err;
  }

  const read = f => lf(fs.readFileSync(path.join(root, f), 'utf8')).replace(/\s+$/, '') + '\n';
  const part = f => fs.existsSync(path.join(root, f)) ? `// ---- ${f} ----\n${read(f)}` : `// ---- ${f} (missing in this partial build) ----\n`;
  const license = lf(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8')).replace(/\*\//g, '* /').trimEnd();
  const css = fs.existsSync(path.join(root, list.css)) ? read(list.css) : '';

  const body = [
    ...list.scripts.map(part),
    `// ---- ${list.css} ----\n(globalThis.MeridianStats = globalThis.MeridianStats || {}).css = ${JSON.stringify(css)};\n`,
    part(list.main)
  ].join('\n');

  const bundle = `${header(version)}
/*
${license}
*/

// Bundled by scripts/build.js. Sources: https://github.com/${REPO_OWNER}/meridian-stats
(function () {
'use strict';
const module = undefined; // keep the modules' CommonJS branch off
const REPO_OWNER = ${JSON.stringify(REPO_OWNER)};
const DATA_TAG = ${JSON.stringify(version)};

${body}
})();
`;
  new (require('node:vm').Script)(bundle, {filename: OUT});
  return bundle;
}

module.exports = {build, inputs, header, REPO_OWNER, OUT};

if (require.main === module) {
  const allowMissing = process.argv.includes('--allow-missing');
  try {
    const out = build({allowMissing});
    const file = path.join(ROOT, OUT);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, out);
    console.log(`Wrote ${OUT} (${Buffer.byteLength(out)} bytes)`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
