import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'henSize', label: 'Hen Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'speckles', label: 'Speckles on the Move', min: 0.15, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'yard', label: 'Yard', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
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

/** The outline of a limb as a path, for fills and for ornament inside it */
function tube(points: readonly Dot[], widths: readonly number[], steps = 8): (ctx: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  return (ctx) => {
    spots.forEach(([x, y, w], i) => {
      const spot: Dot = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
      if (i) ctx.lineTo(...spot);
      else ctx.moveTo(...spot);
    });
    ctx.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
    for (let i = last; i >= 0; i--) ctx.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
    ctx.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
    ctx.closePath();
  };
}

/** Fixed noise for the dots of a bird, from 0 to 1 */
const speck = (i: number, seed: number) => wrap(Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453, 1);

// ── Birds, about one unit tall, feet on y = 0, looking to the right ─────────

interface Plumage {
  coat: string;
  dot: string;
  /** Second colour in every other row */
  dot2: string;
  /** Round, half moon, ring or short bar */
  mark: 'round' | 'moon' | 'ring' | 'bar';
  /** Size of the dots, and distance between the rows */
  size: number;
  step: number;
  neck: string;
}

type Breed = 'guinea' | 'hen' | 'rooster';
interface Bearing {
  breed: Breed;
  head: Dot;
  nod?: number;
  /** Share of the dots that have left, 0 to 1 */
  gone: number;
  legs?: readonly [Dot, Dot];
  wing?: 'fold' | 'lift' | 'none';
  eye?: 'open' | 'shut' | 'wide';
  tilt?: number;
}

interface Yard {
  look: Look;
  red: string;
  horn: string;
  skin: string;
  leg: string;
  line: string;
  straw: string;
  wood: string;
}

const BODIES: Record<Breed, readonly Dot[]> = {
  guinea: [[0.33, -0.86], [0.16, -0.88], [-0.1, -0.93], [-0.36, -0.78], [-0.54, -0.5], [-0.58, -0.3], [-0.42, -0.24], [-0.12, -0.19], [0.18, -0.22], [0.36, -0.4], [0.43, -0.62], [0.42, -0.8]],
  hen: [[0.32, -0.88], [0.18, -0.76], [0, -0.7], [-0.22, -0.74], [-0.46, -0.94], [-0.6, -0.9], [-0.56, -0.62], [-0.42, -0.36], [-0.16, -0.2], [0.12, -0.2], [0.33, -0.36], [0.42, -0.6], [0.42, -0.82]],
  rooster: [[0.32, -1.02], [0.16, -0.84], [0, -0.74], [-0.2, -0.74], [-0.38, -0.82], [-0.48, -0.72], [-0.46, -0.5], [-0.3, -0.32], [-0.06, -0.24], [0.16, -0.27], [0.34, -0.42], [0.42, -0.66], [0.42, -0.92]],
};

/** One dot of the plumage, wherever it is now */
function dab(pen: Pen, mark: Plumage['mark'], color: string, x: number, y: number, r: number, turn = 0) {
  if (r * pen.pixel < 0.7) return;
  if (mark === 'round') pen.disc(color, x, y, r, r * 0.94);
  else if (mark === 'ring') {
    pen.disc(color, x, y, r * 1.12);
    pen.disc(lerpColor(color, pen.look.ink, 0.86), x, y, r * 0.52);
  } else if (mark === 'bar') pen.disc(color, x, y, r * 1.35, r * 0.52, turn);
  else pen.form(color, (c) => {
    c.arc(x, y - r * 0.2, r * 1.1, 0.1, Math.PI - 0.1);
    c.quadraticCurveTo(x, y + r * 0.35, x + r * 1.08, y - r * 0.1);
  }, 0);
}

/** Rows of dots that follow the round body, from the chest to the tail */
function speckled(pen: Pen, breed: Breed, { dot, dot2, mark, size, step }: Plumage, gone: number, seed: number, ghost: string) {
  const back = (t: number): Dot => (breed === 'guinea' ? [mix(0.44, -0.6, t), -0.5 - 0.46 * Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.12)) ** 0.8] : [mix(0.44, -0.62, t), -0.86 + 0.18 * Math.sin(Math.PI * t) - (t > 0.6 ? (t - 0.6) * 0.3 : 0)]);
  const belly = (t: number): Dot => [mix(0.4, -0.5, t), breed === 'guinea' ? -0.36 + 0.2 * Math.sin(Math.PI * (t * 0.8 + 0.1)) : -0.56 + 0.4 * Math.sin(Math.PI * (t * 0.8 + 0.06))];
  const rows = Math.round(0.72 / step);
  const cols = Math.round(1.06 / (step * 1.08));
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const t = (i + (j % 2 ? 0.5 : 0)) / cols;
    const [x, y] = between(back(t), belly(t), (j + 0.5) / (rows + 0.6));
    const id = j * 31 + i;
    // The tail end goes first
    const left = speck(id, seed) * 0.75 + (1 - t) * 0.25 < gone;
    const round = 0.72 + 0.45 * Math.sin(Math.PI * Math.min(1, Math.max(0, t))) * Math.sin(Math.PI * ((j + 0.7) / (rows + 1.4)));
    if (left) {
      if (pen.pixel > 70) pen.arc(ghost, 0.008, x, y, size * round * 0.8, 0, TAU);
    } else dab(pen, mark, j % 2 ? dot2 : dot, x, y, size * round, -0.4 - t);
  }
}

