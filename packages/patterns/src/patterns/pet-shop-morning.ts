import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shelfSize', label: 'Shelf Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'animals', label: 'Animals', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'exercises', label: 'Exercises', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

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

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Animal heads, seen from the front. The head has a radius of one. ─────────

type AnimalKind = 'cat' | 'dog' | 'bear' | 'rabbit' | 'fox' | 'pig' | 'mouse' | 'lion' | 'tiger' | 'frog' | 'owl' | 'sheep' | 'duck' | 'goat' | 'raccoon' | 'elephant' | 'poodle' | 'hedgehog' | 'cow' | 'penguin';

interface Animal {
  kind: AnimalKind;
  coat: string;
  /** Ears, stripes, manes, masks, beaks */
  mark: string;
  /** Muzzle and cheeks */
  belly: string;
}

function animalEyes(pen: Pen, color: string, x: number, y: number, gap: number, mood: Mood, size = 1) {
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh') pen.arc(color, 0.11, x + s * gap, y + 0.07, 0.16 * size, Math.PI + 0.1, TAU - 0.1);
    else if (mood === 'sleep') pen.arc(color, 0.11, x + s * gap, y - 0.06, 0.16 * size, 0.1, Math.PI - 0.1);
    else pen.disc(color, x + s * gap, y, 0.115 * size, 0.155 * size);
  }
}

