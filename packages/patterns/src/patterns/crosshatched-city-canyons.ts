import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockHeight', label: 'Block Height', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hatching', label: 'Hatching', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'cityLife', label: 'City Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Hatching: every tone is one to four layers of lines ─────────

/** One layer of lines, `step` apart, which follows a surface */
type Layer = (c: Ctx, step: number) => void;

/** Straight lines through a box, at an angle */
const lines = (x0: number, y0: number, x1: number, y1: number, turn: number): Layer => (c, step) => {
  const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
  const corners: Dot[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const across = corners.map(([x, y]) => -x * dy + y * dx);
  const along = corners.map(([x, y]) => x * dx + y * dy);
  const [a, b] = [Math.min(...along), Math.max(...along)];
  for (let n = Math.ceil(Math.min(...across) / step) * step; n <= Math.max(...across); n += step) {
    c.moveTo(a * dx - n * dy, a * dy + n * dx);
    c.lineTo(b * dx - n * dy, b * dy + n * dx);
  }
};
const FLAT = [0.8, 0, -0.8, Math.PI / 2] as const;
const box = (x0: number, y0: number, x1: number, y1: number, turns: readonly number[] = FLAT) => turns.map((turn) => lines(x0, y0, x1, y1, turn));

/** Rings around an upright drum from x0 to x1 */
const rings = (x0: number, x1: number, y0: number, y1: number, bulge: number): Layer => (c, step) => {
  for (let y = y0 - Math.abs(bulge); y < y1 + Math.abs(bulge); y += step) {
    c.moveTo(x0, y);
    c.quadraticCurveTo((x0 + x1) / 2, y + bulge * 2, x1, y);
  }
};

class Etcher {
  constructor(
    readonly pen: Pen,
    readonly step: number,
    readonly width: number,
    /** Light lines on dark paper: a bright surface gets the most of them */
    readonly night: boolean,
    readonly gain: number,
    readonly ink: string,
    readonly paper: string,
    readonly accent: string,
  ) {}
  with(pen: Pen, size = 1) {
    return new Etcher(pen, this.step / size, this.width / size, this.night, this.gain, this.ink, this.paper, this.accent);
  }
  at(x: number, y: number, size: number, draw: (e: Etcher) => void, turn = 0, mirror = false) {
    this.pen.at(x, y, size, (pen) => draw(this.with(pen, size)), turn, mirror, this.pen.rim / size);
  }
  /** Paper, then lines for a darkness from 0 to 1, then the outline */
  shade(trace: (c: Ctx) => void, dark: number, layers: readonly Layer[], { clear = true, outline = true, ink = this.ink, paper = this.paper } = {}) {
    const { pen, night, gain, step, width } = this;
    if (clear) pen.form(paper, trace, 0);
    const tone = Math.min(1, (night ? 1 - dark * 0.96 : dark) * gain);
    const count = Math.min(layers.length, Math.ceil(tone * 4 - 0.12));
    if (count > 0) {
      const part = tone * 4 - (count - 1);
      pen.clip(trace, () => {
        for (let k = 0; k < count; k++) pen.stroke(ink, width * (0.8 + tone * 0.55), (c) => layers[k](c, step * (k === count - 1 ? 1.75 - Math.min(1, part) * 0.75 : 1)));
      });
    }
    if (outline) pen.stroke(ink, width * 1.5, trace);
  }
  block(x: number, y: number, w: number, h: number, dark: number, options?: Parameters<Etcher['shade']>[3], turns?: readonly number[]) {
    this.shade((c) => c.rect(x, y, w, h), dark, box(x, y, x + w, y + h, turns), options);
  }
  line(...points: Dot[]) {
    this.pen.line(this.ink, this.width * 1.4, ...points);
  }
}

const polygon = (points: readonly Dot[]) => (c: Ctx) => {
  points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  c.closePath();
};

// ── Fronts: `w` wide, `h` high, standing on y = 0 from x = 0 ─────────

/** Rows and columns of openings between x0 and x1, from y0 down to y1 */
function grid(x0: number, x1: number, y0: number, y1: number, cols: number, floor: number, visit: (x: number, y: number, i: number, j: number) => void) {
  const rows = Math.max(1, Math.floor((y1 - y0) / floor + 0.001));
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) visit(mix(x0, x1, (i + 0.5) / cols), y0 + (j + 0.5) * ((y1 - y0) / rows), i, j);
}

/** Dark windows, a few of them lit */
function windows(e: Etcher, x0: number, x1: number, y0: number, y1: number, cols: number, floor: number, w: number, h: number, roll: number, arched = false) {
  const trace = (lit: boolean) => (c: Ctx) => grid(x0, x1, y0, y1, cols, floor, (x, y, i, j) => {
    if (((i * 0.618 + j * 0.377 + roll * 5) % 1 < 0.2) !== lit) return;
    if (arched) {
      c.moveTo(x - w / 2, y + h / 2);
      c.lineTo(x - w / 2, y - h / 2 + w / 2);
      c.arc(x, y - h / 2 + w / 2, w / 2, Math.PI, TAU);
      c.lineTo(x + w / 2, y + h / 2);
      c.closePath();
    } else c.rect(x - w / 2, y - h / 2, w, h);
  });
  e.shade(trace(false), 0.97, box(x0, y0, x1, y1));
  e.pen.form(e.accent, trace(true), 0);
  e.pen.stroke(e.ink, e.width * 1.3, trace(true));
  e.pen.stroke(e.ink, e.width, (c) => grid(x0, x1, y0, y1, cols, floor, (x, y) => {
    c.moveTo(x - w * 0.68, y + h * 0.5 + 0.004);
    c.lineTo(x + w * 0.68, y + h * 0.5 + 0.004);
  }));
}

function shop(e: Etcher, w: number, roll: number) {
  const { pen, accent, paper } = e;
  e.block(0, -0.1, w, 0.1, 0.5);
  e.block(w * 0.08, -0.07, w * 0.5, 0.058, 0.95);
  e.block(w * 0.68, -0.076, w * 0.2, 0.076, 0.8);
  // Striped awning
  const stripes = 8;
  for (let i = 0; i < stripes; i++) {
    const [a, b] = [w * (0.05 + (i / stripes) * 0.56), w * (0.05 + ((i + 1) / stripes) * 0.56)];
    pen.form(i % 2 ? paper : accent, (c) => {
      c.moveTo(a, -0.1);
      c.lineTo(b, -0.1);
      c.lineTo(b - 0.006, -0.066);
      c.quadraticCurveTo((a + b) / 2 - 0.006, -0.054, a - 0.006, -0.066);
      c.closePath();
    }, 0);
  }
  pen.stroke(e.ink, e.width * 1.3, (c) => c.rect(w * 0.05, -0.1, w * 0.56, 0.035));
  if (roll > 0.5) pen.ball(accent, w * 0.78, -0.088, 0.008);
}

function waterTank(e: Etcher, x: number, y: number, size: number) {
  e.at(x, y, size, (one) => {
    for (const s of [-0.36, -0.12, 0.12, 0.36]) one.line([s, 0], [s * 0.94, -0.42]);
    one.line([-0.36, -0.05], [0.12, -0.36]);
    one.line([0.36, -0.05], [-0.12, -0.36]);
    const drum = [rings(-0.42, 0.42, -1.0, -0.4, 0.03), lines(-0.42, -1, 0.42, -0.4, Math.PI / 2), lines(-0.42, -1, 0.42, -0.4, 0.8), lines(-0.42, -1, 0.42, -0.4, -0.8)];
    one.shade((c) => c.rect(-0.42, -1.0, 0.84, 0.62), 0.3, drum);
    one.shade((c) => c.rect(0.08, -1.0, 0.34, 0.62), 0.85, drum, { clear: false, outline: false });
    for (const k of [-0.86, -0.7, -0.54]) one.line([-0.42, k], [0.42, k]);
    one.shade(polygon([[-0.5, -1.0], [0, -1.32], [0.5, -1.0]]), 0.55, [lines(-0.5, -1.32, 0.5, -1, 0.56), lines(-0.5, -1.32, 0.5, -1, -0.56), lines(-0.5, -1.32, 0.5, -1, 1.57)]);
  });
}

