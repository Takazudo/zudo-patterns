import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'potSize', label: 'Pot Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'relatives', label: 'Relatives', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'shelf', label: 'Shelf', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

// ── The pots ─────────

interface Shape {
  /** Right half of the outline, from the lid down to the foot */
  half: readonly Dot[];
  top: number;
  lid: number;
  foot: number;
  face: number;
}
const SHAPES = {
  round: { half: [[0.26, -0.8], [0.45, -0.56], [0.42, -0.24], [0.2, -0.05]], top: -0.8, lid: 0.25, foot: 0.24, face: -0.4 },
  coffee: { half: [[0.19, -1.12], [0.23, -0.8], [0.33, -0.4], [0.35, -0.08]], top: -1.12, lid: 0.2, foot: 0.33, face: -0.5 },
  squat: { half: [[0.3, -0.62], [0.53, -0.44], [0.52, -0.2], [0.26, -0.05]], top: -0.62, lid: 0.28, foot: 0.3, face: -0.32 },
  square: { half: [[0.36, -0.8], [0.42, -0.74], [0.43, -0.42], [0.42, -0.1], [0.36, -0.05]], top: -0.8, lid: 0.27, foot: 0.32, face: -0.42 },
  pear: { half: [[0.15, -1.04], [0.2, -0.82], [0.38, -0.5], [0.42, -0.24], [0.22, -0.05]], top: -1.04, lid: 0.16, foot: 0.24, face: -0.38 },
  gourd: { half: [[0.17, -1.06], [0.28, -0.9], [0.2, -0.7], [0.4, -0.44], [0.4, -0.2], [0.22, -0.05]], top: -1.06, lid: 0.17, foot: 0.24, face: -0.34 },
  cone: { half: [[0.14, -0.98], [0.24, -0.7], [0.4, -0.34], [0.5, -0.07]], top: -0.98, lid: 0.16, foot: 0.46, face: -0.34 },
} satisfies Record<string, Shape>;
type ShapeName = keyof typeof SHAPES;
type Handle = 'ear' | 'hoop' | 'angle' | 'curl' | 'none';
type Spout = 'swan' | 'straight' | 'beak' | 'long';
type Mood = 'smile' | 'nap' | 'stern' | 'laugh' | 'oh';

interface Glaze {
  base: string;
  first: string;
  second: string;
  motif: number;
}
interface Room {
  look: Look;
  line: string;
  white: string;
  gold: string;
  blush: string;
}

/** Bold porcelain patterns over the area of a pot, about one unit wide and high */
function porcelain(pen: Pen, { base, first, second, motif }: Glaze) {
  if (motif === 0) {
    for (let i = -3; i <= 3; i++) pen.flat(i % 2 ? first : second, i * 0.17 - 0.045, -1.2, 0.09, 1.2);
  } else if (motif === 1) {
    for (let j = 0; j < 7; j++) for (let i = -3; i <= 3; i++) pen.disc((i + j) % 2 ? first : second, (i + (j % 2) / 2) * 0.2, -0.06 - j * 0.17, 0.058);
  } else if (motif === 2) {
    for (let j = 0; j < 5; j++) for (let i = -2; i <= 2; i++) {
      const [x, y] = [(i + (j % 2) / 2) * 0.3, -0.12 - j * 0.24];
      for (let k = 0; k < 5; k++) pen.disc((i + j) % 2 ? first : second, x + Math.cos((k / 5) * TAU) * 0.058, y + Math.sin((k / 5) * TAU) * 0.058, 0.045);
      pen.disc(base, x, y, 0.034);
    }
  } else if (motif === 3) {
    for (let j = 0; j < 9; j++) for (let i = -4; i < 4; i++) if ((i + j) % 2) pen.flat(j % 4 < 2 ? first : second, i * 0.14, -0.14 - j * 0.14, 0.14, 0.14);
  } else if (motif === 4) {
    for (let j = 0; j < 6; j++) pen.line(j % 2 ? first : second, 0.07, ...Array.from({ length: 13 }, (_, i): Dot => [-0.6 + i * 0.1, -0.04 - j * 0.2 - (i % 2) * 0.1]));
  } else if (motif === 5) {
    for (let j = 7; j >= 0; j--) for (let i = -3; i <= 3; i++) {
      const [x, y] = [(i + (j % 2) / 2) * 0.2, -0.02 - j * 0.15];
      pen.disc((i + j) % 2 ? first : second, x, y, 0.1);
      pen.disc(base, x, y + 0.02, 0.055);
    }
  } else if (motif === 6) {
    for (let j = 0; j < 7; j++) for (let i = -3; i <= 3; i++) {
      const [x, y] = [(i + (j % 2) / 2) * 0.24, -0.08 - j * 0.17];
      pen.poly(j % 2 ? first : second, [[x, y - 0.13], [x + 0.09, y], [x, y + 0.13], [x - 0.09, y]], 0);
    }
  } else {
    // A branch with leaves around the pot
    for (let j = 0; j < 3; j++) {
      const y = -0.16 - j * 0.38;
      pen.line(second, 0.03, ...Array.from({ length: 13 }, (_, i): Dot => [-0.6 + i * 0.1, y + Math.sin(i * 1.1) * 0.05]));
      for (let i = 0; i < 9; i++) pen.disc(i % 3 ? first : second, -0.56 + i * 0.14, y + (i % 2 ? 0.1 : -0.1), 0.042, 0.085, i % 2 ? 0.5 : -0.5);
    }
  }
}

