import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, traceClosedPath, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'mapSize', label: 'Map Size', type: 'slider', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'routes', label: 'Routes', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { key: 'travellers', label: 'Travellers', type: 'slider', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  // At most seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.66 : granularity), Math.min(full * 0.7, smallest));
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
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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

/** Points along a smooth line, with a half width at each of them */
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
  form(color: string, trace: Trace, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = pixel * rim < 1.6 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => (r ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h)), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 8 : pixel > 50 ? 5 : 3);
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
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Birds. One unit is about the length of a body with its tail. They look to the right. ─────────

interface Bird {
  body: string;
  belly: string;
  wing: string;
  tip: string;
  head: string;
  bill: string;
  /** Length of the neck, 0 to 1 */
  neck: number;
  /** Length of the legs, 0 to 1 */
  legs: number;
  billLong: number;
  tail: 'fan' | 'fork' | 'long' | 'short';
  /** A bent bill */
  hook?: boolean;
  crest?: string;
}

function drawBirdHead(pen: Pen, bird: Bird, x: number, y: number, r: number, asleep = false) {
  const { look } = pen;
  if (bird.crest) for (const k of [-0.5, 0, 0.5]) pen.limb(bird.crest, [[x - r * 0.4, y - r * 0.6], [x - r * (1 - k * 0.6), y - r * (1.7 + Math.abs(k) * -0.3)]], [r * 0.2, r * 0.14], 0.02);
  const b = bird.billLong;
  if (bird.hook) pen.form(bird.bill, (c) => {
    c.moveTo(x + r * 0.6, y - r * 0.55);
    c.quadraticCurveTo(x + r * 1.1 + b, y - r * 0.4, x + r * 0.9 + b, y + r * 1.1);
    c.quadraticCurveTo(x + r * 0.7 + b * 0.4, y + r * 0.5, x + r * 0.5, y + r * 0.5);
    c.closePath();
  });
  else pen.poly(bird.bill, [[x + r * 0.7, y - r * 0.4], [x + r * 0.9 + b, y + r * 0.12], [x + r * 0.6, y + r * 0.5]]);
  pen.ball(bird.head, x, y, r, r * 0.92);
  const eye = distinct(bird.head, [look.ink, look.pale], 100);
  if (asleep) pen.arc(eye, r * 0.18, x + r * 0.3, y - r * 0.2, r * 0.24, 0.1, Math.PI - 0.1);
  else pen.disc(eye, x + r * 0.3, y - r * 0.12, r * 0.19, r * 0.22);
}

/** A bird in the air. `flap` is 1 with the wings up and -1 with the wings down. */
function drawFlyer(pen: Pen, bird: Bird, flap: number, held?: (pen: Pen) => void) {
  const { look } = pen;
  const { body, belly, wing, tip, neck, legs, tail } = bird;
  const wingAt = (dx: number, tone: string, size: number) => {
    const lift = -flap;
    const spread: readonly Dot[] = [[0.2, -0.05], [0.24, 0.36 * lift - 0.03], [0.02, 0.78 * lift], [-0.18, 0.93 * lift], [-0.2, 0.68 * lift], [-0.3, 0.5 * lift], [-0.24, 0.36 * lift], [-0.32, 0.2 * lift], [-0.18, 0.02]].map(([x, y]): Dot => [dx + x * size, y * size - 0.02]);
    const trace: Trace = (c) => traceSmooth(c, spread);
    pen.form(tone, trace);
    pen.clip(trace, () => {
      const edge = (at: number): Dot[] => [[dx - 0.5, at * lift * size], [dx + 0.1, (at - 0.05) * lift * size], [dx + 0.5, (at + 0.05) * lift * size]];
      pen.facet(tip, ...edge(0.6), [dx + 0.5, 1.2 * lift], [dx - 0.5, 1.2 * lift]);
      pen.stroke(light(look, tone, 0.3), 0.07, (c) => {
        c.moveTo(dx - 0.4, 0.3 * lift * size);
        c.quadraticCurveTo(dx, 0.42 * lift * size, dx + 0.4, 0.3 * lift * size);
      });
      if (pen.pixel > 60) for (const k of [0, 1, 2]) pen.line(deep(look, tip, 0.3), 0.018, [dx - 0.02 - k * 0.075, 0.6 * lift * size], [dx - 0.06 - k * 0.07, (0.84 - k * 0.02) * lift * size]);
    });
  };
  if (legs > 0.3) for (const dy of [0.05, 0.1]) {
    pen.line(bird.bill, 0.034, [-0.25, dy], [-0.45 - legs * 0.5, dy + 0.04]);
    pen.line(bird.bill, 0.03, [-0.45 - legs * 0.5, dy + 0.04], [-0.55 - legs * 0.5, dy + 0.02]);
  }
  wingAt(0.1, deep(look, wing, 0.22), 0.9);
  if (tail === 'fork') for (const s of [-1, 1]) pen.poly(wing, [[-0.26, -0.03], [-0.72, s * 0.15 + 0.03], [-0.24, 0.06]]);
  else if (tail === 'long') for (const s of [-0.08, 0.02, 0.1]) pen.limb(s ? wing : tip, [[-0.28, 0.02], [-0.6, s + 0.05], [-0.92, s * 2 + 0.12]], [0.05, 0.05, 0.025], 0.02);
  else pen.poly(tip, tail === 'fan' ? [[-0.26, -0.07], [-0.56, -0.13], [-0.6, 0], [-0.55, 0.13], [-0.24, 0.08]] : [[-0.26, -0.06], [-0.46, -0.05], [-0.44, 0.08], [-0.24, 0.08]]);
  const shape: Trace = (c) => traceSmooth(c, [[-0.36, 0.02], [-0.12, -0.15], [0.16, -0.15], [0.36, -0.03], [0.24, 0.12], [-0.06, 0.17]]);
  const [hx, hy] = [0.4 + neck * 0.42, -0.05 - neck * 0.05];
  if (neck > 0.15) pen.limb(bird.head, [[0.2, -0.02], [0.3 + neck * 0.2, 0.02], [hx, hy]], [0.1, 0.06, 0.055]);
  pen.form(body, shape);
  pen.clip(shape, () => pen.disc(belly, 0.02, 0.16, 0.34, 0.12));
  drawBirdHead(pen, bird, hx, hy, neck > 0.15 ? 0.095 : 0.14);
  wingAt(-0.02, wing, 1);
  if (held) pen.at(hx + bird.billLong * 0.7 + 0.08, hy + 0.04, 1, held);
}

