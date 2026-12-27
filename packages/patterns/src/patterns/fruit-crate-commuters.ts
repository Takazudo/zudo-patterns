import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fruitSize', label: 'Fruit Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fruitKinds', label: 'Fruit Kinds', min: 6, max: 14, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'crateRows', label: 'Fruit Rows per Crate', min: 1, max: 3, step: 1, defaultValue: 2 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

type Mien = Mood | 'angry' | 'worried';

/** A small face around (x, y) for things that have come alive */
function smallFace(pen: Pen, on: string, x: number, y: number, gap: number, mood: Mien, size = 1) {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  const closed = mood === 'shut' || mood === 'laugh' || mood === 'sleep';
  for (const s of [-1, 1]) {
    const ex = x + s * gap;
    if (closed) pen.arc(line, 0.024 * size, ex, y + (mood === 'sleep' ? -0.02 : 0.02) * size, 0.036 * size, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
    else pen.disc(line, ex, y, 0.027 * size, 0.037 * size);
    if (mood === 'angry') pen.line(line, 0.026 * size, [ex - s * 0.045 * size, y - 0.05 * size], [ex + s * 0.05 * size, y - 0.095 * size]);
    if (mood === 'worried') pen.line(line, 0.022 * size, [ex - s * 0.035 * size, y - 0.1 * size], [ex + s * 0.05 * size, y - 0.07 * size]);
    pen.disc(withAlpha(look.single ? line : near(look, 5, 0.58), look.single ? 0.2 : 0.5), ex + s * 0.055 * size, y + 0.07 * size, 0.034 * size, 0.022 * size);
  }
  const my = y + 0.085 * size;
  if (mood === 'open') pen.disc(line, x, my + 0.02 * size, 0.032 * size, 0.042 * size);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.arc(x, my - 0.012 * size, 0.055 * size, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'angry' || mood === 'worried') pen.arc(line, 0.022 * size, x, my + 0.045 * size, 0.045 * size, Math.PI + 0.35, TAU - 0.35);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, 0.022 * size, [x - 0.025 * size, my], [x + 0.025 * size, my]);
  else pen.arc(line, 0.022 * size, x, my - 0.03 * size, 0.05 * size, 0.3, Math.PI - 0.3);
}

const smooth = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

// ── This pattern ─────────

interface Tram {
  look: Look;
  wood: string;
  dark: string;
  leaf: string;
  white: string;
  accents: readonly string[];
}

interface Fruit {
  hue: number;
  level: number;
  /** Where the face sits and how wide it is */
  face: Dot;
  gap: number;
  /** The top of the head, for hats, and half its width there */
  top: number;
  cap: number;
  trace: (c: Ctx) => void;
  /** Drawn behind the body */
  before?: (pen: Pen, tram: Tram, skin: string) => void;
  /** Skin of the fruit, inside its outline */
  skin?: (pen: Pen, tram: Tram, skin: string) => void;
  after?: (pen: Pen, tram: Tram, skin: string) => void;
}

const leafOn = (pen: Pen, { leaf }: Tram, x: number, y: number, dx: number, dy: number) => pen.limb(leaf, [[x, y], [x + dx * 0.5, y + dy * 0.8], [x + dx, y + dy]], [0.02, 0.075, 0.012]);
const stalk = (pen: Pen, { wood }: Tram, y: number) => pen.limb(wood, [[0, y], [0.05, y - 0.16]], [0.024, 0.034]);

