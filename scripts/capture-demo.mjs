// Renders the README media (docs/media/*), the demo textbook (demo/textbook.png) and the app
// icon (build/icon.png) with the real compositor. Sources are the in-app demo mode: a textbook
// page (demo/textbook.html) and an animated illustrated mascot instead of a webcam (demo/mascot.js).
//
//   npm run demo:capture
//
// Needs Google Chrome (or CHROME_PATH=/path/to/chrome) and ffmpeg with libwebp.
// Behind an authenticating proxy, HTTPS_PROXY is passed to the browser for Google Fonts.
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MEDIA = path.join(ROOT, 'docs', 'media');
const ORIGIN = 'http://localhost:5199'; // never hits the network: every request is answered from disk
const generated = new Map(); // /__demo/* files produced during this run

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg' };

function proxyFromEnv() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (!raw) return undefined;
  const u = new URL(raw);
  return { server: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
}

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  args: [
    '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--font-render-hinting=none',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', // a synthetic microphone for the level meters
  ],
  proxy: proxyFromEnv(),
});

async function newContext(options) {
  const ctx = await browser.newContext(options);
  await ctx.route(`${ORIGIN}/**`, async (route) => {
    const p = decodeURIComponent(new URL(route.request().url()).pathname);
    if (generated.has(p)) return route.fulfill({ body: generated.get(p), contentType: TYPES[path.extname(p)] });
    const file = path.join(ROOT, p === '/' ? 'index.html' : p);
    try {
      return route.fulfill({ body: await readFile(file), contentType: TYPES[path.extname(file)] ?? 'application/octet-stream' });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  });
  return ctx;
}

const save = async (name, b64) => {
  await writeFile(path.join(MEDIA, name), Buffer.from(b64, 'base64'));
  console.log('  ✓', name);
};

await mkdir(MEDIA, { recursive: true });
await mkdir(path.join(ROOT, 'build'), { recursive: true });

// ---------- 1. textbook page → image + positions of key phrases ----------
console.log('textbook page');
const bookCtx = await newContext({ viewport: { width: 1240, height: 1754 } });
const bookPage = await bookCtx.newPage();
await bookPage.goto(`${ORIGIN}/demo/textbook.html`);
await bookPage.evaluate(() => document.fonts.ready);
await bookPage.waitForTimeout(500);
const anchors = await bookPage.evaluate(() => {
  const r = (sel) => {
    const b = document.querySelector(sel).getBoundingClientRect();
    return { x: b.x / 1240, y: b.y / 1754, w: b.width / 1240, h: b.height / 1754 };
  };
  return {
    p1: r('#p1 .jp'), p5: r('#p5 .jp'), arigatou: r('#kw-arigatou'), sensei: r('#kw-sensei'), anna: r('#kw-anna'), d1: r('#d1'), d3: r('#d3'),
    // the footer is absolutely positioned, so check that the last exercise ends above it
    overflow: document.querySelector('.ex div:last-child').getBoundingClientRect().bottom + 16 - document.querySelector('.foot').getBoundingClientRect().top,
  };
});
if (anchors.overflow > 0) console.warn(`  ! textbook content is ${anchors.overflow}px taller than the page`);
generated.set('/__demo/textbook.png', await bookPage.screenshot({ type: 'png' }));
await writeFile(path.join(ROOT, 'demo', 'textbook.png'), generated.get('/__demo/textbook.png')); // used by the in-app demo mode
await bookCtx.close();

// ---------- 2. the studio with synthetic sources ----------
console.log('studio');
const ctx = await newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, permissions: ['microphone'] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.warn('  pageerror:', e.message));
await page.goto(`${ORIGIN}/index.html`);
await page.waitForFunction(() => window.studio);
await page.evaluate(() => document.fonts.ready);

