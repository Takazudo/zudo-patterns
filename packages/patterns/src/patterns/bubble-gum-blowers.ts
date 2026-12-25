import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gumSize', label: 'Bubble Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'blowing', label: 'Blowing', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'trouble', label: 'Trouble', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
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
  beanie: (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-0.07, -0.03);
      c.bezierCurveTo(-0.07, -0.13, 0.07, -0.13, 0.07, -0.03);
      c.closePath();
    });
    pen.limb(trim, [[-0.066, -0.028], [0, -0.034], [0.066, -0.028]], [0.017, 0.017, 0.017]);
    pen.ball(trim, 0, -0.118, 0.026);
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
  dog: (pen, color, trim, mood) => {
    pen.ball(color, 0, 0, 0.88, 0.94);
    pen.disc(trim, 0.34, -0.24, 0.32, 0.36);
    for (const s of [-1, 1]) pen.blob(trim, [[s * 0.5, -0.84], [s * 1.0, -0.72], [s * 1.2, 0.1], [s * 0.98, 0.5], [s * 0.78, 0.02]]);
    beastFace(pen, color, mood, 0.34, -0.18, 0.13);
    beastSnout(pen, color, mood, 0.36, 0.5, 0.4);
    if (mood !== 'closed' && mood !== 'sour') pen.blob(near(pen.look, 8, 0.6), [[-0.02, 0.56], [0.24, 0.54], [0.26, 0.86], [0.1, 0.98], [-0.02, 0.84]], 0.05);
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
  goat: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.limb(trim, [[s * 0.3, -0.76], [s * 0.6, -1.35], [s * 1.12, -1.5]], [0.17, 0.13, 0.04]);
      pen.blob(color, [[s * 0.62, -0.4], [s * 1.3, -0.34], [s * 1.5, 0.04], [s * 0.98, 0.04], [s * 0.6, -0.08]]);
    }
    pen.limb(light(pen.look, color, 0.4), [[0, 0.9], [0.06, 1.42]], [0.2, 0.03]);
    pen.blob(color, [[-0.68, -0.6], [0, -0.92], [0.68, -0.6], [0.6, 0.3], [0.42, 0.98], [-0.42, 0.98], [-0.6, 0.3]]);
    beastFace(pen, color, mood, 0.38, -0.16, 0.13);
    beastSnout(pen, color, mood, 0.66, 0.42, 0.32);
  },
  penguin: (pen, color, trim, mood) => {
    const { look } = pen;
    pen.ball(color, 0, 0, 0.92, 0.94);
    for (const s of [-1, 1]) pen.disc(look.pale, s * 0.3, 0.1, 0.42, 0.56);
    for (const s of [-1, 1]) pen.disc(look.ink, s * 0.3, -0.06, 0.12, mood === 'closed' || mood === 'sour' ? 0.05 : 0.16);
    pen.poly(trim, [[-0.24, 0.2], [0.24, 0.2], [0, 0.56]]);
  },
  pig: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) pen.poly(trim, [[s * 0.34, -0.72], [s * 0.86, -1.1], [s * 0.9, -0.42]]);
    pen.ball(color, 0, 0, 1.02, 0.9);
    const line = beastFace(pen, color, mood, 0.48, -0.16, 0.12);
    pen.ball(light(pen.look, color, 0.3), 0, 0.22, 0.38, 0.27);
    for (const s of [-1, 1]) pen.disc(line, s * 0.14, 0.22, 0.07, 0.11);
    if (mood === 'open') pen.disc(line, 0, 0.66, 0.16, 0.12);
    else pen.curve(line, 0.08, [[-0.24, 0.6], [0, 0.7], [0.24, 0.6]]);
  },
} satisfies Record<string, Beast>;
// ── Gum ─────────

/** Where every mouth is: the wall top is y = 0 and the head is centred at y = -0.42 */
const HEAD: Dot = [0, -0.42];
const MOUTH: Dot = [0, -0.33];

