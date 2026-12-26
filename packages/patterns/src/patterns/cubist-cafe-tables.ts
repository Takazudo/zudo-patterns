import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'planeSize', label: 'Plane Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'viewpoints', label: 'Viewpoints', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'cafe', label: 'Cafe', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Flat planes with a bold edge. What is on them does not care about their shape. ─────────

interface Room {
  look: Look;
  edge: string;
  wood: string;
  darkWood: string;
  marble: string;
  cream: string;
  red: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
  plum: string;
  /** Clothes and cloths */
  cloths: readonly string[];
}

type Fill = 'plain' | 'grain' | 'checks' | 'stripes' | 'dots' | 'veins';
const EDGE = 0.016;

const walk = (points: readonly Dot[]) => (c: Ctx) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

function filled(pen: Pen, { look }: Room, fill: Fill, color: string, [x0, y0, x1, y1]: readonly [number, number, number, number], tint?: string) {
  if (fill === 'plain' || pen.pixel < 44) return;
  const [w, h] = [x1 - x0, y1 - y0];
  if (fill === 'grain') {
    const line = tint ?? deep(look, color, 0.26);
    const n = Math.ceil(h / 0.052);
    for (let j = 0; j <= n; j++) pen.curve(line, j % 3 ? 0.008 : 0.014, Array.from({ length: 6 }, (_, i): Dot => [x0 + (i / 5) * w, y0 + j * 0.052 + Math.sin(i * 1.5 + j * 0.42 + x0 * 3) * 0.022]));
    const [kx, ky] = [x0 + w * 0.6, y0 + h * 0.45];
    for (const r of [0.03, 0.055]) pen.stroke(line, 0.009, (c) => c.ellipse(kx, ky, r * 1.7, r * 0.7, 0.1, 0, TAU));
  } else if (fill === 'checks') {
    const other = tint ?? light(look, color, 0.6);
    const s = 0.105;
    for (let j = 0; j * s < h; j++) for (let i = j % 2; i * s < w; i += 2) pen.flat(other, x0 + i * s, y0 + j * s, s, s);
  } else if (fill === 'stripes') for (let x = x0 + 0.03; x < x1; x += 0.095) pen.flat(tint ?? light(look, color, 0.55), x, y0, 0.04, h);
  else if (fill === 'dots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.1 < w; i++) pen.disc(tint ?? light(look, color, 0.6), x0 + (i + (j % 2) / 2) * 0.1 + 0.03, y0 + j * 0.1 + 0.03, 0.021);
  else for (let i = 0; i < 5; i++) pen.curve(tint ?? deep(look, color, 0.18), 0.008, [[x0 + w * (0.1 + i * 0.2), y0], [x0 + w * (0.24 + i * 0.14), y0 + h * 0.4], [x0 + w * (0.12 + i * 0.2), y0 + h * 0.62], [x0 + w * (0.3 + i * 0.16), y1]]);
}

function plane(pen: Pen, room: Room, color: string, points: readonly Dot[], fill: Fill = 'plain', tint?: string, edge = EDGE) {
  const trace = walk(points);
  pen.form(color, trace, 0);
  if (fill !== 'plain') {
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    pen.clip(trace, () => filled(pen, room, fill, color, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], tint));
  }
  if (edge > 0) pen.stroke(room.edge, edge, trace);
}

const round = (x: number, y: number, rx: number, ry: number, from = 0, to = TAU, n = 22): Dot[] => Array.from({ length: n + 1 }, (_, i): Dot => [x + Math.cos(from + ((to - from) * i) / n) * rx, y + Math.sin(from + ((to - from) * i) / n) * ry]);

// ── On the table: each thing from the side and from above at once ─────────

type Thing = (pen: Pen, room: Room, tint: string) => void;

function cupOf(pen: Pen, room: Room, tint: string) {
  const { look, cream, darkWood } = room;
  plane(pen, room, light(look, tint, 0.5), round(0, 0.14, 0.2, 0.075));
  pen.stroke(room.edge, 0.042, (c) => c.ellipse(0.15, 0.0, 0.075, 0.07, 0, -1.5, 1.7));
  pen.stroke(cream, 0.02, (c) => c.ellipse(0.15, 0.0, 0.075, 0.07, 0, -1.5, 1.7));
  // Its foot is seen from below
  plane(pen, room, deep(look, tint, 0.2), round(0.01, 0.11, 0.07, 0.05));
  plane(pen, room, cream, [[-0.14, -0.08], [0, -0.06], [0, 0.12], [-0.07, 0.11]]);
  plane(pen, room, tint, [[0, -0.06], [0.15, -0.08], [0.08, 0.1], [0, 0.12]]);
  // And the inside from above
  plane(pen, room, cream, round(0, -0.1, 0.15, 0.12));
  plane(pen, room, darkWood, round(0, -0.1, 0.105, 0.082), 'plain', undefined, 0.008);
  pen.arc(light(look, darkWood, 0.5), 0.014, 0, -0.1, 0.06, 2.6, 4.4);
}

