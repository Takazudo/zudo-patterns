import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roverSize', label: 'Rover Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tracks', label: 'Tracks (first visit to criss-cross)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'craters', label: 'Craters', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
}

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

interface Colors {
  ground: string;
  lit: string;
  shade: string;
  groove: string;
  tread: string;
  dark: string;
  white: string;
  glass: string;
  yellow: string;
  red: string;
  blue: string;
  green: string;
  violet: string;
  metal: string;
  paints: readonly string[];
}

// ── Tracks. Two wheels leave two grooves with a tread, the light comes from the upper left. ─────────

type Spot = [number, number, number];
const along = (points: readonly Dot[], steps = 9): Spot[] => sampleLimb(points, points.map(() => 0), steps);

/** Wheels cannot turn on the spot: even steps, then the corners are worn round */
function driven(spots: readonly Spot[], step = 0.036): Spot[] {
  let even: Spot[] = [];
  let rest = 0;
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; rest < far; rest += step) even.push([mix(a[0], b[0], rest / far), mix(a[1], b[1], rest / far), 0]);
    rest -= far;
  }
  for (let pass = 0; pass < 9; pass++) even = even.map((spot, i): Spot => (i && i < even.length - 1 ? [(even[i - 1][0] + spot[0] * 2 + even[i + 1][0]) / 4, (even[i - 1][1] + spot[1] * 2 + even[i + 1][1]) / 4, 0] : spot));
  return even;
}

function track(p: Pen, c: Colors, spots: readonly Spot[], gauge = 0.085, depth = 1) {
  const { ctx } = p;
  const last = spots.length - 1;
  const sides = [-1, 1].map((side) => spots.map(([x, y], i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [x - Math.sin(turn) * gauge * side, y + Math.cos(turn) * gauge * side];
  }));
  ctx.save();
  ctx.lineJoin = 'bevel';
  ctx.lineCap = 'butt';
  const pass = (color: string, width: number, shift: number, dash?: readonly number[]) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / p.pixel);
    ctx.setLineDash(dash ? [...dash] : []);
    for (const side of sides) {
      ctx.beginPath();
      for (const [x, y] of side) ctx.lineTo(x + shift, y + shift);
      ctx.stroke();
    }
  };
  pass(lerpColor(c.ground, c.lit, depth), 0.062, 0.012);
  pass(lerpColor(c.ground, c.groove, depth), 0.062, 0);
  if (p.pixel > 46) pass(lerpColor(c.ground, c.tread, depth), 0.05, 0, [0.02, 0.026]);
  ctx.restore();
}

// ── Rovers from above, 1 long, they drive to the right. The camera head looks around. ─────────

interface Build {
  paint: string;
  trim: string;
  kind: number;
  look: 'open' | 'closed' | 'happy' | 'wide';
}

