import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bowlDesigns', label: 'Bowl Designs', min: 1, max: 9, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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

type Area = readonly [number, number, number, number];
const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;
type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

/** One bay of the house: height of a room and width between two posts */
const ROOM = 2.12;
const BAY = 1.52;
const WALL = 1.18;

interface House {
  look: Look;
  line: string;
  white: string;
  paper: string;
  wood: string;
  red: string;
  gold: string;
  pine: string;
  tea: string;
  mats: readonly [string, string];
  gowns: readonly string[];
  furs: readonly string[];
}
type Mien = 'calm' | 'sleep' | 'laugh' | 'open' | 'stern';
interface Guest {
  fur: string;
  gown: string;
  mark: string;
  cloth: Cloth;
  bowl: number;
}

function bearHead(pen: Pen, { look, line, white }: House, fur: string, mien: Mien, way = 0) {
  const muzzle = lerpColor(fur, white, 0.62);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.2, -0.19, 0.1);
    pen.disc(muzzle, s * 0.2, -0.18, 0.052);
  }
  pen.ball(fur, 0, 0, 0.28, 0.24);
  pen.ball(muzzle, way * 0.07, 0.09, 0.14, 0.1, 0, 0.012);
  pen.disc(line, way * 0.09, 0.035, 0.055, 0.038);
  const mark = distinct(fur, [line, look.pale], 90);
  for (const s of [-1, 1]) {
    const x = s * 0.125 + way * 0.04;
    if (mien === 'sleep') pen.arc(mark, 0.026, x, -0.055, 0.042, 0.15, Math.PI - 0.15);
    else if (mien === 'laugh') pen.arc(mark, 0.026, x, -0.02, 0.042, Math.PI + 0.15, TAU - 0.15);
    else pen.disc(mark, x, -0.04, 0.03, 0.036);
    if (mien === 'stern') pen.line(mark, 0.026, [x + s * 0.05, -0.13], [x - s * 0.035, -0.095]);
  }
  const mx = way * 0.08;
  if (mien === 'open') pen.disc(line, mx, 0.135, 0.036, 0.04);
  else if (mien === 'laugh') pen.form(line, (c) => {
    c.moveTo(mx - 0.075, 0.09);
    c.quadraticCurveTo(mx, 0.12, mx + 0.075, 0.09);
    c.quadraticCurveTo(mx, 0.24, mx - 0.075, 0.09);
  }, 0);
  else pen.arc(line, 0.02, mx, mien === 'stern' ? 0.17 : 0.085, 0.045, mien === 'stern' ? Math.PI + 0.4 : 0.3, mien === 'stern' ? TAU - 0.4 : Math.PI - 0.3);
}

