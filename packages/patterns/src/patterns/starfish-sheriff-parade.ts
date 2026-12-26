import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hatKinds', label: 'Hat Kinds', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'sheriffs', label: 'Sheriffs', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];// ── Starfish: the middle at (0, 0), arms about half a unit long ─────────

interface Star {
  skin: string;
  mark: string;
  design: number;
  hat: number;
  hatColor: string;
  hatBand: string;
  boot: string;
  gold: string;
  beard: string;
}

/** Tips from the top one on, clockwise: head, right hand, right foot, left foot, left hand */
type Arms = readonly [Dot, Dot, Dot, Dot, Dot];
const STEPS: readonly Arms[] = [
  // Marches
  [[0.03, -0.44], [0.42, -0.2], [0.32, 0.36], [-0.27, 0.42], [-0.41, -0.05]],
  // Hands up on the hips
  [[-0.02, -0.45], [0.43, -0.06], [0.23, 0.42], [-0.23, 0.42], [-0.43, -0.06]],
  // Great step
  [[0.06, -0.43], [0.4, 0.02], [0.4, 0.27], [-0.3, 0.41], [-0.38, -0.24]],
  // Waves
  [[-0.03, -0.44], [0.36, -0.35], [0.24, 0.42], [-0.26, 0.42], [-0.43, -0.02]],
];

function starPoints(arms: Arms): Dot[] {
  const points: Dot[] = [];
  for (const [i, [x, y]] of arms.entries()) {
    const long = Math.hypot(x, y);
    const [ux, uy] = [x / long, y / long];
    const next = arms[(i + 1) % 5];
    const w = 0.068;
    points.push([x * 0.62 + uy * 0.105, y * 0.62 - ux * 0.105], [x + uy * w, y - ux * w], [x + ux * 0.045, y + uy * 0.045], [x - uy * w, y + ux * w], [x * 0.62 - uy * 0.105, y * 0.62 + ux * 0.105]);
    const [mx, my] = [ux + next[0] / Math.hypot(...next), uy + next[1] / Math.hypot(...next)];
    const m = Math.hypot(mx, my) || 1;
    points.push([(mx / m) * 0.205, (my / m) * 0.205]);
  }
  return points;
}

/** Wide hats; the brim lies on y = 0 */
function sheriffHat(pen: Pen, kind: number, color: string, band: string) {
  const dark = deep(pen.look, color, 0.24);
  const brim = (rise: number, wide: number) => pen.form(color, (c) => {
    c.moveTo(-wide, -rise);
    c.quadraticCurveTo(-wide * 0.5, 0.06, 0, 0.04);
    c.quadraticCurveTo(wide * 0.5, 0.06, wide, -rise);
    c.quadraticCurveTo(wide * 0.86, 0.13, 0, 0.12);
    c.quadraticCurveTo(-wide * 0.86, 0.13, -wide, -rise);
  });
  const crown = (points: readonly Dot[]) => {
    pen.blob(color, points);
    pen.clip((c) => traceSmooth(c, points), () => pen.flat(band, -0.4, -0.055, 0.8, 0.075));
  };
  if (kind === 0) {
    crown([[-0.17, 0.05], [-0.16, -0.16], [-0.1, -0.29], [0, -0.23], [0.1, -0.29], [0.16, -0.16], [0.17, 0.05]]);
    brim(0.1, 0.35);
  } else if (kind === 1) {
    crown([[-0.19, 0.05], [-0.2, -0.24], [-0.13, -0.4], [0, -0.34], [0.13, -0.4], [0.2, -0.24], [0.19, 0.05]]);
    brim(0.05, 0.36);
  } else if (kind === 2) {
    // Flat and strict
    pen.box(color, -0.16, -0.19, 0.32, 0.25, [0.04, 0.04, 0, 0]);
    pen.flat(band, -0.155, -0.06, 0.31, 0.07);
    pen.box(color, -0.37, 0.02, 0.74, 0.065, 0.03);
  } else if (kind === 3) {
    // Straw, with a pointed top
    crown([[-0.18, 0.05], [-0.13, -0.2], [0, -0.34], [0.13, -0.2], [0.18, 0.05]]);
    brim(0.02, 0.42);
    for (const x of [-0.26, -0.13, 0, 0.13, 0.26]) pen.line(dark, 0.014, [x, 0.065], [x * 1.05, 0.1]);
  } else if (kind === 4) {
    // Rolled up on one side
    crown([[-0.16, 0.05], [-0.17, -0.2], [-0.04, -0.3], [0.12, -0.27], [0.17, -0.1], [0.16, 0.05]]);
    pen.form(color, (c) => {
      c.moveTo(-0.38, 0.07);
      c.quadraticCurveTo(-0.1, 0.02, 0.18, 0);
      c.quadraticCurveTo(0.34, -0.08, 0.32, -0.22);
      c.quadraticCurveTo(0.44, 0.02, 0.24, 0.1);
      c.quadraticCurveTo(-0.1, 0.17, -0.38, 0.07);
    });
  } else {
    // A shell will do
    const fan: Dot[] = Array.from({ length: 9 }, (_, i) => polar(i % 2 ? 0.27 : 0.31, Math.PI * (1 + i / 8), 0, 0.03));
    pen.poly(color, fan);
    for (const i of [2, 4, 6]) pen.line(dark, 0.02, [0, 0.02], polar(0.25, Math.PI * (1 + i / 8), 0, 0.03));
    pen.flat(band, -0.29, -0.01, 0.58, 0.06, 0.03);
    brim(0.02, 0.38);
  }
}

