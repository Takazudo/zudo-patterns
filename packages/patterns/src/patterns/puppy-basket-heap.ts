import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'puppySize', label: 'Puppy Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squeeze', label: 'Squeeze', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'mischief', label: 'Mischief', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));

// ── Packing: every puppy gets one cell of its basket ─────────

interface Cell {
  points: Dot[];
  x: number;
  y: number;
  /** Radius of a circle of the same area */
  r: number;
  /** Direction of the long side, and half the length and width */
  angle: number;
  long: number;
  wide: number;
}

/** The part of a polygon that is closer to `a` than to `b` */
function nearer(points: readonly Dot[], a: Dot, b: Dot): Dot[] {
  const side = ([x, y]: Dot) => (x - (a[0] + b[0]) / 2) * (b[0] - a[0]) + (y - (a[1] + b[1]) / 2) * (b[1] - a[1]);
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length];
    const [s, t] = [side(p), side(q)];
    const cut = s < 0 !== t < 0 ? [between(p, q, s / (s - t))] : [];
    return s < 0 ? [p, ...cut] : cut;
  });
}

function measure(points: Dot[]): Cell {
  let [area, x, y] = [0, 0, 0];
  points.forEach(([x0, y0], i) => {
    const [x1, y1] = points[(i + 1) % points.length];
    const cross = x0 * y1 - x1 * y0;
    area += cross / 2;
    x += ((x0 + x1) * cross) / 6;
    y += ((y0 + y1) * cross) / 6;
  });
  x /= area;
  y /= area;
  let [xx, xy, yy] = [0, 0, 0];
  for (const [px, py] of points) {
    xx += (px - x) ** 2;
    xy += (px - x) * (py - y);
    yy += (py - y) ** 2;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  const reach = (a: number) => Math.max(...points.map(([px, py]) => Math.abs((px - x) * Math.cos(a) + (py - y) * Math.sin(a))));
  return { points, x, y, r: Math.sqrt(Math.abs(area) / Math.PI), angle, long: reach(angle), wide: reach(angle + Math.PI / 2) };
}

function pack(region: readonly Dot[], count: number, rand: Rand): Cell[] {
  const [x0, x1] = [Math.min(...region.map(([x]) => x)), Math.max(...region.map(([x]) => x))];
  const [y0, y1] = [Math.min(...region.map(([, y]) => y)), Math.max(...region.map(([, y]) => y))];
  const golden = rand();
  let sites = Array.from({ length: count }, (_, i): Dot => [mix(x0, x1, 0.1 + 0.8 * ((golden + i * 0.618) % 1)), mix(y0, y1, 0.14 + (0.72 * (i + 0.2 + rand() * 0.6)) / count)]);
  let cells: Cell[] = [];
  for (let step = 0; step < 7; step++) {
    cells = sites
      .map((site, i) => sites.reduce<Dot[]>((points, other, j) => (i === j || points.length < 3 ? points : nearer(points, site, other)), [...region]))
      .filter((points) => points.length > 2)
      .map(measure);
    sites = cells.map(({ x, y }): Dot => [x, y]);
  }
  return cells;
}

/** Outline of a soft body: it touches the middle of each side and rounds the corners */
function softly({ points, x, y }: Cell, tight: number): Dot[] {
  const shrink = mix(0.88, 0.985, tight);
  const corners = points.filter((p, i) => {
    const q = points[(i + 1) % points.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.02;
  });
  const round = mix(0.42, 0.24, tight);
  return corners.flatMap((p, i) => {
    const [before, after] = [corners[(i + corners.length - 1) % corners.length], corners[(i + 1) % corners.length]];
    const [a, b] = [between(p, before, round), between(p, after, round)];
    const tip = between(between(a, b, 0.5), p, mix(0.2, 0.5, tight));
    return [a, tip, b].map(([px, py]): Dot => [x + (px - x) * shrink, y + (py - y) * shrink]);
  });
}

// ── Puppies ─────────

type Ears = 'drop' | 'long' | 'up' | 'fold' | 'bat' | 'puff';
type Marks = 'plain' | 'saddle' | 'spots' | 'patch' | 'socks' | 'curls' | 'points';

interface Breed {
  coat: string;
  ear: string;
  muzzle: string;
  mark: string;
  ears: Ears;
  marks: Marks;
  /** What the face has: a light stripe, a dark mask, light eyebrows, a fringe or a beard */
  face: 'none' | 'blaze' | 'mask' | 'brows' | 'fringe' | 'beard' | 'eye';
  tail: 'thin' | 'bushy' | 'curly' | 'stub';
}

function breedsOf(look: Look): readonly Breed[] {
  const { ink, pale, single } = look;
  const white = lerpColor(pale, near(look, 40, 0.8), single ? 0 : 0.06);
  const black = lerpColor(ink, pale, 0.14);
  const grey = lerpColor(ink, pale, 0.56);
  const tan = near(look, 34, 0.7);
  const sand = light(look, near(look, 40, 0.8), 0.45);
  const brown = near(look, 20, 0.36);
  const fox = near(look, 18, 0.55);
  return [
    { coat: white, ear: fox, muzzle: white, mark: fox, ears: 'drop', marks: 'saddle', face: 'blaze', tail: 'thin' },
    { coat: white, ear: black, muzzle: white, mark: black, ears: 'drop', marks: 'spots', face: 'none', tail: 'thin' },
    { coat: sand, ear: black, muzzle: black, mark: deep(look, sand, 0.2), ears: 'fold', marks: 'plain', face: 'mask', tail: 'curly' },
    { coat: tan, ear: tan, muzzle: white, mark: white, ears: 'up', marks: 'socks', face: 'blaze', tail: 'stub' },
    { coat: white, ear: white, muzzle: white, mark: deep(look, white, 0.18), ears: 'puff', marks: 'curls', face: 'none', tail: 'bushy' },
    { coat: brown, ear: deep(look, brown, 0.3), muzzle: tan, mark: tan, ears: 'long', marks: 'points', face: 'brows', tail: 'thin' },
    { coat: grey, ear: deep(look, grey, 0.35), muzzle: white, mark: white, ears: 'up', marks: 'socks', face: 'blaze', tail: 'bushy' },
    { coat: white, ear: grey, muzzle: white, mark: grey, ears: 'long', marks: 'patch', face: 'fringe', tail: 'bushy' },
    { coat: sand, ear: tan, muzzle: light(look, sand, 0.5), mark: tan, ears: 'drop', marks: 'plain', face: 'none', tail: 'thin' },
    { coat: black, ear: black, muzzle: white, mark: white, ears: 'bat', marks: 'socks', face: 'blaze', tail: 'stub' },
    { coat: grey, ear: grey, muzzle: white, mark: light(look, grey, 0.5), ears: 'fold', marks: 'plain', face: 'beard', tail: 'stub' },
    { coat: fox, ear: deep(look, fox, 0.28), muzzle: light(look, fox, 0.35), mark: deep(look, fox, 0.22), ears: 'long', marks: 'curls', face: 'none', tail: 'bushy' },
    { coat: white, ear: brown, muzzle: white, mark: brown, ears: 'fold', marks: 'patch', face: 'eye', tail: 'thin' },
    { coat: brown, ear: brown, muzzle: light(look, brown, 0.4), mark: deep(look, brown, 0.3), ears: 'puff', marks: 'curls', face: 'none', tail: 'bushy' },
  ];
}

type Doze = 'sleep' | 'awake' | 'happy' | 'peek';
const inkOn = (look: Look, base: string) => distinct(base, [look.ink, look.pale], 100);

/** Head from the front, with a radius of one. The chin is at the bottom. */
function puppyHead(pen: Pen, breed: Breed, doze: Doze, gaze = 0) {
  const { look } = pen;
  const { coat, ear, muzzle, mark, ears, face, marks } = breed;
  const curly = marks === 'curls';
  const pink = lerpColor(near(look, 350, 0.66), look.pale, 0.2);
  const ears_ = (front: boolean) => {
    for (const s of [-1, 1]) {
      if (front && ears === 'drop') pen.blob(ear, [[s * 0.6, -0.72], [s * 1.02, -0.66], [s * 1.3, -0.1], [s * 1.24, 0.42], [s * 0.98, 0.42], [s * 0.82, -0.06]]);
      if (front && ears === 'long') pen.blob(ear, [[s * 0.62, -0.62], [s * 1.02, -0.6], [s * 1.36, 0.1], [s * 1.4, 0.82], [s * 1.06, 1.0], [s * 0.86, 0.5], [s * 0.84, -0.04]]);
      if (front && ears === 'fold') pen.form(ear, (c) => {
        c.moveTo(s * 0.34, -0.86);
        c.quadraticCurveTo(s * 0.98, -1.12, s * 1.1, -0.34);
        c.quadraticCurveTo(s * 0.9, -0.08, s * 0.76, -0.24);
        c.quadraticCurveTo(s * 0.62, -0.62, s * 0.34, -0.86);
      });
      if (front && ears === 'puff') for (const [x, y, r] of [[0.98, -0.42, 0.36], [1.16, -0.02, 0.4], [1.06, 0.4, 0.34]]) pen.ball(ear, s * x, y, r);
      if (!front && (ears === 'up' || ears === 'bat')) {
        const wide = ears === 'bat' ? 0.1 : 0;
        pen.form(ear, (c) => {
          c.moveTo(s * 0.98, -0.1);
          c.bezierCurveTo(s * (1.22 + wide), -0.8, s * (1.06 + wide), -1.4, s * (0.86 + wide), -1.44);
          c.bezierCurveTo(s * (0.62 - wide), -1.4, s * 0.3, -1.0, s * 0.16, -0.7);
          c.closePath();
        });
        pen.facet(pink, [s * 0.88, -0.5], [s * (0.86 + wide), -1.14], [s * 0.46, -0.74]);
      }
    }
  };
  ears_(false);
  const skull: Dot[] = [[0, -0.92], [0.56, -0.82], [0.92, -0.34], [0.98, 0.2], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-0.98, 0.2], [-0.92, -0.34], [-0.56, -0.82]];
  if (curly) pen.form(coat, (c) => {
    for (let i = 0; i < 12; i++) c.arc(...polar(0.8, (i / 12) * TAU), 0.3, (i / 12) * TAU - 1.1, (i / 12) * TAU + 1.1);
    c.closePath();
  });
  else pen.blob(coat, skull);
  pen.clip((c) => traceSmooth(c, skull), () => {
    if (face === 'blaze') {
      if (mark !== muzzle) for (const s of [-1, 1]) pen.disc(mark, s * 0.62, -0.42, 0.52, 0.74);
      pen.blob(muzzle, [[-0.12, -1], [0.12, -1], [0.2, -0.1], [0.62, 0.4], [0.5, 1], [-0.5, 1], [-0.62, 0.4], [-0.2, -0.1]], 0);
    }
    if (face === 'mask') pen.blob(muzzle, [[-0.5, -0.06], [0, -0.22], [0.5, -0.06], [0.72, 0.5], [0.4, 1], [-0.4, 1], [-0.72, 0.5]], 0);
    if (face === 'eye') pen.disc(mark, 0.46, -0.24, 0.42, 0.5, 0.2);
    if (marks === 'spots') for (const [x, y, r] of [[-0.34, -0.66, 0.12], [0.2, -0.74, 0.09], [0.62, -0.34, 0.1], [-0.74, 0.1, 0.09], [0.72, 0.3, 0.08], [0.02, -0.4, 0.07]]) pen.disc(mark, x, y, r);
  });
  if (face !== 'mask' && face !== 'blaze') pen.disc(muzzle, 0, 0.42, 0.52, 0.38);
  if (face === 'mask') for (const x of [-0.16, 0.16]) pen.curve(deep(look, coat, 0.45), 0.055, [[x * 2.4, -0.52], [x, -0.42], [x * 0.4, -0.5]]);
  ears_(true);
  // Eyes
  for (const s of [-1, 1]) {
    const under = face === 'mask' ? muzzle : face === 'eye' && s > 0 ? mark : face === 'blaze' && mark !== muzzle ? mark : coat;
    const lid = inkOn(look, under);
    const [x, y] = [s * 0.42, -0.02];
    if (face === 'brows') pen.disc(mark, s * 0.36, -0.36, 0.13, 0.09);
    const open = doze === 'awake' || (doze === 'peek' && s > 0);
    if (open) {
      pen.disc(look.pale, x, y, 0.2, 0.23);
      pen.disc(look.ink, x + gaze * 0.06, y + 0.02, 0.145, 0.17);
      pen.disc(look.pale, x + gaze * 0.06 - 0.05, y - 0.06, 0.05);
    } else if (doze === 'happy') pen.arc(lid, 0.1, x, y + 0.1, 0.17, Math.PI * 1.08, Math.PI * 1.92);
    else pen.arc(lid, 0.1, x, y - 0.04, 0.17, 0.12, Math.PI - 0.12);
  }
  if (face === 'fringe') {
    pen.blob(mark, [[-0.86, -0.5], [-0.4, -1.02], [0.3, -1.04], [0.84, -0.54], [0.8, 0.06], [0.56, -0.12], [0.4, 0.16], [0.14, -0.1], [-0.06, 0.18], [-0.3, -0.1], [-0.54, 0.14], [-0.84, 0.0]]);
    for (const x of [-0.4, 0, 0.4]) pen.curve(deep(look, mark, 0.3), 0.05, [[x * 0.6, -0.86], [x * 1.1, -0.5], [x * 1.3, -0.16]]);
  }
  // Muzzle
  const lip = inkOn(look, muzzle);
  if (face === 'beard') {
    for (const s of [-1, 1]) {
      pen.blob(muzzle, [[0, 0.22], [s * 0.4, 0.2], [s * 0.74, 0.62], [s * 0.5, 0.98], [s * 0.18, 1.04], [0, 0.9]]);
      pen.limb(muzzle, [[s * 0.2, -0.3], [s * 0.66, -0.36]], [0.11, 0.05], 0.05);
    }
  }
  if (doze === 'happy') pen.form(pink, (c) => {
    c.moveTo(-0.14, 0.54);
    c.lineTo(0.14, 0.54);
    c.quadraticCurveTo(0.16, 0.92, 0, 0.92);
    c.quadraticCurveTo(-0.16, 0.92, -0.14, 0.54);
  }, 0.05);
  pen.curve(lip, 0.075, [[-0.3, 0.44], [-0.16, 0.58], [0, 0.38], [0.16, 0.58], [0.3, 0.44]]);
  pen.form(face === 'mask' ? deep(look, muzzle, 0.6) : lip === look.ink ? look.ink : look.pale, (c) => {
    c.moveTo(-0.2, 0.17);
    c.quadraticCurveTo(0, 0.08, 0.2, 0.17);
    c.quadraticCurveTo(0.18, 0.36, 0, 0.4);
    c.quadraticCurveTo(-0.18, 0.36, -0.2, 0.17);
  }, face === 'mask' ? 0.05 : 0, face === 'mask' ? look.pale : undefined);
  pen.disc(withAlpha(look.pale, 0.7), -0.06, 0.2, 0.05, 0.03);
}

/** A paw, seen from above, or its cushions */
function paw(pen: Pen, x: number, y: number, r: number, color: string, turn = 0, soles = false) {
  pen.at(x, y, r, (p) => {
    p.ball(color, 0, 0, 0.92, 1.05);
    if (soles) {
      const pad = lerpColor(near(p.look, 350, 0.6), p.look.ink, 0.12);
      p.disc(pad, 0, 0.26, 0.42, 0.34);
      for (const [px, py] of [[-0.5, -0.26], [0, -0.52], [0.5, -0.26]]) p.disc(pad, px, py, 0.2, 0.24);
    } else for (const k of [-0.3, 0.3]) p.line(deep(p.look, color, 0.6), 0.14, [k, 0.46], [k * 1.05, 0.98]);
  }, turn, false, 0.17);
}

function coatMarks(pen: Pen, { coat, mark, marks }: Breed, long: number, wide: number, own: readonly number[]) {
  const { look } = pen;
  if (marks === 'saddle') {
    pen.blob(mark, [[-long * 0.75, -wide * 1.1], [long * 0.3, -wide * 1.1], [long * 0.35, -wide * 0.1], [-long * 0.1, wide * 0.3], [-long * 0.8, wide * 0.1]], 0);
    pen.disc(deep(look, mark, 0.7), -long * 0.2, -wide * 0.75, long * 0.4, wide * 0.5);
  } else if (marks === 'spots') for (let i = 0; i < 13; i++) {
    const [x, y] = polar(0.22 + 0.75 * Math.sqrt((i + 0.5) / 13), i * 2.4 + own[0] * 6);
    pen.disc(mark, x * long * 0.95, y * wide * 0.95, 0.028 + ((i * 7) % 5) * 0.006);
  } else if (marks === 'patch') {
    pen.disc(mark, -long * 0.45, -wide * 0.2, long * 0.42, wide * 0.55, own[0]);
    pen.disc(mark, long * 0.35, wide * 0.7, long * 0.3, wide * 0.4);
  } else if (marks === 'socks') pen.disc(mark, long * 0.62, wide * 0.55, long * 0.42, wide * 0.55);
  else if (marks === 'points') pen.disc(mark, long * 0.5, wide * 0.85, long * 0.5, wide * 0.35);
  else if (marks === 'curls') {
    const tone = deep(look, coat, 0.24);
    for (let i = 0; i < 16; i++) {
      const [x, y] = polar(Math.sqrt((i + 0.5) / 16) * 0.94, i * 2.4);
      pen.arc(tone, 0.013, x * long, y * wide, 0.042, 0.4 + i, 4 + i);
    }
  }
}

function tail(pen: Pen, breed: Breed, x: number, y: number, r: number, angle: number, bend: number) {
  const { coat, tail: kind, mark, marks } = breed;
  pen.at(x, y, r, (p) => {
    if (kind === 'curly') {
      p.curve(deep(p.look, coat, 0.72), 0.3, [[0, 0], [0.26, -0.22], [0.42, 0.06], [0.18, 0.18], [0.1, -0.02]]);
      p.curve(coat, 0.2, [[0, 0], [0.26, -0.22], [0.42, 0.06], [0.18, 0.18], [0.1, -0.02]]);
    } else if (kind === 'stub') p.ball(coat, 0.08, 0, 0.2, 0.16);
    else {
      const wide = kind === 'bushy' ? [0.1, 0.2, 0.2, 0.06] : [0.11, 0.09, 0.07, 0.03];
      p.limb(coat, [[-0.1, 0], [0.34, 0.06], [0.66, 0.3], [0.8, 0.62]], wide, 0.06);
      if (marks === 'socks' || marks === 'saddle') p.limb(mark, [[0.7, 0.36], [0.8, 0.62]], [kind === 'bushy' ? 0.17 : 0.06, kind === 'bushy' ? 0.06 : 0.03], 0);
    }
  }, angle, bend < 0);
}

// ── What they are up to ─────────

interface Nursery {
  look: Look;
  red: string;
  blue: string;
  gold: string;
  green: string;
  pink: string;
  wood: string;
  wicker: string;
  cloths: readonly string[];
}

/** Pranks sit on a head with a radius of one. The first ones need an open eye. */
type Prank = (pen: Pen, nursery: Nursery) => void;

const slipper = (pen: Pen, color: string, trim: string) => {
  pen.blob(color, [[-1.1, 0.0], [-1.0, -0.42], [-0.3, -0.5], [0.5, -0.36], [1.05, -0.3], [1.12, 0.16], [0.4, 0.34], [-0.5, 0.36]]);
  pen.form(deep(pen.look, color, 0.5), (c) => c.ellipse(0.52, -0.06, 0.48, 0.2, 0.04, 0, TAU), 0.05);
  pen.stroke(trim, 0.09, (c) => c.ellipse(0.1, -0.06, 0.16, 0.36, 0.1, Math.PI * 0.5, Math.PI * 1.5));
  pen.ball(trim, -0.42, -0.12, 0.17);
};

const bone = (pen: Pen, color: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => p.form(color, (c) => {
  c.moveTo(-0.6, -0.14);
  c.arc(-0.76, -0.2, 0.2, 0.3, Math.PI * 0.92, true);
  c.arc(-0.76, 0.2, 0.2, Math.PI * 1.08, -0.3, true);
  c.lineTo(0.6, 0.14);
  c.arc(0.76, 0.2, 0.2, Math.PI + 0.3, Math.PI * 1.92, true);
  c.arc(0.76, -0.2, 0.2, Math.PI * 0.08, Math.PI - 0.3, true);
  c.closePath();
}, 0.09), turn);

const bird = (pen: Pen, color: string, beak: string, x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
  p.blob(color, [[-0.9, -0.3], [-0.3, 0.1], [0.3, -0.1], [0.34, -0.74], [0.8, -0.72], [0.86, -0.1], [0.5, 0.5], [-0.3, 0.52], [-0.76, 0.2]]);
  p.ball(color, 0.5, -0.6, 0.4);
  p.poly(beak, [[0.84, -0.7], [1.22, -0.54], [0.84, -0.42]]);
  p.arc(p.look.ink, 0.1, 0.56, -0.66, 0.12, 0.2, Math.PI - 0.2);
  p.curve(deep(p.look, color, 0.35), 0.08, [[-0.4, 0.06], [-0.06, 0.3], [0.3, 0.1]]);
}, 0, false, 0.12);

