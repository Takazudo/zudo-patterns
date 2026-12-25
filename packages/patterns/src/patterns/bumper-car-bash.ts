import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'carSize', label: 'Car Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bumps', label: 'Bumps', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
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
  cap: (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-0.072, -0.02);
      c.bezierCurveTo(-0.08, -0.11, 0.08, -0.11, 0.072, -0.02);
      c.closePath();
    });
    pen.limb(trim, [[0.02, -0.022], [0.12, -0.014]], [0.012, 0.009]);
  },
  party: (pen, color, trim) => {
    pen.poly(color, [[-0.052, -0.05], [0.052, -0.05], [0.008, -0.19]]);
    pen.line(trim, 0.014, [-0.032, -0.085], [0.042, -0.07]);
    pen.line(trim, 0.014, [-0.014, -0.125], [0.028, -0.115]);
    pen.ball(trim, 0.008, -0.19, 0.022);
  },
  crown: (pen, color, trim) => {
    pen.poly(color, [[-0.062, -0.04], [-0.074, -0.13], [-0.036, -0.09], [0, -0.145], [0.036, -0.09], [0.074, -0.13], [0.062, -0.04]]);
    for (const x of [-0.034, 0, 0.034]) pen.disc(trim, x, -0.062, 0.009);
  },
  chef: (pen, color) => {
    for (const [x, y, r] of [[-0.045, -0.125, 0.042], [0.045, -0.125, 0.042], [0, -0.145, 0.05]] as const) pen.ball(color, x, y, r);
    pen.box(color, -0.056, -0.115, 0.112, 0.075, 0.008);
    pen.disc(color, 0, -0.12, 0.05, 0.03);
  },
} satisfies Record<string, Hat>;

const STAND: Stance = {
  hip: [0, -0.46],
  neck: [0, -0.78],
  legs: [[[-0.045, -0.24], [-0.05, -0.036]], [[0.045, -0.24], [0.05, -0.036]]],
  arms: [[[-0.14, -0.62], [-0.1, -0.47]], [[0.14, -0.62], [0.1, -0.47]]],
  face: 0,
};

/** A stance made from another one */
const posed = (base: Stance, change: Partial<Stance>): Stance => ({ ...base, ...change });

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

/** Animal heads with a radius of about 1, seen from the front */
type Beast = (pen: Pen, color: string, trim: string, mood?: Mood) => void;

/** Eyes and cheeks for an animal head */
function beastFace(pen: Pen, color: string, mood: Mood | undefined, gap: number, y: number, r = 0.13) {
  const { look } = pen;
  const line = contrastRatio(color, look.ink) >= 1.9 ? look.ink : look.pale;
  if (pen.pixel < 5) return line;
  for (const s of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.1, s * gap, y, r * 1.3, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'sour') pen.line(line, 0.14, [s * gap - r * 1.3, y], [s * gap + r * 1.3, y]);
    else pen.disc(line, s * gap, y, r, r * 1.25);
  }
  return line;
}

/** Pale snout with a nose and a mouth */
function beastSnout(pen: Pen, color: string, mood: Mood | undefined, y: number, rx: number, ry: number) {
  const { look } = pen;
  const pad = light(look, color, 0.62);
  pen.disc(pad, 0, y, rx, ry);
  const line = contrastRatio(pad, look.ink) >= 1.9 ? look.ink : look.pale;
  pen.disc(line, 0, y - ry * 0.45, rx * 0.3, ry * 0.26);
  if (mood === 'open') pen.disc(line, 0, y + ry * 0.35, rx * 0.24, ry * 0.34);
  else pen.curve(line, 0.09, [[-rx * 0.42, y + ry * 0.24], [-rx * 0.16, y + ry * 0.42], [0, y + ry * 0.06], [rx * 0.16, y + ry * 0.42], [rx * 0.42, y + ry * 0.24]]);
}
const BEASTS = {
  bear: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.ball(color, s * 0.72, -0.72, 0.36);
      pen.disc(trim, s * 0.72, -0.72, 0.18);
    }
    pen.ball(color, 0, 0, 1, 0.94);
    beastFace(pen, color, mood, 0.4, -0.16, 0.12);
    beastSnout(pen, color, mood, 0.34, 0.46, 0.38);
  },
  dog: (pen, color, trim, mood) => {
    pen.ball(color, 0, 0, 0.88, 0.94);
    pen.disc(trim, 0.34, -0.24, 0.32, 0.36);
    for (const s of [-1, 1]) pen.blob(trim, [[s * 0.5, -0.84], [s * 1.0, -0.72], [s * 1.2, 0.1], [s * 0.98, 0.5], [s * 0.78, 0.02]]);
    beastFace(pen, color, mood, 0.34, -0.18, 0.13);
    beastSnout(pen, color, mood, 0.36, 0.5, 0.4);
    if (mood !== 'closed' && mood !== 'sour') pen.blob(near(pen.look, 8, 0.6), [[-0.02, 0.56], [0.24, 0.54], [0.26, 0.86], [0.1, 0.98], [-0.02, 0.84]], 0.05);
  },
} satisfies Record<string, Beast>;

/** Puts an animal head on a person: pass it as `head` */
const beastHead = (kind: Beast, color: string, trim: string, mood?: Mood) => (pen: Pen) => pen.at(0, -0.006, 0.1, (p) => kind(p, color, trim, mood), 0, false, pen.rim * 10);
// ── Slanted view ─────────

/** How far floor depth and height are squeezed when seen from above at a slant */
const DEPTH = 0.62;
const RISE = 0.82;

/** Something solid that presses into a rubber rim: outward direction and distance, in car lengths */
interface Wall {
  x: number;
  y: number;
  far: number;
}
/** Plan of a car: a superellipse whose nose and tail can be narrower. The nose is at +0.5. */
interface Plan {
  wide: number;
  square: number;
  nose: number;
  tail: number;
}
const planAt = ({ wide, square, nose, tail }: Plan, turn: number, size = 1): Dot => {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const a = Math.sign(c) * Math.abs(c) ** (2 / square) * 0.5;
  const taper = a > 0 ? mix(1, nose, a * 2) : mix(1, tail, -a * 2);
  return [a * size, Math.sign(s) * Math.abs(s) ** (2 / square) * wide * 0.5 * taper * size];
};
/** How far the plan reaches towards a world direction */
const reachOf = (plan: Plan, heading: number, toward: number) => {
  let far = 0;
  for (let i = 0; i < 24; i++) {
    const [a, b] = planAt(plan, (i / 24) * TAU);
    far = Math.max(far, a * Math.cos(toward - heading) + b * Math.sin(toward - heading));
  }
  return far;
};

/** Draws in car coordinates: `a` forward, `b` to the side, `z` up */
interface Rig {
  pen: Pen;
  at: (a: number, b: number, z: number) => Dot;
  /** Sine of the heading: positive when the car comes towards us */
  toUs: number;
  paint: string;
  trim: string;
  chrome: string;
}
interface Part {
  a: number;
  b: number;
  draw: () => void;
}
interface Design {
  plan: Plan;
  /** Height of the body above the rim */
  high: number;
  skirt?: 'round' | 'boxy';
  marks?: (rig: Rig, on: (turn: number, up: number) => Dot) => void;
  parts: (rig: Rig) => Part[];
}

