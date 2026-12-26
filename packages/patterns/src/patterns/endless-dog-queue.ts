import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loopSize', label: 'Loop Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dogKinds', label: 'Dog Kinds', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'wallTones', label: 'Wall Tones', min: 1, max: 6, step: 1, defaultValue: 5 },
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

// ── Colours for many things ─────────

/** At least six clothes colours that differ from each other, whatever the palette holds */
function poolOf(look: Look): string[] {
  const levels = look.single ? [0.3, 0.52, 0.72, 0.4, 0.84, 0.62] : [0.5, 0.66, 0.4, 0.58, 0.74, 0.46];
  const count = Math.max(6, look.brights.length);
  return Array.from({ length: count }, (_, i) => toned(look, look.brights[i % look.brights.length], levels[(i + Math.floor(i / look.brights.length)) % levels.length]));
}

/** Two or three colours that show on each other */
function trio(look: Look, pool: readonly string[], n: number): readonly [string, string, string] {
  const first = pool[wrap(n, pool.length)];
  const second = distinct(first, [...(n % 2 ? [look.pale] : []), pool[wrap(n + 2, pool.length)], pool[wrap(n + 3, pool.length)], look.pale, look.ink], 90);
  return [first, second, distinct(second, [pool[wrap(n + 4, pool.length)], look.ink, look.pale, first], 90)];
}

// ── Animals, seen from the side, facing right, feet on y = 0 ─────────

interface Breed {
  coat: string;
  mark: string;
  /** Length of the legs and of the body, thickness of the body */
  leg: number;
  long: number;
  fat: number;
  /** Length of the nose: 0.5 a pug, 1.5 a greyhound */
  snout: number;
  ear: 'flop' | 'prick' | 'long' | 'curl';
  tail: 'up' | 'curl' | 'whip' | 'stub' | 'plume';
  print: 'none' | 'spots' | 'saddle' | 'socks' | 'curls' | 'patch';
}
/** Ten kinds of dogs. Colours are set by the caller. */
const BREEDS: readonly Omit<Breed, 'coat' | 'mark'>[] = [
  { leg: 0.14, long: 1.05, fat: 0.26, snout: 1.15, ear: 'long', tail: 'whip', print: 'socks' },
  { leg: 0.46, long: 0.72, fat: 0.27, snout: 1.4, ear: 'flop', tail: 'whip', print: 'saddle' },
  { leg: 0.42, long: 0.72, fat: 0.3, snout: 1, ear: 'flop', tail: 'whip', print: 'spots' },
  { leg: 0.36, long: 0.6, fat: 0.36, snout: 1, ear: 'curl', tail: 'stub', print: 'curls' },
  { leg: 0.2, long: 0.56, fat: 0.36, snout: 0.35, ear: 'flop', tail: 'curl', print: 'none' },
  { leg: 0.34, long: 0.72, fat: 0.38, snout: 0.85, ear: 'prick', tail: 'plume', print: 'socks' },
  { leg: 0.17, long: 0.64, fat: 0.32, snout: 1, ear: 'prick', tail: 'up', print: 'none' },
  { leg: 0.4, long: 0.86, fat: 0.44, snout: 0.8, ear: 'flop', tail: 'up', print: 'patch' },
  { leg: 0.26, long: 0.62, fat: 0.3, snout: 0.8, ear: 'long', tail: 'up', print: 'patch' },
  { leg: 0.3, long: 0.62, fat: 0.3, snout: 0.9, ear: 'prick', tail: 'curl', print: 'saddle' },
];

interface Gait {
  /** Phase of the walk, in turns. Leave it out to stand. */
  step?: number;
  /** The head: -1 at the ground, 0 forward, 1 raised */
  nose?: number;
  mood?: 'open' | 'shut' | 'happy';
  /** Back legs folded */
  sit?: boolean;
}

