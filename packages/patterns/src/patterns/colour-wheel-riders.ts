import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wheelSize', label: 'Wheel Size', min: 0.8, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sectorCount', label: 'Sectors', min: 6, max: 12, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Scene ─────────

/** Named tones made from the palette. With a single colour they differ by brightness only. */
function tonesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, alone: number) => (single ? by(alone) : near(look, hue, level));
  return {
    by,
    tone,
    line: lerpColor(ink, near(look, 20, 0.2), 0.3),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    cream: lerpColor(pale, tone(40, 0.86, 0.9), 0.4),
    red: tone(6, 0.46, 0.42),
    gold: tone(44, 0.68, 0.8),
    blue: tone(212, 0.36, 0.26),
    sky: tone(200, 0.68, 0.72),
    green: tone(156, 0.44, 0.5),
    violet: tone(300, 0.42, 0.36),
    orange: tone(20, 0.6, 0.64),
    brown: tone(22, 0.32, 0.3),
    grey: lerpColor(ink, pale, 0.55),
  };
}

/** Moves the origin to the middle of the picture. The pattern restores the canvas at the end. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim: number) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

function starPoints(x: number, y: number, r: number, points = 8, inner = 0.45, turn = -Math.PI / 2): Dot[] {
  return Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
}

// ── The colours as people, without outlines ─────────

const hueOf = (color: string) => {
  const [r, g, b] = hexToRgb(color);
  return Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b);
};

const apart = (one: string, other: string) => {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
};

type Ride = 'hold' | 'cheer' | 'wave' | 'sick' | 'balloon' | 'fallen';
interface Rider {
  color: string;
  /** What lies behind */
  seat: string;
  hair: number;
  ride: Ride;
  balloon: string;
}

