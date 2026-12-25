import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fortSize', label: 'Fort Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'blankets', label: 'Blankets', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'garrison', label: 'Garrison', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  beanie: (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-0.07, -0.03);
      c.bezierCurveTo(-0.07, -0.13, 0.07, -0.13, 0.07, -0.03);
      c.closePath();
    });
    pen.limb(trim, [[-0.066, -0.028], [0, -0.034], [0.066, -0.028]], [0.017, 0.017, 0.017]);
    pen.ball(trim, 0, -0.118, 0.026);
  },
  crown: (pen, color, trim) => {
    pen.poly(color, [[-0.062, -0.04], [-0.074, -0.13], [-0.036, -0.09], [0, -0.145], [0.036, -0.09], [0.074, -0.13], [0.062, -0.04]]);
    for (const x of [-0.034, 0, 0.034]) pen.disc(trim, x, -0.062, 0.009);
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
} satisfies Record<string, Beast>;
// ── Checked cloth ─────────

/** A stripe inside one repeat of the check, from 0 to 1 */
type Band = readonly [from: number, to: number, color: string, alpha: number];
interface Plaid {
  base: string;
  /** Length of one repeat */
  size: number;
  warp: readonly Band[];
  weft: readonly Band[];
  /** Something inside every square: diamonds, patches or flowers */
  motif?: 'argyle' | 'patches' | 'flowers';
  colors: readonly string[];
}
type Weave = (look: Look, a: string, b: string, c: string) => Plaid;
const same = (base: string, size: number, bands: readonly Band[], colors: readonly string[], motif?: Plaid['motif']): Plaid => ({ base, size, warp: bands, weft: bands, colors, motif });
const WEAVES: readonly Weave[] = [
  // Gingham
  ({ pale }, a) => same(pale, 0.1, [[0, 0.5, a, 0.56]], [a]),
  // Tartan of our own
  (look, a, b, c) => same(toned(look, a, 0.46), 0.25, [[0.06, 0.3, deep(look, b, 0.45), 0.55], [0.39, 0.43, look.pale, 0.85], [0.56, 0.86, deep(look, a, 0.7), 0.5], [0.69, 0.73, c, 0.95]], [a, b, c]),
  // Tattersall
  ({ pale }, a, b) => same(pale, 0.13, [[0, 0.09, a, 0.95], [0.5, 0.59, b, 0.95]], [a, b]),
  // Big two-colour check
  (look, a) => same(toned(look, a, 0.58), 0.23, [[0, 0.5, deep(look, a, 0.85), 0.55]], [a]),
  // Madras: every stripe another width
  (look, a, b, c) => ({
    base: light(look, c, 0.55),
    size: 0.3,
    warp: [[0, 0.2, a, 0.6], [0.24, 0.29, look.pale, 0.9], [0.36, 0.6, b, 0.5], [0.7, 0.75, a, 0.9], [0.82, 0.92, c, 0.8]],
    weft: [[0.04, 0.14, b, 0.6], [0.22, 0.46, c, 0.55], [0.55, 0.6, look.pale, 0.9], [0.68, 0.9, a, 0.45]],
    colors: [a, b, c],
  }),
  // Argyle
  (look, a, b, c) => same(light(look, a, 0.62), 0.2, [], [a, distinct(a, [b, c], 70)], 'argyle'),
  // Window panes
  (look, a, b) => same(toned(look, a, 0.55), 0.15, [[0, 0.07, look.pale, 0.9], [0.14, 0.18, b, 0.8]], [a, b]),
  // Picnic squares with flowers
  (look, a, b) => same(look.pale, 0.22, [[0, 0.5, a, 0.5]], [distinct(look.pale, [b, a], 60), a], 'flowers'),
  // Patchwork quilt
  (look, a, b, c) => same(look.pale, 0.15, [[0, 0.03, look.pale, 1], [0.97, 1, look.pale, 1]], [a, light(look, b, 0.5), c, light(look, a, 0.6), b, light(look, c, 0.55)], 'patches'),
  // Triple lines
  (look, a, b) => same(light(look, b, 0.72), 0.17, [[0, 0.32, a, 0.5], [0.42, 0.48, a, 0.8], [0.84, 0.9, a, 0.8]], [a, b]),
];

/** Cloth on a sheet: the checks bend with it. `wide` and `long` are its real size. */
function drawCloth(pen: Pen, sheet: Sheet, plaid: Plaid, wide: number, long: number, folds = 0) {
  const { look, ctx, pixel } = pen;
  const nu = pixel > 90 ? Math.max(8, folds * 6) : Math.max(6, folds * 4);
  const nv = 8;
  const rim = (c: Ctx) => {
    for (let i = 0; i <= nu; i++) c.lineTo(...sheet(i / nu, 0));
    for (let i = 1; i <= nv; i++) c.lineTo(...sheet(1, i / nv));
    for (let i = nu - 1; i >= 0; i--) c.lineTo(...sheet(i / nu, 1));
    for (let i = nv - 1; i > 0; i--) c.lineTo(...sheet(0, i / nv));
    c.closePath();
  };
  pen.form(plaid.base, rim);
  // Small pictures get larger checks, or they would turn grey. Two repeats at least: a flag must stay a check.
  const size = Math.max(Math.min(plaid.size, wide / 2.6), 9 / pixel);
  const [cols, rows] = [wide, long].map((length) => Math.max(2, Math.round(length / size)));
  const along = (u0: number, u1: number) => {
    const n = 7;
    for (let k = 0; k <= n; k++) (k ? ctx.lineTo : ctx.moveTo).call(ctx, ...sheet(u0, k / n));
    for (let k = n; k >= 0; k--) ctx.lineTo(...sheet(u1, k / n));
    ctx.closePath();
  };
  const across = (v0: number, v1: number) => {
    for (let k = 0; k <= nu; k++) (k ? ctx.lineTo : ctx.moveTo).call(ctx, ...sheet(k / nu, v0));
    for (let k = nu; k >= 0; k--) ctx.lineTo(...sheet(k / nu, v1));
    ctx.closePath();
  };
  if (plaid.motif === 'patches') for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) patch(pen, sheet, plaid.colors[(i * 2 + j * 5 + ((i * j) % 3)) % plaid.colors.length], [i / cols, j / rows, (i + 1) / cols, (j + 1) / rows], 0, 2);
  for (const [bands, count, trace] of [[plaid.warp, cols, along], [plaid.weft, rows, across]] as const) for (const [from, to, color, alpha] of bands) {
    ctx.fillStyle = withAlpha(color, alpha);
    ctx.beginPath();
    for (let i = 0; i < count; i++) trace((i + from) / count, Math.min(1, (i + to) / count));
    ctx.fill();
  }
  if (plaid.motif === 'argyle') {
    for (const odd of [0, 1]) {
      ctx.fillStyle = plaid.colors[odd];
      ctx.beginPath();
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) if ((i + j) % 2 === odd) {
        const corners: Dot[] = [[i + 0.5, j], [i + 1, j + 0.5], [i + 0.5, j + 1], [i, j + 0.5]];
        corners.forEach(([u, v], k) => (k ? ctx.lineTo : ctx.moveTo).call(ctx, ...sheet(u / cols, v / rows)));
        ctx.closePath();
      }
      ctx.fill();
    }
    if (pixel > 60) pen.stroke(withAlpha(look.ink, 0.5), 0.005, (c) => {
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) for (const s of [0, 1]) {
        c.moveTo(...sheet((i + s) / cols, j / rows));
        c.lineTo(...sheet((i + 0.5) / cols, (j + 0.5) / rows));
        c.lineTo(...sheet((i + 1 - s) / cols, (j + 1) / rows));
      }
    });
  }
  if (plaid.motif === 'flowers' && pixel > 60) for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const [x, y] = sheet((i + 0.75) / cols, (j + 0.75) / rows);
    for (let k = 0; k < 5; k++) pen.disc(plaid.colors[0], ...polar(size * 0.11, k * 1.257, x, y), size * 0.075);
    pen.disc(near(look, 48, 0.8), x, y, size * 0.06);
  }
  // Folds: a dark side and a light side
  if (folds > 0) for (const [shift, color, alpha] of [[0.3, look.ink, 0.2], [0.75, look.pale, 0.26]] as const) {
    ctx.fillStyle = withAlpha(color, alpha);
    ctx.beginPath();
    for (let i = 0; i < folds; i++) along((i + shift - 0.1) / folds, (i + shift + 0.12) / folds);
    ctx.fill();
  }
  return rim;
}

