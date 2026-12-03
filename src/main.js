import { Store } from './state.js';
import { Background, PALETTES } from './backgrounds.js';
import { PersonSegmenter } from './segmenter.js';
import { Annotations } from './annotations.js';
import { Compositor } from './compositor.js';
import { W, H } from './layout.js';
import { FrameSource } from './sources.js';
import { AudioMixer } from './audio.js';
import { Recorder, pickMimeType, describeMime, extensionFor } from './recorder.js';
import { Chapters } from './chapters.js';
import { MiniPanel } from './pip.js';
import { createDemoSources } from './demo.js';
import { clamp, formatTime } from './utils.js';

const $ = (sel) => document.querySelector(sel);

const store = new Store();
const S = store.data; // live object, mutated in place by store.set()

/** Present only inside the Electron app (see electron/preload.cjs). */
const desktop = window.desktop ?? null;
if (desktop) document.body.classList.add('desktop', `desktop-${desktop.platform}`);

const canvas = $('#stage');
const segmenter = new PersonSegmenter();
const annotations = new Annotations();
const background = new Background(W, H);
const comp = new Compositor(canvas, { store, background, segmenter, annotations });
const mixer = new AudioMixer();
const recorder = new Recorder();
const chapters = new Chapters();
const player = $('#player');
mixer.attachPlayer(player);
const mini = new MiniPanel({ onAction: handleAction, onKey: onKeyDown });

let micStream = null;
let playerUrl = '';
let countdownActive = false;
let stopping = false;
let lastLogAt = 0;
let savedPath = null;

// expose for debugging from the console
window.studio = { store, comp, mixer, recorder, chapters, segmenter };

// ============ render loop ============
// Driven by a Worker timer: unlike requestAnimationFrame it keeps ticking when the
// studio window is hidden behind the textbook, so the recording never freezes.
function createTicker(fps, fn) {
  const code = 'let id; onmessage = (e) => { clearInterval(id); id = setInterval(() => postMessage(0), 1000 / e.data); };';
  const worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  worker.onmessage = () => fn(performance.now());
  worker.postMessage(fps);
  return { setFps: (f) => worker.postMessage(f) };
}

// If a frame takes longer than the tick interval (slow machine), skip ticks so the main
// thread always keeps some idle time for clicks and keys instead of freezing the UI.
let nextRenderAt = 0;
const ticker = createTicker(S.rec.fps, (now) => {
  if (now < nextRenderAt) return;
  comp.render(now);
  mini.mirror(canvas);
  const cost = performance.now() - now;
  nextRenderAt = now + Math.max(500 / S.rec.fps, cost * 1.6);
});

// ============ toasts ============
function toast(message, type = 'info', ms = 4500, action = null) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.append(message);
  if (action) {
    const b = document.createElement('button');
    b.className = 'btn btn-small';
    b.textContent = action.label;
    b.addEventListener('click', () => {
      action.run();
      el.remove();
    });
    el.append(b);
  }
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

// ============ settings ⇄ controls ============
function buildSwatches() {
  const box = $('#paletteSwatches');
  for (const p of Object.values(PALETTES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.value = p.id;
    b.title = p.name;
    b.style.background = `linear-gradient(135deg, ${p.colors[0]}, ${p.colors[1]} 50%, ${p.colors[2]})`;
    box.append(b);
  }
}

function bindControls() {
  document.querySelectorAll('[data-key]').forEach((el) => {
    const key = el.dataset.key;
    if (el.classList.contains('seg')) {
      el.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-value]');
        if (b) store.set(key, b.dataset.value);
      });
    } else if (el.type === 'checkbox') {
      el.addEventListener('change', () => store.set(key, el.checked));
    } else if (el.type === 'range' || el.dataset.type === 'number') {
      el.addEventListener('input', () => store.set(key, Number(el.value)));
    } else {
      el.addEventListener('input', () => store.set(key, el.value));
    }
  });
}

function formatOutput(el, v) {
  if (el.dataset.format === 'x') return `${Number(v).toFixed(2)}×`;
  if (el.dataset.format === 'px') return `${v}px`;
  return String(v);
}

