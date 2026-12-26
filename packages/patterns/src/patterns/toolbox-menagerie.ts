import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'toolSize', label: 'Tool Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'disguise', label: 'Disguise (feathers, stripes, spots)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'workshop', label: 'Workshop Jungle', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

// ── The workshop at night ─────────

interface Shed {
  look: Look;
  line: string;
  steel: string;
  steelDark: string;
  steelLight: string;
  wood: string;
  woodDark: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  pink: string;
  white: string;
  /** Worn paint of this tool */
  paint: string;
  trim: string;
  disguise: number;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.42 ? toned(look, color, 0.46) : level > 0.76 ? toned(look, color, 0.7) : color;
}

function eye(pen: Pen, s: Shed, x: number, y: number, r: number, gaze = 0.3) {
  pen.ball(s.white, x, y, r, r, 0, 0.018);
  pen.disc(s.line, x + r * gaze, y, r * 0.52);
  pen.disc(s.white, x + r * (gaze + 0.18), y - r * 0.2, r * 0.17);
}

/** A stroke of steel, wood or wire with a dark edge */
function rod(pen: Pen, s: Shed, color: string, wide: number, ...points: Dot[]) {
  pen.line(s.line, wide + 0.03, ...points);
  pen.line(color, wide, ...points);
}

function bent(pen: Pen, s: Shed, color: string, wide: number, points: readonly Dot[]) {
  pen.curve(s.line, wide + 0.03, points);
  pen.curve(color, wide, points);
}

const shine = (pen: Pen, s: Shed, a: Dot, b: Dot, wide = 0.018) => pen.line(withAlpha(s.white, 0.65), wide, a, b);

/** A foot made of three bent wires */
function claw(pen: Pen, s: Shed, x: number, y: number, size = 0.08) {
  for (const t of [-0.9, 0, 0.9]) pen.line(s.line, 0.026, [x, y - size * 0.4], [x + Math.sin(t + 0.4) * size, y]);
}

