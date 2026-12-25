import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flagSize', label: 'Flag Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dressing', label: 'Dressing', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'harbour', label: 'Harbour Party', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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
  return candidates.find((color) => distance(color) >= far) ?? (candidates.length ? contrastingColor(base, candidates) : base);
}

/** A palette colour at a set lightness (0 to 100) that stays as strong as it was. Greys stay grey. */
function vivid(color: string, lightnessShare: number, strongest = 66): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s < 12 ? s : Math.max(Math.min(46, strongest), Math.min(strongest, s)), lightnessShare));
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
  if (pixel < 90) return;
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

// ── Flags. Their cloth is a square from the hoist (0) to the fly (1) and from the top (0) to the bottom (1). ─────────

/** A patch of cloth: which of the flag's three colours, and its corners */
type Patch = readonly [1 | 2, readonly Dot[]];
const cut = (color: 1 | 2, x: number, y: number, w: number, h: number): Patch => [color, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
const dot = (color: 1 | 2, x: number, y: number, r: number): Patch => [color, Array.from({ length: 14 }, (_, i): Dot => [x + Math.cos((i / 14) * TAU) * r * 0.86, y + Math.sin((i / 14) * TAU) * r])];
const checks = (cols: number, rows: number, color: 1 | 2 = 1, x = 0, y = 0, w = 1, h = 1): Patch[] => {
  const list: Patch[] = [];
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) if ((i + j) % 2) list.push(cut(color, x + (i / cols) * w, y + (j / rows) * h, w / cols, h / rows));
  return list;
};
const lozenge = (color: 1 | 2, x: number, y: number, rx: number, ry: number): Patch => [color, [[x - rx, y], [x, y - ry], [x + rx, y], [x, y + ry]]];

/** Made up for this pattern: none of them belongs to a signal code, and none has the layout of a national flag. */
const DESIGNS: readonly (readonly Patch[])[] = [
  checks(5, 5),
  checks(3, 3),
  [...checks(6, 4), cut(2, 0, 0.375, 1, 0.25)],
  // Cross with a ball in the middle
  [cut(1, 0.38, 0, 0.24, 1), cut(1, 0, 0.36, 1, 0.28), dot(2, 0.5, 0.5, 0.26)],
  // Thin cross and four balls
  [cut(1, 0.45, 0, 0.1, 1), cut(1, 0, 0.44, 1, 0.12), dot(2, 0.22, 0.22, 0.13), dot(2, 0.78, 0.22, 0.13), dot(2, 0.22, 0.78, 0.13), dot(2, 0.78, 0.78, 0.13)],
  // Seven upright stripes with a belt
  [cut(1, 0.14, 0, 0.14, 1), cut(1, 0.42, 0, 0.14, 1), cut(1, 0.7, 0, 0.14, 1), cut(2, 0, 0.4, 1, 0.2)],
  // Slanted stripes and a ball
  [[1, [[0, 0], [0.3, 0], [0, 0.3]]], [1, [[0.6, 0], [0.9, 0], [0, 0.9], [0, 0.6]]], [1, [[1, 0.2], [1, 0.5], [0.5, 1], [0.2, 1]]], [1, [[1, 0.8], [1, 1], [0.8, 1]]], dot(2, 0.5, 0.5, 0.22)],
  // Stairs
  [cut(1, 0, 0.25, 0.25, 0.75), cut(1, 0.25, 0.5, 0.25, 0.5), cut(1, 0.5, 0.75, 0.25, 0.25), cut(2, 0.75, 0, 0.25, 0.25)],
  // Arrows that fly
  [0, 0.3, 0.6].map((x): Patch => [x === 0.3 ? 2 : 1, [[x, 0], [x + 0.18, 0], [x + 0.4, 0.5], [x + 0.18, 1], [x, 1], [x + 0.22, 0.5]]]),
  // Zigzag
  [[1, [[0, 0.6], [0.17, 0.25], [0.33, 0.6], [0.5, 0.25], [0.67, 0.6], [0.83, 0.25], [1, 0.6], [1, 0.9], [0.83, 0.55], [0.67, 0.9], [0.5, 0.55], [0.33, 0.9], [0.17, 0.55], [0, 0.9]]], cut(2, 0, 0, 1, 0.14)],
  // Lozenges in a row
  [lozenge(1, 0.17, 0.5, 0.17, 0.36), lozenge(2, 0.5, 0.5, 0.17, 0.36), lozenge(1, 0.83, 0.5, 0.17, 0.36)],
  // Harlequin
  [0.25, 0.75].flatMap((x) => [0.25, 0.75].map((y): Patch => lozenge(1, x, y, 0.25, 0.25))).concat([lozenge(2, 0.5, 0.5, 0.25, 0.25), lozenge(2, 0, 0.5, 0.25, 0.25), lozenge(2, 1, 0.5, 0.25, 0.25)]),
  // Target
  [dot(1, 0.5, 0.5, 0.44), [2, dot(2, 0.5, 0.5, 0.29)[1]], dot(1, 0.5, 0.5, 0.14)],
  // Two half balls
  [[1, Array.from({ length: 9 }, (_, i): Dot => [0.5 - Math.cos((i / 8) * Math.PI) * 0.36, Math.sin((i / 8) * Math.PI) * 0.4])], [2, Array.from({ length: 9 }, (_, i): Dot => [0.5 - Math.cos((i / 8) * Math.PI) * 0.36, 1 - Math.sin((i / 8) * Math.PI) * 0.4])]],
  // Hourglass
  [[1, [[0.12, 0], [0.88, 0], [0.5, 0.5]]], [1, [[0.12, 1], [0.88, 1], [0.5, 0.5]]], cut(2, 0, 0, 0.12, 1), cut(2, 0.88, 0, 0.12, 1)],
  // A frame of checks
  [...checks(6, 6), cut(2, 0.17, 0.17, 0.66, 0.66)],
  // Three balls uphill
  [dot(1, 0.2, 0.78, 0.17), dot(2, 0.5, 0.5, 0.17), dot(1, 0.8, 0.22, 0.17)],
  // Nine balls
  [0.2, 0.5, 0.8].flatMap((x, i) => [0.2, 0.5, 0.8].map((y, j): Patch => dot((i + j) % 2 ? 2 : 1, x, y, 0.12))),
  // Waves
  [0.22, 0.56, 0.9].map((y, i): Patch => [i === 1 ? 2 : 1, [...Array.from({ length: 13 }, (_, k): Dot => [k / 12, y - 0.12 + Math.sin(k * 1.05) * 0.07]), ...Array.from({ length: 13 }, (_, k): Dot => [1 - k / 12, y + 0.05 + Math.sin((12 - k) * 1.05) * 0.07])]]),
  // Corner blocks and a ball
  [cut(1, 0, 0, 0.28, 0.3), cut(1, 0.72, 0, 0.28, 0.3), cut(1, 0, 0.7, 0.28, 0.3), cut(1, 0.72, 0.7, 0.28, 0.3), dot(2, 0.5, 0.5, 0.24)],
  // Pinwheel
  [[1, [[0.5, 0.5], [0, 0], [0.5, 0]]], [1, [[0.5, 0.5], [1, 0], [1, 0.5]]], [1, [[0.5, 0.5], [1, 1], [0.5, 1]]], [1, [[0.5, 0.5], [0, 1], [0, 0.5]]], dot(2, 0.5, 0.5, 0.13)],
  // Plaid
  [cut(1, 0.14, 0, 0.2, 1), cut(1, 0.66, 0, 0.2, 1), cut(1, 0, 0.14, 1, 0.2), cut(1, 0, 0.66, 1, 0.2), cut(2, 0.14, 0.14, 0.2, 0.2), cut(2, 0.66, 0.14, 0.2, 0.2), cut(2, 0.14, 0.66, 0.2, 0.2), cut(2, 0.66, 0.66, 0.2, 0.2)],
  // A sail in a ring of water
  [cut(1, 0, 0.72, 1, 0.28), [2, [[0.46, 0.12], [0.46, 0.62], [0.16, 0.62]]], [1, [[0.54, 0.22], [0.54, 0.62], [0.8, 0.62]]]],
  // Half checks, half plain
  [...checks(3, 6, 1, 0, 0, 0.5, 1), cut(2, 0.5, 0, 0.5, 1), dot(1, 0.75, 0.5, 0.17)],
];
/** Plain, swallowtail, long pennant */
const SHAPES: readonly (readonly Dot[])[] = [
  [[0, 0], [1, 0], [1, 1], [0, 1]],
  [[0, 0], [1.08, 0], [0.76, 0.5], [1.08, 1], [0, 1]],
  [[0, 0], [1.25, 0.34], [1.25, 0.66], [0, 1]],
];