/** One unit high, sits with the legs apart on y = 0. Drawn flat. */
function rider(pen: Pen, { color, seat, hair, ride, balloon }: Rider) {
  const { look, pixel } = pen;
  const face = distinct(seat, [light(look, color, 0.62), look.pale, deep(look, color, 0.5)], 75);
  const dark = distinct(face, [deep(look, color, 0.72), look.ink, look.pale], 120);
  const trousers = distinct(seat, [deep(look, color, 0.42), light(look, color, 0.4), look.pale], 60);
  const feature = distinct(face, [look.ink, look.pale], 120);
  for (const s of [-1, 1]) {
    pen.limb(trousers, ride === 'fallen' ? [[s * 0.08, -0.12], [s * 0.3, -0.12], [s * 0.52, -0.05]] : [[s * 0.08, -0.24], [s * 0.15, -0.16], [s * 0.13, -0.04]], [0.09, 0.08, 0.065]);
    if (ride === 'fallen') pen.disc(dark, s * 0.55, -0.08, 0.055, 0.1);
    else pen.disc(dark, s * 0.14, -0.02, 0.08, 0.05);
  }
  const arm = (hand: Dot, bend: Dot) => {
    pen.limb(color, [[Math.sign(bend[0]) * 0.13, -0.54], bend, hand], [0.07, 0.06, 0.055]);
    pen.disc(face, hand[0], hand[1], 0.066);
  };
  if (ride === 'balloon') {
    pen.curve(dark, 0.02, [[0.3, -0.72], [0.36, -1], [0.26, -1.22]]);
    pen.disc(balloon, 0.26, -1.46, 0.23, 0.27);
    pen.facet(balloon, [0.26, -1.22], [0.32, -1.14], [0.2, -1.14]);
    pen.disc(light(look, balloon, 0.6), 0.18, -1.56, 0.05, 0.08, 0.5);
  }
  if (hair === 1) for (const s of [-1, 1]) pen.limb(dark, [[s * 0.2, -0.86], [s * 0.34, -0.8], [s * 0.36, -0.6]], [0.06, 0.08, 0.03]);
  if (hair === 2) pen.disc(dark, 0, -1.12, 0.11);
  if (hair === 3) for (let i = 0; i < 7; i++) pen.disc(dark, ...polar(0.23, Math.PI * (0.95 + i * 0.183), 0, -0.83), 0.1);
  pen.blob(color, [[-0.13, -0.62], [0.13, -0.62], [0.2, -0.36], [0.16, -0.16], [-0.16, -0.16], [-0.2, -0.36]]);
  if (pixel > 50 && hair % 2 === 0) for (const y of [-0.46, -0.32]) pen.line(face, 0.045, [-0.13, y], [0.13, y]);
  if (ride === 'cheer') {
    arm([-0.34, -1.02], [-0.32, -0.72]);
    arm([0.34, -1.02], [0.32, -0.72]);
  } else if (ride === 'wave') {
    arm([-0.24, -0.26], [-0.3, -0.42]);
    arm([0.46, -1.06], [0.34, -0.7]);
    for (const k of [0, 1]) pen.arc(face, 0.035, 0.46, -1.06, 0.15 + k * 0.1, -1.1, 0.1);
  } else if (ride === 'balloon') {
    arm([-0.24, -0.26], [-0.3, -0.42]);
    arm([0.3, -0.72], [0.28, -0.5]);
  } else if (ride === 'fallen') {
    arm([-0.42, -0.3], [-0.3, -0.4]);
    arm([0.42, -0.3], [0.3, -0.4]);
  } else if (ride === 'hold') {
    arm([-0.33, -0.24], [-0.3, -0.46]);
    arm([0.33, -0.24], [0.3, -0.46]);
  }
  pen.disc(face, 0, -0.82, 0.215);
  pen.form(dark, (c) => {
    c.arc(0, -0.83, 0.225, Math.PI * 1.04, Math.PI * 1.96);
    c.quadraticCurveTo(0.06, -1, 0, -0.95);
    c.quadraticCurveTo(-0.1, -1, -0.215, -0.86);
  });
  if (hair === 4) pen.facet(balloon, [-0.17, -0.98], [0, -1.32], [0.17, -0.98]);
  if (ride === 'sick') {
    // Dizzy eyes, a wavy mouth, one hand on the forehead and one on the stomach
    const green = look.single ? lerpColor(face, dark, 0.3) : near(look, 110, 0.62);
    for (const s of [-1, 1]) {
      pen.disc(green, s * 0.14, -0.74, 0.055, 0.045);
      pen.stroke(feature, 0.02, (c) => {
        for (let i = 0; i <= 14; i++) c.lineTo(...polar(0.01 + i * 0.0042, i * 0.75, s * 0.09, -0.85));
      });
    }
    arm([0.05, -0.28], [-0.28, -0.36]);
    arm([0.17, -0.94], [0.36, -0.68]);
    pen.curve(feature, 0.028, [[-0.09, -0.7], [-0.045, -0.73], [0, -0.7], [0.045, -0.73], [0.09, -0.7]]);
    pen.stroke(distinct(seat, [look.pale, look.ink], 90), 0.03, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(0.03 + i * 0.004, i * 0.42, 0.3, -1.12));
    });
    return;
  }
  for (const s of [-1, 1]) {
    if (ride === 'cheer' || ride === 'wave') pen.arc(feature, 0.03, s * 0.085, -0.81, 0.036, Math.PI, TAU);
    else pen.disc(feature, s * 0.085, -0.82, 0.026, 0.034);
  }
  pen.arc(feature, 0.03, 0, -0.76, 0.07, 0.3, Math.PI - 0.3);
}