function syncControl(key) {
  const v = store.get(key);
  document.querySelectorAll(`[data-key="${key}"]`).forEach((el) => {
    if (el.classList.contains('seg')) {
      el.querySelectorAll('button[data-value]').forEach((b) => b.classList.toggle('active', b.dataset.value === v));
    } else if (el.type === 'checkbox') {
      el.checked = !!v;
    } else if (document.activeElement !== el || el.type === 'range') {
      el.value = String(v);
    }
  });
  document.querySelectorAll(`[data-out="${key}"]`).forEach((el) => (el.textContent = formatOutput(el, v)));
}

function syncAll() {
  const keys = new Set([...document.querySelectorAll('[data-key]')].map((el) => el.dataset.key));
  keys.forEach(syncControl);
}

const needsSegmentation = () => S.cam.shape === 'cutout' || S.cam.bg !== 'original';

function maybeLoadSegmenter() {
  if (!needsSegmentation() || segmenter.status !== 'idle' || comp.camera?.matte) return;
  segmenter.load().then(
    () => toast('Нейросеть для камеры готова'),
    (e) => toast(`Не удалось загрузить нейросеть: ${e.message}. Нужен интернет при первом запуске.`, 'error', 7000),
  );
}

store.on((path, value) => {
  syncControl(path);
  switch (path) {
    case 'scene':
    case 'cam.corner':
    case 'cam.shape':
      comp.animate();
      break;
    case 'audio.micGain': mixer.setGain('mic', value); break;
    case 'audio.screenGain': mixer.setGain('screen', value); break;
    case 'audio.playerGain': mixer.setGain('player', value); break;
    case 'audio.monitor': mixer.setMonitor(value); break;
    case 'audio.enhance': mixer.setEnhance(value); break;
    case 'audio.noiseSuppression':
    case 'audio.echoCancellation':
      if (micStream) startMic();
      break;
    case 'rec.fps': ticker.setFps(value); break;
    case 'tool': canvas.className = `tool-${value}`; break;
    case 'overlay.title':
    case 'overlay.subtitle':
      loadFonts();
      break;
    case 'overlay.show':
      $('#btnTitle').classList.toggle('active', value);
      break;
  }
  if (path === 'cam.shape' || path === 'cam.bg') maybeLoadSegmenter();
});

function loadFonts() {
  const text = `${S.overlay.title}${S.overlay.subtitle}${S.overlay.channel}АБВ abc`;
  for (const f of ['700 56px "Zen Maru Gothic"', '500 30px "Zen Maru Gothic"']) {
    document.fonts.load(f, text).catch(() => {});
  }
}

