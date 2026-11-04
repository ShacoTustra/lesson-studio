import { W, H, computeLayout, lerpLayout } from './layout.js';
import { paletteOf } from './backgrounds.js';
import { clamp, coverCrop, drawCropped, easeInOutCubic, easeOutCubic, makeCanvas, rgba } from './utils.js';

const TITLE_FONT = '"Zen Maru Gothic", "Hiragino Maru Gothic ProN", "Hiragino Sans", sans-serif';
/** The slow-moving static layer (background, pattern, grain, drop shadows) is re-rendered this often. */
const STATIC_FPS = 12;

/**
 * Renders one 1920×1080 frame: background → screen card (+ drawings) → camera → titles.
 * The same canvas is the preview and the source of the recorded video.
 *
 * Performance: everything that barely changes (animated gradient, pattern, film grain and the
 * big blurred drop shadows) is drawn into `staticLayer` ~12×/s. Each output frame is then just
 * one copy of that layer plus the live video, so the per-frame cost stays tiny.
 */
export class Compositor {
  constructor(canvas, { store, background, segmenter, annotations }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.store = store;
    this.background = background;
    this.segmenter = segmenter;
    this.annotations = annotations;
    this.screen = null;
    this.camera = null;
    this.layout = null;
    this.anim = null;
    this.zoom = { cx: 0.5, cy: 0.5, z: 1 };
    this.zoomTarget = { cx: 0.5, cy: 0.5, z: 1 };
    this.titleP = 0;
    this.t0 = this.last = performance.now();
    this.glow = makeCanvas(320, 180);
    this.glowCtx = this.glow.getContext('2d');
    this.titleCard = null; // { key, canvas, w, h } — cached title plate with its shadow
    this.staticLayer = makeCanvas(W, H);
    this.staticCtx = this.staticLayer.getContext('2d', { alpha: false });
    this.staticAt = -Infinity;
    this.staticKey = '';
    this.staticDirty = true;
    store.on(() => (this.staticDirty = true));
  }

  /** Smoothly move to the next layout (scene change, camera corner, shape…). */
  animate(duration = 650) {
    if (this.layout) this.anim = { from: this.layout, start: performance.now(), duration };
    this.staticDirty = true;
  }

  render(now = performance.now()) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const t = (now - this.t0) / 1000;
    const s = this.store.data;
    const ctx = this.ctx;
    const scr = this.screen?.ready ? this.screen : null;
    const cam = this.camera?.ready ? this.camera : null;

    // ---- layout (with transition) ----
    const target = computeLayout(s, {
      screenAspect: scr ? scr.width / scr.height : 16 / 9,
      camAspect: cam ? cam.width / cam.height : 16 / 9,
      camOn: !!cam,
    });
    if (this.anim) {
      const k = (now - this.anim.start) / this.anim.duration;
      if (k >= 1) this.anim = null;
      else this.layout = lerpLayout(this.anim.from, target, easeInOutCubic(k));
    }
    if (!this.anim) this.layout = target;
    const L = this.layout;

    // ---- zoom (smoothed) ----
    const kz = 1 - Math.exp(-dt * 9);
    for (const key of ['cx', 'cy', 'z']) this.zoom[key] += (this.zoomTarget[key] - this.zoom[key]) * kz;
    const crop = cropOf(this.zoom);

    // ---- person segmentation (only when needed) ----
    let personReady = false;
    const needSeg = cam && L.cam.a > 0.01 && (s.cam.shape === 'cutout' || s.cam.bg !== 'original');
    if (needSeg && cam.matte) {
      personReady = true; // the source brings its own transparent layer (demo mascot)
    } else if (needSeg) {
      if (this.segmenter.status === 'idle') this.segmenter.load().catch(() => {});
      personReady = this.segmenter.process(cam.image, cam.width, cam.height, cam.frameId);
    }

