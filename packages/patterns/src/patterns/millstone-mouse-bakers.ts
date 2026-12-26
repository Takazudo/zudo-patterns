import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'milling', label: 'Milling (quiet to dusty)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'mice', label: 'Mice', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Poses for people ─────────

const cloudAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x - r * 2.4, y);
  c.arc(x - r * 1.5, y - r * 0.4, r * 0.9, Math.PI * 0.85, Math.PI * 1.6);
  c.arc(x, y - r * 0.9, r * 1.2, Math.PI * 1.1, Math.PI * 1.9);
  c.arc(x + r * 1.6, y - r * 0.4, r * 0.9, Math.PI * 1.4, Math.PI * 0.15);
  c.closePath();
};
/** A note: a head, a stem and a flag */
const noteAt = (pen: Pen, color: string, x: number, y: number, r: number) => {
  pen.disc(color, x, y, r, r * 0.74, -0.4);
  pen.line(color, r * 0.36, [x + r * 0.86, y - r * 0.2], [x + r * 0.86, y - r * 3], [x + r * 2, y - r * 2.3]);
};
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Millstones ─────────

interface Stone {
  /** Three clear tones */
  lit: string;
  base: string;
  dark: string;
  speck: string;
  grooves: 'harp' | 'rays' | 'sickle' | 'rings';
  turn: number;
  /** Which chips are missing */
  n: number;
}

/** The face of a stone around the origin, radius one */
function stoneFace(pen: Pen, { lit, base, dark, speck, grooves, turn, n }: Stone, hole = true) {
  const { ctx, pixel } = pen;
  pen.ball(base, 0, 0, 1);
  const round = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
  pen.clip(round, () => {
    pen.form(lit, (c) => {
      c.arc(0, 0, 1.1, 0, TAU);
      c.moveTo(1.14, 0.12);
      c.arc(0.12, 0.12, 1.02, 0, TAU, true);
    }, 0);
    if (pixel > 26) for (const [color, k] of [[speck, 0], [lit, 1]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < 54; i++) {
        const [x, y] = polar(Math.sqrt((i + 0.5) / 54) * 0.98, (i + k * 27.3 + n) * 2.399);
        const r = 0.014 + ((i * 7 + k * 3) % 5) * 0.0045;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    }
    const furrow = (color: string, width: number, shift: number) => {
      ctx.save();
      ctx.translate(shift, shift);
      ctx.rotate(turn);
      pen.stroke(color, width, (c) => {
        if (grooves === 'rings') {
          for (const r of [0.42, 0.62, 0.82]) {
            c.moveTo(r, 0);
            c.arc(0, 0, r, 0, TAU);
          }
          return;
        }
        const count = grooves === 'rays' ? 18 : grooves === 'sickle' ? 14 : 8;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * TAU;
          if (grooves === 'rays') {
            c.moveTo(...polar(i % 2 ? 0.5 : 0.3, a));
            c.lineTo(...polar(0.96, a));
          } else if (grooves === 'sickle') {
            c.moveTo(...polar(0.28, a));
            c.quadraticCurveTo(...polar(0.66, a + 0.12), ...polar(0.98, a + 0.62));
          } else {
            // One long furrow, and shorter ones beside it in the same direction
            for (const [k, from] of [0.26, 0.46, 0.66].entries()) {
              const [x, y] = polar(from, a + k * 0.02);
              const [dx, dy] = polar(1.2, a + 0.2);
              const [sx, sy] = polar(k * 0.2, a + Math.PI / 2);
              c.moveTo(x + sx, y + sy);
              c.lineTo(sx + dx, sy + dy);
            }
          }
        }
      });
      ctx.restore();
    };
    furrow(lit, 0.075, 0.018);
    furrow(dark, 0.06, 0);
  });
  // Chips out of the edge
  for (let i = 0; i < 3; i++) {
    const a = i * 2.2 + n * 0.7;
    pen.poly(dark, [polar(1.02, a - 0.12), polar(0.93, a - 0.04), polar(0.9, a + 0.05), polar(1.02, a + 0.13)], 0.02);
    pen.facet(lit, polar(0.93, a - 0.04), polar(0.9, a + 0.05), polar(0.97, a + 0.06), polar(0.98, a - 0.03));
  }
  if (hole) {
    pen.ball(dark, 0, 0, 0.18);
    pen.disc(deep(pen.look, dark, 0.6), 0.02, 0.02, 0.13);
  }
}

