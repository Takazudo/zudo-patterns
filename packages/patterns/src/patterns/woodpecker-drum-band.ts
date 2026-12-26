import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'drumming', label: 'Drumming', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'trees', label: 'Trees (holes and neighbours)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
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
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Animals ─────────

type Kind = 'bear' | 'cat' | 'dog' | 'mouse' | 'rabbit' | 'fox' | 'pig' | 'monkey' | 'elephant' | 'zebra' | 'giraffe' | 'lion' | 'panda' | 'frog' | 'sloth' | 'koala' | 'crocodile' | 'owl';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Kind, fur: string, mark: string, mood: Mood = 'smile') {
  const { look } = pen;
  const belly = light(look, fur, 0.55);
  const feature = distinct(fur, [look.ink, look.pale], 95);
  const cheek = lerpColor(belly, look.single ? look.ink : near(look, 8, 0.5), 0.3);
  const sides = [-1, 1] as const;
  // Ears and horns
  for (const s of sides) {
    if (kind === 'bear' || kind === 'panda' || kind === 'lion') {
      if (kind !== 'lion') {
        pen.ball(kind === 'panda' ? mark : fur, s * 0.74, -0.78, 0.36);
        pen.disc(kind === 'panda' ? mark : belly, s * 0.74, -0.76, 0.18);
      }
    } else if (kind === 'mouse' || kind === 'koala' || kind === 'monkey') {
      const [x, y, r] = kind === 'mouse' ? [0.82, -0.78, 0.56] : kind === 'koala' ? [1.02, -0.42, 0.52] : [1.02, 0, 0.36];
      pen.ball(fur, s * x, y, r);
      pen.disc(cheek, s * x, y, r * 0.58);
    } else if (kind === 'cat' || kind === 'fox') {
      pen.form(fur, (c) => {
        c.moveTo(s * 0.98, 0);
        c.quadraticCurveTo(s * 1.14, -0.8, s, -1.3);
        c.quadraticCurveTo(s * 0.5, -1.1, s * 0.12, -0.72);
        c.closePath();
      });
      pen.facet(kind === 'fox' ? mark : cheek, [s * 0.84, -0.5], [s * 0.92, -1.06], [s * 0.42, -0.8]);
    } else if (kind === 'rabbit') {
      pen.limb(fur, [[s * 0.36, -0.7], [s * 0.5, -1.5], [s * 0.62, -1.95]], [0.2, 0.28, 0.14]);
      pen.limb(cheek, [[s * 0.38, -0.9], [s * 0.5, -1.5], [s * 0.6, -1.8]], [0.09, 0.14, 0.05], 0);
    } else if (kind === 'pig') pen.poly(fur, [[s * 0.25, -0.8], [s * 0.95, -1.2], [s * 0.9, -0.4]]);
    else if (kind === 'elephant') pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1], [s * 1.95, -0.2], [s * 1.6, 0.6], [s * 1, 0.7], [s * 0.7, 0.2]]);
    else if (kind === 'zebra' || kind === 'giraffe') {
      pen.limb(fur, [[s * 0.5, -0.7], [s * 0.98, -1.06]], [0.2, 0.12]);
      if (kind === 'giraffe') {
        pen.limb(fur, [[s * 0.26, -0.8], [s * 0.3, -1.35]], [0.1, 0.09]);
        pen.ball(mark, s * 0.3, -1.42, 0.16);
      }
    } else if (kind === 'owl') pen.poly(mark, [[s * 0.2, -0.86], [s * 0.86, -1.34], [s * 0.94, -0.4]]);
  }
  if (kind === 'lion') for (let i = 0; i < 12; i++) pen.ball(mark, ...polar(0.98, (i / 12) * TAU), 0.42);
  if (kind === 'lion') pen.disc(mark, 0, 0, 1.05);
  if (kind === 'zebra') pen.limb(mark, [[0, -0.7], [0.02, -1.25]], [0.26, 0.2]);
  // Skull
  const long = kind === 'zebra' || kind === 'giraffe';
  const skull: Dot[] = long
    ? [[0, -0.92], [0.56, -0.78], [0.7, -0.2], [0.52, 0.5], [0.56, 0.98], [0, 1.24], [-0.56, 0.98], [-0.52, 0.5], [-0.7, -0.2], [-0.56, -0.78]]
    : kind === 'frog'
      ? [[0, -0.62], [0.7, -0.6], [1.14, 0.1], [0.84, 0.68], [0, 0.84], [-0.84, 0.68], [-1.14, 0.1], [-0.7, -0.6]]
      : [[0, -0.92], [0.62, -0.78], [0.98, -0.16], [0.86, 0.5], [0, 0.88], [-0.86, 0.5], [-0.98, -0.16], [-0.62, -0.78]];
  if (kind === 'frog') for (const s of sides) pen.ball(fur, s * 0.56, -0.62, 0.38);
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(fur, trace);
  pen.clip(trace, () => {
    if (kind === 'zebra') for (const y of [-0.62, -0.3, 0.06, 0.42]) for (const s of sides) pen.limb(mark, [[s * 0.9, y - 0.12], [s * 0.2, y + 0.08]], [0.12, 0.02], 0);
    if (kind === 'giraffe') for (const [x, y] of [[-0.4, -0.55], [0.42, -0.5], [0, -0.2], [-0.5, 0.2], [0.5, 0.24]]) pen.disc(mark, x, y, 0.17, 0.14);
    if (kind === 'panda' || kind === 'sloth') for (const s of sides) pen.disc(mark, s * 0.44, 0.02, 0.32, kind === 'panda' ? 0.36 : 0.2, s * 0.5);
    if (kind === 'fox') for (const s of sides) pen.disc(belly, s * 0.62, 0.56, 0.56, 0.5);
    if (kind === 'monkey') {
      for (const s of sides) pen.disc(belly, s * 0.34, -0.08, 0.42, 0.44);
      pen.disc(belly, 0, 0.46, 0.68, 0.46);
    }
    if (kind === 'dog') pen.disc(mark, -0.52, -0.2, 0.48, 0.6);
    if (long) pen.disc(kind === 'zebra' ? mark : belly, 0, 0.98, 0.6, 0.44);
    if (kind === 'owl') for (const s of sides) pen.disc(belly, s * 0.42, -0.02, 0.46);
    if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x * 1.2, -1], [x * 0.9, -0.5]], [0.09, 0.03], 0);
  });
  if (kind === 'dog') for (const s of sides) pen.limb(mark, [[s * 0.66, -0.78], [s * 1.12, -0.4], [s * 1.08, 0.3]], [0.16, 0.3, 0.22]);
  // Nose and snout
  const nose = distinct(belly, [look.ink, look.pale], 95);
  if (['bear', 'cat', 'dog', 'mouse', 'rabbit', 'lion', 'panda'].includes(kind)) pen.disc(belly, 0, 0.42, 0.48, 0.34);
  const mouthY = kind === 'frog' ? 0.22 : long ? 1.02 : 0.52;
  if (kind === 'pig') {
    pen.ball(cheek, 0, 0.3, 0.42, 0.3);
    for (const s of sides) pen.disc(nose, s * 0.15, 0.3, 0.07, 0.11);
  } else if (kind === 'elephant') {
    pen.limb(fur, [[0, 0.1], [0.02, 0.8], [0.12, 1.4], [0.5, 1.6]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.5, 0.8, 1.1]) pen.line(deep(look, fur, 0.35), 0.06, [-0.16, y], [0.18, y + 0.04]);
  } else if (kind === 'koala') pen.ball(nose, 0, 0.2, 0.22, 0.34);
  else if (kind === 'crocodile') {
    pen.blob(fur, [[-0.5, 0.05], [0.5, 0.05], [0.62, 0.9], [0.4, 1.3], [-0.4, 1.3], [-0.62, 0.9]]);
    for (const s of sides) {
      pen.disc(nose, s * 0.18, 1.08, 0.07);
      for (const y of [0.5, 0.8, 1.06]) pen.facet(look.pale, [s * 0.62, y - 0.1], [s * 0.62, y + 0.1], [s * 0.42, y]);
    }
  } else if (kind === 'owl') pen.poly(near(look, 42, 0.7), [[-0.16, 0.12], [0.16, 0.12], [0, 0.48]]);
  else if (long) for (const s of sides) pen.disc(kind === 'zebra' ? belly : nose, s * 0.22, 0.86, 0.07, 0.1);
  else if (kind !== 'frog') pen.disc(nose, 0, kind === 'monkey' ? 0.22 : 0.26, 0.16, 0.11);
  // Eyes and mouth
  for (const s of sides) {
    const [x, y] = kind === 'frog' ? [s * 0.56, -0.62] : long ? [s * 0.46, -0.24] : [s * 0.4, -0.06];
    const around = kind === 'panda' || kind === 'sloth' ? mark : kind === 'dog' && s < 0 ? mark : kind === 'monkey' || kind === 'owl' ? belly : fur;
    const eye = distinct(around, [look.ink, look.pale], 95);
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, kind === 'owl' ? 0.2 : 0.12, kind === 'owl' ? 0.2 : 0.16);
  }
  if (kind === 'elephant' || kind === 'crocodile' || kind === 'owl') return;
  const lip = kind === 'frog' || kind === 'pig' || kind === 'koala' || kind === 'sloth' ? feature : kind === 'zebra' ? belly : nose;
  if (mood === 'laugh' || mood === 'open') pen.disc(lip, 0, mouthY + (kind === 'pig' ? 0.18 : 0.06), mood === 'laugh' ? 0.24 : 0.14, 0.13);
  else pen.arc(lip, 0.08, 0, mouthY - (kind === 'frog' ? 0.4 : 0.12), kind === 'frog' ? 0.62 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Soft marks of the same colour as the ground: tufts, stars or crumbs */
function leaf(pen: Pen, color: string, x: number, y: number, length: number, turn: number, wide = 0.32, rim = pen.rim) {
  pen.at(x, y, length, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.45, -wide, 1, 0);
      c.quadraticCurveTo(0.45, wide, 0, 0);
    }, rim / length);
    if (length * pen.pixel > 16) p.line(deep(pen.look, color, 0.3), 0.03, [0.05, 0], [0.8, 0]);
  }, turn);
}

