import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'circleSize', label: 'Circle Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rhythm', label: 'Rhythm (slow to fast)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (i: number, n: number) => ((i % n) + n) % n;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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

// ── People, one unit tall, their feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Trousers, or a skirt whose hem swings */
  skirt: boolean;
  /** Which hair, 0 to 6; 6 is a beard */
  style: number;
  /** Stripes, dots or a plain top */
  cloth?: number;
  /** A child has a larger head */
  child?: boolean;
}

/** Clothes from twelve random numbers; they stand out from the skin and from what lies behind. */
function wearOf(look: Look, own: readonly number[], behind: string): Wear {
  const { brights, pale, ink } = look;
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.35;
  const shown = brights.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), pick(pool, own[2] * 0.5), pale, ink], 85);
  const low = distinct(top, [pick(pool, own[3]), pick(pool, own[4]), clear(ink) ? lerpColor(ink, pale, 0.14) : pale, pale, ink], 85);
  return {
    skin,
    hair: pick(look.hairs, own[5]),
    top,
    low,
    trim: distinct(top, [pick(brights, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(brights, own[7]), pale], 60),
    skirt: own[8] < 0.32,
    style: Math.floor(own[9] * 6.4),
    cloth: Math.floor(own[10] * 5),
    child: own[11] < 0.3,
  };
}

interface Stance {
  hip: Dot;
  neck: Dot;
  /** Knee and ankle: the leg behind, then the leg in front */
  legs: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Elbow and hand: the arm behind, then the arm in front */
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Where the face looks: -1 left, 1 right, 0 to us */
  face: number;
}

type Mood = 'smile' | 'open' | 'closed' | 'sour';

/** Head with its centre at the origin, 0.15 tall */
function drawHead(pen: Pen, { skin, hair, style }: Pick<Wear, 'skin' | 'hair' | 'style'>, face: number, mood: Mood = 'smile') {
  const { look, pixel } = pen;
  if (style === 2 || style === 5) {
    const drop = style === 2 ? 0.17 : 0.1;
    for (const side of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(side * 0.03, -0.06);
      c.lineTo(side * 0.074, -0.03);
      c.bezierCurveTo(side * 0.105, drop * 0.5, side * 0.075, drop * 0.8, side * 0.1, drop);
      c.quadraticCurveTo(side * 0.05, drop * 1.12, side * 0.034, drop * 0.72);
      c.closePath();
    });
  }
  if (style === 3) pen.ball(hair, -face * 0.045, -0.1, 0.038);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.066, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.07, 0.026);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 6) pen.form(hair, (c) => {
    c.moveTo(-0.066, 0);
    c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0);
    c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0);
  });
  else pen.form(hair, (c) => {
    c.moveTo(-0.07, 0.012 + face * 0.014);
    c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
    c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
    c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
  });
  if (pixel < 60) return;
  const fx = face * 0.02;
  const line = look.ink;
  for (const side of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.0075, fx + side * 0.025, 0.002, 0.011, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(line, fx + side * 0.024, 0.005, 0.0085, 0.0105);
    pen.disc(lerpColor(skin, near(look, 8, 0.6), 0.55), fx + side * 0.041, 0.026, 0.011, 0.008);
  }
  if (style === 6) return;
  if (mood === 'open') pen.disc(line, fx, 0.038, 0.013, 0.016);
  else if (mood === 'sour') pen.arc(line, 0.0075, fx, 0.05, 0.016, 1.2 * Math.PI, 1.8 * Math.PI);
  else pen.arc(line, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

interface Extras {
  mood?: Mood;
  /** Drawn on the head, on the chest, or in a hand; the pen stands at that place */
  head?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  back?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

function drawPerson(pen: Pen, wear: Wear, { hip, neck, legs, arms, face }: Stance, extra: Extras = {}) {
  const { skin, top, low, trim, shoe, skirt, cloth = 0, child } = wear;
  const { look } = pen;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const way = face < 0 ? -1 : 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.1, (i ? 1 : -1) * (face ? 0.045 * way : 0.075));
    const [elbow, hand] = arms[i];
    pen.limb(skin, [shoulder, elbow, hand], [0.03, 0.025, 0.017]);
    pen.ball(skin, hand[0], hand[1], 0.023, 0.023, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.55)], [0.037, 0.032, 0.028]);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const [knee, ankle] = legs[i];
    const root = at(0.98, (i ? 1 : -1) * 0.03);
    if (skirt) pen.limb(skin, [root, knee, ankle], [0.048, 0.034, 0.021]);
    else pen.limb(low, [root, knee, between(knee, ankle, 0.93)], [0.055, 0.044, 0.034]);
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.026, -0.022);
      c.lineTo(0.022, -0.022);
      c.quadraticCurveTo(0.05, 0.004, 0.088, 0.014);
      c.quadraticCurveTo(0.1, 0.034, 0.08, 0.036);
      c.lineTo(-0.03, 0.036);
      c.closePath();
    }), 0, way < 0);
  };
  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const hem = (t: number): Dot => [hip[0] + (t - 0.5) * 0.3, hip[1] + 0.27 + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...at(0.62, -0.064));
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...at(0.62, 0.064));
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
  }
  pen.limb(skin, [at(0.05, 0), [neck[0] + face * 0.006, neck[1] - 0.035]], [0.026, 0.024]);
  const body = [at(0, -0.035), at(0.07, -0.082), at(0.35, -0.076), at(0.66, -0.058), at(1.02, -0.07), at(1.08, 0), at(1.02, 0.07), at(0.66, 0.058), at(0.35, 0.076), at(0.07, 0.082), at(0, 0.035), at(0.03, 0)];
  pen.blob(top, body);
  if (pen.pixel > 55 && cloth > 0 && cloth < 4) pen.clip((c) => traceSmooth(c, body), () => {
    if (cloth === 1) for (const a of [0.22, 0.46, 0.7, 0.94]) pen.line(trim, 0.028, at(a, -0.12), at(a, 0.12));
    if (cloth === 2) for (let i = 0; i < 12; i++) pen.disc(trim, ...at(0.16 + Math.floor(i / 3) * 0.24, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.0125);
    if (cloth === 3) pen.poly(trim, [at(0.3, -0.12), at(0.3, 0.12), at(0.56, 0.12), at(0.56, -0.12)], 0);
  });
  if (!skirt) pen.line(cloth ? deep(look, low, 0.3) : trim, 0.014, at(0.98, -0.066), at(0.98, 0.066));
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, axis);
  const big = child ? 1.32 : 1.1;
  pen.at(neck[0] + face * 0.012, neck[1] - 0.012 - 0.08 * big, big, (head) => {
    drawHead(head, wear, face, extra.mood);
    extra.head?.(head);
  }, axis * 0.6);
  arm(1);
}

