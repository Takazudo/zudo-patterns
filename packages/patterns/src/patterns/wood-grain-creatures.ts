import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plankSize', label: 'Plank Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'grainFlow', label: 'Grain Flow', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'creatures', label: 'Creatures', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Screen tone ─────────

const blobOf = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

// ── Wood ─────────

interface Wood {
  /** The plank, its grain, and the finer grain between */
  base: string;
  grain: string;
  fine: string;
  /** A creature: body, a lighter part, its lines and its darkest spots */
  body: string;
  pale: string;
  line: string;
  dark: string;
  accent: string;
  second: string;
}

/** A body of wood: year rings that follow its outline inwards */
function ringed(pen: Pen, wood: Wood, points: readonly Dot[], count = 4, { fill = wood.body, step = 0.045 }: { fill?: string; step?: number } = {}) {
  const trace = blobOf(points);
  pen.form(fill, trace, 0);
  pen.clip(trace, () => {
    for (let i = count; i > 0; i--) {
      const at = i * step;
      const width = Math.max(step * (i % 2 ? 0.3 : 0.17), 0.8 / pen.pixel);
      pen.stroke(i % 2 ? wood.line : lerpColor(wood.line, fill, 0.4), (at + width) * 2, trace);
      pen.stroke(fill, at * 2, trace);
    }
  });
  pen.stroke(wood.line, 0.026, trace);
}

/** A knot in the wood, which is an eye as well */
function knot(pen: Pen, wood: Wood, x: number, y: number, r: number, awake = true) {
  const rings: readonly [number, string][] = [[1, wood.line], [0.88, wood.pale], [0.7, wood.line], [0.6, wood.body], [0.46, wood.dark]];
  for (const [k, color] of rings) pen.disc(color, x, y, r * k, r * k * 0.96, 0.4);
  if (awake) pen.disc(wood.pale, x - r * 0.16, y - r * 0.17, r * 0.13);
  // Cracks from drying
  else for (const a of [0.4, 2.4, 4.4]) pen.line(wood.dark, r * 0.1, polar(r * 0.3, a, x, y), polar(r * 0.68, a, x, y));
}

function ringedLimb(pen: Pen, wood: Wood, points: readonly Dot[], widths: readonly number[], fill = wood.body) {
  pen.limb(wood.line, points, widths.map((w) => w + 0.013), 0);
  pen.limb(fill, points, widths, 0);
  pen.curve(lerpColor(wood.line, fill, 0.25), 0.012, sampleLimb(points, widths, 3).map(([x, y]): Dot => [x, y]).slice(1, -1));
}

/** Fibres that run between an upper and a lower edge */
function fibres(pen: Pen, color: string, upper: readonly Dot[], lower: readonly Dot[], count: number, from = 0, to = 1) {
  for (let i = 1; i <= count; i++) {
    const t = mix(from, to, i / (count + 1));
    pen.curve(color, i % 3 === 0 ? 0.022 : 0.012, upper.map((point, k) => between(point, lower[k], t)));
  }
}

interface Creature {
  /** What the grain has to flow around */
  outline: readonly Dot[];
  draw: (pen: Pen, wood: Wood) => void;
}
const flip = (points: readonly Dot[], x = 0, y = 0, k = 1): Dot[] => points.map(([a, b]): Dot => [x - a * k, y + b * k]);
const mirrored = (half: readonly Dot[]): Dot[] => [...half, ...[...half].reverse().filter(([x]) => x !== 0).map(([x, y]): Dot => [-x, y])];

const OWL = mirrored([[0, -0.44], [0.2, -0.42], [0.36, -0.28], [0.41, -0.02], [0.36, 0.26], [0.2, 0.43], [0, 0.46]]);
const WHALE: readonly Dot[] = [[-0.86, -0.01], [-0.5, -0.09], [-0.1, -0.2], [0.4, -0.21], [0.76, -0.12], [0.88, 0.02], [0.7, 0.15], [0.3, 0.18], [-0.2, 0.11], [-0.6, 0.04]];
const FOX: readonly Dot[] = [[-0.52, -0.04], [-0.3, -0.17], [0.1, -0.18], [0.4, -0.2], [0.6, -0.12], [0.56, 0.04], [0.3, 0.1], [-0.1, 0.09], [-0.38, 0.14], [-0.54, 0.08]];
const HARE: readonly Dot[] = [[-0.62, 0.2], [-0.56, -0.04], [-0.32, -0.2], [0.02, -0.2], [0.28, -0.1], [0.4, -0.2], [0.58, -0.24], [0.74, -0.12], [0.74, 0.02], [0.56, 0.1], [0.46, 0.26], [0.2, 0.36], [-0.3, 0.38], [-0.56, 0.34]];
const CAT: readonly Dot[] = [[-0.62, 0.1], [-0.5, -0.22], [-0.16, -0.38], [0.24, -0.34], [0.54, -0.12], [0.6, 0.14], [0.36, 0.36], [-0.1, 0.42], [-0.48, 0.34]];
const HAIR_TOP: readonly Dot[] = [[-0.56, -0.2], [-0.36, -0.42], [0.0, -0.45], [0.4, -0.35], [0.8, -0.34], [1.15, -0.2], [1.5, -0.24]];
const HAIR_LOW: readonly Dot[] = [[-0.46, -0.1], [-0.26, 0.02], [-0.06, 0.36], [0.36, 0.42], [0.78, 0.26], [1.14, 0.26], [1.5, 0.06]];
const MANE_TOP: readonly Dot[] = [[0.42, -0.44], [0.1, -0.46], [-0.24, -0.34], [-0.62, -0.38], [-1.0, -0.22], [-1.36, -0.26]];
const MANE_LOW: readonly Dot[] = [[0.36, -0.2], [0.12, 0.06], [-0.16, 0.36], [-0.56, 0.3], [-0.98, 0.18], [-1.36, 0.02]];

