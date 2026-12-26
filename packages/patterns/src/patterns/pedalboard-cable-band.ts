import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pedalSize', label: 'Pedal Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cabling', label: 'Cabling', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'noise', label: 'Noise', min: 0.15, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];

type Paint = string | CanvasGradient;

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
    paint(color, 0);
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
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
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

/** A cord with a rim and a line of light along it */
function cord(pen: Pen, color: string, width: number, points: readonly Dot[], edge = deep(pen.look, color, 0.74), shine = light(pen.look, color, 0.45)) {
  pen.curve(edge, width + pen.rim * 2, points);
  pen.curve(color, width, points);
  if (width * pen.pixel > 4) pen.at(-width * 0.16, -width * 0.18, 1, (p) => p.curve(shine, width * 0.2, points));
}

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

/** A drawn note of music */
function note(pen: Pen, color: string, x: number, y: number, size: number, pair = false, turn = 0.1) {
  pen.at(x, y, size, (p) => {
    const heads = pair ? [-0.35, 0.35] : [0];
    for (const hx of heads) {
      p.disc(color, hx, 0, 0.24, 0.17, -0.4);
      p.line(color, 0.08, [hx + 0.2, -0.04], [hx + 0.2, -0.95]);
    }
    if (pair) p.facet(color, [-0.19, -1], [0.59, -1], [0.59, -0.74], [-0.19, -0.74]);
    else p.curve(color, 0.12, [[0.2, -0.93], [0.36, -0.66], [0.56, -0.56], [0.5, -0.3]]);
  }, turn);
}

// ── Everything lies on the floor and is seen from above. A place for a box is one unit wide. ─────────

interface Paints {
  look: Look;
  colors: string[];
  floor: string;
  metal: string;
  dark: string;
  cream: string;
  shade: string;
  wood: string;
}

// ── What a box does, drawn inside radius one ─────────

type Fx = 'bolt' | 'bubbles' | 'toast' | 'snail' | 'echo' | 'waves' | 'spiral' | 'spring' | 'rocket' | 'cactus' | 'ghost' | 'whale' | 'sun' | 'heart' | 'star';
const boltPath: readonly Dot[] = [[0.2, -1], [-0.6, 0.14], [-0.06, 0.14], [-0.26, 1], [0.62, -0.26], [0.08, -0.26]];
const heartPath = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.1, x - r, y - r * 1.4, x, y - r * 0.45);
  c.bezierCurveTo(x + r, y - r * 1.4, x + r * 1.9, y - r * 0.1, x, y + r);
};
const ghostPath = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x - r * 0.72, y + r * 0.9);
  c.bezierCurveTo(x - r * 0.8, y - r * 1.4, x + r * 0.8, y - r * 1.4, x + r * 0.72, y + r * 0.9);
  for (let i = 0; i < 3; i++) c.quadraticCurveTo(x + r * (0.72 - (i + 0.5) * 0.48), y + r * 0.4, x + r * (0.72 - (i + 1) * 0.48), y + r * 0.9);
};
const toastPath = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x - r * 0.66, y + r * 0.86);
  c.lineTo(x - r * 0.66, y - r * 0.1);
  c.bezierCurveTo(x - r * 1.2, y - r * 0.9, x + r * 1.2, y - r * 0.9, x + r * 0.66, y - r * 0.1);
  c.lineTo(x + r * 0.66, y + r * 0.86);
  c.closePath();
};
function drawSlice(pen: Pen, { look }: Paints, x: number, y: number, r: number, turn = 0) {
  const crust = look.single ? lerpColor(look.ink, look.pale, 0.5) : near(look, 28, 0.46);
  pen.at(x, y, r, (p) => {
    p.form(crust, (c) => toastPath(c, 0, 0, 1));
    p.form(lerpColor(crust, look.pale, 0.55), (c) => toastPath(c, 0, 0.02, 0.76), 0);
  }, turn);
}

const PICTURES: Record<Fx, (pen: Pen, color: string, back: string) => void> = {
  bolt: (p, a) => p.facet(a, ...boltPath),
  bubbles: (p, a) => {
    for (const [x, y, r] of [[-0.36, 0.4, 0.46], [0.42, 0.1, 0.32], [-0.1, -0.44, 0.24], [0.44, -0.66, 0.16]]) p.arc(a, 0.15, x, y, r, 0, TAU);
  },
  toast: (p, a, b) => {
    p.form(a, (c) => toastPath(c, 0, 0, 0.95), 0);
    p.form(b, (c) => toastPath(c, 0, 0.05, 0.62), 0);
  },
  snail: (p, a, b) => {
    p.limb(a, [[-0.86, 0.62], [0.2, 0.66], [0.66, 0.4], [0.72, -0.2]], [0.08, 0.16, 0.16, 0.14], 0);
    p.disc(a, -0.12, 0.02, 0.58);
    p.curve(b, 0.13, Array.from({ length: 10 }, (_, i): Dot => polar(0.42 - i * 0.045, i * 0.85, -0.12, 0.02)));
    for (const x of [0.58, 0.86]) p.line(a, 0.08, [0.72, -0.2], [x, -0.62]);
  },
  echo: (p, a) => {
    p.disc(a, -0.7, 0, 0.2);
    for (const r of [0.55, 0.95, 1.35]) p.arc(a, 0.16, -0.7, 0, r, -0.72, 0.72);
  },
  waves: (p, a) => {
    for (const y of [-0.5, 0.02, 0.54]) p.curve(a, 0.17, Array.from({ length: 9 }, (_, i): Dot => [-0.92 + i * 0.23, y + (i % 2 ? 0.16 : -0.16)]));
  },
  spiral: (p, a) => p.curve(a, 0.17, Array.from({ length: 20 }, (_, i): Dot => polar(0.92 - i * 0.046, i * 0.72))),
  spring: (p, a) => p.curve(a, 0.13, Array.from({ length: 41 }, (_, i): Dot => [-0.95 + i * 0.0425 + Math.sin(i * 0.785) * 0.18, Math.cos(i * 0.785) * 0.52])),
  rocket: (p, a, b) => {
    p.at(0, 0, 1, (q) => {
      q.facet(a, [-0.3, 0.2], [-0.66, 0.74], [-0.2, 0.6]);
      q.facet(a, [0.3, 0.2], [0.66, 0.74], [0.2, 0.6]);
      q.blob(a, [[0, -1], [0.34, -0.3], [0.26, 0.56], [-0.26, 0.56], [-0.34, -0.3]], 0);
      q.disc(b, 0, -0.24, 0.17);
      q.facet(a, [-0.16, 0.68], [0.16, 0.68], [0, 1.05]);
    }, 0.5);
  },
  cactus: (p, a) => {
    p.limb(a, [[0, 0.9], [0, -0.74]], [0.2, 0.2], 0);
    p.limb(a, [[0, 0.34], [-0.58, 0.28], [-0.58, -0.3]], [0.14, 0.14, 0.14], 0);
    p.limb(a, [[0, 0.08], [0.56, 0.0], [0.56, -0.5]], [0.14, 0.14, 0.14], 0);
  },
  ghost: (p, a, b) => {
    p.form(a, (c) => ghostPath(c, 0, 0, 0.95), 0);
    for (const x of [-0.24, 0.24]) p.disc(b, x, -0.24, 0.12, 0.16);
    p.disc(b, 0, 0.14, 0.12, 0.15);
  },
  whale: (p, a, b) => {
    p.blob(a, [[-0.86, 0.1], [-0.56, -0.36], [0.14, -0.3], [0.56, 0.06], [0.9, -0.2], [0.8, 0.36], [0.2, 0.6], [-0.56, 0.56]], 0);
    p.facet(a, [0.66, 0.1], [0.7, -0.5], [0.9, -0.16], [1.1, -0.44], [0.94, 0.2]);
    p.disc(b, -0.52, 0.02, 0.08);
    for (const s of [-1, 1]) p.curve(a, 0.1, [[-0.3, -0.44], [-0.3 + s * 0.08, -0.72], [-0.3 + s * 0.3, -0.76]]);
  },
  sun: (p, a, b) => {
    p.form(a, (c) => starPath(c, 0, 0, 1, 12, 0.66), 0);
    p.disc(b, 0, 0, 0.42);
  },
  heart: (p, a) => p.form(a, (c) => heartPath(c, 0, 0, 0.76), 0),
  star: (p, a) => p.form(a, (c) => starPath(c, 0, 0.06, 1), 0),
};
const KINDS = Object.keys(PICTURES) as Fx[];

