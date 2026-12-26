import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lensSize', label: 'Lens Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bulge', label: 'Bulge (flat to fish eye)', min: 0.3, max: 3, step: 0.1, defaultValue: 1.6 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

/**
 * Draws a flat scene through the glass. Every outline is bent point by point:
 * the middle grows by `bulge + 1`, and what is far from it is squeezed to the rim.
 * The scene and the glass both have a radius of one.
 */
class Glass {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per radius of the glass */
    readonly pixel: number,
    readonly bulge: number,
    readonly dx = 0,
    readonly dy = 0,
    readonly size = 1,
    readonly turn = 0,
  ) {}
  at(x: number, y: number, size: number, draw: (glass: Glass) => void, turn = 0) {
    const [mx, my] = this.move([x, y]);
    draw(new Glass(this.ctx, this.look, this.pixel, this.bulge, mx, my, this.size * size, this.turn + turn));
  }
  private move([x, y]: Dot): Dot {
    const { size, turn } = this;
    const [cos, sin] = [Math.cos(turn) * size, Math.sin(turn) * size];
    return [this.dx + x * cos - y * sin, this.dy + x * sin + y * cos];
  }
  private bend(point: Dot): Dot {
    const [x, y] = this.move(point);
    const grow = (1 + this.bulge) / (1 + this.bulge * Math.hypot(x, y));
    return [x * grow, y * grow];
  }
  fill(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...this.bend(point));
    ctx.fill();
  }
  /** Straight edges, which the glass bends */
  poly(color: string, ...points: Dot[]) {
    const per = this.pixel < 60 ? 5 : 10;
    this.fill(color, points.flatMap((a, i) => Array.from({ length: per }, (_, k) => between(a, points[(i + 1) % points.length], k / per))));
  }
  blob(color: string, ...points: Dot[]) {
    const n = points.length;
    const line = sampleLimb([...points, points[0]], [0], this.pixel < 60 ? 4 : 7);
    void n;
    this.fill(color, line.map(([x, y]): Dot => [x, y]));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    const n = this.pixel * rx * this.size < 4 ? 8 : this.pixel < 60 ? 16 : 30;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    this.fill(color, Array.from({ length: n }, (_, i): Dot => {
      const [px, py] = [Math.cos((i / n) * TAU) * rx, Math.sin((i / n) * TAU) * ry];
      return [x + px * cos - py * sin, y + px * sin + py * cos];
    }));
  }
  /** A line with a width of its own at each point, round at the ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[]) {
    const spots = sampleLimb(points, widths, this.pixel < 60 ? 3 : 7);
    const last = spots.length - 1;
    const [left, right]: [Dot[], Dot[]] = [[], []];
    spots.forEach(([x, y, w], i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (i === 0) for (const k of [0.8, 0.4, 0, -0.4]) left.push(polar(w, heading + Math.PI - k * 1.5 + 0.3, x, y));
      left.push([x + Math.sin(heading) * w, y - Math.cos(heading) * w]);
      right.push([x - Math.sin(heading) * w, y + Math.cos(heading) * w]);
      if (i === last) for (const k of [-0.8, -0.4, 0, 0.4, 0.8]) left.push(polar(w, heading + k * 1.5, x, y));
    });
    this.fill(color, [...left, ...right.reverse()]);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.limb(color, points, [Math.max(width, 0.006 / this.size)]);
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.limb(color, Array.from({ length: 6 }, (_, i) => polar(r, mix(from, to, i / 5), x, y)), [width]);
  }
}

// ── Who rings ─────────

interface Guest {
  skin: string;
  hair: string;
  coat: string;
  second: string;
  trim: string;
  roll: readonly number[];
}

type Mouth = 'smile' | 'sing' | 'laugh' | 'grin' | 'none';
interface Head {
  /** 0 short, 1 long, 2 curls, 3 bun, 4 bald, 5 bob */
  style: number;
  mouth: Mouth;
  nose?: number;
  glasses?: boolean;
  moustache?: boolean;
  beard?: boolean;
  shut?: boolean;
}

/** A face with a radius of one and its nose in the middle */
function drawFace(g: Glass, { skin, hair }: Guest, { style, mouth, nose = 0.32, glasses, moustache, beard, shut }: Head) {
  const { look } = g;
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const shade = lerpColor(skin, look.single ? look.ink : near(look, 14, 0.3), 0.38);
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.55), 0.34);
  if (style === 1) g.blob(hair, [0, -1.3], [1.02, -0.9], [1.2, 0.2], [1.12, 1.3], [0.4, 1.1], [-0.4, 1.1], [-1.12, 1.3], [-1.2, 0.2], [-1.02, -0.9]);
  if (style === 5) g.blob(hair, [0, -1.3], [1.05, -0.9], [1.2, 0], [0.98, 0.8], [0, 0.6], [-0.98, 0.8], [-1.2, 0], [-1.05, -0.9]);
  if (style === 2) for (let i = 0; i < 13; i++) g.disc(hair, ...polar(1, Math.PI * (0.84 + i * 0.11), 0, -0.14), 0.3);
  if (style === 3) g.disc(hair, 0, -1.36, 0.4);
  for (const side of [-1, 1]) {
    g.disc(skin, side * 0.9, 0, 0.17, 0.24);
    g.disc(shade, side * 0.91, 0.01, 0.08, 0.13);
  }
  g.blob(skin, [0, -1.12], [0.7, -0.86], [0.9, -0.1], [0.72, 0.68], [0, 1.02], [-0.72, 0.68], [-0.9, -0.1], [-0.7, -0.86]);
  if (beard) g.blob(hair, [-0.92, -0.05], [-0.7, 0.24], [0, 0.18], [0.7, 0.24], [0.92, -0.05], [0.86, 0.86], [0, 1.4], [-0.86, 0.86]);
  if (style === 0 || style === 3) g.blob(hair, [-0.93, -0.12], [-0.98, -0.9], [0, -1.32], [0.98, -0.9], [0.93, -0.12], [0.74, -0.52], [0.2, -0.72], [-0.5, -0.62]);
  if (style === 1 || style === 5) g.blob(hair, [-0.95, 0.1], [-1, -0.9], [0, -1.32], [1, -0.9], [0.95, 0.1], [0.72, -0.4], [0, -0.58], [-0.72, -0.4]);
  if (style === 2) for (let i = 0; i < 6; i++) g.disc(hair, -0.62 + i * 0.25, -0.84 - Math.sin((i / 5) * Math.PI) * 0.12, 0.24);
  for (const side of [-1, 1]) {
    g.disc(cheek, side * 0.54, 0.26, 0.19, 0.15);
    if (shut) g.arc(feature, 0.035, side * 0.36, -0.2, 0.13, Math.PI + 0.2, TAU - 0.2);
    else g.disc(feature, side * 0.36, -0.24, 0.085, 0.115);
    g.arc(style === 4 ? feature : hair, 0.04, side * 0.37, -0.3, 0.2, Math.PI * 1.25, Math.PI * 1.75);
  }
  if (glasses) {
    for (const side of [-1, 1]) g.arc(feature, 0.03, side * 0.38, -0.23, 0.25, 0, TAU);
    g.line(feature, 0.03, [-0.13, -0.26], [0.13, -0.26]);
  }
  if (mouth === 'sing') {
    g.disc(feature, 0, 0.6, 0.17, 0.23);
    g.disc(cheek, 0, 0.72, 0.1, 0.08);
  } else if (mouth === 'laugh') {
    g.blob(feature, [-0.38, 0.46], [0, 0.52], [0.38, 0.46], [0.2, 0.78], [-0.2, 0.78]);
    g.blob(look.pale, [-0.28, 0.49], [0, 0.53], [0.28, 0.49], [0.2, 0.58], [-0.2, 0.58]);
  } else if (mouth !== 'none') g.arc(feature, 0.035, 0, 0.32, 0.32, 0.5, Math.PI - 0.5);
  // All nose
  g.disc(shade, 0, 0.05, nose * 1.1, nose * 1.02);
  g.disc(lerpColor(skin, cheek, 0.55), 0, 0, nose, nose * 0.96);
  g.disc(light(look, skin, 0.5), -nose * 0.34, -nose * 0.36, nose * 0.24, nose * 0.17, -0.6);
  for (const side of [-1, 1]) g.disc(deep(look, skin, 0.5), side * nose * 0.38, nose * 0.66, nose * 0.16, nose * 0.1);
  if (moustache) for (const side of [-1, 1]) g.blob(hair, [0, nose * 0.9], [side * 0.3, nose * 0.85], [side * 0.66, nose * 0.7], [side * 0.5, nose * 1.5], [side * 0.16, nose * 1.55]);
}

