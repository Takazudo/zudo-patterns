import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bedSize', label: 'Bed Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plaid', label: 'Plaid', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'patients', label: 'Patients', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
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

/** How far two colours are from each other, 0 to 441 */
function apart(a: string, b: string): number {
  const [[r, g, b1], [r2, g2, b2]] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(r - r2, g - g2, b1 - b2);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  return candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);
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
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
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
  /** Which hair, 0 to 7 */
  style: number;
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
  /** How far the skirt swings, and how wide it opens */
  swing?: number;
  flare?: number;
  /** Turns of the two feet; 0 points where the face looks */
  feet?: readonly [number, number];
}

function drawHead(pen: Pen, { skin, hair, style }: Wear, face: number) {
  const { look, pixel } = pen;
  const long = style === 2 || style === 5;
  if (long) {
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
  if (style === 6) pen.limb(hair, [[-face * 0.06, -0.03], [-face * 0.12, 0.0], [-face * 0.13, 0.09]], [0.03, 0.034, 0.012]);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.07, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.075, 0.032);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 7) {
    // A beard and a bare crown
    pen.form(hair, (c) => {
      c.moveTo(-0.066, 0.0);
      c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0.0);
      c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0.0);
    });
  } else {
    pen.form(hair, (c) => {
      c.moveTo(-0.07, 0.012 + face * 0.014);
      c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
      c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
      c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
    });
  }
  if (pixel < 42) return;
  const fx = face * 0.02;
  for (const side of [-1, 1]) {
    pen.disc(look.ink, fx + side * 0.024, 0.005, 0.0075, 0.0095);
    pen.disc(near(look, 8, 0.6), fx + side * 0.04, 0.026, 0.011, 0.008);
  }
  if (style !== 7) pen.arc(look.ink, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

function drawPerson(pen: Pen, wear: Wear, stance: Stance, extra?: { head?: (pen: Pen) => void; torso?: (pen: Pen) => void }) {
  const { skin, top, low, trim, shoe, skirt } = wear;
  const { hip, neck, legs, arms, face, swing = 0, flare = 0.15, feet = [0, 0] } = stance;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const way = face < 0 ? -1 : 1;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.1, (i ? 1 : -1) * (face ? 0.045 * way : 0.075));
    const [elbow, hand] = arms[i];
    pen.limb(skin, [shoulder, elbow, hand], [0.03, 0.025, 0.017]);
    pen.ball(skin, hand[0], hand[1], 0.023, 0.023, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.55)], [0.037, 0.032, 0.028]);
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
    }), feet[i], way < 0);
  };
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const [a, b] = [at(0.62, -0.064), at(0.62, 0.064)];
    const drop = 0.27;
    const hem = (t: number): Dot => [hip[0] + swing * 0.8 + (t - 0.5) * 2 * flare, hip[1] + drop - Math.abs(swing) * 0.22 * (0.5 + (t - 0.5) * Math.sign(swing || 1)) + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...a);
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...b);
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
    if (pen.pixel > 130) for (const t of [0.22, 0.5, 0.78]) pen.line(deep(pen.look, low, 0.3), 0.007, between(hem(t), hip, 0.2), between(hem(t), hip, 0.72));
  }
  pen.limb(skin, [at(0.05, 0), [neck[0] + face * 0.006, neck[1] - 0.035]], [0.026, 0.024]);
  pen.blob(top, [at(0, -0.035), at(0.07, -0.082), at(0.35, -0.076), at(0.66, -0.058), at(1.02, -0.07), at(1.08, 0), at(1.02, 0.07), at(0.66, 0.058), at(0.35, 0.076), at(0.07, 0.082), at(0, 0.035), at(0.03, 0)]);
  if (!skirt) pen.line(trim, 0.014, at(0.98, -0.066), at(0.98, 0.066));
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  if (extra?.torso) pen.at(neck[0], neck[1], 1, extra.torso, axis);
  pen.at(neck[0] + face * 0.012, neck[1] - 0.092, 1, (head) => {
    drawHead(head, wear, face);
    extra?.head?.(head);
  }, axis * 0.6);
  arm(1);
}


const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];

// ── Blankets: a woven cloth that lies over somebody; a bed is one unit wide ─────────

/** Colour and width of each stripe; warp and weft use the same order */
type Sett = readonly (readonly [string, number])[];

function settOf(look: Look, kind: number, a: string, b: string, c: string, rich: number): Sett {
  const { pale, ink } = look;
  const half: [string, number][] = [
    // Gingham, buffalo check, tartans, window panes, madras
    [[a, 1], [pale, 1]],
    [[a, 1], [distinct(a, [ink, deep(look, a, 0.6)], 60), 1]],
    [[a, 1.3], [ink, 0.24], [b, 0.7], [pale, 0.16], [b, 0.3]],
    [[pale, 1.7], [a, 0.3], [pale, 0.24], [b, 0.22]],
    [[a, 0.8], [c, 0.36], [b, 0.8], [pale, 0.4]],
    [[b, 1.1], [pale, 0.2], [a, 0.9], [ink, 0.2], [a, 0.24]],
    [[distinct(pale, [light(look, a, 0.6), a], 40), 1.2], [a, 0.5], [pale, 0.24], [a, 0.2]],
  ][kind] as [string, number][];
  // Extra lines make the cloth richer
  const lines = Math.round(rich * 3);
  const extra: [string, number][] = [];
  for (const [i, [color, wide]] of half.entries()) {
    const line = distinct(color, [[pale, c, b][(i + kind) % 3], pale, ink], 90);
    if (i < lines && wide > 0.65) extra.push([color, wide * 0.42], [line, 0.13], [color, wide * 0.45]);
    else extra.push([color, wide]);
  }
  return extra.length < 3 ? extra : [...extra, ...extra.slice(1, -1).reverse()];
}

/** A place on the blanket, from its upper left corner (0, 0) to its lower right (1, 1); it rises over the sleeper */
type Fold = (u: number, v: number) => Dot;
const WIDE = 1.1;
const LONG = 0.98;
const foldOf = (body: number, sway: number): Fold => (u, v) => {
  const middle = Math.exp(-(((u - 0.5) / 0.23) ** 2));
  const feet = Math.exp(-(((u - 0.37) / 0.09) ** 2) - ((v - 0.8) / 0.13) ** 2) + Math.exp(-(((u - 0.63) / 0.09) ** 2) - ((v - 0.8) / 0.13) ** 2);
  return [
    (u - 0.5) * WIDE * (1 + 0.035 * Math.sin(v * 3 + sway * 4)) + 0.012 * Math.sin(v * 9 + sway * 6) * (u - 0.5),
    v * LONG - body * (0.1 * middle * (1 - v * 0.45) + 0.05 * feet) + 0.016 * Math.sin(u * 13 + sway * 9) * v,
  ];
};

function drawPlaid(pen: Pen, sett: Sett, fold: Fold, repeat: number, shift: number) {
  const { ctx } = pen;
  const total = sett.reduce((sum, [, wide]) => sum + wide, 0);
  const scale = repeat / total;
  const bands = (long: number) => {
    const list: { color: string; from: number; to: number }[] = [];
    let at = -shift * repeat;
    for (let i = 0; at < long; i++) {
      const [color, wide] = sett[i % sett.length];
      const to = at + wide * scale;
      if (to > 0) list.push({ color, from: Math.max(0, at) / long, to: Math.min(long, to) / long });
      at = to;
    }
    return list;
  };
  const colors = [...new Set(sett.map(([color]) => color))];
  const steps = pen.pixel > 90 ? 18 : 10;
  const edge = (c: Ctx, along: (t: number) => Dot, back = false) => {
    for (let i = 0; i <= steps; i++) c.lineTo(...along(back ? 1 - i / steps : i / steps));
  };
  const warp = bands(WIDE);
  const weft = bands(LONG);
  for (const color of colors) pen.form(color, (c) => {
    for (const { from, to } of warp.filter((band) => band.color === color)) {
      c.moveTo(...fold(from, 0));
      edge(c, (t) => fold(from, t));
      edge(c, (t) => fold(to, t), true);
      c.closePath();
    }
  }, 0);
  // The weft goes over two threads and under two, which gives the slanting lines of a twill
  const thread = 0.021;
  const fine = thread * pen.pixel < 3.2;
  for (const color of colors) {
    const trace = (c: Ctx) => {
      for (const { from, to } of weft.filter((band) => band.color === color)) {
        c.moveTo(...fold(0, from));
        edge(c, (t) => fold(t, from));
        edge(c, (t) => fold(t, to), true);
        c.closePath();
      }
    };
    if (fine) pen.form(withAlpha(color, 0.52), trace, 0);
    else pen.clip(trace, () => {
      ctx.strokeStyle = color;
      ctx.lineWidth = thread * 0.36 * 1.42;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (let x = -LONG; x < WIDE; x += thread) {
        const [u0, u1] = [x / WIDE, (x + LONG) / WIDE];
        for (let i = 0; i <= 12; i++) {
          const [px, py] = fold(mix(u0, u1, i / 12), 1.02 - (i / 12) * 1.04);
          if (i) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
        }
      }
      ctx.stroke();
    });
  }
}

