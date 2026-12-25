import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sculptureSize', label: 'Sculpture Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clarity', label: 'Clarity (milky to clear)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'sculptors', label: 'Sculptors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
    /** Makes flat drawings larger all round */
    readonly grow = 0,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor, grow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor, grow / size));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    if (flatColor && this.grow > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = this.grow * 2;
      ctx.strokeStyle = flatColor;
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 300 ? 16 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(this.grow);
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
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel) + this.grow * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, their feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair, 0 to 6; 6 is a beard */
  style: number;
  skirt: boolean;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 an open collar */
  cloth: number;
  child: boolean;
  /** Thick winter clothes: 1 is a plain shirt */
  bulk: number;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string): Wear {
  const own = rolls(rand, 11);
  const { brights, pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.35;
  const skin = distinct(behind, [pick(look.skins, own[0]), ...look.skins], 40);
  const shown = brights.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 85);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.14) : pale, ...pool, pale, ink], 85);
  return {
    skin,
    hair: distinct(skin, [pick(look.hairs, own[4]), ...look.hairs, ink], 60),
    top,
    low,
    trim: distinct(top, [pick(brights, own[5]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(brights, own[6]), pale], 60),
    skirt: own[7] < 0.32,
    style: Math.floor(own[8] * 6.4),
    cloth: Math.floor(own[9] * 5),
    child: own[10] < 0.3,
    bulk: 1.42,
  };
}

interface Stance {
  hip: Dot;
  neck: Dot;
  /** Left and right as we see them; the first one is drawn behind the body */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Where the face looks: -1 left, 1 right, 0 to us */
  face: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  nod?: number;
}

type Mood = 'smile' | 'open' | 'closed' | 'sour';

/** A head with its centre at the origin, 0.15 tall */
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
  const line = distinct(skin, [look.ink, look.pale], 55);
  for (const side of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.0075, fx + side * 0.025, 0.002, 0.011, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(line, fx + side * 0.024, 0.005, 0.0085, 0.0105);
    pen.disc(lerpColor(skin, near(look, 8, 0.6), 0.45), fx + side * 0.041, 0.026, 0.011, 0.008);
  }
  if (style === 6) return;
  if (mood === 'open') pen.disc(line, fx, 0.038, 0.012, 0.014);
  else if (mood === 'sour') pen.arc(line, 0.0075, fx, 0.05, 0.016, 1.2 * Math.PI, 1.8 * Math.PI);
  else pen.arc(line, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

interface Extras {
  mood?: Mood;
  /** Drawn on the head, or with its origin at the neck in front of the body or behind it */
  head?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  /** Legs and shoes stay away, for people who sit behind something */
  half?: boolean;
}

function drawPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet, face, arms = [1, -1], legs = [1, -1], nod = 0 }: Stance, extra: Extras = {}) {
  const { skin, top, low, trim, shoe, skirt, cloth, child, bulk } = wear;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.12, (i ? 1 : -1) * (face ? 0.052 : 0.075));
    const hand = hands[i];
    const joint = elbow(shoulder, hand, 0.17, 0.17, arms[i]);
    pen.ball(trim, hand[0], hand[1], 0.034);
    pen.limb(top, [shoulder, joint, between(joint, hand, 0.72)], [0.037 * bulk, 0.033 * bulk, 0.03 * bulk]);
  };
  const leg = (i: 0 | 1) => {
    const ankle: Dot = [feet[i][0], feet[i][1] - 0.036];
    const root = at(0.98, (i ? 1 : -1) * 0.032);
    const knee = elbow(root, ankle, 0.225, 0.225, legs[i]);
    if (skirt) pen.limb(skin, [root, knee, ankle], [0.048, 0.034, 0.021]);
    else pen.limb(low, [root, knee, between(knee, ankle, 0.93)], [0.062, 0.054, 0.046]);
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.026, -0.022);
      c.lineTo(0.022, -0.022);
      c.quadraticCurveTo(0.05, 0.004, 0.088, 0.014);
      c.quadraticCurveTo(0.1, 0.034, 0.08, 0.036);
      c.lineTo(-0.03, 0.036);
      c.closePath();
    }), 0, face < 0 || (face === 0 && i === 0));
  };
  arm(0);
  if (!extra.half) {
    leg(0);
    leg(1);
  }
  if (skirt && !extra.half) {
    const hem = (t: number): Dot => [hip[0] + (t - 0.5) * 0.3, hip[1] + 0.25 + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...at(0.62, -0.064));
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...at(0.62, 0.064));
      c.closePath();
    });
  }
  pen.limb(skin, [at(0.05, 0), [neck[0] + face * 0.006, neck[1] - 0.035]], [0.026, 0.024]);
  const body = [at(0, -0.05), at(0.05, -0.1), at(0.35, -0.115), at(0.7, -0.118), at(1.12, -0.12), at(1.24, 0), at(1.12, 0.12), at(0.7, 0.118), at(0.35, 0.115), at(0.05, 0.1), at(0, 0.05), at(0.01, 0)];
  pen.blob(top, body);
  // Quilted lines of a padded coat
  if (pen.pixel > 50) pen.clip((c) => traceSmooth(c, body), () => {
    for (const a of [0.3, 0.6, 0.92]) pen.curve(deep(pen.look, top, 0.35), 0.013, [at(a, -0.14), at(a + 0.05, 0), at(a, 0.14)]);
    if (cloth < 3) pen.line(trim, 0.02, at(0, 0), at(1.3, 0));
  });
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, axis);
  const big = child ? 1.32 : 1.1;
  pen.at(neck[0] + face * 0.012, neck[1] - 0.012 - 0.08 * big, big, (head) => {
    drawHead(head, wear, face, extra.mood);
    extra.head?.(head);
  }, axis * 0.6 + nod);
  arm(1);
}

const STAND: Stance = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.47], [0.1, -0.47]], feet: [[-0.05, 0], [0.05, 0]], face: 0 };
// ── Shapes to carve: polygons that all turn the same way, so that they join into one figure ─────────

type Part = readonly Dot[];

function sameWay(points: readonly Dot[]): Dot[] {
  let area = 0;
  points.forEach(([x, y], i) => {
    const [x2, y2] = points[(i + 1) % points.length];
    area += x * y2 - x2 * y;
  });
  return area < 0 ? [...points].reverse() : [...points];
}
/** A smooth closed form */
function round(points: readonly Dot[]): Part {
  const n = points.length;
  const at = (i: number) => points[(i + n) % n];
  const result: Dot[] = [];
  for (let i = 0; i < n; i++) for (let s = 0; s < 6; s++) {
    const t = s / 6;
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
    result.push([spline(0), spline(1)]);
  }
  return sameWay(result);
}
const cut = (points: readonly Dot[]): Part => sameWay(points);
const oval = (x: number, y: number, rx: number, ry = rx): Part => sameWay(Array.from({ length: 28 }, (_, i): Dot => [x + Math.cos((i / 28) * TAU) * rx, y + Math.sin((i / 28) * TAU) * ry]));
/** Necks, legs and leaves: half widths at each point */
function tube(points: readonly Dot[], widths: readonly number[]): Part {
  const spots = sampleLimb(points, widths, 7);
  const last = spots.length - 1;
  const edge = (side: number) => spots.map(([x, y, w], i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [x + Math.sin(turn) * w * side, y - Math.cos(turn) * w * side];
  });
  const [x1, y1, w1] = spots[last];
  const [bx, by] = spots[last - 1];
  const turn = Math.atan2(y1 - by, x1 - bx);
  const cap = [-0.8, -0.3, 0.3, 0.8].map((a): Dot => [x1 + Math.cos(turn + a) * w1, y1 + Math.sin(turn + a) * w1]);
  return sameWay([...edge(1), ...cap, ...edge(-1).reverse()]);
}

interface Sculpture {
  parts: readonly Part[];
  /** Lines the chisel left */
  lines?: readonly (readonly Dot[])[];
  eyes?: readonly (readonly [number, number, number])[];
  /** Half width of the block it comes from */
  half: number;
  tall: number;
  /** What it does when nobody looks */
  alive?: (pen: Pen, glow: string) => void;
}