/** Shoulders and a coat below the face of `drawFace` */
function drawCoat(g: Glass, { coat, second, trim, skin }: Guest, scarf = false) {
  g.blob(skin, [-0.36, 0.7], [0.36, 0.7], [0.4, 1.4], [-0.4, 1.4]);
  g.blob(coat, [-0.4, 1.12], [0.4, 1.12], [1.5, 1.6], [1.75, 4], [0, 4.4], [-1.75, 4], [-1.5, 1.6]);
  g.line(g.look.single ? deep(g.look, coat, 0.4) : deep(g.look, coat, 0.3), 0.05, [0, 1.3], [0, 4]);
  for (const y of [1.7, 2.3, 2.9]) g.disc(trim, 0.2, y, 0.11);
  if (scarf) {
    g.limb(second, [[-0.62, 1.06], [0, 1.28], [0.62, 1.06]], [0.24, 0.26, 0.24]);
    g.limb(second, [[0.42, 1.2], [0.6, 2.2]], [0.22, 0.24]);
  }
}

const drawHat = (g: Glass, kind: 'cap' | 'round' | 'top' | 'helmet' | 'flowers' | 'wool', color: string, trim: string) => {
  const { look } = g;
  if (kind === 'cap') {
    g.blob(color, [-0.98, -0.62], [-0.94, -1.36], [0, -1.62], [0.94, -1.36], [0.98, -0.62], [0, -0.8]);
    g.blob(deep(look, color, 0.35), [-0.78, -0.66], [0, -0.9], [0.78, -0.66], [0.5, -0.42], [-0.5, -0.42]);
    g.disc(trim, 0, -1.14, 0.15);
  } else if (kind === 'top' || kind === 'round') {
    if (kind === 'top') g.poly(color, [-0.72, -0.8], [-0.8, -2], [0.8, -2], [0.72, -0.8]);
    else g.blob(color, [-0.8, -0.8], [-0.7, -1.5], [0, -1.74], [0.7, -1.5], [0.8, -0.8]);
    g.poly(trim, [-0.76, -1.12], [0.76, -1.12], [0.76, -0.84], [-0.76, -0.84]);
    g.disc(color, 0, -0.8, 1.34, 0.17);
  } else if (kind === 'helmet') {
    g.blob(color, [-1.04, -0.36], [-1.02, -1.2], [0, -1.6], [1.02, -1.2], [1.04, -0.36], [0, -0.68]);
    g.limb(trim, [[0, -1.56], [0, -0.7]], [0.13, 0.13]);
  } else if (kind === 'flowers') {
    g.disc(color, 0, -0.84, 1.5, 0.24);
    g.blob(color, [-0.84, -0.84], [-0.7, -1.44], [0, -1.6], [0.7, -1.44], [0.84, -0.84]);
    for (const [i, x] of [-0.62, -0.2, 0.24, 0.66].entries()) {
      for (let k = 0; k < 5; k++) g.disc(i % 2 ? trim : look.pale, ...polar(0.13, (k / 5) * TAU, x, -1.02), 0.1);
      g.disc(i % 2 ? look.pale : trim, x, -1.02, 0.07);
    }
  } else {
    g.blob(color, [-1, -0.5], [-0.96, -1.3], [0, -1.7], [0.96, -1.3], [1, -0.5], [0, -0.7]);
    g.limb(trim, [[-1, -0.56], [0, -0.78], [1, -0.56]], [0.16, 0.17, 0.16]);
    g.disc(trim, 0, -1.76, 0.27);
  }
};

type Visit = (g: Glass, a: Guest, b: Guest, c: Guest) => void;