interface Hang {
  /** Both ends of the upper edge, then of the lower edge */
  top: readonly [Dot, Dot];
  low: readonly [Dot, Dot];
  sag?: number;
  folds?: number;
  /** How deep the folds are */
  wave?: number;
  /** Tied to one side in the middle: -1 left, 1 right */
  tied?: number;
}
const hanging = ({ top, low, sag = 0, folds = 4, wave = 0.02, tied = 0 }: Hang): Sheet => (u, v) => {
  const [a, b] = [between(top[0], top[1], u), between(low[0], low[1], u)];
  const [x, y] = between(a, b, v);
  const turn = u * folds * TAU;
  const span = Math.abs(low[1][0] - low[0][0]);
  const pull = tied ? Math.sin(Math.min(1, v * 1.25) * Math.PI) ** 1.4 * span * 0.62 * (tied < 0 ? u : u - 1) : 0;
  return [x - pull + Math.sin(turn) * wave * (0.3 + v), y + sag * 4 * u * (1 - u) * (1 - v * 0.6) + Math.cos(turn) * wave * 0.55 * v];
};

/** Light of a lamp behind the cloth, sometimes with a shadow on it */
function glowThrough(pen: Pen, rim: (ctx: Ctx) => void, x: number, y: number, r: number, shade?: (pen: Pen) => void) {
  const { ctx, look } = pen;
  const lampLight = near(look, 46, 0.88);
  pen.clip(rim, () => {
    const beam = ctx.createRadialGradient(x, y, 0, x, y, r);
    beam.addColorStop(0, withAlpha(lampLight, 0.72));
    beam.addColorStop(0.45, withAlpha(lampLight, 0.34));
    beam.addColorStop(1, withAlpha(lampLight, 0));
    ctx.fillStyle = beam;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    if (shade) pen.at(x, y, 1, shade);
  });
}
/** A child who makes a rabbit out of hands, or one who reads */
const shadow = (kind: number) => (pen: Pen) => {
  const { ctx, look } = pen;
  ctx.fillStyle = withAlpha(look.ink, 0.4);
  ctx.beginPath();
  if (kind % 2 === 0) {
    // Rabbit
    traceSmooth(ctx, [[-0.1, 0.02], [-0.06, -0.06], [0.02, -0.07], [0.07, -0.02], [0.08, 0.05], [0.02, 0.08], [0.05, 0.16], [-0.06, 0.17], [-0.04, 0.08]]);
    traceSmooth(ctx, [[0.0, -0.05], [0.0, -0.18], [0.04, -0.21], [0.06, -0.12], [0.045, -0.04]]);
    traceSmooth(ctx, [[-0.03, -0.05], [-0.07, -0.16], [-0.04, -0.2], [0.0, -0.13], [0.01, -0.05]]);
  } else {
    ctx.arc(-0.02, -0.08, 0.055, 0, TAU);
    ctx.closePath();
    traceSmooth(ctx, [[-0.08, 0.17], [-0.09, 0.03], [-0.02, -0.03], [0.05, 0.03], [0.1, 0.06], [0.1, 0.17]]);
    ctx.moveTo(0.07, 0.05);
    for (const [x, y] of [[0.12, -0.05], [0.16, 0.0], [0.21, -0.05], [0.18, 0.06], [0.12, 0.08]]) ctx.lineTo(x, y);
  }
  ctx.fill();
};

// ── Things in a living room ─────────

function peg(pen: Pen, x: number, y: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    const wood = near(p.look, 36, 0.72);
    p.box(wood, -0.018, -0.032, 0.015, 0.075, 0.005);
    p.box(wood, 0.003, -0.032, 0.015, 0.075, 0.005);
    p.line(p.look.ink, 0.007, [-0.018, -0.006], [0.018, -0.006]);
  }, turn);
}
/** A sofa cushion with its corners pulled out */
function cushion(pen: Pen, plaid: Plaid | string, x: number, y: number, wide: number, tall: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    const sheet: Sheet = (u, v) => {
      const [a, b] = [u * 2 - 1, v * 2 - 1];
      return [a * wide * 0.5 * (1 - 0.1 * (1 - b * b) * Math.abs(a) ** 3 + 0.02), b * tall * 0.5 * (1.12 - 0.24 * Math.abs(a) ** 4)];
    };
    if (typeof plaid === 'string') {
      patch(p, sheet, plaid, [0, 0, 1, 1], p.rim, 8);
      p.line(light(p.look, plaid, 0.45), 0.01, sheet(0.12, 0.25), sheet(0.6, 0.2));
      p.disc(deep(p.look, plaid, 0.5), 0, 0, 0.014);
      for (const s of [-1, 1]) p.curve(deep(p.look, plaid, 0.35), 0.008, [[s * 0.02, 0], [s * 0.06, tall * 0.12], [s * 0.1, tall * 0.14]]);
    } else drawCloth(p, sheet, plaid, wide, tall);
  }, turn);
}
/** A chair from the side; its back stands at x = 0 and the seat points right */
function chair(pen: Pen, wood: string, tall: number) {
  const dark = deep(pen.look, wood, 0.3);
  for (const x of [0.04, 0.27]) pen.box(dark, x, -0.33, 0.028, 0.33);
  pen.box(wood, -0.015, -tall, 0.036, tall, 0.012);
  pen.box(wood, 0.27, -0.33, 0.032, 0.33, 0.008);
  pen.box(light(pen.look, wood, 0.15), -0.02, -0.37, 0.34, 0.045, 0.014);
  pen.box(wood, 0.0, -0.16, 0.29, 0.022);
}
const fairyLights = (pen: Pen, from: Dot, to: Dot, sag: number, count = 7) => {
  const { look } = pen;
  const at = (t: number): Dot => [mix(from[0], to[0], t), mix(from[1], to[1], t) + sag * 4 * t * (1 - t)];
  pen.curve(look.ink, 0.007, Array.from({ length: 7 }, (_, i) => at(i / 6)));
  for (let i = 0; i < count; i++) {
    const [x, y] = at((i + 0.5) / count);
    pen.disc(withAlpha(near(look, 48, 0.88), 0.36), x, y + 0.02, 0.042);
    pen.ball(near(look, 48, 0.88), x, y + 0.02, 0.015, 0.02, 0, 0.005);
  }
};
/** The warm inside of a fort */
function cave(pen: Pen, trace: (ctx: Ctx) => void, x: number, y: number, r: number) {
  const { look } = pen;
  const beam = pen.ctx.createRadialGradient(x, y, 0, x, y, r);
  beam.addColorStop(0, light(look, near(look, 48, 0.9), 0.3));
  beam.addColorStop(0.5, near(look, 42, 0.72));
  beam.addColorStop(1, near(look, 24, 0.36));
  pen.form(beam, trace);
}

