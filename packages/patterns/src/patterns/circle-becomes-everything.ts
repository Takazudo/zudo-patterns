import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'circleSize', label: 'Circle Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'disguise', label: 'Disguise (plain circles to things)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'order', label: 'Order (playful to strict)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Things that are circles. The circle has a radius of one and always the same outline. ─────────

const LINE = 0.085;

interface Paints {
  ink: string;
  pale: string;
  red: string;
  orange: string;
  yellow: string;
  green: string;
  leaf: string;
  sky: string;
  blue: string;
  navy: string;
  purple: string;
  pink: string;
  brown: string;
  cream: string;
  grey: string;
  skin: string;
}

interface Thing {
  color: (c: Paints) => string;
  /** Sticks out behind the circle */
  behind?: (pen: Pen, c: Paints) => void;
  /** Cut off at the outline */
  inside?: (pen: Pen, c: Paints) => void;
  /** Lies on top of the outline */
  above?: (pen: Pen, c: Paints) => void;
  /** Stays upright whatever the order */
  upright?: boolean;
}

const round = (r: number, x = 0, y = 0) => (ctx: Ctx) => ctx.arc(x, y, r, 0, TAU);
const ray = (a: number, r: number): Dot => [Math.cos(a) * r, Math.sin(a) * r];
const around = (count: number, draw: (a: number, i: number) => void, turn = 0) => {
  for (let i = 0; i < count; i++) draw((i / count) * TAU + turn, i);
};
const spiral = (from: number, to: number, turns: number, start = 0): Dot[] => Array.from({ length: Math.round(turns * 12) + 1 }, (_, i, all = Math.round(turns * 12)) => ray(start + (i / all) * turns * TAU, mix(from, to, i / all)));

function drawCircle(pen: Pen, thing: Thing, c: Paints) {
  thing.behind?.(pen, c);
  pen.disc(thing.color(c), 0, 0, 1);
  if (thing.inside) pen.clip(round(1), () => thing.inside?.(pen, c));
  pen.stroke(c.ink, LINE, round(1));
  thing.above?.(pen, c);
}

const catFace = (pen: Pen, c: Paints, glance: number) => {
  for (const side of [-1, 1]) {
    pen.disc(c.yellow, side * 0.4, -0.12, 0.23, 0.26);
    pen.disc(c.ink, side * 0.4 + glance * 0.13, -0.12, 0.085, 0.21);
    for (const y of [0.2, 0.36]) pen.line(c.pale, 0.05, [side * 0.32, y], [side * 0.86, y + (y - 0.3) * 1.2]);
  }
  pen.facet(c.pink, [-0.13, 0.16], [0.13, 0.16], [0, 0.32]);
  pen.curve(c.pale, 0.06, [[-0.24, 0.44], [-0.1, 0.5], [0, 0.34], [0.1, 0.5], [0.24, 0.44]]);
};
const catEars = (pen: Pen, color: string, c: Paints) => {
  for (const side of [-1, 1]) {
    pen.poly(color, [[side * 0.24, -0.9], [side * 0.82, -1.38], [side * 0.94, -0.4]], LINE * 2);
    pen.facet(c.pink, [side * 0.48, -0.92], [side * 0.76, -1.14], [side * 0.8, -0.72]);
  }
};
const CAT = (glance: number): Thing => ({ color: (c) => c.navy, behind: (pen, c) => catEars(pen, c.navy, c), inside: (pen, c) => catFace(pen, c, glance), upright: true });
const WHEEL: Thing = {
  color: (c) => c.ink,
  inside: (pen, c) => {
    pen.disc(c.sky, 0, 0, 0.78);
    around(8, (a) => pen.line(c.ink, 0.05, [0, 0], ray(a, 0.8)));
    pen.disc(c.red, 0, 0, 0.17);
    pen.arc(c.pale, 0.05, 0, 0, 0.89, 3.4, 4.6);
  },
};
const EYE = (glance: number): Thing => ({
  color: (c) => c.pale,
  inside: (pen, c) => {
    pen.disc(c.blue, glance * 0.3, 0, 0.56);
    around(12, (a) => pen.line(c.sky, 0.04, [glance * 0.3 + Math.cos(a) * 0.34, Math.sin(a) * 0.34], [glance * 0.3 + Math.cos(a) * 0.5, Math.sin(a) * 0.5]));
    pen.disc(c.ink, glance * 0.3, 0, 0.28);
    pen.disc(c.pale, glance * 0.3 - 0.13, -0.15, 0.1);
  },
  upright: true,
});

const FISH_BOWL: Thing = { // Goldfish bowl
  color: (c) => c.sky,
  behind: (pen, c) => pen.box(c.sky, -0.6, -1.16, 1.2, 0.34, 0.1, LINE * 2),
  inside: (pen, c) => {
    pen.flat(c.pale, -1, -1, 2, 0.52);
    pen.curve(c.blue, 0.06, [[-1, -0.46], [-0.5, -0.5], [0, -0.44], [0.5, -0.5], [1, -0.46]]);
    pen.blob(c.orange, [[-0.5, 0.06], [-0.14, -0.2], [0.24, 0.02], [0.6, -0.22], [0.6, 0.32], [0.24, 0.12], [-0.14, 0.32]], 0);
    pen.disc(c.ink, -0.26, 0.0, 0.06);
    for (const [x, y, r] of [[-0.62, -0.16, 0.07], [-0.7, -0.34, 0.05]]) pen.stroke(c.pale, 0.04, round(r, x, y));
    pen.flat(c.yellow, -1, 0.72, 2, 0.4);
    for (const side of [-0.6, -0.44]) pen.curve(c.leaf, 0.08, [[side, 0.8], [side - 0.08, 0.6], [side + 0.06, 0.44]]);
  },
  upright: true,
};
const PERSON: Thing = { // Somebody
  color: (c) => c.skin,
  behind: (pen, c) => {
    for (const side of [-1, 1]) pen.ball(c.skin, side * 1.02, 0.08, 0.17, 0.22, 0, LINE * 1.6);
  },
  inside: (pen, c) => {
    pen.form(c.ink, (p) => {
      p.moveTo(-1.1, -0.1);
      p.quadraticCurveTo(-0.6, -0.42, -0.2, -0.6);
      p.quadraticCurveTo(0.4, -0.3, 1.1, -0.2);
      p.lineTo(1.1, -1.2);
      p.lineTo(-1.1, -1.2);
      p.closePath();
    }, 0);
    for (const side of [-1, 1]) {
      pen.disc(c.ink, side * 0.36, 0.02, 0.085, 0.11);
      pen.disc(c.pink, side * 0.56, 0.32, 0.17, 0.13);
    }
    pen.curve(c.ink, 0.08, [[-0.28, 0.44], [0, 0.6], [0.28, 0.44]]);
  },
  upright: true,
};

