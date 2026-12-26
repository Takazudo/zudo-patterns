import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robotSize', label: 'Robot Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trackLines', label: 'Track Lines', min: 1, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'obstacles', label: 'Obstacles', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole' | 'beaver' | 'walrus';

interface Coat {
  species: Species;
  base: string;
  /** Muzzle and belly */
  soft: string;
  /** Mane, horns, stripes */
  mark: string;
  /** Beak, nose, inside of the ears */
  pink: string;
}

const EARS: Partial<Record<Species, 'round' | 'big' | 'point' | 'long' | 'flop' | 'side'>> = {
  bear: 'round', beaver: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
  rabbit: 'long', dog: 'flop', goat: 'side', sheep: 'side', cow: 'side', camel: 'side',
};

function beastEars(pen: Pen, { species, base, pink }: Coat, lean: number) {
  const { look } = pen;
  const kind = EARS[species];
  if (species === 'elephant') for (const s of [-1, 1]) pen.blob(deep(look, base, 0.1), [[s * 0.6 + lean, -0.75], [s * 1.35 + lean, -1.05], [s * 1.85 + lean, -0.3], [s * 1.5 + lean, 0.6], [s * 0.8 + lean, 0.5]]);
  if (!kind) return;
  for (const s of [-1, 1]) {
    if (kind === 'round') {
      pen.ball(base, s * 0.72 + lean, -0.68, 0.36);
      pen.disc(pink, s * 0.72 + lean, -0.66, 0.19);
    } else if (kind === 'big') {
      pen.ball(base, s * 0.9 + lean, -0.74, 0.6);
      pen.disc(pink, s * 0.9 + lean, -0.72, 0.38);
    } else if (kind === 'point') {
      const h = species === 'pig' ? 1.1 : 1.38;
      pen.form(base, (c) => {
        c.moveTo(s * 0.98 + lean, -0.1);
        c.quadraticCurveTo(s * 1.12 + lean, -0.8, s * 0.9 + lean, -h);
        c.quadraticCurveTo(s * 0.44 + lean, -1.08, s * 0.14 + lean, -0.74);
        c.closePath();
      });
      pen.facet(pink, [s * 0.8 + lean, -0.6], [s * 0.82 + lean, -h * 0.82], [s * 0.42 + lean, -0.84]);
    } else if (kind === 'long') {
      const tip = s > 0 ? -1.75 : -2.05;
      pen.limb(base, [[s * 0.34 + lean, -0.6], [s * 0.42 + lean, -1.3], [s * 0.56 + lean + (s > 0 ? 0.3 : 0), tip]], [0.24, 0.3, 0.14]);
      pen.limb(pink, [[s * 0.36 + lean, -0.8], [s * 0.43 + lean, -1.3], [s * 0.52 + lean + (s > 0 ? 0.2 : 0), tip + 0.2]], [0.1, 0.14, 0.05], 0);
    } else if (kind === 'side') pen.limb(base, [[s * 0.75 + lean, -0.34], [s * 1.2 + lean, -0.38], [s * 1.52 + lean, -0.16]], [0.17, 0.22, 0.05]);
  }
}