/** What comes out of a box while it is on. `loud` runs from 0 to 1. */
function makeNoise(pen: Pen, paints: Paints, fx: Fx, half: Dot, loud: number, tone: number) {
  const { look, colors, cream } = paints;
  const color = distinct(paints.floor, [ring(colors, tone), cream, look.ink], 80);
  const [w, h] = half;
  const around = (count: number, draw: (x: number, y: number, a: number, i: number) => void, from = -2.7, to = -0.44) => {
    for (let i = 0; i < count; i++) {
      const a = mix(from, to, count > 1 ? i / (count - 1) : 0.5);
      draw(Math.cos(a) * (w + 0.12), Math.sin(a) * (h + 0.1), a, i);
    }
  };
  if (fx === 'bolt') {
    const cloud = lerpColor(look.ink, look.pale, look.night ? 0.5 : 0.3);
    pen.form(cloud, (c) => {
      for (const [x, y, r] of [[-0.3, 0.0, 0.15], [-0.1, -0.12, 0.2], [0.14, -0.08, 0.2], [0.34, 0.02, 0.14], [0.02, 0.05, 0.2]]) {
        c.moveTo(x + r * (0.7 + loud * 0.4), y - h - 0.06);
        c.arc(x, y - h - 0.06, r * (0.7 + loud * 0.4), 0, TAU);
      }
    });
    for (const [x, y, s, t] of [[-w - 0.14, -0.22, 0.2, 0.4], [w + 0.14, -0.2, 0.22, -0.4], [0.05, -h + 0.06, 0.17, 0]]) pen.at(x, y, s * (0.6 + loud * 0.6), (p) => p.poly(near(look, 50, 0.8), boltPath), t);
  } else if (fx === 'bubbles') {
    for (let i = 0; i < Math.round(4 + loud * 9); i++) {
      const [x, y, r] = [Math.sin(i * 2.4) * (w * 0.8 + i * 0.02), -h * 0.2 - i * 0.075 * (0.6 + loud * 0.6), 0.035 + ((i * 5) % 7) * 0.011];
      pen.form(withAlpha(near(look, 200, 0.75), 0.5), (c) => c.arc(x, y, r, 0, TAU), 0.008, near(look, 205, 0.36));
      pen.disc(look.pale, x - r * 0.35, y - r * 0.35, r * 0.24);
    }
  } else if (fx === 'toast') {
    for (const [x, y, t, r] of [[-0.24, -h - 0.16, -0.4, 0.15], [0.1, -h - 0.3 * loud - 0.06, 0.2, 0.17], [w + 0.2, -h * 0.5, 0.9, 0.14]].slice(0, loud > 0.55 ? 3 : 2)) drawSlice(pen, paints, x, y, r, t);
  } else if (fx === 'echo') {
    for (const s of [-1, 1]) for (let k = 0; k < Math.round(1 + loud * 2.4); k++) pen.stroke(color, 0.03 - k * 0.005, (c) => c.ellipse(0, 0, w + 0.1 + k * 0.08, h * 0.6 + k * 0.08, 0, (s < 0 ? Math.PI : 0) - 0.62, (s < 0 ? Math.PI : 0) + 0.62));
  } else if (fx === 'waves' || fx === 'whale') {
    around(3, (x, y, a, i) => pen.at(x, y - 0.03, 1, (p) => p.curve(ring([near(look, 205, 0.55), color], i), 0.034, Array.from({ length: 7 }, (_, k): Dot => [(k - 3) * 0.052 * (0.7 + loud * 0.5), k % 2 ? 0.035 : -0.035])), a + Math.PI / 2));
  } else if (fx === 'ghost') {
    around(Math.round(1 + loud * 2), (x, y, a, i) => pen.at(x * 1.06, y * 1.12, 0.12 + (i % 2) * 0.03, (p) => {
      p.form(look.pale, (c) => ghostPath(c, 0, 0, 1));
      for (const e of [-0.26, 0.26]) p.disc(look.ink, e, -0.2, 0.12, 0.17);
      p.disc(look.ink, 0, 0.2, 0.12, 0.14);
    }, (a + Math.PI / 2) * 0.5));
  } else if (fx === 'heart' || fx === 'star') {
    around(Math.round(2 + loud * 3), (x, y, _, i) => pen.form(ring([color, near(look, 4, 0.44)], i), (c) => (fx === 'heart' ? heartPath(c, x, y - (i % 2) * 0.07, 0.055 + (i % 3) * 0.015) : starPath(c, x, y - (i % 2) * 0.07, 0.07 + (i % 3) * 0.015)), 0.007));
  } else if (fx === 'rocket') {
    for (let i = 0; i < Math.round(2 + loud * 4); i++) pen.ball(cream, -w * 0.5 - i * 0.05, h + 0.02 + i * 0.05, 0.1 - i * 0.012, undefined, 0, 0.007);
  } else if (fx === 'snail') {
    pen.curve(withAlpha(cream, 0.9), 0.045, [[-w - 0.03, 0.2], [-w - 0.2, 0.26], [-w - 0.24, 0.1], [-w - 0.4 * loud - 0.1, 0.14]]);
  } else {
    around(Math.round(3 + loud * 5), (x, y, a) => pen.line(color, 0.03, [x, y], [x + Math.cos(a) * (0.05 + loud * 0.09), y + Math.sin(a) * (0.05 + loud * 0.09)]));
  }
}

// ── The boxes ─────────

interface Form {
  /** Half the width and half the height */
  half: Dot;
  shape: (c: Ctx) => void;
  knobs: readonly (readonly [number, number, number])[];
  picture: readonly [number, number, number];
  lamp: Dot;
  switches: readonly Dot[];
  extra?: (pen: Pen, paints: Paints, color: string, trim: string, roll: number) => void;
  /** The box does this and nothing else */
  only?: Fx;
}
const slab = (w: number, h: number, r: number) => (c: Ctx) => c.roundRect(-w, -h, w * 2, h * 2, r);
const corners = (points: readonly Dot[]) => (c: Ctx) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

