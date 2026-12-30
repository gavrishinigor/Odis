// Проверка оболочки PWA: версия sw = версия приложения, все файлы кэша существуют,
// пути в manifest относительные (GitHub Pages живёт в подпапке /Odis/), в коде нет ключей.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '../js/version.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

test('версия service worker совпадает с версией приложения', () => {
  const m = read('sw.js').match(/const VERSION = '([^']+)'/);
  assert.equal(m?.[1], APP_VERSION);
  assert.equal(read('index.html').match(/name="odis-version" content="([^"]+)"/)?.[1], APP_VERSION);
});

test('все файлы оболочки из sw.js существуют, и все js-модули в кэше', () => {
  const sw = read('sw.js');
  const list = [...sw.matchAll(/^\s+'([^']+)',$/gm)].map((m) => m[1]).filter((p) => p !== './');
  for (const p of list) assert.ok(existsSync(join(ROOT, p)), `нет файла ${p}`);
  const walk = (d) => readdirSync(join(ROOT, d)).flatMap((f) => (statSync(join(ROOT, d, f)).isDirectory() ? walk(`${d}/${f}`) : [`${d}/${f}`]));
  for (const js of walk('js')) assert.ok(list.includes(js), `${js} не в кэше sw.js`);
});

test('manifest: относительные пути, иконки на месте', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  for (const k of ['start_url', 'scope', 'id']) assert.ok(!m[k].startsWith('/'), `${k} должен быть относительным`);
  for (const i of m.icons) {
    assert.ok(!i.src.startsWith('/'));
    assert.ok(existsSync(join(ROOT, i.src)), `нет иконки ${i.src}`);
  }
  assert.equal(m.display, 'standalone');
});

test('index.html: относительные пути, поля ввода не мельче 16px', () => {
  const html = read('index.html');
  for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) assert.ok(!m[1].startsWith('/'), `абсолютный путь ${m[1]}`);
  const css = read('css/app.css');
  for (const m of css.matchAll(/font-size:\s*(\d+)px/g)) assert.ok(+m[1] >= 11);
  assert.match(css, /\.dock-input[^}]*font-size: 16px/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(html, /viewport-fit=cover/);
});

