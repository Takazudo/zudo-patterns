import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'machinery', label: 'Machinery', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
// ── The factory ─────────

interface Works {
  pen: Pen;
  look: Look;
  /** Share of the machines that are there */
  machinery: number;
  workers: number;
  /** The same random numbers in the same order for each figure, from 0 to 1 */
  roll: (n: number) => number;
  steel: string;
  warm: string;
  cool: string;
  brass: string;
  wood: string;
  leaf: string;
}

type Box = readonly [x: number, y: number, w: number, h: number];

function cog({ pen, look }: Works, color: string, x: number, y: number, r: number, turn = 0) {
  const teeth = r > 0.03 ? 10 : 8;
  pen.form(color, (c) => {
    for (let i = 0; i < teeth * 4; i++) {
      const a = turn + ((i - 0.5) / (teeth * 4)) * TAU;
      const far = i % 4 < 2 ? r : r * 0.78;
      c.lineTo(x + Math.cos(a) * far, y + Math.sin(a) * far);
    }
    c.closePath();
  });
  pen.disc(light(look, color, 0.45), x, y, r * 0.42);
  pen.disc(deep(look, color, 0.6), x, y, r * 0.17);
}

/** A round pipe with a light edge */
function pipe({ pen, look }: Works, color: string, width: number, points: readonly Dot[]) {
  pen.curve(deep(look, color, 0.62), width + pen.rim * 1.6, points);
  pen.curve(color, width, points);
  pen.curve(light(look, color, 0.5), width * 0.24, points.map(([x, y]): Dot => [x - width * 0.16, y - width * 0.16]));
}

const flange = ({ pen, look }: Works, color: string, x: number, y: number, w: number, h: number) => pen.box(light(look, color, 0.2), x - w / 2, y - h / 2, w, h, Math.min(w, h) * 0.3);

function gauge({ pen, look, warm }: Works, x: number, y: number, r: number, turn: number) {
  pen.ball(look.pale, x, y, r);
  pen.arc(warm, r * 0.3, x, y, r * 0.66, -0.9, 0.2);
  pen.line(look.ink, r * 0.2, [x, y], [x + Math.cos(turn) * r * 0.7, y + Math.sin(turn) * r * 0.7]);
}

const WORKER = 0.078;
type Job = 'pull' | 'stir' | 'carry' | 'sweep' | 'read' | 'climb' | 'wave' | 'shovel' | 'oil' | 'slide';
const JOBS: Record<Job, { pose: Stance; tool?: (pen: Pen, tone: string) => void }> = {
  pull: { pose: { ...STAND, neck: [-0.08, -0.76], hands: [[0.12, -0.98], [0.16, -0.9]], feet: [[-0.1, 0], [0.12, 0]], face: 1 } },
  stir: { pose: { ...STAND, neck: [0.03, -0.78], hands: [[0.24, -0.62], [0.27, -0.56]], face: 1 }, tool: (p) => p.line(p.look.ink, 0.045, [0.25, -0.72], [0.42, -0.3]) },
  carry: { pose: { ...STAND, neck: [0, -0.78], hands: [[0.22, -0.56], [0.24, -0.54]], feet: [[-0.13, -0.02], [0.13, 0]], face: 1 }, tool: (p, tone) => {
    for (const k of [0, 1, 2]) p.box([tone, p.look.pale, p.look.ink][k], 0.1 + (k % 2) * 0.03, -0.64 - k * 0.1, 0.32, 0.1, 0.02);
  } },
  sweep: { pose: { ...STAND, neck: [0.06, -0.77], hands: [[0.2, -0.7], [0.26, -0.52]], feet: [[-0.1, 0], [0.09, 0]], face: 1 }, tool: (p, tone) => {
    p.line(deep(p.look, tone, 0.4), 0.04, [0.12, -0.9], [0.42, -0.1]);
    p.poly(tone, [[0.36, -0.14], [0.5, -0.19], [0.6, 0.0], [0.38, 0.02]]);
  } },
  read: { pose: { ...STAND, hands: [[-0.12, -0.6], [0.12, -0.6]] }, tool: (p, tone) => {
    p.poly(tone, [[-0.2, -0.7], [0, -0.66], [0.2, -0.7], [0.2, -0.5], [0, -0.45], [-0.2, -0.5]]);
    p.line(p.look.pale, 0.03, [0, -0.66], [0, -0.45]);
  } },
  climb: { pose: { ...STAND, hands: [[-0.09, -1.02], [0.1, -0.88]], feet: [[-0.07, -0.16], [0.08, 0]], face: 0 } },
  wave: { pose: { ...STAND, hands: [[-0.12, -0.5], [0.24, -1.02]] } },
  shovel: { pose: { ...STAND, neck: [0.1, -0.74], hands: [[0.12, -0.52], [0.3, -0.42]], feet: [[-0.12, 0], [0.12, 0]], face: 1 }, tool: (p, tone) => {
    p.line(deep(p.look, tone, 0.4), 0.045, [0.0, -0.62], [0.48, -0.26]);
    p.poly(tone, [[0.42, -0.34], [0.62, -0.26], [0.56, -0.08], [0.4, -0.16]]);
  } },
  oil: { pose: { ...STAND, neck: [0.04, -0.78], hands: [[-0.1, -0.5], [0.28, -0.72]], face: 1 }, tool: (p, tone) => {
    p.poly(tone, [[0.22, -0.66], [0.4, -0.66], [0.36, -0.84], [0.27, -0.84]]);
    p.line(tone, 0.035, [0.38, -0.8], [0.54, -0.94]);
  } },
  slide: { pose: { hip: [0, -0.2], neck: [-0.14, -0.48], hands: [[0.0, -0.78], [-0.3, -0.74]], feet: [[0.34, -0.06], [0.38, -0.02]], face: 1 } },
};

/** One of the small people. `n` is their place in the plan, so that fewer workers leave the others where they are. */
function worker(works: Works, n: number, x: number, y: number, job: Job, { size = 1, flip = false, hat = 0, turn = 0 }: { size?: number; flip?: boolean; hat?: number; turn?: number } = {}) {
  const { pen, look, roll } = works;
  if (roll(n) >= works.workers) return;
  const wear = wearOf(look, forkRand(() => roll(n + 0.5)), look.pale);
  const { pose, tool } = JOBS[job];
  pen.at(x, y, WORKER * size, (p) => {
    drawPerson(p, { ...wear, child: true }, pose, {
      head: (h) => {
        if (hat === 1) { // Cook
          h.box(look.pale, -0.06, -0.1, 0.12, 0.06, 0.01);
          for (const dx of [-0.045, 0, 0.045]) h.ball(look.pale, dx, -0.125, 0.036);
        } else if (hat === 2) { // Helmet
          h.form(works.brass, (c) => {
            c.arc(0, -0.025, 0.076, Math.PI, TAU);
            c.closePath();
          });
          h.line(works.brass, 0.024, [-0.09, -0.024], [0.09, -0.024]);
        }
      },
    });
    tool?.(p, wear.trim);
  }, turn, flip, 0.03);
}

/** A room of the doll's house: wall, floor and what is in it */
function room({ pen, look }: Works, wall: string, [x, y, w, h]: Box, draw: () => void) {
  pen.clip((c) => c.rect(x, y, w, h), () => {
    pen.flat(wall, x, y, w, h);
    draw();
    pen.flat(withAlpha(look.ink, 0.14), x, y, w, 0.012);
  });
}

// ── What the organs do ─────────

