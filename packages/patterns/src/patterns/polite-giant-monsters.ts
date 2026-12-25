import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'monsterSize', label: 'Monster Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cityScale', label: 'City Scale', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'politeness', label: 'Politeness', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

const STAND: Stance = {
  hip: [0, -0.46],
  neck: [0, -0.78],
  legs: [[[-0.045, -0.24], [-0.05, -0.036]], [[0.045, -0.24], [0.05, -0.036]]],
  arms: [[[-0.14, -0.62], [-0.1, -0.47]], [[0.14, -0.62], [0.1, -0.47]]],
  face: 0,
};

/** A stance made from another one */
const posed = (base: Stance, change: Partial<Stance>): Stance => ({ ...base, ...change });
// ── Manga tools ─────────

/** Screen tone: dots on a slanted grid that shrink along a direction. `gap` never gets smaller than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: readonly [number, number, number, number], full: (x: number, y: number) => number, gap = 0.022) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.6 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.62, full(x, y)) * step;
    if (r < step * 0.08) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}
/** Lines that rush towards one place, and leave it free */
function focusLines(pen: Pen, color: string, x: number, y: number, free: number, own: number) {
  pen.form(color, (c) => {
    for (let i = 0; i < 64; i++) {
      const chance = (own + i * 0.618) % 1;
      const a = ((i + chance * 0.6) / 64) * TAU;
      const from = free * (1 + chance * 0.55);
      c.moveTo(...polar(from, a, x, y));
      c.lineTo(...polar(2.4, a - 0.006 - chance * 0.012, x, y));
      c.lineTo(...polar(2.4, a + 0.006 + chance * 0.012, x, y));
      c.closePath();
    }
  }, 0);
}
type Icon = 'heart' | 'dots' | 'flower' | 'note';
/** Balloons hold a picture and never a word. */
function balloon(pen: Pen, x: number, y: number, size: number, tail: Dot, icon: Icon) {
  const { look } = pen;
  pen.form(look.pale, (c) => {
    const turn = Math.atan2(tail[1] - y, tail[0] - x);
    c.ellipse(x, y, size * 1.25, size, 0, turn + 0.22, turn + TAU - 0.22);
    c.lineTo(...tail);
    c.closePath();
  }, 0.011, look.ink);
  if (icon === 'heart') heart(pen, near(look, 352, 0.56), x, y, size * 0.4);
  else if (icon === 'dots') for (const k of [-1, 0, 1]) pen.disc(look.ink, x + k * size * 0.45, y, size * 0.13);
  else if (icon === 'note') {
    pen.disc(look.ink, x - size * 0.2, y + size * 0.3, size * 0.2, size * 0.15, -0.4);
    pen.curve(look.ink, size * 0.1, [[x - size * 0.03, y + size * 0.28], [x - size * 0.03, y - size * 0.45], [x + size * 0.3, y - size * 0.2]]);
  } else {
    pen.curve(near(look, 130, 0.46), size * 0.1, [[x - size * 0.3, y + size * 0.6], [x - size * 0.1, y - size * 0.1], [x + size * 0.25, y - size * 0.1]]);
    for (let k = 0; k < 5; k++) pen.disc(near(look, 340, 0.6), ...polar(size * 0.2, k * 1.257, x + size * 0.32, y), size * 0.15);
    pen.disc(near(look, 48, 0.8), x + size * 0.32, y, size * 0.11);
  }
}
const heart = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
}, 0.008);
const sweat = (pen: Pen, x: number, y: number, r: number) => pen.form(light(pen.look, near(pen.look, 205, 0.66), 0.35), (c) => {
  c.moveTo(x, y - r * 1.6);
  c.bezierCurveTo(x + r * 0.5, y - r * 0.6, x + r, y - r * 0.1, x + r * 0.8, y + r * 0.4);
  c.arc(x, y + r * 0.3, r * 0.8, 0.1, Math.PI - 0.1);
  c.bezierCurveTo(x - r, y - r * 0.1, x - r * 0.5, y - r * 0.6, x, y - r * 1.6);
}, 0.008);

// ── Giants ─────────

type Face = 'calm' | 'happy' | 'sorry';
interface Skin {
  main: string;
  trim: string;
  soft: string;
  face: Face;
  /** Where the eyes look, -1 to 1 */
  gaze: Dot;
}
interface Giant {
  hue: number;
  level: number;
  shoulders: readonly [Dot, Dot];
  arm: readonly [number, number, number];
  hand: 'paw' | 'claw' | 'leaf';
  /** Highest point of the head, for balloons */
  top: Dot;
  draw: (pen: Pen, skin: Skin) => void;
}

/** Big gentle manga eyes, blushing cheeks, a small mouth */
function gentleFace(pen: Pen, x: number, y: number, size: number, { face, gaze, main }: Skin, eyes: readonly number[] = [-1, 1]) {
  const { look } = pen;
  const line = contrastRatio(main, look.ink) >= 1.8 ? look.ink : look.pale;
  for (const s of eyes) {
    const ex = x + s * size;
    if (face === 'calm') {
      pen.ball(look.pale, ex, y, size * 0.42, size * 0.5, 0, 0.011);
      pen.disc(look.ink, ex + gaze[0] * size * 0.16, y + gaze[1] * size * 0.16, size * 0.27, size * 0.34);
      pen.disc(look.pale, ex + gaze[0] * size * 0.16 - size * 0.1, y + gaze[1] * size * 0.16 - size * 0.14, size * 0.1);
    } else if (face === 'happy') pen.arc(line, 0.014, ex, y + size * 0.2, size * 0.36, Math.PI * 1.1, Math.PI * 1.9);
    else pen.line(line, 0.014, [ex - size * 0.36, y + s * size * 0.16], [ex + size * 0.36, y - s * size * 0.16]);
  }
  const blush = near(look, 5, 0.6);
  const far = Math.max(...eyes) + 0.55;
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(blush, 0.009, [x + s * size * far + k * size * 0.17 - size * 0.06, y + size * 0.75], [x + s * size * far + k * size * 0.17 + size * 0.06, y + size * 0.5]);
  if (face === 'sorry') pen.curve(line, 0.012, [-2, -1, 0, 1, 2].map((k): Dot => [x + k * size * 0.17, y + size * (0.95 + (k % 2 ? -0.07 : 0.05))]));
  else pen.arc(line, 0.012, x, y + size * 0.66, size * 0.32, 0.15 * Math.PI, 0.85 * Math.PI);
}
/** Body with a tone in the shade */
function flesh(pen: Pen, color: string, trace: (ctx: Ctx) => void, box: readonly [number, number, number, number], marks?: () => void) {
  pen.form(color, trace, 0.016, pen.look.ink);
  pen.clip(trace, () => {
    marks?.();
    const [x0, , x1] = box;
    screenTone(pen, withAlpha(deep(pen.look, color, 0.6), 0.6), box, (x, y) => ((x - x0) / (x1 - x0) - 0.42) * 0.95 + (y - box[1]) * 0.16);
  });
}
const feet = (pen: Pen, color: string, xs: readonly number[], up: number, wide: number, toe?: string) => {
  for (const x of xs) {
    pen.limb(color, [[x * 0.86, -up], [x, -0.05]], [wide, wide * 0.92]);
    pen.blob(color, [[x - wide * 1.35, 0.005], [x - wide * 1.2, -0.065], [x, -0.09], [x + wide * 1.2, -0.065], [x + wide * 1.35, 0.005]]);
    for (const k of [-0.6, 0, 0.6]) pen.disc(toe ?? pen.look.pale, x + k * wide * 1.3, -0.012, wide * 0.26, 0.017);
  }
};

