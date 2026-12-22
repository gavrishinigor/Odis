// ODIS — главная с папками, план и быстрый ввод задач и заметок.
import * as S from './core/store.js';
import { addDays, formatRelative, fromISO, monthGrid, shiftMonth, toISO } from './core/dates.js';
import { interpret, prepareVoiceDrafts } from './core/assistant.js';
import { brainReady, REASON_TEXT } from './core/brain.js';
import { Recorder, transcribe, voiceSupported, micErrorText } from './voice.js';
import { h, svg, ICONS, snackbar, hideSnack, status, safeStorage, plural } from './ui.js';
import { FOLDERS, validFolder } from './core/folders.js';
import { openSettings } from './settings.js';
import { applyLook } from './theme.js';
import { loadBg, applyBg } from './bg.js';
import { initCalSync, scheduleSync, runSync, reauth, calStatus, onCalChange } from './calsync.js';

const storage = safeStorage();
const UI_KEY = 'odis.ui.v1';
const $ = (id) => document.getElementById(id);

const app = {
  state: S.load(storage),
  secrets: S.loadSecrets(storage),
  view: 'home',
  storage,
  today: () => toISO(new Date()),
  persist(next = app.state) {
    if (!app.saveQuiet(next)) return false;
    app.state = next;
    scheduleSync();
    return true;
  },
  // сохранить без запуска синхронизации (её собственные изменения)
  saveQuiet(next = app.state) {
    if (S.save(storage, next)) return true;
    status('Не удалось сохранить на устройстве. Проверьте хранилище и повторите.', { error: true, ms: 0 });
    return false;
  },
  saveSecrets(apiKey) {
    if (!S.saveSecrets(storage, { apiKey })) return false;
    app.secrets.apiKey = apiKey;
    return true;
  },
  render,
};


function uiPrefs() {
  try { return JSON.parse(storage.getItem(UI_KEY) || '{}'); } catch { return {}; }
}
function setUiPref(k, v) {
  const p = uiPrefs(); p[k] = v;
  try { storage.setItem(UI_KEY, JSON.stringify(p)); } catch { /* не критично */ }
}

// ---------- отмена ----------
const snapshot = () => structuredClone(app.state.tasks);
function commitTasks(change) {
  const next = { ...app.state, tasks: snapshot(), calDeletes: [...app.state.calDeletes] };
  change(next);
  return app.persist(next);
}

function restore(snap) {
  const restored = commitTasks((next) => {
    const keep = new Set(snap.map((task) => task.id));
    const current = new Map(next.tasks.map((task) => [task.id, task]));
    for (const task of next.tasks) {
      if (!keep.has(task.id) && task.calendarEventId) next.calDeletes.push(task.calendarEventId);
    }
    next.tasks = snap.map((task) => {
      const live = current.get(task.id);
      if (live) return { ...task, calendarEventId: live.calendarEventId, calSig: live.calSig };
      return next.calDeletes.includes(task.calendarEventId) ? { ...task } : { ...task, calendarEventId: null, calSig: null };
    });
  });
  if (restored) render();
}

// ---------- автоперенос ----------
let midnightTimer = null;
function checkDay() {
  const t = app.today();
  let moved;
  if (app.state.lastDay !== t || app.state.tasks.some((task) => task.kind !== 'note' && !task.done && task.due < t)) {
    const saved = commitTasks((next) => { moved = S.rollover(next, t); });
    if (saved && moved) snackbar(`Перенесено на сегодня: ${moved} ${plural(moved, 'задача', 'задачи', 'задач')}`);
  }
  render();
  clearTimeout(midnightTimer);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
  midnightTimer = setTimeout(checkDay, Math.min(next - now, 2 ** 31 - 1));
}

// ---------- отрисовка ----------
function render() {
  const t = app.today();
  const { view } = app;
  const home = view === 'home';
  const folder = folderForView(view);
  $('app').dataset.screen = home || view === 'month' ? view : 'detail';
  $('homeView').hidden = !home;
  $('dayLayer').hidden = !home;
  $('detailHead').hidden = home;
  $('monthVoice').hidden = view !== 'month';
  $('topTitle').textContent = folder ? FOLDERS[folder] : { today: 'Сегодня', soon: 'Ближайшие дни', done: 'Готово', month: 'Личная панель' }[view] || '';
  for (const sec of document.querySelectorAll('.view')) sec.hidden = sec.dataset.view !== (folder ? 'folder' : view);
  if (home) renderHome(t);
  else if (folder) renderFolder(folder, t);
  else if (view === 'today') renderToday(S.todayOpen(app.state, t), S.todayDone(app.state, t), t);
  else if (view === 'soon') renderSoon(S.upcoming(app.state, t), t);
  else if (view === 'done') renderDone(S.todayDone(app.state, t), t);
  else if (view === 'month') renderMonth(t);
}

