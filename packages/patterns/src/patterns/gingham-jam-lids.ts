import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jarSize', label: 'Jar Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checks', label: 'Checks (fine to bold)', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pantry', label: 'Pantry Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

const wrap = (value: number, count: number) => ((value % count) + count) % count;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const clamp = (value: number, from = 0, to = 1) => Math.max(from, Math.min(to, value));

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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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

type Paint = string | CanvasGradient;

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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    const trace = (more: number) => {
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
    if (rim > 0) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = color;
    trace(0);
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

type Hat = 'none' | 'cap' | 'bobble' | 'brim' | 'band' | 'helmet' | 'scarf' | 'turban' | 'straw' | 'chef' | 'topper' | 'beret' | 'crown' | 'hood' | 'tarboosh';

type Mood = 'smile' | 'blow' | 'sleep' | 'wow' | 'sing' | 'grim';

interface Outfit {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  hat: string;
  trim: string;
  /** Hair, 0 to 6 */
  style: number;
  cap: Hat;
  dress: 'trousers' | 'skirt' | 'robe';
  /** Stripes on the shirt */
  striped: boolean;
}

/** A head of radius one, looking to the right */
function drawHead(pen: Pen, { skin, hair, hat, trim, style, cap }: Outfit, mood: Mood) {
  const { look } = pen;
  const feature = lerpColor(skin, look.ink, 0.88);
  const hidden = cap === 'scarf' || cap === 'hood' || cap === 'turban';
  if (!hidden) {
    if (style === 1 || style === 6) pen.blob(hair, style === 1 ? [[-0.2, -1.1], [-1.05, -0.7], [-1.35, 0.2], [-1.25, 1.3], [-0.6, 1.4], [0, 0.8]] : [[-0.2, -1.1], [-1.05, -0.7], [-1.22, 0.2], [-1.05, 0.85], [-0.4, 0.92], [0, 0.6]]);
    if (style === 2) pen.ball(hair, -0.78, cap === 'none' ? -0.95 : 0.1, 0.46);
    if (style === 4) pen.limb(hair, [[-0.8, -0.4], [-1.5, -0.1], [-1.5, 0.7]], [0.32, 0.34, 0.12]);
  }
  pen.ball(skin, 0, 0, 0.98, 1);
  if (!hidden) {
    if (style === 5) {
      // A beard and little hair
      pen.form(hair, (c) => {
        c.moveTo(-0.62, 0.0);
        c.bezierCurveTo(-0.8, 0.9, -0.1, 1.42, 0.5, 1.24);
        c.bezierCurveTo(0.95, 1.1, 1.05, 0.7, 0.9, 0.36);
        c.quadraticCurveTo(0.4, 0.2, -0.05, 0.42);
        c.quadraticCurveTo(-0.3, 0.3, -0.62, 0.0);
      });
      pen.form(hair, (c) => {
        c.moveTo(-0.5, 0.15);
        c.quadraticCurveTo(-1.15, 0.2, -0.98, -0.42);
        c.quadraticCurveTo(-0.7, -0.6, -0.5, -0.3);
        c.closePath();
      });
    } else {
      pen.form(hair, (c) => {
        c.moveTo(0.86, -0.5);
        c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
        c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
        c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
        c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
        c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
        c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
      });
      if (style === 3 && cap === 'none') for (const [x, y] of [[-0.85, -0.3], [-0.6, -0.85], [-0.1, -1.1], [0.42, -0.95]] as const) pen.ball(hair, x, y, 0.34, 0.34, 0, 0);
    }
  }
  if (!hidden) pen.disc(lerpColor(skin, hair, 0.14), -0.3, 0.2, 0.17, 0.22);
  // Two eyes and a mouth
  if (mood === 'sleep') for (const x of [0.2, 0.7]) pen.arc(feature, 0.1, x, -0.06, 0.14, 0.2, Math.PI - 0.2);
  else {
    const wide = mood === 'wow' ? 1.25 : 1;
    pen.disc(feature, 0.28, -0.04, 0.09 * wide, 0.125 * wide);
    pen.disc(feature, 0.72, -0.04, 0.08 * wide, 0.125 * wide);
  }
  if (mood === 'grim' || mood === 'blow') pen.line(feature, 0.08, [0.12, -0.34], [0.38, -0.26]);
  pen.disc(lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.34), mood === 'blow' ? 0.5 : 0.12, 0.34, mood === 'blow' ? 0.34 : 0.17, mood === 'blow' ? 0.3 : 0.13);
  if (style !== 5 || hidden) {
    if (mood === 'smile') pen.stroke(feature, 0.1, (c) => {
      c.moveTo(0.3, 0.46);
      c.quadraticCurveTo(0.55, 0.66, 0.76, 0.42);
    });
    else if (mood === 'grim') pen.line(feature, 0.1, [0.36, 0.52], [0.74, 0.48]);
    else if (mood === 'sleep') pen.disc(feature, 0.56, 0.48, 0.07, 0.06);
    else pen.disc(feature, 0.58, 0.5, mood === 'sing' ? 0.17 : 0.1, mood === 'sing' ? 0.2 : 0.12);
  }
  drawHat(pen, cap, hat, trim);
}

function drawHat(pen: Pen, cap: Hat, hat: string, trim: string) {
  const { look } = pen;
  const dome = (c: Ctx) => {
    c.moveTo(-1.08, -0.42);
    c.quadraticCurveTo(-1.02, -1.42, 0.02, -1.42);
    c.quadraticCurveTo(0.95, -1.38, 1.02, -0.52);
    c.closePath();
  };
  if (cap === 'cap' || cap === 'bobble') pen.form(hat, dome);
  if (cap === 'cap') pen.form(deep(look, hat, 0.2), (c) => {
    c.moveTo(0.3, -0.58);
    c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
    c.quadraticCurveTo(1.0, -0.4, 0.3, -0.4);
    c.closePath();
  });
  if (cap === 'bobble') {
    pen.ball(light(look, hat, 0.4), -0.05, -1.5, 0.24);
    pen.box(light(look, hat, 0.3), -1.14, -0.66, 2.22, 0.3, 0.14);
  }
  if (cap === 'helmet') {
    pen.form(hat, dome);
    pen.box(hat, -1.2, -0.64, 2.7, 0.22, 0.1);
    pen.form(light(look, hat, 0.4), (c) => {
      c.moveTo(-0.2, -0.66);
      c.quadraticCurveTo(-0.3, -1.6, 0.0, -1.52);
      c.quadraticCurveTo(0.32, -1.6, 0.2, -0.66);
      c.closePath();
    }, 0);
  }
  if (cap === 'brim' || cap === 'topper') {
    const high = cap === 'topper' ? 1.0 : 0.6;
    pen.box(hat, -0.72, -0.62 - high, 1.44, high, [0.3, 0.3, 0, 0]);
    pen.flat(trim, -0.72, -0.86, 1.44, 0.2);
    pen.box(hat, -1.35, -0.72, 2.7, 0.2, 0.1);
  }
  if (cap === 'straw') {
    pen.form(hat, (c) => {
      c.moveTo(-0.7, -0.6);
      c.quadraticCurveTo(-0.6, -1.4, 0, -1.4);
      c.quadraticCurveTo(0.6, -1.4, 0.7, -0.6);
      c.closePath();
    });
    pen.ball(hat, 0, -0.58, 1.6, 0.26);
    pen.curve(trim, 0.14, [[-0.68, -0.78], [0, -0.68], [0.68, -0.78]]);
  }
  if (cap === 'band') pen.stroke(hat, 0.22, (c) => c.arc(0, 0, 1.02, Math.PI * 1.02, Math.PI * 1.86));
  if (cap === 'chef') {
    for (const [x, y] of [[-0.5, -1.35], [0.45, -1.35], [0, -1.6]] as const) pen.ball(look.pale, x, y, 0.5);
    pen.box(look.pale, -0.8, -1.2, 1.6, 0.72, 0.08);
  }
  if (cap === 'beret') {
    pen.ball(hat, -0.12, -0.9, 1.14, 0.44, -0.16);
    pen.line(hat, 0.14, [-0.1, -1.3], [-0.05, -1.5]);
  }
  if (cap === 'crown') pen.poly(hat, [[-0.85, -0.5], [-1, -1.5], [-0.45, -1.05], [0, -1.65], [0.45, -1.05], [1, -1.5], [0.85, -0.55]]);
  if (cap === 'tarboosh') {
    pen.poly(hat, [[-0.8, -0.5], [-0.6, -1.5], [0.6, -1.5], [0.82, -0.56]]);
    pen.curve(trim, 0.1, [[0, -1.5], [-0.6, -1.4], [-0.8, -0.8]]);
  }
  if (cap === 'scarf' || cap === 'hood') {
    pen.form(hat, (c) => {
      c.moveTo(0.82, -0.62);
      c.quadraticCurveTo(0.6, -1.3, -0.1, -1.24);
      c.bezierCurveTo(-1.3, -1.2, -1.5, 0.2, -1.1, 1.2);
      c.quadraticCurveTo(-0.3, 1.5, 0.3, 1.06);
      c.bezierCurveTo(-0.1, 0.9, -0.3, 0.4, -0.16, -0.2);
      c.quadraticCurveTo(0.1, -0.6, 0.82, -0.62);
    });
    if (cap === 'scarf') pen.curve(trim, 0.12, [[0.6, -0.8], [0, -0.78], [-0.44, -0.2], [-0.4, 0.6]]);
  }
  if (cap === 'turban') {
    pen.blob(hat, [[-1.2, -0.5], [-1.1, -1.2], [-0.2, -1.62], [0.8, -1.35], [1.14, -0.72], [0.9, -0.44], [0, -0.6]]);
    for (const [x, y] of [[-0.3, -1.5], [-0.8, -1.2]] as const) pen.curve(trim, 0.09, [[x, y], [x + 0.7, y + 0.4], [x + 1.6, y + 0.62]]);
    pen.disc(trim, 0.62, -1.02, 0.16);
  }
}

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