const SCULPTURES: readonly Sculpture[] = [
  { // Swan
    half: 0.54,
    tall: 0.94,
    parts: [
      round([[-0.44, -0.4], [-0.32, -0.14], [0, -0.05], [0.3, -0.12], [0.38, -0.3], [0.22, -0.42], [-0.06, -0.38]]),
      tube([[0.24, -0.22], [0.39, -0.44], [0.24, -0.66], [0.33, -0.82]], [0.13, 0.08, 0.06, 0.066]),
      oval(0.36, -0.83, 0.09, 0.075),
      cut([[0.42, -0.88], [0.6, -0.79], [0.43, -0.76]]),
      round([[-0.54, -0.66], [-0.36, -0.68], [-0.1, -0.54], [0.12, -0.32], [-0.06, -0.14], [-0.28, -0.24], [-0.42, -0.42]]),
      cut([[-0.4, -0.05], [0.4, -0.05], [0.46, 0], [-0.46, 0]]),
    ],
    lines: [[[-0.42, -0.6], [-0.16, -0.44], [0.0, -0.26]], [[-0.4, -0.5], [-0.2, -0.36], [-0.08, -0.2]], [[-0.32, -0.36], [-0.2, -0.26], [-0.14, -0.18]]],
    eyes: [[0.39, -0.85, 0.014]],
    alive: (pen, glow) => {
      for (const [x, y] of [[0.52, -0.28], [0.6, -0.42]]) pen.arc(glow, 0.012, x, y, 0.06, -0.9, 0.9);
    },
  },
  { // Castle
    half: 0.5,
    tall: 1.02,
    parts: [
      cut([[-0.36, 0], [-0.36, -0.36], [-0.28, -0.36], [-0.28, -0.31], [-0.2, -0.31], [-0.2, -0.36], [-0.12, -0.36], [-0.12, -0.31], [0.12, -0.31], [0.12, -0.36], [0.2, -0.36], [0.2, -0.31], [0.28, -0.31], [0.28, -0.36], [0.36, -0.36], [0.36, 0]]),
      cut([[-0.48, 0], [-0.46, -0.5], [-0.5, -0.54], [-0.24, -0.54], [-0.28, -0.5], [-0.26, 0]]),
      cut([[-0.52, -0.54], [-0.37, -0.82], [-0.22, -0.54]]),
      cut([[0.26, 0], [0.28, -0.42], [0.24, -0.46], [0.5, -0.46], [0.46, -0.42], [0.48, 0]]),
      cut([[0.22, -0.46], [0.37, -0.72], [0.52, -0.46]]),
      cut([[-0.13, -0.3], [-0.12, -0.68], [-0.17, -0.72], [0.17, -0.72], [0.12, -0.68], [0.13, -0.3]]),
      cut([[-0.19, -0.72], [0, -1.02], [0.19, -0.72]]),
    ],
    lines: [[[-0.1, 0], [-0.1, -0.12], [0, -0.21], [0.1, -0.12], [0.1, 0]], [[-0.06, -0.56], [-0.06, -0.46], [0.06, -0.46], [0.06, -0.56], [0, -0.62], [-0.06, -0.56]], [[-0.4, -0.36], [-0.34, -0.36]], [[0.34, -0.3], [0.4, -0.3]], [[-0.44, -0.2], [-0.3, -0.2]], [[0.3, -0.16], [0.44, -0.16]]],
    alive: (pen, glow) => {
      pen.line(pen.look.pale, 0.012, [0, -1.0], [0, -1.14]);
      pen.blob(glow, [[0, -1.14], [0.1, -1.16], [0.18, -1.12], [0.1, -1.09], [0, -1.07]], 0);
    },
  },
  { // Grand piano
    half: 0.58,
    tall: 0.98,
    parts: [
      cut([[-0.56, -0.42], [-0.4, -0.45], [0.36, -0.45], [0.5, -0.41], [0.5, -0.31], [0.36, -0.27], [-0.56, -0.27]]),
      round([[-0.36, -0.46], [-0.32, -0.76], [-0.1, -0.98], [0.2, -0.98], [0.42, -0.84], [0.34, -0.66], [0.12, -0.6], [0.02, -0.46]]),
      cut([[-0.46, -0.27], [-0.36, -0.27], [-0.38, 0], [-0.44, 0]]),
      cut([[0.28, -0.27], [0.4, -0.27], [0.37, 0], [0.31, 0]]),
      cut([[-0.09, -0.27], [0.0, -0.27], [-0.02, 0], [-0.07, 0]]),
      cut([[-0.4, -0.47], [-0.3, -0.62], [-0.27, -0.6], [-0.35, -0.46]]),
    ],
    lines: [[[-0.54, -0.36], [-0.38, -0.36]], [[0.36, -0.46], [0.22, -0.68]], [[-0.28, -0.52], [-0.2, -0.78], [0.0, -0.9], [0.24, -0.89]], [[-0.54, -0.315], [0.48, -0.325]]],
    alive: (pen, glow) => {
      for (const [x, y, s] of [[-0.5, -0.66, 1], [-0.6, -0.86, 0.8], [-0.36, -1.06, 0.9]]) {
        pen.disc(glow, x, y, 0.036 * s, 0.028 * s, -0.4);
        pen.line(glow, 0.014 * s, [x + 0.03 * s, y], [x + 0.03 * s, y - 0.13 * s], [x + 0.09 * s, y - 0.09 * s]);
      }
    },
  },
  { // Whale
    half: 0.56,
    tall: 0.98,
    parts: [
      round([[-0.54, -0.36], [-0.44, -0.58], [-0.16, -0.68], [0.16, -0.58], [0.36, -0.42], [0.44, -0.5], [0.52, -0.42], [0.4, -0.2], [0.1, -0.1], [-0.28, -0.12], [-0.5, -0.22]]),
      round([[0.46, -0.4], [0.42, -0.62], [0.3, -0.76], [0.46, -0.76], [0.52, -0.66], [0.62, -0.78], [0.66, -0.62], [0.54, -0.52]]),
      round([[-0.18, -0.2], [-0.02, -0.18], [-0.04, 0.0], [-0.2, -0.02]]),
      tube([[-0.2, -0.64], [-0.2, -0.82], [-0.34, -0.94], [-0.44, -0.84]], [0.03, 0.03, 0.035, 0.012]),
      tube([[-0.18, -0.64], [-0.18, -0.82], [-0.04, -0.96], [0.06, -0.84]], [0.03, 0.03, 0.035, 0.012]),
      round([[-0.46, 0], [-0.4, -0.1], [-0.2, -0.05], [0.0, -0.14], [0.2, -0.06], [0.4, -0.12], [0.5, 0]]),
    ],
    lines: [[[-0.52, -0.3], [-0.3, -0.27], [-0.16, -0.32]], [[-0.44, -0.2], [-0.2, -0.17], [0.1, -0.18]], [[-0.38, -0.16], [-0.16, -0.13], [0.06, -0.14]]],
    eyes: [[-0.32, -0.38, 0.016]],
    alive: (pen, glow) => {
      for (const [x, y] of [[-0.5, -0.74], [0.12, -0.74], [-0.2, -1.0]]) pen.disc(glow, x, y, 0.016, 0.022);
    },
  },
  { // A bear that dances
    half: 0.4,
    tall: 1.02,
    parts: [
      oval(0, -0.4, 0.24, 0.27),
      tube([[-0.1, -0.2], [-0.13, -0.09]], [0.1, 0.09]),
      tube([[0.1, -0.2], [0.24, -0.12], [0.3, -0.18]], [0.1, 0.08, 0.075]),
      tube([[-0.17, -0.54], [-0.34, -0.66], [-0.3, -0.86]], [0.08, 0.066, 0.062]),
      tube([[0.17, -0.54], [0.36, -0.5], [0.42, -0.36]], [0.08, 0.066, 0.06]),
      oval(-0.12, -0.91, 0.055),
      oval(0.12, -0.91, 0.055),
      oval(0, -0.79, 0.165, 0.145),
      cut([[-0.26, -0.03], [0.14, -0.03], [0.2, 0], [-0.32, 0]]),
    ],
    lines: [[[-0.14, -0.4], [0, -0.26], [0.14, -0.4]], [[-0.08, -0.7], [0, -0.67], [0.08, -0.7]], [[0, -0.76], [0, -0.71]]],
    eyes: [[-0.06, -0.82, 0.014], [0.06, -0.82, 0.014], [0, -0.77, 0.022]],
    alive: (pen, glow) => {
      for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(glow, 0.012, 0, -0.42, 0.42 + k * 0.05, s < 0 ? 2.6 : -0.1, s < 0 ? 3.0 : 0.3);
    },
  },
  { // A horse that rears
    half: 0.52,
    tall: 1.02,
    parts: [
      tube([[-0.22, -0.4], [-0.04, -0.46], [0.13, -0.6]], [0.16, 0.13, 0.14]),
      tube([[0.12, -0.6], [0.24, -0.78], [0.27, -0.9]], [0.13, 0.095, 0.075]),
      tube([[0.26, -0.92], [0.38, -0.88], [0.49, -0.77]], [0.075, 0.062, 0.045]),
      cut([[0.2, -0.94], [0.22, -1.05], [0.29, -0.96]]),
      tube([[-0.26, -0.36], [-0.12, -0.2], [-0.24, -0.02]], [0.13, 0.055, 0.036]),
      tube([[-0.16, -0.36], [0.02, -0.2], [-0.06, -0.02]], [0.12, 0.052, 0.036]),
      tube([[0.18, -0.54], [0.4, -0.58], [0.4, -0.4]], [0.07, 0.042, 0.032]),
      tube([[0.14, -0.5], [0.32, -0.42], [0.25, -0.28]], [0.07, 0.04, 0.03]),
      tube([[-0.34, -0.44], [-0.5, -0.46], [-0.52, -0.18]], [0.04, 0.07, 0.02]),
      round([[0.2, -0.98], [0.08, -0.92], [0.02, -0.76], [-0.04, -0.62], [0.08, -0.62], [0.18, -0.8]]),
      cut([[-0.4, -0.04], [0.14, -0.04], [0.2, 0], [-0.46, 0]]),
    ],
    lines: [[[0.16, -0.9], [0.1, -0.8], [0.04, -0.68]], [[-0.44, -0.4], [-0.5, -0.32], [-0.5, -0.24]], [[-0.3, -0.48], [-0.12, -0.52], [0.04, -0.62]]],
    eyes: [[0.35, -0.91, 0.014]],
    alive: (pen, glow) => {
      for (const [x, y] of [[0.6, -0.76], [0.64, -0.68]]) pen.curve(glow, 0.013, [[x - 0.06, y], [x, y - 0.03], [x + 0.06, y]]);
    },
  },
  { // A ship under full sail
    half: 0.56,
    tall: 1.06,
    parts: [
      round([[-0.5, -0.36], [-0.3, -0.28], [0.1, -0.27], [0.38, -0.32], [0.56, -0.42], [0.42, -0.14], [0.26, -0.07], [-0.26, -0.07], [-0.42, -0.16]]),
      cut([[-0.02, -0.27], [0.0, -1.04], [0.03, -1.04], [0.03, -0.27]]),
      round([[0.03, -0.96], [0.3, -0.92], [0.36, -0.78], [0.3, -0.62], [0.03, -0.6]]),
      round([[0.03, -0.58], [0.34, -0.56], [0.42, -0.44], [0.34, -0.33], [0.03, -0.32]]),
      cut([[-0.03, -0.94], [-0.03, -0.36], [-0.44, -0.4]]),
      cut([[0.0, -1.04], [-0.16, -1.0], [0.0, -0.96]]),
      round([[-0.54, 0], [-0.42, -0.1], [-0.24, -0.04], [-0.04, -0.12], [0.16, -0.04], [0.36, -0.12], [0.54, 0]]),
    ],
    lines: [[[-0.44, -0.26], [0, -0.19], [0.46, -0.28]], [[0.1, -0.9], [0.14, -0.78], [0.1, -0.66]], [[0.12, -0.54], [0.17, -0.45], [0.12, -0.36]], [[-0.08, -0.8], [-0.26, -0.42]]],
  },
  { // Owl
    half: 0.36,
    tall: 0.98,
    parts: [
      round([[0, -0.86], [0.2, -0.82], [0.29, -0.6], [0.3, -0.3], [0.14, -0.1], [-0.14, -0.1], [-0.3, -0.3], [-0.29, -0.6], [-0.2, -0.82]]),
      cut([[-0.26, -0.96], [-0.04, -0.82], [-0.24, -0.7]]),
      cut([[0.26, -0.96], [0.24, -0.7], [0.04, -0.82]]),
      round([[0.2, -0.58], [0.36, -0.44], [0.34, -0.16], [0.24, -0.08], [0.18, -0.3]]),
      round([[-0.2, -0.58], [-0.18, -0.3], [-0.24, -0.08], [-0.34, -0.16], [-0.36, -0.44]]),
      cut([[-0.26, -0.11], [0.26, -0.11], [0.32, 0], [-0.32, 0]]),
    ],
    lines: [
      ...[-1, 1].map((s) => Array.from({ length: 13 }, (_, i): Dot => [s * 0.115 + Math.cos((i / 12) * TAU) * 0.1, -0.68 + Math.sin((i / 12) * TAU) * 0.1])),
      [[-0.14, -0.4], [-0.07, -0.35], [0, -0.4], [0.07, -0.35], [0.14, -0.4]],
      [[-0.14, -0.29], [-0.07, -0.24], [0, -0.29], [0.07, -0.24], [0.14, -0.29]],
      [[-0.04, -0.6], [0, -0.53], [0.04, -0.6]],
    ],
    eyes: [[-0.115, -0.68, 0.036], [0.115, -0.68, 0.036]],
  },
  { // Elephant on a ball
    half: 0.52,
    tall: 1.04,
    parts: [
      oval(-0.06, -0.19, 0.2, 0.19),
      tube([[-0.24, -0.5], [-0.14, -0.36]], [0.085, 0.07]),
      tube([[0.1, -0.5], [0.02, -0.36]], [0.085, 0.07]),
      oval(-0.08, -0.6, 0.27, 0.2),
      oval(0.2, -0.72, 0.17, 0.16),
      tube([[0.32, -0.7], [0.48, -0.7], [0.5, -0.88], [0.42, -1.0]], [0.075, 0.055, 0.042, 0.032]),
      round([[0.12, -0.88], [-0.06, -0.9], [-0.12, -0.7], [0.0, -0.54], [0.12, -0.6]]),
      tube([[-0.34, -0.62], [-0.46, -0.6], [-0.48, -0.46]], [0.022, 0.016, 0.022]),
      cut([[0.3, -0.62], [0.46, -0.54], [0.32, -0.56]]),
    ],
    lines: [[[-0.24, -0.2], [-0.06, -0.14], [0.12, -0.2]], [[-0.06, -0.37], [-0.02, -0.2], [-0.06, -0.02]], [[0.02, -0.82], [-0.05, -0.72], [0.02, -0.62]]],
    eyes: [[0.25, -0.77, 0.014]],
    alive: (pen, glow) => {
      for (const [a, r] of [[-2.2, 0.16], [-1.6, 0.2], [-1.0, 0.16]]) pen.disc(glow, 0.42 + Math.cos(a) * r, -1.0 + Math.sin(a) * r, 0.018, 0.024);
      for (const s of [-1, 1]) pen.arc(glow, 0.012, -0.06, -0.19, 0.25, s < 0 ? 2.9 : -0.25, s < 0 ? 3.4 : 0.25);
    },
  },
  { // A palm tree, of all things
    half: 0.52,
    tall: 1.04,
    parts: [
      tube([[-0.12, 0], [0.0, -0.36], [0.02, -0.76]], [0.075, 0.05, 0.042]),
      ...[[-2.9, 0.5, 0.16], [-2.35, 0.5, 0.0], [-1.75, 0.34, -0.06], [-1.15, 0.36, -0.04], [-0.6, 0.5, 0.02], [-0.12, 0.5, 0.18]].map(([a, long, drop]) => tube([[0.02, -0.76], [0.02 + Math.cos(a) * long * 0.55, -0.78 + Math.sin(a) * long * 0.62], [0.02 + Math.cos(a) * long, -0.72 + Math.sin(a) * long * 0.55 + drop]], [0.03, 0.062, 0.01])),
      oval(-0.05, -0.7, 0.05),
      oval(0.07, -0.68, 0.05),
      round([[-0.44, 0], [-0.3, -0.1], [0.0, -0.12], [0.3, -0.08], [0.46, 0]]),
    ],
    lines: [[[-0.14, -0.16], [-0.02, -0.18]], [[-0.1, -0.3], [0.03, -0.32]], [[-0.05, -0.45], [0.05, -0.46]], [[-0.03, -0.6], [0.06, -0.6]]],
  },
  { // A peacock with an open fan
    half: 0.56,
    tall: 1.02,
    parts: [
      ...Array.from({ length: 9 }, (_, i) => {
        const a = Math.PI * (1.04 + (i / 8) * 0.92);
        return tube([[0, -0.3], [Math.cos(a) * 0.34, -0.38 + Math.sin(a) * 0.34], [Math.cos(a) * 0.5, -0.42 + Math.sin(a) * 0.52]], [0.05, 0.07, 0.075]);
      }),
      round([[0, -0.72], [0.09, -0.64], [0.09, -0.46], [0.17, -0.28], [0.1, -0.1], [-0.1, -0.1], [-0.17, -0.28], [-0.09, -0.46], [-0.09, -0.64]]),
      cut([[-0.03, -0.72], [0, -0.84], [0.03, -0.72]]),
      cut([[-0.24, -0.11], [0.24, -0.11], [0.32, 0], [-0.32, 0]]),
    ],
    lines: Array.from({ length: 9 }, (_, i) => {
      const a = Math.PI * (1.04 + (i / 8) * 0.92);
      return Array.from({ length: 9 }, (_, k): Dot => [Math.cos(a) * 0.48 + Math.cos((k / 8) * TAU) * 0.036, -0.41 + Math.sin(a) * 0.49 + Math.sin((k / 8) * TAU) * 0.036]);
    }),
    eyes: [[-0.035, -0.62, 0.013], [0.035, -0.62, 0.013]],
  },
  { // A teapot that pours
    half: 0.58,
    tall: 0.92,
    parts: [
      round([[-0.26, -0.28], [-0.12, -0.2], [0.1, -0.2], [0.24, -0.3], [0.25, -0.5], [0.1, -0.64], [-0.12, -0.64], [-0.28, -0.5]]),
      tube([[0.2, -0.38], [0.36, -0.44], [0.42, -0.62]], [0.075, 0.05, 0.036]),
      tube([[-0.22, -0.54], [-0.42, -0.6], [-0.44, -0.36], [-0.22, -0.3]], [0.034, 0.036, 0.036, 0.03]),
      round([[-0.13, -0.63], [-0.06, -0.72], [0.06, -0.72], [0.13, -0.63]]),
      oval(0, -0.76, 0.045),
      cut([[-0.2, -0.2], [0.2, -0.2], [0.28, -0.1], [0.3, 0], [-0.3, 0], [-0.28, -0.1]]),
      cut([[0.37, -0.2], [0.57, -0.2], [0.53, -0.02], [0.41, -0.02]]),
      tube([[0.43, -0.63], [0.5, -0.56], [0.49, -0.2]], [0.022, 0.026, 0.02]),
    ],
    lines: [[[-0.26, -0.42], [0, -0.36], [0.24, -0.42]], [[-0.1, -0.52], [-0.02, -0.46], [0.06, -0.52], [-0.02, -0.57], [-0.1, -0.52]], [[0.38, -0.13], [0.55, -0.13]]],
  },
  { // A dragon that swims through the snow
    half: 0.58,
    tall: 0.94,
    parts: [
      tube([[-0.56, 0.02], [-0.48, -0.26], [-0.34, -0.32], [-0.24, -0.02]], [0.05, 0.075, 0.08, 0.08]),
      tube([[-0.14, 0.02], [-0.08, -0.42], [0.1, -0.5], [0.18, -0.02]], [0.09, 0.1, 0.1, 0.095]),
      tube([[0.3, 0.02], [0.24, -0.4], [0.3, -0.7], [0.42, -0.78]], [0.1, 0.095, 0.085, 0.09]),
      tube([[0.38, -0.8], [0.5, -0.78], [0.62, -0.7]], [0.09, 0.066, 0.045]),
      cut([[0.32, -0.84], [0.26, -1.0], [0.4, -0.88]]),
      cut([[0.42, -0.86], [0.42, -1.0], [0.5, -0.85]]),
      cut([[-0.04, -0.52], [-0.02, -0.64], [0.05, -0.56]]),
      cut([[0.06, -0.57], [0.13, -0.66], [0.15, -0.54]]),
      cut([[0.18, -0.42], [0.08, -0.5], [0.17, -0.54]]),
      cut([[0.2, -0.62], [0.12, -0.72], [0.24, -0.74]]),
      cut([[-0.46, -0.36], [-0.44, -0.48], [-0.36, -0.38]]),
    ],
    lines: [[[-0.06, -0.3], [0.02, -0.36], [0.1, -0.32]], [[0.22, -0.2], [0.3, -0.24], [0.38, -0.18]], [[0.2, -0.36], [0.28, -0.4], [0.35, -0.34]], [[0.48, -0.68], [0.56, -0.67], [0.63, -0.68]]],
    eyes: [[0.45, -0.82, 0.016]],
    alive: (pen, glow) => {
      pen.blob(glow, [[0.68, -0.7], [0.8, -0.78], [0.8, -0.7], [0.92, -0.72], [0.82, -0.62], [0.74, -0.62]], 0);
    },
  },
  { // A hare that listens
    half: 0.38,
    tall: 1.04,
    parts: [
      round([[-0.26, -0.26], [-0.18, -0.46], [0.02, -0.5], [0.18, -0.34], [0.2, -0.1], [0.06, -0.02], [-0.18, -0.02], [-0.28, -0.1]]),
      oval(0.12, -0.6, 0.15, 0.13),
      tube([[0.06, -0.68], [-0.04, -0.86], [-0.12, -1.0]], [0.045, 0.056, 0.02]),
      tube([[0.14, -0.7], [0.14, -0.9], [0.2, -1.03]], [0.045, 0.056, 0.02]),
      tube([[0.12, -0.38], [0.18, -0.2], [0.22, -0.04]], [0.07, 0.05, 0.045]),
      oval(-0.29, -0.16, 0.075),
      cut([[-0.32, -0.05], [0.3, -0.05], [0.36, 0], [-0.38, 0]]),
    ],
    lines: [[[-0.16, -0.06], [-0.2, -0.24], [-0.06, -0.32], [0.04, -0.2]], [[0.06, -0.72], [-0.02, -0.88]], [[0.15, -0.74], [0.16, -0.92]], [[0.19, -0.56], [0.25, -0.54]]],
    eyes: [[0.16, -0.63, 0.017]],
  },
];

