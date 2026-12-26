import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'choir', label: 'Choir', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'morning', label: 'Morning', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

// ── Birds ─────────

interface Bird {
  body: string;
  belly: string;
  cap: string;
  wing: string;
  /** Length of the bill, 1 is that of a sparrow */
  bill: number;
  tail: number;
  crest: 0 | 1 | 2;
  size: number;
  /** 0 plain, 1 a bar on the wing, 2 spots on the breast, 3 a white cheek, 4 a stripe through the eye */
  mark: number;
}
interface Wood {
  look: Look;
  line: string;
  white: string;
  bill: string;
  bark: string;
}

/** Sings with its head up. Stands on y = 0, about one unit high, looks to the right. */
function singer(pen: Pen, { look, line, white, bill }: Wood, bird: Bird, wide: number) {
  const { body, belly, cap, wing, tail, crest, mark } = bird;
  const long = 0.2 * bird.bill;
  for (const x of [-0.03, 0.09]) pen.line(bill, 0.036, [x, -0.2], [x + 0.01, -0.02]);
  pen.poly(wing, [[-0.26, -0.34], [-0.36 - tail * 0.3, -0.12 + tail * 0.06], [-0.26 - tail * 0.3, -0.02 + tail * 0.06], [-0.1, -0.22]]);
  if (crest === 1) pen.poly(cap, [[-0.04, -0.94], [-0.2, -1.16], [0.02, -1.06], [0.02, -1.24], [0.14, -1.02]]);
  if (crest === 2) for (const [x, y] of [[-0.3, -1.08], [-0.2, -1.22], [-0.04, -1.28]]) pen.limb(cap, [[0.02, -0.86], [x, y]], [0.04, 0.03]);
  // The open bill comes from behind the cheek
  pen.at(0.22, -0.8, 1, (p) => {
    const gap = 0.24 + wide * 0.2;
    p.facet(look.single ? line : near(look, 0, 0.42), [0, -0.04], [long * 0.8, -0.05 - gap * 0.4], [long * 0.8, gap * 0.4], [0, 0.07]);
    p.poly(bill, [[-0.02, -0.1], [Math.cos(-gap - 0.1) * long * 1.25, Math.sin(-gap - 0.1) * long * 1.25 - 0.03], [0, 0]]);
    p.poly(bill, [[-0.02, 0.1], [Math.cos(gap) * long * 1.05, Math.sin(gap) * long * 1.05 + 0.03], [0, 0.02]]);
  }, -0.35);
  const shape: Dot[] = [[0.06, -1], [0.27, -0.86], [0.27, -0.66], [0.33, -0.44], [0.24, -0.2], [0, -0.12], [-0.22, -0.22], [-0.3, -0.42], [-0.18, -0.68], [-0.14, -0.88]];
  const trace = (c: Ctx) => traceSmooth(c, shape);
  pen.form(body, trace);
  pen.clip(trace, () => {
    pen.disc(belly, 0.22, -0.4, 0.2, 0.32, 0.1);
    pen.blob(cap, [[-0.3, -0.84], [-0.1, -1.2], [0.4, -1.1], [0.34, -0.86], [0.1, -0.84]], 0);
    if (mark === 2) for (const [x, y] of [[0.16, -0.56], [0.24, -0.46], [0.12, -0.42], [0.22, -0.32], [0.1, -0.28]]) pen.disc(line, x, y, 0.022, 0.03);
    if (mark === 3) pen.disc(white, 0.1, -0.74, 0.11, 0.08);
    if (mark === 4) pen.line(line, 0.05, [-0.12, -0.78], [0.3, -0.88]);
  });
  pen.blob(wing, [[-0.02, -0.6], [0.09, -0.46], [0, -0.28], [-0.2, -0.2], [-0.36, -0.22], [-0.2, -0.46]]);
  if (mark === 1) pen.limb(white, [[-0.16, -0.36], [0.04, -0.4]], [0.03, 0.03], 0);
  pen.line(lerpColor(wing, line, 0.4), 0.02, [-0.24, -0.25], [-0.02, -0.38]);
  const eye = distinct(mark === 3 ? white : mark === 4 ? line : cap, [look.ink, look.pale], 90);
  if (wide > 0.5) pen.arc(eye, 0.032, 0.1, -0.83, 0.045, Math.PI * 1.1, Math.PI * 1.9);
  else pen.disc(eye, 0.1, -0.85, 0.036, 0.042);
}

