import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flakeSize', label: 'Flake Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bursting', label: 'Bursting', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'fans', label: 'Popcorn Fans', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
  mouse: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.ball(color, s * 0.86, -0.72, 0.58);
      pen.disc(trim, s * 0.86, -0.72, 0.36);
    }
    pen.blob(color, [[-0.86, -0.3], [0, -0.82], [0.86, -0.3], [0.62, 0.44], [0, 0.9], [-0.62, 0.44]]);
    const line = beastFace(pen, color, mood, 0.36, -0.08, 0.15);
    pen.ball(near(pen.look, 8, 0.6), 0, 0.66, 0.2, 0.17, 0, 0);
    if (mood === 'open') pen.disc(line, 0, 0.98, 0.12, 0.1);
    for (const s of [-1, 1]) pen.line(line, 0.05, [s * 0.4, 0.46], [s * 1.02, 0.36]);
  },
} satisfies Record<string, Beast>;
// ── Popcorn, with a radius of about 1 ─────────

interface Corn {
  /** Light, shade, toasted edge, hull and outline */
  puff: string;
  shade: string;
  toast: string;
  hull: string;
  edge: string;
  kernel: string;
}

function kernel(pen: Pen, corn: Corn, open: number) {
  const { look } = pen;
  if (open > 0) for (const [x, y, r] of [[-0.34, -0.52, 0.5], [0.4, -0.46, 0.44], [0, -0.8, 0.46]] as const) pen.ball(corn.puff, x * open, y * open - 0.1, r * open + 0.12, undefined, 0, 0.16);
  pen.form(corn.kernel, (c) => {
    c.moveTo(0, 1);
    c.bezierCurveTo(-0.5, 0.7, -0.95, 0.2, -0.78, -0.4);
    if (open > 0) {
      c.lineTo(-0.36, -0.02);
      c.lineTo(-0.1, -0.44);
      c.lineTo(0.2, 0.04);
      c.lineTo(0.46, -0.5);
    } else c.bezierCurveTo(-0.5, -0.98, 0.5, -0.98, 0.78, -0.4);
    c.lineTo(0.78, -0.4);
    c.bezierCurveTo(0.95, 0.2, 0.5, 0.7, 0, 1);
    c.closePath();
  }, 0.16, corn.edge);
  pen.facet(light(look, corn.kernel, 0.7), [-0.2, 0.62], [0.2, 0.62], [0, 0.94]);
  pen.curve(light(look, corn.kernel, 0.6), 0.15, [[-0.5, 0], [-0.46, 0.24], [-0.32, 0.46]]);
}

/** One flake: no two have the same lobes. `open` below 1 is a flake that has only just burst. */
function flake(pen: Pen, corn: Corn, own: readonly number[], open = 1) {
  const { pixel } = pen;
  const kind = own[0] < 0.38 ? 'cloud' : own[0] < 0.7 ? 'butterfly' : own[0] < 0.86 ? 'ball' : 'claw';
  const lobes: [number, number, number][] = [];
  const at = (i: number) => own[1 + (i % 9)];
  if (kind === 'cloud') {
    const n = 5 + Math.floor(own[1] * 3);
    for (let i = 0; i < n; i++) lobes.push([...polar(0.56 + at(i + 1) * 0.14, (i / n) * TAU + at(i + 3) * 0.5), 0.36 + at(i + 2) * 0.2]);
    lobes.push([0.05, -0.04, 0.5]);
  } else if (kind === 'butterfly') {
    for (const s of [-1, 1]) {
      const [a, b] = [at(s + 2), at(s + 5)];
      lobes.push([s * 0.58, -0.4 - a * 0.14, 0.4 + b * 0.14], [s * (0.34 + a * 0.1), -0.72 - b * 0.12, 0.28], [s * 0.88, -0.08, 0.27 + a * 0.08], [s * 0.42, 0.42 + b * 0.1, 0.34 + a * 0.1]);
    }
    lobes.push([0, -0.02, 0.38]);
  } else if (kind === 'ball') {
    lobes.push([0, -0.12, 0.72]);
    for (let i = 0; i < 7; i++) lobes.push([...polar(0.68, i * 0.8 + 2.9, 0, -0.12), 0.24 + at(i) * 0.1]);
  } else {
    for (let i = 0; i < 4; i++) {
      const a = -2.7 + i * 0.75 + at(i) * 0.3;
      lobes.push([...polar(0.42, a), 0.34], [...polar(0.82, a), 0.24 + at(i + 4) * 0.12]);
    }
    lobes.push([0, 0.22, 0.4]);
  }
  const r = (value: number) => value * (0.75 + 0.25 * open);
  const outline = (more: number, color: string) => pen.form(color, (c) => {
    for (const [x, y, size] of lobes) {
      c.moveTo(x * open + r(size) + more, y * open);
      c.arc(x * open, y * open, r(size) + more, 0, TAU);
    }
  }, 0);
  outline(Math.max(0.075, 0.6 / pixel), corn.edge);
  outline(0, corn.puff);
  if (pixel < 9) return;
  // Every lobe turns away from the light at its lower side
  for (const [i, [x, y, size]] of lobes.entries()) {
    const [cx, cy, s] = [x * open, y * open, r(size)];
    pen.form(corn.shade, (c) => {
      c.arc(cx, cy, s * 0.98, 0.15, 2.5);
      c.quadraticCurveTo(cx + s * 0.02, cy + s * 0.62, cx + s * 0.97, cy + s * 0.15);
    }, 0);
    if (at(i + 2) > 0.6) pen.disc(corn.toast, cx - s * 0.5, cy - s * 0.42, s * 0.3, s * 0.2, -0.7);
  }
  for (const [x, y, size] of lobes) pen.stroke(corn.shade, 0.055, (c) => c.arc(x * open, y * open, r(size) * 0.94, 2.9, 4.6));
  const turn = own[9] * 3;
  pen.blob(corn.hull, [polar(0.24, turn, 0, 0.06), polar(0.16, turn + 1.2, 0, 0.06), polar(0.3, turn + 2.6, 0, 0.06), polar(0.06, turn + 4.4, 0, 0.06)], 0.05);
  pen.blob(corn.kernel, [polar(0.34, turn + 3.4, 0.05, 0.04), polar(0.16, turn + 4.0, 0.05, 0.04), polar(0.1, turn + 5, 0.05, 0.04)], 0.04);
}

