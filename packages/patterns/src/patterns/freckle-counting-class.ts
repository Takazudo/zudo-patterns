import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'faceSize', label: 'Face Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'freckleMaps', label: 'Freckle Maps', min: 0.1, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'classmates', label: 'Classmates', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Freckle pictures. They lie across the nose, about 1.2 wide and 0.6 high. ─────────

interface FreckleMap {
  dots: readonly Dot[];
  /** Pairs that a pencil has joined */
  joined: readonly (readonly [number, number])[];
}

const ring = (count: number, at: (angle: number) => Dot): Dot[] => Array.from({ length: count }, (_, i) => at((i / count) * TAU));
const chain = (count: number, closed = true): [number, number][] => Array.from({ length: closed ? count : count - 1 }, (_, i) => [i, (i + 1) % count]);
const STAR = Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.15 : 0.35, (i / 10) * TAU - Math.PI / 2, 0, 0.02));

const MAPS: readonly FreckleMap[] = [
  // A star
  { dots: [...STAR, [-0.58, -0.08], [0.58, 0.06], [-0.5, 0.18]], joined: chain(10) },
  // A heart
  { dots: ring(14, (a) => [0.026 * 16 * Math.sin(a) ** 3, -0.0225 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))]), joined: [] },
  // A snail shell
  { dots: Array.from({ length: 19 }, (_, i): Dot => polar(0.04 + i * 0.0165, i * 0.72 + 0.4)), joined: chain(19, false) },
  // The plough in the sky
  { dots: [[-0.66, -0.12], [-0.42, -0.2], [-0.2, -0.08], [0.04, 0.02], [0.08, 0.24], [0.44, 0.24], [0.5, -0.02], [-0.5, 0.2], [0.62, -0.18]], joined: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 3]] },
  // A fish
  { dots: [...ring(12, (a) => [0.32 * Math.cos(a) - 0.06, 0.2 * Math.sin(a)]), [0.44, -0.16], [0.5, 0], [0.44, 0.16], [-0.2, -0.05]], joined: [...chain(12), [0, 12], [12, 13], [13, 14], [14, 0]] },
  // A flower
  { dots: [[0, -0.1], ...ring(7, (a) => polar(0.2, a, 0, -0.1)), [0.02, 0.18], [0.04, 0.29], [0.2, 0.2], [-0.16, 0.24]], joined: [] },
  // A small face on the face
  { dots: [...ring(14, (a) => polar(0.31, a, 0, 0.02)), [-0.11, -0.06], [0.11, -0.06], [-0.13, 0.12], [0, 0.17], [0.13, 0.12]], joined: [] },
  // A ship
  { dots: [[-0.36, 0.1], [-0.22, 0.26], [0.2, 0.26], [0.36, 0.1], [0, 0.1], [0, -0.28], [0.24, -0.02], [-0.6, 0.24], [0.58, 0.24]], joined: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 4]] },
  // The way to school
  { dots: Array.from({ length: 15 }, (_, i): Dot => [-0.63 + i * 0.09, Math.sin(i * 0.9) * 0.16 + 0.02]), joined: [] },
  // A butterfly
  { dots: [[0, -0.16], [0, 0], [0, 0.16], ...[-1, 1].flatMap((s): Dot[] => [[s * 0.18, -0.24], [s * 0.4, -0.26], [s * 0.46, -0.06], [s * 0.2, 0.02], [s * 0.36, 0.16], [s * 0.18, 0.26]])], joined: [] },
];

/** Twice a hand of plain ones on the cheeks */
const PLAIN: readonly Dot[] = [[-0.6, -0.02], [-0.44, 0.08], [-0.52, 0.2], [-0.34, -0.04], [0.6, -0.02], [0.44, 0.08], [0.52, 0.2], [0.34, -0.04], [0, 0.04]];