const PRANKS: readonly { doze: Doze; draw: Prank }[] = [
  { doze: 'awake', draw: (pen, { red, look }) => pen.at(0.05, 0.86, 0.95, (p) => slipper(p, red, look.pale), -0.1) },
  { doze: 'sleep', draw: (pen, { blue, look }) => { // Night cap
    pen.form(blue, (c) => {
      c.moveTo(-0.84, -0.46);
      c.bezierCurveTo(-0.7, -1.5, 0.3, -1.9, 1.25, -1.0);
      c.quadraticCurveTo(0.7, -1.1, 0.84, -0.5);
      c.quadraticCurveTo(0, -0.8, -0.84, -0.46);
    });
    for (const [x, y] of [[-0.3, -0.9], [0.1, -1.24], [0.42, -0.86]]) pen.disc(look.pale, x, y, 0.09);
    pen.limb(look.pale, [[-0.86, -0.46], [0, -0.7], [0.86, -0.5]], [0.14, 0.15, 0.14]);
    pen.ball(look.pale, 1.28, -0.94, 0.2);
  } },
  { doze: 'happy', draw: (pen, { green, look }) => { // Tennis ball
    pen.ball(green, 0, 0.96, 0.36);
    pen.arc(look.pale, 0.08, -0.42, 0.96, 0.34, -0.8, 0.8);
    pen.arc(look.pale, 0.08, 0.42, 0.96, 0.34, Math.PI - 0.8, Math.PI + 0.8);
  } },
  { doze: 'sleep', draw: (pen, { look, blue }) => { // Snores a bubble
    pen.form(withAlpha(light(look, blue, 0.65), 0.8), (c) => c.arc(0.52, 0.02, 0.44, 0, TAU), 0.06, deep(look, blue, 0.4));
    pen.arc(look.pale, 0.09, 0.52, 0.02, 0.29, 3.5, 4.8);
  } },
  { doze: 'sleep', draw: (pen, { gold, red }) => bird(pen, gold, red, 0, -1.18, 0.56) },
  { doze: 'peek', draw: (pen, { pink, look }) => { // A sock on the ear
    pen.form(pink, (c) => {
      c.moveTo(0.4, -0.98);
      c.quadraticCurveTo(1.0, -1.2, 1.3, -0.5);
      c.lineTo(1.5, 0.3);
      c.quadraticCurveTo(1.9, 0.44, 2.0, 0.76);
      c.quadraticCurveTo(1.6, 1.06, 1.1, 0.7);
      c.quadraticCurveTo(0.94, 0.0, 0.4, -0.98);
    });
    for (const [x, y] of [[0.86, -0.62], [1.04, -0.2], [1.16, 0.2]]) pen.line(look.pale, 0.13, [x - 0.18, y + 0.08], [x + 0.26, y - 0.04]);
  } },
  { doze: 'sleep', draw: (pen, { look }) => { // Dreams of a bone
    for (const [x, y, r] of [[0.86, -0.9, 0.1], [1.08, -1.14, 0.15]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.05);
    pen.form(look.pale, (c) => {
      for (let i = 0; i < 7; i++) c.arc(1.7 + Math.cos((i / 7) * TAU) * 0.5, -1.62 + Math.sin((i / 7) * TAU) * 0.26, 0.32, (i / 7) * TAU - 1.2, (i / 7) * TAU + 1.2);
      c.closePath();
    }, 0.05);
    bone(pen, lerpColor(look.ink, look.pale, 0.7), 1.7, -1.62, 0.42, -0.3);
  } },
  { doze: 'awake', draw: (pen, { look, blue }) => { // Glasses from the table
    for (const s of [-1, 1]) {
      pen.stroke(blue, 0.12, (c) => c.arc(s * 0.42, 0, 0.32, 0, TAU));
      pen.disc(withAlpha(light(look, blue, 0.5), 0.3), s * 0.42, 0, 0.3);
    }
    pen.arc(blue, 0.12, 0, 0.02, 0.12, Math.PI, 0);
  } },
  { doze: 'happy', draw: (pen, { red, look }) => { // A bow, and proud of it
    for (const s of [-1, 1]) pen.blob(red, [[0, -0.95], [s * 0.34, -1.24], [s * 0.66, -1.2], [s * 0.64, -0.74], [s * 0.34, -0.7]]);
    pen.ball(light(look, red, 0.3), 0, -0.95, 0.15);
  } },
  { doze: 'sleep', draw: (pen, { look, pink }) => { // A mouse sleeps up there too
    const fur = lerpColor(look.ink, look.pale, 0.7);
    pen.curve(look.ink, 0.06, [[0.5, -0.92], [0.86, -0.86], [1.0, -1.1]]);
    pen.blob(fur, [[-0.5, -0.86], [-0.3, -1.22], [0.2, -1.3], [0.56, -1.0], [0.5, -0.82]]);
    for (const x of [-0.36, -0.06]) pen.ball(pink, x, -1.24, 0.13);
    pen.arc(look.ink, 0.05, -0.3, -1.02, 0.07, 0.2, Math.PI - 0.2);
    pen.disc(look.ink, -0.52, -0.94, 0.05);
  } },
  { doze: 'awake', draw: (pen, { look }) => bone(pen, look.pale, 0, 0.84, 0.95, 0.08) },
  { doze: 'happy', draw: (pen, { gold, red }) => { // A flower behind the ear
    for (let i = 0; i < 6; i++) pen.ball(red, ...polar(0.24, (i / 6) * TAU, -0.74, -0.84), 0.16);
    pen.ball(gold, -0.74, -0.84, 0.14);
  } },
];

/** A cat with somebody else's ears on a band */
function impostor(pen: Pen, { look, pink, wood, red }: Nursery) {
  const fur = lerpColor(look.ink, look.pale, 0.72);
  const mark = lerpColor(look.ink, look.pale, 0.36);
  for (const s of [-1, 1]) {
    pen.poly(fur, [[s * 0.22, -0.7], [s * 0.86, -1.36], [s * 1.0, -0.2]]);
    pen.facet(pink, [s * 0.46, -0.76], [s * 0.8, -1.1], [s * 0.86, -0.46]);
  }
  const skull: Dot[] = [[0, -0.84], [0.62, -0.72], [1.04, 0], [0.8, 0.6], [0, 0.82], [-0.8, 0.6], [-1.04, 0], [-0.62, -0.72]];
  pen.blob(fur, skull);
  pen.clip((c) => traceSmooth(c, skull), () => {
    for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.9, -0.42]], [0.09, 0.03], 0);
    for (const s of [-1, 1]) for (const y of [0.04, 0.3]) pen.limb(mark, [[s * 1.1, y], [s * 0.7, y + 0.06]], [0.07, 0.02], 0);
  });
  pen.stroke(red, 0.13, (c) => {
    c.moveTo(-0.98, -0.2);
    c.quadraticCurveTo(-0.7, -0.98, 0, -0.94);
    c.quadraticCurveTo(0.7, -0.98, 0.98, -0.2);
  });
  for (const s of [-1, 1]) pen.blob(wood, [[s * 0.84, -0.6], [s * 1.2, -0.5], [s * 1.46, 0.2], [s * 1.36, 0.66], [s * 1.08, 0.56], [s * 0.96, 0.0]]);
  const eye = near(look, 90, 0.66);
  for (const s of [-1, 1]) {
    pen.ball(eye, s * 0.42, -0.02, 0.22, 0.24, 0, 0.05);
    pen.disc(look.ink, s * 0.42 + 0.06, -0.02, 0.07, 0.19);
    pen.disc(look.pale, s * 0.42, -0.1, 0.05);
    for (const k of [-1, 0, 1]) pen.line(look.pale, 0.035, [s * 0.5, 0.4 + k * 0.08], [s * 1.24, 0.36 + k * 0.2]);
  }
  pen.disc(look.pale, 0, 0.42, 0.36, 0.24);
  pen.poly(pink, [[-0.12, 0.2], [0.12, 0.2], [0, 0.34]], 0.04);
  pen.curve(look.ink, 0.06, [[-0.24, 0.42], [-0.12, 0.52], [0, 0.36], [0.12, 0.52], [0.24, 0.42]]);
}