// ── What the popcorn comes out of; each stands on y = 0 ─────────

interface Source {
  /** Where the flakes start */
  mouth: Dot;
  draw: (pen: Pen, color: string, trim: string, corn: Corn, own: readonly number[]) => void;
}
const metal = (look: Look, level = 0.42) => lerpColor(look.ink, look.pale, level);

/** A heap of flakes that swells over a rim */
function heap(pen: Pen, corn: Corn, x: number, y: number, half: number, size: number, own: readonly number[]) {
  const count = Math.max(3, Math.round((half * 2) / (size * 1.25)));
  for (let row = 1; row >= 0; row--) for (let i = 0; i < count - row; i++) {
    const t = count - row > 1 ? i / (count - row - 1) : 0.5;
    const list = own.map((value, k) => (value + i * 0.37 + row * 0.21 + k * 0.13) % 1);
    pen.at(x + mix(-half, half, t) * (row ? 0.7 : 1), y - row * size * 1.05 - Math.sin(t * Math.PI) * size * 0.7, size * 0.84, (p) => flake(p, corn, list), list[2] * 6);
  }
}
function flames(pen: Pen, x: number, half: number, tall: number) {
  const { look } = pen;
  const n = 5;
  for (let i = 0; i < n; i++) {
    const cx = x + mix(-half, half, i / (n - 1));
    const high = tall * (i % 2 ? 1 : 0.76);
    for (const [s, color] of [[1, near(look, 18, 0.58)], [0.55, near(look, 48, 0.84)]] as const) pen.blob(color, [[cx - 0.02 * s, 0], [cx - 0.012 * s, -high * 0.5 * s], [cx + 0.003, -high * s], [cx + 0.016 * s, -high * 0.4 * s], [cx + 0.018 * s, 0]], 0);
  }
}
/** Paper with stripes, wider at the top; `zig` cuts its edge */
function stripedPaper(pen: Pen, color: string, low: number, high: number, tall: number, zig: boolean) {
  const { look } = pen;
  const n = 7;
  const at = (u: number, v: number): Dot => [mix(mix(-low, low, u), mix(-high, high, u), v), -tall * v];
  const edge = (u: number): Dot => {
    const [x, y] = at(u, 1);
    return [x, y + (zig ? (Math.round(u * n * 2) % 2 ? -0.014 : 0.006) : Math.sin(u * Math.PI) * 0.012)];
  };
  pen.form(look.pale, (c) => {
    c.moveTo(...at(0, 0));
    for (let i = 0; i <= n * 2; i++) c.lineTo(...edge(i / (n * 2)));
    c.lineTo(...at(1, 0));
    c.closePath();
  });
  for (let i = 0; i < n; i += 2) pen.facet(color, at(i / n, 0), edge(i / n), edge((i + 0.5) / n), edge((i + 1) / n), at((i + 1) / n, 0));
  pen.facet(withAlpha(look.ink, 0.13), at(0.72, 0), edge(5 / 7), edge(5.5 / 7), edge(6 / 7), edge(6.5 / 7), edge(1), at(1, 0));
}