const HUNDREDS: readonly Dot[] = Array.from({ length: 118 }, (_, i): Dot => polar(0.083 * Math.sqrt(i + 0.5), i * 2.39996, 0, -0.02)).filter(([x, y]) => Math.hypot((x - 0.38) / 0.17, (y + 0.36) / 0.17) > 1 && Math.hypot((x + 0.38) / 0.17, (y + 0.36) / 0.17) > 1 && Math.hypot(x / 0.36, (y - 0.42) / 0.18) > 1);

// ── Heads have a radius of one. ─────────

interface Kid {
  skin: string;
  hair: string;
  style: number;
  top: string;
  trim: string;
  bow: string;
}

type Look2 = 'glad' | 'proud' | 'wow' | 'count' | 'down';

function hairBack(pen: Pen, { hair, style, bow }: Kid) {
  if (style === 0) pen.blob(hair, [[0, -1.2], [1.05, -0.8], [1.22, 0.3], [1.08, 1.02], [0, 0.9], [-1.08, 1.02], [-1.22, 0.3], [-1.05, -0.8]]);
  else if (style === 1) for (const s of [-1, 1]) {
    for (const [i, r] of [0.3, 0.28, 0.25, 0.2].entries()) pen.ball(hair, s * (1.02 + i * 0.08), 0.25 + i * 0.32, r, r * 0.86);
    pen.poly(hair, [[s * 1.18, 1.36], [s * 1.36, 1.36], [s * 1.42, 1.62], [s * 1.2, 1.6]]);
    pen.box(bow, s * 1.27 - 0.13, 1.27, 0.26, 0.12, 0.04);
  } else if (style === 2) {
    for (let i = 0; i < 11; i++) pen.ball(hair, ...polar(1.0, Math.PI * (0.92 + i * 0.116), 0, -0.12), 0.38);
  } else if (style === 4) pen.blob(hair, [[0, -1.24], [0.96, -0.9], [1.24, 0], [1.1, 0.7], [1.4, 1.5], [0.7, 1.7], [-0.7, 1.7], [-1.4, 1.5], [-1.1, 0.7], [-1.24, 0], [-0.96, -0.9]]);
  else if (style === 5) {
    pen.ball(hair, 0, -1.26, 0.42);
    pen.box(bow, -0.24, -1.02, 0.48, 0.14, 0.06);
  } else if (style === 6) for (const s of [-1, 1]) {
    pen.ball(hair, s * 0.86, -0.92, 0.42);
    pen.ball(bow, s * 0.66, -0.72, 0.13);
  } else if (style === 7) pen.blob(bow, [[0, -1.28], [1.06, -0.86], [1.28, 0.1], [1.1, 1.14], [0, 1.5], [-1.1, 1.14], [-1.28, 0.1], [-1.06, -0.86]]);
}

function hairFront(pen: Pen, { hair, style, bow }: Kid) {
  const fringe = (dip: number, sweep: number) => pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.02);
    c.bezierCurveTo(-1.32, -1.5, 1.32, -1.5, 1.02, 0.02);
    c.quadraticCurveTo(0.92, -0.42, 0.62, -0.62);
    c.quadraticCurveTo(sweep, dip, -0.5, -0.66);
    c.quadraticCurveTo(-0.9, -0.44, -1.02, 0.02);
  });
  if (style === 7) {
    pen.form(bow, (c) => {
      c.moveTo(-1.02, 0.3);
      c.bezierCurveTo(-1.36, -1.56, 1.36, -1.56, 1.02, 0.3);
      c.bezierCurveTo(1.06, -1.04, -1.06, -1.04, -1.02, 0.3);
    });
  } else if (style === 3) {
    pen.poly(hair, [[-1.02, -0.06], [-1.12, -0.56], [-0.94, -0.62], [-0.98, -1], [-0.62, -0.94], [-0.5, -1.3], [-0.14, -1.08], [0.12, -1.38], [0.34, -1.06], [0.72, -1.2], [0.72, -0.86], [1.06, -0.8], [0.96, -0.5], [1.02, -0.06], [0.84, -0.46], [0.5, -0.7], [0.28, -0.56], [0, -0.74], [-0.26, -0.56], [-0.52, -0.7], [-0.84, -0.46]]);
  } else fringe(style === 0 || style === 5 ? -0.52 : -0.9, style === 4 ? 0.5 : -0.1);
  if (style === 2) for (let i = 0; i < 6; i++) pen.ball(hair, ...polar(0.94, Math.PI * (1.14 + i * 0.144), 0, 0.04), 0.27, 0.25, 0, 0.03);
}