// ── Heaps ─────────

interface Tub {
  /** Edge of the inside, around the middle */
  edge: readonly Dot[];
  /** Where a long dog may lie along the edge, in turns: from, to */
  bend: readonly [number, number];
  inside: string;
  behind: (pen: Pen) => void;
  before: (pen: Pen) => void;
}

interface Heap {
  nursery: Nursery;
  breeds: readonly Breed[];
  size: number;
  squeeze: number;
  mischief: number;
  index: number;
  rand: Rand;
}

function drawHeap(pen: Pen, tub: Tub, { nursery, breeds, size, squeeze, mischief, index, rand }: Heap) {
  const { look } = nursery;
  const own = rolls(rand, 8);
  const n = tub.edge.length;
  const trace = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);
  tub.behind(pen);
  pen.form(tub.inside, trace(tub.edge));
  // One long dog lies along the edge, the others share what is left
  const lies = own[0] < 0.72;
  const [from, to] = tub.bend;
  const part = (i: number) => {
    const t = i / n;
    return lies && t >= from && t <= to;
  };
  const deepness = 0.3 * size;
  const inward = ([x, y]: Dot, by: number): Dot => {
    const far = Math.hypot(x, y);
    return [x * (1 - by / far), y * (1 - by / far)];
  };
  const region = tub.edge.map((p, i) => inward(p, part(i) ? deepness : 0.02));
  const area = measure(region).r ** 2 * Math.PI;
  const count = Math.max(3, Math.round(area / (0.36 * size * size)));
  const cells = pack(region, count, rand).sort((a, b) => a.y - b.y);
  const heads: { x: number; y: number; r: number; turn: number; breed: Breed; doze: Doze; prank: Prank | null; cat: boolean; flip: boolean; angle: number; cell: Cell }[] = [];
  cells.forEach((cell, i) => {
    const mine = rolls(rand, 9);
    const breed = breeds[wrapIndex(index * 5 + i * 3 + (mine[0] < 0.2 ? 1 : 0), breeds.length)];
    const act = mine[1] < mischief;
    const prank = PRANKS[wrapIndex(index * 3 + i * 7, PRANKS.length)];
    const cat = i === Math.floor(own[1] * cells.length) && own[2] < 0.12 + mischief * 0.5;
    const flip = !cat && i === wrapIndex(Math.floor(own[1] * cells.length) + 2, cells.length) && own[3] < 0.3 + mischief * 0.6;
    const r = Math.min(cell.r * 0.61, 0.235 * size);
    // The head goes to the end of the cell that is further from the other heads
    const ends = [0, Math.PI].map((half) => {
      const reach = Math.max(0.02, cell.long - r * 1.15) * 0.8;
      const [x, y] = polar(reach, cell.angle + half, cell.x, cell.y);
      const free = heads.reduce((least, h) => Math.min(least, Math.hypot(h.x - x, h.y - y) - h.r - r), 1);
      return { x, y, angle: cell.angle + half, score: free - y * 0.12 };
    });
    const end = ends[0].score > ends[1].score ? ends[0] : ends[1];
    const low = Math.max(...region.map(([, y]) => y)) - r * 1.02;
    const lean = clamp(Math.cos(end.angle) * 0.35 + (mine[2] - 0.5) * 0.7, -0.62, 0.62);
    heads.push({ x: end.x, y: Math.min(end.y, low), r, turn: flip ? Math.PI + lean : lean, breed, doze: flip ? 'happy' : act ? prank.doze : mine[3] < 0.86 ? 'sleep' : 'happy', prank: act && !flip && !cat ? prank.draw : null, cat, flip, angle: end.angle, cell });
  });
  const catCoat: Breed = { ...breeds[6], coat: lerpColor(look.ink, look.pale, 0.72), mark: lerpColor(look.ink, look.pale, 0.36), marks: 'plain', tail: 'thin' };
  // Bodies
  for (const { cell, breed: dog, cat, flip, angle } of heads) {
    const breed = cat ? catCoat : dog;
    const mine = rolls(rand, 3);
    const shape = trace(softly(cell, squeeze));
    pen.form(breed.coat, shape);
    pen.clip(shape, () => {
      pen.at(cell.x, cell.y, 1, (p) => {
        if (flip) p.disc(light(look, breed.coat, 0.4), 0, 0, cell.long * 0.6, cell.wide * 0.55);
        else coatMarks(p, breed, cell.long, cell.wide, mine);
        if (!flip) {
          // The hind leg that is tucked in
          p.arc(deep(look, breed.coat, 0.5), 0.017, -cell.long * 0.4, cell.wide * 0.18, cell.wide * 0.5, -2.2, 1.2);
          if (cat) for (let i = 0; i < 4; i++) p.limb(breed.mark, [[-cell.long * 0.6 + i * 0.09, -cell.wide], [-cell.long * 0.52 + i * 0.09, -cell.wide * 0.35]], [0.022, 0.008], 0);
        }
      }, angle);
      // Soft warm shade where they touch
      pen.stroke(withAlpha(look.ink, 0.13), 0.13, shape);
      pen.stroke(withAlpha(look.ink, 0.13), 0.06, shape);
    });
  }
  // The long one
  if (lies) {
    const breed = breeds[[5, 11, 0, 8][Math.floor(own[4] * 4)]];
    const steps = 9;
    const [a, b] = own[5] < 0.5 ? [from, to] : [to, from];
    const spine = Array.from({ length: steps }, (_, i) => inward(tub.edge[Math.round(mix(a, b, mix(0.06, 0.94, i / (steps - 1))) * n) % n], deepness * 0.52));
    const w = deepness * 0.46;
    const last = spine[steps - 1];
    tail(pen, breed, ...last, 0.26 * size, Math.atan2(last[1] - spine[steps - 2][1], last[0] - spine[steps - 2][0]) - 0.7, last[0]);
    pen.limb(breed.coat, spine, [w * 0.8, w, w * 0.96, w * 0.94, w * 0.94, w * 0.94, w * 0.98, w * 1.06, w * 0.9]);
    if (breed.marks === 'saddle') pen.limb(breed.mark, spine.slice(3, 8), [w * 0.7, w * 0.86, w * 0.86, w * 0.86, w * 0.6], 0);
    if (breed.marks === 'curls') spine.slice(2, 8).forEach(([x, y], i) => pen.arc(breed.mark, 0.014, x, y, 0.05, i, i + 3.4));
    for (const i of [1, 6]) {
      const [x, y] = spine[i];
      const [dx, dy] = inward([x, y], w * 1.02);
      paw(pen, dx, dy, 0.066 * size, breed.marks === 'points' ? breed.mark : breed.coat, Math.atan2(-y, -x) - Math.PI / 2);
    }
    pen.at(...spine[0], 0.19 * size, (p) => puppyHead(p, breed, own[6] < 0.7 ? 'sleep' : 'peek', 0), clamp(spine[0][0] * 0.3, -0.5, 0.5), false, 0.12);
  }
  // Tails over the neighbours, then paws and heads
  for (const [i, { cell, breed, flip, cat, angle }] of heads.entries()) if (!flip) {
    const [x, y] = polar(cell.long * 0.62, angle + Math.PI, cell.x, cell.y);
    const side = i % 2 ? 1 : -1;
    pen.clip(trace(tub.edge), () => tail(pen, cat ? catCoat : breed, x, y, 0.25 * size, side > 0 ? angle + Math.PI * 0.8 : angle - Math.PI * 0.8, side));
  }
  heads.forEach(({ x, y, r, turn, breed: dog, doze, prank, cat, flip, cell, angle }, i) => {
    const breed = cat ? catCoat : dog;
    const foot = breed.marks === 'socks' || breed.marks === 'points' ? breed.mark : breed.coat;
    if (flip) {
      for (const [along, across, reach] of [[-0.5, -0.4, 1], [-0.4, 0.42, 0.9], [0.24, -0.5, 0.8], [0.26, 0.5, 0.95]]) {
        const hip = polar(cell.wide * across * 0.8, angle + Math.PI / 2, ...polar(cell.long * along, angle, cell.x, cell.y));
        const toe: Dot = [hip[0] + across * 0.12, hip[1] - 0.2 * reach * size];
        pen.limb(breed.coat, [hip, between(hip, toe, 0.5), toe], [0.075 * size, 0.055 * size, 0.05 * size]);
        paw(pen, toe[0], toe[1] - 0.02, 0.062 * size, foot, across * 0.5, true);
      }
    } else for (const s of [-1, 1]) {
      const [px, py] = polar(r * 0.98, Math.PI / 2 + turn - s * 0.44, x, y);
      paw(pen, px, py, 0.075 * size, foot, turn * 0.5);
    }
    pen.at(x, y, r, (head) => {
      if (cat) impostor(head, nursery);
      else {
        puppyHead(head, breed, doze, i % 2 ? 1 : -1);
        prank?.(head, nursery);
      }
    }, turn, false, 0.12);
    // Somebody's paw on somebody's nose
    if (i > 0 && wrapIndex(i + index, 4) === 1 && mischief > 0.5) {
      const other = heads[i - 1];
      const far = Math.hypot(other.x - x, other.y - y);
      if (far < (other.r + r) * 2.1 && other.y > y - r) {
        const start = between([x, y], [other.x, other.y], (r * 0.9) / far);
        const goal: Dot = [other.x + (x - other.x) * 0.22, other.y + other.r * 0.1];
        pen.limb(breed.coat, [start, goal], [0.06 * size, 0.05 * size]);
        paw(pen, ...goal, 0.066 * size, foot, Math.atan2(goal[1] - start[1], goal[0] - start[0]) - Math.PI / 2);
      }
    }
  });
  tub.before(pen);
}