function rover(p: Pen, c: Colors, { paint, trim, kind, look }: Build, arm?: Dot, headTurn = 0) {
  const wheels = kind === 1 ? [-0.32, 0.3] : [-0.4, -0.02, 0.34];
  for (const side of [-1, 1]) {
    for (const x of wheels) p.line(c.metal, 0.05, [x * 0.6, side * 0.16], [x, side * 0.34]);
    if (kind === 3) { p.box(c.dark, -0.48, side * 0.36 - 0.09, 0.9, 0.18, 0.09); for (let k = 0; k < 8; k++) p.line(c.metal, 0.024, [-0.4 + k * 0.105, side * 0.36 - 0.07], [-0.4 + k * 0.105, side * 0.36 + 0.07]); }
    else for (const x of wheels) { p.box(c.dark, x - 0.12, side * 0.36 - 0.075, 0.24, 0.15, 0.04); for (const dx of [-0.06, 0, 0.06]) p.line(c.metal, 0.02, [x + dx, side * 0.36 - 0.055], [x + dx, side * 0.36 + 0.055]); }
  }
  if (kind === 0) { // Wings that drink the sun
    for (const side of [-1, 1]) {
      p.poly(c.glass, [[-0.3, side * 0.2], [0.1, side * 0.2], [0.04, side * 0.62], [-0.38, side * 0.62]]);
      for (const t of [0.33, 0.66]) p.line(c.white, 0.016, [mix(-0.3, -0.38, t), side * mix(0.2, 0.62, t)], [mix(0.1, 0.04, t), side * mix(0.2, 0.62, t)]);
      p.line(c.white, 0.016, [-0.1, side * 0.2], [-0.17, side * 0.62]);
    }
  }
  if (kind === 1) p.ball(paint, -0.06, 0, 0.38, 0.27);
  else p.box(paint, -0.42, -0.24, 0.72, 0.48, kind === 2 ? 0.16 : 0.06);
  if (kind === 1) { p.ball(c.glass, -0.1, 0, 0.19, 0.16); p.disc(withAlpha(c.white, 0.7), -0.15, -0.05, 0.05, 0.035); }
  else if (kind === 2) { p.box(c.metal, -0.56, -0.11, 0.16, 0.22, 0.03); for (let k = 0; k < 3; k++) p.line(c.dark, 0.02, [-0.54 + k * 0.045, -0.09], [-0.54 + k * 0.045, 0.09]); for (let k = 0; k < 3; k++) p.facet(trim, [-0.34 + k * 0.17, 0.17], [-0.17 + k * 0.17, 0.17], [-0.255 + k * 0.17, -0.02]); }
  else if (kind === 3) { p.flat(trim, -0.34, -0.06, 0.5, 0.12); p.ball(c.white, -0.26, -0.02, 0.15, 0.15); p.line(c.metal, 0.03, [-0.26, -0.02], [-0.16, 0.05]); p.disc(c.red, -0.15, 0.06, 0.03); }
  else { for (let k = 0; k < 3; k++) p.flat(k % 2 ? c.white : trim, -0.36 + k * 0.17, -0.17, 0.13, 0.34, 0.02); }
  p.line(c.metal, 0.024, [-0.38, 0.18], [-0.62, 0.34]);
  p.disc(c.red, -0.63, 0.35, 0.04);
  if (arm) { const joint = elbow([0.24, 0.14], arm, 0.3, 0.3, 1); p.line(c.metal, 0.055, [0.24, 0.14], joint, arm); p.ball(trim, joint[0], joint[1], 0.045); for (const s of [-1, 1]) p.line(c.dark, 0.035, arm, [arm[0] + 0.09, arm[1] + s * 0.06]); }
  // The head has two big lenses and an opinion
  p.at(0.3, 0, 1, (h) => {
    h.box(c.white, -0.12, -0.25, 0.28, 0.5, 0.07);
    for (const s of [-1, 1]) {
      h.ball(c.dark, 0.05, s * 0.12, 0.1);
      if (look === 'closed') h.line(c.white, 0.03, [0.05, s * 0.12 - 0.06], [0.05, s * 0.12 + 0.06]);
      else if (look === 'happy') h.arc(c.white, 0.032, 0.02, s * 0.12, 0.055, -1.2, 1.2);
      else { h.disc(c.glass, 0.06, s * 0.12, look === 'wide' ? 0.07 : 0.06); h.disc(c.dark, 0.08, s * 0.12, 0.035); h.disc(c.white, 0.055, s * 0.12 - 0.025, 0.018); }
    }
  }, headTurn);
}
const stone = (p: Pen, c: Colors, color: string, x: number, y: number, r: number) => { p.disc(c.shade, x + r * 0.45, y + r * 0.45, r * 1.05, r * 0.9); p.ball(color, x, y, r, r * 0.92, 0, 0.012); p.disc(withAlpha(c.white, 0.55), x - r * 0.3, y - r * 0.35, r * 0.28, r * 0.2); };
const heartAt = (p: Pen, color: string, x: number, y: number, s: number) => p.form(color, (g) => { g.moveTo(x, y + s); g.bezierCurveTo(x - s * 1.9, y - s * 0.4, x - s * 0.8, y - s * 1.5, x, y - s * 0.4); g.bezierCurveTo(x + s * 0.8, y - s * 1.5, x + s * 1.9, y - s * 0.4, x, y + s); }, 0.012);

// ── What a rover does instead of its work. Every story starts on the main road at (-1.1, 0.86). ─────────

interface Story {
  path: readonly Dot[];
  look: Build['look'];
  arm?: Dot;
  before?: (p: Pen, c: Colors) => void;
  after?: (p: Pen, c: Colors, builds: readonly Build[]) => void;
}