// ── Colours for things ─────────

interface Paints {
  wood: string;
  metal: string;
  leaf: string;
  moss: string;
  red: string;
  gold: string;
  blue: string;
  pink: string;
  plum: string;
  paper: string;
  dark: string;
  stone: string;
  /** Lamp light */
  glow: string;
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, night } = look;
  return {
    wood: lerpColor(near(look, 28, 0.42), ink, 0.12),
    metal: lerpColor(ink, pale, 0.52),
    leaf: near(look, 140, single ? 0.46 : 0.45),
    moss: near(look, 90, single ? 0.62 : 0.6),
    red: near(look, 6, single ? 0.34 : 0.46),
    gold: near(look, 42, single ? 0.78 : 0.7),
    blue: near(look, 212, single ? 0.52 : 0.4),
    pink: near(look, 350, single ? 0.72 : 0.66),
    plum: near(look, 300, single ? 0.28 : 0.34),
    paper: lerpColor(pale, ink, 0.03),
    dark: lerpColor(ink, pale, night ? 0.1 : 0.07),
    stone: lerpColor(ink, pale, 0.74),
    glow: lerpColor(near(look, 46, 0.88), pale, 0.3),
  };
}

/** A line with a dark rim: pipes, rods and cables */
function tube(pen: Pen, color: string, width: number, points: readonly Dot[], smooth = false) {
  const { look, pixel, rim } = pen;
  const wide = Math.max(width, 1.1 / pixel);
  const draw = (tone: string, w: number) => (smooth ? pen.curve(tone, w, points) : pen.line(tone, w, ...points));
  draw(deep(look, color, 0.72), wide + Math.max(rim, 1.2 / pixel));
  draw(color, wide);
}

// ── Checked cloth over a lid ─────────

interface Cloth {
  strong: string;
  second: string;
  paper: string;
  half: string;
  dark: string;
}

const CHECKS = 13;

const arch = (u: number) => Math.cos((u * Math.PI) / 2);

/** A place on the cloth: `u` runs from side to side (-1 to 1), `v` from the top (0) over the string (0.42) to the hem (1) */
function onCloth(u: number, v: number, pleat: number): Dot {
  const side = Math.sin((u * Math.PI) / 2);
  if (v < 0.42) {
    const t = v / 0.42;
    return [side * mix(0.4, 0.405, t), mix(-1.13 - 0.13 * arch(u), -1.03 + 0.045 * arch(u), t)];
  }
  const t = (v - 0.42) / 0.58;
  const wave = Math.sin(u * 8.5 + pleat);
  return [side * mix(0.405, 0.59 + wave * 0.02, t ** 0.8), mix(-1.03 + 0.045 * arch(u), -0.75 + 0.075 * arch(u) + wave * 0.035, t)];
}

/** A tent instead: the cloth hangs from a pole */
function onTent(u: number, v: number, pleat: number): Dot {
  const wave = Math.sin(u * 8.5 + pleat);
  return [u * mix(0.03, 0.66, v ** 0.9), mix(-1.72, -0.98 + 0.05 * arch(u) + wave * 0.03, v)];
}

type Mapping = (u: number, v: number, pleat: number) => Dot;