const ovalEdge = (rx: number, ry: number, power = 2, count = 48): Dot[] => Array.from({ length: count }, (_, i) => {
  const a = (i / count) * TAU;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const far = (Math.abs(c) ** power + Math.abs(s) ** power) ** (-1 / power);
  return [c * far * rx, s * far * ry];
});

/** Baskets, crates and other beds, about two units wide */
const TUBS: readonly ((nursery: Nursery, tone: number) => Tub)[] = [
  // Wicker basket
  ({ look, wicker, cloths }, tone) => {
    const [rx, ry] = [1.0, 0.64];
    const cloth = nth(cloths, tone);
    return {
      edge: ovalEdge(rx, ry),
      bend: [0.06, 0.44],
      inside: deep(look, cloth, 0.55),
      behind: (pen) => {
        pen.ball(withAlpha(look.ink, 0.25), 0, 0.3, 1.24, 0.72, 0, 0);
        const wall = (c: Ctx) => {
          c.moveTo(-1.13, 0);
          c.quadraticCurveTo(-1.1, 0.96, 0, 0.98);
          c.quadraticCurveTo(1.1, 0.96, 1.13, 0);
          c.quadraticCurveTo(1.1, -0.78, 0, -0.78);
          c.quadraticCurveTo(-1.1, -0.78, -1.13, 0);
        };
        pen.form(wicker, wall);
        pen.clip(wall, () => {
          for (let j = 0; j < 4; j++) for (let i = 0; i < 26; i++) {
            const a = ((i + (j % 2) * 0.5) / 26) * Math.PI;
            const [x, y] = [Math.cos(a) * 1.12, Math.sin(a) * 0.74 + 0.02 + j * 0.07];
            pen.at(x, y, 1, (p) => p.ball((i + j) % 2 ? light(look, wicker, 0.32) : deep(look, wicker, 0.16), 0, 0, 0.074, 0.036, 0, 0.012), Math.sin(a + Math.PI / 2) * -0.5);
          }
        });
        pen.ball(cloth, 0, 0, rx + 0.09, ry + 0.08);
        for (let i = 0; i < 30; i++) pen.disc(look.pale, ...((a: number): Dot => [Math.cos(a) * (rx + 0.05), Math.sin(a) * (ry + 0.045)])((i / 30) * TAU), 0.016);
      },
      before: (pen) => {
        for (const s of [-1, 1]) {
          pen.stroke(deep(look, wicker, 0.7), 0.1, (c) => c.ellipse(s * 1.12, 0.08, 0.13, 0.2, s * 0.2, 0, TAU));
          pen.stroke(wicker, 0.06, (c) => c.ellipse(s * 1.12, 0.08, 0.13, 0.2, s * 0.2, 0, TAU));
        }
      },
    };
  },
  // Crate for pears
  ({ look, wood, cloths, gold, green }, tone) => {
    const [w, h] = [0.98, 0.62];
    const plank = light(look, wood, 0.42);
    return {
      edge: ovalEdge(w, h, 7),
      bend: [0.13, 0.37],
      inside: deep(look, nth(cloths, tone + 1), 0.55),
      behind: (pen) => {
        pen.box(withAlpha(look.ink, 0.25), -1.1, -0.5, 2.3, 1.55, 0.1, 0);
        pen.box(plank, -1.08, -0.72, 2.16, 1.64, 0.03);
        for (const s of [-1, 1]) for (const t of [-1, 1]) pen.disc(deep(look, wood, 0.4), s * 1.03, t * 0.66 - 0.0, 0.018);
        pen.line(deep(look, plank, 0.35), 0.014, [-1.08, -0.64], [-0.98, -0.6]);
      },
      before: (pen) => {
        for (const y of [0.6, 0.79]) {
          pen.box(plank, -1.1, y, 2.2, 0.17, 0.02);
          for (const [x, dy] of [[-0.7, 0.05], [0.24, 0.1], [0.72, 0.05]]) pen.line(deep(look, plank, 0.2), 0.012, [x - 0.16, y + dy], [x + 0.16, y + dy + 0.01]);
          for (const s of [-1, 1]) pen.disc(deep(look, wood, 0.4), s * 1.02, y + 0.085, 0.02);
        }
        // A stencil of a pear
        pen.at(0, 0.79, 0.15, (p) => {
          p.ball(look.pale, 0, 0, 1.35, 1.15);
          p.line(wood, 0.12, [0, -0.5], [0.12, -0.86]);
          p.blob(gold, [[0, -0.66], [0.24, -0.46], [0.32, -0.08], [0.62, 0.34], [0.4, 0.74], [0, 0.82], [-0.4, 0.74], [-0.62, 0.34], [-0.32, -0.08], [-0.24, -0.46]]);
          p.blob(green, [[0.12, -0.66], [0.34, -0.9], [0.7, -0.84], [0.44, -0.6]]);
        }, 0, false, 0.08);
      },
    };
  },
  // Armchair
  ({ look, cloths, wood }, tone) => {
    const cloth = nth(cloths, tone + 2);
    const other = light(look, cloth, 0.3);
    const dots = (pen: Pen, x0: number, y0: number, x1: number, y1: number) => {
      for (let j = 0; y0 + j * 0.13 < y1; j++) for (let i = 0; x0 + i * 0.16 + (j % 2) * 0.08 < x1; i++) pen.disc(other, x0 + i * 0.16 + (j % 2) * 0.08, y0 + j * 0.13, 0.024);
    };
    return {
      edge: ovalEdge(0.82, 0.72, 4),
      bend: [0.6, 0.9],
      inside: deep(look, cloth, 0.5),
      behind: (pen) => {
        pen.ball(withAlpha(look.ink, 0.25), 0, 0.98, 1.24, 0.16, 0, 0);
        for (const s of [-1, 1]) pen.limb(wood, [[s * 0.86, 0.86], [s * 0.94, 1.05]], [0.06, 0.04]);
        const back = (c: Ctx) => traceSmooth(c, [[-0.92, 0.5], [-1.0, -0.4], [-0.82, -0.86], [-0.3, -0.92], [0, -0.98], [0.3, -0.92], [0.82, -0.86], [1.0, -0.4], [0.92, 0.5]]);
        pen.form(cloth, back);
        pen.clip(back, () => dots(pen, -1, -0.92, 1, -0.4));
      },
      before: (pen) => {
        const apron = (c: Ctx) => c.roundRect(-0.86, 0.6, 1.72, 0.34, 0.07);
        pen.form(cloth, apron);
        pen.clip(apron, () => dots(pen, -0.84, 0.68, 0.86, 0.94));
        pen.line(deep(look, cloth, 0.5), 0.014, [-0.8, 0.88], [0.8, 0.88]);
        for (const s of [-1, 1]) {
          const arm = (c: Ctx) => c.roundRect(s * 0.96 - 0.17, 0.06, 0.34, 0.9, [0.17, 0.17, 0.04, 0.04]);
          pen.form(cloth, arm);
          pen.clip(arm, () => dots(pen, s * 0.96 - 0.14, 0.42, s * 0.96 + 0.18, 0.96));
          pen.ball(other, s * 0.96, 0.23, 0.12);
          pen.arc(deep(look, cloth, 0.4), 0.014, s * 0.96, 0.23, 0.06, 0.4, 5.2);
          for (const a of [0.5, 1.6, 2.7]) pen.disc(deep(look, cloth, 0.4), ...polar(0.145, a, s * 0.96, 0.23), 0.012);
        }
      },
    };
  },
  // Tin tub
  ({ look, blue, cloths }, tone) => {
    const tin = lerpColor(lerpColor(look.ink, look.pale, 0.72), blue, 0.14);
    return {
      edge: ovalEdge(0.92, 0.66),
      bend: [0.52, 0.98],
      inside: deep(look, nth(cloths, tone + 3), 0.55),
      behind: (pen) => {
        pen.ball(withAlpha(look.ink, 0.25), 0, 0.34, 1.12, 0.72, 0, 0);
        const wall = (c: Ctx) => {
          c.moveTo(-1.02, 0);
          c.bezierCurveTo(-0.98, 0.5, -0.92, 1.0, 0, 1.0);
          c.bezierCurveTo(0.92, 1.0, 0.98, 0.5, 1.02, 0);
          c.closePath();
        };
        pen.form(tin, wall);
        pen.clip(wall, () => {
          for (const dy of [0.12, 0.2]) pen.stroke(deep(look, tin, 0.3), 0.018, (c) => c.ellipse(0, dy, 1.0, 0.72, 0, 0.1, Math.PI - 0.1));
          pen.facet(light(look, tin, 0.6), [-0.66, 0.4], [-0.5, 0.4], [-0.42, 1], [-0.56, 1]);
          pen.facet(deep(look, tin, 0.16), [0.6, 0.3], [1.1, 0.1], [1, 1], [0.5, 1]);
        });
        pen.ball(light(look, tin, 0.4), 0, 0, 1.02, 0.75);
      },
      before: (pen) => {
        for (const s of [-1, 1]) {
          pen.stroke(deep(look, tin, 0.7), 0.085, (c) => c.arc(s * 1.0, 0.16, 0.12, s > 0 ? -1.4 : Math.PI - 1.7, s > 0 ? 1.7 : Math.PI + 1.4));
          pen.stroke(tin, 0.05, (c) => c.arc(s * 1.0, 0.16, 0.12, s > 0 ? -1.4 : Math.PI - 1.7, s > 0 ? 1.7 : Math.PI + 1.4));
        }
      },
    };
  },
  // Suitcase that should have been packed
  ({ look, cloths, gold }, tone) => {
    const skin = nth(cloths, tone + 1);
    const lining = nth(cloths, tone + 2);
    return {
      edge: ovalEdge(0.98, 0.56, 8),
      bend: [0.14, 0.36],
      inside: deep(look, lining, 0.5),
      behind: (pen) => {
        pen.box(withAlpha(look.ink, 0.25), -1.08, -0.4, 2.26, 1.36, 0.14, 0);
        const lid = (c: Ctx) => c.roundRect(-1.06, -1.02, 2.12, 0.62, [0.14, 0.14, 0, 0]);
        pen.form(skin, lid);
        pen.box(lining, -0.96, -0.93, 1.92, 0.6, [0.08, 0.08, 0, 0], 0.014);
        for (let i = 0; i < 10; i++) pen.line(light(look, lining, 0.4), 0.02, [-0.86 + i * 0.19, -0.9], [-0.86 + i * 0.19, -0.5]);
        pen.box(skin, -1.08, -0.62, 2.16, 1.42, 0.1);
      },
      before: (pen) => {
        pen.box(skin, -1.08, 0.54, 2.16, 0.3, [0.02, 0.02, 0.12, 0.12]);
        for (const s of [-1, 1]) {
          pen.box(gold, s * 0.52 - 0.06, 0.5, 0.12, 0.17, 0.02);
          pen.box(deep(look, skin, 0.35), s * 0.98 - 0.12, 0.54, 0.24, 0.3, 0.03);
        }
        pen.stroke(look.ink, 0.075, (c) => c.roundRect(-0.2, 0.68, 0.4, 0.11, 0.05));
        pen.stroke(gold, 0.04, (c) => c.roundRect(-0.2, 0.68, 0.4, 0.11, 0.05));
      },
    };
  },
];