const GIANTS: readonly Giant[] = [
  // Shaggy, three eyes, one horn, a very small hat
  {
    hue: 275,
    level: 0.5,
    shoulders: [[-0.24, -0.5], [0.24, -0.5]],
    arm: [0.062, 0.056, 0.05],
    hand: 'paw',
    top: [0, -0.95],
    draw: (pen, skin) => {
      const { main, trim, soft } = skin;
      feet(pen, main, [-0.13, 0.13], 0.2, 0.066);
      const fur: Dot[] = Array.from({ length: 52 }, (_, i): Dot => polar(i % 2 ? 1 : 1.12 + ((i * 0.377) % 1) * 0.08, (i / 52) * TAU)).map(([x, y]): Dot => [x * 0.27 * (1 - y * -0.12), -0.5 + y * 0.36]);
      flesh(pen, main, (c) => {
        fur.forEach(([x, y]) => c.lineTo(x, y));
        c.closePath();
      }, [-0.35, -0.95, 0.35, -0.08], () => {
        for (let j = 0; j < 5; j++) for (let i = 0; i < 6; i++) pen.curve(deep(pen.look, main, 0.4), 0.009, [[-0.26 + i * 0.1 + (j % 2) * 0.05, -0.42 + j * 0.08], [-0.24 + i * 0.1 + (j % 2) * 0.05, -0.39 + j * 0.08], [-0.21 + i * 0.1 + (j % 2) * 0.05, -0.42 + j * 0.08]]);
      });
      pen.limb(soft, [[0.12, -0.84], [0.19, -0.94], [0.16, -1.04]], [0.036, 0.026, 0.005]);
      pen.at(-0.08, -0.86, 1.1, (p) => {
        p.form(trim, (c) => {
          c.moveTo(-0.06, 0);
          c.bezierCurveTo(-0.06, -0.09, 0.06, -0.09, 0.06, 0);
          c.closePath();
        });
        p.limb(trim, [[-0.09, 0], [0.09, 0]], [0.012, 0.012]);
      }, -0.15);
      gentleFace(pen, 0, -0.63, 0.08, skin, [-1.25, 0, 1.25]);
    },
  },
  // Long neck, snail house with a tree on it
  {
    hue: 40,
    level: 0.68,
    shoulders: [[0.1, -0.45], [0.27, -0.45]],
    arm: [0.042, 0.038, 0.034],
    hand: 'paw',
    top: [0.2, -1.02],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, trim, soft } = skin;
      pen.blob(main, [[-0.5, 0.005], [-0.34, -0.1], [0.1, -0.14], [0.3, -0.1], [0.38, 0.005]]);
      flesh(pen, trim, (c) => c.ellipse(-0.17, -0.31, 0.27, 0.27, 0, 0, TAU), [-0.44, -0.58, 0.1, -0.04]);
      pen.curve(deep(look, trim, 0.6), 0.02, Array.from({ length: 22 }, (_, k) => polar(0.22 - k * 0.0098, 0.6 - k * 0.55, -0.17, -0.31)));
      pen.line(near(look, 28, 0.36), 0.026, [-0.2, -0.57], [-0.2, -0.68]);
      for (const [x, y, r] of [[-0.26, -0.7, 0.06], [-0.14, -0.71, 0.06], [-0.2, -0.77, 0.07]]) pen.ball(near(look, 130, 0.5), x, y, r);
      const neck: Dot[] = [[0.12, -0.08], [0.11, -0.4], [0.13, -0.78], [0.25, -0.78], [0.27, -0.4], [0.31, -0.08]];
      flesh(pen, main, (c) => traceSmooth(c, neck), [0.05, -0.85, 0.36, 0], () => {
        for (const [x, y, r] of [[0.15, -0.6, 0.034], [0.23, -0.52, 0.03], [0.16, -0.42, 0.036], [0.25, -0.34, 0.04], [0.15, -0.24, 0.04], [0.23, -0.68, 0.026]]) pen.disc(trim, x, y, r, r * 1.2);
      });
      for (const s of [-1, 1]) {
        pen.limb(main, [[0.2 + s * 0.045, -0.92], [0.2 + s * 0.06, -1.02]], [0.014, 0.012]);
        pen.ball(trim, 0.2 + s * 0.06, -1.03, 0.024);
        pen.blob(soft, [[0.2 + s * 0.1, -0.87], [0.2 + s * 0.2, -0.94], [0.2 + s * 0.19, -0.85]]);
      }
      pen.ball(main, 0.2, -0.84, 0.13, 0.105, 0, 0.016);
      gentleFace(pen, 0.2, -0.87, 0.058, skin);
    },
  },
  // Made of house bricks, with moss
  {
    hue: 18,
    level: 0.56,
    shoulders: [[-0.24, -0.58], [0.24, -0.58]],
    arm: [0.06, 0.056, 0.056],
    hand: 'paw',
    top: [0, -1.0],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, soft } = skin;
      const moss = near(look, 125, 0.48);
      const block = (x: number, y: number, bw: number, bh: number) => {
        flesh(pen, main, (c) => c.roundRect(x, y, bw, bh, 0.03), [x, y, x + bw, y + bh], () => {
          for (let j = 0; j * 0.055 < bh; j++) {
            pen.line(soft, 0.008, [x, y + j * 0.055], [x + bw, y + j * 0.055]);
            for (let i = 0; i * 0.11 < bw + 0.1; i++) pen.line(soft, 0.008, [x + (i + (j % 2) / 2) * 0.11, y + j * 0.055], [x + (i + (j % 2) / 2) * 0.11, y + (j + 1) * 0.055]);
          }
        });
      };
      for (const s of [-1, 1]) block(s * 0.12 - 0.075, -0.2, 0.15, 0.2);
      block(-0.25, -0.63, 0.5, 0.45);
      block(-0.17, -0.92, 0.34, 0.3);
      pen.poly(moss, [[-0.19, -0.9], [-0.19, -0.95], [0.19, -0.95], [0.19, -0.88], [0.13, -0.85], [0.08, -0.89], [0.02, -0.86], [-0.05, -0.89], [-0.12, -0.84]]);
      for (const [x, k] of [[-0.09, 352], [0.0, 48], [0.1, 275]]) {
        pen.line(moss, 0.012, [x, -0.94], [x, -1.0]);
        pen.ball(near(look, k, 0.62), x, -1.02, 0.026);
      }
      pen.poly(moss, [[-0.27, -0.62], [-0.1, -0.64], [-0.14, -0.57], [-0.2, -0.59], [-0.24, -0.53]]);
      pen.box(near(look, 48, 0.82), -0.05, -0.42, 0.1, 0.12, [0.05, 0.05, 0, 0], 0.01);
      gentleFace(pen, 0, -0.78, 0.075, skin);
    },
  },
  // Pudding with a cherry; fish live in it
  {
    hue: 345,
    level: 0.62,
    shoulders: [[-0.27, -0.44], [0.27, -0.44]],
    arm: [0.05, 0.046, 0.044],
    hand: 'paw',
    top: [0, -0.98],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, trim } = skin;
      feet(pen, main, [-0.15, 0.15], 0.16, 0.06);
      const jelly: Dot[] = [[-0.33, -0.1], [-0.31, -0.42], [-0.2, -0.78], [0, -0.83], [0.2, -0.78], [0.31, -0.42], [0.33, -0.1], [0, -0.05]];
      flesh(pen, light(look, main, 0.22), (c) => traceSmooth(c, jelly), [-0.35, -0.85, 0.35, -0.04], () => {
        for (const [x, y, hue, s] of [[-0.17, -0.25, 40, 1], [0.15, -0.19, 200, -1], [0.02, -0.33, 130, 1]]) pen.at(x, y, 1, (p) => {
          p.poly(near(look, hue, 0.56), [[-0.05, 0], [-0.1, -0.035], [-0.1, 0.035]], 0.006);
          p.ball(near(look, hue, 0.56), 0, 0, 0.06, 0.034, 0, 0.006);
          p.disc(look.ink, 0.03, -0.008, 0.008);
        }, 0, s < 0);
        for (const [x, y, r] of [[-0.22, -0.45, 0.02], [0.2, -0.36, 0.026], [0.1, -0.28, 0.014], [-0.08, -0.16, 0.018]]) pen.stroke(look.pale, 0.007, (c) => c.arc(x, y, r, 0, TAU));
      });
      // Caramel
      pen.form(trim, (c) => {
        c.moveTo(-0.215, -0.72);
        c.quadraticCurveTo(-0.17, -0.86, 0, -0.85);
        c.quadraticCurveTo(0.17, -0.86, 0.215, -0.72);
        for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.18 - i * 0.072, -0.64 - (i % 2) * 0.05, 0.143 - i * 0.072, -0.73);
        c.closePath();
      }, 0.014, look.ink);
      pen.curve(look.ink, 0.012, [[0, -0.92], [0.02, -0.98], [0.08, -1.0]]);
      pen.ball(near(look, 4, 0.5), 0, -0.88, 0.05);
      pen.disc(look.pale, -0.016, -0.898, 0.012);
      pen.curve(withAlpha(look.pale, 0.85), 0.022, [[-0.25, -0.5], [-0.27, -0.36], [-0.275, -0.24]]);
      gentleFace(pen, 0, -0.52, 0.085, skin);
    },
  },
  // Spiny ball with a cork on every spine, so nobody gets hurt
  {
    hue: 225,
    level: 0.46,
    shoulders: [[-0.22, -0.42], [0.22, -0.42]],
    arm: [0.04, 0.036, 0.032],
    hand: 'paw',
    top: [0, -0.98],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, trim, soft } = skin;
      const cork = near(look, 34, 0.66);
      for (const s of [-1, 1]) {
        pen.limb(main, [[s * 0.1, -0.24], [s * 0.11, -0.08]], [0.034, 0.03]);
        pen.blob(trim, [[s * 0.11 - 0.055, 0.005], [s * 0.11 - 0.05, -0.12], [s * 0.11 + 0.05, -0.12], [s * 0.11 + 0.055, -0.05], [s * 0.11 + 0.055 + s * 0.05, 0.005]]);
      }
      for (let ring = 0; ring < 2; ring++) for (let i = 0; i < 15; i++) {
        const a = ((i + ring * 0.5) / 15) * TAU;
        if (Math.sin(a) > 0.86) continue;
        const far = ring ? 0.44 : 0.39;
        const [ax, ay] = polar(0.24, a - 0.09, 0, -0.52);
        const [bx, by] = polar(0.24, a + 0.09, 0, -0.52);
        pen.poly(ring ? main : deep(look, main, 0.25), [[ax, ay], polar(far, a, 0, -0.52), [bx, by]], 0.01);
        pen.at(...polar(far - 0.012, a, 0, -0.52), 1, (p) => p.box(cork, -0.022, -0.02, 0.05, 0.04, 0.01, 0.008), a);
      }
      flesh(pen, main, (c) => c.arc(0, -0.52, 0.27, 0, TAU), [-0.27, -0.8, 0.27, -0.24]);
      pen.disc(soft, 0, -0.38, 0.15, 0.1);
      for (const s of [-1, 1]) pen.poly(trim, [[0, -0.32], [s * 0.09, -0.37], [s * 0.09, -0.27]], 0.01);
      pen.ball(trim, 0, -0.32, 0.024, 0.024, 0, 0.01);
      gentleFace(pen, 0, -0.56, 0.09, skin);
    },
  },
  // Frilled gills and a curled tail
  {
    hue: 8,
    level: 0.66,
    shoulders: [[-0.15, -0.5], [0.15, -0.5]],
    arm: [0.045, 0.04, 0.036],
    hand: 'paw',
    top: [0, -1.0],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, trim, soft } = skin;
      pen.limb(main, [[0.08, -0.14], [0.3, -0.06], [0.46, -0.14], [0.42, -0.28], [0.32, -0.26]], [0.09, 0.07, 0.05, 0.034, 0.012]);
      feet(pen, main, [-0.12, 0.12], 0.2, 0.058, trim);
      for (const s of [-1, 1]) for (const [k, a] of [[0, -0.75], [1, -0.2], [2, 0.35]]) {
        const tip = polar(0.42 - k * 0.02, s > 0 ? a : Math.PI - a, 0, -0.76);
        pen.limb(trim, [[s * 0.2, -0.78 + k * 0.04], between([s * 0.2, -0.78], tip, 0.55), tip], [0.03, 0.026, 0.012]);
        for (const t of [0.35, 0.55, 0.75, 0.95]) {
          const at = between([s * 0.2, -0.78 + k * 0.04], tip, t);
          pen.ball(trim, at[0], at[1] + 0.024, 0.017, 0.026, 0, 0.007);
        }
      }
      flesh(pen, main, (c) => traceSmooth(c, [[-0.16, -0.62], [-0.2, -0.3], [-0.15, -0.1], [0.15, -0.1], [0.2, -0.3], [0.16, -0.62]]), [-0.2, -0.66, 0.2, -0.08], () => pen.disc(soft, 0, -0.3, 0.11, 0.19));
      pen.ball(main, 0, -0.76, 0.27, 0.18, 0, 0.016);
      for (const [x, y] of [[-0.14, -0.88], [0.1, -0.9], [0.02, -0.86]]) pen.disc(trim, x, y, 0.016, 0.012);
      gentleFace(pen, 0, -0.78, 0.11, skin);
    },
  },
  // Two heads that agree with each other
  {
    hue: 175,
    level: 0.58,
    shoulders: [[-0.24, -0.4], [0.24, -0.4]],
    arm: [0.05, 0.044, 0.04],
    hand: 'paw',
    top: [0.16, -1.0],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, trim, soft } = skin;
      feet(pen, soft, [-0.14, 0.14], 0.16, 0.05, look.ink);
      const wool: Dot[] = Array.from({ length: 13 }, (_, i) => polar(1, (i / 13) * TAU)).map(([x, y]): Dot => [x * 0.27, -0.3 + y * 0.2]);
      flesh(pen, main, (c) => {
        wool.forEach(([x, y], i) => {
          const [nx, ny] = wool[(i + 1) % 13];
          if (i === 0) c.moveTo(x, y);
          c.quadraticCurveTo((x + nx) * 0.66, -0.3 + ((y + ny) / 2 + 0.3) * 1.4, nx, ny);
        });
        c.closePath();
      }, [-0.35, -0.58, 0.35, -0.02]);
      for (const s of [-1, 1]) {
        const x = s * 0.17;
        flesh(pen, main, (c) => traceSmooth(c, [[s * 0.03, -0.38], [x - 0.055, -0.76], [x + 0.055, -0.76], [s * 0.2, -0.38], [s * 0.12, -0.34]]), [x - 0.12, -0.8, x + 0.12, -0.3]);
        for (const k of [-1, 1]) pen.blob(soft, [[x + k * 0.04, -0.9], [x + k * 0.1, -1.05], [x + k * 0.1, -0.88]]);
        for (const [dx, dy] of [[-0.04, -0.93], [0.03, -0.94], [0, -0.97]]) pen.ball(main, x + dx, dy, 0.044);
        pen.ball(soft, x, -0.82, 0.095, 0.11, 0, 0.014);
        pen.disc(light(look, soft, 0.5), x, -0.765, 0.05, 0.036);
        gentleFace(pen, x, -0.85, 0.045, { ...skin, main: soft, gaze: [skin.gaze[0] || -s * 0.8, skin.gaze[1]] });
      }
      // One scarf for both
      pen.limb(trim, [[-0.1, -0.56], [0, -0.47], [0.1, -0.56]], [0.03, 0.034, 0.03]);
      for (const s of [-1, 1]) pen.limb(trim, [[s * 0.085, -0.62], [s * 0.15, -0.585], [s * 0.225, -0.62]], [0.03, 0.034, 0.03]);
      pen.limb(trim, [[0.02, -0.48], [0.06, -0.34], [0.03, -0.26]], [0.03, 0.034, 0.036]);
      for (const y of [-0.34, -0.29]) pen.line(look.pale, 0.012, [0.02, y], [0.085, y - 0.004]);
    },
  },
  // Shell, feelers, pincers and an apron
  {
    hue: 14,
    level: 0.5,
    shoulders: [[-0.19, -0.56], [0.19, -0.56]],
    arm: [0.04, 0.036, 0.034],
    hand: 'claw',
    top: [0, -0.96],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, trim } = skin;
      for (const s of [-1, 1]) {
        pen.curve(main, 0.016, [[s * 0.06, -0.86], [s * 0.2, -1.04], [s * 0.42, -1.0], [s * 0.54, -0.82]]);
        for (let k = 0; k < 3; k++) pen.limb(main, [[s * 0.15, -0.24 - k * 0.09], [s * (0.3 - k * 0.02), -0.26 - k * 0.09], [s * (0.33 - k * 0.02), -0.12 - k * 0.09]], [0.022, 0.018, 0.01]);
      }
      feet(pen, main, [-0.1, 0.1], 0.16, 0.05);
      for (let k = 4; k >= 0; k--) flesh(pen, main, (c) => c.ellipse(0, -0.16 - k * 0.1, 0.15 + k * 0.015, 0.085, 0, 0, TAU), [-0.24, -0.26 - k * 0.1, 0.24, -0.06 - k * 0.1]);
      flesh(pen, main, (c) => traceSmooth(c, [[-0.21, -0.6], [-0.19, -0.84], [0, -0.94], [0.19, -0.84], [0.21, -0.6], [0, -0.53]]), [-0.22, -0.95, 0.22, -0.52]);
      pen.form(trim, (c) => {
        c.moveTo(-0.09, -0.5);
        c.lineTo(0.09, -0.5);
        c.lineTo(0.15, -0.2);
        for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.12 - i * 0.06, -0.14, 0.09 - i * 0.06, -0.2);
        c.closePath();
      }, 0.012, look.ink);
      heart(pen, near(look, 352, 0.6), 0, -0.36, 0.036);
      gentleFace(pen, 0, -0.74, 0.085, skin);
    },
  },
  // A whale on five pairs of small shoes
  {
    hue: 205,
    level: 0.56,
    shoulders: [[-0.24, -0.4], [0.24, -0.4]],
    arm: [0.056, 0.05, 0.05],
    hand: 'leaf',
    top: [0, -0.84],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main, trim, soft } = skin;
      for (let i = 0; i < 6; i++) {
        const x = -0.25 + i * 0.1;
        pen.limb(deep(look, main, 0.2), [[x, -0.2], [x, -0.05]], [0.026, 0.024]);
        pen.blob(i % 2 ? trim : look.pale, [[x - 0.036, 0.004], [x - 0.032, -0.045], [x + 0.02, -0.045], [x + 0.052, 0.004]]);
      }
      pen.limb(main, [[0.24, -0.4], [0.42, -0.5], [0.46, -0.66]], [0.12, 0.06, 0.04]);
      pen.blob(main, [[0.46, -0.66], [0.34, -0.76], [0.36, -0.84], [0.46, -0.76], [0.58, -0.82], [0.57, -0.72]]);
      flesh(pen, main, (c) => traceSmooth(c, [[-0.36, -0.3], [-0.35, -0.6], [-0.12, -0.78], [0.16, -0.74], [0.35, -0.48], [0.3, -0.2], [0, -0.12], [-0.28, -0.16]]), [-0.38, -0.8, 0.38, -0.1], () => {
        pen.blob(soft, [[-0.4, -0.3], [0, -0.36], [0.34, -0.26], [0.3, 0], [-0.36, 0]], 0);
        for (let i = 0; i < 8; i++) pen.curve(deep(look, soft, 0.3), 0.008, [[-0.32 + i * 0.085, -0.32], [-0.3 + i * 0.085, -0.22], [-0.27 + i * 0.075, -0.12]]);
      });
      for (const s of [-1, 1]) for (const k of [1, 2]) pen.curve(light(look, near(look, 200, 0.7), 0.4), 0.016, [[-0.03, -0.78], [-0.03 + s * 0.03 * k, -0.88 - k * 0.02], [-0.03 + s * 0.075 * k, -0.86]]);
      gentleFace(pen, -0.05, -0.54, 0.11, skin);
    },
  },
  // A turnip that went for a walk
  {
    hue: 320,
    level: 0.6,
    shoulders: [[-0.22, -0.42], [0.22, -0.42]],
    arm: [0.034, 0.03, 0.026],
    hand: 'leaf',
    top: [0, -1.0],
    draw: (pen, skin) => {
      const { look } = pen;
      const { main } = skin;
      const green = near(look, 125, 0.5);
      const root = light(look, main, 0.8);
      for (const [x, k] of [[-0.12, -1], [-0.03, -1], [0.06, 1], [0.14, 1]]) pen.limb(root, [[x * 0.7, -0.16], [x, -0.06], [x + k * 0.05, -0.012]], [0.032, 0.022, 0.012]);
      for (const [a, long] of [[-2.35, 0.3], [-0.8, 0.3], [-1.95, 0.36], [-1.2, 0.36], [-1.57, 0.4]]) {
        const [x, y] = polar(long, a, 0, -0.66);
        const side = polar(0.075, a + 1.571);
        pen.blob(green, [[0, -0.68], [x * 0.55 + side[0], -0.66 + (y + 0.66) * 0.55 + side[1]], [x, y], [x * 0.55 - side[0], -0.66 + (y + 0.66) * 0.55 - side[1]]]);
        pen.line(light(look, green, 0.5), 0.01, [0, -0.7], [x * 0.85, -0.66 + (y + 0.66) * 0.85]);
      }
      const bulb: Dot[] = [[-0.05, -0.08], [-0.24, -0.22], [-0.29, -0.46], [-0.16, -0.66], [0, -0.68], [0.16, -0.66], [0.29, -0.46], [0.24, -0.22], [0.05, -0.08]];
      flesh(pen, root, (c) => traceSmooth(c, bulb), [-0.3, -0.7, 0.3, -0.06], () => pen.blob(main, [[-0.34, -0.42], [-0.2, -0.8], [0.2, -0.8], [0.34, -0.42], [0.16, -0.48], [0.05, -0.44], [-0.08, -0.48], [-0.2, -0.43]], 0));
      for (const [x, y] of [[-0.13, -0.18], [0.1, -0.16], [0.02, -0.12]]) pen.curve(deep(look, root, 0.35), 0.008, [[x - 0.04, y], [x, y + 0.012], [x + 0.04, y]]);
      gentleFace(pen, 0, -0.38, 0.09, { ...skin, main: root });
    },
  },
];

