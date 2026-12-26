import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'holeSize', label: 'Hole Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dwellers', label: 'Dwellers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spreads', label: 'Spreads', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Laying out ─────────

/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
}

/** Lays things of different widths side by side, over and over, and returns those that can show */
function chain<T extends { wide: number }>(items: readonly T[], from: number, halfX: number, margin = 1): { item: T; x: number; index: number }[] {
  const period = items.reduce((sum, { wide }) => sum + wide, 0);
  const result: { item: T; x: number; index: number }[] = [];
  for (let lap = Math.floor((-halfX - margin - from) / period) - 1; from + lap * period < halfX + margin; lap++) {
    let left = from + lap * period;
    items.forEach((item, i) => {
      const x = left + item.wide / 2;
      left += item.wide;
      if (x > -halfX - margin && x < halfX + margin) result.push({ item, x, index: lap * items.length + i });
    });
  }
  return result;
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

interface Print {
  /** Number of the fabric */
  kind: number;
  base: string;
  a: string;
  b: string;
  size: number;
}

/** A print whose colours are easy to tell from each other */
function printOf({ pale, ink }: Look, colors: readonly string[], base: string, kind: number, roll: number, size = 0.07): Print {
  const from = Math.floor(roll * colors.length);
  const a = distinct(base, [pick([pale, colors[from]], (roll * 7) % 1), ...colors.slice(from), pale, ink], 95);
  return { kind, base, a, b: distinct(base, [...colors.filter((color) => color !== a), pale, ink], 70), size };
}

const PRINTS = [0, 1, 12, 5, 4, 7, 9, 2, 3, 6, 10, 15, 11, 14, 8, 13];
const fill = (pen: Pen, { kind, base, a, b, size }: Print, area: Area) => fabric(pen, kind, area, base, a, b, size);

/** A puffy cloud about two units wide, standing on y = 0 */
const cloudTrace = (c: Ctx) => {
  c.moveTo(-1, 0);
  c.arc(-0.72, -0.24, 0.28, Math.PI * 0.6, Math.PI * 1.6);
  c.arc(-0.2, -0.46, 0.4, Math.PI * 1.05, Math.PI * 1.85);
  c.arc(0.42, -0.34, 0.32, Math.PI * 1.3, Math.PI * 1.95);
  c.arc(0.8, -0.2, 0.2, Math.PI * 1.4, Math.PI * 0.5);
  c.closePath();
};

/** A note of music, about one unit high */
function note(pen: Pen, x: number, y: number, size: number, color: string, pair = false, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.disc(color, 0, 0, 0.2, 0.15, -0.4);
    p.line(color, 0.09, [0.17, -0.04], [0.17, -0.85]);
    if (pair) {
      p.disc(color, 0.6, -0.08, 0.2, 0.15, -0.4);
      p.line(color, 0.09, [0.77, -0.12], [0.77, -0.93]);
      p.line(color, 0.17, [0.19, -0.82], [0.75, -0.9]);
    } else p.curve(color, 0.11, [[0.18, -0.82], [0.46, -0.6], [0.42, -0.34]]);
  }, turn);
}

interface Loaf {
  look: Look;
  colors: readonly string[];
  crumb: string;
  crust: string;
  /** Inside a cave */
  cave: string;
  serial: number;
}

const toneOf = ({ look, colors, cave, serial }: Loaf, k: number) => distinct(cave, [colors[wrap(serial + k, colors.length)], ...colors, look.pale, look.ink], 85);

// ── Who lives here. All are one unit tall and stand on zero. ─────────

type Sort = 'ant' | 'beetle' | 'ladybird' | 'bee' | 'caterpillar' | 'spider' | 'snail' | 'moth' | 'hopper' | 'mouse';

interface Way {
  mood?: Mood;
  /** Where the two upper hands go */
  hands?: readonly [Dot, Dot];
  hat?: string;
  /** Lies in bed: only the head */
  head?: boolean;
  tone?: string;
}