interface Flag {
  design: number;
  shape: number;
  colors: readonly [string, string, string];
  phase: number;
  /** Where the fly turns over, beyond 1 for not at all */
  fold: number;
  slant: number;
}

/** Cuts a polygon at a slanted line and keeps the side towards the hoist, or the other side. */
function cutAt(points: readonly Dot[], beyond: (p: Dot) => number, keep: 1 | -1): Dot[] {
  const result: Dot[] = [];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    const [a, b] = [beyond(p) * keep, beyond(q) * keep];
    if (a <= 0) result.push(p);
    if (a * b < 0) result.push(between(p, q, a / (a - b)));
  });
  return result;
}

/** `from` and `to` are the two ends of the hoist, `fly` points where the wind blows the cloth. */
function drawFlag(pen: Pen, from: Dot, to: Dot, fly: Dot, { design, shape, colors, phase, fold, slant }: Flag) {
  const { ctx, look } = pen;
  const long = Math.hypot(...fly);
  const [nx, ny] = [-fly[1] / long, fly[0] / long];
  const hoist = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const place = ([u, v]: Dot): Dot => {
    const lift = Math.sin(u * 5.2 - phase + v * 0.7) * 0.1 * hoist * Math.min(1, u * 1.6);
    return [mix(from[0], to[0], v) + fly[0] * u + nx * lift, mix(from[1], to[1], v) + fly[1] * u + ny * lift + u * u * hoist * 0.06];
  };
  const crease = (v: number) => fold + (v - 0.5) * slant;
  const beyond = ([u, v]: Dot) => u - crease(v);
  const turned = ([u, v]: Dot): Dot => {
    const over = u - crease(v);
    return [crease(v) - over * 0.85, v - over * slant * 0.4];
  };
  const trace = (points: readonly Dot[], map: (p: Dot) => Dot) => (c: Ctx) => {
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      const steps = Math.max(1, Math.ceil(Math.abs(q[0] - p[0]) * 7));
      for (let s = 0; s < steps; s++) c.lineTo(...map(between(p, q, s / steps)));
    });
    c.closePath();
  };
  const cloth = (outline: readonly Dot[], map: (p: Dot) => Dot, shade: (color: string) => string) => {
    if (outline.length < 3) return;
    const path = trace(outline, map);
    pen.form(shade(colors[0]), path);
    pen.clip(path, () => {
      for (const [color, points] of DESIGNS[design]) {
        ctx.fillStyle = shade(colors[color]);
        ctx.beginPath();
        trace(points, map)(ctx);
        ctx.fill();
      }
    });
  };
  const outline = cutAt(SHAPES[shape], beyond, 1);
  cloth(outline, place, (color) => color);
  if (pen.pixel * hoist > 13) pen.clip(trace(outline, place), () => {
    // Light and shade of the bends
    for (let k = 0; k < 2; k++) {
      const u = (phase + 1.2 + k * TAU) / 5.2;
      if (u > 0.12 && u < 1.2) pen.form(withAlpha(look.ink, 0.17), trace([[u - 0.11, -0.05], [u + 0.13, -0.05], [u + 0.03, 1.05], [u - 0.21, 1.05]], place), 0);
      const w = u + 0.5;
      if (w > 0.1 && w < 1.2) pen.form(withAlpha(look.pale, 0.2), trace([[w - 0.06, -0.05], [w + 0.08, -0.05], [w - 0.02, 1.05], [w - 0.16, 1.05]], place), 0);
    }
  });
  if (fold < 1) cloth(cutAt(SHAPES[shape], beyond, -1), (p) => place(turned(p)), (color) => lerpColor(deep(look, color, 0.24), colors[0], 0.25));
}