const CREATURES: readonly Creature[] = [
  { // Two knots look at you
    outline: OWL,
    draw(pen, wood) {
      for (const s of [-1, 1]) pen.poly(wood.body, [[s * 0.1, -0.41], [s * 0.4, -0.56], [s * 0.36, -0.22]], 0);
      for (const s of [-1, 1]) pen.line(wood.line, 0.026, [s * 0.12, -0.42], [s * 0.4, -0.56], [s * 0.36, -0.26]);
      ringed(pen, wood, OWL, 3);
      const breast = mirrored([[0, 0.06], [0.16, 0.08], [0.24, 0.24], [0.12, 0.4], [0, 0.43]]);
      pen.form(wood.pale, blobOf(breast), 0);
      pen.clip(blobOf(breast), () => {
        for (let j = 0; j < 4; j++) for (let i = -2; i <= 2; i++) pen.arc(wood.line, 0.018, i * 0.11 + (j % 2) * 0.055, 0.08 + j * 0.09, 0.05, 0.1, Math.PI - 0.1);
      });
      for (const s of [-1, 1]) {
        pen.curve(wood.line, 0.02, [[s * 0.25, 0.02], [s * 0.3, 0.2], [s * 0.2, 0.4]]);
        knot(pen, wood, s * 0.175, -0.15, 0.185);
      }
      pen.poly(wood.accent, [[-0.055, -0.08], [0.055, -0.08], [0, 0.05]], 0.02);
      for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.line(wood.dark, 0.026, [s * (0.07 + k * 0.05), 0.42], [s * (0.07 + k * 0.05), 0.49]);
    },
  },
  { // Her hair is the longest grain of the plank
    outline: [...HAIR_TOP, ...[...HAIR_LOW].reverse(), [-0.4, 0.4], [-0.58, 0.34], [-0.7, 0.04]],
    draw(pen, wood) {
      const face = blobOf([[-0.52, -0.24], [-0.57, -0.1], [-0.71, 0.035], [-0.6, 0.065], [-0.645, 0.115], [-0.595, 0.15], [-0.625, 0.195], [-0.57, 0.235], [-0.58, 0.32], [-0.46, 0.38], [-0.28, 0.32], [-0.16, 0.46], [0.1, 0.46], [0.02, 0.1], [-0.2, -0.3]]);
      pen.form(wood.pale, face, 0.026, wood.line);
      pen.disc(withAlpha(wood.accent, 0.4), -0.47, 0.14, 0.075, 0.055);
      pen.curve(wood.dark, 0.024, [[-0.59, 0.0], [-0.52, 0.035], [-0.43, 0.01]]);
      for (const [x, y] of [[-0.57, 0.02], [-0.52, 0.035], [-0.47, 0.028]]) pen.line(wood.dark, 0.014, [x, y], [x - 0.02, y + 0.045]);
      pen.curve(wood.line, 0.022, [[-0.62, -0.08], [-0.52, -0.1], [-0.43, -0.06]]);
      pen.curve(wood.accent, 0.03, [[-0.615, 0.152], [-0.57, 0.155], [-0.53, 0.14]]);
      const hair = (c: Ctx) => {
        traceSmooth(c, [...HAIR_TOP, ...[...HAIR_LOW].reverse()]);
      };
      pen.form(wood.body, hair, 0.026, wood.line);
      pen.clip(hair, () => fibres(pen, wood.line, HAIR_TOP, HAIR_LOW, 11));
      // Loose ends go on as grain
      for (const [y, d] of [[-0.24, -0.06], [-0.12, 0.05], [0.02, -0.03]]) pen.curve(wood.line, 0.016, [[1.42, y + 0.02], [1.62, y + d], [1.8, y + d * 0.4]]);
      pen.form(wood.pale, (c) => c.ellipse(-0.2, 0.06, 0.055, 0.08, 0.2, 0, TAU), 0.02, wood.line);
      for (let i = 0; i < 5; i++) pen.disc(wood.second, ...polar(0.055, (i / 5) * TAU, -0.08, -0.22), 0.04);
      pen.disc(wood.accent, -0.08, -0.22, 0.03);
    },
  },
  { // Runs along the fibre
    outline: [[-1.2, 0.02], [-0.8, -0.16], ...FOX.slice(1, 4), [0.66, -0.4], [1.04, -0.1], [0.94, 0.24], [0.5, 0.3], [-0.1, 0.22], [-0.6, 0.34], [-1.0, 0.2]],
    draw(pen, wood) {
      ringedLimb(pen, wood, [[0.38, 0.0], [0.62, 0.16], [0.9, 0.2]], [0.075, 0.042, 0.026], wood.line);
      ringedLimb(pen, wood, [[-0.38, 0.0], [-0.6, 0.18], [-0.92, 0.18]], [0.09, 0.044, 0.026], wood.line);
      const tail: readonly Dot[] = [[-0.46, 0.0], [-0.74, -0.12], [-1.04, -0.04], [-1.3, 0.05]];
      ringedLimb(pen, wood, tail, [0.05, 0.13, 0.12, 0.012]);
      pen.limb(wood.pale, [[-1.06, -0.035], [-1.18, 0.01], [-1.3, 0.05]], [0.115, 0.07, 0.01], 0);
      pen.curve(wood.line, 0.014, [[-0.56, -0.08], [-0.8, -0.15], [-1.1, -0.08], [-1.28, 0.04]]);
      ringed(pen, wood, FOX, 3, { step: 0.04 });
      ringedLimb(pen, wood, [[0.42, 0.02], [0.56, 0.24], [0.8, 0.34]], [0.08, 0.044, 0.028]);
      ringedLimb(pen, wood, [[-0.36, 0.02], [-0.44, 0.24], [-0.74, 0.35]], [0.11, 0.05, 0.028]);
      for (const [x, y] of [[0.8, 0.34], [-0.74, 0.35], [0.9, 0.2], [-0.92, 0.18]]) pen.disc(wood.dark, x + 0.02, y, 0.042, 0.028);
      for (const x of [0.56, 0.67]) pen.form(wood.body, (c) => {
        c.moveTo(x - 0.05, -0.26);
        c.lineTo(x - 0.04, -0.47);
        c.lineTo(x + 0.08, -0.3);
        c.closePath();
      }, 0.024, wood.line);
      const head: readonly Dot[] = [[0.46, -0.14], [0.52, -0.3], [0.7, -0.34], [0.84, -0.24], [1.06, -0.12], [1.04, -0.06], [0.84, -0.04], [0.62, 0.02]];
      ringed(pen, wood, head, 1, { step: 0.03 });
      pen.form(wood.pale, blobOf([[0.62, -0.02], [0.78, -0.12], [1.0, -0.1], [0.98, -0.055], [0.82, -0.03]]), 0);
      pen.disc(wood.dark, 1.045, -0.1, 0.032);
      pen.curve(wood.dark, 0.024, [[0.73, -0.2], [0.78, -0.225], [0.83, -0.2]]);
    },
  },
  { // Stands in an old crack and waits for a fish
    outline: [[-0.8, 0.42], [-0.36, -0.02], [0.0, -0.18], [0.1, -0.5], [0.3, -0.54], [0.66, -0.44], [0.4, 0.1], [0.8, 0.42], [0, 0.48]],
    draw(pen, wood) {
      const crack = blobOf([[-0.92, 0.42], [-0.4, 0.33], [0.0, 0.35], [0.5, 0.32], [0.98, 0.41], [0.4, 0.47], [-0.1, 0.49], [-0.5, 0.46]]);
      pen.form(wood.dark, crack, 0.02, wood.line);
      pen.clip(crack, () => {
        for (const [x, y, w] of [[0.02, 0.4, 0.16], [0.0, 0.44, 0.26]]) pen.stroke(lerpColor(wood.dark, wood.pale, 0.4), 0.014, (c) => c.ellipse(x, y, w, 0.022, 0, 0, TAU));
        pen.form(wood.accent, blobOf([[0.46, 0.4], [0.56, 0.365], [0.66, 0.395], [0.74, 0.365], [0.74, 0.435], [0.66, 0.405], [0.56, 0.435]]), 0);
      });
      for (const [points, w] of [[[[-0.06, 0.1], [-0.02, 0.24], [-0.05, 0.4]], 0.02], [[[0.02, 0.1], [0.14, 0.2], [0.02, 0.26]], 0.018]] as const) {
        pen.curve(wood.line, w * 2.4, points);
        pen.curve(wood.pale, w * 1.2, points);
      }
      ringedLimb(pen, wood, [[0.08, 0.0], [0.27, -0.12], [0.14, -0.28], [0.18, -0.43]], [0.1, 0.055, 0.04, 0.045], wood.pale);
      ringed(pen, wood, [[-0.52, 0.16], [-0.32, -0.04], [-0.06, -0.16], [0.14, -0.1], [0.17, 0.05], [0.02, 0.15], [-0.22, 0.17]], 3, { step: 0.035 });
      fibres(pen, wood.line, [[-0.5, 0.14], [-0.3, -0.03], [-0.04, -0.1]], [[-0.46, 0.18], [-0.2, 0.15], [0.06, 0.08]], 4);
      pen.form(wood.pale, blobOf([[0.1, -0.46], [0.18, -0.53], [0.3, -0.52], [0.36, -0.46], [0.28, -0.41], [0.16, -0.4]]), 0.022, wood.line);
      pen.poly(wood.accent, [[0.33, -0.495], [0.72, -0.4], [0.32, -0.435]], 0.018);
      pen.limb(wood.dark, [[0.2, -0.51], [0.02, -0.5], [-0.12, -0.42]], [0.03, 0.022, 0.006], 0);
      pen.disc(wood.dark, 0.26, -0.475, 0.02);
    },
  },
  { // Two pass each other
    outline: [[-1.1, -0.42], [-0.7, -0.46], [0.2, -0.46], [1.05, -0.4], [1.12, 0.3], [0.8, 0.44], [-0.3, 0.44], [-1.05, 0.34]],
    draw(pen, wood) {
      const whale = (p: Pen, fill: string) => {
        p.form(fill, blobOf([[-0.8, 0.01], [-0.98, -0.06], [-1.12, -0.2], [-1.2, -0.17], [-1.1, 0.0], [-1.18, 0.14], [-1.1, 0.17], [-0.96, 0.07]]), 0.026, wood.line);
        ringed(p, wood, WHALE, 2, { fill, step: 0.04 });
        const belly = blobOf([[0.86, 0.06], [0.66, 0.05], [0.3, 0.07], [-0.1, 0.09], [0.0, 0.2], [0.5, 0.24], [0.84, 0.16]]);
        p.clip(blobOf(WHALE), () => {
          p.form(wood.pale, belly, 0.02, wood.line);
          p.clip(belly, () => {
            for (const k of [0, 1, 2]) p.curve(wood.line, 0.013, [[0.8, 0.095 + k * 0.03], [0.4, 0.1 + k * 0.032], [0.0, 0.105 + k * 0.03]]);
          });
        });
        p.form(fill, blobOf([[0.32, 0.08], [0.2, 0.24], [0.04, 0.32], [0.08, 0.2], [0.16, 0.08]]), 0.024, wood.line);
        knot(p, wood, 0.58, -0.01, 0.045);
        p.stroke(wood.line, 0.026, blobOf(WHALE));
      };
      pen.at(0.02, -0.24, 0.94, (p) => whale(p, wood.body), -0.03, true);
      pen.at(0.02, 0.23, 0.98, (p) => whale(p, lerpColor(wood.body, wood.line, 0.35)), -0.03);
      // They greet with grains of spray
      for (const [x, y, a] of [[-0.42, -0.42, -0.3], [-0.34, -0.42, 0.3]]) pen.curve(wood.pale, 0.022, [[-0.38, -0.4], [x, y - 0.02], [x + a * 0.2, y + 0.02]]);
    },
  },
  { // Its house is a knot
    outline: [[-0.7, 0.38], [-0.46, -0.1], [-0.22, -0.42], [0.1, -0.42], [0.32, -0.14], [0.66, -0.36], [0.74, 0.0], [0.6, 0.38], [0, 0.45]],
    draw(pen, wood) {
      for (const [x, y] of [[0.72, -0.36], [0.58, -0.4]]) {
        pen.limb(wood.pale, [[0.6, -0.06], [mix(0.6, x, 0.6), -0.24], [x, y]], [0.03, 0.02, 0.016], 0.024);
        pen.disc(wood.dark, x, y, 0.036);
      }
      ringed(pen, wood, [[-0.78, 0.42], [-0.4, 0.28], [0.2, 0.26], [0.4, 0.1], [0.48, -0.1], [0.62, -0.14], [0.72, -0.02], [0.68, 0.2], [0.5, 0.4], [0, 0.45]], 2, { fill: wood.pale, step: 0.04 });
      pen.curve(wood.dark, 0.018, [[0.56, 0.03], [0.62, 0.05], [0.68, 0.02]]);
      const [cx, cy] = [-0.08, -0.05];
      pen.form(wood.body, (c) => c.arc(cx, cy, 0.39, 0, TAU), 0.03, wood.line);
      const spiral = Array.from({ length: 34 }, (_, i): Dot => polar(0.37 * (1 - i / 36), i * 0.52 + 0.9, cx, cy));
      pen.curve(wood.line, 0.036, spiral);
      pen.curve(lerpColor(wood.line, wood.body, 0.45), 0.013, spiral.map(([x, y]): Dot => [cx + (x - cx) * 0.9, cy + (y - cy) * 0.9]));
      for (let i = 0; i < 9; i++) pen.line(lerpColor(wood.line, wood.body, 0.3), 0.012, polar(0.32, i * 0.7, cx, cy), polar(0.375, i * 0.7 + 0.08, cx, cy));
      knot(pen, wood, cx + 0.01, cy, 0.075, false);
    },
  },
  { // Lies low, with its ears in the grain
    outline: [...HARE.slice(0, 2), [-0.3, -0.42], [0.2, -0.42], ...HARE.slice(6)],
    draw(pen, wood) {
      for (const [points, fill] of [[[[0.5, -0.16], [0.22, -0.4], [-0.2, -0.46], [-0.42, -0.4]], wood.line], [[[0.52, -0.14], [0.2, -0.3], [-0.2, -0.31], [-0.46, -0.24]], wood.body]] as const) {
        pen.limb(wood.line, points, [0.05, 0.085, 0.07, 0.02], 0);
        pen.limb(fill === wood.line ? lerpColor(wood.body, wood.line, 0.4) : fill, points, [0.036, 0.07, 0.056, 0.01], 0);
        pen.limb(wood.pale, points.slice(1), [0.032, 0.03, 0.006], 0);
      }
      pen.ball(wood.pale, -0.64, 0.16, 0.09, 0.09, 0, 0.024);
      ringed(pen, wood, HARE, 4);
      const thigh = blobOf([[-0.5, 0.2], [-0.34, -0.04], [-0.1, 0.02], [-0.04, 0.24], [-0.2, 0.37], [-0.44, 0.36]]);
      pen.form(wood.body, thigh, 0.024, wood.line);
      pen.clip(thigh, () => {
        for (const r of [0.08, 0.15, 0.22]) pen.arc(wood.line, 0.014, -0.28, 0.2, r, 0, TAU);
      });
      pen.limb(wood.body, [[-0.3, 0.38], [0.02, 0.39]], [0.04, 0.035], 0.024);
      pen.limb(wood.body, [[0.34, 0.3], [0.56, 0.38]], [0.045, 0.032], 0.024);
      pen.form(wood.pale, blobOf([[0.6, 0.0], [0.74, -0.06], [0.76, 0.03], [0.62, 0.09]]), 0);
      pen.disc(wood.accent, 0.755, -0.05, 0.026);
      knot(pen, wood, 0.58, -0.1, 0.06);
      for (const k of [-1, 0, 1]) pen.line(wood.line, 0.01, [0.7, 0.0], [0.92, k * 0.05 + 0.01]);
    },
  },
  { // Asleep in its own year rings
    outline: CAT,
    draw(pen, wood) {
      ringed(pen, wood, CAT, 7, { step: 0.05 });
      ringedLimb(pen, wood, [[0.52, 0.02], [0.56, 0.26], [0.24, 0.4], [-0.14, 0.38]], [0.05, 0.075, 0.07, 0.03]);
      const [hx, hy] = [-0.26, 0.14];
      for (const s of [-1, 1]) {
        pen.form(wood.body, (c) => {
          c.moveTo(hx + s * 0.2, hy - 0.06);
          c.lineTo(hx + s * 0.22, hy - 0.32);
          c.lineTo(hx + s * 0.03, hy - 0.17);
          c.closePath();
        }, 0.026, wood.line);
        pen.facet(wood.accent, [hx + s * 0.17, hy - 0.14], [hx + s * 0.185, hy - 0.25], [hx + s * 0.09, hy - 0.17]);
      }
      ringed(pen, wood, [[hx, hy - 0.18], [hx + 0.17, hy - 0.13], [hx + 0.25, hy + 0.03], [hx + 0.13, hy + 0.17], [hx, hy + 0.2], [hx - 0.13, hy + 0.17], [hx - 0.25, hy + 0.03], [hx - 0.17, hy - 0.13]], 1, { fill: wood.pale, step: 0.034 });
      for (const s of [-1, 1]) {
        pen.arc(wood.dark, 0.022, hx + s * 0.1, hy, 0.045, 0.2, Math.PI - 0.2);
        for (const k of [-1, 1]) pen.line(wood.line, 0.01, [hx + s * 0.13, hy + 0.08 + k * 0.014], [hx + s * 0.31, hy + 0.08 + k * 0.04]);
      }
      pen.poly(wood.accent, [[hx - 0.028, hy + 0.055], [hx + 0.028, hy + 0.055], [hx, hy + 0.085]], 0.01);
      for (const x of [-0.05, 0, 0.05]) pen.line(wood.line, 0.02, [hx + x, hy - 0.16], [hx + x * 0.7, hy - 0.09]);
    },
  },
  { // The mane blows away as grain
    outline: [...MANE_TOP, ...[...MANE_LOW].reverse(), [0.5, 0.2], [0.94, 0.26], [0.98, 0.08], [0.66, -0.3]],
    draw(pen, wood) {
      const neck = blobOf([[0.3, -0.36], [0.46, -0.1], [0.38, 0.12], [0.24, 0.44], [-0.24, 0.46], [-0.2, 0.1], [0.06, -0.3]]);
      pen.form(wood.body, neck, 0.026, wood.line);
      pen.poly(wood.body, [[0.4, -0.38], [0.42, -0.56], [0.52, -0.36]], 0.024);
      ringed(pen, wood, [[0.3, -0.36], [0.44, -0.43], [0.6, -0.32], [0.78, -0.08], [0.98, 0.08], [0.98, 0.2], [0.86, 0.27], [0.72, 0.18], [0.54, 0.12], [0.38, 0.08]], 2, { step: 0.045 });
      pen.form(wood.pale, blobOf([[0.84, 0.05], [0.98, 0.08], [0.98, 0.2], [0.86, 0.26], [0.78, 0.17]]), 0.02, wood.line);
      pen.disc(wood.dark, 0.93, 0.12, 0.026, 0.018, 0.8);
      pen.curve(wood.dark, 0.018, [[0.96, 0.21], [0.86, 0.19], [0.78, 0.13]]);
      knot(pen, wood, 0.55, -0.17, 0.062);
      const mane = blobOf([...MANE_TOP, ...[...MANE_LOW].reverse()]);
      pen.form(wood.pale, mane, 0.026, wood.line);
      pen.clip(mane, () => fibres(pen, wood.line, MANE_TOP, MANE_LOW, 10));
      for (const [y, d] of [[-0.24, 0.05], [-0.12, -0.04], [0.0, 0.05]]) pen.curve(wood.line, 0.016, [[-1.3, y], [-1.5, y + d], [-1.7, y + d * 0.3]]);
    },
  },
  { // A swan on the finest lines
    outline: [[-0.86, 0.0], [-0.5, -0.2], [-0.1, -0.24], [0.26, -0.42], [0.5, -0.5], [0.7, -0.3], [0.62, 0.2], [0.3, 0.42], [-0.4, 0.42], [-0.8, 0.3]],
    draw(pen, wood) {
      ringedLimb(pen, wood, [[0.36, 0.2], [0.56, 0.0], [0.42, -0.22], [0.4, -0.4], [0.56, -0.44]], [0.16, 0.075, 0.058, 0.055, 0.06], wood.pale);
      pen.poly(wood.accent, [[0.6, -0.49], [0.8, -0.38], [0.6, -0.39]], 0.018);
      pen.disc(wood.dark, 0.575, -0.455, 0.024);
      ringed(pen, wood, [[-0.6, 0.18], [-0.3, 0.02], [0.2, 0.06], [0.5, 0.16], [0.46, 0.34], [0.1, 0.43], [-0.4, 0.42]], 2, { fill: wood.pale });
      for (const [k, fill] of [[0, wood.body], [1, wood.pale]] as const) {
        const wing = blobOf([[0.26, 0.1 + k * 0.08], [0.06, -0.14 + k * 0.12], [-0.4, -0.3 + k * 0.16], [-0.92, -0.16 + k * 0.16], [-0.7, 0.04 + k * 0.12], [-0.5, 0.16 + k * 0.08], [-0.1, 0.26 + k * 0.06]]);
        pen.form(fill, wing, 0.024, wood.line);
        pen.clip(wing, () => fibres(pen, wood.line, [[0.24, 0.1 + k * 0.08], [-0.1, -0.16 + k * 0.12], [-0.5, -0.24 + k * 0.16], [-0.94, -0.18 + k * 0.16]], [[0.24, 0.16 + k * 0.08], [0, 0.26 + k * 0.06], [-0.4, 0.2 + k * 0.08], [-0.8, 0.02 + k * 0.12]], 6));
      }
      for (const [x, w] of [[-0.1, 0.62], [0.05, 0.4]]) pen.curve(wood.line, 0.018, [[x - w, 0.47], [x, 0.44], [x + w, 0.47]]);
    },
  },
];