const GLAZES = 9;
/** A tea bowl half a unit wide on its foot at (0, 0). `bitten` takes a piece out of the rim. */
function teaBowl(pen: Pen, { line, white, red, gold, pine, tea, gowns }: House, glaze: number, bitten = false) {
  const base = [lerpColor(line, white, 0.12), white, red, lerpColor(pine, line, 0.2), gold, lerpColor(gowns[0], line, 0.15), lerpColor(gold, white, 0.7), gowns[2], lerpColor(line, gold, 0.3)][glaze];
  const mark = distinct(base, [[gold, gowns[0], gold, white, line, white, red, white, red][glaze], white, line], 95);
  const shape = (c: Ctx) => {
    c.moveTo(-0.27, -0.34);
    if (bitten) {
      c.lineTo(0.02, -0.34);
      c.quadraticCurveTo(0.03, -0.25, 0.1, -0.24);
      c.quadraticCurveTo(0.12, -0.13, 0.2, -0.15);
      c.quadraticCurveTo(0.21, -0.09, 0.24, -0.1);
    } else c.lineTo(0.27, -0.34);
    c.bezierCurveTo(0.27, -0.1, 0.18, -0.04, 0, -0.04);
    c.bezierCurveTo(-0.18, -0.04, -0.27, -0.1, -0.27, -0.34);
    c.closePath();
  };
  pen.box(base, -0.1, -0.06, 0.2, 0.06, 0.015);
  pen.form(base, shape);
  pen.clip(shape, () => {
    if (glaze === 0) for (const [x, y] of [[-0.17, -0.24], [0.02, -0.17], [0.16, -0.27], [-0.05, -0.29], [-0.1, -0.1]]) pen.disc(mark, x, y, 0.024);
    else if (glaze === 1) for (const y of [-0.25, -0.17]) pen.line(mark, 0.03, ...Array.from({ length: 13 }, (_, i): Dot => [-0.3 + i * 0.05, y + (i % 2 ? 0.025 : -0.025)]));
    else if (glaze === 2) for (const x of [-0.18, 0, 0.18]) pen.arc(mark, 0.026, x, -0.09, 0.1, Math.PI, TAU);
    else if (glaze === 3) for (let i = -3; i <= 3; i++) pen.facet(mark, [i * 0.09 - 0.035, -0.36], [i * 0.09 + 0.035, -0.36], [i * 0.07, -0.16 - (i % 2 ? 0.05 : 0)]);
    else if (glaze === 4) pen.flat(mark, -0.3, -0.24, 0.6, 0.07);
    else if (glaze === 5) for (const x of [-0.16, 0.0, 0.16]) for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.036, k * 1.257, x, -0.2), 0.024);
    else if (glaze === 6) pen.disc(mark, 0, -0.2, 0.085);
    else if (glaze === 7) for (let i = -4; i <= 4; i++) pen.line(mark, 0.024, [i * 0.07, -0.36], [i * 0.05, 0]);
    else for (let j = 0; j < 4; j++) for (let i = -3; i < 4; i++) if ((i + j) % 2) pen.flat(mark, i * 0.08, -0.34 + j * 0.08, 0.08, 0.08);
  });
  if (!bitten) {
    pen.ball(lerpColor(base, line, 0.25), 0, -0.34, 0.27, 0.05);
    pen.disc(tea, 0, -0.335, 0.215, 0.032);
  }
}

/** A bear on its knees, seen from the front, about 1.15 tall on the mat at (0, 0) */
function kneeling(pen: Pen, house: House, guest: Guest, hands: readonly [Dot, Dot], mien: Mien, way = 0, held?: (pen: Pen) => void, nod = 0) {
  const { look, line, white, red } = house;
  const { fur, gown, mark, cloth } = guest;
  const extra = distinct(gown, [red, white, line], 90);
  const colors = [gown, mark, extra] as const;
  const body = (c: Ctx) => {
    c.moveTo(-0.13, -0.68);
    c.bezierCurveTo(-0.34, -0.62, -0.32, -0.34, -0.42, -0.12);
    c.bezierCurveTo(-0.46, 0.0, -0.36, 0.02, -0.24, 0.02);
    c.lineTo(0.24, 0.02);
    c.bezierCurveTo(0.36, 0.02, 0.46, 0.0, 0.42, -0.12);
    c.bezierCurveTo(0.32, -0.34, 0.34, -0.62, 0.13, -0.68);
    c.closePath();
  };
  clothForm(pen, body, cloth, colors, [-0.48, -0.7, 0.48, 0.04], 0.17);
  pen.clip(body, () => {
    // Knees, collar and belt
    pen.stroke(deep(look, gown, 0.45), 0.02, (c) => {
      c.moveTo(0, 0.04);
      c.quadraticCurveTo(-0.03, -0.12, -0.2, -0.2);
      c.moveTo(0, 0.04);
      c.quadraticCurveTo(0.03, -0.12, 0.2, -0.2);
    });
    pen.facet(white, [-0.12, -0.72], [0.12, -0.72], [0, -0.46]);
    pen.facet(fur, [-0.07, -0.72], [0.07, -0.72], [0, -0.54]);
    pen.flat(extra, -0.4, -0.42, 0.8, 0.12);
    pen.flat(deep(look, extra, 0.3), -0.4, -0.37, 0.8, 0.02);
  });
  for (const s of [-1, 1]) pen.line(extra, 0.05, [s * 0.12, -0.68], [0, -0.44]);
  held?.(pen);
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.2, -0.56];
    const joint: Dot = [mix(from[0], hand[0], 0.35) + s * 0.13, mix(from[1], hand[1], 0.5) + 0.08];
    pen.limb(fur, [between(joint, hand, 0.35), hand], [0.05, 0.062]);
    const cuff = between(joint, hand, 0.55);
    const sleeve = (c: Ctx) => {
      c.moveTo(from[0] - s * 0.07, from[1] - 0.02);
      c.quadraticCurveTo(joint[0] + s * 0.04, joint[1] - 0.16, cuff[0], cuff[1] - 0.08);
      c.lineTo(cuff[0] + s * 0.05, cuff[1] + 0.17);
      c.quadraticCurveTo(joint[0] + s * 0.06, joint[1] + 0.2, from[0] - s * 0.02, from[1] + 0.16);
      c.closePath();
    };
    clothForm(pen, sleeve, cloth, colors, [Math.min(from[0], cuff[0], joint[0]) - 0.2, Math.min(from[1], cuff[1]) - 0.2, Math.max(from[0], cuff[0], joint[0]) + 0.2, Math.max(from[1], cuff[1]) + 0.35], 0.17);
  });
  pen.at(0, -0.87, 1, (p) => bearHead(p, house, fur, mien, way), nod);
}

