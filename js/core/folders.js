// Локальная сортировка: явная папка важнее словаря, конфликт оставляем во «Входящих».
export const FOLDERS = Object.freeze({ inbox: 'Входящие', home: 'Дом', work: 'Работа', health: 'Здоровье', family: 'Близкие' });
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
  return candidates.length === 1 ? candidates[0][0] : 'inbox';
}

const folderNames = {
  дом: 'home', дома: 'home', домашние: 'home', работа: 'work', работу: 'work', рабочее: 'work',
  здоровье: 'health', здоровья: 'health', близкие: 'family', близких: 'family', семья: 'family', входящие: 'inbox',
};
const folderName = (text) => {
  const key = words(text).join(' ');
  return Object.hasOwn(folderNames, key) ? folderNames[key] : 'inbox';
};
const knownNoteFolder = new RegExp(`^в\\s+папк[ау]\\s+[«"“]?(${Object.keys(folderNames).join('|')})(?!\\p{L})[»"”]?[\\s,:—–-]*`, 'iu');
const destination = /(?:^|\s)в\s+папк[ау]\s+[«"“]?([^:«»"“”.!?]+)[»"”]?[.!?]*$/iu;
const noteHead = /^(?:(?:запиши|записать|добавь|добавить|создай|сохрани)\s+)?(?:заметку|заметка)(?=\s|[:—–-]|$)/iu;
const action = 'куп(?:и|ить)|закажи|заказать|отправ(?:ь|ить)|позвон(?:и|ить)|запиши[ст]ь?ся|запишись|записаться|забер(?:и|ёшь)|забрать|оплати(?:ть)?|свер(?:ь|ить)|проверь|проверить|полож(?:и|ить)|отвези|отвезти|привези|привезти|зайди|зайти|заедь|заехать|сделай|сделать';
const workAction = 'улож(?:и|ить)|замер(?:ь|ить)|заштукатур(?:ь|ить)|загрунтуй|загрунтовать';
const startsAction = new RegExp(`^(?:${action}|${workAction})(?=\\s|$)`, 'iu');
const addJoin = new RegExp(`\\s+и\\s+(?=(?:${action}|${workAction})(?=\\s|$))`, 'iu');

export const actionPhrase = (text) => startsAction.test(text);
export const splitActions = (text) => text.split(addJoin);
export const notePhrase = (text) => noteHead.test(text);

export function takeFolder(text) {
  const match = text.match(destination);
  if (!match) return { text, folder: null };
  const folder = folderName(match[1]);
  // Неизвестное название оставляем в самом тексте, чтобы пользователь не потерял его.
  if (folder === 'inbox' && words(match[1]).join(' ') !== 'входящие') return { text, folder };
  return { text: text.slice(0, match.index).trim(), folder };
}

export function parseNote(text) {
  if (!notePhrase(text)) return null;
  const rest = text.replace(noteHead, '').trim();
  const header = rest.match(knownNoteFolder) || rest.match(/^в\s+папк[ау]\s+([«"“]?[^:]+):\s*/iu);
  const name = header ? header[1] : null;
  const body = header ? rest.slice(header[0].length).trim() : rest.replace(/^[:—–-]\s*/u, '');
  const routed = name ? { text: body, folder: folderName(name) } : takeFolder(body);
  const unknown = name && routed.folder === 'inbox' && words(name).join(' ') !== 'входящие';
  const title = unknown && routed.text ? `(Папка ${name}) ${routed.text}` : routed.text;
  if (!title) return null;
  return { type: 'add', kind: 'note', title: title.charAt(0).toUpperCase() + title.slice(1), folder: routed.folder || inferFolder(title), via: 'rules' };
}
