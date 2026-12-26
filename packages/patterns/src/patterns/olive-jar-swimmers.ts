import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jarSize', label: 'Jar Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'olivePlans', label: 'Olive Plans', min: 1, max: 7, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.8 }),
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Doors: metal inlay from -0.5 to 0.5 across and from -1.3 up to 0 ─────────


type Area = readonly [number, number, number, number];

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

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

// ── Olives. One is one long, its middle is (0, 0), and it swims to the right. ─────────

interface Pool {
  look: Look;
  line: string;
  white: string;
  brine: string;
  /** Lines in the brine */
  wave: string;
  green: string;
  leaf: string;
  dark: string;
  red: string;
  gold: string;
  wood: string;
  steel: string;
  paints: readonly string[];
}
interface Olive {
  /** Which olive: 0 green, 1 dark, 2 with an almond, 3 striped, 4 dotted, 5 plum, 6 two halves */
  plan: number;
  cap: string;
  trim: string;
  wears: 'cap' | 'goggles' | 'both' | 'bow';
}
type Stroke = 'crawl' | 'kick' | 'dive' | 'star';

const skinOf = ({ green, dark, leaf, look }: Pool, plan: number) => [green, dark, lerpColor(green, look.pale, 0.24), green, leaf, deep(look, near(look, 320, 0.4), 0.1), lerpColor(green, near(look, 50, 0.7), 0.5)][plan];

/** Skin and what it is filled with; the filling looks out at (x, y) */
function skin(pen: Pen, pool: Pool, { plan }: Olive, rx: number, ry: number, x: number, y: number) {
  const { look, red, white, gold } = pool;
  const color = skinOf(pool, plan);
  const body = (c: Ctx) => c.ellipse(0, 0, rx, ry, 0, 0, TAU);
  pen.solid(color, body, rx * 0.16, ry * 0.3);
  if (plan >= 3 && plan !== 5) pen.clip(body, () => {
    const mark = distinct(color, [white, look.ink], 90);
    if (plan === 3) for (const s of [-0.25, 0.1]) pen.flat(red, rx > ry ? s * rx * 2 - 0.06 : -1, rx > ry ? -1 : s * ry * 2 - 0.06, rx > ry ? 0.13 : 2, rx > ry ? 2 : 0.13);
    // The dots leave the face alone
    if (plan === 4) for (let i = 0; i < 25; i++) {
      const [dx, dy] = [-0.44 + (i % 5) * 0.2 + (Math.floor(i / 5) % 2) * 0.1, -0.4 + Math.floor(i / 5) * 0.2];
      if (rx > ry ? dx < 0.02 : Math.abs(dy) > 0.25 || Math.abs(dx) > 0.33) pen.disc(mark, dx, dy, 0.045);
    }
    if (plan === 6) pen.flat(pool.dark, rx > ry ? -1 : -1, rx > ry ? -1 : 0.02, rx > ry ? 1 : 2, 2);
  });
  const filling = plan === 2 ? lerpColor(gold, white, 0.4) : plan === 5 ? white : red;
  pen.ball(deep(look, color, 0.4), x, y, 0.14, 0.14, 0, 0.02);
  pen.ball(filling, x, y, 0.1, 0.1, 0, 0.02);
  pen.disc(light(look, filling, 0.5), x - 0.03, y - 0.035, 0.028);
}

