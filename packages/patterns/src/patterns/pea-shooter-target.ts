import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peaSize', label: 'Pea Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flights', label: 'Flights', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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

// ── Animals ─────────

interface Tones {
  ground: string;
  lane: string;
  dot: string;
  pea: string;
  peas: readonly string[];
  pod: string;
  leaf: string;
  wood: string;
  gold: string;
  line: string;
  red: string;
  cloths: readonly string[];
}

type Mood = 'smile' | 'joy' | 'oh' | 'calm' | 'cross' | 'shy';

/** A small face with a half width of one */
function face(pen: Pen, on: string, mood: Mood) {
  const { look } = pen;
  const color = distinct(on, [look.ink, look.pale], 105);
  for (const s of [-1, 1]) {
    const x = s * 0.44;
    if (mood === 'joy') pen.arc(color, 0.13, x, 0, 0.18, Math.PI, TAU);
    else if (mood === 'calm') pen.arc(color, 0.13, x, -0.08, 0.18, 0, Math.PI);
    else {
      pen.disc(color, x, -0.02, 0.14, mood === 'oh' ? 0.2 : 0.17);
      if (mood === 'cross') pen.line(color, 0.12, [s * 0.7, -0.4], [s * 0.24, -0.24]);
    }
  }
  if (mood === 'oh') pen.disc(color, 0, 0.42, 0.15, 0.2);
  else if (mood === 'cross') pen.arc(color, 0.12, 0, 0.6, 0.2, Math.PI * 1.15, Math.PI * 1.85);
  else if (mood === 'joy') pen.form(color, (c) => {
    c.arc(0, 0.26, 0.28, 0, Math.PI);
    c.closePath();
  }, 0);
  else pen.arc(color, 0.12, 0, 0.2, mood === 'shy' ? 0.13 : 0.24, 0.3, Math.PI - 0.3);
  const cheek = lerpColor(near(look, 350, 0.62), on, 0.35);
  for (const s of [-1, 1]) pen.disc(cheek, s * 0.84, 0.28, 0.18, 0.12);
}

/** A pea with a radius of one */
function pea(pen: Pen, color: string, mood: Mood) {
  pen.ball(color, 0, 0, 1);
  pen.disc(light(pen.look, color, 0.4), -0.4, -0.56, 0.24, 0.13);
  pen.at(0.08, 0.06, 0.62, (p) => face(p, color, mood));
}

/** An open pod with its peas, one long to each side, it opens to the top */
function pod(pen: Pen, tones: Tones, moods: readonly Mood[], taken: number) {
  const { pod: green } = tones;
  pen.limb(deep(pen.look, green, 0.2), [[-0.98, 0], [-1.2, -0.08], [-1.3, -0.24]], [0.07, 0.05, 0.04]);
  pen.blob(deep(pen.look, green, 0.34), [[-1.02, 0], [-0.6, -0.27], [0, -0.33], [0.6, -0.27], [1.08, -0.06], [0.6, 0.2], [0, 0.26], [-0.6, 0.2]]);
  moods.forEach((mood, i) => {
    const x = -0.62 + i * 0.41;
    if (i === taken) return;
    pen.at(x, -0.12, 0.2, (p) => pea(p, tones.peas[i % tones.peas.length], mood));
  });
  pen.form(green, (c) => {
    c.moveTo(-1.02, 0);
    c.bezierCurveTo(-0.6, 0.02, 0.6, 0.02, 1.1, -0.08);
    c.bezierCurveTo(0.8, 0.3, 0.3, 0.42, 0, 0.42);
    c.bezierCurveTo(-0.4, 0.42, -0.8, 0.26, -1.02, 0);
  });
  pen.curve(deep(pen.look, green, 0.24), 0.035, [[-0.7, 0.13], [0, 0.25], [0.74, 0.1]]);
  for (const s of [-1, 1]) pen.poly(tones.leaf, [[-1, 0], [-1.06 + s * 0.12, -0.2], [-0.86, -0.13]], 0.012);
}