/** The large owl keeps the time. One unit high, from the front. */
function conductor(pen: Pen, { look, line, white, bill }: Wood, coat: string, soft: string, swing: number) {
  const dark = lerpColor(coat, line, 0.4);
  // One wing up with the baton, one to the side
  pen.limb(dark, [[0.22, -0.56], [0.44, -0.6], [0.56, -0.8]], [0.1, 0.1, 0.05]);
  pen.line(line, 0.05, [0.54, -0.76], [0.62 + swing * 0.1, -1.18]);
  pen.line(white, 0.028, [0.54, -0.76], [0.62 + swing * 0.1, -1.18]);
  pen.limb(dark, [[-0.22, -0.56], [-0.46, -0.52], [-0.62, -0.62]], [0.1, 0.1, 0.05]);
  for (const s of [-1, 1]) {
    pen.poly(coat, [[s * 0.06, -0.94], [s * 0.3, -1.12], [s * 0.32, -0.78]]);
    for (const k of [-1, 0, 1]) pen.disc(bill, s * 0.11 + k * 0.04, -0.01, 0.024, 0.04);
  }
  const body: Dot[] = [[0, -0.98], [0.28, -0.88], [0.34, -0.56], [0.34, -0.22], [0.16, -0.02], [-0.16, -0.02], [-0.34, -0.22], [-0.34, -0.56], [-0.28, -0.88]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(soft, 0, -0.26, 0.2, 0.3);
    for (let j = 0; j < 4; j++) for (let i = -1; i <= 1; i++) pen.arc(dark, 0.022, i * 0.11 + (j % 2) * 0.05, -0.44 + j * 0.11, 0.045, 0.2, Math.PI - 0.2);
  });
  for (const s of [-1, 1]) {
    pen.disc(soft, s * 0.13, -0.74, 0.15, 0.16);
    pen.disc(look.single ? white : near(look, 46, 0.7), s * 0.12, -0.74, 0.095);
    pen.disc(look.ink, s * 0.115, -0.74, 0.058);
    pen.disc(white, s * 0.115 - 0.02, -0.765, 0.018);
    // Tired lids: it is late for an owl
    pen.form(dark, (c) => {
      c.arc(s * 0.12, -0.74, 0.1, Math.PI, TAU);
      c.closePath();
    }, 0);
    pen.poly(line, [[0, -0.54], [s * 0.12, -0.59], [s * 0.12, -0.49]], 0.012);
  }
  pen.poly(bill, [[-0.045, -0.7], [0.045, -0.7], [0, -0.59]]);
}

/** Listens from the first row, unwisely */
function worm(pen: Pen, { look, line, white }: Wood) {
  const skin = look.single ? lerpColor(line, white, 0.7) : near(look, 350, 0.7);
  pen.limb(skin, [[-0.6, -0.08], [-0.3, -0.1], [-0.06, -0.2], [0, -0.5], [0.04, -0.72]], [0.08, 0.11, 0.12, 0.12, 0.13]);
  for (const y of [-0.24, -0.34, -0.44]) pen.line(lerpColor(skin, line, 0.3), 0.03, [-0.1, y], [0.1, y - 0.02]);
  for (const s of [-1, 1]) pen.disc(line, 0.05 + s * 0.055, -0.76, 0.025, 0.034);
  pen.arc(line, 0.024, 0.05, -0.7, 0.05, 0.3, Math.PI - 0.3);
  pen.at(0.05, -0.8, 0.12, (p) => drawHat(p, 'bobble', look.single ? line : near(look, 210, 0.42), true), 0, false, 0.14);
}