/** A bird on its feet at y = 0 */
function drawStander(pen: Pen, bird: Bird, { step = 0, bow = 0, asleep = false, head, held }: { step?: number; bow?: number; asleep?: boolean; head?: (pen: Pen) => void; held?: (pen: Pen) => void } = {}) {
  const { body, belly, wing, tip, neck, legs, tail } = bird;
  const high = 0.1 + legs * 0.42;
  for (const [x, s] of [[-0.05, -1], [0.07, 1]]) {
    pen.line(bird.bill, 0.036, [x, -high], [x + step * s * 0.12, 0]);
    pen.line(bird.bill, 0.034, [x + step * s * 0.12, 0], [x + step * s * 0.12 + 0.1, 0]);
  }
  const y = -high - 0.2;
  if (tail === 'long') pen.limb(wing, [[-0.24, y + 0.04], [-0.48, y + 0.2], [-0.6, y + 0.36]], [0.07, 0.06, 0.03]);
  else if (tail === 'fork') for (const s of [0, 0.1]) pen.poly(wing, [[-0.2, y], [-0.62, y + 0.14 + s], [-0.18, y + 0.1]]);
  else pen.poly(tip, [[-0.24, y - 0.06], [-0.46, y - 0.12], [-0.5, y + 0.02], [-0.22, y + 0.1]]);
  const [hx, hy] = [0.24 + neck * 0.1 + bow * 0.24, y - 0.2 - neck * 0.42 + bow * 0.34];
  if (neck > 0.15) pen.limb(bird.head, [[0.14, y - 0.02], [0.27 + bow * 0.1, y - 0.12 - neck * 0.14], [0.17 + neck * 0.08 + bow * 0.2, y - 0.14 - neck * 0.3 + bow * 0.26], [hx, hy]], [0.12, 0.065, 0.055, 0.06]);
  const shape: Trace = (c) => traceSmooth(c, [[-0.32, y - 0.02], [-0.12, y - 0.17], [0.16, y - 0.18], [0.3, y - 0.02], [0.18, y + 0.17], [-0.1, y + 0.18]]);
  pen.form(body, shape);
  pen.clip(shape, () => pen.disc(belly, 0.14, y + 0.14, 0.24, 0.16));
  pen.blob(wing, [[-0.36, y + 0.06], [-0.14, y - 0.12], [0.1, y - 0.1], [0.12, y + 0.04], [-0.08, y + 0.1]]);
  pen.line(tip, 0.03, [-0.26, y + 0.04], [-0.06, y + 0.0]);
  drawBirdHead(pen, bird, hx, hy, neck > 0.15 ? 0.1 : 0.15, asleep);
  if (head) pen.at(hx, hy, neck > 0.15 ? 0.1 : 0.15, head);
  if (held) pen.at(hx + bird.billLong * 0.7 + 0.1, hy + 0.04, 1, held);
}

// ── The map ─────────

interface Atlas {
  look: Look;
  line: string;
  sea: string;
  ripple: string;
  green: string;
  rock: string;
  snow: string;
  wood: string;
  brights: readonly string[];
  /** Swallow, crane, stork, goose, duck, flamingo, parrot, gull */
  birds: readonly Bird[];
}

function drawPeak(pen: Pen, { rock, snow, line }: Atlas, x: number, y: number, w: number, h: number) {
  const trace: Trace = (c) => {
    c.moveTo(x - w / 2, y);
    c.lineTo(x - w * 0.12, y - h * 0.8);
    c.lineTo(x + w * 0.04, y - h);
    c.lineTo(x + w * 0.2, y - h * 0.72);
    c.lineTo(x + w / 2, y);
    c.closePath();
  };
  pen.form(rock, trace, 0.012, line);
  pen.clip(trace, () => {
    pen.facet(lerpColor(rock, line, 0.24), [x + w * 0.04, y - h], [x + w * 0.12, y - h * 0.5], [x + w * 0.02, y - h * 0.3], [x + w * 0.14, y], [x + w * 0.6, y]);
    pen.facet(snow, [x - w * 0.4, y - h * 1.1], [x + w * 0.4, y - h * 1.1], [x + w * 0.24, y - h * 0.58], [x + w * 0.13, y - h * 0.7], [x + w * 0.05, y - h * 0.52], [x - w * 0.05, y - h * 0.68], [x - w * 0.13, y - h * 0.5], [x - w * 0.26, y - h * 0.62]);
  });
}

function drawWood(pen: Pen, { green, look, line, wood }: Atlas, x: number, y: number, seedling: number) {
  for (const [k, [dx, dy]] of [[-0.09, -0.03], [0.02, -0.045], [0.1, -0.015], [-0.04, 0.02], [0.055, 0.03]].entries()) {
    const tone = (k + Math.floor(seedling * 5)) % 3 ? green : light(look, green, 0.2);
    pen.line(wood, 0.012, [x + dx, y + dy], [x + dx, y + dy - 0.04]);
    if (seedling < 0.5) pen.poly(tone, [[x + dx - 0.042, y + dy - 0.02], [x + dx, y + dy - 0.13], [x + dx + 0.042, y + dy - 0.02]], 0.01);
    else pen.form(tone, (c) => c.ellipse(x + dx, y + dy - 0.065, 0.042, 0.048, 0, 0, TAU), 0.01, line);
  }
}

function drawTown(pen: Pen, { brights, look, line }: Atlas, x: number, y: number, k: number) {
  for (const [i, [dx, h]] of [[-0.09, 0.07], [0, 0.1], [0.08, 0.065]].entries()) {
    const roof = nth(brights, k + i);
    pen.box(lerpColor(look.pale, roof, 0.12), x + dx - 0.035, y - h, 0.07, h, 0, 0.009);
    pen.poly(roof, [[x + dx - 0.047, y - h], [x + dx, y - h - 0.055], [x + dx + 0.047, y - h]], 0.009);
    pen.flat(line, x + dx - 0.011, y - 0.034, 0.022, 0.034);
  }
}