function drawCloth(pen: Pen, cloth: Cloth, kind: number, bold: number, pleat: number, place: Mapping) {
  const { look, ctx } = pen;
  const { strong, second, paper, half, dark } = cloth;
  const across = Math.max(6, 2 * Math.round(5 / bold / (pen.pixel < 60 ? 1.4 : 1)));
  const rows = Math.max(4, Math.round(across * 0.7));
  const edge: Dot[] = [];
  for (let i = 0; i <= 12; i++) edge.push(place(-1 + i / 6, 0, pleat));
  for (let i = 1; i <= 5; i++) edge.push(place(1, i / 5, pleat));
  for (let i = 1; i <= 24; i++) edge.push(place(1 - i / 12, 1, pleat));
  for (let i = 1; i < 5; i++) edge.push(place(-1, 1 - i / 5, pleat));
  const outline = (c: Ctx) => {
    for (const point of edge) c.lineTo(...point);
    c.closePath();
  };
  const base = kind === 4 ? strong : kind === 9 ? light(look, second, 0.45) : paper;
  pen.form(base, outline, 0.045);
  pen.clip(outline, () => {
    const at = (i: number, j: number) => place((i / across) * 2 - 1, j / rows, pleat);
    const paint = (color: string, cells: readonly (readonly Dot[])[]) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const cell of cells) {
        cell.forEach(([i, j], n) => (n ? ctx.lineTo(...at(i, j)) : ctx.moveTo(...at(i, j))));
        ctx.closePath();
      }
      ctx.fill();
    };
    const every = (test: (i: number, j: number) => boolean, shape: (i: number, j: number) => Dot[] = (i, j) => [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]]) => {
      const cells: Dot[][] = [];
      for (let j = 0; j < rows; j++) for (let i = 0; i < across; i++) if (test(i, j)) cells.push(shape(i, j));
      return cells;
    };
    const lines = (color: string, w: number, columns: number, first: number, along: 'both' | 'down' | 'across' = 'both') => {
      pen.stroke(color, w, (c) => {
        if (along !== 'across') for (let i = first; i <= across; i += columns) for (let n = 0; n <= 8; n++) (n ? c.lineTo : c.moveTo).call(c, ...at(i, (n / 8) * rows));
        if (along !== 'down') for (let j = first; j <= rows; j += columns) for (let n = 0; n <= 16; n++) (n ? c.lineTo : c.moveTo).call(c, ...at((n / 16) * across, j));
      });
    };
    const odd = (n: number) => n % 2 === 1;
    if (kind === 0 || kind === 3) { // Gingham, and a tartan on top of it
      paint(half, every((i, j) => odd(i) !== odd(j)));
      paint(strong, every((i, j) => odd(i) && odd(j)));
      if (kind === 3) lines(second, 0.026, 2, 0.5);
    } else if (kind === 1) paint(strong, every((i, j) => odd(i + j)));
    else if (kind === 2) lines(strong, 0.05, 2, 1);
    else if (kind === 4) { // Two dark tones
      paint(deep(look, strong, 0.42), every((i, j) => odd(i) !== odd(j)));
      paint(dark, every((i, j) => odd(i) && odd(j)));
    } else if (kind === 5) { // Diamonds
      paint(strong, every((i, j) => i % 2 === 0 && j % 2 === 0 && (i + j) % 4 === 0, (i, j) => [[i + 1, j - 1], [i + 2, j + 1], [i + 1, j + 3], [i, j + 1]]));
      paint(second, every((i, j) => i % 2 === 0 && j % 2 === 0 && (i + j) % 4 === 2, (i, j) => [[i + 1, j - 1], [i + 2, j + 1], [i + 1, j + 3], [i, j + 1]]));
      pen.stroke(dark, 0.014, (c) => {
        for (let i = -rows; i < across + rows; i += 2) for (const way of [1, -1]) {
          c.moveTo(...at(i, way > 0 ? 0 : rows));
          for (let n = 1; n <= 6; n++) c.lineTo(...at(i + (n / 6) * rows * 0.5, way > 0 ? (n / 6) * rows : rows - (n / 6) * rows));
        }
      });
    } else if (kind === 6) { // Hound's teeth
      paint(strong, every((i, j) => odd(i) && odd(j), (i, j) => [[i, j], [i + 0.5, j - 0.5], [i + 0.5, j], [i + 1, j], [i + 1.5, j - 0.5], [i + 1.5, j], [i + 1, j + 0.5], [i + 1, j + 1], [i + 0.5, j + 1.5], [i + 0.5, j + 1], [i, j + 1], [i - 0.5, j + 1.5], [i - 0.5, j + 1], [i, j + 0.5]]));
    } else if (kind === 7) { // Chequers with a dot
      paint(strong, every((i, j) => odd(i + j)));
      for (let j = 0; j < rows; j++) for (let i = 0; i < across; i++) {
        const [x, y] = at(i + 0.5, j + 0.5);
        pen.disc(odd(i + j) ? paper : second, x, y, 0.022, 0.018);
      }
    } else if (kind === 8) { // Wide bands with a thin line beside them
      paint(half, every((i, j) => (i % 4 < 2) !== (j % 4 < 2)));
      paint(strong, every((i, j) => i % 4 < 2 && j % 4 < 2));
      lines(second, 0.02, 4, 3);
    } else if (kind === 9) { // One colour down, another across
      paint(light(look, strong, 0.4), every((i, j) => odd(i) && !odd(j)));
      paint(second, every((i, j) => !odd(i) && odd(j)));
      paint(strong, every((i, j) => odd(i) && odd(j)));
    } else if (kind === 10) { // Squares cut in two
      paint(strong, every((i, j) => i + j >= 0, (i, j) => (odd(i + j) ? [[i, j], [i + 1, j], [i, j + 1]] : [[i, j], [i + 1, j], [i + 1, j + 1]])));
      paint(second, every((i, j) => odd(i) && odd(j), (i, j) => [[i, j], [i + 1, j], [i + 1, j + 1]]));
    } else if (kind === 11) { // Two thin lines by turns
      lines(strong, 0.034, 2, 0.5);
      lines(second, 0.034, 2, 1.5);
    } else { // Crosses
      paint(strong, every((i, j) => (i + j * 3) % 5 === 0, (i, j) => [[i + 0.33, j - 0.34], [i + 0.67, j - 0.34], [i + 0.67, j + 0.33], [i + 1.34, j + 0.33], [i + 1.34, j + 0.67], [i + 0.67, j + 0.67], [i + 0.67, j + 1.34], [i + 0.33, j + 1.34], [i + 0.33, j + 0.67], [i - 0.34, j + 0.67], [i - 0.34, j + 0.33], [i + 0.33, j + 0.33]]));
      lines(half, 0.02, 1, 0);
    }
    // Folds below the string, and the side away from the lamp
    const shade = withAlpha(dark, 0.2);
    for (const u of [-0.74, -0.38, -0.02, 0.36, 0.72]) pen.facet(shade, place(u, 0.46, pleat), place(u + 0.09, 1, pleat), place(u - 0.07, 1.04, pleat));
    pen.facet(withAlpha(dark, 0.14), place(0.62, 0, pleat), place(1, 0, pleat), [0.8, -1], place(1, 1.1, pleat), place(0.62, 1.1, pleat), place(0.62, 0.42, pleat));
    pen.curve(withAlpha(look.pale, 0.5), 0.03, [place(-0.62, 0.1, pleat), place(-0.3, 0.06, pleat), place(0, 0.05, pleat)]);
  });
}

function drawString(pen: Pen, color: string, side: number) {
  const band = [-1, -0.5, 0, 0.5, 1].map((u): Dot => [Math.sin((u * Math.PI) / 2) * 0.41, -1.03 + 0.045 * arch(u)]);
  tube(pen, color, 0.032, band, true);
  const [x, y] = [side * 0.16, -0.992];
  for (const way of [-1, 1]) {
    pen.stroke(deep(pen.look, color, 0.72), 0.055, (c) => c.ellipse(x + way * 0.075, y - 0.02, 0.07, 0.04, way * -0.4, 0, TAU));
    pen.stroke(color, 0.028, (c) => c.ellipse(x + way * 0.075, y - 0.02, 0.07, 0.04, way * -0.4, 0, TAU));
    tube(pen, color, 0.024, [[x, y], [x + way * 0.05, y + 0.08], [x + way * 0.07, y + 0.17]], true);
  }
  pen.disc(color, x, y, 0.03);
}

// ── Jars, one unit wide, standing on y = 0 ─────────

/** Right half of the outline from the bottom to the neck */
const GLASSES: readonly (readonly Dot[])[] = [
  [[0.36, 0], [0.43, -0.05], [0.46, -0.3], [0.46, -0.66], [0.42, -0.84], [0.36, -0.93], [0.36, -1.02]],
  [[0.4, 0], [0.45, -0.03], [0.45, -0.4], [0.45, -0.82], [0.4, -0.92], [0.37, -0.96], [0.37, -1.02]],
  [[0.3, 0], [0.42, -0.1], [0.49, -0.36], [0.48, -0.6], [0.4, -0.82], [0.36, -0.92], [0.36, -1.02]],
  [[0.42, 0], [0.47, -0.06], [0.44, -0.34], [0.41, -0.6], [0.42, -0.82], [0.38, -0.92], [0.37, -1.02]],
];

const glassOf = (kind: number) => {
  const side = GLASSES[kind];
  return (c: Ctx) => traceSmooth(c, [...side, ...[...side].reverse().map(([x, y]): Dot => [-x, y])]);
};

/** Rows of fruit from the bottom up */
function heap(pen: Pen, r: number, level: number, draw: (pen: Pen, k: number) => void) {
  let k = 0;
  for (let j = 0; r * 0.86 + j * r * 1.62 < level + r * 0.6; j++) for (let i = -3; i <= 3; i++) {
    const x = (i + (j % 2 ? 0.5 : 0)) * r * 1.92;
    if (Math.abs(x) > 0.46 + r * 0.4) continue;
    pen.at(x, -r * 0.86 - j * r * 1.62, r, (one) => draw(one, k), Math.sin(k * 2.4) * 0.5);
    k++;
  }
}

interface Kitchen {
  p: Paints;
  look: Look;
  rand: Rand;
}

interface Preserve {
  syrup: (p: Paints, look: Look) => string;
  draw: (pen: Pen, p: Paints) => void;
  /** A drawing for the label */
  sign: (pen: Pen, p: Paints) => void;
  level?: number;
}

const shine = (pen: Pen, color: string) => pen.disc(color, -0.36, -0.4, 0.2, 0.13, -0.7);

const berry = (color: (p: Paints) => string) => (pen: Pen, p: Paints) => {
  pen.ball(color(p), 0, 0, 0.62);
  pen.curve(p.leaf, 0.12, [[0, -0.56], [0.12, -0.86], [0.4, -1.02]]);
  shine(pen, pen.look.pale);
};

const leafy = (pen: Pen, p: Paints) => {
  for (const a of [-2.3, -1.57, -0.85]) pen.limb(p.leaf, [[0, -0.42], [Math.cos(a) * 0.5, -0.42 + Math.sin(a) * 0.42]], [0.16, 0.05]);
};

