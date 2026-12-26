import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cardSize', label: 'Card Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'visits', label: 'Visits', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};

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

// ── The pictures. Each one fills about 0.7 around (0, 0) in a field of one unit. ─────────

type Feeling = 'glad' | 'sad' | 'awe' | 'grin';

interface Ink {
  look: Look;
  /** Main colour of the picture, clear against the field, and a second one */
  main: string;
  other: string;
  feel: Feeling;
  /** Where it looks */
  gaze: number;
}

function face(pen: Pen, { look, feel, gaze }: Ink, x: number, y: number, on: string, k = 1) {
  const dark = distinct(on, [look.ink, look.pale], 105);
  const r = Math.max(0.022 * k, 1.2 / pen.pixel);
  for (const s of [-1, 1]) pen.disc(dark, x + s * 0.066 * k + gaze * 0.02, y, r, r * 1.2);
  if (feel === 'awe') pen.disc(dark, x + gaze * 0.02, y + 0.075 * k, 0.022 * k, 0.03 * k);
  else if (feel === 'sad') {
    pen.arc(dark, Math.max(0.016 * k, 1.1 / pen.pixel), x, y + 0.115 * k, 0.045 * k, Math.PI * 1.15, Math.PI * 1.85);
    pen.form(near(look, 205, 0.68), (c) => { const [tx, ty] = [x + 0.075 * k, y + 0.04 * k]; c.moveTo(tx, ty); c.quadraticCurveTo(tx + 0.05 * k, ty + 0.08 * k, tx, ty + 0.09 * k); c.quadraticCurveTo(tx - 0.05 * k, ty + 0.08 * k, tx, ty); }, 0);
  } else pen.arc(dark, Math.max(0.016 * k, 1.1 / pen.pixel), x + gaze * 0.02, y + 0.03 * k, (feel === 'grin' ? 0.065 : 0.048) * k, 0.12 * Math.PI, 0.88 * Math.PI);
}

