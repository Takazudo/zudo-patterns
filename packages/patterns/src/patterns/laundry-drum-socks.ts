import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drumSize', label: 'Drum Size', min: 0.8, max: 1.05, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clothesKinds', label: 'Clothes Kinds', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foam', label: 'Foam', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Cloth ─────────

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

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Clothes lie around (0, 0) and are about one unit tall. ─────────

type Mien = 'glad' | 'loud' | 'dozy' | 'dizzy';

interface Garment {
  /** The outline and where the face sits */
  trace: (ctx: Ctx) => void;
  face: Dot;
  /** Cuffs, collars and waistbands */
  trim?: (pen: Pen, color: string) => void;
}

const smooth = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

const sharp = (points: readonly Dot[]) => (c: Ctx) => {
  for (const p of points) c.lineTo(...p);
  c.closePath();
};

const GARMENTS: readonly Garment[] = [
  // Sock
  { trace: smooth([[-0.24, -0.5], [0.08, -0.52], [0.11, -0.1], [0.36, 0.1], [0.5, 0.3], [0.34, 0.48], [0, 0.46], [-0.2, 0.26], [-0.23, -0.1]]), face: [-0.06, -0.14], trim: (p, c) => p.box(c, -0.29, -0.56, 0.43, 0.15, 0.04) },
  // Shirt that waves
  { trace: sharp([[-0.17, -0.34], [0.17, -0.34], [0.46, -0.66], [0.64, -0.5], [0.29, -0.08], [0.3, 0.48], [-0.3, 0.48], [-0.29, -0.08], [-0.64, -0.5], [-0.46, -0.66]]), face: [0, 0.02], trim: (p, c) => {
    p.poly(c, [[-0.17, -0.36], [0, -0.38], [-0.07, -0.18]]);
    p.poly(c, [[0.17, -0.36], [0, -0.38], [0.07, -0.18]]);
  } },
  // Trousers
  { trace: sharp([[-0.27, -0.5], [0.27, -0.5], [0.4, 0.5], [0.09, 0.5], [0, -0.04], [-0.09, 0.5], [-0.4, 0.5]]), face: [0, -0.24], trim: (p, c) => {
    p.box(c, -0.3, -0.56, 0.6, 0.12, 0.02);
    for (const s of [-1, 1]) p.box(c, s * 0.245 - 0.17, 0.42, 0.34, 0.1, 0.02);
  } },
  // Dress
  { trace: smooth([[-0.16, -0.52], [0.16, -0.52], [0.15, -0.16], [0.46, 0.42], [0.2, 0.5], [0, 0.44], [-0.2, 0.5], [-0.46, 0.42], [-0.15, -0.16]]), face: [0, 0.1], trim: (p, c) => p.box(c, -0.17, -0.2, 0.34, 0.09, 0.03) },
  // Pants
  { trace: smooth([[-0.46, -0.3], [0, -0.28], [0.46, -0.3], [0.45, 0.02], [0.12, 0.3], [-0.12, 0.3], [-0.45, 0.02]]), face: [0, -0.04], trim: (p, c) => p.box(c, -0.48, -0.36, 0.96, 0.12, 0.04) },
  // Mitten
  { trace: smooth([[-0.2, 0.44], [-0.27, -0.06], [-0.2, -0.46], [0.06, -0.52], [0.2, -0.26], [0.19, -0.02], [0.4, -0.18], [0.46, 0], [0.2, 0.24], [0.18, 0.44]]), face: [-0.04, -0.16], trim: (p, c) => p.box(c, -0.26, 0.36, 0.5, 0.15, 0.04) },
  // Bobble hat
  { trace: (c) => {
    c.moveTo(-0.4, 0.3);
    c.bezierCurveTo(-0.42, -0.44, 0.42, -0.44, 0.4, 0.3);
    c.closePath();
  }, face: [0, 0], trim: (p, c) => {
    p.box(c, -0.46, 0.2, 0.92, 0.19, 0.07);
    p.ball(c, 0, -0.34, 0.14);
  } },
  // Towel
  { trace: smooth([[-0.36, -0.44], [0, -0.38], [0.36, -0.46], [0.32, 0], [0.37, 0.44], [0, 0.38], [-0.37, 0.46], [-0.31, 0]]), face: [0, -0.02], trim: (p, c) => {
    for (const y of [-0.34, 0.27]) p.flat(c, -0.33, y, 0.66, 0.07);
  } },
  // Vest
  { trace: smooth([[-0.24, -0.52], [-0.14, -0.5], [0, -0.24], [0.14, -0.5], [0.24, -0.52], [0.24, -0.2], [0.34, 0], [0.32, 0.48], [-0.32, 0.48], [-0.34, 0], [-0.24, -0.2]]), face: [0, 0.1] },
  // Pyjama jacket with hanging sleeves
  { trace: sharp([[-0.18, -0.46], [0.18, -0.46], [0.5, 0.14], [0.36, 0.26], [0.26, 0.06], [0.28, 0.48], [-0.28, 0.48], [-0.26, 0.06], [-0.36, 0.26], [-0.5, 0.14]]), face: [0, -0.14], trim: (p, c) => {
    p.line(c, 0.03, [0, 0.02], [0, 0.46]);
    for (const y of [0.14, 0.28, 0.42]) p.ball(c, 0.07, y, 0.035);
  } },
];

