import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'carSize', label: 'Car Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'screens', label: 'Screen Size', min: 0.7, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'nightLife', label: 'Night Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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
  const { skin, top, low, trim, shoe, skirt, cloth, child } = wear;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.12, (i ? 1 : -1) * (face ? 0.052 : 0.075));
    const hand = hands[i];
    const joint = elbow(shoulder, hand, 0.17, 0.17, arms[i]);
    pen.limb(skin, [shoulder, joint, hand], [0.03, 0.025, 0.018]);
    pen.ball(skin, hand[0], hand[1], 0.024, 0.024, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, joint, between(joint, hand, 0.6)], [0.037, 0.032, 0.028]);
  };
  const leg = (i: 0 | 1) => {
    const ankle: Dot = [feet[i][0], feet[i][1] - 0.036];
    const root = at(0.98, (i ? 1 : -1) * 0.032);
    const knee = elbow(root, ankle, 0.225, 0.225, legs[i]);
    if (skirt) pen.limb(skin, [root, knee, ankle], [0.048, 0.034, 0.021]);
    else pen.limb(low, [root, knee, between(knee, ankle, 0.93)], [0.055, 0.044, 0.034]);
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
  const body = [at(0, -0.035), at(0.07, -0.082), at(0.35, -0.076), at(0.66, -0.058), at(1.02, -0.07), at(1.08, 0), at(1.02, 0.07), at(0.66, 0.058), at(0.35, 0.076), at(0.07, 0.082), at(0, 0.035), at(0.03, 0)];
  pen.blob(top, body);
  if (pen.pixel > 50 && cloth > 0) pen.clip((c) => traceSmooth(c, body), () => {
    if (cloth === 1) for (const a of [0.22, 0.46, 0.7, 0.94]) pen.line(trim, 0.028, at(a, -0.12), at(a, 0.12));
    if (cloth === 2) for (let i = 0; i < 12; i++) pen.disc(trim, ...at(0.16 + Math.floor(i / 3) * 0.24, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.0125);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.12), at(0.3, 0.12), at(0.56, 0.12), at(0.56, -0.12));
    if (cloth === 4) pen.facet(trim, at(-0.05, -0.05), at(-0.05, 0.05), at(0.32, 0.01));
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
// ── Films without words. The screen is one unit wide, its centre lies at the origin. ─────────

interface Film {
  white: string;
  light: string;
  mid: string;
  dark: string;
  black: string;
}

const HIGH = 0.29;

/** A film star: everything in the tones of the film */
const star = (film: Film, more: Partial<Wear> = {}): Wear => ({ skin: film.white, hair: film.black, top: film.dark, low: film.black, trim: film.white, shoe: film.black, style: 0, skirt: false, cloth: 0, child: false, ...more });

type Scene = (pen: Pen, film: Film) => void;

const FILMS: readonly Scene[] = [
  // The cook wants his sausages back
  (pen, film) => {
    pen.flat(film.light, -0.6, -0.4, 1.2, 0.8);
    for (let i = 0; i < 5; i++) {
      const [x, h] = [-0.5 + i * 0.24, 0.24 + (i % 3) * 0.07];
      pen.flat(film.mid, x, 0.14 - h, 0.19, h);
      for (let k = 0; k < 6; k++) pen.flat(film.white, x + 0.03 + (k % 2) * 0.08, 0.17 - h + Math.floor(k / 2) * 0.09, 0.05, 0.05);
    }
    pen.flat(film.white, -0.6, 0.14, 1.2, 0.3);
    for (let i = 0; i < 6; i++) pen.line(film.mid, 0.008, [-0.5 + i * 0.2, 0.25], [-0.42 + i * 0.2, 0.25]);
    pen.at(-0.24, 0.23, 0.4, (p) => {
      drawPerson(p, star(film, { top: film.white, trim: film.dark, low: film.mid, style: 6, hair: film.black }), { hip: [0, -0.46], neck: [0.09, -0.76], hands: [[-0.2, -0.95], [0.38, -0.72]], feet: [[-0.3, -0.12], [0.26, -0.02]], face: 1, arms: [1, 1], legs: [-1, -1] }, {
        mood: 'open',
        head: (q) => {
          q.box(film.white, -0.07, -0.13, 0.14, 0.07, 0.01);
          for (const x of [-0.055, 0, 0.055]) q.ball(film.white, x, -0.15, 0.045);
        },
      });
      p.limb(film.dark, [[-0.3, -1.04], [-0.08, -1.0]], [0.035, 0.035]);
    });
    // The dog and a long string of sausages
    pen.at(0.21, 0.22, 0.26, (p) => {
      for (const [a, b] of [[-0.2, -0.42], [-0.14, 0.02], [0.2, 0.46], [0.26, 0.12]]) p.limb(film.black, [[a, -0.24], [b, -0.03]], [0.055, 0.035]);
      p.limb(film.black, [[-0.26, -0.3], [0.26, -0.33]], [0.13, 0.14]);
      p.limb(film.black, [[-0.36, -0.36], [-0.56, -0.56]], [0.03, 0.018]);
      p.ball(film.black, 0.44, -0.5, 0.15, 0.13);
      p.limb(film.black, [[0.5, -0.47], [0.66, -0.43]], [0.07, 0.05]);
      p.limb(film.dark, [[0.4, -0.6], [0.2, -0.52]], [0.05, 0.06]);
      p.disc(film.white, 0.49, -0.54, 0.022);
      for (let i = 0; i < 6; i++) p.ball(film.mid, 0.6 - i * 0.24, -0.28 - Math.sin(i * 0.9) * 0.16 - (i > 2 ? 0.34 : 0), 0.13, 0.055, 0.5 * Math.cos(i * 0.9), 0.03);
    });
  },
  // A kiss in front of the moon
  (pen, film) => {
    pen.flat(film.mid, -0.6, -0.4, 1.2, 0.8);
    pen.disc(film.light, 0, -0.03, 0.29);
    pen.disc(film.white, 0, -0.03, 0.235);
    for (const [x, y] of [[-0.42, -0.2], [-0.34, -0.08], [0.4, -0.17], [0.33, -0.23], [0.45, 0.02]]) pen.disc(film.white, x, y, 0.009);
    pen.blob(film.black, [[-0.7, 0.24], [-0.3, 0.19], [0.1, 0.21], [0.5, 0.18], [0.7, 0.22], [0.7, 0.5], [-0.7, 0.5]], 0);
    const shade = new Pen(pen.ctx, pen.look, pen.pixel, 0, film.black);
    for (const s of [-1, 1]) shade.at(s * 0.052, 0.21, 0.42, (p) => {
      const wear = star(film, { skirt: s > 0, style: s > 0 ? 3 : 0 });
      drawPerson(p, wear, { hip: [0.03, -0.46], neck: [0.0, -0.77], hands: [[-0.14, -0.66], [-0.16, -0.58]], feet: [[-0.02, 0], [s > 0 ? 0.2 : 0.1, s > 0 ? -0.12 : 0]], face: -1, arms: [-1, -1], legs: [1, 1] }, s < 0 ? { head: (q) => { q.box(film.black, -0.1, -0.065, 0.2, 0.022, 0.01); q.box(film.black, -0.062, -0.14, 0.124, 0.085, 0.012); } } : {});
    }, 0, s < 0);
    for (const [x, y, r] of [[0.0, -0.245, 0.026], [0.05, -0.2, 0.013]]) pen.form(film.dark, (c) => {
      c.moveTo(x, y + r);
      c.bezierCurveTo(x - r * 2, y - r * 0.4, x - r * 0.8, y - r * 1.5, x, y - r * 0.4);
      c.bezierCurveTo(x + r * 0.8, y - r * 1.5, x + r * 2, y - r * 0.4, x, y + r);
    }, 0);
  },
  // The giant tomato rolls into town
  (pen, film) => {
    pen.flat(film.light, -0.6, -0.4, 1.2, 0.8);
    for (let i = 0; i < 9; i++) {
      const h = 0.18 + ((i * 7) % 5) * 0.045;
      pen.flat(i % 2 ? film.mid : film.dark, -0.54 + i * 0.13, 0.2 - h, 0.115, h);
      for (let k = 0; k < 8; k++) pen.flat(film.white, -0.52 + i * 0.13 + (k % 2) * 0.045, 0.23 - h + Math.floor(k / 2) * 0.05, 0.02, 0.025);
    }
    pen.flat(film.white, -0.6, 0.19, 1.2, 0.3);
    pen.disc(film.mid, 0.16, 0.2, 0.26, 0.03);
    pen.blob(film.dark, [[-0.08, -0.06], [0.0, -0.21], [0.16, -0.23], [0.33, -0.21], [0.41, -0.05], [0.36, 0.12], [0.16, 0.19], [-0.03, 0.12]], 0.012);
    pen.arc(film.white, 0.02, 0.14, -0.02, 0.17, 3.4, 4.3);
    for (const a of [0, 1.2, 2.5, 3.8, 5]) pen.limb(film.black, [[0.17, -0.22], [0.17 + Math.cos(a) * 0.08, -0.22 + Math.sin(a) * 0.035]], [0.018, 0.005]);
    pen.limb(film.black, [[0.17, -0.22], [0.2, -0.27]], [0.013, 0.013]);
    // It looks hungry
    for (const s of [-1, 1]) {
      pen.disc(film.white, 0.11 + s * 0.07, -0.05, 0.036, 0.042);
      pen.disc(film.black, 0.1 + s * 0.07, -0.045, 0.017);
      pen.line(film.black, 0.014, [0.11 + s * 0.12, -0.13], [0.11 + s * 0.045, -0.1]);
    }
    pen.blob(film.black, [[0.0, 0.03], [0.11, 0.05], [0.22, 0.03], [0.18, 0.12], [0.11, 0.14], [0.04, 0.12]], 0);
    pen.poly(film.white, [[0.02, 0.035], [0.05, 0.075], [0.075, 0.045], [0.1, 0.08], [0.13, 0.05], [0.16, 0.075], [0.2, 0.035]], 0);
    for (const [x, s] of [[-0.28, 0.2], [-0.41, 0.18]]) pen.at(x, 0.26, s, (p) => drawPerson(p, star(film), { hip: [0, -0.46], neck: [-0.08, -0.76], hands: [[-0.22, -1.0], [0.16, -0.98]], feet: [[-0.28, -0.04], [0.26, -0.12]], face: 0.6, arms: [1, -1], legs: [1, 1] }, { mood: 'open' }));
  },
  // Over the hill towards the last cactus
  (pen, film) => {
    pen.flat(film.light, -0.6, -0.4, 1.2, 0.8);
    pen.disc(film.white, 0.18, 0.0, 0.19);
    for (const [y, h] of [[-0.05, 0.015], [0.03, 0.022]]) pen.flat(film.light, 0, y, 0.4, h);
    pen.poly(film.mid, [[-0.6, 0.12], [-0.46, -0.08], [-0.3, -0.08], [-0.26, 0.1], [0.24, 0.12], [0.3, -0.02], [0.44, -0.02], [0.5, 0.12], [0.6, 0.12], [0.6, 0.4], [-0.6, 0.4]], 0);
    pen.blob(film.black, [[-0.7, 0.22], [-0.3, 0.13], [0.1, 0.17], [0.5, 0.21], [0.7, 0.19], [0.7, 0.5], [-0.7, 0.5]], 0);
    pen.limb(film.black, [[0.38, 0.22], [0.38, -0.08]], [0.026, 0.024]);
    pen.limb(film.black, [[0.38, 0.1], [0.31, 0.08], [0.31, 0.0]], [0.017, 0.017, 0.015]);
    pen.limb(film.black, [[0.38, 0.06], [0.45, 0.04], [0.45, -0.04]], [0.017, 0.017, 0.015]);
    const shade = new Pen(pen.ctx, pen.look, pen.pixel, 0, film.black);
    shade.at(-0.12, 0.15, 0.44, (p) => {
      p.limb('', [[-0.22, -0.34], [0.2, -0.36]], [0.1, 0.095]);
      p.limb('', [[0.2, -0.38], [0.36, -0.58], [0.4, -0.64]], [0.09, 0.05, 0.05]);
      p.limb('', [[0.4, -0.64], [0.54, -0.54]], [0.052, 0.034]);
      p.poly('', [[0.36, -0.68], [0.38, -0.76], [0.42, -0.68]]);
      for (const points of [[[-0.26, -0.32], [-0.34, -0.18], [-0.46, -0.06]], [[-0.18, -0.32], [-0.16, -0.16], [-0.28, -0.02]], [[0.2, -0.32], [0.36, -0.26], [0.4, -0.12]], [[0.14, -0.3], [0.22, -0.16], [0.16, -0.02]]] as Dot[][]) p.limb('', points, [0.055, 0.032, 0.024]);
      p.limb('', [[-0.3, -0.38], [-0.46, -0.42], [-0.56, -0.24]], [0.03, 0.045, 0.012]);
      p.limb('', [[0.02, -0.42], [0.05, -0.68]], [0.075, 0.07]);
      p.limb('', [[0.06, -0.64], [0.2, -0.54], [0.3, -0.56]], [0.03, 0.026, 0.02]);
      p.limb('', [[0.02, -0.42], [0.1, -0.24], [0.06, -0.16]], [0.045, 0.034, 0.028]);
      p.disc('', 0.07, -0.8, 0.062);
      p.disc('', 0.07, -0.835, 0.15, 0.026);
      p.box('', 0.0, -0.93, 0.14, 0.1, 0.03);
    });
  },
  // Visitors choose a cow
  (pen, film) => {
    pen.flat(film.dark, -0.6, -0.4, 1.2, 0.8);
    for (const [x, y] of [[-0.44, -0.2], [-0.3, -0.24], [-0.36, -0.04], [0.42, -0.21], [0.34, -0.03], [0.46, 0.04], [-0.46, 0.08]]) pen.disc(film.white, x, y, 0.008);
    pen.facet(withAlpha(film.white, 0.82), [-0.1, -0.09], [0.1, -0.09], [0.24, 0.26], [-0.24, 0.26]);
    pen.blob(film.black, [[-0.7, 0.24], [-0.2, 0.21], [0.3, 0.24], [0.7, 0.21], [0.7, 0.5], [-0.7, 0.5]], 0);
    pen.form(film.white, (c) => c.ellipse(0, -0.14, 0.11, 0.1, 0, Math.PI, TAU), 0.012);
    pen.ball(film.mid, 0, -0.125, 0.26, 0.055);
    pen.disc(film.light, 0, -0.14, 0.2, 0.026);
    for (let i = -2; i <= 2; i++) pen.disc(film.white, i * 0.095, -0.1 + Math.abs(i) * -0.006, 0.017, 0.012);
    for (const s of [-1, 1]) pen.disc(film.black, s * 0.032, -0.175, 0.012, 0.018);
    // The cow takes it calmly
    pen.at(0, 0.13, 0.3, (p) => {
      for (const [a, b] of [[-0.2, -0.26], [-0.12, -0.06], [0.16, 0.12], [0.22, 0.3]]) p.limb(film.white, [[a, -0.06], [b, 0.16]], [0.04, 0.032], 0.03);
      p.limb(film.white, [[-0.2, -0.13], [0.22, -0.14]], [0.14, 0.13]);
      p.disc(film.black, -0.12, -0.16, 0.08, 0.06);
      p.disc(film.black, 0.12, -0.1, 0.06, 0.05);
      p.limb(film.white, [[0.3, -0.24], [0.44, -0.18]], [0.085, 0.065]);
      p.disc(film.mid, 0.46, -0.16, 0.055, 0.05);
      p.disc(film.black, 0.35, -0.27, 0.017);
      p.limb(film.black, [[0.26, -0.3], [0.18, -0.34]], [0.03, 0.02]);
      for (const x of [0.29, 0.37]) p.line(film.mid, 0.03, [x, -0.32], [x + 0.02, -0.4]);
      p.curve(film.white, 0.025, [[-0.33, -0.18], [-0.44, -0.12], [-0.42, 0.02]]);
    }, -0.16);
  },
  // The biggest cat of the city
  (pen, film) => {
    pen.flat(film.mid, -0.6, -0.4, 1.2, 0.8);
    pen.disc(film.light, -0.3, -0.14, 0.09);
    for (let i = 0; i < 8; i++) {
      const h = 0.12 + ((i * 5) % 4) * 0.05;
      pen.flat(film.dark, -0.54 + i * 0.145, 0.3 - h, 0.13, h);
      for (let k = 0; k < 6; k++) pen.flat(film.light, -0.52 + i * 0.145 + (k % 3) * 0.035, 0.325 - h + Math.floor(k / 3) * 0.05, 0.017, 0.025);
    }
    pen.poly(film.black, [[-0.09, 0.32], [-0.09, 0.08], [-0.05, 0.08], [-0.05, -0.02], [0.05, -0.02], [0.05, 0.08], [0.09, 0.08], [0.09, 0.32]], 0);
    pen.line(film.black, 0.012, [0, -0.02], [0, -0.27]);
    const fur = film.white;
    pen.limb(fur, [[0.1, 0.02], [0.24, 0.1], [0.24, 0.24]], [0.024, 0.024, 0.016], 0.014);
    pen.blob(fur, [[-0.09, -0.08], [0.06, -0.1], [0.13, 0.02], [0.1, 0.11], [-0.08, 0.11], [-0.12, 0.02]], 0.014);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.06, 0.07], [s * 0.05, 0.15]], [0.03, 0.026], 0.014);
    pen.limb(fur, [[-0.07, -0.05], [-0.18, -0.1], [-0.22, -0.17]], [0.032, 0.026, 0.03], 0.014);
    pen.limb(fur, [[0.05, -0.05], [0.0, 0.0], [-0.01, -0.05]], [0.03, 0.024, 0.024], 0.014);
    for (const s of [-1, 1]) pen.poly(fur, [[0.03 + s * 0.085, -0.16], [0.03 + s * 0.085, -0.265], [0.03 + s * 0.02, -0.215]], 0.014);
    pen.ball(fur, 0.03, -0.15, 0.1, 0.082, 0, 0.014);
    for (const s of [-1, 1]) {
      pen.disc(film.black, 0.025 + s * 0.04, -0.165, 0.012, 0.018);
      pen.line(film.dark, 0.006, [0.03 + s * 0.05, -0.13], [0.03 + s * 0.13, -0.14]);
    }
    pen.disc(film.black, 0.025, -0.138, 0.011, 0.008);
    // Small aeroplanes
    for (const [x, y, s] of [[-0.33, -0.2, 1], [0.36, -0.17, -1], [0.4, 0.02, -1]]) pen.at(x, y, 0.13, (p) => {
      p.limb(film.black, [[-0.42, 0.0], [0.3, 0.0]], [0.05, 0.12], 0);
      for (const dy of [-0.2, 0.12]) p.box(film.black, -0.04, dy, 0.3, 0.07, 0.03, 0);
      p.line(film.black, 0.03, [0.1, -0.2], [0.1, 0.15]);
      p.poly(film.black, [[-0.44, 0.02], [-0.5, -0.2], [-0.34, -0.04]], 0);
      p.disc(film.light, 0.45, 0, 0.03, 0.2);
    }, -0.15, s < 0);
  },
  // One dance under the lamps
  (pen, film) => {
    pen.flat(film.dark, -0.6, -0.4, 1.2, 0.8);
    for (const s of [-1, 1]) pen.facet(withAlpha(film.white, 0.3), [s * 0.42, -0.32], [s * 0.36, -0.32], [-s * 0.16, 0.24], [s * 0.2, 0.24]);
    for (let i = 0; i < 6; i++) pen.flat(film.mid, -0.5 + i * 0.18, -0.4, 0.035, 0.62);
    pen.flat(film.mid, -0.6, 0.2, 1.2, 0.3);
    pen.disc(film.white, 0.0, 0.235, 0.32, 0.036);
    pen.line(film.white, 0.008, [0, -0.32], [0, -0.23]);
    for (let i = -3; i <= 3; i++) {
      pen.curve(film.light, 0.007, [[0, -0.23], [i * 0.03, -0.2], [i * 0.045, -0.23]]);
      pen.disc(film.white, i * 0.045, -0.24, 0.014, 0.018);
    }
    pen.at(-0.06, 0.235, 0.42, (p) => drawPerson(p, star(film, { top: film.black, low: film.black, trim: film.white, cloth: 4 }), { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[-0.26, -0.98], [0.2, -0.6]], feet: [[-0.12, 0], [0.09, 0]], face: 0.8, arms: [-1, 1] }));
    pen.at(0.12, 0.235, 0.42, (p) => drawPerson(p, star(film, { top: film.white, low: film.white, hair: film.mid, style: 3, skirt: true }), { hip: [0.02, -0.46], neck: [0.1, -0.75], hands: [[-0.2, -0.74], [0.42, -0.98]], feet: [[-0.04, 0], [0.26, -0.24]], face: -0.6, arms: [1, 1], legs: [1, -1] }));
  },
  // Who is afraid of a small ghost
  (pen, film) => {
    pen.flat(film.dark, -0.6, -0.4, 1.2, 0.8);
    for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) pen.box(film.mid, -0.56 + i * 0.17 + (j % 2) * 0.08, -0.28 + j * 0.13, 0.15, 0.11, 0.01, 0.008);
    pen.form(film.black, (c) => {
      c.moveTo(-0.14, 0.24);
      c.lineTo(-0.14, -0.1);
      c.arc(0, -0.1, 0.14, Math.PI, TAU);
      c.lineTo(0.14, 0.24);
      c.closePath();
    }, 0);
    pen.flat(film.light, -0.6, 0.22, 1.2, 0.3);
    const lit = pen.ctx.createRadialGradient(0.07, 0.0, 0, 0.07, 0.0, 0.26);
    lit.addColorStop(0, withAlpha(film.white, 0.85));
    lit.addColorStop(1, withAlpha(film.white, 0));
    pen.disc(lit, 0.07, 0.0, 0.26);
    pen.form(film.white, (c) => {
      c.moveTo(-0.13, 0.26);
      c.bezierCurveTo(-0.12, 0.02, -0.12, -0.14, -0.03, -0.14);
      c.bezierCurveTo(0.06, -0.14, 0.05, 0.02, 0.08, 0.25);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.055 - i * 0.052, 0.21, 0.028 - i * 0.052, 0.26);
      c.closePath();
    }, 0.012);
    for (const s of [-1, 1]) pen.disc(film.black, -0.03 + s * 0.028, -0.06, 0.014, 0.021);
    pen.disc(film.black, -0.03, -0.01, 0.011, 0.016);
    pen.limb(film.white, [[0.03, 0.05], [0.1, 0.06]], [0.02, 0.018], 0.012);
    pen.box(film.light, 0.09, 0.0, 0.03, 0.07, 0.004, 0.01);
    pen.blob(film.white, [[0.105, -0.06], [0.12, -0.02], [0.105, 0.0], [0.09, -0.02]], 0);
    for (const s of [-1, 1]) pen.at(s * 0.37, 0.26, 0.44, (p) => drawPerson(p, star(film, { top: s < 0 ? film.white : film.mid, trim: film.dark, skirt: s > 0, style: s > 0 ? 2 : 1 }), { hip: [0.04, -0.44], neck: [0.12, -0.74], hands: [[0.02, -0.9], [0.24, -0.9]], feet: [[-0.02, 0], [0.12, 0]], face: -0.8, arms: [-1, 1], legs: [1, 1] }, { mood: 'open' }), 0, s < 0);
  },
  // Between two films
  (pen, film) => {
    pen.flat(film.light, -0.6, -0.4, 1.2, 0.8);
    pen.line(film.dark, 0.01, [-0.6, 0], [0.6, 0]);
    pen.line(film.dark, 0.01, [0, -0.4], [0, 0.4]);
    pen.form(film.mid, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.6, -Math.PI / 2, 0.9);
      c.closePath();
    }, 0);
    for (const r of [0.2, 0.235]) pen.arc(film.black, 0.014, 0, 0, r, 0, TAU);
    // A sleepy projector takes a break
    pen.blob(film.black, [[-0.08, -0.03], [0.05, -0.04], [0.09, 0.02], [0.05, 0.09], [-0.09, 0.09], [-0.1, 0.02]], 0);
    for (const [x, r] of [[-0.05, 0.05], [0.045, 0.04]]) {
      pen.disc(film.black, x, -0.08, r);
      for (const a of [0, 2.1, 4.2]) pen.disc(film.light, x + Math.cos(a) * r * 0.52, -0.08 + Math.sin(a) * r * 0.52, r * 0.24);
    }
    pen.poly(film.black, [[0.08, 0.0], [0.14, -0.02], [0.14, 0.06], [0.08, 0.05]], 0);
    for (const s of [-1, 1]) pen.arc(film.white, 0.01, -0.01 + s * 0.035, 0.02, 0.016, 0.2, Math.PI - 0.2);
  },
];