// ── City ─────────

interface Town {
  pen: Pen;
  look: Look;
  scale: number;
  tint: (roll: number, level: number) => string;
  roll: (n: number) => number;
}
type Trade = 'none' | 'fish' | 'cup' | 'flower' | 'shoe';

/** One building with its foot at y = 0; signs show things and no letters */
function house(town: Town, x: number, wide: number, tall: number, n: number, trade: Trade = 'none', garden = false) {
  const { pen, look, tint, roll } = town;
  const wall = tint(roll(n), 0.72);
  const lit = near(look, 48, 0.86);
  pen.at(x, 0, 1, (p) => {
    p.box(wall, -wide / 2, -tall, wide, tall);
    const flat = tall > wide * 1.35 || garden;
    if (flat) p.box(deep(look, wall, 0.3), -wide / 2 - 0.006, -tall - 0.012, wide + 0.012, 0.018);
    else {
      p.poly(tint(roll(n + 1), 0.42), [[-wide / 2 - 0.016, -tall], [-wide * 0.3, -tall - wide * 0.4], [wide * 0.3, -tall - wide * 0.4], [wide / 2 + 0.016, -tall]]);
      for (let k = 1; k < 4; k++) p.line(withAlpha(look.ink, 0.35), 0.004, [-wide * 0.5 + k * wide * 0.25, -tall], [-wide * 0.3 + k * wide * 0.15, -tall - wide * 0.4]);
    }
    const cols = Math.max(2, Math.round(wide / 0.045));
    const floors = Math.max(1, Math.floor((tall - 0.05) / 0.055));
    if (p.pixel > 130) for (let j = 0; j < floors; j++) for (let i = 0; i < cols; i++) {
      const on = (roll(n + 2) + i * 0.37 + j * 0.61) % 1 < (look.night ? 0.6 : 0.3);
      p.flat(on ? lit : deep(look, wall, 0.5), -wide / 2 + ((i + 0.24) * wide) / cols, -tall + 0.018 + j * 0.055, (wide / cols) * 0.52, 0.03);
    }
    if (garden) for (let i = 0; i < 5; i++) {
      const [gx, up] = [-wide / 2 + ((i + 0.5) * wide) / 5, 0.024 + ((roll(n + 3) + i * 0.41) % 1) * 0.03];
      p.ball(near(look, 125, 0.5), gx, -tall - up * 0.7, 0.022, up);
      p.disc(near(look, i % 2 ? 352 : 48, 0.7), gx, -tall - up * 1.2, 0.009);
    } else if (flat && roll(n + 4) < 0.5) {
      // Water tank
      p.box(tint(roll(n + 5), 0.56), -wide * 0.2, -tall - 0.062, wide * 0.36, 0.042, 0.01);
      for (const s of [-1, 1]) p.line(look.ink, 0.006, [-wide * 0.02 + s * wide * 0.13, -tall - 0.02], [-wide * 0.02 + s * wide * 0.13, -tall - 0.004]);
    }
    if (trade === 'none') return;
    p.flat(deep(look, wall, 0.7), -wide * 0.4, -0.062, wide * 0.8, 0.062);
    for (let k = 0; k < 6; k++) p.poly(k % 2 ? look.pale : tint(roll(n + 6), 0.5), [[-wide * 0.45 + k * wide * 0.15, -0.085], [-wide * 0.45 + (k + 1) * wide * 0.15, -0.085], [-wide * 0.5 + (k + 1) * wide * 0.167, -0.05], [-wide * 0.5 + k * wide * 0.167, -0.05]], 0.004);
    const [sx, sy] = [wide * 0.5 + 0.028, -tall * 0.66];
    p.ball(look.pale, sx, sy, 0.034);
    const mark = tint(roll(n + 7), 0.42);
    if (trade === 'fish') {
      p.disc(mark, sx + 0.004, sy, 0.017, 0.01);
      p.facet(mark, [sx - 0.01, sy], [sx - 0.023, sy - 0.01], [sx - 0.023, sy + 0.01]);
    } else if (trade === 'cup') {
      p.flat(mark, sx - 0.014, sy - 0.01, 0.024, 0.022, [0, 0, 0.008, 0.008]);
      p.arc(mark, 0.005, sx + 0.012, sy, 0.007, -1.5, 1.5);
    } else if (trade === 'shoe') p.facet(mark, [sx - 0.018, sy - 0.014], [sx - 0.004, sy - 0.014], [sx + 0.004, sy - 0.002], [sx + 0.02, sy + 0.004], [sx + 0.02, sy + 0.012], [sx - 0.018, sy + 0.012]);
    else for (let k = 0; k < 5; k++) p.disc(mark, ...polar(0.012, k * 1.257, sx, sy), 0.008);
  });
}
function car(town: Town, x: number, y: number, n: number, mirror = false) {
  const { pen, look, tint, roll, scale } = town;
  pen.at(x, y, scale, (p) => {
    const paint = tint(roll(n), 0.52);
    p.blob(paint, [[-0.075, -0.012], [-0.078, -0.04], [-0.045, -0.046], [-0.026, -0.076], [0.026, -0.076], [0.046, -0.046], [0.078, -0.036], [0.075, -0.012]]);
    p.facet(light(look, near(look, 200, 0.7), 0.4), [-0.032, -0.046], [-0.018, -0.068], [0.02, -0.068], [0.032, -0.046]);
    for (const s of [-1, 1]) p.ball(look.ink, s * 0.042, -0.012, 0.015, 0.015, 0, 0);
  }, 0, mirror, 0.008);
}
const BOW: Stance = posed(STAND, { hip: [-0.06, -0.46], neck: [0.2, -0.62], arms: [[[0.18, -0.46], [0.12, -0.36]], [[0.2, -0.46], [0.14, -0.36]]], face: 1 });
const HAIL: Stance = posed(STAND, { arms: [[[-0.14, -0.62], [-0.1, -0.47]], [[0.12, -0.92], [0.1, -1.1]]] });
const STEP: Stance = posed(STAND, { legs: [[[-0.03, -0.25], [-0.13, -0.036]], [[0.09, -0.26], [0.12, -0.036]]], face: 1 });
/** Citizens are as tall as a giant's toe. */
function citizen(town: Town, x: number, y: number, n: number, stance: Stance, mirror = false, size = 1) {
  const { pen, look, roll, scale } = town;
  const own = Array.from({ length: 12 }, (_, k) => roll(n + k));
  pen.at(x, y, 0.098 * scale * size, (p) => drawPerson(p, wearOf(look, own, light(look, look.bg, 0.2)), stance), 0, mirror, 0.05);
}
const pole = ({ pen, look }: Town, x: number, tall: number) => {
  const wood = lerpColor(look.ink, look.pale, 0.36);
  pen.box(wood, x - 0.007, -tall, 0.014, tall, 0, 0.006);
  for (const y of [0.92, 0.82]) pen.box(wood, x - 0.05, -tall * y, 0.1, 0.009, 0, 0.006);
  pen.box(lerpColor(look.ink, look.pale, 0.6), x + 0.008, -tall * 0.76, 0.024, 0.045, 0.006, 0.006);
};