interface Plumage {
  back: string;
  belly: string;
  crest: string;
  beak: string;
  /** 0 bars, 1 spots, 2 plain with a white band, 3 ladder back */
  wing: number;
  /** 0 swept crest, 1 round cap, 2 spiky, 3 only a nape patch */
  head: number;
  stout: number;
}

/**
 * A woodpecker that clings to a trunk on its right. The feet hold at x = 0, the bird is one unit tall
 * and leans away from the trunk. `swing` moves the head from the beat (0) to the back (1).
 */
function woodpecker(pen: Pen, coat: Plumage, swing: number, mood: 'play' | 'shut' | 'call', held?: (pen: Pen) => void) {
  const { look } = pen;
  const { back, belly, crest, beak, stout } = coat;
  const white = look.pale;
  const dark = distinct(back, [look.ink, white], 90);
  // The tail props the bird against the wood
  for (const [k, x] of [[0, 0.02], [1, -0.05]] as const) pen.limb(k ? back : deep(look, back, 0.35), [[-0.3, 0.2], [-0.16 + x, 0.42], [-0.02 + x, 0.62]], [0.09, 0.06, 0.022]);
  // Feet with two toes up and two down
  for (const y of [-0.04, 0.16]) {
    pen.line(look.ink, 0.034, [-0.17, y + 0.03], [-0.02, y]);
    pen.line(beak, 0.02, [-0.17, y + 0.03], [-0.02, y]);
    for (const q of [-0.05, -0.015, 0.03]) pen.line(look.ink, 0.02, [-0.03, y], [0.04, y + q * 1.3]);
  }
  const body: Dot[] = [[-0.2, -0.42], [-0.1, -0.2], [-0.09 + stout * 0.03, 0.08], [-0.2, 0.32], [-0.34, 0.32], [-0.45 - stout * 0.05, 0.02], [-0.42 - stout * 0.03, -0.25], [-0.36, -0.44]];
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(belly, trace);
  pen.clip(trace, () => {
    pen.blob(withAlpha(back, 0), [[0, 0], [0, 0], [0, 0]], 0);
    pen.facet(back, [-0.6, -0.6], [-0.27, -0.6], [-0.3, 0.5], [-0.6, 0.5]);
    if (pen.pixel > 34) for (let i = 0; i < 9; i++) pen.disc(deep(look, belly, 0.35), -0.14 - (i % 3) * 0.05, -0.18 + Math.floor(i / 3) * 0.13 + (i % 2) * 0.03, 0.013, 0.02);
    pen.disc(crest, -0.17, 0.33, 0.13, 0.08);
  });
  // Wing
  const wing: Dot[] = [[-0.38, -0.3], [-0.26, -0.24], [-0.24, -0.02], [-0.21, 0.32], [-0.28, 0.4], [-0.4, 0.2], [-0.47, -0.08]];
  const over = (c: Ctx) => traceSmooth(c, wing);
  pen.form(back, over);
  pen.clip(over, () => {
    if (coat.wing === 0) for (let i = 0; i < 6; i++) pen.line(white, 0.042, [-0.52, -0.2 + i * 0.1], [-0.18, -0.24 + i * 0.1]);
    if (coat.wing === 1) for (let i = 0; i < 15; i++) pen.disc(white, -0.44 + (i % 3) * 0.085 + (Math.floor(i / 3) % 2) * 0.04, -0.2 + Math.floor(i / 3) * 0.115, 0.026);
    if (coat.wing === 2) pen.limb(white, [[-0.36, -0.24], [-0.33, 0.02], [-0.3, 0.2]], [0.02, 0.06, 0.02], 0);
    if (coat.wing === 3) for (let i = 0; i < 7; i++) pen.line(i % 2 ? white : dark, 0.05, [-0.52, -0.22 + i * 0.085], [-0.2, -0.16 + i * 0.085]);
  });
  // Neck and head, which swing around the shoulder
  pen.at(-0.29, -0.4, 1, (p) => {
    p.limb(back, [[-0.02, 0.06], [0.01, -0.1]], [0.13, 0.12]);
    p.limb(white, [[0.09, 0.05], [0.09, -0.08]], [0.03, 0.03], 0);
    if (coat.head === 0) p.poly(crest, [[0.17, -0.27], [0.02, -0.38], [-0.24, -0.42], [-0.13, -0.32], [-0.27, -0.27], [-0.12, -0.18]]);
    if (coat.head === 2) p.poly(crest, [[0.15, -0.26], [0.15, -0.44], [0.04, -0.33], [-0.02, -0.48], [-0.07, -0.32], [-0.2, -0.4], [-0.14, -0.2]]);
    p.poly(beak, [[0.14, -0.25], [0.46, -0.17], [0.14, -0.13]]);
    if (mood === 'call') p.poly(beak, [[0.12, -0.16], [0.38, -0.04], [0.12, -0.08]]);
    p.ball(back, 0.03, -0.18, 0.165, 0.15);
    if (coat.head === 1) p.form(crest, (c) => {
      c.arc(0.03, -0.19, 0.16, Math.PI * 1.02, -0.28);
      c.quadraticCurveTo(0.02, -0.26, -0.13, -0.19);
      c.closePath();
    });
    if (coat.head === 3) p.disc(crest, -0.08, -0.16, 0.055, 0.09, 0.3);
    p.limb(white, [[0.15, -0.14], [0.03, -0.1], [-0.08, -0.05]], [0.03, 0.045, 0.025], 0);
    p.disc(crest, 0.11, -0.09, 0.05, 0.028, -0.2);
    if (mood === 'shut') p.arc(white, 0.022, 0.065, -0.2, 0.04, 0.2, Math.PI - 0.2);
    else {
      p.disc(white, 0.07, -0.2, 0.052);
      p.disc(look.ink, 0.085, -0.2, 0.028);
    }
  }, 0.06 - swing * 0.75);
  if (held) pen.at(-0.02, -0.1, 1, held);
}