function dweller(pen: Pen, loaf: Loaf, sort: Sort, x: number, y: number, size: number, way: Way = {}, mirror = false) {
  const { look } = loaf;
  const dark = distinct(loaf.cave, [look.pale, look.ink], 120);
  const { mood = 'smile', hands = [[-0.34, -0.36], [0.34, -0.36]] } = way;
  const green = distinct(loaf.cave, [near(look, 120, 0.5), look.pale], 60);
  const body = way.tone ?? ({
    ant: distinct(loaf.cave, [near(look, 8, 0.3), look.ink, look.pale], 60),
    beetle: toneOf(loaf, 1),
    ladybird: distinct(loaf.cave, [near(look, 4, 0.48), look.pale], 60),
    bee: distinct(loaf.cave, [near(look, 48, 0.74), look.pale, look.ink], 60),
    caterpillar: green,
    spider: toneOf(loaf, 2),
    snail: toneOf(loaf, 3),
    moth: toneOf(loaf, 4),
    hopper: green,
    mouse: distinct(loaf.cave, [lerpColor(look.ink, look.pale, 0.62), look.pale, look.ink], 60),
  } as const)[sort];
  const mark = distinct(body, [look.ink, look.pale], 90);
  pen.at(x, y, size, (p) => {
    const limb = (...dots: Dot[]) => p.line(dark, 0.055, ...dots);
    const face = (hx: number, hy: number, r: number, skin: string) => {
      for (const s of [-1, 1]) if (sort !== 'mouse') {
        p.curve(dark, 0.04, [[hx + s * r * 0.4, hy - r * 0.8], [hx + s * r * 0.7, hy - r * 1.7], [hx + s * r * 1.2, hy - r * 1.9]]);
        p.disc(dark, hx + s * r * 1.2, hy - r * 1.9, 0.04);
      }
      p.ball(skin, hx, hy, r, r * 0.94);
      const line = distinct(skin, [look.ink, look.pale], 100);
      for (const s of [-1, 1]) {
        if (mood === 'closed' || mood === 'laugh') p.arc(line, 0.032, hx + s * r * 0.4, hy, r * 0.2, mood === 'laugh' ? Math.PI : 0, mood === 'laugh' ? TAU : Math.PI);
        else {
          p.disc(look.pale, hx + s * r * 0.4, hy - r * 0.05, r * 0.32, r * 0.38);
          p.disc(look.ink, hx + s * r * 0.4 + r * 0.05, hy, r * 0.18, r * 0.22);
        }
      }
      if (mood === 'open') p.disc(line, hx, hy + r * 0.56, r * 0.16, r * 0.2);
      else if (mood === 'sour') p.arc(line, 0.032, hx, hy + r * 0.8, r * 0.3, Math.PI * 1.2, Math.PI * 1.8);
      else p.arc(line, 0.032, hx, hy + r * 0.3, r * 0.34, 0.3, Math.PI - 0.3);
      if (way.hat) {
        p.form(way.hat, (c) => c.arc(hx, hy - r * 0.55, r * 0.72, Math.PI, TAU));
        p.ball(look.pale, hx, hy - r * 1.3, r * 0.24);
      }
    };
    if (way.head) {
      face(0, -0.24, 0.24, sort === 'ladybird' || sort === 'bee' ? mark : body);
      return;
    }
    if (sort === 'mouse') {
      p.curve(near(look, 8, 0.6), 0.05, [[-0.2, -0.1], [-0.5, -0.04], [-0.62, -0.22]]);
      p.blob(body, [[0, -0.62], [0.24, -0.4], [0.28, -0.08], [0, 0], [-0.28, -0.08], [-0.24, -0.4]]);
      p.disc(light(look, body, 0.5), 0, -0.22, 0.15, 0.18);
      for (const [i, hand] of hands.entries()) p.limb(body, [[i ? 0.17 : -0.17, -0.44], hand], [0.06, 0.045]);
      for (const s of [-1, 1]) p.ball(near(look, 8, 0.6), s * 0.13, -0.02, 0.1, 0.045);
      p.at(0, -0.76, 0.25, (h) => drawBeast(h, 'mouse', coatOf(look, body), 0.2, mood), 0, false, 0.1);
      return;
    }
    if (sort === 'snail') {
      p.blob(body, [[-0.52, 0], [-0.3, -0.14], [0.16, -0.16], [0.24, -0.5], [0.46, -0.5], [0.44, -0.08], [0.3, 0]]);
      const shell = distinct(body, [toneOf(loaf, 0), look.pale], 70);
      p.ball(shell, -0.12, -0.4, 0.32);
      p.stroke(distinct(shell, [look.pale, look.ink], 60), 0.06, (c) => {
        for (let i = 0; i < 20; i++) c.lineTo(...polar(0.24 * (1 - i / 20), i * 0.6, -0.12, -0.4));
      });
      face(0.36, -0.58, 0.17, body);
      return;
    }
    if (sort === 'caterpillar') {
      for (let i = 0; i < 5; i++) {
        const [cx, cy] = [-0.4 + i * 0.15 - (i > 3 ? 0.06 : 0), i < 3 ? -0.17 : -0.17 - (i - 2) * 0.2];
        if (i < 4) limb([cx, cy + 0.1], [cx, 0]);
        p.ball(i % 2 ? light(look, body, 0.35) : body, cx, cy, 0.16);
      }
      limb([0.1, -0.42], [hands[1][0], hands[1][1]]);
      face(0.12, -0.76, 0.21, body);
      return;
    }
    if (sort === 'spider') {
      for (const s of [-1, 1]) for (const [dx, dy] of [[0.5, 0], [0.62, -0.02], [0.6, -0.5]]) limb([s * 0.12, -0.32], [s * dx * 0.72, dy - 0.5], [s * dx, dy]);
      p.ball(body, 0, -0.3, 0.27, 0.25);
      for (const s of [-1, 0, 1]) p.disc(mark, s * 0.12, -0.22 + Math.abs(s) * 0.05, 0.035);
      face(0, -0.62, 0.2, body);
      return;
    }
    if (sort === 'hopper') for (const s of [-1, 1]) p.limb(body, [[s * 0.1, -0.24], [s * 0.42, -0.6], [s * 0.36, 0]], [0.05, 0.035, 0.025]);
    else for (const s of [-1, 1]) limb([s * 0.08, -0.2], [s * 0.13, 0], [s * 0.2, 0]);
    if (sort === 'moth' || sort === 'bee') for (const s of [-1, 1]) {
      if (sort === 'moth') {
        p.blob(body, [[s * 0.04, -0.5], [s * 0.52, -0.86], [s * 0.6, -0.5], [s * 0.36, -0.36], [s * 0.42, -0.08], [s * 0.08, -0.2]]);
        p.disc(mark, s * 0.4, -0.58, 0.08);
      } else p.form(withAlpha(look.pale, 0.8), (c) => c.ellipse(s * 0.28, -0.52, 0.2, 0.11, -s * 0.5, 0, TAU));
    }
    if (sort === 'ant') {
      p.ball(body, 0, -0.18, 0.17, 0.17);
      p.ball(body, 0, -0.43, 0.105, 0.12);
    } else {
      const slim = sort === 'hopper' || sort === 'moth';
      const w = slim ? 0.13 : 0.24;
      const trunk = (c: Ctx) => c.ellipse(0, -0.32, w, 0.27, 0, 0, TAU);
      p.form(sort === 'moth' ? mark : body, trunk);
      p.clip(trunk, () => {
        if (sort === 'bee') for (const dy of [-0.42, -0.24, -0.06]) p.flat(look.ink, -0.3, dy, 0.6, 0.08);
        else if (sort === 'ladybird') {
          p.line(look.ink, 0.03, [0, -0.6], [0, 0]);
          for (const [dx, dy] of [[0.12, -0.42], [0.13, -0.2], [-0.12, -0.42], [-0.13, -0.2]]) p.disc(look.ink, dx, dy, 0.05);
        } else if (sort === 'beetle') {
          p.line(mark, 0.03, [0, -0.6], [0, 0]);
          for (const s of [-1, 1]) p.line(mark, 0.03, [s * 0.1, -0.5], [s * 0.13, -0.1]);
        }
      });
    }
    for (const [i, hand] of hands.entries()) limb([i ? 0.1 : -0.1, -0.46], hand);
    face(0, -0.72, 0.2, sort === 'ladybird' ? distinct(loaf.cave, [look.ink, look.pale], 60) : sort === 'moth' ? mark : body);
  }, 0, mirror, 0.028);
}

