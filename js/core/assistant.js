// Оркестратор: фраза → правила → (если не поняли) ИИ → команды. Без ИИ/сети — «черновик» с сырым текстом.
import { calendarRoutes, extractDate, extractTime, normalize, parse, splitDictation } from './rules.js';
import { addDays, fromISO, isISO, pad, toISO } from './dates.js';
import { askBrain, brainReady } from './brain.js';
import { actionPhrase, inferFolder, mentionedFolders, parseNote, splitActions, takeFolder } from './folders.js';

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// → {commands, usedBrain, brainError}
export async function interpret({ text, today, settings, secrets, fetchImpl }) {
  const commands = [];
  const unknown = [];
  const phrase = String(text || '').trim();
  const wholeNote = parseNote(phrase, today);
  if (wholeNote) return { commands: [wholeNote], usedBrain: false, brainError: null };
  const pieces = splitDictation(phrase);
  for (const piece of pieces) {
    const note = parseNote(piece.text, today);
    if (note) { commands.push(note); continue; }
    for (const part of splitActions(piece.text)) {
      const { text: body, folder } = takeFolder(part);
      const r = parse(body, today, { assumeTask: piece.assumeTask || actionPhrase(body) || body !== part });
      if (r.type === 'unknown') { if (r.text) unknown.push(part.trim()); }
      else if (r.type === 'add') commands.push({ ...r, folder: folder === undefined ? inferFolder(r.title, r.object) : folder });
      else commands.push(r);
    }
  }
  let usedBrain = false;
  let brainError = null;
  if (unknown.length) {
    if (brainReady(settings, secrets).ok) {
      const r = await askBrain({ settings, secrets, text: unknown.join('\n'), today, fetchImpl });
      if (r.ok) {
        usedBrain = true;
        for (const c of r.commands) commands.push(c.type === 'add' ? { ...c, due: c.due || today, folder: c.folder === undefined ? inferFolder(c.title, c.object) : c.folder } : c);
      } else {
        brainError = r;
      }
    }
    if (!usedBrain) {
      // Запасной путь: сохраняем как есть, Игорь поправит в карточке.
      for (const u of unknown) commands.push({ type: 'add', title: cap(u).slice(0, 200), due: today, time: null, object: null, folder: null, draft: true, via: 'raw' });
    }
  }
  return { commands, usedBrain, brainError };
}

function extractedValues(text, extract, field) {
  const values = new Set();
  while (text) {
    const result = extract(text);
    if (result[field]) values.add(result[field]);
    if (result.rest === text) break;
    text = result.rest;
  }
  return [...values];
}

// Разбор диктовки готовит предложения и не меняет хранилище.
export async function prepareVoiceDrafts({ text, today, selectedDate, settings, secrets, fetchImpl }) {
  const fallbackDate = isISO(selectedDate) ? selectedDate : today;
  const phrase = normalize(text);
  if (!phrase) return [];
  const wholeNote = parseNote(phrase, today);
  const parts = wholeNote ? [phrase] : splitDictation(phrase).flatMap((piece) => splitActions(piece.text));
  const sharedDate = parts.length > 1 ? extractDate(parts[0], today, { leading: true }).due : null;
  const drafts = [];
  for (const part of parts) {
    const dates = extractedValues(part, (s) => extractDate(s, today), 'due');
    const times = extractedValues(part, extractTime, 'time');
    const folders = [...new Set(mentionedFolders(part))];
    const routes = [...new Set(calendarRoutes(part))];
    const alternatives = /(?:^|\s)(?:или|либо)(?=\s|$)/iu.test(part);
    const hints = {
      due: dates.length > 1,
      time: times.length > 1,
      folder: folders.length > 1 || (!folders.length && /в\s+папк[ау]\s+/iu.test(part)),
      calendar: routes.length > 1,
    };
    const unresolvedAlternative = alternatives && !Object.values(hints).some(Boolean);
    const local = wholeNote || parseNote(part, today);
    const { text: body, folder } = takeFolder(part);
    const parsed = local || parse(body, today, { assumeTask: parts.length > 1 || actionPhrase(body) || body !== part });
    const commands = parsed.type === 'unknown'
      ? (await interpret({ text: part, today, settings, secrets, fetchImpl })).commands
      : [parsed];
    for (const command of commands) {
      if (command.type === 'done') {
        drafts.push({ ...command, segment: part, hints: {}, needsReview: alternatives, trustedCompletion: parsed.type === 'done' });
        continue;
      }
      if (command.type !== 'add') continue;
      drafts.push({
        ...command,
        segment: part,
        kind: command.kind === 'note' ? 'note' : command.entryType || 'task',
        title: unresolvedAlternative || Object.values(hints).some(Boolean) ? part : command.title,
        due: hints.due ? '' : dates[0] || sharedDate || (command.via === 'ai' && command.due !== today ? command.due : null) || fallbackDate,
        time: hints.time ? '' : command.time,
        folder: hints.folder ? '' : folders[0] || command.folder || folder || inferFolder(command.title, command.object),
        calendar: hints.calendar ? '' : routes[0] ?? command.calendar ?? null,
        hints,
        needsReview: unresolvedAlternative || Boolean(command.draft),
        needsTitleReview: unresolvedAlternative,
      });
    }
  }
  return drafts;
}


