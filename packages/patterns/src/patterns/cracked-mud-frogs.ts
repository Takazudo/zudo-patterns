import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plateSize', label: 'Plate Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gapWidth', label: 'Gap Width', min: 0.5, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'frogs', label: 'Frogs', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, inside?: () => void) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
    if (inside && !flatColor) {
      ctx.save();
      ctx.clip();
      inside();
      ctx.restore();
    }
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
    ctx.strokeStyle = this.flatColor ?? color;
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

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';



// ── Cloth ─────────

type Area = readonly [number, number, number, number];

/** Fills an area with one of sixteen prints. Call it inside a clip. */
function fabric(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, base: string, a: string, b: string, size: number) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const s = Math.max(size, 5 / pen.pixel);
  const [c0, c1, r0, r1] = [Math.floor(x0 / s), Math.ceil(x1 / s), Math.floor(y0 / s), Math.ceil(y1 / s)];
  const cells = (color: string, step: number, trace: (ctx: Ctx, x: number, y: number, c: number, r: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = Math.floor(r0 / step) * step; r <= r1; r += step) for (let c = Math.floor(c0 / step) * step; c <= c1; c += step) trace(ctx, c * s, r * s, c, r);
    ctx.fill();
  };
  const across = (color: string, width: number, at: number, upright: boolean) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (upright) for (let c = c0 - 1; c <= c1; c++) ctx.rect((c + at) * s, y0, width * s, y1 - y0);
    else for (let r = r0 - 1; r <= r1; r++) ctx.rect(x0, (r + at) * s, x1 - x0, width * s);
    ctx.fill();
  };
  const dot = (color: string, radius: number, dx = 0.5, dy = 0.5) => cells(color, 1, (c, x, y, i, j) => {
    const cx = x + (dx + (wrap(j, 2) ? 0.5 : 0)) * s;
    c.moveTo(cx + radius * s, y + dy * s);
    c.arc(cx, y + dy * s, radius * s, 0, TAU);
    void i;
  });
  const path = (color: string, width: number, trace: (c: Ctx, r: number) => void) => pen.stroke(color, width * s, (c) => {
    for (let r = r0 - 1; r <= r1; r++) trace(c, r);
  });
  if (kind === 0) { // Window panes
    across(a, 0.16, 0.4, true);
    across(a, 0.16, 0.4, false);
  } else if (kind === 1) { // Broad stripes
    across(a, 0.46, 0, true);
    across(b, 0.12, 0.66, true);
  } else if (kind === 2) { // Slanted stripes
    const run = Math.ceil((y1 - y0) / s) + 1;
    ctx.fillStyle = a;
    ctx.beginPath();
    for (let c = c0 - run; c <= c1; c++) {
      ctx.moveTo(c * s, y1);
      ctx.lineTo((c + 0.5) * s, y1);
      ctx.lineTo((c + 0.5) * s + (y1 - y0), y0);
      ctx.lineTo(c * s + (y1 - y0), y0);
      ctx.closePath();
    }
    ctx.fill();
  } else if (kind === 3) dot(a, 0.27);
  else if (kind === 4) cells(a, 1, (c, x, y) => { // Dog's tooth
    c.rect(x, y, s * 0.5, s * 0.5);
    c.moveTo(x + s * 0.5, y);
    c.lineTo(x + s, y - s * 0.5);
    c.lineTo(x + s, y - s * 0.25);
    c.lineTo(x + s * 0.5, y + s * 0.25);
    c.closePath();
    c.moveTo(x, y + s * 0.5);
    c.lineTo(x - s * 0.5, y + s);
    c.lineTo(x - s * 0.25, y + s);
    c.lineTo(x + s * 0.25, y + s * 0.5);
    c.closePath();
  });
  else if (kind === 5) { // Diamonds with a thread
    cells(a, 1, (c, x, y, i, j) => {
      if (wrap(i + j, 2)) return;
      c.moveTo(x + s * 0.5, y - s * 0.5);
      c.lineTo(x + s, y + s * 0.5);
      c.lineTo(x + s * 0.5, y + s * 1.5);
      c.lineTo(x, y + s * 0.5);
      c.closePath();
    });
    dot(b, 0.1);
  } else if (kind === 6) path(a, 0.3, (c, r) => { // Waves
    c.moveTo((c0 - 1) * s, (r + 0.5) * s);
    for (let i = c0 - 1; i <= c1; i++) c.quadraticCurveTo((i + 0.5) * s, (r + (wrap(i, 2) ? 0 : 1)) * s, (i + 1) * s, (r + 0.5) * s);
  });
  else if (kind === 7) { // Rings
    dot(a, 0.44);
    dot(base, 0.3);
    dot(b, 0.17);
  } else if (kind === 8) cells(a, 1, (c, x, y, i, j) => {
    if (wrap(i + j, 2)) c.rect(x, y, s, s);
  });
  else if (kind === 9) path(a, 0.28, (c, r) => { // Zigzag
    c.moveTo((c0 - 1) * s, (r + (wrap(c0 - 1, 2) ? 0.8 : 0.2)) * s);
    for (let i = c0; i <= c1 + 1; i++) c.lineTo(i * s, (r + (wrap(i, 2) ? 0.8 : 0.2)) * s);
  });
  else if (kind === 10) { // Flowers
    for (let k = 0; k < 5; k++) dot(a, 0.17, 0.5 + Math.cos(k * 1.257) * 0.23, 0.5 + Math.sin(k * 1.257) * 0.23);
    dot(b, 0.13);
  } else if (kind === 11) across(a, 0.12, 0.44, true);
  else if (kind === 12) { // Tartan
    across(withAlpha(a, 0.7), 0.42, 0, true);
    across(withAlpha(a, 0.7), 0.42, 0, false);
    across(b, 0.07, 0.68, true);
    across(b, 0.07, 0.68, false);
  } else if (kind === 13) cells(a, 1, (c, x, y, i, j) => { // Leaves
    const way = wrap(i + j, 2) ? 1 : -1;
    const [cx, cy] = [x + s * 0.5, y + s * 0.5];
    c.moveTo(cx - way * s * 0.36, cy + s * 0.36);
    c.quadraticCurveTo(cx - way * s * 0.36, cy - s * 0.3, cx + way * s * 0.36, cy - s * 0.36);
    c.quadraticCurveTo(cx + way * s * 0.36, cy + s * 0.3, cx - way * s * 0.36, cy + s * 0.36);
  });
  else if (kind === 14) { // Scales
    path(a, 0.16, (c, r) => {
      const off = wrap(r, 2) ? 0.5 : 0;
      for (let i = c0 - 1; i <= c1; i++) {
        c.moveTo((i + off) * s, r * s);
        c.arc((i + 0.5 + off) * s, r * s, s * 0.5, Math.PI, 0, true);
      }
    });
    dot(b, 0.12, 0.5, 0.16);
  } else { // Triangles
    cells(a, 1, (c, x, y, i, j) => {
      const way = wrap(j, 2) ? 0.5 : 0;
      c.moveTo(x + s * way, y + s * 0.92);
      c.lineTo(x + s * (way + 0.5), y + s * 0.08);
      c.lineTo(x + s * (way + 1), y + s * 0.92);
      c.closePath();
      void i;
    });
    dot(b, 0.1, 0.5, 0.68);
  }
}

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'pig' | 'frog' | 'bear' | 'rabbit' | 'goat' | 'donkey' | 'sheep';

