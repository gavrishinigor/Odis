// Локальные правила разбора русской речи: мгновенно, бесплатно, офлайн.
// То, что правила не поняли, уходит в ИИ (если он включён).
import { addDays, fromISO, isISO, toISO, weekday, pad } from './dates.js';

// \b не работает с кириллицей, поэтому свои границы слов.
const B = '(?<![\\p{L}\\d])';
const E = '(?![\\p{L}\\d])';
const re = (src, flags = 'iu') => new RegExp(src, flags);

const MONTHS = { января: 0, февраля: 1, марта: 2, апреля: 3, мая: 4, июня: 5, июля: 6, августа: 7, сентября: 8, октября: 9, ноября: 10, декабря: 11 };
// Dictation commonly produces genitive ordinals rather than digits.
const ORDINAL = [
  '', 'первого', 'второго', 'третьего', 'четвертого', 'пятого', 'шестого', 'седьмого', 'восьмого', 'девятого',
  'десятого', 'одиннадцатого', 'двенадцатого', 'тринадцатого', 'четырнадцатого', 'пятнадцатого', 'шестнадцатого',
  'семнадцатого', 'восемнадцатого', 'девятнадцатого', 'двадцатого',
  ...['первого', 'второго', 'третьего', 'четвертого', 'пятого', 'шестого', 'седьмого', 'восьмого', 'девятого'].map(x => 'двадцать ' + x),
  'тридцатого', 'тридцать первого'
];
const ordinalForms = Object.fromEntries(ORDINAL.flatMap((word, day) => word ? [[word, day], [word.replace(/третьего$/u, 'третье').replace(/ого$/u, 'ое'), day]] : []));
const ORDINAL_DAY = Object.keys(ordinalForms).sort((a, b) => b.length - a.length).join('|');
const dayNumber = word => /^\d+$/u.test(word) ? Number(word) : ordinalForms[word.toLowerCase()];
const WD_STEMS = [['воскресень', 0], ['понедельник', 1], ['вторник', 2], ['сред', 3], ['четверг', 4], ['пятниц', 5], ['суббот', 6]];

export function normalize(text) {
  let s = String(text || '').replace(/ё/gi, (m) => (m === 'Ё' ? 'Е' : 'е')).replace(/[ \t]+/g, ' ').trim();
  // ВСЁ ЗАГЛАВНЫМИ (включённый Caps Lock / крик диктовки) → строчными
  if (/\p{Lu}{4}/u.test(s) && !/\p{Ll}/u.test(s)) s = s.toLowerCase();
  return s;
}

function cut(s, match, leading = false) {
  if (leading) return s.slice(match[0].length).trimStart();
  return (s.slice(0, match.index) + ' ' + s.slice(match.index + match[0].length)).replace(/\s+/g, ' ').trim();
}