const THINGS: readonly Thing[] = [
  cupOf,
  (pen, room, tint) => { // Bottle, half in the light
    const { look, cream } = room;
    plane(pen, room, tint, [[0, -0.58], [-0.05, -0.58], [-0.055, -0.36], [-0.12, -0.24], [-0.12, 0.13], [0, 0.14]]);
    plane(pen, room, deep(look, tint, 0.45), [[0, -0.6], [0.06, -0.6], [0.06, -0.38], [0.13, -0.26], [0.13, 0.12], [0, 0.14]]);
    plane(pen, room, light(look, tint, 0.55), round(0.005, -0.6, 0.055, 0.04));
    plane(pen, room, cream, [[-0.12, -0.16], [0.05, -0.18], [0.05, 0.02], [-0.12, 0.03]]);
    pen.line(tint, 0.014, [-0.09, -0.11], [0.02, -0.12]);
    pen.line(tint, 0.014, [-0.09, -0.06], [-0.02, -0.065]);
    pen.line(light(look, tint, 0.7), 0.02, [-0.085, -0.22], [-0.085, -0.19]);
  },
  (pen, room, tint) => { // Glass
    const { look, cream } = room;
    plane(pen, room, light(look, room.blue, 0.65), round(0.01, 0.13, 0.11, 0.05));
    pen.line(room.edge, 0.03, [0, -0.06], [0.01, 0.12]);
    plane(pen, room, light(look, room.blue, 0.7), [[-0.12, -0.3], [0, -0.3], [0, -0.04], [-0.08, -0.1]]);
    plane(pen, room, light(look, room.blue, 0.4), [[0, -0.3], [0.12, -0.32], [0.09, -0.1], [0, -0.04]]);
    plane(pen, room, tint, [[-0.105, -0.2], [0.108, -0.22], [0.08, -0.1], [0, -0.05], [-0.075, -0.1]]);
    plane(pen, room, cream, round(0, -0.32, 0.12, 0.07));
    plane(pen, room, tint, round(0, -0.32, 0.07, 0.036), 'plain', undefined, 0);
  },
  (pen, room, tint) => { // Fruit in a bowl
    const { look, red, gold, green } = room;
    plane(pen, room, light(look, tint, 0.55), round(0, -0.05, 0.3, 0.17));
    for (const [x, y, r, color] of [[-0.14, -0.1, 0.1, red], [0.13, -0.09, 0.095, gold], [0, -0.16, 0.1, green]] as const) {
      plane(pen, room, color, round(x, y, r, r, 0, TAU, 14));
      plane(pen, room, deep(look, color, 0.2), round(x, y, r, r, -1.3, 1.6, 9), 'plain', undefined, 0.009);
      pen.line(room.edge, 0.014, [x, y - r * 0.8], [x + 0.02, y - r * 1.4]);
    }
    plane(pen, room, tint, [[-0.31, -0.03], [-0.02, 0.0], [-0.02, 0.2], [-0.14, 0.18]], 'stripes');
    plane(pen, room, deep(look, tint, 0.3), [[-0.02, 0.0], [0.3, -0.05], [0.15, 0.16], [-0.02, 0.2]]);
  },
  (pen, room, tint) => { // A paper with lines instead of news
    const { cream, look } = room;
    plane(pen, room, cream, [[-0.3, -0.14], [0.02, -0.2], [0.05, 0.12], [-0.27, 0.17]]);
    plane(pen, room, lerpColor(cream, look.ink, 0.14), [[0.02, -0.2], [0.3, -0.1], [0.3, 0.2], [0.05, 0.12]]);
    pen.facet(tint, [-0.24, -0.09], [-0.1, -0.115], [-0.09, -0.01], [-0.23, 0.02]);
    for (let i = 0; i < 5; i++) {
      pen.line(room.edge, 0.008, [-0.06, -0.1 + i * 0.045], [0.01, -0.112 + i * 0.045]);
      pen.line(room.edge, 0.008, [0.08, -0.11 + i * 0.05], [0.26, -0.045 + i * 0.05]);
    }
    for (const y of [0.05, 0.09]) pen.line(room.edge, 0.008, [-0.23, y + 0.02], [-0.08, y]);
  },
  (pen, room, tint) => { // A pot for coffee with eight sides
    const { look, darkWood } = room;
    const steel = lerpColor(look.pale, look.ink, look.night ? 0.42 : 0.3);
    plane(pen, room, darkWood, [[0.12, -0.32], [0.28, -0.28], [0.27, -0.06], [0.22, -0.06], [0.22, -0.23], [0.12, -0.25]]);
    plane(pen, room, steel, [[-0.1, -0.34], [0, -0.36], [0, -0.12], [-0.07, -0.12]]);
    plane(pen, room, light(look, steel, 0.5), [[0, -0.36], [0.13, -0.34], [0.07, -0.12], [0, -0.12]]);
    plane(pen, room, steel, [[-0.1, -0.34], [-0.2, -0.3], [-0.08, -0.25]]);
    plane(pen, room, light(look, steel, 0.6), [[-0.07, -0.1], [-0.01, -0.1], [-0.02, 0.13], [-0.13, 0.12]]);
    plane(pen, room, deep(look, steel, 0.2), [[-0.01, -0.1], [0.07, -0.1], [0.14, 0.12], [-0.02, 0.13]]);
    plane(pen, room, tint, [[-0.09, -0.36], [0.02, -0.42], [0.12, -0.36], [0.02, -0.32]]);
    pen.disc(room.edge, 0.02, -0.42, 0.024);
  },
  (pen, room) => { // Cards: hearts and diamonds, no figures
    const { cream, red, edge } = room;
    for (const [i, a] of [-0.42, -0.05, 0.34].entries()) pen.at(i * 0.11 - 0.11, Math.abs(i - 1) * 0.02, 1, (p) => {
      plane(p, room, cream, [[-0.09, -0.17], [0.09, -0.17], [0.09, 0.13], [-0.09, 0.13]]);
      const color = i === 1 ? edge : red;
      if (i === 2) for (const s of [-1, 1]) p.disc(color, s * 0.022, -0.035, 0.027);
      p.facet(color, [0, i === 2 ? -0.03 : -0.08], [0.045, -0.02], [0, 0.045], [-0.045, -0.02]);
    }, a);
  },
  (pen, room, tint) => { // Fish on a plate
    const { cream, look, gold, green } = room;
    plane(pen, room, cream, round(-0.01, 0.02, 0.33, 0.2, 1.4, 1.4 + Math.PI));
    plane(pen, room, light(look, tint, 0.62), round(0.01, 0.0, 0.31, 0.22, -1.7, 1.42));
    plane(pen, room, tint, [[-0.24, 0.0], [-0.12, -0.09], [0.05, -0.07], [0.05, 0.06], [-0.1, 0.08]]);
    plane(pen, room, deep(look, tint, 0.3), [[0.05, -0.07], [0.15, -0.01], [0.26, -0.1], [0.25, 0.1], [0.14, 0.02], [0.05, 0.06]]);
    pen.disc(cream, -0.15, -0.02, 0.026);
    pen.disc(room.edge, -0.15, -0.02, 0.013);
    plane(pen, room, gold, round(0.12, -0.13, 0.055, 0.05, 0, TAU, 10), 'plain', undefined, 0.01);
    plane(pen, room, green, [[-0.08, 0.13], [0.0, 0.1], [0.08, 0.14], [0.0, 0.16]], 'plain', undefined, 0.01);
  },
  (pen, room, tint) => { // Two flowers, one jug
    const { look, red, gold, green } = room;
    for (const [x, y, color] of [[-0.12, -0.5, red], [0.12, -0.44, gold]] as const) {
      pen.line(green, 0.026, [0, -0.2], [x, y]);
      for (let i = 0; i < 5; i++) plane(pen, room, i % 2 ? color : light(look, color, 0.3), [[x, y], polar(0.11, i * 1.257, x, y), polar(0.1, i * 1.257 + 0.9, x, y)], 'plain', undefined, 0.009);
      pen.disc(room.edge, x, y, 0.03);
    }
    plane(pen, room, tint, [[-0.08, -0.26], [0.01, -0.25], [0.01, 0.13], [-0.14, 0.09], [-0.15, -0.06]], 'dots');
    plane(pen, room, deep(look, tint, 0.28), [[0.01, -0.25], [0.1, -0.28], [0.15, -0.06], [0.12, 0.09], [0.01, 0.13]]);
    plane(pen, room, light(look, tint, 0.6), round(0.01, -0.265, 0.09, 0.04));
  },
  (pen, room, tint) => { // Croissant and butter
    const { cream, gold, look, wood } = room;
    plane(pen, room, light(look, tint, 0.5), round(0, 0.02, 0.27, 0.17));
    const crust = lerpColor(gold, wood, 0.5);
    for (let i = 0; i < 5; i++) {
      const a = Math.PI + 0.25 + i * 0.53;
      plane(pen, room, i % 2 ? crust : light(look, crust, 0.28), [polar(0.06, a, 0, 0.09), polar(0.21 - Math.abs(i - 2) * 0.022, a - 0.04, 0, 0.09), polar(0.21 - Math.abs(i - 1.5) * 0.02, a + 0.5, 0, 0.09), polar(0.06, a + 0.5, 0, 0.09)], 'plain', undefined, 0.011);
    }
    plane(pen, room, cream, [[0.1, 0.06], [0.2, 0.04], [0.21, 0.11], [0.11, 0.13]]);
  },
];

