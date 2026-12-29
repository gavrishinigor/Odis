// Состояние приложения: задачи, настройки, автоперенос. Хранилище внедряется (localStorage или заглушка).
import { addDays, diffDays, isISO, isValidTime, toISO } from './dates.js';
import { findTask, normalize } from './rules.js';
import { DEFAULT_GCAL, normalizeGcal } from './gcal.js';
import { inferFolder, validFolder } from './folders.js';

export const STATE_KEY = 'odis.state.v1';
export const SECRET_KEY = 'odis.secrets.v1';

// Модели и адрес — по proxyapi.ru/docs (сверено 2026-11-18). Цены не храним: смотреть в кабинете.
export const DEFAULT_SETTINGS = {
  brain: {
    enabled: false, // ИИ выключен по умолчанию
    consent: false, // согласие на отправку текста/голоса провайдеру
    provider: 'proxyapi', // 'proxyapi' | 'custom'
    baseUrl: 'https://api.proxyapi.ru/v1',
    model: 'openai/gpt-4o-mini', // выбор Игоря по цене (ProxyAPI, 2026-11-18)
    modelChosen: false, // true — модель выбрана вручную, миграции её не трогают
    transcribeModel: 'openai/gpt-4o-mini-transcribe',
    chatModels: [], // список, полученный от провайдера (GET /models)
    transcribeModels: [],
    modelsFetchedAt: null,
  },
};

// Оформление: тема, цвет кнопок, стекло плашек. Старые настройки обоев удаляются при миграции.
export const ACCENTS = {
  cappuccino: { name: 'Капучино', dark: '#96623f', light: '#7a4f34' },
  espresso: { name: 'Эспрессо', dark: '#5b3826', light: '#4e3022' },
  mocha: { name: 'Мокко', dark: '#8a5638', light: '#6e4129' },
  latte: { name: 'Латте', dark: '#c9a07a', light: '#c9a07a' },
  caramel: { name: 'Карамель', dark: '#c4813f', light: '#9c5f24' },
};
export const THEMES = ['auto', 'light', 'dark'];
export const DEFAULT_LOOK = { theme: 'auto', accent: 'cappuccino', glass: 70, blur: 16 };
DEFAULT_SETTINGS.look = { ...DEFAULT_LOOK };
DEFAULT_SETTINGS.gcal = { ...DEFAULT_GCAL };

const clampNum = (v, lo, hi, def) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Math.round(+v))) : def);
const volumeText = (value) => typeof value === 'string' ? value.trim().slice(0, 40) || null : null;
const calendarChoice = (value) => typeof value === 'boolean' ? value : null;
const NOTE_REMINDER_TIME = '09:00';
const noteTime = (time, calendar) => isValidTime(time) ? time : calendar === false ? null : NOTE_REMINDER_TIME;
const taskFolder = (folder, title, object) => folder === null || folder === 'inbox' ? null
  : validFolder(folder) ? folder : inferFolder(title, object);
export function normalizeLook(raw) {
  const l = { ...DEFAULT_LOOK, ...(raw && typeof raw === 'object' ? raw : {}) };
  if (!THEMES.includes(l.theme)) l.theme = DEFAULT_LOOK.theme;
  if (!(l.accent in ACCENTS)) l.accent = DEFAULT_LOOK.accent;
  l.glass = clampNum(l.glass, 20, 95, DEFAULT_LOOK.glass);
  l.blur = clampNum(l.blur, 0, 40, DEFAULT_LOOK.blur);
  delete l.rain;
  delete l.hasBg;
  return l;
}

// Адрес из черновика чата — по документации ProxyAPI не подтвердился.
const OLD_URLS = ['https://openai.api.proxyapi.ru/v1'];
// Модели по умолчанию прошлых версий (0.1–0.2).
const OLD_DEFAULT_MODELS = ['openai/gpt-5-mini'];

export function emptyState() {
  return { v: 1, tasks: [], settings: structuredClone(DEFAULT_SETTINGS), lastDay: null, calDeletes: [], nativeVoiceIds: [] };
}

