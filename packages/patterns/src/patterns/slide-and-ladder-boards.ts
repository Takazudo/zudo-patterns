import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shortcuts', label: 'Ladders and Slides', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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
  crown: (pen, color, trim) => {
    pen.poly(color, [[-0.062, -0.04], [-0.074, -0.13], [-0.036, -0.09], [0, -0.145], [0.036, -0.09], [0.074, -0.13], [0.062, -0.04]]);
    for (const x of [-0.034, 0, 0.034]) pen.disc(trim, x, -0.062, 0.009);
  },
  top: (pen, color, trim) => {
    pen.box(color, -0.056, -0.18, 0.112, 0.14, 0.01);
    pen.flat(trim, -0.054, -0.075, 0.108, 0.024);
    pen.limb(color, [[-0.095, -0.042], [0.095, -0.042]], [0.011, 0.011]);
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
  cat: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.poly(color, [[s * 0.92, -0.3], [s * 0.92, -1.25], [s * 0.2, -0.8]]);
      pen.facet(trim, [s * 0.78, -0.52], [s * 0.78, -1.0], [s * 0.42, -0.76]);
    }
    pen.ball(color, 0, 0, 1.02, 0.88);
    const line = beastFace(pen, color, mood, 0.42, -0.08, 0.14);
    beastSnout(pen, color, mood, 0.38, 0.4, 0.28);
    for (const s of [-1, 1]) for (const y of [0.28, 0.46]) pen.line(line, 0.05, [s * 0.6, y], [s * 1.25, y + (y - 0.37) * 1.2]);
    for (const x of [-0.2, 0, 0.2]) pen.line(trim, 0.1, [x, -0.8], [x * 0.8, -0.52]);
  },
  bear: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.ball(color, s * 0.72, -0.72, 0.36);
      pen.disc(trim, s * 0.72, -0.72, 0.18);
    }
    pen.ball(color, 0, 0, 1, 0.94);
    beastFace(pen, color, mood, 0.4, -0.16, 0.12);
    beastSnout(pen, color, mood, 0.34, 0.46, 0.38);
  },
  rabbit: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.blob(color, [[s * 0.16, -0.7], [s * 0.2, -1.6], [s * 0.5, -1.95], [s * 0.72, -1.5], [s * 0.6, -0.66]]);
      pen.blob(trim, [[s * 0.32, -0.8], [s * 0.36, -1.5], [s * 0.5, -1.66], [s * 0.56, -1.4], [s * 0.48, -0.8]], 0);
    }
    pen.ball(color, 0, 0, 0.92, 0.9);
    beastFace(pen, color, mood, 0.4, -0.12, 0.13);
    beastSnout(pen, color, mood, 0.32, 0.36, 0.28);
    if (mood !== 'open') pen.box(pen.look.pale, -0.13, 0.5, 0.26, 0.26, 0.04, 0.05);
  },
  frog: (pen, color, trim, mood) => {
    const { look } = pen;
    for (const s of [-1, 1]) pen.ball(color, s * 0.56, -0.66, 0.38);
    pen.ball(color, 0, 0.06, 1.12, 0.84);
    pen.disc(trim, 0, 0.6, 0.6, 0.22);
    const line = contrastRatio(color, look.ink) >= 1.9 ? look.ink : look.pale;
    for (const s of [-1, 1]) {
      if (mood === 'closed' || mood === 'sour') pen.arc(line, 0.1, s * 0.56, -0.7, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
      else {
        pen.disc(look.pale, s * 0.56, -0.7, 0.25);
        pen.disc(look.ink, s * 0.54, -0.68, 0.14);
      }
    }
    if (mood === 'open') pen.disc(line, 0, 0.24, 0.3, 0.24);
    else pen.curve(line, 0.1, [[-0.7, 0.04], [-0.3, 0.3], [0.3, 0.3], [0.7, 0.04]]);
  },
  fox: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.poly(color, [[s * 0.96, -0.2], [s * 0.98, -1.35], [s * 0.22, -0.72]]);
      pen.facet(trim, [s * 0.84, -0.55], [s * 0.86, -1.06], [s * 0.5, -0.76]);
    }
    pen.blob(color, [[-1.05, -0.12], [-0.5, -0.8], [0.5, -0.8], [1.05, -0.12], [0.5, 0.55], [0, 0.98], [-0.5, 0.55]]);
    for (const s of [-1, 1]) pen.blob(light(pen.look, color, 0.72), [[s * 0.98, 0], [s * 0.42, 0.16], [0, 0.84], [s * 0.45, 0.5]], 0);
    const line = beastFace(pen, color, mood, 0.4, -0.08, 0.13);
    pen.disc(line, 0, 0.86, 0.17, 0.14);
  },
  penguin: (pen, color, trim, mood) => {
    const { look } = pen;
    pen.ball(color, 0, 0, 0.92, 0.94);
    for (const s of [-1, 1]) pen.disc(look.pale, s * 0.3, 0.1, 0.42, 0.56);
    for (const s of [-1, 1]) pen.disc(look.ink, s * 0.3, -0.06, 0.12, mood === 'closed' || mood === 'sour' ? 0.05 : 0.16);
    pen.poly(trim, [[-0.24, 0.2], [0.24, 0.2], [0, 0.56]]);
  },
  robot: (pen, color, trim, mood) => {
    const { look } = pen;
    pen.line(look.ink, 0.12, [0, -0.7], [0, -1.2]);
    pen.ball(trim, 0, -1.24, 0.18);
    for (const s of [-1, 1]) pen.box(trim, s * 0.98 - 0.14, -0.24, 0.28, 0.5, 0.08);
    pen.box(color, -0.94, -0.78, 1.88, 1.56, 0.24);
    pen.box(lerpColor(look.ink, look.pale, 0.12), -0.7, -0.46, 1.4, 0.62, 0.18);
    for (const s of [-1, 1]) pen.disc(trim, s * 0.32, -0.15, 0.17, mood === 'closed' ? 0.06 : 0.17);
    for (let i = 0; i < 4; i++) pen.flat(look.pale, -0.44 + i * 0.24, 0.36, 0.16, 0.2, 0.02);
  },
  elephant: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.blob(color, [[s * 0.5, -0.7], [s * 1.3, -0.96], [s * 1.7, -0.2], [s * 1.25, 0.56], [s * 0.6, 0.36]]);
      pen.blob(trim, [[s * 0.7, -0.5], [s * 1.2, -0.66], [s * 1.4, -0.16], [s * 1.1, 0.28], [s * 0.7, 0.16]], 0);
    }
    pen.ball(color, 0, -0.1, 0.82, 0.86);
    beastFace(pen, color, mood, 0.44, -0.14, 0.12);
    for (const s of [-1, 1]) pen.limb(pen.look.pale, [[s * 0.36, 0.42], [s * 0.5, 0.86]], [0.11, 0.04]);
    pen.limb(color, [[0, 0.1], [0.02, 0.8], [0.3, 1.2], [0.62, 1.04]], [0.28, 0.21, 0.15, 0.12]);
    for (const y of [0.4, 0.62, 0.84]) pen.line(deep(pen.look, color, 0.35), 0.05, [-0.13, y], [0.15, y + 0.03]);
  },
} satisfies Record<string, Beast>;

/** Puts an animal head on a person: pass it as `head` */
const beastHead = (kind: Beast, color: string, trim: string, mood?: Mood) => (pen: Pen) => pen.at(0, -0.006, 0.1, (p) => kind(p, color, trim, mood), 0, false, pen.rim * 10);
// ── Pictures on the fields, inside a circle of radius 1 ─────────