/** Bellows for lungs, a pump for the heart */
function chest(works: Works, wall: string, [x, y, w, h]: Box) {
  const { pen, look, warm, cool, brass, roll } = works;
  const lung = near(look, 350, 0.62);
  const floor = y + h;
  const mid = x + w / 2;
  room(works, wall, [x, y, w, h], () => {
    for (let i = 0; i * 0.03 < w; i++) pen.flat(light(look, wall, 0.4), x + i * 0.03, y, 0.012, h);
    for (const s of [-1, 1]) {
      const cx = mid + s * Math.min(w * 0.29, 0.13);
      const [bw, open] = [Math.min(0.058, w * 0.17), 0.094 - (s < 0 ? 0.0 : 0.024) * (roll(1) < 0.5 ? 1 : 0.2)];
      const top = floor - open - 0.012;
      pen.box(works.wood, cx - bw * 1.08, floor - 0.014, bw * 2.16, 0.012, 0.004);
      const folds = 4;
      pen.form(lung, (c) => {
        const step = open / folds;
        c.moveTo(cx - bw * 0.8, top);
        c.lineTo(cx + bw * 0.8, top);
        for (let i = 0; i < folds; i++) {
          c.lineTo(cx + bw * 1.12, top + (i + 0.5) * step);
          c.lineTo(cx + bw * 0.8, top + (i + 1) * step);
        }
        for (let i = folds; i > 0; i--) {
          c.lineTo(cx - bw * 0.8, top + i * step);
          c.lineTo(cx - bw * 1.12, top + (i - 0.5) * step);
        }
        c.closePath();
      });
      for (let i = 0; i < folds; i++) {
        const fy = top + (i + 0.5) * (open / folds);
        pen.line(deep(look, lung, 0.4), 0.005, [cx - bw * 1.1, fy], [cx + bw * 1.1, fy]);
        pen.line(light(look, lung, 0.5), 0.004, [cx - bw * 0.74, fy + (open / folds) * 0.46], [cx + bw * 0.74, fy + (open / folds) * 0.46]);
      }
      pen.box(works.wood, cx - bw * 0.95, top - 0.012, bw * 1.9, 0.014, 0.005);
      pipe(works, cool, 0.013, [[cx, top - 0.01], [cx - s * 0.004, y + 0.02], [mid + s * 0.02, y + 0.006], [mid, y - 0.03]]);
    }
    // The heart beats time
    const hy = floor - 0.066;
    pipe(works, warm, 0.012, [[mid + 0.02, hy - 0.02], [mid + 0.034, y + 0.03], [x + w + 0.02, y + 0.026]]);
    pipe(works, cool, 0.012, [[mid - 0.02, hy - 0.02], [mid - 0.034, y + 0.03], [x - 0.02, y + 0.026]]);
    pipe(works, warm, 0.012, [[mid + 0.012, hy + 0.03], [mid + 0.02, floor + 0.02]]);
    pen.form(warm, (c) => {
      c.moveTo(mid, hy + 0.05);
      c.bezierCurveTo(mid - 0.085, hy - 0.005, mid - 0.04, hy - 0.062, mid, hy - 0.022);
      c.bezierCurveTo(mid + 0.04, hy - 0.062, mid + 0.085, hy - 0.005, mid, hy + 0.05);
    }, 0.009);
    pen.curve(light(look, warm, 0.55), 0.006, [[mid - 0.036, hy + 0.0], [mid - 0.038, hy - 0.018], [mid - 0.026, hy - 0.03]]);
    gauge(works, mid + 0.004, hy + 0.002, 0.016, -2.2 + roll(2) * 2);
    for (const [dx, dy] of [[-0.03, -0.012], [0.032, -0.012], [0.0, 0.036]]) pen.disc(deep(look, warm, 0.5), mid + dx, hy + dy, 0.0028);
    pen.box(works.steel, mid - 0.03, floor - 0.016, 0.06, 0.016, 0.003);
    if (roll(3) < works.machinery) for (const s of [-1, 1]) cog(works, s < 0 ? brass : works.steel, mid + s * Math.min(w * 0.46, 0.2), y + 0.036, 0.018, roll(4));
    worker(works, 10, mid + 0.06, floor, 'oil', { size: 0.8, hat: 2, flip: true });
    worker(works, 12, x + 0.026, floor, 'pull', { size: 0.86, flip: false });
    worker(works, 14, x + w - 0.026, floor, 'pull', { size: 0.86, flip: true });
  });
}

/** The kitchen in the belly */
function stomach(works: Works, wall: string, [x, y, w, h]: Box) {
  const { pen, look, warm, steel, brass, wood, leaf, roll } = works;
  const floor = y + h;
  const mid = x + w / 2;
  room(works, wall, [x, y, w, h], () => {
    for (let j = 0; j * 0.02 < h; j++) for (let i = j % 2; i * 0.02 < w; i += 2) pen.flat(light(look, wall, 0.42), x + i * 0.02, y + j * 0.02, 0.02, 0.02);
    for (let i = 0; i * 0.024 < w; i++) pen.flat(i % 2 ? look.pale : deep(look, wall, 0.5), x + i * 0.024, floor - 0.012, 0.024, 0.012);
    // Shelf with jars
    const shelfX = x + w * 0.66;
    pen.flat(wood, shelfX, y + 0.056, w * 0.3, 0.006);
    for (let i = 0; i < 4; i++) pen.box([warm, leaf, brass, steel][i], shelfX + 0.006 + i * Math.min(0.024, w * 0.07), y + 0.032 + (i % 2) * 0.006, 0.016, 0.024 - (i % 2) * 0.006, 0.003, 0.004);
    // Stove and the big pot
    const stove = mid - 0.012;
    pen.box(steel, stove - 0.062, floor - 0.052, 0.124, 0.042, 0.005);
    pen.box(deep(look, steel, 0.7), stove - 0.036, floor - 0.044, 0.05, 0.026, 0.005);
    for (const [dx, tall] of [[-0.026, 0.016], [-0.012, 0.022], [0.002, 0.015]]) pen.blob(near(look, 38, 0.72), [[stove + dx - 0.006, floor - 0.02], [stove + dx, floor - 0.02 - tall], [stove + dx + 0.006, floor - 0.02]], 0);
    for (const dx of [0.026, 0.042]) pen.disc(brass, stove + dx, floor - 0.034, 0.005);
    pen.form(warm, (c) => {
      c.moveTo(stove - 0.052, floor - 0.108);
      c.lineTo(stove + 0.052, floor - 0.108);
      c.quadraticCurveTo(stove + 0.056, floor - 0.054, stove + 0.03, floor - 0.052);
      c.lineTo(stove - 0.03, floor - 0.052);
      c.quadraticCurveTo(stove - 0.056, floor - 0.054, stove - 0.052, floor - 0.108);
    });
    pen.ball(light(look, near(look, 40, 0.7), 0.2), stove, floor - 0.108, 0.053, 0.012);
    for (const [dx, color] of [[-0.026, leaf], [0.006, warm], [0.028, leaf]] as const) pen.disc(color, stove + dx, floor - 0.109, 0.006, 0.004);
    pen.arc(warm, 0.008, stove + 0.058, floor - 0.088, 0.01, -1.4, 1.4);
    pen.line(light(look, warm, 0.5), 0.006, [stove - 0.038, floor - 0.094], [stove - 0.034, floor - 0.068]);
    for (const dx of [-0.022, 0.024]) pen.curve(withAlpha(look.pale, 0.85), 0.006, [[stove + dx, floor - 0.122], [stove + dx + 0.008, floor - 0.134], [stove + dx - 0.004, floor - 0.146], [stove + dx + 0.006, floor - 0.16]]);
    if (roll(20) < works.machinery) for (const [i, dx] of [[0, 0.02], [1, 0.042], [2, 0.062]]) {
      pen.line(steel, 0.004, [x + dx, y], [x + dx, y + 0.028]);
      if (i === 1) pen.ball(steel, x + dx, y + 0.036, 0.011);
      else pen.box(wood, x + dx - 0.006, y + 0.026, 0.012, 0.02, 0.003);
    }
    pen.box(wood, stove - 0.1, floor - 0.036, 0.03, 0.026, 0.003);
    worker(works, 22, stove - 0.088, floor - 0.036, 'stir', { hat: 1, size: 0.96 });
    worker(works, 24, x + w - Math.min(0.036, w * 0.12), floor - 0.01, 'carry', { hat: 1, flip: true });
    if (w > 0.4) worker(works, 26, x + 0.04, floor - 0.01, 'carry', { hat: 1 });
  });
}

