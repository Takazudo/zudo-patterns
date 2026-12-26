import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jellySize', label: 'Jelly Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wobble', label: 'Wobble', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'party', label: 'Party', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};

// ── Jellies. One is one unit high and stands on y = 0. ─────────

interface Mould {
  /** Half width at even steps from the foot to the top */
  sides: readonly number[];
  /** Number of ribs, or rings for a mould without ribs */
  ribs: number;
  rings?: boolean;
  /** Scallops at the foot */
  foot: number;
  crown: 'round' | 'points' | 'puffs' | 'flat' | 'spire';
}
const MOULDS: readonly Mould[] = [
  { sides: [0.36, 0.35, 0.31, 0.25, 0.2], ribs: 5, foot: 5, crown: 'round' },
  { sides: [0.4, 0.38, 0.29, 0.28, 0.17], ribs: 6, foot: 6, crown: 'puffs' },
  { sides: [0.32, 0.31, 0.3, 0.28, 0.27], ribs: 5, foot: 5, crown: 'points' },
  { sides: [0.4, 0.33, 0.27, 0.2, 0.07], ribs: 4, foot: 5, crown: 'spire' },
  { sides: [0.4, 0.36, 0.34, 0.24, 0.23], ribs: 3, rings: true, foot: 7, crown: 'flat' },
  { sides: [0.3, 0.35, 0.36, 0.33, 0.24], ribs: 7, foot: 7, crown: 'round' },
  { sides: [0.38, 0.29, 0.25, 0.3, 0.29], ribs: 5, foot: 5, crown: 'puffs' },
  { sides: [0.36, 0.38, 0.3, 0.3, 0.2], ribs: 4, rings: true, foot: 6, crown: 'round' },
];

type Tune = 'bass' | 'drum' | 'violin' | 'horn' | 'maracas' | 'accordion' | 'triangle' | 'singer' | 'laugher' | 'banjo';
const TUNES: readonly Tune[] = ['bass', 'laugher', 'violin', 'drum', 'horn', 'singer', 'banjo', 'maracas', 'accordion', 'triangle'];

interface Jelly {
  mould: Mould;
  color: string;
  second: string;
  fruit: string;
  /** Sideways shift at a height from 0 to 1 */
  sway: (h: number) => number;
  mood: 'calm' | 'sing' | 'laugh' | 'fear' | 'cool';
  fruitKind: number;
  layered: boolean;
}

