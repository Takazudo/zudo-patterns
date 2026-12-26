import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'orbitSize', label: 'Orbit Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'planets', label: 'Planet Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'runners', label: 'Runners', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** A tint of the background: `by` of a colour, a little lighter or darker than the paper itself */
const tint = (look: Look, color: string, by: number, level?: number) => (level === undefined ? lerpColor(look.bg, color, by) : toned(look, lerpColor(look.bg, color, by), level));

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

// ── Poses for people ─────────

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

// ── Planets. A radius of one; they look and run to the right. ─────────

const SKINS = ['bands', 'dots', 'craters', 'storm', 'lands', 'checks', 'zigzag', 'caps', 'patches', 'swirl', 'stars', 'net', 'waves', 'half'] as const;
type Skin = (typeof SKINS)[number];
type Tones = readonly [string, string, string];

function planetSkin(pen: Pen, skin: Skin, [base, mark, extra]: Tones) {
  const { look } = pen;
  const belt = (y: number, h: number, color: string) => pen.form(color, (c) => {
    // Belts bend with the ball
    c.moveTo(-1.1, y);
    c.quadraticCurveTo(0, y + 0.34, 1.1, y);
    c.lineTo(1.1, y + h);
    c.quadraticCurveTo(0, y + h + 0.34, -1.1, y + h);
    c.closePath();
  }, 0);
  if (skin === 'bands') {
    belt(-0.86, 0.24, mark);
    belt(-0.34, 0.16, extra);
    belt(0.1, 0.32, mark);
    belt(0.62, 0.14, extra);
  } else if (skin === 'dots') for (const [x, y, r] of [[-0.6, -0.5, 0.2], [0, -0.7, 0.18], [0.56, -0.5, 0.16], [-0.8, 0.06, 0.18], [-0.3, -0.12, 0.24], [0.3, 0.76, 0.2], [-0.52, 0.56, 0.24], [0.84, 0.3, 0.14], [0.1, 0.36, 0.15]]) pen.disc(mark, x, y, r, r);
  else if (skin === 'craters') for (const [x, y, r] of [[-0.5, -0.46, 0.3], [0.3, -0.74, 0.18], [-0.74, 0.3, 0.2], [-0.16, 0.66, 0.26], [0.62, 0.62, 0.18]]) {
    pen.disc(deep(look, base, 0.3), x, y, r, r * 0.9);
    pen.disc(mark, x + 0.04, y + 0.05, r * 0.76, r * 0.68);
  }
  else if (skin === 'storm') {
    belt(-0.62, 0.3, mark);
    belt(0.24, 0.42, mark);
    pen.disc(extra, -0.44, 0.52, 0.34, 0.22, 0.1);
    pen.disc(look.pale, -0.44, 0.52, 0.17, 0.1, 0.1);
  } else if (skin === 'lands') {
    pen.blob(mark, [[-0.9, -0.5], [-0.4, -0.86], [0, -0.6], [-0.2, -0.26], [-0.5, -0.2], [-0.6, 0.1], [-0.9, 0]], 0);
    pen.blob(mark, [[-0.3, 0.3], [0.1, 0.2], [0.2, 0.6], [-0.14, 1.0], [-0.42, 0.7]], 0);
    pen.blob(mark, [[0.4, -0.94], [0.9, -0.7], [0.96, -0.3], [0.6, -0.5]], 0);
    pen.blob(extra, [[-0.76, -0.5], [-0.5, -0.7], [-0.44, -0.46]], 0);
  } else if (skin === 'checks' || skin === 'zigzag' || skin === 'stars' || skin === 'waves') drawCloth(pen, skin, [base, mark, extra], [-1, -1, 1, 1], skin === 'stars' ? 0.62 : 0.46);
  else if (skin === 'caps') {
    belt(-1.4, 0.8, look.pale);
    belt(0.42, 0.9, look.pale);
    belt(-0.24, 0.16, mark);
  } else if (skin === 'patches') for (const [i, points] of ([[[-1, -1], [0, -1], [-0.16, -0.3], [-1, -0.1]], [[0, -1], [1, -1], [1, -0.4], [-0.16, -0.3]], [[-1, -0.1], [-0.16, -0.3], [-0.1, 0.5], [-1, 0.7]], [[-0.1, 0.5], [1, 0.3], [1, 1.1], [-0.2, 1.1]]] as const).entries()) {
    pen.poly([mark, extra, look.pale, mark][i], points, 0);
    pen.line(look.ink, 0.045, ...points);
  }
  else if (skin === 'swirl') pen.stroke(mark, 0.2, (c) => {
    for (let i = 0; i <= 34; i++) c.lineTo(...polar(0.06 + i * 0.036, i * 0.42, -0.2, 0.05));
  });
  else if (skin === 'net') for (const k of [-0.75, -0.42, 0, 0.42, 0.75]) {
    pen.stroke(mark, 0.1, (c) => c.ellipse(0, 0, Math.abs(k), 1, 0, k < 0 ? Math.PI / 2 : -Math.PI / 2, k < 0 ? Math.PI * 1.5 : Math.PI / 2));
    pen.line(mark, 0.1, [-1, k], [1, k]);
  }
  else {
    pen.flat(mark, -1.1, -1.1, 1.1, 2.2);
    for (let i = 0; i < 5; i++) pen.disc(i % 2 ? mark : base, 0, -0.8 + i * 0.4, 0.21);
  }
}