type Picture = (pen: Pen, color: string, second: string) => void;
const PICTURES: readonly Picture[] = [
  (pen, color) => star(pen, color, 0, 0, 1),
  // Heart
  (pen, color) => pen.form(color, (c) => {
    c.moveTo(0, 0.85);
    c.bezierCurveTo(-1.6, -0.1, -0.7, -1.2, 0, -0.42);
    c.bezierCurveTo(0.7, -1.2, 1.6, -0.1, 0, 0.85);
  }, 0),
  // Fish
  (pen, color, second) => {
    pen.facet(color, [0.4, 0], [1, -0.55], [1, 0.55]);
    pen.disc(color, -0.2, 0, 0.75, 0.48);
    pen.disc(second, -0.55, -0.1, 0.12);
    pen.arc(second, 0.12, -0.45, 0, 0.42, -0.8, 0.8);
  },
  // Mushroom
  (pen, color, second) => {
    pen.flat(second, -0.26, -0.1, 0.52, 0.95, 0.2);
    pen.form(color, (c) => {
      c.moveTo(-0.95, 0.1);
      c.bezierCurveTo(-0.9, -1.15, 0.9, -1.15, 0.95, 0.1);
      c.closePath();
    }, 0);
    for (const [x, y, r] of [[-0.42, -0.3, 0.17], [0.15, -0.52, 0.19], [0.5, -0.14, 0.13]] as const) pen.disc(second, x, y, r);
  },
  // Cherries
  (pen, color, second) => {
    pen.curve(second, 0.13, [[-0.45, 0.4], [-0.1, -0.4], [0.35, -0.85]]);
    pen.curve(second, 0.13, [[0.45, 0.45], [0.42, -0.2], [0.35, -0.85]]);
    pen.disc(color, -0.48, 0.45, 0.42);
    pen.disc(color, 0.5, 0.5, 0.42);
  },
  // Flower
  (pen, color, second) => {
    for (let i = 0; i < 6; i++) pen.disc(color, ...polar(0.56, i * 1.0472), 0.38);
    pen.disc(second, 0, 0, 0.32);
  },
  // Key
  (pen, color) => {
    pen.arc(color, 0.24, -0.5, 0, 0.34, 0, TAU);
    pen.line(color, 0.22, [-0.14, 0], [0.95, 0]);
    pen.line(color, 0.2, [0.55, 0], [0.55, 0.42]);
    pen.line(color, 0.2, [0.9, 0], [0.9, 0.42]);
  },
  // Crown
  (pen, color, second) => {
    pen.facet(color, [-0.8, 0.6], [-0.95, -0.55], [-0.4, 0], [0, -0.8], [0.4, 0], [0.95, -0.55], [0.8, 0.6]);
    for (const x of [-0.42, 0, 0.42]) pen.disc(second, x, 0.3, 0.12);
  },
  // Sun
  (pen, color) => {
    for (let i = 0; i < 8; i++) pen.line(color, 0.18, polar(0.72, i * 0.7854), polar(0.98, i * 0.7854));
    pen.disc(color, 0, 0, 0.5);
  },
  // Umbrella
  (pen, color, second) => {
    pen.curve(second, 0.14, [[0, -0.3], [0, 0.7], [0.3, 0.82], [0.36, 0.5]]);
    pen.form(color, (c) => {
      c.moveTo(-0.95, 0.06);
      c.bezierCurveTo(-0.85, -1.1, 0.85, -1.1, 0.95, 0.06);
      c.quadraticCurveTo(0.63, -0.22, 0.32, 0.06);
      c.quadraticCurveTo(0, -0.22, -0.32, 0.06);
      c.quadraticCurveTo(-0.63, -0.22, -0.95, 0.06);
    }, 0);
  },
  // Leaf
  (pen, color, second) => {
    pen.blob(color, [[-0.9, 0.5], [-0.5, -0.5], [0.9, -0.7], [0.55, 0.4], [-0.3, 0.72]], 0);
    pen.line(second, 0.1, [-0.7, 0.45], [0.55, -0.4]);
  },
  // Snail shell
  (pen, color) => pen.curve(color, 0.24, Array.from({ length: 16 }, (_, i): Dot => polar(0.08 + i * 0.056, i * 0.75))),
];

// ── Ladders ─────────

type Rail = (t: number) => { left: Dot; right: Dot };
interface Ladder {
  /** Rungs, then side rails; `long` is the length in units of the board */
  draw: (pen: Pen, rail: Rail, long: number, color: string, trim: string) => void;
  sway?: number;
}
const along = (rail: Rail, side: 'left' | 'right', steps = 10, from = 0, to = 1) => Array.from({ length: steps + 1 }, (_, i): Dot => rail(mix(from, to, i / steps))[side]);
function rungs(pen: Pen, rail: Rail, long: number, color: string, width: number, gap = 0.043) {
  const count = Math.max(3, Math.round(long / gap));
  for (let i = 0; i < count; i++) {
    const { left, right } = rail((i + 0.6) / count);
    pen.limb(color, [left, right], [width, width]);
  }
}
const LADDERS: readonly Ladder[] = [
  // Wood
  {
    draw(pen, rail, long, color, trim) {
      const wood = near(pen.look, 30, 0.6);
      rungs(pen, rail, long, light(pen.look, wood, 0.3), 0.0055);
      for (const side of ['left', 'right'] as const) {
        pen.limb(wood, [rail(-0.04)[side], rail(1.06)[side]], [0.0085, 0.0085]);
        for (const t of [-0.04, 1.06]) pen.ball(trim, ...rail(t)[side], 0.0105);
      }
      void color;
    },
  },
  // Rope
  {
    sway: 0.02,
    draw(pen, rail, long, color) {
      const rope = near(pen.look, 42, 0.78);
      rungs(pen, rail, long, color, 0.0075, 0.05);
      for (const side of ['left', 'right'] as const) {
        const spots = along(rail, side, 12, -0.02, 1.05);
        pen.curve(deep(pen.look, rope, 0.7), 0.013, spots);
        pen.curve(rope, 0.0085, spots);
      }
    },
  },
  // Bamboo
  {
    draw(pen, rail, long, _color, trim) {
      const cane = near(pen.look, 95, 0.66);
      rungs(pen, rail, long, light(pen.look, cane, 0.25), 0.006, 0.05);
      const count = Math.max(3, Math.round(long / 0.05));
      for (const side of ['left', 'right'] as const) {
        pen.limb(cane, [rail(-0.05)[side], rail(1.08)[side]], [0.009, 0.008]);
        for (let i = 0; i < count; i++) pen.ball(trim, ...rail((i + 0.6) / count)[side], 0.0115, 0.0085, 0, 0.0025);
      }
    },
  },
  // Sugar canes
  {
    draw(pen, rail, long, color) {
      const { look } = pen;
      rungs(pen, rail, long, light(look, color, 0.45), 0.0065, 0.046);
      for (const side of ['left', 'right'] as const) {
        const s = side === 'left' ? -1 : 1;
        const [a, b] = [rail(-0.03)[side], rail(1.04)[side]];
        const spots: Dot[] = [a, between(a, b, 0.5), b, [b[0] + s * 0.012, b[1] - 0.024], [b[0] + s * 0.034, b[1] - 0.024], [b[0] + s * 0.042, b[1] - 0.004]];
        pen.curve(deep(look, color, 0.72), 0.0225, spots);
        pen.curve(look.pale, 0.017, spots);
        pen.ctx.setLineDash([0.012, 0.014]);
        pen.ctx.lineCap = 'butt';
        pen.ctx.strokeStyle = color;
        pen.ctx.stroke();
        pen.ctx.setLineDash([]);
      }
    },
  },
  // Vines
  {
    sway: 0.014,
    draw(pen, rail, long, color) {
      const green = near(pen.look, 130, 0.5);
      rungs(pen, rail, long, green, 0.0045, 0.05);
      for (const side of ['left', 'right'] as const) {
        const spots = along(rail, side, 12, -0.02, 1.08);
        pen.curve(deep(pen.look, green, 0.7), 0.014, spots);
        pen.curve(light(pen.look, green, 0.2), 0.009, spots);
        spots.forEach(([x, y], i) => {
          const s = (side === 'left' ? -1 : 1) * (i % 3 === 0 ? 0.6 : 1);
          if (i % 5 === 3) for (let k = 0; k < 5; k++) pen.disc(color, ...polar(0.009, k * 1.257, x, y), 0.0065);
          else pen.blob(light(pen.look, green, (i % 2) * 0.25), [[x, y], [x + s * 0.016, y - 0.013], [x + s * 0.036, y - 0.006], [x + s * 0.018, y + 0.008]], 0.0025);
        });
      }
    },
  },
  // Two giraffes
  {
    sway: 0.006,
    draw(pen, rail, long) {
      const { look } = pen;
      const [coat, spots] = [near(look, 44, 0.76), near(look, 22, 0.44)];
      rungs(pen, rail, long, near(look, 6, 0.54), 0.0065, 0.05);
      for (const side of ['left', 'right'] as const) {
        const s = side === 'left' ? 1 : -1;
        const neck = along(rail, side, 5, -0.04, 1.02);
        pen.limb(coat, neck, [0.017, 0.015, 0.0125, 0.0115, 0.011, 0.011]);
        const count = Math.round(long / 0.028);
        for (let i = 0; i < count; i++) {
          const [x, y] = rail((i + 0.5) / count)[side];
          pen.disc(spots, x + ((i % 2) - 0.5) * 0.009, y, 0.0065, 0.0085);
        }
        const [hx, hy] = neck[5];
        pen.at(hx, hy, 0.07, (p) => {
          for (const x of [-0.12, 0.1]) {
            p.line(spots, 0.07, [x, -0.2], [x, -0.5]);
            p.disc(spots, x, -0.52, 0.08);
          }
          p.blob(coat, [[-0.36, -0.3], [-0.16, -0.24], [-0.18, -0.12]]);
          p.blob(coat, [[-0.22, -0.2], [0.05, -0.32], [0.3, -0.12], [0.6, 0.02], [0.58, 0.2], [0.24, 0.2], [-0.16, 0.14]]);
          p.disc(look.ink, 0.12, -0.08, 0.055);
          p.disc(spots, 0.5, 0.06, 0.04);
        }, 0, s < 0, 0.05);
      }
    },
  },
  // Pencils with rulers
  {
    draw(pen, rail, long, color, trim) {
      const { look } = pen;
      const count = Math.max(3, Math.round(long / 0.055));
      for (let i = 0; i < count; i++) {
        const { left, right } = rail((i + 0.6) / count);
        pen.limb(near(look, 46, 0.78), [left, right], [0.0095, 0.0095]);
        for (let k = 1; k < 6; k++) {
          const [x, y] = between(left, right, k / 6);
          pen.line(look.ink, 0.002, [x, y - 0.0085], [x, y - (k % 2 ? 0.003 : 0)]);
        }
      }
      for (const [i, side] of (['left', 'right'] as const).entries()) {
        const paint = i ? trim : color;
        const [a, b, c, d] = [-0.04, 0.02, 0.98, 1.1].map((t) => rail(t)[side]);
        pen.limb(near(look, 8, 0.66), [a, b], [0.0115, 0.0115]);
        pen.limb(paint, [b, c], [0.0125, 0.0125]);
        pen.limb(light(look, near(look, 34, 0.8), 0.3), [c, between(c, d, 0.7)], [0.0115, 0.005]);
        pen.limb(look.ink, [between(c, d, 0.68), d], [0.0048, 0.001], 0);
        pen.line(light(look, paint, 0.5), 0.004, b, c);
      }
    },
  },
  // Steel with hooks
  {
    draw(pen, rail, long, _color, trim) {
      const steel = lerpColor(pen.look.ink, pen.look.pale, 0.62);
      rungs(pen, rail, long, light(pen.look, steel, 0.5), 0.005, 0.036);
      for (const side of ['left', 'right'] as const) {
        const s = side === 'left' ? 1 : -1;
        const b = rail(1.03)[side];
        pen.limb(steel, [rail(-0.02)[side], b, [b[0] + s * 0.004, b[1] - 0.026], [b[0] + s * 0.02, b[1] - 0.026], [b[0] + s * 0.024, b[1] - 0.01]], [0.0075, 0.0065, 0.006, 0.006, 0.005]);
        pen.limb(trim, [rail(0.42)[side], rail(0.5)[side]], [0.0115, 0.0115]);
      }
    },
  },
];

