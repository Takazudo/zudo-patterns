import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trampolineSize', label: 'Trampoline Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'jumps', label: 'Jump Height', min: 0.3, max: 1.1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'coats', label: 'Coats', min: 2, max: 12, step: 1, defaultValue: 12 },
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

// ── People, one unit tall, feet at y = 0 ─────────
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

/** A round bird that looks right, about one unit long, feet at zero */
function plumpBird(pen: Pen, color: string, wing: string, beak: string, own: { comb?: string; mood?: Mood; tail?: number } = {}) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.2], [x, 0], [x + 0.09, 0]);
  pen.blob(wing, [[-0.24, -0.36], [-0.62, -0.5 - (own.tail ?? 0)], [-0.6, -0.34 - (own.tail ?? 0) * 0.6], [-0.3, -0.2]]);
  if (own.comb) for (const [x, y] of [[0.17, -0.92], [0.27, -0.95], [0.36, -0.9]]) pen.ball(own.comb, x, y, 0.06, 0.08);
  pen.poly(beak, [[0.4, -0.82], [0.58, -0.74], [0.4, -0.68]]);
  pen.blob(color, [[0.26, -0.92], [0.42, -0.8], [0.4, -0.6], [0.4, -0.36], [0.14, -0.14], [-0.2, -0.18], [-0.38, -0.4], [-0.1, -0.52], [0.1, -0.7], [0.14, -0.86]]);
  if (own.comb) pen.blob(own.comb, [[0.38, -0.68], [0.44, -0.6], [0.38, -0.52], [0.34, -0.6]]);
  pen.blob(wing, [[0.18, -0.46], [0.08, -0.26], [-0.2, -0.22], [-0.44, -0.36], [-0.12, -0.52]]);
  const line = distinct(color, [look.ink, look.pale], 90);
  if (own.mood === 'closed') pen.arc(line, 0.025, 0.3, -0.79, 0.04, 0.1, Math.PI - 0.1);
  else pen.disc(line, 0.3, -0.78, 0.035, 0.04);
}

// ── Laying out ─────────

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

/** Counts through the repeats of a pattern that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

function sitCat(pen: Pen, coat: Coat, face = 0.3, mood: Mood = 'smile', hat?: (pen: Pen) => void) {
  const { fur, mark, soft } = coat;
  pen.limb(fur, [[0.2, -0.08], [0.46, -0.06], [0.56, -0.26], [0.46, -0.44]], [0.07, 0.065, 0.055, 0.04]);
  const body: Dot[] = [[0, -0.66], [0.16, -0.5], [0.3, -0.18], [0.26, -0.01], [0, 0], [-0.26, -0.01], [-0.3, -0.18], [-0.16, -0.5]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(soft, 0, -0.36, 0.12, 0.2);
    for (const k of [-1, 1]) for (const y of [-0.2, -0.3, -0.4]) pen.line(mark, 0.03, [k * 0.34, y], [k * 0.18, y - 0.03]);
  });
  for (const k of [-1, 1]) pen.limb(fur, [[k * 0.08, -0.34], [k * 0.08, -0.03]], [0.055, 0.05]);
  for (const k of [-1, 1]) pen.ball(soft, k * 0.09, -0.02, 0.07, 0.04);
  pen.at(0, -0.76, 0.235, (h) => {
    drawBeast(h, 'cat', coat, face, mood);
    hat?.(h);
  }, 0, false, pen.rim / 0.235);
}

interface Print {
  /** Number of the fabric */
  kind: number;
  base: string;
  a: string;
  b: string;
  size: number;
}

const fill = (pen: Pen, { kind, base, a, b, size }: Print, area: Area) => fabric(pen, kind, area, base, a, b, size);

/** A star with `points` rays */
const starDots = (points: number, r: number, inner = 0.45, x = 0, y = 0, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y));

// ── Coats ─────────

interface Fur extends Coat {
  /** What is on the back: stripes, spots, patches, rings, socks … */
  kind: number;
  second: string;
  collar: string;
}