function dogHead(pen: Pen, { coat, mark, snout, ear, print }: Breed, mood: Gait['mood']) {
  const { look } = pen;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const flap = distinct(coat, [mark, deep(look, coat, 0.45)], 40);
  if (ear === 'prick') pen.poly(deep(look, coat, 0.25), [[-0.6, -0.5], [-0.1, -1.75], [0.35, -0.7]]);
  // The nose and the skull are one form
  pen.blob(coat, [[-0.2, -1], [0.55, -0.72], [0.95 + snout * 0.3, -0.2], [0.95 + snout, -0.06], [1.08 + snout, 0.26], [0.9 + snout * 0.8, 0.56], [0.5, 0.78], [-0.3, 0.98], [-0.98, 0.4], [-0.94, -0.5]]);
  if (print === 'patch' || print === 'saddle') pen.disc(mark, 0.24, -0.24, 0.42, 0.44, 0.3);
  if (print === 'spots') for (const [x, y] of [[-0.5, 0.2], [0.75, 0.34], [-0.2, -0.65]]) pen.disc(mark, x, y, 0.15);
  pen.ball(look.ink, 1.02 + snout, 0.0, 0.24, 0.2);
  const eye = print === 'patch' || print === 'saddle' ? distinct(mark, [look.ink, look.pale], 90) : dark;
  if (mood === 'shut') pen.arc(eye, 0.13, 0.34, -0.26, 0.17, 0.2, Math.PI - 0.2);
  else if (mood === 'happy') pen.arc(eye, 0.13, 0.34, -0.16, 0.17, Math.PI + 0.2, TAU - 0.2);
  else pen.disc(eye, 0.34, -0.24, 0.13, 0.16);
  pen.curve(dark, 0.1, [[0.98 + snout * 0.85, 0.36], [0.8 + snout * 0.4, 0.46], [0.5, 0.36]]);
  if (mood === 'happy') pen.ball(near(look, 355, 0.6), 0.75 + snout * 0.4, 0.64, 0.17, 0.26);
  if (ear === 'flop') pen.blob(flap, [[-0.5, -0.8], [-0.08, -0.6], [-0.2, 0.2], [-0.5, 0.56], [-0.86, 0.24], [-0.86, -0.4]]);
  else if (ear === 'long') pen.blob(flap, [[-0.5, -0.7], [-0.06, -0.5], [-0.06, 0.7], [-0.36, 1.24], [-0.8, 0.9], [-0.84, -0.2]]);
  else if (ear === 'curl') {
    for (const [x, y, r] of [[-0.5, 0.5, 0.42], [-0.6, -0.05, 0.44], [-0.1, -1, 0.5], [-0.55, -0.75, 0.42]]) pen.ball(light(look, coat, 0.16), x, y, r);
  } else pen.poly(coat, [[-0.8, -0.4], [-0.52, -1.75], [0.02, -0.82]]);
}

