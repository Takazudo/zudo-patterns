import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shellSize', label: 'Shell Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'blanketDesigns', label: 'Blanket Designs', min: 1, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Strong tones for clothes and things. With few hues they differ in brightness. */
const paintsOf = (tone: Tone): string[] => [tone(4, 0.5, 0.62), tone(44, 0.7, 0.86), tone(210, 0.42, 0.34), tone(158, 0.46, 0.5), tone(300, 0.44, 0.24), tone(20, 0.66, 0.74)];

/** Round eyes with pupils that look somewhere */
function eyes(pen: Pen, spots: readonly Dot[], r: number, look: Look, gaze: Dot = [0.2, 0.1], lid?: string, lids = 0) {
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.5);
  for (const [x, y] of spots) {
    pen.ball(white, x, y, r, r * 1.05);
    pen.disc(look.ink, x + gaze[0] * r, y + gaze[1] * r, r * 0.52, r * 0.58);
    pen.disc(white, x + gaze[0] * r - r * 0.16, y + gaze[1] * r - r * 0.2, r * 0.16);
    if (lid && lids > 0) pen.clip((c) => c.ellipse(x, y, r, r * 1.05, 0, 0, TAU), () => pen.flat(lid, x - r * 1.2, y - r * 1.2, r * 2.4, r * 2.2 * lids));
  }
}

const WIDE = 1.92;
const ROW = 1.24;
const RIBS = 9;

interface Reef {
  look: Look;
  line: string;
  white: string;
  gold: string;
  red: string;
  pearl: string;
  paints: readonly string[];
}

/** Half a shell around the hinge at (0, 0): ribs in two tones that end in round scallops */
function shell(pen: Pen, { look, line }: Reef, [a, b]: readonly [string, string], r: number, flat: number, down: boolean) {
  const [from, to] = down ? [0.04, Math.PI - 0.04] : [Math.PI * 0.985, Math.PI * 2.015];
  const at = (t: number, far: number): Dot => {
    const angle = mix(from, to, t);
    return [Math.cos(angle) * far, Math.sin(angle) * far * flat];
  };
  const outline = (c: Ctx) => {
    c.moveTo(0, down ? -0.05 : 0.08);
    c.lineTo(...at(0, r * 0.92));
    for (let i = 0; i < RIBS; i++) c.quadraticCurveTo(...at((i + 0.5) / RIBS, r * 1.13), ...at((i + 1) / RIBS, r * 0.92));
    c.closePath();
  };
  pen.form(a, outline);
  pen.clip(outline, () => {
    for (let i = 0; i < RIBS; i++) if (i % 2) pen.facet(b, [0, 0], at(i / RIBS, r * 1.2), at((i + 1) / RIBS, r * 1.2));
    for (let i = 1; i < RIBS; i++) pen.line(deep(look, a, 0.34), 0.02, at(i / RIBS, r * 0.16), at(i / RIBS, r * 0.94));
    pen.stroke(withAlpha(line, 0.16), 0.05, (c) => {
      for (let i = 0; i <= 24; i++) c.lineTo(...at(i / 24, r * 0.74));
    });
  });
}

type Guest = 'fish' | 'octopus' | 'crab' | 'star' | 'turtle' | 'seal' | 'eel' | 'puffer' | 'snail' | 'shark' | 'shrimp' | 'jelly';
const GUESTS: readonly Guest[] = ['octopus', 'fish', 'crab', 'turtle', 'star', 'seal', 'puffer', 'shark', 'eel', 'jelly', 'snail', 'shrimp'];
type Mood = 'sleep' | 'snore' | 'awake';