await page.evaluate(async (anchors) => {
  // the same demo sources as the in-app demo mode (?demo): textbook page + mascot with its own matte
  const { createDemoSources } = await import('/src/demo.js');
  const { screen, camera } = await createDemoSources();
  await document.fonts.load('700 56px "Zen Maru Gothic"', '第3課あいさつ Приветствия日本語');
  const { comp, store } = window.studio;
  const ann = comp.annotations;

  // Deterministic time: the page's clock only moves when we render a frame.
  let now = performance.now();
  performance.now = () => now;
  const render = comp.render.bind(comp);
  comp.render = () => {}; // silence the live ticker
  comp.screen = screen;
  comp.camera = camera;

  const step = (ms = 50) => {
    now += ms;
    render(now);
  };
  const settle = (ms = 1600) => { for (let t = 0; t < ms; t += 33) step(33); };
  const toB64 = async (blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const grab = async (w = 1920, h = 1080, crop = null, type = 'image/jpeg', quality = 0.9) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    if (crop) g.drawImage(comp.canvas, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h);
    else g.drawImage(comp.canvas, 0, 0, w, h);
    return toB64(await c.convertToBlob({ type, quality }));
  };
  const center = (a) => ({ u: a.x + a.w / 2, v: a.y + a.h / 2 });
  const dialogueZoom = (z = 1.8) => ({ z, cx: anchors.d1.x - 0.012 + 1 / z / 2, cy: (anchors.d1.y + anchors.d3.y + anchors.d3.h) / 2 });
  const stroke = (tool, from, to, steps = 12, wobble = 0) => {
    ann.down(tool, from.u, from.v);
    for (let i = 1; i <= steps; i++) {
      const k = i / steps;
      ann.move(tool, from.u + (to.u - from.u) * k, from.v + (to.v - from.v) * k + Math.sin(k * 9) * wobble, now);
      step(40);
    }
    ann.up();
  };
  const ellipse = (a, steps = 26) => {
    const c = center(a);
    const rx = a.w / 2 + 0.02, ry = a.h / 2 + 0.01;
    ann.down('pen', c.u + rx, c.v);
    for (let i = 1; i <= steps; i++) {
      const ang = (i / steps) * Math.PI * 2.15;
      ann.move('pen', c.u + Math.cos(ang) * rx, c.v + Math.sin(ang) * ry, now);
      step(40);
    }
    ann.up();
  };
  const collage = async (cells, cols, cw, ch) => {
    const rows = Math.ceil(cells.length / cols);
    const c = new OffscreenCanvas(cols * cw, rows * ch);
    const g = c.getContext('2d');
    for (const [i, cell] of cells.entries()) {
      const x = (i % cols) * cw, y = Math.floor(i / cols) * ch;
      g.drawImage(cell.bitmap, x, y, cw, ch);
      g.font = '600 22px Inter, sans-serif';
      const tw = g.measureText(cell.label).width + 30;
      g.fillStyle = 'rgba(15, 14, 19, 0.78)';
      g.beginPath();
      g.roundRect(x + 18, y + ch - 58, tw, 40, 20);
      g.fill();
      g.fillStyle = '#fff';
      g.textBaseline = 'middle';
      g.fillText(cell.label, x + 33, y + ch - 38);
      g.strokeStyle = 'rgba(15, 14, 19, 0.9)';
      g.lineWidth = 4;
      g.strokeRect(x, y, cw, ch);
    }
    return toB64(await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 }));
  };
  const snapshot = async (crop) => {
    const c = new OffscreenCanvas(crop ? crop.w : 1920, crop ? crop.h : 1080);
    const g = c.getContext('2d');
    if (crop) g.drawImage(comp.canvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    else g.drawImage(comp.canvas, 0, 0);
    return c.transferToImageBitmap();
  };
  const reset = (overrides = {}) => {
    const base = {
      scene: 'lesson', tool: 'none',
      'bg.mode': 'aurora', 'bg.palette': 'sakura', 'bg.pattern': 'seigaiha',
      'card.padding': 64, 'card.radius': 18, 'card.shadow': true,
      'cam.shape': 'circle', 'cam.bg': 'original', 'cam.corner': 'br', 'cam.size': 300, 'cam.zoom': 1.2, 'cam.mirror': false, 'cam.ring': true,
      'overlay.show': false, 'overlay.title': '第3課 ・ あいさつ', 'overlay.subtitle': 'Приветствия · японский с нуля', 'overlay.channel': '',
    };
    for (const [k, v] of Object.entries({ ...base, ...overrides })) store.set(k, v);
    ann.clear();
    comp.resetZoom();
    Object.assign(comp.zoom, comp.zoomTarget);
    comp.titleP = store.data.overlay.show ? 1 : 0;
    comp.anim = null;
    settle(900);
  };
  window.__demo = { step, settle, grab, collage, snapshot, reset, stroke, ellipse, center, dialogueZoom, anchors, store, comp, ann, get now() { return now; } };
}, anchors);

