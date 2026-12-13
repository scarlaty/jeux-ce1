// Glisser-déposer : un relâchement perdu ne doit jamais laisser de fantôme à l'écran, ni un élément
// à moitié transparent qu'on ne peut plus ranger (un pad tactile de MacBook l'a provoqué).
import test from 'node:test';
import assert from 'node:assert/strict';

// Faux DOM : le projet n'a aucune dépendance (pas de jsdom). Seul ce que `create` touche est simulé.
class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.parent = null;
    this.children = [];
    this.dataset = {};
    this.attrs = {};
    this.classes = new Set();
    this.listeners = {};
    this.disabled = false;
    this.hidden = false;
    this.style = {};
    this.rect = { left: 10, top: 10, width: 40, height: 40 };
  }
  get className() { return [...this.classes].join(' '); }
  set className(v) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get classList() {
    const set = this.classes;
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      contains: (n) => set.has(n),
      toggle: (n, force) => { const on = force ?? !set.has(n); on ? set.add(n) : set.delete(n); return on; },
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn); }
  append(...nodes) {
    for (const n of nodes.flat(Infinity)) {
      if (!(n instanceof FakeEl)) continue;
      n.remove();
      n.parent = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  cloneNode() {
    const copy = new FakeEl(this.tagName);
    copy.classes = new Set(this.classes);
    copy.dataset = { ...this.dataset };
    return copy;
  }
  closest(sel) {
    for (let n = this; n; n = n.parent) if (n.matches(sel)) return n;
    return null;
  }
  matches(sel) { return sel === '[data-zone]' && this.dataset.zone !== undefined; }
  contains(n) { for (let c = n; c; c = c.parent) if (c === this) return true; return false; }
  getBoundingClientRect() { return this.rect; }
  setPointerCapture() {}
  focus() {}
}

const documentBody = new FakeEl('body');
const windowListeners = {};
const fakeDocument = {
  body: documentBody,
  createElement: (tag) => new FakeEl(tag),
  createElementNS: (_ns, tag) => new FakeEl(tag),
  elementFromPoint: (x, y) => {
    for (const z of zoneEls) {
      const r = z.rect;
      if (x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height) return z;
    }
    return null;
  },
  activeElement: null,
};
let zoneEls = [];

globalThis.document = fakeDocument;
globalThis.Node = FakeEl;
globalThis.window = {
  addEventListener: (type, fn) => { (windowListeners[type] ??= []).push(fn); },
  removeEventListener: (type, fn) => { windowListeners[type] = (windowListeners[type] ?? []).filter((f) => f !== fn); },
};

const { create } = await import('../js/core/ui/drag.js');

const fire = (listeners, type, event) => { for (const fn of [...(listeners[type] ?? [])]) fn(event); };
const pointer = (x, y, extra = {}) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y, ...extra });
const down = (el, x, y) => fire(el.listeners, 'pointerdown', pointer(x, y));
const move = (x, y, extra) => fire(windowListeners, 'pointermove', pointer(x, y, extra));
const up = (x, y) => fire(windowListeners, 'pointerup', pointer(x, y, { buttons: 0 }));

function mount() {
  const question = {
    key: 't',
    type: 'drag',
    prompt: 'Range',
    display: {
      items: [{ id: 'a', text: '12' }, { id: 'b', text: '34' }, { id: 'c', text: '56' }],
      targets: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }],
    },
    answer: { a: 'x', b: 'y', c: 'x' },
  };
  documentBody.children = [];
  const component = create(question, { submit() {}, tap() {} });
  const root = component.el;
  const all = [];
  const walk = (n) => { all.push(n); n.children.forEach(walk); };
  walk(root);
  zoneEls = all.filter((n) => n.dataset.zone !== undefined);
  zoneEls.find((z) => z.dataset.zone === 'x').rect = { left: 0, top: 0, width: 100, height: 100 };
  zoneEls.find((z) => z.dataset.zone === 'y').rect = { left: 200, top: 0, width: 100, height: 100 };
  zoneEls.find((z) => z.dataset.zone === 'pool').rect = { left: 0, top: 120, width: 300, height: 80 };
  const token = (id) => all.find((n) => n.dataset.item === id);
  const ghosts = () => documentBody.children.filter((c) => c.classes.has('drag-ghost'));
  const zoneOf = (id) => zoneEls.find((z) => z.children.some((c) => c.children.includes(token(id)) || c === token(id)));
  return { component, token, ghosts, zoneOf };
}

test('un nouvel appui termine le glisser-déposer précédent (relâchement perdu)', () => {
  const { token, ghosts } = mount();
  down(token('a'), 20, 20);
  move(60, 20);
  assert.equal(ghosts().length, 1);
  down(token('b'), 20, 130);
  move(60, 130);
  assert.equal(ghosts().length, 1, 'le fantôme de « 12 » ne doit pas rester à l\'écran');
  assert.equal(token('a').classes.has('is-dragging'), false, '« 12 » n\'est plus à moitié transparent');
});

test('un déplacement souris sans bouton enfoncé abandonne le glisser-déposer', () => {
  const { token, ghosts } = mount();
  down(token('a'), 20, 20);
  move(60, 20);
  assert.equal(ghosts().length, 1);
  move(70, 20, { buttons: 0 });
  assert.equal(ghosts().length, 0);
  assert.equal(token('a').classes.has('is-dragging'), false);
});

test('relâcher sur une boîte range l\'élément et le fantôme disparaît', () => {
  const { token, ghosts, zoneOf } = mount();
  down(token('a'), 20, 20);
  move(60, 20);
  up(250, 50);
  assert.equal(ghosts().length, 0);
  assert.equal(zoneOf('a').dataset.zone, 'y');
});