const lamp = ({ pen, at, chrome }: Rig, a: number, b: number, z: number, r = 0.062): Part => ({
  a,
  b,
  draw: () => {
    const [x, y] = at(a, b, z);
    pen.ball(chrome, x, y, r);
    pen.disc(light(pen.look, near(pen.look, 48, 0.86), 0.4), x, y, r * 0.66);
  },
});
const eyeball = ({ pen, at }: Rig, a: number, b: number, z: number, r = 0.075): Part => ({
  a,
  b,
  draw: () => {
    const [x, y] = at(a, b, z);
    const [px, py] = at(a + r * 0.55, b, z);
    pen.ball(pen.look.pale, x, y, r);
    pen.disc(pen.look.ink, mix(x, px, 0.7), mix(y, py, 0.7), r * 0.5);
  },
});
const slab = ({ pen, at }: Rig, color: string, points: readonly (readonly [number, number, number])[]): Part => ({
  a: points[0][0],
  b: points[0][1],
  draw: () => pen.poly(color, points.map(([a, b, z]) => at(a, b, z))),
});
const grille = ({ pen, at, chrome }: Rig, a: number, wide: number, z: number): Part => ({
  a: a + 0.02,
  b: 0,
  draw: () => {
    pen.poly(chrome, [at(a, -wide, z - 0.05), at(a, wide, z - 0.05), at(a - 0.03, wide * 0.86, z + 0.06), at(a - 0.03, -wide * 0.86, z + 0.06)]);
    for (let i = -2; i <= 2; i++) pen.line(deep(pen.look, chrome, 0.7), 0.012, at(a, i * wide * 0.33, z - 0.04), at(a - 0.03, i * wide * 0.3, z + 0.05));
  },
});