// ── Rooms. The floor is at zero, the ceiling at -1; w is half of the width. ─────────

const glow = (pen: Pen, { look }: Loaf, x: number, y: number, r: number) => {
  pen.disc(withAlpha(near(look, 48, 0.9), 0.35), x, y, r * 2.6);
  pen.ball(near(look, 48, 0.88), x, y, r);
};

function table(pen: Pen, loaf: Loaf, x: number, h: number, w: number) {
  const wood = distinct(loaf.cave, [near(loaf.look, 26, 0.4), loaf.look.pale], 40);
  for (const s of [-1, 1]) pen.line(wood, 0.05, [x + s * w * 0.7, -h], [x + s * w * 0.8, 0]);
  pen.box(wood, x - w, -h - 0.05, w * 2, 0.07, 0.02);
}

type Room = (pen: Pen, loaf: Loaf, w: number, home: boolean) => void;

const HALLS: readonly Room[] = [
  (pen, loaf, w, home) => { // The ants have a ball
    const { look } = loaf;
    const gold = near(look, 46, 0.72);
    const floor = distinct(loaf.cave, [look.pale, look.ink], 40);
    for (let i = 0; i < 12; i++) if (i % 2) pen.flat(floor, -w + (i * w) / 6, -0.07, w / 6, 0.09);
    for (const x of [-0.42, 0.42]) {
      pen.line(gold, 0.025, [x * w, -1], [x * w, -0.84]);
      pen.arc(gold, 0.04, x * w, -0.86, 0.17, 0, Math.PI);
      for (const dx of [-0.17, 0, 0.17]) glow(pen, loaf, x * w + dx, dx ? -0.91 : -0.74, 0.045);
    }
    if (!home) return;
    for (const [i, x] of [-0.68, -0.34, 0.06, 0.4, 0.74].entries()) dweller(pen, loaf, 'ant', x * w, -0.02, 0.6 - (i % 2) * 0.05, { mood: i % 2 ? 'laugh' : 'closed', hands: [[-0.36, i % 2 ? -0.7 : -0.3], [0.36, i % 2 ? -0.3 : -0.7]], hat: i === 2 ? toneOf(loaf, 1) : undefined });
  },
  (pen, loaf, w, home) => { // Two neighbours without a wall
    const { look, crumb } = loaf;
    glow(pen, loaf, -w * 0.62, -0.8, 0.05);
    glow(pen, loaf, w * 0.62, -0.8, 0.05);
    for (const [y0, y1] of [[-1.05, -0.72], [-0.2, 0.05]]) pen.blob(crumb, [[-0.1, y0], [0.1, y0], [0.13, y1], [0.04, (y0 + y1) / 2 + (y0 < -1 ? 0.26 : -0.2)], [-0.06, (y0 + y1) / 2 + (y0 < -1 ? 0.18 : -0.24)], [-0.13, y1]]);
    for (const [x, y] of [[-0.24, -0.04], [0.2, -0.05], [0.3, -0.03], [-0.02, -0.28], [0.1, -0.52]]) pen.ball(crumb, x, y, 0.05, 0.04, 0, 0.014);
    if (!home) return;
    dweller(pen, loaf, 'beetle', -0.46, 0, 0.72, { mood: 'laugh', hands: [[-0.34, -0.3], [0.52, -0.52]] });
    dweller(pen, loaf, 'caterpillar', 0.48, 0, 0.72, { mood: 'open', hands: [[0, 0], [0.56, -0.52]] }, true);
    pen.at(-0.82, 0, 1, (p) => {
      p.limb(near(look, 26, 0.36), [[0, 0], [0.06, -0.42]], [0.022], 0.012);
      p.box(lerpColor(look.ink, look.pale, 0.45), -0.06, -0.52, 0.24, 0.12, 0.02, 0.014);
    });
  },
];

