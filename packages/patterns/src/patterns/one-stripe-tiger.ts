import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tigerSize', label: 'Tiger Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripeLoops', label: 'Stripe Loops', min: 3, max: 7, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Mice ─────────

interface MouseWear {
  fur: string;
  belly: string;
  pink: string;
  top: string;
  extra: string;
  style: number;
}

interface MousePose {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  nod?: number;
  tail?: readonly Dot[];
  asleep?: boolean;
}

function mouseWear(look: Look, dress: number, colors: readonly string[]): MouseWear {
  const [furRoll, topRoll, extraRoll, style] = rolls(forkRand(() => dress), 4);
  const furs = look.single ? [0.92, 0.62, 0.36].map((level) => toned(look, look.brights[0], level)) : hasWarmth(look.brights) ? ['#cfc6ba', '#a58d78', '#8b8a90', '#e9dcc6', '#7a5a48'] : [0.86, 0.6, 0.4].map((level) => lerpColor(look.ink, look.pale, level));
  const fur = pick(furs, furRoll);
  const top = distinct(fur, [toned(look, pick(colors, topRoll), 0.44), toned(look, pick(colors, topRoll + 0.37), 0.4), look.pale, look.ink], 95);
  return {
    fur,
    belly: light(look, fur, 0.55),
    pink: look.single ? light(look, fur, 0.45) : lerpColor(near(look, 355, 0.68), look.pale, 0.2),
    top,
    extra: distinct(top, [toned(look, pick(colors, extraRoll), 0.6), look.pale, toned(look, pick(colors, extraRoll + 0.5), 0.4)], 95),
    style: Math.floor(style * 6),
  };
}

function mouseHead(pen: Pen, wear: MouseWear, asleep = false) {
  const { fur, pink, extra, style } = wear;
  const ink = pen.look.ink;
  pen.ball(deep(pen.look, fur, 0.18), 0.02, -0.2, 0.115, 0.12);
  pen.disc(deep(pen.look, pink, 0.2), 0.03, -0.19, 0.07, 0.075);
  pen.blob(fur, [[-0.17, 0], [-0.09, -0.15], [0.08, -0.13], [0.2, -0.03], [0.28, 0.05], [0.2, 0.11], [0.04, 0.15], [-0.11, 0.12]]);
  pen.disc(wear.belly, 0.13, 0.075, 0.09, 0.05, 0.1);
  pen.ball(fur, -0.12, -0.15, 0.135, 0.14);
  pen.disc(pink, -0.11, -0.14, 0.085, 0.09);
  pen.ball(pink, 0.275, 0.035, 0.036, 0.032);
  if (asleep) pen.arc(ink, 0.022, 0.09, -0.02, 0.035, 0.2, 2.9);
  else {
    pen.disc(ink, 0.095, -0.025, 0.031, 0.036);
    pen.disc(pen.look.pale, 0.105, -0.038, 0.01);
  }
  pen.arc(ink, 0.016, 0.17, 0.06, 0.05, 0.5, 2.2);
  pen.line(ink, 0.008, [0.2, 0.05], [0.33, 0.12]);
  pen.line(ink, 0.008, [0.2, 0.065], [0.3, 0.17]);
  if (style === 1) { // A thimble makes a good helmet
    pen.poly(lerpColor(ink, pen.look.pale, 0.7), [[-0.06, -0.13], [-0.03, -0.32], [0.09, -0.31], [0.13, -0.09]]);
    pen.line(lerpColor(ink, pen.look.pale, 0.4), 0.018, [-0.06, -0.14], [0.13, -0.1]);
    for (const [x, y] of [[0, -0.26], [0.05, -0.25], [0.01, -0.2], [0.07, -0.19]]) pen.disc(lerpColor(ink, pen.look.pale, 0.4), x, y, 0.01);
  } else if (style === 2) { // Knitted cap
    pen.form(extra, (c) => {
      c.moveTo(-0.07, -0.12);
      c.quadraticCurveTo(-0.02, -0.32, 0.07, -0.26);
      c.quadraticCurveTo(0.16, -0.2, 0.15, -0.07);
      c.closePath();
    });
    pen.ball(pen.look.pale, 0.05, -0.29, 0.042);
  } else if (style === 3) { // Spectacles
    pen.disc(withAlpha(near(pen.look, 205, 0.75), 0.45), 0.1, -0.025, 0.062);
    pen.stroke(ink, 0.017, (c) => c.arc(0.1, -0.025, 0.062, 0, TAU));
    pen.line(ink, 0.015, [0.04, -0.03], [-0.05, -0.05]);
  } else if (style === 4) { // Bow
    pen.poly(extra, [[-0.02, -0.17], [-0.1, -0.28], [-0.14, -0.17]]);
    pen.poly(extra, [[-0.02, -0.17], [0.08, -0.27], [0.1, -0.15]]);
    pen.ball(extra, -0.02, -0.18, 0.03);
  }
}