// scheme-mode: semantic — the foregrounds in the order of their hues make the wheels, bg the ground
export const colourWheelRiders: PatternGenerator = {
  name: 'colour-wheel-riders',
  displayName: 'Colour Wheel Riders',
  description:
    'The colours ride in a wheel, and nobody may sit beside a cousin. Yellow waves to violet, a brown one has fallen off, orange is sick after three rounds, and white has bought a balloon.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wheelSize = getParam(options, paramDefs, 'wheelSize');
    const sectorCount = Math.round(getParam(options, paramDefs, 'sectorCount'));
    const riders = getParam(options, paramDefs, 'riders');

    const look = lookOf(bg, fgColors);
    const { single, night, ink, pale } = look;
    const t = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 92);
    const [slideX, slideY, firstStory, firstTurn] = rolls(forkRand(rand), 4);
    const wheelAt = forkPlaces(rand);
    const riderAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0);
    const [offX, offY] = [(slideX - 0.5) * 2, (slideY - 0.5) * 2];

    const ground = night ? lerpColor(bg, ink, 0.2) : lerpColor(bg, pale, 0.4);
    ctx.fillStyle = ground;
    ctx.fillRect(-halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const order = single ? [t.by(0.86), t.by(0.62), t.by(0.4), t.by(0.2), t.by(0.4), t.by(0.62)] : [...look.brights].sort((a, b) => hueOf(a) - hueOf(b));
    /** The colour at a place of the wheel, 0 to 1. Between two colours of the palette lies their mixture. */
    const hueAt = (place: number) => {
      const spot = (((place % 1) + 1) % 1) * order.length;
      const i = Math.floor(spot);
      return lerpColor(order[i % order.length], order[(i + 1) % order.length], spot - i);
    };
    const named = {
      yellow: t.tone(52, 0.8, 0.92),
      violet: t.tone(285, 0.34, 0.24),
      brown: t.tone(24, 0.42, 0.4),
      orange: t.tone(26, 0.64, 0.7),
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
    };
    const fanOf = (r0: number, r1: number, from: number, to: number) => (c: Ctx) => {
      c.arc(0, 0, r1, from, to);
      c.arc(0, 0, r0, to, from, true);
      c.closePath();
    };
    const firstRow = Math.floor((-halfY - offY) / 2) - 1;

    for (const layer of [0, 1]) for (let row = firstRow; row * 2 + offY - 1.5 < halfY; row++) {
      for (let col = Math.floor((-halfX - offX) / 2) - 1; col * 2 + offX - 1.5 < halfX; col++) {
        const own = rolls(wheelAt(row, col), 6);
        const [x, y] = [col * 2 + offX, row * 2 + offY];
        const story = wrap(col + row * 2 + Math.floor(firstStory * 4), 4);

        if (layer === 1) {
          // ── The small wheel between four large ones ─────────
          const [sx, sy] = [x + 1, y + 1];
          if (story === 1) {
            // Brown has come down here, and the stars go round
            const color = distinct(ground, [named.brown, light(look, named.brown, 0.3), pale, ink], 75);
            pen.disc(withAlpha(ink, 0.16), sx, sy + 0.31, 0.4, 0.05);
            pen.at(sx, sy + 0.3, 0.66, (p) => rider(p, { color, seat: ground, hair: 4, ride: 'fallen', balloon: distinct(ground, [named.yellow, t.red, ink], 70) }), -0.08);
            const spark = distinct(ground, [named.yellow, t.orange, ink, pale], 70);
            for (const k of [0, 1, 2, 3]) pen.facet(spark, ...starPoints(sx + 0.05 + (k - 1.5) * 0.17, sy - 0.5 - (k % 3 ? 0.07 : 0), 0.055, 5, 0.5));
            continue;
          }
          pen.at(sx, sy, 0.41 / wheelSize ** 0.5, (p) => {
            const n = 6;
            const turn = own[3] * TAU;
            for (let i = 0; i < n; i++) p.form(hueAt(own[4] + i / n), fanOf(0, 1, turn + (i * TAU) / n, turn + ((i + 1) * TAU) / n + 0.012), 0);
            const face = lerpColor(hueAt(own[4]), named.white, 0.62);
            const feature = distinct(face, [ink, pale], 110);
            p.disc(face, 0, 0, 0.5);
            for (const s of [-1, 1]) p.arc(feature, 0.07, s * 0.19, -0.05, 0.085, Math.PI, TAU);
            p.arc(feature, 0.07, 0, 0.06, 0.18, 0.25, Math.PI - 0.25);
          });
          continue;
        }

        // ── A large wheel ─────────
        const n = Math.max(6, Math.min(12, sectorCount + [0, 1, -1, 2][wrap(col * 3 + row + Math.floor(firstTurn * 4), 4)]));
        const step = TAU / n;
        // One sector points straight up, more or less
        const turn = -Math.PI / 2 - step / 2 + (own[0] - 0.5) * 0.3;
        const sway = own[5] < 0.5 ? 1 : -1;
        // The four of the story sit where their own colour shows best
        const guests = [[named.yellow, named.violet], [], [named.orange], [named.white]][story];
        const shows = (from: number) => Math.min(...guests.map((color, i) => apart(color, hueAt(from + (i / n) * sway))));
        const start = guests.length === 0 ? own[1] : Array.from({ length: 16 }, (_, i) => own[1] + i / 16).reduce((best, from) => (shows(from) > shows(best) ? from : best));
        const size = Math.min(0.58, 1.5 * Math.sin(Math.PI / n));
        pen.at(x, y, wheelSize, (p) => {
          const rim = distinct(ground, [night ? pale : ink, ink, pale], 90);
          p.disc(rim, 0, 0, 1);
          for (let i = 0; i < n * 2; i++) p.disc(i % 2 ? ground : hueAt(start + (i / 2 / n) * sway), ...polar(0.95, turn + (i * step) / 2), 0.027);
          for (let i = 0; i < n; i++) p.form(hueAt(start + (i / n) * sway), fanOf(0, 0.9, turn + i * step, turn + (i + 1) * step + 0.008), 0);
          // The inner wheel shows the opposite of each
          for (let i = 0; i < n; i++) p.form(hueAt(start + (i / n + 0.5) * sway), fanOf(0, 0.3, turn + i * step, turn + (i + 1) * step + 0.02), 0);
          p.disc(rim, 0, 0, 0.13);
          p.disc(ground, 0, 0, 0.07);
          const special = (i: number): [Ride, string] | null => {
            if (story === 0 && i === 0) return ['wave', named.yellow];
            if (story === 0 && i === 1) return ['cheer', named.violet];
            if (story === 2 && i === 0) return ['sick', named.orange];
            if (story === 3 && i === 0) return ['balloon', named.white];
            return null;
          };
          // The first one last, because its balloon goes over the rim
          for (let i = n - 1; i >= 0; i--) {
            const [roll, hair, ride] = rolls(riderAt(row, col, i), 3);
            const seat = hueAt(start + (i / n) * sway);
            const mark = special(i);
            const angle = turn + (i + 0.5) * step;
            const at = polar(0.31, angle);
            if (story === 1 && i === n - 2) {
              // Only a warm place is left
              for (const s of [-1, 1]) p.at(...polar(0.48, angle), 1, (q) => q.disc(deep(look, seat, 0.24), s * 0.065, 0, 0.062, 0.085), angle + Math.PI / 2);
              continue;
            }
            if (!mark && roll > riders) continue;
            const wanted = mark ? mark[1] : hueAt(start + (i / n + 0.5) * sway);
            const color = distinct(seat, [wanted, light(look, wanted, 0.5), deep(look, wanted, 0.5), pale, ink], 95);
            p.at(at[0], at[1], size, (q) => rider(q, {
              color,
              seat,
              hair: Math.floor(hair * 5),
              ride: mark ? mark[0] : ride < 0.45 ? 'cheer' : 'hold',
              balloon: distinct(seat, [t.red, named.yellow, pale, ink], 100),
            }), angle + Math.PI / 2);
          }
        });
      }
    }
    ctx.restore();
  },
};