function countenance(pen: Pen, { look, blush }: Room, skin: string, mood: Mood, glance: number) {
  const ink = distinct(skin, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(blush, s * 0.16, 0.05, 0.042, 0.03);
    if (mood === 'nap' || mood === 'laugh') pen.arc(ink, 0.024, s * 0.095, mood === 'nap' ? -0.05 : -0.02, 0.042, mood === 'nap' ? 0.2 : Math.PI + 0.2, mood === 'nap' ? Math.PI - 0.2 : TAU - 0.2);
    else pen.disc(ink, s * 0.095 + glance * 0.016, -0.03, 0.026, 0.034);
    pen.line(ink, 0.02, [s * 0.06, mood === 'stern' ? -0.1 : -0.12], [s * 0.13, mood === 'stern' ? -0.14 : -0.115]);
  }
  if (mood === 'oh') pen.disc(ink, 0, 0.095, 0.026, 0.034);
  else if (mood === 'laugh') pen.form(ink, (c) => {
    c.arc(0, 0.06, 0.062, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'stern') pen.line(ink, 0.024, [-0.05, 0.1], [0.05, 0.095]);
  else pen.arc(ink, 0.024, 0, 0.04, 0.06, 0.35, Math.PI - 0.35);
}

interface Kin {
  shape: ShapeName;
  handle: Handle;
  spout: Spout;
  mood: Mood;
  knob: 0 | 1 | 2;
  lidless?: boolean;
}

/** Stands on y = 0, the body about one unit high, the spout on the right */
function pot(pen: Pen, room: Room, kin: Kin, glaze: Glaze, glance: number, extra?: (p: Pen) => void) {
  const { line, white } = room;
  const { half, top, lid, foot, face } = SHAPES[kin.shape];
  const side = half[Math.floor(half.length / 2)][0];
  const { base, first, second } = glaze;
  const middle = (top + half[half.length - 1][1]) / 2;
  if (kin.spout === 'swan') pen.limb(base, [[side - 0.1, -0.24], [side + 0.16, -0.32], [side + 0.18, -0.6], [side + 0.34, -0.74]], [0.13, 0.1, 0.07, 0.055]);
  if (kin.spout === 'straight') pen.limb(base, [[side - 0.12, middle + 0.2], [side + 0.3, middle - 0.24]], [0.13, 0.055]);
  if (kin.spout === 'beak') pen.poly(base, [[side - 0.12, middle + 0.12], [side + 0.24, middle - 0.24], [side - 0.12, middle - 0.24]]);
  if (kin.spout === 'long') pen.limb(base, [[side - 0.1, -0.22], [side + 0.2, -0.28], [side + 0.2, -0.86], [side + 0.3, -1.2], [side + 0.62, -1.22]], [0.12, 0.09, 0.075, 0.07, 0.05]);
  if (kin.spout !== 'beak') {
    const tip: Dot = kin.spout === 'swan' ? [side + 0.34, -0.74] : kin.spout === 'long' ? [side + 0.62, -1.22] : [side + 0.3, middle - 0.24];
    pen.disc(first, tip[0], tip[1], 0.062, 0.062);
  }
  const grip = [0.05, 0.05, 0.05, 0.05, 0.05];
  if (kin.handle === 'ear') pen.limb(first, [[-side + 0.1, middle - 0.2], [-side - 0.16, middle - 0.26], [-side - 0.28, middle], [-side - 0.14, middle + 0.22], [-side + 0.1, middle + 0.2]], grip);
  if (kin.handle === 'angle') {
    pen.line(line, 0.13, [-side + 0.1, middle - 0.24], [-side - 0.24, middle - 0.24], [-side - 0.12, middle + 0.24], [-side + 0.1, middle + 0.2]);
    pen.line(first, 0.09, [-side + 0.1, middle - 0.24], [-side - 0.24, middle - 0.24], [-side - 0.12, middle + 0.24], [-side + 0.1, middle + 0.2]);
  }
  if (kin.handle === 'curl') pen.limb(first, [[-side + 0.1, middle + 0.2], [-side - 0.2, middle + 0.1], [-side - 0.24, middle - 0.24], [-side - 0.06, middle - 0.4], [-side - 0.02, middle - 0.24]], [0.05, 0.05, 0.05, 0.045, 0.04]);
  if (kin.handle === 'hoop') {
    const r = half[0][0] + 0.12;
    pen.arc(line, 0.115, 0, top + 0.1, r, Math.PI, TAU);
    pen.arc(first, 0.08, 0, top + 0.1, r, Math.PI, TAU);
  }
  pen.box(second, -foot, -0.1, foot * 2, 0.1, 0.03);
  const outline: Dot[] = [...half, ...[...half].reverse().map(([x, y]): Dot => [-x, y])];
  const trace = (c: Ctx) => traceSmooth(c, outline);
  pen.form(base, trace);
  pen.clip(trace, () => {
    porcelain(pen, glaze);
    // The far side in shade, a gleam on the near one
    pen.form(lerpColor(base, line, 0.3), (c) => {
      c.moveTo(side * 0.5, top - 0.1);
      c.quadraticCurveTo(side * 0.98, middle, side * 0.3, 0);
      c.lineTo(0.8, 0);
      c.lineTo(0.8, top - 0.1);
      c.closePath();
    }, 0);
    pen.disc(white, -side + 0.13, middle - 0.16, 0.035, 0.11, 0.2);
  });
  pen.ball(base, 0, face, 0.25, 0.21, 0, 0.018);
  if (!kin.lidless) cover(pen, room, glaze, top, lid, kin.knob);
  pen.at(0, face, 1, (p) => countenance(p, room, base, kin.mood, glance));
  extra?.(pen);
}

function cover(pen: Pen, { white }: Room, { first, second }: Glaze, top: number, wide: number, knob: 0 | 1 | 2) {
  if (knob === 0) pen.ball(second, 0, top - 0.2, 0.065);
  if (knob === 1) pen.poly(second, [[-0.06, top - 0.12], [0, top - 0.3], [0.06, top - 0.12]]);
  if (knob === 2) for (const s of [-1, 1]) pen.ball(second, s * 0.05, top - 0.19, 0.04, 0.07, s * 0.6, 0.012);
  pen.form(first, (c) => {
    c.moveTo(-wide, top + 0.03);
    c.quadraticCurveTo(-wide * 0.8, top - 0.16, 0, top - 0.16);
    c.quadraticCurveTo(wide * 0.8, top - 0.16, wide, top + 0.03);
    c.closePath();
  });
  pen.box(second, -wide - 0.03, top, wide * 2 + 0.06, 0.06, 0.03);
  pen.line(white, 0.022, [-wide * 0.6, top - 0.06], [-wide * 0.2, top - 0.11]);
}

/** The photographer is a milk jug behind a camera on three legs */
function photographer(pen: Pen, room: Room, glaze: Glaze) {
  const { line, white, gold } = room;
  const { base, first, second } = glaze;
  pen.limb(first, [[-0.3, -0.72], [-0.58, -0.7], [-0.56, -0.3], [-0.3, -0.24]], [0.05, 0.05, 0.05, 0.05]);
  const half: Dot[] = [[0.24, -1.06], [0.16, -0.86], [0.32, -0.5], [0.34, -0.2], [0.2, -0.04]];
  const trace = (c: Ctx) => traceSmooth(c, [...half, ...[...half].reverse().map(([x, y]): Dot => [-x, y])]);
  pen.at(-0.12, 0, 1, (p) => {
    p.poly(base, [[0.08, -1.02], [0.38, -1.14], [0.16, -0.84]]);
    p.form(base, trace);
    p.clip(trace, () => porcelain(p, glaze));
    p.ball(second, 0, -1.05, 0.24, 0.06, 0, 0.018);
    p.disc(white, 0, -1.05, 0.18, 0.035);
    p.ball(base, -0.02, -0.5, 0.23, 0.2, 0, 0.018);
    p.at(-0.02, -0.5, 1, (q) => countenance(q, room, base, 'laugh', 1));
  });
  for (const x of [0.26, 0.48, 0.68]) pen.line(line, 0.045, [0.47, -0.5], [x, -0.01]);
  pen.box(lerpColor(line, white, 0.16), 0.26, -0.78, 0.36, 0.28, 0.03);
  pen.poly(first, [[0.62, -0.72], [0.76, -0.8], [0.76, -0.48], [0.62, -0.56]]);
  pen.ball(gold, 0.44, -0.64, 0.075, 0.075, 0, 0.014);
  pen.limb(base, [[0.14, -0.36], [0.24, -0.52], [0.32, -0.56]], [0.05, 0.045, 0.05]);
}

function bouquet(pen: Pen, room: Room, glaze: Glaze, tones: readonly string[], green: string) {
  const heads: Dot[] = [[-0.36, -0.86], [0, -1.12], [0.36, -0.9], [-0.18, -1.02], [0.2, -1.06], [0, -0.82]];
  for (const [x, y] of heads) pen.line(green, 0.04, [0, -0.4], [x, y]);
  for (const s of [-1, 1]) for (const y of [-0.58, -0.7]) pen.ball(green, s * 0.24, y, 0.055, 0.14, s * 1, 0.012);
  heads.forEach(([x, y], i) => {
    for (let k = 0; k < 6; k++) pen.ball(tones[i % tones.length], x + Math.cos((k / 6) * TAU) * 0.085, y + Math.sin((k / 6) * TAU) * 0.085, 0.066, 0.066, 0, 0.01);
    pen.ball(room.gold, x, y, 0.05, 0.05, 0, 0.01);
  });
  const vase: Dot[] = [[-0.16, -0.56], [0.16, -0.56], [0.13, -0.44], [0.3, -0.24], [0.2, -0.02], [-0.2, -0.02], [-0.3, -0.24], [-0.13, -0.44]];
  const trace = (c: Ctx) => traceSmooth(c, vase);
  pen.form(glaze.base, trace);
  pen.clip(trace, () => porcelain(pen, glaze));
}

// scheme-mode: semantic — bg and warm tones for the wall, pale and bright glazes for the pots
export const teapotFamilyTree: PatternGenerator = {
  name: 'teapot-family-tree',
  displayName: 'Teapot Family Tree',
  description:
    'The teapots have a family photo: the great-grandmother has a crack with gold in it, an uncle is a coffee pot and nobody talks about it, twins share one lid, and the spout of a cousin points at everyone.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const potSize = getParam(options, paramDefs, 'potSize');
    const relatives = getParam(options, paramDefs, 'relatives');
    const shelf = getParam(options, paramDefs, 'shelf');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 96);
    const [slideX, slideY, firstKin, firstTone, firstMotif, firstWall] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.76, 0.92];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const by = (level: number) => lerpColor(ink, pale, level);
    const hue = (h: number, level: number, grey: number) => (single ? by(grey) : near(look, h, level));
    const line = lerpColor(ink, hue(340, 0.22, 0.05), 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const gold = hue(44, 0.62, 0.9);
    const room: Room = { look, line, white, gold, blush: hue(8, 0.66, 0.62) };
    const walls = single
      ? [by(0.4), by(0.5), by(0.32)]
      : night
        ? [near(look, 260, 0.28), near(look, 190, 0.28), near(look, 335, 0.28)]
        : [near(look, 192, 0.6), near(look, 350, 0.7), near(look, 160, 0.56)];
    const wood = hue(24, 0.36, 0.2);
    const red = hue(352, 0.4, 0.16);
    const green = hue(140, 0.36, 0.26);
    const cream = hue(40, 0.92, 0.96);
    const glazes: readonly (readonly [string, string, string])[] = [
      [white, hue(216, 0.42, 0.3), hue(205, 0.6, 0.6)],
      [hue(46, 0.7, 0.86), hue(4, 0.5, 0.4), hue(172, 0.38, 0.2)],
      [cream, hue(358, 0.52, 0.45), hue(130, 0.44, 0.3)],
      [hue(176, 0.5, 0.6), cream, hue(200, 0.26, 0.14)],
      [hue(8, 0.62, 0.7), cream, hue(338, 0.32, 0.2)],
      [white, hue(20, 0.6, 0.55), hue(262, 0.4, 0.25)],
      [hue(226, 0.38, 0.28), hue(44, 0.7, 0.86), white],
      [hue(110, 0.68, 0.78), hue(155, 0.34, 0.2), hue(350, 0.56, 0.5)],
      [hue(290, 0.72, 0.8), hue(285, 0.36, 0.25), hue(40, 0.62, 0.95)],
    ];

    const KIN: readonly Kin[] = [
      { shape: 'squat', handle: 'ear', spout: 'swan', mood: 'nap', knob: 0 },
      { shape: 'coffee', handle: 'angle', spout: 'beak', mood: 'stern', knob: 1 },
      { shape: 'round', handle: 'ear', spout: 'straight', mood: 'laugh', knob: 0 },
      { shape: 'square', handle: 'hoop', spout: 'straight', mood: 'smile', knob: 2 },
      { shape: 'pear', handle: 'curl', spout: 'long', mood: 'laugh', knob: 1 },
      { shape: 'cone', handle: 'angle', spout: 'swan', mood: 'oh', knob: 0 },
      { shape: 'round', handle: 'hoop', spout: 'swan', mood: 'smile', knob: 1 },
      { shape: 'gourd', handle: 'curl', spout: 'swan', mood: 'smile', knob: 0 },
      { shape: 'squat', handle: 'hoop', spout: 'beak', mood: 'stern', knob: 2 },
    ];

    const [r0, r1] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = r0; row <= r1; row++) {
      const floor = row * down + offY;
      const wall = lerpColor(walls[wrap(row + Math.floor(firstWall * 3), 3)], bg, 0.22);
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Striped wallpaper, and the hem of a curtain
      pen.flat(wall, -halfX - 0.1, floor - down, halfX * 2 + 0.2, down);
      for (let col = c0; col <= c1; col++) for (const u of [-0.25, 0.25]) pen.flat(lerpColor(wall, night ? pale : white, night ? 0.1 : 0.2), shift + (col + u) * across - 0.09, floor - down, 0.18, down);

      const things = 11;
      const at = (col: number) => wrap(col * 4 + row * 3 + Math.floor(firstKin * things), things);
      const rise = (col: number) => 0.07 + [0, 0.2, 0.09][wrap(col + row, 3)] * shelf;
      // Light spots
      for (let col = c0; col <= c1; col++) if (wrap(col + row, 3) === 1) {
        pen.disc(lerpColor(wall, hue(48, 0.9, 1), night ? 0.3 : 0.5), shift + col * across, floor - 0.5, 0.39);
      }
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * across;
        pen.form(red, (c) => {
          c.moveTo(x - across / 2, floor - down);
          c.quadraticCurveTo(x, floor - down + 0.27, x + across / 2, floor - down);
          c.closePath();
        });
        pen.curve(lerpColor(red, gold, 0.8), 0.022, [[x - across / 2, floor - down + 0.015], [x, floor - down + 0.115], [x + across / 2, floor - down + 0.015]]);
        const tail = x - across / 2;
        pen.poly(lerpColor(red, line, 0.25), [[tail - 0.035, floor - down], [tail + 0.035, floor - down], [tail + 0.055, floor - down + 0.2], [tail - 0.055, floor - down + 0.2]]);
      }
      // Steps with a cloth over the edge
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * across;
        const h = rise(col);
        const cloth = [cream, hue(196, 0.5, 0.6), hue(48, 0.7, 0.85)][wrap(col + row, 3)];
        pen.box(wood, x - across / 2, floor - h, across, h + 0.13, 0.01);
        pen.flat(lerpColor(wood, gold, 0.35), x - across / 2 + 0.01, floor - h + 0.006, across - 0.02, 0.03);
        pen.form(cloth, (c) => {
          c.moveTo(x - 0.3, floor - h);
          c.lineTo(x + 0.3, floor - h);
          for (let i = 0; i < 6; i++) c.arc(x + 0.25 - i * 0.1, floor - h + 0.055, 0.05, 0, Math.PI);
          c.closePath();
        });
        for (let i = 0; i < 6; i++) pen.disc(red, x + 0.25 - i * 0.1, floor - h + 0.055, 0.018);
      }

      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(row, col), 6);
        const thing = at(col);
        const x = shift + col * across;
        const y = floor - rise(col) + 0.012;
        const glazeOf = (k: number): Glaze => {
          const [base, first, second] = glazes[wrap(col * 2 + row * 5 + k + Math.floor(firstTone * glazes.length), glazes.length)];
          return { base, first, second, motif: wrap(col * 3 + row + k * 3 + Math.floor(firstMotif * 8), 8) };
        };
        const glaze = glazeOf(0);
        const glance = own[0] < 0.5 ? -1 : 1;
        const turned = own[1] < 0.5;
        const size = 0.47 * potSize;
        if (own[2] > relatives) {
          pen.at(x, y, size, (p) => bouquet(p, room, glaze, [glaze.first, glaze.base, glaze.second], green), 0, false, 0.026);
          continue;
        }
        if (thing === 9) {
          pen.at(x, y, size * 0.98, (p) => photographer(p, room, glaze), 0, turned, 0.026);
          continue;
        }
        if (thing === 10) {
          // An ancestor in a frame
          pen.box(gold, x - 0.33, y - 0.7, 0.66, 0.66, 0.03);
          pen.box(lerpColor(gold, line, 0.3), x - 0.285, y - 0.655, 0.57, 0.57, 0.02);
          const inside = (c: Ctx) => c.rect(x - 0.26, y - 0.63, 0.52, 0.52);
          pen.form(distinct(glaze.base, [hue(200, 0.36, 0.3), hue(40, 0.8, 0.8)], 80), inside);
          pen.clip(inside, () => pen.at(x, y - 0.1, 0.42, (p) => pot(p, room, KIN[own[3] < 0.5 ? 5 : 7], glaze, glance), 0, turned, 0.028));
          for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.ball(lerpColor(gold, white, 0.4), x + u * 0.305, y - 0.37 + v * 0.305, 0.034, 0.034, 0, 0.01);
          continue;
        }
        const kin = KIN[thing];
        if (thing === 2) {
          // Twins with one lid
          pen.at(x, y, size * 0.8, (p) => {
            for (const s of [-1, 1]) p.at(s * 0.41, 0, 0.9, (q) => pot(q, room, { ...kin, lidless: true, handle: 'none', spout: 'swan', mood: s < 0 ? 'laugh' : 'smile' }, glaze, -s), 0, s < 0);
            cover(p, room, glaze, -0.74, 0.66, 0);
          }, 0, false, 0.03);
          continue;
        }
        pen.at(x, y, size, (p) => pot(p, room, kin, glaze, glance, (q) => {
          if (thing === 0) {
            // The crack is mended with gold, and she wears her glasses
            q.line(line, 0.055, [0.24, -0.62], [0.3, -0.46], [0.24, -0.36], [0.34, -0.22], [0.3, -0.07]);
            q.line(gold, 0.034, [0.24, -0.62], [0.3, -0.46], [0.24, -0.36], [0.34, -0.22], [0.3, -0.07]);
            q.line(gold, 0.026, [0.3, -0.46], [0.42, -0.42]);
            for (const s of [-1, 1]) q.arc(gold, 0.02, s * 0.095, -0.34, 0.07, 0, TAU);
            q.line(gold, 0.02, [-0.03, -0.35], [0.03, -0.35]);
          }
          if (thing === 1) for (const s of [-1, 1]) {
            q.limb(line, [[0, -0.44], [s * 0.08, -0.42], [s * 0.15, -0.47]], [0.03, 0.028, 0.012], 0);
            q.poly(glaze.second, [[0, -0.22], [s * 0.13, -0.29], [s * 0.13, -0.15]]);
          }
        }), 0, turned, 0.026);
        if (thing === 6 || thing === 8) {
          // The baby is a cup
          const baby = glazeOf(3);
          pen.at(x + (turned ? 0.22 : -0.22), y + 0.012, size * 0.62, (p) => {
            p.ball(baby.second, 0, -0.03, 0.5, 0.07, 0, 0.03);
            p.arc(line, 0.14, 0.36, -0.32, 0.13, -Math.PI / 2, Math.PI / 2);
            p.arc(baby.first, 0.08, 0.36, -0.32, 0.13, -Math.PI / 2, Math.PI / 2);
            p.form(baby.base, (c) => {
              c.moveTo(-0.38, -0.6);
              c.lineTo(0.38, -0.6);
              c.bezierCurveTo(0.38, -0.2, 0.24, -0.06, 0, -0.06);
              c.bezierCurveTo(-0.24, -0.06, -0.38, -0.2, -0.38, -0.6);
              c.closePath();
            });
            p.ball(baby.first, 0, -0.6, 0.38, 0.07, 0, 0.03);
            p.at(0, -0.33, 1.15, (q) => countenance(q, room, baby.base, own[4] < 0.5 ? 'oh' : 'laugh', glance));
          }, 0, false, 0.04);
        }
      }
    }
    ctx.restore();
  },
};
