// Lesson Studio — desktop shell (Electron).
//
// The studio itself is the very same web app. This file only adds what a browser can't do:
//  • a window/screen picker with system audio (ScreenCaptureKit on macOS),
//  • global hotkeys that work while the textbook window has focus,
//  • saving recordings straight to ~/Movies/Lesson Studio without dialogs,
//  • an always-on-top mini remote, offline assets, no tab throttling.
import {
  app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, powerSaveBlocker, protocol, session, shell,
  systemPreferences,
} from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isMac = process.platform === 'darwin';
const FAKE_MEDIA = process.env.LESSON_STUDIO_FAKE_MEDIA === '1'; // automated tests only
const REPO = 'https://github.com/ShacoTustra/lesson-studio';

app.setName('Lesson Studio');

// System audio on macOS: Electron's `audio: 'loopback'` is documented as Windows-only, but
// Chromium can capture it through ScreenCaptureKit (macOS 13+) when these features are on.
// Same approach as the `electron-audio-loopback` package.
if (isMac) {
  app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride');
}
if (FAKE_MEDIA) app.commandLine.appendSwitch('use-fake-device-for-media-stream'); // fake camera/mic

// Serve the app from app://studio/… — a secure context, so camera/screen APIs and ES modules work.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.tflite': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const GLOBAL_SHORTCUTS = [
  ['Alt+Shift+R', 'rec'],
  ['Alt+Shift+P', 'pause'],
  ['Alt+Shift+M', 'marker'],
  ['Alt+Shift+T', 'title'],
  ['Alt+Shift+A', 'player'],
  ['Alt+Shift+1', 'scene', 'lesson'],
  ['Alt+Shift+2', 'scene', 'screen'],
  ['Alt+Shift+3', 'scene', 'camera'],
  ['Alt+Shift+4', 'scene', 'split'],
];

const OWN_WINDOW_TITLES = ['Lesson Studio'];

let win = null;
let pendingPick = null;
let lastPick = null; // { id, at } — lets the renderer retry without audio silently

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  app.setAboutPanelOptions({
    applicationName: 'Lesson Studio',
    applicationVersion: app.getVersion(),
    credits: 'Студия записи видеоуроков. Open source, MIT.',
    website: REPO,
  });
  registerProtocol();
  registerPermissions();
  registerDisplayMedia();
  registerRecordingIpc();
  createWindow();
  registerShortcuts();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => globalShortcut.unregisterAll());

function createWindow() {
  win = new BrowserWindow({
    width: 1520,
    height: 960,
    minWidth: 1100,
    minHeight: 720,
    title: 'Lesson Studio',
    backgroundColor: '#0f0e13',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 22 },
    webPreferences: {
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false, // keep rendering while the textbook window covers us
    },
  });
  win.loadURL('app://studio/index.html');

  // The mini remote is opened by the page with window.open(); make it a floating panel.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'lesson-studio-mini') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 380,
          height: 380,
          minWidth: 300,
          minHeight: 300,
          alwaysOnTop: true,
          fullscreenable: false,
          minimizable: false,
          title: 'Lesson Studio — пульт',
          backgroundColor: '#0f0e13',
          webPreferences: { backgroundThrottling: false },
        },
      };
    }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => {
    child.setAlwaysOnTop(true, 'floating');
    if (isMac) child.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  });

  // The page blocks unload while recording; ask instead of silently refusing to close.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Продолжить запись', 'Закрыть'],
      defaultId: 0,
      cancelId: 0,
      message: 'Идёт запись урока',
      detail: 'Если закрыть сейчас, запись оборвётся. Уже записанная часть останется в папке «Фильмы → Lesson Studio».',
    });
    if (choice === 1) event.preventDefault();
  });
  // If the page process dies (out of memory, a Chromium CHECK…), don't leave a frozen window:
  // close the recording file so everything written so far is safe, log why, reload the studio.
  win.webContents.on('render-process-gone', async (_e, details) => {
    const files = [...openFiles.values()].map((f) => f.file);
    await logLine({ event: 'render-process-gone', ...details, openFiles: files, metrics: metrics() });
    for (const id of [...openFiles.keys()]) await closeRecording(id).catch(() => {});
    if (!win || win.isDestroyed()) return;
    const saved = files.length ? `\n\nЗапись до этого момента сохранена:\n${files.join('\n')}` : '';
    await dialog.showMessageBox(win, {
      type: 'error',
      message: 'Студия неожиданно перезапускается',
      detail: `Причина: ${details.reason} (код ${details.exitCode}).${saved}\n\nЖурнал для разработчика: ${logFile()}`,
      buttons: ['Перезапустить студию'],
    });
    win.webContents.reload();
  });
  win.webContents.on('unresponsive', () => logLine({ event: 'unresponsive', metrics: metrics() }));
  win.webContents.on('responsive', () => logLine({ event: 'responsive' }));
  win.on('closed', () => (win = null));
}