interface Coat {
  fur: string;
  /** Stripes, patches and the like */
  mark: string;
  /** Muzzle and belly */
  soft: string;
  /** Nose and inside of the ears */
  pink: string;
}

/** An animal's head of radius one. `face` turns it from -1 to 1. */
function drawBeast(pen: Pen, kind: Beast, { fur, mark, soft, pink }: Coat, face = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 90);
  const s = face * 0.28;
  const sides = [-1, 1] as const;
  let [eyeY, gap, noseY] = [-0.06, 0.4, 0.28];
  if (kind === 'mouse') {
    for (const k of sides) {
      pen.ball(fur, k * 0.86 - s * 0.4, -0.78, 0.6, 0.62);
      pen.disc(pink, k * 0.86 - s * 0.4, -0.74, 0.38, 0.4);
    }
    pen.blob(fur, [[0, -0.92], [0.8, -0.5], [0.86, 0.16], [0.4 + s, 0.78], [s * 1.4, 0.98], [-0.4 + s, 0.78], [-0.86, 0.16], [-0.8, -0.5]]);
    pen.disc(soft, s * 1.3, 0.56, 0.42, 0.34);
    noseY = 0.42;
  } else if (kind === 'cat') {
    for (const k of sides) {
      pen.poly(fur, [[k * 0.98, 0], [k * 0.98, -1.34], [k * 0.2, -0.8]]);
      pen.facet(pink, [k * 0.84, -0.5], [k * 0.86, -1.06], [k * 0.5, -0.8]);
    }
    pen.ball(fur, 0, 0.02, 1.06, 0.9);
    for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + s, -0.8], [x * 0.8 + s, -0.48]);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.2, 0.42, 0.26, 0.22);
  } else if (kind === 'dog') {
    pen.ball(fur, 0, 0, 0.92, 0.96);
    pen.disc(mark, 0.42 + s, -0.12, 0.38, 0.44);
    for (const k of sides) pen.blob(mark, [[k * 0.6, -0.86], [k * 1.12, -0.7], [k * 1.32, 0.1], [k * 1.06, 0.56], [k * 0.82, 0.1]]);
    pen.disc(soft, s * 1.3, 0.44, 0.52, 0.42);
    noseY = 0.24;
  } else if (kind === 'pig') {
    for (const k of sides) pen.blob(fur, [[k * 0.34, -0.8], [k * 0.7, -1.28], [k * 1.14, -1.02], [k * 0.94, -0.42]]);
    pen.ball(fur, 0, 0, 1.02, 0.94);
    pen.ball(mark, s * 1.5, 0.32, 0.44, 0.32);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.32, 0.07, 0.11);
    [eyeY, gap, noseY] = [-0.18, 0.46, 9];
  } else if (kind === 'frog') {
    for (const k of sides) pen.ball(fur, k * 0.56 + s * 0.6, -0.62, 0.42, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.8);
    pen.disc(soft, s * 0.6, 0.42, 0.84, 0.38);
    for (const k of sides) {
      const x = k * 0.56 + s * 0.6;
      if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, -0.62, 0.22, 0.1, Math.PI - 0.1);
      else {
        pen.disc(near(look, 52, 0.86), x, -0.64, 0.29, 0.29);
        pen.disc(look.ink, x + s * 0.4, -0.62, 0.17, 0.2);
        pen.disc(look.pale, x + s * 0.4 + 0.06, -0.7, 0.06, 0.06);
      }
      pen.disc(line, s * 1.4 + k * 0.12, -0.12, 0.05, 0.04);
    }
    const y = 0.16;
    if (mood === 'open') pen.ball(deep(look, pink, 0.4), s, y + 0.18, 0.4, 0.22, 0, 0.08);
    else if (mood === 'sour') pen.arc(line, 0.1, s, y + 0.72, 0.7, 1.28 * Math.PI, 1.72 * Math.PI);
    else pen.arc(line, 0.1, s, y - 0.62, 0.92, 0.2 * Math.PI, 0.8 * Math.PI);
    return;
  } else if (kind === 'bear') {
    for (const k of sides) {
      pen.ball(fur, k * 0.72, -0.76, 0.36, 0.36);
      pen.disc(pink, k * 0.72, -0.74, 0.19, 0.19);
    }
    pen.ball(fur, 0, 0, 1, 0.94);
    pen.disc(soft, s * 1.3, 0.4, 0.46, 0.38);
    noseY = 0.24;
  } else if (kind === 'rabbit') {
    for (const k of sides) {
      pen.blob(fur, [[k * 0.12, -0.7], [k * 0.2, -1.8], [k * 0.52, -2.1], [k * 0.72, -1.7], [k * 0.62, -0.6]]);
      pen.blob(pink, [[k * 0.28, -0.9], [k * 0.34, -1.6], [k * 0.5, -1.8], [k * 0.56, -1.5], [k * 0.48, -0.8]], 0);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.18, 0.44, 0.24, 0.2);
  } else {
    // Long faces
    const wool = kind === 'sheep';
    const up = kind === 'donkey';
    for (const k of sides) {
      if (kind === 'goat') pen.limb(mark, [[k * 0.26, -0.7], [k * 0.44, -1.5], [k * 0.86, -1.86]], [0.18, 0.14, 0.05]);
      if (up) {
        pen.blob(fur, [[k * 0.2, -0.7], [k * 0.3, -1.6], [k * 0.62, -2.06], [k * 0.86, -1.5], [k * 0.62, -0.5]]);
        pen.blob(pink, [[k * 0.38, -0.9], [k * 0.46, -1.5], [k * 0.61, -1.76], [k * 0.7, -1.4], [k * 0.54, -0.8]], 0);
      } else pen.blob(fur, [[k * 0.5, -0.5], [k * 1.2, -0.62], [k * 1.44, -0.26], [k * 0.66, -0.14]]);
    }
    pen.blob(fur, [[0, -0.9], [0.66, -0.64], [0.72, 0], [0.5 + s, 0.8], [s * 1.6, 1.12], [-0.5 + s, 0.8], [-0.72, 0], [-0.66, -0.64]]);
    pen.disc(soft, s * 1.5, 0.76, 0.46, 0.32);
    if (kind === 'goat') pen.blob(soft, [[s * 1.5 - 0.2, 1], [s * 1.5 + 0.2, 1], [s * 1.7, 1.62]]);
    if (wool) for (const [x, y, r] of [[-0.62, -0.62, 0.36], [0.62, -0.62, 0.36], [-0.3, -0.92, 0.4], [0.32, -0.92, 0.4], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, pen.rim * 0.7);
    if (up) pen.blob(mark, [[-0.26, -0.7], [0, -1.24], [0.26, -0.7], [0.1 + s, -0.36]]);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.66, 0.055, 0.08);
    [eyeY, gap, noseY] = [-0.16, 0.42, 9];
  }
  for (const k of sides) {
    const x = s + k * gap;
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.15, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else {
      pen.disc(line, x, eyeY, 0.12, 0.155);
      pen.disc(distinct(line, [look.pale, look.ink], 90), x + 0.04, eyeY - 0.055, 0.04, 0.045);
    }
  }
  const m = s * 1.4;
  if (noseY < 5) {
    const dark = kind === 'dog' || kind === 'bear' ? look.ink : pink;
    pen.blob(dark, [[m - 0.15, noseY - 0.06], [m, noseY - 0.1], [m + 0.15, noseY - 0.06], [m, noseY + 0.1]], 0.05);
    const dim = distinct(soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, noseY + 0.3, 0.13, 0.15);
    else for (const k of sides) pen.arc(dim, 0.07, m + k * 0.13, noseY + 0.14, 0.13, mood === 'sour' ? 1.1 * Math.PI : 0.05, mood === 'sour' ? 1.9 * Math.PI : Math.PI - 0.05);
  } else {
    const y = kind === 'pig' ? 0.72 : 0.9;
    const dim = distinct(kind === 'pig' ? fur : soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, y, 0.15, 0.11);
    else pen.arc(dim, 0.08, m, y - 0.2, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (kind === 'cat' || kind === 'mouse') for (const k of sides) for (const y of [-0.06, 0.1]) pen.line(line, 0.035, [m + k * 0.42, noseY + 0.1 + y * 0.4], [m + k * 0.98, noseY + 0.06 + y * 1.6]);
}

/** Ways to lay a cat's coat on its body */
const coatOf = (look: Look, fur: string, mark?: string): Coat => ({
  fur,
  mark: mark ?? deep(look, fur, 0.34),
  soft: lerpColor(fur, look.pale, 0.62),
  pink: look.single ? lerpColor(fur, look.pale, 0.4) : near(look, 8, 0.62),
});

/** Leaves on a stem */
function sprig(pen: Pen, x: number, y: number, long: number, turn: number, color: string, count = 7) {
  pen.at(x, y, long, (p) => {
    p.curve(deep(p.look, color, 0.3), 0.05, [[0, 0], [0.05, -0.5], [0, -1]]);
    for (let i = 0; i < count; i++) {
      const t = 0.18 + (i / count) * 0.8;
      const k = i % 2 ? 1 : -1;
      p.ball(color, 0.04 + k * 0.17 * (1.2 - t * 0.6), -t - 0.06, 0.17 * (1.2 - t * 0.6), 0.075, -k * 0.6, p.rim);
    }
  }, turn, false, 0.03);
}


/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
}

