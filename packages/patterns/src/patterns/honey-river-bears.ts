import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'riverSize', label: 'River Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flow', label: 'Flow (calm to winding)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'bears', label: 'Bears', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole';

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
  bear: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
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
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

// ── Cloth, tiles and other ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';
const PRINTS: readonly Print[] = ['stripes', 'dots', 'zigzag', 'checks', 'diamonds', 'scales', 'bars', 'stars', 'waves', 'flowers', 'rings', 'tartan', 'crosses'];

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
}

// ── Bears without clothes, about one unit tall, on y = 0 ─────────

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

const BEARS = {
  sit: { hands: [[-0.2, -0.16], [0.22, -0.16]], feet: [[-0.2, -0.04], [0.22, -0.04]] },
  stand: { hands: [[-0.26, -0.3], [0.26, -0.3]], feet: [[-0.12, 0], [0.13, 0]] },
  cheer: { hands: [[-0.34, -0.84], [0.34, -0.84]], feet: [[-0.14, 0], [0.14, 0]], mood: 'laugh' },
  reach: { hands: [[0.38, -0.5], [0.42, -0.42]], feet: [[-0.1, 0], [0.13, 0]], face: 1 },
  paddle: { hands: [[-0.14, -0.2], [0.42, -0.02]], feet: [[-0.2, -0.04], [0.16, -0.03]], face: 1, mood: 'smile' },
} satisfies Record<string, BearPose>;

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}

// ── The country of honey ─────────

interface Wood {
  look: Look;
  line: string;
  honey: readonly string[];
  gloss: string;
  crust: string;
  crumb: string;
  leaf: readonly string[];
  bark: string;
  tones: readonly string[];
}

/** A slice of bread as a raft, seen from the side and a little from above */
function toast(pen: Pen, wood: Wood, w: number) {
  const { look, crust, crumb } = wood;
  const shape = (k: number, lift: number) => (c: Ctx) => {
    c.moveTo(-w * 0.5 * k, lift);
    c.quadraticCurveTo(-w * 0.56 * k, lift - 0.14 * k, -w * 0.34 * k, lift - 0.13 * k);
    c.quadraticCurveTo(0, lift - 0.19 * k, w * 0.34 * k, lift - 0.13 * k);
    c.quadraticCurveTo(w * 0.56 * k, lift - 0.14 * k, w * 0.5 * k, lift);
    c.quadraticCurveTo(0, lift + 0.09 * k, -w * 0.5 * k, lift);
    c.closePath();
  };
  pen.form(deep(look, crust, 0.25), shape(1.02, 0.045));
  pen.form(crust, shape(1, 0));
  pen.form(crumb, shape(0.86, -0.01), 0);
  for (const [x, y] of [[-0.3, -0.05], [-0.1, 0], [0.16, -0.08], [0.32, -0.02], [0.02, -0.1]]) pen.disc(lerpColor(crumb, crust, 0.35), x * w, y, 0.02, 0.01);
}

function bee(pen: Pen, wood: Wood, x: number, y: number, size: number, mirror = false) {
  pen.at(x, y, size, (p) => {
    for (const a of [-0.5, 0.2]) p.ball(withAlpha(p.look.pale, 0.9), -0.05 + a * 0.3, -0.32, 0.16, 0.26, a, 0.05);
    p.ball(wood.honey[2], 0, 0, 0.36, 0.25);
    p.clip((c) => c.ellipse(0, 0, 0.36, 0.25, 0, 0, TAU), () => { for (const k of [-0.24, -0.02]) p.flat(wood.line, k, -0.3, 0.11, 0.6); });
    p.ball(wood.line, 0.38, -0.03, 0.17);
    p.disc(p.look.pale, 0.43, -0.07, 0.05);
    p.line(wood.line, 0.04, [0.42, -0.18], [0.54, -0.34]);
  }, 0, mirror, 0.05);
}

interface River {
  pen: Pen;
  wood: Wood;
  coat: (k: number) => Coat;
  tone: string;
  print: Print;
}

