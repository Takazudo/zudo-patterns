import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'carpetSize', label: 'Carpet Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.55, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'ornament', label: 'Ornament (large to fine)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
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
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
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

const star = (pen: Pen, color: string, x: number, y: number, r: number, rim = 0, turn = 0) => pen.poly(color, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? r * 0.44 : r, k * 0.6283 - 1.571 + turn, x, y)), rim);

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

type Hat = (pen: Pen, color: string, trim: string) => void;
/** Hats on a head whose centre is the origin */
const HATS = {
  wrap: (pen, color, trim) => {
    pen.blob(color, [[-0.075, -0.012], [-0.09, -0.09], [-0.02, -0.15], [0.07, -0.12], [0.078, -0.014], [0, -0.045]]);
    pen.curve(trim, 0.014, [[-0.074, -0.05], [0, -0.075], [0.074, -0.052]]);
    pen.curve(trim, 0.012, [[-0.05, -0.11], [0.01, -0.105], [0.06, -0.09]]);
    pen.ball(color, 0.045, -0.135, 0.032);
  },
} satisfies Record<string, Hat>;

/** A stance made from another one */
const posed = (base: Stance, change: Partial<Stance>): Stance => ({ ...base, ...change });

/** Cloth: `u` and `v` from 0 to 1 give a place on it */
type Sheet = (u: number, v: number) => Dot;

/** A part of a sheet, its edges following the cloth */
function patch(pen: Pen, sheet: Sheet, color: string, [u0, v0, u1, v1]: readonly [number, number, number, number], rim = 0, steps = 6) {
  pen.form(color, (c) => {
    for (let i = 0; i <= steps; i++) c.lineTo(...sheet(mix(u0, u1, i / steps), v0));
    for (let i = 1; i <= steps; i++) c.lineTo(...sheet(u1, mix(v0, v1, i / steps)));
    for (let i = steps - 1; i >= 0; i--) c.lineTo(...sheet(mix(u0, u1, i / steps), v1));
    for (let i = steps - 1; i > 0; i--) c.lineTo(...sheet(u0, mix(v0, v1, i / steps)));
    c.closePath();
  }, rim);
}

/** A sitting cat, one unit tall, seen from the front */
function drawCat(pen: Pen, color: string, trim: string, mood: 'awake' | 'bored' | 'shock' = 'awake') {
  const { look } = pen;
  const line = distinct(color, [look.ink, look.pale], 90);
  pen.limb(color, [[0.2, -0.08], [0.42, -0.06], [0.46, -0.26], [0.36, -0.34]], [0.05, 0.05, 0.045, 0.03]);
  pen.blob(color, [[-0.2, -0.02], [-0.25, -0.22], [-0.14, -0.52], [0, -0.58], [0.14, -0.52], [0.25, -0.22], [0.2, -0.02], [0, 0]]);
  pen.blob(trim, [[-0.08, -0.2], [0, -0.42], [0.08, -0.2], [0, -0.08]], 0);
  for (const s of [-1, 1]) pen.ball(color, s * 0.09, -0.035, 0.07, 0.045);
  for (const s of [-1, 1]) {
    pen.poly(color, [[s * 0.25, -0.76], [s * 0.24, -1.0], [s * 0.05, -0.88]]);
    pen.facet(trim, [s * 0.2, -0.8], [s * 0.205, -0.93], [s * 0.1, -0.86]);
  }
  pen.ball(color, 0, -0.71, 0.27, 0.2);
  if (pen.pixel < 26) return;
  for (const s of [-1, 1]) {
    if (mood === 'bored') pen.line(line, 0.026, [s * 0.16, -0.735], [s * 0.07, -0.725]);
    else {
      pen.disc(look.pale, s * 0.115, -0.73, mood === 'shock' ? 0.07 : 0.052);
      pen.disc(look.ink, s * 0.112, -0.73, mood === 'shock' ? 0.022 : 0.03, mood === 'shock' ? 0.022 : 0.045);
    }
    for (const y of [-0.66, -0.63]) pen.line(line, 0.011, [s * 0.16, y], [s * 0.32, y + (y + 0.645) * 1.6]);
  }
  pen.poly(near(look, 8, 0.6), [[-0.028, -0.68], [0.028, -0.68], [0, -0.65]], 0);
  if (mood === 'shock') pen.disc(line, 0, -0.6, 0.026, 0.034);
  else pen.curve(line, 0.014, [[-0.05, -0.625], [-0.015, -0.615], [0, -0.645], [0.015, -0.615], [0.05, -0.625]]);
}

/** A plump bird, one unit long, its feet at y = 0; it looks right */
function drawBird(pen: Pen, color: string, trim: string, peck = 0) {
  const { look } = pen;
  const leg = near(look, 14, 0.56);
  for (const x of [-0.06, 0.08]) {
    pen.line(leg, 0.034, [x, -0.2], [x, 0]);
    pen.line(leg, 0.03, [x - 0.05, 0], [x + 0.08, 0]);
  }
  pen.poly(deep(look, color, 0.2), [[-0.3, -0.42], [-0.62, -0.36], [-0.58, -0.22], [-0.22, -0.24]]);
  pen.at(0, -0.3, 1, (p) => {
    p.blob(color, [[-0.36, -0.08], [-0.1, -0.2], [0.14, -0.26], [0.22, -0.46], [0.36, -0.46], [0.42, -0.3], [0.32, 0], [0.1, 0.15], [-0.18, 0.1]]);
    p.blob(trim, [[0.18, -0.24], [0.4, -0.26], [0.36, -0.1], [0.24, -0.08]], 0);
    p.poly(leg, [[0.42, -0.4], [0.56, -0.35], [0.41, -0.31]]);
    p.disc(look.pale, 0.32, -0.38, 0.04);
    p.disc(look.ink, 0.33, -0.38, 0.022);
    p.blob(deep(look, color, 0.24), [[-0.34, -0.04], [-0.06, -0.13], [0.14, -0.06], [0.02, 0.07], [-0.18, 0.06]]);
  }, peck);
}
// ── Woven ornament ─────────

/** A place in the field of a carpet: `a` along it and `b` across it, both 0 to 1 */
type Weft = (a: number, b: number) => Dot;
interface Dye {
  field: string;
  border: string;
  one: string;
  two: string;
  three: string;
}
/** Fills many small shapes with one colour; long edges bend with the cloth. */
function inlay(pen: Pen, at: Weft, color: string, shapes: readonly (readonly Dot[])[]) {
  pen.form(color, (c) => {
    for (const points of shapes) {
      points.forEach(([a, b], i) => {
        const [a0, b0] = i ? points[i - 1] : points[0];
        const steps = i ? Math.max(1, Math.ceil(Math.abs(a - a0) / 0.09)) : 1;
        for (let k = 1; k <= steps; k++) (i ? c.lineTo : c.moveTo).call(c, ...at(mix(a0, a, k / steps), mix(b0, b, k / steps)));
      });
      c.closePath();
    }
  }, 0);
}
const starAt = (a: number, b: number, ra: number, rb: number, points = 8, inner = 0.72): Dot[] => Array.from({ length: points * 2 }, (_, k): Dot => {
  const r = k % 2 ? inner : 1;
  const angle = (k / (points * 2)) * TAU;
  return [a + Math.cos(angle) * ra * r, b + Math.sin(angle) * rb * r];
});
const gem = (a: number, b: number, ra: number, rb: number): Dot[] => [[a - ra, b], [a, b - rb], [a + ra, b], [a, b + rb]];
const gridOf = (cols: number, rows: number) => Array.from({ length: cols * rows }, (_, k) => {
  const [i, j] = [k % cols, Math.floor(k / cols)];
  return { i, j, a: (i + 0.5) / cols, b: (j + 0.5) / rows, odd: (i + j) % 2 === 1 };
});