// ── Ships, one unit from stern to bow. The bow looks to the right and the water line is y = 0. ─────────

interface Paint {
  hull: string;
  stripe: string;
  keel: string;
  cabin: string;
  accent: string;
  wood: string;
  rope: string;
}
interface Ship {
  hull: (pen: Pen, paint: Paint) => void;
  /** Lines with flags on them: which ones hang first */
  lines: readonly (readonly [Dot, Dot])[];
  crew: readonly Dot[];
}

const mast = (pen: Pen, color: string, x: number, foot: number, top: number, yards: readonly (readonly [number, number])[]) => {
  pen.box(color, x - 0.0085, top, 0.017, foot - top, 0.004);
  for (const [y, w] of yards) {
    pen.box(color, x - w, y - 0.006, w * 2, 0.012, 0.004);
    // The sail is rolled up on its yard
    pen.form(pen.look.pale, (c) => {
      c.moveTo(x - w * 0.92, y - 0.006);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(x - w * 0.92 + (i + 0.5) * w * 0.368, y - 0.042, x - w * 0.92 + (i + 1) * w * 0.368, y - 0.006);
      c.closePath();
    });
  }
  pen.ball(color, x, top, 0.013);
};
const portholes = (pen: Pen, color: string, from: number, to: number, y: number, n: number, r = 0.013) => {
  for (let i = 0; i < n; i++) pen.ball(color, mix(from, to, i / (n - 1)), y, r, r, 0, 0.007);
};