const BOARD: Thing = (pen, room, tint) => { // Chess, seen from both players
  const board = (points: readonly Dot[], color: string) => {
    plane(pen, room, room.cream, points);
    const [a, b, c, d] = points;
    const spot = (u: number, v: number) => between(between(a, b, u), between(d, c, u), v);
    for (let j = 0; j < 4; j++) for (let i = j % 2; i < 4; i += 2) pen.facet(color, spot(i / 4, j / 4), spot((i + 1) / 4, j / 4), spot((i + 1) / 4, (j + 1) / 4), spot(i / 4, (j + 1) / 4));
  };
  board([[-0.34, -0.14], [0.02, -0.22], [0.02, 0.2], [-0.3, 0.2]], tint);
  board([[0.02, -0.18], [0.36, -0.12], [0.32, 0.22], [0.02, 0.2]], deep(room.look, tint, 0.4));
  for (const [x, y, color] of [[-0.2, -0.04, room.edge], [0.2, 0.0, room.cream], [0.0, 0.1, room.gold], [-0.08, -0.16, room.cream]] as const) {
    plane(pen, room, color, [[x - 0.045, y + 0.05], [x - 0.02, y - 0.06], [x + 0.02, y - 0.06], [x + 0.045, y + 0.05]], 'plain', undefined, 0.01);
    plane(pen, room, color, round(x, y - 0.09, 0.035, 0.038, 0, TAU, 10), 'plain', undefined, 0.01);
  }
};

/** Tips forward, so that nothing on it is hidden. The two halves do not quite agree. */
function table(pen: Pen, room: Room, kind: number, tint: string, view: number) {
  const { look, darkWood, marble, wood } = room;
  kind %= 3;
  plane(pen, room, darkWood, [[-0.06, 0.2], [0.0, 0.2], [0.0, 0.74], [-0.08, 0.72]]);
  plane(pen, room, deep(look, darkWood, 0.35), [[0.0, 0.2], [0.07, 0.2], [0.09, 0.7], [0.0, 0.74]]);
  for (const [x, y] of [[-0.3, 0.86], [0.0, 0.92], [0.32, 0.82]]) plane(pen, room, darkWood, [[-0.03, 0.66], [0.04, 0.66], [x + 0.05, y], [x - 0.05, y - 0.01]]);
  const drop = 0.05 + view * 0.09;
  if (kind === 0) { // Marble
    plane(pen, room, deep(look, marble, 0.3), round(0.0, 0.06, 0.65, 0.42, 0, Math.PI));
    plane(pen, room, marble, round(0, 0, 0.65, 0.42, Math.PI / 2, Math.PI * 1.5), 'veins');
    plane(pen, room, light(look, marble, 0.35), round(0.0, -drop * 0.5, 0.63 + drop * 0.4, 0.42 - drop * 0.3, -Math.PI / 2, Math.PI / 2), 'veins');
  } else if (kind === 1) { // Wood
    plane(pen, room, darkWood, [[-0.6, 0.3], [0.02, 0.4], [0.62, 0.28], [0.62, 0.36], [0.02, 0.48], [-0.6, 0.38]]);
    plane(pen, room, wood, [[-0.5, -0.38], [0.02, -0.4], [0.02, 0.4], [-0.62, 0.3]], 'grain');
    plane(pen, room, light(look, wood, 0.25), [[0.02, -0.4 - drop], [0.56, -0.34], [0.64, 0.28], [0.02, 0.4]], 'grain');
  } else { // Checked cloth that hangs over the edge
    plane(pen, room, tint, [[-0.56, -0.34], [0.0, -0.4], [0.0, 0.38], [-0.64, 0.26]], 'checks', room.cream);
    plane(pen, room, light(look, tint, 0.35), [[0.0, -0.4 - drop], [0.56, -0.32], [0.66, 0.24], [0.0, 0.38]], 'checks', deep(look, tint, 0.1));
    plane(pen, room, deep(look, tint, 0.25), [[-0.64, 0.26], [0.0, 0.38], [0.0, 0.6], [-0.36, 0.5], [-0.6, 0.52]], 'stripes', room.cream);
    plane(pen, room, deep(look, tint, 0.12), [[0.0, 0.38], [0.66, 0.24], [0.6, 0.48], [0.3, 0.5], [0.0, 0.6]], 'stripes', room.cream);
  }
}

// ── Guests: a front face and a profile at the same time ─────────

interface Guest {
  skin: string;
  hair: string;
  top: string;
  second: string;
  hat: string;
  style: number;
  fill: Fill;
  asleep: boolean;
}