// ── Grain ─────────

const SAMPLES = 64;
/** How far a creature reaches up and down, spread out so that the grain bends early */
function reachOf(outline: readonly Dot[], half: number, scale: number): { up: number[]; low: number[] } {
  const raw = { up: new Array<number>(SAMPLES + 1).fill(0), low: new Array<number>(SAMPLES + 1).fill(0) };
  const xAt = (i: number) => ((i / SAMPLES) * 2 - 1) * half;
  outline.forEach(([ax, ay], k) => {
    const [bx, by] = outline[(k + 1) % outline.length];
    const steps = 12;
    for (let s = 0; s < steps; s++) {
      const [x, y] = [mix(ax, bx, s / steps) * scale, mix(ay, by, s / steps) * scale];
      const i = Math.round(((x / half + 1) / 2) * SAMPLES);
      if (i < 0 || i > SAMPLES) continue;
      if (y < 0) raw.up[i] = Math.max(raw.up[i], -y);
      else raw.low[i] = Math.max(raw.low[i], y);
    }
  });
  const spread = (values: readonly number[]) => values.map((_, i) => {
    let best = 0;
    for (let j = 0; j <= SAMPLES; j++) {
      const far = Math.abs(xAt(i) - xAt(j)) / 0.3;
      if (far < 1 && values[j] > 0) best = Math.max(best, values[j] * (0.5 + 0.5 * Math.cos(far * Math.PI)) ** 0.7);
    }
    // Straight again at the end of the slot, where the next one goes on
    const edge = Math.min(1, (1 - Math.abs((i / SAMPLES) * 2 - 1)) / 0.12);
    return best * edge * edge * (3 - 2 * edge);
  });
  return { up: spread(raw.up), low: spread(raw.low) };
}