/** The list in another order, the same for the same numbers */
function mixed<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  const order = rolls(rand, list.length);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(order[i] * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

interface Plate {
  x: number;
  y: number;
  corners: Dot[];
  /** Radius of the largest circle around the middle */
  room: number;
}

/** The part of the plane that is nearer to this seed than to its neighbours, set in by half a gap */
function plateOf(seedAt: (c: number, r: number) => Dot, col: number, row: number, gap: number): Plate {
  const [x, y] = seedAt(col, row);
  let corners: Dot[] = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {
    if (!r && !c) continue;
    const [ox, oy] = seedAt(col + c, row + r);
    const [dx, dy] = [ox - x, oy - y];
    const far = Math.hypot(dx, dy);
    const [nx, ny, limit] = [dx / far, dy / far, far / 2 - gap / 2];
    const next: Dot[] = [];
    corners.forEach((p, i) => {
      const q = corners[(i + 1) % corners.length];
      const [a, b] = [p[0] * nx + p[1] * ny - limit, q[0] * nx + q[1] * ny - limit];
      if (a <= 0) next.push(p);
      if (a < 0 !== b < 0) next.push(between(p, q, a / (a - b)));
    });
    corners = next;
  }
  let [mx, my] = [0, 0];
  for (const [px, py] of corners) [mx, my] = [mx + px / corners.length, my + py / corners.length];
  const room = Math.min(...corners.map((p, i) => {
    const q = corners[(i + 1) % corners.length];
    const far = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return Math.abs((q[0] - p[0]) * (my - p[1]) - (q[1] - p[1]) * (mx - p[0])) / far;
  }));
  return { x: x + mx, y: y + my, corners: corners.map(([px, py]): Dot => [px - mx, py - my]), room };
}

/** Straight edges with soft corners */
function tracePlate(c: Ctx, corners: readonly Dot[], grow: number, dy = 0, soft = 0.24) {
  corners.forEach((p, i) => {
    const [a, b] = [corners[(i + corners.length - 1) % corners.length], corners[(i + 1) % corners.length]];
    const [q0, q1] = [between(p, a, soft), between(p, b, soft)];
    c[i ? 'lineTo' : 'moveTo'](q0[0] * grow, q0[1] * grow + dy);
    c.quadraticCurveTo(p[0] * grow, p[1] * grow + dy, q1[0] * grow, q1[1] * grow + dy);
  });
  c.closePath();
}

// ── Frogs, about one unit tall, sitting on zero ─────────

interface Skin extends Coat {
  /** 0 plain, 1 spots, 2 stripes, 3 warts, 4 bars on the flanks, 5 patches */
  kind: number;
  /** 1 is a common frog, a toad is wider and a tree frog slimmer */
  wide: number;
  toes: string;
}

interface FrogPose {
  hands?: readonly [Dot, Dot];
  face?: number;
  mood?: Mood;
  hat?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Stands up on long legs */
  up?: boolean;
}

function drawFrog(pen: Pen, skin: Skin, { hands = [[-0.24, -0.06], [0.24, -0.06]], face = 0.3, mood = 'smile', hat, held, up = false }: FrogPose = {}) {
  const { fur, mark, soft, kind, wide, toes } = skin;
  const lift = up ? -0.3 : 0;
  const foot = (x: number, y: number, way: number) => {
    for (const k of [-1, 0, 1]) pen.limb(toes, [[x, y], [x + way * 0.1 + k * 0.045, y + 0.035 - Math.abs(k) * 0.01]], [0.022, 0.018], pen.rim * 0.7);
  };
  for (const k of [-1, 1]) {
    if (up) pen.limb(fur, [[k * 0.12, -0.36], [k * 0.27 * wide, -0.22], [k * 0.15, -0.02]], [0.08, 0.05, 0.035]);
    else pen.limb(fur, [[k * 0.16 * wide, -0.12], [k * 0.36 * wide, -0.24], [k * 0.38 * wide, -0.04]], [0.12, 0.09, 0.05]);
    foot(k * (up ? 0.15 : 0.38 * wide), -0.02, k);
  }
  const body: Dot[] = [[0, -0.52 + lift], [0.17 * wide, -0.4 + lift], [0.23 * wide, -0.16 + lift], [0, -0.01 + lift], [-0.23 * wide, -0.16 + lift], [-0.17 * wide, -0.4 + lift]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(soft, 0, -0.18 + lift, 0.15 * wide, 0.22);
    if (kind === 1) for (const [x, y] of [[-0.18, -0.34], [0.18, -0.3], [-0.2, -0.16], [0.21, -0.12]]) pen.disc(mark, x * wide, y + lift, 0.05);
    if (kind === 5) for (const [x, y, r] of [[-0.2, -0.38, 0.07], [0.22, -0.2, 0.08], [-0.21, -0.08, 0.05]]) pen.disc(mark, x * wide, y + lift, r);
    if (kind === 4) for (const k of [-1, 1]) for (const y of [-0.36, -0.25, -0.14]) pen.limb(mark, [[k * 0.26 * wide, y + lift], [k * 0.15 * wide, y + 0.03 + lift]], [0.03, 0.012], 0);
    if (kind === 2) for (const k of [-1, 1]) pen.limb(mark, [[k * 0.16 * wide, -0.5 + lift], [k * 0.21 * wide, -0.1 + lift]], [0.03, 0.03], 0);
  });
  pen.at(0, -0.6 + lift, 0.27 * (0.8 + wide * 0.2), (h) => {
    drawBeast(h, 'frog', skin, face, mood);
    const s = face * 0.28;
    if (kind === 1) for (const [x, y, r] of [[-0.8, -0.16, 0.12], [0.82, -0.12, 0.13], [0.02, -0.4, 0.1]]) h.disc(mark, x + s * 0.4, y, r);
    if (kind === 2) h.limb(mark, [[s, -0.68], [s * 1.2, -0.28]], [0.1, 0.05], 0);
    if (kind === 3) for (const [x, y] of [[-0.86, -0.2], [-0.68, -0.02], [0.74, -0.04], [0.9, -0.22], [-0.1, -0.44], [0.14, -0.36], [0.96, 0.06], [-0.98, 0.06]]) h.ball(mark, x, y, 0.075, 0.075, 0, 0);
    hat?.(h);
  }, 0, false, pen.rim / 0.27);
  for (const i of [0, 1] as const) {
    const k = i ? 1 : -1;
    const start: Dot = [k * 0.17 * wide, -0.36 + lift];
    const [hx, hy] = [hands[i][0], hands[i][1] + lift];
    pen.limb(fur, [start, elbow(start, [hx, hy], 0.17, 0.17, hy < start[1] - 0.02 ? k : -k), [hx, hy]], [0.05, 0.04, 0.03]);
    for (const t of [-1, 0, 1]) pen.ball(toes, hx + t * 0.034, hy + (hy > -0.12 + lift ? 0.012 : -0.02) - Math.abs(t) * 0.004, 0.019, 0.022, 0, pen.rim * 0.7);
    const item = held?.[i];
    if (item) pen.at(hx, hy, 1, item);
  }
}