// ============ sources ============
const DISPLAY_OPTIONS = {
  video: {
    displaySurface: 'window',
    frameRate: { ideal: 30, max: 60 },
    // the card is ~1600px wide in a 1080p frame; 2560 keeps text crisp (even zoomed) without 4K cost
    width: { max: 2560 },
    height: { max: 1600 },
    cursor: 'always',
  },
  audio: { suppressLocalAudioPlayback: false, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  selfBrowserSurface: 'exclude',
  surfaceSwitching: 'include',
  systemAudio: 'include',
  monitorTypeSurfaces: 'include',
  preferCurrentTab: false,
};

let pickerChoseSource = false;

async function requestDisplay() {
  const options = { ...DISPLAY_OPTIONS, audio: S.audio.captureSystem ? DISPLAY_OPTIONS.audio : false };
  pickerChoseSource = false;
  try {
    return await navigator.mediaDevices.getDisplayMedia(options);
  } catch (e) {
    // The window was chosen but audio failed to start (e.g. system audio unsupported) → retry silently without it.
    const userCancelled = desktop ? !pickerChoseSource : e.name === 'NotAllowedError' || e.name === 'AbortError';
    if (!options.audio || userCancelled) throw e;
    toast('Звук экрана недоступен — подключаю без звука', 'error', 6000);
    return navigator.mediaDevices.getDisplayMedia({ ...options, audio: false });
  }
}

async function toggleScreen() {
  if (comp.screen && !comp.screen.demo) return stopScreen(); // a demo source gets replaced by the real one
  try {
    const stream = await requestDisplay();
    const src = new FrameSource(stream, { onEnded: () => comp.screen === src && stopScreen() });
    comp.screen = src;
    mixer.setScreenStream(stream);
    annotations.clear();
    comp.resetZoom();
    comp.animate();
  } catch (e) {
    if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') toast(`Не удалось захватить экран: ${e.message}`, 'error');
  }
  updateSourcesUI();
}

async function toggleDemo() {
  if (comp.screen?.demo || comp.camera?.demo) {
    if (comp.screen?.demo) stopScreen();
    if (comp.camera?.demo) stopCamera();
    return;
  }
  try {
    const { screen, camera } = await createDemoSources();
    comp.screen?.stop();
    comp.camera?.stop();
    mixer.setScreenStream(null);
    comp.screen = screen;
    comp.camera = camera;
    annotations.clear();
    comp.resetZoom();
    comp.animate();
    toast('Демо: нарисованный учебник и маскот вместо экрана и камеры. Попробуйте сцены 1–4, фоны, лазер и зум.', 'info', 7000);
  } catch (e) {
    toast(`Не удалось открыть демо: ${e.message}`, 'error');
  }
  updateSourcesUI();
}

function stopScreen() {
  comp.screen?.stop();
  comp.screen = null;
  mixer.setScreenStream(null);
  annotations.clear();
  comp.animate();
  updateSourcesUI();
}

async function startCamera() {
  const id = S.devices.cam;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: id ? { exact: id } : undefined,
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 30 },
      },
    });
    comp.camera?.stop();
    const src = new FrameSource(stream, { onEnded: () => comp.camera === src && stopCamera() });
    comp.camera = src;
    comp.animate();
    maybeLoadSegmenter();
    refreshDevices();
  } catch (e) {
    if (e.name === 'OverconstrainedError' && id) {
      store.set('devices.cam', '');
      return startCamera();
    }
    toast(`Камера недоступна: ${e.message}`, 'error');
  }
  updateSourcesUI();
}

function stopCamera() {
  comp.camera?.stop();
  comp.camera = null;
  comp.animate();
  updateSourcesUI();
}

async function startMic() {
  const id = S.devices.mic;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: id ? { exact: id } : undefined,
        echoCancellation: S.audio.echoCancellation,
        noiseSuppression: S.audio.noiseSuppression,
        autoGainControl: false,
        channelCount: 1,
        sampleRate: 48000,
      },
    });
    micStream?.getTracks().forEach((t) => t.stop());
    micStream = stream;
    mixer.setMicStream(stream);
    mixer.resume();
    refreshDevices();
  } catch (e) {
    if (e.name === 'OverconstrainedError' && id) {
      store.set('devices.mic', '');
      return startMic();
    }
    toast(`Микрофон недоступен: ${e.message}`, 'error');
  }
  updateSourcesUI();
}

function stopMic() {
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  mixer.setMicStream(null);
  updateSourcesUI();
}

async function refreshDevices() {
  const list = await navigator.mediaDevices.enumerateDevices();
  const fill = (sel, kind, current) => {
    const devices = list.filter((d) => d.kind === kind && d.deviceId);
    sel.replaceChildren(
      new Option('по умолчанию', ''),
      ...devices.map((d, i) => new Option(d.label || `Устройство ${i + 1}`, d.deviceId)),
    );
    sel.value = devices.some((d) => d.deviceId === current) ? current : '';
  };
  fill($('#camSelect'), 'videoinput', S.devices.cam);
  fill($('#micSelect'), 'audioinput', S.devices.mic);
}

function updateSourcesUI() {
  $('#btnScreen').classList.toggle('on', !!comp.screen);
  $('#btnCam').classList.toggle('on', !!comp.camera);
  $('#btnMic').classList.toggle('on', !!micStream);
  const scr = comp.screen;
  $('#screenInfo').textContent = !scr
    ? 'не подключён'
    : scr.demo
      ? 'демо-учебник'
      : scr.ready
        ? `${scr.width}×${scr.height} · ${scr.hasAudio ? 'со звуком' : 'без звука'}`
        : 'подключается…';
  $('#btnDemo').classList.toggle('active', !!(scr?.demo || comp.camera?.demo));
}