const SOURCES: readonly Source[] = [
  // Frying pan on a gas ring
  {
    mouth: [0, -0.115],
    draw(pen, color, trim, corn, own) {
      const { look } = pen;
      flames(pen, 0, 0.085, 0.052);
      pen.box(metal(look, 0.25), -0.12, -0.016, 0.24, 0.018, 0.006);
      for (const x of [-0.1, 0.1]) pen.line(look.ink, 0.01, [x, -0.01], [x * 0.94, -0.058]);
      pen.limb(trim, [[0.15, -0.098], [0.24, -0.115], [0.325, -0.125]], [0.011, 0.013, 0.015]);
      pen.disc(look.pale, 0.312, -0.124, 0.005);
      pen.ball(metal(look, 0.2), 0, -0.108, 0.168, 0.032);
      pen.form(color, (c) => {
        c.moveTo(-0.168, -0.108);
        c.bezierCurveTo(-0.15, -0.03, 0.15, -0.03, 0.168, -0.108);
        c.bezierCurveTo(0.13, -0.066, -0.13, -0.066, -0.168, -0.108);
      });
      heap(pen, corn, 0, -0.098, 0.105, 0.034, own);
      pen.curve(light(look, color, 0.5), 0.007, [[-0.125, -0.074], [-0.06, -0.054], [0, -0.05]]);
    },
  },
  // Pot whose lid flies away
  {
    mouth: [0, -0.2],
    draw(pen, color, trim, corn, own) {
      const { look } = pen;
      flames(pen, 0, 0.08, 0.036);
      for (const s of [-1, 1]) pen.limb(trim, [[s * 0.13, -0.165], [s * 0.18, -0.165], [s * 0.18, -0.125], [s * 0.13, -0.125]], [0.009, 0.01, 0.01, 0.009]);
      const shape = (c: Ctx) => c.roundRect(-0.14, -0.2, 0.28, 0.17, [0.01, 0.01, 0.04, 0.04]);
      pen.form(color, shape);
      pen.clip(shape, () => {
        for (const x of [-0.09, -0.03, 0.03, 0.09]) star(pen, light(look, color, 0.75), x, -0.11, 0.021);
        pen.flat(withAlpha(look.ink, 0.16), 0.08, -0.22, 0.1, 0.22);
        pen.flat(trim, -0.15, -0.06, 0.3, 0.012);
      });
      heap(pen, corn, 0, -0.205, 0.1, 0.034, own);
      pen.limb(light(look, color, 0.3), [[-0.142, -0.196], [0.142, -0.196]], [0.009, 0.009]);
    },
  },
  // Machine on wheels
  {
    mouth: [0, -0.4],
    draw(pen, color, trim, corn, own) {
      const { look } = pen;
      const gold = near(look, 46, 0.8);
      for (const x of [-0.105, 0.105]) {
        pen.ball(gold, x, -0.038, 0.038);
        pen.disc(color, x, -0.038, 0.012);
        for (let i = 0; i < 6; i++) pen.line(deep(look, gold, 0.6), 0.005, [x, -0.038], polar(0.03, i * 1.047, x, -0.038));
      }
      pen.box(color, -0.15, -0.165, 0.3, 0.12, 0.012);
      pen.box(look.pale, -0.12, -0.148, 0.24, 0.078, 0.01, 0.004);
      for (const x of [-0.07, 0, 0.07]) star(pen, x ? trim : color, x, -0.108, 0.028);
      const glass = (c: Ctx) => c.roundRect(-0.14, -0.35, 0.28, 0.185, 0.006);
      pen.form(lerpColor(near(look, 48, 0.86), look.pale, 0.55), glass);
      pen.clip(glass, () => {
        pen.line(metal(look, 0.4), 0.01, [0, -0.36], [0, -0.3]);
        pen.at(0.01, -0.29, 1, (p) => p.form(metal(look, 0.5), (c) => {
          c.moveTo(-0.05, -0.02);
          c.lineTo(0.05, -0.02);
          c.bezierCurveTo(0.05, 0.04, -0.05, 0.04, -0.05, -0.02);
        }), -0.4);
        heap(pen, corn, -0.01, -0.178, 0.12, 0.03, own);
        for (let i = 0; i < 6; i++) pen.at(-0.09 + i * 0.036, -0.25 - ((i * 0.6) % 1) * 0.06, 0.013, (p) => flake(p, corn, own.map((value) => (value + i * 0.3) % 1)), i);
        pen.facet(withAlpha(look.pale, 0.55), [-0.12, -0.16], [-0.04, -0.36], [0, -0.36], [-0.08, -0.16]);
      });
      for (const s of [-1, 1]) pen.box(gold, s * 0.142 - 0.008, -0.355, 0.016, 0.195, 0.004);
      // The two halves of the roof stand open
      for (const s of [-1, 1]) pen.at(s * 0.15, -0.352, 1, (p) => {
        for (let i = 0; i < 4; i++) p.form(i % 2 ? look.pale : color, (c) => {
          c.moveTo(0, -i * 0.034);
          c.lineTo(0, -(i + 1) * 0.034);
          c.lineTo(s * 0.05, -(i + 1) * 0.034 - 0.006);
          c.quadraticCurveTo(s * 0.066, -(i + 0.5) * 0.034, s * 0.05, -i * 0.034 - 0.006);
          c.closePath();
        }, 0.004);
      }, s * 0.7);
    },
  },
  // Paper bag that splits
  {
    mouth: [0, -0.24],
    draw(pen, color, _trim, corn, own) {
      heap(pen, corn, 0, -0.236, 0.1, 0.036, own);
      stripedPaper(pen, color, 0.095, 0.125, 0.235, true);
      const { look } = pen;
      pen.poly(deep(look, look.pale, 0.62), [[0.02, -0.15], [0.05, -0.12], [0.03, -0.09], [0.07, -0.05], [0.0, -0.07], [-0.01, -0.12]], 0.004);
      for (const [i, x, y, s] of [[0, 0.03, -0.1, 0.026], [1, 0.055, -0.055, 0.03]] as const) pen.at(x, y, s, (p) => flake(p, corn, own.map((value) => (value + i * 0.4 + 0.2) % 1)), i * 2);
      heap(pen, corn, 0.13, -0.016, 0.05, 0.026, own);
    },
  },
  // Cob that pops all by itself
  {
    mouth: [0, -0.27],
    draw(pen, color, _trim, corn, own) {
      const { look } = pen;
      const leaf = near(look, 115, 0.5);
      const plate = distinct(corn.kernel, [color, look.pale], 90);
      pen.ball(plate, 0, -0.012, 0.17, 0.024);
      pen.ball(light(look, plate, 0.35), 0, -0.018, 0.12, 0.014, 0, 0.003);
      pen.limb(corn.kernel, [[0, -0.05], [0, -0.17], [0, -0.3]], [0.058, 0.06, 0.034]);
      for (let row = 0; row < 9; row++) for (let i = -2; i <= 2; i++) {
        const half = 0.056 * Math.cos((row / 9) * 0.95);
        const x = Math.sin(((i + (row % 2) * 0.5) / 2.7) * 1.4) * half;
        pen.ball(light(look, corn.kernel, ((i * i + row) % 3) * 0.16), x, -0.07 - row * 0.027, 0.0135 * Math.cos(x / 0.06), 0.0145, 0, 0.004);
      }
      for (const [i, [x, y, s]] of ([[-0.034, -0.27, 0.036], [0.03, -0.29, 0.04], [-0.005, -0.32, 0.044], [0.048, -0.215, 0.028], [-0.052, -0.19, 0.025]] as const).entries()) pen.at(x, y, s, (p) => flake(p, corn, own.map((value) => (value + i * 0.23) % 1)), i * 1.7);
      for (const s of [-1, 1]) {
        pen.blob(leaf, [[0, -0.02], [s * 0.07, -0.05], [s * 0.115, -0.14], [s * 0.17, -0.2], [s * 0.13, -0.08], [s * 0.05, -0.01]]);
        pen.blob(light(look, leaf, 0.25), [[s * 0.01, -0.01], [s * 0.05, -0.06], [s * 0.07, -0.13], [s * 0.02, -0.075], [s * -0.03, -0.02]]);
      }
    },
  },
  // Kettle over a camp fire
  {
    mouth: [0, -0.27],
    draw(pen, color, trim, corn, own) {
      const { look } = pen;
      const wood = near(look, 26, 0.42);
      for (const s of [-1, 1]) pen.limb(wood, [[s * 0.18, 0], [s * 0.02, -0.4]], [0.009, 0.007]);
      pen.line(look.ink, 0.007, [0, -0.39], [0, -0.32]);
      pen.arc(look.ink, 0.009, 0, -0.245, 0.092, Math.PI, TAU);
      flames(pen, 0, 0.07, 0.1);
      for (const [a, b] of [[-0.1, 0.06], [-0.05, 0.11]]) pen.limb(wood, [[a, -0.008], [b, -0.022]], [0.014, 0.014]);
      const shape = (c: Ctx) => {
        c.moveTo(-0.118, -0.25);
        c.bezierCurveTo(-0.17, -0.07, 0.17, -0.07, 0.118, -0.25);
        c.closePath();
      };
      pen.form(color, shape);
      pen.clip(shape, () => {
        for (let i = -3; i < 4; i++) pen.facet(trim, [i * 0.044, -0.21], [i * 0.044 + 0.022, -0.185], [i * 0.044 + 0.044, -0.21], [i * 0.044 + 0.022, -0.17]);
      });
      heap(pen, corn, 0, -0.255, 0.085, 0.032, own);
      pen.limb(light(look, color, 0.3), [[-0.122, -0.25], [0.122, -0.25]], [0.008, 0.008]);
    },
  },
  // Cinema bucket
  {
    mouth: [0, -0.23],
    draw(pen, color, trim, corn, own) {
      heap(pen, corn, 0, -0.225, 0.115, 0.04, own);
      stripedPaper(pen, color, 0.092, 0.145, 0.215, false);
      const { look } = pen;
      pen.ball(trim, 0, -0.112, 0.052, 0.052);
      star(pen, distinct(trim, [look.pale, color, look.ink], 90), 0, -0.112, 0.036);
    },
  },
  // Toaster
  {
    mouth: [0, -0.18],
    draw(pen, color, trim, corn, own) {
      const { look } = pen;
      pen.curve(look.ink, 0.008, [[0.15, -0.03], [0.21, -0.01], [0.25, -0.02], [0.3, 0]]);
      for (const x of [-0.11, 0.11]) pen.box(look.ink, x - 0.02, -0.016, 0.04, 0.018, 0.005);
      heap(pen, corn, 0, -0.168, 0.085, 0.032, own);
      pen.box(color, -0.155, -0.165, 0.31, 0.152, [0.045, 0.045, 0.018, 0.018]);
      pen.curve(light(look, color, 0.6), 0.011, [[-0.13, -0.1], [-0.12, -0.135], [-0.08, -0.147]]);
      pen.flat(trim, -0.155, -0.05, 0.31, 0.012);
      pen.box(metal(look, 0.3), 0.15, -0.13, 0.014, 0.08, 0.004);
      pen.box(trim, 0.144, -0.09, 0.042, 0.022, 0.008);
      pen.ball(look.pale, -0.09, -0.088, 0.022);
      pen.line(look.ink, 0.006, [-0.09, -0.088], [-0.08, -0.102]);
    },
  },
];

