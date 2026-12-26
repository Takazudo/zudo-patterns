import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tableSize', label: 'Table Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'arrows', label: 'Arrows', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.7, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── The guests. x = 0 is their chair, y = 0 the edge of the table, and up is negative. ─────────

type Dish = 'salad' | 'soup' | 'cake' | 'cheese' | 'carrot' | 'apple' | 'none';
type Kind = Species | 'grass' | 'caterpillar' | 'little fish' | 'large fish' | 'snake';

interface Guest {
  kind: Kind;
  dish: Dish;
  face: -1 | 0 | 1;
  mood: Mood;
  /** How far above the middle of the head the arrows begin */
  tall?: number;
  /** Rolls that choose the kind of fur */
  fur?: number;
}

/** Everybody sits next to somebody from the next step of the chain */
const GUESTS: readonly Guest[] = [
  { kind: 'grass', dish: 'none', face: 0, mood: 'smile', tall: 0.5 },
  { kind: 'caterpillar', dish: 'salad', face: 1, mood: 'laugh', tall: 0.32 },
  { kind: 'hen', dish: 'soup', face: -1, mood: 'smile', tall: 0.3, fur: 0.2 },
  { kind: 'fox', dish: 'cake', face: -1, mood: 'shut', tall: 0.32 },
  { kind: 'lion', dish: 'salad', face: 0, mood: 'smile', tall: 0.36 },
  { kind: 'little fish', dish: 'soup', face: 1, mood: 'open', tall: 0.34 },
  { kind: 'large fish', dish: 'none', face: -1, mood: 'smile', tall: 0.36 },
  { kind: 'penguin', dish: 'cake', face: 0, mood: 'smile', tall: 0.28 },
  { kind: 'bear', dish: 'cheese', face: 0, mood: 'smile', tall: 0.3, fur: 0.1 },
  { kind: 'mouse', dish: 'cheese', face: 1, mood: 'laugh', tall: 0.34 },
  { kind: 'snake', dish: 'none', face: -1, mood: 'smile', tall: 0.34 },
  { kind: 'owl', dish: 'soup', face: 0, mood: 'smile', tall: 0.32 },
  { kind: 'monkey', dish: 'apple', face: 1, mood: 'laugh', tall: 0.28 },
  { kind: 'croc', dish: 'salad', face: 0, mood: 'smile', tall: 0.27 },
  { kind: 'rabbit', dish: 'carrot', face: 0, mood: 'open', tall: 0.45, fur: 0.2 },
  { kind: 'badger', dish: 'soup', face: -1, mood: 'smile', tall: 0.28 },
  { kind: 'frog', dish: 'salad', face: 0, mood: 'smile', tall: 0.27 },
  { kind: 'duck', dish: 'apple', face: -1, mood: 'smile', tall: 0.27, fur: 0.8 },
  { kind: 'elephant', dish: 'cake', face: 0, mood: 'smile', tall: 0.29 },
  { kind: 'cat', dish: 'soup', face: 1, mood: 'shut', tall: 0.34, fur: 0.1 },
  { kind: 'sheep', dish: 'salad', face: 0, mood: 'smile', tall: 0.3 },
  { kind: 'pig', dish: 'cheese', face: 1, mood: 'laugh', tall: 0.32 },
];

const HEAD = -0.47;

/** Lengths of the arrows in seats, with their places above both heads, the seat they start from and their height */
const ARROWS = [
  { reach: 4, start: 0.02, end: -0.1, first: 0, rise: 0.8 },
  { reach: 2, start: 0.13, end: -0.02, first: 1, rise: 0.67 },
  { reach: 1, start: 0.15, end: -0.17, first: 0, rise: 0.53 },
] as const;

interface Suit {
  coat: Coat | null;
  top: string;
  trim: string;
  napkin: string;
  print: Print;
}

