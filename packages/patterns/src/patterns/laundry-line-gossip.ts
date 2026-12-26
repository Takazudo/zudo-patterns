import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clothesSize', label: 'Clothes Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'balloonForms', label: 'Balloon Forms', min: 1, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'lines', label: 'Lines', min: 0, max: 3, step: 1, defaultValue: 2 },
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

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

// ── Balloons ─────────

type BalloonForm = 'oval' | 'box' | 'cloud' | 'burst' | 'wavy' | 'cut' | 'drop' | 'whisper' | 'thought' | 'tilted';

const balloonTrace = (form: BalloonForm, w: number, h: number) => (c: Ctx) => {
  const [a, b] = [w / 2, h / 2];
  if (form === 'box') c.roundRect(-a, -b, w, h, Math.min(a, b) * 0.36);
  else if (form === 'cut') {
    const k = Math.min(a, b) * 0.4;
    for (const [x, y] of [[-a + k, -b], [a - k, -b], [a, -b + k], [a, b - k], [a - k, b], [-a + k, b], [-a, b - k], [-a, -b + k]]) c.lineTo(x, y);
    c.closePath();
  } else if (form === 'tilted') {
    for (const [x, y] of [[-a * 0.9, -b * 0.86], [a * 0.98, -b], [a * 0.86, b * 0.96], [-a, b * 0.8]]) c.lineTo(x, y);
    c.closePath();
  } else if (form === 'burst') {
    for (let i = 0; i < 28; i++) {
      const [x, y] = polar(i % 2 ? 0.8 : i % 4 ? 1 : 1.14, (i / 28) * TAU + 0.1);
      c.lineTo(x * a, y * b);
    }
    c.closePath();
  } else if (form === 'cloud' || form === 'thought') {
    const count = 9;
    for (let i = 0; i < count; i++) {
      const [x, y] = polar(0.8, (i / count) * TAU);
      const from = (i / count) * TAU;
      c.ellipse(x * a, y * b, a * 0.34, b * 0.34, 0, from - 1.35, from + 1.35);
    }
    c.closePath();
  } else if (form === 'wavy') {
    for (let i = 0; i <= 60; i++) {
      const [x, y] = polar(0.95 + Math.sin((i / 60) * TAU * 10) * 0.055, (i / 60) * TAU);
      c.lineTo(x * a, y * b);
    }
    c.closePath();
  } else if (form === 'drop') {
    c.moveTo(-a, b * 0.1);
    c.bezierCurveTo(-a, -b * 1.2, a * 0.7, -b * 1.25, a, -b * 0.3);
    c.bezierCurveTo(a * 1.1, b * 0.8, -a * 0.8, b * 1.4, -a, b * 0.1);
    c.closePath();
  } else c.ellipse(0, 0, a, b, 0, 0, TAU);
};