function swimmer(pen: Pen, pool: Pool, me: Olive, stroke: Stroke) {
  const { line, white, look } = pool;
  const color = skinOf(pool, me.plan);
  const arm = deep(look, color, 0.12);
  const legs: readonly (readonly Dot[])[] = stroke === 'star' ? [[[-0.36, -0.1], [-0.58, -0.3]], [[-0.36, 0.1], [-0.58, 0.3]]] : stroke === 'dive' ? [[[-0.42, -0.06], [-0.76, -0.08]], [[-0.42, 0.06], [-0.76, 0.04]]] : [[[-0.38, 0.04], [-0.6, -0.08], [-0.76, 0.02]], [[-0.38, 0.12], [-0.58, 0.18], [-0.74, 0.12]]];
  for (const leg of legs) {
    pen.limb(arm, leg, [0.05, 0.045, 0.04]);
    const [x, y] = leg[leg.length - 1];
    pen.ball(arm, x - 0.03, y, 0.075, 0.045);
  }
  const back: readonly Dot[] = stroke === 'crawl' ? [[0.1, 0.24], [-0.06, 0.46], [-0.24, 0.5]] : stroke === 'dive' ? [[0.22, 0.2], [0.56, 0.16], [0.82, 0.04]] : [[0.1, 0.26], [0.2, 0.46], [0.36, 0.5]];
  pen.limb(arm, back, [0.05, 0.045, 0.05]);
  skin(pen, pool, me, 0.5, 0.35, -0.36, -0.04);
  // The face looks ahead
  if (me.wears !== 'goggles') {
    if (me.wears === 'bow') for (const s of [-1, 1]) pen.poly(me.cap, [[0.16, -0.33], [0.16 + s * 0.17, -0.48], [0.16 + s * 0.17, -0.24]]);
    else {
      pen.form(me.cap, (c) => {
        c.moveTo(-0.04, -0.33);
        c.bezierCurveTo(0.06, -0.5, 0.52, -0.42, 0.5, -0.06);
        c.quadraticCurveTo(0.28, -0.26, -0.04, -0.33);
      });
      pen.curve(me.trim, 0.05, [[0.12, -0.4], [0.28, -0.32], [0.42, -0.2]]);
    }
  }
  if (me.wears === 'goggles' || me.wears === 'both') {
    pen.line(line, 0.05, [-0.02, -0.18], [0.3, -0.03]);
    pen.ball(white, 0.31, -0.02, 0.11, 0.09, 0.2, 0.05);
    pen.disc(line, 0.33, -0.02, 0.035);
  } else {
    pen.ball(white, 0.27, -0.04, 0.075, 0.08, 0, 0.016);
    pen.disc(line, 0.295, -0.04, 0.036);
  }
  pen.disc(near(look, 8, 0.6), 0.2, 0.12, 0.05, 0.035);
  if (stroke === 'crawl') pen.disc(line, 0.38, 0.12, 0.04, 0.05);
  else pen.arc(distinct(color, [line, white], 80), 0.03, 0.34, 0.07, 0.07, 0.2, Math.PI - 0.5);
  const front: readonly Dot[] = stroke === 'crawl' ? [[0.06, -0.14], [0.36, -0.48], [0.64, -0.36]] : stroke === 'dive' ? [[0.22, 0.12], [0.6, 0.06], [0.84, -0.02]] : stroke === 'star' ? [[0.1, -0.2], [0.24, -0.46], [0.42, -0.52]] : [[0.06, 0.16], [0.36, 0.3], [0.62, 0.2]];
  pen.limb(light(look, color, 0.12), front, [0.055, 0.05, 0.055]);
}

