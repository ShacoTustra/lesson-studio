import { hexToRgb, rgba } from './utils.js';

/**
 * Laser pointer and drawing on top of the shared screen.
 * All coordinates are normalized to the *source* frame (u, v in 0..1), so drawings
 * stay glued to the textbook page while the card moves between scenes or zooms.
 */
const STYLES = {
  highlighter: { color: 'rgba(255, 221, 0, 0.42)', width: 0.022, composite: 'multiply' },
  pen: { color: '#e53950', width: 0.0035, composite: 'source-over' },
};

const LASER_TRAIL_MS = 450;

export class Annotations {
  constructor() {
    this.strokes = [];
    this.current = null;
    this.trail = [];
    this.hover = null;
  }

  clear() {
    this.strokes = [];
    this.current = null;
  }

  down(tool, u, v) {
    if (!STYLES[tool]) return;
    this.current = { tool, points: [{ u, v }] };
    this.strokes.push(this.current);
  }

  move(tool, u, v, now) {
    this.hover = { u, v };
    if (tool === 'laser') this.trail.push({ u, v, t: now });
    if (this.current) {
      const last = this.current.points.at(-1);
      if (Math.hypot(last.u - u, last.v - v) > 0.0015) this.current.points.push({ u, v });
    }
  }

  up() {
    this.current = null;
  }

  leave() {
    this.hover = null;
  }

  /** map(u, v) → [x, y] on the output canvas; scale = output px per 1.0 of source width. */
  draw(ctx, { map, scale, now, tool, accent }) {
    for (const s of this.strokes) this.#drawStroke(ctx, s, map, scale);
    this.trail = this.trail.filter((p) => now - p.t < LASER_TRAIL_MS);
    if (tool !== 'laser') return;
    const color = hexToRgb(accent);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 1; i < this.trail.length; i++) {
      const a = this.trail[i - 1], b = this.trail[i];
      const life = 1 - (now - b.t) / LASER_TRAIL_MS;
      const [x0, y0] = map(a.u, a.v), [x1, y1] = map(b.u, b.v);
      ctx.strokeStyle = rgba(color, 0.55 * life);
      ctx.lineWidth = 3 + 7 * life;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    if (this.hover) {
      const [x, y] = map(this.hover.u, this.hover.v);
      ctx.shadowColor = rgba(color, 0.9);
      ctx.shadowBlur = 22;
      ctx.fillStyle = rgba(color, 0.95);
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  #drawStroke(ctx, stroke, map, scale) {
    const st = STYLES[stroke.tool];
    const pts = stroke.points.map((p) => map(p.u, p.v));
    if (!pts.length) return;
    ctx.save();
    ctx.globalCompositeOperation = st.composite;
    ctx.strokeStyle = st.color;
    ctx.fillStyle = st.color;
    ctx.lineWidth = Math.max(2, st.width * scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.arc(pts[0][0], pts[0][1], ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(pts[0][0], pts[0][1]);
      // smooth with quadratic curves through midpoints
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      ctx.lineTo(pts.at(-1)[0], pts.at(-1)[1]);
      ctx.stroke();
    }
    ctx.restore();
  }
}