/** Head of an animal with a radius of one. Looks to the left (-1), to us (0) or to the right (1). */
function beastHead(pen: Pen, coat: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => beastHead(other, coat, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const { species, base, soft, mark, pink } = coat;
  const front = face === 0;
  const lean = front ? 0 : -0.16;
  const cx = front ? 0 : 0.34;
  const feature = distinct(base, [look.ink, look.pale], 95);
  const nose = distinct(soft, [look.ink, look.pale], 95);
  if (species === 'lion') {
    for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, lean, 0), 0.42);
    pen.disc(mark, lean, 0, 1.2);
  }
  if (species === 'sheep') for (let i = 0; i < 9; i++) pen.ball(mark, ...polar(0.86, Math.PI * (0.8 + i * 0.175), lean, -0.1), 0.42);
  beastEars(pen, coat, lean);
  if (species === 'goat') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.3 + lean, -0.7], [s * 0.42 + lean - 0.1, -1.35], [s * 0.78 + lean - 0.3, -1.8]], [0.19, 0.15, 0.04]);
  if (species === 'cow') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.5 + lean, -0.72], [s * 0.96 + lean, -0.92], [s * 1.02 + lean, -1.34]], [0.15, 0.13, 0.04]);
  if (species === 'hen') for (const [x, r] of [[-0.3, 0.24], [0.02, 0.32], [0.34, 0.24]]) pen.ball(pink, x, -1, r);
  const long = species === 'horse' || species === 'camel' || species === 'goat' || species === 'cow';
  if (species === 'croc' && !front) pen.blob(base, [[-0.8, -0.3], [-0.3, -0.8], [0.4, -0.6], [1.2, -0.12], [2.1, -0.1], [2.25, 0.25], [1.9, 0.5], [0.6, 0.62], [-0.5, 0.6]]);
  else if (species === 'frog') {
    for (const s of [-1, 1]) pen.ball(base, s * 0.55 + (front ? 0 : 0.1), -0.68, 0.38);
    pen.ball(base, 0, 0.08, 1.12, 0.78);
  } else if (species === 'fox' || species === 'mongoose') pen.blob(base, front ? [[0, -0.86], [0.7, -0.66], [1.02, 0], [0.5, 0.62], [0, 0.98], [-0.5, 0.62], [-1.02, 0], [-0.7, -0.66]] : [[-0.1, -0.86], [0.55, -0.62], [0.8, -0.05], [1.5, 0.42], [0.9, 0.74], [0, 0.84], [-0.86, 0.5], [-1, -0.2], [-0.7, -0.68]]);
  else pen.ball(base, 0, 0, long ? 0.84 : 0.98, long ? 0.88 : 0.93);
  if (species === 'sheep' || species === 'camel') for (const [x, r] of [[-0.42, 0.34], [0, 0.42], [0.4, 0.32]]) pen.ball(mark, x + lean, -0.84, r);
  if (species === 'horse') pen.limb(mark, [[-0.1 + lean, -1.05], [0.05 + lean, -0.6], [0.2 + lean, -0.25]], [0.3, 0.26, 0.05]);
  // Marks and muzzle
  const face2 = (x: number) => (front ? x : 0.34 + x * 0.72);
  if (species === 'badger') {
    pen.clip((c) => c.ellipse(0, 0, 0.98, 0.93, 0, 0, TAU), () => {
      pen.flat(soft, cx - 1.2, -1, 2.4, 2);
      for (const s of [-1, 1]) pen.limb(mark, [[cx + s * 0.62, -1], [cx + s * 0.42, -0.1], [cx + s * 0.3, 0.6]], [0.24, 0.26, 0.1], 0);
    });
  }
  if (species === 'fox' || species === 'mongoose') {
    const trace = (c: Ctx) => traceSmooth(c, front ? [[-1.02, 0.05], [-0.42, 0.08], [0, 0.42], [0.42, 0.08], [1.02, 0.05], [0.5, 0.64], [0, 0.98], [-0.5, 0.64]] : [[-0.9, 0.36], [-0.2, 0.12], [0.6, 0.38], [1.5, 0.44], [0.9, 0.74], [0, 0.84]]);
    pen.form(soft, trace, 0);
    pen.ball(nose, front ? 0 : 1.46, front ? 0.72 : 0.38, 0.17, 0.14, 0, 0);
  } else if (species === 'monkey') {
    for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.34), -0.08, 0.42, 0.44);
    pen.disc(soft, cx, 0.4, 0.62, 0.42);
    for (const s of [-1, 1]) pen.disc(nose, cx + s * 0.09, 0.2, 0.05);
  } else if (species === 'penguin' || species === 'owl' || species === 'duck' || species === 'hen') {
    if (species === 'penguin' || species === 'owl') for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.38), 0, species === 'owl' ? 0.5 : 0.42, species === 'owl' ? 0.5 : 0.56);
    if (species === 'owl') for (const s of [-1, 1]) pen.poly(base, [[s * 0.4 + lean, -0.76], [s * 0.92 + lean, -1.3], [s * 0.92 + lean, -0.4]]);
    const beak = species === 'hen' ? mark : pink;
    if (front) pen.form(beak, (c) => c.ellipse(0, 0.36, species === 'duck' ? 0.52 : 0.24, 0.24, 0, 0, TAU));
    else if (species === 'duck') pen.blob(beak, [[0.7, 0.05], [1.2, 0.22], [1.7, 0.2], [1.66, 0.46], [0.8, 0.56]]);
    else pen.poly(beak, [[0.78, 0.02], [1.5, 0.32], [0.72, 0.5]]);
    if (species === 'hen') pen.ball(pink, front ? 0 : 0.8, 0.82, 0.17, 0.26);
  } else if (species === 'pig') {
    pen.ball(pink, front ? 0 : 0.78, 0.26, front ? 0.42 : 0.34, 0.33);
    for (const s of [-1, 1]) pen.disc(deep(look, pink, 0.55), (front ? 0 : 0.84) + s * 0.13, 0.26, 0.07, 0.11);
  } else if (species === 'elephant') {
    pen.limb(base, front ? [[0, 0.1], [0.04, 0.8], [0.34, 1.3], [0.72, 1.16]] : [[0.62, 0.1], [1.08, 0.7], [1.2, 1.3], [1.62, 1.42]], [0.36, 0.28, 0.2, 0.15]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, base, 0.35), 0.05, front ? [-0.2, 0.5 + i * 0.2] : [0.72 + i * 0.12, 0.6 + i * 0.22], front ? [0.18, 0.5 + i * 0.2] : [1.08 + i * 0.08, 0.5 + i * 0.22]);
  } else if (species === 'croc') {
    if (front) pen.ball(light(look, base, 0.2), 0, 0.45, 0.76, 0.42);
    const [from, to, y] = front ? [-0.6, 0.6, 0.52] : [0.5, 2, 0.3];
    for (let i = 0; i < 6; i++) pen.facet(look.pale, [mix(from, to, i / 6), y], [mix(from, to, (i + 1) / 6), y], [mix(from, to, (i + 0.5) / 6), y + 0.2]);
    pen.line(feature, 0.07, [from, y], [to, y]);
  } else if (species !== 'frog' && species !== 'badger') {
    const [mx, my, rx, ry] = long ? [front ? 0 : 0.62, 0.48, 0.62, 0.46] : species === 'mouse' || species === 'mole' ? [front ? 0 : 0.72, 0.32, 0.36, 0.26] : [front ? 0 : 0.58, 0.34, 0.5, 0.38];
    pen.ball(soft, mx, my, rx, ry, 0, front ? 0 : undefined);
    if (long) for (const s of [-1, 1]) pen.disc(nose, mx + (front ? 0 : 0.2) + s * 0.2, my - 0.1, 0.07, 0.09);
    else pen.disc(species === 'mouse' || species === 'mole' || species === 'rabbit' ? pink : nose, mx + (front ? 0 : rx * 0.66), my - ry * 0.55, 0.19, 0.14);
  } else if (species === 'badger') pen.disc(nose, front ? 0 : 0.72, 0.42, 0.2, 0.15);
  if (species === 'dog') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.5 + lean, -0.86], [s * 1.02 + lean, -0.72], [s * 1.3 + lean, 0], [s * 1.16 + lean, 0.56], [s * 0.86 + lean, 0.3], [s * 0.78 + lean, -0.36]]);
  // Eyes
  const eyeY = species === 'frog' ? -0.72 : -0.12;
  for (const s of [-1, 1]) {
    const x = species === 'frog' ? s * 0.55 + (front ? 0 : 0.1) : species === 'croc' && !front ? 0.02 + s * 0.24 : face2(s * 0.38);
    const y = species === 'croc' && !front ? -0.44 : eyeY;
    const dark = species === 'badger' ? distinct(mark, [look.pale, look.ink], 95) : species === 'penguin' || species === 'owl' || species === 'monkey' ? nose : feature;
    if (species === 'frog') pen.disc(look.pale, x, y, 0.26);
    const tone = species === 'frog' ? distinct(look.pale, [look.ink, base], 95) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, y, 0.11, 0.14);
  }
  // Mouth
  const lip = species === 'frog' ? feature : nose;
  if (['penguin', 'owl', 'duck', 'hen', 'croc', 'elephant', 'pig'].includes(species)) return;
  const [ux, uy] = species === 'frog' ? [front ? 0 : 0.2, 0.2] : front ? [0, long ? 0.6 : species === 'fox' || species === 'mongoose' ? 0.5 : 0.42] : [long ? 0.7 : species === 'fox' || species === 'mongoose' ? 1 : 0.66, long ? 0.66 : species === 'fox' || species === 'mongoose' ? 0.52 : 0.44];
  if (mood === 'laugh' || mood === 'open') pen.form(lip, (c) => c.ellipse(ux, uy + 0.12, 0.17, mood === 'open' ? 0.14 : 0.18, 0, 0, TAU), 0);
  else pen.arc(lip, 0.075, ux, uy - 0.02, species === 'frog' ? 0.6 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'beaver': return make(lerpColor(n(22, 0.42), ink, 0.1), light(look, brown, 0.5), ink);
    case 'walrus': return make(lerpColor(brown, grey, 0.35), light(look, brown, 0.55), pale);
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

interface Build {
  /** Length of the body, half its height, length of the legs */
  long: number;
  girth: number;
  leg: number;
  /** From the shoulder to the head */
  neck: Dot;
  head: number;
  thick?: number;
  tail?: 'tuft' | 'up' | 'bush' | 'stub' | 'ring';
  hoof?: string;
}

/** An animal on four legs seen from the side, standing on y = 0 and looking to the right */
function beastWalk(pen: Pen, coat: Coat, { long, girth, leg, neck, head, thick = 0.055, tail = 'tuft', hoof }: Build, step = 0.5, mood: Mood = 'smile', over?: () => void, face = 1) {
  const { look } = pen;
  const { base } = coat;
  const far = deep(look, base, 0.18);
  const back = -leg - girth;
  const [hx, sx] = [-long / 2, long / 2];
  const foot = hoof ?? deep(look, base, 0.45);
  const swing = (step - 0.5) * 0.34;
  const limb = (x: number, dx: number, color: string, hind: boolean) => {
    const knee: Dot = [x + dx * 0.5 + (hind ? 0.045 : 0.02), -leg * 0.52];
    pen.limb(color, [[x, back + girth * 0.5], knee, [x + dx, -0.02]], [thick * (hind ? 1.7 : 1.4), thick, thick * 0.82]);
    pen.limb(foot, [[x + dx, -0.03], [x + dx + 0.03, -0.02]], [thick * 0.95, thick * 0.9]);
  };
  limb(hx + 0.12, swing + 0.06, far, true);
  limb(sx - 0.06, -swing + 0.06, far, false);
  if (tail === 'tuft') {
    pen.limb(base, [[hx, back - girth * 0.4], [hx - 0.14, back], [hx - 0.13, -leg * 0.8]], [0.03, 0.022, 0.018]);
    pen.ball(coat.mark, hx - 0.13, -leg * 0.74, 0.045, 0.07);
  } else if (tail === 'up') pen.limb(base, [[hx, back - girth * 0.5], [hx - 0.15, back - girth], [hx - 0.1, back - girth - 0.26]], [0.045, 0.04, 0.025]);
  else if (tail === 'bush') pen.limb(base, [[hx, back - girth * 0.3], [hx - 0.24, back - 0.06], [hx - 0.46, back + 0.08]], [0.05, 0.12, 0.03]);
  else if (tail === 'ring') pen.arc(base, 0.035, hx - 0.05, back - girth * 0.5, 0.05, 1, 6);
  else pen.limb(base, [[hx, back - girth * 0.6], [hx - 0.09, back - girth * 0.9]], [0.05, 0.03]);
  const at: Dot = [sx + neck[0], back + neck[1]];
  if (neck[1] < -0.05) pen.limb(base, [[sx - 0.05, back], [sx + neck[0] * 0.55, back + neck[1] * 0.42], at], [girth * 0.82, girth * 0.52, head * 0.62]);
  const body: Dot[] = [[hx - 0.03, back - girth * 0.1], [hx + 0.08, back - girth], [0, back - girth * 0.9], [sx - 0.04, back - girth * 1.02], [sx + 0.08, back - girth * 0.1], [sx - 0.02, back + girth * 0.9], [0, back + girth], [hx + 0.08, back + girth * 0.8]];
  pen.blob(base, body);
  if (over) pen.clip((c) => traceSmooth(c, body), over);
  limb(hx + 0.04, -swing, base, true);
  limb(sx - 0.02, swing, base, false);
  pen.at(at[0], at[1], head, (p) => beastHead(p, coat, face, mood), 0, false, 0.09);
}

const BUILDS: Record<'camel' | 'goat' | 'dog' | 'lion' | 'cow' | 'horse' | 'fox' | 'pig' | 'sheep', Build> = {
  camel: { long: 0.66, girth: 0.17, leg: 0.52, neck: [0.34, -0.42], head: 0.13, thick: 0.042 },
  goat: { long: 0.6, girth: 0.17, leg: 0.36, neck: [0.18, -0.26], head: 0.14, thick: 0.036, tail: 'stub' },
  dog: { long: 0.52, girth: 0.14, leg: 0.26, neck: [0.14, -0.2], head: 0.17, thick: 0.045, tail: 'up' },
  lion: { long: 0.72, girth: 0.18, leg: 0.34, neck: [0.14, -0.14], head: 0.18, thick: 0.06 },
  cow: { long: 0.8, girth: 0.24, leg: 0.36, neck: [0.2, -0.12], head: 0.18, thick: 0.05 },
  horse: { long: 0.74, girth: 0.19, leg: 0.5, neck: [0.24, -0.36], head: 0.15, thick: 0.048 },
  fox: { long: 0.52, girth: 0.13, leg: 0.24, neck: [0.15, -0.14], head: 0.16, thick: 0.038, tail: 'bush' },
  pig: { long: 0.5, girth: 0.21, leg: 0.18, neck: [0.16, -0.04], head: 0.19, thick: 0.05, tail: 'ring' },
  sheep: { long: 0.5, girth: 0.2, leg: 0.24, neck: [0.17, -0.1], head: 0.14, thick: 0.035, tail: 'stub' },
};

// ── Cloth, tiles and other ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** At least five clear colours for cloth, all easy to tell from what lies behind */
function clothsOf(look: Look, behind: string): string[] {
  const { brights, single, pale, ink } = look;
  const base = single ? [0.5, 0.78, 0.3, 0.64, 0.9].map((level) => toned(look, brights[0], level)) : brights.length < 5 ? Array.from({ length: 6 }, (_, i) => toned(look, brights[i % brights.length], [0.56, 0.74, 0.42][Math.floor(i / brights.length) % 3])) : brights;
  return base.map((color) => {
    const own = toned(look, color, Math.max(0.42, Math.min(0.84, levelOf(look, color))));
    return distinct(behind, [own, light(look, own, 0.4), deep(look, own, 0.4), pale, ink], 60);
  });
}

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

// ── Pictures for balloons, one unit to each side ─────────

interface Inks {
  look: Look;
  line: string;
  tone: (hue: number, level: number) => string;
}
type Picture = (pen: Pen, inks: Inks) => void;

const PICTURES = {
  sea: (pen, { tone, line }) => {
    const blue = tone(205, 0.5);
    for (const [i, y] of [-0.55, 0.05, 0.65].entries()) pen.stroke(i === 1 ? line : blue, 0.24, (c) => {
      c.moveTo(-1.1, y + 0.1);
      for (let k = 0; k < 3; k++) c.bezierCurveTo(-0.9 + k * 0.73, y - 0.42, -0.65 + k * 0.73, y - 0.42, -0.37 + k * 0.73, y + 0.1);
    });
  },
  fork: (pen, { tone, line, look }) => {
    pen.ball(look.pale, 0, 0, 0.6);
    pen.disc(tone(200, 0.75), 0, 0, 0.36);
    pen.line(line, 0.15, [-0.98, -0.2], [-0.98, 0.85]);
    for (const x of [-1.18, -0.98, -0.78]) pen.line(line, 0.1, [x, -0.8], [x, -0.35]);
    pen.arc(line, 0.12, -0.98, -0.36, 0.2, 0, Math.PI);
    pen.limb(line, [[0.98, -0.76], [1, 0]], [0.12, 0.14], 0);
    pen.line(line, 0.15, [0.98, 0], [0.98, 0.85]);
  },
  bed: (pen, { tone, line, look }) => {
    pen.line(line, 0.18, [-1.1, -0.7], [-1.1, 0.8]);
    pen.line(line, 0.18, [1.1, -0.1], [1.1, 0.8]);
    pen.box(tone(4, 0.5), -1.05, 0, 2.1, 0.48, 0.12);
    pen.ball(look.pale, -0.68, -0.18, 0.34, 0.22);
    pen.form(tone(46, 0.72), (c) => {
      c.arc(0.46, -0.66, 0.42, 0.9, 5.2);
      c.arc(0.66, -0.7, 0.32, 4.9, 1.3, true);
      c.closePath();
    });
  },
  hook: (pen, { tone, line }) => { // Means nothing at all
    pen.curve(line, 0.24, [...Array.from({ length: 13 }, (_, i): Dot => polar(0.12 + i * 0.052, i * 0.82, -0.2, -0.25)), [0.2, 0.62], [0.62, 0.3], [1.02, 0.66]]);
    for (const [x, y] of [[0.86, -0.72], [-0.86, 0.78]]) pen.disc(tone(4, 0.5), x, y, 0.21);
  },
  ice: (pen, { tone, look }) => {
    pen.poly(tone(34, 0.66), [[-0.42, -0.02], [0.42, -0.02], [0, 1.1]]);
    pen.ball(tone(345, 0.7), -0.26, -0.26, 0.36);
    pen.ball(look.pale, 0.28, -0.26, 0.36);
    pen.ball(tone(24, 0.42), 0, -0.7, 0.36);
  },
  ship: (pen, { tone, line, look }) => {
    pen.line(line, 0.12, [0, 0.4], [0, -1.05]);
    pen.poly(look.pale, [[0.1, -1], [0.9, 0.22], [0.1, 0.22]]);
    pen.poly(tone(46, 0.74), [[-0.1, -0.8], [-0.72, 0.22], [-0.1, 0.22]]);
    pen.poly(tone(4, 0.5), [[-1.1, 0.38], [1.1, 0.38], [0.74, 0.92], [-0.74, 0.92]]);
  },
  hill: (pen, { tone, look }) => {
    pen.poly(tone(210, 0.42), [[-1.2, 0.85], [-0.3, -0.85], [0.6, 0.85]]);
    pen.poly(tone(210, 0.56), [[-0.2, 0.85], [0.52, -0.35], [1.25, 0.85]]);
    pen.facet(look.pale, [-0.3, -0.85], [0.02, -0.25], [-0.2, -0.38], [-0.34, -0.12], [-0.62, -0.25]);
  },
  camel: (pen, { tone, look }) => pen.at(-0.25, 0.95, 1.55, (p) => beastWalk(p, coatOf(look, 'camel'), { ...BUILDS.camel, thick: 0.06, neck: [0.3, -0.34], head: 0.16 }, 0.5, 'smile', () => p.flat(tone(4, 0.5), -0.14, -1, 0.28, 0.6)), 0, false, 0.03),
  sun: (pen, { tone }) => {
    const gold = tone(46, 0.74);
    for (let i = 0; i < 10; i++) pen.line(gold, 0.17, polar(0.74, (i / 10) * TAU), polar(1.05, (i / 10) * TAU));
    pen.ball(gold, 0, 0, 0.52);
  },
  tower: (pen, { tone, line }) => {
    pen.poly(tone(32, 0.66), [[-0.5, 0.95], [0.5, 0.95], [0.34, -0.42], [-0.34, -0.42]]);
    pen.poly(tone(4, 0.5), [[-0.55, -0.4], [0.55, -0.4], [0, -1.15]]);
    pen.disc(line, 0, -0.06, 0.15);
    pen.form(line, (c) => {
      c.moveTo(-0.17, 0.95);
      c.lineTo(-0.17, 0.62);
      c.arc(0, 0.62, 0.17, Math.PI, 0);
      c.lineTo(0.17, 0.95);
    }, 0);
  },
  fish: (pen, { tone, line, look }) => {
    const color = tone(20, 0.6);
    pen.poly(color, [[0.55, 0], [1.15, -0.5], [1.15, 0.5]]);
    pen.ball(color, -0.15, 0, 0.88, 0.52);
    pen.arc(look.pale, 0.1, -0.7, 0, 0.45, -0.8, 0.8);
    pen.disc(line, -0.65, -0.12, 0.1);
  },
  ways: (pen, { tone, line }) => { // Everywhere
    for (let i = 0; i < 6; i++) pen.at(0, 0, 1, (p) => {
      const color = i % 2 ? line : tone(4, 0.5);
      p.line(color, 0.15, [0.2, 0], [0.72, 0]);
      p.facet(color, [0.62, -0.26], [1.12, 0], [0.62, 0.26]);
    }, (i / 6) * TAU + 0.3);
  },
  pot: (pen, { tone }) => {
    const color = tone(150, 0.46);
    pen.arc(color, 0.15, 0.78, 0.12, 0.32, -1.6, 1.6);
    pen.limb(color, [[-0.6, 0.35], [-0.95, 0], [-1.15, -0.32]], [0.18, 0.12, 0.09]);
    pen.ball(color, 0, 0.18, 0.76, 0.64);
    pen.ball(color, 0, -0.5, 0.36, 0.13);
    pen.ball(color, 0, -0.7, 0.12);
  },
  key: (pen, { tone }) => {
    const gold = tone(44, 0.66);
    pen.arc(gold, 0.24, -0.62, 0, 0.38, 0, TAU);
    pen.line(gold, 0.22, [-0.2, 0], [1.05, 0]);
    for (const x of [0.62, 0.98]) pen.line(gold, 0.2, [x, 0], [x, 0.42]);
  },
  heart: (pen, { tone }) => pen.form(tone(4, 0.5), (c) => {
    c.moveTo(0, 0.9);
    c.bezierCurveTo(-1.6, -0.2, -0.75, -1.3, 0, -0.42);
    c.bezierCurveTo(0.75, -1.3, 1.6, -0.2, 0, 0.9);
  }),
  duck: (pen, { tone, line }) => {
    const color = tone(48, 0.8);
    pen.blob(color, [[-1.05, -0.1], [-0.4, 0.05], [0.3, 0], [0.8, 0.25], [0.55, 0.8], [-0.5, 0.82], [-0.95, 0.4]]);
    pen.poly(tone(22, 0.58), [[0.75, -0.55], [1.2, -0.36], [0.72, -0.24]]);
    pen.ball(color, 0.42, -0.42, 0.42);
    pen.disc(line, 0.54, -0.52, 0.09);
  },
} satisfies Record<string, Picture>;

interface Flat {
  look: Look;
  tone: (hue: number, level: number) => string;
  cloths: readonly string[];
  white: string;
  wood: string;
}

// ── Tracks ─────────

/** A line with round corners, as points that lie close together */
function rounded(points: readonly Dot[], radius = 0.36): Dot[] {
  const result: Dot[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const [ab, bc] = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
    const r = Math.min(radius, ab / 2, bc / 2);
    const [from, to] = [between(b, a, r / ab), between(b, c, r / bc)];
    for (let k = 0; k <= 6; k++) result.push(between(between(from, b, k / 6), between(b, to, k / 6), k / 6));
  }
  return [...result, points[points.length - 1]];
}

/** Place and heading at a part of the whole length */
function spotOn(points: readonly Dot[], share: number): [Dot, number] {
  const parts = points.slice(1).map((point, i) => Math.hypot(point[0] - points[i][0], point[1] - points[i][1]));
  let left = parts.reduce((sum, part) => sum + part, 0) * share;
  for (let i = 0; i < parts.length; i++) {
    if (left <= parts[i] || i === parts.length - 1) return [between(points[i], points[i + 1], parts[i] ? left / parts[i] : 0), Math.atan2(points[i + 1][1] - points[i][1], points[i + 1][0] - points[i][0])];
    left -= parts[i];
  }
  return [points[0], 0];
}

const ring = (x: number, y: number, r: number, from: number, to: number): Dot[] => Array.from({ length: 21 }, (_, i): Dot => polar(r, mix(from, to, i / 20), x, y));

// ── Robots from above, one unit in radius, driving to the right ─────────

type Emblem = (pen: Pen, color: string) => void;
/** Shapes where a racing car has its number */
const EMBLEMS: readonly Emblem[] = [
  (pen, color) => pen.form(color, (c) => starTrace(c, 0, 0, 0.5)),
  (pen, color) => pen.form(color, (c) => {
    c.arc(0, 0, 0.42, 0.7, 5.6);
    c.arc(0.2, 0, 0.32, 5.2, 1.1, true);
    c.closePath();
  }),
  (pen, color) => pen.poly(color, [[0.42, 0], [-0.3, -0.4], [-0.3, 0.4]]),
  (pen, color) => {
    for (let i = 0; i < 6; i++) pen.disc(color, ...polar(0.28, (i / 6) * TAU), 0.17);
    pen.disc(pen.look.pale, 0, 0, 0.14);
  },
  (pen, color) => {
    pen.disc(color, 0, 0, 0.42);
    pen.disc(pen.look.pale, 0, 0, 0.27);
    pen.disc(color, 0, 0, 0.13);
  },
  (pen, color) => pen.poly(color, [[0, -0.44], [0.42, 0], [0, 0.44], [-0.42, 0]]),
  (pen, color) => pen.form(color, (c) => {
    c.moveTo(0, 0.42);
    c.bezierCurveTo(-0.76, -0.08, -0.36, -0.62, 0, -0.2);
    c.bezierCurveTo(0.36, -0.62, 0.76, -0.08, 0, 0.42);
  }),
  (pen, color) => {
    for (const y of [-0.24, 0.1]) pen.flat(color, -0.4, y, 0.8, 0.16);
  },
];

function robot(pen: Pen, { look, white, tone }: Flat, color: string, emblem: number, mood: 'race' | 'shut' | 'worry', turn: number) {
  const { ink } = look;
  const dark = deep(look, color, 0.34);
  // Brushes
  for (const s of [-1, 1]) for (let i = 0; i < 5; i++) pen.line(ink, 0.05, [0.66, s * 0.76], polar(0.42, (i / 5) * TAU + s, 0.66, s * 0.76));
  pen.ball(dark, 0, 0, 1);
  pen.ball(color, -0.04, 0, 0.84);
  pen.stroke(lerpColor(ink, look.pale, 0.2), 0.17, (c) => c.arc(0, 0, 0.94, -0.95, 0.95));
  if (emblem % 3 === 0) for (const y of [-0.62, 0.62]) pen.line(white, 0.1, [-0.5, y], [0.4, y]);
  pen.at(-0.32, 0, 1, (p) => {
    p.ball(white, 0, 0, 0.46);
    EMBLEMS[emblem](p, distinct(white, [color, dark, ink], 90));
  }, -turn, false, 0.05);
  for (const s of [-1, 1]) {
    pen.ball(white, 0.5, s * 0.27, 0.23);
    if (mood === 'shut') pen.arc(ink, 0.07, 0.5, s * 0.27, 0.12, -1.2, 1.2);
    else pen.disc(ink, mood === 'worry' ? 0.42 : 0.58, s * 0.27, 0.11);
  }
  pen.disc(tone(4, 0.55), -0.72, 0.42, 0.08);
}

// ── Cats from above ─────────

function cat(pen: Pen, coat: Coat, pose: 'ride' | 'sleep' | 'sit' | 'paw') {
  const { look } = pen;
  const { base, soft, mark } = coat;
  if (pose === 'sleep') {
    pen.ball(base, 0, 0, 0.44, 0.38);
    pen.limb(base, [[0.4, 0.06], [0.28, 0.4], [-0.12, 0.42]], [0.09, 0.08, 0.05]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, base, 0.3), 0.034, [[0.02 + k * 0.13, -0.34 + k * 0.03], [0.08 + k * 0.13, -0.18], [0.04 + k * 0.13, -0.06]]);
    pen.at(-0.26, 0.08, 0.26, (p) => beastHead(p, coat, 0, 'sleep'), -0.3, false, 0.08);
    return;
  }
  const back = pose === 'ride' ? -0.16 : 0;
  pen.limb(base, [[-0.3 + back, 0], [-0.62 + back, 0.12], [-0.7 + back, -0.2], [-0.94 + back, -0.24]], [0.07, 0.07, 0.06, 0.045]);
  pen.ball(base, back, 0, 0.38, 0.29);
  pen.disc(soft, back + 0.12, 0, 0.16, 0.13);
  for (const k of [0, 1, 2]) pen.curve(deep(look, base, mark === base ? 0.1 : 0.32), 0.036, [[-0.3 + k * 0.12 + back, -0.18], [-0.25 + k * 0.12 + back, 0], [-0.3 + k * 0.12 + back, 0.18]]);
  for (const s of [-1, 1]) {
    const reach: Dot = pose === 'paw' && s > 0 ? [0.72, 0.28] : [0.4 + back, s * 0.3];
    pen.limb(base, [[0.14 + back, s * 0.18], reach], [0.085, 0.08]);
    pen.disc(soft, ...reach, 0.05);
  }
}

