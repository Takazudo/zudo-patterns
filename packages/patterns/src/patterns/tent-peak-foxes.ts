import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tentSize', label: 'Tent Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'camp', label: 'Camp Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'foxes', label: 'Foxes', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Cloth ─────────

const PRINTS = 16;
/** Fills an area with one of sixteen patterns. Clip to the shape first. The repeat never gets smaller than some pixels. */
function print(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, one: string, two: string, size: number) {
  const { ctx } = pen;
  const s = Math.max(size, 5 / pen.pixel);
  pen.flat(one, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (step: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = Math.floor(j0 / step); j * step <= j1; j++) for (let i = Math.floor(i0 / step); i * step <= i1; i++) draw((i + (wrap(j, 2) ? 0.5 : 0)) * s * step, j * s * step, i, j);
  };
  const shape = (points: readonly Dot[]) => {
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
  };
  const k = wrap(kind, PRINTS);
  if (k === 8 || k === 9 || k === 5) {
    // Rings, scales and zigzags are lines
    if (k === 5) for (let j = j0; j <= j1; j++) pen.stroke(two, s * 0.36, (c) => {
      for (let i = i0; i <= i1; i++) c.lineTo(i * s * 0.5 + (x0 + x1) / 4, j * s + (wrap(i, 2) ? s * 0.42 : 0));
    });
    else if (k === 8) each(1.25, (x, y) => pen.arc(two, s * 0.17, x, y, s * 0.36, 0, TAU));
    else for (let j = j0; j * 0.5 <= j1; j++) for (let i = i0; i <= i1; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * s, j * s * 0.5];
      pen.disc(wrap(j, 2) ? two : lerpColor(one, two, 0.3), x, y, s * 0.5);
      pen.arc(one, s * 0.09, x, y, s * 0.48, 0, Math.PI);
    }
    return;
  }
  if (k === 6 || k === 13) {
    const soft = withAlpha(two, 0.5);
    for (let i = i0; i <= i1; i++) pen.flat(soft, i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(soft, x0, j * s, x1 - x0, s * 0.5);
    if (k === 13) {
      for (let i = i0; i <= i1; i++) pen.flat(two, (i + 0.7) * s, y0, s * 0.1, y1 - y0);
      for (let j = j0; j <= j1; j++) pen.flat(two, x0, (j + 0.7) * s, x1 - x0, s * 0.1);
    }
    return;
  }
  ctx.fillStyle = two;
  ctx.beginPath();
  if (k === 0) for (let i = i0; i <= i1; i++) ctx.rect(i * s, y0, s * 0.5, y1 - y0);
  if (k === 1) for (let j = j0; j <= j1; j++) ctx.rect(x0, j * s, x1 - x0, s * 0.5);
  if (k === 2) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2)) ctx.rect(i * s, j * s, s, s);
  if (k === 3) each(0.9, (x, y) => {
    ctx.moveTo(x + s * 0.27, y);
    ctx.arc(x, y, s * 0.27, 0, TAU);
  });
  if (k === 4) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s * 1.6], [(i + 1) * s, (j + 0.5) * s * 1.6], [(i + 0.5) * s, (j + 1) * s * 1.6], [i * s, (j + 0.5) * s * 1.6]]);
  if (k === 7) each(1.4, (x, y) => shape(Array.from({ length: 8 }, (_, n): Dot => polar(s * (n % 2 ? 0.2 : 0.56), (n / 8) * TAU, x, y))));
  if (k === 10) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s], [(i + 1) * s, (j + 1) * s], [i * s, (j + 1) * s]]);
  if (k === 11) each(1.35, (x, y) => {
    for (let n = 0; n < 5; n++) {
      const [a, b] = polar(s * 0.28, n * 1.257 - 1.57, x, y);
      ctx.moveTo(a + s * 0.2, b);
      ctx.arc(a, b, s * 0.2, 0, TAU);
    }
  });
  if (k === 12) for (let i = i0 - (j1 - j0); i <= i1; i++) shape([[i * s, y1], [(i + 0.5) * s, y1], [(i + 0.5) * s + y1 - y0, y0], [i * s + y1 - y0, y0]]);
  if (k === 14) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (wrap(i + j, 2)) for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + t) * s, (j + 0.06) * s, s * 0.18, s * 0.88);
    else for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + 0.06) * s, (j + t) * s, s * 0.88, s * 0.18);
  }
  if (k === 15) each(1.1, (x, y, i) => {
    const turn = wrap(i, 2) ? 0.7 : -0.7;
    ctx.moveTo(...polar(s * 0.5, turn - 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn, x, y), ...polar(s * 0.5, turn + 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn + Math.PI, x, y), ...polar(s * 0.5, turn - 1.57, x, y));
  });
  ctx.fill();
  if (k === 11) each(1.35, (x, y) => pen.disc(one, x, y, s * 0.13));
}