type Role = 'jog' | 'small' | 'puffed' | 'ringed' | 'walk' | 'sprint' | 'drink' | 'wave';

interface Runner {
  skin: Skin;
  tones: Tones;
  band: string;
  shoe: string;
  sock: string;
  role: Role;
}

const LEGS: Record<'run' | 'reach' | 'walk', readonly [readonly Dot[], readonly Dot[]]> = {
  run: [[[-0.3, 0.8], [-0.66, 1.36], [-1.24, 1.26]], [[0.3, 0.84], [0.84, 1.3], [0.7, 1.96]]],
  reach: [[[-0.36, 0.76], [-0.96, 1.2], [-1.6, 1.12]], [[0.36, 0.8], [1.02, 1.16], [1.44, 1.7]]],
  walk: [[[-0.3, 0.84], [-0.44, 1.42], [-0.74, 1.92]], [[0.28, 0.86], [0.44, 1.42], [0.46, 1.96]]],
};

function drawRunner(pen: Pen, { skin, tones, band, shoe, sock, role }: Runner) {
  const { look, pixel } = pen;
  const [base] = tones;
  const limb = deep(look, base, 0.3);
  const gait = role === 'sprint' ? 'reach' : role === 'walk' || role === 'puffed' || role === 'drink' ? 'walk' : 'run';
  const leg = (points: readonly Dot[], color: string) => {
    pen.limb(color, points, [0.15, 0.13, 0.11]);
    const [knee, ankle] = [points[1], points[2]];
    const turn = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]) - Math.PI / 2;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      foot.box(sock, -0.14, -0.3, 0.28, 0.2, 0.05);
      foot.form(shoe, (c) => {
        c.moveTo(-0.18, -0.14);
        c.lineTo(0.14, -0.14);
        c.quadraticCurveTo(0.5, -0.02, 0.5, 0.14);
        c.lineTo(-0.2, 0.14);
        c.closePath();
      });
      foot.line(look.pale, 0.07, [-0.16, 0.16], [0.46, 0.16]);
    }, turn * 0.8);
  };
  const arm = (points: readonly Dot[], color: string) => {
    pen.limb(color, points, [0.11, 0.1, 0.09]);
    pen.ball(light(look, color, 0.3), points[2][0], points[2][1], 0.15);
  };
  arm(gait === 'walk' ? [[-0.7, 0.2], [-1.2, 0.5], [-1.0, 0.94]] : [[-0.7, 0.1], [-1.3, 0.4], [-1.5, -0.06]], deep(look, limb, 0.2));
  leg(LEGS[gait][0], deep(look, limb, 0.2));
  leg(LEGS[gait][1], limb);
  const ball = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
  pen.form(base, ball);
  pen.clip(ball, () => {
    planetSkin(pen, skin, tones);
    // The night side
    pen.form(withAlpha(look.ink, 0.2), (c) => {
      c.arc(0, 0, 1.2, 0, TAU);
      c.moveTo(1.12, -0.2);
      c.arc(0.16, -0.2, 0.96, 0, TAU, true);
    }, 0);
  });
  // A clear face, on every skin
  pen.disc(light(look, base, 0.5), 0.42, 0.06, 0.48, 0.46);
  const face = distinct(light(look, base, 0.5), [look.ink, look.pale], 90);
  if (role === 'puffed') {
    for (const x of [0.24, 0.66]) {
      pen.line(face, 0.08, [x - 0.1, -0.12], [x + 0.06, -0.02]);
      pen.line(face, 0.08, [x - 0.1, 0.06], [x + 0.06, -0.02]);
    }
    pen.disc(face, 0.5, 0.32, 0.13, 0.12);
  } else {
    for (const x of [0.26, 0.66]) if (role === 'wave' || role === 'drink') pen.arc(face, 0.08, x, 0.02, 0.11, Math.PI, TAU);
    else pen.disc(face, x, -0.02, 0.085, 0.13);
    if (role === 'sprint') pen.line(face, 0.08, [0.36, 0.3], [0.62, 0.26]);
    else pen.arc(face, 0.08, 0.47, 0.14, 0.18, 0.15 * Math.PI, 0.85 * Math.PI);
  }
  for (const x of [0.06, 0.82]) pen.disc(withAlpha(near(look, 4, 0.55), 0.5), x, 0.2, 0.1, 0.08);
  // Headband, or a ring that keeps the sweat away
  if (role === 'ringed') {
    pen.at(0, -0.4, 1, (r) => {
      for (const [color, w, size] of [[look.ink, 0.36, 1.42], [band, 0.27, 1.42], [light(look, band, 0.5), 0.07, 1.42]] as const) r.stroke(color, w, (c) => c.ellipse(0, 0, size, 0.36, 0, -0.12 * Math.PI, 1.12 * Math.PI));
    }, -0.14);
  } else {
    pen.clip(ball, () => {
      for (const [color, w] of [[look.ink, 0.36], [band, 0.27]] as const) pen.stroke(color, w, (c) => {
        c.moveTo(-1.1, -0.74);
        c.quadraticCurveTo(0, -0.38, 1.1, -0.74);
      });
    });
    pen.limb(band, [[-0.86, -0.62], [-1.24, -0.7], [-1.5, -0.5]], [0.1, 0.12, 0.05]);
  }
  arm(role === 'wave' ? [[0.1, 0.5], [0.9, 0.2], [1.3, -0.6]] : role === 'drink' ? [[0.1, 0.6], [0.9, 0.7], [1.0, 0.26]] : gait === 'walk' ? [[-0.1, 0.5], [0.3, 0.86], [0.7, 0.7]] : [[-0.16, 0.5], [0.4, 0.86], [0.92, 0.5]], limb);
  if (role === 'drink') pen.poly(look.pale, [[0.84, -0.06], [1.24, -0.06], [1.18, 0.4], [0.9, 0.4]]);
  if (pixel > 24 && (role === 'puffed' || role === 'ringed' || role === 'sprint')) for (const [x, y] of [[-1.16, -0.9], [-0.86, -1.24], [-1.46, -0.36]]) pen.at(x, y, 1, (d) => d.blob(light(look, near(look, 200, 0.7), 0.3), [[0, -0.2], [0.11, 0.04], [0, 0.14], [-0.11, 0.04]], 0.05), -0.7);
}