// ── Invented cars, one unit long, wheels on y = 0, their front to the right ─────────

interface CarPaint {
  body: string;
  trim: string;
  chrome: string;
  tyre: string;
  glass: string;
  seat: string;
  /** Light of the screen */
  glow: string;
  tail: string;
  wood: string;
}

interface CarShape {
  /** Behind everything: seats, open backs */
  back?: (pen: Pen, paint: CarPaint) => void;
  body: (c: Ctx) => void;
  /** The space behind the glass; people sit in it */
  cabin?: (c: Ctx) => void;
  /** Two-tone paint, chrome, lamps */
  finish: (pen: Pen, paint: CarPaint) => void;
  wheels: readonly (readonly [number, number])[];
  /** Neck heights of the people */
  seats: readonly Dot[];
  roof: number;
  /** Seats under the open sky */
  bed?: readonly Dot[];
  /** A window for bare feet, or an open boot */
  feet?: Dot;
  boot?: Dot;
}

const path = (...points: (Dot | readonly [number, number, number, number])[]) => (c: Ctx) => {
  points.forEach((p, i) => {
    if (p.length === 4) c.quadraticCurveTo(p[0], p[1], p[2], p[3]);
    else if (i) c.lineTo(p[0], p[1]);
    else c.moveTo(p[0], p[1]);
  });
  c.closePath();
};