const VISITS: readonly Visit[] = [
  // The postman
  (g, a) => g.at(0, 0, 0.44, (p) => {
    drawCoat(p, a);
    drawFace(p, a, { style: 0, mouth: 'smile', nose: 0.34, moustache: true });
    drawHat(p, 'cap', a.coat, a.trim);
    p.at(0.95, 1.85, 1, (box) => {
      box.poly(near(g.look, 34, 0.55), [-0.8, -0.6], [0.8, -0.6], [0.8, 0.7], [-0.8, 0.7]);
      box.poly(a.second, [-0.14, -0.6], [0.14, -0.6], [0.14, 0.7], [-0.14, 0.7]);
      box.poly(a.second, [-0.8, -0.1], [0.8, -0.1], [0.8, 0.14], [-0.8, 0.14]);
    }, -0.14);
    p.disc(a.skin, 0.24, 2.2, 0.24, 0.3);
  }),
  // The dog who rang himself
  (g, a) => g.at(0, -0.02, 0.46, (p) => {
    const { look } = p;
    const fur = lerpColor(look.hairs[1], look.skins[1], 0.45);
    const pale = lerpColor(fur, look.pale, 0.62);
    const dark = deep(look, fur, 0.45);
    p.blob(fur, [-0.7, 0.8], [0.7, 0.8], [1.3, 2.4], [1.1, 4], [-1.1, 4], [-1.3, 2.4]);
    p.blob(pale, [-0.4, 1.1], [0.4, 1.1], [0.6, 2.4], [0, 3.2], [-0.6, 2.4]);
    p.limb(a.second, [[-0.72, 1.1], [0, 1.36], [0.72, 1.1]], [0.13, 0.13, 0.13]);
    p.disc(a.trim, 0, 1.55, 0.2);
    for (const side of [-1, 1]) p.blob(dark, [side * 0.62, -0.9], [side * 1.2, -0.86], [side * 1.42, 0.1], [side * 1.16, 0.72], [side * 0.86, 0.2]);
    p.blob(fur, [0, -1.1], [0.8, -0.82], [0.96, 0], [0.7, 0.74], [0, 0.98], [-0.7, 0.74], [-0.96, 0], [-0.8, -0.82]);
    p.blob(dark, [0.18, -0.6], [0.56, -0.78], [0.8, -0.3], [0.56, 0], [0.22, -0.16]);
    p.disc(pale, 0, 0.36, 0.62, 0.52);
    for (const side of [-1, 1]) {
      p.disc(look.ink, side * 0.42, -0.36, 0.12, 0.15);
      p.disc(look.pale, side * 0.42 - 0.03, -0.4, 0.04);
    }
    p.blob(near(look, 6, 0.55), [-0.2, 0.62], [0.2, 0.62], [0.24, 1.1], [0, 1.26], [-0.24, 1.1]);
    p.arc(look.ink, 0.035, -0.22, 0.42, 0.22, 0.1, Math.PI * 0.95);
    p.arc(look.ink, 0.035, 0.22, 0.42, 0.22, 0.05, Math.PI * 0.9);
    p.blob(look.ink, [-0.4, -0.12], [0, -0.22], [0.4, -0.12], [0.3, 0.24], [0, 0.38], [-0.3, 0.24]);
    p.disc(lerpColor(look.ink, look.pale, 0.5), -0.14, -0.06, 0.12, 0.06, -0.3);
    p.limb(fur, [[1.2, 2.2], [1.6, 1.2], [1.42, 0.62]], [0.26, 0.24, 0.24]);
    for (const x of [1.24, 1.42, 1.6]) p.disc(pale, x, 0.5, 0.1, 0.12);
  }),
  // The aunt with the cake
  (g, a) => {
    g.at(0, -0.1, 0.4, (p) => {
      drawCoat(p, a);
      drawFace(p, a, { style: 2, mouth: 'laugh', nose: 0.33, glasses: true });
      drawHat(p, 'flowers', a.second, a.trim);
    });
    g.at(0, 0.56, 0.34, (p) => {
      const { look } = p;
      const icing = distinct(a.coat, [look.pale, near(look, 350, 0.78)], 70);
      const sponge = near(look, 36, 0.6);
      p.disc(look.pale, 0, 0.86, 1.5, 0.24);
      p.poly(sponge, [-1.1, -0.1], [1.1, -0.1], [1.1, 0.8], [-1.1, 0.8]);
      p.poly(a.second, [-1.1, 0.26], [1.1, 0.26], [1.1, 0.42], [-1.1, 0.42]);
      p.disc(icing, 0, -0.1, 1.12, 0.26);
      for (let i = 0; i < 7; i++) p.limb(icing, [[-0.99 + i * 0.33, 0], [-0.99 + i * 0.33, 0.12 + (i % 3) * 0.12]], [0.17, 0.13]);
      for (let i = 0; i < 5; i++) {
        p.line(i % 2 ? a.trim : a.second, 0.05, [-0.7 + i * 0.35, -0.12], [-0.7 + i * 0.35, -0.5]);
        p.disc(near(look, 44, 0.75), -0.7 + i * 0.35, -0.62, 0.07, 0.12);
      }
      for (const side of [-1, 1]) p.disc(a.skin, side * 1.3, 0.76, 0.27, 0.24);
    });
  },
  // A pizza as big as a car
  (g, a) => {
    const { look } = g;
    g.at(0.16, -0.62, 0.2, (p) => {
      drawCoat(p, a);
      drawFace(p, a, { style: 0, mouth: 'laugh' });
      drawHat(p, 'helmet', a.coat, a.trim);
    });
    g.at(0, 0.12, 0.6, (p) => {
      const crust = near(look, 32, 0.5);
      const cheese = near(look, 46, 0.72);
      p.poly(lerpColor(near(look, 34, 0.7), look.pale, 0.5), [-1.16, -0.86], [1.16, -0.86], [1.24, 0.96], [-1.24, 0.96]);
      p.disc(crust, 0, 0, 0.94, 0.8);
      p.disc(cheese, 0, 0, 0.8, 0.67);
      const red = near(look, 6, 0.42);
      for (const [x, y] of [[-0.04, 0.02], [0.44, -0.2], [-0.42, -0.28], [0.1, -0.44], [0.3, 0.34], [-0.36, 0.3], [-0.6, 0.02]] as const) {
        p.disc(deep(look, red, 0.3), x, y + 0.015, 0.15, 0.135);
        p.disc(red, x, y, 0.135, 0.12);
      }
      const leaf = near(look, 130, 0.4);
      for (const [x, y, turn] of [[0.2, -0.12, 0.6], [-0.22, -0.1, -0.7], [0.05, 0.4, 0.2], [0.58, 0.12, 1.2], [-0.2, 0.5, 0.9]] as const) p.disc(leaf, x, y, 0.1, 0.045, turn);
      for (let i = 0; i < 4; i++) p.line(deep(look, cheese, 0.24), 0.008, polar(0.78, i * 0.785 + 0.2), polar(-0.78, i * 0.785 + 0.2));
      for (const side of [-1, 1]) p.disc(a.skin, side * 1.16, 0.3, 0.13, 0.19);
    });
  },
  // The singing club
  (g, a, b, c) => {
    const people: readonly (readonly [Guest, number, number, number, Head])[] = [
      [b, -0.62, -0.26, 0.2, { style: 1, mouth: 'sing', shut: true }],
      [c, 0.62, -0.28, 0.2, { style: 4, mouth: 'sing', glasses: true }],
      [a, 0.28, -0.42, 0.21, { style: 2, mouth: 'sing' }],
      [c, -0.24, -0.44, 0.21, { style: 0, mouth: 'sing', beard: true, shut: true }],
      [a, -0.42, 0.12, 0.24, { style: 5, mouth: 'sing' }],
      [b, 0.42, 0.12, 0.24, { style: 3, mouth: 'sing', shut: true }],
      [c, 0, 0.02, 0.28, { style: 2, mouth: 'sing', nose: 0.3 }],
    ];
    for (const [i, [guest, x, y, size, head]] of people.entries()) g.at(x, y, size, (p) => {
      drawCoat(p, guest, i % 2 === 0);
      drawFace(p, guest, head);
    });
    for (const [x, guest] of [[-0.44, a], [0, c], [0.44, b]] as const) g.at(x, 0.66, 0.17, (p) => {
      for (const side of [-1, 1]) p.poly(side < 0 ? guest.trim : guest.second, [0, 0], [side * 1.05, -0.3], [side * 1.05, 0.9], [0, 1.2]);
    });
  },
  // A second eye
  (g, a) => g.at(0, 0, 1, (p) => {
    const { look } = p;
    p.disc(a.skin, 0, 0, 3);
    p.arc(deep(look, a.skin, 0.2), 0.02, 0, 0.12, 0.66, Math.PI * 1.15, Math.PI * 1.85);
    p.blob(look.pale, [-0.6, 0.04], [-0.3, -0.24], [0, -0.32], [0.34, -0.24], [0.6, 0.06], [0.3, 0.26], [0, 0.31], [-0.32, 0.24]);
    const iris = distinct(look.pale, [a.second, a.trim, look.ink], 130);
    p.disc(deep(look, iris, 0.4), 0, 0, 0.27);
    p.disc(iris, 0, 0, 0.245);
    for (let i = 0; i < 18; i++) p.line(light(look, iris, 0.4), 0.005, polar(0.14, (i / 18) * TAU), polar(0.22, (i / 18) * TAU));
    p.disc(look.ink, 0, 0, 0.12);
    p.disc(look.pale, -0.07, -0.09, 0.045);
    p.limb(deep(look, a.skin, 0.55), [[-0.62, 0.05], [-0.3, -0.25], [0, -0.335], [0.34, -0.25], [0.62, 0.07]], [0.012, 0.026, 0.03, 0.026, 0.012]);
    for (let i = 0; i < 9; i++) {
      const x = -0.48 + i * 0.12;
      const y = -0.33 + x * x * 0.8;
      p.line(look.ink, 0.011, [x, y], [x * 1.22, y - 0.15]);
    }
    p.limb(a.hair, [[-0.7, -0.6], [-0.1, -0.78], [0.74, -0.56]], [0.05, 0.08, 0.03]);
  }),
  // A child with a ball and no front teeth
  (g, a) => g.at(0, 0.16, 0.4, (p) => {
    drawCoat(p, a);
    drawFace(p, a, { style: 5, mouth: 'laugh', nose: 0.26 });
    drawHat(p, 'wool', a.second, a.trim);
    p.at(-1.32, 0.74, 0.62, (ball) => {
      ball.disc(a.trim, 0, 0, 1);
      ball.disc(p.look.pale, 0, 0, 0.44);
      for (let i = 0; i < 5; i++) ball.disc(a.second, ...polar(0.78, (i / 5) * TAU), 0.18);
    });
    p.disc(a.skin, -0.86, 1.2, 0.24);
    p.limb(a.coat, [[1.3, 1.9], [1.62, 0.8], [1.5, -0.2]], [0.32, 0.28, 0.24]);
    p.disc(a.skin, 1.48, -0.44, 0.28);
    for (let i = 0; i < 4; i++) p.line(a.skin, 0.08, [1.32 + i * 0.12, -0.5], [1.2 + i * 0.2, -0.9 + Math.abs(i - 1.5) * 0.06]);
  }),
  // A goose, neck first
  (g, a) => g.at(0, 0.02, 0.42, (p) => {
    const { look } = p;
    const white = distinct(a.coat, [look.pale, light(look, a.second, 0.7)], 60);
    const beak = near(look, 32, 0.68);
    p.blob(white, [-0.5, 0.6], [0.5, 0.6], [1.7, 2.2], [1.6, 4], [-1.6, 4], [-1.7, 2.2]);
    p.limb(white, [[0, 2.4], [0, 0]], [0.66, 0.5]);
    p.limb(a.second, [[-0.5, 1.2], [0, 1.36], [0.5, 1.2]], [0.16, 0.16, 0.16]);
    for (const side of [-1, 1]) p.poly(a.second, [0, 1.36], [side * 0.62, 1.04], [side * 0.62, 1.72]);
    p.blob(white, [0, -1], [0.64, -0.72], [0.74, 0], [0.5, 0.66], [-0.5, 0.66], [-0.74, 0], [-0.64, -0.72]);
    for (const side of [-1, 1]) {
      p.disc(look.ink, side * 0.48, -0.4, 0.1, 0.13);
      p.arc(deep(look, white, 0.4), 0.03, side * 0.48, -0.44, 0.2, Math.PI * 1.2, Math.PI * 1.8);
    }
    p.blob(deep(look, beak, 0.2), [-0.4, 0.2], [0, 0.1], [0.4, 0.2], [0.3, 0.62], [0, 0.74], [-0.3, 0.62]);
    p.blob(beak, [-0.44, 0.06], [-0.2, -0.36], [0.2, -0.36], [0.44, 0.06], [0.3, 0.42], [0, 0.52], [-0.3, 0.42]);
    for (const side of [-1, 1]) p.disc(deep(look, beak, 0.55), side * 0.12, -0.08, 0.05, 0.09, side * 0.3);
    p.poly(look.pale, [-0.9, 0.44], [0.02, 0.38], [0.06, 0.96], [-0.86, 1.02]);
    p.line(a.trim, 0.03, [-0.9, 0.44], [-0.42, 0.76], [0.02, 0.38]);
  }),
  // Someone behind the flowers
  (g, a, b) => {
    g.at(0, -0.24, 0.34, (p) => {
      drawCoat(p, a, true);
      drawFace(p, a, { style: 0, mouth: 'none' });
      drawHat(p, 'round', a.second, a.trim);
    });
    g.at(0, 0.18, 0.46, (p) => {
      const { look } = p;
      const green = near(look, 135, 0.4);
      p.poly(lerpColor(look.pale, b.coat, 0.18), [-0.7, 0.5], [0.7, 0.5], [0.16, 1.9], [-0.16, 1.9]);
      for (let i = 0; i < 11; i++) p.disc(green, ...polar(0.92, i * 0.62 + 2.6), 0.32, 0.12, i * 0.62 + 2.6);
      const petals = [a.trim, b.second, near(look, 46, 0.7), b.coat, look.pale, a.second, b.trim];
      for (const [i, [x, y, r]] of ([[-0.62, -0.18, 0.3], [0.62, -0.16, 0.3], [-0.38, 0.4, 0.28], [0.42, 0.42, 0.28], [-0.24, -0.5, 0.28], [0.3, -0.5, 0.26], [0, 0, 0.36]] as const).entries()) {
        for (let k = 0; k < 7; k++) p.disc(petals[i], ...polar(r * 0.62, (k / 7) * TAU + i, x, y), r * 0.36);
        p.disc(distinct(petals[i], [near(look, 46, 0.7), look.ink, look.pale], 90), x, y, r * 0.32);
      }
      p.disc(a.skin, 0.02, 1.36, 0.26, 0.2);
    });
  },
  // Grandfather lifts his hat
  (g, a) => g.at(0, 0, 0.46, (p) => {
    drawCoat(p, a, true);
    drawFace(p, { ...a, hair: lerpColor(p.look.pale, p.look.ink, 0.16) }, { style: 4, mouth: 'smile', nose: 0.36, glasses: true, moustache: true });
    for (const side of [-1, 1]) p.disc(lerpColor(p.look.pale, p.look.ink, 0.16), side * 0.9, -0.28, 0.14, 0.2);
    p.limb(a.coat, [[1.3, 2], [1.66, 0.4], [1.16, -1]], [0.34, 0.28, 0.24]);
    p.at(0.32, -0.62, 0.8, (hat) => drawHat(hat, 'round', a.second, a.trim), 0.34);
    p.disc(a.skin, 1.1, -1.12, 0.24);
  }),
  // Twins, cheek to cheek
  (g, a, b) => {
    const pair = { ...a, coat: b.coat, second: a.trim };
    for (const side of [-1, 1]) g.at(side * 0.3, 0.02, 0.36, (p) => {
      drawCoat(p, side < 0 ? a : pair);
      drawFace(p, a, { style: 3, mouth: side < 0 ? 'laugh' : 'smile', nose: 0.3, shut: side > 0 });
      p.poly(side < 0 ? a.trim : b.trim, [0, -1.12], [-0.5, -1.4], [-0.5, -0.84]);
      p.poly(side < 0 ? a.trim : b.trim, [0, -1.12], [0.5, -1.4], [0.5, -0.84]);
    }, side * 0.12);
  },
  // The neighbour in curlers with an empty cup
  (g, a) => {
    g.at(0, -0.08, 0.42, (p) => {
      drawCoat(p, a);
      drawFace(p, a, { style: 0, mouth: 'smile', nose: 0.36 });
      for (let i = 0; i < 7; i++) {
        const [x, y] = polar(1.06, Math.PI * (1.1 + i * 0.133), 0, -0.12);
        p.disc(i % 2 ? a.trim : a.second, x, y, 0.24, 0.16, Math.PI * (1.1 + i * 0.133) + 1.57);
        p.line(p.look.ink, 0.015, polar(0.18, Math.PI * (1.1 + i * 0.133) + 1.57, x, y), polar(-0.18, Math.PI * (1.1 + i * 0.133) + 1.57, x, y));
      }
    });
    g.at(0.3, 0.52, 0.24, (p) => {
      p.arc(a.trim, 0.09, 0.86, 0.1, 0.34, -1.5, 1.5);
      p.blob(a.trim, [-0.8, -0.5], [0.8, -0.5], [0.72, 0.5], [0.3, 0.8], [-0.3, 0.8], [-0.72, 0.5]);
      p.disc(deep(p.look, a.trim, 0.4), 0, -0.5, 0.8, 0.22);
      p.disc(p.look.pale, 0, 0.12, 0.2);
      p.disc(a.skin, -0.78, 0.34, 0.34, 0.42);
    });
  },
  // A snowman, carrot first
  (g, a) => g.at(0, 0, 0.46, (p) => {
    const { look } = p;
    const snow = look.single ? look.pale : lerpColor(look.pale, near(look, 210, 0.7), 0.12);
    const shade = lerpColor(snow, look.single ? look.ink : near(look, 215, 0.5), 0.26);
    p.disc(shade, 0.06, 2.4, 1.62, 1.6);
    p.disc(snow, 0, 2.34, 1.58, 1.56);
    p.disc(shade, 0.05, 0.04, 1.03);
    p.disc(snow, 0, 0, 1);
    p.limb(a.second, [[-0.8, 0.82], [0, 1.08], [0.8, 0.82]], [0.2, 0.22, 0.2]);
    p.limb(a.second, [[0.5, 0.98], [0.62, 1.9]], [0.18, 0.2]);
    for (const side of [-1, 1]) p.disc(look.ink, side * 0.36, -0.36, 0.11, 0.13);
    for (let i = 0; i < 6; i++) p.disc(look.ink, ...polar(0.62, 0.5 + i * 0.43), 0.055);
    for (const y of [1.6, 2.1]) p.disc(look.ink, 0, y, 0.1);
    drawHat(p, 'top', distinct(snow, [a.coat, look.ink], 120), a.trim);
    const carrot = near(look, 26, 0.64);
    p.disc(deep(look, carrot, 0.25), 0.03, 0.05, 0.34, 0.31);
    p.disc(carrot, 0, 0, 0.32, 0.29);
    p.disc(light(look, carrot, 0.3), -0.06, -0.06, 0.18, 0.15);
    p.disc(light(look, carrot, 0.6), -0.09, -0.09, 0.07, 0.06);
  }),
  // An elephant, trunk to the bell
  (g, a) => g.at(0, -0.06, 0.5, (p) => {
    const { look } = p;
    const hide = lerpColor(near(look, 215, 0.48), look.pale, 0.18);
    const dark = deep(look, hide, 0.24);
    p.blob(hide, [-1, 0.6], [1, 0.6], [1.9, 2.4], [1.4, 4], [-1.4, 4], [-1.9, 2.4]);
    for (const side of [-1, 1]) {
      p.blob(dark, [side * 0.6, -0.7], [side * 1.4, -1.2], [side * 2.05, -0.4], [side * 1.7, 0.7], [side * 0.8, 0.6]);
      p.blob(lerpColor(hide, near(look, 0, 0.7), 0.4), [side * 0.8, -0.5], [side * 1.36, -0.86], [side * 1.74, -0.3], [side * 1.44, 0.42], [side * 0.86, 0.36]);
    }
    p.blob(hide, [0, -1.1], [0.8, -0.8], [0.9, 0], [0.56, 0.74], [-0.56, 0.74], [-0.9, 0], [-0.8, -0.8]);
    for (const side of [-1, 1]) {
      p.disc(look.ink, side * 0.52, -0.3, 0.09, 0.12);
      p.arc(dark, 0.035, side * 0.52, -0.34, 0.22, Math.PI * 1.15, Math.PI * 1.85);
      p.blob(look.pale, [side * 0.34, 0.5], [side * 0.56, 0.46], [side * 0.72, 1.1], [side * 0.5, 0.9]);
    }
    p.limb(deep(look, hide, 0.42), [[0, -0.5], [-0.12, 0.5], [0.12, 1.2], [0.66, 1.16], [0.7, 0.52], [0.12, 0.16]], [0.3, 0.29, 0.26, 0.24, 0.24, 0.33]);
    p.limb(hide, [[0, -0.5], [-0.12, 0.5], [0.12, 1.2], [0.66, 1.16], [0.7, 0.52], [0.12, 0.14]], [0.27, 0.26, 0.23, 0.21, 0.21, 0.3]);
    for (const [x, y, turn] of [[-0.11, 0.44, 0.05], [-0.06, 0.82, -0.35], [0.38, 1.27, -1.57], [0.77, 0.86, 0]] as const) p.line(dark, 0.02, polar(0.17, turn, x, y), polar(-0.17, turn, x, y));
    p.disc(lerpColor(hide, near(look, 0, 0.7), 0.4), 0.1, 0.12, 0.25, 0.24);
    for (const side of [-1, 1]) p.disc(deep(look, hide, 0.6), 0.1 + side * 0.1, 0.12, 0.06, 0.09);
    drawHat(p, 'round', a.second, a.trim);
  }),
  // The movers with a sofa that does not fit
  (g, a, b) => {
    const { look } = g;
    for (const [side, guest] of [[-1, a], [1, b]] as const) g.at(side * 0.56, -0.32, 0.25, (p) => {
      drawCoat(p, guest);
      drawFace(p, guest, { style: side < 0 ? 0 : 1, mouth: side < 0 ? 'none' : 'smile', nose: 0.28, beard: side < 0 });
      drawHat(p, 'cap', guest.second, guest.trim);
    });
    g.at(0, 0.22, 0.6, (p) => {
      const cloth = distinct(a.coat, [near(look, 350, 0.45), b.trim, a.trim], 90);
      const shade = deep(look, cloth, 0.25);
      p.blob(shade, [-0.86, -0.4], [-0.5, -0.62], [0.5, -0.62], [0.86, -0.4], [0.9, 0.3], [-0.9, 0.3]);
      for (const side of [-1, 1]) {
        p.blob(light(look, cloth, 0.12), [0.02 * side, -0.02], [side * 0.64, -0.04], [side * 0.7, 0.2], [side * 0.04, 0.24]);
        p.disc(deep(look, cloth, 0.5), side * 0.3, -0.3, 0.035);
        p.blob(cloth, [side * 0.7, -0.26], [side * 0.98, -0.3], [side * 1.06, 0.3], [side * 0.98, 0.52], [side * 0.7, 0.46]);
        p.line(look.ink, 0.04, [side * 0.8, 0.5], [side * 0.84, 0.7]);
        p.disc((side < 0 ? a : b).skin, side * 0.96, 0.44, 0.13, 0.11);
      }
      p.blob(cloth, [-0.72, 0.22], [0.72, 0.22], [0.72, 0.48], [-0.72, 0.48]);
    }, -0.1);
  },
];

