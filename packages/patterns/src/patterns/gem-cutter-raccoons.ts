import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gemSize', label: 'Gem Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'facets', label: 'Facets', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Stones. The girdle has a radius of about one. ─────────

const ring = (count: number, r: number, turn = 0, wide = 1): Dot[] => Array.from({ length: count }, (_, i) => {
  const [x, y] = polar(r, (i / count) * TAU + turn);
  return [x * wide, y];
});
const along = (corners: readonly Dot[], each: number): Dot[] => corners.flatMap((from, i) => Array.from({ length: each }, (_, k) => between(from, corners[(i + 1) % corners.length], k / each)));

/** Outlines of the cuts, each with an even number of corners */
const CUTS: readonly Dot[][] = [
  ring(16, 1), // brilliant
  along([[-0.55, -1], [0.55, -1], [0.82, -0.72], [0.82, 0.72], [0.55, 1], [-0.55, 1], [-0.82, 0.72], [-0.82, -0.72]], 1), // step cut
  Array.from({ length: 16 }, (_, i): Dot => { // drop
    const a = (i / 16) * TAU - Math.PI / 2;
    const y = Math.sin(a);
    return [Math.cos(a) * (0.78 + y * 0.12) * (y < 0 ? 1 + y * 0.42 : 1), y * (y < 0 ? 1.12 : 0.88)];
  }),
  Array.from({ length: 16 }, (_, i): Dot => { // boat
    const a = (i / 16) * TAU;
    return [Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) * 1.16, Math.sin(a) * (0.42 + 0.22 * Math.abs(Math.sin(a)))];
  }),
  [[0, -0.5], [0.24, -0.76], [0.56, -0.86], [0.88, -0.7], [1, -0.36], [0.92, 0], [0.66, 0.36], [0.34, 0.68], [0, 0.96], [-0.34, 0.68], [-0.66, 0.36], [-0.92, 0], [-1, -0.36], [-0.88, -0.7], [-0.56, -0.86], [-0.24, -0.76]], // heart
  along([[-0.86, -0.86], [0.86, -0.86], [0.86, 0.86], [-0.86, 0.86]], 4), // cushion
  along([[0, -1.04], [0.98, 0.7], [-0.98, 0.7]], 4), // three sides
  along(ring(6, 1.02, Math.PI / 6), 2), // hexagon
  along([[0, -1.1], [0.72, 0], [0, 1.1], [-0.72, 0]], 4), // kite
  ring(16, 1, 0, 0.76), // oval
];

/** From light to dark, the light comes from the upper left */
function gemTones(look: Look, color: string): string[] {
  return [lerpColor(color, look.pale, 0.86), lerpColor(color, look.pale, 0.5), lerpColor(color, look.pale, 0.2), color, lerpColor(color, look.ink, 0.28), lerpColor(color, look.ink, 0.52)];
}

