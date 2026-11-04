import { makeCanvas, hexToRgb, rgba, rgbToHsl, hslToRgb, clamp } from './utils.js';

/** colors[0..2] — moving blobs, colors[3] — base fill. */
const RAW_PALETTES = {
  sakura: { name: 'Сакура', colors: ['#ffb3c7', '#f48fb1', '#c9b0ff', '#fff0f4'], accent: '#e8487a', ink: '#3b2230' },
  matcha: { name: 'Матча', colors: ['#cde8a4', '#93c47d', '#f6eccb', '#eef5df'], accent: '#4c8a4a', ink: '#24321f' },
  yuyake: { name: 'Закат', colors: ['#ff9a8b', '#ff6a88', '#ffd29d', '#ffe8de'], accent: '#ef4f5f', ink: '#3a1f1f' },
  fuji: { name: 'Фудзи', colors: ['#9ec5ff', '#c4e4ff', '#8f9cf5', '#eef5ff'], accent: '#3b6fd8', ink: '#1d2a44' },
  washi: { name: 'Васи', colors: ['#efe0c4', '#e3cfae', '#f7eedf', '#f4ebda'], accent: '#c0392b', ink: '#3a2e22' },
  tokyo: { name: 'Ночной Токио', colors: ['#6a2fb8', '#e0457b', '#2146a8', '#120d2a'], accent: '#ff5fa2', ink: '#f6f2ff' },
};

export const PALETTES = Object.fromEntries(
  Object.entries(RAW_PALETTES).map(([id, p]) => [
    id,
    { ...p, id, rgb: p.colors.map(hexToRgb), accentRgb: hexToRgb(p.accent), inkRgb: hexToRgb(p.ink) },
  ]),
);

export const paletteOf = (settings) => PALETTES[settings.bg.palette] || PALETTES.sakura;

const BLOBS = [
  { c: 0, x: 0.15, y: 0.2, r: 0.75, sx: 0.11, sy: 0.07, p: 0 },
  { c: 1, x: 0.85, y: 0.3, r: 0.7, sx: 0.08, sy: 0.12, p: 1.3 },
  { c: 2, x: 0.6, y: 0.9, r: 0.8, sx: 0.09, sy: 0.06, p: 2.6 },
  { c: 0, x: 0.3, y: 0.85, r: 0.55, sx: 0.13, sy: 0.1, p: 4.1 },
];

export class Background {
  constructor(W, H) {
    this.W = W;
    this.H = H;
    // Smooth backgrounds are rendered at low resolution and upscaled: cheap and silky.
    this.low = makeCanvas(192, 108);
    this.lowCtx = this.low.getContext('2d');
    this.amb = makeCanvas(96, 54);
    this.ambCtx = this.amb.getContext('2d');
    this.ambFresh = true;
    this.sample = makeCanvas(16, 9);
    this.sampleCtx = this.sample.getContext('2d', { willReadFrequently: true });
    this.adaptive = null; // { current: rgb[4], target: rgb[4], lastSample }
    this.patternCanvas = null;
    this.patternKey = '';
    this.grain = makeGrain();
    this.grainPattern = null;
    this.image = null;
    this.imageCanvas = null;
    this.imageKey = '';
  }

  setImage(bitmap) {
    this.image = bitmap;
    this.imageKey = '';
  }

  draw(ctx, { t, dt, s, screen }) {
    const pal = paletteOf(s);
    const mode = s.bg.mode;
    if (mode === 'ambient' && screen) this.#drawAmbient(ctx, screen);
    else if (mode === 'adaptive' && screen) this.#drawAurora(ctx, this.#adaptiveColors(screen, pal, dt, t), t);
    else if (mode === 'solid') this.#drawSolid(ctx, s.bg.solid);
    else if (mode === 'image' && this.image) this.#drawImage(ctx, s.bg.imageBlur);
    else this.#drawAurora(ctx, pal.rgb, t);

    if (mode !== 'ambient') this.ambFresh = true;
    if (s.bg.pattern !== 'none') this.#drawPattern(ctx, s.bg.pattern);
    this.#drawGrain(ctx);
  }

