import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'capeSize', label: 'Cape Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'featherPlans', label: 'Feather Plans', min: 1, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'wearers', label: 'Wearers', min: 0.75, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

interface Plan {
  /** Colours of the rows, from the hem to the collar */
  rows: readonly string[];
  mark: 'plain' | 'eye' | 'tip' | 'band' | 'spot' | 'shaft';
  accent: string;
  heart: string;
}

/** One broad feather whose round end is at (x, y); it hangs down from y - long */
function feather(pen: Pen, color: string, plan: Plan, x: number, y: number, w: number, long: number) {
  const { look } = pen;
  const half = w / 2;
  pen.form(color, (c) => {
    c.moveTo(x - half * 0.8, y - long);
    c.lineTo(x - half, y - half);
    c.bezierCurveTo(x - half, y + half * 0.4, x + half, y + half * 0.4, x + half, y - half);
    c.lineTo(x + half * 0.8, y - long);
    c.closePath();
  });
  const { mark, accent, heart } = plan;
  if (mark === 'eye') {
    pen.disc(accent, x, y - half * 0.72, half * 0.62, half * 0.6);
    pen.disc(heart, x, y - half * 0.64, half * 0.32);
  } else if (mark === 'tip') {
    pen.form(accent, (c) => {
      c.moveTo(x - half * 0.94, y - half * 0.8);
      c.bezierCurveTo(x - half * 0.9, y + half * 0.26, x + half * 0.9, y + half * 0.26, x + half * 0.94, y - half * 0.8);
      c.quadraticCurveTo(x, y - half * 0.1, x - half * 0.94, y - half * 0.8);
    }, 0);
  } else if (mark === 'band') pen.poly(accent, [[x - half * 0.92, y - half * 1.05], [x, y - half * 0.6], [x + half * 0.92, y - half * 1.05], [x + half * 0.92, y - half * 0.6], [x, y - half * 0.14], [x - half * 0.92, y - half * 0.6]], 0);
  else if (mark === 'spot') pen.disc(accent, x, y - half * 0.6, half * 0.36);
  else if (mark === 'shaft') pen.limb(accent, [[x, y - long * 0.9], [x, y - half * 0.4]], [half * 0.16, half * 0.08], 0);
  else pen.line(deep(look, color, 0.35), half * 0.14, [x, y - long], [x, y - half * 0.5]);
}

interface Cut {
  /** Middle of the collar and of the hem */
  top: Dot;
  hem: Dot;
  /** Half widths */
  neck: number;
  wide: number;
  rows: number;
  /** Feathers in the hem row */
  count: number;
  /** How far the two ends of a row hang below or above its middle */
  bow?: number;
}

/** A cape of overlapping feathers in rows, drawn from the hem up */
function cape(pen: Pen, plan: Plan, { top, hem, neck, wide, rows, count, bow = 0.06 }: Cut) {
  const { look } = pen;
  const long = hem[1] - top[1];
  const at = (t: number): readonly [number, number, number] => [mix(top[0], hem[0], t ** 1.3), mix(top[1], hem[1], t), mix(neck, wide, Math.sin(t * Math.PI * 0.5) * 0.7 + t * 0.3)];
  pen.form(deep(look, plan.rows[0], 0.4), (c) => {
    for (const k of [0, 0.25, 0.5, 0.75, 0.94]) c.lineTo(at(k)[0] - at(k)[2], at(k)[1]);
    for (const k of [0.94, 0.75, 0.5, 0.25, 0]) c.lineTo(at(k)[0] + at(k)[2], at(k)[1]);
    c.closePath();
  }, 0);
  for (let j = 0; j < rows; j++) {
    const t = 1 - (j / rows) * 0.93;
    const [cx, y, half] = at(t);
    const many = Math.max(3, Math.round(mix(count * 0.62, count, t))) - (j % 2);
    const w = (half * 2) / many;
    const color = plan.rows[j % plan.rows.length];
    // From both ends to the middle, so that the row lies like scales
    const order = Array.from({ length: many }, (_, i) => i - (many - 1) / 2).sort((a, b) => Math.abs(b) - Math.abs(a));
    for (const i of order) {
      const u = (i * 2) / many;
      feather(pen, color, plan, cx + i * w, y - bow * u * u * (0.4 + t), w * 1.16, (long / rows) * 1.7);
    }
  }
}

