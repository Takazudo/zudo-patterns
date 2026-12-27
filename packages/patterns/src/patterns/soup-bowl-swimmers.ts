import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bowlSize', label: 'Bowl Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'soupKinds', label: 'Soup Kinds', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** Strong tones for clothes and things. With few hues they differ in brightness. */
const paintsOf = (tone: Tone): string[] => [tone(4, 0.5, 0.62), tone(44, 0.7, 0.86), tone(210, 0.42, 0.34), tone(158, 0.46, 0.5), tone(300, 0.44, 0.24), tone(20, 0.66, 0.74)];

const ACROSS = 3.0;
const DOWN = 2.62;
const RIMS = 10;

interface Kitchen {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  leaf: string;
  noodle: string;
  wood: string;
  paints: readonly string[];
}

/** The wide rim of a bowl from above, outside 1.32, inside 1.04 */
function rim(pen: Pen, { line, white }: Kitchen, design: number, base: string, mark: string, extra: string) {
  pen.ball(base, 0, 0, 1.32);
  const ring = (c: Ctx) => {
    c.arc(0, 0, 1.31, 0, TAU);
    c.arc(0, 0, 1.03, 0, TAU, true);
  };
  const mid = 1.18;
  pen.clip(ring, () => {
    const spokes = (n: number, draw: (a: number, i: number) => void) => {
      for (let i = 0; i < n; i++) draw((i / n) * TAU, i);
    };
    if (design === 0) spokes(24, (a, i) => { if (i % 2) pen.facet(mark, polar(1, a), polar(1.4, a), polar(1.4, a + TAU / 24), polar(1, a + TAU / 24)); });
    else if (design === 1) for (const [r, w, c] of [[1.24, 0.05, mark], [1.11, 0.05, extra]] as const) pen.stroke(c, w, (k) => k.arc(0, 0, r, 0, TAU));
    else if (design === 2) spokes(18, (a) => pen.disc(mark, ...polar(mid, a), 0.075));
    else if (design === 3) pen.line(mark, 0.07, ...Array.from({ length: 49 }, (_, i): Dot => polar(mid + (i % 2 ? 0.08 : -0.08), (i / 48) * TAU)));
    else if (design === 4) spokes(18, (a, i) => pen.facet(i % 2 ? mark : extra, polar(1.02, a - 0.14), polar(1.32, a), polar(1.02, a + 0.14)));
    else if (design === 5) spokes(28, (a, i) => {
      for (const [k, r] of [[0, 1.02], [1, 1.17]] as const) if ((i + k) % 2) pen.facet(mark, polar(r, a), polar(r + 0.15, a), polar(r + 0.15, a + TAU / 28), polar(r, a + TAU / 28));
    });
    else if (design === 6) spokes(12, (a) => {
      for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.055, k * 1.2566, ...polar(mid, a)), 0.045);
      pen.disc(extra, ...polar(mid, a), 0.035);
    });
    else if (design === 7) spokes(16, (a) => pen.stroke(mark, 0.055, (c) => c.arc(...polar(1.04, a), 0.17, 0, TAU)));
    else if (design === 8) spokes(20, (a, i) => pen.at(...polar(mid, a), 1, (p) => p.disc(i % 2 ? mark : extra, 0, 0, 0.1, 0.042), a + 0.8));
    else spokes(14, (a) => pen.facet(mark, polar(1.05, a), polar(mid, a - 0.12), polar(1.31, a), polar(mid, a + 0.12)));
  });
  pen.stroke(line, 0.02, (c) => c.arc(0, 0, 1.31, 0, TAU));
  pen.ball(lerpColor(white, base, 0.24), 0, 0, 1.03);
}

