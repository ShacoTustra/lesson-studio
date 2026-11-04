/**
 * Latest video frame of a MediaStream.
 *
 * Chrome's MediaStreamTrackProcessor keeps delivering frames even when our window is
 * covered by the textbook window (a plain <video> element may get throttled then).
 * Falls back to <video> in other browsers.
 */
export class FrameSource {
  constructor(stream, { onEnded } = {}) {
    this.stream = stream;
    this.track = stream.getVideoTracks()[0];
    this.frame = null;
    this.video = null;
    this.width = 0;
    this.height = 0;
    this.ready = false;
    this.stopped = false;
    this.frameId = 0;
    this.track.addEventListener('ended', () => {
      this.ready = false;
      onEnded?.();
    });
    if (typeof MediaStreamTrackProcessor === 'function') this.#readFrames();
    else this.#useVideoElement();
  }

  get image() {
    return this.frame ?? this.video;
  }

  get hasAudio() {
    return this.stream.getAudioTracks().length > 0;
  }

  async #readFrames() {
    try {
      const processor = new MediaStreamTrackProcessor({ track: this.track });
      this.reader = processor.readable.getReader();
      while (!this.stopped) {
        const { value, done } = await this.reader.read();
        if (done || this.stopped) {
          value?.close();
          break;
        }
        this.frame?.close();
        this.frame = value;
        this.width = value.displayWidth;
        this.height = value.displayHeight;
        this.frameId++;
        this.ready = true;
      }
    } catch (e) {
      if (this.stopped) return;
      console.warn('MediaStreamTrackProcessor failed, using <video>', e);
      this.frame?.close();
      this.frame = null;
      this.#useVideoElement();
    }
  }

  #useVideoElement() {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    const update = () => {
      this.width = v.videoWidth;
      this.height = v.videoHeight;
      this.ready = this.width > 0;
    };
    v.addEventListener('loadedmetadata', update);
    v.addEventListener('resize', update);
    // there's no cheap "new frame" signal here, so bump the id on every read
    Object.defineProperty(this, 'frameId', { get: () => performance.now() });
    v.play().catch(() => {});
    this.video = v;
  }

  stop() {
    this.stopped = true;
    this.ready = false;
    this.reader?.cancel().catch(() => {});
    this.frame?.close();
    this.frame = null;
    this.stream.getTracks().forEach((t) => t.stop());
    if (this.video) this.video.srcObject = null;
  }
}