  #drawAurora(ctx, colors, t) {
    const c = this.lowCtx, w = this.low.width, h = this.low.height;
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = rgba(colors[3]);
    c.fillRect(0, 0, w, h);
    for (const b of BLOBS) {
      const cx = (b.x + 0.18 * Math.sin(t * b.sx + b.p)) * w;
      const cy = (b.y + 0.16 * Math.cos(t * b.sy + b.p * 1.7)) * h;
      const r = b.r * w;
      const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, rgba(colors[b.c], 0.85));
      g.addColorStop(1, rgba(colors[b.c], 0));
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.low, 0, 0, this.W, this.H);
  }

  /** Blurred, slowly blended continuation of the visible screen area (like YouTube ambient mode). */
  #drawAmbient(ctx, screen) {
    const a = this.ambCtx, w = this.amb.width, h = this.amb.height;
    const { img, w: sw, h: sh, crop } = screen;
    a.save();
    a.globalAlpha = this.ambFresh ? 1 : 0.12;
    a.filter = 'blur(3px) saturate(1.35)';
    a.drawImage(img, crop.x * sw, crop.y * sh, crop.w * sw, crop.h * sh, -8, -8, w + 16, h + 16);
    a.restore();
    this.ambFresh = false;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.amb, 0, 0, this.W, this.H);
    // gentle vignette so the card stands out
    const g = ctx.createRadialGradient(this.W / 2, this.H / 2, this.H * 0.3, this.W / 2, this.H / 2, this.W * 0.75);
    g.addColorStop(0, 'rgba(10, 8, 20, 0.05)');
    g.addColorStop(1, 'rgba(10, 8, 20, 0.35)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.W, this.H);
  }

  /** Four colours taken from the corners of the screen, softened and slowly animated. */
  #adaptiveColors(screen, pal, dt, t) {
    if (!this.adaptive) this.adaptive = { current: pal.rgb.map((c) => [...c]), target: pal.rgb, lastSample: -1 };
    const A = this.adaptive;
    if (t - A.lastSample > 0.5) {
      A.lastSample = t;
      const { img, w: sw, h: sh, crop } = screen;
      const c = this.sampleCtx;
      c.drawImage(img, crop.x * sw, crop.y * sh, crop.w * sw, crop.h * sh, 0, 0, 16, 9);
      const d = c.getImageData(0, 0, 16, 9).data;
      const avg = (x0, y0, x1, y1) => {
        const acc = [0, 0, 0];
        let n = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          const i = (y * 16 + x) * 4;
          acc[0] += d[i]; acc[1] += d[i + 1]; acc[2] += d[i + 2]; n++;
        }
        return acc.map((v) => v / n);
      };
      const quads = [avg(0, 0, 8, 5), avg(8, 0, 16, 5), avg(8, 4, 16, 9), avg(0, 4, 8, 9)];
      const meanL = quads.reduce((sum, q) => sum + rgbToHsl(q)[2], 0) / 4;
      const dark = meanL < 0.35;
      A.target = quads.map((q, i) => {
        let [hh, ss, ll] = rgbToHsl(q);
        // nearly-grey pages (white textbook) get a hint of the palette hue so it isn't dull
        if (ss < 0.12) [hh, ss] = rgbToHsl(pal.rgb[i % 3]).slice(0, 2).map((v, k) => (k === 1 ? v * 0.6 : v));
        ss = clamp(ss, 0.25, 0.7);
        ll = dark ? clamp(ll, 0.12, 0.32) : clamp(ll, 0.6, 0.86);
        return hslToRgb([hh, ss, ll]);
      });
      // base fill: lighter/darker version of the average
      const base = rgbToHsl(quads.reduce((s, q) => s.map((v, k) => v + q[k] / 4), [0, 0, 0]));
      A.target[3] = hslToRgb([base[0], clamp(base[1], 0.15, 0.5), dark ? 0.1 : 0.92]);
    }
    const k = 1 - Math.exp(-dt * 1.5);
    A.current = A.current.map((c, i) => c.map((v, j) => v + (A.target[i][j] - v) * k));
    return A.current;
  }

  #drawSolid(ctx, hex) {
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, this.W, this.H);
    const g = ctx.createLinearGradient(0, 0, this.W, this.H);
    g.addColorStop(0, 'rgba(255,255,255,0.14)');
    g.addColorStop(1, 'rgba(0,0,0,0.10)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.W, this.H);
  }

  #drawImage(ctx, blur) {
    const key = `${blur}`;
    if (this.imageKey !== key || !this.imageCanvas) {
      this.imageKey = key;
      this.imageCanvas ??= makeCanvas(this.W, this.H);
      const c = this.imageCanvas.getContext('2d');
      const img = this.image;
      const scale = Math.max(this.W / img.width, this.H / img.height) * (blur ? 1.08 : 1);
      const w = img.width * scale, h = img.height * scale;
      c.filter = blur ? `blur(${blur}px)` : 'none';
      c.drawImage(img, (this.W - w) / 2, (this.H - h) / 2, w, h);
      c.filter = 'none';
    }
    ctx.drawImage(this.imageCanvas, 0, 0);
  }

  #drawPattern(ctx, kind) {
    if (this.patternKey !== kind) {
      this.patternKey = kind;
      this.patternCanvas = renderPattern(kind, this.W, this.H);
    }
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = 0.55;
    ctx.drawImage(this.patternCanvas, 0, 0);
    ctx.restore();
  }

  #drawGrain(ctx) {
    this.grainPattern ??= ctx.createPattern(this.grain, 'repeat');
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = 0.05;
    ctx.fillStyle = this.grainPattern;
    ctx.fillRect(0, 0, this.W, this.H);
    ctx.restore();
  }
}

