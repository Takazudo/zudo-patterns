import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'otterSize', label: 'Otter Size', min: 0.82, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'plaidPlans', label: 'Plaid Plans', min: 1, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'scarfLength', label: 'Scarf Length', min: 1, max: 11, step: 1, defaultValue: 4 },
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

type Kind = 'human' | 'cat' | 'dog' | 'mouse' | 'hare' | 'wolf' | 'fox' | 'bear' | 'pig' | 'goat' | 'hen' | 'frog' | 'sheep' | 'donkey' | 'otter' | 'owl';

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Animals ─────────

interface Build {
  ears: 'point' | 'round' | 'long' | 'flop' | 'small' | 'side' | 'none';
  /** How far the muzzle sticks out, and how thick it is */
  snout: number;
  thick: number;
  nose: number;
  tail: 'thin' | 'bush' | 'puff' | 'curl' | 'none' | 'stub' | 'tuft';
}
const BUILDS: Record<Exclude<Kind, 'human'>, Build> = {
  cat: { ears: 'point', snout: 0.16, thick: 0.4, nose: 0.1, tail: 'thin' },
  dog: { ears: 'flop', snout: 0.62, thick: 0.42, nose: 0.2, tail: 'stub' },
  mouse: { ears: 'round', snout: 0.55, thick: 0.24, nose: 0.13, tail: 'thin' },
  hare: { ears: 'long', snout: 0.32, thick: 0.4, nose: 0.12, tail: 'puff' },
  wolf: { ears: 'point', snout: 0.86, thick: 0.34, nose: 0.17, tail: 'bush' },
  fox: { ears: 'point', snout: 0.8, thick: 0.24, nose: 0.14, tail: 'bush' },
  bear: { ears: 'small', snout: 0.5, thick: 0.42, nose: 0.2, tail: 'puff' },
  pig: { ears: 'flop', snout: 0.42, thick: 0.36, nose: 0, tail: 'curl' },
  goat: { ears: 'side', snout: 0.7, thick: 0.38, nose: 0.12, tail: 'puff' },
  hen: { ears: 'none', snout: 0, thick: 0, nose: 0, tail: 'none' },
  frog: { ears: 'none', snout: 0.2, thick: 0.5, nose: 0, tail: 'none' },
  sheep: { ears: 'side', snout: 0.56, thick: 0.4, nose: 0.12, tail: 'puff' },
  donkey: { ears: 'long', snout: 0.95, thick: 0.44, nose: 0, tail: 'tuft' },
  otter: { ears: 'small', snout: 0.3, thick: 0.46, nose: 0.17, tail: 'thin' },
  owl: { ears: 'none', snout: 0, thick: 0, nose: 0, tail: 'none' },
};

