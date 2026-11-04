const STORAGE_KEY = 'lesson-studio/settings/v1';

/** Keys that are reset on every launch instead of being remembered. */
const TRANSIENT = ['tool', 'overlay.show'];

export const DEFAULTS = {
  scene: 'lesson', // lesson | screen | camera | split
  tool: 'none', // none | laser | highlighter | pen
  bg: { mode: 'aurora', palette: 'sakura', pattern: 'seigaiha', solid: '#f6e7ea', imageBlur: 0 },
  card: { padding: 64, radius: 18, shadow: true },
  cam: { shape: 'circle', bg: 'original', corner: 'br', size: 300, zoom: 1.2, mirror: false, ring: true },
  overlay: { show: false, title: '第1課 ・ ひらがな', subtitle: 'Японский язык с нуля', channel: '' },
  audio: {
    micGain: 1, screenGain: 1, playerGain: 0.9, monitor: true, captureSystem: true,
    enhance: true, noiseSuppression: true, echoCancellation: false,
  },
  rec: { fps: 30, bitrate: 12, toDisk: true },
  devices: { cam: '', mic: '' },
};

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const parent = keys.reduce((o, k) => o[k], obj);
  parent[last] = value;
}

/** Copy only keys that exist in `target` and have the same primitive type. */
function mergeKnown(target, src) {
  if (!src || typeof src !== 'object') return;
  for (const k of Object.keys(target)) {
    if (!(k in src)) continue;
    const tv = target[k], sv = src[k];
    if (tv && typeof tv === 'object') mergeKnown(tv, sv);
    else if (typeof sv === typeof tv) target[k] = sv;
  }
}

export class Store extends EventTarget {
  constructor() {
    super();
    this.data = structuredClone(DEFAULTS);
    try {
      mergeKnown(this.data, JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'));
    } catch { /* private mode / corrupted storage: just use defaults */ }
    for (const k of TRANSIENT) setPath(this.data, k, getPath(DEFAULTS, k));
  }

  get(path) {
    return getPath(this.data, path);
  }

  set(path, value) {
    if (getPath(this.data, path) === value) return;
    setPath(this.data, path, value);
    this.dispatchEvent(new CustomEvent('change', { detail: { path, value } }));
    this.#scheduleSave();
  }

  on(fn) {
    this.addEventListener('change', (e) => fn(e.detail.path, e.detail.value));
  }

  #scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        const copy = structuredClone(this.data);
        for (const k of TRANSIENT) setPath(copy, k, getPath(DEFAULTS, k));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
      } catch { /* ignore */ }
    }, 300);
  }
}