interface Site {
  pen: Pen;
  atlas: Atlas;
  own: readonly number[];
}
/** What there is to see where routes meet. One unit is about the width of the land. */
const SITES: readonly ((site: Site) => void)[] = [
  ({ pen, atlas }) => { // Soup is ready on the highest mountain
    const { look, birds, line, brights } = atlas;
    drawPeak(pen, atlas, -0.36, 0.14, 0.46, 0.34);
    drawPeak(pen, atlas, 0.38, 0.15, 0.42, 0.28);
    const top = -0.28;
    pen.poly(atlas.rock, [[-0.45, 0.17], [-0.33, -0.02], [-0.27, -0.04], [-0.16, top], [0.16, top], [0.24, -0.09], [0.31, -0.06], [0.45, 0.17]], 0.013);
    pen.facet(lerpColor(atlas.rock, line, 0.24), [0.05, top], [0.16, top], [0.24, -0.09], [0.31, -0.06], [0.45, 0.17], [0.16, 0.17], [0.06, 0]);
    pen.facet(atlas.snow, [-0.16, top], [0.16, top], [0.205, top + 0.12], [0.17, top + 0.08], [0.11, top + 0.16], [0.03, top + 0.07], [-0.05, top + 0.15], [-0.13, top + 0.08], [-0.215, top + 0.13]);
    // Fire and pot
    for (const [x, h] of [[-0.05, 0.06], [0, 0.085], [0.05, 0.06]]) pen.poly(x ? near(look, 14, 0.56) : near(look, 46, 0.78), [[x - 0.028, top], [x, top - h], [x + 0.028, top]], 0.006);
    const pot: Trace = (c) => {
      c.moveTo(-0.13, top - 0.17);
      c.bezierCurveTo(-0.17, top - 0.02, 0.17, top - 0.02, 0.13, top - 0.17);
      c.closePath();
    };
    pen.form(lerpColor(look.ink, look.pale, look.night ? 0.32 : 0.16), pot, 0.013);
    pen.ball(near(look, 20, 0.62), 0, top - 0.17, 0.14, 0.032, 0, 0.014);
    for (const [x, tone] of [[-0.06, 0], [0.02, 1], [0.07, 2]]) pen.disc(nth(brights, tone), x, top - 0.172 + (tone % 2) * 0.008, 0.016, 0.01);
    for (const x of [-0.05, 0.03, 0.09]) pen.curve(look.pale, 0.014, [[x, top - 0.22], [x + 0.025, top - 0.26], [x - 0.015, top - 0.31], [x + 0.02, top - 0.36]]);
    pen.at(-0.24, -0.17, 0.27, (p) => drawStander(p, birds[1], { bow: 0.25, head: (h) => {
      h.box(look.pale, -0.8, -1.9, 1.5, 1.2, 0.3, 0.22);
    }, held: (h) => {
      h.line(line, 0.05, [-0.02, -0.02], [0.32, 0.12]);
      h.ball(near(look, 44, 0.76), 0.34, 0.15, 0.07, 0.05, 0, 0.02);
    } }), 0, false, 0.036);
    const bowl = (p: Pen) => p.form(near(look, 200, 0.62), (c) => {
      c.moveTo(-0.13, 0.0);
      c.arc(0, 0, 0.13, 0, Math.PI);
      c.closePath();
    });
    pen.at(0.25, -0.16, 0.2, (p) => drawStander(p, birds[4], { held: bowl }), 0, true, 0.045);
    pen.at(0.38, 0.03, 0.2, (p) => drawStander(p, birds[6], { held: bowl }), 0, true, 0.045);
    pen.at(-0.4, 0.09, 0.17, (p) => drawStander(p, birds[0], { held: bowl }), 0, false, 0.045);
  },
  ({ pen, atlas }) => { // The goose explains the map
    const { look, birds, line, wood, sea, brights } = atlas;
    for (const x of [-0.05, 0.27]) pen.line(line, 0.024, [x, 0.12], [x + (x < 0 ? 0.03 : -0.03), -0.36]);
    for (const x of [-0.05, 0.27]) pen.line(wood, 0.012, [x, 0.12], [x + (x < 0 ? 0.03 : -0.03), -0.36]);
    pen.box(look.pale, -0.08, -0.38, 0.38, 0.29, 0.01, 0.014);
    pen.flat(lerpColor(sea, look.pale, 0.4), -0.06, -0.36, 0.34, 0.25);
    pen.blob(near(look, 95, 0.6), [[-0.04, -0.3], [0.05, -0.34], [0.1, -0.26], [0.02, -0.2], [-0.04, -0.24]], 0.007);
    pen.blob(near(look, 40, 0.72), [[0.12, -0.2], [0.22, -0.25], [0.26, -0.17], [0.16, -0.13]], 0.007);
    for (let k = 0; k < 7; k++) pen.disc(near(look, 6, 0.5), 0.02 + k * 0.027, -0.28 + Math.sin(k * 0.6) * 0.03 + k * 0.012, 0.008);
    pen.at(-0.23, 0.13, 0.42, (p) => drawStander(p, birds[3], { head: (h) => {
      for (const x of [0.15, 0.85]) h.arc(line, 0.16, x, -0.1, 0.32);
    }, held: (h) => h.line(line, 0.03, [-0.04, 0], [0.42, -0.24]) }), 0, false, 0.03);
    for (const [k, [x, y]] of [[0.0, 0.2], [0.14, 0.23], [0.28, 0.2]].entries()) pen.at(x, y, 0.15, (p) => drawStander(p, { ...birds[k === 1 ? 4 : 0], body: nth(brights, k), wing: deep(look, nth(brights, k), 0.25), head: nth(brights, k), belly: look.pale }, { bow: -0.2 }), 0, true, 0.05);
  },
  ({ pen, atlas }) => { // One line ends in a bath
    const { look, birds, line } = atlas;
    drawWood(pen, atlas, -0.34, 0.06, 0.8);
    drawWood(pen, atlas, 0.36, 0.02, 0.8);
    pen.at(-0.02, -0.12, 0.3, (p) => drawStander(p, birds[4], { asleep: true, head: (h) => {
      h.form(near(look, 350, 0.62), (c) => {
        c.moveTo(-1, -0.2);
        c.bezierCurveTo(-1.2, -1.7, 1.2, -1.7, 1, -0.3);
        c.closePath();
      }, 0.16);
    } }), 0, false, 0.034);
    for (const [x, y, r] of [[-0.17, -0.14, 0.05], [-0.09, -0.17, 0.045], [0.12, -0.16, 0.055], [0.2, -0.13, 0.042], [0.04, -0.14, 0.05], [-0.02, -0.12, 0.05]]) pen.ball(look.pale, x, y, r, r, 0, 0.008);
    for (const [x, y, r] of [[-0.2, -0.3, 0.02], [0.24, -0.27, 0.026], [0.18, -0.38, 0.016]]) pen.arc(look.pale, 0.008, x, y, r);
    for (const x of [-0.17, 0.17]) pen.ball(near(look, 45, 0.76), x, 0.12, 0.03, 0.036, 0, 0.01);
    pen.form(look.pale, (c) => {
      c.moveTo(-0.29, -0.13);
      c.bezierCurveTo(-0.27, 0.15, 0.27, 0.15, 0.29, -0.13);
      c.closePath();
    }, 0.013);
    pen.box(look.pale, -0.32, -0.15, 0.64, 0.04, 0.02, 0.012);
    pen.line(near(look, 200, 0.6), 0.016, [-0.22, -0.02], [0.22, -0.02]);
    pen.stroke(line, 0.028, (c) => {
      c.moveTo(0.33, 0.1);
      c.lineTo(0.33, -0.22);
      c.quadraticCurveTo(0.32, -0.28, 0.25, -0.26);
    });
    pen.stroke(near(look, 45, 0.76), 0.014, (c) => {
      c.moveTo(0.33, 0.1);
      c.lineTo(0.33, -0.22);
      c.quadraticCurveTo(0.32, -0.28, 0.25, -0.26);
    });
  },
  ({ pen, atlas, own }) => { // A town with nests on the chimneys
    const { birds, look, wood, brights } = atlas;
    drawWood(pen, atlas, -0.36, 0.06, own[0]);
    for (const [k, [x, w, h]] of [[-0.19, 0.16, 0.15], [0, 0.18, 0.24], [0.2, 0.17, 0.13]].entries()) {
      const roof = nth(brights, k + own[1] * 5);
      pen.box(lerpColor(look.pale, roof, 0.14), x - w / 2, 0.12 - h, w, h, 0, 0.012);
      pen.poly(roof, [[x - w * 0.62, 0.12 - h], [x - w * 0.2, 0.02 - h], [x + w * 0.2, 0.02 - h], [x + w * 0.62, 0.12 - h]], 0.012);
      for (const dx of [-0.045, 0.02]) pen.box(k === 1 ? near(look, 48, 0.84) : lerpColor(look.ink, roof, 0.3), x + dx, 0.15 - h, 0.034, 0.045, 0, 0.007);
    }
    pen.box(near(look, 14, 0.46), -0.03, -0.32, 0.06, 0.13, 0, 0.01);
    pen.at(0, -0.34, 0.27, (p) => drawStander(p, birds[2]), 0, own[2] < 0.5, 0.036);
    for (let k = 0; k < 7; k++) pen.line(k % 2 ? wood : light(look, wood, 0.3), 0.014, [-0.09 + k * 0.006, -0.325 - (k % 3) * 0.014], [0.09 - k * 0.004, -0.345 + (k % 3) * 0.012]);
    drawTown(pen, atlas, 0.4, 0.06, 2);
  },
  ({ pen, atlas, own }) => { // Warm springs for tired legs
    const { birds, look, line } = atlas;
    drawPeak(pen, atlas, -0.3, 0.04, 0.34, 0.3);
    drawWood(pen, atlas, 0.38, 0.0, own[0]);
    pen.form(near(look, 195, 0.66), (c) => c.ellipse(0.04, 0.1, 0.28, 0.1, 0, 0, TAU), 0.014, line);
    pen.arc(look.pale, 0.009, 0.0, 0.11, 0.07, 0.3, Math.PI - 0.3);
    for (const [x, s, flip] of [[-0.08, 0.34, false], [0.18, 0.36, true]] as const) pen.at(x, 0.13, s, (p) => drawStander(p, birds[5], { bow: flip ? 0 : 0.7 }), 0, flip, 0.032);
    for (const x of [0.02, 0.1, 0.26]) pen.curve(look.pale, 0.012, [[x, -0.02], [x + 0.025, -0.07], [x - 0.01, -0.12], [x + 0.015, -0.17]]);
  },
  ({ pen, atlas, own }) => { // A lighthouse for those who fly at night
    const { look, brights, line } = atlas;
    drawPeak(pen, atlas, -0.33, 0.08, 0.3, 0.2);
    drawTown(pen, atlas, 0.33, 0.1, Math.floor(own[1] * 5));
    pen.facet(withAlpha(near(look, 48, 0.86), 0.55), [0.02, -0.4], [0.52, -0.55], [0.52, -0.27]);
    const red = nth(brights, own[2] * 5);
    const tower: Trace = (c) => {
      c.moveTo(-0.09, 0.13);
      c.lineTo(-0.05, -0.34);
      c.lineTo(0.05, -0.34);
      c.lineTo(0.09, 0.13);
      c.closePath();
    };
    pen.form(look.pale, tower, 0.013);
    pen.clip(tower, () => {
      for (const y of [-0.3, -0.1, 0.1]) pen.flat(red, -0.1, y - 0.05, 0.2, 0.095);
    });
    pen.box(near(look, 48, 0.84), -0.04, -0.44, 0.08, 0.1, 0, 0.012);
    pen.poly(red, [[-0.065, -0.44], [0, -0.53], [0.065, -0.44]], 0.012);
    pen.line(line, 0.02, [-0.075, -0.34], [0.075, -0.34]);
    pen.at(-0.17, 0.14, 0.24, (p) => drawStander(p, atlas.birds[7]), 0, true, 0.04);
  },
  ({ pen, atlas, own }) => { // Hills, woods and a nest
    const { look, wood, birds } = atlas;
    drawPeak(pen, atlas, -0.17, 0.06, 0.42, 0.36);
    drawPeak(pen, atlas, 0.12, 0.1, 0.34, 0.25);
    for (const [x, y] of [[-0.36, 0.12], [0.36, 0.06], [-0.12, 0.17], [0.22, 0.2]]) drawWood(pen, atlas, x, y, own[0]);
    pen.ball(wood, 0.38, -0.12, 0.09, 0.04, 0, 0.012);
    for (const dx of [-0.035, 0.02]) pen.ball(look.pale, 0.38 + dx, -0.15, 0.026, 0.034, 0, 0.008);
    pen.at(0.41, -0.16, 0.17, (p) => drawStander(p, birds[0]), 0, true, 0.045);
  },
];