const colorOf = (look: Look, kind: Kind) => near(look, kind === 'grass' ? 120 : kind === 'caterpillar' ? 85 : kind === 'little fish' ? 28 : kind === 'snake' ? 140 : 220, kind === 'caterpillar' ? 0.68 : 0.54);

/** Eyes and mouth on anything that has no head of its own */
function plainFace(pen: Pen, x: number, y: number, gap: number, r: number, mood: Mood, on: string) {
  const ink = distinct(on, [pen.look.ink, pen.look.pale], 95);
  for (const s of [-1, 1]) {
    if (mood === 'laugh' || mood === 'shut') pen.arc(ink, r * 0.6, x + s * gap, y + r * 0.4, r, Math.PI + 0.1, TAU - 0.1);
    else {
      pen.disc(pen.look.pale, x + s * gap, y, r * 1.35);
      pen.disc(pen.look.ink, x + s * gap, y, r * 0.75);
    }
  }
  if (mood === 'open' || mood === 'laugh') pen.disc(ink, x, y + gap * 1.25, r * 0.9, r);
  else pen.arc(ink, r * 0.5, x, y + gap * 0.8, gap * 0.6, 0.2 * Math.PI, 0.8 * Math.PI);
}

function sitter(pen: Pen, guest: Guest, { coat, top, trim, napkin, print }: Suit) {
  const { look } = pen;
  const { kind, face, mood } = guest;
  const own = colorOf(look, kind);
  if (coat) {
    const body: Dot[] = [[-0.1, -0.35], [0.1, -0.35], [0.2, -0.25], [0.225, 0.06], [-0.225, 0.06], [-0.2, -0.25]];
    printed(pen, top, (c) => traceSmooth(c, body), [-0.25, -0.37, 0.25, 0.08], print, trim, 0.075);
    pen.poly(napkin, [[-0.1, -0.33], [0.1, -0.33], [0.115, -0.13], [0, -0.05], [-0.115, -0.13]]);
    pen.at(0, HEAD, 0.175, (p) => beastHead(p, coat, face, mood), 0, false, 0.08);
    return;
  }
  if (kind === 'grass') { // The waiter
    for (let k = 0; k < 11; k++) {
      const t = (k - 5) / 5;
      const bend = t * 0.2;
      pen.poly(k % 2 ? own : light(look, own, 0.25), [[t * 0.13 - 0.032, 0.05], [t * 0.17 - 0.03, -0.4], [t * 0.17 + bend, -0.78 + Math.abs(t) * 0.24 + (k % 2) * 0.07], [t * 0.17 + 0.035, -0.4], [t * 0.13 + 0.032, 0.05]]);
    }
    pen.blob(own, [[-0.15, -0.44], [0, -0.5], [0.15, -0.44], [0.16, 0.05], [-0.16, 0.05]]);
    plainFace(pen, 0, -0.35, 0.055, 0.022, mood, own);
    for (const s of [-1, 1]) pen.poly(near(look, 4, 0.46), [[0, -0.2], [s * 0.075, -0.245], [s * 0.075, -0.155]]);
    pen.box(napkin, -0.11, -0.13, 0.22, 0.2, 0.01);
    pen.limb(own, [[0.13, -0.24], [0.27, -0.22], [0.3, -0.4]], [0.022, 0.02, 0.018]);
    pen.ball(lerpColor(look.ink, look.pale, 0.68), 0.3, -0.425, 0.14, 0.022);
    pen.form(lerpColor(look.ink, look.pale, 0.82), (c) => { c.moveTo(0.2, -0.445); c.bezierCurveTo(0.2, -0.62, 0.4, -0.62, 0.4, -0.445); c.closePath(); });
    pen.ball(near(look, 45, 0.7), 0.3, -0.58, 0.02);
  } else if (kind === 'caterpillar') {
    for (const [i, [x, y, r]] of ([[-0.14, 0.02, 0.1], [0.02, -0.02, 0.115], [0.06, -0.17, 0.12], [-0.03, -0.31, 0.12]] as const).entries()) {
      pen.ball(i % 2 ? own : light(look, own, 0.3), x, y, r);
      if (i > 1) for (const s of [-1, 1]) pen.limb(deep(look, own, 0.4), [[x + s * r * 0.8, y + 0.04], [x + s * (r + 0.05), y + 0.02]], [0.016, 0.014]);
    }
    for (const s of [-1, 1]) {
      pen.curve(look.ink, 0.014, [[0.02 + s * 0.05, HEAD - 0.1], [0.02 + s * 0.08, HEAD - 0.18], [0.02 + s * 0.12, HEAD - 0.2]]);
      pen.disc(near(look, 8, 0.5), 0.02 + s * 0.13, HEAD - 0.2, 0.026);
    }
    pen.ball(own, 0.02, HEAD, 0.145, 0.135);
    pen.poly(napkin, [[-0.07, HEAD + 0.13], [0.1, HEAD + 0.13], [0.02, HEAD + 0.27]]);
    plainFace(pen, 0.05, HEAD - 0.02, 0.05, 0.02, mood, own);
  } else if (kind === 'snake') {
    const bodyLine: Dot[] = [[-0.2, 0.06], [0.16, 0.0], [0.17, -0.14], [-0.13, -0.17], [-0.12, -0.33], [0.06, -0.38], [0.04, HEAD - 0.02]];
    pen.limb(own, bodyLine, [0.05, 0.07, 0.075, 0.075, 0.07, 0.06, 0.055]);
    for (const [x, y] of [[0.06, 0.01], [0.17, -0.06], [0.05, -0.165], [-0.07, -0.18], [-0.14, -0.26], [-0.04, -0.36]]) pen.poly(near(look, 50, 0.76), [[x, y - 0.042], [x + 0.032, y], [x, y + 0.042], [x - 0.032, y]], 0);
    pen.at(0, 0, 1, (p) => {
      p.blob(own, [[-0.09, HEAD - 0.06], [0.02, HEAD - 0.13], [0.15, HEAD - 0.08], [0.24, HEAD + 0.01], [0.13, HEAD + 0.07], [-0.05, HEAD + 0.06]]);
      p.disc(look.pale, 0.07, HEAD - 0.045, 0.034);
      p.disc(look.ink, 0.08, HEAD - 0.045, 0.018);
      p.arc(deep(look, own, 0.6), 0.012, 0.13, HEAD - 0.01, 0.06, 0.1 * Math.PI, 0.7 * Math.PI);
      p.line(near(look, 4, 0.48), 0.014, [0.23, HEAD + 0.02], [0.29, HEAD + 0.03], [0.32, HEAD + 0.005]);
      p.line(near(look, 4, 0.48), 0.014, [0.29, HEAD + 0.03], [0.32, HEAD + 0.05]);
      for (const s of [-1, 1]) p.poly(near(look, 4, 0.46), [[0.04, HEAD + 0.12], [0.04 + s * 0.08, HEAD + 0.08], [0.04 + s * 0.08, HEAD + 0.165]]);
    }, 0, face < 0);
  } else { // Fish keep their water with them
    const large = kind === 'large fish';
    const water = withAlpha(near(look, 200, 0.7), 0.55);
    const r = 0.23;
    const cy = -0.25;
    pen.at(0, 0, 1, (p) => {
      p.disc(water, 0, cy + 0.02, r, r * 0.94);
      const s = large ? 1 : 0.6;
      const y = cy + 0.04;
      p.poly(deep(look, own, 0.15), [[-0.11 * s, y], [-0.25 * s, y - 0.12 * s], [-0.22 * s, y], [-0.25 * s, y + 0.12 * s]]);
      p.blob(own, [[0.21 * s, y - 0.01], [0.1 * s, y - 0.13 * s], [-0.06 * s, y - 0.12 * s], [-0.16 * s, y], [-0.06 * s, y + 0.12 * s], [0.1 * s, y + 0.13 * s]]);
      for (const x of [-0.07, -0.01]) p.arc(light(look, own, 0.4), 0.016, x * s, y, 0.06 * s, -1.1, 1.1);
      p.disc(look.pale, 0.1 * s, y - 0.045 * s, 0.036 * (large ? 1 : 0.85));
      p.disc(look.ink, 0.11 * s, y - 0.045 * s, 0.018);
      if (mood === 'open') p.disc(look.ink, 0.18 * s, y + 0.03 * s, 0.018, 0.022);
      else p.arc(look.ink, 0.014, 0.13 * s, y + 0.02, 0.06 * s, 0.1, 1.9);
      if (!large) for (const [x, by, br] of [[0.16, -0.06, 0.02], [0.13, -0.14, 0.026], [0.17, -0.2, 0.016]]) p.arc(look.pale, 0.012, x, cy + by, br, 0, TAU);
    }, 0, face < 0);
    pen.arc(look.pale, 0.026, 0, cy, r, -Math.PI * 0.3, Math.PI * 1.3);
    pen.arc(deep(look, look.pale, 0.55), 0.01, 0, cy, r + 0.014, -Math.PI * 0.3, Math.PI * 1.3);
    pen.arc(look.pale, 0.02, 0, cy, r - 0.045, Math.PI * 1.02, Math.PI * 1.2);
    pen.ball(withAlpha(look.pale, 0.35), 0, cy - r * 0.81, r * 0.6, 0.026);
    for (const s of [-1, 1]) pen.poly(near(look, large ? 45 : 4, 0.5), [[0, -0.02], [s * 0.08, -0.07], [s * 0.08, 0.03]]);
  }
}