/** A head with a radius of one, from the front (0) or looking to the right (1) */
function beastHead(pen: Pen, kind: Exclude<Kind, 'human'>, coat: string, mark: string, face: number, mood: Mood = 'smile') {
  const { look } = pen;
  const { ears, snout, thick, nose } = BUILDS[kind];
  const front = face === 0;
  const dark = distinct(coat, [look.ink, look.pale], 90);
  const inner = lerpColor(mark, look.single ? coat : near(look, 5, 0.6), 0.35);
  const shade = deep(look, coat, 0.2);
  const gold = near(look, 42, 0.68);
  const sides = front ? [-1, 1] : [-1, 0.35];
  // Ears that stand behind the head
  for (const s of sides) {
    const x = front ? s * 0.6 : s * 0.5 - 0.1;
    if (ears === 'point') {
      const lean = front ? s * 0.22 : -0.12;
      pen.at(x, -0.62, 1, (p) => {
        p.poly(coat, [[-0.42, 0.2], [0, -0.86], [0.42, 0.2]]);
        p.facet(inner, [-0.2, 0.1], [0, -0.54], [0.2, 0.1]);
      }, lean);
    } else if (ears === 'round') {
      pen.ball(coat, front ? s * 0.92 : s * 0.4 - 0.36, -0.82, 0.62);
      pen.disc(inner, front ? s * 0.92 : s * 0.4 - 0.36, -0.8, 0.38);
    } else if (ears === 'small') {
      pen.ball(coat, front ? s * 0.76 : s * 0.4 - 0.2, -0.72, 0.32);
      pen.disc(inner, front ? s * 0.76 : s * 0.4 - 0.2, -0.7, 0.17);
    } else if (ears === 'long') pen.at(front ? s * 0.4 : s * 0.36 - 0.24, -0.72, 1, (p) => {
      p.blob(coat, [[-0.24, 0.1], [-0.3, -0.8], [0, -1.6], [0.3, -0.8], [0.24, 0.1]]);
      p.disc(inner, 0, -0.76, 0.12, 0.56);
    }, front ? s * 0.2 : -0.3 + s * 0.16);
    else if (ears === 'side' && (front || s < 0)) pen.at(front ? s * 0.86 : -0.5, -0.3, 1, (p) => p.ball(coat, 0, 0, 0.5, 0.2), front ? s * 0.3 : 0.9);
  }
  if (kind === 'goat') for (const s of sides) pen.limb(gold, front ? [[s * 0.34, -0.8], [s * 0.5, -1.4], [s * 0.9, -1.7]] : [[s * 0.3, -0.8], [s * 0.3 - 0.3, -1.5], [s * 0.3 - 0.86, -1.6]], [0.2, 0.15, 0.05]);
  if (kind === 'hen') for (const [x, r] of [[-0.3, 0.3], [0.06, 0.36], [0.42, 0.28]]) pen.ball(near(look, 5, 0.42), x, -0.98, r);
  if (kind === 'owl') for (const s of front ? [-1, 1] : [-0.6, 0.5]) pen.poly(coat, [[s * 0.9, -0.5], [s * 0.98, -1.3], [s * 0.3, -0.86]]);
  if (kind === 'wolf') pen.poly(mark, front
    ? [[-0.8, -0.3], [-1.32, 0.2], [-1.04, 0.3], [-1.16, 0.74], [-0.76, 0.7], [-0.6, 1.14], [0, 0.96], [0.6, 1.14], [0.76, 0.7], [1.16, 0.74], [1.04, 0.3], [1.32, 0.2], [0.8, -0.3]]
    : [[-0.6, -0.5], [-1.3, -0.1], [-1.06, 0.14], [-1.3, 0.6], [-0.9, 0.62], [-0.76, 1.1], [-0.2, 0.9], [0.3, 0.8]]);
  // Head and muzzle
  const muzzle = kind === 'wolf' || kind === 'fox' || kind === 'bear' || kind === 'cat' || kind === 'otter' || kind === 'donkey' || kind === 'pig' || kind === 'hare' ? mark : coat;
  if (!front && snout > 0) {
    const path: Dot[] = [[0.3, 0.26], [0.72 + snout, 0.34]];
    const wide = [0.6, thick * 0.78];
    pen.limb(coat, path, wide);
    pen.ball(coat, 0, 0, 1, 0.96);
    pen.limb(coat, path, wide, 0);
    if (muzzle !== coat) pen.limb(muzzle, [[0.62, 0.4], [0.7 + snout, 0.36]], [thick * 0.72, thick * 0.7], 0);
  } else pen.ball(coat, 0, 0, front && kind === 'mouse' ? 0.88 : 1, 0.96);
  if (kind === 'sheep') for (const [x, y] of [[-0.66, -0.6], [-0.24, -0.92], [0.26, -0.92], [front ? 0.66 : 0.6, -0.62], [0, -0.62]]) pen.ball(mark, x, y, 0.36);
  if (kind === 'donkey' || kind === 'wolf') pen.facet(shade, [front ? -0.26 : -0.4, -0.94], [front ? 0 : -0.1, front ? -0.2 : -0.6], [front ? 0.26 : 0.4, -0.94]);
  if (kind === 'owl') for (const s of front ? [-1, 1] : [0.1, 1]) pen.disc(mark, front ? s * 0.42 : s * 0.5, -0.06, 0.44);
  if (front && snout > 0) {
    if (kind === 'frog') pen.disc(mark, 0, 0.56, 0.72, 0.36);
    else {
      const [w, y] = [0.34 + thick * 0.5, 0.34 + snout * 0.12];
      pen.disc(muzzle === coat ? light(look, coat, 0.24) : muzzle, 0, y, w, kind === 'donkey' || kind === 'goat' ? 0.56 : 0.4);
    }
  }
  // Ears that hang in front
  if (ears === 'flop') for (const s of front ? [-1, 1] : [-1]) {
    const x = front ? s * 0.84 : -0.4;
    if (kind === 'pig') pen.poly(shade, [[x - 0.3, -0.76], [x + 0.36, -0.86], [x + (front ? s * 0.2 : 0.3), -0.2]]);
    else pen.blob(shade, [[x - 0.2, -0.74], [x + 0.24, -0.66], [x + 0.34 + (front ? s * 0.1 : 0), 0.3], [x, 0.72], [x - 0.34 + (front ? s * 0.1 : 0), 0.3]]);
  }
  // Eyes
  const [cx, gap, ey] = front ? [0, kind === 'owl' ? 0.42 : 0.4, kind === 'frog' ? -0.72 : -0.1] : [0.34, 0.2, kind === 'frog' ? -0.72 : -0.16];
  for (const s of front ? [-1, 1] : kind === 'frog' || kind === 'owl' ? [-1, 1] : [1]) {
    const x = cx + s * gap;
    if (kind === 'frog') pen.ball(coat, x * 1.2, ey, 0.34);
    const shown = kind === 'frog' ? x * 1.2 : x;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.12, shown, ey + (mood === 'sleep' ? -0.06 : 0.08), 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(kind === 'owl' ? look.ink : dark, shown, ey, 0.12, 0.16);
  }
  // Nose, beak and mouth
  const tip = distinct(muzzle, [look.ink, look.pale], 90);
  if (kind === 'hen' || kind === 'owl') {
    const big = kind === 'hen' ? 1 : 0.7;
    if (front) pen.poly(gold, [[-0.22 * big, 0.1], [0.22 * big, 0.1], [0, 0.1 + 0.5 * big]]);
    else if (mood === 'open' || mood === 'laugh') {
      pen.poly(gold, [[0.86, 0.02], [1.5, -0.14], [0.92, 0.26]]);
      pen.poly(gold, [[0.86, 0.3], [1.36, 0.54], [0.8, 0.52]]);
    } else pen.poly(gold, [[0.86, -0.02], [0.96 + 0.5 * big, 0.2], [0.84, 0.42]]);
    if (kind === 'hen') pen.ball(near(look, 5, 0.42), front ? 0 : 0.84, front ? 0.84 : 0.76, 0.15, 0.24);
    return;
  }
  if (front) {
    const y = 0.2 + snout * 0.1;
    if (kind === 'pig') {
      pen.ball(inner, 0, 0.32, 0.36, 0.28);
      for (const s of [-1, 1]) pen.disc(tip, s * 0.13, 0.32, 0.06, 0.1);
    } else if (nose > 0) pen.disc(tip, 0, y, nose * 1.1, nose * 0.8);
    else for (const s of [-1, 1]) pen.disc(tip, s * 0.16, y + 0.2, 0.06, 0.09);
    if (mood === 'open') pen.disc(tip, 0, y + 0.42, 0.18, 0.2);
    else if (mood === 'laugh') pen.form(tip, (c) => {
      c.moveTo(-0.28, y + 0.24);
      c.quadraticCurveTo(0, y + 0.3, 0.28, y + 0.24);
      c.quadraticCurveTo(0, y + 0.8, -0.28, y + 0.24);
    }, 0);
    else if (kind === 'frog') pen.arc(tip, 0.1, 0, 0.1, 0.62, 0.22 * Math.PI, 0.78 * Math.PI);
    else for (const s of [-1, 1]) pen.arc(tip, 0.09, s * 0.14, y + 0.2, 0.14, s > 0 ? 0.1 : 0.2, s > 0 ? Math.PI - 0.2 : Math.PI - 0.1);
  } else {
    const end = 0.72 + snout + thick * 0.6;
    if (kind === 'pig') {
      pen.ball(inner, end, 0.32, 0.14, 0.32);
      pen.disc(tip, end + 0.02, 0.3, 0.05, 0.09);
    } else if (nose > 0) pen.disc(tip, end, 0.18, nose * 1.15, nose * 0.95);
    else pen.disc(tip, end - 0.12, 0.22, 0.07, 0.1);
    if (mood === 'open' || mood === 'laugh') pen.form(tip, (c) => {
      c.moveTo(end - 0.1, 0.46);
      c.lineTo(end - 0.62, 0.52);
      c.quadraticCurveTo(end - 0.44, 0.94, end - 0.18, 0.78);
      c.closePath();
    }, 0);
    else pen.curve(tip, 0.09, [[end - 0.1, 0.5], [end - 0.34, 0.58], [end - 0.62, 0.48]]);
  }
  if (kind === 'goat') pen.poly(mark, front ? [[-0.2, 0.86], [0.2, 0.86], [0, 1.5]] : [[0.9, 0.62], [1.26, 0.6], [1, 1.3]]);
}