function moustache(pen: Pen, kind: number, color: string) {
  for (const s of [-1, 1]) {
    if (kind === 0) pen.limb(color, [[0, 0], [s * 0.08, 0.012], [s * 0.15, -0.012], [s * 0.18, -0.055]], [0.022, 0.034, 0.02, 0.006]);
    else if (kind === 1) pen.limb(color, [[0, -0.005], [s * 0.09, 0.015], [s * 0.135, 0.075]], [0.026, 0.036, 0.014]);
    else pen.limb(color, [[0, 0], [s * 0.12, 0]], [0.024, 0.012]);
  }
}

interface Mood {
  gaze: number;
  shut?: boolean;
  lift?: boolean;
}
function sheriff(pen: Pen, star: Star, arms: Arms, { gaze, shut = false, lift = false }: Mood) {
  const { skin, mark, design, hat, hatColor, hatBand, boot, gold, beard } = star;
  const { ink, pale } = pen.look;
  // Boots with a spur behind
  for (const i of [2, 3] as const) {
    const [x, y] = arms[i];
    pen.at(x, y, 1, (p) => {
      p.line(gold, 0.02, [-0.05, 0.05], [-0.12, 0.05]);
      p.facet(gold, ...Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.016 : 0.04, k * 0.628, -0.125, 0.05)));
      p.form(boot, (c) => {
        c.moveTo(-0.085, -0.075);
        c.lineTo(0.085, -0.075);
        c.lineTo(0.075, 0.02);
        c.quadraticCurveTo(0.2, 0.03, 0.18, 0.085);
        c.lineTo(-0.07, 0.085);
        c.closePath();
      });
    }, 0, gaze < 0);
  }
  const outline = starPoints(arms);
  const trace = (c: Ctx) => traceSmooth(c, outline);
  pen.form(skin, trace);
  pen.clip(trace, () => {
    for (const [i, [x, y]] of arms.entries()) {
      if (design === 0) for (const [t, r] of [[0.92, 0.035], [0.68, 0.05], [0.44, 0.042]]) pen.disc(mark, x * t, y * t, r);
      else if (design === 1) for (const t of [0.5, 0.72, 0.94]) {
        const a = Math.atan2(y, x);
        pen.line(mark, 0.052, polar(0.16, a + Math.PI / 2, x * t, y * t), polar(0.16, a - Math.PI / 2, x * t, y * t));
      } else if (design === 2) pen.limb(mark, [[x * 0.2, y * 0.2], [x * 0.92, y * 0.92]], [0.065, 0.02], 0);
      else if (design === 3) {
        for (const t of [0.42, 0.62, 0.8, 0.96]) for (const s of [-1, 1]) pen.disc(mark, x * t - y * s * 0.12 * (1.3 - t), y * t + x * s * 0.12 * (1.3 - t), 0.024);
      } else if (design === 4) pen.disc(mark, x, y, 0.2);
      else if (i === 0) for (let k = 0; k < 14; k++) pen.disc(mark, ((k * 0.37) % 0.9) - 0.45, ((k * 0.61) % 0.94) - 0.46, 0.05 + (k % 3) * 0.012);
    }
  });
  if (design === 2 || design === 1) pen.disc(skin, 0, -0.03, 0.17, 0.16);
  // Belt with a buckle
  pen.clip(trace, () => {
    pen.stroke(ink, 0.07, (c) => {
      c.moveTo(-0.4, 0.13);
      c.quadraticCurveTo(0, 0.24, 0.4, 0.13);
    });
  });
  pen.box(gold, -0.05, 0.145, 0.1, 0.085, 0.02);
  pen.flat(ink, -0.022, 0.17, 0.044, 0.035);
  // Face
  for (const s of [-1, 1]) {
    const x = s * 0.075 + gaze * 0.02;
    if (shut) pen.arc(ink, 0.02, x, -0.085, 0.036, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.ball(pale, x, -0.095, 0.054, 0.062, 0, 0.01);
      pen.disc(ink, x + gaze * 0.02, -0.09, 0.027, 0.034);
    }
  }
  pen.arc(ink, 0.018, gaze * 0.02, 0.045, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
  pen.at(gaze * 0.02, 0.012, 1, (p) => moustache(p, (design + hat) % 3, beard), 0, false, 0.009);
  // The badge every one of them wears
  pen.facet(gold, ...Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.024 : 0.055, k * 0.628 - Math.PI / 2, arms[4][0] * 0.62, arms[4][1] * 0.62)));
  const [hx, hy] = arms[0];
  if (lift) pen.at(arms[1][0] + 0.03, arms[1][1] - 0.08, 1, (p) => sheriffHat(p, hat, hatColor, hatBand), 0.35);
  else pen.at(hx, hy + 0.085, 1, (p) => sheriffHat(p, hat, hatColor, hatBand), hx * 1.4);
}