function animalHead(pen: Pen, { kind, coat, mark, belly }: Animal, face: number, mood: Mood = 'smile') {
  const { look } = pen;
  const x = face * 0.2;
  const dark = (on: string) => distinct(on, [look.ink, look.pale], 90);
  const pink = lerpColor(near(look, 350, 0.66), belly, 0.25);
  const pair = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const mouth = (y: number, wide: number, on: string) => {
    const color = dark(on);
    if (mood === 'laugh' || mood === 'open') {
      pen.form(color, (c) => {
        c.moveTo(x - wide, y);
        c.quadraticCurveTo(x, y + 0.1, x + wide, y);
        c.quadraticCurveTo(x, y + wide * 2.4, x - wide, y);
      }, 0);
      pen.disc(pink, x, y + wide * 0.86, wide * 0.4, wide * 0.24);
    } else pair((s) => pen.arc(color, 0.075, x + s * wide * 0.5, y, wide * 0.5, 0.15, Math.PI - 0.15));
  };
  const snout = (y: number, rx: number, ry: number, nose = dark(belly), gap = 0.36) => {
    pen.disc(belly, x, y, rx, ry);
    pen.disc(nose, x, y - ry * 0.42, 0.17, 0.12);
    mouth(y + ry * 0.12, 0.24, belly);
    animalEyes(pen, dark(coat), x, -0.1, gap, mood);
  };
  const pointed = (wide: number, high: number, inner: string) => pair((s) => {
    pen.poly(coat, [[s * 0.95, -0.2], [s * wide, -high], [s * 0.16, -0.78]]);
    pen.facet(inner, [s * 0.8, -0.5], [s * (wide - 0.06), -high + 0.3], [s * 0.4, -0.78]);
  });
  const round = (r: number, far: number, inner: string) => pair((s) => {
    pen.ball(coat, s * far, -0.7, r);
    pen.disc(inner, s * far, -0.68, r * 0.56);
  });
  if (kind === 'cat' || kind === 'tiger') {
    if (kind === 'cat') pointed(0.86, 1.4, pink);
    else round(0.36, 0.72, belly);
    pen.ball(coat, 0, 0, 1.06, 0.92);
    for (const k of [-1, 0, 1]) pen.poly(mark, [[k * 0.26 - 0.09, -0.86], [k * 0.26 + 0.09, -0.86], [k * 0.2, -0.46]], 0);
    pair((s) => [0.02, 0.32].forEach((y) => pen.facet(mark, [s * 1.03, y - 0.1], [s * 1, y + 0.1], [s * 0.66, y + 0.02])));
    snout(0.36, 0.48, 0.34, pink);
  } else if (kind === 'dog') {
    pen.ball(coat, 0, 0, 0.98, 0.96);
    pen.disc(mark, 0.4, -0.18, 0.36, 0.42);
    snout(0.38, 0.52, 0.42);
    pair((s) => pen.blob(mark, [[s * 0.56, -0.84], [s * 1.06, -0.66], [s * 1.3, 0.1], [s * 1.06, 0.58], [s * 0.84, 0.1]]));
  } else if (kind === 'bear' || kind === 'mouse') {
    if (kind === 'bear') round(0.36, 0.72, belly);
    else round(0.62, 0.92, pink);
    pen.ball(coat, 0, 0, 1, 0.94);
    snout(0.34, 0.46, 0.38, kind === 'mouse' ? pink : undefined);
    if (kind === 'mouse') pair((s) => [0, 1].forEach((k) => pen.line(dark(coat), 0.04, [x + s * 0.5, 0.28 + k * 0.12], [x + s * 1.06, 0.16 + k * 0.26])));
  } else if (kind === 'rabbit') {
    pair((s) => pen.at(s * 0.4, -0.8, 1, (p) => {
      p.ball(coat, 0, -0.56, 0.27, 0.82);
      p.disc(pink, 0, -0.5, 0.13, 0.58);
    }, s * 0.16));
    pen.ball(coat, 0, 0, 0.94, 0.92);
    snout(0.34, 0.42, 0.32, pink);
    pen.flat(look.pale, x - 0.1, 0.5, 0.2, 0.18, 0.04);
  } else if (kind === 'fox') {
    pointed(0.92, 1.42, look.ink);
    pen.blob(coat, [[0, -0.86], [0.76, -0.62], [1.12, 0.06], [0.62, 0.56], [0, 0.96], [-0.62, 0.56], [-1.12, 0.06], [-0.76, -0.62]]);
    pair((s) => pen.blob(belly, [[s * 1.02, 0.1], [s * 0.6, 0.12], [x + s * 0.12, 0.5], [x, 0.9], [s * 0.58, 0.54]], 0));
    pen.disc(look.ink, x, 0.72, 0.17, 0.14);
    animalEyes(pen, dark(coat), x, -0.02, 0.38, mood);
  } else if (kind === 'pig') {
    pair((s) => pen.poly(mark, [[s * 0.9, -0.4], [s * 0.98, -1.12], [s * 0.3, -0.82]]));
    pen.ball(coat, 0, 0, 1.02, 0.94);
    pen.ball(mark, x, 0.24, 0.4, 0.29, 0, 0.06);
    pair((s) => pen.disc(dark(mark), x + s * 0.14, 0.24, 0.07, 0.11));
    mouth(0.6, 0.2, coat);
    animalEyes(pen, dark(coat), x, -0.18, 0.42, mood);
  } else if (kind === 'lion' || kind === 'hedgehog') {
    const n = kind === 'lion' ? 12 : 17;
    if (kind === 'lion') {
      for (let i = 0; i < n; i++) pen.ball(mark, ...polar(1.14, (i / n) * TAU), 0.42);
      pen.disc(mark, 0, 0, 1.2);
      round(0.3, 0.7, belly);
    } else pen.poly(mark, Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? 1.02 : 1.46, (i / n) * Math.PI, 0, -0.08)));
    pen.ball(coat, 0, 0.08, 0.9, 0.86);
    snout(0.4, 0.42, 0.34);
  } else if (kind === 'frog') {
    pair((s) => {
      pen.ball(coat, s * 0.52, -0.66, 0.4);
      if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(dark(coat), 0.1, s * 0.52, -0.62, 0.2, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
      else {
        pen.disc(belly, s * 0.52, -0.7, 0.27);
        pen.disc(dark(belly), s * 0.52 + x * 0.4, -0.7, 0.13, 0.17);
      }
    });
    pen.ball(coat, 0, 0.1, 1.14, 0.8);
    pen.disc(belly, 0, 0.62, 0.7, 0.24);
    pen.stroke(dark(coat), 0.09, (c) => {
      c.moveTo(-0.7, 0.14);
      c.quadraticCurveTo(0, 0.62, 0.7, 0.14);
    });
    if (mood === 'open' || mood === 'laugh') pen.disc(dark(coat), 0, 0.4, 0.3, 0.2);
  } else if (kind === 'owl' || kind === 'penguin') {
    if (kind === 'owl') pair((s) => pen.poly(mark, [[s * 0.92, -0.3], [s * 0.86, -1.2], [s * 0.2, -0.82]]));
    pen.ball(coat, 0, 0, 1, 0.96);
    pair((s) => pen.disc(belly, x + s * 0.4, 0.02, 0.45, 0.5));
    animalEyes(pen, dark(belly), x, 0, 0.36, mood, 1.25);
    pen.poly(near(look, 38, 0.66), [[x - 0.18, 0.18], [x + 0.18, 0.18], [x, 0.56]], 0.05);
  } else if (kind === 'sheep' || kind === 'goat' || kind === 'cow') {
    if (kind !== 'sheep') pair((s) => pen.limb(lerpColor(look.pale, look.ink, 0.2), kind === 'cow' ? [[s * 0.5, -0.66], [s * 0.86, -0.94], [s * 0.8, -1.3]] : [[s * 0.26, -0.7], [s * 0.4, -1.3], [s * 0.86, -1.6]], [0.17, 0.13, 0.04]));
    pair((s) => pen.ball(kind === 'sheep' ? coat : mark, s * 1.02, -0.12, 0.36, 0.2, s * 0.4));
    pen.blob(coat, [[0, -0.86], [0.72, -0.62], [0.74, 0.1], [0.5, 0.86], [0, 1.02], [-0.5, 0.86], [-0.74, 0.1], [-0.72, -0.62]]);
    if (kind === 'cow') pen.disc(mark, -0.4, -0.3, 0.32, 0.4);
    pen.ball(kind === 'cow' ? pink : belly, x, 0.66, kind === 'cow' ? 0.56 : 0.36, 0.34, 0, 0.05);
    pair((s) => pen.disc(dark(belly), x + s * 0.17, 0.6, 0.065, 0.08));
    pen.arc(dark(belly), 0.07, x, 0.66, 0.2, 0.3, Math.PI - 0.3);
    if (kind === 'sheep') for (const [wx, wy, r] of [[-0.6, -0.68, 0.38], [0.6, -0.68, 0.38], [0, -0.92, 0.46]]) pen.ball(mark, wx, wy, r);
    if (kind === 'goat') pen.limb(mark, [[x, 0.96], [x, 1.5]], [0.2, 0.04]);
    animalEyes(pen, dark(coat), x, -0.06, 0.38, mood);
  } else if (kind === 'duck') {
    pen.limb(coat, [[0, -0.8], [0.06, -1.1], [0.26, -1.22]], [0.1, 0.08, 0.03]);
    pen.ball(coat, 0, 0, 0.92, 0.96);
    pen.ball(mark, x * 1.3, 0.3, 0.5, 0.24, 0, 0.07);
    pen.line(dark(mark), 0.06, [x * 1.3 - 0.4, 0.32], [x * 1.3 + 0.4, 0.32]);
    animalEyes(pen, dark(coat), x, -0.16, 0.36, mood);
  } else if (kind === 'raccoon') {
    pointed(0.84, 1.16, belly);
    pen.ball(coat, 0, 0, 1.06, 0.9);
    pair((s) => {
      pen.disc(belly, x + s * 0.44, -0.26, 0.42, 0.3);
      pen.disc(mark, x + s * 0.44, -0.02, 0.4, 0.27, s * 0.5);
    });
    snout(0.4, 0.36, 0.32);
    animalEyes(pen, dark(mark), x, -0.06, 0.4, mood);
  } else if (kind === 'elephant') {
    pair((s) => {
      pen.blob(coat, [[s * 0.6, -0.72], [s * 1.36, -0.9], [s * 1.74, -0.1], [s * 1.3, 0.62], [s * 0.7, 0.3]]);
      pen.blob(pink, [[s * 0.8, -0.5], [s * 1.3, -0.62], [s * 1.5, -0.08], [s * 1.2, 0.36], [s * 0.84, 0.16]], 0);
    });
    pen.ball(coat, 0, -0.1, 0.92, 0.9);
    pen.limb(coat, [[x, 0.1], [x, 0.9], [x + 0.2, 1.4], [x + 0.56, 1.36]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.5, 0.76, 1.02]) pen.line(deep(look, coat, 0.35), 0.06, [x - 0.16, y], [x + 0.16, y]);
    animalEyes(pen, dark(coat), x, -0.18, 0.46, mood);
  } else {
    pair((s) => [[0.98, -0.2], [1.12, 0.2], [1.02, 0.58]].forEach(([ex, ey]) => pen.ball(mark, s * ex, ey, 0.36)));
    pen.ball(coat, 0, 0.1, 0.84, 0.88);
    for (const [tx, ty, r] of [[-0.44, -0.74, 0.4], [0.44, -0.74, 0.4], [0, -1.1, 0.5]]) pen.ball(mark, tx, ty, r);
    snout(0.44, 0.38, 0.34);
  }
}

