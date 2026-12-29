// Расшифровка голоса: правильный адрес, multipart с моделью и языком, понятные ошибки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeSpeechRecorder, Recorder, transcribe } from '../js/voice.js';
import { prepareVoiceDrafts, prepareUnifiedRecords } from '../js/core/assistant.js';
import { emptyState, addTask, migrate, rollover, todayOpen, exportBackup, importBackup, applyVoiceDrafts, applyUnifiedRecords, setDone } from '../js/core/store.js';
import { wantsEvent, DEFAULT_GCAL } from '../js/core/gcal.js';
import { DEFAULT_SETTINGS } from '../js/core/store.js';

const settings = { brain: { ...DEFAULT_SETTINGS.brain, enabled: true, consent: true } };
const secrets = { apiKey: 'sk-test' };
const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mp4' });
const reply = (status, json) => async (url, init) => {
  reply.last = { url, init };
  return { ok: status < 400, status, text: async () => JSON.stringify(json) };
};

test('расшифровка: POST /audio/transcriptions, multipart, модель и язык', async () => {
  const text = await transcribe({ blob, settings, secrets, fetchImpl: reply(200, { text: ' Завтра купить клей ' }) });
  assert.equal(text, 'Завтра купить клей');
  assert.equal(reply.last.url, 'https://api.proxyapi.ru/v1/audio/transcriptions');
  assert.equal(reply.last.init.headers.Authorization, 'Bearer sk-test');
  assert.equal('Content-Type' in reply.last.init.headers, false); // границу multipart ставит сам браузер
  const form = reply.last.init.body;
  assert.equal(form.get('model'), 'openai/gpt-4o-mini-transcribe');
  assert.equal(form.get('language'), 'ru');
  assert.equal(form.get('file').name, 'voice.m4a');
});

test('расшифровка: ошибки понятны человеку', async () => {
  await assert.rejects(transcribe({ blob, settings, secrets, fetchImpl: reply(402, { detail: 'Insufficient balance to run this request.' }) }), /баланс/);
  await assert.rejects(transcribe({ blob, settings, secrets, fetchImpl: reply(200, { text: '' }) }), /Ничего не расслышал/);
  await assert.rejects(transcribe({ blob, settings, secrets, fetchImpl: async () => { throw new TypeError('Load failed'); } }), /Нет связи/);
});


test('прямой микрофон: распознавание браузером без API и автоматический итог', async () => {
  class FakeRecognition {
    start() { this.started = true; }
    stop() { this.onend(); }
  }
  let ended = 0;
  const r = new NativeSpeechRecorder({ Recognition: FakeRecognition, onEnd: () => ended++ });
  r.start();
  assert.equal(r.recognition.started, true);
  assert.equal(r.recognition.lang, 'ru-RU');
  r.recognition.onresult({ results: [{ isFinal: true, 0: { transcript: 'Завтра купить клей' } }] });
  assert.equal((await r.stop()).text, 'Завтра купить клей');
  assert.equal(ended, 1);
  assert.equal(r.active, false);
});

test('прямой микрофон: отказ в разрешении не порождает ложный текст', async () => {
  class FakeRecognition { start() {} }
  const r = new NativeSpeechRecorder({ Recognition: FakeRecognition });
  r.start();
  r.recognition.onerror({ error: 'not-allowed' });
  const result = await r.stop();
  assert.equal(result.text, '');
  assert.match(result.error, /разрешения/);
});

const opts = { today: '2026-12-29', selectedDate: '2027-01-05', settings: DEFAULT_SETTINGS, secrets: {} };
const prepare = text => prepareVoiceDrafts({ ...opts, text });
test('главные поля: явная заметка, напоминание, встреча и папка, выбор даты', async () => {
  for (const [text, expected] of [
    ['Купи молоко', ['task', '2027-01-05', null, 'home', null]],
    ['Напомни завтра в 10 позвонить маме', ['reminder', '2026-12-30', '10:00', 'family', true]],
    ['Назначь встречу с Иваном первого января в 14:30', ['event', '2027-01-01', '14:30', null, true]],
    ['Добавь заметку на первое января в папку Работа: сверить размеры', ['note', '2027-01-01', null, 'work', null]],
    ['Создай напоминание 01.01.2027 в 12:00 оплатить счет', ['reminder', '2027-01-01', '12:00', null, true]],
    ['Напомни через два дня в три часа дня позвонить маме без календаря', ['reminder', '2026-12-31', '15:00', 'family', false]],
  ]) {
    const [draft] = await prepare(text);
    assert.deepEqual([draft.kind, draft.due, draft.time, draft.folder, draft.calendar], expected, text);
  }
});

