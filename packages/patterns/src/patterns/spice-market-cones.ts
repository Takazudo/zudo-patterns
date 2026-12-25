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
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coneSize', label: 'Cone Height', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spiceMix', label: 'Kinds of Spices', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'stalls', label: 'Stalls (one long to many small)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (c: Ctx) => void;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  gold: string;
  orange: string;
  red: string;
  blue: string;
  green: string;
  violet: string;
  pink: string;
  brown: string;
  tan: string;
  cream: string;
  black: string;
  brass: string;
  brights: string[];
}

// ── Spices ──────────────────────────────────────────────────────────────────

/** One piece of a heap: at the origin, size 1, lit tone and shade tone given */
type Piece = (ctx: Ctx, tone: string, shade: string, gleam: string, roll: number) => void;
interface Spice {
  color: (c: Colors) => string;
  /** Powder has grains only on its edge; a heap is made of pieces of this size (share of the cone's half width) */
  piece?: Piece;
  size?: number;
  coarse?: boolean;
  /** Second colour in rings, as sellers lay it on powder */
  rings?: (c: Colors) => string;
}

const seed: Piece = (ctx, tone, shade) => {
  fill(ctx, shade, oval(0.08, 0.1, 1, 0.42));
  fill(ctx, tone, oval(0, 0, 0.94, 0.34));
};
const ball: Piece = (ctx, tone, shade, gleam) => {
  fill(ctx, shade, oval(0, 0, 1));
  fill(ctx, tone, oval(-0.12, -0.14, 0.78));
  fill(ctx, gleam, oval(-0.34, -0.38, 0.2, 0.14, -0.6));
};
const wrinkled: Piece = (ctx, tone, shade, gleam) => {
  ball(ctx, tone, shade, gleam, 0);
  stroke(ctx, shade, 0.13, (c) => {
    c.moveTo(-0.6, 0.2);
    c.quadraticCurveTo(-0.1, -0.1, 0.2, 0.5);
    c.moveTo(0.1, -0.6);
    c.quadraticCurveTo(0.2, -0.1, 0.7, 0.1);
  });
};
const star: Piece = (ctx, tone, shade, gleam) => {
  for (let i = 0; i < 8; i++) {
    at(ctx, 0, 0, (i / 8) * TAU, 1, () => {
      fill(ctx, i % 2 ? tone : shade, closed([0.1, 0], [0.4, -0.34, 0.72, -0.2, 1.04, 0], [0.72, 0.2, 0.4, 0.34, 0.1, 0]));
      fill(ctx, gleam, oval(0.6, 0, 0.13, 0.075));
    });
  }
};
const stick: Piece = (ctx, tone, shade, gleam) => {
  fill(ctx, shade, slab(-1, -0.2, 2, 0.44, 0.08));
  fill(ctx, tone, slab(-1, -0.2, 2, 0.28, 0.08));
  stroke(ctx, gleam, 0.05, path([-0.85, -0.1], [0.8, -0.1]));
  for (const y of [-0.1, 0.1]) fill(ctx, shade, oval(0.97, y * 0.9 + 0.01, 0.09, 0.12));
  for (const y of [-0.1, 0.1]) stroke(ctx, gleam, 0.04, oval(0.97, y * 0.9 + 0.01, 0.05, 0.07));
};
const pod: Piece = (ctx, tone, shade, gleam) => {
  const shape: Trace = closed([-1, 0], [-0.5, -0.56, 0.5, -0.5, 1, 0], [0.5, 0.5, -0.5, 0.56, -1, 0]);
  fill(ctx, shade, shape);
  fill(ctx, tone, closed([-0.95, -0.04], [-0.5, -0.5, 0.5, -0.46, 0.94, -0.04], [0.4, 0.22, -0.4, 0.26, -0.95, -0.04]));
  stroke(ctx, gleam, 0.06, path([-0.8, -0.03], [0, -0.26, 0.8, -0.03]));
};
const chilli: Piece = (ctx, tone, shade, gleam) => {
  fill(ctx, shade, closed([-0.9, -0.16], [-0.4, -0.42, 0.5, -0.3, 1.05, 0.3], [0.5, 0.24, -0.4, 0.4, -0.9, 0.16]));
  fill(ctx, tone, closed([-0.88, -0.16], [-0.4, -0.4, 0.5, -0.28, 1.0, 0.24], [0.4, 0.02, -0.4, 0.16, -0.88, 0.02]));
  stroke(ctx, gleam, 0.07, path([-0.6, -0.16], [-0.1, -0.26, 0.4, -0.08]));
  stroke(ctx, shade, 0.14, path([-0.9, 0], [-1.16, -0.1, -1.24, -0.26]));
};
const leaf: Piece = (ctx, tone, shade, gleam) => {
  fill(ctx, shade, closed([-1, 0.05], [-0.4, -0.5, 0.5, -0.5, 1, 0.05], [0.5, 0.6, -0.4, 0.6, -1, 0.05]));
  fill(ctx, tone, closed([-1, 0], [-0.4, -0.52, 0.5, -0.52, 1, 0], [0.3, 0.12, -0.4, 0.12, -1, 0]));
  stroke(ctx, gleam, 0.06, path([-1, 0], [0.9, 0.02]));
};
const bud: Piece = (ctx, tone, shade, gleam) => {
  fill(ctx, shade, closed([0, 0.95], [-0.95, 0.6, -0.8, -0.6, 0, -0.95], [0.8, -0.6, 0.95, 0.6, 0, 0.95]));
  fill(ctx, tone, closed([-0.1, 0.8], [-0.9, 0.4, -0.7, -0.5, -0.1, -0.8], [0.3, -0.3, 0.2, 0.4, -0.1, 0.8]));
  stroke(ctx, gleam, 0.08, path([-0.4, -0.3], [0.1, -0.6, 0.44, -0.24]));
  stroke(ctx, gleam, 0.08, path([-0.3, 0.06], [0.1, -0.26, 0.4, 0.1]));
};
const crystal: Piece = (ctx, tone, shade, gleam) => {
  fill(ctx, shade, poly([[-0.8, -0.2], [0.1, -0.8], [0.9, -0.1], [0.5, 0.75], [-0.5, 0.7]]));
  fill(ctx, tone, poly([[-0.8, -0.2], [0.1, -0.8], [0.3, 0.1], [-0.5, 0.7]]));
  fill(ctx, gleam, poly([[-0.8, -0.2], [0.1, -0.8], [0.0, -0.2]]));
};
const clove: Piece = (ctx, tone, shade, gleam) => {
  stroke(ctx, shade, 0.34, path([-0.9, 0.1], [0.3, 0]));
  stroke(ctx, tone, 0.2, path([-0.86, 0.04], [0.3, -0.05]));
  for (const a of [-0.9, 0, 0.9]) stroke(ctx, shade, 0.2, path([0.3, 0], [0.3 + Math.cos(a) * 0.42, Math.sin(a) * 0.42]));
  fill(ctx, gleam, oval(0.62, 0, 0.2));
};
const root: Piece = (ctx, tone, shade, gleam) => {
  const shape: Trace = closed([-1, 0], [-1.0, -0.5, -0.3, -0.46, -0.1, -0.36], [0.0, -0.9, 0.44, -0.86, 0.36, -0.34], [0.9, -0.44, 1.2, 0.2, 0.7, 0.34], [0.2, 0.44, -0.9, 0.6, -1, 0]);
  fill(ctx, shade, shape);
  at(ctx, -0.05, -0.07, 0, 0.84, () => fill(ctx, tone, shape));
  stroke(ctx, shade, 0.07, (c) => {
    for (const x of [-0.6, -0.2, 0.3, 0.6]) {
      c.moveTo(x, -0.3);
      c.quadraticCurveTo(x + 0.12, 0, x, 0.26);
    }
  });
  fill(ctx, gleam, oval(0.78, 0.02, 0.14, 0.18));
};
const thread: Piece = (ctx, tone, shade, _gleam, roll) => {
  stroke(ctx, shade, 0.16, path([-1, 0.1], [-0.2, -0.6 + roll, 1, 0.2]));
  stroke(ctx, tone, 0.12, path([-0.9, -0.2], [0.2, 0.6 - roll, 0.9, -0.3]));
};

