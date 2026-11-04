// Demo mode: a drawn textbook page and an animated mascot stand in for the shared window
// and the webcam, so every feature can be tried without granting any permissions
// (open the studio with ?demo). The mascot brings its own transparent "matte", so the
// cut-out camera works without the neural network.
import { makeCanvas } from './utils.js';

export async function createDemoSources() {
  const [book, { MascotCamera }] = await Promise.all([
    fetch(new URL('../demo/textbook.png', import.meta.url))
      .then((r) => {
        if (!r.ok) throw new Error(`demo/textbook.png: ${r.status}`);
        return r.blob();
      })
      .then(createImageBitmap),
    import('../demo/mascot.js'),
  ]);
  const mascot = await MascotCamera.create();

  const small = makeCanvas(48, 27);
  let lastDraw = -Infinity;
  let frameId = 0;
  const tick = () => {
    const now = performance.now();
    if (now - lastDraw < 25) return;
    lastDraw = now;
    mascot.draw(now / 1000);
    small.getContext('2d').drawImage(mascot.canvas, 0, 0, small.width, small.height);
    frameId++;
  };

  const screen = {
    demo: true, ready: true, hasAudio: false, frameId: 0,
    width: book.width, height: book.height, image: book,
    stop() {},
  };
  const camera = {
    demo: true, ready: true, hasAudio: false,
    width: 1280, height: 720,
    get image() { tick(); return mascot.canvas; },
    get frameId() { tick(); return frameId; },
    matte: { person: mascot.person, small },
    stop() {},
  };
  return { screen, camera };
}