// ---------- время ----------
const CLOCK_WORDS = { час: 1, один: 1, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19, двадцать: 20, "двадцать один": 21, "двадцать два": 22, "двадцать три": 23 };
const CLOCK_HOUR = `(?:\\d{1,2}|${Object.keys(CLOCK_WORDS).sort((a,b) => b.length-a.length).join('|')})`;
const clockHour = (word) => CLOCK_WORDS[word.toLowerCase()] ?? Number(word);
const smallCount = '(?:[0-9]{1,3}|один|одну|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять)';
const count = (word) => ({ одну: 1, две: 2 }[word.toLowerCase()] ?? clockHour(word));
export function extractTime(s, { leading = false } = {}) {
  const start = leading ? '^' : B;
  let m = s.match(re(`${start}(?:в|к|до|около)\\s+(\\d{1,2})[:.](\\d{2})${E}(?!\\.\\d)`));
  if (m) {
    const h = +m[1], min = +m[2];
    if (h <= 23 && min <= 59) return { time: `${pad(h)}:${pad(min)}`, rest: cut(s, m, leading) };
  }
  m = s.match(re(`${start}(?:в|к)\\s+(${CLOCK_HOUR})\\s*(?:час(?:а|ов)?\\s*)?(утра|дня|вечера|ночи)${E}`));
  if (m) {
    let h = clockHour(m[1]);
    const part = m[2].toLowerCase();
    if (h >= 1 && h <= 12) {
      if (part === 'утра') h = h === 12 ? 0 : h;
      else if (part === 'дня') h = h < 12 ? h + 12 : h;
      else if (part === 'вечера') h = h < 12 ? h + 12 : h;
      else if (part === 'ночи') h = h === 12 ? 0 : h >= 10 ? h + 12 : h;
      return { time: `${pad(h)}:00`, rest: cut(s, m, leading) };
    }
  }
  m = s.match(re(`${start}(?:в|к)\\s+(${CLOCK_HOUR})\\s+час(?:а|ов)?${E}`));
  if (m && clockHour(m[1]) <= 23) return { time: `${pad(clockHour(m[1]))}:00`, rest: cut(s, m, leading) };
  // Браузер часто диктует «в 10» без слова «часов». Не путать с датой,
  // площадью или количеством (например «до 10 килограммов»).
  {
    m = s.match(re(`${start}(?:в|к)\\s+(${CLOCK_HOUR})${E}(?![.:,]\\d)(?!\\s+(?:(?:${Object.keys(MONTHS).join('|')})|кг|килограмм\\p{L}*|метр\\p{L}*|квадрат\\p{L}*|м[²2]?|часов\\s+работы|человек\\p{L}*|этаж\\p{L}*|раз\\p{L}*|рубл\\p{L}*|рук\\p{L}*|дн\\p{L}*|недел\\p{L}*)${E})`));
    if (m && clockHour(m[1]) <= 23) return { time: `${pad(clockHour(m[1]))}:00`, rest: cut(s, m, leading) };
  }
  // «утром / днём / вечером» без часа: из названия убираем, время не выдумываем
  if (leading) {
    m = s.match(re(`^(?:в|к)\\s+(${CLOCK_HOUR})(?=\\s*[:,;—–]|\\s*$)`));
    if (m && clockHour(m[1]) <= 23) return { time: `${pad(clockHour(m[1]))}:00`, rest: cut(s, m, leading) };
    return { time: null, rest: s };
  }
  m = s.match(re(`${start}(?:с\\s+)?(?:утром|днем|вечером|ночью|с\\s+утра)${E}`));
  if (m) return { time: null, rest: cut(s, m, leading) };
  return { time: null, rest: s };
}

// ---------- дата ----------
export function extractDate(s, today, { leading = false } = {}) {
  const start = leading ? '^' : B;
  const pre = '(?:(?:на|к|до|в|во)\\s+)?';
  let m;
  if ((m = s.match(re(`${start}${pre}(\\d{4}-\\d{2}-\\d{2})${E}`))) && isISO(m[1])) {
    return { due: m[1], rest: cut(s, m, leading) };
  }
  // Дата в привычном русском формате: 01.01.2027, 1/1/27.
  if ((m = s.match(re(`${start}${pre}(\\d{1,2})[./](\\d{1,2})[./](\\d{4}|\\d{2})${E}`)))) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const due = `${year}-${pad(+m[2])}-${pad(+m[1])}`;
    if (isISO(due)) return { due, rest: cut(s, m, leading) };
  }
  if ((m = s.match(re(`${start}${pre}послезавтра${E}`)))) return { due: addDays(today, 2), rest: cut(s, m, leading) };
  if ((m = s.match(re(`${start}${pre}завтра(?:шн(?:ий|юю|его))?${E}`)))) return { due: addDays(today, 1), rest: cut(s, m, leading) };
  if ((m = s.match(re(`${start}${pre}сегодня(?:шн(?:ий|юю|его))?${E}`)))) return { due: today, rest: cut(s, m, leading) };
  if ((m = s.match(re(`${start}через\\s+(${smallCount})\\s+(?:дн(?:я|ей)|день)${E}`)))) return { due: addDays(today, count(m[1])), rest: cut(s, m, leading) };
  if ((m = s.match(re(`${start}через\\s+(${smallCount})\\s+недел(?:ю|и|ь)${E}`)))) return { due: addDays(today, 7 * count(m[1])), rest: cut(s, m, leading) };
  if ((m = s.match(re(`${start}через\\s+неделю${E}`)))) return { due: addDays(today, 7), rest: cut(s, m, leading) };

  const months = Object.keys(MONTHS).join('|');
  if ((m = s.match(re(`${start}${pre}(\\d{1,2}|${ORDINAL_DAY})\\s+(${months})${E}(?:\\s+(\\d{4})${E}(?:\\s+года${E})?)?`)))) {
    const day = dayNumber(m[1]), mon = MONTHS[m[2].toLowerCase()];
    const t = fromISO(today);
    const y = m[3] ? Number(m[3]) : t.getFullYear();
    let cand = new Date(y, mon, day);
    if (cand.getMonth() === mon && cand.getDate() === day) {
      if (!m[3] && toISO(cand) < today) cand = new Date(y + 1, mon, day);
      return { due: toISO(cand), rest: cut(s, m, leading) };
    }
  }

  const wdRe = re(`${start}${pre}(?:(?:ближайш(?:ий|ую|ее)|следующ(?:ий|ую|ее))\\s+)?(понедельник[ау]?|вторник[ау]?|сред[уаые]|четверг[ау]?|пятниц[уаые]|суббот[уаые]|воскресень[еяю])${E}`);
  if ((m = s.match(wdRe))) {
    const word = m[1].toLowerCase();
    const target = WD_STEMS.find(([stem]) => word.startsWith(stem))[1];
    let delta = (target - weekday(today) + 7) % 7;
    if (delta === 0) delta = 7;
    return { due: addDays(today, delta), rest: cut(s, m, leading) };
  }
  return { due: null, rest: s };
}