function dishOn(pen: Pen, dish: Dish, y: number, rim: string) {
  const { look } = pen;
  if (dish === 'none') return;
  const plate = light(look, rim, 0.75);
  pen.ball(plate, 0, y, 0.125, 0.036);
  pen.disc(rim, 0, y, 0.1, 0.026);
  pen.disc(plate, 0, y, 0.085, 0.021);
  const green = near(look, 110, 0.55);
  if (dish === 'salad') {
    for (const [x, dy, r] of [[-0.05, -0.015, 0.04], [0.05, -0.012, 0.04], [0, -0.04, 0.045]]) pen.ball(x ? green : light(look, green, 0.3), x, y + dy, r, r * 0.8);
    for (const [x, dy] of [[-0.03, -0.035], [0.045, -0.04]]) pen.ball(near(look, 4, 0.5), x, y + dy, 0.017);
  } else if (dish === 'soup') {
    pen.form(rim, (c) => { c.moveTo(-0.085, y - 0.045); c.quadraticCurveTo(-0.07, y + 0.012, 0, y + 0.012); c.quadraticCurveTo(0.07, y + 0.012, 0.085, y - 0.045); c.closePath(); });
    pen.ball(near(look, 36, 0.7), 0, y - 0.045, 0.085, 0.02);
    for (const x of [-0.03, 0.03]) pen.curve(withAlpha(look.pale, 0.8), 0.012, [[x, y - 0.08], [x + 0.015, y - 0.11], [x, y - 0.14]]);
  } else if (dish === 'cake') {
    pen.poly(near(look, 30, 0.72), [[-0.065, y], [-0.065, y - 0.065], [0.075, y - 0.05], [0.075, y + 0.01]]);
    pen.poly(near(look, 345, 0.62), [[-0.065, y - 0.065], [0, y - 0.095], [0.075, y - 0.05]]);
    pen.ball(near(look, 4, 0.48), -0.01, y - 0.1, 0.021);
  } else if (dish === 'cheese') {
    pen.poly(near(look, 48, 0.74), [[-0.075, y], [0.065, y - 0.075], [0.075, y + 0.005]]);
    for (const [x, dy] of [[0.0, -0.018], [0.045, -0.042]]) pen.disc(near(look, 40, 0.5), x, y + dy, 0.013);
  } else if (dish === 'carrot') for (const [x, a] of [[-0.03, 0.2], [0.04, -0.15]]) pen.at(x, y - 0.012, 1, (p) => {
    p.limb(near(look, 26, 0.6), [[-0.05, 0], [0.06, 0]], [0.024, 0.006]);
    p.limb(green, [[-0.055, 0], [-0.1, -0.02]], [0.01, 0.014]);
  }, a);
  else {
    pen.ball(near(look, 4, 0.5), 0, y - 0.035, 0.05, 0.047);
    pen.line(look.ink, 0.012, [0, y - 0.08], [0.012, y - 0.105]);
    pen.ball(green, 0.034, y - 0.1, 0.022, 0.011, -0.4);
  }
}