// ============ recording ============
const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
};

function countdown(n) {
  const el = $('#countdown');
  return new Promise((resolve) => {
    const step = () => {
      if (n === 0) {
        el.textContent = '';
        return resolve();
      }
      el.textContent = n--;
      setTimeout(step, 800);
    };
    step();
  });
}

async function startRecording() {
  if (countdownActive || recorder.state !== 'idle') return;
  mixer.resume();
  const mimeType = pickMimeType();
  const ext = extensionFor(mimeType);
  let fileName = `урок-${stamp()}.${ext}`;
  let sink = null; // { write(blob), close() }
  savedPath = null;
  if (desktop) {
    try {
      const f = await desktop.recording.open(fileName);
      sink = {
        write: async (blob) => desktop.recording.write(f.id, new Uint8Array(await blob.arrayBuffer())),
        close: () => desktop.recording.close(f.id),
      };
      fileName = f.name;
      savedPath = f.path;
    } catch (e) {
      toast(`Не получилось создать файл (${e.message}). Видео скачается после остановки.`, 'error');
    }
  } else if (S.rec.toDisk && 'showSaveFilePicker' in window) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName,
        startIn: 'videos',
        types: [{ description: 'Видео', accept: { [mimeType.split(';')[0] || 'video/webm']: [`.${ext}`] } }],
      });
      const writable = await handle.createWritable();
      sink = { write: (blob) => writable.write(blob), close: () => writable.close() };
      fileName = handle.name;
    } catch (e) {
      if (e.name === 'AbortError') return;
      toast(`Не получилось открыть файл (${e.message}). Видео скачается после остановки.`, 'error');
    }
  }
  countdownActive = true;
  await countdown(3);
  countdownActive = false;

  const videoTrack = canvas.captureStream(S.rec.fps).getVideoTracks()[0];
  try {
    recorder.start(new MediaStream([videoTrack, mixer.track]), {
      mimeType,
      videoBitsPerSecond: S.rec.bitrate * 1_000_000,
      sink,
      fileName,
      ownedTracks: [videoTrack],
    });
    desktop?.recording.keepAwake?.(true);
    lastLogAt = 0;
    logRecording('start', {
      mimeType, bitrate: S.rec.bitrate, fps: S.rec.fps, scene: S.scene, camShape: S.cam.shape, camBg: S.cam.bg,
      screen: comp.screen ? `${comp.screen.width}x${comp.screen.height}` : null, camera: !!comp.camera, file: fileName,
    });
  } catch (e) {
    videoTrack.stop();
    await sink?.close().catch(() => {});
    toast(`Запись не запустилась: ${e.message}`, 'error');
    return;
  }
  chapters.reset();
  chapters.add(0, 'Вступление');
}

async function stopRecording() {
  if (recorder.state === 'idle' || stopping) return;
  stopping = true;
  const duration = Math.round(recorder.elapsed);
  const written = recorder.writer?.writtenBytes ?? 0;
  const res = await recorder.stop().finally(() => {
    stopping = false;
    desktop?.recording.keepAwake?.(false);
  });
  if (!res) return;
  logRecording('stop', {
    duration,
    fileMB: Math.round((recorder.writer?.writtenBytes ?? written) / 2 ** 20),
    error: res.error ? String(res.error.message ?? res.error) : null,
  });
  const reveal = desktop && res.savedToDisk && savedPath ? { label: 'Показать', run: () => desktop.reveal(savedPath) } : null;
  toast(res.savedToDisk ? `Сохранено: ${res.fileName}` : `Видео скачано: ${res.fileName}`, 'info', 8000, reveal);
  if (res.error) toast(`Были проблемы с записью на диск: ${res.error.message}`, 'error', 8000);
  if (chapters.items.length > 1) toast('Не забудьте скопировать главы для описания на YouTube', 'info', 6000);
}

