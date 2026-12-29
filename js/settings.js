// Настройки: «Мозг (ИИ)», резервная копия, хранилище, о приложении.
import * as S from './core/store.js';
import { ACCENTS } from './core/store.js';
import { h, ICONS, confirmBox, snackbar, dismissKeyboard, isTextEditor } from './ui.js';
import { APP_VERSION } from './version.js';
import { lastVoice } from './voice-inbox.js';
import { localAsrSupported, prefetchLocalAsr } from './local-asr.js';
import { applyLook } from './theme.js';
import { looksLikeClientId, REMIND_OPTIONS, ALLDAY_OPTIONS } from './core/gcal.js';
import { prepare, ready, signIn, signOut, getToken, tokenExpiresAt } from './google.js';
import { runSync, reauth, calStatus, onCalChange } from './calsync.js';
import { calendarHowto } from './howto.js';

const $ = (id) => document.getElementById(id);
let ctx = null;
let page = 'main', drawnPage = null, panelReturnFocus = null, clientDraft = null;

export function openSettings(app, startPage = 'main') {
  ctx = app;
  panelReturnFocus = document.activeElement;
  drawnPage = null; clientDraft = null;
  page = startPage;
  dismissKeyboard();
  const panel = $('settings');
  panel.hidden = false;
  panel.scrollTop = 0;
  panel.classList.remove('closing');
  $('app').inert = true;
  document.body.classList.add('in-panel');
  draw();
  $('settingsBack').onclick = back;
  $('settingsBack').focus({preventScroll:true});
}

function back() {
  dismissKeyboard();
  if (page !== 'main') { page = 'main'; draw(); $('settings').scrollTo({ top: 0 }); return; }
  const panel = $('settings');
  panel.hidden = true;
  $('app').inert = false;
  document.body.classList.remove('in-panel');
  ctx.render();
  panelReturnFocus?.focus?.({preventScroll:true});
  panelReturnFocus = null;
}

const PAGES = {
  main: { title: 'Настройки', back: 'Готово', build: () => mainPage() },
  dictation: { title: 'Локальная диктовка', back: 'Назад', build: () => dictationPage() },
  look: { title: 'Оформление', back: 'Назад', build: () => lookPage() },
  gcal: { title: 'Google Календарь', back: 'Назад', build: () => gcalPage() },
};
function draw() {
  const p = PAGES[page] || PAGES.main;
  $('settingsTitle').textContent = p.title;
  $('backLabel').textContent = p.back;
  const scroll = drawnPage === page ? $('settings').scrollTop : 0;
  $('settingsBody').replaceChildren(...p.build());
  drawnPage = page;
  $('settings').scrollTop = scroll;
}

const save = () => ctx.persist();