// ── Foxes cut from triangles. They stand on y = 0, a sitting one is one unit high. ─────────

interface Coat {
  fur: string;
  dark: string;
  bib: string;
  sock: string;
  scarf: string;
  line: string;
}
type FoxMood = 'calm' | 'shut' | 'wide' | 'laugh';

/** Head with a half width of one, seen from the front */
function drawFoxHead(pen: Pen, { fur, dark, bib, sock, line }: Coat, mood: FoxMood) {
  for (const s of [-1, 1]) {
    pen.poly(s < 0 ? fur : dark, [[s * 1.0, -0.32], [s * 0.94, -1.46], [s * 0.12, -0.74]]);
    pen.facet(sock, [s * 0.84, -0.56], [s * 0.82, -1.14], [s * 0.38, -0.74]);
  }
  pen.poly(fur, [[-0.62, -0.78], [0.62, -0.78], [1.08, -0.1], [0, 1], [-1.08, -0.1]]);
  pen.facet(dark, [0, -0.78], [0.62, -0.78], [1.08, -0.1], [0, 1]);
  for (const s of [-1, 1]) pen.facet(s < 0 ? bib : lerpColor(bib, dark, 0.2), [s * 1.02, -0.06], [s * 0.3, 0.06], [0, 0.44], [0, 0.95]);
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh') pen.line(line, 0.11, [s * 0.6, mood === 'shut' ? -0.16 : -0.06], [s * 0.42, mood === 'shut' ? -0.06 : -0.2], [s * 0.24, mood === 'shut' ? -0.14 : -0.06]);
    else {
      const r = mood === 'wide' ? 0.17 : 0.13;
      pen.disc(line, s * 0.42, -0.14, r, r * 1.15);
      pen.disc(pen.look.pale, s * 0.42 - 0.04, -0.2, r * 0.32);
    }
  }
  pen.poly(line, [[-0.18, 0.66], [0.18, 0.66], [0, 0.94]], 0);
  if (mood === 'laugh') pen.facet(line, [-0.24, 0.5], [0.24, 0.5], [0, 0.7]);
}

/** From the side, looking right */
function drawFoxSide(pen: Pen, { fur, dark, bib, sock, line }: Coat, mood: FoxMood) {
  pen.poly(dark, [[0.1, -0.6], [0.5, -1.4], [0.66, -0.4]]);
  pen.poly(fur, [[-0.86, -0.1], [-0.44, -0.74], [0.56, -0.6], [1.6, 0.3], [0.4, 0.56], [-0.6, 0.5]]);
  pen.facet(bib, [1.56, 0.3], [0.56, 0.02], [-0.1, 0.36], [0.0, 0.55], [0.4, 0.55]);
  pen.poly(fur, [[-0.6, -0.5], [-0.26, -1.5], [0.2, -0.6]]);
  pen.facet(sock, [-0.36, -0.66], [-0.24, -1.16], [0.02, -0.68]);
  pen.poly(line, [[1.44, 0.12], [1.7, 0.28], [1.46, 0.4]], 0);
  if (mood === 'shut' || mood === 'laugh') pen.line(line, 0.1, [0.3, -0.14], [0.46, mood === 'shut' ? -0.04 : -0.24], [0.62, -0.1]);
  else pen.disc(line, 0.46, -0.12, mood === 'wide' ? 0.15 : 0.11, mood === 'wide' ? 0.17 : 0.13);
}

function drawFoxTail(pen: Pen, { fur, dark, bib }: Coat, x: number, y: number, turn: number, long: number) {
  pen.at(x, y, long, (p) => {
    p.poly(fur, [[0, -0.05], [0.42, -0.26], [0.74, -0.2], [1.06, 0.02], [0.7, 0.2], [0.36, 0.18], [0, 0.06]]);
    p.facet(dark, [0, 0.04], [0.7, 0.02], [0.72, 0.2], [0.36, 0.18]);
    p.facet(bib, [0.74, -0.2], [1.05, 0.02], [0.7, 0.2], [0.78, 0.06], [0.64, 0.0]);
  }, turn);
}

const footTo = (pen: Pen, { fur, sock }: Coat, from: Dot, to: Dot, wide = 0.055) => {
  pen.limb(fur, [from, to], [wide * 1.25, wide * 0.8]);
  pen.limb(sock, [between(from, to, 0.55), to], [wide * 0.95, wide * 0.85], 0);
};