const FORMS: readonly Form[] = [
  { half: [0.31, 0.41], shape: slab(0.31, 0.41, 0.06), knobs: [[-0.18, -0.27, 0.075], [0, -0.27, 0.075], [0.18, -0.27, 0.075]], picture: [0, -0.02, 0.14], lamp: [0.22, -0.1], switches: [[0, 0.25]] },
  { half: [0.42, 0.34], shape: slab(0.42, 0.34, 0.07), knobs: [[-0.3, -0.2, 0.068], [-0.1, -0.2, 0.068], [0.1, -0.2, 0.068], [0.3, -0.2, 0.068]], picture: [0, 0.03, 0.12], lamp: [0, 0.23], switches: [[-0.26, 0.16], [0.26, 0.16]] },
  { // One to rock with the foot
    half: [0.25, 0.44], shape: slab(0.25, 0.44, 0.08), knobs: [], picture: [0, 0.3, 0.085], lamp: [0.17, 0.33], switches: [],
    extra: (p, { dark, metal }, _color, trim) => {
      p.box(metal, -0.2, -0.39, 0.4, 0.6, 0.06);
      p.box(dark, -0.17, -0.365, 0.34, 0.54, 0.05);
      for (let i = 0; i < 8; i++) p.line(trim, 0.017, [-0.13, -0.32 + i * 0.064], [0.13, -0.32 + i * 0.064]);
    },
  },
  { half: [0.42, 0.37], shape: corners([[-0.22, -0.37], [0.22, -0.37], [0.42, 0], [0.22, 0.37], [-0.22, 0.37], [-0.42, 0]]), knobs: [[-0.14, -0.23, 0.075], [0.14, -0.23, 0.075]], picture: [-0.17, 0.02, 0.13], lamp: [0.2, 0.0], switches: [[0.08, 0.2]] },
  { // Shaped like a cloud
    half: [0.42, 0.34], shape: (c) => {
      c.moveTo(-0.2, 0.34);
      c.bezierCurveTo(-0.52, 0.36, -0.5, -0.04, -0.3, -0.04);
      c.bezierCurveTo(-0.34, -0.36, 0.04, -0.46, 0.12, -0.2);
      c.bezierCurveTo(0.32, -0.34, 0.5, -0.06, 0.36, 0.06);
      c.bezierCurveTo(0.52, 0.16, 0.42, 0.36, 0.24, 0.34);
      c.closePath();
    },
    knobs: [[-0.09, -0.18, 0.08], [0.24, -0.06, 0.07]], picture: [-0.22, 0.14, 0.12], lamp: [0.0, 0.04], switches: [[0.14, 0.18]],
  },
  { half: [0.4, 0.38], shape: corners([[-0.24, -0.38], [0.24, -0.38], [0.4, 0.38], [-0.4, 0.38]]), knobs: [[-0.13, -0.25, 0.07], [0.13, -0.25, 0.07]], picture: [0, -0.01, 0.15], lamp: [0.21, 0.04], switches: [[-0.17, 0.25], [0.17, 0.25]] },
  { // Sliders side by side
    half: [0.36, 0.4], shape: slab(0.36, 0.4, 0.05), knobs: [], picture: [-0.2, 0.24, 0.1], lamp: [0.27, 0.13], switches: [[0.12, 0.25]],
    extra: (p, { dark, look }, _color, trim, roll) => {
      p.box(dark, -0.31, -0.35, 0.62, 0.42, 0.03);
      for (let i = 0; i < 5; i++) {
        const x = -0.24 + i * 0.12;
        const y = -0.29 + (0.5 + 0.5 * Math.sin(i * 1.9 + roll * 9)) * 0.3;
        p.line(lerpColor(dark, look.pale, 0.35), 0.016, [x, -0.3], [x, 0.02]);
        p.box(i % 2 ? look.pale : trim, x - 0.04, y - 0.024, 0.08, 0.048, 0.012, 0.006);
      }
    },
  },
  { // Two reels turn in a window
    half: [0.42, 0.36], shape: slab(0.42, 0.36, 0.1), knobs: [[-0.29, 0.22, 0.066], [-0.11, 0.22, 0.066]], picture: [0.09, 0.21, 0.09], lamp: [0.2, 0.09], switches: [[0.28, 0.21]],
    extra: (p, { dark, look, metal }, _color, trim, roll) => {
      p.box(dark, -0.36, -0.3, 0.72, 0.36, 0.06);
      p.line(look.night ? metal : trim, 0.014, [-0.18, 0.015], [0.18, 0.015]);
      for (const s of [-1, 1]) {
        p.ball(trim, s * 0.18, -0.12, 0.13);
        p.disc(dark, s * 0.18, -0.12, 0.034);
        for (let i = 0; i < 3; i++) p.disc(dark, ...polar(0.08, roll * 6 + i * 2.094, s * 0.18, -0.12), 0.03);
      }
    },
  },
  { half: [0.33, 0.42], shape: (c) => c.ellipse(0, 0, 0.33, 0.42, 0, 0, TAU), knobs: [[-0.12, -0.21, 0.08], [0.12, -0.21, 0.08]], picture: [0, 0.02, 0.13], lamp: [0.2, 0.03], switches: [[0, 0.24]] },
  { // The one that can only toast
    half: [0.4, 0.33], shape: slab(0.4, 0.33, 0.13), knobs: [[-0.26, 0.2, 0.066]], picture: [0, 0.18, 0.09], lamp: [-0.12, 0.22], switches: [[0.25, 0.19]], only: 'toast',
    extra: (p, paints) => {
      for (const y of [-0.19, -0.03]) {
        p.box(paints.dark, -0.29, y - 0.05, 0.58, 0.1, 0.03);
        p.box(paints.look.single ? lerpColor(paints.look.ink, paints.look.pale, 0.55) : near(paints.look, 30, 0.55), -0.2, y - 0.032, 0.4, 0.05, 0.02, 0.006);
      }
    },
  },
  { // A small tank that bubbles
    half: [0.34, 0.42], shape: slab(0.34, 0.42, 0.12), knobs: [[-0.2, 0.17, 0.062], [0.2, 0.17, 0.062]], picture: [0, 0.14, 0.07], lamp: [0, 0.23], switches: [[0, 0.31]], only: 'bubbles',
    extra: (p, { look, colors }, _color, _trim, roll) => {
      const water = near(look, 200, 0.56);
      p.ball(water, 0, -0.14, 0.24);
      const fish = distinct(water, [ring(colors, Math.floor(roll * 7)), look.pale], 80);
      p.blob(fish, [[0.14, -0.13], [0.04, -0.2], [-0.07, -0.13], [0.04, -0.06]], 0.006);
      p.poly(fish, [[-0.05, -0.13], [-0.15, -0.19], [-0.15, -0.07]], 0.006);
      p.disc(look.ink, 0.08, -0.145, 0.013);
      for (const [x, y, r] of [[0.02, -0.29, 0.024], [-0.09, -0.26, 0.017], [0.13, -0.24, 0.014]]) p.arc(look.pale, 0.012, x, y, r, 0, TAU);
      p.arc(look.pale, 0.02, 0, -0.14, 0.195, 3.6, 4.5);
    },
  },
  { // Scalloped all around
    half: [0.39, 0.39], shape: (c) => {
      for (let i = 0; i <= 72; i++) c.lineTo(...polar(0.375 + Math.cos((i / 72) * TAU * 9) * 0.028, (i / 72) * TAU));
      c.closePath();
    },
    knobs: [[-0.2, -0.13, 0.07], [0, -0.23, 0.07], [0.2, -0.13, 0.07]], picture: [0, 0.02, 0.13], lamp: [-0.22, 0.09], switches: [[0, 0.24]],
  },
  { // A house for sounds
    half: [0.34, 0.42], shape: corners([[0, -0.42], [0.34, -0.16], [0.34, 0.42], [-0.34, 0.42], [-0.34, -0.16]]), knobs: [[-0.19, -0.1, 0.066], [0.19, -0.1, 0.066], [0, -0.24, 0.066]], picture: [0, 0.05, 0.13], lamp: [0.23, 0.08], switches: [[0, 0.29]],
  },
];

interface Box {
  x: number;
  y: number;
  turn: number;
  size: number;
  form: Form;
  fx: Fx;
  color: string;
  tone: number;
  roll: number;
  on: boolean;
}
/** A socket on the side of a box: 0 is right, 1 left, 2 the top, 3 the bottom */
function socket({ x, y, turn, size, form }: Box, side: number): { at: Dot; out: Dot } {
  const [w, h] = form.half;
  const local: Dot = [[w * 0.98, -h * 0.05], [-w * 0.98, -h * 0.05], [w * 0.2, -h * 0.98], [-w * 0.2, h * 0.98]][side] as [number, number];
  const way: Dot = [[1, 0], [-1, 0], [0, -1], [0, 1]][side] as [number, number];
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return { at: [x + (local[0] * cos - local[1] * sin) * size, y + (local[0] * sin + local[1] * cos) * size], out: [way[0] * cos - way[1] * sin, way[0] * sin + way[1] * cos] };
}

function drawBox(pen: Pen, paints: Paints, { x, y, turn, size, form, fx, color, tone, roll, on }: Box, loud: number, noise = true) {
  const { look, colors, metal, dark, cream } = paints;
  const [w, h] = form.half;
  const panel = distinct(color, [cream, dark], 100);
  const trim = distinct(dark, [ring(colors, tone + 2), ring(colors, tone + 4), cream], 100);
  pen.at(x, y, size, (p) => {
    p.at(0.045, 0.07, 1, (q) => q.form(paints.shade, form.shape, 0));
    if (on && noise && loud > 0.1) makeNoise(p, paints, fx, [w, h], loud, tone + 1);
    // Side and top
    p.at(0, 0.035, 1, (q) => q.form(deep(look, color, 0.45), form.shape));
    p.form(color, form.shape);
    p.clip(form.shape, () => {
      p.form(withAlpha(look.pale, 0.2), (c) => c.rect(-w, -h, w * 2, 0.035), 0);
      if (roll < 0.3) for (let i = -8; i < 9; i++) p.line(lerpColor(color, look.pale, 0.24), 0.035, [i * 0.13 - 0.4, h], [i * 0.13 + 0.4, -h]);
      else if (roll < 0.5) for (let i = 0; i < 30; i++) p.disc(lerpColor(color, look.pale, 0.28), -w + (i % 6) * 0.17 + (Math.floor(i / 6) % 2) * 0.085, -h + 0.05 + Math.floor(i / 6) * 0.18, 0.022);
      else if (roll < 0.65) p.flat(lerpColor(color, look.ink, 0.2), -w, h * 0.12, w * 2, h);
    });
    form.extra?.(p, paints, color, trim, roll);
    // The picture tells what it does
    const [px, py, pr] = form.picture;
    p.ball(panel, px, py, pr * 1.28, undefined, 0, 0.007);
    const paint = distinct(panel, [ring(colors, tone + 1), ring(colors, tone + 3), color, look.ink], 100);
    p.at(px, py, pr * 0.92, (q) => PICTURES[fx](q, paint, panel));
    form.knobs.forEach(([kx, ky, r], i) => {
      const knob = distinct(color, [ring([dark, cream], tone + (roll < 0.5 ? 0 : 1)), dark, cream], 80);
      p.ball(deep(look, knob, 0.3), kx, ky + 0.012, r);
      p.ball(knob, kx, ky, r);
      const a = -Math.PI / 2 + (((roll * 97 + i * 0.37) % 1) - 0.5) * 4.4;
      p.line(distinct(knob, [ring(colors, tone + 2), look.pale, look.ink], 100), 0.024, polar(r * 0.25, a, kx, ky), polar(r * 0.8, a, kx, ky));
    });
    for (const [sx, sy] of form.switches) {
      p.ball(deep(look, metal, 0.4), sx, sy + 0.01, 0.078);
      p.ball(metal, sx, sy, 0.074);
      p.ball(light(look, metal, 0.5), sx, sy, 0.046, undefined, 0, 0.005);
    }
    const [lx, ly] = form.lamp;
    const glow = on ? near(look, tone % 2 ? 4 : 50, 0.62) : lerpColor(color, look.ink, 0.5);
    if (on) p.disc(withAlpha(glow, 0.35), lx, ly, 0.062);
    p.ball(glow, lx, ly, 0.028, undefined, 0, 0.007);
    if (on) p.disc(look.pale, lx - 0.008, ly - 0.01, 0.009);
  }, turn);
}