type Act = (pen: Pen, house: House, guest: Guest) => void;
/** Two short arrows around a bowl: it is turned twice */
function turns(pen: Pen, color: string, x: number, y: number) {
  for (const s of [-1, 1]) {
    pen.stroke(color, 0.032, (c) => c.ellipse(x, y, 0.38, 0.13, 0, s > 0 ? -0.2 : Math.PI - 0.2, s > 0 ? 1.0 : Math.PI + 1.0));
    const [ex, ey] = [x + 0.38 * Math.cos(s > 0 ? 1.0 : Math.PI + 1.0), y + 0.13 * Math.sin(s > 0 ? 1.0 : Math.PI + 1.0)];
    pen.facet(color, [ex + s * 0.07, ey - 0.07], [ex + s * 0.05, ey + 0.07], [ex - s * 0.1, ey + s * 0.02]);
  }
}
const ACTS: readonly Act[] = [
  // The bowl is turned twice ...
  (pen, house, guest) => kneeling(pen, house, guest, [[-0.24, -0.34], [0.24, -0.34]], 'calm', 0, (p) => {
    p.at(0, -0.17, 1.08, (q) => teaBowl(q, house, guest.bowl));
    turns(p, house.red, 0, -0.36);
  }),
  // ... and then eaten
  (pen, house, guest) => {
    kneeling(pen, house, guest, [[-0.25, -0.4], [0.24, -0.42]], 'laugh', 0, (p) => p.at(0, -0.24, 1.08, (q) => teaBowl(q, house, guest.bowl, true), 0.08));
    const bit = house.gowns[guest.bowl % 5];
    for (const [x, y, r] of [[0.2, -0.66, 0.035], [0.31, -0.55, 0.026], [0.27, -0.76, 0.022], [0.4, -0.02, 0.03], [-0.38, 0.0, 0.026]]) pen.at(x, y, 1, (p) => p.poly(bit, [[-r, -r * 0.6], [r * 0.6, -r], [r, r * 0.7], [-r * 0.4, r]], 0.01));
  },
  // On a honey cake instead of a cushion
  (pen, house, guest) => {
    const { gold, line, white } = house;
    pen.box(lerpColor(gold, line, 0.3), -0.56, -0.24, 1.12, 0.26, 0.05);
    pen.flat(white, -0.555, -0.14, 1.11, 0.05);
    pen.form(gold, (c) => {
      c.moveTo(-0.6, -0.26);
      c.lineTo(0.6, -0.26);
      for (let i = 0; i < 6; i++) {
        const x = 0.6 - i * 0.2;
        const drop = [0.08, 0.17, 0.05, 0.12, 0.2, 0.07][i];
        c.bezierCurveTo(x, -0.2 + drop, x - 0.13, -0.2 + drop, x - 0.13, -0.17);
        c.quadraticCurveTo(x - 0.17, -0.2, x - 0.2, -0.18);
      }
      c.closePath();
    });
    pen.at(0, -0.24, 1, (p) => kneeling(p, house, guest, [[-0.14, -0.16], [0.14, -0.16]], 'stern'));
  },
  // Has bowed and not come back: a small bird has moved in
  (pen, house, guest) => {
    const { fur, gown, mark, cloth } = guest;
    const { line, white, red, gold } = house;
    const back = (c: Ctx) => {
      c.moveTo(-0.5, 0.02);
      c.bezierCurveTo(-0.52, -0.5, -0.24, -0.62, 0, -0.62);
      c.bezierCurveTo(0.24, -0.62, 0.52, -0.5, 0.5, 0.02);
      c.closePath();
    };
    clothForm(pen, back, cloth, [gown, mark, distinct(gown, [red, white, line], 90)], [-0.55, -0.65, 0.55, 0.05], 0.17);
    pen.at(0, -0.12, 1, (p) => {
      for (const s of [-1, 1]) {
        p.ball(fur, s * 0.2, -0.13, 0.1);
        p.disc(lerpColor(fur, white, 0.62), s * 0.2, -0.13, 0.052);
      }
      p.ball(fur, 0, 0.02, 0.27, 0.19);
      p.arc(deep(pen.look, fur, 0.25), 0.02, 0, -0.02, 0.1, Math.PI + 0.6, TAU - 0.6);
      for (const s of [-1, 1]) {
        p.limb(gown, [[s * 0.46, -0.05], [s * 0.37, 0.09]], [0.11, 0.1]);
        p.ball(fur, s * 0.3, 0.12, 0.09, 0.055);
      }
    });
    // The nest
    pen.at(0, -0.6, 1, (p) => {
      p.ball(white, 0.0, -0.13, 0.1, 0.1);
      p.disc(line, 0.04, -0.16, 0.017);
      p.facet(gold, [0.09, -0.16], [0.18, -0.13], [0.09, -0.1]);
      p.form(lerpColor(gold, line, 0.35), (c) => {
        c.moveTo(-0.2, -0.09);
        c.quadraticCurveTo(0, -0.03, 0.2, -0.09);
        c.quadraticCurveTo(0.14, 0.05, 0, 0.05);
        c.quadraticCurveTo(-0.14, 0.05, -0.2, -0.09);
      });
      for (const [a, b] of [[-0.24, -0.02], [-0.1, 0.03], [0.05, -0.02], [0.23, -0.04]]) p.line(gold, 0.018, [a, b - 0.05], [a + 0.12, b]);
    });
  },
  // The whisk
  (pen, house, guest) => {
    const { gold, line, pine, white } = house;
    kneeling(pen, house, guest, [[-0.23, -0.24], [0.12, -0.5]], 'calm', 0.3, (p) => {
      p.at(0, -0.08, 1.12, (q) => teaBowl(q, house, guest.bowl));
      p.line(lerpColor(gold, line, 0.3), 0.05, [0.12, -0.56], [0.06, -0.44]);
      for (const x of [-0.08, -0.04, 0, 0.04, 0.08]) p.line(gold, 0.02, [0.07 + x * 0.3, -0.5], [0.02 + x, -0.4]);
    });
    for (const [x, y] of [[-0.12, -0.55], [0.22, -0.6], [0.3, -0.47]]) pen.ball(lerpColor(pine, white, 0.5), x, y, 0.026, 0.034, 0, 0.01);
  },
  // Pours from the iron kettle
  (pen, house, guest) => {
    const { line, white, red, tea } = house;
    pen.at(0.44, 0.03, 0.86, (p) => teaBowl(p, house, guest.bowl));
    pen.curve(lerpColor(tea, white, 0.3), 0.04, [[0.31, -0.55], [0.41, -0.46], [0.44, -0.27]]);
    kneeling(pen, house, guest, [[-0.24, -0.4], [0.0, -0.72]], 'calm', 0.7, (p) => p.at(0.02, -0.36, 1, (q) => {
      const iron = lerpColor(line, white, 0.14);
      q.arc(red, 0.045, 0, -0.16, 0.19, Math.PI * 1.05, Math.PI * 1.95);
      q.limb(iron, [[0.14, -0.05], [0.24, -0.1], [0.3, -0.2]], [0.05, 0.035, 0.025]);
      q.ball(iron, 0, -0.03, 0.22, 0.17);
      for (let i = 0; i < 12; i++) q.disc(lerpColor(iron, white, 0.4), -0.13 + (i % 4) * 0.085, -0.1 + Math.floor(i / 4) * 0.07, 0.014);
      q.ball(red, 0, -0.21, 0.035);
    }, 0.22));
  },
  // Drinks to the last drop
  (pen, house, guest) => {
    kneeling(pen, house, guest, [[-0.13, -0.42], [0.13, -0.42]], 'sleep', 0);
    pen.at(0, -0.63, 1.16, (p) => teaBowl(p, house, guest.bowl), 0);
    for (const s of [-1, 1]) {
      pen.limb(guest.gown, [[s * 0.32, -0.42], [s * 0.31, -0.62]], [0.09, 0.075]);
      pen.ball(guest.fur, s * 0.28, -0.78, 0.075);
    }
  },
  // Applause for the cricket
  (pen, house, guest) => {
    const { pine, line, red, gold, white } = house;
    kneeling(pen, house, guest, [[-0.05, -0.56], [0.06, -0.52]], 'laugh', 0.6);
    for (const [a, b] of [[-0.22, -0.7], [0.22, -0.72], [0.26, -0.58]] as const) pen.line(red, 0.026, [a, b], [a * 1.4, b - 0.05]);
    pen.at(0.54, 0.02, 1, (p) => {
      p.box(red, -0.17, -0.1, 0.34, 0.1, 0.03);
      p.line(gold, 0.022, [-0.15, -0.05], [0.15, -0.05]);
      p.limb(pine, [[0.12, -0.16], [-0.08, -0.17]], [0.05, 0.03]);
      p.line(pine, 0.03, [0.03, -0.17], [-0.05, -0.32], [-0.12, -0.11]);
      p.ball(pine, 0.13, -0.21, 0.06);
      p.disc(white, 0.15, -0.225, 0.022);
      p.disc(line, 0.157, -0.225, 0.012);
      p.curve(pine, 0.016, [[0.15, -0.27], [0.12, -0.42], [0.0, -0.48]]);
      p.curve(pine, 0.016, [[0.17, -0.26], [0.2, -0.4], [0.12, -0.5]]);
      p.line(line, 0.018, [0.06, -0.13], [0.1, -0.24], [-0.06, -0.24]);
    });
  },
];