// ── What stands in the rooms, seen from above ─────────

type Piece = (pen: Pen, flat: Flat, color: string, second: string) => void;

const PIECES = {
  sofa: (pen, { look, white }, color, second) => {
    pen.box(deep(look, color, 0.25), -0.92, -0.42, 1.84, 0.84, 0.14);
    for (const x of [-0.7, 0.01]) pen.box(color, x, -0.2, 0.69, 0.6, 0.08);
    for (const x of [-0.92, 0.72]) pen.box(light(look, color, 0.2), x, -0.4, 0.2, 0.82, 0.09);
    pen.at(-0.44, 0, 1, (p) => p.box(second, -0.18, -0.18, 0.36, 0.36, 0.06), 0.3);
    pen.at(0.42, -0.04, 1, (p) => p.box(white, -0.16, -0.16, 0.32, 0.32, 0.06), -0.24);
  },
  table: (pen, { look, wood, white, tone }, color) => {
    for (let i = 0; i < 4; i++) pen.at(...polar(0.62, (i / 4) * TAU + 0.785), 1, (p) => {
      p.box(color, -0.15, -0.17, 0.34, 0.34, 0.07);
      p.limb(deep(look, color, 0.3), [[0.2, -0.16], [0.2, 0.16]], [0.04, 0.04]);
    }, (i / 4) * TAU + 0.785);
    pen.ball(wood, 0, 0, 0.56);
    pen.arc(deep(look, wood, 0.2), 0.02, 0, 0, 0.47, 0, TAU);
    for (let i = 0; i < 4; i++) {
      const [x, y] = polar(0.33, (i / 4) * TAU + 0.785);
      pen.ball(white, x, y, 0.13);
      pen.disc(tone([4, 46, 130, 24][i], 0.6), x, y, 0.065);
    }
    pen.ball(tone(205, 0.58), 0, 0, 0.09);
  },
  bed: (pen, { look, white, wood }, color, second) => {
    pen.box(wood, -0.62, -0.84, 1.24, 1.66, 0.06);
    pen.box(white, -0.56, -0.74, 1.12, 1.5, 0.08);
    for (const x of [-0.5, 0.04]) pen.box(light(look, second, 0.6), x, -0.7, 0.46, 0.32, 0.1);
    printed(pen, color, (c) => c.roundRect(-0.6, -0.26, 1.2, 1.06, 0.06), [-0.6, -0.26, 0.6, 0.8], 'checks', light(look, color, 0.3), 0.2);
    pen.box(light(look, color, 0.6), -0.6, -0.32, 1.2, 0.17, 0.04);
  },
  plant: (pen, { look, tone }, color) => {
    const leaf = tone(130, 0.46);
    pen.ball(color, 0, 0, 0.25);
    for (let i = 0; i < 9; i++) pen.at(0, 0, 1, (p) => {
      p.blob(i % 2 ? leaf : light(look, leaf, 0.25), [[0, 0], [0.22, -0.1], [0.46, 0], [0.22, 0.1]]);
      p.line(deep(look, leaf, 0.3), 0.016, [0.05, 0], [0.38, 0]);
    }, (i / 9) * TAU);
  },
  shelf: (pen, { cloths, wood }) => {
    pen.box(wood, -0.86, -0.19, 1.72, 0.38, 0.03);
    for (let i = 0; i < 13; i++) pen.box(cloths[wrap(i * 2, cloths.length)], -0.79 + i * 0.122, -0.12 + wrap(i * 3, 4) * 0.012, 0.1, 0.27, 0.01);
  },
  bath: (pen, { look, white, tone }) => {
    pen.box(white, -0.86, -0.44, 1.72, 0.88, 0.36);
    pen.box(tone(200, 0.66), -0.72, -0.31, 1.44, 0.62, 0.28);
    for (const [x, y, r] of [[-0.5, 0.1, 0.14], [-0.34, -0.08, 0.16], [-0.2, 0.14, 0.12], [0.02, -0.14, 0.1]]) pen.disc(white, x, y, r);
    pen.at(0.3, 0.02, 0.2, (p) => PICTURES.duck(p, { look, line: look.ink, tone }), 0, false, 0.08);
    pen.box(lerpColor(look.ink, look.pale, 0.6), 0.68, -0.08, 0.2, 0.16, 0.04);
  },
  stove: (pen, { look, white, tone, wood }) => {
    pen.box(wood, -0.96, -0.3, 1.92, 0.6, 0.03);
    pen.box(white, -0.3, -0.27, 0.62, 0.54, 0.03);
    for (const [x, y] of [[-0.15, -0.12], [0.17, -0.12], [-0.15, 0.13]]) {
      pen.ball(look.ink, x, y, 0.1);
      pen.arc(tone(4, 0.55), 0.025, x, y, 0.055, 0, TAU);
    }
    pen.limb(look.ink, [[0.2, 0.13], [0.5, 0.2]], [0.03, 0.03]);
    pen.ball(lerpColor(look.ink, look.pale, 0.3), 0.17, 0.13, 0.14);
    pen.ball(white, 0.17, 0.13, 0.1, 0.09, 0, 0);
    pen.disc(tone(46, 0.72), 0.18, 0.13, 0.045);
    pen.box(lerpColor(look.ink, look.pale, 0.68), -0.86, -0.2, 0.46, 0.4, 0.08);
    pen.box(tone(28, 0.62), 0.5, -0.2, 0.36, 0.34, 0.03);
    for (const [x, y] of [[0.6, -0.1], [0.72, 0.02]]) pen.ball(tone(4, 0.52), x, y, 0.055);
  },
  desk: (pen, { look, wood, white, tone }, color) => {
    pen.ball(color, 0.02, 0.44, 0.25);
    pen.box(wood, -0.72, -0.34, 1.44, 0.66, 0.04);
    pen.box(lerpColor(look.ink, look.pale, 0.6), -0.24, -0.2, 0.5, 0.4, 0.03);
    pen.box(tone(205, 0.6), -0.22, -0.18, 0.46, 0.17, 0.01);
    pen.at(0.46, 0.02, 1, (p) => p.box(white, -0.13, -0.17, 0.26, 0.34, 0.01), 0.24);
    pen.ball(tone(46, 0.74), -0.5, -0.1, 0.15);
    pen.disc(white, -0.5, -0.1, 0.07);
  },
  basin: (pen, { white, tone, look }, color) => {
    pen.box(color, -0.42, -0.3, 0.84, 0.6, 0.04);
    pen.ball(white, 0, 0.02, 0.3, 0.2);
    pen.disc(tone(200, 0.68), 0, 0.03, 0.2, 0.12);
    pen.limb(lerpColor(look.ink, look.pale, 0.6), [[0, -0.22], [0, -0.06]], [0.035, 0.03]);
  },
} satisfies Record<string, Piece>;