/** Fruit about one unit wide, standing around (0, 0) */
const FRUITS: readonly Fruit[] = [
  {
    // Apple
    hue: 4, level: 0.44, face: [0, 0.02], gap: 0.15, top: -0.44, cap: 0.3,
    trace: smooth([[0, -0.38], [0.24, -0.47], [0.5, -0.22], [0.46, 0.18], [0.22, 0.48], [0, 0.42], [-0.22, 0.48], [-0.46, 0.18], [-0.5, -0.22], [-0.24, -0.47]]),
    after: (pen, tram) => {
      stalk(pen, tram, -0.36);
      leafOn(pen, tram, 0.04, -0.46, 0.26, -0.1);
    },
  },
  {
    // Pear
    hue: 78, level: 0.66, face: [0, -0.16], gap: 0.11, top: -0.68, cap: 0.2,
    trace: smooth([[0, -0.72], [0.2, -0.6], [0.25, -0.26], [0.47, 0.12], [0.4, 0.44], [0, 0.54], [-0.4, 0.44], [-0.47, 0.12], [-0.25, -0.26], [-0.2, -0.6]]),
    skin: (pen, _, skin) => {
      for (let k = 0; k < 9; k++) pen.disc(deep(pen.look, skin, 0.3), -0.3 + ((k * 0.37) % 0.64), 0.12 + ((k * 0.23) % 0.34), 0.016);
    },
    after: (pen, tram) => stalk(pen, tram, -0.68),
  },
  {
    // Plum
    hue: 300, level: 0.34, face: [0, 0.02], gap: 0.14, top: -0.5, cap: 0.28,
    trace: smooth([[0, -0.5], [0.34, -0.4], [0.47, 0], [0.34, 0.4], [0, 0.52], [-0.34, 0.4], [-0.47, 0], [-0.34, -0.4]]),
    skin: (pen, _, skin) => pen.curve(deep(pen.look, skin, 0.45), 0.03, [[0.04, -0.52], [0.36, -0.1], [0.24, 0.5]]),
    after: (pen, tram) => leafOn(pen, tram, 0, -0.48, -0.24, -0.12),
  },
  {
    // Lemon
    hue: 50, level: 0.76, face: [0, 0], gap: 0.14, top: -0.54, cap: 0.2,
    trace: smooth([[0, -0.62], [0.12, -0.5], [0.4, -0.26], [0.45, 0.06], [0.3, 0.38], [0.08, 0.54], [0, 0.6], [-0.08, 0.54], [-0.3, 0.38], [-0.45, 0.06], [-0.4, -0.26], [-0.12, -0.5]]),
    skin: (pen, _, skin) => {
      for (let k = 0; k < 10; k++) pen.disc(deep(pen.look, skin, 0.22), ...polar(0.32 + (k % 2) * 0.05, k * 0.63 + 0.4), 0.018);
    },
  },
  {
    // Orange
    hue: 26, level: 0.58, face: [0, 0.02], gap: 0.16, top: -0.48, cap: 0.32,
    trace: (c) => c.arc(0, 0, 0.49, 0, TAU),
    skin: (pen, _, skin) => {
      for (let k = 0; k < 12; k++) pen.disc(deep(pen.look, skin, 0.24), ...polar(0.4 - (k % 3) * 0.05, k * 0.52 + 0.2), 0.018);
    },
    after: (pen, tram) => {
      leafOn(pen, tram, 0, -0.45, 0.28, -0.12);
      leafOn(pen, tram, 0, -0.45, -0.2, -0.13);
    },
  },
  {
    // Strawberry
    hue: 352, level: 0.46, face: [0, -0.02], gap: 0.13, top: -0.52, cap: 0.26,
    trace: smooth([[0, -0.44], [0.34, -0.46], [0.48, -0.16], [0.32, 0.26], [0, 0.6], [-0.32, 0.26], [-0.48, -0.16], [-0.34, -0.46]]),
    skin: (pen, { white }) => {
      for (const [x, y] of [[-0.34, -0.12], [0.34, -0.12], [-0.27, 0.16], [0.27, 0.16], [-0.12, 0.32], [0.12, 0.32], [0, 0.46], [-0.2, -0.28], [0.2, -0.28]]) pen.disc(white, x, y, 0.017, 0.03);
    },
    after: (pen, { leaf }) => pen.poly(leaf, Array.from({ length: 14 }, (_, k): Dot => [Math.cos((k / 14) * TAU) * (k % 2 ? 0.18 : 0.42), -0.46 + Math.sin((k / 14) * TAU) * (k % 2 ? 0.07 : 0.16)])),
  },
  {
    // Grapes
    hue: 278, level: 0.42, face: [0, -0.1], gap: 0.12, top: -0.5, cap: 0.3,
    trace: smooth([[0, -0.42], [0.36, -0.42], [0.46, -0.1], [0.28, 0.3], [0, 0.6], [-0.28, 0.3], [-0.46, -0.1], [-0.36, -0.42]]),
    after: (pen, tram, skin) => {
      const berries: Dot[] = [[-0.36, -0.34], [0.36, -0.34], [-0.38, -0.02], [0.38, -0.02], [-0.25, 0.23], [0.25, 0.23], [0, 0.5], [-0.12, 0.38], [0.13, 0.37]];
      for (const [k, [x, y]] of berries.entries()) {
        pen.ball(k % 3 ? skin : light(pen.look, skin, 0.16), x, y, 0.165);
        pen.disc(light(pen.look, skin, 0.5), x - 0.05, y - 0.06, 0.032);
      }
      pen.ball(skin, 0, -0.08, 0.29, 0.28);
      stalk(pen, tram, -0.42);
      leafOn(pen, tram, 0.02, -0.46, 0.3, -0.06);
    },
  },
  {
    // Pineapple
    hue: 42, level: 0.6, face: [0, 0.02], gap: 0.13, top: -0.46, cap: 0.3,
    trace: smooth([[0, -0.46], [0.3, -0.38], [0.42, 0], [0.34, 0.42], [0, 0.56], [-0.34, 0.42], [-0.42, 0], [-0.3, -0.38]]),
    before: (pen, { leaf }) => {
      for (const k of [-3, 3, -2, 2, -1, 1, 0]) pen.limb(k % 2 ? leaf : light(pen.look, leaf, 0.2), [[k * 0.05, -0.36], [k * 0.09, -0.66], [k * 0.13, -0.98 + Math.abs(k) * 0.09]], [0.07, 0.075, 0.01]);
    },
    skin: (pen, _, skin) => {
      const line = deep(pen.look, skin, 0.36);
      for (let k = -4; k <= 4; k++) for (const s of [-1, 1]) pen.line(line, 0.022, [k * 0.17 - s * 0.6, -0.6], [k * 0.17 + s * 0.6, 0.6]);
      pen.disc(skin, 0, 0.05, 0.27, 0.2);
    },
  },
  {
    // Cherry, the friend is on the other stalk
    hue: 358, level: 0.36, face: [-0.2, 0.18], gap: 0.09, top: -0.1, cap: 0.2,
    trace: (c) => c.arc(-0.2, 0.18, 0.3, 0, TAU),
    before: (pen, tram, skin) => {
      const friend = light(pen.look, skin, 0.14);
      pen.curve(tram.leaf, 0.045, [[-0.18, -0.06], [-0.08, -0.4], [0.1, -0.62]]);
      pen.curve(tram.leaf, 0.045, [[0.26, 0.02], [0.24, -0.34], [0.1, -0.62]]);
      leafOn(pen, tram, 0.1, -0.6, 0.34, -0.06);
      pen.ball(friend, 0.26, 0.24, 0.28);
      smallFace(pen, friend, 0.28, 0.24, 0.085, 'laugh', 1);
    },
  },
  {
    // Kiwi
    hue: 30, level: 0.42, face: [0, 0], gap: 0.13, top: -0.52, cap: 0.28,
    trace: smooth([[0, -0.54], [0.32, -0.42], [0.43, 0], [0.32, 0.42], [0, 0.54], [-0.32, 0.42], [-0.43, 0], [-0.32, -0.42]]),
    after: (pen, _, skin) => {
      for (let k = 0; k < 18; k++) {
        const a = (k / 18) * TAU + 0.1;
        pen.line(deep(pen.look, skin, 0.5), 0.024, [Math.cos(a) * 0.36, Math.sin(a) * 0.45], [Math.cos(a) * 0.46, Math.sin(a) * 0.57]);
      }
    },
  },
  {
    // Fig
    hue: 262, level: 0.3, face: [0, 0.12], gap: 0.13, top: -0.4, cap: 0.24,
    trace: smooth([[0, -0.7], [0.08, -0.52], [0.34, -0.16], [0.46, 0.2], [0.24, 0.5], [0, 0.55], [-0.24, 0.5], [-0.46, 0.2], [-0.34, -0.16], [-0.08, -0.52]]),
    skin: (pen, _, skin) => {
      for (const x of [-0.36, 0.36, -0.24, 0.24]) pen.curve(light(pen.look, skin, 0.24), 0.025, [[x * 0.15, -0.6], [x * 0.9, 0], [x * 0.7, 0.55]]);
    },
  },
  {
    // Avocado, cut open: the stone is its belly
    hue: 120, level: 0.34, face: [0, -0.2], gap: 0.1, top: -0.66, cap: 0.22,
    trace: smooth([[0, -0.68], [0.22, -0.56], [0.29, -0.24], [0.46, 0.12], [0.36, 0.46], [0, 0.57], [-0.36, 0.46], [-0.46, 0.12], [-0.29, -0.24], [-0.22, -0.56]]),
    skin: (pen, { white, wood, look }) => {
      pen.disc(lerpColor(near(look, 80, 0.8), white, 0.3), 0, 0.16, 0.36, 0.33);
      pen.disc(lerpColor(near(look, 80, 0.8), white, 0.3), 0, -0.24, 0.2, 0.34);
      pen.ball(wood, 0, 0.24, 0.17);
    },
  },
  {
    // Peach
    hue: 18, level: 0.7, face: [0, 0.03], gap: 0.15, top: -0.44, cap: 0.3,
    trace: smooth([[0, -0.4], [0.26, -0.47], [0.49, -0.16], [0.42, 0.26], [0, 0.52], [-0.42, 0.26], [-0.49, -0.16], [-0.26, -0.47]]),
    skin: (pen, { look }, skin) => {
      pen.disc(lerpColor(skin, near(look, 0, 0.5), 0.5), -0.42, 0.1, 0.24, 0.42);
      pen.curve(deep(look, skin, 0.4), 0.028, [[0, -0.42], [0.1, -0.28], [0.06, -0.18]]);
    },
    after: (pen, tram) => leafOn(pen, tram, 0, -0.42, 0.3, -0.12),
  },
  {
    // Blueberry
    hue: 215, level: 0.38, face: [0, 0.05], gap: 0.14, top: -0.44, cap: 0.28,
    trace: (c) => c.arc(0, 0.02, 0.46, 0, TAU),
    after: (pen, _, skin) => {
      pen.poly(deep(pen.look, skin, 0.35), Array.from({ length: 12 }, (_, k): Dot => [Math.cos((k / 12) * TAU) * (k % 2 ? 0.12 : 0.25), -0.38 + Math.sin((k / 12) * TAU) * (k % 2 ? 0.05 : 0.12)]));
    },
  },
];