// ── Garrison ─────────

const SIT: Stance = {
  hip: [0, -0.13],
  neck: [0, -0.45],
  legs: [[[-0.2, -0.13], [0.03, -0.036]], [[0.2, -0.13], [-0.03, -0.036]]],
  arms: [[[-0.14, -0.29], [-0.05, -0.2]], [[0.14, -0.29], [0.05, -0.2]]],
  face: 0,
};
const CRAWL: Stance = {
  hip: [-0.18, -0.31],
  neck: [0.15, -0.36],
  legs: [[[-0.12, -0.06], [-0.33, -0.045]], [[-0.22, -0.06], [-0.44, -0.045]]],
  arms: [[[0.2, -0.2], [0.26, -0.02]], [[0.12, -0.18], [0.14, -0.02]]],
  face: 1,
};
const GUARD: Stance = posed(STAND, { arms: [[[-0.16, -0.62], [-0.15, -0.5]], [[0.17, -0.64], [0.23, -0.74]]] });
const CARRY: Stance = posed(STAND, {
  neck: [-0.03, -0.77],
  legs: [[[-0.04, -0.25], [-0.13, -0.036]], [[0.08, -0.26], [0.12, -0.036]]],
  arms: [[[0.1, -0.56], [0.22, -0.58]], [[0.11, -0.54], [0.24, -0.52]]],
  face: 1,
});
const REACH: Stance = posed(STAND, { arms: [[[-0.1, -0.92], [-0.02, -1.06]], [[0.14, -0.92], [0.08, -1.06]]] });

interface Kid {
  wear: Wear;
  accent: string;
  other: string;
  own: readonly number[];
  plaid: Plaid;
}
/** One unit tall when standing, feet at y = 0 */
type Resident = (pen: Pen, kid: Kid) => void;

const colander: (pen: Pen) => void = (p) => {
  const steel = lerpColor(p.look.ink, p.look.pale, 0.62);
  p.form(steel, (c) => {
    c.moveTo(-0.085, -0.03);
    c.bezierCurveTo(-0.08, -0.15, 0.08, -0.15, 0.085, -0.03);
    c.closePath();
  });
  for (const [x, y] of [[-0.045, -0.06], [0, -0.06], [0.045, -0.06], [-0.024, -0.088], [0.024, -0.088]]) p.disc(deep(p.look, steel, 0.6), x, y, 0.008);
  p.limb(steel, [[-0.1, -0.03], [0.1, -0.03]], [0.01, 0.01]);
  p.box(steel, -0.03, -0.135, 0.06, 0.016, 0.004);
};
const paperHat = (color: string) => (p: Pen) => {
  p.poly(color, [[-0.13, -0.02], [0, -0.055], [0.13, -0.02], [0.06, -0.075], [0, -0.17], [-0.06, -0.075]]);
  p.line(deep(p.look, color, 0.4), 0.007, [-0.06, -0.075], [0, -0.055], [0.06, -0.075]);
};

