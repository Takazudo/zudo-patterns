import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roofSize', label: 'Roof Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pipeTurns', label: 'Pipe Turns', min: 0.25, max: 0.9, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Strong colours of the palette, one after the other, at the given brightnesses */
const tonesOf = (look: Look, levels: readonly number[], start = 0): string[] =>
  levels.map((level, i) => (look.single ? lerpColor(look.ink, look.pale, level) : toned(look, ring(look.brights, i + start), level)));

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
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
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

/** Height of the front of a gutter */
const LIP = 0.17;
const PIPE = 0.19;

interface Town {
  look: Look;
  line: string;
  white: string;
  gold: string;
  beak: string;
  lit: string;
  night: boolean;
}

// ── Roofs ─────────

/** Tiles over the field between two gutters. All of one roof share two paths, so many tiles stay fast. */
function roof(pen: Pen, design: number, x0: number, x1: number, y0: number, a: string, b: string, line: string) {
  const { ctx } = pen;
  pen.flat(a, x0, y0, x1 - x0, 1);
  const edge = Math.max(0.012, 0.6 / pen.pixel);
  if (design === 0 || design === 1) {
    // Round and pointed scales, from the lowest row up
    const [w, h] = [0.25, 0.2];
    for (let r = 5; r >= 0; r--) for (const tone of [0, 1]) {
      ctx.beginPath();
      const first = Math.round(x0 / w) - 1;
      for (let i = first; i * w < x1 + w; i++) {
        if (wrapIndex(i + r, 2) !== tone) continue;
        const x = (i + (wrapIndex(r, 2) ? 0.5 : 0)) * w;
        const y = y0 + r * h - 0.1;
        ctx.moveTo(x, y);
        if (design) {
          ctx.lineTo(x, y + h * 0.5);
          ctx.lineTo(x + w / 2, y + h * 1.25);
          ctx.lineTo(x + w, y + h * 0.5);
        } else {
          ctx.lineTo(x, y + h * 0.5);
          ctx.bezierCurveTo(x, y + h * 1.4, x + w, y + h * 1.4, x + w, y + h * 0.5);
        }
        ctx.lineTo(x + w, y);
        ctx.closePath();
      }
      ctx.fillStyle = tone ? a : b;
      ctx.fill();
      ctx.strokeStyle = line;
      ctx.lineWidth = edge;
      ctx.stroke();
    }
  } else if (design === 2) {
    // Pantiles: standing waves with a shaded side
    const w = 0.2;
    for (let i = Math.round(x0 / w) - 1; i * w < x1; i++) {
      pen.flat(b, i * w, y0, w * 0.45, 1);
      pen.flat(line, i * w, y0, edge * 1.2, 1);
    }
    ctx.beginPath();
    for (let r = 1; r < 5; r++) for (let i = Math.round(x0 / w) - 1; i * w < x1; i++) {
      ctx.moveTo(i * w, y0 + r * 0.22);
      ctx.quadraticCurveTo((i + 0.5) * w, y0 + r * 0.22 + 0.09, (i + 1) * w, y0 + r * 0.22);
    }
    ctx.strokeStyle = line;
    ctx.lineWidth = edge * 1.5;
    ctx.stroke();
  } else if (design === 3) {
    // Zigzag courses
    const w = 0.25;
    for (let r = -1; r < 6; r += 2) {
      const y = y0 + r * 0.17;
      const top: Dot[] = [];
      for (let i = Math.round(x0 / w) - 1; i * w <= x1 + w; i++) top.push([i * w, y], [(i + 0.5) * w, y + 0.12]);
      pen.facet(b, ...top, ...[...top].reverse().map(([x, v]): Dot => [x, v + 0.17]));
    }
  } else if (design === 4) {
    // Slates in a bond
    const [w, h] = [0.25, 0.167];
    ctx.beginPath();
    for (let r = 0; r < 6; r++) for (let i = Math.round(x0 / w) - 1; i * w < x1; i++) if (wrapIndex(i * 2 + r, 3) === 0) ctx.rect((i + (r % 2) / 2) * w, y0 + r * h, w, h);
    ctx.fillStyle = b;
    ctx.fill();
    ctx.beginPath();
    for (let r = 0; r < 6; r++) {
      ctx.moveTo(x0, y0 + r * h);
      ctx.lineTo(x1, y0 + r * h);
      for (let i = Math.round(x0 / w) - 1; i * w < x1; i++) {
        ctx.moveTo((i + (r % 2) / 2) * w, y0 + r * h);
        ctx.lineTo((i + (r % 2) / 2) * w, y0 + (r + 1) * h);
      }
    }
    ctx.strokeStyle = line;
    ctx.lineWidth = edge;
    ctx.stroke();
  } else {
    // Diamonds
    const w = 0.25;
    for (let r = 0; r < 4; r++) for (let i = Math.round(x0 / w) - 1; i * w < x1; i++) {
      const [x, y] = [(i + 0.5) * w, y0 + (r + 0.5) * w];
      pen.facet(b, [x - w / 2, y], [x, y - w / 2], [x + w / 2, y], [x, y + w / 2]);
    }
  }
}