function toggleRecording() {
  if (countdownActive) return;
  return recorder.state === 'idle' ? startRecording() : stopRecording();
}

function togglePause() {
  if (recorder.state === 'recording') recorder.pause();
  else if (recorder.state === 'paused') recorder.resume();
}

function addMarker() {
  if (recorder.state === 'idle') return toast('Главы отмечаются во время записи');
  const t = recorder.elapsed;
  chapters.add(t);
  toast(`Глава ${chapters.items.length} — ${formatTime(t)}`, 'info', 2000);
}

function updateRecUI() {
  const st = recorder.state;
  const rec = $('#btnRec');
  rec.classList.toggle('active', st !== 'idle');
  rec.querySelector('.label').textContent = st === 'idle' ? 'Запись' : 'Стоп';
  $('#btnPause').disabled = st === 'idle';
  $('#btnPause .label').textContent = st === 'paused' ? 'Продолжить' : 'Пауза';
  $('#btnMarker').disabled = st === 'idle';
  $('#recBadge').className = `rec-badge ${st === 'recording' ? 'on' : st === 'paused' ? 'paused' : ''}`;
  $('#recBadge').textContent = st === 'paused' ? '❚❚ ПАУЗА' : '● REC';
  updateStatus();
}
recorder.addEventListener('state', updateRecUI);

// The disk path is watched so a slow or failing disk can never silently eat all memory.
const mb = (bytes) => `${Math.round(bytes / 1024 / 1024)} МБ`;
/** Desktop: a line in ~/Library/Logs/Lesson Studio/recording.log (with memory of every process). */
function logRecording(event, extra = {}) {
  if (!desktop?.recording.log) return;
  const w = recorder.writer;
  desktop.recording.log({
    event,
    elapsed: Math.round(recorder.elapsed),
    writtenMB: w ? Math.round(w.writtenBytes / 2 ** 20) : null,
    pendingMB: w ? Math.round(w.pendingBytes / 2 ** 20) : null,
    secondsSinceData: Math.round(recorder.secondsSinceData),
    chunks: recorder.chunkCount ?? 0,
    heapMB: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 2 ** 20),
    ...extra,
  }).catch(() => {});
}

recorder.addEventListener('backlog', (e) => {
  logRecording('backlog', { bytes: e.detail.bytes });
  toast(
    e.detail.inMemory
      ? `Запись держится в памяти (${mb(e.detail.bytes)}). Для длинных уроков включите «Писать сразу в файл на диске».`
      : `Диск не успевает за записью: в памяти ждёт ${mb(e.detail.bytes)}. Если так продолжится, запись остановится и сохранится сама.`,
    'error',
    9000,
  );
});
recorder.addEventListener('overload', (e) => {
  const why = e.detail.reason === 'stall' ? 'видео копилось в памяти и не попадало на диск' : 'диск не успевал';
  toast(`Запись остановлена, чтобы студия не упала: ${why} (≈${mb(e.detail.bytes)}). Всё записанное сохраняется.`, 'error', 20000);
  logRecording('overload', { reason: e.detail.reason ?? 'backlog', bytes: e.detail.bytes });
  stopRecording();
});
recorder.addEventListener('stall', (e) => {
  toast(`Видео ${e.detail.seconds} с не попадает на диск и копится в памяти. Если так продолжится, запись остановится и сохранится сама.`, 'error', 12000);
  logRecording('stall', e.detail);
});
recorder.addEventListener('failure', (e) => {
  logRecording('failure', { error: String(e.detail.error?.message ?? e.detail.error) });
  toast(`Не получается писать на диск (${e.detail.error?.message ?? e.detail.error}). Запись остановлена, записанная часть сохранена.`, 'error', 15000);
  stopRecording();
});