/** Upright, from the front, and it looks at us */
function stander(pen: Pen, pool: Pool, me: Olive, does: 'still' | 'cheer' | 'guard' | 'onion' | 'pole') {
  const { line, white, look, red, gold, wood } = pool;
  const onion = does === 'onion';
  const guard = does === 'guard';
  const color = guard ? red : onion ? lerpColor(white, near(look, 320, 0.7), 0.16) : skinOf(pool, me.plan);
  const limb = deep(look, color, 0.14);
  for (const s of [-1, 1]) {
    pen.limb(limb, [[s * 0.13, 0.36], [s * 0.15, 0.62]], [0.05, 0.045]);
    pen.ball(limb, s * 0.18, 0.63, 0.085, 0.045);
  }
  const hands: readonly (readonly Dot[])[] = does === 'cheer' ? [[[-0.3, -0.02], [-0.5, -0.24], [-0.48, -0.5]], [[0.3, -0.02], [0.5, -0.24], [0.48, -0.5]]] : does === 'pole' ? [[[-0.3, 0], [-0.1, 0.18], [0.3, 0.04]], [[0.3, 0], [0.48, 0.0], [0.5, -0.2]]] : guard ? [[[-0.3, 0.04], [-0.48, 0.2], [-0.36, 0.34]], [[0.3, 0], [0.42, -0.08], [0.2, 0.12]]] : [[[-0.33, 0.02], [-0.42, 0.2], [-0.4, 0.38]], [[0.33, 0.02], [0.42, 0.2], [0.4, 0.38]]];
  if (does === 'pole') pen.limb(lerpColor(wood, white, 0.4), [[0.12, 0.76], [0.4, 0.0], [0.62, -1.0]], [0.035, 0.035, 0.012]);
  if (!guard) for (const hand of hands) pen.limb(limb, hand, [0.05, 0.045, 0.05]);
  if (onion) {
    const bulb: readonly Dot[] = [[0, -0.62], [0.12, -0.42], [0.38, -0.16], [0.4, 0.16], [0.2, 0.42], [-0.2, 0.42], [-0.4, 0.16], [-0.38, -0.16], [-0.12, -0.42]];
    pen.blob(color, bulb);
    pen.clip((c) => traceSmooth(c, bulb), () => {
      for (const x of [-0.24, 0, 0.24]) pen.curve(near(look, 320, 0.64), 0.03, [[x * 0.2, -0.6], [x * 1.2, -0.1], [x * 0.8, 0.46]]);
    });
  } else skin(pen, pool, guard ? { ...me, plan: 0 } : me, 0.37, 0.46, 0, -0.36);
  if (guard) {
    pen.ball(red, 0, 0, 0.38, 0.46);
    pen.disc(light(look, red, 0.4), -0.18, -0.22, 0.07, 0.1, 0.5);
    for (const hand of hands) pen.limb(limb, hand, [0.05, 0.045, 0.05]);
    pen.poly(pool.leaf, [[-0.22, -0.42], [0, -0.38], [0.22, -0.44], [0.08, -0.5], [0, -0.64], [-0.08, -0.5]]);
  }
  const ink = distinct(color, [line, white], 100);
  const wide = does === 'still';
  for (const s of [-1, 1]) {
    if (does === 'cheer') pen.arc(ink, 0.04, s * 0.14, -0.02, 0.06, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.ball(white, s * 0.14, -0.05, wide ? 0.1 : 0.085, wide ? 0.115 : 0.09, 0, 0.018);
      pen.disc(line, s * 0.14 + (onion ? 0.03 : 0), wide ? -0.09 : -0.04, 0.042);
    }
    pen.disc(near(look, 8, guard ? 0.44 : 0.62), s * 0.25, 0.1, 0.055, 0.04);
  }
  if (wide) pen.line(ink, 0.04, [-0.07, 0.16], [0.07, 0.16]);
  else if (onion) pen.curve(ink, 0.034, [[-0.09, 0.16], [-0.03, 0.12], [0.03, 0.17], [0.09, 0.13]]);
  else pen.arc(ink, 0.038, 0, 0.09, 0.08, 0.15, Math.PI - 0.15);
  if (guard) {
    // A whistle and a lifebelt
    pen.box(gold, 0.04, 0.1, 0.16, 0.1, 0.04);
    pen.stroke(white, 0.13, (c) => c.arc(-0.44, 0.4, 0.17, 0, TAU));
    for (let i = 0; i < 4; i++) pen.arc(red, 0.13, -0.44, 0.4, 0.17, i * 1.57, i * 1.57 + 0.6);
    pen.stroke(line, 0.02, (c) => c.arc(-0.44, 0.4, 0.24, 0, TAU));
  } else if (onion) {
    // It has brought a ring, just to be safe
    pen.limb(gold, [[-0.44, 0.26], [0, 0.38], [0.44, 0.26]], [0.1, 0.11, 0.1]);
    for (const [x, y] of [[-0.26, 0.33], [0, 0.38], [0.26, 0.33]]) pen.disc(red, x, y, 0.045);
  } else if (me.wears === 'cap' || me.wears === 'both') {
    pen.form(me.cap, (c) => {
      c.moveTo(-0.35, -0.17);
      c.bezierCurveTo(-0.34, -0.62, 0.34, -0.62, 0.35, -0.17);
      c.quadraticCurveTo(0, -0.3, -0.35, -0.17);
    });
    pen.line(me.trim, 0.05, [0, -0.5], [0, -0.26]);
  }
}