const PRESERVES: readonly Preserve[] = [
  { // Cherries
    syrup: (p, look) => light(look, p.red, 0.42),
    draw: (pen, p) => heap(pen, 0.155, 0.78, (one, k) => {
      one.ball(k % 4 === 2 ? deep(pen.look, p.red, 0.3) : p.red, 0, 0, 1);
      one.curve(p.leaf, 0.13, [[0.1, -0.8], [0.3, -1.2], [0.7, -1.5]]);
      shine(one, pen.look.pale);
    }),
    sign: berry((p) => p.red),
  },
  { // Plums
    syrup: (p, look) => light(look, p.plum, 0.5),
    draw: (pen, p) => heap(pen, 0.21, 0.78, (one, k) => {
      one.ball(k % 3 === 1 ? lerpColor(p.plum, p.blue, 0.4) : p.plum, 0, 0, 0.92, 1.04);
      one.curve(deep(pen.look, p.plum, 0.5), 0.09, [[0.12, -0.98], [-0.14, -0.2], [0.06, 0.9]]);
      shine(one, light(pen.look, p.plum, 0.7));
    }),
    sign: berry((p) => p.plum),
  },
  { // The one that glows
    syrup: (p, look) => lerpColor(p.gold, look.pale, 0.35),
    draw: (pen, p) => {
      for (const [r, by] of [[0.5, 0.4], [0.36, 0.7], [0.22, 1]] as const) pen.disc(lerpColor(p.gold, pen.look.pale, by), 0, -0.46, r);
      for (let i = 0; i < 12; i++) {
        const [c, s] = [Math.cos((i / 12) * TAU), Math.sin((i / 12) * TAU)];
        pen.line(p.gold, 0.03, [c * 0.27, -0.46 + s * 0.27], [c * (i % 2 ? 0.34 : 0.42), -0.46 + s * (i % 2 ? 0.34 : 0.42)]);
      }
      for (const side of [-1, 1]) pen.disc(p.dark, side * 0.07, -0.48, 0.022, 0.03);
      pen.arc(p.dark, 0.022, 0, -0.45, 0.07, 0.3, Math.PI - 0.3);
    },
    sign: (pen, p) => pen.poly(p.gold, Array.from({ length: 16 }, (_, i): Dot => [Math.cos((i / 16) * TAU) * (i % 2 ? 0.44 : 0.8), Math.sin((i / 16) * TAU) * (i % 2 ? 0.44 : 0.8)])),
  },
  { // A small sea
    syrup: (p, look) => light(look, p.blue, 0.72),
    level: 0.95,
    draw: (pen, p) => {
      const { look } = pen;
      pen.disc(p.gold, 0.2, -0.76, 0.09);
      pen.at(-0.04, -0.53, 1, (boat) => {
        boat.poly(look.pale, [[0.01, -0.06], [0.01, -0.34], [0.2, -0.08]], 0.016);
        boat.poly(p.red, [[-0.02, -0.06], [-0.02, -0.28], [-0.14, -0.08]], 0.016);
        boat.poly(p.wood, [[-0.2, -0.05], [0.22, -0.05], [0.14, 0.06], [-0.13, 0.06]], 0.016);
      }, -0.1);
      for (const [j, color] of [light(look, p.blue, 0.4), light(look, p.blue, 0.14), deep(look, p.blue, 0.12)].entries()) pen.form(color, (c) => {
        const y = -0.5 + j * 0.13;
        c.moveTo(-0.6, 0.1);
        c.lineTo(-0.6, y);
        for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.5 + i * 0.2 + (j % 2) * 0.06, y - 0.1, -0.4 + i * 0.2 + (j % 2) * 0.06, y);
        c.lineTo(0.7, 0.1);
        c.closePath();
      }, 0.014);
      pen.at(0.14, -0.13, 0.1, (fish) => {
        fish.facet(p.gold, [-0.5, 0], [-1.2, -0.5], [-1.2, 0.5]);
        fish.disc(p.gold, 0, 0, 0.9, 0.5);
        fish.disc(p.dark, 0.44, -0.08, 0.1);
      });
    },
    sign: (pen, p) => {
      for (const y of [-0.3, 0.1, 0.5]) pen.curve(p.blue, 0.16, [[-0.8, y], [-0.4, y - 0.24], [0, y], [0.4, y - 0.24], [0.8, y]]);
    },
  },
  { // Apricot halves
    syrup: (p, look) => light(look, p.gold, 0.45),
    draw: (pen, p) => heap(pen, 0.2, 0.78, (one, k) => {
      const fruit = lerpColor(p.gold, p.red, 0.26);
      one.ball(fruit, 0, 0, 1);
      if (k % 3 === 0) shine(one, pen.look.pale);
      else {
        one.disc(light(pen.look, fruit, 0.42), 0, 0, 0.76);
        one.ball(p.wood, 0, 0, 0.32, 0.4, 0.4, 0.1);
      }
    }),
    sign: berry((p) => lerpColor(p.gold, p.red, 0.26)),
  },
  { // Strawberries
    syrup: (p, look) => light(look, p.pink, 0.5),
    draw: (pen, p) => heap(pen, 0.2, 0.78, (one) => {
      one.blob(p.red, [[0, 1], [-0.72, 0.1], [-0.7, -0.6], [0, -0.78], [0.7, -0.6], [0.72, 0.1]]);
      for (const [x, y] of [[-0.36, -0.2], [0.02, 0], [0.4, -0.2], [-0.2, 0.36], [0.22, 0.4]]) one.disc(light(pen.look, p.gold, 0.4), x, y, 0.07, 0.1);
      one.poly(p.leaf, [[0, -0.5], [-0.6, -0.5], [-0.34, -0.86], [0, -1.1], [0.34, -0.86], [0.6, -0.5]]);
    }),
    sign: (pen, p) => {
      pen.blob(p.red, [[0, 0.8], [-0.56, 0.1], [-0.5, -0.4], [0, -0.5], [0.5, -0.4], [0.56, 0.1]]);
      leafy(pen, p);
    },
  },
  { // Slices of lemon and orange
    syrup: (p, look) => light(look, p.gold, 0.7),
    draw: (pen, p) => heap(pen, 0.215, 0.78, (one, k) => {
      const rind = k % 2 ? p.gold : lerpColor(p.gold, p.red, 0.4);
      one.ball(rind, 0, 0, 1);
      one.disc(pen.look.pale, 0, 0, 0.82);
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU;
        one.facet(light(pen.look, rind, 0.2), [Math.cos(a) * 0.12, Math.sin(a) * 0.12], [Math.cos(a - 0.36) * 0.7, Math.sin(a - 0.36) * 0.7], [Math.cos(a) * 0.74, Math.sin(a) * 0.74], [Math.cos(a + 0.36) * 0.7, Math.sin(a + 0.36) * 0.7]);
      }
    }),
    sign: (pen, p) => {
      pen.ball(p.gold, 0, 0, 0.74, 0.54, -0.5);
      shine(pen, pen.look.pale);
    },
  },
  { // Nothing left but the spoon
    syrup: (_, look) => look.pale,
    level: 0,
    draw: (pen, p) => {
      pen.blob(p.red, [[-0.4, -0.02], [-0.32, -0.12], [-0.1, -0.06], [0.1, -0.1], [0.34, -0.04], [0.4, 0.04], [0, 0.08]], 0);
      for (const [x, y, r] of [[-0.3, -0.42, 0.06], [-0.24, -0.62, 0.04], [0.3, -0.3, 0.045]] as const) pen.disc(p.red, x, y, r, r * 1.5);
      tube(pen, p.metal, 0.045, [[0.28, -0.98], [-0.1, -0.24]]);
      pen.ball(p.metal, -0.14, -0.16, 0.1, 0.14, 0.45);
      pen.disc(light(pen.look, p.metal, 0.6), -0.16, -0.18, 0.05, 0.08, 0.45);
    },
    sign: (pen, p) => {
      tube(pen, p.metal, 0.16, [[0.5, -0.7], [-0.1, 0.1]]);
      pen.ball(p.metal, -0.3, 0.36, 0.3, 0.4, 0.6);
    },
  },
  { // Blueberries
    syrup: (p, look) => light(look, p.blue, 0.5),
    draw: (pen, p) => heap(pen, 0.125, 0.78, (one, k) => {
      one.ball(k % 3 ? p.blue : deep(pen.look, p.blue, 0.3), 0, 0, 1);
      one.disc(deep(pen.look, p.blue, 0.6), 0.1, -0.2, 0.36, 0.3);
      shine(one, light(pen.look, p.blue, 0.75));
    }),
    sign: berry((p) => p.blue),
  },
  { // Gherkins
    syrup: (p, look) => light(look, p.leaf, 0.7),
    draw: (pen, p) => {
      for (const [i, x] of [-0.34, -0.12, 0.11, 0.33].entries()) {
        const tone = i % 2 ? p.leaf : lerpColor(p.leaf, p.gold, 0.25);
        pen.limb(tone, [[x, -0.06], [x + (i % 2 ? 0.05 : -0.03), -0.42], [x, -0.78]], [0.08, 0.115, 0.075]);
        for (const y of [-0.2, -0.36, -0.52, -0.68]) pen.disc(light(pen.look, tone, 0.5), x + ((y * 50) % 2 ? 0.03 : -0.03), y, 0.018);
      }
      for (const [x, y] of [[-0.22, -0.86], [0.24, -0.84]]) pen.ball(p.gold, x, y, 0.05);
    },
    sign: (pen, p) => pen.limb(p.leaf, [[-0.6, 0.4], [0, 0.2], [0.6, -0.4]], [0.2, 0.3, 0.18]),
  },
  { // Moon and stars, picked last night
    syrup: (p, look) => toned(look, p.blue, 0.24),
    draw: (pen, p) => {
      pen.ball(p.glow, 0.06, -0.52, 0.22);
      for (const [x, y, r] of [[0, -0.58, 0.05], [0.14, -0.46, 0.035], [0.04, -0.42, 0.03]] as const) pen.disc(deep(pen.look, p.glow, 0.14), x, y, r);
      for (const [x, y, r] of [[-0.3, -0.26, 0.09], [-0.27, -0.74, 0.06], [0.32, -0.2, 0.07], [0.02, -0.14, 0.08], [0.34, -0.8, 0.05], [-0.36, -0.5, 0.04]] as const) pen.poly(p.gold, Array.from({ length: 10 }, (_, i): Dot => [x + Math.sin((i / 10) * TAU) * r * (i % 2 ? 0.45 : 1), y - Math.cos((i / 10) * TAU) * r * (i % 2 ? 0.45 : 1)]), 0.012);
    },
    sign: (pen, p) => pen.poly(p.gold, Array.from({ length: 10 }, (_, i): Dot => [Math.sin((i / 10) * TAU) * (i % 2 ? 0.36 : 0.8), -Math.cos((i / 10) * TAU) * (i % 2 ? 0.36 : 0.8)])),
  },
  { // A frog who likes it here
    syrup: (p, look) => light(look, p.moss, 0.62),
    level: 0.95,
    draw: (pen, p) => {
      pen.disc(light(pen.look, p.blue, 0.4), 0, -0.02, 0.5, 0.16);
      pen.blob(p.leaf, [[-0.3, -0.06], [-0.32, -0.26], [-0.18, -0.46], [0.18, -0.46], [0.32, -0.26], [0.3, -0.06]]);
      for (const side of [-1, 1]) {
        pen.ball(p.leaf, side * 0.15, -0.52, 0.1);
        pen.ball(p.gold, side * 0.15, -0.53, 0.06, 0.06, 0, 0.012);
        pen.disc(p.dark, side * 0.15, -0.53, 0.024, 0.04);
        pen.limb(p.leaf, [[side * 0.24, -0.2], [side * 0.35, -0.12], [side * 0.27, -0.03]], [0.06, 0.05, 0.04]);
      }
      pen.disc(light(pen.look, p.leaf, 0.6), 0, -0.16, 0.18, 0.12);
      pen.curve(p.dark, 0.024, [[-0.18, -0.36], [0, -0.3], [0.18, -0.36]]);
      for (const side of [-1, 1]) pen.curve(p.leaf, 0.03, [[side * 0.4, 0], [side * 0.38, -0.5], [side * 0.3, -0.86]]);
    },
    sign: (pen, p) => pen.poly(p.gold, [[-0.7, 0.5], [-0.8, -0.5], [-0.35, 0], [0, -0.7], [0.35, 0], [0.8, -0.5], [0.7, 0.5]]),
  },
  { // Pear halves
    syrup: (p, look) => light(look, p.moss, 0.66),
    draw: (pen, p) => heap(pen, 0.23, 0.72, (one, k) => {
      const skin = k % 2 ? lerpColor(p.moss, p.gold, 0.5) : p.moss;
      one.blob(skin, [[0, -1.1], [0.3, -0.7], [0.4, -0.2], [0.8, 0.4], [0.4, 0.96], [-0.4, 0.96], [-0.8, 0.4], [-0.4, -0.2], [-0.3, -0.7]]);
      one.blob(light(pen.look, skin, 0.65), [[0, -0.86], [0.18, -0.6], [0.26, -0.1], [0.58, 0.4], [0.3, 0.76], [-0.3, 0.76], [-0.58, 0.4], [-0.26, -0.1], [-0.18, -0.6]], 0);
      for (const side of [-1, 1]) one.disc(p.wood, side * 0.12, 0.36, 0.07, 0.13);
    }),
    sign: (pen, p) => {
      pen.blob(p.moss, [[0, -0.8], [0.26, -0.4], [0.6, 0.2], [0.3, 0.7], [-0.3, 0.7], [-0.6, 0.2], [-0.26, -0.4]]);
      pen.line(p.wood, 0.14, [0, -0.8], [0.12, -1.04]);
    },
  },
];