    // ---- static layer (+ drop shadows while nothing moves) ----
    const cutoutLive = s.cam.shape === 'cutout' && (this.segmenter.status === 'ready' || !!cam?.matte);
    const shadowsLive = !!this.anim; // during a transition shadows move, so draw them per frame
    const key = shadowsLive ? 'anim' : plateKey(L, s, !!cam, cutoutLive);
    if (this.staticDirty || key !== this.staticKey || now - this.staticAt > 1000 / STATIC_FPS) {
      const sdt = Math.min(0.25, (now - this.staticAt) / 1000);
      const sc = this.staticCtx;
      sc.save();
      this.background.draw(sc, {
        t, dt: sdt, s,
        screen: scr && s.scene !== 'camera' ? { img: scr.image, w: scr.width, h: scr.height, crop } : null,
      });
      if (!shadowsLive) this.#drawPlates(sc, L, s, !!cam, cutoutLive);
      sc.restore();
      this.staticKey = key;
      this.staticAt = now;
      this.staticDirty = false;
    }

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(this.staticLayer, 0, 0);
    if (shadowsLive) this.#drawPlates(ctx, L, s, !!cam, cutoutLive);
    if (L.screen.a > 0.01) this.#drawScreen(ctx, L.screen, scr, crop, s, now);
    if (cam && L.cam.a > 0.01) this.#drawCamera(ctx, L.cam, cam, s, personReady);

