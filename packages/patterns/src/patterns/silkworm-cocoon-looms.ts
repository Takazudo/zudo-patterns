import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wormSize', label: 'Worm Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'silk', label: 'Silk (short to long cloths)', min: 0.3, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mill', label: 'Mill (cocoons and spools)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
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
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 110 ? 7 : 4), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

/** Pixels per short side. Things shrink more slowly than the slider grows, so faces stay readable. */
const unitOf = (short: number, granularity: number, smallest: number) => Math.max(short / (granularity > 1 ? granularity ** 0.64 : granularity), Math.min(short, smallest));

// ── Cloth: `at(s, v)` is a place `s` along the band, `v` from -1 to 1 across it ─────────

interface Band {
  at: (s: number, v: number) => Dot;
  long: number;
  outline: Trace;
}

function bandOf(points: readonly Dot[], half: number, steps: number): Band {
  const spots = sampleLimb(points, [half], steps);
  const last = spots.length - 1;
  const sums = [0];
  for (let i = 1; i <= last; i++) sums.push(sums[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const across = spots.map((_, i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / far, -(b[0] - a[0]) / far];
  });
  const long = sums[last];
  const at = (s: number, v: number): Dot => {
    let i = 0;
    while (i < last - 1 && sums[i + 1] < s) i++;
    const t = (s - sums[i]) / (sums[i + 1] - sums[i] || 1);
    const [nx, ny] = between(across[i], across[i + 1], clamp(t));
    return [mix(spots[i][0], spots[i + 1][0], t) + nx * v * half, mix(spots[i][1], spots[i + 1][1], t) + ny * v * half];
  };
  const side = (v: number) => spots.map(([x, y], i): Dot => [x + across[i][0] * v * half, y + across[i][1] * v * half]);
  return { at, long, outline: polyOf([...side(1), ...side(-1).reverse()]) };
}

interface Weave {
  ground: string;
  line: string;
  spot: string;
  design: number;
}

const DESIGNS = 9;

/** Woven pattern on a band, `half` is its half width. Every repeat is about as long as the band is wide. */
function drawWeave(pen: Pen, { at, long }: Band, half: number, { ground, line, spot, design }: Weave) {
  const dark = deep(pen.look, ground, 0.3);
  const step = half * [1.9, 1.05, 1.7, 2, 1.3, 1.1, 1.1, 2.2, 1.6][design];
  const width = half * 0.2;
  for (let i = -1; i * step < long + step; i++) {
    const s = i * step;
    const mid = s + step / 2;
    const shape = (color: string, points: readonly Dot[]) => pen.facet(color, ...points.map(([ds, v]) => at(mid + ds * half, v)));
    if (design === 0) {
      shape(line, [[-0.95, 0], [0, -0.78], [0.95, 0], [0, 0.78]]);
      shape(ground, [[-0.6, 0], [0, -0.48], [0.6, 0], [0, 0.48]]);
      shape(spot, [[-0.3, 0], [0, -0.25], [0.3, 0], [0, 0.25]]);
      for (const v of [-1, 1]) shape(spot, [[0.7, v], [0.95, v * 0.72], [1.2, v]]);
    } else if (design === 1) shape(i % 2 ? line : spot, [[-0.5, -1], [0.15, 0], [-0.5, 1], [0, 1], [0.65, 0], [0, -1]]);
    else if (design === 2) {
      pen.line(dark, width * 0.6, at(s, 0), at(s + step, 0));
      for (const v of [-1, 1]) pen.form(v > 0 ? line : spot, blobOf(([[-0.5, 0], [-0.1, v * 0.62], [0.62, v * 0.78], [0.34, v * 0.2]] as Dot[]).map(([ds, dv]) => at(mid + ds * half, dv))), 0);
    } else if (design === 3) for (const [k, color] of [[0.82, line], [0.58, ground], [0.36, spot]] as const) pen.disc(color, ...at(mid, 0), half * k);
    else if (design === 4) {
      for (const [dv, color] of [[-0.5, line], [0.12, spot], [0.72, line]] as const) pen.line(color, width * 1.15, at(s, dv - 0.28), at(mid, dv + 0.28), at(s + step, dv - 0.28));
    } else if (design === 5) for (let k = 0; k < 3; k++) {
      if (wrapIndex(i + k, 2)) shape(k === 1 ? spot : line, [[-0.5, -1 + k * 0.667], [0.5, -1 + k * 0.667], [0.5, -0.333 + k * 0.667], [-0.5, -0.333 + k * 0.667]]);
      else pen.disc(k === 1 ? line : spot, ...at(mid, -0.667 + k * 0.667), half * 0.13);
    } else if (design === 6) for (const v of wrapIndex(i, 2) ? [-1, 0, 1] : [-0.5, 0.5]) {
      pen.disc(line, ...at(s, v), half * 0.5);
      pen.disc(ground, ...at(s, v), half * 0.36);
      pen.disc(spot, ...at(s, v), half * 0.2);
    } else if (design === 7) {
      // A moth with open wings
      for (const v of [-1, 1]) {
        pen.form(line, blobOf(([[0.1, v * 0.06], [-0.72, v * 0.46], [-0.5, v * 0.86], [0.12, v * 0.62]] as Dot[]).map(([ds, dv]) => at(mid + ds * half, dv))), 0);
        pen.form(spot, blobOf(([[0.1, v * 0.06], [0.2, v * 0.56], [0.66, v * 0.5], [0.52, v * 0.12]] as Dot[]).map(([ds, dv]) => at(mid + ds * half, dv))), 0);
        pen.disc(ground, ...at(mid - half * 0.42, v * 0.56), half * 0.12);
      }
      pen.line(dark, width, at(mid - half * 0.35, 0), at(mid + half * 0.4, 0));
    } else {
      for (const v of [-0.55, 0, 0.55]) pen.disc(v ? line : spot, ...at(mid + (v ? 0 : half * 0.62), v), half * 0.27);
      pen.line(dark, width * 0.6, at(s - half * 0.18, -0.9), at(s - half * 0.18, 0.9));
    }
  }
  // Selvedges
  for (const v of [-1, 1]) pen.stroke(line, half * 0.24, (c) => {
    for (let s = 0; s <= long + 0.001; s += long / 24) (s ? c.lineTo(...at(s, v)) : c.moveTo(...at(s, v)));
  });
}

function drawCloth(pen: Pen, points: readonly Dot[], half: number, weave: Weave, fringe = true) {
  const { look } = pen;
  const band = bandOf(points, half, pen.pixel > 200 ? 9 : pen.pixel > 110 ? 6 : 4);
  const { at, long, outline } = band;
  if (fringe) for (let k = 0; k < 7; k++) pen.line(k % 2 ? weave.line : weave.ground, half * 0.13, at(long, -0.9 + k * 0.3), at(long + half * 0.55, -0.94 + k * 0.313));
  pen.form(weave.ground, outline, pen.rim, deep(look, weave.ground, 0.6));
  pen.clip(outline, () => {
    drawWeave(pen, band, half, weave);
    // Satin: slanting lights that come back all along the band
    for (let s = half * 0.9; s < long + half * 2; s += half * 4.1) {
      const sheen = (from: number, wide: number) => polyOf([at(s + from * half, -1.1), at(s + (from + wide) * half, -1.1), at(s + (from + wide - 1) * half, 1.1), at(s + (from - 1) * half, 1.1)]);
      const fine = pen.pixel > 130;
      for (const [from, wide, alpha] of fine ? [[0, 0.62, 0.32], [0.86, 0.14, 0.32], [-0.22, 0.09, 0.3]] : [[0, 0.7, 0.34]]) pen.form(withAlpha(look.pale, alpha), sheen(from, wide), 0);
      for (const [from, wide] of fine ? [[2.05, 0.85], [1.8, 0.12], [3.05, 0.12]] : [[2, 0.95]]) pen.form(withAlpha(look.ink, 0.15), sheen(from, wide), 0);
    }
  });
}

// ── The workers: a worm is about 1 long, lying on y = 0 ─────────

interface Worm {
  /** Middle line from the tail to the head */
  path: readonly Dot[];
  /** Where the four small hands reach */
  hands?: readonly Dot[];
  mark: string;
  mood?: 'busy' | 'happy' | 'asleep';
  /** Drawn on the body before head and hands */
  dress?: () => void;
}

const LYING: readonly Dot[] = [[-0.62, -0.1], [-0.44, -0.125], [-0.24, -0.13], [-0.08, -0.17], [-0.03, -0.33], [0, -0.5], [0.04, -0.66]];

function drawWorm(pen: Pen, { path, hands = [], mark, mood = 'busy', dress }: Worm) {
  const { look } = pen;
  const skin = lerpColor(look.pale, look.night ? '#ffffff' : look.bg, look.night ? 0.15 : 0.1);
  const shade = lerpColor(skin, lerpColor(near(look, 230, 0.5), look.ink, 0.15), 0.42);
  const spots = sampleLimb(path, path.map((_, i) => [0.07, 0.108, 0.128, 0.132, 0.128, 0.122, 0.118, 0.115][Math.min(7, i)]), 2);
  // Feet under everything that lies
  spots.forEach(([x, y, r], i) => {
    if (i % 2 === 0 && i < 8 && y > -0.2) pen.ball(skin, x + 0.02, y + r * 0.86, 0.036, 0.042);
  });
  pen.form(skin, spots.map(([x, y, r], i) => ballOf(x, y, r * (i % 2 ? 0.985 : 1.03))));
  const last = spots.length - 1;
  for (let i = 0; i < last; i++) {
    const [[x, y, r], [x2, y2]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(y2 - y, x2 - x);
    const [mx, my] = [(x + x2) / 2, (y + y2) / 2];
    // The belly side is in shadow
    const [px, py] = [Math.cos(a + Math.PI / 2), Math.sin(a + Math.PI / 2)];
    pen.curve(shade, 0.02, [[mx - px * r * 0.82, my - py * r * 0.82], [mx + Math.cos(a) * 0.022, my + Math.sin(a) * 0.022], [mx + px * r * 0.86, my + py * r * 0.86]]);
    if (i % 2) pen.disc(shade, x + px * r * 0.56, y + py * r * 0.56, r * 0.42, r * 0.24, a);
    if (i === 3 || i === 6) {
      pen.disc(mark, x - px * r * 0.42, y - py * r * 0.42, r * 0.36, r * 0.27, a);
      pen.disc(skin, x - px * r * 0.42, y - py * r * 0.42, r * 0.15, r * 0.1, a);
    }
  }
  dress?.();
  const [hx, hy] = path[path.length - 1];
  const chest = path[path.length - 2];
  hands.forEach(([x, y], i) => {
    const from: Dot = [chest[0] + 0.07, chest[1] + 0.04 + (i % 2) * 0.1];
    pen.limb(skin, [from, [(from[0] + x) / 2, (from[1] + y) / 2 + 0.035], [x, y]], [0.03, 0.026, 0.031]);
  });
  // Head
  pen.ball(skin, hx, hy, 0.15, 0.142);
  pen.disc(lerpColor(skin, near(look, 32, 0.6), 0.5), hx + 0.006, hy - 0.085, 0.09, 0.042, 0.06);
  for (const s of [-1, 1]) {
    const x = hx + 0.045 + s * 0.052;
    if (mood === 'asleep') pen.arc(look.ink, 0.017, x, hy - 0.008, 0.022, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'happy') pen.arc(look.ink, 0.017, x, hy + 0.008, 0.024, 1.1 * Math.PI, 1.9 * Math.PI);
    else {
      pen.disc(look.ink, x, hy - 0.004, 0.0195, 0.024);
      pen.disc(look.pale, x + 0.006, hy - 0.012, 0.0075);
    }
    pen.disc(withAlpha(near(look, 5, 0.6), 0.5), hx + 0.045 + s * 0.092, hy + 0.036, 0.022, 0.015);
  }
  pen.arc(look.ink, 0.013, hx + 0.045, hy + 0.024, 0.026, 0.12 * Math.PI, 0.88 * Math.PI);
}

/** A white moth in fur, about 0.9 wide, body around (0, 0) */
function drawMoth(pen: Pen, mark: string, hands: readonly Dot[], spread = 1) {
  const { look } = pen;
  const wing = lerpColor(look.pale, near(look, 40, 0.8), 0.24);
  const fur = look.pale;
  const line = deep(look, wing, 0.3);
  for (const s of [-1, 1]) {
    pen.form(deep(look, wing, 0.1), blobOf([[s * 0.04, 0.02], [s * 0.36 * spread, 0.1], [s * 0.4 * spread, 0.3], [s * 0.2, 0.4], [s * 0.05, 0.2]]));
    const fore = blobOf([[s * 0.04, -0.12], [s * 0.32 * spread, -0.32], [s * 0.58 * spread, -0.3], [s * 0.54 * spread, -0.04], [s * 0.3 * spread, 0.13], [s * 0.05, 0.1]]);
    pen.form(wing, fore);
    pen.clip(fore, () => {
      pen.curve(mark, 0.034, [[s * 0.5 * spread, -0.4], [s * 0.44 * spread, -0.16], [s * 0.36 * spread, 0.14]]);
      pen.curve(line, 0.014, [[s * 0.42 * spread, -0.4], [s * 0.35 * spread, -0.14], [s * 0.26 * spread, 0.16]]);
    });
    pen.ball(mark, s * 0.24 * spread, -0.11, 0.045, 0.05);
    pen.disc(look.ink, s * 0.24 * spread, -0.11, 0.02);
  }
  for (const s of [-1, 1]) {
    // Feathered feelers
    const root: Dot = [s * 0.05, -0.36];
    const tip: Dot = [s * 0.25, -0.54];
    pen.curve(line, 0.02, [root, [s * 0.17, -0.5], tip]);
    for (let k = 1; k < 6; k++) {
      const [x, y] = between(root, tip, k / 5);
      pen.line(line, 0.013, [x, y - 0.03], [x + s * 0.035, y + 0.045]);
    }
  }
  pen.form(fur, [ballOf(0, 0.24, 0.1, 0.13), ballOf(0, 0.1, 0.13, 0.13), ballOf(0, -0.06, 0.15, 0.13)]);
  for (const y of [0.16, 0.25, 0.32]) pen.arc(line, 0.014, 0, y - 0.06, 0.1, 0.25 * Math.PI, 0.75 * Math.PI);
  hands.forEach(([x, y]) => pen.limb(fur, [[Math.sign(x) * 0.09, -0.02], [x * 0.6, y * 0.6 + 0.05], [x, y]], [0.028, 0.022, 0.026]));
  pen.ball(fur, 0, -0.24, 0.135, 0.125);
  for (const s of [-1, 1]) {
    pen.ball(look.ink, s * 0.062, -0.25, 0.032, 0.037, 0, 0);
    pen.disc(look.pale, s * 0.062 + 0.01, -0.262, 0.012);
  }
  pen.arc(look.ink, 0.013, 0, -0.205, 0.024, 0.1 * Math.PI, 0.9 * Math.PI);
}

/** A cocoon, 1 high around (0, 0), wound in slanting threads */
function drawCocoon(pen: Pen, color: string, lamp: string | null) {
  const { look } = pen;
  const shape = blobOf([[0, -0.5], [0.25, -0.4], [0.325, -0.14], [0.3, 0.14], [0.24, 0.4], [0, 0.5], [-0.24, 0.4], [-0.3, 0.14], [-0.325, -0.14], [-0.25, -0.4]]);
  if (lamp) {
    pen.disc(withAlpha(lamp, 0.16), 0, 0, 0.86);
    pen.disc(withAlpha(lamp, 0.2), 0, 0, 0.62);
  }
  pen.form(color, shape, 0.045);
  pen.clip(shape, () => {
    if (!lamp) pen.disc(deep(look, color, 0.2), 0.2, 0.2, 0.28, 0.5);
    else pen.disc(light(look, lamp, 0.6), 0, 0.02, 0.17, 0.26);
    for (let k = -4; k < 5; k++) {
      pen.curve(deep(look, color, 0.26), 0.022, [[-0.4, k * 0.13 + 0.09], [0, k * 0.13 + 0.05], [0.4, k * 0.13 - 0.1]]);
      if (k % 2) pen.curve(light(look, color, 0.6), 0.026, [[-0.4, k * 0.13 - 0.12], [0, k * 0.13 - 0.02], [0.4, k * 0.13 + 0.07]]);
    }
    if (!lamp) pen.curve(withAlpha(look.pale, 0.7), 0.05, [[-0.2, -0.28], [-0.235, -0.05], [-0.2, 0.2]]);
  });
}

/** A dress on a hanger, 1 high, hanging from (0, 0) */
function drawDress(pen: Pen, weave: Weave, wide: number) {
  const { look } = pen;
  pen.curve(look.ink, 0.045, [[0.05, -0.06], [0.05, 0], [-0.02, 0.0], [0, 0.09]]);
  const shape: Trace = (c) => {
    c.moveTo(-0.16, 0.1);
    c.lineTo(0.16, 0.1);
    c.lineTo(0.13, 0.42);
    c.quadraticCurveTo(wide * 0.8, 0.7, wide, 0.98);
    for (let k = 0; k < 4; k++) c.quadraticCurveTo(wide - (k + 0.5) * wide * 0.5, 1.12, wide - (k + 1) * wide * 0.5, 0.98);
    c.quadraticCurveTo(-wide * 0.8, 0.7, -0.13, 0.42);
    c.closePath();
  };
  for (const s of [-1, 1]) pen.ball(weave.spot, s * 0.2, 0.19, 0.11, 0.1, s * 0.6, 0.04);
  pen.form(weave.ground, shape, 0.045);
  pen.clip(shape, () => {
    for (let r = 0; r < 3; r++) for (let k = -3; k < 4; k++) pen.disc(r % 2 ? weave.spot : weave.line, (k + (r % 2) * 0.5) * 0.2, 0.6 + r * 0.17, 0.052);
    pen.flat(weave.line, -0.2, 0.38, 0.4, 0.07);
    pen.line(withAlpha(look.pale, 0.4), 0.05, [-0.06, 0.48], [-wide * 0.45, 1.05]);
  });
}

/** A spool or a drum of thread, 1 high on (0, 0) */
function drawSpool(pen: Pen, color: string, wood: string) {
  pen.box(color, -0.3, -0.86, 0.6, 0.74, 0.08, 0.05);
  for (let k = 0; k < 5; k++) pen.line(k % 2 ? light(pen.look, color, 0.4) : deep(pen.look, color, 0.25), 0.05, [-0.27, -0.72 + k * 0.13], [0.27, -0.77 + k * 0.13]);
  for (const y of [-1, -0.16]) pen.box(wood, -0.42, y, 0.84, 0.17, 0.07, 0.05);
}

/** A mulberry leaf, 1 long, from its stem at (0, 0) up */
function drawLeaf(pen: Pen, color: string, vein: string, bitten = false) {
  const side: Dot[] = [[0.1, 0.02], [0.32, 0.05], [0.42, -0.16], [0.37, -0.24], [0.43, -0.36], [0.35, -0.46], [0.36, -0.6], [0.25, -0.69], [0.2, -0.83], [0.09, -0.88]];
  const shape: Trace = (c) => {
    c.moveTo(0, -0.08);
    for (const [x, y] of side) c.lineTo(x, y);
    c.lineTo(0, -1);
    for (const [x, y] of [...side].reverse()) c.lineTo(-x, y);
    c.closePath();
    if (bitten) for (const [x, y, r] of [[0.4, -0.52, 0.15], [0.33, -0.76, 0.16]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU, true);
    }
  };
  pen.line(vein, 0.035, [0, 0.16], [0, -0.1]);
  pen.form(color, shape, pen.rim);
  if (pen.pixel < 26) return;
  pen.line(vein, 0.024, [0, -0.08], [0, -0.9]);
  for (const s of [-1, 1]) for (const [y, x, y2] of [[-0.12, 0.3, -0.12], [-0.28, 0.33, -0.42], [-0.48, 0.26, -0.64], [-0.66, 0.14, -0.8]]) if (!bitten || s < 0 || y > -0.2) pen.line(vein, 0.016, [0, y], [s * x, y2]);
}

type Act = 'loom' | 'wheel' | 'winder' | 'lamps' | 'roll' | 'cape' | 'moth' | 'snack';

// scheme-mode: semantic — cloths in all colours of the palette, leaves and branches in its nearest hues
export const silkwormCocoonLooms: PatternGenerator = {
  name: 'silkworm-cocoon-looms',
  displayName: 'Silkworm Cocoon Looms',
  description:
    'Silkworms run their own weaving mill in the mulberry tree. They spin, wind cocoons like lamps, sit at tiny looms and let shining cloth run over the branches. One tries on a cape in front of the mirror, and the moths come back to choose a dress.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wormSize = getParam(options, paramDefs, 'wormSize');
    const silk = getParam(options, paramDefs, 'silk');
    const mill = getParam(options, paramDefs, 'mill');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const size = 0.285 * wormSize;
    const [stepX, stepY] = [size * 1.74, size * 1.52];
    const air = lerpColor(lerpColor(near(look, 150, level(0.5, 0.17)), near(look, 100, level(0.56, 0.2)), 0.4), bg, look.single ? 0.62 : 0.16);
    const wood = toned(look, near(look, 28, 0.4), level(0.3, 0.42));
    const leafTones = [0.34, -0.3, 0.16].map((by) => (by > 0 ? light(look, lerpColor(air, near(look, 120, 0.6), 0.4), by) : deep(look, air, -by)));
    const lamp = near(look, 45, 0.86);

    const weaveOf = (i: number): Weave => {
      const k = Math.floor(scene[2] * 8) + i;
      const ground = toned(look, nth(brights, k), [0.5, 0.74, 0.38, 0.62][wrapIndex(i, 4)]);
      const others = range(1, brights.length).map((n) => nth(brights, k + n * (i % 2 ? 1 : 2)));
      const line = distinct(ground, [...others.map((color) => toned(look, color, wrapIndex(i, 2) ? 0.3 : 0.82)), pale, ink], 100);
      return { ground, line, spot: distinct(line, [pale, ...others.map((color) => toned(look, color, 0.6)), ink].filter((color) => color !== ground), 90), design: wrapIndex(i * 4 + Math.floor(scene[3] * DESIGNS), DESIGNS) };
    };
    const markOf = (i: number) => toned(look, nth(brights, i), 0.5);

    pen.flat(air, -w, -h, w * 2, h * 2);
    const rowY = (row: number) => (row + scene[0]) * stepY;
    const branch = (row: number, x: number) => rowY(row) + Math.sin(x * 2.1 + row * 2.3 + scene[1] * 6) * 0.035 * wormSize + Math.sin(x * 5.3 + row * 1.1) * 0.012;
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 2, Math.ceil(h / stepY - scene[0]) + 1];
    const reach = Math.ceil(w / stepX) + 1;
    const xOf = (q: number, row: number) => (q + scene[4] + wrapIndex(row, 2) * 0.5) * stepX;
    const ACTS: readonly Act[] = ['loom', 'cape', 'loom', 'lamps', 'loom', 'wheel', 'loom', 'moth', 'roll', 'loom', 'winder', 'loom', 'snack'];
    const actOf = (q: number, row: number) => nth(ACTS, q * 2 + row * 5 + Math.floor(scene[5] * ACTS.length));

    // Big quiet leaves behind everything
    const leafStep = 0.2 * wormSize;
    for (let row = r0; row <= r1 + 1; row++) for (let i = Math.floor(-w / leafStep) - 1; i <= w / leafStep + 1; i++) {
      const own = rolls(place(1, i, row), 5);
      const x = (i + own[0] * 0.8) * leafStep;
      if (Math.abs(rowY(row)) > h + size * 1.2) continue;
      pen.at(x, branch(row, x), size * (0.62 + own[1] * 0.4), (p) => drawLeaf(p, leafTones[Math.floor(own[2] * 3)], deep(look, air, 0.36)), (own[3] < 0.55 ? Math.PI : 0) + (own[4] - 0.5) * 1.9, false, 0);
    }
    for (let row = r0; row <= r1; row++) {
      const xs = range(Math.floor(-w / 0.12) - 1, Math.ceil(w / 0.12) + 1).map((i): Dot => [i * 0.12, branch(row, i * 0.12) + 0.012]);
      pen.curve(deep(look, wood, 0.6), 0.046 * wormSize, xs);
      pen.curve(wood, 0.034 * wormSize, xs);
      pen.curve(light(look, wood, 0.25), 0.007, xs.map(([x, y]): Dot => [x, y - 0.008]));
    }

    // Mulberries
    for (let row = r0; row <= r1; row++) for (let i = Math.floor(-w / 0.3) - 1; i <= w / 0.3 + 1; i++) {
      const own = rolls(place(5, i, row), 5);
      const x = (i + own[0]) * 0.3;
      const berry = toned(look, near(look, own[1] < 0.6 ? 330 : 0, 0.4), level(0.36, 0.46));
      if (own[2] < 0.75) for (const [k, dx] of [[0, -0.09], [1, 0.1]]) pen.at(x, branch(row, x), size * 0.62, (p) => {
        p.curve(wood, 0.03, [[0, 0], [dx * 0.8, 0.14], [dx, 0.24 + k * 0.1]]);
        for (const [bx, by] of [[-0.05, 0.03], [0.05, 0.03], [-0.06, 0.11], [0.06, 0.11], [0, 0.07], [-0.04, 0.19], [0.04, 0.19], [0, 0.25]]) p.ball(k ? berry : light(look, berry, 0.18), dx + bx, 0.24 + k * 0.1 + by, 0.05, 0.05, 0, 0.026);
      });
    }

    // All cloths, from the looms down over the next branch
    const half = size * 0.285;
    for (let row = r0; row <= r1; row++) for (let q = -reach; q <= reach; q++) {
      const act = actOf(q, row);
      const own = rolls(place(2, q, row), 5);
      const seen = Math.abs(xOf(q, row)) < w + size * 1.6 && rowY(row) - size * 0.7 < h && rowY(row) + stepY * (0.5 + 0.9 * silk) + size > -h;
      if (!seen) continue;
      if (act === 'cape' || act === 'snack' || act === 'winder' || act === 'wheel') {
        // A long cloth hangs in a bow under the branch
        const [from, to] = [xOf(q, row) - size * 0.62, xOf(q, row) + size * (0.62 + own[1] * 0.3)];
        const sag = size * (0.2 + 0.62 * silk);
        const [ya, yb] = [branch(row, from), branch(row, to)];
        const bow = (t: number): Dot => [mix(from, to, t), mix(ya, yb, t) + sag * (1 - (2 * t - 1) ** 2) + size * 0.02];
        drawCloth(pen, [[from - size * 0.36, ya + size * (0.32 + 0.34 * silk)], [from - size * 0.33, ya + size * 0.2], [from - size * 0.14, ya + size * 0.02], ...range(1, 7).map((k) => bow(k / 8)), [to + size * 0.14, yb + size * 0.02], [to + size * 0.33, yb + size * 0.2], [to + size * 0.36, yb + size * (0.24 + 0.3 * silk)]], half * 0.62, weaveOf(q * 3 + row * 5 + 2));
      }
      if (act !== 'loom' && act !== 'roll') continue;
      const x = xOf(q, row) + size * (act === 'loom' ? 0.42 : -0.5);
      const y = branch(row, x);
      const side = own[0] < 0.5 ? -1 : 1;
      const fall = stepY * (0.42 + 0.86 * silk);
      const sway = size * 0.34 * side;
      const points: Dot[] = [[x, y - size * 0.42], [x, y - size * 0.06], [x + sway * 0.25, y + fall * 0.24], [x + sway, y + fall * 0.5], [x + sway * 0.7, y + fall * 0.78], [x + sway * 0.1, y + fall]];
      drawCloth(pen, act === 'loom' ? points : [[x + size * 0.86, y - size * 0.06], [x + size * 0.3, y - size * 0.07], [x + size * 0.05, y + size * 0.06], ...points.slice(3)], half, weaveOf(q * 3 + row * 5));
    }

    for (let row = r0; row <= r1; row++) for (let q = -reach; q <= reach; q++) {
      const act = actOf(q, row);
      const own = rolls(place(3, q, row), 10);
      const x = xOf(q, row);
      if (Math.abs(x) > w + size * 1.1 || branch(row, x) - size * 1.1 > h || branch(row, x) + size < -h) continue;
      const mark = markOf(q + row * 2);
      const weave = weaveOf(q * 3 + row * 5);
      pen.at(x, branch(row, x), size, (p) => {
        if (act === 'loom') {
          // The loom stands over its cloth
          const warp = lerpColor(weave.line, pale, 0.5);
          for (let k = 0; k < 9; k++) p.line(warp, 0.014, [0.17 + k * 0.0625, -0.84], [0.17 + k * 0.0625, -0.4]);
          for (const px of [0.1, 0.74]) p.box(wood, px - 0.03, -0.96, 0.06, 0.98, 0.025);
          p.box(light(look, wood, 0.2), 0.02, -0.92, 0.8, 0.075, 0.03);
          p.box(light(look, wood, 0.35), 0.06, -0.52, 0.72, 0.06, 0.02);
          for (const px of [0.02, 0.82]) p.ball(weave.spot, px, -0.88, 0.045);
          drawWorm(p, { path: LYING, hands: [[0.2, -0.47], [0.13, -0.56]], mark, mood: own[1] < 0.6 ? 'busy' : 'happy' });
          p.form(weave.spot, blobOf([[0.26, -0.6], [0.38, -0.655], [0.52, -0.6], [0.38, -0.555]]));
        } else if (act === 'wheel') {
          const thread = light(look, weave.ground, 0.4);
          p.line(wood, 0.045, [0.42, -0.42], [0.26, 0]);
          p.line(wood, 0.045, [0.42, -0.42], [0.6, 0]);
          p.arc(deep(look, wood, 0.6), 0.075, 0.42, -0.42, 0.27);
          p.arc(light(look, wood, 0.3), 0.045, 0.42, -0.42, 0.27);
          for (let k = 0; k < 8; k++) p.line(light(look, wood, 0.3), 0.02, [0.42, -0.42], polar(0.26, k * 0.785 + own[2], 0.42, -0.42));
          p.ball(weave.ground, 0.42, -0.42, 0.055);
          p.curve(thread, 0.016, [[0.06, -0.62], [0.24, -0.76], [0.42, -0.69]]);
          p.at(0.82, 0, 0.3, (s) => drawSpool(s, weave.ground, wood), 0, false, 0.05);
          drawWorm(p, { path: LYING, hands: [[0.17, -0.5], [0.2, -0.38]], mark });
        } else if (act === 'winder') {
          p.box(wood, 0.24, -0.1, 0.5, 0.09, 0.03);
          p.at(0.49, -0.44, 0.72, (s) => drawCocoon(s, light(look, near(look, 48, 0.74), 0.25), null));
          p.curve(pale, 0.016, [[0.06, -0.6], [0.16, -0.72], [0.3, -0.62], [0.42, -0.72]]);
          drawWorm(p, { path: LYING, hands: [[0.22, -0.5], [0.24, -0.34]], mark });
        } else if (act === 'lamps') {
          const tints = [near(look, 48, 0.86), light(look, near(look, 15, 0.7), 0.3), near(look, 48, 0.86)];
          for (const [k, lx, ly, big] of [[0, -0.46, 0.5, 0.5], [2, 0.5, 0.42, 0.46], [1, 0.03, 0.62, 0.66]]) {
            p.line(pale, 0.014, [lx, 0], [lx, ly - big / 2]);
            p.at(lx, ly, big, (s) => drawCocoon(s, tints[k], lamp));
            if (k === 1) {
              // Somebody has not finished sleeping
              p.ball(deep(look, tints[1], 0.6), lx, ly - 0.03, 0.17, 0.165);
              drawWorm(p, { path: [[lx, ly + 0.06], [lx - 0.01, ly - 0.02]], mark, mood: 'asleep' });
              const cap = blobOf([[lx - 0.14, ly - 0.07], [lx - 0.02, ly - 0.24], [lx + 0.18, ly - 0.2], [lx + 0.21, ly - 0.08], [lx + 0.13, ly - 0.09], [lx, ly - 0.1]]);
              p.form(mark, cap);
              p.ball(pale, lx + 0.21, ly - 0.07, 0.035);
            }
          }
        } else if (act === 'roll') {
          p.ball(weave.ground, 0.5, -0.27, 0.27, 0.27, 0, 0.022);
          for (const [r, color] of [[0.215, weave.line], [0.16, weave.ground], [0.105, weave.spot], [0.05, wood]] as const) p.disc(color, 0.5, -0.27, r);
          p.curve(deep(look, weave.ground, 0.5), 0.014, range(0, 26).map((i) => polar(0.03 + i * 0.0095, i * 0.62, 0.5, -0.27)));
          drawWorm(p, { path: [[-0.5, -0.12], [-0.34, -0.15], [-0.16, -0.17], [0, -0.24], [0.08, -0.38], [0.12, -0.52]], hands: [[0.27, -0.4], [0.25, -0.24]], mark, mood: 'happy' });
        } else if (act === 'cape') {
          // The mirror is held by a twig
          p.line(wood, 0.05, [0.6, 0], [0.6, -0.4]);
          p.ball(light(look, wood, 0.25), 0.6, -0.55, 0.24, 0.33);
          const glass = light(look, near(look, 200, 0.78), 0.35);
          p.ball(glass, 0.6, -0.55, 0.185, 0.275, 0, 0);
          p.clip(ballOf(0.6, -0.55, 0.185, 0.275), () => {
            p.form(weave.ground, blobOf([[0.52, -0.5], [0.72, -0.5], [0.8, -0.2], [0.42, -0.2]]), 0);
            p.ball(pale, 0.61, -0.6, 0.095, 0.09, 0, 0.014);
            for (const dx of [-0.035, 0.03]) p.disc(ink, 0.6 + dx, -0.6, 0.013);
            p.arc(ink, 0.01, 0.6, -0.583, 0.018, 0.2, 2.9);
            p.line(withAlpha(pale, 0.75), 0.03, [0.48, -0.55], [0.6, -0.76]);
          });
          const back: Trace = blobOf([[-0.12, -0.58], [0.05, -0.55], [0.1, -0.36], [0.02, -0.12], [-0.12, 0.015], [-0.5, 0.01], [-0.52, -0.05], [-0.34, -0.3]]);
          drawWorm(p, {
            path: [[-0.52, -0.09], [-0.36, -0.12], [-0.2, -0.14], [-0.08, -0.24], [-0.05, -0.42], [-0.02, -0.58], [0.0, -0.72]], hands: [[0.17, -0.5], [0.2, -0.36]], mark, mood: 'happy',
            dress: () => {
              p.form(weave.ground, back);
              p.clip(back, () => {
                for (let k = 0; k < 6; k++) p.arc(k % 2 ? weave.spot : weave.line, 0.045, -0.04, -0.6, 0.16 + k * 0.095);
                for (let k = 0; k < 7; k++) p.disc(weave.line, ...polar(0.5, 1.62 + k * 0.17, -0.04, -0.6), 0.032);
                p.line(withAlpha(pale, 0.4), 0.05, [-0.1, -0.5], [-0.36, -0.05]);
              });
              p.limb(weave.spot, [[-0.15, -0.56], [-0.04, -0.52], [0.09, -0.55]], [0.035, 0.045, 0.035]);
            },
          });
        } else if (act === 'moth') {
          // A rail with dresses
          p.line(wood, 0.04, [-0.78, 0], [-0.78, -0.92], [0.78, -0.92], [0.78, 0]);
          for (const [k, dx] of [[0, -0.52], [1, 0.52]]) p.at(dx, -0.9, 0.72, (s) => drawDress(s, weaveOf(q * 3 + row * 5 + 1 + k), 0.34), (own[3 + k] - 0.5) * 0.16, false, 0.04);
          p.at(0, -0.42, 0.92, (s) => drawMoth(s, mark, [[0.32, 0.1], [-0.32, 0.1]], 0.62));
        } else {
          p.at(0.36, 0.02, 0.86, (s) => drawLeaf(s, near(look, 85, level(0.72, 0.62)), deep(look, near(look, 115, 0.5), 0.3), true), 0.1, false, 0.03);
          drawWorm(p, { path: LYING.map(([lx, ly]): Dot => [lx + 0.05, ly]), hands: [[0.27, -0.46], [0.25, -0.34]], mark, mood: 'happy' });
        }
        if (own[5] < mill * 0.9 && act !== 'moth' && act !== 'lamps') {
          const colors = [light(look, near(look, 48, 0.74), 0.25), toned(look, nth(brights, q + row * 3 + 1), 0.6)];
          p.at(-0.84, own[6] < 0.5 ? 0.42 : 0, own[6] < 0.5 ? 0.42 : 0.3, (s) => {
            if (own[6] >= 0.5) drawSpool(s, colors[1], wood);
            else {
              s.line(pale, 0.03, [0, -1], [0, -0.5]);
              drawCocoon(s, colors[0], own[7] < 0.6 ? lamp : null);
            }
          }, 0, false, 0.05);
        }
      }, 0, own[0] < 0.5 && act !== 'loom' && act !== 'roll', 0.016);
    }
    // Moths on the way to the mill
    const cell = 0.62;
    for (let i = Math.floor(-w / cell) - 1; i <= w / cell + 1; i++) for (let j = Math.floor(-h / cell) - 1; j <= h / cell + 1; j++) {
      const own = rolls(place(4, i, j), 5);
      if (own[0] > 0.35 + mill * 0.3) continue;
      pen.at((i + own[1]) * cell, (j + own[2]) * cell, size * 0.4, (p) => drawMoth(p, markOf(i + j), [], 1), (own[3] - 0.5) * 1.2, false, 0.03);
    }
    ctx.restore();
  },
};