function updateStatus() {
  const time = formatTime(recorder.elapsed);
  const timer = $('#timer');
  timer.textContent = time;
  timer.className = `timer ${recorder.state === 'idle' ? '' : recorder.state}`;
  mini.update({ recState: recorder.state, time, scene: S.scene, titleOn: S.overlay.show, playing: !player.paused });
  const badge = $('#segStatus');
  const seg = { loading: ['загрузка нейросети…', 'warn'], ready: ['нейросеть готова', 'ok'], error: ['нейросеть: ошибка', 'warn'] }[segmenter.status];
  badge.textContent = seg && needsSegmentation() ? seg[0] : '';
  badge.className = `badge ${seg?.[1] ?? ''}`;
  updateSourcesUI(); // frame size of the shared window can change (window resized)
  if (recorder.state !== 'idle' && performance.now() - lastLogAt > 30_000) {
    lastLogAt = performance.now();
    logRecording('tick');
  }
  const w = recorder.writer;
  $('#recStats').textContent =
    recorder.state !== 'idle' && w
      ? `Записано на диск: ${(w.writtenBytes / 1024 ** 3).toFixed(2)} ГБ · ждёт записи: ${Math.round(w.pendingBytes / 1024 ** 2)} МБ`
      : '';
}
setInterval(updateStatus, 250);

// ============ chapters ============
function renderChapters() {
  const ol = $('#chapters');
  ol.replaceChildren(
    ...chapters.items.map((c) => {
      const li = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = formatTime(c.t);
      const input = document.createElement('input');
      input.type = 'text';
      input.value = c.name;
      input.addEventListener('input', () => chapters.rename(c.id, input.value));
      const del = document.createElement('button');
      del.textContent = '✕';
      del.title = 'Удалить главу';
      del.addEventListener('click', () => chapters.remove(c.id));
      li.append(time, input, del);
      return li;
    }),
  );
  $('#chapterWarn').textContent = chapters.warnings().join(' · ');
  $('#btnCopyChapters').disabled = !chapters.items.length;
}
chapters.addEventListener('change', renderChapters);

$('#btnCopyChapters').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(chapters.toText());
    toast('Главы скопированы — вставьте в описание видео');
  } catch {
    toast('Не удалось скопировать. Выделите текст вручную.', 'error');
  }
});

// ============ listening player ============
function playerToggle() {
  if (!playerUrl) return toast('Сначала откройте аудиофайл в блоке «Аудирование»');
  mixer.resume();
  if (player.paused) player.play();
  else player.pause();
}

function playerSkip(d) {
  if (!playerUrl || !player.duration) return;
  player.currentTime = clamp(player.currentTime + d, 0, player.duration);
}

function updatePlayerUI() {
  const d = player.duration || 0;
  $('#plSeek').value = d ? String(Math.round((player.currentTime / d) * 1000)) : '0';
  $('#plTime').textContent = `${formatTime(player.currentTime)} / ${formatTime(d)}`;
  $('#plPlay').firstChild.textContent = player.paused ? '▶ Play ' : '❚❚ Пауза ';
}

$('#playerFile').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (!f) return;
  if (playerUrl) URL.revokeObjectURL(playerUrl);
  playerUrl = URL.createObjectURL(f);
  player.src = playerUrl;
  player.defaultPlaybackRate = player.playbackRate = Number($('#plRate').value);
  $('#playerName').textContent = f.name;
});
for (const ev of ['timeupdate', 'play', 'pause', 'loadedmetadata', 'ended']) player.addEventListener(ev, updatePlayerUI);
$('#plPlay').addEventListener('click', playerToggle);
$('#plBack').addEventListener('click', () => playerSkip(-5));
$('#plFwd').addEventListener('click', () => playerSkip(5));
$('#plRate').addEventListener('change', (e) => (player.defaultPlaybackRate = player.playbackRate = Number(e.target.value)));
$('#plSeek').addEventListener('input', (e) => {
  if (player.duration) player.currentTime = (Number(e.target.value) / 1000) * player.duration;
});

// ============ background image ============
$('#bgFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    background.setImage(await createImageBitmap(f));
    store.set('bg.mode', 'image');
  } catch (err) {
    toast(`Не удалось открыть картинку: ${err.message}`, 'error');
  }
});