// ── A glass, 1.5 wide and 1.5 high, on y = 0 ─────────

const HALF = 0.76;
const TALL = 1.5;
const GLASS = (grow: number) => (c: Ctx) => {
  const w = HALF + grow;
  c.moveTo(-0.56 - grow, -TALL);
  c.quadraticCurveTo(-0.58 - grow, -TALL + 0.09, -w, -TALL + 0.2);
  c.lineTo(-w, -0.14);
  c.quadraticCurveTo(-w, grow, -w + 0.16, grow);
  c.lineTo(w - 0.16, grow);
  c.quadraticCurveTo(w, grow, w, -0.14);
  c.lineTo(w, -TALL + 0.2);
  c.quadraticCurveTo(0.58 + grow, -TALL + 0.09, 0.56 + grow, -TALL);
};

function rope(pen: Pen, { red, white, line }: Pool, y: number) {
  pen.curve(line, 0.012, [[-0.8, y], [0, y + 0.02], [0.8, y]]);
  for (let i = 0; i < 14; i++) {
    const x = -0.72 + i * 0.11;
    pen.ball(i % 2 ? white : red, x, y + 0.02 * (1 - (x / 0.8) ** 2), 0.046, 0.028, 0, 0.009);
  }
}

interface Lesson {
  pool: Pool;
  /** An olive with its own cap, or nothing if it stays at home */
  olive: (k: number) => Olive | null;
  size: number;
  roll: number;
}
type Class = (pen: Pen, lesson: Lesson) => void;

const bubbles = (pen: Pen, color: string, x: number, y: number) => {
  for (const [dx, dy, r] of [[0, 0, 0.022], [0.04, -0.06, 0.03], [-0.01, -0.13, 0.018]]) pen.stroke(color, 0.012, (c) => c.arc(x + dx, y + dy, r, 0, TAU));
};

/** The audience on the ground */
function bench(pen: Pen, { pool, olive, size }: Lesson, from: number, does: 'still' | 'cheer') {
  for (const [i, x] of [-0.58, -0.35, -0.12, 0.12, 0.35, 0.58].entries()) {
    const me = olive(from + i);
    if (me) pen.at(x, -0.17 - (i % 2) * 0.025, size, (p) => stander(p, pool, me, does === 'cheer' && i % 3 !== 1 ? 'cheer' : 'still'), 0, false, 0.05);
  }
}

