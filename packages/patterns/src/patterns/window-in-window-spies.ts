import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stepDepth', label: 'Step Depth', min: 2, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'spies', label: 'Spies', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}
type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';
/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
}

// ── Scene ─────────

/** Named tones made from the palette. With a single colour they differ by brightness only. */
function tonesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, alone: number) => (single ? by(alone) : near(look, hue, level));
  return {
    by,
    tone,
    line: lerpColor(ink, near(look, 20, 0.2), 0.3),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    cream: lerpColor(pale, tone(40, 0.86, 0.9), 0.4),
    red: tone(6, 0.46, 0.42),
    gold: tone(44, 0.68, 0.8),
    blue: tone(212, 0.36, 0.26),
    sky: tone(200, 0.68, 0.72),
    green: tone(156, 0.44, 0.5),
    violet: tone(300, 0.42, 0.36),
    orange: tone(20, 0.6, 0.64),
    brown: tone(22, 0.32, 0.3),
    grey: lerpColor(ink, pale, 0.55),
  };
}

/** Moves the origin to the middle of the picture. The pattern restores the canvas at the end. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim: number) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Ornament ─────────

type Box = readonly [x0: number, y0: number, x1: number, y1: number];

function starPoints(x: number, y: number, r: number, points = 8, inner = 0.45, turn = -Math.PI / 2): Dot[] {
  return Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
}
/** Fills a box with one of the ornaments, in two colours on what is there. The rows grow from the box's middle. */
function ornament(pen: Pen, kind: number, a: string, b: string, box: Box, step: number) {
  pen.clip((c) => c.rect(box[0], box[1], box[2] - box[0], box[3] - box[1]), () => fillOrnament(pen, kind, a, b, box, step));
}
function fillOrnament(pen: Pen, kind: number, a: string, b: string, [x0, y0, x1, y1]: Box, step: number) {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const cols = Math.ceil((x1 - x0) / 2 / step);
  const rows = Math.ceil((y1 - y0) / 2 / step);
  const s = step;
  if (kind === 0) for (let i = -rows; i <= rows; i++) pen.flat(i % 2 ? b : a, x0, cy + i * s - s * 0.25, x1 - x0, s * 0.5);
  else if (kind === 1) for (let i = -rows; i <= rows; i++) pen.stroke(i % 2 ? b : a, s * 0.3, (c) => {
    for (let k = -cols * 2 - 1; k <= cols * 2 + 1; k++) c.lineTo(cx + k * s * 0.5, cy + i * s + (k % 2 ? -0.26 : 0.26) * s);
  });
  else if (kind === 5) for (let i = -rows; i <= rows; i++) for (let k = -cols; k <= cols; k++) {
    if ((i + k) % 2 === 0) pen.flat(a, cx + (k - 0.5) * s, cy + (i - 0.5) * s, s, s);
  }
  else if (kind === 8) for (let k = -cols; k <= cols; k++) pen.flat(k % 2 ? b : a, cx + k * s - s * 0.25, y0, s * 0.5, y1 - y0);
  else if (kind === 9) for (let i = -rows - 1; i <= rows + 1; i++) for (let k = -cols; k <= cols; k++) {
    const [x, y, d] = [cx + (k - 0.5) * s, cy + i * s, k % 2 ? 0.5 * s : 0];
    const e = k % 2 ? 0 : 0.5 * s;
    pen.facet(i % 2 ? a : b, [x, y + d], [x + s, y + e], [x + s, y + e + s * 0.42], [x, y + d + s * 0.42]);
  }
  else if (kind === 11) for (let i = -rows; i <= rows; i++) pen.curve(i % 2 ? b : a, s * 0.26, Array.from({ length: cols * 2 + 3 }, (_, k): Dot => [cx + (k - cols - 1) * s * 0.7, cy + i * s + (k % 2 ? -0.24 : 0.24) * s]));
  else if (kind === 12) {
    for (let k = -cols; k <= cols; k++) pen.flat(withAlpha(a, 0.6), cx + k * s - s * 0.26, y0, s * 0.52, y1 - y0);
    for (let i = -rows; i <= rows; i++) pen.flat(withAlpha(a, 0.6), x0, cy + i * s - s * 0.26, x1 - x0, s * 0.52);
    for (let k = -cols; k <= cols; k++) pen.flat(b, cx + (k + 0.5) * s - s * 0.05, y0, s * 0.1, y1 - y0);
    for (let i = -rows; i <= rows; i++) pen.flat(b, x0, cy + (i + 0.5) * s - s * 0.05, x1 - x0, s * 0.1);
  } else for (let i = -rows; i <= rows; i++) for (let k = -cols - 1; k <= cols; k++) {
    const [x, y] = [cx + (k + (i % 2 ? 0.5 : 0)) * s, cy + i * s];
    const color = i % 2 ? b : a;
    if (kind === 2) pen.facet(color, ...starPoints(x, y, s * 0.46));
    else if (kind === 3) pen.facet(color, [x, y - s * 0.62], [x + s * 0.4, y], [x, y + s * 0.62], [x - s * 0.4, y]);
    else if (kind === 4) pen.disc(color, x, y, s * 0.27);
    else if (kind === 6) pen.form(color, (c) => {
      c.moveTo(x, y + s * 0.4);
      c.bezierCurveTo(x - s * 0.75, y - s * 0.1, x - s * 0.3, y - s * 0.55, x, y - s * 0.18);
      c.bezierCurveTo(x + s * 0.3, y - s * 0.55, x + s * 0.75, y - s * 0.1, x, y + s * 0.4);
    }, 0);
    else if (kind === 7) for (const t of [0, 1]) pen.facet(color, [x, y - s * (0.48 - t * 0.3)], [x + s * (0.26 + t * 0.1), y + s * (0.05 + t * 0.36)], [x - s * (0.26 + t * 0.1), y + s * (0.05 + t * 0.36)]);
    else if (kind === 10) {
      pen.disc(a, x, y, s * 0.44);
      pen.disc(b, x, y, s * 0.24);
    } else {
      pen.facet(a, [x, y - s * 0.5], [x + s * 0.5, y], [x, y + s * 0.5], [x - s * 0.5, y]);
      pen.facet(b, [x, y - s * 0.24], [x + s * 0.24, y], [x, y + s * 0.24], [x - s * 0.24, y]);
    }
  }
}