test('диктовка нескольких типов не теряет команду напомни', async () => {
  const drafts = await prepare('Купи сметану потом напомни позвонить прорабу');
  assert.deepEqual(drafts.map(d => [d.kind,d.folder]), [['task','home'],['reminder','work']]);
});

test('сохранение встречи и напоминания совместимо с резервным импортом', () => {
  const state = emptyState();
  addTask(state,{title:'Встреча',kind:'task',entryType:'event',due:'2027-01-05',calendar:true});
  addTask(state,{title:'Оплатить',kind:'task',entryType:'reminder',due:'2027-01-05',calendar:true});
  const expected=[['task','event'],['task','reminder']];
  assert.deepEqual(migrate(JSON.parse(JSON.stringify(state))).tasks.map(x => [x.kind,x.entryType]),expected);
  assert.deepEqual(importBackup(exportBackup(state)).state.tasks.map(x => [x.kind,x.entryType]),expected);
});


test('прошедшие встречи и напоминания остаются на исходной дате, обычная задача переносится', () => {
  const state = emptyState();
  const date='2026-12-28';
  const now=new Date(2026,11,28,12);
  const event=addTask(state,{title:'Встреча',entryType:'event',due:date},now);
  const reminder=addTask(state,{title:'Счет',entryType:'reminder',due:date},now);
  const task=addTask(state,{title:'Купить хлеб',due:date},now);
  assert.equal(rollover(state,'2026-12-29'),1);
  assert.deepEqual([event.due,reminder.due,task.due],[date,date,'2026-12-29']);
  assert.deepEqual(todayOpen(state,'2026-12-29').map(t=>t.id),[task.id]);
});


const saveDictation = async (text, state = emptyState(), options = {}) =>
  applyVoiceDrafts(state, await prepare(text), opts.selectedDate, new Date(2026, 11, 29, 12), options);

test('автосохранение нескольких записей без формы подтверждения сохраняет типы, дату, время, папки', async () => {
  const state = emptyState();
  const r = await saveDictation('Купи молоко. Напомни завтра в 10 позвонить маме. Назначь встречу с Иваном первого января в 14:30. Сделай заметку в папку Работа: сверить размеры.', state);
  assert.equal(r.added.length, 4);
  assert.equal(r.drafts.length, 0);
  assert.equal(state.tasks.length, 4);
  assert.deepEqual(state.tasks.map(t => [t.kind, t.entryType, t.due, t.time, t.folder]), [
    ['task',undefined,'2027-01-05',null,'home'],
    ['task','reminder','2026-12-30','10:00','family'],
    ['task','event','2027-01-01','14:30',null],
    ['note',undefined,'2027-01-05',null,'work'],
  ]);
  assert.equal(state.tasks[1].calendar, true);
});

test('сомнительная диктовка остаётся черновиком с исходными словами и не синхронизируется', async () => {
  const state = emptyState();
  const phrase='Напомни завтра или послезавтра в 10 позвонить маме';
  const r=await saveDictation(phrase,state);
  assert.equal(r.drafts.length,1);
  assert.equal(r.added[0].title,phrase);
  assert.equal(r.added[0].due,opts.selectedDate);
  assert.equal(r.added[0].draft,true);
  assert.equal(wantsEvent(r.added[0],DEFAULT_GCAL),false);
  const r2=await saveDictation('Церезит СЕ 40 антрацит две пачки',state);
  assert.equal(r2.drafts.length,1);
  assert.match(r2.added[0].title,/Церезит СЕ 40/);
});