const STAND: Stance = {
  hip: [0, -0.46],
  neck: [0, -0.78],
  legs: [[[-0.045, -0.24], [-0.05, -0.036]], [[0.045, -0.24], [0.05, -0.036]]],
  arms: [[[-0.14, -0.62], [-0.1, -0.47]], [[0.14, -0.62], [0.1, -0.47]]],
  face: 0,
};

/** A stance made from another one */
const posed = (base: Stance, change: Partial<Stance>): Stance => ({ ...base, ...change });
// ── Sound as ornament ─────────

/** Depth of the circles on the ground */
const LOW = 0.82;
/** One cell of a band: `u` runs around the circle, `v` away from it, both 0 to 1 */
type Cell = (u: number, v: number) => Dot;
type Ornament = (ctx: Ctx, at: Cell, odd: boolean) => void;
const shape = (ctx: Ctx, at: Cell, points: readonly Dot[]) => {
  points.forEach(([u, v], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ...at(u, v)));
  ctx.closePath();
};
const round = (u: number, v: number, r: number, n = 9): Dot[] => Array.from({ length: n }, (_, k) => polar(r, (k / n) * TAU, u, v));
/** Every drum has its own voice, and every voice its own ornament. */
const VOICES: readonly Ornament[] = [
  // Triangles
  (ctx, at) => shape(ctx, at, [[0, 0], [1, 0], [0.5, 1]]),
  // Rings with a dot
  (ctx, at) => {
    shape(ctx, at, round(0.5, 0.5, 0.42));
    shape(ctx, at, round(0.5, 0.5, 0.28).reverse());
    shape(ctx, at, round(0.5, 0.5, 0.13));
  },
  // Diamonds in diamonds
  (ctx, at) => {
    shape(ctx, at, [[0, 0.5], [0.5, 0], [1, 0.5], [0.5, 1]]);
    shape(ctx, at, [[0.25, 0.5], [0.5, 0.75], [0.75, 0.5], [0.5, 0.25]]);
  },
  // A running wave
  (ctx, at) => shape(ctx, at, [[0, 0.3], [0.25, 0.04], [0.5, 0.3], [0.75, 0.56], [1, 0.3], [1, 0.7], [0.75, 0.96], [0.5, 0.7], [0.25, 0.44], [0, 0.7]]),
  // Arrows that fly outwards
  (ctx, at) => {
    for (const v of [0, 0.5]) shape(ctx, at, [[0.06, v], [0.5, v + 0.3], [0.94, v], [0.94, v + 0.2], [0.5, v + 0.5], [0.06, v + 0.2]]);
  },
  // Checks
  (ctx, at) => {
    shape(ctx, at, [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]]);
    shape(ctx, at, [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1]]);
  },
  // Suns that rise
  (ctx, at) => {
    shape(ctx, at, Array.from({ length: 8 }, (_, k) => polar(0.46, Math.PI * (k / 7), 0.5, 0.06)));
    shape(ctx, at, [[0.03, 0.72], [0.97, 0.72], [0.97, 0.9], [0.03, 0.9]]);
  },
  // Combs
  (ctx, at) => {
    shape(ctx, at, [[0, 0], [1, 0], [1, 0.24], [0, 0.24]]);
    for (const u of [0.08, 0.41, 0.74]) shape(ctx, at, [[u, 0.24], [u + 0.18, 0.24], [u + 0.18, 0.92], [u, 0.92]]);
  },
];

/** A bird that sound has turned into, one unit long, flying to the right */
function soundBird(pen: Pen, color: string, trim: string, flap: number, seam?: string) {
  const [wx, wy] = [-0.24, -0.5 - flap * 0.16];
  const part = (paint: string, trace: (ctx: Ctx) => void) => pen.form(paint, trace, seam ? 0.17 : pen.rim, seam);
  const flat = (points: readonly Dot[]) => (c: Ctx) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  part(color, flat([[-0.24, -0.02], [-0.56, -0.16], [-0.5, 0], [-0.56, 0.14]]));
  part(color, (c) => traceSmooth(c, [[-0.3, 0], [-0.04, -0.13], [0.26, -0.14], [0.4, -0.04], [0.24, 0.1], [-0.04, 0.12]]));
  part(trim, flat([[0.38, -0.08], [0.56, -0.02], [0.38, 0.02]]));
  part(color, flat([[-0.1, -0.04], [wx, wy], [wx + 0.16, wy + 0.06], [wx + 0.3, wy + 0.2], [0.2, -0.05]]));
  if (seam || pen.pixel < 24) return;
  for (const t of [0.3, 0.55, 0.8]) pen.line(trim, 0.035, between([-0.06, -0.06], [wx + 0.04, wy + 0.04], t), between([0.14, -0.08], [wx + 0.26, wy + 0.2], t));
  pen.disc(pen.look.ink, 0.28, -0.06, 0.024);
  for (const x of [-0.12, 0, 0.12]) pen.disc(trim, x, 0.02, 0.028);
}

// ── Drums ─────────