// ── Marbles, cats, pigeons ─────────

function marble(pen: Pen, look: Look, color: string, x: number, y: number, r = 0.1, turn = 0) {
  pen.ball(color, x, y, r);
  if (r * pen.pixel > 5) {
    const other = lerpColor(color, look.pale, 0.62);
    pen.at(x, y, r, (p) => p.facet(other, [-0.72, 0.3], [-0.1, -0.36], [0.74, -0.34], [0.12, 0.34]), turn);
  }
  pen.disc(look.pale, x - r * 0.36, y - r * 0.42, r * 0.22);
}

interface Coat {
  fur: string;
  dark: string;
}

function catHead(pen: Pen, { fur, dark }: Coat, line: string, x: number, y: number, size: number, look: Dot, mood: 'calm' | 'shock' | 'shut' = 'calm', turn = 0) {
  pen.at(x, y, size, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    for (const s of [-1, 1]) h.facet(near(pen.look, 350, 0.6), [s * 0.76, -0.76], [s * 0.76, -1.12], [s * 0.42, -0.84]);
    for (const d of [-0.22, 0, 0.22]) h.line(dark, 0.09, [d, -0.8], [d * 0.8, -0.5]);
    for (const s of [-1, 1]) {
      if (mood === 'shut') h.arc(line, 0.11, s * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
      else h.disc(line, s * 0.42 + look[0] * 0.12, -0.04 + look[1] * 0.12, mood === 'shock' ? 0.17 : 0.13, mood === 'shock' ? 0.26 : 0.2);
    }
    h.facet(near(pen.look, 350, 0.55), [-0.13, 0.2], [0.13, 0.2], [0, 0.34]);
    if (mood === 'shock') h.disc(line, 0, 0.52, 0.12, 0.16);
    else for (const s of [-1, 1]) h.arc(line, 0.07, s * 0.14, 0.36, 0.14, 0.2, Math.PI - 0.2);
    if (h.pixel > 14) for (const s of [-1, 1]) for (const d of [0.16, 0.36]) h.line(line, 0.045, [s * 0.6, d], [s * 1.3, d + (d - 0.26) * 0.8]);
  }, turn, false, 0.07);
}