// ── Checks ─────────

const PLAIDS = 10;
/** Fills a rectangle with a checked cloth of three colours. `s` is the size of one check. */
function plaid(pen: Pen, plan: number, [a, b, c]: readonly [string, string, string], s: number, x: number, y: number, w: number, h: number) {
  const { ctx } = pen;
  const [i0, i1] = [Math.floor(x / s), Math.ceil((x + w) / s)];
  const [j0, j1] = [Math.floor(y / s), Math.ceil((y + h) / s)];
  const fill = (color: string, trace: () => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace();
    ctx.fill();
  };
  const columns = (from: number, wide: number, every = 1) => {
    for (let i = i0; i < i1; i++) if (wrap(i, every) === 0) ctx.rect((i + from) * s, y, wide * s, h);
  };
  const rows = (from: number, wide: number, every = 1) => {
    for (let j = j0; j < j1; j++) if (wrap(j, every) === 0) ctx.rect(x, (j + from) * s, w, wide * s);
  };
  const crossings = (from: number, wide: number) => {
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) ctx.rect((i + from) * s, (j + from) * s, wide * s, wide * s);
  };
  const half = lerpColor(a, b, 0.5);
  fill(a, () => ctx.rect(x, y, w, h));
  if (plan === 0 || plan === 1 || plan === 6) {
    const wide = plan === 1 ? 0.62 : 0.5;
    fill(half, () => columns(0, wide));
    fill(half, () => rows(0, wide));
    fill(b, () => crossings(0, wide));
    if (plan !== 0) {
      const at = plan === 1 ? 0.26 : 0.7;
      fill(c, () => columns(at, 0.1));
      fill(c, () => rows(at, 0.1));
    }
  } else if (plan === 2) {
    fill(b, () => columns(0.1, 0.13));
    fill(b, () => rows(0.1, 0.13));
    fill(c, () => columns(0.6, 0.06));
    fill(c, () => rows(0.6, 0.06));
  } else if (plan === 3) fill(b, () => {
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) if (wrap(i + j, 2)) ctx.rect(i * s, j * s, s, s);
  });
  else if (plan === 4) {
    fill(b, () => {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (wrap(i + j, 2)) {
        ctx.moveTo(i * s, (j - 1) * s);
        ctx.lineTo((i + 1) * s, j * s);
        ctx.lineTo(i * s, (j + 1) * s);
        ctx.lineTo((i - 1) * s, j * s);
        ctx.closePath();
      }
    });
    for (let i = i0 - (j1 - j0) - 2; i <= i1 + (j1 - j0) + 2; i++) if (wrap(i, 2)) for (const d of [-1, 1]) pen.line(c, s * 0.07, [i * s, (j0 - 1) * s], [(i + d * (j1 - j0 + 2)) * s, (j1 + 1) * s]);
  } else if (plan === 5) fill(b, () => {
    // Broken checks with four teeth
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) for (const [k, [px, py]] of [[0, 0], [0.5, 0], [1, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.5], [0.75, 0.75], [0.5, 1], [0.5, 0.75], [0.25, 0.5], [0, 0.5], [0.25, 0.25]].entries()) {
      if (k === 0) ctx.moveTo((i + px) * s, (j + py) * s);
      else ctx.lineTo((i + px) * s, (j + py) * s);
    }
  });
  else if (plan === 7) {
    fill(b, () => columns(0, 0.34));
    fill(c, () => columns(0.6, 0.12));
    fill(lerpColor(b, c, 0.5), () => rows(0.42, 0.2));
  } else if (plan === 8) {
    fill(half, () => columns(0, 0.18));
    fill(half, () => columns(0.3, 0.18));
    fill(b, () => rows(0, 0.18));
    fill(b, () => rows(0.3, 0.18));
    fill(c, () => crossings(0.68, 0.16));
  } else {
    fill(b, () => rows(0, 0.42));
    fill(c, () => {
      for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) ctx.rect((i + 0.25 + (wrap(j, 2) ? 0.5 : 0)) * s, (j + 0.42) * s, s * 0.3, s * 0.58);
    });
  }
}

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