interface Timber {
  wood: string;
  hide: string;
  rope: string;
  paint: string;
  voice: number;
}
/** A band of the drum's own ornament between two heights of a round body */
function carve(pen: Pen, { paint, wood, voice }: Timber, side: (y: number) => number, y0: number, y1: number, n: number) {
  const ground = distinct(wood, [pen.look.pale, pen.look.ink], 90);
  pen.poly(ground, [[-side(y0), y0], [side(y0), y0], [side(y1), y1], [-side(y1), y1]], pen.rim * 0.6);
  if (pen.pixel < 60) return;
  pen.form(distinct(ground, [paint, wood], 70), (c) => {
    for (let k = 0; k < n; k++) VOICES[voice](c, (u, v) => {
      const y = mix(y0, y1, mix(0.12, 0.88, v));
      return [Math.sin((((k + u) / n) * 2 - 1) * 1.45) * side(y), y];
    }, k % 2 === 1);
  }, 0);
}
/** The skin on top, seen a little from above */
const hide = (pen: Pen, color: string, y: number, r: number) => {
  pen.ball(color, 0, y, r, r * 0.3);
  pen.disc(deep(pen.look, color, 0.16), 0, y, r * 0.5, r * 0.14);
};

interface Drum {
  /** Drawn in front of the player, on the ground at y = 0 or in the arms */
  draw: (pen: Pen, timber: Timber) => void;
  arms: Stance['arms'];
  /** Curved or straight sticks, or bare hands */
  sticks: readonly ['none' | 'straight' | 'hook', 'none' | 'straight' | 'hook'];
}
const DRUMS: readonly Drum[] = [
  // Hourglass under the arm; pressing the cords bends the voice
  {
    arms: [[[-0.16, -0.62], [-0.05, -0.5]], [[0.2, -0.66], [0.2, -0.52]]],
    sticks: ['none', 'hook'],
    draw: (pen, t) => pen.at(0.02, -0.5, 1, (p) => {
      p.curve(t.paint, 0.02, [[-0.1, -0.06], [-0.1, -0.2], [-0.02, -0.29]]);
      p.form(t.wood, (c) => {
        c.moveTo(-0.17, -0.09);
        c.bezierCurveTo(-0.06, -0.03, 0.06, -0.03, 0.17, -0.09);
        c.lineTo(0.17, 0.09);
        c.bezierCurveTo(0.06, 0.03, -0.06, 0.03, -0.17, 0.09);
        c.closePath();
      });
      for (let k = 0; k < 7; k++) p.line(t.rope, 0.011, [-0.17, -0.085 + k * 0.0283], [0, -0.045 + k * 0.015], [0.17, -0.085 + k * 0.0283]);
      p.box(t.paint, -0.03, -0.052, 0.06, 0.104, 0.01);
      for (const s of [-1, 1]) {
        p.ball(t.hide, s * 0.175, 0, 0.034, 0.1);
        for (let k = -2; k <= 2; k++) p.disc(t.paint, s * 0.15, k * 0.038, 0.011);
      }
    }, -0.12),
  },
  // Goblet with crossed ropes
  {
    arms: [[[-0.17, -0.64], [-0.07, -0.5]], [[0.17, -0.7], [0.07, -0.56]]],
    sticks: ['none', 'none'],
    draw: (pen, t) => {
      const side = (y: number) => (y < -0.2 ? mix(0.06, 0.135, Math.min(1, (-y - 0.2) / 0.2) ** 0.7) : mix(0.09, 0.055, -y / 0.2));
      pen.form(t.wood, (c) => {
        for (let k = 0; k <= 10; k++) c.lineTo(side(-k * 0.045), -k * 0.045);
        for (let k = 10; k >= 0; k--) c.lineTo(-side(-k * 0.045), -k * 0.045);
        c.closePath();
      });
      carve(pen, t, side, -0.14, -0.03, 4);
      for (let k = -2; k <= 2; k++) pen.line(t.rope, 0.011, [k * 0.05 - 0.02, -0.44], [k * 0.028, -0.24], [k * 0.05 + 0.02, -0.44]);
      pen.limb(t.rope, [[-0.1, -0.29], [0, -0.275], [0.1, -0.29]], [0.011, 0.011, 0.011]);
      hide(pen, t.hide, -0.45, 0.138);
    },
  },
  // Tall and carved all over, with pegs
  {
    arms: [[[-0.17, -0.7], [-0.06, -0.66]], [[0.18, -0.82], [0.12, -0.92]]],
    sticks: ['straight', 'straight'],
    draw: (pen, t) => {
      const side = (y: number) => 0.085 + Math.sin(-y * 5) * 0.012;
      pen.box(t.wood, -0.095, -0.6, 0.19, 0.6, 0.01);
      carve(pen, t, side, -0.17, -0.05, 3);
      carve(pen, { ...t, voice: (t.voice + 2) % VOICES.length }, side, -0.32, -0.22, 4);
      carve(pen, t, side, -0.49, -0.37, 3);
      for (let k = -2; k <= 2; k++) pen.limb(t.paint, [[k * 0.042, -0.535], [k * 0.05, -0.51]], [0.013, 0.009]);
      hide(pen, t.hide, -0.6, 0.1);
    },
  },
  // Great drum on its side
  {
    arms: [[[-0.19, -0.7], [-0.11, -0.62]], [[0.2, -0.86], [0.2, -1.0]]],
    sticks: ['straight', 'straight'],
    draw: (pen, t) => {
      for (const s of [-1, 1]) pen.limb(t.wood, [[s * 0.06, -0.1], [s * 0.17, 0]], [0.022, 0.02]);
      pen.ball(t.wood, 0.03, -0.27, 0.2, 0.2);
      pen.ball(t.wood, 0, -0.27, 0.2, 0.2);
      for (let k = 0; k < 14; k++) pen.disc(t.rope, ...polar(0.178, k * 0.4488, 0, -0.27), 0.013);
      pen.ball(t.hide, 0, -0.27, 0.155);
      pen.form(t.paint, (c) => {
        for (let k = 0; k < 9; k++) VOICES[t.voice](c, (u, v) => polar(mix(0.142, 0.09, v), ((k + u) / 9) * TAU, 0, -0.27), k % 2 === 1);
      }, 0);
      pen.disc(t.paint, 0, -0.27, 0.036);
    },
  },
  // Two gourds on a stand
  {
    arms: [[[-0.18, -0.66], [-0.13, -0.55]], [[0.18, -0.74], [0.13, -0.66]]],
    sticks: ['straight', 'straight'],
    draw: (pen, t) => {
      for (const s of [-1, 1]) pen.line(t.rope, 0.02, [s * 0.16, 0], [-s * 0.06, -0.26]);
      for (const s of [-1, 1]) pen.at(s * 0.105, -0.24, 1, (p) => {
        const bowl = (c: Ctx) => {
          c.moveTo(-0.1, -0.13);
          c.bezierCurveTo(-0.12, 0.06, 0.12, 0.06, 0.1, -0.13);
          c.closePath();
        };
        p.form(s > 0 ? t.wood : light(p.look, t.wood, 0.2), bowl);
        p.clip(bowl, () => carve(p, t, () => 0.1, -0.1, -0.03, 3));
        hide(p, t.hide, -0.135, 0.102);
      });
    },
  },
  // Slit log with the head of an antelope
  {
    arms: [[[-0.18, -0.64], [-0.1, -0.52]], [[0.18, -0.74], [0.1, -0.62]]],
    sticks: ['straight', 'straight'],
    draw: (pen, t) => {
      for (const x of [-0.16, 0.12]) pen.poly(deep(pen.look, t.wood, 0.2), [[x - 0.03, -0.16], [x + 0.03, -0.16], [x + 0.02, 0], [x - 0.02, 0]]);
      pen.limb(t.wood, [[0.18, -0.3], [0.27, -0.42]], [0.05, 0.036]);
      for (const k of [0, 1]) pen.curve(deep(pen.look, t.wood, 0.4), 0.02, [[0.27, -0.45], [0.25 + k * 0.05, -0.54], [0.2 + k * 0.07, -0.62]]);
      pen.blob(t.wood, [[0.22, -0.46], [0.29, -0.47], [0.39, -0.4], [0.37, -0.36], [0.26, -0.38]]);
      pen.disc(pen.look.ink, 0.29, -0.43, 0.01);
      pen.box(t.wood, -0.23, -0.35, 0.45, 0.2, 0.06);
      carve(pen, t, () => 0.19, -0.25, -0.17, 6);
      pen.box(deep(pen.look, t.wood, 0.75), -0.17, -0.325, 0.33, 0.028, 0.014, 0);
    },
  },
  // Wide drum on four carved feet
  {
    arms: [[[-0.17, -0.62], [-0.07, -0.48]], [[0.17, -0.72], [0.08, -0.6]]],
    sticks: ['none', 'hook'],
    draw: (pen, t) => {
      for (const x of [-0.13, -0.045, 0.045, 0.13]) pen.poly(x < 0 === x > -0.1 ? t.paint : t.wood, [[x - 0.035, -0.17], [x + 0.035, -0.17], [x + 0.012, -0.09], [x + 0.032, 0], [x - 0.032, 0], [x - 0.012, -0.09]]);
      pen.box(t.wood, -0.17, -0.4, 0.34, 0.25, [0.01, 0.01, 0.05, 0.05]);
      carve(pen, t, () => 0.155, -0.33, -0.2, 5);
      for (let k = -3; k <= 3; k++) pen.disc(t.rope, k * 0.046, -0.365, 0.012);
      hide(pen, t.hide, -0.4, 0.172);
    },
  },
];