function crabVillain(pen: Pen, shell: string, stripe: string, sack: string, gold: string) {
  const { ink, pale } = pen.look;
  for (const s of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.limb(shell, [[s * 0.2, 0.2], [s * (0.36 + k * 0.03), 0.16 + k * 0.06], [s * (0.4 - k * 0.07), 0.43]], [0.032, 0.026, 0.012]);
    pen.limb(shell, [[s * 0.22, 0.06], [s * 0.4, -0.04], [s * 0.35, -0.22]], [0.05, 0.04, 0.04]);
    pen.form(shell, (c) => {
      c.moveTo(s * 0.3, -0.2);
      c.bezierCurveTo(s * 0.12, -0.42, s * 0.3, -0.52, s * 0.34, -0.5);
      c.lineTo(s * 0.35, -0.34);
      c.lineTo(s * 0.44, -0.49);
      c.bezierCurveTo(s * 0.56, -0.36, s * 0.46, -0.2, s * 0.3, -0.2);
    });
    pen.line(shell, 0.034, [s * 0.09, -0.06], [s * 0.1, -0.17]);
  }
  const body: Dot[] = [[0, -0.09], [0.24, -0.05], [0.34, 0.1], [0.22, 0.27], [0, 0.31], [-0.22, 0.27], [-0.34, 0.1], [-0.24, -0.05]];
  pen.blob(shell, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (const y of [0.1, 0.2]) pen.flat(stripe, -0.4, y, 0.8, 0.05);
  });
  // A mask over the eyes on stalks
  pen.box(ink, -0.18, -0.25, 0.36, 0.1, 0.05);
  for (const s of [-1, 1]) {
    pen.disc(pale, s * 0.095, -0.2, 0.042);
    pen.disc(ink, s * 0.095 + 0.012, -0.2, 0.02);
  }
  pen.arc(ink, 0.02, 0, 0.08, 0.06, Math.PI * 1.15, Math.PI * 1.85);
  // The sack
  pen.blob(sack, [[0.3, 0.42], [0.28, 0.24], [0.4, 0.14], [0.53, 0.24], [0.52, 0.43]]);
  pen.limb(sack, [[0.4, 0.15], [0.35, 0.07]], [0.03, 0.05]);
  for (const [x, y] of [[0.37, 0.31], [0.44, 0.28], [0.42, 0.36]]) pen.ball(gold, x, y, 0.03, 0.03, 0, 0.008);
}

