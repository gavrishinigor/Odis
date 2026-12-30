// ODIS — единый календарь и голосовой ввод записей.
import * as S from './core/store.js';
import { addDays, formatRelative, fromISO, monthGrid, shiftMonth, toISO } from './core/dates.js';
import { prepareUnifiedRecords } from './core/assistant.js';
import { micErrorText } from './voice.js';
import { AdaptiveRecorder, captureSupported } from './pcm-recorder.js';
import { savePending, removePending, listPending, rememberVoice } from './voice-inbox.js';
import { localAsrSupported, localTranscribe, prefetchLocalAsr } from './local-asr.js';
import { h, svg, ICONS, snackbar, hideSnack, status, safeStorage, plural, viewportFrame, closeTap, isTextEditor, dismissKeyboard } from './ui.js';
import { FOLDERS, validFolder } from './core/folders.js';
import { openSettings } from './settings.js';
import { applyLook } from './theme.js';
import { initCalSync, scheduleSync, runSync, reauth, calStatus, onCalChange } from './calsync.js';

const storage = safeStorage();
const UI_KEY = 'odis.ui.v1';
const $ = (id) => document.getElementById(id);

const app = {
  state: S.load(storage),
  secrets: S.loadSecrets(storage),
  view: 'month',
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
  if (app.state.lastDay !== t || app.state.tasks.some((task) => task.kind !== 'note' && !['event', 'reminder', 'record'].includes(task.entryType) && !task.done && task.due < t)) {
    const saved = commitTasks((next) => { moved = S.rollover(next, t); });
    if (saved && moved) snackbar(`Перенесено на сегодня: ${moved} ${plural(moved, 'запись', 'записи', 'записей')}`);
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
  $('detailHead').hidden = home || view === 'month';
  $('monthVoice').hidden = true;
  $('navToday').setAttribute('aria-current', view === 'month' && selectedDate === t ? 'page' : 'false');
  $('navCalendar').setAttribute('aria-current', view === 'month' && selectedDate !== t ? 'page' : 'false');
  $('navTasks').setAttribute('aria-current', view !== 'month' ? 'page' : 'false');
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
  $('planRoutes').replaceChildren(button('soon', 'Ближайшие дни', 'clock'), button('done', 'Выполненные', 'check'), button('month', 'Календарь', 'cal'));
  $('folderRoutes').replaceChildren(...Object.entries(FOLDERS).map(([id, title]) => button(`folder-${id}`, title, folderIcons[id])));
}

function renderFolder(folder, t) {
  const box = $('view-folder');
  const items = app.state.tasks.filter((item) => item.folder === folder).slice().reverse();
  const groups = [['Записи', items.filter(x => !x.done)], ['Выполнено', items.filter(x => x.done)]];
  box.replaceChildren(...(items.length ? groups.flatMap(([label, entries]) => entries.length ? [
    h('h2.group-title', {}, label), h('ul.list', { role: 'list' }, entries.map((x) => card(x, t, { folder: true }))),
  ] : []) : [emptyState(['Пока пусто', 'Добавьте запись или продиктуйте: «На завтра в 12:00 идти на работу».'])]));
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
      ? ['Всё сделано', 'На сегодня записей не осталось. Отличная работа.']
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
    box.replaceChildren(emptyState(['Будущих записей нет', 'Скажите «послезавтра», «в пятницу» или «25 ноября» — запись появится здесь.']));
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
    box.replaceChildren(emptyState(['История пуста', 'Здесь будут выполненные записи за последние 30 дней.']));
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
  const cells = monthGrid(selectedDate);
  const first = cells.findIndex(Boolean);
  const firstDate = cells[first];
  grid.replaceChildren(...cells.map((date, index) => {
    const outside = !date;
    date ||= addDays(firstDate, index - first);
    const pending = days.get(date)?.length || 0;
    const completedCount = app.state.tasks.filter(x => x.done && x.due === date).length;
    const count = pending + completedCount;
    return h('button.month-day', {
      type: 'button', dataset: { date, outside: String(outside) }, tabindex: date === selectedDate ? 0 : -1,
      'aria-pressed': String(date === selectedDate), 'aria-current': date === today ? 'date' : null,
      'aria-label': `${dayFormat.format(fromISO(date))}, ${count} ${plural(count, 'запись', 'записи', 'записей')}`,
    }, h('span.month-number', {}, Number(date.slice(-2))), h('span.month-count', { 'aria-hidden': 'true', dataset: { count, completed: String(!pending && !!completedCount) } }, count || ''));
  }));
  const title = capitalize(dayFormat.format(fromISO(selectedDate)));
  const isToday = selectedDate === today;
  $('selectedDayLabel').textContent = title;
  $('monthDayTitle').textContent = isToday ? 'План на сегодня' : 'План на день';
  const items = days.get(selectedDate) || [];
  const completed = app.state.tasks.filter(x => x.done && x.due === selectedDate);
  const count = items.length;
  $('daySummary').replaceChildren(h('b', {}, isToday ? 'Привет!' : 'Ваш план'), h('br'),
    ...(count ? [isToday ? 'Сегодня ' : 'На день ', h('b', {}, count + ' ' + plural(count, 'запись', 'записи', 'записей')), '.'] : ['Свободный день.']));
  $('navToday').setAttribute('aria-current', isToday ? 'page' : 'false');
  $('navCalendar').setAttribute('aria-current', !isToday ? 'page' : 'false');
  const agendaParts = [];
  const cal = calStatus();
  if (cal.enabled && cal.authNeeded && cal.pending) agendaParts.push(h('div.banner.glass', {},
    h('p', {}, 'Google Календарь: требуется вход'),
    h('button', {type:'button', onclick: () => reauth().then(() => snackbar('Календарь обновлён')).catch(e => status(e.message, {error:true}))}, 'Войти')));
  if (items.length) agendaParts.push(h('ul.list', { role:'list' }, items.map(item => card(item, today, { agenda:true }))));
  else if (!completed.length) agendaParts.push(h('p.month-empty', {}, 'На этот день записей нет.'));
  if (completed.length) agendaParts.push(h('h2.group-title.done-label', {}, 'Выполнено · ' + completed.length), h('ul.list', {role:'list'}, completed.map(item => card(item,today,{agenda:true}))));
  $('monthAgenda').replaceChildren(...agendaParts);
  if (focused) grid.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
}

function selectDay(date, focus = false) {
  selectedDate = date;
  $('monthAgenda').scrollTop = 0;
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

function card(task, t, { folder = false, agenda = false } = {}) {
  const meta = [];
  if (task.time && !agenda) meta.push(chip('clock', task.time));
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
  const check = h('button.check', {
    type: 'button',
    'aria-label': task.done ? `Вернуть в работу: ${task.title}` : `Выполнено: ${task.title}`,
    'aria-pressed': String(task.done),
    onclick: (e) => { e.stopPropagation(); toggleDone(task.id, li); },
  }, h('span.check-box', { html: ICONS.check }), h('span.check-burst'));
  const body = h('button.card-body', { type: 'button', onclick: () => openSheet(task.id), 'aria-label': `Изменить: ${task.title}` },
    h('p.card-title', {}, task.title),
    meta.length ? h('div.meta', {}, meta) : null);
  li.append(check, body);
  if (agenda && task.time) li.append(h('time.agenda-time', { datetime: task.time }, task.time));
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
let sheetId = null, sheetReturnFocus = null;
function openSheet(id) {
  const task = app.state.tasks.find((x) => x.id === id);
  if (!task) return;
  sheetReturnFocus = document.activeElement;
  sheetId = id;
  $('sheetTitle').textContent = 'Запись';
  $('fTitle').maxLength = 2000;
  $('fTitle').value = task.title;
  $('fDue').required = true;
  $('fDue').value = task.due || '';
  $('fTime').value = task.time || '';
  $('fObject').value = task.object || '';
  $('fVolume').closest('label').hidden = false;
  $('taskDetails').classList.add('field-row');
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
  $('sheetFields').scrollTop = 0;
  $('sheetClose').focus({preventScroll:true});
  hideSnack();
}
function closeSheet() {
  const sheet = $('sheet');
  if (sheet.hidden) return;
  dismissKeyboard();
  sheet.hidden = true;
  $('sheetScrim').hidden = true;
  $('app').inert = false;
  sheetId = null;
  sheetReturnFocus?.focus?.({preventScroll:true});
  sheetReturnFocus = null;
}
$('sheetScrim').addEventListener('click', closeSheet);
$('sheetClose').addEventListener('click', closeSheet);
$('sheetDone').addEventListener('click', dismissKeyboard);
$('settingsDone').addEventListener('click', dismissKeyboard);
for (const id of ['sheetDone','dockDone','settingsDone']) $(id).addEventListener('pointerdown', e => e.preventDefault());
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
  if (app.view === 'month') selectedDate = $('fDue').value;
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
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) { if (isTextEditor(document.activeElement)) dismissKeyboard(); else closeSheet(); } });

