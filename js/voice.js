// Запись голоса (MediaRecorder; в Safari — audio/mp4) и расшифровка через OpenAI-совместимый /audio/transcriptions.
import { describeHttp, NETWORK_TEXT, trimUrl } from './core/brain.js';

export function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const t of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']) {
    if (MediaRecorder.isTypeSupported?.(t)) return t;
  }
  return '';
}

// Safari/Chrome may expose an OS speech recognizer even without an API key.
// Do not open a keyboard automatically: the mic itself triggers recognition.
export const nativeSpeechSupported = () =>
  typeof (globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition) === 'function';

const SPEECH_ERRORS = {
  'not-allowed': 'Нет разрешения на распознавание речи. Разрешите микрофон и распознавание речи в настройках браузера.',
  'service-not-allowed': 'Распознавание речи отключено в браузере или системе (проверьте Siri и диктовку).',
  'audio-capture': 'Микрофон недоступен или занят другим приложением.',
  'network': 'Нет связи со службой распознавания речи браузера.',
  'language-not-supported': 'Браузер не поддерживает русское распознавание речи.',
  'aborted': 'Служба распознавания прервала запись.',
  'no-speech': 'Ничего не расслышал — попробуйте ещё раз.',
};

export class NativeSpeechRecorder {
  // Safari может завершать сессию после паузы, даже если continuous=true.
  // Держим одну пользовательскую запись поверх нескольких сессий браузера.
  constructor({ onEnd = () => {}, Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition,
    restartDelayMs = 220, stopTimeoutMs = 3500, maxTransientFailures = 4 } = {}) {
    this.Recognition = Recognition;
    this.onEnd = onEnd;
    this.restartDelayMs = restartDelayMs;
    this.stopTimeoutMs = stopTimeoutMs;
    this.maxTransientFailures = maxTransientFailures;
    this.active = false;
    this.result = null;
  }

  start() {
    if (!this.Recognition) throw new Error('Распознавание речи недоступно в этом браузере');
    if (this.active) return;
    this.active = true;
    this.result = null;
    this.stopping = false;
    this.restarting = false;
    this.chunks = [];
    this.current = null;
    this.transientFailures = 0;
    this.promise = new Promise(resolve => { this.resolve = resolve; });
    try { this.openCycle(); } catch (error) {
      this.active = false;
      this.clearCycle();
      throw error;
    }
  }