function drawPlug(pen: Pen, paints: Paints, at: Dot, out: Dot, color: string) {
  pen.at(at[0], at[1], 1, (p) => {
    p.box(paints.metal, -0.01, -0.028, 0.045, 0.056, 0.008, 0.006);
    p.box(deep(pen.look, color, 0.25), 0.03, -0.04, 0.1, 0.08, 0.022, 0.007);
  }, Math.atan2(out[1], out[0]));
}

// ── The band ─────────

/** A shoe from above, toe up, with the end of a trouser leg. One unit long. */
function drawShoe(pen: Pen, paints: Paints, color: string, leg: string, kind: number, mirror = false) {
  const { look, cream } = paints;
  pen.at(0, 0, 1, (p) => {
    const sole: readonly Dot[] = [[-0.02, -0.52], [0.15, -0.42], [0.2, -0.2], [0.15, 0.06], [0.16, 0.34], [0.02, 0.46], [-0.13, 0.36], [-0.14, 0.06], [-0.18, -0.2], [-0.15, -0.42]];
    p.blob(kind === 1 ? cream : deep(look, color, 0.55), sole.map(([x, y]): Dot => [x * 1.13, y * 1.05]));
    p.blob(color, sole);
    p.clip((c) => traceSmooth(c, sole), () => {
      if (kind === 0) p.curve(deep(look, color, 0.5), 0.022, [[-0.25, -0.24], [0, -0.32], [0.25, -0.24]]);
      if (kind === 1) p.disc(cream, 0, -0.54, 0.2, 0.2);
      if (kind === 2) p.form(light(look, color, 0.5), (c) => starPath(c, 0.0, -0.28, 0.11), 0);
      if (kind === 3) p.flat(light(look, color, 0.6), -0.25, -0.2, 0.5, 0.07);
    });
    if (kind < 2) for (let i = 0; i < 3; i++) p.line(distinct(color, [cream, look.ink], 90), 0.03, [-0.075, -0.13 + i * 0.07], [0.075, -0.15 + i * 0.07]);
    p.limb(leg, [[0, 0.2], [0, 0.5]], [0.21, 0.25]);
    p.limb(light(look, leg, 0.35), [[-0.17, 0.09], [0, 0.045], [0.17, 0.09]], [0.055, 0.055, 0.055]);
    for (const y of [0.26, 0.42]) p.curve(deep(look, leg, 0.4), 0.022, [[-0.19, y], [0, y + 0.08], [0.1, y + 0.05]]);
    p.ball(deep(look, leg, 0.3), 0, 0.56, 0.23, 0.17);
  }, 0, mirror);
}

/** A hand from above that comes in from below; the wrist is at the origin, one unit is the length of the hand */
function drawHand(pen: Pen, skin: string, sleeve: string, trim: string, grip: 'turn' | 'keys' | 'hold', arm = 1.7) {
  const { look } = pen;
  const spread: readonly (readonly [number, number, number, number])[] =
    grip === 'keys' ? [[-0.2, -0.44, -0.27, -0.86], [-0.07, -0.5, -0.09, -0.98], [0.07, -0.5, 0.09, -0.95], [0.19, -0.44, 0.25, -0.82]] : grip === 'turn' ? [[-0.19, -0.42, -0.2, -0.72], [-0.07, -0.48, -0.06, -0.86], [0.06, -0.48, 0.05, -0.88], [0.18, -0.42, 0.12, -0.8]] : [[-0.19, -0.42, -0.24, -0.6], [-0.07, -0.48, -0.12, -0.7], [0.06, -0.48, 0.02, -0.71], [0.18, -0.42, 0.14, -0.66]];
  pen.limb(skin, grip === 'hold' ? [[0.2, -0.16], [0.36, -0.42], [0.22, -0.62]] : [[-0.18, -0.14], [-0.42, -0.32], [grip === 'turn' ? -0.3 : -0.48, -0.62]], [0.1, 0.09, 0.075]);
  for (const [x0, y0, x1, y1] of spread) pen.limb(skin, [[x0, y0], [x1, y1]], [0.082, 0.07]);
  pen.blob(skin, [[-0.17, 0.06], [-0.27, -0.24], [-0.22, -0.5], [0, -0.56], [0.22, -0.5], [0.26, -0.24], [0.17, 0.06]]);
  for (const [x0, y0, x1, y1] of spread) {
    pen.limb(skin, [between([x0, y0], [x1, y1], -0.4), between([x0, y0], [x1, y1], 0.6)], [0.066, 0.058], 0);
    pen.disc(lerpColor(skin, look.pale, 0.55), ...between([x0, y0], [x1, y1], 1), 0.036, 0.045);
  }
  pen.limb(sleeve, [[0, 0.18], [0, arm]], [0.27, 0.38]);
  pen.limb(trim, [[-0.2, 0.05], [0.2, 0.05]], [0.075, 0.075]);
  for (const k of [0.5, 0.9]) if (k < arm) pen.curve(deep(look, sleeve, 0.35), 0.03, [[-0.26, k], [0, k + 0.1], [0.18, k + 0.05]]);
}

interface Crew {
  paints: Paints;
  loud: number;
  serial: number;
  skin: (k: number) => string;
  hair: (k: number) => string;
  tone: (k: number, behind?: string) => string;
}

/** A guitar from above, the body at the origin, the neck to the right */
function drawGuitar(pen: Pen, { paints, tone }: Crew, k: number, long = 1.32) {
  const { look, dark, metal, cream, wood } = paints;
  const color = tone(k);
  pen.box(wood, 0.24, -0.045, long - 0.24, 0.09, 0.01);
  for (let i = 0; i < 9; i++) pen.line(metal, 0.01, [0.42 + i * (long - 0.5) * 0.12, -0.042], [0.42 + i * (long - 0.5) * 0.12, 0.042]);
  pen.poly(color, [[long - 0.02, -0.055], [long + 0.08, -0.1], [long + 0.27, -0.04], [long + 0.24, 0.06], [long - 0.02, 0.05]]);
  for (let i = 0; i < 4; i++) pen.disc(metal, long + 0.06 + i * 0.05, -0.1 + i * 0.012, 0.018);
  const body: readonly Dot[] = [[0.34, -0.12], [0.44, -0.27], [0.26, -0.3], [0.08, -0.2], [-0.12, -0.27], [-0.34, -0.22], [-0.42, 0.02], [-0.3, 0.26], [-0.06, 0.24], [0.1, 0.18], [0.28, 0.25], [0.36, 0.16], [0.28, 0.0]];
  pen.at(0.03, 0.05, 1, (p) => p.blob(deep(look, color, 0.5), body));
  pen.blob(color, body);
  pen.blob(distinct(color, [cream, dark], 100), [[0.3, -0.06], [0.2, -0.15], [0.02, -0.12], [-0.16, 0.0], [-0.14, 0.13], [0.06, 0.12], [0.28, 0.09]], 0.006);
  for (const x of [-0.08, 0.08]) pen.box(dark, x - 0.03, -0.07, 0.055, 0.15, 0.01, 0.005);
  pen.box(metal, -0.27, -0.06, 0.05, 0.12, 0.01, 0.005);
  for (const y of [-0.024, -0.008, 0.008, 0.024]) pen.line(look.pale, 0.006, [-0.24, y], [long + 0.05, y]);
  for (const [x, y] of [[-0.22, 0.17], [-0.1, 0.19]]) pen.ball(metal, x, y, 0.03, undefined, 0, 0.006);
}

