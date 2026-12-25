import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doorSize', label: 'Door Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'worlds', label: 'Worlds (tidy to spilling out)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Worlds. An opening is 0.44 wide and 0.82 high, its sill lies on y = 0. ─────────

const HALF = 0.22;
const TALL = 0.82;

interface World {
  look: Look;
  /** How much comes out, 0 to 1 */
  much: number;
  own: readonly number[];
  /** The palette's colour next to a hue, at a brightness */
  c: (hue: number, level: number) => string;
}

type Gear = 'snorkel' | 'helmet' | 'snow' | 'sand' | 'umbrella' | 'net' | 'suitcase' | 'balloon' | 'book' | 'leaves';

interface Place {
  /** Colour of the light that falls through the door */
  glow: readonly [number, number];
  view: (pen: Pen, world: World) => void;
  /** On the grass in front of the door, below y = 0 */
  spill: (pen: Pen, world: World) => void;
  /** Crosses the frame, drawn over it */
  out?: (pen: Pen, world: World) => void;
  gear: Gear;
}

function skyIn({ ctx, look }: Pen, top: string, low: string, horizon: number) {
  const air = ctx.createLinearGradient(0, -TALL, 0, horizon);
  air.addColorStop(0, top);
  air.addColorStop(1, low);
  ctx.fillStyle = air;
  ctx.fillRect(-0.5, -1, 1, 1.1);
  return look;
}
const ground = (pen: Pen, color: string, points: readonly Dot[]) => pen.form(color, (c) => {
  c.moveTo(-0.5, 0.1);
  traceSmoothOn(c, [[-0.5, points[0][1]], ...points, [0.5, points[points.length - 1][1]]]);
  c.lineTo(0.5, 0.1);
  c.closePath();
}, 0);
/** Like traceSmooth, but goes on from where the pen is */
function traceSmoothOn(c: Ctx, points: readonly Dot[]) {
  for (const [x, y] of sampleLimb(points, [0], 6)) c.lineTo(x, y);
}
const puddle = (pen: Pen, color: string, grow: number) => pen.blob(color, [[-HALF, -0.01], [HALF, -0.01], [0.27 + grow * 0.12, 0.07 + grow * 0.03], [0.16 + grow * 0.16, 0.13 + grow * 0.1], [-0.05, 0.12 + grow * 0.13], [-0.2 - grow * 0.14, 0.14 + grow * 0.06], [-0.27 - grow * 0.1, 0.06 + grow * 0.02]], 0);

function fish(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.blob(color, [[-0.5, 0], [-0.2, -0.28], [0.2, -0.2], [0.42, 0], [0.2, 0.2], [-0.2, 0.28]], 0.08);
    p.poly(color, [[0.36, 0], [0.72, -0.28], [0.64, 0], [0.72, 0.28]], 0.08);
    p.disc(p.look.ink, -0.28, -0.05, 0.06);
    p.curve(light(p.look, color, 0.6), 0.07, [[-0.08, -0.18], [0.0, 0], [-0.08, 0.18]]);
  }, turn);
}

const sparkle = (pen: Pen, color: string, x: number, y: number, r: number, points = 5, turn = -Math.PI / 2, rim = 0.008) => pen.form(color, (c) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(x + Math.cos(turn + (i / points) * Math.PI) * (i % 2 ? r * 0.46 : r), y + Math.sin(turn + (i / points) * Math.PI) * (i % 2 ? r * 0.46 : r));
  c.closePath();
}, rim);

function leafAt(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.5, 0);
      c.quadraticCurveTo(0, -0.5, 0.5, 0);
      c.quadraticCurveTo(0, 0.5, -0.5, 0);
    }, 0.09);
    p.line(deep(p.look, color, 0.4), 0.05, [-0.7, 0], [0.3, 0]);
  }, turn);
}

/** The same door again and again, smaller each time */
function endlessDoors(pen: Pen, world: World, depth: number) {
  const { c, look } = world;
  skyIn(pen, c(210, 0.62), c(200, 0.86), -0.4);
  ground(pen, c(130, 0.56), [[-0.25, -0.34], [0, -0.37], [0.25, -0.33]]);
  pen.blob(c(40, 0.76), [[-0.09, 0.08], [-0.03, -0.18], [0.02, -0.25], [0.05, -0.18], [0.1, 0.08]], 0);
  if (depth === 0) return;
  pen.at(0.02, -0.21, 0.5, (p) => {
    p.box(c(4, 0.46), -HALF - 0.07, -TALL - 0.07, HALF * 2 + 0.14, TALL + 0.07, 0.02);
    p.clip((d) => d.rect(-HALF, -TALL, HALF * 2, TALL), () => endlessDoors(p, world, depth - 1));
    p.poly(c(4, 0.56), [[-HALF, -TALL], [-HALF - 0.17, -TALL - 0.05], [-HALF - 0.17, 0.05], [-HALF, 0]]);
    p.ball(look.pale, -HALF - 0.13, -0.36, 0.02);
  }, 0, false, 0.018);
}