/** The sculptor: a woodworm with a beret */
function woodworm(pen: Pen, wood: Wood, dust: string) {
  pen.form(wood.dark, (c) => c.ellipse(0, 0.02, 0.1, 0.07, 0, 0, TAU), 0.02, wood.line);
  const spine: readonly Dot[] = [[-0.02, 0.03], [0.02, -0.14], [0.14, -0.2], [0.26, -0.14]];
  pen.limb(wood.accent, spine, [0.06, 0.062, 0.062, 0.06], 0.02);
  for (const [x, y, a] of [[-0.01, -0.06, 0], [0.04, -0.155, 0.8], [0.13, -0.2, 1.57]]) pen.line(deep(pen.look, wood.accent, 0.45), 0.012, polar(0.055, a, x, y), polar(-0.055, a, x, y));
  pen.ball(wood.accent, 0.28, -0.15, 0.085, 0.08, 0, 0.02);
  pen.disc(wood.dark, 0.31, -0.165, 0.014, 0.018);
  pen.arc(wood.dark, 0.011, 0.32, -0.135, 0.028, 0.3, 2);
  pen.form(wood.second, blobOf([[0.18, -0.21], [0.2, -0.28], [0.32, -0.29], [0.37, -0.22], [0.27, -0.2]]), 0.016, wood.dark);
  pen.line(wood.dark, 0.014, [0.26, -0.285], [0.27, -0.315]);
  // A chisel as big as he is
  pen.limb(wood.pale, [[0.33, -0.05], [0.42, -0.02]], [0.02, 0.018], 0.014);
  pen.poly(dust, [[0.42, -0.04], [0.56, 0.02], [0.55, 0.04], [0.41, 0]], 0.012);
  pen.line(wood.accent, 0.03, [0.25, -0.1], [0.34, -0.045]);
  for (const [x, y] of [[0.6, 0.04], [0.66, 0.0], [0.7, 0.055], [0.63, 0.08]]) pen.arc(wood.pale, 0.016, x, y, 0.022, x * 9, x * 9 + 4);
}