const CLASSES: readonly Class[] = [
  // Lanes, and a red one who watches over them
  (pen, lesson) => {
    const { pool, olive, size } = lesson;
    for (const y of [-0.99, -0.7, -0.41]) rope(pen, pool, y);
    for (const [k, [x, y]] of [[-0.3, -0.85], [0.42, -0.84], [-0.02, -0.56], [0.5, -0.54], [-0.5, -0.54]].entries()) {
      const me = olive(k);
      if (!me) continue;
      pen.at(x, y, size * 1.12, (p) => swimmer(p, pool, me, k % 2 ? 'kick' : 'crawl'), 0, false, 0.05);
      bubbles(pen, pool.wave, x - 0.26, y - 0.02);
    }
    bench(pen, lesson, 5, 'cheer');
    pen.at(0.5, -1.27, size * 0.94, (p) => stander(p, pool, { plan: 0, cap: pool.red, trim: pool.white, wears: 'cap' }, 'guard'), 0, false, 0.05);
    pen.line(pool.wood, 0.05, [0.3, -1.1], [0.74, -1.1]);
  },
  // Somebody lifts the lid: nobody moves
  (pen, { pool, olive, size }) => {
    for (let k = 0; k < 13; k++) {
      const me = olive(k);
      const [i, j] = k < 4 ? [k - 1.5, 0] : k < 9 ? [k - 6, 1] : [k - 10.5, 2];
      if (me) pen.at(i * 0.285, -0.99 + j * 0.37, size * 1.12, (p) => stander(p, pool, me, 'still'), 0, false, 0.05);
    }
  },
  // The onion does not belong to the club
  (pen, lesson) => {
    const { pool, olive, size } = lesson;
    pen.at(0, -0.72, size * 1.55, (p) => stander(p, pool, { plan: 0, cap: pool.red, trim: pool.white, wears: 'cap' }, 'onion'), 0, false, 0.036);
    for (const [k, [x, y, m]] of ([[-0.5, -1.0, 0], [0.5, -0.98, 1], [-0.52, -0.62, 0], [0.52, -0.6, 1]] as const).entries()) {
      const me = olive(k);
      if (me) pen.at(x, y, size * 1.06, (p) => swimmer(p, pool, me, 'kick'), m ? -0.1 : 0.1, m === 1, 0.05);
    }
    bench(pen, lesson, 5, 'still');
  },
  // Synchronised swimming
  (pen, lesson) => {
    const { pool, olive, size } = lesson;
    for (let k = 0; k < 6; k++) {
      const me = olive(k);
      const a = (k / 6) * TAU - Math.PI / 2;
      if (me) pen.at(...polar(0.33, a, 0, -0.74), 1, (p) => p.at(0, 0, size * 1.1, (q) => swimmer(q, pool, me, 'star'), 0, false, 0.05), a + Math.PI);
    }
    pen.form(pool.gold, starAt(0, -0.74, 0.07), 0.012);
    bench(pen, lesson, 6, 'cheer');
  },
  // A vault with a toothpick, and one jumps
  (pen, lesson) => {
    const { pool, olive, size } = lesson;
    pen.limb(lerpColor(pool.wood, pool.white, 0.3), [[-0.9, -1.02], [-0.18, -1.02]], [0.026, 0.026]);
    rope(pen, pool, -0.42);
    const [a, b, c, d] = [olive(0), olive(1), olive(2), olive(3)];
    if (a) pen.at(-0.4, -1.23, size, (p) => stander(p, pool, a, 'cheer'), 0, false, 0.05);
    if (b) {
      pen.at(0.02, -0.76, size * 1.12, (p) => swimmer(p, pool, b, 'dive'), 1.1, false, 0.05);
      bubbles(pen, pool.wave, 0.0, -1.0);
    }
    if (c) pen.at(0.46, -0.72, size * 1.16, (p) => stander(p, pool, c, 'pole'), -0.18, false, 0.05);
    if (d) pen.at(-0.45, -0.62, size * 1.1, (p) => swimmer(p, pool, d, 'crawl'), 0.1, false, 0.05);
    bench(pen, lesson, 5, 'cheer');
  },
];
const LIFTED = 1;