/** Tones of the honey from one bank to the other */
const RIPPLES = [3, 1, 2, 0, 3, 2, 1, 3, 2];

/** Travellers on the river. The surface is y = 0, a grown bear is about 0.42 tall. */
const TRAVELLERS: readonly ((river: River) => void)[] = [
  ({ pen, wood, coat }) => { // Paddles with one paw
    toast(pen, wood, 0.58);
    pen.at(-0.04, -0.03, 0.4, (p) => bear(p, coat(0), { ...BEARS.paddle, hands: [[-0.14, -0.2], [0.66, 0.1]] }, true), 0, false, 0.03);
    for (const r of [0.05, 0.085]) pen.stroke(wood.gloss, 0.014, (c) => c.ellipse(0.27, 0.05, r, r * 0.5, 0, -0.3, Math.PI * 1.1));
  },
  ({ pen, wood, coat, tone, print }) => { // A family under a napkin sail
    toast(pen, wood, 0.74);
    pen.limb(wood.bark, [[0, -0.02], [0.01, -0.66]], [0.013, 0.01]);
    printed(pen, wood.look.pale, (c) => {
      c.moveTo(0.02, -0.64);
      c.quadraticCurveTo(0.34, -0.6, 0.36, -0.28);
      c.quadraticCurveTo(0.2, -0.2, 0.02, -0.22);
      c.closePath();
    }, [0, -0.66, 0.38, -0.18], print, tone, 0.09);
    pen.at(-0.2, -0.03, 0.42, (p) => bear(p, coat(0), BEARS.sit, true), 0, false, 0.03);
    pen.at(0.14, -0.01, 0.27, (p) => bear(p, coat(1), { ...BEARS.cheer, feet: BEARS.sit.feet, hands: [[-0.34, -0.7], [0.34, -0.7]] }, true), 0, false, 0.04);
  },
  ({ pen, wood, coat }) => { // Fishes with a spoon
    toast(pen, wood, 0.56);
    pen.at(-0.08, -0.03, 0.42, (p) => bear(p, coat(0), { hands: [[0.28, -0.34], [0.3, -0.26]], feet: BEARS.sit.feet, face: 1 }, true), 0, false, 0.03);
    const steel = lerpColor(wood.line, wood.look.pale, 0.66);
    pen.limb(wood.bark, [[-0.02, -0.12], [0.24, -0.5]], [0.013, 0.009]);
    pen.curve(wood.line, 0.009, [[0.24, -0.5], [0.33, -0.36], [0.34, -0.2]]);
    pen.limb(steel, [[0.34, -0.21], [0.345, -0.08]], [0.012, 0.014]);
    pen.ball(steel, 0.35, -0.02, 0.045, 0.06);
    pen.disc(wood.honey[1], 0.35, 0, 0.032, 0.04);
  },
  ({ pen, wood, coat, tone }) => { // Stuck since spring, with a letter box
    pen.at(0, 0.09, 0.52, (p) => bear(p, coat(2), { hands: [[-0.42, -0.52], [0.36, -0.36]], feet: BEARS.sit.feet, mood: 'puff', sunk: true }, true), 0, false, 0.026);
    pen.form(wood.honey[2], (c) => {
      c.moveTo(-0.27, 0.09);
      c.quadraticCurveTo(-0.17, 0.06, -0.14, -0.01);
      c.quadraticCurveTo(0, 0.05, 0.14, -0.01);
      c.quadraticCurveTo(0.17, 0.06, 0.27, 0.09);
      c.quadraticCurveTo(0, 0.2, -0.27, 0.09);
    }, 0);
    pen.arc(wood.gloss, 0.014, 0, -0.02, 0.17, Math.PI * 0.62, Math.PI * 0.86);
    pen.limb(wood.honey[3], [[-0.215, -0.17], [-0.21, -0.08], [-0.2, 0.08]], [0.018, 0.009, 0.026], 0);
    pen.limb(wood.bark, [[0.33, 0.08], [0.33, -0.2]], [0.02, 0.018]);
    pen.box(tone, 0.22, -0.36, 0.24, 0.17, [0.08, 0.08, 0.01, 0.01]);
    pen.flat(wood.line, 0.26, -0.29, 0.12, 0.022);
    pen.box(wood.look.pale, 0.27, -0.345, 0.09, 0.065, 0.005);
    pen.poly(near(wood.look, 4, 0.5), [[0.46, -0.34], [0.46, -0.46], [0.53, -0.42]]);
  },
  ({ pen, wood }) => { // Bees row against the stream
    for (let k = 0; k < 3; k++) bee(pen, wood, -0.18 + k * 0.17, -0.15 - (k % 2) * 0.015, 0.17);
    const nut = lerpColor(wood.bark, wood.crust, 0.5);
    pen.form(nut, (c) => {
      c.moveTo(-0.34, -0.12);
      c.quadraticCurveTo(0, -0.03, 0.36, -0.14);
      c.quadraticCurveTo(0.3, 0.1, 0, 0.1);
      c.quadraticCurveTo(-0.3, 0.1, -0.34, -0.12);
    });
    pen.line(light(wood.look, nut, 0.4), 0.014, [-0.24, -0.02], [0, 0.03], [0.24, -0.03]);
    for (let k = 0; k < 3; k++) {
      pen.limb(wood.crumb, [[-0.14 + k * 0.17, -0.12], [-0.24 + k * 0.17, 0.12]], [0.008, 0.008]);
      pen.ball(wood.crumb, -0.255 + k * 0.17, 0.14, 0.026, 0.04, 0.4);
    }
  },
  ({ pen, wood, coat, tone }) => { // On the back, with butter for a pillow
    toast(pen, wood, 0.8);
    pen.box(lerpColor(wood.honey[3], wood.look.pale, 0.5), -0.33, -0.15, 0.18, 0.1, 0.015);
    const fur = coat(0);
    pen.at(0.04, -0.06, 0.42, (p) => {
      p.limb(fur.base, [[0.3, -0.06], [0.56, -0.3], [0.72, -0.08]], [0.1, 0.09, 0.08]);
      p.limb(fur.base, [[-0.32, -0.12], [0.02, -0.16], [0.32, -0.08]], [0.17, 0.21, 0.17]);
      p.disc(fur.soft, 0.02, -0.25, 0.2, 0.1);
      p.limb(fur.base, [[-0.24, -0.2], [-0.06, -0.38], [0.1, -0.3]], [0.07, 0.065, 0.06]);
      p.at(-0.6, -0.3, 0.24, (q) => {
        beastHead(q, fur, 0, 'smile');
        q.box(wood.line, -0.72, -0.34, 1.44, 0.14, 0.06, 0);
        for (const s of [-1, 1]) q.ball(tone, s * 0.36, -0.1, 0.3, 0.24, 0, 0.1);
      }, -0.5, false, 0.09);
    }, 0, false, 0.03);
  },
  ({ pen, wood, coat, tone, print }) => { // Swims with a ring, one never knows
    pen.at(0, 0.02, 0.46, (p) => bear(p, coat(2), { ...BEARS.cheer, sunk: true }, true), 0, false, 0.03);
    printed(pen, wood.look.pale, (c) => c.ellipse(0, 0, 0.23, 0.085, 0, 0, TAU), [-0.24, -0.09, 0.24, 0.09], print === 'plain' ? 'stripes' : 'stripes', tone, 0.12);
    pen.stroke(wood.honey[1], 0.02, (c) => c.ellipse(0, 0.035, 0.28, 0.1, 0, 0.2, Math.PI - 0.2));
  },
  ({ pen, wood, coat }) => { // Two share the view and a jar
    toast(pen, wood, 0.66);
    pen.at(-0.15, -0.03, 0.4, (p) => bear(p, coat(0), { hands: [[-0.2, -0.16], [0.3, -0.26]], feet: BEARS.sit.feet, face: 1, mood: 'laugh' }, true), 0, false, 0.03);
    pen.at(0.17, -0.03, 0.36, (p) => bear(p, coat(1), { hands: [[-0.28, -0.26], [0.2, -0.16]], feet: BEARS.sit.feet, face: -1, mood: 'shut' }, true), 0, false, 0.03);
    pen.box(wood.honey[2], -0.035, -0.16, 0.09, 0.1, 0.02);
    pen.box(wood.look.pale, -0.04, -0.175, 0.1, 0.025, 0.008);
  },
];