/** Colours for an animal. `roll` chooses between two coats where a kind has them. */
function animalOf(look: Look, kind: AnimalKind, roll = 0): Animal {
  const tone = (hue: number, level: number, gray = 0) => lerpColor(near(look, hue, level), lerpColor(look.ink, look.pale, level), gray);
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.4);
  const table: Record<AnimalKind, readonly (readonly [string, string, string])[]> = {
    cat: [[tone(30, 0.66), tone(22, 0.44), white], [tone(230, 0.3, 0.5), tone(230, 0.16, 0.5), tone(230, 0.8, 0.6)]],
    dog: [[tone(34, 0.78), tone(24, 0.34), white], [white, tone(24, 0.36), white]],
    bear: [[tone(24, 0.4), tone(24, 0.3), tone(32, 0.8)], [tone(30, 0.62), tone(24, 0.4), tone(36, 0.88)]],
    rabbit: [[tone(30, 0.8, 0.5), tone(24, 0.5), white], [tone(24, 0.52, 0.2), tone(24, 0.4), white]],
    fox: [[tone(18, 0.52), look.ink, white], [tone(26, 0.6), look.ink, white]],
    pig: [[tone(350, 0.78), tone(350, 0.62), white], [tone(12, 0.76), tone(4, 0.6), white]],
    mouse: [[tone(220, 0.62, 0.7), tone(220, 0.4, 0.6), white], [tone(28, 0.56, 0.2), tone(24, 0.4), white]],
    lion: [[tone(42, 0.74), tone(22, 0.44), white], [tone(38, 0.8), tone(12, 0.4), white]],
    tiger: [[tone(28, 0.64), look.ink, white], [tone(38, 0.72), look.ink, white]],
    frog: [[tone(120, 0.56), tone(120, 0.36), tone(70, 0.86)], [tone(150, 0.46), tone(150, 0.3), tone(60, 0.84)]],
    owl: [[tone(26, 0.42), tone(24, 0.28), tone(40, 0.88)], [tone(220, 0.5, 0.5), tone(220, 0.3, 0.5), white]],
    sheep: [[tone(24, 0.32, 0.3), white, tone(30, 0.6, 0.3)], [tone(34, 0.76, 0.3), tone(34, 0.92, 0.3), white]],
    duck: [[tone(50, 0.84), tone(24, 0.6), white], [white, tone(34, 0.66), white]],
    goat: [[tone(34, 0.84, 0.4), tone(24, 0.46), white], [tone(24, 0.44, 0.2), tone(24, 0.26), tone(34, 0.8)]],
    raccoon: [[tone(220, 0.52, 0.8), look.ink, white], [tone(26, 0.5, 0.5), look.ink, white]],
    elephant: [[tone(215, 0.6, 0.5), tone(215, 0.4, 0.5), white], [tone(280, 0.6, 0.5), tone(280, 0.4, 0.5), white]],
    poodle: [[tone(345, 0.82), tone(345, 0.68), white], [white, tone(210, 0.8, 0.4), white]],
    hedgehog: [[tone(34, 0.8), tone(24, 0.32), white], [tone(30, 0.74), tone(20, 0.4), white]],
    cow: [[white, look.ink, white], [tone(24, 0.46), white, white]],
    penguin: [[lerpColor(look.ink, near(look, 225, 0.3), 0.5), look.ink, white], [tone(215, 0.36), look.ink, white]],
  };
  const [coat, mark, belly] = table[kind][roll < 0.5 ? 0 : 1];
  return { kind, coat, mark, belly };
}

