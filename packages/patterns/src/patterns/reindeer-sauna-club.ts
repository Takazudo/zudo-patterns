import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cabinSize', label: 'Cabin Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steam', label: 'Steam', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);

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
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Paints ─────────

/** Named tones. A palette with one colour gets steps between dark and light instead. */
interface Paints {
  red: string;
  orange: string;
  coral: string;
  gold: string;
  lime: string;
  green: string;
  teal: string;
  blue: string;
  plum: string;
  pink: string;
  brown: string;
  wood: string;
  cream: string;
  white: string;
  grey: string;
  line: string;
  /** Strong tones for clothes and paint, next to each other always different */
  gay: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, level));
  const white = single ? pale : lerpColor(pale, '#ffffff', 0.45);
  const [red, gold, blue, green, plum, coral, teal] = [tone(4, 0.5, 0.42), tone(44, 0.72, 0.82), tone(212, 0.4, 0.3), tone(140, 0.46, 0.55), tone(300, 0.42, 0.36), tone(18, 0.66, 0.7), tone(180, 0.56, 0.62)];
  return {
    red,
    orange: tone(22, 0.62, 0.66),
    coral,
    gold,
    lime: tone(80, 0.7, 0.78),
    green,
    teal,
    blue,
    plum,
    pink: tone(350, 0.72, 0.74),
    brown: tone(22, 0.34, 0.3),
    wood: tone(32, 0.56, 0.58),
    cream: single ? lerpColor(ink, pale, 0.92) : lerpColor(near(look, 42, 0.88), pale, 0.5),
    white,
    grey: lerpColor(ink, pale, 0.52),
    line: single ? ink : lerpColor(ink, near(look, 20, 0.2), 0.3),
    gay: [red, gold, blue, coral, green, white, plum, teal],
  };
}

/** Base, mark and second colour of the k-th cloth */
function clothTones({ gay, white, line }: Paints, k: number, shift: number): readonly [string, string, string] {
  const at = (i: number) => gay[wrap(i, gay.length)];
  const base = at(k + shift);
  const mark = distinct(base, [at(k * 3 + shift + 1), at(k + shift + 2), white, line], 100);
  return [base, mark, distinct(mark, [at(k * 5 + shift + 3), white, line], 90)];
}

// ── Animals ─────────

type Beast = 'dog' | 'fox' | 'hare' | 'bear' | 'mouse' | 'owl' | 'squirrel' | 'deer' | 'bird' | 'frog' | 'sheep' | 'goat' | 'pig' | 'cat' | 'otter';
type Feel = 'awake' | 'happy' | 'sleep' | 'open' | 'sad' | 'cross';

interface Fur {
  kind: Beast;
  fur: string;
  /** Muzzle, belly and cheeks */
  soft: string;
  /** Ears, marks, horns */
  dark: string;
}