/** Threads across a bar from a to b */
function threads(pen: Pen, s: Shed, a: Dot, b: Dot, half: number, pitch = 0.035) {
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [ux, uy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
  pen.stroke(s.line, 0.012, (c) => {
    for (let d = pitch / 2; d < long; d += Math.max(pitch, 4 / pen.pixel)) {
      const [x, y] = [a[0] + ux * d, a[1] + uy * d];
      c.moveTo(x - uy * half - ux * half * 0.4, y + ux * half - uy * half * 0.4);
      c.lineTo(x + uy * half + ux * half * 0.4, y - ux * half + uy * half * 0.4);
    }
  });
}

type Beast = (pen: Pen, s: Shed) => void;

const hammerBird: Beast = (pen, s) => {
  for (const [x, knee, foot] of [[-0.1, -0.16, -0.06], [0.0, 0.06, 0.1]]) {
    rod(pen, s, s.steelDark, 0.016, [x, -0.44], [knee, -0.22], [foot, -0.02]);
    claw(pen, s, foot, 0, 0.08);
  }
  // The handle is neck and body in one
  pen.limb(s.paint, [[-0.3, -0.42], [-0.1, -0.54], [0.06, -0.72]], [0.1, 0.12, 0.062], 0.024);
  for (const t of [0.2, 0.42, 0.64]) pen.line(s.line, 0.014, between([-0.36, -0.5], [-0.02, -0.72], t), between([-0.24, -0.34], [0.06, -0.55], t));
  pen.limb(s.wood, [[0.05, -0.7], [0.13, -0.9], [0.15, -1.2]], [0.052, 0.044, 0.042], 0.024);
  pen.curve(s.woodDark, 0.012, [[0.07, -0.74], [0.135, -0.92], [0.145, -1.12]]);
  if (s.disguise > 0.3) for (const [i, a] of [-2.7, -3.0, -3.3].entries()) pen.limb([s.trim, s.paint, s.trim][i], [[-0.32, -0.44], polar(0.24, a, -0.32, -0.42)], [0.036, 0.016], 0.02);
  // The head with its claw as a crest
  pen.form(s.steel, (c) => {
    c.moveTo(0.08, -1.33);
    c.quadraticCurveTo(-0.12, -1.36, -0.26, -1.2);
    c.quadraticCurveTo(-0.1, -1.24, 0.06, -1.16);
    c.lineTo(0.24, -1.16);
    c.lineTo(0.33, -1.2);
    c.lineTo(0.42, -1.2);
    c.lineTo(0.42, -1.15);
    c.lineTo(0.52, -1.15);
    c.lineTo(0.52, -1.34);
    c.lineTo(0.42, -1.34);
    c.lineTo(0.42, -1.29);
    c.lineTo(0.33, -1.29);
    c.lineTo(0.24, -1.33);
    c.closePath();
  }, 0.026);
  shine(pen, s, [0.1, -1.29], [0.3, -1.27]);
  eye(pen, s, 0.17, -1.245, 0.052);
};

const parrotPliers: Beast = (pen, s) => {
  // Hangs on to a branch at y = 0
  for (const m of [-1, 1]) {
    pen.limb(m < 0 ? deep(s.look, s.paint, 0.2) : s.paint, [[m * -0.03, -0.5], [m * 0.13, -0.26], [m * 0.13, 0.04], [m * 0.05, 0.42]], [0.05, 0.078, 0.07, 0.034], 0.024);
    if (s.disguise > 0.25) for (const y of [-0.16, -0.02, 0.12]) pen.arc(s.trim, 0.024, m * 0.125, y, 0.048, 0.4, Math.PI - 0.4);
  }
  for (const m of [-1, 1]) for (const d of [-0.03, 0.03]) pen.line(s.steelDark, 0.03, [m * 0.12 + d, -0.06], [m * 0.12 + d * 1.2, 0.04]);
  // Lower jaw, then the big hooked one
  pen.form(s.steelDark, (c) => {
    c.moveTo(0.06, -0.58);
    c.quadraticCurveTo(0.22, -0.62, 0.24, -0.72);
    c.quadraticCurveTo(0.12, -0.74, 0.04, -0.7);
    c.closePath();
  }, 0.024);
  pen.form(s.steel, (c) => {
    c.moveTo(-0.1, -0.5);
    c.bezierCurveTo(-0.24, -0.72, -0.14, -0.99, 0.08, -0.99);
    c.bezierCurveTo(0.3, -0.98, 0.38, -0.84, 0.32, -0.64);
    c.quadraticCurveTo(0.26, -0.78, 0.12, -0.78);
    c.quadraticCurveTo(0.04, -0.74, 0.08, -0.5);
    c.closePath();
  }, 0.026);
  for (const x of [0.17, 0.215, 0.26]) pen.line(s.line, 0.012, [x, -0.86], [x + 0.02, -0.79]);
  pen.ball(s.steelLight, -0.01, -0.54, 0.075, 0.075, 0, 0.024);
  pen.line(s.line, 0.018, [-0.045, -0.56], [0.025, -0.52]);
  eye(pen, s, 0.0, -0.84, 0.062);
  if (s.disguise > 0.4) for (const [i, a] of [-2.2, -1.86, -1.5].entries()) pen.limb([s.trim, s.paint, s.trim][i], [[-0.04, -0.96], polar(0.2, a, -0.04, -0.96)], [0.03, 0.014], 0.02);
};

const sawCrocodile: Beast = (pen, s) => {
  for (const [x, t] of [[-0.4, -0.06], [-0.2, 0.06], [0.22, -0.05], [0.38, 0.05]]) pen.limb(s.wood, [[x, -0.18], [x + t, -0.02]], [0.06, 0.046], 0.022);
  // The blade with its teeth up
  const teeth: Dot[] = [];
  for (let i = 0; i <= 15; i++) {
    const x = mix(-0.98, 0.36, i / 15);
    const y = mix(-0.17, -0.46, i / 15);
    teeth.push([x, y], [x + 0.045, y - 0.075]);
  }
  pen.poly(s.steel, [...teeth.slice(0, -1), [0.4, -0.12], [-0.78, -0.12], [-1.0, -0.15]], 0.026);
  shine(pen, s, [-0.62, -0.17], [0.16, -0.19]);
  if (s.disguise > 0.3) for (const [x, y, r] of [[-0.42, -0.23, 0.028], [-0.18, -0.28, 0.036], [0.04, -0.32, 0.04], [-0.02, -0.2, 0.026], [0.2, -0.27, 0.034], [-0.3, -0.17, 0.02]]) pen.disc(s.trim, x, y, r);
  // The handle is the head
  pen.form(s.wood, (c) => {
    c.moveTo(0.3, -0.5);
    c.quadraticCurveTo(0.42, -0.62, 0.58, -0.53);
    c.quadraticCurveTo(0.8, -0.48, 1.06, -0.52);
    c.quadraticCurveTo(1.14, -0.44, 1.06, -0.36);
    c.lineTo(0.68, -0.29);
    c.lineTo(1.0, -0.2);
    c.quadraticCurveTo(1.04, -0.1, 0.94, -0.09);
    c.lineTo(0.38, -0.08);
    c.quadraticCurveTo(0.24, -0.26, 0.3, -0.5);
  }, 0.026);
  pen.poly(s.white, [[0.74, -0.306], [0.79, -0.245], [0.83, -0.325], [0.89, -0.26], [0.93, -0.342], [0.98, -0.28], [1.02, -0.355]], 0.012);
  pen.ball(s.line, 0.45, -0.28, 0.055, 0.1, 0.3, 0);
  for (const [x, y] of [[0.37, -0.47], [0.36, -0.14]]) pen.ball(s.gold, x, y, 0.026, 0.026, 0, 0.014);
  pen.disc(s.line, 1.04, -0.475, 0.018);
  eye(pen, s, 0.53, -0.53, 0.07, 0.4);
};

const ruleSnake: Beast = (pen, s) => {
  const joints: Dot[] = [[-0.86, -0.07], [-0.5, -0.1], [-0.27, -0.42], [0.02, -0.09], [0.36, -0.11], [0.5, -0.45], [0.25, -0.75], [0.57, -0.96]];
  for (let i = 0; i < joints.length - 1; i++) {
    const [a, b] = [joints[i], joints[i + 1]];
    const color = i % 2 && s.disguise > 0.2 ? s.trim : s.gold;
    rod(pen, s, color, 0.1, a, b);
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [ux, uy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    // Marks for the length, without any numbers
    pen.stroke(s.line, 0.012, (c) => {
      for (let k = 1; k < 9; k++) {
        const [x, y] = between(a, b, k / 9);
        const w = k % 3 ? 0.024 : 0.044;
        c.moveTo(x + uy * 0.05, y - ux * 0.05);
        c.lineTo(x + uy * (0.05 - w), y - ux * (0.05 - w));
      }
    });
  }
  for (const [x, y] of joints.slice(1, -1)) pen.ball(s.steel, x, y, 0.034, 0.034, 0, 0.018);
  pen.at(0.57, -0.96, 1, (p) => {
    p.curve(s.line, 0.036, [[0.1, 0.02], [0.18, 0.0], [0.24, -0.05]]);
    for (const e of [-0.09, -0.01]) p.curve(s.red, 0.02, [[0.1, 0.02], [0.18, 0.0], [0.25, e]]);
    p.ball(s.gold, 0.02, 0, 0.12, 0.078, -0.3, 0.026);
    eye(p, s, 0.02, -0.03, 0.044);
  });
};

const clampCrab: Beast = (pen, s) => {
  for (const m of [-1, 1]) for (const [i, [x, y]] of ([[0.4, -0.06], [0.5, -0.02], [0.33, 0]] as const).entries()) {
    rod(pen, s, s.steelDark, 0.026, [m * 0.2, -0.24 + i * 0.03], [m * (x - 0.02), -0.3 + i * 0.06], [m * (x + 0.06), y]);
  }
  for (const m of [-1, 1]) {
    rod(pen, s, s.steel, 0.05, [m * 0.24, -0.36], [m * 0.5, -0.5]);
    // Each claw is a clamp with a screw
    rod(pen, s, s.steel, 0.034, [m * 0.4, -0.42], [m * 0.4, -0.76]);
    threads(pen, s, [m * 0.4, -0.44], [m * 0.4, -0.74], 0.02);
    pen.box(s.steelDark, m * 0.4 - 0.055, -0.8, 0.11, 0.05, 0.014, 0.02);
    rod(pen, s, s.steelDark, 0.02, [m * 0.4 - 0.08, -0.41], [m * 0.4 + 0.08, -0.41]);
    const frame: Dot[] = [[m * 0.34, -0.55], [m * 0.68, -0.55], [m * 0.68, -1.0], [m * 0.36, -1.0]];
    pen.line(s.line, 0.12, ...frame);
    pen.line(s.paint, 0.082, ...frame);
    pen.box(s.steelDark, m * 0.4 - 0.05, -0.965, 0.1, 0.045, 0.012, 0.018);
  }
  for (const m of [-1, 1]) {
    rod(pen, s, s.steel, 0.024, [m * 0.09, -0.42], [m * 0.1, -0.6]);
    eye(pen, s, m * 0.1, -0.62, 0.062, m * -0.2);
  }
  pen.ball(s.paint, 0, -0.29, 0.33, 0.2, 0, 0.026);
  if (s.disguise > 0.2) for (const [x, y, r] of [[-0.18, -0.36, 0.036], [0.16, -0.38, 0.04], [0, -0.41, 0.028], [-0.24, -0.25, 0.026], [0.25, -0.26, 0.03]]) pen.disc(s.trim, x, y, r);
  pen.arc(s.line, 0.024, 0, -0.28, 0.09, 0.3, Math.PI - 0.3);
};

/** One screw as a fish of about half a unit */
const screwFish: Beast = (pen, s) => {
  pen.poly(s.steelDark, [[0.0, -0.05], [-0.06, -0.17], [-0.14, -0.05]], 0.02);
  pen.form(s.steel, (c) => {
    c.moveTo(-0.28, -0.055);
    c.lineTo(0.12, -0.062);
    c.quadraticCurveTo(0.24, -0.05, 0.32, 0.0);
    c.quadraticCurveTo(0.24, 0.05, 0.12, 0.062);
    c.lineTo(-0.28, 0.055);
    c.closePath();
  }, 0.024);
  threads(pen, s, [-0.26, 0], [0.08, 0], 0.056, 0.052);
  pen.poly(s.paint, [[-0.26, -0.055], [-0.42, -0.15], [-0.42, 0.15], [-0.26, 0.055]], 0.024);
  pen.line(s.line, 0.03, [-0.42, 0], [-0.36, 0]);
  eye(pen, s, 0.16, -0.01, 0.038, 0.3);
};

const flamingoKeys: Beast = (pen, s) => {
  rod(pen, s, s.pink, 0.018, [0.0, -0.6], [0.02, 0.02]);
  rod(pen, s, s.pink, 0.018, [-0.06, -0.58], [-0.2, -0.36], [0.0, -0.3]);
  claw(pen, s, 0.03, 0.03, 0.08);
  // The handle of a screwdriver makes the body
  if (s.disguise > 0.3) for (const a of [2.6, 2.95, 3.3]) pen.limb(s.pink, [[-0.2, -0.62], polar(0.24, a, -0.2, -0.62)], [0.044, 0.018], 0.02);
  pen.limb(s.pink, [[-0.22, -0.62], [-0.04, -0.68], [0.14, -0.72]], [0.1, 0.15, 0.09], 0.026);
  for (const y of [-0.74, -0.66, -0.58]) pen.line(deep(s.look, s.pink, 0.24), 0.018, [-0.22, y + 0.05], [0.06, y - 0.01]);
  // Neck and head: a key with a bend
  bent(pen, s, s.steel, 0.056, [[0.14, -0.72], [0.25, -0.86], [0.16, -1.04], [0.18, -1.2], [0.3, -1.28], [0.42, -1.2], [0.44, -1.1]]);
  pen.line(s.line, 0.062, [0.44, -1.13], [0.43, -1.07]);
  eye(pen, s, 0.32, -1.25, 0.042);
};

const learner: Beast = (pen, s) => {
  // The youngest screwdriver stands on one leg, nearly
  pen.at(0, 0, 1, (p) => {
    rod(p, s, s.steel, 0.034, [0, -0.04], [0, -0.42]);
    p.poly(s.steel, [[-0.045, -0.05], [0.045, -0.05], [0.034, 0.0], [-0.034, 0.0]], 0.02);
    rod(p, s, s.steelDark, 0.02, [0.03, -0.42], [0.18, -0.34], [0.06, -0.26]);
    for (const m of [-1, 1]) p.form(s.steel, (c) => c.ellipse(m * 0.2, -0.62 - (m > 0 ? 0.03 : -0.02), 0.12, 0.05, m * -0.4, 0, TAU), 0.022);
    p.form(s.pink, (c) => {
      c.moveTo(-0.05, -0.41);
      c.lineTo(0.05, -0.41);
      c.lineTo(0.06, -0.48);
      c.quadraticCurveTo(0.14, -0.62, 0.11, -0.86);
      c.quadraticCurveTo(0, -0.95, -0.11, -0.86);
      c.quadraticCurveTo(-0.14, -0.62, -0.06, -0.48);
      c.closePath();
    }, 0.026);
    for (const x of [-0.06, 0.06]) p.line(deep(s.look, s.pink, 0.24), 0.016, [x, -0.52], [x * 1.1, -0.66]);
    for (const m of [-1, 1]) eye(p, s, m * 0.055, -0.77, 0.045, m * -0.1);
    p.ball(s.line, 0.0, -0.69, 0.022, 0.026, 0, 0);
  }, 0.2);
  for (const [x, y] of [[0.4, -0.8], [0.44, -0.66], [-0.02, -0.98]]) pen.form(s.blue, (c) => {
    c.moveTo(x, y - 0.045);
    c.quadraticCurveTo(x + 0.036, y + 0.02, x, y + 0.024);
    c.quadraticCurveTo(x - 0.036, y + 0.02, x, y - 0.045);
  }, 0.014);
};

const wrenchWolf: Beast = (pen, s) => {
  // Sits and howls. The wheel that opens the jaw is an ear.
  if (s.disguise > 0.15) pen.limb(s.woodDark, [[-0.28, -0.1], [-0.5, -0.14], [-0.6, -0.36]], [0.05, 0.075, 0.02], 0.024);
  pen.ball(s.steelDark, -0.18, -0.17, 0.2, 0.17, -0.3, 0.024);
  for (const [x, d] of [[0.06, 0.02], [0.17, 0.05]]) pen.limb(s.steelDark, [[x, -0.42], [x + d, -0.03]], [0.05, 0.034], 0.022);
  pen.limb(s.steel, [[-0.22, -0.14], [-0.02, -0.4], [0.18, -0.74]], [0.12, 0.1, 0.085], 0.026);
  pen.limb(s.paint, [[-0.16, -0.22], [0.07, -0.55]], [0.044, 0.04], 0.016);
  pen.at(0.2, -0.78, 1, (p) => {
    p.form(s.steel, (c) => {
      c.moveTo(-0.14, 0.12);
      c.quadraticCurveTo(-0.24, -0.14, -0.04, -0.2);
      c.lineTo(0.34, -0.24);
      c.lineTo(0.38, -0.08);
      c.lineTo(0.1, -0.06);
      c.lineTo(0.08, 0.02);
      c.lineTo(0.02, 0.12);
      c.closePath();
    }, 0.026);
    p.form(s.steelLight, (c) => {
      c.moveTo(0.04, 0.02);
      c.lineTo(0.12, 0.1);
      c.lineTo(0.33, 0.12);
      c.lineTo(0.3, 0.22);
      c.lineTo(0.04, 0.2);
      c.lineTo(-0.06, 0.12);
      c.closePath();
    }, 0.026);
    p.box(s.gold, -0.12, 0.02, 0.14, 0.1, 0.03, 0.022);
    for (const x of [-0.09, -0.05, -0.01]) p.line(s.line, 0.012, [x, 0.03], [x, 0.11]);
    if (s.disguise > 0.25) p.poly(s.steelDark, [[-0.14, -0.14], [-0.3, -0.24], [-0.06, -0.22]], 0.024);
    p.disc(s.line, 0.36, -0.2, 0.03);
    p.arc(s.line, 0.026, 0.06, -0.13, 0.04, 0.2, Math.PI - 0.2);
  }, -0.95);
  for (const r of [0.0, 0.1, 0.2]) pen.arc(withAlpha(s.white, 0.85), 0.02, 0.46, -1.22, 0.1 + r, -1.2, -0.3);
};

const brushHedgehog: Beast = (pen, s) => {
  for (const x of [-0.2, 0.12]) pen.ball(s.woodDark, x, -0.03, 0.055, 0.034, 0, 0.02);
  const n = 34;
  for (const [reach, color, wide] of [[0.5, s.line, 0.034], [0.49, s.steel, 0.014]] as const) pen.stroke(color, wide, (c) => {
    for (let i = 0; i <= n; i++) {
      const a = Math.PI * (0.98 + (i / n) * 0.82);
      const r = reach - (i % 3) * 0.05;
      c.moveTo(...polar(0.12, a, -0.06, -0.16));
      c.lineTo(...polar(r, a, -0.06, -0.12));
    }
  });
  pen.form(s.wood, (c) => {
    c.moveTo(-0.44, -0.17);
    c.quadraticCurveTo(-0.04, -0.3, 0.2, -0.26);
    c.quadraticCurveTo(0.42, -0.22, 0.52, -0.1);
    c.quadraticCurveTo(0.36, -0.02, 0.2, -0.03);
    c.lineTo(-0.4, -0.03);
    c.closePath();
  }, 0.026);
  pen.curve(s.woodDark, 0.012, [[-0.34, -0.1], [-0.1, -0.12], [0.12, -0.1]]);
  pen.ball(s.line, 0.52, -0.105, 0.038, 0.034, 0, 0);
  eye(pen, s, 0.31, -0.17, 0.042);
};

const tapeSnail: Beast = (pen, s) => {
  bent(pen, s, s.gold, 0.1, [[-0.5, -0.05], [-0.1, -0.06], [0.42, -0.06], [0.58, -0.16], [0.6, -0.34]]);
  pen.stroke(s.line, 0.012, (c) => {
    for (let i = 0; i < 12; i++) {
      c.moveTo(-0.42 + i * 0.074, -0.004);
      c.lineTo(-0.42 + i * 0.074, i % 3 ? -0.034 : -0.062);
    }
  });
  for (const [x, y] of [[0.52, -0.62], [0.68, -0.6]]) {
    rod(pen, s, s.steel, 0.018, [0.6, -0.36], [x, y + 0.02]);
    eye(pen, s, x, y, 0.046, 0.2);
  }
  pen.box(s.gold, 0.53, -0.41, 0.15, 0.13, 0.05, 0.024);
  pen.arc(s.line, 0.018, 0.62, -0.35, 0.035, 0.2, 2);
  // The case is the shell
  pen.box(s.paint, -0.46, -0.68, 0.64, 0.61, [0.3, 0.26, 0.05, 0.12], 0.028);
  pen.ball(s.steelLight, -0.15, -0.38, 0.2, 0.2, 0, 0.022);
  if (s.disguise > 0.2) {
    const coil = Array.from({ length: 22 }, (_, i) => polar(0.012 + i * 0.0075, i * 0.62, -0.15, -0.38));
    pen.curve(s.line, 0.03, coil);
  }
  shine(pen, s, [-0.36, -0.52], [-0.3, -0.59], 0.026);
};

const oilElephant: Beast = (pen, s) => {
  for (const x of [-0.26, -0.1, 0.12, 0.26]) pen.box(s.steelDark, x - 0.05, -0.17, 0.1, 0.17, 0.02, 0.022);
  bent(pen, s, s.steelDark, 0.022, [[-0.32, -0.42], [-0.48, -0.34], [-0.46, -0.18]]);
  pen.ball(s.trim, -0.46, -0.15, 0.036, 0.05, 0, 0.018);
  // The spout is a trunk
  pen.limb(s.steel, [[0.2, -0.56], [0.46, -0.62], [0.62, -0.84], [0.8, -1.02]], [0.09, 0.06, 0.036, 0.022], 0.026);
  pen.form(s.gold, (c) => {
    c.moveTo(0.86, -1.02);
    c.quadraticCurveTo(0.92, -0.92, 0.86, -0.91);
    c.quadraticCurveTo(0.8, -0.92, 0.86, -1.02);
  }, 0.016);
  pen.form(s.paint, (c) => {
    c.moveTo(-0.38, -0.12);
    c.lineTo(-0.38, -0.34);
    c.bezierCurveTo(-0.38, -0.72, 0.36, -0.86, 0.38, -0.4);
    c.lineTo(0.38, -0.12);
    c.closePath();
  }, 0.028);
  pen.line(s.line, 0.018, [-0.37, -0.22], [0.37, -0.22]);
  pen.line(s.steelLight, 0.032, [-0.36, -0.17], [0.36, -0.17]);
  if (s.disguise > 0.2) {
    pen.form(s.trim, (c) => {
      c.moveTo(-0.3, -0.5);
      c.quadraticCurveTo(-0.14, -0.66, 0.02, -0.66);
      c.lineTo(0.0, -0.36);
      c.quadraticCurveTo(-0.16, -0.32, -0.32, -0.36);
      c.closePath();
    }, 0.02);
    for (const [x, y] of [[-0.22, -0.44], [-0.1, -0.52], [-0.08, -0.41]]) pen.disc(s.gold, x, y, 0.026);
  }
  // An ear like a funnel
  pen.form(deep(s.look, s.paint, 0.18), (c) => c.ellipse(0.06, -0.46, 0.13, 0.19, 0.2, 0, TAU), 0.026);
  pen.arc(s.line, 0.014, 0.06, -0.46, 0.08, 1.2, 3.4);
  eye(pen, s, 0.27, -0.56, 0.046);
  pen.poly(s.white, [[0.32, -0.42], [0.52, -0.42], [0.34, -0.34]], 0.018);
};

const levelCaterpillar: Beast = (pen, s) => {
  for (let i = 0; i < 9; i++) pen.line(s.line, 0.036, [-0.56 + i * 0.13, -0.1], [-0.58 + i * 0.13 + (i % 2) * 0.04, 0]);
  pen.box(s.green, -0.66, -0.36, 1.26, 0.28, 0.04, 0.028);
  if (s.disguise > 0.2) for (let i = 0; i < 4; i++) pen.flat(s.trim, -0.6 + i * 0.32, -0.36, 0.05, 0.28);
  for (const x of [-0.42, -0.02]) {
    pen.box(lerpColor(s.gold, s.white, 0.35), x - 0.1, -0.3, 0.22, 0.13, 0.06, 0.022);
    pen.disc(s.white, x + (x < -0.2 ? 0.03 : 0.0), -0.235, 0.044, 0.036);
    for (const d of [-0.045, 0.065]) pen.line(s.line, 0.012, [x + d, -0.29], [x + d, -0.18]);
  }
  pen.ball(s.red, 0.6, -0.26, 0.17, 0.17, 0, 0.028);
  for (const m of [0.52, 0.68]) {
    bent(pen, s, s.steel, 0.014, [[m, -0.4], [m + 0.02, -0.52], [m + 0.07, -0.56]]);
    pen.ball(s.gold, m + 0.08, -0.565, 0.034, 0.034, 0, 0.018);
  }
  eye(pen, s, 0.65, -0.29, 0.05);
  pen.arc(s.line, 0.02, 0.66, -0.2, 0.05, 0.3, 2.2);
};

const viseHippo: Beast = (pen, s) => {
  // Half under water
  pen.form(deep(s.look, s.paint, 0.14), (c) => {
    c.moveTo(-0.72, 0.04);
    c.quadraticCurveTo(-0.68, -0.34, -0.2, -0.36);
    c.lineTo(0.2, 0.04);
    c.closePath();
  }, 0.026);
  rod(pen, s, s.steel, 0.05, [0.3, -0.1], [0.86, -0.1]);
  threads(pen, s, [0.58, -0.1], [0.84, -0.1], 0.028);
  rod(pen, s, s.steelDark, 0.024, [0.86, -0.24], [0.86, 0.04]);
  for (const y of [-0.25, 0.04]) pen.ball(s.steelDark, 0.86, y, 0.034, 0.034, 0, 0.02);
  pen.box(s.paint, -0.16, -0.24, 0.72, 0.26, 0.05, 0.028);
  pen.box(s.steelLight, 0.12, -0.32, 0.42, 0.08, 0.012, 0.022);
  for (let i = 0; i < 5; i++) pen.line(s.line, 0.012, [0.16 + i * 0.08, -0.31], [0.2 + i * 0.08, -0.25]);
  pen.at(-0.12, -0.32, 1, (p) => {
    p.box(s.steelLight, 0.18, 0.03, 0.46, 0.08, 0.012, 0.022);
    for (let i = 0; i < 5; i++) p.line(s.line, 0.012, [0.24 + i * 0.08, 0.04], [0.2 + i * 0.08, 0.1]);
    p.form(s.paint, (c) => {
      c.moveTo(-0.16, 0.18);
      c.quadraticCurveTo(-0.26, -0.2, 0.06, -0.26);
      c.quadraticCurveTo(0.24, -0.22, 0.36, -0.22);
      c.quadraticCurveTo(0.74, -0.3, 0.72, -0.02);
      c.quadraticCurveTo(0.7, 0.06, 0.6, 0.05);
      c.lineTo(0.1, 0.05);
      c.closePath();
    }, 0.028);
    for (const x of [0.56, 0.65]) p.disc(s.line, x, -0.15, 0.022, 0.03);
    for (const x of [-0.08, 0.06]) p.ball(s.pink, x, -0.28, 0.05, 0.06, 0, 0.024);
    eye(p, s, 0.15, -0.23, 0.056);
    if (s.disguise > 0.3) for (const [x, y, r] of [[0.0, -0.05, 0.034], [0.3, -0.08, 0.04], [0.45, -0.04, 0.026], [0.1, 0.0, 0.026]]) p.disc(s.trim, x, y, r);
  }, -0.42);
};

const wingNut: Beast = (pen, s) => {
  // A butterfly of about half a unit
  for (const m of [-1, 1]) {
    pen.form(s.gold, (c) => {
      c.moveTo(m * 0.03, 0.04);
      c.bezierCurveTo(m * 0.06, -0.24, m * 0.3, -0.3, m * 0.3, -0.12);
      c.bezierCurveTo(m * 0.3, 0.02, m * 0.12, 0.05, m * 0.03, 0.1);
      c.closePath();
    }, 0.03);
    if (s.disguise > 0.3) pen.disc(s.paint, m * 0.2, -0.13, 0.052);
  }
  rod(pen, s, s.steel, 0.034, [0, -0.1], [0, 0.17]);
  for (const m of [-1, 1]) pen.line(s.line, 0.016, [0, -0.1], [m * 0.07, -0.22]);
};

const nutBeetle: Beast = (pen, s) => {
  for (const m of [-1, 0, 1]) pen.line(s.line, 0.036, [m * 0.13, -0.1], [m * 0.18, 0]);
  pen.poly(s.paint, Array.from({ length: 6 }, (_, i) => polar(0.2, i * 1.047, 0, -0.2)), 0.034);
  pen.ball(s.line, 0, -0.2, 0.08, 0.08, 0, 0);
  for (const [x, y] of [[-0.1, -0.3], [0.09, -0.31], [-0.13, -0.17]]) pen.disc(s.trim, x, y, 0.03);
  eye(pen, s, 0.2, -0.25, 0.055);
};

// ── Things that grow here ─────────

function nailReeds(pen: Pen, s: Shed, luck: readonly number[]) {
  for (let i = 0; i < 5; i++) {
    const [x, h, t] = [-0.24 + i * 0.12, 0.3 + luck[i % luck.length] * 0.42, (i - 2) * 0.08];
    const top: Dot = [x + t * h, -h];
    rod(pen, s, s.steelLight, 0.022, [x, 0.03], top);
    pen.at(top[0], top[1], 1, (p) => p.box(s.steel, -0.055, -0.022, 0.11, 0.034, 0.008, 0.02), t);
  }
}

function boltFlower(pen: Pen, s: Shed, luck: readonly number[]) {
  for (const [x, h, size] of [[-0.14, 0.34 + luck[0] * 0.2, 0.13], [0.12, 0.22 + luck[1] * 0.16, 0.1]]) {
    rod(pen, s, s.green, 0.022, [x, 0.03], [x, -h]);
    for (const m of [-1, 1]) pen.form(s.green, (c) => c.ellipse(x + m * 0.07, -h * 0.4, 0.075, 0.03, m * -0.5, 0, TAU), 0.02);
    pen.poly(s.trim, Array.from({ length: 6 }, (_, i) => polar(size, i * 1.047 + luck[2], x, -h)), 0.026);
    pen.ball(s.gold, x, -h, size * 0.46, size * 0.46, 0, 0.018);
  }
}

function springFern(pen: Pen, s: Shed, luck: readonly number[]) {
  const lean = luck[0] < 0.5 ? -0.12 : 0.12;
  const h = 0.4 + luck[1] * 0.26;
  const coil = Array.from({ length: 41 }, (_, i): Dot => {
    const t = i / 40;
    const a = t * TAU * 5;
    return [lean * t * t + Math.cos(a) * 0.095 * (1 - t * 0.35), 0.0 - t * h + Math.sin(a) * 0.034];
  });
  bent(pen, s, s.steelLight, 0.022, coil);
  pen.ball(s.red, lean, -h - 0.06, 0.07, 0.07, 0, 0.022);
}

function shavings(pen: Pen, s: Shed, luck: readonly number[]) {
  for (const [i, [x, y, r]] of ([[-0.2, -0.1, 0.13], [0.16, -0.09, 0.11], [-0.02, -0.2, 0.15]] as const).entries()) {
    const start = luck[i] * TAU;
    const curl = Array.from({ length: 20 }, (_, k) => polar(r * (0.22 + (k / 19) * 0.8), start + k * 0.52, x, y));
    pen.curve(s.line, 0.074, curl);
    pen.curve(lerpColor(s.wood, s.white, 0.25 + i * 0.16), 0.044, curl);
  }
}

/** A paint brush stands like a palm in the dark */
function brushPalm(pen: Pen, s: Shed, tone: string, crown: string, h: number, lean: number) {
  const top: Dot = [lean, -h];
  pen.limb(tone, [[0, 0.1], [lean * 0.3, -h * 0.5], top], [0.05, 0.075, 0.05], 0);
  pen.at(top[0], top[1], 1, (p) => {
    p.box(crown, -0.13, -0.16, 0.26, 0.2, 0.02, 0);
    p.form(tone, (c) => {
      c.moveTo(-0.12, -0.15);
      c.bezierCurveTo(-0.16, -0.36, -0.5, -0.42, -0.62, -0.2);
      c.bezierCurveTo(-0.62, -0.62, -0.26, -0.7, -0.08, -0.52);
      c.bezierCurveTo(-0.1, -0.76, 0.1, -0.76, 0.08, -0.52);
      c.bezierCurveTo(0.26, -0.7, 0.62, -0.62, 0.62, -0.2);
      c.bezierCurveTo(0.5, -0.42, 0.16, -0.36, 0.12, -0.15);
      c.closePath();
    }, 0);
  }, lean * 0.4);
}

const PLANTS = [nailReeds, boltFlower, springFern, shavings];

interface Kept {
  draw: Beast;
  size: number;
}

const LAND: readonly Kept[] = [
  { draw: hammerBird, size: 0.98 },
  { draw: tapeSnail, size: 0.96 },
  { draw: sawCrocodile, size: 0.74 },
  { draw: wrenchWolf, size: 1 },
  { draw: brushHedgehog, size: 1 },
  { draw: ruleSnake, size: 0.88 },
  { draw: oilElephant, size: 1.08 },
  { draw: levelCaterpillar, size: 0.86 },
  { draw: clampCrab, size: 0.86 },
];

// scheme-mode: semantic — bg tints the night, foregrounds for worn paint, wood and brass
export const toolboxMenagerie: PatternGenerator = {
  name: 'toolbox-menagerie',
  displayName: 'Toolbox Menagerie',
  description:
    'At night the tools of a workshop are animals: pliers are parrots, a hammer is a long bird, a saw is a crocodile, a folding rule is a snake, a clamp is a crab, screws swim in a school, and a small screwdriver learns to be a flamingo.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const toolSize = getParam(options, paramDefs, 'toolSize');
    const disguise = getParam(options, paramDefs, 'disguise');
    const workshop = getParam(options, paramDefs, 'workshop');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 96);
    const [slideX, slideY, firstBeast, beastStep, waveA, waveB, firstRow] = rolls(forkRand(rand), 7);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.52, 1.5];
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const shed: Shed = {
      look,
      line: lerpColor(ink, night ? bg : pale, 0.04),
      steel: lerpColor(ink, pale, 0.74),
      steelDark: lerpColor(ink, pale, 0.5),
      steelLight: lerpColor(ink, pale, 0.88),
      wood: wash(30, 0.62, 0.66),
      woodDark: wash(24, 0.4, 0.36),
      gold: wash(46, 0.74, 0.78),
      red: wash(6, 0.5, 0.42),
      blue: wash(205, 0.62, 0.68),
      green: wash(140, 0.54, 0.54),
      pink: single ? tone(0.8) : near(look, 350, 0.66),
      white: lerpColor(pale, bg, night ? 0 : 0.02),
      paint: ink,
      trim: pale,
      disguise,
    };
    const offY = (slideY - 0.5) * 0.4 + 0.5;
    const stride = [1, 2, 4, 5, 7, 8][Math.floor(beastStep * 6)];
    const swell = (row: number, x: number) => Math.sin(x * 1.25 + waveA * TAU + row * 2.1) * 0.12 + Math.sin(x * 2.3 + waveB * TAU + row) * 0.04;
    const parity = Math.floor(firstRow * 3);

    const toolOf = (roll: number, kind: number, behind: string): Shed => {
      const first = Math.floor(roll * paints.length);
      const paint = distinct(behind, paints.map((_, i) => paints[wrap(first + i, paints.length)]), 110);
      return { ...shed, paint, trim: distinct(paint, [paints[wrap(Math.floor(roll * 97) + kind, paints.length)], shed.white, shed.gold], 90) };
    };
    // Every third band is a pool
    const isPool = (row: number) => wrap(row + parity, 3) === 0;
    const groundOf = (row: number) => {
      if (single) return tone(night ? 0.2 + wrap(row, 3) * 0.05 : 0.36 + wrap(row, 3) * 0.08);
      const base = isPool(row) ? near(look, 205, night ? 0.3 : 0.46) : near(look, wrap(row + parity, 3) === 1 ? 140 : 275, night ? 0.26 : 0.38);
      return night ? lerpColor(base, bg, 0.35) : base;
    };
    const shoreOf = (row: number) => (px: number) => offY + row * down + swell(row, px) * (isPool(row) ? 0.2 : 1);
    const [top, end] = [Math.floor((-halfY - offY - 0.4) / down), Math.ceil((halfY - offY + down) / down)];
    const colsOf = (row: number) => {
      const offX = (slideX + row * 0.41) * across;
      return { offX, from: Math.floor((-halfX - offX - 1.2) / across), to: Math.ceil((halfX - offX + 1.2) / across) };
    };

    // The land behind everybody
    for (let row = top; row <= end; row++) {
      const { offX, from, to } = colsOf(row);
      const behind = groundOf(row - 1);
      const shore = shoreOf(row);
      const y = offY + row * down;
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 1), 8);
        const x = offX + (col + 0.5) * across;
        // The moon is the blade of a saw
        if (wrap(col * 2 + row, 7) === 0) pen.at(x + 0.1, y - 0.72, 0.3, (p) => {
          p.disc(withAlpha(shed.gold, 0.14), 0, 0, 2);
          p.disc(withAlpha(shed.gold, 0.18), 0, 0, 1.5);
          p.poly(lerpColor(shed.white, shed.gold, 0.3), Array.from({ length: 48 }, (_, i) => polar(i % 2 ? 0.88 : 1.04, (i / 48) * TAU + (i % 2) * 0.1)), 0.06);
          p.disc(lerpColor(shed.white, shed.gold, 0.55), 0, 0, 0.62);
          for (const [dx, dy, r] of [[-0.24, -0.2, 0.12], [0.2, 0.1, 0.16], [-0.08, 0.34, 0.08]]) p.disc(lerpColor(shed.white, shed.gold, 0.8), dx, dy, r);
          p.disc(behind, 0, 0, 0.1);
        });
        else for (let i = 0; i < 2; i++) if (luck[i] < workshop) {
          const dark = lerpColor(behind, night ? pale : ink, night ? 0.07 + i * 0.04 : 0.16 + i * 0.1);
          const px = x + (i - 0.5) * 0.72 + (luck[i + 3] - 0.5) * 0.2;
          pen.at(px, shore(px) + 0.05, i ? 0.8 : 1, (p) => brushPalm(p, shed, dark, lerpColor(dark, shed.gold, 0.14), 0.42 + luck[i + 4] * 0.26, (luck[i + 5] - 0.5) * 0.3));
        }
      }
      pen.form(groundOf(row), (c) => {
        c.moveTo(-halfX - 0.2, y + down * 1.4);
        for (let i = Math.floor((-halfX - 0.2) / 0.12); i * 0.12 <= halfX + 0.3; i++) c.lineTo(i * 0.12, shore(i * 0.12));
        c.lineTo(halfX + 0.4, y + down * 1.4);
        c.closePath();
      }, 0.028, shed.line);
      const mark = lerpColor(groundOf(row), isPool(row) ? shed.white : night ? pale : shed.wood, isPool(row) ? 0.45 : 0.3);
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 3), 20);
        for (let i = 0; i < 7; i++) {
          const px = offX + (col + luck[i]) * across;
          const py = shore(px) + 0.1 + luck[i + 7] * 0.3;
          if (isPool(row)) pen.curve(mark, 0.02, [[px - 0.12, py], [px - 0.04, py - 0.024], [px + 0.04, py], [px + 0.12, py - 0.02]]);
          else pen.at(px, py, 1, (p) => p.poly(mark, [[-0.05, 0.012], [-0.02, -0.022], [0.05, -0.012], [0.026, 0.02]], 0), luck[i + 7] * 6);
        }
      }
    }

    for (let row = top; row <= end; row++) {
      const { offX, from, to } = colsOf(row);
      const pool = isPool(row);
      const shore = shoreOf(row);
      const y = offY + row * down;
      const beastOf = (col: number) => wrap((col + row * 4) * stride + Math.floor(firstBeast * LAND.length), LAND.length);
      // Cables hang from nail to nail, and the parrots sit on them
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 2), 10);
        const x = offX + col * across;
        const wire = (t: number): Dot => [x + (t - 0.5) * across, y - 1.2 + Math.sin(t * Math.PI) * 0.15];
        if (luck[8] > workshop) continue;
        const line = Array.from({ length: 9 }, (_, i) => wire(i / 8));
        pen.curve(shed.line, 0.052, line);
        pen.curve(shed.red, 0.026, line);
        for (let i = 0; i < 4; i++) if (luck[i] < workshop) {
          const [lx, ly] = wire(0.14 + i * 0.24);
          pen.at(lx, ly, 1, (p) => p.form(shed.green, (c) => c.ellipse(0, 0.09, 0.034, 0.09, 0.3 - luck[i + 4] * 0.6, 0, TAU), 0.02));
        }
        for (const t of [0, 1]) pen.ball(shed.steelLight, ...wire(t), 0.036, 0.036, 0, 0.02);
      }

      // Plants between the animals
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 4), 8);
        if (luck[0] > workshop) continue;
        const px = offX + (col + 0.5) * across;
        const kind = Math.floor(luck[2] * PLANTS.length);
        pen.at(px, shore(px) + 0.04, 0.92, (p) => PLANTS[pool && kind === 3 ? 0 : kind](p, toolOf(luck[4], kind, groundOf(row - 1)), luck.slice(3)));
      }

      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 5), 14);
        const x = offX + (col + (luck[0] - 0.5) * 0.12) * across;
        const at = shore(x);
        const lean = pool ? 0 : (shore(x + 0.2) - shore(x - 0.2)) * 1.4;
        const mirror = luck[1] < 0.5;
        const n = beastOf(col);
        const own = toolOf(luck[2], n, groundOf(row - 1));
        if (pool) {
          const kind = wrap(col + row, 4);
          const ripple = (rx: number, wide: number) => {
            for (const k of [0, 1]) pen.stroke(withAlpha(shed.white, 0.7 - k * 0.3), 0.018, (c) => c.ellipse(rx, at + 0.07 + k * 0.02, wide * (1 + k * 0.24), 0.05 + k * 0.03, 0, 0.1, Math.PI - 0.1));
          };
          if (kind === 0) {
            // Two who can do it, and one who learns
            pen.at(x - 0.42, at + 0.1, 0.88 * toolSize, (p) => flamingoKeys(p, own));
            pen.at(x - 0.02, at + 0.18, 0.74 * toolSize, (p) => flamingoKeys(p, own));
            pen.at(x + 0.44, at + 0.14, 0.72 * toolSize, (p) => learner(p, own));
            for (const dx of [-0.4, 0, 0.44]) ripple(x + dx, 0.12);
          } else if (kind === 2) {
            pen.at(x, at + 0.12, toolSize, (p) => viseHippo(p, own), 0, mirror);
            ripple(x, 0.72);
          } else {
            // Screws jump out of the pool
            const count = 6;
            for (let i = 0; i < count; i++) {
              const a = Math.PI * (1.04 + (i / (count - 1)) * 0.92);
              const [fx, fy] = [x + Math.cos(a) * 0.56, at + 0.06 + Math.sin(a) * (0.66 + (i % 2) * 0.1)];
              pen.at(fx, fy, 0.64 * toolSize, (p) => screwFish(p, { ...own, paint: paints[wrap(i + col, paints.length)] }), Math.atan2(Math.cos(a) * 0.72, -Math.sin(a) * 0.56));
            }
            ripple(x - 0.56, 0.14);
            ripple(x + 0.56, 0.14);
          }
        } else {
          const { draw, size } = LAND[n];
          pen.at(x, at + 0.05, size * toolSize, (p) => draw(p, own), lean, mirror);
          if (luck[3] < workshop) {
            const bx = x + (luck[4] < 0.5 ? -1 : 1) * 0.56;
            pen.at(bx, shore(bx) + 0.26 + luck[5] * 0.1, 0.62 * toolSize, (p) => nutBeetle(p, toolOf(luck[6], 3, groundOf(row))), 0, luck[4] > 0.5);
          }
        }
        const tall = !pool && (LAND[n].draw === hammerBird || LAND[n].draw === ruleSnake || LAND[n].draw === wrenchWolf);
        const [perch] = rolls(placeAt(row, col, 2), 9).slice(8);
        if (luck[7] < 0.66 && !tall && perch <= workshop) {
          const t = 0.3 + luck[8] * 0.4;
          pen.at(offX + (col + t - 0.5) * across, y - 1.2 + Math.sin(t * Math.PI) * 0.15, 0.48 * toolSize, (p) => parrotPliers(p, toolOf(luck[9], 5, groundOf(row - 1))), 0, luck[10] < 0.5);
        }
        if (luck[11] < workshop * 0.8) pen.at(x + 0.62, y - 0.78 - luck[12] * 0.2, 0.46 * toolSize, (p) => wingNut(p, toolOf(luck[13], 2, groundOf(row - 1))), (luck[12] - 0.5) * 1.2);
      }
    }
    ctx.restore();
  },
};