/** What the giant does: where its hands go, and the things that are needed for it */
interface Deed {
  face: Face;
  gaze: Dot;
  hands: (giant: Giant, shift: number) => readonly [Dot, Dot];
  /** Leaning, for a bow */
  lean?: number;
  shift?: number;
  focus?: boolean;
  rain?: boolean;
  icon?: Icon;
  behind?: (town: Town) => void;
  /** In front of the giant; hands are where `hands` says */
  before?: (town: Town, hands: readonly [Dot, Dot]) => void;
}
/** A place next to one shoulder of the giant, 0 for the left one */
const byShoulder = ({ shoulders }: Giant, shift: number, k: 0 | 1, x: number, y: number): Dot => [shoulders[k][0] + shift + x, shoulders[k][1] + y];
const beside = (giant: Giant, shift: number): readonly [Dot, Dot] => [byShoulder(giant, shift, 0, -0.08, 0.24), byShoulder(giant, shift, 1, 0.08, 0.24)];

const DEEDS: readonly Deed[] = [
  // Waits at the red light, one hand up as children learn it
  {
    face: 'calm',
    gaze: [1, 0.2],
    shift: -0.14,
    icon: 'dots',
    hands: (g, s) => [beside(g, s)[0], byShoulder(g, s, 1, 0.12, -0.38)],
    before: (town) => {
      const { pen, look } = town;
      pen.box(lerpColor(look.ink, look.pale, 0.3), 0.4, -0.72, 0.026, 0.74, 0.004);
      pen.box(lerpColor(look.ink, look.pale, 0.14), 0.36, -0.94, 0.106, 0.25, 0.03);
      pen.disc(withAlpha(near(look, 5, 0.56), 0.4), 0.413, -0.89, 0.07);
      for (const [k, hue] of [[0, 5], [1, 48], [2, 140]]) pen.disc(k === 0 ? near(look, hue, 0.6) : lerpColor(look.ink, near(look, hue, 0.5), 0.45), 0.413, -0.89 + k * 0.073, 0.028);
      for (let k = 0; k < 6; k++) pen.poly(look.pale, [[-0.2 + k * 0.13, 0.05], [-0.13 + k * 0.13, 0.05], [-0.15 + k * 0.14, 0.13], [-0.23 + k * 0.14, 0.13]], 0);
      for (let k = 0; k < 4; k++) citizen(town, 0.0 + k * 0.13, 0.1, 30 + k * 13, k % 2 ? STEP : HAIL);
      car(town, 0.6, 0.07, 5, true);
    },
  },
  // Holds an umbrella over the school
  {
    face: 'happy',
    gaze: [1, 0.6],
    shift: -0.3,
    rain: true,
    hands: (g, s) => [beside(g, s)[0], [0.34, -0.52]],
    behind: (town) => {
      const { pen, look, tint } = town;
      const wall = tint(0.3, 0.78);
      pen.box(wall, 0.1, -0.2, 0.52, 0.2);
      pen.box(wall, 0.29, -0.32, 0.14, 0.32);
      pen.poly(tint(0.1, 0.44), [[0.27, -0.32], [0.36, -0.4], [0.45, -0.32]]);
      pen.ball(look.pale, 0.36, -0.27, 0.036);
      pen.line(look.ink, 0.008, [0.36, -0.295], [0.36, -0.27], [0.378, -0.262]);
      for (const x of [0.13, 0.2, 0.46, 0.53]) for (const y of [-0.17, -0.1]) pen.flat(near(look, 48, 0.86), x, y, 0.05, 0.04);
      pen.flat(deep(look, wall, 0.6), 0.335, -0.09, 0.05, 0.09);
      for (let k = 0; k < 5; k++) citizen(town, 0.14 + k * 0.1, 0.03 + (k % 2) * 0.03, 40 + k * 13, k % 2 ? HAIL : STAND, false, 0.85);
    },
    before: ({ pen, look, tint }, [, [hx, hy]]) => {
      const cloth = tint(0.75, 0.52);
      pen.line(near(look, 28, 0.36), 0.02, [hx, hy + 0.06], [hx + 0.02, -0.98]);
      pen.form(cloth, (c) => {
        c.moveTo(hx - 0.4, -0.68);
        c.bezierCurveTo(hx - 0.34, -1.08, hx + 0.38, -1.08, hx + 0.44, -0.68);
        for (let k = 0; k < 6; k++) c.quadraticCurveTo(hx + 0.37 - k * 0.14, -0.75, hx + 0.3 - k * 0.14, -0.68);
        c.closePath();
      }, 0.016, look.ink);
      for (const k of [-0.26, -0.12, 0.02, 0.16, 0.3]) pen.curve(deep(look, cloth, 0.5), 0.008, [[hx + 0.02, -0.98], [hx + k * 0.8, -0.86], [hx + k, -0.7]]);
    },
  },
  // Waters the gardens on the roofs
  {
    face: 'happy',
    gaze: [1, 0.8],
    shift: -0.24,
    icon: 'note',
    hands: (g, s) => [beside(g, s)[0], [0.18, -0.66]],
    behind: (town) => {
      house(town, 0.32, 0.16, 0.36, 12, 'none', true);
      house(town, 0.5, 0.17, 0.28, 13, 'flower', true);
      house(town, 0.68, 0.15, 0.4, 14, 'none', true);
    },
    before: ({ pen, look, tint }, [, [hx, hy]]) => pen.at(hx, hy, 1, (p) => {
      const can = tint(0.55, 0.56);
      p.stroke(can, 0.02, (c) => c.arc(0.0, 0.0, 0.085, 2.4, 6.0));
      p.limb(can, [[0.1, 0.05], [0.2, -0.02], [0.24, -0.05]], [0.018, 0.015, 0.014]);
      p.poly(can, [[0.23, -0.09], [0.28, -0.05], [0.24, -0.02]]);
      p.box(can, -0.07, -0.02, 0.18, 0.14, 0.02);
      for (let k = 0; k < 5; k++) for (let i = 0; i < 4; i++) p.line(near(look, 205, 0.6), 0.01, [0.27 + k * 0.034 * (1 + i * 0.35), -0.02 + i * 0.075 + (k % 2) * 0.02], [0.275 + k * 0.034 * (1.1 + i * 0.35), 0.01 + i * 0.075 + (k % 2) * 0.02]);
    }, 0.16),
  },
  // Buys a very small ice cream
  {
    face: 'happy',
    gaze: [0.3, 1],
    shift: -0.12,
    icon: 'heart',
    hands: (g, s) => [beside(g, s)[0], byShoulder(g, s, 1, 0.09, -0.04)],
    before: (town, [, [hx, hy]]) => {
      const { pen, look, tint, scale } = town;
      pen.at(hx + 0.012, hy - 0.05, 1, (p) => {
        p.poly(near(look, 32, 0.62), [[-0.02, 0], [0.02, 0], [0, 0.05]], 0.007);
        p.ball(near(look, 345, 0.66), 0, -0.012, 0.024, 0.024, 0, 0.007);
        p.ball(look.pale, 0, -0.042, 0.019, 0.019, 0, 0.007);
        for (let k = 0; k < 6; k++) p.line(near(look, 48, 0.8), 0.009, polar(0.065, k * 1.047, 0, -0.02), polar(0.09, k * 1.047, 0, -0.02));
      });
      pen.at(0.44, 0.05, scale, (p) => {
        // Ice-cream cart
        p.box(tint(0.2, 0.6), -0.1, -0.11, 0.2, 0.09, 0.01);
        for (const s of [-1, 1]) p.ball(look.ink, s * 0.06, -0.012, 0.022, 0.022, 0, 0);
        for (const s of [-1, 1]) p.line(look.ink, 0.007, [s * 0.085, -0.11], [s * 0.085, -0.21]);
        for (let k = 0; k < 6; k++) p.poly(k % 2 ? look.pale : near(look, 345, 0.6), [[-0.09 + k * 0.03, -0.25], [-0.06 + k * 0.03, -0.25], [-0.08 + (k + 1) * 0.04 - 0.04, -0.2], [-0.12 + k * 0.04, -0.2]], 0.004);
        p.ball(near(look, 345, 0.66), 0, -0.275, 0.026, 0.026, 0, 0.006);
      });
      citizen(town, 0.44, -0.0, 60, HAIL);
      for (let k = 0; k < 3; k++) citizen(town, 0.6 + k * 0.075, 0.08, 73 + k * 13, STAND, true);
    },
  },
  // Says sorry to a tower that is a little bent now
  {
    face: 'sorry',
    gaze: [1, 1],
    shift: -0.24,
    lean: 0.2,
    focus: true,
    icon: 'flower',
    hands: () => [[0.05, -0.42], [0.09, -0.42]],
    behind: ({ pen, look }) => {
      const steel = near(look, 14, 0.5);
      const at = (t: number, s: number): Dot => [0.44 + s * 0.13 * (1 - t) ** 1.5 + s * 0.014 + (t > 0.62 ? (t - 0.62) * 0.5 : 0), -t * 0.86];
      for (const s of [-1, 1]) pen.line(steel, 0.02, ...Array.from({ length: 9 }, (_, k) => at(k / 8, s)));
      for (let k = 0; k < 8; k++) {
        pen.line(steel, 0.01, at(k / 8, -1), at((k + 1) / 8, 1));
        pen.line(steel, 0.01, at(k / 8, 1), at((k + 1) / 8, -1));
      }
      pen.box(look.pale, at(0.4, -1)[0] - 0.02, -0.38, at(0.4, 1)[0] - at(0.4, -1)[0] + 0.04, 0.04, 0.006);
      pen.box(near(look, 46, 0.74), 0.5, -0.63, 0.1, 0.05, 0.008);
    },
    before: (town) => {
      const { pen } = town;
      for (const [x, y] of [[-0.36, -1.0], [-0.44, -0.86], [0.1, -1.04]]) sweat(pen, x, y, 0.03);
      for (let k = 0; k < 4; k++) citizen(town, 0.24 + k * 0.12, 0.09, 80 + k * 13, BOW, true);
    },
  },
  // On tiptoe between the houses, because the little ones sleep
  {
    face: 'calm',
    gaze: [0, 1],
    shift: 0,
    icon: 'dots',
    hands: (g, s) => [byShoulder(g, s, 0, -0.2, -0.07), byShoulder(g, s, 1, 0.2, -0.07)],
    before: (town) => {
      house(town, -0.44, 0.17, 0.13, 20);
      house(town, 0.42, 0.18, 0.14, 21, 'cup');
      const { pen, look } = town;
      for (const x of [-0.44, 0.42]) for (let k = 0; k < 3; k++) pen.stroke(look.pale, 0.012, (c) => c.arc(x + 0.05 + k * 0.05, -0.28 - k * 0.07, 0.02 + k * 0.007, 0, TAU));
    },
  },
  // Gives a balloon back
  {
    face: 'happy',
    gaze: [1, 0.8],
    shift: -0.16,
    icon: 'heart',
    hands: (g, s) => [beside(g, s)[0], [0.36, -0.5]],
    before: (town, [, [hx, hy]]) => {
      const { pen, tint } = town;
      const red = tint(0.05, 0.54);
      pen.curve(pen.look.ink, 0.008, [[hx, hy], [hx + 0.03, -0.3], [hx + 0.045, -0.06]]);
      pen.curve(pen.look.ink, 0.008, [[hx, hy], [hx - 0.01, hy - 0.1], [hx, hy - 0.17]]);
      pen.ball(red, hx, hy - 0.26, 0.075, 0.09);
      pen.poly(red, [[hx - 0.014, hy - 0.16], [hx + 0.014, hy - 0.16], [hx, hy - 0.18]]);
      pen.disc(pen.look.pale, hx - 0.026, hy - 0.29, 0.014, 0.024, 0.4);
      citizen(town, hx + 0.035, 0.06, 90, HAIL);
      citizen(town, hx + 0.14, 0.06, 103, STAND, true, 1.2);
      car(town, 0.02, 0.1, 6);
    },
  },
  // Waits for the bus, last in the queue, with a handbag
  {
    face: 'calm',
    gaze: [1, 0.6],
    shift: -0.32,
    icon: 'note',
    hands: (g, s) => [beside(g, s)[0], byShoulder(g, s, 1, -0.04, 0.18)],
    before: (town, [, [hx, hy]]) => {
      const { pen, look, tint, scale } = town;
      pen.stroke(look.ink, 0.012, (c) => c.arc(hx, hy + 0.05, 0.05, Math.PI, TAU));
      pen.box(tint(0.6, 0.5), hx - 0.075, hy + 0.05, 0.15, 0.11, 0.02);
      pen.ball(near(look, 48, 0.8), hx, hy + 0.06, 0.014);
      for (let k = 0; k < 4; k++) citizen(town, 0.1 + k * 0.085, 0.05, 110 + k * 13, STAND);
      pen.line(look.ink, 0.012, [0.44, 0.05], [0.44, -0.2]);
      pen.ball(near(look, 205, 0.56), 0.44, -0.22, 0.036);
      pen.disc(look.pale, 0.44, -0.22, 0.018);
      pen.at(0.68, 0.12, scale, (p) => {
        const paint = tint(0.9, 0.54);
        p.box(paint, -0.16, -0.17, 0.34, 0.155, 0.02);
        for (let k = 0; k < 5; k++) p.flat(near(look, 48, 0.88), -0.14 + k * 0.06, -0.145, 0.046, 0.05);
        p.flat(look.pale, -0.16, -0.075, 0.34, 0.016);
        for (const s of [-1, 1]) p.ball(look.ink, s * 0.1, -0.015, 0.026, 0.026, 0, 0);
      }, 0, false, 0.008);
    },
  },
  // Carries an old lady over the road on one palm
  {
    face: 'happy',
    gaze: [1, 0.3],
    shift: -0.12,
    icon: 'flower',
    hands: (g, s) => [beside(g, s)[0], byShoulder(g, s, 1, 0.2, 0)],
    before: (town, [, [hx, hy]]) => {
      const { look, pen, scale } = town;
      const own = Array.from({ length: 12 }, (_, k) => town.roll(130 + k));
      pen.at(hx + 0.01, hy - 0.035, 0.12 * scale, (p) => drawPerson(p, { ...wearOf(look, own, look.bg), hair: lerpColor(look.ink, look.pale, 0.86), style: 3, skirt: true, child: false }, HAIL, {
        held: [(q) => q.box(near(look, 8, 0.5), -0.08, 0, 0.16, 0.12, 0.02), null],
      }), 0, false, 0.045);
      car(town, 0.18, 0.09, 7);
      car(town, 0.44, 0.11, 8, true);
      citizen(town, 0.62, 0.04, 145, HAIL);
    },
  },
];