// Единая запись календаря: в первую очередь извлекаем явно продиктованные
// дату и время. Не классифицируем текст как задачу/встречу/заметку и не
// заставляем пользователя подтверждать или исправлять распознавание.
const recordWords = {
  ноль:0, один:1, одна:1, два:2, две:2, три:3, четыре:4, пять:5, шесть:6, семь:7,
  восемь:8, девять:9, десять:10, одиннадцать:11, двенадцать:12, тринадцать:13,
  четырнадцать:14, пятнадцать:15, шестнадцать:16, семнадцать:17, восемнадцать:18,
  девятнадцать:19, двадцать:20, тридцать:30, сорок:40, пятьдесят:50, час:1,
};
const hourWords = Object.keys(recordWords).filter(w => recordWords[w] <= 23).sort((a,b)=>b.length-a.length).join('|');
const minuteWords = '(?:ноль\\s+(?:ноль|один|два|три|четыре|пять|шесть|семь|восемь|девять)|(?:двадцать|тридцать|сорок|пятьдесят)(?:\\s+(?:один|два|три|четыре|пять|шесть|семь|восемь|девять))?|'+hourWords+'|\\d{1,2})';
const recordHour = '(?:двадцать\\s+(?:один|два|две|три)(?!\\p{L})|двадцать(?!\\s+(?:один|два|две|три)(?!\\p{L}))|'+hourWords.split('|').filter(w=>w!=='двадцать').join('|')+'|\\d{1,2})';
const boundary = '(?<![\\p{L}\\d])';
const endWord = '(?![\\p{L}\\d])';
const recNumber = value => /^\d+$/u.test(value) ? Number(value) : value.toLowerCase().split(/\s+/u).reduce((n,w)=>n+(recordWords[w] ?? 0),0);
const removePart = (text, match) => (text.slice(0, match.index)+' '+text.slice(match.index+match[0].length)).replace(/\s+/g,' ').trim();
function clockResult(s, match, hour, minute=0, part='') {
  const leadingPart=s.slice(0,match.index).match(/(?<![\p{L}\d])(утром|днем|вечером|ночью)[\s,;]+$/iu);
  if(leadingPart){
    if(!part)part=({утром:'утра',днем:'дня',вечером:'вечера',ночью:'ночи'})[leadingPart[1].toLowerCase()];
    match={...match,0:leadingPart[0]+match[0],index:leadingPart.index};
  }
  if (part && hour >= 1 && hour <= 12) {
    if (part==='утра') hour=hour===12?0:hour;
    else if (part==='вечера' || part==='дня') hour=hour<12?hour+12:hour;
    else if (part==='ночи') hour=hour===12?0:hour>=10?hour+12:hour;
  }
  return hour>=0&&hour<=23&&minute>=0&&minute<=59
    ? { time:pad(hour)+':'+pad(minute), rest:removePart(s,match) } : null;
}

