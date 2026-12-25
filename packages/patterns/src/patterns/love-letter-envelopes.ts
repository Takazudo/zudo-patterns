import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, forkPlaces, forkRand, nearestHue, pictureTest, traceClosedPath, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'envelopeSize', label: 'Envelope Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'linings', label: 'Open Envelopes with Linings', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'seals', label: 'Wax Seals', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Width of an envelope, as a share of the canvas's short side. */
const ENVELOPE = 0.41;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Path text with absolute numbers: M, L, Q, C and Z as in SVG, E x y rx ry [turn]
 * for an ellipse, R x y w h [r] for a box, and O or W for a closed or an open
 * curve through the listed points.
 */
function trace(ctx: Ctx, text: string) {
  for (const [, name, rest] of text.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else if (name === 'E') {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    } else {
      const count = n.length / 2;
      const closed = name === 'O';
      const at = (i: number) => (closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i))) * 2;
      ctx.moveTo(n[0], n[1]);
      for (let i = 0; i < (closed ? count : count - 1); i++) {
        const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        ctx.bezierCurveTo(
          n[b] + (n[c] - n[a]) / 6, n[b + 1] + (n[c + 1] - n[a + 1]) / 6,
          n[c] - (n[d] - n[b]) / 6, n[c + 1] - (n[d + 1] - n[b + 1]) / 6,
          n[c], n[c + 1],
        );
      }
      if (closed) ctx.closePath();
    }
  }
}