// ── Windows ─────────

const FRAMES = 7;
/** The outline of a window about the origin, w to each side and h up and down */
function windowShape(kind: number, w: number, h: number): (c: Ctx) => void {
  if (kind === 0) return (c) => c.roundRect(-w, -h, w * 2, h * 2, 0.02);
  if (kind === 1) return (c) => {
    c.moveTo(-w, h);
    c.lineTo(-w, -h * 0.2);
    c.bezierCurveTo(-w, -h * 1.26, w, -h * 1.26, w, -h * 0.2);
    c.lineTo(w, h);
    c.closePath();
  };
  if (kind === 2) return (c) => c.ellipse(0, 0, w, h, 0, 0, TAU);
  if (kind === 3) return (c) => {
    for (const [x, y] of [[-0.62, -1], [0.62, -1], [1, -0.56], [1, 0.56], [0.62, 1], [-0.62, 1], [-1, 0.56], [-1, -0.56]]) c.lineTo(x * w, y * h);
    c.closePath();
  };
  if (kind === 4) return (c) => {
    c.moveTo(-w, h);
    c.lineTo(-w, -h * 0.5);
    c.quadraticCurveTo(-w * 0.72, -h * 0.62, -w * 0.6, -h * 0.86);
    c.quadraticCurveTo(0, -h * 1.2, w * 0.6, -h * 0.86);
    c.quadraticCurveTo(w * 0.72, -h * 0.62, w, -h * 0.5);
    c.lineTo(w, h);
    c.closePath();
  };
  if (kind === 5) return (c) => c.roundRect(-w, -h, w * 2, h * 2, h * 0.36);
  return (c) => {
    c.moveTo(-w, h);
    c.lineTo(-w, -h * 0.3);
    c.quadraticCurveTo(-w * 0.86, -h * 0.86, 0, -h * 1.06);
    c.quadraticCurveTo(w * 0.86, -h * 0.86, w, -h * 0.3);
    c.lineTo(w, h);
    c.closePath();
  };
}

// ── Spies ─────────