// ── Ice ─────────

interface Ice {
  look: Look;
  /** 0.2 milky to 1 clear */
  clarity: number;
  /** Colour of the lamp inside */
  glow: string;
  /** Ice in the shade, in the middle and at the edge */
  dark: string;
  mid: string;
  bright: string;
  sky: string;
}

const addPart = (c: Ctx, part: Part) => {
  part.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
};

/** The lamp stands below the figure */
function lampLight(ctx: Ctx, { look, glow, mid }: Ice, tall: number, haze = 0) {
  const fill = ctx.createLinearGradient(-0.15, 0, 0.15, -tall);
  const stops: readonly [number, string][] = [[0, light(look, glow, 0.45)], [0.28, glow], [0.66, lerpColor(glow, mid, 0.5)], [1, light(look, lerpColor(glow, mid, 0.8), 0.3)]];
  for (const [at, color] of stops) fill.addColorStop(at, lerpColor(color, look.pale, haze));
  return fill;
}

/** Fills parts with ice: a lamp below, bent light, milk, bubbles, bright edges */
function freeze(pen: Pen, parts: readonly Part[], ice: Ice, tall: number, own: readonly number[]) {
  const { ctx, pixel } = pen;
  const { look, clarity, glow, dark, bright, sky } = ice;
  const all = (c: Ctx) => parts.forEach((part) => addPart(c, part));
  // A light edge around the whole figure, and the thickness of the ice inside of it
  ctx.beginPath();
  all(ctx);
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.066, 4 / pixel);
  ctx.strokeStyle = bright;
  ctx.stroke();
  ctx.lineWidth = Math.max(0.028, 1.6 / pixel);
  ctx.strokeStyle = lerpColor(glow, dark, 0.55);
  ctx.stroke();
  ctx.fillStyle = lampLight(ctx, ice, tall);
  ctx.fill();
  pen.clip(all, () => {
    // What stands behind, bent by the ice
    ctx.fillStyle = withAlpha(sky, 0.1 + clarity * 0.26);
    for (let i = 0; i < 6; i++) {
      const x = -0.62 + i * 0.24 + own[0] * 0.2;
      const w = 0.03 + own[1 + (i % 4)] * 0.045;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + 0.08, -tall * 0.3, x - 0.1, -tall * 0.6, x + 0.05, -tall);
      ctx.lineTo(x + 0.05 + w, -tall);
      ctx.bezierCurveTo(x - 0.1 + w * 1.8, -tall * 0.6, x + 0.08 + w * 1.4, -tall * 0.3, x + w, 0);
      ctx.fill();
    }
    // Cut faces of every part
    for (const part of parts) {
      const n = part.length;
      const [cx, cy] = part.reduce<Dot>((sum, [x, y]) => [sum[0] + x / n, sum[1] + y / n], [0, 0]);
      const sides = Math.min(9, n);
      for (let i = 0; i < sides; i++) {
        const [a, b] = [Math.floor((i / sides) * n), Math.floor(((i + 1) / sides) * n)];
        const [mx, my] = part[Math.floor((a + b) / 2) % n];
        const turn = Math.atan2(my - cy, mx - cx);
        const lit = Math.cos(turn + 2.2);
        ctx.fillStyle = lit > 0 ? withAlpha(bright, lit * (0.12 + clarity * 0.24)) : withAlpha(dark, -lit * (0.1 + clarity * 0.26));
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        for (let k = a; k <= b; k++) ctx.lineTo(...part[k % n]);
        ctx.fill();
      }
    }
    // Milk
    const milk = (1 - clarity) * 0.9 + 0.04;
    ctx.fillStyle = withAlpha(look.pale, milk * 0.62);
    for (let i = 0; i < 5; i++) {
      ctx.beginPath();
      ctx.ellipse((own[i] - 0.5) * 0.8, -tall * (0.12 + own[i + 3] * 0.8), 0.07 + milk * 0.16, 0.1 + milk * 0.2, own[i + 1] * 3, 0, TAU);
      ctx.fill();
    }
    // Where the parts of the figure meet
    ctx.beginPath();
    all(ctx);
    ctx.lineWidth = Math.max(0.012, 0.8 / pixel);
    ctx.strokeStyle = withAlpha(bright, 0.36);
    ctx.stroke();
    if (pixel > 70) for (let i = 0; i < 16; i++) {
      const [x, y] = [((own[i % 8] * 7.3 + i * 0.618) % 1 - 0.5) * 1.05, -((own[(i + 3) % 8] * 5.1 + i * 0.377) % 1) * tall];
      const r = 0.006 + own[(i + 5) % 8] * 0.013;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.lineWidth = 0.006;
      ctx.strokeStyle = withAlpha(bright, 0.8);
      ctx.stroke();
    }
    // A long glint
    ctx.fillStyle = withAlpha(bright, 0.14 + clarity * 0.2);
    for (const [x, w] of [[-0.3 + own[6] * 0.3, 0.09], [-0.16 + own[6] * 0.3, 0.03]]) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + w, 0);
      ctx.lineTo(x + w + 0.42, -tall * 1.1);
      ctx.lineTo(x + 0.42, -tall * 1.1);
      ctx.fill();
    }
  });
}

