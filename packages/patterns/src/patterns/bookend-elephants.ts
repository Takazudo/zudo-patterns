import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bookSize', label: 'Book Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spineDesigns', label: 'Spine Designs', min: 3, max: 16, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'elephants', label: 'Elephants', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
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

// ── People, one unit tall, standing on y = 0 ─────────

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

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */

/** The numbers 0 to `count` in a mixed order, so that neighbours in a row never repeat */
function deckOf(rand: Rand, count: number): number[] {
  const own = rolls(rand, count);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => own[a] - own[b]);
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

// ── Ornament ─────────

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

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** A place on a smooth line, `t` from 0 to 1 */
function placeOn(points: readonly Dot[], t: number): Dot {
  const spots = sampleLimb(points, [0], 14);
  const at = Math.max(0, Math.min(spots.length - 1.001, t * (spots.length - 1)));
  const [a, b] = [spots[Math.floor(at)], spots[Math.floor(at) + 1]];
  return [mix(a[0], b[0], at % 1), mix(a[1], b[1], at % 1)];
}

/** A five-petalled flower */
function bloom(pen: Pen, petal: string, heart: string, x: number, y: number, r: number, petals = 6, turn = 0) {
  pen.form(petal, (c) => {
    for (let i = 0; i < petals; i++) {
      const [px, py] = polar(r * 0.62, (i / petals) * TAU + turn, x, y);
      c.moveTo(px + r * 0.42, py);
      c.arc(px, py, r * 0.42, 0, TAU);
    }
  });
  pen.disc(petal, x, y, r * 0.6);
  pen.ball(heart, x, y, r * 0.3, undefined, 0, pen.rim * 0.5);
}

// ── Small animals ─────────

/** A fish one long with its middle at 0, looking to the right */
function fish(pen: Pen, body: string, fin: string, mark: string, print: Print = 'stripes', mood: 'open' | 'shut' = 'open') {
  const { look } = pen;
  pen.blob(fin, [[-0.32, 0], [-0.56, -0.24], [-0.5, 0], [-0.56, 0.24]]);
  pen.blob(fin, [[-0.14, -0.16], [-0.06, -0.36], [0.2, -0.22], [0.16, -0.14]]);
  const trace = (c: Ctx) => {
    c.moveTo(-0.38, 0);
    c.bezierCurveTo(-0.1, -0.34, 0.36, -0.3, 0.5, 0);
    c.bezierCurveTo(0.36, 0.3, -0.1, 0.34, -0.38, 0);
  };
  pen.form(body, trace);
  pen.clip(trace, () => {
    printArea(pen, print, [-0.36, -0.28, 0.16, 0.28], mark, 0.14);
    pen.stroke(mark, 0.035, (c) => c.arc(0.02, 0, 0.26, -0.9, 0.9));
  });
  const dark = distinct(body, [look.ink, look.pale], 95);
  if (mood === 'shut') pen.arc(dark, 0.035, 0.34, -0.07, 0.05, 0.1, Math.PI - 0.1);
  else pen.disc(dark, 0.34, -0.06, 0.036, 0.044);
  pen.arc(dark, 0.028, 0.4, 0.02, 0.07, 0.5, 1.9);
  pen.limb(fin, [[0.06, 0.08], [-0.08, 0.18]], [0.03, 0.07]);
}

/** Everything goes back this far to the right and up */
const DEPTH: Dot = [0.3, -0.18];

// ── Books. They stand on y = 0, the spine faces us. ─────────

interface Book {
  w: number;
  h: number;
  color: string;
  mark: string;
  gold: string;
  design: number;
}