const SHIPS: readonly Ship[] = [
  // Three masts and a long bowsprit
  {
    hull: (pen, { hull, stripe, keel, wood, accent, rope }) => {
      const { look } = pen;
      for (const [x, top] of [[-0.27, -0.55], [0.02, -0.62], [0.28, -0.55]]) for (const dx of [-0.075, -0.045, 0.045, 0.075]) pen.line(rope, 0.0045, [x, top + 0.08], [x + dx, -0.14]);
      pen.limb(wood, [[0.42, -0.15], [0.66, -0.25]], [0.013, 0.006]);
      mast(pen, wood, -0.27, -0.12, -0.55, [[-0.42, 0.085], [-0.29, 0.1]]);
      mast(pen, wood, 0.02, -0.12, -0.62, [[-0.49, 0.09], [-0.34, 0.115]]);
      mast(pen, wood, 0.28, -0.12, -0.55, [[-0.42, 0.085], [-0.29, 0.1]]);
      const outline = (c: Ctx) => {
        c.moveTo(-0.52, -0.2);
        c.lineTo(-0.36, -0.19);
        c.quadraticCurveTo(-0.33, -0.13, -0.26, -0.13);
        c.lineTo(0.28, -0.13);
        c.quadraticCurveTo(0.36, -0.13, 0.38, -0.165);
        c.lineTo(0.52, -0.185);
        c.quadraticCurveTo(0.45, -0.05, 0.37, 0.036);
        c.lineTo(-0.41, 0.036);
        c.quadraticCurveTo(-0.5, -0.04, -0.52, -0.2);
        c.closePath();
      };
      pen.form(hull, outline);
      pen.clip(outline, () => {
        pen.flat(keel, -0.6, -0.018, 1.2, 0.08);
        pen.flat(stripe, -0.6, -0.108, 1.2, 0.04);
        for (let i = 0; i < 9; i++) pen.flat(look.ink, -0.33 + i * 0.075, -0.104, 0.028, 0.032, 0.004);
        for (const y of [-0.055, -0.035]) pen.line(deep(look, hull, 0.3), 0.004, [-0.6, y], [0.6, y]);
      });
      pen.box(accent, -0.5, -0.168, 0.1, 0.05, 0.006);
      for (const x of [-0.48, -0.445]) pen.flat(near(look, 48, 0.85), x, -0.16, 0.02, 0.03, 0.003);
    },
    lines: [[[0.65, -0.25], [0.28, -0.55]], [[0.28, -0.55], [0.02, -0.62]], [[0.02, -0.62], [-0.27, -0.55]], [[-0.27, -0.55], [-0.52, -0.2]], [[0.115, -0.33], [0.135, -0.13]], [[-0.175, -0.29], [-0.165, -0.1]], [[0.365, -0.29], [0.375, -0.13]]],
    crew: [[-0.44, -0.2], [-0.2, -0.13], [-0.09, -0.13], [0.2, -0.13], [0.44, -0.175], [0.02, -0.345], [-0.27, -0.295]],
  },
  // A steamer with one funnel
  {
    hull: (pen, { hull, stripe, keel, cabin, accent, wood, rope }) => {
      const { look } = pen;
      mast(pen, wood, -0.33, -0.12, -0.54, []);
      mast(pen, wood, 0.33, -0.12, -0.56, []);
      for (const [x, top] of [[-0.33, -0.54], [0.33, -0.56]]) for (const dx of [-0.09, 0.09]) pen.line(rope, 0.0045, [x, top + 0.04], [x + dx, -0.13]);
      const smoke = withAlpha(look.pale, look.night ? 0.42 : 0.85);
      for (const [x, y, r] of [[-0.05, -0.55, 0.035], [-0.09, -0.61, 0.05], [-0.16, -0.65, 0.065]]) pen.disc(smoke, x, y, r, r * 0.86);
      pen.poly(accent, [[-0.075, -0.3], [-0.065, -0.5], [0.025, -0.5], [0.035, -0.3]]);
      pen.poly(look.pale, [[-0.071, -0.38], [-0.068, -0.43], [0.028, -0.43], [0.031, -0.38]], 0);
      pen.poly(look.ink, [[-0.066, -0.47], [-0.065, -0.5], [0.025, -0.5], [0.026, -0.47]], 0);
      pen.box(cabin, -0.22, -0.3, 0.42, 0.09, 0.012);
      pen.box(cabin, 0.08, -0.36, 0.14, 0.075, 0.012);
      pen.flat(near(look, 205, 0.6), 0.1, -0.348, 0.1, 0.032, 0.006);
      pen.box(cabin, -0.28, -0.22, 0.55, 0.1, 0.012);
      portholes(pen, near(look, 48, 0.86), -0.19, 0.05, -0.255, 6);
      for (let i = 0; i < 9; i++) pen.flat(near(look, 205, 0.5), -0.255 + i * 0.058, -0.195, 0.038, 0.035, 0.006);
      for (const x of [-0.2, 0.15]) {
        pen.ball(look.pale, x, -0.168, 0.024, 0.024, 0, 0.007);
        pen.disc(accent, x, -0.168, 0.018);
        pen.disc(look.pale, x, -0.168, 0.009);
      }
      const outline = (c: Ctx) => {
        c.moveTo(-0.5, -0.15);
        c.lineTo(0.36, -0.13);
        c.quadraticCurveTo(0.46, -0.15, 0.53, -0.2);
        c.quadraticCurveTo(0.49, -0.04, 0.455, 0.036);
        c.lineTo(-0.43, 0.036);
        c.quadraticCurveTo(-0.5, -0.02, -0.5, -0.15);
        c.closePath();
      };
      pen.form(hull, outline);
      pen.clip(outline, () => {
        pen.flat(keel, -0.6, -0.012, 1.2, 0.08);
        pen.flat(stripe, -0.6, -0.024, 1.2, 0.014);
      });
      portholes(pen, look.pale, -0.4, 0.36, -0.076, 11, 0.015);
      pen.line(look.ink, 0.008, [0.44, -0.1], [0.44, -0.06]);
      pen.arc(look.ink, 0.008, 0.44, -0.065, 0.017, 0.2, Math.PI - 0.2);
    },
    lines: [[[0.53, -0.21], [0.33, -0.56]], [[0.33, -0.56], [-0.33, -0.54]], [[-0.33, -0.54], [-0.5, -0.16]], [[0.33, -0.5], [0.215, -0.34]], [[-0.33, -0.48], [-0.24, -0.3]]],
    crew: [[-0.42, -0.15], [0.42, -0.145], [-0.18, -0.3], [-0.11, -0.3], [0.06, -0.3], [0.29, -0.13], [0.15, -0.36]],
  },
  // A round old ship with two masts
  {
    hull: (pen, { hull, stripe, keel, cabin, wood, accent, rope }) => {
      const { look } = pen;
      for (const [x, top] of [[-0.18, -0.58], [0.2, -0.54]]) for (const dx of [-0.085, -0.05, 0.05, 0.085]) pen.line(rope, 0.0045, [x, top + 0.1], [x + dx, -0.12]);
      pen.limb(wood, [[0.36, -0.2], [0.58, -0.34]], [0.014, 0.007]);
      mast(pen, wood, -0.18, -0.1, -0.58, [[-0.43, 0.12]]);
      mast(pen, wood, 0.2, -0.1, -0.54, [[-0.4, 0.11]]);
      // Crow's nest
      pen.poly(accent, [[-0.215, -0.535], [-0.145, -0.535], [-0.155, -0.49], [-0.205, -0.49]]);
      const outline = (c: Ctx) => {
        c.moveTo(-0.47, -0.27);
        c.lineTo(-0.28, -0.25);
        c.lineTo(-0.26, -0.12);
        c.quadraticCurveTo(0.04, -0.09, 0.27, -0.13);
        c.lineTo(0.29, -0.2);
        c.lineTo(0.45, -0.24);
        c.bezierCurveTo(0.46, -0.08, 0.38, 0.03, 0.31, 0.036);
        c.lineTo(-0.32, 0.036);
        c.bezierCurveTo(-0.42, 0.03, -0.47, -0.1, -0.47, -0.27);
        c.closePath();
      };
      pen.form(hull, outline);
      pen.clip(outline, () => {
        pen.flat(keel, -0.6, -0.008, 1.2, 0.08);
        for (const [y, color] of [[-0.08, stripe], [-0.05, cabin]] as const) pen.curve(color, 0.018, [[-0.5, y - 0.06], [-0.2, y], [0.1, y + 0.005], [0.5, y - 0.09]]);
        for (let i = 0; i < 5; i++) pen.disc(i % 2 ? stripe : cabin, 0.31 + i * 0.03, -0.185 + (i % 2) * 0.012, 0.011);
      });
      for (const x of [-0.42, -0.36]) {
        pen.box(near(look, 48, 0.85), x, -0.225, 0.036, 0.045, [0.018, 0.018, 0, 0], 0.007);
      }
      for (const x of [-0.18, -0.08, 0.02, 0.12]) pen.box(look.ink, x, -0.075, 0.03, 0.03, 0.004, 0);
    },
    lines: [[[0.57, -0.34], [0.2, -0.54]], [[0.2, -0.54], [-0.18, -0.58]], [[-0.18, -0.58], [-0.47, -0.27]], [[0.3, -0.4], [0.31, -0.2]], [[-0.29, -0.43], [-0.29, -0.24]], [[-0.065, -0.43], [-0.05, -0.12]]],
    crew: [[-0.4, -0.27], [-0.33, -0.26], [0.36, -0.23], [-0.1, -0.12], [0.04, -0.11], [0.13, -0.115], [-0.18, -0.54]],
  },
];