const skinOf = ({ look }: Tram, { hue, level }: Pick<Fruit, 'hue' | 'level'>, behind: string) => look.single ? lerpColor(look.ink, look.pale, 0.34 + ((hue * 7) % 11) * 0.055) : distinct(behind, [near(look, hue, level), light(look, near(look, hue, level), 0.3), look.pale, look.ink], 40);

/** What a commuter does with its hands */
type Errand = 'paper' | 'strap' | 'cup' | 'bag' | 'phone' | 'doze' | 'peek';

function newspaper(pen: Pen, { white, look, accents }: Tram, x: number, y: number, at: number) {
  pen.at(x, y, 1, (p) => {
    const ink = lerpColor(white, look.ink, 0.55);
    p.poly(white, [[-0.42, -0.2], [0, -0.14], [0.42, -0.2], [0.42, 0.3], [0, 0.36], [-0.42, 0.3]]);
    p.line(ink, 0.02, [0, -0.14], [0, 0.36]);
    if (p.pixel < 34) return;
    for (const s of [-1, 1]) {
      p.facet(accents[wrap(at + s, accents.length)], [s * 0.36, -0.1], [s * 0.08, -0.06], [s * 0.08, 0.08], [s * 0.36, 0.04]);
      for (let k = 0; k < 3; k++) p.line(ink, 0.022, [s * 0.36, 0.1 + k * 0.065], [s * (k === 2 ? 0.2 : 0.08), 0.13 + k * 0.065]);
    }
  }, wrap(at, 3) * 0.05 - 0.05);
}