function drawFace(pen: Pen, on: string, x: number, y: number, mien: Mien) {
  const { look } = pen;
  const plate = lerpColor(on, look.pale, 0.72);
  const ink = distinct(plate, [look.ink, look.pale], 90);
  pen.disc(plate, x, y, 0.17, 0.13);
  for (const s of [-1, 1]) {
    if (mien === 'dozy') pen.arc(ink, 0.026, x + s * 0.07, y - 0.04, 0.034, 0.1, Math.PI - 0.1);
    else if (mien === 'loud') pen.arc(ink, 0.026, x + s * 0.07, y - 0.015, 0.034, Math.PI, TAU);
    else pen.disc(ink, x + s * 0.07, y - 0.025, mien === 'dizzy' ? 0.032 : 0.022, 0.03);
    pen.disc(lerpColor(plate, look.single ? look.ink : near(look, 8, 0.56), 0.36), x + s * 0.115, y + 0.03, 0.027, 0.02);
  }
  if (pen.pixel < 34) return;
  if (mien === 'loud' || mien === 'dizzy') pen.disc(ink, x, y + 0.05, 0.036, mien === 'loud' ? 0.043 : 0.024);
  else pen.arc(ink, 0.024, x, y + 0.018, 0.04, 0.2, Math.PI - 0.2);
}

function drawGarment(pen: Pen, nth: number, cloth: Cloth, colors: readonly [string, string, string], mien: Mien) {
  const { trace, face, trim } = GARMENTS[nth];
  clothForm(pen, trace, cloth, colors, [-0.62, -0.62, 0.62, 0.52], pen.pixel < 60 ? 0.3 : 0.19);
  trim?.(pen, distinct(colors[0], [colors[2], colors[1], pen.look.pale, pen.look.ink], 60));
  drawFace(pen, colors[0], face[0], face[1], mien);
}

const stick = (pen: Pen, color: string, ...points: Dot[]) => {
  pen.line(color, 0.045, ...points);
  pen.disc(color, ...points[points.length - 1], 0.045);
};

const WIDE = 1.92;
const HIGH = 1.68;