function fowlHead(pen: Pen, { breed, eye = 'open' }: Bearing, plumage: Plumage, yard: Yard) {
  const { look, red, horn, skin } = yard;
  const beak = () => pen.form(horn, (c) => {
    c.moveTo(0.08, -0.045);
    c.quadraticCurveTo(0.19, -0.04, 0.215, 0.03);
    c.quadraticCurveTo(0.14, 0.035, 0.075, 0.045);
    c.closePath();
  }, 0.018);
  if (breed === 'guinea') {
    pen.form(horn, (c) => {
      c.moveTo(-0.07, -0.07);
      c.quadraticCurveTo(-0.075, -0.2, -0.01, -0.22);
      c.quadraticCurveTo(0.03, -0.16, 0.065, -0.07);
      c.closePath();
    }, 0.018);
    beak();
    pen.ball(skin, 0, 0, 0.105, 0.1, 0, 0.022);
    pen.disc(lerpColor(skin, look.single ? look.ink : near(look, 210, 0.5), 0.35), -0.045, 0.035, 0.05, 0.055);
    for (const [x, a] of [[0.075, -0.1], [0.03, 0.35]]) pen.at(x, 0.06, 1, (p) => p.blob(red, [[0, 0], [0.036, 0.05], [0.012, 0.1], [-0.026, 0.06]], 0.016), a);
  } else {
    const big = breed === 'rooster' ? 1.5 : 1;
    pen.form(red, (c) => {
      c.moveTo(-0.1, -0.06);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.13 + i * 0.062, (-0.17 - (i === 1 ? 0.05 : i === 2 ? 0.03 : 0)) * (0.7 + big * 0.3), -0.055 + i * 0.05, -0.1 - (i < 3 ? 0.012 : 0));
      c.lineTo(0.05, -0.04);
      c.closePath();
    }, 0.018);
    beak();
    pen.ball(plumage.neck, 0, 0, 0.11, 0.105, 0, 0.022);
    pen.blob(red, [[0.045, -0.06], [0.1, -0.02], [0.1, 0.05], [0.085, 0.1 * big], [0.05, 0.11 * big], [0.04, 0.03], [0, 0]], 0.016);
  }
  const [ex, ey] = [0.03, -0.025];
  if (eye === 'shut') {
    pen.disc(skin, ex, ey, 0.03);
    pen.arc(look.ink, 0.014, ex, ey - 0.005, 0.024, 0.2, Math.PI - 0.2);
  } else {
    pen.ball(near(look, 46, 0.84), ex, ey, eye === 'wide' ? 0.038 : 0.029, undefined, 0, 0.012);
    pen.disc(look.ink, ex + 0.006, ey, eye === 'wide' ? 0.017 : 0.018);
    pen.disc(look.pale, ex, ey - 0.008, 0.007);
  }
}

const STAND: readonly [Dot, Dot] = [[-0.1, 0], [0.1, 0]];

function fowl(pen: Pen, plumage: Plumage, bearing: Bearing, yard: Yard, seed: number) {
  const { look, leg, line } = yard;
  const { breed, head, nod = 0, gone, legs = STAND, wing = 'fold', tilt = 0 } = bearing;
  const { coat, neck } = plumage;
  // Thin legs with three toes
  legs.forEach(([x, y], i) => {
    const hip: Dot = [i ? 0.07 : -0.07, -0.26];
    const knee: Dot = [mix(hip[0], x, 0.4) - 0.03, mix(hip[1], y, 0.5)];
    for (const [tone, w] of [[line, 0.05], [i ? leg : deep(look, leg, 0.18), 0.03]] as const) {
      pen.line(tone, w, hip, knee, [x, y - 0.01]);
      for (const [dx, dy] of [[0.11, 0.012], [0.08, 0.05], [-0.06, 0.02]]) pen.line(tone, w * 0.85, [x, y - 0.01], [x + dx, y + dy]);
    }
  });
  pen.at(0, -0.3, 1, (q) => q.at(0, 0.3, 1, (p) => {
    if (breed === 'rooster') {
      const plumes: readonly (readonly [Dot[], number])[] = [[[[-0.34, -0.62], [-0.66, -0.9], [-0.98, -0.66], [-0.98, -0.32]], 1], [[[-0.34, -0.66], [-0.6, -1.08], [-0.98, -1], [-1.1, -0.62]], 0], [[[-0.32, -0.7], [-0.5, -1.22], [-0.86, -1.3], [-1.08, -0.98]], 2], [[[-0.3, -0.72], [-0.34, -1.24], [-0.62, -1.48], [-0.9, -1.36]], 0]];
      for (const [points, tone] of plumes) p.limb([coat, plumage.dot2, deep(look, coat, 0.3)][tone], points, [0.09, 0.09, 0.075, 0.02], 0.022);
    }
    if (breed === 'hen') for (const [x, y] of [[-0.66, -0.74], [-0.72, -0.9], [-0.66, -1.04]]) p.limb(deep(look, coat, 0.2), [[-0.3, -0.62], [mix(-0.3, x, 0.6), mix(-0.62, y, 0.7)], [x, y]], [0.1, 0.09, 0.05], 0.022);
    // Neck
    const throat: Dot = breed === 'guinea' ? [0.32, -0.72] : [0.3, -0.7];
    p.limb(neck, [throat, between(throat, head, 0.5), head], breed === 'guinea' ? [0.13, 0.075, 0.058] : [0.15, 0.115, 0.085], 0.024);
    const trace = (c: Ctx) => traceSmooth(c, BODIES[breed]);
    p.form(coat, trace, 0.026, line);
    p.clip(trace, () => {
      p.form(withAlpha(look.ink, 0.15), (c) => {
        c.rect(-1, -1.2, 2, 1.2);
        c.ellipse(0.02, -0.74, 0.6, 0.46, 0, 0, TAU, true);
      }, 0);
      speckled(p, breed, plumage, gone, seed, lerpColor(coat, look.pale, 0.26));
      if (breed !== 'guinea') p.blob(neck, [[0.22, -1.1], [0.1, -0.78], [0.14, -0.62], [0.2, -0.66], [0.24, -0.55], [0.3, -0.62], [0.36, -0.54], [0.44, -0.64], [0.5, -0.9]], 0);
    });
    if (wing === 'fold') p.curve(line, 0.018, breed === 'guinea' ? [[0.16, -0.68], [0.1, -0.46], [-0.12, -0.36], [-0.44, -0.4]] : [[0.12, -0.6], [0.08, -0.42], [-0.12, -0.34], [-0.36, -0.44]]);
    if (wing === 'lift') {
      // Long feathers like a fan, and short ones over their roots
      for (let i = 0; i < 6; i++) {
        const a = -2.75 + i * 0.2;
        p.limb(deep(look, coat, i % 2 ? 0.24 : 0.14), [polar(0.1, a, 0.06, -0.62), polar(0.36, a + 0.03, 0.06, -0.62), polar(0.62 - i * 0.035, a + 0.1, 0.06, -0.62)], [0.06, 0.075, 0.045], 0.022);
      }
      p.blob(coat, [[0.16, -0.62], [0.06, -0.86], [-0.12, -0.9], [-0.27, -0.78], [-0.28, -0.6], [-0.12, -0.5], [0.06, -0.5]], 0.024);
      for (let i = 0; i < 9; i++) dab(p, plumage.mark, plumage.dot, -0.18 + (i % 3) * 0.1, -0.76 + Math.floor(i / 3) * 0.085 - (i % 3) * 0.015, plumage.size * 0.85);
    }
    p.at(head[0], head[1], 1, (h) => fowlHead(h, bearing, plumage, yard), nod);
  }), tilt);
}

