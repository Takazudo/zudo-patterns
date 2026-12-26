import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.6, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'couples', label: 'Couples (some to all frames)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'frames', label: 'Frames (straight to slanted)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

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

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Poses for people ─────────

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};
const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Print. Colours sit a little beside their lines, and shadows are coarse dots. ─────────

interface Press {
  look: Look;
  paper: string;
  red: string;
  /** Size of the print dots in drawing units of the page */
  dot: number;
  /** How far the colours slip, in drawing units of the page */
  slip: Dot;
  /** Size of one page unit in pixels */
  page: number;
}

/** A form with its colour printed beside the line. `tone` adds dots on its lower side. */
function cut(pen: Pen, press: Press, color: string, trace: (c: Ctx) => void, tone?: string, area: Area = [-1.6, -1.6, 1.6, 2.8]) {
  const { ctx, pixel } = pen;
  const k = press.page / pixel;
  ctx.save();
  ctx.translate(press.slip[0] * k, press.slip[1] * k);
  pen.form(color, trace, 0);
  if (tone) pen.clip(trace, () => {
    const [x0, y0, x1, y1] = area;
    screenTone(pen, tone, area, (x, y) => mix(-0.32, 0.62, (0.42 * (x1 - x)) / (x1 - x0) + (0.62 * (y - y0)) / (y1 - y0)), press.dot * k);
  });
  ctx.restore();
  pen.stroke(press.look.ink, 0.017 * k, trace);
}
const blobOf = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);
const polyOf = (points: readonly Dot[]) => (c: Ctx) => {
  points.forEach((point, i) => c[i ? 'lineTo' : 'moveTo'](...point));
  c.closePath();
};
const ovalOf = (x: number, y: number, rx: number, ry = rx, turn = 0) => (c: Ctx) => {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};

/** Lips from the front, one unit wide */
function lips(pen: Pen, press: Press, color = press.red) {
  cut(pen, press, color, (c) => {
    c.moveTo(-0.5, 0);
    c.bezierCurveTo(-0.34, -0.12, -0.2, -0.3, -0.1, -0.27);
    c.quadraticCurveTo(0, -0.22, 0, -0.2);
    c.quadraticCurveTo(0, -0.22, 0.1, -0.27);
    c.bezierCurveTo(0.2, -0.3, 0.34, -0.12, 0.5, 0);
    c.bezierCurveTo(0.3, 0.34, -0.3, 0.34, -0.5, 0);
    c.closePath();
  });
  pen.form(deep(press.look, color, 0.72), blobOf([[-0.4, 0], [-0.12, -0.07], [0, -0.04], [0.12, -0.07], [0.4, 0], [0.1, 0.05], [-0.1, 0.05]]), 0);
  pen.limb(light(press.look, color, 0.72), [[-0.24, 0.13], [-0.08, 0.17]], [0.03, 0.03], 0);
  pen.disc(light(press.look, color, 0.72), 0.02, 0.17, 0.03);
}

// ── Heads. A radius of one, they look to the right, and a mouth is close to (1, 0.45). ─────────

type HeadMood = 'kiss' | 'shut' | 'open' | 'smile';
type Comb = 'long' | 'bun' | 'short' | 'curls' | 'bald' | 'bob' | 'plait' | 'baby' | 'quiff';

interface Human {
  skin: string;
  hair: string;
  comb: Comb;
  top: Cloth;
  tops: [string, string, string];
  beard?: boolean;
  glasses?: string;
  crown?: string;
}

function closedEye(pen: Pen, color: string, x: number, y: number, r = 0.19, lashes = true) {
  pen.arc(color, 0.07, x, y, r, 0.12 * Math.PI, 0.9 * Math.PI);
  if (lashes) for (const a of [0.2, 0.45, 0.7]) pen.line(color, 0.05, polar(r, a * Math.PI, x, y), polar(r * 1.55, (a - 0.05) * Math.PI, x, y));
}