/** A branch of a pine with flat cushions, about one wide */
function pineBranch(pen: Pen, { pine, wood, line }: House, sway: number) {
  pen.limb(lerpColor(wood, line, 0.35), [[-0.75, 0.38], [-0.3, 0.12 + sway * 0.1], [0.1, 0.16], [0.42, -0.12]], [0.06, 0.05, 0.035, 0.02]);
  for (const [x, y, r] of [[-0.4, -0.02, 0.24], [0.02, 0.04, 0.2], [0.36, -0.2, 0.24], [0.3, 0.22, 0.15]]) {
    pen.form(pine, (c) => {
      c.moveTo(x - r, y);
      for (let k = 0; k < 4; k++) {
        const [a, b] = [x - r + (k * r) / 2, x - r + ((k + 1) * r) / 2];
        c.quadraticCurveTo((a + b) / 2, y - r * (k === 0 || k === 3 ? 0.6 : 0.95), b, y - (k === 1 ? r * 0.3 : k === 3 ? 0 : r * 0.22));
      }
      c.quadraticCurveTo(x, y + r * 0.2, x - r, y);
    });
    for (const k of [-0.5, 0, 0.5]) pen.line(lerpColor(pine, line, 0.3), 0.016, [x + k * r, y - 0.01], [x + k * r * 1.3, y - r * 0.32]);
  }
}

