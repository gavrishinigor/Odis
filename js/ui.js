// Мелкие помощники интерфейса: создание элементов, окно подтверждения, снекбар, строка статуса.

// h('div.card', {onclick}, child1, 'текст') — текст всегда через textContent (без innerHTML для данных).
export function h(tag, attrs = {}, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v; // только для своих статичных SVG/разметки
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const ICONS = {
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.7M4 4v4.7h4.7"/></svg>',
  cal: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13l3-7h10l3 7v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 13h5l1 3h4l1-3h5"/></svg>',
  house: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 11 8-7 8 7v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zm6 9v-6h4v6"/></svg>',
  case: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="7" width="16" height="13" rx="2"/><path d="M9 7V5h6v2M4 12h16m-9 0v2h2v-2"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20 5.5 13.5A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 6.5 5.9z"/></svg>',
  people: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="8" r="3"/><path d="M4 19v-2a6 6 0 1 1 12 0v2M17 5a3 3 0 0 1 0 6m1 3c1.7.7 2 2.4 2 4v1"/></svg>',
  pen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
};

export function svg(name) {
  const t = document.createElement('template');
  t.innerHTML = ICONS[name];
  return t.content.firstChild;
}

// ---------- окно подтверждения ----------
// confirmBox({title, text|nodes, ok, cancel}) → Promise<boolean>; cancel:null — одна кнопка.
export function confirmBox({ title, text = '', nodes = null, ok = 'ОК', cancel = 'Отмена', danger = false }) {
  const modal = document.getElementById('modal');
  const scrim = document.getElementById('modalScrim');
  const okBtn = document.getElementById('modalOk');
  const cancelBtn = document.getElementById('modalCancel');
  document.getElementById('modalTitle').textContent = title;
  const body = document.getElementById('modalText');
  body.replaceChildren(...(nodes || String(text).split('\n').filter(Boolean).map((p) => h('p', {}, p))));
  okBtn.textContent = ok;
  okBtn.classList.toggle('danger', danger);
  okBtn.classList.toggle('primary', !danger);
  cancelBtn.hidden = cancel === null;
  cancelBtn.textContent = cancel || '';
  const prevFocus = document.activeElement;
  modal.hidden = false;
  scrim.hidden = false;
  okBtn.focus({ preventScroll: true });
  return new Promise((resolve) => {
    const close = (v) => {
      modal.hidden = true;
      scrim.hidden = true;
      okBtn.onclick = cancelBtn.onclick = scrim.onclick = null;
      document.removeEventListener('keydown', onKey);
      prevFocus?.focus?.({ preventScroll: true });
      resolve(v);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    okBtn.onclick = () => close(true);
    cancelBtn.onclick = () => close(false);
    scrim.onclick = () => close(false);
    document.addEventListener('keydown', onKey);
  });
}

// ---------- снекбар «Отменить» ----------
let snackTimer = null;
export function snackbar(text, onUndo = null, ms = 5000) {
  const bar = document.getElementById('snackbar');
  const btn = document.getElementById('snackUndo');
  document.getElementById('snackText').textContent = text;
  btn.hidden = !onUndo;
  btn.onclick = onUndo ? () => { hideSnack(); onUndo(); } : null;
  bar.hidden = false;
  // перезапуск анимации появления
  bar.style.animation = 'none';
  void bar.offsetWidth;
  bar.style.animation = '';
  clearTimeout(snackTimer);
  snackTimer = setTimeout(hideSnack, ms);
}
export function hideSnack() {
  clearTimeout(snackTimer);
  document.getElementById('snackbar').hidden = true;
}

// ---------- строка статуса над док-панелью ----------
let statusTimer = null;
export function status(text, { error = false, ms = 4000 } = {}) {
  const el = document.getElementById('dockStatus');
  clearTimeout(statusTimer);
  if (!text) { el.classList.remove('show'); return; }
  el.textContent = text;
  el.classList.toggle('err', error);
  el.classList.add('show');
  if (ms) statusTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// Безопасный доступ к localStorage (в приватном режиме может бросать исключение).
export function safeStorage() {
  try {
    const k = '__odis_probe__';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    return localStorage;
  } catch {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), volatile: true };
  }
}

export const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
};

// One visual frame for the app and all overlays. Never treat a moving
// keyboard as a second bottom inset; keep the keyboard state until the
// viewport has recovered, even after blur. The iPhone Home Screen mode
// can report a shorter visual viewport than the physical display. On the
// idle calendar restore the original 0.7.5–0.8.3 full-screen geometry.
// Editors always use the measured visible area.
export function viewportFrame({platform,mode,visibleHeight,visibleOffset=0,innerHeight,screenWidth,screenHeight,portrait=true,editing=false,restingHeight=0,wasKeyboard=false,allowFullFrame=true}) {
  const phone = platform === 'ios' && mode === 'standalone' && Math.min(screenWidth,screenHeight) <= 600;
  const physical = phone ? (portrait ? Math.max(screenWidth,screenHeight) : Math.min(screenWidth,screenHeight)) : 0;
  const visible = Math.max(1, visibleHeight || innerHeight || 1);
  const top = Math.max(0, visibleOffset);
  const baseline = Math.max(restingHeight || 0, innerHeight || 0, physical, visible);
  const keyboard = (editing || wasKeyboard) && baseline - visible > (wasKeyboard ? 75 : 110);
  if (keyboard) return {height:visible,top,bottom:top+visible,keyboard};
  // Replicate the pre-1.0 iPhone layout at rest, including a positive
  // viewport offset. Do not enlarge a frame while the editor is open.
  const originBottom = visible + top;
  const full = Math.max(originBottom, innerHeight || 0, physical);
  if (phone && allowFullFrame && !editing && full - originBottom <= 110)
    return {height:full,top:0,bottom:full,keyboard:false};
  // The two WebKit viewport measurements can disagree after a keyboard
  // dismissal. In Home Screen mode choose their common usable extent.
  const available = phone && innerHeight > 0 ? Math.min(visible, innerHeight) : visible;
  return {height:available,top:0,bottom:available,keyboard:false};
}

export function isTextEditor(el) {
  return Boolean(el?.matches?.('textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="password"], input[type="number"], [contenteditable="true"]'));
}

export function dismissKeyboard() {
  if (isTextEditor(document.activeElement)) document.activeElement.blur();
}

// Two consecutive close taps (not a swipe or pinch).
export function closeTap(first, second) {
  if (!first || !second) return false;
  const elapsed=second.at-first.at;
  return elapsed>=0&&elapsed<=360&&Math.hypot(second.x-first.x,second.y-first.y)<=24;
}
