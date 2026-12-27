import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'holeSize', label: 'Hole Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shapeKinds', label: 'Shape Kinds', min: 4, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'escapes', label: 'Escapes', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Pieces ─────────

const OUTLINES = 10;
/** The outline of a wooden piece about the origin, about one unit to each side */
function outline(kind: number): (c: Ctx) => void {
  const path = (points: readonly Dot[]) => (c: Ctx) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  if (kind === 0) return (c) => c.arc(0, 0, 0.95, 0, TAU);
  if (kind === 1) return (c) => c.roundRect(-0.86, -0.86, 1.72, 1.72, 0.12);
  if (kind === 2) return path([[0, -1.05], [1.08, 0.86], [-1.08, 0.86]]);
  if (kind === 3) return path(starPoints(0, 0.06, 1.16, 5, 0.5));
  if (kind === 4) return (c) => {
    c.moveTo(0, 1.02);
    c.bezierCurveTo(-1.7, -0.1, -0.96, -1.35, 0, -0.5);
    c.bezierCurveTo(0.96, -1.35, 1.7, -0.1, 0, 1.02);
  };
  if (kind === 5) return path(Array.from({ length: 6 }, (_, i) => polar(1.02, (i * TAU) / 6)));
  if (kind === 6) return (c) => {
    c.arc(0, 0.5, 1.08, Math.PI, TAU);
    c.closePath();
  };
  if (kind === 7) return (c) => {
    for (let i = 0; i < 4; i++) {
      const [x, y] = polar(0.5, Math.PI / 4 + (i * TAU) / 4);
      c.moveTo(x + 0.54, y);
      c.arc(x, y, 0.54, 0, TAU);
    }
    c.rect(-0.4, -0.4, 0.8, 0.8);
  };
  if (kind === 8) return path([[0, -1.14], [0.84, 0], [0, 1.14], [-0.84, 0]]);
  return (c) => {
    c.moveTo(-0.76, 0.94);
    c.lineTo(-0.76, -0.2);
    c.arc(0, -0.2, 0.76, Math.PI, TAU);
    c.lineTo(0.76, 0.94);
    c.closePath();
  };
}

type Feeling = 'glad' | 'worried' | 'sly' | 'sleepy' | 'shout';
function pieceFace(pen: Pen, color: string, feeling: Feeling, y = 0.02, gap = 0.3) {
  const { look } = pen;
  const dark = distinct(color, [look.ink, look.pale], 100);
  const glow = distinct(dark, [look.pale, look.ink], 100);
  for (const s of [-1, 1]) {
    const x = s * gap;
    if (feeling === 'sleepy') pen.arc(dark, 0.09, x, y - 0.06, 0.13, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(dark, x, y, 0.13, feeling === 'sly' ? 0.09 : 0.18);
      pen.disc(glow, x + (feeling === 'sly' ? 0.06 : 0.04), y - 0.06, 0.05);
      if (feeling === 'worried') pen.line(dark, 0.08, [x - s * 0.14, y - 0.38], [x + s * 0.12, y - 0.29]);
      if (feeling === 'sly') pen.line(dark, 0.08, [x - 0.16, y - 0.2], [x + 0.16, y - 0.2]);
    }
  }
  if (feeling === 'glad' || feeling === 'sleepy') pen.arc(dark, 0.09, 0, y + 0.18, 0.2, 0.12 * Math.PI, 0.88 * Math.PI);
  else if (feeling === 'worried') pen.arc(dark, 0.09, 0, y + 0.5, 0.16, 1.15 * Math.PI, 1.85 * Math.PI);
  else if (feeling === 'sly') pen.curve(dark, 0.09, [[-0.16, y + 0.32], [0.04, y + 0.36], [0.22, y + 0.24]]);
  else pen.disc(dark, 0, y + 0.36, 0.13, 0.17);
}

