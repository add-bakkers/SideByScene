const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

// Exercise the editor's DOM events with no browser dependencies. The same
// editor handles host controls on the watch page and inside the toolbar popup.
function fixture() {
  let focused;
  const nodes = [];
  function createElement(tag) {
    const handlers = {};
    const node = {
      tag, style: {}, classList: { add() {}, toggle() {} },
      offsetWidth: 310, offsetHeight: 340,
      getBoundingClientRect: () => ({ right: 480, top: 500, bottom: 536 }),
      append() {}, showPopover() { this.isConnected = true; },
      remove() { this.isConnected = false; },
      setAttribute(key, value) { this[key] = value; },
      removeAttribute(key) { delete this[key]; },
      get valueAsNumber() { return Number(this.value); },
      addEventListener(type, callback) { handlers[type] = callback; },
      fire(type, event = {}) {
        handlers[type]({ isTrusted: true, stopPropagation() {}, preventDefault() {}, ...event });
      },
      focus() { focused = this; }
    };
    nodes.push(node);
    return node;
  }
  const main = createElement('main');
  const anchor = createElement('button');
  anchor.isConnected = true;
  const context = vm.createContext({
    document: { createElement, body: createElement('body'), querySelector: () => main },
    window: { addEventListener() {} }, innerWidth: 720, innerHeight: 600,
    AbortController, matchMedia: () => ({ matches: false })
  });
  for (const script of ['shared/settings.js', 'shared/english-text.js', 'ui/host-settings.js']) {
    vm.runInContext(readFileSync(require.resolve('../' + script), 'utf8'), context);
  }
  const state = { ok: true, role: 'host', sessionId: 'room', settings: { bufferSeconds: 12, seekThreshold: 1.1, adjustSpeed: false } };
  const editor = context.SideBySceneHostSettings;
  const open = options => editor.open({ anchor, state, ...options });
  const find = name => nodes.findLast(n => n.name === name || n.className === name);
  return { open, find, anchor, editor, main, state, focused: () => focused };
}

test('only a host can open the settings editor, and room changes dismiss a stale draft', () => {
  const { open, find, anchor, editor, state } = fixture();
  open({ state: { role: 'guest', sessionId: 'room' } });
  assert.equal(find('rs-editor'), undefined);
  open();
  assert.equal(anchor['aria-expanded'], 'true');
  assert.equal(find('bufferSeconds').valueAsNumber, 12);
  find('bufferSeconds').value = 25;
  editor.sync({ ...state, count: 2 });
  assert.equal(find('bufferSeconds').valueAsNumber, 25);
  editor.sync({ ...state, sessionId: 'new' });
  assert.equal(anchor['aria-expanded'], 'false');
  assert.equal(find('rs-editor').isConnected, false);
});

test('changes are committed together with the current session ID only on a trusted save', async () => {
  const { open, find, anchor, focused, state } = fixture();
  let request, saved;
  open({ save(data) { request = structuredClone(data); return state; }, onSaved(result) { saved = result; } });
  assert.equal(focused(), find('bufferSeconds'));
  find('bufferSeconds').value = 0;
  find('bufferSeconds').fire('input');
  assert.equal(find('bufferSeconds')['aria-valuetext'], 'Off');
  find('seekThreshold').value = 1.5;
  find('adjustSpeed').checked = true;
  find('rs-save').fire('click', { isTrusted: false });
  assert.equal(request, undefined);
  find('rs-save').fire('click');
  await Promise.resolve();
  assert.deepEqual(request, {
    sessionId: 'room', settings: { bufferSeconds: 0, seekThreshold: 1.5, adjustSpeed: true }
  });
  assert.equal(saved, state);
  assert.equal(focused(), anchor);
});

test('toolbar editor restores defaults, keeps failed edits for retry and cancels with Escape', async () => {
  const { open, find, main, anchor, focused } = fixture();
  open({ inline: true, save: () => ({ ok: false, error: 'Storage unavailable' }) });
  assert.equal(main.hidden, true);
  find('rs-reset').fire('click');
  assert.equal(find('bufferSeconds').valueAsNumber, 6);
  assert.equal(find('seekThreshold').valueAsNumber, 0.7);
  assert.equal(find('adjustSpeed').checked, true);
  find('rs-save').fire('click');
  await Promise.resolve();
  assert.equal(find('rs-error').textContent, 'Storage unavailable');
  assert.equal(find('rs-save').disabled, false);
  find('rs-editor').fire('keydown', { key: 'Escape' });
  assert.equal(main.hidden, false);
  assert.equal(focused(), anchor);
});