/** In dealing order: neighbours in the list look different in colour and in grain. */
const SPICES: readonly Spice[] = [
  { color: (c) => c.gold },
  { color: (c) => c.red },
  { color: (c) => c.green, piece: pod, size: 0.12 },
  { color: (c) => c.blue },
  { color: (c) => c.orange, coarse: true },
  { color: (c) => c.brown, piece: star, size: 0.17 },
  { color: (c) => c.violet, rings: (c) => c.gold },
  { color: (c) => c.black, piece: wrinkled, size: 0.075 },
  { color: (c) => c.gold, rings: (c) => c.red },
  { color: (c) => c.red, piece: chilli, size: 0.23 },
  { color: (c) => c.cream, piece: crystal, size: 0.075 },
  { color: (c) => c.green, coarse: true },
  { color: (c) => c.tan, piece: stick, size: 0.32 },
  { color: (c) => c.pink, piece: bud, size: 0.12 },
  { color: (c) => c.brown },
  { color: (c) => c.tan, piece: seed, size: 0.07 },
  { color: (c) => c.orange, piece: root, size: 0.2 },
  { color: (c) => c.blue, rings: (c) => c.cream },
  { color: (c) => c.brown, piece: wrinkled, size: 0.16 },
  { color: (c) => c.red, piece: thread, size: 0.13 },
  { color: (c) => c.green, piece: leaf, size: 0.22 },
  { color: (c) => c.pink, piece: ball, size: 0.075 },
  { color: (c) => c.black, piece: clove, size: 0.13 },
  { color: (c) => c.cream, coarse: true },
];

/** Depth of the round base seen from a little above, for a half width of 1 */
const BASE = 0.3;

class Market {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    /** One screen pixel in drawing units */
    readonly px: number,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  /** Half width at a height t from 0 (tip) to 1 (base): loose powder lies in a slightly hollow slope. */
  slope(t: number, soft: number) {
    return Math.pow(t, soft);
  }