type Thing = (pen: Pen, flat: Flat, color: string, second: string) => void;
/** Things that nobody has picked up */
const THINGS = {
  sock: (pen, { look }, color, second) => { // The last obstacle
    const trace = (c: Ctx) => traceSmooth(c, [[-0.2, -0.62], [0.16, -0.62], [0.18, -0.1], [0.24, 0.12], [0.6, 0.22], [0.68, 0.42], [0.54, 0.58], [0.06, 0.54], [-0.18, 0.32], [-0.2, -0.1]]);
    printed(pen, color, trace, [-0.3, -0.66, 0.7, 0.6], 'bars', second, 0.17, second);
    pen.limb(light(look, color, 0.5), [[-0.19, -0.6], [0.16, -0.6]], [0.07, 0.07]);
    pen.disc(light(look, color, 0.5), 0.56, 0.42, 0.12, 0.14);
  },
  bricks: (pen, { cloths }) => {
    for (const [i, [x, y, t]] of ([[-0.24, -0.06, 0.3], [0.12, 0.14, -0.4], [0.14, -0.26, 0.9]] as const).entries()) pen.at(x, y, 1, (p) => {
      p.box(cloths[wrap(i * 2 + 1, cloths.length)], -0.17, -0.1, 0.34, 0.2, 0.02);
      for (const k of [-0.08, 0.08]) p.ball(cloths[wrap(i * 2 + 1, cloths.length)], k, 0, 0.045);
    }, t);
  },
  slippers: (pen, { look }, color) => {
    for (const s of [-1, 1]) pen.at(s * 0.14, s * 0.05, 1, (p) => {
      p.box(deep(look, color, 0.35), -0.1, -0.26, 0.2, 0.52, 0.1);
      p.box(color, -0.12, -0.28, 0.24, 0.27, [0.12, 0.12, 0.02, 0.02]);
      p.ball(look.pale, 0, -0.17, 0.05);
    }, s * 0.14);
  },
  wool: (pen, { look }, color) => {
    pen.curve(color, 0.04, [[0.16, 0.1], [0.42, 0.2], [0.4, -0.1], [0.66, -0.04]]);
    pen.ball(color, 0, 0, 0.23);
    for (const k of [-0.1, 0, 0.1]) pen.curve(deep(look, color, 0.3), 0.022, [[-0.17, k - 0.04], [0, k + 0.05], [0.17, k - 0.06]]);
  },
  cup: (pen, { white, tone }) => {
    pen.blob(tone(24, 0.44), [[0.1, 0], [0.4, -0.16], [0.66, 0.02], [0.5, 0.2], [0.24, 0.16]], 0);
    pen.arc(white, 0.05, -0.2, -0.16, 0.09, 1.6, 5.6);
    pen.box(white, -0.24, -0.13, 0.34, 0.26, 0.05);
  },
} satisfies Record<string, Thing>;

