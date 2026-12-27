import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'colourLeap', label: 'Colour Leap', min: 0.6, max: 1, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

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

// ── Tones of things ─────────

interface Tones {
  by: (level: number) => string;
  white: string;
  gold: string;
  wood: string;
  leaf: string;
  sea: string;
  red: string;
  pink: string;
  sand: string;
  earth: string;
  /** The darkest blue, for nights and holes */
  deep: string;
}

/** What wood, leaves and water look like in this palette */
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, plain = level) => (single ? by(plain) : near(look, hue, level));
  return {
    by,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
    gold: tone(46, 0.72, 0.8),
    wood: tone(26, 0.44, 0.42),
    leaf: tone(140, 0.44, 0.5),
    sea: tone(205, 0.46, 0.4),
    red: tone(8, 0.5, 0.56),
    pink: tone(350, 0.72, 0.76),
    sand: tone(42, 0.84, 0.88),
    earth: tone(22, 0.3, 0.3),
    deep: single ? by(0.12) : lerpColor(near(look, 235, 0.22), ink, 0.3),
  };
}

/** The whole numbers whose places, `step` apart and moved by `off`, can show in the picture */
function places(half: number, off: number, step: number, margin = 0): number[] {
  const from = Math.ceil((-half - margin - off) / step);
  const to = Math.floor((half + margin - off) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

/** Paint and, a little beside it, a loose line that does not close */
function daub(pen: Pen, color: string, contour: string, points: readonly Dot[], width = 0.016) {
  pen.blob(color, points, 0);
  const n = points.length;
  pen.curve(contour, width, Array.from({ length: n }, (_, i): Dot => {
    const [x, y] = points[(i + 1) % n];
    return [x + 0.012, y + 0.008];
  }));
}

/** One stroke of a broad brush */
function dab(pen: Pen, color: string, x: number, y: number, long: number, thick: number, turn = 0) {
  pen.at(x, y, 1, (p) => p.blob(color, [[-long / 2, -thick * 0.3], [-long * 0.1, -thick * 0.55], [long / 2, -thick * 0.4], [long * 0.47, thick * 0.35], [0, thick * 0.5], [-long * 0.48, thick * 0.45]], 0), turn);
}

type Stroke = 'crawl' | 'float' | 'wave' | 'ring' | 'legs' | 'cold';

interface Bather {
  skin: string;
  hair: string;
  suit: string;
  mark: string;
  contour: string;
  foam: string;
}

// ── Bathers in a few strokes. The water line is at y = 0, a head has a radius of about 0.15. ─────────

function bather(pen: Pen, stroke: Stroke, { skin, hair, suit, mark, contour, foam }: Bather) {
  const { look } = pen;
  const dark = distinct(skin, [contour, look.ink, look.pale], 90);
  const head = (x: number, y: number, mood: 'laugh' | 'shut' | 'brr') => {
    pen.disc(hair, x - 0.02, y - 0.05, 0.165, 0.155);
    daub(pen, skin, contour, [[x - 0.12, y - 0.04], [x, y - 0.1], [x + 0.13, y - 0.04], [x + 0.11, y + 0.1], [x, y + 0.15], [x - 0.1, y + 0.1]], 0.015);
    for (const s of [-1, 1]) {
      if (mood === 'brr') pen.disc(dark, x + s * 0.05, y, 0.016, 0.02);
      else pen.arc(dark, 0.017, x + s * 0.05, y + 0.005, 0.026, Math.PI * 1.1, Math.PI * 1.9);
    }
    if (mood === 'laugh') pen.disc(dark, x + 0.005, y + 0.075, 0.034, 0.028);
    else if (mood === 'shut') pen.arc(dark, 0.015, x, y + 0.04, 0.035, 0.3, Math.PI - 0.3);
    else pen.line(dark, 0.015, [x - 0.05, y + 0.085], [x - 0.025, y + 0.065], [x, y + 0.085], [x + 0.025, y + 0.065], [x + 0.05, y + 0.085]);
  };
  const arm = (...points: Dot[]) => pen.limb(skin, points, points.map((_, i) => (i ? 0.036 : 0.05)), 0.014);
  if (stroke === 'legs') {
    for (const [x, lean] of [[-0.07, -0.13], [0.07, 0.1]]) {
      pen.limb(skin, [[x, 0.02], [x + lean * 0.4, -0.22], [x + lean, -0.4]], [0.058, 0.046, 0.032], 0.014);
      pen.limb(skin, [[x + lean, -0.4], [x + lean + 0.08, -0.45]], [0.03, 0.02], 0.014);
    }
    daub(pen, suit, contour, [[-0.14, 0.02], [-0.12, -0.1], [0, -0.12], [0.13, -0.1], [0.14, 0.02]]);
    for (const [x, y] of [[-0.24, -0.05], [0.25, -0.07], [0.2, 0.0]]) pen.disc(foam, x, y, 0.035);
  } else if (stroke === 'float') {
    pen.limb(skin, [[-0.06, -0.03], [-0.36, -0.04], [-0.52, -0.1]], [0.05, 0.045, 0.03], 0.014);
    daub(pen, suit, contour, [[-0.24, 0], [-0.2, -0.1], [0, -0.13], [0.14, -0.08], [0.14, 0.02], [-0.06, 0.04]]);
    for (const x of [-0.14, -0.04, 0.06]) pen.line(mark, 0.026, [x, -0.1], [x + 0.01, 0.01]);
    head(0.26, -0.08, 'shut');
    arm([0.12, -0.06], [0.02, -0.19], [-0.1, -0.13]);
  } else if (stroke === 'crawl') {
    daub(pen, suit, contour, [[-0.42, 0.01], [-0.3, -0.08], [-0.04, -0.12], [0.1, -0.04], [0.06, 0.03], [-0.2, 0.04]]);
    for (const x of [-0.3, -0.2, -0.1]) pen.line(mark, 0.026, [x, -0.08], [x + 0.01, 0.02]);
    arm([0.1, -0.02], [0.36, -0.03], [0.5, -0.07]);
    head(0.2, -0.12, 'laugh');
    arm([-0.03, -0.06], [-0.13, -0.27], [0.02, -0.41]);
  } else if (stroke === 'ring') {
    pen.disc(suit, 0, -0.02, 0.27, 0.1);
    for (let i = 0; i < 6; i++) pen.disc(mark, -0.21 + i * 0.084, i % 5 ? 0.03 : 0, 0.034, 0.036);
    daub(pen, skin, contour, [[-0.13, -0.05], [-0.1, -0.16], [0.1, -0.16], [0.13, -0.05], [0, -0.03]]);
    head(0, -0.27, 'laugh');
    arm([-0.12, -0.13], [-0.25, -0.12], [-0.2, -0.02]);
    arm([0.12, -0.13], [0.25, -0.12], [0.2, -0.02]);
  } else {
    daub(pen, suit, contour, [[-0.15, 0.02], [-0.14, -0.12], [0, -0.15], [0.14, -0.12], [0.15, 0.02]]);
    head(0, -0.26, stroke === 'cold' ? 'brr' : 'laugh');
    if (stroke === 'cold') {
      arm([-0.13, -0.11], [-0.16, 0], [0.06, -0.03]);
      arm([0.13, -0.11], [0.16, 0.01], [-0.06, -0.06]);
      for (const s of [-1, 1]) pen.curve(contour, 0.015, [[s * 0.25, -0.34], [s * 0.22, -0.29], [s * 0.26, -0.24], [s * 0.22, -0.19]]);
    } else {
      arm([-0.13, -0.1], [-0.28, -0.24], [-0.24, -0.44]);
      arm([0.13, -0.1], [0.28, -0.24], [0.26, -0.44]);
    }
  }
}

// scheme-mode: semantic — bg tints the pale parts of the water; which colour goes where is meant to be wrong
export const fauveHarbourSwimmers: PatternGenerator = {
  name: 'fauve-harbour-swimmers',
  displayName: 'Fauve Harbour Swimmers',
  description:
    'The harbour is painted in the wrong colours and everybody swims happily in the pink: one bather is green from the cold, a red tree dives from the wall, and the painter has run out of blue and left.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const colourLeap = getParam(options, paramDefs, 'colourLeap');
    const crowd = getParam(options, paramDefs, 'swimmers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 84);
    const [slideX, slideY, firstColor, firstStroke, firstJob] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, paints } = openStage(ctx, options, look, unit, 0.012);
    const { by, white, gold, wood, leaf, sea, red, pink } = tonesOf(look);

    // The colour that a thing should have, and the one that it gets
    const leap = (natural: string, wild: string) => lerpColor(natural, wild, colourLeap);
    const violet = single ? by(0.36) : near(look, 285, 0.44);
    const teal = single ? by(0.5) : near(look, 178, 0.5);
    const orange = single ? by(0.62) : near(look, 26, 0.62);
    const contour = single ? ink : lerpColor(near(look, 235, 0.2), ink, 0.45);
    const water = single ? by(night ? 0.2 : 0.84) : leap(lerpColor(sea, pale, night ? 0 : 0.5), night ? lerpColor(near(look, 345, 0.4), ink, 0.12) : lerpColor(pink, pale, 0.12));
    const dashes = single ? [by(night ? 0.34 : 0.7), by(night ? 0.12 : 0.96), by(night ? 0.42 : 0.6)] : [leap(sea, near(look, 350, night ? 0.54 : 0.58)), leap(lerpColor(sea, pale, 0.6), night ? near(look, 300, 0.3) : lerpColor(white, pink, 0.3)), leap(lerpColor(sea, ink, 0.2), orange), leap(sea, teal)];
    const wild = single ? paints : [red, teal, gold, violet, orange, leaf, sea];

    const down = 1.42;
    const across = 0.68;
    const bay = across * 4;
    const [offX, offY] = [(slideX - 0.5) * bay, (slideY - 0.5) * down * 0.7];

    const skyOf = (row: number) => single ? by(night ? 0.12 : 0.92) : wrap(row, 2) ? leap(near(look, 205, night ? 0.3 : 0.84), night ? near(look, 200, 0.3) : lerpColor(gold, pale, 0.45)) : leap(near(look, 200, night ? 0.26 : 0.8), night ? near(look, 260, 0.26) : lerpColor(teal, pale, 0.6));
    const rows = places(halfY, offY, down, 1.2);
    for (const row of rows) {
      const wall = row * down + offY - 0.18;
      const end = wall + down - 0.5;
      pen.flat(water, -halfX - 0.1, wall, halfX * 2 + 0.2, end - wall + 0.1);
      // The water: separate dashes, thick and in a few colours
      for (let r = 0; r < 9; r++) for (const i of places(halfX, offX, 0.27, 0.3)) {
        const own = rolls(placeAt(row, i, 20 + r), 5);
        if (own[4] < 0.16) continue;
        dab(pen, dashes[Math.floor(own[0] * own[0] * dashes.length)], i * 0.27 + offX + (r % 2) * 0.135 + own[1] * 0.06, wall + 0.1 + r * 0.103 + own[2] * 0.02, 0.15 + own[3] * 0.08, 0.05, (own[1] - 0.5) * 0.14);
      }

    }
    for (const row of rows) {
      const wall = row * down + offY - 0.18;
      const sky = skyOf(row);
      const end = wall + down - 0.5;
      // The shore behind the water of the next row stands on its harbour wall
      const shore = wall + down;
      pen.flat(sky, -halfX - 0.1, end, halfX * 2 + 0.2, shore - end + 0.02);
      for (let r = 0; r < 4; r++) for (const i of places(halfX, offX, 0.36, 0.3)) {
        const own = rolls(placeAt(row, i, 40 + r), 3);
        dab(pen, lerpColor(sky, own[2] < 0.5 ? pale : distinct(sky, [pink, gold, ink], 60), 0.4), i * 0.36 + offX + (r % 2) * 0.18, end + 0.05 + r * 0.1 + own[0] * 0.02, 0.22 + own[1] * 0.08, 0.05);
      }
      const next = wrap(row + 1, 2) * bay * 0.5 + offX;
      for (const b of places(halfX, next, bay, 1.9)) {
        const own = rolls(placeAt(row, b, 60), 10);
        const x0 = b * bay + next;
        for (let h = 0; h < 5; h++) {
          const w = 0.27;
          const x = x0 - 0.62 + h * 0.29;
          const high = 0.3 + own[h] * 0.17;
          const front = distinct(sky, [cycle(wild, h + b * 2 + row, firstColor), ...wild, ink], 70);
          const roof = distinct(front, [cycle(wild, h + b * 2 + row + 3, firstColor), ...wild, ink], 80);
          daub(pen, front, contour, [[x - w / 2, shore], [x - w / 2 + 0.01, shore - high / 2], [x - w / 2, shore - high], [x, shore - high - 0.01], [x + w / 2, shore - high + 0.01], [x + w / 2 - 0.01, shore - high / 2], [x + w / 2, shore]], 0.014);
          pen.facet(roof, [x - w / 2 - 0.03, shore - high + 0.02], [x + 0.01, shore - high - 0.13], [x + w / 2 + 0.03, shore - high + 0.02]);
          pen.line(contour, 0.014, [x - w / 2 - 0.02, shore - high + 0.02], [x + 0.02, shore - high - 0.13], [x + w / 2 + 0.02, shore - high + 0.03]);
          const pane = distinct(front, [white, gold, contour], 80);
          for (const dx of [-0.06, 0.06]) dab(pen, pane, x + dx, shore - high + 0.1, 0.055, 0.08);
          if (h % 2) dab(pen, contour, x, shore - 0.08, 0.075, 0.15);
          else for (const dx of [-0.06, 0.06]) dab(pen, pane, x + dx, shore - high * 0.38, 0.055, 0.07);
        }
        // What the painter has left: the picture without its blue
        const ex = x0 + 1.02;
        pen.line(wood, 0.022, [ex - 0.13, shore + 0.02], [ex, shore - 0.5], [ex + 0.13, shore + 0.02]);
        pen.box(white, ex - 0.17, shore - 0.44, 0.34, 0.27, 0.01, 0.014);
        for (const [k, tone] of [pink, orange].entries()) for (let i = 0; i < 4; i++) dab(pen, tone, ex - 0.1 + i * 0.065 + k * 0.02, shore - 0.24 + k * 0.035, 0.06, 0.024);
        pen.facet(red, [ex - 0.02, shore - 0.4], [ex + 0.09, shore - 0.28], [ex - 0.02, shore - 0.28]);
        dab(pen, contour, ex + 0.02, shore - 0.265, 0.15, 0.03);
        pen.limb(single ? by(0.3) : near(look, 222, 0.42), [[ex + 0.19, shore - 0.03], [ex + 0.29, shore - 0.025]], [0.035, 0.012], 0.012);
      }
      // The wall
      const stone = single ? by(night ? 0.46 : 0.5) : leap(lerpColor(wood, pale, 0.4), violet);
      pen.flat(stone, -halfX - 0.1, shore - 0.02, halfX * 2 + 0.2, 0.1);
      for (const i of places(halfX, offX, 0.24, 0.2)) dab(pen, lerpColor(stone, i % 2 ? pale : contour, 0.3), i * 0.24 + offX, shore + 0.03, 0.19, 0.045);
    }
    for (const row of rows) {
      const wall = row * down + offY - 0.18;
      const shift = wrap(row, 2) * bay * 0.5 + offX;
      const sky = skyOf(row - 1);
      const shore = wall;
      // A red tree dives in, with its roots in the air
      for (const b of places(halfX, shift, bay, 1.4)) {
        const x = b * bay + shift - 1.22;
        const trunk = distinct(water, [leap(wood, violet), wood, ink], 60);
        const crown = single ? by(0.4) : leap(leaf, red);
        const top: Dot = [x + 0.3, shore - 0.34];
        for (const [dx, dy, ex, ey] of [[0.06, -0.1, 0.02, -0.2], [0.13, -0.05, 0.2, -0.12], [0.12, 0.03, 0.24, 0.05], [-0.04, -0.08, -0.1, -0.13]]) pen.limb(trunk, [top, [top[0] + dx, top[1] + dy], [top[0] + ex, top[1] + ey]], [0.045, 0.03, 0.01], 0.014);
        pen.limb(trunk, [[top[0] + 0.02, top[1] - 0.02], [x + 0.17, shore - 0.13], [x + 0.03, shore + 0.12]], [0.055, 0.06, 0.05], 0.014);
        for (const s of [-1, 1]) pen.limb(trunk, [[x + 0.1, shore - 0.02], [x + 0.04 + s * 0.13, shore + 0.04], [x + s * 0.17, shore + 0.13]], [0.03, 0.026, 0.02], 0.014);
        const clump = (cx: number, cy: number, r: number) => daub(pen, crown, contour, Array.from({ length: 10 }, (_, i): Dot => polar(r * (i % 2 ? 1.04 : 0.98), (i / 10) * TAU, cx, cy)), 0.018);
        for (const [cx, cy, r] of [[-0.2, 0.2, 0.13], [0.2, 0.2, 0.13], [-0.12, 0.08, 0.1], [0.1, 0.07, 0.11]]) clump(x + cx, shore + cy, r);
        clump(x, shore + 0.2, 0.16);
        for (const [dx, dy, turn] of [[-0.23, 0.17, -0.5], [-0.1, 0.06, 0.4], [0.02, 0.1, -0.4], [0.12, 0.05, 0.4], [0.24, 0.2, 0.5], [-0.2, 0.26, 0.3], [0.19, 0.27, -0.2]]) dab(pen, lerpColor(crown, single ? pale : orange, 0.7), x + dx, shore + dy, 0.09, 0.04, turn);
        const dark = distinct(crown, [contour, white], 90);
        for (const s of [-1, 1]) pen.arc(dark, 0.018, x + s * 0.065, shore + 0.21, 0.03, Math.PI * 1.1, Math.PI * 1.9);
        pen.disc(dark, x, shore + 0.265, 0.028, 0.022);
        // The splash
        for (const [dx, dy, turn] of [[-0.36, 0.2, 0.9], [-0.33, 0.32, 0.2], [0.35, 0.2, -0.9], [0.33, 0.32, -0.2]]) dab(pen, distinct(water, [white, ink], 40), x + dx, shore + dy, 0.12, 0.034, turn);
      }

      // Bathers in three lanes, boats in the first of them
      for (let lane = 0; lane < 3; lane++) for (const i of places(halfX, shift + lane * 0.31, across, 0.8)) {
        const own = rolls(placeAt(row, i, 1 + lane), 14);
        const x = i * across + shift + lane * 0.31 + (own[0] - 0.5) * 0.12;
        const y = wall + 0.3 + lane * 0.25 + (own[1] - 0.5) * 0.04;
        const serial = i + lane * 2 + row * 3;
        if (lane === 0 && wrap(i, 4) !== 1) continue;
        if (lane === 0) {
          // A boat with a sail in two colours
          const hull = distinct(water, [cycle(wild, serial, firstColor), ...wild, ink], 80);
          const sail = distinct(sky, [cycle(wild, serial + 2, firstColor), ...wild, white], 80);
          pen.at(x, y + 0.02, 0.92 * boatSize, (p) => {
            p.line(contour, 0.026, [0.02, -0.06], [0, -0.72]);
            daub(p, sail, contour, [[0.04, -0.7], [0.2, -0.42], [0.42, -0.16], [0.2, -0.12], [0.04, -0.14]]);
            daub(p, distinct(sail, [white, gold, ink], 70), contour, [[-0.03, -0.62], [-0.16, -0.34], [-0.3, -0.15], [-0.14, -0.12], [-0.03, -0.14]]);
            for (const [a, b] of [[0.1, -0.44], [0.16, -0.32]]) dab(p, lerpColor(sail, pale, 0.45), a + 0.02, b, 0.1, 0.04, 0.9);
            daub(p, hull, contour, [[-0.46, -0.1], [0, -0.07], [0.48, -0.11], [0.36, 0.09], [0, 0.12], [-0.34, 0.09]]);
            dab(p, distinct(hull, [gold, white, ink], 70), 0, 0, 0.66, 0.05);
          }, (own[2] - 0.5) * 0.1, own[3] < 0.5);
          // Its colours lie on the water
          for (const [k, tone] of [hull, sail, hull].entries()) dab(pen, tone, x + (k - 1) * 0.13, y + 0.17 + k * 0.03, 0.2, 0.034);
          continue;
        }
        if (own[4] > crowd) continue;
        const cold = wrap(serial * 2 + Math.floor(firstJob * 9), 9) === 0;
        const stroke: Stroke = cold ? 'cold' : (['crawl', 'wave', 'float', 'ring', 'crawl', 'legs'] as const)[wrap(serial * 5 + Math.floor(firstStroke * 6), 6)];
        const green = single ? by(0.56) : near(look, 130, 0.62);
        const plain = pick(look.skins, own[5]);
        const skin = cold ? green : leap(plain, lerpColor(plain, cycle([orange, gold, pink, plain], serial, own[6]), single ? 0 : 0.3));
        const suit = distinct(water, [cycle(wild, serial, firstColor + 0.4), ...wild, white, ink], 85);
        const swimmer: Bather = { skin, hair: distinct(skin, [leap(pick(look.hairs, own[7]), cycle([contour, violet, red], serial, 0)), contour, white], 70), suit, mark: distinct(suit, [white, gold, contour], 80), contour, foam: distinct(water, [white, ink], 40) };
        pen.at(x, y + (stroke === 'wave' || stroke === 'cold' ? 0.03 : 0), 0.74, (p) => bather(p, stroke, swimmer), (own[8] - 0.5) * 0.12, own[9] < 0.5);
        for (const s of [-1, 1]) dab(pen, s < 0 ? dashes[0] : dashes[dashes.length - 1], x + s * 0.12, y + 0.035, 0.24, 0.042);
      }

    }
    ctx.restore();
  },
};