const RESIDENTS = {
  // Colander helmet, wooden spoon, pot lid
  guard: (pen, { wear, accent }) => {
    const { look } = pen;
    const wood = near(look, 32, 0.6);
    drawPerson(pen, { ...wear, child: true, skirt: false }, GUARD, {
      head: colander,
      held: [(p) => {
        p.ball(accent, 0, 0, 0.105);
        p.arc(light(look, accent, 0.5), 0.012, 0, 0, 0.074, 0, TAU);
        p.ball(look.ink, 0, 0, 0.022);
      }, (p) => {
        p.limb(wood, [[0, 0.24], [0, -0.16]], [0.012, 0.012]);
        p.ball(wood, 0, -0.2, 0.036, 0.055);
      }],
    });
  },
  // Reads by torchlight
  reader: (pen, { wear, accent }) => {
    const { look } = pen;
    drawPerson(pen, { ...wear, child: true, skirt: false }, SIT, { mood: 'open' });
    for (const s of [-1, 1]) pen.poly(accent, [[0, -0.15], [s * 0.11, -0.2], [s * 0.12, -0.32], [0, -0.26]]);
    pen.line(look.pale, 0.01, [0, -0.15], [0, -0.26]);
  },
  queen: (pen, { wear, plaid }) => {
    const { look } = pen;
    drawPerson(pen, { ...wear, child: true, style: 2 }, posed(STAND, { arms: [[[-0.16, -0.62], [-0.08, -0.54]], [[0.16, -0.8], [0.1, -0.93]]], face: 1 }), {
      mood: 'smile',
      back: (p) => drawCloth(p, hanging({ top: [[-0.08, 0.0], [0.08, 0.0]], low: [[-0.24, 0.66], [0.2, 0.68]], folds: 3 }), plaid, 0.36, 0.6, 3),
      head: (p) => HATS.crown(p, near(look, 46, 0.78), near(look, 8, 0.55)),
      // Paper tube as a telescope
      held: [null, (p) => p.limb(near(look, 34, 0.7), [[-0.06, -0.02], [0.2, -0.05]], [0.022, 0.03])],
    });
  },
  pirate: (pen, { wear, accent }) => {
    const { look } = pen;
    drawPerson(pen, { ...wear, child: true, skirt: false, cloth: 1 }, posed(STAND, { arms: [[[-0.16, -0.62], [-0.08, -0.5]], [[0.18, -0.84], [0.28, -0.98]]], face: 1 }), {
      mood: 'open',
      head: (p) => {
        paperHat(look.pale)(p);
        p.disc(look.ink, 0.042, 0.004, 0.022, 0.019);
        p.line(look.ink, 0.008, [-0.06, -0.026], [0.066, 0.014]);
      },
      held: [null, (p) => p.at(0, 0, 1, (q) => {
        q.box(near(look, 34, 0.7), -0.014, -0.34, 0.034, 0.32, [0.03, 0.03, 0, 0]);
        q.box(accent, -0.05, -0.03, 0.105, 0.03, 0.01);
      }, 0.5)],
    });
  },
  // Armour made of a cardboard box
  knight: (pen, { wear, accent }) => {
    const { look } = pen;
    const card = near(look, 32, 0.6);
    drawPerson(pen, { ...wear, child: true, skirt: false }, posed(GUARD, { arms: [[[-0.18, -0.62], [-0.22, -0.5]], [[0.18, -0.82], [0.2, -0.98]]] }), {
      torso: (p) => {
        p.box(card, -0.12, 0.01, 0.24, 0.29, 0.01);
        p.line(deep(look, card, 0.4), 0.008, [-0.12, 0.08], [0.12, 0.08]);
        star(p, accent, 0, 0.18, 0.055, 0.008);
      },
      head: (p) => {
        p.box(card, -0.085, -0.12, 0.17, 0.085, 0.01);
        p.limb(accent, [[0, -0.12], [-0.05, -0.2], [-0.13, -0.2]], [0.014, 0.026, 0.01]);
      },
      held: [null, (p) => {
        p.box(card, -0.02, -0.34, 0.04, 0.33, [0.02, 0.02, 0, 0]);
        p.box(accent, -0.06, -0.02, 0.12, 0.03, 0.01);
      }],
    });
  },
  // Brings more building material than can be carried
  carrier: (pen, { wear, plaid, accent, other }) => {
    drawPerson(pen, { ...wear, child: true, skirt: false }, CARRY, { mood: 'closed' });
    cushion(pen, accent, 0.28, -0.6, 0.38, 0.16, -0.04);
    cushion(pen, plaid, 0.3, -0.76, 0.36, 0.16, 0.06);
    cushion(pen, other, 0.27, -0.92, 0.36, 0.16, -0.08);
    cushion(pen, plaid, 0.31, -1.07, 0.32, 0.15, 0.12);
  },
  // On a stool, with pegs
  pegger: (pen, { wear, accent }) => {
    const wood = near(pen.look, 28, 0.5);
    for (const s of [-1, 1]) pen.line(wood, 0.03, [s * 0.08, -0.22], [s * 0.13, 0]);
    pen.box(wood, -0.14, -0.25, 0.28, 0.045, 0.012);
    pen.at(0, -0.27, 0.92, (p) => drawPerson(p, { ...wear, child: true, skirt: false }, REACH, {
      head: (q) => HATS.beanie(q, accent, q.look.pale),
      held: [(q) => peg(q, 0, -0.03), (q) => peg(q, 0, -0.03, 0.3)],
    }));
  },
  // Father or mother who would like to come in as well, with biscuits
  parent: (pen, { wear, accent }) => {
    const { look } = pen;
    pen.at(0, 0, 1.45, (p) => {
      drawPerson(p, { ...wear, child: false, skirt: false }, posed(CRAWL, { arms: [CRAWL.arms[0], [[0.3, -0.3], [0.42, -0.32]]] }), {
        mood: 'open',
        held: [null, (q) => {
          q.ball(accent, 0.04, -0.01, 0.11, 0.02);
          for (const x of [-0.02, 0.045, 0.1]) q.ball(near(look, 32, 0.62), x, -0.04, 0.032, 0.024);
          q.ball(near(look, 32, 0.62), 0.04, -0.075, 0.032, 0.024);
        }],
      });
    });
  },
  baby: (pen, { wear, accent }) => pen.at(0, 0, 0.72, (p) => drawPerson(p, { ...wear, child: true, skirt: false, style: 1, shoe: wear.skin }, CRAWL, {
    mood: 'open',
    head: (q) => {
      q.form(accent, (c) => {
        c.moveTo(-0.075, -0.015);
        c.bezierCurveTo(-0.08, -0.12, 0.08, -0.12, 0.075, -0.015);
        c.quadraticCurveTo(0, -0.05, -0.075, -0.015);
      });
      for (const s of [-1, 1]) q.ball(accent, s * 0.055, -0.095, 0.024);
    },
  })),
  // The dog is the dragon
  dragon: (pen, { accent, own }) => {
    const { look } = pen;
    const coat = pick([near(look, 32, 0.6), lerpColor(look.ink, look.pale, 0.86), near(look, 24, 0.4)], own[0]);
    const scales = distinct(coat, [near(look, 130, 0.5), accent, look.pale], 80);
    pen.at(0, 0, 0.78, (p) => {
      p.poly(scales, [[-0.08, -0.5], [-0.34, -0.98], [-0.2, -0.92], [-0.1, -1.0], [0, -0.86], [0.1, -0.88], [0.08, -0.5]]);
      for (const [x, y] of [[-0.16, -0.6], [-0.06, -0.62]]) p.line(deep(look, scales, 0.4), 0.014, [x, y], [x - 0.05, y - 0.26]);
      drawDog(p, coat, deep(look, coat, 0.35));
      for (let i = 0; i < 6; i++) p.poly(scales, [[-0.36 + i * 0.1, -0.5 - i * 0.012], [-0.3 + i * 0.1, -0.62 - i * 0.012], [-0.25 + i * 0.1, -0.51 - i * 0.012]]);
      for (const x of [0.34, 0.44]) p.poly(scales, [[x, -0.8], [x + 0.01, -0.96], [x + 0.07, -0.79]]);
      // Paper flames
      p.poly(near(look, 14, 0.56), [[0.72, -0.62], [0.84, -0.74], [0.88, -0.66], [1.02, -0.68], [0.94, -0.6], [1.02, -0.52], [0.86, -0.54], [0.8, -0.48]]);
      p.poly(near(look, 46, 0.8), [[0.75, -0.61], [0.84, -0.66], [0.92, -0.61], [0.83, -0.56]], 0);
    });
  },
  cat: (pen, { own, accent }) => {
    const { look } = pen;
    const coat = pick([lerpColor(look.ink, look.pale, 0.2), near(look, 26, 0.6), lerpColor(look.ink, look.pale, 0.9)], own[0]);
    pen.at(0, 0, 0.44, (p) => drawCat(p, coat, distinct(coat, [light(look, coat, 0.6), look.ink], 60), 'bored'));
    pen.limb(accent, [[-0.06, -0.235], [0, -0.225], [0.06, -0.235]], [0.014, 0.014, 0.014]);
  },
  // Teddy keeps watch
  teddy: (pen, { accent }) => {
    const { look } = pen;
    const fur = near(look, 28, 0.5);
    for (const s of [-1, 1]) {
      pen.limb(fur, [[s * 0.05, -0.08], [s * 0.15, -0.04]], [0.05, 0.045]);
      pen.ball(light(look, fur, 0.4), s * 0.165, -0.04, 0.03, 0.036);
      pen.limb(fur, [[s * 0.08, -0.22], [s * 0.16, -0.14]], [0.034, 0.03]);
    }
    pen.ball(fur, 0, -0.14, 0.1, 0.12);
    pen.at(0, -0.31, 0.1, (p) => BEASTS.bear(p, fur, light(look, fur, 0.4), 'smile'), 0, false, 0.1);
    pen.at(0, -0.31, 1, paperHat(accent));
  },
  // Grandfather did not quite fit: two socks
  socks: (pen, { accent, other, wear }) => {
    for (const [s, color] of [[-1, accent], [1, distinct(accent, [other, pen.look.pale], 60)]] as const) {
      pen.limb(wear.low, [[s * 0.09, -0.02], [s * 0.1, -0.12]], [0.055, 0.06]);
      pen.limb(color, [[s * 0.1, -0.12], [s * 0.11, -0.2], [s * 0.15, -0.31]], [0.048, 0.05, 0.05]);
      pen.line(pen.look.pale, 0.014, [s * 0.06, -0.19], [s * 0.155, -0.2]);
      pen.line(pen.look.pale, 0.014, [s * 0.07, -0.24], [s * 0.17, -0.245]);
    }
  },
} satisfies Record<string, Resident>;
type Role = keyof typeof RESIDENTS;