const BARKS = 7;

/** A trunk from top to bottom, one of seven bold barks. `x` is the middle. */
function trunk(pen: Pen, x: number, w: number, y0: number, y1: number, kind: number, [a, b, c]: readonly [string, string, string], roll: (n: number) => number) {
  const edge = (side: number) => (y: number) => x + side * (w / 2) + Math.sin(y * 5 + x * 9 + side) * 0.008;
  const steps = Math.max(2, Math.ceil((y1 - y0) / 0.12));
  const ys = Array.from({ length: steps + 1 }, (_, i) => mix(y0, y1, i / steps));
  const [left, right] = [edge(-1), edge(1)];
  const trace = (g: Ctx) => {
    for (const [i, y] of ys.entries()) if (i) g.lineTo(left(y), y); else g.moveTo(left(y), y);
    for (const y of [...ys].reverse()) g.lineTo(right(y), y);
    g.closePath();
  };
  pen.form(a, trace);
  pen.clip(trace, () => {
    const from = Math.floor(y0 / 0.1) - 1;
    const to = Math.ceil(y1 / 0.1) + 1;
    for (let i = from; i <= to; i++) {
      const y = i * 0.1;
      const r = roll(i);
      if (kind === 0) {
        // Birch
        pen.limb(b, [[x + (i % 2 ? -0.5 : 0.5) * w, y], [x + (i % 2 ? -1 : 1) * w * (0.28 - r * 0.26), y + 0.006]], [0.018, 0.004], 0);
        if (r < 0.4) pen.line(b, 0.011, [x + (r - 0.2) * w, y + 0.05], [x + (r + 0.1) * w, y + 0.05]);
      } else if (kind === 1) {
        // Pine plates
        for (let k = 0; k < 3; k++) pen.blob((i + k) % 3 ? b : c, [[x + (k - 1.45 + (i % 2) * 0.4) * w * 0.36, y], [x + (k - 1) * w * 0.36 + (i % 2) * 0.03, y - 0.04], [x + (k - 0.62 + (i % 2) * 0.4) * w * 0.36, y], [x + (k - 1) * w * 0.36 + (i % 2) * 0.03, y + 0.04]], 0);
      } else if (kind === 2) {
        // Oak: wavy ribs
        if (i % 4 === 0) for (let k = 0; k < 4; k++) pen.curve(b, 0.017, Array.from({ length: 5 }, (_, n): Dot => [x + (k - 1.5) * w * 0.25 + (n % 2 ? 1 : -1) * 0.014, y + n * 0.1]));
      } else if (kind === 3) {
        // Rings
        pen.curve(i % 2 ? b : c, i % 2 ? 0.032 : 0.012, [[x - w * 0.6, y - 0.02], [x, y + 0.025], [x + w * 0.6, y - 0.02]]);
      } else if (kind === 4) {
        // Diamonds
        for (const k of [-1, 0, 1]) pen.facet(k === 0 ? b : c, [x + k * w * 0.32, y - 0.046 + (k ? 0.05 : 0)], [x + (k * 0.32 + 0.13) * w, y + (k ? 0.05 : 0)], [x + k * w * 0.32, y + 0.046 + (k ? 0.05 : 0)], [x + (k * 0.32 - 0.13) * w, y + (k ? 0.05 : 0)]);
      } else if (kind === 5) {
        // Plane tree: large patches
        pen.blob(i % 2 ? b : c, [[x + (r - 0.8) * w, y], [x + (r - 0.5) * w, y - 0.07], [x + (r - 0.12) * w, y - 0.02], [x + (r - 0.25) * w, y + 0.06], [x + (r - 0.6) * w, y + 0.05]], 0);
      } else {
        // Slanting strips
        pen.line(i % 2 ? b : c, i % 2 ? 0.03 : 0.013, [x - w * 0.6, y + 0.09], [x + w * 0.6, y - 0.06]);
      }
    }
    pen.flat(withAlpha(pen.look.ink, 0.14), x + w * 0.3, y0, w * 0.3, y1 - y0);
  });
}

