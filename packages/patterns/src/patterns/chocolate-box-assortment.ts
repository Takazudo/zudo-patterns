import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Size of the Chocolates', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'assortment', label: 'Assortment', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'emptied', label: 'Already Eaten', min: 0.05, max: 0.5, step: 0.05, defaultValue: 0.15 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (c: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const poly = (points: readonly Dot[]): Trace => (c) => {
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
};
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const slab = (x: number, y: number, w: number, h: number, r: number): Trace => (c) => c.roundRect(x, y, w, h, r);
/** Segments with 2, 4 or 6 numbers: a line, a quadratic or a cubic curve. */
const path = (start: Dot, ...segments: readonly (readonly number[])[]): Trace => (c) => {
  c.moveTo(...start);
  for (const s of segments) {
    if (s.length === 6) c.bezierCurveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
    else if (s.length === 4) c.quadraticCurveTo(s[0], s[1], s[2], s[3]);
    else c.lineTo(s[0], s[1]);
  }
};
const closed = (...args: Parameters<typeof path>): Trace => (c) => {
  path(...args)(c);
  c.closePath();
};
function at(ctx: Ctx, x: number, y: number, turn: number, size: number, draw: () => void, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size * flip, size);
  draw();
  ctx.restore();
}
function within(ctx: Ctx, trace: Trace, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  draw();
  ctx.restore();
}

// ── Colour ──────────────────────────────────────────────────────────────────

/** Lightest, darkest and the hues between. With one hue or none, `role` answers with a tone instead. */
function readPalette(bg: string, fgColors: readonly string[]) {
  const all = [bg, ...fgColors];
  const depth = (color: string) => contrastRatio(color, '#000000');
  const dark = all.reduce((best, color) => (depth(color) < depth(best) ? color : best));
  const light = all.reduce((best, color) => (depth(color) > depth(best) ? color : best));
  const hues = withoutColor(withoutColor(all, dark), light);
  const strong = hues.map((color) => hexToRgb(color)).filter((rgb) => Math.max(...rgb) - Math.min(...rgb) >= 40).map((rgb) => rgbToHsl(...rgb).h);
  const single = strong.length === 0 || strong.every((h) => Math.abs(((h - strong[0] + 540) % 360) - 180) < 28);
  const night = depth(bg) < 4.5;
  /** Colour nearest to a hue, or the tone from 0 (lightest) to 1 (darkest) */
  const role = (hue: number, tone: number) => (single ? lerpColor(light, dark, night ? tone * 0.86 : tone) : nearestHue(hues, hue));
  const pit = lerpColor(dark, '#000000', 0.25);
  /** Shade of a colour. Black keeps a hue rich; a single hue goes to its own dark end. */
  const deep = (color: string, share: number) => (single ? lerpColor(color, pit, Math.min(1, share * 1.15)) : lerpColor(color, '#000000', share));
  const white = lerpColor(light, '#ffffff', 0.45);
  const pale = (color: string, share: number) => lerpColor(color, white, share);
  return { dark, light, hues, single, night, role, deep, pale, white, shadow: lerpColor(dark, '#000000', 0.5) };
}
type Palette = ReturnType<typeof readPalette>;

interface Colors extends Palette {
  /** Chocolates: dark, milk, white, ruby */
  bitter: string;
  milk: string;
  ivory: string;
  ruby: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  violet: string;
  orange: string;
  caramel: string;
  brights: string[];
}

// ── Chocolates inside a circle of radius 1 ──────────────────────────────────

const superOval = (r: number, power: number, count = 44): Trace => (c) => {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    const [x, y] = [Math.cos(a), Math.sin(a)];
    const d = r / Math.pow(Math.pow(Math.abs(x), power) + Math.pow(Math.abs(y), power), 1 / power);
    if (i) c.lineTo(x * d, y * d);
    else c.moveTo(x * d, y * d);
  }
  c.closePath();
};
const square = slab(-0.74, -0.74, 1.48, 1.48, 0.13);
const bar = slab(-0.92, -0.55, 1.84, 1.1, 0.12);
const heart = closed([0, 0.88], [-0.56, 0.5, -1.02, 0.16, -0.94, -0.34], [-0.86, -0.84, -0.24, -0.86, 0, -0.42], [0.24, -0.86, 0.86, -0.84, 0.94, -0.34], [1.02, 0.16, 0.56, 0.5, 0, 0.88]);
const scallop: Trace = (c) => {
  c.moveTo(-0.2, 0.84);
  c.lineTo(-0.34, 0.6);
  for (let i = 0; i < 7; i++) {
    const [a, b] = [Math.PI * (1.08 + (i / 7) * 0.84), Math.PI * (1.08 + ((i + 1) / 7) * 0.84)];
    if (i === 0) c.lineTo(Math.cos(a) * 0.9, Math.sin(a) * 0.86 + 0.16);
    const m = (a + b) / 2;
    c.quadraticCurveTo(Math.cos(m) * 1.1, Math.sin(m) * 1.06 + 0.16, Math.cos(b) * 0.9, Math.sin(b) * 0.86 + 0.16);
  }
  c.lineTo(0.34, 0.6);
  c.lineTo(0.2, 0.84);
  c.closePath();
};
const leafShape = closed([0, -0.98], [0.3, -0.72, 0.42, -0.66, 0.44, -0.5], [0.66, -0.42, 0.72, -0.2, 0.62, -0.06], [0.76, 0.16, 0.6, 0.44, 0.4, 0.5], [0.3, 0.76, 0.1, 0.8, 0, 0.92], [-0.1, 0.8, -0.3, 0.76, -0.4, 0.5], [-0.6, 0.44, -0.76, 0.16, -0.62, -0.06], [-0.72, -0.2, -0.66, -0.42, -0.44, -0.5], [-0.42, -0.66, -0.3, -0.72, 0, -0.98]);
const flowerShape = (count: number, r: number): Trace => (c) => {
  for (let i = 0; i < count; i++) {
    const [a, b] = [(i / count) * TAU, ((i + 1) / count) * TAU];
    if (i === 0) c.moveTo(Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72);
    c.bezierCurveTo(Math.cos(a - 0.05) * r * 1.16, Math.sin(a - 0.05) * r * 1.16, Math.cos(b + 0.05) * r * 1.16, Math.sin(b + 0.05) * r * 1.16, Math.cos(b) * r * 0.72, Math.sin(b) * r * 0.72);
  }
  c.closePath();
};