/** A cat in a gutter: only what shows above the lip has to be right */
function cat(pen: Pen, coat: Coat, line: string, pose: 'run' | 'sit' | 'back' | 'sleep' | 'reach' | 'crouch', look: Dot) {
  const { fur, dark } = coat;
  const bands = (spots: readonly (readonly [number, number, number])[], tall: number) => spots.forEach(([x, y, lean]) => pen.line(dark, 0.034, [x, y], [x + lean, y + tall]));
  if (pose === 'run') {
    pen.limb(fur, [[-0.3, -0.3], [-0.5, -0.42], [-0.62, -0.34], [-0.72, -0.44]], [0.045, 0.045, 0.04, 0.03]);
    pen.limb(fur, [[-0.24, -0.24], [-0.4, -0.12], [-0.48, 0.04]], [0.09, 0.05, 0.04]);
    pen.limb(fur, [[0.2, -0.24], [0.36, -0.12], [0.5, -0.1]], [0.07, 0.045, 0.04]);
    pen.blob(fur, [[-0.36, -0.3], [-0.1, -0.44], [0.26, -0.42], [0.32, -0.22], [0, -0.14], [-0.32, -0.14]]);
    bands([[-0.2, -0.38, -0.02], [-0.06, -0.42, 0], [0.08, -0.42, 0.02]], 0.12);
    pen.limb(fur, [[0.22, -0.2], [0.3, -0.06], [0.42, 0.02]], [0.06, 0.045, 0.04]);
    catHead(pen, coat, line, 0.38, -0.46, 0.17, look);
  } else if (pose === 'sit' || pose === 'back') {
    pen.limb(fur, [[-0.18, -0.02], [-0.4, -0.04], [-0.46, -0.24], [-0.38, -0.34]], [0.05, 0.05, 0.045, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.24, 0.05);
      c.bezierCurveTo(-0.34, -0.3, -0.12, -0.36, -0.1, -0.56);
      c.lineTo(0.12, -0.56);
      c.quadraticCurveTo(0.26, -0.3, 0.22, 0.05);
      c.closePath();
    });
    bands([[-0.21, -0.2, 0.1], [-0.18, -0.3, 0.09]], 0.02);
    if (pose === 'sit') {
      pen.ball(lerpColor(fur, pen.look.pale, 0.55), 0.03, -0.3, 0.075, 0.12, 0, 0);
      catHead(pen, coat, line, 0.01, -0.64, 0.185, look);
    } else {
      pen.at(0.01, -0.64, 0.185, (h) => {
        h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
        h.ball(fur, 0, 0, 1.02, 0.86);
        h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
        for (const d of [-0.4, 0, 0.4]) h.line(dark, 0.13, [d, -0.6], [d * 0.8, 0.1]);
      }, 0, false, 0.07);
      bands([[0, -0.44, 0], [0.08, -0.36, 0], [-0.08, -0.36, 0]], 0.2);
    }
  } else if (pose === 'sleep') {
    pen.ball(fur, 0, -0.12, 0.42, 0.21);
    bands([[-0.18, -0.29, 0.03], [-0.04, -0.32, 0.02], [0.1, -0.31, 0]], 0.13);
    pen.limb(fur, [[-0.36, -0.04], [-0.44, -0.2], [-0.34, -0.34]], [0.05, 0.05, 0.035]);
    catHead(pen, coat, line, 0.3, -0.18, 0.18, look, 'shut', 0.16);
  } else if (pose === 'reach') {
    pen.limb(fur, [[-0.08, -0.06], [-0.32, -0.1], [-0.42, -0.26]], [0.045, 0.045, 0.03]);
    pen.limb(fur, [[-0.1, 0.02], [0.0, -0.26], [0.04, -0.5]], [0.15, 0.12, 0.09]);
    pen.limb(fur, [[0.08, -0.46], [0.24, -0.6], [0.3, -0.8]], [0.05, 0.042, 0.045]);
    bands([[-0.13, -0.24, 0.1], [-0.1, -0.34, 0.09]], 0.01);
    catHead(pen, coat, line, 0.0, -0.62, 0.18, look);
    pen.limb(fur, [[0.06, -0.38], [0.2, -0.3], [0.28, -0.38]], [0.05, 0.042, 0.042]);
  } else {
    // Hind part up, ready to jump
    pen.limb(fur, [[-0.28, -0.3], [-0.42, -0.5], [-0.34, -0.66], [-0.42, -0.74]], [0.045, 0.045, 0.04, 0.03]);
    pen.blob(fur, [[-0.4, 0.05], [-0.42, -0.24], [-0.24, -0.36], [0.02, -0.24], [0.3, -0.12], [0.3, 0.05]]);
    bands([[-0.3, -0.32, 0], [-0.18, -0.33, 0.02], [-0.06, -0.27, 0.02]], 0.12);
    catHead(pen, coat, line, 0.24, -0.2, 0.18, look);
  }
}

