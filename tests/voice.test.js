// Расшифровка голоса: правильный адрес, multipart с моделью и языком, понятные ошибки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeSpeechRecorder, transcribe } from '../js/voice.js';
import { prepareVoiceDrafts } from '../js/core/assistant.js';
import { emptyState, addTask, migrate, rollover, todayOpen, exportBackup, importBackup } from '../js/core/store.js';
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