// scheme-mode: semantic
export const woodGrainCreatures: PatternGenerator = {
  name: 'wood-grain-creatures',
  displayName: 'Wood Grain Creatures',
  description: 'Creatures live in the grain of old planks: two knots are the eyes of an owl, the longest lines are the hair of a sleeping woman, a fox runs with the fibre, whales pass, and a woodworm is their sculptor.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plankSize = getParam(options, paramDefs, 'plankSize');
    const grainFlow = getParam(options, paramDefs, 'grainFlow');
    const share = getParam(options, paramDefs, 'creatures');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.6, 120);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const [slideX, slideY, firstCreature, strideRoll, firstTone, flipRoll] = rolls(rand, 6);
    const rowAt = forkPlaces(rand);
    const slotAt = forkPlaces(rand);
    const plankAt = forkPlaces(rand);
    const stride = pick([1, 3, 7, 9], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const warm = look.single ? lerpColor(ink, pale, 0.6) : lerpColor(near(look, 12, 0.5), near(look, 38, 0.62), 0.52);
    const levels = night ? (look.single ? [0.34, 0.2, 0.4, 0.14, 0.28] : [0.42, 0.3, 0.5, 0.24, 0.38]) : [0.7, 0.46, 0.8, 0.58, 0.38];

    const woodOf = (row: number, plank: number): Wood => {
      const [tone, tint, hue] = rolls(plankAt(row, plank), 3);
      const level = levels[wrap(row * 2 + Math.floor(firstTone * 5) + (tone < 0.4 ? 1 : 0), levels.length)];
      const tinted = lerpColor(warm, brights[Math.floor(hue * brights.length)], look.single ? 0 : 0.04 + tint * 0.2);
      const base = toned(look, tinted, level);
      const light = level > 0.52;
      const at = (by: number) => toned(look, tinted, Math.max(0.02, Math.min(0.97, by)));
      return {
        base,
        grain: at(light ? level - 0.2 : level - 0.17),
        fine: at(level - 0.09),
        body: at(light ? level - 0.24 : level + (look.single ? 0.42 : 0.2)),
        pale: at(light ? level + 0.16 : level + (look.single ? 0.58 : 0.42)),
        line: at(light ? level - 0.48 : level - 0.22),
        dark: at(light ? 0.06 : 0.04),
        accent: look.single ? at(light ? 0.95 : 0.9) : distinct(base, [toned(look, near(look, 6, 0.5), light ? 0.42 : 0.6), ...brights, pale], 70),
        second: look.single ? at(light ? 0.2 : 0.8) : distinct(base, [toned(look, near(look, 205, 0.5), light ? 0.34 : 0.62), ...brights, ink], 70),
      };
    };

    const drawRow = (row: number, top: number, tall: number) => {
      const slot = 2.08 * tall ** 0.75 * plankSize ** 0.25;
      const shift = (slideX - 0.5) * slot + rowAt(row, 1)() * slot;
      const [from, to] = [Math.floor((-halfX - shift) / slot) - 1, Math.ceil((halfX - shift) / slot)];
      const starts = (i: number) => slotAt(row, i, 1)() < 0.5;
      const count = Math.round(mix(12, 18, grainFlow) * (tall / 0.6) ** 0.5);
      const plankOf = (i: number) => {
        let plank = i;
        while (!starts(plank) && plank > i - 6) plank--;
        return plank;
      };
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX - 0.1, top, halfX * 2 + 0.2, tall);
      ctx.clip();
      for (let i = from; i <= to; i++) pen.flat(woodOf(row, plankOf(i)).base, shift + i * slot, top - 0.01, slot + 0.02, tall + 0.02);
      /** Nothing grows over the end of a plank */
      const inPlank = (i: number) => {
        const [x0, x1] = [shift + i * slot - (starts(i) ? 0 : 0.4), shift + (i + 1) * slot + (starts(i + 1) ? 0 : 0.4)];
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, top, x1 - x0, tall);
        ctx.clip();
      };
      const later: (() => void)[] = [];
      for (let i = from; i <= to; i++) {
        inPlank(i);
        const plank = plankOf(i);
        const wood = woodOf(row, plank);
        const [phase, phase2, eye] = rolls(plankAt(row, plank, 7), 3);
        const [there, mirror, drop, wormRoll, wormSide, knotRoll, nailRoll] = rolls(slotAt(row, i, 2), 7);
        const [x0, middle] = [shift + i * slot, shift + (i + 0.5) * slot];
        const alive = there < share;
        const serial = i + row * 4;
        const creature = CREATURES[wrap(serial * stride + Math.floor(firstCreature * CREATURES.length), CREATURES.length)];
        const scale = tall * 0.8;
        const turned = (mirror < 0.5) !== (flipRoll < 0.5);
        const knots: readonly Dot[] = mirrored([[0, -0.21 - knotRoll * 0.09], [0.24, -0.16], [0.38, 0], [0.24, 0.16], [0, 0.22 + knotRoll * 0.08]]);
        const outline = alive ? (turned ? flip(creature.outline) : creature.outline) : knots;
        const { up, low } = reachOf(outline, slot / 2, scale);
        const cy = tall * (0.5 + (drop - 0.5) * (alive ? 0.03 : 0.3));

        // One line of grain, from the upper edge (0) to the lower edge (1) of the plank
        const wave = (x: number, v: number) => (Math.sin(x * 2.1 + phase * 6) * 0.05 + Math.sin(x * 4.3 + phase2 * 6 + v * 3) * 0.022) * grainFlow * tall * 2.4 * v * (1 - v) * 4;
        const yAt = (at: number, v: number, inner = 1) => {
          // One step beyond the slot, so that no seam shows
          const k = Math.max(0, Math.min(SAMPLES, at));
          const t = k / SAMPLES;
          const ease = Math.sin(t * Math.PI) ** 2;
          const c = mix(tall / 2, cy, ease);
          const x = x0 + t * slot;
          const calm = Math.max(0, 1 - Math.max(up[k], low[k]) / (tall * 0.22));
          const s = Math.abs(v - 0.5) * 2;
          const push = (v < 0.5 ? up[k] : low[k]) * inner;
          const bent = 1 - s ** (1 + (push / tall) * 1.1);
          return top + (v < 0.5 ? (c - push) * bent : tall - (tall - c - push) * bent) + wave(x, v) * calm;
        };
        const line = (v: number, w: number, color: string, id: number, inner?: number) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          const thick = (k: number) => Math.max(0.5 / unit, w * (0.7 + 0.5 * Math.sin((x0 + (k / SAMPLES) * slot) * 1.7 + id * 1.9 + phase * 9)));
          for (let k = -1; k <= SAMPLES + 1; k++) ctx.lineTo(x0 + (k / SAMPLES) * slot, yAt(k, v, inner) - thick(k));
          for (let k = SAMPLES + 1; k >= -1; k--) ctx.lineTo(x0 + (k / SAMPLES) * slot, yAt(k, v, inner) + thick(k));
          ctx.closePath();
          ctx.fill();
        };
        const girth = (0.75 + grainFlow * 0.4) * (tall / 0.6);
        // Closed rings between the creature and the grain that flows around it
        for (const inner of [0.24, 0.5, 0.76]) for (const v of [0.4999, 0.5001]) line(v, (inner === 0.5 ? 0.007 : 0.0045) * girth, inner === 0.5 ? wood.grain : wood.fine, inner * 20 + v, inner);
        for (let j = 0; j <= count; j++) {
          const bold = wrap(j * 3 + Math.floor(eye * 5), 5);
          line((j + 0.5) / (count + 1), [0.0125, 0.0045, 0.0085, 0.0045, 0.0065][bold] * girth, bold === 1 || bold === 3 ? wood.fine : wood.grain, j);
        }
        later.push(() => {
        pen.at(middle, top + cy, scale, (p) => {
          if (alive) creature.draw(p, wood);
          else {
            ringed(p, wood, knots, 4, { fill: wood.fine, step: 0.045 });
            knot(p, wood, 0, 0.005, 0.13, false);
          }
        }, 0, turned, 0.03);
        // Light on the upper edge, shade on the lower one
        pen.flat(lerpColor(wood.base, wood.pale, 0.5), x0, top - 0.01, slot + 0.01, 0.022);
        pen.flat(lerpColor(wood.base, wood.dark, 0.35), x0, top + tall - 0.018, slot + 0.01, 0.03);
        const end = starts(i);
        const last = starts(i + 1);
        const nail = (x: number, y: number) => {
          pen.disc(withAlpha(wood.dark, 0.35), x + 0.004, y + 0.006, 0.021);
          pen.disc(lerpColor(ink, pale, 0.35), x, y, 0.018);
          pen.disc(lerpColor(ink, pale, 0.7), x - 0.005, y - 0.005, 0.007);
        };
        for (const [shown, x] of [[end, x0 + 0.045], [last, x0 + slot - 0.045]] as const) if (shown) {
          nail(x, top + tall * 0.16);
          nail(x, top + tall * 0.84);
        } else if (nailRoll < 0.2 && x > middle) nail(x, top + tall * 0.12);
        if (end) pen.flat(wood.dark, x0 - 0.002, top, 0.013, tall);
        if (wormRoll < 0.42) {
          const wx = middle + (wormSide < 0.5 ? -1 : 1) * slot * 0.37;
          pen.at(wx, top + tall * (wormSide < 0.5 ? 0.86 : 0.88), tall * 0.42, (p) => woodworm(p, wood, lerpColor(ink, pale, 0.62)), 0, wormSide >= 0.5);
        }
        });
        ctx.restore();
      }
      for (const [i, draw] of later.entries()) {
        inPlank(from + i);
        draw();
        ctx.restore();
      }
      ctx.restore();
      pen.flat(lerpColor(ink, warm, 0.06), -halfX - 0.1, top + tall, halfX * 2 + 0.2, 0.022);
    };

    // Rows of different height, counted from the middle of the picture
    const heightOf = (row: number) => pick([0.5, 0.68, 0.58, 0.76], rowAt(row, 2)()) * plankSize;
    const gap = 0.022;
    let top = (slideY - 0.7) * 0.6;
    for (let row = 0; top < halfY; row++) {
      const tall = heightOf(row);
      drawRow(row, top, tall);
      top += tall + gap;
    }
    let bottom = (slideY - 0.7) * 0.6 - gap;
    for (let row = -1; bottom > -halfY; row--) {
      const tall = heightOf(row);
      drawRow(row, bottom - tall, tall);
      bottom -= tall + gap;
    }
    ctx.restore();
  },
};