/** The corridor on the other side: a flat picture whose straight lines bend in the glass */
function drawHallway(g: Glass, wall: string, floor: string, door: string, trim: string, roll: readonly number[], empty: boolean) {
  const { look } = g;
  const back = 0.3;
  const far = 2.4;
  const [top, low] = [-0.34, 0.3];
  const deepWall = lerpColor(wall, look.ink, 0.12);
  g.disc(wall, 0, 0, far * 1.4);
  // Ceiling and floor, in tiles that grow towards us
  const ceiling = lerpColor(wall, look.pale, 0.55);
  g.poly(ceiling, [-back, top], [back, top], [far, top - (far - back)], [-far, top - (far - back)]);
  g.poly(floor, [-back, low], [back, low], [far, low + (far - back)], [-far, low + (far - back)]);
  const other = lerpColor(floor, contrastRatio(floor, look.ink) > 5 ? look.ink : look.pale, 0.34);
  const steps = Array.from({ length: 8 }, (_, i) => back * 1.36 ** i);
  for (let i = 0; i < 7; i++) for (let k = 0; k < 6; k++) {
    if ((i + k) % 2) continue;
    const [a, b] = [steps[i], steps[i + 1]];
    const at = (reach: number, share: number): Dot => [(share * 2 - 1) * reach, low + reach - back];
    g.poly(other, at(a, k / 6), at(a, (k + 1) / 6), at(b, (k + 1) / 6), at(b, k / 6));
  }
  for (const side of [-1, 1]) {
    // Doors along the walls, and a rail that runs into the depth
    const at = (reach: number, y: number): Dot => [side * reach, y < 0 ? top * (reach / back) * -y : low + (reach - back) * y];
    void at;
    const line = (color: string, height: number, width: number) => g.poly(color, [side * back, mix(top, low, height)], [side * back, mix(top, low, height + width)], [side * far, mix(top - far + back, low + far - back, height + width)], [side * far, mix(top - far + back, low + far - back, height)]);
    line(deepWall, 0.6, 0.4);
    line(trim, 0.58, 0.035);
    line(lerpColor(wall, look.ink, 0.4), 0.965, 0.035);
    for (const [from, to] of [[0.4, 0.56], [0.78, 1.14]] as const) {
      const high = (reach: number, share: number): Dot => [side * reach, mix(top - reach + back, low + reach - back, share)];
      g.poly(lerpColor(door, look.ink, 0.35), high(from * 0.96, 0.2), high(to * 1.03, 0.2), high(to * 1.03, 0.98), high(from * 0.96, 0.98));
      g.poly(door, high(from, 0.23), high(to, 0.23), high(to, 0.98), high(from, 0.98));
      g.disc(trim, ...high(mix(from, to, 0.16), 0.62), 0.022);
    }
  }
  // Lamps under the ceiling
  for (const reach of [0.44, 0.9]) g.disc(near(look, 48, 0.86), 0, top - reach + back + 0.02, reach * 0.24, reach * 0.09);
  // The end of the corridor: a window, or a plant that somebody waters
  g.poly(lerpColor(wall, look.pale, 0.3), [-back, top], [back, top], [back, low], [-back, low]);
  g.poly(trim, [-0.13, -0.24], [0.13, -0.24], [0.13, 0.06], [-0.13, 0.06]);
  g.poly(lerpColor(look.pale, look.single ? look.pale : near(look, 205, 0.7), 0.4), [-0.11, -0.22], [0.11, -0.22], [0.11, 0.04], [-0.11, 0.04]);
  g.line(trim, 0.008, [0, -0.22], [0, 0.04]);
  if (!empty) return;
  // Nobody there. Only a mat, a plant, and a tail around the corner
  g.disc(near(look, 135, 0.36), 0, 0.14, 0.07, 0.03, 0.9);
  for (let i = 0; i < 7; i++) g.disc(near(look, 135, 0.4), ...polar(0.075, Math.PI * (1.08 + i * 0.14), 0, 0.17), 0.06, 0.022, Math.PI * (1.08 + i * 0.14));
  g.poly(trim, [-0.065, 0.17], [0.065, 0.17], [0.048, 0.3], [-0.048, 0.3]);
  g.poly(door, [-0.34, 0.62], [0.34, 0.62], [0.44, 0.84], [-0.44, 0.84]);
  if (roll[3] < 0.6) g.limb(look.ink, [[0.4, 0.3], [0.3, 0.26], [0.27, 0.16], [0.32, 0.1]], [0.02, 0.024, 0.022, 0.012]);
  else for (const side of [-1, 1]) g.disc(look.ink, side * 0.07 - 0.1, 0.5, 0.035, 0.06);
}