const THINGS: readonly Thing[] = [
  { // Orange
    color: (c) => c.orange,
    inside: (pen, c) => {
      pen.disc(c.cream, 0, 0, 0.83);
      around(9, (a) => pen.blob(c.orange, [ray(a, 0.12), ray(a - 0.26, 0.62), ray(a - 0.2, 0.75), ray(a + 0.2, 0.75), ray(a + 0.26, 0.62)], 0));
    },
  },
  WHEEL,
  { // Moon
    color: (c) => c.yellow,
    inside: (pen, c) => {
      for (const [x, y, r] of [[-0.36, -0.3, 0.26], [0.42, 0.16, 0.32], [-0.2, 0.5, 0.17], [0.3, -0.56, 0.13], [-0.66, 0.2, 0.1]]) {
        pen.disc(deep(pen.look, c.yellow, 0.24), x, y, r);
        pen.disc(deep(pen.look, c.yellow, 0.1), x + r * 0.16, y + r * 0.18, r * 0.8);
      }
    },
  },
  { // Drum
    color: (c) => c.red,
    inside: (pen, c) => {
      pen.disc(c.cream, 0, 0, 0.8);
      around(10, (a) => pen.disc(c.yellow, ...ray(a, 0.9), 0.065));
      pen.stroke(deep(pen.look, c.cream, 0.18), 0.04, round(0.5));
    },
    above: (pen, c) => {
      for (const side of [-1, 1]) {
        pen.limb(c.brown, [[side * 1.06, 0.92], [side * 0.12, -0.18]], [0.055, 0.045], LINE);
        pen.ball(c.brown, side * 0.08, -0.24, 0.12, 0.12, 0, LINE);
      }
    },
  },
  EYE(0),
  { // Well
    color: (c) => c.grey,
    inside: (pen, c) => {
      around(11, (a) => pen.line(c.ink, 0.045, ray(a, 0.66), ray(a, 1)), 0.2);
      pen.disc(c.navy, 0, 0, 0.66);
      pen.disc(c.blue, 0.06, 0.08, 0.5);
      for (const y of [-0.06, 0.16]) pen.curve(c.sky, 0.06, [[-0.24, y + 0.04], [-0.08, y - 0.02], [0.1, y + 0.05], [0.28, y]]);
    },
    above: (pen, c) => {
      pen.line(c.ink, 0.2, [-1.08, -0.36], [1.08, -0.36]);
      pen.line(c.brown, 0.1, [-1.08, -0.36], [1.08, -0.36]);
      pen.line(c.ink, 0.06, [0.24, -0.32], [0.24, 0.12]);
      pen.poly(c.brown, [[0.06, 0.1], [0.42, 0.1], [0.36, 0.42], [0.12, 0.42]], LINE);
    },
    upright: true,
  },
  { // Plate
    color: (c) => c.pale,
    behind: (pen, c) => {
      for (const x of [-1.3, -1.18, -1.06]) pen.line(c.ink, 0.06, [x, -0.7], [x, -0.36]);
      pen.curve(c.ink, 0.07, [[-1.3, -0.36], [-1.18, -0.18], [-1.06, -0.36]]);
      pen.line(c.ink, 0.1, [-1.18, -0.2], [-1.18, 0.72]);
      pen.blob(c.ink, [[1.1, -0.72], [1.3, -0.44], [1.28, 0.06], [1.12, 0.1]], 0);
      pen.line(c.ink, 0.1, [1.17, 0.06], [1.17, 0.72]);
    },
    inside: (pen, c) => {
      pen.stroke(c.blue, 0.05, round(0.68));
      around(16, (a) => pen.disc(c.blue, ...ray(a, 0.84), 0.045));
      for (const [x, y] of [[-0.24, 0.2], [-0.06, 0.32], [-0.1, 0.12], [0.08, 0.2], [-0.32, 0.38]]) pen.disc(c.leaf, x, y, 0.11);
      pen.blob(c.orange, [[0.1, -0.4], [0.4, -0.16], [0.3, 0.06], [-0.24, -0.16], [-0.2, -0.36]], 0);
    },
    upright: true,
  },
  { // Snail
    color: (c) => c.orange,
    behind: (pen, c) => {
      pen.limb(c.cream, [[-1.02, 1.0], [0.2, 0.98], [0.96, 0.9], [1.24, 0.34], [1.22, 0.12]], [0.08, 0.2, 0.22, 0.17, 0.17], LINE);
      for (const [x, y] of [[1.06, -0.3], [1.36, -0.26]]) {
        pen.line(c.ink, 0.07, [1.2, 0.06], [x, y]);
        pen.disc(c.ink, x, y, 0.08);
      }
    },
    inside: (pen, c) => pen.curve(c.brown, 0.13, spiral(0.08, 1, 2.6, 0.4)),
    upright: true,
  },
  { // Record
    color: (c) => c.ink,
    inside: (pen, c) => {
      for (const r of [0.86, 0.74, 0.62]) pen.stroke(lerpColor(c.ink, c.pale, 0.34), 0.03, round(r));
      pen.facet(withAlpha(c.pale, 0.3), [0, 0], ray(-0.95, 1.2), ray(-0.6, 1.2));
      pen.facet(withAlpha(c.pale, 0.3), [0, 0], ray(2.2, 1.2), ray(2.54, 1.2));
      pen.disc(c.red, 0, 0, 0.42);
      pen.arc(c.cream, 0.05, 0, 0, 0.28, 0.4, 2.7);
      pen.disc(c.pale, 0, 0, 0.09);
    },
  },
  { // A hat from above
    color: (c) => c.yellow,
    inside: (pen, c) => {
      for (const r of [0.86, 0.72]) pen.stroke(deep(pen.look, c.yellow, 0.24), 0.035, round(r));
      pen.disc(c.red, 0, 0, 0.6);
      pen.disc(light(pen.look, c.yellow, 0.3), 0, 0, 0.47);
      pen.disc(deep(pen.look, c.yellow, 0.2), 0, 0, 0.3, 0.13, -0.3);
    },
    above: (pen, c) => {
      pen.poly(c.red, [[0.46, 0.4], [1.0, 0.62], [0.82, 0.76], [0.8, 0.98], [0.36, 0.54]], LINE);
    },
  },
  { color: (c) => c.red }, // Just a circle
  { // Clock
    color: (c) => c.pale,
    behind: (pen, c) => {
      for (const side of [-1, 1]) pen.ball(c.yellow, side * 0.6, -0.96, 0.32, 0.24, side * 0.6, LINE * 2);
      for (const side of [-1, 1]) pen.line(c.ink, 0.14, [side * 0.6, 0.86], [side * 0.76, 1.14]);
    },
    inside: (pen, c) => {
      around(12, (a, i) => pen.line(c.ink, i % 3 ? 0.045 : 0.09, ray(a, i % 3 ? 0.8 : 0.72), ray(a, 0.86)));
      pen.line(c.ink, 0.11, [0, 0], [-0.3, -0.3]);
      pen.line(c.ink, 0.075, [0, 0], [0.34, -0.5]);
      pen.disc(c.red, 0, 0, 0.1);
    },
    upright: true,
  },
  { // Button
    color: (c) => c.blue,
    inside: (pen, c) => {
      pen.stroke(deep(pen.look, c.blue, 0.4), 0.07, round(0.72));
      for (const x of [-0.2, 0.2]) for (const y of [-0.2, 0.2]) pen.disc(c.ink, x, y, 0.12);
      for (const side of [-1, 1]) pen.line(c.cream, 0.085, [-0.2, side * 0.2], [0.2, -side * 0.2]);
    },
  },
  { // Ladybird
    color: (c) => c.red,
    behind: (pen, c) => {
      for (const side of [-1, 1]) pen.curve(c.ink, 0.06, [[side * 0.2, -0.9], [side * 0.34, -1.22], [side * 0.54, -1.28]]);
      for (const side of [-1, 1]) for (const y of [-0.24, 0.16, 0.5]) pen.line(c.ink, 0.09, [side * 0.8, y], [side * 1.2, y + (y - 0.1) * 0.5]);
    },
    inside: (pen, c) => {
      pen.disc(c.ink, 0, -0.96, 0.56, 0.44);
      pen.line(c.ink, 0.08, [0, -0.6], [0, 1]);
      for (const side of [-1, 1]) {
        for (const [x, y, r] of [[0.42, -0.24, 0.17], [0.52, 0.3, 0.17], [0.24, 0.64, 0.13]]) pen.disc(c.ink, side * x, y, r);
        pen.disc(c.pale, side * 0.24, -0.78, 0.09);
      }
    },
  },
  { // Balloon
    color: (c) => c.purple,
    behind: (pen, c) => {
      pen.curve(c.ink, 0.05, [[0, 1.1], [0.16, 1.26], [-0.02, 1.4]]);
      pen.poly(c.purple, [[0, 0.94], [0.16, 1.18], [-0.16, 1.18]], LINE * 1.6);
    },
    inside: (pen, c) => pen.disc(light(pen.look, c.purple, 0.6), -0.42, -0.42, 0.15, 0.26, 0.7),
    upright: true,
  },
  CAT(0),
  { // Apple
    color: (c) => c.leaf,
    behind: (pen, c) => pen.curve(c.brown, 0.13, [[0, -0.86], [0.03, -1.1], [0.16, -1.28]]),
    inside: (pen, c) => {
      pen.curve(deep(pen.look, c.leaf, 0.45), 0.08, [[-0.32, -0.78], [0, -0.64], [0.32, -0.78]]);
      pen.disc(light(pen.look, c.leaf, 0.6), -0.48, -0.24, 0.12, 0.26, 0.4);
    },
    above: (pen, c) => pen.blob(c.green, [[0.1, -1.04], [0.44, -1.34], [0.86, -1.22], [0.5, -0.98]], LINE),
    upright: true,
  },
  { // Beach ball
    color: (c) => c.pale,
    inside: (pen, c) => {
      [c.red, c.yellow, c.blue].forEach((tone, i) => {
        const a = (i / 3) * TAU - 0.4;
        pen.form(tone, (p) => {
          p.moveTo(-0.18, -0.24);
          p.quadraticCurveTo(...ray(a - 0.2, 0.7), ...ray(a, 1.1));
          p.lineTo(...ray(a + 0.52, 1.25));
          p.lineTo(...ray(a + 1.05, 1.1));
          p.quadraticCurveTo(...ray(a + 0.9, 0.6), -0.18, -0.24);
        }, 0.05, c.ink);
      });
      pen.ball(c.pale, -0.18, -0.24, 0.14, 0.14, 0, LINE);
    },
  },
  { // The earth
    color: (c) => c.blue,
    inside: (pen, c) => {
      pen.blob(c.leaf, [[-0.7, -0.62], [-0.2, -0.84], [0.06, -0.5], [-0.2, -0.26], [-0.14, 0.02], [-0.44, 0.06], [-0.8, -0.2]], 0);
      pen.blob(c.leaf, [[-0.3, 0.16], [0.04, 0.24], [0, 0.6], [-0.24, 0.94], [-0.4, 0.5]], 0);
      pen.blob(c.leaf, [[0.34, -0.5], [0.8, -0.7], [1.1, -0.2], [0.9, 0.3], [0.62, 0.5], [0.42, 0.1]], 0);
      pen.curve(c.pale, 0.1, [[-0.86, 0.3], [-0.4, 0.2], [0.1, 0.34], [0.5, 0.24]]);
      pen.curve(c.pale, 0.09, [[0.1, -0.86], [0.5, -0.8], [0.8, -0.86]]);
    },
  },
  FISH_BOWL,
  { // Pizza
    color: (c) => c.brown,
    inside: (pen, c) => {
      pen.disc(c.yellow, 0, 0, 0.82);
      for (const [x, y] of [[-0.4, -0.32], [0.34, -0.46], [0.46, 0.24], [-0.1, 0.12], [-0.5, 0.36], [0.06, 0.6]]) pen.disc(c.red, x, y, 0.17);
      for (const [x, y, a] of [[0, -0.6, 0.4], [0.16, -0.14, 2], [-0.62, 0.02, 1], [0.3, 0.52, 0.2]]) pen.at(x, y, 1, (leaf) => leaf.disc(c.green, 0, 0, 0.13, 0.06), a);
      around(3, (a) => pen.line(c.ink, 0.045, ray(a, 1), ray(a + Math.PI, 1)), 0.3);
    },
  },
  { // Biscuit with a bite
    color: (c) => c.brown,
    inside: (pen, c) => {
      for (const [x, y, r] of [[-0.36, -0.4, 0.13], [0.16, -0.16, 0.15], [-0.52, 0.24, 0.12], [0.02, 0.42, 0.14], [0.52, 0.42, 0.12], [-0.1, -0.7, 0.1], [0.36, 0.76, 0.08]]) pen.disc(c.ink, x, y, r);
      for (const [x, y] of [[0.0, 0.1], [-0.2, 0.7], [-0.72, -0.1], [0.3, 0.16]]) pen.disc(light(pen.look, c.brown, 0.5), x, y, 0.045);
    },
  },
  { // Magnifying glass
    color: (c) => c.sky,
    behind: (pen, c) => pen.limb(c.red, [[0.68, 0.7], [1.2, 1.24]], [0.13, 0.17], LINE * 1.6),
    inside: (pen, c) => {
      pen.stroke(c.yellow, 0.16, round(0.92));
      pen.stroke(c.ink, 0.05, round(0.82));
      pen.arc(c.pale, 0.12, 0, 0, 0.58, 3.4, 4.5);
      pen.ball(c.ink, 0.1, 0.2, 0.16, 0.12, 0, 0);
      for (const side of [-1, 1]) for (const dx of [-0.08, 0.02, 0.12]) pen.line(c.ink, 0.035, [0.1 + dx, 0.2], [0.1 + dx * 2.2, 0.2 + side * 0.26]);
      pen.disc(c.ink, -0.1, 0.2, 0.09);
    },
    upright: true,
  },
  { // Lollipop
    color: (c) => c.pink,
    behind: (pen, c) => pen.box(c.pale, -0.09, 0.9, 0.18, 0.52, 0.06, LINE * 1.6),
    inside: (pen, c) => pen.curve(c.pale, 0.17, spiral(0.02, 1.06, 2.4)),
    upright: true,
  },
  { // Compass
    color: (c) => c.brown,
    inside: (pen, c) => {
      pen.disc(c.cream, 0, 0, 0.8);
      around(8, (a, i) => pen.line(c.ink, 0.05, ray(a, i % 2 ? 0.66 : 0.58), ray(a, 0.74)));
      pen.facet(c.red, ray(-1, 0.62), ray(0.57, 0.17), ray(-2.57, 0.17));
      pen.facet(c.navy, ray(2.14, 0.62), ray(0.57, 0.17), ray(-2.57, 0.17));
      pen.disc(c.yellow, 0, 0, 0.09);
    },
  },
  { // Porthole
    color: (c) => c.grey,
    inside: (pen, c) => {
      around(8, (a) => pen.disc(c.ink, ...ray(a, 0.87), 0.06), 0.39);
      pen.disc(c.sky, 0, 0, 0.7);
      pen.clip(round(0.7), () => {
        pen.poly(c.red, [[-0.34, 0.02], [0.34, 0.02], [0.2, 0.24], [-0.22, 0.24]], 0.05);
        pen.poly(c.pale, [[0, -0.46], [0, -0.04], [0.28, -0.04]], 0.05);
        pen.blob(c.blue, [[-1, 0.2], [-0.4, 0.12], [0, 0.24], [0.4, 0.12], [1, 0.2], [1, 1], [-1, 1]], 0);
      });
      pen.stroke(c.ink, 0.05, round(0.7));
    },
    upright: true,
  },
  { // Target
    color: (c) => c.red,
    inside: (pen, c) => {
      for (const [r, tone] of [[0.76, c.pale], [0.52, c.red], [0.28, c.pale], [0.12, c.red]] as const) pen.disc(tone, 0, 0, r);
    },
    above: (pen, c) => {
      pen.line(c.ink, 0.08, [0.03, -0.02], [0.72, -0.72]);
      pen.poly(c.blue, [[0.6, -0.6], [0.66, -0.96], [0.98, -1.12], [0.9, -0.84], [1.12, -0.98], [0.96, -0.66]], LINE);
    },
  },
  { // Sun
    color: (c) => c.yellow,
    behind: (pen, c) => around(14, (a) => pen.poly(c.orange, [ray(a - 0.13, 0.96), ray(a, 1.36), ray(a + 0.13, 0.96)], LINE * 1.4)),
    inside: (pen, c) => {
      for (const side of [-1, 1]) {
        pen.disc(c.orange, side * 0.54, 0.22, 0.17);
        pen.curve(c.ink, 0.085, [[side * 0.44, -0.12], [side * 0.3, -0.24], [side * 0.16, -0.12]]);
      }
      pen.curve(c.ink, 0.085, [[-0.32, 0.28], [0, 0.46], [0.32, 0.28]]);
    },
    upright: true,
  },
  { // Pig
    color: (c) => c.pink,
    behind: (pen, c) => {
      for (const side of [-1, 1]) pen.poly(deep(pen.look, c.pink, 0.14), [[side * 0.36, -0.86], [side * 0.98, -1.18], [side * 0.9, -0.42]], LINE * 2);
    },
    inside: (pen, c) => {
      for (const side of [-1, 1]) pen.disc(c.ink, side * 0.42, -0.24, 0.1);
      pen.ball(light(pen.look, c.pink, 0.4), 0, 0.2, 0.4, 0.29, 0, 0.07);
      for (const side of [-1, 1]) pen.disc(c.ink, side * 0.14, 0.2, 0.07, 0.11);
      pen.curve(c.ink, 0.07, [[-0.24, 0.66], [0, 0.76], [0.24, 0.66]]);
    },
    upright: true,
  },
  { // Kiwi
    color: (c) => c.brown,
    inside: (pen, c) => {
      pen.disc(c.leaf, 0, 0, 0.86);
      around(18, (a) => pen.line(light(pen.look, c.leaf, 0.4), 0.05, ray(a, 0.3), ray(a, 0.8)));
      pen.disc(c.cream, 0, 0, 0.26);
      around(14, (a, i) => pen.at(...ray(a, i % 2 ? 0.44 : 0.38), 1, (seed) => seed.disc(c.ink, 0, 0, 0.075, 0.038), a));
    },
  },
  { // Coffee
    color: (c) => c.pale,
    behind: (pen, c) => {
      pen.stroke(c.ink, 0.36, (p) => p.arc(1.02, 0, 0.26, -1.3, 1.3));
      pen.stroke(c.pale, 0.2, (p) => p.arc(1.02, 0, 0.26, -1.3, 1.3));
    },
    inside: (pen, c) => {
      pen.disc(c.brown, 0, 0, 0.8);
      pen.blob(c.cream, [[0, 0.5], [-0.46, 0.06], [-0.4, -0.3], [-0.14, -0.34], [0, -0.16], [0.14, -0.34], [0.4, -0.3], [0.46, 0.06]], 0);
      pen.curve(c.brown, 0.06, [[-0.24, 0.02], [0, 0.18], [0.24, 0.02]]);
    },
  },
  { // Umbrella from above
    color: (c) => c.pale,
    inside: (pen, c) => {
      around(4, (a) => pen.facet(c.red, [0, 0], ray(a, 1.2), ray(a + TAU / 8, 1.2)));
      around(8, (a) => pen.line(c.ink, 0.05, [0, 0], ray(a, 1)));
      pen.ball(c.yellow, 0, 0, 0.11, 0.11, 0, LINE);
    },
    above: (pen, c) => around(8, (a) => pen.disc(c.ink, ...ray(a, 1.04), 0.075)),
  },
  { // Steering wheel of a ship
    color: (c) => c.brown,
    behind: (pen, c) => around(8, (a) => {
      pen.limb(c.brown, [ray(a, 0.9), ray(a, 1.3)], [0.07, 0.1], LINE * 1.4);
    }),
    inside: (pen, c) => {
      pen.stroke(c.yellow, 0.05, round(0.86));
      pen.disc(c.sky, 0, 0, 0.68);
      around(8, (a) => pen.line(c.ink, 0.17, [0, 0], ray(a, 0.68)));
      around(8, (a) => pen.line(c.brown, 0.09, [0, 0], ray(a, 0.72)));
      pen.stroke(c.ink, 0.05, round(0.68));
      pen.ball(c.yellow, 0, 0, 0.22, 0.22, 0, LINE);
    },
  },
  { // Tortoise
    color: (c) => c.green,
    behind: (pen, c) => {
      pen.ball(c.leaf, 0, -1.12, 0.26, 0.3, 0, LINE * 1.8);
      for (const side of [-1, 1]) {
        pen.disc(c.ink, side * 0.1, -1.2, 0.045);
        for (const y of [-0.66, 0.74]) pen.ball(c.leaf, side * 0.86, y, 0.3, 0.18, side * y * 0.9, LINE * 1.8);
      }
      pen.poly(c.leaf, [[-0.12, 0.94], [0.12, 0.94], [0, 1.28]], LINE * 1.6);
    },
    inside: (pen, c) => {
      const cell = (x: number, y: number, r: number) => pen.poly(light(pen.look, c.green, 0.3), Array.from({ length: 6 }, (_, i): Dot => [x + Math.cos((i / 6) * TAU) * r, y + Math.sin((i / 6) * TAU) * r]), 0.05);
      cell(0, 0, 0.36);
      around(6, (a) => cell(...ray(a, 0.7), 0.32), TAU / 12);
    },
  },
  { // Bauble
    color: (c) => c.red,
    behind: (pen, c) => {
      pen.arc(c.ink, 0.06, 0, -1.26, 0.12, 0, TAU);
      pen.box(c.yellow, -0.2, -1.16, 0.4, 0.26, 0.04, LINE * 1.6);
    },
    inside: (pen, c) => {
      pen.flat(c.cream, -1, -0.22, 2, 0.46);
      pen.line(c.leaf, 0.09, [-1, 0.2], [-0.66, -0.16], [-0.33, 0.2], [0, -0.16], [0.33, 0.2], [0.66, -0.16], [1, 0.2]);
      for (const y of [-0.42, 0.46]) for (let i = -2; i <= 2; i++) pen.disc(c.yellow, i * 0.36, y, 0.065);
      pen.disc(c.pale, -0.44, -0.62, 0.1, 0.06, -0.6);
    },
    upright: true,
  },
  { // Flower
    color: (c) => c.yellow,
    behind: (pen, c) => around(12, (a) => pen.at(...ray(a, 1.0), 1, (petal) => petal.ball(c.pale, 0.08, 0, 0.32, 0.2, 0, LINE * 1.5), a)),
    inside: (pen, c) => {
      for (let i = 0; i < 34; i++) pen.disc(i % 2 ? c.orange : c.brown, ...ray(i * 2.4, 0.155 * Math.sqrt(i)), 0.055);
    },
  },
  { // A ball of wool
    color: (c) => c.purple,
    behind: (pen, c) => {
      for (const side of [-1, 1]) {
        pen.line(c.ink, 0.14, [side * -0.5, 0.7], [side * 0.94, -1.12]);
        pen.line(c.cream, 0.06, [side * -0.5, 0.7], [side * 0.94, -1.12]);
        pen.ball(c.yellow, side * 0.97, -1.16, 0.12, 0.12, 0, LINE);
      }
    },
    inside: (pen, c) => {
      const thread = light(pen.look, c.purple, 0.5);
      for (const [turn, count] of [[0.5, 5], [-0.9, 4], [2, 4]]) pen.at(0, 0, 1, (strand) => {
        for (let i = 0; i < count; i++) strand.curve(thread, 0.05, [[-1.1, 0.1 + i * 0.17], [0, -0.24 + i * 0.17], [1.1, 0.1 + i * 0.17]]);
      }, turn);
    },
    above: (pen, c) => pen.curve(c.ink, 0.07, [[0.7, 0.72], [1, 1.02], [1.24, 0.94], [1.36, 1.1]]),
    upright: true,
  },
  { // Tennis ball
    color: (c) => lerpColor(c.leaf, c.yellow, 0.6),
    inside: (pen, c) => {
      for (const side of [-1, 1]) pen.arc(c.pale, 0.13, side * 1.28, 0, 0.82, 0, TAU);
    },
  },
  { // Tree
    color: (c) => c.leaf,
    behind: (pen, c) => pen.poly(c.brown, [[-0.13, 0.8], [0.13, 0.8], [0.2, 1.38], [-0.2, 1.38]], LINE * 1.6),
    inside: (pen, c) => {
      for (const [x, y] of [[-0.4, -0.3], [0.36, -0.5], [0.52, 0.2], [-0.1, 0.16], [-0.56, 0.36], [0.16, 0.62]]) pen.ball(c.red, x, y, 0.13, 0.13, 0, 0.06);
      for (const [x, y] of [[-0.06, -0.62], [0.12, -0.16], [-0.7, 0], [0.4, 0.56], [-0.26, 0.62]]) pen.curve(c.green, 0.06, [[x - 0.12, y], [x, y - 0.09], [x + 0.12, y]]);
    },
    upright: true,
  },
  { // Nest
    color: (c) => c.brown,
    inside: (pen, c) => {
      around(22, (a, i) => pen.line(i % 2 ? c.ink : c.yellow, 0.045, ray(a, 0.68), ray(a + 0.42, 0.98)));
      pen.disc(deep(pen.look, c.brown, 0.5), 0, 0, 0.66);
      for (const [x, y, turn] of [[-0.24, -0.12, 0.4], [0.24, -0.1, -0.3], [0.02, 0.26, 1.4]]) {
        pen.ball(c.sky, x, y, 0.2, 0.27, turn, 0.06);
        pen.disc(c.ink, x + 0.04, y - 0.06, 0.028);
        pen.disc(c.ink, x - 0.06, y + 0.06, 0.028);
      }
    },
  },
  { // Fried egg in a pan
    color: (c) => c.ink,
    behind: (pen, c) => pen.limb(c.brown, [[0.78, 0.6], [1.3, 0.96]], [0.11, 0.14], LINE * 1.6),
    inside: (pen, c) => {
      pen.stroke(c.grey, 0.05, round(0.84));
      pen.blob(c.pale, [[-0.1, -0.66], [0.44, -0.5], [0.6, 0.06], [0.24, 0.5], [-0.26, 0.6], [-0.6, 0.2], [-0.5, -0.34]], 0);
      pen.disc(c.yellow, 0.02, -0.02, 0.27);
      pen.disc(c.pale, -0.08, -0.12, 0.07);
    },
  },
  { // Washing machine
    color: (c) => c.grey,
    inside: (pen, c) => {
      pen.disc(c.sky, 0, 0, 0.74);
      pen.clip(round(0.74), () => {
        pen.blob(c.blue, [[-1, 0], [-0.4, -0.12], [0.1, 0.06], [0.5, -0.1], [1, 0], [1, 1], [-1, 1]], 0);
        pen.blob(c.red, [[-0.5, 0.1], [-0.16, -0.16], [0.06, 0.1], [-0.04, 0.5], [-0.42, 0.46]], 0.05);
        pen.limb(c.yellow, [[0.5, -0.34], [0.36, 0.08], [0.1, 0.3]], [0.12, 0.12, 0.15], 0.05);
        for (const [x, y, r] of [[-0.3, -0.3, 0.1], [0.06, -0.4, 0.07], [-0.1, -0.24, 0.06], [0.3, 0.44, 0.08]]) pen.disc(c.pale, x, y, r);
      });
      pen.stroke(c.ink, 0.06, round(0.74));
    },
    above: (pen, c) => pen.box(c.pale, 0.78, -0.16, 0.24, 0.34, 0.06, LINE),
    upright: true,
  },
  { // Rings of a tree
    color: (c) => c.brown,
    inside: (pen, c) => {
      pen.disc(c.cream, 0, 0, 0.84);
      for (const r of [0.68, 0.52, 0.37, 0.23, 0.1]) pen.stroke(c.brown, 0.05, (p) => p.ellipse(0.05 - r * 0.06, r * 0.04, r, r * 0.95, 0.4, 0, TAU));
      pen.line(c.brown, 0.05, [0.14, 0.02], [0.72, 0.22]);
    },
  },
  { // Planet with a ring
    color: (c) => c.orange,
    inside: (pen, c) => {
      pen.flat(c.cream, -1, -0.62, 2, 0.2);
      pen.flat(deep(pen.look, c.orange, 0.24), -1, 0.44, 2, 0.24);
    },
    above: (pen, c) => {
      const trace = (p: Ctx) => p.ellipse(0, 0, 1.38, 0.34, -0.3, -0.42, Math.PI + 0.42);
      pen.stroke(c.ink, 0.26, trace);
      pen.stroke(c.yellow, 0.13, trace);
    },
    upright: true,
  },
  PERSON,
  { // Hedgehog, rolled up
    color: (c) => c.brown,
    behind: (pen, c) => around(20, (a) => pen.poly(c.brown, [ray(a - 0.13, 0.94), ray(a, 1.26), ray(a + 0.13, 0.94)], LINE * 1.3)),
    inside: (pen, c) => {
      for (let i = 0; i < 16; i++) {
        const [x, y] = ray(i * 2.4 + 0.4, 0.2 + 0.18 * Math.sqrt(i));
        pen.line(c.ink, 0.05, [x, y], [x * 1.16, y * 1.16 - 0.04]);
      }
      pen.blob(c.cream, [[-0.44, 0.1], [0, -0.14], [0.44, 0.1], [0.4, 0.56], [0, 0.78], [-0.4, 0.56]], 0);
      for (const side of [-1, 1]) pen.disc(c.ink, side * 0.18, 0.22, 0.07);
      pen.disc(c.ink, 0, 0.42, 0.11, 0.08);
    },
    upright: true,
  },
];