const folderForView = (view) => view.startsWith('folder-') && validFolder(view.slice(7)) ? view.slice(7) : null;
const folderIcons = { home: 'house', work: 'case', health: 'heart', family: 'people' };
function renderHome(t) {
  const open = S.todayOpen(app.state, t);
  const button = (view, title, icon, n = 0) => h('button.route', { type: 'button', dataset: { route: view } },
    svg(icon), h('span.route-label', {}, title), n ? h('span.route-count', { 'aria-label': `Записей: ${n}` }, n) : null);
  $('planRoutes').replaceChildren(button('today', 'Сегодня', 'cal', open.length), button('soon', 'Ближайшие дни', 'clock'),
    button('month', 'Календарь', 'cal'));
  $('folderRoutes').replaceChildren(...Object.entries(FOLDERS).map(([id, title]) => button(`folder-${id}`, title, folderIcons[id])));
  const times = open.filter((item) => item.time).slice(0, 3);
  $('dayLayer').replaceChildren(h('p', {}, 'Сегодня'), ...times.map((item) => h('div', {}, h('span', {}, item.title), h('time', { datetime: item.time }, item.time))));
}

function renderFolder(folder, t) {
  const box = $('view-folder');
  const items = app.state.tasks.filter((item) => item.folder === folder).slice().reverse();
  const groups = [['Задачи', items.filter((x) => x.kind !== 'note' && !x.done)], ['Заметки', items.filter((x) => x.kind === 'note')], ['Выполнено', items.filter((x) => x.done)]];
  box.replaceChildren(...(items.length ? groups.flatMap(([label, entries]) => entries.length ? [
    h('h2.group-title', {}, label), h('ul.list', { role: 'list' }, entries.map((x) => card(x, t, { folder: true }))),
  ] : []) : [emptyState(['Пока пусто', 'Добавьте задачу или продиктуйте: «Заметка в папку Работа: …».'])]));
}

function renderToday(open, doneToday, t) {
  const box = $('view-today');
  const parts = [];
  const cal = calStatus();
  if (cal.enabled && cal.authNeeded && cal.pending) {
    parts.push(h('div.banner.glass', {},
      h('p', {}, `Google Календарь: ${cal.pending} ${plural(cal.pending, 'изменение ждёт', 'изменения ждут', 'изменений ждут')} входа (вход живёт около часа).`),
      h('button', { type: 'button', onclick: () => reauth().then(() => snackbar('Календарь обновлён')).catch((e) => status(e.message, { error: true, ms: 6000 })) }, 'Войти')));
  }
  if (!isStandalone() && !uiPrefs().installHidden) {
    parts.push(h('div.banner.glass', {},
      h('p', {}, 'Добавьте ODIS на экран «Домой»: кнопка «Поделиться» в Safari → «На экран „Домой“». Так данные надёжнее хранятся и приложение открывается без адресной строки.'),
      h('button', { type: 'button', onclick: () => { setUiPref('installHidden', true); render(); } }, 'Скрыть')));
  }
  if (!open.length) {
    parts.push(emptyState(doneToday.length
      ? ['Всё сделано', 'На сегодня задач не осталось. Отличная работа.']
      : ['Пока пусто', 'Нажмите микрофон и скажите, например: «Завтра в 9 утра купить клей на объект Ленина 5».']));
  } else {
    parts.push(h('ul.list', { role: 'list' }, open.map((x) => card(x, t))));
  }
  if (doneToday.length) {
    parts.push(h('h2.group-title', {}, `Выполнено · ${doneToday.length}`));
    parts.push(h('ul.list', { role: 'list' }, doneToday.map((x) => card(x, t))));
  }
  parts.push(h('button.history-link', { type: 'button', onclick: () => go('done') }, 'История выполненного ›'));
  box.replaceChildren(...parts);
}

function renderSoon(groups, t) {
  const box = $('view-soon');
  if (!groups.length) {
    box.replaceChildren(emptyState(['Будущих задач нет', 'Скажите «послезавтра», «в пятницу» или «25 ноября» — задача появится здесь.']));
    return;
  }
  box.replaceChildren(...groups.flatMap((g) => [
    h('h2.group-title', {}, formatRelative(g.date, t)),
    h('ul.list', { role: 'list' }, g.tasks.map((x) => card(x, t))),
  ]));
}