const ROOMS: readonly Room[] = [
  (pen, loaf, w, home) => { // Jam on the ceiling
    const { look } = loaf;
    const jam = near(look, 345, 0.36);
    pen.blob(jam, [[-w * 0.9, -1.1], [w * 0.9, -1.1], [w * 0.7, -0.8], [w * 0.46, -0.84], [w * 0.36, -0.55], [w * 0.2, -0.82], [-w * 0.1, -0.8], [-w * 0.24, -0.62], [-w * 0.4, -0.84], [-w * 0.7, -0.78]], 0.016);
    pen.line(light(look, jam, 0.6), 0.035, [-w * 0.5, -0.9], [-w * 0.2, -0.9]);
    pen.ball(jam, w * 0.36, -0.36, 0.045, 0.06, 0, 0.014);
    pen.disc(jam, w * 0.36, -0.03, 0.17, 0.04);
    if (home) dweller(pen, loaf, 'beetle', -w * 0.22, 0, 0.62, { mood: 'sour', hands: [[-0.36, -0.3], [0.4, -0.76]], hat: toneOf(loaf, 2) });
  },
  (pen, loaf, w, home) => { // A bed under the lamp
    const { look } = loaf;
    glow(pen, loaf, w * 0.55, -0.62, 0.06);
    const wood = near(look, 26, 0.4);
    pen.box(wood, -w * 0.82, -0.52, 0.07, 0.52, 0.02);
    pen.box(look.pale, -w * 0.78, -0.3, w * 1.45, 0.2, 0.06);
    if (home) dweller(pen, loaf, 'ladybird', -w * 0.5, -0.24, 0.85, { head: true, mood: 'closed', hat: toneOf(loaf, 1) });
    const quilt = toneOf(loaf, 3);
    const trace = (c: Ctx) => c.roundRect(-w * 0.34, -0.42, w * 1.08, 0.34, [0.14, 0.08, 0.02, 0.02]);
    pen.form(quilt, trace);
    pen.clip(trace, () => fill(pen, printOf(look, loaf.colors, quilt, PRINTS[wrap(loaf.serial, 9)], 0.4, 0.14), [-w, -0.5, w, 0]));
    pen.box(wood, w * 0.72, -0.36, 0.07, 0.36, 0.02);
  },
  (pen, loaf, w, home) => { // Stairs for one who is slow
    const { look } = loaf;
    const step = distinct(loaf.cave, [toneOf(loaf, 0), look.pale], 40);
    for (let i = 0; i < 5; i++) pen.box(step, -w * 0.2 + i * w * 0.2, -0.13 * (i + 1), w * 1.1 - i * w * 0.2, 0.13, 0.01, 0.014);
    glow(pen, loaf, -w * 0.5, -0.78, 0.055);
    if (home) {
      pen.at(w * 0.22, -0.38, 1, (p) => dweller(p, loaf, 'snail', 0, 0, 0.5, { mood: 'calm' }), -0.4);
      dweller(pen, loaf, 'ant', -w * 0.55, 0, 0.5, { mood: 'open', hands: [[-0.3, -0.3], [0.42, -0.72]] });
    }
  },
  (pen, loaf, w, home) => { // Supper
    const { look } = loaf;
    table(pen, loaf, w * 0.28, 0.34, 0.27);
    pen.box(toneOf(loaf, 1), w * 0.28 - 0.14, -0.58, 0.28, 0.2, [0.01, 0.01, 0.06, 0.06]);
    for (const dx of [-0.06, 0.06]) pen.curve(look.pale, 0.03, [[w * 0.28 + dx, -0.64], [w * 0.28 + dx + 0.04, -0.72], [w * 0.28 + dx, -0.8]]);
    if (home) dweller(pen, loaf, 'mouse', -w * 0.36, 0, 0.72, { mood: 'laugh', hands: [[-0.3, -0.3], [0.36, -0.54]] });
  },
  (pen, loaf, w, home) => { // Has knitted the hammock too
    const { look } = loaf;
    const thread = distinct(loaf.cave, [look.pale, look.ink], 60);
    for (const y of [-0.36, -0.42]) pen.curve(thread, 0.022, [[-w * 0.95, y - 0.34], [0, y + 0.24], [w * 0.95, y - 0.34]]);
    for (let i = -4; i < 5; i++) pen.line(thread, 0.016, [i * w * 0.19, -0.2 - Math.abs(i) ** 1.5 * 0.055], [i * w * 0.19 + 0.04, -0.12 - Math.abs(i) ** 1.5 * 0.055]);
    if (home) dweller(pen, loaf, 'spider', 0, -0.16, 0.72, { mood: 'closed' });
    pen.ball(toneOf(loaf, 1), w * 0.5, -0.07, 0.075);
  },
  (pen, loaf, w, home) => { // Honey and a good book
    const { look } = loaf;
    const honey = near(look, 40, 0.62);
    pen.box(honey, w * 0.36, -0.34, 0.28, 0.34, 0.05);
    pen.box(look.pale, w * 0.36 - 0.02, -0.4, 0.32, 0.08, 0.02);
    pen.disc(light(look, honey, 0.6), w * 0.36 + 0.07, -0.2, 0.03, 0.08);
    glow(pen, loaf, 0, -0.86, 0.05);
    if (!home) return;
    dweller(pen, loaf, 'bee', -w * 0.24, 0, 0.7, { mood: 'calm', hands: [[-0.16, -0.36], [0.16, -0.36]] });
    pen.poly(look.pale, [[-w * 0.24 - 0.19, -0.36], [-w * 0.24, -0.32], [-w * 0.24 + 0.19, -0.36], [-w * 0.24 + 0.19, -0.16], [-w * 0.24, -0.12], [-w * 0.24 - 0.19, -0.16]], 0.016);
  },
  (pen, loaf, w, home) => { // Plays every night
    const { look } = loaf;
    const tone = distinct(loaf.cave, [look.pale, look.ink], 70);
    note(pen, w * 0.34, -0.52, 0.3, tone, true);
    note(pen, -w * 0.62, -0.6, 0.24, tone);
    if (!home) return;
    dweller(pen, loaf, 'hopper', -0.08, 0, 0.78, { mood: 'laugh', hands: [[-0.06, -0.3], [0.42, -0.5]] });
    pen.ball(near(look, 20, 0.42), -0.08, -0.26, 0.09, 0.12, 0.6, 0.016);
    pen.line(look.ink, 0.03, [0.0, -0.36], [0.2, -0.56]);
  },
  (pen, loaf, w, home) => { // Loves the lamp
    glow(pen, loaf, w * 0.42, -0.56, 0.1);
    pen.line(loaf.look.ink, 0.03, [w * 0.42, -1], [w * 0.42, -0.66]);
    if (home) dweller(pen, loaf, 'moth', -w * 0.3, -0.1, 0.74, { mood: 'open', hands: [[-0.2, -0.3], [0.44, -0.62]] });
  },
];