const DESIGNS: readonly Design[] = [
  // Fifties cruiser with tail fins
  {
    plan: { wide: 0.76, square: 3, nose: 0.86, tail: 0.9 },
    high: 0.17,
    marks: ({ pen, at, trim }) => {
      for (const s of [-1, 1]) pen.poly(trim, [at(0.42, s * 0.05, 0.3), at(0.16, s * 0.16, 0.335), at(0.16, s * 0.06, 0.34)], 0);
    },
    parts: (rig) => [
      ...[-1, 1].flatMap((s): Part[] => [
        slab(rig, rig.trim, [[-0.02, s * 0.29, 0.27], [-0.5, s * 0.33, 0.6], [-0.56, s * 0.33, 0.44], [-0.44, s * 0.3, 0.22]]),
        lamp(rig, -0.5, s * 0.33, 0.42, 0.05),
        lamp(rig, 0.4, s * 0.24, 0.24),
      ]),
      grille(rig, 0.44, 0.15, 0.2),
    ],
  },
  // Ladybird
  {
    plan: { wide: 0.86, square: 2.1, nose: 0.9, tail: 1 },
    high: 0.22,
    marks: ({ pen, at }, on) => {
      const dark = deep(pen.look, near(pen.look, 5, 0.3), 0.7);
      for (const [turn, up] of [[1.0, 0.5], [2.2, 0.35], [2.7, 0.75], [-1.0, 0.5], [-2.2, 0.35], [-2.7, 0.75], [1.6, 0.8], [-1.6, 0.8]]) pen.disc(dark, ...on(turn, up), 0.062, 0.046);
      pen.line(dark, 0.02, at(-0.4, 0, 0.26), at(-0.3, 0, 0.32));
    },
    parts: (rig) => [
      ...[-1, 1].flatMap((s): Part[] => [
        eyeball(rig, 0.36, s * 0.16, 0.34),
        {
          a: 0.34,
          b: s * 0.1,
          draw: () => {
            const { pen, at } = rig;
            pen.curve(pen.look.ink, 0.022, [at(0.34, s * 0.08, 0.38), at(0.42, s * 0.12, 0.52), at(0.5, s * 0.2, 0.56)]);
            pen.disc(pen.look.ink, ...at(0.5, s * 0.2, 0.56), 0.034);
          },
        },
      ]),
    ],
  },
  // Duck
  {
    plan: { wide: 0.8, square: 2.2, nose: 0.86, tail: 0.6 },
    high: 0.2,
    parts: (rig) => {
      const { pen, at, paint } = rig;
      const beak = near(pen.look, 24, 0.58);
      return [
        ...[-1, 1].map((s) => slab(rig, light(pen.look, paint, 0.3), [[0.12, s * 0.32, 0.3], [-0.16, s * 0.42, 0.38], [-0.4, s * 0.36, 0.42], [-0.24, s * 0.35, 0.22]])),
        slab(rig, paint, [[-0.4, -0.09, 0.28], [-0.56, 0, 0.5], [-0.4, 0.09, 0.28]]),
        {
          a: 0.36,
          b: 0,
          draw: () => {
            pen.limb(paint, [at(0.3, 0, 0.26), at(0.38, 0, 0.5)], [0.15, 0.13]);
            const [x, y] = at(0.36, 0, 0.6);
            const bill = () => pen.limb(beak, [at(0.44, 0, 0.56), at(0.62, 0, 0.52)], [0.085, 0.055]);
            if (rig.toUs < 0) bill();
            pen.ball(paint, x, y, 0.17, 0.16);
            if (rig.toUs >= 0) bill();
            for (const s of [-1, 1]) if (rig.toUs > -0.3) pen.disc(pen.look.ink, ...at(0.48, s * 0.1, 0.66), 0.024, 0.03);
          },
        },
      ];
    },
  },
  // Flying saucer
  {
    plan: { wide: 1, square: 2, nose: 1, tail: 1 },
    high: 0.15,
    marks: ({ pen, trim }, on) => {
      for (let i = 0; i < 12; i++) pen.disc(i % 2 ? trim : light(pen.look, near(pen.look, 48, 0.84), 0.4), ...on((i / 12) * TAU, 0.3), 0.038, 0.03);
    },
    parts: (rig) => [-1, 1].map((s): Part => ({
      a: 0.38,
      b: s * 0.12,
      draw: () => {
        const { pen, at, trim, chrome } = rig;
        pen.line(chrome, 0.026, at(0.34, s * 0.1, 0.28), at(0.44, s * 0.22, 0.52));
        pen.ball(trim, ...at(0.44, s * 0.22, 0.54), 0.045);
      },
    })),
  },
  // Racing car
  {
    plan: { wide: 0.7, square: 3.4, nose: 0.5, tail: 1 },
    high: 0.14,
    marks: ({ pen, at, trim }) => {
      for (const s of [-1, 1]) pen.poly(trim, [at(0.46, s * 0.02, 0.25), at(0.12, s * 0.03, 0.32), at(0.12, s * 0.1, 0.32), at(0.45, s * 0.06, 0.25)], 0);
    },
    parts: (rig) => [
      {
        a: -0.46,
        b: 0,
        draw: () => {
          const { pen, at, trim, chrome } = rig;
          for (const s of [-1, 1]) pen.line(chrome, 0.03, at(-0.44, s * 0.18, 0.26), at(-0.48, s * 0.18, 0.5));
          pen.poly(trim, [at(-0.38, -0.36, 0.5), at(-0.38, 0.36, 0.5), at(-0.56, 0.36, 0.56), at(-0.56, -0.36, 0.56)]);
        },
      },
      ...[-1, 1].flatMap((s): Part[] => [
        {
          a: -0.1,
          b: s * 0.36,
          draw: () => {
            const { pen, at, chrome } = rig;
            for (const z of [0.2, 0.26]) pen.limb(chrome, [at(0.16, s * 0.33, z), at(-0.4, s * 0.38, z)], [0.022, 0.026]);
          },
        },
        lamp(rig, 0.4, s * 0.15, 0.22, 0.05),
      ]),
    ],
  },
  // Bath tub with foam
  {
    plan: { wide: 0.78, square: 2.7, nose: 0.94, tail: 0.94 },
    high: 0.24,
    marks: ({ pen, trim }, on) => {
      for (let i = 0; i < 10; i++) pen.disc(trim, ...on((i / 10) * TAU + 0.2, 0.18), 0.034);
    },
    parts: (rig) => {
      const { pen, at, chrome, paint } = rig;
      const foam = light(pen.look, paint, 0.82);
      return [
        {
          a: 0.42,
          b: 0,
          draw: () => {
            pen.limb(chrome, [at(0.4, 0, 0.3), at(0.4, 0, 0.56), at(0.26, 0, 0.54)], [0.03, 0.032, 0.026]);
            for (const s of [-1, 1]) {
              pen.line(chrome, 0.03, at(0.4, 0, 0.42), at(0.4, s * 0.13, 0.42));
              pen.disc(near(pen.look, s > 0 ? 5 : 215, 0.55), ...at(0.4, s * 0.14, 0.42), 0.036);
            }
          },
        },
        ...[[-0.3, 0.26, 0.085], [-0.1, 0.33, 0.07], [0.18, 0.28, 0.08], [-0.34, -0.2, 0.08], [0.1, -0.32, 0.07], [0.24, -0.22, 0.07]].map(([a, b, r]): Part => ({
          a,
          b,
          draw: () => {
            const [x, y] = at(a, b, 0.36);
            pen.ball(foam, x, y, r);
            pen.arc(light(pen.look, near(pen.look, 200, 0.7), 0.4), 0.014, x, y, r * 0.55, 3.4, 5);
          },
        })),
      ];
    },
  },
  // Shark
  {
    plan: { wide: 0.72, square: 2.1, nose: 0.62, tail: 0.5 },
    high: 0.2,
    marks: ({ pen, at }) => {
      for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.line(deep(pen.look, near(pen.look, 205, 0.5), 0.5), 0.018, at(0.14 - i * 0.06, s * 0.27, 0.29), at(0.13 - i * 0.06, s * 0.33, 0.2));
    },
    parts: (rig) => {
      const { pen, at, paint } = rig;
      return [
        slab(rig, paint, [[-0.3, 0, 0.32], [-0.46, 0, 0.66], [-0.52, 0, 0.3]]),
        slab(rig, paint, [[-0.42, 0, 0.26], [-0.7, 0.1, 0.52], [-0.56, 0, 0.26], [-0.7, -0.1, 0.4]]),
        ...[-1, 1].flatMap((s): Part[] => [eyeball(rig, 0.3, s * 0.17, 0.33, 0.055), slab(rig, paint, [[0.06, s * 0.32, 0.2], [-0.2, s * 0.6, 0.2], [-0.1, s * 0.34, 0.2]])]),
        {
          a: 0.46,
          b: 0,
          draw: () => {
            if (rig.toUs < -0.2) return;
            const mouth = [-1, -0.5, 0, 0.5, 1].map((s): Dot => at(0.47 - Math.abs(s) * 0.12, s * 0.2, 0.19));
            pen.curve(pen.look.ink, 0.075, mouth);
            for (let i = 0; i < 4; i++) {
              const [m, n] = [mouth[i], mouth[i + 1]];
              for (const t of [0.25, 0.75]) pen.poly(pen.look.pale, [[mix(m[0], n[0], t - 0.2), mix(m[1], n[1], t - 0.2) - 0.03], [mix(m[0], n[0], t + 0.2), mix(m[1], n[1], t + 0.2) - 0.03], [mix(m[0], n[0], t), mix(m[1], n[1], t) + 0.03]], 0);
            }
          },
        },
      ];
    },
  },
  // Pig
  {
    plan: { wide: 0.88, square: 2.3, nose: 0.9, tail: 0.94 },
    high: 0.23,
    parts: (rig) => {
      const { pen, at, paint } = rig;
      const pink = light(pen.look, paint, 0.35);
      return [
        {
          a: -0.5,
          b: 0,
          draw: () => {
            const [x, y] = at(-0.52, 0, 0.36);
            pen.curve(deep(pen.look, paint, 0.2), 0.04, Array.from({ length: 9 }, (_, i): Dot => polar(0.1 - i * 0.01, i * 0.9 + 1, x, y)));
          },
        },
        ...[-1, 1].flatMap((s): Part[] => [
          slab(rig, pink, [[0.24, s * 0.12, 0.38], [0.24, s * 0.34, 0.6], [0.26, s * 0.36, 0.3]]),
          { a: 0.4, b: s * 0.2, draw: () => pen.disc(pen.look.ink, ...at(0.38, s * 0.2, 0.33), 0.03, 0.036) },
        ]),
        {
          a: 0.52,
          b: 0,
          draw: () => {
            const [x, y] = at(0.48, 0, 0.27);
            pen.ball(pink, x, y, 0.13, 0.1);
            if (rig.toUs > -0.3) for (const s of [-1, 1]) pen.disc(deep(pen.look, paint, 0.6), x + s * 0.045, y, 0.022, 0.034);
          },
        },
      ];
    },
  },
  // Toy boat with a paddle funnel
  {
    plan: { wide: 0.76, square: 2.3, nose: 0.3, tail: 0.9 },
    high: 0.2,
    marks: ({ pen, trim }, on) => {
      const steps = Array.from({ length: 25 }, (_, i): Dot => on((i / 24) * TAU, 0.2));
      pen.curve(trim, 0.045, steps, true);
    },
    parts: (rig) => {
      const { pen, at, trim, chrome } = rig;
      return [
        {
          a: -0.42,
          b: 0,
          draw: () => {
            pen.limb(trim, [at(-0.4, 0, 0.3), at(-0.4, 0, 0.62)], [0.08, 0.08]);
            pen.disc(deep(pen.look, trim, 0.6), ...at(-0.4, 0, 0.66), 0.062, 0.036);
            for (const [k, r] of [[0, 0.05], [1, 0.07], [2, 0.055]]) pen.disc(withAlpha(pen.look.pale, 0.75), ...at(-0.46 - k * 0.1, k * 0.04, 0.78 + k * 0.1), r);
          },
        },
        ...[-1, 1].map((s): Part => ({
          a: 0.1,
          b: s * 0.36,
          draw: () => {
            pen.ball(pen.look.pale, ...at(0.06, s * 0.35, 0.22), 0.085, 0.085);
            for (let i = 0; i < 4; i++) pen.arc(near(pen.look, 8, 0.52), 0.05, ...at(0.06, s * 0.35, 0.22), 0.062, i * 1.571, i * 1.571 + 0.7);
            pen.disc(deep(pen.look, trim, 0.4), ...at(0.06, s * 0.35, 0.22), 0.03);
          },
        })),
        lamp({ ...rig, chrome }, 0.42, 0, 0.32, 0.05),
      ];
    },
  },
  // Rocket with a pointed nose and flames
  {
    plan: { wide: 0.66, square: 2.2, nose: 0.3, tail: 0.86 },
    high: 0.2,
    marks: ({ pen, at, trim }) => pen.poly(trim, [at(0.48, 0, 0.24), at(0.24, -0.16, 0.28), at(0.24, 0, 0.35), at(0.24, 0.16, 0.28)], 0),
    parts: (rig) => {
      const { pen, at, trim } = rig;
      return [
        ...[-1, 1].map((s) => slab(rig, trim, [[-0.18, s * 0.28, 0.2], [-0.52, s * 0.52, 0.24], [-0.44, s * 0.24, 0.24]])),
        {
          a: -0.54,
          b: 0,
          draw: () => {
            for (const [size, hue, level] of [[1, 12, 0.56], [0.6, 48, 0.8]]) pen.blob(near(pen.look, hue, level), [at(-0.46, -0.14 * size, 0.2), at(-0.6 - 0.1 * size, -0.09 * size, 0.24), at(-0.52 - 0.32 * size, 0, 0.26), at(-0.6 - 0.1 * size, 0.09 * size, 0.24), at(-0.46, 0.14 * size, 0.2)], 0);
          },
        },
        slab(rig, trim, [[-0.28, 0, 0.36], [-0.54, 0, 0.66], [-0.5, 0, 0.28]]),
      ];
    },
  },
];

// ── Riders ─────────