/** On its edge, seen from the front with a little of its side */
function wheelStone(pen: Pen, stone: Stone, x: number, r: number, hole = true) {
  pen.disc(withAlpha(pen.look.ink, 0.2), x + 0.05, 0, r * 1.06, r * 0.12);
  pen.at(x, -r, r, (p) => {
    p.ball(stone.dark, 0.17, 0, 1);
    p.ball(deep(p.look, stone.dark, 0.16), 0.1, 0, 1, 1, 0, 0);
    stoneFace(p, stone, hole);
  }, 0, false, 0.04);
}

const TILT = 0.34;

/** Lying flat: a round side and the face at a slant. Returns nothing; its top is at y - h. */
function flatStone(pen: Pen, stone: Stone, y: number, r: number, h: number, face = true) {
  const { look } = pen;
  const side = (c: Ctx) => {
    c.moveTo(-r, y - h);
    c.lineTo(-r, y);
    c.ellipse(0, y, r, r * TILT, 0, Math.PI, 0, true);
    c.lineTo(r, y - h);
    c.closePath();
  };
  pen.form(stone.base, side);
  pen.clip(side, () => {
    pen.flat(stone.lit, -r, y - h, r * 0.62, h * 3);
    pen.flat(stone.dark, r * 0.42, y - h, r, h * 3);
    if (pen.pixel > 60) for (let i = 0; i < 15; i++) {
      const px = Math.cos((i / 14) * Math.PI) * r * 0.97;
      const py = y - h * 0.5 + Math.sqrt(Math.max(0, 1 - (px / r) ** 2)) * r * TILT;
      pen.line(withAlpha(look.ink, 0.3), 0.012, [px, py - h * 0.26], [px, py + h * (i % 2 ? 0.1 : 0.26)]);
    }
  });
  const { ctx } = pen;
  ctx.save();
  ctx.translate(0, y - h);
  ctx.scale(1, TILT);
  pen.at(0, 0, r, (p) => (face ? stoneFace(p, stone) : p.ball(stone.base, 0, 0, 1)), 0, false, 0.04);
  ctx.restore();
}

// ── Mice. One unit tall with the ears, on y = 0, looking to the right. ─────────

interface Mouse {
  fur: string;
  belly: string;
  apron: string;
  trim: string;
  hat: 'none' | 'baker' | 'scarf' | 'cap';
}
type MouseMood = 'calm' | 'sing' | 'puff' | 'happy';
interface MousePose {
  hands: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  /** Leans forward */
  lean?: number;
  mood?: MouseMood;
  held?: (pen: Pen) => void;
  back?: (pen: Pen) => void;
}

const MICE = {
  stand: { hands: [[0.2, -0.34], [0.24, -0.32]] },
  push: { hands: [[0.42, -0.5], [0.44, -0.4]], feet: [[-0.26, 0], [0.0, 0]], lean: 0.34, mood: 'puff' },
  pull: { hands: [[0.38, -0.44], [0.4, -0.36]], feet: [[0.1, 0], [0.22, 0]], lean: -0.34, mood: 'puff' },
  run: { hands: [[0.3, -0.42], [-0.18, -0.36]], feet: [[-0.3, -0.08], [0.24, 0]], lean: 0.18 },
  lift: { hands: [[-0.06, -0.94], [0.26, -0.94]], mood: 'puff' },
  sing: { hands: [[-0.28, -0.6], [0.34, -0.62]], lean: -0.08, mood: 'sing' },
  cheer: { hands: [[-0.24, -0.76], [0.34, -0.8]], mood: 'happy' },
  carry: { hands: [[0.24, -0.44], [0.28, -0.4]], feet: [[-0.16, 0], [0.14, 0]], lean: -0.08 },
  work: { hands: [[0.32, -0.56], [0.36, -0.44]], lean: 0.12 },
} satisfies Record<string, MousePose>;