// ── Vegetables stand on y = 0 and are about one high. ─────────

type Kind = 'carrot' | 'tomato' | 'eggplant' | 'onion' | 'pepper' | 'radish' | 'broccoli' | 'mushroom' | 'corn' | 'bean' | 'pumpkin' | 'leek';
const KINDS: readonly Kind[] = ['carrot', 'eggplant', 'onion', 'pepper', 'broccoli', 'mushroom', 'corn', 'radish', 'pumpkin', 'leek'];
type Arms = 'down' | 'up' | 'wave' | 'hold';

function vegetable(pen: Pen, tones: Tones, kind: Kind, mood: Mood, arms: Arms) {
  const { look } = pen;
  const { leaf } = tones;
  const legs = (color: string, wide = 0.12) => {
    for (const s of [-1, 1]) {
      pen.limb(color, [[s * wide, -0.24], [s * wide, -0.03]], [0.036, 0.034]);
      pen.box(tones.cloths[Math.max(0, KINDS.indexOf(kind)) % tones.cloths.length], s * wide - 0.075 + s * 0.02, -0.075, 0.15, 0.08, [0.05, 0.05, 0.01, 0.01]);
    }
  };
  const hands = (color: string, x: number, y: number) => {
    for (const s of [-1, 1]) {
      const up = arms === 'up' || (arms === 'wave' && s > 0);
      pen.limb(color, up ? [[s * x, y], [s * (x + 0.15), y - 0.03], [s * (x + 0.17), y - 0.26]] : arms === 'hold' ? [[s * x, y], [s * (x + 0.08), y + 0.12], [s * 0.1, y + 0.14]] : [[s * x, y], [s * (x + 0.11), y + 0.09], [s * (x + 0.06), y + 0.24]], [0.034, 0.032, 0.044]);
    }
  };
  const leaves = (y: number, spread: number, tall: number) => {
    for (const s of [-0.9, -0.45, 0.45, 0.9, 0]) pen.limb(leaf, [[0, y], [s * spread * 0.6, y - tall * 0.6], [s * spread, y - tall * (1 - Math.abs(s) * 0.3)]], [0.03, 0.055, 0.02]);
  };
  const at = (y: number, size: number, on: string) => pen.at(0, y, size, (p) => face(p, on, mood));
  if (kind === 'carrot') {
    const c = near(look, 26, 0.58);
    legs(c, 0.07);
    leaves(-0.86, 0.24, 0.36);
    pen.blob(c, [[0, -0.92], [0.22, -0.84], [0.22, -0.62], [0.12, -0.3], [0, -0.16], [-0.12, -0.3], [-0.22, -0.62], [-0.22, -0.84]]);
    for (const [x, y] of [[0.12, -0.44], [-0.13, -0.36], [0.04, -0.27]]) pen.line(deep(look, c, 0.24), 0.022, [x - 0.05, y], [x + 0.04, y]);
    hands(c, 0.18, -0.52);
    at(-0.66, 0.15, c);
  } else if (kind === 'tomato') {
    legs(leaf);
    pen.ball(tones.red, 0, -0.52, 0.42, 0.37);
    for (let i = 0; i < 5; i++) pen.limb(leaf, [[0, -0.87], polar(0.24, i * (TAU / 5) + 0.3, 0, -0.82)], [0.05, 0.02]);
    pen.limb(leaf, [[0, -0.86], [0.03, -1]], [0.035, 0.03]);
    hands(leaf, 0.38, -0.46);
    at(-0.5, 0.2, tones.red);
  } else if (kind === 'eggplant') {
    const c = near(look, 285, 0.32);
    legs(c);
    pen.blob(c, [[0, -1.0], [0.17, -0.88], [0.24, -0.62], [0.33, -0.36], [0.2, -0.14], [0, -0.1], [-0.2, -0.14], [-0.33, -0.36], [-0.24, -0.62], [-0.17, -0.88]]);
    pen.poly(leaf, [[-0.2, -0.76], [-0.17, -1.0], [0, -1.06], [0.17, -1.0], [0.2, -0.76], [0.08, -0.88], [0, -0.74], [-0.08, -0.88]]);
    pen.limb(leaf, [[0, -1.02], [0.06, -1.18]], [0.045, 0.04]);
    hands(c, 0.24, -0.48);
    at(-0.5, 0.16, c);
  } else if (kind === 'onion') {
    const c = lerpColor(near(look, 330, 0.6), look.pale, 0.24);
    legs(c);
    pen.blob(c, [[0, -1.08], [0.06, -0.9], [0.3, -0.72], [0.4, -0.46], [0.24, -0.18], [0, -0.12], [-0.24, -0.18], [-0.4, -0.46], [-0.3, -0.72], [-0.06, -0.9]]);
    for (const s of [-1, 1]) pen.curve(deep(look, c, 0.24), 0.024, [[s * 0.05, -0.86], [s * 0.34, -0.5], [s * 0.1, -0.16]]);
    hands(c, 0.36, -0.44);
    at(-0.48, 0.17, c);
  } else if (kind === 'pepper') {
    const c = near(look, 52, 0.74);
    legs(c);
    pen.blob(c, [[-0.02, -0.84], [0.2, -0.92], [0.37, -0.76], [0.34, -0.42], [0.22, -0.14], [0.08, -0.18], [-0.1, -0.12], [-0.26, -0.2], [-0.35, -0.46], [-0.37, -0.76], [-0.2, -0.92]]);
    pen.limb(leaf, [[0, -0.84], [0, -0.98], [0.09, -1.06]], [0.07, 0.045, 0.04]);
    hands(c, 0.33, -0.5);
    at(-0.52, 0.18, c);
  } else if (kind === 'radish') {
    const c = near(look, 345, 0.54);
    legs(c);
    leaves(-0.76, 0.3, 0.38);
    pen.blob(c, [[0, -0.84], [0.3, -0.72], [0.36, -0.46], [0.16, -0.2], [0, -0.08], [-0.16, -0.2], [-0.36, -0.46], [-0.3, -0.72]]);
    pen.blob(look.pale, [[0.19, -0.23], [0, -0.06], [-0.19, -0.23], [0, -0.27]], 0);
    hands(c, 0.33, -0.46);
    at(-0.52, 0.17, c);
  } else if (kind === 'broccoli') {
    const stem = light(look, leaf, 0.44);
    legs(stem);
    pen.limb(stem, [[0, -0.66], [0, -0.22]], [0.2, 0.17]);
    for (const [x, y, r] of [[-0.3, -0.72, 0.19], [0.3, -0.72, 0.19], [-0.16, -0.9, 0.2], [0.16, -0.9, 0.2], [0, -0.74, 0.21]]) pen.ball(leaf, x, y, r);
    hands(stem, 0.17, -0.42);
    at(-0.4, 0.14, stem);
  } else if (kind === 'mushroom') {
    const stem = lerpColor(near(look, 40, 0.86), look.pale, 0.5);
    const top = near(look, 18, 0.48);
    legs(stem);
    pen.limb(stem, [[0, -0.6], [0, -0.26]], [0.19, 0.21]);
    pen.form(top, (c) => {
      c.arc(0, -0.62, 0.44, Math.PI, TAU);
      c.quadraticCurveTo(0, -0.46, -0.44, -0.62);
    });
    for (const [x, y, r] of [[-0.22, -0.76, 0.07], [0.04, -0.9, 0.08], [0.25, -0.74, 0.065]]) pen.disc(light(look, top, 0.6), x, y, r);
    hands(stem, 0.18, -0.4);
    at(-0.38, 0.15, stem);
  } else if (kind === 'corn') {
    const c = near(look, 50, 0.8);
    legs(leaf);
    const cob = (g: Ctx) => g.ellipse(0, -0.64, 0.23, 0.46, 0, 0, TAU);
    pen.form(c, cob);
    pen.clip(cob, () => {
      for (let i = 0; i < 4; i++) for (const x of [-0.16, 0, 0.16]) pen.disc(deep(look, c, 0.18), x + (i % 2) * 0.08, -1.04 + i * 0.09, 0.028);
    });
    for (const s of [-1, 1]) pen.blob(leaf, [[0, -0.12], [s * 0.26, -0.22], [s * 0.34, -0.62], [s * 0.17, -0.42]]);
    hands(leaf, 0.26, -0.42);
    at(-0.62, 0.14, c);
  } else if (kind === 'pumpkin') {
    const c = near(look, 30, 0.6);
    legs(c, 0.16);
    for (const x of [-0.32, 0.32, -0.16, 0.16, 0]) pen.ball(c, x, -0.46, 0.22, 0.34);
    pen.limb(leaf, [[0, -0.78], [0.02, -0.92], [0.1, -0.96]], [0.055, 0.045, 0.045]);
    hands(c, 0.5, -0.46);
    at(-0.46, 0.2, c);
  } else if (kind === 'leek') {
    const c = lerpColor(look.pale, leaf, 0.14);
    legs(c, 0.08);
    for (const s of [-1, 1, 0]) pen.limb(leaf, [[0, -0.72], [s * 0.08, -1.0], [s * 0.26, -1.24 + Math.abs(s) * 0.08]], [0.12, 0.09, 0.03]);
    pen.limb(c, [[0, -0.76], [0, -0.26]], [0.15, 0.16]);
    pen.flat(lerpColor(c, leaf, 0.5), -0.15, -0.8, 0.3, 0.1);
    hands(c, 0.14, -0.44);
    at(-0.5, 0.13, c);
  } else {
    // The bean is tall, bent and a judge
    const c = lerpColor(leaf, tones.gold, 0.3);
    legs(c, 0.08);
    pen.limb(c, [[0.05, -0.22], [-0.08, -0.6], [0.0, -0.96], [0.12, -1.16]], [0.13, 0.17, 0.17, 0.1]);
    pen.poly(tones.line, [[-0.03, -0.38], [-0.2, -0.46], [-0.2, -0.3]]);
    pen.poly(tones.line, [[-0.03, -0.38], [0.13, -0.46], [0.13, -0.3]]);
    hands(c, 0.12, -0.52);
    pen.at(-0.02, -0.82, 0.14, (p) => {
      face(p, c, mood);
      for (const s of [-1, 1]) p.arc(tones.line, 0.09, s * 0.44, -0.02, 0.34, 0, TAU);
    });
    pen.box(tones.line, -0.18, -1.12, 0.36, 0.05, 0.02);
    pen.form(tones.line, (g) => {
      g.arc(0.0, -1.1, 0.15, Math.PI, TAU);
      g.closePath();
    });
  }
}