// ── Jokes that neighbours tell together. The first circle is at 0, the next ones `gap` further on. ─────────

interface Joke {
  parts: readonly Thing[];
  behind?: (pen: Pen, c: Paints, gap: number) => void;
  above?: (pen: Pen, c: Paints, gap: number) => void;
}

const LEAFY = (head: boolean): Thing => ({
  color: (c) => (head ? c.leaf : c.green),
  inside: (pen, c) => {
    if (head) {
      for (const side of [-1, 1]) {
        pen.disc(c.ink, side * 0.32 - 0.2, -0.1, 0.1, 0.13);
        pen.disc(c.pink, side * 0.5 - 0.2, 0.24, 0.15, 0.11);
      }
      pen.curve(c.ink, 0.08, [[-0.44, 0.36], [-0.2, 0.5], [0.04, 0.36]]);
    } else for (const x of [-0.36, 0.36]) pen.disc(c.yellow, x, 0, 0.2);
  },
});
const LAMP = (color: (c: Paints) => string, on: boolean): Thing => ({
  color,
  inside: (pen, c) => {
    if (on) pen.disc(light(pen.look, color(c), 0.55), 0, 0, 0.6);
    else pen.disc(withAlpha(c.ink, 0.5), 0, 0, 1);
    pen.disc(c.pale, -0.36, -0.4, 0.14, 0.09, -0.7);
  },
});