const TUG: Ship = {
  hull: (pen, { hull, stripe, keel, cabin, accent, wood }) => {
    const { look } = pen;
    mast(pen, wood, 0.05, -0.3, -0.98, []);
    for (const [x, y, r] of [[-0.21, -0.82, 0.05], [-0.28, -0.91, 0.066]]) pen.disc(withAlpha(look.pale, look.night ? 0.4 : 0.8), x, y, r);
    pen.poly(accent, [[-0.27, -0.36], [-0.25, -0.74], [-0.1, -0.74], [-0.08, -0.36]]);
    pen.poly(look.pale, [[-0.262, -0.52], [-0.256, -0.62], [-0.094, -0.62], [-0.088, -0.52]], 0);
    pen.box(cabin, -0.08, -0.62, 0.32, 0.3, 0.03);
    pen.box(accent, -0.12, -0.665, 0.4, 0.05, 0.02);
    for (const x of [-0.045, 0.1]) pen.box(near(look, 205, 0.72), x, -0.57, 0.105, 0.12, 0.015, 0.015);
    const outline = (c: Ctx) => {
      c.moveTo(-0.5, -0.24);
      c.quadraticCurveTo(0.1, -0.22, 0.48, -0.4);
      c.bezierCurveTo(0.5, -0.1, 0.44, 0.04, 0.38, 0.08);
      c.lineTo(-0.38, 0.08);
      c.quadraticCurveTo(-0.5, 0.0, -0.5, -0.24);
      c.closePath();
    };
    pen.form(hull, outline);
    pen.clip(outline, () => {
      pen.flat(keel, -0.6, -0.03, 1.2, 0.14);
      pen.curve(stripe, 0.03, [[-0.55, -0.18], [0.1, -0.16], [0.5, -0.33]]);
    });
    for (const x of [-0.36, -0.18, 0.0, 0.18]) {
      pen.ball(look.ink, x, -0.09 - Math.max(0, x) * 0.12, 0.055, 0.055, 0, 0);
      pen.disc(hull, x, -0.09 - Math.max(0, x) * 0.12, 0.024);
    }
  },
  lines: [[[0.47, -0.4], [0.05, -0.97]], [[0.05, -0.97], [-0.48, -0.26]]],
  crew: [[-0.39, -0.24], [0.33, -0.33]],
};