function pigeon(pen: Pen, town: Town, body: string, glow: string) {
  const { look, beak, line } = town;
  for (const x of [-0.05, 0.05]) pen.line(beak, 0.022, [x, -0.06], [x, 0]);
  pen.poly(deep(look, body, 0.72), [[-0.16, -0.2], [-0.36, -0.1], [-0.36, -0.03], [-0.12, -0.08]]);
  pen.limb(body, [[0.08, -0.24], [0.14, -0.4]], [0.075, 0.06]);
  pen.ball(body, 0, -0.18, 0.2, 0.155);
  // It was round, it shone, it was gone
  pen.disc(withAlpha(glow, 0.35), 0.05, -0.15, 0.19);
  pen.disc(glow, 0.05, -0.15, 0.11);
  pen.disc(look.pale, 0.02, -0.19, 0.03);
  pen.blob(deep(look, body, 0.78), [[-0.24, -0.16], [-0.12, -0.27], [-0.01, -0.22], [-0.08, -0.13]]);
  pen.ball(body, 0.15, -0.43, 0.07);
  pen.facet(beak, [0.21, -0.46], [0.31, -0.42], [0.21, -0.4]);
  pen.disc(line, 0.17, -0.445, 0.017);
}

const along = (from: number, to: number, count: number) => Array.from({ length: count }, (_, i) => from + ((to - from) * i) / Math.max(1, count - 1));

interface Scene {
  pen: Pen;
  town: Town;
  coat: (n: number) => Coat;
  glass: (n: number) => string;
  body: string;
}

/** What happens over one length of gutter. The origin is the middle of the lip, in front of which nothing stands. */
const SCENES: readonly ((scene: Scene) => void)[] = [
  // The chase
  ({ pen, town, coat, glass }) => {
    marble(pen, town.look, glass(0), 0.4, -0.03, 0.105, 0.6);
    cat(pen, coat(0), town.line, 'run', [1, 0.6]);
    for (const [y, a] of [[-0.62, -0.3], [-0.5, -0.46]]) pen.line(town.white, 0.022, [a, y], [a + 0.24, y]);
  },
  // Waits, with great patience, at the wrong end
  ({ pen, town, coat, glass }) => {
    along(-0.42, -0.22, 2).forEach((x, i) => marble(pen, town.look, glass(i), x, -0.03, 0.095, i));
    pen.at(0.16, 0, 1, (p) => cat(p, coat(0), town.line, 'sit', [1, 0.2]));
  },
  // The pigeon has had one
  ({ pen, town, coat, glass, body }) => {
    pen.at(0.06, 0, 1.06, (p) => cat(p, coat(0), town.line, 'crouch', [-1, -0.8]));
    pen.at(-0.13, -0.33, 0.98, (p) => pigeon(p, town, body, glass(0)));
  },
  // A sleeper, and the traffic behind him
  ({ pen, town, coat, glass }) => {
    pen.at(0.1, 0, 0.94, (p) => cat(p, coat(0), town.line, 'sleep', [0, 0]));
    along(-0.47, -0.3, 2).forEach((x, i) => marble(pen, town.look, glass(i), x, -0.02, 0.09, i));
    marble(pen, town.look, glass(2), -0.38, -0.17, 0.09);
  },
  // One is on the way down the roof
  ({ pen, town, coat, glass }) => {
    pen.at(-0.12, 0, 0.98, (p) => cat(p, coat(0), town.line, 'reach', [0.8, -0.8]));
    marble(pen, town.look, glass(0), 0.32, -0.66, 0.11, 0.4);
    for (const d of [-0.05, 0.05]) pen.line(town.white, 0.02, [0.34 + d, -0.81], [0.37 + d, -0.92]);
  },
  // Mother goes first, the children count the marbles
  ({ pen, town, coat, glass }) => {
    const own = coat(0);
    pen.at(-0.22, 0, 0.62, (p) => cat(p, own, town.line, 'sit', [1, 0.4]));
    pen.at(0.05, 0, 0.62, (p) => cat(p, coat(1), town.line, 'back', [0, 0]));
    pen.at(0.3, 0, 0.62, (p) => cat(p, own, town.line, 'sit', [-1, 0.4]));
    along(-0.4, 0.44, 3).forEach((x, i) => marble(pen, town.look, glass(i), x, -0.02, 0.075, i));
  },
  // Over the edge: is it still there?
  ({ pen, town, coat, glass }) => {
    const own = coat(0);
    marble(pen, town.look, glass(0), 0.33, -0.03, 0.1, 0.5);
    pen.blob(own.fur, [[-0.4, 0.05], [-0.36, -0.2], [-0.12, -0.3], [0.1, -0.2], [0.12, 0.05]]);
    pen.limb(own.fur, [[-0.34, -0.06], [-0.46, -0.24], [-0.4, -0.4]], [0.045, 0.045, 0.03]);
    catHead(pen, own, town.line, -0.04, -0.2, 0.2, [1, 0.5]);
  },
];