/** The head of an animal from the front, radius one */
function beastHead(pen: Pen, { kind, fur, soft, dark }: Fur, feel: Feel, { pink, gold, line }: Paints) {
  const { look } = pen;
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'hare') both((s) => pen.at(s * 0.36, -0.7, 1, (p) => {
    p.ball(fur, 0, -0.7, 0.26, 0.85);
    p.disc(pink, 0, -0.64, 0.12, 0.6);
  }, s * 0.16));
  else if (kind === 'bear' || kind === 'otter') both((s) => {
    const r = kind === 'bear' ? 0.34 : 0.22;
    pen.ball(fur, s * 0.74, -0.68, r);
    pen.disc(dark, s * 0.74, -0.66, r * 0.55);
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.84, -0.72, 0.56);
    pen.disc(pink, s * 0.84, -0.7, 0.36);
  });
  else if (kind === 'fox' || kind === 'cat') both((s) => {
    pen.poly(fur, [[s * 0.18, -0.72], [s * 0.84, -1.44], [s * 1, -0.2]]);
    pen.facet(kind === 'fox' ? dark : pink, [s * 0.46, -0.84], [s * 0.78, -1.2], [s * 0.84, -0.6]);
  });
  else if (kind === 'squirrel') both((s) => {
    pen.blob(fur, [[s * 0.3, -0.7], [s * 0.62, -1.62], [s * 0.88, -0.5]]);
    pen.limb(dark, [[s * 0.6, -1.3], [s * 0.7, -1.68]], [0.09, 0.02], 0);
  });
  else if (kind === 'deer' || kind === 'goat' || kind === 'sheep') both((s) => {
    pen.at(s * 0.8, -0.34, 1, (p) => {
      p.ball(kind === 'sheep' ? dark : fur, s * 0.4, 0, 0.46, 0.2);
      p.disc(pink, s * 0.42, 0.02, 0.28, 0.09);
    }, s * (kind === 'deer' ? -0.35 : 0.25));
    if (kind === 'goat') pen.limb(dark, [[s * 0.3, -0.8], [s * 0.5, -1.4], [s * 0.86, -1.6]], [0.17, 0.12, 0.03]);
  });
  else if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.3], [s * 0.96, -0.3]]));
  else if (kind === 'pig') both((s) => pen.poly(dark, [[s * 0.3, -0.8], [s * 0.96, -1.1], [s * 0.86, -0.4]]));
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.52, -0.7, 0.36));
  else if (kind === 'bird') for (const [x, y] of [[-0.24, -1.4], [0.04, -1.5], [0.3, -1.36]]) pen.limb(dark, [[0, -0.8], [x, y]], [0.12, 0.05]);

  const narrow = kind === 'deer' || kind === 'goat';
  const skull: Dot[] = narrow
    ? [[0, -0.94], [0.66, -0.74], [0.76, -0.1], [0.56, 0.6], [0.44, 1.08], [0, 1.24], [-0.44, 1.08], [-0.56, 0.6], [-0.76, -0.1], [-0.66, -0.74]]
    : kind === 'fox' || kind === 'mouse'
      ? [[0, -0.86], [0.66, -0.74], [1.02, -0.14], [0.74, 0.46], [0.2, 0.96], [-0.2, 0.96], [-0.74, 0.46], [-1.02, -0.14], [-0.66, -0.74]]
      : kind === 'frog'
        ? [[0, -0.6], [0.8, -0.56], [1.16, 0.1], [0.8, 0.72], [0, 0.88], [-0.8, 0.72], [-1.16, 0.1], [-0.8, -0.56]]
        : [[0, -0.94], [0.66, -0.78], [1, -0.16], [0.94, 0.42], [0.58, 0.84], [0, 0.96], [-0.58, 0.84], [-0.94, 0.42], [-1, -0.16], [-0.66, -0.78]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  const face = kind === 'sheep' ? dark : fur;
  pen.form(face, trace);
  pen.clip(trace, () => {
    if (kind === 'fox') both((s) => pen.blob(soft, [[0, 0.3], [s * 0.5, 0.06], [s * 1.2, 0.2], [s * 0.6, 1.2], [0, 1.2]], 0));
    else if (kind === 'owl') both((s) => pen.disc(soft, s * 0.42, -0.06, 0.52, 0.56));
    else if (kind === 'bird') pen.disc(soft, 0, 0.8, 0.8, 0.6);
    else if (kind === 'frog') pen.disc(soft, 0, 0.9, 0.9, 0.44);
    else if (kind === 'dog') {
      pen.disc(dark, 0.5, -0.24, 0.44, 0.48);
      pen.disc(soft, 0, 0.5, 0.5, 0.5);
      pen.facet(soft, [-0.12, -1], [0.12, -1], [0.24, 0.4], [-0.24, 0.4]);
    } else if (kind === 'squirrel') both((s) => pen.disc(soft, s * 0.34, 0.46, 0.46, 0.38));
    else if (narrow) pen.disc(soft, 0, 0.96, 0.5, 0.42);
    else if (kind !== 'sheep' && kind !== 'pig') pen.disc(soft, 0, 0.44, 0.5, 0.42);
  });
  if (kind === 'sheep') for (const [x, y, r] of [[-0.6, -0.66, 0.34], [-0.22, -0.9, 0.38], [0.24, -0.9, 0.38], [0.62, -0.66, 0.34], [0, -0.62, 0.3]]) pen.ball(fur, x, y, r);
  if (kind === 'dog') both((s) => pen.limb(dark, [[s * 0.66, -0.74], [s * 1.12, -0.42], [s * 1.16, 0.3]], [0.18, 0.28, 0.2]));

  // Eyes
  const mark = distinct(face, [look.ink, look.pale], 90);
  const [ex, ey] = kind === 'frog' ? [0.52, -0.74] : narrow ? [0.4, -0.12] : [0.42, -0.1];
  both((s) => {
    const x = s * ex;
    if (kind === 'owl' && feel !== 'sleep' && feel !== 'happy') {
      pen.ball(gold, x, ey, 0.3, 0.3, 0, 0.06);
      pen.disc(look.ink, x, ey, 0.16);
      pen.disc(look.pale, x - 0.06, ey - 0.07, 0.06);
    } else if (feel === 'happy' || feel === 'sleep') pen.arc(kind === 'owl' ? distinct(soft, [look.ink, look.pale]) : mark, 0.12, x, ey + (feel === 'happy' ? 0.08 : -0.08), 0.19, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(mark, x, ey, 0.14, 0.18);
      pen.disc(face, x - 0.05, ey - 0.07, 0.05);
    }
    if (feel === 'sad' || feel === 'cross') pen.line(mark, 0.1, [s * (ex - 0.22), ey - (feel === 'sad' ? 0.42 : 0.24)], [s * (ex + 0.2), ey - (feel === 'sad' ? 0.26 : 0.42)]);
    if (kind !== 'owl' && kind !== 'sheep' && !narrow) pen.disc(lerpColor(face, pink, 0.6), s * 0.72, 0.28, 0.16, 0.11);
  });
  // Nose and mouth
  if (kind === 'owl' || kind === 'bird') {
    pen.poly(gold, [[-0.2, 0.08], [0, -0.04], [0.2, 0.08], [0, 0.48]]);
    if (feel === 'open') pen.poly(gold, [[-0.14, 0.5], [0.14, 0.5], [0, 0.72]]);
    return;
  }
  const low = narrow ? 0.86 : kind === 'fox' || kind === 'mouse' ? 0.62 : kind === 'frog' ? 0.1 : 0.3;
  const under = kind === 'sheep' || kind === 'pig' ? face : soft;
  const lip = distinct(under, [line, look.ink, look.pale], 90);
  if (kind === 'pig') {
    pen.ball(pink, 0, 0.3, 0.38, 0.28);
    both((s) => pen.disc(lip, s * 0.13, 0.3, 0.06, 0.09));
  } else if (kind !== 'frog') pen.disc(kind === 'hare' ? pink : lip, 0, low, kind === 'dog' || kind === 'bear' || kind === 'deer' ? 0.23 : 0.16, 0.13);
  const my = kind === 'frog' ? 0.3 : low + (kind === 'pig' ? 0.38 : 0.14);
  if (feel === 'open') {
    pen.disc(look.ink, 0, my + 0.16, 0.2, 0.2);
    pen.disc(pink, 0, my + 0.26, 0.12, 0.09);
  } else if (feel === 'sad' || feel === 'cross') pen.arc(lip, 0.08, 0, my + 0.28, 0.2, Math.PI * 1.15, Math.PI * 1.85);
  else if (kind === 'frog') pen.arc(mark, 0.09, 0, -0.16, 0.72, 0.18 * Math.PI, 0.82 * Math.PI);
  else pen.curve(lip, 0.08, [[-0.26, my + 0.08], [-0.13, my + 0.16], [0, my], [0.13, my + 0.16], [0.26, my + 0.08]]);
  if (kind === 'hare' || kind === 'squirrel' || kind === 'mouse') pen.box(look.pale, -0.1, my + 0.14, 0.2, 0.18, 0.04, 0.04);
  if (kind === 'goat') pen.limb(soft, [[0, 1.16], [0.04, 1.66]], [0.2, 0.03]);
  if (kind === 'cat' || kind === 'mouse' || kind === 'otter') both((s) => {
    for (const k of [-1, 1]) pen.line(lip, 0.035, [s * 0.46, 0.5 + k * 0.07], [s * 1.12, 0.46 + k * 0.17]);
  });
}