interface Cave {
  x: number;
  y: number;
  w: number;
  h: number;
  hall?: boolean;
}

interface Bread {
  /** Width of the slice with its place */
  wide: number;
  trace: (c: Ctx, more: number) => void;
  caves: readonly Cave[];
  /** Colour of crumb and crust: hue and brightness */
  tone: readonly [crumb: number, light: number, crust: number, dark: number];
  /** The highest point */
  top: number;
}

const BREADS: readonly Bread[] = [
  { wide: 1.3, top: -1.04, tone: [44, 0.9, 26, 0.42], trace: (c, m) => { // Toast
    c.moveTo(-0.5 - m, m);
    c.lineTo(-0.5 - m, -0.58);
    c.bezierCurveTo(-0.74 - m, -0.66, -0.66 - m, -1.04 - m, -0.3, -1.04 - m);
    c.lineTo(0.3, -1.04 - m);
    c.bezierCurveTo(0.66 + m, -1.04 - m, 0.74 + m, -0.66, 0.5 + m, -0.58);
    c.lineTo(0.5 + m, m);
    c.closePath();
  }, caves: [{ x: 0, y: -0.1, w: 0.4, h: 0.27, hall: true }, { x: -0.25, y: -0.48, w: 0.19, h: 0.27 }, { x: 0.22, y: -0.46, w: 0.2, h: 0.28 }, { x: 0.02, y: -0.83, w: 0.13, h: 0.15 }] },
  { wide: 1.42, top: -0.98, tone: [36, 0.8, 18, 0.34], trace: (c, m) => { // Farmhouse loaf
    c.moveTo(-0.56, m);
    c.bezierCurveTo(-0.72 - m, m, -0.72 - m, -0.3, -0.6 - m, -0.52);
    c.bezierCurveTo(-0.4, -1.14 - m, 0.4, -1.14 - m, 0.6 + m, -0.52);
    c.bezierCurveTo(0.72 + m, -0.3, 0.72 + m, m, 0.56, m);
    c.closePath();
  }, caves: [{ x: -0.3, y: -0.12, w: 0.24, h: 0.3 }, { x: 0.29, y: -0.1, w: 0.25, h: 0.28 }, { x: 0.0, y: -0.52, w: 0.38, h: 0.26, hall: true }] },
  { wide: 1.2, top: -0.92, tone: [22, 0.5, 14, 0.2], trace: (c, m) => c.roundRect(-0.52 - m, -0.92 - m, 1.04 + m * 2, 0.92 + m * 2, 0.09 + m), // Black bread
    caves: [{ x: 0, y: -0.08, w: 0.38, h: 0.25, hall: true }, { x: -0.24, y: -0.42, w: 0.2, h: 0.23 }, { x: 0.24, y: -0.44, w: 0.19, h: 0.25 }, { x: -0.02, y: -0.74, w: 0.12, h: 0.12 }] },
  { wide: 1.36, top: -0.8, tone: [48, 0.94, 34, 0.56], trace: (c, m) => c.ellipse(0, -0.4, 0.62 + m, 0.4 + m, 0, 0, TAU), // Long white loaf, cut at a slant
    caves: [{ x: -0.29, y: -0.24, w: 0.21, h: 0.29 }, { x: 0.27, y: -0.2, w: 0.23, h: 0.3 }] },
  { wide: 1.24, top: -1.0, tone: [30, 0.66, 12, 0.3], trace: (c, m) => c.ellipse(0, -0.5, 0.54 + m, 0.5 + m, 0, 0, TAU), // Round loaf with seeds
    caves: [{ x: 0, y: -0.52, w: 0.36, h: 0.27, hall: true }, { x: -0.2, y: -0.14, w: 0.18, h: 0.26 }, { x: 0.21, y: -0.14, w: 0.18, h: 0.26 }] },
];