/** Looks to the right, stands on its curled tail at y = 0.44 */
function seaHorse(pen: Pen, skin: string, fin: string) {
  const { ink, pale } = pen.look;
  pen.poly(fin, [[-0.12, 0], [-0.32, -0.08], [-0.27, 0.04], [-0.31, 0.14], [-0.1, 0.14]]);
  pen.limb(skin, [[0.06, -0.36], [-0.05, -0.22], [0, 0.02], [-0.02, 0.24], [0.1, 0.38], [0.22, 0.31], [0.16, 0.23]], [0.075, 0.09, 0.15, 0.09, 0.05, 0.03, 0.016]);
  for (const y of [-0.08, 0.02, 0.12]) pen.arc(deep(pen.look, skin, 0.3), 0.018, 0.02, y - 0.06, 0.12, 0.2 * Math.PI, 0.75 * Math.PI);
  pen.poly(fin, [[-0.06, -0.42], [-0.12, -0.54], [-0.02, -0.5], [0.03, -0.6], [0.08, -0.48]]);
  pen.ball(skin, 0.06, -0.4, 0.115, 0.1);
  pen.limb(skin, [[0.12, -0.38], [0.3, -0.33]], [0.05, 0.036]);
  pen.disc(pale, 0.085, -0.43, 0.036);
  pen.disc(ink, 0.095, -0.43, 0.02);
  pen.curve(ink, 0.016, [[0.27, -0.33], [0.14, -0.24], [-0.06, -0.18]]);
}

function cactusCoral(pen: Pen, tone: string, dot: string, kind: number) {
  const widths = kind % 2 ? [0.075, 0.08, 0.07] : [0.06, 0.07, 0.055];
  const arms: [readonly Dot[], readonly number[]][] = [
    [[[0.02, -0.26], [0.2, -0.28], [0.21, -0.52]], [0.046, 0.05, 0.044]],
    [[[-0.02, -0.38], [-0.19, -0.4], [-0.2, -0.66]], [0.044, 0.05, 0.042]],
  ];
  for (const [points, w] of arms) pen.limb(tone, points, w);
  pen.limb(tone, [[0, 0.04], [0.01, -0.45], [0, -0.86]], widths);
  for (const [x, y] of [[0, -0.12], [0.02, -0.3], [-0.015, -0.48], [0.02, -0.64], [0, -0.82], [0.21, -0.36], [0.21, -0.5], [-0.2, -0.48], [-0.2, -0.64]]) pen.disc(dot, x, y, 0.02);
}