// ── Animals stand upright on y = 0 and are about one unit tall. ─────────

interface Drill {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** How far the upper half leans */
  lean?: number;
  /** How low the body sits */
  low?: number;
}

const DRILLS: readonly Drill[] = [
  { hands: [[-0.2, -1.02], [0.2, -1.02]], feet: [[-0.1, 0], [0.1, 0]] },
  { hands: [[-0.46, -0.6], [0.46, -0.6]], feet: [[-0.2, 0], [0.2, 0]] },
  { hands: [[0.02, -1.08], [0.32, -0.3]], feet: [[-0.16, 0], [0.16, 0]], lean: 0.42 },
  { hands: [[-0.4, -0.84], [0.4, -0.84]], feet: [[-0.3, 0], [0.3, 0]], low: 0.12 },
  { hands: [[-0.42, -0.7], [0.42, -0.7]], feet: [[-0.06, 0], [0.38, -0.16]], lean: -0.16 },
];

function drawCritter(pen: Pen, animal: Animal, { hands, feet, lean = 0, low = 0 }: Drill, mood: Mood, load?: (pen: Pen) => void) {
  const { kind, coat, mark, belly } = animal;
  const hip: Dot = [0, -0.2 + low];
  const chest: Dot = [lean * 0.2, -0.46 + low];
  const head: Dot = [lean * 0.44, -0.7 + low + Math.abs(lean) * 0.06];
  if (kind === 'cat' || kind === 'dog' || kind === 'mouse') pen.limb(kind === 'mouse' ? belly : coat, [[hip[0] + 0.12, hip[1]], [0.34, -0.06], [0.42, -0.24], [0.36, -0.36]], [0.04, 0.034, 0.028, 0.022]);
  else if (kind === 'rabbit' || kind === 'poodle') pen.ball(mark, 0.24, hip[1] - 0.02, 0.08);
  for (const [i, foot] of feet.entries()) {
    const s = i ? 1 : -1;
    pen.limb(coat, [[s * 0.11, hip[1]], elbow([s * 0.11, hip[1]], foot, 0.14, 0.12, s), foot], [0.075, 0.062, 0.05]);
    pen.ball(kind === 'duck' ? mark : belly, foot[0] + s * 0.035, foot[1] - 0.025, 0.085, 0.045);
  }
  const reach = (i: 0 | 1) => {
    const s = i ? 1 : -1;
    const from: Dot = [chest[0] + s * 0.14, chest[1]];
    pen.limb(coat, [from, elbow(from, hands[i], 0.26, 0.24, -s), hands[i]], [0.058, 0.05, 0.045]);
    pen.ball(coat, hands[i][0], hands[i][1], 0.055);
  };
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 22 }, (_, i) => polar(i % 2 ? 0.25 : 0.35, Math.PI * 0.86 + (i / 21) * Math.PI * 1.28, (hip[0] + chest[0]) / 2, (hip[1] + chest[1]) / 2)));
  pen.blob(coat, [[chest[0] - 0.15, chest[1] - 0.08], [chest[0] + 0.15, chest[1] - 0.08], [0.22, hip[1] - 0.06], [0.14, hip[1] + 0.09], [-0.14, hip[1] + 0.09], [-0.22, hip[1] - 0.06]]);
  pen.disc(belly, (hip[0] + chest[0]) / 2, (hip[1] + chest[1]) / 2 + 0.05, 0.12, 0.15, lean * 0.4);
  reach(0);
  reach(1);
  pen.at(head[0], head[1], 0.2, (p) => animalHead(p, animal, 0, mood), lean * 0.7, false, 0.1);
  load?.(pen);
}