function human(pen: Pen, press: Press, who: Human, mood: HeadMood) {
  const { look, red } = press;
  const { skin, hair, comb, top, tops, beard, glasses, crown } = who;
  const baby = comb === 'baby';
  const dots = lerpColor(skin, red, 0.42);
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const shade = deep(look, hair, 0.45);
  const wide: Area = [-1.7, -1.5, 1.3, 1.7];
  // Hair behind
  if (comb === 'long') cut(pen, press, hair, blobOf([[-0.1, -1.25], [-1.0, -0.95], [-1.42, 0], [-1.3, 0.8], [-1.6, 1.6], [-0.9, 1.9], [-0.3, 1.5], [-0.1, 0.4]]), shade, wide);
  else if (comb === 'bob') cut(pen, press, hair, blobOf([[-0.1, -1.24], [-1.1, -0.8], [-1.36, 0.2], [-1.2, 0.98], [-0.4, 1.02], [0, 0.2]]), shade, wide);
  else if (comb === 'bun') cut(pen, press, hair, ovalOf(-0.78, -0.98, 0.46), shade, wide);
  else if (comb === 'plait') for (const [i, [x, y]] of ([[-1.05, 0.5], [-1.2, 0.95], [-1.16, 1.4]] as const).entries()) cut(pen, press, hair, ovalOf(x, y, 0.34 - i * 0.05), shade, wide);
  // Neck and clothes
  if (baby) {
    const suit = blobOf([[-0.5, 0.86], [-1.2, 1.2], [-1.4, 2.4], [0.8, 2.4], [0.7, 1.2], [0.2, 0.92]]);
    clothForm(pen, suit, top, tops, [-1.5, 0.8, 1, 2.5], 0.44, 0.06);
  } else {
    pen.limb(skin, [[-0.3, 0.6], [-0.42, 1.4]], [0.36, 0.42], 0.06);
    clothForm(pen, blobOf([[-0.9, 1.28], [-1.6, 1.6], [-2, 2.9], [0.9, 2.9], [0.72, 1.75], [0.1, 1.32], [-0.4, 1.46]]), top, tops, [-2.1, 1.2, 1, 3], 0.44, 0.06);
  }
  // Face with a nose
  const front: Dot[] = baby
    ? [[0, -1.02], [0.6, -0.86], [0.9, -0.3], [0.88, 0], [1.02, 0.14], [0.94, 0.27], [1.0, 0.5], [0.76, 0.86], [0, 1.04], [-0.72, 0.8], [-1.04, 0.1], [-0.8, -0.7]]
    : [[-0.1, -1.04], [0.5, -0.88], [0.8, -0.42], [0.82, -0.16], [1.12, 0.12], [1.04, 0.24], [0.86, 0.27], [0.94, 0.42], [0.88, 0.6], [0.82, 0.84], [0.5, 1.06], [-0.1, 0.9], [-0.76, 0.66], [-1.02, 0], [-0.84, -0.7]];
  cut(pen, press, skin, blobOf(front), dots, [-1.3, -1.6, 1.8, 1.4]);
  pen.disc(withAlpha(red, 0.5), 0.26, beard ? 0.2 : 0.36, 0.2, 0.16);
  if (beard) cut(pen, press, hair, blobOf([[-0.46, 0.06], [-0.2, 0.36], [0.3, 0.4], [0.62, 0.3], [0.92, 0.28], [0.98, 0.42], [0.92, 0.62], [0.92, 1.1], [0.5, 1.4], [-0.1, 1.2], [-0.56, 0.7]]), shade, wide);
  // Mouth
  if (mood === 'kiss' || mood === 'shut') cut(pen, press, red, blobOf([[0.8, 0.36], [0.98, 0.3], [1.1, 0.39], [1.0, 0.46], [1.1, 0.54], [0.98, 0.63], [0.8, 0.56]]));
  else if (mood === 'open') pen.form(deep(look, red, 0.6), ovalOf(0.72, 0.6, 0.12, 0.19), 0.05);
  else pen.arc(feature, 0.07, 0.62, 0.36, 0.3, 0.15 * Math.PI, 0.72 * Math.PI);
  // Eye, brow, ear
  if (mood === 'open') pen.disc(feature, 0.52, -0.1, 0.1, 0.16);
  else closedEye(pen, feature, 0.5, -0.14);
  if (!baby) pen.curve(comb === 'bald' ? feature : shade, 0.07, mood === 'open' ? [[0.32, -0.46], [0.54, -0.6], [0.74, -0.5]] : [[0.3, -0.36], [0.52, -0.46], [0.74, -0.38]]);
  if (glasses) {
    pen.form(withAlpha(glasses, 0.6), ovalOf(0.54, -0.12, 0.3, 0.28), 0.07);
    pen.line(look.ink, 0.06, [0.24, -0.12], [-0.3, -0.04]);
  }
  // Hair in front
  if (comb === 'long' || comb === 'bun' || comb === 'bob' || comb === 'plait') cut(pen, press, hair, blobOf([[0.72, -0.62], [0.36, -1.08], [-0.24, -1.24], [-0.92, -0.86], [-1.14, -0.1], [-0.86, 0.36], [-0.46, 0.1], [-0.2, -0.34], [0.24, -0.6]]), shade, wide);
  else if (comb === 'short') cut(pen, press, hair, blobOf([[0.8, -0.56], [0.62, -1.02], [-0.1, -1.3], [-0.9, -0.94], [-1.12, -0.1], [-0.8, 0.46], [-0.5, 0.1], [-0.36, -0.34], [0.3, -0.58]]), shade, wide);
  else if (comb === 'quiff') cut(pen, press, hair, blobOf([[0.7, -0.56], [1.1, -0.96], [0.72, -1.42], [-0.1, -1.36], [-0.96, -0.94], [-1.1, -0.04], [-0.72, 0.36], [-0.44, -0.2], [0.2, -0.56]]), shade, wide);
  else if (comb === 'curls') {
    const curls: Dot[] = [[-0.94, 0.3], [-1.12, -0.16], [-0.98, -0.62], [-0.62, -0.98], [-0.12, -1.16], [0.36, -1.04], [0.62, -0.72], [-0.5, -0.5], [0, -0.74], [-0.72, -0.1]];
    for (const [x, y] of curls) cut(pen, press, hair, ovalOf(x, y, 0.36), shade, wide);
    for (const [x, y] of curls) pen.disc(hair, x, y, 0.27);
  } else if (baby) pen.curve(hair, 0.09, [[-0.1, -1.02], [0.12, -1.32], [0.36, -1.24], [0.24, -1.08]]);
  if (comb !== 'curls' && comb !== 'baby' && comb !== 'bald') pen.curve(light(look, hair, 0.5), 0.07, [[-0.8, -0.56], [-0.5, -0.88], [-0.08, -1.0]]);
  pen.form(skin, ovalOf(-0.36, 0.1, 0.17, 0.24, 0.2), 0.06);
  if (crown) cut(pen, press, crown, polyOf([[-0.62, -0.96], [-0.76, -1.66], [-0.34, -1.36], [0.02, -1.84], [0.26, -1.36], [0.66, -1.5], [0.44, -0.9]]));
}