/** Drops and small icicles below an edge */
function drips(pen: Pen, ice: Ice, from: number, to: number, y: number, own: readonly number[]) {
  for (let i = 0; i < 7; i++) {
    const x = mix(from, to, (i + own[i % own.length]) / 7);
    const long = 0.03 + own[(i + 2) % own.length] * 0.06;
    pen.poly(ice.bright, [[x - 0.012, y], [x + 0.012, y], [x, y + long]], 0);
  }
}

const star = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => {
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU - Math.PI / 2;
    c.lineTo(x + Math.cos(a) * (i % 2 ? r * 0.2 : r), y + Math.sin(a) * (i % 2 ? r * 0.2 : r));
  }
  c.closePath();
}, 0);

/** The block a figure comes from: a front, a top and a side */
function blockParts({ half, tall }: Sculpture): Part[] {
  const [w, h] = [half + 0.03, tall + 0.03];
  return [cut([[-w, 0], [w, 0], [w, -h], [-w, -h]]), cut([[-w, -h], [w, -h], [w + 0.09, -h - 0.08], [-w + 0.09, -h - 0.08]]), cut([[w, 0], [w + 0.09, -0.08], [w + 0.09, -h - 0.08], [w, -h]])];
}

/**
 * A sculpture at one stage of its life: 0 a block with a drawing on it, 1 half
 * free, 2 polished. The lamp shines from below.
 */