/** A piece on two legs with its feet at the origin, about three units high. `hands` are places on both sides. */
function walker(pen: Pen, kind: number, color: string, feeling: Feeling, hands: readonly [Dot, Dot], step = 0, squeeze = 1, inFront?: (pen: Pen) => void) {
  const { look } = pen;
  const limb = distinct(pen.look.night ? look.bg : look.pale, [look.ink, look.pale], 100);
  const low = kind === 6 ? 0.46 : 0.8;
  for (const s of [-1, 1]) {
    const foot: Dot = [s * (0.34 + step * 0.4), 0];
    pen.limb(limb, [[s * 0.3 * squeeze, -0.9], [s * (0.36 + step * 0.3), -0.45], [foot[0], -0.1]], [0.08, 0.08, 0.08], 0);
    pen.form(limb, (c) => c.ellipse(foot[0] + (step ? 0.12 : s * 0.12), -0.02, 0.26, 0.14, 0, Math.PI, TAU), 0);
  }
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const [hx, hy] = hands[i];
    pen.limb(limb, [[s * 0.7 * squeeze, -0.75 - low], [mix(s * 0.7, hx, 0.6), mix(-0.75 - low, hy, 0.5) + 0.24], [hx, hy]], [0.075, 0.075, 0.075], 0);
    pen.disc(limb, hx, hy, 0.17);
  }
  pen.at(0, -0.72 - low, 1, (p) => {
    const { ctx } = p;
    ctx.save();
    ctx.scale(squeeze, 1);
    ctx.translate(0.17 / squeeze, 0.1);
    p.form(deep(look, color, 0.4), outline(kind), 0);
    ctx.translate(-0.17 / squeeze, -0.1);
    p.form(color, outline(kind), 0);
    ctx.restore();
    pieceFace(p, color, feeling, kind === 2 ? 0.24 : kind === 6 ? 0 : 0.02, kind === 2 || kind === 3 ? 0.24 : 0.3 * Math.min(1, squeeze * 1.4));
    inFront?.(p);
  });
}

/** Everybody's friend: seen from the side a square, from above a circle */
function cylinder(pen: Pen, color: string) {
  const { look } = pen;
  const limb = distinct(look.night ? look.bg : look.pale, [look.ink, look.pale], 100);
  for (const s of [-1, 1]) {
    pen.limb(limb, [[s * 0.3, -0.7], [s * 0.34, -0.1]], [0.08, 0.08], 0);
    pen.form(limb, (c) => c.ellipse(s * 0.44, -0.02, 0.26, 0.14, 0, Math.PI, TAU), 0);
    pen.limb(limb, [[s * 0.7, -1.4], [s * 1.2, -1.6], [s * 1.36, -2.2]], [0.075, 0.075, 0.075], 0);
    pen.disc(limb, s * 1.36, -2.2, 0.17);
  }
  pen.form(color, (c) => {
    c.moveTo(-0.8, -2.2);
    c.lineTo(-0.8, -0.8);
    c.ellipse(0, -0.8, 0.8, 0.26, 0, Math.PI, 0, true);
    c.lineTo(0.8, -2.2);
    c.closePath();
  }, 0);
  pen.form(deep(look, color, 0.25), (c) => {
    c.moveTo(0.4, -2.2);
    c.lineTo(0.4, -0.58);
    c.quadraticCurveTo(0.8, -0.66, 0.8, -0.8);
    c.lineTo(0.8, -2.2);
    c.closePath();
  }, 0);
  pen.disc(light(look, color, 0.5), 0, -2.2, 0.8, 0.26);
  pen.at(-0.1, -1.4, 1, (p) => pieceFace(p, color, 'glad'));
}

/** A patient hand comes down with a piece between thumb and finger. The piece is at the origin. */
function patientHand(pen: Pen, skin: string, cloth: string, trim: string, piece: () => void) {
  const crease = deep(pen.look, skin, 0.22);
  pen.limb(cloth, [[7.6, -4.4], [2.9, -2.9]], [1.2, 0.92], 0);
  pen.limb(trim, [[2.95, -2.95], [2.6, -2.8]], [0.98, 0.96], 0);
  pen.blob(skin, [[1.2, -3], [2.5, -2.8], [2.9, -1.7], [2.2, -1], [1, -1.3], [0.7, -2.2]], 0);
  for (const [k, end] of [[2, [2.4, 0.3]], [1, [1.9, 0.5]]] as const) pen.limb(k % 2 ? crease : skin, [[2.4 - k * 0.1, -1.6], [2.8 - k * 0.2, -0.6], [end[0], end[1]]], [0.36, 0.34, 0.28], 0);
  pen.limb(skin, [[2, -1.7], [2.1, -0.5], [1.1, 0.1]], [0.4, 0.36, 0.28], 0);
  piece();
  pen.limb(skin, [[1.1, -2.2], [-0.2, -1.8], [-1.05, -0.5], [-0.95, 0]], [0.46, 0.42, 0.36, 0.28], 0);
  pen.disc(light(pen.look, skin, 0.5), -0.94, 0.02, 0.17, 0.2);
}