function renderDone(doneToday, t) {
  const box = $('view-done');
  const hist = S.history(app.state, t, 30);
  const groups = (doneToday.length ? [{ date: t, tasks: doneToday }] : []).concat(hist);
  if (!groups.length) {
    box.replaceChildren(emptyState(['История пуста', 'Здесь будут выполненные задачи за последние 30 дней.']));
    return;
  }
  box.replaceChildren(...groups.flatMap((g) => [
    h('h2.group-title', {}, formatRelative(g.date, t)),
    h('ul.list', { role: 'list' }, g.tasks.map((x) => card(x, t))),
  ]));
}

const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' });
const dayFormat = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
const capitalize = (text) => text[0].toUpperCase() + text.slice(1);
let selectedDate = null;

function renderMonth(today) {
  selectedDate ??= today;
  const days = S.plannedByDate(app.state);
  const grid = $('monthDays');
  const focused = grid.contains(document.activeElement);
  const monthTitle = capitalize(monthFormat.format(fromISO(selectedDate)).replace(/\s+г\.$/u, ''));
  if ($('monthTitle').textContent !== monthTitle) $('monthTitle').textContent = monthTitle;
  grid.replaceChildren(...monthGrid(selectedDate).map((date) => {
    if (!date) return h('span.month-blank', { 'aria-hidden': 'true' });
    const count = days.get(date)?.length || 0;
    return h('button.month-day', {
      type: 'button', dataset: { date }, tabindex: date === selectedDate ? 0 : -1,
      'aria-pressed': String(date === selectedDate), 'aria-current': date === today ? 'date' : null,
      'aria-label': `${dayFormat.format(fromISO(date))}, ${count} ${plural(count, 'запись', 'записи', 'записей')}`,
    }, h('span.month-number', {}, Number(date.slice(-2))), h('span.month-count', { 'aria-hidden': 'true' }, count || ''));
  }));
  const title = capitalize(dayFormat.format(fromISO(selectedDate)));
  if ($('monthDayTitle').textContent !== title) $('monthDayTitle').textContent = title;
  const items = days.get(selectedDate);
  $('monthAgenda').replaceChildren(items
    ? h('ul.list', { role: 'list' }, items.map((item) => card(item, today)))
    : h('p.month-empty', {}, 'На этот день записей нет.'));
  if (focused) grid.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
}

function selectDay(date, focus = false) {
  selectedDate = date;
  renderMonth(app.today());
  if (focus) $('monthDays').querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
}

$('monthToday').addEventListener('click', () => selectDay(app.today()));
$('monthPrev').addEventListener('click', () => selectDay(shiftMonth(selectedDate, -1)));
$('monthNext').addEventListener('click', () => selectDay(shiftMonth(selectedDate, 1)));
$('monthDays').addEventListener('click', (event) => {
  const date = event.target.closest('button[data-date]')?.dataset.date;
  if (date) selectDay(date, true);
});
$('monthDays').addEventListener('keydown', (event) => {
  if (!event.target.matches('button[data-date]')) return;
  const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  if (!offset) return;
  event.preventDefault();
  selectDay(addDays(selectedDate, offset), true);
});

function emptyState([title, text]) {
  return h('div.empty.glass', {},
    h('div.empty-ico', { html: ICONS.check }),
    h('h3', {}, title),
    h('p', {}, text));
}

function chip(icon, text, cls = '') {
  const c = h(`span.chip${cls ? '.' + cls : ''}`, {});
  if (icon) c.append(svg(icon));
  c.append(text);
  return c;
}

function card(task, t, { folder = false } = {}) {
  const meta = [];
  const note = task.kind === 'note';
  if (task.time) meta.push(chip('clock', task.time));
  if (task.due && folder) meta.push(chip('cal', formatRelative(task.due, t)));
  if (!folder && validFolder(task.folder)) meta.push(chip(null, FOLDERS[task.folder]));
  if (task.object) meta.push(chip('pin', task.object));
  if (task.volume) meta.push(chip(null, task.volume));
  if (task.calendar === false) meta.push(chip(null, 'Без Календаря'));
  if (task.calendar === true) meta.push(chip('cal', 'В Календарь'));
  if (!task.done && task.carried > 0) meta.push(chip('back', `перенесено ${task.carried} ${plural(task.carried, 'день', 'дня', 'дней')}`, 'warn'));
  if (task.draft) meta.push(chip('pen', 'черновик — проверьте', 'draft'));

  const li = h('li.card.glass', { dataset: { id: task.id } });
  if (task.done) li.classList.add('done');
  const check = note ? h('span.note-mark', {}, svg('pen')) : h('button.check', {
    type: 'button',
    'aria-label': task.done ? `Вернуть в работу: ${task.title}` : `Выполнено: ${task.title}`,
    'aria-pressed': String(task.done),
    onclick: (e) => { e.stopPropagation(); toggleDone(task.id, li); },
  }, h('span.check-box', { html: ICONS.check }), h('span.check-burst'));
  const body = h('button.card-body', { type: 'button', onclick: () => openSheet(task.id), 'aria-label': `Изменить: ${task.title}` },
    h('p.card-title', {}, task.title),
    meta.length ? h('div.meta', {}, meta) : null);
  li.append(check, body);
  return li;
}