const START: readonly Dot[] = [[-1.25, 0.88], [-0.98, 0.84]];
const turns = (n: number, draw: (t: number) => Dot): Dot[] => Array.from({ length: n + 1 }, (_, i) => draw(i / n));
const corners = (points: readonly Dot[]): Dot[] => points.flatMap((spot, i): Dot[] => { const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]]; const near2 = (to: Dot): Dot => { const far = Math.hypot(to[0] - spot[0], to[1] - spot[1]); return far < 0.01 ? spot : between(spot, to, Math.min(0.45, 0.1 / far)); }; return i && i < points.length - 1 ? [near2(a), near2(b)] : [spot]; });

const STORIES: readonly Story[] = [
  { // A heart, for nobody in particular
    path: [...START, [-0.5, 0.78], [-0.06, 0.52], [-0.5, 0.1], [-0.76, -0.28], [-0.66, -0.66], [-0.32, -0.74], [-0.02, -0.42], [0.28, -0.74], [0.64, -0.66], [0.74, -0.28], [0.48, 0.1], [0.06, 0.5], [0.32, 0.72], [0.62, 0.7]],
    look: 'happy',
  },
  { // Loops, because they are there
    path: [...START, ...turns(44, (t): Dot => [-0.74 + t * 1.42 - Math.sin(t * TAU * 4) * 0.25, 0.02 + Math.cos(t * TAU * 4) * 0.36 + (1 - t) * 0.12 - t * 0.2]), [0.86, 0.18]],
    look: 'wide',
  },
  { // A map of home
    path: corners([...START, [-0.7, 0.62], [-0.7, -0.14], [-0.86, -0.14], [-0.14, -0.78], [0.58, -0.14], [0.42, -0.14], [0.42, 0.56], [0.02, 0.56], [0.02, 0.12], [-0.32, 0.12], [-0.32, 0.62], [0.7, 0.72]]),
    look: 'open',
    before: (p, c) => { p.arc(c.groove, 0.03, 0.86, -0.72, 0.14, 0, TAU); for (let k = 0; k < 8; k++) p.line(c.groove, 0.03, polar(0.2, k * 0.785, 0.86, -0.72), polar(0.28, k * 0.785, 0.86, -0.72)); },
  },
  { // Round stones, sorted by colour
    path: [...START, [-0.56, 0.72], [-0.1, 0.66], [0.36, 0.7], [0.62, 0.42], [0.48, 0.12], [0.3, -0.02]],
    look: 'open', arm: [0.62, 0.26],
    before: (p, c) => { [c.blue, c.yellow, c.green, c.violet].forEach((color, row) => { for (let k = 0; k < 5 - (row % 2); k++) stone(p, c, color, -0.82 + k * 0.21 + (row % 2) * 0.1, -0.72 + row * 0.27, 0.075 + ((k * 3 + row) % 3) * 0.008); }); stone(p, c, c.yellow, 0.72, -0.5, 0.08); stone(p, c, c.blue, 0.86, -0.2, 0.07); },
  },
  { // It will pass
    path: [...START, [-0.6, 0.66], [-0.34, 0.28], [-0.42, -0.06], [-0.3, -0.22]],
    look: 'closed',
    after: (p, c) => {
      for (const [x, y, r] of [[0.32, -0.34, 0.34], [0.66, -0.08, 0.36], [0.24, 0.14, 0.27], [0.8, -0.5, 0.26], [0.62, 0.32, 0.22]]) p.disc(withAlpha(c.lit, 0.62), x, y, r, r * 0.82);
      for (const [r, a] of [[0.2, 0], [0.34, 1.4], [0.47, 2.7]]) p.stroke(c.groove, 0.026, (g) => g.ellipse(0.52, -0.1, r, r * 0.8, 0.2, a, a + 4.2));
      for (let k = 0; k < 9; k++) p.disc(c.groove, ...polar(0.3 + (k % 3) * 0.13, k * 0.9, 0.52, -0.1), 0.017);
    },
  },
  { // Two have met
    path: [...START, [-0.62, 0.6], [-0.8, 0.1], [-0.62, -0.42], [-0.26, -0.56], [-0.02, -0.34], [-0.1, -0.12], [-0.22, -0.08]],
    look: 'happy',
    before: (p, c) => track(p, c, driven(along([[1.25, -0.9], [0.92, -0.7], [0.96, -0.1], [0.9, 0.3], [0.5, 0.44], [0.3, 0.2], [0.36, -0.06], [0.5, -0.08]]))),
    after: (p, c, builds) => { p.at(0.5, -0.08, 0.5, (q) => rover(q, c, { ...builds[1], look: 'happy' }), Math.PI); heartAt(p, c.red, 0.13, -0.42, 0.09); heartAt(p, c.white, 0.32, -0.62, 0.055); },
  },
  { // That dark one always does the same
    path: [...START, [-0.5, 0.7], [-0.2, 0.34], [-0.56, 0.02], [-0.72, -0.4], [-0.4, -0.72], [-0.02, -0.56], [0.0, -0.3], [-0.12, -0.12]],
    look: 'wide',
    before: (p, c) => { // A rabbit, made with two arms
      p.blob(c.shade, [[0.0, 0.02], [0.3, -0.12], [0.56, 0.06], [0.72, 0.36], [0.5, 0.6], [0.2, 0.46], [0.0, 0.26]], 0);
      p.ball(c.shade, 0.74, 0.42, 0.2, 0.17, 0.4, 0);
      p.ball(c.shade, 0.92, 0.18, 0.055, 0.2, 0.7, 0);
      p.ball(c.shade, 0.8, 0.12, 0.055, 0.2, 0.35, 0);
      p.disc(c.lit, 0.78, 0.38, 0.026);
      p.ball(c.shade, 0.2, 0.5, 0.09, 0.09, 0, 0);
    },
    after: (p, c) => { for (const [x, y] of [[0.26, -0.38], [0.36, -0.28], [0.18, -0.46]]) p.line(c.white, 0.022, [x, y], [x + 0.07, y - 0.08]); },
  },
  { // A star with five points in one go
    path: corners([...START, ...turns(5, (t): Dot => polar(0.76, Math.PI / 2 + 0.63 + t * 5 * (TAU * 0.4), 0, -0.08)), [-0.1, 0.72], [0.4, 0.74]]),
    look: 'happy',
  },
  { // Round and round
    path: [...START, ...turns(40, (t): Dot => polar(0.84 - t * 0.68, 2.2 + t * TAU * 3.1, 0.04, -0.04))],
    look: 'closed',
    after: (p, c) => { for (let k = 0; k < 3; k++) p.arc(c.white, 0.02, 0.24 + k * 0.09, -0.3 - k * 0.11, 0.028 + k * 0.012, 0, TAU); },
  },
  { // The first flower here
    path: [...START, [-0.4, 0.7], ...turns(50, (t): Dot => { const a = 1.9 + t * TAU; return polar(0.42 + 0.36 * Math.cos(t * TAU * 5 + Math.PI), a, 0.02, -0.1); }), [0.2, 0.66], [0.62, 0.72]],
    look: 'happy',
    after: (p, c) => { p.arc(c.groove, 0.03, 0.02, -0.1, 0.05, 0, TAU); },
  },
  { // Something round came down from space
    path: [...START, [-0.62, 0.5], [-0.2, 0.56], [0.16, 0.3], [-0.24, 0.02], [-0.66, -0.1], [-0.6, -0.5], [-0.2, -0.56], [0.06, -0.4]],
    look: 'wide', arm: [0.62, 0.2],
    before: (p, c) => { p.line(c.groove, 0.03, [0.96, -0.92], [0.74, -0.52]); p.disc(c.shade, 0.72, -0.3, 0.27, 0.23); p.ball(c.red, 0.64, -0.38, 0.23); for (const [k, color] of [c.white, c.yellow, c.blue].entries()) p.form(color, (g) => { g.moveTo(0.64, -0.38); g.arc(0.64, -0.38, 0.225, k * 2.09 + 0.3, k * 2.09 + 1.35); g.closePath(); }, 0); p.ball(c.white, 0.64, -0.38, 0.05, 0.05, 0, 0.01); },
  },
  { // A portrait with flag
    path: [...START, [-0.7, 0.4], [-0.4, -0.1], [0.0, -0.3], [0.4, -0.06], [0.36, 0.34], [0.0, 0.44], [-0.2, 0.2], [-0.04, 0.06]],
    look: 'happy',
    before: (p, c) => { p.line(c.shade, 0.05, [0.72, -0.3], [1.0, -0.06]); p.line(c.metal, 0.035, [0.72, -0.3], [0.72, -0.86]); p.form(c.yellow, (g) => { g.moveTo(0.72, -0.86); g.bezierCurveTo(0.84, -0.94, 0.94, -0.78, 1.1, -0.86); g.lineTo(1.1, -0.6); g.bezierCurveTo(0.94, -0.52, 0.84, -0.68, 0.72, -0.6); g.closePath(); }); p.disc(c.red, 0.9, -0.73, 0.06); p.ball(c.metal, 0.62, 0.0, 0.06); p.box(c.dark, 0.54, -0.1, 0.16, 0.12, 0.02); p.disc(c.glass, 0.58, -0.04, 0.03); },
  },
];

