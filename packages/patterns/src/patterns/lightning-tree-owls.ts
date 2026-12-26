import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'forkDepth', label: 'Fork Depth', min: 3, max: 5, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'owls', label: 'Owls', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Small things ─────────

/** Stands on y = 0, half a unit wide */
function teacup(pen: Pen, color: string, steam = true) {
  const { look } = pen;
  pen.ball(light(look, color, 0.6), 0, 0, 0.32, 0.06);
  pen.arc(color, 0.055, 0.23, -0.16, 0.08, -1.4, 1.5);
  pen.form(color, (c) => {
    c.moveTo(-0.22, -0.3);
    c.lineTo(0.22, -0.3);
    c.quadraticCurveTo(0.2, -0.02, 0, -0.02);
    c.quadraticCurveTo(-0.2, -0.02, -0.22, -0.3);
  });
  if (steam) for (const x of [-0.08, 0.08]) pen.curve(look.pale, 0.03, [[x, -0.38], [x + 0.05, -0.46], [x - 0.03, -0.55], [x + 0.03, -0.64]]);
}

// ── This pattern ─────────

interface Night {
  look: Look;
  flash: string;
  glow: string;
  sky: string;
  cloths: readonly string[];
  white: string;
  wood: string;
}

interface Twig {
  from: Dot;
  to: Dot;
  /** Two sharp bends between the ends */
  way: readonly Dot[];
  depth: number;
}

/** A tree of bolts. Every branch forks into two, the forks are the places to live. */
function growTree(rand: Rand, depth: number): Twig[] {
  const twigs: Twig[] = [];
  const grow = (from: Dot, angle: number, long: number, level: number) => {
    // The same draws at each depth
    const own = rolls(rand, 5);
    if (level > 5) return;
    const to = polar(long, angle, ...from);
    const side = own[0] < 0.5 ? 1 : -1;
    const kink = long * 0.13 * side;
    const [nx, ny] = [-Math.sin(angle) * kink, Math.cos(angle) * kink];
    const [a, b] = [between(from, to, 0.46), between(from, to, 0.56)];
    if (level <= depth) twigs.push({ from, to, way: [[a[0] + nx, a[1] + ny], [b[0] - nx, b[1] - ny]], depth: level });
    const spread = level === 1 ? 0.56 : level === 2 ? 0.5 : 0.46;
    grow(to, angle - spread - (own[1] - 0.5) * 0.18, long * (0.74 + own[2] * 0.08), level + 1);
    grow(to, angle + spread + (own[3] - 0.5) * 0.18, long * (0.74 + own[4] * 0.08), level + 1);
  };
  grow([0, 0], -Math.PI / 2, 0.6, 1);
  return twigs;
}

/** A sharp branch that gets thinner; `more` makes the halo */
function bolt(pen: Pen, { from, to, way, depth }: Twig, color: string, more: number) {
  const wide = Math.max(0.1 * 0.62 ** (depth - 1), 1.1 / pen.pixel) + more;
  const thin = Math.max(0.1 * 0.62 ** depth, 0.9 / pen.pixel) + more;
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const [nx, ny] = [-Math.sin(angle), Math.cos(angle)];
  const spots: [Dot, number][] = [[from, wide], [way[0], wide * 0.9], [way[1], mix(wide, thin, 0.6)], [to, thin]];
  pen.facet(color, ...spots.map(([[x, y], w]): Dot => [x + nx * w, y + ny * w]), ...spots.reverse().map(([[x, y], w]): Dot => [x - nx * w, y - ny * w]));
  pen.disc(color, ...from, wide);
  pen.disc(color, ...to, thin);
}

type Task = 'sit' | 'read' | 'sleep' | 'hush' | 'umbrella' | 'post' | 'tea';