interface Sea {
  water: string;
  dark: string;
  foam: string;
  red: string;
  gold: string;
  pool: readonly string[];
  coats: readonly (readonly [string, string])[];
}
interface Cloth {
  plan: number;
  colors: readonly [string, string, string];
}

const CHAIN = 11;
/** One round of a row: a chain, a seal, two who are tied together, a sailor */
const ROUND = CHAIN + 4;
const STEP = 1.2;
const ROW = 2.62;

/** A band of cloth along a smooth line. The checks follow the line. */
function ribbon(pen: Pen, { plan, colors }: Cloth, points: readonly Dot[], half: number, fringe = true) {
  const { ctx, look } = pen;
  const steps = pen.pixel > 80 ? 7 : 4;
  const spots = sampleLimb(points, [half], steps);
  const edge = deep(look, colors[0], 0.74);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  if (fringe) for (const [end, way] of [[0, -1], [last, 1]] as const) pen.at(spots[end][0], spots[end][1], 1, (p) => {
    for (let k = 0; k < 5; k++) p.line(edge, 0.075, [0, (k - 2) * half * 0.42], [way * 0.13, (k - 2) * half * 0.48]);
    for (let k = 0; k < 5; k++) p.line(colors[k % 2 ? 1 : 0], 0.045, [0, (k - 2) * half * 0.42], [way * 0.13, (k - 2) * half * 0.48]);
  }, heading[end]);
  pen.limb(edge, points, [half + pen.rim * 0.5], 0);
  let run = 0;
  for (let i = 0; i < last; i++) {
    const [[x0, y0], [x1, y1]] = [spots[i], spots[i + 1]];
    const long = Math.hypot(x1 - x0, y1 - y0);
    const from = run;
    run += long;
    ctx.save();
    ctx.translate(x0, y0);
    ctx.rotate(Math.atan2(y1 - y0, x1 - x0));
    ctx.beginPath();
    // A little too long on both sides, so that a bend has no gaps
    ctx.rect(-half * 0.3, -half, long + half * 0.6, half * 2);
    ctx.clip();
    ctx.translate(-from, -half);
    plaid(pen, plan, colors, half * (plan === 3 || plan === 9 ? 0.67 : plan === 4 || plan === 5 ? 1 : 1.02), from - half * 0.3, 0, long + half * 0.6, half * 2);
    ctx.restore();
  }
}