function drawDog(pen: Pen, breed: Breed, { step, nose = 0.4, mood = 'open', sit = false }: Gait = {}, collar?: string) {
  const { look } = pen;
  const { coat, mark, leg, long, fat, tail, print } = breed;
  const shade = deep(look, coat, 0.18);
  const [rump, chest] = [-long / 2, long / 2];
  const high = -(leg + fat * 0.5);
  const lift = sit ? -fat * 0.45 : 0;
  const swing = (phase: number) => (step === undefined ? 0 : Math.sin((step + phase) * TAU) * leg * 0.42);
  const drawLeg = (x: number, phase: number, far: boolean, back: boolean) => {
    const dx = swing(phase);
    const raised = step === undefined ? 0 : Math.max(0, Math.cos((step + phase) * TAU)) * leg * 0.14;
    const foot: Dot = [x + dx + (back ? -0.02 : 0.02), -0.035 - raised];
    const tone = far ? shade : coat;
    const thick = fat * 0.17;
    pen.limb(tone, [[x, high + fat * 0.2], [x + dx * 0.3 + (back ? -0.05 : 0.01), -leg * 0.52], foot], [thick * (back ? 1.9 : 1.35), thick, thick * 0.78]);
    // The thigh belongs to the body, so its rim goes away
    if (!far) pen.disc(coat, x - (back ? -0.01 : 0.02), high + fat * 0.14, thick * (back ? 1.9 : 1.35) + pen.rim * 0.3);
    pen.ball(print === 'socks' ? distinct(coat, [mark, look.pale], 50) : tone, foot[0] + 0.025, -0.03 - raised, 0.066, 0.036);
  };
  // Tail
  const [tx, ty] = [rump + 0.03, high - fat * 0.24 - lift * 0.4];
  const wag = step === undefined ? 0 : Math.sin(step * TAU) * 0.05;
  if (tail === 'up') pen.limb(coat, [[tx, ty], [tx - 0.12, ty - 0.14], [tx - 0.12 + wag, ty - 0.32]], [0.05, 0.04, 0.02]);
  else if (tail === 'curl') pen.limb(coat, [[tx, ty], [tx - 0.12, ty - 0.1], [tx - 0.06, ty - 0.24], [tx + 0.06, ty - 0.18], [tx + 0.02, ty - 0.09]], [0.05, 0.05, 0.045, 0.04, 0.025]);
  else if (tail === 'whip') pen.limb(coat, [[tx, ty], [tx - 0.18, ty - 0.02], [tx - 0.36, ty - 0.16 + wag]], [0.045, 0.03, 0.014]);
  else if (tail === 'plume') pen.blob(light(look, coat, 0.2), [[tx + 0.04, ty + 0.05], [tx - 0.16, ty - 0.04], [tx - 0.22, ty - 0.26], [tx - 0.06, ty - 0.4], [tx + 0.06, ty - 0.26], [tx + 0.02, ty - 0.12]]);
  else pen.ball(coat, tx - 0.04, ty - 0.06, 0.09);
  drawLeg(chest - fat * 0.3, 0.5, true, false);
  if (!sit) drawLeg(rump + fat * 0.42, 0, true, true);
  const body: Dot[] = sit
    ? [[rump + 0.02, -0.14], [rump + 0.02, high * 0.75], [rump + long * 0.42, high - fat * 0.42], [chest - 0.05, high - fat * 0.72], [chest + 0.05, high - fat * 0.1], [chest - 0.05, high + fat * 0.42], [rump + long * 0.6, -0.12], [rump + long * 0.3, -0.03]]
    : [[rump, high + fat * 0.02], [rump + 0.08, high - fat * 0.44], [0, high - fat * 0.4], [chest - 0.1, high - fat * 0.54], [chest + 0.04, high - fat * 0.12], [chest - 0.05, high + fat * 0.45], [0, high + fat * 0.42], [rump + 0.12, high + fat * 0.3]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    if (print === 'spots') for (const [u, v, r] of [[-0.36, -0.2, 0.05], [-0.18, 0.12, 0.06], [-0.04, -0.24, 0.055], [0.14, 0.04, 0.045], [0.3, -0.22, 0.06], [0.36, 0.2, 0.05], [-0.42, 0.2, 0.05], [0.04, 0.34, 0.04]]) pen.disc(mark, u * long, high + v * fat, r, r * 0.9);
    if (print === 'saddle') pen.blob(mark, [[rump - 0.02, high - fat * 0.6], [chest - 0.12, high - fat * 0.7], [chest - 0.16, high - fat * 0.02], [0, high + fat * 0.06], [rump + 0.04, high + fat * 0.02]], 0);
    if (print === 'patch') pen.disc(mark, -long * 0.12, high - fat * 0.2, long * 0.24, fat * 0.42, 0.2);
    if (print === 'socks') pen.disc(distinct(coat, [mark, look.pale], 50), chest - 0.02, high + fat * 0.3, 0.12, fat * 0.42);
  });
  if (print === 'curls') for (let i = 0; i < 7; i++) pen.ball(i % 2 ? coat : light(look, coat, 0.16), rump + (i / 6) * long * 0.94, high - fat * 0.3 + (i % 2) * fat * 0.12, fat * 0.36);
  if (sit) {
    pen.ball(coat, rump + 0.17, -0.16, 0.17, 0.15);
    pen.ball(coat, rump + 0.3, -0.035, 0.12, 0.04);
  } else drawLeg(rump + fat * 0.34, 0.5, false, true);
  drawLeg(chest - fat * 0.22, 0, false, false);
  // Neck and head
  const size = 0.12 + fat * 0.17;
  const from: Dot = [chest - 0.05, high - fat * 0.2 + (sit ? -fat * 0.3 : 0)];
  const to: Dot = nose < 0 ? [chest + 0.16 + size * 0.2, mix(high - fat * 0.5, Math.max(-size * 1.05, high - fat * 0.1), -nose)] : [chest + 0.1, high - fat * 0.62 - nose * (0.1 + leg * 0.3) + (sit ? -fat * 0.3 : 0)];
  pen.limb(coat, [from, to], [fat * 0.34, size * 0.72]);
  pen.disc(coat, from[0] - fat * 0.1, from[1] + fat * 0.06, fat * 0.33);
  if (collar) pen.line(collar, 0.055, [mix(from[0], to[0], 0.55) - 0.09, mix(from[1], to[1], 0.55) - 0.02], [mix(from[0], to[0], 0.55) + 0.1, mix(from[1], to[1], 0.55) + 0.05]);
  pen.at(to[0], to[1], size, (head) => dogHead(head, breed, mood), nose < 0 ? -nose * 0.5 : 0.08 - nose * 0.12, false, pen.rim / size);
}