const PICTURES: readonly ((pen: Pen, ink: Ink) => void)[] = [
  (p, i) => { // Teapot
    p.arc(i.main, 0.055, 0.27, 0.02, 0.11, -1.7, 1.7);
    p.limb(i.main, [[-0.16, 0.12], [-0.3, 0.02], [-0.36, -0.13]], [0.07, 0.045, 0.034]);
    p.ball(i.main, 0, 0.06, 0.25, 0.22);
    p.ball(i.other, 0, -0.17, 0.15, 0.05);
    p.ball(i.other, 0, -0.24, 0.035);
    face(p, i, 0, 0.03, i.main, 1.15);
  },
  (p, i) => { // Ship
    p.limb(p.look.ink, [[0, 0.1], [0, -0.36]], [0.016, 0.014], 0);
    p.poly(p.look.pale, [[0.02, -0.34], [0.02, 0.03], [0.28, 0.03]]);
    p.poly(i.other, [[-0.02, -0.28], [-0.02, 0.03], [-0.23, 0.03]]);
    p.form(i.main, (c) => { c.moveTo(-0.36, 0.07); c.lineTo(0.37, 0.07); c.quadraticCurveTo(0.3, 0.3, 0.16, 0.3); c.lineTo(-0.2, 0.3); c.quadraticCurveTo(-0.32, 0.26, -0.36, 0.07); });
    face(p, i, 0.02, 0.15, i.main);
  },
  (p, i) => { // Apple
    const red = near(p.look, 4, 0.5);
    p.form(red, (c) => { c.moveTo(0, -0.12); c.bezierCurveTo(0.16, -0.26, 0.36, -0.12, 0.32, 0.1); c.bezierCurveTo(0.28, 0.32, 0.1, 0.38, 0, 0.3); c.bezierCurveTo(-0.1, 0.38, -0.28, 0.32, -0.32, 0.1); c.bezierCurveTo(-0.36, -0.12, -0.16, -0.26, 0, -0.12); });
    p.limb(near(p.look, 26, 0.32), [[0, -0.1], [0.03, -0.29]], [0.02, 0.024]);
    p.form(near(p.look, 125, 0.46), (c) => { c.moveTo(0.03, -0.2); c.quadraticCurveTo(0.1, -0.38, 0.27, -0.33); c.quadraticCurveTo(0.2, -0.16, 0.03, -0.2); });
    face(p, i, 0, 0.06, red, 1.2);
  },
  (p, i) => { // Sun
    const gold = near(p.look, 44, 0.76);
    p.form(gold, (c) => starTrace(c, 0, 0, 0.37, 12, 0.7));
    p.ball(light(p.look, gold, 0.3), 0, 0, 0.21);
    face(p, i, 0, -0.03, gold, 1.2);
  },
  (p, i) => { // Umbrella
    p.stroke(p.look.ink, 0.032, (c) => { c.moveTo(0, -0.1); c.lineTo(0, 0.24); c.arc(0.06, 0.24, 0.06, Math.PI, 0, true); });
    p.form(i.main, (c) => { c.arc(0, 0.02, 0.36, Math.PI, 0); for (let k = 3; k > 0; k--) c.quadraticCurveTo(-0.36 + (k - 0.5) * 0.24, -0.09, -0.36 + (k - 1) * 0.24, 0.02); });
    p.form(i.other, (c) => { c.moveTo(-0.12, 0.02); c.quadraticCurveTo(-0.13, -0.22, 0, -0.34); c.quadraticCurveTo(0.13, -0.22, 0.12, 0.02); c.quadraticCurveTo(0, -0.09, -0.12, 0.02); });
    face(p, i, 0, -0.16, i.other, 0.85);
  },
  (p, i) => { // Fish
    p.poly(i.other, [[-0.18, 0.02], [-0.38, -0.17], [-0.34, 0.03], [-0.38, 0.22]]);
    p.poly(i.other, [[-0.06, -0.16], [0.04, -0.3], [0.14, -0.14]]);
    p.ball(i.main, 0.06, 0.02, 0.28, 0.2);
    for (const x of [-0.13, -0.05]) p.arc(i.other, 0.026, x - 0.05, 0.02, 0.09, -1, 1);
    face(p, i, 0.17, -0.02, i.main);
  },
  (p, i) => { // House
    p.box(p.look.pale, -0.23, -0.06, 0.46, 0.38, 0.01);
    p.poly(i.main, [[-0.32, -0.04], [0, -0.35], [0.32, -0.04]]);
    p.box(i.other, -0.055, 0.14, 0.11, 0.18, 0.01);
    face(p, i, 0, 0.0, p.look.pale, 0.95);
  },
  (p, i) => { // Key
    const gold = near(p.look, 44, 0.72);
    p.limb(gold, [[-0.05, 0.0], [0.34, 0.0]], [0.036, 0.036]);
    for (const x of [0.2, 0.3]) p.box(gold, x - 0.02, 0.0, 0.05, 0.13, 0.008);
    p.ball(gold, -0.18, 0, 0.19);
    face(p, i, -0.18, -0.03, gold);
  },
  (p, i) => { // Mushroom
    p.limb(p.look.pale, [[0, 0.3], [0, -0.04]], [0.13, 0.1]);
    p.form(i.main, (c) => { c.moveTo(-0.34, 0.0); c.bezierCurveTo(-0.32, -0.46, 0.32, -0.46, 0.34, 0.0); c.quadraticCurveTo(0, 0.08, -0.34, 0.0); });
    for (const [x, y, r] of [[-0.17, -0.1, 0.05], [0.04, -0.24, 0.055], [0.2, -0.09, 0.045]]) p.disc(p.look.pale, x, y, r);
    face(p, i, 0, 0.12, p.look.pale, 0.95);
  },
  (p, i) => { // Bird
    p.poly(near(p.look, 36, 0.66), [[0.25, -0.13], [0.4, -0.08], [0.25, -0.03]]);
    for (const x of [-0.02, 0.09]) p.line(p.look.ink, 0.022, [x, 0.2], [x, 0.34]);
    p.blob(i.main, [[-0.37, -0.06], [-0.1, -0.08], [0.02, -0.29], [0.22, -0.26], [0.27, -0.06], [0.16, 0.2], [-0.1, 0.22]]);
    p.blob(i.other, [[-0.24, -0.0], [0.02, -0.03], [0.08, 0.08], [-0.06, 0.16]]);
    face(p, i, 0.14, -0.13, i.main, 0.9);
  },
  (p, i) => { // Cup
    p.arc(i.main, 0.05, 0.22, 0.06, 0.1, -1.6, 1.6);
    p.form(i.main, (c) => { c.moveTo(-0.26, -0.14); c.lineTo(0.24, -0.14); c.quadraticCurveTo(0.24, 0.28, 0.08, 0.28); c.lineTo(-0.1, 0.28); c.quadraticCurveTo(-0.26, 0.28, -0.26, -0.14); });
    p.ball(near(p.look, 24, 0.36), -0.01, -0.14, 0.25, 0.05);
    for (const x of [-0.1, 0.06]) p.curve(p.look.pale, 0.026, [[x, -0.22], [x + 0.04, -0.28], [x, -0.33], [x + 0.03, -0.39]]);
    face(p, i, -0.01, 0.03, i.main, 1.1);
  },
  (p, i) => { // Rocket
    p.poly(near(p.look, 30, 0.68), [[-0.09, 0.18], [0.09, 0.18], [0.0, 0.39]]);
    for (const s of [-1, 1]) p.poly(i.other, [[s * 0.1, -0.02], [s * 0.25, 0.22], [s * 0.08, 0.18]]);
    p.form(i.main, (c) => { c.moveTo(0, -0.4); c.bezierCurveTo(0.2, -0.22, 0.18, 0.04, 0.1, 0.2); c.lineTo(-0.1, 0.2); c.bezierCurveTo(-0.18, 0.04, -0.2, -0.22, 0, -0.4); });
    p.ball(p.look.pale, 0, -0.08, 0.115);
    face(p, i, 0, -0.1, p.look.pale, 0.8);
  },
  (p, i) => { // Pear
    const green = near(p.look, 80, 0.64);
    p.form(green, (c) => { c.moveTo(0, -0.28); c.bezierCurveTo(0.18, -0.28, 0.1, -0.06, 0.24, 0.08); c.bezierCurveTo(0.34, 0.28, 0.14, 0.36, 0, 0.35); c.bezierCurveTo(-0.14, 0.36, -0.34, 0.28, -0.24, 0.08); c.bezierCurveTo(-0.1, -0.06, -0.18, -0.28, 0, -0.28); });
    p.limb(near(p.look, 26, 0.32), [[0, -0.26], [0.05, -0.39]], [0.018, 0.022]);
    face(p, i, 0, 0.1, green, 1.15);
  },
  (p, i) => { // Car
    p.form(i.other, (c) => { c.moveTo(-0.22, 0.02); c.quadraticCurveTo(-0.18, -0.24, -0.06, -0.24); c.lineTo(0.08, -0.24); c.quadraticCurveTo(0.18, -0.22, 0.22, 0.02); c.closePath(); });
    p.box(near(p.look, 205, 0.8), -0.13, -0.17, 0.11, 0.14, 0.02);
    p.box(near(p.look, 205, 0.8), 0.03, -0.17, 0.11, 0.14, 0.02);
    p.box(i.main, -0.37, 0, 0.74, 0.2, 0.07);
    for (const x of [-0.2, 0.2]) { p.ball(p.look.ink, x, 0.2, 0.09); p.disc(p.look.pale, x, 0.2, 0.036); }
    face(p, i, 0.0, 0.06, i.main, 0.9);
  },
  (p, i) => { // Balloon
    p.curve(p.look.ink, 0.018, [[0, 0.14], [0.05, 0.24], [-0.04, 0.3], [0.02, 0.4]]);
    p.poly(i.main, [[0, 0.1], [0.045, 0.19], [-0.045, 0.19]]);
    p.ball(i.main, 0, -0.12, 0.22, 0.26);
    p.arc(light(p.look, i.main, 0.6), 0.026, 0, -0.12, 0.16, 3.4, 4.3);
    face(p, i, 0, -0.12, i.main, 1.1);
  },
  (p, i) => { // Boot
    p.form(i.main, (c) => { c.moveTo(-0.17, -0.32); c.lineTo(0.08, -0.32); c.lineTo(0.09, 0.06); c.bezierCurveTo(0.2, 0.08, 0.34, 0.12, 0.32, 0.27); c.lineTo(-0.19, 0.27); c.closePath(); });
    p.box(i.other, -0.2, -0.36, 0.31, 0.09, 0.03);
    p.box(p.look.ink, -0.21, 0.26, 0.55, 0.055, 0.02);
    face(p, i, -0.04, -0.04, i.main, 0.95);
  },
  (p, i) => { // Cat
    const cat = coatOf(p.look, 'cat', 0.95);
    p.at(0, 0.04, 0.29, (q) => beastHead(q, cat, 0, i.feel === 'sad' ? 'puff' : 'smile'), 0, false, 0.045);
  },
  (p, i) => { // Snail
    p.limb(near(p.look, 38, 0.72), [[-0.34, 0.26], [0.1, 0.24], [0.24, 0.12], [0.26, -0.08]], [0.035, 0.07, 0.07, 0.08]);
    for (const x of [0.2, 0.32]) { p.line(p.look.ink, 0.018, [x, -0.12], [x + 0.02, -0.26]); p.disc(p.look.ink, x + 0.02, -0.27, 0.026); }
    p.ball(i.main, -0.07, 0.02, 0.22);
    p.curve(i.other, 0.034, Array.from({ length: 15 }, (_, k): Dot => polar(0.18 * (1 - k / 15), k * 0.75, -0.07, 0.02)));
    face(p, i, 0.27, -0.06, near(p.look, 38, 0.72), 0.75);
  },
  (p, i) => { // Bell
    const gold = near(p.look, 44, 0.72);
    p.ball(p.look.ink, 0, 0.26, 0.06);
    p.arc(i.other, 0.034, 0, -0.32, 0.05, 0, TAU);
    p.form(gold, (c) => { c.moveTo(0, -0.29); c.bezierCurveTo(0.24, -0.28, 0.16, 0.06, 0.3, 0.2); c.lineTo(-0.3, 0.2); c.bezierCurveTo(-0.16, 0.06, -0.24, -0.28, 0, -0.29); });
    p.limb(i.other, [[-0.27, 0.2], [0.27, 0.2]], [0.036, 0.036]);
    face(p, i, 0, -0.06, gold);
  },
  (p, i) => { // Tree
    p.limb(near(p.look, 26, 0.36), [[0, 0.33], [0, 0.0]], [0.055, 0.045]);
    const green = near(p.look, 130, 0.46);
    p.form(green, (c) => { for (const [x, y, r] of [[-0.15, 0.0, 0.16], [0.15, 0.0, 0.16], [0, -0.16, 0.2]]) { c.moveTo(x + r, y); c.arc(x, y, r, 0, TAU); } });
    for (const [x, y] of [[-0.2, 0.02], [0.2, -0.03], [0.09, -0.26]]) p.disc(near(p.look, 4, 0.5), x, y, 0.032);
    face(p, i, 0, -0.09, green, 1.05);
  },
  (p, i) => { // Ice cream
    p.poly(near(p.look, 34, 0.62), [[-0.17, 0.02], [0.17, 0.02], [0, 0.39]]);
    for (const [x, y, c] of [[-0.1, -0.04, i.main], [0.1, -0.04, i.other], [0, -0.2, p.look.pale]] as const) p.ball(c, x, y, 0.135);
    p.disc(near(p.look, 2, 0.5), 0, -0.36, 0.04);
    face(p, i, 0, -0.22, p.look.pale, 0.85);
  },
  (p, i) => { // Butterfly
    for (const s of [-1, 1]) {
      p.blob(i.main, [[s * 0.03, -0.06], [s * 0.2, -0.33], [s * 0.36, -0.24], [s * 0.3, -0.02]]);
      p.blob(i.other, [[s * 0.03, 0.02], [s * 0.27, 0.02], [s * 0.26, 0.24], [s * 0.1, 0.26]]);
      p.disc(p.look.pale, s * 0.23, -0.17, 0.045);
      p.curve(p.look.ink, 0.018, [[0, -0.2], [s * 0.04, -0.31], [s * 0.1, -0.35]]);
    }
    p.limb(p.look.ink, [[0, -0.1], [0, 0.24]], [0.045, 0.03]);
    const head = lerpColor(p.look.pale, near(p.look, 30, 0.7), 0.4);
    p.ball(head, 0, -0.14, 0.1);
    face(p, i, 0, -0.16, head, 0.7);
  },
  (p, i) => { // Guitar
    p.at(0, 0.02, 1, (q) => {
      q.limb(near(p.look, 26, 0.32), [[0, -0.02], [0, -0.36]], [0.03, 0.028]);
      q.box(i.other, -0.055, -0.45, 0.11, 0.1, 0.02);
      q.form(i.main, (c) => { c.arc(0, 0.2, 0.19, 0, TAU); c.moveTo(0.14, 0); c.arc(0, 0, 0.14, 0, TAU); });
      q.disc(q.look.ink, 0, 0.03, 0.05);
      face(q, i, 0, 0.19, i.main);
    }, 0.5);
  },
  (p, i) => { // Cactus
    const green = near(p.look, 135, 0.44);
    p.limb(green, [[-0.08, 0.0], [-0.23, -0.02], [-0.24, -0.15]], [0.05, 0.05, 0.045]);
    p.limb(green, [[0.08, 0.05], [0.22, 0.02], [0.23, -0.08]], [0.045, 0.045, 0.04]);
    p.box(green, -0.12, -0.32, 0.24, 0.48, 0.12);
    p.form(near(p.look, 340, 0.6), (c) => starTrace(c, 0.03, -0.32, 0.08, 6, 0.6));
    p.poly(i.main, [[-0.18, 0.13], [0.18, 0.13], [0.13, 0.35], [-0.13, 0.35]]);
    face(p, i, 0, -0.12, green);
  },
  (p, i) => { // Moon
    const gold = near(p.look, 48, 0.8);
    p.form(gold, (c) => { c.moveTo(0.12, -0.34); c.bezierCurveTo(-0.42, -0.34, -0.42, 0.36, 0.14, 0.34); c.bezierCurveTo(-0.12, 0.18, -0.12, -0.18, 0.12, -0.34); });
    for (const [x, y, r] of [[0.2, -0.12, 0.08], [0.26, 0.14, 0.05]]) p.form(p.look.pale, (c) => starTrace(c, x, y, r));
    face(p, i, -0.14, -0.02, gold, 0.85);
  },
  (p, i) => { // Cherries
    const red = near(p.look, 350, 0.48);
    p.curve(near(p.look, 125, 0.36), 0.026, [[-0.16, 0.1], [-0.07, -0.16], [0.08, -0.32]]);
    p.curve(near(p.look, 125, 0.36), 0.026, [[0.17, 0.14], [0.17, -0.1], [0.08, -0.32]]);
    p.form(near(p.look, 125, 0.46), (c) => { c.moveTo(0.08, -0.32); c.quadraticCurveTo(-0.06, -0.42, -0.22, -0.3); c.quadraticCurveTo(-0.08, -0.2, 0.08, -0.32); });
    p.ball(red, 0.18, 0.2, 0.15);
    p.ball(red, -0.16, 0.16, 0.17);
    face(p, i, -0.16, 0.13, red, 0.9);
  },
  (p, i) => { // Candle
    p.ball(i.other, 0, 0.27, 0.25, 0.06);
    p.box(i.main, -0.11, -0.12, 0.22, 0.38, 0.03);
    p.form(p.look.pale, (c) => { c.moveTo(-0.11, -0.13); c.lineTo(0.11, -0.13); c.lineTo(0.11, 0); c.quadraticCurveTo(0.07, 0.05, 0.04, -0.03); c.quadraticCurveTo(-0.01, -0.06, -0.05, -0.01); c.quadraticCurveTo(-0.09, 0.02, -0.11, -0.04); c.closePath(); }, 0);
    p.form(near(p.look, 40, 0.72), (c) => { c.moveTo(0, -0.42); c.bezierCurveTo(0.13, -0.26, 0.09, -0.14, 0, -0.14); c.bezierCurveTo(-0.09, -0.14, -0.13, -0.26, 0, -0.42); });
    face(p, i, 0, 0.09, i.main, 0.9);
  },
  (p, i) => { // Hat
    p.ball(i.main, 0, 0.2, 0.37, 0.09);
    p.form(i.main, (c) => { c.moveTo(-0.2, 0.18); c.lineTo(-0.23, -0.26); c.quadraticCurveTo(0, -0.33, 0.23, -0.26); c.lineTo(0.2, 0.18); c.quadraticCurveTo(0, 0.24, -0.2, 0.18); });
    p.form(i.other, (c) => { c.moveTo(-0.205, 0.17); c.lineTo(-0.212, 0.06); c.quadraticCurveTo(0, 0.12, 0.212, 0.06); c.lineTo(0.205, 0.17); c.quadraticCurveTo(0, 0.24, -0.205, 0.17); });
    face(p, i, 0, -0.1, i.main, 1.05);
  },
];
const [TEAPOT, SHIP, APPLE] = [0, 1, 2];