/** The body of an otter on its back, seen from above: neck at 0, feet at about 1.4 */
function otterBody(pen: Pen, coat: string, mark: string, sway: number) {
  const { look } = pen;
  const dim = deep(look, coat, 0.24);
  pen.limb(dim, [[0, 1], [sway * 0.5, 1.4], [sway * 0.9, 1.72]], [0.16, 0.13, 0.05]);
  for (const s of [-1, 1]) {
    pen.blob(dim, [[s * 0.12, 1.06], [s * 0.3, 1.02], [s * 0.44, 1.3], [s * 0.36, 1.48], [s * 0.22, 1.42]]);
    for (const k of [0, 1]) pen.line(deep(look, coat, 0.6), 0.02, [s * (0.29 + k * 0.07), 1.34], [s * (0.31 + k * 0.07), 1.43]);
  }
  pen.blob(coat, [[0, -0.1], [0.26, 0.02], [0.38, 0.42], [0.36, 0.9], [0.18, 1.2], [-0.18, 1.2], [-0.36, 0.9], [-0.38, 0.42], [-0.26, 0.02]]);
  pen.blob(mark, [[0, 0.14], [0.2, 0.24], [0.26, 0.6], [0.2, 0.98], [0, 1.08], [-0.2, 0.98], [-0.26, 0.6], [-0.2, 0.24]], 0);
}

const paw = (pen: Pen, coat: string, from: Dot, to: Dot, bend: number) => {
  pen.limb(coat, [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + bend], to], [0.1, 0.085, 0.08]);
};

/** Head of an otter with whiskers */
function face(pen: Pen, sea: Sea, coat: string, mark: string, x: number, y: number, mood: Mood, nod: number) {
  pen.at(x, y, 0.35, (p) => {
    beastHead(p, 'otter', coat, mark, 0, mood);
    for (const s of [-1, 1]) for (const k of [0, 1]) p.line(distinct(coat, [p.look.ink, p.look.pale], 90), 0.05, [s * 0.5, 0.42 + k * 0.14], [s * 0.94, 0.36 + k * 0.24]);
    if (mood === 'smile') for (const s of [-1, 1]) p.disc(lerpColor(coat, sea.red, 0.45), s * 0.66, 0.2, 0.16, 0.12);
  }, nod, false, 0.1);
}

/** What lies on a belly */
function snack(pen: Pen, sea: Sea, kind: number, coat: string, mark: string) {
  const { look } = pen;
  if (kind === 0) {
    // A child, asleep
    pen.blob(coat, [[0, 0.5], [0.15, 0.62], [0.16, 0.86], [0, 0.96], [-0.16, 0.86], [-0.15, 0.62]]);
    pen.at(0, 0.5, 0.2, (p) => beastHead(p, 'otter', coat, mark, 0, 'sleep'), 0.2, false, 0.12);
  } else if (kind === 1) {
    // A scallop
    pen.form(sea.red, (c) => {
      c.moveTo(-0.05, 0.86);
      for (let k = 0; k < 5; k++) c.arc((k - 2) * 0.09, 0.6 + Math.abs(k - 2) * 0.03, 0.065, Math.PI, TAU);
      c.lineTo(0.05, 0.86);
      c.closePath();
    });
    for (const k of [-1, 0, 1]) pen.line(light(look, sea.red, 0.6), 0.024, [k * 0.02, 0.8], [k * 0.1, 0.62]);
  } else if (kind === 2) {
    const star = Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.09 : 0.21, (k * Math.PI) / 5 - 1.4, 0, 0.7));
    pen.poly(sea.gold, star);
    for (let k = 0; k < 5; k++) pen.disc(deep(look, sea.gold, 0.34), ...polar(0.1, (k * TAU) / 5 - 1.4, 0, 0.7), 0.02);
  } else if (kind === 3) {
    // A crab that has found something small to wear as well
    for (const s of [-1, 1]) {
      pen.line(sea.red, 0.035, [s * 0.12, 0.74], [s * 0.24, 0.82]);
      pen.line(sea.red, 0.035, [s * 0.12, 0.68], [s * 0.26, 0.7]);
      pen.ball(sea.red, s * 0.2, 0.56, 0.06);
    }
    pen.ball(sea.red, 0, 0.7, 0.16, 0.11);
    for (const s of [-1, 1]) pen.disc(look.pale, s * 0.05, 0.64, 0.034);
    for (const s of [-1, 1]) pen.disc(look.ink, s * 0.05, 0.64, 0.016);
  } else if (kind === 4) {
    // A cup of something hot
    pen.arc(look.pale, 0.04, 0.16, 0.72, 0.07, -1.4, 1.4);
    pen.box(look.pale, -0.14, 0.6, 0.29, 0.24, [0.02, 0.02, 0.1, 0.1]);
    pen.disc(near(look, 26, 0.34), 0.005, 0.62, 0.11, 0.03);
    for (const k of [-1, 1]) pen.curve(sea.foam, 0.03, [[k * 0.06, 0.54], [k * 0.06 + 0.03, 0.47], [k * 0.06 - 0.02, 0.4]]);
  }
}