/** `n` grows with the ornament control: 0 is bold, 5 is fine */
type Weave = (pen: Pen, at: Weft, dye: Dye, n: number) => void;
const WEAVES: readonly Weave[] = [
  // Great medallion with corner pieces
  (pen, at, { one, two, three }, n) => {
    inlay(pen, at, two, [0, 1].flatMap((s) => [0, 1].map((t): Dot[] => [[s, t], [mix(s, 0.5, 0.52), t], [mix(s, 0.5, 0.36), mix(t, 0.5, 0.36)], [mix(s, 0.5, 0.2), mix(t, 0.5, 0.5)], [s, mix(t, 0.5, 0.86)]])));
    inlay(pen, at, one, [starAt(0.5, 0.5, 0.25, 0.46, 8 + n, 0.86)]);
    inlay(pen, at, two, [starAt(0.5, 0.5, 0.17, 0.33, 8, 0.66)]);
    inlay(pen, at, three, [starAt(0.5, 0.5, 0.08, 0.17, 6, 0.6)]);
    inlay(pen, at, one, [0.21, 0.79].map((a) => gem(a, 0.5, 0.032, 0.12)));
  },
  // Rows of octagons
  (pen, at, { one, two, three }, n) => {
    const cells = gridOf(3 + n, 2);
    const wide = 0.44 / (3 + n);
    const eight = (a: number, b: number, k: number): Dot[] => [[-1, -0.45], [-0.5, -1], [0.5, -1], [1, -0.45], [1, 0.45], [0.5, 1], [-0.5, 1], [-1, 0.45]].map(([x, y]): Dot => [a + x * wide * k, b + y * 0.21 * k]);
    inlay(pen, at, one, cells.filter((c) => !c.odd).map((c) => eight(c.a, c.b, 1)));
    inlay(pen, at, three, cells.filter((c) => c.odd).map((c) => eight(c.a, c.b, 1)));
    inlay(pen, at, two, cells.map((c) => eight(c.a, c.b, 0.62)));
    inlay(pen, at, one, cells.map((c) => gem(c.a, c.b, wide * 0.34, 0.075)));
  },
  // Leaves with a bent tip
  (pen, at, { one, two }, n) => {
    const cols = 4 + n;
    const drop = (a: number, b: number, k: number, s: number): Dot[] => [[-0.1, 1], [-0.6, 0.6], [-0.62, 0], [-0.2, -0.5], [0.3, -0.72], [0.62, -1], [0.55, -0.4], [0.5, 0.2], [0.35, 0.75]].map(([x, y]): Dot => [a + (x * s * k * 0.5) / cols, b + y * 0.21 * k]);
    const cells = gridOf(cols, 2);
    inlay(pen, at, one, cells.map((c) => drop(c.a, c.b, 1, c.odd ? -1 : 1)));
    inlay(pen, at, two, cells.map((c) => drop(c.a, c.b + 0.03, 0.5, c.odd ? -1 : 1)));
  },
  // Lattice
  (pen, at, { one, two, three }, n) => {
    const cols = 5 + n;
    inlay(pen, at, one, gridOf(cols, 3).map((c) => gem(c.a, c.b, 0.44 / cols, 0.15)));
    inlay(pen, at, two, gridOf(cols, 3).filter((c) => !c.odd).map((c) => gem(c.a, c.b, 0.24 / cols, 0.08)));
    inlay(pen, at, three, gridOf(cols, 3).filter((c) => c.odd).map((c) => gem(c.a, c.b, 0.24 / cols, 0.08)));
  },
  // Zigzag bands across
  (pen, at, { one, two, three }, n) => {
    const bands = 5 + n;
    [one, two, three].forEach((color, k) => inlay(pen, at, color, Array.from({ length: Math.ceil(bands / 3) }, (_, i) => i * 3 + k).filter((i) => i < bands).map((i): Dot[] => {
      const teeth = Array.from({ length: 7 }, (_, t): Dot => [(i + 0.2 + (t % 2) * 0.34) / bands, t / 6]);
      return [...teeth, ...teeth.map(([a, b]): Dot => [a + 0.36 / bands, b]).reverse()];
    })));
  },
  // Tree with birds
  (pen, at, { one, two, three }, n) => {
    const leaves = 5 + n;
    inlay(pen, at, two, [[[0.03, 0.46], [0.95, 0.49], [0.95, 0.51], [0.03, 0.54]]]);
    const spots = Array.from({ length: leaves }, (_, k) => 0.13 + (k / leaves) * 0.8);
    const leaf = (a: number, s: number, far: number): Dot[] => [[a, 0.5], [a + 0.05, 0.5 + s * far * 0.55], [a + 0.09, 0.5 + s * far], [a + 0.015, 0.5 + s * far * 0.75]];
    inlay(pen, at, one, spots.flatMap((a, k) => [leaf(a, 1, 0.44 - (k % 2) * 0.12), leaf(a + 0.03, -1, 0.44 - ((k + 1) % 2) * 0.12)]));
    inlay(pen, at, three, spots.flatMap((a, k) => [starAt(a + 0.105, 0.5 + (k % 2 ? 0.34 : -0.34), 0.022, 0.08, 5, 0.6)]));
  },
  // Large steps, one inside the other
  (pen, at, { one, two, three }, n) => {
    const cols = 2 + Math.round(n / 2);
    const step = (a: number, k: number): Dot[] => [[-1, 0], [-0.66, -0.34], [-0.66, -0.67], [-0.33, -0.67], [-0.33, -1], [0.33, -1], [0.33, -0.67], [0.66, -0.67], [0.66, -0.34], [1, 0], [0.66, 0.34], [0.66, 0.67], [0.33, 0.67], [0.33, 1], [-0.33, 1], [-0.33, 0.67], [-0.66, 0.67], [-0.66, 0.34]].map(([x, y]): Dot => [a + (x * 0.47 * k) / cols, 0.5 + y * 0.47 * k]);
    [one, two, three, one].forEach((color, k) => inlay(pen, at, color, Array.from({ length: cols }, (_, i) => step((i + 0.5) / cols, 1 - k * 0.25))));
  },
  // A vine that swings through the field
  (pen, at, { one, two, three }, n) => {
    const swings = 1.5 + n * 0.25;
    const path = (a: number): Dot => [a, 0.5 + Math.sin(a * swings * TAU) * 0.27];
    const line = Array.from({ length: 33 }, (_, k) => path(k / 32));
    inlay(pen, at, two, [[...line.map(([a, b]): Dot => [a, b - 0.03]), ...line.map(([a, b]): Dot => [a, b + 0.03]).reverse()]]);
    const turns = Array.from({ length: Math.floor(swings * 2) }, (_, k) => (k + 0.5) / (swings * 2));
    inlay(pen, at, one, turns.map((a, k) => starAt(a, k % 2 ? 0.72 : 0.28, 0.055, 0.2, 6, 0.62)));
    inlay(pen, at, three, turns.map((a, k) => starAt(a, k % 2 ? 0.72 : 0.28, 0.022, 0.08, 6, 0.8)));
    inlay(pen, at, two, turns.flatMap((a, k) => [-1, 1].map((s): Dot[] => [[a + s * 0.03, 0.5], [a + s * 0.075, k % 2 ? 0.2 : 0.8], [a + s * 0.02, k % 2 ? 0.1 : 0.9]])));
  },
  // Goats and birds in squares
  (pen, at, { one, two, three }, n) => {
    const cols = 4 + Math.round(n / 2);
    const cells = gridOf(cols, 2);
    const put = (shape: readonly Dot[], a: number, b: number): Dot[] => shape.map(([x, y]): Dot => [a + (x * 0.4) / cols, b + y * 0.2]);
    inlay(pen, at, two, cells.filter((c) => c.odd).map((c) => put([[-1.05, -1.05], [1.05, -1.05], [1.05, 1.05], [-1.05, 1.05]], c.a, c.b)));
    const goat: Dot[] = [[-0.7, -0.2], [0.3, -0.25], [0.5, -0.7], [0.2, -0.95], [0.7, -0.75], [0.95, -0.45], [0.6, -0.35], [0.5, 0.2], [0.5, 0.85], [0.32, 0.85], [0.25, 0.25], [-0.4, 0.25], [-0.45, 0.85], [-0.65, 0.85], [-0.7, 0.1], [-0.95, -0.3]];
    const bird: Dot[] = [[-0.95, -0.5], [-0.3, -0.1], [-0.1, -0.9], [0.25, -0.2], [0.55, -0.5], [0.95, -0.35], [0.6, -0.1], [0.4, 0.45], [0.1, 0.55], [0.1, 0.85], [-0.05, 0.85], [-0.1, 0.5], [-0.5, 0.2]];
    inlay(pen, at, three, cells.filter((c) => c.odd).map((c) => put(goat, c.a, c.b)));
    inlay(pen, at, one, cells.filter((c) => !c.odd).map((c) => put(bird, c.a, c.b)));
  },
  // Stars and crosses
  (pen, at, { one, two, three }, n) => {
    const cols = 4 + n;
    const cells = gridOf(cols, 2);
    inlay(pen, at, one, cells.map((c) => starAt(c.a, c.b, 0.52 / cols, 0.26, 8, 0.76)));
    inlay(pen, at, two, cells.map((c) => starAt(c.a, c.b, 0.3 / cols, 0.15, 8, 0.6)));
    inlay(pen, at, three, Array.from({ length: cols + 1 }, (_, i) => gem(i / cols, 0.5, 0.16 / cols, 0.09)));
  },
];