/** The line of a route: pairs of points on both sides, or marks at even steps */
type Style = (pen: Pen, path: readonly [number, number, number][], color: string, pale: string) => void;
const marks = (path: readonly [number, number, number][], every: number, visit: (x: number, y: number, a: number, k: number) => void) => {
  for (let i = Math.floor(every / 2), k = 0; i < path.length; i += every, k++) visit(...path[i], k);
};
const along = (path: readonly [number, number, number][]): Trace => (c) => {
  for (const [x, y] of path) c.lineTo(x, y);
};
/** Points of a path are this far apart. */
const PACE = 0.02;
const STYLES: readonly Style[] = [
  (pen, path, color) => marks(path, 3, (x, y) => pen.disc(color, x, y, 0.017)),
  (pen, path, color) => marks(path, 6, (x, y, a) => pen.line(color, 0.024, polar(-0.034, a, x, y), polar(0.034, a, x, y))),
  (pen, path, color) => marks(path, 8, (x, y, a, k) => (k % 2 ? pen.disc(color, x, y, 0.02) : pen.line(color, 0.022, polar(-0.07, a, x, y), polar(0.07, a, x, y)))),
  (pen, path, color, pale) => {
    pen.stroke(color, 0.05, along(path));
    pen.stroke(pale, 0.02, along(path));
  },
  (pen, path, color) => marks(path, 5, (x, y, a) => pen.facet(color, polar(0.036, a, x, y), polar(0.03, a + 2.3, x, y), polar(0.03, a - 2.3, x, y))),
  (pen, path, color) => pen.stroke(color, 0.02, (c) => {
    for (const [i, [x, y, a]] of path.entries()) c.lineTo(...polar(Math.sin(i * 0.85) * 0.028, a + Math.PI / 2, x, y));
  }),
  (pen, path, color) => marks(path, 7, (x, y, a, k) => {
    // Footprints
    const [fx, fy] = polar(k % 2 ? 0.026 : -0.026, a + Math.PI / 2, x, y);
    for (const t of [-0.55, 0, 0.55]) pen.line(color, 0.012, [fx, fy], polar(0.046, a + t, fx, fy));
  }),
  (pen, path, color) => {
    // Rails
    marks(path, 3, (x, y, a) => pen.line(color, 0.014, polar(0.034, a + Math.PI / 2, x, y), polar(-0.034, a + Math.PI / 2, x, y)));
    for (const s of [-1, 1]) pen.stroke(color, 0.011, (c) => {
      for (const [x, y, a] of path) c.lineTo(...polar(s * 0.021, a + Math.PI / 2, x, y));
    });
  },
];
const [WALKS, RAILS] = [6, 7];