function commuter(pen: Pen, tram: Tram, fruit: Fruit, skin: string, errand: Errand, at: number, hatted: boolean, mood: Mien) {
  const { look, accents, white } = tram;
  const arm = (from: Dot, to: Dot, side: number) => {
    pen.limb(deep(look, skin, 0.22), [from, reach ? elbow(from, to, 0.5, 0.5, side) : [from[0] * 1.15, mix(from[1], to[1], 0.7)], to], [0.045, 0.04, 0.036]);
    pen.ball(deep(look, skin, 0.22), ...to, 0.062);
  };
  const reach = errand === 'strap';
  const side = wrap(at, 2) ? 1 : -1;
  if (reach) arm([side * 0.3, -0.1], [side * 0.46, -1.02], -side);
  fruit.before?.(pen, tram, skin);
  pen.form(skin, fruit.trace);
  if (fruit.skin && pen.pixel > 28) pen.clip(fruit.trace, () => fruit.skin?.(pen, tram, skin));
  pen.disc(withAlpha(white, 0.4), fruit.face[0] - 0.27, fruit.face[1] - 0.17, 0.05, 0.1, 0.5);
  fruit.after?.(pen, tram, skin);
  smallFace(pen, skin, fruit.face[0], fruit.face[1] - 0.03, fruit.gap, mood, 1.3);
  if (hatted) {
    const hat = (['cap', 'top', 'straw', 'bobble', 'bow', 'band'] as const)[wrap(at, 6)];
    const size = fruit.cap * (hat === 'top' ? 0.82 : 1.02);
    pen.at(fruit.face[0], fruit.top + size * 0.62, size, (p) => drawHat(p, hat, distinct(skin, [...turned(accents, at), white, look.ink], 90), true), 0, false, 0.09);
  }
  const color = distinct(skin, [...turned(accents, at * 3 + 1), white, look.ink], 80);
  if (errand === 'paper') {
    newspaper(pen, tram, 0, 0.38, at);
    for (const s of [-1, 1]) pen.ball(deep(look, skin, 0.22), s * 0.41, 0.42, 0.06);
  } else if (errand === 'cup') {
    arm([side * 0.42, 0.2], [side * 0.24, 0.4], side);
    pen.poly(white, [[side * 0.2 - 0.11, 0.2], [side * 0.2 + 0.11, 0.2], [side * 0.2 + 0.08, 0.54], [side * 0.2 - 0.08, 0.54]]);
    pen.flat(color, side * 0.2 - 0.095, 0.3, 0.19, 0.11);
    pen.box(deep(look, color, 0.2), side * 0.2 - 0.13, 0.15, 0.26, 0.07, 0.02);
    pen.ball(deep(look, skin, 0.22), side * 0.3, 0.38, 0.06);
  } else if (errand === 'bag') {
    arm([-side * 0.42, 0.14], [-side * 0.14, 0.24], -side);
    pen.arc(tram.wood, 0.045, -side * 0.1, 0.27, 0.1, Math.PI, TAU);
    pen.box(color, -side * 0.1 - 0.24, 0.25, 0.48, 0.34, 0.05);
    pen.line(deep(look, color, 0.5), 0.025, [-side * 0.1 - 0.22, 0.38], [-side * 0.1 + 0.22, 0.38]);
    pen.flat(white, -side * 0.1 - 0.04, 0.34, 0.08, 0.09);
  } else if (errand === 'phone') {
    arm([side * 0.42, 0.2], [side * 0.22, 0.44], side);
    pen.box(look.ink, side * 0.14 - 0.09, 0.22, 0.18, 0.3, 0.03);
    pen.flat(lerpColor(color, white, 0.5), side * 0.14 - 0.065, 0.25, 0.13, 0.22);
  }
}