/** One carpet length is one unit; it flies to the right, `u` from the tail to the nose, `v` from the far to the near edge. */
const DEEP = 0.36;
const billow = (phase: number, crumple = 0): Sheet => (u, v) => {
  const wave = Math.sin(u * 7.2 + phase) * (0.052 - u * 0.02) + Math.sin(u * 13 + phase * 2) * 0.008;
  const nose = Math.max(0, (u - 0.8) / 0.2) ** 2 * (0.075 + crumple * 0.12);
  return [(u - 0.5) * (1 - crumple * 0.06) + (0.5 - v) * 0.2 - nose * 0.3, (v - 0.5) * DEEP - wave - nose];
};

function drawCarpet(pen: Pen, sheet: Sheet, weave: number, dye: Dye, n: number, own: readonly number[], flying = 0) {
  const { look, pixel } = pen;
  const fine = pixel > 55;
  // Fringes and corner tassels stream behind and hang at the front.
  const thread = light(look, near(look, 42, 0.78), 0.4);
  for (const end of [0, 1]) {
    const count = fine ? 13 : 6;
    for (let k = 0; k <= count; k++) {
      const [x, y] = sheet(end, k / count);
      const out = end ? 0.035 : -0.055;
      const loose = flying * (((own[0] + k * 0.618) % 1) - 0.3) * 0.12;
      pen.line(thread, fine ? 0.012 : 0.02, [x, y], [x + out + loose, y + (end ? 0.03 : 0.008) + ((k * 0.37) % 1) * 0.012 - loose]);
    }
    for (const v of [0, 1]) {
      const [x, y] = sheet(end, v);
      const [tx, ty]: Dot = end ? [x + 0.03, y + 0.075] : [x - 0.09, y + 0.02];
      pen.limb(dye.one, [[x, y], [tx, ty]], [0.008, 0.02], 0.008);
      pen.ball(dye.border, mix(x, tx, 0.35), mix(y, ty, 0.35), 0.016, 0.016, 0, 0.006);
    }
  }
  // The thick near edge, then the top
  const edge = Array.from({ length: 17 }, (_, k) => sheet(k / 16, 1));
  pen.poly(deep(look, dye.border, 0.6), [...edge, ...edge.map(([x, y]): Dot => [x, y + 0.02]).reverse()]);
  patch(pen, sheet, dye.border, [0, 0, 1, 1], pen.rim, 16);
  const at: Weft = (a, b) => sheet(0.11 + a * 0.78, 0.24 + b * 0.52);
  patch(pen, sheet, dye.two, [0.025, 0.06, 0.975, 0.94], 0, 14);
  patch(pen, sheet, dye.border, [0.035, 0.085, 0.965, 0.915], 0, 14);
  if (fine) {
    const teeth = 10 + n * 3;
    const run: Dot[][] = [];
    for (let k = 0; k < teeth; k++) for (const [v0, v1] of [[0.105, 0.195], [0.895, 0.805]]) {
      const [u0, u1] = [0.04 + (k / teeth) * 0.92, 0.04 + ((k + 1) / teeth) * 0.92];
      run.push(weave % 3 === 0 ? [[u0, v1], [(u0 + u1) / 2, v0], [u1, v1]] : weave % 3 === 1 ? gem((u0 + u1) / 2, (v0 + v1) / 2, (u1 - u0) * 0.42, 0.045) : [[u0, v0], [mix(u0, u1, 0.5), v0], [mix(u0, u1, 0.9), v1], [mix(u0, u1, 0.4), v1]]);
    }
    for (let k = 0; k < 5; k++) for (const u of [0.065, 0.935]) run.push(gem(u, 0.26 + k * 0.12, 0.018, 0.05));
    inlay(pen, sheet, distinct(dye.border, [dye.three, dye.two, look.pale], 80), run);
  }
  patch(pen, sheet, dye.two, [0.095, 0.21, 0.905, 0.79], 0, 14);
  patch(pen, sheet, dye.field, [0.107, 0.232, 0.893, 0.768], 0, 14);
  WEAVES[weave](pen, at, dye, fine ? n : Math.floor(n * 0.6));
  // Light on the crests, shade in the troughs
  for (let k = 0; k < 12; k++) {
    const [u0, u1] = [k / 12, (k + 1) / 12];
    const slope = (sheet(u1, 1)[1] - sheet(u0, 1)[1]) * 12;
    patch(pen, sheet, withAlpha(slope < 0 ? look.pale : look.ink, Math.min(0.24, Math.abs(slope) * 0.5)), [u0, 0, u1, 1], 0, 2);
  }
}

// ── Travellers ─────────