let counter = 0;
export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  counter += 1;
  return `t${Date.now().toString(36)}${counter}${Math.random().toString(36).slice(2, 6)}`;
}

// Мягкая миграция (schema v1): добавляем недостающие поля и чиним типы; незнакомые поля НЕ удаляем —
// их могла записать более новая версия приложения.
export function migrate(raw, today = toISO(new Date())) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  Object.assign(base, raw, { v: 1 });
  base.nativeVoiceIds = Array.isArray(raw.nativeVoiceIds) ? [...new Set(raw.nativeVoiceIds.filter(id => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)))] : [];
  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  let assignedToday = false;
  base.tasks = tasks
    .filter((t) => t && typeof t.title === 'string' && t.title.trim())
    .map((t) => {
      const note = t.kind === 'note';
      const dated = isISO(t.due);
      if (note && !dated) assignedToday = true;
      const calendar = note && !dated ? false : calendarChoice(t.calendar);
      return {
        ...t,
        id: typeof t.id === 'string' && t.id ? t.id : newId(),
        title: t.title.trim(),
        kind: t.kind === 'note' ? 'note' : 'task',
        folder: taskFolder(t.folder, t.title, t.object),
        due: dated ? t.due : today,
        time: note && t.preserveEmptyTime !== true ? noteTime(t.time, calendar) : isValidTime(t.time) ? t.time : null,
        object: typeof t.object === 'string' && t.object.trim() ? t.object.trim() : null,
        volume: t.kind === 'note' ? null : volumeText(t.volume),
        calendar,
        done: t.kind !== 'note' && Boolean(t.done),
        doneAt: t.kind !== 'note' && t.done ? t.doneAt || null : null,
        doneDay: t.kind !== 'note' && t.done ? t.doneDay || (t.doneAt ? String(t.doneAt).slice(0, 10) : null) : null,
        createdAt: t.createdAt || null,
        carried: Number.isFinite(t.carried) ? t.carried : 0,
        source: t.source || 'manual',
        draft: Boolean(t.draft),
        calendarEventId: typeof t.calendarEventId === 'string' && t.calendarEventId ? t.calendarEventId : null,
        calSig: typeof t.calSig === 'string' ? t.calSig : null,
        sheetRef: t.sheetRef || null,
      };
    });
  const seen = new Set();
  for (const t of base.tasks) { if (seen.has(t.id)) t.id = newId(); seen.add(t.id); }
  const rawSettings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const b = rawSettings.brain && typeof rawSettings.brain === 'object' ? rawSettings.brain : {};
  const brain = { ...structuredClone(DEFAULT_SETTINGS.brain), ...b };
  if (OLD_URLS.includes(brain.baseUrl)) brain.baseUrl = DEFAULT_SETTINGS.brain.baseUrl;
  // Старое значение по умолчанию меняем на новое, только если модель не выбирали руками.
  if (!('modelChosen' in b)) brain.modelChosen = typeof b.model === 'string' && !OLD_DEFAULT_MODELS.includes(b.model);
  if (!brain.modelChosen && OLD_DEFAULT_MODELS.includes(brain.model)) brain.model = DEFAULT_SETTINGS.brain.model;
  brain.modelChosen = Boolean(brain.modelChosen);
  if (!['proxyapi', 'custom'].includes(brain.provider)) brain.provider = 'proxyapi';
  brain.enabled = Boolean(brain.enabled);
  brain.consent = Boolean(brain.consent);
  for (const k of ['chatModels', 'transcribeModels']) brain[k] = Array.isArray(brain[k]) ? brain[k].filter((x) => typeof x === 'string').slice(0, 500) : [];
  for (const k of ['baseUrl', 'model', 'transcribeModel']) if (typeof brain[k] !== 'string') brain[k] = DEFAULT_SETTINGS.brain[k];
  base.settings = { ...rawSettings, brain, look: normalizeLook(rawSettings.look), gcal: normalizeGcal(rawSettings.gcal) };
  base.calDeletes = Array.isArray(raw.calDeletes) ? raw.calDeletes.filter((x) => typeof x === 'string') : [];
  base.lastDay = !assignedToday && isISO(raw.lastDay) ? raw.lastDay : null;
  return base;
}