// ── People ─────────

interface Dress {
  wear: Wear;
  accent: string;
  other: string;
  own: readonly number[];
}
/** Long festive cloth over the shoulders; the pen stands at the neck. `long` is where the hem ends. */
function robe(pen: Pen, { wear, accent, other, own }: Dress, long: number) {
  const { look } = pen;
  const wide = 0.085 + long * 0.11;
  const cut = (c: Ctx) => {
    c.moveTo(-0.045, -0.005);
    c.quadraticCurveTo(0, 0.045, 0.045, -0.005);
    c.lineTo(0.092, 0.03);
    c.quadraticCurveTo(0.085, long * 0.5, wide, long);
    c.quadraticCurveTo(0, long + 0.035, -wide, long);
    c.quadraticCurveTo(-0.085, long * 0.5, -0.092, 0.03);
    c.closePath();
  };
  pen.form(wear.top, cut);
  if (pen.pixel < 50) return;
  const voice = Math.floor(own[0] * VOICES.length);
  pen.clip(cut, () => {
    const kind = Math.floor(own[1] * 4);
    if (kind === 0) for (let k = 0; k * 0.085 < long; k++) pen.line(accent, 0.03, [-0.2, 0.1 + k * 0.085], [0.2, 0.1 + k * 0.085]);
    if (kind === 1) for (let j = 0; j < 9; j++) for (let i = -3; i <= 3; i++) pen.disc(accent, (i + (j % 2) / 2) * 0.055, 0.06 + j * 0.055, 0.014);
    if (kind === 2) for (let k = 0; k < 6; k++) pen.line(accent, 0.02, ...Array.from({ length: 9 }, (_, i): Dot => [-0.2 + i * 0.05, 0.08 + k * 0.08 + (i % 2) * 0.035]));
    if (kind === 3) for (const s of [-1, 1]) pen.poly(accent, [[0, 0.08], [s * 0.2, 0.08], [s * 0.2, 0.2], [0, 0.28]], 0);
    pen.flat(other, -0.22, long - 0.085, 0.44, 0.13);
    pen.form(distinct(other, [look.pale, look.ink], 90), (c) => {
      for (let k = 0; k < 6; k++) VOICES[voice](c, (u, v) => [mix(-wide, wide, (k + u) / 6), long - 0.075 + v * 0.06], false);
    }, 0);
    pen.stroke(distinct(wear.top, [other, look.pale], 70), 0.022, (c) => {
      c.moveTo(-0.06, -0.01);
      c.quadraticCurveTo(0, 0.07, 0.06, -0.01);
    });
  });
}
/** Caps, wrapped cloth, or plain short hair */
const crownOf = ({ accent, other, own }: Dress) => (pen: Pen) => {
  const kind = Math.floor(own[2] * 4);
  if (kind === 0) return;
  if (kind === 1) {
    pen.form(accent, (c) => {
      c.moveTo(-0.07, -0.026);
      c.lineTo(-0.064, -0.098);
      c.quadraticCurveTo(0, -0.12, 0.064, -0.098);
      c.lineTo(0.07, -0.026);
      c.quadraticCurveTo(0, -0.048, -0.07, -0.026);
    });
    pen.line(other, 0.013, ...Array.from({ length: 9 }, (_, i): Dot => [-0.062 + i * 0.0155, -0.06 - (i % 2) * 0.018]));
  } else if (kind === 2) {
    pen.blob(accent, [[-0.076, -0.018], [-0.1, -0.1], [-0.05, -0.17], [0.05, -0.17], [0.1, -0.1], [0.076, -0.018], [0, -0.046]]);
    for (const [a, b] of [[[-0.076, -0.05], [0.08, -0.1]], [[-0.09, -0.09], [0.06, -0.15]]] as const) pen.curve(other, 0.012, [a, between(a, b, 0.5), b]);
  } else {
    pen.limb(accent, [[-0.068, -0.03], [0, -0.042], [0.068, -0.03]], [0.014, 0.015, 0.014]);
    for (const x of [-0.04, 0, 0.04]) pen.disc(other, x, -0.038, 0.007);
  }
};
const LEAPS: readonly Stance[] = [
  {
    hip: [0, -0.5], neck: [0.03, -0.81],
    legs: [[[-0.17, -0.38], [-0.26, -0.2]], [[0.15, -0.36], [0.05, -0.19]]],
    arms: [[[-0.18, -0.84], [-0.24, -1.02]], [[0.2, -0.82], [0.3, -0.96]]], face: 1,
  },
  {
    hip: [-0.02, -0.4], neck: [0.09, -0.7],
    legs: [[[-0.13, -0.24], [-0.09, -0.036]], [[0.14, -0.26], [0.16, -0.036]]],
    arms: [[[-0.08, -0.56], [-0.2, -0.5]], [[0.2, -0.56], [0.3, -0.62]]], face: 1,
  },
  {
    hip: [0, -0.45], neck: [-0.02, -0.76],
    legs: [[[-0.05, -0.24], [-0.06, -0.036]], [[0.15, -0.36], [0.07, -0.22]]],
    arms: [[[-0.18, -0.74], [-0.28, -0.88]], [[0.17, -0.74], [0.24, -0.9]]], face: 0,
  },
];
const CLAP: Stance = posed(STAND, { arms: [[[-0.13, -0.62], [-0.015, -0.66]], [[0.13, -0.62], [0.015, -0.66]]] });

