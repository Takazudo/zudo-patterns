import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jellyfishSize', label: 'Jellyfish Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glowRings', label: 'Glow Rings', min: 1, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.65, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

// ── Tools ─────────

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

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];
type Thing = (pen: Pen, a: string, b: string) => void;
const noteThing: Thing = (pen, a) => {
  pen.line(a, 0.16, [0.12, 0.5], [0.12, -0.7], [0.6, -0.42], [0.56, -0.12]);
  pen.disc(a, -0.14, 0.54, 0.32, 0.24, -0.3);
};

const flowerThing: Thing = (pen, a, b) => {
  pen.form(a, (c) => {
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(0.5, (i / 6) * TAU);
      c.moveTo(x + 0.36, y);
      c.arc(x, y, 0.36, 0, TAU);
    }
  }, 0.08);
  pen.disc(b, 0, 0, 0.32);
};

const heartThing: Thing = (pen, a) => pen.form(a, (c) => {
  c.moveTo(0, 0.8);
  c.bezierCurveTo(-1.35, -0.08, -0.8, -1.02, 0, -0.38);
  c.bezierCurveTo(0.8, -1.02, 1.35, -0.08, 0, 0.8);
}, 0.08);

const bootThing: Thing = (pen, a, b) => {
  pen.blob(a, [[-0.34, -0.8], [0.18, -0.8], [0.2, -0.1], [0.76, 0.12], [0.84, 0.52], [-0.34, 0.54], [-0.38, 0]], 0.08);
  pen.flat(b, -0.42, 0.48, 1.3, 0.2, 0.06);
};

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

/** Inhabitants of the sea, one unit tall, standing on y = 0. `hands` are where they reach. */
type Swimmer = (pen: Pen, color: string, dress: string, mood: Mien) => void;