/** Belts and bends where the bowels would be */
function sorting(works: Works, wall: string, [x, y, w, h]: Box) {
  const { pen, look, steel, brass, warm, cool, leaf, wood, roll } = works;
  const floor = y + h;
  room(works, wall, [x, y, w, h], () => {
    const tube = near(look, 32, 0.6);
    const [left, right] = [x + 0.03, x + w - 0.03];
    const rows = 3;
    const step = (h - 0.03) / rows;
    const path: Dot[] = [[x + w * 0.5, y - 0.03], [x + w * 0.5, y + 0.004]];
    for (let r = 0; r < rows; r++) {
      const ry = y + 0.02 + r * step;
      const [a, b] = r % 2 ? [right, left] : [left, right];
      if (r === 0) path.push([x + w * 0.3, ry], [left + 0.02, ry], [left, ry + step * 0.5]);
      else path.push([a + (r % 2 ? -0.05 : 0.05), ry], [x + w / 2, ry], [b + (r % 2 ? 0.02 : -0.02), ry], [b, ry + step * 0.5]);
    }
    if (roll(30) < 0.5) {
      // One long pipe
      pipe(works, tube, 0.026, path);
      for (const i of [2, 6, 10]) if (path[i]) flange(works, tube, path[i][0], path[i][1], 0.012, 0.036);
    } else for (let r = 0; r < rows; r++) {
      // Belts, one above the other
      const by = y + 0.042 + r * step;
      const [a, b] = [x + (r % 2 ? 0.05 : 0.012), x + w - (r % 2 ? 0.012 : 0.05)];
      pen.limb(deep(look, steel, 0.3), [[a, by], [b, by]], [0.008, 0.008]);
      for (let i = 0; a + 0.012 + i * 0.026 < b; i++) pen.disc(light(look, steel, 0.5), a + 0.006 + i * 0.026, by, 0.0045);
      for (let i = 0; a + 0.02 + i * 0.044 < b - 0.01; i++) {
        const kind = roll(34 + r * 7 + i);
        const bx = a + 0.02 + i * 0.044;
        if (kind < 0.3) pen.box(pick([warm, leaf, cool], roll(60 + i)), bx - 0.01, by - 0.028, 0.02, 0.02, 0.003);
        else if (kind < 0.6) pen.ball(pick([leaf, brass, warm], roll(66 + i)), bx, by - 0.018, 0.01);
        else if (kind < 0.8) pen.box(wood, bx - 0.013, by - 0.022, 0.026, 0.014, 0.002);
      }
    }
    if (roll(32) < works.machinery) {
      cog(works, brass, x + w * 0.78, floor - 0.03, 0.028, roll(33));
      cog(works, steel, x + w * 0.78 - 0.04, floor - 0.016, 0.018, roll(35) + 0.2);
    }
    worker(works, 36, x + w * 0.3, floor, 'shovel', { hat: 2, size: 0.9 });
    worker(works, 38, x + w * 0.56, floor, 'sweep', { hat: 2, size: 0.9, flip: true });
  });
}

/** The head: a library, a telephone office or a small cinema for dreams */
function mind(works: Works, wall: string, [x, y, w, h]: Box, kind: number) {
  const { pen, look, warm, cool, brass, wood, leaf, steel, roll } = works;
  const floor = y + h;
  room(works, wall, [x, y, w, h], () => {
    if (kind === 0) {
      for (const [r, sy] of [[0, floor - 0.044], [1, floor - 0.088], [2, floor - 0.132]]) {
        pen.flat(wood, x, sy, w, 0.007);
        for (let i = 0; i * 0.0105 < w; i++) {
          const own = roll(70 + r * 31 + i);
          if (own < 0.1) continue;
          pen.flat(pick([warm, cool, leaf, brass, look.pale, look.ink], (own * 7.7) % 1), x + 0.002 + i * 0.0105, sy - 0.02 - (own % 0.13) * 0.09, 0.0088, 0.02 + (own % 0.13) * 0.09);
        }
      }
      pen.flat(wood, x, floor - 0.006, w, 0.006);
      const lx = x + w * 0.62;
      for (const dx of [-0.011, 0.011]) pen.line(deep(look, wood, 0.4), 0.005, [lx + dx * 1.4, floor], [lx + dx, floor - 0.13]);
      for (let i = 1; i < 7; i++) pen.line(deep(look, wood, 0.4), 0.004, [lx - 0.013, floor - i * 0.019], [lx + 0.013, floor - i * 0.019]);
      worker(works, 40, lx, floor - 0.046, 'climb', { size: 0.86 });
      worker(works, 42, x + w * 0.24, floor, 'read', { size: 0.94 });
      worker(works, 44, x + w * 0.86, floor, 'carry', { size: 0.9, flip: true });
    } else if (kind === 1) {
      // Everyone calls the head office
      pen.box(steel, x + 0.02, floor - 0.12, w - 0.04, 0.09, 0.006);
      for (let j = 0; j < 4; j++) for (let i = 0; 0.034 + i * 0.018 < w - 0.02; i++) pen.disc(pick([look.ink, warm, brass, look.pale], roll(80 + j * 13 + i)), x + 0.034 + i * 0.018, floor - 0.105 + j * 0.018, 0.0055);
      for (let i = 0; i < 4; i++) {
        const [a, b] = [x + 0.03 + roll(90 + i) * (w - 0.06), x + 0.03 + roll(95 + i) * (w - 0.06)];
        pen.curve([warm, cool, leaf, brass][i], 0.005, [[a, floor - 0.1 + (i % 3) * 0.018], [(a + b) / 2, floor - 0.03], [b, floor - 0.1 + ((i + 1) % 4) * 0.018]]);
      }
      pen.box(wood, x + 0.01, floor - 0.034, w - 0.02, 0.014, 0.003);
      worker(works, 40, x + w * 0.2, floor, 'pull', { size: 0.94 });
      worker(works, 42, x + w * 0.52, floor, 'wave', { size: 0.94 });
      worker(works, 44, x + w * 0.84, floor, 'pull', { size: 0.94, flip: true });
    } else {
      // Tonight: a dream of a whale
      pen.box(light(look, cool, 0.55), x + w * 0.16, floor - 0.135, w * 0.68, 0.092, 0.004);
      const [cx, cy] = [x + w * 0.5, floor - 0.086];
      pen.blob(cool, [[cx - 0.05, cy + 0.004], [cx - 0.02, cy - 0.024], [cx + 0.03, cy - 0.014], [cx + 0.054, cy - 0.034], [cx + 0.05, cy - 0.002], [cx + 0.01, cy + 0.02], [cx - 0.036, cy + 0.02]], 0.004);
      pen.disc(look.ink, cx - 0.032, cy - 0.002, 0.003);
      for (const s of [-1, 1]) for (let i = 0; i < 2; i++) pen.box(i ? deep(look, warm, 0.2) : warm, s < 0 ? x + i * 0.014 : x + w - 0.02 - i * 0.014, floor - 0.15, 0.02, 0.15, 0.006, 0.004);
      for (let i = 0; i < 4; i++) {
        const sx = x + w * (0.22 + i * 0.19);
        pen.box(warm, sx - 0.016, floor - 0.03, 0.032, 0.04, [0.01, 0.01, 0, 0]);
        if (roll(100 + i) < works.workers) {
          pen.ball(pick(look.hairs, roll(105 + i)), sx, floor - 0.036, 0.011);
        }
      }
    }
    pen.line(steel, 0.004, [x + w * 0.4, y], [x + w * 0.4, y + 0.018]);
    pen.poly(brass, [[x + w * 0.4 - 0.016, y + 0.028], [x + w * 0.4 - 0.006, y + 0.014], [x + w * 0.4 + 0.006, y + 0.014], [x + w * 0.4 + 0.016, y + 0.028]]);
  });
}

// ── People as houses. They stand on y = 0 and are a little more than one unit tall. ─────────

type Reach = 'bag' | 'spoon' | 'wave' | 'cane' | 'hip' | 'apple' | 'balloon';

interface Body {
  scale: number;
  /** Half widths */
  shoulder: number;
  belly: number;
  hip: number;
  head: number;
  /** Hair or hat on the lid */
  lid: 'crop' | 'bun' | 'curls' | 'beret' | 'bowler' | 'bobble' | 'long';
  hair: 'dark' | 'any' | 'grey';
  wear: 'coat' | 'dots' | 'stripes' | 'braces' | 'cardigan' | 'shirt' | 'zip';
  low: 'trousers' | 'skirt' | 'shorts';
  arms: readonly [Reach, Reach];
  glasses?: boolean;
  beard?: 'full' | 'moustache';
}