/** Fur colours for an animal, taken from the palette */
function furOfKind(look: Look, paints: Paints, kind: Beast, roll: number): Fur {
  const { orange, grey, brown, cream, white, green, blue, wood, pink, line, gold, red, teal } = paints;
  const k = Math.floor(roll * 3);
  const choose = (...list: string[]) => list[k % list.length];
  if (kind === 'fox') return { kind, fur: orange, soft: white, dark: line };
  if (kind === 'frog') return { kind, fur: choose(green, teal), soft: lerpColor(green, white, 0.6), dark: line };
  if (kind === 'sheep') return { kind, fur: white, soft: cream, dark: lerpColor(look.ink, look.pale, 0.24) };
  if (kind === 'pig') return { kind, fur: pink, soft: pink, dark: lerpColor(pink, line, 0.2) };
  if (kind === 'bird') return { kind, fur: choose(blue, red, gold), soft: cream, dark: choose(teal, orange, brown) };
  if (kind === 'owl') return { kind, fur: choose(brown, grey, wood), soft: cream, dark: line };
  if (kind === 'mouse') return { kind, fur: choose(lerpColor(grey, white, 0.2), wood), soft: white, dark: grey };
  if (kind === 'squirrel') return { kind, fur: choose(orange, lerpColor(orange, brown, 0.55), lerpColor(orange, red, 0.4)), soft: cream, dark: brown };
  if (kind === 'dog') return { kind, fur: choose(cream, wood, white), soft: white, dark: choose(brown, brown, line) };
  if (kind === 'hare') return { kind, fur: choose(cream, wood, lerpColor(grey, white, 0.4)), soft: white, dark: brown };
  if (kind === 'goat') return { kind, fur: choose(white, wood, cream), soft: cream, dark: brown };
  return { kind, fur: choose(wood, brown, lerpColor(brown, wood, 0.5)), soft: cream, dark: brown };
}

/** Antlers on a head with a radius of one: beams and tines */
const ANTLERS: readonly (readonly (readonly Dot[])[])[] = [
  [[[0.34, -0.8], [0.7, -1.4], [1.3, -1.9], [1.2, -2.7]], [[0.62, -1.28], [0.3, -1.9]], [[1.2, -1.8], [1.86, -1.96]], [[1.27, -2.2], [0.8, -2.6]]],
  [[[0.34, -0.8], [1, -1.2], [1.5, -1.7], [1.9, -2.5]], [[0.9, -1.12], [0.7, -1.9]], [[1.4, -1.58], [1.2, -2.4]], [[0.6, -0.98], [1.3, -0.86]]],
  [[[0.34, -0.8], [0.5, -1.6], [1, -2.2], [0.8, -2.9]], [[0.44, -1.3], [1.16, -1.5]], [[0.84, -2], [1.6, -2.3]], [[0.98, -2.3], [1.4, -2.9]]],
  [[[0.34, -0.8], [0.8, -1.5], [0.9, -2.2]], [[0.72, -1.4], [1.5, -1.6], [1.9, -2.2]], [[1.4, -1.58], [1.34, -2.3]], [[0.6, -1.2], [0.16, -1.7]]],
];

