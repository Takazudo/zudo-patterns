import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dancerSize', label: 'Dancer Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'moves', label: 'Moves', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'lesson', label: 'Lesson', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.23, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.13, -0.5], [0.2, -0.54]], feet: [[-0.17, -0.03], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.06, -1.09], [-0.1, -1.09]], feet: [[-0.15, -0.02], [0.13, 0]], arms: [1, -1], mood: 'puff' },
  push: { hip: [-0.16, -0.42], neck: [0.06, -0.68], hands: [[0.34, -0.72], [0.34, -0.6]], feet: [[-0.42, 0], [-0.08, 0]], mood: 'puff' },
  pull: { hip: [-0.1, -0.42], neck: [-0.22, -0.72], hands: [[0.16, -0.62], [0.1, -0.58]], feet: [[0.18, 0], [0.04, 0]], mood: 'puff' },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.22, -0.62], [0.24, -0.58]], feet: [[-0.07, 0], [0.08, 0]] },
  look: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.92], [0.24, -0.88]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] },
  sit: { hip: [0, -0.04], neck: [0, -0.36], hands: [[0.16, -0.14], [0.2, -0.1]], feet: [[0.24, 0.26], [0.2, 0.28]] },
  sitFront: { hip: [0, -0.04], neck: [0, -0.36], hands: [[-0.15, -0.12], [0.15, -0.12]], feet: [[-0.09, 0.26], [0.09, 0.26]], face: 0 },
  floor: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.18], [0.2, -0.14]], feet: [[0.34, -0.03], [0.3, 0]], legs: [-1, -1] },
  bend: { hip: [-0.06, -0.44], neck: [0.18, -0.62], hands: [[0.3, -0.34], [0.34, -0.3]], feet: [[-0.09, 0], [0.09, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.22, -0.98], [0.24, -0.76]], feet: [[0.05, -0.12], [-0.02, 0]] },
  row: { hip: [0, -0.04], neck: [-0.08, -0.35], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.3, 0.06], [0.28, 0.08]], legs: [-1, -1] },
} satisfies Record<string, Pose>;

type Stance = keyof typeof STANCES;