test('точное однозначное выполнение допустимо, не найденное/фрагментарное/неоднозначное не трогает другие задачи', async () => {
  const state=emptyState();
  const a=addTask(state,{title:'Купить хлеб',due:opts.today});
  const b=addTask(state,{title:'Купить хлеб белый',due:opts.today});
  const c=addTask(state,{title:'Позвонить маме',due:opts.today});
  const d=addTask(state,{title:'Позвонить маме',due:opts.selectedDate});
  const exact=await saveDictation('Отметь купить хлеб выполненной',state);
  assert.deepEqual(exact.done.map(x=>x.id),[a.id]);
  assert.equal(b.done,false);
  for (const text of ['Отметь купить выполненной','Отметь позвонить маме выполненной','Отметь заказать кофе выполненной']) {
    const r=await saveDictation(text,state);
    assert.equal(r.done.length,0);
    assert.equal(r.drafts.length,1);
    assert.equal(r.drafts[0].kind,'note');
    assert.equal(r.drafts[0].title,text);
  }
  assert.deepEqual([b.done,c.done,d.done],[false,false,false]);
});

test('частичная расшифровка после сбоя не закрывает задачи и не превращается в уверенную запись', async () => {
  const state=emptyState();
  const task=addTask(state,{title:'Купить хлеб',due:opts.today});
  const done=await saveDictation('Отметь купить хлеб выполненной',state,{partial:true});
  assert.equal(task.done,false);
  assert.equal(done.drafts.length,1);
  const add=await saveDictation('Назначь встречу завтра в 10',state,{partial:true});
  assert.equal(add.drafts.length,1);
  assert.equal(wantsEvent(add.drafts[0],DEFAULT_GCAL),false);
});

test('браузер: неокончательное распознавание сохраняется как частичная фраза', async () => {
  class FakeRecognition { start() {} stop() { this.onend(); } }
  const r = new NativeSpeechRecorder({ Recognition: FakeRecognition });
  r.start();
  r.recognition.onresult({results:[
    {isFinal:true,0:{transcript:'Купи молоко.'}},
    {isFinal:false,0:{transcript:'Отметь купить хлеб'}},
  ]});
  const data=await r.stop();
  assert.equal(data.text,'Купи молоко. Отметь купить хлеб');
  assert.equal(data.partial,true);
});


const unified=async text=>prepareUnifiedRecords({text,today:'2026-12-29',selectedDate:'2027-01-05'});
test('единая запись: реальные варианты речи iPhone, дата и время в своих полях',async()=>{
  for(const [text,due,time,title] of [
    ['на завтра запиши на 12:00 идти на работу','2026-12-30','12:00','Идти на работу'],
    ['завтра в двенадцать идти на работу','2026-12-30','12:00','Идти на работу'],
    ['на завтра на 12 00 запиши идти на работу','2026-12-30','12:00','Идти на работу'],
    ['первого января в 10 утра','2027-01-01','10:00','Запись'],
    ['01.01.2027 в 12:30','2027-01-01','12:30','Запись'],
    ['на 1-го января в двенадцать тридцать позвонить маме','2027-01-01','12:30','Позвонить маме'],
    ['Запиши завтра в 7 30 вечера купить молоко','2026-12-30','19:30','Купить молоко'],
    ['напомни на завтра в 12 часов 15 минут отправить смету','2026-12-30','12:15','Отправить смету'],
    ['запиши на завтра на двенадцать ноль ноль идти на работу','2026-12-30','12:00','Идти на работу'],
    ['на 15 число в 9 позвонить маме','2027-01-15','09:00','Позвонить маме'],
    ['запиши в 10 утра сверить размеры','2027-01-05','10:00','Сверить размеры'],
    ['запиши положить 3 м² плитки на Варексе 20','2027-01-05',null,'Положить 3 м² плитки на Варексе 20'],
    ['запиши 01 01 2027 в 12 часов 10 минут','2027-01-01','12:10','Запись'],
  ]){
    const proposals=await unified(text); assert.equal(proposals.length,1,text);
    const state=emptyState();
    const result=applyUnifiedRecords(state,proposals,'2027-01-05',new Date(2026,11,29,12));
    const record=result.added[0];
    assert.deepEqual([record.entryType,record.due,record.time,record.title],['record',due,time,title],text);
  }
});
test('единая запись без классификации, поля сохраняются даже при неполной диктовке и после перезапуска',async()=>{
  const state=emptyState();
  const a=applyUnifiedRecords(state,await unified('на завтра запиши на 12:00 идти на работу'),'2027-01-05',new Date(2026,11,29,12),{partial:true}).added[0];
  const b=applyUnifiedRecords(state,await unified('заметка: сверить размеры'),'2027-01-05',new Date(2026,11,29,12),{source:'text'}).added[0];
  assert.deepEqual([a.entryType,a.time,a.due,a.title,b.entryType,b.time,b.due,b.title],['record','12:00','2026-12-30','Идти на работу','record',null,'2027-01-05','Сверить размеры']);
  assert.equal(rollover(state,'2027-01-07'),0);
  const restored=importBackup(exportBackup(state)).state;
  assert.deepEqual(restored.tasks.map(t=>[t.entryType,t.due,t.time,t.title]),state.tasks.map(t=>[t.entryType,t.due,t.time,t.title]));
});
test('явно завершаем старую заметку без потери даты, времени и длинного текста',()=>{
  const state=emptyState();
  const title='Длинный текст. '.repeat(40);
  const note=addTask(state,{kind:'note',title,due:'2026-12-28',time:'12:30',folder:'work',calendar:false});
  setDone(state,note.id,true,new Date(2026,11,29,12));
  assert.deepEqual([note.kind,note.entryType,note.due,note.time,note.folder,note.calendar,note.title,note.done],['task','record','2026-12-28','12:30','work',false,title.trim(),true]);
  assert.equal(migrate(state).tasks[0].done,true);
});
test('одна фраза остаётся одной записью, раздельные явные команды сохраняются независимо',async()=>{
  assert.equal((await unified('запиши купить хлеб и позвонить маме')).length,1);
  const entries=await unified('завтра в 10 купить хлеб. Напомни послезавтра в 8 позвонить маме');
  assert.deepEqual(entries.map(x=>[x.due,x.time]),[['2026-12-30','10:00'],['2026-12-31','08:00']]);
});