const PLACES: readonly Place[] = [
  { // The open sea
    glow: [205, 0.8],
    gear: 'snorkel',
    view: (pen, { c, look }) => {
      skyIn(pen, c(210, 0.6), c(45, 0.88), -0.44);
      pen.disc(c(45, 0.86), 0.08, -0.54, 0.075);
      pen.flat(c(205, 0.42), -0.5, -0.44, 1, 0.6);
      pen.poly(look.pale, [[-0.1, -0.47], [-0.1, -0.62], [-0.02, -0.47]], 0.008);
      pen.poly(c(4, 0.46), [[-0.17, -0.46], [0.01, -0.46], [-0.03, -0.42], [-0.13, -0.42]], 0.008);
      for (let i = 0; i < 4; i++) {
        const y = -0.36 + i * 0.105;
        const wave = c(205, 0.5 - i * 0.05);
        pen.form(wave, (d) => {
          d.moveTo(-0.5, 0.2);
          for (let k = 0; k <= 8; k++) d.quadraticCurveTo(-0.44 + k * 0.12 + (i % 2) * 0.05, y - 0.06 - i * 0.012, -0.38 + k * 0.12 + (i % 2) * 0.05, y);
          d.lineTo(0.7, 0.2);
          d.closePath();
        }, 0);
        for (let k = 0; k < 8; k++) pen.arc(look.pale, 0.011, -0.44 + k * 0.12 + (i % 2) * 0.05, y + 0.01, 0.05, 3.7, 5.3);
      }
    },
    spill: (pen, { c, look, much }) => {
      puddle(pen, c(205, 0.44), much);
      pen.blob(c(205, 0.6), [[-0.19, 0.0], [0.17, 0.0], [0.2, 0.07], [0.02, 0.12], [-0.2, 0.09]], 0);
      for (let i = 0; i < 9; i++) pen.disc(look.pale, -0.26 + i * 0.066, 0.13 + Math.sin(i * 2.2) * 0.025 + much * 0.06 * Math.sin((i / 8) * Math.PI), 0.024, 0.014);
      if (much > 0.4) fish(pen, c(24, 0.62), 0.22, 0.06, 0.13, 0.5);
      if (much > 0.7) fish(pen, c(350, 0.55), -0.2, 0.1, 0.11, -0.7);
    },
  },
  { // Between the planets
    glow: [270, 0.62],
    gear: 'helmet',
    view: (pen, { c, look, own }) => {
      skyIn(pen, toned(look, c(250, 0.1), 0.05), c(280, 0.24), 0);
      for (let i = 0; i < 26; i++) pen.disc(look.pale, ((own[i % 12] * 9.7 + i * 0.37) % 1 - 0.5) * 0.46, -((own[(i + 5) % 12] * 7.3 + i * 0.61) % 1) * TALL, 0.004 + (i % 4) * 0.002);
      pen.ball(c(30, 0.6), -0.05, -0.52, 0.115);
      for (const y of [-0.56, -0.5]) pen.curve(c(30, 0.42), 0.02, [[-0.15, y], [-0.05, y + 0.02], [0.05, y]]);
      pen.stroke(c(48, 0.8), 0.022, (d) => d.ellipse(-0.05, -0.52, 0.2, 0.05, -0.3, -0.35, Math.PI + 0.35));
      pen.ball(c(180, 0.56), 0.13, -0.24, 0.055);
      pen.ball(look.pale, -0.13, -0.17, 0.034);
      pen.curve(withAlpha(look.pale, 0.8), 0.014, [[0.2, -0.74], [0.1, -0.7], [0.02, -0.71]]);
      sparkle(pen, look.pale, 0.02, -0.71, 0.028, 5, 0, 0);
    },
    spill: (pen, { c, look, much, own }) => {
      puddle(pen, withAlpha(c(280, 0.24), 0.75), much * 0.6);
      for (let i = 0; i < 3 + Math.round(much * 7); i++) sparkle(pen, i % 3 ? c(48, 0.82) : look.pale, -0.3 + i * 0.068, 0.05 + own[i % 12] * 0.17, 0.03 + own[(i + 4) % 12] * 0.026, 5, own[i % 12] * 2);
    },
    out: (pen, { c, much }) => {
      if (much > 0.5) for (const [x, y, r] of [[-0.3, -0.62, 0.035], [0.31, -0.42, 0.028], [0.36, -0.7, 0.022]]) sparkle(pen, c(48, 0.82), x, y, r, 5, x * 4);
    },
  },
  { // October
    glow: [36, 0.76],
    gear: 'leaves',
    view: (pen, { c }) => {
      skyIn(pen, c(36, 0.76), c(48, 0.9), -0.3);
      ground(pen, c(30, 0.5), [[-0.2, -0.24], [0.05, -0.28], [0.25, -0.22]]);
      pen.blob(c(44, 0.72), [[-0.1, 0.06], [-0.03, -0.14], [0.05, -0.24], [0.08, -0.15], [0.11, 0.06]], 0);
      for (const [x, y, r, hue] of [[-0.16, -0.5, 0.13, 8], [0.17, -0.54, 0.15, 26], [0.01, -0.44, 0.08, 46], [-0.24, -0.33, 0.1, 30]]) {
        pen.line(c(28, 0.24), 0.026, [x, y + r * 2.0], [x, y]);
        pen.blob(c(hue, 0.54), [[x - r, y], [x - r * 0.7, y - r * 0.8], [x, y - r], [x + r * 0.8, y - r * 0.7], [x + r, y + r * 0.1], [x + r * 0.4, y + r * 0.8], [x - r * 0.6, y + r * 0.7]], 0);
        for (let i = 0; i < 6; i++) pen.disc(c(hue + 14, 0.7), x + Math.cos(i * 2.1) * r * 0.55, y + Math.sin(i * 1.7) * r * 0.5, 0.013);
      }
    },
    spill: (pen, { c, much, own }) => {
      for (let i = 0; i < 8 + Math.round(much * 18); i++) {
        const t = (i * 0.618 + own[0]) % 1;
        leafAt(pen, c([8, 26, 46, 34][i % 4], 0.58), (t - 0.5) * (0.5 + much * 0.36), 0.03 + ((i * 0.2713 + own[1]) % 1) * (0.12 + much * 0.1), 0.06, i * 1.3);
      }
    },
    out: (pen, { c, much }) => {
      const n = Math.round(much * 9);
      for (let i = 0; i < n; i++) leafAt(pen, c([8, 26, 46][i % 3], 0.6), 0.1 + i * 0.045 + Math.sin(i * 2) * 0.03, -0.3 - i * 0.05 + Math.cos(i * 1.7) * 0.07, 0.065, i * 1.9);
    },
  },
  { // Where winter lives
    glow: [205, 0.9],
    gear: 'snow',
    view: (pen, { c, look, own }) => {
      skyIn(pen, c(214, 0.44), c(205, 0.78), -0.3);
      for (const [x, y, s] of [[-0.12, -0.24, 0.24], [0.14, -0.22, 0.3]]) {
        pen.poly(c(214, 0.62), [[x - s, y], [x, y - s * 1.15], [x + s, y]], 0);
        pen.poly(look.pale, [[x - s * 0.36, y - s * 0.74], [x, y - s * 1.15], [x + s * 0.36, y - s * 0.74], [x + s * 0.12, y - s * 0.82], [x - s * 0.1, y - s * 0.7]], 0);
      }
      ground(pen, look.pale, [[-0.22, -0.22], [0, -0.17], [0.22, -0.24]]);
      for (const [x, y, s] of [[-0.15, -0.12, 0.2], [0.17, -0.09, 0.25], [0.04, -0.17, 0.12]]) for (let k = 0; k < 3; k++) pen.poly(c(150, 0.3), [[x, y - s * (0.6 + k * 0.3)], [x + s * (0.36 - k * 0.07), y - s * (0.05 + k * 0.28)], [x - s * (0.36 - k * 0.07), y - s * (0.05 + k * 0.28)]], 0.006);
      for (let i = 0; i < 30; i++) pen.disc(look.pale, ((own[i % 12] * 9.7 + i * 0.37) % 1 - 0.5) * 0.46, -((own[(i + 5) % 12] * 7.3 + i * 0.61) % 1) * TALL, 0.007 + (i % 3) * 0.003);
    },
    spill: (pen, { c, look, much, own }) => {
      pen.blob(c(210, 0.76), [[-0.24, -0.02], [0.24, -0.02], [0.34 + much * 0.08, 0.08], [0.2 + much * 0.1, 0.17 + much * 0.06], [-0.1, 0.18 + much * 0.05], [-0.32 - much * 0.08, 0.13]], 0);
      pen.blob(look.pale, [[-0.23, -0.06], [-0.05, -0.05 - much * 0.03], [0.22, -0.07], [0.3 + much * 0.06, 0.06], [0.12, 0.12 + much * 0.05], [-0.28 - much * 0.07, 0.1]], 0);
      // A visitor who does not feel the difference
      if (much > 0.45) pen.at(own[2] < 0.5 ? 0.27 : -0.27, 0.15, 0.19, (p) => {
        p.blob(look.ink, [[-0.3, 0], [-0.34, -0.5], [-0.2, -0.95], [0, -1.08], [0.2, -0.95], [0.34, -0.5], [0.3, 0]], 0.05);
        p.blob(look.pale, [[-0.19, -0.06], [-0.2, -0.45], [0, -0.68], [0.2, -0.45], [0.19, -0.06]], 0);
        p.poly(c(36, 0.66), [[-0.07, -0.78], [0.07, -0.78], [0, -0.68]], 0.03);
        for (const s of [-1, 1]) {
          p.disc(look.pale, s * 0.09, -0.86, 0.045);
          p.disc(look.ink, s * 0.09, -0.86, 0.022);
          p.limb(look.ink, [[s * 0.3, -0.6], [s * 0.45, -0.3]], [0.08, 0.05], 0.04);
          p.ball(c(36, 0.66), s * 0.15, 0.0, 0.13, 0.05, 0, 0.03);
        }
      });
    },
  },
  { // A desert with a short queue
    glow: [40, 0.84],
    gear: 'sand',
    view: (pen, { c }) => {
      skyIn(pen, c(24, 0.62), c(46, 0.9), -0.36);
      pen.disc(c(46, 0.92), -0.08, -0.6, 0.085);
      ground(pen, c(34, 0.6), [[-0.2, -0.36], [0.02, -0.44], [0.24, -0.33]]);
      ground(pen, c(40, 0.72), [[-0.22, -0.2], [-0.02, -0.22], [0.12, -0.3], [0.26, -0.2]]);
      ground(pen, c(44, 0.8), [[-0.24, -0.12], [0.0, -0.05], [0.24, -0.13]]);
      pen.at(0.05, -0.27, 0.22, (p) => {
        const hide = c(28, 0.42);
        for (const x of [-0.24, -0.14, 0.14, 0.24]) p.line(hide, 0.055, [x, -0.2], [x * 1.1, 0.2]);
        p.blob(hide, [[-0.34, -0.24], [-0.24, -0.4], [-0.14, -0.62], [-0.02, -0.38], [0.1, -0.62], [0.22, -0.38], [0.34, -0.26], [0.1, -0.12], [-0.2, -0.12]], 0);
        p.limb(hide, [[0.3, -0.26], [0.46, -0.3], [0.5, -0.6], [0.62, -0.62]], [0.07, 0.06, 0.05, 0.06], 0);
        p.box(c(350, 0.5), -0.14, -0.46, 0.18, 0.16, 0.03, 0.03);
      });
    },
    spill: (pen, { c, much }) => {
      pen.blob(c(40, 0.62), [[-0.23, -0.02], [0.23, -0.02], [0.32 + much * 0.1, 0.1], [0.12, 0.17 + much * 0.09], [-0.16, 0.16 + much * 0.09], [-0.34 - much * 0.08, 0.1]], 0);
      pen.blob(c(44, 0.78), [[-0.22, -0.08 - much * 0.05], [0.0, -0.05], [0.22, -0.1 - much * 0.04], [0.26 + much * 0.06, 0.05], [0.02, 0.11 + much * 0.05], [-0.28 - much * 0.04, 0.06]], 0);
      for (let i = 0; i < 3; i++) pen.curve(c(36, 0.56), 0.008, [[-0.2 + i * 0.05, 0.02 + i * 0.035], [0.0, 0.05 + i * 0.035], [0.18 - i * 0.02, 0.01 + i * 0.035]]);
    },
  },
  { // Green all over
    glow: [120, 0.7],
    gear: 'net',
    view: (pen, { c, look }) => {
      skyIn(pen, c(140, 0.3), c(90, 0.78), -0.1);
      for (const x of [-0.17, 0.02, 0.19]) pen.line(c(120, 0.24), 0.04, [x, 0.1], [x + 0.02, -0.9]);
      for (let i = 0; i < 9; i++) leafAt(pen, c(130, 0.26 + (i % 3) * 0.12), -0.22 + (i % 3) * 0.2, -0.74 + Math.floor(i / 3) * 0.24, 0.25, 0.5 + i * 0.9);
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) leafAt(pen, c(140, 0.36 + (i % 2) * 0.14), s * (0.2 - i * 0.03), -0.06 - i * 0.05, 0.24, s > 0 ? -2.3 - i * 0.3 : -0.8 + i * 0.3);
      // Somebody watches back
      for (const x of [-0.035, 0.05]) {
        pen.disc(c(52, 0.84), x, -0.37, 0.026, 0.02);
        pen.disc(look.ink, x, -0.37, 0.008, 0.018);
      }
    },
    spill: (pen, { c, much }) => {
      for (let i = 0; i < 4 + Math.round(much * 6); i++) leafAt(pen, c(135, 0.34 + (i % 3) * 0.1), -0.24 + i * 0.052, 0.03 + (i % 3) * 0.035, 0.17 + (i % 2) * 0.05, 0.7 + i * 0.55);
      for (const [x, y] of [[-0.23, 0.1], [0.21, 0.08], [0.03, 0.13]]) {
        for (let k = 0; k < 5; k++) pen.disc(c(340, 0.58), x + Math.cos(k * 1.257) * 0.024, y + Math.sin(k * 1.257) * 0.02, 0.017);
        pen.disc(c(50, 0.84), x, y, 0.012);
      }
    },
    out: (pen, { c, much, look }) => {
      if (much < 0.35) return;
      const vine = c(135, 0.3);
      for (const [s, long] of [[-1, 0.62], [1, 0.8]]) {
        const points: Dot[] = [[s * 0.15, -0.8], [s * 0.25, -0.88], [s * 0.33, -0.7], [s * 0.28, -0.5], [s * 0.35, -0.88 + long]];
        pen.curve(vine, 0.02, points);
        points.slice(1).forEach(([x, y], i) => leafAt(pen, c(130, 0.42), x + s * 0.02, y + 0.03, 0.1, 0.7 + i));
      }
      // A parrot has moved in on the frame
      if (much > 0.6) pen.at(0.13, -0.93, 0.2, (p) => {
        const coat = c(4, 0.48);
        p.limb(c(215, 0.42), [[-0.1, 0.15], [-0.28, 0.6]], [0.12, 0.05]);
        p.blob(coat, [[-0.18, 0.15], [-0.2, -0.3], [0.0, -0.58], [0.2, -0.4], [0.18, 0.05], [0.05, 0.22]]);
        p.blob(c(48, 0.7), [[-0.16, 0.1], [-0.14, -0.2], [0.02, -0.16], [0.0, 0.12]]);
        p.form(look.ink, (d) => {
          d.moveTo(0.17, -0.42);
          d.quadraticCurveTo(0.38, -0.36, 0.26, -0.16);
          d.lineTo(0.16, -0.26);
          d.closePath();
        });
        p.disc(look.pale, 0.08, -0.4, 0.05);
        p.disc(look.ink, 0.09, -0.4, 0.025);
      });
    },
  },
  { // Very deep down
    glow: [190, 0.6],
    gear: 'snorkel',
    view: (pen, { c, look, own }) => {
      skyIn(pen, c(200, 0.42), c(225, 0.12), 0);
      for (let i = 0; i < 3; i++) pen.facet(withAlpha(look.pale, 0.14), [-0.16 + i * 0.13, -0.9], [-0.08 + i * 0.13, -0.9], [-0.2 + i * 0.16, -0.1], [-0.32 + i * 0.16, -0.1]);
      pen.blob(c(260, 0.2), [[-0.3, 0.1], [-0.2, -0.14], [-0.08, -0.05], [0.06, -0.12], [0.18, -0.03], [0.3, -0.16], [0.3, 0.1]], 0);
      for (const [x, y, s] of [[0.1, -0.62, 1], [-0.12, -0.36, 0.7]]) {
        for (let k = -2; k <= 2; k++) pen.curve(c(330, 0.7), 0.009, [[x + k * 0.018 * s, y], [x + k * 0.024 * s + 0.012, y + 0.06 * s], [x + k * 0.018 * s, y + 0.13 * s]]);
        pen.form(c(330, 0.6), (d) => {
          d.moveTo(x - 0.06 * s, y + 0.01);
          d.bezierCurveTo(x - 0.06 * s, y - 0.09 * s, x + 0.06 * s, y - 0.09 * s, x + 0.06 * s, y + 0.01);
          d.closePath();
        }, 0.007);
      }
      for (let i = 0; i < 9; i++) pen.arc(withAlpha(look.pale, 0.85), 0.006, (own[i % 12] - 0.5) * 0.4, -0.12 - i * 0.075, 0.009 + (i % 3) * 0.005, 0, TAU);
    },
    spill: (pen, { c, look, much }) => {
      puddle(pen, c(205, 0.34), much * 0.9);
      for (const [x, y] of [[-0.12, 0.09], [0.1, 0.12]]) pen.curve(withAlpha(look.pale, 0.7), 0.009, [[x - 0.06, y], [x, y - 0.012], [x + 0.06, y]]);
    },
    out: (pen, { c, much, look }) => {
      const hide = c(330, 0.42);
      const arm = (points: Dot[], widths: number[], side: number) => {
        pen.limb(hide, points, widths);
        sampleLimb(points, widths, 5).forEach(([x, y, w], i) => {
          if (i % 2 === 0 && w > 0.012) pen.disc(light(look, hide, 0.65), x + side * w * 0.45, y + w * 0.3, w * 0.33);
        });
      };
      arm([[0.08, -0.2], [0.24, -0.1], [0.3, 0.1], [0.44, 0.1], [0.45, -0.02]], [0.075, 0.062, 0.046, 0.03, 0.012], -1);
      if (much > 0.5) arm([[-0.1, -0.45], [-0.26, -0.5], [-0.37, -0.36], [-0.3, -0.26]], [0.06, 0.045, 0.028, 0.012], 1);
    },
  },
  { // The night train is on time
    glow: [50, 0.84],
    gear: 'suitcase',
    view: (pen, { c, look, own }) => {
      skyIn(pen, c(236, 0.1), c(280, 0.3), -0.3);
      for (let i = 0; i < 12; i++) pen.disc(look.pale, (own[i] - 0.5) * 0.44, -0.45 - own[(i + 3) % 12] * 0.36, 0.005);
      ground(pen, c(150, 0.14), [[-0.24, -0.36], [0, -0.33], [0.24, -0.38]]);
      pen.facet(c(30, 0.3), [-0.02, -0.34], [0.02, -0.34], [0.2, 0.02], [-0.2, 0.02]);
      const beam = pen.ctx.createRadialGradient(0, -0.36, 0, 0, -0.36, 0.3);
      beam.addColorStop(0, withAlpha(c(50, 0.92), 0.95));
      beam.addColorStop(1, withAlpha(c(50, 0.92), 0));
      pen.disc(beam, 0, -0.36, 0.3);
      for (const [x, y, r] of [[0.02, -0.58, 0.05], [0.07, -0.66, 0.065], [0.13, -0.76, 0.08]]) pen.disc(withAlpha(look.pale, 0.75), x, y, r);
      pen.box(look.ink, -0.09, -0.45, 0.18, 0.2, 0.05, 0.008);
      pen.box(c(4, 0.46), -0.11, -0.28, 0.22, 0.06, 0.01, 0.008);
      pen.box(look.ink, -0.025, -0.54, 0.05, 0.1, 0.01, 0.008);
      pen.ball(c(50, 0.92), 0, -0.36, 0.042);
    },
    spill: (pen, { c, look }) => {
      const wood = c(30, 0.32);
      for (let i = 0; i < 6; i++) pen.box(wood, -0.24 - i * 0.022, -0.005 + i * 0.046, 0.48 + i * 0.044, 0.022, 0.004, 0.006);
      for (const s of [-1, 1]) {
        pen.line(look.ink, 0.026, [s * 0.16, -0.02], [s * 0.27, 0.27]);
        pen.line(c(210, 0.76), 0.014, [s * 0.16, -0.02], [s * 0.27, 0.27]);
      }
    },
    out: (pen, { much, look }) => {
      if (much > 0.4) for (const [x, y, r] of [[0.2, -0.86, 0.06], [0.29, -0.93, 0.075], [0.4, -0.96, 0.055]]) pen.ball(light(look, look.pale, 0.2), x, y, r);
    },
  },
  { // A library without walls
    glow: [46, 0.84],
    gear: 'book',
    view: (pen, { c }) => {
      skyIn(pen, c(30, 0.3), c(44, 0.66), 0);
      for (let j = 0; j < 6; j++) {
        const y = -0.7 + j * 0.135;
        pen.flat(c(28, 0.22), -0.3, y, 0.6, 0.018);
        for (let i = 0; i < 13; i++) {
          const h = 0.075 + ((i * 7 + j * 3) % 4) * 0.011;
          if ((i + j * 2) % 11 !== 5) pen.box(c([4, 210, 46, 140, 300, 24][(i + j) % 6], 0.44 + ((i * 3 + j) % 3) * 0.1), -0.23 + i * 0.036, y - h, 0.03, h, 0.003, 0.004);
        }
      }
      pen.facet(c(4, 0.42), [-0.06, -0.16], [0.06, -0.16], [0.16, 0.05], [-0.16, 0.05]);
      const glow = pen.ctx.createRadialGradient(0, -0.3, 0, 0, -0.3, 0.3);
      glow.addColorStop(0, withAlpha(c(50, 0.92), 0.65));
      glow.addColorStop(1, withAlpha(c(50, 0.92), 0));
      pen.disc(glow, 0, -0.3, 0.3);
      for (const s of [-1, 1]) pen.line(c(34, 0.56), 0.013, [0.1 + s * 0.03, -0.8], [0.13 + s * 0.045, 0.02]);
      for (let i = 0; i < 9; i++) pen.line(c(34, 0.56), 0.011, [0.074 + i * 0.002, -0.74 + i * 0.085], [0.134 + i * 0.005, -0.74 + i * 0.085]);
    },
    spill: (pen, { c, look, much, own }) => {
      for (let i = 0; i < 3 + Math.round(much * 5); i++) pen.at(-0.24 + i * 0.075, 0.04 + own[i] * 0.13, 0.13, (p) => {
        p.box(c([4, 210, 46, 140, 300][i % 5], 0.48), -0.45, -0.3, 0.9, 0.6, 0.05, 0.05);
        p.flat(look.pale, -0.4, 0.2, 0.8, 0.07);
        p.line(look.pale, 0.05, [-0.2, -0.1], [0.2, -0.1]);
      }, (own[i] - 0.5) * 1.6);
    },
    out: (pen, { c, look, much }) => {
      // Books fly south from here
      if (much > 0.5) for (const [x, y, s] of [[0.32, -0.66, 0.1], [-0.33, -0.8, 0.08], [0.42, -0.84, 0.065]]) pen.at(x, y, s, (p) => {
        for (const k of [-1, 1]) p.poly(look.pale, [[0, 0.1], [k * 0.55, -0.42], [k * 0.95, -0.2], [k * 0.4, 0.25]], 0.08);
        p.line(c(4, 0.46), 0.12, [0, 0.1], [0, 0.22]);
      }, x * 0.3);
    },
  },
  { // Long ago
    glow: [90, 0.74],
    gear: 'net',
    view: (pen, { c }) => {
      skyIn(pen, c(24, 0.6), c(48, 0.84), -0.3);
      pen.poly(c(280, 0.34), [[-0.3, -0.24], [-0.12, -0.52], [-0.06, -0.52], [0.12, -0.24]], 0);
      pen.poly(c(12, 0.52), [[-0.125, -0.52], [-0.055, -0.52], [-0.07, -0.44], [-0.09, -0.47], [-0.11, -0.42]], 0);
      for (const [x, y, r] of [[-0.09, -0.6, 0.04], [-0.05, -0.68, 0.055], [0.02, -0.75, 0.07]]) pen.disc(withAlpha(c(280, 0.56), 0.8), x, y, r);
      ground(pen, c(110, 0.36), [[-0.2, -0.24], [0, -0.28], [0.24, -0.25]]);
      ground(pen, c(110, 0.5), [[-0.24, -0.1], [0.0, -0.14], [0.24, -0.06]]);
      for (const x of [-0.19, -0.02]) {
        pen.line(c(28, 0.28), 0.02, [x, -0.1], [x + 0.02, -0.36]);
        for (let k = 0; k < 6; k++) pen.limb(c(135, 0.34), [[x + 0.02, -0.36], [x + 0.02 + Math.cos(k * 1.05) * 0.06, -0.38 + Math.sin(k * 1.05) * 0.03], [x + 0.02 + Math.cos(k * 1.05) * 0.1, -0.34 + Math.sin(k * 1.05) * 0.05]], [0.006, 0.011, 0.003], 0);
      }
      pen.poly(c(280, 0.2), [[0.09, -0.62], [0.15, -0.65], [0.18, -0.61], [0.23, -0.67], [0.2, -0.59], [0.14, -0.6]], 0);
    },
    spill: (pen, { c, much }) => {
      // Footprints lead out, none lead back
      for (let i = 0; i < 2 + Math.round(much * 2); i++) pen.at((i % 2 ? 0.13 : -0.12) + i * 0.01, 0.05 + i * 0.06, 0.1, (p) => {
        const mud = c(28, 0.36);
        p.disc(mud, 0, -0.1, 0.34, 0.26);
        for (const a of [-0.7, 0, 0.7]) p.disc(mud, Math.sin(a) * 0.5, 0.18 + Math.cos(a) * 0.18, 0.12, 0.2, -a);
      });
    },
    out: (pen, { c, look, much }) => {
      // The neck finds the flowers of the meadow
      const hide = c(150, 0.46);
      const reach = much > 0.4 ? 1 : 0.7;
      pen.limb(hide, [[0.06, -0.12], [0.02, -0.46], [0.2, -0.66], [0.2 + reach * 0.16, -0.5], [0.24 + reach * 0.16, -0.24]], [0.13, 0.1, 0.075, 0.062, 0.056]);
      for (const [x, y] of [[0.0, -0.3], [0.05, -0.44], [0.12, -0.55], [0.24, -0.62]]) pen.disc(c(150, 0.34), x, y, 0.02, 0.026);
      pen.at(0.25 + reach * 0.16, -0.17, 1, (p) => {
        p.blob(hide, [[-0.07, -0.06], [0.05, -0.08], [0.085, 0.0], [0.1, 0.1], [0.02, 0.14], [-0.05, 0.09]]);
        p.disc(look.pale, 0.035, -0.02, 0.02);
        p.disc(look.ink, 0.038, -0.016, 0.011);
        p.curve(look.ink, 0.009, [[0.095, 0.085], [0.045, 0.085], [0.01, 0.06]]);
        p.disc(look.ink, 0.085, 0.045, 0.006);
        p.curve(c(130, 0.36), 0.012, [[0.05, 0.12], [0.1, 0.16], [0.09, 0.2]]);
        for (let k = 0; k < 5; k++) p.disc(look.pale, 0.09 + Math.cos(k * 1.257) * 0.022, 0.21 + Math.sin(k * 1.257) * 0.02, 0.014);
        p.disc(c(48, 0.76), 0.09, 0.21, 0.012);
      });
    },
  },
  { // Above the weather
    glow: [200, 0.92],
    gear: 'balloon',
    view: (pen, { c, look }) => {
      skyIn(pen, c(212, 0.5), c(330, 0.86), -0.2);
      for (const [x, y, s, hue] of [[0.07, -0.55, 1, 4], [-0.14, -0.38, 0.55, 46]]) {
        pen.form(c(hue, 0.52), (d) => {
          d.moveTo(x - 0.03 * s, y + 0.13 * s);
          d.bezierCurveTo(x - 0.16 * s, y, x - 0.1 * s, y - 0.14 * s, x, y - 0.14 * s);
          d.bezierCurveTo(x + 0.1 * s, y - 0.14 * s, x + 0.16 * s, y, x + 0.03 * s, y + 0.13 * s);
          d.closePath();
        }, 0.008);
        pen.curve(look.pale, 0.02 * s, [[x, y - 0.13 * s], [x - 0.03 * s, y], [x - 0.005, y + 0.12 * s]]);
        pen.curve(look.pale, 0.02 * s, [[x + 0.03 * s, y - 0.12 * s], [x + 0.06 * s, y], [x + 0.02 * s, y + 0.12 * s]]);
        pen.box(c(30, 0.4), x - 0.028 * s, y + 0.16 * s, 0.056 * s, 0.045 * s, 0.005, 0.006);
      }
      for (const [y, tone] of [[-0.24, 0.82], [-0.14, 0.9]] as const) for (let i = 0; i < 6; i++) pen.disc(lerpColor(c(330, tone), look.pale, 0.5), -0.24 + i * 0.1, y + (i % 2) * 0.02, 0.085, 0.07);
      pen.flat(look.pale, -0.4, -0.12, 0.8, 0.3);
      for (let i = 0; i < 6; i++) pen.disc(look.pale, -0.25 + i * 0.1, -0.1 + (i % 2) * 0.03, 0.075, 0.06);
    },
    spill: (pen, { c, look, much }) => {
      const shade = lerpColor(c(330, 0.82), look.pale, 0.4);
      for (const [color, dy, r] of [[shade, 0.03, 1], [look.pale, 0, 0.94]] as const) for (const [x, y, s] of [[-0.17, 0.0, 0.1], [0.02, 0.02, 0.12], [0.19, 0.0, 0.1], [-0.27, 0.08, 0.08], [-0.08, 0.1, 0.1], [0.12, 0.1, 0.1], [0.29, 0.08, 0.075]]) pen.disc(color, x * (0.85 + much * 0.3), y + dy, s * r * (0.7 + much * 0.35), s * r * 0.6 * (0.7 + much * 0.35));
    },
    out: (pen, { look, much }) => {
      if (much > 0.45) for (const [x, y, s] of [[0.36, -0.78, 0.7], [-0.38, -0.55, 0.5]]) for (const [dx, dy, r] of [[-0.08, 0.01, 0.055], [0, -0.025, 0.075], [0.09, 0.01, 0.055]]) pen.disc(look.pale, x + dx * s, y + dy * s, r * s, r * s * 0.8);
    },
  },
  { // A door in a meadow, with a door in it
    glow: [120, 0.84],
    gear: 'suitcase',
    view: (pen, world) => endlessDoors(pen, world, pen.pixel > 90 ? 3 : 2),
    spill: (pen, { c }) => {
      // The path of the inner meadow goes on for a few steps, then for a few stones
      pen.poly(c(40, 0.76), [[-0.1, -0.02], [0.11, -0.02], [0.15, 0.06], [0.13, 0.12], [-0.12, 0.12], [-0.15, 0.06]], 0);
      for (const [x, y, w] of [[-0.09, 0.14, 0.07], [0.07, 0.15, 0.085], [-0.03, 0.21, 0.08], [0.14, 0.22, 0.06], [0.05, 0.28, 0.07], [-0.13, 0.27, 0.05]]) pen.disc(c(40, 0.76), x, y, w, w * 0.42);
    },
  },
  { // The fair is in town
    glow: [330, 0.72],
    gear: 'balloon',
    view: (pen, { c, look }) => {
      skyIn(pen, c(270, 0.14), c(330, 0.42), -0.2);
      const [wx, wy] = [0.02, -0.46];
      for (let i = 0; i < 10; i++) {
        const [x, y] = [wx + Math.cos((i / 10) * TAU) * 0.17, wy + Math.sin((i / 10) * TAU) * 0.17];
        pen.line(withAlpha(look.pale, 0.7), 0.006, [wx, wy], [x, y]);
        pen.ball(c([4, 48, 190, 130][i % 4], 0.62), x, y + 0.012, 0.03, 0.026, 0, 0.006);
      }
      pen.arc(look.pale, 0.012, wx, wy, 0.17, 0, TAU);
      for (const s of [-1, 1]) pen.line(look.pale, 0.014, [wx, wy], [wx + s * 0.09, -0.12]);
      for (const [x, w, hue] of [[-0.16, 0.19, 4], [0.16, 0.2, 190]] as const) {
        for (let i = 0; i < 4; i++) pen.facet(i % 2 ? look.pale : c(hue, 0.5), [x, -0.3], [x - w / 2 + (i * w) / 4, -0.15], [x - w / 2 + ((i + 1) * w) / 4, -0.15]);
        for (let i = 0; i < 4; i++) pen.flat(i % 2 ? look.pale : c(hue, 0.5), x - w / 2 + (i * w) / 4, -0.15, w / 4, 0.12);
      }
      pen.flat(c(40, 0.6), -0.3, -0.04, 0.6, 0.2);
      for (let i = 0; i < 9; i++) pen.disc(c(50, 0.9), -0.2 + i * 0.05, -0.74 + Math.sin((i / 8) * Math.PI) * 0.06, 0.011);
    },
    spill: (pen, { c, much, own }) => {
      for (let i = 0; i < 14 + Math.round(much * 32); i++) {
        const [x, y, a] = [(((i * 0.618 + own[3]) % 1) - 0.5) * (0.5 + much * 0.4), 0.02 + ((i * 0.2713 + own[4]) % 1) * (0.14 + much * 0.1), i * 1.9];
        const color = c([4, 48, 190, 130, 300][i % 5], 0.6);
        if (i % 3) pen.line(color, 0.014, [x, y], [x + Math.cos(a) * 0.022, y + Math.sin(a) * 0.014]);
        else pen.disc(color, x, y, 0.012, 0.009);
      }
    },
    out: (pen, { c, look, much }) => {
      if (much > 0.35) for (const [x, y, hue] of [[0.33, -0.68, 4], [0.41, -0.82, 48], [-0.34, -0.76, 190]]) {
        pen.curve(look.ink, 0.006, [[x, y + 0.06], [x + 0.02, y + 0.15], [x - 0.01, y + 0.24]]);
        pen.ball(c(hue, 0.56), x, y, 0.05, 0.062);
        pen.disc(light(look, c(hue, 0.56), 0.6), x - 0.017, y - 0.022, 0.012, 0.016);
      }
    },
  },
];
// ── Doors ─────────