interface FrontPlan {
  draw: (e: Etcher, w: number, h: number, roll: number) => void;
  /** Where a pigeon can sit: shares of the width, and how high above the roof line */
  perch: readonly Dot[];
}

const FRONTS: readonly FrontPlan[] = [
  // Brick house with fire stairs and a water tank
  {
    perch: [[0.14, 0.026]],
    draw(e, w, h, roll) {
      waterTank(e, w * 0.7, -h, 0.115);
      e.block(0, -h, w, h, 0.34, undefined, [0, 0.8, -0.8, Math.PI / 2]);
      windows(e, w * 0.02, w * 0.98, -h + 0.04, -0.115, 3, 0.1, w * 0.17, 0.058, roll);
      e.block(-0.012, -h - 0.004, w + 0.024, 0.026, 0.08);
      for (let i = 0; i < 9; i++) e.line([w * (i + 0.5) / 9, -h + 0.022], [w * (i + 0.5) / 9, -h + 0.036]);
      shop(e, w, roll);
      const rows = Math.max(1, Math.floor((h - 0.155) / 0.1 + 0.001));
      const pitch = (h - 0.155) / rows;
      const [x0, x1] = [w * 0.36, w * 0.98];
      const { pen, ink, width } = e;
      for (let j = 0; j < rows; j++) {
        const y = -h + 0.04 + (j + 1) * pitch - 0.012;
        pen.stroke(ink, width * 3.2, (c) => {
          c.moveTo(x0, y);
          c.lineTo(x1, y);
        });
        pen.stroke(ink, width * 1.2, (c) => {
          c.rect(x0, y - 0.034, x1 - x0, 0.034);
          for (let i = 1; i < 9; i++) {
            c.moveTo(mix(x0, x1, i / 9), y - 0.034);
            c.lineTo(mix(x0, x1, i / 9), y);
          }
        });
        if (j === rows - 1) continue;
        const [a, b] = j % 2 ? [x0 + 0.02, x1 - 0.03] : [x1 - 0.02, x0 + 0.03];
        for (const k of [0, 0.014]) pen.line(ink, width * 1.7, [a + k, y], [b + k, y + pitch]);
        pen.stroke(ink, width * 1.1, (c) => {
          for (let i = 1; i < 9; i++) {
            const [x, yy] = [mix(a, b, i / 9), y + (pitch * i) / 9];
            c.moveTo(x, yy);
            c.lineTo(x + 0.014, yy);
          }
        });
      }
    },
  },
  // Stepped tower
  {
    perch: [[0.06, -0.3]],
    draw(e, w, h, roll) {
      const tiers = [[1, 0, 0.6], [0.7, 0.6, 0.84], [0.4, 0.84, 1]];
      const { pen } = e;
      e.line([w / 2, -h], [w / 2, -h - 0.17]);
      e.shade(polygon([[w * 0.44, -h], [w * 0.5, -h - 0.11], [w * 0.56, -h]]), 0.4, box(0, -h - 0.11, w, -h));
      pen.ball(e.accent, w / 2, -h - 0.17, 0.008);
      for (const [wide, low, high] of tiers) {
        const [x, ww, y0, y1] = [(w * (1 - wide)) / 2, w * wide, -h * high, -h * low];
        e.block(x, y0, ww, y1 - y0, 0.12);
        e.shade((c) => c.rect(x + ww * 0.66, y0, ww * 0.34, y1 - y0), 0.62, box(x, y0, x + ww, y1), { clear: false, outline: false });
        const slots = Math.max(2, Math.round(wide * 6));
        const slot = (c: Ctx) => {
          for (let i = 0; i < slots; i++) c.rect(x + ww * ((i + 0.28) / slots), y0 + 0.024, (ww / slots) * 0.44, y1 - y0 - (low === 0 ? 0.13 : 0.03));
        };
        e.shade(slot, 0.92, box(x, y0, x + ww, y1, [0, 0.8, Math.PI / 2, -0.8]));
        e.block(x - 0.006, y0 - 0.008, ww + 0.012, 0.016, 0.05);
      }
      e.shade((c) => {
        c.moveTo(w * 0.36, 0);
        c.lineTo(w * 0.36, -0.06);
        c.arc(w / 2, -0.06, w * 0.14, Math.PI, TAU);
        c.lineTo(w * 0.64, 0);
      }, 0.95, box(0, -0.12, w, 0));
      windows(e, w * 0.02, w * 0.34, -0.09, -0.03, 1, 0.1, w * 0.14, 0.045, roll);
      windows(e, w * 0.66, w * 0.98, -0.09, -0.03, 1, 0.1, w * 0.14, 0.045, roll + 0.3);
    },
  },
  // House with a stepped gable
  {
    perch: [[0.05, 0.0], [0.95, 0.0]],
    draw(e, w, h, roll) {
      const steps = 5;
      const top = 0.15;
      const outline: Dot[] = [[0, 0], [0, -h]];
      for (let i = 1; i <= steps; i++) outline.push([(w * 0.42 * i) / steps, -h - (top * (i - 1)) / steps], [(w * 0.42 * i) / steps, -h - (top * i) / steps]);
      outline.push([w * 0.58, -h - top]);
      for (let i = steps; i >= 1; i--) outline.push([w - (w * 0.42 * i) / steps, -h - (top * (i - 1)) / steps], [w - (w * 0.42 * (i - 1)) / steps, -h - (top * (i - 1)) / steps]);
      outline.push([w, 0]);
      e.shade(polygon(outline), 0.14, box(0, -h - top, w, 0, [0, 0.8, -0.8, Math.PI / 2]));
      e.shade((c) => c.rect(w * 0.78, -h - top, w * 0.22, h + top), 0.55, box(0, -h - top, w, 0, [0, 0.8, -0.8]), { clear: false, outline: false });
      e.pen.stroke(e.ink, e.width * 1.5, polygon(outline));
      e.shade((c) => c.arc(w / 2, -h - top * 0.42, 0.026, 0, TAU), 0.9, box(0, -h - top, w, -h));
      e.line([w / 2, -h - top * 0.86], [w / 2 - 0.05, -h - top * 0.86], [w / 2 - 0.05, -h - top * 0.6]);
      windows(e, w * 0.04, w * 0.96, -h + 0.0, -0.13, 2, 0.115, w * 0.2, 0.07, roll, true);
      // Shutters
      const { pen, accent } = e;
      grid(w * 0.04, w * 0.96, -h, -0.13, 2, 0.115, (x, y) => {
        for (const s of [-1, 1]) {
          pen.box(accent, x + s * w * 0.15 - w * 0.04, y - 0.026, w * 0.08, 0.062, 0, 0.002);
        }
      });
      e.block(w * 0.36, -0.1, w * 0.28, 0.1, 0.85);
      e.line([w * 0.3, -0.1], [w * 0.5, -0.125], [w * 0.7, -0.1]);
      for (let i = 1; i < 4; i++) e.block(w * (0.36 - i * 0.03), -0.03 + i * 0.0075, w * (0.28 + i * 0.06), 0.03 - i * 0.0075, 0.05);
    },
  },
  // Round corner house with a dome
  {
    perch: [[0.04, 0.0]],
    draw(e, w, h, roll) {
      const { pen } = e;
      const round = [rings(0, w, -h, 0, 0.014), lines(0, -h, w, 0, Math.PI / 2), lines(0, -h, w, 0, 0.9), lines(0, -h, w, 0, -0.9)];
      e.shade((c) => c.rect(0, -h, w, h), 0.16, round);
      for (const [x, ww, dark] of [[0, 0.1, 0.4], [0.62, 0.38, 0.5], [0.8, 0.2, 0.9]]) e.shade((c) => c.rect(w * x, -h, w * ww, h), dark, round, { clear: false, outline: false });
      const cols = 5;
      const spots = (c: Ctx) => {
        const rows = Math.floor((h - 0.16) / 0.1);
        for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
          const a = Math.PI * ((i + 0.5) / cols);
          const [x, ww] = [w / 2 - Math.cos(a) * w * 0.48, w * 0.13 * Math.sin(a)];
          const y = -h + 0.05 + j * ((h - 0.16) / rows) + Math.sin(a) * 0.012;
          c.moveTo(x - ww / 2, y + 0.06);
          c.lineTo(x - ww / 2, y + ww / 2);
          c.ellipse(x, y + ww / 2, ww / 2, w * 0.065, 0, Math.PI, TAU);
          c.lineTo(x + ww / 2, y + 0.06);
          c.closePath();
        }
      };
      e.shade(spots, 0.97, box(0, -h, w, 0));
      const dome = (c: Ctx) => {
        c.moveTo(-0.004, -h);
        c.bezierCurveTo(0, -h - w * 0.62, w, -h - w * 0.62, w + 0.004, -h);
        c.closePath();
      };
      const meridians: Layer = (c) => {
        for (let i = 1; i < 8; i++) {
          const x = w * (i / 8);
          c.moveTo(x, -h);
          c.quadraticCurveTo(mix(x, w / 2, 0.1) + (x - w / 2) * 0.35, -h - w * 0.32, w / 2, -h - w * 0.48);
        }
      };
      pen.box(e.accent, w * 0.44, -h - w * 0.62, w * 0.12, w * 0.18, 0.004, 0.003);
      pen.ball(e.accent, w / 2, -h - w * 0.66, 0.011);
      e.shade(dome, 0.35, [meridians, rings(0, w, -h - w * 0.5, -h, 0.018), lines(0, -h - w, w, -h, 0.9)]);
      e.shade((c) => {
        c.moveTo(w * 0.55, -h);
        c.quadraticCurveTo(w * 0.7, -h - w * 0.4, w * 0.56, -h - w * 0.46);
        c.bezierCurveTo(w * 0.8, -h - w * 0.45, w, -h - w * 0.28, w + 0.004, -h);
        c.closePath();
      }, 0.85, [rings(0, w, -h - w * 0.5, -h, 0.018), lines(0, -h - w, w, -h, 0.9), lines(0, -h - w, w, -h, -0.9)], { clear: false, outline: false });
      e.block(-0.01, -h - 0.008, w + 0.02, 0.022, 0.06);
      shop(e, w, roll);
    },
  },
  // Glass tower with a reflection of the sky
  {
    perch: [[0.1, 0.0], [0.86, 0.0]],
    draw(e, w, h, roll) {
      const { pen, ink, width } = e;
      e.block(0, -h, w, h, 0.66);
      pen.clip((c) => c.rect(0, -h, w, h), () => {
        for (let i = -1; i < h / 0.3; i++) {
          const y = -h + i * 0.34 + roll * 0.2;
          e.shade(polygon([[0, y + 0.2], [w, y], [w, y + 0.09], [0, y + 0.29]]), 0.02, box(0, y, w, y + 0.3), { outline: false });
          e.shade(polygon([[0, y + 0.32], [w, y + 0.12], [w, y + 0.14], [0, y + 0.34]]), 0.02, box(0, y, w, y + 0.4), { outline: false });
        }
      });
      pen.stroke(ink, width * 1.4, (c) => {
        c.rect(0, -h, w, h);
        for (let i = 1; i < 5; i++) {
          c.moveTo((w * i) / 5, -h);
          c.lineTo((w * i) / 5, -0.09);
        }
        for (let y = -h + 0.055; y < -0.09; y += 0.055) {
          c.moveTo(0, y);
          c.lineTo(w, y);
        }
      });
      e.block(0, -0.09, w, 0.09, 0.08);
      windows(e, 0, w, -0.085, 0, 3, 0.1, w * 0.22, 0.062, roll);
      e.line([w * 0.22, -h], [w * 0.22, -h - 0.08]);
      e.line([w * 0.3, -h], [w * 0.3, -h - 0.05]);
      e.block(w * 0.46, -h - 0.035, w * 0.36, 0.035, 0.4);
    },
  },
  // Factory with a saw-tooth roof and a chimney
  {
    perch: [[0.9, 0.0]],
    draw(e, w, h, roll) {
      const teeth = 3;
      const stack = 0.24;
      // Smoke
      const puffs: Dot[] = [[w * 0.2, -h - stack - 0.02], [w * 0.3, -h - stack - 0.05], [w * 0.5, -h - stack - 0.062], [w * 0.74, -h - stack - 0.05]];
      for (const [i, [x, y]] of puffs.entries()) e.shade((c) => c.arc(x, y, 0.016 + i * 0.009, 0, TAU), 0.05, box(x - 0.05, y - 0.05, x + 0.05, y + 0.05));
      const drum = [rings(w * 0.12, w * 0.28, -h - stack, -h, 0.006), lines(0, -h - stack, w, -h, Math.PI / 2), lines(0, -h - stack, w, -h, 0.8)];
      const pipe = polygon([[w * 0.14, -h - stack], [w * 0.26, -h - stack], [w * 0.28, -h], [w * 0.12, -h]]);
      e.shade(pipe, 0.25, drum);
      e.shade((c) => c.rect(w * 0.2, -h - stack, w * 0.08, stack), 0.8, drum, { clear: false, outline: false });
      for (const k of [0.02, 0.05]) e.pen.line(e.accent, 0.012, [w * 0.135, -h - stack + k], [w * 0.265, -h - stack + k]);
      const saw: Dot[] = [[0, 0], [0, -h]];
      for (let i = 0; i < teeth; i++) saw.push([(w * i) / teeth, -h - 0.075], [(w * (i + 1)) / teeth, -h]);
      saw.push([w, 0]);
      e.shade(polygon(saw), 0.42, box(0, -h - 0.075, w, 0, [0, -0.8, 0.8, 1.57]));
      for (let i = 0; i < teeth; i++) e.line([(w * i) / teeth, -h], [(w * (i + 1)) / teeth, -h]);
      windows(e, 0, w, -h + 0.025, -0.14, 2, 0.17, w * 0.34, 0.125, roll, true);
      const { pen, ink, width } = e;
      pen.stroke(ink, width, (c) => grid(0, w, -h + 0.025, -0.14, 2, 0.17, (x, y) => {
        for (const k of [-0.33, 0, 0.33]) {
          c.moveTo(x + k * w * 0.34, y - 0.05);
          c.lineTo(x + k * w * 0.34, y + 0.0625);
        }
        for (const k of [-0.015, 0.025]) {
          c.moveTo(x - w * 0.17, y + k);
          c.lineTo(x + w * 0.17, y + k);
        }
      }));
      e.block(w * 0.28, -0.115, w * 0.44, 0.115, 0.2, undefined, [Math.PI / 2, 0.8]);
      e.line([w * 0.5, -0.115], [w * 0.5, 0]);
    },
  },
  // Palace of arches
  {
    perch: [[0.2, 0.05], [0.8, 0.05]],
    draw(e, w, h, roll) {
      const { pen, ink, width } = e;
      e.block(0, -h, w, h, 0.1);
      const floors = Math.max(2, Math.round(h / 0.16));
      const high = h / floors;
      for (let j = 0; j < floors; j++) {
        const cols = j === floors - 1 ? 2 : 3 + ((j + Math.floor(roll * 3)) % 2);
        const [y1, r] = [-h + (j + 1) * high, (w / cols) * 0.33];
        const arches = (c: Ctx) => {
          for (let i = 0; i < cols; i++) {
            const x = (w * (i + 0.5)) / cols;
            c.moveTo(x - r, y1);
            c.lineTo(x - r, y1 - high * 0.78 + r);
            c.arc(x, y1 - high * 0.78 + r, r, Math.PI, TAU);
            c.lineTo(x + r, y1);
            c.closePath();
          }
        };
        e.shade(arches, 0.94, box(0, y1 - high, w, y1, [0.8, -0.8, 0, Math.PI / 2]));
        if (j < floors - 1) pen.stroke(ink, width * 1.2, (c) => {
          c.rect(0, y1 - 0.03, w, 0.03);
          for (let i = 1; i < 14; i++) {
            c.moveTo((w * i) / 14, y1 - 0.03);
            c.lineTo((w * i) / 14, y1);
          }
        });
        e.block(-0.006, y1 - high - 0.006, w + 0.012, 0.014, 0.04);
      }
      e.shade((c) => c.rect(w * 0.88, -h, w * 0.12, h), 0.6, box(0, -h, w, 0), { clear: false, outline: false });
      // Urns on the parapet
      e.block(0, -h - 0.03, w, 0.03, 0.25, undefined, [1.57]);
      for (const x of [0.06, 0.5, 0.94]) {
        pen.ball(e.accent, w * x, -h - 0.055, 0.013, 0.017);
        e.block(w * x - 0.012, -h - 0.042, 0.024, 0.012, 0.1);
      }
    },
  },
  // Balconies with plants and a garden on the roof
  {
    perch: [[0.08, 0.02]],
    draw(e, w, h, roll) {
      const { pen, accent, ink, width } = e;
      const leaf = near(pen.look, 130, 0.42);
      pen.line(near(pen.look, 30, 0.35), 0.008, [w * 0.7, -h], [w * 0.7, -h - 0.075]);
      e.shade((c) => traceSmooth(c, [[-0.02, 0.045], [-0.055, 0.03], [-0.052, 0.0], [-0.066, -0.025], [-0.036, -0.046], [-0.024, -0.075], [0.008, -0.064], [0.04, -0.066], [0.046, -0.034], [0.066, -0.01], [0.044, 0.014], [0.04, 0.044], [0.008, 0.036]].map(([x, y]): Dot => [w * 0.7 + x, -h - 0.105 + y])), 0.3, box(0, -h - 0.16, w, -h), { paper: leaf });
      pen.poly(accent, [[w * 0.2, -h - 0.085], [w * 0.52, -h - 0.085], [w * 0.36, -h - 0.125]], 0.003);
      e.line([w * 0.36, -h - 0.085], [w * 0.36, -h]);
      e.block(0, -h, w, h, 0.26, undefined, [Math.PI / 2, 0.8, -0.8, 0]);
      const rows = Math.max(2, Math.floor((h - 0.03) / 0.125));
      const pitch = (h - 0.03) / rows;
      for (let j = 0; j < rows; j++) for (const side of j % 2 ? [0.06, 0.56] : [0.12, 0.5]) {
        const y = -h + 0.03 + (j + 1) * pitch;
        const [x, ww] = [w * side, w * 0.38];
        e.block(x + ww * 0.2, y - 0.082, ww * 0.6, 0.082, (j + side * 10 + roll * 9) % 3 < 0.8 ? 0.05 : 0.95);
        if (j === rows - 1) continue;
        for (let i = 0; i < 3; i++) if ((i + j + Math.floor(side * 10)) % 3 !== 0) pen.blob(leaf, Array.from({ length: 8 }, (_, k) => on(k % 2 ? 0.018 : 0.011, k * 0.785 + i, x + ww * (0.2 + i * 0.3), y - 0.037)), 0.0025);
        pen.form(e.paper, (c) => c.rect(x, y - 0.03, ww, 0.03), 0);
        pen.stroke(ink, width * 1.2, (c) => {
          c.rect(x, y - 0.03, ww, 0.03);
          for (let i = 1; i < 9; i++) {
            c.moveTo(x + (ww * i) / 9, y - 0.03);
            c.lineTo(x + (ww * i) / 9, y);
          }
        });
        e.block(x - 0.004, y - 0.002, ww + 0.008, 0.009, 0.9);
      }
      e.block(-0.006, -h - 0.004, w + 0.012, 0.016, 0.05);
    },
  },
  // Clock tower
  {
    perch: [],
    draw(e, w, h, roll) {
      const { pen, accent, ink, width } = e;
      const m = w * 0.14;
      e.line([w / 2, -h - 0.2], [w / 2, -h - 0.27]);
      pen.poly(accent, [[w / 2, -h - 0.268], [w / 2 + 0.05, -h - 0.252], [w / 2, -h - 0.236]], 0.002);
      const roofLines = [lines(0, -h - 0.2, w, -h, 0), lines(0, -h - 0.2, w, -h, 1.2), lines(0, -h - 0.2, w, -h, -1.2), lines(0, -h - 0.2, w, -h, 1.57)];
      e.shade(polygon([[m - 0.012, -h], [w / 2, -h - 0.2], [w - m + 0.012, -h]]), 0.35, roofLines);
      e.shade(polygon([[w / 2 + 0.004, -h], [w / 2, -h - 0.2], [w - m + 0.012, -h]]), 0.88, roofLines, { clear: false });
      e.block(m, -h, w - m * 2, h, 0.14, undefined, [0, 0.8, -0.8, 1.57]);
      e.shade((c) => c.rect(w * 0.66, -h, w * 0.34 - m, h), 0.66, box(0, -h, w, 0, [0, 0.8, -0.8]), { clear: false, outline: false });
      const r = (w - m * 2) * 0.36;
      const cy = -h + r + 0.022;
      pen.ball(ink, w / 2, cy, r * 1.14, r * 1.14, 0, 0);
      pen.disc(e.paper, w / 2, cy, r);
      for (let i = 0; i < 12; i++) pen.line(ink, width * 1.4, on(r * 0.78, i * 0.5236, w / 2, cy), on(r * 0.92, i * 0.5236, w / 2, cy));
      pen.line(ink, width * 2.6, [w / 2, cy], on(r * 0.46, roll * TAU, w / 2, cy));
      pen.line(accent, width * 2.2, [w / 2, cy], on(r * 0.74, roll * 75, w / 2, cy));
      const low = cy + r + 0.03;
      e.block(m - 0.01, low, w - m * 2 + 0.02, 0.014, 0.05);
      windows(e, m, w - m, low + 0.02, -0.12, 2, 0.12, w * 0.13, 0.085, roll, true);
      e.block(0, -0.1, w, 0.1, 0.3);
      e.shade((c) => {
        c.moveTo(w * 0.34, 0);
        c.lineTo(w * 0.34, -0.045);
        c.arc(w / 2, -0.045, w * 0.16, Math.PI, TAU);
        c.lineTo(w * 0.66, 0);
      }, 0.95, box(0, -0.1, w, 0));
    },
  },
  // A wedge between two streets: one side in the sun, one in the shade
  {
    perch: [[0.36, 0.028]],
    draw(e, w, h, roll) {
      const edge = w * 0.36;
      const slope = 0.05;
      const at = (side: number, u: number, v: number): Dot => {
        const x = side < 0 ? edge * (1 - u) : mix(edge, w, u);
        const top = -h + slope * u;
        return [x, mix(top, 0, v)];
      };
      for (const side of [-1, 1]) {
        const face = polygon([at(side, 0, 0), at(side, 1, 0), at(side, 1, 1), at(side, 0, 1)]);
        const fan: Layer = (c, step) => {
          const count = Math.round(h / step);
          for (let i = 0; i <= count; i++) {
            c.moveTo(...at(side, 0, i / count));
            c.lineTo(...at(side, 1, i / count));
          }
        };
        const [x0, x1] = side < 0 ? [0, edge] : [edge, w];
        const layers = [fan, lines(x0, -h, x1, 0, Math.PI / 2), lines(x0, -h, x1, 0, side * 0.9), lines(x0, -h, x1, 0, side * -0.9)];
        e.shade(face, side < 0 ? 0.08 : 0.74, layers);
        const rows = Math.max(3, Math.floor((h - 0.1) / 0.085));
        const cols = side < 0 ? 2 : 4;
        const holes = (c: Ctx) => {
          for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
            const [u0, u1] = [(i + 0.26) / cols, (i + 0.76) / cols];
            const [v0, v1] = [(j + 0.32) / (rows + 1.1), (j + 0.9) / (rows + 1.1)];
            polygon([at(side, u0, v0), at(side, u1, v0), at(side, u1, v1), at(side, u0, v1)])(c);
          }
        };
        if (side < 0) e.shade(holes, 0.95, layers);
        else e.shade(holes, 0.02, layers, { paper: roll < 0.5 ? e.accent : e.paper });
        e.shade(polygon([at(side, -0.01, -0.03), at(side, 1.02, -0.03), at(side, 1.02, 0.012), at(side, -0.01, 0.012)]), side < 0 ? 0.02 : 0.4, layers);
      }
      e.pen.line(e.ink, e.width * 2.4, [edge, -h - 0.02], [edge, 0]);
    },
  },
];