// scheme-mode: semantic — bg tints the nursery floor, foregrounds for painted wood
export const shapeSorterPrisoners: PatternGenerator = {
  name: 'shape-sorter-prisoners',
  displayName: 'Shape Sorter Prisoners',
  description:
    'Six holes in every toy box, and nobody wants to go through his own. The star claims to be a circle, a square has lost weight, two are stuck, some look out from inside, and the cylinder is everybody\'s friend.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const holeSize = getParam(options, paramDefs, 'holeSize');
    const kinds = Math.round(getParam(options, paramDefs, 'shapeKinds'));
    const escapes = getParam(options, paramDefs, 'escapes');

    const look = lookOf(bg, fgColors);
    const { night, ink, pale } = look;
    const t = tonesOf(look);
    const { white } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 90);
    const [slideX, slideY, firstBox, firstKind, firstStory] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0);
    const [across, down] = [1.98, 1.44];
    const [offX, offY] = [slideX * across, slideY * down];

    const paints = [t.red, t.gold, t.blue, t.green, t.violet, t.orange, t.sky];
    const boxes = [t.blue, t.gold, t.red, t.green, t.sky, t.violet];
    const ground = night ? lerpColor(bg, t.tone(230, 0.4, 0.5), 0.16) : lerpColor(bg, t.tone(40, 0.8, 0.8), 0.24);
    const mat = night ? lerpColor(ground, t.tone(200, 0.5, 0.7), 0.16) : lerpColor(ground, t.tone(8, 0.64, 0.4), 0.26);
    const shade = withAlpha(ink, night ? 0.42 : 0.2);
    const kindOf = (i: number) => wrap(wrap(i, kinds) + Math.floor(firstKind * OUTLINES), OUTLINES);
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    for (let row = firstRow; row * down + offY < halfY + 0.5; row++) {
      const floor = row * down + offY + down * 0.9;
      // A long mat of rings under each row
      pen.flat(mat, -halfX - 0.1, floor - 0.3, halfX * 2 + 0.2, 0.44);
      const loops = Math.ceil(halfX / 0.24) + 1;
      for (let k = -loops; k <= loops; k++) pen.disc(mat, k * 0.24 + wrap(offX, 0.24), floor + 0.14, 0.1);
    }
    for (let row = firstRow; row * down + offY < halfY + 0.5; row++) {
      const floor = row * down + offY + down * 0.9;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const first = Math.floor((-halfX - shift) / across) - 1;
      const last = Math.ceil((halfX - shift) / across) + 1;
      // The hands of the next row come from behind the boxes of this one
      const storyOf = (r: number, c: number) => wrap(c + r * 2 + Math.floor(firstStory * 5), 5);
      const nextShift = offX + wrap(row + 1, 2) * across * 0.5;
      for (let col = first - 1; col <= last; col++) {
        if (storyOf(row + 1, col) !== 2) continue;
        const place = col * 7 + (row + 1) * 4;
        const free = (i: number) => distinct(ground, [paints[wrap(place + i, paints.length)], ...paints, ink], 80);
        pen.at(nextShift + col * across - 0.1, floor + down - 0.98 - 0.37, 0.186, (p) => patientHand(p, distinct(mat, [look.skins[wrap(place, look.skins.length)], ...look.skins], 70), free(1), white, () => {
          const [kind, tint] = [kindOf(place + 5), free(3)];
          p.at(0.14, 0.1, 1, (q) => q.form(deep(look, tint, 0.4), outline(kind), 0));
          p.form(tint, outline(kind), 0);
          pieceFace(p, tint, 'sleepy');
        }));
      }

      for (let col = first; col <= last; col++) {
        const own = rolls(cellAt(row, col), 16);
        const place = col * 7 + row * 4;
        const story = storyOf(row, col);
        const handBelow = storyOf(row + 1, wrap(row, 2) ? col + 1 : col) === 2;
        const x = shift + col * across;
        const color = boxes[wrap(col + row * 2 + Math.floor(firstBox * 6), 6)];
        const pool = paints.filter((paint) => paint !== color);
        const paintOf = (i: number) => distinct(color, [pool[wrap(place + i, pool.length)], ...pool, pale, ink], 95);
        const free = (i: number) => distinct(ground, [paintOf(i), ...pool, ink], 80);
        const [w, h, d] = [1.16, 0.98, 0.17];

        // ── The box, with its lid and its side ─────────
        pen.facet(shade, [x - w / 2 - 0.02, floor + 0.03], [x + w / 2 + d + 0.26, floor + 0.03], [x + w / 2 + d + 0.12, floor - 0.2], [x, floor - 0.2]);
        pen.facet(light(look, color, 0.4), [x - w / 2, floor - h], [x + w / 2, floor - h], [x + w / 2 + d, floor - h - d], [x - w / 2 + d, floor - h - d]);
        pen.facet(deep(look, color, 0.42), [x + w / 2, floor - h], [x + w / 2 + d, floor - h - d], [x + w / 2 + d, floor - d], [x + w / 2, floor]);
        pen.flat(color, x - w / 2, floor - h, w, h);
        pen.flat(deep(look, color, 0.12), x - w / 2, floor - 0.07, w, 0.07);
        const r = 0.146 * holeSize;
        const stuck = Math.floor(own[0] * 6);
        const half = wrap(stuck + 1 + Math.floor(own[1] * 5), 6);
        for (let i = 0; i < 6; i++) {
          const [hx, hy] = [x + ((i % 3) - 1) * 0.37, floor - h + 0.27 + Math.floor(i / 3) * 0.42];
          const kind = kindOf(place + i);
          const inside = deep(look, color, 0.76);
          pen.at(hx, hy, r, (p) => {
            p.form(light(look, color, 0.4), outline(kind), 0.2, light(look, color, 0.4));
            p.form(inside, outline(kind), 0);
            // The thickness of the wood, at the upper left
            p.clip(outline(kind), () => {
              p.form(deep(look, color, 0.5), (c) => {
                c.rect(-2, -2, 4, 4);
                c.save();
                c.translate(0.16, 0.16);
                outline(kind)(c);
                c.restore();
                c.closePath();
              }, 0);
              p.form(inside, (c) => {
                c.save();
                c.translate(0.16, 0.16);
                outline(kind)(c);
                c.restore();
              }, 0);
              const watcher = i !== stuck && i !== half && own[2 + i] < 0.62;
              if (watcher) {
                // Somebody looks out
                const tint = paintOf(i + 1);
                p.disc(tint, 0.1, 0.66, 0.92, 0.94);
                p.at(0.1, 0.3, 1, (q) => pieceFace(q, tint, own[2 + i] < 0.2 ? 'sleepy' : own[2 + i] < 0.42 ? 'worried' : 'sly'));
              }
            });
          });
          if (i === half) {
            // His own hole, and only half of him is through
            const tint = paintOf(i + 2);
            pen.at(hx + 0.03, hy + 0.05, r * 0.93, (p) => {
              p.at(0.3, 0.3, 1, (q) => q.form(shade, outline(kind), 0));
              p.form(deep(look, tint, 0.4), outline(kind), 0);
              p.at(-0.14, -0.12, 1, (q) => {
                q.form(tint, outline(kind), 0);
                pieceFace(q, tint, 'worried', kind === 2 ? 0.24 : 0.02);
              });
            });
          }
        }
        {
          // Too large, too square, and quite stuck
          const [hx, hy] = [x + ((stuck % 3) - 1) * 0.37, floor - h + 0.27 + Math.floor(stuck / 3) * 0.42];
          const kind = kindOf(place + stuck + 2);
          const tint = paintOf(stuck + 3);
          const limb = distinct(color, [ink, pale], 100);
          pen.at(hx, hy, r * 1.12, (p) => {
            p.at(0.34, 0.34, 1, (q) => q.form(shade, outline(kind), 0));
            for (const s of [-1, 1]) {
              p.limb(limb, [[s * 0.6, 0.2], [s * 1.2, 0.5], [s * 1.2, -0.3]], [0.09, 0.09, 0.09], 0);
              p.disc(limb, s * 1.2, -0.34, 0.18);
              p.limb(limb, [[s * 0.3, 0.7], [s * 0.42, 1.2], [s * 0.7, 1.5]], [0.09, 0.09, 0.09], 0);
              p.disc(limb, s * 0.78, 1.5, 0.22, 0.14);
            }
            p.form(deep(look, tint, 0.4), outline(kind), 0);
            p.at(-0.2, -0.16, 1, (q) => {
              q.form(tint, outline(kind), 0);
              pieceFace(q, tint, 'shout', kind === 2 ? 0.24 : 0.02);
            }, own[8] * 0.5 - 0.25);
          }, own[9] * 0.5 - 0.25);
        }

        // ── On the lid ─────────
        const s = 0.155;
        const lid = floor - h - d * 0.4;
        const stands = (px: number, py: number, size: number, draw: (p: Pen) => void, mirror = false) => {
          pen.disc(shade, px + size * 0.3, py, size * 0.95, size * 0.2);
          pen.at(px, py, size, draw, 0, mirror);
        };
        if (story !== 2) {
          if (own[10] <= escapes) stands(x - 0.28, lid, s, (p) => walker(p, kindOf(place + 4), free(0), 'sly', [[-1.15, -1], [1.25, -2.3]], 0.6), own[11] < 0.5);
          if (own[12] <= escapes) stands(x + 0.32, lid - 0.02, s * 0.86, (p) => walker(p, kindOf(place + 6), free(4), 'glad', [[-1.3, -2.4], [1.3, -2.4]]));
        }

        // ── Between the boxes ─────────
        const gx = x + across * 0.5 + 0.08;
        const big = 0.2;
        if (handBelow) continue;
        if (story === 0) {
          // The star claims to be a circle
          const tint = free(2);
          stands(gx, floor - 0.02, big * 1.1, (p) => walker(p, 3, tint, 'sly', [[-0.92, -0.95], [0.92, -0.95]], 0, 1, (q) => {
            const ring = distinct(tint, [white, ink], 100);
            q.arc(ring, 0.15, 0, 0.06, 1.22, 0, TAU);
          }));
        } else if (story === 1) {
          // Thin enough at last, with a belt and the old size beside him
          const tint = free(5);
          stands(gx + 0.1, floor - 0.02, big * 1.1, (p) => walker(p, 1, tint, 'glad', [[-1, -2.5], [1, -1.2]], 0, 0.42, (q) => {
            q.flat(distinct(tint, [white, ink], 90), -0.4, 0.5, 0.8, 0.2);
            q.flat(ink, -0.12, 0.47, 0.24, 0.26);
          }));
          pen.stroke(withAlpha(distinct(ground, [ink, white], 90), 0.6), 0.014, (c) => {
            for (let i = 0; i < 14; i++) {
              const at = (k: number): Dot => {
                const u = (k / 14) * 4;
                const f = (u % 1) * 2 - 1;
                const side = Math.floor(u) % 4;
                return side === 0 ? [f, -1] : side === 1 ? [1, f] : side === 2 ? [-f, 1] : [-1, -f];
              };
              const [a, b] = [at(i + 0.1), at(i + 0.55)];
              c.moveTo(gx + 0.1 + a[0] * 0.21, floor - 0.36 + a[1] * 0.21);
              c.lineTo(gx + 0.1 + b[0] * 0.21, floor - 0.36 + b[1] * 0.21);
            }
          });
        } else if (story === 3) {
          stands(gx, floor - 0.02, big * 1.05, (p) => cylinder(p, free(1)));
          if (own[13] <= escapes) stands(gx - 0.2, floor + 0.12, big * 0.62, (p) => walker(p, kindOf(place + 1), free(3), 'glad', [[-1.2, -2.2], [1.25, -1.7]]));
        } else {
          if (own[13] <= escapes) stands(gx - 0.12, floor - 0.06, big, (p) => walker(p, kindOf(place + 8), free(3), story === 2 ? 'shout' : 'worried', [[-1.2, -0.9], [1.2, -2]], 0.7), own[14] < 0.5);
          if (own[15] <= escapes) stands(gx + 0.2, floor + 0.12, big * 0.72, (p) => walker(p, kindOf(place + 3), free(6), 'sly', [[-1.2, -1.2], [1.2, -0.9]], 0.6), own[14] < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