interface Bather {
  skin: string;
  hair: string;
  suit: string;
  cap: string;
}
const smile = (pen: Pen, on: string, { line, white }: Kitchen) => {
  const mark = distinct(on, [line, white], 80);
  for (const s of [-1, 1]) pen.disc(mark, s * 0.045, 0.0, 0.016, 0.022);
  pen.arc(mark, 0.018, 0, 0.03, 0.045, 0.3, Math.PI - 0.3);
};
/** Head from above and the front: a cap or hair, face to the bottom of the figure's own plane */
function headOf(pen: Pen, kitchen: Kitchen, b: Bather, plan: number) {
  const { white } = kitchen;
  pen.ball(b.skin, 0, 0, 0.13, 0.135);
  if (plan % 3 === 0) {
    pen.form(b.cap, (c) => {
      c.ellipse(0, -0.02, 0.135, 0.14, 0, Math.PI, TAU);
      c.closePath();
    });
    pen.line(white, 0.022, [-0.12, -0.035], [0.12, -0.035]);
  } else if (plan % 3 === 1) {
    pen.form(b.hair, (c) => {
      c.moveTo(-0.14, 0.02);
      c.bezierCurveTo(-0.17, -0.2, 0.17, -0.2, 0.14, 0.02);
      c.quadraticCurveTo(0.08, -0.06, 0, -0.06);
      c.quadraticCurveTo(-0.08, -0.06, -0.14, 0.02);
    });
    pen.ball(b.hair, 0, -0.17, 0.06);
  } else for (let i = 0; i < 7; i++) pen.ball(b.hair, ...polar(0.12, Math.PI * (0.98 + i * 0.173), 0, -0.02), 0.052, 0.052, 0, 0.014);
  smile(pen, b.skin, kitchen);
}
type Stunt = (pen: Pen, kitchen: Kitchen, b: Bather, plan: number) => void;
/** Swimmers about one long */
const crawl: Stunt = (pen, k, b, plan) => {
  // Seen from above, on the way up
  pen.limb(b.skin, [[-0.07, 0.24], [-0.09, 0.5]], [0.05, 0.035]);
  pen.limb(b.skin, [[0.07, 0.24], [0.12, 0.46]], [0.05, 0.035]);
  pen.limb(b.skin, [[-0.12, -0.14], [-0.24, -0.26], [-0.14, -0.46]], [0.045, 0.04, 0.035]);
  pen.limb(b.skin, [[0.12, -0.12], [0.26, 0.0], [0.24, 0.18]], [0.045, 0.04, 0.035]);
  pen.blob(b.skin, [[-0.13, -0.16], [0.13, -0.16], [0.11, 0.1], [0.12, 0.26], [-0.12, 0.26], [-0.11, 0.1]]);
  if (plan % 2) pen.blob(b.suit, [[-0.115, 0.08], [0.115, 0.08], [0.13, 0.28], [0, 0.22], [-0.13, 0.28]]);
  else {
    pen.blob(b.suit, [[-0.1, -0.08], [0.1, -0.08], [0.11, 0.1], [0.12, 0.27], [-0.12, 0.27], [-0.11, 0.1]]);
    pen.line(distinct(b.suit, [k.white, k.line], 80), 0.03, [-0.1, 0.06], [0.1, 0.06]);
  }
  pen.at(0, -0.25, 1, (p) => headOf(p, k, b, plan));
  for (const s of [-1, 1]) pen.arc(k.white, 0.025, s * 0.1, 0.56, 0.07, Math.PI * 1.1, Math.PI * 1.9);
};
const ringed: Stunt = (pen, k, b, plan) => {
  // In a slice of something with a hole
  const [outer, inner] = [[k.gold, k.white], [k.red, k.white], [k.leaf, k.white]][plan % 3];
  pen.ball(outer, 0, 0, 0.35);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    if (i % 2) pen.facet(inner, polar(0.17, a), polar(0.34, a), polar(0.345, a + 0.39), polar(0.34, a + 0.785), polar(0.17, a + 0.785));
  }
  pen.disc(deep(k.look, outer, 0.35), 0, 0, 0.16);
  for (const s of [-1, 1]) {
    pen.limb(b.skin, [[s * 0.06, 0.14], [s * 0.13, 0.44]], [0.055, 0.04]);
    pen.limb(b.skin, [[s * 0.1, -0.02], [s * 0.3, 0.02], [s * 0.38, -0.1]], [0.045, 0.04, 0.035]);
  }
  pen.ball(b.suit, 0, 0.05, 0.13, 0.12);
  pen.at(0, -0.12, 1, (p) => headOf(p, k, b, plan));
};
const eggFloat: Stunt = (pen, k, b, plan) => {
  // On a slice of egg
  pen.blob(lerpColor(k.white, k.gold, 0.06), [[0, -0.62], [0.36, -0.42], [0.46, 0.06], [0.3, 0.5], [0, 0.62], [-0.3, 0.5], [-0.46, 0.06], [-0.36, -0.42]]);
  pen.disc(k.gold, 0, 0.12, 0.28, 0.3);
  for (const s of [-1, 1]) {
    pen.limb(b.skin, [[s * 0.06, 0.22], [s * 0.1, 0.52]], [0.052, 0.036]);
    pen.limb(b.skin, [[s * 0.11, -0.1], [s * 0.26, -0.2], [s * 0.14, -0.36]], [0.042, 0.038, 0.035]);
  }
  pen.blob(b.skin, [[-0.13, -0.14], [0.13, -0.14], [0.14, 0.1], [0.11, 0.25], [-0.11, 0.25], [-0.14, 0.1]]);
  pen.blob(b.suit, [[-0.13, 0.1], [0.13, 0.1], [0.13, 0.29], [0, 0.24], [-0.13, 0.29]]);
  pen.at(0, -0.27, 1, (p) => {
    headOf(p, k, b, plan);
    for (const s of [-1, 1]) p.ball(k.line, s * 0.05, -0.002, 0.042, 0.035, 0, 0);
    p.line(k.line, 0.018, [-0.1, -0.01], [0.1, -0.01]);
  });
};
const dive: Stunt = (pen, k, b, plan) => {
  for (const s of [-1, 1]) {
    pen.limb(b.skin, [[s * 0.05, 0.2], [s * 0.05, 0.56]], [0.05, 0.03]);
    pen.limb(b.skin, [[s * 0.11, -0.12], [s * 0.12, -0.36], [s * 0.03, -0.56]], [0.045, 0.038, 0.034]);
  }
  pen.blob(b.skin, [[-0.12, -0.16], [0.12, -0.16], [0.1, 0.08], [0.1, 0.24], [-0.1, 0.24], [-0.1, 0.08]]);
  pen.blob(b.suit, [[-0.1, 0.02], [0.1, 0.02], [0.115, 0.25], [-0.115, 0.25]]);
  pen.at(0, -0.24, 1, (p) => headOf(p, k, b, plan));
};

