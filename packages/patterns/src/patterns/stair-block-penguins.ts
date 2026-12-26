import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'penguins', label: 'Penguins', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'stairPlans', label: 'Stair Plans', min: 1, max: 5, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Ice in blocks. i goes down to the right, j down to the left, z up. ─────────

interface Ice {
  look: Look;
  line: string;
  white: string;
  /** Three clean tones: from above, the side to the left, the side to the right */
  tones: readonly [string, string, string];
  sea: string;
  black: string;
  gold: string;
  blush: string;
  fish: string;
  wood: string;
  paints: readonly string[];
}
const HALF = 0.866;
const iso = (i: number, j: number, z: number): Dot => [(i - j) * HALF, (i + j) * 0.5 - z];

/** A block over the square (i, j) from the height z0 to z1 */
interface Block {
  i: number;
  j: number;
  z0: number;
  z1: number;
  /** A slide: it falls from z1 to this height towards i + 1 */
  low?: number;
}
function drawBlock(pen: Pen, { tones: [top, left, right], white }: Ice, { i, j, z0, z1, low }: Block, open = false) {
  const end = low ?? z1;
  const [a, b, c, d] = [iso(i, j, z1), iso(i + 1, j, end), iso(i + 1, j + 1, end), iso(i, j + 1, z1)];
  const [e, f, g] = [iso(i, j + 1, z0), iso(i + 1, j + 1, z0), iso(i + 1, j, z0)];
  pen.poly(left, [d, c, f, e]);
  if (end > z0 + 0.01 && !open) pen.poly(right, [c, b, g, f]);
  pen.poly(top, [a, b, c, d]);
  if (low === undefined) {
    // One clean mark of light on the edge
    pen.line(white, 0.03, between(d, c, 0.12), between(d, c, 0.88));
    if (z1 - z0 > 0.7) pen.line(lerpColor(left, white, 0.45), 0.035, between(between(d, e, 0.22), between(c, f, 0.22), 0.2), between(between(d, e, 0.42), between(c, f, 0.42), 0.2));
  } else for (const t of [0.3, 0.68]) pen.line(white, 0.03, between(between(a, d, t), between(b, c, t), 0.1), between(between(a, d, t), between(b, c, t), 0.86));
}

// ── Penguins stand on (0, 0) and are one high ─────────

type Act = 'stand' | 'walk' | 'slide' | 'meet' | 'tired' | 'fish' | 'map' | 'sled' | 'sit' | 'wave' | 'chair';
interface Bird {
  act: Act;
  scarf: string;
  cap: 'none' | 'bobble' | 'band' | 'muffs';
  hue: string;
  small: boolean;
}

function fishAt(pen: Pen, { fish, line }: Ice, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.poly(fish, [[-0.3, 0], [-0.58, -0.2], [-0.58, 0.2]], 0.06);
    p.ball(fish, 0, 0, 0.4, 0.2, 0, 0.06);
    p.disc(line, 0.22, -0.04, 0.05);
  }, turn);
}