// Speech models sometimes emit fused prepositions or nominative ordinal dates.
const nominativeOrdinals=['','первый','второй','третий','четвертый','пятый','шестой','седьмой','восьмой','девятый','десятый','одиннадцатый','двенадцатый','тринадцатый','четырнадцатый','пятнадцатый','шестнадцатый','семнадцатый','восемнадцатый','девятнадцатый','двадцатый','двадцать первый','двадцать второй','двадцать третий','двадцать четвертый','двадцать пятый','двадцать шестой','двадцать седьмой','двадцать восьмой','двадцать девятый','тридцатый','тридцать первый'];
const ordinalMap=new Map(nominativeOrdinals.map((v,i)=>[v,i]).filter(([v])=>v));
const ordinalBeforeMonth=new RegExp('(?<![\\p{L}\\d])('+[...ordinalMap.keys()].sort((a,b)=>b.length-a.length).join('|')+')(?=\\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?!\\p{L}))','giu');
const normalizeScheduleSpeech=s=>s.replace(/(?<![\p{L}\d])на(послезавтра|завтра|сегодня)(?![\p{L}\d])/giu,'на $1').replace(ordinalBeforeMonth,m=>String(ordinalMap.get(m.toLowerCase())));
function recordDate(s,today,selectedDate) {
  let m;
  // Числовую дату с дефисом в окончании («1-го января») Safari может
  // записать буквально, а дату со слэшами или пробелами — по-разному.
  const cleaned=normalizeScheduleSpeech(s).replace(/(\d{1,2})[-–](?:го|е)(?=\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря))/giu,'$1');
  if ((m=cleaned.match(/(?<![\p{L}\d])(?:(?:на|к|в)\s+)?(\d{1,2})\s+(\d{1,2})\s+(20\d{2})(?!\d)/u))) {
    const due=m[3]+'-'+pad(+m[2])+'-'+pad(+m[1]);
    if (isISO(due)) return {due,rest:removePart(cleaned,m)};
  }
  if ((m=cleaned.match(/(?<![\p{L}\d])(?:(?:на|к|в)\s+)?(позавчера|вчера)(?![\p{L}\d])/iu))) return {due:addDays(today,m[1].toLowerCase()==='позавчера'?-2:-1),rest:removePart(cleaned,m)};
  const normal=extractDate(cleaned,today);
  if(normal.due) return normal;
  // «На 15 число»: используем месяц открытого календаря, не выдумываем год.
  if ((m=cleaned.match(/(?<![\p{L}\d])(?:(?:на|к)\s+)?(\d{1,2})\s+числ(?:о|а)(?![\p{L}\d])/iu))) {
    const date=fromISO(selectedDate);date.setDate(+m[1]);
    if(date.getDate()===+m[1]&&date.getMonth()===fromISO(selectedDate).getMonth())return {due:toISO(date),rest:removePart(cleaned,m)};
  }
  // Short date 01.01 (when explicitly introduced as a date). A colon is
  // always time; an earlier verbal/absolute date takes priority over this.
  if ((m=cleaned.match(/(?<![\p{L}\d])(?:на|к)\s+(\d{1,2})[./](\d{1,2})(?![./\d])/iu))) {
    const d=fromISO(today), day=+m[1], month=+m[2]-1;
    let cand=new Date(d.getFullYear(),month,day);
    if(cand.getDate()===day&&cand.getMonth()===month){
      if(toISO(cand)<today)cand=new Date(d.getFullYear()+1,month,day);
      if(cand.getMonth()===month&&cand.getDate()===day)return {due:toISO(cand),rest:removePart(cleaned,m)};
    }
  }
  return {due:null,rest:s};
}