/** The head is about half a unit high, its middle is 0, 0 */
function head(pen: Pen, room: Room, { skin, hair, hat, style, asleep }: Guest) {
  const { look, edge } = room;
  const bright = lerpColor(skin, look.pale, 0.2);
  const shade = lerpColor(skin, lerpColor(look.ink, room.plum, 0.4), 0.2);
  const hairLight = lerpColor(hair, look.pale, 0.22);
  // Hair behind
  if (style === 1) {
    plane(pen, room, hair, [[-0.24, -0.2], [0, -0.32], [0.0, 0.34], [-0.3, 0.32]]);
    plane(pen, room, hairLight, [[0, -0.32], [0.24, -0.2], [0.3, 0.26], [0.0, 0.34]]);
  } else if (style === 2) {
    plane(pen, room, hairLight, round(-0.14, -0.33, 0.12, 0.11, 0, TAU, 8));
    plane(pen, room, hair, [[-0.25, 0.04], [-0.22, -0.24], [0.02, -0.33], [0.24, -0.18], [0.24, 0.02]]);
  } else if (style === 3) for (let i = 0; i < 8; i++) plane(pen, room, i % 2 ? hair : hairLight, round(...polar(0.22, Math.PI * (0.86 + i * 0.184), 0, -0.07), 0.1, 0.1, 0, TAU, 9), 'plain', undefined, 0.012);
  // Ears
  plane(pen, room, shade, [[0.18, -0.06], [0.25, -0.08], [0.25, 0.03], [0.17, 0.06]], 'plain', undefined, 0.012);
  // From the front
  plane(pen, room, shade, [[-0.05, -0.27], [0.12, -0.25], [0.2, -0.1], [0.19, 0.1], [0.08, 0.25], [-0.06, 0.26]]);
  plane(pen, room, skin, [[0.03, -0.26], [0.12, -0.25], [0.2, -0.1], [0.2, -0.0], [0.03, -0.08]], 'plain', undefined, 0);
  // From the side
  plane(pen, room, bright, [[0.03, -0.27], [0.03, -0.1], [0.125, 0.035], [0.045, 0.06], [0.075, 0.1], [0.045, 0.125], [0.068, 0.155], [0.035, 0.185], [0.05, 0.255], [-0.08, 0.275], [-0.18, 0.1], [-0.2, -0.13], [-0.1, -0.28]]);
  pen.facet(skin, [-0.18, 0.1], [-0.2, -0.13], [-0.1, -0.02], [-0.08, 0.27]);
  const line = distinct(skin, [edge, look.pale], 60);
  // The eyes look at us and to the side
  const lid = (x: number, y: number, w: number, tilt: number) => pen.at(x, y, 1, (p) => {
    if (asleep) {
      p.arc(line, 0.014, 0, -0.015, w, 0.35, Math.PI - 0.35);
      return;
    }
    p.form(lerpColor(skin, look.pale, 0.42), (c) => {
      c.moveTo(-w, 0);
      c.quadraticCurveTo(0, -w * 0.95, w, 0);
      c.quadraticCurveTo(0, w * 0.8, -w, 0);
    }, 0);
    p.stroke(line, 0.011, (c) => {
      c.moveTo(-w, 0);
      c.quadraticCurveTo(0, -w * 0.95, w, 0);
    });
    p.disc(line, w * 0.15, 0, w * 0.34, w * 0.42);
  }, tilt);
  lid(-0.055, -0.055, 0.05, 0.05);
  lid(0.125, -0.075, 0.042, -0.16);
  pen.line(line, 0.016, [-0.12, -0.13], [-0.04, -0.15], [0.02, -0.13]);
  pen.line(line, 0.014, [0.085, -0.155], [0.17, -0.14]);
  pen.disc(lerpColor(skin, room.red, 0.32), -0.095, 0.07, 0.036, 0.028);
  pen.disc(lerpColor(skin, room.red, 0.4), 0.145, 0.05, 0.028, 0.024);
  pen.curve(line, 0.014, [[0.045, 0.125], [0.0, 0.14], [-0.05, 0.115]]);
  pen.curve(line, 0.013, [[0.09, 0.135], [0.125, 0.13], [0.15, 0.1]]);
  if (style === 4) { // Beard in two planes
    plane(pen, room, hair, [[-0.19, 0.06], [-0.1, 0.13], [0.04, 0.17], [0.05, 0.36], [-0.1, 0.32]]);
    plane(pen, room, hairLight, [[0.04, 0.17], [0.19, 0.08], [0.14, 0.27], [0.05, 0.36]]);
    pen.curve(bright, 0.014, [[-0.04, 0.2], [0.03, 0.22], [0.1, 0.19]]);
  } else if (style !== 5) {
    plane(pen, room, hair, [[-0.21, -0.1], [-0.2, -0.26], [0.02, -0.35], [0.04, -0.19], [-0.08, -0.17]]);
    plane(pen, room, hairLight, [[0.02, -0.35], [0.2, -0.27], [0.23, -0.1], [0.14, -0.18], [0.04, -0.19]]);
  }
  if (style === 0 || style === 5) { // Bowler or beret
    plane(pen, room, hat, [[-0.2, -0.2], [-0.17, -0.4], [0.01, -0.46], [0.01, -0.2]]);
    plane(pen, room, light(look, hat, 0.22), [[0.01, -0.46], [0.18, -0.38], [0.2, -0.2], [0.01, -0.2]]);
    plane(pen, room, deep(look, hat, 0.3), [[-0.31, -0.19], [0.02, -0.24], [0.32, -0.17], [0.02, -0.15]]);
  } else if (style === 2) plane(pen, room, hat, [[-0.03, -0.32], [0.09, -0.4], [0.1, -0.26]], 'plain', undefined, 0.012);
}

function hand(pen: Pen, room: Room, skin: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    plane(p, room, lerpColor(skin, room.look.pale, 0.12), [[-0.05, 0.05], [-0.06, -0.03], [-0.02, -0.08], [0.05, -0.08], [0.06, 0.05]], 'plain', undefined, 0.013);
    for (const k of [-0.02, 0.015]) p.line(lerpColor(skin, room.look.ink, 0.4), 0.009, [k, -0.07], [k + 0.005, -0.02]);
  }, turn);
}

function arm(pen: Pen, room: Room, { skin, top }: Guest, from: Dot, elbow_: Dot, to: Dot, shade: number) {
  const color = shade ? deep(room.look, top, 0.24) : light(room.look, top, 0.14);
  const part = (a: Dot, b: Dot, w0: number, w1: number, c: string) => {
    const t = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
    plane(pen, room, c, [polar(w0, t, ...a), polar(w1, t, ...b), polar(-w1, t, ...b), polar(-w0, t, ...a)]);
  };
  part(from, elbow_, 0.085, 0.075, color);
  part(elbow_, between(elbow_, to, 0.86), 0.072, 0.052, shade ? top : deep(room.look, top, 0.12));
  hand(pen, room, skin, to[0], to[1], Math.atan2(to[1] - elbow_[1], to[0] - elbow_[0]) + Math.PI / 2);
}