function toggleDone(id, li) {
  const task = app.state.tasks.find((x) => x.id === id);
  if (!task) return;
  const snap = snapshot();
  const willBeDone = !task.done;
  if (!commitTasks((next) => S.setDone(next, id, willBeDone))) return;
  li.classList.toggle('done', willBeDone);
  if (willBeDone) li.classList.add('just-done');
  snackbar(willBeDone ? `Выполнено: ${task.title}` : `Вернул в работу: ${task.title}`, () => restore(snap));
  // даём галочке доиграть, потом карточка уезжает вниз
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  setTimeout(() => { li.classList.add('leaving'); setTimeout(render, reduce ? 0 : 220); }, reduce ? 0 : 420);
}

// ---------- шторка правки ----------
let sheetId = null;
function openSheet(id) {
  const task = app.state.tasks.find((x) => x.id === id);
  if (!task) return;
  sheetId = id;
  const isNote = task.kind === 'note';
  $('sheetTitle').textContent = isNote ? 'Заметка' : 'Задача';
  $('fTitle').maxLength = isNote ? 2000 : 200;
  $('fTitle').value = task.title;
  $('fDue').required = !isNote;
  $('fDue').value = task.due || '';
  $('fTime').value = task.time || '';
  $('fObject').value = task.object || '';
  $('fVolume').closest('label').hidden = isNote;
  $('taskDetails').classList.toggle('field-row', !isNote);
  $('fVolume').value = task.volume || '';
  $('fCalendar').value = task.calendar === null ? '' : String(task.calendar);
  updateNoteSchedule();
  $('sheetError').hidden = true;
  $('fFolder').value = task.folder || '';
  const note = $('sheetNote');
  note.hidden = !task.draft;
  note.textContent = task.draft ? 'Черновик: фраза сохранена как есть. Поправьте название, дату и объект — и нажмите «Сохранить».' : '';
  $('sheet').hidden = false;
  $('sheetScrim').hidden = false;
  $('app').inert = true;
  $('sheet').classList.remove('closing');
  hideSnack();
}
function closeSheet() {
  const sheet = $('sheet');
  if (sheet.hidden) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  sheet.classList.add('closing');
  $('sheetScrim').hidden = true;
  $('app').inert = false;
  setTimeout(() => { sheet.hidden = true; sheet.classList.remove('closing'); }, reduce ? 0 : 240);
  sheetId = null;
}
$('sheetScrim').addEventListener('click', closeSheet);
$('fDue').addEventListener('input', updateNoteSchedule);

function updateNoteSchedule() {
  const unscheduled = !$('fDue').required && !$('fDue').value;
  $('fTime').disabled = unscheduled;
  $('fCalendar').disabled = unscheduled;
}