function hiveTree(pen: Pen, wood: Wood, x: number, y: number, h: number, k: number, hive: boolean) {
  const { look, leaf, bark } = wood;
  pen.at(x, y, h, (p) => {
    p.limb(bark, [[0, 0], [0.02, -0.3], [-0.01, -0.62]], [0.075, 0.05, 0.04]);
    p.limb(bark, [[0, -0.34], [0.2, -0.5]], [0.03, 0.02]);
    const crown: Dot[] = [[-0.36, -0.56], [-0.42, -0.82], [-0.2, -1.04], [0.1, -1.08], [0.36, -0.9], [0.42, -0.64], [0.2, -0.48], [-0.12, -0.46]];
    const green = leaf[k % leaf.length];
    p.blob(green, crown);
    p.clip((c) => traceSmooth(c, crown), () => {
      p.disc(deep(look, green, 0.2), 0.16, -0.5, 0.42, 0.22);
      for (const [lx, ly] of [[-0.2, -0.86], [0.04, -0.94], [0.22, -0.78], [-0.08, -0.7], [-0.28, -0.66]]) p.arc(light(look, green, 0.35), 0.022, lx, ly, 0.07, Math.PI * 1.1, Math.PI * 1.9);
    });
    if (hive) for (const [i, w] of [0.075, 0.1, 0.1, 0.07].entries()) p.box(wood.honey[i % 2 ? 1 : 2], 0.2 - w, -0.47 + i * 0.05, w * 2, 0.055, 0.025);
    if (hive) p.disc(wood.line, 0.2, -0.345, 0.025);
  }, 0, false, 0.03);
}