class Maker {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly px: number,
    readonly own: Rand,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  /** Poured shape: a dark side below, a lit face and one clear highlight */
  body(shape: Trace, color: string, gleam: readonly [number, number, number, number] | null = [-0.4, -0.46, 0.27, -0.7]) {
    const { ctx, c } = this;
    ctx.save();
    ctx.translate(0.05, 0.13);
    fill(ctx, withAlpha(c.shadow, 0.34), shape);
    ctx.restore();
    ctx.save();
    ctx.translate(0, 0.07);
    fill(ctx, c.deep(color, 0.42), shape);
    ctx.restore();
    fill(ctx, c.deep(color, 0.08), shape);
    within(ctx, shape, () => {
      ctx.save();
      ctx.translate(-0.05, -0.07);
      ctx.scale(0.94, 0.94);
      fill(ctx, lerpColor(color, c.light, 0.09), shape);
      ctx.translate(0.05, 0.07);
      ctx.scale(0.94, 0.94);
      fill(ctx, color, shape);
      ctx.restore();
    });
    if (gleam) this.gleam(color, ...gleam);
  }

  gleam(color: string, x: number, y: number, r: number, turn: number) {
    fill(this.ctx, lerpColor(color, this.c.white, 0.86), oval(x, y, r, r * 0.3, turn));
  }

  line(color: string, width: number, trace: Trace) {
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    stroke(this.ctx, color, this.wide(width, 0.9), trace);
  }

  /** Thin threads of another chocolate across the piece */
  drizzle(shape: Trace, color: string, angle: number) {
    const { ctx } = this;
    within(ctx, shape, () => {
      ctx.rotate(angle);
      for (const [shade, d] of [[withAlpha(this.c.shadow, 0.3), 0.04], [color, 0]] as const) {
        this.line(shade, 0.085, (p) => {
          p.moveTo(-1.2, -0.66 + d);
          for (let i = 0; i < 6; i++) {
            const y = -0.66 + i * 0.27 + d;
            const dir = i % 2 ? -1 : 1;
            p.bezierCurveTo(dir * 0.4, y - 0.06, dir * 1.5, y - 0.02, dir * 1.2, y + 0.13);
            p.lineTo(dir * 0.8, y + 0.27);
          }
        });
      }
    });
  }
}

type Piece = (m: Maker, tone: string, second: string, roll: number) => void;
const almond = (m: Maker, x: number, y: number, r: number, turn: number) => {
  const { ctx, c } = m;
  at(ctx, x, y, turn, r, () => {
    fill(ctx, withAlpha(c.shadow, 0.35), oval(0.06, 0.12, 0.6, 1));
    fill(ctx, c.deep(c.caramel, 0.12), closed([0, -1], [0.7, -0.5, 0.74, 0.6, 0, 1], [-0.74, 0.6, -0.7, -0.5, 0, -1]));
    fill(ctx, lerpColor(c.caramel, c.white, 0.34), closed([-0.06, -0.86], [0.44, -0.4, 0.4, 0.4, -0.08, 0.8], [-0.6, 0.5, -0.56, -0.4, -0.06, -0.86]));
    m.line(c.deep(c.caramel, 0.3), 0.08, (p) => {
      for (const x2 of [-0.24, 0.02, 0.26]) {
        p.moveTo(x2 * 0.6, -0.6);
        p.quadraticCurveTo(x2 * 1.4, 0, x2 * 0.7, 0.56);
      }
    });
  });
};
const walnut = (m: Maker, x: number, y: number, r: number) => {
  const { ctx, c } = m;
  fill(ctx, withAlpha(c.shadow, 0.35), oval(x + 0.06, y + 0.09, r * 1.05, r));
  fill(ctx, c.deep(c.caramel, 0.3), flowerAt(x, y, r));
  fill(ctx, lerpColor(c.caramel, c.white, 0.2), flowerAt(x - 0.02, y - 0.03, r * 0.86));
  m.line(c.deep(c.caramel, 0.4), 0.05, (p) => {
    p.moveTo(x, y - r * 0.8);
    p.lineTo(x, y + r * 0.8);
    for (const dir of [-1, 1]) for (const k of [-0.4, 0.05, 0.5]) {
      p.moveTo(x + dir * r * 0.14, y + k * r);
      p.quadraticCurveTo(x + dir * r * 0.4, y + (k - 0.3) * r, x + dir * r * 0.72, y + k * r);
    }
  });
};
const flowerAt = (x: number, y: number, r: number): Trace => (c) => {
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * TAU;
    const d = r * (0.92 + 0.1 * Math.cos(a * 6));
    c.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d * 0.96);
  }
  c.closePath();
};