// ── What they have in their flats ─────────

interface Flat {
  look: Look;
  mud: string;
  any: (k: number) => string;
  wood: string;
  water: string;
  frog: (k: number) => Skin;
}

function canopy(pen: Pen, a: string, b: string, r: number) {
  for (let i = 0; i < 6; i++) pen.form(i % 2 ? b : a, (c) => {
    const [x0, x1] = [Math.cos(Math.PI + (i / 6) * Math.PI) * r, Math.cos(Math.PI + ((i + 1) / 6) * Math.PI) * r];
    c.moveTo(0, -r * 0.72);
    c.quadraticCurveTo(x0 * 0.8, -r * 0.66, x0, 0);
    c.quadraticCurveTo((x0 + x1) / 2, -r * 0.16, x1, 0);
    c.quadraticCurveTo(x1 * 0.8, -r * 0.66, 0, -r * 0.72);
  });
}
function drop(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, (c) => {
    c.moveTo(x, y - r * 1.9);
    c.bezierCurveTo(x + r * 0.4, y - r * 1.1, x + r, y - r * 0.6, x + r, y);
    c.arc(x, y, r, 0, Math.PI);
    c.bezierCurveTo(x - r, y - r * 0.6, x - r * 0.4, y - r * 1.1, x, y - r * 1.9);
  });
  pen.arc(light(pen.look, color, 0.7), r * 0.2, x, y, r * 0.62, 2.2, 3.4);
}
function strawHat(color: string, band: string): (pen: Pen) => void {
  return (h) => {
    h.at(0, -0.84, 1, (p) => {
      p.ball(color, 0, 0, 1.0, 0.24);
      p.form(color, (c) => c.ellipse(0, -0.04, 0.56, 0.6, 0, Math.PI, TAU));
      p.flat(band, -0.55, -0.2, 1.1, 0.16);
    });
  };
}