function drawMouse(pen: Pen, wear: MouseWear, pose: MousePose) {
  const { fur, top, pink, belly } = wear;
  const { hip, neck, hands, feet, nod = 0, asleep } = pose;
  const back = deep(pen.look, fur, 0.2);
  pen.limb(pink, pose.tail ?? [[hip[0] - 0.12, hip[1] + 0.06], [hip[0] - 0.34, hip[1] + 0.12], [hip[0] - 0.42, hip[1] - 0.12], [hip[0] - 0.56, hip[1] - 0.16]], [0.026, 0.022, 0.018, 0.01]);
  const leg = (foot: Dot, color: string) => {
    pen.limb(color, [[hip[0], hip[1] + 0.06], elbow(hip, foot, 0.19, 0.19, -1), [foot[0], foot[1] - 0.04]], [0.085, 0.07, 0.04]);
    pen.ball(pink, foot[0] + 0.045, foot[1] - 0.03, 0.09, 0.035);
  };
  const shoulder: Dot = [neck[0], neck[1] + 0.09];
  const arm = (hand: Dot, sleeve: string, paw: string) => {
    const bend = elbow(shoulder, hand, 0.21, 0.21, 1);
    pen.limb(sleeve, [shoulder, bend, [mix(bend[0], hand[0], 0.7), mix(bend[1], hand[1], 0.7)]], [0.055, 0.05, 0.045]);
    pen.ball(paw, hand[0], hand[1], 0.045);
  };
  leg(feet[1], back);
  arm(hands[1], deep(pen.look, top, 0.25), back);
  const middle: Dot = [mix(hip[0], neck[0], 0.5) - 0.02, mix(hip[1], neck[1], 0.5)];
  pen.limb(fur, [hip, middle, neck], [0.17, 0.16, 0.08]);
  pen.limb(top, [[mix(hip[0], middle[0], 0.35), mix(hip[1], middle[1], 0.35)], middle, [neck[0], neck[1] + 0.03]], [0.168, 0.155, 0.095]);
  if (wear.style % 2) pen.limb(wear.extra, [[mix(hip[0], middle[0], 0.35) - 0.1, mix(hip[1], middle[1], 0.35)], [mix(hip[0], middle[0], 0.35) + 0.12, mix(hip[1], middle[1], 0.35) + 0.01]], [0.03, 0.03], 0);
  else pen.limb(wear.extra, [[neck[0] - 0.09, neck[1] + 0.03], [neck[0] + 0.02, neck[1] + 0.05], [neck[0] + 0.1, neck[1] + 0.02]], [0.034, 0.04, 0.034]);
  leg(feet[0], fur);
  pen.at(neck[0] + 0.02, neck[1] - 0.1, 1, (head) => mouseHead(head, wear, asleep), nod);
  arm(hands[0], top, belly);
}

// ── Birds ─────────