function drawSculpture(pen: Pen, figure: Sculpture, stage: number, ice: Ice, own: readonly number[]) {
  const { ctx } = pen;
  const { look, glow, bright } = ice;
  const { parts, lines = [], eyes = [], half, tall } = figure;
  const outline = (c: Ctx) => parts.forEach((part) => addPart(c, part));
  const finished = () => {
    freeze(pen, parts, ice, tall, own);
    for (const line of lines) {
      pen.curve(withAlpha(ice.dark, 0.6), 0.013, line.map(([x, y]): Dot => [x + 0.008, y + 0.009]));
      pen.curve(bright, 0.011, line);
    }
    for (const [x, y, r] of eyes) {
      pen.disc(look.ink, x, y, r);
      if (r > 0.03) pen.disc(bright, x - r * 0.3, y - r * 0.35, r * 0.32);
    }
  };
  if (stage === 2) {
    finished();
    for (const [i, s] of [[0, 0.06], [3, 0.045], [5, 0.035]]) star(pen, bright, (own[i] - 0.5) * half * 1.7, -tall * (0.35 + own[i + 1] * 0.65), s);
    return;
  }
  const block = blockParts(figure);
  const sign = distinct(ice.mid, [near(look, 8, 0.42), look.ink], 90);
  const marked = () => {
    freeze(pen, block, ice, tall, own);
    // The plan is drawn on the ice: an outline without what overlaps inside
    ctx.beginPath();
    outline(ctx);
    ctx.lineWidth = 0.032;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = sign;
    ctx.stroke();
    ctx.fillStyle = lampLight(ctx, ice, tall, 0.38);
    ctx.fill();
    for (const line of lines) pen.curve(withAlpha(sign, 0.6), 0.011, line);
  };
  if (stage === 0) {
    marked();
    for (const y of [-0.3, -0.62]) pen.line(bright, 0.02, [-half - 0.03, -tall * -y - 0.0], [-half + 0.08, -tall * -y]);
    return;
  }
  // Half of it is still a block, with a rough stair where the chisel works
  const steps = Array.from({ length: 9 }, (_, i): Dot => [((i / 8 - 0.5) * 0.5 + (own[i % 8] - 0.5) * 0.05) * (own[6] < 0.5 ? -1 : 1), -(tall + 0.12) * (i / 8)]);
  const side = (c: Ctx, left: boolean) => {
    const far = left ? -2 : 2;
    c.moveTo(far, 0.1);
    c.lineTo(steps[0][0], 0.1);
    steps.forEach(([x, y], i) => {
      c.lineTo(x, y);
      if (i < steps.length - 1) c.lineTo(x, steps[i + 1][1]);
    });
    c.lineTo(far, -tall - 0.3);
    c.closePath();
  };
  pen.clip((c) => side(c, false), finished);
  pen.clip((c) => side(c, true), marked);
  pen.stroke(bright, 0.022, (c) => steps.forEach(([x, y], i) => {
    if (y < -tall - 0.05) return;
    c.lineTo(x, y);
    if (i < steps.length - 1) c.lineTo(x, Math.max(steps[i + 1][1], -tall - 0.03));
  }));
  // Chips fly
  for (let i = 0; i < 14; i++) {
    const a = -2.7 + ((i * 0.618 + own[2]) % 1) * 2.4;
    const r = 0.12 + ((i * 0.377 + own[4]) % 1) * 0.42;
    const [x, y, s] = [steps[4][0] + Math.cos(a) * r, -tall * 0.52 + Math.sin(a) * r * 0.9, 0.012 + ((i * 0.29) % 1) * 0.022];
    pen.poly(i % 3 ? bright : light(look, glow, 0.4), [[x - s, y], [x + s * 0.3, y - s], [x + s, y + s * 0.5]], 0);
  }
}
// ── The garden ─────────

/** A bare tree with snow on its branches */
function winterTree(pen: Pen, x: number, y: number, tall: number, color: string, snow: string, own: readonly number[]) {
  const branch = (x0: number, y0: number, turn: number, long: number, wide: number, depth: number) => {
    const [x1, y1] = [x0 + Math.cos(turn) * long, y0 + Math.sin(turn) * long];
    pen.line(color, wide, [x0, y0], [x1, y1]);
    if (depth < 3) pen.line(snow, wide * 0.4, [x0 + wide * 0.1, y0 - wide * 0.4], [x1, y1 - wide * 0.4]);
    if (depth === 0) return;
    const bend = 0.34 + own[depth] * 0.3;
    branch(x1, y1, turn - bend, long * 0.7, wide * 0.66, depth - 1);
    branch(x1, y1, turn + bend * 0.8, long * 0.74, wide * 0.66, depth - 1);
  };
  branch(x, y, -Math.PI / 2 + (own[0] - 0.5) * 0.2, tall * 0.34, tall * 0.07, 3);
}

/** A fir that carries more snow than it likes */
function fir(pen: Pen, x: number, y: number, tall: number, color: string, snow: string) {
  for (let i = 0; i < 4; i++) {
    const [top, half] = [y - tall * (0.38 + i * 0.2), tall * (0.3 - i * 0.055)];
    const low = top + tall * 0.34;
    pen.poly(color, [[x, top - tall * 0.02], [x + half, low], [x + half * 0.4, low - tall * 0.03], [x, low + tall * 0.02], [x - half * 0.4, low - tall * 0.03], [x - half, low]], 0);
    pen.blob(snow, [[x, top - tall * 0.05], [x + half * 0.62, top + tall * 0.2], [x + half * 0.2, top + tall * 0.15], [x - half * 0.1, top + tall * 0.21], [x - half * 0.6, top + tall * 0.2]], 0);
  }
}