test('явное «напомни» сохраняет маршрут календаря без отдельного типа',async()=>{
  const [a]=await unified('на завтра напомни в 12 идти на работу');
  const [b]=await unified('напомни завтра в 12 идти на работу без календаря');
  assert.deepEqual([a.kind,a.calendar,b.kind,b.calendar],['record',true,'record',false]);
});


test('уточнение дня после времени: фактическая фраза пользователя и порядок слов',async()=>{
  const cases=[
    ['на 22:00, но сегодня запиши посмотреть фильм','2026-12-29','22:00'],
    ['на сегодня в 22:00 запиши посмотреть фильм','2026-12-29','22:00'],
    ['на двадцать два сегодня запиши посмотреть фильм','2026-12-29','22:00'],
    ['на 22:00. Запиши посмотреть фильм','2027-01-05','22:00'],
    ['на 22 00 но сегодня запиши посмотреть фильм','2026-12-29','22:00'],
    ['запиши на сегодня в двадцать два тридцать посмотреть фильм','2026-12-29','22:30'],
    ['на сегодня в двадцать два часа запиши посмотреть фильм','2026-12-29','22:00'],
    ['посмотреть фильм, но сегодня запиши на 22:00','2026-12-29','22:00'],
    ['на сегодня 22:00, но, пожалуйста, запиши посмотреть фильм','2026-12-29','22:00'],
    ['сегодня. Запиши на 22:00. Посмотреть фильм','2026-12-29','22:00'],
    ['на 22:00 сегодня, сегодня запиши посмотреть фильм','2026-12-29','22:00'],
    ['запиши на сегодня в двадцать два ноль пять посмотреть фильм','2026-12-29','22:05'],
    ['на сегодня в двадцать три пятнадцать запиши посмотреть фильм','2026-12-29','23:15'],
  ];
  for(const [phrase,date,time] of cases){
    const proposals=await unified(phrase);
    assert.equal(proposals.length,1,phrase);
    const state=emptyState();
    const [entry]=applyUnifiedRecords(state,proposals,'2027-01-05',new Date(2026,11,29,12)).added;
    assert.deepEqual([entry.title,entry.due,entry.time],['Посмотреть фильм',date,time],phrase);
  }
});
test('служебная команда не съедает содержательный глагол',async()=>{
  for (const [phrase,title] of [
    ['запиши записать видео','Записать видео'],
    ['запиши сделать запись фильма','Сделать запись фильма'],
    ['напомни мне записать видео','Записать видео'],
    ['запиши добавить масло','Добавить масло'],
    ['сделай уборку','Сделай уборку'],
    ['сделай мне заметку на завтра проверить замер','Проверить замер'],
  ]) assert.equal((await unified(phrase))[0].title,title,phrase);
});