/** Looks to the right and stands on y = 0, one unit high */
function bird(pen: Pen, { base, wing, beak, kind = 'pigeon', mood = 'awake' }: { base: string; wing: string; beak: string; kind?: 'pigeon' | 'gull' | 'hen'; mood?: 'awake' | 'sleep' }) {
  const { look } = pen;
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.3], [x, -0.02], [x + 0.12, 0]);
  if (kind === 'hen') pen.blob(wing, [[-0.4, -0.5], [-0.85, -1.02], [-0.6, -1.05], [-0.5, -0.92], [-0.3, -0.96], [-0.1, -0.6]]);
  else pen.poly(wing, [[-0.3, -0.52], [-0.92, -0.34], [-0.86, -0.24], [-0.2, -0.28]]);
  const body: Dot[] = [[0.4, -0.96], [0.56, -0.78], [0.46, -0.46], [0.16, -0.24], [-0.24, -0.26], [-0.5, -0.5], [-0.1, -0.64], [0.12, -0.84], [0.2, -0.95]];
  pen.blob(base, body);
  pen.blob(wing, [[0.1, -0.58], [0.12, -0.4], [-0.2, -0.32], [-0.62, -0.44], [-0.3, -0.58]]);
  pen.poly(beak, [[0.53, -0.88], [0.76, -0.78], [0.52, -0.72]]);
  if (kind === 'hen') {
    for (const x of [0.22, 0.34, 0.46]) pen.ball(near(look, 4, 0.5), x, -0.99, 0.08);
    pen.ball(near(look, 4, 0.5), 0.54, -0.64, 0.06, 0.09);
  }
  const eye = distinct(base, [look.ink, look.pale], 95);
  if (mood === 'sleep') pen.arc(eye, 0.035, 0.4, -0.84, 0.06, 0.1, Math.PI);
  else pen.disc(eye, 0.4, -0.82, 0.045);
}

// ── Tigers ─────────

/** Every tiger looks to the right, stands on y = 0 and is about 1.3 long */
interface Tiger {
  body: readonly Dot[];
  /** Far legs first, then the near ones */
  legs: readonly (readonly Dot[])[];
  head: Dot;
  nod: number;
  /** Where the line enters, along the tail to its root */
  tail: readonly Dot[];
  /** The back from the hips to the shoulders: upper edge, then lower edge */
  back: readonly Dot[];
  under: readonly Dot[];
}

