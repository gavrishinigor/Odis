// На обновлении нельзя смешивать новый HTML со старыми модулями из кэша 0.3.
const workers = navigator.serviceWorker;
const version = document.querySelector('meta[name="odis-version"]').content;
const dev = ['localhost', '127.0.0.1'].includes(location.hostname) && !new URLSearchParams(location.search).has('sw');

function isCurrent(controller) {
  if (!controller) return Promise.resolve(false);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (ok) => { clearTimeout(timer); channel.port1.close(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 350);
    channel.port1.onmessage = (event) => finish(event.data === version);
    try { controller.postMessage('odis-version', [channel.port2]); } catch { finish(false); }
  });
}

function waitForUpdate(registration) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); workers.removeEventListener('controllerchange', check); };
    const check = () => { isCurrent(workers.controller).then((ok) => { if (ok) { cleanup(); resolve(); } }); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Обновление не загрузилось')); }, 15000);
    workers.addEventListener('controllerchange', check);
    check();
    registration.update().catch(() => { /* старый контроллер не запускает новые модули */ });
  });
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
  await import('./app.js');
}

start().catch(() => {
  document.getElementById('app').hidden = true;
  document.getElementById('startupNotice').hidden = false;
});