function furOf(look: Look, ground: string, n: number, collar: string): Fur {
  const grey = lerpColor(look.ink, look.pale, 0.55);
  const [ginger, sand, brown] = [near(look, 28, 0.62), near(look, 40, 0.78), near(look, 20, 0.36)];
  const night = lerpColor(look.ink, look.pale, 0.12);
  const plans: readonly (readonly [string, string, string])[] = [
    [ginger, deep(look, ginger, 0.35), look.pale], // Tabby
    [look.pale, night, ginger], // Three colours
    [night, look.pale, look.pale], // Evening dress
    [sand, brown, brown], // Leopard
    [grey, deep(look, grey, 0.4), look.pale], // Grey tabby
    [look.pale, brown, brown], // Dark ears and paws
    [brown, sand, sand], // Rings
    [look.pale, night, night], // Like a cow
    [lerpColor(grey, near(look, 220, 0.6), 0.45), look.pale, look.pale], // Blue, a white bib
    [ginger, look.pale, look.pale], // White socks
    [night, near(look, 28, 0.6), near(look, 28, 0.6)], // Tortoiseshell
    [sand, deep(look, sand, 0.3), look.pale], // Cream stripes
  ];
  const [fur, mark, second] = plans[wrap(n, plans.length)];
  const own = distinct(ground, [fur, second, look.ink, look.pale], 28);
  return { ...coatOf(look, own, distinct(own, [mark, look.pale, look.ink], 40)), kind: wrap(n, plans.length), second, collar };
}

/** Marks on a trunk that lies along x from -1 to 1 and is one high to both sides */
function backOf(pen: Pen, { kind, mark, second, soft, fur }: Fur) {
  const stripes = (list: readonly number[], w: number) => list.forEach((x) => pen.line(mark, w, [x, -1.1], [x + 0.05, 0.25]));
  const spots = (list: readonly (readonly [number, number, number, string])[]) => list.forEach(([x, y, r, color]) => pen.disc(color, x, y, r, r * 1.6));
  if (kind === 0 || kind === 4 || kind === 11) {
    pen.disc(soft, 0, 1, 0.8, 0.5);
    stripes([-0.7, -0.35, 0, 0.35, 0.7], 0.13);
  } else if (kind === 1) spots([[-0.6, -0.5, 0.36, mark], [0.2, -0.7, 0.34, second], [0.72, 0.3, 0.2, mark]]);
  else if (kind === 2) pen.disc(second, 0.4, 0.95, 0.8, 0.7);
  else if (kind === 3) for (const [x, y] of [[-0.75, -0.2], [-0.45, -0.7], [-0.35, 0.2], [0, -0.35], [0.1, 0.5], [0.4, -0.75], [0.45, 0], [0.78, -0.3]]) {
    pen.disc(mark, x, y, 0.13, 0.24);
    pen.disc(fur, x, y, 0.055, 0.1);
  } else if (kind === 6) stripes([-0.8, -0.5, -0.2, 0.1, 0.4, 0.7], 0.09);
  else if (kind === 7) spots([[-0.75, 0.2, 0.3, mark], [-0.1, -0.7, 0.32, mark], [0.5, 0.5, 0.24, mark]]);
  else if (kind === 10) spots([[-0.6, -0.4, 0.26, mark], [-0.1, 0.4, 0.2, mark], [0.3, -0.6, 0.26, mark], [0.8, 0.2, 0.16, mark]]);
  else pen.disc(soft, 0.1, 1, 0.8, 0.5);
}

const pawOf = ({ kind, soft, mark, second }: Fur) => (kind === 5 ? mark : kind === 9 || kind === 2 ? second : soft);

interface Leap {
  hip: Dot;
  chest: Dot;
  /** Half of the height of the trunk */
  stout?: number;
  head: Dot;
  tilt?: number;
  face?: number;
  mood: Mood;
  /** Every leg over its knee to the paw; the first two are behind the body */
  legs: readonly (readonly [Dot, Dot, Dot])[];
  tail: readonly Dot[];
  /** Belly to the front */
  belly?: boolean;
  props?: (pen: Pen, fur: Fur) => void;
}