const lamp = (pen: Pen, color: string, x: number, y: number, r: number) => {
  pen.disc(withAlpha(color, 0.3), x, y, r * 2.4);
  pen.ball(color, x, y, r * 0.8, r);
};

const CARS: readonly CarShape[] = [
  { // An open cruiser with fins like sails
    back: (pen, { seat }) => {
      for (const x of [-0.2, 0.06]) pen.box(seat, x - 0.075, -0.31, 0.07, 0.16, 0.025);
      pen.line(pen.look.ink, 0.014, [0.17, -0.27], [0.24, -0.38]);
      pen.facet(withAlpha(pen.look.pale, 0.4), [0.17, -0.27], [0.24, -0.39], [0.26, -0.27]);
    },
    body: path([-0.5, -0.09], [-0.52, -0.2, -0.54, -0.36], [-0.44, -0.33, -0.3, -0.27], [0.16, -0.26], [0.42, -0.25, 0.49, -0.18], [0.51, -0.09], [0.46, -0.06], [-0.46, -0.06]),
    finish: (pen, { trim, chrome, tail }) => {
      pen.form(trim, path([-0.5, -0.15], [-0.2, -0.17, 0.1, -0.2], [0.3, -0.21, 0.47, -0.17], [0.3, -0.15, 0.1, -0.15], [-0.2, -0.11, -0.5, -0.1]), 0);
      pen.line(chrome, 0.012, [-0.5, -0.095], [0.1, -0.15], [0.48, -0.17]);
      for (const y of [-0.25, -0.2]) lamp(pen, tail, -0.51, y, 0.02);
      lamp(pen, pen.look.pale, 0.48, -0.16, 0.026);
      pen.box(chrome, 0.42, -0.1, 0.11, 0.035, 0.015);
      pen.box(chrome, -0.53, -0.1, 0.1, 0.035, 0.015);
    },
    wheels: [[-0.3, 0.078], [0.3, 0.078]],
    seats: [[0.03, -0.31], [-0.22, -0.31]],
    roof: -0.3,
  },
  { // A glass egg on small wheels
    body: path([-0.24, -0.07], [-0.33, -0.2, -0.24, -0.27], [0.24, -0.27], [0.34, -0.2, 0.26, -0.07]),
    cabin: path([-0.245, -0.265], [-0.23, -0.5, 0.0, -0.51], [0.23, -0.5, 0.245, -0.265]),
    finish: (pen, { trim, chrome, tail }) => {
      pen.form(trim, (c) => c.ellipse(0, -0.17, 0.12, 0.07, 0, 0, TAU), 0.008);
      pen.line(chrome, 0.018, [-0.26, -0.265], [0.26, -0.265]);
      lamp(pen, pen.look.pale, 0.25, -0.19, 0.03);
      lamp(pen, tail, -0.255, -0.18, 0.02);
      pen.line(chrome, 0.01, [0.0, -0.51], [0.0, -0.62]);
      pen.ball(tail, 0, -0.63, 0.016);
    },
    wheels: [[-0.18, 0.06], [0.18, 0.06]],
    seats: [[0.09, -0.32], [-0.1, -0.32]],
    roof: -0.51,
  },
  { // A holiday loaf with curtains
    body: path([-0.44, -0.07], [-0.46, -0.3], [-0.46, -0.48, -0.34, -0.49], [0.24, -0.49], [0.34, -0.48, 0.38, -0.32], [0.46, -0.28, 0.46, -0.18], [0.46, -0.07]),
    cabin: path([-0.4, -0.28], [-0.4, -0.43], [0.24, -0.43], [0.31, -0.42, 0.335, -0.28]),
    finish: (pen, { body, trim, chrome, tail, seat }) => {
      for (const x of [-0.19, 0.03]) pen.flat(body, x - 0.012, -0.44, 0.024, 0.17);
      for (const x of [-0.39, -0.21, -0.17]) pen.form(seat, path([x, -0.43], [x + 0.05, -0.43], [x + 0.03, -0.36, x + 0.045, -0.28], [x, -0.28]), 0.006);
      pen.form(trim, path([-0.455, -0.24], [0.1, -0.24], [0.24, -0.24, 0.46, -0.2], [0.46, -0.075], [-0.445, -0.075]), 0.008);
      pen.line(chrome, 0.012, [-0.45, -0.24], [0.1, -0.24], [0.45, -0.2]);
      pen.line(pen.look.ink, 0.007, [0.03, -0.24], [0.03, -0.08]);
      lamp(pen, pen.look.pale, 0.44, -0.17, 0.03);
      lamp(pen, tail, -0.44, -0.16, 0.02);
      for (const [x, w, color] of [[-0.26, 0.22, seat], [0.0, 0.16, trim]] as const) pen.box(color, x - w / 2, -0.565, w, 0.075, 0.02);
    },
    wheels: [[-0.27, 0.072], [0.28, 0.072]],
    seats: [[0.17, -0.32], [-0.08, -0.32]],
    roof: -0.5,
    feet: [-0.28, -0.32],
  },
  { // A farm pick-up with round cheeks
    back: (pen, { seat }) => pen.blob(seat, [[-0.46, -0.24], [-0.36, -0.34], [-0.2, -0.32], [-0.08, -0.34], [-0.02, -0.24]]),
    body: path([-0.49, -0.09], [-0.49, -0.25], [-0.02, -0.25], [0.0, -0.44, 0.06, -0.45], [0.16, -0.45], [0.22, -0.44, 0.25, -0.28], [0.44, -0.29, 0.47, -0.18], [0.48, -0.09], [0.4, -0.07], [-0.44, -0.07]),
    cabin: path([0.035, -0.28], [0.04, -0.4, 0.08, -0.41], [0.15, -0.41], [0.19, -0.4, 0.21, -0.28]),
    finish: (pen, { body, chrome, tail, wood, trim }) => {
      pen.box(wood, -0.48, -0.235, 0.45, 0.04, 0.005, 0.006);
      pen.box(wood, -0.48, -0.17, 0.45, 0.04, 0.005, 0.006);
      for (const x of [-0.29, 0.31]) pen.form(deep(pen.look, body, 0.16), (c) => c.ellipse(x, -0.075, 0.125, 0.115, 0, Math.PI, TAU), 0.01);
      for (let i = 0; i < 4; i++) pen.line(chrome, 0.008, [0.45, -0.23 + i * 0.026], [0.48, -0.225 + i * 0.026]);
      lamp(pen, pen.look.pale, 0.4, -0.22, 0.03);
      lamp(pen, tail, -0.485, -0.13, 0.018);
      pen.box(trim, 0.03, -0.2, 0.17, 0.025, 0.01, 0);
    },
    wheels: [[-0.29, 0.085], [0.31, 0.085]],
    seats: [[0.12, -0.3]],
    bed: [[-0.14, -0.35], [-0.31, -0.34]],
    roof: -0.45,
  },
  { // The family wagon with planks
    body: path([-0.49, -0.08], [-0.5, -0.24], [-0.47, -0.42, -0.4, -0.42], [0.08, -0.43], [0.18, -0.41, 0.25, -0.27], [0.46, -0.27, 0.49, -0.16], [0.49, -0.07], [-0.47, -0.07]),
    cabin: path([-0.44, -0.26], [-0.42, -0.375, -0.38, -0.38], [0.07, -0.385], [0.13, -0.38, 0.19, -0.26]),
    finish: (pen, { body, wood, chrome, tail, seat }) => {
      for (const x of [-0.25, -0.05]) pen.flat(body, x - 0.011, -0.39, 0.022, 0.13);
      pen.box(wood, -0.475, -0.22, 0.64, 0.095, 0.015, 0.008);
      for (let i = 0; i < 5; i++) pen.line(deep(pen.look, wood, 0.35), 0.006, [-0.36 + i * 0.11, -0.215], [-0.36 + i * 0.11, -0.13]);
      pen.line(chrome, 0.012, [-0.4, -0.45], [0.06, -0.455]);
      for (const x of [-0.36, -0.16, 0.03]) pen.line(chrome, 0.01, [x, -0.45], [x, -0.42]);
      for (const [x, w, h, color] of [[-0.29, 0.17, 0.07, seat], [-0.1, 0.14, 0.055, tail]] as const) pen.box(color, x - w / 2, -0.455 - h, w, h, 0.015);
      lamp(pen, pen.look.pale, 0.465, -0.17, 0.027);
      lamp(pen, tail, -0.485, -0.19, 0.02);
      pen.box(chrome, 0.41, -0.09, 0.11, 0.03, 0.012);
    },
    wheels: [[-0.29, 0.075], [0.3, 0.075]],
    seats: [[0.06, -0.3], [-0.15, -0.3], [-0.34, -0.29]],
    roof: -0.43,
    boot: [-0.47, -0.26],
  },
  { // A drop of water, painted for speed
    body: path([-0.52, -0.08], [-0.4, -0.3, -0.12, -0.41], [0.04, -0.45, 0.16, -0.38], [0.24, -0.3, 0.27, -0.27], [0.47, -0.24, 0.49, -0.13], [0.48, -0.06], [-0.5, -0.06]),
    cabin: path([-0.12, -0.26], [-0.14, -0.33, -0.08, -0.36], [0.05, -0.41, 0.13, -0.35], [0.17, -0.31, 0.2, -0.26]),
    finish: (pen, { body, trim, chrome, tail }) => {
      pen.flat(body, 0.0, -0.4, 0.02, 0.15);
      pen.form(trim, path([-0.51, -0.075], [-0.2, -0.2, 0.0, -0.2], [0.3, -0.21, 0.48, -0.14], [0.2, -0.17, 0.0, -0.15], [-0.2, -0.14, -0.51, -0.065]), 0);
      pen.form(deep(pen.look, body, 0.18), (c) => c.ellipse(-0.27, -0.07, 0.12, 0.09, 0, Math.PI, TAU), 0.01);
      for (let i = 0; i < 4; i++) pen.line(pen.look.ink, 0.008, [-0.3 + i * 0.035, -0.29 - i * 0.017], [-0.32 + i * 0.035, -0.25 - i * 0.017]);
      lamp(pen, pen.look.pale, 0.45, -0.17, 0.03);
      lamp(pen, tail, -0.47, -0.105, 0.018);
      pen.box(chrome, 0.42, -0.075, 0.1, 0.028, 0.012);
    },
    wheels: [[-0.27, 0.07], [0.32, 0.078]],
    seats: [[0.09, -0.29], [-0.05, -0.29]],
    roof: -0.43,
    feet: [-0.05, -0.29],
  },
  { // Grandmother's tall box
    body: path([-0.34, -0.12], [-0.34, -0.54], [0.12, -0.54], [0.12, -0.3], [0.36, -0.29], [0.38, -0.12]),
    cabin: path([-0.3, -0.33], [-0.3, -0.49], [0.09, -0.49], [0.09, -0.33]),
    finish: (pen, { body, trim, chrome, tail }) => {
      pen.flat(body, -0.12, -0.5, 0.024, 0.18);
      pen.box(trim, -0.38, -0.57, 0.54, 0.035, 0.012);
      pen.line(trim, 0.012, [-0.34, -0.29], [0.36, -0.27]);
      for (let i = 0; i < 4; i++) pen.line(pen.look.ink, 0.008, [0.17 + i * 0.04, -0.25], [0.17 + i * 0.04, -0.16]);
      pen.form(pen.look.ink, path([-0.46, -0.1], [-0.4, -0.23, -0.26, -0.22], [-0.16, -0.21, -0.14, -0.1], [0.12, -0.1], [0.15, -0.23, 0.29, -0.22], [0.42, -0.22, 0.46, -0.1], [0.4, -0.08], [-0.42, -0.08]), 0.006);
      pen.line(chrome, 0.011, [-0.14, -0.1], [0.12, -0.1]);
      pen.box(chrome, 0.36, -0.31, 0.03, 0.17, 0.008);
      lamp(pen, pen.look.pale, 0.41, -0.28, 0.036);
      lamp(pen, tail, -0.36, -0.28, 0.02);
      pen.disc(chrome, 0.375, -0.33, 0.016);
    },
    wheels: [[-0.28, 0.1], [0.3, 0.1]],
    seats: [[0.02, -0.36], [-0.21, -0.36]],
    roof: -0.57,
  },
  { // Three wheels and a cold box
    body: path([-0.36, -0.1], [-0.36, -0.36], [0.06, -0.36], [0.08, -0.44, 0.13, -0.45], [0.22, -0.45], [0.29, -0.42, 0.32, -0.28], [0.37, -0.22, 0.38, -0.12], [0.36, -0.08], [-0.34, -0.08]),
    cabin: path([0.1, -0.29], [0.11, -0.4, 0.14, -0.41], [0.21, -0.41], [0.25, -0.38, 0.275, -0.29]),
    finish: (pen, { trim, chrome, tail, seat }) => {
      for (let i = 0; i < 5; i++) pen.flat(i % 2 ? trim : pen.look.pale, -0.33 + i * 0.072, -0.335, 0.072, 0.19);
      pen.box(seat, -0.39, -0.385, 0.48, 0.035, 0.012);
      // A big ice cream on the roof
      pen.poly(near(pen.look, 34, 0.6), [[-0.2, -0.53], [-0.07, -0.53], [-0.135, -0.385]]);
      for (const [x, y, color] of [[-0.175, -0.555, seat], [-0.095, -0.555, pen.look.pale], [-0.135, -0.62, trim]] as const) pen.ball(color, x, y, 0.05);
      lamp(pen, pen.look.pale, 0.35, -0.2, 0.028);
      lamp(pen, tail, -0.355, -0.14, 0.018);
      pen.line(chrome, 0.012, [0.1, -0.24], [0.31, -0.24]);
    },
    wheels: [[-0.22, 0.066], [0.27, 0.066]],
    seats: [[0.18, -0.32]],
    roof: -0.45,
  },
  { // All bonnet, hardly any seat
    back: (pen, { seat }) => pen.box(seat, -0.34, -0.3, 0.07, 0.14, 0.025),
    body: path([-0.48, -0.1], [-0.5, -0.24, -0.38, -0.24], [-0.1, -0.24], [0.3, -0.3, 0.48, -0.16], [0.52, -0.1, 0.46, -0.06], [-0.44, -0.06]),
    finish: (pen, { body, trim, chrome, tail }) => {
      pen.form(trim, path([-0.08, -0.24], [0.25, -0.28, 0.45, -0.17], [0.42, -0.15], [0.2, -0.23, -0.08, -0.205]), 0);
      pen.form(deep(pen.look, body, 0.18), (c) => c.ellipse(0.31, -0.07, 0.115, 0.12, 0, Math.PI, TAU), 0.01);
      for (let i = 0; i < 3; i++) pen.limb(chrome, [[0.02 + i * 0.07, -0.18], [-0.0 + i * 0.07, -0.09], [-0.12 + i * 0.02, -0.075]], [0.014, 0.014, 0.012], 0.006);
      pen.ball(pen.look.pale, -0.33, -0.15, 0.045);
      pen.facet(withAlpha(pen.look.pale, 0.55), [-0.13, -0.24], [-0.16, -0.33], [-0.1, -0.33], [-0.07, -0.245]);
      lamp(pen, pen.look.pale, 0.45, -0.18, 0.034);
      lamp(pen, tail, -0.475, -0.17, 0.018);
    },
    wheels: [[-0.33, 0.082], [0.31, 0.082]],
    seats: [[-0.23, -0.3]],
    roof: -0.28,
  },
  { // Tomorrow's car, as somebody dreamed it
    body: path([-0.53, -0.16], [-0.42, -0.22, -0.24, -0.25], [0.2, -0.26], [0.42, -0.24, 0.53, -0.15], [0.4, -0.08, 0.2, -0.07], [-0.3, -0.07], [-0.46, -0.1, -0.53, -0.16]),
    cabin: path([-0.22, -0.25], [-0.2, -0.46, 0.0, -0.47], [0.2, -0.46, 0.22, -0.25]),
    finish: (pen, { body, trim, chrome, tail, seat }) => {
      pen.form(trim, path([-0.53, -0.16], [0.0, -0.21, 0.53, -0.15], [0.0, -0.14, -0.53, -0.16]), 0);
      for (const [a, b] of [[-0.42, -0.2]]) {
        pen.form(body, path([a - 0.06, -0.19], [a - 0.14, -0.42], [b - 0.08, -0.24]));
        pen.line(seat, 0.014, [a - 0.12, -0.38], [a + 0.02, -0.23]);
      }
      pen.poly(chrome, [[-0.54, -0.2], [-0.47, -0.21], [-0.47, -0.13], [-0.54, -0.12]]);
      pen.blob(tail, [[-0.54, -0.19], [-0.64, -0.18], [-0.7, -0.16], [-0.64, -0.14], [-0.54, -0.13]], 0);
      for (let i = 0; i < 4; i++) pen.disc(pen.look.pale, -0.12 + i * 0.1, -0.12, 0.018);
      lamp(pen, pen.look.pale, 0.48, -0.16, 0.024);
      pen.line(chrome, 0.016, [-0.23, -0.25], [0.23, -0.255]);
    },
    wheels: [[-0.24, 0.055], [0.26, 0.055]],
    seats: [[0.09, -0.3], [-0.09, -0.3]],
    roof: -0.47,
  },
];
type Crew = readonly Wear[];