// scheme-mode: semantic — roofs in the middle tones, fur from the warm and pale end, marbles in the pure foregrounds
export const gutterMarbleCats: PatternGenerator = {
  name: 'gutter-marble-cats',
  displayName: 'Gutter Marble Cats',
  description:
    'The gutters of the whole town are one marble run, and it belongs to the cats: some chase, one waits at the wrong end, one sleeps in the traffic, one is stuck in the pipe, and a pigeon has a round belly that glows.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roofSize = getParam(options, paramDefs, 'roofSize');
    const pipeTurns = getParam(options, paramDefs, 'pipeTurns');
    const cats = getParam(options, paramDefs, 'cats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.292, 66) * roofSize;
    const [slideX, slideY, first, hop, hue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const pipeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0076);
    const by = (level: number) => lerpColor(ink, pale, level);
    // The tiles lie on the grid of the cells, so the whole town is moved, not the cells
    ctx.translate(slideX - 0.5, slideY - 0.5);
    const [halfX, halfY] = [width / 2 / unit + 0.5, height / 2 / unit + 0.5];

    const line = lerpColor(ink, near(look, 250, 0.14), single ? 0 : 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const town: Town = {
      look, line, white, night,
      gold: single ? by(0.86) : near(look, 45, 0.76),
      beak: single ? by(0.7) : near(look, 32, 0.66),
      lit: single ? by(0.92) : lerpColor(near(look, 48, 0.8), white, 0.25),
    };
    const roofs = tonesOf(look, single ? [0.34, 0.48, 0.26, 0.42] : night ? [0.3, 0.36, 0.26, 0.34, 0.3, 0.36] : [0.46, 0.4, 0.5, 0.44, 0.42, 0.48], Math.floor(hue * 6));
    const pipes = single ? [by(0.74), by(0.62), by(0.82)] : [lerpColor(near(look, 200, 0.7), white, 0.3), lerpColor(near(look, 40, 0.78), white, 0.3), lerpColor(near(look, 150, 0.7), white, 0.25), lerpColor(near(look, 10, 0.68), white, 0.35)];
    const glasses = tonesOf(look, single ? [0.2, 0.96, 0.34] : [0.58, 0.66, 0.54, 0.7, 0.6], Math.floor(hue * 6) + 2);
    const coats: Coat[] = single
      ? [0.98, 0.84, 0.92].map((level) => ({ fur: by(level), dark: by(level - 0.3) }))
      : [near(look, 32, 0.72), white, lerpColor(near(look, 220, 0.72), pale, 0.4), near(look, 45, 0.82), lerpColor(near(look, 24, 0.66), pale, 0.35)].map((fur) => ({ fur, dark: lerpColor(fur, near(look, 24, 0.3), fur === white ? 0.3 : 0.5) }));

    const turns = (row: number, col: number) => pipeAt(row, col)() < pipeTurns;
    /** The post at the left end of the run that holds this length */
    const startOf = (row: number, col: number) => {
      let at = col;
      while (at > col - 7 && !turns(row, at)) at--;
      return at;
    };
    const rows = repeats(0, 1, halfY, 1);
    const cols = repeats(0, 1, halfX, 1);

    for (const row of rows) for (const col of cols) {
      const id = startOf(row - 1, col);
      const own = rolls(placeAt(row, id, 3), 2);
      const color = ring(roofs, id * 2 + row * 3 + Math.floor(own[0] * 2));
      const dark = deep(look, color, 0.62);
      pen.clip((c) => c.rect(col - 0.012, row - 1, 1.024, 1), () => roof(pen, wrapIndex(id + row * 2 + Math.floor(order * 6), 6), col - 0.012, col + 1.012, row - 1, color, lerpColor(color, dark, 0.42), lerpColor(dark, line, 0.35)));
      // Shade below the gutter above
      pen.flat(withAlpha(line, 0.3), col, row - 1 + LIP - 0.02, 1, 0.07);
    }

    // Windows in some roofs, with somebody who would like to play too
    for (const row of rows) for (const col of cols) {
      if (wrapIndex(col * 3 + row * 4 + Math.floor(first * 11), 11) !== 0) continue;
      const own = rolls(placeAt(row, col, 5), 3);
      const wall = ring(pipes, col + row);
      pen.at(col + 0.5, row, 1, (p) => {
        p.box(wall, -0.3, -0.6, 0.6, 0.66);
        p.poly(deep(look, ring(roofs, col + row + 1), 0.7), [[-0.4, -0.56], [0, -0.82], [0.4, -0.56]]);
        const pane = (c: Ctx) => c.rect(-0.21, -0.5, 0.42, 0.5);
        p.form(own[0] < 0.6 || night ? town.lit : deep(look, wall, 0.5), pane);
        p.clip(pane, () => {
          const coat = pick(coats, own[1]);
          p.ball(coat.fur, 0, 0.02, 0.18, 0.2);
          catHead(p, coat, line, 0, -0.22, 0.15, [own[2] < 0.5 ? -1 : 1, 0.6]);
        });
        for (const s of [-1, 1]) p.box(ring(roofs, col + 2), s * 0.285 - 0.065, -0.52, 0.13, 0.5, 0.01);
      });
    }

    // Gutters: back, contents, front
    for (const row of rows) for (const col of cols) {
      const id = startOf(row, col);
      const color = ring(pipes, id + row * 2 + Math.floor(hop * 4));
      pen.flat(lerpColor(color, line, 0.62), col + (turns(row, col) ? 0.05 : 0), row - 0.045, 1 - (turns(row, col) ? 0.05 : 0) - (turns(row, col + 1) ? 0.05 : 0), 0.08);
    }
    for (const row of rows) for (const col of cols) {
      if (wrapIndex(col * 3 + row * 4 + Math.floor(first * 11), 11) === 0) continue;
      const own = rolls(placeAt(row, col), 5);
      const scene: Scene = {
        pen, town,
        coat: (n) => ring(coats, Math.floor(own[1] * coats.length) + n * 2),
        glass: (n) => ring(glasses, col + row * 2 + n),
        body: single ? by(0.7) : lerpColor(near(look, 230, 0.62), pale, 0.35),
      };
      // Room for the bend of a pipe that ends here
      const bend = (at: number, left: boolean) => turns(row - 1, at) && rolls(placeAt(row - 1, at, 9), 1)[0] < 0.5 === left;
      const [atLeft, atRight] = [bend(col, false), bend(col + 1, true)];
      pen.at(col + 0.5 + (atLeft ? 0.1 : 0) - (atRight ? 0.1 : 0), row, atLeft || atRight ? 0.88 : 1, (p) => {
        if (own[0] < cats) SCENES[wrapIndex(col + row * (hop < 0.5 ? 2 : 3) + Math.floor(first * 7), SCENES.length)]({ ...scene, pen: p });
        else along(-0.3, 0.3, 3).forEach((x, i) => marble(p, look, scene.glass(i), x, -0.03, 0.095, i));
      }, 0, own[2] < 0.5);
    }
    const span = (row: number, col: number) => [col + (turns(row, col) ? 0.04 : -0.006), col + 1 - (turns(row, col + 1) ? 0.04 : -0.006)];
    for (const row of rows) for (const col of cols) {
      const [from, to] = span(row, col);
      pen.flat(line, from - 0.008, row + 0.015, to - from + 0.016, LIP + 0.012);
    }
    for (const row of rows) for (const col of cols) {
      const id = startOf(row, col);
      const color = ring(pipes, id + row * 2 + Math.floor(hop * 4));
      const [from, to] = span(row, col);
      pen.flat(color, from, row + 0.027, to - from, LIP - 0.012);
      pen.flat(lerpColor(color, line, 0.26), from, row + LIP - 0.035, to - from, 0.05);
      pen.flat(lerpColor(color, white, 0.6), from, row + 0.03, to - from, 0.032);
      for (const x of [0.25, 0.75]) pen.box(lerpColor(color, line, 0.45), col + x - 0.018, row + 0.02, 0.036, LIP, 0.01);
    }

    // Pipes: down from the end of one run, round the bend, into the next one
    for (const row of rows) for (const col of cols) {
      if (!turns(row, col)) continue;
      const own = rolls(placeAt(row, col, 9), 4);
      const color = ring(pipes, startOf(row, col - 1) + row * 2 + Math.floor(hop * 4));
      const edge = lerpColor(color, line, 0.8);
      const shine = lerpColor(color, white, 0.6);
      pen.at(col, row, 1, (p) => {
        const run = (c: Ctx) => {
          c.moveTo(0, 0.18);
          c.lineTo(0, 0.5);
          c.bezierCurveTo(0, 0.66, 0.02, 0.7, 0.15, 0.72);
        };
        p.ctx.lineCap = 'butt';
        p.stroke(edge, PIPE + 0.022, run);
        p.stroke(color, PIPE, run);
        p.at(-0.045, 0, 1, (q) => q.line(shine, 0.026, [0, 0.24], [0, 0.5]));
        // The hopper under the gutter, and a clamp
        p.poly(color, [[-0.17, 0.0], [0.17, 0.0], [0.17, 0.13], [0.1, 0.26], [-0.1, 0.26], [-0.17, 0.13]]);
        p.flat(shine, -0.155, 0.018, 0.31, 0.03);
        p.box(lerpColor(color, line, 0.4), -0.12, 0.4, 0.24, 0.045, 0.01);
        const stuck = own[1] < 0.42 && own[2] < cats;
        if (stuck) {
          // Went in as liquid, came out as cat
          const coat = pick(coats, own[3]);
          for (const y of [0.66, 0.8]) p.limb(coat.fur, [[0.16, y], [0.33, y + 0.05]], [0.045, 0.045]);
          p.ball(lerpColor(color, line, 0.3), 0.17, 0.72, 0.05, 0.15);
          catHead(p, coat, line, 0.27, 0.71, 0.155, [0, 0.6], 'shock', 0.1);
        } else {
          p.ball(lerpColor(color, line, 0.3), 0.17, 0.72, 0.05, 0.13);
          p.disc(line, 0.18, 0.72, 0.028, 0.095);
          if (own[1] < 0.8) marble(p, look, ring(glasses, row + col), 0.27, 0.78, 0.09, 0.5);
        }
      }, 0, own[0] < 0.5);
    }
    ctx.restore();
  },
};