const TIGERS = {
  walk: {
    body: [[-0.48, -0.66], [-0.1, -0.68], [0.28, -0.74], [0.48, -0.6], [0.42, -0.36], [0.1, -0.3], [-0.3, -0.3], [-0.54, -0.42]],
    legs: [[[-0.3, -0.42], [-0.22, -0.2], [-0.14, -0.05]], [[0.26, -0.42], [0.4, -0.22], [0.48, -0.06]], [[-0.4, -0.46], [-0.5, -0.24], [-0.6, -0.05]], [[0.3, -0.44], [0.24, -0.22], [0.14, -0.05]]],
    head: [0.62, -0.84], nod: 0.04,
    tail: [[-1.02, -0.5], [-0.98, -0.76], [-0.8, -0.8], [-0.66, -0.62], [-0.5, -0.58]],
    back: [[-0.46, -0.655], [-0.1, -0.68], [0.3, -0.73]],
    under: [[-0.5, -0.36], [-0.1, -0.31], [0.34, -0.34]],
  },
  sit: {
    body: [[0.02, -0.98], [0.24, -0.9], [0.3, -0.56], [0.28, -0.1], [0.04, 0.01], [-0.4, 0.01], [-0.52, -0.2], [-0.4, -0.52], [-0.16, -0.82]],
    legs: [[[0.24, -0.5], [0.3, -0.26], [0.32, -0.05]], [[0.16, -0.5], [0.18, -0.26], [0.18, -0.05]]],
    head: [0.2, -1.12], nod: 0,
    tail: [[-0.98, -0.42], [-1.04, -0.16], [-0.86, -0.03], [-0.66, -0.06], [-0.5, -0.12]],
    back: [[-0.5, -0.26], [-0.32, -0.62], [-0.08, -0.9]],
    under: [[-0.18, -0.02], [0, -0.34], [0.24, -0.66]],
  },
  leap: {
    body: [[-0.5, -0.62], [-0.16, -0.78], [0.22, -0.84], [0.46, -0.74], [0.42, -0.5], [0.1, -0.42], [-0.26, -0.4], [-0.54, -0.42]],
    legs: [[[-0.4, -0.5], [-0.62, -0.36], [-0.82, -0.3]], [[0.3, -0.6], [0.54, -0.5], [0.76, -0.56]], [[-0.44, -0.46], [-0.6, -0.24], [-0.78, -0.12]], [[0.3, -0.56], [0.52, -0.38], [0.74, -0.36]]],
    head: [0.62, -0.9], nod: -0.1,
    tail: [[-1.08, -0.86], [-0.92, -0.98], [-0.76, -0.8], [-0.64, -0.62], [-0.5, -0.56]],
    back: [[-0.48, -0.62], [-0.14, -0.775], [0.28, -0.83]],
    under: [[-0.5, -0.43], [-0.16, -0.41], [0.34, -0.47]],
  },
  lie: {
    body: [[-0.5, -0.36], [-0.14, -0.46], [0.24, -0.52], [0.44, -0.4], [0.44, -0.1], [0.2, 0.01], [-0.46, 0.01], [-0.62, -0.14]],
    legs: [[[0.26, -0.14], [0.5, -0.06], [0.68, -0.05]], [[-0.3, -0.12], [-0.14, -0.05], [0.02, -0.05]], [[0.2, -0.12], [0.36, -0.05], [0.54, -0.04]]],
    head: [0.5, -0.62], nod: 0.06,
    tail: [[-1.1, -0.34], [-1.12, -0.1], [-0.92, -0.02], [-0.74, -0.05], [-0.58, -0.12]],
    back: [[-0.52, -0.33], [-0.12, -0.46], [0.26, -0.515]],
    under: [[-0.5, -0.03], [-0.12, -0.02], [0.32, -0.04]],
  },
} satisfies Record<string, Tiger>;

type Way = keyof typeof TIGERS;

interface Fur {
  coat: string;
  dark: string;
  belly: string;
  pink: string;
  line: string;
}

const along = (points: readonly Dot[], t: number): Dot => {
  const at = Math.max(0, Math.min(0.9999, t)) * (points.length - 1);
  return between(points[Math.floor(at)], points[Math.floor(at) + 1], at - Math.floor(at));
};

function tigerBody(pen: Pen, { body, legs, tail }: Tiger, { coat, dark, belly }: Fur, bare: boolean) {
  const near = legs.length - (legs.length > 2 ? 2 : 1);
  const limb = (leg: readonly Dot[], color: string) => {
    const [x, y] = leg[leg.length - 1];
    pen.limb(color, leg, [0.13, 0.092, 0.07]);
    pen.limb(color, [[x - 0.01, y], [x + 0.075, y + 0.012]], [0.066, 0.056]);
  };
  // The line itself is the tail of the others
  if (bare) pen.limb(coat, tail, [0.03, 0.042, 0.046, 0.05, 0.056]);
  legs.slice(0, near).forEach((leg) => limb(leg, dark));
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    const [x0, x1] = [body.reduce((low, [x]) => Math.min(low, x), 9), body.reduce((high, [x]) => Math.max(high, x), -9)];
    const floor = body.reduce((low, [, y]) => Math.max(low, y), -9);
    pen.disc(belly, mix(x0, x1, 0.55), floor + 0.02, (x1 - x0) * 0.4, 0.1);
  });
  legs.slice(near).forEach((leg) => limb(leg, coat));
}