function rings(pen: Pen, a: string, b: string, count = 4) {
  for (let i = 0; i < count; i++) pen.ball(i % 2 ? b : a, 0, 0, 1 - i / count, undefined, 0, i ? 0 : undefined);
}

function umbrella(pen: Pen, a: string, b: string, stick: string) {
  pen.line(stick, 0.05, [0, -0.2], [0, 1.1]);
  const dome = (c: Ctx) => {
    c.arc(0, 0, 0.9, Math.PI, TAU);
    for (let i = 2; i >= -3; i--) c.arc(i * 0.3 + 0.15, 0, 0.15, 0, Math.PI, true);
    c.closePath();
  };
  pen.form(a, dome);
  pen.clip(dome, () => {
    for (const s of [-1, 1]) pen.form(b, (c) => {
      c.moveTo(0, -0.9);
      c.quadraticCurveTo(s * 0.6, -0.8, s * 0.6, 0.2);
      c.lineTo(s * 0.3, 0.2);
      c.quadraticCurveTo(s * 0.3, -0.7, 0, -0.9);
    }, 0);
  });
  pen.limb(stick, [[0, -0.88], [0, -1.02]], [0.035, 0.03]);
}

// ── A flight: a row of dots along an arc and a pea on it ─────────

const arch = (from: Dot, to: Dot, high: number, t: number): Dot => {
  const [x, y] = between(from, to, t);
  return [x, y - high * 4 * t * (1 - t)];
};