function headOf(pen: Pen, { black, white, gold, line, blush }: Ice, { cap, hue }: Bird, mood: 'happy' | 'wide' | 'shut', face: 0 | 1) {
  const x = face * 0.05;
  pen.ball(black, 0, 0, 0.215, 0.2);
  for (const s of [-1, 1]) pen.disc(white, x + s * 0.08, 0.025, 0.1, 0.115);
  pen.disc(white, x, 0.09, 0.13, 0.08);
  for (const s of [-1, 1]) {
    const ex = x + s * 0.082;
    if (mood === 'wide') pen.disc(line, ex, 0, 0.032, 0.038);
    else pen.arc(line, 0.026, ex, mood === 'happy' ? 0.018 : -0.012, 0.036, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
    pen.disc(blush, x + s * 0.13, 0.075, 0.032, 0.023);
  }
  pen.poly(gold, face ? [[0.08, 0.02], [0.27, 0.075], [0.08, 0.11]] : [[-0.055, 0.035], [0.055, 0.035], [0, 0.115]]);
  if (cap === 'bobble') {
    pen.form(hue, (c) => {
      c.arc(0, -0.08, 0.205, Math.PI, 0);
      c.closePath();
    });
    pen.limb(white, [[-0.2, -0.08], [0.2, -0.08]], [0.036, 0.036]);
    pen.ball(white, 0, -0.3, 0.06);
  } else if (cap === 'band') pen.limb(hue, [[-0.2, -0.07], [0, -0.13], [0.2, -0.07]], [0.036, 0.04, 0.036]);
  else if (cap === 'muffs') {
    pen.arc(hue, 0.04, 0, 0, 0.225, Math.PI, 0);
    for (const s of [-1, 1]) pen.ball(hue, s * 0.215, 0.02, 0.06, 0.075);
  }
}

function scarfOf(pen: Pen, look: Look, color: string, x: number, y: number, flying: boolean) {
  pen.limb(color, [[x - 0.18, y - 0.01], [x, y + 0.035], [x + 0.18, y - 0.01]], [0.05, 0.055, 0.05]);
  pen.limb(color, flying ? [[x - 0.16, y], [x - 0.34, y - 0.06], [x - 0.5, y + 0.02]] : [[x + 0.1, y + 0.02], [x + 0.14, y + 0.2]], flying ? [0.045, 0.05, 0.05] : [0.045, 0.05]);
  const mark = distinct(color, [look.pale, look.ink], 90);
  if (flying) pen.line(mark, 0.03, [x - 0.44, y - 0.06], [x - 0.42, y + 0.05]);
  else pen.line(mark, 0.03, [x + 0.08, y + 0.16], [x + 0.18, y + 0.14]);
}

function penguin(pen: Pen, ice: Ice, bird: Bird) {
  const { black, white, gold, line, look, wood, paints } = ice;
  const { act, scarf } = bird;
  if (act === 'slide') {
    // On the belly, down to the right
    pen.at(0, -0.2, 1, (p) => {
      for (const y of [-0.06, 0.08]) p.ball(gold, -0.5, y, 0.1, 0.05);
      p.blob(black, [[-0.46, -0.02], [-0.2, -0.22], [0.2, -0.22], [0.4, 0], [0.2, 0.18], [-0.2, 0.18]]);
      p.blob(white, [[-0.3, 0.1], [0.1, 0.06], [0.36, 0.06], [0.2, 0.19], [-0.2, 0.19]], 0);
      p.limb(black, [[0.02, -0.1], [-0.2, -0.36]], [0.07, 0.04]);
      scarfOf(p, look, scarf, 0.26, -0.06, true);
      p.at(0.44, -0.14, 1, (q) => headOf(q, ice, bird, 'happy', 1));
    }, 0.52);
    return;
  }
  const side = act === 'walk' || act === 'tired' || act === 'fish' || act === 'sled';
  const sits = act === 'sit';
  const lean = act === 'tired' ? 0.14 : act === 'sled' ? 0.1 : 0;
  if (act === 'chair') {
    // Leads the meeting
    pen.box(white, 0.26, -0.98, 0.5, 0.4, 0.02);
    pen.line(wood, 0.035, [0.36, 0], [0.42, -0.58]);
    pen.line(wood, 0.035, [0.66, 0], [0.6, -0.58]);
    pen.curve(ice.fish, 0.045, [[0.32, -0.9], [0.44, -0.8], [0.54, -0.82], [0.7, -0.66]]);
    pen.poly(ice.fish, [[0.72, -0.62], [0.62, -0.65], [0.71, -0.74]], 0);
  }
  if (act === 'sled') {
    pen.line(line, 0.022, [-0.16, -0.36], [-0.5, -0.2]);
    pen.limb(wood, [[-1.02, -0.05], [-0.56, -0.05], [-0.46, -0.16]], [0.032, 0.032, 0.028]);
    pen.box(wood, -1.0, -0.2, 0.5, 0.07, 0.02);
    fishAt(pen, ice, -0.76, -0.3, 0.42, 0.1);
    fishAt(pen, ice, -0.7, -0.43, 0.36, -0.2);
  }
  for (const s of [-1, 1]) pen.ball(gold, s * 0.11 + (side ? 0.04 + (s > 0 ? 0.04 : -0.06) : 0), sits ? -0.05 : -0.02, sits ? 0.075 : 0.11, sits ? 0.09 : 0.045);
  pen.at(0, 0, 1, (p) => {
    const wing = (points: readonly Dot[]) => p.limb(black, points, [0.065, 0.06, 0.035]);
    if (side) wing([[0.14, -0.46], [0.26, -0.34], [0.36, act === 'fish' ? -0.42 : -0.3]]);
    p.blob(black, [[0, -0.66], [0.22, -0.5], [0.29, -0.22], [0.2, -0.03], [-0.2, -0.03], [-0.29, -0.22], [-0.22, -0.5]]);
    p.blob(white, side ? [[0.06, -0.54], [0.2, -0.44], [0.27, -0.22], [0.19, -0.05], [-0.04, -0.05], [-0.08, -0.26]] : [[0, -0.54], [0.15, -0.44], [0.2, -0.22], [0.13, -0.05], [-0.13, -0.05], [-0.2, -0.22], [-0.15, -0.44]], 0);
    if (side) wing([[-0.08, -0.46], [-0.16, -0.32], [act === 'sled' ? -0.18 : -0.26, -0.22]]);
    else if (act === 'wave') {
      wing([[-0.2, -0.46], [-0.32, -0.32], [-0.36, -0.2]]);
      wing([[0.2, -0.48], [0.38, -0.6], [0.46, -0.78]]);
    } else if (act === 'chair') {
      wing([[-0.2, -0.46], [-0.32, -0.32], [-0.36, -0.2]]);
      wing([[0.2, -0.46], [0.34, -0.5], [0.42, -0.62]]);
    } else if (act === 'map') {
      p.poly(white, [[-0.3, -0.42], [-0.1, -0.46], [0.1, -0.42], [0.3, -0.46], [0.3, -0.14], [0.1, -0.1], [-0.1, -0.14], [-0.3, -0.1]]);
      p.line(paints[0], 0.03, [-0.2, -0.2], [-0.04, -0.32], [0.08, -0.22], [0.22, -0.36]);
      for (const s of [-1, 1]) wing([[s * 0.2, -0.46], [s * 0.34, -0.36], [s * 0.3, -0.26]]);
    } else for (const s of [-1, 1]) wing([[s * 0.2, -0.46], [s * 0.31, -0.32], [s * (act === 'meet' ? 0.22 : 0.36), -0.2]]);
    if (act === 'fish') fishAt(p, ice, 0.4, -0.5, 0.5, -0.5);
    scarfOf(p, look, scarf, 0, -0.6, act === 'walk');
    p.at(side ? 0.03 : 0, -0.76, 1, (q) => headOf(q, ice, bird, act === 'tired' ? 'shut' : act === 'map' || act === 'meet' ? 'wide' : 'happy', side ? 1 : 0), act === 'meet' ? 0.08 : 0);
    if (act === 'tired') for (const [x, y] of [[-0.3, -0.86], [-0.34, -0.7]]) p.ball(light(look, ice.sea, 0.6), x, y, 0.03, 0.045, 0.4, 0.012);
  }, lean);
}

// ── Plans for an island ─────────

interface Guest {
  i: number;
  j: number;
  z: number;
  act: Act;
  mirror?: boolean;
}
interface Plan {
  blocks: readonly Block[];
  guests: readonly Guest[];
  /** Drawn once more after the rest, though it lies behind: this is what cannot be */
  knot?: Block;
}
const heights = (rows: readonly (readonly number[])[]): Block[] => rows.flatMap((row, j) => row.map((z1, i): Block => ({ i, j, z0: 0, z1 }))).filter(({ z1 }) => z1 > 0);

const PLANS: readonly Plan[] = [
  // A mountain of stairs, with a meeting on every step
  {
    blocks: heights([[2.8, 2.3, 1.8, 1.3], [2.3, 1.8, 1.3, 0.8], [1.8, 1.3, 0.8, 0.3], [1.3, 0.8, 0.3, 0]]),
    guests: [{ i: 0, j: 0, z: 2.8, act: 'chair' }, { i: 1, j: 0, z: 2.3, act: 'meet', mirror: true }, { i: 0, j: 1, z: 2.3, act: 'meet' }, { i: 3, j: 0, z: 1.3, act: 'chair' }, { i: 1, j: 1, z: 1.8, act: 'map' }, { i: 0, j: 3, z: 1.3, act: 'wave' }, { i: 2, j: 1, z: 1.3, act: 'meet', mirror: true }, { i: 1, j: 2, z: 1.3, act: 'fish' }, { i: 3, j: 2, z: 0.3, act: 'sit' }, { i: 1, j: 3, z: 0.8, act: 'tired' }],
  },
  // Up for an hour, and lower than before: three beams that cannot meet
  {
    blocks: [
      ...[-1, 0, 1, 2, 3].map((i): Block => ({ i, j: 1, z0: 0, z1: 1 })),
      ...[2, 3, 4, 5].map((j): Block => ({ i: 3, j, z0: 0, z1: 1 })),
      ...[1, 2, 3, 4].map((z): Block => ({ i: 3, j: 5, z0: z, z1: z + 1 })),
    ],
    knot: { i: 0, j: 1, z0: 0, z1: 1 },
    guests: [{ i: 3, j: 5, z: 5, act: 'map' }, { i: 0, j: 1, z: 1, act: 'tired' }, { i: 1, j: 1, z: 1, act: 'walk' }, { i: 2, j: 1, z: 1, act: 'fish' }, { i: 3, j: 1, z: 1, act: 'tired' }, { i: 3, j: 2, z: 1, act: 'sled', mirror: true }, { i: 3, j: 3, z: 1, act: 'walk', mirror: true }],
  },
  // The slide
  {
    blocks: [
      ...heights([[2.9, 2.4, 1.9, 1.4, 0.9]]),
      { i: 0, j: 1, z0: 0, z1: 2.9 },
      { i: 1, j: 1, z0: 0, z1: 2.9, low: 2.25 },
      { i: 2, j: 1, z0: 0, z1: 2.25, low: 1.6 },
      { i: 3, j: 1, z0: 0, z1: 1.6, low: 0.95 },
      { i: 4, j: 1, z0: 0, z1: 0.95, low: 0.3 },
      ...[0, 1, 2].map((i): Block => ({ i, j: 2, z0: 0, z1: [1.4, 0.9, 0.4][i] })),
    ],
    guests: [{ i: 0, j: 0, z: 2.9, act: 'wave' }, { i: 2, j: 0, z: 1.9, act: 'tired', mirror: true }, { i: 4, j: 0, z: 0.9, act: 'walk', mirror: true }, { i: 1.2, j: 1, z: 2.42, act: 'slide' }, { i: 3.1, j: 1, z: 1.2, act: 'slide' }, { i: 0, j: 2, z: 1.4, act: 'chair' }, { i: 1, j: 2, z: 0.9, act: 'meet', mirror: true }],
  },
  // Two towers and a bridge
  {
    blocks: [
      ...heights([[0, 0, 0.8], [0, 0, 1.3], [0, 0, 1.8]]).map((b): Block => ({ ...b, i: b.i + 2, j: b.j - 1 })),
      { i: 0, j: 0, z0: 0, z1: 2.8 },
      { i: 1, j: 0, z0: 2.3, z1: 2.8 },
      { i: 2, j: 0, z0: 2.3, z1: 2.8 },
      { i: 3, j: 0, z0: 0, z1: 2.8 },
      { i: 3, j: 1, z0: 0, z1: 2.3 },
      { i: 0, j: 1, z0: 0, z1: 2.3 },
      { i: 0, j: 2, z0: 0, z1: 1.8 },
      { i: 0, j: 3, z0: 0, z1: 1.3 },
      { i: 1, j: 2, z0: 0, z1: 0.5 },
      { i: 2, j: 2, z0: 0, z1: 0.5 },
    ],
    guests: [{ i: 0, j: 0, z: 2.8, act: 'wave' }, { i: 2, j: 0, z: 2.8, act: 'sled' }, { i: 3, j: 0, z: 2.8, act: 'map' }, { i: 0, j: 1, z: 2.3, act: 'tired' }, { i: 0, j: 3, z: 1.3, act: 'walk' }, { i: 3, j: 1, z: 2.3, act: 'stand' }, { i: 1, j: 2, z: 0.5, act: 'sit' }, { i: 2, j: 2, z: 0.5, act: 'fish' }],
  },
  // Stairs down into a yard, where one asks what it is all for
  {
    blocks: heights([[2.4, 1.9, 2.4, 2.4], [1.9, 1.4, 0.9, 1.9], [2.4, 0.9, 0.4, 0.4], [1.4, 0.9, 0.4, 0.4]]),
    guests: [{ i: 0, j: 0, z: 2.4, act: 'stand' }, { i: 1, j: 0, z: 1.9, act: 'meet' }, { i: 2, j: 0, z: 2.4, act: 'chair' }, { i: 3, j: 0, z: 2.4, act: 'meet', mirror: true }, { i: 3, j: 2, z: 0.4, act: 'wave' }, { i: 0, j: 2, z: 2.4, act: 'fish' }, { i: 2, j: 2, z: 0.4, act: 'map' }, { i: 1, j: 3, z: 0.9, act: 'sit' }, { i: 3, j: 3, z: 0.4, act: 'walk' }],
  },
];

const PITCH = 7.7;
const ROW = 4.35;

// scheme-mode: semantic — bg tints the dark sea, cool hues for the three tones of ice, foregrounds for scarves and caps
export const stairBlockPenguins: PatternGenerator = {
  name: 'stair-block-penguins',
  displayName: 'Stair Block Penguins',
  description:
    'The ice has been cut into stairs, and the penguins do not know what for. One climbed for an hour and is lower than before, one uses the edge as a slide, and on every step there is a meeting.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const penguins = getParam(options, paramDefs, 'penguins');
    const stairPlans = getParam(options, paramDefs, 'stairPlans');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.126 * blockSize, 56 * blockSize, 0.022);
    const [slideX, slideY, firstPlan, firstPaint] = rolls(forkRand(rand), 4);
    const birdAt = forkPlaces(rand);
    const floeAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const tone = (hue: number, level: number, grey: number) => (single ? by(grey) : near(look, hue, level));
    const paints = single ? [by(0.3), by(0.62), by(0.12)] : look.brights;
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const sea = single ? by(night ? 0.12 : 0.24) : lerpColor(lerpColor(tone(215, 0.26, 0), tone(190, 0.3, 0), 0.3), bg, night ? 0.2 : 0.06);
    const ice: Ice = {
      look,
      line: lerpColor(ink, tone(215, 0.12, 0.04), 0.3),
      white,
      tones: single ? [by(0.96), by(0.74), by(0.5)] : [lerpColor(white, tone(200, 0.8, 0), 0.12), lerpColor(tone(200, 0.68, 0), white, 0.42), lerpColor(tone(210, 0.52, 0), white, 0.16)],
      sea,
      black: lerpColor(ink, tone(230, 0.18, 0.08), 0.35),
      gold: tone(40, 0.72, 0.66),
      blush: tone(6, 0.66, 0.7),
      fish: tone(12, 0.6, 0.44),
      wood: tone(28, 0.5, 0.36),
      paints,
    };

    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * PITCH, (slideY - 0.5) * ROW];
    // Quiet waves, flat rhombs like the blocks
    const wave = lerpColor(sea, ice.tones[2], 0.26);
    for (let j = Math.floor((-halfY - offY) / 0.8) - 1; j * 0.8 + offY < halfY + 0.4; j++) for (let i = Math.floor((-halfX - offX) / 1.8) - 1; i * 1.8 + offX < halfX + 1; i++) {
      const [x, y] = [i * 1.8 + offX + wrap(j, 2) * 0.9, j * 0.8 + offY];
      pen.line(wave, 0.045, [x - 0.34, y + 0.1], [x, y - 0.08], [x + 0.34, y + 0.1]);
    }

    const bird = (row: number, col: number, k: number, act: Act): Bird => {
      const own = rolls(birdAt(row, col, k), 4);
      const scarf = paints[wrap(col + k + Math.floor(firstPaint * paints.length), paints.length)];
      return { act, scarf, cap: (['none', 'bobble', 'band', 'none', 'muffs'] as const)[Math.floor(own[1] * 5)], hue: paints[Math.floor(own[2] * paints.length)], small: own[3] < 0.2 };
    };
    for (let row = Math.floor((-halfY - offY) / ROW) - 1; (row - 1) * ROW + offY < halfY + 1.6; row++) {
      const shift = offX + wrap(row, 2) * PITCH * 0.5;
      for (let col = Math.floor((-halfX - shift) / PITCH) - 1; (col - 1) * PITCH + shift < halfX; col++) {
        const serial = col + row * 2;
        const plan = PLANS[wrap(serial + Math.floor(firstPlan * PLANS.length), stairPlans)];
        const x = shift + col * PITCH;
        const y = row * ROW + offY - 1.1;
        if (x + 4.6 < -halfX || x - 4.6 > halfX || y + 6 < -halfY || y - 4.2 > halfY) continue;
        const own = rolls(floeAt(row, col), 2);
        const stand = (p: Pen, { i, j, z, act, mirror }: Guest, k: number) => {
          const me = bird(row, col, k, act);
          if (birdAt(row, col, k + 40)() >= penguins) return;
          const [px, py] = iso(i + 0.5, j + 0.5, z);
          if (act !== 'slide') p.disc(withAlpha(ice.tones[2], 0.7), px, py + 0.02, 0.32, 0.12);
          p.at(px, py + 0.04, me.small && act !== 'slide' ? 0.74 : 0.92, (q) => penguin(q, ice, me), 0, mirror, 0.021);
        };
        pen.at(x, y, 1, (p) => {
          // The foam where the ice meets the water
          for (const { i, j, z0 } of plan.blocks) if (z0 === 0) p.poly(wave, [iso(i - 0.16, j - 0.16, 0), iso(i + 1.16, j - 0.16, 0), iso(i + 1.16, j + 1.16, 0), iso(i - 0.16, j + 1.16, 0)], 0);
          // From the back to the front; who stands on a block comes right after it
          const things = [
            ...plan.blocks.map((block) => ({ order: (block.i + block.j) * 10 + block.z0, draw: () => drawBlock(p, ice, block) })),
            ...plan.guests.filter(({ i, j }) => plan.knot?.i !== i || plan.knot.j !== j).map((guest, k) => ({ order: (Math.floor(guest.i) + guest.j) * 10 + 9, draw: () => stand(p, guest, k) })),
          ].sort((a, b) => a.order - b.order);
          for (const { draw } of things) draw();
          const { knot } = plan;
          if (knot) {
            drawBlock(p, ice, knot, true);
            for (const guest of plan.guests) if (guest.i === knot.i && guest.j === knot.j) stand(p, guest, 20);
          }
        }, 0, false, 0.022);

        // ── A small floe in the gap ─────────
        const act = (['sit', 'wave', 'fish', 'map', 'stand', 'sled'] as const)[Math.floor(own[0] * 6)];
        pen.at(x + 3.85, y + 0.55, 1, (p) => {
          p.poly(wave, [iso(-0.66, -0.66, 0), iso(0.66, -0.66, 0), iso(0.66, 0.66, 0), iso(-0.66, 0.66, 0)], 0);
          drawBlock(p, ice, { i: -0.5, j: -0.5, z0: 0, z1: 0.35 });
          stand(p, { i: -0.5, j: -0.5, z: 0.35, act, mirror: own[1] < 0.5 }, 30);
        }, 0, false, 0.022);
      }
    }
    ctx.restore();
  },
};