function drawGem(pen: Pen, cut: number, color: string, rich: number, line: string) {
  const { look } = pen;
  const rim = CUTS[wrap(cut, CUTS.length)];
  const n = rim.length;
  const tones = gemTones(look, color);
  const middle: Dot = cut === 4 ? [0, -0.06] : cut === 2 || cut === 6 ? [0, 0.12] : [0, 0];
  const at = (i: number, r: number): Dot => between(middle, rim[wrap(i, n)], r);
  const half = (i: number, r: number): Dot => between(at(i, r), at(i + 1, r), 0.5);
  const lit = (points: readonly Dot[], shift: number) => {
    const [sx, sy] = points.reduce(([a, b], [x, y]) => [a + x / points.length, b + y / points.length], [0, 0]);
    const side = (sx * 0.62 + sy * 0.78 - middle[1] * 0.78) / 1.0;
    return tones[Math.max(0, Math.min(5, Math.round(2.4 + side * 2.6 + shift)))];
  };
  const edge = withAlpha(line, 0.8);
  const facet = (shift: number, ...points: Dot[]) => pen.poly(lit(points, shift), points, 0.018);
  pen.form(color, (c) => {
    for (const dot of rim) c.lineTo(...dot);
    c.closePath();
  }, 0.09, line);
  const step = cut === 1 || rich < 0.34;
  if (step) {
    const rings = [1, 0.8, 0.6, 0.4];
    for (let k = 0; k < 3; k++) for (let i = 0; i < n; i++) facet((k % 2) * 1.2 - 0.6, at(i, rings[k]), at(i + 1, rings[k]), at(i + 1, rings[k + 1]), at(i, rings[k + 1]));
  } else {
    // Points of the star, kites and small triangles at the girdle
    const table = 0.48;
    const mid = 0.74;
    for (let i = 0; i < n; i++) {
      facet(i % 2 ? 1 : -1, at(i, 1), at(i + 1, 1), half(i, mid));
      if (rich > 0.7) facet(i % 2 ? -1.2 : 0.8, at(i, 1), half(i, mid), at(i, table + 0.1));
      facet(i % 2 ? 0.7 : -0.7, at(i, rich > 0.7 ? table + 0.1 : 1), half(i, mid), at(i, table));
      facet(i % 2 ? -0.6 : 0.6, at(i, rich > 0.7 ? table + 0.1 : 1), half(i - 1, mid), at(i, table));
      facet(i % 2 ? 0.2 : -1.3, half(i, mid), at(i, table), at(i + 1, table));
    }
  }
  // What shines through the table
  const core = step ? 0.4 : 0.48;
  const table = (c: Ctx) => {
    for (let i = 0; i < n; i++) c.lineTo(...at(i, core));
    c.closePath();
  };
  pen.form(tones[2], table, 0.03, edge);
  pen.clip(table, () => {
    for (let i = 0; i < n; i += 2) pen.facet(tones[[4, 1, 3, 0][(i / 2) % 4]], middle, at(i, core), at(i + 1, core));
    pen.facet(withAlpha(look.pale, 0.75), [-1, -0.32], [-0.2, -1], [0, -1], [-1, -0.1]);
  });
}

/** The finest of all is the end of a bottle */
function drawBottleEnd(pen: Pen, color: string, line: string) {
  const tones = gemTones(pen.look, color);
  pen.form(tones[3], (c) => traceSmooth(c, [[-0.94, -0.3], [-0.5, -0.84], [0.1, -0.98], [0.7, -0.7], [0.98, 0], [0.8, 0.62], [0.2, 0.96], [-0.44, 0.86], [-0.9, 0.4]]), 0.09, line);
  pen.ball(tones[4], 0, 0, 0.74, 0.74, 0, 0.03);
  pen.ball(tones[2], 0, 0, 0.54, 0.54, 0, 0.03);
  pen.ball(tones[4], 0, 0, 0.26, 0.26, 0, 0.03);
  pen.disc(tones[1], -0.05, -0.05, 0.12);
  for (let i = 0; i < 16; i++) pen.disc(tones[1], ...polar(0.64, i * 0.3927), 0.045);
  pen.arc(tones[0], 0.08, 0, 0, 0.84, Math.PI * 1.05, Math.PI * 1.45);
}

// ── Raccoons, one unit tall when they stand ─────────

interface Coon {
  fur: string;
  mask: string;
  light: string;
  apron: string;
  trim: string;
  line: string;
}

interface CoonPose {
  hands: readonly [Dot, Dot];
  tail: readonly Dot[];
  /** Turn of the whole body */
  lean?: number;
  nod?: number;
  mood?: 'open' | 'shut' | 'round';
}