/** The dots that left: they walk away in a line, and some have grown legs */
function runaways(pen: Pen, plumage: Plumage, path: readonly Dot[], count: number, seed: number, line: string) {
  const spots = sampleLimb(path, [1], 12);
  for (let i = 0; i < count; i++) {
    const at = spots[Math.min(spots.length - 1, Math.floor(((i + 0.5) / count) * spots.length))];
    const [x, y] = [at[0] + (speck(i, seed) - 0.5) * 0.05, at[1] + (i % 2 ? 0.032 : -0.032) + (speck(i, seed + 1) - 0.5) * 0.04];
    const r = plumage.size * (0.85 + speck(i, seed + 2) * 0.45);
    const color = i % 2 ? plumage.dot2 : plumage.dot;
    if (i % 5 === 2 && pen.pixel > 80) {
      for (const s of [-1, 1]) pen.line(line, 0.011, [x + s * r * 0.4, y + r * 0.7], [x + s * r * (i % 2 ? 0.9 : 0.5), y + r * 1.7], [x + s * r * (i % 2 ? 0.9 : 0.5) + 0.02, y + r * 1.7]);
      pen.ball(color, x, y, r * 1.12, undefined, 0, 0.01);
    } else pen.ball(color, x, y, r, r * 0.88, 0, 0.007);
  }
}

function chick(pen: Pen, yard: Yard, down: string, pecks: boolean) {
  const { look, horn, leg, line } = yard;
  for (const x of [-0.03, 0.05]) pen.line(leg, 0.022, [x, -0.07], [x + 0.01, 0], [x + 0.05, 0.004]);
  if (pecks) {
    pen.blob(down, [[-0.2, -0.26], [-0.04, -0.27], [0.12, -0.18], [0.12, -0.08], [-0.02, -0.04], [-0.15, -0.1]], 0.02);
    pen.poly(horn, [[0.21, -0.07], [0.27, 0], [0.18, -0.025]], 0.014);
    pen.ball(down, 0.15, -0.11, 0.083, undefined, 0, 0.02);
    pen.disc(look.ink, 0.175, -0.115, 0.014);
  } else {
    pen.blob(down, [[-0.2, -0.24], [-0.06, -0.24], [0.06, -0.22], [0.12, -0.12], [0.04, -0.05], [-0.1, -0.05], [-0.18, -0.14]], 0.02);
    pen.poly(horn, [[0.13, -0.32], [0.21, -0.28], [0.13, -0.25]], 0.014);
    pen.ball(down, 0.07, -0.29, 0.086, undefined, 0, 0.02);
    pen.disc(look.ink, 0.095, -0.3, 0.015);
    pen.line(line, 0.012, [0.05, -0.38], [0.03, -0.42]);
  }
  pen.curve(deep(look, down, 0.3), 0.014, [[-0.12, -0.2], [-0.05, -0.12], [0.02, -0.18]]);
}