function towel(pen: Pen, x: number, y: number, [base, mark, second]: readonly [string, string, string], design: number) {
  pen.at(x, y, 1, (p) => {
    const cloth = (c: Ctx) => {
      c.moveTo(-0.38, -0.04);
      c.quadraticCurveTo(0, -0.18, 0.38, -0.04);
      c.lineTo(0.42, 1.24);
      c.quadraticCurveTo(0, 1.34, -0.42, 1.24);
      c.closePath();
    };
    p.form(base, cloth);
    p.clip(cloth, () => {
      if (design % 3 === 0) for (const v of [0.16, 0.5, 0.84]) p.flat(mark, -0.5, v, 1, 0.17);
      else if (design % 3 === 1) for (let i = 0; i < 6; i++) p.facet(i % 2 ? second : mark, [-0.42 + i * 0.17, 0.34], [-0.25 + i * 0.17, 0.62], [-0.42 + i * 0.17, 0.9], [-0.59 + i * 0.17, 0.62]);
      else for (const [u, v] of [[-0.2, 0.2], [0.2, 0.2], [0, 0.5], [-0.2, 0.8], [0.2, 0.8]]) p.disc(mark, u, v, 0.11);
      p.flat(second, -0.5, 1.06, 1, 0.09);
    });
  });
}

type Heat = 'calm' | 'chat' | 'hot' | 'tuesday' | 'snow';

interface Guest {
  fur: Fur;
  horn: string;
  antler: number;
  mood: Heat;
  cloth: readonly [string, string, string];
  design: number;
  towels: number;
}

/** Sits on y = 0; its head is at -0.62 */
function reindeer(pen: Pen, paints: Paints, { fur, horn, antler, mood, cloth, design, towels }: Guest) {
  const { red, white, line, cream } = paints;
  const hoof = lerpColor(line, fur.fur, 0.12);
  const head = (p: Pen) => {
    for (const s of [-1, 1]) for (const [k, beam] of ANTLERS[antler].entries()) {
      const points = beam.map(([x, y]): Dot => [x * s, y]);
      p.limb(horn, points, k ? [0.12, 0.08] : [0.17, 0.15, 0.13, 0.08]);
    }
    if (towels > 0) towel(p, ANTLERS[antler][0][2][0], ANTLERS[antler][0][2][1], cloth, design);
    if (towels > 1) towel(p, -ANTLERS[antler][0][1][0] - 0.1, ANTLERS[antler][0][1][1], [cloth[1], cloth[0], cloth[2]], design + 1);
    beastHead(p, fur, mood === 'calm' ? 'happy' : mood === 'tuesday' ? 'sleep' : mood === 'chat' ? 'awake' : 'open', paints);
    p.ball(mood === 'hot' || mood === 'snow' ? red : line, 0, 0.84, 0.26, 0.19, 0, 0.05);
    p.disc(white, -0.08, 0.78, 0.06);
    if (mood === 'hot' || mood === 'tuesday') for (const [x, y] of [[-0.94, 0.1], [0.98, -0.1]]) p.ball(lerpColor(white, paints.blue, 0.3), x, y, 0.11, 0.17, 0, 0.03);
    if (mood === 'tuesday') {
      // The night cap says how long already
      p.blob(cloth[0], [[-0.74, -0.5], [-0.5, -1.2], [0.5, -1.3], [1.3, -0.9], [1.5, -0.1], [1.1, -0.6], [0.72, -0.5], [0, -0.62]]);
      p.ball(white, 1.5, 0, 0.2);
    }
  };
  if (mood === 'snow') {
    // Up to the belly in snow, arms in the air
    for (const s of [-1, 1]) {
      pen.limb(fur.fur, [[s * 0.14, -0.3], [s * 0.36, -0.42], [s * 0.42, -0.7]], [0.06, 0.05, 0.045]);
      pen.ball(hoof, s * 0.42, -0.74, 0.055, 0.06);
    }
    pen.blob(fur.fur, [[-0.13, -0.42], [0.13, -0.42], [0.23, -0.1], [0.24, 0.2], [-0.24, 0.2], [-0.23, -0.1]]);
    pen.disc(fur.soft, 0, -0.08, 0.12, 0.2);
    pen.at(0, -0.6, 0.19, head, 0, false, 0.08);
    return;
  }
  for (const s of [-1, 1]) {
    pen.limb(fur.fur, [[s * 0.1, -0.06], [s * 0.17, 0.02], [s * 0.15, 0.3]], [0.085, 0.075, 0.05]);
    pen.box(hoof, s * 0.15 - 0.055, 0.29, 0.11, 0.075, 0.02);
  }
  const body: readonly Dot[] = [[-0.13, -0.44], [0.13, -0.44], [0.23, -0.2], [0.24, 0], [0, 0.05], [-0.24, 0], [-0.23, -0.2]];
  pen.blob(fur.fur, body);
  pen.disc(fur.soft, 0, -0.17, 0.12, 0.18);
  // A towel round the middle
  const wrapTrace = (c: Ctx) => {
    c.moveTo(-0.24, -0.13);
    c.quadraticCurveTo(0, -0.07, 0.24, -0.13);
    c.lineTo(0.27, 0.09);
    c.quadraticCurveTo(0, 0.17, -0.27, 0.09);
    c.closePath();
  };
  pen.form(cloth[0], wrapTrace);
  pen.clip(wrapTrace, () => {
    for (let i = 0; i < 7; i++) pen.facet(cloth[1], [-0.3 + i * 0.09, -0.04], [-0.255 + i * 0.09, 0.015], [-0.3 + i * 0.09, 0.07], [-0.345 + i * 0.09, 0.015]);
  });
  const hands: readonly Dot[] = mood === 'chat' ? [[-0.2, -0.12], [0.34, -0.4]] : mood === 'hot' ? [[-0.3, -0.34], [0.24, -0.08]] : [[-0.12, -0.12], [0.12, -0.12]];
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    pen.limb(fur.fur, [[s * 0.14, -0.36], [s * 0.25, (hand[1] - 0.36) / 2 + 0.05], hand], [0.055, 0.05, 0.042]);
    pen.ball(hoof, hand[0], hand[1], 0.05, 0.045);
  });
  if (mood === 'hot') pen.at(-0.3, -0.36, 1, (p) => {
    // A fan of birch twigs
    for (const t of [-0.6, -0.2, 0.2, 0.6]) p.at(0, 0, 1, (q) => {
      q.line(paints.wood, 0.018, [0, 0], [0, -0.3]);
      for (const y of [-0.14, -0.22, -0.3]) for (const s of [-1, 1]) q.disc(paints.green, s * 0.035, y, 0.04, 0.022, s * 0.6);
    }, t);
  }, -0.3);
  if (mood === 'tuesday') pen.poly(cream, [[-0.15, -0.14], [0, -0.09], [0.15, -0.14], [0.17, -0.27], [0, -0.22], [-0.17, -0.27]]);
  pen.at(0, -0.6, 0.19, head, mood === 'tuesday' ? 0.2 : 0, false, 0.08);
}