const SIT: Stance = {
  hip: [0, -0.13],
  neck: [0.02, -0.45],
  legs: [[[-0.2, -0.12], [0.03, -0.036]], [[0.2, -0.12], [-0.03, -0.036]]],
  arms: [[[-0.14, -0.29], [-0.08, -0.17]], [[0.15, -0.29], [0.12, -0.17]]],
  face: 1,
};
const STEER: Stance = posed(SIT, { arms: [[[0.1, -0.3], [0.27, -0.3]], [[0.16, -0.28], [0.3, -0.24]]] });
const RAISE: Stance = posed(SIT, { arms: [[[-0.15, -0.5], [-0.17, -0.68]], [[0.18, -0.5], [0.22, -0.7]]], face: 0 });
const WAVE: Stance = posed(SIT, { arms: [[[-0.14, -0.29], [-0.06, -0.18]], [[0.17, -0.5], [0.2, -0.7]]], face: 0 });
const HUG: Stance = posed(SIT, { arms: [[[0.06, -0.28], [0.17, -0.25]], [[0.14, -0.3], [0.22, -0.22]]] });

interface Trip {
  look: Look;
  sky: string;
  own: readonly number[];
  paint: (k: number) => string;
  /** A person who sits at `u` on the carpet */
  person: (k: number, u: number, stance: Stance, more?: Extras & { child?: boolean; size?: number; hat?: 'wrap' | 'cap' | 'veil' | 'none'; v?: number }) => void;
  /** Goods or animals that stand at `u` */
  load: (u: number, size: number, draw: (pen: Pen) => void, v?: number) => void;
  /** Annoyed in a jam */
  mood: Mood;
}
/** Teapot, seen from the side, about 1 wide */
const teapot = (pen: Pen, metal: string, trim: string) => {
  pen.stroke(metal, 0.09, (c) => c.arc(-0.34, -0.36, 0.17, 1.2, 5.1));
  pen.limb(metal, [[0.22, -0.26], [0.42, -0.36], [0.52, -0.66]], [0.1, 0.06, 0.035]);
  pen.blob(metal, [[-0.2, 0], [-0.36, -0.24], [-0.24, -0.5], [0, -0.58], [0.24, -0.5], [0.36, -0.24], [0.2, 0]]);
  pen.limb(trim, [[-0.33, -0.28], [0, -0.22], [0.33, -0.28]], [0.03, 0.035, 0.03]);
  pen.poly(metal, [[-0.13, -0.56], [0.13, -0.56], [0, -0.78]]);
  pen.ball(trim, 0, -0.8, 0.05);
};
const lantern = (pen: Pen, glass: string, metal: string) => {
  pen.stroke(metal, 0.05, (c) => c.arc(0, -1.02, 0.09, 0, TAU));
  pen.poly(metal, [[-0.2, -0.76], [0.2, -0.76], [0, -0.98]]);
  pen.blob(glass, [[-0.2, -0.74], [-0.36, -0.42], [-0.2, -0.12], [0.2, -0.12], [0.36, -0.42], [0.2, -0.74]]);
  for (const x of [-0.13, 0, 0.13]) pen.curve(metal, 0.03, [[x * 0.9, -0.74], [x * 1.7, -0.42], [x * 0.9, -0.12]]);
  pen.poly(metal, [[-0.2, -0.12], [0.2, -0.12], [0.13, 0], [-0.13, 0]]);
};
const melon = (pen: Pen, x: number, y: number, r: number, skin: string, stripe: string) => {
  pen.ball(skin, x, y, r * 1.12, r);
  for (const k of [-0.6, 0, 0.6]) pen.curve(stripe, r * 0.2, [[x + k * r * 0.4, y - r * 0.92], [x + k * r * 1.25, y], [x + k * r * 0.4, y + r * 0.92]]);
};
function ridingGoat(pen: Pen, color: string, accent: string) {
  const { look } = pen;
  const far = deep(look, color, 0.25);
  for (const x of [-0.24, 0.16]) pen.limb(far, [[x, -0.3], [x + 0.01, -0.02]], [0.045, 0.03]);
  pen.limb(color, [[-0.36, -0.44], [-0.46, -0.55]], [0.03, 0.014]);
  pen.blob(color, [[-0.36, -0.36], [-0.32, -0.54], [0, -0.55], [0.28, -0.6], [0.3, -0.36], [0.1, -0.25], [-0.24, -0.25]]);
  for (const x of [-0.3, 0.23]) pen.limb(color, [[x, -0.3], [x - 0.01, -0.02]], [0.05, 0.032]);
  pen.limb(color, [[0.22, -0.5], [0.36, -0.7]], [0.1, 0.07]);
  for (const k of [0, 1]) pen.curve(look.ink, 0.03, [[0.35, -0.76], [0.3 + k * 0.06, -0.92], [0.18 + k * 0.08, -1.0]]);
  pen.blob(color, [[0.27, -0.74], [0.4, -0.82], [0.58, -0.68], [0.54, -0.6], [0.36, -0.62]]);
  pen.blob(far, [[0.32, -0.74], [0.18, -0.7], [0.16, -0.62], [0.3, -0.68]]);
  pen.limb(color, [[0.48, -0.6], [0.47, -0.48]], [0.03, 0.006]);
  pen.disc(look.ink, 0.43, -0.72, 0.02);
  pen.limb(accent, [[0.2, -0.62], [0.32, -0.53], [0.38, -0.56]], [0.022, 0.024, 0.022]);
  pen.ball(near(look, 46, 0.74), 0.32, -0.48, 0.045);
}