type FoxPose = 'front' | 'side' | 'reach' | 'tell' | 'sleep' | 'walk';
const FOXES: Record<FoxPose, (pen: Pen, coat: Coat, mood: FoxMood, held?: (pen: Pen) => void) => void> = {
  front(pen, coat, mood) {
    drawFoxTail(pen, coat, 0.14, -0.07, -0.35, 0.56);
    pen.poly(coat.fur, [[0, -0.66], [0.28, 0], [-0.28, 0]]);
    pen.facet(coat.dark, [0, -0.66], [0.28, 0], [0.02, 0]);
    pen.poly(coat.bib, [[-0.13, -0.5], [0.13, -0.5], [0, -0.16]], 0);
    for (const s of [-1, 1]) footTo(pen, coat, [s * 0.08, -0.26], [s * 0.08, -0.02]);
    pen.poly(coat.scarf, [[-0.15, -0.56], [0.15, -0.56], [0.12, -0.44], [-0.12, -0.44]]);
    pen.poly(coat.scarf, [[0.03, -0.46], [0.13, -0.46], [0.16, -0.24], [0.06, -0.24]]);
    pen.at(0, -0.74, 0.25, (p) => drawFoxHead(p, coat, mood), 0, false, 0.1);
  },
  side(pen, coat, mood) {
    drawFoxTail(pen, coat, -0.2, -0.08, Math.PI + 0.3, 0.6);
    pen.poly(coat.fur, [[0.1, -0.62], [0.2, -0.36], [0.14, 0], [-0.3, 0], [-0.3, -0.2], [-0.06, -0.56]]);
    pen.facet(coat.dark, [-0.3, 0], [-0.3, -0.2], [0.02, -0.12], [0.06, 0]);
    pen.poly(coat.bib, [[0.1, -0.58], [0.21, -0.36], [0.16, -0.18]], 0);
    footTo(pen, coat, [0.12, -0.3], [0.16, -0.02]);
    pen.poly(coat.scarf, [[-0.08, -0.56], [0.18, -0.54], [0.2, -0.42], [-0.1, -0.44]]);
    pen.at(0.1, -0.7, 0.23, (p) => drawFoxSide(p, coat, mood), 0, false, 0.1);
  },
  /** Holds something out with both paws */
  reach(pen, coat, mood, held) {
    drawFoxTail(pen, coat, -0.2, -0.08, Math.PI + 0.5, 0.6);
    pen.poly(coat.fur, [[0.06, -0.64], [0.18, -0.36], [0.2, 0], [-0.3, 0], [-0.3, -0.2], [-0.1, -0.56]]);
    pen.facet(coat.dark, [-0.3, 0], [-0.3, -0.2], [0.02, -0.12], [0.06, 0]);
    pen.poly(coat.bib, [[0.06, -0.58], [0.17, -0.36], [0.16, -0.18]], 0);
    if (held) pen.at(0.38, -0.42, 1, held);
    footTo(pen, coat, [0.04, -0.44], [0.36, -0.36], 0.045);
    footTo(pen, coat, [0.06, -0.46], [0.38, -0.42], 0.045);
    pen.poly(coat.scarf, [[-0.12, -0.58], [0.14, -0.56], [0.16, -0.44], [-0.13, -0.46]]);
    pen.at(0.06, -0.72, 0.23, (p) => drawFoxSide(p, coat, mood), 0, false, 0.1);
  },
  /** Both paws in the air: a story */
  tell(pen, coat, mood) {
    drawFoxTail(pen, coat, -0.12, -0.1, Math.PI + 0.2, 0.6);
    for (const s of [-1, 1]) footTo(pen, coat, [s * 0.09, -0.18], [s * 0.12, -0.02]);
    pen.poly(coat.fur, [[0, -0.76], [0.22, -0.1], [-0.22, -0.1]]);
    pen.facet(coat.dark, [0, -0.76], [0.22, -0.1], [0.02, -0.1]);
    pen.poly(coat.bib, [[-0.11, -0.6], [0.11, -0.6], [0, -0.26]], 0);
    for (const s of [-1, 1]) footTo(pen, coat, [s * 0.08, -0.52], [s * 0.36, -0.82], 0.045);
    pen.poly(coat.scarf, [[-0.14, -0.66], [0.14, -0.66], [0.11, -0.54], [-0.11, -0.54]]);
    pen.at(0, -0.84, 0.25, (p) => drawFoxHead(p, coat, mood), 0, false, 0.1);
  },
  sleep(pen, coat) {
    pen.poly(coat.fur, [[-0.46, 0], [-0.5, -0.18], [-0.2, -0.38], [0.16, -0.36], [0.44, -0.14], [0.42, 0]]);
    pen.facet(coat.dark, [-0.46, 0], [-0.5, -0.18], [0.1, -0.08], [0.42, 0]);
    pen.at(0.26, -0.16, 0.21, (p) => drawFoxSide(p, coat, 'shut'), 0.24, false, 0.1);
    drawFoxTail(pen, coat, -0.44, -0.08, 0.08, 0.72);
  },
  walk(pen, coat, mood) {
    drawFoxTail(pen, coat, -0.32, -0.42, Math.PI + 0.24, 0.62);
    footTo(pen, { ...coat, fur: coat.dark }, [-0.22, -0.3], [-0.1, -0.02]);
    footTo(pen, { ...coat, fur: coat.dark }, [0.2, -0.3], [0.32, -0.04]);
    pen.poly(coat.fur, [[-0.38, -0.5], [0.24, -0.54], [0.34, -0.36], [0.2, -0.22], [-0.3, -0.24]]);
    pen.facet(coat.dark, [-0.36, -0.3], [0.26, -0.32], [0.2, -0.22], [-0.3, -0.24]);
    footTo(pen, coat, [-0.27, -0.3], [-0.36, -0.02]);
    footTo(pen, coat, [0.18, -0.3], [0.1, -0.02]);
    pen.poly(coat.scarf, [[0.16, -0.62], [0.36, -0.54], [0.32, -0.38], [0.12, -0.44]]);
    pen.at(0.32, -0.68, 0.23, (p) => drawFoxSide(p, coat, mood), 0, false, 0.1);
  },
};