const RIND = 0.065;

function slice(pen: Pen, bread: Bread, loaf: Loaf, size: number, roll: (k: number) => number[], homes: number) {
  const { look, crumb, crust, cave } = loaf;
  pen.form(crust, (c) => bread.trace(c, 0), 0.016);
  pen.form(crumb, (c) => bread.trace(c, -RIND), 0);
  pen.clip((c) => bread.trace(c, -RIND), () => {
    // Small holes everywhere
    const shade = lerpColor(crumb, cave, 0.5);
    for (let i = 0; i < 44; i++) {
      const [dx, dy, r] = roll(i);
      const [x, y, s] = [(dx - 0.5) * 1.3, -dy * 1.04, 0.014 + r * r * 0.05];
      if (bread.caves.some((c) => Math.abs(x - c.x) < c.w * size * 1.04 + s + 0.03 && y > c.y - c.h * size * 1.1 - s - 0.03 && y < c.y + s + 0.03)) continue;
      pen.disc(shade, x, y, s * 1.25, s, dx * 3);
      if (i % 4 === 0) pen.disc(deep(look, crumb, 0.24), x + 0.04, y - 0.03, 0.007, 0.012, dy * 6);
    }
  });
  bread.caves.forEach((place, i) => {
    const [who, there] = roll(100 + i);
    const [w, h] = [place.w * size * 1.04, place.h * size * 1.1];
    const shape = (more: number): Dot[] => [[-w - more, -h * 0.3], [-w * 0.86 - more, 0.012 + more], [0, 0.02 + more], [w * 0.88 + more, 0.012 + more], [w + more, -h * 0.4], [w * 0.7 + more * 0.6, -h * 0.9 - more], [w * 0.1, -h - more], [-w * 0.62 - more * 0.6, -h * 0.94 - more]];
    pen.at(place.x, place.y, 1, (p) => {
      p.blob(deep(look, crumb, 0.18), shape(0.018), 0);
      p.blob(cave, shape(0), 0.01);
      if (h < 0.17) return; // Too small for anybody but one who looks out
      p.clip((c) => traceSmooth(c, shape(0)), () => {
        p.disc(lerpColor(cave, near(look, 46, 0.86), 0.28), 0, -h * 0.5, w * 0.8, h * 0.42);
        const list = place.hall ? HALLS : ROOMS;
        const own = { ...loaf, serial: loaf.serial + i * 2 };
        p.at(0, -0.012, h, (q) => list[wrap(loaf.serial * (place.hall ? 1 : 3) + i * 3 + Math.floor(who * 2), list.length)](q, own, w / h, there < homes), 0, false, 0.02);
      });
    });
    if (h < 0.17 && there < homes) pen.at(place.x, place.y, 0.16, (p) => dweller(p, loaf, 'caterpillar', 0.02, 0.12, 0.95, { mood: 'open' }));
  });
}