function frog(pen: Pen, press: Press, green: string, crown: string) {
  const { look, red } = press;
  cut(pen, press, green, blobOf([[-0.6, 0.7], [-1.2, 1.3], [-1.3, 2.6], [0.9, 2.6], [0.7, 1.2]]), deep(look, green, 0.4), [-1.6, 0.4, 1.4, 2.8]);
  for (const x of [-0.42, 0.42]) cut(pen, press, green, ovalOf(x, -0.62, 0.42, 0.44));
  cut(pen, press, green, blobOf([[-0.6, -0.56], [0.3, -0.64], [0.96, -0.3], [1.16, 0.3], [0.7, 0.84], [-0.4, 0.92], [-1.14, 0.44], [-1.04, -0.2]]), deep(look, green, 0.4), [-1.5, -1.6, 1.6, 1.4]);
  for (const x of [-0.42, 0.42]) {
    pen.disc(green, x, -0.6, 0.38, 0.38);
    closedEye(pen, look.ink, x, -0.7, 0.24, false);
  }
  pen.curve(look.ink, 0.07, [[-0.7, 0.34], [-0.1, 0.52], [0.6, 0.46], [0.94, 0.36]]);
  cut(pen, press, red, blobOf([[0.84, 0.24], [1.06, 0.14], [1.24, 0.26], [1.12, 0.36], [1.24, 0.48], [1.04, 0.58], [0.84, 0.46]]));
  pen.disc(withAlpha(red, 0.45), -0.7, 0.24, 0.2, 0.16);
  cut(pen, press, crown, polyOf([[-0.36, -0.92], [-0.46, -1.5], [-0.2, -1.24], [0.02, -1.62], [0.22, -1.24], [0.48, -1.5], [0.36, -0.92]]));
}