// scheme-mode: semantic — bg tints the pale ground, all foregrounds paint the capes
export const featherCapeParade: PatternGenerator = {
  name: 'feather-cape-parade',
  displayName: 'Feather Cape Parade',
  description:
    'Everybody has a cape of feathers, only the bird has none and freezes: a peacock lends one eye, a small king is all collar, one cape flies ahead, and a hen looks for something that she knows.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const capeSize = getParam(options, paramDefs, 'capeSize');
    const featherPlans = Math.round(getParam(options, paramDefs, 'featherPlans'));
    const full = getParam(options, paramDefs, 'wearers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 60);
    const [slideX, slideY, firstWearer, firstTone] = rolls(forkRand(rand), 4);
    const oneAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const pool = poolOf(look, night ? [0.52, 0.66, 0.42] : [0.42, 0.56, 0.32]);
    const start = Math.floor(firstTone * pool.length);
    const tone = (k: number) => pool[wrap(k + start, pool.length)];
    const ground = single ? by(night ? 0.12 : 0.92) : night ? lerpColor(ink, near(look, 230, 0.3), 0.4) : lerpColor(near(look, 44, 0.92), bg, 0.4);
    const gold = single ? by(0.74) : near(look, 44, 0.68);
    const cream = single ? by(0.96) : lerpColor(near(look, 42, 0.93), pale, 0.4);
    const red = single ? by(0.42) : near(look, 6, 0.46);
    const teal = single ? by(0.56) : near(look, 178, 0.46);
    const blue = single ? by(0.34) : near(look, 218, 0.4);
    const { skins } = look;
    // On a dark ground the hair is lighter than the ink
    const hair = distinct(ground, [ink, near(look, 24, 0.42), by(0.55), pale], 45);
    const border = distinct(ground, [tone(1), tone(2), tone(3), red], 60);

    const planOf = (n: number): Plan => {
      const a = distinct(ground, [tone(n), tone(n + 1), ink], 50);
      const b = distinct(a, [tone(n + 2), tone(n + 3), gold, pale, ink], 80);
      const c = distinct(a, [gold, cream, ink], 90);
      const plans: readonly Plan[] = [
        { rows: [a], mark: 'eye', accent: c, heart: ink },
        { rows: [a, b, cream], mark: 'plain', accent: c, heart: ink },
        { rows: [cream], mark: 'tip', accent: a, heart: ink },
        { rows: [a, a, b, b], mark: 'shaft', accent: c, heart: ink },
        { rows: [a], mark: 'band', accent: c, heart: ink },
        { rows: [teal, blue], mark: 'eye', accent: gold, heart: distinct(gold, [blue, ink], 80) },
        { rows: [a, cream], mark: 'spot', accent: b, heart: ink },
        { rows: [ink, ink, a], mark: 'tip', accent: cream, heart: ink },
        { rows: [red, gold, cream, teal], mark: 'plain', accent: ink, heart: ink },
        { rows: [cream, cream, a], mark: 'band', accent: distinct(cream, [b, a, ink], 80), heart: ink },
      ];
      return plans[wrap(n, 10) % featherPlans];
    };

    const WIDE = 1.5;
    const ROW = 2.28;
    const [offX, offY] = [(slideX - 0.5) * WIDE * 4, (slideY - 0.5) * ROW];
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const head = (p: Pen, x: number, y: number, r: number, draw: (q: Pen) => void, turn = 0, mirror = false) => p.at(x, y, r, draw, turn, mirror, 0.11);
    const legs = (p: Pen, color: string, dx: number, step = 0.1) => {
      for (const s of [-1, 1]) {
        p.limb(color, [[dx + s * 0.09, -0.3], [dx + s * step, -0.03]], [0.05, 0.04]);
        p.ball(ink, dx + s * step + 0.04, -0.03, 0.085, 0.04);
      }
    };
    const claws = (p: Pen, dx: number, from = -0.24) => {
      for (const s of [-1, 1]) {
        p.line(gold, 0.045, [dx + s * 0.09, from], [dx + s * 0.09, -0.03]);
        for (const k of [-1, 0, 1]) p.line(gold, 0.04, [dx + s * 0.09, -0.04], [dx + s * 0.09 + 0.05 + k * 0.055, 0]);
      }
    };

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; row * ROW + offY < halfY + 0.3; row++) {
      const floor = (row + 1) * ROW + offY - 0.3;
      if (floor + 0.3 < -halfY) continue;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;

      // One border of feather ends
      pen.flat(border, -halfX - 0.1, floor, halfX * 2 + 0.2, 0.1);
      for (let i = Math.floor((-halfX - shift) / 0.25) - 1; i * 0.25 + shift < halfX + 0.25; i++) {
        const x = i * 0.25 + shift;
        pen.disc(border, x, floor + 0.1, 0.112, 0.11);
        pen.disc(wrap(i, 2) ? gold : cream, x, floor + 0.115, 0.045);
      }

      for (let col = Math.floor((-halfX - shift) / WIDE) - 1; (col - 1) * WIDE + shift < halfX; col++) {
        const [keep, a, b, c] = rolls(oneAt(row, col), 4);
        const n = col + row * 5 + Math.floor(firstWearer * 12);
        const kind = wrap(n, 12);
        // The bird without a cape is always there
        if (keep > full && kind !== 3) continue;
        const x = (col + 0.5) * WIDE + shift;
        const plan = planOf(n * 3 + row);
        const skin = pick(skins, a);
        const fur = single ? by(0.7) : lerpColor(near(look, 28, 0.58), pale, 0.15);
        const s = capeSize * 0.98;
        const back: Cut = { top: [0, -1.2], hem: [0, -0.12], neck: 0.2, wide: 0.56, rows: 6, count: 6 };
        const side: Cut = { top: [0.02, -1.2], hem: [-0.24, -0.1], neck: 0.17, wide: 0.5, rows: 6, count: 5, bow: 0.04 };
        pen.disc(lerpColor(ground, ink, night ? 0.4 : 0.16), x, floor - 0.005, 0.6, 0.05);

        pen.at(x, floor, s, (p) => {
          if (kind === 0) {
            // A lady seen from behind, with a high bun
            legs(p, skin, 0);
            cape(p, plan, back);
            p.limb(skin, [[0, -1.32], [0, -1.18]], [0.07, 0.08]);
            p.ball(hair, 0, -1.46, 0.2);
            p.ball(hair, 0, -1.7, 0.12);
            p.line(red, 0.045, [-0.16, -1.76], [0.16, -1.64]);
            p.ball(gold, 0.18, -1.63, 0.045);
          } else if (kind === 1) {
            // A bear from the side
            legs(p, fur, 0.05, 0.14);
            p.limb(fur, [[0.1, -1.0], [0.34, -0.78]], [0.08, 0.07]);
            cape(p, plan, side);
            head(p, 0.14, -1.38, 0.25, (q) => beastHead(q, 'bear', fur, cream, 0.6, 'shut'));
          } else if (kind === 2) {
            // The peacock lends one eye
            claws(p, 0);
            const tail: Plan = { rows: [teal], mark: 'eye', accent: gold, heart: distinct(gold, [blue, ink], 80) };
            for (const t of [-1.25, 1.25, -0.85, 0.85, -0.42, 0.42]) {
              p.at(0, -0.44, 1, (q) => q.at(0, 0, 1, (z) => feather(z, teal, tail, 0, 1.12 - Math.abs(t) * 0.2, 0.34, 1 - Math.abs(t) * 0.2), Math.PI), t);
            }
            p.at(0, -0.44, 1, (q) => q.at(0, 0, 1, (z) => {
              // The place of the one that is lent
              z.arc(lerpColor(ground, ink, 0.45), 0.035, 0, 1.0, 0.13, 0, TAU);
            }, Math.PI), 0);
            p.blob(blue, [[0, -1.0], [0.16, -0.72], [0.24, -0.4], [0, -0.2], [-0.24, -0.4], [-0.16, -0.72]]);
            p.ball(blue, 0, -1.06, 0.15);
            for (const k of [-1, 0, 1]) {
              p.line(ink, 0.025, [0, -1.18], [k * 0.09, -1.34]);
              p.ball(gold, k * 0.09, -1.35, 0.035);
            }
            for (const k of [-1, 1]) p.disc(cream, k * 0.06, -1.08, 0.045);
            for (const k of [-1, 1]) p.disc(ink, k * 0.06 + 0.015, -1.08, 0.022);
            p.facet(gold, [-0.045, -1.03], [0.045, -1.03], [0, -0.94]);
          } else if (kind === 3) {
            // Only the bird has none, and freezes
            claws(p, 0, -0.34);
            const bare = single ? by(0.86) : lerpColor(near(look, 14, 0.82), pale, 0.2);
            p.limb(bare, [[0.02, -0.8], [0.06, -1.16]], [0.1, 0.09]);
            p.blob(bare, [[0, -0.94], [0.26, -0.76], [0.3, -0.46], [0, -0.28], [-0.3, -0.46], [-0.24, -0.76]]);
            // The borrowed one
            feather(p, teal, { rows: [teal], mark: 'eye', accent: gold, heart: distinct(gold, [blue, ink], 80) }, 0, -0.16, 0.3, 0.38);
            for (const k of [-1, 1]) p.limb(bare, [[k * 0.24, -0.76], [k * 0.36, -0.56], [k * -0.02, -0.6 + k * 0.05]], [0.08, 0.07, 0.05]);
            p.ball(bare, 0.08, -1.24, 0.19);
            p.facet(gold, [0.24, -1.29], [0.42, -1.2], [0.24, -1.15]);
            p.disc(ink, 0.14, -1.29, 0.03);
            p.line(ink, 0.03, [0.08, -1.4], [0.2, -1.36]);
            for (const t of [-0.5, 0, 0.5]) p.line(red, 0.035, [0.06 + t * 0.1, -1.42], [0.06 + t * 0.24, -1.54]);
            for (const [dx, dy] of [[-0.16, -0.5], [0.12, -0.42], [-0.04, -0.4]]) p.disc(deep(look, bare, 0.25), dx, dy, 0.018);
            const cold = distinct(ground, [blue, pale, ink], 70);
            for (const k of [-1, 1]) for (const j of [0, 1]) p.curve(cold, 0.035, [[k * (0.42 + j * 0.11), -1.0], [k * (0.47 + j * 0.11), -0.88], [k * (0.41 + j * 0.11), -0.76], [k * (0.45 + j * 0.11), -0.64]]);
          } else if (kind === 4) {
            // A small king who is all collar
            legs(p, skin, 0, 0.12);
            cape(p, plan, { top: [0, -0.74], hem: [0, -0.12], neck: 0.36, wide: 0.52, rows: 3, count: 6 });
            const ruff: Plan = { ...plan, rows: [distinct(plan.rows[0], [cream, gold, ink], 60)], mark: 'band', accent: red };
            for (let k = 0; k < 18; k++) p.at(0, -0.88, 1, (q) => feather(q, ruff.rows[0], ruff, 0, 0.64, 0.25, 0.5), (k * TAU) / 18);
            for (let k = 0; k < 12; k++) p.at(0, -0.88, 1, (q) => feather(q, plan.rows[0], plan, 0, 0.41, 0.23, 0.36), (k * TAU) / 12);
            head(p, 0, -0.88, 0.19, (q) => {
              q.ball(skin, 0, 0, 1);
              for (const k of [-1, 1]) q.disc(ink, k * 0.36, -0.05, 0.12);
              q.limb(ink, [[-0.5, 0.42], [0, 0.26], [0.5, 0.42]], [0.05, 0.16, 0.05], 0);
              q.poly(gold, [[-0.7, -0.62], [-0.8, -1.5], [-0.35, -1.05], [0, -1.7], [0.35, -1.05], [0.8, -1.5], [0.7, -0.62]]);
            });
          } else if (kind === 5) {
            // One cape flies ahead, and its owner runs after it
            const coat = distinct(ground, [tone(n + 2), ink], 60);
            p.limb(hair, [[-0.34, -0.5], [-0.24, -0.26], [-0.52, -0.1]], [0.06, 0.05, 0.045]);
            p.limb(hair, [[-0.28, -0.5], [-0.06, -0.3], [-0.04, -0.03]], [0.06, 0.05, 0.045]);
            p.limb(coat, [[-0.24, -0.92], [-0.32, -0.5]], [0.14, 0.13]);
            p.limb(skin, [[-0.2, -0.9], [0.0, -1.02], [0.16, -1.16]], [0.055, 0.05, 0.05]);
            p.limb(skin, [[-0.3, -0.9], [-0.5, -0.8], [-0.44, -0.64]], [0.055, 0.05, 0.045]);
            p.ball(skin, -0.2, -1.12, 0.16);
            p.disc(hair, -0.26, -1.2, 0.15, 0.09, -0.4);
            p.disc(ink, -0.1, -1.12, 0.022);
            p.disc(red, -0.08, -1.04, 0.03);
            p.at(0.36, -1.36, 0.8, (q) => cape(q, plan, { top: [0, -0.6], hem: [0, 0.34], neck: 0.16, wide: 0.46, rows: 5, count: 5 }), 0.75);
          } else if (kind === 6) {
            // The hen looks for something that she knows
            const mine = planOf(n * 3 + row - 9);
            claws(p, 0.06);
            cape(p, mine, { top: [-0.16, -0.86], hem: [-0.24, -0.14], neck: 0.2, wide: 0.44, rows: 4, count: 5 });
            p.blob(cream, [[0.18, -0.9], [0.36, -0.66], [0.32, -0.34], [0.06, -0.22], [-0.04, -0.5], [0.0, -0.82]]);
            p.ball(cream, 0.2, -0.98, 0.18);
            for (const [dx, dy] of [[0.1, -1.17], [0.2, -1.2], [0.29, -1.15]]) p.ball(red, dx, dy, 0.06);
            p.facet(gold, [0.36, -1.02], [0.5, -0.94], [0.35, -0.9]);
            p.ball(red, 0.36, -0.84, 0.045, 0.07);
            // She has a looking glass
            p.disc(cream, 0.24, -1.0, 0.09);
            p.disc(ink, 0.26, -1.0, 0.04);
            p.stroke(ink, 0.035, (k) => k.ellipse(0.25, -1.0, 0.115, 0.115, 0, 0, TAU));
            p.line(ink, 0.05, [0.3, -0.9], [0.38, -0.68]);
            p.at(0.5, -0.02, 0.6, (q) => feather(q, mine.rows[0], mine, 0, 0.3, 0.3, 0.62), 1.4);
          } else if (kind === 7) {
            // A giraffe has a cape for the neck as well
            legs(p, fur, 0.02, 0.13);
            cape(p, plan, { ...side, top: [0.0, -0.98], neck: 0.16, rows: 5 });
            p.limb(gold, [[0.02, -1.0], [0.14, -1.7]], [0.12, 0.1]);
            for (const k of [0, 1, 2]) p.at(0.07 + k * 0.035, -1.02 - k * 0.18, 1, (q) => {
              for (const i of [-1, 1, 0]) feather(q, plan.rows[(k + 1) % plan.rows.length], plan, i * 0.11, 0.06, 0.15, 0.2);
            }, 0.17);
            p.limb(gold, [[0.14, -1.74], [0.36, -1.66]], [0.12, 0.085]);
            for (const k of [0, 1]) {
              p.line(hair, 0.03, [0.08 + k * 0.1, -1.82], [0.06 + k * 0.1, -1.96]);
              p.ball(hair, 0.06 + k * 0.1, -1.97, 0.034);
            }
            p.disc(ink, 0.2, -1.77, 0.026);
            p.disc(ink, 0.41, -1.69, 0.016);
          } else if (kind === 8) {
            // A gentleman from the side, chin up
            legs(p, hair, 0.04, 0.14);
            p.limb(skin, [[0.12, -1.02], [0.36, -0.92], [0.44, -1.06]], [0.055, 0.05, 0.045]);
            p.line(hair, 0.04, [0.45, -1.2], [0.42, -0.02]);
            p.ball(gold, 0.45, -1.22, 0.055);
            cape(p, plan, side);
            p.limb(skin, [[0.06, -1.3], [0.05, -1.18]], [0.07, 0.08]);
            p.at(0.1, -1.46, 1, (q) => {
              q.ball(skin, 0, 0, 0.18);
              q.ball(skin, 0.18, 0.0, 0.05);
              q.disc(hair, -0.07, -0.06, 0.14, 0.13);
              q.arc(ink, 0.024, 0.09, -0.02, 0.035, 0.1, Math.PI - 0.1);
              q.limb(ink, [[0.06, 0.08], [0.2, 0.06]], [0.03, 0.012], 0);
              q.limb(red, [[-0.1, -0.12], [-0.22, -0.36], [-0.1, -0.52]], [0.05, 0.08, 0.02]);
              q.disc(gold, -0.1, -0.13, 0.05);
            }, -0.16);
          } else if (kind === 9) {
            // Two under one cape
            legs(p, skin, -0.2, 0.09);
            legs(p, pick(skins, c), 0.22, 0.09);
            for (const [k, dx] of [-0.22, 0.24].entries()) {
              const locks = k ? distinct(ground, [tone(n + 1), hair], 60) : hair;
              p.ball(locks, dx, -1.2 + k * 0.05, 0.19);
              if (k) for (const j of [-1, 1]) p.ball(locks, dx + j * 0.17, -1.28, 0.08);
              else p.limb(locks, [[dx, -1.12], [dx - 0.02, -0.8]], [0.09, 0.04]);
            }
            cape(p, plan, { top: [0, -1.0], hem: [0, -0.12], neck: 0.42, wide: 0.66, rows: 5, count: 8 });
          } else if (kind === 10) {
            // A cat with the tail in the open
            const coat = single ? by(0.6) : distinct(ground, [pick([near(look, 30, 0.6), by(0.4), cream], b), near(look, 30, 0.56), by(0.6)], 60);
            p.curve(deep(look, coat, 0.2), 0.1, [[-0.4, -0.16], [-0.68, -0.3], [-0.6, -0.62], [-0.7, -0.82]]);
            legs(p, coat, 0, 0.12);
            cape(p, plan, { ...back, top: [0, -1.02], rows: 5 });
            head(p, 0, -1.2, 0.25, (q) => {
              for (const k of [-1, 1]) q.facet(coat, [k * 0.9, -0.3], [k * 0.86, -1.35], [k * 0.1, -0.85]);
              q.ball(coat, 0, 0, 1, 0.92);
              for (const k of [-1, 0, 1]) q.limb(deep(look, coat, 0.35), [[k * 0.32, -0.86], [k * 0.24, -0.34]], [0.1, 0.05], 0);
            });
          } else {
            // A child whose cape is for somebody large
            cape(p, plan, { top: [0.12, -0.66], hem: [-0.2, -0.06], neck: 0.22, wide: 0.66, rows: 4, count: 7, bow: -0.02 });
            head(p, 0.16, -0.8, 0.21, (q) => {
              q.ball(skin, 0, 0, 1);
              q.disc(hair, -0.22, -0.46, 0.86, 0.6, -0.3);
              for (const k of [0.16, 0.7]) q.disc(ink, k, 0.1, 0.11);
              q.arc(ink, 0.1, 0.44, 0.34, 0.22, 0.2, Math.PI - 0.2);
              q.disc(lerpColor(skin, red, 0.4), 0.0, 0.4, 0.17, 0.12);
            });
          }
        }, 0, false, 0.028);
      }
    }
    ctx.restore();
  },
};