function drawParrot(pen: Pen, body: string, wing: string, belly: string, beak: string) {
  const { ink, pale } = pen.look;
  pen.poly(wing, [[-0.1, -0.24], [0.06, -0.24], [0.02, 0.24], [-0.08, 0.28], [-0.16, 0.2]]);
  pen.blob(wing, [[-0.12, -0.56], [-0.44, -0.72], [-0.62, -0.6], [-0.5, -0.46], [-0.18, -0.3]]);
  pen.blob(body, [[-0.02, -1.0], [0.18, -0.9], [0.2, -0.66], [0.22, -0.34], [0, -0.16], [-0.2, -0.34], [-0.2, -0.7], [-0.16, -0.92]]);
  pen.disc(belly, 0.04, -0.42, 0.12, 0.17);
  for (const k of [-1, 0, 1]) pen.limb(k ? wing : belly, [[-0.02, -0.96], [k * 0.07 - 0.04, -1.14]], [0.035, 0.022]);
  pen.disc(pale, 0.09, -0.78, 0.085, 0.09);
  pen.disc(ink, 0.11, -0.79, 0.034, 0.044);
  pen.blob(beak, [[0.16, -0.86], [0.34, -0.84], [0.38, -0.7], [0.26, -0.74], [0.17, -0.74]]);
  pen.blob(beak, [[0.17, -0.71], [0.27, -0.69], [0.24, -0.6], [0.16, -0.64]]);
  pen.limb(wing, [[0.1, -0.54], [0.34, -0.62], [0.48, -0.86]], [0.09, 0.08, 0.04]);
  for (const x of [-0.06, 0.08]) pen.limb(beak, [[x, -0.18], [x, 0.02]], [0.03, 0.036], 0.02);
}

function drawTortoise(pen: Pen, skin: string, shell: string, mark: string) {
  const { ink } = pen.look;
  pen.ball(shell, 0, -0.32, 0.36, 0.34);
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.12, -0.1], [s * 0.16, -0.03]], [0.08, 0.07]);
    // One arm is up already
    pen.limb(skin, s > 0 ? [[0.18, -0.44], [0.36, -0.6], [0.38, -0.78]] : [[-0.18, -0.4], [-0.32, -0.26]], s > 0 ? [0.06, 0.055, 0.05] : [0.06, 0.05]);
  }
  pen.ball(mark, 0, -0.3, 0.24, 0.27);
  for (const y of [-0.42, -0.3, -0.18]) pen.line(shell, 0.018, [-0.2, y], [0.2, y]);
  pen.limb(skin, [[0, -0.52], [0, -0.7]], [0.075, 0.075]);
  pen.ball(skin, 0, -0.78, 0.15, 0.14);
  for (const s of [-1, 1]) pen.disc(ink, s * 0.055, -0.8, 0.018, 0.026);
  pen.arc(ink, 0.018, 0, -0.76, 0.06, 0.3, Math.PI - 0.3);
}

const WIDE = 0.86;
const HIGH = 1.24;