function drawKid(pen: Pen, kid: Kid, map: FreckleMap | null, mood: Look2, pencil: string, dotSize = 0.064) {
  const { skin, top, trim } = kid;
  const { look } = pen;
  // Shoulders
  pen.blob(top, [[-0.34, 0.98], [0.34, 0.98], [1.06, 1.24], [1.3, 1.9], [1.3, 2.6], [-1.3, 2.6], [-1.3, 1.9], [-1.06, 1.24]]);
  hairBack(pen, kid);
  pen.box(skin, -0.3, 0.7, 0.6, 0.5, 0.2);
  pen.arc(trim, 0.13, 0, 0.96, 0.36, 0.35, Math.PI - 0.35);
  if (kid.style !== 7) for (const s of [-1, 1]) pen.ball(skin, s * 1.0, 0.06, 0.2, 0.26);
  pen.ball(skin, 0, 0, 0.98, 1.02);
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.56), 0.2);
  for (const s of [-1, 1]) {
    pen.disc(cheek, s * 0.6, 0.24, 0.24, 0.19);
    if (mood === 'proud') pen.arc(feature, 0.075, s * 0.38, -0.32, 0.13, Math.PI + 0.1, TAU - 0.1);
    else if (mood === 'count') {
      if (s < 0) pen.arc(feature, 0.075, s * 0.38, -0.36, 0.13, 0.1, Math.PI - 0.1);
      else pen.disc(feature, s * 0.38, -0.34, 0.085, 0.115);
    } else pen.disc(feature, s * 0.38, mood === 'down' ? -0.3 : -0.35, 0.085, mood === 'wow' ? 0.135 : 0.115);
    pen.arc(feature, 0.045, s * 0.38, -0.44, 0.2, Math.PI + 0.75, TAU - 0.75);
  }
  if (mood === 'wow') pen.disc(feature, 0, 0.64, 0.1, 0.13);
  else if (mood === 'proud' || mood === 'glad') {
    pen.form(feature, (c) => {
      c.moveTo(-0.27, 0.54);
      c.quadraticCurveTo(0, 0.62, 0.27, 0.54);
      c.quadraticCurveTo(0, 1.0, -0.27, 0.54);
    }, 0);
    pen.disc(near(look, 355, 0.6), 0, 0.72, 0.11, 0.05);
  } else {
    pen.arc(feature, 0.07, 0, 0.46, 0.22, 0.5, Math.PI - 0.5);
    if (mood === 'count') pen.ball(near(look, 355, 0.6), 0.16, 0.68, 0.075, 0.09, 0, 0.03);
  }
  const freckle = lerpColor(lerpColor(skin, look.single ? look.ink : near(look, 18, 0.24), 0.75), look.ink, lightness(skin) < 5 ? 0.62 : 0.12);
  if (map) {
    const grow = map.dots === HUNDREDS ? 1 : 1.14;
    for (const [a, b] of map.joined) pen.line(pencil, 0.04, [map.dots[a][0] * grow, map.dots[a][1] * grow + 0.12], [map.dots[b][0] * grow, map.dots[b][1] * grow + 0.12]);
    for (const [x, y] of map.dots) pen.disc(freckle, x * grow, y * grow + 0.12, dotSize);
  } else pen.arc(lerpColor(skin, look.ink, 0.35), 0.06, 0, 0.02, 0.09, 0.3, Math.PI - 0.3);
  hairFront(pen, kid);
}