/** Thin and clear in the middle, thick at the rim and at the mouth that blows */
function gumBubble(pen: Pen, color: string, x: number, y: number, r: number, mouths: readonly Dot[], inner = false) {
  const { ctx, look } = pen;
  const thick = deep(look, color, 0.3);
  const skin = ctx.createRadialGradient(x, y, r * 0.2, x, y, r);
  skin.addColorStop(0, withAlpha(light(look, color, 0.3), 0.34));
  skin.addColorStop(0.72, withAlpha(color, 0.5));
  skin.addColorStop(1, withAlpha(color, 0.9));
  for (const [mx, my] of mouths) {
    // The neck of gum between the lips and the bubble
    const a = Math.atan2(y - my, x - mx);
    const [side, reach] = [polar(0.034, a + 1.571), Math.max(0.02, Math.hypot(x - mx, y - my) - r * 0.93)];
    const [tx, ty] = polar(reach, a, mx, my);
    pen.form(color, (c) => {
      const waist = between([mx, my], [tx, ty], 0.6);
      c.moveTo(mx + side[0], my + side[1]);
      c.quadraticCurveTo(waist[0] + side[0] * 0.5, waist[1] + side[1] * 0.5, tx + side[0] * 1.5, ty + side[1] * 1.5);
      c.lineTo(tx - side[0] * 1.5, ty - side[1] * 1.5);
      c.quadraticCurveTo(waist[0] - side[0] * 0.5, waist[1] - side[1] * 0.5, mx - side[0], my - side[1]);
      c.closePath();
    });
  }
  pen.form(skin, (c) => c.ellipse(x, y, r, r * 0.985, 0, 0, TAU), 0.016, deep(look, color, 0.6));
  pen.clip((c) => c.arc(x, y, r, 0, TAU), () => {
    for (const [mx, my] of mouths) {
      const a = Math.atan2(y - my, x - mx);
      const root = polar(-r * 0.96, a, x, y);
      const heavy = ctx.createRadialGradient(...root, 0, ...root, r * 0.8);
      heavy.addColorStop(0, withAlpha(thick, 0.85));
      heavy.addColorStop(0.35, withAlpha(color, 0.6));
      heavy.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = heavy;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      // Where the gum is being stretched
      if (pen.pixel > 90) for (const k of [-2, -1, 0, 1, 2]) pen.curve(withAlpha(thick, 0.55), 0.007, [root, polar(r * (0.55 - Math.abs(k) * 0.06), a + k * 0.42, ...root), polar(r * (1.0 - Math.abs(k) * 0.12), a + k * 0.34, ...root)]);
    }
    pen.stroke(withAlpha(look.pale, 0.5), r * 0.045, (c) => c.arc(x, y, r * 0.86, 0.35, 1.5));
  });
  // A window is reflected in it
  const glass = (u: number, v: number): Dot => {
    const [a, b] = [-0.68 + u * 0.46, -0.66 + v * 0.5];
    const bulge = 1 - (a * a + b * b) * 0.22;
    return [x + a * r * bulge * 1.04, y + b * r * bulge * 1.04];
  };
  pen.form(withAlpha(look.pale, 0.9), (c) => {
    for (const [u, v] of [[0, 0], [0.54, 0], [0, 0.54], [0.54, 0.54]]) {
      for (const [du, dv] of [[0, 0], [0.23, 0], [0.46, 0], [0.46, 0.46], [0.23, 0.46], [0, 0.46]]) {
        const [px, py] = glass(u + du, v + dv);
        if (du + dv === 0) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.closePath();
    }
  }, 0);
  pen.disc(withAlpha(look.pale, 0.85), x + r * 0.55, y + r * 0.56, r * 0.08, r * 0.05, -0.8);
  if (inner) gumBubble(pen, light(look, color, 0.3), x + r * 0.22, y + r * 0.2, r * 0.42, []);
}

/** After the bang: gum over nose, cheeks, hat and chest, and strings to both hands */
function splat(pen: Pen, color: string, own: readonly number[]) {
  const { look } = pen;
  const smear = (x: number, y: number, rx: number, ry: number, roll: number, turn = 0) => {
    const n = 14;
    pen.at(x, y, 1, (p) => p.blob(color, Array.from({ length: n }, (_, k): Dot => {
      const far = k % 2 ? 0.74 : 1 + ((roll * 5 + k * 0.618) % 1) * 0.3;
      return [Math.cos((k / n) * TAU) * rx * far, Math.sin((k / n) * TAU) * ry * far];
    })), turn);
  };
  // Strings sag between the face and the hands.
  for (const s of [-1, 1]) for (const k of [0, 1]) {
    const [x0, y0] = [s * (0.1 - k * 0.05), -0.36 + k * 0.08];
    const [x1, y1] = [s * 0.33, -0.33 + k * 0.05];
    pen.limb(color, [[x0, y0], [mix(x0, x1, 0.55), Math.max(y0, y1) + 0.05 + own[k + 1] * 0.05], [x1, y1]], [0.026, 0.008, 0.022]);
  }
  for (const [x, long] of [[-0.06, 0.1], [0.05, 0.14]]) {
    pen.limb(color, [[x, -0.29], [x + 0.004, -0.23 + long * own[3]], [x, -0.24 + long]], [0.024, 0.011, 0.014]);
    pen.ball(color, x, -0.23 + long, 0.021, 0.027);
  }
  smear(0, -0.325, 0.155, 0.072, own[0]);
  smear(own[1] < 0.5 ? -0.12 : 0.11, -0.52, 0.07, 0.04, own[2], own[1] - 0.5);
  smear(own[1] < 0.5 ? 0.16 : -0.17, -0.09, 0.06, 0.034, own[4], 0.3);
  // Bits on their way
  for (let k = 0; k < 6; k++) {
    const a = k * 1.047 + own[5];
    const [x, y] = polar(0.42 + own[k] * 0.1, a, 0, -0.42);
    if (y < -0.12) pen.ball(color, x, y, 0.024 + own[k] * 0.014, 0.018, a);
  }
  pen.curve(withAlpha(look.pale, 0.9), 0.016, [[-0.1, -0.345], [-0.05, -0.365], [0.02, -0.36]]);
  pen.disc(look.pale, 0.075, -0.345, 0.012);
}
const bangStar = (pen: Pen, color: string, x: number, y: number, r: number, turn: number) => pen.poly(color, Array.from({ length: 24 }, (_, k): Dot => polar(k % 2 ? r * 0.72 : r * (0.96 + ((k * 0.377) % 1) * 0.16), (k / 24) * TAU + turn, x, y)), 0);

// ── Blowers ─────────

type Stage = 'chew' | 'blow' | 'bang';
interface Cast {
  wear: Wear;
  accent: string;
  other: string;
  stage: Stage;
  own: readonly number[];
}
/** Seen down to the chest, standing behind the wall */
type Blower = (pen: Pen, cast: Cast) => void;

function chest(pen: Pen, color: string, trim: string, cloth: number, neck: string, thick = 0.07) {
  pen.limb(neck, [[0, -0.32], [0, -0.14]], [thick, thick]);
  const cut: Dot[] = [[-0.08, -0.2], [-0.2, -0.16], [-0.265, -0.04], [-0.27, 0.06], [0.27, 0.06], [0.265, -0.04], [0.2, -0.16], [0.08, -0.2], [0, -0.165]];
  pen.blob(color, cut);
  if (pen.pixel > 40) pen.clip((c) => traceSmooth(c, cut), () => {
    if (cloth === 1) for (const y of [-0.13, -0.05, 0.03]) pen.flat(trim, -0.3, y, 0.6, 0.036);
    if (cloth === 2) for (let k = 0; k < 18; k++) pen.disc(trim, -0.25 + (k % 6) * 0.1 + (Math.floor(k / 6) % 2) * 0.05, -0.14 + Math.floor(k / 6) * 0.07, 0.018);
    if (cloth === 3) for (const s of [-1, 1]) pen.flat(trim, s * 0.14 - 0.02, -0.25, 0.04, 0.4);
    if (cloth === 4) for (let k = 0; k < 8; k++) pen.line(trim, 0.02, [-0.3 + k * 0.09, 0.08], [-0.2 + k * 0.09, -0.24]);
  });
}
/** Hands on the wall, or thrown up after the bang */
function hands(pen: Pen, { stage, wear }: Cast, paw?: string) {
  for (const s of [-1, 1]) {
    if (stage === 'bang') {
      pen.limb(paw ?? wear.top, [[s * 0.22, -0.08], [s * 0.33, -0.14], [s * 0.33, -0.27]], [0.05, 0.044, 0.036]);
      pen.ball(paw ?? wear.skin, s * 0.33, -0.31, 0.043, 0.046);
      for (const k of [-1, 0, 1]) pen.limb(paw ?? wear.skin, [[s * 0.33 + k * 0.022, -0.33], [s * 0.33 + k * 0.036, -0.375]], [0.013, 0.011]);
    } else {
      pen.ball(paw ?? wear.skin, s * 0.2, 0.0, 0.05, 0.036);
      for (const k of [-1, 0, 1]) pen.line(deep(pen.look, paw ?? wear.skin, 0.4), 0.008, [s * 0.2 + k * 0.018, 0.005], [s * 0.2 + k * 0.02, 0.026]);
    }
  }
}
const SIZE = 2.65;
const human = (style: number | null, more: (pen: Pen, cast: Cast) => void = () => {}, change: (cast: Cast, look: Look) => Partial<Wear> = () => ({}), cloth?: number): Blower => (pen, cast) => {
  const wear = { ...cast.wear, ...(style === null ? {} : { style }), ...change(cast, pen.look) };
  if (style === 7) for (const s of [-1, 1]) {
    // Pigtails
    pen.limb(wear.hair, [[s * 0.15, -0.47], [s * 0.29, -0.46], [s * 0.33, -0.3]], [0.05, 0.065, 0.02]);
    pen.ball(cast.accent, s * 0.185, -0.475, 0.036);
  }
  chest(pen, wear.top, wear.trim, cloth ?? wear.cloth ?? 0, wear.skin);
  pen.at(...HEAD, SIZE, (p) => {
    drawHead(p, { ...wear, style: wear.style === 7 ? 1 : wear.style }, 0, cast.stage === 'bang' ? 'closed' : cast.own[0] < 0.3 ? 'closed' : 'smile');
    more(p, cast);
  }, 0, false, pen.rim / SIZE);
  hands(pen, { ...cast, wear });
};
const glasses = (pen: Pen, color: string) => {
  pen.line(pen.look.ink, 0.008, [-0.06, 0], [0.06, 0]);
  for (const s of [-1, 1]) pen.ball(color, s * 0.028, 0.004, 0.024, 0.022, 0, 0.008);
};
const animal = (kind: Beast, color: (look: Look, cast: Cast) => string, trim: (look: Look, color: string) => string, mood?: Mood, more: (pen: Pen, cast: Cast) => void = () => {}): Blower => (pen, cast) => {
  const { look } = pen;
  const coat = color(look, cast);
  chest(pen, distinct(coat, [cast.wear.top, cast.accent, look.pale], 90), cast.wear.trim, cast.wear.cloth ?? 0, coat, 0.09);
  pen.at(...HEAD, 0.2, (p) => kind(p, coat, trim(look, coat), cast.stage === 'bang' ? 'closed' : mood), 0, false, pen.rim * 5);
  pen.at(...HEAD, SIZE, (p) => more(p, cast), 0, false, pen.rim / SIZE);
  hands(pen, cast, coat);
};

const BLOWERS: readonly Blower[] = [
  // Girl with pigtails
  human(7, undefined, undefined, 1),
  // Camel: long neck, long lashes, no hurry
  (pen, cast) => {
    const { look } = pen;
    const coat = near(look, 34, 0.62);
    const dark = deep(look, coat, 0.45);
    pen.blob(coat, [[-0.13, 0.06], [-0.1, -0.16], [-0.08, -0.36], [0.08, -0.36], [0.1, -0.16], [0.13, 0.06]]);
    for (const y of [-0.16, -0.1, -0.04]) pen.curve(dark, 0.01, [[-0.05, y], [0, y + 0.02], [0.05, y]]);
    pen.limb(cast.accent, [[-0.11, -0.08], [0, -0.05], [0.11, -0.08]], [0.022, 0.026, 0.022]);
    for (const k of [-1, 0, 1]) pen.poly(cast.other, [[k * 0.055 - 0.018, -0.045], [k * 0.055 + 0.018, -0.045], [k * 0.055, 0.02]]);
    for (const s of [-1, 1]) pen.blob(coat, [[s * 0.11, -0.54], [s * 0.21, -0.62], [s * 0.24, -0.55], [s * 0.13, -0.49]]);
    pen.blob(coat, [[-0.14, -0.56], [0, -0.61], [0.14, -0.56], [0.13, -0.42], [0.145, -0.33], [0.08, -0.25], [-0.08, -0.25], [-0.145, -0.33], [-0.13, -0.42]]);
    pen.blob(light(look, coat, 0.5), [[-0.12, -0.38], [0, -0.41], [0.12, -0.38], [0.12, -0.3], [0.06, -0.255], [-0.06, -0.255], [-0.12, -0.3]], 0);
    for (const [x, y] of [[-0.05, -0.62], [0, -0.65], [0.05, -0.62], [0, -0.59]]) pen.ball(dark, x, y, 0.04);
    for (const s of [-1, 1]) {
      pen.disc(look.ink, s * 0.035, -0.375, 0.012, 0.008);
      if (cast.stage === 'bang') pen.arc(look.ink, 0.014, s * 0.075, -0.48, 0.03, 0.3, 2.84);
      else {
        pen.disc(look.ink, s * 0.075, -0.465, 0.02, 0.024);
        pen.poly(coat, [[s * 0.03, -0.51], [s * 0.12, -0.51], [s * 0.115, -0.468], [s * 0.035, -0.468]], 0);
        pen.line(look.ink, 0.013, [s * 0.035, -0.468], [s * 0.115, -0.468]);
      }
      for (const k of [0, 1, 2]) pen.line(look.ink, 0.009, [s * (0.085 + k * 0.016), -0.468], [s * (0.1 + k * 0.022), -0.445]);
    }
  },
  // Lady with a very wide hat
  human(5, (p, { accent, other }) => {
    p.at(0, 0, 1.15, (q) => HATS.sun(q, accent, other));
    for (let k = 0; k < 4; k++) p.ball(near(p.look, 340 + k * 40, 0.62), ...polar(0.022, k * 1.571, 0.055, -0.07), 0.018);
    for (let k = -3; k <= 3; k++) p.ball(p.look.pale, k * 0.02, 0.098 - Math.abs(k) * 0.006, 0.0125);
  }, undefined, 0),
  // Boy with his cap the wrong way round
  human(1, (p, { accent, other }) => p.at(0, 0, 1, (q) => HATS.cap(q, accent, other), 0, true), undefined, 4),
  // The cat does this only because it has to
  animal(BEASTS.cat, (look, { own }) => pick([lerpColor(look.ink, look.pale, 0.24), near(look, 26, 0.6), lerpColor(look.ink, look.pale, 0.86)], own[1]), (look, coat) => distinct(coat, [light(look, coat, 0.6), look.ink], 60), 'sour'),
  // Grandfather, moustache at risk
  human(1, (p, { accent }) => {
    glasses(p, light(p.look, accent, 0.3));
    for (const s of [-1, 1]) p.blob(lerpColor(p.look.ink, p.look.pale, 0.9), [[0, 0.02], [s * 0.04, 0.012], [s * 0.075, 0.026], [s * 0.04, 0.036]]);
  }, (_, look) => ({ hair: lerpColor(look.ink, look.pale, 0.9) }), 3),
  animal(BEASTS.frog, (look) => near(look, 120, 0.54), (look) => light(look, near(look, 70, 0.7), 0.5)),
  // Strong man
  human(1, (p, { accent, wear }) => {
    p.limb(accent, [[-0.066, -0.03], [0, -0.04], [0.066, -0.03]], [0.014, 0.015, 0.014]);
    for (const s of [-1, 1]) p.limb(wear.hair, [[0, 0.02], [s * 0.04, 0.026], [s * 0.06, 0.008]], [0.01, 0.009, 0.003]);
  }, undefined, 1),
  // Lady with her hair piled up
  human(3, (p, { accent, wear }) => {
    for (const [x, y, r] of [[0, -0.1, 0.05], [0, -0.145, 0.04], [0, -0.18, 0.028]]) p.ball(wear.hair, x, y, r, r * 0.8);
    p.ball(accent, 0.03, -0.1, 0.014);
    for (const s of [-1, 1]) p.ball(accent, s * 0.068, 0.036, 0.012, 0.018);
  }, undefined, 2),
  animal(BEASTS.goat, (look) => lerpColor(look.ink, look.pale, 0.86), (look) => near(look, 34, 0.5)),
  // King
  human(0, (p, { accent }) => {
    HATS.crown(p, near(p.look, 46, 0.76), accent);
    for (const s of [-1, 1]) for (const k of [0, 1]) p.ball(p.look.pale, s * (0.05 + k * 0.03), 0.095 + k * 0.012, 0.022);
  }, (_, look) => ({ top: near(look, 5, 0.48) }), 0),
  animal(BEASTS.pig, (look) => near(look, 350, 0.68), (look, coat) => deep(look, coat, 0.2)),
  // Baby
  human(0, (p, { accent }) => {
    for (const k of [-1, 0, 1]) p.curve(p.look.hairs[1], 0.009, [[k * 0.006, -0.072], [k * 0.016, -0.09], [k * 0.034, -0.1 - (k ? 0 : 0.008)]]);
    p.poly(accent, [[-0.05, 0.085], [0.05, 0.085], [0.06, 0.13], [0, 0.15], [-0.06, 0.13]]);
  }, ({ wear }) => ({ hair: wear.skin }), 2),
  animal(BEASTS.bear, (look) => near(look, 26, 0.42), (look) => near(look, 32, 0.64), undefined, (p, { accent, other }) => p.at(0.03, -0.028, 0.9, (q) => HATS.party(q, accent, other))),
  // Curly hair and headphones
  human(4, (p, { accent }) => {
    p.arc(p.look.ink, 0.014, 0, -0.012, 0.088, Math.PI, TAU);
    for (const s of [-1, 1]) p.ball(accent, s * 0.088, 0.002, 0.022, 0.032);
  }, undefined, 1),
  animal(BEASTS.penguin, (look) => lerpColor(look.ink, look.pale, 0.18), (look) => near(look, 40, 0.76), undefined, (p, { accent, other }) => HATS.beanie(p, accent, other)),
  animal(BEASTS.dog, (look) => near(look, 34, 0.7), (look) => near(look, 24, 0.4)),
];

/** Still being chewed, and pulled long with one hand */
function chewing(pen: Pen, gum: string, own: readonly number[]) {
  const { look } = pen;
  const s = own[1] < 0.5 ? -1 : 1;
  pen.limb(gum, [[s * 0.01, MOUTH[1]], [s * 0.1, -0.13], [s * 0.2, -0.02]], [0.026, 0.009, 0.022]);
  pen.ball(gum, 0, MOUTH[1], 0.048, 0.026);
  pen.disc(look.pale, -0.018, MOUTH[1] - 0.008, 0.011, 0.007);
  for (const k of [0, 1]) for (const side of [-1, 1]) pen.arc(look.ink, 0.01, side * 0.17, MOUTH[1] - 0.01, 0.04 + k * 0.03, side > 0 ? -0.7 : Math.PI - 0.7, side > 0 ? 0.7 : Math.PI + 0.7);
}

/** Pigeons with a towel, scissors, a sponge or a ladder */
function helper(pen: Pen, kind: number, color: string, accent: string, own: readonly number[]) {
  const { look } = pen;
  drawBird(pen, color, distinct(color, [near(look, 150, 0.46), accent], 70));
  if (kind === 0) {
    pen.poly(accent, [[0.42, -0.62], [0.72, -0.6], [0.7, -0.14], [0.44, -0.16]]);
    for (const y of [-0.5, -0.26]) pen.line(look.pale, 0.05, [0.45, y], [0.69, y + 0.01]);
  } else if (kind === 1) {
    const steel = lerpColor(look.ink, look.pale, 0.66);
    for (const s of [-1, 1]) {
      pen.line(look.ink, 0.075, [0.62, -0.62], [0.96, -0.62 + s * 0.13]);
      pen.line(steel, 0.05, [0.62, -0.62], [0.96, -0.62 + s * 0.13]);
      pen.stroke(accent, 0.05, (c) => c.arc(0.55, -0.62 + s * 0.08, 0.065, 0, TAU));
    }
  } else if (kind === 2) {
    pen.box(accent, 0.46, -0.26, 0.34, 0.26, [0, 0, 0.05, 0.05]);
    pen.stroke(look.ink, 0.03, (c) => c.arc(0.63, -0.26, 0.17, Math.PI, TAU));
    for (const k of [0, 1, 2]) pen.ball(light(look, near(look, 200, 0.7), 0.6), 0.53 + k * 0.1, -0.28, 0.07);
  } else {
    pen.box(near(look, 28, 0.44), 0.1, -0.88 - own[0] * 0.02, 0.24, 0.14, 0.06);
    pen.poly(near(look, 28, 0.44), [[0.08, -0.76], [0.36, -0.76], [0.36, -0.73], [0.08, -0.73]]);
    pen.box(accent, 0.5, -0.5, 0.26, 0.2, 0.03);
    pen.disc(look.pale, 0.63, -0.4, 0.05);
  }
}

// scheme-mode: semantic — pop backgrounds from all hues, gum in pink, mint, violet or orange, whatever stands out
export const bubbleGumBlowers: PatternGenerator = {
  name: 'bubble-gum-blowers',
  displayName: 'Bubble Gum Blowers',
  description:
    'Children, camels, ladies with wide hats, a king and one bored cat blow bubble gum over a wall: chewing, blowing, thin see-through bubbles with a window in the shine, then bang and strings on every face, while pigeons wait with towels and scissors.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gumSize = getParam(options, paramDefs, 'gumSize');
    const blowing = getParam(options, paramDefs, 'blowing');
    const trouble = getParam(options, paramDefs, 'trouble');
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

    const B = 0.51 * (1 + (gumSize - 1) * 0.55);
    const swell = gumSize / (1 + (gumSize - 1) * 0.55);
    const rowH = B * 1.2;
    const pitch = B * 0.86;
    const rowsUp = Math.ceil(h / rowH) + 1;
    const span = Math.ceil(w / pitch) + 2;

    for (let j = -rowsUp; j <= rowsUp; j++) {
      const top = (j - 0.5 + (scene[0] - 0.5) * 0.5) * rowH;
      if (top - B * 0.3 > h || top + rowH < -h) continue;
      const edge = top + rowH - B * 0.24;
      const hue = brights[wrap(j * 2 + Math.floor(scene[1] * 7), brights.length)];
      const sky = toned(look, hue, night ? 0.25 : 0.78);
      const ring = night ? light(look, sky, 0.1) : light(look, sky, 0.34);
      pen.flat(sky, -w, top, w * 2, rowH);

      interface Slot {
        x: number;
        kind: 'one' | 'pair' | 'lift';
        own: readonly number[];
        i: number;
      }
      const slots: Slot[] = [];
      for (let i = -span; i <= span; i++) {
        const own = rolls(place(1, i, j), 60);
        const x = (i + (wrap(j, 2) ? 0.5 : 0) + scene[2] - 0.5) * pitch;
        const turn = wrap(i + j * 3 + Math.floor(scene[3] * 8), 8);
        if (turn === 3) continue;
        slots.push({ x: turn === 2 ? x + pitch / 2 : x + (own[0] - 0.5) * B * 0.05, kind: turn === 2 ? 'pair' : turn === 6 ? 'lift' : 'one', own, i });
      }
      // Rings behind every head
      ctx.save();
      ctx.beginPath();
      ctx.rect(-w, top, w * 2, rowH);
      ctx.clip();
      for (const r of [0.6, 0.5, 0.4, 0.3]) for (const { x, kind } of slots) pen.disc(Math.round(r * 10) % 2 ? sky : ring, x, edge - B * (kind === 'lift' ? 0.6 : 0.42), B * r);
      ctx.restore();

      const tonedGum = (roll: number) => {
        // Always light, like gum: a strong red would look like an injury.
        const sweet = (hue: number, level: number) => light(look, near(look, hue, level), 0.3);
        const choice = [sweet(345, 0.66), sweet(345, 0.66), sweet(160, 0.62), sweet(275, 0.6), sweet(48, 0.76)];
        return distinct(sky, [pick(choice, roll), sweet(345, 0.62), sweet(160, 0.56), sweet(275, 0.5), pale], 62);
      };
      const castOf = (own: readonly number[], stage: Stage): Cast => {
        const wear = wearOf(look, own, sky);
        const accent = distinct(wear.top, [pick(brights, own[12]), pick(brights, own[13]), pale], 85);
        return { wear, accent, other: distinct(accent, [pick(brights, own[14]), pale, ink], 85), stage, own: own.slice(15) };
      };
      const cast = (i: number, k: number) => BLOWERS[wrap(i * 3 + j * 7 + k * 5 + Math.floor(scene[4] * BLOWERS.length), BLOWERS.length)];

      // ── Those who stand behind the wall
      for (const { x, kind, own, i } of slots) {
        if (kind === 'lift') continue;
        const bang = own[1] < trouble * 0.52;
        const stage: Stage = bang ? 'bang' : kind === 'pair' || own[2] < blowing ? 'blow' : 'chew';
        const gum = tonedGum(own[3]);
        pen.at(x, edge, B, (p) => {
          if (stage === 'bang') {
            bangStar(p, near(look, 48, 0.8), 0, -0.4, kind === 'pair' ? 0.6 : 0.46, own[4]);
            bangStar(p, pale, 0, -0.4, kind === 'pair' ? 0.48 : 0.36, own[4] + 0.1);
          }
          const seats = kind === 'pair' ? [-0.4, 0.4] : [0];
          seats.forEach((sx, k) => p.at(sx, 0, 1, (q) => {
            cast(i, k)(q, castOf(own.slice(6 + k * 22), stage));
            if (stage === 'bang') splat(q, gum, own.slice(50 + k));
            else if (stage === 'chew') chewing(q, gum, own.slice(50));
          }, kind === 'pair' && stage === 'blow' ? -Math.sign(sx) * 0.08 : 0));
        }, 0, false, 0.011);
      }

      // ── Wall with old gum stuck to it
      const stone = toned(look, brights[wrap(j * 2 + 3 + Math.floor(scene[1] * 7), brights.length)], night ? 0.4 : 0.6);
      pen.flat(stone, -w, edge, w * 2, top + rowH - edge);
      const brick = B * 0.17;
      for (let row = 0; row < 3; row++) for (let i = Math.floor(-w / brick) - 1; i * brick < w; i++) pen.flat(light(look, stone, 0.14 + (wrap(i * 7 + row * 3 + j, 5) === 0 ? 0.12 : 0)), (i + (row % 2) / 2 + 0.03) * brick, edge + B * (0.05 + row * 0.07), brick * 0.93, B * 0.058, B * 0.008);
      pen.box(light(look, stone, 0.45), -w - 0.1, edge - B * 0.012, w * 2 + 0.2, B * 0.045, 0, 0.005);
      for (const { x, own } of slots) for (const k of [0, 1]) pen.ball(tonedGum(own[52 + k]), x + (own[54 + k] - 0.5) * pitch, edge + B * (0.08 + own[56 + k] * 0.1), B * 0.018, B * 0.014, 0, 0.004);

      // ── Hands lie on the wall and bubbles hang over it
      for (const { x, kind, own, i } of slots) {
        const gum = tonedGum(own[3]);
        const bang = own[1] < trouble * 0.52;
        const small = own[4] < 0.3;
        if (kind === 'lift') {
          // Off the ground: the bubble carries the blower away.
          pen.at(x, edge - B * 0.1, B, (p) => {
            const r = 0.25 * Math.min(1.12, swell);
            const wear = wearOf(look, own.slice(8), sky);
            for (const s of [-1, 1]) p.line(night ? light(look, sky, 0.6) : pale, 0.013, [s * 0.16, -0.02], [s * 0.16, 0.05]);
            p.at(0, 0, 0.56, (q) => drawPerson(q, { ...wear, child: true }, {
              hip: [0, -0.4],
              neck: [0, -0.72],
              legs: [[[-0.1, -0.22], [-0.2, -0.06]], [[0.12, -0.24], [0.08, -0.03]]],
              arms: [[[-0.2, -0.76], [-0.3, -0.64]], [[0.2, -0.76], [0.31, -0.66]]],
              face: 0,
            }, { mood: 'open' }), own[5] * 0.3 - 0.15, false, 0.02);
            gumBubble(p, gum, 0.02, -0.5 - r, r, [[0.0, -0.45]]);
          }, 0, own[6] < 0.5, 0.011);
          continue;
        }
        if (bang || (kind === 'one' && own[2] >= blowing)) continue;
        pen.at(x, edge, B, (p) => {
          if (kind === 'pair') {
            const r = 0.27 * swell;
            gumBubble(p, gum, 0, -0.27, r, [[-0.36, -0.32], [0.36, -0.32]]);
          } else {
            const r = (small ? 0.12 + own[5] * 0.04 : 0.2 + own[5] * 0.07) * swell;
            const lean = (own[57] - 0.5) * 1.5;
            gumBubble(p, gum, MOUTH[0] + Math.sin(lean) * r * 0.9, MOUTH[1] + Math.cos(lean) * r * 0.86, r, [MOUTH], wrap(i + j, 5) === 2);
          }
        }, 0, false, 0.011);
      }

      // ── Pigeons
      for (const { x, own, i, kind } of slots) if (kind !== 'pair' && own[58] < 0.62) pen.at(x + pitch * 0.5, edge, B * 0.2, (p) => helper(p, wrap(i + j * 2, 4), own[59] < 0.6 ? lerpColor(ink, pale, 0.6) : own[59] < 0.8 ? pale : lerpColor(ink, pale, 0.4), pick(brights, own[53]), own), 0, own[55] < 0.5, 0.045);
    }
    ctx.restore();
  },
};