  cone(spice: Spice, tall: number, rand: Rand) {
    const { ctx, c, px } = this;
    const color = spice.color(c);
    const lit = c.pale(color, 0.12);
    const soft = spice.piece ? 0.9 : 1.08;
    const tip = -tall;
    const wave = rolls(rand, 40);
    const jag = (i: number) => (wave[((i % 40) + 40) % 40] - 0.5) * 0.024;
    const n = 16;
    const side = (dir: number): Dot[] => Array.from({ length: n + 1 }, (_, i) => {
      const t = i / n;
      return [dir * (this.slope(t, soft) + (i && i < n ? jag(i + dir * 9) : 0)), mix(tip, 0, t)] as const;
    });
    const outline: Trace = (p) => {
      const left = side(-1);
      p.moveTo(0, tip);
      left.forEach(([x, y]) => p.lineTo(x, y));
      p.ellipse(0, 0, 1, BASE, 0, Math.PI, 0, true);
      side(1).reverse().forEach(([x, y]) => p.lineTo(x, y));
      p.closePath();
    };
    fill(ctx, color, outline);
    // Shaded half, with a grainy border where powder slides
    const ridge = (t: number) => (0.1 + 0.13 * t) * this.slope(t, soft) + (t > 0.02 && t < 0.99 ? jag(Math.round(t * 57)) * 2.6 * t : 0);
    const foot = Math.sqrt(1 - ridge(1) ** 2) * BASE;
    const dark: Trace = (p) => {
      p.moveTo(0, tip);
      for (let i = 1; i <= 22; i++) p.lineTo(ridge(i / 22), mix(tip, foot, i / 22));
      p.ellipse(0, 0, 1, BASE, 0, Math.acos(Math.min(1, ridge(1))), 0, true);
      side(1).reverse().forEach(([x, y]) => p.lineTo(x, y));
      p.closePath();
    };
    const spots = rolls(rand, 240);
    within(ctx, outline, () => {
      if (spice.rings) {
        const other = spice.rings(c);
        for (const [from, to] of [[0.3, 0.43], [0.62, 0.74]]) {
          fill(ctx, other, (p) => {
            const [a, b] = [this.slope(from, soft), this.slope(to, soft)];
            p.moveTo(-a * 1.1, mix(tip, 0, from));
            p.ellipse(0, mix(tip, 0, from), a * 1.1, BASE * a, 0, Math.PI, 0, true);
            p.lineTo(b * 1.1, mix(tip, 0, to));
            p.ellipse(0, mix(tip, 0, to), b * 1.1, BASE * b, 0, 0, Math.PI);
            p.closePath();
          });
        }
      }
      if (!spice.piece) {
        // Light catches the left slope
        fill(ctx, withAlpha(c.pale(color, 0.7), 0.3), (p) => {
          p.moveTo(0, tip);
          p.lineTo(-1.1, 0.02);
          p.lineTo(-0.5, 0.2);
          p.closePath();
        });
        fill(ctx, withAlpha(c.deep(color, c.single ? 0.75 : 0.62), 0.42), dark);
        // Little slides: they start narrow and fan out below
        for (let i = 0; i < 5; i++) {
          const [x, from, long] = [spots[i] * 1.3 - 0.85, 0.24 + spots[i + 6] * 0.4, 0.2 + spots[i + 12] * 0.3];
          const to = Math.min(1.1, from + long);
          const [xa, xb] = [x * this.slope(from, soft), x * this.slope(Math.min(1, to), soft)];
          fill(ctx, withAlpha(x > 0.2 ? c.deep(color, 0.45) : c.pale(color, 0.55), 0.4), closed([xa, mix(tip, 0, from)], [xb - 0.09, mix(tip, 0, to)], [xb, mix(tip, 0, to) + 0.05, xb + 0.08, mix(tip, 0, to) - 0.01]));
        }
        const grain = spice.coarse ? 0.02 : 0.0125;
        const size = Math.max(grain, px * 0.75);
        const count = px > 0.05 ? 0 : px > 0.025 ? 28 : spice.coarse ? 118 : 74;
        for (let i = 0; i < count; i++) {
          const t = Math.sqrt(0.02 + spots[i] * 0.98);
          // Most grains lie along the border of light and shade
          const near = i % 5 < 3 ? ridge(t) + (spots[i + 120] - 0.5) * 0.24 * t : (spots[i + 120] * 1.8 - 0.9) * this.slope(t, soft);
          const inShade = near > ridge(t);
          fill(ctx, inShade ? (i % 2 ? color : lit) : i % 3 ? c.deep(color, 0.36) : c.pale(color, 0.6), oval(near, mix(tip, foot, t), size * (0.7 + spots[(i * 7) % 240] * 0.8)));
        }
      }
    });
    if (spice.piece) {
      // A heap: rows from the tip down, so that the front lies on top
      const s = Math.max(spice.size ?? 0.1, px * 2.1);
      const step = s * (spice.piece === stick || spice.piece === chilli || spice.piece === leaf ? 0.62 : 0.94);
      const flat = spice.piece === seed || spice.piece === thread;
      fill(ctx, c.deep(color, 0.45), outline);
      ctx.lineCap = 'round';
      const rows = Math.ceil((tall + BASE) / (step * 0.8));
      for (let row = 0; row <= rows; row++) {
        const y = tip + s * 0.5 + (row / rows) * (tall + BASE - s * 0.7);
        const t = Math.min(1, (y - tip) / tall);
        const half = y > 0 ? Math.sqrt(Math.max(0, 1 - (y / BASE) ** 2)) : this.slope(t, soft);
        const reach = Math.max(0, half - s * 0.35);
        const many = Math.max(1, Math.round((reach * 2) / (s * 1.7)) + 1);
        for (let i = 0; i < many; i++) {
          const roll = spots[(row * 31 + i * 17) % 240];
          const other = spots[(row * 13 + i * 41 + 7) % 240];
          const x = (many === 1 ? 0 : mix(-reach, reach, i / (many - 1))) + (roll - 0.5) * s * 0.7;
          const shadeAt = Math.max(0, Math.min(1, (x - ridge(Math.max(0.05, t))) / 0.16 + 0.5));
          const tone = lerpColor(c.pale(color, 0.1 + other * 0.24), c.deep(color, 0.28 + other * 0.1), shadeAt);
          at(ctx, x, y + (other - 0.5) * s * 0.4, flat ? roll * TAU : spice.piece === stick ? (roll - 0.5) * 1.5 : roll * TAU, s, () => spice.piece?.(ctx, tone, c.deep(tone, 0.34), c.pale(tone, 0.55), other));
        }
      }
    }
  }