type Home = (pen: Pen, flat: Flat) => void;
/** Each stands on one plate, about one unit wide and high */
const HOMES: readonly Home[] = [
  (pen, { any, wood, frog }) => { // Under the parasol, in a deck chair
    pen.limb(wood, [[0.3, 0.1], [0.34, -0.98]], [0.018, 0.016]);
    pen.poly(any(1), [[-0.42, -0.5], [-0.3, -0.56], [-0.02, -0.02], [0.3, -0.06], [0.3, 0.04], [-0.08, 0.06]]);
    for (const k of [0, 1]) pen.limb(wood, [[-0.26 + k * 0.44, -0.06], [-0.32 + k * 0.6, 0.14]], [0.016, 0.016]);
    pen.at(-0.02, 0.0, 0.84, (p) => drawFrog(p, frog(0), { mood: 'closed', hands: [[-0.26, -0.16], [0.28, -0.24]], held: [null, (h) => { // A cold drink
      h.poly(any(2), [[-0.05, -0.16], [0.05, -0.16], [0.035, 0], [-0.035, 0]]);
      h.line(pen.look.pale, 0.02, [0.01, -0.12], [0.06, -0.26]);
    }] }));
    pen.at(0.18, -0.8, 1, (p) => canopy(p, any(0), pen.look.pale, 0.5), 0.12);
  },
  (pen, { any, frog, water, look }) => { // Waters the plate and hopes
    pen.at(-0.14, 0.02, 0.9, (p) => drawFrog(p, frog(0), { up: true, face: 0.8, hands: [[-0.2, -0.16], [0.3, -0.3]], hat: strawHat(near(look, 44, 0.76), any(1)), held: [null, (h) => {
      h.box(any(0), 0, -0.05, 0.2, 0.18, [0.02, 0.02, 0.05, 0.05]);
      h.limb(any(0), [[0.2, 0.08], [0.36, -0.06]], [0.026, 0.02]);
      h.arc(any(0), 0.026, 0.09, -0.05, 0.08, Math.PI, TAU);
    }] }));
    for (const [x, y] of [[0.42, -0.3], [0.5, -0.24], [0.46, -0.14], [0.55, -0.08], [0.44, -0.02]]) drop(pen, water, x, y, 0.022);
    pen.disc(deep(look, pen.look.ink, 0), 0.48, 0.09, 0.13, 0.03);
    sprig(pen, 0.5, 0.09, 0.14, 0.1, near(look, 120, 0.5), 3);
  },
  (pen, { any, wood, frog, look }) => { // Reads in the empty bath
    pen.at(0, -0.02, 0.86, (p) => drawFrog(p, frog(0), { mood: 'smile', hands: [[-0.17, -0.4], [0.17, -0.4]], hat: (h) => {
      h.blob(any(1), [[-0.7, -0.8], [-0.6, -1.3], [0, -1.5], [0.6, -1.3], [0.7, -0.8]]);
      for (const [x, y] of [[-0.3, -1.1], [0.2, -1.25], [0.36, -0.98]]) h.disc(look.pale, x, y, 0.09);
    } }));
    for (const k of [-1, 1]) pen.poly(any(2), [[0, -0.34], [k * 0.18, -0.4], [k * 0.18, -0.2], [0, -0.14]]);
    pen.form(look.pale, (c) => {
      c.moveTo(-0.46, -0.22);
      c.lineTo(0.46, -0.22);
      c.bezierCurveTo(0.44, 0.12, 0.3, 0.12, 0, 0.12);
      c.bezierCurveTo(-0.3, 0.12, -0.44, 0.12, -0.46, -0.22);
    });
    pen.box(look.pale, -0.5, -0.26, 1, 0.07, 0.035);
    for (const k of [-1, 1]) pen.ball(wood, k * 0.24, 0.13, 0.05, 0.035);
    pen.limb(lerpColor(look.ink, look.pale, 0.5), [[0.4, -0.24], [0.42, -0.42], [0.3, -0.42]], [0.022, 0.022, 0.02]);
  },
  (pen, { any, wood, frog, look }) => { // In bed until it rains
    pen.box(wood, -0.52, -0.5, 0.08, 0.6, [0.04, 0.04, 0, 0]);
    pen.box(wood, 0.44, -0.3, 0.08, 0.4, [0.04, 0.04, 0, 0]);
    pen.box(look.pale, -0.44, -0.22, 0.88, 0.16, 0.05);
    pen.ball(look.pale, -0.3, -0.26, 0.17, 0.09, -0.2);
    const skin = frog(0);
    pen.at(-0.22, -0.36, 0.2, (h) => {
      drawBeast(h, 'frog', skin, 0.3, 'closed');
      h.blob(any(1), [[-0.7, -0.84], [-0.2, -1.3], [0.9, -1.5], [1.3, -0.9], [0.8, -1.0], [0.66, -0.76]]);
      h.ball(look.pale, 1.3, -0.84, 0.17);
    }, -0.24, false, 0.08);
    const quilt: Dot[] = [[-0.12, -0.2], [0.08, -0.36], [0.34, -0.36], [0.46, -0.2], [0.46, 0.04], [-0.16, 0.04]];
    pen.blob(any(0), quilt);
    pen.clip((c) => traceSmooth(c, quilt), () => fabric(pen, 8, [-0.3, -0.4, 0.5, 0.1], any(0), light(look, any(0), 0.5), look.pale, 0.1));
    for (const k of [0, 1]) for (const t of [-1, 0, 1]) pen.ball(skin.toes, 0.5 + t * 0.025, -0.28 + k * 0.1 + Math.abs(t) * 0.01, 0.022, 0.03, 0, 0.01);
  },
  (pen, { any, water, wood, frog, look }) => { // The last drop, with a guard
    pen.box(any(1), -0.02, -0.12, 0.34, 0.2, 0.02);
    pen.box(any(1), -0.06, -0.15, 0.42, 0.05, 0.02);
    pen.ball(any(0), 0.15, -0.2, 0.17, 0.06);
    for (const k of [-1, 1]) pen.ball(any(0), 0.15 + k * 0.17, -0.18, 0.025);
    pen.disc(withAlpha(light(look, water, 0.4), 0.4), 0.15, -0.34, 0.25);
    drop(pen, water, 0.15, -0.32, 0.105);
    pen.at(-0.32, 0.04, 0.86, (p) => drawFrog(p, frog(0), { up: true, face: 0, mood: 'sour', hands: [[-0.26, -0.24], [0.2, -0.1]], hat: (h) => {
      h.blob(look.ink, [[-0.62, -0.7], [-0.72, -1.4], [-0.3, -1.95], [0.3, -1.95], [0.72, -1.4], [0.62, -0.7]]);
      h.line(any(0), 0.12, [-0.6, -0.8], [0.6, -0.8]);
    }, held: [(h) => h.limb(wood, [[0, 0.3], [0, -0.66]], [0.017, 0.017]), null] }));
    for (const x of [-0.06, 0.4]) {
      pen.limb(near(look, 46, 0.7), [[x, 0.14], [x, -0.04]], [0.016, 0.014]);
      pen.ball(near(look, 46, 0.7), x, -0.06, 0.028);
    }
    pen.curve(any(2), 0.026, [[-0.06, -0.04], [0.17, 0.06], [0.4, -0.04]]);
  },
  (pen, { any, wood, frog, look }) => { // Fishes in the crack
    pen.box(wood, -0.24, -0.16, 0.34, 0.06, 0.02);
    for (const x of [-0.18, 0.04]) pen.limb(wood, [[x, -0.1], [x, 0.06]], [0.016, 0.014]);
    pen.at(-0.08, -0.14, 0.82, (p) => drawFrog(p, frog(0), { face: 0.8, mood: 'calm', hands: [[0.16, -0.24], [0.28, -0.26]], hat: strawHat(near(look, 40, 0.7), any(0)) }));
    pen.limb(wood, [[0.0, -0.28], [0.3, -0.52], [0.56, -0.62]], [0.016, 0.012, 0.007]);
    pen.curve(look.pale, 0.012, [[0.56, -0.62], [0.58, -0.2], [0.57, 0.18]]);
    // An old boot so far
    pen.blob(any(1), [[-0.48, -0.14], [-0.36, -0.14], [-0.35, -0.02], [-0.24, 0.02], [-0.24, 0.09], [-0.48, 0.09]]);
  },
  (pen, { any, wood, frog, look, water }) => { // Sells lemonade without lemons and water
    pen.at(0, -0.12, 0.84, (p) => drawFrog(p, frog(0), { mood: 'open', face: 0, hands: [[-0.34, -0.56], [0.2, -0.2]] }));
    for (const k of [-1, 1]) pen.limb(wood, [[k * 0.4, 0.1], [k * 0.4, -0.92]], [0.018, 0.018]);
    pen.box(any(0), -0.44, -0.24, 0.88, 0.34, 0.02);
    for (const x of [-0.3, 0, 0.3]) pen.flat(look.pale, x - 0.06, -0.22, 0.12, 0.3);
    pen.box(wood, -0.48, -0.28, 0.96, 0.06, 0.02);
    for (const [i, x] of [0.14, 0.26].entries()) pen.poly(i ? any(2) : water, [[x - 0.045, -0.44], [x + 0.045, -0.44], [x + 0.03, -0.28], [x - 0.03, -0.28]]);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? look.pale : any(0), (c) => {
      c.rect(-0.48 + i * 0.16, -1.02, 0.16, 0.16);
      c.moveTo(-0.32 + i * 0.16, -0.86);
      c.arc(-0.4 + i * 0.16, -0.86, 0.08, 0, Math.PI);
    });
  },
  (pen, { any, wood, frog }) => { // A piano concert for the dry season
    pen.box(wood, 0.02, -0.52, 0.42, 0.6, 0.02);
    pen.box(deep(pen.look, wood, 0.3), -0.02, -0.56, 0.5, 0.06, 0.015);
    pen.box(pen.look.pale, -0.08, -0.27, 0.16, 0.05, 0.01);
    for (const x of [-0.05, 0, 0.05]) pen.line(pen.look.ink, 0.018, [x, -0.27], [x, -0.24]);
    pen.poly(any(1), [[0.1, -0.5], [0.34, -0.5], [0.34, -0.34], [0.1, -0.34]]);
    pen.box(wood, -0.42, -0.14, 0.26, 0.05, 0.015);
    for (const x of [-0.38, -0.2]) pen.limb(wood, [[x, -0.1], [x, 0.08]], [0.014, 0.012]);
    pen.at(-0.29, -0.12, 0.8, (p) => drawFrog(p, frog(0), { face: 0.8, mood: 'closed', hands: [[0.22, -0.22], [0.32, -0.2]] }));
    for (const [x, y, t] of [[0.1, -0.76, 0.1], [0.34, -0.88, -0.1]]) pen.at(x, y, 1, (n) => {
      n.limb(any(0), [[0.03, 0], [0.04, -0.17], [0.1, -0.13]], [0.012, 0.012, 0.012]);
      n.ball(any(0), 0, 0, 0.042, 0.033, -0.3);
    }, t);
  },
  (pen, { any, frog, look }) => { // Looks at the small cloud
    pen.at(-0.06, 0.02, 0.92, (p) => drawFrog(p, frog(0), { up: true, face: 0.5, mood: 'open', hands: [[-0.2, -0.14], [0.26, -0.44]], held: [null, (h) => h.at(0, 0, 1, (t) => {
      t.box(any(0), -0.12, -0.05, 0.24, 0.1, 0.01);
      t.box(any(1), 0.1, -0.065, 0.2, 0.13, 0.015);
      t.box(look.pale, 0.28, -0.075, 0.03, 0.15, 0.01);
    }, -0.7)] }));
  },
  (pen, { any, wood, frog, look }) => { // Hangs out the washing
    for (const k of [-1, 1]) pen.limb(wood, [[k * 0.46, 0.1], [k * 0.46, -0.8]], [0.018, 0.016]);
    pen.curve(look.pale, 0.014, [[-0.46, -0.78], [0, -0.72], [0.46, -0.78]]);
    pen.poly(any(0), [[-0.38, -0.75], [-0.16, -0.73], [-0.16, -0.46], [-0.38, -0.48]]);
    pen.poly(any(2), [[-0.08, -0.72], [0.1, -0.72], [0.1, -0.44], [0.03, -0.44], [0.01, -0.58], [-0.01, -0.44], [-0.08, -0.44]]);
    pen.at(0.18, 0.04, 0.8, (p) => drawFrog(p, frog(0), { face: 0.4, hands: [[-0.2, -0.1], [0.2, -0.82]], held: [null, (h) => h.poly(any(1), [[-0.03, -0.06], [0.16, -0.04], [0.16, 0.22], [0.02, 0.2]])] }));
  },
];