type Outline = 'square' | 'arch' | 'pointed' | 'round';
type Leaf = 'panels' | 'planks' | 'glass' | 'half' | 'paper' | 'metal' | 'hatch' | 'garden' | 'castle';

interface DoorKind {
  outline: Outline;
  leaf: Leaf;
  /** One leaf that swings, two of them, or something that slides */
  way: 'one' | 'two' | 'slide';
  steps: number;
  crown: 'gable' | 'stone' | 'plain' | 'lamp' | 'roses' | 'rivets' | 'battlements' | 'shell';
}

const DOORS: readonly DoorKind[] = [
  { outline: 'square', leaf: 'panels', way: 'one', steps: 2, crown: 'gable' },
  { outline: 'arch', leaf: 'planks', way: 'one', steps: 1, crown: 'stone' },
  { outline: 'square', leaf: 'glass', way: 'two', steps: 2, crown: 'shell' },
  { outline: 'round', leaf: 'planks', way: 'one', steps: 1, crown: 'lamp' },
  { outline: 'square', leaf: 'half', way: 'one', steps: 0, crown: 'plain' },
  { outline: 'square', leaf: 'paper', way: 'slide', steps: 1, crown: 'plain' },
  { outline: 'square', leaf: 'metal', way: 'slide', steps: 0, crown: 'lamp' },
  { outline: 'round', leaf: 'hatch', way: 'one', steps: 1, crown: 'rivets' },
  { outline: 'arch', leaf: 'garden', way: 'two', steps: 0, crown: 'roses' },
  { outline: 'pointed', leaf: 'castle', way: 'two', steps: 2, crown: 'battlements' },
];