function drawMouse(pen: Pen, { fur, belly, apron, trim, hat }: Mouse, pose: MousePose) {
  const { look, pixel } = pen;
  const { hands, feet = [[-0.1, 0], [0.12, 0]], lean = 0, mood = 'calm', held, back } = pose;
  const pink = light(look, near(look, 0, 0.62), 0.2);
  const far = deep(look, fur, 0.18);
  const top = (x: number, y: number): Dot => [x * Math.cos(lean) - (y + 0.14) * Math.sin(lean), x * Math.sin(lean) + (y + 0.14) * Math.cos(lean) - 0.14];
  pen.limb(pink, [top(-0.16, -0.08), [-0.36, -0.06], [-0.5, -0.2], [-0.44, -0.36]], [0.03, 0.024, 0.02, 0.012]);
  if (back) pen.at(...top(-0.1, -0.36), 1, back, lean);
  const arm = (i: 0 | 1) => {
    pen.limb(i ? fur : far, [top(0.03, -0.46), elbow(top(0.03, -0.46), hands[i], 0.17, 0.17, 1), hands[i]], [0.05, 0.042, 0.034]);
    pen.ball(pink, hands[i][0], hands[i][1], 0.036);
  };
  const leg = (i: 0 | 1) => {
    pen.limb(i ? fur : far, [top(i ? 0.05 : -0.05, -0.14), feet[i]], [0.075, 0.04]);
    pen.ball(pink, feet[i][0] + 0.05, feet[i][1] - 0.015, 0.085, 0.036);
  };
  arm(0);
  leg(0);
  leg(1);
  const body = [[-0.02, -0.58], [0.12, -0.48], [0.2, -0.26], [0.14, -0.06], [-0.04, -0.03], [-0.2, -0.08], [-0.22, -0.28], [-0.12, -0.5]].map(([x, y]) => top(x, y));
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(belly, ...top(0.14, -0.26), 0.14, 0.2, lean);
    pen.poly(apron, [[0.0, -0.46], [0.24, -0.46], [0.26, 0.02], [-0.08, 0.02], [-0.06, -0.24]].map(([x, y]) => top(x, y)));
    pen.line(trim, 0.03, top(-0.3, -0.26), top(0.3, -0.24));
    if (pixel > 50) for (const y of [-0.14, -0.08]) pen.line(trim, 0.014, top(-0.06, y), top(0.26, y));
  });
  const [hx, hy] = top(0.05, -0.7);
  pen.at(hx, hy, 0.2, (h) => {
    h.ball(far, -0.06, -0.8, 0.52, 0.56);
    h.disc(deep(look, pink, 0.1), -0.04, -0.78, 0.32, 0.36);
    h.blob(fur, [[-0.7, -0.5], [0.1, -0.86], [0.76, -0.4], [1.36, 0.2], [1.2, 0.46], [0.4, 0.72], [-0.5, 0.6], [-0.9, 0.1]]);
    h.ball(fur, -0.62, -0.66, 0.56, 0.6);
    h.disc(pink, -0.6, -0.64, 0.38, 0.42);
    h.ball(pink, 1.32, 0.18, 0.15, 0.13);
    const face = distinct(fur, [look.ink, look.pale], 90);
    if (mood === 'calm') h.disc(face, 0.52, -0.12, 0.1, 0.15);
    else if (mood === 'puff') {
      h.line(face, 0.09, [0.36, -0.24], [0.58, -0.12]);
      h.line(face, 0.09, [0.36, 0], [0.58, -0.12]);
    } else h.arc(face, 0.09, 0.5, -0.06, 0.15, Math.PI * 1.05, Math.PI * 1.95);
    if (mood === 'sing') h.ball(deep(look, near(look, 0, 0.4), 0.3), 0.92, 0.5, 0.2, 0.26, 0.3);
    else h.arc(face, 0.07, 0.86, 0.22, 0.22, 0.3, 1.9);
    if (pixel > 50) for (const k of [-0.1, 0.16]) h.line(face, 0.04, [0.9, 0.2 + k], [0.3, 0.26 + k * 2]);
    if (hat === 'baker') {
      for (const [x, y, r] of [[-0.2, -1.34, 0.34], [0.5, -1.3, 0.34], [0.16, -1.5, 0.42]]) h.ball(look.pale, x, y, r);
      h.box(look.pale, -0.26, -1.32, 0.86, 0.62, 0.08);
      h.flat(look.pale, -0.2, -1.42, 0.74, 0.3);
    } else if (hat === 'scarf') h.blob(trim, [[0.78, -0.52], [0.3, -1.0], [-0.3, -0.96], [-0.5, -0.5], [0.1, -0.62]]);
    else if (hat === 'cap') {
      h.form(trim, (c) => {
        c.moveTo(-0.5, -0.56);
        c.bezierCurveTo(-0.4, -1.24, 0.6, -1.24, 0.72, -0.52);
        c.closePath();
      });
      h.poly(trim, [[0.5, -0.6], [1.16, -0.5], [0.7, -0.4]]);
    }
  }, lean * 0.5, false, 0.13);
  arm(1);
  if (held) pen.at(hands[1][0], hands[1][1], 1, held);
}