interface Scene {
  look: Look;
  pen: Pen;
  /** Half the picture, in units */
  halfX: number;
  halfY: number;
  pool: string[];
}
/** Puts the origin into the middle of the picture and scales it. The caller restores the context. */
function openScene(ctx: Ctx, options: PatternOptions, bg: string, fgColors: readonly string[], unit: number, rim: number): Scene {
  const look = lookOf(bg, fgColors);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { look, pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, pool: poolOf(look) };
}
const single = (look: Look) => look.single;

// ── Stairs that go up all the way round. One step is one unit wide and deep. ─────────

const COS = Math.cos(Math.PI / 6);
/** Steps along each side: right and down, left and down, left and up, right and up */
const SIDES = [4, 4, 2, 2] as const;
/**
 * The loop closes on paper only: four sides of 4, 4, 2 and 2 steps end two steps in
 * front of the beginning, and twelve rises of this height hide that in this projection.
 */
const RISE = 2 / 12;
const BASE = 1.25;

interface Step {
  i: number;
  j: number;
  /** Height of the tread, in units */
  z: number;
  /** Where the dogs go: 1 to the right, -1 to the left */
  way: 1 | -1;
  nth: number;
}
const STEPS: readonly Step[] = (() => {
  const list: Step[] = [];
  let [i, j, nth] = [0, 0, 0];
  for (const [side, count] of SIDES.entries()) for (let k = 0; k < count; k++) {
    list.push({ i, j, z: nth * RISE, way: side === 0 || side === 3 ? 1 : -1, nth });
    if (side === 0) i++;
    else if (side === 1) j++;
    else if (side === 2) i--;
    else j--;
    nth++;
  }
  // From the back to the front
  return list.sort((a, b) => a.i + a.j - b.i - b.j);
})();
const iso = (i: number, j: number, z: number): Dot => [(i - j) * COS, (i + j) / 2 - z];

interface Walls {
  top: string;
  left: string;
  right: string;
  trim: string;
}

/** Draw on a wall: x runs along it from the front corner, y goes up as usual */
function onWall(pen: Pen, side: 1 | -1, draw: (pen: Pen) => void) {
  const { ctx } = pen;
  const [x, y] = iso(4.5, 4.5, -BASE);
  ctx.save();
  ctx.transform(side * COS, -0.5, 0, 1, x, y);
  draw(pen);
  ctx.restore();
}

function sausages(pen: Pen, color: string, x: number, y: number, n: number) {
  for (let i = 0; i < n; i++) pen.limb(color, [[x + i * 0.2, y], [x + 0.09 + i * 0.2, y + 0.07], [x + 0.18 + i * 0.2, y]], [0.03, 0.05, 0.03]);
}

function shop(pen: Pen, look: Look, walls: Walls, tones: readonly [string, string, string], glow: string, meat: string) {
  // The butcher on the left of the corner, his door on the right of it
  onWall(pen, -1, (p) => {
    p.box(walls.trim, 0.3, -1.12, 1.5, 0.94, 0.03);
    p.flat(glow, 0.38, -1.04, 1.34, 0.76);
    sausages(p, meat, 0.42, -0.88, 6);
    for (const [x, r] of [[0.66, 0.13], [1.1, 0.16], [1.46, 0.12]]) p.ball(meat, x, -0.4, r, r * 0.7);
    p.flat(walls.trim, 0.38, -0.33, 1.34, 0.05);
    for (let i = 0; i < 8; i++) p.form(i % 2 ? tones[0] : look.pale, (c) => {
      c.moveTo(0.22 + i * 0.21, -1.32);
      c.lineTo(0.43 + i * 0.21, -1.32);
      c.lineTo(0.43 + i * 0.21, -1.06);
      c.arc(0.325 + i * 0.21, -1.06, 0.105, 0, Math.PI);
      c.closePath();
    }, 0.014);
  });
  onWall(pen, 1, (p) => {
    p.form(walls.trim, (c) => c.roundRect(0.34, -1.2, 0.66, 1.2, [0.33, 0.33, 0, 0]));
    p.form(tones[1], (c) => c.roundRect(0.42, -1.1, 0.5, 1.1, [0.25, 0.25, 0, 0]), 0.014);
    p.ball(glow, 0.67, -0.78, 0.14);
    p.disc(look.ink, 0.82, -0.42, 0.04);
    // Windows of those who live above the queue
    for (const x of [1.42, 2.36, 3.3]) {
      p.form(walls.trim, (c) => c.roundRect(x, -1.02, 0.56, 0.62, [0.28, 0.28, 0, 0]));
      p.form(x === 2.36 ? glow : deep(look, walls.right, 0.45), (c) => c.roundRect(x + 0.08, -0.94, 0.4, 0.54, [0.2, 0.2, 0, 0]), 0);
      p.box(walls.trim, x - 0.05, -0.42, 0.66, 0.08, 0.02);
    }
  });
}