const SPOON = 7;

const LAMP = 2;

interface JarLook {
  cloth: Cloth;
  check: number;
  bold: number;
  pleat: number;
  string: string;
  glass: number;
  tag: number;
}

function drawJar(pen: Pen, kitchen: Kitchen, preserve: number, wear: JarLook, open = false) {
  const { p, look } = kitchen;
  const { syrup, draw, sign, level = 0.8 } = PRESERVES[preserve];
  const trace = glassOf(wear.glass);
  const body = syrup(p, look);
  const line = lerpColor(look.ink, p.blue, look.single ? 0 : 0.3);
  if (preserve === LAMP) {
    const halo = pen.ctx.createRadialGradient(0, -0.5, 0.2, 0, -0.5, 1.15);
    halo.addColorStop(0, withAlpha(p.glow, 0.85));
    halo.addColorStop(1, withAlpha(p.glow, 0));
    pen.disc(halo, 0, -0.5, 1.15);
  }
  pen.form(light(look, p.blue, 0.84), trace, 0.034, line);
  pen.clip(trace, () => {
    if (level > 0) pen.flat(body, -0.6, -level, 1.2, level + 0.1);
    draw(pen, p);
    if (level > 0 && level < 0.9) pen.line(light(look, body, 0.6), 0.03, [-0.5, -level], [0.5, -level]);
    pen.facet(withAlpha(look.pale, 0.42), [-0.38, -0.86], [-0.27, -0.88], [-0.3, -0.12], [-0.4, -0.14]);
    pen.facet(withAlpha(look.pale, 0.42), [-0.22, -0.87], [-0.18, -0.87], [-0.21, -0.16], [-0.25, -0.15]);
    pen.facet(withAlpha(look.ink, 0.1), [0.34, -1], [0.6, -1], [0.6, 0.1], [0.3, 0.1]);
    pen.stroke(withAlpha(light(look, p.blue, 0.86), 0.62), 0.085, trace);
  });
  pen.stroke(line, 0.02, trace);
  if (wear.tag < 0.42 && preserve !== LAMP && preserve !== 3 && preserve !== 11) { // A label with a drawing
    const paper = lerpColor(look.pale, p.gold, look.single ? 0 : 0.1);
    pen.box(paper, 0.0, -0.5, 0.34, 0.32, 0.04, 0.02);
    pen.stroke(wear.cloth.strong, 0.014, (c) => c.roundRect(0.026, -0.474, 0.288, 0.268, 0.025));
    pen.at(0.17, -0.335, 0.095, (small) => sign(small, p), 0, false, 0.1);
  }
  if (open) {
    pen.ball(light(look, p.blue, 0.7), 0, -1.03, 0.385, 0.075);
    if (level > 0) pen.disc(body, 0, -1.02, 0.31, 0.045);
    return;
  }
  drawCloth(pen, wear.cloth, wear.check, wear.bold, wear.pleat, onCloth);
  drawString(pen, wear.string, wear.tag > 0.7 ? 1 : wear.tag > 0.55 ? -1 : 0.2);
  if (wear.tag > 0.72) { // A tag on the string
    pen.curve(wear.string, 0.018, [[0.16, -0.98], [0.3, -0.86], [0.32, -0.72]]);
    pen.at(0.33, -0.6, 1, (tag) => {
      tag.poly(look.pale, [[-0.11, -0.08], [0, -0.16], [0.11, -0.08], [0.11, 0.17], [-0.11, 0.17]], 0.02);
      tag.at(0, 0.05, 0.075, (small) => sign(small, p), 0, false, 0.1);
    }, 0.12);
  }
}