/** Butter, jam or honey over the top, flat and shiny */
function spread(pen: Pen, bread: Bread, { look }: Loaf, kind: number, side: number) {
  const color = [near(look, 50, 0.86), near(look, 345, 0.38), near(look, 38, 0.62)][kind];
  const y = bread.top;
  pen.clip((c) => {
    c.rect(-1, -2, 2, 2);
    bread.trace(c, 0.035);
  }, () => undefined);
  pen.clip((c) => bread.trace(c, 0.04), () => {
    const x = side * 0.1;
    pen.blob(color, [[-0.8, y - 0.2], [0.8, y - 0.2], [0.62, y + 0.1], [x + 0.36, y + 0.12], [x + 0.3, y + 0.26], [x + 0.2, y + 0.23], [x + 0.16, y + 0.12], [x - 0.02, y + 0.1], [x - 0.08, y + 0.2], [x - 0.17, y + 0.12], [x - 0.3, y + 0.13], [x - 0.36, y + 0.27], [x - 0.44, y + 0.22], [-0.62, y + 0.12]], 0.016);
    pen.curve(light(look, color, 0.75), 0.026, [[x - 0.3, y + 0.055], [x, y + 0.035], [x + 0.2, y + 0.05]]);
    pen.disc(light(look, color, 0.75), x + 0.25, y + 0.17, 0.016, 0.035);
  });
}

/** Comes from above, like weather */
function knife(pen: Pen, { look }: Loaf) {
  const steel = lerpColor(look.ink, look.pale, 0.78);
  const butter = near(look, 50, 0.86);
  pen.at(0, 0, 1, (p) => {
    p.form(steel, (c) => {
      c.moveTo(-0.5, -0.03);
      c.bezierCurveTo(-0.6, 0.12, -0.3, 0.13, 0.2, 0.09);
      c.lineTo(0.24, -0.05);
      c.lineTo(-0.38, -0.08);
      c.quadraticCurveTo(-0.46, -0.08, -0.5, -0.03);
    });
    p.line(look.pale, 0.016, [-0.4, 0.0], [0.14, -0.005]);
    p.limb(near(look, 5, 0.42), [[0.27, 0.015], [0.72, 0]], [0.05, 0.062]);
    for (const x of [0.38, 0.58]) p.disc(look.pale, x, 0.008, 0.016);
    p.blob(butter, [[-0.48, -0.06], [-0.3, -0.22], [-0.1, -0.16], [0.08, -0.2], [0.14, -0.04], [0.04, 0.05], [0.0, 0.2], [-0.07, 0.16], [-0.1, 0.05], [-0.26, 0.07], [-0.3, 0.27], [-0.37, 0.23], [-0.38, 0.06]], 0.016);
    p.curve(light(look, butter, 0.8), 0.022, [[-0.36, -0.08], [-0.26, -0.15], [-0.14, -0.1]]);
  }, -0.12);
}