// ---------- объект ----------
// Название объекта: первое слово любое, дальше — слова с заглавной буквы, номера («5», «12а», «5/2»)
// и служебные слова адреса. Глагол со строчной («забрать») название обрывает.
const OBJ_STOP = new Set(['насчет', 'про', 'чтобы', 'и', 'потом', 'где', 'там', 'что', 'надо', 'нужно', 'а', 'но']);
const OBJ_GLUE = new Set(['дом', 'д', 'улица', 'ул', 'кв', 'квартира', 'корпус', 'корп', 'стр', 'строение', 'офис', 'на', 'у']);
const isName = (t) => /^[\p{Lu}\d]/u.test(t);
export function extractObject(s) {
  const m = s.match(re(`${B}(?:(?:по|на|для|у|к|до|в|с)\\s+)?объект(?:е|у|а|ом)?\\s+([^,.;]+)`));
  if (!m) return { object: null, rest: s };
  const tokens = m[1].trim().split(/\s+/);
  const taken = [];
  for (const t of tokens) {
    const low = t.toLowerCase().replace(/\.$/, '');
    if (OBJ_STOP.has(low) || taken.length >= 4) break;
    if (taken.length && !isName(t) && !OBJ_GLUE.has(low)) break;
    taken.push(t);
  }
  while (taken.length && OBJ_GLUE.has(taken[taken.length - 1].toLowerCase().replace(/\.$/, '')) && taken.length > 1) taken.pop();
  if (!taken.length) return { object: null, rest: s };
  const full = m[0].slice(0, m[0].length - m[1].length) + m[1].trim().split(/\s+/).slice(0, taken.length).join(' ');
  const idx = m.index;
  const rest = (s.slice(0, idx) + ' ' + s.slice(idx + full.length)).replace(/\s+/g, ' ').trim();
  return { object: taken.join(' '), rest };
}

const ONES = ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять',
  'десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать',
  'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
const SMALL_NUMBER = `(?:(?:${TENS.join('|')})(?:\\s+(?:${ONES.slice(1, 10).join('|')}))?|${ONES.join('|')})`;
const SPOKEN_NUMBER = `(?:(?:${HUNDREDS.join('|')})(?:\\s+${SMALL_NUMBER})?|${SMALL_NUMBER})`;