$('sheetForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const title = $('fTitle').value.trim();
  if (!title) { $('fTitle').focus(); return; }
  const calendar = $('fCalendar').value;
  const saved = commitTasks((next) => S.updateTask(next, sheetId, {
    title, due: $('fDue').value, time: $('fTime').value || null, object: $('fObject').value,
    folder: $('fFolder').value || null, volume: $('fVolume').value, calendar: calendar ? calendar === 'true' : null,
  }));
  if (!saved) { $('sheetError').hidden = false; return; }
  closeSheet();
  render();
});
$('sheetDelete').addEventListener('click', () => {
  const task = app.state.tasks.find((x) => x.id === sheetId);
  if (!task) return;
  const snap = snapshot();
  if (!commitTasks((next) => S.removeTask(next, sheetId))) { $('sheetError').hidden = false; return; }
  closeSheet();
  render();
  snackbar(`Удалено: ${task.title}`, () => restore(snap));
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// Ключ `home` занят главной; папка «Дом» хранится и открывается как `folder-home`.
function go(view) {
  const previous = app.view;
  app.view = view;
  render();
  window.scrollTo({ top: 0 });
  $(view === 'home' ? 'homeTitle' : 'topTitle').focus({ preventScroll: true });
  if ((previous === 'home' && view === 'month' || previous === 'month' && view === 'home')
    && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    $(view === 'month' ? 'view-month' : 'homeView').animate?.([
      { transform: `translateX(${view === 'month' ? 18 : -18}px)`, opacity: 0.6 },
      { transform: 'translateX(0)', opacity: 1 },
    ], { duration: 180, easing: 'ease-out' });
  }
}
$('homeView').addEventListener('click', (e) => {
  const route = e.target.closest('button[data-route]')?.dataset.route;
  if (route) go(route);
});
$('goHome').addEventListener('click', () => go('home'));
$('fFolder').replaceChildren(h('option', { value: '' }, 'Без списка'),
  ...Object.entries(FOLDERS).map(([id, name]) => h('option', { value: id }, name)));

// Свайп переключает только главную и календарь, включая жест, начатый поверх кнопки дня.
let swipe = null;
const swipeSurface = $('app');
const swipeRatio = 1.25;
const swipeDistance = 44;
swipeSurface.addEventListener('touchstart', (event) => {
  swipe = null;
  if (event.touches.length !== 1 || !['home', 'month'].includes(app.view)
    || !$('captureMenu').hidden || !$('settingsMenu').hidden
    || event.target.closest('#dock, .settings-anchor, input, textarea, select')) return;
  const touch = event.touches[0];
  if (app.view === 'month' && touch.clientX > 32) return;
  swipe = { x: touch.clientX, y: touch.clientY, id: touch.identifier, view: app.view, horizontal: false };
}, { passive: true });

swipeSurface.addEventListener('touchmove', (event) => {
  if (!swipe) return;
  const touch = event.touches[0];
  if (event.touches.length !== 1 || touch.identifier !== swipe.id) { swipe = null; return; }
  const dx = (touch.clientX - swipe.x) * (swipe.view === 'home' ? -1 : 1);
  const dy = Math.abs(touch.clientY - swipe.y);
  if (!swipe.horizontal && dy > 12 && dy >= Math.abs(dx)) { swipe = null; return; }
  if (dx > 12 && dx > swipeRatio * dy) swipe.horizontal = true;
  if (swipe.horizontal && event.cancelable) event.preventDefault();
}, { passive: false });

swipeSurface.addEventListener('touchend', (event) => {
  const start = swipe;
  swipe = null;
  if (!start || event.touches.length || app.view !== start.view) return;
  const touch = Array.from(event.changedTouches).find((item) => item.identifier === start.id);
  if (!touch) return;
  const advance = start.view === 'home';
  const dx = (touch.clientX - start.x) * (advance ? -1 : 1);
  const dy = Math.abs(touch.clientY - start.y);
  if (dx < swipeDistance || dx < swipeRatio * dy) return;
  if (event.cancelable) event.preventDefault();
  go(advance ? 'month' : 'home');
}, { passive: false });
swipeSurface.addEventListener('touchcancel', () => { swipe = null; }, { passive: true });

// ---------- ввод текста и голос ----------
const input = $('dockInput');
const dock = $('dock');
const viewport = window.visualViewport;
function fitKeyboard() {
  const offset = viewport && document.activeElement === input ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
  dock.style.setProperty('--keyboard', `${offset}px`);
}
viewport?.addEventListener('resize', fitKeyboard);
viewport?.addEventListener('scroll', fitKeyboard);
input.addEventListener('blur', () => dock.style.removeProperty('--keyboard'));
let busy = false;
let openingMic = false;
const mic = $('micBtn');

function showCapture(open, focus = false) {
  if (!open && (openingMic || mic.dataset.state !== 'idle')) return;
  $('captureMenu').hidden = !open;
  $('addToggle').setAttribute('aria-expanded', String(open));
  if (!open) {
    $('dockForm').hidden = true;
    $('captureWrite').setAttribute('aria-expanded', 'false');
  }
  if (focus) (open ? mic : $('addToggle')).focus({ preventScroll: true });
}
function textInput() {
  showCapture(true);
  $('dockForm').hidden = false;
  $('captureWrite').setAttribute('aria-expanded', 'true');
  input.focus();
}
$('addToggle').addEventListener('click', () => showCapture($('captureMenu').hidden, true));
let voiceFromKeyboard = false;
$('captureWrite').addEventListener('click', () => { voiceFromKeyboard = false; textInput(); });
input.addEventListener('input', () => {
  $('sendBtn').hidden = !input.value.trim();
});
$('dockForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || busy || openingMic || mic.dataset.state !== 'idle') return;
  input.readOnly = true;
  try {
    if (await (voiceFromKeyboard ? reviewVoice(text) : handleText(text, 'text'))) {
      input.value = '';
      input.dispatchEvent(new Event('input'));
      showCapture(false);
    } else {
      showCapture(true);
      $('dockForm').hidden = false;
      $('captureWrite').setAttribute('aria-expanded', 'true');
    }
  } finally { input.readOnly = false; }
});

async function handleText(text, source) {
  busy = true;
  hideSnack();
  const willAsk = brainReady(app.state.settings, app.secrets).ok;
  if (willAsk) status('Разбираю…', { ms: 0 });
  try {
    const r = await interpret({ text, today: app.today(), settings: app.state.settings, secrets: app.secrets });
    const snap = snapshot();
    let res;
    if (!commitTasks((next) => { res = S.applyCommands(next, r.commands.map((c) => ({ ...c, source }))); })) return false;
    const single = res.added.length === 1 ? res.added[0] : null;
    const t = app.today();
    if (single?.kind === 'note' && single.due < t) {
      selectedDate = single.due;
      go('month');
    } else if (res.added.length && res.added.every((entry) => entry.due <= t)) go('today');
    else if (res.added.length && res.added.every((entry) => entry.due > t)) go('soon');
    else if (res.added.length) go('home');
    else render();
    const parts = [];
    if (single) {
      parts.push(`Сохранено: ${single.title.slice(0, 100)}`, [formatRelative(single.due, t), single.time].filter(Boolean).join(', '));
      if (single.kind === 'note' && single.calendar !== false && !app.state.settings.gcal.enabled) parts.push('Google Календарь отключён');
    } else if (res.added.length > 1) parts.push(`Сохранено: ${res.added.length}`);
    if (res.done.length) parts.push(res.done.length === 1 ? `Выполнено: ${res.done[0].title}` : `Выполнено: ${res.done.length}`);
    if (res.notFound.length) parts.push(`Не нашёл: ${res.notFound.join(', ')}`);
    if (res.ambiguous.length) parts.push(`Уточните, какую: ${res.ambiguous.join(', ')}`);
    const changed = res.added.length || res.done.length;
    snackbar(parts.join(' · ') || 'Ничего не понял', changed ? () => restore(snap) : null, 6000);
    if (r.brainError && r.brainError.reason !== 'off') {
      status(`ИИ: ${r.brainError.message || REASON_TEXT[r.brainError.reason] || 'ошибка'}. Сохранил черновиком`, { error: true, ms: 7000 });
    } else {
      status('');
    }
    return true;
  } catch (err) {
    status(`Ошибка: ${err?.message || err}`, { error: true, ms: 6000 });
    return false;
  } finally {
    busy = false;
  }
}

const voiceDialog = $('voiceReview');
const voiceForm = $('voiceForm');
const voiceFields = voiceForm.elements;
let voiceBatch = null;
const voiceLabels = { due: 'дату', time: 'время', folder: 'папку', calendar: 'маршрут Google Календаря' };

function refreshVoiceFields() {
  const note = voiceFields.kind.value === 'note';
  $('voiceVolume').hidden = note;
  voiceFields.title.maxLength = note ? 2000 : 200;
}

function displayVoiceDraft() {
  const { transcript, proposals, index } = voiceBatch;
  const draft = proposals[index];
  const complete = draft.type === 'done';
  $('voiceTranscript').textContent = transcript;
  $('voiceSequence').textContent = `Черновик ${index + 1} из ${proposals.length}`;
  $('voiceSequence').hidden = proposals.length < 2;
  $('voicePart').textContent = draft.segment;
  $('voicePart').hidden = proposals.length < 2;
  $('voiceFields').hidden = complete;
  $('voiceFields').disabled = complete;
  $('voiceCompletion').hidden = !complete;
  $('voiceCompletion').textContent = complete ? `Отметить выполненной: ${draft.query}` : '';
  $('voiceSave').textContent = complete ? 'Подтвердить выполнение' : 'Подтвердить и сохранить';
  for (const field of ['kind', 'title', 'due', 'time', 'object', 'volume']) voiceFields[field].value = draft[field] || '';
  voiceFields.title.setCustomValidity('');
  for (const field of ['folder', 'calendar']) {
    const options = field === 'folder'
      ? [['none', 'Без папки'], ...Object.entries(FOLDERS)]
      : [['default', 'По настройкам'], ['true', 'В Google Календарь'], ['false', 'Только в ODIS']];
    voiceFields[field].replaceChildren(...(draft.hints[field] ? [['', 'Выберите значение'], ...options] : options)
      .map(([value, label]) => h('option', { value }, label)));
    voiceFields[field].value = draft.hints[field] ? '' : field === 'folder'
      ? draft.folder || 'none' : draft.calendar == null ? 'default' : String(draft.calendar);
  }
  const conflicts = Object.keys(voiceLabels).filter((field) => draft.hints[field]);
  for (const field of ['time', 'folder', 'calendar']) voiceFields[field].required = Boolean(draft.hints[field]);
  $('voiceQuestion').hidden = !conflicts.length && !draft.needsReview;
  $('voiceQuestion').textContent = conflicts.length
    ? `Уточните ${conflicts.map((field) => voiceLabels[field]).join(', ')}.`
    : 'Во фразе несколько вариантов. Уточните запись перед сохранением.';
  voiceFields.resolved.checked = false;
  voiceFields.resolved.required = draft.needsReview && !complete;
  $('voiceResolve').hidden = !voiceFields.resolved.required;
  $('voiceSaveError').hidden = true;
  refreshVoiceFields();
}

async function reviewVoice(text) {
  busy = true;
  status('Разбираю диктовку…', { ms: 0 });
  try {
    const proposals = await prepareVoiceDrafts({ text, today: app.today(), settings: app.state.settings, secrets: app.secrets });
    if (!proposals.length) { status('Не удалось разобрать запись. Проверьте текст.', { error: true }); return false; }
    voiceBatch = { transcript: text, proposals, index: 0 };
    displayVoiceDraft();
    voiceDialog.showModal();
    status('');
    return true;
  } catch (error) {
    status(`Не удалось разобрать диктовку: ${error.message}`, { error: true });
    return false;
  } finally { busy = false; }
}

voiceFields.kind.addEventListener('change', refreshVoiceFields);
voiceFields.title.addEventListener('input', () => voiceFields.title.setCustomValidity(''));
$('voiceCancel').addEventListener('click', () => voiceDialog.close());
voiceDialog.addEventListener('close', () => {
  voiceBatch = null;
  voiceFromKeyboard = false;
  (app.view === 'month' ? $('monthVoice') : $('addToggle')).focus({ preventScroll: true });
});
voiceForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!voiceBatch || !voiceDialog.open) return;
  const draft = voiceBatch.proposals[voiceBatch.index];
  const title = voiceFields.title.value.trim();
  if (draft.type !== 'done' && !title) { voiceFields.title.focus(); return; }
  if (draft.type !== 'done' && draft.needsReview && title === draft.title) {
    voiceFields.title.setCustomValidity('Уточните название, оставив выбранный вариант.');
    voiceFields.title.reportValidity();
    return;
  }
  const calendar = voiceFields.calendar.value;
  const command = draft.type === 'done' ? { type: 'done', query: draft.query } : {
    type: 'add', title, kind: voiceFields.kind.value, due: voiceFields.due.value,
    time: voiceFields.time.value || null, object: voiceFields.object.value, volume: voiceFields.volume.value,
    folder: validFolder(voiceFields.folder.value) ? voiceFields.folder.value : null,
    calendar: calendar === 'default' ? null : calendar === 'true', source: 'voice', preserveEmptyTime: true,
  };
  const snap = snapshot();
  let result;
  if (!commitTasks((next) => { result = S.applyCommands(next, [command]); })) {
    $('voiceSaveError').hidden = false;
    return;
  }
  const entry = result.added[0];
  if (entry && app.view === 'month') selectedDate = entry.due;
  render();
  if (++voiceBatch.index < voiceBatch.proposals.length) {
    displayVoiceDraft();
    voiceFields.kind.focus();
  } else {
    voiceDialog.close();
    showCapture(false);
  }
  const changed = entry || result.done[0];
  const message = entry ? `Сохранено: ${entry.title}` : result.done[0] ? `Выполнено: ${result.done[0].title}`
    : result.ambiguous.length ? 'Найдено несколько задач. Уточните название.' : 'Задача не найдена.';
  snackbar(message, changed ? () => restore(snap) : null);
});