interface Bed {
  frame: string;
  sheet: string;
  lining: string;
  sett: Sett;
  repeat: number;
  shift: number;
  sway: number;
  /** Somebody lies in it */
  body: boolean;
  /** Shape of the headboard */
  board: number;
  bare: boolean;
}

const traceFold = (c: Ctx, fold: Fold, from: number, to: number, steps = 18) => {
  for (let i = 0; i <= steps; i++) c.lineTo(...fold(i / steps, from));
  for (let i = steps; i >= 0; i--) c.lineTo(...fold(i / steps, to));
  c.closePath();
};

/** Frame, mattress and pillow; y = 0 is where the blanket begins */
function drawBedstead(pen: Pen, { frame, sheet, board }: Bed) {
  const { look } = pen;
  pen.form(withAlpha(look.ink, look.night ? 0.36 : 0.16), (c) => c.roundRect(-0.52, -0.5, 1.2, 1.66, 0.08), 0);
  const top = -0.68;
  if (board === 0) {
    // Iron bars with knobs
    pen.stroke(deep(look, frame, 0.5), 0.062, (c) => c.roundRect(-0.52, top, 1.04, 0.6, [0.2, 0.2, 0, 0]));
    pen.stroke(frame, 0.042, (c) => c.roundRect(-0.52, top, 1.04, 0.6, [0.2, 0.2, 0, 0]));
    for (let i = -2; i <= 2; i++) pen.line(frame, 0.026, [i * 0.17, top], [i * 0.17, -0.3]);
    for (const s of [-1, 1]) pen.ball(light(look, frame, 0.4), s * 0.52, top + 0.17, 0.045);
  } else if (board === 1) {
    pen.form(frame, (c) => {
      c.moveTo(-0.55, 0);
      c.lineTo(-0.55, top + 0.18);
      c.bezierCurveTo(-0.4, top + 0.16, -0.32, top - 0.08, 0, top - 0.08);
      c.bezierCurveTo(0.32, top - 0.08, 0.4, top + 0.16, 0.55, top + 0.18);
      c.lineTo(0.55, 0);
      c.closePath();
    });
    // A heart cut out
    pen.form(deep(look, frame, 0.55), (c) => traceHeart(c, 0, top + 0.08, 0.06), 0);
  } else {
    pen.box(frame, -0.55, top + 0.02, 1.1, 0.7, [0.09, 0.09, 0, 0]);
    pen.flat(light(look, frame, 0.3), -0.49, top + 0.07, 0.98, 0.022, 0.01);
    for (const s of [-1, 0, 1]) pen.line(deep(look, frame, 0.35), 0.014, [s * 0.25, top + 0.12], [s * 0.25, -0.3]);
    for (const s of [-1, 1]) pen.ball(light(look, frame, 0.25), s * 0.5, top + 0.0, 0.065);
  }
  pen.box(sheet, -0.5, -0.5, 1.0, 1.52, 0.05);
  // Pillow
  pen.blob(light(look, sheet, 0.6), [[-0.42, -0.5], [0, -0.53], [0.42, -0.5], [0.47, -0.3], [0.43, -0.07], [0, -0.03], [-0.43, -0.07], [-0.47, -0.3]]);
  for (const s of [-1, 1]) pen.curve(withAlpha(look.ink, 0.22), 0.01, [[s * 0.42, -0.46], [s * 0.34, -0.38], [s * 0.31, -0.33]]);
}

function traceHeart(c: Ctx, x: number, y: number, r: number) {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.9, y - r * 1.2, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.2, x + r * 1.5, y - r * 0.1, x, y + r);
}

function drawBlanket(pen: Pen, bed: Bed) {
  const { look, ctx } = pen;
  const fold = foldOf(bed.body ? 1 : 0.12, bed.sway);
  const outline = (c: Ctx) => traceFold(c, fold, 0, 1);
  pen.at(0.03, 0.035, 1, (one) => one.form(withAlpha(look.ink, look.night ? 0.4 : 0.22), outline, 0));
  pen.form(bed.sett[0][0], outline, pen.rim);
  pen.clip(outline, () => {
    drawPlaid(pen, bed.sett, fold, bed.repeat, bed.shift);
    // Light and shade over the sleeper
    const shade = ctx.createLinearGradient(-WIDE / 2, 0, WIDE / 2, 0);
    const strong = bed.body ? 1 : 0.35;
    for (const [at, color, alpha] of [[0, look.ink, 0.26], [0.14, look.ink, 0.04], [0.26, look.ink, 0.14 * strong], [0.36, look.pale, 0.1 * strong], [0.46, look.pale, 0.24 * strong], [0.58, look.pale, 0], [0.72, look.ink, 0.28 * strong], [0.84, look.ink, 0.04], [1, look.ink, 0.3]] as const) shade.addColorStop(at, withAlpha(color, alpha));
    pen.form(shade, outline, 0);
    if (bed.body) for (const u of [0.37, 0.63]) pen.stroke(withAlpha(look.ink, 0.2), 0.03, (c) => {
      for (let i = 0; i <= 10; i++) c.lineTo(...fold(u - 0.09 + (i / 10) * 0.18, 0.92 - Math.sin((i / 10) * Math.PI) * 0.24));
    });
  });
  if (bed.bare) {
    // One corner is turned back
    pen.poly(bed.sheet, [fold(0.7, 1), fold(1, 1), fold(1, 0.7)], 0);
    pen.poly(bed.lining, [fold(0.7, 1), fold(0.74, 0.76), fold(1, 0.7)]);
  }
  // The other side of the blanket, then the sheet
  pen.form(bed.lining, (c) => traceFold(c, fold, -0.02, 0.15));
  pen.stroke(withAlpha(look.pale, 0.7), 0.012, (c) => {
    for (let i = 0; i < 18; i++) {
      c.moveTo(...fold((i + 0.25) / 18, 0.12));
      c.lineTo(...fold((i + 0.75) / 18, 0.12));
    }
  });
  pen.form(light(look, bed.sheet, 0.6), (c) => traceFold(c, fold, -0.075, 0.055));
  // Foot of the bed
  pen.box(bed.frame, -0.56, 0.99, 1.12, 0.12, 0.05);
  pen.flat(light(look, bed.frame, 0.35), -0.51, 1.01, 1.02, 0.02, 0.01);
}

// ── Patients: the head is about one unit wide and lies on (0, 0) ─────────

interface Toy {
  fur: string;
  soft: string;
  accent: string;
  second: string;
  bandage: string;
  skin: string;
  hair: string;
  asleep: boolean;
  roll: number;
}

function eyes(pen: Pen, { asleep }: Toy, dx: number, y: number, r = 0.045) {
  const { ink, pale } = pen.look;
  for (const s of [-1, 1]) {
    if (asleep) pen.arc(ink, 0.024, s * dx, y - 0.01, r, 0.15 * Math.PI, 0.85 * Math.PI);
    else {
      pen.disc(ink, s * dx, y, r, r * 1.12);
      pen.disc(pale, s * dx - r * 0.3, y - r * 0.4, r * 0.3);
    }
  }
}
const smile = (pen: Pen, x: number, y: number, r: number) => pen.arc(pen.look.ink, 0.022, x, y, r, 0.14 * Math.PI, 0.86 * Math.PI);
function snout(pen: Pen, soft: string, y: number, rx = 0.17, ry = 0.125) {
  pen.ball(soft, 0, y, rx, ry, 0, 0.012);
  pen.form(pen.look.ink, (c) => c.ellipse(0, y - ry * 0.42, 0.052, 0.036, 0, 0, TAU), 0);
  pen.line(pen.look.ink, 0.018, [0, y - ry * 0.2], [0, y + ry * 0.12]);
  for (const s of [-1, 1]) pen.arc(pen.look.ink, 0.018, s * 0.035, y + ry * 0.1, 0.035, s > 0 ? 0 : 0.25, s > 0 ? Math.PI - 0.25 : Math.PI);
}
function cheeks(pen: Pen, dx: number, y: number) {
  for (const s of [-1, 1]) pen.disc(near(pen.look, 8, 0.62), s * dx, y, 0.05, 0.035);
}
/** Cross stitches along a line */
function stitches(pen: Pen, color: string, points: readonly Dot[], size = 0.035) {
  for (const [i, [x, y]] of points.entries()) {
    const [px, py] = points[Math.max(0, i - 1)];
    const [nx, ny] = points[Math.min(points.length - 1, i + 1)];
    const turn = Math.atan2(ny - py, nx - px) + Math.PI / 2;
    pen.line(color, 0.016, on(-size, turn + 0.3, x, y), on(size, turn + 0.3, x, y));
  }
}
function plaster(pen: Pen, color: string, x: number, y: number, turn: number, size = 1) {
  pen.at(x, y, size, (one) => {
    one.box(color, -0.12, -0.04, 0.24, 0.08, 0.04, 0.01);
    one.flat(deep(pen.look, color, 0.16), -0.04, -0.035, 0.08, 0.07, 0.01);
  }, turn);
}

