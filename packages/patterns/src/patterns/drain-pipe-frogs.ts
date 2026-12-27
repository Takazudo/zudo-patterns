import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pipeTurns', label: 'Pipe Turns', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'pipeTones', label: 'Pipe Tones', min: 2, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'sliders', label: 'Sliding Frogs', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Poses, for figures one tall that stand on y = 0 ─────────

/** Coats of animals as light and dark pairs, in the tints of the palette */
function coatsOf(look: Look): readonly (readonly [string, string])[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  if (single) return [[by(0.62), by(0.9)], [by(0.34), by(0.72)], [by(0.86), by(0.98)], [by(0.2), by(0.6)], [by(0.5), by(0.84)]];
  const cream = lerpColor(near(look, 40, 0.86), pale, 0.45);
  return [[near(look, 26, 0.52), cream], [lerpColor(by(0.56), near(look, 30, 0.5), 0.2), lerpColor(by(0.86), cream, 0.4)], [cream, pale], [lerpColor(near(look, 22, 0.28), ink, 0.2), near(look, 32, 0.7)], [lerpColor(near(look, 34, 0.72), pale, 0.1), cream]];
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** The colours of a scene by their use */
interface Stock {
  white: string;
  line: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  wood: string;
  stone: string;
  pool: readonly string[];
  coats: readonly (readonly [string, string])[];
}

function stockOf(look: Look, tone: Tone): Stock {
  const { ink, pale } = look;
  const [red, gold, blue, green] = [tone(6, 0.54, 0.46), tone(45, 0.76, 0.8), tone(210, 0.44, 0.32), tone(150, 0.48, 0.54)];
  return {
    white: pale,
    line: toned(look, ink, 0.08),
    gold,
    red,
    blue,
    green,
    wood: tone(28, 0.44, 0.4),
    stone: lerpColor(ink, pale, 0.52),
    pool: [red, gold, blue, tone(330, 0.68, 0.64), green, tone(285, 0.46, 0.24), tone(24, 0.64, 0.7)],
    coats: coatsOf(look),
  };
}

// ── Open pipes. They run through square cells one wide, from the middle of one side to the middle of another. ─────────

/** Half the outer and the inner width */
const OUTER = 0.235;
const INNER = 0.148;
/** Half a turn round a corner, or straight across */
interface Run {
  /** Middle of the bend, or null for a straight one */
  corner: Dot | null;
  from: number;
  /** Straight ones only: whether it runs down */
  down: boolean;
}
const trace = ({ corner, from, down }: Run, more = 0.004) => (c: Ctx) => {
  if (corner) c.arc(corner[0], corner[1], 0.5, from - more * 2, from + Math.PI / 2 + more * 2);
  else if (down) {
    c.moveTo(0, -0.5 - more);
    c.lineTo(0, 0.5 + more);
  } else {
    c.moveTo(-0.5 - more, 0);
    c.lineTo(0.5 + more, 0);
  }
};
/** A place on the run and its heading, t from 0 to 1, `out` to the side */
const onRun = ({ corner, from, down }: Run, t: number, out = 0): Dot => {
  if (corner) return polar(0.5 + out, from + (t * Math.PI) / 2, ...corner);
  return down ? [out, t - 0.5] : [t - 0.5, out];
};

interface Park {
  stock: Stock;
  ground: string;
  water: string;
  foam: string;
  shade: string;
  frogs: readonly string[];
  belly: string;
}

/** A line of its own width with flat ends */
function band(pen: Pen, color: string, width: number, path: (c: Ctx) => void) {
  const { ctx } = pen;
  ctx.beginPath();
  path(ctx);
  ctx.lineCap = 'butt';
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function drawRun(pen: Pen, park: Park, run: Run, color: string, over: boolean, ripple: number) {
  const { look } = pen;
  const rim = Math.max(0.022, 1.2 / pen.pixel);
  if (over) band(pen, park.shade, OUTER * 2 + 0.16, trace(run, -0.265));
  band(pen, deep(look, color, 0.72), OUTER * 2 + rim, trace(run));
  band(pen, color, OUTER * 2, trace(run));
  band(pen, light(look, color, 0.45), OUTER * 2 - 0.045, trace(run));
  band(pen, deep(look, color, 0.36), INNER * 2 + 0.035, trace(run));
  band(pen, park.water, INNER * 2, trace(run));
  // The water shows where it runs
  for (const [k, out] of [-0.1, -0.03, 0.05, 0.11].entries()) {
    const t0 = (ripple * 3 + k * 0.37) % 0.55;
    pen.curve(k % 2 ? park.foam : light(look, park.water, 0.35), 0.02, [0, 0.12, 0.24, 0.36].map((dt, i) => onRun(run, t0 + dt, out + (i % 2 ? 0.012 : -0.012))));
  }
}
/** The collar where two pipes meet */
function collar(pen: Pen, color: string, x: number, y: number, flat: boolean) {
  const [w, h] = flat ? [OUTER * 2 + 0.07, 0.09] : [0.09, OUTER * 2 + 0.07];
  const { look } = pen;
  pen.box(color, x - w / 2, y - h / 2, w, h, 0.03);
  if (flat) pen.flat(light(look, color, 0.35), x - w / 2 + 0.03, y - 0.025, w - 0.06, 0.02);
  else pen.flat(light(look, color, 0.35), x - 0.025, y - h / 2 + 0.03, 0.02, h - 0.06);
}

// ── Frogs. The middle of the ring is 0, the ring about one wide. ─────────

function ring(pen: Pen, base: string, mark: string, half: 'back' | 'front', kind: number) {
  const { look } = pen;
  const [rx, ry, w] = [0.4, 0.22, 0.2];
  const [a, b] = half === 'back' ? [Math.PI, TAU] : [0, Math.PI];
  const path = (c: Ctx) => c.ellipse(0, 0.08, rx, ry, 0, a, b);
  band(pen, deep(look, base, 0.72), w + Math.max(0.05, 2.4 / pen.pixel), path);
  band(pen, base, w, path);
  if (kind % 3 < 2) for (let k = 0; k < 3; k++) band(pen, mark, w, (c) => c.ellipse(0, 0.08, rx, ry, 0, a + 0.16 + k * 1.12, a + 0.16 + k * 1.12 + 0.5));
  else for (let k = 0; k < 6; k++) pen.disc(mark, Math.cos(a + 0.3 + k * 0.5) * rx, 0.08 + Math.sin(a + 0.3 + k * 0.5) * ry, 0.04);
  pen.stroke(light(look, base, 0.6), 0.025, (c) => c.ellipse(0, 0.04, rx + 0.03, ry + 0.02, 0, half === 'back' ? 3.5 : 0.5, half === 'back' ? 4.2 : 1.1));
}

type Act = 'cheer' | 'hold' | 'lie' | 'wave' | 'cover' | 'block';
const ACTS: readonly Act[] = ['cheer', 'hold', 'wave', 'cover', 'cheer', 'lie', 'wave'];

function frog(pen: Pen, park: Park, n: number, act: Act, hat: number) {
  const { look } = pen;
  const { pool } = park.stock;
  const skin = park.frogs[wrap(n, park.frogs.length)];
  const base = distinct(skin, [pool[wrap(n * 2, 7)], pool[wrap(n * 2 + 3, 7)], look.pale, look.ink], 90);
  const mark = distinct(base, [look.pale, pool[1], look.ink], 90);
  const arm = (s: number, ...path: Dot[]) => {
    pen.limb(skin, path.map(([x, y]): Dot => [x * s, y]), [0.075, 0.06, 0.055]);
    const [x, y] = path[path.length - 1];
    if (pen.pixel > 40) for (const d of [-0.05, 0, 0.05]) pen.disc(skin, x * s + d, y - 0.05 + Math.abs(d) * 0.4, 0.034);
  };
  pen.disc(park.foam, 0, 0.2, 0.55, 0.24);
  ring(pen, base, mark, 'back', n);
  if (act === 'lie') {
    // Feet up
    for (const s of [-1, 1]) {
      pen.limb(skin, [[s * 0.12, 0.04], [s * 0.3, -0.1], [s * 0.3, 0.2]], [0.08, 0.07, 0.05]);
      pen.blob(skin, [[s * 0.22, 0.2], [s * 0.3, 0.13], [s * 0.38, 0.2], [s * 0.42, 0.33], [s * 0.3, 0.27], [s * 0.18, 0.33]]);
    }
  }
  pen.blob(skin, [[-0.2, 0.16], [-0.22, -0.1], [0, -0.22], [0.22, -0.1], [0.2, 0.16], [0, 0.24]]);
  pen.disc(park.belly, 0, 0.04, 0.13, 0.15);
  if (act === 'cheer') for (const s of [-1, 1]) arm(s, [0.16, -0.08], [0.4, -0.2], [0.42, -0.52]);
  else if (act === 'wave') {
    arm(1, [0.16, -0.08], [0.4, -0.18], [0.46, -0.5]);
    arm(-1, [0.16, -0.06], [0.32, 0.04], [0.42, 0.02]);
  } else if (act === 'hold' || act === 'lie') for (const s of [-1, 1]) arm(s, [0.16, -0.06], [0.33, 0], [0.4, 0.06]);
  ring(pen, base, mark, 'front', n);
  const mood: Mood = act === 'cheer' ? 'laugh' : act === 'cover' ? 'open' : act === 'lie' ? 'sleep' : act === 'block' ? 'shut' : 'smile';
  pen.at(0, -0.3, 0.27, (h) => {
    beastHead(h, 'frog', skin, park.belly, 0, mood);
    const color = distinct(skin, [pool[wrap(n + 5, 7)], pool[0], look.pale, look.ink], 90);
    if (hat === 0) { // Bathing cap
      h.form(color, (c) => {
        c.moveTo(-0.86, -0.34);
        c.bezierCurveTo(-0.7, -1.16, 0.7, -1.16, 0.86, -0.34);
        c.quadraticCurveTo(0, -0.62, -0.86, -0.34);
      });
      for (const x of [-0.3, 0, 0.3]) h.disc(distinct(color, [look.pale, look.ink], 80), x, -0.74, 0.09);
      for (const s of [-1, 1]) {
        h.ball(skin, s * 0.5, -0.94, 0.3);
        h.disc(look.pale, s * 0.5, -0.96, 0.2);
        h.disc(look.ink, s * 0.52, -0.94, 0.12);
      }
    } else if (hat === 1) h.poly(color, [[0, -0.86], [-0.42, -1.16], [-0.42, -0.6], [0, -0.82], [0.42, -0.6], [0.42, -1.16]]);
    else if (hat === 2) { // A leaf against the rain
      h.blob(near(look, 130, 0.48), [[-0.95, -0.86], [-0.2, -1.3], [0.9, -1.12], [1.12, -0.94], [0.2, -0.86]]);
      h.line(deep(look, near(look, 130, 0.48), 0.4), 0.07, [-0.8, -0.9], [0.9, -1.06]);
    }
  }, act === 'cover' ? 0.1 : 0, false, 0.11);
  if (act === 'cover') for (const s of [-1, 1]) arm(s, [0.17, -0.06], [0.42, -0.2], [0.26, -0.3]);
  if (act === 'block') for (const s of [-1, 1]) arm(s, [0.17, -0.04], [0.32, 0.06], [-0.02, 0.02]);
}

/** Too wide for the largest pipe, and now a cork */
function cork(pen: Pen, park: Park) {
  const { look } = pen;
  const { gold, red } = park.stock;
  const body = distinct(park.water, [gold, look.pale, look.ink], 90);
  const bill = distinct(body, [red, near(look, 20, 0.5), look.ink], 48);
  pen.disc(park.foam, 0, 0.24, 0.66, 0.26);
  pen.blob(body, [[-0.6, 0.02], [-0.46, -0.16], [-0.18, -0.12], [0.18, -0.12], [0.46, -0.16], [0.6, 0.02], [0.42, 0.34], [0, 0.42], [-0.42, 0.34]]);
  for (const s of [-1, 1]) pen.blob(deep(look, body, 0.14), [[s * 0.3, -0.02], [s * 0.54, -0.02], [s * 0.6, 0.2], [s * 0.36, 0.28]]);
  pen.ball(body, 0, -0.32, 0.3, 0.28);
  pen.limb(body, [[-0.02, -0.56], [0.04, -0.68]], [0.045, 0.02]);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.12, -0.38, 0.07, 0.07, 0, 0.02);
    pen.disc(look.ink, s * 0.12, -0.35, 0.034);
    pen.disc(lerpColor(body, red, 0.4), s * 0.2, -0.24, 0.05, 0.035);
  }
  pen.blob(bill, [[-0.13, -0.27], [0, -0.32], [0.13, -0.27], [0.1, -0.18], [0, -0.16], [-0.1, -0.18]]);
  pen.line(deep(look, bill, 0.5), 0.018, [-0.1, -0.235], [0.1, -0.235]);
}