// scheme-mode: semantic — bg tints the meadows, foregrounds for honey, trees and things on board
export const honeyRiverBears: PatternGenerator = {
  name: 'honey-river-bears',
  displayName: 'Honey River Bears',
  description:
    'Honey winds through the wood as a slow river in golden bands: bears travel on slices of bread, one fishes with a spoon, one is stuck since spring and has a letter box, and bees row against the stream.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riverSize = getParam(options, paramDefs, 'riverSize');
    const flow = getParam(options, paramDefs, 'flow');
    const bears = getParam(options, paramDefs, 'bears');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 62);
    const [slideX, slideY, firstTrip, tripStep, phaseA, phaseB] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 5, 7], tripStep);
    const bankAt = forkPlaces(rand);
    const tripAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const colors = look.brights;
    const gold = single ? colors[0] : near(look, 38, 0.66);
    const line = lerpColor(ink, gold, 0.1);
    const wood: Wood = {
      look,
      line,
      honey: single ? [0.4, 0.5, 0.62, 0.74].map((level) => toned(look, gold, level)) : [lerpColor(near(look, 26, 0.42), gold, 0.35), toned(look, gold, 0.56), toned(look, gold, 0.7), lerpColor(toned(look, gold, 0.82), pale, 0.12)],
      gloss: lerpColor(pale, gold, 0.12),
      crust: single ? toned(look, gold, 0.3) : lerpColor(near(look, 22, 0.42), gold, 0.15),
      crumb: lerpColor(pale, gold, 0.16),
      leaf: single ? [toned(look, gold, 0.16), toned(look, gold, 0.24)] : [near(look, 140, night ? 0.4 : 0.42), near(look, 110, night ? 0.46 : 0.5), lerpColor(near(look, 150, 0.4), near(look, 210, 0.4), 0.35)],
      bark: single ? toned(look, gold, 0.1) : lerpColor(near(look, 22, 0.34), ink, 0.2),
      tones: colors.map((color) => toned(look, color, 0.5)),
    };
    const { honey } = wood;
    const down = 1.24;
    const across = 0.96;
    const [offX, offY] = [(slideX - 0.5) * across, 0.1 + (slideY - 0.5) * 0.36];
    const bend = 0.05 + flow * 0.13;
    /** The middle of a river, and half its width */
    const middle = (row: number, x: number) => offY + row * down + bend * Math.sin(x * 1.55 + phaseA * TAU + row * 2.1) + bend * 0.45 * Math.sin(x * 3.4 + phaseB * TAU - row * 1.3);
    const half = (row: number, x: number) => riverSize * (0.27 + 0.055 * Math.sin(x * 1.1 + row * 1.9 + phaseB * 9));
    const xs: number[] = [];
    const stretch = Math.max(0.05, 3.4 / unit);
    for (let x = -halfX - 0.1; x < halfX + 0.1 + stretch; x += stretch) xs.push(x);
    const edge = Math.max(...xs);
    const meadow = (row: number) => {
      const green = wood.leaf[wrap(row, wood.leaf.length)];
      return night ? toned(look, lerpColor(bg, green, 0.5), 0.22) : lerpColor(bg, single ? gold : toned(look, green, 0.6), single ? 0.2 : 0.42 + wrap(row, 2) * 0.1);
    };

    const count = Math.max(4, Math.min(9, Math.floor((0.54 * riverSize * unit) / 7)));

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const land = meadow(row);
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      const lower = (x: number) => middle(row - 1, x) + half(row - 1, x);
      const upper = (x: number) => middle(row, x) - half(row, x);
      // The meadow, with the honeycomb below the river above it
      pen.form(land, (c) => {
        for (const x of xs) c.lineTo(x, lower(x) - 0.02);
        c.lineTo(edge, base + 0.4);
        c.lineTo(-edge, base + 0.4);
        c.closePath();
      }, 0);
      const r = Math.max(0.052, 4.6 / unit);
      const [h0, h1] = span(halfX, offX, r * 1.732);
      pen.clip((c) => {
        for (const x of xs) c.lineTo(x, lower(x) - 0.03);
        for (const x of [...xs].reverse()) c.lineTo(x, lower(x) + 0.125 + 0.028 * Math.sin(x * 9));
        c.closePath();
      }, () => {
        pen.flat(honey[0], -edge, base - down - 0.2, edge * 2, down + 0.4);
        const cells: [string, Dot[]][] = [[honey[2], []], [honey[3], []], [deep(look, honey[0], 0.45), []]];
        for (let i = h0; i <= h1; i++) for (let j = 0; j < 3; j++) {
          const x = offX + (i + (j % 2) * 0.5) * r * 1.732;
          const [full] = rolls(bankAt(row, i, 40 + j), 1);
          cells[full < 0.55 ? 0 : full < 0.8 ? 1 : 2][1].push([x, lower(x) + 0.01 + j * r * 1.5]);
        }
        for (const [color, spots] of cells) pen.form(color, (c) => {
          for (const [x, y] of spots) {
            c.moveTo(...polar(r * 0.84, Math.PI / 6, x, y));
            for (let k = 1; k < 6; k++) c.lineTo(...polar(r * 0.84, (k / 6) * TAU + Math.PI / 6, x, y));
            c.closePath();
          }
        }, 0);
      });
      // Grass, flowers and trees
      const [g0, g1] = span(halfX, shift, 0.17);
      for (let i = g0; i <= g1; i++) {
        const [a, b, kind, tint] = rolls(bankAt(row, i, 1), 4);
        const x = shift + (i + a) * 0.17;
        const y = mix(lower(x) + 0.2, upper(x) - 0.04, b);
        if (kind < 0.4) for (const s of [-1, 0, 1]) pen.line(light(look, wood.leaf[0], night ? 0.1 : 0.15), 0.012, [x + s * 0.012, y], [x + s * 0.03, y - 0.05]);
        else if (kind < 0.8) {
          const color = lerpColor(wood.tones[Math.floor(tint * wood.tones.length)], pale, 0.3);
          pen.line(wood.leaf[0], 0.012, [x, y], [x, y - 0.06]);
          for (let k = 0; k < 5; k++) pen.disc(color, ...polar(0.026, (k / 5) * TAU, x, y - 0.075), 0.018);
          pen.disc(honey[3], x, y - 0.075, 0.013);
        }
      }
      const [t0, t1] = span(halfX, shift, 0.48);
      for (let i = t0; i <= t1; i++) {
        const [a, size, there, k, lift] = rolls(bankAt(row, i, 2), 5);
        const x = shift + (i + a * 0.5) * 0.48;
        if (there < 0.72) hiveTree(pen, wood, x, mix(lower(x) + 0.3, upper(x) - 0.12, 0.3 + lift * 0.6), 0.44 + size * 0.2, Math.floor(k * 9), k > 0.6);
      }

      // Falls, with the queue of those who want to stand below
      for (let col = c0; col <= c1; col++) {
        const [fall, q0, q1, q2] = rolls(tripAt(row, col, 3), 4);
        const x = shift + (col + 0.5) * across;
        if (wrap(col + row, 3) !== 0 || fall > 0.94) continue;
        const [y0, y1] = [lower(x) - 0.01, upper(x) + 0.12];
        const w = 0.13 * riverSize;
        const strip = (from: number, to: number, color: string) => pen.form(color, (c) => {
          c.moveTo(x + from * w * 1.6, y0);
          c.bezierCurveTo(x + from * w, y0 + 0.12, x + from * w, y0 + 0.1, x + from * w, y1);
          c.lineTo(x + to * w, y1);
          c.bezierCurveTo(x + to * w, y0 + 0.1, x + to * w, y0 + 0.12, x + to * w * 1.6, y0);
          c.closePath();
        }, 0);
        pen.form(line, (c) => { c.moveTo(x - w * 1.68, y0); c.quadraticCurveTo(x - w * 1.04, y0 + 0.08, x - w * 1.08, y1); c.lineTo(x + w * 1.08, y1); c.quadraticCurveTo(x + w * 1.04, y0 + 0.08, x + w * 1.68, y0); c.closePath(); }, 0);
        for (const [k, from, to] of [[1, -1, -0.6], [2, -0.6, -0.1], [3, -0.1, 0.14], [2, 0.14, 0.6], [0, 0.6, 1]]) strip(from, to, honey[k]);
        // The lowest band of the river above bends over the edge
        const last = honey[RIPPLES[wrap(count - 1 + row - 1, RIPPLES.length)]];
        const lip = (depth: number, color: string) => pen.form(color, (c) => {
          for (let k = -10; k <= 10; k++) c.lineTo(x + k * w * 0.17, lower(x + k * w * 0.17) - 0.03);
          for (let k = 10; k >= -10; k--) c.lineTo(x + k * w * 0.17, lower(x + k * w * 0.17) - 0.01 + depth * (0.5 + 0.5 * Math.cos((k / 10) * Math.PI)));
          c.closePath();
        }, 0);
        lip(0.14, line);
        lip(0.115, last);
        // Thick folds where it lands
        for (const [k, s] of [1.6, 1.3, 0.95].entries()) pen.ball(honey[k + 1], x, y1 - k * 0.035, w * s, 0.045);
        const line2 = [[-0.22, 0.4, q0], [-0.44, 0.34, q1], [-0.64, 0.4, q2]] as const;
        for (const [k, [dx, size, roll]] of line2.entries()) if (roll < bears) {
          const bx = x + dx;
          pen.at(bx, upper(bx) - 0.015, size, (p) => {
            bear(p, coatOf(look, 'bear', roll), k === 0 ? { ...BEARS.reach, mood: 'laugh' } : { ...BEARS.stand, face: 1, hands: [[-0.1, -0.34], [0.26, -0.36]] });
            if (k === 1) p.box(wood.look.pale, 0.2, -0.5, 0.18, 0.2, 0.03);
            if (k === 2) p.at(0.3, -0.4, 1, (q) => { q.box(wood.crust, -0.1, -0.16, 0.2, 0.22, 0.05); q.flat(wood.crumb, -0.07, -0.13, 0.14, 0.16, 0.03); });
          }, 0, false, 0.03);
        }
      }

      // The river: bands of light and dark honey that never get thinner than a few pixels
      const bandEdge = (k: number, x: number) => {
        const t = k / count;
        const wave = Math.sin(t * Math.PI) * (0.03 + flow * 0.045);
        return middle(row, x) + (t * 2 - 1) * half(row, x) + wave * Math.sin(x * 2.3 + k * 0.55 + row * 2 + phaseA * 5) * 0.8 + wave * 0.5 * Math.sin(x * 5.1 - k * 0.8 + phaseB * 7);
      };
      pen.form(honey[2], (c) => {
        for (const x of xs) c.lineTo(x, bandEdge(0, x));
        for (const x of [...xs].reverse()) c.lineTo(x, bandEdge(count, x));
        c.closePath();
      }, 0.036, line);
      for (let k = 0; k < count; k++) pen.form(honey[RIPPLES[wrap(k + row, RIPPLES.length)]], (c) => {
        for (const x of xs) c.lineTo(x, bandEdge(k, x));
        for (const x of [...xs].reverse()) c.lineTo(x, bandEdge(k + 1, x) + 0.004);
        c.closePath();
      }, 0);
      // Long lights on the surface
      const [s0, s1] = span(halfX, shift, 0.42);
      for (let i = s0; i <= s1; i++) {
        const [a, b, long] = rolls(bankAt(row, i, 3), 3);
        const k = 0.6 + b * (count - 1.4);
        const x = shift + (i + a) * 0.42;
        pen.stroke(wood.gloss, 0.018, (c) => { for (let s = 0; s <= 8; s++) c.lineTo(x + (s / 8) * (0.1 + long * 0.22), bandEdge(k, x + (s / 8) * (0.1 + long * 0.22))); });
      }

      // Everybody on the river
      for (let col = c0; col <= c1; col++) {
        const [there, turn, dx, dy, tint, print] = rolls(tripAt(row, col), 6);
        const x = shift + (col + (dx - 0.5) * 0.12) * across;
        if (there > bears * 1.06) continue;
        const serial = col + row * 3;
        const what = wrap(serial * stride + Math.floor(firstTrip * TRAVELLERS.length), TRAVELLERS.length);
        const y = middle(row, x) + 0.05 + (dy - 0.5) * 0.12;
        const slope = Math.atan2(middle(row, x + 0.15) - middle(row, x - 0.15), 0.3) * 0.6;
        pen.at(x, y, 1, (p) => {
          p.disc(withAlpha(honey[0], 0.75), 0.02, 0.06, 0.36, 0.05);
          TRAVELLERS[what]({ pen: p, wood, tone: wood.tones[Math.floor(tint * wood.tones.length)], print: pick(PRINTS, print), coat: (k) => coatOf(look, 'bear', (print + k * 0.37) % 1) });
        }, slope, turn < 0.5);
      }
      const [b0, b1] = span(halfX, shift, 1.3);
      for (let i = b0; i <= b1; i++) {
        const [a, b] = rolls(bankAt(row, i, 4), 2);
        const x = shift + (i + a) * 1.3;
        bee(pen, wood, x, upper(x) - 0.12 - b * 0.2, 0.13, a < 0.5);
      }
    }
    ctx.restore();
  },
};