// scheme-mode: semantic — bg tints paper and walls, foregrounds for robes and bowls
export const teaCeremonyBears: PatternGenerator = {
  name: 'tea-ceremony-bears',
  displayName: 'Tea Ceremony Bears',
  description:
    'The bowl is turned twice, as the rule says, and then it is eaten. One bear kneels on the honey cake, a guest has bowed and not come back, so a bird has moved in, and a cricket gets the applause.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const designs = getParam(options, paramDefs, 'bowlDesigns');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.192 * roomSize, 48);
    const [slideX, slideY, turnAct, turnBay, turnGown] = rolls(forkRand(rand), 5);
    const acts = deckOf(rand, ACTS.length);
    const bowls = deckOf(rand, GLAZES);
    const clothes = deckOf(rand, CLOTHS.length);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.02);

    const line = lerpColor(ink, tone(20, 0.12, 0.04), 0.5);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const straw = tone(62, 0.66, 0.72);
    const house: House = {
      look, line, white, paper: lerpColor(white, tone(42, 0.88, 0.94), 0.4), wood: tone(24, 0.3, 0.2), red: tone(4, 0.44, 0.4), gold: tone(40, 0.68, 0.8),
      pine: tone(150, 0.32, 0.34), tea: tone(95, 0.56, 0.6), mats: [lerpColor(straw, bg, night ? 0.34 : 0.14), lerpColor(lerpColor(straw, line, 0.09), bg, night ? 0.34 : 0.14)],
      gowns: [tone(212, 0.36, 0.3), tone(4, 0.44, 0.4), tone(205, 0.62, 0.66), tone(30, 0.5, 0.52), tone(150, 0.44, 0.44), tone(340, 0.62, 0.8), tone(230, 0.22, 0.12)],
      furs: [tone(24, 0.42, 0.44), tone(24, 0.3, 0.3), tone(34, 0.7, 0.74), lerpColor(white, tone(34, 0.8, 0.9), 0.4), tone(14, 0.5, 0.56)],
    };
    const wall = night ? tone(34, 0.36, 0.3) : lerpColor(tone(36, 0.8, 0.86), bg, 0.3);
    const sky = night ? tone(214, 0.24, 0.2) : tone(200, 0.72, 0.76);
    const cells = house.paper;

    const [offX, offY] = [(slideX - 0.5) * BAY * 2, (slideY - 0.5) * ROOM * 0.9];
    for (const row of repeats(offY, ROOM, hy, 1.2)) {
      const floor = offY + row * ROOM + 0.66;
      const top = floor - WALL - 0.36;
      pen.flat(wall, -hx, top, hx * 2, floor - top);
      const shift = offX + (wrap(row, 2) ? BAY / 2 : 0);
      const bays = repeats(shift, BAY, hx, 1.2);
      // Walls: paper doors, a round window, an alcove, in a strict order
      for (const col of bays) {
        const x = shift + col * BAY;
        const kind = wrap(col + row * 2 + Math.floor(turnBay * 4), 4);
        const own = rolls(placeAt(row, col, 50), 3);
        const [x0, y0, w, h] = [x - BAY / 2 + 0.05, top + 0.16, BAY - 0.1, floor - top - 0.16];
        if (kind === 0 || kind === 2) {
          pen.box(cells, x0, y0, w, h, 0, 0);
          for (let i = 0; i <= 6; i++) pen.flat(house.wood, x0 + (i / 6) * w - (i % 3 ? 0.011 : 0.028), y0, i % 3 ? 0.022 : 0.056, h);
          for (const t of [0.24, 0.48]) pen.flat(house.wood, x0, y0 + h * t - 0.011, w, 0.022);
          pen.flat(lerpColor(house.wood, cells, 0.35), x0, y0 + h * 0.72, w, h * 0.28);
          pen.flat(house.wood, x0, y0 + h * 0.7, w, 0.035);
        } else if (kind === 1) {
          // The round window
          const round = (c: Ctx) => c.arc(x, y0 + 0.52, 0.5, 0, TAU);
          pen.form(sky, round, 0.09, house.wood);
          pen.clip(round, () => {
            pen.disc(night ? tone(48, 0.86, 0.9) : lerpColor(white, tone(20, 0.8, 0.9), 0.3), x + 0.2 - own[1] * 0.4, y0 + 0.32, 0.17);
            pen.form(lerpColor(sky, house.pine, 0.4), (c) => {
              c.moveTo(x - 0.6, y0 + 0.86);
              c.quadraticCurveTo(x - 0.2, y0 + 0.5, x + 0.1, y0 + 0.82);
              c.quadraticCurveTo(x + 0.35, y0 + 0.62, x + 0.6, y0 + 0.84);
              c.lineTo(x + 0.6, y0 + 1.1);
              c.lineTo(x - 0.6, y0 + 1.1);
              c.closePath();
            }, 0);
            pen.at(x, y0 + 0.5, 1, (p) => pineBranch(p, house, own[0]), 0, own[2] < 0.5);
          });
        } else {
          // Alcove with a hanging picture
          pen.flat(lerpColor(wall, house.wood, 0.28), x0, y0, w, h);
          pen.box(lerpColor(house.gowns[0], white, 0.25), x - 0.27, y0 + 0.02, 0.54, 0.8, 0.01);
          pen.flat(white, x - 0.2, y0 + 0.1, 0.4, 0.62);
          pen.box(house.wood, x - 0.32, y0 + 0.81, 0.64, 0.05, 0.02);
          if (own[0] < 0.5) {
            pen.stroke(line, 0.055, (c) => c.arc(x, y0 + 0.4, 0.13, own[1] * 6, own[1] * 6 + 5.6));
          } else {
            pen.curve(line, 0.03, [[x - 0.1, y0 + 0.7], [x - 0.04, y0 + 0.45], [x + 0.1, y0 + 0.24]]);
            for (const [a, b] of [[-0.03, 0.42], [0.08, 0.28], [0.03, 0.56]]) pen.disc(house.red, x + a, y0 + b, 0.04);
          }
        }
      }
      for (const col of bays) pen.box(house.wood, shift + (col + 0.5) * BAY - 0.045, top, 0.09, floor - top, 0, 0);
      pen.flat(house.wood, -hx, top - 0.02, hx * 2, 0.13);
      pen.flat(lerpColor(house.wood, white, 0.2), -hx, top + 0.045, hx * 2, 0.018);
      // Mats with dark borders
      const deepest = ROOM - WALL - 0.36;
      for (const col of bays) {
        const x = shift + col * BAY;
        pen.flat(house.mats[wrap(col, 2)], x - BAY / 2, floor, BAY, deepest);
        for (let k = 1; k < 9; k++) pen.flat(withAlpha(line, 0.09), x - BAY / 2, floor + (k / 9) * deepest, BAY, 0.012);
        pen.flat(house.pine, x - BAY / 2 - 0.035, floor, 0.07, deepest);
      }
      pen.flat(house.wood, -hx, floor - 0.02, hx * 2, 0.05);

      for (const col of bays) {
        const own = rolls(placeAt(row, col), 6);
        const x = shift + (col + 0.5) * BAY - BAY / 2 + (own[1] - 0.5) * 0.1;
        const id = col + row * 3;
        const y = floor + 0.4 + (wrap(col, 2) ? 0.05 : -0.05);
        const base = house.gowns[wrap(id * 3 + Math.floor(turnGown * 7), 7)];
        const fur = distinct(base, [house.furs[Math.floor(own[2] * 5)], house.furs[2], house.furs[1]], 60);
        const guest: Guest = {
          fur, gown: base, mark: distinct(base, [[white, house.gold, house.paper][Math.floor(own[3] * 3)], white, line], 80),
          cloth: CLOTHS[clothes[wrap(id + Math.floor(turnGown * 11), CLOTHS.length)]], bowl: bowls[wrap(id, GLAZES) % designs],
        };
        const act = acts[wrap(id + Math.floor(turnAct * 8), ACTS.length)];
        pen.disc(withAlpha(line, 0.2), x, y + 0.02, 0.56, 0.07);
        if (own[0] < guests) {
          if (act !== 2) pen.box(house.red === base ? house.gowns[0] : house.red, x - 0.5, y - 0.05, 1, 0.12, 0.06);
          pen.at(x, y, 1.04, (p) => ACTS[act](p, house, guest), 0, own[4] < 0.5);
        } else {
          // Nobody here but the bowl and a sweet
          pen.box(house.gowns[0], x - 0.42, y - 0.07, 0.84, 0.14, 0.06);
          pen.at(x - 0.08, y - 0.05, 1.1, (p) => teaBowl(p, house, guest.bowl));
          pen.ball(house.gowns[5], x + 0.3, y - 0.11, 0.09, 0.075);
        }
      }
    }
    ctx.restore();
  },
};