function coonHead(pen: Pen, { fur, mask, light: white, line }: Coon, mood: CoonPose['mood'] = 'open') {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.form(fur, (c) => traceSmooth(c, [[s * 0.44, -0.72], [s * 0.7, -1.2], [s * 1.02, -1.1], [s * 1.0, -0.42]]), pen.rim, line);
    pen.disc(white, s * 0.8, -0.88, 0.13, 0.2, s * 0.4);
  }
  const skull: Dot[] = [[0, -0.86], [0.62, -0.78], [1.02, -0.2], [1.24, 0.24], [0.82, 0.5], [0.4, 0.78], [0, 0.86], [-0.4, 0.78], [-0.82, 0.5], [-1.24, 0.24], [-1.02, -0.2], [-0.62, -0.78]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(fur, trace, pen.rim, line);
  pen.clip(trace, () => {
    pen.blob(white, [[-1.3, 0], [-0.7, -0.44], [-0.14, -0.36], [0, -0.5], [0.14, -0.36], [0.7, -0.44], [1.3, 0], [1.2, 0.5], [0, 1.1], [-1.2, 0.5]], 0);
    for (const s of [-1, 1]) pen.blob(mask, [[s * 0.1, -0.12], [s * 0.42, -0.3], [s * 0.8, -0.12], [s * 1.2, 0.34], [s * 0.74, 0.36], [s * 0.3, 0.22]], 0);
    pen.facet(mask, [-0.1, -0.9], [0.1, -0.9], [0.05, -0.2], [-0.05, -0.2]);
  });
  pen.ball(white, 0, 0.42, 0.38, 0.3, 0, 0);
  pen.disc(line, 0, 0.26, 0.16, 0.11);
  pen.curve(line, 0.06, [[-0.2, 0.52], [-0.08, 0.6], [0, 0.42], [0.08, 0.6], [0.2, 0.52]]);
  for (const s of [-1, 1]) {
    const x = s * 0.44;
    if (mood === 'shut') pen.arc(white, 0.1, x, 0.06, 0.15, Math.PI + 0.2, TAU - 0.2);
    else {
      pen.disc(white, x, 0, mood === 'round' ? 0.2 : 0.155);
      pen.disc(look.ink, x, 0.02, mood === 'round' ? 0.13 : 0.11);
      pen.disc(look.pale, x - 0.05, -0.04, 0.04);
    }
  }
}