  /** Burlap sack with a rolled rim. The rim's middle is the origin and its half width is 1. */
  sack(cloth: string, stamp: string, deepness: number, kind: number, inside: () => void) {
    const { ctx, c, px } = this;
    const body: Trace = closed([-1.02, 0.05], [-1.2, 0.5, -1.16, deepness * 0.8, -0.98, deepness], [-0.4, deepness + 0.16, 0.4, deepness + 0.16, 0.98, deepness], [1.16, deepness * 0.8, 1.2, 0.5, 1.02, 0.05]);
    fill(ctx, withAlpha(c.shadow, 0.3), oval(0.12, deepness + 0.02, 1.2, 0.2));
    fill(ctx, cloth, body);
    within(ctx, body, () => {
      fill(ctx, withAlpha(c.deep(cloth, 0.5), 0.36), closed([0.42, -0.1], [0.66, 0.5, 0.62, deepness, 0.4, deepness + 0.3], [1.5, deepness + 0.3], [1.5, -0.1]));
      if (px < 0.03) {
        stroke(ctx, withAlpha(c.deep(cloth, 0.45), 0.3), this.wide(0.012, 0.6), (p) => {
          for (let y = 0.1; y < deepness + 0.2; y += 0.085) {
            p.moveTo(-1.3, y);
            p.quadraticCurveTo(0, y + 0.3, 1.3, y);
          }
          for (let x = -1.1; x < 1.2; x += 0.1) {
            p.moveTo(x, -0.1);
            p.quadraticCurveTo(x * 1.16, deepness * 0.5, x * 0.95, deepness + 0.3);
          }
        });
      }
      // Creases below the rim
      ctx.lineCap = 'round';
      stroke(ctx, withAlpha(c.deep(cloth, 0.5), 0.6), this.wide(0.028), (p) => {
        for (const [x, long, dx] of [[-0.72, 0.36, -0.08], [-0.26, 0.26, 0.05], [0.3, 0.3, -0.04], [0.76, 0.42, 0.06]]) {
          p.moveTo(x, 0.3);
          p.quadraticCurveTo(x + dx, 0.4, x + dx * 1.6, 0.34 + long);
        }
      });
    });
    if (px < 0.05) at(ctx, -0.04, deepness * 0.62, 0, 0.24, () => this.mark(kind, stamp, cloth));
    // Rolled rim: its back half, the spice, then its front half
    const roll = 0.15;
    const rim = (from: number, to: number) => {
      ctx.lineCap = 'round';
      stroke(ctx, c.deep(cloth, 0.3), roll * 2, (p) => p.ellipse(0, 0.035, 1, BASE, 0, from, to));
      stroke(ctx, c.pale(cloth, 0.12), roll * 1.62, (p) => p.ellipse(0, 0, 1, BASE, 0, from, to));
      stroke(ctx, c.pale(cloth, 0.5), roll * 0.3, (p) => p.ellipse(-0.01, -0.055, 1, BASE, 0, from + 0.1, to - 0.1));
    };
    rim(Math.PI, TAU);
    inside();
    rim(0, Math.PI);
    if (px < 0.04) stroke(ctx, withAlpha(c.deep(cloth, 0.4), 0.6), this.wide(0.022, 0.6), (p) => {
      for (const a of [0.3, 0.8, 1.2, 1.9, 2.3, 2.8]) {
        const [x, y] = [Math.cos(a), Math.sin(a) * BASE];
        p.moveTo(x * 0.94, y - roll * 0.6);
        p.quadraticCurveTo(x * 1.02, y, x * 1.0 + 0.03, y + roll * 0.85);
      }
    });
  }

  /** Sign without words: sun, leaf, moon, drop, camel hump … */
  mark(kind: number, ink: string, paper: string) {
    const { ctx } = this;
    ctx.lineCap = 'round';
    if (kind === 0) {
      fill(ctx, ink, oval(0, 0, 0.5));
      stroke(ctx, ink, 0.15, (p) => {
        for (let i = 0; i < 10; i++) {
          p.moveTo(Math.cos((i / 10) * TAU) * 0.72, Math.sin((i / 10) * TAU) * 0.72);
          p.lineTo(Math.cos((i / 10) * TAU) * 1.05, Math.sin((i / 10) * TAU) * 1.05);
        }
      });
    } else if (kind === 1) {
      fill(ctx, ink, oval(0, 0, 0.95));
      fill(ctx, paper, oval(0.36, -0.16, 0.76));
    } else if (kind === 2) {
      fill(ctx, ink, closed([0, 1.05], [-1.0, 0.4, -0.7, -0.6, 0, -1.1], [0.7, -0.6, 1.0, 0.4, 0, 1.05]));
      stroke(ctx, paper, 0.12, path([0, 0.9], [0, -0.6]));
      stroke(ctx, paper, 0.1, (p) => {
        for (const y of [0.35, -0.1]) {
          p.moveTo(-0.44, y - 0.24);
          p.lineTo(0, y);
          p.lineTo(0.44, y - 0.24);
        }
      });
    } else if (kind === 3) {
      stroke(ctx, ink, 0.17, poly([[0, -1], [0.95, 0], [0, 1], [-0.95, 0]]));
      fill(ctx, ink, poly([[0, -0.52], [0.5, 0], [0, 0.52], [-0.5, 0]]));
    } else {
      for (let i = 0; i < 6; i++) fill(ctx, ink, oval(Math.cos((i / 6) * TAU) * 0.6, Math.sin((i / 6) * TAU) * 0.6, 0.36));
      fill(ctx, paper, oval(0, 0, 0.3));
    }
  }

  /** Bowl, basket or copper pan; the rim's middle is the origin and its half width is 1. */
  bowl(kind: number, glaze: string, inside: () => void) {
    const { ctx, c } = this;
    const deepness = 0.72;
    const body: Trace = kind === 1 ? closed([-1, 0], [-0.98, 0.4, -0.86, 0.62, -0.8, deepness], [-0.3, deepness + 0.12, 0.3, deepness + 0.12, 0.8, deepness], [0.86, 0.62, 0.98, 0.4, 1, 0]) : closed([-1, 0], [-0.94, 0.42, -0.6, 0.6, -0.42, deepness], [-0.2, deepness + 0.08, 0.2, deepness + 0.08, 0.42, deepness], [0.6, 0.6, 0.94, 0.42, 1, 0]);
    const ink = contrastingColor(glaze, [c.white, c.gold, c.dark], 1.6);
    fill(ctx, withAlpha(c.shadow, 0.3), oval(0.08, deepness + 0.02, 0.86, 0.12));
    fill(ctx, glaze, body);
    within(ctx, body, () => {
      if (kind === 1) {
        // Wicker
        for (let row = 0; row < 5; row++) {
          for (let i = 0; i < 9; i++) {
            const x = -1.05 + i * 0.25 + (row % 2) * 0.125;
            fill(ctx, (i + row) % 2 ? c.deep(glaze, 0.22) : c.pale(glaze, 0.18), slab(x, 0.1 + row * 0.15 + 0.24 * (1 - x * x) * 0.5, 0.22, 0.12, 0.05));
          }
        }
      } else if (kind === 0) {
        stroke(ctx, ink, this.wide(0.05), (p) => {
          for (let i = 0; i <= 16; i++) {
            const x = -1.05 + (i / 16) * 2.1;
            const y = 0.24 + 0.27 * Math.sqrt(Math.max(0, 1 - Math.min(1, x * x))) + (i % 2 ? 0.07 : -0.07);
            if (i) p.lineTo(x, y);
            else p.moveTo(x, y);
          }
        });
        stroke(ctx, ink, this.wide(0.03), (p) => p.ellipse(0, 0.1, 1, BASE, 0, 0, Math.PI));
      } else {
        for (let i = 0; i < 7; i++) fill(ctx, ink, oval(-0.78 + i * 0.26, 0.28 + 0.2 * Math.sqrt(1 - (i / 3 - 1) ** 2 * 0.8), 0.055));
        stroke(ctx, ink, this.wide(0.028), (p) => p.ellipse(0, 0.42, 0.9, BASE, 0, 0, Math.PI));
      }
      fill(ctx, withAlpha(c.deep(glaze, 0.5), 0.36), closed([0.36, -0.1], [0.6, 0.4, 0.3, 0.9, 0.2, 1.1], [1.3, 1.1], [1.3, -0.1]));
    });
    fill(ctx, c.deep(glaze, 0.42), oval(0, 0, 1.03, BASE * 1.05));
    ctx.save();
    ctx.scale(0.94, 0.94);
    inside();
    ctx.restore();
    ctx.lineCap = 'round';
    stroke(ctx, c.deep(glaze, 0.12), 0.12, (p) => p.ellipse(0, 0.02, 1, BASE, 0, -0.06, Math.PI + 0.06));
    stroke(ctx, c.pale(glaze, 0.45), 0.05, (p) => p.ellipse(0, 0, 1, BASE, 0, 0.9, Math.PI - 0.1));
  }