// ── Fans, one unit tall ─────────

const REACH_UP: Stance = posed(STAND, { arms: [[[-0.16, -0.86], [-0.09, -1.03]], [[0.16, -0.86], [0.09, -1.03]]] });
const ONE_UP: Stance = posed(STAND, { arms: [[[-0.14, -0.62], [-0.06, -0.55]], [[0.15, -0.8], [0.13, -0.99]]], face: 0 });
const RUN: Stance = {
  hip: [0, -0.46],
  neck: [0.08, -0.77],
  legs: [[[-0.1, -0.27], [-0.29, -0.23]], [[0.15, -0.31], [0.2, -0.05]]],
  arms: [[[0.2, -0.82], [0.33, -0.92]], [[0.23, -0.72], [0.38, -0.86]]],
  face: 1,
};
const SEATED: Stance = {
  hip: [-0.05, -0.08],
  neck: [-0.1, -0.4],
  legs: [[[0.12, -0.18], [0.24, -0.036]], [[0.13, -0.12], [0.28, -0.036]]],
  arms: [[[0.02, -0.26], [0.08, -0.2]], [[0.07, -0.26], [0.13, -0.2]]],
  face: 1,
};
interface Cast {
  corn: Corn;
  wear: Wear;
  fur: string;
  trim: string;
  own: readonly number[];
}
type Scene = (pen: Pen, cast: Cast) => void;