/** Spines without a letter on them, drawn into 1 by 1 and stretched along the height */
function spine(pen: Pen, { w, h, mark, gold, color, design }: Book) {
  const { look } = pen;
  const y = (t: number) => -h * t;
  const band = (tone: string, t: number, thick: number) => pen.flat(tone, 0, y(t) - thick / 2, w, thick);
  const m = w / 2;
  const r = Math.min(w * 0.3, 0.11);
  const ends = (tone: string) => {
    band(tone, 0.93, 0.05);
    band(tone, 0.07, 0.05);
  };
  switch (design) {
    case 0: {
      ends(gold);
      for (const t of [0.3, 0.5, 0.7]) pen.disc(mark, m, y(t), r);
      break;
    }
    case 1: {
      for (const t of [0.14, 0.2, 0.8, 0.86]) band(gold, t, 0.03);
      pen.facet(mark, [m, y(0.72)], [m + r * 1.2, y(0.5)], [m, y(0.28)], [m - r * 1.2, y(0.5)]);
      break;
    }
    case 2: {
      for (let i = 0; i < 6; i++) band(i % 2 ? gold : mark, 0.12 + i * 0.152, h * 0.076);
      break;
    }
    case 3: {
      ends(mark);
      pen.line(mark, w * 0.12, ...Array.from({ length: 15 }, (_, i): Dot => [m + (i % 2 ? r : -r), y(0.15 + i * 0.05)]));
      break;
    }
    case 4: {
      ends(gold);
      for (const t of [0.35, 0.65]) pen.form(mark, (c) => starTrace(c, m, y(t), r * 1.25), 0);
      break;
    }
    case 5: {
      // A leaf
      pen.line(mark, w * 0.09, [m, y(0.2)], [m, y(0.82)]);
      for (let i = 0; i < 4; i++) for (const s of [-1, 1]) pen.disc(mark, m + s * r * 0.75, y(0.32 + i * 0.13), r * 0.62, r * 0.34, -s * 0.7);
      break;
    }
    case 6: {
      for (let j = 0; j < 8; j++) for (let i = 0; i < 2; i++) if ((i + j) % 2) pen.flat(mark, (i * w) / 2, y(0.86) + j * h * 0.09, w / 2, h * 0.09);
      break;
    }
    case 7: {
      ends(gold);
      for (const t of [0.26, 0.5, 0.74]) pen.stroke(mark, w * 0.11, (c) => c.arc(m, y(t), r * 0.85, 0, TAU));
      break;
    }
    case 8: {
      // A fish in the sea
      for (const t of [0.16, 0.24]) pen.curve(mark, 0.035, [[0, y(t)], [w * 0.25, y(t) - 0.03], [w * 0.5, y(t)], [w * 0.75, y(t) - 0.03], [w, y(t)]]);
      pen.at(m, y(0.58), Math.max(0.3, w * 0.8), (p) => fish(p, mark, gold, color, 'plain'), -Math.PI / 2, false, 0);
      break;
    }
    case 9: {
      for (const x of [0.22, 0.5, 0.78]) pen.flat(mark, x * w - w * 0.05, y(0.88), w * 0.1, h * 0.76);
      break;
    }
    case 10: {
      // The sun
      for (let i = 0; i < 8; i++) pen.line(gold, w * 0.08, polar(r * 0.9, (i / 8) * TAU, m, y(0.6)), polar(r * 1.35, (i / 8) * TAU, m, y(0.6)));
      pen.disc(gold, m, y(0.6), r * 0.75);
      for (const t of [0.14, 0.2, 0.26]) band(mark, t, 0.03);
      break;
    }
    case 11: {
      ends(mark);
      for (let i = 0; i < 4; i++) pen.arc(mark, w * 0.1, m, y(0.28 + i * 0.13), w * 0.34, Math.PI, TAU);
      break;
    }
    case 12: {
      bloom(pen, mark, gold, m, y(0.62), r * 1.3);
      break;
    }
    case 13: {
      // Raised bands of an old cover
      for (const t of [0.2, 0.4, 0.6, 0.8]) {
        band(deep(look, color, 0.35), t - 0.012, 0.055);
        band(gold, t, 0.03);
      }
      break;
    }
    case 14: {
      pen.flat(mark, w * 0.16, y(0.8), w * 0.68, h * 0.34, 0.03);
      pen.disc(gold, m, y(0.63), r * 0.75);
      band(mark, 0.16, 0.05);
      break;
    }
    default: {
      for (const t of [0.24, 0.42, 0.6, 0.78]) pen.facet(mark, [w * 0.16, y(t - 0.06)], [m, y(t + 0.05)], [w * 0.84, y(t - 0.06)]);
    }
  }
}