interface Spy {
  skin: string;
  hair: string;
  coat: string;
  trim: string;
  hat: string;
  /** 0 felt hat, 1 scarf, 2 bun, 3 cap, 4 bobble hat, 5 curls, 6 tall hat */
  head: number;
  /** 0 binoculars, 1 telescope, 2 a newspaper with holes */
  tool: number;
}

/** From behind, cut off at the hips. The head has its middle at (0, -1) and a radius of 0.3; looks up to the right. */
function spyFromBehind(pen: Pen, { skin, hair, coat, trim, hat, head, tool }: Spy) {
  const { look } = pen;
  const metal = distinct(coat, [look.ink, look.pale], 90);
  const fold = deep(look, coat, 0.34);
  const eye: Dot = [0.3, -1.06];
  // The far arm
  pen.limb(fold, [[0.34, -0.56], [0.72, -0.5], [0.62, -0.94]], [0.14, 0.12, 0.09]);
  if (tool === 2) pen.at(0.42, -1.02, 1, (p) => {
    p.poly(look.pale, [[-0.12, -0.36], [0.46, -0.44], [0.5, 0.26], [-0.08, 0.34]]);
    for (const y of [-0.24, 0.06, 0.18]) p.line(deep(look, look.pale, 0.4), 0.035, [0, y], [0.38, y - 0.05]);
    p.disc(look.ink, 0.12, -0.08, 0.075);
    p.disc(look.ink, 0.32, -0.1, 0.075);
  });
  else pen.at(eye[0], eye[1], 1, (p) => {
    if (tool === 1) {
      p.poly(trim, [[-0.02, -0.08], [0.36, -0.12], [0.36, 0.1], [-0.02, 0.07]]);
      p.poly(light(look, trim, 0.35), [[0.34, -0.15], [0.76, -0.19], [0.76, 0.15], [0.34, 0.12]]);
    } else {
      p.poly(deep(look, metal, 0.1), [[0, -0.18], [0.3, -0.26], [0.44, -0.3], [0.44, -0.06], [0, -0.04]]);
      p.poly(metal, [[0, -0.06], [0.28, -0.1], [0.46, -0.14], [0.48, 0.16], [0.28, 0.11], [0, 0.09]]);
      p.ball(light(look, trim, 0.4), 0.47, 0.01, 0.05, 0.15);
    }
  }, -0.24);
  pen.ball(skin, 0.6, -0.98, 0.1);
  // Coat with a turned up collar
  pen.blob(coat, [[-0.2, -0.76], [0.2, -0.76], [0.46, -0.58], [0.5, -0.1], [0.56, 0.5], [0, 0.6], [-0.56, 0.5], [-0.5, -0.1], [-0.46, -0.58]]);
  pen.line(fold, 0.045, [0, -0.5], [0, 0.5]);
  pen.box(trim, -0.52, -0.06, 1.04, 0.13, 0.03);
  pen.box(fold, -0.1, -0.1, 0.2, 0.2, 0.04);
  // Head, with a little of the cheek
  pen.ball(skin, 0.07, -1, 0.27, 0.29);
  if (head === 2) pen.ball(hair, -0.1, -1.36, 0.16);
  if (head === 5) for (let i = 0; i < 7; i++) pen.ball(hair, ...polar(0.24, Math.PI * (0.72 + i * 0.15), -0.02, -1.02), 0.13);
  pen.form(hair, (c) => {
    c.moveTo(0.2, -1.26);
    c.bezierCurveTo(-0.1, -1.44, -0.4, -1.2, -0.3, -0.9);
    c.quadraticCurveTo(-0.22, -0.68, 0.02, -0.7);
    c.quadraticCurveTo(0.14, -0.92, 0.2, -1.26);
  });
  pen.disc(deep(look, skin, 0.12), 0.1, -0.97, 0.06, 0.08);
  pen.poly(coat, [[-0.3, -0.84], [0.26, -0.84], [0.32, -0.56], [-0.36, -0.56]]);
  if (head === 0) {
    pen.form(hat, (c) => {
      c.moveTo(-0.28, -1.18);
      c.bezierCurveTo(-0.32, -1.62, -0.06, -1.5, 0.02, -1.5);
      c.bezierCurveTo(0.16, -1.56, 0.36, -1.52, 0.31, -1.2);
      c.closePath();
    });
    pen.ball(hat, 0.02, -1.18, 0.54, 0.1, -0.06);
    pen.line(trim, 0.08, [-0.27, -1.26], [0.29, -1.28]);
  } else if (head === 1) {
    pen.blob(hat, [[0.22, -1.24], [0.04, -1.36], [-0.26, -1.24], [-0.36, -0.94], [-0.22, -0.7], [0.12, -0.72], [0.16, -0.98]]);
    for (const [x, y] of [[-0.16, -1.16], [0.04, -1.22], [-0.2, -0.92], [0, -0.98]]) pen.disc(trim, x, y, 0.045);
  } else if (head === 3 || head === 4) {
    pen.form(hat, (c) => {
      c.moveTo(-0.33, -1.02);
      c.bezierCurveTo(-0.36, -1.5, 0.36, -1.52, 0.31, -1.1);
      c.closePath();
    });
    if (head === 4) {
      pen.limb(trim, [[-0.31, -1.03], [0.3, -1.1]], [0.055, 0.055]);
      pen.ball(trim, -0.02, -1.44, 0.1);
    } else pen.limb(deep(look, hat, 0.3), [[0.24, -1.17], [0.46, -1.2]], [0.045, 0.03]);
  } else if (head === 6) {
    pen.box(hat, -0.24, -1.78, 0.52, 0.6, 0.03);
    pen.ball(hat, 0.02, -1.18, 0.46, 0.08, -0.04);
    pen.line(trim, 0.1, [-0.23, -1.29], [0.27, -1.31]);
  }
  // The near arm
  pen.limb(coat, [[-0.38, -0.52], [-0.02, -0.4], [0.34, -0.78]], [0.14, 0.13, 0.1]);
  pen.line(trim, 0.05, [0.2, -0.76], [0.31, -0.63]);
  pen.ball(skin, 0.42, -0.9, 0.1);
}