const JOKES: readonly Joke[] = [
  { // A bicycle: wheel, cat, wheel
    parts: [WHEEL, CAT(1), WHEEL],
    above: (pen, c, gap) => {
      for (const [tone, w] of [[c.ink, 0.2], [c.red, 0.09]] as const) {
        pen.line(tone, w, [0, 0], [gap * 0.55, 0.98], [gap * 1.5, 0.98], [gap * 2, 0]);
        pen.line(tone, w, [gap * 0.55, 0.98], [gap * 0.5, 0.5], [gap * 0.36, 0.42]);
        pen.line(tone, w, [gap * 2, 0], [gap * 1.86, -0.62], [gap * 1.7, -0.68]);
      }
      pen.limb(c.navy, [[gap * 1.36, 0.34], [gap * 1.56, -0.3], [gap * 1.72, -0.64]], [0.1, 0.09, 0.1], LINE);
      pen.disc(c.ink, gap, 0.98, 0.17);
    },
  },
  { // Caterpillar
    parts: [LEAFY(true), LEAFY(false), LEAFY(false)],
    behind: (pen, c, gap) => {
      for (let i = 0; i < 5; i++) pen.line(c.ink, 0.11, [gap * (0.3 + i * 0.44), 0.8], [gap * (0.3 + i * 0.44) - 0.06, 1.16]);
      for (const x of [0.5, 1.5]) pen.box(c.green, gap * x - 0.5, -0.44, 1, 0.88, 0.2, LINE * 1.6);
      for (const side of [-1, 1]) {
        pen.curve(c.ink, 0.07, [[side * 0.3 - 0.2, -0.86], [side * 0.4 - 0.2, -1.12], [side * 0.6 - 0.2, -1.22]]);
        pen.disc(c.red, side * 0.62 - 0.2, -1.24, 0.1);
      }
    },
  },
  { // Traffic lights
    parts: [LAMP((c) => c.green, false), LAMP((c) => c.yellow, false), LAMP((c) => c.red, true)],
    behind: (pen, c, gap) => {
      pen.box(c.navy, -1.2, -1.2, gap * 2 + 2.4, 2.4, 0.5, LINE * 2);
      for (let i = 0; i < 3; i++) pen.stroke(c.ink, 0.12, (p) => p.arc(gap * i, 0, 1.08, Math.PI * 1.06, Math.PI * 1.94));
    },
  },
  { // Two cats watch the fish
    parts: [CAT(1), FISH_BOWL, CAT(-1)],
  },
  { // Sausage dog
    parts: [
      { color: (c) => c.brown, inside: (pen, c) => pen.curve(deep(pen.look, c.brown, 0.3), 0.07, [[0.2, 0.4], [0.5, 0.2], [0.5, -0.3]]) },
      { color: (c) => c.brown, inside: (pen, c) => {
        pen.flat(c.red, -0.42, -1, 0.84, 2);
        for (const y of [-0.6, 0, 0.6]) pen.flat(c.yellow, -0.42, y - 0.08, 0.84, 0.16);
      } },
      { color: (c) => c.brown, inside: (pen, c) => {
        pen.disc(c.ink, 0.34, -0.24, 0.1, 0.13);
        pen.curve(c.ink, 0.07, [[0.4, 0.42], [0.7, 0.48], [0.96, 0.34]]);
      }, above: (pen, c) => {
        pen.ball(c.ink, 1.06, 0.02, 0.17, 0.14, 0, 0);
        pen.blob(deep(pen.look, c.brown, 0.4), [[-0.46, -0.8], [-0.06, -0.62], [-0.02, 0.2], [-0.3, 0.66], [-0.7, 0.4], [-0.72, -0.3]], LINE);
      } },
    ],
    behind: (pen, c, gap) => {
      pen.limb(c.brown, [[-0.7, -0.5], [-1.14, -0.8], [-1.2, -1.16]], [0.11, 0.09, 0.05], LINE);
      for (const x of [-0.4, 0.3, gap * 2 - 0.5, gap * 2 + 0.2]) pen.box(c.brown, x - 0.16, 0.6, 0.36, 0.74, 0.12, LINE * 1.6);
      pen.box(c.brown, 0, -0.66, gap * 2, 1.42, 0.2, LINE * 1.8);
    },
  },
  { // A juggler with an orange and an apple
    parts: [THINGS[0], { ...PERSON, behind: (pen, c) => {
      PERSON.behind?.(pen, c);
      pen.poly(c.yellow, [[-0.56, -0.8], [0, -1.5], [0.56, -0.8]], LINE * 1.6);
      pen.disc(c.red, 0, -1.46, 0.14);
    } }, THINGS[16]],
    above: (pen, c, gap) => {
      for (const side of [-1, 1]) {
        pen.limb(c.red, [[gap + side * 0.5, 1.02], [gap + side * gap * 0.55, 1.28], [gap + side * gap * 0.84, 1.18]], [0.15, 0.13, 0.12], LINE);
        pen.ball(c.skin, gap + side * gap * 0.93, 1.12, 0.17, 0.14, 0, LINE);
        pen.curve(c.ink, 0.05, [[gap + side * gap * 0.62, -0.98], [gap + side * gap * 0.5, -1.16], [gap + side * gap * 0.38, -1.12]]);
      }
    },
  },
  { // Glasses with eyes behind them
    parts: [EYE(0.7), EYE(0.7)],
    behind: (pen, c, gap) => {
      pen.line(c.ink, 0.17, [-0.98, -0.3], [-1.3, -0.48]);
      pen.line(c.ink, 0.17, [gap + 0.98, -0.3], [gap + 1.3, -0.48]);
    },
    above: (pen, c, gap) => {
      for (const x of [0, gap]) pen.stroke(c.red, 0.17, round(0.92, x));
      pen.stroke(c.ink, 0.24, (p) => p.arc(gap / 2, 0.02, gap / 2 - 0.94, Math.PI * 1.1, Math.PI * 1.9));
      pen.curve(c.ink, 0.09, [[gap / 2 - 0.12, 0.5], [gap / 2 + 0.2, 1.0], [gap / 2 - 0.1, 1.1]]);
    },
  },
  { // Owl
    parts: [EYE(0), EYE(0)],
    behind: (pen, c, gap) => {
      pen.form(c.brown, (p) => {
        p.moveTo(-1.16, -1.3);
        p.quadraticCurveTo(gap / 2, -0.76, gap + 1.16, -1.3);
        p.quadraticCurveTo(gap + 1.5, 0.4, gap + 0.6, 1.28);
        p.lineTo(-0.6, 1.28);
        p.quadraticCurveTo(-1.5, 0.4, -1.16, -1.3);
      }, LINE * 2);
      for (let i = 0; i < 6; i++) pen.arc(c.cream, 0.07, gap * (0.1 + i * 0.16), 1.06, 0.13, 0.2, Math.PI - 0.2);
    },
    above: (pen, c, gap) => pen.poly(c.yellow, [[gap / 2 - 0.26, 0.1], [gap / 2 + 0.26, 0.1], [gap / 2, 0.8]], LINE),
  },
  { // Cherries
    parts: [0, 1].map((): Thing => ({ color: (c) => c.red, inside: (pen, c) => {
      pen.disc(light(pen.look, c.red, 0.65), -0.42, -0.36, 0.13, 0.24, 0.6);
      pen.curve(deep(pen.look, c.red, 0.5), 0.07, [[-0.24, -0.84], [0, -0.74], [0.24, -0.84]]);
    } })),
    above: (pen, c, gap) => {
      pen.curve(c.green, 0.11, [[0, -0.8], [gap * 0.2, -1.14], [gap * 0.5, -1.34]]);
      pen.curve(c.green, 0.11, [[gap, -0.8], [gap * 0.8, -1.14], [gap * 0.5, -1.34]]);
      pen.blob(c.leaf, [[gap * 0.5, -1.32], [gap * 0.64, -1.14], [gap * 0.6, -0.7], [gap * 0.46, -0.86]], LINE);
    },
  },
  { // Mouse and cheese
    parts: [
      { color: (c) => c.grey, behind: (pen, c) => {
        for (const [x, y] of [[-0.8, -0.86], [0.56, -1]]) {
          pen.ball(c.grey, x, y, 0.42, 0.42, 0, LINE * 2);
          pen.disc(c.pink, x, y, 0.24);
        }
      }, inside: (pen, c) => {
        for (const x of [0.02, 0.6]) pen.disc(c.ink, x, -0.16, 0.1, 0.13);
        for (const y of [0.24, 0.4]) pen.line(c.ink, 0.04, [0.3, y], [-0.3, y + (y - 0.3)]);
      }, above: (pen, c) => pen.ball(c.pink, 0.98, 0.22, 0.17, 0.15, 0, LINE) },
      { color: (c) => c.yellow, inside: (pen, c) => {
        for (const [x, y, r] of [[-0.4, -0.34, 0.2], [0.3, -0.5, 0.14], [0.44, 0.22, 0.24], [-0.24, 0.44, 0.17], [0.02, 0, 0.1]]) pen.disc(deep(pen.look, c.yellow, 0.36), x, y, r);
      } },
    ],
  },
  { // Scissors
    parts: [0, 1].map((): Thing => ({ color: (c) => c.red, inside: (pen, c) => {
      pen.disc(c.pale, 0, 0, 0.62);
      pen.stroke(c.ink, 0.07, round(0.62));
    } })),
    behind: (pen, c, gap) => {
      for (const [from, to] of [[0, gap * 0.7], [gap, gap * 0.3]]) pen.poly(c.grey, [[from + (gap / 2 - from) * 0.35, -0.7], [from + (gap / 2 - from) * 0.8, -0.44], [to + (to > gap / 2 ? 0.1 : 0.16), -1.4], [to - (to > gap / 2 ? 0.16 : 0.1), -1.42]], LINE * 1.6);
      pen.ball(c.yellow, gap / 2, -0.82, 0.1, 0.1, 0, LINE);
    },
  },
  { // Headphones
    parts: [0, 1].map((): Thing => ({ color: (c) => c.purple, inside: (pen, c) => {
      pen.disc(c.ink, 0, 0, 0.66);
      around(6, (a) => pen.disc(c.grey, ...ray(a, 0.36), 0.07));
      pen.disc(c.grey, 0, 0, 0.07);
    } })),
    behind: (pen, c, gap) => {
      for (const [tone, w] of [[c.ink, 0.34], [c.yellow, 0.18]] as const) pen.stroke(tone, w, (p) => {
        p.moveTo(-0.5, -0.8);
        p.bezierCurveTo(-0.2, -1.42, gap + 0.2, -1.42, gap + 0.5, -0.8);
      });
    },
  },
];

