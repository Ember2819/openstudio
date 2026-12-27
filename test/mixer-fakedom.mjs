// A small fake DOM, just enough to run the mixer window (src/ui/mixer.js) under Node: elements, events, canvases that
// count their drawing calls, and observers / animation frames the test steps by hand. Not a general DOM.
import { Emitter } from '../src/util.js';

export const counters = { elements: 0, canvases: 0, contexts: 0, gradients: 0, fillRect: 0, drawImage: 0, styleWrites: 0, classWrites: 0, textWrites: 0 };
export const resetCounters = () => { for (const k of Object.keys(counters)) counters[k] = 0; };

class ClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...c) { counters.classWrites++; c.forEach((x) => this.set.add(x)); }
  remove(...c) { counters.classWrites++; c.forEach((x) => this.set.delete(x)); }
  toggle(c, on) {
    counters.classWrites++;
    const want = on === undefined ? !this.set.has(c) : !!on;
    if (want) this.set.add(c); else this.set.delete(c);
    return want;
  }
  contains(c) { return this.set.has(c); }
}

const makeStyle = () => {
  const props = {};
  return new Proxy({ setProperty(k, v) { counters.styleWrites++; props[k] = v; }, getPropertyValue: (k) => props[k] ?? '' }, {
    set(t, k, v) { counters.styleWrites++; t[k] = v; return true; },
  });
};

class Ctx2D {
  constructor(canvas) { this.canvas = canvas; counters.contexts++; }
  setTransform() {}
  clearRect() {}
  fillRect() { counters.fillRect++; }
  drawImage() { counters.drawImage++; }
  createLinearGradient() { counters.gradients++; return { addColorStop() {} }; }
}

export class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.childNodes = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.attrs = new Map();
    this.dataset = new Proxy({}, { set(t, k, v) { t[k] = String(v); return true; } }); // values are strings, as in a browser
    this.style = makeStyle();
    this.classList = new ClassList(this);
    this.layoutHeight = 200; // what clientHeight / getBoundingClientRect report
    counters.elements++;
    if (tag === 'canvas') { counters.canvases++; this.width = 300; this.height = 150; }
  }
  get className() { return [...this.classList.set].join(' '); }
  set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get children() { return this.childNodes.filter((c) => c instanceof FakeNode); }
  get firstElementChild() { return this.children[0] ?? null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === globalThis.document?.body; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { counters.textWrites++; this.replaceChildren(new FakeText(v)); }
  set innerHTML(v) { this.replaceChildren(); if (/</.test(v)) this.append(new FakeNode('svg')); }
  get clientHeight() { return this.layoutHeight; }
  get clientWidth() { return this.layoutWidth ?? 70; }
  get scrollWidth() { return 70; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 70, bottom: this.layoutHeight, width: 70, height: this.layoutHeight }; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  append(...nodes) {
    for (const n of nodes) {
      const node = typeof n === 'string' ? new FakeText(n) : n;
      node.parentNode?.removeChild(node);
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  insertBefore(node, ref) {
    if (!ref) return this.append(node);
    node.parentNode?.removeChild(node);
    node.parentNode = this;
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, node);
  }
  prepend(...nodes) { const rest = this.childNodes.splice(0); this.append(...nodes, ...rest); }
  removeChild(n) { const k = this.childNodes.indexOf(n); if (k >= 0) this.childNodes.splice(k, 1); n.parentNode = null; }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...nodes) { for (const c of this.childNodes.splice(0)) c.parentNode = null; this.append(...nodes); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  removeEventListener(type, fn) { const l = this.listeners.get(type); if (l) l.splice(l.indexOf(fn) >>> 0, 1); }
  dispatchEvent(e) {
    e.target ??= this;
    for (let n = this; n; n = e.bubbles ? n.parentNode : null) {
      e.currentTarget = n;
      for (const fn of [...(n.listeners?.get(e.type) || [])]) fn(e);
      if (e.stopped) break;
    }
    return !e.defaultPrevented;
  }
  setPointerCapture() {}
  focus() {}
  getContext() { return (this.ctx ??= new Ctx2D(this)); }
  /** Every descendant element matching `pred`. */
  findAll(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.findAll(pred, out); } return out; }
  find(pred) { return this.findAll(pred)[0] ?? null; }
}

class FakeText {
  constructor(t) { this.data = String(t); this.parentNode = null; this.nodeType = 3; }
  get textContent() { return this.data; }
}

export class FakeEvent {
  constructor(type, init = {}) { Object.assign(this, { bubbles: true, button: 0, clientX: 0, clientY: 0, pointerId: 1, deltaY: 0, shiftKey: false, altKey: false, key: '' }, init, { type }); this.defaultPrevented = false; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}

/** Animation frames, idle callbacks and observers wait until the test runs them. */
export const pending = { frames: new Map(), idle: [], intersection: [] };
let nextId = 1;
export function runFrames() {
  const fns = [...pending.frames.values()];
  pending.frames.clear();
  fns.forEach((fn) => fn(performance.now()));
}
export function runIdle() {
  while (pending.idle.length) pending.idle.shift()({ timeRemaining: () => 0 });
}

export function installFakeDom() {
  const body = new FakeNode('body');
  const overlay = new FakeNode('div');
  body.append(overlay);
  const win = new Emitter();
  Object.assign(win, { devicePixelRatio: 1, innerWidth: 1600, innerHeight: 900, addEventListener() {}, removeEventListener() {} });
  Object.assign(globalThis, {
    window: win,
    document: {
      body,
      documentElement: new FakeNode('html'),
      createElement: (t) => new FakeNode(t),
      createElementNS: (ns, t) => new FakeNode(t),
      createTextNode: (t) => new FakeText(t),
      getElementById: (id) => (id === 'overlay-root' ? overlay : null),
      addEventListener() {},
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    requestAnimationFrame: (fn) => { const id = nextId++; pending.frames.set(id, fn); return id; },
    cancelAnimationFrame: (id) => pending.frames.delete(id),
    requestIdleCallback: (fn) => { pending.idle.push(fn); return nextId++; },
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class {
      constructor(cb) { this.cb = cb; pending.intersection.push(this); this.els = []; }
      observe(el) { this.els.push(el); }
      unobserve(el) { this.els = this.els.filter((x) => x !== el); }
      /** Report which observed elements are in view. */
      report(inView) { this.cb(this.els.map((el) => ({ target: el, isIntersecting: inView(el) }))); }
    },
  });
}

/** A stand-in for the window manager's windows: shows, hides, emits like the real one. */
export function fakeWindowManager() {
  return {
    windows: new Map(),
    create(opts) {
      const w = new Emitter();
      Object.assign(w, {
        id: opts.id, title: opts.title, visible: !!opts.visible, body: new FakeNode('div'),
        setTitle(t) { this.title = t; },
        show() { if (this.visible) return; this.visible = true; this.emit('show'); this.emit('resize'); },
        hide() { if (!this.visible) return; this.visible = false; this.emit('hide'); },
      });
      globalThis.document.body.append(w.body);
      this.windows.set(opts.id, w);
      return w;
    },
    get(id) { return this.windows.get(id); },
  };
}
