import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'seedSize', label: 'Seed Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'seedKinds', label: 'Seed Kinds', min: 4, max: 11, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'dreams', label: 'Dreams', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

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

interface Garden {
  look: Look;
  white: string;
  soil: string;
  leaf: string;
  petals: readonly string[];
}

type Coating = (pen: Pen, dark: string, light: string) => void;
interface Seed {
  hue: number;
  level: number;
  trace: (c: Ctx) => void;
  /** Coat inside the outline */
  coat: Coating;
  /** Room for the face */
  face: number;
}
const egg = (rx: number, top: number, bottom: number, shoulder = 0.7) => smooth([[0, -top], [rx * shoulder, -top * 0.62], [rx, bottom * 0.2], [rx * 0.72, bottom * 0.76], [0, bottom], [-rx * 0.72, bottom * 0.76], [-rx, bottom * 0.2], [-rx * shoulder, -top * 0.62]]);
/** Everything fits a circle with a radius of one and stands on its broad end */
const SEEDS: readonly Seed[] = [
  {
    // Sunflower: stripes to the tip
    hue: 220, level: 0.2, face: 0.32, trace: egg(0.66, 1, 0.92, 0.58),
    coat: (pen, _, light2) => {
      for (const x of [-0.5, -0.22, 0.22, 0.5]) pen.limb(light2, [[x * 0.1, -1], [x, 0], [x * 0.75, 0.95]], [0.02, 0.085, 0.04], 0);
    },
  },
  {
    // Bean with a scar
    hue: 8, level: 0.42, face: 0.02, trace: smooth([[-0.2, -0.94], [0.36, -0.84], [0.66, -0.3], [0.62, 0.34], [0.24, 0.88], [-0.34, 0.86], [-0.58, 0.46], [-0.38, 0], [-0.62, -0.5]]),
    coat: (pen, dark, light2) => {
      pen.limb(light2, [[-0.5, -0.4], [-0.32, 0], [-0.5, 0.4]], [0.03, 0.07, 0.03], 0);
      for (const [x, y, r] of [[0.3, -0.6, 0.12], [0.5, -0.1, 0.09], [0.1, 0.68, 0.12], [0.46, 0.4, 0.08], [-0.1, -0.76, 0.08]]) pen.disc(dark, x, y, r, r * 0.8, 0.5);
    },
  },
  {
    // Pea with folds
    hue: 100, level: 0.66, face: 0.02, trace: (c) => c.arc(0, 0, 0.84, 0, TAU),
    coat: (pen, dark) => {
      for (const s of [-1, 1]) {
        pen.curve(dark, 0.055, [[s * 0.3, -0.84], [s * 0.42, -0.5], [s * 0.76, -0.3]]);
        pen.curve(dark, 0.055, [[s * 0.8, 0.26], [s * 0.4, 0.5], [s * 0.34, 0.84]]);
      }
      pen.curve(dark, 0.055, [[-0.1, 0.8], [0, 0.56], [0.12, 0.8]]);
    },
  },
  {
    // Pumpkin: pale with a rim
    hue: 44, level: 0.88, face: 0.1, trace: egg(0.72, 1, 0.9, 0.52),
    coat: (pen, dark) => pen.stroke(dark, 0.09, (c) => egg(0.56, 0.78, 0.74, 0.52)(c)),
  },
  {
    // Maize
    hue: 42, level: 0.7, face: 0.1, trace: smooth([[0, -0.98], [0.34, -0.72], [0.74, 0.16], [0.7, 0.74], [0.26, 0.84], [0, 0.74], [-0.26, 0.84], [-0.7, 0.74], [-0.74, 0.16], [-0.34, -0.72]]),
    coat: (pen, _, light2) => {
      pen.blob(light2, [[0, -1.1], [0.34, -0.72], [0.36, -0.44], [0, -0.3], [-0.36, -0.44], [-0.34, -0.72]], 0);
      pen.disc(light2, 0, 0.92, 0.46, 0.24);
    },
  },
  {
    // Coffee
    hue: 22, level: 0.32, face: 0.34, trace: (c) => c.ellipse(0, 0, 0.72, 0.9, 0, 0, TAU),
    coat: (pen, dark) => pen.curve(dark, 0.12, [[0.06, -0.95], [-0.12, -0.6], [0.1, -0.28], [-0.02, 0]]),
  },
  {
    // Ladybird poppy: dots in rows
    hue: 268, level: 0.4, face: 0.04, trace: smooth([[0.04, -0.92], [0.6, -0.66], [0.8, 0.02], [0.52, 0.66], [0, 0.84], [-0.56, 0.62], [-0.78, 0], [-0.46, -0.6]]),
    coat: (pen, _, light2) => {
      for (let k = 0; k < 13; k++) pen.disc(light2, ...polar(k % 2 ? 0.72 : 0.56, (k / 13) * TAU + 0.2), 0.075);
    },
  },
  {
    // Apple pip
    hue: 16, level: 0.42, face: 0.26, trace: egg(0.62, 1, 0.8, 0.44),
    coat: (pen, dark, light2) => {
      pen.disc(dark, 0, -1, 0.3, 0.4);
      pen.limb(light2, [[-0.42, -0.1], [-0.44, 0.3], [-0.26, 0.6]], [0.02, 0.06, 0.02], 0);
    },
  },
  {
    // Nasturtium: a ball of three with furrows
    hue: 30, level: 0.62, face: 0.04, trace: smooth([[0, -0.8], [0.36, -0.88], [0.7, -0.56], [0.86, 0], [0.62, 0.56], [0.24, 0.84], [-0.24, 0.84], [-0.62, 0.56], [-0.86, 0], [-0.7, -0.56], [-0.36, -0.88]]),
    coat: (pen, dark) => {
      for (const s of [-1, 1]) for (const w of [0.34, 0.68]) pen.curve(dark, 0.06, [[s * w * 0.5, -0.9], [s * w * 1.12, -0.42], [s * (w + 0.3), 0.1], [s * w, 0.9]]);
    },
  },
  {
    // Maple with its wing
    hue: 130, level: 0.46, face: 0.34, trace: smooth([[-0.1, -1.04], [0.34, -0.98], [0.52, -0.6], [0.36, -0.06], [0.5, 0.36], [0.3, 0.8], [-0.12, 0.92], [-0.5, 0.7], [-0.56, 0.26], [-0.3, -0.1], [-0.36, -0.7]]),
    coat: (pen, _, light2) => {
      for (const x of [-0.2, 0, 0.2]) pen.curve(light2, 0.055, [[x * 0.6 - 0.02, 0], [x, -0.5], [x * 1.4 + 0.08, -1]]);
    },
  },
  {
    // Buckwheat with three edges
    hue: 340, level: 0.44, face: 0.24, trace: smooth([[0, -1.02], [0.3, -0.6], [0.8, 0.44], [0.62, 0.72], [0, 0.78], [-0.62, 0.72], [-0.8, 0.44], [-0.3, -0.6]]),
    coat: (pen, dark, light2) => {
      pen.facet(dark, [0, -1.1], [0.26, -0.3], [0.62, 0.8], [1, 0.9], [1, 0]);
      pen.limb(light2, [[0, -0.98], [-0.22, -0.4], [-0.56, 0.46]], [0.01, 0.045, 0.02], 0);
    },
  },
];