export function load(storage) {
  try {
    const raw = storage.getItem(STATE_KEY);
    return migrate(raw ? JSON.parse(raw) : null);
  } catch {
    return emptyState();
  }
}

export function save(storage, state) {
  if (storage.volatile) return false;
  try {
    storage.setItem(STATE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function loadSecrets(storage) {
  try {
    const s = JSON.parse(storage.getItem(SECRET_KEY) || '{}');
    return { apiKey: typeof s.apiKey === 'string' ? s.apiKey : '' };
  } catch {
    return { apiKey: '' };
  }
}

export function saveSecrets(storage, secrets) {
  if (storage.volatile) return false;
  try {
    storage.setItem(SECRET_KEY, JSON.stringify({ apiKey: secrets.apiKey || '' }));
    return true;
  } catch {
    return false;
  }
}

// Автоперенос: всё невыполненное с прошлых дней переезжает на сегодня.
export function rollover(state, today) {
  let moved = 0;
  for (const t of state.tasks) {
    if (t.kind !== 'note' && !['event', 'reminder', 'record'].includes(t.entryType) && !t.done && t.due < today) {
      t.carried += diffDays(today, t.due);
      t.due = today;
      moved += 1;
    }
  }
  state.lastDay = today;
  return moved;
}

export function addTask(state, fields, now = new Date()) {
  const note = fields.kind === 'note';
  const dated = isISO(fields.due);
  const calendar = note && !dated && fields.calendar !== true ? false : calendarChoice(fields.calendar);
  const task = {
    id: newId(),
    title: String(fields.title).trim().slice(0, note || fields.entryType === 'record' ? 2000 : 200),
    kind: note ? 'note' : 'task',
    ...(!note && ['event', 'reminder', 'record'].includes(fields.entryType) ? { entryType: fields.entryType } : {}),
    folder: taskFolder(fields.folder, fields.title, fields.object),
    due: dated ? fields.due : toISO(now),
    time: note && fields.preserveEmptyTime !== true ? noteTime(fields.time, calendar) : isValidTime(fields.time) ? fields.time : null,
    ...(note && fields.preserveEmptyTime === true ? { preserveEmptyTime: true } : {}),
    object: fields.object ? String(fields.object).trim().slice(0, 80) : null,
    volume: note ? null : volumeText(fields.volume),
    calendar,
    done: false,
    doneAt: null,
    doneDay: null,
    createdAt: now.toISOString(),
    carried: 0,
    source: fields.source || 'manual',
    draft: Boolean(fields.draft),
    calendarEventId: null,
    calSig: null,
    sheetRef: null,
  };
  state.tasks.push(task);
  return task;
}

export function setDone(state, id, done, now = new Date()) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return null;
  // Старые заметки не меняем массово. Явное действие пользователя
  // превращает заметку в запись, сохраняя дату, текст и другие поля.
  if(t.kind === 'note') { t.kind='task'; t.entryType='record'; }
  t.done = done;
  t.doneAt = done ? now.toISOString() : null;
  t.doneDay = done ? toISO(now) : null;
  return t;
}

export function updateTask(state, id, patch) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return null;
  const note = t.kind === 'note';
  if (typeof patch.title === 'string' && patch.title.trim()) t.title = patch.title.trim().slice(0, note || t.entryType === 'record' ? 2000 : 200);
  if (isISO(patch.due)) t.due = patch.due;
  if ('calendar' in patch) t.calendar = calendarChoice(patch.calendar);
  if ('time' in patch) t.time = isValidTime(patch.time) ? patch.time : null;
  if (note && ('due' in patch) && !patch.due) {
    t.due = toISO(new Date());
    t.time = null;
    t.calendar = false;
  }
  if (note && t.preserveEmptyTime !== true) t.time = noteTime(t.time, t.calendar);
  if ('object' in patch) t.object = patch.object ? String(patch.object).trim().slice(0, 80) : null;
  if (!note && 'volume' in patch) t.volume = volumeText(patch.volume);
  if (patch.folder === null || validFolder(patch.folder)) t.folder = patch.folder;
  t.draft = false;
  return t;
}

export function removeTask(state, id) {
  const i = state.tasks.findIndex((x) => x.id === id);
  if (i < 0) return false;
  const [gone] = state.tasks.splice(i, 1);
  // событие в Календаре удалим при следующей синхронизации
  if (gone.calendarEventId) (state.calDeletes ||= []).push(gone.calendarEventId);
  return true;
}

const byTime = (a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || (a.createdAt || '').localeCompare(b.createdAt || '');

export function plannedByDate(state) {
  const days = new Map();
  for (const item of state.tasks) {
    if (item.done || !item.due) continue;
    if (!days.has(item.due)) days.set(item.due, []);
    days.get(item.due).push(item);
  }
  for (const items of days.values()) items.sort(byTime);
  return days;
}

export function todayOpen(state, today) {
  return state.tasks.filter((t) => !t.done && t.due && (t.kind === 'note' || ['event', 'reminder', 'record'].includes(t.entryType) ? t.due === today : t.due <= today)).sort(byTime);
}

export function todayDone(state, today) {
  return state.tasks.filter((t) => t.done && t.doneDay === today).sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''));
}