function drawSun(pen: Pen, colors: Tones, spin: number) {
  const { look } = pen;
  const [body, ray, glow] = colors;
  pen.form(ray, starAt(0, 0, 1.52, 16, 0.76, spin));
  pen.form(glow, starAt(0, 0, 1.26, 16, 0.86, spin + Math.PI / 16), 0);
  pen.ball(body, 0, 0, 1);
  pen.disc(light(look, body, 0.4), -0.3, -0.44, 0.34, 0.2, -0.5);
  const face = distinct(body, [look.ink, look.pale], 90);
  for (const x of [-0.32, 0.32]) {
    pen.arc(face, 0.06, x, -0.02, 0.13, Math.PI * 1.05, Math.PI * 1.95);
    pen.disc(withAlpha(near(look, 4, 0.52), 0.5), x * 1.7, 0.24, 0.15, 0.11);
  }
  pen.form(face, (c) => {
    c.moveTo(-0.24, 0.24);
    c.quadraticCurveTo(0, 0.32, 0.24, 0.24);
    c.quadraticCurveTo(0, 0.62, -0.24, 0.24);
  }, 0);
  // Both hands hold a cup of water out
  for (const s of [-1, 1]) {
    pen.limb(body, [[s * 0.86, 0.36], [s * 1.3, 0.66], [s * 1.66, 0.4]], [0.12, 0.11, 0.1]);
    pen.poly(look.pale, [[s * 1.66 - 0.17, -0.02], [s * 1.66 + 0.17, -0.02], [s * 1.66 + 0.12, 0.4], [s * 1.66 - 0.12, 0.4]]);
    pen.flat(light(look, near(look, 200, 0.62), 0.1), s * 1.66 - 0.13, 0.08, 0.26, 0.12);
    pen.ball(light(look, body, 0.3), s * 1.66 - s * 0.1, 0.4, 0.13);
  }
}

