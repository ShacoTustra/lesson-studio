const CANDIDATES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4;codecs=avc1,opus',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  return CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
}

export function describeMime(mime) {
  if (mime.startsWith('video/mp4') && mime.includes('mp4a')) return 'MP4 (H.264 + AAC) — открывается везде: QuickTime, iMovie, Final Cut, YouTube';
  if (mime.startsWith('video/mp4') && mime.includes('opus'))
    return 'MP4 (H.264 + Opus) — YouTube примет; для iMovie/Final Cut звук может понадобиться перекодировать';
  if (mime.startsWith('video/mp4')) return 'MP4 (H.264)';
  if (mime.startsWith('video/webm')) return 'WebM — YouTube принимает, но QuickTime/iMovie не откроют';
  return 'формат по умолчанию браузера';
}

export const extensionFor = (mime) => (mime.startsWith('video/mp4') ? 'mp4' : 'webm');

/**
 * MediaRecorder wrapper with pause and streaming to disk.
 * When a FileSystemWritableFileStream is given, every 1-second chunk goes straight to the
 * file, so an hour-long lesson doesn't sit in RAM and survives a tab crash mostly intact.
 */
export class Recorder extends EventTarget {
  state = 'idle'; // idle | recording | paused

  start(stream, { mimeType, videoBitsPerSecond, writable, fileName, ownedTracks = [] }) {
    this.mimeType = mimeType;
    this.fileName = fileName;
    this.writable = writable;
    this.ownedTracks = ownedTracks;
    this.chunks = [];
    this.writeChain = Promise.resolve();
    this.writeError = null;

    const rec = (this.rec = new MediaRecorder(stream, {
      mimeType: mimeType || undefined,
      videoBitsPerSecond,
      audioBitsPerSecond: 192_000,
    }));
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      if (this.writable) {
        this.writeChain = this.writeChain
          .then(() => this.writable.write(e.data))
          .catch((err) => {
            this.writeError = err;
            this.chunks.push(e.data); // keep data in memory if the disk write fails
          });
      } else {
        this.chunks.push(e.data);
      }
    };
    this.stopped = new Promise((resolve) => (rec.onstop = resolve));
    rec.start(1000);

    this.startedAt = performance.now();
    this.pausedTotal = 0;
    this.pausedAt = 0;
    this.#setState('recording');
  }

  pause() {
    if (this.state !== 'recording') return;
    this.rec.pause();
    this.pausedAt = performance.now();
    this.#setState('paused');
  }

  resume() {
    if (this.state !== 'paused') return;
    this.rec.resume();
    this.pausedTotal += performance.now() - this.pausedAt;
    this.#setState('recording');
  }

  /** Seconds of recorded material (pauses excluded). */
  get elapsed() {
    if (this.state === 'idle') return 0;
    const now = this.state === 'paused' ? this.pausedAt : performance.now();
    return (now - this.startedAt - this.pausedTotal) / 1000;
  }

  async stop() {
    if (this.state === 'idle') return null;
    if (this.state === 'paused') this.resume();
    this.rec.stop();
    await this.stopped;
    await this.writeChain;
    this.ownedTracks.forEach((t) => t.stop());
    this.#setState('idle');

    if (this.writable) {
      try {
        if (this.chunks.length) for (const c of this.chunks) await this.writable.write(c);
        await this.writable.close();
        return { fileName: this.fileName, savedToDisk: true, error: this.writeError };
      } catch (err) {
        // fall through to an in-memory download
        this.writeError = err;
      }
    }
    const blob = new Blob(this.chunks, { type: this.mimeType || 'video/webm' });
    download(blob, this.fileName);
    return { fileName: this.fileName, savedToDisk: false, error: this.writeError };
  }

  #setState(s) {
    this.state = s;
    this.dispatchEvent(new Event('state'));
  }
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