function dalmatian(pen: Pen, yard: Yard, seed: number) {
  const { look, red, straw, line } = yard;
  const coat = lerpColor(look.pale, look.bg, 0.12);
  const spot = lerpColor(look.ink, look.pale, 0.08);
  const marks = (trace: (c: Ctx) => void, spots: readonly (readonly [number, number, number])[]) => pen.clip(trace, () => spots.forEach(([x, y, r], i) => pen.disc(spot, x, y, r, r * 0.82, i)));
  // A nest of straw with eggs under him
  for (let i = 0; i < 22; i++) pen.line(i % 2 ? straw : deep(look, straw, 0.3), 0.024, [-0.5 + speck(i, 1) * 0.96, -0.1 + speck(i, 2) * 0.1], [-0.5 + speck(i, 3) * 0.96, -0.02 + speck(i, 4) * 0.1]);
  pen.limb(coat, [[-0.34, -0.12], [-0.6, -0.16], [-0.74, -0.4]], [0.055, 0.045, 0.022], 0.024);
  const body = tube([[0.12, -0.74], [0.04, -0.5], [-0.12, -0.22], [-0.2, -0.14]], [0.14, 0.2, 0.25, 0.22]);
  pen.form(coat, body, 0.026, line);
  marks(body, [[-0.02, -0.62, 0.05], [0.1, -0.5, 0.036], [-0.14, -0.44, 0.052], [0.02, -0.34, 0.046], [-0.28, -0.26, 0.05], [-0.14, -0.14, 0.04], [0.2, -0.64, 0.034], [0.12, -0.24, 0.04], [-0.34, -0.1, 0.034]]);
  const front = tube([[0.16, -0.56], [0.2, -0.3], [0.17, -0.04]], [0.09, 0.06, 0.052]);
  pen.form(coat, front, 0.024, line);
  marks(front, [[0.2, -0.4, 0.03], [0.16, -0.26, 0.026], [0.21, -0.14, 0.024]]);
  pen.ball(coat, 0.22, -0.03, 0.085, 0.05, 0, 0.024);
  const thigh = (c: Ctx) => c.ellipse(-0.16, -0.17, 0.2, 0.16, -0.3, 0, TAU);
  pen.form(coat, thigh, 0.022, line);
  marks(thigh, [[-0.22, -0.22, 0.042], [-0.08, -0.17, 0.036], [-0.2, -0.09, 0.03]]);
  pen.ball(coat, 0.02, -0.02, 0.1, 0.048, 0, 0.022);
  for (const [x, y, a] of [[-0.42, 0.0, -0.4], [0.36, 0.02, 0.3]]) {
    pen.ball(lerpColor(look.pale, near(look, 30, 0.6), look.single ? 0.1 : 0.3), x, y, 0.075, 0.095, a, 0.02);
    for (const [dx, dy] of [[-0.02, -0.03], [0.03, 0], [-0.01, 0.04]]) pen.disc(spot, x + dx, y + dy, 0.013);
  }
  // Collar, head, and a comb cut out of paper
  pen.limb(red, [[0.0, -0.7], [0.12, -0.66], [0.26, -0.7]], [0.03, 0.035, 0.03], 0.018);
  pen.at(0.16, -0.86, 1, (head) => {
    head.form(red, (c) => {
      c.moveTo(-0.12, -0.12);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.13 + i * 0.075, -0.33 - (i === 1 ? 0.04 : 0), -0.045 + i * 0.055, -0.17);
      c.lineTo(0.1, -0.1);
      c.closePath();
    }, 0.02);
    const skull = (c: Ctx) => traceSmooth(c, [[-0.16, 0], [-0.1, -0.15], [0.06, -0.165], [0.15, -0.07], [0.31, -0.03], [0.34, 0.05], [0.26, 0.11], [0.08, 0.13], [-0.1, 0.12]]);
    head.form(coat, skull, 0.024, line);
    head.clip(skull, () => ([[0.02, -0.12, 0.026], [0.13, 0.07, 0.022], [0.22, 0.03, 0.014], [0.02, 0.08, 0.024]] as const).forEach(([x, y, r]) => head.disc(spot, x, y, r)));
    head.blob(spot, [[-0.13, -0.1], [-0.04, -0.06], [-0.05, 0.08], [-0.13, 0.15], [-0.2, 0.06]], 0.02);
    head.disc(look.ink, 0.32, -0.005, 0.036, 0.028);
    head.disc(look.ink, 0.115, -0.045, 0.021, 0.025);
    head.disc(look.pale, 0.108, -0.055, 0.008);
    head.curve(look.ink, 0.014, [[0.3, 0.065], [0.24, 0.085], [0.17, 0.06]]);
  }, 0.02 + speck(1, seed) * 0.08);
}

// ── What happens in the yard. The pen stands on the ground. ─────────

interface Cast extends Yard {
  plumage: Plumage;
  other: Plumage;
  down: string;
  /** 0 to 1, how many dots are on their way */
  moving: number;
  seed: number;
}

const TRAIL: readonly Dot[] = [[-0.52, -0.3], [-0.74, -0.1], [-0.6, 0.12], [-0.2, 0.17], [0.24, 0.1], [0.6, 0.15], [0.86, 0.08]];
const count = (moving: number, most: number) => Math.round(most * (0.25 + moving * 0.75));