function dogHead(pen: Pen, press: Press, coat: string, tongue: boolean) {
  const { look, red } = press;
  const dark = deep(look, coat, 0.5);
  cut(pen, press, coat, blobOf([[-0.8, 0.4], [-1.3, 1.4], [-1.3, 2.6], [0.6, 2.6], [0.3, 1.2], [0.2, 0.6]]), dark, [-1.8, 0, 1, 2.8]);
  if (tongue) cut(pen, press, red, blobOf([[0.7, 0.5], [0.9, 0.9], [1.3, 0.82], [1.62, 0.4], [1.78, 0.1], [1.98, 0.22], [1.8, 0.7], [1.36, 1.18], [0.86, 1.2], [0.56, 0.8]]));
  cut(pen, press, coat, blobOf([[-0.7, -0.6], [0, -1.0], [0.6, -0.74], [0.86, -0.3], [1.4, -0.2], [1.6, 0.14], [1.42, 0.5], [0.8, 0.66], [-0.2, 0.76], [-0.9, 0.3]]), dark, [-1.4, -1.8, 2, 1]);
  cut(pen, press, look.ink, ovalOf(1.46, -0.12, 0.22, 0.17));
  cut(pen, press, dark, blobOf([[-0.42, -0.86], [-0.1, -0.5], [-0.24, 0.3], [-0.62, 0.8], [-1.0, 0.4], [-0.92, -0.4]]));
  pen.curve(look.ink, 0.07, [[1.4, 0.2], [1.0, 0.36], [0.6, 0.24]]);
  pen.arc(look.ink, 0.08, 0.46, -0.2, 0.18, Math.PI * 1.1, Math.PI * 1.9);
  pen.box(red, -0.98, 0.98, 1.2, 0.26, 0.1, 0.06);
}

function catHead(pen: Pen, press: Press, coat: string, belly: string, mouse = false) {
  const { look, red } = press;
  const dark = deep(look, coat, 0.45);
  cut(pen, press, coat, blobOf([[-0.6, 0.6], [-1.2, 1.4], [-1.2, 2.6], [0.8, 2.6], [0.7, 1.4], [0.4, 0.6]]), dark, [-1.6, 0.2, 1.2, 2.8]);
  for (const x of [-0.56, 0.4]) {
    if (mouse) {
      cut(pen, press, coat, ovalOf(x - 0.14, -0.86, 0.52));
      pen.disc(light(look, red, 0.4), x - 0.12, -0.84, 0.32);
    } else cut(pen, press, coat, polyOf([[x - 0.42, -0.5], [x - 0.12, -1.5], [x + 0.42, -0.7]]));
  }
  cut(pen, press, coat, mouse ? blobOf([[-0.7, -0.6], [0.2, -0.82], [0.8, -0.3], [1.24, 0.24], [0.9, 0.5], [0.1, 0.76], [-0.8, 0.5], [-1.0, -0.1]]) : ovalOf(0, 0, 1.06, 0.9), dark, [-1.4, -1.6, 1.8, 1.2]);
  if (!mouse) cut(pen, press, belly, ovalOf(0.62, 0.38, 0.44, 0.32));
  const [nx, ny] = mouse ? [1.22, 0.2] : [0.94, 0.2];
  closedEye(pen, distinct(coat, [look.ink, look.pale], 90), 0.44, -0.2, 0.2, false);
  closedEye(pen, distinct(coat, [look.ink, look.pale], 90), -0.24, -0.2, 0.2, false);
  pen.ball(red, nx, ny, 0.13, 0.11, 0, 0.05);
  pen.curve(look.ink, 0.06, [[nx - 0.06, ny + 0.12], [nx - 0.16, ny + 0.3], [nx - 0.4, ny + 0.26]]);
  for (const k of [0, 1, 2]) pen.line(distinct(coat, [look.ink, look.pale], 90), 0.035, [0.4, 0.3 + k * 0.1], [-0.4, 0.2 + k * 0.2]);
}

function birdHead(pen: Pen, press: Press, coat: string, beak: string) {
  const { look } = press;
  const dark = deep(look, coat, 0.45);
  for (const [x, y] of [[-0.5, -1.3], [-0.2, -1.5], [0.12, -1.34]]) cut(pen, press, coat, blobOf([[-0.2, -0.8], [x - 0.12, y], [x + 0.12, y - 0.04], [0.1, -0.8]]));
  cut(pen, press, beak, polyOf([[0.7, -0.14], [1.36, 0.36], [0.66, 0.54]]));
  cut(pen, press, coat, blobOf([[-0.1, -0.98], [0.6, -0.66], [0.86, 0], [0.7, 0.6], [0.9, 1.4], [0.8, 2.6], [-1.6, 2.6], [-1.3, 1.2], [-0.94, 0.4], [-0.84, -0.5]]), dark, [-1.8, -1.2, 1.4, 2.8]);
  pen.line(look.ink, 0.05, [0.84, 0.26], [1.3, 0.36]);
  closedEye(pen, distinct(coat, [look.ink, look.pale], 90), 0.32, -0.14, 0.2);
  cut(pen, press, light(look, coat, 0.45), blobOf([[-1.1, 1.3], [-0.4, 1.2], [0.1, 1.7], [-0.4, 2.3], [-1.3, 2.4]]));
}