function drawDalmatian(pen: Pen, bow: string) {
  const { look } = pen;
  const white = lerpColor(look.pale, '#ffffff', 0.5);
  const dark = look.ink;
  pen.blob(white, [[-0.5, 0.8], [0.5, 0.8], [1, 1.5], [1.1, 2.6], [-1.1, 2.6], [-1, 1.5]]);
  for (const [x, y, r] of [[-0.5, 1.4, 0.13], [0.2, 1.3, 0.1], [0.6, 1.7, 0.14], [-0.2, 1.8, 0.12], [-0.7, 2, 0.1]]) pen.disc(dark, x, y, r, r * 0.86);
  pen.ball(white, 0, 0, 0.88, 0.96);
  for (const s of [-1, 1]) pen.blob(dark, [[s * 0.5, -0.86], [s * 0.96, -0.8], [s * 1.24, 0], [s * 1.08, 0.56], [s * 0.84, 0.2]]);
  pen.ball(white, 0, 0.42, 0.56, 0.44, 0, 0.03);
  pen.ball(dark, 0, 0.2, 0.2, 0.14);
  pen.stroke(dark, 0.07, (c) => {
    c.moveTo(-0.26, 0.52);
    c.quadraticCurveTo(-0.12, 0.66, 0, 0.5);
    c.quadraticCurveTo(0.12, 0.66, 0.26, 0.52);
  });
  pen.blob(near(look, 355, 0.6), [[-0.12, 0.6], [0.12, 0.6], [0.12, 0.82], [0, 0.9], [-0.12, 0.82]], 0.03);
  for (const s of [-1, 1]) pen.disc(dark, s * 0.36, -0.22, 0.1, 0.13);
  for (const [x, y, r] of [[-0.1, -0.66, 0.12], [0.3, -0.62, 0.09], [-0.44, -0.54, 0.08], [0.06, -0.4, 0.07], [0.62, 0.02, 0.08], [-0.6, 0.06, 0.09], [-0.36, 0.5, 0.05], [0.36, 0.46, 0.05], [-0.4, 0.34, 0.04], [0.44, 0.62, 0.05]]) pen.disc(dark, x, y, r);
  pen.at(0, 1, 1, (p) => {
    for (const s of [-1, 1]) p.poly(bow, [[0, 0], [s * 0.42, -0.22], [s * 0.42, 0.22]]);
    p.ball(bow, 0, 0, 0.13);
  });
}

/** An arm that comes in from the right; the hand is at (0, 0) and holds something */
function reachIn(pen: Pen, skin: string, sleeve: string, tool: (pen: Pen) => void) {
  pen.limb(sleeve, [[1.3, 0.62], [0.72, 0.36]], [0.27, 0.22]);
  pen.limb(skin, [[0.72, 0.36], [0.2, 0.1]], [0.15, 0.13]);
  tool(pen);
  pen.ball(skin, 0.08, 0.04, 0.19, 0.17);
  for (const k of [0, 1, 2]) pen.limb(skin, [[0.02 + k * 0.07, -0.1 + k * 0.03], [-0.08 + k * 0.06, 0.05 + k * 0.05]], [0.062, 0.058], 0.026);
}

const CELL_W = 1.12;
const CELL_H = 1.16;