interface Shot {
  from: Dot;
  to: Dot;
  high: number;
  /** Where on the arc the pea is */
  t: number;
  color: string;
  mood: Mood;
  size: number;
}

function drawTrail(pen: Pen, color: string, { from, to, high, t }: Shot) {
  // The first bit stays free, there all arcs still run together
  let last: Dot = arch(from, to, high, 0.1);
  for (let i = 1; i <= 90; i++) {
    const s = mix(0.1, t, i / 90);
    const spot = arch(from, to, high, s);
    if (Math.hypot(spot[0] - last[0], spot[1] - last[1]) < 0.125) continue;
    last = spot;
    if (t - s < 0.05) break;
    pen.disc(color, ...spot, 0.021 + 0.017 * (s / t));
  }
}

const drawPea = (pen: Pen, { from, to, high, t, color, mood, size }: Shot) => pen.at(...arch(from, to, high, t), size, (p) => pea(p, color, mood), (t - 0.4) * 0.7);

const WIDE = 3.8;
const DOWN = 2.36;

// scheme-mode: semantic — bg is the meadow of the range, foregrounds the targets and cloths, vegetables keep their colours
export const peaShooterTarget: PatternGenerator = {
  name: 'pea-shooter-target',
  displayName: 'Pea Shooter Target',
  description:
    'Peas have opened a shooting range and are the shots themselves: they fly from open pods in dotted arcs to rings, pots and nets, one stays in the soup, one has a parachute, the tomato holds an umbrella and a bean is the judge.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peaSize = getParam(options, paramDefs, 'peaSize');
    const flights = getParam(options, paramDefs, 'flights');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 92);
    const [slideX, slideY, first, side] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const peaAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.36, 0.56, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const pool = (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, (night ? 0.62 : 0.54) + [0, 0.12, -0.09][i % 3]));
    const ground = night ? lerpColor(near(look, 200, 0.22), bg, 0.3) : lerpColor(near(look, 44, 0.88), bg, 0.5);
    const green = near(look, 100, night ? 0.66 : 0.62);
    const tones: Tones = {
      ground,
      lane: lerpColor(ground, near(look, 130, night ? 0.42 : 0.62), night ? 0.42 : 0.34),
      dot: lerpColor(ground, night ? pale : ink, night ? 0.6 : 0.5),
      pea: green,
      peas: [green, light(look, green, 0.22), lerpColor(green, near(look, 56, 0.76), 0.4)],
      pod: near(look, 128, night ? 0.5 : 0.44),
      leaf: near(look, 130, night ? 0.5 : 0.42),
      wood: near(look, 30, night ? 0.52 : 0.48),
      gold: near(look, 46, 0.78),
      line: night ? deep(look, ground, 0.72) : ink,
      red: near(look, 6, 0.5),
      cloths: pool,
    };
    const base = new Pen(ctx, look, unit, 0.016);
    base.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * DOWN * 0.8 + 0.8;
    const [r0, r1] = [Math.floor((-halfY - offY - 0.4) / DOWN), Math.ceil((halfY - offY + 2) / DOWN)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const flip = wrap(row, 2) === (side < 0.5 ? 0 : 1);
      // The lane they stand on, with an edge of grass
      base.form(tones.lane, (c) => {
        c.moveTo(-halfX - 0.6, y + 0.3);
        const from = Math.floor((-halfX - offX) / 0.5) - 1;
        c.lineTo(from * 0.5 + offX, y - 0.14);
        for (let i = from; i * 0.5 + offX < halfX + 0.6; i++) c.quadraticCurveTo((i + 0.5) * 0.5 + offX, y - 0.3, (i + 1) * 0.5 + offX, y - 0.14);
        c.lineTo(halfX + 1.2, y + 0.3);
        c.closePath();
      }, 0);
      base.at(0, y, 1, (pen) => {
        const slide = (flip ? -offX : offX) + wrap(row, 3) * WIDE * 0.36;
        const [from, to] = [Math.floor((-halfX - slide) / WIDE) - 1, Math.ceil((halfX - slide) / WIDE) + 1];
        const plots = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => {
          const col = from + i;
          const [a, b, c, d, e, f] = rolls(placeAt(row, col), 6);
          return { col, x: slide + col * WIDE, scene: wrap(col * 3 + row * 4 + Math.floor(first * 7), 7), a, b, c, d, e, f };
        });
        const size = 0.155 * peaSize;
        const shotsOf = ({ col, x, scene, a, b, c }: (typeof plots)[number]): Shot[] => {
          const aims: readonly Dot[] = [[2.5, -1.02], [2.5, -0.62], [2.52, -0.56], [2.5, -0.72], [2.5, -1.0], [2.5, -0.44], [2.5, -0.98]];
          const [ax, ay] = aims[scene];
          return Array.from({ length: 4 }, (_, i): Shot => {
            const [r, m, n] = rolls(peaAt(row, col, i), 3);
            const high = [0.82, 1.1, 0.52, 1.38][i] + (r - 0.5) * 0.08;
            return {
              from: [x + 0.62, -0.62],
              to: [x + ax - (i === 3 ? 0 : 0.1), ay + [0.05, -0.1, 0.12, -0.05][i]],
              high,
              t: [0.52 + a * 0.12, 0.72 + b * 0.1, 0.42 + c * 0.16, 0.36 + a * 0.12][i],
              color: tones.peas[Math.floor(n * 3)],
              mood: pick(['joy', 'oh', 'smile', 'calm', 'cross', 'joy', 'shy'] as const, m),
              size: size * [1.06, 1, 0.94, 0.9][i],
            };
          }).filter((_, i) => i === 0 || (i + 0.5) / 4 < flights);
        };
        for (const plot of plots) for (const shot of shotsOf(plot)) drawTrail(pen, tones.dot, shot);
        for (const plot of plots) {
          const { col, x, scene, a, b, c, d, e, f } = plot;
          const [colorA, colorB] = [pool[wrap(col + row * 2, pool.length)], pool[wrap(col + row * 2 + 1, pool.length)]];
          const kindOf = (k: number) => KINDS[wrap(col * 3 + row * 7 + k * 4 + Math.floor(first * 10), KINDS.length)];
          // The pod on its stand, and the one who minds it
          for (const s of [-1, 1]) pen.limb(tones.wood, [[x + 0.24, -0.4], [x + 0.24 + s * 0.26, -0.02]], [0.035, 0.035]);
          pen.at(x + 0.24, -0.5, 0.56, (p) => pod(p, tones, ['joy', 'smile', 'oh', 'smile'], 3), -0.2 - a * 0.12);
          if (b < crew) pen.at(x - 0.52, 0, 0.82, (p) => {
            vegetable(p, tones, kindOf(0), c < 0.5 ? 'cross' : 'smile', 'wave');
            // A flag for "go"
            p.line(tones.wood, 0.03, [0.5, -0.5], [0.56, -1.1]);
            p.poly(colorA, [[0.55, -1.12], [0.9, -1.02], [0.54, -0.86]]);
          });
          const tx = x + 2.5;
          const board = (yy: number, r: number) => {
            for (const s of [-1, 1]) pen.limb(tones.wood, [[tx + s * 0.08, yy], [tx + s * 0.36, -0.02]], [0.04, 0.04]);
            pen.at(tx, yy, r, (p) => {
              rings(p, colorA, pale);
              // One sits in the middle and is proud
              p.at(0.02, 0, 0.27 * peaSize, (q) => pea(q, tones.peas[1], 'joy'));
              p.at(-0.5, 0.42, 0.24 * peaSize, (q) => pea(q, tones.peas[2], 'shy'));
            });
          };
          if (scene === 0) board(-1.0, 0.6);
          else if (scene === 1) {
            // Soup. Here one stays.
            pen.box(tones.wood, tx - 0.62, -0.34, 1.24, 0.08, 0.02);
            for (const s of [-1, 1]) pen.limb(tones.wood, [[tx + s * 0.5, -0.28], [tx + s * 0.5, -0.02]], [0.04, 0.04]);
            for (const s of [-0.24, 0.06, 0.3]) pen.curve(tones.dot, 0.035, [[tx + s, -1.0], [tx + s + 0.1, -1.14], [tx + s, -1.28]]);
            pen.ball(deep(look, colorA, 0.3), tx, -0.74, 0.54, 0.14);
            pen.disc(near(look, 34, 0.68), tx, -0.73, 0.46, 0.1);
            pen.at(tx - 0.1, -0.83, 0.19 * peaSize, (p) => {
              pea(p, tones.peas[0], 'calm');
              p.form(pale, (g) => {
                g.moveTo(-0.72, -0.62);
                g.quadraticCurveTo(0, -1.5, 0.72, -0.62);
                g.quadraticCurveTo(0, -0.86, -0.72, -0.62);
              });
            });
            pen.form(colorA, (g) => {
              g.moveTo(tx - 0.54, -0.74);
              g.bezierCurveTo(tx - 0.5, -0.2, tx + 0.5, -0.2, tx + 0.54, -0.74);
              g.bezierCurveTo(tx + 0.4, -0.58, tx - 0.4, -0.58, tx - 0.54, -0.74);
            });
            for (const s of [-0.24, 0, 0.24]) pen.disc(colorB, tx + s, -0.48, 0.055);
          } else if (scene === 2) {
            // The tomato is the target and does not like it
            pen.at(tx, 0, 1.06, (p) => {
              vegetable(p, tones, 'tomato', 'cross', 'hold');
              for (const [r, color] of [[0.13, pale], [0.08, tones.red]] as const) p.disc(color, 0.27, -0.3, r);
            });
            pen.at(tx - 0.28, -1.0, 0.68, (p) => umbrella(p, colorA === tones.red ? colorB : colorA, pale, tones.wood), -0.5);
            pen.at(tx - 0.94, -1.16, 0.135 * peaSize, (p) => pea(p, tones.peas[2], 'oh'), -0.6);
          } else if (scene === 3) {
            // A stack of pots, and one that shakes
            for (const [px, py, k] of [[-0.3, -0.02, 0], [0.3, -0.02, 1], [0, -0.46, 2], [0, -0.9, 3]]) pen.at(tx + px, py, 1, (p) => {
              const color = [colorA, near(look, 20, 0.56), colorB, near(look, 20, 0.62)][k];
              p.poly(color, [[-0.23, -0.36], [0.23, -0.36], [0.17, 0], [-0.17, 0]]);
              p.box(color, -0.27, -0.46, 0.54, 0.13, 0.03);
              if (k === 2) p.at(0, -0.16, 0.12, (q) => face(q, color, 'oh'));
            }, k === 3 ? 0.16 : 0);
            pen.at(tx + 0.06, -1.42, 0.16 * peaSize, (p) => pea(p, tones.peas[0], 'joy'));
          } else if (scene === 4) {
            // A net on a pole, held by one who has no choice
            pen.at(tx + 0.1, 0, 0.8, (p) => vegetable(p, tones, kindOf(1), 'oh', 'hold'));
            pen.line(tones.wood, 0.05, [tx + 0.1, -0.3], [tx - 0.1, -0.86]);
            pen.at(tx - 0.12, -1.02, 1, (p) => {
              const bag = (g: Ctx) => {
                g.moveTo(-0.4, -0.12);
                g.bezierCurveTo(-0.3, 0.5, 0.5, 0.44, 0.4, -0.12);
                g.closePath();
              };
              p.form(lerpColor(ground, pale, 0.5), bag);
              p.clip(bag, () => {
                for (let i = -5; i < 6; i++) for (const s of [-1, 1]) p.line(tones.dot, 0.018, [i * 0.13, -0.2], [i * 0.13 + s * 0.6, 0.5]);
                for (const [px, py] of [[-0.12, 0.14], [0.14, 0.12]]) p.at(px, py, 0.13 * peaSize, (q) => pea(q, tones.peas[1], 'smile'));
              });
              p.stroke(colorA, 0.06, (g) => g.ellipse(0, -0.12, 0.4, 0.1, 0, 0, TAU));
            }, -0.24);
          } else if (scene === 5) {
            // A bed as a target. This was a good choice.
            pen.box(tones.wood, tx - 0.62, -0.8, 0.1, 0.8, 0.03);
            pen.box(tones.wood, tx + 0.54, -0.54, 0.1, 0.54, 0.03);
            pen.box(pale, tx - 0.54, -0.42, 1.1, 0.22, 0.05);
            pen.at(tx - 0.3, -0.52, 0.17 * peaSize, (p) => pea(p, tones.peas[2], 'calm'), -0.3);
            pen.form(colorA, (g) => {
              g.moveTo(tx - 0.14, -0.46);
              g.quadraticCurveTo(tx + 0.2, -0.62, tx + 0.56, -0.44);
              g.lineTo(tx + 0.56, -0.14);
              g.lineTo(tx - 0.14, -0.14);
              g.closePath();
            });
            for (const [px, py] of [[0, -0.36], [0.2, -0.26], [0.2, -0.46], [0.4, -0.36]]) pen.disc(pale, tx + px, py, 0.045);
            pen.at(tx + 0.1, -1.16, 0.4, (p) => rings(p, colorB, pale));
          } else {
            board(-0.98, 0.52);
            // The bean judges and has seen it exactly
          }
          // The judge, the public and the one with the parachute
          if (c < crew) pen.at(x + 1.5, 0, 0.72, (p) => {
            if (scene % 2 === 0) {
              vegetable(p, tones, 'bean', 'cross', 'wave');
              p.at(0.42, -1.02, 0.22, (q) => rings(q, tones.gold, pale, 3));
              p.line(tones.wood, 0.04, [0.31, -0.7], [0.4, -0.84]);
            } else vegetable(p, tones, kindOf(2), d < 0.5 ? 'joy' : 'smile', d < 0.6 ? 'up' : 'down');
          });
          if (scene % 3 !== 2 && e > 0.35) pen.at(x + 1.02, -0.02, 0.15 * peaSize, (p) => {
            // Has missed and walks home
            for (const s of [-1, 1]) p.limb(tones.pod, [[s * 0.34, 0.6], [s * 0.4, 1.1]], [0.1, 0.12]);
            p.at(0, 0, 0.95, (q) => pea(q, tones.peas[0], 'shy'));
          });
          if (f < 0.5) pen.at(x + 3.24, -1.62, 0.15 * peaSize, (p) => {
            for (const s of [-1, 1]) p.line(tones.line, 0.1, [s * 0.5, -0.7], [s * 1.7, -2.1]);
            p.line(tones.line, 0.1, [0, -0.9], [0, -2.1]);
            p.form(colorB, (g) => {
              g.moveTo(-1.8, -2.06);
              g.bezierCurveTo(-1.7, -4, 1.7, -4, 1.8, -2.06);
              g.quadraticCurveTo(1.2, -2.5, 0.6, -2.06);
              g.quadraticCurveTo(0, -2.5, -0.6, -2.06);
              g.quadraticCurveTo(-1.2, -2.5, -1.8, -2.06);
            });
            pea(p, tones.peas[2], 'joy');
          }, 0.1);
        }
        for (const plot of plots) for (const shot of shotsOf(plot)) drawPea(pen, shot);
      }, 0, flip);
    }
    ctx.restore();
  },
};