// ── Tents, trees and fire ─────────

interface Cloth {
  one: string;
  two: string;
  kind: number;
  inside: string;
  line: string;
  snow: string;
  wood: string;
  glow: string;
}

/** A pointed tent, `w` half wide and `h` high, light on the left and dark on the right */
function drawTent(pen: Pen, { one, two, kind, inside, line, snow, wood, glow }: Cloth, w: number, h: number, open: boolean, within?: (pen: Pen) => void) {
  for (const s of [-1, 1]) pen.line(line, 0.055, [0, -h + 0.02], [s * 0.1, -h - 0.17]);
  for (const s of [-1, 1]) pen.line(wood, 0.032, [0, -h + 0.02], [s * 0.1, -h - 0.17]);
  const left: Dot[] = [[0, -h], [0.05 * w, 0], [-w, 0]];
  const right: Dot[] = [[0, -h], [w, 0], [0.05 * w, 0]];
  const s = 0.17;
  for (const [side, dark] of [[left, false], [right, true]] as const) {
    const [a, b] = dark ? [deep(pen.look, one, 0.34), deep(pen.look, two, 0.34)] : [one, two];
    pen.clip((c) => side.forEach((dot) => c.lineTo(...dot)), () => print(pen, kind, [-w, -h, w, 0], a, b, s));
  }
  if (open) {
    const mouth: Dot[] = [[0, -h * 0.74], [w * 0.42, 0], [-w * 0.42, 0]];
    pen.poly(inside, mouth);
    pen.facet(glow, [0, -h * 0.5], [w * 0.28, 0], [-w * 0.28, 0]);
    if (within) pen.clip((c) => mouth.forEach((dot) => c.lineTo(...dot)), () => within(pen));
    for (const d of [-1, 1]) pen.poly(d < 0 ? two : deep(pen.look, two, 0.34), [[0, -h * 0.76], [d * w * 0.42, 0], [d * w * 0.6, 0], [d * w * 0.24, -h * 0.4]]);
  } else pen.line(line, 0.026, [0, -h], [0.05 * w, 0]);
  pen.stroke(line, 0.03, (c) => {
    c.moveTo(-w, 0);
    c.lineTo(0, -h);
    c.lineTo(w, 0);
    c.closePath();
  });
  pen.poly(snow, [[0, -h - 0.02], [w * 0.25, -h * 0.76], [w * 0.12, -h * 0.8], [w * 0.04, -h * 0.68], [-w * 0.07, -h * 0.79], [-w * 0.25, -h * 0.74]], 0.02);
}

function drawFir(pen: Pen, leaf: string, dark: string, snow: string, wood: string, h: number) {
  pen.box(wood, -0.05, -0.14, 0.1, 0.15);
  for (let k = 0; k < 3; k++) {
    const [y, w] = [-0.1 - k * h * 0.27, (0.36 - k * 0.075) * h * 0.8];
    const tip = y - h * 0.46;
    pen.poly(leaf, [[0, tip], [w, y], [-w, y]]);
    pen.facet(dark, [0, tip], [w, y], [0.03, y]);
    pen.facet(snow, [0, tip], [w * 0.36, tip + h * 0.165], [0.02, tip + h * 0.11], [-w * 0.4, tip + h * 0.18]);
  }
}