/** Two neighbours, one on each plate, with the gap between them. The pen stands on the gap. */
const PAIRS: readonly Home[] = [
  (pen, { any, wood, frog, look }) => { // Chess across the gap
    for (const [k, i] of [[-1, 0], [1, 1]] as const) pen.at(k * 0.4, 0.04, 0.84, (p) => drawFrog(p, frog(i), { face: 0.8, mood: i ? 'smile' : 'sour', hands: i ? [[0.02, -0.24], [0.3, -0.42]] : [[-0.1, -0.3], [0.16, -0.46]], hat: i ? strawHat(near(look, 44, 0.74), any(1)) : undefined }), 0, k > 0);
    pen.box(wood, -0.24, -0.16, 0.48, 0.05, 0.01);
    pen.box(look.pale, -0.22, -0.2, 0.44, 0.06, 0.005);
    for (let i = 0; i < 6; i += 2) pen.flat(look.ink, -0.22 + i * 0.0733, -0.19, 0.0733, 0.04);
    for (const k of [-1, 1]) pen.limb(wood, [[k * 0.18, -0.12], [k * 0.22, 0.1]], [0.016, 0.014]);
    for (const [x, tone] of [[-0.15, any(0)], [-0.05, look.pale], [0.06, any(0)], [0.15, look.pale]] as const) {
      pen.poly(tone, [[x - 0.03, -0.2], [x + 0.03, -0.2], [x + 0.014, -0.29], [x - 0.014, -0.29]]);
      pen.ball(tone, x, -0.31, 0.022);
    }
  },
  (pen, { any, frog, look }) => { // Whose crack is it
    for (const [k, i] of [[-1, 0], [1, 1]] as const) pen.at(k * 0.4, 0.04, 0.88, (p) => drawFrog(p, frog(i), { up: true, face: 0.8, mood: i ? 'open' : 'sour', hands: [[-0.24, -0.14], [0.28, i ? -0.6 : -0.3]] }), 0, k > 0);
    pen.limb(any(0), [[-0.22, 0.1], [0.24, 0.1]], [0.024, 0.024]);
    for (let i = 0; i < 6; i++) pen.line(look.ink, 0.012, [-0.18 + i * 0.075, 0.08], [-0.18 + i * 0.075, i % 2 ? 0.1 : 0.115]);
for (const [a, b] of [[-2.1, 0.13], [-1.57, 0.17], [-1.04, 0.13]]) pen.limb(any(1), [polar(0.07, a, 0, -0.6), polar(0.07 + b, a, 0, -0.6)], [0.014, 0.026]);
  },
];