/** The crocodile starts in its own field, and its mouth is in the next one */
function crocodile(pen: Pen, look: Look) {
  const green = near(look, 125, 0.48);
  const back = deep(look, green, 0.25);
  pen.limb(green, [[-0.38, 0.12], [-0.05, 0.1], [0.16, 0.1]], [0.05, 0.18, 0.16]);
  for (let k = 0; k < 4; k++) pen.poly(back, [[-0.3 + k * 0.13, -0.02 - k * 0.015], [-0.24 + k * 0.13, -0.13 - k * 0.015], [-0.17 + k * 0.13, -0.03 - k * 0.015]]);
  for (const x of [-0.16, 0.08]) pen.limb(green, [[x, 0.2], [x - 0.02, 0.35]], [0.06, 0.05]);
  pen.poly(near(look, 4, 0.5), [[0.2, 0.08], [0.86, -0.26], [0.9, 0.24]], 0);
  pen.form(green, (c) => { c.moveTo(0.1, 0.06); c.quadraticCurveTo(0.12, -0.2, 0.3, -0.2); c.lineTo(0.88, -0.42); c.quadraticCurveTo(1.0, -0.36, 0.92, -0.26); c.lineTo(0.28, 0.06); c.closePath(); });
  pen.form(green, (c) => { c.moveTo(0.12, 0.05); c.lineTo(0.3, 0.09); c.lineTo(0.9, 0.2); c.quadraticCurveTo(0.98, 0.28, 0.86, 0.32); c.lineTo(0.2, 0.28); c.closePath(); });
  for (let k = 0; k < 5; k++) {
    const x = 0.42 + k * 0.105;
    pen.poly(look.pale, [[x, 0.0 - k * 0.054], [x + 0.07, -0.035 - k * 0.054], [x + 0.055, 0.075 - k * 0.05]], 0.006);
    pen.poly(look.pale, [[x, 0.115 + k * 0.019], [x + 0.075, 0.13 + k * 0.019], [x + 0.035, 0.03 + k * 0.012]], 0.006);
  }
  pen.ball(green, 0.3, -0.2, 0.085);
  pen.disc(look.pale, 0.31, -0.21, 0.052);
  pen.disc(look.ink, 0.33, -0.205, 0.028);
}