function registerProtocol() {
  protocol.handle('app', async (request) => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(pathname)));
    if (!file.startsWith(ROOT + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      const body = await fs.readFile(file);
      return new Response(body, { headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function registerPermissions() {
  const allowed = new Set(['media', 'display-capture', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'fileSystem']);
  session.defaultSession.setPermissionRequestHandler(async (_wc, permission, callback, details) => {
    if (!allowed.has(permission)) return callback(false);
    if (permission === 'media' && isMac) {
      // trigger the macOS camera/microphone prompts (needs the Info.plist usage strings)
      const types = details.mediaTypes ?? [];
      let ok = true;
      if (types.includes('video')) ok = (await systemPreferences.askForMediaAccess('camera')) && ok;
      if (types.includes('audio')) ok = (await systemPreferences.askForMediaAccess('microphone')) && ok;
      return callback(ok);
    }
    callback(true);
  });
}

function registerDisplayMedia() {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        const opts = { thumbnailSize: { width: 480, height: 300 }, fetchWindowIcons: true };
        let sources = await desktopCapturer.getSources({ ...opts, types: ['window', 'screen'] });
        // Window enumeration can fail as a whole (e.g. X11 without a window manager) — offer screens then.
        if (!sources.length) sources = await desktopCapturer.getSources({ ...opts, types: ['screen'] });
        if (isMac && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
          explainScreenPermission();
          return callback(null);
        }
        const list = sources.filter((s) => !OWN_WINDOW_TITLES.some((t) => s.name.startsWith(t)));
        let id;
        if (!request.audioRequested && lastPick && Date.now() - lastPick.at < 15_000) id = lastPick.id;
        else id = await pickSource(list);
        const source = list.find((s) => s.id === id);
        if (!source) return callback(null);
        lastPick = { id, at: Date.now() };
        const streams = { video: source };
        if (request.audioRequested && process.platform !== 'linux') streams.audio = 'loopback';
        callback(streams);
      } catch (e) {
        console.error('display media request failed', e);
        callback(null);
      }
    },
    { useSystemPicker: false },
  );
}

/** Ask the page to show its own picker; resolves with the chosen source id or null. */
function pickSource(sources) {
  if (FAKE_MEDIA) return Promise.resolve(sources[0]?.id ?? null);
  return new Promise((resolve) => {
    pendingPick?.(null);
    pendingPick = resolve;
    win?.webContents.send(
      'picker:show',
      sources.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.id.startsWith('screen:') ? 'screen' : 'window',
        thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
      })),
    );
  });
}
ipcMain.on('picker:choice', (_e, id) => {
  const resolve = pendingPick;
  pendingPick = null;
  resolve?.(id ?? null);
});

function explainScreenPermission() {
  const choice = dialog.showMessageBoxSync(win, {
    type: 'info',
    buttons: ['Открыть настройки', 'Позже'],
    defaultId: 0,
    message: 'Нужно разрешение на запись экрана',
    detail:
      'Откройте «Системные настройки → Конфиденциальность и безопасность → Запись экрана и системного звука», ' +
      'включите Lesson Studio и перезапустите приложение.',
  });
  if (choice === 0) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
}

// ---------- recordings: streamed straight into ~/Movies/Lesson Studio ----------
const openFiles = new Map();
let fileSeq = 0;

// ---------- diagnostics log: ~/Library/Logs/Lesson Studio/recording.log on macOS ----------
const logFile = () => path.join(app.getPath('logs'), 'recording.log');
let logReady = null;
async function logLine(entry) {
  try {
    logReady ??= fs.mkdir(path.dirname(logFile()), { recursive: true });
    await logReady;
    await fs.appendFile(logFile(), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch { /* diagnostics must never break recording */ }
}
/** Memory per process (MB): browser, renderer(s), GPU… — shows which one grows. */
function metrics() {
  return app.getAppMetrics().map((m) => `${m.type}:${Math.round(m.memory.workingSetSize / 1024)}MB`).join(' ');
}

async function closeRecording(id) {
  const f = openFiles.get(id);
  if (!f) return;
  openFiles.delete(id);
  await f.handle.close();
}
const recordingsDir = () => path.join(app.getPath('videos'), 'Lesson Studio');

async function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const candidate = path.join(dir, i === 1 ? name : `${base} (${i})${ext}`);
    try {
      await fs.access(candidate);
    } catch {
      return candidate;
    }
  }
}

function registerRecordingIpc() {
  ipcMain.handle('rec:open', async (_e, name) => {
    const dir = recordingsDir();
    await fs.mkdir(dir, { recursive: true });
    const safe = String(name).replace(/[/\\:*?"<>|]/g, '-').slice(0, 120) || 'урок.mp4';
    const file = await uniquePath(dir, safe);
    const handle = await fs.open(file, 'w');
    const id = ++fileSeq;
    openFiles.set(id, { handle, file });
    return { id, path: file, name: path.basename(file) };
  });
  ipcMain.handle('rec:write', async (_e, id, bytes) => {
    const f = openFiles.get(id);
    if (!f) throw new Error('file is not open');
    await f.handle.write(bytes);
  });
  ipcMain.handle('rec:close', (_e, id) => closeRecording(id));
  ipcMain.handle('rec:log', (_e, entry) => logLine({ ...entry, metrics: metrics() }));
  ipcMain.handle('rec:show-log', () => shell.showItemInFolder(logFile()));
  // While recording, keep macOS from napping the app (App Nap throttles hidden apps:
  // timers, encoding and disk writes would slow down behind the textbook window).
  let blocker = null;
  ipcMain.handle('rec:keep-awake', (_e, on) => {
    if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!on && blocker !== null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
  });
  ipcMain.handle('rec:folder', async () => {
    await fs.mkdir(recordingsDir(), { recursive: true });
    return shell.openPath(recordingsDir());
  });
  ipcMain.handle('reveal', (_e, file) => shell.showItemInFolder(file));
  ipcMain.handle('shortcuts', () => GLOBAL_SHORTCUTS.map(([accel, action, value]) => ({ accel, action, value })));
}

function registerShortcuts() {
  const failed = [];
  for (const [accel, action, value] of GLOBAL_SHORTCUTS) {
    const ok = globalShortcut.register(accel, () => win?.webContents.send('command', action, value));
    if (!ok) failed.push(accel);
  }
  if (failed.length) console.warn('global shortcuts already taken by another app:', failed.join(', '));
}