// ── Things of the mill ─────────

function sack(pen: Pen, color: string, band: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.blob(color, [[-0.16, -0.86], [0.16, -0.86], [0.4, -0.6], [0.44, -0.16], [0.34, 0], [-0.34, 0], [-0.44, -0.16], [-0.4, -0.6]]);
    p.poly(color, [[-0.12, -0.84], [-0.24, -1.06], [0.02, -0.98], [0.24, -1.06], [0.12, -0.84]]);
    p.line(band, 0.07, [-0.15, -0.84], [0.15, -0.84]);
    for (const k of [0, 1, 2]) p.limb(band, [[-0.02 + (k - 1) * 0.1, -0.3], [(k - 1) * 0.17, -0.56]], [0.022, 0.03], 0);
    p.disc(withAlpha(p.look.ink, 0.12), 0.3, -0.3, 0.12, 0.26);
  }, turn, false, 0.05);
}

function wheat(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.line(deep(p.look, color, 0.3), 0.05, [0, 0], [0, -0.7]);
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) p.ball(color, s * 0.09, -0.62 - i * 0.14, 0.06, 0.1, s * 0.5);
    p.ball(color, 0, -1.2, 0.055, 0.11);
  }, turn, false, 0.04);
}

function dust(pen: Pen, color: string, x: number, y: number, r: number, ghost = false) {
  pen.form(color, cloudAt(x, y, r));
  if (!ghost) return;
  // It has hollow eyes and a round mouth, but it is only flour
  const { ink } = pen.look;
  for (const s of [-1, 1]) pen.disc(ink, x + s * r * 0.44, y - r * 1.1, r * 0.16, r * 0.24);
  pen.disc(ink, x, y - r * 0.56, r * 0.18, r * 0.26);
}

function bread(pen: Pen, crust: string, x: number, y: number, size: number, round = false) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    p.blob(crust, round ? [[-0.5, -0.1], [-0.42, -0.5], [0, -0.68], [0.42, -0.5], [0.5, -0.1], [0, 0.02]] : [[-0.7, -0.12], [-0.5, -0.38], [0.5, -0.38], [0.7, -0.12], [0.4, 0], [-0.4, 0]]);
    for (const k of [-1, 0, 1]) p.line(light(look, crust, 0.6), 0.07, [k * 0.24 - 0.06, -0.24], [k * 0.24 + 0.06, round ? -0.46 : -0.34]);
  }, 0, false, 0.05);
}

const SIZE = 0.49;

interface Mill {
  pen: Pen;
  look: Look;
  line: string;
  paints: readonly string[];
  wood: string;
  flour: string;
  grain: string;
  crust: string;
  /** Flour in the air, 0 to 1 */
  dusty: number;
  stone: (k: number) => Stone;
  /** Half of a large stone */
  r: number;
  mouse: (k: number, pose: MousePose, x: number, y: number, mirror?: boolean, size?: number, change?: Partial<Mouse>) => void;
}