function elephantHead(pen: Pen, press: Press, hide: string) {
  const { look } = press;
  const dark = deep(look, hide, 0.35);
  cut(pen, press, hide, blobOf([[-0.6, 0.5], [-1.4, 1.2], [-1.6, 2.6], [0.6, 2.6], [0.4, 1.2]]), dark, [-2, 0.2, 1, 2.8]);
  cut(pen, press, hide, blobOf([[0.2, -0.96], [0.76, -0.5], [1.0, 0.1], [1.46, 0.16], [1.74, -0.1], [1.98, 0.06], [1.84, 0.44], [1.4, 0.66], [0.86, 0.66], [0.3, 0.9], [-0.6, 0.6], [-0.8, -0.3], [-0.5, -0.86]]), dark, [-1.2, -1.8, 2.2, 1.3]);
  cut(pen, press, light(look, hide, 0.24), blobOf([[-0.24, -0.8], [-0.9, -1.1], [-1.5, -0.6], [-1.44, 0.3], [-0.86, 0.84], [-0.4, 0.3]]), dark, [-2, -1.6, 0.6, 1.2]);
  closedEye(pen, look.ink, 0.46, -0.16, 0.18);
  for (const x of [1.06, 1.24, 1.42]) pen.line(dark, 0.045, [x, 0.24], [x + 0.03, 0.42]);
}

function snail(pen: Pen, press: Press, body: string, shell: string, spiral: string) {
  const { look, red } = press;
  cut(pen, press, body, blobOf([[0.9, -0.36], [1.1, 0.1], [0.9, 0.9], [0.5, 1.4], [-1.8, 1.42], [-0.6, 1.0], [0.3, 0.7], [0.4, 0]]));
  for (const [x, dx] of [[0.62, -0.1], [0.92, 0.18]]) {
    pen.line(look.ink, 0.15, [x, -0.2], [x + dx, -0.9]);
    pen.line(body, 0.08, [x, -0.2], [x + dx, -0.9]);
    pen.ball(body, x + dx, -0.94, 0.12, 0.12, 0, 0.06);
  }
  cut(pen, press, shell, ovalOf(-0.6, 0.36, 1.0, 0.96), deep(look, shell, 0.4), [-1.8, -1.4, 0.8, 1.5]);
  pen.stroke(spiral, 0.15, (c) => {
    for (let i = 0; i <= 40; i++) c.lineTo(...polar(0.78 * (1 - i / 46), 0.4 + i * 0.32, -0.6, 0.36));
  });
  closedEye(pen, look.ink, 0.82, 0.02, 0.12, false);
  cut(pen, press, red, ovalOf(1.06, 0.28, 0.1, 0.13));
}

// ── Pairs. A frame is about 1.2 wide and one unit high; the pen stands in its middle. ─────────

const SIZE = 0.31;

interface Frame {
  pen: Pen;
  press: Press;
  paints: readonly string[];
  /** The same people whatever the controls say */
  folk: (k: number, comb: Comb, more?: Partial<Human>) => Human;
  /** Heads by the place of their middle; the one on the right is mirrored */
  head: (x: number, y: number, draw: (pen: Pen) => void, mirror?: boolean, size?: number, turn?: number) => void;
}

function impact(pen: Pen, press: Press, x: number, y: number, r: number, color: string) {
  cut(pen, press, color, starAt(x, y, r, 9, 0.6));
}
const hearts = (pen: Pen, press: Press, list: readonly (readonly [number, number, number])[], color: string) => {
  for (const [x, y, r] of list) cut(pen, press, color, heartAt(x, y, r));
};