// ── Seven and one ways to build a fort ─────────

/** Ground at y = 0, about 1.2 wide and 1 tall */
interface Site {
  pen: Pen;
  plaids: readonly Plaid[];
  paints: readonly string[];
  own: readonly number[];
  /** Is this extra blanket there? */
  more: (slot: number) => boolean;
  folk: (slot: number, role: Role, x: number, y: number, size?: number, mirror?: boolean) => void;
}
const cloth = (site: Site, plaid: number, hang: Hang) => {
  const wide = Math.max(Math.hypot(hang.top[1][0] - hang.top[0][0], hang.top[1][1] - hang.top[0][1]), Math.abs(hang.low[1][0] - hang.low[0][0]));
  const long = Math.abs(hang.low[0][1] - hang.top[0][1]);
  return drawCloth(site.pen, hanging(hang), site.plaids[plaid], wide * 1.1, long, hang.folds ?? 4);
};

const FORTS: readonly ((site: Site) => void)[] = [
  // Two chairs and a blanket
  (site) => {
    const { pen, paints, folk, more, own } = site;
    const wood = near(pen.look, 26, 0.44);
    pen.at(0.5, 0, 1, (p) => chair(p, wood, 0.74));
    pen.at(-0.5, 0, 1, (p) => chair(p, wood, 0.74), 0, true);
    cave(pen, (c) => {
      c.moveTo(-0.46, 0);
      c.lineTo(-0.48, -0.68);
      c.quadraticCurveTo(0, -0.5, 0.48, -0.68);
      c.lineTo(0.46, 0);
      c.closePath();
    }, 0, -0.26, 0.5);
    folk(0, 'reader', 0.0, -0.01, 0.62);
    cloth(site, 0, { top: [[-0.53, -0.76], [0.0, -0.61]], low: [[-0.56, 0], [-0.12, 0]], folds: 4, tied: -1 });
    cloth(site, 0, { top: [[0.0, -0.61], [0.53, -0.76]], low: [[0.12, 0], [0.56, 0]], folds: 4, tied: 1 });
    for (const s of [-1, 1]) pen.ball(paints[0], s * 0.44, -0.27, 0.03, 0.022);
    if (more(0)) cloth(site, 1, { top: [[-0.56, -0.78], [0.56, -0.78]], low: [[-0.58, -0.56], [0.58, -0.56]], sag: 0.13, folds: 7, wave: 0.014 });
    if (more(1)) for (const s of [-1, 1]) cloth(site, 2, { top: [[s * 0.54, -0.42], [s * 0.82, -0.4]], low: [[s * 0.55, -0.06], [s * 0.86, -0.04]], folds: 3, wave: 0.014 });
    for (const s of [-1, 1]) peg(pen, s * 0.5, -0.76, s * 0.2);
    folk(1, own[0] < 0.6 ? 'cat' : 'teddy', 0, -0.62, 0.62);
  },
  // Castle of cushions
  (site) => {
    const { pen, paints, plaids, folk, more } = site;
    cave(pen, (c) => c.rect(-0.3, -0.52, 0.6, 0.52), 0, -0.2, 0.42);
    folk(0, 'reader', 0, -0.01, 0.56);
    if (more(0)) cloth(site, 1, { top: [[-0.34, -0.66], [0.34, -0.66]], low: [[-0.32, -0.36], [0.32, -0.36]], sag: 0.05, folds: 5, wave: 0.014 });
    for (const s of [-1, 1]) {
      folk(s < 0 ? 1 : 2, s < 0 ? 'guard' : 'queen', s * 0.46, -0.76, 0.5, s > 0);
      for (let i = 0; i < 5; i++) {
        const plain = (i + (s > 0 ? 1 : 0)) % 2;
        cushion(pen, plain ? paints[(i + (s > 0 ? 2 : 0)) % paints.length] : plaids[(i / 2 + (s > 0 ? 1 : 0)) % 3 | 0], s * (0.45 + (i % 2) * 0.012), -0.08 - i * 0.152, 0.38 - i * 0.008, 0.17, s * ((i % 3) - 1) * 0.03);
      }
      for (const k of [-1, 1]) cushion(pen, paints[k > 0 ? 1 : 3 % paints.length], s * 0.45 + k * 0.125, -0.8, 0.11, 0.12);
    }
    for (const s of [-1, 1]) cushion(pen, plaids[2], s * 0.2, -0.07, 0.16, 0.15, s * 0.05);
    if (more(1)) for (const s of [-1, 1]) {
      pen.line(near(pen.look, 32, 0.6), 0.02, [s * 0.62, -0.7], [s * 0.62, -1.14]);
      cloth(site, 0, { top: [[s * 0.62, -1.12], [s * 0.84, -1.08]], low: [[s * 0.62, -0.94], [s * 0.82, -0.92]], folds: 2, wave: 0.016 });
    }
  },
  // Tent over a washing line
  (site) => {
    const { pen, folk, more, paints } = site;
    const { look } = pen;
    pen.curve(look.pale, 0.014, [[-1.0, -1.0], [-0.4, -0.9], [0, -0.88], [0.4, -0.9], [1.0, -1.0]]);
    cave(pen, (c) => {
      c.moveTo(0, -0.86);
      c.lineTo(-0.44, 0);
      c.lineTo(0.44, 0);
      c.closePath();
    }, 0, -0.24, 0.5);
    folk(0, 'knight', 0, -0.01, 0.5);
    cloth(site, 0, { top: [[-0.1, -0.87], [0.0, -0.87]], low: [[-0.66, 0], [-0.17, 0]], folds: 4, wave: 0.016 });
    cloth(site, 0, { top: [[0.0, -0.87], [0.1, -0.87]], low: [[0.17, 0], [0.66, 0]], folds: 4, wave: 0.016 });
    if (more(0)) for (const s of [-1, 1]) cloth(site, 1, { top: [[s * 0.02, -0.89], [s * 0.13, -0.88]], low: [[s * 0.2, -0.46], [s * 0.45, -0.38]], folds: 3, wave: 0.014 });
    for (const x of [-0.09, 0.0, 0.09]) peg(pen, x, -0.88);
    if (more(1)) for (const s of [-1, 1]) {
      cloth(site, 2, { top: [[s * 0.5, -0.92], [s * 0.76, -0.95]], low: [[s * 0.52, -0.6], [s * 0.77, -0.62]], folds: 2, wave: 0.012 });
      for (const x of [0.53, 0.73]) peg(pen, s * x, -0.93);
    }
    for (const s of [-1, 1]) cushion(pen, paints[s > 0 ? 0 : 2 % paints.length], s * 0.6, -0.05, 0.26, 0.12, s * 0.1);
  },
  // Under the table, with a guard on it
  (site) => {
    const { pen, folk, more, own, paints } = site;
    const { look } = pen;
    folk(0, 'pirate', -0.26, -0.6, 0.56);
    if (more(1)) {
      cushion(pen, site.plaids[2], 0.26, -0.67, 0.36, 0.14, 0.02);
      cushion(pen, paints[1], 0.28, -0.8, 0.3, 0.13, -0.06);
      folk(1, 'teddy', 0.28, -0.85, 0.6);
    } else folk(1, 'teddy', 0.28, -0.6, 0.6);
    const wood = near(look, 26, 0.4);
    for (const s of [-1, 1]) pen.box(wood, s * 0.55 - 0.025, -0.58, 0.05, 0.58);
    const rim = cloth(site, 0, { top: [[-0.6, -0.6], [0.6, -0.6]], low: [[-0.64, 0], [0.64, 0]], folds: 9, wave: 0.016 });
    glowThrough(pen, rim, 0.3, -0.24, 0.42, shadow(Math.floor(own[1] * 2)));
    // One corner is pegged up
    cave(pen, (c) => {
      c.moveTo(-0.44, 0.005);
      c.quadraticCurveTo(-0.38, -0.36, -0.2, -0.44);
      c.quadraticCurveTo(-0.02, -0.32, 0.0, 0.005);
      c.closePath();
    }, -0.2, -0.12, 0.34);
    folk(2, 'baby', -0.2, 0.0, 0.72);
    peg(pen, -0.2, -0.45, 0.2);
    pen.box(light(look, wood, 0.2), -0.64, -0.63, 1.28, 0.045, 0.012);
    if (more(0)) cloth(site, 1, { top: [[-0.36, -0.635], [0.36, -0.635]], low: [[-0.34, -0.42], [0.34, -0.42]], folds: 5, wave: 0.012 });
  },
  // Tunnel over hoops
  (site) => {
    const { pen, folk, more, own } = site;
    folk(1, 'socks', 0.6, -0.02, 0.8);
    if (more(1)) {
      cloth(site, 1, { top: [[-0.2, -0.95], [0.16, -0.95]], low: [[-0.32, -0.3], [0.3, -0.3]], folds: 5, wave: 0.016 });
      pen.line(near(pen.look, 30, 0.5), 0.026, [-0.26, -0.96], [0.22, -0.96]);
      for (const x of [-0.16, 0.12]) peg(pen, x, -0.95);
    }
    const tunnel: Sheet = (u, v) => {
      const x = mix(-0.44, 0.62, u);
      const hoop = Math.abs(Math.cos(u * Math.PI * 3)) ** 0.6;
      const tall = 0.42 + hoop * 0.055;
      const a = v * Math.PI * 0.5;
      return [x + Math.sin(a) * 0.02 - Math.cos(a) * 0.05, -tall * Math.cos(a) ** 0.8 + Math.sin(u * 40) * 0.006 * v];
    };
    const rim = drawCloth(pen, tunnel, site.plaids[0], 1.2, 0.56);
    for (const u of [0.02, 0.335, 0.667, 0.98]) pen.curve(withAlpha(pen.look.ink, 0.35), 0.014, Array.from({ length: 6 }, (_, k) => tunnel(u, k / 5)));
    glowThrough(pen, rim, 0.18, -0.2, 0.4, shadow(Math.floor(own[1] * 2) + 1));
    cave(pen, (c) => c.ellipse(-0.48, -0.225, 0.16, 0.235, 0, 0, TAU), -0.46, -0.2, 0.26);
    pen.stroke(pen.look.pale, 0.02, (c) => c.ellipse(-0.48, -0.225, 0.165, 0.24, 0, 0, TAU));
    folk(0, 'baby', -0.6, 0.02, 0.8, true);
    if (more(0)) cloth(site, 2, { top: [[-0.02, -0.46], [0.36, -0.45]], low: [[-0.02, -0.12], [0.4, -0.12]], folds: 3, wave: 0.012 });
    folk(2, 'cat', 0.4, -0.45, 0.6);
  },
  // Dome under an umbrella
  (site) => {
    const { pen, folk, more, paints } = site;
    const { look } = pen;
    cave(pen, (c) => {
      c.moveTo(-0.48, 0);
      c.lineTo(-0.44, -0.6);
      c.lineTo(0.44, -0.6);
      c.lineTo(0.48, 0);
      c.closePath();
    }, 0.05, -0.36, 0.5);
    pen.line(near(look, 28, 0.4), 0.022, [0, -0.9], [0, -0.1]);
    pen.disc(withAlpha(look.pale, 0.5), 0.1, -0.46, 0.09);
    pen.ball(near(look, 48, 0.88), 0.1, -0.46, 0.045, 0.055);
    pen.line(look.ink, 0.012, [0.0, -0.56], [0.1, -0.52]);
    folk(0, 'reader', -0.02, -0.01, 0.6);
    for (const s of [-1, 1]) cloth(site, 1, { top: [[s * 0.12, -0.62], [s * 0.54, -0.6]], low: [[s * 0.2, 0], [s * 0.6, 0]], folds: 4, wave: 0.018, tied: s });
    if (more(0)) for (const s of [-1, 1]) cloth(site, 2, { top: [[s * 0.36, -0.61], [s * 0.6, -0.57]], low: [[s * 0.42, -0.1], [s * 0.72, -0.06]], folds: 3, wave: 0.016 });
    const dome: Sheet = (u, v) => {
      const a = Math.PI * (1 + u);
      const scallop = v > 0.98 ? Math.abs(Math.sin(u * Math.PI * 5)) * 0.05 : 0;
      return [Math.cos(a) * 0.62 * Math.sin(v * 1.571), -0.98 + (1 - Math.cos(v * 1.571)) * (0.38 - Math.sin(Math.PI * u) * 0.0) - scallop];
    };
    const spread: Sheet = (u, v) => [mix(-0.62, 0.62, u) * Math.sin(Math.min(1, v + 0.001) * 1.571) ** 0.8, dome(u, v)[1]];
    drawCloth(pen, spread, site.plaids[0], 1.3, 0.5);
    for (let i = 1; i < 5; i++) pen.curve(withAlpha(look.ink, 0.45), 0.01, Array.from({ length: 6 }, (_, k) => spread(i / 5, k / 5)));
    pen.line(look.ink, 0.024, [0, -0.98], [0, -1.05]);
    if (more(1)) fairyLights(pen, [-0.6, -0.6], [0.6, -0.6], 0.08, 8);
    for (const s of [-1, 1]) cushion(pen, paints[s > 0 ? 1 : 0], s * 0.58, -0.06, 0.26, 0.14, s * 0.06);
  },
  // Sofa that has become a ship
  (site) => {
    const { pen, folk, more, paints, plaids } = site;
    const { look } = pen;
    const wood = near(look, 30, 0.56);
    const sofa = toned(look, paints[0], 0.44);
    pen.limb(wood, [[0.08, -0.4], [0.08, -1.2]], [0.016, 0.013]);
    const sail: Sheet = (u, v) => {
      const belly = Math.sin(v * Math.PI) * 0.1;
      return [0.1 + u * (0.5 + v * 0.06) + belly * u, -1.14 + v * 0.62 + u * 0.05 - Math.sin(u * Math.PI) * 0.04 * v];
    };
    drawCloth(pen, sail, plaids[0], 0.6, 0.62);
    if (more(0)) drawCloth(pen, (u, v) => [0.06 - (1 - v * 0.0) * u * 0.42 * (0.25 + v * 0.75), -1.1 + v * 0.52 + Math.sin(u * 3) * 0.03], plaids[1], 0.42, 0.5);
    for (const y of [-1.13, -0.54]) peg(pen, 0.09, y, 1.57);
    pen.poly(paints[1], [[0.08, -1.2], [-0.1, -1.16], [0.08, -1.11]]);
    pen.box(deep(look, sofa, 0.18), -0.6, -0.58, 1.2, 0.5, [0.1, 0.1, 0, 0]);
    folk(0, 'pirate', -0.3, -0.28, 0.6);
    folk(1, 'guard', 0.36, -0.28, 0.56, true);
    pen.box(sofa, -0.56, -0.32, 1.12, 0.26, 0.04);
    if (more(1)) cloth(site, 2, { top: [[-0.36, -0.33], [0.1, -0.33]], low: [[-0.38, -0.02], [0.12, -0.03]], folds: 4, wave: 0.014 });
    for (const s of [-1, 1]) {
      pen.box(light(look, sofa, 0.12), s * 0.62 - 0.1, -0.46, 0.2, 0.42, [0.09, 0.09, 0.02, 0.02]);
      pen.box(near(look, 26, 0.36), s * 0.62 - 0.05, -0.04, 0.05, 0.04);
    }
    cushion(pen, plaids[2], 0.38, -0.36, 0.26, 0.2, 0.2);
    // Waves of a blue towel
    pen.form(near(look, 210, 0.56), (c) => {
      c.moveTo(-0.84, 0.03);
      for (let i = 0; i < 9; i++) c.quadraticCurveTo(-0.84 + (i + 0.5) * 0.187, -0.1, -0.84 + (i + 1) * 0.187, 0);
      c.lineTo(0.84, 0.05);
      c.lineTo(-0.84, 0.05);
      c.closePath();
    });
  },
  // Tower of cardboard boxes
  (site) => {
    const { pen, folk, more, paints } = site;
    const { look } = pen;
    const card = near(look, 32, 0.62);
    const box = (x: number, y: number, bw: number, bh: number, shade: number) => {
      pen.box(deep(look, card, shade), x - bw / 2, y - bh, bw, bh, 0.008);
      pen.line(deep(look, card, 0.35), 0.012, [x - bw / 2 + 0.02, y - bh * 0.5], [x + bw / 2 - 0.02, y - bh * 0.5]);
      pen.flat(light(look, card, 0.35), x - 0.03, y - bh, 0.06, bh);
    };
    box(-0.36, 0, 0.44, 0.4, 0.08);
    box(0.36, 0, 0.44, 0.42, 0.02);
    box(0.02, -0.41, 0.5, 0.36, 0.1);
    cave(pen, (c) => c.roundRect(-0.13, -0.34, 0.26, 0.34, [0.13, 0.13, 0, 0]), 0, -0.12, 0.26);
    folk(0, 'baby', 0.02, 0.01, 0.62);
    cave(pen, (c) => c.roundRect(-0.13, -0.72, 0.3, 0.27, 0.02), 0.02, -0.56, 0.22);
    pen.clip((c) => c.rect(-0.13, -0.9, 0.3, 0.45), () => folk(1, 'queen', 0.02, -0.22, 0.54));
    for (const s of [-1, 1]) pen.poly(card, [[0.02 + s * 0.15, -0.72], [0.02 + s * 0.27, -0.75], [0.02 + s * 0.27, -0.46], [0.02 + s * 0.15, -0.45]]);
    // Pointed roof
    const roof: Sheet = (u, v) => [0.02 + (u - 0.5) * (0.06 + v * 0.72), -1.1 + v * 0.34 + Math.cos(u * TAU * 4) * 0.012 * v + Math.sin(u * Math.PI) * 0.03 * v];
    drawCloth(pen, roof, site.plaids[0], 0.72, 0.42, 4);
    pen.poly(paints[0], [[0.02, -1.1], [0.02, -1.24], [0.2, -1.18]]);
    pen.line(look.ink, 0.012, [0.02, -1.08], [0.02, -1.24]);
    for (const s of [-1, 1]) if (more(s > 0 ? 1 : 0)) {
      cloth(site, s > 0 ? 1 : 2, { top: [[s * 0.18, -0.43], [s * 0.6, -0.43]], low: [[s * 0.2, -0.02], [s * 0.64, -0.02]], folds: 4, wave: 0.016 });
      peg(pen, s * 0.24, -0.43);
      peg(pen, s * 0.54, -0.43);
    } else {
      cave(pen, (c) => c.arc(s * 0.38, -0.22, 0.08, 0, TAU), s * 0.38, -0.2, 0.1);
    }
    folk(2, 'cat', 0.46, -0.43, 0.56);
  },
];

