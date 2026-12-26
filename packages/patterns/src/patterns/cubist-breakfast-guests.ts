import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'facetSize', label: 'Facet Size', min: 0.8, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'guestCount', label: 'Guest Count', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tableShare', label: 'Table Share', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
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
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];// ── Forms made of a few flat planes ─────────

interface Planes {
  /** Lit, middle and dark plane of the skin */
  skin: readonly [string, string, string];
  hair: string;
  coat: readonly [string, string, string];
  hat: string;
  line: string;
  white: string;
  eye: string;
}
const THICK = 0.05;

/** An eye seen from the front, wherever it is */
function eye(pen: Pen, x: number, y: number, size: number, { line, white, eye: iris }: Planes, turn = 0, shut = false) {
  pen.at(x, y, size, (p) => {
    if (shut) {
      p.curve(line, 0.24, [[-1, 0], [0, 0.42], [1, 0]]);
      return;
    }
    const lid = (c: Ctx) => {
      c.moveTo(-1.1, 0.05);
      c.quadraticCurveTo(0, -1.15, 1.1, 0);
      c.quadraticCurveTo(0, 0.95, -1.1, 0.05);
    };
    p.form(white, lid, 0);
    p.disc(iris, 0.02, -0.06, 0.46);
    p.disc(line, 0.02, -0.06, 0.22);
    p.stroke(line, 0.2, lid);
  }, turn);
}