/** The upper edge of an opening at u from 0 to 1, as a share of its height */
function headOf(outline: Outline, u: number): number {
  const x = Math.min(1, Math.abs(u * 2 - 1));
  if (outline === 'arch') return 1 - 0.27 * (1 - Math.sqrt(1 - x * x));
  if (outline === 'pointed') return 1 - 0.36 * x ** 1.5;
  if (outline === 'round') return 0.5 + 0.5 * Math.sqrt(1 - x * x);
  return 1;
}
const footOf = (outline: Outline, u: number) => (outline === 'round' ? 0.5 - 0.5 * Math.sqrt(1 - Math.min(1, Math.abs(u * 2 - 1)) ** 2) : 0);

/** The opening, larger by `more` on every side */
function opening(c: Ctx, outline: Outline, more = 0) {
  const [w, h] = [HALF + more, TALL + more];
  if (outline === 'round') {
    c.ellipse(0, -TALL / 2, 0.3 + more, TALL / 2 + more, 0, 0, TAU);
    return;
  }
  c.moveTo(-w, 0);
  for (let i = 0; i <= 24; i++) c.lineTo(-w + (i / 24) * w * 2, -h * headOf(outline, i / 24));
  c.lineTo(w, 0);
  c.closePath();
}
const widthOf = (outline: Outline) => (outline === 'round' ? 0.3 : HALF);