// ── Life ─────────

/** A pigeon about one unit long that leans over the edge and looks down to the left */
function drawPigeon(e: Etcher, coat: string) {
  const { pen } = e;
  const { look } = pen;
  const collar = near(look, 150, 0.45);
  const feet = near(look, 10, 0.5);
  for (const x of [-0.02, 0.12]) pen.line(feet, 0.035, [x, -0.2], [x, -0.02], [x - 0.08, 0]);
  e.shade(polygon([[0.3, -0.46], [0.72, -0.5], [0.74, -0.38], [0.3, -0.3]]), 0.75, box(0.3, -0.5, 0.75, -0.3), { paper: coat });
  const body: Dot[] = [[-0.5, -0.36], [-0.42, -0.5], [-0.24, -0.54], [-0.06, -0.62], [0.2, -0.6], [0.42, -0.46], [0.26, -0.24], [0.0, -0.16], [-0.18, -0.2], [-0.3, -0.28], [-0.4, -0.22]];
  const curved: Layer = (c, step) => {
    for (let r = 0.05; r < 0.9; r += step) {
      c.moveTo(-0.2 + r, -0.75);
      c.arc(-0.2, -0.75, r, 0, Math.PI * 0.9);
    }
  };
  e.shade((c) => traceSmooth(c, body), 0.2, [curved, lines(-0.5, -0.65, 0.5, -0.1, 0.9)], { paper: coat });
  e.shade((c) => traceSmooth(c, [[-0.1, -0.5], [0.16, -0.54], [0.46, -0.42], [0.2, -0.28], [-0.06, -0.32]]), 0.66, [lines(-0.2, -0.6, 0.5, -0.2, 0.25), lines(-0.2, -0.6, 0.5, -0.2, 1.1), curved], { paper: coat });
  pen.blob(collar, [[-0.3, -0.53], [-0.2, -0.54], [-0.24, -0.3], [-0.32, -0.27]], 0.012);
  pen.blob(coat, [[-0.5, -0.4], [-0.44, -0.53], [-0.3, -0.52], [-0.28, -0.38], [-0.36, -0.26], [-0.47, -0.26]], 0.022);
  pen.poly(look.ink, [[-0.49, -0.32], [-0.52, -0.14], [-0.42, -0.25]], 0.01);
  pen.ball(e.accent, -0.41, -0.4, 0.045, 0.045, 0, 0.012);
  pen.disc(look.ink, -0.415, -0.39, 0.022);
}

