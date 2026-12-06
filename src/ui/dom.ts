/** Tiny DOM helpers. Text only ever goes in through textContent, never innerHTML. */
import { play, type SfxEvent } from '../sfx';

type Child = Node | string | number | null | undefined | false | Child[];
type Props = {
  class?: string;
  text?: string;
  attrs?: Record<string, string | number | boolean | undefined>;
  style?: Partial<Record<string, string>>;
  on?: Partial<Record<keyof HTMLElementEventMap, (e: any) => void>>;
  dataset?: Record<string, string>;
};

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    if (props.class) el.className = props.class;
    if (props.text !== undefined) el.textContent = props.text;
    if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) if (v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v));
    if (props.style) for (const [k, v] of Object.entries(props.style)) if (v !== undefined) el.style.setProperty(k, v);
    if (props.dataset) Object.assign(el.dataset, props.dataset);
    if (props.on) for (const [k, fn] of Object.entries(props.on)) if (fn) el.addEventListener(k, fn as EventListener);
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function btn(label: string, onClick: (e: MouseEvent) => void, cls = 'btn', sfx: SfxEvent | null = 'uiClick', attrs: Props['attrs'] = {}) {
  return h('button', {
    class: cls,
    text: label,
    attrs: { type: 'button', ...attrs },
    on: {
      click: (e: MouseEvent) => {
        if (sfx) play(sfx);
        onClick(e);
      },
    },
  });
}

export function announce(text: string) {
  const live = document.getElementById('live');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => (live.textContent = text), 30);
}

export function toast(text: string, kind: 'info' | 'error' | 'success' = 'info') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = h('div', { class: `toast toast-${kind}`, text, attrs: { role: 'status' } });
  box.appendChild(el);
  play(kind === 'error' ? 'error' : kind === 'success' ? 'copySuccess' : 'toast');
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => el.remove(), 3100);
}

export async function copyText(text: string, okMsg = 'Copied'): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, 'success');
    return true;
  } catch {
    // fallback for older browsers
    const ta = h('textarea', { attrs: { readonly: true, 'aria-hidden': 'true' }, style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    toast(ok ? okMsg : 'Could not copy', ok ? 'success' : 'error');
    return ok;
  }
}

export async function shareOrCopy(text: string, title: string, url?: string) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return;
    }
  }
  await copyText(url ? `${text}\n${url}` : text, 'Copied to clipboard');
}

/** Mark the screen's main action: on a keyboard device, Space (or Enter) triggers it. */
export function primary<T extends HTMLElement>(el: T): T {
  el.dataset.primary = '';
  return el;
}

export function navigate(hash: string) {
  if (location.hash !== hash) location.hash = hash;
}

export function reducedMotion(): boolean {
  return document.documentElement.dataset.motion === 'reduce';
}

export function segmented<T extends string>(label: string, options: { value: T; label: string; disabled?: boolean }[], value: T, onChange: (v: T) => void) {
  const group = h('div', { class: 'seg', attrs: { role: 'radiogroup', 'aria-label': label } });
  for (const o of options) {
    const b = h('button', {
      class: 'seg-btn' + (o.value === value ? ' on' : ''),
      text: o.label,
      attrs: { type: 'button', role: 'radio', 'aria-checked': o.value === value ? 'true' : 'false', disabled: o.disabled },
      on: {
        click: () => {
          play('uiToggle');
          onChange(o.value);
        },
      },
    });
    group.appendChild(b);
  }
  return h('div', { class: 'field' }, h('span', { class: 'field-label', text: label }), group);
}

export function avatar(name: string, colorHex: string, extraCls = '') {
  return h('span', { class: `avatar ${extraCls}`, style: { '--c': colorHex }, attrs: { 'aria-hidden': 'true' }, text: (name.trim()[0] ?? '?').toUpperCase() });
}

/** Number box for a custom target in seconds, like 7.77. Calls back on change with the cleaned value. */
export function customTargetField(value: string | undefined, onChange: (v: string) => void, disabled = false) {
  const input = h('input', {
    class: 'custom-target',
    attrs: { type: 'number', inputmode: 'decimal', min: '0.5', max: '60', step: '0.01', placeholder: '7.77', value: value ?? '', 'aria-label': 'Custom target in seconds', ...(disabled ? { disabled: true } : {}) },
  });
  input.addEventListener('change', () => {
    const n = Number(input.value);
    if (!Number.isFinite(n) || n <= 0) return;
    const v = (Math.round(Math.max(0.5, Math.min(60, n)) * 100) / 100).toFixed(2);
    input.value = v;
    onChange(v);
  });
  return h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Custom target (seconds, 0.50 to 60.00)' }), input);
}