interface DoorPaint {
  leaf: string;
  frame: string;
  accent: string;
  metal: string;
  stone: string;
}

/**
 * A leaf drawn on any four-cornered face: `at` maps u and v, both from 0 to 1,
 * to a place in the picture. `part` says which half of the opening it closes.
 */
function drawLeaf(pen: Pen, { outline, leaf }: DoorKind, paint: DoorPaint, at: (u: number, v: number) => Dot, part: 'all' | 'left' | 'right', back: boolean) {
  const { look } = pen;
  const { leaf: color, accent, metal } = paint;
  const place = (u: number) => (part === 'all' ? u : part === 'left' ? u / 2 : 0.5 + u / 2);
  const face = back ? deep(look, color, 0.14) : color;
  const steps = outline === 'square' ? 1 : 12;
  const edge: Dot[] = [];
  for (let i = 0; i <= steps; i++) edge.push(at(i / steps, headOf(outline, place(i / steps))));
  for (let i = steps; i >= 0; i--) edge.push(at(i / steps, footOf(outline, place(i / steps))));
  const shape = (c: Ctx) => {
    for (const point of edge) c.lineTo(...point);
    c.closePath();
  };
  const patch = (u0: number, v0: number, u1: number, v1: number): Dot[] => [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
  const dark = deep(look, color, 0.34);
  const pale = light(look, color, 0.34);
  if (leaf === 'garden') {
    // Pickets with gaps
    for (const v of [0.18, 0.46]) pen.poly(color, patch(0, v, 1, v + 0.06), 0.008);
    for (let i = 0; i < 4; i++) pen.poly(color, [at(i / 4 + 0.03, 0.02), at(i / 4 + 0.22, 0.02), at(i / 4 + 0.22, 0.58), at(i / 4 + 0.125, 0.66), at(i / 4 + 0.03, 0.58)], 0.009);
    return;
  }
  pen.form(face, shape);
  pen.clip(shape, () => {
    if (back) {
      // From behind every door is just boards and a brace
      for (const u of [0.2, 0.4, 0.6, 0.8]) pen.line(dark, 0.009, at(u, 0), at(u, 1));
      for (const v of [0.14, 0.74]) pen.poly(pale, patch(0.04, v, 0.96, v + 0.09), 0.008);
      pen.poly(pale, [at(0.06, 0.23), at(0.2, 0.23), at(0.94, 0.74), at(0.8, 0.74)], 0.008);
      return;
    }
    if (leaf === 'panels') for (const [u0, v0, u1, v1] of [[0.12, 0.08, 0.46, 0.36], [0.54, 0.08, 0.88, 0.36], [0.12, 0.44, 0.46, 0.92], [0.54, 0.44, 0.88, 0.92]]) {
      pen.poly(dark, patch(u0, v0, u1, v1), 0);
      pen.poly(pale, patch(u0 + 0.05, v0 + 0.02, u1 - 0.03, v1 - 0.025), 0);
    }
    if (leaf === 'planks' || leaf === 'castle') {
      for (const u of [0.18, 0.36, 0.54, 0.72, 0.88]) pen.line(dark, 0.01, at(u, 0), at(u, 1));
      for (const v of leaf === 'castle' ? [0.16, 0.4, 0.64] : [0.24, 0.7]) {
        pen.poly(metal, [at(0, v), at(0.7, v), at(0.82, v + 0.03), at(0.7, v + 0.06), at(0, v + 0.06)], 0.008);
        for (const u of [0.12, 0.36, 0.6]) pen.disc(look.ink, ...at(u, v + 0.03), 0.009);
      }
    }
    if (leaf === 'glass') {
      for (let j = 0; j < 4; j++) for (const u of [0.14, 0.54]) pen.poly(light(look, near(look, 200, 0.8), 0.3), patch(u, 0.28 + j * 0.17, u + 0.32, 0.42 + j * 0.17), 0.007);
      pen.poly(pale, patch(0.14, 0.06, 0.86, 0.22), 0.007);
    }
    if (leaf === 'paper') {
      pen.poly(light(look, look.pale, 0.4), patch(0.06, 0.2, 0.94, 0.97), 0);
      for (const v of [0.2, 0.36, 0.52, 0.68, 0.84]) pen.line(color, 0.011, at(0, v), at(1, v));
      for (const u of [0.35, 0.65]) pen.line(color, 0.011, at(u, 0.2), at(u, 1));
      pen.curve(near(look, 350, 0.56), 0.01, [at(0.12, 0.24), at(0.3, 0.42), at(0.6, 0.48)]);
      for (const [u, v] of [[0.3, 0.44], [0.46, 0.5], [0.62, 0.48]]) pen.disc(near(look, 350, 0.6), ...at(u, v), 0.02);
    }
    if (leaf === 'metal') {
      for (const u of [0.3, 0.6]) pen.line(light(look, color, 0.6), 0.016, at(u, 0.03), at(u + 0.12, 0.97));
      pen.line(dark, 0.012, at(part === 'left' ? 0.96 : 0.04, 0), at(part === 'left' ? 0.96 : 0.04, 1));
    }
    if (leaf === 'hatch') {
      const [cx, cy] = at(0.5, 0.5);
      pen.stroke(accent, 0.02, (c) => c.ellipse(cx, cy, 0.045, 0.09, 0, 0, TAU));
      for (const a of [0.4, 1.45, 2.5]) pen.line(accent, 0.016, [cx - Math.cos(a) * 0.05, cy - Math.sin(a) * 0.1], [cx + Math.cos(a) * 0.05, cy + Math.sin(a) * 0.1]);
      pen.poly(near(look, 200, 0.76), patch(0.32, 0.72, 0.68, 0.84), 0.01);
    }
    if (leaf === 'half') {
      for (const [v0, v1] of [[0.04, 0.45], [0.53, 0.96]]) {
        pen.poly(pale, patch(0.1, v0, 0.9, v1), 0.007);
        pen.line(color, 0.03, at(0.12, v0 + 0.02), at(0.88, v1 - 0.02));
        pen.line(color, 0.03, at(0.88, v0 + 0.02), at(0.12, v1 - 0.02));
      }
      pen.line(look.ink, 0.014, at(0, 0.49), at(1, 0.49));
    }
  });
  if (!back && leaf !== 'paper' && leaf !== 'metal') pen.ball(metal, ...at(part === 'right' ? 0.12 : 0.88, 0.44), 0.017, 0.02);
}

function drawSteps(pen: Pen, steps: number, half: number, stone: string) {
  const { look } = pen;
  for (let i = steps - 1; i >= 0; i--) {
    const [w, y] = [half + 0.09 + i * 0.05, i * 0.045];
    pen.box(deep(look, stone, 0.3), -w, y, w * 2, 0.045, 0.006);
    pen.poly(light(look, stone, 0.25), [[-w, y], [w, y], [w - 0.035, y - 0.022], [-w + 0.035, y - 0.022]], 0.007);
  }
}

function drawFrame(pen: Pen, { outline, crown }: DoorKind, { frame, accent, metal, stone }: DoorPaint) {
  const { look } = pen;
  const half = widthOf(outline);
  const ring = (c: Ctx) => {
    opening(c, outline, 0.075);
    opening(c, outline);
  };
  pen.ctx.beginPath();
  ring(pen.ctx);
  pen.ctx.lineJoin = 'round';
  pen.ctx.lineWidth = Math.max(0.022, 2 / pen.pixel);
  pen.ctx.strokeStyle = deep(look, frame, 0.72);
  pen.ctx.stroke();
  pen.ctx.fillStyle = frame;
  pen.ctx.fill('evenodd');
  pen.stroke(light(look, frame, 0.45), 0.012, (c) => opening(c, outline, 0.055));
  pen.stroke(deep(look, frame, 0.35), 0.01, (c) => opening(c, outline, 0.022));
  const top = -TALL - 0.075;
  if (crown === 'gable') {
    pen.poly(frame, [[-half - 0.13, top], [0, top - 0.14], [half + 0.13, top]]);
    pen.poly(accent, [[-half - 0.03, top - 0.022], [0, top - 0.105], [half + 0.03, top - 0.022]], 0.008);
  }
  if (crown === 'stone') for (let i = 0; i < 9; i++) {
    const u = i / 8;
    const [x, y] = [-half - 0.037 + u * (half * 2 + 0.074), -(TALL + 0.037) * headOf(outline, u)];
    pen.line(deep(look, frame, 0.5), 0.009, [x * 0.9, y + 0.034], [x * 1.12, y - 0.03]);
  }
  if (crown === 'shell') {
    for (let i = 0; i < 7; i++) {
      const a = Math.PI + ((i + 0.5) / 7) * Math.PI;
      pen.limb(i % 2 ? accent : frame, [[0, top + 0.01], [Math.cos(a) * 0.15, top + Math.sin(a) * 0.13]], [0.014, 0.036]);
    }
    pen.box(frame, -half - 0.12, top - 0.005, half * 2 + 0.24, 0.035, 0.01);
  }
  if (crown === 'lamp') {
    const x = half + 0.13;
    pen.line(look.ink, 0.016, [half + 0.04, top + 0.2], [x, top + 0.2]);
    pen.poly(accent, [[x - 0.03, top + 0.23], [x + 0.03, top + 0.23], [x + 0.042, top + 0.33], [x - 0.042, top + 0.33]]);
    pen.disc(light(look, near(look, 48, 0.88), 0.4), x, top + 0.285, 0.024, 0.032);
    pen.poly(look.ink, [[x - 0.045, top + 0.23], [x, top + 0.18], [x + 0.045, top + 0.23]], 0);
  }
  if (crown === 'roses') for (let i = 0; i < 26; i++) {
    const u = i / 25;
    const [x, y] = [-half - 0.04 + u * (half * 2 + 0.08), -(TALL + 0.04) * headOf(outline, u) * (u < 0.02 || u > 0.98 ? 0.7 : 1)];
    leafAt(pen, near(look, 135, 0.36 + (i % 2) * 0.12), x + Math.sin(i * 2.7) * 0.035, y + Math.cos(i * 1.9) * 0.035, 0.075, i * 1.3);
    if (i % 3 === 1) {
      pen.ball(near(look, 350, 0.56), x + Math.cos(i) * 0.02, y, 0.034, 0.032, 0, 0.007);
      pen.arc(near(look, 350, 0.78), 0.008, x + Math.cos(i) * 0.02, y, 0.015, 0.4, 4.6);
    }
  }
  if (crown === 'rivets') for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    pen.disc(metal, Math.cos(a) * 0.338, -TALL / 2 + Math.sin(a) * (TALL / 2 + 0.038), 0.014);
  }
  if (crown === 'battlements') {
    pen.box(stone, -half - 0.1, top - 0.02, half * 2 + 0.2, 0.06, 0.006);
    for (let i = 0; i < 4; i++) pen.box(stone, -half - 0.1 + i * 0.187, top - 0.085, 0.08, 0.075, 0.006);
    for (const s of [-1, 1]) pen.poly(accent, [[s * (half + 0.045) - 0.035, top + 0.06], [s * (half + 0.045) + 0.035, top + 0.06], [s * (half + 0.045) + 0.035, top + 0.27], [s * (half + 0.045), top + 0.22], [s * (half + 0.045) - 0.035, top + 0.27]], 0.008);
  }
}