/** Heads with a radius of about one, the chin at y = 1 */
function cubistHead(pen: Pen, kind: number, tones: Planes, shut: boolean) {
  const { skin: [lit, mid, dark], hair, hat, line } = tones;
  if (kind === 0) {
    // A front and a profile to the left
    pen.facet(hair, [-0.4, -1.12], [0.5, -1.05], [1, -0.4], [0.94, 0.5], [0.4, 0.62], [0.2, -0.5]);
    pen.facet(mid, [-0.1, -1], [0.56, -0.74], [0.72, 0.1], [0.38, 0.8], [-0.1, 1], [0, 0]);
    pen.facet(dark, [0.72, 0.1], [0.38, 0.8], [-0.1, 1], [0.14, 0.3]);
    const profile: Dot[] = [[0, -1.02], [-0.6, -0.76], [-0.64, -0.3], [-0.98, 0.18], [-0.64, 0.26], [-0.72, 0.48], [-0.52, 0.58], [-0.5, 0.88], [-0.1, 1], [0.14, 0.3], [-0.02, -0.2]];
    pen.facet(lit, ...profile);
    pen.line(line, THICK * 1.5, ...profile.slice(1, 9));
    pen.line(line, THICK, [-0.02, -0.2], [0.14, 0.3], [-0.1, 0.36]);
    pen.facet(hair, [-0.72, -0.62], [-0.3, -1.16], [0.6, -1.04], [0.62, -0.6], [0, -0.72]);
    eye(pen, -0.36, -0.22, 0.25, tones, 0, shut);
    eye(pen, 0.36, -0.18, 0.3, tones, 0.1, shut);
    pen.facet(hat, [-0.58, 0.5], [-0.05, 0.62], [-0.45, 0.72]);
  } else if (kind === 1) {
    // Sun and moon
    pen.disc(mid, 0, 0, 0.92, 0.98);
    pen.form(lit, (c) => {
      c.ellipse(0, 0, 0.92, 0.98, 0, Math.PI * 0.5, Math.PI * 1.5);
      c.quadraticCurveTo(0.3, -0.5, 0.06, -0.12);
      c.lineTo(0.42, 0.28);
      c.lineTo(0.1, 0.34);
      c.quadraticCurveTo(0.3, 0.66, 0, 0.98);
    }, 0);
    pen.facet(dark, [0.42, 0.28], [0.9, 0.2], [0.62, 0.74], [0.16, 0.92], [0.2, 0.5]);
    pen.stroke(line, THICK * 1.4, (c) => {
      c.moveTo(0, -0.98);
      c.quadraticCurveTo(0.3, -0.5, 0.06, -0.12);
      c.lineTo(0.42, 0.28);
      c.lineTo(0.1, 0.34);
    });
    pen.form(hair, (c) => {
      c.arc(0, -0.02, 1.04, Math.PI * 1.02, Math.PI * 1.98);
      c.lineTo(0.3, -0.52);
      c.lineTo(-0.2, -0.66);
      c.closePath();
    }, 0);
    eye(pen, -0.42, -0.14, 0.29, tones, -0.1, shut);
    eye(pen, 0.52, -0.16, 0.24, tones, 0.16, shut);
    pen.facet(hat, [-0.36, 0.56], [0.02, 0.48], [0.4, 0.58], [0, 0.72]);
    pen.line(line, THICK, [-0.34, 0.57], [0.38, 0.59]);
  } else if (kind === 2) {
    // Long face with both eyes on one side
    pen.facet(hair, [-0.5, -1.2], [0.66, -1.1], [0.86, 0.72], [0.5, 0.94], [-0.68, 0.7], [-0.78, -0.4]);
    pen.facet(mid, [-0.44, -0.86], [0.5, -0.86], [0.56, 0.4], [0.16, 1.06], [-0.3, 0.88], [-0.54, 0.2]);
    pen.facet(lit, [-0.1, -0.86], [0.5, -0.86], [0.56, 0.4], [0.16, 1.06], [0.04, 0.4]);
    pen.facet(dark, [-0.08, -0.5], [0.06, 0.34], [-0.36, 0.34]);
    pen.line(line, THICK * 1.5, [-0.08, -0.5], [-0.36, 0.34], [0.06, 0.34]);
    eye(pen, 0.26, -0.42, 0.23, tones, 0, shut);
    eye(pen, 0.32, -0.02, 0.23, tones, 0, shut);
    pen.facet(hat, [-0.18, 0.62], [0.16, 0.54], [0.36, 0.62], [0.1, 0.76]);
    pen.line(line, THICK, [0.5, -0.86], [0.56, 0.4], [0.16, 1.06], [-0.3, 0.88]);
  } else if (kind === 3) {
    // Two profiles that do not talk to each other
    const left: Dot[] = [[0, -0.92], [-0.5, -0.8], [-0.58, -0.3], [-0.98, 0.14], [-0.6, 0.24], [-0.7, 0.44], [-0.48, 0.62], [-0.4, 0.94], [0, 0.96]];
    pen.facet(lit, ...left);
    pen.facet(dark, ...left.map(([x, y]): Dot => [-x, y]));
    for (const s of [-1, 1]) pen.line(line, THICK * 1.3, ...left.slice(1, 8).map(([x, y]): Dot => [x * s, y]));
    pen.facet(mid, [0, -0.92], [0.26, -0.1], [0, 0.96], [-0.2, 0.1]);
    pen.facet(hair, [-0.62, -0.62], [-0.44, -1.08], [0.44, -1.08], [0.62, -0.62], [0, -0.74]);
    eye(pen, -0.36, -0.24, 0.23, tones, 0, shut);
    eye(pen, 0.38, -0.24, 0.23, tones, 0, false);
    pen.facet(hat, [-0.6, 0.45], [-0.18, 0.5], [-0.48, 0.62]);
    pen.facet(hat, [0.6, 0.45], [0.18, 0.5], [0.48, 0.62]);
  } else {
    // A square lady with a crooked nose
    pen.facet(hair, [-0.9, -0.9], [0.5, -1.16], [1.02, -0.3], [0.84, 0.86], [-0.92, 0.84]);
    pen.facet(lit, [-0.6, -0.7], [0.1, -0.84], [0.1, 0.1], [-0.12, 0.94], [-0.54, 0.6]);
    pen.facet(mid, [0.1, -0.84], [0.66, -0.6], [0.6, 0.5], [0.14, 0.98], [-0.12, 0.94], [0.1, 0.1]);
    pen.facet(dark, [0.1, -0.36], [0.4, 0.3], [0, 0.32]);
    pen.line(line, THICK * 1.4, [0.1, -0.84], [0.1, -0.36], [0.4, 0.3], [0, 0.32]);
    eye(pen, -0.26, -0.26, 0.27, tones, 0.12, shut);
    eye(pen, 0.43, -0.2, 0.2, tones, -0.2, shut);
    pen.facet(hat, [-0.24, 0.58], [0.08, 0.5], [0.4, 0.62], [0.1, 0.76]);
    for (const s of [-0.72, 0.8]) pen.facet(hat, [s, 0.34], [s + 0.13, 0.52], [s, 0.7], [s - 0.13, 0.52]);
  }
}