/** The jar where a family lives, with its cloth as a tent */
function drawMouseTent(pen: Pen, { p, look }: Kitchen, wear: JarLook) {
  const trace = glassOf(1);
  const fur = lerpColor(p.wood, look.pale, 0.34);
  const line = lerpColor(look.ink, p.blue, look.single ? 0 : 0.3);
  const mouse = (own: Pen, color: string, asleep: boolean) => {
    for (const side of [-1, 1]) {
      own.ball(color, side * 0.62, -0.62, 0.42);
      own.disc(p.pink, side * 0.62, -0.62, 0.24);
    }
    own.blob(color, [[0, -0.9], [0.7, -0.5], [0.6, 0.2], [0, 0.72], [-0.6, 0.2], [-0.7, -0.5]]);
    for (const side of [-1, 1]) {
      if (asleep) own.arc(p.dark, 0.12, side * 0.3, -0.16, 0.16, 0.2, Math.PI - 0.2);
      else own.disc(p.dark, side * 0.3, -0.16, 0.1, 0.13);
      own.line(p.dark, 0.05, [side * 0.24, 0.3], [side * 0.9, 0.2 + side * 0.1]);
    }
    own.disc(p.red, 0, 0.36, 0.13, 0.1);
  };
  pen.form(light(look, p.blue, 0.84), trace, 0.034, line);
  pen.clip(trace, () => {
    pen.flat(lerpColor(p.glow, look.pale, 0.3), -0.6, -1.1, 1.2, 1.2);
    pen.box(p.wood, -0.38, -0.3, 0.5, 0.12, 0.03);
    pen.at(-0.2, -0.42, 0.14, (own) => mouse(own, light(look, fur, 0.3), true));
    pen.box(p.red, -0.12, -0.42, 0.28, 0.24, 0.07);
    for (const x of [-0.06, 0.04]) pen.disc(look.pale, x, -0.3, 0.025);
    pen.flat(p.gold, -0.5, -0.12, 1, 0.2);
    for (let i = 0; i < 12; i++) pen.line(lerpColor(p.gold, p.wood, 0.5), 0.02, [-0.42 + i * 0.075, -0.02], [-0.38 + i * 0.075 + (i % 2) * 0.04, -0.15]);
    pen.line(p.dark, 0.02, [0.28, -1], [0.28, -0.66]);
    pen.ball(p.gold, 0.28, -0.6, 0.07, 0.09);
    pen.facet(withAlpha(look.pale, 0.4), [-0.4, -0.9], [-0.3, -0.9], [-0.33, -0.12], [-0.41, -0.12]);
  });
  pen.stroke(line, 0.02, trace);
  tube(pen, p.wood, 0.045, [[0, -0.94], [0, -1.8]]);
  drawCloth(pen, wear.cloth, wear.check, wear.bold, wear.pleat, onTent);
  // The opening
  pen.form(toned(look, p.blue, 0.16), (c) => {
    c.moveTo(0.02, -1.5);
    c.quadraticCurveTo(-0.2, -1.2, -0.3, -0.95);
    c.lineTo(0.34, -0.95);
    c.quadraticCurveTo(0.22, -1.2, 0.02, -1.5);
  });
  pen.at(-0.1, -1.06, 0.13, (own) => mouse(own, fur, false));
  pen.at(0.14, -1.03, 0.1, (own) => mouse(own, light(look, fur, 0.4), false));
  pen.poly(p.red, [[0, -1.82], [0.24, -1.75], [0, -1.68]], 0.02);
}

// ── Visitors ─────────

function wasp(pen: Pen, p: Paints, bag: number) {
  const { look } = pen;
  for (const x of [-0.1, 0.05, 0.2]) pen.line(p.dark, 0.05, [x, -0.3], [x + 0.06, -0.12], [x, 0]);
  for (const turn of [-0.9, -0.5]) pen.at(0.02, -0.52, 1, (wing) => wing.ball(withAlpha(lerpColor(look.pale, p.blue, 0.2), 0.86), -0.3, 0, 0.36, 0.13), -turn);
  const tail: readonly Dot[] = [[-0.02, -0.44], [-0.2, -0.56], [-0.56, -0.44], [-0.82, -0.26], [-0.5, -0.22], [-0.16, -0.26]];
  pen.blob(p.gold, tail, 0.05);
  pen.clip((c) => traceSmooth(c, tail), () => {
    for (const x of [-0.2, -0.38, -0.56]) pen.line(p.dark, 0.09, [x, -0.7], [x - 0.06, -0.1]);
  });
  pen.ball(p.dark, 0.1, -0.4, 0.16, 0.14);
  pen.ball(p.gold, 0.34, -0.46, 0.17, 0.17, 0, 0.05);
  pen.disc(p.dark, 0.4, -0.48, 0.045, 0.06);
  for (const x of [0.36, 0.46]) pen.curve(p.dark, 0.04, [[x - 0.06, -0.6], [x, -0.76], [x + 0.12, -0.78]]);
  if (bag === 0) pen.poly(look.pale, [[0.2, -0.34], [0.42, -0.32], [0.3, -0.12]], 0.03);
  else if (bag === 1) tube(pen, p.metal, 0.045, [[0.3, -0.2], [0.44, -0.7]]);
  else pen.box(p.red, 0.2, -0.24, 0.22, 0.17, 0.03);
}

/** A hand with one finger stretched down, the rest folded */
function pointingHand(pen: Pen, skin: string, jam: string) {
  pen.limb(skin, [[-0.02, -0.02], [0.02, 0.18], [0.0, 0.38]], [0.05, 0.046, 0.038], 0.026);
  pen.ball(jam, 0, 0.36, 0.05, 0.075, 0, 0.018);
  pen.blob(skin, [[-0.1, -0.2], [0.12, -0.22], [0.2, -0.04], [0.14, 0.08], [-0.06, 0.06], [-0.12, -0.06]], 0.026);
  for (const [i, x] of [0.055, 0.115, 0.17].entries()) pen.limb(skin, [[x, -0.03 - i * 0.02], [x + 0.012, 0.085 - i * 0.026]], [0.036, 0.034], 0.026);
  pen.limb(skin, [[-0.08, -0.12], [-0.12, 0.02], [-0.06, 0.11]], [0.042, 0.038, 0.032], 0.026);
}