/** A whole door: its world behind, its leaves open, its frame, and what comes out */
function drawOpenDoor(pen: Pen, kind: DoorKind, paint: DoorPaint, place: Place, world: World) {
  const { outline, way, steps } = kind;
  const half = widthOf(outline);
  drawSteps(pen, steps, half, paint.stone);
  // Leaves that swing towards us get larger at their free side
  const swing = (side: number, wide: number) => (u: number, v: number): Dot => {
    const t = side < 0 ? 1 - u : u;
    const near = 0.1 * t;
    return [side * (half + 0.01 + t * wide), near * 0.75 - v * (TALL + near)];
  };
  pen.clip((c) => opening(c, outline), () => {
    pen.at(0, 0, half / HALF, (p) => place.view(p, world));
    if (half > HALF) pen.ctx.globalAlpha = 1;
  });
  if (way === 'slide') {
    pen.clip((c) => opening(c, outline), () => {
      for (const side of [-1, 1]) drawLeaf(pen, kind, paint, (u, v) => [side < 0 ? -half - 0.31 + u * 0.38 : half - 0.07 + u * 0.38, -v * TALL], side < 0 ? 'left' : 'right', false);
    });
  }
  drawFrame(pen, kind, paint);
  if (way === 'one') drawLeaf(pen, kind, paint, swing(-1, half * 0.78), 'all', false);
  if (way === 'two') {
    drawLeaf(pen, kind, paint, swing(-1, half * 0.52), 'left', false);
    drawLeaf(pen, kind, paint, swing(1, half * 0.52), 'right', false);
  }
  pen.at(0, steps * 0.045, 1, (p) => place.spill(p, world));
  place.out?.(pen, world);
}