function drawSuitcase(pen: Pen, color: string) {
  const { look } = pen;
  pen.line(look.ink, 0.02, [0, 0], [0, 0.1]);
  pen.arc(look.ink, 0.03, 0, 0.13, 0.05, Math.PI, TAU);
  pen.box(color, -0.17, 0.13, 0.34, 0.24, 0.03);
  for (const x of [-0.09, 0.09]) pen.flat(light(look, color, 0.45), x - 0.018, 0.14, 0.036, 0.22);
}

function drawHatOn(pen: Pen, color: string, ribbon: string) {
  pen.ball(color, 0, -0.75, 1.7, 0.36, 0, 0.18);
  pen.form(color, (c) => {
    c.moveTo(-0.9, -0.8);
    c.bezierCurveTo(-0.9, -1.8, 0.9, -1.8, 0.9, -0.8);
    c.closePath();
  }, 0.18);
  pen.line(ribbon, 0.2, [-0.86, -0.92], [0.86, -0.92]);
}

function drawTrain(pen: Pen, atlas: Atlas) {
  const { look, brights, line } = atlas;
  const hen: Bird = { ...atlas.birds[7], body: look.pale, head: look.pale, crest: near(look, 6, 0.5), bill: near(look, 42, 0.74), billLong: 0.06 };
  for (const [k, x] of [-0.36, 0.02].entries()) {
    const paint = nth(brights, k * 2 + 1);
    pen.box(paint, x - 0.17, -0.25, 0.34, 0.2, 0.02);
    pen.box(deep(look, paint, 0.25), x - 0.185, -0.275, 0.37, 0.035, 0.015);
    for (const dx of [-0.1, 0.02]) {
      pen.box(lerpColor(look.ink, paint, 0.2), x + dx - 0.02, -0.21, 0.1, 0.09, 0.012, 0.014);
      pen.clip((c) => c.rect(x + dx - 0.02, -0.23, 0.14, 0.11), () => drawBirdHead(pen, k ? hen : nth(atlas.birds, dx < 0 ? 4 : 0), x + dx + 0.03, -0.145, 0.036));
    }
    for (const dx of [-0.09, 0.09]) pen.ball(line, x + dx, -0.03, 0.035, 0.035, 0, 0.01);
  }
  const red = near(look, 8, 0.5);
  pen.box(red, 0.26, -0.21, 0.24, 0.13, [0.01, 0.06, 0.02, 0.01]);
  pen.box(red, 0.22, -0.3, 0.12, 0.23, 0.012);
  pen.box(look.pale, 0.25, -0.27, 0.06, 0.07, 0.008, 0.012);
  pen.box(line, 0.41, -0.29, 0.045, 0.09, 0, 0.012);
  for (const [x, y, r] of [[0.42, -0.35, 0.035], [0.35, -0.41, 0.045], [0.26, -0.45, 0.055]]) pen.disc(look.pale, x, y, r);
  for (const x of [0.28, 0.43]) pen.ball(line, x, -0.035, 0.045, 0.045, 0, 0.01);
}