export const roverRedPlanetTracks: PatternGenerator = {
  name: 'rover-red-planet-tracks',
  displayName: 'Rover Red Planet Tracks',
  description:
    'Small rovers explore a red planet and are easily distracted: their tracks draw loops, a heart and a map of home. One sorts round stones by colour, one waits for a dust cloud to pass, two have met, and one plays with its own shadow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const visits = getParam(options, paramDefs, 'tracks');
    const craters = getParam(options, paramDefs, 'craters');
    const roverSize = getParam(options, paramDefs, 'roverSize');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.222, 66) * roverSize;
    const [slideX, slideY, first, wave] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const craterAt = forkPlaces(rand);
    const pebbleAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);

    const ground = single ? lerpColor(ink, pale, night ? 0.14 : 0.74) : night ? lerpColor(near(look, 8, 0.36), ink, 0.12) : lerpColor(near(look, 12, 0.6), near(look, 26, 0.66), 0.35);
    const c: Colors = {
      ground,
      lit: single ? lerpColor(ground, pale, night ? 0.3 : 0.5) : lerpColor(ground, near(look, 40, 0.86), night ? 0.32 : 0.5),
      shade: single ? lerpColor(ground, ink, 0.4) : lerpColor(ground, lerpColor(near(look, 330, 0.24), ink, 0.4), night ? 0.55 : 0.42),
      groove: single && night ? lerpColor(ink, pale, 0.66) : lerpColor(ground, single ? ink : lerpColor(near(look, 350, 0.26), ink, 0.45), night ? 0.72 : 0.6),
      tread: lerpColor(ground, single ? ink : lerpColor(near(look, 350, 0.2), ink, 0.6), night ? 0.95 : 0.86),
      dark: lerpColor(ink, pale, 0.05),
      white: pale,
      glass: near(look, 205, 0.6),
      yellow: near(look, 46, 0.82),
      red: near(look, 6, night ? 0.6 : 0.44),
      blue: near(look, 214, 0.4),
      green: near(look, 150, 0.46),
      violet: near(look, 290, 0.4),
      metal: lerpColor(ink, pale, 0.62),
      paints: [],
    };
    const paints = single ? [pale, lerpColor(ink, pale, 0.12), lerpColor(ink, pale, 0.88)] : [c.white, c.blue, c.yellow, c.green, near(look, 205, 0.7), c.violet];
    const buildOf = (serial: number, mood: Build['look']): Build => { const paint = paints[wrap(serial, paints.length)]; return { paint, trim: distinct(paint, [paints[wrap(serial * 2 + 1, paints.length)], c.red, c.white, c.dark], 110), kind: wrap(serial * 3 + Math.floor(first * 4), 4), look: mood }; };

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.018);

    const CELL = 2.6;
    const ROW = 2.32;
    const eachCell = (margin: number, draw: (x: number, y: number, row: number, k: number) => void, sx = CELL, sy = ROW, dx = 0, dy = 0) => {
      const [rows, cols] = [Math.ceil((halfY + margin) / sy) + 1, Math.ceil((halfX + margin) / sx) + 2];
      for (let row = -rows; row <= rows; row++) for (let k = -cols; k <= cols; k++) {
        const [x, y] = [(k + (wrap(row, 2) ? 0.5 : 0) + slideX + dx) * sx, (row + (slideY - 0.5) * 0.7 + dy) * sy];
        if (Math.abs(x) < halfX + margin && Math.abs(y) < halfY + margin) draw(x, y, row, k);
      }
    };
    // Wide patches of darker and lighter dust with a contour
    eachCell(3, (x, y, row, k) => {
      const own = rolls(landAt(row, k), 8);
      const color = lerpColor(ground, own[0] < 0.5 ? c.lit : c.shade, night ? 0.26 : 0.22);
      const spots = Array.from({ length: 9 }, (_, i): Dot => polar(0.9 + own[1 + (i % 6)] * 0.8, (i / 9) * TAU, x + own[6], y + own[7] * 0.6));
      pen.blob(color, spots, 0);
      pen.curve(lerpColor(ground, c.shade, 0.3), 0.012, spots.map(([sx, sy]): Dot => [mix(x + own[6], sx, 0.72), mix(y + own[7] * 0.6, sy, 0.72)]), true);
    }, 2.9, 2.2, 0.3, 0.4);
    // Dunes
    eachCell(1.3, (x, y, row, k) => {
      const own = rolls(landAt(row + 700, k), 4);
      if (own[0] > 0.5) return;
      for (let i = 0; i < 4; i++) {
        const [dx, dy] = [x + own[1] * 0.4 + (i % 2) * 0.16, y + i * 0.13 - 0.2];
        pen.form(lerpColor(ground, c.lit, 0.55), (g) => { g.moveTo(dx - 0.32, dy + 0.05); g.quadraticCurveTo(dx, dy - 0.13, dx + 0.32, dy + 0.05); g.quadraticCurveTo(dx, dy - 0.02, dx - 0.32, dy + 0.05); }, 0);
        pen.form(lerpColor(ground, c.shade, 0.6), (g) => { g.moveTo(dx - 0.32, dy + 0.05); g.quadraticCurveTo(dx, dy - 0.02, dx + 0.32, dy + 0.05); g.quadraticCurveTo(dx, dy + 0.06, dx - 0.32, dy + 0.05); }, 0);
      }
    }, 1.9, 1.5, 0.1, 0.2);
    // Dry valleys that once were rivers
    eachCell(2.1, (x, y, row, k) => {
      const own = rolls(landAt(row + 1400, k), 6);
      if (wrap(k + row * 2, 3)) return;
      const bed: Dot[] = Array.from({ length: 7 }, (_, i): Dot => [x - 1.2 + i * 0.4, y - 1.16 + Math.sin(i * 1.4 + own[0] * 6) * 0.13]);
      const widths = bed.map((_, i) => 0.03 + i * 0.011);
      const arms: Dot[][] = [[[bed[2][0], bed[2][1]], [bed[2][0] - 0.24, bed[2][1] - 0.2], [bed[2][0] - 0.5, bed[2][1] - 0.24]], [[bed[4][0], bed[4][1]], [bed[4][0] - 0.2, bed[4][1] + 0.18], [bed[4][0] - 0.44, bed[4][1] + 0.2]]];
      for (const [color, shift] of [[c.lit, 0.022], [c.shade, 0]] as const) {
        const moved = (points: readonly Dot[]) => points.map(([px, py]): Dot => [px + shift, py + shift]);
        pen.limb(color, moved(bed), widths, 0);
        for (const branch of arms) pen.limb(color, moved(branch), [0.04, 0.028, 0.01], 0);
      }
    });
    const crater = (x: number, y: number, r: number, bend: number) => {
      const ring = (scale: number, dx = 0, dy = 0): Dot[] => Array.from({ length: 12 }, (_, i) => polar(r * scale * (1 + Math.sin(i * 2.3 + bend * 9) * 0.045), (i / 12) * TAU, x + dx * r, y + dy * r));
      pen.blob(c.shade, ring(1.18, 0.07, 0.07), 0);
      pen.blob(c.lit, ring(1.14, -0.03, -0.03), 0);
      pen.blob(lerpColor(ground, c.lit, 0.3), ring(1.06, 0.01, 0.01), 0);
      pen.blob(c.groove, ring(0.88), 0.01);
      pen.blob(c.shade, ring(0.8, 0.07, 0.07), 0);
      pen.blob(lerpColor(ground, c.lit, 0.62), ring(0.68, 0.15, 0.15), 0);
      pen.blob(lerpColor(ground, c.shade, 0.32), ring(0.56, 0.1, 0.1), 0);
      for (let k = 0; k < 7; k++) { const a = k * 0.9 + bend * 4; pen.line(lerpColor(ground, c.lit, 0.55), 0.02, polar(r * 1.2, a, x, y), polar(r * (1.36 + (k % 3) * 0.1), a, x, y)); }
    };
    // Craters between the stories
    eachCell(2.2, (x, y, row, k) => {
      const own = rolls(craterAt(row, k), 5);
      if (own[0] < 0.08 + craters) crater(x + CELL / 2 + (own[1] - 0.5) * 0.1, y - 0.98 + (own[2] - 0.5) * 0.16, 0.2 + craters * 0.14 + own[3] * 0.1, own[4]);
    });
    eachCell(0.8, (x, y, row, k) => {
      const own = rolls(craterAt(row + 900, k), 4);
      if (own[0] < craters * 0.55) crater(x + own[1] * 0.6, y + own[2] * 0.4, 0.045 + own[3] * 0.06, own[1]);
    }, 0.95, 0.8, 0.2, 0.3);
    eachCell(0.5, (x, y, row, k) => {
      const own = rolls(pebbleAt(row, k), 4);
      const r = 0.012 + own[2] * 0.024;
      pen.disc(c.shade, x + own[0] * 0.4 + r * 0.7, y + own[1] * 0.3 + r * 0.7, r * 1.1, r * 0.9);
      pen.disc(lerpColor(ground, c.lit, 0.75), x + own[0] * 0.4, y + own[1] * 0.3, r);
    }, 0.46, 0.4);

    // Older visits, nearly blown away
    const [oldest, main] = [0.34, 0.8];
    eachCell(2.4, (x, y, row, k) => {
      const own = rolls(cellAt(row + 500, k), 6);
      for (let i = 0; i < 3; i++) if (visits * 3 > i + own[i] * 0.9) {
        const [a, d] = [own[3] * TAU + i * 2.1, own[4] * 0.6 - 0.3];
        track(pen, c, along([-1.5, -0.8, 0, 0.8, 1.5].map((s, n): Dot => [x + Math.cos(a) * s - Math.sin(a) * (d + Math.sin(n * 2 + own[5] * 6) * 0.24), y + Math.sin(a) * s + Math.cos(a) * (d + Math.sin(n * 2 + own[5] * 6) * 0.24)]), 8), 0.07, oldest);
      }
    });
    const road = (x: number, row: number) => Math.sin(x * 1.1 + row * 2 + wave * 9) * 0.07;
    const stories: (() => void)[] = [];
    eachCell(1.9, (x, y, row, k) => {
      const foot = y + 0.9;
      const lane = (shift: number) => along(Array.from({ length: 9 }, (_, i): Dot => { const px = x + (i / 8 - 0.5) * CELL; return [px, foot + road(px, row) + shift]; }), 5);
      track(pen, c, lane(0.05), 0.085, main);
      const own = rolls(cellAt(row, k), 4);
      const serial = wrap(k * 5 + row * 3 + Math.floor(first * 12), 24);
      const story = STORIES[serial % STORIES.length];
      stories.push(() => {
        const build = buildOf(k + row * 2, story.look);
        pen.at(x, y, 1, (p) => {
          story.before?.(p, c);
          const begin = road(x - 1.25, row);
          const spots = driven(along(story.path.map(([px, py], i): Dot => [px, py + (i < 2 ? begin + 0.05 : 0)]), story.path.length > 24 ? 3 : 8));
          track(p, c, spots);
          const [a, b] = [spots[spots.length - 4], spots[spots.length - 1]];
          const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
          p.disc(c.shade, b[0] + 0.07, b[1] + 0.07, 0.29, 0.24, heading);
          p.at(b[0], b[1], 0.54, (q) => rover(q, c, build, story.arm, (own[1] - 0.5) * 0.5), heading);
          story.after?.(p, c, [build, buildOf(k + row * 2 + 2, 'happy')]);
        });
        // And one that really is on its way to work
        if (story.path[story.path.length - 1][1] < 0.6 && own[2] < 0.85) { const px = x + 1.02; const slope = Math.atan2(road(px + 0.1, row) - road(px - 0.1, row), 0.2); const at = foot + road(px, row) + 0.05; pen.disc(c.shade, px + 0.06, at + 0.07, 0.26, 0.2, slope); pen.at(px, at, 0.48, (q) => rover(q, c, buildOf(k + row * 2 + 3, 'open')), slope); }
      });
    });
    for (const draw of stories) draw();
    ctx.restore();
  },
};