/** The cat keeps to a straight line, whatever it leads through */
function strayCat(pen: Pen, coat: Coat, pink: string) {
  cat(pen, pen.look, coat, 'walk', 'happy', pink);
}

// scheme-mode: semantic — bg tints the house, foregrounds for wallpaper and coats
export const windowInWindowSpies: PatternGenerator = {
  name: 'window-in-window-spies',
  displayName: 'Window in Window Spies',
  description:
    'Each spy looks through a window at a spy with a window of his own, and the last one sees the first from behind. A curtain has given one away, and a cat walks through all of them in a straight line.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize');
    const depth = Math.round(getParam(options, paramDefs, 'stepDepth'));
    const spies = getParam(options, paramDefs, 'spies');

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { line, white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 124);
    const [slideX, slideY, firstWall, firstFrame, firstSpy, firstStory] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const spyAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.007);
    const [across, down] = [1.24, 1];
    const [offX, offY] = [slideX * across, slideY * down];

    // Wallpapers change between light and dark, so that each step stands out from the last
    const papers: readonly (readonly [string, string])[] = single
      ? [[by(0.86), by(0.66)], [by(0.3), by(0.46)], [by(0.74), by(0.94)], [by(0.4), by(0.24)]]
      : [
          [t.tone(44, 0.74, 0.8), t.tone(30, 0.58, 0.6)],
          [t.tone(212, 0.32, 0.3), t.tone(205, 0.48, 0.45)],
          [t.tone(8, 0.68, 0.7), t.tone(4, 0.52, 0.5)],
          [t.tone(158, 0.36, 0.3), t.tone(150, 0.52, 0.45)],
          [cream, t.tone(200, 0.66, 0.7)],
          [t.tone(300, 0.36, 0.3), t.tone(305, 0.52, 0.45)],
        ];
    const woods = [white, t.tone(24, 0.42, 0.5), t.gold, cream, t.red, t.tone(196, 0.52, 0.6)];
    const dusk = single ? by(0.12) : near(look, 225, 0.17);
    const moon = lerpColor(white, t.tone(46, 0.84, 0.9), 0.5);
    const house = night ? lerpColor(bg, t.tone(230, 0.4, 0.4), 0.26) : lerpColor(bg, t.tone(24, 0.6, 0.55), 0.42);
    const mortar = lerpColor(house, night ? look.pale : line, night ? 0.08 : 0.13);
    const pink = single ? by(0.62) : near(look, 355, 0.68);
    const coats: readonly Coat[] = [
      { base: t.tone(26, 0.6, 0.66), mark: t.tone(22, 0.4, 0.4), second: white, belly: cream, eye: white, kind: 'tabby' },
      { base: lerpColor(ink, t.brown, 0.25), mark: ink, second: white, belly: white, eye: moon, kind: 'bib' },
      { base: white, mark: lerpColor(ink, t.brown, 0.3), second: t.orange, belly: white, eye: moon, kind: 'patches' },
    ];
    const cloths = single ? [by(0.95), by(0.15), by(0.6)] : [t.red, t.blue, t.gold, t.green, white, t.violet, t.orange, lerpColor(ink, t.blue, 0.3)];

    // Bricks
    pen.flat(house, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const course = 0.09;
    const courses = Math.ceil((halfY + 0.1) / course);
    const bricks = Math.ceil((halfX + 0.1) / 0.24) + 1;
    if (unit * course > 5) for (let i = -courses; i <= courses; i++) {
      pen.line(mortar, 0.008, [-halfX - 0.1, i * course], [halfX + 0.1, i * course]);
      for (let k = -bricks; k <= bricks; k++) pen.line(mortar, 0.008, [(k + (i % 2 ? 0.5 : 0)) * 0.24, i * course], [(k + (i % 2 ? 0.5 : 0)) * 0.24, (i + 1) * course]);
    }

    const spyOf = (seed: Rand, behind: string, far: string): Spy => {
      const own = rolls(seed, 7);
      const coat = distinct(behind, [cloths[Math.floor(own[0] * cloths.length)], ...cloths, ink, look.pale], 105);
      const skin = distinct(coat, [pick(look.skins, own[1]), ...look.skins], 60);
      const hair = distinct(skin, [pick(look.hairs, own[2]), ...look.hairs, ink], 60);
      return {
        skin,
        hair,
        coat,
        trim: distinct(coat, [cloths[Math.floor(own[3] * cloths.length)], ...cloths, look.pale, ink], 90),
        hat: distinct(behind, [distinct(hair, [cloths[Math.floor(own[4] * cloths.length)], ...cloths], 60), ...cloths, ink, look.pale], 80),
        head: Math.floor(own[5] * 7),
        tool: far === '' ? 0 : own[6] < 0.62 ? 0 : own[6] < 0.84 ? 1 : 2,
      };
    };

    /** A room of about one by 0.8, with a window to the next */
    const room = (p: Pen, row: number, col: number, step: number, side: number, trace: (c: Ctx) => void, first: Spy, story: number, cats: boolean) => {
      const place = col + row * 2 + Math.floor(firstWall * papers.length);
      // What is hardly larger than a finger nail ends the row early
      if (step >= depth || (step > 0 && p.pixel < 16)) {
        // Night, and the very first spy from behind
        p.form(dusk, trace);
        p.clip(trace, () => {
          p.disc(moon, side * 0.3, -0.2, 0.11);
          for (const [x, y] of [[-0.36, -0.28], [-0.1, -0.32], [0.08, -0.16], [-0.3, -0.02], [0.4, 0.06]]) p.disc(moon, x * side, y, 0.016);
          p.at(-side * 0.04, 0.42, 0.62, (q) => spyFromBehind(q, first), 0, side < 0, 0.03);
        });
        return;
      }
      const [wall, mark] = papers[wrap(place + step, papers.length)];
      const own = rolls(cellAt(row, col, step), 4);
      // Paper and cats would only be noise here, and they take time
      const tiny = step > 0 && p.pixel < 36;
      p.form(wall, trace);
      p.clip(trace, () => {
        const kind = [8, 3, 1, 2, 5, 11, 9, 4, 13, 0][wrap(place * 3 + step * 4, 10)];
        if (!tiny) ornament(p, kind, mark, mark, [-0.58, -0.46, 0.58, 0.34], kind === 0 || kind === 8 ? 0.12 : 0.15);
        const floor = lerpColor(wall, line, 0.42);
        p.flat(floor, -0.6, 0.3, 1.2, 0.2);
        p.flat(lerpColor(wall, white, 0.4), -0.6, 0.27, 1.2, 0.035);

        const [wx, wy, share] = [side * 0.13, -0.045, 0.6];
        const next = windowShape(wrap(place * 2 + step + 1 + Math.floor(firstFrame * FRAMES), FRAMES), 0.5, 0.39);
        const wood = distinct(wall, [woods[wrap(place + step * 2 + 1, woods.length)], ...woods, ink], 80);
        p.at(wx, wy, share, (q) => {
          q.form(deep(look, wood, 0.1), next, 0.13, deep(look, wood, 0.72));
          q.form(wood, next, 0.105, wood);
          room(q, row, col, step + 1, -side, next, first, story, cats);
          q.stroke(deep(look, wood, 0.6), 0.012, next);
          q.box(wood, -0.6, 0.37, 1.2, 0.08, 0.02);
        });

        const tint = cloths[wrap(place + step + 2, cloths.length)];
        if (story === 1 && step === 1) {
          // The curtain is not empty
          const curtain = distinct(wall, [tint, ...cloths], 95);
          const cx = -side * 0.34;
          p.blob(curtain, [[cx - 0.13, -0.42], [cx + 0.13, -0.42], [cx + side * 0.13, -0.14], [cx + side * 0.2, 0.02], [cx + side * 0.14, 0.34], [cx, 0.36], [cx - side * 0.16, 0.34], [cx - side * 0.14, -0.1]]);
          for (const k of [-0.06, 0.02, 0.09]) p.curve(deep(look, curtain, 0.32), 0.014, [[cx + k, -0.4], [cx + k + side * 0.03, -0.02], [cx + k, 0.32]]);
          p.at(cx + side * 0.17, -0.06, 0.2, (q) => {
            q.poly(ink, [[0, -0.22], [0.5, -0.32], [0.5, 0], [0, 0]]);
            q.poly(lerpColor(ink, white, 0.16), [[0, -0.02], [0.52, -0.08], [0.52, 0.28], [0, 0.2]]);
            q.ball(moon, 0.52, 0.1, 0.06, 0.17);
          }, 0, side < 0, 0.05);
          for (const k of [-0.05, 0.06]) p.form(ink, (c) => c.ellipse(cx + k + side * 0.02, 0.38, 0.055, 0.045, 0, Math.PI, TAU));
        } else if (step === 0 || own[0] <= spies) {
          const spy = step === 0 ? first : spyOf(spyAt(row, col, step), wall, 'far');
          p.at(-side * 0.285, 0.33, 0.36, (q) => spyFromBehind(q, spy), 0, side < 0, 0.034);
        } else {
          // Nobody at home, only a plant
          p.at(-side * 0.34, 0.36, 0.26, (q) => {
            for (const turn of [-0.8, -0.3, 0.25, 0.75]) q.limb(t.green, [[0, -0.36], [turn * 0.6, -0.9], [turn * 1.1, -1.1 + Math.abs(turn) * 0.4]], [0.04, 0.13, 0.02]);
            q.poly(t.red, [[-0.28, -0.4], [0.28, -0.4], [0.2, 0], [-0.2, 0]]);
          }, 0, false, 0.04);
        }
        if (cats && !tiny) p.at(side * (0.3 - (step % 2) * 0.06), 0.385, 0.2, (q) => strayCat(q, coats[wrap(place, 3)], pink), 0, side > 0, 0.035);
      });
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.6 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 0.7 < halfX; col++) {
        const place = col + row * 2;
        const story = wrap(place + Math.floor(firstStory * 3), 3);
        const wood = distinct(house, [woods[wrap(place + 3, woods.length)], ...woods, ink], 70);
        const shape = windowShape(wrap(place * 2 + Math.floor(firstFrame * FRAMES), FRAMES), 0.5, 0.39);
        const paper = papers[wrap(place + Math.floor(firstWall * papers.length), papers.length)][0];
        const first = spyOf(spyAt(row, col, 0, Math.floor(firstSpy * 9)), paper, '');
        pen.at(shift + col * across, row * down + offY, windowSize * 1.06, (p) => {
          p.form(deep(look, wood, 0.72), shape, 0.13, deep(look, wood, 0.72));
          p.form(wood, shape, 0.11, wood);
          room(p, row, col, 0, wrap(place, 2) ? 1 : -1, shape, first, story, story === 0);
          p.stroke(deep(look, wood, 0.6), 0.01, shape);
          p.box(wood, -0.59, 0.385, 1.18, 0.075, 0.02);
        });
      }
    }
    ctx.restore();
  },
};
