import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dollSize', label: 'Doll Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dollPlans', label: 'Doll Plans', min: 2, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'bus', label: 'Bus', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── The scene ─────────

/** At least eight strong tones, neighbours differ in hue or in brightness */
function poolOf(look: Look, levels: readonly number[] = [0.5, 0.66, 0.38]): string[] {
  const base = look.single ? [look.brights[0]] : look.brights;
  const pool: string[] = [];
  for (let i = 0; pool.length < Math.max(8, base.length); i++) {
    const round = Math.floor(i / base.length);
    pool.push(toned(look, base[i % base.length], levels[(i + round) % levels.length]));
  }
  return pool;
}

interface Land {
  sky: string;
  hill: string;
  hill2: string;
  road: string;
  rain: string;
  wood: string;
  hair: string;
  red: string;
  gold: string;
  room: string;
  seat: string;
  green: string;
  steel: string;
  pool: readonly string[];
}
interface Doll {
  plan: number;
  shape: number;
  hair: number;
  color: string;
  second: string;
  wood: string;
  mood: Mood;
  /** Where the face looks, -1 to 1 */
  look: number;
  cap?: string;
}

const petals = (pen: Pen, color: string, heart: string, x: number, y: number, r: number, count = 5, turn = 0) => {
  for (let k = 0; k < count; k++) pen.disc(color, ...polar(r * 0.62, (k * TAU) / count + turn - Math.PI / 2, x, y), r * 0.46);
  pen.disc(heart, x, y, r * 0.3);
};

const BODIES: readonly (readonly Dot[])[] = [
  [[-0.2, -0.74], [0.2, -0.74], [0.22, -0.4], [0.24, 0], [-0.24, 0], [-0.22, -0.4]],
  [[-0.24, -0.72], [0.24, -0.72], [0.17, -0.42], [0.26, 0], [-0.26, 0], [-0.17, -0.42]],
  [[-0.14, -0.76], [0.14, -0.76], [0.27, -0.42], [0.25, 0], [-0.25, 0], [-0.27, -0.42]],
];
const bodyTrace = (shape: number) => (c: Ctx) => {
  const p = BODIES[shape];
  c.moveTo(...p[0]);
  c.quadraticCurveTo(0, p[0][1] - 0.05, ...p[1]);
  c.quadraticCurveTo(p[2][0] + (shape === 2 ? 0.05 : 0), p[2][1], ...p[3]);
  c.quadraticCurveTo(0, 0.07, ...p[4]);
  c.quadraticCurveTo(p[5][0] - (shape === 2 ? 0.05 : 0), p[5][1], ...p[0]);
  c.closePath();
};