/** Someone behind the shelf with a finger in the jam. The jar stands at x = 0.62. */
function drawTaster(pen: Pen, { p, look }: Kitchen, old: boolean, roll: number) {
  const skin = pick(look.skins, roll);
  const hair = old ? lerpColor(look.ink, look.pale, 0.84) : pick(look.hairs, (roll * 7) % 1);
  const top = distinct(skin, [old ? p.plum : p.leaf, p.blue, p.red], 90);
  const wear: Outfit = { skin, hair, top, low: top, shoe: p.dark, hat: p.red, trim: p.gold, style: old ? 2 : 3, cap: old ? 'none' : 'band', dress: 'trousers', striped: false };
  pen.poly(top, [[-0.68, 0], [-0.64, -0.24], [-0.5, -0.42], [-0.3, -0.5], [0.06, -0.5], [0.26, -0.4], [0.33, -0.2], [0.33, 0]]);
  if (old) { // Apron with a bib
    pen.poly(look.pale, [[-0.36, -0.01], [-0.32, -0.3], [0.08, -0.28], [0.12, -0.01]], 0.02);
    for (const [x, y] of [[-0.24, -0.16], [-0.06, -0.12], [-0.16, -0.05], [0.02, -0.2]]) pen.disc(p.red, x, y, 0.028);
  } else for (const y of [-0.3, -0.18, -0.06]) pen.line(look.pale, 0.05, [-0.58, y], [0.28, y + 0.02]);
  pen.limb(skin, [[-0.14, -0.4], [-0.12, -0.56]], [0.1, 0.1], 0);
  pen.at(-0.1, -0.88, 0.37, (head) => {
    drawHead(head, wear, old ? 'smile' : 'wow');
    if (old) { // Coloured rims
      for (const x of [0.24, 0.74]) {
        head.disc(withAlpha(p.blue, 0.22), x, -0.03, 0.2);
        head.arc(p.red, 0.065, x, -0.03, 0.21, 0, TAU);
      }
      head.line(p.red, 0.065, [0.02, -0.06], [-0.5, -0.08]);
    } else head.blob(p.red, [[0.34, 0.6], [0.56, 0.54], [0.8, 0.58], [0.72, 0.76], [0.44, 0.78]], 0);
  }, 0.08);
}

/** Their arm goes up and over the rim */
function drawTasterArm(pen: Pen, { p, look }: Kitchen, old: boolean, roll: number) {
  const skin = pick(look.skins, roll);
  const top = distinct(skin, [old ? p.plum : p.leaf, p.blue, p.red], 90);
  pen.limb(top, [[0.1, -0.32], [0.4, -0.72], [0.55, -1.3]], [0.13, 0.115, 0.085]);
  pen.at(0.6, -1.38, 0.86, (hand) => pointingHand(hand, skin, p.red), 0.06);
}

/** Small things between the jars. Up to one unit wide. */
const FILLERS: readonly ((pen: Pen, kitchen: Kitchen) => void)[] = [
  (pen, { p, look }) => { // Bread and jam
    for (const [i, y] of [-0.05, -0.15].entries()) pen.box(i ? light(look, p.wood, 0.3) : light(look, p.wood, 0.44), -0.36 + i * 0.04, y - 0.06, 0.7, 0.1, 0.03);
    pen.at(0, -0.42, 1, (toast) => {
      toast.blob(p.wood, [[-0.27, 0.2], [-0.27, -0.06], [-0.3, -0.24], [0, -0.3], [0.3, -0.24], [0.27, -0.06], [0.27, 0.2]]);
      toast.blob(p.red, [[-0.18, 0.12], [-0.2, -0.12], [0, -0.2], [0.2, -0.12], [0.17, 0.12], [0.05, 0.06]], 0);
      toast.disc(look.pale, -0.08, -0.09, 0.05, 0.03, -0.5);
    }, -0.1);
  },
  (pen, { p }) => { // Spoons in a mug
    for (const [x, a] of [[-0.12, -0.3], [0.02, 0.02], [0.14, 0.34]] as const) pen.at(x, -0.36, 1, (spoon) => {
      tube(spoon, p.wood, 0.045, [[0, 0.1], [0, -0.3]]);
      spoon.ball(p.wood, 0, -0.42, 0.09, 0.14);
    }, a);
    pen.box(p.blue, -0.24, -0.4, 0.46, 0.4, [0.02, 0.02, 0.08, 0.08]);
    pen.arc(p.blue, 0.06, 0.24, -0.2, 0.1, -1.3, 1.3);
    pen.line(pen.look.pale, 0.05, [-0.22, -0.28], [0.2, -0.28]);
  },
  (pen, { p, look }) => { // Cat that keeps the jars warm
    pen.at(0, 0, 0.82, (cat) => drawCat(cat, light(look, p.wood, 0.3), p.dark, 'sleep'));
  },
  (pen, { p, look }) => { // Snail
    pen.blob(light(look, p.gold, 0.4), [[-0.34, 0], [-0.3, -0.1], [0.14, -0.12], [0.3, -0.3], [0.42, -0.24], [0.36, 0]]);
    pen.ball(p.red, -0.04, -0.28, 0.24);
    pen.curve(deep(look, p.red, 0.5), 0.045, [[-0.04, -0.28], [0.06, -0.3], [0.0, -0.4], [-0.14, -0.32], [-0.1, -0.16], [0.08, -0.16], [0.14, -0.3]]);
    for (const x of [0.32, 0.42]) pen.line(p.dark, 0.03, [x, -0.28], [x + 0.03, -0.44]);
  },
  (pen, { p, look }) => { // A pile of cloths for the next jars
    for (const [i, color] of [p.blue, look.pale, p.red, p.gold].entries()) {
      pen.box(color, -0.34 + (i % 2) * 0.03, -0.12 - i * 0.11, 0.66, 0.12, 0.05);
      for (let k = 0; k < 4; k++) pen.flat(i === 1 ? p.leaf : look.pale, -0.26 + k * 0.16 + (i % 2) * 0.03, -0.12 - i * 0.11, 0.05, 0.12);
    }
  },
];