const TRIPS: readonly ((trip: Trip) => void)[] = [
  // Family on the way to school
  ({ person, mood }) => {
    person(0, 0.72, STEER, { mood, hat: 'wrap' });
    person(1, 0.47, HUG, { mood: 'smile', hat: 'veil' });
    person(2, 0.29, WAVE, { mood: 'open', child: true, size: 0.72 });
    person(3, 0.14, RAISE, { mood: 'open', child: true, size: 0.66 });
  },
  // Merchant with pots and lamps
  ({ look, load, person, paint, mood }) => {
    const brass = near(look, 46, 0.7);
    load(0.17, 0.27, (p) => teapot(p, brass, paint(1)));
    load(0.36, 0.3, (p) => teapot(p, near(look, 16, 0.5), brass));
    load(0.27, 0.24, (p) => p.at(0, -0.62, 1, (q) => lantern(q, near(look, 170, 0.62), brass)));
    load(0.48, 0.26, (p) => lantern(p, paint(2), brass));
    person(0, 0.72, STEER, { mood, hat: 'wrap' });
  },
  // Melons
  ({ look, load, person, mood }) => {
    const [skin, stripe] = [near(look, 125, 0.56), near(look, 135, 0.32)];
    load(0.33, 0.5, (p) => {
      for (const [x, y] of [[-0.3, -0.12], [-0.02, -0.12], [0.26, -0.12], [-0.17, -0.34], [0.12, -0.34], [-0.02, -0.55]]) melon(p, x, y, 0.125, skin, stripe);
      p.poly(near(look, 5, 0.56), [[0.36, 0.02], [0.62, 0.0], [0.5, -0.2]]);
      p.line(skin, 0.045, [0.36, 0.03], [0.62, 0.01]);
    });
    person(0, 0.74, STEER, { mood, hat: 'cap' });
  },
  // Student, asleep over the books
  ({ look, load, person, paint }) => {
    load(0.16, 0.4, (p) => {
      for (let k = 0; k < 5; k++) p.box(paint(k), -0.2 + (k % 2) * 0.05, -0.1 - k * 0.095, 0.42, 0.09, 0.015);
      p.box(look.pale, -0.02, -0.6, 0.18, 0.12, 0.01);
      p.line(paint(1), 0.02, [0.02, -0.55], [0.12, -0.55]);
    });
    person(0, 0.58, posed(SIT, { neck: [0.12, -0.42], arms: [[[0.1, -0.2], [0.2, -0.1]], [[0.22, -0.26], [0.26, -0.12]]] }), { mood: 'closed', hat: 'none' });
    load(0.76, 0.3, (p) => {
      p.poly(look.pale, [[-0.3, -0.06], [0, 0], [0.3, -0.06], [0.28, -0.2], [0, -0.13], [-0.28, -0.2]]);
      for (const s of [-1, 1]) for (const k of [0, 1]) p.line(deep(look, look.pale, 0.5), 0.012, [s * 0.05, -0.05 - k * 0.04], [s * 0.24, -0.1 - k * 0.04]);
    });
    load(0.66, 0.2, (p) => {
      for (const [k, r] of [[0, 0.08], [1, 0.11], [2, 0.15]]) p.stroke(look.pale, 0.05, (c) => c.arc(0.1 + k * 0.28, -2.0 - k * 0.26, r, 0, TAU));
    });
  },
  // The goat drives
  ({ look, load, person, paint, mood, own }) => {
    load(0.62, 0.46, (p) => ridingGoat(p, pick([look.pale, near(look, 26, 0.5), lerpColor(look.ink, look.pale, 0.3)], own[0]), paint(0)), 0.6);
    person(0, 0.26, HUG, { mood: mood === 'sour' ? 'sour' : 'open', hat: 'wrap' });
  },
  // Tea for the traffic jam
  ({ look, load, person, paint }) => {
    person(0, 0.24, WAVE, { mood: 'smile', hat: 'veil' });
    load(0.48, 0.24, (p) => teapot(p, near(look, 46, 0.72), paint(1)));
    for (const u of [0.57, 0.62]) load(u, 0.08, (p) => {
      p.box(look.pale, -0.3, -0.8, 0.6, 0.8, 0.1, 0.08);
      p.flat(near(look, 18, 0.5), -0.24, -0.5, 0.48, 0.44, 0.06);
    });
    person(1, 0.79, SIT, { mood: 'closed', hat: 'cap' });
  },
  // Music for everybody
  ({ look, person, mood }) => {
    person(0, 0.32, HUG, { mood: 'open', hat: 'cap', held: [null, (p) => {
      // Lute
      p.at(-0.14, 0.05, 1, (q) => {
        q.box(near(look, 28, 0.36), 0.06, -0.03, 0.34, 0.045, 0.01);
        q.limb(near(look, 28, 0.36), [[0.39, -0.01], [0.43, 0.08]], [0.022, 0.018]);
        q.blob(near(look, 34, 0.62), [[0.12, -0.03], [-0.04, -0.14], [-0.2, -0.08], [-0.2, 0.1], [-0.04, 0.14], [0.12, 0.03]]);
        q.disc(look.ink, 0.0, 0, 0.035);
        q.line(look.pale, 0.008, [-0.14, 0], [0.38, -0.008]);
      }, -0.5);
    }] });
    person(1, 0.68, RAISE, { mood: mood === 'sour' ? 'closed' : 'open', hat: 'veil', held: [null, (p) => {
      p.ball(light(look, near(look, 40, 0.8), 0.5), 0.02, -0.07, 0.085, 0.09);
      for (let k = 0; k < 6; k++) p.ball(near(look, 46, 0.72), ...polar(0.09, k * 1.047, 0.02, -0.07), 0.018);
    }] });
  },
  // Parcels piled much too high
  ({ load, person, paint, look, mood }) => {
    load(0.34, 0.52, (p) => {
      const pile: readonly (readonly [number, number, number, number, number])[] = [[-0.34, 0, 0.36, 0.3, 0], [0.04, 0, 0.32, 0.26, 1], [-0.28, -0.3, 0.3, 0.24, 2], [0.03, -0.26, 0.26, 0.3, 3], [-0.18, -0.55, 0.36, 0.2, 4], [-0.1, -0.75, 0.2, 0.18, 0]];
      for (const [x, y, bw, bh, k] of pile) {
        p.box(paint(k), x, y - bh, bw, bh, 0.012);
        p.flat(light(look, paint(k), 0.6), x + bw * 0.42, y - bh, bw * 0.14, bh);
        p.flat(light(look, paint(k), 0.6), x, y - bh * 0.6, bw, bh * 0.16);
      }
    });
    person(0, 0.76, STEER, { mood, hat: 'cap' });
  },
  // Just married
  ({ look, person, load }) => {
    const petal = near(look, 345, 0.62);
    const garland = (p: Pen) => {
      for (let k = 0; k <= 6; k++) p.ball(k % 2 ? petal : look.pale, -0.075 + k * 0.025, 0.04 + Math.sin((k / 6) * Math.PI) * 0.15, 0.02);
    };
    person(0, 0.4, HUG, { mood: 'closed', hat: 'veil', torso: garland });
    person(1, 0.64, posed(SIT, { face: -1 }), { mood: 'smile', hat: 'wrap', torso: garland });
    load(0.12, 0.2, (p) => {
      for (const [x, y] of [[-0.1, -0.3], [0.2, -0.36], [0.05, -0.62]]) {
        p.line(look.ink, 0.03, [0.05, 0], [x, y]);
        for (let k = 0; k < 5; k++) p.ball(petal, ...polar(0.11, k * 1.257, x, y), 0.09);
        p.disc(near(look, 48, 0.8), x, y, 0.07);
      }
    });
  },
  // Slow lane: a tortoise at the front
  ({ look, load, person, paint, mood }) => {
    load(0.64, 0.44, (p) => {
      const skin = near(look, 90, 0.56);
      const shell = near(look, 34, 0.46);
      for (const x of [-0.26, 0.2]) p.limb(skin, [[x, -0.12], [x + 0.02, -0.01]], [0.07, 0.065]);
      p.limb(skin, [[0.28, -0.18], [0.46, -0.32]], [0.07, 0.09]);
      p.disc(look.ink, 0.5, -0.35, 0.02);
      p.form(shell, (c) => {
        c.moveTo(-0.4, -0.1);
        c.bezierCurveTo(-0.38, -0.56, 0.32, -0.56, 0.36, -0.1);
        c.closePath();
      });
      for (const [x, y] of [[-0.2, -0.22], [0, -0.3], [0.17, -0.22]]) p.poly(light(look, shell, 0.35), starAt(x, y, 0.09, 0.08, 3, 0.95), 0.012);
    }, 0.65);
    person(0, 0.24, RAISE, { mood: mood === 'sour' ? 'sour' : 'open', hat: 'wrap', held: [null, (p) => p.box(paint(0), -0.03, -0.12, 0.06, 0.1, 0.01)] });
  },
  // Cats who follow the fish
  ({ look, load, person, own, mood }) => {
    load(0.4, 0.44, (p) => {
      const basket = near(look, 32, 0.5);
      for (const [x, t] of [[-0.14, -0.9], [0, -1.5], [0.12, -1.9], [0.2, -2.3]]) p.at(x, -0.2, 1, (q) => {
        q.blob(near(look, 205, 0.62), [[-0.05, 0], [0.12, -0.07], [0.3, 0], [0.12, 0.07]]);
        q.poly(near(look, 205, 0.62), [[0.28, 0], [0.38, -0.07], [0.38, 0.07]]);
      }, t);
      p.poly(basket, [[-0.3, -0.26], [0.3, -0.26], [0.22, 0], [-0.22, 0]]);
      for (const y of [-0.18, -0.09]) p.line(deep(look, basket, 0.4), 0.018, [-0.27, y], [0.27, y]);
    });
    for (const [u, k] of [[0.2, 0], [0.09, 1]]) load(u, 0.21 - k * 0.03, (p) => drawCat(p, pick([lerpColor(look.ink, look.pale, 0.2), near(look, 26, 0.6), look.pale], (own[1] + k * 0.4) % 1), light(look, near(look, 30, 0.7), 0.4)));
    person(0, 0.72, STEER, { mood, hat: 'cap' });
  },
  // Grandmother overtakes everybody
  ({ look, person, load, paint }) => {
    person(0, 0.62, posed(STEER, { neck: [0.12, -0.42] }), { mood: 'open', hat: 'none', head: (p) => {
      p.line(look.ink, 0.01, [-0.06, 0], [0.06, 0]);
      for (const s of [-1, 1]) p.ball(paint(1), 0.018 + s * 0.028, 0.005, 0.023);
    } });
    load(0.3, 0.3, (p) => {
      const hen = light(look, near(look, 20, 0.6), 0.25);
      drawBird(p, hen, near(look, 8, 0.52));
      p.poly(near(look, 8, 0.52), [[0.18, -0.74], [0.22, -0.88], [0.28, -0.8], [0.34, -0.88], [0.36, -0.74]]);
    });
  },
  // Three schoolboys and an astrolabe
  ({ look, person, mood }) => {
    person(0, 0.24, WAVE, { mood: 'open', child: true, size: 0.8, hat: 'cap' });
    person(1, 0.49, RAISE, { mood: 'open', child: true, size: 0.8, hat: 'none', held: [null, (p) => {
      const brass = near(look, 46, 0.72);
      p.ball(brass, 0.02, -0.1, 0.085);
      p.arc(deep(look, brass, 0.5), 0.012, 0.02, -0.1, 0.055, 0, TAU);
      p.line(deep(look, brass, 0.6), 0.014, [-0.04, -0.15], [0.08, -0.05]);
    }] });
    person(2, 0.74, STEER, { mood, child: true, size: 0.8, hat: 'wrap' });
  },
];