/** Shoulders and chest. The neck is at 0, 0. */
function chest(pen: Pen, room: Room, { top, second, skin, fill }: Guest) {
  const { look, cream } = room;
  plane(pen, room, lerpColor(skin, look.ink, 0.12), [[-0.07, -0.14], [0.08, -0.14], [0.1, 0.06], [-0.08, 0.06]]);
  plane(pen, room, top, [[-0.09, -0.01], [0.0, 0.08], [0.0, 0.8], [-0.36, 0.8], [-0.36, 0.14]], fill, lerpColor(top, cream, 0.6));
  plane(pen, room, second, [[0.1, -0.02], [0.35, 0.1], [0.38, 0.8], [0.0, 0.8], [0.0, 0.08]]);
  plane(pen, room, deep(look, second, 0.26), [[0.22, 0.04], [0.35, 0.1], [0.38, 0.8], [0.2, 0.8]], 'plain', undefined, 0.01);
  plane(pen, room, cream, [[-0.09, -0.02], [0.0, 0.08], [0.1, -0.02], [0.07, 0.17], [0.0, 0.1], [-0.08, 0.15]], 'plain', undefined, 0.012);
  for (const y of [0.24, 0.38, 0.52]) pen.disc(room.gold, 0.035, y, 0.018);
}

/** Bent wood, from the front and from the side */
function chair(pen: Pen, room: Room, x: number) {
  const { darkWood, edge } = room;
  for (const [w, color] of [[0.062, edge], [0.034, darkWood]] as const) {
    pen.stroke(color, w, (c) => {
      c.moveTo(x - 0.3, 0.8);
      c.lineTo(x - 0.32, -0.12);
      c.bezierCurveTo(x - 0.3, -0.52, x + 0.3, -0.52, x + 0.32, -0.12);
      c.lineTo(x + 0.34, 0.8);
    });
    pen.stroke(color, w * 0.8, (c) => {
      c.moveTo(x + 0.4, 0.72);
      c.lineTo(x + 0.46, -0.3);
      c.moveTo(x + 0.4, 0.3);
      c.lineTo(x + 0.62, 0.36);
      c.lineTo(x + 0.64, 0.86);
    });
  }
}

function guitar(pen: Pen, room: Room, tint: string) {
  const { look, wood, darkWood, cream, edge } = room;
  // Neck, then one front, then the other
  plane(pen, room, darkWood, [[0.24, -0.06], [0.98, -0.045], [0.98, 0.03], [0.24, 0.045]]);
  for (let i = 0; i < 6; i++) pen.line(cream, 0.009, [0.36 + i * 0.1, -0.055], [0.36 + i * 0.1, 0.04]);
  plane(pen, room, darkWood, [[0.96, -0.08], [1.14, -0.11], [1.15, 0.07], [0.96, 0.06]]);
  for (const x of [1.0, 1.06, 1.12]) for (const y of [-0.12, 0.09]) pen.disc(cream, x, y, 0.022);
  const upper: Dot[] = [[-0.5, 0], [-0.48, -0.2], [-0.34, -0.31], [-0.16, -0.29], [-0.02, -0.17], [0.12, -0.23], [0.25, -0.18], [0.31, 0]];
  const lower: Dot[] = [[-0.56, 0], [-0.53, 0.24], [-0.36, 0.37], [-0.13, 0.33], [0.0, 0.19], [0.14, 0.27], [0.28, 0.2], [0.34, 0]];
  plane(pen, room, lerpColor(wood, tint, 0.45), upper, 'grain');
  plane(pen, room, light(look, wood, 0.32), lower, 'grain');
  // Two sound holes, two views
  plane(pen, room, edge, round(0.03, 0, 0.1, 0.1, Math.PI, TAU, 12));
  plane(pen, room, deep(look, darkWood, 0.5), round(0.0, 0.0, 0.13, 0.085, 0, Math.PI, 12));
  pen.arc(tint, 0.018, 0.03, 0, 0.125, Math.PI, TAU);
  plane(pen, room, darkWood, [[-0.36, -0.1], [-0.3, -0.1], [-0.27, 0.13], [-0.34, 0.13]]);
  for (let i = 0; i < 4; i++) pen.line(cream, 0.007, [-0.32, -0.04 + i * 0.028], [0.0, -0.03 + i * 0.022], [1.0, -0.035 + i * 0.022]);
}

interface Seat { room: Room; own: readonly number[]; k: number; view: number; guest: (i: number) => Guest }
type Scene = (pen: Pen, seat: Seat) => void;

const sits = (pen: Pen, { room }: Seat, guest: Guest, x: number, y = -0.62, nod = 0) => {
  chair(pen, room, x);
  pen.at(x, y, 1, (p) => chest(p, room, guest));
  pen.at(x + 0.01, y - 0.36, 1.08, (p) => head(p, room, guest), nod);
};

const lay = (pen: Pen, { room, own, k }: Seat, spots: readonly Dot[], skip = 0) => spots.forEach(([x, y], i) => {
  pen.at(x, y, 0.86, (p) => nth(THINGS, k * 3 + i * 4 + skip + Math.floor(own[1] * 10))(p, room, nth(room.cloths, k + i * 2 + 1)));
});