// scheme-mode: semantic — bg tints the table, foregrounds for fields and pictures
export const pictureLottoCards: PatternGenerator = {
  name: 'picture-lotto-cards',
  displayName: 'Picture Lotto Cards',
  description:
    'As soon as nobody looks, the pictures of the lotto visit each other: the teapot is at the ship, two hands claim one apple, a pair is sad to be on two cards, and the crocodile has eaten the next field.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cardSize = getParam(options, paramDefs, 'cardSize');
    const visits = getParam(options, paramDefs, 'visits');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.182, 42) * cardSize;
    const [slideX, slideY, firstEvent, firstTone, firstPicture] = rolls(forkRand(rand), 5);
    const cardAt = forkPlaces(rand);
    const fieldAt = forkPlaces(rand);
    const handAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);

    const colors = look.brights;
    const [cols, rows] = [3, 2];
    const [across, down] = [cols + 0.5, rows + 0.68];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.7 - down / 2 + 0.1];
    const toneAt = (k: number, level: number) => toned(look, colors[wrap(Math.floor(firstTone * colors.length) + k, colors.length)], level);

    // The table cloth
    const cloth = night ? lerpColor(bg, toneAt(1, 0.4), 0.42) : lerpColor(bg, toneAt(1, 0.62), 0.55);
    const check = lerpColor(cloth, night ? ink : pale, 0.34);
    pen.flat(cloth, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const g = 0.34;
    const [g0, g1] = span(halfX, offX, g);
    for (let i = g0; i <= g1; i++) if (wrap(i, 2)) pen.flat(withAlpha(check, 0.5), offX + i * g, -halfY - 0.1, g, halfY * 2 + 0.2);
    const [h0, h1] = span(halfY, offY, g);
    for (let i = h0; i <= h1; i++) if (wrap(i, 2)) pen.flat(withAlpha(check, 0.5), -halfX - 0.1, offY + i * g, halfX * 2 + 0.2, g);

    const paint = (field: string, id: number, feel: Feeling = 'glad', gaze = 0): Ink => {
      const main = distinct(field, [toneAt(id, 0.5), toneAt(id + 1, 0.46), toneAt(id + 2, 0.56), ink, pale], 135);
      return { look, main, other: distinct(main, [distinct(field, [toneAt(id + 3, 0.62), pale, ink], 80), pale, ink], 85), feel, gaze };
    };
    const picture = (id: number, x: number, y: number, how: Ink, size = 1.08, turn = 0) => pen.at(x, y, size, (p) => PICTURES[wrap(id, PICTURES.length)](p, how), turn, false, 0.013);

    interface Reach { chip?: string; fist?: boolean }
    /** An arm that comes from below; the next card hides where it begins */
    const arm = (from: Dot, to: Dot, own: number[], { chip, fist }: Reach) => {
      const skin = pick(look.skins, own[0]);
      const sleeve = distinct(cloth, [toneAt(Math.floor(own[1] * 6), 0.5), pale, ink], 80);
      const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
      const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
      pen.at(to[0], to[1], 1, (p) => {
        if (chip) { p.ball(chip, 0.15, 0, 0.13); p.arc(light(look, chip, 0.5), 0.022, 0.15, 0, 0.085, 0, TAU); }
        p.limb(skin, [[-0.55, 0], [-0.22, 0]], [0.095, 0.09]);
        p.limb(sleeve, [[-long, 0], [-0.46, 0]], [0.18, 0.15]);
        p.limb(light(look, sleeve, 0.45), [[-0.47, -0.11], [-0.47, 0.11]], [0.045, 0.045]);
        p.ball(skin, -0.14, 0, 0.145, 0.125);
        if (fist) for (const y of [-0.085, -0.028, 0.028, 0.085]) p.limb(skin, [[-0.08, y], [0.02, y]], [0.036, 0.034]);
        else {
          p.limb(skin, [[-0.08, -0.05], [0.06, -0.09], [0.13, -0.05]], [0.045, 0.04, 0.034]);
          p.limb(skin, [[-0.1, 0.05], [0.03, 0.1], [0.12, 0.055]], [0.045, 0.042, 0.036]);
          for (const y of [-0.02, 0.03]) p.limb(skin, [[-0.1, y], [0.0, y]], [0.04, 0.036]);
        }
      }, angle, false, 0.015);
    };

    const [r0, r1] = span(halfY, offY, down);
    for (let row = r0; row <= r1; row++) {
      const top = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      const cards = Array.from({ length: c1 - c0 + 1 }, (_, i) => {
        const col = c0 + i;
        const serial = row * 3 + col;
        const own = rolls(cardAt(row, col), 6);
        const happens = own[0] < visits ? wrap(serial + Math.floor(firstEvent * 7), 7) : -1;
        return { col, serial, own, happens, left: shift + col * across + 0.25 };
      });
      // Middle of a field
      const spot = (left: number, k: number): Dot => [left + (k % cols) + 0.5, top + 0.34 + Math.floor(k / cols) + 0.5];
      const pictureOf = (serial: number, k: number) => serial * (cols * rows) + k + Math.floor(firstPicture * PICTURES.length);
      const fieldTone = (serial: number, k: number, roll: number) => {
        const color = toneAt(serial * 2 + k + Math.floor(k / cols), 0.74);
        return single ? lerpColor(pale, toneAt(0, 0.6), 0.18 + (wrap(serial + k + Math.floor(k / cols), 3)) * 0.2) : lerpColor(color, pale, 0.08 + roll * 0.16);
      };

      for (const { col, serial, own, happens, left } of cards) {
        const board = toneAt(serial + 2, 0.42);
        pen.box(withAlpha(ink, 0.24), left - 0.07, top + 0.32, cols + 0.22, rows + 0.13, 0.13, 0);
        pen.box(board, left - 0.1, top + 0.24, cols + 0.2, rows + 0.2, 0.13);
        pen.box(lerpColor(pale, board, 0.1), left - 0.045, top + 0.295, cols + 0.09, rows + 0.09, 0.09, 0);
        for (let k = 0; k < cols * rows; k++) {
          const [x, y] = spot(left, k);
          const field = fieldTone(serial, k, rolls(fieldAt(row, col, k), 1)[0]);
          pen.box(field, x - 0.46, y - 0.46, 0.92, 0.92, 0.11, 0.012);
          const id = pictureOf(serial, k);
          const away = lerpColor(field, ink, 0.12);
          if (happens === 0 && k === 1) picture(SHIP, x - 0.12, y + 0.06, paint(field, serial, 'grin', 1), 0.94);
          else if (happens === 0 && k === 2) { pen.disc(away, x, y + 0.24, 0.3, 0.06); pen.stroke(away, 0.03, (c) => { for (let i = 0; i < 12; i++) { c.moveTo(...polar(0.27, (i / 12) * TAU, x, y)); c.lineTo(...polar(0.27, ((i + 0.55) / 12) * TAU, x, y)); } }); }
          else if (happens === 1 && k === 4) pen.disc(away, x, y + 0.2, 0.26, 0.06);
          else if (happens === 2 && (k === 0 || k === 5)) picture(15, x, y, paint(field, serial, 'sad', k ? -1 : 1), 1.08, k ? 0 : 0);
          else if (happens === 3 && (k === 3 || k === 4)) {
            if (k === 4) { // What is left of the field
              pen.form(lerpColor(pale, board, 0.1), (c) => { for (const [dx, dy, r] of [[-0.42, -0.24, 0.2], [-0.4, 0.02, 0.24], [-0.42, 0.27, 0.19], [-0.2, -0.14, 0.2], [-0.18, 0.16, 0.2], [0.02, 0.0, 0.19]]) { c.moveTo(x + dx + r, y + dy); c.arc(x + dx, y + dy, r, 0, TAU); } }, 0);
              for (const [dx, dy] of [[0.3, 0.26], [0.36, 0.36], [0.22, 0.37]]) pen.disc(lerpColor(field, ink, 0.3), x + dx, y + dy, 0.024);
            }
          } else if (happens === 4 && (k === 1 || k === 4)) continue;
          else if (happens === 5 && k === 2) pen.disc(away, x, y + 0.26, 0.28, 0.06);
          else picture(id, x, y + 0.01, paint(field, id, own[1] * 6 < k ? 'glad' : 'grin', happens === 3 && k === 5 ? -1 : 0), 1.08);
        }
      }

      // Guests, once every field of the row is there
      for (const { col, serial, own, happens, left } of cards) {
        const board = fieldTone(serial, 1, 0.5);
        const [x1, y1] = spot(left, 1);
        const [x4, y4] = spot(left, 4);
        if (happens === 0) { // The teapot is at the ship
          picture(TEAPOT, x1 + 0.42, y1 - 0.06, paint(board, serial + 1, 'grin', -1), 0.84, -0.12);
          for (const [k, r] of [0.05, 0.036].entries()) pen.form(near(look, 0, 0.52), (c) => heartTrace(c, x1 + 0.12 + k * 0.1, y1 - 0.36 + k * 0.04, r), 0);
        } else if (happens === 1) { // Two want the same apple
          const both = rolls(handAt(row, col, 5), 4);
          picture(APPLE, x4, y4 + 0.02, paint(board, serial, 'awe'), 1.12);
          arm([x4 - 0.95, top + down + 0.5], [x4 - 0.27, y4 + 0.24], both.slice(0, 2), { fist: true });
          arm([x4 + 0.95, top + down + 0.5], [x4 + 0.27, y4 + 0.24], both.slice(2, 4), { fist: true });
        } else if (happens === 3) { // Has eaten the next field
          const [x, y] = spot(left, 3);
          pen.at(x + 0.02, y + 0.03, 1.06, (p) => crocodile(p, look), 0, false, 0.014);
        } else if (happens === 4) { // They change places and shake hands on it
          const [a, b] = [pictureOf(serial, 1), pictureOf(serial, 4)];
          picture(a, x4 + 0.08, y4 - 0.18, paint(board, a, 'grin', -1), 1, 0.16);
          picture(b, x1 - 0.08, y1 + 0.16, paint(board, b, 'grin', 1), 1, -0.16);
        } else if (happens === 5) { // Over the edge of the card
          const [x, y] = spot(left, 2);
          const id = pictureOf(serial, 2);
          const color = distinct(cloth, [ink, pale], 90);
          for (const s of [-1, 1]) pen.curve(color, 0.045, [[x + 0.4, y - 0.2 + s * 0.12], [x + 0.62, y - 0.18 + s * 0.14], [x + 0.66, y - 0.02 + s * 0.12]]);
          picture(id, x + 0.38, y - 0.16, paint(board, id, 'grin', 1), 1, 0.3);
        }
        // Chips on fields that are done, a hand with the next one, a hand that is quicker
        const [chipRoll, handRoll, second, side, skin, cuff] = rolls(handAt(row, col), 6);
        const chip = toneAt(serial + 4, 0.52);
        const done = happens === 2 ? 1 : happens === 3 ? 0 : 3;
        const put = (x: number, y: number) => { pen.ball(chip, x, y, 0.15); pen.arc(light(look, chip, 0.5), 0.026, x, y, 0.1, 0, TAU); };
        if (chipRoll < 0.75) { const [x, y] = spot(left, done); put(x + 0.27, y + 0.27); }
        if (handRoll < players && happens !== 1) {
          const goal = spot(left, happens === 3 ? 5 : side < 0.5 ? 4 : 5);
          const reach: Dot = [goal[0] - 0.08, goal[1] + 0.4];
          arm([reach[0] + (side - 0.5) * 0.9, top + down + 0.6], reach, [skin, cuff], { chip });
          if (happens === 6 && second < 0.8) arm([reach[0] + 1.05, top + down + 0.6], [reach[0] + 0.42, reach[1] + 0.12], [own[2], own[3]], { chip: toneAt(serial + 5, 0.6) });
        }
        // The other hand holds the card
        if (second < players && happens !== 1) arm([left + 0.42, top + down + 0.6], [left + 0.36, top + 0.34 + rows + 0.14], [skin, cuff], { fist: true });
      }
    }
    ctx.restore();
  },
};