/** Who stands on the carpet between two forts */
const OUTSIDE: readonly Role[] = ['dragon', 'parent', 'carrier', 'guard', 'pegger', 'knight', 'teddy', 'dragon'];

// scheme-mode: semantic — rooms tinted from several hues, cloth from pairs of strong colours on pale
export const pillowFortBuilders: PatternGenerator = {
  name: 'pillow-fort-builders',
  displayName: 'Pillow Fort Builders',
  description:
    'Living rooms full of forts made of cushions, chairs, clothes pegs and checked blankets: gingham, madras, argyle and patchwork fold over tents, tunnels and a sofa ship, with colander knights, a dog as the dragon and parents who want to come in.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fortSize = getParam(options, paramDefs, 'fortSize');
    const blankets = getParam(options, paramDefs, 'blankets');
    const garrison = getParam(options, paramDefs, 'garrison');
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

    const F = 0.43 * fortSize;
    const rowH = F * 1.5;
    const pitch = F * 1.98;
    const span = Math.ceil(w / pitch) + 1;
    const storeys = Math.ceil(h / rowH) + 1;
    for (let j = -storeys; j <= storeys; j++) {
      const top = (j + scene[0] - 0.5) * rowH;
      if (top > h || top + rowH < -h) continue;
      const room = rolls(place(1, j), 6);
      const hue = brights[wrap(j * 2 + Math.floor(scene[1] * 7), brights.length)];
      const wall = toned(look, hue, night ? 0.26 : 0.74);
      const ground = top + rowH - F * 0.17;
      const skirting = ground - F * 0.13;

      // ── Wallpaper, floor and carpet
      pen.flat(wall, -w, top, w * 2, rowH);
      const paper = night ? light(look, wall, 0.09) : light(look, wall, 0.24);
      const step = F * 0.16;
      for (let i = Math.floor(-w / step) - 1; i * step < w; i++) {
        const x = (i + room[0]) * step;
        if (wrap(j, 2)) pen.flat(paper, x, top, step * 0.5, skirting - top);
        else for (let k = 0; top + k * step < skirting; k++) if (wrap(i + k, 2)) star(pen, paper, x, top + (k + 0.4) * step, step * 0.22);
      }
      const wood = toned(look, look.single ? brights[0] : nearestHue(brights, 28), night ? 0.34 : 0.5);
      pen.flat(wood, -w, skirting, w * 2, top + rowH - skirting);
      for (let k = 1; k < 4; k++) pen.flat(deep(look, wood, 0.22), -w, skirting + ((top + rowH - skirting) * k) / 4, w * 2, 0.004);
      pen.flat(light(look, wall, 0.6), -w, skirting - F * 0.05, w * 2, F * 0.05);
      pen.flat(deep(look, wall, 0.4), -w, skirting - 0.003, w * 2, 0.005);

      for (let i = -span; i <= span; i++) {
        const own = rolls(place(2, i, j), 40);
        const x = (i + (wrap(j, 2) ? 0.5 : 0) + scene[2] - 0.5 + (own[0] - 0.5) * 0.1) * pitch;
        const kind = wrap(i * 3 + j * 5 + Math.floor(scene[3] * FORTS.length), FORTS.length);

        // On the wall between two forts: a window, a lamp or shelves
        pen.at(x + pitch / 2, ground - F * 0.13, F, (p) => {
          const what = wrap(i + j * 2 + Math.floor(scene[4] * 3), 3);
          const frame = light(look, wall, 0.75);
          if (what === 0) {
            const sky = near(look, 225, night ? 0.16 : 0.3);
            p.box(frame, -0.24, -1.02, 0.48, 0.52, 0.01);
            p.flat(sky, -0.205, -0.985, 0.41, 0.45);
            p.disc(near(look, 48, 0.88), 0.09, -0.86, 0.062);
            for (const [sx, sy] of [[-0.1, -0.7], [0.13, -0.66]]) for (const k of [-1, 0, 1]) p.disc(light(look, sky, 0.3), sx + k * 0.045, sy - (k ? 0 : 0.02), 0.04, 0.03);
            p.flat(frame, -0.012, -0.985, 0.024, 0.45);
            p.flat(frame, -0.205, -0.78, 0.41, 0.024);
            for (const s of [-1, 1]) p.blob(toned(look, pick(brights, own[1]), 0.5), [[s * 0.3, -1.06], [s * 0.1, -1.06], [s * 0.17, -0.8], [s * 0.26, -0.66], [s * 0.24, -0.44], [s * 0.34, -0.44], [s * 0.34, -0.8]]);
            p.limb(near(look, 40, 0.6), [[-0.38, -1.06], [0.38, -1.06]], [0.014, 0.014]);
          } else if (what === 1) {
            const shade = toned(look, pick(brights, own[1]), 0.66);
            p.disc(withAlpha(near(look, 48, 0.88), 0.24), 0, -0.78, 0.36);
            p.line(ink, 0.022, [0, 0], [0, -0.72]);
            p.ball(ink, 0, 0, 0.12, 0.022);
            p.poly(light(look, shade, 0.4), [[-0.1, -0.92], [0.1, -0.92], [0.18, -0.68], [-0.18, -0.68]]);
          } else {
            for (const y of [-0.62, -0.86]) {
              for (let k = 0; k < 6; k++) {
                const tall = 0.11 + ((own[2] + k * 0.37) % 1) * 0.07;
                p.box(toned(look, brights[wrap(k + (y < -0.7 ? 3 : 0), brights.length)], 0.5), -0.23 + k * 0.05, y - tall, 0.045, tall, 0.004);
              }
              p.ball(pick(brights, own[3]), 0.15, y - 0.05, 0.05);
              p.box(near(look, 28, 0.42), -0.28, y, 0.56, 0.03, 0.006);
            }
          }
        }, 0, false, 0.016);

        const rug = toned(look, brights[wrap(i + j + Math.floor(own[4] * 3), brights.length)], night ? 0.4 : 0.56);
        pen.ball(rug, x, ground + F * 0.01, F * 0.84, F * 0.1);
        pen.stroke(light(look, rug, 0.5), F * 0.016, (c) => c.ellipse(x, ground + F * 0.01, F * 0.77, F * 0.078, 0, 0, TAU));

        const shift = Math.floor(own[5] * brights.length);
        const colour = (k: number) => brights[wrap(shift + k, brights.length)];
        const plaidOf = (k: number) => WEAVES[wrap(kind + i * 2 + j + k * 3 + Math.floor(scene[5] * WEAVES.length), WEAVES.length)](look, ...([k, k + 1, k + 2].map((n) => toned(look, colour(n), 0.54)) as [string, string, string]));
        const plaids = [0, 1, 2, 3].map(plaidOf);
        const paints = [1, 3, 2, 4].map((k) => toned(look, colour(k), 0.6));
        const someone = (nth: number, role: Role, p: Pen, px: number, py: number, size: number, mirror: boolean) => {
          const roll = rolls(place(3, i, j, nth), 20);
          if (roll[0] > garrison) return;
          const wear = wearOf(look, roll.slice(1, 13), wall);
          const accent = distinct(wear.top, [pick(brights, roll[13]), pick(brights, roll[14]), pale], 80);
          p.at(px, py, size, (q) => RESIDENTS[role](q, { wear, accent, other: pick(brights, roll[15]), own: roll.slice(16), plaid: plaids[3] }), 0, mirror, 0.02);
        };
        pen.at(x, ground, F, (p) => FORTS[kind]({
          pen: p,
          plaids,
          paints,
          own: own.slice(6, 12),
          more: (slot) => own[12 + slot] < blankets,
          folk: (slot, role, px, py, size = 0.6, mirror = false) => someone(slot, role, p, px, py, size * 0.95, mirror),
        }), 0, false, 0.011);

        // On the carpet
        const role = OUTSIDE[wrap(i * 3 + j * 2 + Math.floor(scene[6] * OUTSIDE.length), OUTSIDE.length)];
        pen.at(x + pitch / 2, ground + F * 0.06, F, (p) => {
          p.disc(withAlpha(ink, 0.24), 0, 0.01, 0.24, 0.035);
          someone(8, role, p, role === 'parent' ? -0.1 : 0, 0, role === 'teddy' ? 0.8 : 0.58, own[16] < 0.5);
        }, 0, false, 0.011);
        pen.at(x + pitch * (0.32 + own[17] * 0.06), ground + F * 0.1, F, (p) => {
          // Toy bricks
          for (const [bx, by, k] of [[0, 0, 0], [0.075, 0, 1], [0.03, -0.066, 2]] as const) p.box(toned(look, colour(k), 0.58), bx, by - 0.064, 0.064, 0.064, 0.006);
        }, 0, own[18] < 0.5, 0.011);
      }
      // Beam below this storey
      pen.flat(deep(look, wall, 0.72), -w, top + rowH - F * 0.02, w * 2, F * 0.05);
    }
    ctx.restore();
  },
};