// ── Slides: `track` runs from the top to the bottom ─────────

interface Slide {
  half: number;
  draw: (pen: Pen, track: readonly Dot[], color: string, trim: string, way: number) => void;
}
/** A place beside the track */
function beside(track: readonly Dot[], t: number, off: number): Dot {
  const f = Math.max(0, Math.min(1, t)) * (track.length - 1);
  const i = Math.min(track.length - 2, Math.floor(f));
  const [a, b] = [track[i], track[i + 1]];
  const [x, y] = between(a, b, f - i);
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [x - ((b[1] - a[1]) / long) * off, y + ((b[0] - a[0]) / long) * off];
}
const headingAt = (track: readonly Dot[], t: number) => {
  const [a, b] = [beside(track, t - 0.04, 0), beside(track, t + 0.04, 0)];
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
};
function trough(pen: Pen, track: readonly Dot[], half: number, wall: string, floor: string, thin = 1) {
  const widths = track.map((_, i) => half * mix(1, thin, i / (track.length - 1)));
  pen.limb(wall, track, widths, 0.006);
  pen.limb(floor, track, widths.map((w) => w * 0.62), 0);
}
const SLIDES: readonly Slide[] = [
  // Dragon
  {
    half: 0.036,
    draw(pen, track, color, trim, way) {
      const { look } = pen;
      for (let i = 1; i < 17; i++) {
        const t = i / 18;
        const size = 0.034 * (1 - t * 0.5);
        const [a, b, c] = [beside(track, t - 0.026, way * 0.03), beside(track, t, way * (0.034 + size)), beside(track, t + 0.026, way * 0.03)];
        pen.poly(trim, [a, b, c], 0.004);
      }
      trough(pen, track, 0.036, color, light(look, color, 0.55), 0.55);
      pen.stroke(deep(look, color, 0.12), 0.004, (c) => {
        for (let i = 1; i < 24; i++) {
          c.moveTo(...beside(track, i / 24, -0.02));
          c.lineTo(...beside(track, i / 24, 0.02));
        }
      });
      const tip = track[track.length - 1];
      pen.at(tip[0], tip[1], 0.05, (p) => p.poly(trim, [[-0.1, -0.35], [0.9, 0], [-0.1, 0.35], [0.15, 0]]), headingAt(track, 1), false, 0.1);
      pen.at(track[0][0] - way * 0.006, track[0][1] - 0.012, 0.15, (p) => {
        for (const x of [0.02, 0.2]) p.limb(near(look, 46, 0.8), [[x, -0.3], [x - 0.12, -0.52], [x - 0.3, -0.6]], [0.045, 0.035, 0.012]);
        p.poly(trim, [[-0.1, -0.2], [-0.4, -0.34], [-0.28, -0.12], [-0.42, 0.02], [-0.14, 0.02]]);
        p.blob(deep(look, color, 0.12), [[0.1, 0.02], [0.66, 0.1], [0.6, 0.24], [0.2, 0.24], [0, 0.14]]);
        p.facet(look.pale, [0.3, 0.12], [0.36, 0.02], [0.42, 0.12]);
        p.blob(color, [[-0.2, 0.06], [-0.16, -0.24], [0.12, -0.36], [0.36, -0.22], [0.72, -0.16], [0.8, 0], [0.6, 0.08], [0.24, 0.06], [0, 0.2]]);
        for (const x of [0.5, 0.64]) p.facet(look.pale, [x - 0.04, 0.06], [x, 0.15], [x + 0.04, 0.05]);
        p.ball(look.pale, 0.2, -0.2, 0.1, 0.105, 0, 0.03);
        p.disc(look.ink, 0.23, -0.19, 0.05);
        p.disc(look.ink, 0.7, -0.09, 0.028);
        p.curve(near(look, 8, 0.56), 0.05, [[0.72, 0.12], [0.86, 0.14], [0.94, 0.06]]);
      }, 0, way < 0, 0.035);
    },
  },
  // Ribbon
  {
    half: 0.034,
    draw(pen, track, color, trim) {
      const { look } = pen;
      const end = track[track.length - 1];
      const turn = headingAt(track, 1);
      pen.at(end[0], end[1], 0.034, (p) => p.poly(color, [[-0.2, -1], [2.1, -1], [1.2, 0], [2.1, 1], [-0.2, 1]]), turn, false, 0.17);
      pen.limb(color, track, track.map(() => 0.034), 0.006);
      for (const off of [-0.022, 0.022]) pen.curve(look.pale, 0.006, Array.from({ length: 16 }, (_, i) => beside(track, i / 15, off)));
      for (let i = 1; i < 14; i++) pen.disc(trim, ...beside(track, i / 14, 0), 0.0085);
      pen.at(track[0][0], track[0][1], 0.06, (p) => {
        for (const s of [-1, 1]) {
          p.limb(color, [[s * 0.1, 0.1], [s * 0.55, 0.75]], [0.16, 0.2]);
          p.blob(color, [[0, 0], [s * 0.5, -0.62], [s * 1.2, -0.5], [s * 1.15, 0.2], [s * 0.5, 0.28]]);
          p.blob(deep(look, color, 0.35), [[s * 0.3, -0.06], [s * 0.6, -0.3], [s * 0.92, -0.24], [s * 0.8, 0.02]], 0);
        }
        p.ball(trim, 0, 0, 0.26);
      }, 0, false, 0.09);
    },
  },
  // Snake
  {
    half: 0.034,
    draw(pen, track, color, trim, way) {
      const { look } = pen;
      const widths = track.map((_, i) => 0.034 * (1 - (i / track.length) ** 3 * 0.8));
      pen.limb(color, track, widths, 0.006);
      for (let i = 1; i < 13; i++) {
        const t = i / 14;
        const w = 0.021 * (1 - t ** 3 * 0.7);
        pen.poly(trim, [beside(track, t - 0.032, 0), beside(track, t, w), beside(track, t + 0.032, 0), beside(track, t, -w)], 0.003);
        pen.disc(look.pale, ...beside(track, t, 0), w * 0.32);
      }
      pen.at(track[0][0], track[0][1], 0.1, (p) => {
        p.curve(near(look, 6, 0.52), 0.06, [[0.6, 0.02], [0.86, 0], [1.0, -0.12]]);
        p.curve(near(look, 6, 0.52), 0.06, [[0.86, 0], [1.02, 0.08]]);
        p.blob(color, [[-0.34, 0.24], [-0.36, -0.2], [0, -0.42], [0.42, -0.3], [0.66, 0], [0.42, 0.24], [0, 0.34]]);
        for (const [x, y] of [[0.02, -0.18], [0.34, -0.16]] as const) {
          p.ball(look.pale, x, y, 0.13, 0.14, 0, 0.03);
          p.disc(look.ink, x + 0.04, y + 0.01, 0.07);
        }
        p.curve(deep(look, color, 0.7), 0.045, [[0.1, 0.1], [0.36, 0.14], [0.56, 0.02]]);
      }, 0, way < 0, 0.05);
    },
  },
  // Elephant with a long trunk
  {
    half: 0.034,
    draw(pen, track, _color, trim, way) {
      const { look } = pen;
      const hide = lerpColor(near(look, 225, 0.6), lerpColor(look.ink, look.pale, 0.6), 0.45);
      const widths = track.map((_, i) => 0.04 - 0.014 * (i / (track.length - 1)));
      pen.limb(hide, track, widths, 0.006);
      pen.stroke(deep(look, hide, 0.35), 0.004, (c) => {
        for (let i = 2; i < 26; i++) {
          const w = 0.03 - (i / 26) * 0.012;
          c.moveTo(...beside(track, i / 26, -w));
          c.quadraticCurveTo(...beside(track, i / 26 + 0.014, 0), ...beside(track, i / 26, w));
        }
      });
      pen.at(track[0][0], track[0][1] - 0.02, 0.1, (p) => {
        for (const s of [-1, 1]) {
          p.blob(hide, [[s * 0.4, -0.7], [s * 1.0, -0.96], [s * 1.42, -0.3], [s * 1.08, 0.36], [s * 0.5, 0.2]]);
          p.blob(lerpColor(hide, near(look, 10, 0.66), 0.55), [[s * 0.6, -0.5], [s * 0.98, -0.66], [s * 1.18, -0.24], [s * 0.94, 0.12], [s * 0.6, 0.02]], 0);
        }
        p.blob(hide, [[-0.6, -0.5], [0, -0.92], [0.6, -0.5], [0.52, 0.1], [0.3, 0.5], [-0.3, 0.5], [-0.52, 0.1]]);
        for (const s of [-1, 1]) {
          p.disc(look.ink, s * 0.3, -0.24, 0.075, 0.095);
          p.limb(look.pale, [[s * 0.42, 0.2], [s * 0.62, 0.62]], [0.09, 0.03]);
        }
        p.poly(trim, [[-0.36, -0.72], [0, -1.02], [0.36, -0.72], [0, -0.44]]);
        p.disc(look.pale, 0, -0.72, 0.09);
      }, way * 0.12, false, 0.05);
    },
  },
  // Rainbow between two clouds
  {
    half: 0.036,
    draw(pen, track) {
      const { look } = pen;
      const bands = [near(look, 5, 0.54), near(look, 44, 0.78), near(look, 135, 0.56), near(look, 215, 0.48)];
      pen.limb(deep(look, bands[3], 0.6), track, track.map(() => 0.0385), 0);
      bands.forEach((color, i) => pen.curve(color, 0.0195, Array.from({ length: 18 }, (_, k) => beside(track, k / 17, (i - 1.5) * 0.0178))));
      for (const [x, y] of [track[0], track[track.length - 1]]) pen.at(x, y, 0.06, (p) => {
        const puffs = [[-0.8, 0.1, 0.42], [0.8, 0.12, 0.4], [-0.3, -0.26, 0.5], [0.36, -0.2, 0.46], [0, 0.2, 0.5]] as const;
        for (const [px, py, r] of puffs) p.ball(look.pale, px, py, r, r, 0, 0.16);
        for (const [px, py, r] of puffs) p.disc(look.pale, px, py, r);
      }, 0, false, 0.1);
    },
  },
  // Water
  {
    half: 0.038,
    draw(pen, track, color) {
      const { look } = pen;
      const water = near(look, 205, 0.6);
      trough(pen, track, 0.038, color, water);
      for (let i = 0; i < 11; i++) {
        const t = (i + 0.4) / 11;
        const off = ((i % 3) - 1) * 0.012;
        pen.curve(look.pale, 0.0045, [beside(track, t - 0.025, off), beside(track, t, off + 0.004), beside(track, t + 0.025, off)]);
      }
      const [x, y] = track[track.length - 1];
      for (let i = 0; i < 7; i++) {
        const a = -2.9 + i * 0.44;
        pen.limb(light(look, water, 0.5), [[x, y + 0.012], polar(0.04, a, x, y), polar(0.062 + (i % 2) * 0.016, a, x, y)], [0.011, 0.008, 0.003], 0.0035);
      }
      pen.disc(light(look, water, 0.3), x, y + 0.02, 0.056, 0.017);
      const [tx, ty] = track[0];
      pen.at(tx, ty, 0.06, (p) => {
        p.box(color, -0.85, -1.25, 1.7, 0.36, 0.1);
        for (const s of [-1, 1]) p.box(color, s * 0.66 - 0.12, -1.0, 0.24, 1.15, 0.05);
        p.ball(look.pale, 0, -1.07, 0.15, 0.15, 0, 0.05);
      }, 0, false, 0.09);
    },
  },
  // Knitted scarf
  {
    half: 0.034,
    draw(pen, track, color, trim) {
      const { look } = pen;
      const end = track[track.length - 1];
      const turn = headingAt(track, 1);
      for (let k = 0; k < 6; k++) {
        const from = beside(track, 1, -0.028 + k * 0.0112);
        pen.limb(k % 2 ? trim : color, [from, polar(0.034, turn + (k - 2.5) * 0.09, ...from)], [0.005, 0.003], 0.003);
      }
      void end;
      pen.limb(color, track, track.map(() => 0.034), 0.006);
      for (let i = 0; i < 7; i++) {
        const [a, b] = [(i + 0.15) / 7, (i + 0.5) / 7];
        const steps = [0, 0.33, 0.67, 1];
        pen.poly(trim, [...steps.map((s) => beside(track, mix(a, b, s), -0.0325)), ...steps.reverse().map((s) => beside(track, mix(a, b, s), 0.0325))], 0);
      }
      pen.stroke(withAlpha(look.ink, 0.3), 0.003, (c) => {
        for (let i = 1; i < 40; i++) for (const off of [-0.02, 0, 0.02]) {
          c.moveTo(...beside(track, i / 40, off - 0.006));
          c.lineTo(...beside(track, i / 40 + 0.012, off));
          c.lineTo(...beside(track, i / 40, off + 0.006));
        }
      });
      pen.at(track[0][0], track[0][1], 0.05, (p) => {
        p.ball(color, 0, -0.1, 0.82, 0.8);
        for (const r of [0.6, 0.38]) p.arc(trim, 0.11, 0, -0.1, r, 0.4, 5.2);
        p.line(near(look, 46, 0.8), 0.13, [-0.7, -1.1], [0.5, 0.4]);
        p.line(near(look, 46, 0.8), 0.13, [0.75, -1.05], [-0.4, 0.45]);
      }, 0, false, 0.1);
    },
  },
  // Octopus arm
  {
    half: 0.034,
    draw(pen, track, color, trim) {
      const { look } = pen;
      const widths = track.map((_, i) => 0.037 * (1 - (i / track.length) * 0.62));
      pen.at(track[0][0], track[0][1] - 0.02, 0.1, (p) => {
        for (const [i, x] of [-0.75, -0.45, 0.45, 0.75].entries()) p.limb(color, [[x * 0.5, 0.1], [x * 1.1, 0.34], [x * 1.7, 0.2 - (i % 2) * 0.3]], [0.16, 0.11, 0.03]);
      }, 0, false, 0.05);
      pen.limb(color, track, widths, 0.006);
      for (let i = 1; i < 19; i++) {
        const t = i / 19;
        const w = 0.034 * (1 - t * 0.6);
        for (const s of [-0.38, 0.42]) {
          pen.disc(light(look, color, 0.6), ...beside(track, t + (s > 0 ? 0.02 : 0), s * w * 1.1), w * 0.27);
          pen.disc(deep(look, color, 0.2), ...beside(track, t + (s > 0 ? 0.02 : 0), s * w * 1.1), w * 0.11);
        }
      }
      pen.at(track[0][0], track[0][1] - 0.02, 0.1, (p) => {
        p.blob(color, [[-0.5, 0.2], [-0.72, -0.5], [-0.3, -1.05], [0.3, -1.05], [0.72, -0.5], [0.5, 0.2], [0, 0.34]]);
        for (const s of [-1, 1]) {
          p.ball(look.pale, s * 0.24, -0.24, 0.17, 0.19, 0, 0.04);
          p.disc(look.ink, s * 0.22, -0.2, 0.09);
        }
        p.arc(deep(look, color, 0.7), 0.05, 0, -0.02, 0.14, 0.2, 2.9);
        p.blob(trim, [[-0.4, -0.86], [0, -1.02], [0.4, -0.86], [0.3, -1.3], [-0.3, -1.3]]);
      }, 0, false, 0.05);
    },
  },
];