/** The same thing from the other side is only a door */
function drawBackDoor(pen: Pen, kind: DoorKind, paint: DoorPaint) {
  const { look } = pen;
  const half = widthOf(kind.outline);
  for (const s of [-1, 1]) pen.poly(near(look, 30, 0.42), [[s * (half + 0.03), -0.5], [s * (half + 0.24), 0.07], [s * (half + 0.18), 0.07], [s * (half + 0.03), -0.42]]);
  drawFrame(pen, { ...kind, crown: kind.crown === 'gable' ? 'gable' : 'plain' }, { ...paint, frame: deep(look, paint.frame, 0.16), accent: deep(look, paint.frame, 0.3) });
  drawLeaf(pen, { ...kind, leaf: 'planks' }, paint, (u, v) => [-half + u * half * 2, -v * TALL], 'all', true);
  pen.ball(paint.metal, -half + 0.05, -0.36, 0.018, 0.02);
}

// ── Travellers ─────────

function traveller(pen: Pen, wear: Wear, gear: Gear, world: World, pose: 'step' | 'walk' | 'wonder') {
  const { c, look, own } = world;
  const stance: Stance = {
    step: { hip: [0, -0.47], neck: [0.03, -0.79], hands: [[-0.16, -0.52], [0.2, -0.62]], feet: [[-0.11, -0.03], [0.13, 0.0]], face: 0.7, arms: [1, -1], legs: [-1, -1] } as Stance,
    walk: { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.14, -0.5], [0.16, -0.5]], feet: [[-0.16, -0.04], [0.16, 0.0]], face: 0.8, arms: [1, 1], legs: [-1, -1] } as Stance,
    wonder: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.5], [0.09, -0.98]], feet: [[-0.06, 0], [0.06, 0]], face: 0.6, arms: [-1, 1] } as Stance,
  }[pose];
  const [, [hx, hy]] = stance.hands;
  const at = pose === 'wonder' ? stance.hands[0] : ([hx, hy] as Dot);
  drawPerson(pen, wear, stance, {
    mood: pose === 'wonder' ? 'sour' : own[7] < 0.35 ? 'open' : 'smile',
    head: (p) => {
      if (gear === 'snorkel') {
        p.box(c(200, 0.6), -0.05, -0.028, 0.115, 0.05, 0.022, 0.013);
        p.line(look.ink, 0.015, [-0.07, -0.005], [-0.05, -0.005]);
        p.curve(c(24, 0.6), 0.02, [[0.03, 0.045], [-0.07, 0.04], [-0.085, -0.04], [-0.085, -0.13]]);
      }
      if (gear === 'helmet') {
        p.arc(look.ink, 0.03, 0, -0.005, 0.115, 0, TAU);
        p.arc(look.pale, 0.017, 0, -0.005, 0.115, 0, TAU);
        p.arc(withAlpha(look.pale, 0.9), 0.012, 0, -0.005, 0.088, 3.5, 4.5);
      }
      if (gear === 'snow') {
        p.blob(wear.trim, [[-0.075, -0.03], [-0.07, -0.1], [0, -0.14], [0.07, -0.1], [0.075, -0.03]]);
        for (const [x, y] of [[-0.045, -0.115], [0.0, -0.14], [0.045, -0.115]]) p.ball(look.pale, x, y, 0.032, 0.022, 0, 0.007);
      }
      if (gear === 'sand' || gear === 'net') {
        p.ball(c(38, 0.7), 0, -0.045, 0.125, 0.028);
        p.blob(c(38, 0.7), [[-0.062, -0.05], [-0.05, -0.12], [0.05, -0.12], [0.062, -0.05]]);
        p.line(wear.trim, 0.017, [-0.058, -0.06], [0.058, -0.06]);
      }
      if (gear === 'leaves') for (const [x, y, a] of [[-0.05, -0.075, 0.4], [0.02, -0.09, -0.5], [0.06, -0.05, 1]]) leafAt(p, c(20, 0.56), x, y, 0.07, a);
    },
    torso: gear === 'snow' || gear === 'leaves' ? (p) => {
      p.limb(wear.trim, [[0.05, 0.03], [0.07, 0.13], [0.055, 0.2]], [0.022, 0.024, 0.026]);
      p.limb(wear.trim, [[-0.06, 0.012], [0, 0.03], [0.06, 0.012]], [0.026, 0.028, 0.026]);
    } : undefined,
  });
  const [x, y] = at;
  if (gear === 'snorkel') fish(pen, c(24, 0.62), x + 0.02, y + 0.12, 0.17, 1.4);
  if (gear === 'helmet') sparkle(pen, c(48, 0.84), x + 0.02, y - 0.06, 0.085);
  if (gear === 'snow') {
    pen.ball(look.pale, x + 0.01, y - 0.05, 0.06);
    for (const [sx, sy] of [[-0.09, -0.7], [0.1, -0.7]]) pen.ball(look.pale, sx + 0.03, sy - 0.02, 0.045, 0.022, 0, 0.007);
  }
  if (gear === 'sand') {
    // A shoe full of desert
    for (let i = 0; i < 11; i++) pen.disc(c(44, 0.84), x + 0.05 + Math.sin(i * 2.3) * 0.012, y + 0.07 + i * 0.038, 0.013, 0.02);
    pen.blob(c(44, 0.84), [[x - 0.04, 0.02], [x + 0.05, -0.05], [x + 0.14, 0.02]], 0);
    pen.at(x, y - 0.01, 1, (p) => p.form(wear.shoe, (d) => {
      d.moveTo(-0.03, -0.05);
      d.lineTo(0.02, -0.05);
      d.quadraticCurveTo(0.05, -0.01, 0.09, 0.0);
      d.quadraticCurveTo(0.1, 0.03, 0.07, 0.03);
      d.lineTo(-0.03, 0.03);
      d.closePath();
    }), 0.7);
  }
  if (gear === 'net') {
    pen.line(c(30, 0.4), 0.022, [x - 0.04, y + 0.12], [x + 0.1, y - 0.34]);
    pen.form(withAlpha(look.pale, 0.75), (d) => {
      d.moveTo(x + 0.04, y - 0.38);
      d.quadraticCurveTo(x + 0.16, y - 0.62, x + 0.3, y - 0.42);
      d.quadraticCurveTo(x + 0.24, y - 0.34, x + 0.2, y - 0.4);
      d.closePath();
    }, 0.012);
    pen.stroke(c(30, 0.4), 0.02, (d) => d.ellipse(x + 0.12, y - 0.39, 0.09, 0.034, 0.05, 0, TAU));
  }
  if (gear === 'suitcase' || gear === 'leaves') {
    pen.arc(look.ink, 0.016, x, y + 0.04, 0.035, Math.PI, TAU);
    pen.box(wear.trim, x - 0.1, y + 0.04, 0.2, 0.15, 0.02);
    for (const dx of [-0.055, 0.055]) pen.line(deep(look, wear.trim, 0.4), 0.013, [x + dx, y + 0.045], [x + dx, y + 0.185]);
  }
  if (gear === 'balloon') {
    pen.curve(look.ink, 0.008, [[x, y], [x + 0.05, y - 0.25], [x + 0.02, y - 0.46]]);
    pen.ball(c(4, 0.52), x + 0.02, y - 0.55, 0.082, 0.1);
    pen.disc(light(look, c(4, 0.52), 0.6), x - 0.01, y - 0.59, 0.018, 0.026);
  }
  if (gear === 'umbrella' || gear === 'book') pen.at(x + 0.02, y - 0.02, 0.2, (p) => {
    for (const k of [-1, 1]) p.poly(look.pale, [[0, 0.1], [k * 0.5, -0.02], [k * 0.5, -0.5], [0, -0.38]], 0.07);
    p.poly(c(4, 0.48), [[-0.52, -0.02], [0, 0.12], [0.52, -0.02], [0.52, 0.06], [0, 0.2], [-0.52, 0.06]], 0.05);
  });
}
const ACROSS = 1.24;
const DOWN = 1.36;