// ── The doors ─────────

/** The surface of one door, inside the box (-w, -h) to (w, h) */
function drawDoor(pen: Pen, kind: number, color: string, trim: string, w: number, h: number, own: Rand) {
  const { look, ctx } = pen;
  const dark = deep(look, color, 0.36);
  const pale = light(look, color, 0.2);
  const grain = rolls(own, 24);
  pen.flat(color, -w, -h, w * 2, h * 2);
  const nails = (points: readonly Dot[], fill = dark) => points.forEach(([x, y]) => pen.disc(fill, x, y, 0.014));
  const raised = (x: number, y: number, wide: number, high: number) => {
    pen.flat(dark, x, y, wide, high, 0.012);
    pen.flat(pale, x + 0.014, y + 0.016, wide - 0.014, high - 0.016, 0.01);
    pen.flat(color, x + 0.028, y + 0.03, wide - 0.056, high - 0.06, 0.008);
  };
  if (kind === 0 || kind === 1 || kind === 5) {
    // Boards, with a brace or with iron bands
    const count = kind === 1 ? 5 : 7;
    for (let i = 0; i < count; i++) {
      const x = -w + (i * 2 * w) / count;
      if (i % 2) pen.flat(lerpColor(color, look.ink, 0.07), x, -h, (2 * w) / count, h * 2);
      pen.flat(dark, x - 0.006, -h, 0.012, h * 2);
      for (let k = 0; k < 2; k++) {
        const [gx, gy] = [x + (0.03 + grain[i * 2 + k] * 0.8 * (w * 2 / count - 0.06)), (grain[wrap(i * 3 + k, 24)] - 0.5) * h * 1.5];
        pen.curve(lerpColor(color, look.ink, 0.2), 0.006, [[gx, gy - 0.14], [gx + 0.01, gy], [gx - 0.004, gy + 0.14]]);
      }
    }
    if (kind === 0) for (const y of [-h + 0.07, h - 0.17]) {
      pen.flat(dark, -w, y + 0.012, w * 2, 0.1);
      pen.flat(pale, -w, y, w * 2, 0.1);
      nails(Array.from({ length: 4 }, (_, i): Dot => [-w + 0.12 + (i * (2 * w - 0.24)) / 3, y + 0.05]));
    }
    if (kind === 5) for (const y of [-h + 0.06, h - 0.16]) {
      const iron = distinct(color, [look.ink, look.pale], 80);
      pen.poly(iron, [[-w, y], [w * 0.7, y + 0.01], [w * 0.84, y + 0.05], [w * 0.7, y + 0.09], [-w, y + 0.1]], 0);
      nails(Array.from({ length: 4 }, (_, i): Dot => [-w + 0.1 + i * 0.27, y + 0.05]), light(look, iron, 0.4));
    }
  } else if (kind === 2) {
    // Raised panels
    for (const side of [-1, 1]) for (const y of [-h + 0.05, h - 0.27]) raised(side < 0 ? -w + 0.05 : 0.025, y, w - 0.075, 0.22);
    raised(-w + 0.05, -h + 0.31, w * 2 - 0.1, h * 2 - 0.62);
  } else if (kind === 3) {
    // Boards set in arrows
    const step = 0.15;
    for (let i = -8; i < 12; i++) {
      const y = i * step;
      if (i % 2 === 0) pen.facet(lerpColor(color, trim, 0.2), [-w, y - w * 0.6], [0, y], [w, y - w * 0.6], [w, y - w * 0.6 + step], [0, y + step], [-w, y - w * 0.6 + step]);
      pen.line(dark, 0.008, [-w, y - w * 0.6], [0, y], [w, y - w * 0.6]);
    }
  } else if (kind === 4) {
    // Padded, with buttons
    const step = 0.2;
    for (let i = -8; i <= 8; i++) for (const side of [-1, 1]) pen.line(dark, 0.01, [-w, i * step - side * w], [w, i * step + side * w]);
    for (let i = -6; i <= 6; i++) for (let k = -6; k <= 6; k++) if (wrap(i + k, 2) === 0) {
      pen.disc(dark, i * step, k * step + 0.006, 0.024);
      pen.disc(trim, i * step, k * step, 0.018);
    }
  } else if (kind === 6) {
    // Slats
    for (let y = -h; y < h; y += 0.1) {
      pen.flat(dark, -w + 0.07, y, w * 2 - 0.14, 0.03);
      pen.flat(pale, -w + 0.07, y + 0.03, w * 2 - 0.14, 0.02);
    }
    for (const x of [-w, w - 0.08]) pen.flat(color, x, -h, 0.08, h * 2);
    for (const x of [-w + 0.08, w - 0.09]) pen.flat(dark, x, -h, 0.01, h * 2);
  } else if (kind === 7) {
    // Painted by hand: a frame of leaves
    pen.stroke(trim, 0.014, (c) => c.roundRect(-w + 0.07, -h + 0.07, w * 2 - 0.14, h * 2 - 0.14, 0.1));
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (let i = 0; i < 6; i++) {
      const [x, y] = [sx * (w - 0.1 - (i % 3) * 0.12), sy * (h - 0.1 - (i > 2 ? 0.12 * (i - 2) : 0))];
      if (i > 2) pen.disc(trim, sx * (w - 0.1), y, 0.02, 0.045, sx * sy * 0.5);
      else pen.disc(trim, x, y, 0.045, 0.02, sx * sy * 0.5);
    }
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (let k = 0; k < 5; k++) pen.disc(pale, ...polar(0.035, (k / 5) * TAU, sx * (w - 0.12), sy * (h - 0.12)), 0.026);
  } else {
    // Broad painted stripes, a little worn
    for (let i = 0; i < 5; i++) if (i % 2) pen.flat(trim, -w, -h + (i * h * 2) / 5, w * 2, (h * 2) / 5);
    for (let i = 0; i < 9; i++) pen.disc(dark, -w + grain[i] * w * 2, -h + grain[i + 9] * h * 2, 0.012 + grain[i] * 0.02, 0.008, grain[i] * 3);
  }
  ctx.globalAlpha = 1;
}