type Player = 'drum' | 'bass' | 'triangle' | 'echo' | 'knock' | 'sticks' | 'cymbal' | 'chief';
const PLAYERS: readonly Player[] = ['drum', 'triangle', 'bass', 'echo', 'sticks', 'knock', 'cymbal', 'drum', 'chief'];
type Neighbour = 'squirrel' | 'owl' | 'worm' | 'chicks' | 'mouse' | 'beetle';
const NEIGHBOURS: readonly Neighbour[] = ['squirrel', 'worm', 'owl', 'chicks', 'mouse', 'beetle'];

// scheme-mode: semantic — bg for the light between the trees, foregrounds for barks and feathers
export const woodpeckerDrumBand: PatternGenerator = {
  name: 'woodpecker-drum-band',
  displayName: 'Woodpecker Drum Band',
  description:
    'Woodpeckers have a band and the trees are their drums: one has a hollow bass, one plays a triangle, one is an echo by profession, a worm holds his ears, and a squirrel had booked the flat for its quiet.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const drumming = getParam(options, paramDefs, 'drumming');
    const trees = getParam(options, paramDefs, 'trees');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 80);
    const [slideX, slideY, first, firstBark, firstCoat] = rolls(forkRand(rand), 5);
    const treeAt = forkPlaces(rand);
    const birdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.009);

    const warm = (hue: number, level: number, plain: number) => (single ? lerpColor(ink, pale, plain) : near(look, hue, level));
    const air = night ? lerpColor(bg, warm(150, 0.3, 0.2), 0.35) : lerpColor(warm(75, 0.86, 0.92), bg, 0.45);
    const far = night ? lerpColor(air, pale, 0.09) : lerpColor(air, warm(110, 0.55, 0.6), 0.32);
    const farther = lerpColor(air, far, 0.5);
    const woods: [string, string, string][] = ([
      [lerpColor(warm(45, 0.86, 0.94), pale, 0.5), lerpColor(ink, pale, 0.18), pale],
      [warm(22, 0.52, 0.5), warm(18, 0.4, 0.36), warm(34, 0.64, 0.66)],
      [warm(34, 0.62, 0.66), warm(26, 0.42, 0.4), pale],
      [warm(40, 0.74, 0.8), warm(28, 0.52, 0.54), warm(20, 0.4, 0.4)],
      [warm(100, 0.6, 0.6), warm(100, 0.42, 0.38), warm(60, 0.76, 0.8)],
      [lerpColor(warm(60, 0.78, 0.84), pale, 0.3), warm(90, 0.56, 0.58), warm(34, 0.6, 0.7)],
      [warm(12, 0.58, 0.56), warm(12, 0.4, 0.34), warm(40, 0.76, 0.78)],
    ] as [string, string, string][]).map(([a, b, c]) => (night ? [deep(look, a, 0.22), deep(look, b, 0.22), deep(look, c, 0.15)] : [a, b, c]) as [string, string, string]);
    const red = single ? brights[0] : near(look, 4, 0.5);
    const leafy = warm(125, 0.46, 0.45);

    pen.flat(air, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // The wood behind
    for (let i = Math.floor(-halfX / 0.13) - 1; i * 0.13 < halfX + 0.1; i++) {
      const [dx, w] = rolls(treeAt(i, 500), 2);
      const x = (i + dx) * 0.13;
      pen.flat(i % 2 ? far : farther, x, -halfY - 0.1, 0.02 + w * 0.045, halfY * 2 + 0.2);
    }

    const pitch = 0.74;
    const offX = (slideX - 0.5) * pitch;
    const step = 1.1;
    const [from, to] = [Math.floor((-halfX - offX) / pitch) - 1, Math.ceil((halfX - offX) / pitch) + 1];
    const reaches: (() => void)[] = [];
    const birds: (() => void)[] = [];
    const waves: (() => void)[] = [];
    for (let i = from; i <= to; i++) {
      const [jitter, wide] = rolls(treeAt(i, 0), 2);
      const x = offX + (i + (jitter - 0.5) * 0.1) * pitch;
      const w = 0.24 + wide * 0.05;
      const bark = wrap(i * 3 + Math.floor(firstBark * BARKS), BARKS);
      const wood = woods[bark];
      trunk(pen, x, w, -halfY - 0.1, halfY + 0.1, bark, wood, (n) => treeAt(i, 90, n)());
      const lift = (slideY - 0.5) * step + wrap(i, 2) * (step / 2);
      for (let j = Math.floor((-halfY - lift) / step) - 1; j <= Math.ceil((halfY - lift) / step) + 1; j++) {
        const y = lift + j * step;
        const [swing, coatRoll, beat, there, nx, chipRoll, playerRoll] = rolls(birdAt(i, j), 7);
        const serial = i * 2 + j * 5;
        // A twig with leaves, or a shelf of fungus
        const twig = chipRoll < 0.5 ? -1 : 1;
        if (chipRoll < 0.72) reaches.push(() => {
          const sy = y + 0.66;
          const sx = x + (twig * w) / 2;
          pen.limb(wood[0], [[sx - twig * 0.03, sy + 0.02], [sx + twig * 0.1, sy - 0.04], [sx + twig * 0.2, sy - 0.05]], [0.026, 0.018, 0.01]);
          for (const [a, b, t] of [[0.08, -0.03, -0.9], [0.13, -0.05, 0.7], [0.19, -0.05, -0.4], [0.19, -0.05, 0.4]]) leaf(pen, b === -0.03 ? leafy : light(look, leafy, 0.25), sx + twig * a, sy + b, 0.1, twig > 0 ? t : Math.PI - t, 0.55);
        });
        else reaches.push(() => {
          for (const [k, size] of [[0, 0.07], [1, 0.055], [2, 0.04]]) pen.form(k % 2 ? pale : warm(28, 0.66, 0.7), (c) => {
            c.arc(x + (twig * w) / 2, y + 0.62 + k * 0.07, size, twig > 0 ? -Math.PI / 2 : Math.PI / 2, twig > 0 ? Math.PI / 2 : (Math.PI * 3) / 2);
            c.closePath();
          });
        });
        // Holes with neighbours, on the other half of the step
        const hy = y + 0.5;
        const kind = NEIGHBOURS[wrap(serial + Math.floor(first * 6), NEIGHBOURS.length)];
        if (there < trees) reaches.push(() => {
          pen.ball(lerpColor(wood[0], pale, 0.4), x, hy, 0.105, 0.13);
          const hole = (c: Ctx) => c.ellipse(x, hy, 0.082, 0.107, 0, 0, TAU);
          pen.form(deep(look, wood[1], 0.62), hole);
          const room = (c: Ctx) => {
            c.rect(x - 0.2, hy - 0.4, 0.4, 0.4);
            hole(c);
          };
          pen.clip(room, () => {
            if (kind === 'owl') pen.at(x, hy + 0.015, 0.085, (p) => beastHead(p, 'owl', warm(30, 0.56, 0.6), warm(24, 0.38, 0.4), 'smile'), 0, false, 0.1);
            else if (kind === 'squirrel') pen.at(x, hy + 0.01, 0.075, (p) => {
              const fur = warm(16, 0.52, 0.56);
              for (const s of [-1, 1]) p.poly(fur, [[s * 0.3, -0.7], [s * 0.66, -1.35], [s * 0.86, -0.4]]);
              beastHead(p, 'mouse', fur, pale, 'open');
              // A pillow around the ears
              p.limb(pale, [[-1.1, 0.5], [-1.05, -0.5], [0, -1.05], [1.05, -0.5], [1.1, 0.5]], [0.34, 0.3, 0.24, 0.3, 0.34]);
              for (const s of [-1, 1]) p.ball(fur, s * 0.95, 0.35, 0.22);
            }, 0, false, 0.11);
            else if (kind === 'mouse') pen.at(x, hy + 0.03, 0.07, (p) => beastHead(p, 'mouse', lerpColor(ink, pale, 0.62), pale, 'laugh'), 0, false, 0.11);
            else if (kind === 'chicks') for (const s of [-1, 0, 1]) pen.at(x + s * 0.045, hy + 0.05 - (s ? 0 : 0.03), 0.04, (p) => {
              p.ball(warm(48, 0.8, 0.86), 0, 0, 0.8, 0.9);
              for (const q of [-1, 1]) p.disc(ink, q * 0.32, -0.25, 0.13);
              p.poly(warm(18, 0.56, 0.5), [[-0.34, 0.05], [0, -0.12], [0.34, 0.05], [0, 0.62]]);
            }, 0, false, 0.15);
            else if (kind === 'beetle') pen.at(x, hy + 0.03, 0.07, (p) => {
              p.ball(ink, 0, -0.3, 0.55, 0.5);
              p.ball(red, 0, 0.35, 0.85, 0.75);
              for (const s of [-1, 1]) {
                p.disc(pale, s * 0.24, -0.38, 0.16);
                p.disc(ink, s * 0.24, -0.36, 0.07);
                p.disc(ink, s * 0.42, 0.35, 0.17);
              }
            }, 0, false, 0.12);
          });
          if (kind === 'worm') {
            // The worm holds his ears, though he has none
            const skin = warm(350, 0.66, 0.72);
            pen.limb(skin, [[x - 0.01, hy + 0.07], [x - 0.045, hy - 0.02], [x + 0.01, hy - 0.1], [x - 0.005, hy - 0.17]], [0.032, 0.034, 0.035, 0.04]);
            for (const s of [-1, 1]) {
              pen.line(ink, 0.021, [x + s * 0.035, hy - 0.1], [x + s * 0.082, hy - 0.13], [x + s * 0.04, hy - 0.18]);
              pen.line(skin, 0.011, [x + s * 0.035, hy - 0.1], [x + s * 0.082, hy - 0.13], [x + s * 0.04, hy - 0.18]);
              pen.line(ink, 0.008, [x + s * 0.01, hy - 0.183], [x + s * 0.024, hy - 0.177]);
            }
            pen.disc(ink, x - 0.003, hy - 0.15, 0.009, 0.012);
          }
        });
        // The band
        const right = wrap(j + Math.floor(i / 2), 2) === 0;
        const s = right ? 1 : -1;
        const player = PLAYERS[wrap(serial * 2 + i + Math.floor(playerRoll * 2 + first * 9), PLAYERS.length)];
        const own = wrap(i + j * 2 + Math.floor(firstCoat * 7), 7);
        const c = (hue: number, level: number, plain: number) => warm(hue, level, plain);
        const coats: Plumage[] = [
          { back: lerpColor(ink, pale, 0.12), belly: pale, crest: red, beak: lerpColor(ink, pale, 0.6), wing: 0, head: 0, stout: 0.5 },
          { back: c(110, 0.52, 0.55), belly: lerpColor(c(75, 0.8, 0.85), pale, 0.4), crest: red, beak: lerpColor(ink, pale, 0.4), wing: 1, head: 1, stout: 1 },
          { back: c(210, 0.42, 0.42), belly: lerpColor(c(36, 0.8, 0.88), pale, 0.4), crest: red, beak: c(42, 0.72, 0.8), wing: 3, head: 2, stout: 0.2 },
          { back: c(26, 0.46, 0.5), belly: lerpColor(c(40, 0.82, 0.86), pale, 0.3), crest: red, beak: lerpColor(ink, pale, 0.3), wing: 0, head: 1, stout: 1.3 },
          { back: lerpColor(ink, pale, 0.14), belly: c(46, 0.78, 0.76), crest: red, beak: pale, wing: 2, head: 2, stout: 0.6 },
          { back: c(285, 0.44, 0.46), belly: pale, crest: red, beak: c(42, 0.72, 0.8), wing: 1, head: 0, stout: 0.8 },
          { back: lerpColor(ink, pale, 0.14), belly: lerpColor(red, pale, 0.45), crest: red, beak: lerpColor(ink, pale, 0.6), wing: 3, head: 3, stout: 0 },
        ];
        const coat = coats[own];
        const size = (0.5 + coatRoll * 0.05) * birdSize;
        const by = y + 0.02;
        const bx = x - s * (w / 2);
        const loud = beat < drumming;
        const back = player === 'cymbal' ? 0.1 : player === 'chief' ? 0.55 : player === 'echo' ? 0.7 : loud ? (swing < 0.55 ? 0 : 0.8) : 0.45 + swing * 0.3;
        // Where the beak meets the wood
        const tipY = by - 0.52 * size;
        if (player === 'bass') reaches.push(() => {
          // A hollow trunk with a skin and a rim
          pen.ball(warm(28, 0.5, 0.5), x, tipY + 0.02, 0.125, 0.15);
          pen.ball(pale, x, tipY + 0.02, 0.098, 0.122);
          pen.stroke(red, 0.013, (g) => g.ellipse(x, tipY + 0.02, 0.068, 0.088, 0, 0, TAU));
        });
        birds.push(() => {
          pen.at(bx, by, size, (p) => woodpecker(p, coat, back, player === 'echo' ? 'call' : player === 'knock' || (!loud && swing < 0.4) ? 'shut' : 'play', player === 'triangle' ? (q) => {
            q.line(coat.beak, 0.045, [-0.12, 0.02], [-0.5, -0.02]);
            q.at(-0.62, 0.02, 1, (r) => {
              r.stroke(ink, 0.075, (g) => {
                g.moveTo(0, -0.17);
                g.lineTo(0.17, 0.13);
                g.lineTo(-0.17, 0.13);
                g.closePath();
              });
              r.stroke(warm(48, 0.8, 0.9), 0.042, (g) => {
                g.moveTo(0, -0.17);
                g.lineTo(0.17, 0.13);
                g.lineTo(-0.17, 0.13);
                g.closePath();
              });
              r.line(ink, 0.014, [0.1, -0.05], [0, -0.17]);
            });
          } : player === 'sticks' ? (q) => {
            for (const [a, b] of [[-0.24, -0.34], [0.02, -0.12]]) {
              q.line(ink, 0.05, [-0.2, a + 0.16], [0.16, b - 0.02]);
              q.line(warm(40, 0.76, 0.85), 0.026, [-0.2, a + 0.16], [0.16, b - 0.02]);
              q.ball(pale, 0.17, b - 0.02, 0.05);
            }
          } : player === 'cymbal' ? (q) => {
            for (const k of [-1, 1]) q.at(-0.6 + k * 0.09, 0.04, 0.8, (r) => {
              r.ball(warm(48, 0.78, 0.86), 0, 0, 0.06, 0.24);
              r.ball(warm(36, 0.6, 0.6), k * 0.03, 0, 0.04, 0.08);
            }, k * 0.22);
          } : undefined), 0, !right, 0.022);
        });
        if (player === 'chief') birds.push(() => {
          // The one who beats time
          const [hx, hy2] = [bx - s * 0.34 * size, by - 0.02];
          pen.limb(coat.back, [[hx, by - 0.12], [hx - s * 0.12, by - 0.2], [hx - s * 0.2, by - 0.3]], [0.036, 0.03, 0.01]);
          pen.line(pale, 0.012, [hx - s * 0.19, by - 0.28], [hx - s * 0.3, hy2 - 0.4]);
        });
        // Rings of sound and chips
        if (loud && player !== 'chief' && player !== 'knock') waves.push(() => {
          const color = distinct(air, [night ? warm(48, 0.8, 0.9) : red, red, ink, pale], 100);
          const side = player === 'triangle' || player === 'cymbal' || player === 'echo';
          const [ox, oy] = side ? [bx - s * 0.58 * size, by + (player === 'echo' ? -0.62 : -0.04) * size] : [bx, tipY];
          for (let k = 0; k < 3; k++) {
            const r = (side ? 0.16 : 0.09) + k * 0.05;
            const mid = side ? (s > 0 ? Math.PI : 0) + (player === 'echo' ? 0 : 0) : s > 0 ? -Math.PI * 0.62 : -Math.PI * 0.38;
            pen.arc(withAlpha(color, 1 - k * 0.24), 0.018 - k * 0.003, ox, oy, r, mid - 0.5, mid + 0.5);
          }
          if (!side) for (let k = 0; k < 5; k++) {
            const a = (s > 0 ? Math.PI : 0) + s * (0.95 - k * 0.42) * 0.9;
            const [px, py] = polar(0.1 + ((k * 7) % 4) * 0.028, a, bx, tipY);
            pen.poly(k % 2 ? pale : wood[0], [[px - 0.016, py], [px + 0.004, py - 0.02], [px + 0.018, py + 0.004], [px, py + 0.013]], 0.005);
          }
        });
        if (player === 'knock') waves.push(() => {
          // A small door, somebody waits
          for (let k = 0; k < 3; k++) pen.disc(distinct(air, [ink, pale], 90), bx - s * (0.3 + k * 0.045), by - 0.4, 0.011);
        });
        if (nx < 0.12) waves.push(() => pen.disc(red, x - s * w * 0.2, y + 0.3, 0.012));
      }
    }
    for (const list of [reaches, waves, birds]) for (const draw of list) draw();
    ctx.restore();
  },
};