/** Radius one, a little turned to the right. The marks on the forehead belong to the line. */
function tigerHead(pen: Pen, { coat, belly, pink, line }: Fur, mood: 'calm' | 'happy' | 'sleep' | 'open') {
  for (const s of [-1, 1]) {
    pen.ball(coat, s * 0.74, -0.72, 0.36);
    pen.disc(pink, s * 0.74, -0.7, 0.18);
  }
  pen.blob(coat, [[0, -0.92], [0.7, -0.74], [1.06, -0.1], [1.12, 0.36], [0.66, 0.76], [0, 0.88], [-0.66, 0.76], [-1.12, 0.36], [-1.06, -0.1], [-0.7, -0.74]]);
  for (const s of [-1, 1]) pen.disc(belly, 0.1 + s * 0.26, 0.42, 0.38, 0.32);
  pen.disc(belly, 0.1, 0.62, 0.3, 0.24);
  for (const s of [-1, 1]) {
    const x = 0.08 + s * 0.46;
    if (mood === 'happy') pen.arc(line, 0.12, x, 0, 0.17, Math.PI * 1.1, Math.PI * 1.9);
    else if (mood === 'sleep') pen.arc(line, 0.12, x, -0.14, 0.17, Math.PI * 0.1, Math.PI * 0.9);
    else pen.disc(line, x, -0.06, 0.12, 0.16);
  }
  if (mood === 'open') pen.disc(line, 0.1, 0.62, 0.16, 0.17);
  else pen.curve(line, 0.09, [[-0.2, 0.5], [-0.04, 0.6], [0.1, 0.42], [0.24, 0.6], [0.4, 0.5]]);
  pen.blob(pink, [[-0.1, 0.16], [0.3, 0.16], [0.1, 0.4]]);
}

/** The way of the line over one tiger: up the tail, down and up over the back, and over the forehead */
function lineOver({ tail, back, under, head, nod }: Tiger, loops: number, scale: number): Dot[] {
  const path: Dot[] = [...tail.slice(0, 4)];
  for (let i = 0; i < loops * 2; i++) {
    const t = (i + 0.5) / (loops * 2);
    // Every other stripe is short, as on a real tiger, and each has a round turn
    const deepness = i % 4 === 0 ? 0.03 : i % 4 === 1 ? 0.92 : i % 4 === 2 ? 0.03 : 0.6;
    const turn = 0.34 / (loops * 2);
    path.push(between(along(back, t - turn), along(under, t - turn), deepness), between(along(back, t + turn), along(under, t + turn), deepness));
  }
  const at = (x: number, y: number): Dot => {
    const [c, s] = [Math.cos(nod), Math.sin(nod)];
    return [head[0] + (x * c - y * s) * scale, head[1] + (x * s + y * c) * scale];
  };
  path.push(at(-0.95, -0.36), at(-0.42, -0.84), at(-0.3, -0.46), at(-0.14, -0.5), at(-0.08, -0.92), at(0.06, -0.92), at(0.08, -0.34), at(0.2, -0.34), at(0.24, -0.9), at(0.36, -0.88), at(0.4, -0.5), at(0.56, -0.5), at(0.62, -0.96), at(1.0, -1.2));
  return path;
}

const sweep = (count: number, at: (t: number) => Dot): Dot[] => Array.from({ length: count + 1 }, (_, i) => at(i / count));