// scheme-mode: semantic — the sea is the palette's blue, all foregrounds weave the scarves
export const plaidScarfOtters: PatternGenerator = {
  name: 'plaid-scarf-otters',
  displayName: 'Plaid Scarf Otters',
  description:
    'Otters hold hands so that they do not drift apart, and now they have scarves: one is long enough for eleven, one was a sail, two have tied themselves together for good, and a seal would like one too.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const otterSize = getParam(options, paramDefs, 'otterSize');
    const plaidPlans = Math.round(getParam(options, paramDefs, 'plaidPlans'));
    const scarfLength = Math.round(getParam(options, paramDefs, 'scarfLength'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.178, 44);
    const [slideX, slideY, firstPlan, firstTone, sailTone] = rolls(forkRand(rand), 5);
    const otterAt = forkPlaces(rand);
    const waveAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.032);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const water = single ? by(night ? 0.22 : 0.74) : lerpColor(near(look, 205, night ? 0.36 : 0.66), bg, night ? 0.1 : 0.2);
    const pool = poolOf(look, night ? [0.56, 0.7, 0.44] : [0.46, 0.6, 0.34]);
    const brown = single ? by(night ? 0.52 : 0.3) : near(look, 24, 0.34);
    const sea: Sea = {
      water,
      dark: deep(look, water, night ? 0.34 : 0.16),
      foam: light(look, water, night ? 0.24 : 0.5),
      red: single ? by(night ? 0.8 : 0.56) : near(look, 8, 0.5),
      gold: single ? by(0.9) : near(look, 44, 0.72),
      pool,
      coats: [
        [brown, light(look, brown, 0.56)],
        [deep(look, brown, 0.32), light(look, brown, 0.42)],
        [light(look, brown, 0.22), light(look, brown, 0.72)],
      ],
    };
    const clothOf = (n: number): Cloth => {
      const start = Math.floor(firstTone * pool.length);
      const base = distinct(water, [pool[wrap(n * 3 + start, pool.length)], ...pool, pale, ink], 70);
      const second = distinct(base, [pool[wrap(n * 5 + 2 + start, pool.length)], ...pool, pale, ink], 80);
      return {
        plan: wrap(n * 3 + Math.floor(firstPlan * PLAIDS), PLAIDS) % plaidPlans,
        colors: [n % 3 === 1 ? pale : base, second, distinct(n % 3 === 1 ? pale : base, [n % 2 ? sea.gold : pale, ink, pale], 90)],
      };
    };

    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * STEP * ROUND, (slideY - 0.5) * ROW];
    const size = otterSize;

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; row * ROW + offY < halfY + 0.8; row++) {
      const top = row * ROW + offY;
      if (top + 2.9 < -halfY) continue;
      const shift = offX + row * STEP * 6.4;
      const swell = (x: number) => Math.sin(x * 0.62 + row * 2.1) * 0.2;
      const lean = (x: number) => Math.cos(x * 0.62 + row * 2.1) * 0.12;
      const [c0, c1] = [Math.floor((-halfX - shift) / STEP) - 1, Math.ceil((halfX - shift) / STEP) + 1];
      const spot = (col: number): Dot => {
        const x = (col + 0.5) * STEP + shift;
        return [x, top + 0.62 + swell(x)];
      };

      // Waves, broad and flat
      for (let col = Math.floor(c0 / 2); col <= c1 / 2; col++) {
        const [a, b, c] = rolls(waveAt(row, col), 3);
        const x = (col * 2 + a * 1.2) * STEP + shift;
        const y = top + 2.3 + b * 0.34 + swell(x);
        pen.curve(c < 0.5 ? sea.foam : sea.dark, 0.07, [[x - 0.7, y + 0.1], [x - 0.3, y - 0.05], [x + 0.1, y + 0.08], [x + 0.5, y - 0.05], [x + 0.8, y + 0.06]]);
        pen.curve(c < 0.5 ? sea.dark : sea.foam, 0.07, [[x + 0.2, y + 0.28], [x + 0.5, y + 0.17], [x + 0.9, y + 0.28]]);
      }

      const seat = (col: number) => wrap(col, ROUND);
      const heads: (() => void)[] = [];
      for (let col = c0; col <= c1; col++) {
        const [a, b, c, d, e] = rolls(otterAt(row, col), 5);
        const place = seat(col);
        const [x, y] = spot(col);
        const [coat, mark] = pick(sea.coats, a);
        const turn = lean(x);
        // The ring of water around everybody
        if (place !== CHAIN + 3) {
          pen.ball(sea.dark, x, y + 0.6 * size, 0.62 * size, 0.98 * size, turn, 0);
          pen.stroke(sea.foam, 0.05, (k) => k.ellipse(x, y + 0.6 * size, 0.62 * size, 0.98 * size, turn, 0.35, 2.7));
        }
        if (place === CHAIN) {
          // The seal, who has none
          const gray = single ? by(night ? 0.66 : 0.44) : lerpColor(near(look, 215, 0.5), by(0.5), 0.6);
          const pup = light(look, gray, 0.4);
          pen.at(x, y + 0.5, size, (p) => {
            p.blob(gray, [[0, -0.7], [0.36, -0.4], [0.5, 0.2], [0.34, 0.72], [-0.34, 0.72], [-0.5, 0.2], [-0.36, -0.4]]);
            p.disc(pup, 0, 0.36, 0.26, 0.34);
            for (const s of [-1, 1]) p.blob(deep(look, gray, 0.2), [[s * 0.4, 0.02], [s * 0.7, 0.3], [s * 0.62, 0.5], [s * 0.34, 0.34]]);
            for (const [dx, dy] of [[-0.24, -0.04], [0.28, 0.08], [0.12, -0.2]]) p.disc(deep(look, gray, 0.24), dx, dy, 0.045);
            for (const s of [-1, 1]) p.disc(ink, s * 0.17, -0.3, 0.085, 0.1);
            for (const s of [-1, 1]) p.disc(pale, s * 0.17 + 0.03, -0.34, 0.03);
            for (const s of [-1, 1]) p.line(ink, 0.035, [s * 0.1, -0.5], [s * 0.24, -0.46]);
            for (const s of [-1, 1]) p.ball(pup, s * 0.09, -0.1, 0.11, 0.09);
            p.disc(ink, 0, -0.18, 0.07, 0.05);
            for (const s of [-1, 1]) for (const k of [0, 1]) p.line(ink, 0.018, [s * 0.14, -0.1 + k * 0.05], [s * 0.36, -0.14 + k * 0.1]);
          });
          pen.disc(sea.dark, x, y + 1.24 * size, 0.6 * size, 0.2 * size);
          pen.curve(sea.foam, 0.06, [[x - 0.6 * size, y + 1.1 * size], [x - 0.2, y + 1.22 * size], [x + 0.2, y + 1.1 * size], [x + 0.6 * size, y + 1.2 * size]]);
          // It thinks of a scarf
          pen.disc(pale, x + 0.34, y - 0.44, 0.05);
          pen.disc(pale, x + 0.44, y - 0.58, 0.08);
          pen.ball(pale, x + 0.72, y - 0.86, 0.36, 0.26);
          ribbon(pen, clothOf(col + row * 2), [[x + 0.52, y - 0.94], [x + 0.7, y - 0.8], [x + 0.92, y - 0.92]], 0.08);
          continue;
        }
        if (place === CHAIN + 3) {
          // This scarf was a sail and still is one
          const cloth = clothOf(Math.floor(sailTone * 9) + row);
          const tub = near(look, 22, 0.36);
          pen.at(x, y + 1.1, size, (p) => {
            p.ball(sea.dark, 0, 0.24, 0.86, 0.24, 0, 0);
            p.box(single ? by(0.36) : near(look, 26, 0.32), -0.03, -1.72, 0.07, 1.8);
            const sail = (k: Ctx) => {
              k.moveTo(0.06, -1.7);
              k.quadraticCurveTo(0.76, -1.2, 0.7, -0.46);
              k.quadraticCurveTo(0.4, -0.36, 0.06, -0.44);
              k.closePath();
            };
            p.form(cloth.colors[0], sail);
            p.clip(sail, () => plaid(p, cloth.plan, cloth.colors, 0.26, 0, -1.75, 0.8, 1.4));
            p.poly(cloth.colors[1], [[-0.02, -1.72], [-0.34, -1.62], [-0.02, -1.5]]);
            p.at(-0.3, -0.2, 1, (q) => {
              q.blob(coat, [[0, -0.24], [0.2, -0.06], [0.2, 0.4], [-0.2, 0.4], [-0.2, -0.06]]);
              face(q, sea, coat, mark, 0, -0.38, 'laugh', -0.08);
              paw(q, coat, [0.14, 0], [0.34, -0.2], 0.08);
            });
            p.form(tub, (k) => {
              k.moveTo(-0.84, -0.06);
              k.lineTo(0.84, -0.06);
              k.quadraticCurveTo(0.7, 0.4, 0.4, 0.4);
              k.lineTo(-0.4, 0.4);
              k.quadraticCurveTo(-0.7, 0.4, -0.84, -0.06);
            });
            p.line(light(look, tub, 0.3), 0.05, [-0.76, 0.06], [0.76, 0.06]);
            p.curve(sea.foam, 0.07, [[-0.9, 0.36], [-0.5, 0.46], [-0.1, 0.36], [0.3, 0.46], [0.86, 0.34]]);
          });
          continue;
        }
        const pair = place > CHAIN;
        const near2 = pair ? (place === CHAIN + 1 ? 0.14 : -0.14) : 0;
        const kind = pair ? 5 : Math.floor(b * 8);
        pen.at(x + near2, y, size, (p) => {
          otterBody(p, coat, mark, (c - 0.5) * 1.2);
          snack(p, sea, kind, coat, mark);
        }, turn + near2);
        // Hands: to the neighbour, or on the belly at the end of a chain
        const reach = (side: number) => (pair ? (place === CHAIN + 1) === side > 0 : place + side >= 0 && place + side < CHAIN);
        for (const s of [-1, 1]) {
          const [nx, ny] = spot(col + s);
          const joint: Dot = reach(s) ? [(x + nx) / 2, (y + ny) / 2 + 0.36] : [x + near2 + s * 0.2, y + 0.62 * size];
          paw(pen, coat, [x + near2 + s * 0.27 * size, y + 0.2 * size], joint, reach(s) ? 0.07 : 0.1);
        }
        const mood = pick<Mood>(['smile', 'sleep', 'smile', 'laugh', 'smile', 'open'], d);
        heads.push(() => face(pen, sea, coat, mark, x + near2, y - 0.16 * size, pair ? 'laugh' : mood, turn + (e - 0.5) * 0.3 + near2 * 1.6));
      }

      // Scarves lie on the necks, one for as many otters as it is long enough for
      const long = wrap(row, 3) === 1 ? CHAIN : scarfLength;
      for (let base = Math.floor(c0 / ROUND) * ROUND; base <= c1; base += ROUND) {
        for (let from = 0; from < CHAIN; from += long) {
          const to = Math.min(CHAIN, from + long);
          if (base + to < c0 - 1 || base + from > c1 + 1) continue;
          const points: Dot[] = [];
          const [fx, fy] = spot(base + from);
          points.push([fx - 0.5, fy + 0.94], [fx - 0.36, fy + 0.56], [fx - 0.24, fy + 0.22]);
          for (let k = from; k < to; k++) {
            const [x, y] = spot(base + k);
            points.push([x, y + 0.26 * size]);
            if (k < to - 1) {
              const [x2, y2] = spot(base + k + 1);
              points.push([(x + x2) / 2, (y + y2) / 2 + 0.02]);
            }
          }
          const [lx, ly] = spot(base + to - 1);
          points.push([lx + 0.25, ly + 0.24], [lx + 0.3, ly + 0.62], [lx + 0.2, ly + 1.02]);
          ribbon(pen, clothOf(base * 2 + from + row * 4), points, 0.155 * size);
        }
        // The two who are tied together
        const [p1, p2] = [spot(base + CHAIN + 1), spot(base + CHAIN + 2)];
        if (p2[0] > -halfX - 2 && p1[0] < halfX + 2) {
          const cloth = clothOf(base + row * 5 + 7);
          const [mx, my] = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2 + 0.3];
          ribbon(pen, cloth, [[p1[0] - 0.14, my - 0.02], [mx - 0.3, my - 0.02], [mx, my]], 0.14, false);
          ribbon(pen, cloth, [[mx, my], [mx + 0.3, my - 0.02], [p2[0] + 0.14, my - 0.02]], 0.14, false);
          ribbon(pen, cloth, [[mx, my], [mx - 0.1, my + 0.3], [mx - 0.22, my + 0.62]], 0.13);
          ribbon(pen, cloth, [[mx, my], [mx + 0.1, my + 0.3], [mx + 0.24, my + 0.6]], 0.13);
          for (const s of [-1, 1]) pen.blob(cloth.colors[s > 0 ? 0 : 1], [[mx, my], [mx + s * 0.18, my - 0.2], [mx + s * 0.38, my - 0.1], [mx + s * 0.3, my + 0.08]]);
          pen.ball(cloth.colors[0], mx, my, 0.12);
          for (const [dx, dy, s] of [[0, -0.92, 1], [0.26, -1.16, 0.6]]) pen.at(mx + dx, my + dy, 0.2 * s, (p) => p.form(sea.red, (k) => {
            k.moveTo(0, 0.8);
            k.bezierCurveTo(-1.6, -0.3, -0.7, -1.3, 0, -0.5);
            k.bezierCurveTo(0.7, -1.3, 1.6, -0.3, 0, 0.8);
          }), 0.1, false, 0.1);
        }
      }
      for (const head of heads) head();
    }
    ctx.restore();
  },
};