function airCat(pen: Pen, fur: Fur, leap: Leap) {
  const { look } = pen;
  const { hip, chest, stout = 0.17, head, tilt = 0, face = 0.4, mood, legs, tail, belly } = leap;
  const paw = pawOf(fur);
  const leg = (dots: readonly Dot[], far: boolean) => {
    pen.limb(far ? deep(look, fur.fur, 0.18) : fur.fur, dots, [0.075, 0.056, 0.048]);
    pen.ball(paw, ...dots[2], 0.062, 0.055);
    if (belly) pen.disc(fur.pink, ...dots[2], 0.026, 0.022);
  };
  pen.limb(fur.fur, tail, [0.05, 0.045, 0.042, 0.03]);
  if ([0, 4, 5, 6, 11].includes(fur.kind)) pen.disc(fur.mark, ...tail[tail.length - 1], 0.036);
  legs.slice(0, 2).forEach((dots) => leg(dots, true));
  const [dx, dy] = [chest[0] - hip[0], chest[1] - hip[1]];
  const long = Math.hypot(dx, dy) / 2 + stout * 0.75;
  const trunk = (c: Ctx) => c.ellipse(0, 0, long, stout, 0, 0, TAU);
  pen.at((hip[0] + chest[0]) / 2, (hip[1] + chest[1]) / 2, 1, (p) => {
    p.form(fur.fur, trunk);
    p.clip(trunk, () => {
      p.ctx.save();
      p.ctx.scale(long, stout);
      backOf(p, fur);
      p.ctx.restore();
      if (belly) p.disc(fur.soft, 0, 0, long * 0.62, stout * 0.62);
    });
  }, Math.atan2(dy, dx));
  legs.slice(2).forEach((dots) => leg(dots, false));
  const between2 = between(chest, head, 0.45);
  pen.ball(fur.collar, ...between2, 0.1, 0.055, Math.atan2(head[1] - chest[1], head[0] - chest[0]) + Math.PI / 2);
  pen.at(head[0], head[1], 0.205, (h) => drawBeast(h, 'cat', fur, face, mood), tilt, false, pen.rim / 0.205);
  leap.props?.(pen, fur);
}