function drawComet(pen: Pen, colors: Tones) {
  const { look } = pen;
  const [body, tail, extra] = colors;
  for (const [color, w, long] of [[tail, 0.86, 5.2], [extra, 0.52, 4], [look.pale, 0.22, 2.8]] as const) pen.form(color, (c) => {
    c.moveTo(0, -w);
    c.quadraticCurveTo(-long * 0.5, -w * 0.9, -long, -w * 0.2 - 0.3);
    c.lineTo(-long * 0.84, 0);
    c.lineTo(-long, w * 0.5);
    c.quadraticCurveTo(-long * 0.5, w * 0.8, 0, w);
    c.closePath();
  }, color === tail ? pen.rim : 0);
  pen.form(body, starAt(0, 0, 1.12, 11, 0.86, 0.1));
  const face = distinct(body, [look.ink, look.pale], 90);
  for (const x of [0.14, 0.6]) {
    pen.disc(face, x, -0.06, 0.09, 0.13);
    pen.line(face, 0.08, [x - 0.14, -0.36], [x + 0.14, -0.26]);
  }
  // Bad manners
  pen.limb(near(look, 2, 0.52), [[0.42, 0.34], [0.6, 0.6], [0.92, 0.66]], [0.12, 0.13, 0.11]);
  pen.line(face, 0.08, [0.2, 0.32], [0.7, 0.28]);
}

function arrowHead(pen: Pen, color: string, x: number, y: number, turn: number, r: number) {
  pen.at(x, y, r, (p) => p.poly(color, [[1, 0], [-0.7, -0.72], [-0.3, 0], [-0.7, 0.72]], 0), turn);
}