/** Snow with a soft upper edge */
function bank(pen: Pen, color: string | CanvasGradient, from: number, to: number, y: number, depth: number, wave: number, phase: number) {
  pen.form(color, (c) => {
    c.moveTo(from, y + depth);
    for (let i = Math.floor(from / 0.08); i * 0.08 <= to + 0.08; i++) {
      const x = i * 0.08;
      c.lineTo(x, y + Math.sin(x * 4.1 + phase) * wave + Math.sin(x * 9.7 + phase * 2) * wave * 0.4);
    }
    c.lineTo(to + 0.08, y + depth);
    c.closePath();
  }, 0);
}

type Job = 'chisel' | 'brush' | 'saw' | 'measure' | 'tea' | 'blow';

interface Crew {
  wear: Wear;
  tint: string;
  hat: string;
  scarf: string;
  steel: string;
  wood: string;
  mug: string;
}

/** Hat, tinted goggles */
function winterHead(pen: Pen, { tint, hat, scarf }: Crew, face: number, furry: boolean) {
  const { look } = pen;
  const fur = light(look, hat, 0.6);
  if (furry) {
    pen.blob(hat, [[-0.07, -0.035], [-0.065, -0.1], [0, -0.13], [0.065, -0.1], [0.07, -0.035]]);
    pen.box(fur, -0.088, -0.062, 0.176, 0.042, 0.02);
    for (const s of [-1, 1]) pen.box(fur, s * 0.074 - 0.02, -0.03, 0.04, 0.085, 0.018);
  } else {
    pen.blob(hat, [[-0.074, -0.03], [-0.07, -0.1], [-0.02, -0.145], [0.03, -0.145], [0.07, -0.1], [0.074, -0.03]]);
    pen.box(scarf, -0.082, -0.056, 0.164, 0.036, 0.016);
    pen.ball(scarf, 0.004, -0.156, 0.03);
  }
  const fx = face * 0.02;
  pen.line(look.ink, 0.018, [-0.066, 0.004], [0.066, 0.004]);
  for (const s of [-1, 1]) {
    pen.ball(tint, fx + s * 0.028, 0.006, 0.026, 0.023, 0, 0.012);
    pen.line(light(look, tint, 0.7), 0.007, [fx + s * 0.028 - 0.01, 0.008], [fx + s * 0.028 + 0.002, -0.008]);
  }
}

/** Somebody at work. The ice is on the right side, at arm's length. */
function sculptor(pen: Pen, crew: Crew, job: Job, own: readonly number[]) {
  const { wear, steel, wood, mug, scarf } = crew;
  const { look } = pen;
  const lift = own[0] * 0.08;
  const stance: Stance = {
    chisel: { hip: [-0.02, -0.46], neck: [0.03, -0.78], hands: [[0.27, -0.7 - lift], [0.02, -1.02]], feet: [[-0.1, 0], [0.1, 0]], face: 0.9, arms: [1, 1], legs: [-1, -1] } as Stance,
    brush: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.16, -0.56], [0.3, -0.86 - lift]], feet: [[-0.07, 0], [0.09, 0]], face: 0.8, arms: [1, 1] } as Stance,
    saw: { hip: [-0.05, -0.44], neck: [0.05, -0.74], hands: [[0.22, -0.6], [0.17, -0.55]], feet: [[-0.16, 0], [0.12, 0]], face: 0.9, arms: [1, 1], legs: [-1, -1] } as Stance,
    measure: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[-0.13, -0.5], [0.3, -0.87]], feet: [[-0.08, 0], [0.06, 0]], face: 0.9, arms: [-1, 1] } as Stance,
    tea: { ...STAND, hands: [[-0.12, -0.5], [0.13, -0.68]], arms: [1, -1], face: 0.3 } as Stance,
    blow: { hip: [-0.04, -0.46], neck: [0.05, -0.76], hands: [[-0.1, -0.44], [0.12, -0.5]], feet: [[-0.1, 0], [0.06, 0]], face: 1, arms: [1, 1] } as Stance,
  }[job];
  const [first, second] = stance.hands;
  if (job === 'chisel') {
    pen.line(steel, 0.028, [first[0] - 0.02, first[1] - 0.01], [first[0] + 0.12, first[1] + 0.02]);
    pen.line(wood, 0.036, [first[0] - 0.09, first[1] - 0.03], [first[0] - 0.01, first[1] - 0.01]);
  }
  drawPerson(pen, wear, stance, {
    mood: job === 'blow' ? 'open' : 'smile',
    head: (p) => winterHead(p, crew, stance.face, own[1] < 0.5),
    torso: (p) => {
      p.limb(scarf, [[0.05, 0.03], [0.075, 0.12], [0.06, 0.2]], [0.024, 0.026, 0.028]);
      p.limb(scarf, [[-0.07, 0.012], [0, 0.03], [0.07, 0.012]], [0.03, 0.032, 0.03]);
    },
  });
  const [hx, hy] = second;
  if (job === 'chisel') pen.at(hx, hy, 1, (p) => {
    p.line(wood, 0.026, [0, 0.03], [0.02, -0.12]);
    p.box(wood, -0.07, -0.2, 0.18, 0.09, 0.03);
  }, 0.5);
  if (job === 'brush') {
    pen.line(wood, 0.026, [hx - 0.05, hy + 0.04], [hx + 0.1, hy - 0.07]);
    pen.poly(scarf, [[hx + 0.07, hy - 0.09], [hx + 0.13, hy - 0.02], [hx + 0.2, hy - 0.1], [hx + 0.13, hy - 0.17]]);
  }
  if (job === 'saw') {
    pen.poly(steel, [[hx + 0.05, hy - 0.06], [hx + 0.48, hy - 0.02], [hx + 0.48, hy + 0.02], [hx + 0.05, hy + 0.06]]);
    for (let i = 0; i < 9; i++) pen.facet(look.ink, [hx + 0.09 + i * 0.04, hy + 0.055 - i * 0.004], [hx + 0.11 + i * 0.04, hy + 0.055 - i * 0.004], [hx + 0.1 + i * 0.04, hy + 0.03 - i * 0.004]);
    pen.box(wood, hx - 0.04, hy - 0.07, 0.1, 0.14, 0.04);
  }
  // A thumb helps to judge the proportions
  if (job === 'measure') pen.limb(wear.trim, [[hx, hy - 0.01], [hx, hy - 0.07]], [0.018, 0.017]);
  if (job === 'tea') {
    pen.box(mug, hx - 0.045, hy - 0.06, 0.09, 0.09, 0.015);
    pen.arc(mug, 0.02, hx + 0.055, hy - 0.015, 0.024, -1.4, 1.4);
    steam(pen, hx, hy - 0.08, 0.16);
  }
  if (job === 'blow') for (let i = 0; i < 3; i++) pen.curve(withAlpha(look.pale, 0.9), 0.014, [[0.2, -0.83 + i * 0.035], [0.3, -0.85 + i * 0.045], [0.38, -0.83 + i * 0.05]]);
}

function steam(pen: Pen, x: number, y: number, tall: number) {
  for (const s of [-1, 0, 1]) pen.curve(withAlpha(pen.look.pale, 0.75), tall * 0.09, [0, 0.3, 0.6, 1].map((t): Dot => [x + s * tall * 0.24 + Math.sin(t * 6 + s) * tall * 0.09, y - t * tall * (s ? 0.75 : 1)]));
}

/** A step ladder with its front to the right */
function ladder(pen: Pen, color: string, tall: number) {
  pen.line(deep(pen.look, color, 0.4), 0.024, [-0.03, -tall], [-0.2, 0]);
  for (const s of [0, 0.11]) pen.line(color, 0.03, [s - 0.02, -tall], [s + 0.05, 0]);
  for (let i = 1; i < 6; i++) pen.line(light(pen.look, color, 0.25), 0.026, [0.045 - (i / 6) * 0.065, -tall * (i / 6)], [0.155 - (i / 6) * 0.065, -tall * (i / 6)]);
}

/** Tea keeps the garden going */
function teaTable(pen: Pen, crew: Crew, cloth: string, pot: string) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.line(crew.wood, 0.03, [s * 0.18, -0.2], [s * 0.22, 0]);
  pen.form(cloth, (c) => {
    c.moveTo(-0.27, -0.25);
    c.lineTo(0.27, -0.25);
    c.lineTo(0.3, -0.12);
    for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.25 - i * 0.1, -0.08, 0.2 - i * 0.1, -0.12);
    c.closePath();
  });
  pen.ball(pot, -0.08, -0.35, 0.1, 0.09);
  pen.limb(pot, [[0.0, -0.33], [0.07, -0.38], [0.09, -0.43]], [0.026, 0.018, 0.013]);
  pen.arc(pot, 0.022, -0.18, -0.35, 0.05, 1.7, 4.6);
  pen.ball(light(look, pot, 0.3), -0.08, -0.45, 0.026);
  pen.box(light(look, pot, 0.3), -0.14, -0.435, 0.12, 0.02, 0.01);
  for (const [x, color] of [[0.14, crew.mug], [0.23, crew.scarf]] as const) pen.box(color, x - 0.032, -0.32, 0.064, 0.07, 0.012);
  steam(pen, 0.09, -0.46, 0.2);
  steam(pen, 0.19, -0.34, 0.12);
}