// ── Dice, players ─────────

/** One of the 24 faces of dots, on a tilted square */
function pips(pen: Pen, color: string, count: number, at: (u: number, v: number) => Dot, r: number) {
  const spots: Dot[] = [];
  if (count % 2) spots.push([0.5, 0.5]);
  if (count > 1) spots.push([0.25, 0.25], [0.75, 0.75]);
  if (count > 3) spots.push([0.75, 0.25], [0.25, 0.75]);
  if (count > 5) spots.push([0.25, 0.5], [0.75, 0.5]);
  for (const [u, v] of spots) pen.disc(color, ...at(u, v), r);
}
/** A die one unit wide, three faces in view, standing on y = 0 */
function die(pen: Pen, color: string, dot: string, first: number) {
  const { look } = pen;
  const [a, b, c]: Dot[] = [[-0.5, -0.78], [0, -0.52], [0.5, -0.78]];
  const deepY = 0.56;
  pen.poly(color, [a, b, [b[0], b[1] + deepY], [a[0], a[1] + deepY - 0.04]]);
  pen.poly(deep(look, color, 0.16), [b, c, [c[0], c[1] + deepY - 0.04], [b[0], b[1] + deepY]]);
  pen.poly(light(look, color, 0.4), [a, b, c, [0, -1.02]]);
  pips(pen, dot, first, (u, v) => [mix(a[0], b[0], u), mix(mix(a[1], b[1], u), mix(a[1], b[1], u) + deepY - 0.02, v)], 0.052);
  pips(pen, dot, (first % 6) + 1, (u, v) => [mix(b[0], c[0], u), mix(mix(b[1], c[1], u), mix(b[1], c[1], u) + deepY - 0.02, v)], 0.052);
  pips(pen, dot, ((first + 2) % 6) + 1, (u, v) => [mix(a[0], b[0], u) + v * 0.5, mix(a[1], b[1], u) - v * 0.25], 0.045);
}