const STAND: Stance = {
  hip: [0, -0.48],
  neck: [0.0, -0.79],
  legs: [[[-0.035, -0.26], [-0.05, -0.036]], [[0.045, -0.26], [0.05, -0.036]]],
  arms: [[[-0.12, -0.64], [-0.1, -0.5]], [[0.13, -0.64], [0.1, -0.5]]],
  face: 1,
};
const WALKING: Stance = {
  hip: [0, -0.48],
  neck: [0.02, -0.79],
  legs: [[[-0.05, -0.27], [-0.15, -0.06]], [[0.08, -0.27], [0.1, -0.036]]],
  arms: [[[-0.1, -0.64], [-0.14, -0.52]], [[0.1, -0.64], [0.19, -0.56]]],
  face: 1,
};
/** One foot before the other on the rope */
const BALANCE: Stance = {
  hip: [0, -0.46],
  neck: [0.0, -0.77],
  legs: [[[-0.05, -0.25], [-0.1, -0.03]], [[0.07, -0.26], [0.07, -0.036]]],
  arms: [[[-0.15, -0.63], [-0.2, -0.54]], [[0.15, -0.63], [0.2, -0.54]]],
  face: 1,
  feet: [0.1, 0.1],
};

function drawCloud(e: Etcher, x: number, y: number, size: number, roll: number, paper: string) {
  e.at(x, y, size, (one) => {
    const puffs: readonly (readonly [number, number, number])[] = roll < 0.5 ? [[-0.62, 0.02, 0.24], [-0.28, -0.14, 0.33], [0.14, -0.2, 0.4], [0.52, -0.04, 0.3], [0.84, 0.06, 0.18]] : [[-0.76, 0.06, 0.18], [-0.44, -0.06, 0.29], [-0.02, -0.22, 0.38], [0.36, -0.1, 0.31], [0.7, 0.03, 0.23]];
    const shape = (c: Ctx) => {
      for (const [px, py, r] of puffs) oval(c, px, py, r);
      c.roundRect(-0.9, 0.0, 1.86, 0.24, 0.12);
    };
    one.pen.stroke(one.ink, one.width * 3, shape);
    one.shade(shape, 0.02, box(-1, -0.7, 1, 0.3), { paper, outline: false });
    // Shade on the undersides, in arcs
    one.pen.clip(shape, () => one.shade((c) => {
      c.moveTo(-1, 0.3);
      c.lineTo(-1, 0.12);
      for (const [px, py, r] of puffs) c.quadraticCurveTo(px, py + r * 0.95, px + r * 0.7, py + r * 0.45);
      c.lineTo(1.1, 0.3);
      c.closePath();
    }, 0.42, [rings(-1, 1, -0.3, 0.3, 0.05), lines(-1, -0.4, 1, 0.3, 0.8)], { clear: false, outline: false }));
    for (const [px, py, r] of puffs.slice(1, 4)) one.pen.arc(one.ink, one.width * 1.3, px, py, r * 0.72, Math.PI * 1.15, Math.PI * 1.55);
  });
}