/** Fresh blocks arrive on a sled */
function sled(pen: Pen, ice: Ice, wood: string, own: readonly number[]) {
  pen.curve(wood, 0.026, [[-0.36, 0], [0.26, 0], [0.36, -0.05], [0.34, -0.12]]);
  for (const x of [-0.24, 0, 0.2]) pen.line(wood, 0.022, [x, 0], [x, -0.08]);
  pen.box(wood, -0.32, -0.11, 0.6, 0.035, 0.01);
  for (const [x, y, w, h] of [[-0.29, -0.11, 0.27, 0.22], [0.0, -0.11, 0.25, 0.18], [-0.2, -0.33, 0.26, 0.17]]) pen.at(x + w / 2, y, 1, (p) => {
    freeze(p, [cut([[-w / 2, 0], [w / 2, 0], [w / 2, -h], [-w / 2, -h]])], ice, h, own);
  });
  pen.curve(wood, 0.01, [[0.34, -0.12], [0.46, -0.16], [0.56, -0.12]]);
}

/** An ice man on holiday. He melts, and he means it. */
function meltingMan(pen: Pen, ice: Ice, cloth: string, lamp: string, own: readonly number[]) {
  const { look } = pen;
  // The puddle
  pen.blob(lerpColor(ice.mid, ice.dark, 0.35), [[-0.62, 0.02], [-0.3, -0.03], [0.2, -0.035], [0.6, 0.0], [0.5, 0.055], [0.05, 0.075], [-0.4, 0.06]], 0);
  pen.curve(ice.bright, 0.012, [[-0.4, 0.015], [-0.1, 0.03], [0.2, 0.02]]);
  // The heat lamp
  pen.line(look.ink, 0.03, [0.56, 0.0], [0.56, -0.86], [0.42, -0.97]);
  pen.line(look.ink, 0.03, [0.46, 0.01], [0.66, 0.01]);
  const beam = pen.ctx.createLinearGradient(0.3, -0.9, -0.1, -0.3);
  beam.addColorStop(0, withAlpha(lamp, 0.75));
  beam.addColorStop(1, withAlpha(lamp, 0));
  pen.facet(beam, [0.28, -0.98], [0.42, -0.82], [0.24, -0.1], [-0.52, -0.42]);
  pen.poly(cloth, [[0.46, -1.02], [0.24, -1.0], [0.44, -0.76], [0.5, -0.9]]);
  // The chair
  for (const [a, b] of [[[-0.5, -0.56], [0.28, 0]], [[0.4, -0.26], [-0.34, 0]]] as const) pen.line(look.ink, 0.042, a, b);
  for (const [a, b] of [[[-0.5, -0.56], [0.28, 0]], [[0.4, -0.26], [-0.34, 0]]] as const) pen.line(light(look, near(look, 30, 0.5), 0.15), 0.026, a, b);
  pen.form(cloth, (c) => {
    c.moveTo(-0.52, -0.6);
    c.quadraticCurveTo(-0.2, -0.1, 0.4, -0.27);
    c.lineTo(0.42, -0.22);
    c.quadraticCurveTo(-0.22, -0.02, -0.56, -0.55);
    c.closePath();
  });
  const body = [
    round([[-0.42, -0.6], [-0.24, -0.66], [-0.06, -0.44], [0.08, -0.28], [-0.02, -0.18], [-0.2, -0.24], [-0.36, -0.4]]),
    oval(-0.37, -0.75, 0.135, 0.145),
    tube([[-0.02, -0.28], [0.22, -0.4], [0.36, -0.28]], [0.08, 0.062, 0.05]),
    tube([[0.32, -0.3], [0.42, -0.26], [0.46, -0.36]], [0.05, 0.045, 0.035]),
    tube([[-0.24, -0.56], [-0.08, -0.36], [0.02, -0.46]], [0.055, 0.046, 0.042]),
  ];
  freeze(pen, body, ice, 0.86, own);
  drips(pen, ice, -0.3, 0.2, -0.17, own);
  drips(pen, ice, 0.2, 0.46, -0.23, own.slice(1));
  for (let i = 0; i < 5; i++) pen.disc(ice.bright, -0.3 + i * 0.13 + own[i] * 0.05, -0.02 - own[i + 1] * 0.09, 0.011, 0.016);
  // Sunglasses and a wide smile
  for (const s of [-1, 1]) pen.box(look.ink, -0.36 + s * 0.058 - 0.046, -0.8, 0.092, 0.062, [0.012, 0.012, 0.03, 0.03], 0);
  pen.line(look.ink, 0.016, [-0.49, -0.78], [-0.24, -0.78]);
  for (const s of [-1, 1]) pen.line(ice.bright, 0.01, [-0.36 + s * 0.058 - 0.018, -0.765], [-0.36 + s * 0.058 + 0.008, -0.785]);
  pen.arc(look.ink, 0.013, -0.35, -0.7, 0.05, 0.15, Math.PI - 0.25);
  // A drink with a small umbrella
  pen.poly(light(look, lamp, 0.3), [[0.0, -0.58], [0.1, -0.58], [0.075, -0.46], [0.025, -0.46]]);
  pen.line(look.ink, 0.008, [0.06, -0.56], [0.1, -0.68]);
  pen.poly(lamp, [[0.03, -0.66], [0.11, -0.73], [0.18, -0.65]]);
}
const ACROSS = 1.36;
const DOWN = 1.24;