function numberText(value) {
  if (/^\d/u.test(value)) return value.replace('.', ',');
  const total = value.toLowerCase().split(/\s+/).reduce((sum, word) => {
    if (HUNDREDS.includes(word)) return sum + (HUNDREDS.indexOf(word) + 1) * 100;
    if (TENS.includes(word)) return sum + (TENS.indexOf(word) + 2) * 10;
    return sum + ONES.indexOf(word);
  }, 0);
  return String(total);
}

function extractArea(s) {
  const m = s.match(re(`${B}(\\d+(?:[,.]\\d+)?|${SPOKEN_NUMBER})[ \\t]*(?:м[²2]|кв\\.?\\s*м\\.?|квадратн(?:ый|ых|ого|ые)\\s+метр(?:а|ов)?|квадрат(?:а|ов)?)${E}`));
  return m ? { volume: `${numberText(m[1])} м²`, rest: cut(s, m) } : { volume: null, rest: s };
}

const WORK_LOCATION = re(`${B}(?:плитк\\p{L}*|затирк\\p{L}*|стяжк\\p{L}*|грунтовк\\p{L}*|смет\\p{L}*|замер\\p{L}*|штукатур\\p{L}*)${E}`);
const ADDRESS_NAME = '[\\p{L}][\\p{L}-]+';
const ADDRESS_NUMBER = `(?:\\d+[а-яa-z]?(?:[/\\-]\\d+[а-яa-z]?)?|${SPOKEN_NUMBER})`;
const ADDRESS_END = `[, ]+(?:д(?:ом)?\\.?\\s+)?(${ADDRESS_NUMBER})(?=[\\s,.;]|$)(?:\\s*[, ]\\s*((?:корпус|корп\\.?|строение|стр\\.?|квартира|кв\\.?)\\s*\\d+[а-яa-z]?))?(?=[\\s,.;]|$)`;
const MARKED_ADDRESS = re(`${B}(?:(?:на|по)\\s+адрес(?:у|е)?\\s*[:–—-]?\\s*|(?:на|по)\\s+)?(?:улиц[аеуы]|ул\\.|проспект[ае]?|пр-т|переул(?:ок|ке)|пер\\.|шоссе)\\s+(${ADDRESS_NAME}(?:\\s+${ADDRESS_NAME}){0,2}?)${ADDRESS_END}`);
const EXPLICIT_ADDRESS = re(`${B}(?:(?:на|по)\\s+)?адрес(?:у|е)?\\s*[:–—-]?\\s*(${ADDRESS_NAME}(?:\\s+${ADDRESS_NAME}){0,2}?)${ADDRESS_END}`);
const WORK_ADDRESS = re(`${B}(?:на|по)\\s+(${ADDRESS_NAME})${ADDRESS_END}[\\s,.;]*$`);
const NON_ADDRESS = /^(?:объект\p{L}*|этаж\p{L}*|высот\p{L}*|глубин\p{L}*|площади|сумму|метр\p{L}*|раз|час\p{L}*|минут\p{L}*|процент\p{L}*|\p{L}{1,2})$/iu;

function extractAddress(s) {
  const m = s.match(MARKED_ADDRESS) || s.match(EXPLICIT_ADDRESS) || (WORK_LOCATION.test(s) && s.match(WORK_ADDRESS));
  if (!m || NON_ADDRESS.test(m[1])) return extractObject(s);
  const number = /^\d/u.test(m[2]) ? m[2] : numberText(m[2]);
  return { object: `${capitalize(m[1])}, ${number}${m[3] ? ', ' + m[3] : ''}`, rest: cut(s, m) };
}

const CALENDAR_ROUTE = re(`${B}(?:(без\\s+(?:(?:google|гугл)\\s+)?календаря|не\\s+в\\s+(?:(?:google|гугл)\\s+)?календарь|только\\s+в\\s+odis)|в\\s+(?:(?:google|гугл)\\s+)?календарь)${E}`, 'giu');
export const calendarRoutes = (text) => [...text.matchAll(CALENDAR_ROUTE)].map((match) => !match[1]);
const EVENT = re(`${B}(?:встреч[ауе]|созвон|совещание|событие|прием\\s+у\\s+врача)${E}`);
const REMINDER = re(`${B}(?:напомни(?:ть)?|напоминание)${E}`);

