import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waterShare', label: 'Water Share', min: 0.25, max: 0.75, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'ducklings', label: 'Ducklings', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];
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

// ── This pattern ─────────

interface Bath {
  look: Look;
  down: string;
  beak: string;
  white: string;
  water: string;
  foam: string;
  cloths: readonly string[];
}

interface Duck {
  mood?: Mien;
  /** Height of the wing, 0 is folded */
  wing?: number;
  /** Sits in the water: feet and belly do not show */
  swims?: boolean;
  color?: string;
  hat?: Hat;
  hatColor?: string;
  /** Without a neck and with a shine, made of rubber */
  rubber?: boolean;
}

/** A round duckling, 0.62 high, that looks to the right. Stands on y = 0. */
function duckling(pen: Pen, { look, down, beak, foam, white }: Bath, { mood = 'smile', wing = 0, swims = false, color = down, hat, hatColor, rubber = false }: Duck = {}) {
  if (!swims) for (const x of [-0.07, 0.08]) {
    pen.line(beak, 0.035, [x, -0.1], [x, -0.02]);
    pen.poly(beak, [[x - 0.03, -0.03], [x + 0.1, 0], [x - 0.04, 0.012]], 0.01);
  }
  const body: Dot[] = [[-0.33, -0.36], [-0.2, -0.3], [0.06, -0.33], [0.2, -0.24], [0.16, -0.09], [-0.03, -0.04], [-0.22, -0.1]];
  const trace = (c: Ctx) => traceSmooth(c, body);
  pen.form(color, trace);
  if (wing > 0) pen.blob(deep(look, color, 0.12), [[-0.02, -0.24], [-0.1, -0.3 - wing * 0.2], [-0.26, -0.34 - wing * 0.26], [-0.2, -0.22]]);
  else pen.blob(deep(look, color, 0.12), [[0.04, -0.25], [-0.08, -0.13], [-0.24, -0.19], [-0.12, -0.27]]);
  pen.at(0.1, -0.45, 0.17, (h) => {
    h.ball(color, 0, 0, 1);
    if (!rubber) for (const k of [-0.2, 0.1]) h.line(deep(look, color, 0.3), 0.12, [k * 0.4, -0.95], [k * 2 - 0.1, -1.35]);
    h.blob(beak, [[0.62, 0.02], [1.1, 0.02], [1.6, 0.26], [1.1, 0.42], [0.62, 0.42]]);
    if (mood === 'open' || mood === 'laugh') h.blob(deep(look, beak, 0.3), [[0.7, 0.4], [1.2, 0.42], [1.1, 0.74], [0.72, 0.62]]);
    const line = distinct(color, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') h.arc(line, 0.14, 0.36, -0.04, 0.2, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? 3 : TAU);
    else h.disc(line, 0.36, -0.12, 0.15, 0.19);
    if (mood === 'angry') h.line(line, 0.13, [0.1, -0.5], [0.62, -0.32]);
    if (mood === 'worried') h.line(line, 0.12, [0.1, -0.42], [0.55, -0.56]);
    h.disc(withAlpha(look.single ? line : near(look, 8, 0.56), look.single ? 0.15 : 0.45), 0.1, 0.34, 0.2, 0.14);
    if (rubber) h.disc(white, -0.38, -0.42, 0.2, 0.13, -0.6);
    if (hat) drawHat(h, hat, hatColor ?? white, true);
  }, 0, false, 0.1);
  if (swims) {
    pen.form(foam, (c) => c.ellipse(-0.05, -0.05, 0.31, 0.065, 0, 0, TAU), 0);
    pen.arc(foam, 0.022, -0.05, -0.16, 0.42, 0.5, 2.6);
  }
}

const ringsAt = (pen: Pen, color: string, x: number, y: number, r: number) => {
  for (const k of [1, 1.3]) pen.stroke(withAlpha(color, k > 1 ? 0.35 : 0.6), 0.045, (c) => c.ellipse(x, y, r * k, r * k * 0.62, 0, 0, TAU));
};

// scheme-mode: semantic
export const bathroomTileDucklings: PatternGenerator = {
  name: 'bathroom-tile-ducklings',
  displayName: 'Bathroom Tile Ducklings',
  description:
    'The ducklings have flooded the bathroom and think it went well. One slides on the soap, mother counts and gets eleven twice, a rubber duck is asked for directions, and the plug is being guarded.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const waterShare = getParam(options, paramDefs, 'waterShare');
    const ducklings = getParam(options, paramDefs, 'ducklings');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.258, 64);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.017);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 12);
    const [shiftX, shiftY, hue, phase, tilt, tint] = rolls(forkRand(rand), 6);

    const cloths = turned(dyes(look, 0.5), hue * 8);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
    const water = single ? lerpColor(ink, pale, 0.45) : near(look, 205, night ? 0.5 : 0.56);
    const floorHue = single ? ink : [near(look, 158, 0.46), near(look, 5, 0.5), near(look, 212, 0.36), near(look, 320, 0.44)][Math.floor(tint * 4)];
    const tiles = [lerpColor(white, bg, night ? 0.12 : 0.25), night ? lerpColor(floorHue, ink, 0.25) : floorHue];
    const bath: Bath = { look, down: single ? white : near(look, 48, 0.82), beak: single ? lerpColor(ink, pale, 0.62) : near(look, 24, 0.6), white, water, foam: lerpColor(water, white, 0.62), cloths };
    const { beak, foam } = bath;

    const tile = 0.46 * tileSize;
    const [ox, oy] = [shiftX * tile * 2, shiftY * tile * 2];
    const period = 3.3;
    const [slope, shore] = [(tilt - 0.5) * 0.7, phase * period];
    /** How far a place is inside the water; the floor is dry below zero */
    const depth = (x: number, y: number) => {
      const across = y + x * slope + shore + Math.sin(x * 1.25 + phase * 9) * 0.34 + Math.sin(x * 2.3 + phase * 4) * 0.12;
      const t = wrap(across, period) / period;
      return (waterShare / 2 - Math.abs(t - 0.5)) * period;
    };
    pen.flat(tiles[0], -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy, tile, oy, 0)) for (const i of span(-hx, hx, tile, ox, 0)) if (wrap(i + j, 2)) pen.flat(tiles[1], ox + i * tile, oy + j * tile, tile + 0.002, tile + 0.002);

    // The water lies on the floor in long waves; the check shows through
    const shoreLine = (n: number, side: number): Dot[] => Array.from({ length: Math.ceil((hx * 2 + 1.2) / 0.18) + 1 }, (_, k): Dot => {
      const x = -hx - 0.6 + k * 0.18;
      const wave = x * slope + shore + Math.sin(x * 1.25 + phase * 9) * 0.34 + Math.sin(x * 2.3 + phase * 4) * 0.12;
      return [x, (n + 0.5 + (side * waterShare) / 2) * period - wave];
    });
    const lift = (hx * Math.abs(slope) + 1.2) / period;
    for (let n = Math.floor((-hy + shore) / period - lift) - 1; n <= (hy + shore) / period + lift + 1; n++) {
      const [upper, lower] = [shoreLine(n, -1), shoreLine(n, 1)];
      if (upper.every(([, y]) => y > hy + 0.3) || lower.every(([, y]) => y < -hy - 0.3)) continue;
      pen.poly(withAlpha(water, single ? 0.62 : 0.72), [...upper, ...[...lower].reverse()], 0);
      for (const [edge, side] of [[upper, 1], [lower, -1]] as const) {
        pen.curve(withAlpha(ink, 0.22), 0.05, edge.map(([x, y]): Dot => [x, y - side * 0.05]));
        pen.curve(white, 0.075, edge);
        pen.curve(withAlpha(foam, 0.8), 0.035, edge.map(([x, y]): Dot => [x, y + side * 0.15]));
      }
    }

    const cell = 1.24;
    const [sx, sy] = [shiftY * cell, shiftX * cell];
    for (const j of span(-hy, hy, cell, sy, 1)) for (const i of span(-hx, hx, cell, sx, 1)) {
      const [x, y] = [sx + (i + wrap(j, 2) * 0.5) * cell, sy + j * cell + 0.16];
      if (depth(x, y) > 0.25 && see(x, y, 0.8)) ringsAt(pen, foam, x, y, 0.46);
    }
    for (const j of span(-hy, hy, cell, sy, 1)) for (const i of span(-hx, hx, cell, sx, 1)) {
      const own = rolls(place(i, j), 9);
      const x = sx + (i + wrap(j, 2) * 0.5 + (own[0] - 0.5) * 0.16) * cell;
      const y = sy + (j + (own[1] - 0.5) * 0.16) * cell;
      if (!see(x, y, 1)) continue;
      const wet = depth(x, y) > 0.05;
      const what = dealt(deck, i + j * 5);
      const color = cloths[wrap(i + j * 2, cloths.length)];
      const other = cloths[wrap(i + j * 2 + 1, cloths.length)];
      const here = own[2] < ducklings;
      const moods: readonly Mien[] = ['smile', 'laugh', 'open', 'shut'];
      const duck = (p: Pen, dx: number, dy: number, size: number, k: number, form: Duck = {}, flip = false) => {
        if (own[wrap(k + 2, 9)] >= ducklings) return;
        const swims = form.swims ?? depth(x + dx, y + dy) > 0;
        if (!swims) p.disc(withAlpha(ink, 0.18), dx, dy, 0.26 * size, 0.05 * size);
        p.at(dx, dy, size, (q) => duckling(q, bath, { mood: pick(moods, own[wrap(k + 5, 9)]), swims, ...form }), 0, flip);
      };
      const flip = own[3] < 0.5;
      pen.at(x, y, 1, (p) => {
        if (what === 0) {
          // Slides on the soap
          for (const k of [-1, 0, 1]) p.line(white, 0.04, [-0.9 + Math.abs(k) * 0.1, k * 0.11 + 0.06], [-0.44, k * 0.11 + 0.04]);
          p.box(deep(look, near(look, 340, 0.72), 0.12), -0.36, 0.02, 0.72, 0.24, 0.1);
          p.box(near(look, 340, 0.72), -0.36, -0.06, 0.72, 0.24, 0.1);
          p.stroke(withAlpha(ink, 0.35), 0.02, (c) => c.roundRect(-0.26, 0, 0.52, 0.12, 0.05));
          for (const [bx, by, r] of [[0.46, -0.1, 0.07], [0.52, 0.08, 0.05], [-0.42, -0.14, 0.05]]) p.ball(white, bx, by, r);
          duck(p, 0, 0.05, 1, 0, { mood: 'laugh', wing: 1, swims: false });
        } else if (what === 1) {
          // Mother counts
          p.at(-0.12, 0.3, 1.55, (q) => duckling(q, bath, { color: white, mood: 'worried', swims: wet, wing: 0.6, hat: 'scarf', hatColor: color }));
          p.box(white, 0.3, -0.62, 0.44, 0.4, 0.05);
          p.facet(white, [0.34, -0.24], [0.46, -0.24], [0.28, -0.1]);
          for (const row of [0, 1]) for (let k = 0; k < 5; k++) p.line(ink, 0.024, [0.37 + k * 0.06, -0.56 + row * 0.16], [0.37 + k * 0.06, -0.46 + row * 0.16]);
          for (const row of [0, 1]) p.line(cloths[0], 0.024, [0.34, -0.46 + row * 0.16], [0.68, -0.57 + row * 0.16]);
          duck(p, 0.52, 0.36, 0.66, 1);
        } else if (what === 2) {
          // The rubber duck knows nothing
          p.at(0.24, 0.24, 1.42, (q) => duckling(q, bath, { color: single ? white : near(look, 44, 0.72), rubber: true, swims: wet, mood: 'smile' }), 0, true);
          duck(p, -0.46, 0.32, 0.8, 0, { mood: 'open', wing: 1 });
          p.poly(white, [[-0.72, -0.24], [-0.5, -0.3], [-0.5, -0.06], [-0.72, 0]], 0.012);
          p.curve(cloths[0], 0.022, [[-0.69, -0.06], [-0.62, -0.18], [-0.58, -0.1], [-0.53, -0.22]]);
        } else if (what === 3) {
          // The plug and its guards
          p.curve(deep(look, lerpColor(ink, pale, 0.6), 0.3), 0.045, [[0.02, -0.06], [0.24, -0.3], [0.5, -0.24], [0.8, -0.5]]);
          for (let k = 0; k < 7; k++) p.ball(lerpColor(ink, pale, 0.8), 0.14 + k * 0.08, [-0.2, -0.27, -0.29, -0.27, -0.25, -0.26, -0.33][k], 0.026);
          p.ball(lerpColor(ink, pale, 0.3), 0, 0, 0.32, 0.23);
          p.ball(lerpColor(ink, pale, 0.42), 0, -0.05, 0.24, 0.16);
          p.stroke(white, 0.035, (c) => c.arc(0, -0.1, 0.07, 0, TAU));
          duck(p, -0.44, 0.2, 0.86, 0, { mood: 'angry', hat: 'helmet', hatColor: lerpColor(ink, pale, 0.72) }, true);
          duck(p, 0.42, 0.24, 0.86, 1, { mood: 'angry', hat: 'helmet', hatColor: lerpColor(ink, pale, 0.72) });
        } else if (what === 4) {
          // The bath mat with a cloth check of its own
          p.at(0, 0, 1, (q) => {
            for (let k = 0; k < 12; k++) for (const s of [-1, 1]) q.line(white, 0.03, [s * 0.52, -0.33 + k * 0.06], [s * 0.6, -0.33 + k * 0.06]);
            q.box(color, -0.53, -0.36, 1.06, 0.72, 0.05);
            q.stroke(white, 0.05, (c) => c.roundRect(-0.44, -0.27, 0.88, 0.54, 0.04));
          }, (own[4] - 0.5) * 0.5);
          duck(p, -0.2, 0.12, 0.9, 0, { swims: false, mood: 'sleep' });
          duck(p, 0.28, 0.24, 0.76, 1, { swims: false }, true);
        } else if (what === 5) {
          // A slipper goes to sea
          p.blob(deep(look, other, 0.25), [[-0.52, 0.02], [-0.3, -0.06], [0.3, -0.1], [0.56, 0.04], [0.42, 0.24], [-0.36, 0.26]]);
          duck(p, -0.2, 0.14, 0.88, 0, { swims: false, mood: 'smile', hat: 'cap', hatColor: white });
          p.blob(other, [[0.0, 0.26], [-0.06, 0.02], [0.14, -0.14], [0.44, -0.1], [0.6, 0.1], [0.44, 0.27]]);
          p.ball(white, 0.2, 0, 0.09);
        } else if (what === 6 || what === 11) {
          // A tub with company
          const long = 0.62;
          for (const s of [-1, 1]) p.ball(near(look, 44, 0.7), s * 0.42, 0.36, 0.075, 0.09);
          p.form(lerpColor(water, white, 0.4), (c) => c.ellipse(0, -0.1, long, 0.17, 0, 0, TAU));
          duck(p, -0.26, 0.06, 0.8, 0, { swims: true });
          duck(p, 0.2, 0.06, 0.8, 1, { swims: true, mood: 'laugh', wing: 1 }, true);
          p.form(white, (c) => {
            c.moveTo(-long - 0.04, -0.1);
            c.quadraticCurveTo(0, 0.13, long + 0.04, -0.1);
            c.bezierCurveTo(long, 0.24, long * 0.8, 0.38, long * 0.5, 0.38);
            c.lineTo(-long * 0.5, 0.38);
            c.bezierCurveTo(-long * 0.8, 0.38, -long, 0.24, -long - 0.04, -0.1);
          });
          p.stroke(color, 0.07, (c) => {
            c.moveTo(-long + 0.05, 0.1);
            c.quadraticCurveTo(0, 0.28, long - 0.05, 0.1);
          });
        } else if (what === 7) {
          // Three in a row, the last one with a ring
          for (const k of [0, 1, 2]) duck(p, 0.42 - k * 0.42, 0.18 - Math.abs(k - 1) * 0.1, 0.74, k);
          if (here) {
            p.ball(color, -0.45, 0.02, 0.19, 0.07);
            for (const s of [-1, 0, 1]) p.disc(white, -0.45 + s * 0.12, 0.03, 0.035, 0.05);
          }
        } else if (what === 8) {
          // A shampoo bottle on its way
          p.at(0.26, 0, 1, (q) => {
            q.box(other, -0.17, -0.34, 0.34, 0.58, 0.08);
            q.box(white, -0.08, -0.47, 0.16, 0.13, 0.03);
            q.disc(white, 0, -0.04, 0.11);
            q.disc(color, 0, -0.04, 0.055);
          }, 0.9 + own[4] * 0.6);
          duck(p, -0.34, 0.26, 0.92, 0, { mood: 'puff', wing: 0.4 });
        } else if (what === 9) {
          // Foam with somebody in it
          duck(p, 0, 0.02, 1, 0, { swims: false, mood: 'laugh' });
          p.form(white, (c) => {
            for (const [fx, fy, r] of [[-0.36, 0.06, 0.16], [-0.16, -0.02, 0.17], [0.08, 0, 0.16], [0.3, 0.06, 0.17], [0.1, 0.14, 0.18], [-0.18, 0.15, 0.17]]) {
              c.moveTo(fx + r, fy);
              c.arc(fx, fy, r, 0, TAU);
            }
          });
          p.form(white, (c) => {
            for (const [fx, fy, r] of [[-0.36, 0.06, 0.16], [-0.16, -0.02, 0.17], [0.08, 0, 0.16], [0.3, 0.06, 0.17], [0.1, 0.14, 0.18], [-0.18, 0.15, 0.17]]) {
              c.moveTo(fx + r, fy);
              c.arc(fx, fy, r, 0, TAU);
            }
          }, 0);
          for (const [fx, fy] of [[-0.3, 0.08], [0.02, 0.1], [0.28, 0.06]]) p.arc(withAlpha(ink, 0.25), 0.02, fx, fy, 0.09, 3.4, 4.9);
          p.ball(lerpColor(water, white, 0.5), 0.36, -0.36, 0.08);
          if (here) p.at(0.1, -0.64, 0.9, (q) => q.form(white, (c) => c.ellipse(0, 0, 0.12, 0.07, 0, 0, TAU)));
        } else {
          // A brush as a raft
          p.box(near(look, 30, 0.5), -0.56, 0.02, 1.12, 0.18, 0.09);
          for (let k = 0; k < 9; k++) p.line(white, 0.03, [-0.42 + k * 0.085, 0.18], [-0.44 + k * 0.09, 0.32]);
          duck(p, -0.24, 0.06, 0.84, 0, { swims: false, mood: 'open', wing: 0.5 });
          duck(p, 0.22, 0.06, 0.74, 1, { swims: false });
          p.line(beak, 0.03, [0.52, 0.3], [0.44, -0.42]);
        }
      }, 0, flip && what !== 1);
    }
    ctx.restore();
  },
};