/** Crumbs that watch the race */
function crumbs(pen: Pen, { look, tone, white, cloths }: Flat, seed: number) {
  for (let i = 0; i < 5; i++) {
    const [x, y] = [-0.44 + i * 0.22, (wrap(i * 3 + seed, 4) - 1.5) * 0.045];
    const color = tone([36, 28, 44][wrap(i + seed, 3)], 0.6);
    if (wrap(i + seed, 3) === 0) {
      pen.line(look.ink, 0.018, [x + 0.05, y], [x + 0.09, y - 0.22]);
      pen.poly(cloths[wrap(i + seed, cloths.length)], [[x + 0.09, y - 0.23], [x + 0.21, y - 0.19], [x + 0.08, y - 0.13]], 0.01);
    } else for (const s of [-1, 1]) pen.line(look.ink, 0.018, [x + s * 0.06, y], [x + s * 0.11, y - 0.1]);
    pen.poly(color, Array.from({ length: 7 }, (_, k): Dot => polar(0.082 + wrap(k * 5 + i, 3) * 0.014, (k / 7) * TAU, x, y)), 0.012);
    for (const s of [-1, 1]) {
      pen.disc(white, x + s * 0.03, y - 0.02, 0.026);
      pen.disc(look.ink, x + s * 0.03, y - 0.026, 0.013);
    }
  }
}