const SCENES: readonly ((pen: Pen, cast: Cast) => void)[] = [
  (pen, c) => { // All dots still at home
    fowl(pen, c.plumage, { breed: 'guinea', head: [0.46, -1.06], gone: 0.04 }, c, c.seed);
  },
  (pen, c) => { // The first ones leave over the tail
    runaways(pen, c.plumage, TRAIL.slice(0, 5), count(c.moving, 22), c.seed, c.line);
    fowl(pen, c.plumage, { breed: 'guinea', head: [0.44, -1.04], nod: 0.1, gone: c.moving * 0.55, legs: [[-0.16, 0], [0.14, 0]] }, c, c.seed);
  },
  (pen, c) => { // Looks round, and there is not one left
    runaways(pen, c.plumage, TRAIL, count(c.moving, 34), c.seed, c.line);
    fowl(pen, c.plumage, { breed: 'hen', head: [0.2, -1.04], nod: 0.3, gone: c.moving * 1.6, eye: 'wide' }, c, c.seed);
  },
  (pen, c) => { // Polishes his
    const { look } = c;
    fowl(pen, c.plumage, { breed: 'rooster', head: [0.4, -1.2], nod: 0.45, gone: 0.02, eye: 'shut' }, c, c.seed);
    pen.ball(c.plumage.dot, 0.2, -0.55, 0.105, undefined, 0, 0.02);
    pen.disc(withAlpha(look.pale, 0.85), 0.165, -0.59, 0.03, 0.022, -0.6);
    const cloth = distinct(c.plumage.coat, [c.red, look.pale, look.ink], 90);
    pen.blob(cloth, [[0.22, -0.52], [0.3, -0.6], [0.42, -0.54], [0.44, -0.4], [0.34, -0.36], [0.3, -0.42], [0.24, -0.4]], 0.018);
    pen.limb(deep(look, c.plumage.coat, 0.14), [[-0.18, -0.6], [-0.02, -0.38], [0.2, -0.36], [0.33, -0.47]], [0.09, 0.09, 0.06, 0.032], 0.022);
    const glint = distinct(c.straw, [look.pale, look.ink], 60);
    for (const [x, y, r] of [[0.4, -0.76, 0.06], [0.06, -0.72, 0.04]]) for (const a of [0, Math.PI / 2]) pen.line(glint, 0.016, polar(r, a, x, y), polar(-r, a, x, y));
  },
  (pen, c) => dalmatian(pen, c, c.seed),
  (pen, c) => { // Tries to eat one of them
    runaways(pen, c.other, [[0.3, 0.06], [0.52, 0.02], [0.78, 0.06], [1, 0.0]], count(c.moving, 9), c.seed, c.line);
    fowl(pen, c.plumage, { breed: 'guinea', head: [0.6, -0.22], nod: 0.9, gone: 0.12, tilt: 0.16, legs: [[-0.12, 0], [0.08, 0]] }, c, c.seed);
  },
  (pen, c) => { // Sweeps them together
    const { look } = c;
    fowl(pen, c.plumage, { breed: 'hen', head: [0.4, -1.04], nod: 0.14, gone: c.moving * 0.7 }, c, c.seed);
    pen.line(c.line, 0.05, [0.14, -0.86], [0.56, -0.16]);
    pen.line(c.wood, 0.03, [0.14, -0.86], [0.56, -0.16]);
    pen.poly(c.straw, [[0.5, -0.2], [0.6, -0.24], [0.78, -0.03], [0.68, 0.04], [0.56, 0.06]], 0.022);
    for (const k of [0, 1, 2]) pen.line(deep(look, c.straw, 0.4), 0.012, [0.55 + k * 0.02, -0.17 - k * 0.012], [0.6 + k * 0.06, 0.03 - k * 0.025]);
    pen.limb(deep(look, c.plumage.coat, 0.16), [[-0.1, -0.56], [0.08, -0.4], [0.32, -0.5]], [0.08, 0.075, 0.035], 0.022);
    for (let i = 0; i < count(c.moving, 16); i++) pen.ball(i % 2 ? c.plumage.dot2 : c.plumage.dot, 0.92 + (i % 5) * 0.075 - Math.floor(i / 5) * 0.01 + (Math.floor(i / 5) % 2) * 0.035, 0.05 - Math.floor(i / 5) * 0.062, c.plumage.size * 1.15, undefined, 0, 0.008);
  },
  (pen, c) => { // Runs after them
    runaways(pen, c.plumage, [[0.42, -0.02], [0.66, -0.12], [0.86, 0.04], [1.06, -0.08], [1.24, 0.03]], count(c.moving, 18), c.seed, c.line);
    fowl(pen, c.plumage, { breed: 'guinea', head: [0.62, -0.9], nod: 0.1, gone: c.moving * 0.85, wing: 'lift', eye: 'wide', tilt: 0.12, legs: [[-0.34, -0.06], [0.28, 0]] }, c, c.seed);
  },
  (pen, c) => { // Chicks take them for grain
    runaways(pen, c.plumage, [[-0.5, 0.05], [-0.2, 0.13], [0.16, 0.06], [0.52, 0.14], [0.8, 0.04]], count(c.moving, 20), c.seed, c.line);
    const own = [[-0.52, -0.02, 1.15, false, true], [-0.06, 0.02, 1.25, false, true], [0.3, -0.06, 1.1, false, false], [0.62, 0.02, 1.2, true, true]] as const;
    for (const [x, y, s, turned, pecks] of own) pen.at(x, y, s, (p) => chick(p, c, c.down, pecks), 0, turned);
  },
  (pen, c) => { // Sits on her eggs, and those have dots of their own
    const { look } = c;
    for (let i = 0; i < 30; i++) pen.line(i % 2 ? c.straw : deep(look, c.straw, 0.3), 0.024, [-0.56 + speck(i, 5) * 1.12, -0.12 + speck(i, 6) * 0.16], [-0.56 + speck(i, 7) * 1.12, -0.06 + speck(i, 8) * 0.14]);
    pen.at(0, 0.24, 1, (p) => {
      p.clip((q) => q.rect(-1.4, -1.8, 2.8, 1.52), () => fowl(p, c.plumage, { breed: 'hen', head: [0.42, -1.04], gone: c.moving * 0.25, eye: 'shut' }, c, c.seed));
    });
    [-0.34, -0.08, 0.2].forEach((x, i) => {
      pen.ball(lerpColor(look.pale, near(look, [28, 200, 45][i], 0.7), look.single ? 0.1 : 0.32), x, -0.03 + (i % 2) * 0.03, 0.09, 0.115, (i - 1) * 0.3, 0.02);
      for (const [dx, dy] of [[-0.03, -0.04], [0.03, -0.01], [-0.01, 0.04], [0.02, -0.07]]) pen.disc(i === 1 ? look.ink : c.plumage.coat, x + dx, -0.03 + dy + (i % 2) * 0.03, 0.015);
    });
    for (let i = 0; i < 14; i++) pen.line(i % 2 ? c.straw : light(look, c.straw, 0.4), 0.022, [-0.52 + speck(i, 9) * 1.04, 0.05 + speck(i, 10) * 0.08], [-0.52 + speck(i, 11) * 1.04, 0.05 + speck(i, 12) * 0.08]);
  },
  (pen, c) => { // Collects the lost ones in a bucket
    const { look } = c;
    const tin = lerpColor(look.pale, look.ink, 0.36);
    pen.form(tin, (q) => {
      q.moveTo(-0.24, -0.34);
      q.lineTo(0.24, -0.34);
      q.lineTo(0.18, 0.04);
      q.lineTo(-0.18, 0.04);
      q.closePath();
    }, 0.026);
    pen.ball(deep(look, tin, 0.4), 0, -0.34, 0.24, 0.06, 0, 0.022);
    for (let i = 0; i < 13; i++) pen.ball(i % 2 ? c.plumage.dot2 : c.plumage.dot, -0.17 + (i % 6) * 0.068 + (i > 5 ? 0.03 : 0), -0.36 - Math.floor(i / 6) * 0.055, 0.042, undefined, 0, 0.01);
    pen.arc(c.line, 0.02, 0, -0.3, 0.27, -2.7, -0.44);
    pen.line(deep(look, tin, 0.3), 0.016, [-0.2, -0.12], [0.2, -0.12]);
    pen.at(0.02, -0.46, 1, (p) => chick(p, c, c.down, false));
    runaways(pen, c.plumage, [[-0.7, 0.08], [-0.44, 0.02], [-0.26, 0.1]], count(c.moving, 7), c.seed, c.line);
    pen.at(0.52, 0.02, 1.15, (p) => chick(p, c, c.down, true));
  },
];
/** Order in which the scenes follow each other. Ordinary birds stand between the stories. */
const ORDER = [1, 3, 5, 2, 0, 8, 4, 7, 6, 1, 9, 5, 10, 2];