// scheme-mode: semantic — tinted panels, city and giants from all hues, tones and frames from ink and pale
export const politeGiantMonsters: PatternGenerator = {
  name: 'polite-giant-monsters',
  displayName: 'Polite Giant Monsters',
  description:
    'Manga panels of very large and very polite monsters: a pudding, a brick golem, a two-headed llama and a whale in small shoes wait at red lights, hold an umbrella over a school, water roof gardens, buy a tiny ice cream and say sorry to a tower.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const monsterSize = getParam(options, paramDefs, 'monsterSize');
    const cityScale = getParam(options, paramDefs, 'cityScale');
    const politeness = getParam(options, paramDefs, 'politeness');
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

    const M = 0.53 * monsterSize;
    const [panelW, panelH] = [M * 1.62, M * 1.32];
    const gutter = M * 0.022;
    const corner = (i: number, j: number): Dot => {
      const own = rolls(place(1, i, j), 2);
      return [(i + scene[0] - 0.5 + wrap(j, 2) * 0.34) * panelW + (own[0] - 0.5) * M * 0.16, (j - 0.5 + (scene[1] - 0.5) * 0.46) * panelH + (own[1] - 0.5) * M * 0.07];
    };
    pen.flat(bg, -w, -h, w * 2, h * 2);
    const [reachX, reachY] = [Math.ceil(w / panelW) + 2, Math.ceil(h / panelH) + 1];
    for (let j = -reachY; j <= reachY; j++) for (let i = -reachX; i <= reachX; i++) {
      // Upper corners belong to this row, lower corners hang straight below them.
      const [a, b] = [corner(i, j), corner(i + 1, j)];
      const lower = (k: number): Dot => {
        const own = rolls(place(2, k, j), 1);
        const above = corner(k, j);
        return [above[0] + (own[0] - 0.5) * M * 0.24, (j + 0.5 + (scene[1] - 0.5) * 0.46) * panelH - M * 0.035];
      };
      const [c, d] = [lower(i + 1), lower(i)];
      if (Math.max(b[0], c[0]) < -w || Math.min(a[0], d[0]) > w || c[1] < -h || Math.min(a[1], b[1]) - M * 0.1 > h) continue;
      const own = rolls(place(3, i, j), 24);
      const frame = (cx: Ctx) => {
        cx.moveTo(a[0] + gutter, a[1] + gutter);
        cx.lineTo(b[0] - gutter, b[1] + gutter);
        cx.lineTo(c[0] - gutter, c[1] - gutter);
        cx.lineTo(d[0] + gutter, d[1] - gutter);
        cx.closePath();
      };
      const nth = i + j * 4;
      const deed = DEEDS[wrap(nth * 2 + Math.floor(scene[2] * DEEDS.length), DEEDS.length)];
      const giant = GIANTS[wrap(nth * 3 + Math.floor(scene[3] * GIANTS.length), GIANTS.length)];
      const kind = own[0] < politeness;
      const tintHue = brights[wrap(i + j * 2 + Math.floor(scene[4] * 7), brights.length)];
      const sky = toned(look, tintHue, night ? 0.22 : 0.84);
      const main = distinct(sky, [near(look, giant.hue, giant.level), near(look, giant.hue + 60, giant.level), toned(look, tintHue, night ? 0.7 : 0.4)], 75);
      const trim = distinct(main, [toned(look, pick(brights, own[1]), 0.6), toned(look, pick(brights, own[2]), 0.72), pale, ink], 90);
      const cx = (a[0] + b[0] + c[0] + d[0]) / 4;
      const ground = c[1] - M * 0.21;
      const mirror = own[3] < 0.5;

      ctx.save();
      ctx.beginPath();
      frame(ctx);
      ctx.clip();
      pen.at(cx, ground, M, (p) => {
        const [x0, x1] = [-1.05, 1.05];
        const roll = (n: number) => (own[4] + n * 0.618034 + own[5] * n * 0.13) % 1;
        const tint = (r: number, level: number) => toned(look, pick(brights, (r + own[6]) % 1), night ? level * 0.66 : level);
        const town: Town = { pen: p, look, scale: cityScale, tint, roll };
        p.flat(sky, x0, -1.4, x1 - x0, 1.8);
        screenTone(p, night ? light(look, sky, 0.2) : deep(look, sky, 0.24), [x0, -1.25, x1, -0.1], (_, y) => (deed.focus ? 0.22 : 0.56 + (y + 0.95) * -1.1 + (own[7] - 0.5) * 0.3), 0.03);
        if (!deed.focus && !deed.rain) for (const [k, s] of [[0, 1], [1, 0.7]]) {
          const [x, y] = [(own[8 + k] - 0.5) * 1.3, -0.98 + k * 0.16];
          p.form(night ? light(look, sky, 0.34) : pale, (q) => {
            for (const [dx, dy, r] of [[-0.12, 0, 0.055], [-0.03, -0.035, 0.075], [0.08, -0.012, 0.062]]) {
              q.moveTo(x + dx * s + r * s, y + dy * s);
              q.arc(x + dx * s, y + dy * s, r * s, 0, TAU);
            }
            q.rect(x - 0.13 * s, y, 0.23 * s, 0.055 * s);
          }, 0);
        }
        if (deed.focus) focusLines(p, night ? light(look, sky, 0.55) : ink, 0, -0.55, 0.72, own[10]);

        // ── Far skyline as one silhouette, then houses
        const far = lerpColor(sky, night ? pale : ink, night ? 0.13 : 0.2);
        p.form(far, (q) => {
          q.moveTo(x0, 0);
          for (let k = 0; k < 24; k++) {
            const [x, up] = [x0 + k * 0.09, (0.2 + roll(200 + k) * 0.3) * (0.6 + cityScale * 0.4)];
            q.lineTo(x, -up);
            q.lineTo(x + 0.09, -up);
          }
          q.lineTo(x1, 0);
          q.closePath();
        }, 0);
        p.at(0, 0, 1, (q) => {
          const here = { ...town, pen: q };
          let x = x0;
          for (let k = 0; x < x1; k++) {
            const wide = (0.12 + roll(k * 3) * 0.07) * cityScale;
            const tall = (0.12 + roll(k * 3 + 1) ** 1.6 * 0.26) * cityScale;
            house(here, x + wide / 2, wide, tall, k * 7 + 300, (['none', 'fish', 'none', 'cup', 'none', 'shoe', 'flower'] as const)[k % 7]);
            x += wide + 0.012;
          }
          for (const at of [-0.62, 0.72]) pole(here, at, 0.42 * cityScale);
          for (const k of [0, 1]) q.curve(ink, 0.005, [[-0.62, (-0.39 + k * 0.05) * cityScale], [0.05, (-0.33 + k * 0.05) * cityScale], [0.72, (-0.39 + k * 0.05) * cityScale]]);
        });

        // ── Street
        const road = lerpColor(sky, night ? pale : ink, night ? 0.2 : 0.3);
        p.flat(light(look, road, 0.35), x0, -0.004, x1 - x0, 0.05);
        p.flat(road, x0, 0.035, x1 - x0, 0.4);
        p.line(ink, 0.006, [x0, -0.004], [x1, -0.004]);
        for (let k = 0; k < 12; k++) p.flat(pale, x0 + k * 0.19, 0.17, 0.1, 0.012);

        // ── The giant, mirrored in half of the panels
        p.at(0, 0, 1, (q) => {
          const here = { ...town, pen: q };
          if (kind) deed.behind?.(here);
          const shift = kind ? deed.shift ?? 0 : 0;
          const lean = kind ? deed.lean ?? 0 : 0;
          const skin: Skin = { main, trim, soft: light(look, main, 0.55), face: kind ? deed.face : 'calm', gaze: kind ? deed.gaze : [0.6, 0.6] };
          q.disc(withAlpha(ink, 0.4), shift, 0.012, 0.36, 0.04);
          const hands = kind ? deed.hands(giant, shift) : beside(giant, shift);
          const [left, right] = [hands[0], hands[1]];
          const bent = ([x, y]: Dot): Dot => [shift + x * Math.cos(lean) - y * Math.sin(lean), x * Math.sin(lean) + y * Math.cos(lean)];
          q.at(shift, 0, 1, (r) => giant.draw(r, skin), lean);
          giant.shoulders.forEach((shoulder, k) => {
            const from = bent(shoulder);
            const to = k ? right : left;
            const elbow: Dot = [mix(from[0], to[0], 0.5) + (k ? 0.05 : -0.05) * (deed.lean ? 2 : 1), Math.max(from[1], to[1]) * 0.5 + Math.min(from[1], to[1]) * 0.5 + 0.06];
            const paint = giant.hand === 'leaf' && giant.hue === 320 ? near(look, 125, 0.5) : main;
            q.limb(paint, [from, elbow, to], giant.arm);
            const a = Math.atan2(to[1] - elbow[1], to[0] - elbow[0]);
            q.at(to[0], to[1], 1, (r) => {
              if (giant.hand === 'claw') for (const s of [-1, 1]) r.blob(paint, [[-0.02, 0], [0.02, s * 0.06], [0.1, s * 0.055], [0.15, s * 0.008], [0.07, s * 0.012]]);
              else if (giant.hand === 'leaf') r.blob(paint, [[-0.04, -0.03], [0.04, -0.06], [0.12, 0], [0.04, 0.06], [-0.04, 0.03]]);
              else {
                r.ball(paint, 0.01, 0, 0.056, 0.05);
                for (const s of [-1, 0, 1]) r.limb(paint, [[0.03, s * 0.026], [0.07, s * 0.034]], [0.019, 0.017]);
              }
            }, a);
          });
          if (kind) deed.before?.(here, [left, right]);
          else for (let k = 0; k < 3; k++) citizen(here, -0.5 + k * 0.45 + own[11] * 0.1, 0.09, 150 + k * 13, STEP);
          // Citizens who thank with a bow
          for (const [k, x] of [[0, -0.66], [1, -0.56]]) if (own[12 + k] < politeness) citizen(here, x + own[14] * 0.05, 0.12, 170 + k * 13, BOW);
          if (kind && deed.icon) {
            const [tx, ty] = bent(giant.top);
            const side = tx > 0.05 ? -1 : 1;
            balloon(q, tx + side * 0.27, Math.max(-1.0, ty - 0.02), 0.082, [tx + side * 0.13, ty + 0.13], deed.icon);
          }
        }, 0, mirror);
        if (deed.rain) p.stroke(night ? light(look, sky, 0.6) : withAlpha(ink, 0.55), 0.006, (q) => {
          for (let k = 0; k < 70; k++) {
            const [x, y] = [x0 + ((own[15] + k * 0.618) % 1) * 2.1, -1.3 + ((own[16] + k * 0.377) % 1) * 1.6];
            q.moveTo(x, y);
            q.lineTo(x - 0.02, y + 0.09);
          }
        });
      }, 0, false, 0.012);
      ctx.restore();
      pen.stroke(night ? light(look, bg, 0.75) : ink, M * 0.013, frame);
    }
    ctx.restore();
  },
};