const PIECES: readonly Piece[] = [
  // Square with threads
  (m, tone, second) => {
    m.body(square, tone, null);
    m.drizzle(square, second, 0.7);
    m.gleam(tone, -0.42, -0.54, 0.24, 0);
  },
  // Dome with gold leaf
  (m, tone) => {
    const { ctx, c } = m;
    m.body(oval(0, 0, 0.84), tone);
    fill(ctx, lerpColor(tone, c.light, 0.1), oval(-0.08, -0.12, 0.56));
    m.gleam(tone, -0.34, -0.42, 0.26, -0.7);
    fill(ctx, c.gold, poly([[0.0, -0.14], [0.22, -0.26], [0.4, -0.04], [0.28, 0.2], [0.06, 0.14]]));
    fill(ctx, c.pale(c.gold, 0.6), poly([[0.0, -0.14], [0.22, -0.26], [0.2, 0.0]]));
  },
  // Scallop shell in two chocolates
  (m, tone, second) => {
    const { ctx, c } = m;
    m.body(scallop, second, null);
    within(ctx, scallop, () => {
      for (let i = 0; i < 7; i++) {
        const a = Math.PI * (1.08 + ((i + 0.5) / 7) * 0.84);
        const [x, y] = [Math.cos(a), Math.sin(a) * 0.96 + 0.16];
        fill(ctx, i % 2 ? tone : lerpColor(tone, second, 0.45), closed([0, 0.74], [x * 0.3 - 0.06, y * 0.3 + 0.4, x * 0.8 - 0.13 * Math.abs(y), y * 0.8 + 0.12, x * 0.96 - 0.1, y * 0.96], [x * 1.1, y * 1.08, x * 0.96 + 0.1, y * 0.96], [x * 0.8 + 0.13 * Math.abs(y), y * 0.8 + 0.12, x * 0.3 + 0.06, y * 0.3 + 0.4, 0, 0.74]));
      }
    });
    m.line(c.deep(tone, 0.4), 0.05, (p) => {
      p.moveTo(-0.3, 0.62);
      p.quadraticCurveTo(0, 0.72, 0.3, 0.62);
    });
    m.gleam(tone, -0.34, -0.42, 0.24, -0.8);
  },
  // Heart
  (m, tone, second, roll) => {
    m.body(heart, tone, null);
    if (roll < 0.6) m.drizzle(heart, second, -0.5);
    m.gleam(tone, -0.5, -0.42, 0.22, -0.7);
  },
  // Square with a nut
  (m, tone, _second, roll) => {
    m.body(square, tone, [-0.42, -0.58, 0.22, 0]);
    if (roll < 0.5) almond(m, 0.04, 0.06, 0.52, 0.7);
    else walnut(m, 0.02, 0.06, 0.46);
  },
  // Cocoa truffle, rough and matt
  (m, tone) => {
    const { ctx, c } = m;
    const spots = rolls(m.own, 40);
    const rough: Trace = (p) => {
      for (let i = 0; i <= 26; i++) {
        const a = (i / 26) * TAU;
        const d = 0.82 + (spots[i % 26] - 0.5) * 0.08;
        p.lineTo(Math.cos(a) * d, Math.sin(a) * d);
      }
      p.closePath();
    };
    m.body(rough, lerpColor(tone, c.caramel, 0.14), null);
    fill(ctx, lerpColor(tone, c.caramel, 0.34), oval(-0.16, -0.2, 0.46, 0.4, -0.6));
    if (m.px < 0.08) for (let i = 0; i < 20; i++) fill(ctx, i % 2 ? c.deep(tone, 0.34) : lerpColor(tone, c.caramel, 0.6), oval((spots[i] - 0.5) * 1.3, (spots[i + 20] - 0.5) * 1.3, 0.045));
  },
  // Piped rosette
  (m, tone, second) => {
    const { ctx, c } = m;
    m.body(flowerShape(9, 0.94), tone, null);
    for (const [r, turn, share] of [[0.72, 0.3, 0.14], [0.48, 0.7, 0.24], [0.24, 1.1, 0.36]] as const) {
      ctx.save();
      ctx.rotate(turn);
      ctx.translate(0.02, 0.04);
      fill(ctx, c.deep(tone, 0.3), flowerShape(8, r * 1.08));
      ctx.translate(-0.03, -0.05);
      fill(ctx, lerpColor(tone, c.light, share * 0.6), flowerShape(8, r));
      ctx.restore();
    }
    fill(ctx, second, oval(0, 0, 0.11));
    m.gleam(tone, -0.38, -0.48, 0.18, -0.7);
  },
  // Bar of three layers
  (m, tone, second) => {
    const { ctx } = m;
    m.body(bar, tone, null);
    within(ctx, bar, () => {
      for (const x of [-0.62, -0.18, 0.26, 0.7]) fill(ctx, second, poly([[x, -0.6], [x + 0.2, -0.6], [x + 0.02, 0.6], [x - 0.18, 0.6]]));
    });
    m.gleam(tone, -0.56, -0.38, 0.26, 0);
  },
  // Leaf
  (m, tone) => {
    const { c } = m;
    m.body(leafShape, tone, null);
    m.line(c.deep(tone, 0.36), 0.06, (p) => {
      p.moveTo(0, 0.86);
      p.lineTo(0, -0.8);
      for (const y of [-0.3, 0.06, 0.42]) {
        p.moveTo(-0.44, y - 0.2);
        p.quadraticCurveTo(-0.16, y - 0.06, 0, y + 0.08);
        p.quadraticCurveTo(0.16, y - 0.06, 0.44, y - 0.2);
      }
    });
    m.gleam(tone, -0.24, -0.5, 0.18, -0.9);
  },
  // Coin with a star
  (m, tone, second) => {
    const { ctx, c } = m;
    m.body(oval(0, 0, 0.86), tone, null);
    m.line(c.deep(tone, 0.34), 0.05, oval(0, 0, 0.66));
    m.line(lerpColor(tone, c.light, 0.3), 0.035, (p) => p.arc(0.01, 0.02, 0.7, 2.6, 5.2));
    ctx.save();
    ctx.scale(0.42, 0.42);
    fill(ctx, second, (p) => {
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU - TAU / 4;
        const d = i % 2 ? 0.45 : 1.05;
        p.lineTo(Math.cos(a) * d, Math.sin(a) * d);
      }
      p.closePath();
    });
    ctx.restore();
    m.gleam(tone, -0.44, -0.54, 0.2, -0.75);
  },
  // Pyramid
  (m, tone) => {
    const { ctx, c } = m;
    m.body(square, tone, null);
    const t = 0.7;
    fill(ctx, lerpColor(tone, c.light, 0.22), poly([[-t, -t], [t, -t], [0.16, -0.16], [-0.16, -0.16]]));
    fill(ctx, lerpColor(tone, c.light, 0.1), poly([[-t, -t], [-0.16, -0.16], [-0.16, 0.16], [-t, t]]));
    fill(ctx, c.deep(tone, 0.2), poly([[t, -t], [t, t], [0.16, 0.16], [0.16, -0.16]]));
    fill(ctx, c.deep(tone, 0.34), poly([[-t, t], [-0.16, 0.16], [0.16, 0.16], [t, t]]));
    fill(ctx, c.gold, poly([[-0.16, -0.16], [0.16, -0.16], [0.16, 0.16], [-0.16, 0.16]]));
    m.gleam(tone, -0.26, -0.5, 0.22, 0);
  },
  // Painted dome: colour sprayed over the shell
  (m, _tone, second, roll) => {
    const { ctx, c } = m;
    const paint = pick([c.red, c.blue, c.green, c.violet, c.orange], roll);
    const spots = rolls(m.own, 40);
    m.body(oval(0, 0, 0.86), paint, null);
    within(ctx, oval(0, 0, 0.85), () => {
      for (let i = 0; i < 9; i++) fill(ctx, i % 3 ? lerpColor(paint, c.white, 0.5) : second, oval((spots[i] - 0.5) * 1.5, (spots[i + 10] - 0.5) * 1.5, 0.05 + spots[i + 20] * 0.12, 0.04 + spots[i + 25] * 0.07, spots[i] * 6));
      fill(ctx, withAlpha(c.deep(paint, 0.5), 0.4), closed([0.9, -0.3], [0.7, 0.5, 0.2, 0.8, -0.5, 0.9], [0.9, 0.9]));
    });
    m.gleam(paint, -0.36, -0.44, 0.29, -0.7);
  },
  // Square with a printed grid of dots
  (m, tone, second) => {
    const { ctx } = m;
    m.body(square, tone, null);
    for (let i = 0; i < 9; i++) fill(ctx, second, oval(-0.42 + (i % 3) * 0.42, -0.36 + Math.floor(i / 3) * 0.4, 0.1));
    m.gleam(tone, -0.42, -0.6, 0.2, 0);
  },
  // Hazelnut rock
  (m, tone) => {
    const { ctx, c } = m;
    m.body(flowerShape(11, 0.92), tone, null);
    const spots = rolls(m.own, 40);
    for (let i = 0; i < 15; i++) {
      const [a, d] = [i * 2.4, Math.sqrt((i + 0.5) / 15) * 0.68];
      const [x, y] = [Math.cos(a) * d, Math.sin(a) * d];
      fill(ctx, c.deep(tone, 0.32), oval(x + 0.03, y + 0.05, 0.16, 0.13, spots[i] * 3));
      fill(ctx, i % 3 ? lerpColor(tone, c.light, 0.14) : c.caramel, oval(x, y, 0.14, 0.11, spots[i] * 3));
    }
    m.gleam(tone, -0.42, -0.48, 0.17, -0.7);
  },
  // Cup with cream and a coffee bean
  (m, tone, second) => {
    const { ctx, c } = m;
    m.body(superOval(0.86, 2.6), tone, null);
    for (const [r, turn] of [[0.62, 0], [0.4, 0.5]] as const) {
      ctx.save();
      ctx.rotate(turn);
      fill(ctx, c.deep(second, 0.24), flowerShape(7, r * 1.12));
      ctx.translate(-0.02, -0.04);
      fill(ctx, second, flowerShape(7, r));
      ctx.restore();
    }
    at(ctx, 0.02, 0, 0.6, 1, () => {
      const bean = contrastingColor(second, [c.bitter, c.ivory], 1.8);
      fill(ctx, bean, oval(0, 0, 0.26, 0.18));
      m.line(contrastingColor(bean, [second, c.ivory], 1.5), 0.045, path([-0.22, 0], [-0.06, -0.09, 0.06, 0.09, 0.22, 0]));
    });
    m.gleam(tone, -0.52, -0.56, 0.2, -0.75);
  },
  // Flower
  (m, tone, second) => {
    const { ctx, c } = m;
    m.body(flowerShape(6, 0.94), tone, null);
    m.line(c.deep(tone, 0.32), 0.06, (p) => {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU;
        p.moveTo(Math.cos(a) * 0.3, Math.sin(a) * 0.3);
        p.lineTo(Math.cos(a) * 0.64, Math.sin(a) * 0.64);
      }
    });
    fill(ctx, second, oval(0, 0, 0.24));
    m.gleam(tone, -0.36, -0.52, 0.2, -0.8);
  },
  // Dome with ridges that turn like a shell
  (m, tone) => {
    const { c } = m;
    m.body(oval(0, 0, 0.86), tone, null);
    m.line(c.deep(tone, 0.34), 0.075, (p) => {
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * TAU;
        p.moveTo(Math.cos(a) * 0.08, Math.sin(a) * 0.08);
        p.quadraticCurveTo(Math.cos(a + 0.5) * 0.5, Math.sin(a + 0.5) * 0.5, Math.cos(a + 0.7) * 0.8, Math.sin(a + 0.7) * 0.8);
      }
    });
    m.gleam(tone, -0.4, -0.44, 0.24, -0.7);
  },
  // Button with sprinkles
  (m, tone) => {
    const { ctx, c } = m;
    m.body(oval(0, 0, 0.88), tone, null);
    const shades = [c.red, c.gold, c.blue, c.green, c.violet];
    for (let i = 0; i < 22; i++) {
      const [a, d] = [i * 2.4, Math.sqrt((i + 0.5) / 22) * 0.7];
      const dot = contrastingColor(tone, [shades[i % 5], c.ivory, c.bitter], 1.3);
      fill(ctx, dot, oval(Math.cos(a) * d, Math.sin(a) * d, 0.08));
    }
    m.gleam(tone, -0.52, -0.58, 0.2, -0.75);
  },
  // Foil-wrapped ball
  (m, _tone, _second, roll) => {
    const { ctx, c } = m;
    const foil = pick([c.gold, c.red, c.gold, c.blue, c.green], roll);
    m.body(flowerShape(14, 0.94), foil, null);
    m.line(c.deep(foil, 0.3), 0.04, (p) => {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        p.moveTo(Math.cos(a) * (i % 2 ? 0.3 : 0.16), Math.sin(a) * (i % 2 ? 0.3 : 0.16));
        p.lineTo(Math.cos(a + 0.1) * 0.72, Math.sin(a + 0.1) * 0.72);
      }
    });
    for (let i = 0; i < 7; i++) fill(ctx, c.pale(foil, 0.6), poly([[Math.cos(i * 0.9) * 0.2, Math.sin(i * 0.9) * 0.2], [Math.cos(i * 0.9 + 0.12) * 0.7, Math.sin(i * 0.9 + 0.12) * 0.7], [Math.cos(i * 0.9 + 0.24) * 0.66, Math.sin(i * 0.9 + 0.24) * 0.66]]));
    fill(ctx, c.white, oval(0, 0, 0.34));
    fill(ctx, foil, oval(0, 0, 0.27));
    fill(ctx, c.white, (p) => {
      for (let i = 0; i < 8; i++) p.lineTo(Math.cos((i / 8) * TAU) * (i % 2 ? 0.07 : 0.2), Math.sin((i / 8) * TAU) * (i % 2 ? 0.07 : 0.2));
      p.closePath();
    });
  },
];