const demo = (fn, arg) => page.evaluate(fn, arg);

// hero
console.log('hero');
await save('hero.jpg', await demo(async () => {
  const d = window.__demo;
  d.reset({ 'overlay.show': true });
  d.stroke('highlighter', { u: d.anchors.arigatou.x, v: d.center(d.anchors.arigatou).v }, { u: d.anchors.arigatou.x + d.anchors.arigatou.w, v: d.center(d.anchors.arigatou).v });
  d.store.set('tool', 'laser');
  const p = d.center(d.anchors.p1);
  for (let i = 0; i < 8; i++) { d.ann.move('laser', p.u - 0.14 + i * 0.012, p.v + 0.016, d.now); d.step(30); }
  return d.grab(1600, 900);
}));
generated.set('/__demo/hero.jpg', await readFile(path.join(MEDIA, 'hero.jpg')));

// backgrounds
console.log('backgrounds');
await save('backgrounds.jpg', await demo(async () => {
  const d = window.__demo;
  const cells = [];
  for (const [label, o] of [
    ['Аврора · Сакура · сэйгайха', { 'bg.palette': 'sakura', 'bg.pattern': 'seigaiha' }],
    ['Аврора · Матча · мидзутама', { 'bg.palette': 'matcha', 'bg.pattern': 'mizutama' }],
    ['Амбиент — фон продолжает учебник', { 'bg.mode': 'ambient', 'bg.pattern': 'none' }],
    ['Ночной Токио · гэнко-ёси', { 'bg.palette': 'tokyo', 'bg.pattern': 'genko' }],
  ]) {
    d.reset(o);
    cells.push({ label, bitmap: await d.snapshot() });
  }
  return d.collage(cells, 2, 800, 450);
}));

// camera styles (cropped around the camera)
console.log('camera styles');
await save('camera.jpg', await demo(async () => {
  const d = window.__demo;
  const crop = { x: 1920 - 1080, y: 1080 - 640, w: 1080, h: 640 };
  const cells = [];
  for (const [label, o] of [
    ['Круг с обводкой', { 'cam.shape': 'circle' }],
    ['Карточка · фон размыт', { 'cam.shape': 'rounded', 'cam.bg': 'blur', 'cam.size': 280 }],
    ['Без фона · свечение по контуру', { 'cam.shape': 'cutout', 'cam.size': 290 }],
  ]) {
    d.reset(o);
    cells.push({ label, bitmap: await d.snapshot(crop) });
  }
  return d.collage(cells, 3, 640, 379);
}));

// scenes
console.log('scenes');
await save('scenes.jpg', await demo(async () => {
  const d = window.__demo;
  const cells = [];
  for (const [label, scene, o] of [
    ['1 · Урок', 'lesson', {}],
    ['2 · Только экран', 'screen', {}],
    ['3 · Камера', 'camera', { 'cam.shape': 'cutout', 'overlay.show': true }],
    ['4 · Пополам', 'split', {}],
  ]) {
    d.reset({ scene, ...o });
    cells.push({ label, bitmap: await d.snapshot() });
  }
  return d.collage(cells, 2, 800, 450);
}));