function hatOn(pen: Pen, kind: number, { hat, line, coat }: Planes) {
  if (kind === 0) {
    pen.facet(hat, [-1.1, -0.78], [1.06, -0.92], [1.1, -0.72], [-1.06, -0.56]);
    pen.facet(hat, [-0.6, -0.8], [-0.5, -1.6], [0.1, -1.66], [0.1, -0.84]);
    pen.facet(coat[2], [0.1, -0.84], [0.1, -1.66], [0.62, -1.58], [0.62, -0.88]);
    pen.line(line, 0.08, [-1.06, -0.56], [1.1, -0.72]);
  } else if (kind === 1) {
    pen.form(hat, (c) => c.ellipse(-0.1, -1, 0.92, 0.34, -0.12, 0, TAU), 0);
    pen.facet(coat[2], [-0.1, -1.34], [0.8, -1.14], [0.7, -0.84], [-0.1, -0.7]);
    pen.line(line, 0.1, [-0.1, -1.3], [-0.04, -1.5]);
  }
}

/** Four square fingers and a thumb; the wrist is at (0, 0), the fingers go up */
function cubistHand(pen: Pen, [lit, mid, dark]: Planes['skin'], line: string) {
  pen.facet(mid, [-0.09, 0.02], [0.08, 0.02], [0.11, -0.14], [-0.12, -0.14]);
  for (const [i, h] of [0.27, 0.32, 0.31, 0.25].entries()) pen.facet(i % 2 ? mid : lit, [-0.12 + i * 0.058, -0.13], [-0.068 + i * 0.058, -0.13], [-0.066 + i * 0.062, -h], [-0.122 + i * 0.062, -h]);
  for (const i of [1, 2, 3]) pen.line(line, 0.012, [-0.122 + i * 0.058, -0.13], [-0.126 + i * 0.062, -0.24]);
  pen.facet(dark, [0.08, 0], [0.19, -0.13], [0.15, -0.19], [0.06, -0.12]);
}

/** A thick arm of two planes */
function arm(pen: Pen, points: readonly [Dot, Dot, Dot], [a, b]: readonly string[], line: string) {
  for (const [i, tone] of [a, b].entries()) {
    const [p, q] = [points[i], points[i + 1]];
    const at = Math.atan2(q[1] - p[1], q[0] - p[0]) + Math.PI / 2;
    const [w0, w1] = i ? [0.095, 0.075] : [0.115, 0.1];
    pen.facet(tone, polar(w0, at, ...p), polar(w1, at, ...q), polar(-w1, at, ...q), polar(-w0, at, ...p));
    pen.line(line, 0.018, polar(-w0, at, ...p), polar(-w1, at, ...q));
  }
}

interface Table {
  tones: readonly string[];
  line: string;
  white: string;
  cream: string;
  bread: readonly [string, string, string];
  egg: string;
  fish: readonly [string, string];
  steel: string;
}