// scheme-mode: background tints the sea, hulls and flags take turns through the palette
export const signalFlagShips: PatternGenerator = {
  name: 'signal-flag-ships',
  displayName: 'Signal Flag Ships',
  description:
    'Ships dressed for a harbour party with strings of invented signal flags from bow to stern: checks, crosses, stripes, lozenges and swallowtails that bend, turn over and show their back in one wind, with sailors, tug boats, a jetty band and gulls.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const flagSize = getParam(options, paramDefs, 'flagSize');
    const dressing = getParam(options, paramDefs, 'dressing');
    const harbour = getParam(options, paramDefs, 'harbour');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const plan = forkRand(rand);
    const [slideX, slideY, blow, kindShift] = rolls(plan, 4);
    const wind = blow < 0.5 ? 1 : -1;
    const shipAt = forkPlaces(rand);
    const flagAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);
    const colors = look.single ? [ink, look.brights[1], look.brights[0]] : look.brights;
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 205);
    const seas = [0, 1].map((i) => (look.single ? toned(look, blue, (look.night ? 0.2 : 0.8) - i * 0.06) : vivid(blue, (look.night ? 19 : 71) - i * (look.night ? -3 : 5), look.night ? 40 : 46)));
    const foam = look.night ? lerpColor(seas[0], pale, 0.34) : lerpColor(seas[0], pale, 0.62);
    const depth = lerpColor(seas[0], ink, look.night ? 0.45 : 0.16);

    ctx.fillStyle = seas[0];
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [down, across] = [0.47, 1.16];
    const LENGTH = 0.8;
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.92 + (slideY - 0.5) * 0.1];

    const paintOf = (own: Rand): Paint => {
      const [hullRoll, stripeRoll, keelRoll, accentRoll] = rolls(own, 4);
      const hull = distinct(seas[0], [pick([...colors, ink], hullRoll), ...colors, ink, pale], 95);
      const stripe = distinct(hull, [pick([pale, ...colors], stripeRoll), pale], 90);
      const accent = distinct(seas[0], [pick(withoutColor(colors, hull), accentRoll), ...colors], 80);
      return { hull, stripe, keel: distinct(hull, [pick(colors, keelRoll), ...colors, ink, pale], 80), cabin: look.single ? pale : lerpColor(pale, hull, 0.05), accent, wood: look.night ? near(look, 30, 0.6) : near(look, 26, 0.36), rope: look.night ? lerpColor(ink, pale, 0.6) : lerpColor(ink, pale, 0.15) };
    };
    const flagOf = (roll: number[]): Flag => {
      const base = roll[1] < 0.45 ? pale : pick([...colors, ink], roll[2]);
      const second = distinct(base, [pick(colors, roll[3]), ...colors, ink, pale], 110);
      return {
        design: Math.min(DESIGNS.length - 1, Math.floor(roll[0] * DESIGNS.length)),
        shape: roll[4] < 0.66 ? 0 : roll[4] < 0.88 ? 1 : 2,
        colors: [base, second, distinct(second, [pick([...colors, pale], roll[5]), base === pale ? ink : pale, ...colors].filter((color) => color !== base), 90)],
        phase: roll[6] * TAU,
        fold: roll[7] < 0.36 ? 0.66 + roll[8] * 0.16 : 9,
        slant: (roll[9] < 0.5 ? -1 : 1) * (0.2 + roll[8] * 0.35),
      };
    };
    /** A sagging line with flags close to each other, in canvas units */
    const dress = (a: Dot, b: Dot, size: number, key: readonly [number, number], share: number, rope: string) => {
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const drop = long * 0.055;
      const at = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + drop * 4 * t * (1 - t)];
      pen.stroke(rope, 0.0035, (c) => {
        c.moveTo(...a);
        c.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + drop * 2, ...b);
      });
      const step = size * 1.1;
      const n = Math.floor((long - size * 0.2) / step);
      const margin = (long - n * step) / 2 / long;
      // The wind blows the cloth as far away from its line as it can.
      const [dx, dy] = b[0] >= a[0] ? [b[0] - a[0], b[1] - a[1]] : [a[0] - b[0], a[1] - b[1]];
      const line = Math.atan2(dy, dx * wind);
      const flat = line > Math.PI / 2 ? line - Math.PI : line < -Math.PI / 2 ? line + Math.PI : line;
      const turn = flat < 0.12 && flat > -0.9 ? Math.max(0.16, flat + 1.12) : flat >= 0.12 ? Math.min(0.16, flat - 1.05) : 0.16;
      for (let i = 0; i < n; i++) {
        const own = flagAt(key[0], key[1] * 40 + i);
        const roll = rolls(own, 12);
        if (roll[10] > share) continue;
        const [t0, t1] = [margin + (i * step + size * 0.04) / long, margin + (i * step + size) / long];
        const [p, q] = [at(t0), at(t1)];
        const fly = turn + (roll[11] - 0.5) * 0.16;
        const [top, foot] = p[1] <= q[1] ? [p, q] : [q, p];
        drawFlag(pen, top, foot, [Math.cos(fly) * wind * size * 1.22, Math.sin(fly) * size * 1.22], flagOf(roll));
      }
    };
    const wearOf = (own: Rand, sailor: boolean): Wear => {
      const [skinRoll, hairRoll, topRoll, lowRoll, style, dressRoll] = rolls(own, 6);
      const skin = pick(look.skins, skinRoll);
      const top = sailor ? distinct(skin, [pale, ...colors], 40) : distinct(skin, [pick(colors, topRoll), ...colors, ink], 80);
      const low = distinct(top, sailor ? [near(look, 215, 0.28), ink] : [pick(withoutColor(colors, top), lowRoll), ink, pale], 80);
      return { skin, hair: pick(look.hairs, hairRoll), top, low, trim: distinct(top, [ink, pale], 60), shoe: ink, skirt: !sailor && dressRoll < 0.45, style: Math.floor(style * 8) };
    };
    const capOf = (color: string) => (head: Pen) => {
      head.box(color, -0.075, -0.075, 0.15, 0.035, 0.01, 0.015);
      head.ball(pale, 0, -0.085, 0.09, 0.03, 0, 0.015);
    };
    const GREET: readonly Stance['arms'][] = [
      [[[-0.13, -0.66], [-0.1, -0.5]], [[0.17, -0.86], [0.22, -1.04]]],
      [[[-0.17, -0.86], [-0.22, -1.04]], [[0.17, -0.86], [0.22, -1.04]]],
      [[[-0.13, -0.66], [-0.1, -0.5]], [[0.17, -0.78], [0.07, -0.88]]],
      [[[-0.17, -0.86], [-0.22, -1.02]], [[0.13, -0.66], [0.1, -0.5]]],
    ];
    const stand = (x: number, y: number, tall: number, own: Rand, sailor: boolean) => {
      const wear = wearOf(own, sailor);
      const [arms, face, hop] = rolls(own, 3);
      pen.at(x, y, tall, (person) => drawPerson(person, wear, {
        hip: [0, -0.5],
        neck: [(hop - 0.5) * 0.06, -0.8],
        face: face < 0.4 ? 0 : 1,
        legs: hop > 0.7 && !sailor ? [[[-0.05, -0.27], [-0.03, -0.03]], [[0.14, -0.36], [0.06, -0.18]]] : [[[-0.05, -0.27], [-0.06, -0.03]], [[0.05, -0.27], [0.06, -0.03]]],
        arms: pick(GREET, arms),
      }, sailor ? { head: capOf(wear.low) } : undefined), 0, face > 0.7, 0.03);
    };
    const wake = (x: number, y: number, long: number, color: string) => {
      const streaks = withAlpha(lerpColor(color, seas[0], 0.35), 0.62);
      for (const [dy, w, dx] of [[0.052, 0.9, 0], [0.078, 0.66, 0.05], [0.102, 0.4, -0.04]]) pen.curve(streaks, 0.011, [[x - long * w * 0.5 + dx, y + dy], [x - long * w * 0.2 + dx, y + dy + 0.006], [x + long * w * 0.2 + dx, y + dy - 0.006], [x + long * w * 0.5 + dx, y + dy]]);
      const from = x - long * 0.54;
      const n = Math.round((long * 1.08) / 0.045);
      pen.form(pale, (c) => {
        c.moveTo(from, y + 0.04);
        for (let i = 0; i < n; i++) c.quadraticCurveTo(from + (i + 0.5) * long * 1.08 / n, y + 0.004, from + ((i + 1) * long * 1.08) / n, y + 0.026);
        c.quadraticCurveTo(x, y + 0.062, from, y + 0.04);
        c.closePath();
      }, 0);
    };
    const gull = (x: number, y: number, size: number, flap: number, mirror: boolean) => pen.at(x, y, size, (bird) => {
      const body = look.night ? pale : lerpColor(pale, '#ffffff', 0.4);
      const wing = (side: number) => bird.form(side > 0 ? body : lerpColor(pale, ink, 0.2), (c) => {
        c.moveTo(-0.18, -0.05);
        c.quadraticCurveTo(side * 0.3, -0.5 - flap * 0.3, side * 1.05, -0.35 - flap * 0.35);
        c.quadraticCurveTo(side * 0.5, -0.12, 0.2, 0.05);
        c.closePath();
      });
      wing(-1);
      bird.limb(body, [[-0.55, 0.1], [-0.1, 0], [0.4, -0.08]], [0.04, 0.16, 0.12]);
      wing(1);
      bird.facet(near(look, 40, 0.62), [0.5, -0.13], [0.74, -0.03], [0.5, 0.0]);
      bird.disc(ink, 0.42, -0.12, 0.03);
    }, 0, mirror, 0.07);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const water = offY + row * down;
      const sea = seas[((row % 2) + 2) % 2];
      // Long swells
      for (const [k, dy] of [-0.12, 0.06, 0.2].entries()) {
        const n = Math.ceil((halfX * 2) / 0.17) + 2;
        const from = -halfX - 0.17 + ((row * 0.37 + k * 0.23) % 1) * 0.17;
        pen.form(k === 0 ? sea : k === 1 ? lerpColor(sea, foam, 0.2) : lerpColor(sea, seas[1], 0.5), (c) => {
          c.moveTo(from, water + dy + down);
          c.lineTo(from, water + dy);
          for (let i = 0; i < n; i++) c.quadraticCurveTo(from + (i + 0.5) * 0.17, water + dy + 0.026, from + (i + 1) * 0.17, water + dy);
          c.lineTo(from + n * 0.17, water + dy + down);
          c.closePath();
        }, 0);
      }
      for (let i = Math.floor(-halfX / 0.13) - 1; i <= halfX / 0.13 + 1; i++) {
        const [there, dx, dy, long, sort] = rolls(seaAt(row, i), 5);
        const [x, y] = [(i + dx) * 0.13, water + (dy - 0.35) * down * 0.9];
        if (there < 0.5) pen.curve(sort < 0.5 ? foam : depth, 0.0055, [[x - 0.02 - long * 0.02, y], [x - 0.008, y - 0.008], [x + 0.008, y], [x + 0.02 + long * 0.02, y - 0.008]]);
      }
      for (let i = Math.floor((-halfX - offX) / across) - 1; i <= Math.ceil((halfX - offX) / across) + 1; i++) {
        const own = shipAt(row, i);
        const [kindRoll, turnRoll, dx, bob, tilt, extraA, extraB] = rolls(own, 7);
        const shift = (Math.abs(row) % 2) * 0.5;
        const x = offX + (i + shift) * across + (dx - 0.5) * 0.06;
        const y = water + (bob - 0.5) * 0.02;
        const flip = turnRoll < 0.5;
        const kind = (((i + row * 2 + Math.floor(kindShift * 3) + (kindRoll < 0.25 ? 1 : 0)) % 3) + 3) % 3;
        const lean = (tilt - 0.5) * 0.05;
        const paint = paintOf(own);
        const afloat = (ship: Ship, cx: number, cy: number, long: number, mirror: boolean, look2: Paint, size: number, key: number, people: Rand, crewShare: number) => {
          const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
          const at = ([px, py]: Dot): Dot => {
            const [qx, qy] = [(mirror ? -px : px) * long, py * long];
            return [cx + qx * cos - qy * sin, cy + qx * sin + qy * cos];
          };
          pen.at(cx, cy, long, (deck) => ship.hull(deck, look2), lean, mirror, 0.0065 * (LENGTH / long) ** 0.4);
          ship.crew.forEach((place, k) => {
            const who = forkRand(people);
            const [px, py] = at(place);
            if (who() < crewShare) stand(px, py + 0.004, 0.078, who, k % 3 !== 1);
          });
          wake(cx, cy, long, look2.hull);
          ship.lines.forEach(([a, b], k) => {
            if (k < 2 || k < ship.lines.length * dressing * 1.05) dress(at(a), at(b), size, [row * 3 + key, i * 8 + k], 0.42 + dressing * 0.75, look2.rope);
          });
        };
        // Between two big ships: a tug, a jetty with a party, or a rowing boat
        const side = smallAt(row, i);
        const [sort, turned, place, small1, small2, small3] = rolls(side, 6);
        const sx = x + across * 0.5 + (place - 0.5) * 0.05;
        const sy = water + 0.03;
        const people = forkRand(side);
        const crewed = forkRand(own);
        if (Math.abs(sx) < halfX + 0.35) {
          const smallPaint = paintOf(side);
          if (sort > harbour * 1.15) {
            // A buoy
            pen.at(sx, sy, 0.1, (buoy) => {
              buoy.poly(smallPaint.accent, [[-0.4, 0.1], [0.4, 0.1], [0.16, -0.9], [-0.16, -0.9]]);
              buoy.poly(pale, [[-0.31, -0.25], [0.31, -0.25], [0.24, -0.55], [-0.24, -0.55]], 0);
              buoy.ball(near(look, 48, 0.85), 0, -1.05, 0.17);
            }, (turned - 0.5) * 0.4, false, 0.06);
            wake(sx, sy, 0.1, smallPaint.accent);
          } else if (sort < harbour * 0.5) afloat(TUG, sx, sy, 0.27, turned < 0.5, smallPaint, 0.052 * flagSize, 1, people, 0.9);
          else if (sort < harbour * 0.85) {
            // A jetty with music
            const wood = near(look, 28, look.night ? 0.5 : 0.52);
            const [left, wide, deck] = [sx - 0.19, 0.38, sy - 0.085];
            for (const px of [left + 0.03, sx, left + wide - 0.03]) pen.box(deep(look, wood, 0.3), px - 0.011, deck, 0.022, 0.125, 0.003);
            const poles: Dot[] = [[left + 0.015, deck - 0.235], [left + wide - 0.015, deck - 0.235]];
            for (const [px, py] of poles) {
              pen.box(deep(look, wood, 0.15), px - 0.006, py, 0.012, deck - py, 0.003);
              pen.ball(near(look, 48, 0.86), px, py - 0.012, 0.016);
            }
            pen.box(wood, left, deck - 0.006, wide, 0.026, 0.004);
            for (let k = 1; k < 10; k++) pen.line(deep(look, wood, 0.35), 0.003, [left + (k * wide) / 10, deck - 0.004], [left + (k * wide) / 10, deck + 0.018]);
            for (const [k, px] of [-0.13, -0.062, 0.005, 0.13].entries()) stand(sx + px, deck - 0.006, 0.105 - (k % 3 === 2 ? 0.026 : 0), forkRand(people), false);
            // The big drum
            pen.at(sx + 0.066, deck - 0.036, 0.03, (drum) => {
              drum.ball(smallPaint.accent, 0, 0, 1, 1);
              drum.ball(pale, 0, 0, 0.74, 0.74, 0, 0.04);
              drum.disc(smallPaint.accent, 0, 0, 0.3);
            }, 0, false, 0.13);
            pen.curve(pale, 0.008, [[left - 0.01, sy + 0.036], [sx - 0.08, sy + 0.03], [sx + 0.06, sy + 0.038], [left + wide + 0.01, sy + 0.032]]);
            dress(poles[0], poles[1], 0.05 * flagSize, [row * 3 + 2, i * 8], 0.42 + dressing * 0.75, smallPaint.rope);
          } else {
            // A rowing boat with a string of flags
            pen.line(smallPaint.wood, 0.007, [sx, sy - 0.02], [sx, sy - 0.24]);
            stand(sx - 0.05, sy + 0.028, 0.115, people, true);
            stand(sx + 0.06, sy + 0.028, 0.105, people, false);
            pen.form(smallPaint.hull, (c) => {
              c.moveTo(sx - 0.15, sy - 0.062);
              c.quadraticCurveTo(sx, sy - 0.025, sx + 0.15, sy - 0.066);
              c.quadraticCurveTo(sx + 0.12, sy + 0.035, sx + 0.06, sy + 0.035);
              c.lineTo(sx - 0.07, sy + 0.035);
              c.quadraticCurveTo(sx - 0.13, sy + 0.03, sx - 0.15, sy - 0.062);
            });
            pen.curve(smallPaint.stripe, 0.012, [[sx - 0.138, sy - 0.036], [sx, sy - 0.004], [sx + 0.138, sy - 0.04]]);
            wake(sx, sy, 0.26, smallPaint.hull);
            dress([sx, sy - 0.238], [sx - 0.15, sy - 0.066], 0.05 * flagSize, [row * 3 + 2, i * 8 + 1], 0.42 + dressing * 0.75, smallPaint.rope);
            dress([sx, sy - 0.238], [sx + 0.15, sy - 0.07], 0.05 * flagSize, [row * 3 + 2, i * 8 + 2], 0.42 + dressing * 0.75, smallPaint.rope);
          }
        }
        if (Math.abs(x) < halfX + LENGTH * 0.72) afloat(SHIPS[kind], x, y, LENGTH, flip, paint, 0.075 * flagSize, 0, crewed, 0.35 + harbour * 0.65);
        const [g1, g2] = [extraA, extraB];
        if (g1 < 0.75) gull(x + (flip ? 1 : -1) * (0.42 + g2 * 0.1), water - 0.39 - g1 * 0.06, 0.042, g2, small1 < 0.5);
        if (small2 < 0.55) gull(sx + (small3 - 0.5) * 0.12, water - 0.37 - small2 * 0.1, 0.034, small3, small1 > 0.5);
      }
    }
    ctx.restore();
  },
};