const mouseHead = (cast: Cast, look: Look, mood: Mood = 'open', more?: (pen: Pen) => void) => (pen: Pen) => {
  pen.at(0, -0.01, 0.105, (p) => BEASTS.mouse(p, cast.fur, near(look, 8, 0.68), mood), 0, false, pen.rim * 9);
  more?.(pen);
};
const mouseTail = (pen: Pen, cast: Cast) => pen.limb(near(pen.look, 8, 0.62), [[-0.04, -0.4], [-0.22, -0.3], [-0.32, -0.42], [-0.44, -0.34]], [0.02, 0.018, 0.014, 0.006]);
/** A small striped bucket, its rim at the origin */
const pail = (pen: Pen, color: string, corn: Corn, own: readonly number[], size = 0.17) => pen.at(0, size * 0.9, size, (p) => {
  heap(p, corn, 0, -0.96, 0.4, 0.24, own);
  p.at(0, 0, 4.2, (q) => stripedPaper(q, color, 0.072, 0.115, 0.22, false), 0, false, 0.02);
}, 0, false, 0.1);
const oneFlake = (pen: Pen, cast: Cast, x: number, y: number, size: number, shift = 0) => pen.at(x, y, size, (p) => flake(p, cast.corn, cast.own.map((value) => (value + shift) % 1)), shift * 7);

