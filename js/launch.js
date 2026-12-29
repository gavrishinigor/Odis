// На обновлении нельзя смешивать новый HTML со старыми модулями из кэша 0.3.
const workers = navigator.serviceWorker;
const version = document.querySelector('meta[name="odis-version"]').content;
const dev = ['localhost', '127.0.0.1'].includes(location.hostname) && !new URLSearchParams(location.search).has('sw');

function isCurrent(controller, expected = version) {
  if (!controller) return Promise.resolve(false);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (ok) => { clearTimeout(timer); channel.port1.close(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 350);
    channel.port1.onmessage = (event) => finish(event.data === expected);
    try { controller.postMessage('odis-version', [channel.port2]); } catch { finish(false); }
  });
}

function waitForUpdate(registration, expected = version) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); workers.removeEventListener('controllerchange', check); };
    const check = () => { isCurrent(workers.controller, expected).then((ok) => { if (ok) { cleanup(); resolve(); } }); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Обновление не загрузилось')); }, 15000);
    workers.addEventListener('controllerchange', check);
    check();
    registration.update().catch(() => { /* старый контроллер не запускает новые модули */ });
  });
}

// An installed PWA usually resumes the existing page rather than navigating.
let checking = false, lastCheck = 0;
function idleForUpdate() {
  return document.visibilityState === 'visible' &&
    !document.activeElement?.matches('input,textarea,[contenteditable="true"]') &&
    (document.getElementById('micBtn')?.dataset.state || 'idle') === 'idle' &&
    document.getElementById('dock')?.dataset.pendingCapture !== 'true' &&
    document.getElementById('dock')?.dataset.asrPreparing !== 'true' &&
    document.getElementById('sheet')?.hidden !== false &&
    document.getElementById('captureMenu')?.hidden !== false &&
    document.getElementById('modal')?.hidden !== false &&
    document.getElementById('settings')?.hidden !== false;
}
async function checkRelease(force = false) {
  if (dev || checking || !idleForUpdate() || (!force && Date.now() - lastCheck < 15000)) return;
  checking = true; lastCheck = Date.now();
  try {
    const response = await fetch('js/version.js?odis-check=' + Date.now(), {cache:'no-store'});
    if (!response.ok) return;
    const expected = (await response.text()).match(/APP_VERSION\s*=\s*['"]([^'"]+)['"]/)?.[1];
    if (!expected || expected === version || !idleForUpdate()) return;
    if (workers) {
      const registration = await workers.register('sw.js', {updateViaCache:'none'});
      if (workers.controller && !await isCurrent(workers.controller, expected)) await waitForUpdate(registration, expected);
    }
    if (idleForUpdate()) location.replace(new URL('?v=' + encodeURIComponent(expected), location.href));
  } catch { /* offline or temporary update failure: retry when visible */ }
  finally { checking = false; }
}
function watchRelease() {
  if (dev) return;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkRelease(true); });
  window.addEventListener('pageshow', () => checkRelease(true));
  setInterval(checkRelease, 45000);
  checkRelease(true);
}
async function start() {
  if (workers && !dev) {
    const controller = workers.controller;
    if (controller) {
      if (!await isCurrent(controller)) {
        const registration = await workers.register('sw.js', { updateViaCache: 'none' });
        await waitForUpdate(registration);
        location.reload(); // также заменит таблицу стилей, загруженную до проверки
        return;
      }
    } else {
      workers.register('sw.js', { updateViaCache: 'none' }).catch(() => { /* онлайн-приложение доступно и без кэша */ });
    }
  }
  await import('./app.js?v=' + encodeURIComponent(version));
  watchRelease();
}

start().catch(() => {
  document.getElementById('app').hidden = true;
  document.getElementById('startupNotice').hidden = false;
});