/** The dog that has borrowed the car: a head with ears in the wind */
function dogHead(pen: Pen, fur: string, scarf: string) {
  const { look } = pen;
  const ear = deep(look, fur, 0.4);
  pen.blob(scarf, [[-0.06, 0.09], [0.06, 0.09], [0.1, 0.16], [0, 0.2], [-0.1, 0.16]]);
  pen.ball(fur, 0, 0, 0.085, 0.09);
  pen.blob(light(look, fur, 0.45), [[0.02, -0.01], [0.09, 0.0], [0.13, 0.03], [0.11, 0.07], [0.03, 0.075]]);
  pen.disc(look.ink, 0.13, 0.015, 0.02, 0.016);
  pen.limb(ear, [[-0.03, -0.07], [-0.1, -0.03], [-0.11, 0.05]], [0.03, 0.036, 0.026]);
  pen.disc(look.ink, 0.045, -0.025, 0.012, 0.014);
  pen.curve(look.ink, 0.009, [[0.12, 0.045], [0.08, 0.06], [0.05, 0.05]]);
}

function popcorn(pen: Pen, x: number, y: number, size: number, stripe: string) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    for (let i = 0; i < 7; i++) p.ball(light(look, near(look, 48, 0.85), 0.4), -0.32 + (i % 4) * 0.21, -0.52 - Math.floor(i / 4) * 0.16, 0.14, 0.13, 0, 0.05);
    p.poly(look.pale, [[-0.42, -0.45], [0.42, -0.45], [0.3, 0.4], [-0.3, 0.4]], 0.07);
    for (const s of [-0.24, 0.04]) p.facet(stripe, [s, -0.44], [s + 0.2, -0.44], [s * 0.72 + 0.14, 0.39], [s * 0.72, 0.39]);
  });
}