/** What lies about between the beds */
const TOYS: readonly ((pen: Pen, nursery: Nursery, own: readonly number[], breeds: readonly Breed[]) => void)[] = [
  (pen, { red, blue, look }) => { // Ball
    pen.disc(withAlpha(look.ink, 0.22), 0.04, 0.2, 0.22, 0.07);
    pen.ball(red, 0, 0, 0.21);
    pen.clip((c) => c.arc(0, 0, 0.21, 0, TAU), () => pen.stroke(look.pale, 0.07, (c) => c.ellipse(0, -0.02, 0.24, 0.08, -0.5, 0, TAU)));
    pen.disc(blue, 0.02, 0.0, 0.035);
  },
  (pen, { look }) => bone(pen, look.pale, 0, 0, 0.3, 0.5),
  (pen, { blue, look, wood }) => { // Bowl with a bit left
    pen.disc(withAlpha(look.ink, 0.22), 0.03, 0.14, 0.33, 0.12);
    pen.form(blue, (c) => {
      c.moveTo(-0.24, -0.06);
      c.lineTo(-0.32, 0.15);
      c.quadraticCurveTo(0, 0.24, 0.32, 0.15);
      c.lineTo(0.24, -0.06);
      c.closePath();
    });
    pen.ball(light(look, blue, 0.4), 0, -0.06, 0.25, 0.09);
    for (const [x, y] of [[-0.1, -0.07], [0.0, -0.04], [0.1, -0.08], [0.03, -0.1], [-0.03, -0.09]]) pen.ball(wood, x, y, 0.04, 0.03, 0, 0.012);
    bone(pen, look.pale, 0, 0.1, 0.12);
  },
  (pen, { red, gold }) => pen.at(0, 0, 0.26, (p) => slipper(p, red, gold), 0.5),
  (pen, { gold, red, look }) => { // A duck that squeaks
    pen.disc(withAlpha(look.ink, 0.22), 0, 0.12, 0.22, 0.07);
    bird(pen, gold, red, 0, 0, 0.26);
  },
  (pen, { blue, pink, look }) => { // Rope with knots
    const way: Dot[] = [[-0.3, 0.06], [-0.1, -0.08], [0.1, 0.06], [0.32, -0.04]];
    pen.curve(deep(look, blue, 0.7), 0.11, way);
    pen.curve(blue, 0.075, way);
    for (const [x, y] of [way[0], way[3]]) {
      for (const a of [-0.5, 0, 0.5]) pen.line(pink, 0.03, [x, y], polar(0.14, a + (x < 0 ? Math.PI : 0), x, y));
      pen.ball(pink, x, y, 0.07);
    }
  },
  (pen, nursery, own, breeds) => { // Wants to get in as well
    const { look } = nursery;
    const breed = nth(breeds, own[0] * breeds.length);
    pen.disc(withAlpha(look.ink, 0.22), 0, 0.26, 0.3, 0.08);
    tail(pen, breed, 0.2, 0.12, 0.26, -0.9, -1);
    const body: Dot[] = [[0, -0.12], [0.18, -0.02], [0.26, 0.2], [0.14, 0.28], [-0.14, 0.28], [-0.26, 0.2], [-0.18, -0.02]];
    pen.blob(breed.coat, body);
    pen.clip((c) => traceSmooth(c, body), () => coatMarks(pen, breed, 0.26, 0.26, own));
    for (const s of [-1, 1]) paw(pen, s * 0.08, 0.27, 0.07, breed.marks === 'socks' ? breed.mark : breed.coat);
    pen.at(0, -0.2, 0.2, (head) => puppyHead(head, breed, own[1] < 0.5 ? 'awake' : 'happy', own[2] < 0.5 ? -1 : 1), (own[3] - 0.5) * 0.5, false, 0.12);
  },
];

