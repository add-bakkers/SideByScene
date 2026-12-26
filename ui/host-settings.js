// The watch page uses a native popover. The toolbar popup uses the same
// editor inline, so Chrome can size its window to fit the controls.
(() => {
  'use strict';

  const { defaults, normalize } = globalThis.SideBySceneSettings;
  const { display } = globalThis.SideBySceneEnglish;
  let editor = null;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(className, text, action) {
    const node = element('button', className, text);
    node.type = 'button';
    node.addEventListener('click', event => {
      if (event.isTrusted) action();
    });
    return node;
  }

  function slider(name, label, hint, min, max, step) {
    const row = element('label', 'rs-slider');
    const title = element('span', 'rs-label', label);
    const value = element('span', 'rs-value');
    value.setAttribute('aria-hidden', 'true');
    const input = element('input', 'rs-range');
    Object.assign(input, { name, type: 'range', min, max, step });
    const note = element('span', 'rs-hint', hint);
    note.id = 'rs-hint-' + name;
    input.setAttribute('aria-label', label);
    input.setAttribute('aria-describedby', note.id);
    function refresh() {
      const seconds = input.valueAsNumber;
      value.textContent = seconds === 0 ? 'Off' : seconds.toFixed(step === 1 ? 0 : 1) + ' s';
      input.setAttribute('aria-valuetext', seconds === 0 ? 'Off' : seconds + (seconds === 1 ? ' second' : ' seconds'));
    }
    input.addEventListener('input', refresh);
    row.append(title, value, note, input);
    return { row, input, refresh };
  }

  function position(panel, anchor) {
    const rect = anchor.getBoundingClientRect();
    const gap = 8;
    const left = Math.max(gap, Math.min(rect.right, innerWidth - gap) - panel.offsetWidth);
    const below = rect.bottom + gap;
    const above = rect.top - gap - panel.offsetHeight;
    const top = below + panel.offsetHeight + gap <= innerHeight || above < gap ? below : above;
    panel.style.left = left + 'px';
    panel.style.top = Math.max(gap, Math.min(top, innerHeight - panel.offsetHeight - gap)) + 'px';
  }

  function open({ anchor, state, save, onSaved, inline = false }) {
    if (state.role !== 'host' || !state.sessionId) return;
    if (editor) return editor.close();

    const panel = element('section', 'rs-editor');
    panel.id = 'rs-yt-settings';
    panel.lang = 'en';
    panel.dir = 'ltr';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'rs-settings-title');
    const heading = element('h2', 'rs-heading', 'Room settings');
    heading.id = 'rs-settings-title';
    const closeButton = button('rs-close', '×', close);
    closeButton.setAttribute('aria-label', 'Close settings');
    const header = element('div', 'rs-heading-row');
    header.append(heading, closeButton);

    const buffer = slider('bufferSeconds', 'Live buffer', 'May rewind the live stream once to build a buffer.', 0, 30, 1);
    const threshold = slider('seekThreshold', 'Seek threshold', 'Guests jump to your position beyond this gap.', 0.3, 3, 0.1);
    const speedRow = element('label', 'rs-speed');
    const speed = element('input', 'rs-switch');
    speed.type = 'checkbox';
    speed.name = 'adjustSpeed';
    speed.setAttribute('role', 'switch');
    speed.setAttribute('aria-label', 'Smooth sync');
    const speedHint = element('span', 'rs-hint', 'Adjust guest speed for smaller gaps.');
    speedHint.id = 'rs-hint-adjustSpeed';
    speed.setAttribute('aria-describedby', speedHint.id);
    speedRow.append(element('span', 'rs-label', 'Smooth sync'), speed, speedHint);

    const error = element('p', 'rs-error');
    error.setAttribute('role', 'alert');
    const reset = button('rs-reset', 'Use defaults', () => fill(defaults));
    const submit = button('rs-save', 'Save', commit);
    const footer = element('div', 'rs-footer');
    footer.append(reset, submit);
    panel.append(header, buffer.row, threshold.row, speedRow, error, footer);

    function fill(settings) {
      buffer.input.value = settings.bufferSeconds;
      threshold.input.value = settings.seekThreshold;
      speed.checked = settings.adjustSpeed;
      buffer.refresh();
      threshold.refresh();
      error.textContent = '';
    }

    async function commit() {
      const settings = {
        bufferSeconds: buffer.input.valueAsNumber,
        seekThreshold: threshold.input.valueAsNumber,
        adjustSpeed: speed.checked
      };
      const fields = [buffer.input, threshold.input, speed, reset, submit];
      for (const field of fields) field.disabled = true;
      submit.textContent = 'Saving…';
      const result = await save({ sessionId: state.sessionId, settings });
      if (editor?.panel !== panel) return;
      if (result?.ok && result.role === 'host' && result.sessionId === state.sessionId) {
        close();
        onSaved(result);
        return;
      }
      error.textContent = display(result?.error) || 'Could not save settings. Check the room and try again.';
      for (const field of fields) field.disabled = false;
      submit.textContent = 'Save';
      if (!inline) position(panel, anchor);
      submit.focus();
    }

    const listeners = new AbortController();
    const main = inline ? document.querySelector('main') : null;
    function close(restoreFocus = true) {
      if (editor?.panel !== panel) return;
      editor = null;
      listeners.abort();
      if (!inline) anchor.popoverTargetElement = null;
      panel.remove();
      if (main) main.hidden = false;
      anchor.setAttribute('aria-expanded', 'false');
      anchor.removeAttribute('aria-controls');
      if (restoreFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
    }

    // Keep YouTube's seek and pause shortcuts out of the settings controls.
    for (const type of ['keydown', 'keypress', 'keyup']) {
      panel.addEventListener(type, event => {
        event.stopPropagation();
        if (type === 'keydown' && event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      });
    }
    fill(normalize(state.settings));
    editor = { panel, close, sessionId: state.sessionId };
    anchor.setAttribute('aria-controls', panel.id);
    anchor.setAttribute('aria-expanded', 'true');
    if (inline) {
      panel.classList.add('rs-inline');
      panel.classList.toggle('rs-dark', matchMedia('(prefers-color-scheme: dark)').matches);
      main.hidden = true;
      document.body.append(panel);
    } else {
      panel.popover = 'auto';
      anchor.popoverTargetElement = panel;
      panel.addEventListener('toggle', event => {
        if (event.newState === 'closed') close(false);
      });
      document.body.append(panel);
      panel.showPopover();
      const align = () => position(panel, anchor);
      window.addEventListener('resize', align, { signal: listeners.signal });
      window.addEventListener('scroll', align, { signal: listeners.signal, capture: true, passive: true });
      align();
    }
    buffer.input.focus({ preventScroll: true });
  }

  function sync(state) {
    if (editor && (state.role !== 'host' || state.sessionId !== editor.sessionId)) editor.close(false);
  }

  globalThis.SideBySceneHostSettings = Object.freeze({ open, sync });
})();
