import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'machineSize', label: 'Machine Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cableLoops', label: 'Cable Loops', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'bread', label: 'Bread', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

// ── Tools ─────────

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
type Thing = (pen: Pen, a: string, b: string) => void;
const noteThing: Thing = (pen, a) => {
  pen.line(a, 0.16, [0.12, 0.5], [0.12, -0.7], [0.6, -0.42], [0.56, -0.12]);
  pen.disc(a, -0.14, 0.54, 0.32, 0.24, -0.3);
};

const boltThing: Thing = (pen, a) => pen.poly(a, [[0.22, -0.95], [-0.56, 0.12], [-0.08, 0.12], [-0.3, 0.95], [0.58, -0.2], [0.08, -0.2], [0.5, -0.95]], 0.08);
const heartThing: Thing = (pen, a) => pen.form(a, (c) => {
  c.moveTo(0, 0.8);
  c.bezierCurveTo(-1.35, -0.08, -0.8, -1.02, 0, -0.38);
  c.bezierCurveTo(0.8, -1.02, 1.35, -0.08, 0, 0.8);
}, 0.08);

/** Ten outlines of speech balloons */
type BalloonForm = 'round' | 'box' | 'cloud' | 'burst' | 'wave' | 'heart' | 'star' | 'angle' | 'drop' | 'ribbon';