const SCENES: readonly Scene[] = [
  (pen, seat) => { // Coffee
    const { room, k, view, own } = seat;
    const guest = seat.guest(0);
    sits(pen, seat, guest, -0.02, -0.62, -0.06);
    table(pen, room, k % 3, nth(room.cloths, k), view);
    lay(pen, seat, [[-0.28, -0.02], [0.16, 0.14]], own[0] < 0.5 ? 1 : 2);
    arm(pen, room, guest, [0.3, -0.44], [0.52, -0.1], [0.34, -0.36], 1);
    arm(pen, room, guest, [-0.32, -0.42], [-0.56, -0.08], [-0.46, 0.12], 0);
    pen.at(0.3, -0.5, 0.95, (p) => cupOf(p, room, nth(room.cloths, k + 2)));
  },
  (pen, seat) => { // Guitar with two fronts
    const { room, k } = seat;
    const guest = seat.guest(1);
    sits(pen, seat, guest, -0.06, -0.7, 0.1);
    arm(pen, room, guest, [0.26, -0.52], [0.52, -0.24], [0.5, -0.46], 1);
    pen.at(-0.06, -0.12, 1.02, (p) => guitar(p, room, nth(room.cloths, k)), -0.42);
    arm(pen, room, guest, [-0.36, -0.5], [-0.6, -0.12], [-0.2, -0.02], 0);
    plane(pen, room, nth(room.cloths, k + 1), [[-0.4, 0.34], [0.0, 0.28], [0.0, 0.62], [-0.5, 0.6]]);
    plane(pen, room, deep(room.look, nth(room.cloths, k + 1), 0.3), [[0.0, 0.28], [0.42, 0.36], [0.46, 0.6], [0.0, 0.62]]);
    pen.at(0, 0.62, 0.6, (p) => table(p, room, 1, nth(room.cloths, k), 0.4));
    pen.at(0.02, 0.58, 0.72, (p) => cupOf(p, room, nth(room.cloths, k + 2)));
  },
  (pen, seat) => { // The waiter comes in seven planes
    const { room, k } = seat;
    const { look, cream, edge, gold } = room;
    const guest = { ...seat.guest(2), top: cream, second: edge, style: seat.guest(2).style === 5 ? 0 : seat.guest(2).style };
    plane(pen, room, deep(look, room.blue, 0.45), [[-0.24, 0.3], [0.0, 0.3], [-0.06, 1.0], [-0.24, 1.0]]);
    plane(pen, room, edge, [[0.0, 0.3], [0.26, 0.3], [0.32, 0.96], [0.12, 1.0]]);
    pen.at(0, -0.7, 1, (p) => chest(p, room, { ...guest, fill: 'plain' }));
    plane(pen, room, cream, [[-0.32, 0.0], [0.02, 0.04], [-0.02, 0.76], [-0.36, 0.7]], 'stripes', lerpColor(cream, room.blue, 0.4));
    plane(pen, room, lerpColor(cream, look.ink, 0.18), [[0.02, 0.04], [0.34, -0.02], [0.4, 0.62], [-0.02, 0.76]]);
    plane(pen, room, room.red, [[-0.02, -0.63], [-0.13, -0.7], [-0.12, -0.56], [0.0, -0.61], [0.14, -0.55], [0.14, -0.7]], 'plain', undefined, 0.012);
    pen.at(0.01, -1.06, 1.08, (p) => head(p, room, guest), 0.04);
    arm(pen, room, { ...guest, top: cream }, [-0.3, -0.5], [-0.48, -0.12], [-0.2, 0.02], 0);
    plane(pen, room, room.gold, [[-0.36, 0.0], [-0.1, -0.02], [-0.12, 0.34], [-0.3, 0.32]], 'stripes', cream);
    arm(pen, room, { ...guest, top: cream }, [0.32, -0.5], [0.62, -0.42], [0.56, -0.82], 1);
    // The tray, from below and from above
    plane(pen, room, deep(look, gold, 0.4), round(0.58, -0.88, 0.42, 0.1, 0, Math.PI));
    plane(pen, room, light(look, gold, 0.2), round(0.58, -0.92, 0.42, 0.16));
    for (const [i, x] of [0.36, 0.6, 0.82].entries()) pen.at(x, -1.0, i === 1 ? 0.75 : 0.66, (p) => nth([THINGS[2], THINGS[1], cupOf], i)(p, room, nth(room.cloths, k + i)));
  },
  (pen, seat) => { // Reads
    const { room, k, view } = seat;
    const guest = seat.guest(3);
    sits(pen, seat, guest, 0.02, -0.66, 0.05);
    table(pen, room, (k + 1) % 3, nth(room.cloths, k + 1), view);
    lay(pen, seat, [[0.36, 0.08]], 3);
    pen.at(-0.05, -0.22, 1.35, (p) => THINGS[4](p, room, nth(room.cloths, k + 3)), -0.05);
    arm(pen, room, guest, [-0.32, -0.46], [-0.64, -0.2], [-0.42, -0.2], 0);
    arm(pen, room, guest, [0.34, -0.44], [0.62, -0.12], [0.38, -0.18], 1);
    pen.at(-0.26, 0.2, 0.8, (p) => cupOf(p, room, nth(room.cloths, k)));
  },
  (pen, seat) => { // Chess, and one more hour to think
    const { room, k, view } = seat;
    const [one, two] = [seat.guest(4), seat.guest(5)];
    sits(pen, seat, one, -0.42, -0.56, 0.1);
    pen.at(0, 0, 1, (p) => sits(p, seat, two, -0.44, -0.6, 0.06), 0, true);
    table(pen, room, 1, nth(room.cloths, k), view);
    pen.at(0, 0.0, 1.0, (p) => BOARD(p, room, nth(room.cloths, k + 1)));
    arm(pen, room, one, [-0.68, -0.34], [-0.72, 0.0], [-0.42, -0.28], 0);
    pen.at(0, 0, 1, (p) => arm(p, room, two, [-0.7, -0.36], [-0.7, 0.04], [-0.32, 0.02], 0), 0, true);
  },
  (pen, seat) => { // An accordion has as many planes as it likes
    const { room, k } = seat;
    const { look, cream } = room;
    const guest = seat.guest(6);
    sits(pen, seat, guest, 0, -0.68, -0.1);
    const color = nth(room.cloths, k);
    for (let i = 0; i < 8; i++) {
      const [x0, x1] = [-0.36 + i * 0.09, -0.27 + i * 0.09];
      const bow = (x: number) => -0.1 * Math.cos(x * 4);
      plane(pen, room, i % 2 ? cream : light(look, color, 0.25), [[x0, -0.4 + bow(x0)], [x1, -0.4 + bow(x1)], [x1, 0.1 + bow(x1)], [x0, 0.1 + bow(x0)]], 'plain', undefined, 0.012);
    }
    plane(pen, room, color, [[-0.62, -0.48], [-0.36, -0.42], [-0.36, 0.08], [-0.6, 0.16]]);
    for (let i = 0; i < 5; i++) plane(pen, room, i % 2 ? room.edge : cream, [[-0.6, -0.42 + i * 0.1], [-0.48, -0.4 + i * 0.1], [-0.48, -0.31 + i * 0.1], [-0.6, -0.33 + i * 0.1]], 'plain', undefined, 0.009);
    plane(pen, room, deep(look, color, 0.25), [[0.36, -0.42], [0.62, -0.5], [0.62, 0.12], [0.36, 0.08]]);
    for (let j = 0; j < 4; j++) for (const x of [0.44, 0.53]) pen.disc(room.gold, x, -0.36 + j * 0.13, 0.024);
    arm(pen, room, guest, [-0.34, -0.5], [-0.74, -0.34], [-0.62, -0.06], 0);
    arm(pen, room, guest, [0.34, -0.48], [0.76, -0.3], [0.64, -0.04], 1);
    pen.at(0, 0.5, 0.66, (p) => table(p, room, 0, color, 0.5));
    pen.at(-0.16, 0.44, 0.8, (p) => THINGS[2](p, room, room.red));
    pen.at(0.16, 0.5, 0.74, (p) => THINGS[9](p, room, nth(room.cloths, k + 2)));
  },
  (pen, seat) => { // Nobody here yet: a still life waits
    const { room, k, view, own } = seat;
    chair(pen, room, -0.4);
    if (own[1] < 0.7) pen.at(0, 0, 1, (p) => chair(p, room, -0.42), 0, true);
    table(pen, room, 2 + Math.floor(own[1] * 3), nth(room.cloths, k), view);
    const [tall, left, right, small] = nth([[1, 3, 7, 2], [8, 9, 0, 0], [5, 0, 4, 9], [1, 6, 2, 2], [8, 7, 3, 0]] as const, k + Math.floor(own[0] * 5));
    pen.at(-0.02, -0.12, 1.06, (p) => THINGS[tall](p, room, nth([room.green, room.blue, room.red], k)));
    pen.at(-0.32, 0.06, 1.0, (p) => THINGS[left](p, room, nth(room.cloths, k + 2)));
    pen.at(0.32, 0.02, 0.95, (p) => THINGS[right](p, room, nth(room.cloths, k + 1)));
    pen.at(0.08, 0.22, 0.8, (p) => THINGS[small](p, room, nth(room.cloths, k + 3)));
  },
  (pen, seat) => { // Two who have a lot to tell each other
    const { room, k, view } = seat;
    const [one, two] = [seat.guest(7), seat.guest(8)];
    sits(pen, seat, one, -0.4, -0.6, 0.12);
    pen.at(0, 0, 1, (p) => sits(p, seat, two, -0.42, -0.58, 0.14), 0, true);
    table(pen, room, k % 3, nth(room.cloths, k + 1), view);
    lay(pen, seat, [[0.0, -0.02]], 0);
    for (const s of [-1, 1]) pen.at(s * 0.32, 0.1, 0.84, (p) => cupOf(p, room, nth(room.cloths, k + (s > 0 ? 2 : 4))));
    arm(pen, room, one, [-0.68, -0.38], [-0.74, 0.0], [-0.5, 0.16], 0);
    pen.at(0, 0, 1, (p) => arm(p, room, two, [-0.7, -0.36], [-0.84, -0.12], [-0.7, -0.46], 0), 0, true);
  },
  (pen, seat) => { // Asleep, and the coffee is cold
    const { room, k, view } = seat;
    const guest = { ...seat.guest(9), asleep: true };
    chair(pen, room, 0);
    pen.at(-0.04, -0.5, 1, (p) => chest(p, room, guest), -0.06);
    table(pen, room, 0, nth(room.cloths, k), view);
    arm(pen, room, guest, [0.32, -0.3], [0.52, 0.02], [0.1, 0.08], 1);
    pen.at(-0.04, -0.28, 1.08, (p) => head(p, room, guest), -0.5);
    arm(pen, room, guest, [-0.36, -0.28], [-0.56, 0.06], [-0.04, 0.06], 0);
    pen.at(0.38, 0.16, 0.85, (p) => cupOf(p, room, nth(room.cloths, k + 2)));
    pen.at(-0.34, 0.26, 0.7, (p) => THINGS[9](p, room, nth(room.cloths, k + 3)));
  },
];