function jar(pen: Pen, lesson: Lesson, kind: number, lid: string, cloth: Cloth, colors: readonly [string, string, string]) {
  const { pool, roll } = lesson;
  const { white, brine, wave, look, line, steel } = pool;
  const glass = lerpColor(brine, white, 0.5);
  pen.form(glass, GLASS(0.045), 0.02, line);
  pen.form(lerpColor(brine, white, 0.7), GLASS(0), 0.012);
  pen.clip(GLASS(0), () => {
    pen.flat(brine, -1, -1.2, 2, 1.4);
    pen.curve(wave, 0.028, [[-0.9, -1.2], [-0.6, -1.175], [-0.3, -1.21], [0, -1.18], [0.3, -1.21], [0.6, -1.175], [0.9, -1.2]]);
    pen.disc(lerpColor(brine, look.ink, 0.14), 0, 0, 0.9, 0.07);
    for (const [x, y, a] of [[-0.66, -0.32, 0.6], [0.67, -0.38, 2.4]] as const) pen.at(x, y, 1, (p) => p.form(lerpColor(pool.leaf, brine, 0.45), leafPath(0.2, 0.09), 0), a);
    CLASSES[kind](pen, lesson);
  });
  // Light on the glass
  pen.limb(withAlpha(white, 0.75), [[-HALF + 0.07, -TALL + 0.36], [-HALF + 0.07, -0.42]], [0.03, 0.03], 0);
  pen.limb(withAlpha(white, 0.75), [[-HALF + 0.07, -0.3], [-HALF + 0.07, -0.24]], [0.03, 0.03], 0);
  pen.limb(withAlpha(white, 0.55), [[HALF - 0.06, -TALL + 0.4], [HALF - 0.06, -0.7]], [0.016, 0.016], 0);
  // The lid, with a piece of cloth on some
  const cover = (p: Pen) => {
    if (roll < 0.5) {
      const skirt = (c: Ctx) => {
        c.moveTo(-0.52, -0.17);
        c.lineTo(0.52, -0.17);
        c.lineTo(0.7, 0.12);
        for (let i = 0; i < 7; i++) c.quadraticCurveTo(0.6 - i * 0.2, i % 2 ? 0.05 : 0.17, 0.5 - i * 0.2, 0.1);
        c.lineTo(-0.7, 0.12);
        c.closePath();
      };
      clothForm(p, skirt, cloth, colors, [-0.72, -0.2, 0.72, 0.18], 0.13);
      p.limb(lid, [[-0.56, -0.05], [0, -0.03], [0.56, -0.05]], [0.026, 0.026, 0.026]);
    } else {
      p.box(lid, -0.62, -0.15, 1.24, 0.2, 0.05);
      for (let i = 0; i < 13; i++) p.line(deep(look, lid, 0.25), 0.014, [-0.54 + i * 0.09, -0.11], [-0.54 + i * 0.09, 0.02]);
    }
  };
  if (kind === LIFTED) {
    pen.at(-0.14, -TALL - 0.16, 1, cover, -0.17);
    // Here comes the fork
    pen.at(0.36, -TALL + 0.2, 1, (p) => {
      p.limb(steel, [[0, -0.18], [0.02, -0.6]], [0.035, 0.045]);
      p.blob(steel, [[-0.1, -0.14], [0.1, -0.14], [0.06, -0.24], [-0.06, -0.24]]);
      for (const x of [-0.09, -0.03, 0.03, 0.09]) p.limb(steel, [[x, -0.16], [x, 0.1]], [0.018, 0.012]);
    }, 0.12);
  } else pen.at(0, -TALL, 1, cover);
}

const SHELF = 2.02;
const PITCH = 1.86;