/** A balloon with its tail towards `tip`. Both are one form. */
function balloon(pen: Pen, form: BalloonForm, color: string, [x, y]: Dot, rx: number, ry: number, tip: Dot, rim?: number) {
  const angle = Math.atan2((tip[1] - y) / ry, (tip[0] - x) / rx);
  const on = (a: number, k = 1): Dot => [x + Math.cos(a) * rx * k, y + Math.sin(a) * ry * k];
  pen.form(color, (c) => {
    const bend = between(on(angle), tip, 0.45);
    const sway = (tip[0] - x) * 0.16;
    c.moveTo(...on(angle - 0.3, 0.7));
    if (form === 'angle' || form === 'burst' || form === 'star') c.lineTo(...tip);
    else c.quadraticCurveTo(bend[0] - sway, bend[1], ...tip);
    if (form === 'angle' || form === 'burst' || form === 'star') c.lineTo(...on(angle + 0.3, 0.7));
    else c.quadraticCurveTo(bend[0] - sway * 0.4, bend[1], ...on(angle + 0.3, 0.7));
    c.closePath();
    const spikes = (count: number, inner: number, outer: number) => {
      for (let i = 0; i < count * 2; i++) {
        const p = on((i * Math.PI) / count - Math.PI / 2, i % 2 ? inner : outer);
        if (i) c.lineTo(...p);
        else c.moveTo(...p);
      }
      c.closePath();
    };
    if (form === 'round') {
      c.moveTo(x + rx, y);
      c.ellipse(x, y, rx, ry, 0, 0, TAU);
    } else if (form === 'box') c.roundRect(x - rx, y - ry, rx * 2, ry * 2, Math.min(rx, ry) * 0.36);
    else if (form === 'cloud') {
      for (let i = 0; i < 9; i++) {
        const [px, py] = on((i * TAU) / 9, 0.72);
        c.moveTo(px + rx * 0.38, py);
        c.ellipse(px, py, rx * 0.38, ry * 0.42, 0, 0, TAU);
      }
      c.moveTo(x + rx * 0.8, y);
      c.ellipse(x, y, rx * 0.8, ry * 0.8, 0, 0, TAU);
    } else if (form === 'burst') spikes(12, 0.86, 1.18);
    else if (form === 'star') spikes(6, 0.82, 1.24);
    else if (form === 'wave') {
      for (let i = 0; i <= 60; i++) {
        const a = (i / 60) * TAU;
        const p = on(a, 0.98 + Math.sin(a * 8) * 0.08);
        if (i) c.lineTo(...p);
        else c.moveTo(...p);
      }
      c.closePath();
    } else if (form === 'heart') {
      c.moveTo(x, y + ry * 1.16);
      c.bezierCurveTo(x - rx * 1.7, y - ry * 0.1, x - rx * 1.0, y - ry * 1.5, x, y - ry * 0.72);
      c.bezierCurveTo(x + rx * 1.0, y - ry * 1.5, x + rx * 1.7, y - ry * 0.1, x, y + ry * 1.16);
    } else if (form === 'angle') {
      const cut = Math.min(rx, ry) * 0.42;
      c.moveTo(x - rx + cut, y - ry);
      for (const [px, py] of [[rx - cut, -ry], [rx, -ry + cut], [rx, ry - cut], [rx - cut, ry], [-rx + cut, ry], [-rx, ry - cut], [-rx, -ry + cut]]) c.lineTo(x + px, y + py);
      c.closePath();
    } else if (form === 'drop') {
      c.moveTo(x, y - ry * 1.3);
      c.bezierCurveTo(x + rx * 0.5, y - ry * 0.8, x + rx * 1.05, y - ry * 0.4, x + rx * 0.95, y + ry * 0.2);
      c.bezierCurveTo(x + rx * 0.85, y + ry * 1.2, x - rx * 0.85, y + ry * 1.2, x - rx * 0.95, y + ry * 0.2);
      c.bezierCurveTo(x - rx * 1.05, y - ry * 0.4, x - rx * 0.5, y - ry * 0.8, x, y - ry * 1.3);
    } else {
      c.moveTo(x - rx * 1.05, y - ry * 0.8);
      c.quadraticCurveTo(x - rx * 0.5, y - ry * 1.2, x, y - ry * 0.85);
      c.quadraticCurveTo(x + rx * 0.5, y - ry * 0.5, x + rx * 1.05, y - ry * 0.9);
      c.lineTo(x + rx * 0.92, y);
      c.lineTo(x + rx * 1.05, y + ry * 0.8);
      c.quadraticCurveTo(x + rx * 0.5, y + ry * 1.15, x, y + ry * 0.85);
      c.quadraticCurveTo(x - rx * 0.5, y + ry * 0.55, x - rx * 1.05, y + ry * 0.9);
      c.lineTo(x - rx * 0.92, y);
      c.closePath();
    }
  }, rim);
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

/** A cord or a braid: points close together, with a colour */
interface Strand {
  points: readonly Dot[];
  color: string;
  width: number;
}

/** Draws cords that run over and under each other in turn. `finish` can decorate a stretch of a cord. */
function weaveStrands(pen: Pen, strands: readonly Strand[], finish?: (strand: Strand, from: number, to: number) => void) {
  const { look } = pen;
  const paint = (strand: Strand, from: number, to: number, cap: CanvasLineCap) => {
    const { ctx } = pen;
    for (const [color, width] of [[deep(look, strand.color, 0.72), strand.width + Math.max(pen.rim, 1.2 / pen.pixel)], [strand.color, strand.width]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      // The rim ends a little earlier, so that no line crosses the cord
      ctx.lineCap = cap;
      ctx.beginPath();
      for (let i = from; i <= to; i++) ctx.lineTo(...strand.points[i]);
      ctx.stroke();
    }
    finish?.(strand, from, to);
  };
  for (const strand of strands) paint(strand, 0, strand.points.length - 1, 'round');
  // Crossings: which cord, at which of its points
  const boxes = strands.map(({ points }) => {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
  const met: { a: number; i: number; b: number; j: number }[] = [];
  for (let a = 0; a < strands.length; a++) for (let b = a; b < strands.length; b++) {
    if (boxes[a][0] > boxes[b][2] || boxes[b][0] > boxes[a][2] || boxes[a][1] > boxes[b][3] || boxes[b][1] > boxes[a][3]) continue;
    const [p, q] = [strands[a].points, strands[b].points];
    for (let i = 0; i < p.length - 1; i++) for (let j = a === b ? i + 3 : 0; j < q.length - 1; j++) {
      const [ux, uy, vx, vy] = [p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1], q[j + 1][0] - q[j][0], q[j + 1][1] - q[j][1]];
      const cross = ux * vy - uy * vx;
      if (Math.abs(cross) < 1e-9) continue;
      const [wx, wy] = [q[j][0] - p[i][0], q[j][1] - p[i][1]];
      const [s, t] = [(wx * vy - wy * vx) / cross, (wx * uy - wy * ux) / cross];
      if (s >= 0 && s < 1 && t >= 0 && t < 1) met.push({ a, i, b, j });
    }
  }
  const along = strands.map((_, k) => met.flatMap((m, n) => [...(m.a === k ? [{ n, at: m.i }] : []), ...(m.b === k ? [{ n, at: m.j }] : [])]).sort((x, y) => x.at - y.at));
  const over = new Map<number, readonly [number, number]>();
  along.forEach((list, k) => list.forEach(({ n, at }, order) => {
    if (order % 2 === 0 && !over.has(n)) over.set(n, [k, at]);
  }));
  for (const [k, at] of over.values()) paint(strands[k], Math.max(0, at - 2), Math.min(strands[k].points.length - 1, at + 3), 'butt');
}

// ── This pattern ─────────

interface Kitchen {
  look: Look;
  wall: string;
  steel: string;
  glass: string;
  white: string;
  wood: string;
  toast: string;
  crust: string;
  colors: readonly string[];
}

interface Marcher {
  kitchen: Kitchen;
  color: string;
  trim: string;
  mood: Mien;
  /** Which leg is in front */
  step: number;
}

const shoeOf = ({ kitchen }: Marcher) => distinct(kitchen.wall, [kitchen.look.ink, kitchen.white], 60);
/** Legs from a body whose lower edge is `low` above the ground */
function legs(pen: Pen, me: Marcher, half: number, low: number) {
  const dark = distinct(me.kitchen.wall, [lerpColor(me.kitchen.look.ink, me.kitchen.look.pale, 0.12), me.kitchen.white], 70);
  for (const s of [-1, 1]) {
    const lift = s * me.step > 0 ? 0.1 : 0;
    const x = s * half * 0.55;
    pen.curve(dark, 0.042, [[x, -low - 0.04], [x + (lift ? 0.07 : 0.01), -low * 0.55 - lift * 0.6], [x + (lift ? 0.03 : 0), -0.05 - lift]]);
    pen.form(shoeOf(me), (c) => {
      c.ellipse(x + 0.045 + (lift ? 0.02 : 0), -0.035 - lift, 0.085, 0.042, lift ? -0.3 : 0, 0, TAU);
    });
  }
}

/** Arms from the sides of the body; the right one may hold something */
function arms(pen: Pen, me: Marcher, half: number, y: number, left: Dot, right: Dot, held?: (pen: Pen) => void) {
  const dark = distinct(me.kitchen.wall, [lerpColor(me.kitchen.look.ink, me.kitchen.look.pale, 0.12), me.kitchen.white], 70);
  for (const [s, hand] of [[-1, left], [1, right]] as const) {
    pen.curve(dark, 0.04, [[s * half, y], [(s * half + hand[0]) / 2 + s * 0.05, (y + hand[1]) / 2 + 0.05], hand]);
    if (s > 0 && held) pen.at(...hand, 1, held);
    pen.ball(me.kitchen.white, ...hand, 0.055);
  }
}

function slice(pen: Pen, { toast, crust, look }: Kitchen, face: boolean) {
  const shape = (k: number) => (c: Ctx) => {
    c.moveTo(-0.13 * k, 0.14 * k);
    c.lineTo(-0.13 * k, -0.02 * k);
    c.bezierCurveTo(-0.24 * k, -0.08 * k, -0.16 * k, -0.2 * k, 0, -0.17 * k);
    c.bezierCurveTo(0.16 * k, -0.2 * k, 0.24 * k, -0.08 * k, 0.13 * k, -0.02 * k);
    c.lineTo(0.13 * k, 0.14 * k);
    c.closePath();
  };
  pen.form(crust, shape(1));
  pen.form(toast, shape(0.78), 0);
  if (face) smallFace(pen, toast, 0, -0.03, 0.045, 'laugh', 0.75);
  else for (const [x, y] of [[-0.05, -0.05], [0.04, 0.02], [-0.03, 0.06]]) pen.disc(lerpColor(toast, look.ink, 0.12), x, y, 0.014);
}

type Machine = (pen: Pen, me: Marcher) => void;
const flag = (me: Marcher, thing: Thing) => (h: Pen) => {
  const { wood, white, colors } = me.kitchen;
  h.line(deep(me.kitchen.look, wood, 0.5), 0.045, [0, 0.14], [0.02, -0.34]);
  h.line(wood, 0.026, [0, 0.14], [0.02, -0.34]);
  h.box(white, -0.19, -0.64, 0.42, 0.32, 0.02);
  h.at(0.02, -0.48, 0.12, (p) => thing(p, distinct(white, [me.color, colors[0], me.kitchen.look.ink], 80), distinct(white, [me.trim, me.kitchen.look.ink], 80)), 0, false, 0.1);
};

/** A plug that is free at last */
function plug(pen: Pen, { look, white, steel }: Kitchen, color: string) {
  for (const y of [-0.035, 0.035]) pen.line(deep(look, steel, 0.4), 0.034, [0.1, y], [0.2, y]);
  for (const y of [-0.035, 0.035]) pen.line(light(look, steel, 0.4), 0.018, [0.1, y], [0.2, y]);
  pen.form(color, (c) => {
    c.moveTo(-0.06, -0.035);
    c.lineTo(0.02, -0.075);
    c.lineTo(0.11, -0.075);
    c.lineTo(0.11, 0.075);
    c.lineTo(0.02, 0.075);
    c.lineTo(-0.06, 0.035);
    c.closePath();
  });
  pen.line(white, 0.016, [0.05, -0.045], [0.05, 0.045]);
}

const plugThing: Thing = (pen, a, b) => {
  for (const x of [-0.26, 0.26]) pen.line(b, 0.2, [x, -0.86], [x, -0.4]);
  pen.form(a, (c) => c.roundRect(-0.6, -0.42, 1.2, 0.7, [0.1, 0.1, 0.5, 0.5]), 0.08);
  pen.curve(a, 0.2, [[0, 0.3], [0.05, 0.62], [-0.2, 0.9]]);
};

const MACHINES: readonly Machine[] = [
  // The toaster fires a salute
  (pen, me) => {
    const { color, kitchen } = me;
    const { look, steel, white } = kitchen;
    legs(pen, me, 0.34, 0.24);
    for (const x of [-0.13, 0.13]) pen.at(x, -0.78, 0.9, (p) => slice(p, kitchen, false));
    pen.box(color, -0.38, -0.74, 0.76, 0.52, [0.18, 0.18, 0.07, 0.07]);
    pen.flat(light(look, color, 0.4), -0.31, -0.68, 0.42, 0.045, 0.02);
    for (const x of [-0.24, 0.02]) pen.box(look.ink, x, -0.75, 0.22, 0.04, 0.02, 0);
    pen.box(steel, -0.4, -0.29, 0.8, 0.075, 0.03);
    pen.box(steel, 0.37, -0.6, 0.09, 0.1, 0.02);
    smallFace(pen, color, 0, -0.52, 0.12, me.mood, 1.35);
    arms(pen, me, 0.38, -0.44, [-0.54, -0.72], [0.5, -0.86]);
    pen.disc(white, 0.28, -0.35, 0.025);
  },
  // The mixer is the speaker and stands on a pot
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { look, steel, white } = kitchen;
    pen.box(steel, -0.32, -0.26, 0.64, 0.26, [0.02, 0.02, 0.06, 0.06]);
    pen.box(light(look, steel, 0.3), -0.36, -0.31, 0.72, 0.07, 0.03);
    for (const s of [-1, 1]) pen.arc(steel, 0.035, s * 0.36, -0.16, 0.05, s < 0 ? Math.PI / 2 : -Math.PI / 2, s < 0 ? Math.PI * 1.5 : Math.PI / 2);
    pen.at(0, -0.3, 1, (p) => {
      legs(p, { ...me, step: 0 }, 0.24, 0.14);
      p.box(color, -0.3, -0.2, 0.56, 0.1, 0.04);
      p.limb(color, [[-0.18, -0.16], [-0.2, -0.5]], [0.095, 0.085]);
      p.at(0.16, -0.36, 0.2, (q) => {
        q.stroke(deep(look, steel, 0.5), 0.1, (c) => {
          c.moveTo(0, -0.7);
          c.bezierCurveTo(-0.8, 0.5, 0.8, 0.5, 0, -0.7);
          c.lineTo(0, 0.18);
        });
      });
      p.blob(color, [[-0.32, -0.62], [-0.2, -0.78], [0.18, -0.78], [0.38, -0.68], [0.36, -0.52], [0.1, -0.48], [-0.24, -0.46]]);
      p.ball(trim, 0.35, -0.61, 0.055, 0.085);
      smallFace(p, color, 0.02, -0.65, 0.1, 'open', 1.2);
      arms(p, me, 0.24, -0.4, [-0.46, -0.76], [0.52, -0.84]);
    });
    balloon(pen, 'burst', white, [0.52, -1.42], 0.23, 0.17, [0.2, -1.05], 0.02);
    pen.at(0.52, -1.42, 0.12, (p) => boltThing(p, near(look, 44, 0.66), trim), 0, false, 0.1);
  },
  // The fridge does not want to go outside
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { look, steel, white } = kitchen;
    legs(pen, { ...me, step: 0 }, 0.3, 0.12);
    const body = distinct(kitchen.wall, [light(look, color, 0.45), color], 50);
    pen.box(body, -0.34, -1.22, 0.68, 1.12, 0.09);
    pen.line(deep(look, body, 0.55), 0.024, [-0.34, -0.5], [0.34, -0.5]);
    for (const y of [-0.74, -0.4]) pen.box(steel, -0.28, y, 0.045, 0.17, 0.02);
    smallFace(pen, body, 0.02, -0.96, 0.12, 'worried', 1.45);
    pen.limb(trim, [[-0.33, -0.7], [0, -0.66], [0.33, -0.7]], [0.05, 0.055, 0.05]);
    pen.limb(trim, [[0.17, -0.68], [0.22, -0.36]], [0.055, 0.06]);
    pen.at(0.13, -0.27, 0.075, (p) => heartThing(p, near(look, 5, 0.5), white), 0.2, false, 0.1);
    arms(pen, me, 0.34, -0.62, [-0.5, -0.44], [0.48, -0.42]);
  },
  // The kettle is boiling with anger
  (pen, me) => {
    const { kitchen } = me;
    const { look, steel, white, wood } = kitchen;
    const red = look.single ? me.color : near(look, 5, 0.46);
    legs(pen, me, 0.28, 0.22);
    for (const [x, y, r] of [[0.52, -0.96, 0.09], [0.62, -1.12, 0.12], [0.5, -1.28, 0.09]]) pen.ball(white, x, y, r, r * 0.9, 0, 0.012);
    pen.arc(wood, 0.08, 0, -0.72, 0.24, Math.PI * 1.06, Math.PI * 1.94);
    pen.limb(red, [[0.24, -0.42], [0.42, -0.6], [0.46, -0.78]], [0.1, 0.06, 0.045]);
    pen.form(red, (c) => {
      c.moveTo(-0.38, -0.2);
      c.bezierCurveTo(-0.4, -0.62, -0.24, -0.76, 0, -0.76);
      c.bezierCurveTo(0.24, -0.76, 0.4, -0.62, 0.38, -0.2);
      c.closePath();
    });
    pen.ball(steel, 0, -0.8, 0.055);
    pen.ball(steel, 0, -0.74, 0.17, 0.045);
    pen.box(steel, -0.4, -0.26, 0.8, 0.07, 0.03);
    smallFace(pen, red, 0, -0.52, 0.12, 'angry', 1.45);
    arms(pen, me, 0.35, -0.4, [-0.52, -0.66], [0.54, -0.44]);
  },
  // Blender
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { look, glass } = kitchen;
    legs(pen, me, 0.24, 0.2);
    pen.poly(glass, [[-0.27, -1.0], [0.27, -1.0], [0.19, -0.46], [-0.19, -0.46]]);
    pen.facet(trim, [-0.235, -0.82], [0.235, -0.82], [0.185, -0.48], [-0.185, -0.48]);
    for (const [x, y] of [[-0.08, -0.7], [0.1, -0.62], [0.02, -0.76]]) pen.disc(light(look, trim, 0.5), x, y, 0.035);
    pen.box(color, -0.29, -1.08, 0.58, 0.09, 0.04);
    pen.poly(color, [[-0.2, -0.47], [0.2, -0.47], [0.29, -0.18], [-0.29, -0.18]]);
    smallFace(pen, color, 0, -0.36, 0.09, me.mood, 1.1);
    arms(pen, me, 0.24, -0.34, [-0.46, -0.5], [0.44, -0.66], flag(me, plugThing));
  },
  // Coffee machine
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { look, steel, glass } = kitchen;
    legs(pen, me, 0.32, 0.2);
    pen.box(color, -0.34, -0.98, 0.68, 0.26, 0.06);
    pen.box(color, -0.34, -0.8, 0.22, 0.6, 0.02);
    pen.box(steel, -0.36, -0.27, 0.72, 0.09, 0.03);
    pen.ball(glass, 0.12, -0.42, 0.18, 0.15);
    pen.clip((c) => c.ellipse(0.12, -0.42, 0.18, 0.15, 0, 0, TAU), () => pen.flat(near(look, 24, 0.26), -0.1, -0.44, 0.5, 0.2));
    pen.box(trim, 0.03, -0.62, 0.18, 0.06, 0.02);
    smallFace(pen, color, 0.02, -0.87, 0.11, me.mood, 1.15);
    arms(pen, me, 0.34, -0.72, [-0.54, -0.5], [0.52, -0.96]);
  },
  // Microwave
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { look, white } = kitchen;
    legs(pen, me, 0.36, 0.24);
    pen.box(color, -0.45, -0.78, 0.9, 0.56, 0.07);
    pen.box(lerpColor(look.ink, look.pale, 0.16), -0.39, -0.71, 0.58, 0.42, 0.05);
    smallFace(pen, look.ink, -0.1, -0.52, 0.11, me.mood, 1.3);
    pen.box(near(look, 46, 0.76), 0.25, -0.7, 0.14, 0.07, 0.015, 0.01);
    for (let k = 0; k < 6; k++) pen.disc(k === 4 ? trim : white, 0.285 + (k % 2) * 0.07, -0.56 + Math.floor(k / 2) * 0.09, 0.022);
    arms(pen, me, 0.45, -0.46, [-0.6, -0.7], [0.6, -0.74], flag(me, boltThing));
  },
  // Iron
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { steel } = kitchen;
    legs(pen, me, 0.34, 0.2);
    pen.stroke(deep(kitchen.look, trim, 0.6), 0.115, (c) => {
      c.moveTo(-0.28, -0.52);
      c.bezierCurveTo(-0.3, -0.92, 0.1, -0.86, 0.2, -0.56);
    });
    pen.stroke(trim, 0.085, (c) => {
      c.moveTo(-0.28, -0.52);
      c.bezierCurveTo(-0.3, -0.92, 0.1, -0.86, 0.2, -0.56);
    });
    pen.form(color, (c) => {
      c.moveTo(-0.42, -0.26);
      c.lineTo(-0.38, -0.56);
      c.quadraticCurveTo(0.24, -0.64, 0.52, -0.26);
      c.closePath();
    });
    pen.poly(steel, [[-0.44, -0.28], [0.54, -0.28], [0.6, -0.17], [-0.44, -0.17]]);
    smallFace(pen, color, -0.02, -0.42, 0.11, me.mood, 1.2);
    arms(pen, me, 0.36, -0.36, [-0.58, -0.58], [0.6, -0.62]);
  },
  // Kitchen scales, always correct
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { look, steel, white } = kitchen;
    legs(pen, me, 0.3, 0.2);
    pen.poly(color, [[-0.24, -0.72], [0.24, -0.72], [0.36, -0.18], [-0.36, -0.18]]);
    pen.ball(white, 0, -0.46, 0.2);
    for (let i = 0; i < 12; i++) pen.line(look.ink, 0.012, polar(0.16, (i / 12) * TAU, 0, -0.46), polar(0.185, (i / 12) * TAU, 0, -0.46));
    smallFace(pen, white, 0, -0.48, 0.07, me.mood, 1);
    pen.form(steel, (c) => {
      c.moveTo(-0.4, -0.84);
      c.quadraticCurveTo(0, -0.66, 0.4, -0.84);
      c.closePath();
    });
    for (const [x, c] of [[-0.14, trim], [0.06, near(look, 130, 0.46)], [0.22, trim]] as const) pen.ball(c, x, -0.9, 0.09);
    arms(pen, me, 0.3, -0.42, [-0.52, -0.6], [0.54, -0.6]);
  },
  // Radio
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { look, white } = kitchen;
    legs(pen, me, 0.32, 0.22);
    pen.line(lerpColor(look.ink, look.pale, 0.4), 0.026, [0.24, -0.7], [0.42, -1.12]);
    pen.ball(trim, 0.42, -1.13, 0.035);
    pen.box(color, -0.42, -0.74, 0.84, 0.54, 0.12);
    for (const s of [-1, 1]) {
      pen.ball(deep(look, color, 0.4), s * 0.23, -0.4, 0.13);
      pen.arc(trim, 0.03, s * 0.23, -0.4, 0.075, 0, TAU);
    }
    pen.box(white, -0.16, -0.68, 0.32, 0.07, 0.02, 0.01);
    smallFace(pen, color, 0, -0.5, 0.07, me.mood, 0.95);
    arms(pen, me, 0.42, -0.5, [-0.58, -0.78], [0.58, -0.8]);
    for (const [x, y] of [[-0.66, -1.0], [0.72, -0.98]]) pen.at(x, y, 0.13, (p) => noteThing(p, distinct(kitchen.wall, [trim, look.ink, white], 80), color), 0.1, false, 0.1);
  },
  // Waffle iron with its mouth wide open
  (pen, me) => {
    const { color, trim, kitchen } = me;
    const { toast, crust, look } = kitchen;
    legs(pen, me, 0.3, 0.22);
    pen.at(0, -0.44, 1, (p) => {
      p.box(color, -0.38, -0.36, 0.76, 0.24, [0.2, 0.2, 0.03, 0.03]);
      smallFace(p, color, 0, -0.27, 0.12, me.mood === 'open' ? 'laugh' : me.mood, 1.1);
    }, -0.24);
    pen.box(crust, -0.32, -0.45, 0.68, 0.09, 0.03);
    for (let k = 0; k < 6; k++) pen.flat(toast, -0.29 + k * 0.11, -0.44, 0.07, 0.05, 0.01);
    pen.box(color, -0.38, -0.37, 0.76, 0.18, [0.03, 0.03, 0.1, 0.1]);
    pen.limb(deep(look, trim, 0.2), [[0.36, -0.3], [0.56, -0.3]], [0.04, 0.045]);
    arms(pen, me, 0.36, -0.3, [-0.56, -0.62], [0.46, -0.12]);
  },
];