const LEAPS: readonly Leap[] = [
  { // Like a star
    hip: [0, 0.16], chest: [0, -0.14], stout: 0.19, head: [0, -0.36], face: 0, mood: 'laugh', belly: true,
    legs: [[[-0.1, 0.2], [-0.24, 0.3], [-0.34, 0.44]], [[0.1, 0.2], [0.24, 0.3], [0.34, 0.44]], [[-0.12, -0.14], [-0.28, -0.22], [-0.42, -0.34]], [[0.12, -0.14], [0.28, -0.22], [0.42, -0.34]]],
    tail: [[0.02, 0.28], [0.06, 0.44], [-0.06, 0.52], [-0.04, 0.62]],
  },
  { // Washes, as if nothing had happened
    hip: [-0.08, 0.14], chest: [0.06, -0.1], stout: 0.2, head: [0.12, -0.3], tilt: 0.5, face: 0.7, mood: 'closed',
    legs: [[[-0.06, 0.2], [0.1, 0.34], [-0.04, 0.4]], [[0.14, -0.06], [0.2, 0.06], [0.16, 0.16]], [[0, 0.16], [0.24, 0.1], [0.42, -0.36]], [[0.12, -0.08], [0.28, -0.04], [0.32, -0.2]]],
    tail: [[-0.22, 0.22], [-0.42, 0.24], [-0.5, 0.06], [-0.42, -0.06]],
    props: (pen, fur) => pen.ball(fur.pink, 0.27, -0.2, 0.04, 0.03, 0, 0.008),
  },
  { // Flies
    hip: [-0.24, 0.06], chest: [0.12, -0.06], stout: 0.145, head: [0.32, -0.2], tilt: -0.1, face: 0.8, mood: 'laugh',
    legs: [[[0.12, 0], [0.34, 0.04], [0.52, -0.02]], [[-0.3, 0.08], [-0.48, 0.14], [-0.62, 0.24]], [[-0.26, 0.1], [-0.42, 0.24], [-0.58, 0.36]], [[0.14, 0.02], [0.36, 0.1], [0.58, 0.1]]],
    tail: [[-0.36, 0.02], [-0.5, -0.06], [-0.58, -0.2], [-0.7, -0.24]],
  },
  { // Upside down
    hip: [0, -0.18], chest: [0, 0.12], stout: 0.18, head: [0.02, 0.36], tilt: Math.PI, face: 0.1, mood: 'open', belly: true,
    legs: [[[-0.1, -0.22], [-0.26, -0.24], [-0.24, -0.42]], [[0.1, -0.22], [0.26, -0.26], [0.32, -0.42]], [[-0.12, 0.12], [-0.3, 0.12], [-0.4, 0.26]], [[0.12, 0.12], [0.3, 0.1], [0.42, 0.22]]],
    tail: [[0, -0.3], [0.02, -0.46], [0.14, -0.52], [0.12, -0.64]],
  },
  { // A loaf
    hip: [-0.12, 0.04], chest: [0.12, 0.03], stout: 0.21, head: [0.16, -0.2], face: 0.2, mood: 'closed',
    legs: [[[-0.1, 0.16], [-0.12, 0.2], [-0.06, 0.22]], [[0.02, 0.16], [0.02, 0.2], [0.06, 0.22]], [[-0.16, 0.16], [-0.2, 0.2], [-0.12, 0.23]], [[0.16, 0.16], [0.16, 0.2], [0.22, 0.22]]],
    tail: [[-0.28, 0.12], [-0.38, 0.22], [-0.16, 0.27], [0, 0.26]],
  },
  { // On the back, paws behind the head
    hip: [-0.18, 0.12], chest: [0.12, 0], stout: 0.18, head: [0.32, -0.12], tilt: 0.36, face: -0.3, mood: 'calm', belly: true,
    legs: [[[0.14, -0.02], [0.4, 0.12], [0.5, -0.06]], [[-0.24, 0.12], [-0.4, -0.02], [-0.5, 0.14]], [[-0.24, 0.08], [-0.36, -0.14], [-0.54, -0.1]], [[0.1, -0.08], [0.2, -0.36], [0.36, -0.32]]],
    tail: [[-0.3, 0.2], [-0.36, 0.34], [-0.22, 0.42], [-0.26, 0.52]],
  },
  { // Both arms up
    hip: [0, 0.18], chest: [0, -0.1], stout: 0.165, head: [0, -0.32], face: 0.1, mood: 'laugh',
    legs: [[[-0.08, 0.24], [-0.24, 0.24], [-0.18, 0.42]], [[0.08, 0.24], [0.22, 0.2], [0.24, 0.38]], [[-0.1, -0.12], [-0.3, -0.24], [-0.28, -0.5]], [[0.1, -0.12], [0.3, -0.24], [0.28, -0.5]]],
    tail: [[0.02, 0.28], [0.2, 0.44], [0.36, 0.4], [0.4, 0.54]],
  },
  { // A hump, all four feet together
    hip: [-0.13, 0], chest: [0.13, 0], stout: 0.2, head: [0.33, -0.05], tilt: 0.15, face: 0.5, mood: 'sour',
    legs: [[[-0.14, 0.1], [-0.12, 0.24], [-0.02, 0.38]], [[0.1, 0.1], [0.12, 0.24], [0.06, 0.38]], [[-0.18, 0.1], [-0.2, 0.26], [-0.08, 0.4]], [[0.14, 0.1], [0.2, 0.24], [0.13, 0.4]]],
    tail: [[-0.28, -0.06], [-0.36, -0.22], [-0.3, -0.36], [-0.36, -0.52]],
  },
  { // Reads the paper up there
    hip: [-0.1, 0.14], chest: [-0.02, -0.12], stout: 0.18, head: [-0.02, -0.34], tilt: 0.1, face: 0.4, mood: 'calm',
    legs: [[[-0.1, 0.2], [0.14, 0.16], [0.24, 0.36]], [[0, -0.12], [0.14, -0.02], [0.2, -0.12]], [[-0.06, 0.2], [0.2, 0.22], [0.12, 0.4]], [[-0.06, -0.08], [0.06, 0.04], [0.14, 0.0]]],
    tail: [[-0.24, 0.24], [-0.4, 0.2], [-0.46, 0.04], [-0.56, 0]],
    props: (pen) => {
      const { look } = pen;
      pen.poly(look.pale, [[0.12, -0.2], [0.3, -0.26], [0.46, -0.18], [0.46, 0.06], [0.3, -0.02], [0.12, 0.04]]);
      pen.line(look.ink, 0.01, [0.3, -0.25], [0.3, -0.03]);
      for (const y of [-0.16, -0.11, -0.06]) for (const [x, k] of [[0.155, -1], [0.335, 1]]) pen.line(lerpColor(look.ink, look.pale, 0.45), 0.012, [x, y + k * 0.012 + (k > 0 ? -0.01 : 0)], [x + 0.1, y + (k > 0 ? 0.03 : -0.03)]);
    },
  },
  { // Falls, and looks as if that was the plan
    hip: [0.14, -0.14], chest: [-0.06, 0.1], stout: 0.165, head: [-0.22, 0.26], tilt: -0.5, face: -0.5, mood: 'open',
    legs: [[[-0.06, 0.1], [0.08, 0.28], [0, 0.42]], [[0.18, -0.14], [0.36, -0.14], [0.42, -0.32]], [[0.18, -0.18], [0.32, -0.28], [0.26, -0.46]], [[-0.1, 0.06], [-0.32, 0.02], [-0.44, 0.16]]],
    tail: [[0.22, -0.22], [0.12, -0.36], [0.2, -0.48], [0.1, -0.58]],
  },
];