/** Head of a guest on the pillow, about 0.6 wide around (0, 0) */
function head(pen: Pen, { look, line, white, gold, red }: Reef, kind: Guest, skin: string, mood: Mood) {
  const mark = distinct(skin, [line, white], 90);
  const shade = deep(look, skin, 0.24);
  const pale = lerpColor(skin, white, 0.55);
  let gap = 0.12;
  let y = -0.02;
  if (kind === 'octopus') {
    pen.blob(skin, [[0, -0.44], [0.26, -0.36], [0.3, -0.08], [0.2, 0.2], [-0.2, 0.2], [-0.3, -0.08], [-0.26, -0.36]]);
    for (const [x, v, r] of [[-0.12, -0.3, 0.045], [0.06, -0.35, 0.035], [0.16, -0.24, 0.045]]) pen.disc(pale, x, v, r);
  } else if (kind === 'fish') {
    pen.poly(shade, [[0, -0.3], [-0.12, -0.48], [0.1, -0.42], [0.2, -0.26]]);
    for (const s of [-1, 1]) pen.poly(shade, [[s * 0.26, -0.02], [s * 0.46, -0.14], [s * 0.42, 0.1]]);
    pen.ball(skin, 0, -0.04, 0.3, 0.29);
    pen.flat(pale, -0.04, -0.32, 0.08, 0.2, 0.03);
  } else if (kind === 'crab') {
    for (const s of [-1, 1]) {
      pen.line(skin, 0.06, [s * 0.12, -0.16], [s * 0.15, -0.34]);
      pen.ball(skin, s * 0.15, -0.36, 0.08);
      pen.blob(skin, [[s * 0.3, -0.12], [s * 0.5, -0.32], [s * 0.4, -0.38], [s * 0.36, -0.28], [s * 0.3, -0.4], [s * 0.24, -0.24]]);
    }
    pen.ball(skin, 0, -0.02, 0.34, 0.22);
    [gap, y] = [0.15, -0.36];
  } else if (kind === 'star') {
    pen.form(skin, (c) => {
      for (let i = 0; i < 10; i++) {
        const [x, v] = polar(i % 2 ? 0.24 : 0.46, -Math.PI / 2 + i * 0.6283, 0, -0.02);
        if (i) c.lineTo(x, v);
        else c.moveTo(x, v);
      }
      c.closePath();
    }, 0.05);
    for (let i = 0; i < 5; i++) pen.disc(pale, ...polar(0.29, -Math.PI / 2 + i * 1.2566, 0, -0.02), 0.035);
    gap = 0.09;
  } else if (kind === 'turtle') {
    pen.ball(skin, 0, -0.06, 0.28, 0.27);
    pen.poly(red, [[-0.28, -0.12], [-0.2, -0.36], [0.24, -0.5], [0.28, -0.12]]);
    pen.ball(white, 0.25, -0.5, 0.06);
    pen.line(white, 0.07, [-0.28, -0.13], [0.28, -0.13]);
    y = 0.0;
  } else if (kind === 'seal') {
    pen.ball(skin, 0, -0.06, 0.3, 0.28);
    for (const s of [-1, 1]) pen.ball(pale, s * 0.08, 0.08, 0.1, 0.075);
    pen.disc(line, 0, 0.02, 0.05, 0.035);
    for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(mark, 0.012, [s * 0.14, 0.08 + k * 0.02], [s * 0.32, 0.07 + k * 0.05]);
    y = -0.08;
  } else if (kind === 'puffer') {
    pen.poly(skin, Array.from({ length: 28 }, (_, i) => polar(i % 2 ? 0.42 : 0.31, (i / 28) * TAU, 0, -0.05)));
    pen.disc(pale, 0, 0.1, 0.22, 0.14);
    gap = 0.15;
  } else if (kind === 'shark') {
    pen.poly(shade, [[-0.06, -0.3], [0.02, -0.56], [0.16, -0.28]]);
    pen.blob(skin, [[0, -0.36], [0.3, -0.16], [0.26, 0.16], [0, 0.24], [-0.26, 0.16], [-0.3, -0.16]]);
    pen.disc(white, 0, 0.13, 0.2, 0.09);
    for (const x of [-0.1, -0.03, 0.04, 0.11]) pen.facet(white, [x - 0.03, 0.08], [x + 0.03, 0.08], [x, 0.15]);
    y = -0.08;
  } else if (kind === 'eel') {
    pen.limb(skin, [[-0.42, 0.2], [-0.4, -0.2], [-0.12, -0.34], [0.06, -0.12]], [0.09, 0.12, 0.16, 0.22]);
    for (const [x, v] of [[-0.42, 0.02], [-0.36, -0.2], [-0.2, -0.32]]) pen.disc(gold, x, v, 0.04);
    pen.ball(skin, 0.06, -0.04, 0.25, 0.22, 0, 0);
    gap = 0.1;
  } else if (kind === 'snail') {
    pen.ball(gold, -0.2, -0.2, 0.26);
    pen.stroke(deep(look, gold, 0.35), 0.045, (c) => {
      for (let i = 0; i <= 20; i++) c.lineTo(...polar(0.2 - i * 0.009, i * 0.45, -0.2, -0.2));
    });
    for (const s of [-1, 1]) {
      pen.line(skin, 0.05, [0.08 + s * 0.08, -0.12], [0.08 + s * 0.13, -0.36]);
      pen.disc(skin, 0.08 + s * 0.13, -0.37, 0.05);
    }
    pen.ball(skin, 0.08, 0, 0.23, 0.2);
    gap = 0.09;
  } else if (kind === 'shrimp') {
    for (const s of [-1, 1]) pen.curve(skin, 0.03, [[s * 0.08, -0.26], [s * 0.2, -0.5], [s * 0.46, -0.46]]);
    pen.blob(skin, [[0, -0.36], [0.24, -0.2], [0.26, 0.08], [0, 0.22], [-0.26, 0.08], [-0.24, -0.2]]);
    for (const x of [-0.12, 0, 0.12]) pen.line(pale, 0.04, [x, -0.3 + Math.abs(x) * 0.5], [x * 1.2, -0.16]);
  } else {
    pen.form(skin, (c) => {
      c.moveTo(-0.36, 0.08);
      c.bezierCurveTo(-0.38, -0.52, 0.38, -0.52, 0.36, 0.08);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.3 - i * 0.12, 0.17, 0.24 - i * 0.12, 0.08);
      c.closePath();
    });
    for (const x of [-0.18, 0, 0.18]) pen.disc(pale, x, -0.24 + Math.abs(x) * 0.4, 0.045);
  }
  const ox = kind === 'eel' || kind === 'snail' ? 0.07 : 0;
  if (mood === 'awake') eyes(pen, [[ox - gap, y], [ox + gap, y]], 0.082, look, [0.2, 0.35]);
  else for (const s of [-1, 1]) pen.arc(mark, 0.034, ox + s * gap, y - 0.03, 0.062, 0.15, Math.PI - 0.15);
  const my = kind === 'crab' ? -0.02 : kind === 'seal' || kind === 'shark' ? 0.17 : 0.1;
  if (kind === 'shark' && mood !== 'snore') return;
  if (mood === 'snore') {
    pen.disc(line, ox, my, 0.075, 0.09);
    pen.disc(red, ox, my + 0.045, 0.045, 0.035);
  } else pen.arc(mark, 0.026, ox, my - 0.05, 0.07, 0.35, Math.PI - 0.35);
}