/** What a seed will be; each fits a circle with a radius of one */
const DREAMS: readonly ((pen: Pen, garden: Garden, tone: string) => void)[] = [
  // Sunflower
  (pen, { leaf, look }, tone) => {
    pen.limb(leaf, [[0, 0.1], [0.04, 0.9]], [0.06, 0.06]);
    pen.limb(leaf, [[0.04, 0.78], [0.3, 0.56], [0.56, 0.54]], [0.02, 0.12, 0.02]);
    for (let k = 0; k < 13; k++) pen.at(0, -0.18, 1, (p) => p.limb(tone, [[0, -0.3], [0, -0.48], [0, -0.68]], [0.06, 0.1, 0.02], 0.03), (k / 13) * TAU);
    pen.ball(deep(look, near(look, 24, 0.36), 0.2), 0, -0.18, 0.34);
  },
  // Pumpkin
  (pen, { leaf, look }, tone) => {
    pen.limb(leaf, [[0, -0.4], [0.06, -0.62], [0.24, -0.7]], [0.08, 0.06, 0.05]);
    for (const x of [-0.42, 0.42, -0.2, 0.2, 0]) pen.ball(x === 0 ? light(look, tone, 0.16) : tone, x, 0.1, 0.3, 0.48);
  },
  // Tulip
  (pen, { leaf }, tone) => {
    pen.limb(leaf, [[0, 0], [0, 0.9]], [0.055, 0.055]);
    for (const s of [-1, 1]) pen.limb(leaf, [[0, 0.88], [s * 0.34, 0.5], [s * 0.36, 0.06]], [0.05, 0.12, 0.02]);
    pen.poly(tone, [[-0.4, -0.72], [-0.2, -0.42], [0, -0.78], [0.2, -0.42], [0.4, -0.72], [0.4, -0.18], [0.18, 0.1], [-0.18, 0.1], [-0.4, -0.18]]);
  },
  // Peas, only peas
  (pen, { leaf, look }) => {
    pen.blob(leaf, [[-0.88, -0.3], [-0.3, -0.12], [0.3, -0.12], [0.88, -0.34], [0.52, 0.32], [0, 0.46], [-0.52, 0.32]]);
    for (const [x, y] of [[-0.42, 0.04], [0, 0.14], [0.42, 0.04]]) pen.ball(light(look, leaf, 0.45), x, y, 0.21);
  },
  // Carrot
  (pen, { leaf, look }, tone) => {
    for (const s of [-1, 0, 1]) pen.limb(leaf, [[0, -0.3], [s * 0.18, -0.6], [s * 0.36, -0.86]], [0.05, 0.1, 0.03]);
    pen.poly(tone, [[-0.3, -0.34], [0, -0.44], [0.3, -0.34], [0.06, 0.88], [-0.06, 0.88]]);
    for (const [x, y] of [[-0.14, -0.06], [0.08, 0.2], [-0.04, 0.46]]) pen.line(deep(look, tone, 0.4), 0.05, [x - 0.08, y], [x + 0.08, y]);
  },
  // Daisy
  (pen, { white, look }) => {
    for (let k = 0; k < 9; k++) pen.at(0, 0, 1, (p) => p.ball(white, 0, -0.52, 0.17, 0.3), (k / 9) * TAU);
    pen.ball(near(look, 46, 0.7), 0, 0, 0.27);
  },
  // Tomato
  (pen, { leaf }, tone) => {
    pen.ball(tone, 0, 0.1, 0.64, 0.56);
    pen.poly(leaf, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 0.12 : 0.4, (k / 10) * TAU, 0, -0.38)));
  },
  // A whole tree
  (pen, { leaf, look }, tone) => {
    pen.limb(near(look, 26, 0.4), [[0, 0.84], [0, 0.1]], [0.12, 0.08]);
    for (const [x, y, r] of [[-0.34, 0, 0.34], [0.34, 0, 0.34], [0, -0.32, 0.44]]) pen.ball(leaf, x, y, r);
    for (const [x, y] of [[-0.36, 0], [0.32, 0.04], [0, -0.4], [0.1, 0.02]]) pen.disc(tone, x, y, 0.09);
  },
];