/** An owl of half a unit, sitting on (0, 0) */
function owl(pen: Pen, { look, white, cloths, sky, flash }: Night, at: number, task: Task) {
  const feather = distinct(sky, [cloths[wrap(at, cloths.length)], light(look, cloths[wrap(at, cloths.length)], 0.35), look.pale], 70);
  const dark = deep(look, feather, 0.35);
  const chest = light(look, feather, 0.62);
  const beak = near(look, 34, 0.66);
  for (const s of [-1, 1]) pen.poly(feather, [[s * 0.04, -0.46], [s * 0.19, -0.6], [s * 0.2, -0.38]]);
  pen.blob(feather, [[0, -0.5], [0.19, -0.42], [0.21, -0.18], [0.12, 0], [0, 0.03], [-0.12, 0], [-0.21, -0.18], [-0.19, -0.42]]);
  pen.disc(chest, 0, -0.13, 0.12, 0.14);
  if (pen.pixel > 90) for (const [x, y] of [[-0.05, -0.17], [0.05, -0.17], [0, -0.1], [-0.05, -0.04], [0.05, -0.04]]) pen.arc(dark, 0.014, x, y, 0.03, 0.2, Math.PI - 0.2);
  for (const s of [-1, 1]) {
    pen.ball(white, s * 0.088, -0.34, 0.093, 0.095, 0, 0.012);
    if (task === 'sleep') pen.arc(look.ink, 0.022, s * 0.088, -0.35, 0.05, 0.2, Math.PI - 0.2);
    else {
      const [dx, dy] = task === 'read' ? [0, 0.03] : task === 'hush' ? [0.03, -0.02] : [(wrap(at, 3) - 1) * 0.025, 0];
      pen.disc(look.ink, s * 0.088 + dx, -0.34 + dy, 0.048);
      pen.disc(white, s * 0.088 + dx - 0.015, -0.355 + dy, 0.016);
    }
    pen.limb(beak, [[s * 0.06, 0], [s * 0.06, 0.035]], [0.026, 0.02], 0.008);
  }
  pen.poly(beak, [[-0.03, -0.3], [0.03, -0.3], [0, -0.23]], 0.01);
  const wing = (s: number, to: Dot) => pen.limb(dark, [[s * 0.17, -0.24], [s * 0.21, -0.14], to], [0.045, 0.06, 0.03]);
  if (task === 'read') {
    pen.poly(cloths[wrap(at + 2, cloths.length)], [[0, -0.16], [0.17, -0.21], [0.17, 0], [0, 0.04], [-0.17, 0], [-0.17, -0.21]]);
    pen.poly(white, [[0, -0.15], [0.14, -0.19], [0.14, -0.03], [0, 0.01], [-0.14, -0.03], [-0.14, -0.19]], 0.008);
    pen.line(dark, 0.012, [0, -0.15], [0, 0.01]);
    for (const s of [-1, 1]) wing(s, [s * 0.15, -0.08]);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.018, s * 0.088, -0.34, 0.1, 0, TAU);
  } else if (task === 'sleep') {
    for (const s of [-1, 1]) wing(s, [s * 0.1, -0.06]);
    pen.poly(cloths[wrap(at + 1, cloths.length)], [[-0.17, -0.45], [0.17, -0.45], [0.25, -0.72]]);
    pen.limb(white, [[-0.17, -0.45], [0.17, -0.45]], [0.032, 0.032]);
    pen.ball(white, 0.26, -0.72, 0.045);
  } else if (task === 'hush') {
    wing(-1, [-0.13, -0.04]);
    wing(1, [0.03, -0.24]);
  } else if (task === 'umbrella') {
    wing(-1, [-0.14, -0.05]);
    pen.line(white, 0.022, [0.24, -0.1], [0.24, -0.72]);
    const cover = cloths[wrap(at + 3, cloths.length)];
    pen.form(cover, (c) => {
      c.moveTo(-0.1, -0.66);
      c.bezierCurveTo(-0.04, -0.98, 0.52, -0.98, 0.58, -0.66);
      c.quadraticCurveTo(0.46, -0.74, 0.35, -0.66);
      c.quadraticCurveTo(0.24, -0.74, 0.13, -0.66);
      c.quadraticCurveTo(0.02, -0.74, -0.1, -0.66);
    });
    wing(1, [0.24, -0.13]);
  } else if (task === 'post') {
    for (const s of [-1, 1]) wing(s, [s * 0.09, -0.09]);
    pen.box(white, -0.12, -0.17, 0.24, 0.16, 0.015);
    pen.line(look.ink, 0.012, [-0.11, -0.16], [0, -0.08], [0.11, -0.16]);
  } else if (task === 'tea') {
    wing(-1, [-0.14, -0.04]);
    wing(1, [0.12, -0.08]);
    pen.at(0.12, -0.05, 0.46, (p) => teacup(p, flash));
  } else for (const s of [-1, 1]) wing(s, [s * 0.13, -0.03]);
}