/** Two bananas under one umbrella */
function bananas(pen: Pen, tram: Tram, skin: string, at: number) {
  const { look, white, accents } = tram;
  for (const s of [-1, 1]) {
    const tone = s < 0 ? skin : light(look, skin, 0.3);
    pen.limb(tone, [[s * 0.32, -0.64], [s * 0.3, -0.36], [s * 0.2, 0.02], [s * 0.26, 0.5]], [0.05, 0.14, 0.21, 0.12]);
    pen.limb(look.ink, [[s * 0.325, -0.68], [s * 0.325, -0.62]], [0.045, 0.045], 0);
    pen.curve(deep(look, tone, 0.35), 0.026, [[s * 0.4, -0.4], [s * 0.35, -0.02], [s * 0.36, 0.4]]);
    smallFace(pen, tone, s * 0.22, -0.1, 0.08, s < 0 ? 'smile' : 'shut', 1.15);
  }
  const color = distinct(skin, [...turned(accents, at), white], 90);
  pen.line(tram.wood, 0.05, [0, -1.1], [0, 0.24]);
  const dome = (c: Ctx) => {
    c.moveTo(-0.72, -0.66);
    c.bezierCurveTo(-0.62, -1.3, 0.62, -1.3, 0.72, -0.66);
    for (const x of [0.48, 0, -0.48]) c.quadraticCurveTo(x, -0.86, x - 0.24, -0.66);
    c.closePath();
  };
  pen.form(color, dome);
  pen.clip(dome, () => {
    pen.facet(white, [0, -1.2], [-0.24, -0.6], [-0.48, -0.6]);
    pen.facet(white, [0, -1.2], [0.24, -0.6], [0.48, -0.6]);
  });
  for (const s of [-1, 1]) pen.limb(deep(look, skin, 0.2), [[s * 0.2, 0.18], [0, 0.12]], [0.04, 0.05]);
}