const MILL: readonly ((mill: Mill) => void)[] = [
  ({ pen, wood, flour, stone, r, mouse, dusty, line }) => { // Some push, and one sings
    const [low, high] = [stone(0), stone(1)];
    const wide = r * 1.16;
    for (const [i, x] of [-0.86, 0.86].entries()) mouse(i, MICE.push, x * 0.92, -0.2, i === 1);
    pen.limb(wood, [[-0.94, -0.52], [0.94, -0.5]], [0.03, 0.03]);
    flatStone(pen, low, 0.02, wide * 1.08, 0.2, false);
    pen.stroke(flour, 0.06, (c) => c.ellipse(0, -0.19, wide * 1.02, wide * 1.02 * TILT, 0, 0, TAU));
    for (const x of [-0.42, 0.1, 0.46]) pen.limb(flour, [[x, -0.02 + Math.abs(x) * -0.12], [x, 0.18 - Math.abs(x) * 0.2]], [0.04, 0.055], 0.01);
    flatStone(pen, high, -0.24, wide, 0.2);
    mouse(2, MICE.sing, 0.02, -0.46);
    for (const [x, y] of [[0.34, -0.98], [0.48, -1.1], [0.62, -0.96]]) noteAt(pen, line, x, y, 0.034);
    mouse(3, MICE.push, -0.62, 0.17);
    mouse(4, MICE.push, 0.62, 0.17, true);
    if (dusty > 0.3) dust(pen, flour, 0.02, 0.26, 0.07);
  },
  ({ pen, stone, r, mouse, paints, flour, dusty, look }) => { // It rolls
    wheelStone(pen, stone(0), 0.12, r);
    mouse(0, MICE.push, -0.62, 0.06);
    mouse(1, MICE.push, -0.86, 0.1);
    mouse(2, MICE.push, -0.62, -0.32, false, 0.86);
    mouse(3, { ...MICE.cheer, held: (p) => {
      p.line(near(look, 30, 0.5), 0.05, [0, 0.12], [0, -0.44]);
      p.poly(paints[0], [[0, -0.44], [0.4, -0.32], [0, -0.18]]);
    } }, 0.86, 0.08);
    mouse(4, { ...MICE.sing, mood: 'happy' }, 0.12, -r * 2 + 0.02, false, 0.84);
    if (dusty > 0.2) for (const [x, s] of [[-0.3, 0.05], [0.5, 0.06]]) dust(pen, flour, x, 0.16, s);
    pen.poly(near(look, 30, 0.5), [[0.56, 0.05], [0.72, 0.05], [0.72, -0.1]]);
  },
  ({ pen, stone, r, mouse, look, paints, grain }) => { // The crack is the short cut
    const own = stone(0);
    const wide = r * 1.14;
    wheelStone(pen, { ...own, grooves: 'rings' }, 0, wide, false);
    const crack = (c: Ctx) => {
      for (const [x, y] of [[-0.17, 0.02], [-0.15, -0.3], [-0.2, -0.44], [-0.09, -0.6], [-0.12, -0.78], [0.02, -1.02 * wide * 1.7], [0.06, -0.8], [0.02, -0.62], [0.14, -0.46], [0.12, -0.26], [0.18, 0.02]] as const) c.lineTo(x, y);
      c.closePath();
    };
    pen.form(deep(look, own.dark, 0.72), crack);
    pen.clip(crack, () => {
      pen.facet(light(look, near(look, 46, 0.84), 0.2), [-0.04, 0.05], [0.0, -0.56], [0.05, -0.56], [0.1, 0.05]);
    });
    mouse(0, { ...MICE.carry, back: (p) => sack(p, light(look, near(look, 36, 0.76), 0.3), paints[0], -0.1, 0.18, 0.46, -0.3) }, -0.02, 0.05, false, 0.94);
    mouse(1, { ...MICE.carry, back: (p) => sack(p, light(look, near(look, 36, 0.76), 0.3), paints[1 % paints.length], -0.1, 0.18, 0.46, -0.3) }, -0.66, 0.08);
    mouse(2, { ...MICE.run, mood: 'happy' }, 0.66, 0.06);
    mouse(3, MICE.stand, -0.98, 0.04, false, 0.9);
    // Everyone else goes over the top
    mouse(4, { ...MICE.push, mood: 'puff' }, -0.3, -wide * 1.88, false, 0.74);
    wheat(pen, grain, 0.92, 0.08, 0.5, 0.2);
  },
  ({ pen, flour, mouse, stone, r, dusty, look, paints }) => { // Flour makes ghosts
    wheelStone(pen, stone(0), 0.56, r * 0.82);
    sack(pen, light(look, near(look, 36, 0.76), 0.3), paints[0], -0.36, 0.08, 0.56, -1.2);
    dust(pen, flour, -0.08, 0.06, 0.12);
    const count = Math.round(1 + dusty * 3);
    for (const [x, y, s] of ([[0.0, -0.5, 0.15], [-0.62, -0.78, 0.13], [0.5, -1.0, 0.12], [-0.1, -1.1, 0.09]] as const).slice(0, count)) {
      pen.limb(flour, [[x, y - s * 0.4], [x - s * 0.7, y + s * 1.2], [x + s * 0.2, y + s * 2]], [s * 1.2, s * 0.7, s * 0.14]);
      dust(pen, flour, x, y, s, true);
      pen.disc(flour, x, y + s * 0.1, s * 1.1, s * 0.3);
    }
    mouse(0, { ...MICE.cheer, mood: 'sing' }, -0.86, 0.1, true);
    mouse(1, { ...MICE.stand, mood: 'happy' }, 0.2, 0.12, false, 1, { fur: flour, apron: flour, belly: flour, trim: deep(look, flour, 0.16) });
    mouse(2, { ...MICE.run, mood: 'puff' }, 0.96, 0.1);
  },
  ({ pen, look, mouse, crust, stone, r, wood, flour }) => { // The first roll is as large as the baker
    const brick = near(look, 14, 0.52);
    pen.box(brick, -0.4, -1.24, 0.2, 0.44, 0.01);
    dust(pen, flour, -0.28, -1.3, 0.07);
    clothForm(pen, (c) => {
      c.moveTo(-0.98, 0.04);
      c.lineTo(-0.98, -0.5);
      c.bezierCurveTo(-0.96, -1.1, 0.0, -1.1, 0.02, -0.5);
      c.lineTo(0.02, 0.04);
      c.closePath();
    }, 'bricks', [deep(look, brick, 0.4), brick, brick], [-1, -1.1, 0.1, 0.05], 0.15);
    const mouth = (c: Ctx) => {
      c.moveTo(-0.74, -0.2);
      c.bezierCurveTo(-0.76, -0.7, -0.2, -0.7, -0.22, -0.2);
      c.closePath();
    };
    pen.form(deep(look, brick, 0.8), mouth);
    pen.clip(mouth, () => {
      for (const [x, h] of [[-0.6, 0.3], [-0.47, 0.42], [-0.34, 0.28]]) pen.blob(near(look, 26, 0.66), [[x - 0.09, -0.18], [x - 0.04, -0.2 - h * 0.6], [x, -0.2 - h], [x + 0.06, -0.2 - h * 0.5], [x + 0.1, -0.18]], 0);
      bread(pen, crust, -0.48, -0.19, 0.24, true);
    });
    wheelStone(pen, stone(0), 0.62, r * 0.6);
    mouse(1, { ...MICE.work, held: (p) => {
      p.line(wood, 0.05, [-0.5, 0.06], [0.7, -0.06]);
      p.box(wood, 0.6, -0.16, 0.3, 0.2, 0.05);
    } }, -0.04, 0.12, true);
    mouse(0, { ...MICE.carry, hands: [[0.32, -0.12], [0.4, -0.1]], mood: 'happy' }, 0.34, 0.14, false, 1.06);
    bread(pen, crust, 0.6, 0.12, 0.46, true);
    mouse(2, { ...MICE.cheer }, 0.94, 0.08, true, 0.86);
  },
  ({ pen, look, mouse, stone, r, paints, line, grain }) => { // One sack has walked off
    wheelStone(pen, stone(0), -0.5, r * 0.94);
    const cloth = light(look, near(look, 36, 0.76), 0.3);
    for (const [x, y, k] of [[0.3, 0.1, -0.12], [0.5, 0.05, 0.1]]) {
      pen.limb(near(look, 26, 0.4), [[0.4, -0.12], [x, y]], [0.035, 0.03]);
      pen.ball(look.ink, x + 0.04, y + 0.005, 0.07, 0.034, k);
    }
    sack(pen, cloth, paints[0], 0.4, -0.06, 0.6, 0.14);
    for (const s of [0, 1]) pen.disc(look.ink, 0.47 + s * 0.12, -0.4 + s * 0.02, 0.022, 0.034);
    pen.arc(look.ink, 0.014, 0.53, -0.32, 0.05, 0.3, 2.6);
    for (const k of [0, 1, 2]) pen.line(line, 0.016, [0.08 - k * 0.02, -0.42 + k * 0.14], [-0.06 - k * 0.02, -0.42 + k * 0.14]);
    mouse(0, { ...MICE.run, mood: 'puff', hands: [[0.34, -0.6], [0.36, -0.5]] }, -0.26, 0.12);
    mouse(1, { ...MICE.run, mood: 'sing' }, -0.7, 0.14, false, 0.94);
    mouse(2, { ...MICE.cheer }, 0.96, 0.08, true, 0.94);
    mouse(3, MICE.stand, -0.5, -r * 1.86, false, 0.86);
    wheat(pen, grain, -1.0, 0.08, 0.6, -0.12);
  },
  ({ pen, look, mouse, stone, r, wood, dusty }) => { // The stone gets new furrows
    const own = stone(0);
    const wide = r * 1.1;
    wheelStone(pen, { ...own, grooves: 'harp' }, 0.04, wide);
    for (const s of [-1, 1]) pen.poly(wood, [[0.04 + s * wide * 0.7, 0.06], [0.04 + s * wide * 1.12, 0.06], [0.04 + s * wide * 1.06, -0.22]]);
    pen.box(wood, -0.98, -0.56, 0.6, 0.05, 0.01);
    for (const x of [-0.94, -0.48]) pen.box(wood, x, -0.52, 0.05, 0.6, 0.01);
    const tool = (p: Pen) => {
      p.line(look.ink, 0.06, [0.04, -0.02], [0.24, 0.04]);
      p.line(near(look, 30, 0.5), 0.05, [-0.06, -0.12], [-0.02, -0.4]);
      p.box(lerpColor(look.ink, look.pale, 0.55), -0.12, -0.5, 0.22, 0.13, 0.02);
    };
    mouse(0, { ...MICE.work, held: tool }, -0.66, -0.56);
    mouse(1, { ...MICE.work, held: tool }, -0.62, 0.12);
    mouse(2, { ...MICE.work, held: tool, mood: 'happy' }, 0.8, 0.1, true);
    mouse(3, MICE.sing, 0.08, -wide * 2 + 0.02, false, 0.84);
    const count = Math.round(3 + dusty * 7);
    for (let i = 0; i < count; i++) pen.poly(i % 2 ? own.lit : own.dark, [polar(0.035, i, -0.3 + (i % 5) * 0.16, 0.1 + (i % 3) * 0.05), polar(0.03, i + 2, -0.3 + (i % 5) * 0.16, 0.1 + (i % 3) * 0.05), polar(0.036, i + 4, -0.3 + (i % 5) * 0.16, 0.1 + (i % 3) * 0.05)], 0.01);
  },
  ({ pen, look, mouse, stone, r, wood, crust, flour, dusty }) => { // Up it goes, and supper is on the lower one
    pen.box(wood, -1.0, -1.42, 1.94, 0.08, 0.01);
    pen.ball(wood, 0.5, -1.26, 0.1);
    pen.disc(look.ink, 0.5, -1.26, 0.03);
    const rope = light(look, near(look, 36, 0.7), 0.2);
    pen.line(look.ink, 0.04, [0.4, -1.26], [0.4, -0.9]);
    pen.line(rope, 0.022, [0.4, -1.26], [0.4, -0.9]);
    pen.line(look.ink, 0.04, [0.6, -1.26], [0.9, -0.2]);
    pen.line(rope, 0.022, [0.6, -1.26], [0.9, -0.2]);
    pen.at(0.4, -0.44, 1, (p) => wheelStone(p, stone(1), 0, r * 0.52));
    mouse(3, { ...MICE.pull, hands: [[0.16, -0.66], [0.2, -0.54]] }, 0.84, 0.1, false, 0.96);
    mouse(4, { ...MICE.pull, hands: [[-0.02, -0.8], [0.06, -0.7]] }, 0.62, 0.15, false, 0.9);
    pen.at(-0.44, 0, 1, (p) => {
      flatStone(p, stone(0), -0.02, r * 0.9, 0.2);
      bread(p, crust, -0.12, -0.2, 0.26, true);
      bread(p, crust, 0.16, -0.16, 0.22);
      p.poly(near(look, 48, 0.8), [[-0.02, -0.12], [0.12, -0.2], [0.2, -0.08]], 0.014);
    });
    mouse(0, { ...MICE.stand, mood: 'happy' }, -0.92, -0.06);
    mouse(1, { ...MICE.cheer }, -0.02, -0.04, true, 0.9);
    mouse(2, { ...MICE.stand }, -0.54, 0.2, false, 0.92);
    if (dusty > 0.5) dust(pen, flour, 0.3, 0.1, 0.06);
  },
];