/** Small pictures that the line makes on its way. They start at (0, 0) and end at (1, 0). */
const FIGURES: readonly (readonly Dot[])[] = [
  // Grass
  [[0, 0], [0.12, -0.02], [0.16, -0.34], [0.22, -0.02], [0.32, -0.5], [0.4, -0.02], [0.52, -0.62], [0.58, -0.02], [0.7, -0.42], [0.76, -0.02], [0.86, -0.26], [0.9, 0], [1, 0]],
  // The head of a cat
  [[0, 0], [0.24, 0.03], [0.2, -0.24], [0.2, -0.6], [0.24, -0.62], [0.38, -0.44], [0.62, -0.44], [0.76, -0.62], [0.8, -0.6], [0.8, -0.24], [0.68, -0.04], [0.5, 0], [0.32, -0.04], [0.5, 0.05], [0.8, 0.05], [1, 0]],
  // A snail shell
  [[0, 0], [0.4, 0.02], [0.72, -0.08], [0.78, -0.4], [0.5, -0.62], [0.22, -0.42], [0.28, -0.16], [0.5, -0.12], [0.62, -0.3], [0.5, -0.43], [0.4, -0.33], [0.49, -0.27], [0.5, -0.1], [0.62, 0.05], [0.86, 0.05], [1, 0]],
  // A heart
  [[0, 0], [0.3, 0.04], [0.52, -0.02], [0.3, -0.24], [0.2, -0.46], [0.34, -0.58], [0.5, -0.42], [0.66, -0.58], [0.8, -0.46], [0.7, -0.24], [0.5, 0], [0.7, 0.05], [1, 0]],
  // A flower with five petals
  [[0, 0], [0.34, 0.03], [0.47, -0.08], ...sweep(25, (t): Dot => polar(0.17 + 0.11 * Math.cos(TAU * 5 * t + Math.PI), Math.PI * 0.55 + TAU * t, 0.5, -0.42)), [0.54, -0.08], [0.68, 0.03], [1, 0]],
  // Loops, as in a first writing lesson
  [[0, 0], ...sweep(27, (t): Dot => [0.12 + t * 0.76 + 0.13 * Math.sin(TAU * 3 * t), -0.2 + 0.2 * Math.cos(TAU * 3 * t)]), [1, 0]],
  // A butterfly
  [[0, 0], [0.32, 0.04], [0.5, -0.06], [0.34, -0.02], [0.24, -0.16], [0.46, -0.27], [0.2, -0.32], [0.14, -0.56], [0.36, -0.56], [0.5, -0.3], [0.64, -0.56], [0.86, -0.56], [0.8, -0.32], [0.54, -0.27], [0.76, -0.16], [0.66, -0.02], [0.5, -0.06], [0.7, 0.05], [1, 0]],
];