const SWIMMERS: Record<'crab' | 'fish' | 'seahorse' | 'octopus' | 'star' | 'turtle' | 'ray', Swimmer> = {
  crab: (pen, color, dress, mood) => {
    for (const s of [-1, 1]) {
      for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.2), 0.045, [[s * 0.2, -0.24], [s * (0.36 + k * 0.05), -0.26 + k * 0.05], [s * (0.34 + k * 0.05), -0.02]]);
      pen.limb(color, [[s * 0.3, -0.36], [s * 0.5, -0.5], [s * 0.44, -0.68]], [0.05, 0.045, 0.05]);
      pen.form(color, (c) => {
        c.arc(s * 0.44, -0.8, 0.14, -Math.PI / 2 + 0.45, Math.PI * 1.5 - 0.45);
        c.lineTo(s * 0.44, -0.78);
        c.closePath();
      });
      pen.line(color, 0.04, [s * 0.1, -0.46], [s * 0.11, -0.62]);
    }
    pen.ball(color, 0, -0.32, 0.36, 0.23);
    pen.poly(dress, [[0, -0.14], [-0.15, -0.21], [-0.15, -0.07]], 0.014);
    pen.poly(dress, [[0, -0.14], [0.15, -0.21], [0.15, -0.07]], 0.014);
    smallFace(pen, color, 0, -0.38, 0.11, mood, 1.4);
  },
  fish: (pen, color, dress, mood) => {
    pen.poly(color, [[-0.02, -0.12], [-0.22, 0.02], [0, -0.03], [0.22, 0.02], [0.02, -0.12]]);
    for (const s of [-1, 1]) pen.limb(color, [[s * 0.14, -0.55], [s * 0.34, -0.66], [s * 0.4, -0.82]], [0.05, 0.06, 0.03]);
    pen.poly(color, [[-0.12, -0.98], [-0.04, -1.12], [0.03, -1.02], [0.1, -1.1], [0.14, -0.94]]);
    pen.blob(color, [[0, -1.02], [0.21, -0.84], [0.2, -0.55], [0.08, -0.12], [-0.08, -0.12], [-0.2, -0.55], [-0.21, -0.84]]);
    pen.blob(dress, [[-0.17, -0.56], [0.17, -0.56], [0.24, -0.3], [0.34, -0.1], [0, -0.06], [-0.34, -0.1], [-0.24, -0.3]]);
    for (const x of [-0.17, 0, 0.17]) pen.disc(light(pen.look, dress, 0.5), x, -0.17, 0.035);
    smallFace(pen, color, 0, -0.78, 0.1, mood, 1.35);
  },
  seahorse: (pen, color, dress, mood) => {
    pen.curve(deep(pen.look, color, 0.6), 0.13, [[0.02, -0.4], [0.06, -0.2], [-0.04, -0.06], [-0.16, -0.1], [-0.12, -0.2]]);
    pen.curve(color, 0.09, [[0.02, -0.4], [0.06, -0.2], [-0.04, -0.06], [-0.16, -0.1], [-0.12, -0.2]]);
    pen.poly(dress, [[-0.12, -0.6], [-0.34, -0.7], [-0.3, -0.5], [-0.36, -0.36], [-0.1, -0.42]]);
    pen.limb(color, [[0.0, -0.8], [-0.04, -0.56], [0.03, -0.34]], [0.13, 0.17, 0.08]);
    for (const k of [0, 1, 2]) pen.arc(deep(pen.look, color, 0.3), 0.022, -0.02, -0.66 + k * 0.12, 0.1, 0.3, Math.PI - 0.3);
    pen.limb(color, [[0.08, -0.9], [0.34, -0.84]], [0.075, 0.055]);
    pen.poly(dress, [[-0.14, -1.0], [-0.12, -1.16], [-0.02, -1.08], [0.06, -1.18], [0.1, -1.0]]);
    pen.ball(color, 0.01, -0.92, 0.16);
    smallFace(pen, color, 0.05, -0.95, 0.065, mood, 0.95);
  },
  octopus: (pen, color, dress, mood) => {
    for (const s of [-1, 1]) for (const k of [0, 1, 2, 3]) {
      const far = 0.14 + k * 0.13;
      pen.limb(color, k > 1 ? [[s * 0.1, -0.4], [s * far, -0.4], [s * (far + 0.08), -0.62 - (k - 2) * -0.16], [s * (far + 0.0), -0.72 - (k - 2) * -0.16]] : [[s * 0.08, -0.36], [s * far, -0.2], [s * (far + 0.02), -0.05], [s * (far + 0.13), -0.03]], [0.08, 0.06, 0.05, 0.03]);
    }
    pen.blob(color, [[0, -1.02], [0.27, -0.86], [0.26, -0.6], [0.17, -0.36], [-0.17, -0.36], [-0.26, -0.6], [-0.27, -0.86]]);
    pen.poly(dress, [[0, -0.4], [-0.14, -0.47], [-0.14, -0.33]], 0.014);
    pen.poly(dress, [[0, -0.4], [0.14, -0.47], [0.14, -0.33]], 0.014);
    smallFace(pen, color, 0, -0.68, 0.11, mood, 1.4);
  },
  star: (pen, color, dress, mood) => {
    pen.blob(color, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? 0.27 : 0.56, -Math.PI / 2 + (k / 10) * TAU, 0, -0.5)));
    for (let k = 0; k < 5; k++) pen.disc(light(pen.look, color, 0.4), ...polar(0.4, -Math.PI / 2 + (k / 5) * TAU, 0, -0.5), 0.032);
    pen.poly(dress, [[-0.1, -0.92], [0.1, -0.92], [0.08, -1.2], [-0.08, -1.2]]);
    pen.box(dress, -0.19, -0.95, 0.38, 0.055, 0.02);
    smallFace(pen, color, 0, -0.55, 0.1, mood, 1.3);
  },
  turtle: (pen, color, dress, mood) => {
    for (const s of [-1, 1]) {
      pen.limb(color, [[s * 0.2, -0.56], [s * 0.42, -0.68], [s * 0.46, -0.86]], [0.07, 0.07, 0.05]);
      pen.limb(color, [[s * 0.14, -0.16], [s * 0.2, -0.05]], [0.075, 0.07]);
    }
    pen.ball(dress, 0, -0.4, 0.3, 0.33);
    const mark = light(pen.look, dress, 0.4);
    pen.line(mark, 0.032, [0, -0.7], [0, -0.1]);
    for (const y of [-0.5, -0.3]) pen.line(mark, 0.032, [-0.27, y], [0.27, y]);
    pen.ball(color, 0, -0.84, 0.2, 0.18);
    smallFace(pen, color, 0, -0.86, 0.09, mood, 1.2);
  },
  ray: (pen, color, dress, mood) => {
    pen.curve(deep(pen.look, color, 0.3), 0.045, [[0, -0.2], [0.08, -0.08], [0.24, -0.02], [0.4, -0.08]]);
    pen.blob(color, [[0, -0.98], [0.2, -0.84], [0.56, -0.62], [0.3, -0.4], [0, -0.14], [-0.3, -0.4], [-0.56, -0.62], [-0.2, -0.84]]);
    for (const s of [-1, 1]) pen.poly(color, [[s * 0.06, -0.92], [s * 0.16, -1.06], [s * 0.17, -0.86]]);
    for (const [x, y] of [[-0.34, -0.6], [0.34, -0.6], [-0.2, -0.46], [0.2, -0.46]]) pen.disc(light(pen.look, color, 0.4), x, y, 0.035);
    smallFace(pen, color, 0, -0.74, 0.1, mood, 1.3);
    pen.at(0.02, -0.36, 0.1, (p) => flowerThing(p, dress, p.look.pale), 0, false, 0.14);
  },
};