// scheme-mode: semantic — bg warms the wall, morning light in pale bands, foregrounds for houses, balls and sacks
export const petShopMorning: PatternGenerator = {
  name: 'pet-shop-morning',
  displayName: 'Pet Shop Morning',
  description:
    'Before the shop opens, the animals do gymnastics: the parrot gives the commands, a snake is asked to do only what is possible, the hamsters are already on the tenth round, and a rabbit lifts a carrot.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shelfSize = getParam(options, paramDefs, 'shelfSize');
    const animals = getParam(options, paramDefs, 'animals');
    const exercises = getParam(options, paramDefs, 'exercises');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 76) * shelfSize;
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);

    const by = (level: number) => lerpColor(ink, pale, level);
    const wall = single ? by(night ? 0.16 : 0.76) : near(look, 200, night ? 0.24 : 0.74);
    const sun = single ? by(night ? 0.28 : 0.9) : lerpColor(near(look, 45, night ? 0.44 : 0.9), wall, night ? 0.5 : 0.2);
    const board = single ? by(night ? 0.44 : 0.42) : near(look, 26, 0.44);
    const straw = single ? by(0.84) : near(look, 44, 0.76);
    const wicker = single ? by(0.6) : near(look, 32, 0.6);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const orange = single ? by(0.7) : lerpColor(near(look, 5, 0.54), near(look, 45, 0.66), 0.5);
    const green = single ? by(0.34) : near(look, 135, 0.46);
    const bars = single ? by(night ? 0.8 : 0.24) : lerpColor(near(look, 45, night ? 0.72 : 0.4), by(night ? 0.8 : 0.3), 0.3);
    const yellow = nearestHue(look.brights, 45);
    const paints = single ? [by(0.3), by(0.92)] : look.brights.map((color, i) => toned(look, color, color === yellow ? 0.72 : 0.46 + (i % 2) * 0.12));
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Morning comes in at a slant through the shop window
    const step = 1.5;
    const high = halfY + 0.1;
    for (let i = Math.floor((-halfX - halfY * 2) / step) - 1; i * step < halfX + halfY * 2; i++) {
      const x = (i + slideX) * step;
      for (const [dx, w] of [[0, 0.5], [0.62, 0.2]]) pen.facet(sun, [x + dx + high * 0.62, -high], [x + dx + w + high * 0.62, -high], [x + dx + w - high * 0.62, high], [x + dx - high * 0.62, high]);
    }

    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const STORIES = 12;
    const KINDS = ['cat', 'frog', 'dog', 'hedgehog', 'duck', 'mouse', 'poodle', 'rabbit', 'pig', 'sheep'] as const;
    for (let row = Math.floor((-halfY - offY) / HIGH); offY + (row - 1) * HIGH < halfY; row++) {
      const y = offY + row * HIGH;
      if (y < -halfY - 0.2) continue;
      // Everybody on one shelf does the same
      const drill = DRILLS[wrap(row + Math.floor(first * 5), DRILLS.length)];
      const acts: (() => void)[] = [];
      for (let col = Math.floor((-halfX - offX) / WIDE) - 1; offX + col * WIDE < halfX + 0.2; col++) {
        const x = offX + (col + 0.5) * WIDE;
        const own = rolls(cellAt(row, col), 12);
        const story = wrap(col + row * 5 + Math.floor(first * STORIES), STORIES);
        const paint = (n: number) => cycle(paints, col + row * 2 + n, hue);
        const house = wrap(col * 2 + row, 5);
        const accent = distinct(wall, [paint(0), paint(1), ink], 50);
        const here = own[0] < animals || story === 0;
        const joins = own[1] < 0.35 + exercises * 0.65;
        const mirrored = wrap(col, 2) === 1;

        // What stands behind the animal
        const cage = (bent: number) => {
          pen.stroke(bars, 0.03, (c) => {
            c.moveTo(x - 0.36, y);
            c.lineTo(x - 0.36, y - 0.62);
            c.bezierCurveTo(x - 0.36, y - 1.14, x + 0.36, y - 1.14, x + 0.36, y - 0.62);
            c.lineTo(x + 0.36, y);
          });
          for (let i = -2; i <= 2; i++) pen.line(bars, 0.017, [x + i * 0.12, y], [x + i * 0.12, y - 0.99 + Math.abs(i) ** 2 * 0.045]);
          pen.line(bars, 0.022, [x - 0.36, y - 0.6], [x + 0.36, y - 0.6]);
          pen.arc(bars, 0.03, x, y - 1.05, 0.045, 0, TAU);
          pen.box(accent, x - 0.4, y - 0.09, 0.8, 0.09, 0.02);
          // Its door is open
          pen.stroke(bars, 0.02, (c) => {
            c.moveTo(x + 0.36, y - 0.5);
            c.lineTo(x + 0.36 + bent, y - 0.56);
            c.lineTo(x + 0.36 + bent, y - 0.12);
            c.lineTo(x + 0.36, y - 0.09);
          });
        };
        const frontOf = () => {
          if (house === 0) {
            // A basket
            pen.poly(wicker, [[x - 0.37, y - 0.2], [x + 0.37, y - 0.2], [x + 0.3, y], [x - 0.3, y]]);
            for (let i = 0; i < 6; i++) pen.line(deep(look, wicker, 0.35), 0.016, [x - 0.31 + i * 0.125, y - 0.17], [x - 0.27 + i * 0.108, y - 0.02]);
            pen.box(accent, x - 0.4, y - 0.24, 0.8, 0.07, 0.03);
          } else if (house === 1) {
            // A house of glass
            pen.form(withAlpha(white, night ? 0.1 : 0.24), (c) => c.rect(x - 0.38, y - 0.62, 0.76, 0.62), 0);
            pen.stroke(lerpColor(wall, night ? pale : ink, 0.55), 0.024, (c) => c.rect(x - 0.38, y - 0.62, 0.76, 0.62));
            pen.box(green, x - 0.38, y - 0.09, 0.76, 0.09, 0.01);
            for (const k of [-0.3, -0.24]) pen.line(white, 0.022, [x + k, y - 0.32], [x + k + 0.09, y - 0.48]);
          } else if (house === 3) {
            // A cushion
            pen.blob(accent, [[x - 0.36, y - 0.13], [x, y - 0.11], [x + 0.36, y - 0.13], [x + 0.38, y], [x, y + 0.005], [x - 0.38, y]]);
            for (const k of [-0.2, 0, 0.2]) pen.disc(distinct(accent, [white, ink], 60), x + k, y - 0.055, 0.024);
          } else if (house === 4) {
            // A crate with straw
            for (let i = 0; i < 7; i++) pen.line(straw, 0.028, [x - 0.33 + i * 0.1, y - 0.15], [x - 0.36 + i * 0.115, y - 0.26 - (i % 2) * 0.03]);
            pen.box(board, x - 0.38, y - 0.19, 0.76, 0.19, 0.01);
            pen.form(distinct(board, [accent, white], 60), heartAt(x, y - 0.1, 0.05), 0);
          }
        };
        const floor = house === 0 || house === 4 ? y - 0.1 : house === 3 ? y - 0.11 : y - 0.08;
        const critter = (kind: AnimalKind, how: Drill, mood: Mood, size = 0.94, load?: (p: Pen) => void) => {
          const animal = animalOf(look, kind, own[3]);
          const coat = distinct(wall, [animal.coat, lerpColor(animal.coat, white, 0.4), lerpColor(animal.coat, ink, 0.4)], 45);
          pen.at(x, floor, size, (p) => drawCritter(p, { ...animal, coat }, how, mood, load), 0, mirrored, 0.02);
        };

        // Between the houses: sacks, bowls, balls
        const gx = x + WIDE / 2;
        acts.push(() => {
          const ware = Math.floor(own[5] * 4);
          if (ware === 0) pen.at(gx, y - 0.1, 0.1, (p) => {
            const trace = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
            clothForm(p, trace, pick(['stripes', 'dots', 'stars', 'zigzag'] as const, own[6]), clothColors(look, paints, own[7], own[8], own[9]), [-1, -1, 1, 1], 0.6, 0.14);
          }, own[6]);
          else if (ware === 1) {
            pen.poly(paint(2), [[gx - 0.13, y - 0.1], [gx + 0.13, y - 0.1], [gx + 0.1, y], [gx - 0.1, y]]);
            pen.ball(orange, gx, y - 0.11, 0.1, 0.035, 0, 0);
          } else if (ware === 2) {
            pen.blob(straw, [[gx - 0.1, y - 0.28], [gx + 0.1, y - 0.28], [gx + 0.14, y - 0.02], [gx - 0.14, y - 0.02]]);
            pen.poly(paint(3), [[gx - 0.06, y - 0.27], [gx - 0.1, y - 0.36], [gx + 0.1, y - 0.36], [gx + 0.06, y - 0.27]]);
            pen.form(paint(3), heartAt(gx, y - 0.14, 0.05), 0);
          }
        });

        if (story === 0) acts.push(() => {
          // The one with the voice
          const body = distinct(wall, [paint(0), paint(1), ink], 80);
          pen.line(board, 0.045, [x, y], [x, y - 0.2]);
          pen.box(board, x - 0.16, y - 0.04, 0.32, 0.05, 0.01);
          pen.line(board, 0.05, [x - 0.24, y - 0.2], [x + 0.24, y - 0.2]);
          pen.at(x, y - 0.23, 0.86, (p) => {
            drawParrot(p, body, distinct(body, [paint(2), paint(3), pale], 70), straw, orange);
            for (const [a, l] of [[-0.55, 0.16], [-0.15, 0.2], [0.25, 0.16]]) p.line(distinct(wall, [ink, pale]), 0.032, polar(0.2, a, 0.28, -0.76), polar(0.2 + l, a, 0.28, -0.76));
          }, 0, mirrored, 0.022);
        });
        else if (!here) acts.push(() => {
          if (house === 2) cage(0.16);
          else frontOf();
        });
        else if (story === 2) acts.push(() => {
          // Round ten
          const wheel = paint(1);
          pen.poly(board, [[x - 0.26, y], [x - 0.03, y - 0.5], [x + 0.03, y - 0.5], [x + 0.26, y]]);
          pen.disc(lerpColor(wall, wheel, 0.24), x, y - 0.52, 0.42);
          for (let i = 0; i < 8; i++) pen.line(wheel, 0.02, [x, y - 0.52], polar(0.42, (i / 8) * TAU + own[2], x, y - 0.52));
          pen.arc(deep(look, wheel, 0.5), 0.07, x, y - 0.52, 0.43, 0, TAU);
          pen.arc(wheel, 0.045, x, y - 0.52, 0.43, 0, TAU);
          for (const [i, a] of [2.2, 1.0].entries()) {
            const coat = single ? by(i ? 0.6 : 0.9) : i ? near(look, 32, 0.64) : near(look, 40, 0.86);
            const [hx, hy] = polar(0.385, a, x, y - 0.52);
            pen.at(hx, hy, 0.42, (p) => {
              for (const [fx, tx] of [[-0.16, -0.36], [0.16, 0.34]]) p.limb(coat, [[fx, -0.16], [tx, -0.02]], [0.07, 0.05]);
              p.ball(coat, 0, -0.27, 0.31, 0.22, -0.1);
              p.ball(coat, 0.26, -0.42, 0.21, 0.19);
              for (const k of [0.16, 0.34]) p.ball(coat, k, -0.6, 0.06);
              p.disc(white, 0.36, -0.36, 0.09, 0.07);
              p.disc(ink, 0.3, -0.45, 0.028, 0.036);
              p.disc(near(look, 350, 0.5), 0.45, -0.39, 0.026);
            }, a - Math.PI / 2, false, 0.034);
          }
          for (const r of [0.5, 0.57]) pen.arc(distinct(wall, [ink, pale]), 0.02, x, y - 0.52, r, 3.7, 4.4);
        });
        else if (story === 4) acts.push(() => {
          // Arms up! As far as possible
          const skin = distinct(wall, [green, ink], 60);
          const dot = distinct(skin, [straw, pale, ink], 70);
          const spine: Dot[] = [[x - 0.02, y - 0.1], [x + 0.13, y - 0.28], [x - 0.09, y - 0.5], [x + 0.05, y - 0.72], [x, y - 0.94]];
          pen.limb(skin, [[x + 0.3, y - 0.2], [x + 0.1, y - 0.14], ...spine], [0.03, 0.06, 0.075, 0.075, 0.07, 0.065, 0.065]);
          for (const [dx, dy] of [[0.07, -0.28], [0, -0.42], [-0.055, -0.54], [0.02, -0.7]]) pen.facet(dot, [x + dx - 0.04, y + dy], [x + dx, y + dy - 0.045], [x + dx + 0.04, y + dy], [x + dx, y + dy + 0.045]);
          pen.ball(skin, x + 0.03, y - 0.98, 0.13, 0.1);
          for (const k of [-0.02, 0.09]) pen.line(ink, 0.016, [x + k - 0.02, y - 1.0], [x + k + 0.02, y - 1.0]);
          pen.line(near(look, 355, 0.5), 0.018, [x + 0.14, y - 0.96], [x + 0.23, y - 0.97]);
          for (const [dx, dy] of [[-0.18, -1.04], [-0.22, -0.9], [0.2, -1.12]]) pen.blob(single ? pale : near(look, 205, 0.6), [[x + dx, y + dy - 0.05], [x + dx + 0.025, y + dy], [x + dx, y + dy + 0.025], [x + dx - 0.025, y + dy]], 0.01);
          pen.poly(wicker, [[x - 0.37, y - 0.2], [x + 0.37, y - 0.2], [x + 0.3, y], [x - 0.3, y]]);
          for (let i = 0; i < 6; i++) pen.line(deep(look, wicker, 0.35), 0.016, [x - 0.31 + i * 0.125, y - 0.17], [x - 0.27 + i * 0.108, y - 0.02]);
          pen.box(accent, x - 0.4, y - 0.24, 0.8, 0.07, 0.03);
        });
        else if (story === 6) acts.push(() => {
          // The champion
          critter('rabbit', { hands: [[-0.24, -1.02], [0.24, -1.02]], feet: [[-0.24, 0], [0.24, 0]], low: 0.07 }, 'puff', 0.8, (p) => p.at(0, -1.07, 1, (q) => {
            for (const k of [-0.2, 0, 0.2]) q.limb(green, [[-0.46, 0], [-0.66, k * 0.7]], [0.045, 0.05], 0.018);
            q.limb(orange, [[-0.46, 0], [0, 0], [0.62, 0.02]], [0.12, 0.1, 0.018]);
            for (const k of [-0.3, -0.12, 0.14, 0.3]) q.line(deep(look, orange, 0.3), 0.02, [k, -0.05], [k + 0.03, 0.03]);
          }, 0.05));
        });
        else if (story === 8) acts.push(() => {
          // One arm is up. The other follows on Thursday
          pen.at(x, y - 0.02, 0.96, (p) => drawTortoise(p, single ? by(0.7) : near(look, 90, 0.6), distinct(wall, [paint(1), paint(2), ink], 60), straw), 0, mirrored, 0.02);
        });
        else if (story === 10) acts.push(() => {
          // Jumps through nothing at all
          const glass = (c: Ctx) => c.arc(x, y - 0.32, 0.33, -0.98, Math.PI + 0.98);
          pen.form(withAlpha(white, night ? 0.16 : 0.5), glass, 0);
          pen.clip(glass, () => {
            pen.flat(single ? by(0.5) : near(look, 205, 0.6), x - 0.4, y - 0.42, 0.8, 0.5);
            pen.line(green, 0.05, [x - 0.18, y], [x - 0.15, y - 0.14], [x - 0.2, y - 0.28]);
          });
          pen.stroke(lerpColor(wall, night ? pale : ink, 0.6), 0.026, glass);
          pen.arc(lerpColor(wall, night ? pale : ink, 0.45), 0.018, x, y - 0.6, 0.27, Math.PI + 0.2, TAU - 1.1);
          pen.at(x + 0.13, y - 0.86, 0.32, (p) => {
            p.poly(orange, [[-0.3, 0], [-0.68, -0.3], [-0.58, 0.02], [-0.68, 0.3]]);
            p.ball(orange, 0, 0, 0.42, 0.28);
            p.poly(straw, [[-0.1, -0.24], [0.16, -0.24], [-0.06, -0.48]]);
            p.disc(ink, 0.22, -0.06, 0.045, 0.06);
            p.arc(ink, 0.035, 0.28, 0.04, 0.08, 0.2, 2);
          }, 0.7, false, 0.05);
          for (const [dx, dy] of [[-0.12, -0.72], [0, -0.78], [0.24, -0.62]]) pen.disc(single ? pale : near(look, 205, 0.6), x + dx, y + dy, 0.022);
        });
        else acts.push(() => {
          if (house === 2) cage(0.16);
          const kind = KINDS[wrap(col * 3 + row * 4 + Math.floor(own[4] * 2), KINDS.length)];
          critter(kind, joins ? drill : { hands: [[-0.1, -0.52], [0.12, -0.52]], feet: [[-0.1, 0], [0.1, 0]], low: 0.04 }, joins ? (own[7] < 0.5 ? 'laugh' : own[7] < 0.8 ? 'smile' : 'puff') : 'sleep');
          frontOf();
        });
      }
      for (const act of acts) act();
      // The shelf with small signs
      pen.box(board, -halfX - 0.1, y, halfX * 2 + 0.2, 0.1);
      pen.line(light(look, board, 0.3), 0.014, [-halfX - 0.1, y + 0.03], [halfX + 0.1, y + 0.03]);
      for (let col = Math.floor((-halfX - offX) / WIDE) - 1; offX + col * WIDE < halfX + 0.2; col++) {
        const x = offX + (col + 0.5) * WIDE;
        pen.box(white, x - 0.1, y + 0.02, 0.2, 0.12, 0.015);
        const signs = wrap(col + row, 3) + 1;
        for (let i = 0; i < signs; i++) pen.disc(cycle(paints, col + row, hue), x + (i - (signs - 1) / 2) * 0.05, y + 0.08, 0.017);
      }
    }
    ctx.restore();
  },
};