const BODIES: readonly Body[] = [
  { scale: 0.98, shoulder: 0.2, belly: 0.262, hip: 0.215, head: 1, lid: 'bun', hair: 'grey', wear: 'cardigan', low: 'skirt', arms: ['bag', 'spoon'], glasses: true },
  { scale: 1.06, shoulder: 0.2, belly: 0.176, hip: 0.156, head: 0.95, lid: 'bowler', hair: 'dark', wear: 'coat', low: 'trousers', arms: ['cane', 'wave'], beard: 'moustache' },
  { scale: 0.8, shoulder: 0.176, belly: 0.198, hip: 0.172, head: 1.24, lid: 'bobble', hair: 'any', wear: 'stripes', low: 'shorts', arms: ['balloon', 'apple'] },
  { scale: 1.0, shoulder: 0.19, belly: 0.18, hip: 0.198, head: 1.02, lid: 'curls', hair: 'any', wear: 'dots', low: 'skirt', arms: ['hip', 'wave'] },
  { scale: 1.03, shoulder: 0.24, belly: 0.302, hip: 0.23, head: 1.02, lid: 'crop', hair: 'dark', wear: 'braces', low: 'trousers', arms: ['spoon', 'hip'], beard: 'full' },
  { scale: 0.9, shoulder: 0.178, belly: 0.176, hip: 0.166, head: 1.1, lid: 'long', hair: 'any', wear: 'zip', low: 'trousers', arms: ['apple', 'bag'], glasses: true },
  { scale: 0.96, shoulder: 0.19, belly: 0.212, hip: 0.186, head: 0.99, lid: 'beret', hair: 'grey', wear: 'shirt', low: 'trousers', arms: ['spoon', 'cane'] },
];

interface Clothes {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: string;
  rooms: readonly string[];
}

/** A hand with separate fingers, pointing down */
function palm(pen: Pen, skin: string, x: number, y: number, turn: number, mirror: boolean, grip = false) {
  pen.at(x, y, 1, (p) => {
    if (grip) {
      p.ball(skin, 0, 0.018, 0.031, 0.03);
      for (const k of [0, 1, 2, 3]) p.limb(skin, [[-0.024 + k * 0.016, 0.004], [-0.024 + k * 0.016, 0.034]], [0.0095, 0.0095], 0.005);
      p.limb(skin, [[-0.026, 0.008], [0.006, 0.0]], [0.011, 0.01], 0.005);
    } else {
      for (const k of [0, 1, 2, 3]) p.limb(skin, [[-0.02 + k * 0.0145, 0.02], [-0.028 + k * 0.02, 0.066 - Math.abs(k - 1.4) * 0.007]], [0.0095, 0.0082], 0.006);
      p.limb(skin, [[-0.02, 0.012], [-0.046, 0.036]], [0.011, 0.009], 0.006);
      p.ball(skin, 0, 0.016, 0.029, 0.03);
      p.disc(skin, 0, 0.024, 0.026, 0.022);
    }
  }, turn, mirror);
}

/** A window in a sleeve or a trouser leg, with a wheel behind it */
function porthole(works: Works, x: number, y: number, r: number, n: number) {
  if (works.roll(n) >= works.machinery) return;
  const { pen, look, brass, steel } = works;
  pen.ball(light(look, steel, 0.6), x, y, r);
  pen.clip((c) => c.arc(x, y, r * 0.86, 0, TAU), () => cog(works, brass, x, y, r * 0.72, works.roll(n + 1)));
}

const NECK = -0.8;
const [CHEST, BELLY, BOWEL, HIP] = [-0.785, -0.605, -0.43, -0.262];

function torso(c: Ctx, { shoulder, belly, hip }: Body, inset: number) {
  const [s, b, h] = [shoulder - inset, belly - inset, hip - inset];
  const [top, low] = [NECK + 0.012 + inset, HIP - inset];
  c.moveTo(-0.05, top);
  c.lineTo(0.05, top);
  c.quadraticCurveTo(s, top + 0.004, s, top + 0.072);
  c.bezierCurveTo(s, -0.66, b, -0.62, b, -0.5);
  c.bezierCurveTo(b, -0.4, h, -0.36, h, low);
  c.lineTo(-h, low);
  c.bezierCurveTo(-h, -0.36, -b, -0.4, -b, -0.5);
  c.bezierCurveTo(-b, -0.62, -s, -0.66, -s, top + 0.072);
  c.quadraticCurveTo(-s, top + 0.004, -0.05, top);
  c.closePath();
}