function drawFire(pen: Pen, glow: string, hot: string, wood: string, line: string) {
  for (const [w, h] of [[0.95, 0.82], [0.66, 0.62], [0.42, 0.46]]) pen.facet(withAlpha(glow, 0.2), [0, -h * 1.25], [w, 0.05], [-w, 0.05]);
  for (const s of [-1, 1]) pen.limb(wood, [[s * 0.22, 0.02], [-s * 0.16, -0.08]], [0.045, 0.045]);
  for (const [x, w, h] of [[-0.11, 0.09, 0.26], [0.11, 0.09, 0.24], [0, 0.13, 0.42]]) pen.poly(hot, [[x, -0.06 - h], [x + w, -0.05], [x - w, -0.05]]);
  pen.facet(glow, [0, -0.3], [0.08, -0.05], [-0.08, -0.05]);
  pen.facet(line, [-0.02, -0.02], [0.02, -0.02], [0, -0.01]);
}

type Scene = 'marshmallow' | 'stories' | 'tail' | 'count' | 'hammock' | 'sleepers';
const SCENES: readonly Scene[] = ['marshmallow', 'tail', 'stories', 'hammock', 'count', 'sleepers'];

// scheme-mode: semantic — bg for the snow, foregrounds for hills, firs, tent cloth, foxes and fire
export const tentPeakFoxes: PatternGenerator = {
  name: 'tent-peak-foxes',
  displayName: 'Tent Peak Foxes',
  description:
    'Foxes camp in the snow, and their pointed tents look like their ears. One tent has a tail outside, three stories are told at once, a marshmallow is on fire, a cub counts triangles, and an owl has hung a hammock between two peaks. Triangles rule the whole picture.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tentSize = getParam(options, paramDefs, 'tentSize');
    const camp = getParam(options, paramDefs, 'camp');
    const foxes = getParam(options, paramDefs, 'foxes');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstScene, firstHue, firstCloth] = rolls(forkRand(rand), 5);
    const siteAt = forkPlaces(rand);
    const hillAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.3, 62);

    const colors = single ? [toned(look, look.brights[0], 0.46), toned(look, look.brights[0], 0.68)] : look.brights.map((color) => toned(look, color, night ? 0.58 : 0.5));
    const line = lerpColor(ink, colors[0], 0.05);
    const blue = (level: number) => (single ? toned(look, colors[0], level) : near(look, 214, level));
    const snow = night ? lerpColor(pale, blue(0.5), 0.25) : lerpColor(pale, '#ffffff', 0.5);
    const field = night ? blue(0.34) : lerpColor(snow, blue(0.7), 0.3);
    const field2 = night ? blue(0.28) : lerpColor(snow, blue(0.6), 0.5);
    const sky = night ? blue(0.15) : blue(0.34);
    const wood = single ? toned(look, colors[0], 0.4) : near(look, 26, 0.36);
    const leaf = single ? toned(look, colors[0], night ? 0.4 : 0.3) : near(look, 150, night ? 0.44 : 0.38);
    const gold = single ? pale : near(look, 46, 0.76);
    const hot = single ? toned(look, colors[0], 0.7) : near(look, 16, 0.58);
    const orange = single ? toned(look, colors[0], 0.5) : lerpColor(near(look, 16, 0.56), near(look, 40, 0.6), 0.22);
    const furs = [orange, single ? toned(look, colors[0], 0.36) : lerpColor(near(look, 10, 0.44), ink, 0.12), lerpColor(ink, pale, 0.56), orange, lerpColor(pale, blue(0.6), 0.12), lerpColor(ink, colors[0], 0.22)];
    const coatOf = (n: number): Coat => {
      const fur = furs[wrap(n, furs.length)];
      return { fur, dark: lerpColor(fur, ink, 0.24), bib: distinct(fur, [pale, gold, ink], 70), sock: distinct(fur, [line, lerpColor(ink, pale, 0.62)], 60), scarf: distinct(fur, [colors[wrap(n * 2 + 1, colors.length)], ...colors, pale], 100), line: distinct(fur, [line, pale], 90) };
    };

    const down = 2.05;
    const site = 2.36;
    const offY = (slideY - 0.5) * down + 0.6;
    pen.flat(field, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down * 1.2; row++) {
      const base = offY + row * down;
      if (base - 2.6 > halfY || base + 0.6 < -halfY) continue;
      const slide = (slideX * 6 + row * 2.4) * site;
      // Night behind the peaks, then hills like tents
      const back = base - 0.42;
      pen.flat(sky, -halfX, base - down + 0.2, halfX * 2, down - 0.5);
      for (let i = Math.floor((-halfX - slide) / 0.9) - 2; i * 0.9 + slide < halfX + 1.8; i++) {
        const [a, b, c3] = rolls(hillAt(row, i), 3);
        const [hx, hy] = [slide + (i + a) * 0.9, base - down + 0.42 + b * 0.5];
        pen.facet(c3 < 0.3 ? gold : withAlpha(pale, 0.8), [hx, hy - 0.05], [hx + 0.04, hy + 0.03], [hx - 0.04, hy + 0.03]);
      }
      for (let i = Math.floor((-halfX - slide) / 1.5) - 2; i * 1.5 + slide < halfX + 3; i++) {
        const [a, b] = rolls(hillAt(row, i, 1), 2);
        const [hx, hh, hw] = [slide + (i + a * 0.5) * 1.5, 0.95 + b * 0.5, 1.15 + b * 0.4];
        const tone = blue(night ? 0.26 : 0.5);
        pen.poly(tone, [[hx, back - hh], [hx + hw, back + 0.1], [hx - hw, back + 0.1]], 0.02);
        pen.facet(lerpColor(tone, ink, 0.28), [hx, back - hh], [hx + hw, back + 0.1], [hx + 0.1, back + 0.1]);
        pen.facet(snow, [hx, back - hh], [hx + hw * 0.3, back - hh * 0.68], [hx + 0.12, back - hh * 0.74], [hx + 0.02, back - hh * 0.6], [hx - 0.12, back - hh * 0.75], [hx - hw * 0.3, back - hh * 0.67]);
      }
      // The snow field, in triangles too
      pen.flat(field, -halfX, back, halfX * 2, down);
      for (let i = Math.floor((-halfX - slide) / 0.8) - 1; i * 0.8 + slide < halfX + 0.8; i++) {
        const fx = slide + i * 0.8;
        pen.facet(i % 2 ? field2 : snow, [fx, back], [fx + 0.8, back], [fx + 0.4, back + 0.26]);
        pen.facet(i % 2 ? snow : field2, [fx + 0.4, back + 0.72], [fx + 1.2, back + 0.72], [fx + 0.8, back + 0.4]);
      }

      const sites: { x: number; n: number; own: Rand; scene: Scene }[] = [];
      for (let i = Math.floor((-halfX - slide) / site) - 1; i * site + slide < halfX + site; i++) {
        const x = slide + (i + 0.5) * site;
        if (Math.abs(x) > halfX + site) continue;
        const n = i + row * 2 + Math.floor(firstScene * 6);
        sites.push({ x, n, own: siteAt(row, i), scene: SCENES[wrap(n, 6)] });
      }
      for (const { x, n, own, scene } of sites) {
        const [turn, h1, h2, tree, a, b, c3, d, mood] = rolls(own, 9);
        const T = tentSize;
        const cloth = (k: number): Cloth => {
          const one = colors[wrap(n * 2 + k + Math.floor(firstHue * 7), colors.length)];
          const order = [0, 4, 2, 5, 7, 6, 12, 10, 3, 1, 13, 9];
          return { one, two: distinct(one, [k % 2 ? pale : colors[wrap(n + k + 3, colors.length)], pale, gold, ink], 95), kind: order[wrap(n * 5 + k * 3 + Math.floor(firstCloth * 12), order.length)], inside: lerpColor(line, one, 0.2), line, snow, wood, glow: lerpColor(gold, hot, 0.2) };
        };
        const m = turn < 0.5 ? -1 : 1;
        const fir = (dx: number, dy: number, h: number) => pen.at(x + dx * m, base + dy, 1, (p) => drawFir(p, leaf, lerpColor(leaf, ink, 0.3), snow, wood, h), 0, false, 0.022);
        const tent = (dx: number, dy: number, w: number, h: number, k: number, open: boolean, within?: (pen: Pen) => void) => pen.at(x + dx * m, base + dy, 1, (p) => drawTent(p, cloth(k), w * T, h * T, open, within), 0, false, 0.024);
        const fox = (roll: number, dx: number, dy: number, size: number, k: number, pose: FoxPose, mirror: boolean, m2: FoxMood = 'calm', held?: (p: Pen) => void) => {
          if (roll * 0.95 >= foxes) return;
          pen.facet(withAlpha(ink, 0.18), [x + dx * m - 0.24, base + dy], [x + dx * m + 0.3, base + dy], [x + dx * m + 0.06, base + dy + 0.09]);
          pen.at(x + dx * m, base + dy, size, (p) => FOXES[pose](p, coatOf(n * 2 + k), m2, held), 0, mirror !== m < 0, 0.03);
        };
        fir(-1.0, -0.36, 0.9 + tree * 0.35);
        fir(1.12, -0.32, 0.78 + h1 * 0.3);
        if (scene === 'marshmallow') {
          tent(-0.2, -0.22, 0.72, 1.3 + h2 * 0.12, 0, true, (q) => {
            if (d * 0.95 < foxes) q.at(0, -0.16, 0.2, (p) => drawFoxHead(p, coatOf(n * 2 + 3), 'wide'), 0, false, 0.12);
          });
          pen.at(x + 0.54 * m, base + 0.06, 0.92, (p) => drawFire(p, gold, hot, wood, line), 0, false, 0.026);
          // This marshmallow is done
          fox(a, 0.0, 0.1, 0.72, 0, 'reach', false, 'wide', (p) => {
            p.line(p.look.ink, 0.04, [-0.1, 0.05], [0.42, -0.36]);
            p.line(wood, 0.024, [-0.1, 0.05], [0.42, -0.36]);
            p.poly(gold, [[0.4, -0.74], [0.56, -0.36], [0.28, -0.36]]);
            p.poly(hot, [[0.42, -0.6], [0.5, -0.36], [0.34, -0.36]], 0);
            p.box(lerpColor(pale, line, 0.2), 0.34, -0.47, 0.17, 0.15, 0.04);
          });
          fox(b, 1.0, 0.1, 0.66, 1, 'reach', true, 'laugh', (p) => {
            p.line(wood, 0.026, [-0.1, 0.05], [0.4, -0.2]);
            p.box(pale, 0.36, -0.28, 0.15, 0.13, 0.04);
          });
        } else if (scene === 'tail') {
          // Somebody is too long for the tent
          tent(0.06, -0.12, 0.8, 1.42, 1, true);
          if (a * 0.95 < foxes) pen.at(x + 0.06 * m, base - 0.1, 1, (p) => drawFoxTail(p, coatOf(n * 2), -0.06, 0, 0.1, 0.74), 0, m < 0, 0.026);
          tent(-0.82, 0.02, 0.4, 0.68, 4, false);
          fox(b, 0.88, 0.1, 0.62, 2, 'walk', true, 'calm');
        } else if (scene === 'stories') {
          tent(0.7, -0.24, 0.62, 1.12 + h2 * 0.2, 2, true);
          pen.at(x - 0.2 * m, base - 0.0, 0.62, (p) => drawFire(p, gold, hot, wood, line), 0, false, 0.034);
          // Three stories at once
          fox(a, -0.74, 0.04, 0.8, 0, 'tell', false, 'laugh');
          fox(b, 0.3, 0.05, 0.8, 1, 'tell', true, 'wide');
          fox(c3, -0.24, 0.24, 0.5, 2, 'front', false, 'wide');
          fox(d, 0.92, 0.13, 0.62, 4, 'tell', true, 'shut');
          for (const [k, dx, dy] of [[0, -0.74, -1.02], [1, 0.3, -1.0], [2, 0.92, -0.74]] as const) if (k / 3 < camp) {
            const [sx, sy] = [x + dx * m, base + dy];
            pen.poly(pale, [[sx - 0.2, sy - 0.26], [sx + 0.2, sy - 0.26], [sx + 0.2, sy], [sx + 0.05, sy], [sx, sy + 0.1], [sx - 0.05, sy], [sx - 0.2, sy]], 0.022);
            if (k === 0) pen.poly(near(look, 205, 0.4), [[sx - 0.13, sy - 0.06], [sx, sy - 0.21], [sx + 0.13, sy - 0.06]], 0);
            else if (k === 1) for (const o of [-0.1, 0, 0.1]) pen.facet(hot, [sx + o, sy - 0.19], [sx + o + 0.045, sy - 0.07], [sx + o - 0.045, sy - 0.07]);
            else pen.facet(leaf, [sx - 0.12, sy - 0.12], [sx + 0.04, sy - 0.2], [sx + 0.04, sy - 0.05]);
          }
        } else if (scene === 'hammock') {
          const [hA, hB] = [1.32 * T, 1.32 * T];
          tent(-0.72, -0.2, 0.56, 1.32, 0, false);
          tent(0.72, -0.2, 0.56, 1.32, 3, true);
          // The owl sleeps by night, nobody knows why
          const [p0, p1]: Dot[] = [[x - 0.72, base - 0.2 - hA], [x + 0.72, base - 0.2 - hB]];
          const cloth2 = colors[wrap(n + 2, colors.length)];
          pen.form(cloth2, (c) => {
            c.moveTo(p0[0], p0[1]);
            c.lineTo(x - 0.34, p0[1] + 0.34);
            c.lineTo(x, p0[1] + 0.5);
            c.lineTo(x + 0.34, p1[1] + 0.34);
            c.lineTo(p1[0], p1[1]);
            c.lineTo(x + 0.3, p1[1] + 0.22);
            c.lineTo(x - 0.3, p0[1] + 0.22);
            c.closePath();
          }, 0.022);
          pen.at(x, p0[1] + 0.32, 0.6, (p) => {
            const plume = single ? toned(look, colors[0], 0.5) : near(look, 28, 0.48);
            for (const s of [-1, 1]) p.poly(plume, [[s * 0.3, -0.5], [s * 0.3, -0.82], [s * 0.04, -0.56]]);
            p.poly(plume, [[-0.32, -0.54], [0.32, -0.54], [0.36, -0.1], [0, 0.08], [-0.36, -0.1]]);
            for (const s of [-1, 1]) {
              p.poly(pale, [[s * 0.02, -0.5], [s * 0.3, -0.5], [s * 0.16, -0.2]], 0.02);
              p.line(line, 0.045, [s * 0.09, -0.4], [s * 0.16, -0.34], [s * 0.23, -0.4]);
            }
            p.poly(gold, [[-0.06, -0.32], [0.06, -0.32], [0, -0.18]]);
          }, 0, false, 0.036);
          pen.form(lerpColor(cloth2, ink, 0.14), (c) => {
            c.moveTo(x - 0.42, p0[1] + 0.3);
            c.lineTo(x, p0[1] + 0.32);
            c.lineTo(x + 0.42, p1[1] + 0.3);
            c.lineTo(x + 0.3, p1[1] + 0.42);
            c.lineTo(x, p1[1] + 0.56);
            c.lineTo(x - 0.3, p0[1] + 0.42);
            c.closePath();
          }, 0.022);
          fox(a, 0.06, 0.06, 0.72, 0, 'front', false, mood < 0.5 ? 'calm' : 'wide');
          fox(b, -0.88, 0.14, 0.58, 1, 'sleep', false);
        } else if (scene === 'count') {
          // A cub counts triangles
          tent(-0.62, -0.2, 0.6, 1.18, 1, true, (q) => {
            if (d * 0.95 < foxes) q.at(0, -0.15, 0.17, (p) => drawFoxHead(p, coatOf(n * 2 + 4), 'shut'), 0, false, 0.12);
          });
          tent(0.86, -0.1, 0.42, 0.76, 5, false);
          fox(a, 0.02, 0.06, 0.56, 0, 'reach', false, 'wide');
          for (let k = 0; k < 5; k++) if (k / 5 < camp) {
            const [tx, ty] = [x + (0.3 + k * 0.17) * m, base - 0.86 - Math.sin(k * 0.8) * 0.14];
            pen.poly(k % 2 ? gold : colors[wrap(n + k, colors.length)], [[tx, ty - 0.09], [tx + 0.08, ty + 0.05], [tx - 0.08, ty + 0.05]], 0.018);
          }
          fox(b, 0.56, 0.16, 0.66, 1, 'side', true, 'laugh');
        } else {
          tent(0.1, -0.22, 0.76, 1.36, 2, true, (q) => {
            if (d * 0.95 < foxes) for (const [k, dx] of [-0.17, 0.17].entries()) q.at(dx * 0.7 * T, -0.13 - k * 0.12, 0.14, (p) => drawFoxHead(p, coatOf(n * 2 + 2 + k), 'shut'), 0, false, 0.12);
          });
          fox(a, -0.66, 0.08, 0.76, 0, 'front', false, 'calm');
          fox(b, 0.66, 0.14, 0.66, 1, 'sleep', true);
          // Lamps on a line
          if (c3 < camp) {
            const [l0, l1]: Dot[] = [[x + 0.1 * m, base - 0.3 - 1.36 * T], [x + 1.12 * m, base - 0.9]];
            pen.curve(line, 0.02, [l0, [mix(l0[0], l1[0], 0.5), mix(l0[1], l1[1], 0.5) + 0.12], l1]);
            for (const t of [0.25, 0.5, 0.75]) pen.poly(gold, [[mix(l0[0], l1[0], t) - 0.05, mix(l0[1], l1[1], t) + 0.09], [mix(l0[0], l1[0], t) + 0.05, mix(l0[1], l1[1], t) + 0.09], [mix(l0[0], l1[0], t), mix(l0[1], l1[1], t) + 0.21]], 0.016);
          }
        }
      }
    }
    ctx.restore();
  },
};