/** A stance with a few parts changed */
const posed = (stance: Stance, change: Partial<Pose> = {}): Pose => ({ ...STANCES[stance], ...change });

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** A place on a smooth line, `t` from 0 to 1 */
function placeOn(points: readonly Dot[], t: number): Dot {
  const spots = sampleLimb(points, [0], 14);
  const at = Math.max(0, Math.min(spots.length - 1.001, t * (spots.length - 1)));
  const [a, b] = [spots[Math.floor(at)], spots[Math.floor(at) + 1]];
  return [mix(a[0], b[0], at % 1), mix(a[1], b[1], at % 1)];
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

// ── Skeletons, one unit tall, standing on y = 0 ─────────

interface Studio {
  look: Look;
  bone: string;
  socket: string;
  cheek: string;
  gold: string;
  paints: string[];
  /** How far the dancers go, 0 to 1 */
  verve: number;
}

type Part = 'arm' | 'leg' | 'ribs' | 'hip' | 'head';
interface Dress {
  skirt?: string;
  /** A short, wide skirt that stands out */
  tutu?: boolean;
  tie?: string;
  shoes?: string;
  hat?: 'top' | 'bow' | 'flower' | 'cap' | 'beret';
  hatColor?: string;
  /** The bone the lesson is about */
  lit?: Part;
  headless?: boolean;
  /** No near leg from the knee on */
  short?: boolean;
  small?: boolean;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** A long bone with two knobs at each end */
function boneOf(pen: Pen, color: string, a: Dot, b: Dot, w: number) {
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (pen.pixel < 60) return pen.limb(color, [a, b], [w * 1.2, w * 1.2]);
  pen.at(a[0], a[1], 1, (p) => p.form(color, (c) => {
    const k = w * 1.02;
    c.moveTo(k, -w * 0.72);
    c.lineTo(long - k, -w * 0.72);
    c.arc(long, -k * 0.86, k, Math.PI * 0.94, Math.PI * 0.42);
    c.arc(long, k * 0.86, k, -Math.PI * 0.42, -Math.PI * 0.94);
    c.lineTo(k, w * 0.72);
    c.arc(0, k * 0.86, k, -Math.PI * 0.06, -Math.PI * 1.42);
    c.arc(0, -k * 0.86, k, Math.PI * 1.42, Math.PI * 0.06);
    c.closePath();
  }), turn);
}

function skull(pen: Pen, studio: Studio, bone: string, face: number, mood: Mood = 'smile') {
  if (face < 0) return pen.at(0, 0, 1, (p) => skull(p, studio, bone, 1, mood), 0, true);
  const { socket, cheek } = studio;
  const cx = face ? 0.26 : 0;
  const open = mood === 'laugh' || mood === 'open';
  pen.box(bone, cx - 0.5, 0.36, 1, open ? 0.78 : 0.6, [0.1, 0.1, 0.34, 0.34]);
  pen.form(bone, (c) => c.ellipse(0, -0.12, 1, 0.92, 0, 0, TAU));
  pen.disc(bone, cx, 0.5, 0.45, 0.22);
  for (const s of [-1, 1]) {
    const x = cx + s * 0.38;
    if (mood === 'laugh' || mood === 'sleep' || mood === 'shut') pen.arc(socket, 0.15, x, mood === 'laugh' ? 0.1 : -0.08, 0.2, mood === 'laugh' ? Math.PI + 0.1 : 0.1, mood === 'laugh' ? TAU - 0.1 : Math.PI - 0.1);
    else pen.disc(socket, x, -0.04, 0.2, 0.27, s * 0.12);
    pen.disc(cheek, cx + s * 0.62, 0.32, 0.16, 0.11);
  }
  pen.facet(socket, [cx, 0.14], [cx + 0.09, 0.31], [cx - 0.09, 0.31]);
  if (open) pen.form(socket, (c) => {
    c.moveTo(cx - 0.32, 0.56);
    c.quadraticCurveTo(cx, 0.64, cx + 0.32, 0.56);
    c.quadraticCurveTo(cx + 0.2, 0.98, cx, 0.98);
    c.quadraticCurveTo(cx - 0.2, 0.98, cx - 0.32, 0.56);
  }, 0);
  else pen.arc(socket, 0.075, cx, 0.36, 0.4, 0.18 * Math.PI, 0.82 * Math.PI);
  if (pen.pixel > 12) for (const [x, y] of [[-0.18, 0.7], [0, 0.74], [0.18, 0.7]]) pen.line(open ? bone : socket, 0.05, [cx + x, y - (open ? 0.1 : 0.08)], [cx + x, y + (open ? -0.02 : 0.1)]);
}

function hatOn(pen: Pen, { hat, hatColor = '' }: Dress, studio: Studio) {
  const { look } = studio;
  const band = distinct(hatColor, [studio.gold, look.pale, look.ink], 80);
  if (hat === 'top') {
    pen.box(hatColor, -0.62, -2.05, 1.24, 1.25, [0.12, 0.12, 0, 0]);
    pen.flat(band, -0.6, -1.14, 1.2, 0.26);
    pen.box(hatColor, -1.06, -0.92, 2.12, 0.2, 0.1);
  } else if (hat === 'bow') {
    for (const s of [-1, 1]) pen.blob(hatColor, [[0, -1.02], [s * 0.5, -1.46], [s * 0.86, -1.36], [s * 0.86, -0.78], [s * 0.5, -0.74]]);
    pen.ball(band, 0, -1.02, 0.19);
  } else if (hat === 'flower') {
    for (let i = 0; i < 5; i++) pen.ball(hatColor, ...polar(0.26, (i / 5) * TAU, 0.6, -0.78), 0.22);
    pen.disc(band, 0.6, -0.78, 0.18);
  } else if (hat === 'cap') {
    pen.blob(hatColor, [[-1, -0.42], [-0.86, -1.08], [0, -1.3], [0.86, -1.08], [1, -0.42], [0, -0.58]]);
    pen.limb(hatColor, [[0.5, -0.56], [1.5, -0.42]], [0.13, 0.08]);
  } else if (hat === 'beret') {
    pen.blob(hatColor, [[-1.1, -0.6], [-0.8, -1.18], [0.3, -1.3], [1.24, -0.86], [0.9, -0.5]]);
    pen.limb(hatColor, [[0.05, -1.24], [0.12, -1.46]], [0.07, 0.06]);
  }
}

/** The same joints as a person, but nothing to hide them */
function skeleton(pen: Pen, studio: Studio, pose: Pose, dress: Dress = {}) {
  const { look, verve, gold } = studio;
  // A shy class stays closer to standing still
  const calm = STANCES.stand;
  const soft = (from: readonly number[], to: Dot, by = verve): Dot => [mix(from[0], to[0], by), mix(from[1], to[1], by)];
  const { face = 1, nod = 0, mood } = pose;
  const hip = soft(calm.hip, pose.hip, 0.5 + verve * 0.5);
  const neck = soft(calm.neck, pose.neck, 0.5 + verve * 0.5);
  const hands = pose.hands.map((hand, i) => soft(calm.hands[i], hand)) as [Dot, Dot];
  const feet = pose.feet.map((foot, i) => soft(calm.feet[i], foot)) as [Dot, Dot];
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const tone = (part: Part, far = false) => (dress.lit === part ? gold : far ? deep(look, studio.bone, 0.13) : studio.bone);
  const tiny = pen.pixel < 60;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const color = tone('arm', !i);
    const start = at(0.12, front ? side * 0.1 : side * way * 0.03);
    const joint = elbow(start, hands[i], 0.175, 0.165, arms[i]);
    boneOf(pen, color, start, joint, 0.021);
    boneOf(pen, color, joint, hands[i], 0.018);
    const reach = Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]);
    pen.at(hands[i][0], hands[i][1], 1, (p) => {
      if (!tiny) for (const a of [-0.55, 0, 0.55]) p.limb(color, [[0.012, a * 0.02], polar(0.074, a)], [0.012, 0.012]);
      p.ball(color, 0.006, 0, 0.026);
    }, reach);
    const held = dress.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const color = tone('leg', !i);
    const start = at(1.02, (i ? 1 : -1) * (front ? 0.055 : 0.025 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.232, 0.222, legs[i]);
    boneOf(pen, color, start, knee, 0.026);
    if (dress.short && i) return;
    boneOf(pen, color, knee, ankle, 0.022);
    pen.ball(color, knee[0], knee[1], 0.03);
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    const flat = ankle[1] > -0.06;
    pen.at(ankle[0], ankle[1], 1, (p) => {
      if (dress.shoes) p.form(dress.shoes, (c) => {
        c.moveTo(-0.04, -0.045);
        c.lineTo(0.02, -0.045);
        c.quadraticCurveTo(0.06, -0.01, 0.11, 0);
        c.quadraticCurveTo(0.13, 0.03, 0.1, 0.03);
        c.lineTo(-0.045, 0.03);
        c.closePath();
      });
      else if (tiny) p.limb(color, [[-0.02, 0.01], [0.09, 0.014]], [0.022, 0.014]);
      else {
        p.ball(color, -0.016, 0.006, 0.028);
        for (const y of [-0.004, 0.016]) p.limb(color, [[0, y], [0.1, y + 0.006]], [0.013, 0.013]);
      }
    }, flat ? 0 : toe > 0 ? shin - 0.7 : shin - Math.PI + 0.7, toe < 0);
  };

  arm(0);
  leg(0);
  leg(1);
  // Spine, hip and ribs
  const pelvis = tone('hip');
  pen.at(hip[0], hip[1], 1, (p) => {
    p.form(pelvis, (c) => {
      c.moveTo(0, 0.045);
      c.bezierCurveTo(-0.05, 0.03, -0.12, 0.03, -0.12, -0.045);
      c.bezierCurveTo(-0.11, -0.09, -0.03, -0.08, 0, -0.04);
      c.bezierCurveTo(0.03, -0.08, 0.11, -0.09, 0.12, -0.045);
      c.bezierCurveTo(0.12, 0.03, 0.05, 0.03, 0, 0.045);
    });
    if (!tiny) for (const s of [-1, 1]) p.disc(studio.socket, s * 0.055, -0.012, 0.018, 0.022);
  }, axis);
  const ribs = tone('ribs');
  for (let i = 0; i < 9; i++) if (!tiny || i % 2) pen.ball(ribs, ...at(-0.08 + i * 0.118, 0), 0.024, 0.017, axis);
  const width = front ? 0.118 : 0.104;
  for (const [i, wide] of [0.82, 1, 0.98, 0.78].entries()) {
    if (tiny && i % 2) continue;
    const a = 0.13 + i * 0.145;
    for (const s of [-1, 1]) pen.limb(ribs, [at(a - 0.02, 0), at(a - 0.05, s * width * wide * 0.7), at(a + 0.05, s * width * wide), at(a + 0.12, s * width * wide * 0.52)], [0.017, 0.017, 0.015, 0.01]);
  }
  pen.limb(ribs, [at(0.1, front ? 0 : way * 0.02), at(0.5, front ? 0 : way * 0.02)], [0.02, 0.014]);
  if (dress.skirt) {
    const color = dress.skirt;
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.232, 0.222, legs[i]));
    const drop = dress.tutu ? 0.1 : Math.min(0.26, Math.max(knees[0][1], knees[1][1]) - hip[1] + 0.03);
    const spread = dress.tutu ? 0.3 : 0.14 + Math.abs(knees[0][0] - knees[1][0]) * 0.42;
    pen.at(hip[0], hip[1], 1, (p) => {
      const trace = (c: Ctx) => {
        c.moveTo(-0.085, -0.08);
        c.quadraticCurveTo(-0.1, 0, -spread, drop * 0.8);
        for (let i = 0; i < 6; i++) c.quadraticCurveTo(-spread + (i + 0.5) * spread / 3, drop + (i % 2 ? 0.01 : 0.06), -spread + (i + 1) * spread / 3, drop * (0.8 + Math.sin(((i + 1) / 6) * Math.PI) * 0.2));
        c.quadraticCurveTo(0.1, 0, 0.085, -0.08);
        c.closePath();
      };
      p.form(color, trace);
      const fold = deep(look, color, 0.22);
      if (!tiny) for (let i = 1; i < 6; i++) p.line(fold, 0.012, [mix(-0.07, 0.07, i / 6), -0.05], [mix(-spread, spread, i / 6), drop * 0.86]);
      p.box(distinct(color, [gold, look.pale, look.ink], 80), -0.095, -0.1, 0.19, 0.045, 0.02);
    }, axis * 0.7);
  }
  if (dress.tie) pen.at(...at(0.02, 0), 1, (p) => {
    p.poly(dress.tie!, [[-0.02, 0.02], [0.02, 0.02], [0.045, 0.2], [0, 0.25], [-0.045, 0.2]]);
    p.poly(dress.tie!, [[-0.034, -0.015], [0.034, -0.015], [0.02, 0.03], [-0.02, 0.03]]);
  }, axis * 0.4 + 0.12);
  const size = dress.small ? 0.16 : 0.142;
  const lean = axis * 0.75 + nod * verve;
  if (!dress.headless) pen.at(neck[0] + Math.sin(lean) * (size + 0.02), neck[1] - Math.cos(lean) * (size + 0.02), size, (p) => {
    skull(p, studio, tone('head'), face, mood);
    hatOn(p, dress, studio);
  }, lean, false, 0.13);
  arm(1);
}