function drawBody(works: Works, body: Body, wear: Clothes, plan: number) {
  const { pen, look, warm, steel, brass, wood, leaf, roll } = works;
  const { skin, hair, top, low, trim, shoe, hat, rooms } = wear;
  const { shoulder, belly, hip } = body;
  const wide = Math.max(shoulder, belly);
  const plaster = light(look, trim, 0.72);

  // ── Legs, one with a lift in it
  for (const s of [-1, 1]) {
    const x = s * hip * 0.54;
    if (body.low === 'trousers') pen.form(low, (c) => {
      c.moveTo(x - 0.062, HIP - 0.02);
      c.lineTo(x + 0.062, HIP - 0.02);
      c.lineTo(x + 0.052, -0.045);
      c.lineTo(x - 0.052, -0.045);
      c.closePath();
    });
    else {
      pen.limb(skin, [[x * 0.9, -0.2], [x, -0.05]], [0.036, 0.03]);
      pen.limb(trim, [[x, -0.095], [x, -0.05]], [0.034, 0.033]);
      if (body.low === 'shorts') pen.box(low, x - 0.064, HIP - 0.01, 0.128, 0.098, [0, 0, 0.012, 0.012]);
    }
    pen.form(shoe, (c) => {
      c.moveTo(x - s * 0.044, -0.062);
      c.lineTo(x + s * 0.036, -0.062);
      c.bezierCurveTo(x + s * 0.06, -0.05, x + s * 0.112, -0.046, x + s * 0.112, -0.004);
      c.lineTo(x - s * 0.046, -0.004);
      c.closePath();
    });
    pen.flat(deep(look, shoe, 0.55), Math.min(x - s * 0.05, x + s * 0.116), -0.012, 0.166, 0.014, 0.004);
    pen.line(trim, 0.007, [x + s * 0.03, -0.05], [x + s * 0.05, -0.034]);
    if (body.low === 'trousers') {
      const shaft = (c: Ctx) => c.roundRect(x - 0.032, HIP + 0.03, 0.064, 0.158, 0.012);
      pen.form(rooms[3], shaft);
      pen.clip(shaft, () => {
        if (s < 0) {
          pen.line(steel, 0.004, [x, HIP], [x, HIP + 0.075]);
          pen.box(brass, x - 0.026, HIP + 0.07, 0.052, 0.085, 0.004);
          pen.flat(light(look, rooms[3], 0.5), x - 0.02, HIP + 0.077, 0.04, 0.066);
          worker(works, 50, x, HIP + 0.143, 'wave', { size: 0.84 });
        } else {
          pen.line(steel, 0.016, [x, HIP], [x, HIP + 0.19]);
          pen.curve(warm, 0.008, Array.from({ length: 13 }, (_, i): Dot => [x + (i % 2 ? 0.018 : -0.018), HIP + 0.06 + i * 0.008]));
          for (const y of [0.05, 0.16]) pen.box(brass, x - 0.024, HIP + y, 0.048, 0.013, 0.004);
        }
      });
    } else porthole(works, x, -0.142, 0.022, 52 + s);
  }
  if (body.low === 'skirt') pen.form(low, (c) => {
    c.moveTo(-hip, HIP - 0.02);
    c.lineTo(hip, HIP - 0.02);
    c.quadraticCurveTo(hip + 0.02, -0.18, hip + 0.055, -0.158);
    for (let i = 1; i <= 8; i++) c.quadraticCurveTo(mix(hip + 0.055, -hip - 0.055, (i - 0.5) / 8), -0.128 - (i % 2) * 0.012, mix(hip + 0.055, -hip - 0.055, i / 8), -0.156);
    c.quadraticCurveTo(-hip - 0.02, -0.18, -hip, HIP - 0.02);
  });
  if (body.low === 'skirt') for (let i = -2; i <= 2; i++) pen.line(deep(look, low, 0.3), 0.006, [i * hip * 0.36, HIP + 0.03], [i * hip * 0.46, -0.156]);

  // ── Arms
  const cy = -0.93 - (body.head - 1) * 0.11;
  const [rx, ry] = [0.115 * body.head, 0.128 * body.head];
  const reach = (kind: Reach, s: number) => {
    const from: Dot = [s * (shoulder - 0.03), -0.742];
    const [joint, hand, turn]: [Dot, Dot, number] = kind === 'spoon' ? [[s * (wide + 0.075), -0.63], [s * (rx + 0.115), -0.84], Math.PI]
      : kind === 'wave' ? [[s * (shoulder + 0.13), -0.68], [s * (shoulder + 0.15), -0.89], Math.PI + s * 0.15]
      : kind === 'balloon' ? [[s * (shoulder + 0.13), -0.7], [s * (shoulder + 0.13), -0.86], Math.PI]
      : kind === 'cane' ? [[s * (wide + 0.07), -0.58], [s * (wide + 0.12), -0.43], -s * 0.3]
      : kind === 'hip' ? [[s * (wide + 0.12), -0.6], [s * (belly + 0.012), -0.45], s * 0.7]
      : kind === 'apple' ? [[s * (wide + 0.07), -0.6], [s * (wide + 0.12), -0.72], Math.PI]
      : [[s * (wide + 0.055), -0.58], [s * (wide + 0.075), -0.4], 0];
    pen.limb(skin, [between(joint, hand, 0.4), hand], [0.026, 0.021]);
    palm(pen, skin, hand[0], hand[1], turn, s < 0, kind !== 'wave' && kind !== 'hip');
    pen.limb(top, [from, joint, between(joint, hand, 0.66)], [0.055, 0.046, 0.04]);
    const cuff = between(joint, hand, 0.68);
    pen.at(cuff[0], cuff[1], 1, (p) => p.box(trim, -0.013, -0.046, 0.03, 0.092, 0.01), Math.atan2(hand[1] - joint[1], hand[0] - joint[0]));
    porthole(works, joint[0], joint[1] + 0.004, 0.031, 54 + s);
    const [hx, hy] = hand;
    if (kind === 'spoon') {
      pen.line(steel, 0.013, [hx + s * 0.02, hy - 0.014], [s * 0.075, hy + 0.0]);
      pen.ball(steel, s * 0.062, hy + 0.002, 0.032, 0.014);
      pen.disc(warm, s * 0.062, hy - 0.002, 0.025, 0.008);
    } else if (kind === 'cane') {
      pen.stroke(wood, 0.018, (c) => {
        c.moveTo(hx, -0.008);
        c.lineTo(hx, hy - 0.01);
        c.arc(hx - s * 0.028, hy - 0.01, 0.028, s > 0 ? 0 : Math.PI, s > 0 ? Math.PI : 0, s > 0);
      });
      palm(pen, skin, hx, hy, 0, s < 0, true);
    } else if (kind === 'bag') {
      pen.curve(deep(look, hat, 0.3), 0.01, [[hx - 0.05, hy + 0.11], [hx, hy + 0.03], [hx + 0.05, hy + 0.11]]);
      pen.box(hat, hx - 0.078, hy + 0.1, 0.156, 0.12, 0.016);
      pen.flat(light(look, hat, 0.4), hx - 0.078, hy + 0.136, 0.156, 0.016);
      pen.limb(leaf, [[hx - 0.03, hy + 0.1], [hx - 0.05, hy + 0.05]], [0.012, 0.005]);
      palm(pen, skin, hx, hy, 0, s < 0, true);
    } else if (kind === 'apple') {
      pen.ball(warm, hx, hy - 0.052, 0.034, 0.032);
      pen.curve(leaf, 0.01, [[hx, hy - 0.08], [hx + 0.006, hy - 0.098], [hx + 0.024, hy - 0.102]]);
    } else if (kind === 'balloon') {
      pen.curve(look.ink, 0.005, [[hx, hy], [hx + s * 0.014, hy - 0.12], [hx + s * 0.002, hy - 0.2]]);
      pen.ball(hat, hx, hy - 0.275, 0.066, 0.08);
      pen.disc(light(look, hat, 0.6), hx - 0.022, hy - 0.305, 0.012, 0.02, 0.4);
    }
  };
  reach(body.arms[0], -1);
  reach(body.arms[1], 1);

  // ── Neck
  pen.flat(deep(look, skin, 0.55), -0.05, NECK - 0.05, 0.1, 0.08);
  pen.flat(skin, -0.044, NECK - 0.05, 0.088, 0.08);

  // ── The body, open in front
  pen.form(top, (c) => torso(c, body, 0), 0.009);
  pen.clip((c) => torso(c, body, 0), () => {
    if (body.wear === 'stripes') for (let y = -0.76; y < HIP; y += 0.05) pen.flat(trim, -wide, y, wide * 2, 0.024);
    if (body.wear === 'dots') for (let j = 0; j < 12; j++) for (let i = -7; i < 8; i++) pen.disc(trim, i * 0.044 + (j % 2) * 0.022, -0.77 + j * 0.044, 0.009);
    if (body.wear === 'braces') for (const s of [-1, 1]) pen.flat(trim, s * shoulder * 0.86 - 0.014, -0.8, 0.028, 0.6);
    if (body.wear === 'cardigan') for (let i = -12; i < 13; i++) pen.line(deep(look, top, 0.25), 0.005, [i * 0.024, -0.8], [i * 0.024, HIP]);
  });
  const rim = 0.026;
  pen.form(plaster, (c) => torso(c, body, rim), 0.008);
  const inner = (c: Ctx) => torso(c, body, rim + 0.012);
  pen.clip(inner, () => {
    const [x, w] = [-wide + rim, (wide - rim) * 2];
    const breast = Math.min(shoulder + 0.01, wide) - rim;
    chest(works, rooms[0], [-breast, CHEST, breast * 2, BELLY - CHEST - 0.012]);
    stomach(works, rooms[1], [x, BELLY, w, BOWEL - BELLY - 0.012]);
    sorting(works, rooms[2], [-(mix(belly, hip, 0.5) - rim), BOWEL, (mix(belly, hip, 0.5) - rim) * 2, HIP - BOWEL - rim - 0.012]);
    for (const y of [BELLY, BOWEL]) {
      pen.flat(plaster, x, y - 0.013, w, 0.013);
      pen.flat(deep(look, plaster, 0.3), x, y - 0.002, w, 0.003);
    }
  });
  pen.stroke(deep(look, top, 0.65), 0.006, inner);
  if (body.wear === 'coat' || body.wear === 'cardigan' || body.wear === 'shirt') for (let i = 0; i < 5; i++) {
    const y = -0.7 + i * 0.1;
    pen.ball(trim, -(mix(shoulder, belly, Math.min(1, Math.max(0, (y + 0.74) / 0.22))) - 0.013), y, 0.0085, 0.0085, 0, 0.004);
  }
  if (body.wear === 'zip') for (const s of [-1, 1]) for (let i = 0; i < 24; i++) pen.disc(steel, s * (mix(shoulder, belly, Math.min(1, i / 8)) - 0.022), -0.74 + i * 0.018, 0.005);

  // ── The slide for the soup
  const chute: Dot[] = [[0, NECK - 0.03], [-0.012, NECK + 0.03], [-0.052, -0.715], [-0.05, -0.655], [-0.02, -0.612], [-0.014, -0.57]];
  const glass = light(look, works.cool, 0.7);
  pen.curve(deep(look, works.cool, 0.5), 0.036, chute);
  pen.curve(glass, 0.027, chute);
  for (const [i, t, color] of [[1, 0.4, warm], [2, 0.2, leaf], [2, 0.85, warm], [3, 0.7, brass]] as const) pen.disc(color, ...between(chute[i], chute[i + 1], t), 0.0085);
  worker(works, 56, -0.034, -0.66, 'slide', { size: 0.62 });

  // ── Head: the face below, the office above
  for (const s of [-1, 1]) {
    pen.ball(skin, s * rx * 1.03, cy + 0.022, 0.028, 0.036, s * 0.15);
    pen.disc(deep(look, skin, 0.62), s * rx * 1.06, cy + 0.024, 0.013, 0.019, s * 0.15);
  }
  const strands = (c: Ctx) => {
    for (const s of [-1, 1]) {
      c.moveTo(s * rx * (body.lid === 'long' ? 0.7 : 0.86), cy - 0.03);
      c.lineTo(s * rx * 1.08, cy - 0.03);
      if (body.lid === 'long') {
        c.bezierCurveTo(s * rx * 1.5, cy + 0.06, s * rx * 1.2, cy + 0.14, s * rx * 1.5, cy + 0.2);
        c.lineTo(s * rx * 0.8, cy + 0.2);
      } else {
        c.quadraticCurveTo(s * rx * 1.1, cy + 0.02, s * rx * 1.0, cy + 0.05);
        c.quadraticCurveTo(s * rx * 0.86, cy + 0.03, s * rx * 0.86, cy - 0.03);
      }
      c.closePath();
    }
  };
  if (body.lid === 'long') pen.form(hair, strands);
  const lift = 0.142 * body.head;
  pen.form(skin, (c) => {
    c.moveTo(-rx, cy - lift);
    c.lineTo(rx, cy - lift);
    c.lineTo(rx, cy + 0.01);
    c.bezierCurveTo(rx, cy + ry * 0.82, rx * 0.56, cy + ry * 1.08, 0, cy + ry * 1.08);
    c.bezierCurveTo(-rx * 0.56, cy + ry * 1.08, -rx, cy + ry * 0.82, -rx, cy + 0.01);
    c.closePath();
  }, 0.009);
  const desk: Box = [-rx + 0.013, cy - lift + 0.006, (rx - 0.013) * 2, lift - 0.024];
  mind(works, rooms[4], desk, plan);
  pen.stroke(deep(look, skin, 0.6), 0.006, (c) => c.rect(...desk));
  if (body.lid !== 'long') pen.form(hair, strands, 0.007);
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, near(look, 8, 0.6), 0.45);
  const [ex, ey] = [rx * 0.42, cy + 0.034];
  for (const s of [-1, 1]) {
    pen.disc(line, s * ex, ey, 0.0092, 0.0115);
    pen.disc(blush, s * rx * 0.62, cy + 0.066, 0.017, 0.012);
    pen.arc(body.hair === 'grey' ? hair : line, 0.007, s * ex, ey - 0.004, 0.024, Math.PI * 1.25, Math.PI * 1.75);
  }
  if (body.beard === 'full') pen.form(hair, (c) => {
    c.moveTo(-rx * 0.99, cy + 0.03);
    c.bezierCurveTo(-rx * 1.02, cy + ry * 1.5, rx * 1.02, cy + ry * 1.5, rx * 0.99, cy + 0.03);
    c.quadraticCurveTo(rx * 0.7, cy + 0.076, 0, cy + 0.07);
    c.quadraticCurveTo(-rx * 0.7, cy + 0.076, -rx * 0.99, cy + 0.03);
  }, 0.007);
  pen.curve(deep(look, skin, 0.45), 0.007, [[-0.004, cy + 0.036], [0.01, cy + 0.056], [-0.006, cy + 0.06]]);
  if (body.beard) for (const s of [-1, 1]) pen.blob(body.beard === 'full' ? light(look, hair, 0.12) : hair, [[0, cy + 0.066], [s * 0.034, cy + 0.066], [s * 0.056, cy + 0.082], [s * 0.026, cy + 0.084]], 0.005);
  const eating = body.arms.includes('spoon');
  if (eating) pen.ball(deep(look, line, 0.3), 0, cy + 0.096, 0.017, 0.012, 0, 0.004);
  else pen.arc(line, 0.008, 0, cy + 0.08, 0.028, 0.15 * Math.PI, 0.85 * Math.PI);
  if (body.glasses) {
    for (const s of [-1, 1]) {
      pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.arc(s * ex, ey, 0.033, 0, TAU), 0.009, look.ink);
      pen.line(withAlpha(look.pale, 0.8), 0.006, [s * ex - 0.014, ey + 0.004], [s * ex + 0.0, ey - 0.016]);
    }
    pen.arc(look.ink, 0.008, 0, ey + 0.004, 0.018, Math.PI * 1.15, Math.PI * 1.85);
  }

  // ── The lid on its hinge, with hair or hat
  pen.ball(steel, rx - 0.004, cy - lift, 0.014);
  pen.at(rx - 0.004, cy - lift - 0.004, body.head, (p) => {
    const r = 0.115;
    const at = (x: number): number => x - r;
    const dome = (c: Ctx, more = 0, up = 0.092) => {
      c.moveTo(at(-r - more), 0);
      c.bezierCurveTo(at(-r - more), -up * 1.36, at(r + more), -up * 1.36, at(r + more), 0);
      c.closePath();
    };
    if (body.lid === 'bun') p.ball(hair, at(0), -0.112, 0.045, 0.04);
    if (body.lid === 'curls') for (let i = 0; i < 11; i++) p.ball(hair, at(Math.cos(Math.PI * (i / 10)) * 0.118), -0.012 - Math.sin(Math.PI * (i / 10)) * 0.078, 0.033);
    p.form(hair, (c) => dome(c, 0.004), 0.009);
    if (body.lid === 'curls') p.form(hair, (c) => dome(c, 0.002, 0.08), 0);
    if (body.lid === 'curls') for (const [dx, dy] of [[-0.06, -0.03], [-0.02, -0.056], [0.03, -0.034], [0.066, -0.026]]) p.arc(light(look, hair, 0.25), 0.006, at(dx), dy, 0.014, 0.4, 4.4);
    if (body.lid === 'crop' || body.lid === 'long' || body.lid === 'bun') for (const dx of [-0.06, -0.02, 0.02, 0.06]) p.curve(light(look, hair, 0.22), 0.006, [[at(dx * 1.25), -0.014], [at(dx), -0.052], [at(dx * 0.4), -0.078]]);
    if (body.lid === 'beret') {
      p.blob(hat, [[at(-0.15), -0.05], [at(-0.1), -0.1], [at(0.02), -0.122], [at(0.13), -0.09], [at(0.14), -0.04], [at(0.04), -0.024], [at(-0.08), -0.02]]);
      p.line(deep(look, hat, 0.4), 0.012, [at(0.02), -0.12], [at(0.026), -0.142]);
    }
    if (body.lid === 'bowler') {
      p.form(hat, (c) => {
        c.moveTo(at(-0.1), -0.03);
        c.bezierCurveTo(at(-0.11), -0.17, at(0.11), -0.17, at(0.1), -0.03);
        c.closePath();
      });
      p.flat(trim, at(-0.1), -0.056, 0.2, 0.024);
      p.limb(hat, [[at(-0.15), -0.034], [at(0), -0.022], [at(0.15), -0.034]], [0.01, 0.013, 0.01]);
    }
    if (body.lid === 'bobble') {
      p.form(hat, (c) => dome(c, 0.006, 0.115), 0.009);
      p.clip((c) => dome(c, 0.006, 0.115), () => {
        for (const y of [-0.05, -0.085]) p.curve(trim, 0.012, Array.from({ length: 13 }, (_, i): Dot => [at(-0.13 + i * 0.0217), y + (i % 2) * 0.014]));
      });
      p.ball(trim, at(0), -0.13, 0.032);
      p.limb(trim, [[at(-0.112), -0.01], [at(0.112), -0.01]], [0.015, 0.015]);
    }
    p.flat(skin, at(-r), -0.004, r * 2, 0.013, 0.004);
    p.line(deep(look, skin, 0.6), 0.005, [at(-r), 0.01], [at(r), 0.01]);
  }, 0.5 + roll(58) * 0.12);
  // A rod holds it open
  pen.line(steel, 0.008, [-rx + 0.02, cy - lift + 0.004], [-rx + 0.05, cy - lift - 0.075 * body.head]);

  // ── The ears are swept
  for (const [n, s] of [[60, -1], [62, 1]]) {
    if (roll(n) >= works.workers * 0.8) continue;
    const [ex2, ey2] = [s * (rx + 0.072), cy + 0.052];
    for (const dx of [-0.026, 0.026]) pen.line(look.ink, 0.0035, [ex2 + dx, ey2], [s * rx, cy - lift - 0.0]);
    pen.box(wood, ex2 - 0.034, ey2, 0.068, 0.009, 0.002);
    worker(works, n, ex2, ey2, 'sweep', { size: 0.8, flip: s > 0 });
  }
}