/** Small signs of the teaching chart */
function sign(pen: Pen, kind: number, color: string) {
  const { look } = pen;
  if (kind === 0) { // Sun
    for (let k = 0; k < 8; k++) pen.facet(color, polar(0.66, k * 0.785 - 0.2), polar(1, k * 0.785), polar(0.66, k * 0.785 + 0.2));
    pen.disc(color, 0, 0, 0.5);
  } else if (kind === 1) { // Leaf
    pen.blob(color, [[-0.75, 0.55], [-0.5, -0.4], [0.75, -0.7], [0.45, 0.35]], 0);
    pen.line(look.pale, 0.12, [-0.6, 0.45], [0.35, -0.35]);
  } else if (kind === 2) pen.blob(color, [[-0.6, -0.65], [0, -0.45], [0.6, -0.65], [0.62, 0], [0.32, 0.8], [0, 0.15], [-0.32, 0.8], [-0.62, 0]], 0); // Tooth
  else { // Drop
    pen.form(color, (c) => { c.moveTo(0, -0.85); c.bezierCurveTo(0.95, 0.2, 0.55, 0.8, 0, 0.8); c.bezierCurveTo(-0.55, 0.8, -0.95, 0.2, 0, -0.85); }, 0);
  }
}

// scheme-mode: semantic — bg tints the wall, foregrounds for cloths, arrows, suits and food
export const foodChainDinnerTable: PatternGenerator = {
  name: 'food-chain-dinner-table',
  displayName: 'Food Chain Dinner Table',
  description:
    'The food chain has been invited to one long table, and the seating is delicate: the small fish sits beside the large and talks fast, arrows show who looks at whom, the grass is the waiter, the lion has ordered salad, and a tick has no card.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tableSize = getParam(options, paramDefs, 'tableSize');
    const arrows = getParam(options, paramDefs, 'arrows');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 64) * tableSize;
    const [slideX, slideY, firstGuest, rowStep, firstTone, firstPrint] = rolls(forkRand(rand), 6);
    const jump = pick([7, 9, 13], rowStep);
    const seatAt = forkPlaces(rand);
    const arrowAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const colors = look.brights;
    const seat = 0.56;
    const down = 1.88;
    const [offX, offY] = [(slideX - 0.5) * seat, 0.42 + (slideY - 0.5) * 0.3];
    const toneAt = (k: number, level: number) => toned(look, colors[wrap(Math.floor(firstTone * colors.length) + k, colors.length)], level);
    const wall = night ? lerpColor(bg, pale, 0.05) : lerpColor(bg, pale, 0.35);
    const rule = lerpColor(wall, single ? colors[0] : near(look, 205, 0.6), night ? 0.16 : 0.24);
    const wood = single ? toned(look, colors[0], 0.22) : lerpColor(near(look, 26, 0.38), ink, 0.12);
    const flame = near(look, 46, 0.86);
    const wide = halfX + 0.1;

    // Squared paper, as in an exercise book
    pen.flat(wall, -wide, -halfY - 0.1, wide * 2, halfY * 2 + 0.2);
    const cell = Math.max(0.112, 8 / unit);
    pen.stroke(rule, 0.008, (c) => {
      for (let i = Math.floor(-wide / cell); i * cell < wide; i++) { c.moveTo(offX + i * cell, -halfY); c.lineTo(offX + i * cell, halfY); }
      for (let j = Math.floor(-halfY / cell); j * cell < halfY; j++) { c.moveTo(-wide, offY + j * cell); c.lineTo(wide, offY + j * cell); }
    });

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * seat * 0.5;
      const [c0, c1] = span(halfX, shift, seat, 5);
      const guestAt = (col: number) => GUESTS[wrap(col + row * jump + Math.floor(firstGuest * GUESTS.length), GUESTS.length)];
      const xOf = (col: number) => shift + (col + 0.5) * seat;
      const seats = Array.from({ length: c1 - c0 + 1 }, (_, i) => {
        const col = c0 + i;
        const own = rolls(seatAt(row, col), 7);
        return { col, own, x: xOf(col), guest: guestAt(col), there: own[0] < guests };
      });
      const thereAt = (col: number) => seats[col - c0]?.there ?? false;
      const cloth = toneAt(row, night ? 0.5 : 0.6);
      const trim = distinct(cloth, [pale, ink], 80);

      // Arrows from the one who is looked at to the one who looks: long ones behind, short ones in front.
      // Each length has its own place above a head, so that no two of them end in the same spot.
      const heads: (() => void)[] = [];
      const top = (col: number) => base + HEAD - (guestAt(col).tall ?? 0.3) - 0.03;
      const w = Math.max(0.036, 2.2 / unit);
      const head = Math.max(0.075, 4.4 / unit);
      for (const { reach, start, end, first, rise } of ARROWS) for (const { col } of seats) {
        const [roll, tint] = rolls(arrowAt(row, col, reach), 2);
        if (wrap(col, reach === 4 ? 4 : 2) !== first || roll > arrows || !thereAt(col) || !thereAt(col + reach)) continue;
        const color = distinct(wall, [colors[Math.floor(tint * colors.length)], ...colors].map((tone) => toned(look, tone, night ? 0.66 : 0.42)), 95);
        const [xa, xb] = [xOf(col) + start, xOf(col + reach) + end];
        const [ya, yb] = [top(col), top(col + reach)];
        const peak = base + HEAD - rise;
        const [ha, hb] = [ya + (peak - ya) * 1.33, yb + (peak - yb) * 1.33];
        const trace = (c: Ctx) => {
          c.moveTo(xa, ya);
          c.bezierCurveTo(xa + 0.02, ha, xb - 0.02, hb, xb, yb - head * 0.8);
        };
        pen.stroke(wall, w * 2.1, trace);
        pen.stroke(color, w, trace);
        heads.push(() => {
          pen.poly(color, [[xb - head * 0.8, yb - head * 1.2], [xb + head * 0.8, yb - head * 1.2], [xb, yb + head * 0.2]], 0);
          if (reach === 1) return;
          // The sign sits on the line, off the middle where a shorter arrow has its own
          const t = reach === 4 ? 0.3 : 0.5;
          const along = (a: number, b: number, c: number, d: number) => a * (1 - t) ** 3 + 3 * b * t * (1 - t) ** 2 + 3 * c * t * t * (1 - t) + d * t ** 3;
          const [mx, my] = [along(xa, xa + 0.02, xb - 0.02, xb), along(ya, ha, hb, yb - head * 0.8)];
          pen.disc(wall, mx, my, 0.092);
          pen.disc(color, mx, my, 0.078);
          pen.at(mx, my, 0.05, (p) => sign(p, wrap(Math.floor(col / 2) + row, 4), distinct(color, [pale, ink], 95)));
        });
      }
      for (const draw of heads) draw();

      // Chairs and guests
      for (const { own, x, guest, there } of seats) {
        if (x < -wide - 0.5 || x > wide + 0.5) continue;
        pen.at(x, base, 1, (p) => {
          p.box(wood, -0.19, -0.42, 0.38, 0.5, [0.08, 0.08, 0, 0]);
          p.box(wall, -0.135, -0.36, 0.27, 0.12, 0.04);
          p.flat(light(look, wood, 0.25), -0.135, -0.2, 0.27, 0.03);
          if (!there) return;
          const plain = ['grass', 'caterpillar', 'little fish', 'large fish', 'snake'].includes(guest.kind);
          const coat = plain ? null : coatOf(look, guest.kind as Species, guest.fur ?? own[1]);
          const top = distinct(coat?.base ?? wall, [colors[Math.floor(own[2] * colors.length)], ...colors, ink].map((tone) => toned(look, tone, night ? 0.56 : 0.46)), 80);
          sitter(p, guest, { coat, top, trim: distinct(top, [pale, ink], 80), napkin: pale, print: pick<Print>(['plain', 'stripes', 'dots', 'checks', 'diamonds', 'zigzag'], own[3]) });
        });
      }

      // The table
      const drop = 0.4;
      const printOf = pick(PRINTS, (firstPrint + wrap(row, PRINTS.length) * 0.231) % 1);
      const scallop = 0.14;
      const [e0, e1] = span(halfX, shift, scallop);
      // Feet under the cloth
      pen.flat(lerpColor(wall, ink, night ? 0.4 : 0.16), -wide, base + 0.5, wide * 2, 0.09);
      for (const { own, x, guest, there } of seats) if (there && !['grass', 'caterpillar', 'little fish', 'large fish', 'snake'].includes(guest.kind)) {
        const { base: fur } = coatOf(look, guest.kind as Species, guest.fur ?? own[1]);
        for (const s of [-1, 1]) {
          pen.limb(fur, [[x + s * 0.06, base + 0.36], [x + s * 0.07, base + 0.52]], [0.034, 0.03]);
          pen.ball(fur, x + s * 0.085, base + 0.535, 0.052, 0.028);
        }
      }
      const cloths = (c: Ctx) => {
        c.moveTo(-wide, base + 0.1);
        c.lineTo(wide, base + 0.1);
        c.lineTo(wide, base + drop);
        for (let i = e1; i >= e0; i--) c.arc(shift + (i + 0.5) * scallop, base + drop, scallop / 2, 0, Math.PI);
        c.lineTo(-wide, base + drop);
        c.closePath();
      };
      printed(pen, cloth, cloths, [-wide, base + 0.1, wide, base + drop + 0.1], printOf, lerpColor(cloth, trim, 0.62), 0.12, lerpColor(cloth, trim, 0.62));
      pen.clip(cloths, () => pen.flat(withAlpha(ink, 0.16), -wide, base + 0.1, wide * 2, 0.035));
      for (let i = e0; i <= e1; i++) pen.arc(trim, 0.014, shift + (i + 0.5) * scallop, base + drop, scallop * 0.36, 0.3, Math.PI - 0.3);
      pen.box(light(look, cloth, night ? 0.12 : 0.5), -wide - 0.2, base - 0.025, wide * 2 + 0.4, 0.13);

      // What stands on it
      for (const { col, own, x, guest, there } of seats) {
        if (x < -wide - 0.5 || x > wide + 0.5) continue;
        pen.at(x, base, 1, (p) => {
          const steel = lerpColor(ink, pale, 0.72);
          const plain = ['grass', 'caterpillar', 'little fish', 'large fish', 'snake'].includes(guest.kind);
          const rim = toneAt(col, 0.5);
          if (there) dishOn(p, guest.dish, 0.05, rim);
          if (there && !plain) {
            const coat = coatOf(look, guest.kind as Species, guest.fur ?? own[1]);
            const sleeve = distinct(coat.base, [colors[Math.floor(own[2] * colors.length)], ...colors, ink].map((tone) => toned(look, tone, night ? 0.56 : 0.46)), 80);
            for (const s of [-1, 1]) {
              if (s < 0) { // Fork
                p.limb(steel, [[-0.2, 0.02], [-0.215, -0.13]], [0.008, 0.008]);
                for (const d of [-0.018, 0, 0.018]) p.line(steel, 0.009, [-0.215 + d, -0.13], [-0.218 + d, -0.18]);
              } else p.limb(steel, [[0.2, 0.02], [0.22, -0.17]], [0.01, 0.016]);
              p.limb(sleeve, [[s * 0.19, -0.22], [s * 0.245, -0.08], [s * 0.205, 0]], [0.05, 0.044, 0.036]);
              p.ball(coat.base, s * 0.2, 0.012, 0.04);
            }
          }
          // The card, with a sign for what one is
          if (there) {
            p.poly(pale, [[-0.055, 0.17], [-0.045, 0.085], [0.045, 0.085], [0.055, 0.17]]);
            p.at(0, 0.128, 0.026, (q) => sign(q, ['grass', 'caterpillar', 'rabbit', 'sheep', 'elephant', 'mouse'].includes(guest.kind) ? 1 : guest.kind.includes('fish') || guest.kind === 'frog' || guest.kind === 'duck' ? 3 : 2, distinct(pale, [rim, ink], 95)));
          }
          // Between two chairs: candles, a jug, flowers, or the tick
          const sx = seat / 2;
          const [, , , , what, tall] = own;
          if (wrap(col, 2) === 0) {
            for (const [dx, h] of [[-0.075, 0.1], [0, 0.16], [0.075, 0.1]]) {
              p.box(pale, sx + dx - 0.014, -0.13 - h - tall * 0.05, 0.028, h + 0.02 + tall * 0.05, 0.004);
              p.form(flame, (c) => { const y = -0.14 - h - tall * 0.05; c.moveTo(sx + dx, y - 0.075); c.bezierCurveTo(sx + dx + 0.034, y - 0.02, sx + dx + 0.02, y, sx + dx, y); c.bezierCurveTo(sx + dx - 0.02, y, sx + dx - 0.034, y - 0.02, sx + dx, y - 0.075); }, 0);
            }
            p.curve(steel, 0.02, [[sx - 0.075, -0.11], [sx - 0.05, -0.06], [sx, -0.05], [sx + 0.05, -0.06], [sx + 0.075, -0.11]]);
            p.limb(steel, [[sx, -0.12], [sx, 0.03]], [0.012, 0.012]);
            p.ball(steel, sx, 0.04, 0.055, 0.018);
          } else if (what < 0.3) { // Has no card
            const red = near(look, 4, 0.36);
            for (const s of [-1, 1]) for (const k of [-1, 0, 1]) p.line(ink, 0.01, [sx + s * 0.02, -0.02 + k * 0.012], [sx + s * 0.06, -0.035 + k * 0.022], [sx + s * 0.075, 0.03 + k * 0.012]);
            p.ball(red, sx, -0.025, 0.045, 0.05);
            p.ball(ink, sx, -0.075, 0.022);
            for (const s of [-1, 1]) p.disc(pale, sx + s * 0.01, -0.08, 0.006);
          } else if (what < 0.65) {
            const glass = withAlpha(near(look, 200, 0.75), 0.75);
            p.box(glass, sx - 0.04, -0.13, 0.08, 0.17, 0.016);
            p.flat(withAlpha(near(look, 4, 0.5), 0.8), sx - 0.032, -0.07, 0.064, 0.1, 0.01);
          } else {
            p.box(rim, sx - 0.035, -0.07, 0.07, 0.11, 0.02);
            for (const [dx, y, k] of [[-0.05, -0.15, 0], [0.045, -0.16, 1], [0, -0.21, 2]]) {
              p.line(near(look, 120, 0.42), 0.012, [sx, -0.07], [sx + dx, y]);
              for (let i = 0; i < 5; i++) p.disc(toneAt(k + col, 0.6), ...polar(0.022, i * 1.257, sx + dx, y), 0.017);
              p.disc(flame, sx + dx, y, 0.012);
            }
          }
        });
      }
    }
    ctx.restore();
  },
};