const TOYS: readonly ((pen: Pen, toy: Toy) => void)[] = [
  // A bear with a new ear of another cloth
  (pen, toy) => {
    const { fur, soft, accent } = toy;
    pen.ball(fur, -0.33, -0.32, 0.17);
    pen.disc(soft, -0.32, -0.3, 0.095);
    pen.ball(accent, 0.33, -0.32, 0.17);
    for (const [x, y] of [[0.3, -0.4], [0.4, -0.34], [0.28, -0.28], [0.38, -0.23]]) pen.disc(pen.look.pale, x, y, 0.024);
    pen.ball(fur, 0, 0, 0.45, 0.41);
    stitches(pen, pen.look.ink, [[0.16, -0.38], [0.23, -0.34], [0.3, -0.27], [0.35, -0.2]]);
    snout(pen, soft, 0.13);
    eyes(pen, toy, 0.17, -0.05);
    cheeks(pen, 0.29, 0.08);
  },
  // A rabbit with one ear in plaster
  (pen, toy) => {
    const { fur, soft, accent, bandage } = toy;
    pen.limb(fur, [[-0.13, -0.25], [-0.24, -0.6], [-0.22, -0.82]], [0.1, 0.13, 0.07]);
    pen.limb(soft, [[-0.15, -0.35], [-0.24, -0.6], [-0.22, -0.74]], [0.045, 0.065, 0.03], 0);
    pen.limb(bandage, [[0.13, -0.24], [0.25, -0.58], [0.4, -0.74]], [0.125, 0.15, 0.12]);
    for (const [x, y, r] of [[0.2, -0.42, 0.045], [0.3, -0.62, 0.055]]) pen.form(accent, (c) => traceHeart(c, x, y, r), 0);
    pen.ball(fur, 0, 0, 0.4, 0.36);
    pen.ball(soft, 0, 0.12, 0.16, 0.11, 0, 0.012);
    pen.disc(near(pen.look, 8, 0.55), 0, 0.055, 0.045, 0.032);
    smile(pen, 0, 0.09, 0.06);
    pen.box(pen.look.pale, -0.035, 0.155, 0.07, 0.07, 0.015, 0.01);
    eyes(pen, toy, 0.17, -0.05);
    cheeks(pen, 0.27, 0.08);
  },
  // An elephant with a knot in its trunk that is being looked after
  (pen, toy) => {
    const { fur, soft, accent } = toy;
    for (const s of [-1, 1]) {
      pen.ball(fur, s * 0.42, -0.04, 0.26, 0.32, s * 0.2);
      pen.disc(soft, s * 0.43, -0.03, 0.16, 0.22, s * 0.2);
    }
    pen.ball(fur, 0, -0.04, 0.35, 0.37);
    pen.limb(fur, [[0, 0.06], [0.0, 0.3], [0.13, 0.44], [0.3, 0.36]], [0.125, 0.1, 0.085, 0.07]);
    for (let i = 0; i < 3; i++) pen.arc(deep(pen.look, fur, 0.4), 0.014, 0, 0.12 + i * 0.075, 0.085, 0.35, Math.PI - 0.35);
    eyes(pen, toy, 0.17, -0.07);
    cheeks(pen, 0.25, 0.07);
    pen.box(accent, -0.13, -0.33, 0.24, 0.17, 0.02, 0.014);
    stitches(pen, pen.look.ink, [[-0.13, -0.29], [-0.13, -0.21]], 0.03);
    stitches(pen, pen.look.ink, [[0.11, -0.29], [0.11, -0.21]], 0.03);
  },
  // A cat with a button for an eye
  (pen, toy) => {
    const { fur, soft, accent, second } = toy;
    for (const s of [-1, 1]) {
      pen.poly(fur, [[s * 0.1, -0.3], [s * 0.36, -0.58], [s * 0.42, -0.12]]);
      pen.facet(soft, [s * 0.2, -0.3], [s * 0.33, -0.48], [s * 0.35, -0.22]);
    }
    pen.ball(fur, 0, 0, 0.44, 0.38);
    for (const x of [-0.1, 0, 0.1]) pen.limb(second, [[x, -0.37], [x * 0.9, -0.24]], [0.03, 0.01], 0);
    eyes(pen, toy, 0.18, -0.04);
    pen.ball(accent, 0.18, -0.04, 0.1);
    pen.arc(deep(pen.look, accent, 0.4), 0.014, 0.18, -0.04, 0.072, 0, TAU);
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pen.disc(pen.look.ink, 0.18 + x * 0.025, -0.04 + y * 0.025, 0.014);
    pen.disc(near(pen.look, 8, 0.55), 0, 0.075, 0.04, 0.03);
    for (const s of [-1, 1]) {
      pen.arc(pen.look.ink, 0.02, s * 0.05, 0.11, 0.05, 0.2, Math.PI - 0.2);
      for (const k of [-0.03, 0.05]) pen.line(pen.look.ink, 0.012, [s * 0.22, 0.09 + k * 0.4], [s * 0.45, 0.06 + k]);
    }
  },
  // A dog with a bandage around its head
  (pen, toy) => {
    const { fur, second, soft, bandage, accent } = toy;
    pen.ball(fur, 0, 0, 0.41, 0.39);
    pen.disc(second, 0.17, -0.06, 0.14, 0.16);
    pen.form(bandage, (c) => {
      c.moveTo(-0.38, -0.16);
      c.quadraticCurveTo(0, -0.34, 0.39, -0.14);
      c.lineTo(0.33, -0.27);
      c.quadraticCurveTo(0, -0.52, -0.33, -0.25);
      c.closePath();
    });
    pen.curve(deep(pen.look, bandage, 0.25), 0.012, [[-0.35, -0.2], [0, -0.35], [0.36, -0.2]]);
    pen.form(accent, (c) => traceHeart(c, -0.16, -0.28, 0.05), 0);
    for (const s of [-1, 1]) pen.limb(s > 0 ? second : fur, [[s * 0.33, -0.2], [s * 0.48, 0.05], [s * 0.45, 0.28]], [0.07, 0.12, 0.09]);
    snout(pen, soft, 0.13, 0.19, 0.14);
    pen.limb(near(pen.look, 8, 0.6), [[0.05, 0.22], [0.07, 0.31]], [0.045, 0.05], 0.012);
    eyes(pen, toy, 0.16, -0.05);
  },
  // A penguin with a thermometer
  (pen, toy) => {
    const { fur, accent, second } = toy;
    const coat = deep(pen.look, fur, 0.45);
    pen.ball(coat, 0, 0, 0.41, 0.42);
    pen.form(pen.look.pale, (c) => {
      c.moveTo(0, -0.12);
      c.bezierCurveTo(0.12, -0.32, 0.36, -0.2, 0.32, 0.06);
      c.bezierCurveTo(0.28, 0.34, -0.28, 0.34, -0.32, 0.06);
      c.bezierCurveTo(-0.36, -0.2, -0.12, -0.32, 0, -0.12);
    }, 0);
    eyes(pen, toy, 0.15, -0.03);
    cheeks(pen, 0.23, 0.09);
    pen.poly(near(pen.look, 40, 0.65), [[-0.09, 0.06], [0.09, 0.06], [0, 0.19]]);
    pen.limb(light(pen.look, second, 0.8), [[0.05, 0.13], [0.36, 0.28]], [0.032, 0.03]);
    pen.line(accent, 0.022, [0.08, 0.145], [0.24, 0.222]);
    pen.ball(accent, 0.38, 0.29, 0.042);
  },
  // A crocodile, its long snout on the sheet, with a plaster
  (pen, toy) => {
    const { fur, soft, bandage } = toy;
    for (const s of [-1, 1]) pen.ball(fur, s * 0.17, -0.3, 0.13);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, -0.12);
      c.bezierCurveTo(-0.36, -0.36, 0.36, -0.36, 0.34, -0.12);
      c.bezierCurveTo(0.3, 0.1, 0.2, 0.16, 0.24, 0.42);
      c.bezierCurveTo(0.2, 0.56, -0.2, 0.56, -0.24, 0.42);
      c.bezierCurveTo(-0.2, 0.16, -0.3, 0.1, -0.34, -0.12);
    });
    for (const s of [-1, 1]) {
      pen.disc(pen.look.ink, s * 0.08, 0.43, 0.026, 0.018);
      for (let i = 0; i < 3; i++) pen.poly(pen.look.pale, [[s * (0.215 - i * 0.006), 0.16 + i * 0.09], [s * (0.29 - i * 0.006), 0.2 + i * 0.09], [s * (0.21 - i * 0.004), 0.23 + i * 0.09]], 0.012);
      pen.disc(soft, s * 0.17, -0.3, 0.075);
    }
    eyes(pen, toy, 0.17, -0.3, 0.042);
    pen.curve(pen.look.ink, 0.02, [[-0.2, 0.38], [-0.1, 0.48], [0.1, 0.48], [0.2, 0.38]]);
    for (const [x, y] of [[-0.09, -0.08], [0.1, -0.05], [0, 0.02]]) pen.disc(deep(pen.look, fur, 0.3), x, y, 0.035, 0.026);
    plaster(pen, bandage, 0.02, 0.2, 0.5, 1.1);
  },
  // A rag doll with plaits of wool
  (pen, toy) => {
    const { skin, hair, accent } = toy;
    for (const s of [-1, 1]) {
      pen.limb(hair, [[s * 0.32, 0.0], [s * 0.45, 0.2], [s * 0.42, 0.42]], [0.09, 0.08, 0.055]);
      for (let i = 0; i < 3; i++) pen.arc(deep(pen.look, hair, 0.35), 0.014, s * 0.43, 0.1 + i * 0.1, 0.06, 0.3, Math.PI - 0.3);
      pen.ball(accent, s * 0.42, 0.37, 0.05);
    }
    pen.ball(hair, 0, -0.06, 0.42, 0.4);
    pen.ball(skin, 0, 0.04, 0.35, 0.33, 0, 0.012);
    pen.form(hair, (c) => {
      c.moveTo(-0.37, 0.02);
      c.bezierCurveTo(-0.4, -0.46, 0.4, -0.46, 0.37, 0.02);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.31 - i * 0.123, -0.06, 0.245 - i * 0.123, -0.17 + Math.abs(i - 2.5) * 0.035);
      c.closePath();
    });
    eyes(pen, toy, 0.14, 0.04, 0.04);
    pen.facet(accent, [0, 0.07], [0.035, 0.125], [-0.035, 0.125]);
    smile(pen, 0, 0.12, 0.1);
    cheeks(pen, 0.21, 0.13);
  },
  // A tin robot with a key
  (pen, toy) => {
    const { fur, soft, accent, second } = toy;
    pen.line(pen.look.ink, 0.026, [0, -0.36], [0.05, -0.55]);
    pen.ball(accent, 0.05, -0.58, 0.055);
    pen.at(0.44, -0.08, 1, (key) => {
      key.line(pen.look.ink, 0.035, [-0.08, 0], [0.06, 0]);
      key.form(near(pen.look, 46, 0.62), (c) => {
        c.ellipse(0.13, -0.075, 0.08, 0.065, 0.3, 0, TAU);
        c.moveTo(0.21, 0.075);
        c.ellipse(0.13, 0.075, 0.08, 0.065, -0.3, 0, TAU);
      });
    });
    pen.box(fur, -0.38, -0.36, 0.76, 0.68, 0.08);
    pen.flat(light(pen.look, fur, 0.35), -0.32, -0.32, 0.64, 0.05, 0.02);
    for (const s of [-1, 1]) {
      pen.box(second, s * 0.42 - 0.045, -0.1, 0.09, 0.2, 0.02);
      pen.ball(soft, s * 0.17, -0.07, 0.115);
      pen.disc(pen.look.ink, s * 0.37 - s * 0.05, 0.27, 0.018);
    }
    eyes(pen, toy, 0.17, -0.07, 0.05);
    pen.box(soft, -0.18, 0.11, 0.36, 0.12, 0.05, 0.014);
    for (let i = -2; i <= 2; i++) pen.line(pen.look.ink, 0.014, [i * 0.065, 0.12], [i * 0.065, 0.22]);
  },
  // An owl with tinted glasses
  (pen, toy) => {
    const { fur, soft, accent, second } = toy;
    for (const s of [-1, 1]) pen.poly(fur, [[s * 0.12, -0.3], [s * 0.36, -0.55], [s * 0.4, -0.12]]);
    pen.ball(fur, 0, 0.02, 0.42, 0.42);
    for (let i = 0; i < 3; i++) for (let j = 0; j <= i + 1; j++) pen.arc(deep(pen.look, fur, 0.35), 0.016, (j - (i + 1) / 2) * 0.13, 0.27 - i * 0.055 + 0.03, 0.05, 0.2, Math.PI - 0.2);
    for (const s of [-1, 1]) {
      pen.ball(soft, s * 0.17, -0.05, 0.175);
      pen.disc(light(pen.look, second, 0.45), s * 0.17, -0.05, 0.12);
      pen.arc(accent, 0.035, s * 0.17, -0.05, 0.13, 0, TAU);
    }
    eyes(pen, toy, 0.16, -0.05, 0.05);
    pen.poly(near(pen.look, 40, 0.62), [[-0.055, 0.05], [0.055, 0.05], [0, 0.17]]);
  },
  // A frog with a wide smile
  (pen, toy) => {
    const { fur, soft, bandage } = toy;
    for (const s of [-1, 1]) {
      pen.ball(fur, s * 0.22, -0.3, 0.15);
      pen.disc(light(pen.look, soft, 0.6), s * 0.22, -0.31, 0.1);
    }
    pen.ball(fur, 0, 0.02, 0.46, 0.35);
    eyes(pen, toy, 0.22, -0.31, 0.05);
    pen.curve(pen.look.ink, 0.026, [[-0.31, 0.04], [-0.16, 0.16], [0.16, 0.16], [0.31, 0.04]]);
    for (const s of [-1, 1]) pen.disc(pen.look.ink, s * 0.05, -0.05, 0.016);
    cheeks(pen, 0.33, 0.12);
    plaster(pen, bandage, 0.12, -0.17, -0.35);
  },
  // A dinosaur with plates and patches
  (pen, toy) => {
    const { fur, soft, accent, second } = toy;
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i - 2) * 0.5;
      const [x, y] = on(0.36, a);
      pen.poly(accent, [on(0.13, a + Math.PI / 2, x, y), on(0.2, a, x, y), on(0.13, a - Math.PI / 2, x, y)]);
    }
    pen.ball(fur, 0, -0.03, 0.38, 0.38);
    pen.ball(fur, 0, 0.16, 0.33, 0.2);
    pen.disc(fur, 0, 0.08, 0.31, 0.16);
    for (const s of [-1, 1]) pen.disc(pen.look.ink, s * 0.07, 0.1, 0.02, 0.014);
    pen.curve(pen.look.ink, 0.022, [[-0.24, 0.2], [0, 0.27], [0.24, 0.2]]);
    eyes(pen, toy, 0.18, -0.08);
    pen.box(second, 0.06, -0.33, 0.2, 0.15, 0.02, 0.014);
    stitches(pen, pen.look.pale, [[0.08, -0.34], [0.16, -0.34], [0.24, -0.34]], 0.028);
    stitches(pen, pen.look.pale, [[0.08, -0.18], [0.16, -0.18], [0.24, -0.18]], 0.028);
    pen.disc(soft, -0.22, -0.24, 0.045);
    pen.disc(soft, -0.12, -0.3, 0.028);
  },
  // A hedgehog that has lost no spine
  (pen, toy) => {
    const { fur, soft } = toy;
    const spikes = deep(pen.look, fur, 0.4);
    pen.poly(spikes, Array.from({ length: 30 }, (_, i) => on(i % 2 ? 0.5 : 0.37, (i / 30) * TAU + 0.1, 0, -0.04)));
    pen.poly(light(pen.look, spikes, 0.2), Array.from({ length: 26 }, (_, i) => on(i % 2 ? 0.41 : 0.31, (i / 26) * TAU, 0, -0.05)), 0);
    pen.form(soft, (c) => {
      c.moveTo(0, -0.12);
      c.bezierCurveTo(0.14, -0.3, 0.36, -0.14, 0.31, 0.1);
      c.bezierCurveTo(0.26, 0.36, -0.26, 0.36, -0.31, 0.1);
      c.bezierCurveTo(-0.36, -0.14, -0.14, -0.3, 0, -0.12);
    });
    eyes(pen, toy, 0.15, 0.02);
    pen.disc(pen.look.ink, 0, 0.12, 0.055, 0.045);
    smile(pen, 0, 0.16, 0.07);
    cheeks(pen, 0.21, 0.13);
  },
  // A unicorn whose horn holds again
  (pen, toy) => {
    const { fur, soft, accent, second, bandage } = toy;
    pen.poly(near(pen.look, 46, 0.72), [[-0.07, -0.32], [0.07, -0.32], [0.02, -0.72]]);
    for (let i = 0; i < 3; i++) pen.line(deep(pen.look, near(pen.look, 46, 0.72), 0.35), 0.016, [-0.045 + i * 0.012, -0.4 - i * 0.09], [0.055 - i * 0.012, -0.44 - i * 0.09]);
    for (const s of [-1, 1]) pen.poly(fur, [[s * 0.12, -0.3], [s * 0.3, -0.5], [s * 0.32, -0.18]]);
    pen.limb(accent, [[0.3, -0.24], [0.42, 0.02], [0.36, 0.26], [0.46, 0.4]], [0.1, 0.12, 0.1, 0.04]);
    pen.limb(second, [[0.26, -0.28], [0.35, -0.02], [0.3, 0.2]], [0.06, 0.07, 0.03], 0.012);
    pen.blob(fur, [[-0.31, -0.16], [0, -0.38], [0.31, -0.16], [0.27, 0.1], [0.2, 0.34], [0, 0.4], [-0.2, 0.34], [-0.27, 0.1]]);
    pen.ball(soft, 0, 0.24, 0.2, 0.14, 0, 0.012);
    for (const s of [-1, 1]) pen.disc(pen.look.ink, s * 0.07, 0.2, 0.018, 0.024);
    smile(pen, 0, 0.23, 0.07);
    eyes(pen, toy, 0.18, -0.03);
    pen.limb(accent, [[0.08, -0.36], [-0.06, -0.28], [-0.12, -0.12]], [0.05, 0.075, 0.02]);
    plaster(pen, bandage, 0.0, -0.34, 0.1, 0.85);
  },
  // An octopus who needs eight small bandages
  (pen, toy) => {
    const { fur, soft } = toy;
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0.3);
      c.bezierCurveTo(-0.34, 0.1, -0.5, 0.02, -0.4, -0.24);
      c.bezierCurveTo(-0.28, -0.56, 0.28, -0.56, 0.4, -0.24);
      c.bezierCurveTo(0.5, 0.02, 0.34, 0.1, 0.3, 0.3);
      c.closePath();
    });
    for (const [x, y, r] of [[-0.2, -0.3, 0.05], [0.1, -0.36, 0.035], [0.24, -0.24, 0.045]]) pen.disc(soft, x, y, r);
    eyes(pen, toy, 0.16, -0.02, 0.055);
    smile(pen, 0, 0.06, 0.08);
    cheeks(pen, 0.27, 0.09);
  },
  // A lion, freshly combed
  (pen, toy) => {
    const { fur, soft, accent } = toy;
    pen.blob(accent, Array.from({ length: 24 }, (_, i) => on(i % 2 ? 0.55 : 0.43, (i / 24) * TAU)));
    for (const s of [-1, 1]) pen.ball(fur, s * 0.26, -0.28, 0.1);
    pen.ball(fur, 0, 0.01, 0.34, 0.33);
    snout(pen, soft, 0.11, 0.17, 0.12);
    eyes(pen, toy, 0.14, -0.05);
    for (const s of [-1, 1]) for (const y of [0.1, 0.14]) pen.disc(deep(pen.look, fur, 0.4), s * (0.09 + (y - 0.1)), y, 0.01);
  },
];
const OCTOPUS = 14;
const DOLL = 7;
/** An elephant's trunk, a crocodile's snout and plaits lie on top of the sheet */
const OVER = [2, 6, DOLL];