/** Fourteen painted bodies, for a field from -0.3 to 0.3 and from -0.8 to 0 */
function painted(pen: Pen, plan: number, a: string, b: string, wood: string, red: string) {
  const { look } = pen;
  const leaf = distinct(wood, [near(look, 130, 0.4), b, look.ink], 60);
  const field = (color: string) => pen.flat(color, -0.32, -0.82, 0.64, 0.92);
  if (plan === 0) {
    // One large blossom
    for (let k = 0; k < 12; k++) pen.disc(k % 2 ? a : light(look, a, 0.35), ...polar(0.12, (k * TAU) / 12, 0, -0.42), 0.075, 0.035, (k * TAU) / 12);
    pen.disc(b, 0, -0.42, 0.055);
    pen.flat(a, -0.32, -0.1, 0.64, 0.06);
  } else if (plan === 1) for (const [k, y] of [-0.74, -0.6, -0.46, -0.32, -0.18].entries()) pen.flat(k % 2 ? b : a, -0.32, y, 0.64, k % 2 ? 0.05 : 0.09);
  else if (plan === 2) {
    field(a);
    petals(pen, look.pale, b, -0.08, -0.52, 0.13);
    petals(pen, look.pale, b, 0.1, -0.24, 0.12, 5, 0.4);
    petals(pen, look.pale, b, -0.13, -0.12, 0.08, 5, 0.2);
  } else if (plan === 3) {
    // Waves
    field(a);
    for (let j = 0; j < 6; j++) for (let i = -2; i < 3; i++) for (const [k, r] of [0.1, 0.055].entries()) pen.disc(k ? a : b, i * 0.17 + (j % 2) * 0.085, -0.62 + j * 0.12, r);
  } else if (plan === 4) {
    field(b);
    pen.facet(a, [-0.34, -0.8], [0.02, -0.8], [0.12, 0.1], [-0.34, 0.1]);
    pen.facet(look.pale, [0.0, -0.8], [0.06, -0.8], [0.17, 0.1], [0.11, 0.1]);
    pen.flat(red, -0.32, -0.42, 0.64, 0.12);
  } else if (plan === 5) {
    field(a);
    for (let j = 0; j < 6; j++) for (let i = -2; i < 3; i++) pen.disc(b, i * 0.13 + (j % 2) * 0.065, -0.68 + j * 0.13, 0.034);
  } else if (plan === 6) {
    // Iris on long stems
    for (const x of [-0.1, 0.02, 0.13]) pen.limb(leaf, [[x * 0.6, 0], [x * 1.1, -0.36]], [0.028, 0.008], 0);
    for (const [x, y] of [[-0.09, -0.48], [0.1, -0.36]]) {
      pen.disc(a, x, y - 0.06, 0.04, 0.08);
      for (const s of [-1, 1]) pen.disc(a, x + s * 0.06, y + 0.01, 0.065, 0.036, s * 0.6);
      pen.disc(b, x, y, 0.025);
    }
  } else if (plan === 7) {
    for (let i = -4; i < 5; i++) for (let j = 0; j < 9; j++) if (wrap(i + j, 2)) pen.flat(a, i * 0.09 - 0.045, -0.8 + j * 0.09, 0.09, 0.09);
    pen.flat(b, -0.32, -0.42, 0.64, 0.11);
  } else if (plan === 8) {
    field(a);
    for (let j = 0; j < 5; j++) for (let i = -2; i < 3; i++) {
      const [x, y] = [i * 0.14, -0.68 + j * 0.15];
      pen.facet(b, [x - 0.06, y], [x, y + 0.06], [x, y + 0.13], [x - 0.06, y + 0.07]);
      pen.facet(look.pale, [x + 0.06, y], [x, y + 0.06], [x, y + 0.13], [x + 0.06, y + 0.07]);
    }
  } else if (plan === 9) {
    // Bamboo
    for (const [x, w] of [[-0.12, 0.05], [0.03, 0.06], [0.16, 0.045]]) {
      pen.flat(leaf, x - w / 2, -0.8, w, 0.9);
      for (const y of [-0.6, -0.4, -0.2]) pen.flat(wood, x - w / 2, y + x * 0.3, w, 0.018);
    }
    for (const [x, y, t] of [[-0.02, -0.5, 0.6], [0.1, -0.28, -0.6], [-0.06, -0.2, 0.5]]) pen.disc(a, x, y, 0.09, 0.028, t);
    pen.flat(a, -0.32, -0.08, 0.64, 0.1);
  } else if (plan === 10) {
    field(red);
    for (const s of [-1, 1]) pen.facet(look.pale, [0, -0.52], [s * 0.1, -0.8], [s * 0.05, -0.8], [0, -0.62]);
    pen.flat(a, -0.32, -0.46, 0.64, 0.16);
    pen.disc(b, 0, -0.38, 0.05);
  } else if (plan === 11) for (let k = 0; k < 6; k++) pen.poly(k % 2 ? b : a, [...Array.from({ length: 9 }, (_, i): Dot => [(i - 4) * 0.08, -0.74 + k * 0.14 + (i % 2) * 0.06]), [0.34, 0.1], [-0.34, 0.1]], 0);
  else if (plan === 12) {
    // A cat is on this one
    pen.flat(a, -0.32, -0.14, 0.64, 0.24);
    pen.blob(b, [[0, -0.42], [0.1, -0.3], [0.12, -0.12], [-0.12, -0.12], [-0.1, -0.3]], 0);
    pen.disc(b, 0, -0.44, 0.085);
    for (const s of [-1, 1]) pen.facet(b, [s * 0.08, -0.46], [s * 0.075, -0.58], [s * 0.01, -0.5]);
    for (const s of [-1, 1]) pen.disc(distinct(b, [look.pale, look.ink], 90), s * 0.03, -0.44, 0.013);
  } else {
    field(a);
    for (const [x, y, r] of [[-0.1, -0.56, 0.1], [0.1, -0.4, 0.12], [-0.08, -0.2, 0.11]]) {
      pen.disc(look.pale, x, y, r);
      pen.disc(b, x, y, r * 0.62);
      pen.disc(look.pale, x, y, r * 0.26);
    }
  }
}