// ── The dog, seen from the side ─────────

function drawDog(works: Works, wear: Clothes, plan: number) {
  const { pen, look, warm, steel, roll } = works;
  const { hair: fur, trim, rooms } = wear;
  const plaster = light(look, trim, 0.72);
  const far = deep(look, fur, 0.25);
  for (const x of [-0.2, 0.2]) pen.limb(far, [[x, -0.3], [x + 0.04, -0.14], [x + 0.04, -0.03]], [0.06, 0.036, 0.034]);
  // The tail has a motor
  for (const a of [-0.5, 0, 0.5]) pen.at(-0.33, -0.44, 1, (p) => p.limb(a ? withAlpha(fur, 0.45) : fur, [[0, 0], [-0.08, -0.08], [-0.1, -0.2]], [0.03, 0.024, 0.014], a ? 0 : undefined), a);
  for (const x of [-0.27, 0.13]) {
    pen.limb(fur, [[x, -0.3], [x - (x < 0 ? 0.03 : 0), -0.15], [x, -0.03]], [0.075, 0.042, 0.036]);
    for (const k of [0, 1]) {
      const px = x + 0.02 + k * 0.4 - k * 0.36;
      pen.ball(k ? fur : far, px, -0.022, 0.05 - k * 0.004, 0.024);
    }
    porthole(works, x - 0.012, -0.16, 0.026, x < 0 ? 52 : 54);
  }
  const trunk = (c: Ctx, inset = 0) => {
    c.moveTo(-0.34 + inset, -0.4);
    c.bezierCurveTo(-0.34 + inset, -0.56 + inset, -0.2, -0.545 + inset, 0, -0.545 + inset);
    c.bezierCurveTo(0.14, -0.545 + inset, 0.27 - inset, -0.6 + inset, 0.27 - inset, -0.42);
    c.bezierCurveTo(0.27 - inset, -0.24 - inset, 0.16, -0.21 - inset, 0, -0.215 - inset);
    c.bezierCurveTo(-0.2, -0.22 - inset, -0.34 + inset, -0.2 - inset, -0.34 + inset, -0.4);
    c.closePath();
  };
  pen.form(fur, (c) => trunk(c), 0.009);
  pen.form(plaster, (c) => trunk(c, 0.026), 0.008);
  pen.clip((c) => trunk(c, 0.037), () => {
    sorting(works, rooms[2], [-0.34, -0.55, 0.17, 0.34]);
    stomach(works, rooms[1], [-0.158, -0.55, 0.2, 0.33]);
    chest(works, rooms[0], [0.054, -0.55, 0.23, 0.33]);
    for (const x of [-0.17, 0.042]) pen.flat(plaster, x, -0.56, 0.013, 0.36);
  });
  // Neck, head and collar
  pen.limb(fur, [[0.22, -0.46], [0.3, -0.62]], [0.1, 0.085]);
  const [hx, hy] = [0.34, -0.68];
  pen.limb(fur, [[hx + 0.06, hy + 0.04], [hx + 0.2, hy + 0.06]], [0.066, 0.048]);
  pen.form(fur, (c) => c.roundRect(hx - 0.12, hy - 0.13, 0.23, 0.23, [0.01, 0.01, 0.09, 0.09]), 0.009);
  pen.disc(fur, hx + 0.09, hy + 0.045, 0.07, 0.05);
  const desk: Box = [hx - 0.107, hy - 0.124, 0.204, 0.114];
  mind(works, rooms[4], desk, plan);
  pen.stroke(deep(look, fur, 0.6), 0.006, (c) => c.rect(...desk));
  const line = distinct(fur, [look.ink, look.pale], 70);
  pen.ball(look.ink, hx + 0.245, hy + 0.036, 0.024, 0.02);
  pen.disc(line, hx + 0.06, hy + 0.024, 0.0105, 0.013);
  pen.curve(line, 0.008, [[hx + 0.24, hy + 0.06], [hx + 0.18, hy + 0.088], [hx + 0.11, hy + 0.076]]);
  pen.blob(near(look, 355, 0.6), [[hx + 0.17, hy + 0.088], [hx + 0.206, hy + 0.082], [hx + 0.206, hy + 0.13], [hx + 0.18, hy + 0.136]]);
  // The ear belongs to the lid
  pen.ball(steel, hx - 0.115, hy - 0.128, 0.014);
  pen.at(hx - 0.115, hy - 0.132, 1, (p) => {
    p.form(fur, (c) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(0, -0.1, 0.22, -0.1, 0.23, 0);
      c.closePath();
    }, 0.009);
    p.blob(far, [[0.03, -0.05], [0.0, -0.1], [-0.05, -0.11], [-0.11, -0.05], [-0.09, 0.02], [-0.03, -0.01]]);
  }, -0.55);
  pen.line(steel, 0.008, [hx + 0.09, hy - 0.128], [hx + 0.06, hy - 0.2]);
  pen.limb(warm, [[0.2, -0.56], [0.27, -0.52], [0.35, -0.55]], [0.024, 0.026, 0.024]);
  pen.ball(works.brass, 0.285, -0.485, 0.026);
  if (roll(60) < works.workers) {
    // The nose is the most important place
    pen.box(works.wood, hx + 0.2, hy + 0.15, 0.09, 0.01, 0.002);
    for (const x of [0.205, 0.285]) pen.line(look.ink, 0.0035, [hx + x, hy + 0.15], [hx + 0.16, hy - 0.01]);
    worker(works, 60, hx + 0.255, hy + 0.15, 'oil', { size: 0.9, flip: true });
  }
}