function drawStep(pen: Pen, { i, j, z }: Step, walls: Walls) {
  const [a, b, c, d] = [iso(i - 0.5, j - 0.5, z), iso(i + 0.5, j - 0.5, z), iso(i + 0.5, j + 0.5, z), iso(i - 0.5, j + 0.5, z)];
  const drop = z + BASE;
  const down = ([x, y]: Dot): Dot => [x, y + drop];
  const [left, right] = [[d, c, down(c), down(d)], [c, b, down(b), down(c)]] as const;
  // Seams of the same tone, so that a wall is one calm face
  const { ctx } = pen;
  for (const [tone, points] of [[walls.left, left], [walls.right, right]] as const) {
    ctx.beginPath();
    for (const p of points) ctx.lineTo(...p);
    ctx.closePath();
    ctx.fillStyle = tone;
    ctx.strokeStyle = tone;
    ctx.lineWidth = 0.8 / pen.pixel;
    ctx.stroke();
    ctx.fill();
  }
  // The edge of the tread in a second tone
  const lip = 0.075;
  pen.facet(walls.trim, d, c, [c[0], c[1] + lip], [d[0], d[1] + lip]);
  pen.facet(lerpColor(walls.trim, walls.right, 0.45), c, b, [b[0], b[1] + lip], [c[0], c[1] + lip]);
  pen.poly(walls.top, [a, b, c, d], 0.018);
}