// scheme-mode: semantic — bg tints the ground, foregrounds for plumage, dots and fence
export const guineaFowlYard: PatternGenerator = {
  name: 'guinea-fowl-yard',
  displayName: 'Guinea Fowl Yard',
  description:
    'A yard full of guinea fowl and speckled hens whose dots have started to walk away over the ground and up the fence: a rooster polishes his, chicks peck at dots by mistake, a hen sweeps them up and a dalmatian believes that he belongs here.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const henSize = getParam(options, paramDefs, 'henSize');
    const moving = getParam(options, paramDefs, 'speckles');
    const yard = getParam(options, paramDefs, 'yard');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 56);
    const [slideX, slideY, first, firstCoat, step] = rolls(forkRand(rand), 5);
    const birdAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;

    const tone = single ? look.brights[0] : near(look, 38, 0.66);
    const earth = night ? toned(look, lerpColor(bg, near(look, 30, 0.4), 0.6), 0.2) : lerpColor(bg, tone, single ? 0.18 : 0.36);
    const green = single ? toned(look, look.brights[0], 0.42) : toned(look, near(look, 130, 0.5), night ? 0.36 : 0.5);
    const line = night ? lerpColor(ink, earth, 0.12) : lerpColor(ink, tone, 0.08);
    const wood = single ? toned(look, look.brights[0], night ? 0.42 : 0.56) : lerpColor(near(look, 26, night ? 0.44 : 0.52), earth, 0.12);
    const base: Yard = {
      look,
      red: single ? toned(look, look.brights[0], night ? 0.7 : 0.36) : near(look, 4, 0.5),
      horn: single ? toned(look, look.brights[0], 0.68) : near(look, 32, 0.62),
      skin: lerpColor(pale, single ? pale : near(look, 205, 0.7), 0.3),
      leg: single ? toned(look, look.brights[0], night ? 0.6 : 0.44) : lerpColor(near(look, 28, 0.56), pale, 0.1),
      line,
      straw: single ? toned(look, look.brights[0], 0.76) : lerpColor(near(look, 46, 0.78), pale, 0.15),
      wood,
    };
    const level = (color: string, by: number) => toned(look, color, night ? Math.max(0.36, by) : by);
    const lead = single ? toned(look, look.brights[0], night ? 0.4 : 0.26) : level(lerpColor(near(look, 215, 0.3), ink, 0.3), 0.24);
    const plumages: Omit<Plumage, 'neck'>[] = [
      { coat: lead, dot: pale, dot2: pale, mark: 'round', size: 0.03, step: 0.085 },
      { coat: single ? toned(look, look.brights[0], 0.62) : level(lerpColor(near(look, 285, 0.5), pale, 0.24), 0.62), dot: pale, dot2: lerpColor(pale, bg, 0.1), mark: 'round', size: 0.036, step: 0.1 },
      { coat: single ? toned(look, look.brights[0], 0.44) : level(lerpColor(near(look, 18, 0.36), near(look, 30, 0.4), 0.4), 0.38), dot: lerpColor(pale, tone, 0.12), dot2: single ? pale : near(look, 44, 0.78), mark: 'moon', size: 0.042, step: 0.1 },
      { coat: lerpColor(pale, tone, single ? 0.04 : 0.1), dot: single ? toned(look, look.brights[0], 0.2) : lerpColor(ink, near(look, 215, 0.3), 0.2), dot2: single ? toned(look, look.brights[0], 0.44) : lerpColor(ink, near(look, 215, 0.3), 0.2), mark: 'round', size: 0.034, step: 0.105 },
      { coat: single ? toned(look, look.brights[0], 0.34) : level(near(look, 285, 0.3), 0.32), dot: single ? pale : lerpColor(near(look, 330, 0.7), pale, 0.5), dot2: pale, mark: 'round', size: 0.022, step: 0.068 },
      { coat: single ? toned(look, look.brights[0], 0.7) : level(near(look, 42, 0.68), 0.68), dot: single ? toned(look, look.brights[0], 0.2) : lerpColor(ink, near(look, 20, 0.3), 0.2), dot2: pale, mark: 'moon', size: 0.044, step: 0.112 },
      { coat: single ? toned(look, look.brights[0], 0.5) : level(near(look, 180, 0.42), 0.42), dot: pale, dot2: single ? pale : lerpColor(near(look, 46, 0.8), pale, 0.4), mark: 'ring', size: 0.036, step: 0.115 },
      { coat: single ? toned(look, look.brights[0], 0.3) : level(near(look, 8, 0.42), 0.42), dot: pale, dot2: pale, mark: 'bar', size: 0.036, step: 0.085 },
    ];
    const down = single ? pale : lerpColor(near(look, 48, 0.8), pale, 0.2);

    const [across, rowStep] = [1.7, 1.18];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.3 - 0.28];
    const stride = pick([1, 3, 5, 9, 11, 13], step);
    pen.flat(earth, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    const [rowFrom, rowTo] = [Math.floor((-halfY - offY) / rowStep) - 1, Math.ceil((halfY - offY) / rowStep) + 1];
    for (let row = rowFrom; row <= rowTo; row++) {
      const y = offY + row * rowStep;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const fenced = wrap(row, 2) === 0;
      const back = y - 0.5;
      // The ground changes its tone from row to row
      const soil = lerpColor(earth, fenced ? green : wood, fenced ? 0.13 : 0.16);
      pen.form(soil, (c) => {
        c.moveTo(-reach, back + 1.4);
        for (let x = Math.floor(-reach / 0.4) * 0.4; x <= reach + 0.4; x += 0.4) c.lineTo(x, back + Math.sin(x * 1.3 + row * 2) * 0.04 + Math.sin(x * 3.1 + row) * 0.012);
        c.lineTo(reach, back + 1.4);
        c.closePath();
      }, 0);
      // Straw, pebbles and grass
      for (let i = Math.floor(-reach / 0.3) - 1; i * 0.3 < reach; i++) {
        const [there, jx, jy, kind, turn] = rolls(groundAt(row, i), 5);
        if (there > 0.15 + yard * 0.6) continue;
        const [x, py] = [(i + jx) * 0.3, back + 0.12 + jy * 0.95];
        if (kind < 0.5) pen.line(lerpColor(soil, base.straw, night ? 0.4 : 0.75), 0.018, [x, py], [x + 0.1, py + (turn - 0.5) * 0.1]);
        else if (kind < 0.7) pen.disc(lerpColor(soil, ink, 0.18), x, py, 0.03, 0.02);
        else for (const a of [-0.35, 0, 0.35]) pen.line(lerpColor(green, soil, 0.25), 0.018, [x, py], [x + Math.sin(a) * 0.12, py - 0.13]);
      }
      for (let i = Math.floor(-reach / 0.9) - 1; i * 0.9 < reach + 0.6; i++) {
        const [there, jx, jy, size] = rolls(groundAt(row, i, 8), 4);
        if (there > yard * 0.95) continue;
        // Loose straw lies in patches
        const [x, py, w] = [(i + jx) * 0.9, y + 0.02 + jy * 0.3, 0.3 + size * 0.24];
        for (let k = 0; k < 11; k++) {
          const [a, b] = [(k / 10 - 0.5) * w * 1.7, Math.sin(k * 2.4) * 0.06];
          pen.line(lerpColor(soil, base.straw, k % 2 ? 0.95 : 0.6), 0.022, [x + a - 0.1, py + b], [x + a + 0.1, py + b + Math.sin(k * 5) * 0.05]);
        }
      }
      if (fenced) {
        for (let i = Math.floor(-reach / 0.62) - 1; i * 0.62 < reach + 0.4; i++) {
          const [there, jx, tall, turn] = rolls(groundAt(row, i, 9), 4);
          if (there > yard * 0.8) continue;
          // Sunflowers look over the fence
          const [x, top] = [(i + jx * 0.8) * 0.62, back - 0.78 - tall * 0.2];
          pen.limb(green, [[x, back], [x + 0.03, back - 0.4], [x, top]], [0.02, 0.018, 0.016], 0.016);
          for (const s of [-1, 1]) pen.blob(green, [[x, back - 0.62], [x + s * 0.12, back - 0.76], [x + s * 0.2, back - 0.66], [x + s * 0.1, back - 0.6]], 0.016);
          for (let k = 0; k < 12; k++) pen.ball(k % 2 ? base.straw : deep(look, base.straw, 0.14), ...polar(0.125, k * 0.524 + turn, x, top), 0.055, 0.026, k * 0.524 + turn, 0.012);
          pen.ball(single ? toned(look, look.brights[0], 0.3) : near(look, 24, 0.3), x, top, 0.085, undefined, 0, 0.016);
          for (let k = 0; k < 6; k++) pen.disc(base.straw, ...polar(0.045, k * 1.05, x, top), 0.01);
        }
        // A fence with pales of uneven height; dots climb it
        for (const h of [0.14, 0.38]) pen.box(deep(look, wood, 0.14), -reach - 0.2, back - h, reach * 2 + 0.4, 0.05, 0, 0.018);
        for (let i = Math.floor(-reach / 0.165) - 1; i * 0.165 < reach + 0.2; i++) {
          const [tall, lean, gap, spots] = rolls(groundAt(row, i, 3), 4);
          if (gap < 0.05) continue;
          const [x, h] = [i * 0.165, 0.06 + tall * 0.08];
          pen.at(x, back + 0.05, 1, (p) => {
            p.form(lerpColor(wood, pale, tall * 0.16), (c) => {
              c.moveTo(-0.055, 0);
              c.lineTo(-0.055, -0.5 - h);
              c.lineTo(0, -0.57 - h);
              c.lineTo(0.055, -0.5 - h);
              c.lineTo(0.055, 0);
              c.closePath();
            }, 0.018, lerpColor(line, wood, 0.12));
            p.disc(line, 0, -0.17, 0.011);
            p.disc(line, 0, -0.41, 0.011);
          }, (lean - 0.5) * 0.06);
          // They walk up and down in a wave
          const wave = Math.sin(i * 0.33 + row) * 0.17 - 0.26;
          if (spots < moving * 1.15) for (const k of [0, 1]) if (k === 0 || spots < moving * 0.6) pen.ball(k ? base.red : pale, x + (k ? 0.05 : -0.02), back + wave + k * 0.09, 0.03 + tall * 0.012, undefined, 0, 0.009);
        }
        for (let i = Math.floor(-reach / 0.5) - 1; i * 0.5 < reach; i++) {
          const [there, jx, size, kind] = rolls(groundAt(row, i, 4), 4);
          if (there > yard * 0.8) continue;
          const x = (i + jx) * 0.5;
          if (kind < 0.3) pen.at(x, back + 0.08, 0.8 + size * 0.5, (p) => {
            // A toadstool, which has always had dots
            p.limb(pale, [[0, 0], [0.005, -0.14]], [0.04, 0.028], 0.018);
            p.form(base.red, (c) => {
              c.moveTo(-0.13, -0.12);
              c.bezierCurveTo(-0.12, -0.3, 0.12, -0.3, 0.13, -0.12);
              c.quadraticCurveTo(0, -0.08, -0.13, -0.12);
            }, 0.02);
            for (const [dx, dy, r] of [[-0.06, -0.17, 0.018], [0.01, -0.21, 0.02], [0.07, -0.16, 0.016]]) p.disc(pale, dx, dy, r);
          });
          else for (let k = 0; k < 5; k++) pen.limb(lerpColor(green, k % 2 ? ink : pale, 0.12), [[x + k * 0.035, back + 0.09], [x + k * 0.035 + (k - 2) * 0.02, back - 0.04], [x + k * 0.035 + (k - 2) * 0.045, back - 0.1 - size * 0.1]], [0.02, 0.014, 0.004], 0.01);
        }
      }

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Smaller hens further back, between the large ones
      for (let col = from; col <= to; col++) {
        const [breed, coat, turn, jx, seed] = rolls(smallAt(row, col), 5);
        const [x, py] = [shift + (col + 0.5) * across + (jx - 0.5) * 0.12, y - 0.26];
        const plain = plumages[wrap(Math.floor(coat * 8) + col + row * 3, plumages.length)];
        const plumage: Plumage = { ...plain, neck: breed < 0.5 ? deep(look, plain.coat, 0.2) : light(look, plain.coat, 0.18), size: plain.size * 1.15, step: plain.step * 1.15 };
        pen.disc(withAlpha(ink, 0.2), x - 0.04, py + 0.02, 0.34 * henSize, 0.05);
        const pecks = turn < 0.3;
        pen.at(x, py, 0.68 * henSize, (p) => fowl(p, plumage, breed < 0.5 ? { breed: 'guinea', head: pecks ? [0.6, -0.24] : [0.46, -1.06], nod: pecks ? 0.9 : 0, tilt: pecks ? 0.16 : 0, gone: moving * 0.4 } : { breed: 'hen', head: [0.4, -1.06], gone: moving * 0.3 }, base, seed * 50), 0, jx < 0.5);
      }
      for (let col = from; col <= to; col++) {
        const [side, seed, jx, jy] = rolls(birdAt(row, col), 4);
        const serial = col + row * 4;
        const scene = SCENES[ORDER[wrap(serial * stride + Math.floor(first * ORDER.length), ORDER.length)]];
        const coatOf = (k: number): Plumage => {
          const plain = plumages[wrap(serial * 3 + k + Math.floor(firstCoat * 8), plumages.length)];
          return { ...plain, neck: lerpColor(plain.coat, k % 2 ? pale : ink, 0.22) };
        };
        const [x, py] = [shift + col * across + (jx - 0.5) * 0.16, y + (jy - 0.5) * 0.1 + 0.02];
        if (Math.abs(x) > halfX + 1.5) continue;
        pen.disc(withAlpha(ink, 0.22), x - 0.03, py + 0.03, 0.52 * henSize, 0.075);
        pen.at(x, py, henSize, (p) => scene(p, { ...base, plumage: coatOf(0), other: coatOf(3), down, moving, seed: seed * 60 }), 0, side < 0.5);
      }
      // A long column of dots passes in front of everybody
      const crowd = [pale, single ? pale : near(look, 44, 0.76), lerpColor(ink, tone, 0.12), base.red];
      for (let i = Math.floor(-reach / 0.1) - 1; i * 0.1 < reach; i++) {
        const [there, jx, jy, size] = rolls(groundAt(row, i, 6), 4);
        const x = (i + jx * 0.7) * 0.1;
        const swell = 0.5 + 0.5 * Math.sin(x * 0.9 + row * 1.9);
        if (there > (moving * 1.25 - 0.1) * (0.3 + swell * 0.8)) continue;
        const [py, r] = [y + 0.3 + Math.sin(x * 1.25 + row * 2.4) * 0.1 + (jy - 0.5) * 0.17 * (0.4 + swell), 0.024 + size * 0.02];
        const color = crowd[wrap(Math.floor(Math.sin(x * 0.7 + row * 3) * 1.7 + jy * 1.4 + 4), night ? 2 : crowd.length)];
        if (size > 0.72 && unit > 80) for (const s of [-1, 1]) pen.line(line, 0.011, [x + s * r * 0.4, py + r * 0.6], [x + s * r * (jx < 0.5 ? 0.9 : 0.5), py + r * 1.7], [x + s * r * (jx < 0.5 ? 0.9 : 0.5) + 0.02, py + r * 1.7]);
        pen.ball(color, x, py, r, r * 0.92, 0, 0.007);
      }
    }
    ctx.restore();
  },
};