/** The only one in the cafe who is whole */
function dog(pen: Pen, room: Room, coat: string) {
  const { look, red, gold } = room;
  const [rim, dark] = [0.018, deep(look, coat, 0.45)];
  pen.limb(coat, [[0.2, -0.08], [0.4, -0.14], [0.46, -0.32]], [0.05, 0.04, 0.02], rim);
  pen.blob(coat, [[-0.12, -0.48], [0.1, -0.44], [0.26, -0.18], [0.24, 0.0], [-0.12, 0.0], [-0.2, -0.24]], rim);
  pen.ball(coat, 0.14, -0.08, 0.14, 0.1, 0, rim);
  for (const x of [-0.12, -0.02]) pen.limb(coat, [[x, -0.24], [x - 0.01, -0.02]], [0.045, 0.045], rim);
  pen.line(red, 0.05, [-0.22, -0.46], [0.06, -0.42]);
  pen.disc(gold, -0.1, -0.38, 0.03);
  pen.ball(coat, -0.12, -0.62, 0.19, 0.17, 0, rim);
  pen.ball(light(look, coat, 0.35), -0.22, -0.56, 0.12, 0.09, 0, rim);
  pen.disc(look.ink, -0.31, -0.59, 0.034, 0.028);
  pen.blob(dark, [[-0.02, -0.76], [0.1, -0.7], [0.12, -0.5], [0.03, -0.48], [-0.02, -0.6]], rim);
  pen.blob(dark, [[-0.22, -0.78], [-0.28, -0.7], [-0.29, -0.62], [-0.2, -0.68]], rim);
  pen.disc(look.ink, -0.14, -0.66, 0.022, 0.028);
  pen.arc(look.ink, 0.013, -0.24, -0.55, 0.05, 0.3, 2.2);
}

const ACROSS = 1.72;
const DOWN = 1.42;

// ── Walls, floor and light in large planes ─────────