function dancer(pen: Pen, dress: Dress, move: number, child: boolean) {
  const { look } = pen;
  const { wear, accent, other } = dress;
  drawPerson(pen, { ...wear, skirt: false, child, cloth: 0, shoe: wear.skin }, LEAPS[move], {
    mood: move === 0 ? 'open' : move === 1 ? 'closed' : 'smile',
    torso: (p) => robe(p, dress, move === 0 ? 0.4 : 0.46),
    head: crownOf(dress),
    held: [null, move === 2 ? (p) => {
      // Rattle gourd
      p.limb(near(look, 30, 0.5), [[0, 0.04], [0.02, -0.1]], [0.012, 0.012]);
      p.ball(accent, 0.025, -0.15, 0.05);
      for (const y of [-0.165, -0.135]) p.line(other, 0.01, [-0.018, y], [0.068, y]);
    } : null],
  });
}
function drummer(pen: Pen, dress: Dress, drum: Drum, timber: Timber, elder: boolean) {
  const { wear } = dress;
  const { look } = pen;
  const stick = (kind: Drum['sticks'][number], s: number) => (kind === 'none' ? null : (p: Pen) => {
    if (kind === 'hook') p.limb(timber.rope, [[0.02, -0.04], [-0.06, -0.07], [-0.12, -0.03], [-0.1, 0.02]], [0.011, 0.012, 0.012, 0.014]);
    else {
      p.limb(timber.rope, [[s * 0.02, -0.05], [-s * 0.05, 0.09]], [0.01, 0.01]);
      p.ball(timber.paint, -s * 0.05, 0.095, 0.02);
    }
  });
  const stance = posed(STAND, { arms: drum.arms });
  const held = [stick(drum.sticks[0], -1), stick(drum.sticks[1], 1)] as const;
  drawPerson(pen, { ...wear, skirt: false, child: false, cloth: 0, shoe: wear.skin, ...(elder ? { style: 6, hair: lerpColor(look.ink, look.pale, 0.86) } : {}) }, { ...stance, arms: [[[-0.1, -0.6], [-0.09, -0.6]], [[0.1, -0.6], [0.09, -0.6]]] }, {
    mood: dress.own[3] < 0.4 ? 'closed' : dress.own[3] < 0.7 ? 'open' : 'smile',
    torso: (p) => robe(p, dress, 0.6),
    head: (p) => {
      crownOf(dress)(p);
      if (!elder || p.pixel < 60) return;
      p.disc(wear.skin, 0, 0.032, 0.03, 0.017);
      p.arc(look.ink, 0.0075, 0, 0.022, 0.018, 0.5, 2.64);
    },
  });
  drum.draw(pen, timber);
  // Arms come over the drum
  drum.arms.forEach(([elbow, hand], i) => {
    const shoulder: Dot = [(i ? 1 : -1) * 0.075, -0.745];
    const fist = held[i];
    if (fist) pen.at(hand[0], hand[1], 1, fist);
    pen.limb(wear.skin, [shoulder, elbow, hand], [0.03, 0.025, 0.018]);
    pen.ball(wear.skin, hand[0], hand[1], 0.024, 0.022, 0, pen.rim * 0.7);
    pen.limb(wear.top, [shoulder, elbow, between(elbow, hand, 0.3)], [0.04, 0.038, 0.042]);
  });
}