const WALK: Stance = {
  hip: [0, -0.46],
  neck: [0.03, -0.78],
  legs: [[[-0.03, -0.24], [-0.16, -0.06]], [[0.1, -0.26], [0.11, -0.036]]],
  arms: [[[-0.13, -0.66], [-0.17, -0.52]], [[0.16, -0.64], [0.24, -0.72]]],
  face: 1,
};
const CLIMB: Stance = {
  hip: [0, -0.44],
  neck: [0, -0.76],
  legs: [[[-0.13, -0.36], [-0.08, -0.16]], [[0.12, -0.26], [0.06, -0.06]]],
  arms: [[[-0.16, -0.84], [-0.1, -1.0]], [[0.17, -0.76], [0.12, -0.88]]],
  face: 0,
};
const RIDE: Stance = {
  hip: [0, -0.06],
  neck: [-0.09, -0.37],
  legs: [[[0.2, -0.17], [0.36, -0.04]], [[0.2, -0.11], [0.38, 0.0]]],
  arms: [[[-0.23, -0.5], [-0.26, -0.7]], [[0.06, -0.54], [0.12, -0.72]]],
  face: 1,
};
const SLIP: Stance = {
  hip: [-0.02, -0.34],
  neck: [-0.27, -0.55],
  legs: [[[0.16, -0.5], [0.32, -0.66]], [[0.2, -0.36], [0.42, -0.42]]],
  arms: [[[-0.4, -0.4], [-0.46, -0.24]], [[-0.24, -0.8], [-0.12, -0.92]]],
  face: 1,
};
const SIT_WAIT: Stance = {
  hip: [0, -0.1],
  neck: [-0.02, -0.42],
  legs: [[[0.17, -0.24], [0.14, -0.036]], [[0.2, -0.2], [0.24, -0.036]]],
  arms: [[[0.06, -0.28], [0.07, -0.42]], [[0.13, -0.28], [0.06, -0.43]]],
  face: 1,
};
const SNEAK: Stance = {
  hip: [0, -0.42],
  neck: [0.14, -0.7],
  legs: [[[-0.02, -0.22], [-0.17, -0.1]], [[0.16, -0.3], [0.16, -0.05]]],
  arms: [[[0.02, -0.54], [-0.1, -0.62]], [[0.26, -0.6], [0.34, -0.76]]],
  face: 1,
};
const CHEER: Stance = posed(STAND, { arms: [[[-0.17, -0.86], [-0.15, -1.04]], [[0.17, -0.86], [0.16, -1.06]]] });