// ---------- главная страница настроек ----------
function mainPage() {
  const look = ctx.state.settings.look;
  const themeName = { auto: 'Авто', light: 'Светлая', dark: 'Тёмная' }[look.theme];
  return [
    h('h3.sect-title', {}, 'Вид'),
    h('div.group.glass', {},
      h('button.row', { type: 'button', onclick: () => { page = 'look'; draw(); } },
        h('span.grow', {}, 'Оформление', h('span.sub', {}, 'Тема окон, цвет кнопок, плашки')),
        h('span.val', {}, `${themeName} · ${ACCENTS[look.accent].name}`),
        h('span', { html: ICONS.chev }))),

    h('h3.sect-title', {}, 'Календарь'),
    h('div.group.glass', {},
      h('button.row', { type: 'button', onclick: () => { page = 'gcal'; draw(); } },
        h('span.grow', {}, 'Google Календарь', h('span.sub', {}, 'Записи — событиями с напоминанием на iPhone')),
        h('span.val', {}, ctx.state.settings.gcal.enabled ? 'Вкл' : 'Выкл'),
        h('span', { html: ICONS.chev }))),

    h('h3.sect-title', {}, 'Помощник'),
    h('div.group.glass', {},
      h('button.row', { type: 'button', onclick: () => { page = 'dictation'; draw(); } },
        h('span.grow', {}, 'Локальная диктовка', h('span.sub', {}, 'GigaAM · русский язык · без API')),
        h('span.val', {}, 'На устройстве'),
        h('span', { html: ICONS.chev }))),
    h('p.note', {}, 'Модель скачивается один раз с адреса ODIS. Голос и текст не отправляются сервисам распознавания.'),

    h('h3.sect-title', {}, 'Резервная копия'),
    h('div.group.glass', {},
      h('div.block', {},
        h('p.help', {}, `Записей на устройстве: ${ctx.state.tasks.length}. Копия — файл JSON с записями и настройками.`),
        h('div.btn-row', {},
          h('button.btn.small', { type: 'button', onclick: exportCopy }, 'Сохранить копию'),
          h('button.btn.small', { type: 'button', onclick: importCopy }, 'Загрузить копию')))),

    h('h3.sect-title', {}, 'Хранение'),
    h('div.group.glass', {}, storageBlock()),

    h('h3.sect-title', {}, 'О приложении'),
    h('div.group.glass', {},
      h('div.row', {}, h('span.grow', {}, 'Версия'), h('span.val', {}, APP_VERSION)),
      document.documentElement.dataset.platform === 'ios' && document.documentElement.dataset.mode === 'standalone'
        ? h('div.block', {}, h('p.help', {}, `Высота веб-окна: ${Math.round(window.visualViewport?.height || innerHeight)} из ${Math.max(screen.width,screen.height)} пт.`),
          document.documentElement.dataset.fullFrameResult === 'limited' ? h('p.help', {}, 'iOS не позволяет расположить всю панель в полной высоте. Для доступности кнопок панель ограничена видимой областью.') : document.documentElement.dataset.fullFrameResult === 'full' ? h('p.help', {}, 'Полная геометрия панели доступна.') : null)
        : null,
      h('div.block', {}, h('p.help', {}, 'Голос распознаётся на вашем устройстве. Google Календарь синхронизируется только при отдельном включении.'))),
  ];
}

function storageBlock() {
  const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const line = h('p.help', {}, standalone ? 'ODIS открыт с экрана «Домой».' : 'ODIS открыт в браузере. Добавьте на экран «Домой» (Поделиться → На экран «Домой»): iOS может очищать данные сайтов, которых нет на экране «Домой».');
  const persisted = h('p.help', {}, 'Проверяю защиту данных…');
  (async () => {
    try {
      const p = await navigator.storage?.persisted?.();
      persisted.textContent = p === true ? 'Браузер обещал не удалять данные автоматически.' : p === false ? 'Браузер не гарантирует хранение — делайте резервную копию время от времени.' : 'Браузер не сообщает о защите данных — делайте резервную копию время от времени.';
    } catch { persisted.textContent = 'Делайте резервную копию время от времени.'; }
  })();
  return h('div.block', {}, line, persisted);
}

async function exportCopy() {
  const text = S.exportBackup(ctx.state);
  const name = `odis-${ctx.today()}.json`;
  const file = new File([text], name, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Копия ODIS' });
      return;
    }
  } catch (e) {
    if (e?.name === 'AbortError') return;
  }
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  snackbar('Копия сохранена');
}

function importCopy() {
  const inp = h('input', { type: 'file', accept: 'application/json,.json' });
  inp.addEventListener('change', async () => {
    const f = inp.files?.[0];
    if (!f) return;
    const r = S.importBackup(await f.text());
    if (!r.ok) { await confirmBox({ title: 'Не получилось', text: r.message, cancel: null }); return; }
    const ok = await confirmBox({
      title: 'Заменить данные?',
      text: `Сейчас записей: ${ctx.state.tasks.length}. В копии: ${r.state.tasks.length}.\nТекущие записи и настройки будут заменены копией.`,
      ok: 'Заменить', danger: true,
    });
    if (!ok) return;
    const before = ctx.state;
    S.rollover(r.state, ctx.today());
    if (!ctx.persist(r.state)) { snackbar('Не удалось загрузить копию. Данные не заменены.'); return; }
    applyLook(ctx.state.settings.look);
    draw();
    snackbar('Копия загружена', () => {
      if (!ctx.persist(before)) { snackbar('Не удалось отменить загрузку копии'); return; }
      applyLook(ctx.state.settings.look);
      draw();
      ctx.render();
    });
  });
  inp.click();
}