function northBorder(pen: Pen, x0: number, x1: number, y: number, high: number, [base, mark, second]: readonly [string, string, string], kind: number) {
  pen.flat(base, x0, y, x1 - x0, high);
  const s = high * 0.86;
  const n = Math.ceil((x1 - x0) / s);
  const m = y + high / 2;
  pen.clip((c) => c.rect(x0, y, x1 - x0, high), () => {
    for (let i = 0; i <= n; i++) {
      const x = x0 + (i + 0.5) * s;
      if (kind === 0) {
        pen.facet(mark, [x - s / 2, m], [x, m - high * 0.38], [x + s / 2, m], [x, m + high * 0.38]);
        pen.facet(second, [x - s / 5, m], [x, m - high * 0.15], [x + s / 5, m], [x, m + high * 0.15]);
      } else if (kind === 1) {
        pen.facet(mark, [x - s / 2, y + high * 0.86], [x, y + high * 0.2], [x + s / 2, y + high * 0.86]);
        pen.disc(second, x + s / 2, y + high * 0.28, high * 0.1);
      } else {
        for (const a of [0, 1, 2]) {
          const [dx, dy] = polar(high * 0.36, (a * Math.PI) / 3 + 0.52);
          pen.line(mark, high * 0.12, [x - dx, m - dy], [x + dx, m + dy]);
        }
        pen.disc(second, x + s / 2, m, high * 0.09);
      }
    }
    for (const v of [y + high * 0.05, y + high * 0.95]) pen.line(second, high * 0.08, [x0, v], [x1, v]);
  });
}

function steamCurl(pen: Pen, color: string, size: number, mirror: boolean, x: number, y: number) {
  pen.at(x, y, size, (p) => p.limb(color, [[-0.5, 0.62], [-0.1, 0.44], [0.3, 0.2], [0.42, -0.18], [0.16, -0.46], [-0.16, -0.32], [-0.16, -0.06], [0.06, 0.02], [0.14, -0.14]], [0.02, 0.09, 0.12, 0.12, 0.11, 0.09, 0.07, 0.05, 0.03], 0), 0, mirror);
}

const DOWN = 2.62;
const [CABIN, YARD] = [2.96, 1.1];