// scheme-mode: semantic — bg tints the reef, foregrounds for stars, hats and corals
export const starfishSheriffParade: PatternGenerator = {
  name: 'starfish-sheriff-parade',
  displayName: 'Starfish Sheriff Parade',
  description:
    'In the reef each starfish is a sheriff, so there is nobody to arrest: they arrest each other politely, a crab has to act the villain, a sea horse carries the smallest, and one star is only pinned on.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const hatKinds = Math.round(getParam(options, paramDefs, 'hatKinds'));
    const sheriffs = getParam(options, paramDefs, 'sheriffs');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { by, hue, line, white, cream } = paintOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325, 78);
    const [slideX, slideY, firstStory, firstSkin, firstHat, seaRoll] = rolls(forkRand(rand), 6);
    const at = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.95, 1.1];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.5 + 0.5];

    const seaHue = seaRoll < 0.6 ? 195 : 165;
    const water = single ? [by(night ? 0.14 : 0.86), by(night ? 0.2 : 0.8)] : night ? [hue(seaHue, 0.24, 0.12), hue(seaHue, 0.3, 0.18)] : [hue(seaHue, 0.8, 0.88), hue(seaHue, 0.73, 0.8)];
    const sand = night ? hue(34, 0.42, 0.36) : hue(40, 0.82, 0.95);
    const gold = hue(46, 0.76, 0.92);
    const skins = single ? [by(0.5), by(0.68), by(0.36), by(0.92), by(0.58)] : [hue(8, 0.56), hue(26, 0.66), hue(330, 0.6), hue(212, 0.5), hue(280, 0.48), hue(46, 0.76), hue(150, 0.5)];
    const hats = [hue(24, 0.36, 0.26), hue(40, 0.72, 0.8), ink, hue(4, 0.42, 0.34), white, hue(210, 0.36, 0.24)];
    const starOf = (key: number, wall: string): Star => {
      const skin = distinct(wall, [from(skins, key * 3 + Math.floor(firstSkin * 7)), from(skins, key * 3 + 2), cream], 70);
      const hat = Math.floor((wrap(key * 5 + Math.floor(firstHat * 6), 6) * hatKinds) / 6);
      const hatColor = distinct(wall, [distinct(skin, [from(hats, key * 2), from(hats, key * 2 + 1), ink, white], 90), ink, cream], 60);
      return { skin, mark: distinct(skin, [from([cream, line, white, gold], key), white, line], 75), design: wrap(key * 2 + (key % 2), 6), hat, hatColor, hatBand: distinct(hatColor, [hue(4, 0.5, 0.7), cream, ink], 80), boot: distinct(wall, [distinct(skin, [hue(20, 0.3, 0.2), ink, cream], 80), ink, cream], 55), gold, beard: distinct(skin, [line, white], 110) };
    };

    const rowFrom = Math.floor((-halfY - offY) / down) - 1;
    const rowTo = Math.ceil((halfY + 1.1 - offY) / down);
    const colsOf = (shift: number) => [Math.floor((-halfX - shift) / across) - 2, Math.ceil((halfX - shift) / across) + 1];

    // ── Reef: water, dunes, corals and the saloon ─────────
    for (let row = rowFrom; row <= rowTo; row++) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [first, last] = colsOf(shift);
      pen.flat(water[wrap(row, 2)], -halfX - 0.1, y - down + 0.1, halfX * 2 + 0.2, down + 0.02);
      for (let col = first; col <= last; col++) {
        const x = col * across + shift;
        const [r1, r2] = rolls(at(row, col, 1), 2);
        for (const [dx, dy, r] of [[r1 * 0.4, -0.86, 0.035], [r1 * 0.4 + 0.08, -0.72, 0.022], [r2 * 0.5 + 0.4, -0.94, 0.028]]) pen.arc(withAlpha(white, 0.8), 0.012, x + dx, y + dy, r, 0, TAU);
        const story = wrap(col + row * 4 + Math.floor(firstStory * 11), 11);
        if (story === 6) pen.at(x + across * 0.5, y - 0.02, 1, (p) => {
          // The saloon in a shell, with planks and swing doors
          const wood = hue(24, 0.42, 0.42);
          const shell = hue(20, 0.76, 0.86);
          const roof: Dot[] = Array.from({ length: 13 }, (_, i) => polar(i % 2 ? 0.56 : 0.61, Math.PI * (1 + i / 12), 0, -0.4));
          p.poly(shell, roof);
          for (let i = 1; i < 6; i++) p.line(deep(look, shell, 0.3), 0.02, [0, -0.4], polar(0.52, Math.PI * (1 + i / 6), 0, -0.4));
          p.box(wood, -0.5, -0.48, 1, 0.5, 0.02);
          for (const k of [-0.36, -0.24, -0.12]) p.line(deep(look, wood, 0.35), 0.012, [-0.5, k], [0.5, k]);
          p.box(cream, -0.4, -0.56, 0.8, 0.15, 0.03);
          for (const k of [-0.24, 0, 0.24]) p.facet(k ? hue(4, 0.46, 0.4) : gold, ...Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.026 : 0.058, i * 0.628 - Math.PI / 2, k, -0.485)));
          p.flat(line, -0.15, -0.36, 0.3, 0.38);
          for (const s of [-1, 1]) {
            p.box(hue(4, 0.46, 0.55), s < 0 ? -0.14 : 0.01, -0.28, 0.13, 0.2, 0.02);
            p.box(gold, s * 0.33 - 0.07, -0.32, 0.14, 0.15, 0.07);
          }
        });
        else if (story !== 4) pen.at(x + across * 0.5, y + 0.02, 0.86 + r2 * 0.2, (p) => cactusCoral(p, distinct(water[wrap(row, 2)], [from([hue(345, 0.54, 0.5), hue(140, 0.46, 0.36), hue(20, 0.58, 0.62)], col + row), line], 60), cream, col), 0, r1 < 0.5);
      }
      pen.form(sand, (c) => {
        c.moveTo(-halfX - 0.4, y + 0.24);
        c.lineTo(-halfX - 0.4, y);
        for (let i = Math.floor((-halfX - shift) / 0.7) - 1; i * 0.7 + shift < halfX + 0.8; i++) c.quadraticCurveTo((i - 0.5) * 0.7 + shift, y - 0.06, i * 0.7 + shift, y);
        c.lineTo(halfX + 0.8, y + 0.24);
        c.closePath();
      }, 0);
      for (let i = Math.floor((-halfX - shift) / 0.23); i * 0.23 + shift < halfX; i++) pen.disc(withAlpha(line, 0.35), i * 0.23 + shift, y + 0.06 + wrap(i * 3, 4) * 0.03, 0.012);
    }

    // ── The parade ─────────
    for (let row = rowFrom; row <= rowTo; row++) {
      const y = row * down + offY - 0.39 * starSize;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wall = water[wrap(row, 2)];
      const [first, last] = colsOf(shift);
      for (let col = first; col <= last; col++) {
        const x = col * across + shift;
        const own = rolls(at(row, col), 6);
        const story = wrap(col + row * 4 + Math.floor(firstStory * 11), 11);
        const star = starOf(col + row * 2 + 60, wall);
        const size = 0.95 * starSize;
        const here = own[0] < sheriffs;
        if (story === 0 || story === 1) {
          // They arrest each other, hats off
          const way = story === 0 ? 1 : -1;
          const arms: Arms = [[0, -0.44], [0.3, -0.42], [0.22, 0.42], [-0.25, 0.42], [-0.45, 0.02]];
          pen.at(x + way * 0.02, y, size, (p) => sheriff(p, star, arms, { gaze: -1, shut: own[1] < 0.5, lift: true }), 0, story === 0, 0.014);
          if (story === 1) {
            const cx = x - across / 2;
            for (const s of [-1, 1]) {
              pen.arc(line, 0.05, cx + s * 0.09, y + 0.02, 0.07, 0, TAU);
              pen.arc(gold, 0.028, cx + s * 0.09, y + 0.02, 0.07, 0, TAU);
            }
            pen.line(line, 0.045, [cx - 0.03, y + 0.02], [cx + 0.03, y + 0.02]);
          }
        } else if (story === 3) pen.at(x, y + 0.02, size, (p) => crabVillain(p, hue(6, 0.5, 0.5), white, hue(36, 0.66, 0.8), gold), 0, own[1] < 0.5, 0.014);
        else if (story === 5) pen.at(x, y, size * 1.12, (p) => {
          // The sea horse and the smallest
          seaHorse(p, hue(170, 0.52, 0.6), hue(46, 0.74, 0.9));
          p.at(-0.2, -0.2, 0.46, (q) => sheriff(q, { ...star, boot: ink }, STEPS[3], { gaze: 1 }), -0.1, false, 0.024);
        }, 0, own[1] < 0.5, 0.013);
        else if (story === 4) pen.at(x, y, size, (p) => {
          // Only pinned on: a tin star on a post
          p.box(hue(24, 0.36, 0.34), -0.05, -0.3, 0.1, 0.76, 0.02);
          p.box(hue(28, 0.5, 0.56), -0.38, -0.36, 0.76, 0.56, 0.04);
          for (const k of [-0.2, 0]) p.line(hue(24, 0.36, 0.34), 0.012, [-0.36, k], [0.36, k + 0.01]);
          const points = Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.115 : 0.25, k * 0.628 - Math.PI / 2, 0, -0.07));
          p.poly(gold, points);
          for (let k = 0; k < 10; k += 2) p.ball(gold, ...points[k], 0.032);
          p.facet(lerpColor(gold, white, 0.5), points[0], points[1], [0, -0.07], points[9]);
          p.line(line, 0.05, [-0.3, 0.1], [0.3, -0.2]);
          p.line(white, 0.026, [-0.3, 0.1], [0.3, -0.2]);
          p.ball(white, 0.31, -0.205, 0.045);
        }, own[1] * 0.2 - 0.1, false, 0.014);
        else if (here) pen.at(x, y, size, (p) => sheriff(p, star, from(STEPS, Math.floor(own[2] * 4)), { gaze: story === 2 ? 1 : own[3] < 0.5 ? -1 : 1, shut: own[4] < 0.2 }), 0, story !== 2 && own[3] < 0.5, 0.014);
        else pen.at(x, y + 0.3, 0.9, (p) => sheriffHat(p, star.hat, star.hatColor, star.hatBand), 0.1);
      }
    }
    ctx.restore();
  },
};