function recordTime(s, scheduled=false) {
  let m, info;
  // 12:00 / 12.00 / 12:30; even without «в» or «на».
  m=s.match(/(?<![\p{L}\d])(?:(?:в|на|к|до|около)\s+)?(\d{1,2})\s*[:.]\s*(\d{1,2})(?![\p{L}\d]|\s*[./]\d)(?:\s+(утра|дня|вечера|ночи)(?!\p{L}))?/iu);
  if(m&&(info=clockResult(s,m,+m[1],+m[2],m[3]?.toLowerCase())))return info;
  // Compact clock on a dated record: 2145, 21 45, «двадцать один
  // сорок пять». The time can be at the end, not necessarily after «в».
  // A bare four-digit identifier in an undated title remains content.
  const compact=s.match(/(?<![\p{L}\d])(?:в|на|к|до)\s+([01]\d|2[0-3])([0-5]\d)(?![\p{L}\d])/iu);
  if(compact&&(info=clockResult(s,compact,+compact[1],+compact[2])))return info;
  if(scheduled||/^(?:заметка|задача|запись|запиши|напомни)(?!\p{L})/iu.test(s)){
    const atEnd='(?=[\\s,.!?;—–-]*$)';
    m=s.match(new RegExp(boundary+'([01]\\d|2[0-3])([0-5]\\d)'+atEnd,'iu'));
    if(m&&!/(?:модель|номер|код|артикул|заказ|дом|квартира|год)\s*$/iu.test(s.slice(0,m.index))&&(info=clockResult(s,m,+m[1],+m[2])))return info;
    m=s.match(new RegExp(boundary+'(?:(?:в|на|к|до|около)\\s+)?('+recordHour+')\\s+(?:час(?:а|ов)?\\s+)?('+minuteWords+')'+endWord+'(?:\\s+минут(?:у|ы)?)?(?:\\s+(утра|дня|вечера|ночи)'+endWord+')?'+atEnd,'iu'));
    if(m&&!/(?:модель|номер|код|артикул|заказ|дом|квартира|год|купить|взять)\s*$/iu.test(s.slice(0,m.index))&&(info=clockResult(s,m,recNumber(m[1]),recNumber(m[2]),m[3]?.toLowerCase())))return info;
  }
  // Safari: «на 12 00», «в двенадцать тридцать», «в 12 часов 30 минут»,
  // «на двенадцать ноль ноль», «в 7 30 вечера».
  const spoken=new RegExp(boundary+'(?:в|на|к|до|около)\\s+('+recordHour+')\\s+(?:час(?:а|ов)?\\s+)?('+minuteWords+')'+endWord+'(?:\\s+минут(?:у|ы)?)?(?:\\s+(утра|дня|вечера|ночи)'+endWord+')?(?!\\s+(?:кг|килограмм\\p{L}*|метр\\p{L}*|квадрат\\p{L}*|м[²2]?|рубл\\p{L}*)'+endWord+')','iu');
  m=s.match(spoken);
  if(m&&(info=clockResult(s,m,recNumber(m[1]),recNumber(m[2]),m[3]?.toLowerCase())))return info;
  // Exact noon/midnight and «в 12», «на двенадцать», «в семь вечера».
  m=s.match(/(?<![\p{L}\d])(?:(?:в|на|к)\s+)?(полдень|полночь)(?!\p{L})/iu);
  if(m)return clockResult(s,m,m[1].toLowerCase()==='полдень'?12:0);
  const bare=new RegExp(boundary+'(?:в|на|к)\\s+('+recordHour+')'+endWord+'(?:\\s+час(?:а|ов)?'+endWord+')?(?:\\s+(утра|дня|вечера|ночи)'+endWord+')?(?![.:,]\\d|\\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|числ\\p{L}*|кг|килограмм\\p{L}*|метр\\p{L}*|квадрат\\p{L}*|м[²2]?|часов\\s+работы|человек\\p{L}*|этаж\\p{L}*|раз\\p{L}*|рубл\\p{L}*|рук\\p{L}*|дн\\p{L}*|недел\\p{L}*)'+endWord+')','iu');
  m=s.match(bare);
  if(m&&(info=clockResult(s,m,recNumber(m[1]),0,m[2]?.toLowerCase())))return info;
  // Legacy extractor handles existing forms such as «в девять утра».
  const old=extractTime(s);
  return old.time?old:{time:null,rest:s}; // no guessed hours
}