/** The wash basin that all pipes of a cell run into */
function basin(pen: Pen, park: Park, n: number) {
  const { look } = pen;
  const { stone, gold } = park.stock;
  const white = distinct(park.water, [look.pale, look.ink], 90);
  pen.disc(park.shade, 0.03, 0.06, 0.47);
  pen.ball(white, 0, 0, 0.44, 0.42);
  pen.ball(deep(look, white, 0.16), 0, 0.01, 0.36, 0.34, 0, 0.014);
  pen.disc(park.water, 0, 0.02, 0.33, 0.31);
  for (const r of [0.14, 0.25]) pen.arc(park.foam, 0.02, 0, 0.02, r, 0.3 + n, 2.4 + n);
  pen.at(0, 0.12, 0.66, (p) => frog(p, park, n, 'wave', 0));
  // The tap
  pen.limb(distinct(white, [lerpColor(stone, look.ink, 0.2), look.ink], 50), [[-0.02, -0.46], [-0.02, -0.54], [0.12, -0.52]], [0.05, 0.04, 0.035]);
  pen.ball(gold, -0.16, -0.46, 0.05);
}

// ── Between the pipes ─────────

function filler(pen: Pen, park: Park, kind: number, leaves: readonly string[], n: number) {
  const { look } = pen;
  const { stock, water, foam, ground } = park;
  if (kind === 0) for (let k = 0; k < 5; k++) pen.at(0, 0, 1, (p) => {
    p.blob(leaves[k % leaves.length], [[0, 0.01], [0.07, -0.07], [0.035, -0.22], [-0.035, -0.22], [-0.07, -0.07]], 0.014);
    p.line(light(look, leaves[k % leaves.length], 0.4), 0.012, [0, -0.02], [0, -0.17]);
  }, k * 1.257 + n);
  else if (kind === 1) { // A puddle and what falls into it
    pen.blob(water, [[-0.2, 0.02], [-0.08, -0.08], [0.12, -0.07], [0.21, 0.04], [0.05, 0.12], [-0.12, 0.1]], 0.014);
    pen.stroke(foam, 0.014, (c) => c.ellipse(0.02, 0.02, 0.08, 0.035, 0, 0, TAU));
    pen.blob(water, [[0.02, -0.24], [0.06, -0.15], [0.02, -0.11], [-0.02, -0.15]], 0.014);
  } else if (kind === 2) { // The ladder to the start
    const wood = distinct(ground, [stock.wood, stock.gold, look.ink], 70);
    pen.at(0, 0, 1, (p) => {
      for (const s of [-1, 1]) p.line(deep(look, wood, 0.4), 0.055, [s * 0.075, -0.25], [s * 0.075, 0.25]);
      for (const y of [-0.18, -0.06, 0.06, 0.18]) p.line(wood, 0.035, [-0.075, y], [0.075, y]);
      for (const s of [-1, 1]) p.line(wood, 0.035, [s * 0.075, -0.25], [s * 0.075, 0.25]);
    }, 0.6 + (n % 3) * 0.7);
  } else if (kind === 3) { // Water lily
    pen.form(leaves[0], (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.19, 0.5, TAU + 0.1);
      c.closePath();
    }, 0.014);
    const petal = distinct(leaves[0], [stock.pool[3], look.pale], 60);
    for (let k = 0; k < 6; k++) pen.at(-0.02, -0.02, 1, (p) => p.ball(petal, 0, -0.06, 0.032, 0.065, 0, 0.012), k * 1.047);
    pen.disc(stock.gold, -0.02, -0.02, 0.032);
  } else { // Reeds
    for (const [x, h, lean] of [[-0.09, 0.2, -0.05], [0, 0.27, 0.01], [0.09, 0.19, 0.06]]) {
      pen.line(leaves[1], 0.024, [x * 0.4, 0.14], [x + lean, 0.14 - h]);
      pen.limb(stock.wood, [[x + lean, 0.12 - h], [x + lean * 1.3, 0.02 - h]], [0.026, 0.026], 0.012);
    }
  }
}