// ── Trampolines. The middle of the net is at zero, the ring is 0.7 wide to both sides. ─────────

const [RX, RY] = [0.7, 0.29];
const ring = (c: Ctx, k: number) => c.ellipse(0, 0, RX * k, RY * k, 0, 0, TAU);

function trampoline(pen: Pen, look: Look, [a, b]: readonly [string, string], floor: string, style: number, sag: number) {
  const steel = lerpColor(look.ink, look.pale, 0.42);
  const net = single(look) ? lerpColor(look.ink, look.pale, 0.2) : lerpColor(look.ink, near(look, [220, 200, 280][wrap(style, 3)], 0.4), 0.3);
  pen.disc(deep(look, floor, 0.3), 0.02, 0.2, RX * 1.08, RY * 1.08);
  for (const x of [-0.56, -0.2, 0.2, 0.56]) {
    const y = Math.sqrt(1 - (x / RX) ** 2) * RY;
    pen.line(look.ink, 0.06, [x, y], [x, y + 0.2]);
    pen.line(steel, 0.032, [x, y], [x, y + 0.19]);
  }
  pen.form(deep(look, a, 0.35), (c) => c.ellipse(0, 0.045, RX, RY, 0, 0, TAU));
  pen.form(a, (c) => ring(c, 1));
  // The padded ring, in bold stripes
  const count = [16, 20, 12, 24][wrap(style, 4)];
  const { ctx } = pen;
  ctx.fillStyle = b;
  ctx.beginPath();
  for (let i = 0; i < count; i += 2) {
    const [t0, t1] = [(i / count) * TAU, ((i + 1) / count) * TAU];
    ctx.moveTo(Math.cos(t0) * RX * 0.985, Math.sin(t0) * RY * 0.985);
    ctx.ellipse(0, 0, RX * 0.985, RY * 0.985, 0, t0, t1);
    ctx.ellipse(0, 0, RX * 0.8, RY * 0.8, 0, t1, t0, true);
    ctx.closePath();
  }
  ctx.fill();
  pen.form(deep(look, floor, 0.45), (c) => ring(c, 0.8));
  // Springs
  pen.stroke(look.pale, 0.016, (c) => {
    for (let i = 0; i < 30; i++) {
      const t = (i / 30) * TAU;
      c.moveTo(Math.cos(t) * RX * 0.79, Math.sin(t) * RY * 0.79);
      c.lineTo(Math.cos(t + 0.05) * RX * 0.69, Math.sin(t + 0.05) * RY * 0.69);
    }
  });
  const cloth = (c: Ctx) => ring(c, 0.7);
  pen.form(net, cloth);
  pen.clip(cloth, () => {
    if (sag > 0) pen.disc(deep(look, net, 0.4), 0, 0.03, RX * 0.5, RY * 0.5);
    pen.stroke(light(look, net, 0.22), 0.01, (c) => {
      for (let i = -5; i < 6; i++) {
        c.moveTo(i * 0.09, -0.3);
        c.quadraticCurveTo(i * 0.09 * (1 - sag * 0.4), sag * 0.2, i * 0.09, 0.3);
        if (Math.abs(i) > 3) continue;
        c.moveTo(-0.6, i * 0.06);
        c.quadraticCurveTo(0, i * 0.06 + sag * 0.16, 0.6, i * 0.06);
      }
    });
  });
}