const SCENES: readonly Scene[] = [
  // Chef under an umbrella
  (pen, cast) => {
    const { look } = pen;
    const cloth = cast.trim;
    const whites: Wear = { ...cast.wear, top: look.pale, trim: cast.trim, cloth: 0, skirt: false, low: distinct(look.pale, [cast.wear.low, look.ink], 90), child: false };
    drawPerson(pen, whites, ONE_UP, {
      head: (p) => HATS.chef(p, look.pale),
      torso: (p) => p.limb(cast.trim, [[-0.045, 0.0], [0.045, 0.0]], [0.022, 0.022]),
      held: [null, (p) => {
        p.line(look.ink, 0.022, [0, 0.1], [0, -0.38]);
        const dome = (c: Ctx) => {
          c.moveTo(-0.42, -0.2);
          c.bezierCurveTo(-0.36, -0.56, 0.36, -0.56, 0.42, -0.2);
          for (let i = 3; i > -4; i -= 2) c.quadraticCurveTo(i * 0.105 , -0.27, (i - 1) * 0.105, -0.2);
          c.closePath();
        };
        p.form(cloth, dome);
        p.clip(dome, () => {
          for (const s of [-1, 1]) p.blob(look.pale, [[0, -0.48], [s * 0.13, -0.36], [s * 0.21, -0.18], [s * 0.4, -0.18], [s * 0.3, -0.4]], 0);
        });
        oneFlake(p, cast, -0.2, -0.5, 0.075, 0.2);
        oneFlake(p, cast, 0.24, -0.47, 0.065, 0.5);
      }],
    });
  },
  // Mouse with a bucket
  (pen, cast) => {
    const { look } = pen;
    mouseTail(pen, cast);
    pail(pen, cast.trim, cast.corn, cast.own, 0.001);
    drawPerson(pen, { ...cast.wear, skin: cast.fur, child: false }, REACH_UP, { head: mouseHead(cast, look) });
    pen.at(0, -1.24, 1.3, (p) => pail(p, cast.trim, cast.corn, cast.own, 0.2));
  },
  // Mouse with a net
  (pen, cast) => {
    const { look } = pen;
    mouseTail(pen, cast);
    drawPerson(pen, { ...cast.wear, skin: cast.fur, child: false }, RUN, {
      head: mouseHead(cast, look),
      held: [null, (p) => {
        p.line(near(look, 28, 0.5), 0.03, [-0.1, 0.06], [0.26, -0.3]);
        oneFlake(p, cast, 0.44, -0.42, 0.1, 0.3);
        p.form(withAlpha(look.pale, 0.5), (c) => {
          c.moveTo(0.24, -0.36);
          c.bezierCurveTo(0.3, -0.72, 0.7, -0.5, 0.52, -0.22);
          c.closePath();
        }, 0.02);
        p.limb(cast.trim, [[0.24, -0.38], [0.52, -0.2]], [0.018, 0.018]);
      }],
    });
  },
  // Child with a wide open mouth
  (pen, cast) => {
    drawPerson(pen, { ...cast.wear, child: true }, posed(STAND, { neck: [-0.03, -0.77], arms: [[[-0.18, -0.66], [-0.24, -0.8]], [[0.18, -0.68], [0.26, -0.8]]] }), { mood: 'open' });
    oneFlake(pen, cast, 0.02, -1.16, 0.075, 0.1);
    oneFlake(pen, cast, 0.24, -1.08, 0.06, 0.4);
  },
  // Mouse asleep on its heap
  (pen, cast) => {
    const { look } = pen;
    heap(pen, cast.corn, 0, -0.1, 0.42, 0.17, cast.own);
    pen.at(0, -0.36, 0.8, (p) => {
      p.limb(near(look, 8, 0.62), [[-0.36, -0.06], [-0.52, 0.02], [-0.6, 0.16]], [0.02, 0.018, 0.008]);
      p.blob(cast.wear.top, [[-0.38, 0.06], [-0.3, -0.2], [0, -0.26], [0.18, -0.14], [0.16, 0.06]]);
      p.at(0.24, -0.1, 0.17, (q) => BEASTS.mouse(q, cast.fur, near(look, 8, 0.68), 'closed'), 0.35, false, 0.16);
    });
  },
  // Dog that jumps for a flake
  (pen, cast) => {
    pen.disc(withAlpha(pen.look.ink, 0.25), 0, 0, 0.36, 0.05);
    pen.at(-0.04, -0.2, 0.78, (p) => drawDog(p, near(pen.look, 30, 0.6), near(pen.look, 22, 0.36)), -0.62);
    oneFlake(pen, cast, 0.4, -1.0, 0.1, 0.6);
  },
  // Mouse with a helmet made from a pan
  (pen, cast) => {
    const { look } = pen;
    mouseTail(pen, cast);
    drawPerson(pen, { ...cast.wear, skin: cast.fur, child: false }, posed(STAND, { arms: [[[-0.16, -0.7], [-0.16, -0.84]], [[0.16, -0.7], [0.14, -0.86]]] }), {
      head: mouseHead(cast, look, 'smile', (p) => {
        p.limb(metal(look, 0.3), [[0.07, -0.085], [0.24, -0.12]], [0.014, 0.018]);
        p.form(metal(look, 0.5), (c) => {
          c.moveTo(-0.1, -0.055);
          c.bezierCurveTo(-0.1, -0.17, 0.1, -0.17, 0.1, -0.055);
          c.closePath();
        });
        oneFlake(p, cast, -0.03, -0.17, 0.05, 0.7);
      }),
    });
  },
  // Two friends share a bag
  (pen, cast) => {
    const { look } = pen;
    const other: Wear = { ...cast.wear, top: distinct(cast.wear.top, [cast.wear.low, cast.trim, look.pale], 80), skin: pick(look.skins, cast.own[3]), hair: pick(look.hairs, cast.own[4]), style: Math.floor(cast.own[5] * 6), child: true, skirt: false };
    pen.at(-0.22, 0, 0.92, (p) => drawPerson(p, { ...cast.wear, child: true, skirt: false }, SEATED, { mood: 'open' }));
    pen.at(0.3, 0, 0.92, (p) => drawPerson(p, other, SEATED), 0, true);
    pen.at(0.04, -0.06, 1.3, (p) => pail(p, cast.trim, cast.corn, cast.own, 0.18));
  },
  // Cat with a flake on its nose
  (pen, cast) => {
    drawCat(pen, cast.fur, light(pen.look, cast.fur, 0.6), 'shock');
    oneFlake(pen, cast, 0, -0.98, 0.14, 0.35);
  },
  // Usher with a tray
  (pen, cast) => {
    const { look } = pen;
    const gold = near(look, 46, 0.8);
    drawPerson(pen, { ...cast.wear, cloth: 0, trim: gold, skirt: false, child: false }, posed(STAND, { arms: [[[-0.16, -0.62], [-0.13, -0.5]], [[0.16, -0.62], [0.13, -0.5]]] }), {
      head: (p) => {
        p.box(cast.wear.top, -0.06, -0.13, 0.12, 0.075, 0.012);
        p.limb(gold, [[-0.056, -0.06], [0.056, -0.06]], [0.009, 0.009]);
      },
      torso: (p) => {
        for (const y of [0.07, 0.14, 0.21]) p.disc(gold, 0, y, 0.013);
      },
    });
    for (const x of [-0.13, 0, 0.13]) pen.at(x, -0.58, 0.62, (p) => pail(p, x ? cast.trim : cast.wear.low, cast.corn, cast.own, 0.17));
    pen.box(near(look, 26, 0.42), -0.25, -0.48, 0.5, 0.07, 0.015);
  },
  // Bucket on the head
  (pen, cast) => {
    drawPerson(pen, { ...cast.wear, child: true }, posed(STAND, { arms: [[[-0.2, -0.66], [-0.32, -0.7]], [[0.2, -0.66], [0.32, -0.72]]], legs: [[[-0.05, -0.24], [-0.1, -0.05]], [[0.06, -0.26], [0.14, -0.036]]] }));
    pen.at(0, -1.14, 1, (p) => p.at(0, 0, 1.15, (q) => stripedPaper(q, cast.trim, 0.1, 0.145, 0.27, false), Math.PI, false, 0.022), 0.08);
    for (const [i, x, y] of [[0, -0.2, -0.72], [1, 0.18, -0.62], [2, 0.26, -0.98]] as const) oneFlake(pen, cast, x, y, 0.065, i * 0.3);
  },
  // Bird that has stolen one
  (pen, cast) => {
    pen.at(0, 0, 0.8, (p) => {
      drawBird(p, cast.wear.top, cast.trim);
      oneFlake(p, cast, 0.62, -0.68, 0.16, 0.5);
    });
  },
];