function book(pen: Pen, one: Book) {
  const { look } = pen;
  const { w, h, color } = one;
  const [dx, dy] = DEPTH;
  const page = lerpColor(look.pale, look.ink, 0.06);
  pen.poly(deep(look, color, 0.42), [[w, 0], [w + dx, dy], [w + dx, dy - h], [w, -h]]);
  // Pages from above, between two covers
  pen.poly(page, [[0, -h], [dx, dy - h], [w + dx, dy - h], [w, -h]]);
  const cover = Math.min(0.045, w * 0.16);
  for (const x of [0, w - cover]) pen.facet(light(look, color, 0.12), [x, -h], [x + dx, dy - h], [x + cover + dx, dy - h], [x + cover, -h]);
  for (const t of [0.4, 0.62]) pen.line(lerpColor(page, look.ink, 0.25), 0.01, [mix(cover, w - cover, t) + dx * 0.1, -h + dy * 0.1], [mix(cover, w - cover, t) + dx, -h + dy]);
  pen.box(color, 0, -h, w, h, 0.025);
  pen.clip((c) => c.rect(0, -h, w, h), () => {
    spine(pen, one);
    pen.flat(withAlpha(look.pale, 0.2), 0, -h, w * 0.12, h);
    pen.flat(withAlpha(look.ink, 0.16), w * 0.88, -h, w * 0.12, h);
  });
}

/** An open book as somebody holds it who looks to the right */
function openBook(pen: Pen, cover: string) {
  const { look } = pen;
  pen.poly(cover, [[-0.02, 0.04], [0.34, -0.12], [0.42, -0.5], [0.06, -0.38]]);
  pen.poly(cover, [[-0.02, 0.04], [-0.3, -0.16], [-0.24, -0.54], [0.06, -0.38]]);
  pen.poly(look.pale, [[0, 0], [0.31, -0.14], [0.38, -0.48], [0.06, -0.36]]);
  pen.poly(look.pale, [[0, 0], [-0.26, -0.18], [-0.2, -0.52], [0.06, -0.36]]);
  const line = lerpColor(look.pale, look.ink, 0.45);
  for (const t of [0.22, 0.42, 0.62]) pen.line(line, 0.016, [0.05 + t * 0.06, -0.02 - t * 0.36], [0.28 + t * 0.07, -0.14 - t * 0.32]);
  pen.disc(near(look, 5, 0.55), -0.1, -0.28, 0.06);
}

// ── Elephants. They push to the right with the forehead at x = 0. ─────────

interface Stuff {
  base: string;
  dark: string;
  shine: string;
  /** 0 stone, 1 brass, 2 wood */
  grain: number;
}
type Job = 'push' | 'read' | 'lean' | 'shoulder' | 'sit';