// Ключ `home` занят главной; папка «Дом» хранится и открывается как `folder-home`.
function go(view) {
  if (view === 'today') { selectedDate = app.today(); view = 'month'; }
  const previous = app.view;
  app.view = view;
  render();
  $('lists').scrollTop = 0;
  if (view !== 'month') $(view === 'home' ? 'homeTitle' : 'topTitle').focus({ preventScroll: true });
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
$('navToday').addEventListener('click', () => { selectedDate = app.today(); go('month'); });
$('navCalendar').addEventListener('click', () => go('month'));
$('navTasks').addEventListener('click', () => go('home'));
$('navProfile').addEventListener('click', () => {
  if (openingMic || mic.dataset.state !== 'idle') return;
  showCapture(false); openSettings(app, 'main');
});
$('fFolder').replaceChildren(h('option', { value: '' }, 'Без списка'),
  ...Object.entries(FOLDERS).map(([id, name]) => h('option', { value: id }, name)));

// ---------- ввод текста и голос ----------
const input = $('dockInput');
const dock = $('dock');
let busy = false;
let openingMic = false;
const mic = $('micBtn');

function showCapture(open, focus = false) {
  if (!open && (openingMic || mic.dataset.state !== 'idle')) return;
  $('captureMenu').hidden = !open;
  $('addToggle').setAttribute('aria-expanded', String(open));
  if (!open) {
    if (document.activeElement === input) dismissKeyboard();
    $('dockForm').hidden = true;
    $('captureWrite').setAttribute('aria-expanded', 'false');
  }
  if (focus) (open ? mic : $('addToggle')).focus({ preventScroll: true });
}
function textInput() {
  showCapture(true);
  $('dockForm').hidden = false;
  $('captureWrite').setAttribute('aria-expanded', 'true');
  input.focus({preventScroll:true});
}
$('addToggle').addEventListener('click', (e) => { e.stopPropagation(); if ($('captureMenu').hidden) textInput(); else showCapture(false); });
$('dockDone').addEventListener('click', dismissKeyboard);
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
  dismissKeyboard();
  try {
    if (await saveVoice(text, { source: voiceFromKeyboard ? 'voice' : 'text' })) {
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

// После диктовки все предложения записываются одной транзакцией.
// Сомнения остаются черновиками, а отмена возвращает весь голосовой ввод.
async function saveVoice(text, { partial = false, source = 'voice', captureID = null, referenceDate = null } = {}) {
  busy = true;
  hideSnack();
  status(source === 'text' ? 'Сохраняю запись…' : 'Разбираю диктовку…', { ms: 0 });
  try {
    const date = captureDate || (app.view === 'month' ? selectedDate : app.today());
    if(captureID && app.state.voiceCaptureIds?.includes(captureID))return true;
    const proposals = await prepareUnifiedRecords({ text, today: referenceDate || app.today(), selectedDate: date });
    if (!proposals.length) { status('Не удалось разобрать запись. Проверьте текст.', { error: true }); return false; }
    const snap = snapshot();
    let result;
    if (!commitTasks(next => {
      result = S.applyUnifiedRecords(next, proposals, date, new Date(), { partial, source });
      if(captureID && (result.added.length || result.done.length)) next.voiceCaptureIds=[...(next.voiceCaptureIds||[]),captureID];
    })) return false;
    if (result.added.length) {
      // Показываем первую созданную запись, чтобы результат был сразу виден.
      selectedDate = result.added[0].due;
      go('month');
    } else render();
    const parts = [];
    if (result.added.length === 1 && !result.drafts.length) {
      const record = result.added[0];
      parts.push('Сохранено: ' + record.title.slice(0, 100), [formatRelative(record.due, app.today()), record.time].filter(Boolean).join(', '));
    }
    else if (result.added.length > result.drafts.length) parts.push('Сохранено: ' + (result.added.length - result.drafts.length));
    if (result.drafts.length) parts.push('Сохранено: ' + result.drafts.length + ' (можно уточнить)');
    if (result.done.length) parts.push(result.done.length === 1 ? 'Выполнено: ' + result.done[0].title : 'Выполнено: ' + result.done.length);
    const changed = result.added.length || result.done.length;
    status('');
    snackbar(parts.join(' · ') || 'Записей не найдено', changed ? () => restore(snap) : null, 9000);
    voiceFromKeyboard = false;
    return Boolean(changed);
  } catch (error) {
    status('Не удалось сохранить запись: ' + error.message, { error: true });
    return false;
  } finally { busy = false; }
}

const recorder = new AdaptiveRecorder({ onEnd: () => {
  if (mic.dataset.state === 'rec') void finishRecording();
} });
let captureDate = null, captureToday=null;
let recTick = null;
let recLimit = null;
// Safety limit only; silence pauses in Safari never end the user's recording.
const MAX_REC_MS = 600000;
const pendingCaptures = []; // mirrored in local IndexedDB until the calendar transaction commits

// Only report persistence after a committed IndexedDB write. A failed
// transcript update does not invalidate an earlier successful audio save.
const savedAudio = new WeakSet();
async function persistCapture(entry) {
  rememberVoice(entry);
  if (await savePending(entry) != null) savedAudio.add(entry);
}

function showPendingCapture(reason = '') {
  const panel = $('pendingStatus');
  const count = pendingCaptures.length;
  dock.dataset.pendingCapture = String(count > 0);
  panel.classList.toggle('show', count > 0);
  panel.replaceChildren();
  if (!count) return;
  const warning = pendingCaptures.every(item => savedAudio.has(item))
    ? 'Аудиозапись сохранена для повтора.'
    : 'Есть аудио только в памяти. Повторите обработку до закрытия ODIS.';
  panel.append(reason ? reason + ' ' : '', warning, count > 1 ? ' Записей: ' + count : '',
    h('button.snack-btn', { type: 'button', onclick: () => void retryCapture() }, 'Повторить'));
}

function holdCapture(entry, reason) {
  if (!pendingCaptures.some(item => item.id === entry.id)) pendingCaptures.push(entry);
  showPendingCapture(reason);
}

async function retryCapture() {
  if (busy || openingMic || mic.dataset.state !== 'idle' || !pendingCaptures.length) return;
  const entry = pendingCaptures[0];
  setMic('busy');
  captureDate = entry.date;
  status('Повторно обрабатываю запись…', { ms: 0 });
  try {
    if (!entry.text) entry.text = await localTranscribe(entry.blob, { onProgress: localAsrProgress });
    await persistCapture(entry);
    if (await saveVoice(entry.text, { partial: entry.partial, captureID:entry.id, referenceDate:entry.today })) {
      await removePending(entry.id);
      pendingCaptures.shift();
      showPendingCapture();
    } else showPendingCapture('Не удалось сохранить.');
  } catch(error) {
    showPendingCapture(error.message);
  } finally {
    captureDate = null;
    setMic('idle');
    if (pendingCaptures.length) status('');
  }
}

function localAsrProgress(progress) {
  const phase = progress?.status || progress?.type || '';
  const percent = Number(progress?.progress ?? progress?.percent);
  const message = phase === 'decode' ? 'Подготавливаю запись…'
    : phase === 'progress' && Number.isFinite(percent) ? 'Загружаю локальную модель: ' + Math.round(percent) + '%…'
    : phase === 'fallback' ? 'Основная модель недоступна, включаю компактную…'
    : ['download', 'initiate', 'model', 'loading','initializing'].includes(phase) ? 'Загружаю локальную модель…'
    : 'Распознаю речь на устройстве…';
  status(message, { ms: 0 });
}

function setMic(state) {
  mic.dataset.state = state;
  mic.disabled = state === 'busy' || state === 'opening';
  const label = state === 'rec' ? 'Закончить запись' : state === 'busy' ? 'Обрабатываю…' : state === 'opening' ? 'Включаю микрофон…' : 'Надиктовать';
  mic.setAttribute('aria-label', label);
  $('monthVoice').textContent = label;
  $('monthVoice').disabled = mic.disabled;
}

mic.addEventListener('click', async () => {
  if (busy || openingMic) return;
  if (mic.dataset.state === 'rec') { await finishRecording(); return; }
  if (mic.dataset.state !== 'idle') return;
  dismissKeyboard();
  if (!captureSupported() || !localAsrSupported()) {
    status('Для локальной диктовки нужен современный Safari или Chrome с доступом к микрофону. Ручной ввод: «+» в плане дня.', { error: true, ms: 10000 });
    return;
  }
  openingMic = true;
  setMic('opening');
  status('Включаю микрофон…', { ms: 0 });
  captureToday=app.today();
  captureDate = app.view === 'month' ? selectedDate : captureToday;
  try {
    // Запись аудио не зависит от Siri, браузерной службы речи или API-ключей.
    // Распознавание начинается только после явного завершения записи.
    await recorder.start();
    // Warm the local decoder while the user speaks; never delay microphone capture.
    void prefetchLocalAsr().catch(()=>{});
  } catch (e) {
    recorder.cancel();
    captureDate = null;
    setMic('idle');
    status(micErrorText(e) + '. Проверьте разрешение микрофона в браузере.', { error: true, ms: 8000 });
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
  if (recorder.result) void finishRecording();
});
$('monthVoice').addEventListener('click', () => { showCapture(true); mic.click(); });

async function finishRecording() {
  clearInterval(recTick);
  clearTimeout(recLimit);
  if (mic.dataset.state !== 'rec') return;
  setMic('busy');
  status('Расшифровываю…', { ms: 0 });
  let entry = null;
  let terminalMessage = '';
  try {
    const rec = await recorder.stop();
    if (!rec || !rec.blob.size) throw new Error(rec?.error || 'Нет звука — проверьте доступ к микрофону');
    entry = { id:S.newId(), blob:rec.blob, partial:Boolean(rec.partial), date:captureDate, today:captureToday||app.today(), created:Date.now() };
    await persistCapture(entry);
    terminalMessage = rec.error || '';
    entry.text = await localTranscribe(entry.blob, { onProgress: localAsrProgress });
    await persistCapture(entry);
    if (await saveVoice(entry.text, { partial: entry.partial, captureID:entry.id, referenceDate:entry.today })) {
      await removePending(entry.id);
      entry = null;
      setMic('idle');
      showCapture(false);
      if (terminalMessage) status(terminalMessage + ' Распознанный текст сохранён.', { error: true, ms: 7000 });
    } else {
      status('');
      holdCapture(entry, 'Не удалось сохранить текст.');
      entry = null;
    }
  } catch (e) {
    recorder.cancel();
    if (entry?.blob || entry?.text) {
      status('');
      holdCapture(entry, e.message);
      entry = null;
    } else status(e.message + '. Попробуйте снова.', { error: true, ms: 9000 });
  } finally {
    captureDate = null;
    setMic('idle');
  }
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
  if (!dock.contains(e.target) && !$('addToggle').contains(e.target) && !$('sheet').contains(e.target) && !$('settings').contains(e.target)) {
    if (input.value.trim() && !$('captureMenu').hidden) dismissKeyboard();
    else showCapture(false);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('settingsMenu').hidden) showSettingsMenu(false, true);
  else if (!$('sheet').hidden || !$('modal').hidden || !$('settings').hidden) return;
  else if (!$('captureMenu').hidden) { if (document.activeElement === input) dismissKeyboard(); else showCapture(false, true); }
});

// ---------- служебное ----------
function isStandalone() {
  return window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkDay(); scheduleSync(300); } });
onCalChange(() => { if (app.view === 'month') render(); });
window.addEventListener('pageshow', (e) => { if (e.persisted) checkDay(); });
window.addEventListener('storage', (e) => {
  if (e.key === S.STATE_KEY) { app.state = S.load(storage); render(); }
});

function syncDeviceLayout() {
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPod|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const root = document.documentElement;
  root.dataset.platform = ios ? 'ios' : /Android/i.test(ua) ? 'android' : 'desktop';
  root.dataset.mode = isStandalone() ? 'standalone' : 'browser';
}
syncDeviceLayout();
let restingHeight = 0, keyboardOpen = false, lastOrientation = '';
let fullFrameRejected = false, fullFrameProbe = null;
let viewportTick = 0;
function syncVisibleViewport() {
  if (viewportTick) return;
  viewportTick = setTimeout(() => { viewportTick = 0; measureViewport(); }, 0);
}
function measureViewport() {
  const vv = window.visualViewport;
  if (vv && vv.scale > 1.025) return; // deliberate pinch zoom must not resize the layout
  const root = document.documentElement;
  const portrait = screen.orientation?.type?.startsWith('portrait') ?? (screen.height >= screen.width);
  const orientation = portrait ? 'portrait' : 'landscape';
  if (orientation !== lastOrientation) { restingHeight = 0; keyboardOpen = false; fullFrameRejected = false; lastOrientation = orientation; }
  const editing = isTextEditor(document.activeElement);
  const overlayOpen = !$('sheet').hidden || !$('settings').hidden || !$('modal').hidden || !$('captureMenu').hidden;
  const allowFullFrame = !overlayOpen && !fullFrameRejected;
  const frame = viewportFrame({
    platform:root.dataset.platform, mode:root.dataset.mode,
    visibleHeight:vv?.height || window.innerHeight, visibleOffset:vv?.offsetTop || 0,
    innerHeight:window.innerHeight, screenWidth:screen.width, screenHeight:screen.height,
    portrait, editing, restingHeight, wasKeyboard:keyboardOpen, allowFullFrame,
  });
  keyboardOpen = frame.keyboard;
  if (!keyboardOpen && !editing) restingHeight = frame.height;
  root.dataset.keyboard = String(keyboardOpen);
  // iOS may reserve part of its physical display outside the web viewport.
  // That gap is not usable by interactive controls and must not be added back.
  const physicalHeight = portrait ? Math.max(screen.width,screen.height) : Math.min(screen.width,screen.height);
  const nativeGap = root.dataset.platform === 'ios' && root.dataset.mode === 'standalone' &&
    !keyboardOpen && physicalHeight - frame.bottom > 35;
  root.dataset.nativeGap = String(nativeGap);
  root.dataset.fullFrame = String(root.dataset.platform === 'ios' && root.dataset.mode === 'standalone' &&
    allowFullFrame && !editing && !keyboardOpen);
  // Validate the actual hit target when old fullscreen geometry reaches
  // beyond WebKit's measured area. If the whole bar isn't reachable, revert
  // to the safe measured frame rather than leaving half the controls hidden.
  clearTimeout(fullFrameProbe);
  if (root.dataset.fullFrame === 'true' && frame.bottom > (vv?.height || innerHeight) + 20) {
    fullFrameProbe = setTimeout(() => {
      if (document.visibilityState !== 'visible' || root.dataset.fullFrame !== 'true') return;
      const bar = document.querySelector('.odis-nav'), bounds = bar?.getBoundingClientRect();
      if (!bounds?.height) return;
      const hit = document.elementFromPoint(bounds.left + bounds.width/2, bounds.bottom - 2);
      if (!hit?.closest('.odis-nav')) {
        root.dataset.fullFrameResult = 'limited';
        fullFrameRejected = true;
        syncVisibleViewport();
      } else root.dataset.fullFrameResult = 'full';
    }, 160);
  }
  root.style.setProperty('--odis-visible-height', `${Math.round(frame.height)}px`);
  root.style.setProperty('--odis-visible-top', `${Math.round(frame.top)}px`);
  root.style.setProperty('--odis-visible-bottom', `${Math.round(frame.bottom)}px`);
  $('dockDone').hidden = document.activeElement !== input && !keyboardOpen;
  $('settingsDone').hidden = !keyboardOpen && !(editing && $('settings').contains(document.activeElement));
  $('sheetDone').hidden = !keyboardOpen && !(editing && $('sheet').contains(document.activeElement));
  // Scroll only the focused field's own form, never the page or calendar.
  const active = document.activeElement;
  const scroll = editing && active.closest('#sheetFields, #settings');
  if (scroll && keyboardOpen) {
    const field = active.getBoundingClientRect(), region = scroll.getBoundingClientRect();
    const header = scroll.id === 'settings' ? $('settings').querySelector('.panel-top').getBoundingClientRect().bottom : region.top;
    if (field.bottom > region.bottom - 12) scroll.scrollTop += field.bottom - region.bottom + 12;
    else if (field.top < header + 8) scroll.scrollTop -= header + 8 - field.top;
  }
}
function settleViewport() {
  syncVisibleViewport();
  // Safari may report its final viewport only after the keyboard animation.
  for (const delay of [80, 220, 450]) setTimeout(syncVisibleViewport, delay);
}
measureViewport();
window.addEventListener('resize', syncVisibleViewport, { passive: true });
window.visualViewport?.addEventListener('resize', syncVisibleViewport, { passive: true });
window.visualViewport?.addEventListener('scroll', syncVisibleViewport, { passive: true });
window.addEventListener('pageshow', settleViewport, { passive: true });
document.addEventListener('focusin', settleViewport);
document.addEventListener('focusout', settleViewport);
matchMedia('(display-mode: standalone)').addEventListener?.('change', () => { syncDeviceLayout(); settleViewport(); });
// Opening or closing an overlay can change the framing without a focus event.
const frameObserver = new MutationObserver(syncVisibleViewport);
for (const id of ['sheet','settings','modal','captureMenu'])
  frameObserver.observe($(id),{attributes:true,attributeFilter:['hidden']});
new ResizeObserver(() => {
  $('app').style.setProperty('--dock-space', `${Math.ceil(dock.getBoundingClientRect().height)}px`);
}).observe(dock);

// iOS offers no universal software keyboard dismiss API; blur is the
// standard, synchronous exit. Let Enter on single-line edit fields finish
// text editing rather than accidentally submit the whole record.
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.isComposing && isTextEditor(e.target) && e.target.closest('#sheet') && e.target.tagName === 'INPUT') {
    e.preventDefault(); dismissKeyboard();
  }
});