/** A round arrow that says which way to turn */
function swing(pen: Pen, color: string, x: number, y: number, rx: number, ry: number, from: number, to: number, width = 0.034) {
  const points = Array.from({ length: 9 }, (_, i): Dot => {
    const a = mix(from, to, i / 8);
    return [x + Math.cos(a) * rx, y + Math.sin(a) * ry];
  });
  const [a, b] = [points[7], points[8]];
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  pen.limb(color, points, [width * 0.35, width * 0.7, width]);
  pen.at(b[0], b[1], 1, (p) => p.poly(color, [[-0.02, -width * 2.5], [width * 3.6, 0], [-0.02, width * 2.5]]), turn);
}

/** Dances on its hind legs and leaves all bones where they are */
function boneDog(pen: Pen, studio: Studio, mood: Mood, collar: string) {
  const { bone, look } = studio;
  const far = deep(look, bone, 0.13);
  boneOf(pen, far, [0.02, -0.2], [0.13, -0.02], 0.022);
  boneOf(pen, far, [0.07, -0.42], [0.24, -0.38], 0.018);
  pen.curve(look.ink, 0.045, [[-0.05, -0.18], [-0.2, -0.16], [-0.27, -0.3]]);
  pen.curve(bone, 0.028, [[-0.05, -0.18], [-0.2, -0.16], [-0.27, -0.3]]);
  for (let i = 0; i < 6; i++) pen.ball(bone, mix(-0.02, 0.05, i / 5), mix(-0.16, -0.5, i / 5), 0.026, 0.02);
  for (const [i, w] of [0.09, 0.105, 0.09].entries()) pen.stroke(look.ink, 0.034, (c) => c.ellipse(0.035, -0.42 + i * 0.066, w, 0.036, -0.2, 0, TAU));
  for (const [i, w] of [0.09, 0.105, 0.09].entries()) pen.stroke(bone, 0.02, (c) => c.ellipse(0.035, -0.42 + i * 0.066, w, 0.036, -0.2, 0, TAU));
  boneOf(pen, bone, [-0.03, -0.18], [-0.06, -0.02], 0.025);
  for (const x of [-0.05, 0.15]) pen.limb(bone, [[x, -0.012], [x + 0.06, -0.008]], [0.02, 0.018]);
  boneOf(pen, bone, [0.05, -0.44], [0.2, -0.52], 0.02);
  pen.limb(collar, [[-0.02, -0.52], [0.11, -0.5]], [0.022, 0.022]);
  pen.disc(studio.gold, 0.07, -0.465, 0.022);
  pen.at(0.07, -0.63, 0.13, (p) => {
    p.box(bone, 0.1, 0.0, 1.35, 0.62, [0.2, 0.3, 0.3, 0.2]);
    p.ball(bone, 0, -0.08, 0.86, 0.78);
    p.disc(bone, 0.6, 0.25, 0.4, 0.24);
    if (mood === 'shut') p.arc(studio.socket, 0.15, 0.3, 0.02, 0.2, Math.PI + 0.1, TAU - 0.1);
    else p.disc(studio.socket, 0.3, -0.06, 0.2, 0.25);
    p.ball(studio.socket, 1.36, 0.08, 0.2, 0.16, 0, 0);
    p.curve(studio.socket, 0.08, [[0.5, 0.42], [0.9, 0.4], [1.3, 0.34]]);
    for (const x of [0.7, 0.95, 1.15]) p.line(studio.socket, 0.055, [x, 0.34], [x, 0.5]);
    p.limb(far, [[-0.5, -0.6], [-0.95, -0.35], [-0.95, 0.25]], [0.18, 0.24, 0.14]);
  }, -0.12, false, 0.13);
}