/** Shoulders, arms and a head from above, looking up the picture. The origin is the head. `between` is drawn under the arms. */
function drawPlayer(pen: Pen, { paints, skin, hair, tone, loud }: Crew, k: number, hands: readonly [Dot, Dot], elbows: readonly [Dot, Dot], style: number, hold?: (pen: Pen) => void, fist = true) {
  const { look, cream, dark } = paints;
  const [face, mane] = [skin(k), hair(k)];
  const shirt = distinct(face, [tone(k + 3), tone(k + 4)], 60);
  pen.blob(shirt, [[-0.46, 0.04], [-0.34, -0.13], [0, -0.17], [0.34, -0.13], [0.46, 0.04], [0.34, 0.21], [0, 0.25], [-0.34, 0.21]]);
  pen.clip((c) => c.ellipse(0, 0.04, 0.42, 0.2, 0, 0, TAU), () => {
    if (style % 2) for (let i = -3; i < 4; i++) pen.line(light(look, shirt, 0.45), 0.035, [i * 0.13, -0.2], [i * 0.13, 0.3]);
    else for (const x of [-0.26, 0.26]) pen.curve(deep(look, shirt, 0.35), 0.018, [[x, -0.1], [x * 0.8, 0.06], [x, 0.18]]);
  });
  hold?.(pen);
  for (const n of [0, 1] as const) {
    const side = n ? 1 : -1;
    pen.limb(shirt, [[side * 0.37, 0.04], elbows[n], hands[n]], [0.125, 0.105, 0.08]);
    if (fist) pen.ball(face, ...hands[n], 0.075, 0.062);
  }
  // The head: hair by style, then the tip of the nose
  const curl = light(look, mane, 0.2);
  if (style === 0) {
    for (let i = 0; i < 11; i++) {
      const t = Math.PI * 0.05 + (i / 10) * Math.PI * 0.9;
      const far = 0.3 + 0.13 * loud * (i % 2 ? 1 : 0.5);
      pen.limb(mane, [polar(0.12, t), polar(0.24, t + 0.14), polar(far, t + 0.34)], [0.09, 0.075, 0.02]);
    }
  } else if (style === 1) {
    for (const side of [-1, 1]) {
      pen.limb(mane, [[side * 0.16, 0.08], [side * 0.27, 0.2], [side * 0.24, 0.36]], [0.07, 0.065, 0.045]);
      pen.ball(tone(k + 5), side * 0.245, 0.31, 0.04, undefined, 0, 0.007);
    }
  } else if (style === 2) for (let i = 0; i < 9; i++) pen.ball(mane, ...polar(0.19, (i / 9) * TAU), 0.095);
  pen.ball(face, 0, -0.13, 0.15, 0.1);
  pen.ball(face, 0, -0.225, 0.034, 0.032);
  for (const side of [-1, 1]) pen.ball(face, side * 0.195, -0.01, 0.036, 0.05);
  pen.ball(mane, 0, 0, 0.2, 0.19);
  for (const t of style === 2 ? [] : [0.8, 1.57, 2.3]) pen.curve(curl, 0.014, [polar(0.03, t), polar(0.1, t + 0.14), polar(0.165, t + 0.3)]);
  if (style === 2) for (let i = 0; i < 7; i++) pen.arc(curl, 0.014, ...polar(i ? 0.1 : 0, i * 1.05), 0.034, i, i + 3.6);
  if (style === 3) {
    // Headphones
    pen.limb(dark, [[-0.21, 0], [0, 0.015], [0.21, 0]], [0.034, 0.034, 0.034]);
    for (const side of [-1, 1]) pen.ball(tone(k + 1), side * 0.225, 0, 0.06, 0.09);
  } else if (style === 4) {
    const cap = distinct(shirt, [tone(k + 1), cream], 60);
    pen.blob(deep(look, cap, 0.25), [[-0.17, -0.09], [-0.13, -0.29], [0.13, -0.29], [0.17, -0.09]]);
    pen.ball(cap, 0, 0, 0.21, 0.2);
    for (const t of [0.5, 1.57, 2.64]) pen.line(deep(look, cap, 0.35), 0.012, polar(0.19, t), polar(0.19, t + Math.PI));
    pen.ball(cap, 0, 0, 0.03, undefined, 0, 0.007);
  } else if (style === 5) {
    pen.ball(mane, 0, 0.12, 0.1);
    pen.arc(curl, 0.014, 0, 0.12, 0.05, 0, 4.6);
  }
}

/** The guitarist from above. The pen's origin is the head; feet are given in the same plane. */
function drawDancer(pen: Pen, crew: Crew, feet: readonly Dot[]) {
  const { paints, tone } = crew;
  const { look, shade } = paints;
  const pants = distinct(paints.floor, [tone(2), tone(6)], 60);
  const shoe = distinct(paints.floor, [tone(1), look.pale], 100);
  const step = (foot: Dot, alpha: boolean) => {
    const turn = Math.atan2(foot[1], foot[0]) + Math.PI / 2;
    if (alpha) {
      // A foot was here a moment ago
      for (let i = 0; i < 8; i++) pen.line(look.night ? look.pale : look.ink, 0.022, polar(0.13, i * 0.785, ...foot), polar(0.2, i * 0.785, ...foot));
      return;
    }
    pen.limb(pants, [[Math.sign(foot[0]) * 0.12, 0.1], [foot[0] * 0.55 + 0.04, foot[1] * 0.5 + 0.02], [foot[0] * 0.92, foot[1] * 0.92]], [0.15, 0.13, 0.1]);
    pen.curve(deep(look, pants, 0.35), 0.018, [[foot[0] * 0.5 + 0.06, foot[1] * 0.5 - 0.1], [foot[0] * 0.56 + 0.04, foot[1] * 0.52 + 0.02], [foot[0] * 0.5 - 0.02, foot[1] * 0.5 + 0.1]]);
    pen.at(foot[0], foot[1], 0.52, (p) => drawShoe(p, paints, shoe, pants, 1), turn);
  };
  pen.disc(shade, 0.08, 0.16, 0.62, 0.34);
  feet.slice(2).forEach((foot) => step(foot, true));
  feet.slice(0, 2).forEach((foot) => step(foot, false));
  drawPlayer(pen, crew, 0, [[-0.24, 0.5], [0.7, 0.24]], [[-0.58, 0.28], [0.7, 0.04]], 0, (p) => p.at(-0.2, 0.47, 0.98, (q) => drawGuitar(q, crew, 1), -0.24));
}

function drawSleepingCat(pen: Pen, look: Look, fur: string) {
  const mark = distinct(fur, [near(look, 28, 0.44), look.pale, look.ink], 60);
  const line = inkOn(look, fur);
  pen.ball(fur, 0, 0, 0.4, 0.35);
  pen.clip((c) => c.ellipse(0, 0, 0.4, 0.35, 0, 0, TAU), () => {
    for (const a of [-2.2, -1.6, -1.0, -0.4]) pen.limb(mark, [polar(0.42, a), polar(0.22, a + 0.1)], [0.04, 0.012], 0);
  });
  pen.limb(fur, [[0.34, 0.12], [0.2, 0.34], [-0.1, 0.36], [-0.26, 0.26]], [0.07, 0.075, 0.07, 0.05]);
  for (const x of [0.12, -0.06]) pen.line(mark, 0.04, [x, 0.3], [x - 0.03, 0.42]);
  pen.at(-0.2, 0.06, 0.19, (p) => {
    p.poly(fur, [[-0.95, -0.2], [-0.95, -1.15], [-0.25, -0.8], [0.25, -0.8], [0.95, -1.15], [0.95, -0.2]]);
    p.ball(fur, 0, 0, 1, 0.84);
    p.facet(fur, [-0.8, -0.2], [-0.7, -0.75], [0.7, -0.75], [0.8, -0.2]);
    for (const s of [-1, 1]) p.arc(line, 0.12, s * 0.4, -0.06, 0.2, 0.2, Math.PI - 0.2);
    p.facet(near(look, 350, 0.6), [-0.14, 0.2], [0.14, 0.2], [0, 0.36]);
    for (const s of [-1, 1]) for (const y of [0.22, 0.42]) p.line(line, 0.05, [s * 0.5, y], [s * 1.2, y + (y - 0.32)]);
  }, -0.3);
  for (const k of [0, 1, 2]) pen.arc(look.night ? look.pale : look.ink, 0.016, -0.26 - k * 0.09, -0.32 - k * 0.1, 0.025 + k * 0.014, 0, TAU);
}