/** What the patients hold on their blanket, about one unit wide */
const GIFTS: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  (pen, a, b) => {
    // A mug of cocoa
    pen.stroke(deep(pen.look, a, 0.6), 0.13, (c) => c.arc(0.3, 0.02, 0.15, -1.3, 1.3));
    pen.stroke(a, 0.08, (c) => c.arc(0.3, 0.02, 0.15, -1.3, 1.3));
    pen.box(a, -0.3, -0.25, 0.6, 0.55, [0.04, 0.04, 0.14, 0.14]);
    pen.ball(near(pen.look, 24, 0.3), 0, -0.25, 0.3, 0.08);
    pen.form(b, (c) => traceHeart(c, 0, 0.03, 0.12), 0);
    for (const x of [-0.1, 0.12]) pen.curve(pen.look.pale, 0.035, [[x, -0.42], [x + 0.07, -0.54], [x - 0.02, -0.66], [x + 0.06, -0.78]]);
  },
  (pen, a, b) => {
    // A picture book
    for (const s of [-1, 1]) {
      pen.form(pen.look.pale, (c) => {
        c.moveTo(0, -0.24);
        c.quadraticCurveTo(s * 0.26, -0.38, s * 0.54, -0.26);
        c.lineTo(s * 0.54, 0.22);
        c.quadraticCurveTo(s * 0.26, 0.1, 0, 0.24);
      });
    }
    pen.disc(a, -0.28, -0.06, 0.11);
    pen.facet(b, [0.14, 0.08], [0.28, -0.2], [0.43, 0.06]);
  },
  (pen, a, b) => {
    // A small bear of its own
    for (const s of [-1, 1]) {
      pen.ball(a, s * 0.17, -0.42, 0.1);
      pen.limb(a, [[s * 0.18, 0.0], [s * 0.36, 0.08]], [0.1, 0.09]);
      pen.limb(a, [[s * 0.13, 0.24], [s * 0.2, 0.42]], [0.11, 0.1]);
    }
    pen.ball(a, 0, 0.12, 0.24, 0.26);
    pen.ball(a, 0, -0.24, 0.24, 0.22);
    pen.disc(light(pen.look, a, 0.55), 0, -0.17, 0.1, 0.075);
    for (const s of [-1, 1]) pen.disc(pen.look.ink, s * 0.09, -0.27, 0.028);
    pen.disc(pen.look.ink, 0, -0.2, 0.03, 0.022);
    pen.poly(b, [[0, -0.02], [-0.16, -0.09], [-0.16, 0.06], [0, -0.02], [0.16, -0.09], [0.16, 0.06]], 0.03);
  },
  (pen, a, b) => {
    // A hot-water bottle with a knitted cover
    pen.box(b, -0.09, -0.52, 0.18, 0.2, 0.04);
    pen.box(a, -0.32, -0.36, 0.64, 0.72, 0.14);
    pen.form(pen.look.pale, (c) => traceHeart(c, 0, 0.02, 0.14), 0);
    for (const y of [-0.24, 0.26]) pen.line(light(pen.look, a, 0.5), 0.03, [-0.25, y], [0.25, y]);
  },
  (pen, a, b) => {
    // Balloon strings end in its paw
    pen.curve(pen.look.pale, 0.03, [[0, 0.1], [0.1, -0.3], [0.02, -0.62]]);
    pen.ball(a, 0.0, -0.98, 0.32, 0.38);
    pen.facet(a, [-0.06, -0.58], [0.06, -0.58], [0, -0.66]);
    pen.disc(light(pen.look, a, 0.6), -0.1, -1.1, 0.07, 0.1, 0.4);
    pen.disc(b, 0, 0.1, 0.03);
  },
];