// drawing + zoom
console.log('annotations');
await save('annotate.jpg', await demo(async () => {
  const d = window.__demo;
  d.reset({ scene: 'screen' });
  const a = d.anchors;
  Object.assign(d.comp.zoomTarget, d.dialogueZoom());
  d.settle(1500);
  d.stroke('highlighter', { u: a.anna.x, v: d.center(a.anna).v + 0.003 }, { u: a.anna.x + a.anna.w, v: d.center(a.anna).v + 0.003 }, 14);
  d.ellipse(a.sensei);
  d.store.set('tool', 'laser');
  const p = { u: a.d3.x + a.d3.w * 0.3, v: d.center(a.d3).v };
  for (let i = 0; i < 9; i++) { d.ann.move('laser', p.u - 0.05 + i * 0.008, p.v - 0.01 + i * 0.002, d.now); d.step(30); }
  return d.grab(1600, 900);
}));

// animated tour → frames → animated WebP
console.log('animation');
const frameDir = await mkdtemp(path.join(process.env.DEMO_TMP || os.tmpdir(), 'lesson-studio-frames-'));
const FPS = 20, SECONDS = 10.5;
await demo(() => window.__demo.reset({}));
for (let f = 0; f < FPS * SECONDS; f++) {
  const b64 = await demo(async ({ f, FPS }) => {
    const d = window.__demo, a = d.anchors, t = f / FPS;
    const at = (s) => Math.abs(t - s) < 0.5 / FPS;
    if (f === 0) d.store.set('tool', 'laser');
    if (t < 1.6) {
      const k = t / 1.6;
      const from = d.center(a.p1), to = d.center(a.p5);
      d.ann.move('laser', from.u - 0.08 + Math.sin(k * 6) * 0.04, from.v + (to.v - from.v) * k, d.now);
    }
    if (at(1.6)) { d.ann.leave(); d.store.set('tool', 'none'); d.store.set('overlay.show', true); }
    if (at(2.6)) d.ann.down('highlighter', a.arigatou.x, d.center(a.arigatou).v);
    if (t > 2.6 && t < 3.3) d.ann.move('highlighter', a.arigatou.x + a.arigatou.w * ((t - 2.6) / 0.7), d.center(a.arigatou).v, d.now);
    if (at(3.3)) d.ann.up();
    if (at(4.0)) d.store.set('scene', 'split');
    if (at(5.4)) d.store.set('scene', 'camera');
    if (at(6.8)) {
      d.store.set('scene', 'screen');
      Object.assign(d.comp.zoomTarget, d.dialogueZoom());
    }
    const c = d.center(a.sensei), rx = a.sensei.w / 2 + 0.02, ry = a.sensei.h / 2 + 0.01;
    if (at(7.6)) d.ann.down('pen', c.u + rx, c.v);
    if (t > 7.6 && t < 8.5) {
      const ang = ((t - 7.6) / 0.9) * Math.PI * 2.15;
      d.ann.move('pen', c.u + Math.cos(ang) * rx, c.v + Math.sin(ang) * ry, d.now);
    }
    if (at(8.5)) d.ann.up();
    if (at(9.3)) {
      d.store.set('scene', 'lesson');
      d.comp.resetZoom();
      d.store.set('overlay.show', false);
      d.ann.clear();
    }
    d.step(1000 / FPS);
    return d.grab(960, 540, null, 'image/jpeg', 0.92);
  }, { f, FPS });
  await writeFile(path.join(frameDir, `f${String(f).padStart(4, '0')}.jpg`), Buffer.from(b64, 'base64'));
}
execFileSync('ffmpeg', [
  '-v', 'error', '-y', '-framerate', String(FPS), '-i', path.join(frameDir, 'f%04d.jpg'),
  '-vf', 'scale=880:-1:flags=lanczos', '-c:v', 'libwebp_anim', '-quality', '72', '-compression_level', '6', '-loop', '0',
  path.join(MEDIA, 'tour.webp'),
]);
await rm(frameDir, { recursive: true, force: true });
console.log('  ✓ tour.webp');

