'use strict';
// scripts/build.js and scripts/serve.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const {build} = require('../scripts/build.js');
const {createServer, resolvePath} = require('../scripts/serve.js');

const REPO = path.join(__dirname, '..');

// A throwaway repo with every input present as a small module.
function fakeRepo({skip = []} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-build-'));
  const write = (f, s) => { if (skip.includes(f)) return; fs.mkdirSync(path.dirname(path.join(dir, f)), {recursive: true}); fs.writeFileSync(path.join(dir, f), s); };
  write('package.json', JSON.stringify({version: '1.2.3'}));
  write('LICENSE', 'MIT License\r\n\r\nCopyright (c) test\r\n');
  const mod = name => `(function (root) {\r\n  (root.MeridianStats = root.MeridianStats || {}).order = [...(root.MeridianStats.order || []), ${JSON.stringify(name)}];\r\n  if (typeof module !== 'undefined' && module.exports) throw new Error('module leaked');\r\n})(typeof globalThis !== 'undefined' ? globalThis : this);\r\n`;
  for (const f of ['core/stats-core.js', 'core/rows.js', 'core/resolver.js', 'core/store.js', 'core/history.js', 'app/z-last.js', 'app/A-first.js', 'app/b.js'])
    write(f, mod(f));
  write('app/app.css', '.ms-root { color: "red"; }\n');
  write('app/notes.txt', 'not bundled');
  write('userscript/main.js', `${mod('userscript/main.js')}globalThis.seen = {owner: REPO_OWNER, tag: DATA_TAG, css: globalThis.MeridianStats.css};\n`);
  return dir;
}

test('the bundle has the header, licence and files in contract order, and runs', () => {
  const dir = fakeRepo();
  const out = build({root: dir});
  assert.match(out, /^\/\/ ==UserScript==\n/);
  for (const line of ['@version      1.2.3', '@match        https://www.geoguessr.com/*', '@grant        GM_xmlhttpRequest',
    '@connect      cdn.jsdelivr.net', '@noframes', '@run-at       document-idle', '@license      MIT', '@downloadURL', '@updateURL'])
    assert.ok(out.includes(`// ${line}`), line);
  assert.ok(out.includes('Copyright (c) test'));
  assert.ok(!out.includes('\r'), 'LF only');
  assert.ok(!out.includes('notes.txt'));

  const ctx = {};
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(out, ctx);
  assert.deepEqual([...ctx.MeridianStats.order], ['core/stats-core.js', 'core/rows.js', 'core/resolver.js', 'core/store.js', 'core/history.js',
    'app/A-first.js', 'app/b.js', 'app/z-last.js', 'userscript/main.js']);
  assert.deepEqual({...ctx.seen}, {owner: 'tacksam', tag: '1.2.3', css: '.ms-root { color: "red"; }\n'});
});

test('the build is deterministic', () => {
  const dir = fakeRepo();
  assert.equal(build({root: dir}), build({root: dir}));
});

test('missing files fail with a clear list, unless --allow-missing', () => {
  const dir = fakeRepo({skip: ['core/rows.js', 'app/z-last.js', 'app/A-first.js', 'app/b.js', 'app/app.css']});
  assert.throws(() => build({root: dir}), err => {
    assert.deepEqual(err.missing, ['core/rows.js', 'app/*.js', 'app/app.css']);
    assert.match(err.message, /missing core\/rows\.js, app\/\*\.js, app\/app\.css/);
    assert.match(err.message, /--allow-missing/);
    return true;
  });
  const out = build({root: dir, allowMissing: true});
  assert.match(out, /core\/rows\.js \(missing in this partial build\)/);
  new vm.Script(out);
});

test('the real repository builds (partially until all tracks land) to valid JavaScript', () => {
  const out = build({root: REPO, allowMissing: true});
  const {version} = require('../package.json');
  assert.ok(out.includes(`// @version      ${version}`));
  assert.ok(out.includes(`const DATA_TAG = "${version}";`));
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-check-')), 'bundle.js');
  fs.writeFileSync(tmp, out.replace(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\n/, ''));
  execFileSync(process.execPath, ['--check', tmp]);
});

test('serve: paths stay inside the root', () => {
  const root = path.resolve('/srv/repo');
  assert.equal(resolvePath(root, '/demo/index.html'), path.join(root, 'demo/index.html'));
  assert.equal(resolvePath(root, '/../etc/passwd'), path.join(root, 'etc/passwd'));
  assert.equal(resolvePath(root, '/%2e%2e/%2e%2e/etc/passwd'), path.join(root, 'etc/passwd'));
  assert.equal(resolvePath(root, '/%E0%A4%A'), null);
});

test('serve: serves files, redirects / to the demo, 404s the rest', async () => {
  const server = createServer(REPO);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const pkg = await fetch(`${base}/package.json`);
    assert.equal(pkg.status, 200);
    assert.match(pkg.headers.get('content-type'), /application\/json/);
    assert.equal((await pkg.json()).name, 'meridian-stats');
    const home = await fetch(`${base}/`, {redirect: 'manual'});
    assert.equal(home.status, 302);
    assert.equal(home.headers.get('location'), '/demo/');
    assert.equal((await fetch(`${base}/nope.txt`)).status, 404);
    assert.equal((await fetch(`${base}/package.json`, {method: 'POST'})).status, 405);
  } finally {
    server.close();
  }
});