export function upcoming(state, today) {
  const groups = new Map();
  for (const t of state.tasks.filter((x) => !x.done && x.due > today).sort((a, b) => a.due.localeCompare(b.due) || byTime(a, b))) {
    if (!groups.has(t.due)) groups.set(t.due, []);
    groups.get(t.due).push(t);
  }
  return [...groups.entries()].map(([date, tasks]) => ({ date, tasks }));
}

export function history(state, today, days = 30) {
  const from = addDays(today, -days);
  const groups = new Map();
  for (const t of state.tasks.filter((x) => x.done && x.doneDay && x.doneDay < today && x.doneDay >= from).sort((a, b) => b.doneDay.localeCompare(a.doneDay) || (b.doneAt || '').localeCompare(a.doneAt || ''))) {
    if (!groups.has(t.doneDay)) groups.set(t.doneDay, []);
    groups.get(t.doneDay).push(t);
  }
  return [...groups.entries()].map(([date, tasks]) => ({ date, tasks }));
}

// Применить команды (из правил или ИИ). Возвращает человекочитаемый итог.
export function applyCommands(state, commands, now = new Date()) {
  const result = { added: [], done: [], notFound: [], ambiguous: [] };
  for (const c of commands) {
    if (c.type === 'add') {
      result.added.push(addTask(state, { ...c, source: c.draft ? 'raw' : c.source || 'voice' }, now));
    } else if (c.type === 'done') {
      const open = state.tasks.filter((t) => t.kind !== 'note' && !t.done);
      const r = findTask(c.query, open);
      if (r.task) { setDone(state, r.task.id, true, now); result.done.push(r.task); }
      else if (r.ambiguous) result.ambiguous.push(c.query);
      else result.notFound.push(c.query);
    }
  }
  return result;
}

// Голос сохраняется сразу. Неуверенные предложения не отправляются в Google
// и не меняют чужие задачи. Только явная локальная команда завершения и точное
// совпадение полного названия одной существующей записи могут поставить галочку.
const completionKey = value => normalize(value).toLocaleLowerCase('ru').replace(/[^\p{L}\d]+/gu, ' ').trim();