// ── Helpers in the aisle, one unit tall, their feet at y = 0; the next patient's head lies near (0.55, -0.68) ─────────

interface Care {
  pen: Pen;
  who: Wear;
  a: string;
  b: string;
  toy: string;
  roll: number;
}

const legsAt = (x = 0): Stance['legs'] => [[[x - 0.035, -0.26], [x - 0.045, -0.036]], [[x + 0.045, -0.26], [x + 0.05, -0.036]]];

/** Nurses wear an apron and a cap with a button on it */
function drawNurse({ pen, who, a }: Care, stance: Stance, glasses = false) {
  const { look } = pen;
  const white = distinct(who.top, [look.pale, look.ink], 60);
  drawPerson(pen, who, stance, {
    torso: (one) => {
      one.blob(white, [[-0.045, 0.05], [0.045, 0.05], [0.055, 0.2], [0.09, 0.34], [0.115, 0.52], [0, 0.55], [-0.115, 0.52], [-0.09, 0.34], [-0.055, 0.2]]);
      one.line(deep(look, white, 0.25), 0.012, [-0.06, 0.24], [0.06, 0.24]);
      one.form(a, (c) => traceHeart(c, 0, 0.13, 0.026), 0);
      one.box(white, -0.045, 0.32, 0.09, 0.08, [0, 0, 0.03, 0.03], 0.01);
    },
    head: (one) => {
      if (glasses) for (const s of [-1, 1]) {
        one.ball(light(look, a, 0.4), stance.face * 0.02 + s * 0.026, 0.006, 0.022, 0.022, 0, 0.012);
      }
      one.form(white, (c) => {
        c.moveTo(-0.055, -0.052);
        c.quadraticCurveTo(-0.085, -0.115, -0.04, -0.118);
        c.quadraticCurveTo(0, -0.135, 0.04, -0.118);
        c.quadraticCurveTo(0.085, -0.115, 0.055, -0.052);
        c.quadraticCurveTo(0, -0.075, -0.055, -0.052);
      });
      one.disc(a, 0, -0.092, 0.014);
    },
  });
}

function fingers(pen: Pen, skin: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (one) => {
    for (let i = 0; i < 4; i++) one.limb(skin, [[0, (i - 1.5) * 0.011], [0.034, (i - 1.5) * 0.014]], [0.0068, 0.006], 0.004);
    one.ball(skin, -0.004, 0, 0.02, 0.022, 0, 0.004);
    one.limb(skin, [[0.0, -0.016], [0.02, -0.035]], [0.0075, 0.0065], 0.004);
  }, turn);
}