const PENCIL = (pen: Pen, c: Paints) => {
  // Somebody has just drawn this one
  pen.at(0.78, 0.68, 1, (tool) => {
    tool.poly(c.cream, [[0, 0], [0.3, -0.13], [0.3, 0.13]], LINE * 1.4);
    tool.facet(c.ink, [-0.02, 0], [0.12, -0.055], [0.12, 0.055]);
    tool.box(c.yellow, 0.3, -0.13, 0.5, 0.26, 0, LINE * 1.4);
    tool.box(c.pink, 0.8, -0.13, 0.14, 0.26, 0.04, LINE * 1.4);
  }, 0.8);
};

// scheme-mode: semantic — bg and tints for the squares, foregrounds for the things
export const circleBecomesEverything: PatternGenerator = {
  name: 'circle-becomes-everything',
  displayName: 'Circle Becomes Everything',
  description:
    'A strict grid of equal circles, and a few strokes turn each into something else: an orange, a wheel, a drum, an eye, a well, a snail, a hat from above. Neighbours tell jokes together, such as a cat on a bicycle.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const circleSize = getParam(options, paramDefs, 'circleSize');
    const disguise = getParam(options, paramDefs, 'disguise');
    const order = getParam(options, paramDefs, 'order');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 40);
    const [slideX, slideY, firstThing, firstJoke, firstHue, stepRoll, jokeStep, rhythm] = rolls(forkRand(rand), 8);
    const stride = pick([1, 5, 7, 11, 13, 17, 19], stepRoll);
    const jokeStride = pick([1, 5, 7, 11], jokeStep);
    const groupAt = forkPlaces(rand);
    const cellAt = forkPlaces(rand);

    // One light colour on a dark ground needs brighter things
    const hued = (hue: number, level: number) => near(look, hue, night && look.single ? Math.min(1, level + 0.16) : level);
    const c: Paints = {
      ink: night ? toned(look, ink, look.single ? 0.02 : 0.03) : ink,
      pale: toned(look, look.single ? pale : lerpColor(pale, hued(45, 0.9), 0.06), 0.98),
      red: hued(6, 0.44),
      orange: look.single ? toned(look, look.brights[0], 0.58) : lerpColor(hued(46, 0.7), hued(8, 0.5), 0.42),
      yellow: hued(46, 0.76),
      green: hued(150, 0.32),
      leaf: hued(110, 0.56),
      sky: lerpColor(hued(200, 0.76), pale, 0.3),
      blue: hued(212, 0.42),
      navy: hued(228, 0.2),
      purple: hued(290, 0.38),
      pink: light(look, hued(350, 0.66), 0.15),
      brown: look.single ? look.brights[1] : lerpColor(hued(24, 0.36), ink, 0.12),
      cream: toned(look, hued(42, 0.9), 0.9),
      grey: lerpColor(lerpColor(ink, pale, 0.62), hued(215, 0.6), 0.3),
      skin: look.skins[0],
    };
    const colors = look.single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const tint = (color: string, by: number) => (night ? toned(look, lerpColor(bg, color, 0.6), 0.16 + by * 0.42) : lerpColor(bg, color, by));
    const calm = [tint(colors[Math.floor(firstHue * colors.length)], look.single ? 0.1 : 0.16), tint(colors[(Math.floor(firstHue * colors.length) + 1) % colors.length], look.single ? 0.24 : 0.4)];
    const loud = colors.map((color) => tint(color, look.single ? 0.42 : 0.68));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [slideX - 0.5, slideY - 0.5];
    const r = 0.345 * circleSize;
    const gap = 1 / r;
    const later: (() => void)[] = [];
    for (let row = Math.floor(-halfY - offY) - 1; row <= Math.ceil(halfY - offY); row++) {
      const cy = offY + row + 0.5;
      // Rows are cut into groups of three, and a group may tell a joke
      const start = wrap(row * 2 + Math.floor(slideX * 9), 3);
      for (let group = Math.floor((-halfX - offX - start) / 3) - 1; group * 3 + start + offX < halfX; group++) {
        const first = group * 3 + start;
        const [jokeRoll, lead] = rolls(groupAt(row, group), 2);
        const joke = jokeRoll < 0.56 ? JOKES[wrap((group + row * 3) * jokeStride + Math.floor(firstJoke * JOKES.length), JOKES.length)] : undefined;
        const jokeFrom = joke && joke.parts.length === 2 && lead < 0.5 ? 1 : 0;
        const told = joke && jokeRoll < 0.56 * disguise ? joke : undefined;
        for (let i = 0; i < 3; i++) {
          const col = first + i;
          const cx = offX + col + 0.5;
          const [plain, paint, tilt, square, hint] = rolls(cellAt(row, col), 5);
          const strict = square * 0.92 + 0.08 <= 0.55 + order * 0.45;
          const beat = rhythm < 0.4 ? wrap(col + row, 2) : rhythm < 0.7 ? wrap(col + row * 2, 3) % 2 : wrap(row, 2);
          pen.flat(strict ? calm[beat] : loud[Math.floor(paint * loud.length)], cx - 0.5, cy - 0.5, 1.02, 1.02);
          const part = told ? told.parts[i - jokeFrom] : undefined;
          if (part) {
            if (i === jokeFrom) later.push(() => pen.at(cx, cy, r, (stage) => {
              told?.behind?.(stage, c, gap);
              told?.parts.forEach((thing, k) => stage.at(gap * k, 0, 1, (spot) => drawCircle(spot, thing, c)));
              told?.above?.(stage, c, gap);
            }));
            continue;
          }
          const thing = THINGS[wrap((col + row * 7) * stride + Math.floor(firstThing * THINGS.length), THINGS.length)];
          const hidden = plain < disguise;
          const turn = (tilt - 0.5) * (1 - order) * (thing.upright ? 0.9 : 3);
          later.push(() => pen.at(cx, cy, r, (spot) => {
            if (hidden) drawCircle(spot, thing, c);
            else {
              drawCircle(spot, { color: () => distinct(strict ? calm[beat] : loud[Math.floor(paint * loud.length)], [toned(look, colors[Math.floor(tilt * colors.length)], 0.5), ink, pale], 60) }, c);
              if (hint < 0.4) PENCIL(spot, c);
            }
          }, hidden ? turn : 0));
        }
      }
    }
    for (const draw of later) draw();
    ctx.restore();
  },
};