const waitRestart = () => new Promise(resolve => setTimeout(resolve, 8));
class IosRecognition {
  start() { this.started = true; }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
  say(text, final=true) { this.onresult?.({ results: [{ isFinal: final, 0: { transcript: text } }] }); }
}
test('Safari: пауза не завершает пользовательскую запись, текст до и после паузы сохраняется', async()=>{
  let ends=0;
  const r=new NativeSpeechRecorder({ Recognition:IosRecognition, restartDelayMs:0, onEnd:()=>ends++ });
  r.start();
  const first=r.recognition;
  first.say('Сегодня в двадцать два');
  const stale=first.onend;
  first.onend();
  assert.equal(r.active,true); assert.equal(ends,0);
  await waitRestart();
  assert.notEqual(r.recognition,first);
  stale(); // запоздалое событие старой сессии игнорируется
  r.recognition.say('посмотреть фильм');
  const result=await r.stop();
  assert.equal(result.text,'Сегодня в двадцать два посмотреть фильм');
  assert.equal(result.partial,false);
  assert.equal(ends,1);
});
test('Safari: no-speech и aborted не отменяют запись, промежуточная фраза не теряется',async()=>{
  const r=new NativeSpeechRecorder({Recognition:IosRecognition,restartDelayMs:0});
  r.start();
  r.recognition.say('На завтра',false);
  r.recognition.onerror({error:'aborted'});
  assert.equal(r.active,true);
  await waitRestart();
  r.recognition.onerror({error:'no-speech'});
  assert.equal(r.active,true);
  await waitRestart();
  r.recognition.say('в 12 идти на работу');
  const result=await r.stop();
  assert.equal(result.text,'На завтра в 12 идти на работу');
  assert.equal(result.partial,true);
});
test('Safari: остановка пользователем во время паузы сохраняет предыдущую сессию',async()=>{
  const r=new NativeSpeechRecorder({Recognition:IosRecognition,restartDelayMs:100});
  r.start(); r.recognition.say('Купить хлеб'); r.recognition.onend();
  assert.equal(r.restarting,true);
  const first=r.recognition;
  assert.equal((await r.stop()).text,'Купить хлеб');
  assert.equal(r.active,false);
  assert.equal(r.recognition,first);
});
test('Safari: сеть прервалась несколько раз — уже распознанный текст доступен, причина ясна',async()=>{
  const r=new NativeSpeechRecorder({Recognition:IosRecognition,restartDelayMs:0,maxTransientFailures:2});
  r.start();r.recognition.say('В 12 идти на работу');r.recognition.onerror({error:'network'});
  await waitRestart();r.recognition.onerror({error:'network'});
  const result=await r.stop();
  assert.equal(result.text,'В 12 идти на работу');
  assert.equal(result.partial,true);
  assert.match(result.error,/Нет связи/);
});
test('Safari: терминальная ошибка разрешения не перезапускает сессию и сохраняет слова',async()=>{
  const r=new NativeSpeechRecorder({Recognition:IosRecognition,restartDelayMs:0});
  r.start();r.recognition.say('Позвонить маме',false);r.recognition.onerror({error:'not-allowed'});
  const result=await r.stop();
  assert.equal(result.text,'Позвонить маме');
  assert.match(result.error,/разрешения/);
  assert.equal(r.active,false);
});
test('MediaRecorder: прерывание системой кеширует уже записанное аудио и не теряет его при stop',async()=>{
  class FakeMediaRecorder {
    constructor(){this.state='inactive';this.mimeType='audio/mp4';}
    start(){this.state='recording';}
    stop(){this.state='inactive';this.onstop?.();}
  }
  let closed=0, ends=0;
  const r=new Recorder({MediaRecorderImpl:FakeMediaRecorder,getUserMedia:async()=>({getTracks:()=>[{stop:()=>closed++}]}),onEnd:()=>ends++});
  await r.start();
  r.rec.ondataavailable({data:new Blob([new Uint8Array([1,2,3])])});
  r.rec.state='inactive';
  r.rec.onstop();
  const result=await r.stop();
  assert.equal(result.blob.size,3);
  assert.equal(result.partial,true);
  assert.equal(closed,1);
  assert.equal(ends,1);
});
test('MediaRecorder: нормальный stop получает последний аудиофрагмент и не помечает как прерывание',async()=>{
  class FakeMediaRecorder {
    constructor(){this.state='inactive';this.mimeType='audio/mp4';}
    start(){this.state='recording';}
    stop(){this.ondataavailable({data:new Blob(['tail'])});this.state='inactive';this.onstop();}
  }
  const r=new Recorder({MediaRecorderImpl:FakeMediaRecorder,getUserMedia:async()=>({getTracks:()=>[]})});
  await r.start();r.rec.ondataavailable({data:new Blob(['start'])});
  const result=await r.stop();
  assert.equal(await result.blob.text(),'starttail');
  assert.equal(result.partial,false);
});


