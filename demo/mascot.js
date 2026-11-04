// Neko-sensei: an animated illustrated "webcam" used only to render README demo media.
// The studio treats it like a real camera feed (1280×720). `person` is the same mascot on a
// transparent background — in real use the MediaPipe neural network produces that layer.

const W = 1280, H = 720;
const INK = '#3b2a2a';
const FLOWER = 'M0-18c6-6 14 0 8 8 10-2 12 8 3 11 6 8-4 14-9 7-4 8-14 2-9-6-9-2-6-12 3-10-4-8 4-14 4-10z';

const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>`;

const ROOM = svg(`
  <defs>
    <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4e8db"/><stop offset="1" stop-color="#e6d3bf"/></linearGradient>
    <radialGradient id="sun" cx=".18" cy=".28" r=".55"><stop offset="0" stop-color="#fffaf0" stop-opacity=".95"/><stop offset="1" stop-color="#fffaf0" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#wall)"/>
  <g transform="translate(80 80)">
    <rect width="300" height="370" rx="8" fill="#fffdf6" stroke="#8a6a4f" stroke-width="12"/>
    <g stroke="#8a6a4f" stroke-width="5"><path d="M100 0v370M200 0v370M0 92h300M0 184h300M0 276h300"/></g>
  </g>
  <rect width="${W}" height="${H}" fill="url(#sun)"/>
  <g transform="translate(940 150)">
    <rect y="170" width="300" height="14" rx="3" fill="#8a6a4f"/>
    <rect x="12" y="62" width="34" height="108" rx="4" fill="#d9534f"/>
    <rect x="50" y="82" width="28" height="88" rx="4" fill="#3d86ab"/>
    <rect x="82" y="52" width="38" height="118" rx="4" fill="#f0ad4e"/>
    <rect x="124" y="74" width="26" height="96" rx="4" fill="#5cb85c"/>
    <rect x="156" y="90" width="44" height="80" rx="4" fill="#9b6fb5" transform="rotate(8 178 130)"/>
    <rect y="350" width="300" height="14" rx="3" fill="#8a6a4f"/>
    <g transform="translate(70 300)">
      <path d="M-34 50h68l-8-50h-52z" fill="#c97b4a"/>
      <g fill="#4f9a60"><ellipse cx="-22" cy="-14" rx="16" ry="34" transform="rotate(-25)"/><ellipse cx="22" cy="-14" rx="16" ry="34" transform="rotate(25)"/><ellipse cx="0" cy="-30" rx="15" ry="36"/></g>
    </g>
    <g transform="translate(200 312)">
      <ellipse rx="34" ry="38" fill="#d63b32"/><ellipse cy="-6" rx="20" ry="18" fill="#fff3e3"/>
      <circle cx="-7" cy="-8" r="3.5" fill="${INK}"/><circle cx="7" cy="-8" r="3.5" fill="${INK}"/>
    </g>
  </g>
  <g transform="translate(92 492) rotate(-2)">
    <rect width="250" height="150" rx="6" fill="#fff" stroke="#e2d2c0" stroke-width="3"/>
    <rect x="12" y="12" width="226" height="10" rx="3" fill="#f7b6c8"/>
  </g>`);

const BODY = svg(`
  <path d="M390 735C390 585 468 494 640 488c172 6 250 97 250 247z" fill="#f29cb8" stroke="${INK}" stroke-width="6"/>
  <path d="M584 492l56 108 56-108z" fill="#3b2f4a"/>
  <path d="M560 494l80 148 13-22-68-128z" fill="#fff" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
  <path d="M720 494l-80 148-13-22 68-128z" fill="#fff" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
  <g transform="translate(790 590) scale(1.1)" fill="#fff" opacity=".9"><path d="${FLOWER}"/></g>
  <g transform="translate(640 650) rotate(-4)">
    <rect x="-128" y="-66" width="256" height="160" rx="12" fill="#2f6f8f" stroke="${INK}" stroke-width="5"/>
    <rect x="-114" y="-54" width="228" height="136" rx="7" fill="#3d86ab"/>
  </g>
  <g fill="#fff4e6" stroke="${INK}" stroke-width="5">
    <ellipse cx="520" cy="640" rx="42" ry="36"/><ellipse cx="760" cy="636" rx="42" ry="36"/>
  </g>
  <g stroke="${INK}" stroke-width="4" stroke-linecap="round">
    <path d="M508 612v14M524 610v14"/><path d="M748 608v14M764 606v14"/>
  </g>`);

function head({ blink, talk }) {
  const eye = (cx) =>
    blink
      ? `<path d="M${cx - 23} 334q23 18 46 0" stroke="#2b2024" stroke-width="7" fill="none" stroke-linecap="round"/>`
      : `<ellipse cx="${cx}" cy="332" rx="21" ry="27" fill="#2b2024"/><circle cx="${cx + 7}" cy="321" r="8" fill="#fff"/><circle cx="${cx - 6}" cy="342" r="4" fill="#fff"/>`;
  const mouth = talk
    ? `<path d="M622 396q18 42 36 0z" fill="#c44569" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>`
    : '';
  return svg(`
    <defs><clipPath id="hc"><ellipse cx="640" cy="320" rx="182" ry="155"/></clipPath></defs>
    <path d="M488 248L468 100l134 92z" fill="#fff4e6" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/>
    <path d="M503 222l-9-90 78 58z" fill="#f7b6c8"/>
    <path d="M792 248l20-148-134 92z" fill="#3a3030" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/>
    <path d="M777 222l9-90-78 58z" fill="#f7b6c8"/>
    <ellipse cx="640" cy="320" rx="185" ry="158" fill="#fff4e6" stroke="${INK}" stroke-width="6"/>
    <g clip-path="url(#hc)">
      <path d="M440 300c30-110 120-150 180-125-20 55-80 85-180 125z" fill="#f2a65a"/>
      <path d="M700 168c60-8 130 52 130 112-40-30-100-60-130-112z" fill="#3a3030"/>
    </g>
    <ellipse cx="532" cy="388" rx="34" ry="18" fill="#ff8fab" opacity=".5"/>
    <ellipse cx="748" cy="388" rx="34" ry="18" fill="#ff8fab" opacity=".5"/>
    ${eye(575)}${eye(705)}
    <g fill="none" stroke="#6b4a3a" stroke-width="7">
      <circle cx="575" cy="330" r="50"/><circle cx="705" cy="330" r="50"/>
      <path d="M625 326q15-12 30 0M525 322l-56-20M755 322l56-20"/>
    </g>
    <g fill="none" stroke="#fff" stroke-width="5" opacity=".55" stroke-linecap="round">
      <path d="M545 300q12-14 30-14M675 300q12-14 30-14"/>
    </g>
    <path d="M629 372h22l-11 13z" fill="#f48fb1" stroke="${INK}" stroke-width="3" stroke-linejoin="round"/>
    ${mouth}
    <path d="M612 390q14 18 28 0 14 18 28 0" stroke="${INK}" stroke-width="5" fill="none" stroke-linecap="round"/>
    <g stroke="${INK}" stroke-width="4" stroke-linecap="round">
      <path d="M498 372l-72-12M498 392l-72 8M782 372l72-12M782 392l72 8"/>
    </g>
    <g transform="translate(522 196) scale(1.35)" fill="#ffc0d3" stroke="#e98aa6" stroke-width="2">
      <path d="${FLOWER}"/><circle r="4.5" fill="#f6d36b" stroke="none"/>
    </g>`);
}

// Rasterize each SVG layer once; drawing ImageBitmaps per frame is far cheaper than SVG.
const load = async (markup) => {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  await img.decode();
  return createImageBitmap(img, { resizeWidth: W, resizeHeight: H });
};

const canvas = () => Object.assign(document.createElement('canvas'), { width: W, height: H });

export class MascotCamera {
  static async create() {
    const [room, body, ...heads] = await Promise.all([
      load(ROOM),
      load(BODY),
      ...[false, true].flatMap((blink) => [false, true].map((talk) => load(head({ blink, talk })))),
    ]);
    return new MascotCamera(room, body, heads);
  }

  constructor(room, body, heads) {
    this.room = room;
    this.body = body;
    this.heads = heads; // [open/quiet, open/talk, blink/quiet, blink/talk]
    this.canvas = canvas(); // what a webcam would see
    this.person = canvas(); // mascot only, transparent background
  }

  /** Draw the frame for time `t` (seconds). */
  draw(t, { talking = true } = {}) {
    const blink = t % 3.4 < 0.14;
    const talk = talking && Math.sin(t * 1.7) > -0.3 && Math.sin(t * 15) > 0;
    const headImg = this.heads[(blink ? 2 : 0) + (talk ? 1 : 0)];
    const angle = Math.sin(t * 1.3) * 0.035;
    const bob = Math.sin(t * 2.6) * 4;
    for (const [c, withRoom] of [[this.person, false], [this.canvas, true]]) {
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, W, H);
      if (withRoom) {
        ctx.drawImage(this.room, 0, 0);
        ctx.save();
        ctx.translate(217, 567);
        ctx.rotate(-0.035);
        ctx.fillStyle = '#3b2a2a';
        ctx.font = '700 46px "Zen Maru Gothic", "Hiragino Maru Gothic ProN", "Noto Sans JP", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('あいうえお', 0, 0);
        ctx.font = '500 26px "Zen Maru Gothic", "Hiragino Maru Gothic ProN", "Noto Sans JP", sans-serif';
        ctx.fillStyle = '#8a6a4f';
        ctx.fillText('かきくけこ', 0, 44);
        ctx.restore();
      }
      ctx.save();
      ctx.translate(0, bob * 0.5);
      ctx.drawImage(this.body, 0, 0);
      ctx.translate(640, 650);
      ctx.rotate(-0.07);
      ctx.fillStyle = '#fff';
      ctx.font = '700 54px "Zen Maru Gothic", "Hiragino Maru Gothic ProN", "Noto Sans JP", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('日本語', 0, 8);
      ctx.restore();
      ctx.save();
      ctx.translate(640, 470 + bob);
      ctx.rotate(angle);
      ctx.drawImage(headImg, -640, -470);
      ctx.restore();
    }
  }
}