const single = (look: Look) => look.single;

/** Little strokes that say how fast it went up */
function whoosh(pen: Pen, color: string, y: number, h: number) {
  if (h < 0.16) return;
  for (const [x, a, b] of [[-0.18, 0.1, 0.7], [0, 0, 1], [0.18, 0.2, 0.8]]) pen.line(color, 0.02, [x, y + h * a], [x, y + h * b]);
}

type Turn = (pen: Pen, look: Look, furs: (k: number) => Fur, high: number) => void;

/** Things that happen only now and then */
const EVENTS: readonly Turn[] = [
  (pen, look, furs, high) => { // Has landed on a dog
    const coat = coatOf(look, near(look, 32, 0.5), near(look, 20, 0.28));
    pen.disc(withAlpha(look.ink, 0.45), 0, 0.06, 0.48, 0.13);
    pen.limb(coat.fur, [[-0.4, 0], [-0.54, -0.06], [-0.58, -0.2]], [0.045, 0.036, 0.02]);
    pen.blob(coat.fur, [[-0.46, 0.04], [-0.36, -0.14], [0, -0.16], [0.3, -0.12], [0.36, 0.06], [0, 0.1]]);
    for (const x of [-0.42, 0.2]) pen.ball(coat.soft, x, 0.09, 0.1, 0.05);
    pen.at(0.46, -0.05, 0.2, (h) => drawBeast(h, 'dog', coat, 0.4, 'sour'), 0.12, false, 0.06);
    pen.at(-0.08, -0.12, 0.86, (p) => sitCat(p, furs(0), -0.2, 'closed'));
    for (const [x, y] of [[0.3, -0.42], [0.46, -0.48], [0.62, -0.4]]) pen.poly(near(look, 48, 0.75), starDots(5, 0.05 * (0.8 + high * 0.2), 0.45, x, y), 0.008);
  },
  (pen, look, furs) => { // The fat one
    pen.disc(withAlpha(look.ink, 0.5), 0, 0.07, 0.5, 0.15);
    const fur = furs(1);
    pen.limb(fur.fur, [[0.36, -0.02], [0.6, 0], [0.64, -0.2], [0.54, -0.28]], [0.075, 0.07, 0.06, 0.04]);
    const body: Dot[] = [[0, -0.72], [0.26, -0.6], [0.46, -0.26], [0.38, 0.06], [0, 0.12], [-0.38, 0.06], [-0.46, -0.26], [-0.26, -0.6]];
    pen.blob(fur.fur, body);
    pen.clip((c) => traceSmooth(c, body), () => {
      pen.ctx.save();
      pen.ctx.translate(0, -0.3);
      pen.ctx.scale(0.5, 0.44);
      backOf(pen, fur);
      pen.ctx.restore();
      pen.disc(fur.soft, 0, -0.18, 0.26, 0.26);
    });
    for (const s of [-1, 1]) {
      pen.limb(fur.fur, [[s * 0.3, -0.42], [s * 0.3, -0.24], [s * 0.14, -0.2]], [0.08, 0.07, 0.06]);
      pen.ball(pawOf(fur), s * 0.24, 0.1, 0.12, 0.07);
    }
    pen.limb(fur.collar, [[-0.16, -0.62], [0, -0.58], [0.16, -0.62]], [0.035, 0.035], 0.01);
    pen.at(0, -0.78, 0.25, (h) => drawBeast(h, 'cat', fur, 0, 'calm'), 0, false, 0.05);
  },
  (pen, look, furs) => { // Only comes up to the edge
    const fur = furs(2);
    pen.disc(withAlpha(look.ink, 0.4), 0.02, 0.0, 0.2, 0.06);
    pen.at(0.08, 0.235, 0.74, (p) => {
      p.clip((c) => c.rect(-1, -1, 2, 1.02), () => {
        p.limb(fur.fur, [[0.2, 0.1], [0.4, -0.02], [0.44, -0.24]], [0.05, 0.045, 0.03]);
        p.at(0, -0.12, 0.25, (h) => drawBeast(h, 'cat', fur, 0, 'open'), 0, false, 0.05);
      });
      for (const s of [-1, 1]) p.ball(pawOf(fur), s * 0.24, 0.0, 0.075, 0.06);
    });
    const mouse = coatOf(look, lerpColor(look.ink, look.pale, 0.62));
    pen.disc(withAlpha(look.ink, 0.4), -0.26, 0.0, 0.1, 0.035);
    pen.at(-0.26, -0.4, 0.5, (p) => {
      p.limb(mouse.pink, [[0, 0.1], [0.14, 0.26], [0.02, 0.4]], [0.02, 0.014]);
      for (const s of [-1, 1]) {
        p.limb(mouse.fur, [[s * 0.08, 0.0], [s * 0.24, -0.1]], [0.04, 0.03]);
        p.limb(mouse.fur, [[s * 0.07, 0.14], [s * 0.18, 0.24]], [0.045, 0.035]);
      }
      p.ball(mouse.fur, 0, 0.04, 0.14, 0.17);
      p.at(0, -0.2, 0.17, (h) => drawBeast(h, 'mouse', mouse, 0, 'laugh'), 0, false, 0.07);
    });
  },
  (pen, look, furs, high) => { // Does not come down again
    const fur = furs(3);
    const y = -0.72 - high * 0.2;
    pen.disc(withAlpha(look.ink, 0.35), 0, 0.02, 0.12, 0.04);
    for (const [k, [x, dy]] of ([[-0.22, -0.42], [0.2, -0.46], [0, -0.58]] as const).entries()) {
      const color = [near(look, 0, 0.55), near(look, 210, 0.5), near(look, 46, 0.7)][k];
      pen.line(look.ink, 0.01, [x, y + dy + 0.16], [0, y - 0.2]);
      pen.ball(color, x, y + dy, 0.14, 0.17);
      pen.disc(look.pale, x - 0.05, y + dy - 0.06, 0.025, 0.045, 0.5);
    }
    pen.at(0, y, 0.8, (p) => airCat(p, fur, { ...LEAPS[6], mood: 'closed', legs: [[[-0.08, 0.24], [-0.12, 0.34], [-0.1, 0.48]], [[0.08, 0.24], [0.12, 0.34], [0.12, 0.48]], [[-0.1, -0.12], [-0.22, -0.24], [-0.05, -0.32]], [[0.1, -0.12], [0.22, -0.26], [0.05, -0.36]]] }));
  },
  (pen, look, furs, high) => { // Two at once meet in the air
    pen.disc(withAlpha(look.ink, 0.4), 0, 0.01, 0.34, 0.08);
    pen.at(-0.3, -0.52 * high - 0.08, 0.72, (p) => airCat(p, furs(4), LEAPS[2]), 0.1);
    pen.at(0.34, -0.72 * high - 0.12, 0.72, (p) => airCat(p, furs(5), LEAPS[2]), 0.1, true);
  },
  (pen, look, furs, high) => { // A bird asks what that is for
    pen.disc(withAlpha(look.ink, 0.4), 0.05, 0.02, 0.2, 0.05);
    pen.at(0.1, -0.5 * high - 0.1, 0.86, (p) => airCat(p, furs(6), LEAPS[4]));
    pen.at(-0.5, 0.1, 0.24, (p) => plumpBird(p, near(look, 210, 0.5), near(look, 46, 0.66), near(look, 30, 0.6), { mood: 'open' }), 0, false, 0.04);
  },
];