// ============ drawing & zoom on the preview ============
let drag = null;
const toComp = (e) => {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
};

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const p = toComp(e);
  const src = comp.compToSource(p.x, p.y);
  if (!src?.inside) return;
  canvas.setPointerCapture(e.pointerId);
  if (S.tool === 'none') {
    drag = p;
    canvas.style.cursor = 'grabbing';
  } else {
    annotations.down(S.tool, src.u, src.v);
  }
});
canvas.addEventListener('pointermove', (e) => {
  const p = toComp(e);
  if (drag) {
    comp.panBy(p.x - drag.x, p.y - drag.y);
    drag = p;
    return;
  }
  const src = comp.compToSource(p.x, p.y);
  if (src && (src.inside || annotations.current)) annotations.move(S.tool, src.u, src.v, performance.now());
  else annotations.leave();
});
const endPointer = () => {
  drag = null;
  canvas.style.cursor = '';
  annotations.up();
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => annotations.leave());
canvas.addEventListener(
  'wheel',
  (e) => {
    const p = toComp(e);
    const src = comp.compToSource(p.x, p.y);
    if (!src?.inside) return;
    e.preventDefault();
    comp.zoomAround(src.u, src.v, Math.exp(-e.deltaY * 0.002));
  },
  { passive: false },
);

// ============ buttons, mini panel, hotkeys ============
const toggleTool = (tool) => store.set('tool', S.tool === tool ? 'none' : tool);
const toggleTitle = () => store.set('overlay.show', !S.overlay.show);
const SCENES = ['lesson', 'screen', 'camera', 'split'];

$('#btnScreen').addEventListener('click', toggleScreen);
$('#btnDemo').addEventListener('click', toggleDemo);
$('#btnCam').addEventListener('click', () => (comp.camera && !comp.camera.demo ? stopCamera() : startCamera()));
$('#btnMic').addEventListener('click', () => (micStream ? stopMic() : startMic()));
$('#camSelect').addEventListener('change', (e) => {
  store.set('devices.cam', e.target.value);
  if (comp.camera) startCamera();
});
$('#micSelect').addEventListener('change', (e) => {
  store.set('devices.mic', e.target.value);
  if (micStream) startMic();
});
$('#btnRec').addEventListener('click', toggleRecording);
$('#btnPause').addEventListener('click', togglePause);
$('#btnMarker').addEventListener('click', addMarker);
$('#btnClear').addEventListener('click', () => annotations.clear());
$('#btnZoomReset').addEventListener('click', () => comp.resetZoom());
$('#btnTitle').addEventListener('click', toggleTitle);
$('#btnPip').addEventListener('click', async () => {
  if (!MiniPanel.supported) return toast('Мини-пульт работает в Google Chrome 116+', 'error');
  try {
    if (mini.isOpen) mini.close();
    else await mini.open();
    updateStatus();
  } catch (e) {
    toast(`Не удалось открыть мини-пульт: ${e.message}`, 'error');
  }
});

function handleAction(action, value) {
  switch (action) {
    case 'rec': toggleRecording(); break;
    case 'pause': togglePause(); break;
    case 'marker': addMarker(); break;
    case 'scene': store.set('scene', value); break;
    case 'title': toggleTitle(); break;
    case 'player': playerToggle(); break;
  }
  updateStatus();
}

function onKeyDown(e) {
  const t = e.target;
  const typing = t.closest?.('input, textarea, select, [contenteditable="true"]') && !['range', 'checkbox'].includes(t.type);
  if (typing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (!$('#picker').hidden) return; // the source picker handles its own keys
  // e.code is layout-independent: works with Russian or Japanese input too
  switch (e.code) {
    case 'KeyR': toggleRecording(); break;
    case 'Space': togglePause(); break;
    case 'KeyM': addMarker(); break;
    case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4':
      store.set('scene', SCENES[Number(e.code.at(-1)) - 1]);
      break;
    case 'KeyT': toggleTitle(); break;
    case 'KeyL': toggleTool('laser'); break;
    case 'KeyH': toggleTool('highlighter'); break;
    case 'KeyD': toggleTool('pen'); break;
    case 'Escape': store.set('tool', 'none'); break;
    case 'KeyC': annotations.clear(); break;
    case 'Digit0': comp.resetZoom(); break;
    case 'KeyP': playerToggle(); break;
    case 'BracketLeft': playerSkip(-5); break;
    case 'BracketRight': playerSkip(5); break;
    default: return;
  }
  e.preventDefault();
  updateStatus();
}
document.addEventListener('keydown', onKeyDown);

// mouse clicks shouldn't leave focus on buttons (Space would "click" them again)
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('button');
  if (b && e.detail > 0) b.blur();
});
document.addEventListener('pointerdown', () => mixer.resume());