/** A balloon whose hatching runs around it; `size` is the radius */
function drawBalloon(e: Etcher, x: number, y: number, size: number) {
  e.at(x, y, size, (one) => {
    const skin = (c: Ctx) => traceSmooth(c, [[0, -1], [0.72, -0.72], [1, 0], [0.66, 0.68], [0.2, 1.18], [-0.2, 1.18], [-0.66, 0.68], [-1, 0], [-0.72, -0.72]]);
    const round = [rings(-1.05, 1.05, -1.1, 1.2, 0.12), lines(-1, -1, 1, 1.2, 0.9), lines(-1, -1, 1, 1.2, -0.9)];
    for (const s of [-1, 1]) one.line([s * 0.2, 1.15], [s * 0.16, 1.5]);
    one.shade(skin, 0.18, round);
    one.pen.clip(skin, () => {
      for (const s of [-0.62, 0.0, 0.62]) one.pen.form(one.accent, (c) => c.ellipse(s, 0, 0.17 - Math.abs(s) * 0.06, 1.35, s * -0.1, 0, TAU), 0);
    });
    one.pen.clip(skin, () => one.shade((c) => c.rect(0.3, -1.1, 0.8, 2.4), 0.72, round, { clear: false, outline: false }));
    one.pen.stroke(one.ink, one.width * 1.6, skin);
    one.block(-0.2, 1.48, 0.4, 0.3, 0.6);
  });
}

function oval(c: Ctx, x: number, y: number, r: number) {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
}

