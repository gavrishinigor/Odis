// Оркестратор: фраза → правила → (если не поняли) ИИ → команды. Без ИИ/сети — «черновик» с сырым текстом.
import { parse, splitDictation } from './rules.js';
import { askBrain, brainReady } from './brain.js';
import { actionPhrase, inferFolder, parseNote, splitActions, takeFolder } from './folders.js';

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
      const r = parse(body, today, { assumeTask: piece.assumeTask || actionPhrase(body) || (folder !== null && body !== part) });
      if (r.type === 'unknown') { if (r.text) unknown.push(part.trim()); }
      else if (r.type === 'add') commands.push({ ...r, folder: folder || inferFolder(r.title, r.object) });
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
        for (const c of r.commands) commands.push(c.type === 'add' ? { ...c, due: c.due || today, folder: inferFolder(c.title, c.object) } : c);
      } else {
        brainError = r;
      }
    }
    if (!usedBrain) {
      // Запасной путь: сохраняем как есть, Игорь поправит в карточке.
      for (const u of unknown) commands.push({ type: 'add', title: cap(u).slice(0, 200), due: today, time: null, object: null, folder: 'inbox', draft: true, via: 'raw' });
    }
  }
  return { commands, usedBrain, brainError };
}