// ── Guide lines lead to a picture instead of a word ─────────

type Sign = 'heart' | 'lung' | 'pot' | 'book' | 'ear' | 'cog' | 'drop';

function badge(works: Works, from: Dot, to: Dot, sign: Sign, ring: string, paper: string, size = 1) {
  const { pen, look, warm, cool, brass, wood, leaf } = works;
  const [x, y] = to;
  const bend: Dot = [mix(from[0], x, 0.55), y];
  pen.line(paper, 0.013, from, bend, to);
  pen.line(ring, 0.006, from, bend, to);
  pen.ball(ring, from[0], from[1], 0.0085, 0.0085, 0, 0.005);
  pen.form(paper, (c) => c.arc(x, y, 0.062 * size, 0, TAU), 0.012, ring);
  pen.at(x, y, 0.045 * size, (p) => {
    const w = { ...works, pen: p };
    if (sign === 'heart') p.form(warm, (c) => {
      c.moveTo(0, 0.8);
      c.bezierCurveTo(-1.5, -0.2, -0.7, -1.2, 0, -0.45);
      c.bezierCurveTo(0.7, -1.2, 1.5, -0.2, 0, 0.8);
    });
    else if (sign === 'lung') for (const s of [-1, 1]) {
      p.line(cool, 0.16, [0, -0.9], [0, -0.3], [s * 0.3, 0]);
      p.blob(near(look, 350, 0.62), [[s * 0.2, -0.5], [s * 0.6, -0.4], [s * 0.85, 0.5], [s * 0.5, 0.75], [s * 0.18, 0.4]]);
    } else if (sign === 'pot') {
      p.form(warm, (c) => c.roundRect(-0.6, -0.15, 1.2, 0.8, [0.05, 0.05, 0.3, 0.3]));
      p.limb(brass, [[-0.75, -0.2], [0.75, -0.2]], [0.08, 0.08]);
      p.ball(brass, 0, -0.38, 0.12);
      for (const s of [-0.3, 0.25]) p.curve(look.ink, 0.09, [[s, -0.55], [s + 0.1, -0.7], [s - 0.05, -0.85]]);
    } else if (sign === 'book') {
      for (const s of [-1, 1]) p.poly(s < 0 ? leaf : cool, [[0, -0.4], [s * 0.8, -0.6], [s * 0.8, 0.45], [0, 0.65]]);
      for (const y2 of [-0.2, 0.05, 0.3]) for (const s of [-1, 1]) p.line(look.pale, 0.08, [s * 0.2, y2], [s * 0.6, y2 - 0.1]);
    } else if (sign === 'ear') {
      p.blob(brass, [[-0.3, -0.7], [0.3, -0.7], [0.55, -0.1], [0.2, 0.3], [0, 0.75], [-0.35, 0.5], [-0.3, 0]]);
      p.curve(look.ink, 0.09, [[-0.12, -0.3], [0.15, -0.42], [0.28, -0.1], [0.0, 0.1], [0.02, 0.3]]);
    } else if (sign === 'cog') {
      cog(w, brass, -0.2, -0.15, 0.55, 0.2);
      cog(w, wood, 0.42, 0.42, 0.36, 0.5);
    } else {
      p.form(warm, (c) => {
        c.moveTo(0, -0.8);
        c.bezierCurveTo(0.2, -0.3, 0.6, 0, 0.5, 0.4);
        c.arc(0, 0.3, 0.52, 0.1, Math.PI - 0.1);
        c.bezierCurveTo(-0.6, 0, -0.2, -0.3, 0, -0.8);
      });
      p.disc(look.pale, -0.18, 0.35, 0.1, 0.18, 0.3);
    }
  }, 0, false, 0.1);
}