function makeGrain() {
  const c = makeCanvas(160, 160);
  const g = c.getContext('2d');
  const img = g.createImageData(160, 160);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Traditional Japanese patterns, drawn once as white lines on transparent background. */
function renderPattern(kind, W, H) {
  const out = makeCanvas(W, H);
  const o = out.getContext('2d');
  let tile;
  if (kind === 'seigaiha') {
    const r = 44;
    tile = makeCanvas(2 * r, r);
    const t = tile.getContext('2d');
    t.strokeStyle = '#fff';
    t.lineWidth = 2;
    // rows top→bottom, each lower row covers the bottom of the previous one
    for (let row = -2; row <= 4; row++) {
      const y = (row * r) / 2;
      const off = row & 1 ? r : 0;
      for (let k = -1; k <= 2; k++) {
        const x = off + k * 2 * r;
        t.globalCompositeOperation = 'destination-out';
        t.beginPath();
        t.arc(x, y, r, 0, Math.PI * 2);
        t.fill();
        t.globalCompositeOperation = 'source-over';
        for (let i = 1; i <= 4; i++) {
          t.beginPath();
          t.arc(x, y, (r * i) / 4 - 1.5, 0, Math.PI * 2);
          t.stroke();
        }
      }
    }
  } else if (kind === 'mizutama') {
    tile = makeCanvas(56, 56);
    const t = tile.getContext('2d');
    t.fillStyle = '#fff';
    for (const [x, y] of [[14, 14], [42, 42]]) {
      t.beginPath();
      t.arc(x, y, 5, 0, Math.PI * 2);
      t.fill();
    }
  } else {
    // genko yoshi: manuscript paper squares
    tile = makeCanvas(60, 60);
    const t = tile.getContext('2d');
    t.strokeStyle = '#fff';
    t.lineWidth = 1.5;
    t.strokeRect(6.5, 6.5, 47, 47);
    t.setLineDash([3, 4]);
    t.lineWidth = 1;
    t.beginPath();
    t.moveTo(30, 8); t.lineTo(30, 52);
    t.moveTo(8, 30); t.lineTo(52, 30);
    t.stroke();
  }
  o.fillStyle = o.createPattern(tile, 'repeat');
  o.fillRect(0, 0, W, H);
  return out;
}
