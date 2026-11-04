// Copies the MediaPipe runtime and downloads the person-segmentation model into ./vendor,
// so the studio (desktop app and GitHub Pages build) works without third-party CDNs.
// Behind a proxy on Node 24+, run with NODE_USE_ENV_PROXY=1.
import { access, cp, mkdir, writeFile } from 'node:fs/promises';

const root = new URL('..', import.meta.url);
const pkg = new URL('node_modules/@mediapipe/tasks-vision/', root);
const out = new URL('vendor/mediapipe/', root);
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite';
const model = new URL('selfie_segmenter_landscape.tflite', out);

await mkdir(new URL('wasm/', out), { recursive: true });
await cp(new URL('vision_bundle.mjs', pkg), new URL('vision_bundle.mjs', out));
await cp(new URL('wasm/', pkg), new URL('wasm/', out), { recursive: true });

const exists = await access(model).then(() => true, () => false);
if (!exists) {
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`model download failed: ${res.status}`);
  await writeFile(model, Buffer.from(await res.arrayBuffer()));
}
console.log('vendor/mediapipe is ready');