const ACROSS = 0.85;
const DOWN = 1.37;

// scheme-mode: semantic — bg for the wall, foregrounds for clothes, rooms and machines
export const bodyWorksCutaways: PatternGenerator = {
  name: 'body-works-cutaways',
  displayName: 'Body Works Cutaways',
  description:
    'People opened like a doll’s house with a small factory inside: bellows for lungs, a pump for the heart, a kitchen in the belly, librarians in the head, sweepers at the ears and a slide for the soup. Funny anatomy chart, science cutaway.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const machinery = getParam(options, paramDefs, 'machinery');
    const workers = getParam(options, paramDefs, 'workers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.7, 175) * figureSize;
    const scene = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0055);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.6 + (scene[1] - 0.5) * 0.08];
    const stride = pick([1, 3, 5], scene[2]);
    const wall = night ? lerpColor(bg, pale, 0.06) : bg;
    const board = night ? lerpColor(bg, pale, 0.3) : lerpColor(bg, ink, 0.3);

    for (let row = Math.floor((-halfY - offY) / DOWN); row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const ground = offY + row * DOWN;
      if (ground - DOWN > halfY || ground + 0.1 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      pen.flat(wall, -halfX - 0.1, ground - DOWN + 0.1, halfX * 2 + 0.2, DOWN);
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      const figures = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const place = placeAt(row, col);
        const own = rolls(place, 12);
        const kind = wrap(col * stride + row * 3 + Math.floor(scene[3] * 8), 8);
        const tint = brights[wrap(col * 2 + row + Math.floor(scene[4] * 7), brights.length)];
        return { col, own, kind, tint, x: shift + (col + 0.5) * ACROSS, memo: rolls(place, 160) };
      });

      // ── Tall arches behind the figures, and the floor
      for (const { x, tint } of figures) {
        const back = night ? toned(look, tint, 0.3) : lerpColor(bg, tint, look.single ? 0.3 : 0.42);
        const arch = (c: Ctx, inset: number) => {
          c.moveTo(x - 0.37 + inset, ground);
          c.lineTo(x - 0.37 + inset, ground - 0.88);
          c.arc(x, ground - 0.88, 0.37 - inset, Math.PI, TAU);
          c.lineTo(x + 0.37 - inset, ground);
          c.closePath();
        };
        pen.form(back, (c) => arch(c, 0), 0);
        pen.stroke(lerpColor(back, night ? pale : ink, 0.16), 0.006, (c) => arch(c, 0.022));
        pen.clip((c) => arch(c, 0.03), () => {
          for (let j = 0; j < 16; j++) for (let i = -4; i <= 4; i++) pen.disc(lerpColor(back, night ? pale : ink, 0.12), x + i * 0.08 + (j % 2) * 0.04, ground - 0.04 - j * 0.08, 0.0042);
        });
      }
      pen.flat(board, -halfX - 0.1, ground - 0.035, halfX * 2 + 0.2, 0.12);
      pen.flat(night ? lerpColor(board, pale, 0.25) : lerpColor(board, pale, 0.4), -halfX - 0.1, ground - 0.035, halfX * 2 + 0.2, 0.008);
      pen.flat(deep(look, board, 0.5), -halfX - 0.1, ground + 0.07, halfX * 2 + 0.2, 0.03);
      for (let i = Math.floor((-halfX - offX) / 0.13) - 1; i * 0.13 + offX < halfX + 0.13; i++) pen.line(deep(look, board, 0.28), 0.004, [offX + i * 0.13, ground - 0.027], [offX + i * 0.13 - 0.025, ground + 0.07]);

      for (const { x, own, kind, tint, memo } of figures) {
        const roll = (n: number) => memo[wrap(Math.floor(n * 2), memo.length)];
        const colors = [pick(brights, own[0]), pick(brights, own[1]), ...brights];
        const back = night ? toned(look, tint, 0.3) : lerpColor(bg, tint, 0.42);
        const skin = distinct(back, [pick(look.skins, own[2]), ...look.skins], 45);
        const top = distinct(back, [...colors.filter((color) => distinct(skin, [color, skin], 75) === color), ink, pale], 90);
        const low = distinct(top, [toned(look, pick(brights, own[3]), 0.22), ink, ...colors, pale], 80);
        const steel = lerpColor(near(look, 210, 0.7), pale, 0.3);
        const works = (p: Pen): Works => ({
          pen: p,
          look,
          machinery,
          workers,
          roll,
          steel,
          warm: near(look, 8, 0.48),
          cool: near(look, 212, 0.42),
          brass: near(look, 44, 0.68),
          wood: near(look, 28, 0.42),
          leaf: near(look, 135, 0.46),
        });
        const room = (level: number, hue: number) => toned(look, lerpColor(near(look, hue, level), pale, 0.4), level);
        const body = BODIES[Math.min(kind, BODIES.length - 1)];
        const greys = toned(look, look.single ? brights[0] : lerpColor(ink, pale, 0.6), 0.82);
        const wear: Clothes = {
          skin,
          hair: distinct(skin, kind < 7 && body.hair === 'grey' ? [greys, lerpColor(ink, pale, 0.5)] : kind === 7 ? [near(look, 30, 0.55), near(look, 30, 0.35)] : [pick(look.hairs, body.hair === 'dark' ? own[4] * 0.6 : own[4]), ...look.hairs, ink], 50),
          top,
          low,
          trim: distinct(top, [pick(brights, own[5]), pale, ink], 85),
          shoe: distinct(low, [toned(look, pick(brights, own[6]), 0.3), pale, ink], 60),
          hat: distinct(back, [pick(brights, own[7]), ...colors, ink, pale], 80),
          rooms: [room(0.8, 200), room(0.88, 46), room(0.78, 140), room(0.84, 30), room(0.8, 280)],
        };
        const plan = Math.floor(own[8] * 3);
        const mirror = own[9] < 0.5 ? -1 : 1;
        pen.disc(withAlpha(ink, 0.25), x, ground + 0.005, 0.3, 0.026);
        if (kind === 7) {
          pen.at(x - 0.07 * mirror, ground, 0.82, (p) => {
            drawDog(works(p), wear, plan);
            const plant = works(p);
            badge(plant, [0.14, -0.43], [0.07, -0.98], 'lung', ink, pale, 1.25);
            badge(plant, [-0.06, -0.45], [-0.12, -0.8], 'pot', ink, pale, 1.25);
            badge(plant, [-0.26, -0.45], [-0.3, -1.02], 'cog', ink, pale, 1.25);
          }, 0, mirror < 0);
        } else {
          const { scale, head } = body;
          pen.at(x, ground, scale, (p) => {
            const plant = works(p);
            drawBody(plant, body, wear, plan);
            const edge = 0.355 / scale;
            const cy = -0.93 - (head - 1) * 0.11;
            const taken = (s: number) => body.arms[s < 0 ? 0 : 1];
            const high = (s: number) => ['wave', 'balloon', 'spoon'].includes(taken(s));
            // Badges stand where the arms leave room
            const signs = high(-1) ? 1 : -1;
            if (!high(signs)) badge(plant, [signs * 0.05, cy - 0.06], [signs * (edge - 0.045), cy - 0.075], 'book', ink, pale);
            badge(plant, [signs * 0.034, -0.665], [signs * (edge - 0.03), -0.79 + (high(signs) ? 0.2 : 0.02)], 'heart', ink, pale);
            badge(plant, [-signs * 0.1, -0.5], [-signs * (edge - 0.02), -0.3], 'pot', ink, pale);
          });
        }
        // Somebody has to do the shoes
        if (kind !== 7) {
          const s = mirror;
          pen.at(x, ground, 1, (p) => {
            const crew = works(p);
            worker(crew, 64, s * (body.hip * 0.54 * body.scale + 0.17), 0.012, 'sweep', { size: 1.12, flip: s > 0 });
            worker(crew, 66, -s * 0.33, 0.03, 'carry', { size: 1.12, flip: s < 0 });
          });
        }
      }
    }
    ctx.restore();
  },
};