const PAIRS: readonly ((frame: Frame) => void)[] = [
  ({ pen, press, folk, head, paints }) => { // Grandmother gets the baby
    head(-0.3, 0.02, (p) => human(p, press, folk(0, 'bun', { hair: lerpColor(press.look.ink, press.look.pale, 0.8), glasses: paints[0] }), 'kiss'), false, 1.05, 0.06);
    head(0.27, 0.12, (p) => human(p, press, folk(1, 'baby'), 'open'), false, 0.88);
    hearts(pen, press, [[0.02, -0.36, 0.07], [0.18, -0.42, 0.045]], press.red);
  },
  ({ pen, press, folk, head, paints }) => { // The noses meet first
    impact(pen, press, 0, -0.02, 0.3, paints[1 % paints.length]);
    head(-0.345, 0.02, (p) => human(p, press, folk(0, 'long'), 'kiss'));
    head(0.345, 0.02, (p) => human(p, press, folk(1, 'quiff'), 'kiss'), true);
    for (const a of [-2.1, -1.57, -1.04]) pen.line(press.look.ink, 0.018, polar(0.12, a, 0, -0.02), polar(0.2, a, 0, -0.02));
  },
  ({ press, folk, head, paints, pen }) => { // The frog waits with shut eyes
    head(-0.33, 0.12, (p) => frog(p, press, near(press.look, 130, 0.56), near(press.look, 46, 0.76)), false, 0.96);
    head(0.38, -0.02, (p) => human(p, press, folk(0, 'long', { crown: near(press.look, 46, 0.76) }), 'open'), true, 0.92, 0.1);
    for (const [x, y] of [[-0.12, -0.4], [0.02, -0.44]]) pen.disc(paints[0], x, y, 0.022);
  },
  ({ pen, press, folk, head }) => { // The fish kisses the glass
    const { look } = press;
    const [fishX, water] = [-0.27, light(look, near(look, 200, 0.7), 0.3)];
    cut(pen, press, water, ovalOf(fishX, 0.08, 0.35, 0.34));
    head(fishX - 0.02, 0.06, (p) => {
      const coat = near(look, 20, 0.58);
      cut(p, press, coat, blobOf([[-0.6, 0], [-1.0, -0.42], [-0.92, 0], [-1.0, 0.46]]));
      cut(p, press, coat, blobOf([[0, -0.52], [0.6, -0.36], [0.9, 0.04], [0.6, 0.42], [0, 0.54], [-0.7, 0.04]]), deep(look, coat, 0.4), [-1.2, -0.9, 1.2, 0.7]);
      cut(p, press, press.red, ovalOf(0.94, 0.06, 0.13, 0.19));
      closedEye(p, look.ink, 0.46, -0.08, 0.14, false);
      p.curve(light(look, coat, 0.6), 0.06, [[0.1, -0.3], [0.2, 0], [0.08, 0.32]]);
    });
    cut(pen, press, water, blobOf([[fishX - 0.26, -0.24], [fishX, -0.2], [fishX + 0.26, -0.24], [fishX, -0.28]]));
    pen.arc(look.pale, 0.03, fishX, 0.08, 0.29, Math.PI * 1.05, Math.PI * 1.3);
    for (const [x, y] of [[-0.16, -0.12], [-0.1, -0.2]]) pen.ball(look.pale, x, y, 0.022, 0.022, 0, 0.01);
    head(0.38, 0.0, (p) => human(p, press, folk(0, 'bob'), 'kiss'), true, 0.96);
  },
  ({ pen, press, folk, head }) => { // The dog does it to the whole street
    const { look } = press;
    for (const [i, x] of [0.52, 0.3].entries()) head(x, -0.08 + i * 0.12, (p) => {
      human(p, press, folk(i, i ? 'short' : 'curls', { beard: i === 1 }), i ? 'open' : 'smile');
      p.limb(withAlpha(near(look, 200, 0.8), 0.8), [[0.1, 0.5], [0.4, 0.1], [0.5, -0.3]], [0.14, 0.16, 0.12], 0);
    }, true, 0.86);
    head(-0.36, 0.04, (p) => dogHead(p, press, near(look, 30, 0.6), true), false, 0.98);
    for (const [x, y] of [[-0.02, -0.3], [0.05, -0.38], [-0.06, -0.42]]) pen.ball(light(look, near(look, 200, 0.7), 0.3), x, y, 0.02, 0.03, 0.4, 0.012);
  },
  ({ pen, press, folk, head, paints }) => { // This one has missed
    head(-0.4, 0.14, (p) => human(p, press, folk(0, 'plait'), 'shut'), false, 0.92);
    head(0.4, 0.3, (p) => human(p, press, folk(1, 'short'), 'open'), true, 0.86, 0.3);
    for (const k of [-1, 0, 1]) pen.line(press.look.ink, 0.016, [-0.12 + Math.abs(k) * 0.05, -0.2 + k * 0.06], [0.06, -0.24 + k * 0.06]);
    pen.at(0.26, -0.28, 0.34, (p) => lips(p, press), -0.24, false, 0.05);
    pen.disc(paints[0], -0.02, 0.0, 0.016);
  },
  ({ pen, press, head, paints }) => { // Two birds
    head(-0.38, 0.0, (p) => birdHead(p, press, paints[0], near(press.look, 40, 0.7)), false, 0.98);
    head(0.38, 0.0, (p) => birdHead(p, press, paints[1 % paints.length], near(press.look, 40, 0.7)), true, 0.98);
    hearts(pen, press, [[0, -0.28, 0.1], [-0.12, -0.42, 0.045], [0.13, -0.44, 0.045]], press.red);
  },
  ({ pen, press, head }) => { // A cat and a mouse
    const { look } = press;
    head(-0.32, -0.04, (p) => catHead(p, press, near(look, 26, 0.56), look.pale), false, 1.06, 0.1);
    head(0.33, 0.16, (p) => catHead(p, press, lerpColor(look.ink, look.pale, 0.66), look.pale, true), true, 0.66);
    hearts(pen, press, [[0.18, -0.34, 0.08], [0.34, -0.24, 0.05]], press.red);
  },
  ({ pen, press, folk, head, paints }) => { // Father and daughter
    head(-0.34, -0.06, (p) => human(p, press, folk(0, 'short', { beard: true }), 'kiss'), false, 1.04, 0.16);
    head(0.27, 0.16, (p) => human(p, press, folk(1, 'curls'), 'smile'), true, 0.8);
    hearts(pen, press, [[0.24, -0.34, 0.06]], paints[0]);
  },
  ({ pen, press, folk, head, paints }) => { // Married for sixty years
    const grey = lerpColor(press.look.ink, press.look.pale, 0.78);
    head(-0.345, 0.02, (p) => human(p, press, folk(0, 'bald', { hair: grey, beard: true, glasses: paints[1 % paints.length] }), 'kiss'));
    head(0.345, 0.02, (p) => human(p, press, folk(1, 'bun', { hair: grey, glasses: paints[2 % paints.length] }), 'kiss'), true);
    hearts(pen, press, [[0, -0.32, 0.085]], press.red);
  },
  ({ pen, press, folk, head, paints }) => { // An elephant's kiss
    head(-0.38, 0.0, (p) => elephantHead(p, press, light(press.look, toned(press.look, paints[0], 0.62), 0.24)), false, 0.96);
    head(0.4, 0.08, (p) => human(p, press, folk(0, 'plait'), 'smile'), true, 0.84);
    impact(pen, press, 0.17, -0.24, 0.07, near(press.look, 46, 0.78));
  },
  ({ pen, press, head, paints }) => { // Snails have time
    head(-0.36, 0.0, (p) => snail(p, press, near(press.look, 40, 0.72), paints[0], press.look.pale), false, 1.02);
    head(0.36, 0.0, (p) => snail(p, press, near(press.look, 110, 0.7), paints[1 % paints.length], press.look.pale), true, 1.02);
    hearts(pen, press, [[0, -0.36, 0.06]], press.red);
  },
  ({ pen, press, folk, head, paints }) => { // Two friends, on the cheek
    head(0.2, 0.04, (p) => human(p, press, folk(1, 'bob'), 'smile'), false, 0.98);
    head(-0.32, 0.02, (p) => human(p, press, folk(0, 'curls'), 'kiss'), false, 0.98);
    hearts(pen, press, [[-0.04, -0.38, 0.05], [0.1, -0.44, 0.035]], paints[1 % paints.length]);
  },
  ({ pen, press, folk, head }) => { // Two gentlemen
    head(-0.345, 0.02, (p) => human(p, press, folk(0, 'quiff'), 'kiss'));
    head(0.345, 0.02, (p) => human(p, press, folk(1, 'bald', { beard: true }), 'kiss'), true);
    hearts(pen, press, [[0, -0.34, 0.09], [0.13, -0.42, 0.045]], press.red);
  },
];

