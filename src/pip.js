/**
 * Always-on-top mini remote: Document Picture-in-Picture in Chrome 116+, and a floating
 * window (window.open, configured in electron/main.js) in the desktop app.
 * Lets you start/stop, switch scenes and add chapters while the textbook window has focus.
 */
export class MiniPanel {
  static get supported() {
    return !!window.desktop || 'documentPictureInPicture' in window;
  }

  constructor({ onAction, onKey }) {
    this.onAction = onAction;
    this.onKey = onKey;
    this.win = null;
  }

  get isOpen() {
    return !!this.win && !this.win.closed;
  }

  async open() {
    if (this.isOpen) return;
    const win = window.desktop
      ? window.open('', 'lesson-studio-mini', 'width=380,height=380')
      : await window.documentPictureInPicture.requestWindow({ width: 380, height: 360 });
    if (!win) throw new Error('окно заблокировано');
    copyStyles(document, win.document);
    const d = win.document;
    d.title = 'Lesson Studio — пульт';
    d.body.className = 'mini';
    d.body.innerHTML = `
      <canvas width="356" height="200"></canvas>
      <div class="row">
        <button class="btn btn-rec" data-action="rec"><span class="dot"></span><span class="label">Запись</span></button>
        <button class="btn" data-action="pause"><span class="label">Пауза</span></button>
        <div class="timer">00:00</div>
      </div>
      <div class="seg" data-mini="scene">
        <button data-action="scene" data-value="lesson">Урок</button>
        <button data-action="scene" data-value="screen">Экран</button>
        <button data-action="scene" data-value="camera">Камера</button>
        <button data-action="scene" data-value="split">Пополам</button>
      </div>
      <div class="row">
        <button class="btn btn-small" data-action="marker">+ Глава</button>
        <button class="btn btn-small" data-action="title">Титр</button>
        <button class="btn btn-small" data-action="player">▶ Плеер</button>
      </div>`;
    d.body.addEventListener('click', (e) => {
      const b = e.target.closest('[data-action]');
      if (!b) return;
      b.blur();
      this.onAction(b.dataset.action, b.dataset.value);
    });
    d.addEventListener('keydown', this.onKey);
    win.addEventListener('pagehide', () => (this.win = null));
    this.win = win;
    this.canvas = d.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.els = {
      rec: d.querySelector('[data-action="rec"]'),
      pause: d.querySelector('[data-action="pause"]'),
      timer: d.querySelector('.timer'),
      scenes: [...d.querySelectorAll('[data-action="scene"]')],
      title: d.querySelector('[data-action="title"]'),
      player: d.querySelector('[data-action="player"]'),
    };
  }

  close() {
    this.win?.close();
    this.win = null;
  }

  /** Called every frame with the main canvas. */
  mirror(source) {
    if (!this.isOpen) return;
    this.ctx.drawImage(source, 0, 0, this.canvas.width, this.canvas.height);
  }

  update({ recState, time, scene, titleOn, playing }) {
    if (!this.isOpen) return;
    const e = this.els;
    e.rec.classList.toggle('active', recState !== 'idle');
    e.rec.querySelector('.label').textContent = recState === 'idle' ? 'Запись' : 'Стоп';
    e.pause.disabled = recState === 'idle';
    e.pause.querySelector('.label').textContent = recState === 'paused' ? 'Продолжить' : 'Пауза';
    e.timer.textContent = time;
    e.timer.className = `timer ${recState === 'idle' ? '' : recState}`;
    e.scenes.forEach((b) => b.classList.toggle('active', b.dataset.value === scene));
    e.title.classList.toggle('active', titleOn);
    e.player.textContent = playing ? '❚❚ Плеер' : '▶ Плеер';
  }
}

function copyStyles(from, to) {
  for (const sheet of from.styleSheets) {
    try {
      const style = to.createElement('style');
      style.textContent = [...sheet.cssRules].map((r) => r.cssText).join('\n');
      to.head.append(style);
    } catch {
      // cross-origin sheet (Google Fonts) — link it instead
      const link = to.createElement('link');
      link.rel = 'stylesheet';
      link.href = sheet.href;
      to.head.append(link);
    }
  }
}