// ---------- Локальная диктовка ----------
function lastVoicePanel(){
  const capture=lastVoice();if(!capture?.blob?.size)return null;
  const play=h('audio',{controls:true,preload:'none',style:'width:100%'});
  const url=URL.createObjectURL(capture.blob);play.src=url;
  const revoke=()=>{if(!play.isConnected){URL.revokeObjectURL(url);observer.disconnect();}};
  const observer=new MutationObserver(revoke);observer.observe(document.body,{childList:true,subtree:true});
  const exportButton=h('button.btn.small',{type:'button'},'Сохранить аудио');
  exportButton.onclick=async()=>{
    const ext=capture.blob.type.includes('wav')?'wav':capture.blob.type.includes('mp4')?'m4a':'webm';
    const file=new File([capture.blob],'odis-last-voice.'+ext,{type:capture.blob.type});
    try{if(navigator.canShare?.({files:[file]})){await navigator.share({files:[file]});return;}}catch(e){if(e.name==='AbortError')return;}
    const link=h('a',{href:url,download:file.name});document.body.append(link);link.click();link.remove();
  };
  return h('div.group.glass',{},h('div.block',{},h('p.help',{},'Последняя запись (только в текущем сеансе)'),play,capture.text?h('p.help',{},capture.text):null,exportButton));
}
function dictationPage() {
  const indicator=h('p.help',{role:'status'},'Для первого запуска потребуется около 257 МБ. После загрузки распознавание работает без Интернета (пока файлы модели сохранены на устройстве).');
  const button=h('button.btn.primary',{type:'button'},'Подготовить модель');
  button.disabled=!localAsrSupported();
  button.onclick=async()=>{
    button.disabled=true;
    document.getElementById('dock').dataset.asrPreparing='true'; // don't reload during installation
    indicator.textContent='Загружаю модель с ODIS…';
    try{
      const ready=await prefetchLocalAsr({onProgress:p=>{
        if(p?.status==='progress') indicator.textContent='Загружаю локальную модель: '+Math.round(p.progress)+'% (текущий файл)';
        else if(p?.status==='fallback') indicator.textContent='Основная модель недоступна, загружаю компактную…';
        else if(p?.status==='ready') indicator.textContent='Модель готова.';
      }});
      indicator.textContent=(ready?.engine==='zipformer'?'Компактная модель готова.':'GigaAM готова.')+' Диктуйте на главном экране.';
      if(navigator.storage?.persist) try{await navigator.storage.persist()}catch{}
    }catch(e){indicator.textContent='Не удалось подготовить модель: '+e.message;}
    finally{
      document.getElementById('dock').dataset.asrPreparing='false';
      button.disabled=false;
    }
  };
  return [h('h3.sect-title',{},'GigaAM-v4 · русский язык'), h('div.group.glass',{},h('div.block',{},h('p.help',{},'Русская речь распознаётся нейросетью на телефоне. Ключи, учётные записи и сервер распознавания не нужны.'),indicator,button)),lastVoicePanel()].filter(Boolean);
}
// ---------- «Оформление» ----------
function lookPage() {
  const look = ctx.state.settings.look;
  const set = (patch) => { Object.assign(look, patch); save(); applyLook(look); };
  const out = [];

  // Тема
  const themes = [['auto', 'Авто'], ['light', 'Светлая'], ['dark', 'Тёмная']];
  const seg = h('div.seg', { role: 'group', 'aria-label': 'Тема' },
    themes.map(([id, name]) => h('button', { type: 'button', 'aria-pressed': String(look.theme === id), onclick: () => { set({ theme: id }); draw(); } }, name)));
  out.push(h('h3.sect-title', {}, 'Тема'));
  out.push(h('div.group.glass', {}, h('div.block', {}, seg,
    h('p.help', {}, '«Авто» следует оформлению iPhone. Календарный рабочий стол сохраняет синюю тему.'))));

  // Цвет кнопок
  out.push(h('h3.sect-title', {}, 'Цвет кнопок'));
  out.push(h('div.group.glass', {}, h('div.block', {},
    h('div.swatches', { role: 'group', 'aria-label': 'Цвет кнопок' },
      Object.entries(ACCENTS).map(([id, a]) => h('button.swatch', {
        type: 'button', 'aria-pressed': String(look.accent === id), 'aria-label': a.name,
        onclick: () => { set({ accent: id }); draw(); },
      }, h('b', { style: `background:${document.documentElement.dataset.theme === 'light' ? a.light : a.dark}` }), a.name))))));

  // Оформление диалогов; рабочий стол использует согласованную синюю тему.
  out.push(h('h3.sect-title', {}, 'Плашки'));
  out.push(h('div.group.glass', {}, h('div.block', {},
    range('Прозрачность', look.glass, 20, 95, 1, (v) => `${v}%`, (v) => set({ glass: v })),
    range('Размытие', look.blur, 0, 40, 1, (v) => String(v), (v) => set({ blur: v })))));
  return out;
}

