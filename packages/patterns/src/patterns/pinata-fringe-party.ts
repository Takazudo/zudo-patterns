import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pinataSize', label: 'Piñata Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fringe', label: 'Fringe (long to short)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'party', label: 'Party Guests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
  party: (pen, color, trim) => {
    pen.poly(color, [[-0.052, -0.05], [0.052, -0.05], [0.008, -0.19]]);
    pen.line(trim, 0.014, [-0.032, -0.085], [0.042, -0.07]);
    pen.line(trim, 0.014, [-0.014, -0.125], [0.028, -0.115]);
    pen.ball(trim, 0.008, -0.19, 0.022);
  },
  sun: (pen, color, trim) => {
    pen.ball(color, 0, -0.045, 0.14, 0.032);
    pen.form(color, (c) => {
      c.moveTo(-0.062, -0.046);
      c.bezierCurveTo(-0.06, -0.13, 0.06, -0.13, 0.062, -0.046);
      c.closePath();
    });
    pen.curve(trim, 0.02, [[-0.06, -0.056], [0, -0.05], [0.06, -0.056]]);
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

// ── Animals ─────────

/** A dog seen from the side, one unit long, its paws at y = 0; it looks right */
function drawDog(pen: Pen, color: string, patchColor: string, sit = false) {
  const { look } = pen;
  const far = deep(look, color, 0.22);
  const back: Dot = sit ? [-0.24, -0.2] : [-0.3, -0.42];
  if (sit) {
    pen.limb(color, [[-0.32, -0.08], [-0.48, -0.1], [-0.56, -0.24]], [0.035, 0.03, 0.015]);
    pen.limb(far, [[0.12, -0.36], [0.16, -0.03]], [0.05, 0.038]);
    pen.blob(color, [[-0.36, -0.06], [-0.36, -0.28], [-0.12, -0.5], [0.1, -0.62], [0.2, -0.42], [0.1, -0.16], [-0.02, -0.02], [-0.24, 0]]);
    pen.limb(color, [[0.06, -0.36], [0.1, -0.03]], [0.055, 0.04]);
    pen.limb(color, [[-0.14, -0.05], [0.0, -0.03]], [0.05, 0.036]);
  } else {
    pen.limb(color, [[-0.36, -0.46], [-0.5, -0.54], [-0.54, -0.7]], [0.035, 0.028, 0.014]);
    for (const x of [-0.24, 0.2]) pen.limb(far, [[x, -0.36], [x + 0.02, -0.03]], [0.055, 0.038]);
    pen.limb(color, [back, [0, -0.41], [0.24, -0.46]], [0.12, 0.115, 0.13]);
    for (const x of [-0.33, 0.27]) pen.limb(color, [[x, -0.36], [x - 0.02, -0.03]], [0.06, 0.04]);
  }
  const [hx, hy] = sit ? [0.2, -0.72] : [0.42, -0.66];
  pen.limb(color, [[hx - 0.12, hy + 0.2], [hx, hy]], [0.09, 0.08]);
  pen.blob(color, [[hx - 0.13, hy - 0.06], [hx + 0.02, hy - 0.15], [hx + 0.13, hy - 0.05], [hx + 0.28, hy], [hx + 0.27, hy + 0.09], [hx + 0.06, hy + 0.12], [hx - 0.1, hy + 0.09]]);
  pen.blob(patchColor, [[hx - 0.14, hy - 0.1], [hx - 0.03, hy - 0.1], [hx - 0.05, hy + 0.1], [hx - 0.13, hy + 0.17], [hx - 0.19, hy + 0.04]]);
  pen.disc(look.ink, hx + 0.08, hy - 0.035, 0.018, 0.022);
  pen.ball(look.ink, hx + 0.275, hy + 0.015, 0.032, 0.026, 0, 0);
  pen.curve(deep(look, color, 0.7), 0.014, [[hx + 0.24, hy + 0.06], [hx + 0.16, hy + 0.075], [hx + 0.1, hy + 0.05]]);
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
// ── Fringe: rows of cut paper that follow a limb ─────────

interface Paper {
  colors: readonly string[];
  /** Height of one row in units of the figure */
  row: number;
  roll: number;
}
interface Part {
  /** From the place where the topmost row is glued to the place where the lowest one hangs */
  spine: readonly Dot[];
  widths: readonly number[];
  /** How far the middle of a row sags */
  bow?: number;
  /** First colour */
  shift?: number;
}

/** A round body: rows run across it from the back to the belly */
const barrel = (x: number, y: number, long: number, tall: number, shift = 0): Part => {
  const steps = [-1, -0.86, -0.5, 0, 0.5, 0.86, 1];
  return { spine: steps.map((t): Dot => [x, y + t * tall]), widths: steps.map((t) => long * (0.62 + 0.38 * Math.sqrt(1 - Math.abs(t) ** 2.4))), bow: 0.02, shift };
};

function fringe(pen: Pen, { colors, row, roll }: Paper, { spine, widths, bow = 0, shift = 0 }: Part) {
  const { look, pixel } = pen;
  const spots = sampleLimb(spine, widths, 8);
  const ends = [0];
  for (let i = 1; i < spots.length; i++) ends.push(ends[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const long = ends[ends.length - 1];
  const spotAt = (d: number) => {
    let i = 1;
    while (i < ends.length - 1 && ends[i] < d) i++;
    const t = (d - ends[i - 1]) / (ends[i] - ends[i - 1] || 1);
    const [a, b] = [spots[i - 1], spots[i]];
    return { x: mix(a[0], b[0], t), y: mix(a[1], b[1], t), w: Math.max(0.004, mix(a[2], b[2], Math.min(1, t))), turn: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  };
  const gap = Math.max(row, (2 + row * 25) / pixel);
  const paint = (i: number) => colors[wrap(Math.floor(i / 2) + shift, colors.length)];
  // Cardboard under the paper; its ends are cut straight
  const rim = (s: 1 | -1) => spots.map((_, i): Dot => {
    const { x, y, w, turn } = spotAt(ends[i]);
    return [x + Math.sin(turn) * w * s, y - Math.cos(turn) * w * s];
  });
  pen.poly(paint(0), [...rim(1), ...rim(-1).reverse()], 0.028);
  const count = Math.max(1, Math.ceil(long / gap));
  const drop = gap * 1.7;
  for (let i = count - 1; i >= 0; i--) {
    const d = i * gap - gap * 0.5;
    const from = spotAt(d);
    const tip = spotAt(Math.min(long + drop * 0.5, d + drop));
    const place = (u: number, v: number): Dot => {
      const w = mix(from.w, tip.w, v) * 1.015;
      const sag = bow * (1 - u * u);
      const [x, y] = [mix(from.x, tip.x, v), mix(from.y, tip.y, v)];
      return [x + Math.sin(from.turn) * w * u + Math.cos(from.turn) * sag, y - Math.cos(from.turn) * w * u + Math.sin(from.turn) * sag];
    };
    const color = paint(i);
    const tongues = Math.max(2, Math.round((from.w * 2) / Math.max(gap * 0.72, 2.6 / pixel)));
    const cut = (k: number) => (roll + i * 0.37 + k * 0.618) % 1;
    // The shadow falls on the row below
    pen.form(withAlpha(look.ink, 0.3), (c) => {
      for (let k = 0; k <= tongues; k++) c.lineTo(...place((k / tongues) * 2 - 1, 1.16));
      for (let k = tongues; k >= 0; k--) c.lineTo(...place((k / tongues) * 2 - 1, 0.4));
      c.closePath();
    }, 0);
    pen.form(color, (c) => {
      c.moveTo(...place(-1, 0));
      for (let k = 0; k < tongues; k++) {
        const [u0, u1] = [k / tongues, (k + 1) / tongues].map((u) => u * 2 - 1);
        const end = 0.9 + cut(k) * 0.2;
        c.lineTo(...place(mix(u0, u1, 0.06), end - 0.08));
        c.lineTo(...place(mix(u0, u1, 0.2), end));
        c.lineTo(...place(mix(u0, u1, 0.8), end));
        c.lineTo(...place(mix(u0, u1, 0.94), end - 0.08));
        c.lineTo(...place(u1, 0.42));
      }
      c.lineTo(...place(1, 0));
      for (let k = tongues - 1; k > 0; k--) c.lineTo(...place((k / tongues) * 2 - 1, 0));
      c.closePath();
    }, 0);
    if (gap * pixel < 5) continue;
    pen.stroke(deep(look, color, 0.42), Math.min(0.006, 1 / pixel), (c) => {
      for (let k = 1; k < tongues; k++) {
        const u = (k / tongues) * 2 - 1;
        c.moveTo(...place(u, 0.45));
        c.lineTo(...place(u, 1.0));
      }
    });
    // Tongues that curl up show their pale side
    pen.form(light(look, color, 0.5), (c) => {
      for (let k = 0; k < tongues; k++) {
        if (cut(k + 3) > 0.2) continue;
        const [u0, u1] = [k / tongues, (k + 1) / tongues].map((u) => u * 2 - 1);
        c.moveTo(...place(mix(u0, u1, 0.1), 0.98));
        c.lineTo(...place(mix(u0, u1, 0.2), 0.62));
        c.lineTo(...place(mix(u0, u1, 1.02), 0.7));
        c.lineTo(...place(mix(u0, u1, 0.92), 1.02));
        c.closePath();
      }
    }, 0);
  }
}

// ── Sweets ─────────

type Treat = (pen: Pen, color: string, second: string) => void;
/** Each fits a circle of radius 1 */
const TREATS: readonly Treat[] = [
  (pen, color, second) => {
    for (const s of [-1, 1]) pen.poly(second, [[s * 0.4, 0], [s * 1.05, -0.5], [s * 0.86, 0], [s * 1.05, 0.5]]);
    pen.ball(color, 0, 0, 0.58, 0.46);
    pen.arc(second, 0.16, -0.1, 0.1, 0.3, -1.9, 0.2);
  },
  (pen, color, second) => {
    pen.line(pen.look.pale, 0.2, [0, 0.2], [0.1, 1.2]);
    pen.ball(color, 0, -0.3, 0.7);
    pen.curve(second, 0.17, Array.from({ length: 9 }, (_, i): Dot => polar(0.08 + i * 0.058, i * 0.9, 0, -0.3)));
  },
  // Whistle
  (pen, color, second) => {
    pen.box(color, -0.3, -0.55, 1.2, 0.46, 0.08);
    pen.ball(color, -0.3, 0.05, 0.6);
    pen.disc(second, -0.3, 0.05, 0.26);
    pen.flat(deep(pen.look, color, 0.6), 0.16, -0.55, 0.2, 0.24);
  },
  (pen, color, second) => {
    star(pen, color, 0, 0, 0.9, pen.rim);
    pen.disc(second, 0, 0, 0.22);
  },
  // Fruit chew
  (pen, color, second) => {
    pen.box(color, -0.6, -0.4, 1.2, 0.8, 0.16);
    pen.flat(second, -0.22, -0.4, 0.44, 0.8);
  },
  // Streamer
  (pen, color) => pen.curve(color, 0.24, Array.from({ length: 9 }, (_, i): Dot => [-0.9 + i * 0.22, i % 2 ? -0.35 : 0.35])),
];

// ── Papier-mache figures, about one unit long; the rope is tied at `tie` ─────────

interface Figure {
  tie: Dot;
  /** Middle of the place that tears open */
  hole?: Dot;
  draw: (pen: Pen, paper: Paper, look: Look) => void;
}
interface Beastly {
  body: Part;
  legs: readonly number[];
  legTop: number;
  legEnd: number;
  legWide: number;
  neck?: Part;
  head: Part;
  more?: (pen: Pen, paper: Paper) => void;
  before?: (pen: Pen, paper: Paper) => void;
  eye: Dot;
}
const paperEye = (pen: Pen, x: number, y: number, r = 0.036) => {
  pen.ball(pen.look.pale, x, y, r, r, 0, 0.012);
  pen.disc(pen.look.ink, x + r * 0.24, y + r * 0.06, r * 0.54);
};
/** A bundle of long strips */
const tassel = (pen: Pen, colors: readonly string[], x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  for (let i = 0; i < 6; i++) p.limb(colors[i % colors.length], [[0, 0], [(i - 2.5) * 0.12, 0.5], [(i - 2.5) * 0.2, 0.95 + (i % 2) * 0.12]], [0.07, 0.08, 0.06], 0.04);
  p.ball(colors[0], 0, 0, 0.16, 0.16, 0, 0.05);
}, turn);

function fourLegged(pen: Pen, paper: Paper, { body, legs, legTop, legEnd, legWide, neck, head, more, before, eye }: Beastly) {
  const { look } = pen;
  const dim: Paper = { ...paper, colors: paper.colors.map((color) => deep(look, color, 0.28)) };
  legs.forEach((x, i) => {
    if (i % 2 === 0) fringe(pen, dim, { spine: [[x, legTop], [x, legEnd - 0.03]], widths: [legWide, legWide * 0.94], shift: i });
  });
  before?.(pen, paper);
  legs.forEach((x, i) => {
    if (i % 2) {
      fringe(pen, paper, { spine: [[x, legTop], [x, legEnd]], widths: [legWide, legWide], shift: i });
      pen.flat(look.ink, x - legWide * 1.02, legEnd + legWide * 0.72, legWide * 2.04, 0.022, 0.006);
    }
  });
  fringe(pen, paper, body);
  if (neck) fringe(pen, paper, neck);
  fringe(pen, paper, head);
  more?.(pen, paper);
  paperEye(pen, ...eye);
}

const FIGURES: readonly Figure[] = [
  // Donkey
  {
    tie: [0.02, -0.18],
    hole: [-0.02, 0.05],
    draw: (pen, paper) => fourLegged(pen, paper, {
      legs: [-0.16, -0.24, 0.24, 0.16],
      legTop: 0.12,
      legEnd: 0.4,
      legWide: 0.052,
      body: barrel(0, 0.02, 0.32, 0.16),
      neck: { spine: [[0.36, -0.36], [0.32, -0.16], [0.25, 0.02]], widths: [0.07, 0.09, 0.11], shift: 1 },
      head: { spine: [[0.33, -0.42], [0.45, -0.35], [0.59, -0.24]], widths: [0.07, 0.085, 0.066], shift: 2 },
      before: (p, { colors }) => tassel(p, colors, -0.32, -0.08, 0.3, 0.5),
      more: (p, { colors }) => {
        for (const x of [0.31, 0.38]) p.limb(colors[0], [[x, -0.45], [x - 0.03, -0.6], [x - 0.01, -0.7]], [0.026, 0.036, 0.01]);
        for (let i = 0; i < 6; i++) p.poly(colors[(i + 1) % colors.length], [[0.29 - i * 0.012, -0.42 + i * 0.07], [0.19 - i * 0.012, -0.42 + i * 0.07], [0.27 - i * 0.012, -0.34 + i * 0.07]], 0.008);
        p.disc(p.look.ink, 0.61, -0.235, 0.012);
      },
      eye: [0.44, -0.375],
    }),
  },
  // Star with six paper cones
  {
    tie: [0, -0.2],
    hole: [0.02, 0.03],
    draw(pen, paper) {
      const { colors } = paper;
      for (let i = 0; i < 7; i++) {
        const a = -Math.PI / 2 + ((i + 0.5) / 7) * TAU;
        fringe(pen, paper, { spine: [polar(0.17, a), polar(0.46, a)], widths: [0.1, 0.012], shift: i });
        tassel(pen, colors, ...polar(0.47, a), 0.15, 0);
      }
      for (let i = 4; i >= 0; i--) {
        const r = 0.05 + i * 0.043;
        const color = colors[i % colors.length];
        const cuts = 12 + i * 6;
        pen.disc(withAlpha(pen.look.ink, 0.25), 0, 0.006, r + 0.026);
        pen.form(color, (c) => {
          for (let k = 0; k < cuts; k++) {
            const [a0, a1] = [(k / cuts) * TAU, ((k + 1) / cuts) * TAU];
            c.lineTo(...polar(r, a0));
            c.lineTo(...polar(r + 0.022, mix(a0, a1, 0.2)));
            c.lineTo(...polar(r + 0.022, mix(a0, a1, 0.8)));
          }
          c.closePath();
        }, 0.004);
      }
    },
  },
  // Llama
  {
    tie: [-0.05, -0.12],
    hole: [-0.06, 0.1],
    draw: (pen, paper) => fourLegged(pen, paper, {
      legs: [-0.2, -0.28, 0.14, 0.07],
      legTop: 0.16,
      legEnd: 0.44,
      legWide: 0.046,
      body: barrel(-0.08, 0.06, 0.27, 0.15),
      neck: { spine: [[0.24, -0.46], [0.2, -0.2], [0.13, 0.06]], widths: [0.062, 0.07, 0.09], shift: 1 },
      head: { spine: [[0.18, -0.5], [0.29, -0.49], [0.38, -0.46]], widths: [0.066, 0.066, 0.046], shift: 3 },
      before: (p, { colors }) => tassel(p, colors, -0.35, -0.02, 0.2, 0.7),
      more: (p, { colors }) => {
        for (const x of [0.17, 0.24]) p.limb(colors[1 % colors.length], [[x, -0.54], [x + 0.005, -0.66]], [0.024, 0.01]);
        p.blob(colors[0], [[0.13, -0.53], [0.16, -0.6], [0.23, -0.6], [0.28, -0.54], [0.2, -0.52]]);
        // A cloth on its back
        const second = distinct(colors[0], [colors[1 % colors.length], p.look.pale], 80);
        p.poly(second, [[-0.2, -0.11], [0.04, -0.11], [0.06, 0.06], [-0.22, 0.06]]);
        for (let i = 0; i < 5; i++) p.facet(p.look.pale, [-0.2 + i * 0.05, -0.02], [-0.175 + i * 0.05, -0.05], [-0.15 + i * 0.05, -0.02], [-0.175 + i * 0.05, 0.01]);
        p.disc(p.look.ink, 0.41, -0.47, 0.011);
      },
      eye: [0.275, -0.51],
    }),
  },
  // Parrot
  {
    tie: [0, -0.42],
    hole: [0.07, 0.0],
    draw(pen, paper) {
      const { colors } = paper;
      const { look } = pen;
      for (const [i, dx] of [-0.12, 0, 0.1].entries()) fringe(pen, paper, { spine: [[-0.06 + dx * 0.4, 0.14], [-0.14 + dx, 0.5 - i * 0.03]], widths: [0.05, 0.036], shift: i });
      fringe(pen, paper, { spine: [[0.05, -0.47], [0.05, -0.4], [0.05, -0.16], [0, 0.08], [-0.06, 0.26]], widths: [0.07, 0.115, 0.15, 0.18, 0.07], bow: 0.02 });
      fringe(pen, { ...paper, roll: 0.4 }, { spine: [[-0.06, -0.14], [-0.14, 0.04], [-0.24, 0.28]], widths: [0.09, 0.12, 0.02], shift: 2 });
      for (let i = 0; i < 4; i++) pen.limb(colors[i % colors.length], [[0.02 - i * 0.02, -0.44], [-0.04 - i * 0.045, -0.56 + i * 0.03]], [0.022, 0.012]);
      const beak = near(look, 40, 0.74);
      pen.blob(beak, [[0.13, -0.42], [0.25, -0.38], [0.25, -0.22], [0.2, -0.28], [0.13, -0.3]]);
      pen.disc(look.pale, 0.09, -0.38, 0.055, 0.05);
      paperEye(pen, 0.09, -0.385, 0.034);
      for (const x of [-0.03, 0.05]) pen.limb(beak, [[x, 0.25], [x + 0.02, 0.33]], [0.014, 0.02]);
    },
  },
  // Fish
  {
    tie: [0.04, -0.23],
    hole: [0.0, 0.06],
    draw(pen, paper) {
      const { colors } = paper;
      for (const s of [-1, 1]) fringe(pen, paper, { spine: [[-0.34, 0], [-0.52, s * 0.19]], widths: [0.05, 0.075], shift: 1 });
      fringe(pen, paper, { spine: [[-0.02, -0.2], [-0.16, -0.32]], widths: [0.1, 0.03], shift: 2 });
      fringe(pen, paper, { spine: [[0.47, 0], [0.38, 0], [0.18, 0], [-0.08, 0], [-0.36, 0]], widths: [0.05, 0.14, 0.23, 0.21, 0.04], shift: 0 });
      fringe(pen, { ...paper, roll: 0.7 }, { spine: [[0.06, 0.06], [-0.08, 0.15]], widths: [0.05, 0.07], shift: 3 });
      paperEye(pen, 0.31, -0.05, 0.045);
      pen.curve(pen.look.ink, 0.014, [[0.48, 0.03], [0.42, 0.06], [0.37, 0.04]]);
      pen.blob(colors[1 % colors.length], [[0.44, -0.03], [0.53, -0.02], [0.53, 0.05], [0.45, 0.06]], 0.01);
    },
  },
  // Long-necked dinosaur
  {
    tie: [-0.06, -0.15],
    hole: [-0.05, 0.08],
    draw: (pen, paper) => fourLegged(pen, paper, {
      legs: [-0.17, -0.25, 0.15, 0.07],
      legTop: 0.14,
      legEnd: 0.34,
      legWide: 0.058,
      body: barrel(-0.06, 0.03, 0.27, 0.16),
      neck: { spine: [[0.36, -0.46], [0.29, -0.2], [0.14, 0.03]], widths: [0.05, 0.07, 0.12], shift: 1 },
      head: { spine: [[0.33, -0.51], [0.42, -0.5], [0.5, -0.47]], widths: [0.062, 0.066, 0.05], shift: 2 },
      before: (p, own) => fringe(p, own, { spine: [[-0.25, 0.04], [-0.42, 0.02], [-0.56, -0.14]], widths: [0.11, 0.06, 0.012], shift: 2 }),
      more: (p, { colors }) => {
        for (const [x, y, t] of [[-0.44, -0.07, -0.5], [-0.3, -0.1, -0.3], [-0.16, -0.17, -0.1], [0.05, -0.14, 0.5], [0.16, -0.2, 0.9], [0.24, -0.36, 1.2]]) p.at(x, y, 1, (q) => q.poly(colors[1 % colors.length], [[-0.035, 0.03], [0, -0.055], [0.035, 0.03]], 0.01), t - 0.2);
      },
      eye: [0.41, -0.525],
    }),
  },
  // Pig
  {
    tie: [0, -0.24],
    hole: [-0.06, 0.03],
    draw: (pen, paper) => fourLegged(pen, paper, {
      legs: [-0.14, -0.22, 0.2, 0.12],
      legTop: 0.18,
      legEnd: 0.32,
      legWide: 0.056,
      body: barrel(-0.03, 0.02, 0.33, 0.22),
      head: { spine: [[0.2, -0.05], [0.31, -0.03], [0.42, 0]], widths: [0.13, 0.15, 0.1], shift: 1 },
      before: (p, { colors }) => p.curve(colors[1 % colors.length], 0.026, [[-0.34, -0.04], [-0.42, -0.12], [-0.46, -0.03], [-0.39, -0.02], [-0.44, -0.16], [-0.5, -0.12]]),
      more: (p, { colors }) => {
        const pink = near(p.look, 8, 0.68);
        p.ball(pink, 0.5, 0.0, 0.05, 0.08);
        for (const y of [-0.025, 0.025]) p.disc(p.look.ink, 0.51, y, 0.011, 0.014);
        for (const x of [0.24, 0.34]) p.poly(colors[0], [[x - 0.05, -0.15], [x + 0.03, -0.29], [x + 0.055, -0.14]]);
      },
      eye: [0.37, -0.07],
    }),
  },
  // Elephant
  {
    tie: [-0.04, -0.27],
    hole: [-0.1, 0.02],
    draw: (pen, paper) => fourLegged(pen, paper, {
      legs: [-0.18, -0.27, 0.17, 0.07],
      legTop: 0.12,
      legEnd: 0.34,
      legWide: 0.068,
      body: barrel(-0.08, 0, 0.32, 0.21),
      head: barrel(0.26, -0.12, 0.17, 0.16, 1),
      before: (p, { colors }) => tassel(p, colors, -0.38, -0.02, 0.2, 0.5),
      more: (p, own) => {
        fringe(p, own, { spine: [[0.36, -0.04], [0.43, 0.14], [0.52, 0.2], [0.6, 0.1]], widths: [0.075, 0.056, 0.045, 0.036], shift: 2 });
        p.limb(p.look.pale, [[0.31, 0.06], [0.38, 0.17]], [0.022, 0.008]);
        fringe(p, { ...own, roll: 0.3 }, { spine: [[0.13, -0.25], [0.1, 0.05]], widths: [0.075, 0.11, 0.05], bow: 0.02, shift: 3 });
      },
      eye: [0.33, -0.15],
    }),
  },
  // Cactus with a face
  {
    tie: [0, -0.4],
    hole: [0.03, 0.12],
    draw(pen, paper) {
      const { look } = pen;
      for (const s of [-1, 1]) {
        fringe(pen, paper, { spine: [[s * 0.3, -0.2 + s * 0.05], [s * 0.3, 0.06 + s * 0.03]], widths: [0.068, 0.07], shift: 1 });
        fringe(pen, paper, { spine: [[s * 0.3, 0.05 + s * 0.03], [s * 0.1, 0.08 + s * 0.03]], widths: [0.066, 0.06], shift: 2 });
      }
      fringe(pen, paper, barrel(0, -0.03, 0.155, 0.36));
      const pot = near(look, 16, 0.56);
      pen.poly(pot, [[-0.17, 0.32], [0.17, 0.32], [0.13, 0.5], [-0.13, 0.5]]);
      pen.box(light(look, pot, 0.25), -0.19, 0.27, 0.38, 0.07, 0.015);
      for (const [x, y] of [[0, -0.45], [-0.3, -0.33], [0.3, -0.23]]) {
        for (let k = 0; k < 5; k++) pen.ball(near(look, 350, 0.6), ...polar(0.042, k * 1.257 - 1.57, x, y), 0.03, 0.03, 0, 0.01);
        pen.disc(near(look, 46, 0.8), x, y, 0.024);
      }
      for (const s of [-1, 1]) paperEye(pen, s * 0.055, -0.15, 0.036);
      pen.arc(look.ink, 0.014, 0, -0.09, 0.04, 0.2, 2.94);
    },
  },
  // Owl
  {
    tie: [0, -0.32],
    hole: [0.02, 0.14],
    draw(pen, paper) {
      const { colors } = paper;
      const { look } = pen;
      for (const s of [-1, 1]) pen.poly(colors[1 % colors.length], [[s * 0.06, -0.28], [s * 0.22, -0.46], [s * 0.21, -0.2]]);
      fringe(pen, paper, barrel(0, 0.04, 0.25, 0.34));
      for (const s of [-1, 1]) fringe(pen, { ...paper, roll: 0.2 + s * 0.1 }, { spine: [[s * 0.2, -0.06], [s * 0.3, 0.1], [s * 0.25, 0.3]], widths: [0.06, 0.095, 0.02], shift: 2 });
      for (const s of [-1, 1]) {
        for (let k = 0; k < 14; k++) pen.poly(colors[k % 2], [polar(0.05, k * 0.449, s * 0.095, -0.15), polar(0.11, k * 0.449 + 0.1, s * 0.095, -0.15), polar(0.11, k * 0.449 + 0.36, s * 0.095, -0.15), polar(0.05, k * 0.449 + 0.45, s * 0.095, -0.15)], 0.004);
        paperEye(pen, s * 0.095, -0.15, 0.062);
      }
      pen.poly(near(look, 38, 0.72), [[-0.035, -0.12], [0.035, -0.12], [0, -0.02]]);
      for (const s of [-1, 1]) for (const dx of [-0.03, 0, 0.03]) pen.limb(near(look, 38, 0.72), [[s * 0.09 + dx, 0.36], [s * 0.09 + dx, 0.42]], [0.014, 0.012]);
    },
  },
  // Whale
  {
    tie: [0.02, -0.22],
    hole: [0.0, 0.06],
    draw(pen, paper) {
      const { colors } = paper;
      const { look } = pen;
      for (const s of [-1, 1]) fringe(pen, paper, { spine: [[-0.42, -0.2], [-0.48 + s * 0.13, -0.36]], widths: [0.045, 0.06], shift: 1 });
      fringe(pen, paper, { spine: [[-0.24, 0.06], [-0.38, -0.03], [-0.42, -0.2]], widths: [0.13, 0.075, 0.045], shift: 2 });
      fringe(pen, paper, barrel(0.08, 0, 0.38, 0.21));
      for (const [i, dx] of [-0.12, -0.05, 0.05, 0.12].entries()) pen.limb(near(look, 205, 0.7), [[0.18, -0.22], [0.18 + dx * 0.5, -0.38], [0.18 + dx * 1.6, -0.4 + Math.abs(dx) * 0.7]], [0.012, 0.014, 0.01 + (i % 2) * 0.004]);
      paperEye(pen, 0.31, -0.02, 0.042);
      pen.curve(look.ink, 0.014, [[0.43, 0.08], [0.33, 0.12], [0.22, 0.09]]);
      fringe(pen, { ...paper, roll: 0.5 }, { spine: [[0.08, 0.1], [0.0, 0.3]], widths: [0.055, 0.05], shift: 3 });
      void colors;
    },
  },
  // Bull
  {
    tie: [-0.02, -0.25],
    hole: [-0.1, 0.02],
    draw: (pen, paper) => fourLegged(pen, paper, {
      legs: [-0.22, -0.3, 0.2, 0.1],
      legTop: 0.12,
      legEnd: 0.36,
      legWide: 0.05,
      body: barrel(-0.05, 0, 0.32, 0.17),
      neck: barrel(0.22, -0.08, 0.15, 0.17, 1),
      head: { spine: [[0.35, -0.24], [0.42, -0.12], [0.47, 0.03]], widths: [0.09, 0.09, 0.062], shift: 2 },
      before: (p, { colors }) => {
        p.curve(colors[0], 0.024, [[-0.36, -0.1], [-0.46, -0.12], [-0.48, 0.02]]);
        tassel(p, colors, -0.48, 0.02, 0.15);
      },
      more: (p) => {
        for (const [x, s] of [[0.3, -1], [0.42, 1]]) p.limb(p.look.pale, [[x, -0.31], [x + s * 0.09, -0.36], [x + s * 0.1, -0.48]], [0.028, 0.024, 0.006]);
        p.arc(near(p.look, 46, 0.8), 0.016, 0.5, 0.09, 0.034, -0.4, 3.4);
      },
      eye: [0.43, -0.18],
    }),
  },
];

// ── Children, guests, one unit tall ─────────

const HIT: Stance = {
  hip: [0, -0.45],
  neck: [0.03, -0.76],
  legs: [[[-0.1, -0.25], [-0.16, -0.036]], [[0.11, -0.27], [0.16, -0.036]]],
  arms: [[[0.14, -0.86], [0.2, -1.0]], [[0.2, -0.8], [0.24, -0.96]]],
  face: 1,
};
const GROPE: Stance = {
  hip: [0, -0.45],
  neck: [0.05, -0.76],
  legs: [[[-0.06, -0.26], [-0.2, -0.1]], [[0.13, -0.28], [0.13, -0.036]]],
  arms: [[[0.18, -0.72], [0.31, -0.76]], [[0.18, -0.62], [0.32, -0.6]]],
  face: 1,
};
const DIVE: Stance = {
  hip: [-0.14, -0.2],
  neck: [0.15, -0.28],
  legs: [[[-0.26, -0.1], [-0.4, -0.04]], [[-0.2, -0.06], [-0.36, -0.036]]],
  arms: [[[0.28, -0.14], [0.42, -0.05]], [[0.24, -0.1], [0.34, -0.04]]],
  face: 1,
};
const GUARD: Stance = posed(STAND, { arms: [[[-0.16, -0.74], [-0.09, -0.92]], [[0.16, -0.74], [0.09, -0.92]]] });
const CLAP: Stance = posed(STAND, { arms: [[[-0.14, -0.62], [-0.03, -0.72]], [[0.14, -0.62], [0.03, -0.72]]] });
const PLAY: Stance = posed(STAND, { arms: [[[-0.16, -0.64], [-0.05, -0.54]], [[0.17, -0.66], [0.2, -0.76]]] });

/** The cloth over the eyes, with its knot at the back */
const blindfold = (color: string) => (pen: Pen) => {
  for (const dy of [0.02, 0.055]) pen.limb(color, [[-0.066, -0.004], [-0.12, dy], [-0.17, dy + 0.02]], [0.012, 0.016, 0.008]);
  pen.form(color, (c) => {
    c.moveTo(-0.07, -0.026);
    c.quadraticCurveTo(0, -0.036, 0.07, -0.026);
    c.lineTo(0.068, 0.02);
    c.quadraticCurveTo(0, 0.026, -0.068, 0.02);
    c.closePath();
  });
};

// scheme-mode: semantic — bg tints the plaza, all strong colours make the paper fringe, garlands and clothes
export const pinataFringeParty: PatternGenerator = {
  name: 'pinata-fringe-party',
  displayName: 'Piñata Fringe Party',
  description:
    'Papier-mache piñatas swing from ropes: a donkey, a llama, a star, a parrot, a cactus and a whale covered in rows of cut paper fringe. Blindfolded children swing sticks, sweets and whistles rain down, and one cat is very surprised.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pinataSize = getParam(options, paramDefs, 'pinataSize');
    const fringeRows = getParam(options, paramDefs, 'fringe');
    const party = getParam(options, paramDefs, 'party');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 8);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.006);

    const pitch = 0.92;
    const step = 0.62;
    const start: Dot = [(scene[0] - 0.5) * step, 0.42 + (scene[1] - 0.5) * 0.12];
    for (let row = Math.floor((-h - start[1]) / pitch) - 1; row <= Math.ceil((h - start[1]) / pitch) + 1; row++) {
      const y0 = start[1] + row * pitch;
      const order = Math.floor(scene[2] * brights.length) + row;
      const base = brights[wrap(order, brights.length)];
      const wall = look.single ? lerpColor(bg, night ? pale : ink, wrap(row, 2) ? 0.08 : 0.16) : lerpColor(bg, base, night ? 0.16 : 0.2);
      const zig = look.single ? lerpColor(bg, night ? pale : ink, wrap(row, 2) ? 0.13 : 0.1) : lerpColor(bg, base, night ? 0.22 : 0.29);
      const top = y0 - pitch + 0.1;

      // ── Wall in wide chevrons, a paved ground
      pen.flat(wall, -w, top, w * 2, pitch);
      const wave = 0.31;
      pen.clip((c) => c.rect(-w, top, w * 2, y0 - top), () => {
        for (let j = 0; j < 6; j++) pen.form(zig, (c) => {
          const y = top + 0.02 + j * 0.16;
          const first = Math.floor((-w - start[0]) / wave) - 1;
          const last = Math.ceil((w - start[0]) / wave) + 1;
          for (let i = first; i <= last; i++) c.lineTo(start[0] + i * wave, y + (wrap(i, 2) ? 0.09 : 0));
          for (let i = last; i >= first; i--) c.lineTo(start[0] + i * wave, y + 0.075 + (wrap(i, 2) ? 0.09 : 0));
          c.closePath();
        }, 0);
      });
      const floor = look.single ? lerpColor(ink, pale, night ? 0.4 : 0.55) : toned(look, brights[wrap(order + 1, brights.length)], night ? 0.42 : 0.62);
      pen.flat(floor, -w, y0 - 0.055, w * 2, 0.155);
      const tooth = 0.07;
      pen.form(light(look, floor, 0.45), (c) => {
        const first = Math.floor((-w - start[0]) / tooth) - 1;
        const last = Math.ceil((w - start[0]) / tooth) + 1;
        for (let i = first; i <= last; i++) c.lineTo(start[0] + i * tooth, y0 + (wrap(i, 2) ? 0.05 : 0.08));
        for (let i = last; i >= first; i--) c.lineTo(start[0] + i * tooth, y0 + 0.022 + (wrap(i, 2) ? 0.05 : 0.08));
        c.closePath();
      }, 0);
      pen.flat(ink, -w, y0 - 0.058, w * 2, 0.005);
      pen.flat(ink, -w, y0 + 0.098, w * 2, 0.005);

      const shift = start[0] + (wrap(row, 2) ? 0.5 : 0) * step;
      const cols: number[] = [];
      for (let col = Math.floor((-w - shift) / step) - 1; col <= Math.ceil((w - shift) / step) + 1; col++) cols.push(col);
      const kindOf = (col: number) => wrap(col * 5 + row * 3 + Math.floor(scene[3] * FIGURES.length), FIGURES.length);
      const stateOf = (col: number) => wrap(col + row * 2 + Math.floor(scene[4] * 4), 4);

      // ── Paper garlands
      const rope = night ? light(look, near(look, 40, 0.6), 0.2) : deep(look, near(look, 30, 0.5), 0.3);
      for (const line of [0, 1]) for (const col of cols) {
        const x0 = shift + (col + line * 0.5) * step;
        const yTop = top + 0.012 + line * 0.035;
        const at = (t: number): Dot => [x0 + t * step, yTop + Math.sin(t * Math.PI) * 0.05];
        pen.curve(rope, 0.0045, [at(0), at(0.25), at(0.5), at(0.75), at(1)]);
        for (let i = 0; i < 6; i++) {
          const [ax, ay] = at((i + 0.1) / 6);
          const [bx, by] = at((i + 0.9) / 6);
          const color = brights[wrap(i + col * 6 + line * 2 + row, brights.length)];
          const tall = 0.075;
          pen.form(color, (c) => {
            c.moveTo(ax, ay);
            c.lineTo(bx, by);
            for (let k = 0; k <= 8; k++) c.lineTo(mix(bx, ax, k / 8), mix(by, ay, k / 8) + tall + (k % 2 ? 0.014 : 0));
            c.closePath();
          }, 0.0035);
          const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
          const cut = wrap(i + col, 3);
          pen.form(wall, (c) => {
            for (const s of [-1, 1]) for (const dy of [0.018, 0.058]) {
              c.moveTo(mx + s * 0.026 + 0.006, my + dy);
              c.arc(mx + s * 0.026, my + dy, 0.006, 0, TAU);
            }
          }, 0);
          if (cut === 0) star(pen, wall, mx, my + 0.039, 0.021);
          else if (cut === 1) pen.facet(wall, [mx - 0.017, my + 0.038], [mx, my + 0.019], [mx + 0.017, my + 0.038], [mx, my + 0.057]);
          else for (let k = 0; k < 4; k++) pen.disc(wall, ...polar(0.0105, k * 1.571 + 0.785, mx, my + 0.038), 0.0085);
        }
      }

      interface Item {
        y: number;
        draw: () => void;
      }
      const items: Item[] = [];
      for (const col of cols) {
        const own = rolls(place(1, row, col), 26);
        const x = shift + col * step;
        const state = stateOf(col);
        const number = kindOf(col);
        const figure = FIGURES[number];
        const size = 0.43 * pinataSize;
        const way = own[0] < 0.5 ? -1 : 1;

        // ── Guests, further back, at a safe distance
        const guests = rolls(place(2, row, col), 6);
        for (let k = 0; k < 3; k++) {
          const person = rolls(place(3, row, col, k), 18);
          if (guests[k] > party * [1.1, 0.8, 0.65][k]) continue;
          const px = x + step * 0.5 + (k - 1) * 0.092 + (person[12] - 0.5) * 0.02;
          const wear = wearOf(look, person, wall);
          const size2 = wear.child ? 0.185 : 0.24;
          const act = person[13];
          items.push({
            y: y0 - 0.05 + (k === 1 ? 0.006 : 0),
            draw: () => pen.at(px, y0 - 0.036 - (k === 1 ? 0 : 0.01), size2, (p) => {
              p.disc(withAlpha(ink, 0.25), 0, 0, 0.2, 0.035);
              const hatColor = distinct(wear.top, [pick(brights, person[14]), pick(brights, person[15]), pale], 80);
              const hat = person[16] < 0.3 ? HATS.party : person[16] < 0.55 ? HATS.sun : null;
              const head = hat ? (q: Pen) => hat(q, hatColor, distinct(hatColor, [pale, ink], 80)) : undefined;
              if (act < 0.3) drawPerson(p, wear, GUARD, { head, mood: 'open' });
              else if (act < 0.62) drawPerson(p, wear, CLAP, { head });
              else if (act < 0.8) {
                // Guitar
                drawPerson(p, { ...wear, child: false }, PLAY, { head });
                const wood = near(look, 28, 0.6);
                p.limb(deep(look, wood, 0.4), [[0.02, -0.55], [0.26, -0.78]], [0.016, 0.014]);
                p.blob(wood, [[0.04, -0.62], [0.08, -0.52], [0.02, -0.42], [-0.12, -0.38], [-0.16, -0.48], [-0.09, -0.56], [-0.04, -0.62]]);
                p.disc(ink, -0.03, -0.5, 0.03);
                p.ball(wear.skin, -0.05, -0.51, 0.024, 0.024, 0, 0.014);
              } else {
                // Paper horn
                drawPerson(p, wear, posed(CLAP, { arms: [[[-0.14, -0.62], [-0.04, -0.7]], [[0.16, -0.72], [0.07, -0.83]]] }), { head });
                p.limb(hatColor, [[0.035, -0.85], [0.12, -0.855], [0.17, -0.855]], [0.012, 0.016, 0.034]);
                p.ball(distinct(hatColor, [pale, ink], 80), 0.18, -0.855, 0.014, 0.036);
              }
            }, 0, person[17] < 0.5, 0.024),
          });
        }

        // ── The piñata on its rope
        const paints = [0, 1, 2, 3].map((i) => brights[wrap(Math.floor(own[1] * brights.length) + i * (own[2] < 0.5 ? 1 : 2), brights.length)]);
        const colors = [...new Set([paints[0], paints[1], own[3] < 0.55 ? pale : paints[2], paints[2]])];
        const paper: Paper = { colors: colors.length > 1 ? colors : [colors[0], pale], row: mix(0.062, 0.032, fringeRows), roll: own[4] };
        const swing = way * (state === 1 ? 0.3 : state === 3 ? 0.1 : 0.16) * (0.6 + own[5] * 0.6);
        const hang: Dot = [x - Math.sin(swing) * 0.24, y0 - 0.55 - (number === 1 ? 0.02 : 0) + own[6] * 0.03 - (state === 1 ? 0.03 : 0)];
        const mirror = own[7] < 0.5;
        const torn = state === 1 || state === 3;
        items.push({
          y: y0 - 0.02,
          draw: () => {
            pen.disc(withAlpha(ink, 0.2), hang[0], y0 - 0.02, size * 0.42, 0.014);
            const tie: Dot = [hang[0] + (figure.tie[0] * (mirror ? -1 : 1) * Math.cos(swing) - figure.tie[1] * Math.sin(swing)) * size, hang[1] + (figure.tie[0] * (mirror ? -1 : 1) * Math.sin(swing) + figure.tie[1] * Math.cos(swing)) * size];
            const peg: Dot = [x + Math.sin(swing) * 0.1, top + 0.03];
            pen.line(deep(look, rope, 0.5), 0.011, tie, peg);
            pen.line(light(look, rope, 0.3), 0.005, tie, peg);
            pen.at(hang[0], hang[1], size, (p) => {
              figure.draw(p, paper, look);
              p.arc(rope, 0.024, figure.tie[0], figure.tie[1] - 0.02, 0.028, 0, TAU);
              if (!torn || !figure.hole) return;
              // Torn cardboard, dark inside
              const [hx, hy] = figure.hole;
              const jag = (r: number, seed: number) => Array.from({ length: 13 }, (_, k): Dot => polar(r * (0.74 + ((own[8] + k * 0.618 + seed) % 1) * 0.5), (k / 13) * TAU, hx, hy));
              const card = near(look, 30, 0.6);
              p.poly(light(look, card, 0.35), jag(0.128, 0));
              p.poly(deep(look, card, 0.25), jag(0.104, 0.1), 0.008);
              p.poly(deep(look, card, 0.82), jag(0.082, 0.2), 0);
              for (let k = 0; k < 4; k++) p.at(hx - 0.05 + k * 0.034, hy + 0.045 - (k % 2) * 0.03, 0.034, (q) => TREATS[k](q, pick(brights, own[9 + k]), pale), k * 1.3, false, 0.16);
            }, swing, mirror, 0.012);
          },
        });

        // ── Sweets rain from a torn one
        if (torn) {
          const from: Dot = [hang[0], hang[1] + size * 0.12];
          items.push({
            y: y0 + 0.03,
            draw: () => {
              const n = state === 1 ? 20 : 12;
              for (let k = 0; k < n; k++) {
                const roll = rolls(place(4, row, col, k), 6);
                const t = (k + roll[0]) / n;
                const spread = (roll[1] - 0.5) * (0.12 + t * 0.34);
                const lies = t > 0.72;
                const y = lies ? y0 + roll[2] * 0.05 : mix(from[1], y0 - 0.03, (t / 0.72) ** 0.8);
                const color = pick(brights, roll[3]);
                pen.at(from[0] + spread * (lies ? 1.35 : 1) + way * t * 0.05, y, 0.021 * (0.85 + roll[4] * 0.45), (p) => TREATS[Math.floor(roll[5] * TREATS.length)](p, color, distinct(color, [pale, ink], 90)), lies ? roll[4] * 0.6 : roll[2] * TAU, false, 0.17);
              }
            },
          });
        }

        // ── Children under it
        const person = own.slice(14, 26);
        const kid: Wear = { ...wearOf(look, person, wall), child: true };
        const cloth = distinct(kid.skin, [distinct(kid.top, [pale, near(look, 5, 0.5), near(look, 210, 0.4)], 80), pale, ink], 80);
        const stickPaint = near(look, 30, 0.6);
        const stick = (long: number, turn: number) => (p: Pen) => p.at(0, 0, 1, (q) => {
          q.limb(stickPaint, [[0, 0.08], [0, -long]], [0.018, 0.022]);
          for (let k = 0; k < 5; k++) q.line(brights[k % brights.length], 0.03, [-0.012, -0.04 - k * long * 0.18], [0.012, -0.06 - k * long * 0.18]);
        }, turn);
        const px = x - way * (state === 1 ? 0.2 : state === 3 ? 0.17 : 0.13);
        items.push({
          y: y0 + 0.02,
          draw: () => {
            pen.disc(withAlpha(ink, 0.26), px, y0 + 0.018, 0.052, 0.012);
            pen.at(px, y0 + 0.016, 0.22, (p) => {
              if (state === 0 || state === 1) {
                drawPerson(p, kid, HIT, { head: blindfold(cloth), mood: 'open', held: [null, stick(0.52, state ? 0.95 : 0.5)] });
                p.stroke(withAlpha(night ? pale : ink, 0.55), 0.018, (c) => {
                  for (const r of [0.62, 0.72]) {
                    c.moveTo(...polar(r, -1.9, 0.2, -0.95));
                    c.arc(0.2, -0.95, r, -1.9, -1.2);
                  }
                });
              } else if (state === 2) drawPerson(p, kid, GROPE, { head: blindfold(cloth), held: [null, stick(0.5, 1.75)] });
              else drawPerson(p, kid, DIVE);
            }, 0, way < 0, 0.026);
          },
        });

        // ── A cat in the rain, a bowl, a cake
        const extra = own[13];
        const ex = x + way * (state === 1 ? 0.17 : 0.2);
        if (state === 1 || extra < party * 0.75) items.push({
          y: y0 + 0.024,
          draw: () => pen.at(ex, y0 + 0.024, 0.13, (p) => {
            p.disc(withAlpha(ink, 0.26), 0, 0, 0.36, 0.07);
            if (state === 1) {
              const fur = distinct(wall, [lerpColor(ink, pale, 0.25), pale], 90);
              drawCat(p, fur, light(look, fur, 0.55), 'shock');
              p.at(0.02, -0.98, 0.14, (q) => TREATS[0](q, near(look, 5, 0.52), pale), 0.4, false, 0.14);
              for (const s of [-1, 1]) p.line(night ? pale : ink, 0.04, [s * 0.36, -1.0], [s * 0.46, -1.14]);
            } else if (extra < 0.32) {
              // Cake
              p.box(near(look, 26, 0.45), -0.62, -0.1, 1.24, 0.1, 0.03);
              const [cream, jam] = [pale, near(look, 350, 0.56)];
              p.box(jam, -0.48, -0.42, 0.96, 0.32, 0.05);
              p.box(cream, -0.32, -0.7, 0.64, 0.28, 0.05);
              for (let i = 0; i < 7; i++) p.ball(cream, -0.42 + i * 0.14, -0.41, 0.07, 0.06, 0, 0.02);
              for (const cx of [-0.2, 0, 0.2]) {
                p.line(near(look, 210, 0.5), 0.05, [cx, -0.72], [cx, -0.92]);
                p.disc(near(look, 46, 0.84), cx, -1.0, 0.045, 0.07);
              }
            } else if (extra < 0.56) {
              drawDog(p, near(look, 32, 0.62), near(look, 24, 0.36), true);
              p.at(0.02, -0.98, 2.4, (q) => HATS.party(q, near(look, 5, 0.52), pale), 0, false, 0.02);
            } else {
              // Basket for the sweets
              p.arc(near(look, 30, 0.42), 0.07, 0, -0.42, 0.36, Math.PI, TAU);
              for (let i = 0; i < 5; i++) p.at(-0.28 + i * 0.14, -0.5 - (i % 2) * 0.08, 0.13, (q) => TREATS[i % 5](q, brights[i % brights.length], pale), i, false, 0.14);
              p.poly(near(look, 34, 0.62), [[-0.48, -0.46], [0.48, -0.46], [0.36, 0], [-0.36, 0]]);
              for (const y of [-0.33, -0.19]) p.line(near(look, 28, 0.42), 0.04, [-0.4, y], [0.4, y]);
            }
          }, 0, way > 0, 0.035),
        });
      }
      items.sort((a, b) => a.y - b.y);
      for (const { draw } of items) draw();
    }
    ctx.restore();
  },
};