// the full app UI, mid-recording (a real MediaRecorder session and a synthetic microphone)
console.log('app UI');
await demo(() => {
  const d = window.__demo;
  d.reset({ 'overlay.show': true, 'bg.pattern': 'seigaiha' });
  d.stroke('highlighter', { u: d.anchors.arigatou.x, v: d.center(d.anchors.arigatou).v }, { u: d.anchors.arigatou.x + d.anchors.arigatou.w, v: d.center(d.anchors.arigatou).v });
  const { recorder, mixer, chapters } = window.studio;
  mixer.resume();
  recorder.start(new MediaStream([d.comp.canvas.captureStream(30).getVideoTracks()[0], mixer.track]), {
    mimeType: '', videoBitsPerSecond: 4e6, writable: null, fileName: 'demo.webm', ownedTracks: [],
  });
  recorder.startedAt -= 768_000; // pretend we're 12:48 into the lesson
  chapters.reset();
  for (const [t, name] of [[0, 'Вступление'], [72, 'Ключевые фразы'], [245, 'Диалог'], [450, 'Грамматика: A は B です'], [648, 'Упражнения']]) chapters.add(t, name);
});
await page.click('#btnMic');
await page.waitForFunction(() => document.querySelector('#btnMic').classList.contains('on'), null, { timeout: 8000 })
  .catch(async () => console.warn('  ! microphone did not start:', await page.evaluate(() => document.querySelector('#toasts').innerText)));
await page.waitForTimeout(800);
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(MEDIA, 'app.jpg'), type: 'jpeg', quality: 88 });
console.log('  ✓ app.jpg');
const chaptersCard = page.locator('details', { has: page.locator('#chapters') });
await chaptersCard.scrollIntoViewIfNeeded();
await chaptersCard.screenshot({ path: path.join(MEDIA, 'chapters.png') });
console.log('  ✓ chapters.png');

// mini remote: render the Document-PiP panel into an iframe
await page.evaluate(async () => {
  const iframe = document.createElement('iframe');
  iframe.id = 'miniShot';
  iframe.style.cssText = 'position:fixed;left:20px;top:80px;width:380px;height:362px;border:0;z-index:99;background:#0f0e13';
  iframe.srcdoc = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>';
  await new Promise((resolve) => { iframe.onload = resolve; document.body.append(iframe); });
  // Chrome's own documentPictureInPicture is a read-only accessor, so redefine it
  Object.defineProperty(window, 'documentPictureInPicture', { configurable: true, value: { requestWindow: async () => iframe.contentWindow } });
  document.querySelector('#btnPip').click();
  await new Promise((r) => setTimeout(r, 500));
  // the live ticker is paused in this script, so mirror the preview once by hand
  const mini = iframe.contentDocument.querySelector('canvas');
  mini.getContext('2d').drawImage(window.__demo.comp.canvas, 0, 0, mini.width, mini.height);
});
await page.waitForTimeout(700);
await page.locator('#miniShot').screenshot({ path: path.join(MEDIA, 'mini.png') });
console.log('  ✓ mini.png');
await ctx.close();

// ---------- 3. banner & icon ----------
console.log('banner & icon');
const art = await newContext({ viewport: { width: 1280, height: 400 }, deviceScaleFactor: 2 });
const artPage = await art.newPage();
await artPage.goto(`${ORIGIN}/demo/banner.html`);
await artPage.waitForFunction(() => window.__ready);
await artPage.screenshot({ path: path.join(MEDIA, 'banner.jpg'), type: 'jpeg', quality: 90 });
console.log('  ✓ banner.jpg');
await art.close();
const iconCtx = await newContext({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
const iconPage = await iconCtx.newPage();
await iconPage.goto(`${ORIGIN}/demo/icon.html`);
await iconPage.waitForFunction(() => window.__ready);
await iconPage.screenshot({ path: path.join(ROOT, 'build', 'icon.png'), omitBackground: true });
await cp(path.join(ROOT, 'build', 'icon.png'), path.join(MEDIA, 'icon.png'));
console.log('  ✓ build/icon.png');
await iconCtx.close();

await browser.close();
console.log('done →', path.relative(ROOT, MEDIA));