test('служебные ярлыки задача/заметка не попадают в единую запись, содержание сохраняется',async()=>{
  for(const [phrase,title] of [
    ['на завтра запиши заметка в 12:00 идти на работу','Идти на работу'],
    ['запиши задача посмотреть фильм на сегодня в 22:00','Посмотреть фильм'],
    ['задача на завтра в 10 позвонить маме','Позвонить маме'],
    ['заметка: запиши на завтра посмотреть фильм','Посмотреть фильм'],
    ['запиши посмотреть фильм, задача на сегодня в 22:00','Посмотреть фильм'],
    ['запиши посмотреть фильм заметка на сегодня в 22:00','Посмотреть фильм'],
    ['запиши на завтра прочитать заметку','Прочитать заметку'],
    ['запиши решить задачу в 12:00','Решить задачу'],
    ['запиши заметка оказалась полезной','Заметка оказалась полезной'],
    ['задача оказалась сложной','Задача оказалась сложной'],
    ['запиши записать видео','Записать видео'],
  ]){
    const [record]=await unified(phrase);
    assert.equal(record.title,title,phrase);
    assert.equal(record.kind,'record',phrase);
  }
});

test('локальная модель: слитные предлоги и именительный падеж даты попадают в поле даты',async()=>{
  for(const [text,due,time,title] of [
    ['Назавтра запиши на 12 часов идти на работу.','2026-12-30','12:00','Идти на работу'],
    ['На сегодня в 22 часа запиши посмотреть фильм.','2026-12-29','22:00','Посмотреть фильм'],
    ['Первый января в 10 утра купить молоко и хлеб.','2027-01-01','10:00','Купить молоко и хлеб'],
  ]){
    const [record]=await prepareUnifiedRecords({text,today:'2026-12-29',selectedDate:'2027-01-05'});
    assert.deepEqual([record.due,record.time,record.title],[due,time,title],text);
  }
});

test('точная фраза пользователя: время в конце, только содержание и дата',async()=>{
  for(const [text,due,time,title] of [
    ['заметка на сегодня посмотреть фильмы 2145','2026-12-29','21:45','Посмотреть фильмы'],
    ['заметка на сегодня посмотреть фильмы двадцать один сорок пять','2026-12-29','21:45','Посмотреть фильмы'],
    ['заметка на сегодня посмотреть фильмы 21 45','2026-12-29','21:45','Посмотреть фильмы'],
    ['заметка завтра забрать машину восемнадцать тридцать','2026-12-30','18:30','Забрать машину'],
    ['первое января в десять утра купить молоко и хлеб','2027-01-01','10:00','Купить молоко и хлеб'],
    ['завтра купить модель 2145','2026-12-30',null,'Купить модель 2145'],
    ['артикул 2145','2027-01-05',null,'Артикул 2145']
  ]){
    const [entry]=await unified(text);
    assert.deepEqual([entry.due,entry.time,entry.title],[due,time,title],text);
  }
});

test('GigaAM formatted times and preceding daypart land in the right fields',async()=>{
 for(const [text,due,time,title] of [
  ['На сегодня вечером в 8 купить хлеб и молоко','2026-12-29','20:00','Купить хлеб и молоко'],
  ['Завтра утром на 10:30 записаться к врачу','2026-12-30','10:30','Записаться к врачу'],
  ['Заметка: завтра забрать машину в 18:30','2026-12-30','18:30','Забрать машину'],
  ['В понедельник, в 17:45, позвонить маме.','2027-01-04','17:45','Позвонить маме'],
  ['3 января в 14:15 встретиться с заказчиком.','2027-01-03','14:15','Встретиться с заказчиком'],
 ]){const [r]=await unified(text);assert.deepEqual([r.due,r.time,r.title],[due,time,title],text)}
});