// scheme-mode: semantic — bg is the paper, warm foregrounds are the tigers, the darkest tone is the line
export const oneStripeTiger: PatternGenerator = {
  name: 'one-stripe-tiger',
  displayName: 'One Stripe Tiger',
  description:
    'The tiger has only one stripe, but it is very long: it goes over the back, through the grass and round the next tiger, a bird pulls at the end, and one tiger is quite plain now and feels free.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'tigerSize');
    const loops = Math.round(getParam(options, paramDefs, 'stripeLoops'));
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.28, 72);
    const [slideX, slideY, firstWay, firstCoat, firstFigure, firstGuest] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    // The dark line needs a light ground, by night too
    const paper = night ? (single ? by(0.5) : toned(look, lerpColor(near(look, 175, 0.56), pale, 0.1), 0.6)) : bg;
    const line = lerpColor(ink, near(look, 25, 0.2), single ? 0 : 0.12);
    const warm = single ? night ? [by(0.8), by(0.96), by(0.68)] : [by(0.78), by(0.5), by(0.66)] : [near(look, 26, 0.6), near(look, 44, 0.68), near(look, 8, 0.52), lerpColor(near(look, 36, 0.76), pale, 0.35)];
    const coats = warm.map((color) => (contrastRatio(color, paper) < 1.25 ? lerpColor(color, night ? pale : ink, 0.24) : color));
    const pink = single ? by(0.5) : near(look, 355, 0.6);
    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [across, down] = [2.5, 1.4];
    const offX = (slideX - 0.5) * 0.5;
    const offY = (slideY - 0.5) * 0.3 + 0.52;
    const cols = Math.ceil(halfX / across) + 2;
    const rows = Math.ceil(halfY / down) + 1;
    const WAYS: readonly Way[] = ['walk', 'sit', 'leap', 'lie', 'walk', 'leap', 'sit'];
    const head = 0.235;
    // The line ends in the middle row, on both sides of the plain tiger
    const freeCol = Math.round((firstGuest - 0.5) * 1.2);

    const wayOf = (row: number, col: number): Way => (row === 0 && col === freeCol ? 'leap' : WAYS[wrap(col * 2 + row * 3 + Math.floor(firstWay * 7), 7)]);
    const spot = (row: number, col: number): Dot => [offX + col * across + (wrap(row, 2) ? across / 2 : 0), offY + row * down];
    const onTiger = (row: number, col: number) => {
      // Alternate rows run back, so the line can go on
      const flip = wrap(row, 2) ? -1 : 1;
      const [x, y] = spot(row, col);
      const lift = wayOf(row, col) === 'leap' ? -0.14 : 0;
      return ([a, b]: Dot): Dot => [x + a * size * flip, y + b * size + lift];
    };
    const furOfTiger = (row: number, col: number): Fur => {
      const coat = cycle(coats, col + row * 2, firstCoat);
      return { coat, dark: deep(look, coat, 0.2), belly: lerpColor(coat, pale, 0.62), pink, line };
    };

    // Work out the whole way of the line, row by row, there and back
    const paths: Dot[][] = [[]];
    let ends: [Dot, Dot] = [[0, 0], [0, 0]];
    for (let row = -rows; row <= rows; row++) {
      const flip = wrap(row, 2) ? -1 : 1;
      for (let n = -cols; n <= cols; n++) {
        const col = n * flip;
        const at = onTiger(row, col);
        const way = TIGERS[wayOf(row, col)];
        const path = paths[paths.length - 1];
        if (row === 0 && col === freeCol) {
          const [x, y] = spot(row, col);
          ends = [[x - across * 0.5 + 0.06, y - 0.26], [x + across * 0.5, y - 1.0]];
          path.push([x - across * 0.64, y - 0.62], [x - across * 0.62, y - 0.12], ends[0]);
          paths.push([ends[1], [x + across * 0.48, y - 0.6], [x + across * 0.5, y - 0.24], [x + across * 0.54, y - 0.2]]);
          continue;
        }
        if (Math.abs(spot(row, col)[0]) > halfX + across * 1.6) continue;
        path.push(...lineOver(way, loops, head).map(at));
        // Between two tigers, unless the free one comes next
        if (row === 0 && col === freeCol - 1) continue;
        const [x, y] = spot(row, col);
        const figure = FIGURES[wrap(col * 3 + row * 2 + Math.floor(firstFigure * FIGURES.length), FIGURES.length)];
        const wide = 0.84;
        const from = x + flip * (0.9 * size + 0.04);
        path.push([from + flip * 0.1, y - 0.74 * size], [from - flip * 0.06, y - 0.3]);
        for (const [a, b] of figure) path.push([from + flip * a * wide, y + 0.02 + b * wide]);
      }
      const path = paths[paths.length - 1];
      const edge = flip * (halfX + across * 2.4);
      path.push([edge, offY + row * down], [edge, offY + (row + 0.6) * down]);
    }

    const seen = (x: number, y: number) => Math.abs(x) < halfX + 1.2 && y > -halfY - 0.3 && y < halfY + 1.5;
    const each = (draw: (row: number, col: number) => void) => {
      for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) if (seen(...spot(row, col))) draw(row, col);
    };
    const place = (row: number, col: number, draw: (p: Pen, way: Tiger) => void) => {
      const [x, y] = onTiger(row, col)([0, 0]);
      pen.at(x, y, size, (p) => draw(p, TIGERS[wayOf(row, col)]), 0, wrap(row, 2) === 1);
    };
    each((row, col) => place(row, col, (p, way) => {
      const free = row === 0 && col === freeCol;
      if (wayOf(row, col) === 'leap') p.disc(lerpColor(paper, ink, 0.14), 0, 0.15, 0.5, 0.045);
      tigerBody(p, way, furOfTiger(row, col), free);
      const mood = free ? 'happy' : pick(['calm', 'happy', 'calm', 'sleep', 'open'] as const, placeAt(row, col)());
      p.at(way.head[0], way.head[1], head, (h) => tigerHead(h, furOfTiger(row, col), mood), way.nod, false, 0.05);
    }));

    // The one stripe. A picture shows only the part that can be seen.
    const thick = 0.05;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const path of paths) {
      ctx.beginPath();
      traceSmooth(ctx, path, false);
      ctx.strokeStyle = line;
      ctx.lineWidth = Math.max(thick, 2 / unit);
      ctx.stroke();
    }

    // A mouse holds one end, a bird pulls at the other
    const guestColor = (roll: number) => distinct(paper, [pick(paints, roll), ...paints, pale, line], 90);
    const birdOf = (roll: number) => ({ base: guestColor(roll), wing: distinct(guestColor(roll), [pale, ...paints], 80), beak: distinct(paper, [near(look, 42, 0.62), line], 70) });
    pen.at(ends[1][0], ends[1][1] - 0.1, 0.46, (p) => {
      // It flies off with the end in its feet
      const { base, wing, beak } = birdOf(firstCoat);
      p.poly(wing, [[-0.1, -0.1], [-0.72, -0.72], [-0.5, -0.78], [0.18, -0.2]]);
      for (const x of [-0.12, 0.02]) p.line(beak, 0.05, [x, 0.12], [x * 0.4, 0.27]);
      p.blob(base, [[0.56, -0.06], [0.36, -0.28], [0, -0.22], [-0.44, -0.02], [-0.84, 0.02], [-0.8, 0.16], [-0.3, 0.2], [0.16, 0.2], [0.46, 0.12]]);
      p.blob(wing, [[0.14, -0.12], [-0.06, -0.86], [-0.34, -1.0], [-0.42, -0.4], [-0.22, 0.04]]);
      p.poly(beak, [[0.5, -0.12], [0.82, 0.02], [0.48, 0.1]]);
      p.disc(distinct(base, [ink, pale], 90), 0.36, -0.08, 0.05);
    }, -0.3, false, 0.03);
    pen.at(ends[0][0] + 0.07, ends[0][1] + 0.27, 0.46, (p) => drawMouse(p, mouseWear(look, firstCoat, paints), { hip: [0.06, -0.24], neck: [0.02, -0.52], hands: [[-0.2, -0.58], [-0.12, -0.46]], feet: [[0.14, 0], [0.3, 0]] }), 0, false, 0.02);

    each((row, col) => {
      const own = rolls(placeAt(row, col, 1), 8);
      const [x, y] = spot(row, col);
      const flip = wrap(row, 2) ? -1 : 1;
      const way = TIGERS[wayOf(row, col)];
      const at = onTiger(row, col);
      const free = row === 0 && col === freeCol;
      if (own[0] < visitors && !free) {
        const [bx, by2] = at(along(way.back, 0.3 + own[1] * 0.4));
        if (own[2] < 0.6) pen.at(bx, by2 + 0.01, 0.27, (p) => bird(p, { ...birdOf(own[3]), kind: own[2] < 0.12 ? 'hen' : 'pigeon' }), 0, own[4] < 0.5, 0.05);
        else pen.at(bx, by2, 0.32, (p) => drawMouse(p, mouseWear(look, own[5], paints), { hip: [0, -0.14], neck: [0.05, -0.42], hands: [[0.24, -0.5], [0.2, -0.3]], feet: [[0.24, 0.05], [0.16, 0.08]] }), 0, own[4] < 0.5, 0.03);
      }
      // Very little else: a few pebbles and a beetle on the way
      if (own[6] < visitors * 0.6) {
        const bug = guestColor(own[7]);
        pen.at(x + flip * across * (0.3 + own[1] * 0.16), y + 0.2, 0.06, (p) => {
          for (const s of [-0.5, 0, 0.5]) p.line(line, 0.12, [s, 0.2], [s * 1.4, 0.75]);
          p.ball(line, 0.9, 0.1, 0.4);
          p.ball(bug, 0, 0, 0.9, 0.62);
          p.line(line, 0.12, [-0.7, -0.1], [0.7, -0.1]);
        }, 0, own[4] < 0.5, 0.12);
      }
    });
    ctx.restore();
  },
};
