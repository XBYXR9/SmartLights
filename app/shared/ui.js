/*
 * SmartLights UI helpers: builds the controls for an effect's settings from
 * its schema. Shared by the desktop control window and the phone remote.
 */
(function (root) {
  'use strict';

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k in el && typeof v !== 'string') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
    }
    return el;
  }

  function fmt(v, step) {
    if (typeof v !== 'number') return String(v);
    const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
    return v.toFixed(dec);
  }

  /**
   * Build parameter controls.
   * @returns {{el: HTMLElement, update(params): void}}
   */
  function buildParams(effect, params, onChange, opts = {}) {
    const wrap = h('div', { class: 'params' });
    const inputs = {};
    for (const s of effect.params) {
      const val = params[s.key] !== undefined ? params[s.key] : s.default;
      let row;
      if (s.type === 'range') {
        const out = h('span', { class: 'val' }, fmt(val, s.step));
        const inp = h('input', { type: 'range', min: s.min, max: s.max, step: s.step, value: val });
        inp.addEventListener('input', () => { out.textContent = fmt(+inp.value, s.step); onChange(s.key, +inp.value); });
        inputs[s.key] = { set: (v) => { inp.value = v; out.textContent = fmt(v, s.step); }, el: inp };
        row = h('label', { class: 'row range' }, h('span', { class: 'lbl' }, s.label, out), inp);
      } else if (s.type === 'color') {
        const inp = h('input', { type: 'color', value: val });
        inp.addEventListener('input', () => onChange(s.key, inp.value));
        inputs[s.key] = { set: (v) => { inp.value = v; }, el: inp };
        row = h('label', { class: 'row color' }, h('span', { class: 'lbl' }, s.label), inp);
      } else if (s.type === 'bool') {
        const inp = h('input', { type: 'checkbox', checked: !!val });
        inp.addEventListener('change', () => onChange(s.key, inp.checked));
        inputs[s.key] = { set: (v) => { inp.checked = !!v; }, el: inp };
        row = h('label', { class: 'row bool' }, h('span', { class: 'lbl' }, s.label), h('span', { class: 'switch' }, inp, h('i')));
      } else if (s.type === 'select') {
        const inp = h('select', null, s.options.map((o) => {
          const ov = typeof o === 'object' ? o.value : o;
          return h('option', { value: ov, selected: ov === val }, typeof o === 'object' ? o.label : o);
        }));
        inp.addEventListener('change', () => onChange(s.key, inp.value));
        inputs[s.key] = { set: (v) => { inp.value = v; }, el: inp };
        row = h('label', { class: 'row select' }, h('span', { class: 'lbl' }, s.label), inp);
      } else if (s.type === 'text') {
        const inp = h('input', { type: 'text', value: val, maxLength: 200 });
        inp.addEventListener('input', () => onChange(s.key, inp.value));
        inputs[s.key] = { set: (v) => { inp.value = v; }, el: inp };
        row = h('label', { class: 'row text' }, h('span', { class: 'lbl' }, s.label), inp);
      } else if (s.type === 'media') {
        const name = h('span', { class: 'media-name' }, params.name || (val ? 'File chosen' : 'No file yet'));
        const btn = h('button', { class: 'btn', type: 'button', disabled: !opts.pickMedia }, opts.pickMedia ? 'Choose image or video…' : 'Pick the file on the computer');
        btn.addEventListener('click', async () => {
          const r = await opts.pickMedia();
          if (r) { name.textContent = r.name; onChange(null, { src: r.url, kind: r.kind, name: r.name }); }
        });
        inputs[s.key] = { set: () => { name.textContent = params.name || 'File chosen'; }, el: btn };
        row = h('div', { class: 'row media' }, h('span', { class: 'lbl' }, s.label), btn, name);
      }
      if (row) wrap.appendChild(row);
    }
    return {
      el: wrap,
      update(next) {
        for (const s of effect.params) {
          const i = inputs[s.key];
          if (!i || document.activeElement === i.el) continue;
          const v = next[s.key] !== undefined ? next[s.key] : s.default;
          i.set(v);
        }
      },
    };
  }

  root.SLUI = { h, buildParams, fmt };
})(typeof self !== 'undefined' ? self : this);