const TILT = -0.22;

// scheme-mode: semantic — bg tints the ground, foregrounds the pipes and swim rings, blue is water and green are frogs
export const drainPipeFrogs: PatternGenerator = {
  name: 'drain-pipe-frogs',
  displayName: 'Drain Pipe Frogs',
  description:
    'Rain has opened the pipe park, and frogs in swim rings slide through open drain pipes until dark: one climbs out of the wash basin, two block a bend for fun, and a duck tried the widest pipe and is now its cork.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pipeTurns = getParam(options, paramDefs, 'pipeTurns');
    const tones = Math.round(getParam(options, paramDefs, 'pipeTones'));
    const sliders = getParam(options, paramDefs, 'sliders');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const tone = toneOf(look);
    const stock = stockOf(look, tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 92);
    const [slideX, slideY, first, shuffle] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const garden = forkPlaces(rand);

    const ground = lerpColor(tone(120, night ? 0.24 : 0.8, night ? 0.14 : 0.9), bg, night ? 0.3 : 0.3);
    const water = tone(205, night ? 0.5 : 0.56, night ? 0.36 : 0.62);
    const green = single ? toned(look, look.brights[0], night ? 0.86 : 0.8) : tone(130, 0.6, 0.86);
    const park: Park = {
      stock,
      ground,
      water,
      foam: light(look, water, 0.72),
      shade: withAlpha(ink, night ? 0.5 : 0.24),
      frogs: [green, distinct(green, [tone(75, 0.74, 0.7), light(look, green, 0.4)], 30), deep(look, green, 0.24), tone(48, 0.76, 0.94)],
      belly: light(look, green, 0.66),
    };
    const colors = Array.from({ length: tones }, (_, i) => distinct(water, [stock.pool[wrap(i * 3 + Math.floor(shuffle * 7), 7)], stock.pool[wrap(i + 1, 7)], ink, pale], 60));
    const leaves = [tone(130, night ? 0.4 : 0.5, 0.5), tone(100, night ? 0.5 : 0.62, 0.66)];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(TILT);
    const see = pictureTest(options, { unit, angle: TILT });
    const pen = new Pen(ctx, look, unit, 0.022);
    const [cos, sin] = [Math.cos(TILT), Math.abs(Math.sin(TILT))];
    const [hx, hy] = [(width * cos + height * sin) / 2 / unit, (width * sin + height * cos) / 2 / unit];
    pen.flat(ground, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const patch = night ? light(look, ground, 0.08) : light(look, ground, 0.35);
    const start = Math.floor(first * 90);
    const [offX, offY] = [slideX, slideY];

    interface Cell {
      x: number;
      y: number;
      n: number;
      runs: readonly [Run, Run];
      own: readonly number[];
      basin: boolean;
      hue: readonly [string, string];
      col: number;
      row: number;
    }
    const cells: Cell[] = [];
    for (const row of repeats(offY, 1, hy)) for (const col of repeats(offX, 1, hx)) {
      const [x, y] = [offX + col, offY + row];
      if (!see(x, y, 0.95)) continue;
      const own = rolls(place(row, col), 8);
      const n = col * 3 + row * 5 + start;
      const isBasin = wrap(n, 11) === 4;
      const falling = own[1] < 0.5;
      const turns = own[0] < pipeTurns && !isBasin;
      const runs: readonly [Run, Run] = turns
        ? falling
          ? [{ corner: [-0.5, -0.5], from: 0, down: false }, { corner: [0.5, 0.5], from: Math.PI, down: false }]
          : [{ corner: [0.5, -0.5], from: Math.PI / 2, down: false }, { corner: [-0.5, 0.5], from: -Math.PI / 2, down: false }]
        : [{ corner: null, from: 0, down: falling }, { corner: null, from: 0, down: !falling }];
      const c0 = Math.floor(own[2] * tones);
      cells.push({ x, y, n, runs, own, basin: isBasin, hue: [colors[c0], colors[wrap(c0 + 1 + Math.floor(own[3] * (tones - 1)), tones)]], col, row });
    }
    for (const { x, y, col, row } of cells) {
      if (wrap(col + row, 2)) pen.disc(patch, x - 0.5, y - 0.5, 0.42);
      const [a, b] = rolls(garden(row, col), 2);
      if (unit > 40) pen.at(x - 0.5, y - 0.5, 1.05, (p) => filler(p, park, Math.floor(a * 5), leaves, Math.floor(b * 9)), -TILT);
    }
    for (const { x, y, runs, hue, own } of cells) pen.at(x, y, 1, (p) => runs.forEach((run, i) => drawRun(p, park, run, hue[i], i === 1 && !run.corner, own[4] + i * 0.3)));
    for (const { x, y, hue } of cells) {
      collar(pen, deep(look, hue[0], 0.2), x, y - 0.5, true);
      collar(pen, deep(look, hue[1], 0.2), x - 0.5, y, false);
    }
    for (const { x, y, n, runs, own, basin: isBasin } of cells) {
      if (isBasin) {
        pen.at(x, y, 1, (p) => basin(p, park, n), -TILT);
        continue;
      }
      const bend = runs[0].corner !== null;
      if (!bend && wrap(n, 7) === 3) {
        pen.at(x, y, 0.62, (p) => cork(p, park), -TILT);
        continue;
      }
      if (bend && wrap(n, 7) === 1) {
        // Two of them, arm in arm
        const run = runs[0];
        const t = [0.3, 0.74].map((s) => onRun(run, s));
        t.sort((a, b) => a[1] - b[1]);
        t.forEach(([dx, dy], i) => pen.at(x + dx, y + dy, 0.5, (p) => frog(p, park, n + i, 'block', i ? 1 : 0), -TILT));
      }
      runs.forEach((run, i) => {
        // On a crossing only the upper pipe can be seen in the middle
        if (own[5 + i] >= sliders || (bend && wrap(n, 7) === 1 && i === 0) || (!bend && i === 0)) return;
        const [dx, dy] = onRun(run, bend ? 0.34 + own[4] * 0.32 : 0.36 + own[4] * 0.28);
        if (!see(x + dx, y + dy, 0.4)) return;
        pen.at(x + dx, y + dy, 0.54, (p) => frog(p, park, n * 2 + i, ACTS[wrap(n + i * 3, ACTS.length)], wrap(n + i, 5)), -TILT + (own[7] - 0.5) * 0.4);
      });
    }
    ctx.restore();
  },
};
