import { makeCanvas } from './utils.js';

const VERSION = '0.10.14';
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}`;
// Single-category model ("selfie"): confidenceMasks[0] = probability of person.
const MODEL_FILE = 'selfie_segmenter_landscape.tflite';
const MODEL_CDN = `https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/${MODEL_FILE}`;
// `npm run vendor` puts a local copy here (desktop app, GitHub Pages) — then no CDN is needed.
const LOCAL = new URL('../vendor/mediapipe/', import.meta.url).href;

async function resolveAssets() {
  try {
    const res = await fetch(`${LOCAL}vision_bundle.mjs`, { method: 'HEAD' });
    if (res.ok) return { bundle: `${LOCAL}vision_bundle.mjs`, wasm: `${LOCAL}wasm`, model: `${LOCAL}${MODEL_FILE}` };
  } catch { /* no local copy */ }
  return { bundle: `${CDN}/vision_bundle.mjs`, wasm: `${CDN}/wasm`, model: MODEL_CDN };
}

const MW = 256, MH = 144; // model input size (landscape)

/**
 * Person segmentation for the webcam. Produces:
 *  - `person`: camera frame with transparent background
 *  - `small`:  tiny copy of the frame, upscaled it becomes a soft bokeh background
 */
export class PersonSegmenter {
  constructor() {
    this.status = 'idle'; // idle | loading | ready | error
    this.input = makeCanvas(MW, MH);
    this.inputCtx = this.input.getContext('2d');
    this.mask = makeCanvas(MW, MH);
    this.maskCtx = this.mask.getContext('2d');
    this.maskImage = this.maskCtx.createImageData(MW, MH);
    this.prev = new Float32Array(MW * MH);
    this.small = makeCanvas(48, 27);
    this.smallCtx = this.small.getContext('2d');
    this.person = makeCanvas(1280, 720);
    this.personCtx = this.person.getContext('2d');
    this.lastTs = 0;
    this.lastFrameAt = -1;
  }

  load() {
    if (this.loading) return this.loading;
    this.status = 'loading';
    this.loading = (async () => {
      const assets = await resolveAssets();
      const vision = await import(assets.bundle);
      const files = await vision.FilesetResolver.forVisionTasks(assets.wasm);
      const options = (delegate) => ({
        baseOptions: { modelAssetPath: assets.model, delegate },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMask: true,
      });
      try {
        this.seg = await vision.ImageSegmenter.createFromOptions(files, options('GPU'));
      } catch (e) {
        console.warn('GPU delegate unavailable, falling back to CPU', e);
        this.seg = await vision.ImageSegmenter.createFromOptions(files, options('CPU'));
      }
      this.status = 'ready';
    })().catch((e) => {
      this.status = 'error';
      this.error = e;
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  /**
   * Segment the current camera frame. Returns true when `person` is up to date.
   * `frameId` lets us skip work when the camera hasn't produced a new frame.
   */
  process(image, iw, ih, frameId) {
    if (this.status !== 'ready' || !image || !iw) return false;
    if (frameId === this.lastFrameAt) return true;
    this.lastFrameAt = frameId;

    if (this.person.width !== Math.min(1280, iw)) {
      this.person.width = Math.min(1280, iw);
      this.person.height = Math.round((this.person.width * ih) / iw);
    }
    this.inputCtx.drawImage(image, 0, 0, MW, MH);
    this.smallCtx.drawImage(image, 0, 0, this.small.width, this.small.height);

    this.lastTs = Math.max(performance.now(), this.lastTs + 1);
    let ok = false;
    try {
      this.seg.segmentForVideo(this.input, this.lastTs, (result) => {
        const m = result.confidenceMasks?.[0];
        if (!m) return;
        this.#updateMask(m.getAsFloat32Array(), m.width, m.height);
        ok = true;
      });
    } catch (e) {
      console.error('segmentation failed', e);
      return false;
    }
    if (!ok) return false;

    const p = this.personCtx, pw = this.person.width, ph = this.person.height;
    p.globalCompositeOperation = 'copy';
    p.drawImage(image, 0, 0, pw, ph);
    p.globalCompositeOperation = 'destination-in';
    p.imageSmoothingQuality = 'high';
    p.drawImage(this.mask, 0, 0, pw, ph);
    p.globalCompositeOperation = 'source-over';
    return true;
  }

  #updateMask(conf, w, h) {
    if (w !== this.mask.width || h !== this.mask.height) {
      this.mask.width = w;
      this.mask.height = h;
      this.maskImage = this.maskCtx.createImageData(w, h);
      this.prev = new Float32Array(w * h);
    }
    const out = this.maskImage.data, prev = this.prev;
    for (let i = 0; i < conf.length; i++) {
      // sharpen the soft edge a bit, then smooth over time to kill flicker
      let c = (conf[i] - 0.3) / 0.4;
      c = c <= 0 ? 0 : c >= 1 ? 1 : c * c * (3 - 2 * c);
      const a = prev[i] * 0.35 + c * 0.65;
      prev[i] = a;
      const j = i * 4;
      out[j] = out[j + 1] = out[j + 2] = 255;
      out[j + 3] = a * 255;
    }
    this.maskCtx.putImageData(this.maskImage, 0, 0);
  }
}