/** Washing on a line from `a` to `b`; `size` is the height of a shirt */
function drawWashing(e: Etcher, a: Dot, b: Dot, size: number, hues: readonly string[], roll: number) {
  const { pen } = e;
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const at = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + long * 0.09 * 4 * t * (1 - t)];
  pen.curve(e.ink, e.width * 1.3, Array.from({ length: 9 }, (_, i) => at(i / 8)));
  const count = Math.max(2, Math.floor((long * 0.86) / (size * 1.12)));
  for (let i = 0; i < count; i++) {
    const [x, y] = at(0.07 + ((i + 0.5) / count) * 0.86);
    const kind = Math.floor(roll * 50 + i * 3) % 4;
    const color = hues[(i + Math.floor(roll * 20)) % hues.length];
    e.at(x, y, size, (one) => {
      const shape: Dot[] = kind === 0 ? [[-0.2, 0], [0.2, 0], [0.5, 0.2], [0.38, 0.42], [0.24, 0.3], [0.24, 0.95], [-0.24, 0.95], [-0.24, 0.3], [-0.38, 0.42], [-0.5, 0.2]] : kind === 1 ? [[-0.24, 0], [0.24, 0], [0.32, 1.05], [0.06, 1.05], [0, 0.4], [-0.06, 1.05], [-0.32, 1.05]] : kind === 2 ? [[-0.44, 0], [0.44, 0], [0.42, 0.8], [-0.4, 0.86]] : [[-0.16, 0], [0.16, 0], [0.2, 0.35], [0.42, 1], [-0.42, 1], [-0.2, 0.35]];
      one.shade(polygon(shape), 0.22, [lines(-0.5, 0, 0.5, 1.1, 1.3), lines(-0.5, 0, 0.5, 1.1, 0.2)], { paper: color });
    }, Math.sin(i * 2.1 + roll * 9) * 0.08);
  }
}