/** Chains, bolts, keys: what else is screwed to the door, in a box of about 0.3 */
type Fitting = (pen: Pen, metal: string, trim: string) => void;
const FITTINGS: readonly Fitting[] = [
  // Keyhole, with a ray of light
  (pen, metal) => {
    pen.box(metal, -0.055, -0.1, 0.11, 0.2, 0.055, 0.008);
    pen.disc(pen.look.ink, 0, -0.03, 0.024);
    pen.facet(pen.look.ink, [-0.012, -0.03], [0.012, -0.03], [0.02, 0.05], [-0.02, 0.05]);
  },
  // Bolt
  (pen, metal) => {
    for (const x of [-0.12, 0.06]) pen.box(deep(pen.look, metal, 0.2), x, -0.045, 0.06, 0.09, 0.01, 0.008);
    pen.box(metal, -0.17, -0.02, 0.32, 0.04, 0.02, 0.008);
    pen.ball(metal, -0.01, 0.03, 0.022, 0.03, 0, 0.008);
  },
  // Chain
  (pen, metal) => {
    pen.box(metal, 0.05, -0.05, 0.12, 0.07, 0.012, 0.008);
    pen.box(metal, -0.17, -0.06, 0.05, 0.09, 0.012, 0.008);
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      pen.stroke(metal, 0.013, (c) => c.ellipse(mix(-0.13, 0.1, t), 0.0 + Math.sin(t * Math.PI) * 0.12, i % 2 ? 0.012 : 0.026, 0.015, Math.cos(t * Math.PI) * 0.9, 0, TAU));
    }
  },
  // Knob
  (pen, metal) => {
    pen.ball(deep(pen.look, metal, 0.2), 0, 0, 0.09, 0.09, 0, 0.008);
    pen.ball(metal, 0, 0, 0.062, 0.062, 0, 0.008);
    pen.disc(light(pen.look, metal, 0.7), -0.02, -0.024, 0.016, 0.011, -0.6);
  },
  // Key on a ribbon
  (pen, metal, trim) => {
    pen.disc(pen.look.ink, 0, -0.12, 0.012);
    pen.curve(trim, 0.012, [[0, -0.12], [-0.02, -0.06], [0, -0.03], [0.02, -0.06], [0, -0.12]]);
    pen.stroke(metal, 0.018, (c) => c.arc(0, -0.004, 0.03, 0, TAU));
    pen.line(metal, 0.018, [0, 0.03], [0, 0.13]);
    pen.line(metal, 0.016, [0, 0.12], [0.034, 0.12]);
    pen.line(metal, 0.016, [0, 0.09], [0.026, 0.09]);
  },
  // Handle
  (pen, metal) => {
    pen.box(deep(pen.look, metal, 0.2), 0.05, -0.1, 0.07, 0.2, 0.02, 0.008);
    pen.limb(metal, [[0.085, -0.04], [0, -0.044], [-0.14, -0.034]], [0.022, 0.02, 0.016], 0.008);
  },
];