// ── This pattern ─────────

interface Hall {
  look: Look;
  water: string;
  white: string;
  gold: string;
  dyes: readonly string[];
}

/** The bell of a jellyfish; its lower edge is y = 0, it is one unit wide to each side */
const BELLS: readonly ((c: Ctx) => void)[] = [
  (c) => {
    c.moveTo(-1, 0);
    c.bezierCurveTo(-1, -1.25, 1, -1.25, 1, 0);
  },
  (c) => {
    c.moveTo(-1, 0);
    c.bezierCurveTo(-0.86, -0.5, -0.6, -1.3, 0, -1.3);
    c.bezierCurveTo(0.6, -1.3, 0.86, -0.5, 1, 0);
  },
  (c) => {
    c.moveTo(-1, 0);
    c.bezierCurveTo(-1.2, -0.7, -0.5, -0.72, -0.44, -0.72);
    c.bezierCurveTo(-0.44, -1.15, 0.44, -1.15, 0.44, -0.72);
    c.bezierCurveTo(0.5, -0.72, 1.2, -0.7, 1, 0);
  },
  (c) => {
    c.moveTo(-1.1, 0);
    c.quadraticCurveTo(-0.9, -0.84, 0, -0.88);
    c.quadraticCurveTo(0.9, -0.84, 1.1, 0);
  },
  (c) => {
    c.moveTo(-0.84, 0);
    c.lineTo(-0.84, -0.6);
    c.bezierCurveTo(-0.8, -1.3, 0.8, -1.3, 0.84, -0.6);
    c.lineTo(0.84, 0);
  },
  (c) => {
    c.moveTo(-1, 0);
    c.quadraticCurveTo(-0.96, -0.5, -0.6, -0.8);
    c.quadraticCurveTo(-0.3, -1.0, 0, -1.34);
    c.quadraticCurveTo(0.3, -1.0, 0.6, -0.8);
    c.quadraticCurveTo(0.96, -0.5, 1, 0);
  },
];

const HALVES = [1, 1, 1, 1.1, 0.84, 1];
function jellyfish(pen: Pen, hall: Hall, plan: number, color: string, trim: string, mood: Mien, lit: boolean) {
  const { look, gold, white } = hall;
  const half = HALVES[plan];
  const glow = lit ? lerpColor(gold, white, 0.4) : lerpColor(look.ink, look.pale, 0.35);
  // Arms like strings of beads, and in the middle two soft ribbons
  for (const s of [-1, 1]) pen.limb(light(look, color, 0.25), [[s * 0.18, -0.05], [s * 0.3, 0.4], [s * 0.12, 0.75], [s * 0.26, 1.12]], [0.11, 0.1, 0.075, 0.03]);
  for (let k = 0; k < 5; k++) {
    const at = (k / 4) * 2 - 1;
    const long = 0.86 + (1 - Math.abs(at)) * 0.42;
    const path = (u: number): Dot => [at * half * 0.86 + Math.sin(u * 5 + k) * 0.05, u * long];
    pen.curve(trim, 0.035, [0, 0.25, 0.5, 0.75, 1].map(path));
    for (let m = 1; m <= 5; m++) pen.ball(m === 5 ? glow : m % 2 ? trim : white, ...path(m / 5), m === 5 ? 0.095 : 0.055, undefined, 0, 0.016);
  }
  const trace = (c: Ctx) => {
    BELLS[plan](c);
    for (let k = 0; k < 6; k++) {
      const [a, b] = [half - (k / 6) * half * 2, half - ((k + 1) / 6) * half * 2];
      c.quadraticCurveTo((a + b) / 2, 0.24, b, 0);
    }
    c.closePath();
  };
  pen.form(color, trace);
  const soft = light(look, color, 0.3);
  pen.clip(trace, () => {
    if (plan % 3 === 0) for (const x of [-0.8, -0.28, 0.28, 0.8]) pen.form(soft, (c) => {
      c.moveTo(0, -1.3);
      c.quadraticCurveTo(x * 1.2 - 0.14, -0.6, x * half - 0.12, 0.3);
      c.lineTo(x * half + 0.12, 0.3);
      c.quadraticCurveTo(x * 1.2 + 0.1, -0.6, 0, -1.3);
    }, 0);
    else if (plan % 3 === 1) for (const [x, y, r] of [[-0.5, -0.72, 0.13], [0.5, -0.72, 0.13], [0, -1.02, 0.12], [-0.72, -0.2, 0.1], [0.72, -0.2, 0.1]]) pen.disc(soft, x, y, r);
    else for (const y of [-0.92, -0.7]) pen.line(soft, 0.09, [-1.1, y], [1.1, y]);
    pen.line(trim, 0.07, [-1.2, -0.06], [1.2, -0.06]);
  });
  for (let k = 0; k <= 6; k++) pen.ball(k % 2 ? white : glow, -half + (k / 6) * half * 2, 0.0, 0.06, undefined, 0, 0.016);
  smallFace(pen, color, 0, -0.42, 0.23, mood, 2.7);
}