// iOS standalone can still trigger smart-zoom after two fast taps on a
// non-interactive surface. Cancel only the second close single-finger tap;
// do not interfere with text editing, scrolling or multi-touch.
let touchStart = null, lastTap = null;
const editableTouch = target => target instanceof Element &&
  Boolean(target.closest('button,input,textarea,select,a,summary,[contenteditable="true"]'));
document.addEventListener('touchstart', e => {
  if (e.touches.length !== 1 || editableTouch(e.target)) { touchStart = null; lastTap = null; return; }
  const t = e.touches[0];
  touchStart = {x:t.clientX,y:t.clientY,at:performance.now()};
}, {passive:true});
document.addEventListener('touchcancel', () => { touchStart=null; lastTap=null; }, {passive:true});
document.addEventListener('touchend', e => {
  const start=touchStart;
  touchStart=null;
  if (!start || e.touches.length || e.changedTouches.length !== 1 || editableTouch(e.target)) {lastTap=null;return;}
  const t=e.changedTouches[0], now=performance.now(), tap={x:t.clientX,y:t.clientY,at:now};
  if (now-start.at > 450 || Math.hypot(tap.x-start.x,tap.y-start.y) > 12) {lastTap=null;return;}
  if (closeTap(lastTap,tap)) {
    if (e.cancelable) e.preventDefault();
    lastTap=null;
  } else lastTap=tap;
}, {passive:false,capture:true});
document.addEventListener('dblclick', e => {
  if (!editableTouch(e.target) && e.cancelable) e.preventDefault();
}, {capture:true});

// Retire only the obsolete imported wallpaper; never clear localStorage, task data or API keys.
function removeLegacyWallpaper() {
  if (!globalThis.indexedDB) return;
  try {
    const request = indexedDB.open('odis-media', 1);
    request.onupgradeneeded = () => request.transaction.abort();
    request.onerror = event => event.preventDefault();
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('files')) { db.close(); return; }
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').delete('background');
      tx.oncomplete = tx.onabort = tx.onerror = () => db.close();
    };
  } catch { /* never affect app launch */ }
}
async function boot() {
  removeLegacyWallpaper();
  applyLook(app.state.settings.look);
  initCalSync(app);
  checkDay();
  for(const entry of (await listPending()).sort((a,b)=>(a.created||0)-(b.created||0))){
    if(app.state.voiceCaptureIds?.includes(entry.id))await removePending(entry.id);
    else if (entry.blob?.size) { savedAudio.add(entry); holdCapture(entry, 'Незавершённая диктовка.'); }
  }
  runSync().catch(() => { /* ошибки покажет статус */ });
  if (storage.volatile) status('Хранилище недоступно (приватный режим?) — записи не сохранятся', { error: true, ms: 8000 });
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch { /* не поддерживается */ }
}
boot();