const CARE: readonly ((care: Care) => void)[] = [
  // Sews with a long red thread
  (care) => {
    const { pen, who, a } = care;
    drawNurse(care, { hip: [-0.02, -0.48], neck: [0.02, -0.79], legs: legsAt(-0.02), arms: [[[0.1, -0.64], [0.2, -0.7]], [[0.14, -0.72], [0.26, -0.85]]], face: 1 }, true);
    pen.curve(a, 0.012, [[0.29, -0.87], [0.4, -0.93], [0.46, -0.82], [0.4, -0.76]]);
    pen.line(pen.look.pale, 0.014, [0.24, -0.845], [0.33, -0.885]);
    fingers(pen, who.skin, 0.26, -0.85, -0.4);
    pen.box(near(pen.look, 34, 0.55), 0.17, -0.76, 0.06, 0.075, 0.01);
    pen.box(a, 0.178, -0.745, 0.044, 0.045, 0.005, 0.004);
    fingers(pen, who.skin, 0.19, -0.69, -0.2);
  },
  // Brings fresh stuffing in both arms
  (care) => {
    const { pen, who, b } = care;
    const wool = distinct(b, [pen.look.pale, light(pen.look, b, 0.7)], 40);
    pen.blob(b, [[-0.2, -0.3], [-0.06, -0.34], [0.1, -0.3], [0.14, -0.1], [0.1, 0.03], [-0.16, 0.03], [-0.22, -0.1]]);
    drawNurse(care, { hip: [0, -0.48], neck: [0.02, -0.79], legs: legsAt(-0.06), arms: [[[-0.1, -0.64], [0.02, -0.58]], [[0.13, -0.66], [0.17, -0.6]]], face: 1 });
    for (const [x, y, r] of [[0.02, -0.66, 0.07], [0.13, -0.7, 0.085], [0.22, -0.65, 0.065], [0.1, -0.61, 0.075], [0.34, -0.72, 0.035]]) pen.ball(wool, x, y, r);
    for (const [x, y, r] of [[0.04, -0.66, 0.035], [0.13, -0.71, 0.045], [0.2, -0.65, 0.03]]) pen.arc(deep(pen.look, wool, 0.3), 0.008, x, y, r, 1, 4.4);
    for (const [x, y] of [[-0.12, -0.33], [0.0, -0.35], [-0.04, -0.3]]) pen.ball(wool, x, y, 0.055);
    fingers(pen, who.skin, 0.03, -0.575, -0.3);
    fingers(pen, who.skin, 0.2, -0.585, -0.9);
  },
  // Paints hearts on a plaster
  (care) => {
    const { pen, who, a, b } = care;
    drawNurse(care, { hip: [-0.02, -0.48], neck: [0.0, -0.79], legs: legsAt(-0.02), arms: [[[-0.13, -0.64], [-0.1, -0.53]], [[0.14, -0.7], [0.27, -0.76]]], face: 1 });
    pen.line(near(pen.look, 34, 0.5), 0.016, [0.22, -0.72], [0.37, -0.82]);
    pen.limb(a, [[0.36, -0.815], [0.41, -0.85]], [0.014, 0.004], 0.006);
    fingers(pen, who.skin, 0.27, -0.757, -0.6);
    pen.ball(near(pen.look, 34, 0.7), -0.13, -0.51, 0.1, 0.066, -0.2);
    for (const [i, color] of [a, b, pen.look.ink].entries()) pen.disc(color, -0.185 + i * 0.05, -0.51 - i * 0.012, 0.018);
    fingers(pen, who.skin, -0.09, -0.49, 2.6);
  },
  // Listens to a stuffed heart
  (care) => {
    const { pen, who, a } = care;
    drawNurse(care, { hip: [-0.03, -0.48], neck: [0.03, -0.78], legs: legsAt(-0.03), arms: [[[-0.1, -0.64], [-0.07, -0.51]], [[0.15, -0.64], [0.28, -0.54]]], face: 1 }, true);
    pen.curve(pen.look.ink, 0.014, [[0.0, -0.84], [0.02, -0.7], [0.12, -0.56], [0.22, -0.5], [0.33, -0.52]]);
    pen.curve(pen.look.ink, 0.014, [[0.09, -0.84], [0.07, -0.74], [0.03, -0.68]]);
    pen.ball(a, 0.35, -0.52, 0.03);
    fingers(pen, who.skin, 0.28, -0.53, 0.1);
  },
  // Reads a story aloud
  (care) => {
    const { pen, who, a, b } = care;
    drawNurse(care, { hip: [0, -0.48], neck: [0, -0.79], legs: legsAt(), arms: [[[-0.13, -0.65], [-0.09, -0.6]], [[0.13, -0.65], [0.09, -0.6]]], face: 0 });
    pen.poly(a, [[-0.13, -0.71], [0, -0.68], [0.13, -0.71], [0.13, -0.55], [0, -0.52], [-0.13, -0.55]]);
    pen.line(deep(pen.look, a, 0.4), 0.012, [0, -0.68], [0, -0.52]);
    pen.disc(b, 0.065, -0.625, 0.032);
    pen.facet(pen.look.pale, [-0.1, -0.58], [-0.065, -0.66], [-0.03, -0.575]);
    for (const s of [-1, 1]) fingers(pen, who.skin, s * 0.13, -0.6, s > 0 ? Math.PI + 0.2 : -0.2);
    // The story rises as a small cloud with a ship
    const air = pen.look.pale;
    for (const [x, y, r] of [[0.12, -0.99, 0.018], [0.16, -1.05, 0.026]]) pen.ball(air, x, y, r);
    pen.blob(air, [[0.08, -1.17], [0.14, -1.27], [0.26, -1.29], [0.36, -1.22], [0.36, -1.12], [0.24, -1.08], [0.12, -1.09]]);
    pen.poly(b, [[0.15, -1.15], [0.31, -1.15], [0.27, -1.105], [0.18, -1.105]], 0.008);
    pen.poly(a, [[0.22, -1.25], [0.22, -1.165], [0.29, -1.165]], 0.008);
  },
  // Combs and dries
  (care) => {
    const { pen, who, a, b } = care;
    drawNurse(care, { hip: [-0.02, -0.48], neck: [0.0, -0.79], legs: legsAt(-0.02), arms: [[[-0.14, -0.68], [-0.2, -0.8]], [[0.13, -0.72], [0.25, -0.8]]], face: 1 });
    pen.at(0.3, -0.8, 1, (comb) => {
      comb.box(a, -0.08, -0.018, 0.17, 0.03, 0.01);
      for (let i = 0; i < 8; i++) comb.line(a, 0.01, [-0.068 + i * 0.02, 0.012], [-0.068 + i * 0.02, 0.05]);
    }, -0.5);
    fingers(pen, who.skin, 0.25, -0.79, -0.4);
    // A hand mirror
    pen.line(b, 0.024, [-0.21, -0.78], [-0.24, -0.89]);
    pen.ball(b, -0.255, -0.95, 0.07, 0.08);
    pen.disc(light(pen.look, near(pen.look, 200, 0.7), 0.4), -0.255, -0.95, 0.052, 0.062);
    fingers(pen, who.skin, -0.21, -0.79, -1.8);
  },
  // Tea with honey for everybody
  (care) => {
    const { pen, who, a, b } = care;
    drawNurse(care, { hip: [0, -0.48], neck: [0, -0.79], legs: legsAt(), arms: [[[-0.14, -0.66], [-0.15, -0.55]], [[0.14, -0.66], [0.15, -0.55]]], face: 0 });
    pen.box(near(pen.look, 34, 0.55), -0.22, -0.555, 0.44, 0.03, 0.012);
    pen.stroke(a, 0.018, (c) => c.arc(-0.03, -0.625, 0.045, -1.4, 1.4));
    pen.limb(a, [[-0.14, -0.62], [-0.19, -0.67]], [0.014, 0.01], 0.008);
    pen.ball(a, -0.09, -0.615, 0.062, 0.055);
    pen.ball(a, -0.09, -0.678, 0.014);
    pen.box(near(pen.look, 44, 0.62), 0.05, -0.64, 0.07, 0.08, 0.018);
    pen.box(b, 0.042, -0.66, 0.086, 0.025, 0.008);
    pen.box(pen.look.pale, 0.145, -0.605, 0.05, 0.045, [0, 0, 0.02, 0.02]);
    for (const s of [-1, 1]) fingers(pen, who.skin, s * 0.16, -0.535, -Math.PI / 2);
  },
  // Looks for the right button
  (care) => {
    const { pen, who, a, b } = care;
    drawNurse(care, { hip: [0, -0.48], neck: [0.0, -0.79], legs: legsAt(), arms: [[[-0.13, -0.65], [-0.08, -0.56]], [[0.14, -0.7], [0.25, -0.79]]], face: 1 }, true);
    pen.ball(a, 0.3, -0.84, 0.055);
    pen.arc(deep(pen.look, a, 0.4), 0.009, 0.3, -0.84, 0.04, 0, TAU);
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pen.disc(pen.look.ink, 0.3 + x * 0.014, -0.84 + y * 0.014, 0.0085);
    fingers(pen, who.skin, 0.25, -0.79, -0.8);
    pen.box(b, -0.18, -0.58, 0.2, 0.09, 0.015);
    for (const [i, color] of [a, pen.look.pale, near(pen.look, 50, 0.65), who.top, a].entries()) pen.ball(color, -0.16 + i * 0.04, -0.585 - (i % 2) * 0.014, 0.023, 0.023, 0, 0.006);
    fingers(pen, who.skin, -0.07, -0.5, -1.4);
  },
  // Measures for a new pair of trousers
  (care) => {
    const { pen, who, a } = care;
    drawNurse(care, { hip: [0, -0.48], neck: [0.0, -0.79], legs: legsAt(), arms: [[[-0.14, -0.68], [-0.23, -0.77]], [[0.14, -0.68], [0.24, -0.6]]], face: 1 });
    const tape = near(pen.look, 50, 0.7);
    const line: Dot[] = [[-0.25, -0.79], [-0.1, -0.6], [0.1, -0.55], [0.26, -0.61], [0.33, -0.48], [0.27, -0.36]];
    pen.curve(deep(pen.look, tape, 0.6), 0.034, line);
    pen.curve(tape, 0.024, line);
    pen.curve(a, 0.012, line.slice(3));
    for (const [x, y, turn] of [[-0.24, -0.785, -2.4], [0.25, -0.61, 0.2]]) fingers(pen, who.skin, x, y, turn);
  },
];