// Перед командой диктовка нередко вставляет «но, пожалуйста», когда человек
// уточняет дату. Снимаем только служебную оболочку, а не глагол содержания:
// «запиши записать видео» должно сохранить именно «Записать видео».
const capturePrefix=/^\s*(?:(?:но|а|и|только|именно|пожалуйста|мне)(?!\p{L})[\s,.:;—–-]+)*(?:(?:запиши(?:те)?|добавь(?:те)?|создай(?:те)?|поставь(?:те)?|внеси|занеси|запланируй|напомни|назначь)(?!\p{L})[\s,.:;—–-]*(?:мне[\s,.:;—–-]+)?|сделай(?:те)?\s+(?:мне\s+)?(?=(?:заметку|запись|напоминание|задачу)(?!\p{L})))[\s,.:;—–-]*/iu;
const captureSuffix=/[\s,;—–-]+(?:(?:но|а|только|пожалуйста|мне)[\s,.:;—–-]+)*(?:запиши(?:те)?|добавь(?:те)?|внеси|напомни)(?:\s+мне)?[\s,.!?;:—–-]*$/iu;
const labelPrefix=/^(?:задачу|заметку|задача|заметка|напоминание|событие|новую\s+запись|запись)(?=\s|[:—–-])[\s,.:;—–-]*/iu;
const titledPrefix=/^(?:задача|заметка|напоминание|событие|запись)\s*[:—–-][\s,.:;—–-]*/iu;
const calendarPattern=/(?<![\p{L}\d])(?:без\s+(?:(?:google|гугл)\s+)?календаря|не\s+в\s+(?:(?:google|гугл)\s+)?календарь|только\s+в\s+odis|в\s+(?:(?:google|гугл)\s+)?календарь)(?!\p{L})/giu;
const knownFolderPattern=/(?<![\p{L}\d])в\s+папк[ау]\s+["«]?(?:дом|дома|домашние|работа|работу|рабочее|здоровье|здоровья|близкие|близких|семья)(?!\p{L})["»]?/giu;
const trimTitle = text => text.trim().replace(/^[\s,.:;!?—–-]+|[\s,.:;!?—–-]+$/gu,'');
// Категории «задача» и «заметка» больше не являются полями. Убираем
// их только в роли служебного заголовка/оболочки, а не в содержании
// «прочитать заметку», «решить задачу» или «задача оказалась сложной».
const bareCategory=/^(?:задача|заметка)(?=[\s,:;—–-])[\s,.:;—–-]*/iu;
const actionAfterLabel=/^(?:[\p{L}-]+(?:ть|ти|чь)(?!\p{L})|(?:купи|позвони|проверь|сверь|сделай|прочитай|посмотри|отправь|возьми|забери|иди|поезжай)(?!\p{L}))/iu;
const categoryPredicate=/^(?:лежит|лежала|лежал|оказал(?:ась|ся)|была|был|есть|будет|выполнена|создана|сделана|нужна|важна|полезна|сложная|сложна|легкая|легка|находится|содержит)(?!\p{L})/iu;
const cleanRecordTitle = (text,scheduled=false) => {
  let body=trimTitle(text), command=false;
  // Whisper иногда сначала пишет «Заметка:», а потом команду «запиши».
  const before=body.match(bareCategory);
  if(before){
    const remainder=trimTitle(body.slice(before[0].length));
    if(capturePrefix.test(remainder)||actionAfterLabel.test(remainder)||titledPrefix.test(body)||(scheduled&&!categoryPredicate.test(remainder)))body=remainder;
  }
  const prefix=body.match(capturePrefix);
  if(prefix){
    command=true;
    body=trimTitle(body.slice(prefix[0].length));
    // Accusative label is the command's object; nominative is often an
    // ASR-produced heading. A clear noun-as-subject predicate is content.
    const label=body.match(labelPrefix);
    if(label){
      const remaining=trimTitle(body.slice(label[0].length));
      if(!/^(?:задача|заметка)(?!\p{L})/iu.test(body)||!categoryPredicate.test(remaining))body=remaining;
    }
  }else body=trimTitle(body.replace(titledPrefix,''));
  // Последнее «запиши» после самой фразы тоже служебное.
  body=trimTitle(body.replace(captureSuffix,''));
  if(command||scheduled){
    body=trimTitle(body.replace(/[,;:—–]\s*(?:задача|заметка)\s*[,;:—–]\s*/giu, ', '));
    // Конечный именительный ярлык после содержания — не новая категория.
    // Винительный падеж («прочитать заметку») никогда не удаляем.
    body=trimTitle(body.replace(/(?:[,;:—–]\s*|\s+)(?:задача|заметка)(?!\p{L})$/iu,''));
  }
  return cap(body);
};