// scheme-mode: semantic — a pale floor, rings striped in two colours of the palette, cats in their natural coats
export const trampolineParkCats: PatternGenerator = {
  name: 'trampoline-park-cats',
  displayName: 'Trampoline Park Cats',
  description:
    'The cats have rented the trampolines and pretend that it is nothing: one hangs in the air and washes, one has landed on a dog, a fat one brings the whole row down, a kitten only gets as high as the edge, and one refuses to come down again.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'trampolineSize');
    const jumps = getParam(options, paramDefs, 'jumps');
    const coats = Math.round(getParam(options, paramDefs, 'coats'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const coatOrder = mixed(Array.from({ length: 12 }, (_, k) => k), forkRand(rand));
    const leapOrder = mixed(LEAPS, forkRand(rand));
    const eventOrder = mixed(EVENTS, forkRand(rand));
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.4, 104, 0.012);

    const colors = look.brights;
    const start = Math.floor(first * 60);
    const [step, down] = [1.62, 1.26];
    const [offX, offY] = [(slideX - 0.5) * step, 0.42 + (slideY - 0.5) * down];
    const floor = look.single ? lerpColor(bg, night ? pale : ink, 0.06) : lerpColor(bg, near(look, 195, 0.7), night ? 0.12 : 0.24);
    pen.flat(floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Mats on the floor
    const mat = lerpColor(floor, night ? pale : ink, 0.055);
    const mat2 = look.single ? lerpColor(floor, pale, 0.3) : lerpColor(floor, near(look, 46, 0.75), night ? 0.1 : 0.3);
    for (const row of repeats(offY, down / 2, halfY, 0.6)) for (const i of repeats(offX, step / 2, halfX, 0.6)) {
      if (wrap(i + row, 2)) continue;
      const [x, y] = [offX + (i * step) / 2, offY + (row * down) / 2 + down * 0.25];
      pen.facet(wrap(i + row * 3, 4) ? mat : mat2, [x - step / 2, y], [x, y - down / 2], [x + step / 2, y], [x, y + down / 2]);
    }

    for (const row of repeats(offY, down, halfY, 1.5)) for (const i of repeats(offX + (wrap(row, 2) * step) / 2, step, halfX, 1.1)) {
      const own = rolls(placeAt(row, i), 5);
      const n = i * 3 + row * 7 + start;
      const x = offX + (wrap(row, 2) * step) / 2 + i * step + (own[0] - 0.5) * 0.1;
      const y = offY + row * down + (own[1] - 0.5) * 0.08;
      const event = wrap(i + row * 2 + start, 3) === 0 ? eventOrder[wrap(Math.floor((i + row * 2 + start) / 3) + row, EVENTS.length)] : null;
      const a = distinct(floor, [colors[wrap(n, colors.length)], ...colors, ink, pale], 70);
      const b = distinct(a, [wrap(n, 3) ? pale : colors[wrap(n + 2, colors.length)], pale, ink], 70);
      const furs = (k: number) => furOf(look, floor, coatOrder[wrap(n + k * 5, coats)], distinct(floor, [colors[wrap(n + k + 1, colors.length)], a], 40));
      pen.at(x, y, size, (p) => {
        trampoline(p, look, [a, b], floor, n, event === EVENTS[1] ? 1 : event === EVENTS[0] ? 0.6 : 0);
        if (event) return event(p, look, furs, jumps);
        // The higher the jump, the smaller the shadow
        const high = (0.36 + own[2] * 0.42) * jumps;
        const s = 1.05 - high * 0.5;
        p.disc(withAlpha(ink, 0.5), 0, 0.01, 0.42 * s, 0.13 * s);
        whoosh(p, pale, -high + 0.34, high - 0.36);
        p.at((own[3] - 0.5) * 0.16, -high - 0.14, 0.94, (q) => airCat(q, furs(0), leapOrder[wrap(n + row, LEAPS.length)]), (own[3] - 0.5) * 0.3, own[4] < 0.5);
      }, 0, false, 0.013);
    }
    ctx.restore();
  },
};