function goat(pen: Pen, color: string, accent: string) {
  const { look } = pen;
  const far = deep(look, color, 0.25);
  for (const x of [-0.24, 0.16]) pen.limb(far, [[x, -0.3], [x + 0.01, -0.02]], [0.045, 0.03]);
  pen.limb(color, [[-0.36, -0.44], [-0.46, -0.55]], [0.03, 0.014]);
  pen.blob(color, [[-0.36, -0.36], [-0.32, -0.54], [0, -0.55], [0.28, -0.6], [0.3, -0.36], [0.1, -0.25], [-0.24, -0.25]]);
  for (const x of [-0.3, 0.23]) pen.limb(color, [[x, -0.3], [x - 0.01, -0.02]], [0.05, 0.032]);
  pen.limb(color, [[0.22, -0.5], [0.36, -0.7]], [0.1, 0.07]);
  for (const k of [0, 1]) pen.curve(look.ink, 0.028, [[0.35, -0.76], [0.3 + k * 0.06, -0.9], [0.2 + k * 0.08, -0.98]]);
  pen.blob(color, [[0.27, -0.74], [0.4, -0.82], [0.58, -0.68], [0.54, -0.6], [0.36, -0.62]]);
  pen.blob(far, [[0.32, -0.74], [0.2, -0.72], [0.18, -0.64], [0.3, -0.68]]);
  pen.limb(color, [[0.48, -0.6], [0.47, -0.5]], [0.03, 0.006]);
  pen.disc(look.ink, 0.43, -0.72, 0.02);
  pen.limb(accent, [[0.2, -0.62], [0.32, -0.55], [0.38, -0.56]], [0.022, 0.024, 0.022]);
}
/** Round house with a painted wall */
function hut(pen: Pen, wall: string, paint: string, straw: string, voice: number) {
  const { look } = pen;
  const side = (y: number) => 0.4 + Math.sin((-y / 0.5) * Math.PI) * 0.03;
  pen.poly(wall, [[-0.4, 0], [-0.43, -0.25], [-0.4, -0.5], [0.4, -0.5], [0.43, -0.25], [0.4, 0]]);
  carve(pen, { wood: wall, paint, hide: wall, rope: wall, voice }, side, -0.4, -0.22, 7);
  pen.box(deep(look, wall, 0.7), -0.1, -0.34, 0.2, 0.34, [0.1, 0.1, 0, 0]);
  pen.form(straw, (c) => {
    c.moveTo(0, -1.02);
    c.quadraticCurveTo(-0.3, -0.76, -0.56, -0.42);
    for (let k = 0; k < 8; k++) c.quadraticCurveTo(-0.49 + k * 0.14, -0.36, -0.42 + k * 0.14, -0.42);
    c.quadraticCurveTo(0.3, -0.76, 0, -1.02);
  });
  for (let k = -3; k <= 3; k++) pen.line(deep(look, straw, 0.3), 0.016, [k * 0.03, -0.9], [k * 0.14, -0.46]);
  pen.ball(paint, 0, -1.02, 0.05);
}