  openCycle() {
    const recognition = this.recognition = new this.Recognition();
    const cycle = this.current = { recognition, final: '', interim: '' };
    recognition.lang = 'ru-RU';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = event => {
      if (this.current !== cycle || !this.active) return;
      let final = '', interim = '';
      // event.results содержит всю текущую сессию, а не только новое слово.
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) final += ' ' + result[0].transcript;
        else interim += ' ' + result[0].transcript;
      }
      cycle.final = final.trim();
      cycle.interim = interim.trim();
      if (cycle.final || cycle.interim) this.transientFailures = 0;
    };
    recognition.onerror = event => this.cycleEnded(cycle, event.error || 'unknown');
    recognition.onend = () => this.cycleEnded(cycle);
    this.restarting = false;
    recognition.start();
  }

  // Сохраняем каждое подтверждённое слово и последнюю неполную фразу.
  // Устаревший onend после ошибки больше не может завершить новую сессию.
  clearCycle() {
    const cycle = this.current;
    if (!cycle) return null;
    this.current = null;
    cycle.recognition.onend = null;
    cycle.recognition.onerror = null;
    cycle.recognition.onresult = null;
    return cycle;
  }

  sealCycle() {
    const cycle = this.clearCycle();
    if (!cycle) return null;
    if (cycle.final) this.chunks.push({ text: cycle.final, partial: false });
    if (cycle.interim) this.chunks.push({ text: cycle.interim, partial: true });
    return cycle;
  }

  collected() {
    const chunks = [...(this.chunks || [])];
    if (this.current?.final) chunks.push({ text: this.current.final, partial: false });
    if (this.current?.interim) chunks.push({ text: this.current.interim, partial: true });
    return { text: chunks.map(c => c.text).filter(Boolean).join(' '), partial: chunks.some(c => c.partial) };
  }

  cycleEnded(cycle, error = '') {
    if (this.current !== cycle || !this.active) return;
    this.sealCycle();
    if (error) {
      // Some engines emit an error but never follow it with onend; ensure the
      // previous recognition is no longer using the microphone before restart.
      try { cycle.recognition.abort(); } catch { /* already ended */ }
    }
    if (this.stopping) {
      const fatal = error && !['no-speech', 'aborted'].includes(error);
      return this.finish({ ...this.collected(), ...(fatal ? { partial: true, error: SPEECH_ERRORS[error] || 'Распознавание прервано.' } : {}) });
    }
    // A normal end, silence or a single OS interruption is NOT an explicit stop.
    if (!error || error === 'no-speech') return this.scheduleRestart();
    if (['aborted', 'network'].includes(error) && ++this.transientFailures < this.maxTransientFailures) return this.scheduleRestart();
    this.finish({ ...this.collected(), partial: true, error: SPEECH_ERRORS[error] || 'Не удалось продолжить распознавание речи.' });
  }

  scheduleRestart() {
    if (!this.active || this.stopping) return;
    this.restarting = true;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      if (!this.active || this.stopping) return;
      try { this.openCycle(); } catch (error) {
        this.clearCycle();
        if (['NotAllowedError', 'SecurityError'].includes(error?.name)) {
          this.finish({ ...this.collected(), partial: true, error: SPEECH_ERRORS['not-allowed'] });
        } else if (++this.transientFailures < this.maxTransientFailures) {
          this.scheduleRestart();
        } else this.finish({ ...this.collected(), partial: true, error: 'Браузер не смог возобновить распознавание. Уже распознанный текст сохранён.' });
      }
    }, this.restartDelayMs);
  }

  finish(result) {
    if (this.result !== null) return;
    clearTimeout(this.restartTimer);
    clearTimeout(this.stopTimer);
    this.restarting = false;
    this.active = false;
    this.result = result;
    this.resolve(result);
    this.onEnd(result);
  }

  stop() {
    if (this.result !== null) return Promise.resolve(this.result);
    if (!this.active) return Promise.resolve({ text: '', partial: false });
    if (this.stopping) return this.promise;
    this.stopping = true;
    clearTimeout(this.restartTimer);
    // If a pause ended the browser session already, use everything collected.
    if (!this.current) {
      this.finish(this.collected());
      return this.promise;
    }
    this.stopTimer = setTimeout(() => {
      const cycle = this.sealCycle();
      try { cycle?.recognition.abort(); } catch { /* уже остановлено */ }
      this.finish({ ...this.collected(), partial: true, error: 'Распознавание не ответило вовремя.' });
    }, this.stopTimeoutMs);
    try { this.current.recognition.stop(); } catch {
      this.sealCycle();
      this.finish({ ...this.collected(), partial: true });
    }
    return this.promise;
  }

  cancel() {
    if (!this.active) return;
    const cycle = this.clearCycle();
    try { cycle?.recognition.abort(); } catch { /* уже остановлено */ }
    this.finish({ text: '', cancelled: true, error: 'Запись отменена пользователем.' });
  }
}

export const voiceSupported = () =>
  typeof MediaRecorder !== 'undefined' && Boolean(globalThis.navigator?.mediaDevices?.getUserMedia);