/** One bite taken: the shell is thin and the filling shows. */
function bitten(m: Maker, tone: string, second: string, roll: number, turn: number) {
  const { ctx, c } = m;
  const cream = pick([c.caramel, c.pale(c.red, 0.25), c.pale(c.green, 0.35), c.ivory, c.orange], roll);
  const form = turn < 0.5 ? square : oval(0, 0, 0.86);
  const angle = 0.5 + turn * 1.6;
  const nips: Trace = (p) => {
    for (const k of [-1, 0, 1]) {
      const [x, y] = [Math.cos(angle) * 0.86 - Math.sin(angle) * k * 0.4, Math.sin(angle) * 0.86 + Math.cos(angle) * k * 0.4];
      p.moveTo(x + 0.33, y);
      p.arc(x, y, k ? 0.33 : 0.4, 0, TAU);
    }
  };
  m.body(form, tone, null);
  within(ctx, form, () => {
    // Cut wall of the filling, then what the teeth took away
    ctx.save();
    ctx.translate(-Math.cos(angle) * 0.15, -Math.sin(angle) * 0.15 - 0.02);
    fill(ctx, c.deep(tone, 0.3), nips);
    ctx.restore();
    ctx.save();
    ctx.translate(-Math.cos(angle) * 0.07, -Math.sin(angle) * 0.07);
    fill(ctx, cream, nips);
    ctx.restore();
    fill(ctx, c.deep(cream, 0.2), nips);
    ctx.save();
    ctx.translate(Math.cos(angle) * 0.09, Math.sin(angle) * 0.09 + 0.02);
    fill(ctx, c.pale(cream, 0.3), nips);
    ctx.restore();
    ctx.save();
    ctx.translate(Math.cos(angle) * 0.2, Math.sin(angle) * 0.2);
    fill(ctx, cream, nips);
    ctx.restore();
  });
  m.gleam(tone, -0.42, -0.5, 0.22, form === square ? 0 : -0.7);
  void second;
}