// scheme-mode: semantic
export const jellyfishChandelierHall: PatternGenerator = {
  name: 'jellyfish-chandelier-hall',
  displayName: 'Jellyfish Chandelier Hall',
  description:
    'There is a ball under the sea and the jellyfish are the light: one is out and is comforted, one flickers when it laughs, a crab dances with a shoe, and a ray waits to be asked.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jellyfishSize = getParam(options, paramDefs, 'jellyfishSize');
    const glowRings = getParam(options, paramDefs, 'glowRings');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.26, 60);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 10);
    const bells = deckOf(rand, BELLS.length);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const colors = turned(dyes(look, 0.56), hue * 8);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const water = single ? lerpColor(ink, pale, 0.07) : lerpColor(lerpColor(ink, '#000000', 0.2), near(look, 215, 0.3), 0.5);
    const gold = single ? lerpColor(ink, pale, 0.88) : near(look, 46, 0.78);
    const hall: Hall = { look, water, white, gold, dyes: colors };
    const panel = lerpColor(water, single ? pale : near(look, 230, 0.44), 0.18);
    const coral = single ? lerpColor(ink, pale, 0.42) : lerpColor(near(look, 355, 0.52), water, 0.25);

    const [cell, row] = [2.2, 3.0];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(water, -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy + 2.8, row, sy, 1)) {
      const y = sy + j * row;
      const shift = sx + wrap(j, 2) * cell * 0.5;
      const cols = span(-hx, hx, cell, shift, 2);
      const top = y - row + 0.42;
      // Arches between columns of coral
      for (const i of cols) {
        const x = shift + i * cell;
        pen.form(panel, (c) => {
          c.moveTo(x - 0.88, y);
          c.lineTo(x - 0.88, top + 0.95);
          c.bezierCurveTo(x - 0.88, top - 0.1, x + 0.88, top - 0.1, x + 0.88, top + 0.95);
          c.lineTo(x + 0.88, y);
          c.closePath();
        }, 0);
      }
      for (const i of cols) {
        const px = shift + (i + 0.5) * cell;
        pen.box(coral, px - 0.09, top + 0.1, 0.18, row - 0.42, 0.02);
        for (let k = 0; k < 4; k++) for (const s of [-1, 1]) {
          const cy = top + 0.5 + k * 0.5 + (s > 0 ? 0.2 : 0);
          pen.limb(coral, [[px + s * 0.06, cy], [px + s * 0.2, cy - 0.08], [px + s * 0.23, cy - 0.24]], [0.05, 0.045, 0.045]);
        }
        pen.box(lerpColor(coral, pale, 0.2), px - 0.2, top + 0.02, 0.4, 0.12, 0.03);
        pen.box(lerpColor(coral, pale, 0.2), px - 0.17, y - 0.1, 0.34, 0.12, 0.03);
      }
      // The floor is polished
      pen.flat(lerpColor(water, single ? pale : near(look, 40, 0.5), 0.32), -hx, y - 0.02, hx * 2, 0.46);
      for (const i of span(-hx, hx, cell / 4, shift)) pen.facet(lerpColor(water, single ? pale : near(look, 40, 0.5), wrap(i, 2) ? 0.42 : 0.22), [shift + i * (cell / 4), y + 0.02], [shift + (i + 0.5) * (cell / 4), y + 0.2], [shift + i * (cell / 4), y + 0.38], [shift + (i - 0.5) * (cell / 4), y + 0.2]);
      pen.flat(gold, -hx, y + 0.42, hx * 2, 0.05);
      for (const i of cols) {
        const x = shift + i * cell;
        if (!see(x, y - 1.2, 2)) continue;
        const own = rolls(place(i, j), 10);
        const what = dealt(deck, i + j * 3);
        const out = what === 0 || what === 5;
        const laughs = what === 1 || what === 6;
        const tone = wrap(i + j * 2, colors.length);
        const color = out ? lerpColor(ink, pale, 0.42) : distinct(panel, [colors[tone], colors[wrap(tone + 1, colors.length)], pale], 80);
        const trim = distinct(color, [gold, white, ink], 60);
        const jy = y - 1.62;
        // Flat rings of light; they break when it laughs
        if (!out) for (let k = glowRings; k > 0; k--) {
          const r = 0.52 + (k / glowRings) * 0.56;
          if (laughs) for (let m = 0; m < 10; m++) pen.arc(withAlpha(gold, 0.3), 0.05, x, jy - 0.14, r + (m % 2) * 0.05, (m / 10) * TAU, ((m + 0.55) / 10) * TAU);
          else pen.disc(withAlpha(gold, 0.4 / (glowRings + 1)), x, jy - 0.14, r);
        }
        for (let k = 0; k < 5; k++) pen.arc(gold, 0.024, x, top + 0.02 + k * 0.09, 0.042, 0, TAU);
        pen.at(x, jy, 0.56 * jellyfishSize, (p) => jellyfish(p, hall, dealt(bells, i + j), color, trim, out ? 'worried' : laughs ? 'laugh' : (['smile', 'shut', 'open'] as const)[Math.floor(own[0] * 3)], !out), (own[1] - 0.5) * 0.14 + (laughs ? 0.12 : 0), false, 0.04);
        const dancer = (kind: keyof typeof SWIMMERS, nth: number, dx: number, size: number, mood: Mien, dy = 0, turn = 0) => {
          if (own[4 + nth] >= guests) return;
          const main = distinct(panel, [colors[wrap(tone + nth * 2 + 1, colors.length)], colors[wrap(tone + nth * 2 + 2, colors.length)], pale], 75);
          const dress = distinct(main, [colors[wrap(tone + nth + 3, colors.length)], gold, white, ink], 70);
          if (!dy) pen.disc(withAlpha('#000000', 0.25), x + dx, y + 0.2, 0.32 * size, 0.045);
          pen.at(x + dx, y + 0.2 + dy, size, (p) => SWIMMERS[kind](p, main, dress, mood), turn, nth % 2 === 1);
        };
        if (out) {
          // Somebody has to swim up and say that it happens to everybody
          dancer('fish', 0, -0.6, 0.56, 'shut', -1.42, 0.35);
          dancer('octopus', 1, 0.36, 0.78, 'smile');
          if (own[4] < guests) pen.at(x - 0.3, jy - 0.66, 0.1, (p) => heartThing(p, distinct(panel, [near(look, 355, 0.6), pale], 60), white), 0.2, false, 0.12);
        } else if (what === 2 || what === 7) {
          // The crab has found a shoe that listens
          dancer('crab', 0, -0.2, 0.84, 'shut', 0, -0.06);
          if (own[4] < guests) pen.at(x + 0.33, y - 0.42, 0.21, (p) => bootThing(p, distinct(panel, [near(look, 5, 0.54), gold], 60), gold), 0.24, false, 0.09);
          for (const [dx, dy] of [[0.62, -0.72], [-0.68, -0.8]]) pen.at(x + dx, y + dy, 0.1, (p) => noteThing(p, gold, gold), 0.1, false, 0.1);
        } else if (what === 3 || what === 8) {
          // The ray waits next to the wall, with a flower
          dancer('ray', 0, -0.46, 0.8, 'worried');
          dancer('star', 1, 0.48, 0.74, 'laugh', 0, 0.12);
        } else if (what === 4) {
          dancer('seahorse', 0, -0.26, 0.92, 'smile', 0, 0.08);
          dancer('seahorse', 1, 0.28, 0.92, 'laugh', 0, -0.08);
        } else if (what === 9) {
          dancer('turtle', 0, -0.34, 0.84, 'laugh', 0, -0.12);
          dancer('fish', 1, 0.36, 0.84, 'smile', 0, 0.1);
        } else {
          dancer('octopus', 0, -0.38, 0.84, 'laugh');
          dancer('turtle', 1, 0.46, 0.76, 'smile', 0, 0.08);
        }
      }
    }
    ctx.restore();
  },
};