    this.titleP += ((s.overlay.show ? 1 : 0) - this.titleP) * (1 - Math.exp(-dt * 8));
    if (this.titleP > 0.002) this.#drawTitle(ctx, s, L);
    if (s.overlay.channel.trim()) this.#drawChannel(ctx, s.overlay.channel.trim(), L);
    ctx.restore();
  }

  // ---------- screen card ----------
  #drawScreen(ctx, r, scr, crop, s, now) {
    const pal = paletteOf(s);
    const radius = Math.min(s.card.radius, r.w / 2, r.h / 2);
    ctx.save();
    ctx.globalAlpha = r.a;
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, radius);
    ctx.save();
    ctx.clip();
    if (scr) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(scr.image, crop.x * scr.width, crop.y * scr.height, crop.w * scr.width, crop.h * scr.height, r.x, r.y, r.w, r.h);
      this.annotations.draw(ctx, {
        map: (u, v) => [r.x + ((u - crop.x) / crop.w) * r.w, r.y + ((v - crop.y) / crop.h) * r.h],
        scale: r.w / crop.w,
        now,
        tool: s.tool,
        accent: pal.accent,
      });
    } else {
      this.#drawPlaceholder(ctx, r, pal);
    }
    ctx.restore();
    // annotations replaced the current path, so rebuild it for the hairline border
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, radius);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.stroke();
    ctx.restore();
  }

  #drawPlaceholder(ctx, r, pal) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.fillStyle = rgba(pal.inkRgb, 0.55);
    ctx.font = `600 ${Math.round(r.h * 0.05)}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Здесь будет учебник — нажмите «Экран / окно»', r.x + r.w / 2, r.y + r.h / 2);
  }

  // ---------- camera ----------
  #drawCamera(ctx, r, cam, s, personReady) {
    cam.image; // let lazy sources (demo mascot) refresh their frame first
    const seg = cam.matte ?? this.segmenter; // { person, small }
    const pal = paletteOf(s);
    const mirror = s.cam.mirror;

    if (s.cam.shape === 'cutout' && personReady) {
      const crop = coverCrop(cam.width / cam.height, r.w / r.h, s.cam.zoom, 'bottom');
      // Glow / soft shadow along the silhouette. Blurring a near-full-frame layer every frame is
      // expensive, so the matte is tinted and blurred in a tiny buffer and then stretched.
      const g = this.glowCtx;
      const gw = this.glow.width, gh = this.glow.height;
      const pw = seg.person.width, ph = seg.person.height;
      g.globalCompositeOperation = 'copy';
      g.filter = 'blur(4px)';
      g.drawImage(seg.person, crop.x * pw, crop.y * ph, crop.w * pw, crop.h * ph, 0, 0, gw, gh);
      g.filter = 'none';
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = s.cam.ring ? rgba(pal.accentRgb, 0.95) : 'rgba(10, 5, 20, 0.45)';
      g.fillRect(0, 0, gw, gh);
      ctx.save();
      ctx.globalAlpha = r.a;
      const offset = s.cam.ring ? 0 : 10;
      drawCropped(ctx, this.glow, gw, gh, { x: 0, y: 0, w: 1, h: 1 }, { ...r, y: r.y + offset }, mirror);
      drawCropped(ctx, seg.person, pw, ph, crop, r, mirror);
      ctx.restore();
      return;
    }

    const box = camBox(r, s);
    const radius = clamp(box.r, 0, Math.min(box.w, box.h) / 2);
    const path = () => {
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.w, box.h, radius);
    };
    ctx.save();
    ctx.globalAlpha = box.a;
    ctx.save();
    path();
    ctx.clip();
    ctx.fillStyle = '#1b1a22';
    ctx.fillRect(box.x, box.y, box.w, box.h);
    const crop = coverCrop(cam.width / cam.height, box.w / box.h, s.cam.zoom, 'face');
    if (personReady && s.cam.bg !== 'original') {
      if (s.cam.bg === 'blur') {
        drawCropped(ctx, seg.small, seg.small.width, seg.small.height, crop, box, mirror);
      } else {
        const g = ctx.createLinearGradient(box.x, box.y, box.x + box.w, box.y + box.h);
        g.addColorStop(0, rgba(pal.rgb[0]));
        g.addColorStop(1, rgba(pal.rgb[2]));
        ctx.fillStyle = g;
        ctx.fillRect(box.x, box.y, box.w, box.h);
      }
      drawCropped(ctx, seg.person, seg.person.width, seg.person.height, crop, box, mirror);
    } else {
      drawCropped(ctx, cam.image, cam.width, cam.height, crop, box, mirror);
    }
    ctx.restore();

    if (s.cam.ring) {
      path();
      ctx.lineWidth = Math.max(4, box.w * 0.016);
      ctx.strokeStyle = pal.accent;
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Blurred drop shadows under the screen card and the camera card. */
  #drawPlates(ctx, L, s, camOn, cutoutLive) {
    const plate = (r, radius, blur, offset, color) => {
      ctx.save();
      ctx.globalAlpha = r.a;
      ctx.shadowColor = color;
      ctx.shadowBlur = blur;
      ctx.shadowOffsetY = offset;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, radius);
      ctx.fillStyle = '#16151c';
      ctx.fill();
      ctx.restore();
    };
    const sr = L.screen;
    if (sr.a > 0.01 && s.card.shadow) plate(sr, Math.min(s.card.radius, sr.w / 2, sr.h / 2), 50, 18, 'rgba(20, 10, 35, 0.38)');
    if (camOn && L.cam.a > 0.01 && !(s.cam.shape === 'cutout' && cutoutLive)) {
      const b = camBox(L.cam, s);
      plate(b, clamp(b.r, 0, Math.min(b.w, b.h) / 2), 36, 12, 'rgba(15, 10, 25, 0.4)');
    }
  }

  // ---------- overlays ----------
  #drawTitle(ctx, s, L) {
    const { title, subtitle } = s.overlay;
    if (!title && !subtitle) return;
    const card = this.#titlePlate(title, subtitle, paletteOf(s).accent);
    const p = easeOutCubic(this.titleP);
    const left = L.scene === 'camera' || L.titleSide === 'left';
    const baseX = left ? 72 - card.pad : W - 72 - card.w + card.pad;
    const x = baseX + (1 - p) * (left ? -(card.w + 60) : card.w + 60);
    const y = H - 72 - card.h + card.pad;
    ctx.save();
    ctx.globalAlpha = p;
    ctx.drawImage(card.canvas, Math.round(x), Math.round(y));
    ctx.restore();
  }

  /** The title plate (with its blurred shadow) is rendered once per text/colour change. */
  #titlePlate(title, subtitle, accent) {
    const key = `${title}|${subtitle}|${accent}|${document.fonts.status}`;
    if (this.titleCard?.key === key) return this.titleCard;
    const padX = 34, padY = 24, gap = 10, tSize = 56, sSize = 30, pad = 60; // pad = room for the shadow
    const m = makeCanvas(1, 1).getContext('2d');
    m.font = `700 ${tSize}px ${TITLE_FONT}`;
    const tw = title ? m.measureText(title).width : 0;
    m.font = `500 ${sSize}px ${TITLE_FONT}`;
    const sw = subtitle ? m.measureText(subtitle).width : 0;
    const w = Math.ceil(Math.max(tw, sw) + padX * 2 + 10);
    const h = padY * 2 + (title ? tSize : 0) + (subtitle ? sSize + (title ? gap : 0) : 0);
    const canvas = makeCanvas(w + pad * 2, h + pad * 2);
    const c = canvas.getContext('2d');
    c.translate(pad, pad);
    c.shadowColor = 'rgba(20, 10, 35, 0.3)';
    c.shadowBlur = 30;
    c.shadowOffsetY = 10;
    c.beginPath();
    c.roundRect(0, 0, w, h, 22);
    c.fillStyle = 'rgba(255, 255, 255, 0.94)';
    c.fill();
    c.shadowColor = 'transparent';
    c.fillStyle = accent;
    c.beginPath();
    c.roundRect(14, 18, 7, h - 36, 4);
    c.fill();
    c.textBaseline = 'top';
    let ty = padY;
    if (title) {
      c.font = `700 ${tSize}px ${TITLE_FONT}`;
      c.fillStyle = '#25202b';
      c.fillText(title, padX + 10, ty);
      ty += tSize + gap;
    }
    if (subtitle) {
      c.font = `500 ${sSize}px ${TITLE_FONT}`;
      c.fillStyle = '#6b6475';
      c.fillText(subtitle, padX + 10, ty);
    }
    this.titleCard = { key, canvas, w: canvas.width, h: canvas.height, pad };
    return this.titleCard;
  }

  #drawChannel(ctx, text, L) {
    ctx.save();
    ctx.font = `600 26px Inter, ${TITLE_FONT}`;
    ctx.textBaseline = 'middle';
    const onLeft = L.titleSide === 'right'; // keep it away from the camera's side
    ctx.textAlign = onLeft ? 'left' : 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
    ctx.shadowBlur = 10;
    ctx.fillText(text, onLeft ? 40 : W - 40, 34);
    ctx.restore();
  }

  // ---------- coordinates & zoom ----------
  /** Output-canvas point → normalized source coordinates (for drawing/zoom). */
  compToSource(px, py) {
    const r = this.layout?.screen;
    if (!r || !this.screen?.ready || r.a < 0.5) return null;
    const c = cropOf(this.zoom);
    const fx = (px - r.x) / r.w, fy = (py - r.y) / r.h;
    return { u: c.x + fx * c.w, v: c.y + fy * c.h, inside: fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1 };
  }

  zoomAround(u, v, factor) {
    const T = this.zoomTarget;
    const before = cropOf(T);
    const fx = (u - before.x) / before.w, fy = (v - before.y) / before.h;
    T.z = clamp(T.z * factor, 1, 5);
    const w = 1 / T.z;
    T.cx = clamp(u - fx * w + w / 2, w / 2, 1 - w / 2);
    T.cy = clamp(v - fy * w + w / 2, w / 2, 1 - w / 2);
  }

  panBy(dx, dy) {
    const r = this.layout?.screen;
    if (!r) return;
    const T = this.zoomTarget, w = 1 / T.z;
    T.cx = clamp(T.cx - (dx / r.w) * w, w / 2, 1 - w / 2);
    T.cy = clamp(T.cy - (dy / r.h) * w, w / 2, 1 - w / 2);
  }

  resetZoom() {
    Object.assign(this.zoomTarget, { cx: 0.5, cy: 0.5, z: 1 });
  }
}

/** Camera card rect; for the cut-out shape while the model loads, a regular card. */
function camBox(r, s) {
  if (s.cam.shape !== 'cutout') return r;
  const h = r.h * 0.45, w = (h * 4) / 3;
  return { x: r.x + r.w / 2 - w / 2, y: r.y + r.h - h - 40, w, h, r: 24, a: r.a };
}

const plateKey = (L, s, camOn, cutoutLive) =>
  [L.screen.x, L.screen.y, L.screen.w, L.screen.h, L.screen.a, L.cam.x, L.cam.y, L.cam.w, L.cam.h, L.cam.a]
    .map((v) => Math.round(v * 10))
    .join(',') + `|${camOn}|${cutoutLive}|${s.cam.shape}`;

function cropOf({ cx, cy, z }) {
  const w = 1 / z;
  return { x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - w / 2, 0, 1 - w), w, h: w };
}