/** A thing or a player instead of a box, or on top of one. The origin is the middle of its first place. */
type Guest = (pen: Pen, crew: Crew, box: Box | null) => void;
const GUESTS: Record<string, Guest> = {
  boots: (pen, crew, box) => {
    const { paints, tone, loud } = crew;
    const { look } = paints;
    const leg = lerpColor(look.ink, look.pale, look.night ? 0.5 : 0.3);
    const shoe = distinct(box?.color ?? paints.floor, [tone(2), tone(3), look.pale], 90);
    const kind = wrapIndex(crew.serial, 4);
    pen.disc(paints.shade, 0.46, 0.5, 0.2, 0.28);
    pen.at(0.42, 0.44, 0.66, (p) => drawShoe(p, paints, shoe, leg, kind), 0.2);
    pen.disc(paints.shade, 0.06, 0.4, 0.17, 0.26);
    pen.at(0.0, 0.42, 0.66, (p) => drawShoe(p, paints, shoe, leg, kind, true), -0.08);
    if (box && loud > 0.3) for (const s of [-1, 1]) pen.line(look.night ? look.pale : look.ink, 0.02, [s * 0.2, 0.0], [s * 0.28, -0.08]);
  },
  hands: (pen, crew) => {
    const { paints, skin, tone } = crew;
    pen.disc(paints.shade, 0.1, 1.2, 0.62, 0.32);
    // Soles of someone who kneels
    const shoe = distinct(paints.floor, [tone(2), paints.look.pale], 90);
    for (const s of [-1, 1]) pen.at(s * 0.2, 1.52, 0.5, (p) => {
      p.limb(lerpColor(paints.look.ink, paints.look.pale, 0.3), [[0, -0.7], [0, -0.2]], [0.26, 0.2]);
      p.blob(shoe, [[-0.13, -0.3], [0.13, -0.3], [0.2, 0.16], [0, 0.36], [-0.2, 0.16]]);
      for (const y of [-0.08, 0.06, 0.2]) p.line(deep(paints.look, shoe, 0.4), 0.03, [-0.11, y], [0.11, y]);
    }, s * -0.16);
    pen.at(0, 1.06, 1.12, (p) => drawPlayer(p, crew, 1, [[-0.31, -0.55], [0.3, -0.52]], [[-0.54, -0.22], [0.54, -0.2]], pick([5, 4, 2], (crew.serial * 0.37) % 1), undefined, false));
    for (const s of [-1, 1]) pen.at(s * 0.31, 0.44, 0.42, (p) => drawHand(p, skin(1), distinct(skin(1), [tone(4), tone(5)], 60), paints.cream, 'turn', 0.24), s * -0.3, s > 0);
  },
  cat: (pen, { paints }) => pen.at(0.02, 0.06, 1, (p) => drawSleepingCat(p, paints.look, distinct(paints.floor, [lerpColor(paints.look.ink, paints.look.pale, 0.72), paints.look.ink, paints.look.pale], 70))),
  keys: (pen, crew) => {
    const { paints, skin, tone, loud } = crew;
    const { look, dark, metal } = paints;
    const color = tone(1);
    pen.disc(paints.shade, 0.6, 1.24, 0.6, 0.3);
    pen.at(0.5, 0, 1, (p) => {
      p.box(paints.shade, -0.88, -0.3, 1.84, 0.72, 0.08, 0);
      p.box(deep(look, color, 0.45), -0.92, -0.35, 1.84, 0.72, 0.07);
      p.box(color, -0.92, -0.38, 1.84, 0.7, 0.07);
      for (let i = 0; i < 6; i++) p.ball(i % 2 ? dark : paints.cream, -0.78 + i * 0.15, -0.27, 0.05, undefined, 0, 0.007);
      p.box(dark, 0.18, -0.33, 0.6, 0.13, 0.03, 0.006);
      p.curve(near(look, 130, 0.62), 0.02, Array.from({ length: 13 }, (_, i): Dot => [0.23 + i * 0.042, -0.265 + Math.sin(i * 1.3) * 0.04 * (0.4 + loud * 0.6)]));
      p.box(look.pale, -0.85, -0.16, 1.7, 0.43, 0.02);
      for (let i = 1; i < 14; i++) p.line(look.ink, 0.01, [-0.85 + i * 0.1214, -0.16], [-0.85 + i * 0.1214, 0.27]);
      for (let i = 0; i < 13; i++) if (![2, 6, 9].includes(i)) p.box(look.ink, -0.85 + (i + 1) * 0.1214 - 0.034, -0.16, 0.068, 0.25, 0.01, 0);
      p.ball(metal, 0.86, -0.27, 0.03, undefined, 0, 0.006);
      p.at(0, 1.1, 1.1, (q) => drawPlayer(q, crew, 2, [[-0.33, -0.5], [0.33, -0.5]], [[-0.52, -0.2], [0.52, -0.2]], pick([3, 1, 5], crew.serial / 3 - Math.floor(crew.serial / 3)), undefined, false));
      for (const s of [-1, 1]) p.at(s * 0.36, 0.55, 0.42, (q) => drawHand(q, skin(2), distinct(skin(2), [tone(5), tone(6)], 60), paints.cream, 'keys', 0.26), s * -0.08, s < 0);
    });
  },
  guitar: (pen, crew) => pen.at(-0.02, 0.02, 1.12, (p) => {
    p.at(0.05, 0.08, 1, (q) => q.disc(crew.paints.shade, 0.1, 0.03, 0.56, 0.24));
    drawGuitar(p, crew, 5);
  }, crew.serial % 2 ? 0.2 : -0.16),
  drums: (pen, crew) => {
    const { paints, skin, tone, loud } = crew;
    const { look, metal, wood } = paints;
    const gold = near(look, 48, 0.72);
    const hands: (readonly [number, number, number])[] = [];
    pen.disc(paints.shade, 0.06, 0.1, 0.52, 0.52);
    const color = tone(0);
    pen.ball(color, 0, 0, 0.48);
    for (let i = 0; i < 8; i++) pen.at(0, 0, 1, (p) => p.box(metal, 0.4, -0.03, 0.1, 0.06, 0.015, 0.006), (i / 8) * TAU + 0.2);
    pen.ball(look.pale, 0, 0, 0.4);
    pen.ball(lerpColor(look.pale, look.ink, 0.1), 0, 0, 0.17, undefined, 0, 0);
    if (loud > 0.25) for (const k of [0.23, 0.29, 0.35]) pen.arc(lerpColor(look.pale, look.ink, 0.35), 0.012, 0, 0, k, -0.5 + k, 0.7 + k);
    pen.disc(paints.shade, 1.02, 0.0, 0.42, 0.42);
    pen.ball(gold, 0.95, -0.08, 0.42);
    for (const r of [0.34, 0.27, 0.2]) pen.arc(deep(look, gold, 0.28), 0.011, 0.95, -0.08, r, 0, TAU);
    pen.form(withAlpha(look.pale, 0.4), (c) => {
      c.moveTo(0.95, -0.08);
      c.arc(0.95, -0.08, 0.41, -2.4, -2.0);
      c.closePath();
      c.moveTo(0.95, -0.08);
      c.arc(0.95, -0.08, 0.41, 0.74, 1.1);
      c.closePath();
    }, 0);
    pen.ball(metal, 0.95, -0.08, 0.055, undefined, 0, 0.008);
    for (const [x, y, t, tx, ty] of [[-0.06, 0.62, 0.1, 0.04, 0.04], [0.74, 0.62, 0.05, 0.86, 0.1]]) {
      pen.line(deep(look, wood, 0.6), 0.052, [x + 0.02, y - 0.1], [tx, ty]);
      pen.line(light(look, wood, 0.4), 0.034, [x + 0.02, y - 0.1], [tx, ty]);
      pen.ball(light(look, wood, 0.4), tx, ty, 0.035);
      hands.push([x, y, t]);
    }
    pen.disc(paints.shade, 0.5, 1.28, 0.6, 0.3);
    pen.at(0.38, 1.16, 1.12, (p) => drawPlayer(p, crew, 3, [[-0.38, -0.44], [0.33, -0.44]], [[-0.56, -0.12], [0.55, -0.14]], pick([2, 4, 1], (crew.serial * 0.41) % 1), undefined, false));
    hands.forEach(([x, y, t], n) => pen.at(x, y, 0.4, (p) => drawHand(p, skin(3), distinct(skin(3), [tone(6), tone(7)], 60), paints.cream, 'hold', 0.24), t, n === 0));
  },
  singer: (pen, crew) => {
    const { paints, tone, loud } = crew;
    const { look, metal, dark } = paints;
    pen.disc(paints.shade, 0.05, -0.28, 0.27, 0.27);
    pen.ball(dark, 0, -0.33, 0.25);
    pen.arc(lerpColor(dark, look.pale, 0.3), 0.014, 0, -0.33, 0.2, 0, TAU);
    pen.disc(paints.shade, 0.08, 0.5, 0.52, 0.28);
    const shoe = distinct(paints.floor, [tone(4), look.pale], 90);
    for (const s of [-1, 1]) pen.at(s * 0.22, 0.2, 0.44, (p) => drawShoe(p, paints, shoe, distinct(shoe, [tone(2), look.ink], 80), 2, s < 0), s * 0.3);
    // The microphone leans over to the singer
    pen.at(0, 0.44, 1, (p) => drawPlayer(p, crew, 4, [[-0.05, -0.36], [0.62, -0.42]], [[-0.48, -0.16], [0.62, -0.1]], pick([0, 1, 2], (crew.serial * 0.29) % 1), (q) => {
      q.limb(metal, [[0, -0.77], [0.0, -0.42]], [0.028, 0.034]);
      q.limb(tone(0), [[0, -0.47], [0, -0.35]], [0.045, 0.055]);
      q.ball(metal, 0, -0.275, 0.085);
      for (const c of [-0.036, 0.036]) {
        q.line(deep(look, metal, 0.4), 0.01, [c, -0.345], [c, -0.205]);
        q.line(deep(look, metal, 0.4), 0.01, [-0.07, -0.275 + c], [0.07, -0.275 + c]);
      }
    }));
    if (loud > 0.2) note(pen, distinct(paints.floor, [tone(1), look.ink], 90), 0.42, -0.34, 0.16);
  },
  // The plug that nobody finds, although it is right there
  plug: (pen, crew) => {
    const { paints, skin, tone } = crew;
    const { look, dark, metal } = paints;
    const beam = near(look, 50, 0.86);
    pen.form(withAlpha(beam, 0.5), (c) => {
      c.moveTo(0.3, 0.36);
      c.lineTo(-0.62, 0.02);
      c.quadraticCurveTo(-0.6, -0.42, -0.12, -0.56);
      c.closePath();
    }, 0);
    // The socket board, and the lost plug beside the light
    pen.at(0.2, -0.32, 1, (p) => {
      p.box(paints.cream, -0.2, -0.13, 0.56, 0.24, 0.04);
      for (const x of [-0.07, 0.19]) {
        p.ball(dark, x, -0.01, 0.075, undefined, 0, 0.006);
        for (const s of [-1, 1]) p.disc(metal, x + s * 0.03, -0.01, 0.014);
      }
    }, 0.16);
    pen.at(0.42, 0.02, 1, (p) => {
      const color = tone(3);
      cord(p, color, 0.05, [[0.02, 0.04], [0.14, 0.14], [0.06, 0.26], [0.2, 0.4], [0.42, 0.42]]);
      for (const s of [-1, 1]) p.box(metal, -0.14, s * 0.035 - 0.012, 0.09, 0.024, 0.006, 0.005);
      p.box(color, -0.06, -0.07, 0.13, 0.14, 0.035);
    }, 0.4);
    pen.disc(paints.shade, 0.46, 1.22, 0.56, 0.3);
    pen.at(0.38, 1.1, 1.08, (p) => drawPlayer(p, crew, 5, [[0.1, -0.42], [0.62, 0.3]], [[-0.4, -0.26], [0.68, 0.02]], 5));
    pen.at(0.24, 0.4, 1, (p) => {
      p.limb(tone(1), [[0.12, 0.05], [-0.04, -0.02]], [0.05, 0.055]);
      p.poly(metal, [[-0.02, -0.075], [-0.12, -0.13], [-0.16, 0.0], [-0.06, 0.05]]);
      p.at(0.2, 0.14, 0.38, (q) => drawHand(q, skin(5), distinct(skin(5), [tone(8), tone(9)], 60), paints.cream, 'hold', 0.3), -0.5);
    });
    for (const [x, y] of [[-0.5, -0.12], [-0.3, -0.36]]) pen.line(withAlpha(look.ink, 0.6), 0.016, [x, y], [x + 0.08, y + 0.05]);
  },
};