// scheme-mode: semantic — a dusk toned from the palette's blue, foregrounds for the lamps inside the ice
export const iceSculptorGardens: PatternGenerator = {
  name: 'ice-sculptor-gardens',
  displayName: 'Ice Sculptor Gardens',
  description:
    'A winter evening garden of glowing ice sculptures: swan, castle, grand piano, whale and dancing bear, from the marked block to the polished figure, with chips in the air, goggled sculptors, warm tea and one ice man who melts on purpose. Frozen carving festival.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sculptureSize = getParam(options, paramDefs, 'sculptureSize');
    const clarity = getParam(options, paramDefs, 'clarity');
    const sculptors = getParam(options, paramDefs, 'sculptors');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 150);
    const scene = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.38 + (scene[1] - 0.5) * 0.2];
    const stride = pick([3, 5, 9], scene[2]);

    // The hour when the lamps come on
    const sky = near(look, 236, night ? 0.13 : 0.24);
    const glowSky = lerpColor(near(look, 330, night ? 0.3 : 0.46), sky, 0.25);
    const snow = lerpColor(near(look, 214, 0.86), pale, 0.4);
    const shade = lerpColor(near(look, 222, 0.6), snow, 0.25);
    const far = lerpColor(sky, shade, 0.4);
    const frozen = lerpColor(near(look, 200, 0.76), pale, 0.25);
    const wood = near(look, 28, 0.36);

    for (let row = Math.floor((-halfY - offY) / DOWN); row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const ground = offY + row * DOWN;
      if (ground - DOWN > halfY || ground + 0.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const [left, right] = [-halfX - 0.1, halfX + 0.1];
      const phase = row * 2.3 + scene[3] * 6;
      const air = ctx.createLinearGradient(0, ground - DOWN, 0, ground - 0.2);
      air.addColorStop(0, sky);
      air.addColorStop(0.55, lerpColor(sky, glowSky, 0.45));
      air.addColorStop(1, glowSky);
      pen.flat(air, left, ground - DOWN + 0.16, right - left, DOWN);
      // Icicles below the terrace above
      for (let i = Math.floor(left / 0.055); i * 0.055 < right; i++) {
        const t = Math.abs(Math.sin(i * 12.9898 + row * 7.1) * 43.7) % 1;
        const [x, y] = [i * 0.055, ground - DOWN + 0.15];
        const long = Math.max(0, Math.sin(i * 0.31 + phase) + 0.55) * (0.03 + t * t * 0.17);
        if (long > 0.012) pen.facet(i % 3 ? frozen : light(look, frozen, 0.6), [x - 0.026, y], [x + 0.034, y], [x + 0.004, y + long]);
      }

      const [from, to] = [Math.floor((left - shift) / ACROSS) - 1, Math.ceil((right - shift) / ACROSS) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const place = placeAt(row, col);
        const own = rolls(place, 24);
        const number = col * stride + row * 4 + Math.floor(scene[4] * SCULPTURES.length);
        const melts = wrap(col * 2 + row * 5 + Math.floor(scene[5] * 11), 11) === 0;
        const tint = brights[wrap(col + row * 2 + Math.floor(scene[6] * 7), brights.length)];
        const lamp = toned(look, tint, look.single ? 0.66 : 0.6);
        const ice: Ice = { look, clarity, glow: lamp, dark: toned(look, lerpColor(frozen, lamp, 0.3), 0.36), mid: frozen, bright: lerpColor(frozen, pale, 0.86), sky };
        return { col, own, melts, lamp, ice, crewRand: place, figure: SCULPTURES[wrap(number, SCULPTURES.length)], small: SCULPTURES[wrap(number + 5, SCULPTURES.length)], stage: wrap(col * 2 + row + Math.floor(scene[7] * 5), 5), x: shift + (col + 0.5) * ACROSS };
      });

      // ── Far away: stars, trees, finished pieces
      for (const { x, own } of cells) for (let i = 0; i < 6; i++) pen.disc(withAlpha(pale, 0.7), x + (own[i] - 0.5) * ACROSS, ground - DOWN * (0.62 + own[i + 6] * 0.36), 0.007 + own[i + 3] * 0.007);
      bank(pen, far, left, right, ground - 0.42, 0.5, 0.03, phase);
      for (const { x, own } of cells) {
        winterTree(pen, x + ACROSS * 0.5 - 0.22, ground - 0.4, 0.62 + own[2] * 0.16, deep(look, sky, 0.3), withAlpha(snow, 0.8), own);
        fir(pen, x + ACROSS * 0.5 + 0.26, ground - 0.36, 0.42 + own[3] * 0.12, lerpColor(near(look, 150, 0.2), sky, 0.35), lerpColor(snow, sky, 0.28));
      }
      // ── A string of lamps from post to post
      cells.forEach(({ col, x, lamp }) => {
        const post = x + ACROSS * 0.5;
        const high = ground - DOWN + 0.3;
        pen.line(deep(look, sky, 0.55), 0.022, [post, ground - 0.3], [post, high]);
        const wire = (t: number): Dot => [mix(post - ACROSS, post, t), high + Math.sin(t * Math.PI) * 0.13];
        pen.curve(deep(look, sky, 0.6), 0.01, [0, 0.25, 0.5, 0.75, 1].map(wire));
        for (let k = 1; k < 8; k++) {
          const [bx, by] = wire(k / 8);
          const color = light(look, [lamp, ...brights][wrap(k + col, Math.min(4, brights.length) + 1)], 0.3);
          pen.disc(withAlpha(color, 0.25), bx, by + 0.03, 0.06);
          pen.ball(color, bx, by + 0.03, 0.02, 0.026, 0, 0.008);
        }
      });
      bank(pen, lerpColor(shade, sky, 0.12), left, right, ground - 0.3, 0.6, 0.025, phase + 1.4);
      for (const { x, small, ice, own, lamp } of cells) {
        const at = x + ACROSS * 0.5 + 0.02;
        const glow = ctx.createRadialGradient(at, ground - 0.42, 0, at, ground - 0.42, 0.36);
        glow.addColorStop(0, withAlpha(lamp, 0.6));
        glow.addColorStop(1, withAlpha(lamp, 0));
        pen.disc(glow, at, ground - 0.42, 0.36);
        pen.at(at, ground - 0.24, 0.42, (p) => drawSculpture(p, small, 2, ice, own.slice(8)), 0, own[9] < 0.5);
      }
      bank(pen, snow, left, right, ground - 0.17, 0.8, 0.02, phase + 3);
      for (const { x, lamp } of cells) {
        const pool = ctx.createRadialGradient(x, ground - 0.01, 0, x, ground - 0.01, 0.66);
        pool.addColorStop(0, withAlpha(lamp, 0.75));
        pool.addColorStop(1, withAlpha(lamp, 0));
        ctx.save();
        ctx.translate(0, ground);
        ctx.scale(1, 0.24);
        ctx.translate(0, -ground);
        pen.disc(pool, x, ground - 0.01, 0.66);
        ctx.restore();
      }

      // ── The pieces everybody works on
      const size = sculptureSize * 0.88;
      const step = (stage: number) => (stage < 1 ? 0 : stage < 3 ? 1 : 2);
      for (const { x, own, figure, stage, melts, ice, lamp } of cells) {
        const halo = ctx.createRadialGradient(x, ground - 0.45, 0.1, x, ground - 0.45, 0.72);
        halo.addColorStop(0, withAlpha(lamp, 0.62));
        halo.addColorStop(1, withAlpha(lamp, 0));
        pen.disc(halo, x, ground - 0.45, 0.72);
        const flip = own[10] < 0.5;
        if (melts) {
          pen.at(x, ground - 0.02, size, (p) => meltingMan(p, ice, distinct(frozen, [near(look, 350, 0.55), ...brights], 90), near(look, 24, 0.66), own.slice(8)), 0, flip);
          continue;
        }
        const half = (figure.half + 0.06) * size;
        // A plinth of pressed snow
        pen.box(shade, x - half - 0.03, ground - 0.075, half * 2 + 0.06, 0.09, 0.03, 0);
        pen.box(light(look, snow, 0.5), x - half - 0.045, ground - 0.09, half * 2 + 0.09, 0.05, 0.025, 0);
        pen.at(x, ground - 0.08, size, (p) => {
          drawSculpture(p, figure, step(stage), ice, own.slice(8));
          if (step(stage) === 2) figure.alive?.(p, light(look, lamp, 0.45));
        }, 0, flip && step(stage) !== 1);
      }

      // ── Who works between two pieces
      cells.slice(0, -1).forEach(({ x, own, figure, stage, melts, ice, crewRand }, i) => {
        const next = cells[i + 1];
        const crew = (): Crew => {
          const wear = wearOf(look, crewRand, snow);
          const more = rolls(crewRand, 5);
          const hat = distinct(sky, [pick(brights, more[0]), ...brights, pale], 90);
          return { wear, hat, scarf: distinct(wear.top, [pick(brights, more[1]), ...brights, pale, ink], 90), tint: toned(look, pick(brights, more[2]), 0.42), steel: lerpColor(near(look, 210, 0.7), pale, 0.4), wood, mug: distinct(wear.trim, [pick(brights, more[3]), pale, ink], 80) };
        };
        const [one, two] = [crew(), crew()];
        const ways = rolls(crewRand, 10);
        const [a, b] = [x + (melts ? 0.56 : figure.half + 0.06) * size, next.x - (next.melts ? 0.56 : next.figure.half + 0.06) * size];
        const job = (cell: { stage: number; melts: boolean }, roll: number): Job => (cell.melts ? pick(['tea', 'measure'] as const, roll) : pick(([['measure', 'chisel', 'saw'], ['chisel', 'chisel', 'saw'], ['brush', 'measure', 'blow']] as const)[step(cell.stage)], roll));
        const left = (at: number) => pen.at(at, ground + 0.05, 0.46, (p) => sculptor(p, one, job({ stage, melts }, ways[0]), ways), 0, true);
        const right = (at: number) => pen.at(at, ground + 0.06, 0.46, (p) => sculptor(p, two, job(next, ways[1]), ways.slice(2)));
        const climb = (at: number) => {
          pen.at(at, ground + 0.03, 1, (p) => {
            ladder(p, light(look, wood, 0.25), 0.44);
            p.at(0.01, -0.3, 0.44, (q) => sculptor(q, one, step(stage) === 2 ? 'brush' : pick(['chisel', 'saw', 'measure'] as const, ways[2]), ways.slice(2)));
          }, 0, true);
        };
        if (own[11] > sculptors) return;
        const [wide, middle] = [b - a, (a + b) / 2];
        const way = Math.floor(own[12] * 7);
        if (wide > 0.5) {
          if (melts || way > 2) left(a + 0.1);
          else climb(a + 0.08);
          if (own[13] < sculptors) right(b - 0.1);
        } else if (way < 2 && !melts) climb(a + 0.08);
        else if (way === 6) pen.at(middle, ground + 0.08, 0.6, (p) => teaTable(p, two, distinct(snow, [near(look, 8, 0.5), ...brights], 90), distinct(snow, [pick(brights, ways[4]), ...brights, ink], 90)));
        else if (way === 5) pen.at(middle, ground + 0.09, 0.6, (p) => sled(p, ice, wood, own.slice(8)));
        else if (way < 4) left(Math.min(middle, a + 0.12));
        else right(Math.max(middle, b - 0.12));
      });

      // ── The edge of the terrace
      bank(pen, light(look, snow, 0.6), left, right, ground + 0.09, 0.09, 0.012, phase + 5);
      pen.flat(shade, left, ground + 0.15, right - left, 0.03);
    }
    ctx.restore();
  },
};