const DANCES = {
  star: { hip: [0, -0.52], neck: [0, -0.84], hands: [[-0.33, -1.06], [0.33, -1.06]], feet: [[-0.3, -0.14], [0.3, -0.14]], face: 0, mood: 'laugh' },
  kick: { hip: [0, -0.46], neck: [-0.08, -0.78], hands: [[-0.32, -0.62], [0.26, -0.92]], feet: [[-0.06, 0], [0.42, -0.62]], mood: 'laugh', legs: [-1, -1] },
  leap: { hip: [0, -0.66], neck: [0.08, -0.97], hands: [[-0.26, -1.08], [0.4, -1.12]], feet: [[-0.43, -0.6], [0.44, -0.62]], mood: 'laugh', legs: [1, -1] },
  twirl: { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.09, -1.14], [0.09, -1.14]], feet: [[0.02, 0], [0.05, -0.24]], face: 0, mood: 'shut', arms: [1, -1], legs: [1, -1] },
  disco: { hip: [0.04, -0.45], neck: [-0.02, -0.77], hands: [[-0.17, -0.4], [0.3, -1.08]], feet: [[-0.16, 0], [0.16, 0]], face: 0, mood: 'open', arms: [1, 1] },
  egypt: { hip: [0, -0.43], neck: [0, -0.75], hands: [[-0.3, -0.66], [0.27, -0.96]], feet: [[-0.2, 0], [0.18, 0]], arms: [-1, 1], legs: [-1, -1] },
  charleston: { hip: [0, -0.42], neck: [0.05, -0.74], hands: [[-0.24, -0.86], [0.3, -0.56]], feet: [[-0.3, -0.14], [0.08, 0]], mood: 'laugh', arms: [-1, 1] },
  tap: { hip: [0, -0.46], neck: [-0.03, -0.78], hands: [[-0.28, -0.7], [0.28, -0.72]], feet: [[-0.04, 0], [0.26, -0.08]], face: 0, mood: 'laugh', arms: [-1, 1] },
  plie: { hip: [0, -0.33], neck: [0, -0.65], hands: [[-0.3, -0.62], [0.3, -0.62]], feet: [[-0.17, 0], [0.17, 0]], face: 0, mood: 'shut', arms: [-1, 1] },
  arabesque: { hip: [0, -0.47], neck: [0.13, -0.76], hands: [[-0.16, -0.92], [0.47, -0.86]], feet: [[-0.46, -0.6], [0.02, 0]], mood: 'smile', legs: [1, -1] },
  hop: { hip: [0, -0.5], neck: [0.03, -0.82], hands: [[-0.28, -0.96], [0.3, -0.9]], feet: [[-0.03, -0.05], [0.2, -0.24]], mood: 'open' },
  swoon: { hip: [0.02, -0.44], neck: [-0.24, -0.64], hands: [[-0.52, -0.72], [0.02, -0.86]], feet: [[0.12, 0], [0.34, -0.34]], mood: 'shut', legs: [1, -1] },
} satisfies Record<string, Pose>;
type Dance = keyof typeof DANCES;

// ── Scenes, about two units wide, on the floor at y = 0 ─────────

interface Scene {
  studio: Studio;
  dress: (k: number) => Dress;
  arrow: (k: number) => string;
  /** Arrows and other signs of movement are drawn when this says so */
  shows: (k: number) => boolean;
  own: readonly number[];
}

const baton = (color: string, tip: string, long = 0.42, turn = -0.5) => (pen: Pen) => {
  const [x, y] = polar(long, turn);
  pen.limb(color, [[-x * 0.1, -y * 0.1], [x, y]], [0.014, 0.008]);
  pen.disc(tip, x, y, 0.02);
};