// scheme-mode: semantic — bg for the sky, foregrounds for suns, tracks and planets
export const planetOrbitJoggers: PatternGenerator = {
  name: 'planet-orbit-joggers',
  displayName: 'Planet Orbit Joggers',
  description:
    'The planets keep fit on their orbits: a small one is on the third round, a large one breathes hard with all its moons on leads, one wears a ring against the sweat, a comet overtakes with bad manners, and the sun hands out water.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const orbitSize = getParam(options, paramDefs, 'orbitSize');
    const planetSize = getParam(options, paramDefs, 'planets');
    const runners = getParam(options, paramDefs, 'runners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 56);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.02);
    const [slideX, slideY, spin, roleRoll, hueRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const runnerAt = forkPlaces(rand);
    const [across, down] = [4.0, 2.42];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6];
    const flat = 0.6;
    const RINGS = [0.86, 1.3, 1.76].map((r) => r * orbitSize);
    const chalk = night ? light(look, bg, 0.4) : deep(look, bg, 0.34);

    // Stars, crosses and small arcs of a chart behind everything
    const step = 0.52;
    for (let j = Math.floor((-halfY - offY) / step) - 1; j * step + offY < halfY + step; j++) for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX + step; i++) {
      const [px, py, kind, size] = rolls(placeAt(i, j, 1), 4);
      const [x, y] = [(i + px) * step + offX, (j + py) * step + offY];
      const color = tint(look, paints[wrap(i + j * 2, paints.length)], night ? 0.75 : 0.55);
      if (kind < 0.3) pen.form(color, starAt(x, y, 0.03 + size * 0.045, 4, 0.34), 0);
      else if (kind < 0.8) pen.disc(color, x, y, 0.012 + size * 0.018);
      else pen.arc(color, 0.012, x, y, 0.05 + size * 0.03, 0, TAU);
    }

    interface System { x: number; y: number; row: number; col: number; hues: string[] }
    const systems: System[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down * 1.2; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const [x, y] = [shift + col * across, offY + row * down];
        if (Math.abs(x) > halfX + 2.4 || Math.abs(y) > halfY + 1.7) continue;
        systems.push({ x, y, row, col, hues: paints.map((_, i) => paints[wrap(i + col + row * 2 + Math.floor(hueRoll * 7), paints.length)]) });
      }
    }
    const track = (x: number, y: number, r: number, width: number, color: string) => pen.stroke(color, width, (c) => c.ellipse(x, y, r, r * flat, 0, 0, TAU));
    for (const { x, y, hues } of systems) for (const [i, r] of RINGS.entries()) {
      const hue = hues[(i + 1) % hues.length];
      const lane = night ? tint(look, hue, 0.7, 0.32) : lerpColor(bg, hue, 0.56);
      track(x, y, r, 0.225, line);
      track(x, y, r, 0.195, lane);
    }
    for (const { x, y } of systems) for (const [i, r] of RINGS.entries()) {
      const lanes = light(look, bg, night ? 0.5 : 0.7);
      ctx.save();
      if (i !== 1) ctx.setLineDash([0.09, 0.07]);
      track(x, y, r, 0.016, lanes);
      ctx.restore();
      if (i === 1) for (const k of [-0.05, 0.05]) track(x, y, r + k, 0.012, lanes);
    }

    interface Thing { depth: number; draw: () => void }
    const things: Thing[] = [];
    for (const { x, y, row, col, hues } of systems) {
      const serial = col * 2 + row * 3;
      const warm = near(look, 44, 0.76);
      things.push({ depth: y + 0.1, draw: () => pen.at(x, y - 0.02, 0.4, (p) => drawSun(p, [warm, near(look, 24, 0.6), light(look, warm, 0.4)], spin), 0, false, 0.05) });
      // Angles and arrows, as in a schoolbook
      const [turnA, turnB, startRoll, dirRoll] = rolls(placeAt(row, col, 2), 4);
      for (const [i, a] of [turnA * TAU, turnA * TAU + 2.4 + turnB].entries()) {
        const r = [2.02, 1.08][i] * orbitSize;
        pen.stroke(chalk, 0.018, (c) => c.ellipse(x, y, r, r * flat, 0, a, a + 0.7));
        const [ex, ey] = polar(r, a + 0.72);
        arrowHead(pen, chalk, x + ex, y + ey * flat, Math.atan2(Math.cos(a + 0.72) * flat, -Math.sin(a + 0.72)), 0.06);
      }
      // The line of the start, across the middle track
      const at = 0.5 + startRoll * 0.6;
      for (let k = 0; k < 8; k++) {
        const r = RINGS[2] - 0.0975 + (Math.floor(k / 2) + 0.5) * 0.049;
        const [sx, sy] = polar(r, at + (k % 2 ? 0.026 : 0));
        pen.at(x + sx, y + sy * flat, 1, (p) => p.flat((Math.floor(k / 2) + k) % 2 ? ink : pale, -0.024, -0.024, 0.048, 0.048), at * 0.8);
      }
      const counts = [2, 3, 4];
      let n = 0;
      for (const [i, r] of RINGS.entries()) for (let k = 0; k < counts[i]; k++, n++) {
        const id = n;
        const [jitter, stay, dice, band, scale] = rolls(runnerAt(row, col, id), 5);
        // The innermost ones stay beside the sun, so that its face is free
        const a = i === 0 ? k * Math.PI + (jitter - 0.5) * 0.8 + 0.1 : dirRoll * TAU + (i === 2 ? k * 0.25 + jitter * 0.04 : 0.125 + k / 3 + jitter * 0.04) * TAU;
        const [dx, dy] = polar(r, a);
        const [px, py] = [x + dx, y + dy * flat];
        if (stay > runners || Math.abs(px) > halfX + 0.7 || Math.abs(py) > halfY + 0.8) continue;
        const look0 = serial * 5 + id;
        const roles: readonly Role[] = ['jog', 'ringed', 'puffed', 'small', 'sprint', 'wave', 'jog', 'drink', 'walk'];
        const role = roles[wrap(look0 + Math.floor(roleRoll * 9), roles.length)];
        const comet = dice < 0.36 && i === 2 && dy > r * 0.3;
        // In front of the sun they run to the right, behind it to the left
        const mirror = dy < 0;
        const base = toned(look, hues[id % hues.length], [0.62, 0.5, 0.74][id % 3]);
        const mark = distinct(base, [pick([pale, ...hues], dice), hues[(id + 1) % hues.length], pale, ink], 85);
        const extra = distinct(mark, [hues[(id + 2) % hues.length], pale, ink].filter((color) => color !== base), 80);
        const size = (role === 'small' ? 0.115 : role === 'puffed' ? 0.225 : 0.155 + scale * 0.04) * planetSize;
        things.push({ depth: py, draw: () => {
          if (comet) {
            pen.at(px, py - 0.18, 0.2 * planetSize, (p) => drawComet(p, [light(look, near(look, 200, 0.7), 0.3), hues[(id + 1) % hues.length], light(look, near(look, 44, 0.8), 0.2)]), mirror ? 0.12 : -0.12, mirror, 0.08);
            return;
          }
          pen.disc(withAlpha(ink, night ? 0.4 : 0.22), px, py + 0.02, size * 1.3, size * 0.34);
          pen.at(px, py - size * 1.95, size, (p) => {
            if (role === 'puffed') for (const [m, [mx, my, ms]] of ([[-1.9, -0.9, 0.3], [-2.3, 0.1, 0.24], [-1.7, 1.2, 0.34]] as const).entries()) {
              // Moons on leads
              p.curve(line, 0.06, [[-0.8, 0.1], [(mx - 0.8) / 2, my * 0.7 + 0.24], [mx, my]]);
              const moon = [light(look, near(look, 48, 0.8), 0.4), light(look, hues[m % hues.length], 0.5), pale][m];
              for (const s of [-1, 1]) p.line(line, 0.07, [mx + s * ms * 0.4, my + ms * 0.8], [mx + s * ms * 0.8, my + ms * 1.5]);
              p.ball(moon, mx, my, ms);
              const eye = distinct(moon, [ink, pale], 90);
              for (const s of [0, 1]) p.disc(eye, mx + ms * (0.1 + s * 0.44), my - ms * 0.06, 0.04, 0.055);
            }
            if (role === 'puffed') for (const [cx, cy, cr] of [[1.36, 0.42, 0.14], [1.66, 0.24, 0.2]]) p.ball(light(look, bg, 0.6), cx, cy, cr, cr, 0, 0.05);
            drawRunner(p, {
              skin: SKINS[wrap(look0 * 3 + Math.floor(spin * 14), SKINS.length)],
              tones: [base, mark, extra],
              band: distinct(base, [pick(hues, band), near(look, 4, 0.52), pale], 80),
              shoe: distinct(night ? bg : base, [pick([...hues, pale], 1 - band), near(look, 4, 0.52), pale], 70),
              sock: pale,
              role,
            });
            // Third round: three marks over the small one
            if (role === 'small') for (const m of [-1, 0, 1]) p.stroke(near(look, 24, 0.6), 0.12, (c) => c.ellipse(m * 0.72, -1.66 + Math.abs(m) * 0.16, 0.26, 0.2, 0, 0.5, TAU));
            if (role === 'sprint') for (const [lx, ly] of [[-1.9, -0.3], [-2.1, 0.2], [-1.96, 0.66]]) p.line(line, 0.08, [lx, ly], [lx - 0.7, ly]);
          }, 0, mirror, 0.1);
        } });
      }
    }
    things.sort((a, b) => a.depth - b.depth);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