const ACROSS = 2.5;
const DOWN = 1.98;

// scheme-mode: semantic
export const puppyBasketHeap: PatternGenerator = {
  name: 'puppy-basket-heap',
  displayName: 'Puppy Basket Heap',
  description:
    'Baskets, crates and armchairs so full of sleeping puppies that nobody knows whose ear it is. Long ones lie round the edge, one is upside down, one has stolen a slipper, and one is a cat with borrowed ears.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'puppySize');
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const mischief = getParam(options, paramDefs, 'mischief');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 62);
    const scene = rolls(forkRand(rand), 8);
    const heapAt = forkPlaces(rand);
    const toyAt = forkPlaces(rand);
    const plankAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);
    const cloths = [at(210, 0.46), at(4, 0.52), at(150, 0.46), at(45, 0.72), at(285, 0.44)];
    const nursery: Nursery = { look, red: at(4, 0.52), blue: at(212, 0.48), gold: at(46, 0.74), green: at(100, 0.6), pink: at(345, 0.72), wood: at(24, 0.38), wicker: at(34, 0.6), cloths };
    const breeds = breedsOf(look);

    // Floor boards
    const board = night ? toned(look, lerpColor(bg, at(24, 0.4), 0.45), 0.16) : lerpColor(lerpColor(bg, pale, 0.3), at(28, 0.66), single ? 0.2 : 0.34);
    const seam = deep(look, board, night ? 0.45 : 0.24);
    const [slideX, slideY] = [(scene[0] - 0.5) * ACROSS, (scene[1] - 0.5) * DOWN];
    pen.flat(board, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const deal = 0.36;
    for (let j = Math.floor((-halfY - slideY) / deal) - 1; j * deal + slideY < halfY + 0.1; j++) {
      const y = j * deal + slideY;
      const [shift, tint] = rolls(plankAt(j), 2);
      for (let i = Math.floor((-halfX - shift * 3) / 3) - 1; i * 3 + shift * 3 < halfX; i++) {
        const x = (i + shift) * 3;
        pen.flat(lerpColor(board, wrapIndex(i + j, 2) ? pale : ink, 0.03 + tint * 0.05), x, y, 3, deal);
        pen.line(seam, 0.012, [x, y], [x, y + deal]);
        for (const k of [0.1, 0.26]) pen.disc(seam, x + 0.05, y + k, 0.012);
        pen.curve(seam, 0.008, [[x + 0.6, y + 0.2], [x + 1.2, y + 0.12], [x + 2, y + 0.22]]);
      }
      pen.line(seam, 0.014, [-halfX - 0.1, y], [halfX + 0.1, y]);
    }

    const [first, last] = [Math.floor((-halfY - slideY) / DOWN) - 1, Math.ceil((halfY - slideY) / DOWN) + 1];
    for (let row = first; row <= last; row++) {
      const shift = slideX + wrapIndex(row, 2) * ACROSS * 0.5;
      const cols = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      // Things in the gaps above this row
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(toyAt(row, col), 6);
        const [x, y] = [shift + (col + 0.5) * ACROSS, row * DOWN + slideY + 0.5];
        if (Math.abs(x) > halfX + 0.5 || Math.abs(y) > halfY + 0.6) continue;
        pen.at(x, y + (own[4] - 0.5) * 0.1, 1, (p) => nth(TOYS, row * 3 + col * 2 + scene[2] * 7)(p, nursery, own, breeds));
        const [bx, by] = [x + (own[5] - 0.5) * 0.12, y - 1.12];
        if (own[2] < 0.7) pen.at(bx, by, 0.8, (p) => nth(TOYS, row * 5 + col * 4 + 3 + scene[2] * 7)(p, nursery, own, breeds));
      }
      for (let col = cols[0]; col <= cols[1]; col++) {
        const [x, y] = [shift + col * ACROSS, row * DOWN + slideY];
        if (Math.abs(x) > halfX + 1.4 || Math.abs(y) > halfY + 1.3) continue;
        const heap = heapAt(row, col);
        const [turn, tone] = rolls(heap, 2);
        const kind = wrapIndex(col * 2 + row + Math.floor(scene[3] * 5), 5);
        const tub = TUBS[kind](nursery, Math.floor(tone * 5) + col);
        pen.at(x, y, 1, (p) => drawHeap(p, tub, { nursery, breeds, size, squeeze, mischief, index: col * 4 + row * 7 + Math.floor(scene[4] * 14), rand: heap }), kind === 2 ? 0 : (turn - 0.5) * 0.12);
      }
    }
    ctx.restore();
  },
};