// scheme-mode: semantic
export const cubistCafeTables: PatternGenerator = {
  name: 'cubist-cafe-tables',
  displayName: 'Cubist Cafe Tables',
  description:
    'A cafe seen from all sides at once: tables tip forward, a guitar has two fronts, a cup shows its inside and its foot, and guests have a profile and a front face at the same time. Only the dog is whole.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const planeSize = getParam(options, paramDefs, 'planeSize');
    const view = getParam(options, paramDefs, 'viewpoints');
    const cafe = getParam(options, paramDefs, 'cafe');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 80);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const wallAt = forkPlaces(rand);
    const cornerAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const order = SCENES.map((_, i) => ({ i, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ i }) => i);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const dim = night ? 0.84 : 1;
    const edge = night ? lerpColor(ink, at(220, 0.1), 0.3) : lerpColor(ink, at(10, 0.1), 0.2);
    const [red, gold, green, blue, pink, plum] = [at(8, 0.52 * dim), at(44, 0.74 * dim), at(155, 0.46 * dim), at(212, 0.44 * dim), at(345, 0.7 * dim), at(285, 0.42 * dim)];
    const wood = lerpColor(lerpColor(gold, red, 0.36), lerpColor(ink, pale, 0.5), single ? 0.1 : 0.26);
    const room: Room = {
      look, edge, red, gold, green, blue, pink, plum, wood,
      darkWood: lerpColor(wood, ink, 0.48),
      cream: night ? lerpColor(pale, ink, 0.12) : pale,
      marble: lerpColor(night ? lerpColor(pale, ink, 0.25) : pale, blue, 0.2),
      cloths: [red, blue, gold, green, pink, plum],
    };

        const walls = night
      ? [toned(look, blue, 0.2), toned(look, plum, 0.18), toned(look, green, 0.22), toned(look, wood, 0.24), toned(look, blue, 0.28)]
      : [light(look, gold, 0.45), light(look, blue, 0.45), lerpColor(wood, pale, 0.3), light(look, green, 0.45), light(look, pink, 0.4), lerpColor(pale, wood, 0.22)];
    const cell = 0.92 * planeSize;
    const corner = (i: number, j: number): Dot => {
      const own = rolls(cornerAt(i, j), 2);
      return [(i + (own[0] - 0.5) * 0.78 + wrapIndex(j, 2) * 0.34) * cell, (j + (own[1] - 0.5) * 0.7) * cell * 0.86];
    };
    const [i1, j1] = [Math.ceil(halfX / cell) + 2, Math.ceil(halfY / cell / 0.86) + 2];
    for (let j = -j1; j < j1; j++) for (let i = -i1; i < i1; i++) {
      const own = rolls(wallAt(i, j), 5);
      const [a, b, c, d] = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
      const paint = (points: readonly Dot[], k: number, roll: number) => {
        const color = nth(walls, i * 2 + j * 3 + k + Math.floor(scene[0] * 6));
        const fill: Fill = roll < 0.24 ? 'grain' : roll < 0.4 ? 'checks' : roll < 0.52 ? 'dots' : roll < 0.62 ? 'stripes' : 'plain';
        plane(pen, room, color, points, fill, fill === 'checks' ? lerpColor(color, night ? ink : pale, 0.35) : fill === 'grain' ? deep(look, color, 0.14) : lerpColor(color, pale, night ? 0.14 : 0.4), 0.014);
        // A band of shade along one side, whatever the plane is
        const [p, q] = [points[0], points[1]];
        const rest = points[points.length - 1];
        pen.facet(withAlpha(edge, night ? 0.24 : 0.12), p, q, between(q, rest, 0.34), between(p, rest, 0.2));
      };
      if (own[0] < 0.5) {
        paint([a, b, d], 0, own[1]);
        paint([b, c, d], 1, own[2]);
      } else paint([a, b, c, d], own[3] < 0.5 ? 0 : 2, own[1]);
    }

    // ── Tables and guests, row by row ─────────
    const faces: Dot[] = [];
    const dogs: { x: number; y: number; k: number; left: boolean }[] = [];
    const [slideX, slideY] = [(scene[1] - 0.5) * ACROSS, (scene[2] - 0.5) * DOWN];
    for (let row = Math.floor((-halfY - slideY - 1.1) / DOWN); row * DOWN + slideY < halfY + 1.6; row++) for (let col = Math.floor((-halfX - slideX - 1.2) / ACROSS) - 1; (col - 1) * ACROSS + slideX < halfX + 1.2; col++) {
      const own = rolls(seatAt(row, col), 24);
      const x = (col + wrapIndex(row, 2) * 0.5) * ACROSS + slideX + (own[2] - 0.5) * 0.14;
      const y = row * DOWN + slideY + (own[3] - 0.5) * 0.16;
      if (Math.abs(x) > halfX + 1.25) continue;
      const k = col + row * 2 + Math.floor(scene[3] * 6);
      const guest = (i: number): Guest => {
        const mine = rolls(guestAt(row, col, i), 8);
        const skin = pick(look.skins, mine[0]);
        const cloth = [0, 1, 2, 3, 4, 5].map((n) => nth(room.cloths, k + i + n + Math.floor(mine[1] * 3)));
        const top = distinct(skin, [...cloth, pale], 85);
        return {
          skin, top, hair: distinct(skin, [pick(look.hairs, mine[2]), ...look.hairs, ink], 60),
          second: distinct(top, [distinct(skin, cloth.slice(2), 70), room.cream], 70),
          hat: distinct(skin, [nth(cloth, 3), nth(cloth, 4), room.cream], 80),
          style: Math.floor(mine[3] * 6), fill: nth(['stripes', 'plain', 'dots', 'checks', 'plain'] as const, k + i), asleep: mine[4] < 0.12,
        };
      };
      const seat: Seat = { room, own, k, view, guest };
      // An empty table where nobody came
      const kind = own[0] > cafe * 1.08 ? 6 : nth(order, col + row * 4);
      const draw = (p: Pen) => nth(SCENES, kind)(p, seat);
      const size = 0.98 + own[4] * 0.08;
      if (kind !== 6) for (const side of kind === 4 || kind === 7 ? [-0.42, 0.42] : [0]) faces.push([x + side, y - 0.98]);
      pen.at(x, y, size, (p) => {
        draw(p);
        // Other points of view: the same scene once more, moved, inside a plane
        for (let i = 0; i < 4; i++) {
          const [a, b, c, d] = own.slice(5 + i * 4);
          const side = i % 2 ? 1 : -1;
          const [cx, cy] = [side * (0.28 + a * 0.42), 0.02 + (i > 1 ? 0.32 : -0.08) + b * 0.2];
          const lean = (c - 0.5) * 0.9;
          const [w, h] = [(0.15 + d * 0.12) * planeSize, (0.26 + a * 0.14) * planeSize];
          const shard: Dot[] = ([[-w, -h], [w * 0.7, -h * 1.15], [w * 1.1, h * 0.8], [-w * 0.6, h * 1.1]] as Dot[]).map(([u, v]): Dot => [cx + u * Math.cos(lean) - v * Math.sin(lean), cy + u * Math.sin(lean) + v * Math.cos(lean)]);
          const trace = walk(shard);
          const far = 0.05 + view * 0.13;
          p.clip(trace, () => {
            p.at(side * far * (0.4 + b * 0.6), (d - 0.62) * far * 1.4, 1 + view * 0.12, draw, (c - 0.5) * view * 0.36);
            p.facet(withAlpha(i % 2 ? edge : room.cream, i % 2 ? 0.13 : 0.16), ...shard);
          });
          p.stroke(edge, EDGE, trace);
        }
      });
      if (own[21] < 0.12 + cafe * 0.22) dogs.push({ x: x + (kind === 2 ? 0.44 : (own[23] - 0.5) * 0.4), y: y + 1.02, k, left: own[22] < 0.5 });
    }
    for (const { x, y, k, left } of dogs) if (!faces.some(([fx, fy]) => Math.abs(fx - x) < 0.56 && Math.abs(fy + 0.3 - y) < 0.62)) pen.at(x, y, 0.8, (p) => dog(p, room, nth([wood, room.cream, light(look, room.darkWood, 0.2)], k)), 0, left);

    // ── Light from windows that are not in the picture ─────────
    const wide = 1.9;
    for (let i = Math.floor(-(halfX + halfY) / wide) - 1; i * wide < halfX + halfY; i++) {
      const own = rolls(wallAt(i, 901), 4);
      const [x0, tilt] = [(i + own[0] * 0.5) * wide, 0.32 + own[1] * 0.2];
      const w = 0.2 + own[2] * 0.3;
      pen.facet(withAlpha(own[3] < 0.5 ? room.cream : edge, 0.1), [x0 - halfY * tilt, halfY], [x0 + w * 1.3 - halfY * (tilt + 0.07), halfY], [x0 + w * 1.3 + halfY * (tilt + 0.07), -halfY], [x0 + halfY * tilt, -halfY]);
    }
    ctx.restore();
  },
};