/** What swims in the soup without a cap */
function garnish(pen: Pen, { leaf, red, gold, white, line, noodle }: Kitchen, kind: number) {
  if (kind === 0) for (const [x, y, t] of [[-0.09, 0, 0.3], [0.1, -0.06, -0.4], [0.04, 0.11, 1.2]]) {
    pen.stroke(leaf, 0.05, (c) => c.ellipse(x, y, 0.07, 0.05, t, 0, TAU));
  }
  else if (kind === 1) {
    pen.ball(red, 0, 0, 0.17);
    for (let i = 0; i < 5; i++) pen.disc(lerpColor(red, white, 0.45), ...polar(0.09, i * 1.2566), 0.045, 0.03, i * 1.2566);
  } else if (kind === 2) {
    pen.form(gold, (c) => {
      for (let i = 0; i < 12; i++) c.lineTo(...polar(i % 2 ? 0.12 : 0.18, i * 0.5236));
      c.closePath();
    });
    pen.stroke(lerpColor(gold, line, 0.25), 0.02, (c) => c.arc(0, 0, 0.06, 0, TAU));
  } else {
    pen.ball(white, 0, 0, 0.17);
    pen.stroke(lerpColor(red, white, 0.2), 0.035, (c) => {
      for (let i = 0; i <= 16; i++) c.lineTo(...polar(0.12 - i * 0.007, i * 0.55));
    });
  }
  if (kind === 1) pen.line(noodle, 0.02, [-0.02, -0.02], [0.02, 0.02]);
}