function drawJelly(pen: Pen, { mould, color, second, fruit, sway, mood, fruitKind, layered }: Jelly) {
  const { look, pixel } = pen;
  const { sides, ribs, rings, foot, crown } = mould;
  const last = sides.length - 1;
  const half = (h: number) => {
    const f = Math.min(last - 0.001, Math.max(0, h * last));
    const i = Math.floor(f);
    const t = f - i;
    return mix(sides[i], sides[i + 1], t * t * (3 - 2 * t));
  };
  const at = (u: number, h: number): Dot => [sway(h) + u * half(h), -h];
  const [clear, dark, bright] = [lerpColor(color, look.pale, 0.12), deep(look, color, 0.34), lerpColor(color, look.pale, 0.55)];
  const outline = (c: Ctx) => {
    c.moveTo(...at(-1, 0.03));
    for (let i = 1; i <= 12; i++) c.lineTo(...at(-1, 0.03 + (i / 12) * 0.89));
    const [l, r] = [at(-1, 0.92), at(1, 0.92)];
    const lift = (u: number, up: number): Dot => [mix(l[0], r[0], u), l[1] - up];
    if (crown === 'round') c.bezierCurveTo(l[0], l[1] - 0.11, r[0], r[1] - 0.11, ...r);
    else if (crown === 'flat') c.quadraticCurveTo(...lift(0.5, 0.05), ...r);
    else if (crown === 'spire') c.quadraticCurveTo(...lift(0.5, 0.2), ...r);
    else if (crown === 'points') {
      for (let i = 0; i < 5; i++) {
        c.lineTo(...lift((i + 0.5) / 5, 0.12));
        c.lineTo(...lift((i + 1) / 5, 0.02));
      }
    } else for (let i = 0; i < 4; i++) c.quadraticCurveTo(...lift((i + 0.5) / 4, 0.15), ...lift((i + 1) / 4, 0.02));
    for (let i = 12; i >= 0; i--) c.lineTo(...at(1, 0.03 + (i / 12) * 0.89));
    for (let i = foot - 1; i >= 0; i--) {
      const [a, b] = [((i + 1) / foot) * 2 - 1, (i / foot) * 2 - 1];
      c.quadraticCurveTo(((a + b) / 2) * half(0), 0.055, b * half(0), -0.03);
    }
    c.closePath();
  };
  pen.form(clear, outline, pen.rim, dark);
  pen.clip(outline, () => {
    // Ribs: a dark seam and a light back for each, leaning with the wobble
    if (layered) for (const [h0, h1] of [[0.1, 0.26], [0.66, 0.8]] as const) pen.form(withAlpha(second, 0.75), (c) => {
      c.moveTo(...at(-1.1, h0));
      c.quadraticCurveTo(sway(h0), -h0 + 0.05, ...at(1.1, h0));
      c.lineTo(...at(1.1, h1));
      c.quadraticCurveTo(sway(h1), -h1 + 0.05, ...at(-1.1, h1));
    }, 0);
    if (rings) for (let i = 1; i <= ribs * 2; i++) {
      const h = i / (ribs * 2 + 1);
      pen.curve(withAlpha(dark, 0.55), 0.022, [at(-1.05, h), [sway(h), -h + 0.05], at(1.05, h)]);
      pen.curve(withAlpha(bright, 0.8), 0.018, [at(-1.05, h - 0.03), [sway(h), -h + 0.08], at(1.05, h - 0.03)]);
    } else for (let i = 0; i <= ribs; i++) {
      const u = (i / ribs) * 2 - 1;
      const bend = Math.sin((u * Math.PI) / 2);
      pen.curve(withAlpha(dark, 0.5), 0.022, [0, 0.25, 0.5, 0.75, 1].map((h) => at(bend, h)));
      const mid = Math.sin(((u - 1 / ribs) * Math.PI) / 2);
      if (i > 0) pen.curve(withAlpha(bright, 0.55), 0.034, [0.04, 0.3, 0.6, 0.86].map((h) => at(mid, h)));
    }
    // Fruit that hangs inside
    if (pixel > 30) for (let i = 0; i < 6; i++) {
      const [u, h] = [((i * 0.618 + 0.13) % 1) * 1.5 - 0.75, 0.08 + ((i * 0.38 + 0.05) % 1) * 0.28 + (i > 3 ? 0.55 : 0)];
      const [fx, fy] = at(u, h);
      if (fruitKind === 0) pen.ball(withAlpha(fruit, 0.9), fx, fy, 0.036, 0.036, 0, 0.01);
      else if (fruitKind === 1) {
        pen.ball(withAlpha(fruit, 0.9), fx, fy, 0.05, 0.05, 0, 0.01);
        for (let k = 0; k < 3; k++) pen.line(withAlpha(look.pale, 0.9), 0.01, polar(0.04, k * 1.05, fx, fy), polar(0.04, k * 1.05 + Math.PI, fx, fy));
      } else if (fruitKind === 2) pen.form(withAlpha(fruit, 0.9), (c) => MOTIFS.stars(c, fx, fy, 0.05, 0, 0), 0.01);
      else pen.box(withAlpha(fruit, 0.9), fx - 0.035, fy - 0.035, 0.07, 0.07, 0.012, 0.01);
    }
    pen.form(withAlpha(dark, 0.28), (c) => {
      c.moveTo(...at(1.3, 1));
      c.lineTo(...at(0.55, 0.9));
      c.quadraticCurveTo(...at(0.75, 0.5), ...at(0.5, -0.1));
      c.lineTo(...at(1.3, -0.1));
    }, 0);
  });
  // A bold shine
  pen.curve(lerpColor(look.pale, '#ffffff', 0.6), 0.05, [at(-0.72, 0.44), at(-0.74, 0.62), at(-0.68, 0.78)]);
  pen.disc(lerpColor(look.pale, '#ffffff', 0.6), ...at(-0.72, 0.34), 0.028);

  // The face
  const [fx, fy] = at(0.08, 0.53);
  pen.disc(lerpColor(color, look.pale, 0.3), fx, fy + 0.03, 0.155, 0.115);
  const line = distinct(lerpColor(color, look.pale, 0.3), [look.ink, look.pale], 90);
  for (const side of [-1, 1]) {
    const ex = fx + side * 0.07;
    if (mood === 'laugh') {
      pen.line(line, 0.02, [ex - side * -0.03, fy - 0.03], [ex - side * 0.02, fy]);
      pen.line(line, 0.02, [ex - side * 0.02, fy], [ex - side * -0.03, fy + 0.025]);
    } else if (mood === 'sing') pen.arc(line, 0.02, ex, fy + 0.005, 0.028, Math.PI + 0.2, TAU - 0.2);
    else if (mood === 'fear') {
      pen.disc(look.pale, ex, fy, 0.034, 0.038);
      pen.disc(look.ink, ex + 0.012, fy - 0.012, 0.016);
    } else pen.disc(line, ex, fy, 0.02, 0.027);
  }
  if (mood === 'cool') {
    for (const side of [-1, 1]) pen.box(look.ink, fx + side * 0.075 - 0.055, fy - 0.035, 0.11, 0.065, [0.01, 0.01, 0.03, 0.03], 0);
    pen.line(look.ink, 0.018, [fx - 0.12, fy - 0.03], [fx + 0.12, fy - 0.03]);
  }
  if (mood === 'laugh') {
    pen.form(line, (c) => {
      c.moveTo(fx - 0.07, fy + 0.055);
      c.quadraticCurveTo(fx, fy + 0.07, fx + 0.07, fy + 0.055);
      c.quadraticCurveTo(fx, fy + 0.19, fx - 0.07, fy + 0.055);
    }, 0);
    for (const side of [-1, 1]) for (const k of [0, 1]) pen.disc(lerpColor(near(look, 205, 0.75), look.pale, 0.3), fx + side * (0.13 + k * 0.05), fy + 0.02 + k * 0.05, 0.015, 0.022);
  } else if (mood === 'sing') pen.disc(line, fx, fy + 0.085, 0.032, 0.04);
  else if (mood === 'fear') pen.curve(line, 0.018, [[fx - 0.05, fy + 0.09], [fx - 0.02, fy + 0.075], [fx + 0.015, fy + 0.09], [fx + 0.05, fy + 0.075]]);
  else pen.arc(line, 0.018, fx, fy + 0.045, 0.045, 0.35, Math.PI - 0.35);
  return at;
}