// scheme-mode: semantic — bg tints snow and evening, warm tones for the cabins, foregrounds for towels and borders
export const reindeerSaunaClub: PatternGenerator = {
  name: 'reindeer-sauna-club',
  displayName: 'Reindeer Sauna Club',
  description:
    'On Thursdays the reindeer meet in the sauna and use their antlers as towel rails. One has been in since Tuesday, a hare throws the water on the stones, and outside a brave one tries the snow and regrets it loudly.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cabinSize = getParam(options, paramDefs, 'cabinSize');
    const steam = getParam(options, paramDefs, 'steam');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, gold, green, blue, teal, white, line, wood, brown, grey, cream, orange } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 80) * cabinSize;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const houseAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const sky = single ? by(night ? 0.16 : 0.72) : night ? lerpColor(bg, near(look, 220, 0.4), 0.3) : lerpColor(toned(look, blue, 0.62), bg, 0.3);
    const snow = single ? by(night ? 0.72 : 1) : lerpColor(white, blue, night ? 0.22 : 0.04);
    const shade = lerpColor(snow, single ? ink : blue, 0.24);
    const plank = single ? by(0.5) : lerpColor(near(look, 30, 0.62), near(look, 20, 0.5), 0.35);
    const log = single ? by(0.2) : toned(look, brown, 0.26);
    const mist = lerpColor(plank, white, 0.72);
    const spruce = single ? by(night ? 0.34 : 0.44) : toned(look, green, 0.34);
    const horn = lerpColor(cream, wood, 0.22);
    const furs = (roll: number): Fur => {
      const k = Math.floor(roll * 4);
      const tone = [toned(look, brown, 0.34), toned(look, brown, 0.46), lerpColor(brown, grey, 0.6), lerpColor(grey, cream, 0.4)][k];
      return { kind: 'deer', fur: single ? by([0.32, 0.42, 0.26, 0.66][k]) : tone, soft: lerpColor(tone, cream, 0.72), dark: line };
    };
    const span = CABIN + YARD;
    const [offX, offY] = [(slideX - 0.5) * span, (slideY - 0.5) * DOWN];

    for (let row = Math.floor((-halfY - offY) / DOWN); row * DOWN + offY - DOWN - 0.3 < halfY; row++) {
      const ground = row * DOWN + offY;
      pen.flat(sky, -halfX - 0.1, ground - DOWN, halfX * 2 + 0.2, DOWN + 0.02);
      const shift = offX + wrap(row, 2) * span * 0.52;
      const from = Math.floor((-halfX - shift) / span) - 1;
      const until = Math.ceil((halfX - shift) / span);
      // Hills and spruces behind
      pen.form(lerpColor(sky, snow, 0.5), (c) => {
        c.moveTo(-halfX - 0.1, ground);
        for (let i = 0; i <= 40; i++) {
          const x = -halfX - 0.1 + (i / 40) * (halfX * 2 + 0.2);
          c.lineTo(x, ground - 0.75 - Math.sin((x - shift) * 1.7 + row) * 0.16);
        }
        c.lineTo(halfX + 0.1, ground);
        c.closePath();
      }, 0);
      for (let col = from; col <= until; col++) {
        const left = shift + col * span;
        const own = rolls(houseAt(row, col), 9);
        for (const [k, dx, size] of [[0, 0.24, 1.25], [1, 0.62, 1], [2, 1.02, 1.4]] as const) pen.at(left + CABIN + dx, ground - 0.42, size * (0.9 + own[k] * 0.2), (p) => {
          p.limb(log, [[0, 0.1], [0, -0.1]], [0.045, 0.04]);
          for (const [y, w] of [[-0.08, 0.34], [-0.34, 0.27], [-0.58, 0.19]]) {
            p.poly(spruce, [[-w, y], [0, y - 0.42], [w, y]]);
            p.facet(snow, [-w * 0.42, y - 0.24], [0, y - 0.42], [w * 0.42, y - 0.24], [w * 0.16, y - 0.2], [0, y - 0.27], [-w * 0.2, y - 0.19]);
          }
        });
      }
      // Snow on the ground
      pen.form(snow, (c) => {
        c.moveTo(-halfX - 0.1, ground + 0.02);
        for (let i = 0; i <= 50; i++) {
          const x = -halfX - 0.1 + (i / 50) * (halfX * 2 + 0.2);
          c.lineTo(x, ground - 0.42 + Math.sin((x - shift) * 3.1 + row * 2) * 0.05);
        }
        c.lineTo(halfX + 0.1, ground + 0.02);
        c.closePath();
      }, 0);

      for (let col = from; col <= until; col++) {
        const left = shift + col * span;
        if (left > halfX + 0.3 || left + span + 0.3 < -halfX) continue;
        const own = rolls(houseAt(row, col), 9);
        const serial = col * 5 + row * 7 + Math.floor(first * 40);
        const makeGuest = (k: number, mood: Heat): Guest => {
          const mine = rolls(guestAt(row, col, k), 5);
          const cloth = clothTones(paints, serial + k * 3, Math.floor(first * 8));
          return { fur: furs(mine[1]), horn, antler: Math.floor(mine[2] * 4), mood, cloth, design: serial + k, towels: mine[3] < 0.55 ? 1 : mine[3] < 0.8 ? 2 : 0 };
        };

        // ── The cabin ─────────
        pen.at(left, ground, 1, (p) => {
          const [w, floor, eave] = [CABIN, -0.16, -1.9];
          p.box(log, -0.1, eave, w + 0.2, floor - eave + 0.1);
          p.flat(plank, 0, eave, w, floor - eave);
          for (let i = 1; i < 11; i++) p.line(lerpColor(plank, line, 0.24), 0.012, [0, eave + i * 0.17], [w, eave + i * 0.17]);
          for (let i = 0; i < 14; i++) p.line(lerpColor(plank, line, 0.24), 0.012, [wrap(i * 0.77 + 0.3, w), eave + (i % 10) * 0.17], [wrap(i * 0.77 + 0.3, w), eave + (i % 10) * 0.17 + 0.17]);
          const cloth = [[red, white, gold], [blue, white, red], [green, cream, gold], [teal, white, line]][wrap(serial, 4)] as [string, string, string];
          // Log ends at the corners
          for (const x of [-0.1, w + 0.1]) for (let i = 0; i < 7; i++) {
            p.ball(lerpColor(log, wood, 0.4), x, eave + 0.24 + i * 0.25, 0.1);
            p.arc(log, 0.014, x, eave + 0.24 + i * 0.25, 0.05, 0, TAU);
          }
          // Two benches, five places
          const [high, low] = [-0.78, -0.42];
          const bench = (y: number, x0: number, x1: number) => {
            p.box(lerpColor(plank, white, 0.32), x0, y, x1 - x0, 0.07, 0.015);
            p.flat(lerpColor(plank, line, 0.34), x0, y + 0.07, x1 - x0, 0.24);
            for (let i = 0; i * 0.2 < x1 - x0; i++) p.line(lerpColor(plank, line, 0.55), 0.012, [x0 + i * 0.2, y + 0.08], [x0 + i * 0.2, y + 0.3]);
          };
          // A lamp and birch bundles on the wall
          p.disc(lerpColor(plank, gold, 0.5), w * 0.6, eave + 0.5, 0.34);
          // Steam: large, flat, slow
          const many = Math.round(1 + steam * 5);
          for (let i = 0; i < many; i++) {
            const [u, v, z] = rolls(houseAt(row, col, 40 + i), 3);
            steamCurl(p, withAlpha(mist, 0.85), (0.3 + z * 0.14) * (0.7 + steam * 0.55), v < 0.5, 0.95 + ((i + u * 0.6) / many) * (w - 1.1), -1.3 - v * 0.16);
          }
          bench(high, 0.92, w);
          const places: readonly (readonly [number, number, number])[] = [[1.18, high, 0], [1.7, high, 1], [2.2, high, 2], [2.7, high, 6]];
          const tuesday = wrap(serial, 3);
          for (const [x, y, k] of places) {
            const mine = rolls(guestAt(row, col, k), 5);
            if (k !== tuesday && mine[0] > guests) continue;
            p.at(x, y, 0.76, (q) => reindeer(q, paints, makeGuest(k, k === tuesday ? 'tuesday' : (['calm', 'chat', 'hot'] as const)[wrap(serial + k, 3)])), 0, mine[4] < 0.5, 0.016);
          }
          bench(low, 0.8, w);
          // A bucket on the floor and the hare with its ladle
          for (const [x, k] of [[1.46, 3], [1.96, 4], [2.46, 5]] as const) {
            const mine = rolls(guestAt(row, col, k), 5);
            if (mine[0] > guests || k === 3 + wrap(serial, 4)) continue;
            p.at(x, low, 0.8, (q) => reindeer(q, paints, makeGuest(k, (['chat', 'calm', 'hot', 'calm'] as const)[wrap(serial + k, 4)])), 0, mine[4] < 0.5, 0.016);
          }
          northBorder(p, 0, w, eave, 0.2, cloth, wrap(serial, 3));
          // The stove with its hot stones
          p.box(lerpColor(line, grey, 0.2), 0.08, -0.72, 0.6, 0.56, 0.04);
          p.box(gold, 0.24, -0.5, 0.36, 0.24, 0.04);
          p.blob(orange, [[0.28, -0.28], [0.32, -0.42], [0.38, -0.36], [0.44, -0.47], [0.5, -0.36], [0.56, -0.3], [0.42, -0.265]], 0.006);
          p.line(line, 0.02, [0.42, -0.5], [0.42, -0.26]);
          p.box(lerpColor(line, grey, 0.3), 0.2, eave + 0.2, 0.14, 0.98);
          for (const [x, y, r] of [[0.2, -0.76, 0.1], [0.36, -0.78, 0.12], [0.54, -0.77, 0.11], [0.66, -0.75, 0.08], [0.28, -0.88, 0.09], [0.45, -0.89, 0.1]]) p.ball(lerpColor(grey, line, x > 0.4 ? 0.2 : 0.05), x, y, r, r * 0.8);
          // Water flies in an arc
          const water = lerpColor(white, blue, 0.35);
          for (const [x, y, r] of [[0.78, -1.12, 0.04], [0.68, -1.14, 0.032], [0.6, -1.08, 0.045], [0.52, -1, 0.034]]) p.ball(water, x, y, r, r * 1.2, 0.6, 0.007);
          p.at(0.96, floor, 0.88, (q) => {
            const hare = furOfKind(look, paints, 'hare', own[3]);
            for (const s of [-1, 1]) q.ball(hare.fur, s * 0.07, -0.02, 0.08, 0.04);
            q.blob(hare.fur, [[-0.09, -0.42], [0.09, -0.42], [0.15, -0.2], [0.12, -0.02], [-0.12, -0.02], [-0.15, -0.2]]);
            q.poly(cloth[0], [[-0.15, -0.22], [0.15, -0.22], [0.17, -0.04], [-0.17, -0.04]]);
            q.line(cloth[2], 0.026, [-0.15, -0.12], [0.15, -0.12]);
            q.at(0, -0.54, 0.145, (h) => beastHead(h, hare, 'happy', paints), -0.1, false, 0.1);
            q.line(wood, 0.035, [-0.08, -0.62], [-0.2, -0.92]);
            q.form(wood, (c) => {
              c.arc(-0.22, -0.96, 0.075, 0.5, Math.PI + 0.5);
              c.closePath();
            });
            q.limb(hare.fur, [[-0.09, -0.36], [-0.2, -0.42], [-0.12, -0.7]], [0.04, 0.036, 0.04]);
            q.limb(hare.fur, [[0.09, -0.36], [0.2, -0.28], [0.18, -0.16]], [0.04, 0.036, 0.04]);
            q.box(wood, 0.1, -0.2, 0.22, 0.2, 0.02);
            q.line(line, 0.02, [0.1, -0.13], [0.32, -0.13]);
            q.disc(water, 0.21, -0.2, 0.1, 0.025);
          }, 0, false, 0.013);
          for (const x of [0.86, w - 0.16]) p.at(x, eave + 0.24, 1, (q) => {
            q.line(line, 0.016, [0, -0.05], [0, 0.08]);
            for (const [bx, a] of [[-0.05, -0.2], [0, 0], [0.05, 0.2]]) q.ball(spruce, bx, 0.24, 0.05, 0.17, -a, 0.01);
            q.flat(red, -0.045, 0.06, 0.09, 0.05);
          });
          // The first cloud rises from the stones, before everybody
          steamCurl(p, withAlpha(mist, 0.9), 0.4 + steam * 0.3, false, 0.42, -1.2);
          p.box(log, -0.1, floor, w + 0.2, 0.12);
          // The roof under its snow
          p.poly(log, [[-0.3, eave + 0.04], [w / 2, eave - 0.36], [w + 0.3, eave + 0.04], [w + 0.3, eave - 0.05], [w / 2, eave - 0.46], [-0.3, eave - 0.05]]);
          p.poly(cloth[0], [[0.34, eave - 0.02], [w / 2, eave - 0.33], [w - 0.34, eave - 0.02]]);
          p.disc(cloth[2], w / 2, eave - 0.14, 0.09);
          for (const s of [-1, 1]) p.facet(cloth[1], [w / 2 + s * 0.14, eave - 0.05], [w / 2 + s * 0.3, eave - 0.2], [w / 2 + s * 0.62, eave - 0.05]);
          p.form(snow, (c) => {
            c.moveTo(-0.36, eave - 0.02);
            c.quadraticCurveTo(-0.42, eave - 0.16, -0.26, eave - 0.2);
            c.lineTo(w / 2 - 0.12, eave - 0.62);
            c.quadraticCurveTo(w / 2, eave - 0.67, w / 2 + 0.12, eave - 0.62);
            c.lineTo(w + 0.26, eave - 0.2);
            c.quadraticCurveTo(w + 0.42, eave - 0.16, w + 0.36, eave - 0.02);
            c.lineTo(w / 2 + 0.06, eave - 0.42);
            c.lineTo(w / 2 - 0.06, eave - 0.42);
            c.closePath();
          });
          for (const x of [-0.3, -0.2, w + 0.2, w + 0.3]) p.poly(snow, [[x - 0.035, eave - 0.04], [x + 0.035, eave - 0.04], [x, eave + 0.12 + wrap(x * 31, 1) * 0.08]], 0.007);
          p.at(0.27, eave - 0.36, 1, (q) => {
            q.box(lerpColor(line, grey, 0.3), -0.07, -0.16, 0.14, 0.32);
            q.box(snow, -0.09, -0.22, 0.18, 0.07, 0.03);
          });
        });

        // ── The brave one outside ─────────
        const yard = left + CABIN + YARD / 2;
        pen.at(yard, ground - 0.2, 1, (p) => {
          if (own[4] <= guests) {
            const bold = makeGuest(8, 'snow');
            p.at(0, 0, 1, (q) => reindeer(q, paints, { ...bold, towels: 0 }), (own[5] - 0.5) * 0.24, false, 0.014);
            // It says so
            const shout = distinct(sky, [red, gold, line], 90);
            for (const [a, r] of [[-0.5, 0.56], [-0.2, 0.6], [Math.PI + 0.5, 0.56], [Math.PI + 0.2, 0.6]]) p.line(shout, 0.028, polar(r, a, 0, -0.52), polar(r + 0.12, a, 0, -0.52));
          }
          p.blob(snow, [[-0.5, 0.2], [-0.46, 0.02], [-0.24, 0.04], [-0.08, -0.04], [0.1, 0.02], [0.3, -0.02], [0.5, 0.06], [0.52, 0.2]], 0.01);
          for (const [x, y] of [[-0.36, 0.1], [0.3, 0.08]]) p.curve(shade, 0.018, [[x - 0.08, y], [x, y + 0.025], [x + 0.09, y]]);
        });
      }
      // Snow in front, with the way that somebody ran
      const print = shade;
      for (let i = Math.floor((-halfX - shift) / 0.24); i * 0.24 + shift < halfX + 0.2; i++) pen.disc(print, i * 0.24 + shift, ground - 0.045 + (wrap(i, 2) ? 0.022 : -0.022), 0.034, 0.018, 0.2);
      // Large flakes
      for (let i = Math.floor((-halfX - shift) / 0.5); i * 0.5 + shift < halfX + 0.3; i++) {
        const [u, v, r] = rolls(houseAt(row, i, 90), 3);
        pen.disc(snow, i * 0.5 + shift + u * 0.4, ground - DOWN + v * 0.6, 0.018 + r * 0.018);
      }
    }
    ctx.restore();
  },
};