// scheme-mode: semantic — a meadow toned from the bg, foregrounds for doors and the worlds behind them
export const doorsToElsewhere: PatternGenerator = {
  name: 'doors-to-elsewhere',
  displayName: 'Doors to Elsewhere',
  description:
    'Lone doors stand in a flower meadow and each one opens on another world: sea, planets, winter, jungle, night train, library, dinosaurs or the same door again. Water, stars, leaves and a tentacle spill over the sill, while from behind it is only a door. Surreal portals.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'doorSize');
    const worlds = getParam(options, paramDefs, 'worlds');
    const travellers = getParam(options, paramDefs, 'travellers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.41, 160);
    const scene = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.4 + (scene[1] - 0.5) * 0.3];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const c = (hue: number, level: number) => near(look, hue, level);

    // ── A meadow in quiet stripes, as calm as a sheet of paper
    const green = near(look, 110, night ? 0.24 : 0.72);
    const grass = night ? lerpColor(bg, green, 0.6) : lerpColor(bg, green, single ? 0.4 : 0.55);
    const blade = lerpColor(grass, night ? pale : ink, 0.2);
    const sunny = lerpColor(grass, pale, night ? 0.07 : 0.24);
    pen.flat(grass, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    const cells: { col: number; row: number; x: number; y: number; own: number[]; place: Rand }[] = [];
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const place = placeAt(row, col);
        const own = rolls(place, 34);
        cells.push({ col, row, x: shift + (col + 0.5) * ACROSS + (own[0] - 0.5) * 0.1, y: offY + row * DOWN + (own[1] - 0.5) * 0.14, own, place });
      }
    }
    for (const { x, y, own } of cells) {
      pen.blob(sunny, [[x - 0.62, y + 0.02], [x - 0.3, y - 0.12], [x + 0.2, y - 0.14], [x + 0.58, y - 0.02], [x + 0.4, y + 0.24], [x - 0.1, y + 0.3], [x - 0.5, y + 0.22]], 0);
      for (let i = 0; i < 16; i++) {
        const [gx, gy] = [x + ((own[i + 6] * 3.1 + i * 0.29) % 1 - 0.5) * ACROSS, y + ((own[i + 12] * 5.3 + i * 0.41) % 1 - 0.7) * DOWN];
        for (const s of [-1, 0, 1]) pen.line(blade, 0.009, [gx + s * 0.012, gy], [gx + s * 0.03, gy - 0.045 + Math.abs(s) * 0.012]);
        if (i % 3 === 0) {
          const petal = i % 2 ? pale : [pale, c(48, 0.8), c(340, 0.72)][Math.floor(own[i] * 3)];
          for (let k = 0; k < 5; k++) pen.disc(petal, gx + 0.07 + Math.cos(k * 1.257) * 0.015, gy + Math.sin(k * 1.257) * 0.013, 0.0105);
          pen.disc(c(40, 0.66), gx + 0.07, gy, 0.008);
        }
      }
    }

    const stride = pick([3, 5, 6], scene[2]);
    const doorStride = pick([3, 7], scene[3]);
    for (const { col, row, x, y, own, place } of cells) {
      const size = doorSize * [1, 0.86, 1.08][wrap(col * 2 + row, 3)];
      const kind = DOORS[wrap(col * doorStride + row * 4 + Math.floor(scene[4] * DOORS.length), DOORS.length)];
      const target = PLACES[wrap(col * stride + row * 4 + Math.floor(scene[5] * PLACES.length), PLACES.length)];
      // Every sixth door is seen from its back
      const back = wrap(col + row * 4 + Math.floor(scene[6] * 6), 6) === 0;
      const clear = brights.filter((color) => distinct(grass, [color, grass], 75) === color);
      const pool = clear.length > 0 ? clear : [ink];
      const leaf = distinct(grass, [pick(pool, own[2]), ...pool, ink, pale], 75);
      const stone = lerpColor(c(210, 0.72), pale, 0.35);
      const frame = kind.crown === 'stone' || kind.crown === 'battlements' ? stone : kind.crown === 'rivets' || kind.leaf === 'metal' ? c(210, 0.6) : distinct(leaf, [pick([pale, c(30, 0.4), pick(pool, own[3])], own[4]), pale, ink], 80);
      const paint: DoorPaint = { leaf: kind.leaf === 'metal' ? lerpColor(c(210, 0.68), pale, 0.2) : kind.leaf === 'paper' ? c(28, 0.32) : leaf, frame, accent: distinct(frame, [pick(brights, own[5]), leaf, ink], 80), metal: distinct(leaf, [c(46, 0.74), ink], 80), stone };
      const world: World = { look, much: worlds, own: own.slice(6), c };
      const glow = lerpColor(c(...target.glow), pale, 0.25);
      const half = widthOf(kind.outline) * size;
      const mirror = own[31] < 0.5;
      const side = mirror ? -1 : 1;

      // Shadow on the grass, and light through the door
      pen.facet(withAlpha(ink, night ? 0.34 : 0.2), [x - half - 0.07, y], [x + half + 0.07, y], [x + half + 0.5, y - 0.3], [x - half + 0.42, y - 0.3]);
      if (!back) {
        const ray = ctx.createLinearGradient(0, y, 0, y + 0.42);
        ray.addColorStop(0, withAlpha(glow, 0.95));
        ray.addColorStop(1, withAlpha(glow, 0));
        pen.facet(ray, [x - half, y], [x + half, y], [x + half + 0.24, y + 0.42], [x - half - 0.24, y + 0.42]);
      }
      pen.at(x, y, size, (p) => (back ? drawBackDoor(p, kind, paint) : drawOpenDoor(p, kind, paint, target, world)), 0, mirror);

      // ── People on their way
      const [one, two] = [wearOf(look, place, grass), wearOf(look, place, grass)];
      if (back) {
        if (own[27] < travellers) pen.at(x - half - 0.2, y + 0.13, 0.46, (p) => traveller(p, one, 'suitcase', world, 'wonder'), 0, false);
        continue;
      }
      if (own[27] < travellers) pen.at(x + side * (own[28] - 0.5) * 0.2, y + 0.13 + kind.steps * 0.03, 0.47, (p) => traveller(p, one, target.gear, world, 'step'), 0, own[29] < 0.5);
      if (own[30] < travellers * 0.6) pen.at(x - half - 0.3, y + 0.23, 0.42, (p) => traveller(p, two, target.gear === 'suitcase' ? 'book' : 'suitcase', world, 'walk'), 0, own[32] < 0.5);
    }
    ctx.restore();
  },
};