/** A balloon with its middle at (x, y) and a bent tail that ends at `tip` */
function balloon(pen: Pen, form: BalloonForm, [x, y, w, h]: Area, tip: Dot, fill: string, line: string, picture: (pen: Pen) => void, bow = 0.12) {
  const { ctx, pixel } = pen;
  const width = Math.max(0.024, 1.6 / pixel);
  const [dx, dy] = [tip[0] - x, tip[1] - y];
  const far = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / far, dx / far];
  const body = balloonTrace(form, w, h);
  const root = Math.min(w, h) * 0.13;
  // The tail leaves the balloon near its rim
  const start = Math.min(0.8, (0.36 * Math.hypot((w * dx) / far, (h * dy) / far)) / far);
  const [sx, sy] = [x + dx * start, y + dy * start];
  const [mx, my] = [mix(sx, tip[0], 0.5) + nx * bow, mix(sy, tip[1], 0.5) + ny * bow];
  const tail = () => {
    ctx.beginPath();
    ctx.moveTo(sx + nx * root, sy + ny * root);
    ctx.quadraticCurveTo(mx + nx * root * 0.5, my + ny * root * 0.5, tip[0], tip[1]);
    ctx.quadraticCurveTo(mx - nx * root * 0.5, my - ny * root * 0.5, sx - nx * root, sy - ny * root);
    ctx.closePath();
  };
  const outline = () => {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    body(ctx);
    ctx.restore();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = line;
  ctx.fillStyle = fill;
  ctx.lineWidth = width * 2;
  if (form === 'thought' || form === 'whisper') {
    outline();
    if (form === 'whisper') {
      ctx.fill();
      ctx.setLineDash([0.06, 0.055]);
      ctx.lineWidth = width * 1.3;
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.stroke();
      ctx.fill();
    }
    for (const [t, r] of [[0.32, 0.05], [0.64, 0.036], [0.92, 0.024]]) {
      const u = 1 - t;
      const [bx, by] = [mix(x + dx * start * 1.4, tip[0], t) + nx * bow * 2 * t * u, mix(y + dy * start * 1.4, tip[1], t) + ny * bow * 2 * t * u];
      pen.form(fill, (c) => c.arc(bx, by, r, 0, TAU), width * 2, line);
    }
  } else {
    tail();
    ctx.stroke();
    outline();
    ctx.stroke();
    ctx.fill();
    tail();
    ctx.fill();
  }
  pen.at(x, y, Math.min(w * 0.72, h) * 0.38, picture, 0, false, 0.05);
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
type PictureName = keyof typeof PICTURES;

interface Cloth {
  base: string;
  second: string;
  print: Print;
}

interface Yard {
  look: Look;
  line: string;
  inks: Inks;
  tone: (hue: number, level: number) => string;
  white: string;
}

// ── Clothes with faces. They hang from y = 0 and are about one unit long. ─────────

type Talk = 'grin' | 'open' | 'whisper' | 'shut' | 'shock' | 'zip';

/** A face on cloth: large eyes that look to one side, and a mouth */
function face(pen: Pen, { look, white, tone }: Yard, plain: string, x: number, y: number, s: number, talk: Talk, way: number) {
  const { ink } = look;
  pen.at(x, y, s, (p) => {
    p.disc(plain, 0, 0.24, 1.02, 0.94);
    for (const k of [-1, 1]) {
      p.disc(tone(350, 0.6), k * 0.72, 0.42, 0.2, 0.14);
      p.form(white, (c) => c.ellipse(k * 0.36, 0, 0.3, talk === 'shock' ? 0.42 : 0.34, 0, 0, TAU), 0.07);
      if (talk === 'shut') p.arc(ink, 0.12, k * 0.36, -0.06, 0.18, 0.2, Math.PI - 0.2);
      else p.disc(ink, k * 0.36 + way * 0.12, 0.02, 0.13, 0.16);
      if (talk === 'whisper' || talk === 'zip') p.line(ink, 0.11, [k * 0.36 - 0.24, -0.46 + (k * way > 0 ? 0 : 0.1)], [k * 0.36 + 0.24, -0.46 + (k * way > 0 ? 0.1 : 0)]);
    }
    const mx = way * 0.12;
    if (talk === 'grin') p.form(ink, (c) => {
      c.moveTo(mx - 0.42, 0.46);
      c.quadraticCurveTo(mx, 0.6, mx + 0.42, 0.46);
      c.quadraticCurveTo(mx, 1.16, mx - 0.42, 0.46);
    }, 0);
    else if (talk === 'open' || talk === 'shock') {
      p.disc(ink, mx, 0.74, 0.24, 0.28);
      p.disc(tone(4, 0.55), mx, 0.88, 0.14, 0.1);
    } else if (talk === 'whisper') p.disc(ink, way * 0.34, 0.66, 0.13, 0.15);
    else if (talk === 'zip') {
      p.line(ink, 0.1, [-0.4, 0.68], [0.4, 0.68]);
      for (const k of [-0.24, 0, 0.24]) p.line(ink, 0.07, [k, 0.58], [k, 0.78]);
    } else p.arc(ink, 0.11, mx, 0.42, 0.28, 0.4, Math.PI - 0.4);
  }, 0, false, 0.06);
}

interface Piece {
  pen: Pen;
  yard: Yard;
  cloth: Cloth;
  way: number;
  sway: number;
  roll: readonly number[];
}

const sewn = (pen: Pen, { base, second, print }: Cloth, points: readonly Dot[], area: Area, size = 0.15) => printed(pen, base, (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
}, area, print, second, size, second);

/** A sleeve that can point, wave or cover a mouth */
function sleeve(pen: Pen, { base, second }: Cloth, points: readonly Dot[]) {
  pen.limb(base, points, [0.095, 0.085, 0.09]);
  const [a, b] = points.slice(-2);
  pen.limb(second, [between(a, b, 0.86), b], [0.092, 0.095]);
}

interface Garment {
  wide: number;
  pegs: readonly number[];
  draw: (piece: Piece) => void;
  says?: { form: BalloonForm; area: Area; tip: Dot; what: (pen: Pen, yard: Yard) => void; bow?: number }[];
}

const DOTS = (pen: Pen, { line }: Yard) => {
  for (const x of [-0.8, 0, 0.8]) pen.disc(line, x, 0, 0.24);
};
const TROUSERS = (pen: Pen, { tone, line }: Yard) => { // They were at the fair without anybody in them
  pen.poly(tone(215, 0.44), [[-0.42, -0.86], [0.4, -0.86], [0.76, 0.66], [0.36, 0.76], [0.02, -0.16], [-0.44, 0.72], [-0.84, 0.56]]);
  pen.line(line, 0.12, [-0.42, -0.6], [0.44, -0.6]);
  for (const [x, y] of [[-1.05, -0.3], [-1.1, 0.1]]) pen.line(line, 0.12, [x, y], [x + 0.32, y]);
  pen.form(tone(46, 0.76), (c) => starTrace(c, 0.95, -0.5, 0.32), 0);
};
const HALF_FISH = (tail: boolean) => (pen: Pen, yard: Yard) => pen.at(tail ? -0.75 : 0.5, 0, 1.25, (p) => p.clip((c) => c.rect(tail ? 0.1 : -1.4, -1.2, tail ? 1.4 : 1.5, 2.4), () => PICTURES.fish(p, yard.inks)), 0, false, 0.05);
const pictured = (name: PictureName) => (pen: Pen, { inks }: Yard) => PICTURES[name](pen, inks);

const GARMENTS: readonly Garment[] = [
  { // The shirt knows where the trousers were
    wide: 1.5, pegs: [-0.2, 0.2],
    draw: ({ pen, yard, cloth, way, sway }) => {
      sleeve(pen, cloth, [[-way * 0.28, 0.12], [-way * 0.44, 0.42], [-way * 0.4 + sway * 0.3, 0.72]]);
      sewn(pen, cloth, [[-0.3, 0.05], [-0.12, -0.02], [0, 0.07], [0.12, -0.02], [0.3, 0.05], [0.3, 0.9], [-0.3, 0.9]], [-0.32, -0.02, 0.32, 0.92]);
      for (const s of [-1, 1]) pen.poly(yard.white, [[0, 0.08], [s * 0.13, -0.03], [s * 0.2, 0.08], [s * 0.1, 0.17]]);
      for (const y of [0.62, 0.74]) pen.disc(yard.white, 0, y, 0.02);
      face(pen, yard, cloth.base, 0, 0.33, 0.17, 'whisper', way);
      sleeve(pen, cloth, [[way * 0.28, 0.12], [way * 0.5, 0.3], [way * 0.3, 0.46]]);
    },
    says: [{ form: 'whisper', area: [0.12, -0.6, 0.94, 0.66], tip: [0.14, -0.06], what: TROUSERS }],
  },
  { // The trousers would rather not
    wide: 1.05, pegs: [-0.18, 0.18],
    draw: ({ pen, yard, cloth, way, sway }) => {
      sewn(pen, cloth, [[-0.27, 0], [0.27, 0], [0.34 + sway * 0.4, 0.98], [0.07 + sway * 0.3, 1], [0, 0.48], [-0.08 + sway * 0.2, 1.02], [-0.36 + sway * 0.3, 0.96]], [-0.5, 0, 0.5, 1.04]);
      pen.box(deep(yard.look, cloth.base, 0.3), -0.28, -0.01, 0.56, 0.09, 0.02);
      face(pen, yard, cloth.base, 0, 0.24, 0.16, 'shock', -way);
    },
    says: [{ form: 'burst', area: [0.02, -0.52, 0.76, 0.52], tip: [0.02, -0.02], what: pictured('hook') }],
  },
  { // The socks finish each other's sentences
    wide: 1.4, pegs: [-0.34, 0.34],
    draw: ({ pen, yard, cloth, sway }) => {
      for (const s of [-1, 1]) pen.at(s * 0.34, 0, 1, (p) => {
        const trace = (c: Ctx) => traceSmooth(c, [[-0.17, 0], [0.17, 0], [0.17, 0.42], [0.2, 0.6], [0.4, 0.68], [0.46, 0.8], [0.36, 0.9], [0.02, 0.9], [-0.16, 0.76], [-0.17, 0.4]]);
        printed(p, cloth.base, trace, [-0.2, 0, 0.5, 0.92], cloth.print, cloth.second, 0.15, cloth.second);
        p.limb(cloth.second, [[-0.15, 0.04], [0.15, 0.04]], [0.05, 0.05]);
        p.blob(cloth.second, [[0.3, 0.68], [0.44, 0.72], [0.46, 0.84], [0.34, 0.89], [0.28, 0.8]]);
        face(p, yard, cloth.base, 0, 0.3, 0.13, 'open', 1);
      }, sway * 0.5, s > 0);
    },
    says: [
      { form: 'oval', area: [-0.4, -0.5, 0.7, 0.56], tip: [-0.34, -0.02], what: HALF_FISH(false) },
      { form: 'oval', area: [0.4, -0.5, 0.7, 0.56], tip: [0.34, -0.02], what: HALF_FISH(true), bow: -0.08 },
    ],
  },
  { // The sheet keeps something secret, and it shows
    wide: 2.4, pegs: [-0.86, 0, 0.86],
    draw: ({ pen, yard, cloth, roll }) => {
      const { look } = yard;
      const grey = coatOf(look, 'elephant').base;
      for (const x of [-0.56, -0.24, 0.3, 0.6]) {
        pen.limb(grey, [[x, 0.7], [x, 1.1]], [0.12, 0.12]);
        pen.limb(look.pale, [[x - 0.05, 1.18], [x + 0.05, 1.18]], [0.03, 0.03]);
      }
      pen.limb(grey, [[0.86, 0.3], [1.16, 0.5], [1.12, 0.84], [1.3, 0.9]], [0.12, 0.1, 0.08, 0.055]);
      pen.limb(grey, [[-0.86, 0.4], [-1.08, 0.5], [-1.1, 0.7]], [0.03, 0.025, 0.02]);
      pen.ball(deep(look, grey, 0.4), -1.1, 0.74, 0.045, 0.07);
      const trace = (c: Ctx) => {
        c.moveTo(-0.92, 0);
        c.quadraticCurveTo(-0.44, 0.07, 0, 0);
        c.quadraticCurveTo(0.44, 0.07, 0.92, 0);
        c.quadraticCurveTo(1.04, 0.44, 0.96, 0.88);
        c.quadraticCurveTo(0.5, 0.74, 0.1, 0.86);
        c.quadraticCurveTo(-0.4, 0.98, -0.95, 0.84);
        c.quadraticCurveTo(-1, 0.4, -0.92, 0);
      };
      const mild = lerpColor(cloth.base, yard.white, 0.55);
      printed(pen, mild, trace, [-1.05, 0, 1.05, 1], cloth.print, lerpColor(mild, cloth.base, 0.7), 0.24, lerpColor(mild, cloth.base, 0.7));
      for (const s of [-1, 1]) pen.curve(deep(look, mild, 0.24), 0.026, [[s * 0.7, 0.12], [s * 0.62, 0.34], [s * 0.74, 0.62]]);
      face(pen, yard, mild, 0, 0.36, 0.22, 'zip', roll[0] < 0.5 ? 1 : -1);
    },
    says: [
      { form: 'thought', area: [-0.5, -0.56, 0.7, 0.54], tip: [-0.12, -0.02], what: DOTS },
      { form: 'thought', area: [0.6, -0.54, 0.78, 0.58], tip: [0.18, -0.02], what: pictured('key'), bow: -0.06 },
    ],
  },
  { // The dress has heard it already
    wide: 1.2, pegs: [-0.14, 0.14],
    draw: ({ pen, yard, cloth, way, sway }) => {
      printed(pen, cloth.base, (c) => {
        c.moveTo(-0.18, 0);
        c.quadraticCurveTo(0, 0.14, 0.18, 0);
        c.lineTo(0.26, 0.1);
        c.lineTo(0.2, 0.46);
        c.quadraticCurveTo(0.3, 0.7, 0.48 + sway * 0.4, 0.98);
        c.quadraticCurveTo(0, 1.08, -0.48 + sway * 0.4, 0.98);
        c.quadraticCurveTo(-0.3, 0.7, -0.2, 0.46);
        c.lineTo(-0.26, 0.1);
        c.closePath();
      }, [-0.6, 0, 0.6, 1.08], cloth.print, cloth.second, 0.15, cloth.second);
      pen.limb(cloth.second, [[-0.2, 0.52], [0.2, 0.52]], [0.04, 0.04]);
      face(pen, yard, cloth.base, 0, 0.27, 0.145, 'grin', -way);
    },
    says: [{ form: 'wavy', area: [0, -0.6, 0.8, 0.6], tip: [0.02, -0.02], what: pictured('heart') }],
  },
  { // The jumper points with both arms
    wide: 1.6, pegs: [-0.2, 0.2],
    draw: ({ pen, yard, cloth, way, sway }) => {
      sewn(pen, cloth, [[-0.32, 0.06], [-0.14, 0], [0.14, 0], [0.32, 0.06], [0.33, 0.82], [-0.33, 0.82]], [-0.34, 0, 0.34, 0.84], 0.17);
      pen.limb(cloth.second, [[-0.13, 0.02], [0.13, 0.02]], [0.055, 0.055]);
      pen.limb(cloth.second, [[-0.31, 0.82], [0.31, 0.82]], [0.05, 0.05]);
      face(pen, yard, cloth.base, 0, 0.32, 0.17, 'open', way);
      sleeve(pen, cloth, [[-0.31, 0.14], [-0.5, 0.42], [-0.34 + sway * 0.3, 0.62]]);
      sleeve(pen, cloth, [[0.31, 0.14], [0.54, 0.28], [0.8, 0.12 + sway * 0.3]]);
    },
    says: [{ form: 'box', area: [-0.06, -0.62, 0.86, 0.62], tip: [0, -0.04], what: pictured('ship') }],
  },
  { // Has only small news
    wide: 0.85, pegs: [-0.14, 0.14],
    draw: ({ pen, yard, cloth, way, sway }) => {
      for (const s of [-1, 1]) sleeve(pen, cloth, [[s * 0.15, 0.1], [s * 0.26, 0.2], [s * 0.3, 0.3 + s * sway * 0.4]]);
      for (const s of [-1, 1]) pen.limb(cloth.base, [[s * 0.09, 0.44], [s * 0.12, 0.62]], [0.1, 0.085]);
      sewn(pen, cloth, [[-0.18, 0.02], [0.18, 0.02], [0.2, 0.46], [0, 0.54], [-0.2, 0.46]], [-0.2, 0, 0.2, 0.56], 0.11);
      face(pen, yard, cloth.base, 0, 0.2, 0.115, 'grin', way);
    },
    says: [{ form: 'oval', area: [0, -0.36, 0.46, 0.38], tip: [0.02, -0.02], what: pictured('duck') }],
  },
  { // The long johns are the oldest here
    wide: 1.3, pegs: [-0.2, 0.2],
    draw: ({ pen, yard, cloth, way, sway }) => {
      for (const s of [-1, 1]) sleeve(pen, cloth, [[s * 0.25, 0.1], [s * 0.42, 0.34], [s * 0.38 + sway * 0.3, 0.6]]);
      sewn(pen, cloth, [[-0.27, 0.03], [-0.1, 0], [0, 0.08], [0.1, 0], [0.27, 0.03], [0.25, 0.6], [0.28 + sway * 0.4, 1.16], [0.09 + sway * 0.3, 1.17], [0, 0.74], [-0.1 + sway * 0.2, 1.18], [-0.3 + sway * 0.3, 1.14], [-0.25, 0.6]], [-0.42, 0, 0.42, 1.2]);
      face(pen, yard, cloth.base, 0, 0.28, 0.15, 'shut', way);
      for (const y of [0.52, 0.62]) pen.disc(yard.white, 0, y, 0.022);
    },
    says: [{ form: 'cloud', area: [0.04, -0.54, 0.74, 0.54], tip: [0.02, -0.02], what: pictured('camel') }],
  },
  { // The towel agrees with everybody
    wide: 1.05, pegs: [-0.26, 0.26],
    draw: ({ pen, yard, cloth, way }) => {
      for (let i = 0; i < 9; i++) pen.line(cloth.second, 0.035, [-0.3 + i * 0.075, 0.76], [-0.3 + i * 0.075, 0.88]);
      sewn(pen, cloth, [[-0.34, 0], [0.34, 0], [0.35, 0.78], [-0.35, 0.8]], [-0.36, 0, 0.36, 0.82], 0.17);
      face(pen, yard, cloth.base, 0, 0.32, 0.17, 'grin', way);
    },
    says: [{ form: 'whisper', area: [0, -0.46, 0.64, 0.42], tip: [0, -0.02], what: DOTS }],
  },
  { // Nobody has asked the underpants
    wide: 0.95, pegs: [-0.24, 0.24],
    draw: ({ pen, yard, cloth, way }) => {
      sewn(pen, cloth, [[-0.33, 0], [0.33, 0], [0.4, 0.46], [0.08, 0.5], [0, 0.38], [-0.08, 0.5], [-0.4, 0.46]], [-0.42, 0, 0.42, 0.52], 0.14);
      pen.limb(cloth.second, [[-0.32, 0.035], [0.32, 0.035]], [0.04, 0.04]);
      face(pen, yard, cloth.base, 0, 0.18, 0.13, 'shut', way);
    },
    says: [{ form: 'thought', area: [0, -0.42, 0.58, 0.44], tip: [0.02, -0.02], what: pictured('sun') }],
  },
  { // The mittens hold on to each other
    wide: 1.05, pegs: [-0.26, 0.26],
    draw: ({ pen, yard, cloth, way, sway }) => {
      pen.curve(cloth.second, 0.035, [[-0.26, 0.02], [0, 0.2], [0.26, 0.02]]);
      for (const s of [-1, 1]) pen.at(s * 0.26, 0, 1, (p) => {
        p.limb(cloth.base, [[0.08, 0.34], [0.22, 0.24]], [0.09, 0.065]);
        printed(p, cloth.base, (c) => c.roundRect(-0.15, 0, 0.3, 0.56, [0.02, 0.02, 0.15, 0.15]), [-0.16, 0, 0.16, 0.58], cloth.print, cloth.second, 0.12, cloth.second);
        p.limb(cloth.second, [[-0.14, 0.05], [0.14, 0.05]], [0.05, 0.05]);
        face(p, yard, cloth.base, 0, 0.26, 0.105, s * way > 0 ? 'whisper' : 'shock', 1);
      }, s * sway * 0.6, s > 0);
    },
  },
  { // The skirt turns round to listen
    wide: 1.1, pegs: [-0.2, 0.2],
    draw: ({ pen, yard, cloth, way, sway }) => {
      sewn(pen, cloth, [[-0.24, 0], [0.24, 0], [0.46 + sway * 0.4, 0.7], [0.23 + sway * 0.4, 0.74], [sway * 0.4, 0.7], [-0.23 + sway * 0.4, 0.74], [-0.46 + sway * 0.4, 0.7]], [-0.6, 0, 0.6, 0.76]);
      pen.box(deep(yard.look, cloth.base, 0.3), -0.25, -0.01, 0.5, 0.09, 0.02);
      face(pen, yard, cloth.base, 0, 0.28, 0.16, 'open', way);
    },
    says: [{ form: 'cut', area: [0.02, -0.56, 0.72, 0.56], tip: [0.02, -0.02], what: pictured('pot') }],
  },
];

const FORMS: readonly BalloonForm[] = ['whisper', 'thought', 'oval', 'burst', 'wavy', 'cloud', 'box', 'cut'];

/** A bird that works as a peg */
function peg(pen: Pen, { look, tone }: Yard, x: number, y: number, color: string, way: number, cap: boolean) {
  pen.at(x, y, 1, (p) => {
    p.poly(deep(look, color, 0.25), [[-0.07, -0.06], [-0.2, -0.02], [-0.18, -0.1]]);
    p.ball(color, 0, -0.075, 0.095, 0.085);
    p.poly(tone(36, 0.68), [[0.08, -0.11], [0.17, -0.075], [0.08, -0.05]]);
    p.disc(look.ink, 0.04, -0.1, 0.017);
    for (const k of [-0.03, 0.03]) p.line(look.ink, 0.024, [k, -0.01], [k, 0.075]);
    if (cap) p.at(0.01, -0.12, 0.085, (h) => drawHat(h, 'bobble', tone(4, 0.5), false));
  }, 0, way < 0);
}

const HIGH = 2.36;
const SPAN = 5.2;

// scheme-mode: semantic — bg tints the two tones of the sky, foregrounds for cloth, birds and roofs
export const laundryLineGossip: PatternGenerator = {
  name: 'laundry-line-gossip',
  displayName: 'Laundry Line Gossip',
  description:
    'The washing hangs side by side all day and talks: the shirt knows where the trousers were, the socks finish each other’s sentences, and a sheet keeps something secret, and it shows.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clothesSize = getParam(options, paramDefs, 'clothesSize');
    const balloonForms = Math.round(getParam(options, paramDefs, 'balloonForms'));
    const lines = Math.round(getParam(options, paramDefs, 'lines'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.226, 66);
    const [slideX, slideY, firstRow, skyHue, firstPrint] = rolls(forkRand(rand), 5);
    const deck = deckOf(forkRand(rand), GARMENTS.length);
    const placeAt = forkPlaces(rand);
    const roofAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.017);

    const order = deck.map((i) => GARMENTS[i]);
    const LENGTH = order.reduce((sum, { wide }) => sum + wide, 0);
    const [offX, offY] = [(slideX - 0.5) * LENGTH, (slideY - 0.5) * HIGH];

    const tone = (hue: number, level: number) => near(look, hue, level);
    const hue = [205, 190, 40][Math.floor(skyHue * 3)];
    const skyA = night ? lerpColor(bg, vivid(look, hue, 0.26), 0.55) : single ? lerpColor(pale, look.brights[0], 0.08) : lerpColor(vivid(look, hue, 0.86, 56), pale, 0.3);
    const skyB = night ? lerpColor(skyA, pale, 0.09) : single ? lerpColor(pale, look.brights[0], 0.2) : lerpColor(vivid(look, hue, 0.76, 56), pale, 0.22);
    const far = night ? lerpColor(skyB, pale, 0.14) : lerpColor(skyB, ink, 0.12);
    const cloths = clothsOf(look, skyB);
    const line = ink;
    const yard: Yard = { look, line, tone, inks: { look, line, tone }, white: lerpColor(pale, '#ffffff', single ? 0 : 0.4) };

    pen.flat(skyA, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [r0, r1] = [Math.floor((-halfY - offY) / HIGH) - 1, Math.ceil((halfY - offY + 1.2) / HIGH)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * HIGH;
      const start = offX + (dealt([0, 0.46, 0.79, 0.25], row + Math.floor(firstRow * 4)) + row * 0.06) * LENGTH;
      /** Height of the washing line */
      const lineAt = (x: number) => {
        const t = wrap((x - start) / SPAN, 1);
        return y + (1 - (t * 2 - 1) ** 2) * 0.24 - 0.1;
      };
      // Sky, lines far away and roofs
      const [w0, w1] = span(halfX, start, 0.9);
      pen.form(skyB, (c) => {
        c.moveTo(-halfX - 1, y + 1.4);
        for (let i = w0; i <= w1; i++) c.ellipse(start + i * 0.9, y + 0.42 + (wrap(i * 3, 5) - 2) * 0.05, 0.5, 0.3, 0, Math.PI, TAU);
        c.lineTo(halfX + 1, y + 1.4);
        c.closePath();
      }, 0);
      for (let k = 0; k < lines; k++) {
        const [f0, f1] = span(halfX, start + k * 0.7, 0.34);
        const high = (x: number) => y + 0.98 - k * 0.36 + Math.sin(x * 0.9 + k * 2 + row) * 0.07;
        pen.curve(far, 0.018, Array.from({ length: Math.ceil((f1 - f0) / 2) + 1 }, (_, i): Dot => {
          const x = start + k * 0.7 + (f0 + i * 2) * 0.34;
          return [x, high(x)];
        }));
        for (let i = f0; i <= f1; i++) {
          const x = start + k * 0.7 + i * 0.34;
          const kind = wrap(i * 7 + k * 3 + row, 5);
          if (kind === 0) continue;
          const top = high(x);
          pen.form(far, (c) => {
            for (const [dx, dy] of (kind === 1 ? [[-0.09, 0], [0.09, 0], [0.1, 0.24], [0.02, 0.24], [0, 0.1], [-0.03, 0.24], [-0.1, 0.24]] : kind === 2 ? [[-0.05, 0], [0.05, 0], [0.16, 0.08], [0.12, 0.13], [0.07, 0.1], [0.07, 0.24], [-0.07, 0.24], [-0.07, 0.1], [-0.12, 0.13], [-0.16, 0.08]] : kind === 3 ? [[-0.05, 0], [0.05, 0], [0.13, 0.26], [-0.13, 0.26]] : [[-0.11, 0], [0.11, 0], [0.11, 0.18], [-0.11, 0.18]]) as Dot[]) c.lineTo(x + dx, top + dy);
            c.closePath();
          }, 0);
        }
      }
      const roof = 1.3;
      const [h0, h1] = span(halfX, start, roof);
      for (let i = h0; i <= h1; i++) {
        const own = rolls(roofAt(row, i), 3);
        const x = start + i * roof;
        const top = y + 1.28 - own[0] * 0.14;
        const tile = lerpColor(tone([8, 20, 350][Math.floor(own[1] * 3)], night ? 0.36 : 0.56), skyB, 0.42);
        if (own[2] < 0.55) {
          pen.box(lerpColor(tile, ink, 0.2), x + 0.9, top - 0.12, 0.17, 0.4, 0.01);
          pen.box(lerpColor(tile, ink, 0.3), x + 0.87, top - 0.16, 0.23, 0.07, 0.01);
        }
        pen.poly(tile, [[x - 0.06, y + 1.62], [x + 0.24, top], [x + roof - 0.24, top], [x + roof + 0.06, y + 1.62]], 0.014);
        for (let k = 0; k < 4; k++) pen.line(lerpColor(tile, ink, 0.16), 0.022, [x + 0.34 + k * 0.2, top + 0.08], [x + 0.32 + k * 0.215, y + 1.56]);
      }

      // Poles and the line
      const [p0, p1] = span(halfX, start, SPAN, 0);
      for (let i = p0; i <= p1; i++) {
        const x = start + i * SPAN;
        pen.limb(tone(28, 0.44), [[x, y - 0.24], [x, y + 1.4]], [0.045, 0.055]);
        pen.limb(tone(28, 0.44), [[x - 0.2, y - 0.12], [x + 0.2, y - 0.12]], [0.03, 0.03]);
      }
      const steps = Math.ceil(halfX * 2 / 0.4) + 2;
      pen.curve(line, 0.034, Array.from({ length: steps + 1 }, (_, i): Dot => {
        const x = -halfX - 0.4 + i * 0.4;
        return [x, lineAt(x)];
      }));

      const later: (() => void)[] = [];
      const [c0, c1] = span(halfX, start, LENGTH, 0);
      for (let col = c0; col <= c1; col++) {
        let left = start + col * LENGTH;
        for (let i = 0; i < order.length; i++) {
          const garment = order[i];
          const x = left + garment.wide / 2;
          left += garment.wide;
          if (Math.abs(x) > halfX + garment.wide / 2 + 0.3) continue;
          const serial = col * order.length + i + row * 5;
          const roll = rolls(placeAt(row, col * order.length + i), 4);
          const base = cloths[wrap(serial * 2 + Math.floor(serial / cloths.length), cloths.length)];
          const cloth: Cloth = { base, second: distinct(base, [[pale, light(look, base, 0.5), cloths[wrap(serial + 3, cloths.length)]][wrap(serial, 3)], light(look, base, 0.55), pale, ink], 60), print: PRINTS[wrap(serial * 4 + Math.floor(firstPrint * 13), PRINTS.length)] };
          const top = lineAt(x);
          const tilt = (lineAt(x + 0.1) - lineAt(x - 0.1)) / 0.2;
          const way = roll[1] < 0.5 ? -1 : 1;
          pen.at(x, top + 0.02, 1, (p) => {
            p.at(0, 0, clothesSize, (q) => garment.draw({ pen: q, yard, cloth, way, sway: (roll[2] - 0.5) * 0.5, roll }));
            for (const [k, px] of garment.pegs.entries()) peg(p, yard, px * clothesSize, 0, distinct(skyA, [cloths[wrap(serial + k + 1, cloths.length)], ink], 60), k % 2 ? -way : way, roll[3] < 0.3 && k === 0);
          }, Math.atan(tilt) * 0.8);
          for (const { form, area: [ax, ay, w, h], tip, what, bow = 0.07 } of garment.says ?? []) {
            const kind = FORMS[FORMS.indexOf(form) % balloonForms];
            later.push(() => pen.at(x, top, 1, (p) => balloon(p, kind, [ax, ay - 0.12, w, h], [tip[0], tip[1] - 0.2], kind === 'burst' ? light(look, tone(46, 0.8), 0.4) : yard.white, line, (z) => what(z, yard), bow)));
          }
        }
      }
      for (const draw of later) draw();
    }
    ctx.restore();
  },
};