// scheme-mode: semantic
export const ginghamJamLids: PatternGenerator = {
  name: 'gingham-jam-lids',
  displayName: 'Gingham Jam Lids',
  description: 'Pantry shelves of jam jars under checked cloth lids tied with string: cherries, plums, one that glows, one with a small sea, a mouse family in a cloth tent, a grandmother who tests with a finger and wasps in a queue.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jarSize = getParam(options, paramDefs, 'jarSize');
    const checks = getParam(options, paramDefs, 'checks');
    const pantry = getParam(options, paramDefs, 'pantry');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.238 * jarSize, 44);
    const [slideX, slideY, firstJar, firstCheck, firstHue, stepJar, firstVisit] = rolls(forkRand(rand), 7);
    const shelfAt = forkPlaces(rand);
    const jarAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const kitchen: Kitchen = { p, look, rand };
    const colors = look.brights;
    const stride = pick([3, 5, 7, 9], stepJar);
    const wood = night ? toned(look, p.wood, 0.34) : lerpColor(p.wood, pale, 0.2);
    const PAIR = 6.8;
    const heights = [1.98, 1.52, 1.76];
    const cycle = 5.26;
    const offX = (slideX - 0.5) * PAIR;

    const clothOf = (k: number, own: readonly number[], wall: string): Cloth => {
      const strong = toned(look, colors[wrap(k + Math.floor(firstHue * 7), colors.length)], single ? 0.28 : night ? 0.52 : 0.42);
      const second = distinct(strong, [toned(look, colors[wrap(k + 2 + Math.floor(own[0] * 3), colors.length)], night ? 0.62 : 0.5), p.gold, ink], 90);
      const paper = lerpColor(pale, wall, 0.06);
      return { strong, second, paper, half: lerpColor(paper, strong, 0.46), dark: lerpColor(ink, strong, 0.12) };
    };

    for (let bay = Math.floor((-halfX - offX) / PAIR) * 2 - 1; ; bay++) {
      const wide = wrap(bay, 2) === 0;
      const x0 = offX + Math.floor(bay / 2) * PAIR + (wide ? 0 : 3.9);
      const w = wide ? 3.9 : PAIR - 3.9;
      if (x0 > halfX + 0.2) break;
      if (x0 + w < -halfX - 0.2) continue;
      const [lift, first, hueRoll] = rolls(shelfAt(bay, 0), 3);
      const wallHue = colors[wrap(bay + Math.floor(hueRoll * 2) + Math.floor(firstHue * 5) + 3, colors.length)];
      const wall = night ? toned(look, lerpColor(bg, wallHue, 0.5), 0.2) : lerpColor(bg, wallHue, single ? 0.2 : 0.34);
      const [left, right] = [x0 + 0.08, x0 + w - 0.08];
      pen.flat(wall, x0, -halfY - 1, w, halfY * 2 + 2);
      const board = deep(look, wall, night ? 0.3 : 0.12);
      for (let i = 1; i < w / 0.46; i++) pen.line(board, 0.022, [x0 + i * 0.46, -halfY - 1], [x0 + i * 0.46, halfY + 1]);

      const start = (lift - 0.5) * 1.5 + (slideY - 0.5) * 0.8 + (wide ? 0.5 : -0.3);
      for (let n = Math.floor((-halfY - start) / cycle) * 3 - 3; n < 3000; n++) {
        const turn = wrap(n + Math.floor(first * 3), 3);
        const before = [0, 1, 2].slice(0, wrap(n, 3)).reduce((sum, k) => sum + heights[wrap(k + Math.floor(first * 3), 3)], 0);
        const high = heights[turn];
        const top = start + Math.floor(n / 3) * cycle + before;
        const floor = top + high;
        if (top > halfY + 0.4) break;
        if (floor < -halfY - 0.4) continue;
        const [visitRoll, gapRoll, fillRoll, whoRoll, hang] = rolls(shelfAt(bay, n, 1), 5);
        const room = right - left;
        const fits = Math.round(room / ((high - 0.32) * 0.84));
        const size = ((high - 0.32) / 1.36) * clamp(room / (fits * (high - 0.32) * 0.84), 0.84, 1.08);
        const visit = wrap(bay * 3 + n * 2 + Math.floor(firstVisit * 7), 7);
        const lively = visitRoll < pantry;

        // Deep shade under the board above
        pen.flat(withAlpha(ink, night ? 0.3 : 0.12), left, top, room, 0.24);
        const plank = () => {
          pen.box(wood, x0 - 0.02, floor - 0.02, w + 0.04, 0.17, 0.02);
          pen.line(light(look, wood, 0.4), 0.026, [x0 + 0.05, floor + 0.02], [x0 + w - 0.05, floor + 0.02]);
          // Paper lace along the edge
          const teeth = Math.round(w / 0.23);
          pen.form(lerpColor(pale, wallHue, 0.08), (c) => {
            c.moveTo(left, floor + 0.13);
            for (let i = 0; i < teeth; i++) c.quadraticCurveTo(left + ((i + 0.5) / teeth) * room, floor + 0.36, left + ((i + 1) / teeth) * room, floor + 0.13);
            c.closePath();
          }, 0.014);
          if (unit > 60) for (let i = 0; i < teeth; i++) pen.disc(toned(look, wallHue, night ? 0.5 : 0.42), left + ((i + 0.5) / teeth) * room, floor + 0.185, 0.026);
        };
        const jar = (k: number, x: number, scale: number, open = false, fixed?: number, far = false) => {
          const own = rolls(jarAt(bay, n, k), 8);
          const number = bay * 5 + n * 3 + k;
          const preserve = fixed ?? wrap(Math.floor(firstJar * 13) + number * stride, PRESERVES.length);
          const cloth = clothOf(number, own, wall);
          if (far) { // Second row, in the shade
            const dim = (color: string) => lerpColor(color, deep(look, wall, 0.2), 0.62);
            pen.at(x, floor - 0.1, scale, (glass) => {
              glass.form(dim(PRESERVES[preserve].syrup(p, look)), glassOf(Math.floor(own[2] * 4)), 0.03);
              drawCloth(glass, { strong: dim(cloth.strong), second: dim(cloth.second), paper: dim(cloth.paper), half: dim(cloth.half), dark: dim(cloth.dark) }, wrap(Math.floor(firstCheck * CHECKS) + number * 4 + 2, CHECKS), checks, own[1] * 6, onCloth);
            });
            return;
          }
          const wear: JarLook = { cloth, check: wrap(Math.floor(firstCheck * CHECKS) + number * 4, CHECKS), bold: checks, pleat: own[1] * 6, string: distinct(cloth.strong, [pick([p.gold, p.red, pale], own[6]), p.gold, p.red, pale], 110), glass: Math.floor(own[2] * 4), tag: own[3] };
          pen.disc(withAlpha(ink, 0.2), x + 0.08 * scale, floor + 0.01, 0.52 * scale, 0.06 * scale);
          pen.at(x, floor, scale, (glass) => {
            if (own[4] < 0.34 && k === 0 && lively && !open && fixed === undefined && turn !== 1) glass.at(0, 0, 0.78, (home) => drawMouseTent(home, kitchen, wear));
            else drawJar(glass, kitchen, preserve, wear, open);
          }, (own[5] - 0.5) * 0.05);
        };

        if (hang < 0.45 * pantry && !lively && turn === 0) { // A bunch of herbs
          const hx = mix(left + 0.4, right - 0.4, gapRoll);
          for (let i = 0; i < 5; i++) pen.limb(p.leaf, [[hx, top + 0.2], [hx + (i - 2) * 0.08, top + 0.4], [hx + (i - 2) * 0.13, top + 0.62]], [0.02, 0.06, 0.02]);
        }
        const mid = (left + right) / 2;
        const open = pick([0, 4, 5, 8], gapRoll);
        if (lively && visit === 0 && turn !== 1) { // Grandmother or a child, one finger in the jam
          const way = whoRoll < 0.5 ? 1 : -1;
          const big = Math.min(size, (high - 0.3) / 1.36);
          const cx = mid + way * (room > 3 ? 0.3 : -0.26) * big;
          if (room > 3) for (const k of [2, 3]) jar(k, left + (way > 0 ? 0.6 : room - 0.6) + way * (k - 2) * 1.05, big * 0.7, false, undefined, true);
          pen.at(cx, floor + 0.04, big, (who) => drawTaster(who, kitchen, whoRoll * 7 % 1 < 0.64, whoRoll), 0, way < 0);
          jar(0, cx + way * 0.62 * big, big, true, open);
          pen.at(cx, floor + 0.04, big, (who) => drawTasterArm(who, kitchen, whoRoll * 7 % 1 < 0.64, whoRoll), 0, way < 0);
          if (room > 3) jar(1, cx - way * 1.3 * big, big * 0.84);
        } else if (lively && visit === 4 && room > 3) { // Wasps wait for their turn
          const way = whoRoll < 0.5 ? 1 : -1;
          for (const k of [2, 3, 4]) jar(k, mid - way * (k - 3) * 1.02 - way * 0.6, size * 0.7, false, undefined, true);
          jar(0, mid + way * (room / 2 - 0.6 * size), size, true, open);
          const line = Math.floor((room - 1.2 * size) / 0.54);
          for (let i = 0; i < line; i++) pen.at(mid + way * (room / 2 - 1.24 * size - 0.24 - i * 0.54), floor, 0.56, (own) => wasp(own, p, (i + Math.floor(fillRoll * 3)) % 3), 0, way < 0);
        } else {
          const filler = lively && fillRoll < 0.42;
          const count = fits - (filler ? 1 : 0);
          const step = room / (count + (filler ? 0.86 : 0));
          const at = Math.floor(gapRoll * (count + 1));
          const slots = Array.from({ length: count }, (_, k) => left + (k + 0.5 + (filler && k >= at ? 0.86 : 0)) * step);
          slots.forEach((x, k) => {
            if (k || (filler && at === 0)) jar(k + 6, x - step * (filler && k === at ? 0.93 : 0.5), size * 0.72, false, undefined, true);
          });
          if (filler) pen.at(left + (at + 0.43) * step, floor, Math.min(1, step * 0.95), (own) => FILLERS[wrap(bay + n * 2 + Math.floor(whoRoll * 2), FILLERS.length)](own, kitchen), 0, whoRoll * 9 % 1 < 0.5);
          slots.forEach((x, k) => {
            const preserve = wrap(Math.floor(firstJar * 13) + (bay * 5 + n * 3 + k) * stride, PRESERVES.length);
            jar(k, x, size * (0.95 + 0.05 * Math.sin(k * 3 + n)), preserve === SPOON);
          });
        }
        plank();
      }
      // The posts stand in front of the boards
      pen.box(wood, x0 - 0.09, -halfY - 1, 0.18, halfY * 2 + 2, 0, 0.03);
      pen.line(light(look, wood, 0.34), 0.03, [x0 - 0.04, -halfY - 1], [x0 - 0.04, halfY + 1]);
    }
    ctx.restore();
  },
};