/** Pleated paper cup from above */
function paperCup(m: Maker, paper: string, power: number, full: boolean) {
  const { ctx, c, px } = m;
  const n = 30;
  const zig = (out: number, into: number): Trace => (p) => {
    for (let i = 0; i < n * 2; i++) {
      const a = (i / (n * 2)) * TAU;
      const [x, y] = [Math.cos(a), Math.sin(a)];
      const d = (i % 2 ? into : out) / Math.pow(Math.pow(Math.abs(x), power) + Math.pow(Math.abs(y), power), 1 / power);
      p.lineTo(x * d, y * d);
    }
    p.closePath();
  };
  ctx.save();
  ctx.translate(0.06, 0.1);
  fill(ctx, withAlpha(c.shadow, 0.3), zig(1.12, 1.05));
  ctx.restore();
  fill(ctx, paper, zig(1.13, 1.05));
  if (px < 0.12) {
    fill(ctx, c.deep(paper, 0.26), (p) => {
      for (let i = 0; i < n; i++) {
        const [a, b] = [((i * 2) / (n * 2)) * TAU, ((i * 2 + 1) / (n * 2)) * TAU];
        const at2 = (angle: number, r: number): Dot => {
          const [x, y] = [Math.cos(angle), Math.sin(angle)];
          const d = r / Math.pow(Math.pow(Math.abs(x), power) + Math.pow(Math.abs(y), power), 1 / power);
          return [x * d, y * d];
        };
        p.moveTo(...at2(a, 1.12));
        p.lineTo(...at2(b, 1.05));
        p.lineTo(...at2(b, 0.8));
        p.lineTo(...at2(a, 0.8));
        p.closePath();
      }
    });
  }
  // The far wall lies in the shade, the near one catches the light.
  fill(ctx, c.deep(paper, full ? 0.55 : 0.42), superOval(0.86, power));
  if (full) return;
  within(ctx, superOval(0.86, power), () => {
    ctx.save();
    ctx.translate(0.07, 0.1);
    fill(ctx, c.deep(paper, 0.2), superOval(0.84, power));
    ctx.restore();
    ctx.save();
    ctx.translate(0.03, 0.05);
    fill(ctx, c.deep(paper, 0.08), superOval(0.64, power));
    ctx.restore();
  });
  const spots = rolls(m.own, 10);
  if (px < 0.1) for (let i = 0; i < 5; i++) fill(ctx, c.milk, oval((spots[i] - 0.5) * 0.8, (spots[i + 5] - 0.4) * 0.8, 0.045 + 0.03 * spots[i], 0.04, i));
}