// scheme-mode: semantic — bg tints the ground, foregrounds for the walls, warm tones for the dogs
export const endlessDogQueue: PatternGenerator = {
  name: 'endless-dog-queue',
  displayName: 'Endless Dog Queue',
  description:
    'The queue at the butcher\'s goes up the stairs all the way round and leads back to its own beginning: each dog sniffs at the next one, nobody has seen the sausage, one stands on the wall and is still in line.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kinds = getParam(options, paramDefs, 'dogKinds');
    const tonesUsed = getParam(options, paramDefs, 'wallTones');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.112, 25) * getParam(options, paramDefs, 'loopSize');
    const [slideX, slideY, first, paint] = rolls(forkRand(rand), 4);
    const loopAt = forkPlaces(rand);
    const { look, pen, halfX, halfY, pool } = openScene(ctx, options, bg, fgColors, unit, 0.026);
    const { ink, pale, single, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const ground = single ? by(night ? 0.08 : 0.94) : night ? lerpColor(near(look, 240, 0.18), bg, 0.5) : lerpColor(near(look, 44, 0.9), pale, 0.4);
    const tile = single ? by(night ? 0.13 : 0.88) : night ? lerpColor(ground, pale, 0.05) : lerpColor(ground, near(look, 30, 0.7), 0.16);
    const glow = single ? by(0.92) : near(look, 46, 0.82);
    const meat = single ? by(0.3) : near(look, 4, 0.44);
    const coats = single ? [0.96, 0.12, 0.8, 0.3, 0.9].map(by) : [lerpColor(near(look, 34, 0.76), pale, 0.3), near(look, 22, 0.32), lerpColor(pale, near(look, 40, 0.8), 0.12), near(look, 26, 0.52), lerpColor(ink, near(look, 25, 0.2), 0.3), lerpColor(ink, pale, 0.52), near(look, 30, 0.66)];

    // A floor of the same rhombs lies under all
    pen.flat(ground, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const [offX, offY] = [(slideX - 0.5) * 8, (slideY - 0.5) * 4];
    for (let r = Math.floor((-halfY - offY) * 1) - 1; r + offY < halfY + 1; r++) for (let q = Math.floor((-halfX - offX) / (COS * 2)) - 1; q * COS * 2 + offX < halfX + 2; q++) {
      const [x, y] = [q * COS * 2 + offX, r + offY];
      pen.facet(tile, [x, y - 0.5], [x + COS, y], [x, y + 0.5], [x - COS, y]);
    }

    const [across, down] = [8.9, 4.6];
    for (let row = Math.floor((-halfY - offY - 7) / down); row * down + offY - 2 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift - 5) / across); col * across + shift - 5 < halfX; col++) {
        const own = loopAt(row, col);
        const [flip, r1, r2, r3] = rolls(own, 4);
        const [x, y] = [col * across + shift, row * down + offY];
        if (x + 5 < -halfX || x - 4.6 > halfX || y + 6.2 < -halfY || y - 1.6 > halfY) continue;
        const tone = pool[wrap(wrap(col * 2 + row + Math.floor(paint * 6), tonesUsed) + Math.floor(first * 6), pool.length)];
        const base = single ? by([0.62, 0.5, 0.74, 0.44, 0.68, 0.56][wrap(col * 2 + row, tonesUsed)]) : toned(look, tone, 0.6);
        const walls: Walls = { top: light(look, base, 0.62), left: base, right: deep(look, base, 0.42), trim: light(look, base, 0.8) };
        const over = wrap(col + row * 2 + Math.floor(first * 3), 3) === 0;
        const mirror = flip < 0.5;
        // Upside down the loop turns about its own middle
        pen.at(x + (over ? (mirror ? -1.7 : 1.7) : 0), y + (over ? 4.3 : 0), 1, (p) => {
          // Shadow on the ground
          const shadow = [iso(-0.5, 3, -BASE), iso(4.5, -0.5, -BASE), iso(5.3, -0.4, -BASE), iso(5.3, 4.9, -BASE), iso(2, 4.9, -BASE)];
          if (!over) p.facet(lerpColor(ground, ink, 0.12), ...shadow);
          const inside = [iso(0.5, 0.5, -BASE), iso(3.5, 0.5, -BASE), iso(3.5, 3.5, -BASE), iso(0.5, 3.5, -BASE)];
          for (const step of STEPS) if (step.i + step.j < 5 && step.j === 0) drawStep(p, step, walls);
          p.facet(lerpColor(walls.right, ink, 0.3), ...inside);
          const outfit = (step: Step) => {
            const [dx, dy] = iso(step.i, step.j, step.z);
            const n = step.nth + Math.floor(r1 * 40);
            const [a, b, c, d] = rolls(own, 4);
            const breed = BREEDS[wrap(n * 3 + Math.floor(r2 * 10), 10) % kinds];
            const coat = distinct(walls.top, [coats[Math.floor(a * coats.length)], ...coats, ink, pale], 75);
            const mark = distinct(coat, [coats[Math.floor(b * coats.length)], pale, ink], 80);
            const collar = distinct(coat, [pool[Math.floor(c * pool.length)], pale], 60);
            p.disc(deep(look, walls.top, 0.24), dx, dy + 0.06, 0.38, 0.12);
            p.at(dx - step.way * 0.06, dy + 0.1, 0.74, (q) => drawDog(q, { ...breed, coat, mark }, { step: d, nose: n % 5 === 0 ? 0.7 : n % 3 ? -0.12 : 0.1, mood: b < 0.3 ? 'happy' : b < 0.45 ? 'shut' : 'open' }, collar), 0, step.way < 0);
          };
          // The far flight first, then what sits in the yard, then the near ones
          const far = STEPS.filter((s) => s.j === 0);
          for (const step of far) outfit(step);
          for (const step of STEPS) if (step.j > 0) {
            drawStep(p, step, walls);
            if (step.i === 4 && step.j === 4) shop(p, look, walls, trio(look, pool, Math.floor(r3 * 60)), glow, meat);
            outfit(step);
          }
          // One stands on the wall, and nobody minds
          const wallDog = distinct(walls.right, [coats[Math.floor(r2 * coats.length)], pale, ink], 90);
          const at = iso(4.5, 1.62, 0.42);
          p.at(at[0], at[1], 0.72, (q) => drawDog(q, { ...BREEDS[Math.floor(r3 * kinds)], coat: wallDog, mark: distinct(wallDog, [ink, pale], 80) }, { step: r1, nose: 0.6, mood: 'happy' }, pool[0]), Math.PI * 0.62, true);
        }, over ? Math.PI : 0, mirror);
      }
    }
    ctx.restore();
  },
};