// scheme-mode: semantic — bg for the mill, foregrounds for stones, mice and sacks
export const millstoneMouseBakers: PatternGenerator = {
  name: 'millstone-mouse-bakers',
  displayName: 'Millstone Mouse Bakers',
  description:
    'Mice keep the great millstones turning: many push and one sings, flour makes ghosts, the crack is the short cut, a sack has walked off, and the first roll is as large as the baker.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const dusty = getParam(options, paramDefs, 'milling');
    const mice = getParam(options, paramDefs, 'mice');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 64);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.018);
    const [slideX, slideY, first, step, stoneRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.3, 1.78];
    const [offX, offY] = [(slideX - 0.5) * across, 0.66 + (slideY - 0.5) * 0.4];
    const stride = pick([1, 3, 5], step);
    const wood = near(look, 28, night ? 0.44 : 0.5);
    const wall = night ? toned(look, lerpColor(bg, wood, 0.4), 0.12) : lerpColor(bg, near(look, 36, 0.76), 0.22);
    const plank = night ? toned(look, lerpColor(bg, wood, 0.5), 0.17) : lerpColor(bg, wood, 0.24);
    const flour = night ? lerpColor(ink, pale, 0.9) : light(look, pale, 0.5);
    const beam = deep(look, near(look, 26, 0.38), 0.12);
    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let i = Math.floor((-halfX - offX) / 0.36); i * 0.36 + offX < halfX; i++) pen.flat(plank, i * 0.36 + offX, -halfY, 0.03, halfY * 2);
    const greys = lerpColor(ink, pale, 0.62);
    const stones = [greys, lerpColor(greys, toned(look, paints[0], 0.62), 0.45), lerpColor(greys, near(look, 200, 0.6), 0.5), lerpColor(greys, near(look, 36, 0.7), 0.6), lerpColor(greys, near(look, 140, 0.6), 0.45)];
    const furs = [lerpColor(ink, pale, 0.58), near(look, 28, 0.52), lerpColor(ink, pale, 0.76), lerpColor(ink, near(look, 26, 0.5), 0.6), light(look, near(look, 34, 0.72), 0.3)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      if (ground + 0.5 < -halfY || ground - 1.7 > halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // Light falls in through the shutters
      for (let i = Math.floor((-halfX - shift) / across) - 1; i * across + shift < halfX + 1.4; i++) pen.facet(withAlpha(light(look, near(look, 48, 0.88), 0.4), night ? 0.12 : 0.4), [i * across + shift + 0.6, ground - 1.44], [i * across + shift + 0.94, ground - 1.44], [i * across + shift + 0.3, ground + 0.24], [i * across + shift - 0.3, ground + 0.24]);
      const boards = night ? toned(look, lerpColor(bg, wood, 0.7), 0.3) : lerpColor(bg, wood, 0.46);
      pen.flat(boards, -halfX, ground - 0.12, halfX * 2, 0.4);
      for (const y of [0.0, 0.14]) pen.line(withAlpha(ink, 0.18), 0.012, [-halfX, ground + y], [halfX, ground + y]);
      pen.box(beam, -halfX - 1, ground + 0.24, halfX * 2 + 2, 0.12, 0, 0.014);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.64) continue;
        const serial = col + row * 3;
        const hues = paints.map((_, i) => paints[wrap(i + serial, paints.length)]);
        const [flip, turn] = rolls(placeAt(row, col, 50), 2);
        pen.poly(beam, [[x + across / 2 - 0.06, ground - 0.1], [x + across / 2 - 0.06, ground - 1.44], [x + across / 2 + 0.06, ground - 1.44], [x + across / 2 + 0.06, ground - 0.1]], 0.014);
        pen.at(x, ground, 1, (at) => {
          cycle(MILL, serial * stride, first)({
            pen: at,
            look,
            line,
            paints: hues,
            wood,
            flour,
            grain: near(look, 44, 0.74),
            crust: near(look, 30, 0.62),
            dusty,
            r: 0.545 * stoneSize,
            stone: (k) => {
              const n = serial * 2 + k * 3 + Math.floor(stoneRoll * 10);
              const base = stones[wrap(n, stones.length)];
              const dark = deep(look, base, 0.36);
              return { base, lit: light(look, base, 0.46), dark, speck: deep(look, base, 0.5), grooves: (['harp', 'sickle', 'rays', 'harp', 'rings'] as const)[wrap(n * 2 + k, 5)], turn: turn * TAU + k, n };
            },
            mouse: (k, pose, px, py, mirror = false, size = 1, change = {}) => {
              const [coat, cloth, band, hat] = rolls(crowdAt(row, col, k), 4);
              if (k > 0 && k / 5 > mice) return;
              const fur = pick(furs, coat);
              const apron = distinct(fur, [pick([...hues, pale], cloth), pale, ink], 80);
              const trim = distinct(apron, [pick([...hues, pale], band), pale, ink], 80);
              const own: Mouse = { fur, belly: light(look, fur, 0.5), apron, trim, hat: hat < 0.45 ? 'baker' : hat < 0.65 ? 'scarf' : hat < 0.8 ? 'cap' : 'none', ...change };
              at.at(px, py, SIZE * size, (p) => drawMouse(p, own, pose), 0, mirror, 0.036);
            },
          });
        }, 0, flip < 0.4);
      }
    }
    ctx.restore();
  },
};
