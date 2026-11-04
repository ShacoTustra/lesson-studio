import { formatTime } from './utils.js';

/** Chapter markers → ready-to-paste YouTube description timestamps. */
export class Chapters extends EventTarget {
  items = [];

  reset() {
    this.items = [];
    this.#emit();
  }

  add(t, name) {
    this.items.push({ id: crypto.randomUUID(), t, name: name ?? `Глава ${this.items.length + 1}` });
    this.items.sort((a, b) => a.t - b.t);
    this.#emit();
  }

  rename(id, name) {
    const c = this.items.find((x) => x.id === id);
    if (c) c.name = name;
  }

  remove(id) {
    this.items = this.items.filter((x) => x.id !== id);
    this.#emit();
  }

  toText() {
    return this.items.map((c) => `${formatTime(c.t)} ${c.name}`).join('\n');
  }

  /** YouTube rules: first chapter at 0:00, at least 3 chapters, each ≥ 10 s. */
  warnings() {
    const w = [];
    if (!this.items.length) return w;
    if (Math.floor(this.items[0].t) !== 0) w.push('первая глава должна начинаться с 00:00');
    if (this.items.length < 3) w.push('YouTube показывает главы, только если их хотя бы 3');
    for (let i = 1; i < this.items.length; i++) {
      if (this.items[i].t - this.items[i - 1].t < 10) {
        w.push(`глава «${this.items[i - 1].name}» короче 10 секунд`);
        break;
      }
    }
    return w;
  }

  #emit() {
    this.dispatchEvent(new Event('change'));
  }
}