/** Frames without a pair: what flies through the page */
const EXTRAS: readonly ((frame: Frame) => void)[] = [
  ({ pen, press }) => pen.at(0, 0, 0.92, (p) => lips(p, press), -0.12, false, 0.03),
  ({ pen, press, paints }) => {
    impact(pen, press, 0, 0, 0.5, paints[1 % paints.length]);
    cut(pen, press, press.red, heartAt(0, 0.0, 0.25), deep(press.look, press.red, 0.4), [-0.6, -0.6, 0.6, 0.4]);
  },
  ({ pen, press }) => {
    for (const [i, x] of [-0.38, 0, 0.38].entries()) pen.at(x, 0.24 - i * 0.24, 0.3 + i * 0.06, (p) => lips(p, press), -0.4 + i * 0.1, false, 0.05);
    for (const k of [0, 1]) pen.line(press.look.ink, 0.016, [-0.6, 0.36 + k * 0.08], [-0.46, 0.3 + k * 0.08]);
  },
];

// scheme-mode: semantic — bg for the paper, foregrounds for the inks
export const dottyComicKisses: PatternGenerator = {
  name: 'dotty-comic-kisses',
  displayName: 'Dotty Comic Kisses',
  description:
    'A comic page full of kisses in coarse print dots: grandmother gets the baby, a frog waits with shut eyes, a fish kisses the glass, two noses meet first, a dog does it to the whole street, and one kiss has missed and flies on.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const couples = getParam(options, paramDefs, 'couples');
    const slanted = getParam(options, paramDefs, 'frames');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 74);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.014);
    const [slideX, slideY, first, step, hueRoll, slipRoll] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const [across, down] = [1.3, 1.1];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const stride = pick([1, 3, 5], step);
    const press: Press = { look, paper: pale, red: near(look, 354, night ? 0.6 : 0.5), dot: 0.05 * dotSize, slip: polar(0.014, slipRoll * TAU), page: unit };
    const combs: readonly Cloth[] = ['stripes', 'dots', 'checks', 'flowers', 'zigzag', 'bands', 'diamonds', 'stars'];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const middle = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.47;
      /** The border left of a frame: its middle, and how much it leans */
      const border = (col: number): Dot => {
        const [move, lean] = rolls(placeAt(row, col, 1), 2);
        return [shift + (col - 0.5) * across + (move - 0.5) * 0.2 * slanted, (lean - 0.5) * 0.34 * slanted];
      };
      for (let col = Math.floor((-halfX - shift) / across) - 1; (col - 1) * across + shift < halfX + 0.2; col++) {
        const [[a, leanA], [b, leanB]] = [border(col), border(col + 1)];
        if (b + 0.4 < -halfX || a - 0.4 > halfX || middle + 0.7 < -halfY || middle - 0.7 > halfY) continue;
        const [gap, high] = [0.026, down / 2 - 0.028];
        const corners: Dot[] = [[a + leanA / 2 + gap, -high], [b + leanB / 2 - gap, -high], [b - leanB / 2 - gap, high], [a - leanA / 2 + gap, high]];
        const serial = col + row * 3;
        const hues = paints.map((_, i) => paints[wrap(i + serial + Math.floor(hueRoll * 7), paints.length)]);
        const [style, extra, flip] = rolls(placeAt(row, col, 2), 3);
        pen.at(0, middle, 1, (at) => {
          const trace = polyOf(corners);
          const hue = hues[0];
          const base = night ? toned(look, hue, 0.3) : light(look, toned(look, hue, 0.78), 0.32);
          const mark = night ? toned(look, hue, 0.46) : toned(look, hue, 0.6);
          at.form(base, trace, 0);
          const center = (a + b) / 2;
          at.clip(trace, () => {
            const area: Area = [a - 0.2, -high, b + 0.2, high];
            const kind = Math.floor(style * 4);
            if (kind === 0) for (let i = 0; i < 14; i++) at.facet(i % 2 ? mark : base, [center, 0], polar(1.4, (i / 14) * TAU, center, 0), polar(1.4, ((i + 1) / 14) * TAU, center, 0));
            else if (kind === 1) screenTone(at, mark, area, (_, y) => 0.12 + (0.5 * (y + high)) / (2 * high), press.dot * 1.5);
            else if (kind === 2) screenTone(at, mark, area, (x, y) => Math.hypot(x - center, y) * 0.78, press.dot * 1.5);
            else drawCloth(at, 'slant', [base, mark, mark], area, 0.2);
            at.at(center, 0, 1, (spot) => {
              const frame: Frame = {
                pen: spot,
                press,
                paints: hues,
                folk: (k, comb, more = {}) => {
                  const [skin, hair, x, y, z, cloth] = rolls(folkAt(row, col, k), 6);
                  const tone = pick(look.skins, skin);
                  return { skin: tone, hair: distinct(tone, [pick([...look.hairs, hues[1 % hues.length], near(look, 20, 0.5)], hair), ...look.hairs, ink], 70), comb, top: pick(combs, cloth), tops: clothColors(look, paints, x, y, z), ...more };
                },
                head: (x, y, draw, mirror = false, size = 1, turn = 0) => spot.at(x, y, SIZE * size, draw, mirror ? -turn : turn, mirror, 0.05),
              };
              if (extra < couples) cycle(PAIRS, serial * stride, first)(frame);
              else cycle(EXTRAS, serial, extra)(frame);
            }, 0, flip < 0.5);
          });
          at.stroke(ink, 0.026, trace);
        });
      }
    }
    ctx.restore();
  },
};