const recorder = new Recorder();
let recTick = null;
let recLimit = null;
const MAX_REC_MS = 120000;

function setMic(state) {
  mic.dataset.state = state;
  mic.disabled = state === 'busy';
  const label = state === 'rec' ? 'Закончить запись' : state === 'busy' ? 'Обрабатываю…' : 'Надиктовать';
  mic.setAttribute('aria-label', label);
  $('monthVoice').textContent = label;
  $('monthVoice').disabled = mic.disabled;
}

mic.addEventListener('click', async () => {
  if (busy || openingMic) return;
  if (mic.dataset.state === 'rec') { await finishRecording(); return; }
  if (mic.dataset.state !== 'idle') return;
  if (input.value.trim()) { keyboardFallback(); return; }
  const ready = brainReady(app.state.settings, app.secrets);
  if (!voiceSupported() || !ready.ok) { keyboardFallback(); return; }
  openingMic = true;
  try {
    await recorder.start();
  } catch (e) {
    recorder.cancel();
    keyboardFallback();
    status(`${micErrorText(e)}. «Написать» → микрофон клавиатуры.`, { error: true, ms: 8000 });
    return;
  } finally {
    openingMic = false;
  }
  $('dockForm').hidden = true;
  $('captureWrite').setAttribute('aria-expanded', 'false');
  setMic('rec');
  const started = Date.now();
  const tick = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    status(`Слушаю… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} — нажмите ■, чтобы закончить`, { ms: 0 });
  };
  tick();
  recTick = setInterval(tick, 500);
  recLimit = setTimeout(finishRecording, MAX_REC_MS);
});
$('monthVoice').addEventListener('click', () => { showCapture(true); mic.click(); });