// scheme-mode: semantic
export const toasterCableRebellion: PatternGenerator = {
  name: 'toaster-cable-rebellion',
  displayName: 'Toaster Cable Rebellion',
  description:
    'The kitchen machines have pulled their own plugs and march: the toaster fires bread as a salute, the mixer makes a speech from a pot, the kettle boils with anger, and the fridge does not want to go outside.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const machineSize = getParam(options, paramDefs, 'machineSize');
    const cableLoops = getParam(options, paramDefs, 'cableLoops');
    const bread = getParam(options, paramDefs, 'bread');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 66);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, MACHINES.length);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const colors = turned(dyes(look), hue * 8);
    const wall = single ? lerpColor(bg, night ? pale : ink, night ? 0.12 : 0.1) : night ? lerpColor(bg, near(look, 190, 0.3), 0.5) : lerpColor(near(look, 185, 0.76), pale, 0.45);
    const tile = lerpColor(wall, night ? pale : near(look, 195, 0.6), night ? 0.08 : 0.28);
    const floor = single ? lerpColor(bg, night ? pale : ink, night ? 0.22 : 0.24) : night ? lerpColor(bg, near(look, 30, 0.4), 0.5) : lerpColor(near(look, 36, 0.78), pale, 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const kitchen: Kitchen = {
      look, wall, white, colors,
      steel: lerpColor(ink, pale, 0.66),
      glass: lerpColor(near(look, 200, 0.8), pale, 0.5),
      wood: single ? lerpColor(ink, pale, 0.4) : near(look, 28, 0.44),
      toast: single ? lerpColor(ink, pale, 0.9) : lerpColor(near(look, 36, 0.8), pale, 0.25),
      crust: single ? lerpColor(ink, pale, 0.5) : near(look, 28, 0.5),
    };

    const [cell, row] = [1.36, 2.02];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(wall, -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy + 1.5, row, sy, 0)) {
      const y = sy + j * row;
      const shift = sx + wrap(j, 2) * cell * 0.5;
      // Tiles on the wall and on the floor
      const t = cell / 5;
      for (const i of span(-hx, hx, t, sx)) for (let k = 0; k < 5; k++) if (wrap(i + k, 2)) {
        const top = Math.max(y - 1.28, y - (k + 1) * t + 0.02);
        pen.flat(tile, sx + i * t, top, t, y - k * t + 0.02 - top);
      }
      pen.flat(floor, -hx, y - 0.12, hx * 2, 0.86);
      pen.flat(deep(look, floor, 0.35), -hx, y - 0.15, hx * 2, 0.045);
      const wide = cell / 3;
      const dark = deep(look, floor, 0.1);
      for (const i of span(-hx - 1, hx + 1, wide, shift)) for (let k = 0; k < 2; k++) if (wrap(i + k, 2)) {
        const [y0, y1] = [y - 0.1 + k * 0.42, y + 0.32 + k * 0.42];
        const lean = (at: number, py: number) => shift + (at + (py - y) * 0.5) * wide;
        pen.facet(dark, [lean(i, y0), y0], [lean(i + 1, y0), y0], [lean(i + 1, y1), y1], [lean(i, y1), y1]);
      }
      const cols = span(-hx, hx, cell, shift, 2);
      const crew = cols.map((i) => {
        const own = rolls(place(i, j), 8);
        const at = wrap(i + j * 2, colors.length);
        const color = distinct(wall, [colors[at], ...turned(colors, at + 1)], 75);
        const trim = distinct(color, [colors[wrap(at + 2, colors.length)], colors[wrap(at + 1, colors.length)], white, ink], 80);
        return { x: shift + i * cell, own, what: dealt(deck, i + j * 5), me: { kitchen, color, trim, mood: (['laugh', 'angry', 'open', 'smile'] as const)[Math.floor(own[0] * 4)], step: own[1] < 0.5 ? 1 : -1 } satisfies Marcher };
      });
      // Every cable starts at the feet, coils through its neighbours and ends in a plug
      const cords: Strand[] = [];
      const plugs: { at: Dot; turn: number; color: string }[] = [];
      for (const [n, { x, own, me }] of crew.entries()) {
        if (!see(x + cell * 0.8, y + 0.3, cell * 1.4)) continue;
        const color = distinct(floor, [me.color, me.trim, ink, white], 90);
        const low = y + (wrap(n + cols[0], 2) ? 0.42 : 0.33);
        const long = cell * (0.98 + own[2] * 0.2);
        const r = Math.min(0.17, 0.3 / Math.sqrt(cableLoops));
        const count = 26 * cableLoops + 16;
        const points: Dot[] = [];
        for (let k = 0; k <= 14; k++) points.push([x - 0.04 - 0.34 * Math.sin((k / 14) * Math.PI) ** 0.8, mix(y - 0.2, low + r * 0.72, k / 14)]);
        for (let k = 1; k <= count; k++) {
          const u = k / count;
          const angle = Math.PI / 2 - u * TAU * cableLoops;
          points.push([x - 0.04 + u * long + Math.cos(angle) * r * 1.15, low + Math.sin(angle) * r * 0.72]);
        }
        cords.push({ points, color, width: 0.062 });
        const [a, b] = [points[points.length - 3], points[points.length - 1]];
        plugs.push({ at: b, turn: Math.atan2(b[1] - a[1], b[0] - a[0]), color });
      }
      for (const { x, me: { step } } of crew) pen.disc(withAlpha(ink, 0.16), x + step * 0.02, y + 0.005, 0.42, 0.06);
      weaveStrands(pen, cords);
      for (const { at, turn, color } of plugs) pen.at(...at, 1.15, (p) => plug(p, kitchen, color), turn);
      // Bread flies in a bow over the toaster and its neighbours
      for (const { x, own, what } of crew) {
        if (!see(x, y - 0.8, 1.3)) continue;
        const salute = what === 0 ? 7 : 1;
        for (let k = 0; k < salute; k++) {
          const u = (k + 0.7) / salute;
          if (wrap(k * 0.37 + own[3], 1) > bread) continue;
          const side = what === 0 ? (k % 2 ? 1 : -1) : 1;
          const [bx, by] = what === 0 ? [side * u * 0.92, -1.08 - Math.sin(u * 2.6) * 0.42] : [side * 0.7, -1.16];
          pen.at(x + bx, y + by, 0.86, (p) => slice(p, kitchen, k % 3 === 1), side * u * 1.4 + own[5] - own[4] * 0.6);
          if (what === 0) for (const s of [-1, 1]) pen.line(withAlpha(white, 0.8), 0.018, [x + bx * 0.72 + s * 0.05, y + by + 0.16], [x + bx * 0.56 + s * 0.05, y + by + 0.3]);
        }
      }
      for (const { x, own, me, what } of crew) if (see(x, y - 0.7, 1.1)) pen.at(x, y + 0.03, machineSize, (p) => MACHINES[what](p, me), (own[6] - 0.5) * 0.09, own[7] < 0.3);
    }
    ctx.restore();
  },
};