/** What stands in the aisle when nobody works there; one unit is as tall as a helper */
const CORNERS: readonly ((care: Care) => void)[] = [
  // A small doll visits with flowers
  (care) => {
    const { pen, who, a, b, roll } = care;
    pen.at(0, 0, 0.66, (doll) => drawPerson(doll, { ...who, skirt: true, style: roll < 0.5 ? 6 : 4 }, { hip: [0, -0.42], neck: [0, -0.72], legs: [[[-0.05, -0.22], [-0.055, -0.036]], [[0.05, -0.22], [0.055, -0.036]]], arms: [[[-0.12, -0.58], [-0.04, -0.52]], [[0.12, -0.58], [0.05, -0.52]]], face: 0 }), 0, false, pen.rim * 1.3);
    const green = near(pen.look, 130, 0.38);
    for (let i = 0; i < 5; i++) {
      const [x, y] = on(0.145, -Math.PI / 2 + (i - 2) * 0.62, 0.0, -0.27);
      pen.line(green, 0.014, [0, -0.27], [x, y]);
      for (let k = 0; k < 5; k++) pen.disc(i % 2 ? a : b, ...on(0.026, k * 1.257 + i, x, y), 0.023);
      pen.disc(near(pen.look, 48, 0.75), x, y, 0.017);
    }
    pen.poly(pen.look.pale, [[-0.085, -0.34], [0.085, -0.34], [0.0, -0.18]]);
  },
  // A bedside table with a vase and a lamp
  (care) => {
    const { pen, a, b, toy } = care;
    const wood = near(pen.look, 30, 0.48);
    for (const x of [-0.13, 0.11]) pen.box(wood, x, -0.2, 0.03, 0.2, 0.005);
    pen.box(wood, -0.16, -0.44, 0.32, 0.26, 0.015);
    pen.box(light(pen.look, wood, 0.25), -0.18, -0.465, 0.36, 0.035, 0.012);
    pen.box(light(pen.look, wood, 0.16), -0.12, -0.39, 0.24, 0.085, 0.01, 0.008);
    pen.ball(pen.look.pale, 0, -0.348, 0.014);
    pen.box(light(pen.look, wood, 0.16), -0.12, -0.285, 0.24, 0.075, 0.01, 0.008);
    pen.ball(pen.look.pale, 0, -0.247, 0.014);
    for (let i = 0; i < 3; i++) {
      const [x, y] = [-0.12 + i * 0.05, -0.71 - (i % 2) * 0.06];
      pen.curve(near(pen.look, 130, 0.38), 0.014, [[-0.07, -0.56], [x, y]]);
      for (let k = 0; k < 6; k++) pen.disc(i === 1 ? a : b, ...on(0.032, k * 1.047, x, y), 0.022);
      pen.disc(near(pen.look, 48, 0.75), x, y, 0.018);
    }
    pen.blob(toy, [[-0.1, -0.57], [-0.04, -0.57], [-0.03, -0.53], [-0.02, -0.48], [-0.07, -0.465], [-0.12, -0.48], [-0.11, -0.53]]);
    pen.line(pen.look.ink, 0.014, [0.09, -0.47], [0.09, -0.6]);
    pen.ball(pen.look.ink, 0.09, -0.472, 0.045, 0.012);
    pen.poly(near(pen.look, 48, 0.78), [[0.05, -0.7], [0.13, -0.7], [0.165, -0.59], [0.015, -0.59]]);
  },
];

/** Small things on the floor at the foot of the beds, about one unit wide */
const TRIFLES: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  (pen, a, b) => {
    // Slippers
    for (const s of [-1, 1]) {
      pen.ball(a, s * 0.22, 0, 0.17, 0.32, s * 0.12);
      pen.disc(deep(pen.look, a, 0.4), s * 0.2, 0.12, 0.1, 0.15, s * 0.12);
      pen.ball(b, s * 0.24, -0.16, 0.08);
    }
  },
  (pen, a, b) => {
    // Building bricks
    for (const [x, y, color] of [[-0.24, 0.12, a], [0.2, 0.14, b], [-0.02, -0.24, pen.look.pale]] as const) pen.box(color, x - 0.18, y - 0.18, 0.36, 0.36, 0.04);
    pen.disc(b, -0.24, 0.12, 0.08);
    pen.facet(a, [0.2, 0.05], [0.29, 0.22], [0.11, 0.22]);
    pen.form(a, (c) => traceHeart(c, -0.02, -0.24, 0.09), 0);
  },
  (pen, a, b) => {
    // A pull-along duck
    pen.curve(pen.look.pale, 0.03, [[-0.36, 0.1], [-0.6, 0.2], [-0.74, 0.08]]);
    pen.box(b, -0.36, 0.14, 0.72, 0.1, 0.03);
    for (const s of [-1, 1]) pen.ball(pen.look.ink, s * 0.24, 0.28, 0.09);
    pen.blob(a, [[-0.3, -0.1], [-0.1, -0.12], [0.1, -0.02], [0.4, -0.16], [0.32, 0.12], [-0.02, 0.18], [-0.26, 0.1]]);
    pen.ball(a, -0.2, -0.24, 0.16);
    pen.poly(near(pen.look, 28, 0.6), [[-0.34, -0.28], [-0.5, -0.2], [-0.33, -0.17]]);
    pen.disc(pen.look.ink, -0.24, -0.28, 0.028);
  },
  (pen, a, b) => {
    // A ball
    pen.ball(a, 0, 0, 0.32);
    pen.clip((c) => c.arc(0, 0, 0.32, 0, TAU), () => {
      pen.disc(b, 0, -0.3, 0.36, 0.2);
      pen.disc(pen.look.pale, 0, 0.32, 0.36, 0.2);
    });
  },
  (pen, a, b) => {
    // Rolls of bandage and a pot of glue
    pen.ball(pen.look.pale, -0.26, 0.08, 0.2);
    pen.arc(deep(pen.look, pen.look.pale, 0.3), 0.025, -0.26, 0.08, 0.12, 0, 5);
    pen.limb(pen.look.pale, [[-0.12, 0.22], [0.14, 0.28], [0.3, 0.22]], [0.045, 0.045, 0.045]);
    pen.box(a, 0.1, -0.24, 0.3, 0.36, 0.05);
    pen.box(b, 0.14, -0.34, 0.22, 0.12, 0.03);
  },
];