// scheme-mode: semantic — a muted city in sand or night blue, carpets from all strong colours
export const flyingCarpetTraffic: PatternGenerator = {
  name: 'flying-carpet-traffic',
  displayName: 'Flying Carpet Traffic',
  description:
    'Rush hour above a city of domes: waving carpets with ten woven ornaments carry families, melons, teapots, a goat, a sleeping student and a wedding along crowded lanes, stop at red lanterns, crash in a cloud of tassels and get mended on the roofs.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const carpetSize = getParam(options, paramDefs, 'carpetSize');
    const traffic = getParam(options, paramDefs, 'traffic');
    const ornament = getParam(options, paramDefs, 'ornament');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 10);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.006);
    const S = 0.5 * carpetSize;
    const fineness = Math.round(ornament * 5);

    // ── The city below, small and quiet
    const base = look.single ? brights[0] : nearestHue(brights, night ? 235 : 38);
    const wall = night ? toned(look, base, 0.27) : light(look, toned(look, base, 0.82), 0.3);
    const roofs = [near(look, 175, night ? 0.4 : 0.66), near(look, 215, night ? 0.38 : 0.62), toned(look, base, night ? 0.36 : 0.72), near(look, 30, night ? 0.42 : 0.7)].map((color) => lerpColor(color, wall, night ? 0.3 : 0.42));
    const dusk = deep(look, wall, night ? 0.45 : 0.2);
    pen.flat(dusk, -w, -h, w * 2, h * 2);
    const C = S * 0.25;
    const street = C * 0.86;
    for (let j = Math.floor(-h / street) - 1; j * street < h + C * 2; j++) for (let i = Math.floor(-w / C / 1.12) - 1; i * C * 1.12 < w + C; i++) {
      const own = rolls(place(1, i, j), 6);
      const x = (i + (wrap(j, 2) ? 0.5 : 0) + scene[0]) * C * 1.12;
      const y = (j + scene[1] * 0.99) * street;
      pen.at(x, y, C, (p) => {
        const tone = own[0] < 0.5 ? wall : light(look, wall, night ? 0.07 : 0.3);
        const line = deep(look, tone, night ? 0.34 : 0.24);
        const [wide, tall] = [0.42 + own[1] * 0.14, 0.62 + own[2] * 0.5];
        const roof = pick(roofs, own[3]);
        const what = Math.floor(own[4] * 5);
        if (what < 3) {
          const r = wide * (what ? 0.56 : 0.8);
          p.form(roof, (c) => {
            c.moveTo(-r, -tall);
            c.bezierCurveTo(-r * 1.3, -tall - r * 0.8, -r * 0.4, -tall - r * 1.1, 0, -tall - r * 1.6);
            c.bezierCurveTo(r * 0.4, -tall - r * 1.1, r * 1.3, -tall - r * 0.8, r, -tall);
            c.closePath();
          }, 0.03, line);
          p.line(line, 0.035, [0, -tall - r * 1.5], [0, -tall - r * 1.5 - 0.16]);
          p.disc(near(look, 46, night ? 0.6 : 0.62), 0, -tall - r * 1.5 - 0.17, 0.04);
          if (p.pixel > 34) for (const k of [-0.5, 0, 0.5]) p.curve(light(look, roof, 0.4), 0.025, [[k * r * 0.3, -tall - r * 1.3], [k * r * 1.5, -tall - r * 0.6], [k * r * 1.6, -tall - 0.03]]);
        } else if (what === 3) {
          p.box(tone, wide * 0.3, -tall - 0.95, 0.2, 1.0, 0, 0.03);
          p.box(roof, wide * 0.3 - 0.05, -tall - 0.74, 0.3, 0.09, 0.02, 0.03);
          p.form(roof, (c) => {
            c.moveTo(wide * 0.3 - 0.02, -tall - 0.95);
            c.quadraticCurveTo(wide * 0.3 + 0.02, -tall - 1.16, wide * 0.3 + 0.1, -tall - 1.32);
            c.quadraticCurveTo(wide * 0.3 + 0.18, -tall - 1.16, wide * 0.3 + 0.22, -tall - 0.95);
            c.closePath();
          }, 0.03, line);
        }
        p.form(tone, (c) => c.rect(-wide, -tall, wide * 2, tall + 0.4), 0.03, line);
        if (p.pixel < 14) return;
        p.form(roof, (c) => {
          const teeth = 4 + fineness;
          for (let k = 0; k < teeth; k++) {
            const [a, b] = [-wide + (k / teeth) * wide * 2, -wide + ((k + 1) / teeth) * wide * 2];
            c.moveTo(a, -tall + 0.06);
            c.lineTo((a + b) / 2, -tall + 0.18);
            c.lineTo(b, -tall + 0.06);
            c.closePath();
          }
        }, 0);
        const lit = night ? near(look, 46, 0.72) : light(look, wall, 0.6);
        for (const k of [-1, 0, 1]) p.form((own[5] + k * 0.37 + 1) % 1 < (night ? 0.5 : 0.3) ? lit : line, (c) => {
          const cx = k * wide * 0.58;
          c.moveTo(cx - 0.085, -tall + 0.62);
          c.lineTo(cx - 0.085, -tall + 0.38);
          c.quadraticCurveTo(cx - 0.07, -tall + 0.29, cx, -tall + 0.25);
          c.quadraticCurveTo(cx + 0.07, -tall + 0.29, cx + 0.085, -tall + 0.38);
          c.lineTo(cx + 0.085, -tall + 0.62);
          c.closePath();
        }, 0);
      }, 0, false, 0.03);
    }

    // ── Lanes: every second one goes the other way
    const [lane, gap] = [S * 0.78, S * 1.24];
    const strong = brights.map((color) => toned(look, color, night ? 0.54 : 0.46));
    const lanesUp = Math.ceil(h / lane) + 1;
    const span = Math.ceil(w / gap) + 2;
    const heightAt = (x: number, j: number) => (j + (scene[2] - 0.5) * 0.7) * lane + Math.sin(x * 1.7 + j * 1.3 + scene[3] * 6) * S * 0.07;

    interface Ride {
      x: number;
      y: number;
      i: number;
      j: number;
      way: 1 | -1;
      own: readonly number[];
      jam: boolean;
      crash: boolean;
      tilt: number;
    }
    const rides: Ride[] = [];
    const extras: { x: number; y: number; kind: 'lantern' | 'shop'; way: number; own: readonly number[] }[] = [];
    for (let j = -lanesUp; j <= lanesUp; j++) for (let i = -span; i <= span; i++) {
      const own = rolls(place(2, i, j), 70);
      const way = wrap(j, 2) ? -1 : 1;
      const slot = i + (wrap(j, 2) ? 0.42 : 0) + scene[4] - 0.5;
      const x = (slot + (own[0] - 0.5) * 0.1) * gap;
      const y = heightAt(x, j);
      const role = wrap(i * 2 + j * 5 + Math.floor(scene[5] * 9), 9);
      if (role === 4) {
        extras.push({ x, y, kind: 'shop', way, own });
        continue;
      }
      // Roles 1 and 3 are always neighbours: they come from both sides and crash, or neither is there.
      const crash = role === 1 || role === 3;
      const jam = role === 6 || role === 8;
      const side: 1 | -1 = role === 1 ? 1 : -1;
      // Gaps are spread evenly, and the middle of the picture is never empty.
      const middle = Math.abs(j) < 1 && (crash ? Math.abs(slot + side / 2) < 1.05 : Math.abs(slot) < 0.75);
      const wait = crash ? rolls(place(3, role === 1 ? i : i - 1, j), 1)[0] : (((i * 0.618 + j * 0.414 + scene[9]) % 1) + 1) % 1 * 0.7 + own[1] * 0.3;
      if (wait > traffic && !middle) continue;
      rides.push({ x: crash ? x + side * S * 0.11 : x, y: crash ? y - side * S * 0.03 : y, i, j, way: crash ? side : way, own, jam, crash, tilt: crash ? 0.1 : (own[2] - 0.5) * 0.12 });
      if (role === (way > 0 ? 8 : 6)) extras.push({ x: x + way * S * 0.62, y, kind: 'lantern', way, own });
    }
    // Shadows on the roofs
    for (const { x, y, way, own } of rides) pen.at(x + S * 0.1, y + S * 0.42, S, (p) => patch(p, billow(own[3] * TAU), withAlpha(ink, night ? 0.4 : 0.2), [0, 0, 1, 1], 0, 10), 0, way < 0);

    // Small clouds mark the lanes.
    const puff = night ? light(look, wall, 0.3) : light(look, wall, 0.75);
    const dash = S * 0.42;
    for (let j = -lanesUp; j <= lanesUp; j++) for (let i = -Math.ceil(w / dash) - 2; i <= Math.ceil(w / dash) + 2; i++) {
      const x = (i + scene[8]) * dash;
      pen.at(x, (heightAt(x, j) + heightAt(x, j + 1)) / 2 + S * 0.07, S, (p) => p.form(puff, (c) => {
        c.moveTo(-0.1, 0.02);
        c.bezierCurveTo(-0.13, -0.02, -0.08, -0.04, -0.055, -0.025);
        c.bezierCurveTo(-0.04, -0.06, 0.02, -0.06, 0.03, -0.03);
        c.bezierCurveTo(0.07, -0.05, 0.13, -0.01, 0.1, 0.02);
        c.closePath();
      }, 0));
    }

    const inkLine = night ? light(look, wall, 0.7) : pale;
    const workshop = (x: number, y: number, own: readonly number[]) => pen.at(x, y + S * 0.16, S, (p) => {
      // Mending on a roof
      const stone = light(look, wall, night ? 0.2 : 0.5);
      p.box(stone, -0.4, 0, 0.8, 0.34, 0.01);
      p.box(roofs[0], -0.43, -0.03, 0.86, 0.05, 0.01);
      for (const k of [-1, 0, 1]) p.form(deep(look, stone, 0.6), (c) => {
        c.moveTo(k * 0.23 - 0.07, 0.34);
        c.lineTo(k * 0.23 - 0.07, 0.16);
        c.quadraticCurveTo(k * 0.23, 0.05, k * 0.23 + 0.07, 0.16);
        c.lineTo(k * 0.23 + 0.07, 0.34);
        c.closePath();
      }, 0);
      const wood = near(look, 26, 0.4);
      for (const s of [-0.36, 0.12]) p.box(wood, s, -0.46, 0.03, 0.44, 0.006);
      p.box(wood, -0.38, -0.47, 0.55, 0.03, 0.006);
      const dye = dyeOf(own);
      const hung: Sheet = (u, v) => [-0.31 + u * 0.4 + Math.sin(v * 5) * 0.006, -0.445 + v * 0.36 + Math.sin(u * 8) * 0.008];
      patch(p, hung, dye.border, [0, 0, 1, 1], p.rim, 6);
      patch(p, hung, dye.field, [0.08, 0.1, 0.92, 0.9], 0, 6);
      inlay(p, hung, dye.one, gridOf(3, 3).map((c) => starAt(0.1 + c.a * 0.8, 0.12 + c.b * 0.76, 0.11, 0.11, 8, 0.7)));
      // The hole, and a needle with a long thread
      p.poly(dusk, [[-0.02, -0.19], [0.0, -0.215], [0.015, -0.25], [0.035, -0.225], [0.065, -0.235], [0.06, -0.2], [0.085, -0.17], [0.055, -0.16], [0.05, -0.13], [0.025, -0.15], [-0.005, -0.145]], 0.008);
      for (const [a, b] of [[-0.045, -0.24], [0.07, -0.26], [0.075, -0.145]]) p.line(pale, 0.01, [a, b], [a + 0.025, b + 0.025]);
      const wear = wearOf(look, own.slice(30), stone);
      p.at(0.27, -0.025, 0.4, (q) => drawPerson(q, { ...wear, skirt: false, child: false }, posed(SIT, { face: -1, arms: [[[-0.14, -0.32], [-0.28, -0.4]], [[0.1, -0.28], [-0.05, -0.26]]] }), {
        mood: 'closed',
        head: (r) => HATS.wrap(r, pick(brights, own[44]), pale),
        held: [(r) => {
          r.line(lerpColor(ink, pale, 0.75), 0.018, [-0.1, 0.05], [0.04, -0.03]);
          r.curve(near(look, 8, 0.52), 0.012, [[0.04, -0.03], [0.16, 0.12], [0.1, 0.26]]);
        }, null],
      }), 0, false, 0.02);
      for (const [k, s] of [[0, 0.36], [1, 0.4]] as const) {
        const spool = pick(brights, own[45 + k]);
        p.box(spool, s - 0.02, -0.085, 0.034, 0.055, 0.004);
        for (const e of [-0.09, -0.036]) p.box(wood, s - 0.027, e, 0.048, 0.012, 0.002);
      }
    }, 0, own[5] < 0.5, 0.01);

    function dyeOf(own: readonly number[]): Dye {
      const field = distinct(wall, [pick(strong, own[4]), pick(strong, own[5]), ...strong], 85);
      const border = distinct(field, [pick(strong, own[6]), pick(strong, own[7]), ink, pale], 85);
      const one = distinct(field, [own[8] < 0.5 ? pale : near(look, 46, 0.78), pale, ink], 110);
      return { field, border, one, two: distinct(border, [near(look, 46, 0.76), pale, ink], 95), three: distinct(one, [border, pick(strong, own[9]), ink], 85) };
    }

    const travel = ({ x, y, i, j, way, own, jam, crash, tilt }: Ride) => pen.at(x, y, S, (p) => {
      const sheet = billow(own[3] * TAU, crash ? 1 : 0);
      const code = wrap(i * 3 + j * 4 + Math.floor(scene[6] * WEAVES.length), WEAVES.length);
      if (!jam && !crash) for (const [k, long] of [[0.15, 0.2], [0.5, 0.28], [0.85, 0.16]]) p.line(inkLine, 0.012, [-0.66 - long, (k - 0.5) * DEEP], [-0.64, (k - 0.5) * DEEP - 0.01]);
      drawCarpet(p, sheet, code, dyeOf(own), fineness, own, crash ? 1 : 0);
      const paint = (k: number) => toned(look, pick(brights, (own[10] + k * 0.29) % 1), 0.58);
      const seat = (u: number, v = 0.5): Dot => sheet(u, v);
      const drawPart: { u: number; draw: () => void }[] = [];
      const trip: Trip = {
        look,
        sky: wall,
        own: own.slice(11),
        paint,
        mood: jam || crash ? 'sour' : 'smile',
        person: (k, u, stance, { child = false, size = 1, hat = 'none', v, ...more } = {}) => drawPart.push({ u, draw: () => {
          const roll = own.slice(14 + k * 12, 14 + (k + 1) * 12);
          const wear = wearOf(look, roll, wall);
          const accent = distinct(wear.top, [paint(k), paint(k + 1), pale], 80);
          p.at(...seat(u, v), 0.4 * size, (q) => {
            // A scarf in the wind
            if (!jam && hat !== 'veil') q.limb(accent, [[0, -0.43], [-0.16, -0.46], [-0.28, -0.4], [-0.4, -0.45]], [0.024, 0.03, 0.028, 0.02]);
            drawPerson(q, { ...wear, skirt: false, child, style: hat === 'veil' || (hat === 'wrap' && wear.style < 6) ? 0 : wear.style }, crash && stance === STEER ? RAISE : stance, {
              ...more,
              back: hat === 'veil' ? (r) => r.blob(accent, [[-0.1, -0.12], [0.0, -0.22], [0.1, -0.12], [0.1, 0.06], [0.02, 0.1], [-0.16, 0.22], [-0.24, 0.16], [-0.12, 0.02]]) : undefined,
              head: (r) => {
                if (hat === 'wrap') HATS.wrap(r, accent, distinct(accent, [pale, ink], 80));
                else if (hat === 'cap') {
                  r.box(accent, -0.062, -0.105, 0.124, 0.075, [0.03, 0.03, 0.005, 0.005]);
                  r.line(distinct(accent, [pale, ink], 80), 0.013, ...Array.from({ length: 7 }, (_, n): Dot => [-0.054 + n * 0.018, -0.052 - (n % 2) * 0.018]));
                } else if (hat === 'veil') r.form(accent, (c) => {
                  c.moveTo(-0.076, 0.07);
                  c.bezierCurveTo(-0.12, -0.13, 0.12, -0.13, 0.076, 0.07);
                  c.quadraticCurveTo(0.07, -0.045, 0, -0.046);
                  c.quadraticCurveTo(-0.07, -0.045, -0.076, 0.07);
                });
                more.head?.(r);
              },
            });
          }, 0, false, 0.021);
        } }),
        load: (u, size, draw, v) => drawPart.push({ u, draw: () => p.at(...seat(u, v), size, draw, 0, false, 0.012 / size) }),
      };
      TRIPS[wrap(i * 5 + j * 3 + Math.floor(scene[7] * TRIPS.length), TRIPS.length)](trip);
      drawPart.sort((a, b) => a.u - b.u);
      for (const part of drawPart) part.draw();
      if (crash && way > 0) {
        for (let k = 0; k < 6; k++) {
          const [tx, ty] = polar(0.16 + own[60 + (k % 6)] * 0.2, -2.7 + k * 0.45, 0.5, -0.12);
          p.at(tx, ty, 1, (q) => {
            const color = paint(k);
            q.ball(near(look, 46, 0.74), 0, 0, 0.018, 0.018, 0, 0.007);
            q.poly(color, [[-0.014, 0.014], [0.014, 0.014], [0.03, 0.085], [-0.03, 0.085]], 0.008);
          }, own[60 + k] * 5);
        }
        star(p, near(look, 48, 0.8), 0.5, -0.06, 0.07, 0.01);
      }
    }, tilt * way, way < 0, 0.01);

    const signal = (x: number, y: number, way: number, own: readonly number[]) => pen.at(x, y, S, (p) => {
      const iron = lerpColor(ink, pale, 0.2);
      p.line(iron, 0.022, [0.05, 0.6], [0.05, -0.42]);
      p.curve(iron, 0.02, [[0.05, -0.42], [0.0, -0.5], [-0.1, -0.46]]);
      p.disc(withAlpha(near(look, 5, 0.6), 0.32), -0.1, -0.29, 0.17);
      p.at(-0.1, -0.16, 0.28, (q) => lantern(q, near(look, 5, 0.58), near(look, 46, 0.7)), 0, false, 0.036);
      p.at(0.05, 0.06, 0.17, (q) => lantern(q, lerpColor(ink, near(look, 130, 0.5), 0.45), iron), 0, false, 0.05);
      for (const a of [-2.8, -2.2, -1.6, -0.9]) p.line(near(look, 48, 0.82), 0.012, polar(0.2, a, -0.1, -0.29), polar(0.26 + own[6] * 0.02, a, -0.1, -0.29));
    }, 0, way < 0, 0.01);

    const all: { y: number; draw: () => void }[] = [
      ...rides.map((ride) => ({ y: ride.y, draw: () => travel(ride) })),
      ...extras.map(({ x, y, kind, way, own }) => ({ y: kind === 'shop' ? y - 0.001 : y + 0.002, draw: () => (kind === 'shop' ? workshop(x, y, own) : signal(x, y, way, own)) })),
    ].sort((a, b) => a.y - b.y);
    for (const { draw } of all) draw();
    ctx.restore();
  },
};
