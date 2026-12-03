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

const MB = 1024 * 1024;
/** Waiting data above this → warn: the disk (or the computer) doesn't keep up. */
export const BACKLOG_WARN = 96 * MB;
/** Waiting data above this → stop safely before memory runs out. */
export const BACKLOG_LIMIT = 512 * MB;
/** No data from MediaRecorder for this long → it is holding the video in memory. */
export const STALL_WARN_MS = 30_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Writes recorder chunks to a sink strictly in order, one at a time, and keeps count of
 * the data still waiting in memory, so the recorder can react long before a crash.
 * A failing write is retried a few times; if the sink keeps failing, writing stops and
 * `error` is set — later chunks are never written out of order.
 */
export class ChunkWriter {
  constructor(sink) {
    this.sink = sink;
    this.queue = [];
    this.pendingBytes = 0;
    this.writtenBytes = 0;
    this.error = null;
    this.pump = null;
  }

  push(blob) {
    this.queue.push(blob);
    this.pendingBytes += blob.size;
    this.pump ??= this.#drainQueue().finally(() => (this.pump = null));
  }

  async #drainQueue() {
    while (this.queue.length && !this.error) {
      const blob = this.queue[0];
      try {
        await this.#writeWithRetry(blob);
      } catch (e) {
        this.error = e;
        break;
      }
      this.queue.shift();
      this.pendingBytes -= blob.size;
      this.writtenBytes += blob.size;
    }
  }

  async #writeWithRetry(blob) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.sink.write(blob);
      } catch (e) {
        if (attempt >= 3) throw e;
        await sleep(250 * 2 ** attempt);
      }
    }
  }

  /** Resolves once everything queued so far is written (or writing failed). */
  async flush() {
    while (this.pump) await this.pump;
  }
}

/**
 * MediaRecorder wrapper with pause and streaming to disk.
 * With a sink (file on disk), every 1-second chunk goes to the file through a ChunkWriter,
 * so an hour-long lesson never sits in RAM. Events:
 *  - 'state'    idle / recording / paused
 *  - 'backlog'  data is piling up in memory (detail: { bytes }) — the disk doesn't keep up
 *  - 'overload' too much is waiting; the app should stop the recording to save what's there
 *  - 'failure'  the disk keeps refusing writes (detail: { error })
 *  - 'stall'    MediaRecorder hasn't produced data for a while (detail: { seconds, heldBytes })
 */
export class Recorder extends EventTarget {
  state = 'idle'; // idle | recording | paused

  start(stream, { mimeType, videoBitsPerSecond, sink, fileName, ownedTracks = [] }) {
    this.mimeType = mimeType;
    this.fileName = fileName;
    this.sink = sink ?? null;
    this.writer = sink ? new ChunkWriter(sink) : null;
    this.ownedTracks = ownedTracks;
    this.chunks = []; // only used without a sink (in-memory recording → download)
    this.memoryBytes = 0;
    this.warned = { backlog: false, overload: false, failure: false, memory: false, stall: false };
    this.videoBitsPerSecond = videoBitsPerSecond;
    this.lastDataAt = performance.now();
    this.chunkCount = 0;

    const rec = (this.rec = new MediaRecorder(stream, {
      mimeType: mimeType || undefined,
      videoBitsPerSecond,
      audioBitsPerSecond: 192_000,
      // Chromium's MP4 muxer only hands out data at key frames: without them a whole
      // recording would pile up in memory as one fragment. Ask for one every 2 seconds.
      videoKeyFrameIntervalDuration: 2000,
    }));
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      this.lastDataAt = performance.now();
      this.chunkCount++;
      this.warned.stall = false;
      if (this.writer) {
        this.writer.push(e.data);
        this.#checkWriter();
      } else {
        this.chunks.push(e.data);
        this.memoryBytes += e.data.size;
        if (this.memoryBytes > BACKLOG_LIMIT * 2 && !this.warned.memory) {
          this.warned.memory = true;
          this.#emit('backlog', { bytes: this.memoryBytes, inMemory: true });
        }
      }
    };
    this.stopped = new Promise((resolve) => (rec.onstop = resolve));
    rec.start(1000);
    this.watchdog = setInterval(() => this.#checkFlow(), 5000);

    this.startedAt = performance.now();
    this.pausedTotal = 0;
    this.pausedAt = 0;
    this.#setState('recording');
  }

  /** Seconds since MediaRecorder last handed out data. */
  get secondsSinceData() {
    return this.state === 'idle' ? 0 : (performance.now() - this.lastDataAt) / 1000;
  }

  /**
   * Chromium's MP4 muxer releases data only at key frames. If the encoder stops producing
   * them, the whole recording piles up in memory and the process dies at ~4 GiB. Detect that
   * early and stop (which flushes everything to the file) long before it gets dangerous.
   */
  #checkFlow() {
    if (this.state !== 'recording') return;
    const idleMs = performance.now() - this.lastDataAt;
    const heldBytes = (idleMs / 1000) * ((this.videoBitsPerSecond ?? 8e6) + 192_000) / 8;
    if (heldBytes > BACKLOG_LIMIT && !this.warned.overload) {
      this.warned.overload = true;
      this.#emit('overload', { bytes: heldBytes, reason: 'stall' });
    } else if (idleMs > STALL_WARN_MS && !this.warned.stall) {
      this.warned.stall = true;
      this.#emit('stall', { seconds: Math.round(idleMs / 1000), heldBytes });
    }
  }

  /** Bytes recorded but not yet on disk. */
  get pendingBytes() {
    return this.writer?.pendingBytes ?? 0;
  }

  #checkWriter() {
    const w = this.writer;
    if (w.error && !this.warned.failure) {
      this.warned.failure = true;
      this.#emit('failure', { error: w.error });
    } else if (w.pendingBytes > BACKLOG_LIMIT && !this.warned.overload) {
      this.warned.overload = true;
      this.#emit('overload', { bytes: w.pendingBytes });
    } else if (w.pendingBytes > BACKLOG_WARN && !this.warned.backlog) {
      this.warned.backlog = true;
      this.#emit('backlog', { bytes: w.pendingBytes });
    } else if (w.pendingBytes < BACKLOG_WARN / 4) {
      this.warned.backlog = false; // caught up — warn again if it happens again
    }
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
    this.lastDataAt = performance.now(); // nothing is expected while paused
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
    clearInterval(this.watchdog);
    this.rec.stop();
    await this.stopped;
    this.ownedTracks.forEach((t) => t.stop());
    this.#setState('idle');

    if (this.writer) {
      await this.writer.flush();
      const error = this.writer.error;
      try {
        await this.sink.close();
      } catch (e) {
        return { fileName: this.fileName, savedToDisk: true, error: error ?? e };
      }
      return { fileName: this.fileName, savedToDisk: true, error };
    }
    const blob = new Blob(this.chunks, { type: this.mimeType || 'video/webm' });
    this.chunks = [];
    download(blob, this.fileName);
    return { fileName: this.fileName, savedToDisk: false, error: null };
  }

  #setState(s) {
    this.state = s;
    this.dispatchEvent(new Event('state'));
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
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