window.addEventListener('beforeunload', (e) => {
  if (recorder.state !== 'idle') {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ============ meters ============
const meters = [['#meterMic', 'mic'], ['#meterScreen', 'screen'], ['#meterPlayer', 'player'], ['#meterMaster', 'master']]
  .map(([sel, name]) => [$(sel), name]);
(function drawMeters() {
  for (const [el, name] of meters) el.style.width = `${(mixer.level(name) * 100).toFixed(1)}%`;
  requestAnimationFrame(drawMeters);
})();

// ============ init ============
buildSwatches();
bindControls();
syncAll();
mixer.setGain('mic', S.audio.micGain);
mixer.setGain('screen', S.audio.screenGain);
mixer.setGain('player', S.audio.playerGain);
mixer.setMonitor(S.audio.monitor);
mixer.setEnhance(S.audio.enhance);
canvas.className = `tool-${S.tool}`;
loadFonts();
renderChapters();
updateRecUI();
updateSourcesUI();
refreshDevices().catch(() => {});
navigator.mediaDevices?.addEventListener('devicechange', () => refreshDevices().catch(() => {}));
maybeLoadSegmenter();

// ============ desktop shell (Electron) ============
function showPicker(sources) {
  const box = $('#picker');
  const grid = $('#pickerGrid');
  let kind = 'window';
  const close = (id) => {
    box.hidden = true;
    document.removeEventListener('keydown', onEsc, true);
    pickerChoseSource = !!id;
    desktop.choosePickerSource(id);
  };
  const onEsc = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    close(null);
  };
  const render = () => {
    $('#pickerTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === kind));
    grid.replaceChildren(
      ...sources.filter((s) => s.kind === kind).map((s) => {
        const b = document.createElement('button');
        b.className = 'pick';
        let thumb;
        if (s.thumb) {
          thumb = document.createElement('img');
          thumb.src = s.thumb;
          thumb.alt = '';
        } else {
          thumb = document.createElement('div');
          thumb.textContent = s.kind === 'screen' ? '🖥' : '🪟';
        }
        thumb.className = 'thumb';
        const name = document.createElement('div');
        name.className = 'name';
        if (s.icon) {
          const icon = document.createElement('img');
          icon.src = s.icon;
          icon.alt = '';
          name.append(icon);
        }
        const label = document.createElement('span');
        label.textContent = s.name;
        name.append(label);
        b.append(thumb, name);
        b.addEventListener('click', () => close(s.id));
        return b;
      }),
    );
  };
  $('#pickerTabs').onclick = (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    kind = b.dataset.value;
    render();
  };
  $('#pickerCancel').onclick = () => close(null);
  if (!sources.some((s) => s.kind === 'window')) kind = 'screen';
  render();
  box.hidden = false;
  document.addEventListener('keydown', onEsc, true);
}

if (desktop) {
  desktop.onCommand((action, value) => handleAction(action, value));
  desktop.onPickerRequest(showPicker);
  $('#btnRecFolder').addEventListener('click', () => desktop.openRecordingsFolder());
  $('#btnRecLog').addEventListener('click', () => desktop.recording.showLog());
}

if (new URLSearchParams(location.search).has('demo')) toggleDemo();

const mime = pickMimeType();
$('#formatInfo').textContent =
  `Формат: ${describeMime(mime)}` +
  (desktop || 'showSaveFilePicker' in window ? '' : ' · прямая запись на диск недоступна в этом браузере');
if (!desktop && (!('MediaStreamTrackProcessor' in window) || !MiniPanel.supported)) {
  toast('Лучше всего Lesson Studio работает в Google Chrome на компьютере', 'info', 7000);
}