// scheme-mode: semantic — strong palette colours paint the walls, pans and clothes, the palest colour makes the popcorn
export const popcornBurstPans: PatternGenerator = {
  name: 'popcorn-burst-pans',
  displayName: 'Popcorn Burst Pans',
  description:
    'Popcorn explodes out of frying pans, pots, striped paper bags, a cinema machine and a corn cob: kernels crack, open and puff up into clouds and butterflies, while a chef hides under an umbrella and mice run with buckets.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flakeSize = getParam(options, paramDefs, 'flakeSize');
    const bursting = getParam(options, paramDefs, 'bursting');
    const fans = getParam(options, paramDefs, 'fans');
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

    const gold = near(look, 46, 0.76);
    const brown = near(look, 26, 0.4);
    const corn: Corn = {
      puff: lerpColor(pale, gold, 0.1),
      shade: lerpColor(pale, lerpColor(gold, brown, 0.25), 0.42),
      toast: lerpColor(pale, near(look, 36, 0.66), 0.62),
      hull: lerpColor(brown, gold, 0.3),
      edge: deep(look, brown, 0.55),
      kernel: near(look, 44, 0.7),
    };

    // Rows of counters, each with its sources; the next row is shifted
    const step = 0.78;
    const pitch = 0.78;
    const scale = 0.93;
    const start: Dot = [(scene[0] - 0.5) * step, 0.3 + (scene[1] - 0.5) * 0.3];
    const firstRow = Math.floor((-h - start[1]) / pitch) - 1;
    const lastRow = Math.ceil((h - start[1]) / pitch) + 1;
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = start[1] + row * pitch;
      const order = Math.floor(scene[2] * brights.length) + row * (brights.length > 3 ? 2 : 1);
      const base = brights[wrap(order, brights.length)];
      const wall = toned(look, base, night ? 0.36 : 0.56);
      const ray = toned(look, base, night ? 0.44 : 0.65);
      const shift = start[0] + (wrap(row, 2) ? 0.5 : 0) * step;
      const firstCol = Math.floor((-w - shift) / step) - 1;
      const lastCol = Math.ceil((w - shift) / step) + 1;
      const kindOf = (col: number) => wrap(col * 3 + row * 5 + Math.floor(scene[3] * SOURCES.length), SOURCES.length);

      // ── Wall with rays behind every burst
      pen.flat(wall, -w, y0 - pitch + 0.12, w * 2, pitch - 0.1);
      for (let col = firstCol; col <= lastCol; col++) {
        const x = shift + col * step;
        const my = y0 + SOURCES[kindOf(col)].mouth[1] * scale;
        pen.clip((c) => c.rect(-w, y0 - pitch + 0.13, w * 2, pitch - 0.1), () => {
          pen.form(ray, (c) => {
            for (let i = 0; i < 20; i++) {
              const a = -Math.PI * 1.1 + (i / 20) * Math.PI * 1.2;
              c.moveTo(x, my);
              c.lineTo(...polar(i % 2 ? 0.35 : 0.41, a, x, my));
              c.lineTo(...polar(i % 2 ? 0.35 : 0.41, a + 0.1, x, my));
              c.closePath();
            }
          }, 0);
          pen.disc(light(look, ray, 0.24), x, my - 0.04, 0.15);
        });
      }
      // ── Counter with tiles
      const top = lerpColor(pale, base, night ? 0.3 : 0.12);
      const front = brights[wrap(order + 1, brights.length)];
      const tile = 0.056;
      pen.flat(deep(look, front, night ? 0.45 : 0.25), -w, y0 + 0.03, w * 2, 0.1);
      pen.form(night ? deep(look, pale, 0.34) : pale, (c) => {
        for (let i = Math.floor(-w / tile) - 1; i * tile < w + tile; i++) for (let j = 0; j < 2; j++) if (wrap(i + j, 2)) c.rect(i * tile, y0 + 0.024 + j * 0.046, tile, 0.046);
      }, 0);
      pen.flat(ink, -w, y0 + 0.112, w * 2, 0.008);
      pen.flat(ink, -w, y0 + 0.018, w * 2, 0.007);
      pen.flat(top, -w, y0 - 0.026, w * 2, 0.044);
      pen.flat(ink, -w, y0 - 0.031, w * 2, 0.005);

      // Everybody on the counter first, then everything that flies
      const items: (() => void)[] = [];
      const flying: (() => void)[] = [];
      /** Faces that no flake may cover */
      const faces: [number, number, number][] = [];
      for (let col = firstCol; col <= lastCol; col++) {
        const x = shift + col * step;
        const own = rolls(place(1, row, col), 24);
        const paints = [pick(brights, own[0]), pick(brights, own[1]), brights[wrap(order + 1, brights.length)], brights[wrap(order + 2, brights.length)]];
        const color = distinct(wall, paints, 90);
        const trim = distinct(color, [pick(brights, own[2]), pale, ink], 100);
        const source = SOURCES[kindOf(col)];
        const list = own.slice(3, 13);

        // ── Fans between two sources
        for (const side of [0, 1]) {
          const roll = rolls(place(2, row, col, side), 26);
          if (roll[0] > fans) continue;
          const number = wrap((col * 2 + side) * 5 + row * 7 + Math.floor(scene[4] * SCENES.length), SCENES.length);
          const px = x + (side ? 0.262 : -0.262) + (roll[1] - 0.5) * 0.03 + (kindOf(col) === 0 && side ? 0.05 : 0);
          const wear = wearOf(look, roll.slice(2, 14), wall);
          const cast: Cast = {
            corn,
            wear,
            fur: distinct(wall, [lerpColor(ink, pale, 0.62), lerpColor(ink, pale, 0.4), pale], 70),
            trim: distinct(wall, [distinct(wear.top, [pick(brights, roll[15]), pick(brights, roll[16]), pale], 80), pale], 70),
            own: roll.slice(16),
          };
          const size = [0.3, 0.2, 0.2, 0.26, 0.17, 0.22, 0.21, 0.25, 0.17, 0.3, 0.25, 0.13][number] * (0.94 + roll[14] * 0.12);
          if (size > 0.19) faces.push([px, y0 - size * 0.88, size * 0.16]);
          items.push(() => {
            pen.disc(withAlpha(ink, 0.26), px, y0 - 0.004, size * 0.3, 0.011);
            pen.at(px, y0 - 0.006, size, (p) => SCENES[number](p, cast), 0, side === 1 && number !== 7, 0.022);
          });
        }
        items.push(() => {
          pen.disc(withAlpha(ink, 0.26), x, y0 - 0.002, 0.18, 0.014);
          pen.at(x, y0 - 0.004, scale, (p) => source.draw(p, color, trim, corn, list), 0, own[14] < 0.5 && kindOf(col) === 0);
        });

        // ── The burst: arcs on which each kernel opens as it flies
        const [mx, my] = [x, y0 + source.mouth[1] * scale];
        const sky = pitch - 0.15 + source.mouth[1] * scale - 0.05;
        flying.push(() => {
          for (let i = 0; i < 9; i++) {
            const arc = rolls(place(3, row, col, i), 6);
            // Five long arcs end in big flakes, the four between them in flakes that are still opening.
            const long = i % 2 === 0;
            if ([0, 0.75, 0.42, 0.6, 0, 0.6, 0.42, 0.75, 0][i] > bursting) continue;
            const angle = -Math.PI * mix(0.03, 0.97, i / 8) + (arc[0] - 0.5) * 0.14;
            const reachX = (long ? 0.33 : 0.215) * mix(0.8, 1.02, bursting);
            const reachY = Math.min(sky, long ? 0.4 : 0.25) * mix(0.75, 1, bursting) * (0.92 + arc[1] * 0.16);
            const end: Dot = [mx + Math.cos(angle) * reachX, my - 0.02 + Math.sin(angle) * reachY];
            const top: Dot = [mix(mx, end[0], 0.42), Math.max(my - sky * 1.1, Math.min(end[1], my) - 0.16 * Math.abs(Math.cos(angle)))];
            const at = (t: number) => between(between([mx, my], top, t), between(top, end, t), t);
            pen.stroke(withAlpha(pale, 0.5), 0.0035, (c) => {
              for (let k = 2; k < 12; k++) c.lineTo(...at(k / 12));
            });
            const stages = long ? 4 : 3;
            for (let k = 0; k < stages; k++) {
              const roll = rolls(place(4, row, col, i, k), 12);
              const t = mix(long ? 0.3 : 0.46, 1, k / (stages - 1)) - (long && k === 2 ? 0.06 : 0);
              const [fx, fy] = at(t);
              const size = [0.0145, 0.021, 0.031, i === 4 ? 0.07 : 0.052][k] * flakeSize * (0.9 + roll[10] * 0.26);
              if (faces.some(([x1, y1, r]) => Math.hypot(fx - x1, fy - y1) < r + size * 0.9)) continue;
              pen.at(fx, fy, size, (p) => {
                if (k === 0) kernel(p, corn, 0);
                else if (k === 1) kernel(p, corn, 0.75);
                else flake(p, corn, roll, k === 2 ? 0.72 : 1);
              }, k < 2 ? angle + Math.PI / 2 + roll[9] - 0.5 : roll[9] * TAU);
            }
          }
          // Bang
          pen.stroke(pale, 0.006, (c) => {
            for (let i = 0; i < 7; i++) {
              const a = -Math.PI * 0.94 + (i / 6) * Math.PI * 0.88;
              c.moveTo(...polar(0.075, a, mx, my - 0.01));
              c.lineTo(...polar(0.1 + (i % 2) * 0.02, a, mx, my - 0.01));
            }
          });
        });
        // One that sails off between two bursts
        flying.push(() => {
          const roll = rolls(place(6, row, col), 13);
          pen.at(x + step / 2 + (roll[10] - 0.5) * 0.05, y0 - pitch * (0.62 + roll[11] * 0.14), 0.04 * flakeSize * (0.9 + roll[12] * 0.4), (p) => flake(p, corn, roll), roll[9] * TAU);
        });
        // Flakes that lie about
        items.push(() => {
          for (let i = 0; i < 7; i++) {
            const roll = rolls(place(5, row, col, i), 12);
            if (roll[10] > 0.35 + bursting * 0.55) continue;
            pen.at(x + (roll[11] - 0.5) * step, y0 + 0.004 - (i % 2) * 0.008, 0.017 * flakeSize * (0.9 + roll[8] * 0.4), (p) => (i === 6 ? kernel(p, corn, 0) : flake(p, corn, roll)), roll[9] * TAU);
          }
        });
      }
      for (const draw of [...items, ...flying]) draw();
    }
    ctx.restore();
  },
};