// scheme-mode: semantic — bg and foregrounds give flat class photo grounds, skins and freckles fixed by tone
export const freckleCountingClass: PatternGenerator = {
  name: 'freckle-counting-class',
  displayName: 'Freckle Counting Class',
  description:
    'Today the class counts freckles: one has two hundred and is queen, one has one and gives it a name, the teacher finds a star picture on a nose, and a dalmatian has come with the smallest girl.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const faceSize = getParam(options, paramDefs, 'faceSize');
    const freckleMaps = getParam(options, paramDefs, 'freckleMaps');
    const classmates = getParam(options, paramDefs, 'classmates');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 92);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const grounds = single
      ? [by(night ? 0.2 : 0.8), by(night ? 0.32 : 0.62)]
      : [near(look, 195, night ? 0.32 : 0.74), near(look, 45, night ? 0.36 : 0.84), near(look, 150, night ? 0.28 : 0.68), near(look, 285, night ? 0.34 : 0.76), near(look, 10, night ? 0.32 : 0.78)];
    const yellow = nearestHue(look.brights, 45);
    const paints = single ? [by(0.2), by(0.94)] : look.brights.map((color, i) => toned(look, color, color === yellow ? 0.72 : 0.44 + (i % 2) * 0.12));
    const gold = single ? by(0.94) : near(look, 45, 0.74);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);

    const [offX, offY] = [(slideX - 0.5) * CELL_W, (slideY - 0.5) * CELL_H];
    const STORIES = 12;
    for (let row = Math.floor((-halfY - offY) / CELL_H); offY + row * CELL_H < halfY; row++) for (let col = Math.floor((-halfX - offX) / CELL_W); offX + col * CELL_W < halfX; col++) {
      const [x0, y0] = [offX + col * CELL_W, offY + row * CELL_H];
      const own = rolls(cellAt(row, col), 12);
      const story = wrap(col + row * 5 + Math.floor(first * STORIES), STORIES);
      const ground = cycle(grounds, col + row * 2, hue);
      const chalk = lerpColor(ground, night ? pale : ink, night ? 0.5 : 0.42);
      const paint = (n: number) => cycle(paints, col + row * 2 + n, hue);
      const tile = (c: Ctx) => c.rect(x0, y0, CELL_W + 0.01, CELL_H + 0.01);
      const kidOf = (n: number): Kid => {
        const roll = rolls(cellAt(row, col, 2 + n), 5);
        const skin = cycle(look.skins, col * 2 + row * 3 + n, hue);
        const top = distinct(ground, [distinct(skin, [paint(n), paint(n + 1), pale], 70), paint(n + 2), pale, ink], 60);
        const hair = distinct(skin, [pick(look.hairs, roll[1]), ...look.hairs, ink], 60);
        return { skin, hair, style: wrap(col * 3 + row * 4 + n * 3 + Math.floor(roll[2] * 2), 8), top, trim: distinct(top, [gold, pale, ink], 70), bow: distinct(ground, [distinct(hair, [paint(n + 3), paint(n + 1), gold], 80), pale, ink], 60) };
      };
      const kid = kidOf(0);
      const pictured = own[0] < freckleMaps;
      const map = pictured ? MAPS[wrap(col * 3 + row * 4 + Math.floor(hue * 10), MAPS.length)] : { dots: PLAIN, joined: [] };
      const more = own[2] < classmates;
      const pencil = distinct(kid.skin, [single ? by(0.4) : near(look, 215, 0.4), pale, ink], 70);
      const s = 0.36 * faceSize;
      const cx = x0 + CELL_W * 0.5 + (own[3] - 0.5) * 0.08;
      const cy = y0 + CELL_H * 0.5 + (own[4] - 0.5) * 0.04;
      const lean = (own[5] - 0.5) * 0.16;
      const mate = kidOf(1);
      pen.clip(tile, () => {
        pen.flat(ground, x0, y0, CELL_W + 0.02, CELL_H + 0.02);
        // The count on the wall
        const groups = 1 + Math.floor(own[6] * 3);
        for (let g = 0; g < groups; g++) {
          const gx = x0 + 0.08 + g * 0.16;
          for (let i = 0; i < 4; i++) pen.line(chalk, 0.017, [gx + i * 0.028, y0 + 0.07], [gx + i * 0.028, y0 + 0.16]);
          if (g < groups - 1) pen.line(chalk, 0.017, [gx - 0.02, y0 + 0.14], [gx + 0.105, y0 + 0.09]);
        }
        const face = (who: Kid, m: FreckleMap | null, mood: Look2, after?: (p: Pen) => void, x = cx, y = cy, size = s, turn = lean, dot?: number) => pen.at(x, y, size, (p) => {
          drawKid(p, who, m, mood, pencil, dot);
          after?.(p);
        }, turn, false, 0.036);

        if (story === 0) {
          // Two hundred: Her Majesty
          face(kid, { dots: HUNDREDS, joined: [] }, 'proud', (p) => {
            p.poly(gold, [[-0.72, -0.78], [-0.86, -1.42], [-0.42, -1.12], [0, -1.58], [0.42, -1.12], [0.86, -1.42], [0.72, -0.78]]);
            for (const [x, y] of [[-0.86, -1.44], [0, -1.6], [0.86, -1.44]]) p.ball(distinct(gold, [paint(1), ink], 80), x, y, 0.1);
            for (const x of [-0.42, 0, 0.42]) p.disc(distinct(gold, [paint(2), paint(1), ink], 80), x, -0.94, 0.09);
          }, cx, cy + 0.06, s, lean, 0.042);
        } else if (story === 1) {
          // Just one, but it has a name and a portrait
          face(kid, { dots: [[0.42, 0.06]], joined: [] }, 'proud', undefined, cx - 0.08, cy, s, lean, 0.085);
          pen.at(x0 + CELL_W * 0.75, y0 + CELL_H * 0.76, s, (p) => {
            p.box(gold, -0.62, -0.62, 1.24, 1.1, 0.05);
            p.flat(white, -0.5, -0.5, 1, 0.86);
            const brown = distinct(white, [near(look, 18, 0.34), ink], 90);
            p.ball(brown, 0, -0.08, 0.3);
            for (const k of [-1, 1]) p.disc(white, k * 0.1, -0.13, 0.036, 0.05);
            p.arc(white, 0.04, 0, -0.05, 0.12, 0.3, Math.PI - 0.3);
            for (const k of [-1, 1]) p.ball(kid.skin, k * 0.62, 0.2, 0.17, 0.2);
          }, -0.08, false, 0.036);
        } else if (story === 2) {
          // The teacher's glass makes the star large
          face(kid, MAPS[0], 'wow');
          pen.at(cx + 0.03, cy + 0.05, s, (p) => {
            reachIn(p, mate.skin, mate.top, (q) => q.line(gold, 0.13, [0.34, 0.24], [0, -0.02]));
          }, 0, false, 0.036);
          pen.at(cx - 0.06, cy + 0.01, s, (p) => {
            const lens = (c: Ctx) => c.arc(0, 0, 0.58, 0, TAU);
            p.form(gold, (c) => c.arc(0, 0, 0.68, 0, TAU));
            p.form(light(look, kid.skin, 0.28), lens, 0);
            p.clip(lens, () => {
              const big = STAR.map(([x, y]): Dot => [x * 1.45, y * 1.45]);
              for (const [a, b] of chain(10)) p.line(pencil, 0.05, big[a], big[b]);
              for (const [x, y] of big) p.disc(distinct(kid.skin, [near(look, 18, 0.22), ink], 80), x, y, 0.075);
              p.arc(white, 0.05, 0, 0, 0.5, 3.5, 4.3);
            });
          }, 0, false, 0.036);
        } else if (story === 3) {
          // The guest wins, and hides nothing
          pen.at(cx + 0.14, cy - 0.02, s, (p) => drawDalmatian(p, paint(1)), 0.06, false, 0.036);
          face({ ...kid, style: 6 }, { dots: PLAIN, joined: [] }, 'proud', undefined, x0 + 0.27, y0 + CELL_H * 0.72, s * 0.62, -0.1);
        } else if (story === 4 || story === 10) {
          // Joined with a pencil, that tickles
          face(kid, pictured ? MAPS[story === 4 ? 2 : 4] : map, 'count');
          if (more) pen.at(cx + (story === 4 ? 0.17 : 0.23), cy + 0.15, s, (p) => reachIn(p, mate.skin, mate.top, (q) => {
            q.limb(paint(3), [[0.44, -0.44], [-0.1, 0.02]], [0.075, 0.075]);
            q.poly(white, [[-0.05, 0.08], [-0.16, -0.05], [-0.3, 0.17]], 0.03);
            q.disc(ink, -0.27, 0.14, 0.04);
          }), 0, false, 0.036);
        } else if (story === 7) {
          // One of them walks away
          face(kid, map, 'down');
          pen.at(cx + 0.19, cy - 0.02, 0.17, (p) => {
            const red = single ? by(0.3) : near(look, 6, 0.5);
            for (const k of [-1, 0, 1]) p.line(ink, 0.07, [-0.52, k * 0.24], [0.52, k * 0.24]);
            p.ball(ink, 0, -0.42, 0.24, 0.18);
            p.ball(red, 0, 0, 0.42, 0.46);
            p.line(ink, 0.06, [0, -0.44], [0, 0.44]);
            for (const [x, y] of [[-0.2, -0.16], [0.2, -0.16], [-0.2, 0.18], [0.2, 0.18]]) p.disc(ink, x, y, 0.09);
          }, 0.7, false, 0.07);
        } else if (story === 8) {
          // Counts with all fingers
          face(kid, map, 'count');
          for (const k of [-1, 1]) pen.at(cx + k * 0.4, cy + 0.37, s, (p) => {
            p.limb(kid.top, [[-k * 0.1, 0.8], [0, 0.3]], [0.24, 0.2]);
            for (let i = 0; i < 4; i++) p.limb(kid.skin, [[-0.17 + i * 0.115, 0], [-0.27 + i * 0.18, k < 0 && i > 1 ? -0.08 : -0.42 - (i % 3 ? 0.07 : 0)]], [0.072, 0.066]);
            p.limb(kid.skin, [[-k * 0.1, 0.12], [-k * 0.36, -0.04]], [0.08, 0.07]);
            p.ball(kid.skin, 0, 0.08, 0.24, 0.23);
          }, 0, false, 0.036);
        } else if (story === 9) {
          // Had none, and helps with a brush
          face(kid, { dots: PLAIN.slice(0, 6), joined: [] }, 'count', undefined, cx - 0.05);
          pen.at(cx + 0.2, cy + 0.1, s, (p) => reachIn(p, kid.skin, kid.top, (q) => {
            q.line(gold, 0.09, [0.4, -0.5], [-0.06, 0]);
            q.limb(steelOf(look), [[-0.02, -0.04], [-0.1, 0.04]], [0.07, 0.07], 0.026);
            q.blob(near(look, 18, 0.26), [[-0.05, 0.06], [-0.14, -0.02], [-0.29, 0.13], [-0.18, 0.16]], 0.026);
          }), 0, false, 0.036);
        } else {
          face(kid, map, story === 5 ? 'glad' : story === 11 ? 'wow' : 'proud');
          // Somebody small looks over the edge and compares
          if (more && own[7] < 0.6) face({ ...mate, style: wrap(mate.style, 2) ? 6 : 3 }, { dots: PLAIN, joined: [] }, own[8] < 0.5 ? 'wow' : 'glad', undefined, x0 + CELL_W * (own[9] < 0.5 ? 0.17 : 0.83), y0 + CELL_H * 0.86, s * 0.5, own[9] < 0.5 ? 0.12 : -0.12);
        }
      });
      // White frames as in a class photo
      pen.stroke(white, 0.034, tile);
    }
    ctx.restore();
  },
};

const steelOf = (look: Look) => lerpColor(look.ink, look.pale, 0.66);