/** Eight places in two rows. `P` is a box; a name stands for a guest, `P+name` for one on top of a box, `-` is taken by its neighbour. */
const BLOCKS: readonly (readonly string[])[] = [
  ['P', 'P', 'P', 'P', 'P', 'P', 'P', 'P', 'dancer'],
  ['keys', '-', 'P', 'P', '-', '-', 'P', 'P+boots'],
  ['P+cat', 'P', 'guitar', '-', 'P', 'P+boots', 'P', 'singer'],
  ['P', 'P+hands', 'P', 'P', 'P', '-', 'P', 'P'],
  ['P', 'P', 'drums', '-', 'P+boots', 'P', '-', '-'],
  ['plug', 'P', 'P', 'P+hands', '-', 'P', 'P', '-'],
];
const ACROSS = 1.14;
const DOWN = 1.24;

// scheme-mode: semantic — bg tints the stage, foregrounds colour boxes, cables and clothes
export const pedalboardCableBand: PatternGenerator = {
  name: 'pedalboard-cable-band',
  displayName: 'Pedalboard Cable Band',
  description:
    'A band with more pedals than members, seen from above: boxes with knobs thunder, bubble or only toast, thick cables loop from plug to plug, a guitarist dances on five at once, a cat sleeps on the loudest and nobody finds the plug.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pedalSize = getParam(options, paramDefs, 'pedalSize');
    const cabling = getParam(options, paramDefs, 'cabling');
    const loud = getParam(options, paramDefs, 'noise');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 56);
    const [slideX, slideY, firstBlock, firstTone, step, turnRoll, firstForm] = rolls(forkRand(rand), 7);
    const boxAt = forkPlaces(rand);
    const cableAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    const floor = single ? (night ? lerpColor(bg, pale, 0.12) : lerpColor(bg, ink, 0.16)) : night ? toned(look, lerpColor(bg, near(look, 250, 0.4), 0.4), 0.17) : lerpColor(bg, near(look, 28, 0.55), 0.3);
    const colors = (single ? [lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.84), lerpColor(ink, pale, 0.56), lerpColor(ink, pale, 0.12)] : look.brights).map((color) => distinct(floor, [color, toned(look, color, night ? 0.66 : 0.36), night ? pale : ink], 60));
    const paints: Paints = {
      look,
      colors,
      floor,
      metal: lerpColor(ink, pale, 0.76),
      dark: lerpColor(ink, night ? bg : colors[0], 0.1),
      cream: lerpColor(pale, bg, 0.08),
      shade: withAlpha(ink, night ? 0.45 : 0.28),
      wood: single ? lerpColor(ink, pale, 0.45) : lerpColor(near(look, 26, 0.42), ink, 0.1),
    };
    if (contrastRatio(paints.cream, ink) < 2) paints.cream = pale;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const angle = (turnRoll < 0.5 ? -1 : 1) * 0.07;
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0115);
    const [halfX, halfY] = [(width * Math.cos(angle) + height * Math.abs(Math.sin(angle))) / 2 / unit, (height * Math.cos(angle) + width * Math.abs(Math.sin(angle))) / 2 / unit];
    const seen = pictureTest({ width, height }, { unit, angle });
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * DOWN];

    // Boards of the stage, with crosses of tape
    for (let j = Math.floor((-halfY - offY) / 0.62); j * 0.62 + offY < halfY; j++) {
      const [tint, joint] = rolls(boxAt(j, 7, 7), 2);
      const y = j * 0.62 + offY;
      pen.flat(lerpColor(floor, tint < 0.5 ? ink : pale, 0.05 + tint * 0.05), -halfX, y, halfX * 2, 0.62);
      pen.line(lerpColor(floor, ink, 0.34), 0.012, [-halfX, y], [halfX, y]);
      for (let i = Math.floor(-halfX / 3.4) - 1; i * 3.4 < halfX + 3.4; i++) pen.line(lerpColor(floor, ink, 0.34), 0.012, [(i + joint) * 3.4, y], [(i + joint) * 3.4, y + 0.62]);
    }

    const stride = pick([1, 5], step);
    const blockOf = (i: number, j: number) => {
      const row = Math.floor(j / 2);
      const col = Math.floor((i + wrapIndex(row, 2) * 2) / 4);
      const k = wrapIndex(i + wrapIndex(row, 2) * 2, 4) + wrapIndex(j, 2) * 4;
      const serial = col * stride + row * 2 + Math.floor(wrapIndex(row, 6) / 3);
      return { block: ring(BLOCKS, serial + Math.floor(firstBlock * BLOCKS.length)), k, col, row, serial };
    };
    const boxes = new Map<string, Box | null>();
    const boxOf = (i: number, j: number): Box | null => {
      const key = `${i},${j}`;
      const known = boxes.get(key);
      if (known !== undefined) return known;
      const { block, k, serial } = blockOf(i, j);
      const own = rolls(boxAt(i, j), 7);
      let box: Box | null = null;
      if (block[k].startsWith('P')) {
        const loudest = block[k] === 'P+cat';
        const form = loudest ? FORMS[1] : ring(FORMS, i * 5 + j * 3 + Math.floor(firstForm * FORMS.length));
        const tone = i * 2 + j * 3 + Math.floor(firstTone * 7);
        box = {
          x: offX + i * ACROSS + (own[0] - 0.5) * 0.08,
          y: offY + j * DOWN + (own[1] - 0.5) * 0.08,
          turn: (own[2] - 0.5) * 0.2,
          size: pedalSize,
          form,
          fx: loudest ? 'bolt' : form.only ?? ring(KINDS, i * 4 + j * 7 + serial),
          color: ring(colors, tone),
          tone,
          roll: own[3],
          on: loudest || own[4] < 0.45 + loud * 0.45,
        };
      }
      boxes.set(key, box);
      return box;
    };
    const [i0, i1] = [Math.floor((-halfX - offX) / ACROSS) - 1, Math.ceil((halfX - offX) / ACROSS) + 1];
    const [j0, j1] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1];

    // Cables: along the rows from box to box, and longer ones up to the next row
    const thick = 0.052;
    const tasks: (() => void)[] = [];
    const ends: (() => void)[] = [];
    const cable = (from: ReturnType<typeof socket>, to: ReturnType<typeof socket>, middle: readonly Dot[], color: string) => {
      const reach = (end: ReturnType<typeof socket>, far: number): Dot => [end.at[0] + end.out[0] * far, end.at[1] + end.out[1] * far];
      const path = [reach(from, 0.08), reach(from, 0.2), ...middle, reach(to, 0.2), reach(to, 0.08)];
      tasks.push(() => {
        pen.at(0.02, 0.04, 1, (p) => p.curve(paints.shade, thick * 1.1, path));
        cord(pen, color, thick, path);
      });
      ends.push(() => {
        drawPlug(pen, paints, from.at, from.out, color);
        drawPlug(pen, paints, to.at, to.out, color);
      });
    };
    for (let j = j0; j <= j1; j++) for (let i = i0 - 3; i <= i1; i++) {
      const a = boxOf(i, j);
      if (!a) continue;
      const own = rolls(cableAt(i, j), 8);
      let n = 1;
      while (n < 4 && !boxOf(i + n, j)) n++;
      const b = boxOf(i + n, j);
      const color = ring(colors, i * 3 + j * 2 + 1 + Math.floor(firstTone * 5));
      if (b && Math.max(a.x, b.x) > -halfX - 1 && Math.min(a.x, b.x) < halfX + 1) {
        const [s, t] = [socket(a, 0), socket(b, 1)];
        const mid = between(s.at, t.at, 0.5);
        const way = own[0] < 0.5 ? -1 : 1;
        const slack = 0.12 + cabling * 0.24;
        if (n === 1) {
          // A bow in the gap, or a loop that crosses itself
          if (own[1] < 0.55) cable(s, t, [[mid[0] - 0.05, mid[1] + way * slack * 0.8], [mid[0] + 0.05, mid[1] + way * slack * 0.8]], color);
          else cable(s, t, [[mid[0] + 0.1, mid[1] + way * slack * 1.1], [mid[0], mid[1] + way * slack * 1.7], [mid[0] - 0.1, mid[1] + way * slack * 1.1]], color);
        } else {
          const low = a.y + way * 0.56;
          cable(s, t, [[s.at[0] + 0.22, mix(s.at[1], low, 0.7)], [mix(s.at[0], t.at[0], 0.35), low + 0.05], [mix(s.at[0], t.at[0], 0.65), low - 0.05], [t.at[0] - 0.22, mix(t.at[1], low, 0.7)]], color);
        }
      }
      const above = boxOf(i + (own[2] < 0.5 ? 1 : -1), j - 1) ?? boxOf(i, j - 1);
      if (above && own[3] < cabling * 0.85) {
        const [s, t] = [socket(a, 2), socket(above, 3)];
        const mid = between(s.at, t.at, 0.5);
        const side = t.at[0] > s.at[0] ? 1 : -1;
        const r = 0.09 + 0.1 * cabling * own[4];
        // The slack lies in a loop
        const middle: Dot[] = own[5] < 0.6 ? [[mid[0] - side * r * 0.2, mid[1] + r * 0.6], [mid[0] + side * r, mid[1] - r * 0.1], [mid[0], mid[1] - r], [mid[0] - side * r * 0.9, mid[1] - r * 0.2], [mid[0] + side * r * 0.4, mid[1] + r * 0.5]] : [[mid[0], mid[1]]];
        cable(s, t, middle, ring(colors, i + j * 4 + 3 + Math.floor(firstTone * 5)));
      }
    }
    for (const task of tasks) task();
    for (const end of ends) end();

    // Boxes from the back to the front, then the band
    const crewOf = (i: number, j: number): Crew => {
      const { col, row, serial } = blockOf(i, j);
      const own = rolls(crewAt(col, row, 1), 12);
      return {
        paints: { ...paints, colors: colors.map((_, n) => ring(colors, n + serial)) },
        loud,
        serial: serial + i,
        skin: (k) => pick(look.skins, own[k % 6]),
        hair: (k) => distinct(pick(look.skins, own[k % 6]), [pick(look.hairs, own[6 + (k % 6)]), ...look.hairs, ink], 50),
        tone: (k, behind = floor) => {
          const color = ring(colors, k + serial + i);
          return contrastRatio(color, behind) > 1.25 ? color : ring(colors, k + serial + i + 1);
        },
      };
    };
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const box = boxOf(i, j);
      if (box && seen(box.x, box.y, 1)) drawBox(pen, paints, box, loud);
    }
    for (let j = j0; j <= j1; j++) for (let i = i0 - 2; i <= i1; i++) {
      const { block, k } = blockOf(i, j);
      const name = block[k].replace('P+', '');
      const guest = GUESTS[name];
      const [x, y] = [offX + i * ACROSS, offY + j * DOWN];
      if (guest && seen(x + 0.4, y + 0.2, 1.5)) {
        const box = boxOf(i, j);
        pen.at(box?.x ?? x, box?.y ?? y, 1, (p) => guest(p, crewOf(i, j), box));
      }
      if (k === 1 && block[8] === 'dancer') {
        const [cx, cy] = [x + ACROSS * 0.5, y + DOWN * 0.45];
        if (!seen(cx, cy, 2)) continue;
        const at = (di: number, dj: number): Dot => {
          const target = boxOf(i + di, j + dj);
          if (!target) return [0, 0];
          const [sx, sy] = target.form.switches[0] ?? [0, 0];
          return [target.x + sx * target.size - cx, target.y + sy * target.size - cy];
        };
        pen.at(cx, cy, 1, (p) => drawDancer(p, crewOf(i, j), [at(-1, 1), at(2, 0), at(2, 1), at(-1, 0), at(0, 1)]));
      }
    }
    ctx.restore();
  },
};