function scheduleOnly(segment,today,fallback){
  const d=recordDate(segment,today,fallback), t=recordTime(d.rest,Boolean(d.due));
  if(!d.due&&!t.time)return false;
  const remains=cleanRecordTitle(t.rest.replace(calendarPattern,' ').replace(knownFolderPattern,' '),Boolean(d.due||t.time));
  return !remains || /^(?:но|а|и|только|именно|пожалуйста|мне)$/iu.test(remains);
}

// Единственный формат записи для микрофона и клавиатуры. Разделяем только
// явно начатые отдельные команды, а не каждую фразу, союз или знак «и».
export async function prepareUnifiedRecords({text,today,selectedDate}) {
  const original=normalize(text);
  if(!original)return [];
  const fallback=isISO(selectedDate)?selectedDate:today;
  const chunks=original.split(/(?<=[.!?;])\s+(?=(?:(?:но|а|и|пожалуйста|только)[, ]+)*(?:запиши|добавь|внеси|напомни|создай|поставь|назначь|отметь|закрой)(?!\p{L}))/iu).filter(Boolean);
  const pieces=[];
  for(let i=0;i<chunks.length;i++){
    if(i<chunks.length-1&&scheduleOnly(chunks[i],today,fallback)){
      chunks[i+1]=chunks[i]+' '+chunks[i+1];
    } else pieces.push(chunks[i]);
  }
  const records=[];
  for(const segment of pieces){
    // Завершение разрешается только по явной команде. «Запиши, что сделал»
    // и обычное прошедшее время остаются содержанием новой записи.
    if(/^(?:отметь|отметить|закрой|закрыть)(?!\p{L})/iu.test(segment)){
      const completion=parse(segment,today);
      if(completion.type==='done'){
        records.push({...completion,segment,trustedCompletion:true,needsReview:/(?:^|\s)(?:или|либо)(?=\s|$)/iu.test(segment)});
        continue;
      }
    }
    const date=recordDate(segment,today,fallback);
    // Если человек повторил день/час при уточнении, не оставляем эти слова
    // в названии. Противоречащие значения сохраняем в тексте, не угадывая.
    if(date.due){const repeat=recordDate(date.rest,today,fallback);if(repeat.due===date.due)date.rest=repeat.rest;}
    const clock=recordTime(date.rest,Boolean(date.due));  // дата обязательно извлечена первой
    if(clock.time){const repeat=recordTime(clock.rest,Boolean(date.due));if(repeat.time===clock.time)clock.rest=repeat.rest;}
    const folders=[...new Set(mentionedFolders(segment))];
    const routes=[...new Set(calendarRoutes(segment))];
    const rawTitle=clock.rest.replace(calendarPattern,' ').replace(knownFolderPattern,' ').replace(/\s+/g,' ').trim();
    const title=cleanRecordTitle(rawTitle,Boolean(date.due||clock.time))||'Запись';
    const remind=/^(?:пожалуйста[, ]+)?(?:напомни(?:ть)?|(?:(?:запиши|добавь|создай|поставь)\s+)?напоминание)(?!\p{L})/iu.test(rawTitle.replace(/^[\s,.:;—–-]+/u,''));
    records.push({type:'add',kind:'record',title,due:date.due||fallback,time:clock.time,folder:folders.length===1?folders[0]:null,calendar:routes.length===1?routes[0]:routes.length===0&&remind?true:null,segment,
      // Explicit dates/time remain intact even when the recognition is uncertain.
      needsReview:routes.length>1||folders.length>1});
  }
  return records;
}
