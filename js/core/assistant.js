// Оркестратор: фраза → правила → (если не поняли) ИИ → команды. Без ИИ/сети — «черновик» с сырым текстом.
import { calendarRoutes, extractDate, extractTime, normalize, parse, splitDictation } from './rules.js';
import { isISO } from './dates.js';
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