// scheme-mode: semantic — bg table cloth, chocolates in deep and pale tones of the warm hues, boxes and ribbons from all fgColors
export const chocolateBoxAssortment: PatternGenerator = {
  name: 'chocolate-box-assortment',
  displayName: 'Chocolate Box Assortment',
  description:
    'Open gift boxes of glossy pralines in pleated paper cups: domes, squares, shells, hearts and truffles with drizzle, nuts and gold leaf, one bitten so its filling shows, some cups already empty, with lids and ribbons.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const assortment = getParam(options, paramDefs, 'assortment');
    const emptied = getParam(options, paramDefs, 'emptied');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [tilt, slideX, slideY, deal, cloth] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white, shadow } = palette;
    const [gold, red] = [role(44, 0.2), role(4, 0.6)];
    const warm = lerpColor(red, gold, 0.42);
    const colors: Colors = {
      ...palette,
      bitter: single ? lerpColor(light, dark, 0.96) : lerpColor(deep(warm, 0.68), dark, 0.2),
      milk: single ? lerpColor(light, dark, 0.64) : deep(warm, 0.42),
      ivory: single ? lerpColor(light, dark, 0.03) : pale(gold, 0.72),
      ruby: single ? lerpColor(light, dark, 0.32) : pale(role(350, 0), 0.3),
      gold,
      red,
      green: role(140, 0.5),
      blue: role(212, 0.8),
      violet: role(300, 0.7),
      orange: single ? lerpColor(light, dark, 0.4) : warm,
      caramel: single ? lerpColor(light, dark, 0.3) : lerpColor(gold, deep(warm, 0.4), 0.32),
      brights: single ? [0.86, 0.5, 0.7, 0.3].map((t) => lerpColor(light, dark, t)) : [role(4, 0), role(212, 0), role(140, 0), role(300, 0), role(350, 0), gold],
    };
    const chocolates = [colors.bitter, colors.milk, colors.bitter, colors.ivory, colors.milk, colors.ruby];

    const unit = Math.min(width, height) / granularity;
    const angle = (tilt - 0.5) * 0.3;
    const inPicture = pictureTest({ width, height }, { unit, angle });
    const pixel = 1 / unit;
    const reach = Math.hypot(width, height) / 2 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(angle);
    ctx.lineJoin = 'round';

    // ── Table cloth: small woven diamonds, tone on tone
    const thread = lerpColor(bg, pick(colors.brights, cloth), night ? 0.12 : 0.11);
    const weave = 0.09;
    if (weave > pixel * 5) {
      const [halfX, halfY] = [Math.min(reach, 60), Math.min(reach, 60)];
      ctx.fillStyle = thread;
      ctx.beginPath();
      for (let row = Math.floor(-halfY / weave); row * weave < halfY; row++) {
        for (let col = Math.floor(-halfX / weave); col * weave < halfX; col++) {
          const [x, y] = [(col + (row & 1) * 0.5) * weave, row * weave];
          if (!inPicture(x, y, weave)) continue;
          ctx.moveTo(x, y - 0.022);
          ctx.lineTo(x + 0.022, y);
          ctx.lineTo(x, y + 0.022);
          ctx.lineTo(x - 0.022, y);
          ctx.closePath();
        }
      }
      ctx.fill();
    }

    const designs = Math.max(2, Math.round((PIECES.length * (assortment - 0.2)) / 0.8));
    const tones = Math.min(1, 0.05 + assortment * 1.06);
    const cellSize = 0.152 * pieceSize;

    /** One place in a box */
    const serve = (x: number, y: number, r: number, own: Rand, index: number, lead: string, papers: readonly string[]) => {
      const [gone, chew, tone, turn, roll, paper] = rolls(own, 6);
      const m = new Maker(ctx, colors, pixel / r, forkRand(own));
      const which = (((index * 5 + Math.floor(deal * 40)) % designs) + designs) % designs;
      const form = PIECES[which];
      const color = pick(chocolates, ((tone * 0.75 + ((index * 0.37) % 1) * 0.25 + 1) % 1) * tones);
      const second = contrastingColor(color, [tone < 0.5 ? colors.ivory : colors.ruby, colors.ivory, colors.bitter], 1.8);
      const cup = contrastingColor(color, [pick(papers, paper), lead, white, colors.bitter], 1.45);
      const angular = form === PIECES[0] || form === PIECES[4] || form === PIECES[10] || form === PIECES[12] || form === PIECES[7];
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      paperCup(m, cup, angular ? 4.5 : 2, gone >= emptied);
      if (gone >= emptied) {
        ctx.save();
        ctx.scale(0.88, 0.88);
        ctx.rotate(angular ? (turn - 0.5) * 0.22 : (turn - 0.5) * 0.7);
        if (chew < 0.075) bitten(m, color, second, roll, turn);
        else form(m, color, second, roll);
        ctx.restore();
      }
      ctx.restore();
    };

    interface Box {
      shape: Trace;
      /** Places as x, y */
      spots: Dot[];
      r: number;
      lines?: Trace;
    }
    const oblong = (roomX: number, roomY: number): Box => {
      const [cols, rows] = [Math.max(1, Math.floor((roomX - 0.03) / cellSize + 0.12)), Math.max(1, Math.floor((roomY - 0.03) / cellSize + 0.12))];
      const [cw, ch] = [cellSize, cellSize];
      const [w, h] = [cols * cw + 0.03, rows * ch + 0.03];
      const spots = Array.from({ length: cols * rows }, (_, i): Dot => [((i % cols) - (cols - 1) / 2) * cw, (Math.floor(i / cols) - (rows - 1) / 2) * ch]);
      return {
        shape: slab(-w / 2, -h / 2, w, h, 0.022),
        spots,
        r: Math.min(cw, ch) / 2 / 1.2,
        lines: (p) => {
          for (let i = 1; i < cols; i++) {
            p.moveTo((i - cols / 2) * cw, -h / 2);
            p.lineTo((i - cols / 2) * cw, h / 2);
          }
          for (let i = 1; i < rows; i++) {
            p.moveTo(-w / 2, (i - rows / 2) * ch);
            p.lineTo(w / 2, (i - rows / 2) * ch);
          }
        },
      };
    };
    const heartBox = (s: number): Box => {
      const half: readonly [Dot, Dot, Dot, Dot][] = [
        [[0, 0.86], [0.5, 0.52], [1.06, 0.2], [1.02, -0.32]],
        [[1.02, -0.32], [0.96, -0.86], [0.28, -0.92], [0, -0.5]],
      ];
      const rim: Dot[] = half.flatMap(([a, b, c, d]) =>
        Array.from({ length: 12 }, (_, i): Dot => {
          const t = i / 12;
          const k = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
          return [a[0] * k[0] + b[0] * k[1] + c[0] * k[2] + d[0] * k[3], a[1] * k[0] + b[1] * k[1] + c[1] * k[2] + d[1] * k[3]];
        }),
      );
      rim.push([0, -0.5]);
      const room = (cellSize * 0.42) / s;
      const fits = (x: number, y: number) => {
        const u = Math.abs(x);
        let inside = false;
        for (let i = 0; i < rim.length; i++) {
          const [a, b] = [rim[i], rim[(i + 1) % rim.length]];
          if (Math.hypot(a[0] - u, a[1] - y) < room) return false;
          if (a[1] > y !== b[1] > y && u < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
        return inside;
      };
      // The layout with the most pieces wins, as in a real box.
      let spots: Dot[] = [];
      const step = cellSize / s;
      for (let k = 0; k < 24; k++) {
        const found: Dot[] = [];
        const top = -1 + (k % 12) * (step / 12);
        for (let row = 0; row * step * 0.88 < 2; row++) {
          for (let col = -8; col <= 8; col++) {
            const [x, y] = [(col + ((row + Math.floor(k / 12)) & 1) * 0.5) * step, top + row * step * 0.88];
            if (fits(x, y)) found.push([x * s, y * s]);
          }
        }
        if (found.length > spots.length) spots = found;
      }
      return {
        shape: closed([0, 0.86 * s], [-0.5 * s, 0.52 * s, -1.06 * s, 0.2 * s, -1.02 * s, -0.32 * s], [-0.96 * s, -0.86 * s, -0.28 * s, -0.92 * s, 0, -0.5 * s], [0.28 * s, -0.92 * s, 0.96 * s, -0.86 * s, 1.02 * s, -0.32 * s], [1.06 * s, 0.2 * s, 0.5 * s, 0.52 * s, 0, 0.86 * s]),
        spots,
        r: cellSize / 2 / 1.2,
      };
    };
    const roundBox = (s: number): Box => {
      const spots: Dot[] = [];
      let far = s - cellSize * 0.52;
      for (; far > cellSize * 0.55; far -= cellSize) {
        const n = Math.floor(Math.PI / Math.asin(Math.min(1, (cellSize * 0.98) / 2 / far)));
        for (let i = 0; i < n; i++) spots.push([Math.cos((i / n) * TAU + far * 9) * far, Math.sin((i / n) * TAU + far * 9) * far]);
      }
      if (far > -cellSize * 0.1) spots.push([0, 0]);
      return { shape: oval(0, 0, s), spots, r: cellSize / 2 / 1.2 };
    };

    const drawLid = (box: Box, own: Rand) => {
      const [skin, , ribbonRoll, lidRoll] = rolls(own, 5);
      const card = pick(colors.brights, skin);
      const outside = night ? lerpColor(card, dark, 0.12) : card;
      if (lidRoll < 0.62) {
        const second = contrastingColor(outside, [pick(colors.brights, ribbonRoll), gold, white], 1.35);
        const [dx, dy] = [(lidRoll - 0.31) * 0.34, (ribbonRoll < 0.5 ? -1 : 1) * 0.12];
        ctx.save();
        ctx.translate(dx, dy);
        ctx.rotate((ribbonRoll - 0.5) * 0.5);
        ctx.save();
        ctx.translate(0.014, 0.024);
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.24), box.shape);
        ctx.restore();
        fill(ctx, deep(outside, 0.1), box.shape);
        within(ctx, box.shape, () => {
          fill(ctx, second, (p) => {
            p.rect(-0.26, -1, 0.05, 2);
            p.rect(-1, 0.1, 2, 0.05);
            p.rect(0.24, -1, 0.05, 2);
            p.rect(-1, -0.18, 2, 0.05);
          });
        });
        ctx.restore();
      }
    };
    const drawBox = (box: Box, own: Rand, key: number) => {
      const [skin, inner, , , paperRoll] = rolls(own, 5);
      const card = pick(colors.brights, skin);
      const outside = night ? lerpColor(card, dark, 0.12) : card;
      const lining = contrastingColor(colors.milk, [[colors.ivory, gold, pale(card, 0.7)][Math.floor(inner * 3)], colors.ivory], 1.8);
      const wall = 0.03;
      const grown = (extra: number, draw: () => void) => {
        ctx.save();
        // Boxes grow by a fixed rim, so scale from their own size
        ctx.scale(1 + extra, 1 + extra);
        draw();
        ctx.restore();
      };
      ctx.save();
      ctx.translate(0.016, 0.03);
      grown(0.07, () => fill(ctx, withAlpha(shadow, night ? 0.55 : 0.28), box.shape));
      ctx.restore();
      grown(0.085, () => fill(ctx, deep(outside, 0.2), box.shape));
      ctx.save();
      ctx.translate(-0.003, -0.005);
      grown(0.075, () => fill(ctx, outside, box.shape));
      ctx.restore();
      grown(0.02, () => fill(ctx, deep(lining, 0.5), box.shape));
      within(ctx, box.shape, () => {
        fill(ctx, deep(lining, 0.12), box.shape);
        ctx.save();
        ctx.translate(wall * 0.3, wall * 0.5);
        fill(ctx, lining, box.shape);
        ctx.restore();
        if (box.lines && paperRoll < 0.55) {
          ctx.save();
          ctx.translate(0.002, 0.005);
          stroke(ctx, withAlpha(deep(lining, 0.6), 0.5), Math.max(0.009, pixel), box.lines);
          ctx.restore();
          stroke(ctx, pale(gold, 0.2), Math.max(0.007, pixel), box.lines);
        }
      });
      const papers = [[colors.bitter, gold, white], [white, pale(card, 0.4), gold], [gold, colors.bitter, card]][Math.floor(paperRoll * 3)];
      box.spots.forEach(([x, y], i) => serve(x, y, box.r, place(key, i, box.spots.length), i, card, papers));
    };

    // ── Boxes laid like bricks
    const [stepX, stepY] = [0.95, 0.655];
    const boxes: { x: number; y: number; w: number; h: number; lid: () => void; draw: () => void }[] = [];
    const n = [Math.ceil(reach / stepX) + 2, Math.ceil(reach / stepY) + 2];
    for (let row = -n[1]; row <= n[1]; row++) {
      for (let col = -n[0]; col <= n[0]; col++) {
        const x = (col + (row & 1) * 0.5 + slideX) * stepX;
        const y = (row + slideY) * stepY;
        if (!inPicture(x, y, 0.62)) continue;
        const own = place(1, col, row);
        const [jx, jy, turn] = rolls(own, 3);
        const kind = (((col * 2 + row * 3 + Math.floor(deal * 5)) % 5) + 5) % 5;
        const key = (col + 500) * 1009 + row + 500;
        const parts: { dx: number; dy: number; w: number; h: number; box: Box }[] =
          kind === 1
            ? [{ dx: 0, dy: 0.02, w: 0.6, h: 0.52, box: heartBox(0.32) }]
            : kind === 3
              ? [{ dx: -0.2, dy: 0, w: 0.56, h: 0.56, box: roundBox(0.262) }, { dx: 0.27, dy: 0.01, w: 0.32, h: 0.5, box: oblong(0.3, 0.48) }]
              : kind === 4
                ? [{ dx: 0, dy: -0.17, w: 0.86, h: 0.22, box: oblong(0.82, 0.19) }, { dx: 0.02, dy: 0.145, w: 0.8, h: 0.34, box: oblong(0.76, 0.335) }]
                : [{ dx: 0, dy: 0, w: 0.9, h: 0.56, box: oblong(kind === 0 ? 0.82 : 0.8, 0.505) }];
        parts.forEach((part, i) => {
          const [px, py] = [x + part.dx + (jx - 0.5) * 0.05, y + part.dy + (jy - 0.5) * 0.03];
          const lean = (turn - 0.5) * (kind === 1 ? 0.7 : 0.09) * (i ? -1 : 1);
          boxes.push({ x: px, y: py, w: part.w, h: part.h, lid: () => at(ctx, px, py, lean, 1, () => drawLid(part.box, place(2, col, row, i))), draw: () => at(ctx, px, py, lean, 1, () => drawBox(part.box, place(2, col, row, i), key * 3 + i)) });
        });
      }
    }

    boxes.forEach((box) => box.lid());

    // ── Loose sweets, foils and ribbons on the cloth, clear of the boxes
    const [cos, sin] = [Math.cos(angle), Math.abs(Math.sin(angle))];
    const field = { width: width * cos + height * sin, height: height * cos + width * sin };
    const loose = tossLayout(rand, {
      ...field,
      granularity: Math.min(field.width, field.height) / unit,
      gap: 0.012,
      tiers: [
        { radius: 0.07, jitter: 0.12 },
        { radius: 0.034, jitter: 0.2 },
        { radius: 0.015, jitter: 0.25, fill: 0.6 },
      ],
      accept: (ix, iy, ir) => {
        const [x, y, r] = [(ix - field.width / 2) / unit, (iy - field.height / 2) / unit, ir / unit];
        if (!inPicture(x, y, r * 1.5)) return false;
        return !boxes.some((box) => Math.abs(x - box.x) < box.w / 2 + r + 0.012 && Math.abs(y - box.y) < box.h / 2 + r + 0.012);
      },
    });
    for (const item of loose) {
      const [x, y, r] = [(item.x - field.width / 2) / unit, (item.y - field.height / 2) / unit, item.r / unit];
      if (r < pixel * 2.5) continue;
      const [what, tone, roll, turn] = rolls(item.rand, 4);
      const color = pick(colors.brights, tone);
      at(ctx, x, y, item.rotation, r, () => {
        const m = new Maker(ctx, colors, pixel / r, item.rand);
        if (item.tier === 0) {
          if (what < 0.5) {
            // Twist-wrapped sweet
            ctx.save();
            ctx.translate(0.05, 0.12);
            fill(ctx, withAlpha(shadow, 0.24), closed([-1, -0.42], [-0.5, -0.1], [-0.4, -0.56, 0.4, -0.56, 0.5, -0.1], [1, -0.42], [1, 0.42], [0.5, 0.1], [0.4, 0.56, -0.4, 0.56, -0.5, 0.1], [-1, 0.42]));
            ctx.restore();
            for (const dir of [-1, 1]) {
              fill(ctx, deep(color, 0.14), closed([dir * 0.42, 0], [dir * 1.05, -0.46], [dir * 0.94, -0.2], [dir * 1.08, 0], [dir * 0.94, 0.2], [dir * 1.05, 0.46]));
              fill(ctx, pale(color, 0.4), closed([dir * 0.42, 0], [dir * 1.0, -0.16], [dir * 1.0, 0.1]));
            }
            fill(ctx, color, oval(0, 0, 0.54, 0.46));
            const stripe = contrastingColor(color, [gold, white, dark], 1.4);
            within(ctx, oval(0, 0, 0.54, 0.46), () => {
              for (const sx of [-0.4, -0.05, 0.3]) fill(ctx, stripe, poly([[sx, -0.6], [sx + 0.14, -0.6], [sx + 0.04, 0.6], [sx - 0.1, 0.6]]));
            });
            fill(ctx, white, oval(-0.18, -0.24, 0.16, 0.055, -0.3));
          } else if (what < 0.8) {
            ctx.rotate(-item.rotation + (turn - 0.5));
            const choco = pick(chocolates, roll);
            PIECES[Math.floor(turn * designs)](m, choco, contrastingColor(choco, [colors.ivory, colors.bitter], 1.8), roll);
          } else {
            // Curl of ribbon
            for (const [shade, d] of [[withAlpha(shadow, 0.24), 0.1], [deep(color, 0.2), 0.03], [color, 0]] as const) {
              m.line(shade, 0.2, path([-1.1, -0.2 + d], [-0.7, -0.9 + d, -0.2, -0.5 + d, -0.5, 0 + d], [-0.8, 0.5 + d, 0.1, 0.8 + d, 0.2, 0.1 + d], [0.26, -0.5 + d, 0.9, -0.4 + d, 0.7, 0.1 + d], [0.6, 0.4 + d, 0.9, 0.7 + d, 1.1, 0.5 + d]));
            }
            m.line(pale(color, 0.5), 0.05, path([-1.0, -0.3], [-0.7, -0.8, -0.3, -0.5, -0.5, -0.06]));
          }
        } else if (item.tier === 1) {
          if (what < 0.5) {
            // Cocoa bean
            fill(ctx, withAlpha(shadow, 0.24), oval(0.1, 0.16, 0.92, 0.54));
            fill(ctx, colors.milk, oval(0, 0, 0.92, 0.54));
            fill(ctx, lerpColor(colors.milk, light, 0.16), oval(-0.1, -0.1, 0.7, 0.32));
            m.line(deep(colors.milk, 0.42), 0.1, path([-0.8, 0.04], [0, 0.2, 0.8, 0.02]));
          } else {
            ctx.rotate(-item.rotation);
            almond(m, 0, 0, 0.8, item.rotation);
          }
        } else if (what < 0.5) {
          fill(ctx, colors.milk, poly([[-0.8, -0.2], [0.1, -0.7], [0.9, 0.1], [0, 0.7]]));
        } else fill(ctx, gold, poly([[-0.6, -0.4], [0.3, -0.7], [0.8, 0.2], [-0.1, 0.7]]));
      });
    }
    boxes.forEach((box) => box.draw());
    ctx.restore();
  },
};