/**
 * A parked car with its guests. `story` picks what happens in it: 0 popcorn,
 * 1 bare feet, 2 a dog at the wheel, 3 somebody on the roof, 4 a sleeper,
 * 5 stowaways in the boot.
 */
function drawCar(pen: Pen, shape: CarShape, paint: CarPaint, crew: Crew, story: number, life: number, own: readonly number[]) {
  const { ctx, look } = pen;
  const { body, chrome, tyre, glass, glow, seat, tail } = paint;
  const { cabin, seats, roof } = shape;
  pen.disc(withAlpha(look.ink, 0.45), 0, 0.012, 0.56, 0.04);
  const guests = seats.slice(0, 1 + Math.round(life * (seats.length - 1) + 0.2));
  const people = () => guests.forEach(([x, y], i) => {
    const wear = crew[i % crew.length];
    if (story === 2 && i === 0) {
      pen.at(x, y - 0.055, 0.78, (p) => dogHead(p, near(look, 30, 0.6), tail));
      return;
    }
    if (story === 1 && i === 1 && shape.feet) return;
    pen.at(x, y + 0.28, 0.5, (p) => drawPerson(p, wear, { hip: [0, -0.3], neck: [0.02, -0.63], hands: [[-0.12, -0.4], [0.14, -0.44]], feet: [[0, 0], [0, 0]], face: 0.75, arms: [1, -1], nod: story === 4 && i === 0 ? 0.5 : -0.12 }, { half: true, mood: story === 4 && i === 0 ? 'closed' : own[i] < 0.4 ? 'open' : 'smile' }));
  });
  for (const [i, [x, y]] of (shape.bed ?? []).entries()) if (life > 0.4 + i * 0.2) pen.at(x, y + 0.28, 0.5, (p) => drawPerson(p, crew[(i + 1) % crew.length], { hip: [-0.08, -0.3], neck: [0, -0.62], hands: [[0.2, -0.5], [0.17, -0.42]], feet: [[0, 0], [0, 0]], face: 0.75, arms: [1, 1], nod: -0.14 }, { half: true }));
  shape.back?.(pen, paint);
  if (cabin) {
    // Roof and posts first, then the lit inside
    pen.form(body, shape.body);
    pen.form(body, cabin);
    pen.form(glass, cabin, 0.012);
    pen.clip(cabin, () => {
      people();
      ctx.fillStyle = withAlpha(glow, 0.2);
      ctx.fillRect(-1, -1, 2, 2);
      for (const x of [-0.3, 0.02]) pen.facet(withAlpha(look.pale, 0.2), [x, -0.2], [x + 0.06, -0.2], [x + 0.2, -0.6], [x + 0.14, -0.6]);
    });
  } else {
    people();
    pen.form(body, shape.body);
  }
  // Light of the film on every upper edge
  pen.clip(shape.body, () => {
    const lit = ctx.createLinearGradient(0, roof, 0, -0.06);
    lit.addColorStop(0, withAlpha(glow, 0.55));
    lit.addColorStop(0.5, withAlpha(glow, 0.08));
    lit.addColorStop(1, withAlpha(look.ink, 0.35));
    if (!cabin) pen.flat(lit, -1, -1, 2, 1.1);
    else {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-1, -1, 2, 1.2);
      cabin(ctx);
      ctx.clip('evenodd');
      pen.flat(lit, -1, -1, 2, 1.1);
      ctx.restore();
    }
    ctx.save();
    ctx.translate(0, 0.008);
    pen.stroke(withAlpha(light(look, glow, 0.5), 0.95), 0.02, shape.body);
    ctx.restore();
  });
  shape.finish(pen, paint);
  for (const [x, r] of shape.wheels) {
    pen.ball(tyre, x, -r, r);
    pen.disc(chrome, x, -r, r * 0.62);
    pen.disc(body, x, -r, r * 0.4);
    pen.disc(chrome, x, -r, r * 0.16);
  }
  // Arms, feet and other things that hang out
  const [sx, sy] = seats[0];
  if (story === 1) {
    const [fx, fy] = shape.feet ?? [sx - 0.1, sy];
    for (const k of [0, 1]) pen.at(fx + k * 0.05, fy + 0.03, 1, (p) => {
      p.limb(crew[1].low, [[0, 0.02], [-0.02, -0.03]], [0.021, 0.02]);
      p.limb(crew[1].skin, [[-0.02, -0.03], [-0.035, -0.08]], [0.015, 0.014]);
      p.ball(crew[1].skin, -0.03, -0.1, 0.02, 0.034, -0.25);
      for (let i = 0; i < 3; i++) p.disc(crew[1].skin, -0.045 + i * 0.013, -0.137, 0.008);
    }, k * 0.3);
  }
  if (story === 0 || story === 2) popcorn(pen, sx + 0.1, sy + 0.05, 0.085, tail);
  if (story === 3) {
    // The best seats are on the roof
    pen.box(seat, -0.17, roof - 0.02, 0.34, 0.03, 0.012);
    for (const [k, x] of [[1, -0.09], [2, 0.08]] as const) if (k === 1 || life > 0.5) pen.at(x, roof - 0.01, 0.46, (p) => drawPerson(p, crew[k % crew.length], { hip: [0, -0.06], neck: [-0.01, -0.38], hands: k === 1 ? [[-0.18, -0.03], [0.2, -0.26]] : [[-0.15, -0.3], [0.16, -0.02]], feet: [[0.26, 0.05], [0.32, 0.05]], face: 0.7, legs: [1, 1], arms: [1, -1], nod: -0.15 }));
    popcorn(pen, 0.01, roof - 0.045, 0.085, tail);
  }
  if (story === 5 && shape.boot) {
    const [bx, by] = shape.boot;
    pen.poly(body, [[bx + 0.03, by - 0.16], [bx - 0.17, by - 0.19], [bx - 0.175, by - 0.165], [bx + 0.02, by - 0.13]]);
    for (const k of [0, 1]) pen.at(bx - 0.05 - k * 0.03, by + 0.02 + k * 0.075, 0.5, (p) => drawHead(p, crew[k + 1 < crew.length ? k + 1 : 0], -0.9, 'smile'));
  }
  if (story === 4) for (const [i, x] of [0, 1, 2].entries()) pen.ball(withAlpha(look.pale, 0.75), sx + 0.09 + x * 0.035, roof - 0.03 - x * 0.05, 0.012 + i * 0.006, 0.012 + i * 0.006, 0, 0.005);
}