class Pen {
  readonly thin: number;
  readonly plain: boolean;
  constructor(readonly ctx: Ctx, readonly pixels: number, readonly shadow: number) {
    this.thin = 1 / pixels;
    this.plain = pixels < 0.7;
  }
  fill(color: string, path: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(width, this.thin);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.stroke();
  }
  inside(path: string, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
  at(x: number, y: number, scale: number, turn: number, draw: () => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(scale, scale);
    draw();
    this.ctx.restore();
  }
  /** A soft shadow from a few growing, faint copies */
  soft(path: string, drop = 4) {
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = '#000000';
    ctx.strokeStyle = '#000000';
    ctx.lineJoin = 'round';
    for (let i = 0; i < 4; i++) {
      ctx.globalAlpha = 0.055 * this.shadow;
      ctx.lineWidth = 0.4 + i * drop * 0.62;
      ctx.save();
      ctx.translate(drop * 0.35, drop * 0.8);
      ctx.beginPath();
      trace(ctx, path);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }
}

type Lining = (pen: Pen, base: string, mark: string, second: string) => void;
/** Linings cover x from -78 to 78 and y from -122 to 56. */
const over = (step: number, draw: (x: number, y: number, col: number, row: number) => void, tall = step, brick = 0) => {
  for (let row = 0, y = -122; y < 60 + tall; y += tall, row++) for (let col = 0, x = -80 + (row % 2) * brick * step; x < 80 + step; x += step, col++) draw(x, y, col, row);
};
const LININGS: Lining[] = [
  // Candy stripes
  (pen, _, mark, second) => {
    for (let i = -12; i < 14; i++) pen.line(i % 3 === 0 ? second : mark, i % 3 === 0 ? 3 : 7, `M ${i * 15 - 60} 60 L ${i * 15 + 60} -124`);
  },
  // Waves of scallops
  (pen, base, mark, second) =>
    over(22, (x, y) => {
      pen.fill(mark, `E ${x} ${y} 11.4 11.4`);
      pen.fill(base, `E ${x} ${y} 8.6 8.6`);
      pen.fill(second, `E ${x} ${y} 5.6 5.6`);
      pen.fill(base, `E ${x} ${y} 2.6 2.6`);
    }, 7.4, 0.5),
  // Big daisies
  (pen, base, mark, second) =>
    over(29, (x, y) => {
      for (let i = 0; i < 6; i++) pen.fill(mark, `E ${x + Math.cos((i / 6) * TAU) * 6.6} ${y + Math.sin((i / 6) * TAU) * 6.6} 5.4 3.6 ${(i / 6) * TAU}`);
      pen.fill(second, `E ${x} ${y} 3.6 3.6`);
      pen.fill(lerpColor(base, mark, 0.5), `E ${x + 14.5} ${y} 1.8 1.8`);
    }, 23, 0.5),
  // Night sky
  (pen, _, mark, second) =>
    over(24, (x, y, col, row) => {
      const r = (col + row) % 2 ? 6.4 : 4;
      pen.fill((col + row * 2) % 3 ? mark : second, `M ${x} ${y - r} Q ${x + r * 0.16} ${y - r * 0.16} ${x + r} ${y} Q ${x + r * 0.16} ${y + r * 0.16} ${x} ${y + r} Q ${x - r * 0.16} ${y + r * 0.16} ${x - r} ${y} Q ${x - r * 0.16} ${y - r * 0.16} ${x} ${y - r} Z`);
      pen.fill(mark, `E ${x + 12} ${y + 7} 1.2 1.2`);
    }, 17, 0.5),
  // Gingham
  (pen, _, mark) => {
    for (let i = 0; i < 13; i++) {
      pen.fill(withAlpha(mark, 0.55), `R ${-80 + i * 14} -124 7 190`);
      pen.fill(withAlpha(mark, 0.55), `R -80 ${-122 + i * 14} 160 7`);
    }
  },
  // Marbled paper
  (pen, _, mark, second) => {
    for (let i = 0; i < 20; i++) {
      const y = -130 + i * 11;
      const bow = 11 * Math.sin(i * 1.3);
      pen.line(i % 3 === 0 ? second : mark, i % 2 ? 2.4 : 4.6, `W -84 ${y} -52 ${y + bow} -30 ${y - bow * 0.8} -4 ${y + bow * 1.3} 20 ${y - 6} 44 ${y + bow} 84 ${y - bow}`);
    }
  },
  // Rings
  (pen, base, mark, second) =>
    over(23, (x, y, col, row) => {
      const r = (col + row) % 2 ? 7.4 : 4.6;
      pen.fill((col + row) % 2 ? mark : second, `E ${x} ${y} ${r} ${r}`);
      if ((col + row) % 2) pen.fill(base, `E ${x} ${y} 3.2 3.2`);
    }, 19, 0.5),
  // Zigzag
  (pen, _, mark, second) => {
    for (let i = 0; i < 14; i++) {
      const points = Array.from({ length: 13 }, (_unused, k) => `${-84 + k * 14} ${-126 + i * 14 + (k % 2) * 9}`).join(' ');
      pen.line(i % 2 ? second : mark, i % 2 ? 2.4 : 5, `M ${points.replace(/^(\S+ \S+) /, '$1 L ')}`);
    }
  },
  // Leafy sprigs
  (pen, _, mark, second) =>
    over(27, (x, y, col, row) => {
      pen.line(mark, 1.3, `M ${x} ${y + 12} Q ${x + 2} ${y} ${x} ${y - 11}`);
      for (const [d, s] of [[7, 1], [1, 1], [-5, 1], [7, -1], [1, -1], [-5, -1]]) pen.fill(mark, `E ${x + s * 4.6} ${y + d - 2} 4.4 2.1 ${-s * 0.7}`);
      pen.fill((col + row) % 2 ? second : mark, `E ${x} ${y - 12} 2.8 2.8`);
    }, 30, 0.5),
  // Hearts
  (pen, _, mark, second) =>
    over(20, (x, y, col, row) => pen.fill((col + row) % 3 ? mark : second, `M ${x} ${y + 6} C ${x - 11} ${y - 2} ${x - 5} ${y - 9} ${x} ${y - 3} C ${x + 5} ${y - 9} ${x + 11} ${y - 2} ${x} ${y + 6} Z`), 16, 0.5),
  // Harlequin
  (pen, _, mark, second) =>
    over(24, (x, y, col, row) => {
      pen.fill(row % 2 ? mark : lerpColor(mark, second, 0.75), `M ${x} ${y - 16} L ${x + 12} ${y} ${x} ${y + 16} ${x - 12} ${y} Z`);
    }, 32, 0),
  // Sunrise
  (pen, _, mark, second) => {
    for (let i = 0; i < 18; i++) {
      const [a, b] = [-Math.PI - 0.1 + (i / 18) * (Math.PI + 0.2), -Math.PI - 0.1 + ((i + 0.55) / 18) * (Math.PI + 0.2)];
      pen.fill(i % 2 ? second : mark, `M 0 2 L ${Math.cos(a) * 170} ${2 + Math.sin(a) * 170} ${Math.cos(b) * 170} ${2 + Math.sin(b) * 170} Z`);
    }
  },
];

/** Pictures pressed into the wax, inside a circle of radius 10 */
const EMBLEMS = [
  'M 0 8 C -14 -2 -7 -11 0 -4 C 7 -11 14 -2 0 8 Z',
  'E 0 -5 4.6 4.6 M -1.3 -1 L 1.3 -1 1.3 9 -1.3 9 Z M 1 3.4 L 5 3.4 5 5.2 1 5.2 Z M 1 6.8 L 4 6.8 4 8.6 1 8.6 Z',
  'M -9 -2 Q -6 -7 -2 -4 Q 1 0 4 -1 Q 8 -8 6 -9 Q 11 -5 9 0 Q 6 6 0 5 L -4 9 -5 4 Q -8 2 -6 -2 Z',
  'E 0 -5.6 3.4 4 E 5.3 -1.7 4 3.4 0.3 E 3.3 4.6 3.4 4 -0.6 E -3.3 4.6 3.4 4 0.6 E -5.3 -1.7 4 3.4 -0.3',
  'M 3 -9 Q -9 -8 -8 1 Q -6 10 5 8 Q -3 5 -3 -1 Q -3 -6 3 -9 Z M 5 -3 L 6 -0.6 8.4 0 6 0.8 5 3.4 4 0.8 1.6 0 4 -0.6 Z',
  'M -1.2 -5 L 1.2 -5 1.2 5.6 Q 5.6 4.6 6.4 0 L 9 2 Q 7 9 0 9.6 Q -7 9 -9 2 L -6.4 0 Q -5.6 4.6 -1.2 5.6 Z R -4 -3.4 8 2 E 0 -7 2.4 2.4',
  'M 0 9.4 L -0.9 -1 Q -9 -3 -7 -9 Q 0 -8 0.4 -2.4 Q 1 -8 7.6 -8 Q 8.4 0 1 1.4 Z',
  'M -8.6 6 L -9.4 -5 -4 0 0 -8 4 0 9.4 -5 8.6 6 Z',
];

/** Lengths and heights of the envelope: 150 wide, 104 tall, flap 60 deep */
const [W, H] = [75, 52];
const BODY = `R ${-W} ${-H} ${W * 2} ${H * 2} 2`;
const FLAPS = [
  { up: `M ${-W} ${-H} L -9 -110 Q 0 -117 9 -110 L ${W} ${-H} Z`, lining: `M ${-W + 9} ${-H} L -7 -103 Q 0 -108 7 -103 L ${W - 9} ${-H} Z`, down: `M ${-W} ${-H} L -9 9 Q 0 16 9 9 L ${W} ${-H} Z`, tip: 9 },
  { up: `M ${-W} ${-H} C -56 -96 -30 -110 0 -110 C 30 -110 56 -96 ${W} ${-H} Z`, lining: `M ${-W + 9} ${-H} C -50 -90 -28 -102 0 -102 C 28 -102 50 -90 ${W - 9} ${-H} Z`, down: `M ${-W} ${-H} C -56 -8 -30 8 0 8 C 30 8 56 -8 ${W} ${-H} Z`, tip: 5 },
  { up: `M ${-W} ${-H} L -52 -92 Q -48 -98 -40 -98 L 40 -98 Q 48 -98 52 -92 L ${W} ${-H} Z`, lining: `M ${-W + 9} ${-H} L -46 -88 Q -44 -91 -38 -91 L 38 -91 Q 44 -91 46 -88 L ${W - 9} ${-H} Z`, down: `M ${-W} ${-H} L -52 -12 Q -48 -6 -40 -6 L 40 -6 Q 48 -6 52 -12 L ${W} ${-H} Z`, tip: -8 },
];

/** A running hand: low waves with a tall loop now and then, never a letter */
function script(pen: Pen, random: Rand, color: string, x: number, y: number, long: number, tall: number, width: number) {
  const { ctx } = pen;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(width, pen.thin);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let at = x;
  while (at < x + long - tall * 1.5) {
    const end = at + Math.min(tall * (2 + random() * 5), x + long - at);
    ctx.moveTo(at, y - tall * 0.1);
    while (at < end) {
      const [step, roll, lift] = [tall * (0.5 + random() * 0.45), random(), random()];
      if (roll < 0.13 || roll > 0.9) {
        const rise = (roll > 0.9 ? -0.85 : 1.35) * tall;
        ctx.bezierCurveTo(at + step * 1.5, y - rise * 0.4, at + step * 1.2, y - rise, at + step * 0.7, y - rise);
        ctx.bezierCurveTo(at + step * 0.2, y - rise, at + step * 0.5, y, at + step, y - tall * 0.05);
      } else {
        const rise = tall * (0.3 + lift * 0.32);
        ctx.bezierCurveTo(at + step * 0.25, y - rise * 1.2, at + step * 0.55, y - rise * 1.2, at + step * 0.6, y - rise * 0.4);
        ctx.quadraticCurveTo(at + step * 0.68, y + tall * 0.06, at + step, y - tall * 0.1);
      }
      at += step;
    }
    at += tall * (0.45 + random() * 0.5);
  }
  ctx.stroke();
}

// scheme-mode: semantic — bg as the desk, the light end as paper, the palette as envelopes, linings and wax
export const loveLetterEnvelopes: PatternGenerator = {
  name: 'love-letter-envelopes',
  displayName: 'Love Letter Envelopes',
  description:
    'Open and closed envelopes in many papers with patterned linings, thick wax seals, letters in flowing handwriting peeking out, stamps, postmarks, ribbon-tied bundles, quills and dried flowers, overlapping with soft shadows.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const envelopeSize = getParam(options, paramDefs, 'envelopeSize');
    const linings = getParam(options, paramDefs, 'linings');
    const seals = getParam(options, paramDefs, 'seals');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);
    const looseOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.25))];
    for (const t of [0.3, 0.55, 0.75]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const by = (hue: number) => nearestHue(colors, hue);
    const pick = <T>(items: readonly T[], i: number) => items[((i % items.length) + items.length) % items.length];
    const paper = lerpColor(light, '#ffffff', night ? 0.15 : 0.5);
    const kraft = lerpColor(lerpColor(by(32), paper, 0.42), dark, 0.12);
    const ink = lerpColor(dark, by(225), 0.2);

    const desk = lerpColor(bg, colors[Math.floor(whole() * colors.length)], night ? 0.24 : 0.42);
    ctx.fillStyle = desk;
    ctx.fillRect(0, 0, width, height);

    const size = ENVELOPE * Math.hypot(Math.min(width, height) / granularity, 230) * 0.94 * envelopeSize;
    const px = size / 150;
    const visible = pictureTest(options, { unit: px });
    const pen = new Pen(ctx, px, night ? 1.9 : 1);
    const [slideX, slideY, phase, shift] = [whole() * 134, whole() * 134, whole(), Math.floor(whole() * 60)];
    const wrap = (v: number) => v - Math.floor(v);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(px, px);
    const [halfW, halfH] = [width / px / 2, height / px / 2];

    // ── Small things
    const waxSeal = (x: number, y: number, r: number, color: string, emblem: string, random: Rand) => {
      const [turn, drip] = [(random() - 0.5) * 0.7, random() * TAU];
      const edge = blobPoints(random, { x: 0, y: 0, rx: r, points: 11, irregularity: 0.09 });
      const drop = { x: Math.cos(drip) * r * 0.86, y: Math.sin(drip) * r * 0.86 };
      pen.at(x, y, 1, turn, () => {
        const blob = (dx: number, dy: number, tone: string, grow = 1) => {
          ctx.save();
          ctx.translate(dx, dy);
          ctx.scale(grow, grow);
          ctx.fillStyle = tone;
          ctx.beginPath();
          traceClosedPath(ctx, edge);
          ctx.moveTo(drop.x + r * 0.34, drop.y);
          ctx.arc(drop.x, drop.y, r * 0.34, 0, TAU);
          ctx.fill();
          ctx.restore();
        };
        blob(r * 0.1, r * 0.22, withAlpha('#000000', night ? 0.42 : 0.24), 1.04);
        blob(0, 0, lerpColor(color, dark, 0.34));
        blob(-r * 0.05, -r * 0.07, color, 0.95);
        ctx.strokeStyle = withAlpha(lerpColor(color, paper, 0.75), 0.8);
        ctx.lineWidth = Math.max(r * 0.085, pen.thin);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(-r * 0.04, -r * 0.05, r * 0.86, Math.PI * 1.02, Math.PI * 1.48);
        ctx.stroke();
        // The stamp leaves a dish with a shaded wall, and the picture stands up in it
        pen.fill(lerpColor(color, dark, 0.3), `E 0 0 ${r * 0.7} ${r * 0.7}`);
        pen.fill(lerpColor(color, dark, 0.1), `E ${r * 0.04} ${r * 0.06} ${r * 0.66} ${r * 0.66}`);
        const k = r * 0.056;
        pen.at(r * 0.06, r * 0.08, k, 0, () => pen.fill(lerpColor(color, dark, 0.5), emblem));
        pen.at(-r * 0.045, -r * 0.05, k, 0, () => pen.fill(lerpColor(color, paper, 0.62), emblem));
        pen.at(0, 0, k, 0, () => pen.fill(lerpColor(color, paper, 0.16), emblem));
      });
    };

    const stamp = (x: number, y: number, turn: number, k: number, emblem: string) =>
      pen.at(x, y, 1, turn, () => {
        const [w, h, teeth] = [13, 16, 3.25];
        pen.soft(`R ${-w} ${-h} ${w * 2} ${h * 2}`, 1.2);
        pen.fill(paper, `R ${-w} ${-h} ${w * 2} ${h * 2}`);
        if (!pen.plain) {
          let holes = '';
          for (let i = 0; i <= 8; i++) holes += `E ${-w + i * teeth} ${-h} 1.05 1.05 E ${-w + i * teeth} ${h} 1.05 1.05 `;
          for (let i = 0; i <= 10; i++) holes += `E ${-w} ${-h + i * 3.2} 1.05 1.05 E ${w} ${-h + i * 3.2} 1.05 1.05 `;
          pen.fill(lerpColor(paper, dark, 0.3), holes);
        }
        const tone = pick(colors, k);
        pen.fill(tone, `R ${-w + 3} ${-h + 3} ${w * 2 - 6} ${h * 2 - 6}`);
        pen.fill(lerpColor(tone, paper, 0.45), `E 0 0 8.4 10`);
        pen.at(0, 0, 0.78, 0, () => pen.fill(pick(colors, k + 1), emblem));
      });

    const postmark = (x: number, y: number, turn: number) =>
      pen.at(x, y, 1, turn, () => {
        const tone = withAlpha(ink, 0.6);
        pen.line(tone, 1.1, 'E 0 0 13 13 E 0 0 9 9');
        pen.line(tone, 1.4, 'M -5 0 L 5 0 M -4 -3.6 L 4 -3.6 M -4 3.6 L 4 3.6');
        for (let i = 0; i < 4; i++) pen.line(tone, 1.1, `W 14 ${-7.5 + i * 5} 22 ${-9.5 + i * 5} 30 ${-5.5 + i * 5} 38 ${-9.5 + i * 5} 46 ${-5.5 + i * 5} 52 ${-7.5 + i * 5}`);
      });

    const sprig = (x: number, y: number, turn: number, scale: number, k: number) =>
      pen.at(x, y, scale, turn, () => {
        const stem = lerpColor(by(110), dark, 0.18);
        const petal = lerpColor(pick(colors, k), kraft, 0.18);
        const kind = ((k % 3) + 3) % 3;
        ctx.save();
        ctx.translate(1.4, 2.6);
        pen.line(withAlpha('#000000', night ? 0.35 : 0.16), 2.4, 'W 0 34 -3 12 2 -10 -1 -34');
        ctx.restore();
        pen.line(stem, 1.8, 'W 0 34 -3 12 2 -10 -1 -34');
        if (kind === 0) {
          for (let i = 0; i < 9; i++) pen.fill(i % 2 ? petal : lerpColor(petal, dark, 0.2), `E ${(i % 2 ? 1 : -1) * (5.4 - i * 0.3)} ${2 - i * 4.8} 4.6 2.9 ${i % 2 ? -0.7 : 0.7}`);
          pen.fill(petal, 'E -1 -40 2.6 4');
        } else if (kind === 1) {
          pen.line(stem, 1.4, 'M -1 4 L 13 -14 M 1 -4 L -14 -18');
          for (const [fx, fy, r] of [[-1, -36, 9.6], [15, -18, 7.4], [-16, -22, 7.4]]) {
            for (let i = 0; i < 7; i++) pen.fill(petal, `E ${fx + Math.cos((i / 7) * TAU) * r * 0.58} ${fy + Math.sin((i / 7) * TAU) * r * 0.58} ${r * 0.5} ${r * 0.26} ${(i / 7) * TAU}`);
            pen.fill(lerpColor(by(45), dark, 0.15), `E ${fx} ${fy} ${r * 0.27} ${r * 0.27}`);
          }
        } else {
          for (let i = 0; i < 6; i++) for (const s of [-1, 1]) pen.fill(lerpColor(stem, petal, i * 0.1), `E ${s * (10 - i)} ${12 - i * 8.6} ${9 - i * 0.8} 3.4 ${-s * 0.62}`);
          pen.fill(stem, 'E -1 -40 3 7');
        }
        for (const [lx, ly, a] of [[-6, 18, 0.7], [5, 13, -0.7]]) pen.fill(stem, `E ${lx} ${ly} 6.4 2.5 ${a}`);
      });

    const ribbon = (color: string, path: string, wide = 6) => {
      ctx.save();
      ctx.translate(0.7, 1.8);
      pen.line(withAlpha('#000000', night ? 0.35 : 0.18), wide, path);
      ctx.restore();
      pen.line(color, wide, path);
      pen.line(lerpColor(color, paper, 0.4), wide * 0.22, path);
    };
    const bow = (x: number, y: number, color: string, scale: number) =>
      pen.at(x, y, scale, 0, () => {
        const loops = 'M 0 0 C -10 -20 -34 -18 -30 -2 C -28 10 -10 8 0 0 Z M 0 0 C 10 -20 34 -18 30 -2 C 28 10 10 8 0 0 Z';
        const tails = 'M -2 0 Q -10 12 -24 26 L -14 27 -11 34 Q -2 18 3 2 Z M 2 0 Q 10 12 22 29 L 13 29 9 36 Q 0 18 -3 2 Z';
        pen.soft(loops + tails, 2.4);
        pen.fill(lerpColor(color, dark, 0.22), tails);
        pen.fill(color, loops);
        pen.fill(lerpColor(color, dark, 0.36), 'M -5 -1 C -12 -11 -24 -12 -23 -4 C -21 3 -11 3 -5 -1 Z M 5 -1 C 12 -11 24 -12 23 -4 C 21 3 11 3 5 -1 Z');
        pen.fill(lerpColor(color, paper, 0.18), 'R -5.4 -6 10.8 11 4');
      });

    // ── Envelopes
    interface Stock {
      base: string;
      print: number;
      mark: string;
    }
    const stockOf = (k: number, roll: number, printRoll: number): Stock => {
      const color = pick(colors, k);
      const bases = [lerpColor(paper, color, 0.2), lerpColor(paper, color, 0.5), kraft, lerpColor(color, paper, 0.12), lerpColor(paper, kraft, 0.35)];
      const base = bases[Math.floor(roll * bases.length)];
      return { base, print: printRoll, mark: contrastRatio(base, dark) > contrastRatio(base, paper) ? lerpColor(base, color, 0.6) : lerpColor(base, paper, 0.4) };
    };
    const papered = (stock: Stock, path: string, tone = stock.base) => {
      pen.fill(tone, path);
      if (pen.plain && stock.print < 0.62) return;
      if (stock.print > 0.62) return;
      pen.inside(path, () => {
        const mark = withAlpha(stock.mark, 0.5);
        if (stock.print < 0.16) for (let i = -8; i <= 8; i++) pen.line(mark, 1.8, `M ${i * 9.6} -120 L ${i * 9.6} 56`);
        else if (stock.print < 0.32) over(15, (x, y) => pen.fill(mark, `E ${x} ${y} 1.9 1.9`), 11, 0.5);
        else if (stock.print < 0.46) over(21, (x, y) => pen.fill(mark, `E ${x - 2.6} ${y} 2.6 2.6 E ${x + 2.6} ${y} 2.6 2.6 E ${x} ${y - 2.6} 2.6 2.6 E ${x} ${y + 2.6} 2.6 2.6`), 16, 0.5);
        else over(17, (x, y, col, row) => pen.line(mark, 0.9, `M ${x + ((col * 7) % 5)} ${y + ((row * 5) % 7)} L ${x + 4 + ((row * 3) % 4)} ${y + ((col * 3) % 6) - 2}`), 13, 0.5);
      });
    };
    const pocketLines = (stock: Stock) => {
      const { base } = stock;
      pen.fill(lerpColor(base, dark, 0.09), `M ${-W} ${H} L -6 -3 Q 0 -8 6 -3 L ${W} ${H} Z`);
      pen.line(lerpColor(base, dark, 0.32), 1.1, `M ${-W + 2} ${H - 2} L -6 -3 Q 0 -8 6 -3 L ${W - 2} ${H - 2}`);
    };

    const letter = (random: Rand, tone: string, lift: number) => {
      const [turn, lines] = [(random() - 0.5) * 0.09, 6];
      pen.at(0, 0, 1, turn, () => {
        const sheet = `M -58 ${-H - lift} L 57 ${-H - lift - 2} 58 30 -58 30 Z`;
        pen.soft(sheet, 2);
        pen.fill(tone, sheet);
        pen.line(lerpColor(tone, dark, 0.16), 0.9, `M -58 ${-H - lift} L 57 ${-H - lift - 2}`);
        for (let i = 0; i < lines; i++) {
          const y = -H - lift + 14 + i * 11;
          script(pen, random, withAlpha(ink, 0.8), i === 0 ? -48 : -44, y, i === 0 ? 40 : i % 3 === 2 ? 60 : 88, 7.4, 1.05);
        }
      });
    };

    const openEnvelope = (random: Rand, k: number, stock: Stock, emblem: string) => {
      const [flapRoll, inside, lift, sealRoll, tone] = Array.from({ length: 5 }, random);
      const own = forkRand(random);
      const flap = FLAPS[Math.floor(flapRoll * FLAPS.length)];
      const base = pick(colors, k + 1);
      pen.soft(`${BODY} ${flap.up}`, 5);
      pen.fill(lerpColor(stock.base, dark, 0.06), flap.up);
      const [mark, second] = [lerpColor(paper, pick(colors, k + 2), 0.12), pick(colors, k + 2)];
      const inner = `${flap.lining} R ${-W + 5} ${-H - 0.5} ${W * 2 - 10} 74`;
      pen.fill(base, inner);
      pen.inside(inner, () => pick(LININGS, k)(pen, base, mark, second === base ? lerpColor(base, dark, 0.3) : second));
      // The fold, and the shade inside the pocket
      pen.line(withAlpha(dark, 0.3), 1.4, `M ${-W + 3} ${-H} L ${W - 3} ${-H}`);
      pen.fill(withAlpha(dark, 0.16), `M ${-W + 5} ${-H} L ${W - 5} ${-H} 0 16 Z`);
      if (inside < 0.68) letter(own, tone < 0.6 ? paper : lerpColor(paper, pick(colors, k + 3), 0.22), 4 + lift * 22);
      if (inside > 0.52) sprig(tone * 40 - 20, -H - 6, (lift - 0.5) * 0.8, 1.15, k);
      const pocket = `M ${-W} ${-H} L -7 0 Q 0 6 7 0 L ${W} ${-H} L ${W} ${H - 2} Q ${W} ${H} ${W - 2} ${H} L ${-W + 2} ${H} Q ${-W} ${H} ${-W} ${H - 2} Z`;
      ctx.save();
      ctx.translate(0, -1.6);
      pen.line(withAlpha(dark, 0.2), 2.6, `M ${-W + 2} ${-H} L -7 0 Q 0 6 7 0 L ${W - 2} ${-H}`);
      ctx.restore();
      papered(stock, pocket);
      pen.inside(pocket, () => pocketLines(stock));
      if (sealRoll < seals * 0.5) waxSeal(0, 3, mix(13, 18, seals), pick([by(2), ...colors], k * 2), emblem, own);
    };

    const closedEnvelope = (random: Rand, k: number, stock: Stock, emblem: string) => {
      const [flapRoll, tie, sealRoll, bloom] = Array.from({ length: 4 }, random);
      const own = forkRand(random);
      const flap = FLAPS[Math.floor(flapRoll * FLAPS.length)];
      pen.soft(BODY, 5);
      papered(stock, BODY);
      pen.inside(BODY, () => pocketLines(stock));
      pen.inside(BODY, () => pen.soft(flap.down, 3));
      papered(stock, flap.down, lerpColor(stock.base, paper, 0.12));
      pen.line(lerpColor(stock.base, dark, 0.3), 1.1, flap.down);
      const wax = pick([by(2), ...colors], k * 2 + 1);
      const sealed = sealRoll < 0.3 + seals * 0.7;
      if (tie < 0.4) ribbon(pick(colors, k + 2), `M ${-W} ${flap.tip + 2} L ${W} ${flap.tip}`, 7);
      if (bloom < 0.42) sprig(-4, flap.tip - 2, -0.9 - bloom, 1.05, k + 1);
      if (sealed) waxSeal(0, flap.tip, mix(15, 21, seals), wax, emblem, own);
      else bow(0, flap.tip - 2, pick(colors, k + 2), 0.72);
    };

    const frontEnvelope = (random: Rand, k: number, stock: Stock, tied = false) => {
      const [edge, address, mark, turn] = Array.from({ length: 4 }, random);
      const own = forkRand(random);
      pen.soft(BODY, 5);
      papered(stock, BODY);
      if (edge < 0.55) {
        // Slanting stripes around an air mail letter
        const [one, two] = [by(2), by(215)];
        pen.inside(BODY, () => {
          ctx.save();
          ctx.beginPath();
          ctx.rect(-W, -H, W * 2, H * 2);
          ctx.rect(-W + 6.4, -H + 6.4, W * 2 - 12.8, H * 2 - 12.8);
          ctx.clip('evenodd');
          pen.fill(paper, BODY);
          for (let i = -16; i < 17; i++) pen.fill(i % 2 ? one : two, `M ${i * 11 - 40} ${H} L ${i * 11 - 34} ${H} ${i * 11 + 24} ${-H} ${i * 11 + 18} ${-H} Z`);
          ctx.restore();
        });
      }
      const pencil = contrastRatio(ink, stock.base) > 2.4 ? ink : paper;
      const from = tied ? 12 : 4;
      for (let i = 0; i < 3; i++) script(pen, own, pencil, -34 + i * 9 + address * 6, from + i * 15, [74, 64, 44][i], 11, 1.5);
      const k2 = k + 2;
      stamp(W - 25, -H + 27, (turn - 0.5) * 0.16, k2, pick(EMBLEMS, k2));
      if (mark < 0.4) stamp(W - 53, -H + 26, (turn - 0.5) * -0.2, k2 + 1, pick(EMBLEMS, k2 + 1));
      postmark(W - 62 - mark * 10, -H + 27, -0.12 - turn * 0.2);
    };

    const bundle = (random: Rand, k: number, stock: Stock) => {
      const own = forkRand(random);
      const [a, b, c, side] = Array.from({ length: 4 }, random);
      for (const [turn, dx, dy, i] of [[(a - 0.5) * 0.24, -4, 5, 3], [(b - 0.5) * 0.2, 4, 2, 1]]) {
        pen.at(dx, dy, 1, turn, () => {
          pen.soft(BODY, 4);
          papered(stockOf(k + i, [a, b][i === 3 ? 0 : 1], c), BODY);
        });
      }
      if (side < 0.5) frontEnvelope(own, k, stock, true);
      else {
        pen.soft(BODY, 3);
        papered(stock, BODY);
        pen.fill(lerpColor(stock.base, paper, 0.2), FLAPS[0].down);
        pen.line(lerpColor(stock.base, dark, 0.3), 1.1, FLAPS[0].down);
      }
      const tone = pick(colors, k + 1);
      ribbon(tone, `M -24 ${-H - 3} Q -22 0 -24 ${H + 4}`, 8);
      ribbon(tone, `M ${-W - 3} -4 Q 0 -7 ${W + 3} -4`, 8);
      bow(-24, -5, tone, 1.05);
    };

    // ── Loose things on the desk: petals, pages, ribbons
    const cell = 74;
    for (let i = -Math.ceil(halfW / cell) - 2; i <= halfW / cell + 2; i++) {
      for (let j = -Math.ceil(halfH / cell) - 2; j <= halfH / cell + 2; j++) {
        const random = looseOf(i, j);
        const [x, y, turn, kind, tone] = Array.from({ length: 5 }, random);
        const [cx, cy] = [(i + x) * cell, (j + y) * cell];
        if (!visible(cx, cy, 70)) continue;
        const own = forkRand(random);
        const k = Math.floor(tone * 50);
        pen.at(cx, cy, 1, turn * TAU, () => {
          if (kind < 0.34) {
            const page = 'M -42 -56 L 42 -55 43 56 -42 55 Z';
            pen.soft(page, 3);
            pen.fill(lerpColor(paper, pick(colors, k), 0.12), page);
            for (let l = 0; l < 9; l++) script(pen, own, withAlpha(ink, 0.4), -34, -40 + l * 11, l % 4 === 3 ? 40 : 68, 7, 1);
          } else if (kind < 0.52) ribbon(pick(colors, k), 'W -54 8 -30 -16 -8 0 -22 16 -30 2 0 -14 30 10 56 -8', 5);
          else if (kind < 0.72) sprig(0, 0, 0, 1.2, k);
          else for (let p = 0; p < 4; p++) pen.fill(lerpColor(pick(colors, k), desk, 0.15), `E ${(own() - 0.5) * 60} ${(own() - 0.5) * 60} 5.6 3.8 ${own() * 3}`);
        });
      }
    }

    // ── Envelopes, one over the other
    const [stepX, stepY] = [134, 134];
    const reachX = Math.ceil(halfW / stepX) + 2;
    const reachY = Math.ceil(halfH / stepY) + 2;
    const jobs: { x: number; y: number; rank: number; draw: () => void }[] = [];
    for (let col = -reachX; col <= reachX; col++) {
      for (let row = -reachY; row <= reachY; row++) {
        const random = placeOf(col, row);
        const [jx, jy, lean, rank, stockRoll, printRoll, extra] = Array.from({ length: 7 }, random);
        const own = forkRand(random);
        const x = col * stepX + slideX + (jx - 0.5) * 26;
        const y = row * stepY + slideY + (Math.abs(col) % 2) * stepY * 0.5 + (jy - 0.5) * 22;
        if (!visible(x, y, 150)) continue;
        const k = col * 5 + row * 3 + shift;
        const emblem = pick(EMBLEMS, col * 3 + row * 2 + shift);
        const stock = stockOf(k, stockRoll, printRoll);
        const share = wrap(col * 0.618034 + row * 0.381966 * 2 + phase);
        const open = 0.12 + linings * 0.62;
        jobs.push({
          x,
          y,
          // Open flaps lie on top more often than not
          rank: rank + (share < open ? 0.4 : 0),
          draw: () => {
            ctx.rotate((lean - 0.5) * 0.62);
            if (share < open) {
              ctx.translate(0, 26);
              openEnvelope(own, k, stock, emblem);
            } else {
              const rest = (share - open) / (1 - open);
              if (rest < 0.45) closedEnvelope(own, k, stock, emblem);
              else if (rest < 0.76) frontEnvelope(own, k, stock);
              else bundle(own, k, stock);
            }
            if (extra < 0.24) {
              ctx.rotate(0.6 + extra * 4);
              ctx.translate(46, 52);
              if (extra < 0.12) quill(pick(colors, k + 3));
              else waxStick(pick(colors, k + 3));
            }
          },
        });
      }
    }
    const quill = (color: string) => {
      const vane = 'M 0 34 Q -14 10 -9 -22 Q -5 -46 9 -58 Q 14 -30 9 -4 Q 6 18 0 34 Z';
      pen.soft(vane, 3);
      pen.fill(lerpColor(color, paper, 0.3), vane);
      pen.fill(lerpColor(color, paper, 0.55), 'M 0 34 Q -14 10 -9 -22 Q -5 -46 9 -58 Q -2 -20 0 34 Z');
      pen.line(lerpColor(color, dark, 0.3), 1.6, 'M 9 -58 Q -3 -14 1 58');
      pen.fill(ink, 'M -1 54 L 3 54 1.6 66 Z');
      if (!pen.plain) pen.line(withAlpha(dark, 0.22), 1, 'M 1 6 L -9 -6 M 1 -8 L -9 -20 M 2 -22 L -6 -34 M 1 4 L 8 -8 M 2 -12 L 11 -24');
    };
    const waxStick = (color: string) => {
      const stick = 'R -6 -40 12 80 2';
      pen.soft(stick, 3);
      pen.fill(color, stick);
      pen.fill(lerpColor(color, paper, 0.4), 'R -4 -38 3 76 1');
      pen.fill(lerpColor(color, dark, 0.3), 'M -6 32 L 6 32 7 42 Q 2 48 -2 43 Q -8 44 -6 32 Z');
      pen.fill(lerpColor(by(45), dark, 0.05), 'R -6.6 -20 13.2 9');
    };
    jobs.sort((a, b) => a.rank - b.rank);
    for (const { x, y, draw } of jobs) {
      ctx.save();
      ctx.translate(x, y);
      draw();
      ctx.restore();
    }
    ctx.restore();
  },
};