  /** Scoop stuck in the heap */
  scoop(turn: number, metal: string) {
    const { ctx, c } = this;
    ctx.save();
    ctx.rotate(turn);
    ctx.lineCap = 'round';
    stroke(ctx, c.deep(metal, 0.36), 0.15, path([0.02, -0.12], [0.02, -0.78]));
    stroke(ctx, metal, 0.1, path([0, -0.12], [0, -0.78]));
    fill(ctx, c.deep(metal, 0.3), oval(0, -0.8, 0.11));
    fill(ctx, metal, closed([-0.25, -0.12], [-0.28, 0.24, -0.16, 0.42, 0, 0.44], [0.16, 0.42, 0.28, 0.24, 0.25, -0.12], [0, -0.22, -0.25, -0.12]));
    fill(ctx, c.deep(metal, 0.4), closed([-0.18, -0.06], [-0.2, 0.2, -0.12, 0.36, 0, 0.36], [0.12, 0.36, 0.2, 0.2, 0.18, -0.06], [0, -0.14, -0.18, -0.06]));
    fill(ctx, c.pale(metal, 0.6), slab(-0.17, -0.02, 0.05, 0.24, 0.02));
    ctx.restore();
  }

  /** Price card on a stick; a small picture stands for the words */
  card(kind: number, color: string) {
    const { ctx, c } = this;
    const ink = contrastingColor(c.white, [color, c.dark], 1.7);
    ctx.lineCap = 'round';
    stroke(ctx, c.brown, 0.05, path([0, 0.36], [0, -0.1]));
    fill(ctx, withAlpha(c.shadow, 0.25), slab(-0.29, -0.55, 0.66, 0.48, 0.05));
    fill(ctx, c.white, slab(-0.33, -0.6, 0.66, 0.48, 0.05));
    at(ctx, -0.13, -0.36, 0, 0.12, () => this.mark(kind, ink, c.white));
    stroke(ctx, ink, 0.05, path([0.07, -0.44], [0.24, -0.44]));
    stroke(ctx, ink, 0.05, path([0.07, -0.3], [0.2, -0.3]));
  }
}