/** Cars in the second row, seen from behind against the light */
function drawTail(pen: Pen, color: string, glow: string, tail: string, kind: number, own: readonly number[]) {
  const { look } = pen;
  const back = deep(look, color, 0.42);
  pen.disc(withAlpha(look.ink, 0.4), 0, 0.01, 0.36, 0.04);
  const [half, tall] = [[0.26, 0.5], [0.24, 0.62], [0.2, 0.52]][kind];
  const roof = (c: Ctx) => {
    c.moveTo(-half, -0.27);
    c.bezierCurveTo(-half * 0.9, -tall, -half * 0.7, -tall, 0, -tall);
    c.bezierCurveTo(half * 0.7, -tall, half * 0.9, -tall, half, -0.27);
    c.closePath();
  };
  pen.form(back, roof);
  pen.clip(roof, () => {
    pen.box(glow, -half * 0.74, -tall + 0.05, half * 1.48, tall - 0.33, 0.04, 0);
    // Two heads, close together or not at all
    const gap = own[0] < 0.5 ? 0.055 : 0.1;
    if (own[1] < 0.85) for (const s of [-1, 1]) {
      pen.disc(look.ink, s * gap, -0.38, 0.055, 0.062);
      pen.disc(look.ink, s * gap, -0.27, 0.085, 0.065);
    }
  });
  pen.stroke(light(look, glow, 0.5), 0.022, (c) => {
    c.moveTo(-half * 0.86, -tall * 0.8);
    c.bezierCurveTo(-half * 0.75, -tall, -half * 0.6, -tall, 0, -tall);
    c.bezierCurveTo(half * 0.6, -tall, half * 0.75, -tall, half * 0.86, -tall * 0.8);
  });
  for (const s of [-1, 1]) pen.box(look.ink, s * 0.22 - 0.045, -0.09, 0.09, 0.09, 0.02, 0);
  pen.box(back, -0.32, -0.3, 0.64, 0.24, [0.09, 0.09, 0.04, 0.04]);
  pen.line(light(look, glow, 0.3), 0.016, [-0.27, -0.285], [0.27, -0.285]);
  for (const s of [-1, 1]) lamp(pen, tail, s * 0.25, -0.2, 0.034);
  pen.box(light(look, back, 0.5), -0.09, -0.17, 0.18, 0.07, 0.012, 0);
  pen.box(light(look, back, 0.3), -0.33, -0.09, 0.66, 0.03, 0.012, 0);
}

/** The small box with the sound of the film */
function speaker(pen: Pen, metal: string, glow: string) {
  pen.line(pen.look.ink, 0.026, [0, 0], [0, -0.34]);
  pen.line(metal, 0.014, [0, 0], [0, -0.34]);
  pen.curve(pen.look.ink, 0.008, [[0.03, -0.3], [0.06, -0.18], [0.03, -0.12], [0.0, -0.16]]);
  for (const s of [-1, 1]) {
    pen.box(metal, s * 0.045 - 0.036, -0.38, 0.072, 0.09, 0.018);
    for (let i = 0; i < 3; i++) pen.line(pen.look.ink, 0.007, [s * 0.045 - 0.02, -0.36 + i * 0.022], [s * 0.045 + 0.02, -0.36 + i * 0.022]);
  }
  pen.line(light(pen.look, glow, 0.5), 0.01, [-0.075, -0.385], [0.075, -0.385]);
}