// scheme-mode: semantic — sand or night ground, ornament from all strong colours with ink and pale
export const talkingDrumCircle: PatternGenerator = {
  name: 'talking-drum-circle',
  displayName: 'Talking Drum Circle',
  description:
    'Drummers and dancers in festive cloth meet in village circles, and every beat becomes ornament: triangles, rings, waves and arrows stream from seven carved and laced drums, cross with the next circle and fly off as birds past goats and huts.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const circleSize = getParam(options, paramDefs, 'circleSize');
    const rhythm = getParam(options, paramDefs, 'rhythm');
    const dancers = getParam(options, paramDefs, 'dancers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 10);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const palette = lookOf(bg, fgColors);
    // Villagers with brown skin in palettes that have warm colours
    const look: Look = palette.skins[0].startsWith('#f2c6a4') ? { ...palette, skins: ['#8f5c40', '#7d513a', '#a56d48', '#6f4632'], hairs: ['#2a1f1c', '#1f1d1f', '#33251f'] } : palette;
    const { ink, pale, night, brights } = look;
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.006);

    const D = 0.86 * circleSize;
    const R = D * 0.578;
    const FLOOR = R * 0.54;
    const rowH = D * 0.866 * LOW;
    const BANDS = 5;
    const edges = Array.from({ length: BANDS + 1 }, (_, b) => mix(FLOOR, R, (b / BANDS) ** 0.92));
    const sand = night ? toned(look, look.single ? brights[0] : nearestHue(brights, 250), 0.22) : light(look, near(look, 38, 0.8), 0.3);
    pen.flat(sand, -w, -h, w * 2, h * 2);

    const hub = (i: number, j: number): Dot => [(i + wrap(j, 2) / 2 + scene[0] - 0.5) * D, (j + (scene[1] - 0.5) * 0.5) * rowH];
    const [spanX, spanY] = [Math.ceil(w / D) + 1, Math.ceil(h / rowH) + 1];
    const hubs: { i: number; j: number; x: number; y: number }[] = [];
    for (let j = -spanY; j <= spanY; j++) for (let i = -spanX; i <= spanX; i++) {
      const [x, y] = hub(i, j);
      if (Math.abs(x) < w + R && Math.abs(y) < h + R * LOW + 0.24 * D) hubs.push({ i, j, x, y });
    }

    /** Colours for a voice: they alternate from band to band */
    const strong = brights.map((color) => toned(look, color, night ? 0.56 : 0.46));
    const voiceAt = (i: number, j: number, k: number) => wrap(i * 3 + j * 5 + k * (j % 2 ? 3 : 5) + Math.floor(scene[2] * VOICES.length), VOICES.length);
    const pairOf = (voice: number, i: number, j: number): readonly [string, string] => {
      const main = strong[wrap(voice * 2 + i + j, strong.length)];
      return [main, distinct(main, [voice % 3 === 0 ? pale : voice % 3 === 1 ? toned(look, near(look, 46, 0.8), 0.82) : ink, pale, ink], 110)];
    };
    const beats = 2 + Math.round(rhythm * 5);

    // ── Rings of sound: each drum fills one sixth
    for (const { i, j, x, y } of hubs) for (let k = 0; k < 6; k++) {
      const heart = polar(R * 0.77, (k * TAU) / 6);
      if (Math.abs(x + heart[0]) > w + 0.32 * D || Math.abs(y + heart[1] * LOW) > h + 0.32 * D) continue;
      const voice = voiceAt(i, j, k);
      const [main, second] = pairOf(voice, i, j);
      const [a0, a1] = [(k - 0.5) * (TAU / 6), (k + 0.5) * (TAU / 6)];
      const at = (r: number, a: number): Dot => [x + Math.cos(a) * r, y + Math.sin(a) * r * LOW];
      for (let b = 0; b < BANDS; b++) {
        const [ground, figure] = b % 2 ? [second, main] : [main, second];
        const [r0, r1] = [edges[b], edges[b + 1]];
        pen.form(ground, (c) => {
          for (let s = 0; s <= 8; s++) c.lineTo(...at(r0, mix(a0, a1, s / 8)));
          for (let s = 8; s >= 0; s--) c.lineTo(...at(r1, mix(a0, a1, s / 8)));
          c.closePath();
        }, 0);
        const fastest = 7 + Math.floor(b / 2);
        const room = Math.min(fastest, Math.floor(((r0 * TAU) / 6) * unit * 0.13));
        const cells = Math.max(2, Math.round((room * (beats + Math.floor(b / 2))) / fastest));
        pen.form(figure, (c) => {
          for (let n = 0; n < cells; n++) VOICES[voice](c, (u, v) => at(mix(r0, r1, mix(0.1, 0.9, v)), mix(a0, a1, (n + mix(0.04, 0.96, u)) / cells)), n % 2 === 1);
        }, 0);
        pen.stroke(ink, 0.005 * D, (c) => {
          for (let s = 0; s <= 8; s++) c.lineTo(...at(r1, mix(a0, a1, s / 8)));
        });
      }
      pen.line(ink, 0.008 * D, at(FLOOR, a0), at(R, a0));
    }

    // ── Where two circles meet, their ornaments make a new one
    for (const { i, j, x, y } of hubs) for (const k of [0, 1, 2]) {
      const a = (k * TAU) / 6;
      const main = pairOf(voiceAt(i, j, k), i, j);
      const [ni, nj] = k === 0 ? [i + 1, j] : [i + (wrap(j, 2) ? 1 : 0) - (k === 2 ? 1 : 0), j + 1];
      const other = pairOf(voiceAt(ni, nj, k + 3), ni, nj);
      const cross = (ra: number, rb: number, s: number): Dot => {
        const along = (ra * ra - rb * rb + D * D) / (2 * D);
        const side = s * Math.sqrt(Math.max(0, ra * ra - along * along));
        return [x + Math.cos(a) * along - Math.sin(a) * side, y + (Math.sin(a) * along + Math.cos(a) * side) * LOW];
      };
      const first = edges.findIndex((edge) => edge + R > D * 1.0001) - 1;
      for (const s of [-1, 1]) for (let p = first; p < BANDS; p++) for (let q = first; q < BANDS; q++) {
        const [ra0, ra1, rb0, rb1] = [edges[p], edges[p + 1], edges[q], edges[q + 1]];
        if (ra1 + rb1 <= D) continue;
        const cell = [cross(ra0, rb0, s), cross(ra1, rb0, s), cross(ra1, rb1, s), cross(ra0, rb1, s)];
        const odd = (p + q) % 2 === 1;
        const tone = odd ? main[0] : other[0];
        pen.poly(tone, cell, 0.005 * D);
        const middle: Dot = [(cell[0][0] + cell[1][0] + cell[2][0] + cell[3][0]) / 4, (cell[0][1] + cell[1][1] + cell[2][1] + cell[3][1]) / 4];
        pen.poly(distinct(tone, [odd ? other[1] : main[1], pale, ink], 90), cell.map((dot) => between(middle, dot, 0.62)), 0);
        pen.poly(tone, cell.map((dot) => between(middle, dot, 0.3)), 0);
      }
    }

    // ── Dancing ground
    for (const { i, j, x, y } of hubs) {
      const own = rolls(place(1, i, j), 4);
      pen.ball(sand, x, y, FLOOR, FLOOR * LOW, 0, 0.012 * D);
      const dust = night ? light(look, sand, 0.2) : deep(look, sand, 0.2);
      for (const r of [0.9, 0.36]) for (let k = 0; k < 24; k++) {
        const [dx, dy] = polar(FLOOR * r, (k / 24) * TAU + own[0]);
        pen.disc(dust, x + dx, y + dy * LOW, 0.008 * D, 0.006 * D);
      }
    }

    // ── People, animals, houses and birds, from the back to the front
    type Thing = { y: number; draw: () => void };
    const things: Thing[] = [];
    const dressOf = (own: readonly number[]): Dress => {
      const wear = wearOf(look, own, sand);
      const accent = distinct(wear.top, [pick(brights, own[12]), pick(brights, own[13]), pale, ink], 95);
      return { wear: { ...wear, style: own[14] < 0.3 ? 3 : 0 }, accent, other: distinct(accent, [pick(brights, own[15]), wear.trim, pale, ink], 95), own: own.slice(16) };
    };
    const tall = 0.25 * D;
    const seen = (px: number, py: number) => Math.abs(px) < w + tall && py > -h - tall * 0.4 && py < h + tall * 1.8;
    for (const { i, j, x, y } of hubs) {
      for (let k = 0; k < 6; k++) {
        const own = rolls(place(2, i, j, k), 24);
        const voice = voiceAt(i, j, k);
        const a = (k * TAU) / 6;
        const [px, py] = [x + Math.cos(a) * FLOOR * 0.86, y + Math.sin(a) * FLOOR * 0.86 * LOW + tall * 0.12];
        if (!seen(px, py)) continue;
        const wood = near(look, 24, own[20] < 0.5 ? 0.42 : 0.56);
        const timber: Timber = { wood, hide: light(look, near(look, 40, 0.8), 0.55), rope: distinct(wood, [light(look, near(look, 40, 0.8), 0.4), ink], 80), paint: distinct(wood, [pairOf(voice, i, j)[0], near(look, 8, 0.5), pale], 70), voice };
        things.push({ y: py, draw: () => {
          pen.disc(withAlpha(ink, 0.3), px, py, tall * 0.24, tall * 0.07);
          pen.at(px, py, tall, (p) => drummer(p, dressOf(own), DRUMS[wrap(voice + i + k * 2, DRUMS.length)], timber, own[21] < 0.2), 0, Math.cos(a) < -0.1, 0.022);
        } });
      }
      // In the middle: one leaps, one child, one more
      for (const [n, dx, dy, size, move] of [[0, 0.02, -0.02, 1, 0], [1, -0.36, 0.16, 0.68, 2], [2, 0.36, 0.1, 0.92, 1], [3, 0.02, 0.42, 0.62, 0]] as const) {
        const own = rolls(place(3, i, j, n), 24);
        if (own[23] > dancers) continue;
        const [px, py] = [x + dx * FLOOR, y + dy * FLOOR * LOW + tall * 0.1];
        if (!seen(px, py)) continue;
        things.push({ y: py, draw: () => {
          pen.disc(withAlpha(ink, 0.28), px, py + tall * 0.02, tall * size * 0.2, tall * size * 0.055);
          pen.at(px, py - (move === 0 ? tall * 0.06 : 0), tall * size, (p) => dancer(p, dressOf(own), move === 0 && own[22] < 0.35 ? 1 : move, size < 0.8), 0, own[21] < 0.5, 0.022);
        } });
      }
      // Between three circles: below this hub a house with a goat and clapping people, beside it birds
      for (const n of [0, 1]) {
        const own = rolls(place(4, i, j, n), 48);
        const [px, py] = [x + (n ? D / 2 : 0), y + (n ? D * 0.2887 : D * 0.5774) * LOW];
        const village = wrap(i + j + n, 2) === 0;
        if (village) things.push({ y: py + 0.05 * D, draw: () => {
          const straw = near(look, 42, 0.68);
          pen.ball(sand, px, py + 0.02 * D, 0.13 * D, 0.075 * D, 0, 0.01 * D);
          pen.at(px, py + 0.03 * D, 0.17 * D, (p) => hut(p, light(look, near(look, 24, 0.62), 0.25), pick(strong, own[0]), straw, Math.floor(own[1] * VOICES.length)), 0, false, 0.03);
          if (own[2] < dancers) pen.at(px + 0.09 * D, py + 0.07 * D, 0.1 * D, (p) => goat(p, pick([pale, near(look, 26, 0.5), lerpColor(ink, pale, 0.3)], own[3]), pick(brights, own[4])), 0, own[5] < 0.5, 0.05);
          if (own[6] < dancers) pen.at(px - 0.085 * D, py + 0.075 * D, tall * 0.62, (p) => {
            const dress = dressOf(own.slice(20, 44));
            drawPerson(p, { ...dress.wear, skirt: false, child: true, cloth: 0, shoe: dress.wear.skin }, CLAP, { mood: 'open', torso: (q) => robe(q, dress, 0.52), head: crownOf(dress) });
          }, 0, false, 0.024);
        } });
        else things.push({ y: py + 0.4 * D, draw: () => {
          pen.ball(sand, px, py, 0.105 * D, 0.066 * D, 0, 0.01 * D);
          pen.at(px, py + 0.025 * D, 0.15 * D, (p) => {
            // The birds rise from a flat-topped tree.
            const bark = near(look, 24, 0.36);
            const leaves = near(look, 125, 0.46);
            p.disc(withAlpha(ink, 0.26), 0, 0.01, 0.3, 0.07);
            p.limb(bark, [[0, 0], [0.02, -0.34], [-0.2, -0.62]], [0.06, 0.045, 0.025]);
            p.limb(bark, [[0.015, -0.3], [0.2, -0.64]], [0.035, 0.022]);
            for (const [lx, ly, r] of [[-0.24, -0.66, 0.26], [0.24, -0.68, 0.28], [0, -0.78, 0.3]]) p.ball(leaves, lx, ly, r, r * 0.42);
            for (const [lx, ly] of [[-0.3, -0.7], [-0.08, -0.82], [0.14, -0.8], [0.32, -0.7]]) p.disc(light(look, leaves, 0.4), lx, ly, 0.06, 0.025);
          }, 0, false, 0.03);
          for (let k = 0; k < 5; k++) {
            const a = -1.9 + k * 0.42 + (own[k] - 0.5) * 0.3;
            const [bx, by] = polar(D * (0.03 + k * 0.045), a - 0.4, px, py - 0.12 * D);
            const color = strong[wrap(k + Math.floor(own[7] * 7), strong.length)];
            pen.at(bx, by, D * (0.1 + k * 0.016), (p) => {
              // A light seam keeps the birds apart from the ornament.
              soundBird(p, pale, pale, own[k + 8], pale);
              soundBird(p, color, distinct(color, [pale, near(look, 46, 0.8), ink], 100), own[k + 8]);
            }, -0.35 + (own[k + 13] - 0.5) * 0.4, own[7] < 0.5, 0.045);
          }
        } });
      }
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