/** Seated: only the part above the hip is seen */
const DRIVE: Stance = { ...STAND, arms: [[[-0.15, -0.6], [-0.06, -0.54]], [[0.15, -0.6], [0.06, -0.54]]] };
const HOORAY: Stance = posed(DRIVE, { arms: [[[-0.19, -0.86], [-0.17, -1.04]], [[0.19, -0.88], [0.24, -1.05]]] });
const HOLD: Stance = posed(DRIVE, { arms: [[[-0.15, -0.6], [-0.05, -0.54]], [[0.19, -0.72], [0.2, -0.88]]] });
const FRIGHT: Stance = posed(DRIVE, { arms: [[[-0.18, -0.68], [-0.1, -0.84]], [[0.18, -0.68], [0.1, -0.84]]] });

interface Cast {
  wear: Wear;
  accent: string;
  other: string;
  own: readonly number[];
}
/** One or two on the seat, one unit tall, with the hip at y = -0.46 */
type Crew = readonly ((pen: Pen, cast: Cast, face: number) => void)[];

const seated = (stance: Stance, more: (cast: Cast, look: Look) => Extras = () => ({}), change: (cast: Cast, look: Look) => Partial<Wear> = () => ({})) => (pen: Pen, cast: Cast, face: number) =>
  drawPerson(pen, { ...cast.wear, skirt: false, child: false, ...change(cast, pen.look) }, { ...stance, face }, more(cast, pen.look));

const dogRider = (tone: number, up: boolean) => (pen: Pen, { accent }: Cast) => {
  const { look } = pen;
  const coat = lerpColor(near(look, 30, tone), look.pale, 0.2);
  for (const s of [-1, 1]) pen.limb(coat, [[s * 0.07, -0.66], [s * 0.14, -0.62], [s * (up ? 0.16 : 0.06), up ? -0.86 : -0.54]], [0.045, 0.04, 0.036]);
  pen.blob(coat, [[-0.1, -0.44], [-0.1, -0.68], [0, -0.78], [0.1, -0.68], [0.1, -0.44]]);
  pen.limb(accent, [[-0.075, -0.74], [0, -0.715], [0.075, -0.74]], [0.02, 0.022, 0.02]);
  pen.at(0, -0.86, 0.13, (p) => BEASTS.dog(p, coat, deep(look, coat, 0.5), up ? 'open' : 'smile'), up ? -0.12 : 0.08, false, 0.12);
};
const heart = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
});

const JUDGE: Crew = [seated(HOLD, (_, look) => ({
  mood: 'sour',
  torso: (p) => p.poly(look.pale, [[-0.03, 0.0], [0.03, 0.0], [0.045, 0.12], [-0.045, 0.12]]),
  head: (p) => {
    const wig = lerpColor(look.ink, look.pale, 0.94);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) p.ball(wig, s * (0.07 + i * 0.004), -0.03 + i * 0.04, 0.026, 0.022);
    p.form(wig, (c) => {
      c.moveTo(-0.078, -0.02);
      c.bezierCurveTo(-0.09, -0.12, 0.09, -0.12, 0.078, -0.02);
      c.quadraticCurveTo(0, -0.06, -0.078, -0.02);
    });
  },
  held: [null, (p) => {
    const wood = near(look, 26, 0.4);
    p.limb(wood, [[0, 0.03], [0.02, -0.15]], [0.013, 0.013]);
    p.at(0.02, -0.17, 1, (q) => q.box(wood, -0.07, -0.04, 0.14, 0.08, 0.015), 0.12);
  }],
}), (_, look) => ({ top: lerpColor(look.ink, look.pale, 0.12), cloth: 0, style: 0 }))];

const CHEF: Crew = [seated(HOLD, (_, look) => ({
  mood: 'open',
  head: (p) => HATS.chef(p, look.pale),
  torso: (p) => {
    for (const s of [-1, 1]) for (const y of [0.08, 0.16, 0.24]) p.disc(look.ink, s * 0.03, y, 0.009);
  },
  held: [null, (p) => {
    // Soup on its way out of the pan
    const steel = lerpColor(look.ink, look.pale, 0.5);
    p.limb(steel, [[0, 0.03], [0.05, -0.06]], [0.013, 0.013]);
    p.box(steel, 0.02, -0.14, 0.17, 0.085, [0.01, 0.01, 0.035, 0.035]);
    p.blob(near(look, 14, 0.56), [[0.03, -0.14], [0.06, -0.23], [0.1, -0.17], [0.16, -0.26], [0.18, -0.14]]);
    for (const [x, y] of [[0.02, -0.27], [0.22, -0.25], [0.11, -0.29]]) p.ball(near(look, 14, 0.56), x, y, 0.017);
  }],
}), (_, look) => ({ top: light(look, look.pale, 1), cloth: 0 }))];

const DATE: Crew = [
  seated(posed(DRIVE, { neck: [0.03, -0.77] }), ({ accent }, look) => ({ mood: 'closed', torso: (p) => p.poly(accent, [[-0.05, 0.02], [0.05, 0.05], [0.05, 0.0], [-0.05, 0.06]]), head: (p) => {
    heart(p, near(look, 352, 0.56), 0.1, -0.17, 0.032);
    heart(p, near(look, 352, 0.62), 0.03, -0.25, 0.022);
  } }), () => ({ style: 1 })),
  seated(posed(HOLD, { neck: [-0.03, -0.77] }), (_, look) => ({ mood: 'smile', held: [null, (p) => {
    p.line(near(look, 120, 0.5), 0.014, [0, 0.05], [0.01, -0.1]);
    for (let k = 0; k < 6; k++) p.ball(near(look, 352, 0.6), ...polar(0.032, k * 1.047, 0.01, -0.12), 0.022);
    p.disc(near(look, 48, 0.8), 0.01, -0.12, 0.02);
  }] }), () => ({ style: 2 })),
];

