export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOutCubic = (t) => 1 - (1 - t) ** 3;

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const rgba = ([r, g, b], a = 1) => `rgba(${r | 0}, ${g | 0}, ${b | 0}, ${a})`;

export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb([h, s, l]) {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const hue = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255];
}

/** 75 → "01:15", 3725 → "1:02:05" */
export function formatTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * Normalized (0..1) crop of a source with aspect `srcAspect` so that it covers a box
 * with aspect `dstAspect`, zoomed in by `zoom`. anchor: 'face' keeps the upper-middle
 * part (where a head usually is), 'bottom' keeps the bottom edge (for a cut-out body).
 */
export function coverCrop(srcAspect, dstAspect, zoom = 1, anchor = 'face') {
  let w = 1, h = 1;
  if (dstAspect > srcAspect) h = srcAspect / dstAspect;
  else w = dstAspect / srcAspect;
  w /= zoom;
  h /= zoom;
  const x = (1 - w) / 2;
  const y = anchor === 'bottom' ? 1 - h : clamp(0.45 - h / 2, 0, 1 - h);
  return { x, y, w, h };
}

/** Draw a normalized crop of `img` (iw×ih px) into dest rect, optionally mirrored. */
export function drawCropped(ctx, img, iw, ih, crop, d, mirror = false) {
  const sx = crop.x * iw, sy = crop.y * ih, sw = crop.w * iw, sh = crop.h * ih;
  if (!mirror) {
    ctx.drawImage(img, sx, sy, sw, sh, d.x, d.y, d.w, d.h);
    return;
  }
  ctx.save();
  ctx.translate(d.x + d.w, d.y);
  ctx.scale(-1, 1);
  // mirror the crop too, so an off-centre crop stays on the same side visually
  ctx.drawImage(img, iw - sx - sw, sy, sw, sh, 0, 0, d.w, d.h);
  ctx.restore();
}