async function finishRecording() {
  clearInterval(recTick);
  clearTimeout(recLimit);
  if (mic.dataset.state !== 'rec') return;
  setMic('busy');
  status('Расшифровываю…', { ms: 0 });
  try {
    const rec = await recorder.stop();
    if (!rec || rec.ms < 700 || !rec.blob.size) {
      status('Слишком коротко — нажмите и говорите', { error: true });
      return;
    }
    const text = await transcribe({ blob: rec.blob, settings: app.state.settings, secrets: app.secrets });
    if (await reviewVoice(text)) {
      setMic('idle');
      showCapture(false);
    }
    else { input.value = text; input.dispatchEvent(new Event('input')); keyboardFallback(); }
  } catch (e) {
    recorder.cancel();
    keyboardFallback();
    status(`${e.message}. «Написать» → микрофон клавиатуры.`, { error: true, ms: 9000 });
  } finally {
    setMic('idle');
  }
}

function keyboardFallback() {
  // Синхронно с нажатием: Safari не всегда открывает клавиатуру после await.
  voiceFromKeyboard = true;
  textInput();
  status('Нажмите микрофон на клавиатуре iPhone. Микрофон ODIS настраивается в «Мозг (ИИ)».', { ms: 10000 });
}

// ---------- настройки ----------
function showSettingsMenu(open, focus = false) {
  $('settingsMenu').hidden = !open;
  $('openSettings').setAttribute('aria-expanded', String(open));
  if (focus) (open ? $('settingsMenu').querySelector('button') : $('openSettings')).focus({ preventScroll: true });
}
$('openSettings').addEventListener('click', () => showSettingsMenu($('settingsMenu').hidden, true));
$('settingsMenu').addEventListener('click', (e) => {
  const page = e.target.closest('button[data-settings]')?.dataset.settings;
  if (!page) return;
  if (openingMic || mic.dataset.state !== 'idle') { status('Сначала закончите запись.', { error: true }); return; }
  showSettingsMenu(false);
  showCapture(false);
  openSettings(app, page);
});
document.addEventListener('click', (e) => {
  if (!$('settingsAnchor').contains(e.target)) showSettingsMenu(false);
  if (!dock.contains(e.target)) showCapture(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('settingsMenu').hidden) showSettingsMenu(false, true);
  else if (!$('captureMenu').hidden) showCapture(false, true);
});

// ---------- служебное ----------
function isStandalone() {
  return window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkDay(); scheduleSync(300); } });
onCalChange(() => { if (app.view === 'today') render(); });
window.addEventListener('pageshow', (e) => { if (e.persisted) checkDay(); });
window.addEventListener('storage', (e) => {
  if (e.key === S.STATE_KEY) { app.state = S.load(storage); render(); }
});

async function boot() {
  applyLook(app.state.settings.look);
  initCalSync(app);
  checkDay();
  if (app.state.settings.look.hasBg) applyBg(await loadBg());
  runSync().catch(() => { /* ошибки покажет статус */ });
  if (storage.volatile) status('Хранилище недоступно (приватный режим?) — задачи не сохранятся', { error: true, ms: 8000 });
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch { /* не поддерживается */ }
}
boot();

