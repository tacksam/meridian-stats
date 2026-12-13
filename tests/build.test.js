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
  for (const f of ['core/stats-core.js', 'core/rows.js', 'core/resolver.js', 'core/store.js', 'core/history.js', 'app/z-last.js', 'app/A-first.js', 'app/b.js', 'app/app-logic.js', 'app/app-map.js', 'app/app.js'])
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
    'app/A-first.js', 'app/app-logic.js', 'app/app-map.js', 'app/app.js', 'app/b.js', 'app/z-last.js', 'userscript/main.js']);
  assert.deepEqual({...ctx.seen}, {owner: 'tacksam', tag: '1.2.3', css: '.ms-root { color: "red"; }\n'});
});

test('the build is deterministic', () => {
  const dir = fakeRepo();
  assert.equal(build({root: dir}), build({root: dir}));
});

test('missing files fail with a clear list, unless --allow-missing', () => {
  const dir = fakeRepo({skip: ['core/rows.js', 'app/z-last.js', 'app/A-first.js', 'app/b.js', 'app/app-logic.js', 'app/app-map.js', 'app/app.js', 'app/app.css']});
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
  let request;
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    request = (url, opts) => fetch(`http://127.0.0.1:${server.address().port}` + url, opts);
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    // Socket-restricted environments still exercise the real handler and file I/O.
    request = (url, {method = 'GET'} = {}) => new Promise(resolve => {
      let init;
      server.emit('request', {url, method}, {
        writeHead(status, headers) { init = {status, headers}; },
        end(body) { resolve(new Response(body, init)); }
      });
    });
  }
  try {
    const pkg = await request('/package.json');
    assert.equal(pkg.status, 200);
    assert.match(pkg.headers.get('content-type'), /application\/json/);
    assert.equal((await pkg.json()).name, 'meridian-stats');
    const home = await request('/', {redirect: 'manual'});
    assert.equal(home.status, 302);
    assert.equal(home.headers.get('location'), '/demo/');
    assert.equal((await request('/nope.txt')).status, 404);
    assert.equal((await request('/package.json', {method: 'POST'})).status, 405);
  } finally {
    if (server.listening) server.close();
  }
});

test('full builds reject missing app helpers and invalid JavaScript', () => {
  assert.throws(() => build({root: fakeRepo({skip: ['app/app-map.js']})}), /missing app\/app-map.js/);
  const dir = fakeRepo();
  fs.appendFileSync(path.join(dir, 'app/b.js'), 'const = ;');
  assert.throws(() => build({root: dir}), SyntaxError);
});

test('the real full userscript runs and rebuilds byte for byte', () => {
  const bundle = build(), ctx = {};
  assert.equal(bundle, build());
  vm.runInNewContext(bundle, ctx);
  assert.equal(typeof ctx.MeridianStatsCore.prepare, 'function');
  assert.equal(typeof ctx.MeridianStats.app.mount, 'function');
  assert.equal(typeof ctx.MeridianStats.shell.createHost, 'function');
});