function drawCoon(pen: Pen, coon: Coon, { hands, tail, lean = 0, nod = 0, mood }: CoonPose, held: readonly [((p: Pen) => void) | null, ((p: Pen) => void) | null] = [null, null], onHead?: (p: Pen) => void) {
  const { fur, mask, light: white, apron, trim, line } = coon;
  const widths = tail.map((_, i) => 0.075 + Math.sin(((i + 0.6) / tail.length) * Math.PI) * 0.045);
  pen.limb(fur, tail, widths);
  // Rings across it, and a dark tip
  const spots = sampleLimb(tail, widths, 8);
  const across = (i: number, s: number): Dot => {
    const [[x, y, r], [bx, by], [cx, cy]] = [spots[i], spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const a = Math.atan2(cy - by, cx - bx) + Math.PI / 2;
    return [x + Math.cos(a) * r * s, y + Math.sin(a) * r * s];
  };
  for (let i = 4; i < spots.length - 5; i += 6) pen.form(mask, (c) => {
    c.moveTo(...across(i, -1));
    c.quadraticCurveTo(...across(i + 1, 0), ...across(i, 1));
    c.lineTo(...across(i + 3, 1));
    c.quadraticCurveTo(...across(i + 4, 0), ...across(i + 3, -1));
    c.closePath();
  }, 0);
  const tip = spots.slice(-4);
  pen.limb(mask, tip.map(([x, y]): Dot => [x, y]), tip.map(([, , r]) => r), 0);
  pen.at(0, 0, 1, (p) => {
    for (const s of [-1, 1]) {
      p.limb(fur, [[s * 0.13, -0.18], [s * 0.15, -0.04]], [0.11, 0.07]);
      p.ball(mask, s * 0.17, -0.025, 0.095, 0.045);
    }
    const body = (c: Ctx) => traceSmooth(c, [[0, -0.72], [0.15, -0.64], [0.24, -0.38], [0.25, -0.14], [0.12, -0.04], [-0.12, -0.04], [-0.25, -0.14], [-0.24, -0.38], [-0.15, -0.64]]);
    p.form(fur, body, p.rim, line);
    p.clip(body, () => {
      p.disc(white, 0, -0.6, 0.11, 0.1);
      const bib = (c: Ctx) => {
        c.moveTo(-0.12, -0.54);
        c.lineTo(0.12, -0.54);
        c.lineTo(0.17, -0.4);
        c.lineTo(0.22, -0.08);
        c.lineTo(-0.22, -0.08);
        c.lineTo(-0.17, -0.4);
        c.closePath();
      };
      p.form(apron, bib);
      p.clip(bib, () => {
        for (let i = -3; i < 4; i++) p.line(trim, 0.018, [i * 0.07, -0.6], [i * 0.07, 0]);
      });
      p.box(trim, -0.1, -0.3, 0.2, 0.12, 0.02, 0.012);
    });
    for (const i of [0, 1] as const) {
      const s = i ? 1 : -1;
      const start: Dot = [s * 0.16, -0.56];
      p.limb(fur, [start, elbow(start, hands[i], 0.2, 0.2, i ? -1 : 1), hands[i]], [0.066, 0.05, 0.04]);
      held[i] && p.at(hands[i][0], hands[i][1], 1, held[i]!);
      p.ball(mask, hands[i][0], hands[i][1], 0.05, 0.046);
      if (p.pixel > 60) for (const k of [-0.6, 0, 0.6]) p.limb(mask, [[hands[i][0], hands[i][1]], polar(0.066, -Math.PI / 2 + k, ...hands[i])], [0.014, 0.012], 0);
    }
    p.at(0, -0.8, 0.205, (head) => {
      coonHead(head, coon, mood);
      onHead?.(head);
    }, nod, false, 0.08);
  }, lean);
}

interface Bench {
  look: Look;
  line: string;
  wood: string;
  metal: string;
  brass: string;
  color: string;
  second: string;
}

/** The stone lies left of the worker; the pen stands on the table */
interface Job {
  cut: number;
  pose: CoonPose;
  held?: (bench: Bench) => readonly [((p: Pen) => void) | null, ((p: Pen) => void) | null];
  extra?: (pen: Pen, bench: Bench) => void;
  /** Glasses and such */
  head?: (bench: Bench) => (p: Pen) => void;
  /** Size of the stone */
  small?: number;
}

const loupe = ({ brass, look }: Bench) => (p: Pen) => {
  p.line(brass, 0.12, [-0.9, -0.3], [-0.6, -0.06]);
  p.ball(withAlpha(look.pale, 0.4), -0.44, 0, 0.27, 0.27, 0, 0);
  p.arc(brass, 0.13, -0.44, 0, 0.27, 0, TAU);
};
const cloth = (color: string) => (p: Pen) => p.blob(color, [[-0.1, -0.04], [0.02, -0.07], [0.1, 0], [0.05, 0.1], [-0.02, 0.06], [-0.1, 0.08]]);
const hammer = ({ wood, metal }: Bench) => (p: Pen) => {
  p.limb(wood, [[0.08, 0.1], [-0.12, -0.16]], [0.016, 0.016]);
  p.box(metal, -0.2, -0.23, 0.17, 0.075, 0.015);
};

const JOBS: readonly Job[] = [
  { // Polishes with the tail
    cut: 0,
    pose: { hands: [[-0.36, -0.44], [0.06, -0.36]], tail: [[0.16, -0.12], [0.36, -0.3], [0.2, -0.98], [-0.28, -1.16], [-0.7, -0.98]], mood: 'shut', lean: -0.06 },
  },
  { // Looks through a glass and forgets work
    cut: 7,
    pose: { hands: [[-0.28, -0.66], [0.22, -0.3]], tail: [[0.16, -0.1], [0.46, -0.04], [0.6, -0.28], [0.5, -0.52]], mood: 'round', nod: -0.12 },
    held: ({ brass, look }) => [(p) => {
      p.line(brass, 0.03, [0, 0.04], [-0.06, -0.08]);
      p.ball(withAlpha(look.pale, 0.55), -0.11, -0.2, 0.13, 0.13, 0, 0);
      p.arc(brass, 0.028, -0.11, -0.2, 0.13, 0, TAU);
    }, null],
  },
  { // At the wheel
    cut: 6,
    pose: { hands: [[-0.4, -0.4], [-0.1, -0.3]], tail: [[0.16, -0.1], [0.44, -0.02], [0.62, -0.18], [0.56, -0.48]], mood: 'open', lean: -0.08 },
    extra: (pen, { metal, wood, look, brass }) => {
      pen.box(wood, 0.52, -0.14, 0.42, 0.14, 0.02);
      pen.ball(metal, 0.73, -0.32, 0.23);
      pen.ball(lerpColor(metal, look.ink, 0.25), 0.73, -0.32, 0.15);
      pen.ball(brass, 0.73, -0.32, 0.04);
      for (const [a, r] of [[-2.8, 0.34], [-2.5, 0.4], [-2.2, 0.35]]) pen.line(brass, 0.022, polar(0.27, a, 0.73, -0.32), polar(r, a, 0.73, -0.32));
    },
  },
  { // Has taken much care, and now the stone is very small
    cut: 5,
    small: 0.13,
    pose: { hands: [[-0.34, -0.52], [0.3, -0.5]], tail: [[0.16, -0.1], [0.42, -0.02], [0.6, -0.14], [0.66, -0.36]], mood: 'round', nod: -0.16 },
    held: (bench) => [null, cloth(bench.second)],
    extra: (pen, { color, look, line }) => {
      // Chips all around
      for (let i = 0; i < 16; i++) {
        const [x, y] = [-0.86 + ((i * 37) % 100) / 100 * 0.84 - (i % 3) * 0.06, -0.02 - ((i * 53) % 10) / 10 * 0.16];
        pen.poly(gemTones(look, color)[i % 5], [[x - 0.05, y], [x, y - 0.055], [x + 0.045, y - 0.01], [x + 0.01, y + 0.035]], 0.01);
      }
      for (const s of [-1, 0, 1]) pen.line(line, 0.016, [-0.55 + s * 0.12, -0.5], [-0.55 + s * 0.17, -0.6]);
    },
  },
  { // With chisel and hammer
    cut: 8,
    pose: { hands: [[-0.36, -0.6], [0.28, -0.8]], tail: [[0.16, -0.1], [0.44, -0.04], [0.56, -0.26], [0.42, -0.44]], mood: 'open' },
    held: (bench) => [(p) => p.limb(bench.metal, [[0.06, -0.06], [-0.14, 0.14]], [0.02, 0.014]), hammer(bench)],
  },
  { // Rubs it once more, with the glass on the forehead
    cut: 1,
    pose: { hands: [[-0.4, -0.5], [0.24, -0.44]], tail: [[0.16, -0.1], [0.4, 0], [0.62, -0.1], [0.72, -0.3]], mood: 'shut', nod: 0.1 },
    head: loupe,
    held: (bench) => [cloth(bench.second), null],
  },
  { // The one with the end of a bottle is the proudest
    cut: -1,
    pose: { hands: [[-0.42, -0.56], [0.36, -0.86]], tail: [[0.16, -0.1], [0.42, -0.02], [0.6, -0.2], [0.7, -0.44]], mood: 'shut', nod: -0.1 },
    extra: (pen, { brass, second }) => {
      for (let i = 0; i < 6; i++) pen.line(brass, 0.026, polar(0.56, -2.75 + i * 0.44, -0.72, -0.46), polar(0.66, -2.75 + i * 0.44, -0.72, -0.46));
      pen.form(second, (c) => {
        c.moveTo(0.5, 0);
        c.lineTo(0.5, -0.4);
        c.quadraticCurveTo(0.5, -0.5, 0.58, -0.54);
        c.lineTo(0.58, -0.72);
        c.lineTo(0.68, -0.72);
        c.lineTo(0.68, -0.54);
        c.quadraticCurveTo(0.76, -0.5, 0.76, -0.4);
        c.lineTo(0.76, 0);
        c.closePath();
      });
      pen.box(pen.look.pale, 0.52, -0.34, 0.22, 0.18, 0.01, 0.01);
    },
  },
  { // Weighs it against a biscuit
    cut: 4,
    pose: { hands: [[-0.34, -0.46], [0.36, -0.56]], tail: [[-0.1, -0.1], [-0.24, 0], [0.4, 0.02], [0.52, -0.02]], mood: 'open' },
    held: ({ brass, look }) => [null, (p) => {
      p.line(brass, 0.022, [0, 0], [0, -0.22]);
      p.line(brass, 0.022, [-0.18, -0.2], [0.2, -0.26]);
      for (const [x, y] of [[-0.18, -0.2], [0.2, -0.26]]) {
        p.line(brass, 0.01, [x, y], [x - 0.08, y + 0.18]);
        p.line(brass, 0.01, [x, y], [x + 0.08, y + 0.18]);
        p.form(brass, (c) => c.arc(x, y + 0.17, 0.09, 0, Math.PI));
      }
      p.disc(near(look, 32, 0.6), 0.2, -0.11, 0.06, 0.035);
    }],
  },
  { // Asleep against it
    cut: 9,
    pose: { hands: [[-0.36, -0.34], [0.1, -0.24]], tail: [[0.16, -0.08], [0.44, 0], [0.62, -0.06], [0.74, -0.2]], mood: 'shut', lean: -0.2, nod: -0.24 },
    head: ({ second, look }) => (p) => {
      p.form(second, (c) => {
        c.moveTo(-0.9, -0.5);
        c.quadraticCurveTo(0, -1.5, 0.95, -1.3);
        c.quadraticCurveTo(1.4, -1.1, 1.5, -0.5);
        c.quadraticCurveTo(1.1, -0.8, 0.86, -0.46);
        c.quadraticCurveTo(0, -0.8, -0.9, -0.5);
      });
      p.ball(look.pale, 1.5, -0.44, 0.17);
    },
  },
  { // Tests how hard it is, with the teeth
    cut: 3,
    pose: { hands: [[-0.32, -0.68], [-0.06, -0.62]], tail: [[0.16, -0.1], [0.46, -0.08], [0.56, -0.34], [0.38, -0.5]], mood: 'round', nod: -0.2 },
    head: loupe,
  },
  { // Holds a drop against the light
    cut: 2,
    pose: { hands: [[-0.42, -0.62], [0.3, -0.42]], tail: [[0.16, -0.1], [0.44, -0.04], [0.62, -0.24], [0.52, -0.54]], mood: 'open', nod: -0.1 },
    held: (bench) => [null, cloth(bench.color)],
  },
];

// scheme-mode: semantic — bg for walls and fur, foregrounds for the stones and their patches of light
export const gemCutterRaccoons: PatternGenerator = {
  name: 'gem-cutter-raccoons',
  displayName: 'Gem Cutter Raccoons',
  description:
    'Raccoons cut large bright stones at long benches: one polishes with his tail, one looks through a glass and forgets work, one stone has become very small after much care, and the finest is only the end of a bottle.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gemSize = getParam(options, paramDefs, 'gemSize');
    const facets = getParam(options, paramDefs, 'facets');
    const workers = getParam(options, paramDefs, 'workers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstJob, step, firstHue] = rolls(forkRand(rand), 5);
    const jobAt = forkPlaces(rand);
    const shelfAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.325, 68);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.72)] : look.brights.map((color) => toned(look, color, 0.5));
    const line = lerpColor(ink, colors[0], 0.05);
    const wood = lerpColor(near(look, 26, 0.38), ink, 0.12);
    const wall = night ? toned(look, lerpColor(bg, wood, 0.4), 0.12) : lerpColor(ink, colors[wrap(Math.floor(firstHue * 7), colors.length)], look.single ? 0.35 : 0.3);
    const grey = lerpColor(ink, pale, night ? 0.56 : 0.5);
    const [across, down] = [1.72, 1.36];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 3, 4, 5], step);

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY < halfY + down; row++) {
      const table = offY + row * down;
      const top = table + 0.2 - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      pen.flat(wall, -halfX, top, halfX * 2, down);
      // Shelves with raw stones and tools far behind
      pen.box(lerpColor(wall, wood, 0.6), -halfX - 0.1, top + 0.36, halfX * 2 + 0.2, 0.045, 0, 0.01);
      for (let i = Math.floor((-halfX - offX) / 0.31) - 1; i * 0.31 + offX < halfX + 0.3; i++) {
        const [what, hue, size] = rolls(shelfAt(row, i), 3);
        const x = offX + i * 0.31;
        const tone = lerpColor(colors[Math.floor(hue * colors.length)], wall, 0.45);
        if (what < 0.55) {
          const h = 0.1 + size * 0.09;
          pen.poly(tone, [[x, top + 0.36], [x - 0.02, top + 0.36 - h * 0.7], [x + 0.06, top + 0.36 - h], [x + 0.17, top + 0.36 - h * 0.86], [x + 0.21, top + 0.36]], 0.01);
          pen.facet(lerpColor(tone, pale, 0.2), [x + 0.06, top + 0.36 - h], [x + 0.17, top + 0.36 - h * 0.86], [x + 0.1, top + 0.36 - h * 0.4]);
        } else if (what < 0.8) {
          pen.box(lerpColor(wall, pale, 0.25), x, top + 0.2, 0.16, 0.16, [0.03, 0.03, 0.01, 0.01], 0.01);
          pen.flat(tone, x + 0.02, top + 0.27, 0.12, 0.08);
        } else for (const k of [0, 0.07, 0.14]) {
          pen.line(lerpColor(wall, wood, 0.8), 0.018, [x + k, top + 0.405], [x + k, top + 0.52]);
          pen.line(lerpColor(wall, pale, 0.4), 0.026, [x + k, top + 0.52], [x + k, top + 0.56 + k * 0.4]);
        }
      }
      // Lamps with cones of light
      for (let i = Math.floor((-halfX - shift) / across) - 1; i * across + shift < halfX + 1; i++) {
        const x = shift + i * across + (wrap(row, 2) ? 0.5 : -0.5);
        pen.facet(withAlpha(pale, night ? 0.1 : 0.14), [x - 0.12, top + 0.42], [x + 0.12, top + 0.42], [x + 0.66, table], [x - 0.66, table]);
        pen.line(line, 0.016, [x, top], [x, top + 0.32]);
        pen.poly(near(look, 44, 0.7), [[x - 0.05, top + 0.28], [x + 0.05, top + 0.28], [x + 0.18, top + 0.42], [x - 0.18, top + 0.42]]);
        pen.form(lerpColor(pale, near(look, 48, 0.86), 0.4), (c) => c.arc(x, top + 0.42, 0.075, 0, Math.PI));
      }
      // The bench
      const plank = lerpColor(wood, pale, 0.22);
      pen.box(plank, -halfX - 0.1, table - 0.03, halfX * 2 + 0.2, 0.19, 0, 0.014);
      pen.flat(lerpColor(wood, ink, 0.2), -halfX, table + 0.16, halfX * 2, 0.05);
      for (let i = Math.floor((-halfX - shift) / 0.9) - 1; i * 0.9 + shift < halfX; i++) pen.line(lerpColor(plank, ink, 0.25), 0.01, [shift + i * 0.9, table + 0.03 + wrap(i, 3) * 0.035], [shift + i * 0.9 + 0.6, table + 0.03 + wrap(i, 3) * 0.035]);

      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + 1.1; col++) {
        const [there, hue, furRoll, tint, dx, size] = rolls(jobAt(row, col), 6);
        const x = shift + col * across + (dx - 0.5) * 0.1;
        const serial = col + row * 3;
        const job = JOBS[wrap(serial * stride + Math.floor(firstJob * JOBS.length), JOBS.length)];
        const color = colors[wrap(serial + row + Math.floor(hue * 2), colors.length)];
        const second = distinct(color, [colors[wrap(serial + 2, colors.length)], ...colors, pale], 90);
        const metal = lerpColor(ink, pale, 0.66);
        const bench: Bench = { look, line, wood, metal, brass: near(look, 44, 0.72), color, second };
        const apron = distinct(grey, [colors[wrap(serial + 1 + Math.floor(tint * 3), colors.length)], ...colors, pale], 75);
        const fur = furRoll < 0.3 && !look.single ? lerpColor(near(look, 26, 0.46), grey, 0.5) : lerpColor(grey, pale, furRoll * 0.25);
        const coon: Coon = { fur, mask: lerpColor(ink, pale, night ? 0.12 : 0.06), light: lerpColor(pale, fur, 0.08), apron, trim: distinct(apron, [pale, second, ink], 90), line: contrastRatio(wall, line) < 1.6 ? lerpColor(ink, wall, 0.3) : line };
        const gx = -0.62;
        pen.at(x, table + 0.04, 1, (p) => {
          // Patches of coloured light on the bench
          for (let i = 0; i < 7; i++) {
            const a = gx - 0.62 + i * 0.24 + ((i * 29) % 10) * 0.012;
            p.facet(withAlpha(gemTones(look, i % 3 === 2 ? second : color)[1 + (i % 3)], 0.8), [a, -0.01], [a + 0.12, -0.035 + (i % 2) * 0.02], [a + 0.2, 0.06], [a + 0.06, 0.1]);
          }
          const r = (job.small ?? 0.5) * (job.small ? 1 : gemSize * (0.94 + size * 0.12));
          const flat = job.cut === 3 ? 0.66 : job.cut === 9 ? 1 : 1;
          const gem = () => {
            p.box(second, gx - 0.36 * (r / 0.5), -0.075, 0.72 * (r / 0.5), 0.09, 0.04);
            p.at(gx, -0.06 - r * flat * (job.cut === 6 ? 0.72 : 0.97), r, (g) => {
              if (job.cut < 0) drawBottleEnd(g, near(look, 140, 0.42), line);
              else drawGem(g, job.cut, color, facets, line);
            }, 0, false, 0.05);
          };
          const worker = there < workers || wrap(serial, 2) === 0;
          gem();
          job.extra?.(p, bench);
          if (worker) p.at(0.12, 0.02, 1, (q) => drawCoon(q, coon, job.pose, job.held?.(bench), job.head?.(bench)), 0, false, 0.018);
          else {
            // Raw stones wait
            for (const [a, h, k] of [[-0.02, 0.42, 0], [0.26, 0.3, 1], [0.44, 0.5, 2]] as const) {
              const tone = gemTones(look, colors[wrap(serial + k, colors.length)]);
              p.poly(tone[3], [[a - 0.12, 0], [a - 0.14, -h * 0.7], [a - 0.02, -h], [a + 0.12, -h * 0.74], [a + 0.14, 0]]);
              p.facet(tone[1], [a - 0.14, -h * 0.7], [a - 0.02, -h], [a - 0.02, -h * 0.3], [a - 0.12, 0]);
              p.facet(tone[5], [a + 0.12, -h * 0.74], [a + 0.14, 0], [a + 0.05, 0], [a + 0.02, -h * 0.5]);
            }
          }
          // The light falls on the fur too
          if (worker && job.cut >= 0) for (const [a, b] of [[0.02, -0.3], [-0.04, -0.52], [0.2, -0.2]]) p.facet(withAlpha(gemTones(look, color)[1], 0.5), [a, b], [a + 0.09, b - 0.03], [a + 0.12, b + 0.05], [a + 0.04, b + 0.09]);
          // A sparkle
          const [sx, sy] = [gx - r * 0.62, -0.1 - r * 1.62];
          p.form(pale, (c) => {
            for (let i = 0; i < 8; i++) c.lineTo(...polar(i % 2 ? 0.026 : 0.1, i * 0.785, sx, sy));
            c.closePath();
          }, 0.012, line);
        }, 0, wrap(row, 2) === 1, 0.016);
      }
    }
    ctx.restore();
  },
};