// scheme-mode: semantic — bg tints the wall, foregrounds for lids and caps, green and dark olives, red for the filling
export const oliveJarSwimmers: PatternGenerator = {
  name: 'olive-jar-swimmers',
  displayName: 'Olive Jar Swimmers',
  description:
    'There is swimming training in the olive jars. The red ones are lifeguards, one vaults with a toothpick, an onion is not a member of the club, and when the lid opens everybody holds perfectly still.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jarSize = getParam(options, paramDefs, 'jarSize');
    const swimmers = getParam(options, paramDefs, 'swimmers');
    const olivePlans = getParam(options, paramDefs, 'olivePlans');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.355, 150, 0.012);
    const [slideX, slideY, firstClass, firstCloth, firstPlan] = rolls(forkRand(rand), 5);
    const jarAt = forkPlaces(rand);
    const oliveAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const tone = (hue: number, level: number, grey: number) => (single ? by(grey) : near(look, hue, level));
    const paints = single ? [by(0.94), by(0.26), by(0.6)] : look.brights;
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const brine = single ? by(night ? 0.74 : 0.84) : lerpColor(lerpColor(tone(75, 0.8, 0), tone(170, 0.8, 0), 0.4), pale, night ? 0.2 : 0.5);
    const pool: Pool = {
      look,
      line: lerpColor(ink, tone(150, 0.15, 0.04), 0.3),
      white,
      brine,
      wave: lerpColor(brine, tone(170, 0.46, 0.4), 0.4),
      green: single ? by(0.5) : lerpColor(tone(100, 0.56, 0), tone(62, 0.62, 0), 0.4),
      leaf: tone(130, 0.38, 0.34),
      dark: single ? by(0.16) : lerpColor(tone(320, 0.24, 0), ink, 0.35),
      red: tone(6, 0.54, 0.36),
      gold: tone(46, 0.78, 0.92),
      wood: tone(30, 0.52, 0.5),
      steel: lerpColor(by(0.62), tone(210, 0.6, 0.6), 0.25),
      paints,
    };
    const { line, wood, leaf, steel } = pool;

    const wall = lerpColor(bg, tone(18, 0.66, 0.6), night ? 0.2 : 0.42);
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * PITCH, (slideY - 0.5) * SHELF + 0.6];
    // Large quiet tiles
    const tile = 0.4;
    const joint = lerpColor(wall, night ? pale : white, night ? 0.12 : 0.4);
    for (let i = Math.floor((-halfX - offX) / tile) - 1; i * tile + offX < halfX; i++) pen.flat(joint, i * tile + offX, -halfY - 0.1, 0.018, halfY * 2 + 0.2);
    for (let j = Math.floor((-halfY - offY) / tile) - 1; j * tile + offY < halfY; j++) pen.flat(joint, -halfX - 0.1, j * tile + offY, halfX * 2 + 0.2, 0.018);

    for (let row = Math.floor((-halfY - offY) / SHELF); row * SHELF + offY - 2.2 < halfY; row++) {
      const y0 = row * SHELF + offY;
      pen.box(wood, -halfX - 0.2, y0 + 0.04, halfX * 2 + 0.4, 0.13, 0);
      pen.flat(deep(look, wood, 0.3), -halfX - 0.2, y0 + 0.17, halfX * 2 + 0.4, 0.05);
      const shift = offX + wrap(row, 2) * PITCH * 0.5;
      for (let col = Math.floor((-halfX - shift) / PITCH) - 1; (col - 0.6) * PITCH + shift < halfX; col++) {
        const own = rolls(jarAt(row, col), 6);
        const serial = col + row * 2;
        const x = shift + col * PITCH;
        // Between two jars: a fork, or a branch in a glass
        pen.at(x + PITCH / 2, y0 + 0.04, 1, (p) => {
          if (wrap(serial, 2)) {
            p.limb(steel, [[-0.03, 0], [0.02, -0.86]], [0.03, 0.022]);
            p.blob(steel, [[-0.07, -0.84], [0.1, -0.86], [0.08, -1.02], [-0.04, -1.0]]);
            for (const dx of [-0.055, 0.0, 0.055]) p.limb(steel, [[0.02 + dx, -0.96], [0.03 + dx, -1.22]], [0.015, 0.01]);
          } else {
            p.curve(wood, 0.026, [[0, -0.2], [0.03, -0.7], [-0.03, -1.22]]);
            for (const [k, y] of [-0.52, -0.66, -0.8, -0.94, -1.08, -1.2].entries()) p.at(0.01, y, 1, (q) => q.form(leaf, leafPath(0.17, 0.07)), k % 2 ? -0.6 : Math.PI + 0.6);
            p.ball(pool.green, -0.06, -0.72, 0.045, 0.06);
            p.ball(pool.dark, 0.08, -0.98, 0.045, 0.06);
            p.box(paints[wrap(serial, paints.length)], -0.075, -0.3, 0.15, 0.3, 0.03);
          }
        });
        const olive = (k: number): Olive | null => {
          const mine = rolls(oliveAt(row * 16 + k, col), 3);
          if (mine[0] >= swimmers) return null;
          const cap = paints[Math.floor(mine[1] * paints.length)];
          return { plan: wrap(serial * 3 + k + Math.floor(firstPlan * 7), olivePlans), cap, trim: distinct(cap, [white, line], 90), wears: (['cap', 'goggles', 'both', 'bow'] as const)[Math.floor(mine[2] * 4)] };
        };
        const kind = wrap(serial * 2 + Math.floor(firstClass * CLASSES.length), CLASSES.length);
        const lid = paints[wrap(serial + Math.floor(own[3] * 2), paints.length)];
        pen.at(x, y0 + 0.02, jarSize, (p) => jar(p, { pool, olive, size: 0.33, roll: own[2] }, kind, lid, CLOTHS[wrap(serial * 5 + Math.floor(firstCloth * CLOTHS.length), CLOTHS.length)], clothColors(look, paints, own[3], own[4], own[5])));
      }
    }
    ctx.restore();
  },
};