// scheme-mode: semantic — bg tints the tablecloth, foregrounds for rims, soups and bathers
export const soupBowlSwimmers: PatternGenerator = {
  name: 'soup-bowl-swimmers',
  displayName: 'Soup Bowl Swimmers',
  description:
    'The bowls are steaming and the pool is open. A noodle marks the lanes, a man floats on a slice of egg, somebody dives from the spoon, and one bowl is much too salty and therefore very empty.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bowlSize = getParam(options, paramDefs, 'bowlSize');
    const soupKinds = getParam(options, paramDefs, 'soupKinds');
    const swimmers = getParam(options, paramDefs, 'swimmers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.178 * bowlSize, 45);
    const [slideX, slideY, turnRim, turnSoup, turnPlay, turnColor] = rolls(forkRand(rand), 6);
    const rims = deckOf(rand, RIMS);
    const soupsOrder = deckOf(rand, 7);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.022);

    const line = lerpColor(ink, tone(20, 0.12, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const kitchen: Kitchen = { look, line, white, gold: tone(42, 0.72, 0.86), red: tone(4, 0.5, 0.48), leaf: tone(135, 0.5, 0.5), noodle: lerpColor(tone(46, 0.84, 0.92), white, 0.3), wood: tone(26, 0.48, 0.46), paints };
    const soups = [tone(10, 0.58, 0.6), tone(44, 0.76, 0.84), tone(110, 0.62, 0.66), tone(185, 0.64, 0.7), tone(24, 0.66, 0.74), tone(330, 0.62, 0.64), tone(34, 0.52, 0.5)];
    const cloth = night ? tone(212, 0.22, 0.16) : lerpColor(tone(208, 0.8, 0.84), bg, 0.4);
    const second = lerpColor(cloth, night ? white : tone(208, 0.6, 0.6), night ? 0.09 : 0.3);

    // A calm tablecloth with wide double stripes
    pen.flat(cloth, -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * DOWN];
    for (const i of repeats(offX, ACROSS / 2, hx, 0.4)) for (const [d, w] of [[-0.2, 0.26], [0.16, 0.08]]) pen.flat(second, offX + (i * ACROSS) / 2 + d, -hy, w, hy * 2);

    const spoon = (p: Pen, color: string) => {
      p.limb(color, [[0, 0.28], [0.02, 0.8], [0, 1.5]], [0.075, 0.05, 0.085]);
      p.ball(color, 0, 0, 0.25, 0.36);
      p.disc(light(look, color, 0.4), 0, 0.01, 0.17, 0.27);
    };

    const rows = repeats(offY, DOWN, hy, 1.7);
    for (const row of rows) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (const col of repeats(shift, ACROSS, hx, 1.9)) {
        const own = rolls(placeAt(row, col), 6);
        const [x, y] = [shift + col * ACROSS + (own[0] - 0.5) * 0.16, offY + row * DOWN + (own[1] - 0.5) * 0.12];
        const id = col + row * 3;
        const soup = soups[soupsOrder[wrap(id + Math.floor(turnSoup * 7), 7) % soupKinds]];
        const k = wrap(id * 2 + Math.floor(turnColor * 6), 6);
        const base = distinct(cloth, [distinct(soup, [paints[k], paints[wrap(k + 2, 6)], line], 70), white, line], 60);
        const mark = distinct(base, [white, kitchen.gold, line], 95);
        const extra = distinct(base, [paints[wrap(k + 1, 6)], kitchen.gold, white, line], 85);
        const design = rims[wrap(id + Math.floor(turnRim * RIMS), RIMS)];
        const play = wrap(id + Math.floor(turnPlay * 5), 5);
        const bather = (n: number): Bather => {
          const mine = rolls(placeAt(row, col, 10 + n), 6);
          const skin = distinct(soup, [look.skins[Math.floor(mine[0] * look.skins.length)], look.skins[0], line], 45);
          return { skin, hair: distinct(skin, [look.hairs[Math.floor(mine[1] * look.hairs.length)], line, white], 60), suit: distinct(skin, [paints[Math.floor(mine[2] * 6)], paints[2], white], 80), cap: distinct(skin, [paints[Math.floor(mine[3] * 6)], kitchen.red, white], 70) };
        };
        pen.disc(withAlpha(line, 0.2), x + 0.1, y + 0.13, 1.33);
        pen.at(x, y, 1, (p) => {
          rim(p, kitchen, design, base, mark, extra);
          const salty = play === 3 && wrap(row + col, 2) === 0;
          if (salty) {
            // Much too salty: white crusts, one sign of life, and it leaves
            p.ball(lerpColor(soup, white, 0.45), 0, 0, 0.82, 0.78);
            for (const [a, b, r] of [[-0.4, -0.3, 0.2], [0.35, -0.42, 0.14], [0.3, 0.36, 0.22], [-0.3, 0.42, 0.13], [0.02, -0.02, 0.1]]) for (let i = 0; i < 4; i++) p.at(a + Math.cos(i * 1.7) * r * 0.7, b + Math.sin(i * 1.7) * r * 0.6, 1, (q) => q.box(white, -r * 0.3, -r * 0.3, r * 0.6, r * 0.6, 0.012, 0.014), i + a * 5);
            p.at(-0.5, -0.02, 1, (q) => {
              q.box(paints[wrap(k + 3, 6)], -0.14, -0.24, 0.28, 0.4, 0.05);
              for (const v of [-0.12, -0.04, 0.04]) q.line(white, 0.03, [-0.08, v], [0.08, v]);
              for (const u of [-0.06, 0, 0.06]) q.disc(line, u, -0.2, 0.013);
            }, -0.4);
          } else {
            p.ball(soup, 0, 0, 0.98, 0.98, 0, 0.02);
            // A few rings on the soup
            const wave = lerpColor(soup, white, 0.5);
            for (const [r, a, b] of [[0.88, 0.3, 1.5], [0.88, 2.6, 4.0], [0.74, 4.4, 5.4]]) p.arc(wave, 0.03, 0, 0, r, a + own[2] * 6, b + own[2] * 6);
            const some = own[3] < swimmers;
            if (play === 0) {
              // Noodles as lanes: a race
              p.clip((c) => c.arc(0, 0, 0.97, 0, TAU), () => {
                for (const s of [-0.96, -0.32, 0.32, 0.96]) {
                  const lane = Array.from({ length: 13 }, (_, i): Dot => [s + (i % 2 ? 0.035 : -0.035), -1.1 + i * 0.185]);
                  p.curve(deep(look, kitchen.noodle, 0.35), 0.075, lane);
                  p.curve(kitchen.noodle, 0.05, lane);
                }
              });
              for (const [n, u, v] of [[0, -0.62, 0.1], [1, 0, -0.26], [2, 0.62, 0.24]]) if (n === 0 || rolls(placeAt(row, col, 40 + n), 1)[0] < swimmers) p.at(u, v, n === 1 ? 1.04 : 0.96, (q) => crawl(q, kitchen, bather(n), n + id + 60));
            } else if (play === 1) {
              // On the egg
              p.at(-0.12, 0.02, 1.12, (q) => eggFloat(q, kitchen, bather(0), wrap(id, 3)), -0.35);
              p.at(0.62, 0.36, 1, (q) => garnish(q, kitchen, 0));
              if (some) {
                p.at(0.6, -0.36, 0.86, (q) => crawl(q, kitchen, bather(1), id + 61), 0.7);
                p.at(-0.62, -0.42, 0.7, (q) => ringed(q, kitchen, bather(2), wrap(id + 1, 3)), -0.3);
              }
              p.at(-0.6, 0.6, 0.9, (q) => garnish(q, kitchen, 1));
            } else if (play === 2) {
              // From the spoon: a splash is about to happen
              p.at(-0.42, 0.26, 0.94, (q) => ringed(q, kitchen, bather(1), wrap(id, 3)), 0.3);
              if (some) p.at(0.34, 0.5, 0.9, (q) => crawl(q, kitchen, bather(2), id + 63), -0.5);
              p.at(-0.5, -0.46, 1, (q) => garnish(q, kitchen, 2));
              for (const r of [0.14, 0.24]) p.stroke(wave, 0.03, (c) => c.arc(0.02, -0.18, r, 0, TAU));
            } else if (play === 3) {
              // Rings of fruit
              for (const [n, u, v, t] of [[0, -0.42, -0.34, -0.2], [1, 0.46, -0.16, 0.25], [2, -0.1, 0.5, 0.05]]) if (n === 0 || rolls(placeAt(row, col, 40 + n), 1)[0] < swimmers) p.at(u, v, 1.02, (q) => ringed(q, kitchen, bather(n), n + wrap(id, 3)), t);
              p.at(0.56, 0.52, 0.8, (q) => garnish(q, kitchen, 3));
            } else {
              // The spoon is a bridge, the noodle a long curl
              const swirl = Array.from({ length: 26 }, (_, i) => polar(0.2 + i * 0.021, i * 0.42 + own[2] * 6, 0.1, 0.08));
              p.curve(deep(look, kitchen.noodle, 0.35), 0.075, swirl);
              p.curve(kitchen.noodle, 0.05, swirl);
              p.at(0.1, 0.08, 0.94, (q) => ringed(q, kitchen, bather(0), wrap(id, 3)));
              if (some) p.at(-0.64, 0.1, 0.88, (q) => crawl(q, kitchen, bather(1), id + 62), -0.2);
              p.at(0.62, -0.5, 0.9, (q) => garnish(q, kitchen, wrap(id, 4)));
            }
          }
          if (play === 2 && !salty) {
            p.at(0.62, -0.72, 1.0, (q) => {
              q.at(0.03, 0.05, 1, (r) => r.limb(withAlpha(line, 0.2), [[0, 0], [0, 1.4]], [0.2, 0.08], 0));
              spoon(q, kitchen.wood);
            }, Math.PI + 0.75);
            p.at(0.32, -0.42, 0.88, (q) => dive(q, kitchen, bather(0), wrap(id, 3)), -2.2);
          } else if (own[4] < 0.45) p.at(-0.94, 0.86, 0.84, (q) => spoon(q, own[4] < 0.2 ? kitchen.wood : lerpColor(white, tone(210, 0.6, 0.6), 0.3)), 0.9);
        });
        // Steam in place of a flag
        if (own[5] < 0.6 && see(x, y - 1.2, 1)) for (const s of [-1, 0, 1]) pen.curve(withAlpha(white, night ? 0.6 : 0.9), 0.05, [[x + s * 0.18, y - 0.95], [x + s * 0.18 + 0.07, y - 1.1], [x + s * 0.18 - 0.07, y - 1.28], [x + s * 0.18 + 0.04, y - 1.45]]);
      }
    }
    // Some wait on the cloth for a free bowl
    for (const row of rows) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (const col of repeats(shift + ACROSS / 2, ACROSS, hx, 0.6)) {
        const own = rolls(placeAt(row, col, 80), 4);
        const [x, y] = [shift + (col + 0.5) * ACROSS, offY + row * DOWN - 0.02];
        if (own[0] < 0.5) pen.at(x, y, 0.8, (p) => garnish(p, kitchen, Math.floor(own[1] * 4)), own[2] * 6);
      }
    }
    ctx.restore();
  },
};