function bookend(pen: Pen, stuff: Stuff, job: Job, cloth: string, novel: string, mirrored = false) {
  const { look } = pen;
  const { base, dark, shine, grain } = stuff;
  const [dx, dy] = [mirrored ? -DEPTH[0] : DEPTH[0], DEPTH[1]];
  const seated = job === 'sit' || job === 'read';
  const body: readonly Dot[] = seated ? [[-1.24, -0.16], [-1.28, -0.62], [-1.0, -1.02], [-0.66, -1.1], [-0.4, -0.84], [-0.4, -0.3], [-0.6, -0.12]] : [[-1.42, -0.5], [-1.38, -0.96], [-1.04, -1.2], [-0.62, -1.16], [-0.34, -0.92], [-0.38, -0.52], [-0.9, -0.4]];
  const legs: readonly (readonly [Dot, Dot, number])[] = seated
    ? [[[-0.95, -0.24], [-0.5, -0.14], 0.17], [[-0.5, -0.66], [-0.2, -0.44], 0.13]]
    : job === 'push' ? [[[-1.2, -0.6], [-1.3, -0.2], 0.18], [[-0.5, -0.66], [-0.1, -0.5], 0.14], [[-0.92, -0.6], [-0.86, -0.2], 0.18]] : [[[-1.18, -0.6], [-1.24, -0.2], 0.18], [[-0.5, -0.6], [-0.4, -0.2], 0.17], [[-0.86, -0.6], [-0.92, -0.2], 0.18]];
  const top: Dot = seated ? [-0.42, -1.2] : [-0.34, -1.12];
  const skull: readonly Dot[] = [[-0.34, 0.06], [-0.24, -0.3], [0.04, -0.4], [0.28, -0.24], [0.34, 0.06], [0.2, 0.28], [-0.14, 0.3]];
  const trunk: readonly Dot[] = job === 'read' ? [[0.2, 0.06], [0.44, 0.32], [0.64, 0.34], [0.72, 0.2]] : job === 'shoulder' ? [[0.2, 0.06], [0.42, -0.1], [0.42, -0.46], [0.6, -0.62]] : job === 'sit' ? [[0.2, 0.06], [0.42, 0.24], [0.34, 0.6], [0.12, 0.66]] : [[0.2, 0.04], [0.26, 0.36], [0.24, 0.66], [0.06, 0.74]];
  const widths = [0.19, 0.14, 0.105, 0.08];
  // Plinth
  const side = mirrored ? -1.54 : 0;
  pen.poly(deep(look, base, 0.5), [[side, 0], [side + dx, dy], [side + dx, dy - 0.12], [side, -0.12]]);
  pen.poly(light(look, base, 0.24), [[-1.54, -0.12], [-1.54 + dx, dy - 0.12], [dx, dy - 0.12], [0, -0.12]]);
  pen.box(deep(look, base, 0.22), -1.54, -0.12, 1.54, 0.12, 0.02);
  // The solid body: one flat shape pushed back
  const mass = (p: Pen, color: string) => {
    p.blob(color, body, 0);
    for (const [a, b, w] of legs) p.limb(color, [a, b], [w, w * 0.92], 0);
    p.at(...top, 1, (q) => {
      q.blob(color, skull, 0);
      q.limb(color, trunk, widths, 0);
    });
  };
  for (let i = 5; i > 0; i--) pen.at((dx * i) / 6, (dy * i) / 6, 1, (p) => mass(p, i === 5 ? deep(look, base, 0.62) : dark));
  pen.limb(base, seated ? [[-1.18, -0.4], [-1.42, -0.42], [-1.56, -0.2]] : [[-1.36, -0.92], [-1.54, -0.74], [-1.52, -0.44]], [0.035, 0.03, 0.045]);
  for (const [i, [a, b, w]] of legs.entries()) {
    pen.limb(i === 0 && !seated ? deep(look, base, 0.14) : base, [a, b], [w, w * 0.92]);
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (const k of [-0.5, 0, 0.5]) pen.disc(shine, ...polar(w * 0.74, turn + k, ...b), w * 0.17);
  }
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(base, trace);
  pen.clip(trace, () => {
    pen.disc(shine, -0.96, seated ? -1.0 : -1.16, 0.34, 0.1, seated ? -0.5 : -0.1);
    const grit = deep(look, base, 0.2);
    if (grain === 2) for (const k of [0, 1, 2]) pen.curve(grit, 0.022, [[-1.5, -0.86 + k * 0.16], [-1.1, -0.92 + k * 0.17], [-0.7, -0.82 + k * 0.15], [-0.3, -0.88 + k * 0.16]]);
    else if (grain === 0) for (const [x, y] of [[-1.2, -0.7], [-0.96, -0.56], [-0.7, -0.8], [-0.56, -0.56], [-1.06, -0.86], [-0.8, -0.98]]) pen.disc(grit, x, y, 0.024, 0.018);
    else for (const k of [0, 1]) pen.curve(shine, 0.03, [[-1.26 + k * 0.1, -0.56], [-1.24 + k * 0.1, -0.78], [-1.1 + k * 0.1, -0.94]]);
  });
  if (!seated) {
    const saddle = (c: Ctx) => {
      c.moveTo(-1.16, -1.22);
      c.lineTo(-0.7, -1.22);
      c.lineTo(-0.66, -0.72);
      c.quadraticCurveTo(-0.92, -0.64, -1.18, -0.72);
      c.closePath();
    };
    pen.clip(trace, () => {
      printed(pen, cloth, saddle, [-1.22, -1.24, -0.6, -0.62], (['checks', 'dots', 'diamonds', 'zigzag'] as const)[wrap(grain + (mirrored ? 1 : 0), 4)], distinct(cloth, [look.pale, look.ink], 90), 0.13);
    });
  }
  pen.at(...top, 1, (p) => {
    p.limb(base, trunk, widths);
    p.blob(base, skull);
    p.limb(base, [[0.14, 0.02], trunk[1]], [0.18, 0.13], 0);
    p.disc(shine, 0.08, -0.27, 0.15, 0.055, 0.35);
    for (const t of [0.5, 0.62, 0.74]) {
      const [a, b] = [placeOn(trunk, t), placeOn(trunk, t + 0.03)];
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      p.line(deep(look, base, 0.4), 0.018, polar(0.09, turn - Math.PI / 2, ...a), polar(0.0, turn, ...a));
    }
    p.limb(look.pale, [[0.16, 0.18], [0.3, 0.3], [0.44, 0.26]], [0.045, 0.035, 0.014]);
    const eye = distinct(base, [look.ink, look.pale], 95);
    if (job === 'read') {
      p.disc(eye, 0.14, -0.06, 0.036, 0.045);
      p.stroke(eye, 0.026, (c) => c.arc(0.14, -0.06, 0.1, 0, TAU));
      p.line(eye, 0.024, [0.04, -0.07], [-0.12, -0.1]);
    } else if (job === 'push' || job === 'lean') {
      p.line(eye, 0.035, [0.08, -0.1], [0.17, -0.05], [0.08, -0.01]);
    } else p.arc(eye, 0.032, 0.13, -0.07, 0.06, 0.1, Math.PI - 0.1);
    p.blob(base, [[-0.1, -0.26], [-0.34, -0.36], [-0.56, -0.18], [-0.54, 0.16], [-0.32, 0.34], [-0.12, 0.14]]);
    p.blob(deep(look, base, 0.2), [[-0.18, -0.16], [-0.34, -0.22], [-0.46, -0.1], [-0.44, 0.1], [-0.31, 0.2], [-0.19, 0.06]], 0);
  });
  if (job === 'read') pen.at(top[0] + 0.76, top[1] + 0.2, 0.86, (p) => openBook(p, novel), 0.1);
}