const SCENES: readonly ((pen: Pen, scene: Scene) => void)[] = [
  // The teacher shows which bone
  (pen, { studio, dress, arrow, shows, own }) => {
    const lit = (['leg', 'arm', 'ribs', 'hip'] as const)[Math.floor(own[0] * 4)];
    const targets: Record<typeof lit, Dot> = { leg: [0.34, -0.3], arm: [0.22, -0.72], ribs: [0.42, -0.62], hip: [0.42, -0.44] };
    const target = targets[lit];
    pen.at(0.5, 0, 1, (p) => {
      skeleton(p, studio, DANCES[lit === 'leg' ? 'tap' : lit === 'arm' ? 'disco' : 'egypt'], { ...dress(0), skirt: undefined, lit });
      if (shows(0)) swing(p, arrow(0), 0, -0.52, 0.42, 0.62, -0.7, 0.75);
    });
    const hand: Dot = [-0.27, -0.78];
    const [dx, dy] = [target[0] - 0.02 - hand[0], target[1] - hand[1]];
    pen.at(-0.55, 0, 1, (p) => skeleton(p, { ...studio, verve: 1 }, posed('point', { hands: [[-0.17, -0.42], [0.28, -0.78]], mood: 'open' }), { ...dress(1), hat: 'beret', hatColor: arrow(1), tie: arrow(1), held: [null, baton(studio.gold, arrow(0), Math.hypot(dx, dy) - 0.08, Math.atan2(dy, dx))] }));
  },
  // The knee has gone to the neighbour
  (pen, { studio, dress, arrow, shows }) => {
    pen.at(-0.5, 0, 1, (p) => {
      skeleton(p, studio, posed('stand', { ...DANCES.hop, feet: [[-0.03, 0], [0.24, -0.2]], mood: 'open' }), { ...dress(0), skirt: undefined, short: true });
      if (shows(1)) for (const a of [-0.5, 0.1, 0.7]) p.line(arrow(1), 0.02, polar(0.07, a, 0.25, -0.3), polar(0.13, a, 0.25, -0.3));
    });
    pen.at(0.48, 0, 1, (p) => {
      boneOf(p, studio.bone, [0.02, -0.46], [0.27, -0.42], 0.026);
      boneOf(p, studio.bone, [0.27, -0.42], [0.42, -0.24], 0.022);
      p.ball(studio.gold, 0.27, -0.42, 0.036);
      p.limb(studio.bone, [[0.42, -0.24], [0.5, -0.27]], [0.022, 0.016]);
      skeleton(p, studio, posed('stand', { ...DANCES.tap, hands: [[-0.3, -0.96], [0.3, -0.98]], feet: [[-0.13, 0], [0.09, 0]] }), { ...dress(1), skirt: undefined });
    });
    if (shows(0)) swing(pen, arrow(0), -0.04, -0.42, 0.24, 0.26, Math.PI * 1.1, TAU - 0.3, 0.028);
  },
  // Holds his head to turn faster, and the dog may join
  (pen, { studio, dress, arrow, shows, own }) => {
    pen.at(-0.42, 0, 1, (p) => {
      if (shows(0)) swing(p, arrow(0), 0, -0.48, 0.4, 0.11, Math.PI * 1.06, Math.PI * 1.94);
      const wear = dress(0);
      skeleton(p, { ...studio, verve: 1 }, posed('stand', { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.12, -1.02], [0.12, -1.02]], feet: [[0, 0], [0.05, -0.22]], legs: [1, -1], arms: [-1, 1] }), { ...wear, hat: undefined, headless: true });
      p.at(0, -1.13, 0.15, (q) => { skull(q, studio, studio.bone, 0, 'laugh'); hatOn(q, { ...wear, hat: 'bow', hatColor: arrow(1) }, studio); }, 0.2 * (own[1] - 0.5) * 4, false, 0.13);
      if (shows(0)) swing(p, arrow(0), 0, -0.48, 0.42, 0.13, 0.12 * Math.PI, 0.86 * Math.PI);
    });
    pen.at(0.5, 0, 1.12, (p) => {
      boneDog(p, studio, own[2] < 0.5 ? 'shut' : 'smile', arrow(2));
      if (shows(2)) swing(p, arrow(1), 0.03, -0.4, 0.36, 0.42, -0.6, 0.55, 0.026);
    });
  },
  // Music
  (pen, { studio, dress, arrow, shows }) => {
    const { look, gold } = studio;
    const wood = arrow(2);
    pen.at(0.36, 0, 1, (p) => {
      p.box(wood, -0.1, -0.86, 0.62, 0.84, 0.03);
      p.flat(deep(look, wood, 0.3), -0.03, -0.76, 0.48, 0.2, 0.02);
      p.flat(light(look, wood, 0.25), -0.03, -0.36, 0.48, 0.24, 0.02);
      p.box(wood, -0.13, -0.92, 0.68, 0.08, 0.03);
      p.box(wood, -0.22, -0.5, 0.74, 0.08, 0.02);
      p.box(look.pale, -0.21, -0.54, 0.6, 0.05, 0.01);
      for (let i = 0; i < 9; i++) if (i % 3 !== 2) p.flat(look.ink, -0.18 + i * 0.062, -0.54, 0.03, 0.03);
      for (const x of [-0.07, 0.44]) p.box(gold, x, -0.04, 0.06, 0.05, 0.01);
      // The metronome nods along
      p.poly(gold, [[0.24, -0.92], [0.4, -0.92], [0.35, -1.14], [0.29, -1.14]]);
      p.line(look.ink, 0.014, [0.32, -0.95], [0.41, -1.18]);
    });
    pen.at(-0.14, 0, 1, (p) => {
      p.box(gold, -0.13, -0.34, 0.26, 0.06, 0.02);
      for (const x of [-0.09, 0.09]) p.limb(gold, [[x * 0.7, -0.3], [x * 1.2, -0.02]], [0.018, 0.016]);
      skeleton(p, { ...studio, verve: 1 }, posed('stand', { hip: [0, -0.4], neck: [-0.02, -0.72], hands: [[0.3, -0.6], [0.36, -0.62]], feet: [[0.22, -0.02], [0.3, -0.02]], face: 1, mood: 'laugh', legs: [-1, -1], nod: -0.2 }), { ...dress(0), skirt: undefined, tie: arrow(0) });
    });
    // The hand that he has lent plays on its own
    if (shows(3)) for (const [x, y] of [[0.3, -1.24], [0.62, -1.36], [0.9, -1.22]]) {
      pen.ball(arrow(1), x, y, 0.036, 0.028, -0.4);
      pen.line(arrow(1), 0.018, [x + 0.03, y - 0.01], [x + 0.03, y - 0.15], [x + 0.1, y - 0.12]);
    }
    pen.at(-0.78, 0, 1, (p) => {
      skeleton(p, studio, DANCES.swoon, dress(1));
      if (shows(1)) swing(p, arrow(0), 0, -0.42, 0.42, 0.46, 0.5, -0.45, 0.028);
    });
  },
  // Two of them, one flies
  (pen, { studio, dress, arrow, shows }) => {
    pen.at(-0.24, 0, 1, (p) => skeleton(p, { ...studio, verve: 1 }, posed('cheer', { hands: [[0.16, -1.04], [0.28, -1.0]], face: 1, mood: 'laugh', feet: [[-0.16, 0], [0.13, 0]] }), { ...dress(0), skirt: undefined, tie: arrow(1), shoes: arrow(2) }));
    pen.at(0.34, -0.42, 0.98, (p) => skeleton(p, studio, { hip: [-0.1, -0.56], neck: [0.16, -0.74], hands: [[0.02, -1.02], [0.5, -0.9]], feet: [[-0.5, -0.68], [-0.36, -0.34]], mood: 'laugh', legs: [1, 1] }, { ...dress(1), tutu: true, skirt: arrow(0) }));
    if (shows(0)) swing(pen, arrow(2), 0.32, -0.5, 0.4, 0.36, Math.PI * 0.62, -0.1);
  },
  // The big leap and the small one
  (pen, { studio, dress, arrow, shows }) => {
    if (shows(0)) swing(pen, arrow(0), -0.16, -0.06, 0.74, 1.16, Math.PI * 1.12, Math.PI * 1.3);
    if (shows(0)) swing(pen, arrow(0), -0.16, -0.12, 0.64, 0.3, Math.PI * 0.8, Math.PI * 0.2, 0.024);
    pen.at(-0.16, -0.06, 1, (p) => skeleton(p, studio, DANCES.leap, { ...dress(0), tutu: true }));
    pen.at(0.78, 0, 0.66, (p) => skeleton(p, studio, DANCES.star, { ...dress(1), small: true, hat: 'bow', hatColor: arrow(1) }));
  },
  // Hats off, canes out
  (pen, { studio, dress, arrow, shows }) => {
    for (const [i, x] of [-0.68, 0, 0.68].entries()) pen.at(x, 0, 0.96, (p) => {
      const cane = (q: Pen) => {
        q.curve(studio.look.ink, 0.034, [[0, 0.1], [0.05, -0.3], [0.1, -0.36], [0.14, -0.3]]);
        q.curve(studio.gold, 0.02, [[0, 0.1], [0.05, -0.3], [0.1, -0.36], [0.14, -0.3]]);
      };
      skeleton(p, studio, i === 1 ? DANCES.tap : DANCES.kick, { ...dress(i), skirt: undefined, hat: 'top', hatColor: arrow(1), tie: arrow(i ? 0 : 2), shoes: arrow(1), held: [null, i === 1 ? cane : null] });
    });
    if (shows(0)) swing(pen, arrow(0), 0, 0.02, 0.62, 0.1, Math.PI * 0.84, Math.PI * 0.16);
  },
  // At the bar
  (pen, { studio, dress, arrow, shows }) => {
    pen.at(-0.6, 0, 1, (p) => skeleton(p, studio, posed('stand', { ...DANCES.kick, neck: [0.02, -0.78], hands: [[-0.24, -0.94], [0.34, -0.72]], feet: [[-0.04, 0], [0.38, -0.55]], mood: 'smile' }), { ...dress(0), tutu: true }));
    pen.at(0.1, 0, 1, (p) => {
      skeleton(p, studio, DANCES.plie, dress(1));
      if (shows(1)) swing(p, arrow(1), 0.0, -0.4, 0.4, 0.42, 0.55, -0.4, 0.026);
    });
    pen.at(0.76, 0, 1, (p) => skeleton(p, studio, DANCES.twirl, { ...dress(2), tutu: true, skirt: arrow(0) }));
  },
  // On his head, which holds better than the rest
  (pen, { studio, dress, arrow, shows }) => {
    pen.at(-0.42, 0, 1, (p) => {
      if (shows(0)) swing(p, arrow(0), 0, -0.05, 0.42, 0.1, Math.PI * 1.1, Math.PI * 1.9);
      p.at(0, -0.02, 1, (q) => skeleton(q, { ...studio, verve: 1 }, posed('stand', { hip: [0, -0.62], neck: [0, -0.3], hands: [[0.24, -0.02], [-0.24, -0.02]], feet: [[0.36, -0.86], [-0.3, -1.0]], arms: [1, -1], legs: [-1, 1], mood: 'laugh' }), { ...dress(0), skirt: undefined, headless: true }), 0, false);
      p.at(0, -0.13, 0.142, (q) => skull(q, studio, studio.bone, 0, 'laugh'), Math.PI, false, 0.13);
      if (shows(0)) swing(p, arrow(0), 0, -0.02, 0.44, 0.11, 0.1 * Math.PI, 0.9 * Math.PI);
    });
    pen.at(0.52, 0, 1, (p) => {
      skeleton(p, studio, DANCES.arabesque, { ...dress(1), tutu: true });
      if (shows(1)) swing(p, arrow(1), -0.06, -0.3, 0.44, 0.44, Math.PI * 0.7, Math.PI * 1.1, 0.026);
    });
  },
  (pen, { studio, dress, arrow, shows }) => {
    pen.at(-0.5, 0, 1, (p) => {
      skeleton(p, studio, DANCES.charleston, dress(0));
      if (shows(0)) swing(p, arrow(0), 0, -0.5, 0.4, 0.54, Math.PI * 0.85, Math.PI * 1.25);
    });
    pen.at(0.48, 0, 1, (p) => {
      skeleton(p, studio, DANCES.disco, dress(1));
      if (shows(1)) swing(p, arrow(1), 0, -0.56, 0.42, 0.56, 0.6, -0.55);
    });
  },
];

