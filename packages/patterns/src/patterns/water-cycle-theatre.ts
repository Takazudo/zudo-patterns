import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dropSize', label: 'Drop Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stageScenes', label: 'Stage Scenes', min: 1, max: 5, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'dropPlayers', label: 'Drop Players', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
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

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

interface House {
  look: Look;
  tone: (hue: number, level: number) => string;
  blue: (level: number) => string;
  /** The sky on the stage */
  sky: string;
  gold: string;
  wood: string;
  velvet: string;
  white: string;
  /** Colours of the drops */
  wet: readonly string[];
  cloths: readonly string[];
}

// ── A drop with a face, one unit from the middle to the side ─────────

type Costume = 'none' | 'ruff' | 'crown' | 'top' | 'ring' | 'cape' | 'bow' | 'cap' | 'belt' | 'mask' | 'scarf' | 'snorkel';

interface Act {
  mood: Mood | 'scream' | 'fear';
  hands?: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot] | null;
  costume?: Costume;
  held?: (pen: Pen) => void;
}

function drop(pen: Pen, { look, white, gold }: House, color: string, paint: string, { mood, hands = [[-1.35, 0.6], [1.35, 0.6]], feet = [[-0.4, 1.45], [0.4, 1.45]], costume = 'none', held }: Act) {
  const { ink } = look;
  const dark = deep(look, color, 0.4);
  if (costume === 'cape') pen.blob(paint, [[-0.6, 0.1], [0.6, 0.1], [1.3, 1.25], [0.4, 1.1], [-0.4, 1.2], [-1.3, 1.2]]);
  if (feet) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(dark, [[i ? 0.34 : -0.34, 0.8], [x, y]], [0.13, 0.11]);
    pen.ball(dark, x + (i ? 0.1 : -0.1), y, 0.24, 0.14);
  }
  pen.limb(dark, [[-0.82, 0.2], [hands[0][0] * 0.94, (hands[0][1] + 0.2) / 2 + 0.12], hands[0]], [0.13, 0.12, 0.13]);
  pen.form(color, (c) => {
    c.moveTo(0.06, -1.86);
    c.bezierCurveTo(0.2, -1.2, 1, -0.7, 1, 0.08);
    c.bezierCurveTo(1, 0.68, 0.56, 1, 0, 1);
    c.bezierCurveTo(-0.56, 1, -1, 0.68, -1, 0.08);
    c.bezierCurveTo(-1, -0.7, -0.24, -1.1, 0.06, -1.86);
  });
  pen.curve(lerpColor(color, white, 0.75), 0.13, [[-0.62, -0.42], [-0.76, -0.1], [-0.72, 0.2]]);
  // Face
  const cheek = lerpColor(color, look.single ? ink : near(look, 350, 0.6), 0.45);
  for (const s of [-1, 1]) {
    pen.disc(cheek, s * 0.56, 0.3, 0.17, 0.12);
    if (mood === 'fear' || mood === 'scream') {
      pen.ball(white, s * 0.32, -0.02, 0.24, 0.28);
      pen.disc(ink, s * 0.32, mood === 'fear' ? 0.02 : 0.08, 0.1);
      pen.line(ink, 0.08, [s * 0.18, -0.46], [s * 0.46, -0.36]);
    } else if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(ink, 0.1, s * 0.33, mood === 'sleep' ? -0.04 : 0.1, 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(ink, s * 0.33, 0, 0.11, 0.15);
  }
  if (mood === 'scream') pen.form(ink, (c) => c.ellipse(0, 0.52, 0.24, 0.32, 0, 0, TAU), 0);
  else if (mood === 'open') pen.disc(ink, 0, 0.45, 0.14, 0.18);
  else if (mood === 'fear') pen.stroke(ink, 0.09, (c) => {
    for (let i = 0; i < 6; i++) c.lineTo(-0.3 + i * 0.12, 0.48 + (i % 2) * 0.1);
  });
  else if (mood === 'laugh') pen.form(ink, (c) => {
    c.moveTo(-0.3, 0.3);
    c.quadraticCurveTo(0, 0.38, 0.3, 0.3);
    c.quadraticCurveTo(0, 0.86, -0.3, 0.3);
  }, 0);
  else pen.arc(ink, 0.09, 0, 0.24, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
  // Costume
  if (costume === 'ruff') for (let i = 0; i < 7; i++) pen.ball(white, -0.78 + i * 0.26, 0.8 + Math.sin((i / 6) * Math.PI) * 0.16, 0.17, 0.2);
  else if (costume === 'crown') pen.poly(gold, [[-0.62, -0.66], [-0.72, -1.36], [-0.3, -1.02], [0, -1.5], [0.3, -1.02], [0.72, -1.36], [0.62, -0.66]]);
  else if (costume === 'top') pen.at(0.02, -0.42, 0.72, (p) => drawHat(p, 'top', ink, true));
  else if (costume === 'cap') pen.at(0, -0.38, 0.84, (p) => {
    p.blob(paint, [[-1, -0.36], [-0.7, -1.1], [0.1, -1.7], [1.2, -1.5], [1.6, -0.8], [0.9, -0.5], [0, -0.5]]);
    p.ball(white, 1.62, -0.7, 0.26);
  });
  else if (costume === 'bow') for (const s of [-1, 1]) pen.poly(paint, [[0, 0.88], [s * 0.5, 0.62], [s * 0.5, 1.14]]);
  else if (costume === 'scarf') {
    pen.limb(paint, [[-0.84, 0.72], [0, 0.98], [0.84, 0.72]], [0.16, 0.18, 0.16]);
    pen.limb(paint, [[0.46, 0.9], [0.62, 1.5]], [0.15, 0.18]);
  } else if (costume === 'mask') {
    pen.blob(paint, [[-0.82, -0.1], [-0.4, -0.3], [0, -0.16], [0.4, -0.3], [0.82, -0.1], [0.5, 0.22], [0, 0.1], [-0.5, 0.22]]);
    for (const s of [-1, 1]) pen.disc(white, s * 0.34, -0.02, 0.15, 0.12);
    for (const s of [-1, 1]) pen.disc(ink, s * 0.34, -0.02, 0.08);
  } else if (costume === 'belt') {
    pen.limb(paint, [[-0.96, 0.56], [0, 0.78], [0.96, 0.56]], [0.11, 0.12, 0.11]);
    pen.ball(gold, 0, 0.78, 0.17);
  } else if (costume === 'ring') {
    pen.ball(paint, 0, 0.72, 1.36, 0.42);
    for (const x of [-0.9, -0.3, 0.3, 0.9]) pen.limb(white, [[x, 0.42 + Math.abs(x) * 0.12], [x * 1.08, 1.04 - Math.abs(x) * 0.16]], [0.12, 0.13], 0);
  } else if (costume === 'snorkel') {
    pen.curve(paint, 0.15, [[0.86, 0.42], [1.16, 0.2], [1.12, -0.9]]);
    pen.stroke(paint, 0.13, (c) => c.roundRect(-0.64, -0.28, 1.28, 0.5, 0.2));
  }
  pen.limb(dark, [[0.82, 0.2], [hands[1][0] * 0.94, (hands[1][1] + 0.2) / 2 + 0.12], hands[1]], [0.13, 0.12, 0.13]);
  if (held) pen.at(hands[1][0], hands[1][1], 1, held);
}

// ── Stage machines ─────────

function rope(pen: Pen, color: string, a: Dot, b: Dot) {
  pen.line(pen.look.ink, 0.038, a, b);
  pen.line(color, 0.02, a, b);
}

function pulley(pen: Pen, { wood, gold, look }: House, x: number, y: number, r: number) {
  pen.at(x, y, 1, (p) => {
    p.ball(wood, 0, 0, r);
    for (let i = 0; i < 6; i++) p.disc(deep(look, wood, 0.45), ...polar(r * 0.6, (i / 6) * TAU), r * 0.16);
    p.ball(gold, 0, 0, r * 0.26);
  });
}

/** An arrow along a circle, clockwise */
function arrow(pen: Pen, color: string, r: number, from: number, to: number, w: number) {
  pen.form(color, (c) => {
    c.arc(0, 0, r + w / 2, from, to);
    c.lineTo(...polar(r + w * 1.15, to));
    c.lineTo(...polar(r, to + (w * 1.7) / r));
    c.lineTo(...polar(r - w * 1.15, to));
    c.arc(0, 0, r - w / 2, to, from, true);
    c.closePath();
  }, 0.028);
}

/** A curtain that is tied up on one side */
function drape(pen: Pen, { velvet, gold, look }: House, x: number, y: number, long: number, side: number) {
  pen.at(x, y, 1, (p) => {
    p.form(velvet, (c) => {
      c.moveTo(-0.2, 0);
      c.lineTo(0.3, 0);
      c.quadraticCurveTo(0.24, long * 0.42, -0.06, long * 0.62);
      c.quadraticCurveTo(0.04, long * 0.84, 0.05, long);
      c.lineTo(-0.2, long);
      c.closePath();
    });
    for (const k of [-0.1, 0.02, 0.14]) p.curve(deep(look, velvet, 0.3), 0.022, [[k, 0.04], [k * 0.7 - 0.03, long * 0.34], [-0.12 + k * 0.2, long * 0.58]]);
    p.limb(gold, [[-0.21, long * 0.6], [-0.03, long * 0.64]], [0.035, 0.04]);
    p.line(gold, 0.03, [-0.2, long - 0.02], [0.05, long - 0.02]);
  }, 0, side > 0);
}

function waveBoard(pen: Pen, color: string, y: number, shift: number, size: number) {
  pen.form(color, (c) => {
    c.moveTo(-1.7, 1.8);
    c.lineTo(-1.7, y);
    for (let i = 0; i < Math.ceil(3.6 / size); i++) {
      const x = -1.8 + shift + i * size;
      c.quadraticCurveTo(x + size * 0.1, y - 0.02, x + size * 0.5, y - size * 0.34);
      c.quadraticCurveTo(x + size * 0.56, y + size * 0.02, x + size, y);
    }
    c.lineTo(1.8, 1.8);
    c.closePath();
  });
}

/** What is painted on the board at the side: mountains, a town, a wood, a lighthouse, a desert */
const BOARDS: readonly ((pen: Pen, house: House) => void)[] = [
  (pen, { look, tone, white }) => {
    pen.poly(tone(215, 0.42), [[-0.5, 0.5], [0.02, -0.52], [0.6, 0.5]]);
    pen.poly(tone(215, 0.56), [[-0.72, 0.5], [-0.34, -0.12], [0.06, 0.5]]);
    pen.facet(white, [0.02, -0.52], [0.16, -0.27], [0.06, -0.3], [0, -0.2], [-0.05, -0.31], [-0.13, -0.24]);
    pen.line(deep(look, tone(215, 0.42), 0.3), 0.022, [0.12, 0], [0.3, 0.34]);
  },
  (pen, { look, tone, white }) => {
    for (const [i, [x, w, h]] of [[-0.62, 0.32, 0.36], [-0.28, 0.3, 0.62], [0.04, 0.34, 0.46], [0.4, 0.3, 0.72]].entries()) {
      pen.box([tone(28, 0.66), white, tone(350, 0.66), tone(46, 0.76)][i], x, 0.5 - h, w, h);
      pen.poly(tone(4, 0.48), [[x - 0.05, 0.5 - h], [x + w + 0.05, 0.5 - h], [x + w / 2, 0.26 - h]]);
      for (const k of [0.3, 0.7]) pen.flat(look.ink, x + w * k - 0.035, 0.6 - h, 0.07, 0.09);
    }
  },
  (pen, { tone }) => {
    for (const [i, [x, s]] of [[-0.42, 1], [0.38, 0.92], [0, 1.24]].entries()) {
      pen.box(tone(26, 0.36), x - 0.045, 0.2, 0.09, 0.32);
      for (const k of [0, 1, 2]) pen.poly(i === 2 ? tone(140, 0.46) : tone(150, 0.38), [[x - 0.3 * s + k * 0.06, 0.32 - k * 0.24 * s], [x + 0.3 * s - k * 0.06, 0.32 - k * 0.24 * s], [x, -0.1 - k * 0.24 * s]]);
    }
  },
  (pen, { look, tone, white, gold }) => {
    pen.blob(tone(130, 0.5), [[-0.66, 0.54], [-0.5, 0.26], [0, 0.18], [0.5, 0.28], [0.66, 0.54]]);
    pen.poly(white, [[-0.16, 0.28], [0.16, 0.28], [0.1, -0.42], [-0.1, -0.42]]);
    for (const y of [-0.26, 0.02]) pen.facet(tone(4, 0.5), [-0.125, y], [0.125, y], [0.14, y + 0.13], [-0.14, y + 0.13]);
    pen.box(gold, -0.09, -0.58, 0.18, 0.16);
    pen.poly(tone(4, 0.5), [[-0.15, -0.57], [0.15, -0.57], [0, -0.74]]);
    pen.box(look.ink, -0.05, 0.14, 0.1, 0.14, [0.05, 0.05, 0, 0]);
  },
  (pen, { tone, look }) => {
    pen.blob(tone(40, 0.72), [[-0.7, 0.54], [-0.4, 0.2], [0, 0.32], [0.36, 0.1], [0.7, 0.54]]);
    pen.at(-0.02, 0.32, 0.78, (p) => beastWalk(p, coatOf(look, 'camel'), BUILDS.camel, 0.6, 'smile', () => p.flat(tone(4, 0.5), -0.14, -1, 0.28, 0.6)));
  },
];

const R = 1.5;

/** The sun works the lights */
function sunAtWork(pen: Pen, { look, wood, gold, tone }: House, turn: number) {
  const { ink } = look;
  const sun = tone(46, 0.78);
  for (const s of [-1, 1]) {
    pen.line(ink, 0.066, [s * 0.09, 0.14], [s * 0.2, 0.84]);
    pen.line(wood, 0.04, [s * 0.09, 0.14], [s * 0.2, 0.84]);
  }
  for (const k of [0.3, 0.44, 0.58]) pen.line(wood, 0.04, [-0.06 - k * 0.16, k], [0.06 + k * 0.16, k]);
  pen.form(tone(28, 0.64), (c) => starTrace(c, 0, -0.1, 0.4, 12, 0.72, turn));
  pen.ball(sun, 0, -0.1, 0.27);
  for (const s of [-1, 1]) {
    pen.disc(ink, s * 0.09, -0.13, 0.026, 0.034);
    pen.disc(tone(12, 0.58), s * 0.17, -0.05, 0.045, 0.034);
  }
  pen.arc(ink, 0.024, 0, -0.08, 0.075, 0.15 * Math.PI, 0.85 * Math.PI);
  pen.at(0, -0.19, 0.25, (p) => drawHat(p, 'cap', tone(4, 0.5), true));
  for (const s of [-1, 1]) {
    pen.limb(sun, [[s * 0.24, 0], [s * 0.36, 0.03], [s * 0.4, -0.12]], [0.034, 0.03, 0.03]);
    pen.at(s * 0.42, -0.2, 1, (p) => {
      p.poly(ink, [[-0.07, 0.08], [0.07, 0.08], [0.11, -0.1], [-0.11, -0.1]]);
      p.ball(gold, 0, -0.1, 0.11, 0.035);
    }, s * 0.5);
  }
}

interface Cast {
  house: House;
  size: number;
  here: (at: number) => boolean;
  wet: (at: number) => string;
  paint: (at: number) => string;
  board: number;
  roll: readonly number[];
}

function stage(pen: Pen, { house, size, here, wet, paint, board, roll }: Cast) {
  const { look, sky, gold, wood, blue, white, tone } = house;
  const { ink } = look;
  const play = (at: number, x: number, y: number, act: Act, turn = 0, scale = 1, flip = false) => {
    if (here(at)) pen.at(x, y, 0.155 * size * scale, (p) => drop(p, house, wet(at), paint(at), act), turn, flip, 0.1);
  };
  const round = (c: Ctx) => c.arc(0, 0, R, 0, TAU);
  pen.form(sky, round);
  pen.clip(round, () => {
    // Warm light
    for (const [a, b, c] of [[[-0.1, -0.02], [-0.72, -1.4], [0.02, -1.6]], [[0.1, -0.02], [0.5, -1.6], [1.5, -0.9]]] as const) pen.facet(withAlpha(gold, 0.3), a, b, c);
    pen.at(0.98, 0.3, 1.06, (p) => BOARDS[board](p, house));

    // Up on ropes as steam
    for (const [i, x] of [-1.16, -0.82].entries()) {
      const y = [0.16, -0.26][roll[0] < 0.5 ? i : 1 - i];
      rope(pen, white, [x, -0.84], [x, y - 0.1]);
      for (const [dx, dy, r] of [[-0.13, 0.3, 0.09], [0.03, 0.36, 0.11], [0.14, 0.27, 0.075], [-0.04, 0.52, 0.06]]) pen.ball(lerpColor(sky, white, 0.75), x + dx, y + dy, r);
      play(i, x, y, { mood: i ? 'laugh' : 'open', costume: 'belt', hands: [[-0.5, -1.7], [0.55, -1.6]], feet: [[-0.5, 1.4], [0.6, 1.2]] });
    }
    pen.box(wood, -1.5, -0.93, 0.96, 0.08, 0.02);
    for (const x of [-1.16, -0.82]) pulley(pen, house, x, -0.84, 0.1);

    // Down with a scream
    const falls = [[0.78, -0.3], [1.19, -0.4], [0.7, 0.18], [1.06, 0.4]] as const;
    for (const [i, [x, y]] of falls.entries()) for (const k of [-0.08, 0.08]) if (here(2 + i)) pen.line(white, 0.022, [x + k, y - 0.36], [x + k, y - 0.52]);
    for (const [i, [x, y]] of falls.entries()) {
      if (i === 3 && here(5)) { // One was prepared
        pen.form(paint(5), (c) => {
          c.moveTo(x - 0.3, y - 0.34);
          c.quadraticCurveTo(x, y - 0.78, x + 0.3, y - 0.34);
          for (const k of [2, 1, 0]) c.quadraticCurveTo(x - 0.2 + k * 0.2, y - 0.43, x - 0.3 + k * 0.2, y - 0.34);
        });
        pen.line(ink, 0.022, [x, y - 0.4], [x + 0.13, y - 0.06]);
        play(5, x, y, { mood: 'shut', hands: [[-1.3, 0.5], [0.9, -0.5]], costume: 'bow' });
      } else play(2 + i, x, y, { mood: 'scream', hands: [[-1.3, -0.9], [1.3, -0.9]], feet: [[-0.6, 1.4], [0.6, 1.4]], costume: (['cape', 'none', 'scarf'] as const)[i] }, [0.24, -0.2, -0.3][i], 0.92);
    }

    // The cloud, and one with stage fright
    for (const x of [-0.42, 0.36]) rope(pen, white, [x, -1.6], [x, -1]);
    play(6, -0.32, -1.13, { mood: 'laugh', costume: 'crown', hands: [[-1.3, -0.7], [1.3, -0.7]] });
    play(7, 0.12, -1.17, { mood: 'smile', costume: 'ruff', hands: [[-1.2, 0.5], [1.4, -0.2]] }, 0.08);
    const cloudy = lerpColor(white, blue(0.7), 0.12);
    pen.form(cloudy, (c) => {
      for (const [x, y, r, a, b] of [[-0.46, -0.84, 0.2, 1.6, 4.4], [-0.26, -0.98, 0.19, 3.4, 5.6], [0.06, -1, 0.21, 3.7, 5.8], [0.34, -0.92, 0.19, 4.2, 6.2], [0.52, -0.8, 0.16, 5, 7.85]]) c.arc(x, y + 0.16, r, a, b);
      c.closePath();
    });
    for (const [x, y, r] of [[-0.42, -0.82, 0.13], [-0.1, -0.84, 0.16], [0.26, -0.8, 0.13]]) pen.arc(lerpColor(cloudy, blue(0.5), 0.5), 0.026, x, y + 0.16, r, 3.5, 5.7);
    play(8, 0.56, -0.86, { mood: 'fear', hands: [[-0.7, 0.75], [0.7, 0.75]], feet: null }, -0.1);

    pen.at(0, 0.12, 0.96, (p) => sunAtWork(p, house, roll[1]));

    // Waiting in the lake
    waveBoard(pen, blue(0.62), 0.72, roll[2] * 0.2, 0.34);
    play(9, -0.66, 0.76, { mood: 'sleep', costume: 'cap', feet: null });
    play(10, 0.03, 0.78, { mood: 'smile', costume: 'ring', feet: null, hands: [[-1.3, -0.7], [1.3, 0.5]] });
    play(11, 0.72, 0.76, { mood: 'smile', costume: 'snorkel', feet: null });
    waveBoard(pen, blue(0.48), 1.03, -roll[2] * 0.2, 0.34);
    play(12, -0.32, 1.13, { mood: 'laugh', costume: 'mask', feet: null, hands: [[-1.3, -0.6], [1.3, 0.4]] });
    play(13, 0.38, 1.15, { mood: 'open', costume: 'top', feet: null });
    waveBoard(pen, blue(0.36), 1.32, roll[3] * 0.2, 0.34);

    // One turns the waves
    pen.at(-1.06, 0.72, 1, (p) => {
      p.ball(wood, 0, 0, 0.17);
      for (let i = 0; i < 3; i++) p.line(deep(look, wood, 0.4), 0.03, polar(0.13, i * 1.05 + roll[3]), polar(-0.13, i * 1.05 + roll[3]));
      p.ball(gold, 0, 0, 0.045);
    });

    // Curtains between the scenes
    drape(pen, house, -0.7, -1.4, 0.8, -1);
    drape(pen, house, 0.94, -1.3, 0.66, 1);
  });
  // The golden frame with its lamps
  pen.arc(ink, 0.17, 0, 0, R + 0.03, 0, TAU);
  pen.arc(gold, 0.13, 0, 0, R + 0.03, 0, TAU);
  for (let i = 0; i < 28; i++) pen.disc(i % 2 ? white : tone(4, 0.5), ...polar(R + 0.03, (i / 28) * TAU), 0.032);
  // Round and round
  for (let i = 0; i < 4; i++) arrow(pen, i % 2 ? tone(4, 0.5) : lerpColor(blue(0.56), white, 0.1), R + 0.03, 0.36 + (i * TAU) / 4, 1.1 + (i * TAU) / 4, 0.17);
}

const [WIDE, HIGH] = [3.42, 2.86];

// scheme-mode: semantic — bg tints the painted sky, foregrounds for drops, curtains, boards and lights
export const waterCycleTheatre: PatternGenerator = {
  name: 'water-cycle-theatre',
  displayName: 'Water Cycle Theatre',
  description:
    'The drops play their own story every day: they fall with a scream, wait in the lake, are lifted on ropes as steam, one has stage fright in the cloud, and the sun works the lights.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dropSize = getParam(options, paramDefs, 'dropSize');
    const stageScenes = Math.round(getParam(options, paramDefs, 'stageScenes'));
    const dropPlayers = getParam(options, paramDefs, 'dropPlayers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.286, 84);
    const [slideX, slideY, firstBoard] = rolls(forkRand(rand), 3);
    const deck = deckOf(forkRand(rand), BOARDS.length);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.014);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];

    const tone = (hue: number, level: number) => near(look, hue, level);
    const blue = (level: number) => (single ? toned(look, look.brights[0], level) : vivid(look, 208, level, 62));
    const sky = single ? lerpColor(pale, look.brights[0], 0.14) : lerpColor(blue(0.86), pale, 0.35);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const velvet = tone(355, 0.46);
    const house: House = {
      look, tone, blue, sky, white, velvet, gold: tone(44, 0.72), wood: tone(28, 0.5),
      wet: [blue(0.6), blue(0.7), blue(0.52), single ? toned(look, look.brights[0], 0.8) : lerpColor(blue(0.66), tone(180, 0.66), 0.45)],
      cloths: clothsOf(look, blue(0.6)),
    };

    // A heavy curtain hangs behind everything
    const back = night ? blue(0.17) : blue(0.27);
    const fold = night ? blue(0.23) : blue(0.33);
    pen.flat(back, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [f0, f1] = span(halfX, offX, WIDE / 12, 0);
    for (let i = f0; i <= f1; i++) pen.flat(fold, offX + (i * WIDE) / 12, -halfY - 0.1, WIDE / 26, halfY * 2 + 0.2);

    const [r0, r1] = [Math.floor((-halfY - offY) / HIGH) - 1, Math.ceil((halfY - offY) / HIGH) + 1];
    for (let row = r0; row <= r1; row++) {
      const start = offX + wrap(row, 2) * WIDE * 0.5;
      const [c0, c1] = span(halfX, start, WIDE);
      for (let col = c0; col <= c1; col++) {
        const [x, y] = [start + col * WIDE, offY + row * HIGH];
        const roll = rolls(placeAt(row, col), 26);
        const serial = col + row * 2 + Math.floor(firstBoard * BOARDS.length);
        const cast: Cast = {
          house, size: dropSize, roll,
          here: (at) => roll[4 + at] < dropPlayers,
          wet: (at) => house.wet[wrap(at * 3 + serial, house.wet.length)],
          paint: (at) => distinct(house.wet[wrap(at * 3 + serial, house.wet.length)], [house.cloths[wrap(at * 2 + serial, house.cloths.length)], tone(4, 0.5), pale], 90),
          board: deck[wrap(serial, BOARDS.length)] % stageScenes,
        };
        // The audience between the stages, with opera glasses
        for (const [k, ay] of [-0.9, 0.9].entries()) if (cast.here(16 + k)) pen.at(x + WIDE / 2, y + ay, 0.17 * dropSize, (p) => drop(p, house, cast.wet(k), cast.paint(k), {
          mood: k ? 'laugh' : 'smile', hands: k ? [[-0.5, 0.95], [0.5, 0.95]] : [[-1.3, 0.6], [0.52, 0.02]], costume: k ? 'bow' : 'none',
          held: k ? undefined : (h) => {
            for (const dx of [-0.84, -0.2]) h.ball(ink, dx, 0, 0.29);
            for (const dx of [-0.84, -0.2]) h.disc(house.gold, dx, 0, 0.17);
          },
        }), 0, false, 0.1);
        if (Math.abs(x) < halfX + R + 0.2 && Math.abs(y) < halfY + R + 0.2) pen.at(x, y, 1, (p) => stage(p, cast));
      }
    }
    ctx.restore();
  },
};