const CREWS: readonly Crew[] = [
  JUDGE,
  [dogRider(0.62, false), dogRider(0.36, true)],
  CHEF,
  DATE,
  // Grandmother who loves it
  [seated(HOORAY, ({ accent }) => ({ mood: 'open', head: (p) => {
    p.line(p.look.ink, 0.01, [-0.05, 0], [0.05, 0]);
    for (const s of [-1, 1]) p.ball(accent, s * 0.028, 0.005, 0.021);
  } }), (_, look) => ({ hair: lerpColor(look.ink, look.pale, 0.86), style: 3 }))],
  // Astronaut
  [seated(DRIVE, ({ accent }, look) => ({ head: (p) => {
    p.ball(look.pale, 0, -0.005, 0.1);
    p.ball(deep(look, accent, 0.45), 0.004, 0.002, 0.072, 0.058);
    p.disc(withAlpha(look.pale, 0.7), -0.026, -0.022, 0.02, 0.012, -0.5);
  }, torso: (p) => p.box(accent, -0.04, 0.09, 0.08, 0.06, 0.01) }), (_, look) => ({ top: look.pale, cloth: 0, style: 0 }))],
  // Pirate with a parrot
  [seated(DRIVE, ({ accent }, look) => ({ head: (p) => {
    p.blob(lerpColor(look.ink, look.pale, 0.12), [[-0.15, -0.05], [-0.09, -0.13], [0, -0.16], [0.09, -0.13], [0.15, -0.05], [0, -0.035]]);
    p.curve(accent, 0.014, [[-0.13, -0.058], [0, -0.05], [0.13, -0.058]]);
    p.disc(look.ink, 0.024, 0.006, 0.02);
    p.line(look.ink, 0.009, [-0.06, -0.034], [0.06, 0.026]);
    p.at(0.14, 0.1, 0.15, (q) => drawBird(q, near(look, 130, 0.56), near(look, 8, 0.56)));
  } }), () => ({ cloth: 1, style: 6 }))],
  // Queen
  [seated(HOLD, (_, look) => ({ mood: 'closed', head: (p) => HATS.crown(p, near(look, 46, 0.74), near(look, 352, 0.5)), torso: (p) => {
    for (let k = -3; k <= 3; k++) p.ball(look.pale, k * 0.024, 0.03 - Math.abs(k) * 0.007, 0.018);
  } }), () => ({ style: 2 }))],
  // Octopus: it steers with all arms
  [(pen, { own }) => {
    const { look } = pen;
    const skin = near(look, pick([280, 350, 20], own[0]), 0.56);
    for (const s of [-1, 1]) for (let k = 0; k < 3; k++) {
      pen.limb(skin, [[s * 0.05, -0.6], [s * (0.17 + k * 0.03), -0.56 - k * 0.09], [s * (0.23 - k * 0.02), -0.7 - k * 0.11], [s * (0.3 - k * 0.05), -0.76 - k * 0.13]], [0.05, 0.036, 0.026, 0.012]);
    }
    pen.blob(skin, [[-0.1, -0.48], [-0.16, -0.72], [-0.1, -0.94], [0, -0.99], [0.1, -0.94], [0.16, -0.72], [0.1, -0.48]]);
    for (const s of [-1, 1]) {
      pen.ball(look.pale, s * 0.055, -0.78, 0.042);
      pen.disc(look.ink, s * 0.05, -0.775, 0.022);
    }
    pen.arc(look.ink, 0.012, 0, -0.7, 0.03, 0.2, 2.94);
  }],
  // Bored cat
  [(pen, { accent, own }) => {
    const { look } = pen;
    const coat = pick([near(look, 28, 0.6), lerpColor(look.ink, look.pale, 0.24), lerpColor(look.ink, look.pale, 0.88)], own[0]);
    pen.at(0, -0.42, 0.56, (p) => drawCat(p, coat, distinct(coat, [light(look, coat, 0.6), look.ink], 70), 'bored'));
    pen.limb(accent, [[-0.08, -0.72], [0, -0.7], [0.08, -0.72]], [0.018, 0.018, 0.018]);
  }],
  // Diver
  [seated(HOORAY, ({ accent }, look) => ({ head: (p) => {
    p.curve(accent, 0.02, [[0.07, 0.04], [0.1, 0], [0.095, -0.16]]);
    p.box(accent, -0.066, -0.032, 0.132, 0.062, 0.025);
    p.box(light(look, near(look, 200, 0.7), 0.3), -0.052, -0.02, 0.104, 0.038, 0.016, 0);
  } }), (_, look) => ({ top: lerpColor(look.ink, look.pale, 0.16), style: 0 }))],
  // Post on the loose
  [seated(FRIGHT, ({ accent }, look) => ({ mood: 'open', head: (p) => {
    HATS.cap(p, accent, look.ink);
    for (const [x, y, t] of [[-0.2, -0.14, -0.4], [0.18, -0.2, 0.3], [0.02, -0.26, 0.1], [0.27, -0.05, 0.8]]) p.at(x, y, 1, (q) => {
      q.box(look.pale, -0.045, -0.03, 0.09, 0.06, 0.004);
      q.line(deep(look, look.pale, 0.5), 0.007, [-0.04, -0.026], [0, 0.006], [0.04, -0.026]);
    }, t);
  } }))],
  // Masked wrestler
  [seated(HOORAY, ({ accent, other }, look) => ({ mood: 'open', head: (p) => {
    p.ball(accent, 0, -0.004, 0.071, 0.08);
    for (const s of [-1, 1]) p.poly(look.pale, [[s * 0.012, 0.006], [s * 0.05, -0.022], [s * 0.054, 0.016]], 0.006);
    p.poly(distinct(accent, [other, look.pale], 90), [[0, -0.075], [0.02, -0.04], [-0.02, -0.04]], 0);
    p.disc(look.ink, 0, 0.04, 0.018, 0.012);
  } }), () => ({ style: 0, cloth: 3 }))],
  // Two friends, one ice cream
  [
    seated(DRIVE, ({ accent }) => ({ mood: 'open', head: (p) => HATS.party(p, accent, p.look.pale) }), () => ({ child: true })),
    seated(HOLD, ({ accent }, look) => ({ mood: 'sour', held: [null, (p) => {
      p.poly(near(look, 32, 0.6), [[-0.03, -0.04], [0.03, -0.04], [0, 0.06]]);
      p.ball(accent, 0.09, -0.15, 0.045);
      p.line(accent, 0.012, [0.03, -0.09], [0.055, -0.11]);
    }] }), () => ({ child: true })),
  ],
  // Cactus in its pot
  [(pen, { accent }) => {
    const { look } = pen;
    const green = near(look, 130, 0.5);
    pen.limb(green, [[-0.02, -0.72], [-0.17, -0.72], [-0.18, -0.86]], [0.042, 0.042, 0.038]);
    pen.limb(green, [[0.02, -0.64], [0.17, -0.66], [0.17, -0.76]], [0.038, 0.038, 0.034]);
    pen.limb(green, [[0, -0.54], [0, -0.92]], [0.09, 0.08]);
    for (const [x, y] of [[-0.03, -0.96], [0.04, -0.93], [0, -0.66], [-0.04, -0.62], [0.05, -0.7]]) pen.line(look.pale, 0.01, [x - 0.012, y], [x + 0.012, y - 0.014]);
    for (const s of [-1, 1]) pen.disc(look.ink, s * 0.03, -0.82, 0.011, 0.014);
    pen.arc(look.ink, 0.009, 0, -0.795, 0.02, 0.2, 2.94);
    for (let k = 0; k < 5; k++) pen.ball(near(look, 340, 0.64), ...polar(0.03, k * 1.257, 0.03, -1.01), 0.022);
    pen.poly(accent, [[-0.12, -0.56], [0.12, -0.56], [0.09, -0.4], [-0.09, -0.4]]);
  }],
  // Bear with honey
  [seated(HOLD, ({ accent }, look) => ({ head: beastHead(BEASTS.bear, near(look, 26, 0.42), near(look, 32, 0.62)), torso: (p) => p.poly(accent, [[-0.05, 0], [0.05, 0], [0, 0.1]]), held: [null, (p) => {
    p.box(near(look, 200, 0.6), -0.05, -0.1, 0.1, 0.1, 0.03);
    p.blob(near(look, 44, 0.7), [[-0.055, -0.1], [0, -0.13], [0.055, -0.1], [0.05, -0.05], [0.03, -0.075], [0, -0.03], [-0.03, -0.08]]);
  }] }), () => ({ style: 0 }))],
  // On the telephone all the time
  [seated(posed(DRIVE, { arms: [[[-0.15, -0.6], [-0.05, -0.54]], [[0.17, -0.72], [0.09, -0.85]]] }), (_, look) => ({ mood: 'smile', torso: (p) => {
    p.poly(look.pale, [[-0.035, 0], [0.035, 0], [0, 0.13]], 0);
    p.poly(near(look, 8, 0.52), [[-0.012, 0.01], [0.012, 0.01], [0.018, 0.11], [0, 0.135], [-0.018, 0.11]]);
  }, held: [null, (p) => p.at(-0.01, -0.02, 1, (q) => q.box(look.ink, -0.018, -0.05, 0.036, 0.09, 0.008), 0.3)] }), (_, look) => ({ top: lerpColor(look.ink, look.pale, 0.24), cloth: 0 }))],
];
/** This one looks over the shoulder and drives backwards all day. */
const BACKWARDS: Crew = [seated(posed(DRIVE, { arms: [[[-0.18, -0.68], [-0.24, -0.58]], [[0.15, -0.6], [0.06, -0.54]]] }), ({ accent, wear }) => ({ mood: 'open', head: (p) => p.at(0, 0, 1, (q) => HATS.cap(q, accent, distinct(accent, [wear.top, q.look.pale], 80)), 0, true) }))];