export function applyVoiceDrafts(state, drafts, selectedDate, now = new Date(), { partial = false } = {}) {
  const result = { added: [], done: [], drafts: [] };
  const fallback = isISO(selectedDate) ? selectedDate : toISO(now);
  const existing = new Set(state.tasks.map(t => t.id));
  for (const d of drafts) {
    if (d.type === 'done') {
      const query = completionKey(d.query);
      const candidates = state.tasks.filter(t => existing.has(t.id) && t.kind !== 'note' && !t.done && !t.draft
        && query && completionKey(t.title) === query);
      if (!partial && d.trustedCompletion && !d.needsReview && candidates.length === 1) {
        result.done.push(setDone(state, candidates[0].id, true, now));
        continue;
      }
      // Если намерение или запись неоднозначны, сохраняем исходные слова,
      // но не закрываем ни одну существующую задачу.
      const text = String(d.segment || d.query || '').trim();
      if (!text) continue;
      const task = addTask(state, { kind: 'note', title: text, due: fallback, calendar: false,
        folder: null, preserveEmptyTime: true, draft: true, source: 'voice' }, now);
      result.added.push(task); result.drafts.push(task);
      continue;
    }
    if (d.type !== 'add') continue;
    const uncertain = Boolean(partial || d.draft || d.needsReview || Object.values(d.hints || {}).some(Boolean));
    const title = String(uncertain ? d.segment || d.title || '' : d.title || '').trim();
    if (!title) continue;
    const entryType = ['event', 'reminder'].includes(d.kind) ? d.kind : undefined;
    // Не теряем длинную сырую фразу, даже если тип ещё неизвестен.
    const note = d.kind === 'note' || (uncertain && d.via === 'raw') || (uncertain && title.length > 200);
    const task = addTask(state, {
      title, kind: note ? 'note' : 'task', entryType,
      due: isISO(d.due) ? d.due : fallback,
      time: isValidTime(d.time) ? d.time : null,
      object: d.object, volume: d.volume,
      folder: validFolder(d.folder) ? d.folder : null,
      calendar: uncertain ? false : typeof d.calendar === 'boolean' ? d.calendar : entryType ? true : null,
      source: 'voice', preserveEmptyTime: true, draft: uncertain,
    }, now);
    result.added.push(task);
    if (uncertain) result.drafts.push(task);
  }
  return result;
}

// Новые записи всегда имеют один тип и первоначальную дату. Старые
// данные остаются в прежнем формате, пока пользователь их не изменит.
export function applyUnifiedRecords(state, proposals, selectedDate, now=new Date(), {partial=false,source='voice'}={}) {
  const result={added:[],done:[],drafts:[]};
  const fallback=isISO(selectedDate)?selectedDate:toISO(now);
  const existing=new Set(state.tasks.map(t=>t.id));
  for(const d of proposals){
    if(d.type==='done'){
      const query=completionKey(d.query);
      const candidates=state.tasks.filter(t=>existing.has(t.id)&&!t.done&&!t.draft&&query&&completionKey(t.title)===query);
      if(!partial&&d.trustedCompletion&&!d.needsReview&&candidates.length===1){
        result.done.push(setDone(state,candidates[0].id,true,now));continue;
      }
      const task=addTask(state,{entryType:'record',title:String(d.segment||d.query||'Запись'),due:fallback,time:null,calendar:false,folder:null,draft:true,source},now);
      result.added.push(task);result.drafts.push(task);continue;
    }
    if(d.type!=='add')continue;
    const uncertain=Boolean(partial||d.needsReview);
    const task=addTask(state,{entryType:'record',title:String(d.title||'Запись'),due:isISO(d.due)?d.due:fallback,
      time:isValidTime(d.time)?d.time:null,folder:validFolder(d.folder)?d.folder:null,
      calendar:uncertain?false:typeof d.calendar==='boolean'?d.calendar:null,source,draft:uncertain},now);
    result.added.push(task);
    if(uncertain)result.drafts.push(task);
  }
  return result;
}

// ---------- резервная копия ----------
// Ключ API в копию НЕ входит: он лежит отдельно (SECRET_KEY).
export function exportBackup(state, now = new Date()) {
  return JSON.stringify({ app: 'odis', exportedAt: now.toISOString(), state }, null, 2);
}

// → {ok:true, state} | {ok:false, message}
export function importBackup(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return { ok: false, message: 'Файл не похож на копию ODIS (не JSON)' }; }
  const st = raw?.app === 'odis' ? raw.state : raw;
  if (!st || typeof st !== 'object' || !Array.isArray(st.tasks)) return { ok: false, message: 'В файле нет списка задач ODIS' };
  return { ok: true, state: migrate(st) };
}