// scheme-mode: semantic — bg is the paper, foregrounds become printing inks and thin tints
export const crosshatchedCityCanyons: PatternGenerator = {
  name: 'crosshatched-city-canyons',
  displayName: 'Crosshatched City Canyons',
  description:
    'Deep city streets etched in layers of cross-hatching: stepped towers, brick houses with fire stairs, domes, water tanks and glass fronts around street canyons seen from above and below, with a tram, washing lines, clouds, a tightrope walker and pigeons.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const blockHeight = getParam(options, paramDefs, 'blockHeight');
    const hatching = getParam(options, paramDefs, 'hatching');
    const cityLife = getParam(options, paramDefs, 'cityLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstFront, firstInk, firstView, firstEnd] = rolls(forkRand(rand), 6);
    const frontAt = forkPlaces(rand);
    const streetAt = forkPlaces(rand);
    const lifeAt = forkPlaces(rand);
    const cloudAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0032);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights;
    const line = night ? pale : ink;
    const step = Math.max(0.0104 - hatching * 0.0042, 3.1 / unit);
    const thin = Math.max(0.0021, 0.9 / unit);
    /** Every house is printed with its own ink on its own tint */
    const etcherOf = (roll: number, tint: number) => {
      const hue = colors[wrap(Math.floor(roll * 97), colors.length)];
      const own = night ? light(look, hue, 0.3) : deep(look, hue, 0.5);
      const paper = look.single ? bg : lerpColor(bg, hue, tint);
      return new Etcher(pen, step, thin, night, 0.62 + hatching * 0.62, look.single || (roll * 31) % 1 < 0.35 ? line : distinct(paper, [own, line], 150), paper, distinct(paper, [colors[wrap(Math.floor(roll * 97) + 1, colors.length)], ...colors, line], 100));
    };

    const pitch = 0.86;
    const down = 0.42 + 0.62 * blockHeight;
    const offY = -down / 2 + (slideY - 0.5) * 0.14;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) {
      const top = offY + row * down;
      if (top - 0.2 > halfY || top + down + 0.1 < -halfY) continue;
      const ground = top + down - 0.05;
      const shift = (slideX - 0.5) * pitch + wrap(row, 2) * pitch * 0.5;
      const skyRoll = (firstInk + row * 0.377 + 9) % 1;
      const heaven = etcherOf(skyRoll, night ? 0.1 : 0.14);
      heaven.shade((c) => c.rect(-halfX, top, halfX * 2, down), 0.13, [lines(-halfX, top, halfX, top + down, 0)], { outline: false, ink: lerpColor(heaven.paper, heaven.ink, 0.42) });

      const [from, to] = [Math.floor((-halfX - shift) / pitch) - 1, Math.ceil((halfX - shift) / pitch) + 1];
      // High above the roofs: clouds, and now and then a balloon
      for (let col = from; col <= to; col++) for (const k of [0, 1]) {
        const [there, dx, dy, size, roll, ride] = rolls(cloudAt(row, col, k + 1), 6);
        const [x, y] = [shift + (col + (k + 0.15 + dx * 0.7) / 2) * pitch, top + 0.1 + dy * 0.12];
        if (there < 0.22 && ride < 0.3 + cityLife * 0.7) drawBalloon(etcherOf(roll, night ? 0.24 : 0.36), x, y + 0.02, 0.085 + size * 0.02);
        else if (there < 0.8) drawCloud(heaven, x, y, 0.1 + size * 0.05, roll, light(look, heaven.paper, night ? 0.1 : 0.5));
      }
      const fronts = Array.from({ length: to - from + 2 }, (_, i) => {
        const col = from + i;
        const [wideRoll, highRoll, kindRoll, inkRoll, roll, bird, bird2] = rolls(frontAt(row, col), 7);
        const serial = col + row * 4;
        const kind = wrap(serial * 3 + Math.floor(firstFront * FRONTS.length) + Math.floor(kindRoll * 2), FRONTS.length);
        const w = 0.3 + wideRoll * 0.08;
        const middle = shift + col * pitch;
        const h = (0.56 + highRoll * 0.16) * blockHeight + 0.06;
        /** How high the wall beside the street is */
        const eaves = kind === 1 ? h * 0.6 : kind === 8 ? 0.1 : kind === 9 ? h - 0.05 : h;
        return { kind, w, x0: middle - w / 2, x1: middle + w / 2, h, eaves, inkRoll: (inkRoll * 0.5 + serial * 0.618 + 90) % 1, roll, bird, bird2 };
      });

      for (let i = 0; i < fronts.length - 1; i++) {
        const [left, right] = [fronts[i], fronts[i + 1]];
        const [xl, xr] = [left.x1, right.x0];
        if (xl > halfX + 0.02 || xr < -halfX - 0.02) continue;
        const [vxRoll, ropeRoll, tramRoll, wash1, wash2, cloudRoll, endRoll, walker, tint] = rolls(streetAt(row, from + i), 9);
        // The eye hangs over the roofs, floats half way up or stands on the pavement
        const view = wrap(from + i + row * 2 + Math.floor(firstView * 3), 3);
        const vx = mix(xl, xr, 0.36 + vxRoll * 0.28);
        const vy = ground - [0.86, 0.12, 0.46][view] * Math.min(left.h, right.h);
        const at = (x: number, y: number, z: number): Dot => [vx + (x - vx) / z, vy + (y - vy) / z];
        const life = rolls(lifeAt(row, from + i), 30);
        const [cl, cr] = [Math.max(xl, -halfX - 0.05), Math.min(xr, halfX + 0.05)];

        pen.clip((c) => c.rect(cl - 0.12, top - 0.1, cr - cl + 0.24, ground - top + 0.1), () => {
          const air = etcherOf((skyRoll + 0.2) % 1, night ? 0.1 : 0.14);
          // What closes the street: a sun, a bridge, a mountain or a domed hall
          const end = 5.2;
          const [ex, ey] = at(vx, ground, end);
          const kind = wrap(from + i + row + Math.floor(firstEnd * 4), 4);
          const far = etcherOf(endRoll, night ? 0.24 : 0.3);
          if (kind === 0) {
            const r = 0.075 + endRoll * 0.02;
            pen.stroke(far.ink, thin * 1.4, (c) => {
              for (let k = 0; k < 28; k++) {
                c.moveTo(...on(r * 1.2, (k / 28) * TAU, ex, ey - 0.13));
                c.lineTo(...on(r * (k % 2 ? 1.65 : 1.45), (k / 28) * TAU, ex, ey - 0.13));
              }
            });
            pen.ball(far.accent, ex, ey - 0.13, r);
          } else if (kind === 1) {
            for (const s of [-1, 1]) far.block(ex + s * 0.045 - 0.012, ey - 0.23, 0.024, 0.23, 0.5);
            for (const y of [0.22, 0.14, 0.05]) far.block(ex - 0.045, ey - y, 0.09, 0.014, 0.3);
            pen.stroke(far.ink, thin * 1.4, (c) => {
              for (const s of [-1, 1]) for (let k = 0; k < 6; k++) {
                c.moveTo(ex + s * 0.05, ey - 0.225 + k * 0.012);
                c.lineTo(ex + s * (0.1 + k * 0.05), ey - 0.03);
              }
            });
          } else if (kind === 2) {
            const peak: Dot = [ex + 0.01, ey - 0.27];
            far.shade(polygon([[ex - 0.2, ey], peak, [ex + 0.22, ey]]), 0.12, box(ex - 0.2, ey - 0.27, ex + 0.22, ey));
            far.shade(polygon([peak, [ex + 0.05, ey - 0.14], [ex + 0.02, ey - 0.07], [ex + 0.06, ey], [ex + 0.22, ey]]), 0.75, box(ex - 0.2, ey - 0.27, ex + 0.22, ey, [1.0, -0.8, 0]), { clear: false });
            pen.poly(pale, [peak, [ex + 0.035, ey - 0.215], [ex + 0.012, ey - 0.195], [ex - 0.01, ey - 0.212], [ex - 0.03, ey - 0.205]], 0.002);
          } else {
            far.block(ex - 0.07, ey - 0.1, 0.14, 0.1, 0.25);
            far.shade((c) => {
              c.moveTo(ex - 0.055, ey - 0.1);
              c.bezierCurveTo(ex - 0.055, ey - 0.2, ex + 0.055, ey - 0.2, ex + 0.055, ey - 0.1);
            }, 0.5, [rings(ex - 0.055, ex + 0.055, ey - 0.2, ey - 0.1, 0.008), lines(ex - 0.06, ey - 0.2, ex + 0.06, ey - 0.1, 0.9)]);
            pen.line(far.ink, thin * 1.6, [ex, ey - 0.175], [ex, ey - 0.23]);
            windows(far, ex - 0.065, ex + 0.065, ey - 0.09, ey - 0.005, 4, 0.1, 0.014, 0.055, endRoll, true);
          }

          // The street, half of it in shade
          const road = etcherOf(tint, night ? 0.12 : 0.2);
          const toEye: Layer = (c, gap) => {
            const count = Math.round((xr - xl) / gap / 1.6);
            for (let k = 0; k <= count; k++) {
              c.moveTo(...at(mix(xl, xr, k / count), ground, 1));
              c.lineTo(...at(mix(xl, xr, k / count), ground, end));
            }
          };
          const floorLayers = [lines(xl, ey, xr, ground, 0), lines(xl, ey, xr, ground, 0.5), toEye, lines(xl, ey, xr, ground, -0.5)];
          road.shade(polygon([at(xl, ground, 1), at(xr, ground, 1), at(xr, ground, end), at(xl, ground, end)]), 0.06, floorLayers);
          road.shade(polygon([at(xl, ground, 1), at(mix(xl, xr, 0.5), ground, 1), at(mix(xl, xr, 0.44), ground, end), at(xl, ground, end)]), 0.72, floorLayers, { clear: false, outline: false });
          for (const s of [0.42, 0.5, 0.62, 0.7]) pen.line(road.ink, thin * 1.6, at(mix(xl, xr, s), ground, 1), at(mix(xl, xr, s), ground, end));
          for (const s of [0.1, 0.9]) pen.line(road.ink, thin * 1.4, at(mix(xl, xr, s), ground, 1), at(mix(xl, xr, s), ground, end));

          // Houses along both sides, from the far end to the front
          const depth = [1, 1.32, 1.8, 2.5, 3.6, end];
          for (let k = depth.length - 2; k >= 0; k--) for (const side of [-1, 1]) {
            const [z0, z1] = [depth[k], depth[k + 1]];
            const front = side < 0 ? left : right;
            const x = side < 0 ? xl : xr;
            const rollA = life[k * 2 + (side < 0 ? 0 : 1)];
            const house = k === 0 ? etcherOf(front.inkRoll, night ? 0.16 : 0.24) : etcherOf((rollA * 3.7) % 1, night ? 0.16 : 0.24);
            const roofY = k === 0 ? ground - front.eaves : ground - (0.34 + rollA * 0.4) * blockHeight - 0.05;
            const outer = x + side * 0.2;
            const dark = side < 0 ? 0.86 : 0.1;
            const [f0, f1] = [at(outer, roofY, z0), at(x, ground, z0)];
            const [bx0, bx1] = [Math.min(f0[0], f1[0]), Math.max(f0[0], f1[0])];
            if (k > 0) {
              // Its front looks over the lower house before it
              house.shade((c) => c.rect(bx0, f0[1], bx1 - bx0, f1[1] - f0[1]), 0.36, box(bx0, f0[1], bx1, f1[1]));
              if (roofY > vy) house.shade(polygon([at(outer, roofY, z0), at(x, roofY, z0), at(x, roofY, z1), at(outer, roofY, z1)]), 0.04, box(bx0, vy, bx1, f0[1], [0]));
            }
            const wall = polygon([at(x, roofY, z0), at(x, roofY, z1), at(x, ground, z1), at(x, ground, z0)]);
            const [near0, far0] = [at(x, roofY, z0), at(x, roofY, z1)];
            const [x0, x1] = [Math.min(near0[0], far0[0]), Math.max(near0[0], far0[0])];
            const [y0, y1] = [Math.min(near0[1], far0[1]), at(x, ground, z0)[1]];
            const fan: Layer = (c, gap) => {
              const count = Math.max(2, Math.round((ground - roofY) / ((z0 + z1) / 2) / gap));
              for (let n = 0; n <= count; n++) {
                const y = mix(roofY, ground, n / count);
                c.moveTo(...at(x, y, z0));
                c.lineTo(...at(x, y, z1));
              }
            };
            const layers = [fan, lines(x0, y0, x1, y1, Math.PI / 2), lines(x0, y0, x1, y1, 0.85), lines(x0, y0, x1, y1, -0.85)];
            house.shade(wall, dark, layers);
            // The houses across the street throw their shadow
            if (side > 0) house.shade(polygon([at(x, ground - 0.2 - rollA * 0.12, z0), at(x, ground - 0.2 - rollA * 0.12, z1), at(x, ground, z1), at(x, ground, z0)]), 0.62, layers, { clear: false, outline: false });
            const floors = Math.max(2, Math.floor((ground - roofY - 0.09) / 0.095));
            const cols = k < 1 ? 2 : k < 3 ? 3 : 2;
            if (0.05 / z0 > 5 / unit) for (const lit of [false, true]) {
              const holes = (c: Ctx) => {
                for (let j = 0; j < floors; j++) for (let n = 0; n < cols; n++) {
                  if (((n * 0.618 + j * 0.377 + rollA * 5) % 1 < (side < 0 ? 0.45 : 0.16)) !== lit) continue;
                  const [za, zb] = [mix(z0, z1, (n + 0.24) / cols), mix(z0, z1, (n + 0.76) / cols)];
                  const y = roofY + 0.05 + j * ((ground - roofY - 0.09) / floors);
                  polygon([at(x, y, za), at(x, y, zb), at(x, y + 0.055, zb), at(x, y + 0.055, za)])(c);
                }
              };
              if (lit) {
                pen.form(house.accent, holes, 0);
                pen.stroke(house.ink, thin * 1.2, holes);
              } else house.shade(holes, side < 0 ? 0.04 : 0.95, layers);
            }
            // Cornice
            pen.line(house.ink, Math.max(thin * 1.6, 0.007 / z0), at(x, roofY, z0), at(x, roofY, z1));
          }

          // A tram and people
          const hue = etcherOf((tramRoll * 7) % 1, 0.75);
          const hues = colors.map((color) => distinct(air.paper, [color, line], 60));
          if (tramRoll < 0.35 + cityLife * 0.5) {
            const z = 1.5 + tramRoll * 0.9;
            const [x0, x1] = [mix(xl, xr, 0.39), mix(xl, xr, 0.73)];
            const [y0, zb] = [ground - 0.17, z + 1.1];
            const car = distinct(road.paper, [hue.accent, ...colors, line], 110);
            if (y0 > vy) hue.shade(polygon([at(x0, y0, z), at(x1, y0, z), at(x1, y0, zb), at(x0, y0, zb)]), 0.12, [toEye], { paper: light(look, car, 0.45) });
            const sideX = x1 < vx ? x1 : x0 > vx ? x0 : undefined;
            if (sideX !== undefined) hue.shade(polygon([at(sideX, y0, z), at(sideX, y0, zb), at(sideX, ground - 0.01, zb), at(sideX, ground - 0.01, z)]), 0.7, box(xl, y0 - 0.2, xr, ground), { paper: car });
            const [[a, b], [c1, d]] = [at(x0, y0, z), at(x1, ground - 0.008, z)];
            const [w, h] = [c1 - a, d - b];
            pen.box(car, a, b, w, h, w * 0.09, 0.004);
            hue.shade((c) => c.rect(a + w * 0.1, b + h * 0.16, w * 0.8, h * 0.34), 0.92, box(a, b, c1, d), { paper: pale });
            pen.flat(pale, a + w * 0.3, b + h * 0.03, w * 0.4, h * 0.09, 0.004);
            pen.line(hue.ink, thin * 1.4, [a + w * 0.5, b + h * 0.16], [a + w * 0.5, b + h * 0.5]);
            pen.line(pale, w * 0.045, [a + w * 0.06, b + h * 0.6], [c1 - w * 0.06, b + h * 0.6]);
            for (const s of [0.22, 0.78]) pen.ball(light(look, near(look, 48, 0.8), 0.3), a + w * s, b + h * 0.78, w * 0.075, undefined, 0, 0.0025);
            pen.line(line, thin * 1.5, [a + w * 0.5, b], at(mix(xl, xr, 0.56), ground - 0.27, z));
            pen.line(line, thin * 1.2, at(mix(xl, xr, 0.56), ground - 0.27, 1), at(mix(xl, xr, 0.56), ground - 0.27, end));
          }
          for (let k = 0; k < 7; k++) {
            if (life[12 + k] > 0.25 + cityLife * 0.65) continue;
            const z = 1.08 + ((life[12 + k] * 13) % 1) * 1.6;
            const place = [0.05, 0.94, 0.2, 0.84, 0.3, 0.97, 0.1][k];
            const [px, py] = at(mix(xl, xr, place), ground, z);
            if (0.09 / z < 8 / unit) continue;
            pen.at(px, py, 0.09 / z, (one) => drawPerson(one, dress(life[12 + k], road.paper), k % 2 ? WALKING : STAND), 0, k % 3 === 0, 0.03);
          }

          // Washing between the houses, clouds that have come down
          const lines1 = [[wash1, 1.12, 0.64], [wash2, 1.62, 0.5], [(wash1 * 7) % 1, 2.2, 0.36]] as const;
          for (const [roll, z, share] of [...lines1].reverse()) {
            if (roll > 0.3 + cityLife * 0.6) continue;
            const y = ground - share * Math.min(left.h, right.h) - roll * 0.05;
            drawWashing(air, at(xl, y, z), at(xr, y + (roll - 0.4) * 0.06, z), Math.max(0.062 / z, 9 / unit), hues, roll);
          }
          if (cloudRoll < 0.7) {
            const [px, py] = at(mix(xl, xr, 0.2 + cloudRoll * 0.8), ground - Math.min(left.h, right.h) * 0.98, 1.5);
            drawCloud(air, px, py, 0.095, (cloudRoll * 9) % 1, light(look, air.paper, night ? 0.12 : 0.6));
          }
        });

        // The tightrope from roof to roof
        if (walker < 0.25 + cityLife * 0.6 && Math.abs(left.eaves - right.eaves) < 0.17) {
          const rise = Math.max(left.eaves, right.eaves) + 0.015;
          const [a, b]: [Dot, Dot] = [[xl - 0.02, ground - rise], [xr + 0.02, ground - rise]];
          const t = 0.35 + ropeRoll * 0.3;
          const spot: Dot = [mix(a[0], b[0], t), a[1] + 0.03];
          for (const [post, y] of [[a, ground - left.eaves], [b, ground - right.eaves]] as const) pen.line(line, 0.007, [post[0], y + 0.02], [post[0], post[1] - 0.012]);
          pen.line(line, 0.005, a, spot, b);
          pen.at(spot[0], spot[1], 0.135, (one) => {
            const wear = dress(walker, heaven.paper);
            drawPerson(one, wear, BALANCE);
            one.curve(near(look, 34, 0.5), 0.022, [[-0.72, -0.42], [-0.2, -0.545], [0.2, -0.545], [0.72, -0.42]]);
            for (const s of [-1, 1]) one.ball(wear.skin, s * 0.2, -0.545, 0.024);
          }, 0, ropeRoll > 0.5, 0.022);
        }
      }

      // Fronts
      for (const { kind, w, x0, x1, h, inkRoll, roll, bird, bird2 } of fronts) {
        if (x0 > halfX + 0.05 || x1 < -halfX - 0.05) continue;
        const e = etcherOf(inkRoll, night ? 0.16 : 0.24);
        e.at(x0, ground, 1, (one) => FRONTS[kind].draw(one, w, h, roll));
        // Pigeons that wonder what the people down there are doing
        for (const [i, [px, rise]] of FRONTS[kind].perch.entries()) {
          if ((i ? bird2 : bird) > 0.2 + cityLife * 0.65) continue;
          const coat = distinct(heaven.paper, [[light(look, near(look, 215, 0.6), 0.2), pale, near(look, 215, 0.45)][Math.floor(bird * 9) % 3], line], 45);
          const flip = px > 0.5;
          const base = kind === 1 ? ground - h * 0.6 : ground - h - rise;
          e.at(x0 + w * px + (flip ? -0.02 : 0.02), base, 0.105 + ((bird * 7) % 1) * 0.03, (one) => drawPigeon(one, coat), 0, flip);
        }
      }

      // Pavement
      const walk = etcherOf((skyRoll + 0.5) % 1, night ? 0.14 : 0.2);
      walk.shade((c) => c.rect(-halfX - 0.01, ground, halfX * 2 + 0.02, 0.09), 0.1, [lines(-halfX, ground, halfX, ground + 0.09, 0)]);
      const stride = 0.115;
      for (let col = Math.floor((-halfX - shift) / stride) - 1; col * stride + shift < halfX + stride; col++) {
        const [there, dx, roll, pose, kid] = rolls(cloudAt(row, col + 1000), 5);
        if (there > 0.15 + cityLife * 0.55) continue;
        pen.at(shift + (col + dx) * stride, ground + 0.022, kid < 0.25 ? 0.075 : 0.11, (one) => drawPerson(one, dress(roll, walk.paper), pose < 0.6 ? WALKING : STAND), 0, dx < 0.5, 0.026);
      }
      // A bank of clouds hides where the next roofs begin
      const bank = 0.17;
      for (let col = Math.floor((-halfX - shift) / bank) - 1; col * bank + shift < halfX + bank; col++) {
        const [dx, dy, size, roll] = rolls(cloudAt(row, col), 4);
        drawCloud(heaven, shift + (col + dx * 0.5) * bank, top + down + 0.028 + dy * 0.018, 0.1 + size * 0.03, roll, night ? lerpColor(bg, heaven.paper, 0.4) : light(look, heaven.paper, 0.6));
      }
    }
    ctx.restore();

    function dress(roll: number, ground: string): Wear {
      const at = (k: number) => (roll * 97 + k * 0.377) % 1;
      const skin = pick(look.skins, at(1));
      const turn = Math.floor(at(2) * colors.length);
      const cloth = [...colors.slice(turn), ...colors.slice(0, turn), pale, ink];
      const upper = distinct(skin, [...cloth.filter((color) => apart(ground, color) >= 80), ink, pale], 95);
      return { skin, hair: pick(look.hairs, at(3)), top: upper, low: distinct(upper, [pick([ink, deep(look, colors[turn], 0.5), near(look, 220, 0.3)], at(4)), ink, pale], 70), trim: distinct(upper, [pale, ink], 90), shoe: ink, skirt: at(5) < 0.4, style: Math.floor(at(6) * 8) };
    }
  },
};