// scheme-mode: semantic — breads in the warm end of the palette, the sky in the cool one, dwellers and beds in all its colours
export const breadCrumbCaves: PatternGenerator = {
  name: 'bread-crumb-caves',
  displayName: 'Bread Crumb Caves',
  description:
    'A slice of bread is a mountain full of caves: ants dance under chandeliers, a mouse rents a room in the crust, somebody has jam on the ceiling, two neighbours knock through a wall, and a knife with butter comes down like weather.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const holeSize = getParam(options, paramDefs, 'holeSize');
    const homes = getParam(options, paramDefs, 'dwellers');
    const spreads = getParam(options, paramDefs, 'spreads');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const order = mixed(BREADS, forkRand(rand));
    const breadAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.6, 140, 0.009);

    const colors = look.brights;
    const start = Math.floor(first * 30);
    const down = 1.42;
    const offY = 0.62 + (slideY - 0.5) * 0.3;
    const reach = halfX + 0.1;
    for (const row of repeats(offY, down, halfY, 0.4)) {
      const base = offY + row * down;
      const [from, shift] = rolls(breadAt(row, 0), 2);
      const sky = single ? lerpColor(bg, night ? pale : ink, 0.08) : lerpColor(bg, near(look, [205, 170, 330][wrap(row + start, 3)], 0.6), night ? 0.2 : 0.34);
      pen.flat(sky, -reach, base + 0.14 - down, reach * 2, down);
      for (const i of repeats(shift, 0.8, halfX, 0.5)) { // Clouds of flour
        const [dx, dy, r] = rolls(skyAt(row, i), 3);
        pen.at(shift + (i + dx * 0.5) * 0.8, base - 0.84 - dy * 0.3, 0.1 + r * 0.07, (p) => p.form(lerpColor(sky, pale, night ? 0.16 : 0.62), cloudTrace, 0));
      }
      const board = near(look, 28, night ? 0.36 : 0.52);
      const slices = chain(order, (slideX + from) * 6.5, halfX, 1);
      for (const { item, x, index } of slices) {
        const own = rolls(breadAt(row, index, 1), 6);
        const [hue, level, rindHue, rind] = item.tone;
        const crumb = single ? lerpColor(ink, pale, 0.35 + level * 0.6) : lerpColor(near(look, hue, level), pale, level > 0.6 ? 0.3 : 0);
        const crust = distinct(crumb, [near(look, rindHue, rind), deep(look, crumb, 0.6)], 50);
        const cave = single ? lerpColor(ink, pale, 0.18) : lerpColor(near(look, [14, 350, 26][wrap(index, 3)], 0.34), ink, 0.16);
        const loaf: Loaf = { look, colors, crumb, crust, cave, serial: index + row * 2 + start };
        pen.at(x, base, 1, (p) => {
          p.disc(withAlpha(ink, 0.2), 0, 0.02, item.wide * 0.48, 0.035);
          slice(p, item, loaf, holeSize, (k) => rolls(breadAt(row, index, 10 + k), 3), homes);
          if (own[0] < spreads) spread(p, item, loaf, wrap(index + row, 3), own[1] < 0.5 ? -1 : 1);
          // A room in the crust, with a door of its own
          if (own[2] < 0.62) p.at(own[3] < 0.5 ? -0.4 : 0.4, 0, 1, (q) => {
            q.box(look.pale, -0.085, -0.17, 0.17, 0.17, [0.085, 0.085, 0, 0]);
            q.box(cave, -0.065, -0.15, 0.13, 0.15, [0.065, 0.065, 0, 0], 0);
            if (own[4] < homes) dweller(q, loaf, 'mouse', 0, 0, 0.145, { mood: 'smile', hands: [[-0.28, -0.3], [0.4, -0.62]] });
            q.poly(near(look, 5, 0.42), [[0.085, -0.15], [0.145, -0.13], [0.145, 0.015], [0.085, 0]], 0.008);
          }, 0, own[3] < 0.5);
          // Walkers on the ridge
          if (own[5] < homes) {
            const outside: Loaf = { ...loaf, cave: sky };
            for (const [i, dx] of [-0.13, 0, 0.13].entries()) dweller(p, outside, (['ant', 'ladybird', 'ant', 'beetle', 'bee', 'snail'] as const)[wrap(index + i, 6)], dx, item.top + 0.012, 0.13, { mood: i ? 'smile' : 'open', hands: [[-0.3, -0.3], [0.32, i ? -0.3 : -0.8]] });
          }
        }, 0, own[1] < 0.5);
      }
      pen.box(board, -reach - 0.1, base - 0.004, reach * 2 + 0.2, 0.15, 0, 0.012);
      pen.flat(light(look, board, 0.3), -reach, base + 0.01, reach * 2, 0.025);
      for (const i of repeats(shift, 0.9, halfX)) pen.line(deep(look, board, 0.25), 0.012, [shift + i * 0.9, base + 0.08], [shift + i * 0.9 + 0.5, base + 0.085]);
      for (const { item, x, index } of slices) if (wrap(index, 4) === 1 && rolls(breadAt(row, index, 2), 1)[0] < spreads + 0.3) pen.at(x + item.wide / 2, base - 1.12, 0.92, (p) => knife(p, { look, colors, crumb: pale, crust: pale, cave: sky, serial: index }));
    }
    ctx.restore();
  },
};