// ── Rooms, all with doors in the middle of their four sides ─────────

const [WIDE, TALL] = [4.4, 3.4];
const [MX, MY] = [WIDE / 2, TALL / 2];

interface RoomPlan {
  floor: 'planks' | 'tiles' | 'carpet' | 'small';
  hue: number;
  rug?: readonly [number, number, number, number, Print];
  /** The way across, the way down, and loops */
  tracks: readonly (readonly Dot[])[];
  pieces: readonly (readonly [keyof typeof PIECES, number, number, number])[];
  things: readonly (readonly [keyof typeof THINGS, number, number, number])[];
  crowds: readonly (readonly [number, number, number])[];
  /** On which track, and how far along it */
  robots: readonly (readonly [number, number])[];
  /** A piece of furniture that is drawn over the robots */
  under?: readonly [number, number];
  cats: readonly (readonly [number, number, number, 'sleep' | 'paw'])[];
  /** Finish line: place and turn */
  flag?: readonly [number, number, number];
}

const DOWN: readonly Dot[] = [[MX, 0], [MX, TALL]];

const ROOMS: readonly RoomPlan[] = [
  { // Under the sofa it is a pit stop
    floor: 'planks', hue: 34, rug: [2.6, 0.75, 1.2, 1.5, 'zigzag'],
    tracks: [[[0, MY], [0.5, MY], [0.5, 2.92], [3.92, 2.92], [3.92, MY], [WIDE, MY]], DOWN, ring(3.2, 1.35, 0.42, 0, TAU)],
    pieces: [['sofa', 1.14, 0.62, 0], ['plant', 3.98, 0.44, 0], ['table', 1.3, 2.04, 0.3]],
    things: [['slippers', 3.05, 2.34, 0.5], ['cup', 3.2, 0.34, 0.2]],
    crowds: [[1.3, 3.24, 0], [3.1, 3.24, 0]],
    robots: [[0, 0.24], [0, 0.56], [0, 0.86], [1, 0.3], [2, 0.1]],
    under: [1.24, 1.02], cats: [],
  },
  { // The bedroom, where one sleeps through it
    floor: 'carpet', hue: 212, rug: [2.55, 1.35, 1.5, 1.7, 'stripes'],
    tracks: [[[0, MY], [0.42, MY], [0.42, 0.48], [3.94, 0.48], [3.94, MY], [WIDE, MY]], DOWN, ring(3.12, 2.4, 0.5, 0, TAU)],
    pieces: [['bed', 1.28, 2.08, 0], ['shelf', 3.2, 1.06, 0], ['plant', 0.42, 2.92, 0]],
    things: [['sock', 3.1, 2.4, 0.3], ['wool', 4, 2.6, 0]],
    crowds: [[1.3, 0.92, 0], [3.4, 3.2, 0]],
    robots: [[0, 0.2], [0, 0.45], [0, 0.8], [1, 0.62], [2, 0.6]],
    cats: [[1.42, 2.4, 0, 'sleep']],
  },
  { // The kitchen
    floor: 'tiles', hue: 46,
    tracks: [[[0, MY], [WIDE, MY]], [[MX, 0], [MX, 0.56], [0.5, 0.56], [0.5, 2.88], [MX, 2.88], [MX, TALL]], ring(3.36, 2.6, 0.44, 0, TAU)],
    pieces: [['stove', 3.32, 0.42, 0], ['table', 1.4, 2.3, 0], ['plant', 4, 2.96, 0]],
    things: [['cup', 1.22, 1.08, 0.1], ['bricks', 2.76, 1.06, 0]],
    crowds: [[3.5, 1.24, 0], [1.4, 1.26, 0], [2.7, 3.2, 0]],
    robots: [[0, 0.3], [0, 0.56], [0, 0.82], [1, 0.26], [1, 0.7], [2, 0.85]],
    cats: [[3.36, 2.6, 0.4, 'paw']],
  },
  { // The bathroom
    floor: 'small', hue: 190, rug: [2.62, 0.36, 1, 0.8, 'dots'],
    tracks: [[[0, MY], [WIDE, MY]], [[MX, 0], [MX, 0.52], [3.92, 0.52], [3.92, 2.9], [MX, 2.9], [MX, TALL]], ring(0.98, 2.62, 0.46, 0, TAU)],
    pieces: [['bath', 1.06, 0.62, 0], ['basin', 3.1, 2.34, 0], ['plant', 1.86, 2.3, 0]],
    things: [['slippers', 3.1, 1.08, 1.2], ['sock', 0.98, 2.62, -0.3]],
    crowds: [[1.1, 1.28, 0], [3.1, 3.24, 0]],
    robots: [[0, 0.16], [0, 0.42], [0, 0.74], [1, 0.36], [1, 0.72], [2, 0.3]],
    cats: [],
  },
  { // Once round the dining table, and there is the finish
    floor: 'planks', hue: 20, rug: [1.02, 0.52, 2.36, 2.36, 'rings'],
    tracks: [[[0, MY], [MX - 1.06, MY], ...ring(MX, MY, 1.06, Math.PI, TAU).slice(1, -1), [MX + 1.06, MY], [WIDE, MY]], [[MX, 0], [MX, MY - 1.06], ...ring(MX, MY, 1.06, -Math.PI / 2, Math.PI / 2).slice(1, -1), [MX, MY + 1.06], [MX, TALL]], ring(MX, MY, 1.06, 0, TAU)],
    pieces: [['table', MX, MY, 0], ['plant', 0.48, 0.48, 0], ['shelf', 3.6, 3.12, 0], ['desk', 3.62, 0.42, 0]],
    things: [['wool', 0.5, 2.5, 0.4], ['bricks', 1.1, 2.96, 0]],
    crowds: [[0.6, 1.26, 0], [3.84, 1.26, 0]],
    robots: [[0, 0.2], [0, 0.5], [0, 0.92], [2, 0.08], [2, 0.34]],
    cats: [[3.72, 2.44, 3, 'paw']], flag: [0.62, MY, 0],
  },
  { // The study
    floor: 'carpet', hue: 130, rug: [0.86, 1, 1, 0.9, 'diamonds'],
    tracks: [[[0, MY], [0.42, MY], [0.42, 0.48], [3.1, 0.48], [3.1, 2.92], [3.96, 2.92], [3.96, MY], [WIDE, MY]], [[MX, 0], [MX, 1.4], [1.3, 1.4], [1.3, 2.9], [MX, 2.9], [MX, TALL]], ring(0.66, 2.7, 0.36, 0, TAU)],
    pieces: [['desk', 2.2, 2.06, 0], ['shelf', 3.92, 0.74, Math.PI / 2]],
    things: [['bricks', 0.62, 2.7, 0.4], ['cup', 1.18, 0.98, 0]],
    crowds: [[2.66, 0.92, 1.57], [3.54, 2.3, 1.57]],
    robots: [[0, 0.14], [0, 0.4], [0, 0.68], [0, 0.9], [1, 0.4], [1, 0.8]],
    cats: [[3.56, 1.5, 1.2, 'paw']],
  },
];

