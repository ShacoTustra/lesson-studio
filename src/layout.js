import { lerp } from './utils.js';

export const W = 1920;
export const H = 1080;

export function fitRect(aspect, area) {
  let w = area.w, h = w / aspect;
  if (h > area.h) { h = area.h; w = h * aspect; }
  return { x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) / 2, w, h };
}

const scaleAround = (r, k) => ({ ...r, x: r.x + (r.w * (1 - k)) / 2, y: r.y + (r.h * (1 - k)) / 2, w: r.w * k, h: r.h * k });

/**
 * Where the screen card and the camera go for the current scene.
 * Returns { screen: {x,y,w,h,a}, cam: {x,y,w,h,r,a}, titleSide }.
 * `r` is the corner radius (circle = half the side), `a` is opacity.
 */
export function computeLayout(s, { screenAspect, camAspect, camOn }) {
  let scene = s.scene;
  if (!camOn && (scene === 'camera' || scene === 'split')) scene = 'screen';

  const pad = s.card.padding;
  const cam = s.cam;
  const right = cam.corner.endsWith('r');
  const bottom = cam.corner.startsWith('b');
  const margin = Math.max(28, pad * 0.6);
  const cutout = cam.shape === 'cutout';
  const full = { x: pad, y: pad, w: W - 2 * pad, h: H - 2 * pad };

  const cornerCam = () => {
    if (cutout) {
      const h = cam.size * 2.1, w = h * camAspect;
      const cx = right ? W - h * 0.36 : h * 0.36;
      return { x: cx - w / 2, y: H - h, w, h, r: 0, a: 1 };
    }
    const h = cam.size, w = cam.shape === 'circle' ? h : (h * 4) / 3;
    return {
      x: right ? W - margin - w : margin,
      y: bottom ? H - margin - h : margin,
      w, h,
      r: cam.shape === 'circle' ? h / 2 : Math.min(32, h * 0.14),
      a: 1,
    };
  };

  let screen, camera;
  switch (scene) {
    case 'camera': {
      screen = { ...scaleAround(fitRect(screenAspect, full), 0.85), a: 0 };
      if (cutout) {
        const h = H, w = h * camAspect;
        camera = { x: (W - w) / 2, y: 0, w, h, r: 0, a: 1 };
      } else if (cam.shape === 'circle') {
        const d = H * 0.66;
        camera = { x: (W - d) / 2, y: H * 0.47 - d / 2, w: d, h: d, r: d / 2, a: 1 };
      } else {
        const r = fitRect(camAspect, { x: W * 0.17, y: H * 0.12, w: W * 0.66, h: H * 0.76 });
        camera = { ...r, r: 36, a: 1 };
      }
      break;
    }
    case 'split': {
      const split = W * 0.6;
      const left = { x: pad, y: pad, w: split - pad * 1.5, h: H - 2 * pad };
      const side = { x: split + pad * 0.5, y: pad, w: W - split - pad * 1.5, h: H - 2 * pad };
      // camera corner on the left → mirror the whole split
      if (!right) { left.x = W - left.x - left.w; side.x = W - side.x - side.w; }
      screen = { ...fitRect(screenAspect, left), a: 1 };
      const cx = side.x + side.w / 2;
      if (cutout) {
        const h = H * 0.92, w = h * camAspect;
        camera = { x: cx - w / 2, y: H - h, w, h, r: 0, a: 1 };
      } else if (cam.shape === 'circle') {
        const d = Math.min(side.w, side.h) * 0.92;
        camera = { x: cx - d / 2, y: side.y + (side.h - d) / 2, w: d, h: d, r: d / 2, a: 1 };
      } else {
        camera = { ...scaleAround(fitRect(3 / 4, side), 0.96), r: 32, a: 1 };
      }
      break;
    }
    case 'screen': {
      screen = { ...fitRect(screenAspect, full), a: 1 };
      camera = { ...scaleAround(cornerCam(), 0.6), a: 0 };
      break;
    }
    default: { // lesson
      camera = cornerCam();
      if (!camOn) camera = { ...scaleAround(camera, 0.6), a: 0 };
      const area = { ...full };
      if (camOn) {
        // leave room on the camera side so the camera overlaps only the card's edge
        const shrink = cutout ? camera.h * 0.42 : camera.w * 0.55;
        area.w -= shrink;
        if (!right) area.x += shrink;
      }
      screen = { ...fitRect(screenAspect, area), a: 1 };
    }
  }
  if (!camOn) camera.a = 0;
  return { screen, cam: camera, titleSide: right ? 'left' : 'right', scene };
}

const lerpRect = (a, b, t) => {
  const out = {};
  for (const k of Object.keys(b)) out[k] = typeof b[k] === 'number' ? lerp(a[k] ?? b[k], b[k], t) : b[k];
  return out;
};

export function lerpLayout(a, b, t) {
  return { ...b, screen: lerpRect(a.screen, b.screen, t), cam: lerpRect(a.cam, b.cam, t) };
}