// scheme-mode: semantic — bg inside of the stalls, spices by hue, awnings, sacks and bowls from all fgColors
export const spiceMarketCones: PatternGenerator = {
  name: 'spice-market-cones',
  displayName: 'Spice Market Cones',
  description:
    'A spice bazaar with sacks and bowls heaped into perfect cones: turmeric, paprika, peppercorns, star anise, cinnamon, cardamom and rosebuds, with scoops, brass scales and dried chillies under striped awnings. Travel market scene.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coneSize = getParam(options, paramDefs, 'coneSize');
    const spiceMix = getParam(options, paramDefs, 'spiceMix');
    const stalls = getParam(options, paramDefs, 'stalls');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single: mono, night, white, shadow } = palette;
    const [gold, red] = [role(44, 0.3), role(4, 0.64)];
    const brown = mono ? lerpColor(light, dark, 0.78) : deep(lerpColor(red, gold, 0.42), 0.44);
    const colors: Colors = {
      ...palette,
      gold,
      orange: mono ? lerpColor(light, dark, 0.42) : lerpColor(gold, red, 0.46),
      red,
      blue: role(212, 0.82),
      green: role(140, 0.52),
      violet: role(300, 0.72),
      pink: mono ? lerpColor(light, dark, 0.22) : lerpColor(role(350, 0), pale(red, 0.3), 0.3),
      brown,
      tan: mono ? lerpColor(light, dark, 0.36) : lerpColor(brown, gold, 0.46),
      cream: lerpColor(gold, white, 0.8),
      black: mono ? lerpColor(light, dark, 0.94) : lerpColor(dark, brown, 0.16),
      brass: mono ? lerpColor(light, dark, 0.28) : lerpColor(gold, brown, 0.16),
      brights: mono ? [0.84, 0.62, 0.44, 0.72].map((t) => lerpColor(light, dark, t)) : [role(4, 0), role(212, 0), role(140, 0), role(300, 0), role(44, 0)],
    };
    const wood = night ? lerpColor(brown, dark, 0.24) : lerpColor(brown, gold, 0.14);
    const jute = mono ? lerpColor(light, dark, 0.2) : lerpColor(lerpColor(gold, brown, 0.24), light, night ? 0.3 : 0.45);

    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';

    const kinds = Math.max(6, Math.round(SPICES.length * spiceMix));
    const wideStall = mix(1.75, 0.8, stalls);

    const hanging = (x: number, y: number, own: Rand) => {
      const [kind, long, tone, sway] = rolls(own, 4);
      const spots = rolls(own, 60);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((sway - 0.5) * 0.08);
      ctx.lineCap = 'round';
      const cord = night ? lerpColor(light, dark, 0.3) : lerpColor(brown, light, 0.2);
      const reach = 0.13 + long * 0.09;
      if (kind < 0.4) {
        // String of dried chillies
        stroke(ctx, cord, Math.max(0.005, px), path([0, -0.04], [0, reach]));
        const color = tone < 0.75 ? red : colors.orange;
        for (let i = 0; i < 18; i++) {
          const t = i / 17;
          const w = Math.sin(Math.min(1, t * 1.25 + 0.16) * Math.PI) * 0.6 + 0.4;
          const dir = i % 2 ? 1 : -1;
          at(ctx, dir * 0.016 * w, 0.02 + t * reach, Math.PI / 2 - dir * (0.25 + spots[i] * 0.5), 0.034 + spots[i + 20] * 0.01, () => chilli(ctx, i % 3 ? color : deep(color, 0.16), deep(color, 0.36), pale(color, 0.45), 0));
        }
      } else if (kind < 0.62) {
        // Garlic braid
        stroke(ctx, cord, Math.max(0.007, px), path([0, -0.04], [0, reach]));
        for (let i = 0; i < 7; i++) {
          const [bx, by] = [(i % 2 ? 1 : -1) * 0.021, 0.02 + i * reach * 0.145];
          const bulb = tone < 0.5 ? white : colors.violet;
          fill(ctx, deep(bulb, 0.22), closed([bx, by - 0.034], [bx - 0.01, by - 0.012, bx - 0.032, by - 0.012, bx - 0.031, by + 0.012], [bx - 0.026, by + 0.034, bx + 0.026, by + 0.034, bx + 0.031, by + 0.012], [bx + 0.032, by - 0.012, bx + 0.01, by - 0.012, bx, by - 0.034]));
          fill(ctx, bulb, oval(bx - 0.004, by + 0.006, 0.022, 0.021));
          stroke(ctx, deep(bulb, 0.2), Math.max(0.003, px * 0.7), (p) => {
            p.moveTo(bx - 0.002, by - 0.02);
            p.quadraticCurveTo(bx - 0.014, by + 0.004, bx - 0.006, by + 0.026);
            p.moveTo(bx, by - 0.02);
            p.quadraticCurveTo(bx + 0.014, by + 0.004, bx + 0.008, by + 0.026);
          });
        }
      } else if (kind < 0.82) {
        // Glass lamp
        const glass = pick(colors.brights, tone);
        const ly = reach * 0.62;
        stroke(ctx, cord, Math.max(0.004, px), path([0, -0.04], [0, ly - 0.04]));
        fill(ctx, withAlpha(pale(gold, 0.4), night ? 0.12 : 0.22), oval(0, ly, 0.085));
        const lamp: Trace = closed([-0.014, ly - 0.05], [-0.066, ly - 0.03, -0.054, ly + 0.042, 0, ly + 0.062], [0.054, ly + 0.042, 0.066, ly - 0.03, 0.014, ly - 0.05]);
        fill(ctx, glass, lamp);
        within(ctx, lamp, () => {
          for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) fill(ctx, (i + j) % 2 ? pale(gold, 0.45) : pale(glass, 0.3), poly([[-0.048 + i * 0.032 + (j % 2) * 0.008, ly - 0.034 + j * 0.026 - 0.011], [-0.048 + i * 0.032 + 0.013 + (j % 2) * 0.008, ly - 0.034 + j * 0.026], [-0.048 + i * 0.032 + (j % 2) * 0.008, ly - 0.034 + j * 0.026 + 0.011], [-0.048 + i * 0.032 - 0.013 + (j % 2) * 0.008, ly - 0.034 + j * 0.026]]));
        });
        fill(ctx, colors.brass, slab(-0.022, ly - 0.062, 0.044, 0.016, 0.004));
        fill(ctx, colors.brass, oval(0, ly + 0.066, 0.009, 0.012));
      } else {
        // Bundle of herbs, head down
        stroke(ctx, cord, Math.max(0.005, px), path([0, -0.04], [0, 0.03]));
        const herb = tone < 0.7 ? colors.green : colors.violet;
        for (const layer of [0, 1]) {
          const n = 7 - layer * 2;
          for (let i = 0; i < n; i++) {
            const a = (i - (n - 1) / 2) * 0.17;
            const far = reach * (0.86 - layer * 0.16 + 0.2 * spots[i + layer * 9]);
            const tone2 = layer ? pale(herb, 0.16) : deep(herb, 0.2);
            at(ctx, 0, 0.028, a, 1, () => {
              stroke(ctx, deep(colors.green, 0.3), Math.max(0.004, px * 0.8), path([0, 0], [0, far]));
              for (let k = 0; k < 6; k++) {
                const y = far * (0.32 + k * 0.125);
                const s = 0.016 * (1.15 - k * 0.1);
                for (const dir of [-1, 1]) fill(ctx, tone2, oval(dir * s * 0.8, y, s, s * 0.46, dir * 0.75));
              }
              fill(ctx, tone2, oval(0, far + 0.004, 0.006, 0.013));
            });
          }
        }
        fill(ctx, red, slab(-0.012, 0.018, 0.024, 0.018, 0.005));
      }
      ctx.restore();
    };

    /** Brass scales on the shelf: base line at y */
    const scales = (x: number, y: number, own: Rand) => {
      const [tip, tone] = rolls(own, 2);
      const lean = (tip < 0.5 ? -1 : 1) * 0.018;
      const brass = colors.brass;
      const line = Math.max(0.009, px);
      ctx.lineCap = 'round';
      fill(ctx, deep(brass, 0.3), closed([x - 0.06, y], [x - 0.05, y - 0.024, x + 0.05, y - 0.024, x + 0.06, y]));
      stroke(ctx, deep(brass, 0.26), line * 1.9, path([x, y - 0.016], [x, y - 0.21]));
      stroke(ctx, pale(brass, 0.3), line * 0.8, path([x - 0.002, y - 0.02], [x - 0.002, y - 0.2]));
      stroke(ctx, brass, line * 1.4, path([x - 0.115, y - 0.19 + lean], [x, y - 0.225, x + 0.115, y - 0.19 - lean]));
      fill(ctx, brass, oval(x, y - 0.216, 0.014));
      for (const dir of [-1, 1]) {
        const [hx, hy] = [x + dir * 0.115, y - 0.19 - dir * lean];
        const py = hy + 0.112;
        stroke(ctx, deep(brass, 0.2), Math.max(0.003, px * 0.8), path([hx - 0.052, py], [hx, hy], [hx + 0.052, py]));
        if (dir < 0) fill(ctx, pick([gold, red, colors.green, colors.violet], tone), closed([hx - 0.04, py], [hx, py - 0.054], [hx + 0.04, py]));
        else for (const [dx, w] of [[-0.018, 0.026], [0.014, 0.02]]) fill(ctx, deep(brass, 0.4), slab(hx + dx - w / 2, py - w * 1.2, w, w * 1.2, 0.003));
        fill(ctx, brass, closed([hx - 0.058, py], [hx - 0.044, py + 0.034, hx + 0.044, py + 0.034, hx + 0.058, py]));
        stroke(ctx, pale(brass, 0.5), Math.max(0.003, px * 0.7), path([hx - 0.05, py + 0.004], [hx + 0.05, py + 0.004]));
      }
    };

    const sparrow = (x: number, y: number, size: number, own: Rand, flip: number) => {
      const [tone] = rolls(own, 1);
      const back = mono ? lerpColor(light, dark, 0.7) : tone < 0.6 ? brown : colors.blue;
      const belly = pale(back, 0.72);
      at(ctx, x, y, 0, size, () => {
        fill(ctx, deep(back, 0.2), closed([-0.42, -0.36], [-1.05, -0.2], [-1.0, -0.04], [-0.4, -0.12]));
        fill(ctx, belly, closed([-0.5, -0.3], [-0.46, 0.06, 0.32, 0.12, 0.5, -0.36], [0.6, -0.86, 0.1, -0.92, -0.02, -0.68], [-0.16, -0.5, -0.4, -0.56, -0.5, -0.3]));
        fill(ctx, back, closed([-0.5, -0.32], [-0.4, -0.58, -0.14, -0.5, 0.0, -0.68], [0.1, -0.94, 0.5, -0.88, 0.5, -0.66], [0.3, -0.62, 0.14, -0.56, 0.16, -0.36], [0.02, -0.1, -0.3, -0.12, -0.5, -0.32]));
        fill(ctx, deep(back, 0.34), closed([-0.46, -0.32], [-0.2, -0.46, 0.04, -0.4, 0.08, -0.3], [-0.04, -0.12, -0.3, -0.16, -0.46, -0.32]));
        fill(ctx, colors.dark, oval(0.32, -0.68, 0.05));
        fill(ctx, gold, closed([0.5, -0.72], [0.72, -0.6], [0.48, -0.56]));
        ctx.lineCap = 'round';
        stroke(ctx, deep(back, 0.3), 0.05, path([-0.02, 0], [-0.02, 0.18]));
        stroke(ctx, deep(back, 0.3), 0.05, path([0.14, 0], [0.14, 0.18]));
      }, flip);
    };

    const firstRow = Math.floor(-reachY + 0.5) - 1;
    const lastRow = Math.ceil(reachY + 0.5);
    for (let row = firstRow; row <= lastRow; row++) {
      if (row + 0.56 < -reachY || row - 0.56 > reachY) continue;
      const [slide, deal, slideSacks, slideBowls] = rolls(place(0, row), 4);
      const low = row + 0.5;
      const high = row - 0.5;
      const shelf = row + 0.075;

      // ── Inside of the stalls
      const firstStall = Math.floor(-reachX / wideStall - slide) - 1;
      const lastStall = Math.ceil(reachX / wideStall - slide) + 1;
      const looks = new Map<number, { awning: string; wall: string; rolls: number[] }>();
      for (let i = firstStall; i <= lastStall; i++) {
        const own = rolls(place(1, row, i), 8);
        // Neighbouring stalls never share a colour
        const awning = colors.brights[(((i * 2 + Math.floor(own[0] * 2) + Math.floor(deal * 5)) % colors.brights.length) + colors.brights.length) % colors.brights.length];
        const wall = night ? lerpColor(bg, awning, 0.17) : lerpColor(bg, awning, 0.2);
        looks.set(i, { awning, wall, rolls: own });
        const x = (i + slide) * wideStall;
        fill(ctx, wall, (p) => p.rect(x, high, wideStall + px, 1.001));
        // Pointed arches in the back
        const niche = night ? lerpColor(wall, dark, 0.45) : lerpColor(wall, awning, 0.16);
        const arches = Math.max(1, Math.round(wideStall / 0.42));
        for (let k = 0; k < arches; k++) {
          const [ax, aw] = [x + ((k + 0.5) / arches) * wideStall, (wideStall / arches) * 0.4];
          fill(ctx, niche, closed([ax - aw, shelf], [ax - aw, row - 0.15], [ax - aw, row - 0.27, ax - aw * 0.3, row - 0.3, ax, row - 0.37], [ax + aw * 0.3, row - 0.3, ax + aw, row - 0.27, ax + aw, row - 0.15], [ax + aw, shelf]));
        }
      }
      // ── Hanging goods
      const hangStep = 0.2;
      for (let i = Math.floor(-reachX / hangStep) - 1; i * hangStep < reachX + 0.2; i++) {
        const own = place(2, row, i);
        const [there, dx] = rolls(own, 2);
        if (there < 0.72) hanging((i + dx * 0.4) * hangStep, high + 0.13, own);
      }

      // ── Shelf with bowls
      fill(ctx, deep(wood, 0.4), (p) => p.rect(-reachX, shelf + 0.03, reachX * 2, 0.32));
      for (let i = firstStall; i <= lastStall; i++) {
        // Cloth over the front of the shelf
        const { awning } = looks.get(i) ?? { awning: red };
        const x = (i + slide) * wideStall;
        const cloth = lerpColor(awning, dark, night ? 0.5 : 0.16);
        fill(ctx, cloth, (p) => p.rect(x + 0.02, shelf + 0.03, wideStall - 0.04, 0.42));
        const trim = contrastingColor(cloth, [gold, white, dark], 1.5);
        const n = Math.max(2, Math.round((wideStall - 0.04) / 0.07));
        for (let k = 0; k < n; k++) {
          const tx = x + 0.02 + ((k + 0.5) / n) * (wideStall - 0.04);
          fill(ctx, trim, poly([[tx, shelf + 0.055], [tx + 0.016, shelf + 0.078], [tx, shelf + 0.101], [tx - 0.016, shelf + 0.078]]));
        }
      }
      fill(ctx, wood, (p) => p.rect(-reachX, shelf, reachX * 2, 0.032));
      fill(ctx, lerpColor(wood, light, 0.24), (p) => p.rect(-reachX, shelf, reachX * 2, 0.007));
      const spiceAt = (i: number, start: number) => SPICES[(((i + start) % kinds) + kinds) % kinds];
      const start = Math.floor(deal * 97) + row * 5;
      const bowlStep = 0.215;
      for (let i = Math.floor(-reachX / bowlStep - slideBowls) - 1; (i + slideBowls - 0.6) * bowlStep < reachX; i++) {
        const own = place(3, row, i);
        const [what, glazeRoll, form, grow, extra, sign] = rolls(own, 6);
        const x = (i + slideBowls) * bowlStep;
        if (what < 0.1) {
          at(ctx, x, shelf + 0.004, 0, 0.72, () => scales(0, 0, own));
          continue;
        }
        const r = 0.092 + grow * 0.012;
        ctx.save();
        ctx.translate(x, shelf - r * 0.72 + 0.002);
        ctx.scale(r, r);
        const m = new Market(ctx, colors, px / r);
        const kind = Math.floor(form * 3);
        const spice = spiceAt(i * 7 + 3, start);
        const tone = spice.color(colors);
        const glaze = kind === 1 ? lerpColor(jute, brown, 0.24) : contrastingColor(tone, [pick([...colors.brights, white, colors.brass], glazeRoll), white, dark], 1.35);
        m.bowl(kind, glaze, () => m.cone(spice, (1.32 + grow * 0.24) * coneSize, own));
        if (extra < 0.2) at(ctx, 0.28, -0.42 * coneSize, 0.5, 0.9, () => m.scoop(0, colors.brass));
        if (sign < 0.24) at(ctx, -0.4, -0.12, -0.1, 0.9, () => m.card(Math.floor(form * 15) % 5, pick(colors.brights, glazeRoll)));
        ctx.restore();
      }

      // ── Awnings with a scalloped hem
      for (let i = firstStall; i <= lastStall; i++) {
        const look = looks.get(i);
        if (!look) continue;
        const x = (i + slide) * wideStall;
        const n = Math.max(4, Math.round(wideStall / 0.088 / 2) * 2);
        const w = wideStall / n;
        const second = contrastingColor(look.awning, [look.rolls[1] < 0.72 ? white : gold, dark], 1.4);
        const hem = high + 0.118;
        fill(ctx, withAlpha(shadow, night ? 0.4 : 0.2), (p) => p.rect(x, hem, wideStall, 0.062));
        for (let k = 0; k < n; k++) {
          const tone = k % 2 ? second : look.awning;
          const sx = x + k * w;
          fill(ctx, tone, (p) => p.rect(sx, high, w + px * 0.5, hem - high + 0.002));
          fill(ctx, deep(tone, 0.14), (p) => {
            p.moveTo(sx, hem);
            p.lineTo(sx + w, hem);
            p.lineTo(sx + w, hem + 0.014);
            p.arc(sx + w / 2, hem + 0.014, w / 2, 0, Math.PI);
            p.closePath();
          });
        }
        fill(ctx, withAlpha(shadow, 0.12), (p) => p.rect(x, high, wideStall, 0.026));
        fill(ctx, withAlpha(white, 0.3), (p) => p.rect(x, hem - 0.012, wideStall, 0.006));
        // Post between two stalls
        fill(ctx, deep(wood, 0.1), (p) => p.rect(x - 0.012, hem - 0.006, 0.024, 0.92));
        fill(ctx, lerpColor(wood, light, 0.3), (p) => p.rect(x - 0.012, hem - 0.006, 0.007, 0.92));
      }

      // ── Front row: big sacks
      const sackStep = 0.315;
      for (let i = Math.floor(-reachX / sackStep - slideSacks) - 1; (i + slideSacks - 0.7) * sackStep < reachX; i++) {
        const own = place(4, row, i);
        const [grow, clothRoll, stampRoll, extra, sign, bird, dx] = rolls(own, 7);
        const r = 0.131 + grow * 0.014;
        const x = (i + slideSacks + (dx - 0.5) * 0.12) * sackStep;
        const y = low - 0.158 - grow * 0.02;
        const spice = spiceAt(i * 5, start + 11);
        const tone = spice.color(colors);
        const cloth = contrastingColor(tone, [clothRoll < 0.62 ? jute : lerpColor(pick(colors.brights, clothRoll * 9 % 1), light, 0.2), jute, white, dark], 1.25);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(r, r);
        const m = new Market(ctx, colors, px / r);
        const tall = (1.62 + grow * 0.24) * coneSize;
        m.sack(cloth, contrastingColor(cloth, [pick(colors.brights, stampRoll), dark, white], 1.5), 1.24, Math.floor(stampRoll * 37) % 5, () => {
          m.cone(spice, tall, own);
          if (extra < 0.34) at(ctx, extra < 0.17 ? -0.36 : 0.4, -0.5 * coneSize, extra < 0.17 ? -0.4 : 0.42, 0.95, () => m.scoop(0, extra < 0.1 ? wood : colors.brass));
          else if (sign < 0.4) at(ctx, sign < 0.2 ? -0.42 : 0.44, -0.24, sign < 0.2 ? -0.08 : 0.1, 0.95, () => m.card(Math.floor(stampRoll * 53) % 5, pick(colors.brights, clothRoll)));
        });
        ctx.restore();
        if (bird < 0.2 && 0.05 > px * 7) sparrow(x + (bird < 0.1 ? -1 : 1) * r * 0.72, y + r * 0.08, 0.05, own, bird < 0.1 ? 1 : -1);
      }
    }
    ctx.restore();
  },
};
