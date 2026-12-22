// Локальная сортировка: явная папка важнее словаря, при конфликте папку не назначаем.
import { extractDate, extractTime } from './rules.js';
export const FOLDERS = Object.freeze({ home: 'Дом', work: 'Работа', health: 'Здоровье', family: 'Близкие' });
export const validFolder = (value) => typeof value === 'string' && Object.hasOwn(FOLDERS, value);
const words = (value) => String(value || '').toLocaleLowerCase('ru').replaceAll('ё', 'е').match(/\p{L}+/gu) || [];
const hints = {
  home: /^(?:молок[оауе]|хлеб(?:а|ом|у)?|яйц[аое]|сметан\p{L}*|продукт\p{L}*|уборк\p{L}*|квартир\p{L}*|коммунал\p{L}*|посуд\p{L}*|дом[ауе]?)$/u,
  work: /^(?:смет(?:[ауеы]|ой|ами|ам)?|объект\p{L}*|заказчик\p{L}*|прораб\p{L}*|плитк\p{L}*|затирк\p{L}*|стяжк\p{L}*|грунтовк\p{L}*|штукатур\p{L}*|акт[ауеы]?)$/u,
  health: /^(?:врач\p{L}*|клиник\p{L}*|стоматолог\p{L}*|лекарств\p{L}*|анализ\p{L}*|аптек\p{L}*|таблет\p{L}*)$/u,
  family: /^(?:мам[аыуеой]{1,2}|пап[аыуеой]{1,2}|бабушк\p{L}*|дедушк\p{L}*|семь\p{L}*|жен[аыеу]|муж[ауе]?|близк\p{L}*)$/u,
};

export function inferFolder(title, object) {
  if (object) return 'work';
  const tokens = words(title);
  const candidates = Object.entries(hints).filter(([, pattern]) => tokens.some((w) => pattern.test(w)));
  return candidates.length === 1 ? candidates[0][0] : null;
}

const folderNames = {
  дом: 'home', дома: 'home', домашние: 'home', работа: 'work', работу: 'work', рабочее: 'work',
  здоровье: 'health', здоровья: 'health', близкие: 'family', близких: 'family', семья: 'family',
};
const folderName = (text) => {
  const key = words(text).join(' ');
  return Object.hasOwn(folderNames, key) ? folderNames[key] : null;
};
const knownNoteFolder = new RegExp(`^в\\s+папк[ау]\\s+[«"“]?(${Object.keys(folderNames).join('|')})(?!\\p{L})[»"”]?`, 'iu');
const folderMention = new RegExp(knownNoteFolder.source.slice(1), 'giu');
export const mentionedFolders = (text) => [...text.matchAll(folderMention)].map((match) => folderName(match[1]));
const destination = /(?:^|\s)в\s+папк[ау]\s+[«"“]?([^:«»"“”.!?]+)[»"”]?[.!?]*$/iu;
const noteCommand = /^(?:пожалуйста[, ]+)?(?:запиши|записать|добавь|добавить|создай|создать|сохрани|сохранить|сделай|сделать|поставь|поставить|запланируй|напомни)(?:\s+мне)?[\s,]+/iu;
const noteHead = /^(?:заметку|заметка)(?=\s|[,:—–-]|$)/iu;
const noteCalendar = /^(без\s+(?:(?:google|гугл)\s+)?календаря|только\s+в\s+odis|в\s+(?:(?:google|гугл)\s+)?календарь)(?!\p{L})/iu;
const action = 'куп(?:и|ить)|закажи|заказать|отправ(?:ь|ить)|позвон(?:и|ить)|запиши[ст]ь?ся|запишись|записаться|забер(?:и|ёшь)|забрать|оплати(?:ть)?|свер(?:ь|ить)|проверь|проверить|полож(?:и|ить)|отвези|отвезти|привези|привезти|зайди|зайти|заедь|заехать|сделай|сделать';
const workAction = 'улож(?:и|ить)|замер(?:ь|ить)|заштукатур(?:ь|ить)|загрунтуй|загрунтовать';
const startsAction = new RegExp(`^(?:${action}|${workAction})(?=\\s|$)`, 'iu');
const addJoin = new RegExp(`\\s+и\\s+(?=(?:${action}|${workAction})(?=\\s|$))`, 'iu');

export const actionPhrase = (text) => startsAction.test(text);
export const splitActions = (text) => text.split(addJoin);

export function takeFolder(text) {
  const match = text.match(destination);
  if (!match) return { text };
  const folder = folderName(match[1]);
  // Неизвестное название оставляем в самом тексте, чтобы пользователь не потерял его.
  if (!folder) return { text, folder: null };
  return { text: text.slice(0, match.index).trim(), folder };
}

function readNoteHeader(text, today, { due = null, time = null, name = null, calendar = null } = {}, withFolder = false) {
  let rest = text;
  while (rest) {
    const body = rest.replace(/^[\s,]+/u, '');
    const folder = withFolder && !name && body.match(knownNoteFolder);
    const route = withFolder && calendar === null && body.match(noteCalendar);
    if (folder || route) {
      if (folder) name = folder[1];
      else calendar = /^в\s/iu.test(route[1]);
      rest = body.slice((folder || route)[0].length).trimStart();
      continue;
    }
    const date = !due && extractDate(body, today, { leading: true });
    const clock = !time && extractTime(body, { leading: true });
    if (date?.due) { due = date.due; rest = date.rest; }
    else if (clock?.time) { time = clock.time; rest = clock.rest; }
    else break;
  }
  return { due, time, name, calendar, rest };
}

export function parseNote(text, today) {
  const before = readNoteHeader(text.trim(), today);
  const remaining = before.rest.replace(/^[\s,]+/u, '');
  const opening = readNoteHeader(remaining.replace(noteCommand, ''), today, before);
  const head = opening.rest.match(noteHead);
  if (!head) return null;

  let { rest, due, time, name, calendar } = readNoteHeader(opening.rest.slice(head[0].length), today, opening, true);
  if (!due && !/^\s*[:—–-]/u.test(rest)) {
    for (const match of rest.matchAll(/\s+(?=(?:на|к)\s+)/giu)) {
      const suffix = readNoteHeader(rest.slice(match.index), today, { time, name, calendar }, true);
      if (!suffix.due || !/^[\s.!?]*$/u.test(suffix.rest)) continue;
      rest = rest.slice(0, match.index);
      ({ due, time, name, calendar } = suffix);
      break;
    }
  }
  const unknownFolder = !name && rest.match(/^\s*в\s+папк[ау]\s+([«"“]?[^:]+):\s*/iu);
  const folder = name ? folderName(name) : null;
  const body = rest.replace(/^[\s,:—–-]+/u, '');
  const routed = folder ? { text: body, folder } : takeFolder(body);
  const title = unknownFolder ? `(Папка ${unknownFolder[1]}) ${rest.slice(unknownFolder[0].length)}`.trim()
    : routed.text || (due || time ? 'Заметка' : '');
  if (!title) return null;
  // Дата может прозвучать и внутри текста заметки. Сам текст сохраняем целиком.
  if (!due) {
    const clock = extractTime(title);
    due = extractDate(clock.rest, today).due;
    if (due) time ??= clock.time;
  }
  return { type: 'add', kind: 'note', title: title.charAt(0).toUpperCase() + title.slice(1),
    folder: unknownFolder ? null : routed.folder === undefined ? inferFolder(title) : routed.folder,
    due: due || (time ? today : null),
    time, calendar, via: 'rules' };
}