/** The melon needs two places and has paid for both */
function melon(pen: Pen, tram: Tram, at: number, behind: string) {
  const { look, white, accents, leaf } = tram;
  const skin = distinct(behind, [near(look, 130, 0.5), light(look, leaf, 0.35), look.pale], 45);
  const body = (c: Ctx) => c.ellipse(0, 0, 0.93, 0.72, 0, 0, TAU);
  pen.form(skin, body);
  pen.clip(body, () => {
    for (const x of [-0.78, -0.42, 0.42, 0.78]) pen.stroke(deep(look, skin, 0.42), 0.12, (c) => {
      c.moveTo(x * 0.3, -0.74);
      for (let k = 1; k <= 8; k++) c.lineTo(x * Math.sin((k / 8) * Math.PI) * 1.05 + (k % 2 ? 0.04 : -0.04), -0.74 + k * 0.185);
    });
  });
  pen.disc(withAlpha(white, 0.35), -0.56, -0.36, 0.07, 0.14, 0.7);
  smallFace(pen, skin, 0, -0.06, 0.17, 'smile', 1.7);
  pen.at(0, -0.42, 0.34, (p) => drawHat(p, 'cap', distinct(skin, [...turned(accents, at), white], 90), true), 0, false, 0.08);
  for (const s of [-1, 1]) {
    pen.limb(deep(look, skin, 0.3), [[s * 0.8, 0.2], [s * 0.42, 0.3]], [0.055, 0.05]);
    pen.at(s * 0.4, 0.12, 1, (p) => {
      p.box(white, -0.15, -0.12, 0.3, 0.2, 0.02);
      p.disc(accents[wrap(at + 1, accents.length)], 0, -0.02, 0.05);
      for (const x of [-0.1, 0.1]) p.line(lerpColor(white, look.ink, 0.5), 0.02, [x, -0.07], [x, 0.03]);
    }, s * 0.2);
    pen.ball(deep(look, skin, 0.3), s * 0.4, 0.25, 0.07);
  }
}