function mouse(pen: Pen, look: Look, k: number) {
  const coat = coatOf(look, 'mouse');
  pen.limb(coat.pink, [[-0.14, -0.05], [-0.36, -0.03], [-0.42, -0.2]], [0.018, 0.014, 0.01]);
  pen.blob(coat.base, [[-0.2, -0.02], [-0.18, -0.24], [0, -0.36], [0.14, -0.24], [0.16, -0.02]]);
  pen.at(0.08, -0.4, 0.16, (p) => beastHead(p, coat, 1, k % 2 ? 'laugh' : 'smile'), 0, false, 0.11);
  pen.limb(coat.base, [[0.06, -0.22], [0.2, -0.2]], [0.035, 0.028]);
}

// scheme-mode: semantic — bg tints the shelves, foregrounds the books; elephants of stone, brass and wood
export const bookendElephants: PatternGenerator = {
  name: 'bookend-elephants',
  displayName: 'Bookend Elephants',
  description:
    'The elephants hold up the books and read what they can reach: one leans too much and the poems slide, a mouse has borrowed a step, and a small elephant is held up by a single thin book.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bookSize = getParam(options, paramDefs, 'bookSize');
    const spineDesigns = getParam(options, paramDefs, 'spineDesigns');
    const elephants = getParam(options, paramDefs, 'elephants');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.176, 36);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const deck = deckOf(forkRand(rand), 16);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);
    const by = (level: number) => toned(look, brights[0], level);
    const tone = toner(look);

    const wood = single ? by(night ? 0.4 : 0.78) : tone(32, 0.72, 0.42);
    const wall = single ? by(night ? 0.2 : 0.6) : night ? lerpColor(tone(215, 0.24), bg, 0.3) : lerpColor(near(look, 160, 0.66), pale, 0.3);
    const paints = single ? [by(0.88), by(0.28), by(0.46), by(0.7)] : [near(look, 5, 0.5), near(look, 215, 0.36), near(look, 45, 0.76), near(look, 155, 0.42), near(look, 310, 0.42), pale, near(look, 18, 0.68), lerpColor(ink, pale, 0.14)];
    const gold = single ? by(0.84) : near(look, 45, 0.8);
    const stuffs: readonly Stuff[] = (single ? [by(0.6), by(0.8), by(0.42)] : [lerpColor(lerpColor(ink, pale, 0.62), near(look, 215, 0.6), 0.25), near(look, 42, 0.68), near(look, 20, 0.44)]).map((base, grain) => ({ base, dark: deep(look, base, 0.38), shine: light(look, base, 0.5), grain }));

    const [wide, high] = [6.5, 2.56];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 0.7];
    const [r0, r1] = [Math.floor((-halfY - offY - 0.4) / high), Math.ceil((halfY - offY + 2.4) / high)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * high;
      if (y + 0.3 < -halfY || y - high > halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5 + wrap(row * 7, 3) * 0.4;
      const [c0, c1] = span(halfX, shift, wide);
      // Wall with panels, shadow of the board above, the board
      const top = y - high + 0.2;
      pen.flat(wall, -halfX, top, halfX * 2, high - 0.5);
      for (let col = c0; col <= c1; col++) for (let i = 0; i < 4; i++) pen.flat(lerpColor(wall, i % 2 ? pale : ink, 0.05), shift + col * wide + (i * wide) / 4, top, wide / 4, high - 0.4);
      pen.flat(lerpColor(wall, ink, 0.3), -halfX, top, halfX * 2, 0.2);
      pen.flat(light(look, wood, 0.25), -halfX, y - 0.3, halfX * 2, 0.42);
      pen.flat(deep(look, wood, 0.16), -halfX, y - 0.3, halfX * 2, 0.035);
      pen.flat(wood, -halfX, y + 0.1, halfX * 2, 0.12);
      pen.flat(deep(look, wood, 0.42), -halfX, y + 0.2, halfX * 2, 0.05);
      const shade = withAlpha(ink, 0.2);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * wide;
        if (x > halfX + 0.5 || x + wide < -halfX - 1) continue;
        const own = rolls(cellAt(col, row), 10);
        const serial = col + row * 2 + Math.floor(first * 60);
        const story = wrap(serial, 4);
        const stuff = (i: number) => stuffs[wrap(serial + i, stuffs.length)];
        const cloth = (i: number) => distinct(stuff(i).base, [paints[wrap(serial + i * 2, paints.length)], ...paints], 90);
        // Books first need their widths, so that the group stands in the middle
        const rack = Array.from({ length: 12 }, (_, i) => rolls(cellAt(col, row, 1 + i), 5));
        const room = story === 3 ? 2.0 : 2.3;
        const books: Book[] = [];
        let used = 0;
        for (const [i, [a, b, c, d]] of rack.entries()) {
          const w = (0.2 + a * 0.22) * bookSize;
          if (used + w > room) break;
          used += w;
          const color = distinct(wall, [paints[wrap(serial * 3 + i * 3 + Math.floor(b * 2), paints.length)], ...paints], 50);
          books.push({
            w,
            h: (0.98 + c * 0.5) * (0.6 + bookSize * 0.4),
            color,
            mark: distinct(color, [paints[wrap(serial + i * 2 + Math.floor(d * 3), paints.length)], pale, ink], 120),
            gold: distinct(color, [gold, pale, ink], 80),
            design: dealt(deck.filter((k) => k < spineDesigns), serial * 5 + i),
          });
        }
        pen.at(x, y, 1, (p) => {
          const left = 1.56;
          const right = left + used;
          p.facet(shade, [0.1, 0], [0.7, -0.29], [right + 2.2, -0.29], [right + 1.6, 0]);
          // The right one pushes to the left. It stands behind the last book, so it is drawn first.
          const here = own[0] < elephants;
          const there = own[1] < elephants;
          const jobs: readonly [Job, Job] = story === 0 ? ['push', 'read'] : story === 1 ? ['lean', 'shoulder'] : story === 2 ? ['read', 'push'] : ['shoulder', 'sit'];
          const novel = (i: number) => paints[wrap(serial + i * 3, paints.length)];
          if (here) p.at(left, 0, 1, (e) => bookend(e, stuff(0), jobs[0] === 'read' ? 'sit' : jobs[0], cloth(0), novel(0)), story === 1 ? 0.17 : 0);
          let at = left + 0.02;
          for (const [i, one] of books.entries()) {
            if (story === 1 && i >= books.length - 5) {
              // The poems slide
              const slide = i - (books.length - 5);
              p.at(at + one.w * 0.4 + slide * 0.05, -one.w * Math.sin(0.07 + slide * 0.075), 1, (b) => book(b, { ...one, h: one.h * 0.94 }), 0.07 + slide * 0.075);
              at += one.w * 1.06 + 0.03;
            } else if (story === 2 && i === 3) {
              // Borrowed by a mouse
              p.at(at + one.w * 0.6, -0.02, 0.9, (m) => mouse(m, look, 1));
              at += one.w;
            } else {
              p.at(at, 0, 1, (b) => book(b, one));
              at += one.w;
            }
          }
          const end = Math.max(at, right) + (story === 1 ? 0.62 : 0.04);
          const far = jobs[1] === 'read' ? 0.36 : 0;
          if (there) p.at(end + far, 0, 1, (e) => bookend(e, stuff(1), jobs[1], cloth(1), novel(1), true), 0, true);
          // What stands in the gap
          const gap = end + far + 1.62;
          const space = wide - gap;
          if (story === 1) {
            for (const [i, [px, py, a]] of ([[0.0, -1.72, 0.3], [0.5, -1.94, -0.4]] as const).entries()) p.at(end - 0.7 + px, py + 0.1, 1, (l) => {
              l.poly(pale, [[-0.12, -0.16], [0.12, -0.16], [0.12, 0.16], [-0.12, 0.16]]);
              for (const t of [-0.07, 0, 0.07]) l.line(lerpColor(pale, ink, 0.45), 0.014, [-0.07, t], [0.05 + (i % 2) * 0.03, t]);
            }, a);
          } else if (story === 2) {
            // The step, and who needs it
            p.at(gap + space * 0.36, -0.02, 1, (m) => {
              m.at(-0.2, 0, 0.8, (b) => book(b, { ...books[Math.min(3, books.length - 1)], w: 0.3, h: 0.62 }));
              m.at(-0.06, -0.52, 0.84, (q) => mouse(q, look, 0), 0, own[3] < 0.5);
            });
          } else if (story === 3 && space > 0.9) {
            // One thin book holds the smallest
            p.at(gap + 0.78, 0, 0.5, (e) => bookend(e, stuff(2), 'push', cloth(2), novel(2)));
            p.at(gap + 0.8, 0, 1, (b) => book(b, { w: 0.09, h: 0.78, color: paints[wrap(serial, paints.length)], mark: gold, gold, design: 13 }));
          } else if (own[4] < 0.8) {
            const pot = paints[wrap(serial + 4, paints.length)];
            p.at(gap + space * 0.44, 0, 1, (g) => {
              for (const [a, l] of [[-0.7, 0.5], [-0.3, 0.68], [0.12, 0.74], [0.5, 0.6], [0.86, 0.46]]) g.limb(single ? by(0.4) : near(look, 140, 0.46), [[0, -0.34], polar(l * 0.5, a - Math.PI / 2, 0, -0.34), polar(l, a * 1.5 - Math.PI / 2, 0, -0.34)], [0.03, 0.07, 0.01]);
              g.poly(pot, [[-0.24, -0.38], [0.24, -0.38], [0.17, 0], [-0.17, 0]]);
              g.flat(distinct(pot, [pale, ink], 80), -0.21, -0.26, 0.42, 0.06);
            });
          }
        });
      }
    }
    ctx.restore();
  },
};