function cherry(pen: Pen, x: number, y: number, r: number, color: string, leaf: string, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.curve(leaf, 0.18, [[0, -0.8], [0.2, -1.6], [0.8, -2.1]]);
    p.ball(color, 0, 0, 1);
    p.disc(p.look.pale, -0.36, -0.38, 0.24, 0.3, 0.6);
  }, turn, false, 0.12);
}

const [ACROSS, DOWN] = [1.0, 1.42];

// scheme-mode: semantic — bg behind the sound bands, foregrounds for see-through jellies and brass
export const jellyWobbleBand: PatternGenerator = {
  name: 'jelly-wobble-band',
  displayName: 'Jelly Wobble Band',
  description:
    'A band of tall see-through jellies plays, and all of them wobble in time. The red one is the bass, a cherry has jumped off, a spoon conducts and everybody fears it, one laughs and cannot stop, and the custard flows under the door to dance too.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jellySize = getParam(options, paramDefs, 'jellySize');
    const wobble = getParam(options, paramDefs, 'wobble');
    const party = getParam(options, paramDefs, 'party');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 130);
    const seed = rolls(forkRand(rand), 10);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, 0.52 + (seed[1] - 0.5) * 0.3];
    const reach = halfX + 0.3;
    const white = lerpColor(pale, '#ffffff', 0.5);
    const red = single ? toned(look, brights[0], 0.42) : near(look, 4, night ? 0.52 : 0.46);
    const gold = near(look, 45, night ? 0.7 : 0.7);
    const wood = toned(look, lerpColor(near(look, 26, 0.5), ink, 0.1), night ? 0.46 : 0.42);
    const leaf = near(look, 125, night ? 0.6 : 0.38);
    const custard = single ? toned(look, brights[0], 0.86) : near(look, 48, 0.84);
    const jellies = single ? [0.4, 0.62, 0.3, 0.75].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, night ? 0.58 : 0.54));
    const phase = seed[2] * TAU;
    const [tuneShift, mouldShift] = [Math.floor(seed[3] * TUNES.length), Math.floor(seed[4] * MOULDS.length)];
    const [tuneStep, mouldStep] = [pick([1, 3, 7, 9], seed[5]), pick([3, 5, 7], seed[6])];

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      const top = y - DOWN + 0.2;
      if (top - 0.2 > halfY || y + 0.36 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;

      // ── Bands of sound: stripes that swing in the same beat as the jellies
      const hue = brights[wrap(row * 2 + Math.floor(seed[7] * 7), brights.length)];
      const tint = (by: number) => (night ? lerpColor(bg, toned(look, hue, 0.4), by * 1.4) : lerpColor(bg, toned(look, hue, 0.72), by));
      pen.flat(tint(0.3), -reach, top, reach * 2, DOWN);
      const wave = (x: number, j: number) => Math.sin(x * 2.6 + phase + j * 0.35) * 0.075 * (0.4 + wobble);
      for (let j = 0; j < 7; j++) {
        const level = top + 0.12 + j * 0.175;
        pen.stroke(tint(j % 2 ? 0.55 : 0.74), 0.075, (c) => {
          for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, level + wave(x, j));
        });
      }

      // ── The stage
      const cloth = night ? lerpColor(bg, pale, 0.4) : white;
      pen.flat(cloth, -reach, y - 0.1, reach * 2, 0.3);
      pen.flat(lerpColor(cloth, ink, 0.12), -reach, y - 0.1, reach * 2, 0.02);
      const flounce = 0.2;
      for (let i = Math.floor((-reach - shift) / flounce); i * flounce + shift < reach; i++) pen.form(wrap(i, 2) ? cloth : jellies[wrap(row, jellies.length)], (c) => {
        const x = shift + i * flounce;
        c.moveTo(x, y + 0.12);
        c.lineTo(x + flounce, y + 0.12);
        c.lineTo(x + flounce, y + 0.2);
        c.arc(x + flounce / 2, y + 0.2, flounce / 2, 0, Math.PI);
        c.closePath();
      }, 0.012);
      pen.flat(lerpColor(cloth, ink, 0.25), -reach, y + 0.105, reach * 2, 0.022);

      const [first, last] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      for (let col = first; col <= last; col++) {
        const own = rolls(placeAt(row, col), 14);
        const x = shift + col * ACROSS;
        // Every seventh place belongs to the conductor and the door
        if (wrap(col + row * 3, 6) === 5) {
          // The door, and the custard that comes in below it
          pen.box(wood, x - 0.3, y - 0.98, 0.6, 0.93, [0.3, 0.3, 0, 0], 0.03);
          pen.box(lerpColor(wood, pale, 0.2), x - 0.24, y - 0.9, 0.48, 0.84, [0.24, 0.24, 0, 0]);
          for (const py of [-0.72, -0.36]) pen.box(lerpColor(wood, pale, 0.34), x - 0.14, y + py, 0.28, 0.24, 0.04);
          pen.ball(gold, x + 0.17, y - 0.42, 0.03);
          if (party > own[0] * 0.8) {
            pen.form(custard, (c) => {
              c.moveTo(x - 0.26, y - 0.09);
              c.lineTo(x + 0.26, y - 0.09);
              c.bezierCurveTo(x + 0.34, y - 0.02, x + 0.62, y - 0.04, x + 0.58, y + 0.05);
              c.bezierCurveTo(x + 0.5, y + 0.12, x + 0.2, y + 0.06, x + 0.12, y + 0.1);
              c.bezierCurveTo(x + 0.1, y + 0.3, x - 0.02, y + 0.3, x - 0.04, y + 0.1);
              c.bezierCurveTo(x - 0.2, y + 0.06, x - 0.5, y + 0.12, x - 0.52, y + 0.02);
              c.bezierCurveTo(x - 0.5, y - 0.05, x - 0.3, y - 0.02, x - 0.26, y - 0.09);
            });
            // It has got up already
            const [cx, cy] = [x - 0.32, y + 0.02];
            pen.blob(custard, [[cx - 0.12, cy], [cx - 0.09, cy - 0.24], [cx - 0.02, cy - 0.36], [cx + 0.09, cy - 0.33], [cx + 0.1, cy - 0.16], [cx + 0.15, cy]]);
            for (const [hx, hy] of [[-0.24, -0.34], [0.25, -0.4]] as const) pen.limb(custard, [[cx + hx * 0.3, cy - 0.18], [cx + hx * 0.8, cy - 0.2], [cx + hx, cy + hy]], [0.03, 0.026, 0.03]);
            pen.disc(custard, cx + 0.01, cy - 0.17, 0.07, 0.08);
            for (const side of [-1, 1]) pen.disc(ink, cx + 0.01 + side * 0.036, cy - 0.24, 0.012, 0.016);
            pen.arc(ink, 0.012, cx + 0.01, cy - 0.21, 0.03, 0.3, Math.PI - 0.3);
          }
          continue;
        }
        const spoonHere = wrap(col + row * 3, 6) === 2;
        const tune = TUNES[wrap(col * tuneStep + row * 4 + tuneShift, TUNES.length)];
        const tall = jellySize * (0.86 + own[1] * 0.16) * (spoonHere ? 0.9 : 1);
        const stand = own[2] < 0.5 ? 0.13 : 0.04;
        const foot = y - 0.01 - stand;
        const color = tune === 'bass' ? red : jellies[wrap(col * 2 + row + Math.floor(seed[8] * 7), jellies.length)];
        const second = distinct(color, [jellies[wrap(col + row + 2, jellies.length)], pale], 70);
        const beat = Math.cos(x * 2.6 + phase + 0.8) * wobble;
        const sway = (h: number) => beat * 0.26 * Math.sin(h * 2.3) + Math.sin(h * 7 + phase + col) * 0.02 * wobble;
        const live = own[3] < party;
        const mood: Jelly['mood'] = !live ? 'calm' : spoonHere ? 'fear' : tune === 'laugher' ? 'laugh' : tune === 'singer' || tune === 'horn' ? 'sing' : tune === 'bass' ? 'cool' : 'calm';
        const jelly: Jelly = {
          mould: MOULDS[wrap(col * mouldStep + row * 2 + mouldShift, MOULDS.length)],
          color,
          second,
          fruit: distinct(color, [pick([red, gold, leaf], own[4]), red, gold, pale], 90),
          sway,
          mood,
          fruitKind: Math.floor(own[5] * 4),
          layered: own[6] < 0.4,
        };

        // Plate or stand
        pen.disc(withAlpha(ink, 0.2), x + 0.05, y + 0.02, 0.4, 0.035);
        if (stand > 0.1) {
          pen.poly(white, [[x - 0.05, foot + 0.03], [x + 0.05, foot + 0.03], [x + 0.07, y - 0.01], [x + 0.17, y + 0.02], [x - 0.17, y + 0.02], [x - 0.07, y - 0.01]]);
        }
        pen.ball(white, x, foot + 0.025, 0.47 * jellySize, 0.052);
        pen.disc(withAlpha(color, 0.35), x, foot + 0.018, 0.36 * jellySize, 0.03);

        pen.at(x, foot, tall, (p) => {
          const [shoulder] = [0.4];
          const reachOf = (side: number, h: number): Dot => {
            const f = h * 4;
            const i = Math.min(3, Math.floor(f));
            return [sway(h) + side * 0.86 * mix(jelly.mould.sides[i], jelly.mould.sides[i + 1], f - i), -h];
          };
          const skin = lerpColor(color, ink, 0.12);
          const arm = (side: number, hand: Dot, bend = 0.08) => {
            const from = reachOf(side, shoulder);
            p.limb(skin, [from, [(from[0] + hand[0]) / 2 + side * 0.05, Math.max(from[1], hand[1]) + bend], hand], [0.03, 0.026, 0.03]);
            p.ball(skin, hand[0], hand[1], 0.042);
          };
          // What stands behind
          if (live && tune === 'bass') p.at(0.36, 0, 1, (b) => {
            b.line(ink, 0.04, [0.02, -0.4], [0.1, -1.16]);
            b.blob(wood, [[0.02, -0.66], [0.13, -0.6], [0.12, -0.46], [0.2, -0.3], [0.17, -0.06], [0, -0.01], [-0.18, -0.07], [-0.2, -0.3], [-0.1, -0.46], [-0.1, -0.6]]);
            for (const dx of [-0.015, 0.015]) b.line(pale, 0.009, [dx, -0.14], [0.1 + dx, -1.1]);
            for (const dx of [-0.09, 0.09]) b.curve(ink, 0.018, [[dx, -0.38], [dx * 0.7, -0.32], [dx * 1.1, -0.24]]);
          }, 0.06);
          const at = drawJelly(p, jelly);
          const [tx, ty] = at(0, 0.97);
          // The top: a cherry, cream, or a cherry that has jumped off
          const jump = tune === 'laugher' || tune === 'maracas';
          if (own[7] < 0.5) p.blob(white, [[tx - 0.13, ty + 0.02], [tx - 0.1, ty - 0.06], [tx, ty - 0.12], [tx + 0.1, ty - 0.06], [tx + 0.13, ty + 0.02]]);
          if (own[7] < 0.85) {
            const cy = ty - (own[7] < 0.5 ? 0.14 : 0.06) - (jump ? 0.13 : 0);
            cherry(p, tx + (jump ? 0.1 : 0), cy, 0.055, distinct(color, [red, gold, pale], 60), leaf, jump ? 0.5 : 0);
            if (jump) p.stroke(withAlpha(ink, 0.6), 0.012, (c) => {
              c.arc(tx + 0.04, cy + 0.1, 0.05, Math.PI * 1.1, Math.PI * 1.7);
            });
          }
          if (!live) return;
          const s = reachOf(1, shoulder);
          const l = reachOf(-1, shoulder);
          if (tune === 'bass') {
            arm(1, [0.42, -0.86], 0);
            arm(-1, [0.2, -0.24], 0.05);
          } else if (tune === 'violin') {
            p.at(s[0] + 0.02, s[1] - 0.12, 1, (v) => {
              v.line(ink, 0.024, [0.12, 0], [0.34, -0.04]);
              v.blob(wood, [[-0.12, -0.05], [0, -0.05], [0.06, -0.03], [0.14, -0.05], [0.16, 0.01], [0.13, 0.05], [0.05, 0.03], [-0.01, 0.06], [-0.13, 0.05]]);
              v.line(white, 0.012, [0.1, -0.28], [0.02, 0.24]);
            }, -0.25);
            arm(1, [s[0] + 0.3, s[1] - 0.16]);
            arm(-1, [s[0] - 0.02, s[1] + 0.12]);
          } else if (tune === 'horn') {
            const [mx, my] = at(0.4, 0.45);
            p.limb(gold, [[mx, my], [mx + 0.24, my - 0.04]], [0.018, 0.022]);
            p.stroke(ink, 0.05, (c) => c.ellipse(mx + 0.2, my + 0.02, 0.08, 0.05, 0, 0, TAU));
            p.stroke(gold, 0.03, (c) => c.ellipse(mx + 0.2, my + 0.02, 0.08, 0.05, 0, 0, TAU));
            p.poly(gold, [[mx + 0.22, my - 0.06], [mx + 0.42, my - 0.18], [mx + 0.42, my + 0.1], [mx + 0.22, my - 0.02]]);
            p.ball(lerpColor(gold, ink, 0.3), mx + 0.42, my - 0.04, 0.03, 0.14);
            arm(1, [mx + 0.18, my + 0.06]);
            arm(-1, [mx + 0.08, my + 0.05]);
          } else if (tune === 'drum') {
            p.box(second, -0.21, -0.23, 0.42, 0.23, 0.03);
            p.stroke(white, 0.018, (c) => {
              for (let i = 0; i <= 8; i++) c.lineTo(-0.2 + i * 0.05, i % 2 ? -0.05 : -0.18);
            });
            p.ball(white, 0, -0.24, 0.22, 0.045);
            for (const side of [-1, 1]) {
              arm(side, [side * 0.34, side > 0 ? -0.56 : -0.4]);
              p.line(ink, 0.022, [side * 0.34, side > 0 ? -0.56 : -0.4], [side * 0.12, side > 0 ? -0.42 : -0.27]);
              p.ball(white, side * 0.12, side > 0 ? -0.42 : -0.27, 0.026);
            }
          } else if (tune === 'maracas') for (const side of [-1, 1]) {
            const [hx, hy] = [side * 0.44, -0.62 - side * 0.08];
            arm(side, [hx, hy], 0.02);
            p.line(wood, 0.03, [hx, hy], [hx + side * 0.05, hy - 0.12]);
            p.ball(side > 0 ? gold : red, hx + side * 0.07, hy - 0.19, 0.075, 0.09, side * 0.3);
            for (const k of [-1, 0, 1]) p.disc(white, hx + side * 0.07 + k * 0.03, hy - 0.19 + (k % 2) * 0.03, 0.012);
          } else if (tune === 'accordion') {
            const [ax, ay] = [sway(0.32), -0.3];
            for (let i = 0; i < 8; i++) p.poly(i % 2 ? white : red, [[ax - 0.2 + i * 0.05, ay - 0.13 - (i % 2) * 0.02], [ax - 0.15 + i * 0.05, ay - 0.13 - ((i + 1) % 2) * 0.02], [ax - 0.15 + i * 0.05, ay + 0.11], [ax - 0.2 + i * 0.05, ay + 0.11]], 0.012);
            for (const side of [-1, 1]) {
              p.box(gold, ax + side * 0.24 - 0.04, ay - 0.16, 0.08, 0.29, 0.02);
              for (const k of [0, 1, 2]) p.disc(ink, ax + side * 0.24, ay - 0.1 + k * 0.08, 0.014);
              arm(side, [ax + side * 0.31, ay - 0.02], 0.06);
            }
          } else if (tune === 'triangle') {
            arm(1, [s[0] + 0.2, s[1] - 0.24], 0.02);
            p.line(ink, 0.012, [s[0] + 0.2, s[1] - 0.24], [s[0] + 0.2, s[1] - 0.15]);
            p.stroke(lerpColor(ink, pale, 0.6), 0.03, (c) => {
              c.moveTo(s[0] + 0.2, s[1] - 0.15);
              c.lineTo(s[0] + 0.32, s[1] + 0.05);
              c.lineTo(s[0] + 0.1, s[1] + 0.05);
            });
            arm(-1, [l[0] - 0.12, l[1] - 0.12], 0.05);
          } else if (tune === 'banjo') {
            p.line(wood, 0.04, [sway(0.3) - 0.02, -0.24], [sway(0.3) + 0.42, -0.46]);
            p.ball(gold, sway(0.3) - 0.05, -0.22, 0.14);
            p.ball(white, sway(0.3) - 0.05, -0.22, 0.105, 0.105, 0, 0.01);
            p.line(ink, 0.01, [sway(0.3) - 0.1, -0.2], [sway(0.3) + 0.4, -0.45]);
            arm(1, [sway(0.3) + 0.36, -0.42], 0.05);
            arm(-1, [sway(0.3) - 0.04, -0.2], 0.02);
          } else if (tune === 'singer') {
            const [mx, my] = at(0.7, 0.44);
            p.line(ink, 0.02, [mx + 0.12, my], [mx + 0.14, 0]);
            p.ball(lerpColor(ink, pale, 0.5), mx + 0.1, my - 0.02, 0.045, 0.04, -0.4);
            arm(1, [mx + 0.13, my + 0.1], 0.04);
            arm(-1, [l[0] - 0.16, l[1] - 0.24], 0.02);
          } else {
            // Laughs, holds the belly
            arm(1, [sway(0.3) + 0.12, -0.26], 0.02);
            arm(-1, [sway(0.3) - 0.14, -0.27], 0.02);
            for (const side of [-1, 1]) for (const k of [0, 1]) p.arc(withAlpha(ink, 0.55), 0.014, side * (0.4 + k * 0.05), -0.2, 0.09, side > 0 ? -0.6 : Math.PI - 0.6, side > 0 ? 0.6 : Math.PI + 0.6);
          }
        }, 0, false, 0.015);

        // Notes ride on the bands
        for (let k = 0; k < 2; k++) if (own[8 + k] < party) {
          const [nx, ny] = [x + ACROSS * (0.38 + k * 0.2), top + 0.2 + own[10 + k] * 0.24];
          const note = night ? pale : ink;
          pen.ball(note, nx, ny, 0.034, 0.026, -0.35, 0);
          pen.line(note, 0.016, [nx + 0.03, ny - 0.01], [nx + 0.03, ny - 0.15]);
          pen.curve(note, 0.022, [[nx + 0.03, ny - 0.15], [nx + 0.08, ny - 0.12], [nx + 0.08, ny - 0.06]]);
        }
        // The spoon conducts from a sugar cube
        if (spoonHere) pen.at(x + ACROSS * 0.5, y + 0.09, 0.62, (p) => {
          const silver = lerpColor(ink, pale, 0.76);
          p.box(white, -0.16, -0.16, 0.32, 0.18, 0.03);
          for (const side of [-1, 1]) p.limb(ink, [[side * 0.02, -0.34], [side * 0.07, -0.25], [side * 0.07, -0.16]], [0.018, 0.018, 0.018], 0);
          p.limb(silver, [[0, -0.32], [0, -0.55], [0, -0.78]], [0.045, 0.03, 0.035]);
          p.ball(silver, 0, -0.98, 0.17, 0.24);
          p.disc(lerpColor(silver, white, 0.7), -0.05, -1.05, 0.07, 0.13, 0.2);
          p.poly(ink, [[0, -0.6], [0.09, -0.66], [0.09, -0.54]], 0);
          p.poly(ink, [[0, -0.6], [-0.09, -0.66], [-0.09, -0.54]], 0);
          for (const side of [-1, 1]) {
            p.disc(ink, side * 0.06, -0.96, 0.02, 0.026);
            p.line(ink, 0.02, [side * 0.03, -1.0], [side * 0.1, -1.04]);
          }
          p.arc(ink, 0.018, 0, -0.84, 0.05, Math.PI + 0.4, TAU - 0.4);
          p.limb(silver, [[-0.02, -0.52], [-0.2, -0.46], [-0.32, -0.64]], [0.022, 0.02, 0.022]);
          p.limb(silver, [[0.02, -0.52], [0.2, -0.5], [0.3, -0.72]], [0.022, 0.02, 0.022]);
          p.line(ink, 0.02, [0.3, -0.72], [0.44, -1.02]);
        }, 0, own[12] < 0.5, 0.02);
      }
    }
    ctx.restore();
  },
};