// scheme-mode: semantic — bg and warm tones for the early sky, greens and golds for leaves
export const treeCrownChoir: PatternGenerator = {
  name: 'tree-crown-choir',
  displayName: 'Tree Crown Choir',
  description:
    'Before sunrise the whole tree sings: a large owl keeps the time although it is late, a cuckoo has one note and gives it all, a woodpecker is the drum, and a worm listens from the first row, unwisely.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const choir = getParam(options, paramDefs, 'choir');
    const morning = getParam(options, paramDefs, 'morning');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 112);
    const [slideX, slideY, firstBird, firstLeaf, firstSun, firstNote] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.44, 1.06];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 215, 0.22), 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const bark = single ? by(0.24) : lerpColor(near(look, 24, 0.34), ink, 0.12);
    const wood: Wood = { look, line, white, bill: single ? by(0.9) : near(look, 38, 0.62), bark };
    // From the blue hour to the first gold
    const dusk = single ? [by(0.4), by(0.5), by(0.62)] : [near(look, 235, night ? 0.24 : 0.46), near(look, 255, night ? 0.34 : 0.58), near(look, 330, night ? 0.44 : 0.68)];
    const dawn = single ? [by(0.66), by(0.78), by(0.9)] : [near(look, 205, night ? 0.4 : 0.74), near(look, 24, night ? 0.56 : 0.82), near(look, 44, night ? 0.64 : 0.86)];
    const sky = dusk.map((tone, i) => lerpColor(lerpColor(tone, dawn[i], morning), bg, 0.08));
    const sun = single ? white : lerpColor(near(look, 16, 0.6), near(look, 42, 0.74), morning);
    const leaves = single ? [by(0.32), by(0.42), by(0.24)] : [near(look, 150, 0.32), near(look, 95, 0.36), near(look, 172, 0.3), near(look, 62, 0.5), near(look, 14, 0.42)];
    const gold = single ? white : near(look, 48, 0.72);

    const brown = single ? by(0.5) : near(look, 26, 0.46);
    const cream = lerpColor(pale, single ? pale : near(look, 36, 0.86), 0.35);
    const hue = (h: number, level: number, grey: number) => (single ? by(grey) : near(look, h, level));
    const grey = lerpColor(ink, pale, 0.6);
    const birds: readonly Bird[] = [
      { body: brown, belly: cream, cap: lerpColor(brown, line, 0.3), wing: lerpColor(brown, line, 0.36), bill: 1, tail: 0.6, crest: 0, size: 0.94, mark: 3 },
      { body: lerpColor(brown, grey, 0.4), belly: hue(14, 0.56, 0.8), cap: hue(14, 0.56, 0.8), wing: lerpColor(brown, line, 0.2), bill: 0.9, tail: 0.6, crest: 0, size: 0.95, mark: 0 },
      { body: hue(50, 0.7, 0.92), belly: hue(50, 0.76, 0.96), cap: hue(212, 0.46, 0.35), wing: hue(212, 0.5, 0.45), bill: 0.8, tail: 0.6, crest: 0, size: 0.86, mark: 3 },
      { body: lerpColor(ink, hue(230, 0.3, 0.2), 0.4), belly: lerpColor(ink, hue(230, 0.3, 0.2), 0.7), cap: ink, wing: ink, bill: 1.3, tail: 0.9, crest: 0, size: 1.08, mark: 0 },
      { body: cream, belly: white, cap: hue(4, 0.5, 0.45), wing: hue(48, 0.62, 0.7), bill: 1.1, tail: 0.6, crest: 0, size: 0.9, mark: 1 },
      { body: hue(18, 0.62, 0.72), belly: cream, cap: hue(18, 0.56, 0.6), wing: line, bill: 1.9, tail: 0.7, crest: 2, size: 1.02, mark: 1 },
      { body: lerpColor(grey, white, 0.3), belly: hue(350, 0.76, 0.85), cap: lerpColor(grey, white, 0.4), wing: grey, bill: 0.9, tail: 0.8, crest: 0, size: 1.08, mark: 0 },
      { body: hue(4, 0.48, 0.55), belly: hue(8, 0.6, 0.7), cap: hue(4, 0.44, 0.4), wing: hue(2, 0.36, 0.3), bill: 1, tail: 0.8, crest: 1, size: 1, mark: 0 },
      { body: hue(150, 0.5, 0.6), belly: hue(70, 0.7, 0.85), cap: hue(150, 0.42, 0.45), wing: hue(160, 0.36, 0.3), bill: 1, tail: 0.6, crest: 0, size: 0.9, mark: 4 },
      { body: brown, belly: cream, cap: brown, wing: lerpColor(brown, line, 0.3), bill: 1.1, tail: 0.7, crest: 0, size: 1.02, mark: 2 },
      { body: hue(200, 0.62, 0.75), belly: hue(24, 0.66, 0.88), cap: hue(210, 0.42, 0.4), wing: hue(208, 0.4, 0.35), bill: 1.8, tail: 0.3, crest: 1, size: 0.92, mark: 3 },
      { body: hue(300, 0.46, 0.5), belly: hue(310, 0.7, 0.8), cap: hue(290, 0.36, 0.3), wing: hue(290, 0.34, 0.28), bill: 1, tail: 0.9, crest: 0, size: 0.98, mark: 1 },
      { body: white, belly: white, cap: ink, wing: lerpColor(ink, pale, 0.12), bill: 1.2, tail: 1.2, crest: 0, size: 1.05, mark: 1 },
    ];
    const notes = single ? [white, by(0.7), by(0.92)] : [near(look, 46, 0.78), near(look, 350, 0.72), near(look, 190, 0.74), white];

    // Sky in three flat steps
    pen.flat(sky[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - down < halfY; row++) for (const [k, dy, h] of [[1, 0.3, 0.7], [2, 0.6, 0.34]] as const) {
      const y = row * down + offY + dy - 0.5;
      pen.form(sky[k], (c) => {
        const a = Math.floor((-halfX - offX) / 0.72) - 1;
        const b = Math.ceil((halfX - offX) / 0.72) + 1;
        c.moveTo(a * 0.72 + offX, y);
        for (let i = a; i < b; i++) c.quadraticCurveTo((i + 0.5) * 0.72 + offX, y - 0.09, (i + 1) * 0.72 + offX, y);
        for (let i = b; i > a; i--) c.quadraticCurveTo((i - 0.5) * 0.72 + offX, y + h - 0.09, (i - 1) * 0.72 + offX, y + h);
        c.closePath();
      }, 0);
    }

    // The crown of a tree: overlapping balls of leaves, 1.3 wide and one unit high
    const PUFFS: readonly (readonly [number, number, number])[] = [[-0.44, 0.12, 0.23], [-0.4, -0.14, 0.25], [-0.2, -0.32, 0.25], [0.08, -0.38, 0.24], [0.32, -0.24, 0.26], [0.46, 0.02, 0.23], [0.4, 0.2, 0.2], [0.1, 0.24, 0.24], [-0.18, 0.24, 0.24]];
    const crown = (c: Ctx) => {
      for (const [x, y, r] of PUFFS) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
      c.rect(-0.42, -0.3, 0.84, 0.6);
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.8 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 0.9 < halfX; col++) {
        const own = rolls(cellAt(row, col), 10);
        const [x, y] = [shift + col * across, row * down + offY];
        const tone = leaves[wrap(col * 2 + row + Math.floor(firstLeaf * leaves.length), leaves.length)];
        // The sun comes up between two trees
        if (wrap(col + row * 2 + Math.floor(firstSun * 3), 3) === 0) {
          pen.disc(lerpColor(sky[2], sun, 0.4), x - across / 2, y + 0.1, 0.36);
          pen.disc(sun, x - across / 2, y + 0.1, 0.25);
        }
        pen.at(x, y, treeSize, (p) => {
          // Trunk
          p.poly(bark, [[-0.09, 0.3], [0.09, 0.3], [0.075, 0.8], [0.17, 1.15], [-0.17, 1.15], [-0.075, 0.8]]);
          p.facet(lerpColor(bark, gold, 0.4), [-0.09, 0.3], [-0.045, 0.3], [-0.04, 0.8], [-0.11, 1.15], [-0.17, 1.15], [-0.075, 0.8]);
          // Leaves in three flat tones, light from the left
          p.form(lerpColor(tone, line, 0.3), crown, 0.03, line);
          p.clip(crown, () => {
            for (const [px, py, r] of PUFFS) p.disc(tone, px - 0.05, py - 0.03, r * 0.94);
            p.flat(tone, -0.45, -0.3, 0.7, 0.5);
            const bright = lerpColor(tone, gold, 0.36);
            for (const [px, py, r] of PUFFS.slice(0, 4)) p.disc(bright, px - r * 0.34, py - r * 0.3, r * 0.6, r * 0.56);
            // Leaves as pairs of strokes
            for (let i = 0; i < 26; i++) {
              const [lx, ly] = [-0.6 + wrap(i * 0.618 + own[0], 1) * 1.2, -0.58 + (i / 26) * 1.06];
              p.disc(lerpColor(tone, i % 2 ? line : gold, 0.3), lx, ly, 0.034, 0.015, i % 2 ? 0.6 : -0.6);
            }
          });
          // Three branches
          for (const [by2, wide2] of [[0.36, 0.52], [0.04, 0.6], [-0.27, 0.42]] as const) {
            p.limb(bark, [[-wide2, by2 + 0.01], [0, by2 + 0.045], [wide2, by2]], [0.014, 0.028, 0.014]);
          }
        });

        const at = (u: number, v: number): Dot => [x + u * treeSize, y + v * treeSize];
        const scene = wrap(col + row * 2, 2);
        // Sheets with dots only hang from the branches
        for (const [k, [u, v]] of ([[-0.3, 0.36], [0.3, 0.36]] as const).entries()) {
          if (own[5 + k] > 0.75) continue;
          const [sx, sy] = at(u, v + 0.02);
          pen.at(sx, sy, treeSize, (p) => {
            p.poly(white, [[-0.13, -0.01], [0, 0.015], [0.13, -0.01], [0.13, 0.11], [0, 0.135], [-0.13, 0.11]]);
            const faint = lerpColor(white, line, 0.4);
            p.line(faint, 0.008, [0, 0.015], [0, 0.135]);
            for (const s of [-1, 1]) for (const v2 of [0.04, 0.065, 0.09]) p.line(faint, 0.006, [s * 0.02, v2 + 0.01], [s * 0.115, v2 - 0.006]);
            for (let i = 0; i < 8; i++) p.disc(line, (i < 4 ? -0.108 : 0.03) + (i % 4) * 0.026, 0.045 + ((i * 5 + k) % 4) * 0.015, 0.0105);
          }, (own[8] - 0.5) * 0.2);
        }

        // ── The choir ─────────
        const first = Math.floor(firstBird * birds.length) + col * 5 + row * 4;
        let nth = 0;
        const perch = (u: number, v: number, turned: boolean) => {
          const k = nth++;
          const [skip, open, hop] = rolls(cellAt(row, col, k + 1), 3);
          if (skip > choir) return;
          const bird = birds[wrap(first + k, birds.length)];
          const [px, py] = at(u, v);
          pen.at(px, py - hop * 0.005, 0.25 * bird.size * treeSize, (p) => singer(p, wood, bird, open), 0, turned, 0.05);
          // Its voice
          if (k % 2 === 0) for (let i = 0; i < 3; i++) {
            const s = turned ? -1 : 1;
            const tint = notes[wrap(k + col + Math.floor(firstNote * 4), notes.length)];
            pen.arc(tint, 0.013, px + s * 0.07, py - 0.24, 0.07 + i * 0.035, s > 0 ? -1.15 : Math.PI + 0.35, s > 0 ? -0.35 : Math.PI + 1.15);
          }
        };
        for (const u of [-0.44, -0.2, 0.2, 0.44]) perch(u, 0.36, u > 0);
        if (scene === 0) {
          for (const u of [-0.53, -0.36, 0.37, 0.54]) perch(u, 0.04, u > 0);
          const [ox, oy] = at(0, 0.07);
          pen.at(ox, oy, 0.42 * treeSize, (p) => conductor(p, wood, distinct(tone, single ? [by(0.6), by(0.12)] : [near(look, 30, 0.52), near(look, 285, 0.4)], 70), cream, own[1] < 0.5 ? 1 : -1), 0, own[2] < 0.5, 0.032);
          for (const u of [-0.3, 0.3]) perch(u, -0.27, u > 0);
        } else {
          for (const u of [-0.5, -0.27, -0.03, 0.27, 0.5]) perch(u, 0.04, u > 0);
          for (const u of [-0.32, -0.08, 0.2]) perch(u, -0.27, u > 0);
          // The worm in the first row, and its programme with only dots
          const [wx, wy] = at(0.02, 0.38);
          pen.at(wx, wy, 0.17 * treeSize, (p) => worm(p, wood), 0, own[3] < 0.5, 0.07);
        }
        // The woodpecker is the drum
        if (own[4] < choir) {
          const [px, py] = at(0.07, 0.8);
          pen.at(px, py, 0.25 * treeSize, (p) => {
            const coat = lerpColor(ink, pale, 0.08);
            p.poly(coat, [[0.2, -0.16], [0.3, 0.26], [0.12, 0.22], [0.08, -0.1]]);
            p.poly(wood.bill, [[0.12, -0.84], [-0.18, -0.74], [0.12, -0.7]]);
            p.blob(coat, [[0.26, -0.96], [0.46, -0.8], [0.44, -0.4], [0.28, -0.06], [0.1, -0.1], [0.1, -0.5], [0.12, -0.8]]);
            p.blob(cream, [[0.12, -0.56], [0.24, -0.5], [0.22, -0.16], [0.1, -0.12]], 0);
            p.blob(single ? white : near(look, 2, 0.5), [[0.14, -0.94], [0.3, -1.08], [0.5, -0.92], [0.4, -0.84]]);
            p.disc(white, 0.22, -0.82, 0.045);
            p.disc(look.ink, 0.21, -0.82, 0.022);
            for (const dy of [-0.5, -0.36]) p.line(white, 0.04, [0.3, dy], [0.42, dy + 0.03]);
          }, 0, false, 0.05);
          for (const r of [0.05, 0.085]) pen.arc(notes[0], 0.012, px - 0.045, py - 0.19 * treeSize, r, Math.PI * 0.8, Math.PI * 1.2);
        }
      }
    }
    ctx.restore();
  },
};