// scheme-mode: semantic
export const peepholeDoorLenses: PatternGenerator = {
  name: 'peephole-door-lenses',
  displayName: 'Peephole Door Lenses',
  description:
    'What you see through the small lens in the door: a round bent world where a visitor is all nose, a pizza is as big as a car, a club sings, a dog has rung by himself, an aunt brings cake, an empty hallway bends, and once a second eye looks back.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lensSize = getParam(options, paramDefs, 'lensSize');
    const bulge = getParam(options, paramDefs, 'bulge');
    const visitors = getParam(options, paramDefs, 'visitors');
    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.6, 82);

    const [slideX, slideY, hueFirst, visitFirst, doorFirst, strideRoll] = rolls(forkRand(rand), 6);
    const stride = pick([4, 7, 2, 11], strideRoll);
    const doorAt = forkPlaces(rand);
    const grainAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.06, 1.1];
    const [offX, offY] = [slideX * across, slideY * 0.4 - 0.2];
    ctx.fillStyle = lerpColor(ink, bg, look.night ? 0.3 : 0.06);
    ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);
    const hue = (i: number) => brights[wrap(i + Math.floor(hueFirst * brights.length), brights.length)];

    for (let col = Math.floor((-halfX - offX) / across) - 1; col * across + offX < halfX + across; col++) {
      // Neighbours hang their doors at other heights
      const shift = offY + (wrap(col, 2) ? 0.5 : 0) + (doorAt(col, 0, 9)() - 0.5) * 0.24;
      for (let row = Math.floor((-halfY - shift) / down) - 1; row * down + shift < halfY + down; row++) {
        const own = doorAt(row, col, 1);
        const roll = rolls(own, 24);
        const [x, y] = [offX + col * across, shift + row * down];
        if (Math.abs(x) > halfX + 0.56 || Math.abs(y) > halfY + 0.58) continue;
        const serial = col * 2 + row * 3;
        const kind = wrap(col * 4 + row * 2 + Math.floor(doorFirst * 9), 9);
        const paint = single ? lerpColor(ink, pale, [0.34, 0.2, 0.46][wrap(serial, 3)]) : roll[0] < 0.2 ? lerpColor(look.hairs[1], look.skins[2], 0.35) : deep(look, hue(serial), 0.06 + roll[1] * 0.2);
        const trim = distinct(paint, [hue(serial + 1 + Math.floor(roll[2] * 3)), hue(serial + 2), pale], 90);
        const metal = distinct(paint, [roll[3] < 0.6 ? near(look, 46, 0.66) : lerpColor(pale, ink, 0.22), pale, ink], 80);
        const pen = new Pen(ctx, look, unit, 0.01);
        const [w, h] = [across / 2 - 0.02, down / 2 - 0.02];
        pen.at(x, y, 1, (door) => {
          ctx.save();
          ctx.beginPath();
          ctx.rect(-w, -h, w * 2, h * 2);
          ctx.clip();
          drawDoor(door, kind, paint, lerpColor(paint, trim, 0.72), w, h, grainAt(row, col));
          const r = (roll[4] < 0.62 ? 0.41 : 0.33) * lensSize;
          const [lx, ly] = [(roll[5] - 0.5) * 0.06, (0.5 - r) * (roll[6] < 0.5 ? -0.42 : 0.42)];
          // Two fittings, where the lens leaves them room
          const low = ly <= 0 ? 1 : -1;
          const first = Math.floor(roll[7] * FITTINGS.length);
          const grow = r > 0.38 ? 0.8 : 1.12;
          for (const [i, side] of [1, -1].entries()) {
            const fitting = FITTINGS[wrap(first + i * (1 + Math.floor(roll[8] * 4)), FITTINGS.length)];
            door.at(side * (w - 0.195 * grow), low * (h - 0.15 * grow), grow, (p) => fitting(p, metal, trim), 0, false, 0.01);
          }

          door.at(lx, ly, r, (p) => {
            // A ring of metal, with two notches for the screwdriver
            ctx.globalAlpha = 0.3;
            p.disc(ink, 0.03, 0.06, 1.17);
            ctx.globalAlpha = 1;
            p.disc(deep(look, metal, 0.55), 0, 0, 1.165);
            p.disc(metal, 0, 0, 1.145);
            p.arc(light(look, metal, 0.6), 0.035, 0, 0, 1.105, Math.PI * 1.05, Math.PI * 1.6);
            for (const side of [-1, 1]) p.at(0, 0, 1, (q) => q.flat(deep(look, metal, 0.6), side * 1.075 - 0.035, -0.06, 0.07, 0.12, 0.02), roll[9] * 3);
            p.disc(deep(look, metal, 0.7), 0, 0, 1.03);
            ctx.save();
            ctx.beginPath();
            ctx.arc(0, 0, 0.985, 0, TAU);
            ctx.clip();
            const glass = new Glass(ctx, look, unit * r, bulge);
            const wall = single ? lerpColor(pale, ink, 0.12) : toned(look, hue(serial + 3), 0.78);
            const floor = single ? lerpColor(pale, ink, 0.3) : lerpColor(toned(look, hue(serial + 4), 0.7), pale, 0.2);
            const somebody = roll[10] < visitors;
            drawHallway(glass, wall, floor, single ? lerpColor(pale, ink, 0.42) : toned(look, hue(serial + 1), 0.5), distinct(wall, [hue(serial + 2), pale, ink], 80), roll, !somebody);
            const guest = (k: number): Guest => {
              const part = roll.slice(11 + k * 4, 15 + k * 4);
              const skin = distinct(wall, [look.skins[wrap(Math.floor(part[0] * 2) + Math.floor(roll[11] * 5) + k * 2, look.skins.length)], ...look.skins], 40);
              const clear = (color: string) => contrastRatio(color, wall) >= 1.5;
              const pool = [hue(serial + k * 2 + Math.floor(part[1] * 4)), ...brights, ink].filter(clear);
              const coat = distinct(skin, [...pool, ink, pale], 80);
              const second = distinct(coat, [hue(serial + k + 5), ...pool, pale, ink], 90);
              return { skin, hair: distinct(skin, [pick(look.hairs, part[2]), ...look.hairs, ink], 70), coat, second, trim: distinct(second, [hue(serial + k + 2), pale, ...brights, ink].filter((color) => color !== coat), 90), roll: part };
            };
            if (somebody) VISITS[wrap((col * 4 + row) * stride + Math.floor(visitFirst * VISITS.length), VISITS.length)](glass, guest(0), guest(1), guest(2));
            // The rim of the glass is dark, and a window is mirrored in it
            for (const [r2, alpha] of [[0.97, 0.2], [0.93, 0.13], [0.86, 0.08]] as const) {
              ctx.globalAlpha = alpha;
              ctx.fillStyle = ink;
              ctx.beginPath();
              ctx.arc(0, 0, 1.05, 0, TAU);
              ctx.arc(0, 0, r2, 0, TAU, true);
              ctx.fill();
            }
            ctx.globalAlpha = 0.6;
            p.stroke(pale, 0.045, (c) => c.arc(0, 0, 0.84, Math.PI * 1.1, Math.PI * 1.36));
            p.stroke(pale, 0.045, (c) => c.arc(0, 0, 0.84, Math.PI * 1.42, Math.PI * 1.46));
            ctx.globalAlpha = 1;
            ctx.restore();
          }, 0, false, 0.02);
          ctx.restore();
        });
      }
    }
    ctx.restore();
  },
};