// scheme-mode: semantic — bg tints the sea, foregrounds for lands, routes and birds
export const birdMigrationRoutes: PatternGenerator = {
  name: 'bird-migration-routes',
  displayName: 'Bird Migration Routes',
  description:
    'A map of all the ways birds take, each line with its own marks: swallows, cranes and parrots fly, one walks, a hen goes by train, a stork carries a suitcase, a goose explains the map, all meet for soup on a mountain, and one dotted line ends in a bath.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mapSize = getParam(options, paramDefs, 'mapSize');
    const routes = getParam(options, paramDefs, 'routes');
    const travellers = getParam(options, paramDefs, 'travellers');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 10);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 104);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const sea = toned(look, lerpColor(single ? look.brights[0] : near(look, 200, 0.5), bg, 0.12), night ? 0.2 : 0.56);
    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.03), night ? 0.58 : 0.46));
    const line = lerpColor(ink, sea, 0.08);
    const white = pale;
    const dark = lerpColor(ink, pale, night ? 0.34 : 0.14);
    const orange = near(look, 26, 0.6);
    const red = near(look, 6, 0.48);
    const birds: readonly Bird[] = [
      { body: near(look, 225, 0.3), belly: white, wing: near(look, 225, 0.3), tip: dark, head: near(look, 225, 0.3), bill: dark, neck: 0, legs: 0.06, billLong: 0.05, tail: 'fork' },
      { body: lerpColor(white, ink, 0.12), belly: white, wing: lerpColor(white, ink, 0.24), tip: dark, head: white, bill: lerpColor(dark, orange, 0.35), neck: 0.8, legs: 0.85, billLong: 0.16, tail: 'short', crest: red },
      { body: white, belly: white, wing: white, tip: dark, head: white, bill: red, neck: 0.55, legs: 0.7, billLong: 0.2, tail: 'short' },
      { body: lerpColor(near(look, 30, 0.5), pale, 0.15), belly: pale, wing: near(look, 28, 0.42), tip: dark, head: near(look, 30, 0.34), bill: orange, neck: 0.5, legs: 0.16, billLong: 0.09, tail: 'fan' },
      { body: lerpColor(near(look, 35, 0.6), pale, 0.25), belly: pale, wing: near(look, 205, 0.5), tip: white, head: near(look, 150, 0.4), bill: near(look, 46, 0.78), neck: 0.14, legs: 0.1, billLong: 0.11, tail: 'short' },
      { body: lerpColor(near(look, 350, 0.64), pale, 0.2), belly: lerpColor(near(look, 350, 0.64), pale, 0.45), wing: near(look, 350, 0.6), tip: dark, head: lerpColor(near(look, 350, 0.64), pale, 0.3), bill: dark, neck: 0.9, legs: 0.9, billLong: 0.05, tail: 'short', hook: true },
      { body: red, belly: near(look, 46, 0.8), wing: near(look, 215, 0.46), tip: near(look, 140, 0.5), head: red, bill: lerpColor(pale, orange, 0.3), neck: 0, legs: 0.08, billLong: 0.03, tail: 'long', hook: true },
      { body: white, belly: white, wing: lerpColor(white, ink, 0.3), tip: dark, head: white, bill: near(look, 44, 0.74), neck: 0, legs: 0.16, billLong: 0.09, tail: 'fan' },
    ];
    const atlas: Atlas = {
      look,
      line,
      sea,
      ripple: lerpColor(sea, pale, night ? 0.16 : 0.4),
      green: toned(look, near(look, 145, 0.42), night ? 0.42 : 0.38),
      rock: lerpColor(near(look, 24, 0.56), lerpColor(ink, pale, 0.55), single ? 0 : 0.35),
      snow: pale,
      wood: near(look, 28, 0.38),
      brights: colors,
      birds,
    };
    const lands = [100, 42, 18, 75, 335].map((hue, i) => toned(look, lerpColor(near(look, hue, 0.6), bg, single ? 0.3 + i * 0.07 : 0.05), night ? 0.38 : 0.78 - (i % 2) * 0.06));

    const [dx, dy] = [1.72 * mapSize, 0.98 * mapSize];
    const [offX, offY] = [(scene[0] - 0.5) * dx, (scene[1] - 0.5) * dy];
    /** The place where routes meet */
    const node = (col: number, row: number): Dot => {
      const [jx, jy] = rolls(place(1, row, col), 2);
      return [offX + (col + (row & 1) * 0.5 + (jx - 0.5) * 0.14) * dx, offY + (row + (jy - 0.5) * 0.16) * dy];
    };
    const [rowFrom, rowTo] = [Math.floor((-halfY - offY) / dy) - 1, Math.ceil((halfY - offY) / dy) + 1];
    const [colFrom, colTo] = [Math.floor((-halfX - offX) / dx) - 2, Math.ceil((halfX - offX) / dx) + 1];
    const stride = pick([1, 2, 3, 5], scene[2]);
    const siteAt = (col: number, row: number) => {
      const serial = col + row * 3;
      const n = wrapIndex(serial * stride + Math.floor(scene[3] * 45), 8);
      return n === 7 ? 0 : n;
    };

    // Sea with small waves
    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let j = Math.floor(-halfY / 0.17); j * 0.17 < halfY + 0.1; j++) for (let i = Math.floor(-halfX / 0.36) - 1; i * 0.36 < halfX; i++) {
      const [x, y] = [(i + (j & 1) * 0.5) * 0.36, j * 0.17];
      pen.stroke(atlas.ripple, 0.01, (c) => {
        c.moveTo(x, y);
        c.quadraticCurveTo(x + 0.03, y - 0.04, x + 0.06, y);
        c.quadraticCurveTo(x + 0.09, y - 0.04, x + 0.12, y);
      });
    }

    // Lands: first the lines round all coasts, then the ground
    const coasts: { trace: Trace; col: number; row: number }[] = [];
    for (let row = rowFrom; row <= rowTo; row++) for (let col = colFrom; col <= colTo; col++) {
      const own = place(2, row, col);
      const [wide, high, more, side] = rolls(own, 4);
      const [x, y] = node(col, row);
      const points = blobPoints(own, { x, y: y + 0.01, rx: (0.54 + wide * 0.14) * mapSize, ry: (0.32 + high * 0.08) * mapSize, points: 11, irregularity: 0.17 });
      coasts.push({ trace: (c) => traceClosedPath(c, points), col, row });
      const isle = blobPoints(own, { x: x + (side - 0.5) * 0.5 * dx + 0.42 * dx * (side < 0.5 ? -1 : 1), y: y + (more - 0.5) * 0.3, rx: 0.1, ry: 0.06, points: 7, irregularity: 0.25 });
      if (more < 0.6) coasts.push({ trace: (c) => traceClosedPath(c, isle), col: col + 1, row });
    }
    for (const [wide, tone] of [[0.17, 0.3], [0.12, 0], [0.075, 0.62]]) for (const { trace } of coasts) pen.stroke(tone ? lerpColor(sea, pale, night ? tone * 0.4 : tone) : sea, wide, trace);
    for (const { trace, col, row } of coasts) {
      const land = lands[wrapIndex(col * 2 + row * 3 + Math.floor(scene[4] * 9), lands.length)];
      pen.form(land, trace, 0.014, line);
      pen.clip(trace, () => {
        const [x, y] = node(col, row);
        for (let k = 0; k < 4; k++) pen.stroke(lerpColor(land, ink, 0.09), 0.012, (c) => c.ellipse(x + 0.05, y + 0.05, (0.62 - k * 0.13) * mapSize, (0.38 - k * 0.08) * mapSize, 0.2, 0, TAU));
      });
    }

    // Routes run through the meeting places in three directions
    interface Leg {
      path: [number, number, number][];
      style: number;
      color: string;
      own: number[];
    }
    const legs: Leg[] = [];
    const next: readonly ((col: number, row: number) => [number, number])[] = [
      (col, row) => [col + 1, row],
      (col, row) => [col + (row & 1), row + 1],
      (col, row) => [col + (row & 1), row - 1],
    ];
    const before: readonly ((col: number, row: number) => [number, number])[] = [
      (col, row) => [col - 1, row],
      (col, row) => [col - 1 + (row & 1), row - 1],
      (col, row) => [col - 1 + (row & 1), row + 1],
    ];
    const chainOf = (way: number, col: number, row: number) => (way === 0 ? row : way === 1 ? col * 2 + (row & 1) - row : col * 2 + (row & 1) + row);
    for (let way = 0; way < 3; way++) for (let row = rowFrom - 1; row <= rowTo + 1; row++) for (let col = colFrom; col <= colTo; col++) {
      const chain = chainOf(way, col, row);
      const own = rolls(place(3, way, row, col), 6);
      const chainOwn = rolls(place(4, way, chain), 3);
      if (chainOwn[0] > routes) continue;
      const [a, b] = [node(col, row), node(...next[way](col, row))];
      if (Math.max(a[0], b[0]) < -halfX - 0.3 || Math.min(a[0], b[0]) > halfX + 0.3 || Math.max(a[1], b[1]) < -halfY - 0.3 || Math.min(a[1], b[1]) > halfY + 0.3) continue;
      const [z, d] = [node(...before[way](col, row)), node(...next[way](...next[way](col, row)))];
      // A long bend between two places, smooth where it passes them
      const bow = (own[0] < 0.5 ? -1 : 1) * (0.1 + own[1] * 0.16);
      const pull = way === 0 ? 0.42 : 0.3;
      const [ta, tb]: [Dot, Dot] = [[(b[0] - z[0]) * pull * 0.6, (b[1] - z[1]) * pull * 0.6 + (way === 0 ? 0.34 * (chainOwn[2] < 0.5 ? 1 : -1) * (wrapIndex(col, 2) ? 1 : -1) : 0)], [(d[0] - a[0]) * pull * 0.6, (d[1] - a[1]) * pull * 0.6 + (way === 0 ? -0.34 * (chainOwn[2] < 0.5 ? 1 : -1) * (wrapIndex(col, 2) ? 1 : -1) : 0)]];
      const normal: Dot = [-(b[1] - a[1]) * bow, (b[0] - a[0]) * bow];
      const point = (t: number): Dot => {
        const s = 1 - t;
        const [p1, p2] = [[a[0] + ta[0], a[1] + ta[1]], [b[0] - tb[0], b[1] - tb[1]]];
        const push = 3.2 * t * t * s * s * 3;
        return [0, 1].map((k) => s * s * s * a[k] + 3 * s * s * t * p1[k] + 3 * s * t * t * p2[k] + t * t * t * b[k] + normal[k] * push) as unknown as Dot;
      };
      const rough = Array.from({ length: 41 }, (_, i) => point(i / 40));
      const lengths = [0];
      for (let i = 1; i < rough.length; i++) lengths.push(lengths[i - 1] + Math.hypot(rough[i][0] - rough[i - 1][0], rough[i][1] - rough[i - 1][1]));
      const total = lengths[40];
      const count = Math.max(2, Math.round(total / PACE));
      const path: [number, number, number][] = [];
      for (let i = 0, at = 1; i <= count; i++) {
        const far = (i / count) * total;
        while (at < 40 && lengths[at] < far) at++;
        const [p, q] = [rough[at - 1], rough[at]];
        const [x, y] = between(p, q, (far - lengths[at - 1]) / (lengths[at] - lengths[at - 1] || 1));
        path.push([x, y, Math.atan2(q[1] - p[1], q[0] - p[0])]);
      }
      const style = wrapIndex(chain * 3 + way * 5 + Math.floor(scene[5] * 8), 8);
      const ground = colors[wrapIndex(chain * 2 + way + Math.floor(scene[6] * 9), colors.length)];
      legs.push({ path, style, color: distinct(lands[0], [toned(look, ground, night ? 0.7 : 0.34), night ? pale : ink], 90), own });
    }
    for (const { path } of legs) pen.stroke(withAlpha(night ? ink : pale, 0.78), 0.074, along(path));
    for (const { path, style, color } of legs) STYLES[style](pen, path, color, night ? ink : pale);

    // Meeting places, from the back to the front
    const sites: [number, number, number, number][] = [];
    for (let row = rowFrom; row <= rowTo; row++) for (let col = colFrom; col <= colTo; col++) sites.push([...node(col, row), col, row]);
    sites.sort((a, b) => a[1] - b[1]);
    for (const [x, y, col, row] of sites) {
      if (Math.abs(x) > halfX + 1.1 || y > halfY + 0.7 || y < -halfY - 0.35) continue;
      const own = rolls(place(5, row, col), 12);
      // Small country round the meeting place
      for (const [k, [ax, ay]] of [[-0.42, -0.17], [0.4, -0.18], [0.02, 0.265], [-0.4, 0.19], [0.44, 0.17]].entries()) {
        const kind = own[4 + k];
        const [px, py] = [x + ax * mapSize, y + (ay + 0.02) * mapSize];
        if (kind < 0.42) drawWood(pen, atlas, px, py, own[0] < 0.5 ? 0.2 : 0.8);
        else if (kind < 0.62) drawPeak(pen, atlas, px, py + 0.02, 0.17, 0.13);
        else if (kind < 0.76) drawTown(pen, atlas, px, py + 0.02, Math.floor(kind * 40));
      }
      // At sea
      const [wx, wy] = [x + dx * 0.5, y + (own[9] - 0.5) * 0.16];
      if (own[10] < 0.3) pen.at(wx, wy, 0.3, (p) => {
        p.form(near(look, 215, 0.34), (c) => {
          c.moveTo(-0.5, 0.1);
          c.bezierCurveTo(-0.45, -0.34, 0.2, -0.36, 0.34, 0);
          c.quadraticCurveTo(0.42, -0.06, 0.4, -0.2);
          c.quadraticCurveTo(0.3, -0.26, 0.24, -0.36);
          c.quadraticCurveTo(0.4, -0.38, 0.46, -0.26);
          c.quadraticCurveTo(0.54, -0.36, 0.7, -0.32);
          c.quadraticCurveTo(0.6, -0.22, 0.52, -0.18);
          c.quadraticCurveTo(0.56, 0.06, 0.4, 0.1);
          c.closePath();
        }, 0.04);
        p.disc(pale, -0.32, -0.04, 0.03);
        for (const s of [-1, 1]) p.curve(pale, 0.04, [[-0.16, -0.3], [-0.16 + s * 0.04, -0.46], [-0.16 + s * 0.14, -0.46]]);
        for (const u of [-0.55, -0.15, 0.25]) p.curve(atlas.ripple, 0.035, [[u, 0.12], [u + 0.12, 0.08], [u + 0.26, 0.12]]);
      }, 0, own[11] < 0.5);
      else if (own[10] < 0.55) pen.at(wx, wy, 0.26, (p) => {
        p.poly(nth(colors, own[11] * 6), [[-0.44, -0.08], [0.46, -0.08], [0.32, 0.12], [-0.3, 0.12]], 0.045);
        p.line(line, 0.05, [0, -0.08], [0, -0.62]);
        p.poly(pale, [[0.05, -0.6], [0.36, -0.18], [0.05, -0.16]], 0.04);
        p.poly(pale, [[-0.05, -0.52], [-0.3, -0.18], [-0.05, -0.16]], 0.04);
      });
      else if (own[10] < 0.72) for (let k = 0; k < 8; k++) {
        // A wind rose
        const [a, long] = [(k * TAU) / 8, k % 2 ? 0.09 : 0.16];
        pen.facet(pale, [wx, wy], polar(long * 0.3, a - 0.5, wx, wy), polar(long, a, wx, wy));
        pen.facet(line, [wx, wy], polar(long * 0.3, a + 0.5, wx, wy), polar(long, a, wx, wy));
      }
      pen.at(x, y, 0.92 * mapSize ** 0.7, (p) => SITES[siteAt(col, row)]({ pen: p, atlas, own }), 0, own[3] < 0.5);
    }

    // Travellers in the middle of the legs
    for (const [i, { path, style, own }] of legs.entries()) {
      if (own[2] > travellers) continue;
      const [x, y, a] = path[Math.floor(path.length * (0.44 + own[3] * 0.12))];
      if (Math.abs(x) > halfX + 0.5 || Math.abs(y) > halfY + 0.5) continue;
      const back = own[4] < 0.24;
      const lean = clamp(back ? -a : a, -0.6, 0.6);
      const kind = Math.floor(own[5] * 7.99);
      if (style === RAILS && wrapIndex(i, 2)) continue;
      if (style === RAILS) pen.at(x, y + 0.02, 0.52, (p) => drawTrain(p, atlas), a, false, 0.022);
      else if (style === WALKS) pen.at(x, y + 0.02, 0.34, (p) => drawStander(p, { ...birds[2], body: dark, belly: white, wing: lerpColor(dark, pale, 0.12), head: lerpColor(near(look, 350, 0.6), pale, 0.4), neck: 1, legs: 1, billLong: 0.09, bill: orange }, { step: 1, head: (h) => drawHatOn(h, near(look, 46, 0.78), red)  }), 0, back, 0.03);
      else if (kind === 0 || kind === 7) for (const [k, [fx, fy]] of [[0.14, 0], [0.02, -0.11], [0.0, 0.11], [-0.12, -0.2], [-0.14, 0.19]].entries()) pen.at(x + (back ? -fx : fx), y + fy, 0.15, (p) => drawFlyer(p, birds[kind], (k * 2 + i) % 3 ? 1 : -0.8), lean, back, 0.05);
      else if (kind === 4 || kind === 6 || kind === 3) for (const [k, [fx, fy]] of [[0.08, 0.05], [-0.13, -0.1]].entries()) pen.at(x + (back ? -fx : fx), y + fy, 0.25, (p) => drawFlyer(p, birds[kind], k ? -0.85 : 1), lean, back, 0.036);
      else pen.at(x, y, 0.33, (p) => drawFlyer(p, birds[kind], own[1] < 0.6 ? 1 : -0.9, kind === 2 ? (h) => drawSuitcase(h, near(look, 28, 0.5)) : undefined), lean, back, 0.03);
    }

    // The folds of a map that has been used
    const fold = 0.94 * mapSize;
    for (let k = Math.floor((-halfX - offX) / fold); k * fold + offX < halfX; k++) {
      const x = k * fold + offX + 0.3;
      pen.line(withAlpha(k & 1 ? ink : pale, 0.22), 0.008, [x, -halfY], [x, halfY]);
    }
    ctx.restore();
  },
};