interface Car {
  x: number;
  y: number;
  heading: number;
  design: Design;
  walls: Wall[];
  crew: Crew;
  own: readonly number[];
  kind: 'bump' | 'drive' | 'spin' | 'stuck' | 'back';
}

// scheme-mode: semantic — a floor made from the coolest hue, cars and clothes from all hues
export const bumperCarBash: PatternGenerator = {
  name: 'bumper-car-bash',
  displayName: 'Bumper Car Bash',
  description:
    'Bumper cars crash, spin and get stuck under a sparking grid: a duck, a shark, a bath tub and a fifties cruiser with fins carry a judge, a chef with soup, two dogs, a first date, and one driver who has gone backwards all day. Funfair fun from above.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const carSize = getParam(options, paramDefs, 'carSize');
    const bumps = getParam(options, paramDefs, 'bumps');
    const riders = getParam(options, paramDefs, 'riders');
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

    // ── Steel floor with rivets and coloured light
    const floor = toned(look, look.single ? brights[0] : nearestHue(brights, 220), night ? 0.24 : 0.74);
    pen.flat(floor, -w, -h, w * 2, h * 2);
    const plate = 0.36;
    for (let j = Math.floor(-h / plate / DEPTH) - 1; j * plate * DEPTH < h; j++) for (let i = Math.floor(-w / plate) - 1; i * plate < w; i++) {
      const [x, y] = [(i + scene[0]) * plate, (j + scene[1]) * plate * DEPTH];
      if (wrap(i + j, 2)) pen.flat(night ? light(look, floor, 0.06) : light(look, floor, 0.22), x, y, plate, plate * DEPTH);
      for (const [a, b] of [[0.08, 0.1], [0.92, 0.1], [0.08, 0.9], [0.92, 0.9]]) pen.disc(deep(look, floor, 0.22), x + a * plate, y + b * plate * DEPTH, 0.007, 0.005);
    }
    for (let j = Math.floor(-h / 0.5) - 1; j <= h / 0.5 + 1; j++) for (let i = Math.floor(-w / 0.6) - 1; i <= w / 0.6 + 1; i++) {
      const own = rolls(place(1, i, j), 4);
      pen.disc(withAlpha(light(look, pick(brights, own[0]), 0.3), night ? 0.2 : 0.36), (i + own[1]) * 0.6, (j + own[2]) * 0.5, 0.15 + own[3] * 0.08, (0.15 + own[3] * 0.08) * DEPTH);
    }

    // ── Who bumps into whom
    const S = 0.345 * carSize;
    const [cellW, cellH] = [S * 2.36, S * 1.4];
    const cars: Car[] = [];
    interface Bang {
      x: number;
      y: number;
      size: number;
      turn: number;
      own: readonly number[];
    }
    const bangs: Bang[] = [];
    const stacks: { x: number; y: number; own: readonly number[] }[] = [];
    const turnOf = Math.floor(scene[2] * CREWS.length);
    const deck = Math.floor(scene[3] * DESIGNS.length);
    const rowsUp = Math.ceil((h + S * 1.4) / cellH);
    for (let j = -rowsUp; j <= rowsUp; j++) for (let i = Math.floor(-w / cellW) - 1; i <= Math.ceil(w / cellW) + 1; i++) {
      const own = rolls(place(2, i, j), 24);
      const cx = (i + (wrap(j, 2) ? 0.5 : 0) + scene[4] - 0.5 + (own[0] - 0.5) * 0.16) * cellW;
      const cy = (j + scene[5] - 0.5 + (own[1] - 0.5) * 0.12) * cellH;
      const nth = wrap(i * 3 + j * 7, 997);
      const design = (k: number) => DESIGNS[wrap(deck + nth + k * 3, DESIGNS.length)];
      const crew = (k: number) => CREWS[wrap(turnOf + (i * 2 + j * 5) + k * 7, CREWS.length)];
      // Most cars come towards us, so faces and noses are seen.
      const facing = (roll: number) => mix(-0.12, 1.12, roll) * Math.PI;
      const put = (car: Omit<Car, 'own'>, k: number) => {
        cars.push({ ...car, own: rolls(place(3, i, j, k), 30) });
        return cars[cars.length - 1];
      };
      const special = wrap(i * 2 + j * 3 + Math.floor(scene[6] * 7), 7);
      if (special === 0) {
        // One turns on the spot, or one goes backwards.
        const back = own[2] < 0.55;
        put({ x: cx, y: cy / DEPTH, heading: back ? (own[3] < 0.5 ? 0.35 : Math.PI - 0.35) + (own[4] - 0.5) * 0.5 : facing(own[3]), design: design(0), walls: [], crew: back ? BACKWARDS : crew(0), kind: back ? 'back' : 'spin' }, 0);
        continue;
      }
      if (special === 3) {
        // Stuck at a pile of tyres
        const side = own[2] < 0.5 ? -1 : 1;
        const heading = side > 0 ? 0.25 : Math.PI - 0.25;
        const d = design(0);
        const reach = reachOf(d.plan, heading, side > 0 ? 0 : Math.PI);
        stacks.push({ x: cx + side * S * 0.42, y: cy / DEPTH, own: own.slice(4) });
        put({ x: cx + side * S * (0.42 - 0.3 - reach * 0.9), y: cy / DEPTH, heading, design: d, walls: [{ x: side, y: 0, far: reach * 0.9 }], crew: crew(0), kind: 'stuck' }, 0);
        continue;
      }
      const hits = own[2] < bumps;
      const axis = (own[3] - 0.5) * 1.0 + (own[4] < 0.5 ? 0 : Math.PI);
      const headingA = axis + (own[5] - 0.5) * 0.5;
      const broadside = own[6] < 0.5;
      const headingB = broadside ? Math.PI / 2 + (own[7] - 0.5) * 0.6 : axis + Math.PI + (own[7] - 0.5) * 0.6;
      const [da, db] = [design(0), design(1)];
      const press = 0.86;
      const [ra, rb] = [reachOf(da.plan, headingA, axis), reachOf(db.plan, headingB, axis + Math.PI)];
      const wide = hits ? press : 1.5;
      const [nx, ny] = [Math.cos(axis), Math.sin(axis)];
      put({ x: cx - nx * ra * wide * S, y: cy / DEPTH - ny * ra * wide * S, heading: hits ? headingA : headingA + 0.9, design: da, walls: hits ? [{ x: nx, y: ny, far: ra * press }] : [], crew: crew(0), kind: hits ? 'bump' : 'drive' }, 0);
      put({ x: cx + nx * rb * wide * S, y: cy / DEPTH + ny * rb * wide * S, heading: hits ? headingB : headingB + 0.7, design: db, walls: hits ? [{ x: -nx, y: -ny, far: rb * press }] : [], crew: crew(1), kind: hits ? 'bump' : 'drive' }, 1);
      if (hits) bangs.push({ x: cx, y: cy / DEPTH, size: S * (0.17 + own[8] * 0.06) * (0.7 + bumps * 0.4), turn: own[9] * 1.2, own: own.slice(10) });
    }

    // ── Skid marks
    const mark = withAlpha(deep(look, floor, night ? 0.75 : 0.6), 0.5);
    for (const { x, y, heading, kind, own } of cars) {
      const way = kind === 'back' ? -1 : 1;
      const bend = (own[0] - 0.5) * 2.6;
      for (const s of [-1, 1]) {
        const track: Dot[] = Array.from({ length: 9 }, (_, k): Dot => {
          if (kind === 'spin') return polar(S * (0.62 + s * 0.09), own[1] * TAU + k * 0.62);
          const t = (k / 8) * 1.35;
          const a = heading + bend * t * 0.5;
          return [-Math.cos(a) * t * S * way - Math.sin(heading + bend * t) * s * S * 0.2, -Math.sin(a) * t * S * way + Math.cos(heading + bend * t) * s * S * 0.2];
        });
        pen.curve(mark, S * 0.07, track.map(([a, b]): Dot => [x + a, (y + b) * DEPTH]));
      }
    }

    // ── Everything that stands on the floor, from the back to the front
    const drawCar = ({ design, heading, walls, crew, own, kind }: Car) => (p: Pen) => {
      const [c, s] = [Math.cos(heading), Math.sin(heading)];
      const at = (a: number, b: number, z: number): Dot => [a * c - b * s, (a * s + b * c) * DEPTH - z * RISE];
      const base = pick(brights, own[2]);
      const paint = distinct(floor, [toned(look, base, 0.54), toned(look, pick(brights, own[3]), 0.62), toned(look, base, 0.8), toned(look, base, 0.3)], 80);
      const trim = distinct(paint, [toned(look, pick(brights, own[4]), 0.6), pale, ink], 95);
      const chrome = lerpColor(ink, pale, 0.78);
      const rubber = lerpColor(ink, pale, own[5] < 0.5 ? 0.14 : 0.24);
      const rig: Rig = { pen: p, at, toUs: s, paint, trim, chrome };
      const { plan } = design;
      const high = design.high * 1.25;
      const N = p.pixel > 45 ? 28 : 16;

      // The rim gives way where something presses, and swells beside it.
      const outline = (size: number, z: number): Dot[] => Array.from({ length: N }, (_, i) => {
        const [a, b] = planAt(plan, (i / N) * TAU, size);
        let [x, y] = [a * c - b * s, a * s + b * c];
        for (const wall of walls) {
          const over = x * wall.x + y * wall.y - wall.far;
          const along = x * -wall.y + y * wall.x;
          if (over > -0.05) {
            const push = Math.max(0, over);
            const swell = (along / (Math.abs(along) + 0.1)) * (over + 0.05) * 0.6;
            x += -wall.x * push - wall.y * swell;
            y += -wall.y * push + wall.x * swell;
          }
        }
        return [x, y * DEPTH - z * RISE];
      });
      p.disc(withAlpha(ink, 0.36), 0.03, 0.03, 0.56, 0.38);
      const pile = (color: string, layers: readonly Dot[][]) => {
        const all = (cx: Ctx) => {
          for (const layer of layers) traceSmooth(cx, layer);
        };
        p.ctx.lineJoin = 'round';
        p.stroke(deep(look, color, 0.72), 0.04, all);
        for (const layer of layers) p.form(color, (cx) => traceSmooth(cx, layer), 0);
      };
      pile(rubber, [0.02, 0.06, 0.1, 0.14].map((z, k) => outline(k === 0 || k === 3 ? 0.97 : 1, z)));
      p.stroke(light(look, rubber, 0.34), 0.022, (cx) => traceSmooth(cx, outline(0.965, 0.14)));
      if (p.pixel > 45) p.stroke(light(look, rubber, 0.16), 0.018, (cx) => traceSmooth(cx, outline(1.0, 0.07)));

      // Body: rings that get smaller towards the top
      const ring = (turn: number, up: number): Dot => {
        const [a, b] = planAt(plan, turn, 0.86 * Math.cos(up * 1.25) ** 0.62);
        return at(a, b, 0.13 + high * Math.sin(up * 1.57));
      };
      pile(paint, [0, 0.25, 0.5, 0.75].map((up) => Array.from({ length: N }, (_, i) => ring((i / N) * TAU, up))));
      p.form(light(look, paint, 0.22), (cx) => traceSmooth(cx, Array.from({ length: N }, (_, i) => ring((i / N) * TAU, 0.62))), 0);
      design.marks?.(rig, ring);
      if (p.pixel > 45) p.curve(light(look, paint, 0.75), 0.026, [-0.4, 0, 0.4].map((t) => ring(-2.2 - heading + t, 0.42)));

      const top = 0.13 + high * 0.96;
      const hole = Array.from({ length: 16 }, (_, i): Dot => at(-0.11 + Math.cos((i / 16) * TAU) * 0.2, Math.sin((i / 16) * TAU) * 0.3 * plan.wide, top));
      p.form(deep(look, paint, 0.72), (cx) => traceSmooth(cx, hole), 0.03, light(look, paint, 0.45));

      const full = own[6] < riders;
      const parts = design.parts(rig);
      const cushion = distinct(paint, [trim, pale], 60);
      parts.push({ a: -0.3, b: 0, draw: () => p.limb(cushion, [at(-0.29, -0.15, top + 0.07), at(-0.31, 0, top + 0.11), at(-0.29, 0.15, top + 0.07)], [0.055, 0.06, 0.055]) });
      parts.push({
        a: 0.13,
        b: 0,
        draw: () => {
          const wheel = Array.from({ length: 12 }, (_, i): Dot => at(0.1 - Math.sin((i / 12) * TAU) * 0.05, Math.cos((i / 12) * TAU) * 0.1, top + 0.1 + Math.sin((i / 12) * TAU) * 0.075));
          p.line(ink, 0.03, at(0.2, 0, top - 0.02), at(0.1, 0, top + 0.1));
          p.curve(ink, 0.034, wheel, true);
        },
      });
      parts.push({
        a: 0.21,
        b: 0,
        draw: () => {
          const pane = [at(0.22, -0.2, top - 0.03), at(0.25, 0, top - 0.01), at(0.22, 0.2, top - 0.03), at(0.15, 0.17, top + 0.14), at(0.18, 0, top + 0.17), at(0.15, -0.17, top + 0.14)];
          p.form(withAlpha(pale, 0.42), (cx) => traceSmooth(cx, pane), 0.012, chrome);
        },
      });
      // Pole with its spark at the ceiling
      const [px, py] = at(-0.42, 0, 0.26);
      const tall = 1.12 + py;
      parts.push({
        a: -0.45,
        b: 0,
        draw: () => {
          p.line(deep(look, chrome, 0.6), 0.05, [px, py], [px, py - tall]);
          p.line(chrome, 0.028, [px, py], [px, py - tall]);
          p.poly(trim, [[px, py - tall * 0.8], [px + 0.2, py - tall * 0.74], [px, py - tall * 0.66]]);
        },
      });
      if (full) {
        const face = Math.abs(c) < 0.4 ? 0 : Math.sign(c) * (kind === 'back' ? -1 : 1);
        crew.forEach((rider, k) => {
          const b = crew.length > 1 ? (k ? 0.14 : -0.14) * (c < 0 ? -1 : 1) : 0;
          const wear = wearOf(look, own.slice(8 + k * 6, 20 + k * 6), paint);
          const accent = distinct(wear.top, [pick(brights, own[21 + k]), pick(brights, own[23 + k]), pale], 80);
          const [x, y] = at(-0.09, b, top);
          parts.push({
            a: -0.09,
            b,
            draw: () => p.clip((cx) => {
              cx.rect(-1.4, y - 2, 2.8, 2.0);
              traceSmooth(cx, hole);
            }, () => p.at(x, y, 0.98, (q) => q.at(0, 0.53, 1, (r) => rider(r, { wear, accent, other: pick(brights, own[25]), own: own.slice(26) }, face)), kind === 'bump' ? (own[7] - 0.5) * 0.5 : (own[7] - 0.5) * 0.2, false, 0.022)),
          });
        });
      }
      parts.sort((m, n) => m.a * s + m.b * c - (n.a * s + n.b * c));
      for (const part of parts) part.draw();
    };

    type Thing = { y: number; draw: () => void };
    const things: Thing[] = cars.map((car) => ({ y: car.y, draw: () => pen.at(car.x, car.y * DEPTH, S, drawCar(car), 0, false, 0.02) }));
    for (const { x, y, own } of stacks) things.push({
      y: y + 0.001,
      draw: () => pen.at(x, y * DEPTH, S, (p) => {
        const paint = pick(brights, own[0]);
        p.disc(withAlpha(ink, 0.36), 0.03, 0.03, 0.42, 0.27);
        for (let k = 0; k < 4; k++) {
          const tyre = k % 2 ? toned(look, paint, 0.6) : lerpColor(ink, pale, 0.2);
          p.box(tyre, -0.32 + (k % 2) * 0.02, -0.09 - k * 0.13, 0.64, 0.2, 0.1);
          p.ball(tyre, (k % 2) * 0.02, -0.07 - k * 0.13, 0.32, 0.17);
        }
        p.disc(deep(look, floor, 0.7), 0.02, -0.47, 0.16, 0.085);
        // Column with light bulbs
        p.box(pale, -0.09, -1.75, 0.18, 1.3, 0.02);
        p.clip((cx) => cx.rect(-0.09, -1.75, 0.18, 1.3), () => {
          for (let k = 0; k < 8; k++) p.poly(toned(look, paint, 0.52), [[-0.1, -0.5 - k * 0.2], [0.1, -0.62 - k * 0.2], [0.1, -0.52 - k * 0.2], [-0.1, -0.4 - k * 0.2]], 0);
        });
        for (const s of [-1, 1]) for (let k = 0; k < 6; k++) p.ball(light(look, near(look, 48, 0.86), k % 2 ? 0.6 : 0.1), s * 0.12, -0.62 - k * 0.2, 0.036);
      }, 0, false, 0.02),
    });
    // Attendant, a family of ducks, and a hat that got lost, between the cars
    for (let j = -rowsUp; j <= rowsUp; j++) for (let i = Math.floor(-w / cellW) - 1; i <= Math.ceil(w / cellW) + 1; i++) {
      const own = rolls(place(4, i, j), 20);
      const x = (i + (wrap(j, 2) ? 0.5 : 0) + scene[4] - 0.5 + 0.5 + (own[0] - 0.5) * 0.06) * cellW;
      const y = ((j + scene[5] - 0.5 + 0.12) * cellH) / DEPTH;
      const kind = wrap(i * 2 + j + Math.floor(scene[7] * 6), 6);
      if (cars.some((car) => Math.hypot(car.x - x, car.y - y) < S * 0.72)) continue;
      if (kind === 0) things.push({ y, draw: () => pen.at(x, y * DEPTH, S * 0.95, (p) => {
        p.disc(withAlpha(ink, 0.34), 0, 0.04, 0.2, 0.09);
        const wear = wearOf(look, own.slice(1, 13), floor);
        p.at(0, -0.14, 1, (q) => drawPerson(q, { ...wear, skirt: false, child: false, cloth: 1 }, {
          hip: [0, -0.46],
          neck: [0, -0.78],
          legs: [[[-0.17, -0.36], [-0.24, -0.16]], [[0.17, -0.34], [0.22, -0.12]]],
          arms: [[[-0.2, -0.84], [-0.24, -1.02]], [[0.2, -0.8], [0.3, -0.92]]],
          face: 0,
        }, { mood: 'open', head: (r) => HATS.cap(r, near(look, 8, 0.52), pale), held: [(r) => {
          r.line(ink, 0.014, [0, 0.06], [-0.02, -0.26]);
          r.poly(near(look, 46, 0.72), [[-0.02, -0.26], [-0.22, -0.2], [-0.015, -0.12]]);
        }, null] }));
      }, 0, false, 0.02) });
      else if (kind === 2 || kind === 4) things.push({ y, draw: () => pen.at(x, y * DEPTH, S, (p) => {
        for (let k = 3; k >= 0; k--) p.at(0.16 - k * 0.16, k * 0.03, k ? 0.16 : 0.32, (q) => drawBird(q, k ? near(look, 50, 0.8) : pale, k ? near(look, 50, 0.8) : near(look, 130, 0.42)), 0, false, 0.05);
      }, 0, own[1] < 0.5, 0.02) });
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();

    // ── Bangs, speed lines and sparks lie above everything.
    for (const { x, y, size, turn, own } of bangs) pen.at(x, y * DEPTH - S * 0.64, size, (p) => {
      const burst = (r: number, k: number) => Array.from({ length: 18 }, (_, i): Dot => polar((i % 2 ? 0.52 : 0.82 + ((i * 0.618 + own[0]) % 1) * 0.36) * r, (i / 18) * TAU + turn + k));
      p.poly(near(look, 12, 0.54), burst(1.12, 0), 0.05);
      p.poly(near(look, 48, 0.78), burst(0.78, 0.1), 0);
      p.poly(pale, burst(0.42, 0.24), 0);
      for (let k = 0; k < 6; k++) {
        const a = k * 1.047 + turn * 2;
        const [sx, sy] = polar(1.3 + own[1 + k] * 0.55, a);
        if (k % 2) star(p, pick(brights, own[7]), sx, sy, 0.24, 0.05, a);
        else p.line(pale, 0.09, polar(1.2, a), polar(1.55 + own[1 + k] * 0.2, a));
      }
    });
    for (const { x, y, heading, kind, own } of cars) pen.at(x, y * DEPTH, S, (p) => {
      const [c, s] = [Math.cos(heading), Math.sin(heading)];
      if (kind === 'spin') for (const k of [0, 1]) for (const r of [0, 1]) p.stroke(pale, 0.03, (cx) => cx.ellipse(0, -0.12, 0.72 + r * 0.1, (0.72 + r * 0.1) * DEPTH, 0, k * 1.7 + 0.15 + r * 0.2, k * 1.7 + 1.3 - r * 0.2));
      if (kind === 'back' || kind === 'drive') {
        const way = kind === 'back' ? 1 : -1;
        for (const b of [-0.26, 0, 0.26]) p.line(pale, 0.03, [way * c * 0.66 - s * b, (way * s * 0.66 + c * b) * DEPTH - 0.1], [way * c * (0.92 + own[1] * 0.1) - s * b, (way * s * (0.92 + own[1] * 0.1) + c * b) * DEPTH - 0.1]);
      }
      if (kind === 'stuck') for (const k of [0, 1, 2]) p.blob(withAlpha(light(look, floor, 0.7), 0.85), Array.from({ length: 7 }, (_, i): Dot => polar(0.1 + k * 0.03 + (i % 2) * 0.03, i * 0.9, -c * (0.62 + k * 0.17), -s * 0.4 - 0.04 - k * 0.07)), 0);
      // A piece of the ceiling grid, only where the pole touches it
      const [tx, ty] = [-0.42 * c, -1.12];
      const mesh = withAlpha(distinct(floor, [pale, ink], 90), 0.55);
      for (let k = -2; k <= 2; k++) {
        const long = 0.3 - Math.abs(k) * 0.06;
        p.line(mesh, 0.014, [tx + k * 0.1 - long * 0.7, ty + long * 0.5], [tx + k * 0.1 + long * 0.7, ty - long * 0.5]);
        p.line(mesh, 0.014, [tx + k * 0.1 - long * 0.7, ty - long * 0.5], [tx + k * 0.1 + long * 0.7, ty + long * 0.5]);
      }
      if (own[7] < 0.72 || kind === 'bump') {
        p.poly(near(look, 48, 0.8), Array.from({ length: 16 }, (_, i): Dot => polar(i % 2 ? 0.05 : 0.12 + ((i * 0.377 + own[1]) % 1) * 0.12, (i / 16) * TAU + own[0], tx, ty)), 0.014);
        p.disc(pale, tx, ty, 0.045);
        for (let i = 0; i < 4; i++) p.disc(near(look, 40, 0.84), ...polar(0.28 + ((own[1] + i * 0.37) % 1) * 0.1, i * 1.7 + own[0] * 6, tx, ty), 0.018);
      } else p.ball(near(look, 48, 0.8), tx, ty, 0.05);
    });
    ctx.restore();
  },
};