test('в коде нет ключей и токенов', () => {
  const files = ['index.html', 'sw.js', 'manifest.webmanifest', ...readdirSync(join(ROOT, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`),
    ...readdirSync(join(ROOT, 'js/core')).map((f) => `js/core/${f}`)];
  for (const f of files) assert.doesNotMatch(read(f), /sk-[A-Za-z0-9_-]{16,}/, `похоже на ключ в ${f}`);
});

test('на главной отдельная кнопка текста и прямой микрофон в нижней навигации', () => {
  const html = read('index.html');
  assert.match(html, /id="openSettings"[^>]+aria-controls="settingsMenu"/);
  assert.match(html, /id="addToggle"[^>]+aria-controls="captureMenu"/);
  assert.match(html, /id="captureMenu"[^>]*hidden[\s\S]*id="dockInput"[\s\S]*<nav class="odis-nav"[\s\S]*id="micBtn"/);
  assert.match(html, /id="fFolder"/);
});

test('все js-файлы приложения синтаксически корректны (модули для браузера)', async () => {
  const { execFileSync } = await import('node:child_process');
  const walk = (d) => readdirSync(join(ROOT, d)).flatMap((f) => (statSync(join(ROOT, d, f)).isDirectory() ? walk(`${d}/${f}`) : [`${d}/${f}`]));
  for (const f of [...walk('js'), 'sw.js']) {
    try { execFileSync(process.execPath, ['--check', join(ROOT, f)], { stdio: 'pipe' }); }
    catch (e) { assert.fail(`${f}: ${String(e.stderr).split('\n').slice(0, 5).join(' ')}`); }
  }
});

test('единый экран без старых обоев: безопасная зона и независимая прокрутка списка', () => {
  const html = read('index.html');
  const css = read('css/app.css');
  assert.doesNotMatch(html, /id="(?:bg|rain|dayLayer)"/);
  assert.doesNotMatch(read('js/app.js'), /loadBg|applyBg/);
  assert.match(css, /--nav-bottom:max\(6px,calc\(var\(--sab\) - 10px\)\)/);
  assert.match(css, /top:var\(--odis-visible-top,0px\)/);
  assert.match(read('js/app.js'), /vv\?\.offsetTop/);
  assert.match(css, /#app #monthAgenda[^}]*overflow-y:auto/);
  assert.match(css, /html,body[^}]*overscroll-behavior:none/);
  assert.match(css, /month-agenda-panel \.card:last-child[^}]*border:1px solid/);
});

test('один тип записей, один обработчик голосового и текстового ввода', () => {
  const html = read('index.html');
  const app = read('js/app.js');
  assert.match(html, /id="navTasks"[\s\S]*?<span>Записи<\/span>/);
  assert.doesNotMatch(html, /<span>Задачи<\/span>|Задача или заметка/);
  assert.match(app, /prepareUnifiedRecords/);
  assert.match(app, /applyUnifiedRecords/);
  assert.doesNotMatch(app, /handleText\(/);
});

test('iPhone standalone restores original full frame outside editors', async () => {
  const {viewportFrame}=await import('../js/ui.js');
  const values={platform:'ios',mode:'standalone',visibleHeight:785,visibleOffset:0,innerHeight:785,screenWidth:390,screenHeight:844,portrait:true};
  assert.deepEqual(viewportFrame(values),{height:844,top:0,bottom:844,keyboard:false});
  assert.deepEqual(viewportFrame({...values,allowFullFrame:false}),{height:785,top:0,bottom:785,keyboard:false});
  assert.deepEqual(viewportFrame({...values,mode:'browser'}),{height:785,top:0,bottom:785,keyboard:false});
  assert.deepEqual(viewportFrame({...values,visibleHeight:455,editing:true}),{height:455,top:0,bottom:455,keyboard:true});
  assert.match(read('css/app.css'), /#app \.quick-dock \{\s*position:absolute;top:auto;bottom:0/);
});
test('PWA rechecks release on resume without changing user storage', () => {
  assert.match(read('js/launch.js'),/visibilitychange/);
  assert.match(read('js/launch.js'),/odis-check/);
  assert.match(read('sw.js'),/url\.searchParams\.has\('odis-check'\)/);
});

test('двойной тап не меняет размеры рабочего стола, одиночный и прокрутка сохраняются',async()=>{
  const {closeTap}=await import('../js/ui.js');
  assert.equal(closeTap(null,{x:10,y:20,at:100}),false);
  assert.equal(closeTap({x:10,y:20,at:100},{x:13,y:22,at:320}),true);
  assert.equal(closeTap({x:10,y:20,at:100},{x:50,y:22,at:320}),false);
  assert.equal(closeTap({x:10,y:20,at:100},{x:12,y:22,at:500}),false);
  assert.match(read('js/app.js'),/vv\.scale > 1\.025/);
  assert.match(read('css/app.css'),/--nav-bottom:max\(20px/);
});

test('локальная диктовка использует единственный собственный источник',()=>{
  const worker=read('js/sherpa-worker.js');
  const app=read('js/app.js');
  assert.match(worker,/OfflineRecognizer/);
  assert.match(worker,/url\.origin!==self\.location\.origin/);
  assert.match(app,/localTranscribe\(/);
  assert.doesNotMatch(app,/new NativeSpeechRecorder|await transcribe\(/);
  assert.match(read('sw.js'),/ASR_CACHE/);
  assert.match(read('.github/workflows/pages.yml'),/python3 tools\/fetch-asr\.py/);
  assert.match(read('.github/workflows/pages.yml'),/icons asr _site/);
  assert.match(read('tools/fetch-asr.py'),/d7a9a9a270802d340627375529a63cc9acb22d188736031b1090a596534aa096/);
  assert.match(read('js/pcm-recorder.js'),/AudioWorkletNode/);
});

test('keyboard frame stays stable through blur, offset, and delayed dismissal',async()=>{
  const {viewportFrame}=await import('../js/ui.js');
  const v={platform:'ios',mode:'standalone',visibleHeight:410,visibleOffset:76,innerHeight:785,screenWidth:390,screenHeight:844,restingHeight:844,editing:true};
  assert.deepEqual(viewportFrame(v),{height:410,top:76,bottom:486,keyboard:true});
  assert.deepEqual(viewportFrame({...v,editing:false,wasKeyboard:true}),{height:410,top:76,bottom:486,keyboard:true});
  assert.deepEqual(viewportFrame({...v,visibleHeight:785,visibleOffset:0,editing:false,wasKeyboard:true}),{height:844,top:0,bottom:844,keyboard:false});
  assert.deepEqual(viewportFrame({...v,platform:'android',mode:'browser',visibleOffset:0}),{height:410,top:0,bottom:410,keyboard:true});
  assert.deepEqual(viewportFrame({...v,platform:'desktop',mode:'browser',visibleHeight:500,visibleOffset:0,innerHeight:500,restingHeight:500}),{height:500,top:0,bottom:500,keyboard:false});
});
test('manual editor has independent scrolling, reachable buttons, and one frame controller',()=>{
  const html=read('index.html'),css=read('css/app.css'),app=read('js/app.js');
  assert.match(html,/id="sheetFields"/);
  assert.match(html,/id="sheetDone"/);
  assert.match(html,/id="dockDone"/);
  assert.match(css,/\.sheet-fields[^}]+overflow-y:auto/);
  assert.match(css,/#sheet\s*\{[^}]+max-height:calc\(100%/);
  assert.doesNotMatch(app,/fitKeyboard/);
  assert.doesNotMatch(css,/var\(--keyboard/);
  assert.match(read('js/launch.js'),/captureMenu/);
});

test('iOS old root geometry at rest, editor measured frame',async()=>{
  const {viewportFrame}=await import('../js/ui.js');
  const v={platform:'ios',mode:'standalone',visibleHeight:785,visibleOffset:0,innerHeight:785,screenWidth:390,screenHeight:844,portrait:true};
  const f=viewportFrame({...v,allowFullFrame:false});
  assert.equal(f.bottom,785);
  assert.equal(f.height,785);
  assert.equal(viewportFrame({...v,visibleHeight:844,innerHeight:844}).bottom,844);
  assert.equal(viewportFrame({...v,visibleHeight:844,allowFullFrame:false}).bottom,785);
  assert.equal(viewportFrame({...v,innerHeight:844,allowFullFrame:false}).bottom,785);
  assert.equal(viewportFrame(v).bottom,844);
  assert.match(read('css/app.css'),/data-full-frame="true"[^}]+height:var\(--odis-visible-height/);
  assert.match(read('js/app.js'),/document\.elementFromPoint/);
  assert.match(read('js/app.js'),/fullFrameRejected = true/);
  assert.match(read('css/app.css'),/data-native-gap="true"[^}]+--nav-bottom:max\(6px/);
  assert.match(read('css/app.css'),/html\[data-platform="ios"\]\s*\{height:var\(--odis-visible-bottom/);
});


test('iOS install does not request deprecated translucent status-bar mode', () => {
  const html=read('index.html'),manifest=JSON.parse(read('manifest.webmanifest'));
  assert.doesNotMatch(html,/apple-mobile-web-app-status-bar-style/);
  assert.match(html,/viewport-fit=cover/);
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.theme_color,'#091931');
  assert.equal(manifest.background_color,'#091931');
  assert.match(html,/name="theme-color" content="#091931"/);
  assert.match(read('js/theme.js'),/#091931/);
});

test('ресурсы оформления доступны без сети, версии оболочки и пакета согласованы', () => {
  const sw = read('sw.js');
  const css = read('css/app.css');
  for (const asset of ['paper.jpg', 'ink.svg', 'caveat.ttf']) {
    assert.ok(css.includes(asset));
    assert.ok(sw.includes("'css/" + asset + "'"));
  }
  assert.ok(read('css/OFL.txt').includes('SIL OPEN FONT LICENSE'));
  assert.equal(JSON.parse(read('package.json')).version, APP_VERSION);
  for (const path of ['css/app.css', 'js/launch.js']) {
    assert.ok(read('index.html').includes(path + '?v=' + APP_VERSION));
  }
});