/** Popcorn, sausages, something cold: a hut with a striped roof */
function snackBar(pen: Pen, wall: string, stripe: string, glow: string, keeper: Wear) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.4), 0, 0.0, 0.42, 0.04);
  pen.box(wall, -0.33, -0.56, 0.66, 0.56, 0.01);
  pen.flat(glow, -0.27, -0.46, 0.54, 0.24);
  pen.clip((c) => c.rect(-0.27, -0.46, 0.54, 0.24), () => {
    pen.at(-0.06, 0.05, 0.56, (p) => drawPerson(p, keeper, { hip: [0, -0.4], neck: [0, -0.68], hands: [[-0.17, -0.5], [0.24, -0.6]], feet: [[0, 0], [0, 0]], face: 0.4 }, {
      half: true,
      head: (q) => q.poly(look.pale, [[-0.08, -0.05], [0.08, -0.05], [0.05, -0.12], [-0.05, -0.12]]),
    }));
    popcorn(pen, 0.17, -0.265, 0.1, stripe);
  });
  pen.box(light(look, wall, 0.4), -0.36, -0.235, 0.72, 0.035, 0.01);
  for (let i = 0; i < 8; i++) pen.form(i % 2 ? look.pale : stripe, (c) => {
    const x = -0.38 + i * 0.095;
    c.moveTo(x * 0.86, -0.6);
    c.lineTo((x + 0.095) * 0.86, -0.6);
    c.lineTo(x + 0.095, -0.45);
    c.quadraticCurveTo(x + 0.0475, -0.4, x, -0.45);
    c.closePath();
  }, 0.007);
  // The sign: a sausage that waves
  pen.line(look.ink, 0.018, [0, -0.6], [0, -0.68]);
  pen.limb(near(look, 36, 0.66), [[-0.2, -0.7], [0, -0.68], [0.2, -0.7]], [0.05, 0.06, 0.05]);
  pen.limb(near(look, 10, 0.44), [[-0.25, -0.745], [0, -0.725], [0.25, -0.745]], [0.034, 0.038, 0.034]);
  pen.curve(near(look, 48, 0.8), 0.014, [-0.2, -0.12, -0.04, 0.04, 0.12, 0.2].map((x, i): Dot => [x, -0.74 + (i % 2) * 0.022]));
  for (let i = 0; i < 9; i++) pen.disc(light(look, glow, 0.6), -0.32 + i * 0.08, -0.615, 0.013);
}

/** Watches from behind the fence and has not paid */
function drawCow(pen: Pen, hide: string, spot: string, glow: string) {
  const { look } = pen;
  for (const [a, b] of [[-0.24, -0.25], [-0.15, -0.13], [0.14, 0.13], [0.23, 0.25]]) pen.limb(hide, [[a, -0.24], [b, -0.02]], [0.042, 0.03]);
  pen.blob(hide, [[-0.31, -0.42], [-0.1, -0.44], [0.2, -0.45], [0.32, -0.36], [0.28, -0.2], [0.0, -0.16], [-0.27, -0.19]]);
  pen.clip((c) => traceSmooth(c, [[-0.31, -0.42], [-0.1, -0.44], [0.2, -0.45], [0.32, -0.36], [0.28, -0.2], [0.0, -0.16], [-0.27, -0.19]]), () => {
    pen.disc(spot, -0.16, -0.36, 0.1, 0.08, 0.3);
    pen.disc(spot, 0.12, -0.24, 0.09, 0.07);
    pen.line(withAlpha(glow, 0.9), 0.022, [-0.3, -0.42], [0.2, -0.445]);
  });
  pen.curve(hide, 0.02, [[-0.31, -0.4], [-0.39, -0.3], [-0.36, -0.18]]);
  pen.at(0.33, -0.52, 1, (p) => {
    for (const s of [-1, 1]) {
      p.limb(spot, [[s * 0.06, -0.03], [s * 0.15, -0.045]], [0.022, 0.03]);
      p.limb(look.pale, [[s * 0.04, -0.075], [s * 0.07, -0.12]], [0.014, 0.006]);
    }
    p.blob(hide, [[-0.075, -0.07], [0.075, -0.07], [0.08, 0.03], [0.06, 0.12], [-0.06, 0.12], [-0.08, 0.03]]);
    p.ball(near(look, 8, 0.72), 0, 0.1, 0.075, 0.05);
    for (const s of [-1, 1]) {
      p.disc(look.ink, s * 0.035, 0.0, 0.013, 0.017);
      p.disc(look.ink, s * 0.028, 0.095, 0.01, 0.012);
    }
  });
}

/** A waiter on eight wheels */
function skater(pen: Pen, wear: Wear, treat: string, own: readonly number[]) {
  const { look } = pen;
  drawPerson(pen, wear, { hip: [0, -0.5], neck: [0.09, -0.8], hands: [[-0.2, -0.62], [0.27, -1.02]], feet: [[-0.3, -0.16 - own[0] * 0.08], [0.07, -0.045]], face: 0.8, arms: [1, -1], legs: [1, -1] }, {
    head: (p) => {
      p.box(wear.trim, -0.075, -0.075, 0.15, 0.03, 0.012);
      p.form(wear.trim, (c) => {
        c.moveTo(-0.06, -0.075);
        c.quadraticCurveTo(0, -0.15, 0.075, -0.075);
        c.closePath();
      });
    },
  });
  for (const [x, y] of [[-0.3, -0.13 - own[0] * 0.08], [0.09, -0.02]]) for (const dx of [-0.03, 0.05]) pen.ball(wear.trim, x + dx, y, 0.024, 0.024, 0, 0.014);
  pen.box(near(look, 210, 0.75), 0.12, -1.07, 0.34, 0.028, 0.012);
  pen.poly(look.pale, [[0.16, -1.22], [0.26, -1.22], [0.24, -1.075], [0.18, -1.075]]);
  pen.ball(treat, 0.21, -1.235, 0.055, 0.04);
  pen.line(wear.top, 0.014, [0.22, -1.25], [0.27, -1.33]);
  popcorn(pen, 0.37, -1.135, 0.13, wear.top);
}
const ACROSS = 1.72;
const DOWN = 1.58;

