'use strict';
// A small DOM for tests: just enough of elements, innerHTML, simple selectors and
// bubbling events to mount app/app.js in Node without a dependency. It has no layout,
// no CSS and no canvas (getContext returns null, which the map treats as "cannot draw").
// Unsupported selectors throw, so a test cannot pass on a silent miss.

const VOID = new Set(['area', 'base', 'br', 'col', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0'};
const decode = s => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, dec, hex, name) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name] ?? all);
const attrName = key => `data-${key.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;

class Text {
  constructor(data) { this.data = data; this.parentNode = null; }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}

class Element {
  constructor(tag, document) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = document;
    this.parentNode = null;
    this.childNodes = [];
    this.attrs = new Map();
    this.style = {};
    this.listeners = {};
    this.dataset = new Proxy({}, {
      get: (_, key) => typeof key === 'string' ? this.attrs.get(attrName(key)) : undefined,
      set: (_, key, value) => { this.attrs.set(attrName(key), String(value)); return true; }
    });
    const classes = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      contains: name => classes().includes(name),
      add: name => { if (!classes().includes(name)) this.className = [...classes(), name].join(' '); },
      remove: name => { this.className = classes().filter(c => c !== name).join(' '); },
      toggle: (name, on = !classes().includes(name)) => { this.classList[on ? 'add' : 'remove'](name); return on; }
    };
  }

  // Attributes
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  removeAttribute(name) { this.attrs.delete(name); }
  get className() { return this.attrs.get('class') || ''; }
  set className(value) { this.attrs.set('class', value); }
  get value() {
    if (this.tagName !== 'SELECT') return this.attrs.get('value') ?? '';
    const options = this.querySelectorAll('option');
    return (options.find(o => o.attrs.has('selected')) || options[0])?.attrs.get('value') ?? '';
  }
  set value(value) {
    if (this.tagName !== 'SELECT') { this.attrs.set('value', String(value)); return; }
    for (const o of this.querySelectorAll('option')) o.attrs.get('value') === String(value) ? o.attrs.set('selected', '') : o.attrs.delete('selected');
  }

  // Tree
  get children() { return this.childNodes.filter(n => n instanceof Element); }
  get firstElementChild() { return this.children[0] || null; }
  get lastChild() { return this.childNodes.at(-1) || null; }
  get isConnected() { return this.getRootNode() === this.ownerDocument; }
  getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.body ? this.ownerDocument : n; }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  appendChild(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter(n => n !== this);
    this.parentNode = null;
  }
  get textContent() { return this.childNodes.map(n => n.textContent).join(''); }
  set textContent(value) { this.childNodes = []; this.appendChild(new Text(String(value))); }
  set innerHTML(html) {
    for (const n of this.childNodes) n.parentNode = null;
    this.childNodes = [];
    parse(String(html), this);
  }

  // Selectors: comma lists of one compound each (tag, .class, [attr], [attr="value"])
  matches(selector) { return compile(selector).some(test => test(this)); }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (n.matches(selector)) return n; return null; }
  querySelectorAll(selector) {
    const tests = compile(selector), found = [];
    const walk = el => { for (const c of el.children) { if (tests.some(test => test(c))) found.push(c); walk(c); } };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  // Events and the few layout calls the app makes
  addEventListener(type, fn) { (this.listeners[type] ||= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  fire(type, props = {}) {
    const event = {type, target: this, preventDefault() {}, stopPropagation() {}, ...props};
    for (let n = this; n; n = n.parentNode) for (const fn of [...(n.listeners[type] || [])]) fn(event);
  }
  click() { if (!this.disabled) this.fire('click'); }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() {}
  getContext() { return null; }
  get clientWidth() { return 1000; }
}
for (const name of ['disabled', 'hidden']) {
  Object.defineProperty(Element.prototype, name, {
    get() { return this.attrs.has(name); },
    set(on) { on ? this.attrs.set(name, '') : this.attrs.delete(name); }
  });
}

function compile(selector) {
  return selector.split(',').map(raw => {
    const part = raw.trim(), tests = [];
    let rest = part;
    while (rest) {
      let m;
      if ((m = rest.match(/^[a-z][a-z0-9]*/i))) { const tag = m[0].toUpperCase(); tests.push(el => el.tagName === tag); }
      else if ((m = rest.match(/^\.([\w-]+)/))) { const name = m[1]; tests.push(el => el.classList.contains(name)); }
      else if ((m = rest.match(/^\[([\w-]+)(?:="([^"]*)")?\]/))) { const [, name, value] = m; tests.push(el => value === undefined ? el.attrs.has(name) : el.attrs.get(name) === value); }
      else throw new Error(`tests/helpers/dom.js does not support the selector "${selector}"`);
      rest = rest.slice(m[0].length);
    }
    if (!tests.length) throw new Error(`Empty selector in "${selector}"`);
    return el => tests.every(test => test(el));
  });
}

// Strict on nesting: a tag closed out of order throws, so broken markup fails the test.
function parse(html, parent) {
  const token = /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[^\s=>/]+(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>|[^<]+|</g;
  const stack = [parent];
  for (const m of html.matchAll(token)) {
    const top = stack.at(-1);
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      if (stack.length === 1 || top.tagName !== m[1].toUpperCase()) throw new Error(`Unexpected </${m[1]}> inside <${top.tagName.toLowerCase()}>`);
      stack.pop();
    } else if (m[2]) {
      const el = top.appendChild(new Element(m[2], parent.ownerDocument));
      for (const a of m[3].matchAll(/([^\s=]+)(?:\s*=\s*"([^"]*)")?/g)) el.attrs.set(a[1], decode(a[2] ?? ''));
      if (!m[4] && !VOID.has(m[2].toLowerCase())) stack.push(el);
    } else if (m[0] === '<') throw new Error(`Malformed HTML near "${html.slice(m.index, m.index + 60)}"`);
    else top.appendChild(new Text(decode(m[0])));
  }
  if (stack.length > 1) throw new Error(`<${stack.at(-1).tagName.toLowerCase()}> is never closed`);
}

function createDocument() {
  const document = {activeElement: null, createElement: tag => new Element(tag, document)};
  document.body = document.createElement('body');
  return document;
}

module.exports = {createDocument};