// scheme-mode: semantic — bg tints walls and floor, foregrounds for blankets, toys and uniforms
export const teddyHospitalWards: PatternGenerator = {
  name: 'teddy-hospital-wards',
  displayName: 'Teddy Hospital Wards',
  description:
    'A cosy hospital for soft toys: rows of beds with woven plaid and gingham blankets, a bear with a new ear, a rabbit in plaster, an elephant, a penguin, a tin robot and an octopus, while nurses sew, stuff, comb, read stories and bring tea with honey.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const bedSize = getParam(options, paramDefs, 'bedSize');
    const plaid = getParam(options, paramDefs, 'plaid');
    const patients = getParam(options, paramDefs, 'patients');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstToy, firstCloth, firstWall, firstCare] = rolls(forkRand(rand), 6);
    const bedAt = forkPlaces(rand);
    const aisleAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights;
    const bed = 0.31 * bedSize;
    const across = bed * 1.6;
    const down = bed * 2.12;
    const offY = (slideY - 0.5) * down * 0.5 - down * 0.5;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) {
      const top = offY + row * down;
      if (top > halfY || top + down * 1.1 < -halfY) continue;
      const hue = colors[wrap(row + Math.floor(firstWall * 7), colors.length)];
      const wall = look.single ? lerpColor(bg, look.night ? pale : ink, look.night ? 0.16 : 0.2) : look.night ? toned(look, lerpColor(bg, hue, 0.4), 0.22) : lerpColor(bg, hue, 0.4);
      const boards = look.night ? lerpColor(bg, wall, 0.5) : lerpColor(bg, look.single ? ink : hue, 0.12);
      const check = look.night ? lerpColor(boards, pale, 0.07) : lerpColor(bg, look.single ? ink : hue, 0.2);
      const shift = (slideX - 0.5) * across + wrap(row, 2) * across * 0.5;
      const ground = top + down * 0.235;

      // Wall with windows and checked curtains
      pen.flat(wall, -halfX, top - 0.002, halfX * 2, down * 0.24);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const curtain = colors[wrap(row * 2 + col + 1, colors.length)];
        pen.at(x, top + down * 0.035, bed, (one) => {
          const sky = look.night ? toned(look, near(look, 215, 0.4), 0.42) : light(look, near(look, 205, 0.7), 0.5);
          one.box(light(look, wall, 0.7), -0.27, 0, 0.54, 0.36, 0.02);
          one.flat(sky, -0.235, 0.03, 0.47, 0.3);
          one.blob(light(look, sky, 0.6), [[-0.12, 0.17], [-0.04, 0.11], [0.05, 0.14], [0.14, 0.12], [0.18, 0.19], [0.02, 0.2]], 0);
          one.flat(light(look, wall, 0.7), -0.012, 0.03, 0.024, 0.3);
          for (const s of [-1, 1]) {
            const cloth = (c: Ctx) => {
              c.moveTo(s * 0.3, -0.03);
              c.lineTo(s * 0.05, -0.03);
              c.quadraticCurveTo(s * 0.1, 0.18, s * 0.24, 0.24);
              c.lineTo(s * 0.2, 0.4);
              c.lineTo(s * 0.33, 0.4);
              c.closePath();
            };
            one.form(light(look, curtain, 0.72), cloth);
            one.clip(cloth, () => {
              for (let i = 0; i < 7; i++) {
                one.flat(withAlpha(curtain, 0.5), s > 0 ? 0.04 + i * 0.045 : -0.085 - i * 0.045 + 0.0225, -0.03, 0.0225, 0.43);
                one.flat(withAlpha(curtain, 0.5), s > 0 ? 0 : -0.34, -0.02 + i * 0.065, 0.34, 0.032);
              }
            });
          }
          one.line(near(look, 34, 0.45), 0.022, [-0.36, -0.035], [0.36, -0.035]);
        }, 0, false, 0.011);
      }

      // Floor of large checks
      pen.flat(boards, -halfX, ground, halfX * 2, down);
      const slab = across / 6;
      pen.form(check, (c) => {
        for (let j = 0; j * slab < down * 0.8; j++) for (let i = Math.floor((-halfX - shift) / slab); i * slab + shift < halfX; i++) if (wrap(i + j, 2) === 0) c.rect(i * slab + shift, ground + j * slab, slab, Math.min(slab, down * 0.78 - j * slab));
      }, 0);
      pen.flat(deep(look, wall, look.night ? 0.3 : 0.2), -halfX, ground - 0.008, halfX * 2, 0.012);

      const fold = top + down * 0.35;
      const spots = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [ill, clothRoll, a1, sway, asleep, gift, boardRoll, furRoll, r, corner] = rolls(bedAt(row, col), 10);
        const serial = col + row * 5;
        const hues = Array.from({ length: 3 }, (_, k) => colors[wrap(serial * 2 + Math.floor(firstCloth * 7) + k + (k ? Math.floor(a1 * 2) : 0), colors.length)]);
        const a = hues[0];
        const b = distinct(a, [hues[1], ...colors, ink], 90);
        const c = distinct(b, [hues[2], ...colors, pale], 70);
        const kind = wrap(serial * 3 + Math.floor(clothRoll * 2) + Math.floor(firstCloth * 7), 7);
        const sheet = light(look, look.single ? pale : hue, 0.82);
        const body = ill < patients;
        const cot: Bed = {
          frame: distinct(boards, [[near(look, 30, 0.5), distinct(boards, [pale, ink], 90), colors[wrap(serial + 2, colors.length)]][Math.floor(boardRoll * 3)], ink], 60),
          sheet,
          lining: distinct(a, [c, b, pale], 80),
          sett: settOf(look, kind, a, b, c, plaid),
          repeat: (kind < 2 ? 0.2 : 0.42) * (0.92 + clothRoll * 0.25),
          shift: a1,
          sway,
          body,
          board: Math.floor(((boardRoll * 7.3) % 1) * 3),
          bare: corner < 0.4,
        };
        const kindOfToy = wrap(serial * 5 + Math.floor(firstToy * TOYS.length), TOYS.length);
        const pillow = light(look, sheet, 0.6);
        const natural = furRoll < 0.35 ? near(look, 28, 0.42 + r * 0.25) : pick(colors, (furRoll - 0.35) / 0.65);
        const fur = distinct(pillow, [natural, ...colors, ink], 90);
        const skin = distinct(pillow, [pick(look.skins, r), ...look.skins], 50);
        const accent = distinct(fur, [b, a, ...colors, pale], 90);
        const toy: Toy = { fur, soft: light(look, fur, 0.62), accent, second: distinct(fur, [c, deep(look, fur, 0.45)], 60), bandage: light(look, sheet, 0.4), skin, hair: distinct(skin, [pick(look.hairs, furRoll), near(look, 20, 0.35), ink], 70), asleep: asleep < 0.4, roll: r };
        return { x: shift + (col + 0.5) * across, cot, toy, kind: kindOfToy, gift, r, a, b };
      });

      // Beds stand below the windows' gaps, helpers between them
      for (const { x, cot, toy, kind, gift, r, a, b } of spots) pen.at(x, fold, bed, (one) => {
        drawBedstead(one, cot);
        const head = () => one.at(0, -0.255, 0.6, (face) => TOYS[kind](face, toy), (r - 0.5) * 0.2, r > 0.5, 0.019);
        if (cot.body && !OVER.includes(kind)) head();
        if (!cot.body) {
          // A made bed with a card for whoever comes next
          one.box(pale, -0.12, -0.36, 0.24, 0.2, 0.02);
          one.form(a, (c) => traceHeart(c, 0, -0.265, 0.055), 0);
        }
        drawBlanket(one, cot);
        if (!cot.body) return;
        if (OVER.includes(kind)) head();
        const sleeve = kind === DOLL ? toy.accent : toy.fur;
        const paw = kind === DOLL ? toy.skin : toy.fur;
        if (kind === OCTOPUS) {
          for (let i = 0; i < 6; i++) {
            const s = i < 3 ? -1 : 1;
            const k = i % 3;
            const tip: Dot = [s * (0.16 + k * 0.15), 0.42 - k * 0.12];
            one.limb(toy.fur, [[s * (0.05 + k * 0.05), -0.08], [s * (0.1 + k * 0.15), 0.14], tip, [tip[0] + s * 0.06, tip[1] - 0.04]], [0.05, 0.045, 0.034, 0.02]);
            if ((i + kind) % 2 === 0) plaster(one, toy.bandage, s * (0.11 + k * 0.14), 0.19 - k * 0.02, 0.4 * s, 0.5);
          }
          return;
        }
        const holds = gift < 0.8;
        const present = Math.floor((gift / 0.8) * GIFTS.length);
        const balloon = present === 4;
        if (holds && !balloon) one.at(0, 0.24, 0.3, (item) => GIFTS[present](item, distinct(cot.sett[0][0], [b, a, pale], 90), distinct(b, [pale, a], 90)), 0, false, 0.036);
        for (const s of [-1, 1]) {
          const hand: Dot = holds && !balloon ? [s * 0.13, 0.28] : [s * 0.24, 0.3];
          const elbow: Dot = [s * 0.33, 0.13];
          one.limb(sleeve, [[s * 0.25, -0.07], elbow, hand], [0.06, 0.062, 0.055]);
          if (r > 0.6 && s > 0) {
            one.limb(toy.bandage, [between(elbow, hand, 0.1), between(elbow, hand, 0.75)], [0.073, 0.068]);
            one.line(deep(look, toy.bandage, 0.25), 0.01, between(elbow, hand, 0.4), [between(elbow, hand, 0.4)[0], between(elbow, hand, 0.4)[1] + 0.06]);
          } else one.ball(paw, hand[0], hand[1], 0.062, 0.058);
          for (const k of [-0.022, 0.022]) one.line(deep(look, paw, 0.4), 0.01, [hand[0] + k, hand[1] + 0.02], [hand[0] + k * 1.1, hand[1] + 0.05]);
        }
        if (holds && balloon) one.at(0.24, 0.28, 0.3, (item) => GIFTS[4](item, b, pale), 0.08, false, 0.036);
        if (cot.bare) {
          // A foot looks out
          one.limb(paw, [[0.3, 0.84], [0.42, 0.9]], [0.07, 0.075]);
          for (const k of [-1, 0, 1]) one.disc(toy.soft, 0.45, 0.9 + k * 0.035, 0.014);
        }
      }, 0, false, 0.012);

      for (let col = from; col <= to; col++) {
        const [who, a1, b1, skinRoll, hairRoll, styleRoll, side, trifle, there, dx] = rolls(aisleAt(row, col), 10);
        const x = shift + col * across;
        const skin = pick(look.skins, skinRoll);
        const uniform = distinct(skin, [...[pick(colors, a1), ...colors, ink].filter((color) => apart(boards, color) >= 80), ink, pale], 95);
        const wear: Wear = { skin, hair: pick(look.hairs, hairRoll), top: uniform, low: who < 0.5 ? uniform : distinct(uniform, [deep(look, uniform, 0.5), ink], 40), trim: distinct(uniform, [pale, ink], 80), shoe: ink, skirt: who < 0.5, style: Math.floor(styleRoll * 8) };
        const care = (one: Pen): Care => ({ pen: one, who: wear, a: distinct(uniform, [pick(colors, b1), ...colors], 90), b: distinct(uniform, [colors[wrap(Math.floor(b1 * 7) + 1, colors.length)], ...colors, pale], 80), toy: pick(colors, a1), roll: there });
        const serial = col * 2 + row * 3;
        const size = bed * 1.34;
        const calm = wrap(col + row, 3) === 2;
        pen.at(x, fold + bed * 0.72, size, (one) => {
          one.disc(withAlpha(ink, look.night ? 0.34 : 0.15), 0.02, 0.03, 0.16, 0.035);
          if (calm) CORNERS[wrap(serial + Math.floor(firstCare * 2), 2)](care(one));
          else CARE[wrap(serial + Math.floor(firstCare * CARE.length), CARE.length)](care(one));
        }, 0, side > 0.5, 0.0085);
        if (there < 0.75) pen.at(x + (dx - 0.5) * bed * 0.2, fold + bed * 1.0, bed * 0.26, (one) => TRIFLES[Math.floor(trifle * TRIFLES.length)](one, distinct(boards, [pick(colors, b1), ...colors, ink], 90), distinct(boards, [pick(colors, a1), pale, ink], 60)), 0, side > 0.5, 0.045);
      }
    }
    ctx.restore();
  },
};