/** Fourteen kinds of players */
function playerExtras(look: Look, kind: number, own: readonly number[], wear: Wear): Extras {
  const { ink, pale, brights } = look;
  const paint = distinct(wear.top, [pick(brights, own[6]), pick(brights, own[7]), pale], 80);
  const gold = near(look, 46, 0.8);
  const fur = (hue: number, level: number) => near(look, hue, level);
  switch (kind) {
    case 0: return { head: (p) => HATS.cap(p, paint, pale) };
    case 1: return { head: beastHead(BEASTS.cat, lerpColor(ink, pale, 0.3), fur(20, 0.66)) };
    case 2: return { head: (p) => HATS.crown(p, gold, fur(5, 0.52)) };
    case 3: return { head: beastHead(BEASTS.frog, fur(115, 0.56), light(look, fur(70, 0.7), 0.5)) };
    // Knight
    case 4: return {
      head: (p) => {
        const steel = lerpColor(ink, pale, 0.68);
        p.limb(paint, [[0, -0.1], [-0.05, -0.19], [-0.14, -0.17]], [0.02, 0.03, 0.012]);
        p.box(steel, -0.078, -0.1, 0.156, 0.18, [0.075, 0.075, 0.03, 0.03]);
        p.flat(ink, -0.05, -0.022, 0.12, 0.022, 0.008);
        for (const x of [-0.02, 0.015, 0.05]) p.line(ink, 0.008, [x, 0.03], [x, 0.055]);
      },
    };
    case 5: return { head: beastHead(BEASTS.bear, fur(25, 0.46), fur(30, 0.7)) };
    case 6: return { head: beastHead(BEASTS.penguin, lerpColor(ink, pale, 0.12), gold) };
    // Pirate
    case 7: return {
      head: (p) => {
        p.poly(ink, [[0.034, -0.012], [0.004, -0.002], [0.026, 0.022], [0.05, 0.012]], 0);
        p.blob(lerpColor(ink, pale, 0.1), [[-0.12, -0.035], [-0.05, -0.12], [0, -0.15], [0.05, -0.12], [0.12, -0.035], [0, -0.055]]);
        p.disc(pale, 0, -0.095, 0.018);
      },
    };
    case 8: return { head: beastHead(BEASTS.robot, lerpColor(ink, pale, 0.66), paint) };
    case 9: return { head: beastHead(BEASTS.rabbit, light(look, fur(30, 0.8), 0.5), fur(8, 0.64)) };
    case 10: return { head: (p) => HATS.sun(p, paint, pale) };
    case 11: return { head: beastHead(BEASTS.fox, fur(20, 0.54), ink) };
    case 12: return { head: (p) => HATS.top(p, lerpColor(ink, pale, 0.1), paint) };
    default: return { head: beastHead(BEASTS.elephant, lerpColor(fur(225, 0.6), pale, 0.2), fur(8, 0.68)) };
  }
}