// scheme-mode: semantic — bg tints the floors, foregrounds for robots, furniture and rugs
export const robotVacuumRally: PatternGenerator = {
  name: 'robot-vacuum-rally',
  displayName: 'Robot Vacuum Rally',
  description:
    'The small vacuum robots race through the flat: one is stuck under the sofa and says it is a pit stop, the cat rides the favourite, the crumbs are the spectators, and the last obstacle is a sock.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robotSize = getParam(options, paramDefs, 'robotSize');
    const trackLines = Math.round(getParam(options, paramDefs, 'trackLines'));
    const obstacles = getParam(options, paramDefs, 'obstacles');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.176, 56);
    const [slideX, slideY, firstColor, firstEmblem] = rolls(forkRand(rand), 4);
    const deck = deckOf(forkRand(rand), ROOMS.length);
    const roomAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);
    const [offX, offY] = [(slideX - 0.5) * WIDE * 6, (slideY - 0.5) * TALL];

    const tone = (hue: number, level: number) => near(look, hue, level);
    const floorOf = (hue: number, i: number) => (single ? lerpColor(night ? bg : pale, look.brights[0], 0.3 + (i % 3) * 0.08) : night ? lerpColor(bg, vivid(look, hue, 0.36, 40), 0.6) : lerpColor(vivid(look, hue, 0.66, 40), pale, 0.18));
    const middle = floorOf(200, 1);
    const cloths = clothsOf(look, middle);
    const flat: Flat = { look, tone, cloths, white: lerpColor(pale, '#ffffff', single ? 0 : 0.4), wood: tone(28, night ? 0.44 : 0.5) };
    const wallTop = night ? lerpColor(bg, pale, 0.62) : lerpColor(pale, '#ffffff', single ? 0 : 0.3);

    const [c0, c1] = [Math.floor((-halfX - offX) / WIDE), Math.floor((halfX - offX) / WIDE)];
    const [r0, r1] = [Math.floor((-halfY - offY) / TALL), Math.floor((halfY - offY) / TALL)];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const plan = ROOMS[dealt(deck, col + row * 2)];
      const roll = rolls(roomAt(row, col), 14);
      const serial = col * 3 + row * 7;
      const color = (at: number) => cloths[wrap(serial + at + Math.floor(firstColor * 12), cloths.length)];
      pen.at(offX + col * WIDE, offY + row * TALL, 1, (p) => p.clip((c) => c.rect(-0.02, -0.02, WIDE + 0.04, TALL + 0.04), () => {
        const floor = floorOf(plan.hue, col + row);
        const seam = lerpColor(floor, ink, night ? 0.3 : 0.13);
        const clean = night ? lerpColor(floor, pale, 0.42) : lerpColor(floor, pale, 0.86);
        p.flat(floor, -0.1, -0.1, WIDE + 0.2, TALL + 0.2);
        if (plan.floor === 'planks') for (let j = 0; j < 12; j++) {
          p.line(seam, 0.018, [0, j * 0.29], [WIDE, j * 0.29]);
          for (let i = 0; i < 4; i++) p.line(seam, 0.018, [i * 1.3 + wrap(j * 5, 7) * 0.18, j * 0.29], [i * 1.3 + wrap(j * 5, 7) * 0.18, (j + 1) * 0.29]);
        } else if (plan.floor === 'carpet') printArea(p, 'dots', [0, 0, WIDE, TALL], seam, 0.2);
        else printArea(p, 'checks', [0, 0, WIDE, TALL], lerpColor(floor, night ? ink : pale, 0.24), plan.floor === 'tiles' ? 0.44 : 0.24);
        if (plan.rug) {
          const [x, y, w, h, print] = plan.rug;
          const base = lerpColor(color(5), floor, 0.25);
          for (let i = 0; i < 12; i++) for (const s of [-0.07, h]) p.line(lerpColor(base, pale, 0.5), 0.026, [x + (i + 0.5) * (w / 12), y + s], [x + (i + 0.5) * (w / 12), y + s + 0.07]);
          printed(p, base, (c) => c.rect(x, y, w, h), [x, y, x + w, y + h], print, lerpColor(base, pale, 0.45), 0.3);
        }

        // Where they have been, the floor is clean
        const tracks = plan.tracks.map((points, i) => (i < 2 && points.length < 12 ? rounded(points) : points));
        const shown = tracks.slice(0, trackLines);
        const wide = 0.52 * Math.min(1, robotSize);
        for (const points of shown) p.stroke(lerpColor(floor, ink, 0.34), wide + 0.05, (c) => points.forEach((point) => c.lineTo(...point)));
        for (const points of shown) p.stroke(clean, wide, (c) => points.forEach((point) => c.lineTo(...point)));
        for (const points of shown) for (const k of [-0.13, 0.13]) p.stroke(lerpColor(clean, floor, 0.4), 0.018, (c) => points.forEach((point, i) => {
          const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
          const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          c.lineTo(point[0] - ((b[1] - a[1]) / far) * k, point[1] + ((b[0] - a[0]) / far) * k);
        }));
        if (plan.flag) p.at(plan.flag[0], plan.flag[1], 1, (q) => {
          for (let i = 0; i < 3; i++) for (let j = 0; j < 6; j++) q.flat((i + j) % 2 ? ink : flat.white, -0.13 + i * 0.09, -0.27 + j * 0.09, 0.09, 0.09);
        }, plan.flag[2]);

        for (const [i, [name, x, y, turn]] of plan.things.entries()) {
          if (roll[i] < obstacles) p.at(x, y, name === 'sock' ? 0.92 : 0.9, (q) => THINGS[name](q, flat, color(i + 1), distinct(color(i + 1), [pale, ink], 90)), turn);
        }
        for (const [i, [x, y, turn]] of plan.crowds.entries()) if (roll[3 + i] < obstacles) p.at(x, y, 1.1, (q) => crumbs(q, flat, serial + i), turn);

        const drive = (x: number, y: number, turn: number, i: number, mood: 'race' | 'shut' | 'worry', rider: boolean) => p.at(x, y, robotSize, (q) => {
          for (const [k, [bx, by]] of ([[-0.44, 0.1], [-0.56, -0.1], [-0.68, 0.05]] as const).entries()) q.disc(withAlpha(ink, 0.2), bx, by, 0.075 - k * 0.015);
          q.at(0, 0, 0.31, (s) => robot(s, flat, distinct(clean, [color(i * 2), color(i * 2 + 1), ink], 80), wrap(serial + i + Math.floor(firstEmblem * 8), EMBLEMS.length), mood, turn), 0, false, 0.065);
          if (!rider) return;
          const coat = coatOf(look, 'cat', roll[12]);
          q.at(-0.06, 0, 0.62, (s) => cat(s, coat, 'ride'));
          q.at(0.06, 0, 0.17, (s) => {
            beastHead(s, coat, 0, 'laugh');
            s.arc(tone(4, 0.5), 0.2, 0, 0.6, 0.9, 0.5, Math.PI - 0.5);
          }, -turn, false, 0.09);
        }, turn);
        const favourite = Math.floor(roll[11] * 3);
        for (const [i, [line, share]] of plan.robots.entries()) {
          if (line >= trackLines) continue;
          const [[x, y], turn] = spotOn(tracks[line], share);
          drive(x, y, turn, i, i === 1 ? 'shut' : 'race', i === favourite);
        }
        if (plan.under) drive(plan.under[0], plan.under[1], -Math.PI / 2 + 0.2, 7, 'worry', false);

        for (const [i, [name, x, y, turn]] of plan.pieces.entries()) {
          p.at(x + 0.04, y + 0.06, 1, (q) => q.disc(withAlpha(ink, 0.1), 0, 0, 0.5, 0.3));
          p.at(x, y, name === 'table' && !plan.flag ? 0.8 : 1, (q) => PIECES[name](q, flat, distinct(floor, [color(i + 2), color(i + 3), pale], 70), distinct(color(i + 2), [color(i + 4), pale], 70)), turn);
        }
        if (plan.under) { // Everything for the pit stop
          const [x, y] = plan.under;
          for (const s of [-1, 1]) p.at(x + s * 0.5, y + 0.2, 1, (q) => {
            q.poly(tone(20, 0.58), [[-0.09, 0.09], [0.09, 0.09], [0, -0.17]]);
            q.line(flat.white, 0.035, [-0.045, 0], [0.045, 0]);
          });
          p.line(lerpColor(ink, pale, 0.55), 0.045, [x - 0.24, y + 0.42], [x + 0.06, y + 0.36]);
          p.arc(lerpColor(ink, pale, 0.55), 0.045, x + 0.12, y + 0.35, 0.05, -2, 1.6);
        }
        for (const [i, [x, y, turn, pose]] of plan.cats.entries()) {
          const coat = coatOf(look, 'cat', roll[13 - i]);
          p.at(x, y, 1, (q) => {
            cat(q, coat, pose);
            if (pose === 'paw') q.at(0.36, 0, 0.25, (h) => beastHead(h, coat, 0, 'open'), -turn, false, 0.08);
          }, turn);
        }
      }));
    }

    // Walls with their doors
    for (let col = c0; col <= c1 + 1; col++) for (let row = r0; row <= r1; row++) for (const [from, to] of [[0, MY - 0.5], [MY + 0.5, TALL]]) pen.box(wallTop, offX + col * WIDE - 0.085, offY + row * TALL + from - 0.085, 0.17, to - from + 0.17, 0.02, 0.05);
    for (let row = r0; row <= r1 + 1; row++) for (let col = c0; col <= c1; col++) for (const [from, to] of [[0, MX - 0.5], [MX + 0.5, WIDE]]) pen.box(wallTop, offX + col * WIDE + from - 0.085, offY + row * TALL - 0.085, to - from + 0.17, 0.17, 0.02, 0.05);
    for (let row = r0; row <= r1 + 1; row++) for (let col = c0; col <= c1 + 1; col++) pen.flat(wallTop, offX + col * WIDE - 0.08, offY + row * TALL - 0.08, 0.16, 0.16);
    ctx.restore();
  },
};