/** Bubbles in place of letters, from small to large */
function bubbles(pen: Pen, { white }: Reef, x: number, y: number, way: number, count: number, grow: number) {
  for (let i = 0; i < count; i++) {
    const r = 0.05 + i * grow;
    const [bx, by] = [x + way * (0.1 + i * 0.13 + i * grow), y - i * (0.16 + grow * 1.3)];
    pen.disc(withAlpha(white, 0.2), bx, by, r);
    pen.stroke(white, 0.026, (c) => c.arc(bx, by, r, 0, TAU));
    pen.arc(white, 0.026, bx, by, r * 0.62, Math.PI * 1.05, Math.PI * 1.45);
  }
}

// scheme-mode: semantic — bg tints the deep, foregrounds for shells, blankets and guests
export const clamShellBeds: PatternGenerator = {
  name: 'clam-shell-beds',
  displayName: 'Clam Shell Beds',
  description:
    'The clams rent out beds, breakfast is included and it is plankton. A guest has been closed in by accident, a pearl is the night lamp, and one snores so well that the whole reef opens and shuts.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shellSize = getParam(options, paramDefs, 'shellSize');
    const designs = getParam(options, paramDefs, 'blanketDesigns');
    const sleepers = getParam(options, paramDefs, 'sleepers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19 * shellSize, 46);
    const [slideX, slideY, turnGuest, turnCloth, turnShell, turnStory] = rolls(forkRand(rand), 6);
    const guests = deckOf(rand, GUESTS.length);
    const clothes = deckOf(rand, CLOTHS.length);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.026);

    const line = lerpColor(ink, tone(220, 0.12, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const reef: Reef = { look, line, white, gold: tone(44, 0.74, 0.84), red: tone(4, 0.5, 0.5), pearl: lerpColor(white, tone(42, 0.88, 0.94), 0.4), paints };
    const deepest = night ? [tone(218, 0.13, 0.08), tone(212, 0.19, 0.13)] : [tone(210, 0.28, 0.22), tone(204, 0.35, 0.29)];
    const shells: readonly (readonly [string, string])[] = [
      [tone(14, 0.72, 0.8), tone(8, 0.58, 0.62)], [tone(40, 0.86, 0.94), tone(36, 0.7, 0.76)], [tone(300, 0.7, 0.76), tone(300, 0.54, 0.52)], [tone(170, 0.72, 0.78), tone(172, 0.54, 0.54)], [tone(24, 0.76, 0.86), tone(22, 0.6, 0.66)],
    ];
    const skins = [tone(4, 0.52, 0.52), tone(44, 0.7, 0.86), tone(200, 0.62, 0.7), tone(140, 0.56, 0.56), tone(300, 0.5, 0.44), tone(24, 0.64, 0.74), lerpColor(line, white, 0.5)];

    pen.flat(deepest[0], -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * ROW * 0.9];
    for (const row of repeats(offY, ROW, hy, 1.4)) {
      const y0 = offY + row * ROW + 0.4;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      // Sand and a few weeds that the row of beds stands in
      pen.form(deepest[wrap(row, 2)], (c) => {
        c.moveTo(-hx - 1, y0 + ROW + 0.7);
        for (let i = Math.floor(-hx * 2) - 1; i <= hx * 2 + 2; i++) c.lineTo(i / 2, y0 + 0.02 + Math.sin(i * 0.9 + row * 2) * 0.07);
        c.lineTo(hx + 2, y0 + ROW + 0.7);
        c.closePath();
      }, 0);
      const cols = repeats(shift, WIDE, hx, 1.2);
      for (const col of cols) {
        const x = shift + (col + 0.5) * WIDE;
        const own = rolls(placeAt(row, col, 30), 3);
        const weed = lerpColor(deepest[1], tone(150, 0.5, 0.5), 0.6);
        for (const k of [-1, 0, 1]) pen.limb(weed, [[x + k * 0.07, y0 + 0.1], [x + k * 0.12 + 0.06, y0 - 0.34], [x + k * 0.16 - 0.04, y0 - 0.72 - own[k + 1] * 0.3]], [0.04, 0.055, 0.015], 0.016);
      }
      for (const col of cols) {
        const x = shift + col * WIDE;
        const own = rolls(placeAt(row, col), 6);
        const id = col * [1, 5, 7][wrap(row, 3)] + row * 5;
        const pair = shells[wrap(id + Math.floor(turnShell * 5), 5)];
        const kind = GUESTS[guests[wrap(id + Math.floor(turnGuest * 12), 12)]];
        const inside = lerpColor(pair[0], white, 0.55);
        const k = wrap(id * 3 + Math.floor(turnCloth * 7), 7);
        const base = distinct(pair[0], [paints[wrap(id + Math.floor(turnCloth * 6), 6)], paints[wrap(id + 2, 6)], line], 80);
        const mark = distinct(base, [[white, reef.gold, white, reef.red][wrap(id, 4)], white, line], 100);
        const extra = distinct(base, [paints[wrap(id + 3, 6)], line, white], 90);
        const cloth = CLOTHS[clothes[wrap(id + Math.floor(turnCloth * 18), CLOTHS.length) % designs]];
        const skin = distinct(inside, [skins[k], skins[wrap(k + 3, 7)], line], 80);
        const story = wrap(id + Math.floor(turnStory * 9), 9);
        const flip = own[1] < 0.5;
        pen.at(x, y0, 1, (p) => {
          if (story === 4 && own[0] < sleepers) {
            // Closed in by accident: a tail, a hand and a cry for breakfast
            p.limb(skin, [[0.62, -0.08], [0.98, -0.16], [1.02, -0.5]], [0.1, 0.075, 0.05]);
            p.poly(skin, [[1.02, -0.44], [0.86, -0.7], [1.02, -0.62], [1.18, -0.74], [1.1, -0.44]]);
            p.at(0, 0, 1, (q) => shell(q, reef, pair, 0.94, 0.62, false));
            p.at(0, -0.1, 1, (q) => shell(q, reef, [pair[1], pair[0]], 0.96, 0.36, true));
            for (const s of [-1, 1]) {
              p.limb(skin, [[s * 0.24, -0.02], [s * 0.26, -0.14]], [0.05, 0.06]);
              for (const f of [-1, 0, 1]) p.limb(skin, [[s * 0.26 + f * 0.05, -0.14], [s * 0.26 + f * 0.07, -0.22]], [0.03, 0.028], 0.014);
            }
            p.poly(white, [[-0.62, -0.66], [-0.5, -0.5], [-0.46, -0.72]]);
            p.ball(white, -0.72, -0.86, 0.3, 0.22);
            p.form(reef.red, (c) => {
              c.arc(-0.72, -0.87, 0.15, 0, Math.PI);
              c.closePath();
            }, 0.014);
            for (const u of [-0.79, -0.72, -0.65]) p.curve(line, 0.018, [[u, -0.91], [u + 0.02, -0.95], [u - 0.01, -1.0]]);
            return;
          }
          const gape = story === 1 ? 1.08 : 1;
          shell(p, reef, pair, 0.98, gape * 0.98, false);
          // The lining and the lamp
          p.form(inside, (c) => {
            c.ellipse(0, 0, 0.7, 0.7 * gape, 0, Math.PI, TAU);
            c.closePath();
          }, 0.014);
          if (story === 1 && own[0] < sleepers) for (const r of [1.16, 1.3]) for (const s of [-1, 1]) p.stroke(white, 0.03, (c) => c.arc(0, 0, r, s > 0 ? -0.62 : Math.PI + 0.3, s > 0 ? -0.3 : Math.PI + 0.62));
          const lamp = story % 3 === 0;
          if (lamp) {
            for (const [r, a] of [[0.34, 0.3], [0.24, 0.5]]) p.disc(withAlpha(reef.gold, a), 0.4, -0.5, r);
            p.ball(reef.pearl, 0.4, -0.5, 0.13);
            p.disc(white, 0.36, -0.55, 0.04, 0.03);
          }
          if (own[0] < sleepers) {
            const hy0 = -0.36;
            p.box(white, -0.66, -0.4, 0.72, 0.36, 0.14);
            p.at(-0.28, hy0, 0.98, (q) => head(q, reef, kind, skin, story === 1 ? 'snore' : story === 6 ? 'awake' : 'sleep'), -0.1);
            // The blanket over a round belly
            const rug = (c: Ctx) => {
              c.moveTo(-0.66, -0.12);
              c.bezierCurveTo(-0.4, -0.22, -0.16, -0.2, -0.02, -0.28);
              c.bezierCurveTo(0.2, -0.56, 0.62, -0.46, 0.76, -0.1);
              c.lineTo(0.74, 0.16);
              c.lineTo(-0.68, 0.16);
              c.closePath();
            };
            clothForm(p, rug, cloth, [base, mark, extra], [-0.72, -0.56, 0.8, 0.18], 0.26);
            p.curve(white, 0.06, [[-0.65, -0.11], [-0.36, -0.19], [-0.02, -0.27]]);
            if (story === 6) {
              // Breakfast in bed
              p.box(reef.gold, 0.02, -0.44, 0.5, 0.06, 0.02);
              p.ball(white, 0.27, -0.5, 0.17, 0.08);
              for (const [u, v] of [[0.2, -0.56], [0.28, -0.6], [0.34, -0.54], [0.25, -0.52]]) p.disc(paints[3], u, v, 0.03, 0.02, u * 9);
              p.limb(skin, [[-0.1, -0.2], [0.04, -0.3], [0.08, -0.4]], [0.055, 0.05, 0.055]);
            }
          } else {
            // A free bed, made, with a pearl on the pillow
            p.box(white, -0.6, -0.4, 0.66, 0.34, 0.14);
            p.ball(reef.pearl, -0.27, -0.46, 0.12);
            clothForm(p, (c) => c.roundRect(-0.68, -0.2, 1.42, 0.36, 0.08), cloth, [base, mark, extra], [-0.7, -0.24, 0.78, 0.18], 0.26);
          }
          shell(p, reef, [pair[1], pair[0]], 1.0, 0.34, true);
        }, 0, flip);
        if (own[0] < sleepers && story !== 4 && story !== 6) bubbles(pen, reef, x + (flip ? 0.4 : -0.4), y0 - 0.9, flip ? -1 : 1, story === 1 ? 3 : 2, story === 1 ? 0.05 : 0.03);
      }
    }
    ctx.restore();
  },
};