/** A small house on a fork, its door and window lit */
function nestHouse(pen: Pen, { look, wood, flash, cloths }: Night, at: number) {
  const roof = cloths[wrap(at + 2, cloths.length)];
  const wall = light(look, wood, 0.3);
  pen.box(roof, 0.09, -0.56, 0.07, 0.2, 0.01);
  pen.box(wall, -0.19, -0.32, 0.38, 0.33, 0.02);
  pen.poly(roof, [[-0.27, -0.3], [0, -0.56], [0.27, -0.3]]);
  pen.ball(flash, 0, -0.32, 0.055, 0.055, 0, 0.012);
  pen.form(flash, (c) => {
    c.arc(-0.07, -0.13, 0.06, Math.PI, TAU);
    c.lineTo(-0.01, 0);
    c.lineTo(-0.13, 0);
    c.closePath();
  }, 0.014);
  pen.box(flash, 0.045, -0.19, 0.1, 0.1, 0.01, 0.014);
}

/** Hangs from (0, 0) head down */
function bat(pen: Pen, { look, sky, flash }: Night) {
  const fur = distinct(sky, [near(look, 280, 0.5), light(look, near(look, 280, 0.5), 0.4)], 60);
  for (const s of [-1, 1]) {
    pen.line(deep(look, fur, 0.5), 0.024, [s * 0.04, 0], [s * 0.05, 0.12]);
    pen.poly(deep(look, fur, 0.25), [[s * 0.06, 0.12], [s * 0.2, 0.16], [s * 0.17, 0.42], [s * 0.09, 0.36], [s * 0.02, 0.44]]);
    pen.poly(fur, [[s * 0.02, 0.56], [s * 0.16, 0.74], [s * 0.17, 0.5]]);
  }
  pen.ball(fur, 0, 0.25, 0.1, 0.16);
  pen.ball(fur, 0, 0.5, 0.15, 0.13);
  for (const s of [-1, 1]) {
    pen.disc(flash, s * 0.055, 0.5, 0.034);
    pen.disc(look.ink, s * 0.055, 0.5, 0.018);
    pen.facet(look.pale, [s * 0.015, 0.43], [s * 0.05, 0.43], [s * 0.032, 0.39]);
  }
}