// scheme-mode: semantic — a night toned from the palette's blue, foregrounds for cars, clothes and the light of each film
export const driveInScreenNights: PatternGenerator = {
  name: 'drive-in-screen-nights',
  displayName: 'Drive-In Screen Nights',
  description:
    'Summer nights at the drive-in cinema: huge glowing screens show silent films with a sausage chase, a kiss and a giant tomato, and their light falls on dream cars with fins, bare feet, popcorn, a dog at the wheel, skating waiters and a cow that watches for free. Retro outdoor movie.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const carSize = getParam(options, paramDefs, 'carSize');
    const screens = getParam(options, paramDefs, 'screens');
    const nightLife = getParam(options, paramDefs, 'nightLife');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 165);
    const scene = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.009);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.55 + (scene[1] - 0.5) * 0.24];
    const [left, right] = [-halfX - 0.1, halfX + 0.1];
    const stride = pick([1, 2, 4], scene[2]);

    const sky = near(look, 236, night ? 0.11 : 0.16);
    const dusk = lerpColor(near(look, 300, night ? 0.3 : 0.42), sky, 0.25);
    const field = lerpColor(near(look, 140, night ? 0.16 : 0.26), sky, 0.4);
    const chrome = lerpColor(near(look, 210, 0.72), pale, 0.4);

    for (let row = Math.floor((-halfY - offY) / DOWN); row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const ground = offY + row * DOWN;
      if (ground - DOWN > halfY || ground + 0.35 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const air = ctx.createLinearGradient(0, ground - DOWN + 0.2, 0, ground - 0.42);
      air.addColorStop(0, sky);
      air.addColorStop(0.55, lerpColor(sky, dusk, 0.35));
      air.addColorStop(1, dusk);
      // The light of these screens never falls back on the row above
      const top = ground - DOWN + 0.19;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, right - left, DOWN + 0.3);
      ctx.clip();
      pen.flat(air, left, top, right - left, DOWN);

      const [from, to] = [Math.floor((left - shift) / ACROSS) - 1, Math.ceil((right - shift) / ACROSS) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const place = placeAt(row, col);
        const own = rolls(place, 30);
        const tint = brights[wrap(col * 2 + row + Math.floor(scene[3] * 7), brights.length)];
        const glow = toned(look, tint, look.single ? 0.8 : 0.74);
        const film: Film = { white: lerpColor(glow, pale, 0.84), light: lerpColor(glow, pale, 0.42), mid: toned(look, glow, 0.56), dark: toned(look, glow, 0.24), black: toned(look, glow, 0.06) };
        return { col, own, place, glow, film, show: wrap(col * stride + row * 5 + Math.floor(scene[4] * FILMS.length), FILMS.length), x: shift + (col + 0.5) * ACROSS };
      });

      // ── Stars, moonlit hills and trees
      for (const { x, own } of cells) {
        for (let i = 0; i < 9; i++) pen.disc(withAlpha(pale, 0.75), x + (((own[i] * 3.7 + i * 0.31) % 1) - 0.5) * ACROSS, ground - DOWN + 0.22 + own[i + 9] * 0.62, 0.004 + own[i + 3] * 0.006);
      }
      pen.form(lerpColor(field, sky, 0.45), (c) => {
        c.moveTo(left, ground);
        for (let i = Math.floor(left / 0.06); i * 0.06 < right + 0.06; i++) {
          const x = i * 0.06;
          c.lineTo(x, ground - 0.62 + Math.sin(x * 1.9 + row * 2.1) * 0.07 + Math.sin(x * 4.3 + row) * 0.025);
        }
        c.lineTo(right, ground);
        c.closePath();
      }, 0);
      const half = 0.62 * screens;
      const base = ground - 0.44;
      const cy = base - 0.09 - HIGH * 2 * half;
      for (const { x, own } of cells) for (let i = 0; i < 4; i++) {
        const [tx, tall] = [x + ACROSS / 2 + (i - 1.5) * 0.12, 0.26 + own[i + 12] * 0.24];
        const leaf = lerpColor(near(look, 140, 0.1), sky, 0.25);
        pen.poly(leaf, [[tx, ground - 0.44 - tall], [tx + 0.09, ground - 0.42], [tx - 0.09, ground - 0.42]], 0);
        pen.poly(leaf, [[tx, ground - 0.5 - tall], [tx + 0.06, ground - 0.5 - tall * 0.4], [tx - 0.06, ground - 0.5 - tall * 0.4]], 0);
      }

      // ── The screens
      for (const { x, own, glow, film, show } of cells) {
        const halo = ctx.createRadialGradient(x, cy, half * 0.3, x, cy, half * 1.75);
        halo.addColorStop(0, withAlpha(light(look, glow, 0.2), 0.95));
        halo.addColorStop(0.5, withAlpha(glow, 0.42));
        halo.addColorStop(1, withAlpha(glow, 0));
        pen.disc(halo, x, cy, half * 1.75);
        const [w, h] = [half * 2, half * 4 * HIGH];
        for (let i = -2; i <= 2; i++) {
          pen.line(film.black, 0.026, [x + i * half * 0.42, base + 0.02], [x + i * half * 0.42, cy + h / 2]);
          if (i < 2) pen.line(film.black, 0.013, [x + i * half * 0.42, base], [x + (i + 1) * half * 0.42, cy + h / 2]);
        }
        pen.box(film.black, x - half - 0.04, cy - h / 2 - 0.04, w + 0.08, h + 0.08, 0.02);
        pen.clip((c) => c.rect(x - half, cy - h / 2, w, h), () => {
          pen.at(x, cy, w, (p) => FILMS[show](p, film), 0, false, 0.012);
          // Scratches of an old copy, and a light centre
          for (let i = 0; i < 4; i++) pen.line(withAlpha(film.white, 0.4), 0.004, [x + (own[i + 5] - 0.5) * w, cy - h / 2], [x + (own[i + 5] - 0.5) * w + 0.01, cy + h / 2]);
          const shine = ctx.createRadialGradient(x, cy, 0, x, cy, half * 1.1);
          shine.addColorStop(0, withAlpha(film.white, 0.3));
          shine.addColorStop(0.6, withAlpha(film.white, 0));
          shine.addColorStop(1, withAlpha(film.black, 0.16));
          pen.flat(shine, x - half, cy - h / 2, w, h);
        });
      }

      // ── The field in the light of the films
      pen.form(field, (c) => {
        c.moveTo(left, ground + 0.3);
        for (let i = Math.floor(left / 0.07); i * 0.07 < right + 0.07; i++) c.lineTo(i * 0.07, ground - 0.43 + Math.sin(i * 0.23 + row) * 0.012);
        c.lineTo(right + 0.07, ground + 0.3);
        c.closePath();
      }, 0);
      pen.clip((c) => c.rect(left, ground - 0.44, right - left, 0.6), () => {
        for (const { x, glow } of cells) {
          ctx.save();
          ctx.translate(x, ground - 0.42);
          ctx.scale(1, 0.55);
          const pool = ctx.createRadialGradient(0, 0, 0, 0, 0, 0.95);
          pool.addColorStop(0, withAlpha(light(look, glow, 0.3), 0.95));
          pool.addColorStop(0.45, withAlpha(glow, 0.5));
          pool.addColorStop(1, withAlpha(glow, 0));
          pen.disc(pool, 0, 0, 0.95);
          ctx.restore();
        }
      });

      // ── Second row, from behind
      const paintOf = (glow: string, own: readonly number[], k: number): CarPaint => {
        const body = distinct(field, [brights[wrap(Math.floor(own[k] * 9), brights.length)], ...brights, pale], 80);
        const trim = distinct(body, [pale, pick(brights, own[k + 1])], 80);
        return { body, trim, chrome, tyre: lerpColor(ink, sky, 0.15), glass: lerpColor(sky, glow, 0.42), seat: distinct(body, [pick(brights, own[k + 2]), ...brights, pale, ink], 80), glow, tail: near(look, 4, 0.52), wood: near(look, 28, 0.5) };
      };
      for (const { x, own, glow } of cells) for (const k of [0, 1, 2, 3]) {
        if (k === 3 && own[14] > 0.6) continue;
        const dx = (k - 1.35) * 0.4 + (own[15 + k] - 0.5) * 0.08;
        const paint = paintOf(glow, own, 16 + k);
        pen.at(x + dx, ground - 0.235, 0.4, (p) => drawTail(p, paint.body, light(look, glow, 0.25), paint.tail, Math.floor(own[20 + k] * 3), own.slice(k)), 0, false, 0.018);
      }

      // ── First row, and everybody who has something else to do
      const slot = ACROSS / 2;
      const cars = cells.flatMap(({ col, x, own, place, glow }) => [0, 1].map((k) => {
        const crew = [0, 1, 2].map(() => wearOf(look, place, field));
        const number = (col * 2 + k) * 3 + row * 4 + Math.floor(scene[5] * CARS.length);
        const story = wrap((col * 2 + k) * 2 + row * 3 + Math.floor(scene[6] * 7), 7);
        return { x: x + (k - 0.5) * slot + (own[24 + k] - 0.5) * 0.05, own: own.slice(k * 5), roll: own[26 + k], crew, glow, k, shape: CARS[wrap(number, CARS.length)], paint: paintOf(glow, own, k * 4), story: story === 6 ? 0 : story, mirror: own[28 + k] < 0.5, number: col * 2 + k };
      }));
      for (const car of cars) {
        const { x, own, crew, glow, shape, paint, story, mirror, roll, number } = car;
        const place = wrap(number + row * 2 + Math.floor(scene[7] * 7), 7);
        const [one] = crew;
        if (place === 2 && nightLife > 0.3) {
          pen.at(x, ground, 0.98, (p) => snackBar(p, distinct(field, [near(look, 40, 0.7), pale], 80), near(look, 4, 0.5), light(look, near(look, 46, 0.8), 0.3), one));
          pen.at(x + 0.34, ground + 0.05, 0.42, (p) => drawPerson(p, crew[1], { ...STAND, hands: [[-0.28, -0.6], [-0.05, -0.5]], face: -0.8, arms: [-1, 1] }));
          continue;
        }
        pen.at(x + (mirror ? 0.41 : -0.41), ground - 0.03, 0.9, (p) => speaker(p, chrome, glow));
        pen.at(x, ground, 0.76 * carSize, (p) => drawCar(p, shape, paint, crew, story === 5 && !shape.boot ? 3 : story, nightLife, own), 0, mirror);
        if (roll < nightLife * 0.26) pen.at(x + (mirror ? -0.4 : 0.4), ground + 0.07, 0.4, (p) => skater(p, { ...crew[2], skirt: own[3] < 0.5 }, near(look, 350, 0.66), own), 0, own[4] < 0.5);
      }

      // ── The fence at the end of the field
      const post = near(look, 30, night ? 0.3 : 0.42);
      pen.flat(lerpColor(field, sky, 0.25), left, ground + 0.12, right - left, 0.03);
      for (const { x, own, glow } of cells) if (own[13] < nightLife * 0.34) pen.at(x + (own[12] - 0.5) * 0.9, ground + 0.2, 0.52, (p) => drawCow(p, lerpColor(pale, sky, 0.08), ink, glow), 0, own[11] < 0.5);
      for (let i = Math.floor((left - offX) / 0.215) - 1; i * 0.215 + offX < right + 0.2; i++) {
        const px = i * 0.215 + offX;
        for (const y of [0.065, 0.125]) pen.flat(post, px, ground + y, 0.215, 0.022);
        pen.box(light(look, post, 0.12), px - 0.014, ground + 0.03, 0.028, 0.16, 0.006, 0.007);
      }
      pen.form(lerpColor(field, ink, 0.35), (c) => {
        c.moveTo(left, ground + 0.24);
        for (let i = Math.floor(left / 0.03); i * 0.03 < right + 0.06; i++) c.lineTo(i * 0.03, ground + 0.165 + (i % 2 ? 0.022 : 0) + Math.sin(i * 1.7) * 0.008);
        c.lineTo(right, ground + 0.24);
        c.closePath();
      }, 0);
      ctx.restore();
    }
    ctx.restore();
  },
};