interface Berth {
  x: number;
  y: number;
  r: number;
  turn: number;
  at: number;
  kind: number;
  rand: Rand;
  pebble: boolean;
  dreams: boolean;
}

// scheme-mode: semantic
export const seedPacketDreamers: PatternGenerator = {
  name: 'seed-packet-dreamers',
  displayName: 'Seed Packet Dreamers',
  description:
    'In the packet the seeds lie close and dream of what they will be: one is a sunflower already in his mind, one is only peas, and a pebble hopes not to be found out.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seedSize = getParam(options, paramDefs, 'seedSize');
    const kindCount = Math.round(getParam(options, paramDefs, 'seedKinds'));
    // Steps through the kinds that give no neighbour the same kind
    const [across, down] = kindCount > 9 ? [4, 5] : kindCount > 6 ? [3, 1] : [1, 2];
    const dreams = getParam(options, paramDefs, 'dreams');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.1 * seedSize, 19);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.045);
    const place = forkPlaces(rand);
    const kinds = deckOf(rand, SEEDS.length);
    const wishes = deckOf(rand, DREAMS.length);
    const [shiftX, shiftY, hue, start] = rolls(forkRand(rand), 4);

    const petals = single ? [0.9, 0.5].map((by) => lerpColor(ink, pale, by)) : turned(look.brights.map((color) => toned(look, color, 0.52)), hue * 8);
    const garden: Garden = {
      look, petals,
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.4),
      soil: single ? lerpColor(ink, pale, 0.05) : lerpColor(near(look, 20, 0.16), ink, 0.5),
      leaf: single ? lerpColor(ink, pale, 0.42) : near(look, 130, 0.46),
    };
    const { white, soil } = garden;
    pen.flat(soil, -width / unit, -height / unit, (width / unit) * 2, (height / unit) * 2);

    // Rows of close berths, every one pushed a little
    const [stepX, stepY] = [1.62, 1.62];
    const [sx, sy] = [shiftX * stepX, shiftY * stepY * 2];
    const berth = (col: number, row: number): Berth => {
      const mine = place(col, row);
      const own = rolls(mine, 6);
      const at = col * 5 + row * 3 + Math.floor(start * 60);
      return {
        x: sx + (col + wrap(row, 2) / 2) * stepX + (own[0] - 0.5) * 0.24,
        y: sy + row * stepY + (own[1] - 0.5) * 0.24 + (wrap(col, 2) ? 0.16 : -0.16),
        r: 0.92 + own[2] * 0.14,
        turn: (own[3] - 0.5) * 1.5,
        at,
        rand: mine,
        pebble: wrap(at, 19) === 7,
        kind: col * across + row * down + (kindCount > 9 ? Math.floor(own[5] * 2) : 0) + Math.floor(start * 11),
        // A dream has a place of its own, never beside another
        dreams: wrap(col + row * 2 + Math.floor(start * 6), 6) === 0 && own[4] < 0.2 + dreams,
      };
    };
    const list = span(-hy, hy, stepY, sy, 1).flatMap((row) => span(-hx, hx, stepX, sx, 1).map((col) => berth(col, row)));
    for (const { x, y, r, turn, kind, rand: mine, pebble, dreams: empty } of list) {
      if (empty) continue;
      const moodRoll = mine();
      pen.at(x, y, r, (p) => {
        if (pebble) {
          // Holds its breath and has painted a stripe on
          const grey = distinct(soil, [lerpColor(ink, pale, 0.62), pale], 60);
          const stone = smooth([[-0.3, -0.72], [0.36, -0.68], [0.84, -0.2], [0.72, 0.5], [0.1, 0.74], [-0.62, 0.6], [-0.86, -0.06]]);
          p.form(grey, stone);
          p.clip(stone, () => {
            for (const [dx, dy] of [[0.5, -0.36], [0.6, 0.2], [-0.6, 0.36], [0.2, 0.6], [-0.5, -0.4]]) p.disc(deep(look, grey, 0.35), dx, dy, 0.05);
            p.disc(light(look, grey, 0.4), -0.34, -0.46, 0.24, 0.1, -0.3);
          });
          p.limb(garden.leaf, [[0.02, -0.68], [0.04, -0.86], [0.24, -0.98]], [0.03, 0.05, 0.02]);
          p.limb(garden.leaf, [[0.03, -0.84], [-0.16, -0.96]], [0.05, 0.02]);
          smallFace(p, grey, 0, 0, 0.26, 'worried', 2.7);
          return;
        }
        const seed = SEEDS[kinds[wrap(kind, kindCount)]];
        const tone = single ? lerpColor(ink, pale, 0.42 + (wrap(kind * 3, 5) / 5) * 0.55) : distinct(soil, [near(look, seed.hue, seed.level), light(look, near(look, seed.hue, seed.level), 0.35)], 62);
        const dark = deep(look, tone, 0.4);
        const pale2 = distinct(tone, [light(look, tone, 0.7), dark], 60);
        p.form(tone, seed.trace);
        p.clip(seed.trace, () => {
          seed.coat(p, dark, pale2);
          // The face lies on a clear patch
          p.disc(tone, 0, seed.face + 0.02, 0.42, 0.3);
        });
        p.disc(withAlpha(white, 0.4), -0.34, -0.36, 0.06, 0.14, 0.5);
        smallFace(p, tone, 0, seed.face, 0.22, moodRoll < 0.82 ? 'sleep' : moodRoll < 0.92 ? 'shut' : 'open', 2.5);
      }, turn, false, 0.045);
    }
    // Bubbles lead from a sleeper below to the dream
    for (const { x, y, r, turn, at, dreams: dreaming } of list) {
      if (!dreaming) continue;
      const side = turn < 0 ? -1 : 1;
      const cloud = white;
      for (const [far, size] of [[1.24, 0.09], [1.02, 0.14]]) pen.ball(cloud, x + side * far * 0.52, y + far * 0.84, size);
      const [dx, dy, wide] = [x, y - 0.04, r * 0.96];
      pen.form(cloud, (c) => {
        for (let k = 0; k < 9; k++) c.arc(...polar(0.62 * wide, (k / 9) * TAU, dx, dy), 0.29 * wide, (k / 9) * TAU - 1.05, (k / 9) * TAU + 1.05);
        c.closePath();
      });
      const wish = wishes[wrap(at + Math.floor(at / 7), DREAMS.length)];
      pen.at(dx, dy, 0.68 * wide, (p) => DREAMS[wish](p, garden, distinct(cloud, [...turned(petals, at), ink], 70)), 0, false, 0.05);
    }
    ctx.restore();
  },
};
