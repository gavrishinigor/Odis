import test from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from '../js/core/assistant.js';
import { applyCommands, emptyState, importBackup, exportBackup, migrate, todayOpen, upcoming, setDone, updateTask } from '../js/core/store.js';
import { wantsEvent, DEFAULT_GCAL } from '../js/core/gcal.js';

const now = new Date(2026, 11, 7, 12);
const today = '2026-12-07';
const noNetwork = () => { throw new Error('В этой проверке сети быть не должно'); };
async function record(text, state = emptyState()) {
  const r = await interpret({ text, today, settings: state.settings, secrets: {}, fetchImpl: noNetwork });
  return applyCommands(state, r.commands.map((command) => ({ ...command, source: 'voice' })), now).added;
}

test('понятные действия распределяются по папкам, не смешивая смету и сметану', async () => {
  const tasks = await record('Купи молоко. Отправь смету. Купи сметану. Позвони маме. Запишись к врачу.');
  assert.deepEqual(tasks.map(t => [t.folder, t.draft, t.source]), [
    ['home', false, 'voice'], ['work', false, 'voice'], ['home', false, 'voice'],
    ['family', false, 'voice'], ['health', false, 'voice'],
  ]);
});

test('несколько действий в одной диктовке сохраняют собственную дату и папку', async () => {
  const tasks = await record('Завтра в 10 утра отправить смету потом купить молоко и позвонить маме');
  assert.deepEqual(tasks.map(t => [t.folder, t.due, t.time]), [
    ['work', '2026-12-08', '10:00'], ['home', today, null], ['family', today, null],
  ]);
});

test('явная папка важнее подсказок, неизвестная и спорная папки не угадываются', async () => {
  const tasks = await record('Купи молоко в папку Работа. Позвони маме к врачу. Отправь смету в папку Путешествия.');
  assert.deepEqual(tasks.map(t => t.folder), ['work', 'inbox', 'inbox']);
  assert.equal(tasks[0].title, 'Купи молоко');
  assert.match(tasks[2].title, /Путешествия/);
});

test('заметка не назначает срок, не попадает в план и Календарь, сохраняется в копии', async () => {
  const state = emptyState();
  const [note] = await record('Запиши заметку в папку Работа: завтра замер. Потом сверь размеры.', state);
  assert.equal(state.tasks.length, 1);
  assert.equal(note.title, 'Завтра замер. Потом сверь размеры.');
  assert.equal(note.kind, 'note');
  assert.equal(note.folder, 'work');
  assert.equal(note.due, null);
  assert.deepEqual(todayOpen(state, today), []);
  assert.deepEqual(upcoming(state, today), []);
  assert.equal(wantsEvent({ ...note, due: today }, { ...DEFAULT_GCAL, syncAllDay: true }), false);
  assert.equal(setDone(state, note.id, true, now), null);
  assert.deepEqual(importBackup(exportBackup(state)).state.tasks[0], note);
});

test('старые задачи получают папку, ручной перенос во входящие не переопределяется', () => {
  const state = migrate({ tasks: [{ id: 'keep', title: 'Отправить смету', due: today, custom: 'оставить' }] });
  assert.equal(state.tasks[0].folder, 'work');
  updateTask(state, 'keep', { folder: 'inbox' });
  const task = migrate(state).tasks[0];
  assert.equal(task.folder, 'inbox');
  assert.equal(task.id, 'keep');
  assert.equal(task.custom, 'оставить');
});

test('расшифровка без двоеточия всё равно распознаёт папку заметки', async () => {
  const [note] = await record('Запиши заметку в папку Близкие, подарок в синей коробке.');
  assert.deepEqual([note.kind, note.folder, note.title], ['note', 'family', 'Подарок в синей коробке.']);
});

test('время, продиктованное словами, не остаётся частью названия', async () => {
  const [task] = await record('Завтра в девять утра позвонить в клинику');
  assert.deepEqual([task.title, task.folder, task.due, task.time], ['Позвонить в клинику', 'health', '2026-12-08', '09:00']);
});