/** A turned wooden doll, 1.27 high on y = 0 */
function doll(pen: Pen, land: Land, { plan, shape, hair, color, second, wood, mood, look: way, cap }: Doll) {
  const { look, pixel } = pen;
  const trace = bodyTrace(shape);
  pen.form(wood, trace);
  pen.clip(trace, () => {
    painted(pen, plan, color, second, wood, land.red);
    pen.facet(deep(look, color, 0.3), [0.17, -0.8], [0.4, -0.8], [0.4, 0.1], [0.2, 0.1]);
  });
  const [y, r] = [-0.99, 0.29];
  // Hair behind
  if (hair === 1) for (const s of [-1, 1]) pen.ball(land.hair, s * 0.28, y + 0.08, 0.09, 0.16);
  if (hair === 2) pen.ball(land.hair, 0, y - 0.33, 0.12);
  if (hair === 4) for (const s of [-1, 1]) pen.ball(land.hair, s * 0.24, y - 0.22, 0.12);
  pen.ball(wood, 0, y, r, r * 0.96);
  pen.clip((c) => c.ellipse(0, y, r, r * 0.96, 0, 0, TAU), () => {
    const h = land.hair;
    const x = way * 0.09;
    if (hair === 3) {
      // A fringe with a crown of red strokes
      pen.disc(h, x, y - 0.27, 0.17, 0.15);
      for (const k of [-2, -1, 0, 1, 2]) pen.limb(land.red, [[x + k * 0.06, y - 0.28], [x + k * 0.115, y - 0.17]], [0.012, 0.022], 0);
      for (const s of [-1, 1]) pen.disc(h, x + s * 0.29, y + 0.02, 0.075, 0.2);
    } else {
      pen.form(h, (c) => {
        c.rect(-0.4, y - 0.4, 0.8, hair === 5 ? 0.24 : 0.28);
      }, 0);
      if (hair !== 5) {
        for (const s of [-1, 1]) pen.disc(h, x + s * 0.3, y, 0.1, 0.26);
        if (hair === 0 || hair === 2) pen.facet(wood, [x - 0.07, y - 0.1], [x, y - 0.24], [x + 0.07, y - 0.1]);
      } else for (const s of [-1, 1]) pen.disc(h, x + s * 0.28, y - 0.1, 0.06, 0.14);
    }
  });
  pen.stroke(deep(look, wood, 0.72), pen.rim * 0.5, (c) => c.ellipse(0, y, r, r * 0.96, 0, 0, TAU));
  if (hair === 2 || hair === 4) for (const s of hair === 2 ? [0] : [-1, 1]) pen.line(land.red, 0.04, [s * 0.2 - 0.07, y - 0.26], [s * 0.2 + 0.07, y - 0.26]);
  // A quiet face
  if (pixel > 14) {
    const line = distinct(wood, [look.ink, look.pale], 90);
    const fx = way * 0.1;
    for (const s of [-1, 1]) {
      const ex = fx + s * 0.105;
      if (mood === 'open' || mood === 'puff') pen.disc(line, ex, y + 0.03, 0.022, 0.03);
      else pen.arc(line, 0.022, ex, y + (mood === 'sleep' ? 0.0 : 0.05), 0.042, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      pen.disc(lerpColor(wood, land.red, 0.42), fx + s * 0.17, y + 0.12, 0.036, 0.026);
    }
    if (mood === 'open' || mood === 'laugh') pen.disc(land.red, fx, y + 0.16, 0.034, 0.042);
    else pen.disc(land.red, fx, y + 0.15, 0.03, 0.016);
  }
  if (cap) {
    pen.form(cap, (c) => {
      c.moveTo(-0.3, y - 0.12);
      c.bezierCurveTo(-0.36, y - 0.42, 0.36, y - 0.42, 0.3, y - 0.12);
      c.quadraticCurveTo(0, y - 0.2, -0.3, y - 0.12);
    });
    pen.form(deep(look, cap, 0.4), (c) => {
      c.moveTo(-0.22 + way * 0.14, y - 0.15);
      c.quadraticCurveTo(way * 0.18, y - 0.02, 0.22 + way * 0.14, y - 0.15);
      c.quadraticCurveTo(way * 0.14, y - 0.21, -0.22 + way * 0.14, y - 0.15);
    });
    pen.disc(land.gold, way * 0.1, y - 0.26, 0.034);
  }
}

const LONG = 6.1;
const ROW = 2.78;

// scheme-mode: semantic — bg tints the rainy sky, all foregrounds paint the dolls and the buses
export const kokeshiDollBus: PatternGenerator = {
  name: 'kokeshi-doll-bus',
  displayName: 'Kokeshi Doll Bus',
  description:
    'The wooden dolls travel, and since they have no arms nobody can press the button: the bus never stops, one rolls along the aisle, the conductor bows and falls over, and at the back they sing.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dollSize = getParam(options, paramDefs, 'dollSize');
    const dollPlans = Math.round(getParam(options, paramDefs, 'dollPlans'));
    const full = getParam(options, paramDefs, 'bus');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 50);
    const [slideX, slideY, firstPlan, firstTone] = rolls(forkRand(rand), 4);
    const dollAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const pool = poolOf(look, night ? [0.5, 0.64, 0.4] : [0.42, 0.56, 0.32]);
    const sky = single ? by(night ? 0.12 : 0.82) : lerpColor(near(look, 200, night ? 0.24 : 0.74), bg, night ? 0.3 : 0.35);
    const green = near(look, 140, night ? 0.36 : 0.56);
    const land: Land = {
      sky,
      hill: single ? by(night ? 0.22 : 0.7) : lerpColor(green, sky, 0.36),
      hill2: single ? by(night ? 0.28 : 0.62) : green,
      road: single ? by(night ? 0.3 : 0.46) : lerpColor(by(night ? 0.3 : 0.44), near(look, 220, 0.4), 0.3),
      rain: lerpColor(sky, night ? pale : ink, night ? 0.3 : 0.2),
      wood: single ? by(0.94) : lerpColor(near(look, 38, 0.86), pale, 0.4),
      hair: ink,
      red: single ? by(0.42) : near(look, 4, 0.44),
      gold: single ? by(0.76) : near(look, 44, 0.7),
      room: single ? by(night ? 0.42 : 0.9) : lerpColor(near(look, 48, night ? 0.6 : 0.88), pale, night ? 0.1 : 0.35),
      seat: single ? by(night ? 0.56 : 0.66) : near(look, 175, 0.48),
      green: single ? by(0.36) : near(look, 145, 0.36),
      steel: single ? by(0.6) : lerpColor(by(0.62), near(look, 210, 0.6), 0.3),
      pool,
    };
    const start = Math.floor(firstTone * pool.length);
    const dollOf = (n: number, own: readonly number[]): Doll => {
      const color = distinct(land.wood, [pool[wrap(n * 3 + start, pool.length)], ...pool, ink], 80);
      return {
        plan: wrap(n * 5 + Math.floor(firstPlan * 14), 14) % dollPlans,
        shape: Math.floor(own[0] * 3),
        hair: Math.floor(own[1] * 6),
        color,
        second: distinct(color, [distinct(land.wood, [pool[wrap(n * 5 + 2 + start, pool.length)], land.gold, ink], 50), land.gold, pale, ink], 70),
        wood: land.wood,
        mood: pick<Mood>(['shut', 'smile', 'shut', 'open'], own[2]),
        look: own[3] * 2 - 1,
      };
    };

    const [offX, offY] = [(slideX - 0.5) * LONG, (slideY - 0.5) * ROW];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; row * ROW + offY < halfY + 0.4; row++) {
      const road = (row + 1) * ROW + offY - 0.2;
      if (road + 0.4 < -halfY) continue;
      const top = road - ROW + 0.2;
      const shift = offX + wrap(row, 2) * LONG * 0.5;
      const [c0, c1] = [Math.floor((-halfX - shift) / LONG) - 1, Math.ceil((halfX - shift) / LONG) + 1];

      // Round hills, trees and thin rain
      for (let i = Math.floor((-halfX - shift) / 1.7) - 1; i * 1.7 + shift < halfX + 1.7; i++) {
        const [a, b, c] = rolls(landAt(row, i), 3);
        const x = (i + a * 0.4) * 1.7 + shift;
        pen.disc(land.hill, x, road + 0.2, 1.16, 1.5 + b * 0.5);
        if (c < 0.6) {
          pen.flat(land.wood === land.hill2 ? ink : deep(look, land.hill2, 0.5), x + 0.62, road - 1.1, 0.07, 1);
          for (const [dy, w] of [[-1.36, 0.24], [-1.12, 0.34], [-0.86, 0.42]]) pen.disc(land.green, x + 0.655, road + dy - 0.14, w, 0.15);
        }
      }
      for (let i = Math.floor((-halfX - shift) / 2.3) - 1; i * 2.3 + shift < halfX + 2.3; i++) pen.disc(land.hill2, i * 2.3 + shift + wrap(i, 2) * 0.5, road + 0.3, 1.4, 1.05);
      for (let i = Math.floor((-halfX - shift) / 0.56) - 2; i * 0.56 + shift < halfX + 0.6; i++) for (let j = 0; j < 4; j++) {
        const [x, y] = [i * 0.56 + shift + (j % 2) * 0.28, top + 0.12 + j * 0.62 + wrap(i, 3) * 0.12];
        pen.line(land.rain, 0.03, [x, y], [x - 0.08, y + 0.24]);
      }
      pen.flat(land.road, -halfX - 0.1, road - 0.12, halfX * 2 + 0.2, 0.34);
      for (let i = Math.floor((-halfX - shift) / 0.9) - 1; i * 0.9 + shift < halfX; i++) pen.flat(light(look, land.road, 0.5), i * 0.9 + shift, road + 0.05, 0.44, 0.06);

      for (let col = c0; col <= c1; col++) {
        const x = col * LONG + shift;
        const n = col * 9 + row * 5;
        const own = (k: number) => rolls(dollAt(row * 20 + k, col), 6);
        const body = distinct(sky, [pool[wrap(col * 2 + row * 3 + start + 1, pool.length)], ...pool, ink], 60);
        const s = 0.94 * dollSize;

        // ── The bus, 4.9 long, cut open at the side ──
        const [l, r, floor, roof] = [x + 0.1, x + 5.0, road - 0.52, road - 2.12];
        pen.disc(deep(look, land.road, 0.3), (l + r) / 2, road + 0.02, 2.5, 0.09);
        pen.box(body, l, roof - 0.12, r - l, floor - roof + 0.42, [0.34, 0.42, 0.14, 0.12]);
        pen.box(light(look, body, 0.42), l + 0.4, roof - 0.24, 1.3, 0.13, [0.06, 0.06, 0, 0]);
        pen.box(land.room, l + 0.14, roof + 0.04, r - l - 0.28, floor - roof - 0.04, [0.22, 0.3, 0.04, 0.04]);
        const inside = (c: Ctx) => c.roundRect(l + 0.14, roof + 0.04, r - l - 0.28, floor - roof - 0.04, [0.22, 0.3, 0.04, 0.04]);
        pen.clip(inside, () => {
          // Windows with the weather in them
          for (let k = 0; k < 5; k++) {
            const wx = l + 0.3 + k * 0.92;
            pen.box(land.sky, wx, roof + 0.24, 0.76, 0.68, 0.08);
            pen.clip((c) => c.roundRect(wx, roof + 0.24, 0.76, 0.68, 0.08), () => {
              pen.disc(land.hill2, wx + (k % 2 ? 0.2 : 0.6), roof + 1.0, 0.5, 0.36);
              for (const j of [0, 1, 2]) pen.line(land.rain, 0.03, [wx + 0.2 + j * 0.24, roof + 0.3 + (j % 2) * 0.12], [wx + 0.12 + j * 0.24, roof + 0.5 + (j % 2) * 0.12]);
            });
          }
          pen.line(land.steel, 0.045, [l, roof + 0.16], [r, roof + 0.16]);
          pen.flat(deep(look, land.room, 0.2), l, floor - 0.14, r - l, 0.2);
        });
        // Benches
        for (const k of [0, 1, 2]) {
          const bx = l + 0.24 + k * 0.98;
          pen.box(land.seat, bx, floor - 0.62, 0.13, 0.6, 0.05);
          pen.box(land.seat, bx, floor - 0.24, 0.84, 0.13, 0.05);
          pen.box(deep(look, land.seat, 0.3), bx + 0.1, floor - 0.12, 0.64, 0.12);
        }
        // Buttons that nobody can press
        const button = (bx: number) => {
          pen.line(land.steel, 0.055, [bx, roof + 0.1], [bx, floor - 0.02]);
          pen.box(land.gold, bx - 0.09, roof + 0.62, 0.18, 0.22, 0.05);
          pen.ball(land.red, bx, roof + 0.73, 0.056);
          for (const t of [-0.9, -0.3, 0.3, 0.9]) pen.line(land.red, 0.03, polar(0.16, t - Math.PI / 2, bx, roof + 0.7), polar(0.23, t - Math.PI / 2, bx, roof + 0.7));
        };
        const put = (k: number, dx: number, dy: number, turn = 0, change: Partial<Doll> = {}, size = 1) => {
          const mine = own(k);
          if (k > 0 && k < 90 && mine[5] > full) return;
          pen.at(l + dx, floor + dy, s * size, (p) => doll(p, land, { ...dollOf(n + k, mine), ...change }), turn, false, 0.028);
        };
        // At the back they sing
        const choir = wrap(col + row, 2) === 0;
        put(1, 0.56, -0.24, choir ? -0.12 : 0, choir ? { mood: 'open', look: 0.6 } : {}, 0.88);
        put(2, 1.02, -0.24, choir ? 0.1 : 0, choir ? { mood: 'open', look: -0.4 } : {}, 0.82);
        put(3, 1.48, -0.24, choir ? -0.06 : 0, choir ? { mood: 'open', look: 0.2 } : {}, 0.9);
        put(4, 1.92, -0.24, 0, { look: 0.9 }, 0.8);
        if (choir) for (const [dx, dy] of [[0.36, 0.34], [0.88, 0.24], [1.42, 0.32]]) {
          const [qx, qy] = [l + dx, roof + dy];
          pen.disc(land.red, qx, qy, 0.065, 0.05, -0.3);
          pen.line(land.red, 0.03, [qx + 0.055, qy], [qx + 0.055, qy - 0.2], [qx + 0.14, qy - 0.14]);
        }
        button(l + 2.34);
        // The conductor bows, and the bow does not end
        const fallen = wrap(col * 2 + row, 3) === 0;
        if (!fallen) put(5, 2.7, -0.02, -0.05, { look: -1, mood: 'open' });
        if (fallen) {
          pen.at(l + 3.82, floor - 0.04, s, (p) => {
            p.at(0, -0.12, 1, (q) => doll(q, land, { ...dollOf(n + 6, own(6)), mood: 'shut', look: -0.4, cap: land.green }), -1.16);
            for (const k of [0, 1, 2]) p.arc(land.red, 0.032, 0, -0.1, 0.8 + k * 0.16, -2.2, -1.7);
          }, 0, false, 0.028);
        } else {
          // One rolls along the aisle
          pen.at(l + 3.54, floor - 0.23 * s, s * 0.9, (p) => {
            p.at(-0.6, 0, 1, (q) => doll(q, land, { ...dollOf(n + 6, own(6)), mood: 'open', look: 0 }), Math.PI / 2);
            for (const k of [0, 1, 2]) p.arc(land.red, 0.032, 0, 0, 0.36 + k * 0.1, -2.1, -1.2);
          }, 0, false, 0.028);
        }
        // The driver has a wheel and no hands
        pen.box(land.seat, l + 4.02, floor - 0.72, 0.12, 0.7, 0.05);
        put(0, 4.32, -0.12, 0.05, { look: 1, mood: 'smile', cap: land.red }, 0.92);
        pen.line(ink, 0.05, [l + 4.74, floor - 0.02], [l + 4.63, floor - 0.6]);
        pen.at(l + 4.61, floor - 0.62, 1, (p) => p.stroke(ink, 0.055, (c) => c.ellipse(0, 0, 0.07, 0.2, -0.3, 0, TAU)));
        // Below the floor
        pen.flat(light(look, body, 0.5), l + 0.02, floor + 0.05, r - l - 0.04, 0.08);
        pen.ball(land.gold, r - 0.08, floor + 0.2, 0.075);
        for (const wx of [l + 1.0, l + 4.0]) {
          pen.ball(ink, wx, road - 0.2, 0.28);
          pen.disc(land.steel, wx, road - 0.2, 0.14);
          pen.disc(ink, wx, road - 0.2, 0.05);
        }

        // ── A small station. They wait, the bus does not. ──
        const sx = x + 5.58;
        const wood = single ? by(0.36) : near(look, 24, 0.36);
        for (const dx of [-0.36, 0.36]) pen.box(wood, sx + dx - 0.04, road - 1.62, 0.08, 1.6);
        pen.form(land.green, (c) => {
          c.moveTo(sx - 0.62, road - 1.52);
          c.quadraticCurveTo(sx - 0.3, road - 1.66, sx - 0.2, road - 1.96);
          c.lineTo(sx + 0.2, road - 1.96);
          c.quadraticCurveTo(sx + 0.3, road - 1.66, sx + 0.62, road - 1.52);
          c.closePath();
        });
        for (const [k, dx, size] of [[8, -0.18, 0.92], [9, 0.22, 0.7]] as const) {
          const mine = own(k);
          pen.at(sx + dx, road + 0.02 + k * 0.01 - 0.06, s * size, (p) => doll(p, land, { ...dollOf(n + k + 2, mine), look: -1, mood: k === 8 ? 'open' : 'shut' }), 0, false, 0.03);
        }
      }
    }
    ctx.restore();
  },
};