// ---------- команды ----------
const ADD_TRIGGER = re(
  '^(?:пожалуйста[, ]*)?(?:' +
    `(?:добавь|создай|запиши|поставь|внеси|занеси|запланируй|назначь)${E}\\s*(?:мне\\s+)?(?:новую\\s+)?(?:(?:задачу|задачи|дело|напоминание|событие)${E})?\\s*[:,\\-–—]?\\s*` +
    '|' +
    `напомни(?:ть)?${E}\\s*(?:мне\\s+)?(?:про\\s+|о\\s+|об\\s+)?` +
    '|' +
    `(?:мне\\s+)?(?:надо|нужно|необходимо|не\\s+забыть|не\\s+забудь)${E}\\s*[:,\\-–—]?\\s*` +
    '|' +
    `(?:задача|дело|напоминание|событие)${E}\\s*[:,\\-–—]?\\s*` +
    ')',
);

const DONE_PREFIX = re(
  `^(?:(?:отметь|отметить)\\s+(?:галочку\\s+)?(?:у\\s+|на\\s+)?|поставь\\s+галочку\\s+(?:у\\s+|на\\s+)?|(?:выполнен\\p{L}*|сделан\\p{L}*|готов[оаы]?|закрой|закрыть|сделал[аи]?|выполнил[аи]?|завершил[аи]?)${E}\\s*)[:,\\-–—]?\\s*(.+)$`,
);
const DONE_SUFFIX = re(
  `^(.+?)\\s+(?:сделано|сделан[аы]?|готово|выполнено|выполнен[аы]?|закрыт[оаы]?|сделал[аи]?|выполнил[аи]?)${E}[.!]?$`,
);
const DONE_MARK = re(`^отметь\\s+(.+?)\\s+(?:как\\s+)?(?:выполненн\\p{L}*|сделанн\\p{L}*)${E}[.!]?$`);

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function cleanTitle(s) {
  return capitalize(
    s
      .replace(/^[\s,.;:\-–—]+|[\s,.;:\-–—]+$/g, '')
      .replace(re(`^(?:что|чтобы)${E}\\s*`), '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

// parse(text, today) → {type:'add'|'done'|'unknown', ...}
export function parse(text, today, { assumeTask = false } = {}) {
  let s = normalize(text);
  if (!s) return { type: 'unknown', text: '' };
  s = s.replace(/[.!?]+$/, '').trim();

  // 1) «готово / сделано …»
  let m = s.match(DONE_MARK) || s.match(DONE_PREFIX) || s.match(DONE_SUFFIX);
  if (m) {
    const query = cleanTitle(m[1]);
    if (query) return { type: 'done', query };
  }

  // 2) добавление
  const trig = s.match(ADD_TRIGGER);
  let body = trig ? s.slice(trig[0].length) : s;
  const routes = [...body.matchAll(CALENDAR_ROUTE)];
  if (routes.length) body = body.replace(CALENDAR_ROUTE, ' ').trim();
  if (WORK_LOCATION.test(body)) body = body.replace(/(?:^|[,\s])например[,\s]+/giu, ' ');
  const t = extractTime(body);
  const d = extractDate(t.rest, today);
  const area = extractArea(d.rest);
  const o = extractAddress(area.rest);
  // «завтра вечером надо …»: команда может стоять после даты/времени
  let rest = o.rest;
  const late = trig ? null : rest.match(ADD_TRIGGER);
  if (late) rest = rest.slice(late[0].length);
  if (area.volume) rest = rest.replace(/^(уложить|уложи|положить|положи|укладывать)\s+плитки(?!\p{L})/iu, '$1 плитку');
  const title = cleanTitle(rest.replace(/^встречу(?=\s|$)/iu, 'встреча'));
  const event = EVENT.test(trig?.[0] || late?.[0] || '') || /^\s*[,.:—–-]*\s*(?:встреч[ау]|созвон|совещание|событие|прием\s+у\s+врача)(?!\p{L})/iu.test(rest);
  const hasHint = assumeTask || event || Boolean(trig || late || routes.length || (area.volume && WORK_LOCATION.test(body))) || d.due !== null || t.time !== null;
  if (!hasHint || !title) return { type: 'unknown', text: s };
  const reminder = REMINDER.test(trig?.[0] || late?.[0] || '');
  return { type: 'add', title, due: d.due || today, time: t.time, object: o.object,
    ...(area.volume ? { volume: area.volume } : {}),
    ...(reminder ? { entryType: 'reminder' } : event ? { entryType: 'event' } : {}),
    ...(routes.length || reminder || event ? { calendar: !routes.some((route) => route[1]) } : {}), via: 'rules' };
}

// Разбить длинную диктовку на фразы: по знакам препинания, переводам строк
// и по словам-связкам («потом», «ещё», «а также», «и надо …»), если пунктуации нет.
const TRIGGER_WORDS = '(?:надо|нужно|необходимо|напомни|добавь|запиши|создай|не\\s+забыть|не\\s+забудь)';
const JOINERS = re(`\\s+(?:(?:и|а)\\s+)?(?:потом|затем|ещ[её]|а\\s+также|также|плюс)${E}\\s*|\\s+(?:и|а)\\s+(?=${TRIGGER_WORDS}${E})|\\s+(?=${TRIGGER_WORDS}${E})`, 'giu');

const SENTENCE_BREAK = re(`(?<=[.!?;])(?<!${B}(?:ул|пер|просп|кв|корп|стр|д|кв\\.\\sм)\\.)[ \\t]+|\\n+`);

export function splitUtterance(text) {
  return String(text || '')
    .split(SENTENCE_BREAK)
    .map((p) => p.trim())
    .filter(Boolean);
}

// → [{text, assumeTask}] — куски одной фразы, разрезанной по связкам, считаются задачами,
// если в фразе была команда добавления («надо», «добавь», «напомни»…).
export function splitDictation(text) {
  const out = [];
  for (const sentence of splitUtterance(text)) {
    const norm = normalize(sentence);
    const pieces = norm.split(JOINERS).map((p) => p && p.trim()).filter((p) => p && /[\p{L}\d]/u.test(p));
    if (pieces.length <= 1) { out.push({ text: sentence, assumeTask: false }); continue; }
    const hadTrigger = ADD_TRIGGER.test(pieces[0]) || pieces.some((p, i) => i > 0 && re(`^${TRIGGER_WORDS}${E}`).test(p)) || re(`${B}${TRIGGER_WORDS}${E}`).test(norm);
    // кусок только из даты/времени («завтра вечером») приклеиваем к следующему
    const merged = [];
    for (let i = 0; i < pieces.length; i++) {
      const withoutRoute = pieces[i].replace(CALENDAR_ROUTE, '');
      const onlyContext = !extractDate(extractTime(withoutRoute).rest, '2000-01-01').rest.replace(/[^\p{L}\d]/gu, '');
      if (onlyContext && i < pieces.length - 1) pieces[i + 1] = `${pieces[i]} ${pieces[i + 1]}`;
      else merged.push(pieces[i]);
    }
    if (merged.length <= 1) { out.push({ text: merged[0] || sentence, assumeTask: false }); continue; }
    merged.forEach((p, i) => out.push({ text: p, assumeTask: hadTrigger && i > 0 }));
  }
  return out;
}

// ---------- поиск задачи по словам ----------
const stems = (s) =>
  normalize(s)
    .toLowerCase()
    .split(/[^\p{L}\d]+/u)
    .filter((w) => w.length >= 3)
    .map((w) => w.slice(0, 5));

// Возвращает {task} | {ambiguous:true} | {task:null}
export function findTask(query, tasks) {
  const q = stems(query);
  if (!q.length) return { task: null };
  let best = [];
  let bestScore = 0;
  for (const task of tasks) {
    const ts = new Set(stems(task.title + ' ' + (task.object || '')));
    const hit = q.filter((w) => ts.has(w)).length;
    const score = hit / q.length;
    if (score > bestScore) { bestScore = score; best = [task]; }
    else if (score === bestScore && score > 0) best.push(task);
  }
  if (bestScore < 0.6 || !best.length) return { task: null };
  if (best.length > 1) return { task: null, ambiguous: true, candidates: best };
  return { task: best[0] };
}