/** Things to eat, standing on y = 0; the plan and the side at the same time */
function food(pen: Pen, kind: number, { tones, line, white, cream, bread, egg, fish, steel }: Table, planes: Planes) {
  const [a, b, c] = tones;
  if (kind === 0) {
    // The pot with two noses
    for (const s of [-1, 1]) {
      pen.facet(s < 0 ? a : c, [s * 0.14, -0.08], [s * 0.36, -0.34], [s * 0.31, -0.4], [s * 0.13, -0.24]);
      pen.line(line, 0.018, [s * 0.14, -0.08], [s * 0.36, -0.34]);
    }
    pen.facet(b, [-0.12, -0.42], [0, -0.42], [0.03, 0], [-0.2, 0]);
    pen.facet(a, [0, -0.42], [0.12, -0.42], [0.2, 0], [0.03, 0]);
    pen.facet(white, [-0.08, -0.36], [-0.03, -0.36], [-0.07, -0.08], [-0.14, -0.08]);
    pen.facet(c, [-0.15, -0.42], [0.15, -0.42], [0.02, -0.53]);
    pen.disc(line, 0.02, -0.55, 0.03);
    pen.line(line, 0.022, [-0.2, 0], [0.2, 0]);
    eye(pen, -0.01, -0.24, 0.06, planes);
  } else if (kind === 1) {
    // The egg is a triangle and proud of it
    pen.facet(egg, [0, -0.42], [0.15, -0.13], [0.02, -0.13]);
    pen.facet(white, [0, -0.42], [0.02, -0.13], [-0.15, -0.13]);
    pen.line(line, 0.02, [-0.15, -0.13], [0, -0.42], [0.15, -0.13]);
    pen.facet(a, [-0.15, -0.14], [0.15, -0.14], [0.05, -0.03], [-0.05, -0.03]);
    pen.facet(b, [-0.1, 0], [-0.04, -0.05], [0.04, -0.05], [0.1, 0]);
    for (const s of [-1, 1]) pen.disc(line, s * 0.036, -0.22, 0.012);
    pen.arc(line, 0.012, 0, -0.2, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
  } else if (kind === 2) {
    // Bread, with the slices from above
    pen.facet(bread[1], [-0.28, 0], [-0.3, -0.16], [-0.2, -0.26], [0.02, -0.27], [0.06, 0]);
    pen.facet(bread[2], [0.06, 0], [0.02, -0.27], [0.12, -0.27], [0.18, -0.16], [0.17, 0]);
    pen.facet(cream, [0.085, -0.03], [0.06, -0.22], [0.12, -0.22], [0.15, -0.14], [0.145, -0.03]);
    for (const x of [-0.22, -0.13, -0.04]) pen.line(bread[2], 0.024, [x, -0.05], [x + 0.02, -0.22]);
    pen.facet(bread[0], [0.21, 0.04], [0.19, -0.1], [0.36, -0.13], [0.39, 0.02]);
    pen.facet(cream, [0.235, 0.012], [0.222, -0.075], [0.34, -0.095], [0.36, 0]);
  } else if (kind === 3) {
    // A fish on a plate that shows its top
    pen.disc(white, 0, -0.1, 0.34, 0.15);
    pen.stroke(a, 0.02, (k) => k.ellipse(0, -0.1, 0.29, 0.115, 0, 0, TAU));
    pen.facet(fish[0], [-0.24, -0.1], [-0.08, -0.21], [0.12, -0.12]);
    pen.facet(fish[1], [-0.24, -0.1], [-0.06, 0], [0.12, -0.12]);
    pen.facet(fish[0], [0.1, -0.12], [0.26, -0.22], [0.22, -0.02]);
    pen.line(line, 0.016, [-0.08, -0.2], [-0.04, -0.01]);
    pen.disc(line, -0.14, -0.12, 0.02);
  } else if (kind === 4) {
    // A cup: the mouth from above, the wall from the side
    pen.facet(white, [-0.17, -0.2], [0, -0.17], [0.01, 0], [-0.1, 0]);
    pen.facet(a, [0, -0.17], [0.17, -0.2], [0.1, 0], [0.01, 0]);
    pen.arc(line, 0.024, 0.18, -0.12, 0.055, -1.4, 1.7);
    pen.disc(white, 0, -0.22, 0.175, 0.1);
    pen.disc(bread[2], 0, -0.215, 0.13, 0.07);
    pen.stroke(line, 0.014, (k) => k.ellipse(0, -0.22, 0.175, 0.1, 0, 0, TAU));
  } else {
    // Fruit and a knife
    pen.disc(planes.hat, -0.12, -0.12, 0.125);
    pen.form(deep(pen.look, planes.hat, 0.25), (k) => {
      k.arc(-0.12, -0.12, 0.125, -0.9, 2);
      k.closePath();
    }, 0);
    pen.facet(b, [0.02, 0], [0.04, -0.15], [0.16, -0.31], [0.21, -0.12], [0.18, 0]);
    pen.facet(a, [0.11, 0], [0.16, -0.31], [0.21, -0.12], [0.18, 0]);
    pen.line(line, 0.018, [0.16, -0.31], [0.19, -0.37]);
    pen.facet(steel, [0.26, 0.02], [0.3, -0.2], [0.34, -0.19], [0.31, 0.02]);
    pen.line(line, 0.03, [0.285, 0.02], [0.27, 0.1]);
  }
}

/** Three heads on one neck, each looks another way */
function threeCats(pen: Pen, [lit, mid, dark]: readonly [string, string, string], tones: Planes) {
  const { line, white, hat } = tones;
  pen.facet(mid, [-0.24, 0.06], [-0.18, -0.36], [0.02, -0.42], [0.04, 0.06]);
  pen.facet(dark, [0.04, 0.06], [0.02, -0.42], [0.2, -0.36], [0.27, 0.06]);
  pen.facet(white, [-0.06, -0.28], [0.08, -0.28], [0.03, 0.02], [-0.02, 0.02]);
  for (const s of [-1, 1]) {
    const tone = s < 0 ? lit : dark;
    pen.facet(tone, [s * 0.06, -0.72], [s * 0.2, -0.86], [s * 0.26, -0.66], [s * 0.4, -0.5], [s * 0.36, -0.42], [s * 0.22, -0.36], [s * 0.04, -0.36]);
    pen.line(line, 0.018, [s * 0.2, -0.86], [s * 0.26, -0.66], [s * 0.4, -0.5], [s * 0.36, -0.42], [s * 0.22, -0.36]);
    eye(pen, s * 0.24, -0.56, 0.05, tones);
    pen.facet(hat, [s * 0.4, -0.5], [s * 0.36, -0.52], [s * 0.37, -0.45]);
  }
  const front: Dot[] = [[-0.17, -0.94], [-0.07, -0.8], [0.07, -0.8], [0.17, -0.94], [0.18, -0.6], [0.09, -0.42], [-0.09, -0.42], [-0.18, -0.6]];
  pen.facet(mid, ...front);
  pen.facet(lit, [-0.17, -0.94], [-0.07, -0.8], [0, -0.8], [0, -0.42], [-0.09, -0.42], [-0.18, -0.6]);
  pen.stroke(line, 0.02, (c) => {
    for (const p of front) c.lineTo(...p);
    c.closePath();
  });
  for (const s of [-1, 1]) {
    eye(pen, s * 0.085, -0.66, 0.056, tones, s * -0.2);
    pen.line(line, 0.01, [s * 0.05, -0.52], [s * 0.2, -0.55]);
    pen.line(line, 0.01, [s * 0.05, -0.5], [s * 0.2, -0.49]);
  }
  pen.facet(hat, [-0.03, -0.56], [0.03, -0.56], [0, -0.52]);
  pen.curve(line, 0.013, [[-0.05, -0.49], [-0.02, -0.47], [0, -0.51], [0.02, -0.47], [0.05, -0.49]]);
}

// scheme-mode: semantic — bg tints the room, foregrounds in calm tones for coats, faces and food
export const cubistBreakfastGuests: PatternGenerator = {
  name: 'cubist-breakfast-guests',
  displayName: 'Cubist Breakfast Guests',
  description:
    'Breakfast seen from all sides at the same time: the coffee pot has two noses, a guest butters their own elbow, the egg is a triangle and proud of it, and the cat has three profiles and wants milk with each.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const facetSize = getParam(options, paramDefs, 'facetSize');
    const guestCount = getParam(options, paramDefs, 'guestCount');
    const tableShare = getParam(options, paramDefs, 'tableShare');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { by, hue, line, white, cream } = paintOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 86);
    const [slideX, slideY, firstStory, firstTone, firstFood] = rolls(forkRand(rand), 5);
    const at = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.02, 1.44];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6 + 0.32];

    /** Everything is a little grey, as on an old canvas */
    const calm = (h: number, level: number, mono = level) => lerpColor(hue(h, level, mono), hue(36, level * 0.9 + 0.05, mono), single ? 0 : 0.32);
    const walls = night ? [calm(215, 0.22, 0.12), calm(30, 0.26, 0.18), calm(160, 0.24, 0.15), calm(240, 0.16, 0.09)] : [calm(36, 0.86, 0.96), calm(200, 0.76, 0.86), calm(24, 0.76, 0.9), calm(150, 0.76, 0.82)];
    const coatHues = [205, 12, 155, 42, 270, 20];
    const skins: readonly Planes['skin'][] = [[calm(34, 0.84, 1), calm(22, 0.66, 0.78), calm(14, 0.5, 0.56)], [calm(28, 0.66, 0.86), calm(18, 0.5, 0.64), calm(12, 0.36, 0.42)], [calm(48, 0.86, 1), calm(200, 0.66, 0.74), calm(210, 0.46, 0.5)], [calm(24, 0.5, 0.74), calm(16, 0.36, 0.5), calm(10, 0.26, 0.32)]];
    const planesFor = (key: number, build: number): Planes => {
      const h = from(coatHues, key);
      return { skin: from(skins, key * 3 + build), hair: from([line, calm(20, 0.3, 0.2), calm(38, 0.6, 0.4), calm(220, 0.24, 0.12)], key + build), coat: [calm(h, 0.62, 0.66), calm(h, 0.44, 0.44), calm(h, 0.28, 0.26)], hat: from([calm(6, 0.5, 0.36), calm(42, 0.7, 0.6), calm(170, 0.42, 0.3)], key * 2 + build), line: ink, white, eye: calm(from([205, 150, 28], key), 0.44, 0.4) };
    };
    const things: Table = { tones: [calm(205, 0.62, 0.7), calm(200, 0.42, 0.46), calm(215, 0.28, 0.24)], line: ink, white, cream, bread: [calm(32, 0.7, 0.86), calm(28, 0.54, 0.6), calm(20, 0.36, 0.34)], egg: calm(42, 0.76, 0.84), fish: [calm(195, 0.66, 0.74), calm(200, 0.44, 0.44)], steel: by(0.8) };
    const cloth = night ? [calm(30, 0.5, 0.4), calm(36, 0.62, 0.5), calm(24, 0.38, 0.3)] : [white, calm(38, 0.84, 0.96), calm(205, 0.8, 0.84)];
    const band = 0.44 * tableShare;

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.2; row++) {
      // y is the far edge of the table
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const first = Math.floor((-halfX - shift) / across) - 1;
      const last = Math.ceil((halfX - shift) / across) + 1;
      // ── The room in large planes ─────────
      const wide = 0.68 * facetSize;
      const top = y - down + band + 0.04;
      pen.flat(walls[0], -halfX - 0.1, top, halfX * 2 + 0.2, down);
      for (let i = Math.floor((-halfX - shift) / wide) - 2; i * wide + shift < halfX + wide; i++) {
        const x = i * wide + shift;
        const [r1, r2] = rolls(at(row, i, 7), 2);
        const mid = y - down * (0.4 + r1 * 0.3);
        pen.facet(from(walls, i + row), [x, top], [x + wide, top], [x + wide * (0.4 + r2 * 0.5), mid]);
        pen.facet(from(walls, i * 3 + row + 2), [x + wide * (0.4 + r2 * 0.5), mid], [x + wide * 1.5, y], [x - wide * 0.2, y]);
        if (wrap(i, 2)) pen.line(withAlpha(ink, 0.7), 0.018, [x + wide, top], [x + wide * (0.4 + r2 * 0.5), mid]);
      }

      // ── The guests ─────────
      for (let col = first; col <= last; col++) {
        const x = col * across + shift;
        const own = rolls(at(row, col), 6);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
        const tones = planesFor(col + row * 2 + Math.floor(firstTone * 6), Math.floor(own[0] * 4));
        const { skin, coat } = tones;
        const flip = own[1] < 0.5;
        if (story === 3) {
          pen.at(x, y + 0.02, 1, (p) => threeCats(p, [calm(30, 0.72, 0.8), calm(26, 0.52, 0.56), calm(18, 0.32, 0.3)], tones));
          continue;
        }
        if (own[2] >= guestCount) {
          // An empty chair
          pen.at(x, y, 1, (p) => {
            p.facet(coat[1], [-0.24, -0.62], [0.02, -0.66], [0.02, 0], [-0.24, 0]);
            p.facet(coat[2], [0.02, -0.66], [0.26, -0.6], [0.25, 0], [0.02, 0]);
            for (const s of [-0.12, 0.1]) p.facet(walls[1], [s - 0.05, -0.5], [s + 0.05, -0.51], [s + 0.05, -0.12], [s - 0.05, -0.12]);
            p.line(ink, 0.022, [-0.24, 0], [-0.24, -0.62], [0.02, -0.66], [0.26, -0.6]);
          });
          continue;
        }
        pen.at(x, y, 1, (p) => {
          // Back of the chair, coat, neck
          p.facet(calm(24, 0.34, 0.3), [-0.36, 0], [-0.33, -0.42], [0.34, -0.44], [0.36, 0]);
          p.facet(coat[1], [-0.09, -0.42], [-0.31, -0.3], [-0.36, 0.04], [0.02, 0.04], [0.05, -0.34]);
          p.facet(coat[0], [0.1, -0.42], [0.32, -0.31], [0.35, 0.04], [0.02, 0.04], [0.05, -0.34]);
          p.facet(coat[2], [-0.31, -0.3], [-0.36, 0.04], [-0.2, 0.04], [-0.16, -0.37]);
          if (own[3] < 0.4) for (const k of [0, 1, 2]) p.line(coat[2], 0.03, [0.06, -0.24 + k * 0.1], [0.33, -0.26 + k * 0.11]);
          else if (own[3] < 0.7) for (let i = 0; i < 6; i++) p.facet(coat[2], [0.08 + (i % 3) * 0.08, -0.22 + Math.floor(i / 3) * 0.13], [0.12 + (i % 3) * 0.08, -0.17 + Math.floor(i / 3) * 0.13], [0.08 + (i % 3) * 0.08, -0.12 + Math.floor(i / 3) * 0.13], [0.04 + (i % 3) * 0.08, -0.17 + Math.floor(i / 3) * 0.13]);
          p.line(ink, 0.022, [-0.36, 0.04], [-0.31, -0.3], [-0.09, -0.42]);
          p.facet(skin[2], [-0.08, -0.52], [0.09, -0.52], [0.1, -0.41], [0.03, -0.33], [-0.09, -0.4]);
          p.facet(white, [-0.09, -0.42], [0.03, -0.33], [-0.1, -0.29]);
          p.facet(white, [0.1, -0.42], [0.03, -0.33], [0.15, -0.3]);
          p.at(0, -0.72, 0.268, (h) => {
            cubistHead(h, Math.floor(own[4] * 5), tones, own[5] < 0.16);
            hatOn(h, Math.floor(own[5] * 4), tones);
          }, own[3] * 0.16 - 0.08);

          if (story === 0 || story === 5) {
            // Butters the elbow
            arm(p, [[-0.25, -0.22], [-0.42, -0.02], [-0.16, -0.02]], [coat[1], coat[2]], ink);
            p.at(-0.14, 0.02, 0.86, (h) => cubistHand(h, skin, ink), 1.3);
            arm(p, [[0.22, -0.26], [0.36, -0.12], [0.37, -0.42]], [skin[0], skin[1]], ink);
            const butter: Dot[] = [[0.23, -0.1], [0.34, -0.16], [0.49, -0.26], [0.54, -0.08], [0.45, 0.01], [0.28, 0]];
            p.facet(lerpColor(calm(50, 0.9, 1), white, 0.35), ...butter);
            p.facet(calm(44, 0.74, 0.9), [0.49, -0.26], [0.54, -0.08], [0.45, 0.01], [0.42, -0.1]);
            p.line(ink, 0.016, ...butter.slice(2));
            p.at(0.37, -0.44, 0.86, (h) => cubistHand(h, skin, ink), 0.1);
            p.facet(things.steel, [-0.04, -0.09], [0.27, -0.13], [0.31, -0.04], [0, -0.02]);
            p.line(ink, 0.034, [-0.14, -0.04], [-0.03, -0.05]);
          } else if (story === 1 || story === 4) {
            // A cup on its way
            arm(p, [[-0.25, -0.22], [-0.42, -0.02], [-0.24, -0.2]], [coat[1], coat[2]], ink);
            p.at(-0.26, -0.27, 0.92, (c) => food(c, 4, things, tones), 0.14);
            p.at(-0.3, -0.18, 0.8, (h) => cubistHand(h, skin, ink), 0.7);
            arm(p, [[0.26, -0.22], [0.42, 0], [0.22, 0.03]], [coat[0], coat[1]], ink);
            p.at(0.2, 0.05, 0.86, (h) => cubistHand(h, skin, ink), -1.2);
          } else if (story === 2) {
            // Reads the paper from three sides
            for (const [i, [a, b]] of ([[-0.36, -0.02], [0, 0.36]] as const).entries()) {
              p.facet(i ? cream : white, [a, -0.27 - i * 0.03], [b, -0.24], [b, 0.08], [a, 0.05 + i * 0.03]);
              for (const k of [0, 1, 2]) p.line(by(0.42), 0.018, [a + 0.05, -0.2 + k * 0.08], [b - 0.05, -0.19 + k * 0.08]);
            }
            p.facet(coat[0], [-0.3, -0.18], [-0.2, -0.18], [-0.22, -0.06], [-0.31, -0.07]);
            for (const s of [-1, 1]) p.at(s * 0.37, 0.02, 0.76, (h) => cubistHand(h, skin, ink), s * -0.4, s > 0);
          } else {
            // Knife and fork stand ready
            for (const s of [-1, 1]) {
              arm(p, [[s * 0.26, -0.22], [s * 0.44, 0], [s * 0.3, -0.03]], s < 0 ? [coat[1], coat[2]] : [coat[0], coat[1]], ink);
              if (s < 0) {
                p.line(things.steel, 0.026, [-0.27, 0.03], [-0.27, -0.27]);
                for (const k of [-0.035, 0, 0.035]) p.line(things.steel, 0.016, [-0.27 + k, -0.27], [-0.27 + k, -0.38]);
                p.line(things.steel, 0.02, [-0.305, -0.27], [-0.235, -0.27]);
              } else p.facet(things.steel, [0.25, 0.03], [0.24, -0.38], [0.3, -0.32], [0.29, 0.03]);
              p.at(s * 0.27, 0.05, 0.76, (h) => cubistHand(h, skin, ink), 0, s > 0);
            }
          }
        }, 0, flip);
      }

      // ── The table in planes, its plan turned up to us ─────────
      pen.flat(cloth[1], -halfX - 0.1, y, halfX * 2 + 0.2, band);
      for (let i = Math.floor((-halfX - shift) / wide) - 1; i * wide + shift < halfX + wide; i++) {
        const x = i * wide + shift;
        pen.facet(from(cloth, i), [x, y], [x + wide, y], [x + wide * 0.7, y + band], [x - wide * 0.1, y + band]);
        if (wrap(i, 3) === 0) for (let k = 0; k < 8; k++) if ((k + Math.floor(k / 4)) % 2) pen.facet(calm(8, 0.56, 0.6), ...([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([a, b]): Dot => [x + ((k % 4) + a) * wide * 0.2 - (Math.floor(k / 4) + b) * 0.03, y + (Math.floor(k / 4) + b + 0.6) * band * 0.26]));
      }
      pen.line(ink, 0.024, [-halfX - 0.1, y], [halfX + 0.1, y]);
      pen.flat(calm(24, 0.36, 0.3), -halfX - 0.1, y + band, halfX * 2 + 0.2, 0.05);
      for (let col = first; col <= last; col++) {
        const x = col * across + shift;
        const story = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
        const key = col * 2 + row * 5 + Math.floor(firstFood * 6);
        const tones = planesFor(col + row, 1);
        if (story === 3) for (const s of [-1, 0, 1]) {
          // Milk for each
          pen.disc(white, x + s * 0.3, y + band * 0.44, 0.13, 0.06);
          pen.stroke(ink, 0.014, (c) => c.ellipse(x + s * 0.3, y + band * 0.44, 0.13, 0.06, 0, 0, TAU));
          pen.disc(calm(205, 0.86, 0.9), x + s * 0.3, y + band * 0.44, 0.09, 0.036);
        }
        else pen.at(x + (story === 0 ? 0.04 : -0.04), y + band * 0.72, 0.94, (p) => food(p, wrap(key, 5) === 4 ? 5 : wrap(key, 5), things, tones));
        pen.at(x + across / 2, y + band * 0.8, 0.9, (p) => food(p, story === 1 ? 0 : from([4, 1, 5, 2], key), things, tones));
      }
    }
    ctx.restore();
  },
};