// scheme-mode: semantic — bg tints the machines, steel and water fixed by tone, foregrounds dye the clothes
export const laundryDrumSocks: PatternGenerator = {
  name: 'laundry-drum-socks',
  displayName: 'Laundry Drum Socks',
  description:
    'Inside the machine it is carnival: a sock rides on a trouser leg, a shirt waves with both arms, a red one has come along and everybody is getting pink, and a button knocks on the glass.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drumSize = getParam(options, paramDefs, 'drumSize');
    const clothesKinds = getParam(options, paramDefs, 'clothesKinds');
    const foam = getParam(options, paramDefs, 'foam');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 80);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);

    const by = (level: number) => lerpColor(ink, pale, level);
    const front = single ? by(night ? 0.2 : 0.82) : near(look, 190, night ? 0.24 : 0.78);
    const steel = single ? by(night ? 0.56 : 0.7) : lerpColor(near(look, 212, night ? 0.6 : 0.74), by(night ? 0.6 : 0.76), 0.5);
    const hole = lerpColor(steel, ink, 0.72);
    const water = single ? by(night ? 0.08 : 0.4) : near(look, 212, night ? 0.24 : 0.46);
    const pink = single ? by(0.9) : lerpColor(near(look, 335, 0.7), pale, 0.3);
    const red = single ? by(0.1) : near(look, 6, 0.46);
    const suds = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const yellow = nearestHue(look.brights, 45);
    const dyes = single ? [by(0.94), by(0.3), by(0.66)] : [...look.brights.map((color, i) => toned(look, color, color === yellow ? 0.74 : 0.5 + (i % 3) * 0.1)), pale];
    pen.flat(front, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const bubble = (x: number, y: number, r: number) => {
      pen.ball(suds, x, y, r, r, 0, 0.01);
      if (r * unit > 4) pen.arc(lerpColor(suds, water, 0.4), r * 0.16, x, y, r * 0.62, 2.9, 4.4);
    };

    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const STORIES = 6;
    for (let row = Math.floor((-halfY - offY) / HIGH) - 1; offY + (row - 1) * HIGH < halfY; row++) {
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      for (let col = Math.floor((-halfX - shift) / WIDE) - 1; shift + (col - 1) * WIDE < halfX; col++) {
        const [x, y] = [shift + col * WIDE, offY + row * HIGH];
        const near0 = Math.abs(x) < halfX + 0.98 && Math.abs(y) < halfY + 0.98;
        const own = rolls(cellAt(row, col), 8);
        // Foam grows where three drums meet
        for (const [k, [fx, fy]] of ([[WIDE / 2, -HIGH * 0.34], [WIDE / 2, HIGH * 0.34]] as const).entries()) {
          const place = rolls(cellAt(row, col, 20 + k), 8);
          const [cx, cy] = [x + fx, y + fy];
          if (Math.abs(cx) > halfX + 0.5 || Math.abs(cy) > halfY + 0.5) continue;
          if (place[0] < foam) for (let i = 0; i < 6; i++) bubble(...polar(i ? 0.1 + place[(i % 3) + 1] * 0.05 : 0, i * 1.257 + place[4] * 6, cx, cy), 0.05 + place[(i % 4) + 3] * 0.05);
          else {
            // Here stands a knob
            pen.ball(steel, cx, cy, 0.15);
            for (let i = 0; i < 8; i++) pen.line(hole, 0.018, polar(0.18, (i / 8) * TAU, cx, cy), polar(0.215, (i / 8) * TAU, cx, cy));
            pen.line(red, 0.045, [cx, cy], polar(0.1, place[5] * TAU, cx, cy));
          }
        }
        if (!near0) continue;
        const story = wrap(col + row * 2 + Math.floor(first * STORIES), STORIES);
        const blush = story === 2;
        const R = 0.93 * drumSize;
        const inner = R * 0.79;
        // The ring with bold holes
        pen.ball(steel, x, y, R);
        pen.arc(lerpColor(steel, pale, 0.6), 0.035, x, y, R * 0.965, 3.4, 4.9);
        for (let i = 0; i < 18; i++) pen.disc(hole, ...polar(R * 0.895, ((i + own[0]) / 18) * TAU, x, y), 0.042 * drumSize);
        const glass = (c: Ctx) => c.arc(x, y, inner, 0, TAU);
        const wet = blush ? (single ? by(0.6) : lerpColor(near(look, 335, 0.56), near(look, 5, 0.6), 0.4)) : water;
        pen.form(wet, glass, 0.05, hole);
        const dye = (n: number): [string, string, string] => {
          const base = cycle(dyes, col * 3 + row * 2 + n * 2, hue);
          const mark = distinct(base, [cycle(dyes, col + n * 3 + 1, own[1]), pale, ink], 75);
          const set: [string, string, string] = [base, mark, distinct(base, [cycle(dyes, n + 2, own[2]), mark], 75)];
          return blush ? [lerpColor(base, pink, 0.78), lerpColor(mark, single ? ink : near(look, 345, 0.52), 0.66), lerpColor(set[2], pale, 0.6)] : set;
        };
        const plan = (n: number) => CLOTHS[wrap(col * 7 + row * 5 + n * 3 + Math.floor(own[3] * 20), CLOTHS.length)];
        const kinds = Math.max(2, Math.round(clothesKinds * GARMENTS.length));
        const kind = (n: number) => wrap(col * 3 + row + n * 3 + Math.floor(own[4] * 10), kinds);
        const miens: readonly Mien[] = ['glad', 'loud', 'glad', 'dozy', 'loud', 'dizzy'];

        const line = distinct(wet, [ink, pale], 60);
        pen.clip(glass, () => {
          for (let i = 0; i < 3; i++) pen.arc(lerpColor(wet, pale, 0.22), 0.03, x, y, inner * (0.4 + i * 0.27), own[5] * 6 + i, own[5] * 6 + i + 2.2);
          const inRing = story === 4;
          const count = inRing ? 7 : 6;
          for (let i = 0; i < count; i++) {
            const piece = rolls(cellAt(row, col, 3 + i), 3);
            const angle = ((i + own[6]) / count) * TAU;
            const [px, py] = polar(inner * (inRing ? 0.66 : 0.62 + piece[0] * 0.06), angle, x, y);
            // In the ring all socks dance the same way round
            const turn = inRing ? angle + Math.PI / 2 : angle + Math.PI / 2 + (piece[1] - 0.5) * 1.3;
            pen.at(px, py, (inRing ? 0.52 : 0.69) * drumSize, (p) => drawGarment(p, inRing ? 0 : kind(i), plan(i), dye(i), miens[wrap(i + col, 6)]), turn, false, 0.026);
          }
          const middle = 0.78 * drumSize;
          if (story === 0) pen.at(x, y, middle, (p) => {
            // The rider and his horse
            p.at(0, 0.12, 1, (q) => drawGarment(q, 2, plan(8), dye(8), 'dizzy'), 0.5, false, 0.02);
            p.at(-0.1, -0.34, 0.62, (q) => {
              stick(q, line, [0, 0.02], [0.3, 0.1], [0.42, 0.3]);
              drawGarment(q, 0, plan(9), dye(10), 'loud');
              stick(q, line, [-0.2, 0], [-0.44, -0.24], [-0.34, -0.5]);
              q.poly(red, [[-0.34, -0.5], [-0.62, -0.62], [-0.36, -0.74]]);
              q.line(line, 0.04, [-0.34, -0.42], [-0.36, -0.78]);
            }, -0.14, false, 0.03);
          }, 0, false, 0.02);
          else if (story === 1) pen.at(x, y, middle * 1.12, (p) => {
            drawGarment(p, 1, plan(8), dye(8), 'loud');
            for (const s of [-1, 1]) for (const k of [0, 1]) p.arc(suds, 0.032, s * 0.56, -0.6, 0.18 + k * 0.08, s > 0 ? -1.2 : Math.PI + 0.1, s > 0 ? -0.1 : Math.PI + 1.2);
          }, (own[7] - 0.5) * 0.3, false, 0.02);
          else if (blush) pen.at(x, y, middle * 0.98, (p) => drawGarment(p, 0, 'stripes', [red, red, red], 'glad'), (own[7] - 0.5) * 0.6, false, 0.02);
          else if (story === 4) pen.at(x, y, middle * 0.8, (p) => {
            stick(p, line, [-0.44, 0], [-0.64, -0.1], [-0.6, -0.36]);
            stick(p, line, [0.44, 0], [0.64, 0.1], [0.62, 0.34]);
            stick(p, line, [-0.14, 0.26], [-0.2, 0.56]);
            stick(p, line, [0.14, 0.26], [0.32, 0.42], [0.22, 0.56]);
            drawGarment(p, 4, plan(8), dye(8), 'loud');
          }, -0.16, false, 0.02);
          else pen.at(x, y, middle, (p) => drawGarment(p, kind(9), plan(8), dye(8), story === 5 ? 'dozy' : 'glad'), (own[7] - 0.5) * 1.2, false, 0.02);
          // Suds below the glass
          for (let i = 0; i < 12; i++) {
            const a = 0.35 + (i / 11) * 2.45;
            const roll = rolls(cellAt(row, col, 30), 12)[i];
            if (roll < foam * 1.4) bubble(...polar(inner * (0.93 + (i % 2) * 0.05), a, x, y), (0.07 + roll * 0.05) * drumSize);
          }
        });
        if (story === 3) pen.at(x + 0.2, y + 0.16, 0.72 * drumSize, (p) => {
          // Hello? The button would like to get out
          const color = distinct(water, [single ? pale : near(look, 45, 0.76), pale], 80);
          const rim = deep(look, color, 0.25);
          for (const a of [-2.5, -2.05, -1.6]) p.line(suds, 0.04, polar(0.2, a, -0.5, -0.46), polar(0.34, a, -0.5, -0.46));
          stick(p, line, [0.3, 0.1], [0.5, 0.24], [0.44, 0.42]);
          for (const s of [-1, 1]) stick(p, line, [s * 0.14, 0.3], [s * 0.18, 0.56]);
          p.ball(rim, 0, 0, 0.4);
          p.ball(color, 0, 0, 0.32, 0.32, 0, 0.012);
          for (const [hx, hy] of [[-0.08, -0.17], [0.08, -0.17], [-0.08, 0.15], [0.08, 0.15]]) p.disc(hole, hx, hy, 0.042);
          drawFace(p, color, 0, 0, 'loud');
          stick(p, line, [-0.3, -0.08], [-0.44, -0.12], [-0.46, -0.36]);
        }, -0.1, false, 0.03);
        // The glass shines
        pen.arc(withAlpha(suds, 0.62), 0.055, x, y, inner * 0.88, 3.5, 4.25);
        pen.arc(withAlpha(suds, 0.62), 0.055, x, y, inner * 0.88, 4.42, 4.56);
        // Hinge and handle
        pen.box(steel, x + R * 0.93, y - 0.16, 0.1, 0.32, 0.03);
      }
    }
    ctx.restore();
  },
};