// scheme-mode: semantic — bg is the table, deep palette tints make the boards, pale and bright fields alternate
export const slideAndLadderBoards: PatternGenerator = {
  name: 'slide-and-ladder-boards',
  displayName: 'Slide and Ladder Boards',
  description:
    'A board game comes to life: one path of picture squares winds from row to row, with ladders of wood, rope, candy and giraffe necks, long slides shaped like dragons, snakes and ribbons, giant dice, and players who climb, slip, wait and cheat.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const shortcuts = getParam(options, paramDefs, 'shortcuts');
    const players = getParam(options, paramDefs, 'players');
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
    const pen = new Pen(ctx, look, unit, 0.005);

    // ── The path: rows one above the other, joined left and right
    const pitch = 0.245;
    const half = 0.074 * squareSize ** 0.6;
    const thick = 0.032;
    const reach = 0.56;
    const bend = pitch / 2;
    const perRow = Math.round((reach * 2) / (0.18 * squareSize));
    const perBend = Math.max(2, Math.round((Math.PI * bend) / (0.18 * squareSize)));
    const edge = reach + bend + half;
    const span = edge * 2 + 0.075;
    const start: Dot = [(scene[0] - 0.5) * span, (scene[1] - 0.5) * pitch * 8];
    const flip = scene[2] < 0.5 ? 1 : -1;
    const rowY = (col: number, row: number) => start[1] - (row + wrap(col, 2)) * pitch;
    const dir = (col: number, row: number) => (wrap(row + col, 2) ? -1 : 1) * (wrap(col, 2) ? -1 : 1) * flip;
    const waveOf = (col: number, row: number) => {
      const own = rolls(place(1, col, row), 2);
      return (x: number) => Math.sin((x / reach) * (2 + own[0] * 1.6) + own[1] * TAU) * 0.012 * Math.max(0, 1 - (x / reach) ** 2);
    };
    const ground = night ? lerpColor(bg, pale, 0.1) : lerpColor(bg, near(look, 34, 0.7), 0.3);
    pen.flat(ground, -w, -h, w * 2, h * 2);
    pen.stroke(withAlpha(ink, night ? 0.3 : 0.1), 0.003, (c) => {
      for (let i = Math.floor(-h / 0.07) - 1; i * 0.07 < h + 0.07; i++) {
        c.moveTo(-w, i * 0.07);
        c.bezierCurveTo(-w * 0.3, i * 0.07 + 0.03, w * 0.3, i * 0.07 - 0.03, w, i * 0.07);
      }
    });

    const cols: number[] = [];
    for (let col = Math.floor((-w - start[0]) / span - 0.6); col <= (w - start[0]) / span + 0.6; col++) cols.push(col);
    const rowsOf = (col: number) => {
      const list: number[] = [];
      for (let row = Math.floor((rowY(col, 0) - h) / pitch) - 3; row <= (rowY(col, 0) + h) / pitch + 3; row++) list.push(row);
      return list;
    };
    const originOf = (col: number) => start[0] + col * span;
    const BOARD = 4;

    interface Item {
      y: number;
      draw: () => void;
    }
    const items: Item[] = [];

    for (const col of cols) {
      const ox = originOf(col);
      const rows = rowsOf(col);
      const themeOf = (row: number) => {
        const board = Math.floor(row / BOARD);
        const own = rolls(place(2, col, board), 4);
        const order = Math.floor(scene[3] * brights.length) + board * 2 + col * 3;
        const base = brights[wrap(order, brights.length)];
        const second = brights[wrap(order + 1 + Math.floor(own[0] * Math.max(1, brights.length - 1)), brights.length)];
        return { base, second, own };
      };

      // ── Boards
      const first = Math.floor(rows[0] / BOARD);
      const last = Math.floor(rows[rows.length - 1] / BOARD);
      for (let board = first; board <= last; board++) {
        const { base, second, own } = themeOf(board * BOARD);
        const panel = toned(look, base, night ? 0.36 : 0.4);
        const top = rowY(col, board * BOARD + BOARD - 1) - pitch / 2 - 0.022;
        const tall = BOARD * pitch - 0.022;
        pen.flat(withAlpha(ink, 0.3), ox - edge - 0.02, top + 0.016, edge * 2 + 0.05, tall + 0.012, 0.05);
        pen.box(deep(look, panel, 0.35), ox - edge - 0.026, top, edge * 2 + 0.052, tall + 0.008, 0.05);
        pen.box(panel, ox - edge - 0.012, top + 0.012, edge * 2 + 0.024, tall - 0.02, 0.04, 0.003);
        // Ornament on the board
        const mark = lerpColor(panel, light(look, second, 0.3), 0.36);
        const cell = 0.052;
        for (let i = 0; i * cell < edge * 2 - 0.02; i++) for (let j = 0; j * cell < tall - 0.05; j++) {
          if ((i + j) % 2) continue;
          const [x, y] = [ox - edge + 0.02 + i * cell, top + 0.04 + j * cell];
          if (own[1] < 0.34) pen.disc(mark, x, y, 0.0085);
          else if (own[1] < 0.67) pen.facet(mark, [x - 0.012, y], [x, y - 0.012], [x + 0.012, y], [x, y + 0.012]);
          else pen.arc(mark, 0.005, x, y, 0.012, Math.PI, TAU);
        }
      }

      // ── The path with its fields
      const pathPoint = (row: number, s: number): Dot => {
        // s from 0 to 1 on the straight part, 1 to 2 in the bend
        const way = dir(col, row);
        if (s <= 1) {
          const x = way * mix(-reach, reach, s);
          return [ox + x, rowY(col, row) + waveOf(col, row)(x)];
        }
        const a = Math.PI / 2 - (s - 1) * Math.PI;
        return [ox + way * (reach + Math.cos(a) * bend), rowY(col, row) - bend + Math.sin(a) * bend];
      };
      const side = (row: number, s: number, off: number): Dot => {
        const way = dir(col, row);
        const [x, y] = pathPoint(row, s);
        if (s <= 1) return [x, y - off];
        const a = Math.PI / 2 - (s - 1) * Math.PI;
        return [x - way * Math.cos(a) * off, y - Math.sin(a) * off];
      };
      const spine: Dot[] = [];
      for (const row of rows) for (let i = 0; i < 36; i++) spine.push(pathPoint(row, i < 14 ? i / 14 : 1 + (i - 14) / 22));
      const trail = (dy: number) => (c: Ctx) => {
        for (const [x, y] of spine) c.lineTo(x, y + dy);
      };
      pen.stroke(withAlpha(ink, 0.38), half * 2 + 0.012, trail(thick + 0.022));
      pen.stroke(ink, half * 2 + 0.014, trail(thick));
      pen.stroke(night ? lerpColor(ink, pale, 0.42) : lerpColor(ink, near(look, 28, 0.5), 0.75), half * 2 + 0.004, trail(thick - 0.004));
      pen.stroke(ink, half * 2 + 0.012, trail(0));
      const each = perRow + perBend;
      const ladderOf = (row: number) => {
        // Every second row starts a group: a ladder, a long slide and one more ladder, each in its own third
        const group = Math.floor(row / 2);
        const own = rolls(place(3, col, group), 24);
        return { own, zone: wrap(Math.floor(scene[4] * 3) + col - group, 3), left: (own[8] < 0.5 ? 0 : 1) as 0 | 1, under: (rolls(place(3, col, group - 1), 21)[20] < 0.5 ? 1 : 0) as 0 | 1 };
      };
      /** Field number on a row, counted from the left */
      const fieldX = (k: number) => -reach + ((k + 0.5) / perRow) * reach * 2;
      const nearestField = (x: number) => Math.max(0, Math.min(perRow - 1, Math.floor(((x + reach) / (reach * 2)) * perRow)));
      const footY = (row: number, x: number) => rowY(col, row) + waveOf(col, row)(x) + 0.02;
      const taken = new Set<string>();
      const take = (row: number, x: number, r = 0) => {
        for (const dx of [-r, r]) taken.add(`${row}:${nearestField(x + dx)}`);
      };

      for (const row of rows) {
        const { base, second } = themeOf(row);
        const field = light(look, base, night ? 0.3 : 0.25);
        const plain = night ? lerpColor(pale, base, 0.12) : pale;
        for (let k = 0; k < each; k++) {
          const [s0, s1] = [k, k + 1].map((i) => (i <= perRow ? i / perRow : 1 + (i - perRow) / perBend));
          const odd = wrap(row * each + k, 2);
          const color = odd ? field : plain;
          const steps = s0 < 1 ? 4 : 12;
          pen.form(color, (c) => {
            for (let i = 0; i <= steps; i++) c.lineTo(...side(row, mix(s0, s1, i / steps), -half));
            for (let i = steps; i >= 0; i--) c.lineTo(...side(row, mix(s0, s1, i / steps), half));
            c.closePath();
          }, 0.004, ink);
          const own = rolls(place(4, col, row, k), 5);
          const mid = side(row, (s0 + s1) / 2, 0);
          if (Math.abs(mid[0]) > w + 0.1 || Math.abs(mid[1]) > h + 0.1) continue;
          const paints = odd ? [pale, ink, second] : [base, second, near(look, 5, 0.5), near(look, 210, 0.45), near(look, 130, 0.46)];
          const mark = distinct(color, [pick(paints, own[1]), pick(paints, own[2]), ink], 90);
          const picture = PICTURES[(Math.floor(own[0] * PICTURES.length) + k * 5) % PICTURES.length];
          const turn = s0 < 1 ? 0 : (dir(col, row) * ((s0 + s1) / 2 - 1.5)) * -1.2;
          ctx.save();
          ctx.translate(mid[0], mid[1]);
          ctx.scale(1, 0.84);
          pen.at(0, 0, half * 0.52, (p) => picture(p, mark, distinct(color, [distinct(mark, [ink, pale, second], 80), ink], 80)), turn);
          ctx.restore();
        }
      }

      // ── Ladders and slides
      const thirds = (reach * 2) / 3;
      /** Two places in each third, so that things which meet on a row stand side by side */
      const zoneX = (zone: number, right: 0 | 1) => -reach + thirds * (zone + 0.26 + right * 0.48);
      const groups = [...new Set(rows.map((row) => Math.floor(row / 2)))];
      for (const group of groups) {
        const { own, zone, left, under } = ladderOf(group * 2);
        const [kindA, kindB, kindS] = [Math.floor(own[0] * LADDERS.length), Math.floor(own[1] * LADDERS.length), wrap(group + col * 3 + Math.floor(scene[5] * SLIDES.length), SLIDES.length)];
        const raise = (slot: number, kind: number, from: number, rise: number, chance: number, foot: 0 | 1, top: 0 | 1, who: number) => {
          if (chance > shortcuts) return;
          const [x0, x1] = [foot, top].map((right) => fieldX(nearestField(zoneX(slot, right as 0 | 1))));
          const [a, b]: Dot[] = [[ox + x0, footY(from, x0) + 0.012], [ox + x1, footY(from + rise, x1) + 0.02]];
          take(from, x0);
          take(from + rise, x1);
          if (rise > 1) take(from + 1, (x0 + x1) / 2);
          const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const [nx, ny] = [-(b[1] - a[1]) / long, (b[0] - a[0]) / long];
          const type = LADDERS[wrap(kind, LADDERS.length)];
          const rail: Rail = (t) => {
            const mid = between(a, b, t);
            const wide = mix(0.036, 0.029, t);
            const sway = Math.sin(t * 5 + own[2] * 6) * (type.sway ?? 0);
            return { left: [mid[0] - nx * wide + sway, mid[1] - ny * wide], right: [mid[0] + nx * wide + sway, mid[1] + ny * wide] };
          };
          const [color, trim] = [pick(brights, own[3 + who]), pick(brights, own[5 + who])];
          items.push({
            y: a[1],
            draw: () => {
              pen.stroke(withAlpha(ink, 0.22), 0.012, (c) => {
                for (const s of ['left', 'right'] as const) {
                  const [p, q] = [rail(0)[s], rail(1)[s]];
                  c.moveTo(p[0], p[1] + 0.006);
                  c.lineTo(q[0] + 0.03, q[1] + 0.03);
                }
              });
              type.draw(pen, rail, long, color, trim);
              // Someone climbs
              const person = rolls(place(5, col, group, slot), 14);
              if (person[12] < players * 0.95) {
                const t = 0.2 + person[13] * 0.4;
                const mid = between(rail(t).left, rail(t).right, 0.5);
                const wear = wearOf(look, person, plainOf(group * 2));
                pen.at(mid[0], mid[1], 0.17, (p) => drawPerson(p, wear, CLIMB, playerExtras(look, Math.floor(person[11] * 14), person, wear)), Math.atan2(b[0] - a[0], a[1] - b[1]) * 0.8, false, 0.024);
              }
            },
          });
        };
        const plainOf = (row: number) => toned(look, themeOf(row).base, 0.4);
        const row = group * 2;
        raise(zone, kindA, row, own[12] < 0.5 ? 1 : 2, own[13] * 0.9, left, own[14] < 0.6 ? (left ? 0 : 1) : left, 0);
        const next = ladderOf(row + 2).left ? 0 : 1;
        raise(wrap(zone + 2, 3), kindA + 1 + (kindB % (LADDERS.length - 1)), row + 1, 1, own[15] * 1.1, under, next, 1);

        // A slide goes down over two or three rows
        if (own[17] * 0.95 <= shortcuts) {
          const drop = own[18] < 0.35 ? 3 : 2;
          const sx = zoneX(wrap(zone + 1, 3), own[20] < 0.5 ? 0 : 1);
          const way = sx > thirds * 0.4 ? -1 : sx < -thirds * 0.4 ? 1 : own[19] < 0.5 ? 1 : -1;
          const x0 = fieldX(nearestField(sx));
          const x1 = fieldX(nearestField(x0 + way * thirds * (0.6 + own[21] * 0.7)));
          const [a, b]: Dot[] = [[ox + x0, footY(row + drop, x0) - 0.02], [ox + x1, footY(row, x1) + 0.012]];
          const swing = (0.07 + own[22] * 0.05) * (own[23] < 0.5 ? -1 : 1);
          const track = Array.from({ length: 13 }, (_, i): Dot => {
            const t = i / 12;
            return [mix(a[0], b[0], t) + Math.sin(t * Math.PI * 2) * swing, mix(a[1], b[1], t ** 0.94)];
          });
          take(row + drop, x0, 0.05);
          take(row, x1, 0.02);
          for (let i = 1; i < drop; i++) take(row + i, beside(track, 1 - i / drop, 0)[0] - ox, 0.05);
          const type = SLIDES[kindS];
          const turn = group * 2 + col + Math.floor(scene[6] * 7);
          const color = distinct(plainOf(row), [0, 1, 2].map((i) => brights[wrap(turn + i * 3, brights.length)]), 70);
          const trim = distinct(color, [pick(brights, own[4]), pick(brights, own[5]), pale], 90);
          items.push({
            y: b[1] + 0.004,
            draw: () => {
              pen.stroke(withAlpha(ink, 0.24), type.half * 2, (c) => traceSmooth(c, track.map(([x, y], i): Dot => [x + 0.018, y + 0.03 * Math.sin((i / 12) * Math.PI) + 0.012]), false));
              type.draw(pen, track, color, trim, way);
              for (let k = 0; k < 2; k++) {
                const person = rolls(place(6, col, group, k), 14);
                if (person[12] > players * (k ? 0.6 : 1.05)) continue;
                const t = k ? 0.68 + person[13] * 0.14 : 0.3 + person[13] * 0.16;
                const [x, y] = beside(track, t, 0);
                const turn = headingAt(track, t);
                const right = Math.cos(turn) >= 0;
                const wear = wearOf(look, person, color);
                pen.at(x, y + 0.004, 0.165, (p) => drawPerson(p, wear, RIDE, { ...playerExtras(look, Math.floor(person[11] * 14), person, wear), mood: 'open' }), right ? turn * 0.62 : (turn - Math.PI * Math.sign(turn)) * 0.62, !right, 0.024);
              }
            },
          });
        }
      }

      // ── Players and dice on free fields
      for (const row of rows) for (let k = 0; k < perRow; k++) {
        const own = rolls(place(7, col, row, k), 20);
        const x = fieldX(k) + (own[0] - 0.5) * 0.03;
        if (taken.has(`${row}:${k}`) || Math.abs(ox + x) > w + 0.15) continue;
        const [px, py] = [ox + x, footY(row, x) + 0.012];
        if (own[1] < 0.13) {
          // A die that rolls, with its bounces
          const color = distinct(pale, [pick(brights, own[2]), ink], 60);
          const paint = own[3] < 0.5 ? pale : color;
          taken.add(`${row}:${k + 1}`);
          items.push({
            y: py,
            draw: () => {
              pen.disc(withAlpha(ink, 0.32), px, py + 0.002, 0.058, 0.014);
              const way = own[4] < 0.5 ? -1 : 1;
              pen.stroke(withAlpha(night ? pale : ink, 0.6), 0.005, (c) => {
                c.setLineDash([0.012, 0.014]);
                c.arc(px - way * 0.075, py - 0.02, 0.04, Math.PI, TAU);
                c.moveTo(px - way * 0.165 + 0.026, py - 0.01);
                c.arc(px - way * 0.165, py - 0.01, 0.026, 0, Math.PI, true);
              });
              ctx.setLineDash([]);
              pen.at(px, py - 0.006, 0.112, (p) => die(p, paint, distinct(paint, [near(look, 5, 0.5), ink, pale], 90), 1 + Math.floor(own[5] * 6)), (own[6] - 0.5) * 0.5, false, 0.04);
            },
          });
          continue;
        }
        if (own[1] > 0.13 + players * 0.7) continue;
        const person = own.slice(2, 14);
        const { base } = themeOf(row);
        const wear = wearOf(look, person, light(look, base, 0.6));
        const kind = (Math.floor(own[14] * 14) + k * 3) % 14;
        const extras = playerExtras(look, kind, person, wear);
        const act = own[15];
        const mirror = (dir(col, row) < 0) !== act > 0.93;
        const size = wear.child ? 0.155 : 0.185;
        const disc = distinct(wear.low, [pick(brights, own[16]), base, pale], 80);
        items.push({
          y: py,
          draw: () => {
            pen.disc(withAlpha(ink, 0.3), px + 0.008, py + 0.01, 0.05, 0.014);
            if (act < 0.26 || act > 0.44) {
              // The base of a playing piece
              pen.ball(deep(look, disc, 0.35), px, py + 0.006, 0.044, 0.015);
              pen.ball(disc, px, py - 0.004, 0.044, 0.014);
            }
            pen.at(px, py - 0.003, size, (p) => {
              if (act < 0.26) drawPerson(p, wear, WALK, extras);
              else if (act < 0.35) {
                // A banana skin
                const peel = near(look, 48, 0.8);
                for (const turn of [-0.5, 0.2, 0.9]) p.limb(peel, [[0.3, -0.03], [0.3 + turn * 0.12, -0.06], [0.3 + turn * 0.2, 0.0]], [0.03, 0.03, 0.01]);
                drawPerson(p, wear, SLIP, { ...extras, mood: 'open' });
                for (const y of [-0.3, -0.42]) p.line(withAlpha(night ? pale : ink, 0.7), 0.02, [-0.62, y], [-0.76, y - 0.04]);
              } else if (act < 0.44) {
                drawPerson(p, wear, SIT_WAIT, { ...extras, mood: 'sour' });
                // Drumming fingers, and a clock
                p.ball(pale, 0.42, -0.62, 0.1);
                p.line(ink, 0.02, [0.42, -0.62], [0.42, -0.69]);
                p.line(ink, 0.02, [0.42, -0.62], [0.47, -0.6]);
              } else if (act < 0.6) {
                // The cheat has two sixes behind the back
                drawPerson(p, wear, SNEAK, {
                  ...extras,
                  held: [(q) => {
                    for (const [i, dx] of [0, 1].entries()) q.at(-0.06 - dx * 0.05, 0.06 - i * 0.16, 0.2, (r) => {
                      r.box(pale, -0.5, -0.5, 1, 1, 0.14);
                      pips(r, near(look, 5, 0.5), 6, (u, v) => [u - 0.5, v - 0.5], 0.1);
                    }, i * 0.4, false, 0.1);
                  }, (q) => q.line(deep(look, wear.skin, 0.5), 0.02, [0, -0.02], [0.004, -0.075])],
                });
              } else if (act < 0.76) drawPerson(p, wear, CHEER, { ...extras, mood: 'open' });
              else drawPerson(p, wear, act < 0.9 ? STAND : WALK, extras);
            }, 0, mirror, 0.024);
          },
        });
      }

      // ── The outer corner of each board: a flag, a lantern or a chest
      for (const row of rows) {
        const own = rolls(place(8, col, row), 5);
        const way = dir(col, row);
        const x = ox - way * (reach + bend * 0.92);
        const y = rowY(col, row) - bend + 0.05;
        if (wrap(row, 2) === 0 && Math.abs(x) < w + 0.1) {
          const { second } = themeOf(row);
          items.push({
            y: y + 0.02,
            draw: () => pen.at(x, y + 0.02, 0.125, (p) => {
              p.disc(withAlpha(ink, 0.3), 0.05, 0.01, 0.4, 0.08);
              if (own[0] < 0.4) {
                const gold = near(look, 46, 0.78);
                const wood = near(look, 24, 0.44);
                p.box(wood, -0.38, -0.36, 0.76, 0.36, 0.03);
                p.disc(gold, -0.1, -0.38, 0.2, 0.09);
                p.disc(light(look, gold, 0.4), 0.14, -0.4, 0.14, 0.08);
                p.blob(wood, [[-0.42, -0.42], [-0.36, -0.72], [0, -0.8], [0.36, -0.72], [0.42, -0.42], [0, -0.5]]);
                p.box(gold, -0.07, -0.34, 0.14, 0.16, 0.03);
              } else if (own[0] < 0.7) {
                p.line(ink, 0.09, [0, 0], [0, -1.1]);
                p.poly(second, [[0.03, -1.12], [0.6, -0.95], [0.03, -0.72]]);
                p.ball(near(look, 46, 0.8), 0, -1.13, 0.07);
              } else {
                const green = near(look, 130, 0.46);
                p.limb(near(look, 24, 0.4), [[0, 0], [0, -0.36]], [0.07, 0.06]);
                for (const [r, yy] of [[0.36, -0.34], [0.28, -0.56], [0.19, -0.78]] as const) p.poly(green, [[-r, yy], [0, yy - 0.36], [r, yy]]);
                star(p, near(look, 46, 0.8), 0, -1.14, 0.12);
              }
            }, 0, own[1] < 0.5, 0.035),
          });
        }
      }
    }
    items.sort((a, b) => a.y - b.y);
    for (const { draw } of items) draw();
    ctx.restore();
  },
};