// scheme-mode: semantic
export const lightningTreeOwls: PatternGenerator = {
  name: 'lightning-tree-owls',
  displayName: 'Lightning Tree Owls',
  description:
    'The lightning has left trees of light, and the owls moved in at once. Each branch is a street, one owl reads by it, a bat has booked the lowest fork, and the thunder is asked to keep it down.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const depth = getParam(options, paramDefs, 'forkDepth');
    const owls = getParam(options, paramDefs, 'owls');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33 * treeSize, 80);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.018);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 5);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const cloths = turned(dyes(look, 0.6), hue * 8);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
    const sky = single ? lerpColor(ink, pale, 0.09) : lerpColor(near(look, 235, 0.2), ink, 0.25);
    const flash = single ? lerpColor(ink, pale, 0.96) : light(look, near(look, 50, 0.88), 0.06);
    const night: Night = { look, flash, glow: lerpColor(sky, single ? pale : near(look, 46, 0.7), 0.34), sky, cloths, white, wood: near(look, 28, 0.46) };
    const cloudTone = [lerpColor(sky, pale, 0.2), lerpColor(sky, pale, 0.34)];

    const [cell, row] = [2.12, 2.24];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(sky, -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy, 0.5, sy, 1)) for (const i of span(-hx, hx, 0.5, sx, 1)) {
      const own = rolls(place(i, j, 5), 3);
      pen.disc(lerpColor(sky, white, 0.55), sx + (i + own[0]) * 0.5, sy + (j + own[1]) * 0.5, 0.012 + own[2] * 0.012);
    }
    for (const j of span(-hy, hy, row, sy, 1)) for (const i of span(-hx, hx, cell, sx + wrap(j, 2) * cell * 0.5, 1)) {
      const x = sx + (i + wrap(j, 2) * 0.5) * cell;
      const y = sy + j * row;
      if (!see(x, y - 1.1, 1.75)) continue;
      const twigs = growTree(place(i, j, 1), depth);
      // A young bolt between the large ones
      const sapling = growTree(place(i, j, 3), 4);
      pen.at(x + cell / 2, y + 0.16, 0.56, (p) => {
        for (const [k, tone] of [lerpColor(sky, night.glow, 0.7), lerpColor(sky, flash, 0.62)].entries()) for (const twig of sapling) bolt(p, twig, tone, k ? 0 : 0.034);
        const [ax, ay] = sapling[0].to;
        if (place(i, j, 4)() < owls) p.at(ax, ay, 0.95, (q) => (wrap(i + j, 3) ? owl(q, night, i * 2 + j, (['tea', 'post', 'sleep'] as const)[wrap(i * 2 + j, 3)]) : nestHouse(q, night, i)));
      });
      const own = rolls(place(i, j, 2), 40);
      const what = dealt(deck, i + j * 2);
      pen.at(x, y, 1, (p) => {
        for (const [k, tone] of [night.glow, flash].entries()) for (const twig of twigs) bolt(p, twig, tone, k ? 0 : 0.034);
        // Forks of the second, third and fourth step, as far as they are free
        const taken: Dot[] = [];
        twigs.forEach((twig, n) => {
          if (twig.depth > 4) return;
          const [fx, fy] = twig.to;
          const size = [0.92, 0.8, 0.68, 0.6][twig.depth - 1];
          if (taken.some(([a, b]) => Math.hypot(a - fx, (b - fy) * 0.8) < 0.4 * size + 0.06)) return;
          taken.push([fx, fy]);
          const roll = own[n % 40];
          const at = n + i * 3 + j * 5;
          if (twig.depth === 1) return;
          if (roll > owls) return;
          p.at(fx, fy - 0.02, size, (q) => {
            if (wrap(at, 4) === 0) nestHouse(q, night, at);
            else owl(q, night, at, wrap(at, 9) === 1 ? 'read' : wrap(at, 9) === 6 ? 'umbrella' : (['sit', 'sleep', 'read', 'post', 'tea', 'sit'] as const)[wrap(n + what, 6)]);
          }, 0, wrap(at, 2) === 0);
        });
        // The lowest fork is booked
        const [fx, fy] = twigs[0].to;
        if (what < 3) p.at(fx + 0.02, fy - 0.03, 0.92, (q) => owl(q, night, i + j * 2, what === 0 ? 'read' : what === 1 ? 'sleep' : 'sit'));
        const s = own[38] < 0.5 ? 1 : -1;
        const low = twigs.find((t) => t.depth === 2 && (t.to[0] - fx) * s > 0) ?? twigs[0];
        const [bx, by] = between(low.from, low.to, 0.52);
        if (what > 1) p.at(bx + s * 0.05, by + 0.06, 0.78, (q) => bat(q, night));
        // The thunder lies at the foot, a flat pot of cloud
        for (const [k, tone] of cloudTone.entries()) {
          const w = 0.98 - k * 0.22;
          p.form(tone, (c) => {
            c.moveTo(-w, 0.3);
            c.quadraticCurveTo(-w - 0.12, 0.1, -w + 0.12, 0.08 + k * 0.05);
            c.quadraticCurveTo(-w * 0.62, -0.13 + k * 0.08, -w * 0.32, 0.02 + k * 0.05);
            c.quadraticCurveTo(0, -0.12 + k * 0.08, w * 0.34, 0.02 + k * 0.05);
            c.quadraticCurveTo(w * 0.68, -0.1 + k * 0.08, w - 0.1, 0.09 + k * 0.05);
            c.quadraticCurveTo(w + 0.12, 0.12, w, 0.3);
            c.closePath();
          }, 0.016);
        }
        const hush = what === 1 || what === 4;
        smallFace(p, cloudTone[1], 0, 0.14, 0.13, hush ? 'worried' : 'sleep', 1.25);
        if (hush) {
          p.at(-s * 0.56, 0.08, 0.86, (q) => owl(q, night, i + j + 1, 'hush'), 0, s < 0);
          for (const k of [0, 1, 2]) p.arc(white, 0.022, -s * 0.2, -0.12, 0.05 + k * 0.05, s > 0 ? -2.2 : -1.6, s > 0 ? -1.5 : -0.9);
        }
      });
    }
    ctx.restore();
  },
};