const SPACING = 0.94;
const SLOTS = 5;
const TIER = 0.86;
const ERRANDS: readonly Errand[] = ['paper', 'cup', 'bag', 'doze', 'phone', 'paper', 'bag'];

// scheme-mode: semantic
export const fruitCrateCommuters: PatternGenerator = {
  name: 'fruit-crate-commuters',
  displayName: 'Fruit Crate Commuters',
  description:
    'The fruit goes to town packed in crates, and nobody has a seat: a pear reads over the shoulder of a plum, two bananas share an umbrella, and a melon has bought two tickets.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fruitSize = getParam(options, paramDefs, 'fruitSize');
    const fruitKinds = getParam(options, paramDefs, 'fruitKinds');
    const tiers = getParam(options, paramDefs, 'crateRows');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.15 * fruitSize, 38);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, FRUITS.length);
    const [shiftX, shiftY, hue, start] = rolls(forkRand(rand), 4);

    const tram: Tram = {
      look,
      wood: single ? lerpColor(ink, pale, 0.66) : near(look, 34, 0.64),
      dark: single ? lerpColor(ink, pale, night ? 0.06 : 0.16) : lerpColor(near(look, 24, 0.22), ink, 0.45),
      leaf: single ? lerpColor(ink, pale, 0.3) : near(look, 140, 0.36),
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.35),
      accents: turned(dyes(look, 0.52), hue * 8),
    };
    const { wood, dark, white, accents } = tram;
    const kinds = deck.filter((_, k) => k < fruitKinds).map((k) => FRUITS[k]);

    const crate = SLOTS * SPACING + 0.34;
    const front = 0.5;
    const high = front + 0.94 + tiers * TIER;
    const [sx, sy] = [shiftX * crate, shiftY * high];
    pen.flat(dark, -hx, -hy, hx * 2, hy * 2);
    for (const row of span(-hy, hy, high, sy, 1)) {
      const floor = sy + row * high;
      const lean = sx + wrap(row, 2) * crate * 0.45;
      const cols = span(-hx, hx, crate, lean, 1);
      // The back of the crates and the rail with its straps
      const back = lerpColor(dark, wood, 0.24);
      const top = floor - high;
      for (let k = 0; k < tiers + 1; k++) pen.flat(back, -hx, top + 0.42 + k * 0.62, hx * 2, 0.34);
      pen.flat(wood, -hx, top + 0.2, hx * 2, 0.075);
      for (const col of cols) {
        const left = lean + col * crate;
        if (!see(left + crate / 2, floor - high / 2, crate * 0.75)) continue;
        const own = rolls(place(col, row), 6);
        const base = col * 7 + row * 11 + Math.floor(start * 60);
        // One wide guest or pair in most crates
        const special = wrap(base, 3);
        const seat = 1 + Math.floor(own[0] * 3);
        for (let tier = tiers - 1; tier >= 0; tier--) {
          const odd = (tiers - 1 - tier) % 2;
          const y = floor - front - 0.45 - tier * TIER;
          const count = SLOTS - odd;
          const wide = tier === 0 && special === 0;
          for (let slot = 0; slot < count; slot++) {
            const x = left + 0.17 + (slot + 0.5 + odd * 0.5) * SPACING;
            if (!see(x, y, 1.3)) continue;
            const mine = rolls(place(col, row, tier, slot), 6);
            const at = base + slot * 3 + tier * 5;
            if (wide && (slot === seat || slot === seat + 1)) {
              if (slot === seat) pen.at(x + SPACING / 2, y - 0.1, 1, (p) => melon(p, tram, at, dark), (mine[0] - 0.5) * 0.08);
              continue;
            }
            const tilt = (mine[0] - 0.5) * 0.2;
            const lift = (mine[1] - 0.5) * 0.12;
            if (special === 1 && tier === 0 && slot === seat) {
              pen.at(x, y + lift - 0.04, 1, (p) => bananas(p, tram, skinOf(tram, { hue: 52, level: 0.8 }, dark), at));
              continue;
            }
            const fruit = kinds[wrap(base + slot + tier * 3, kinds.length)];
            const skin = skinOf(tram, fruit, dark);
            const errand: Errand = tier === tiers - 1 && mine[2] < 0.4 ? 'strap' : tier > 0 ? 'peek' : ERRANDS[wrap(at + slot, ERRANDS.length)];
            const mood: Mien = errand === 'doze' ? 'sleep' : errand === 'peek' ? (mine[3] < 0.35 ? 'open' : mine[3] < 0.8 ? 'smile' : 'worried') : (['smile', 'puff', 'smile', 'laugh', 'worried', 'angry'] as const)[Math.floor(mine[3] * 6)];
            if (errand === 'strap') {
              // A loop of the rail comes down to the hand
              const side = wrap(at, 2) ? 1 : -1;
              const [hand, bar] = [x + side * 0.46, y + lift - 1.0];
              pen.line(white, 0.04, [hand, top + 0.24], [hand, bar - 0.12]);
              pen.stroke(white, 0.05, (c) => c.arc(hand, bar - 0.03, 0.1, 0, TAU));
            }
            pen.at(x, y + lift, 1.06, (p) => commuter(p, tram, fruit, skin, errand, at, mine[4] < (tier > 0 ? 0.3 : 0.55), mood), tilt);
          }
        }
        // Loose straps
        for (let k = 0; k < 3; k++) {
          const x = left + (k + 0.3 + own[1] * 0.4) * (crate / 3);
          if (own[2 + k] > 0.55) continue;
          pen.line(white, 0.04, [x, top + 0.24], [x + 0.02, top + 0.36]);
          pen.stroke(white, 0.05, (c) => c.arc(x + 0.02, top + 0.46, 0.1, 0, TAU));
        }
        // The front of the crate with its label
        pen.flat(deep(look, wood, 0.62), left + 0.03, floor - front + 0.04, crate - 0.06, front - 0.06);
        for (const [k, y] of [0, 0.26].entries()) {
          const tone = k ? deep(look, wood, 0.1) : wood;
          pen.box(tone, left + 0.03, floor - front + y, crate - 0.06, 0.22, 0.02);
          for (const g of [0.3, 0.68]) pen.line(deep(look, wood, 0.24), 0.016, [left + 0.5 + own[3] * 0.6 + g, floor - front + y + 0.22 * g], [left + crate * (0.5 + g * 0.55), floor - front + y + 0.22 * g]);
        }
        for (const x of [left + 0.03, left + crate - 0.27]) {
          pen.box(light(look, wood, 0.14), x, top + 0.14, 0.24, high - 0.18, 0.03);
          for (const y of [0.11, 0.37]) pen.disc(deep(look, wood, 0.5), x + 0.12, floor - front + y, 0.03);
        }
        const mark = accents[wrap(base, accents.length)];
        pen.at(left + crate * (0.36 + own[5] * 0.28), floor - front + 0.24, 0.9, (p) => {
          p.ball(white, 0, 0, 0.42, 0.24);
          p.ball(mark, 0, 0, 0.35, 0.18, 0, 0);
          for (const s of [-1, 1]) p.poly(white, [[s * 0.04, 0], [s * 0.17, -0.08], [s * 0.17, -0.035], [s * 0.28, -0.035], [s * 0.28, 0.035], [s * 0.17, 0.035], [s * 0.17, 0.08]], 0);
        });
      }
    }
    ctx.restore();
  },
};