// scheme-mode: semantic — walls take the palette's hues, bones are its palest tone
export const skeletonDanceClass: PatternGenerator = {
  name: 'skeleton-dance-class',
  displayName: 'Skeleton Dance Class',
  description:
    'Skeletons learn to dance, and the teacher shows which bone: a knee has gone to the neighbour, one holds his head to turn faster, the dog skeleton may join and takes nothing, and everybody is light on their feet.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dancerSize = getParam(options, paramDefs, 'dancerSize');
    const moves = getParam(options, paramDefs, 'moves');
    const lesson = getParam(options, paramDefs, 'lesson');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325, 58);
    const [slideX, slideY, firstScene, firstHue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.016);
    const tone = toner(look);

    const paints = single ? [toned(look, brights[0], 0.62), toned(look, brights[0], 0.74), toned(look, brights[0], 0.52)] : [near(look, 8, 0.6), near(look, 44, 0.76), near(look, 175, 0.62), near(look, 330, 0.64)];
    const studio: Studio = {
      look,
      bone: single ? pale : lerpColor(pale, near(look, 44, 0.85), 0.16),
      socket: lerpColor(ink, brights[0], 0.12),
      cheek: single ? lerpColor(pale, ink, 0.24) : lerpColor(pale, near(look, 5, 0.6), 0.6),
      gold: single ? toned(look, brights[0], 0.7) : near(look, 42, 0.74),
      paints,
      verve: 0.35 + moves * 0.65,
    };
    const walls = single ? [0.34, 0.26, 0.3].map((level) => toned(look, brights[0], level)) : [tone(210, 0.38, 0.28), tone(285, 0.36, 0.27), tone(165, 0.36, 0.26), tone(350, 0.38, 0.28)];
    const boards = single ? toned(look, brights[0], night ? 0.42 : 0.5) : tone(30, 0.52, 0.4);

    const size = dancerSize;
    const [wide, high] = [2.16 * size, 1.56 * size];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 0.6 * size];
    const r0 = Math.floor((-halfY - offY) / high);
    const r1 = Math.ceil((halfY - offY + 1.4 * size) / high);
    for (let row = r0; row <= r1; row++) {
      const base = offY + row * high;
      const wall = walls[wrap(row + Math.floor(firstHue * 12), walls.length)];
      const [top, skirting, floorEnd] = [base - 1.34 * size, base - 0.17 * size, base + 0.24 * size];
      if (floorEnd < -halfY || top > halfY) continue;
      // Wall, panels and floor
      pen.flat(wall, -halfX, top, halfX * 2, skirting - top + 0.01);
      const lit = light(look, wall, 0.07);
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [p0, p1] = span(halfX, shift, 0.29 * size);
      for (let i = p0; i <= p1; i++) if (wrap(i, 2)) pen.flat(lit, shift + i * 0.29 * size, top, 0.29 * size, skirting - top);
      pen.flat(boards, -halfX, skirting, halfX * 2, floorEnd - skirting + 0.01);
      const plank = deep(look, boards, 0.16);
      for (const [k, y] of [0.12, 0.26, 0.42].entries()) pen.line(plank, 0.012, [-halfX, skirting + y * size], [halfX, skirting + y * size]);
      const [b0, b1] = span(halfX, shift, 0.8 * size);
      for (let i = b0; i <= b1; i++) for (const [k, [from, to]] of ([[0, 0.12], [0.12, 0.26], [0.26, 0.42], [0.42, 0.5]] as const).entries()) {
        const x = shift + (i + wrap(k * 0.37, 1)) * 0.8 * size;
        pen.line(plank, 0.012, [x, skirting + from * size], [x, skirting + to * size]);
      }
      pen.flat(light(look, wall, 0.45), -halfX, skirting - 0.05 * size, halfX * 2, 0.06 * size);
      pen.flat(deep(look, wall, 0.4), -halfX, floorEnd - 0.03, halfX * 2, 0.04);

      const [c0, c1] = span(halfX, shift, wide);
      const cells: { x: number; serial: number; own: number[]; kind: number }[] = [];
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(col, row), 14);
        const serial = col + row * 3 + Math.floor(firstScene * SCENES.length);
        cells.push({ x: shift + col * wide, serial, own, kind: wrap(serial, SCENES.length) });
      }
      // Mirrors, windows and the bar
      for (const { x, serial, own, kind } of cells) pen.at(x, base, size, (p) => {
        const frame = distinct(wall, [paints[wrap(serial, paints.length)], studio.gold, pale], 70);
        const glass = lerpColor(wall, pale, night ? 0.3 : 0.42);
        const mirror = kind === 7 || own[0] < lesson * 0.45;
        if (mirror) {
          const [mx, mw] = kind === 7 ? [-1, 2] : [-0.62, 1.24];
          p.box(frame, mx - 0.05, -1.25, mw + 0.1, 1.02, 0.04);
          p.flat(glass, mx, -1.2, mw, 0.92, 0.02);
          p.clip((c) => c.rect(mx, -1.2, mw, 0.92), () => {
            for (const s of [0.2, 0.36, 1.2]) p.facet(lerpColor(glass, pale, 0.3), [mx + s, -1.2], [mx + s + (s === 0.36 ? 0.05 : 0.18), -1.2], [mx + s - 0.24 + (s === 0.36 ? 0.05 : 0.18), -0.28], [mx + s - 0.24, -0.28]);
          });
          const pole = studio.gold;
          for (const k of [0.14, 0.86]) p.limb(pole, [[mx + mw * k, -0.24], [mx + mw * k, -0.52]], [0.016, 0.016]);
          p.limb(pole, [[mx - 0.12, -0.53], [mx + mw + 0.12, -0.53]], [0.024, 0.024]);
        } else if (own[1] < 0.55) {
          // Evening outside
          const outside = deep(look, wall, 0.5);
          p.form(frame, (c) => { c.moveTo(-0.36, -0.42); c.lineTo(-0.36, -0.92); c.arc(0, -0.92, 0.36, Math.PI, TAU); c.lineTo(0.36, -0.42); c.closePath(); });
          p.form(outside, (c) => { c.moveTo(-0.31, -0.46); c.lineTo(-0.31, -0.92); c.arc(0, -0.92, 0.31, Math.PI, TAU); c.lineTo(0.31, -0.46); c.closePath(); }, 0);
          p.disc(studio.gold, 0.13, -1.02, 0.085);
          p.disc(outside, 0.095, -1.045, 0.075);
          for (const [sx, sy] of [[-0.16, -1.04], [-0.2, -0.74], [0.18, -0.66]]) p.form(pale, (c) => starTrace(c, sx, sy, 0.035), 0);
          p.line(frame, 0.035, [0, -1.26], [0, -0.44]);
          p.line(frame, 0.035, [-0.34, -0.84], [0.34, -0.84]);
          p.box(frame, -0.42, -0.45, 0.84, 0.06, 0.02);
        } else {
          // Bunting
          const ends: Dot[] = [[-0.98, -1.26], [0, -1.02], [0.98, -1.26]];
          p.curve(light(look, wall, 0.5), 0.014, ends);
          for (let i = 0; i < 9; i++) {
            const t = (i + 0.5) / 9;
            const [fx, fy] = placeOn(ends, t);
            const flag = distinct(wall, [paints[wrap(serial + i, paints.length)], pale], 60);
            p.poly(flag, [[fx - 0.075, fy], [fx + 0.075, fy], [fx, fy + 0.15]]);
          }
        }
      });
      for (const { x, serial, own, kind } of cells) {
        const paint = (k: number) => distinct(wall, [paints[wrap(serial + k, paints.length)], paints[wrap(serial + k + 1, paints.length)], studio.gold, pale], 72);
        const dress = (k: number): Dress => {
          const [a, b, c] = [own[3 + k], own[6 + k], own[9 + k]];
          return {
            skirt: a < 0.4 ? paint(k + 1) : undefined,
            tie: a > 0.62 ? paint(k + 2) : undefined,
            shoes: b < 0.62 ? paint(k) : undefined,
            hat: b < 0.24 ? 'top' : b < 0.44 ? 'flower' : b < 0.6 ? 'cap' : b < 0.76 ? 'bow' : undefined,
            hatColor: paint(k + 3 + Math.floor(c * 3)),
          };
        };
        const shade = withAlpha(ink, 0.24);
        for (const k of [-0.5, 0.45]) pen.disc(shade, x + k * size, base + 0.03 * size, 0.36 * size, 0.055 * size);
        const scene: Scene = { studio, dress, arrow: paint, shows: (k) => wrap(own[12] + k * 0.31, 1) < moves, own };
        pen.at(x, base, size, (p) => SCENES[kind](p, scene), 0, own[13] < 0.4);
        // Those who only came to watch
        if (own[2] < lesson * 0.7) pen.at(x + wide * 0.5, base + 0.2 * size, size, (p) => {
          const bag = paint(5);
          if (own[11] < 0.4) { // A drum
            p.box(bag, -0.12, -0.2, 0.24, 0.2, 0.02);
            for (let i = 0; i < 4; i++) p.line(pale, 0.012, [-0.11 + i * 0.055, -0.17], [-0.08 + i * 0.055, -0.03]);
            p.ball(pale, 0, -0.2, 0.125, 0.036);
          } else if (own[11] < 0.7) { // Bag with a spare bone
            boneOf(p, studio.bone, [-0.02, -0.12], [0.07, -0.34], 0.022);
            p.box(bag, -0.16, -0.17, 0.32, 0.17, 0.05);
            p.arc(deep(look, bag, 0.4), 0.02, 0, -0.17, 0.07, Math.PI, TAU);
          } else { // A water bottle and shoes
            p.box(bag, -0.08, -0.24, 0.1, 0.24, 0.03);
            p.box(pale, -0.055, -0.29, 0.05, 0.05, 0.01);
            for (const x2 of [0.08, 0.16]) p.limb(paint(6), [[x2, -0.025], [x2 + 0.08, -0.015]], [0.032, 0.022]);
          }
        });
      }
    }
    ctx.restore();
  },
};