// ── The dry ground ─────────

// scheme-mode: semantic — earth tones made from the warm colours, frogs in the bright ones
export const crackedMudFrogs: PatternGenerator = {
  name: 'cracked-mud-frogs',
  displayName: 'Cracked Mud Frogs',
  description:
    'The pond has dried up and every frog has got a flat of its own between the cracks: one puts up a parasol, one waters its plate, two argue about the border, two play chess across the gap, and a single drop of water has a guard.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plateSize = getParam(options, paramDefs, 'plateSize');
    const gapWidth = getParam(options, paramDefs, 'gapWidth');
    const crowd = getParam(options, paramDefs, 'frogs');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstHome, firstSkin, mudRoll] = rolls(forkRand(rand), 5);
    const homes = mixed(HOMES, forkRand(rand));
    const seedOf = forkPlaces(rand);
    const plateAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity') / plateSize ** 0.6, 0.34, 80, 0.014);

    const colors = look.brights;
    const earth = look.single ? colors[0] : lerpColor(nearestHue(colors, 32), nearestHue(colors, 12), mudRoll * 0.5);
    const tones = (night ? [0.36, 0.42, 0.31, 0.46] : [0.72, 0.64, 0.78, 0.58]).map((level, i) => {
      const color = toned(look, lerpColor(earth, look.single ? earth : nearestHue(colors, i % 2 ? 42 : 18), 0.35), level);
      return look.single ? color : lerpColor(color, bg, 0.24);
    });
    const crack = lerpColor(toned(look, earth, night ? 0.06 : 0.14), ink, 0.35);
    pen.flat(crack, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const green = look.single ? toned(look, colors[0], 0.36) : near(look, 115, night ? 0.6 : 0.46);
    const lime = look.single ? toned(look, colors[0], 0.9) : lerpColor(near(look, 80, 0.72), near(look, 135, 0.66), 0.4);
    const blue = look.single ? toned(look, colors[0], 0.16) : near(look, 212, night ? 0.56 : 0.44);
    const red = look.single ? toned(look, colors[0], 0.5) : near(look, 4, 0.52);
    const toad = look.single ? toned(look, colors[0], 0.28) : lerpColor(near(look, 28, 0.36), ink, 0.12);
    const violet = look.single ? pale : near(look, 285, 0.52);
    const skins: Skin[] = ([
      [green, deep(look, green, 0.4), 1, 1, green],
      [lime, near(look, 200, 0.5), 4, 0.88, look.single ? lime : near(look, 22, 0.66)],
      [toad, light(look, toad, 0.35), 3, 1.24, toad],
      [blue, ink, 1, 0.86, blue],
      [red, look.single ? ink : near(look, 215, 0.3), 5, 0.9, look.single ? red : near(look, 215, 0.36)],
      [green, light(look, green, 0.6), 2, 1.04, green],
      [violet, light(look, violet, 0.5), 2, 0.94, violet],
    ] as const).map(([fur, mark, kind, wide, toes]) => ({ ...coatOf(look, fur, mark), kind, wide, toes }));
    const things = look.single ? [toned(look, colors[0], 0.2), pale, toned(look, colors[0], 0.7)] : colors;
    const water = look.single ? toned(look, colors[0], 0.82) : near(look, 200, 0.68);

    const step = 1.06;
    const seedAt = (c: number, r: number): Dot => {
      const [a, b] = rolls(seedOf(c, r), 2);
      return [(c + (wrap(r, 2) ? 0.5 : 0) + slideX + (a - 0.5) * 0.42) * step, (r + slideY + (b - 0.5) * 0.36) * step * 0.94];
    };
    const plates: (Plate & { col: number; row: number; own: number[] })[] = [];
    for (let row = Math.floor(-halfY / (step * 0.94)) - 2; row * step * 0.94 < halfY + step * 1.5; row++) for (let col = Math.floor(-halfX / step) - 3; col * step < halfX + step * 1.5; col++) {
      const plate = plateOf(seedAt, col, row, 0.1 * gapWidth);
      if (Math.abs(plate.x) < halfX + 1.1 && Math.abs(plate.y) < halfY + 1.3) plates.push({ ...plate, col, row, own: rolls(plateAt(col, row), 10) });
    }
    for (const { x, y, corners, own } of plates) pen.at(x, y, 1, (p) => {
      const mud = tones[Math.floor(own[0] * tones.length)];
      const pale2 = lerpColor(mud, pale, night ? 0.3 : 0.5);
      p.form(lerpColor(mud, ink, 0.44), (c) => tracePlate(c, corners, 1, 0.075), 0);
      p.form(lerpColor(mud, ink, 0.26), (c) => tracePlate(c, corners, 1, 0.045), 0);
      p.form(pale2, (c) => tracePlate(c, corners, 1), 0);
      p.form(mud, (c) => tracePlate(c, corners, 0.9, 0.012), 0);
      p.clip((c) => tracePlate(c, corners, 0.9, 0.012), () => {
        p.disc(lerpColor(mud, ink, 0.07), 0.05, 0.12, 0.42, 0.32);
        // Small cracks from the edge
        const from = corners[Math.floor(own[1] * corners.length)];
        const to: Dot = [from[0] * 0.55 + (own[2] - 0.5) * 0.24, from[1] * 0.55 + (own[3] - 0.5) * 0.24];
        const line = lerpColor(mud, ink, 0.4);
        p.line(line, 0.016, between(from, [0, 0], 0.06), between(from, to, 0.6), to);
        p.line(line, 0.012, between(from, to, 0.6), [to[0] + 0.1, to[1] - 0.1]);
        for (let i = 4; i < 8; i++) p.disc(lerpColor(mud, ink, 0.24), (own[i] - 0.5) * 0.9, (own[wrap(i + 3, 10)] - 0.5) * 0.8, 0.012 + own[i] * 0.012);
      });
    });

    // ── Who lives there
    const byPlace = new Map(plates.map((plate) => [`${plate.col},${plate.row}`, plate]));
    const serial = (c: number, r: number) => c + r * 3 + Math.floor(firstHome * 40);
    const paired = (c: number, r: number) => wrap(c + r * 3 + Math.floor(firstHome * 7), 7) < 2;
    const flatOf = (own: readonly number[], c: number, r: number): Flat => ({
      look,
      mud: tones[0],
      wood: look.single ? toned(look, colors[0], 0.3) : lerpColor(near(look, 26, 0.34), ink, 0.1),
      water,
      any: (k) => things[wrap(Math.floor(own[8] * things.length) + k, things.length)],
      frog: (k) => skins[wrap(c + r * 4 + k * 3 + Math.floor(firstSkin * skins.length), skins.length)],
    });
    for (const { x, y, col, row, own, room } of [...plates].sort((a, b) => a.y - b.y)) {
      const flat = flatOf(own, col, row);
      const size = Math.min(1.02, Math.max(0.74, room * 1.86));
      if (paired(col, row)) {
        // The left one of the two draws both
        const right = byPlace.get(`${col + 1},${row}`);
        if (right && paired(col + 1, row) && !paired(col - 1, row)) {
          const [mx, my] = [(x + right.x) / 2, (y + right.y) / 2 + 0.2];
          pen.disc(withAlpha(crack, 0.35), x, my + 0.06, 0.34, 0.06);
          pen.disc(withAlpha(crack, 0.35), right.x, my + 0.06, 0.34, 0.06);
          pen.at(mx, my, 1.02, (p) => PAIRS[wrap(Math.floor(serial(col, row) / 7) + row, 2)](p, flat), Math.atan2(right.y - y, right.x - x) * 0.5);
        }
        continue;
      }
      if (own[9] < crowd) {
        pen.disc(withAlpha(crack, 0.35), x, y + 0.27, 0.42 * size, 0.07);
        pen.at(x, y + 0.24, size, (p) => homes[wrap(serial(col, row) - Math.floor(serial(col, row) / 7) * 2, homes.length)](p, flat), 0, own[4] < 0.5);
      } else if (own[5] < 0.55) { // Dry reeds
        const reed = lerpColor(near(look, 48, 0.6), tones[0], 0.3);
        for (let i = 0; i < 5; i++) {
          const k = i - 2;
          pen.limb(deep(look, reed, 0.25), [[x + k * 0.05, y + 0.18], [x + k * 0.09, y - 0.16], [x + k * 0.15, y - 0.4 + Math.abs(k) * 0.07]], [0.014, 0.012, 0.008], 0.01);
          if (i % 2) pen.limb(toad, [[x + k * 0.13, y - 0.3 + Math.abs(k) * 0.07], [x + k * 0.16, y - 0.46 + Math.abs(k) * 0.07]], [0.036, 0.03]);
        }
      } else { // The small cloud, and its shadow
        pen.disc(withAlpha(crack, 0.32), x, y + 0.2, 0.32, 0.07);
        const white = lerpColor(pale, '#ffffff', 0.3);
        pen.form(white, (c) => {
          c.moveTo(x - 0.32, y - 0.1);
          c.arc(x - 0.22, y - 0.18, 0.12, Math.PI * 0.8, Math.PI * 1.6);
          c.arc(x, y - 0.27, 0.17, Math.PI * 1.1, Math.PI * 1.9);
          c.arc(x + 0.22, y - 0.18, 0.12, Math.PI * 1.4, Math.PI * 2.2);
          c.closePath();
        });
        for (const k of [-1, 1]) pen.disc(ink, x + k * 0.06, y - 0.2, 0.017, 0.022);
        pen.arc(ink, 0.014, x, y - 0.18, 0.035, 0.3, Math.PI - 0.3);
      }
    }
    ctx.restore();
  },
};