const EXT = (mime) => (mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm');

export class Recorder {
  constructor({ onEnd = () => {}, MediaRecorderImpl = globalThis.MediaRecorder,
    getUserMedia = options => navigator.mediaDevices.getUserMedia(options), stopTimeoutMs = 3500 } = {}) {
    this.onEnd = onEnd;
    this.MediaRecorderImpl = MediaRecorderImpl;
    this.getUserMedia = getUserMedia;
    this.stopTimeoutMs = stopTimeoutMs;
    this.stream = null;
    this.rec = null;
    this.chunks = [];
    this.mime = '';
    this.startedAt = 0;
    this.result = null;
  }

  async start() {
    this.result = null;
    this.chunks = [];
    this.stopping = false;
    this.failure = null;
    clearTimeout(this.stopTimer);
    try {
      this.stream = await this.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mime = pickMime() || '';
      this.rec = mime ? new this.MediaRecorderImpl(this.stream, { mimeType: mime }) : new this.MediaRecorderImpl(this.stream);
      this.mime = this.rec.mimeType || mime || 'audio/mp4';
      this.promise = new Promise(resolve => { this.resolve = resolve; });
      const session = this.rec;
      this.rec.ondataavailable = e => { if (this.rec === session && this.result === null && e.data?.size) this.chunks.push(e.data); };
      this.rec.onstop = () => { if (this.rec === session) this.finish(); };
      this.rec.onerror = e => {
        if (this.rec !== session || this.result !== null) return;
        this.failure = e?.error?.message || 'Микрофон прервал запись.';
        // MediaRecorder may still send its final dataavailable before stop.
        clearTimeout(this.stopTimer);
        this.stopTimer = setTimeout(() => this.finish(), this.stopTimeoutMs);
      };
      this.startedAt = Date.now();
      this.rec.start(1000);
    } catch(error) {
      this.release();
      throw error;
    }
  }

  get active() { return this.rec?.state === 'recording'; }

  finish() {
    if (this.result !== null) return;
    clearTimeout(this.stopTimer);
    const blob = new Blob(this.chunks, { type: this.mime });
    this.result = { blob, ms: Date.now() - this.startedAt, partial: !this.stopping || Boolean(this.failure),
      ...(this.failure ? { error: this.failure } : {}) };
    // Cache the Blob before releasing tracks; an iOS interruption might have
    // already stopped MediaRecorder before the user taps the microphone.
    this.resolve(this.result);
    if (this.rec) { this.rec.onstop = null; this.rec.onerror = null; this.rec.ondataavailable = null; }
    this.release();
    this.onEnd(this.result);
  }

  stop() {
    if (this.result !== null) return Promise.resolve(this.result);
    if (!this.rec) return Promise.resolve(null);
    if (this.stopping) return this.promise;
    this.stopping = true;
    clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      this.failure ||= 'Микрофон не завершил запись вовремя.';
      this.finish();
    }, this.stopTimeoutMs);
    if (this.rec.state === 'inactive') return this.promise;
    try { this.rec.stop(); } catch {
      this.failure ||= 'Микрофон прервал запись.';
      this.finish();
    }
    return this.promise;
  }

  cancel() {
    clearTimeout(this.stopTimer);
    try {
      if (this.rec && this.rec.state !== 'inactive') {
        this.rec.onstop = null;
        this.rec.onerror = null;
        this.rec.stop();
      }
    } catch { /* уже остановлено */ }
    this.release();
  }

  release() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
  }
}

// Понятный текст для ошибок getUserMedia.
export function micErrorText(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Нет доступа к микрофону. Разрешите его: Настройки iPhone → Safari → Микрофон (или в адресной строке «аА»)';
  if (n === 'NotFoundError') return 'Микрофон не найден';
  if (n === 'NotReadableError') return 'Микрофон занят другим приложением';
  return 'Не удалось включить микрофон';
}

// → текст | throw Error(понятное сообщение)
export async function transcribe({ blob, settings, secrets, fetchImpl = globalThis.fetch, timeoutMs = 60000 }) {
  const b = settings.brain;
  const form = new FormData();
  form.append('file', blob, `voice.${EXT(blob.type || 'audio/mp4')}`);
  form.append('model', b.transcribeModel);
  form.append('language', 'ru');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`${trimUrl(b.baseUrl)}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secrets.apiKey}` },
      body: form,
      signal: ctl.signal,
    });
  } catch (e) {
    throw new Error(e?.name === 'AbortError' ? 'Расшифровка не ответила вовремя' : NETWORK_TEXT);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* не JSON */ }
  if (!res.ok) throw new Error(describeHttp(res.status, json));
  const out = String(json?.text ?? '').trim();
  if (!out) throw new Error('Ничего не расслышал — попробуйте ещё раз');
  return out;
}