function range(label, value, min, max, step, fmt, onChange) {
  const val = h('span', {}, fmt(value));
  const inp = h('input', { type: 'range', min, max, step, value: String(value), 'aria-label': label });
  const paint = () => inp.style.setProperty('--p', `${((inp.value - min) / (max - min)) * 100}%`);
  paint();
  inp.addEventListener('input', () => { val.textContent = fmt(+inp.value); paint(); onChange(+inp.value); });
  return h('div.range', {}, h('div.top', {}, h('span', {}, label), val), inp);
}

function switchEl(checked, onChange) {
  const inp = h('input', { type: 'checkbox', role: 'switch', checked });
  inp.addEventListener('change', () => onChange(inp.checked));
  return h('span.switch', {}, inp, h('span.track'), h('span.knob'));
}

// ---------- «Google Календарь» ----------
onCalChange(() => { if (page === 'gcal' && !$('settings').hidden && !isTextEditor(document.activeElement)) draw(); });

function gcalPage() {
  const g = ctx.state.settings.gcal;
  const out = [];
  const st = calStatus();
  const token = getToken();
  if (g.clientId && !ready(g.clientId)) prepare(g.clientId).then(() => { if (page === 'gcal' && !isTextEditor(document.activeElement)) draw(); }).catch(() => {});

  // Состояние
  let stateText;
  if (!g.clientId) stateText = 'Не настроен: нужен Client ID (инструкция ниже).';
  else if (!g.enabled) stateText = 'Выключен. Нажмите «Подключить Календарь».';
  else if (!token) stateText = `Нужен вход в Google. Ждут отправки: ${st.pending}.`;
  else {
    const until = new Date(tokenExpiresAt() + 60000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    stateText = `Подключён. Вход действует до ${until}. Ждут отправки: ${st.pending}.`;
  }
  const busy = g.clientId && !ready(g.clientId);
  const plate = h(`div.plate.${st.lastError ? 'bad' : g.enabled && token ? 'ok' : 'info'}`, {}, st.lastError || stateText);
  const actions = [];
  if (g.clientId && !g.enabled) {
    actions.push(h('button.btn.primary', { type: 'button', disabled: busy, onclick: connect }, busy ? 'Загружаю вход Google…' : 'Подключить Календарь'));
  } else if (g.enabled) {
    if (!token) actions.push(h('button.btn.primary', { type: 'button', disabled: busy, onclick: () => reauth().then(done, fail) }, busy ? 'Загружаю…' : 'Войти снова'));
    else actions.push(h('button.btn.primary', { type: 'button', onclick: () => runSync().then(done, fail) }, 'Синхронизировать сейчас'));
    actions.push(h('button.btn.danger', { type: 'button', onclick: disconnect }, 'Отключить'));
  }
  out.push(h('div.group.glass', {}, h('div.block', {}, plate, actions.length ? h('div.btn-row', {}, actions) : null,
    st.lastError && g.enabled ? h('p.help', {}, stateText) : null)));

  // Client ID
  out.push(h('h3.sect-title', {}, 'Client ID'));
  const idInput = h('input.input', { type: 'text', value: clientDraft ?? g.clientId, placeholder: '…apps.googleusercontent.com', autocapitalize: 'off', spellcheck: 'false', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'Client ID' });
  idInput.addEventListener('input', () => { clientDraft = idInput.value; });
  idInput.addEventListener('keydown', e => {if(e.key==='Enter'){e.preventDefault();dismissKeyboard();}});
  out.push(h('div.group.glass', {}, h('div.block', {},
    idInput,
    h('div.btn-row', {},
      h('button.btn.small', { type: 'button', onclick: async () => { try { idInput.value = (await navigator.clipboard.readText()).trim(); clientDraft = idInput.value; } catch { idInput.focus(); } } }, 'Вставить'),
      h('button.btn.small.primary', { type: 'button', onclick: async () => {
        const v = idInput.value.trim();
        dismissKeyboard();
        if (v && !looksLikeClientId(v) && !(await confirmBox({ title: 'Похоже, это не Client ID', text: 'Client ID заканчивается на .apps.googleusercontent.com. Сохранить всё равно?', ok: 'Сохранить' }))) return;
        if (v !== g.clientId) { g.enabled = false; await signOut().catch(() => {}); }
        g.clientId = v; clientDraft = null;
        save();
        draw();
        if (v) prepare(v).then(() => draw()).catch((e) => snackbar(e.message));
      } }, 'Сохранить')),
    h('p.help', {}, 'Client ID не секретный, но хранится только здесь, в настройках. Адрес приложения для Google: ', h('b', {}, location.origin)))));

  // Напоминания
  out.push(h('h3.sect-title', {}, 'Напоминания'));
  const sel = (opts, value, onChange, label) => {
    const el = h('select.input', { 'aria-label': label }, opts.map(([v, name]) => h('option', { value: String(v), selected: v === value }, name)));
    el.addEventListener('change', () => onChange(Number(el.value)));
    return el;
  };
  const allDaySw = h('input', { type: 'checkbox', role: 'switch', checked: g.syncAllDay });
  allDaySw.addEventListener('change', () => { g.syncAllDay = allDaySw.checked; save(); draw(); });
  out.push(h('div.group.glass', {},
    h('div.block', {}, h('span.lbl', {}, 'Записи со временем'), sel(REMIND_OPTIONS, g.remindMin, (v) => { g.remindMin = v; save(); }, 'Напоминание для записей со временем')),
    h('label.row', {}, h('span.grow', {}, 'Записи без времени', h('span.sub', {}, 'Событием на весь день')), h('span.switch', {}, allDaySw, h('span.track'), h('span.knob'))),
    g.syncAllDay ? h('div.block', {}, h('span.lbl', {}, 'Напоминание для задач без времени'), sel(ALLDAY_OPTIONS, g.allDayRemind, (v) => { g.allDayRemind = v; save(); }, 'Напоминание для задач без времени')) : null,
    h('div.block', {}, h('p.help', {}, 'Уведомления на iPhone присылает приложение «Google Календарь»: оно должно быть установлено, вход — в тот же аккаунт, уведомления включены. Выполненная запись остаётся в Календаре с «✓» и без напоминания.'))));

  // Инструкция
  out.push(h('h3.sect-title', {}, 'Помощь'));
  out.push(h('div.group.glass', {},
    h('details.disclosure', {},
      h('summary.row', {}, h('span.grow', {}, 'Как подключить Календарь'), h('span', { html: ICONS.chev })),
      h('div.block.howto', {}, calendarHowto(location.origin)))));
  return out;
}

const done = (r) => { if (r) snackbar(`Календарь: добавлено ${r.inserted}, обновлено ${r.patched}, удалено ${r.deleted}`); draw(); };
const fail = (e) => { snackbar(e?.message || 'Не получилось'); draw(); };

function connect() {
  const g = ctx.state.settings.gcal;
  // окно Google нужно открыть сразу по нажатию — поэтому согласие спрашиваем после входа
  signIn('').then(async () => {
    const ok = await confirmBox({
      title: 'Отправлять записи в Календарь?',
      text: 'В ваш Google Календарь будут уходить записи с датой. Событие может содержать текст записи, объём, адрес или объект, дату и время.\nОтключить можно здесь же.',
      ok: 'Включить', cancel: 'Не сейчас',
    });
    if (!ok) { await signOut(); draw(); return; }
    g.enabled = true;
    save();
    const r = await runSync();
    done(r);
  }, fail);
}

async function disconnect() {
  const g = ctx.state.settings.gcal;
  const ok = await confirmBox({ title: 'Отключить Календарь?', text: 'Уже созданные события останутся в Календаре. Новые изменения уходить перестанут, доступ приложения будет отозван.', ok: 'Отключить', danger: true });
  if (!ok) return;
  g.enabled = false;
  save();
  await signOut().catch(() => {});
  draw();
  snackbar('Календарь отключён');
}
