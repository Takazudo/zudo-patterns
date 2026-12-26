import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'combing', label: 'Combing', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'colourFlow', label: 'Colour Flow', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── The bath: what a drop and a comb do to the colours that float there ─────────

/** The line that a row of needles leaves: round arches with a sharp point at each needle */
const cusp = (x: number) => 1 - Math.abs(Math.sin(x * Math.PI)) ** 0.62;

interface Push {
  x: number;
  y: number;
  /** Half axes and heading of what floats there */
  a: number;
  b: number;
  cos: number;
  sin: number;
}

const FAR = 2.3;

/** A drop moves everything round it to the side. What lay in its middle comes to lie on its edge. */
function pushed(x: number, y: number, pushes: readonly Push[]): Dot {
  let [dx, dy] = [0, 0];
  for (const { x: cx, y: cy, a, b, cos, sin } of pushes) {
    const [rx, ry] = [x - cx, y - cy];
    if (Math.abs(rx) > a * FAR || Math.abs(ry) > a * FAR) continue;
    const [u, v] = [(rx * cos + ry * sin) / a, (ry * cos - rx * sin) / b];
    const q = Math.hypot(u, v);
    if (q >= FAR) continue;
    const more = Math.sqrt(1 + (0.92 * (1 - q / FAR) ** 1.2) / Math.max(q * q, 0.02)) - 1;
    const [mu, mv] = [u * more * a, v * more * b];
    dx += mu * cos - mv * sin;
    dy += mu * sin + mv * cos;
  }
  return [x + dx, y + dy];
}

// ── Fish. The nose is at 0.5, 0 and the tail streams to the left. ─────────

type Skin = 'scales' | 'drops' | 'feather' | 'waves';

interface Breed {
  /** Half the width of the body */
  wide: number;
  /** Where it is widest, from the nose (0) to the tail (1) */
  peak: number;
  tail: number;
  spread: number;
  dorsal: number;
  skin: Skin;
  rows: number;
}

const BREEDS: readonly Breed[] = [
  { wide: 0.2, peak: 0.4, tail: 0.52, spread: 0.85, dorsal: 1, skin: 'scales', rows: 4 },
  { wide: 0.27, peak: 0.46, tail: 0.44, spread: 1.15, dorsal: 1.7, skin: 'feather', rows: 5 },
  { wide: 0.17, peak: 0.42, tail: 0.66, spread: 0.6, dorsal: 0.8, skin: 'waves', rows: 3 },
  { wide: 0.24, peak: 0.36, tail: 0.6, spread: 1.25, dorsal: 1.2, skin: 'scales', rows: 5 },
  { wide: 0.3, peak: 0.5, tail: 0.36, spread: 0.9, dorsal: 0.7, skin: 'drops', rows: 4 },
  { wide: 0.18, peak: 0.34, tail: 0.56, spread: 1, dorsal: 1.3, skin: 'feather', rows: 4 },
];

interface Colours {
  main: string;
  second: string;
  third: string;
  vein: string;
  dark: string;
  gold: string;
}

/** A lock of current: a pale vein and the colour in it, thin at the end, where it curls */
function lock(pen: Pen, color: string, vein: string, from: Dot, heading: number, long: number, curl: number, width: number, steps: number) {
  const points: Dot[] = [from];
  let [x, y] = from;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const a = heading + curl * t ** 2.2;
    x += Math.cos(a) * (long / steps) * (1 - t * 0.3);
    y += Math.sin(a) * (long / steps) * (1 - t * 0.3);
    points.push([x, y]);
  }
  const widths = points.map((_, i) => width * Math.sin(Math.PI * (0.16 + 0.8 * (i / steps))) ** 0.8);
  pen.limb(vein, points, widths.map((w) => w + 0.012), 0);
  pen.limb(color, points, widths, 0);
}

function drawFish(pen: Pen, breed: Breed, { main, second, third, vein, dark, gold }: Colours, bend: number, combing: number, small: boolean) {
  const { wide, peak, tail, spread, dorsal, skin, rows } = breed;
  const power = Math.log(0.5) / Math.log(peak);
  const half = (u: number) => wide * Math.sin(Math.PI * Math.min(1, u * 0.95) ** power) ** 0.82 + 0.03 * u;
  const spine = (u: number): Dot => [0.5 - 0.86 * u, bend * 0.5 * (u - 0.3) ** 2];
  /** Along the body (0 to 1) and across it (-1 to 1) */
  const at = (u: number, v: number): Dot => {
    const [x, y] = spine(u);
    const slope = Math.atan2(bend * (u - 0.3), -0.86);
    const h = half(clamp(u)) * v;
    return [x + Math.sin(slope) * h, y - Math.cos(slope) * h];
  };
  const back = Math.atan2(bend * 0.7, -0.86);
  const root = at(1, 0);
  const tones = [main, second, third, main];

  // The tail is a swirl
  const tiny = pen.pixel < 45;
  // Joints of one lock: a few are enough where it is only some pixels long
  const joints = tiny ? 3 : pen.pixel > (small ? 60 : 130) ? 11 : 5;
  const locks = tiny ? 2 : small ? 3 : 6;
  for (const s of [-1, 1]) for (let i = locks - 1; i >= 0; i--) {
    const t = i / (locks - 1);
    lock(pen, nth(tones, i + (s > 0 ? 1 : 0)), vein, [root[0] + 0.03, root[1]], back - s * spread * (0.12 + t * 0.62), tail * (1.05 - Math.abs(t - 0.62) * 0.42), -s * (0.5 + t * 1.5) * (1 + spread * 0.3), small ? 0.055 : 0.043, joints);
  }
  // Fins on the back and under it
  const spines = tiny ? 2 : small ? 3 : 7;
  for (const s of [-1, 1]) for (let i = spines - 1; i >= 0; i--) {
    const t = i / (spines - 1);
    const u = s > 0 ? 0.26 + t * 0.46 : 0.62 + t * 0.2;
    const size = (s > 0 ? Math.sin(Math.PI * (0.2 + t * 0.7)) : 0.6) * dorsal * wide * 1.15;
    lock(pen, nth(tones, i + 2), vein, at(u, s * 0.82), back - s * 0.85, size, s * 1.1, small ? 0.036 : 0.03, Math.min(7, joints));
  }

  const outline = [...Array.from({ length: 19 }, (_, i) => at(0.002 + (i / 18) * 0.998, 1)), ...Array.from({ length: 19 }, (_, i) => at(1 - (i / 18) * 0.998, -1))];
  const body = (c: Ctx) => traceSmooth(c, outline);
  pen.stroke(dark, 0.052, body);
  pen.stroke(vein, 0.034, body);
  pen.form(main, body, 0);
  pen.clip(body, () => {
    const gill = 0.3;
    // Bands of colour, combed towards the tail. The first one lies under all others.
    const band = (color: string, u: number, k: number, reach: number) => {
      const n = rows * (pen.pixel > 130 ? 9 : pen.pixel > 45 ? 5 : 3);
      pen.facet(color, at(-0.05, -1.2), ...Array.from({ length: n + 1 }, (_, i): Dot => {
        const v = -1.15 + (2.3 * i) / n;
        const lap = (v * rows) / 2 + (skin === 'feather' ? 0 : (k % 2) / 2);
        const wave = skin === 'waves' ? Math.sin(v * 3 + k * 0.9) * 0.6 + 0.2 * Math.sin(v * 9) : skin === 'feather' ? (k % 4 < 2 ? 0.5 - cusp(lap) : cusp(lap + 0.5) - 0.5) * 1.5 : 0.5 - cusp(lap);
        return at(u + reach * wave, v);
      }), at(-0.05, 1.2));
    };
    const count = tiny ? 4 : small ? 6 : pen.pixel > 130 ? 15 : 8;
    const step = (1.06 - gill) / count;
    for (let k = 0; k < count; k++) {
      const u = 1.06 - k * step;
      const reach = step * (0.7 + combing * 1.5);
      if (!tiny) band(vein, u, k, reach);
      band(nth([main, second, main, third], k), u - step * 0.2, k, reach);
      if (!small && k % 2 === 0) band(deep(pen.look, nth([main, second, main, third], k), 0.22), u - step * 0.62, k, reach * 0.8);
    }
    if (skin === 'drops') for (let i = 0; i < 9; i++) {
      const [x, y] = at(0.4 + (i % 5) * 0.13, (i < 5 ? -0.42 : 0.42) + Math.sin(i * 2.3) * 0.16);
      for (const [r, color] of [[0.075, vein], [0.064, second], [0.046, vein], [0.036, third], [0.018, dark]] as const) pen.disc(color, x, y, r * (0.8 + (i % 3) * 0.16), r * (0.7 + (i % 3) * 0.16), i);
    }
    // The head: currents bend round the gill
    const bends = pen.pixel > (small ? 60 : 130) ? 14 : 8;
    const cheek = (u: number, color: string) => pen.facet(color, at(-0.05, -1.3), ...Array.from({ length: bends + 1 }, (_, i): Dot => {
      const v = -1.2 + (i / bends) * 2.4;
      return at(u - 0.085 * v * v + 0.03, v);
    }), at(-0.05, 1.3));
    for (const [k, u] of [gill + 0.05, gill + 0.024, gill - 0.014, gill - 0.03, gill - 0.07].entries()) cheek(u, nth([vein, dark, vein, second, main], k));
  });
  // A drop is an eye
  const [ex, ey] = at(0.17, 0.2);
  const r = wide * (small ? 0.36 : 0.27);
  for (const [size, color] of [[1, dark], [0.86, vein], [0.62, gold], [0.42, dark]] as const) pen.disc(color, ex, ey, r * size);
  pen.disc(vein, ex + r * 0.12, ey - r * 0.16, r * 0.14);
  pen.curve(dark, 0.013, [at(0.012, -0.5), at(0.06, -0.62), at(0.1, -0.5)]);
  // One fin on the side
  for (let i = tiny ? 0 : small ? 1 : 3; i >= 0; i--) lock(pen, nth(tones, i), vein, at(0.36, -0.28), back + 0.25 + i * 0.27, wide * (1.35 - i * 0.12), -0.9, 0.028, Math.min(7, joints));
}

const ACROSS = 3.15;
const DOWN = 1.42;

// ── Who swims where ─────────

// scheme-mode: semantic
export const marbledPaperFish: PatternGenerator = {
  name: 'marbled-paper-fish',
  displayName: 'Marbled Paper Fish',
  description:
    'Marbled paper in which the currents have become fish: combed waves are scales, a drop is an eye and a swirl is a tail. Large carp and small fry swim through it, and one of them leaves the paper at the edge.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fishSize = getParam(options, paramDefs, 'fishSize');
    const combing = getParam(options, paramDefs, 'combing');
    const colourFlow = getParam(options, paramDefs, 'colourFlow');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 80);
    const scene = rolls(forkRand(rand), 12);
    const deck = rolls(forkRand(rand), 40);
    const fishAt = forkPlaces(rand);
    const fryAt = forkPlaces(rand);
    const dropAt = forkPlaces(rand);
    const edgeAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const vein = night ? lerpColor(pale, bg, 0.12) : pale;
    const deepest = lerpColor(ink, at(220, 0.12), 0.5);
    const foam = lerpColor(vein, at(205, 0.4), 0.34);
    const gold = at(46, 0.8);
    const drop = night ? 0.8 : 1;
    // Deep water, with a few brighter streams
    const waters = [at(212, 0.24 * drop), at(195, 0.36 * drop), deepest, at(168, 0.3 * drop), at(222, 0.16), at(205, 0.46 * drop), at(270, 0.24 * drop), deepest];
    const streams = [at(168, 0.62), at(345, 0.7), at(46, 0.78), at(205, 0.72)].map((color) => lerpColor(color, waters[0], single ? 0.45 : 0.18));
    const paints: readonly Colours[] = ([[8, 46, 20], [46, 14, 345], [350, 285, 46], [20, 200, 46], [165, 46, 200], [285, 345, 46]] as const).map(([a, b, c], i) => ({
      main: at(a, single ? 0.52 + (i % 3) * 0.12 : 0.58), second: at(b, single ? 0.82 : 0.7), third: single ? at(c, 0.36) : lerpColor(at(c, 0.7), pale, 0.3),
      vein, dark: deepest, gold,
    }));

    const [slideX, slideY] = [(scene[0] - 0.5) * ACROSS, (scene[1] - 0.5) * DOWN];

        interface Fish { x: number; y: number; size: number; heading: number; breed: number; paint: number; bend: number; flip: boolean; small: boolean }
    const shoal: Fish[] = [];
    for (let row = Math.floor((-halfY - slideY) / DOWN) - 1; (row - 1) * DOWN + slideY < halfY; row++) {
      const way = wrapIndex(row, 2) ? Math.PI : 0;
      for (let col = Math.floor((-halfX - slideX) / ACROSS) - 2; (col - 1) * ACROSS + slideX < halfX; col++) for (const kind of [0, 1]) {
        const own = rolls(fishAt(row, col, kind), 9);
        const x = (col + wrapIndex(row, 2) * 0.42 + kind * 0.5) * ACROSS + slideX + (own[0] - 0.5) * 0.24;
        const y = row * DOWN + slideY + (own[1] - 0.5) * 0.3;
        const size = (kind ? 0.72 : 1.42) * (0.92 + own[2] * 0.16) * fishSize;
        const k = col * 2 + row * 3 + kind + Math.floor(scene[2] * 6);
        shoal.push({ x, y, size, heading: way + (own[3] - 0.5) * 0.5 + (own[4] < 0.14 ? Math.PI : 0), breed: k, paint: col + row * 2 + kind * 3 + Math.floor(scene[3] * 6), bend: (own[5] - 0.5) * 1.5, flip: way > 0 !== own[4] < 0.14, small: false });
        // Small fry between the rows
        const crowd = rolls(fryAt(row, col, kind), 18);
        const [sx, sy] = [x + ACROSS * 0.24, y + DOWN * 0.5];
        for (let i = 0; i < 3 + Math.floor(crowd[0] * 2.99); i++) shoal.push({
          x: sx + ((i % 3) - 1) * 0.42 + (crowd[i + 1] - 0.5) * 0.12, y: sy + (Math.floor(i / 3) - 0.3) * 0.24 + ((i % 3) % 2) * 0.12 + (crowd[i + 6] - 0.5) * 0.06,
          size: (0.3 + crowd[i + 11] * 0.07) * fishSize, heading: way + Math.PI + (crowd[16] - 0.5) * 0.5, breed: 0, paint: k + kind + i * (crowd[17] < 0.4 ? 1 : 0), bend: (crowd[i + 2] - 0.5) * 1.6, flip: way === 0, small: true,
        });
      }
    }
    const near_ = shoal.filter(({ x, y, size }) => Math.abs(x) < halfX + size * 2.2 && Math.abs(y) < halfY + size * 2.2);

    // ── The colours on the bath ─────────
    const pushes: Push[] = near_.map(({ x, y, size, heading, breed, small }) => {
      const { wide } = nth(BREEDS, breed);
      const middle = small ? -0.05 : -0.1;
      return { x: x + Math.cos(heading) * middle * size, y: y + Math.sin(heading) * middle * size, a: size * 0.66, b: size * (wide + 0.1), cos: Math.cos(heading), sin: Math.sin(heading) };
    });
    const cell = 1;
    const wideCells = 4096;
    const cells = new Map<number, Push[]>();
    for (const push of pushes) for (let j = Math.floor((push.y - push.a * FAR) / cell); j <= Math.floor((push.y + push.a * FAR) / cell); j++) for (let i = Math.floor((push.x - push.a * FAR) / cell); i <= Math.floor((push.x + push.a * FAR) / cell); i++) {
      const key = j * wideCells + i;
      const there = cells.get(key);
      if (there) there.push(push);
      else cells.set(key, [push]);
    }
    const none: Push[] = [];
    const needle = 0.19;
    const swing = 0.05 + colourFlow * 0.2;

    // Where a comb is still at work the colours in front of it lie in calm bands
    const combs = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => ({ x: (i * 2 + 0.72) * ACROSS + slideX + (scene[4] - 0.5) * 0.8, y: (j * 3 + 0.5) * DOWN + slideY, half: 0.86 })));
    const calm = (x: number, y: number) => {
      for (const { x: cx, y: cy, half } of combs) {
        const [dx, dy] = [Math.abs(x - cx), y - cy];
        if (dx < half + 0.05 && dy > -0.02 && dy < 1.15) return dy < 0.05 ? 1 - (dy + 0.02) / 0.07 : dy > 0.8 ? (dy - 0.8) / 0.35 : 0;
      }
      return 1;
    };
    const float = (x: number, y: number): Dot => {
      const combed = y + (cusp(x / needle) - 0.4) * 0.34 * combing * calm(x, y);
      const [wx, wy] = [x + Math.sin(combed * 1.7 + scene[5] * 9) * swing * 0.8, combed + (Math.sin(x * 1.15 + scene[6] * 9) + 0.5 * Math.sin(x * 2.3 + combed * 1.1 + scene[7] * 9)) * swing];
      return pushed(wx, wy, cells.get(Math.floor(wy / cell) * wideCells + Math.floor(wx / cell)) ?? none);
    };

    pen.flat(waters[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const grain = Math.max(needle / 8, 3 / unit);
    const columns = Math.ceil((halfX + 0.7) / grain);
    const thick = Math.max(0.115, 7 / unit);
    const longest = Math.max(0.05, 10 / unit);
    /** The line stays smooth where a drop has pulled it far */
    const fill = (points: Dot[], from: Dot, to: Dot, source: (t: number) => Dot, t0: number, t1: number, depth: number) => {
      if (depth > 0 && Math.hypot(to[0] - from[0], to[1] - from[1]) > longest) {
        const t = (t0 + t1) / 2;
        const middle = source(t);
        fill(points, from, middle, source, t0, t, depth - 1);
        fill(points, middle, to, source, t, t1, depth - 1);
      } else points.push(to);
    };
    const shore = (y: number) => {
      const source = (t: number) => float(t * grain, y);
      const points = [source(-columns)];
      for (let i = -columns; i < columns; i++) {
        const [from, to] = [points[points.length - 1], source(i + 1)];
        fill(points, from, to, source, i, i + 1, 5);
      }
      return points;
    };
    const first = Math.floor((-halfY - 1) / thick);
    let upper = shore(first * thick);
    for (let k = first; k * thick < halfY + 0.9; k++) {
      const lower = shore((k + 1) * thick);
      const roll = nth(deck, k);
      const bright = roll < 0.06 + colourFlow * 0.26;
      const color = bright ? nth(streams, k * 3 + Math.floor(scene[8] * 4)) : nth(waters, k * 3 + Math.floor(roll * 8));
      pen.facet(color, ...upper, ...[...lower].reverse());
      if (roll > 0.35) pen.line(nth([foam, streams[0], foam, lerpColor(gold, waters[0], 0.2)], k), roll > 0.72 ? 0.015 : 0.008, ...upper);
      upper = lower;
    }
    // Rings: one drop into the last one
    const ring = (r: number, cx: number, cy: number) => {
      const source = (t: number) => float(...polar(r, (t / 32) * TAU, cx, cy));
      const points = [source(0)];
      for (let i = 0; i < 32; i++) {
        const [from, to] = [points[points.length - 1], source(i + 1)];
        fill(points, from, to, source, i, i + 1, 4);
      }
      return points;
    };
    const field = 1.05;
    for (let j = Math.floor(-halfY / field) - 1; j * field < halfY + 1; j++) for (let i = Math.floor(-halfX / field) - 1; i * field < halfX + 1; i++) {
      const own = rolls(dropAt(i, j), 5);
      if (own[0] > 0.24 + colourFlow * 0.4) continue;
      const [cx, cy, size] = [(i + own[1]) * field, (j + own[2]) * field, 0.13 + own[3] * 0.16];
      // Under a fish a drop would be torn to a flat patch
      const covered = (cells.get(Math.floor(cy / cell) * wideCells + Math.floor(cx / cell)) ?? none).some((push) => {
        const [rx, ry] = [cx - push.x, cy - push.y];
        return Math.hypot((rx * push.cos + ry * push.sin) / (push.a + size), (ry * push.cos - rx * push.sin) / (push.b + size)) < 1;
      });
      if (covered) continue;
      for (const [k, r] of [1, 0.86, 0.66, 0.56, 0.32, 0.2].entries()) pen.facet(nth([vein, nth(streams, i + j), vein, nth(waters, i * 3 + 2), nth(streams, i + j + 1), vein], k), ...ring(size * r, cx, cy));
    }

    // ── Where one sheet ends and the next one begins ─────────
    const gaps = Array.from({ length: Math.ceil(halfX / ACROSS) + 3 }, (_, i) => i - Math.ceil((halfX / ACROSS + 3) / 2)).map((i) => ({ i, x: (i * 2 + 0.16) * ACROSS + slideX }));
    const table = night ? toned(look, at(25, 0.3), 0.1) : lerpColor(lerpColor(at(40, 0.6), at(12, 0.5), 0.5), lerpColor(ink, pale, 0.6), single ? 0.2 : 0.3);
    const ragged = (i: number, side: number, x: number) => {
      const phase = rolls(edgeAt(i, side), 1)[0] * 20;
      const n = Math.ceil(halfY / 0.06) + 1;
      return Array.from({ length: n * 2 + 1 }, (_, k): Dot => {
        const y = (k - n) * 0.06;
        return [x + side * (0.21 + Math.sin(y * 5 + phase) * 0.014 + Math.sin(y * 23 + phase) * 0.011 + Math.sin(y * 41) * 0.006), y];
      });
    };
    const strips = gaps.filter(({ x }) => Math.abs(x) < halfX + 0.4).map(({ i, x }) => ({ x, left: ragged(i, -1, x), right: ragged(i, 1, x) }));
    const strip = (c: Ctx) => {
      for (const { left, right } of strips) {
        for (const [k, point] of [...left, ...[...right].reverse()].entries()) if (k) c.lineTo(...point); else c.moveTo(...point);
        c.closePath();
      }
    };
    if (strips.length > 0) {
      pen.form(table, strip, 0);
      pen.clip(strip, () => {
        for (const { x, left } of strips) {
          for (let k = -4; k < 5; k++) pen.curve(deep(look, table, 0.18), 0.01, Array.from({ length: Math.ceil(halfY) * 2 + 3 }, (_, n) => n - Math.ceil(halfY) - 1).map((y): Dot => [x + k * 0.05 + Math.sin(y * 1.7 + k) * 0.02, y]));
          pen.line(withAlpha(ink, 0.3), 0.1, ...left.map(([a, b]): Dot => [a, b]));
        }
      });
      for (const { left, right } of strips) for (const side of [left, right]) pen.line(vein, 0.026, ...side);
    }

    // ── The fish ─────────
    for (const { x, y, size, heading, breed, paint, bend, flip, small } of near_) {
      // Nothing of a fish is further from its middle than its own length and a bit
      if (Math.abs(x) > halfX + size * 1.15 || Math.abs(y) > halfY + size * 1.15) continue;
      if (strips.some((s) => Math.abs(s.x - x) < size * 1.2)) pen.clip(strip, () => pen.at(x + 0.05, y + 0.08, size, (p) => {
        p.disc(withAlpha(ink, 0.32), 0.04, 0, 0.46, nth(BREEDS, breed).wide * 0.95);
      }, heading));
      pen.at(x, y, size, (p) => p.at(0, 0, 1, (q) => {
        if (flip) q.ctx.scale(1, -1);
        drawFish(q, nth(BREEDS, breed), nth(paints, paint), bend, combing, small || q.pixel < 60);
      }), heading);
    }

    // ── The combs ─────────
    const wood = night ? at(35, 0.5) : lerpColor(at(40, 0.72), at(12, 0.55), 0.35);
    for (const { x, y, half } of combs) {
      if (Math.abs(x) > halfX + 1.2 || Math.abs(y) > halfY + 0.4) continue;
      pen.at(x, y - 0.02, 1, (p) => {
        for (let i = Math.ceil((x - half) / needle); i * needle < x + half; i++) {
          p.line(withAlpha(ink, 0.4), 0.02, [i * needle - x + 0.03, 0], [i * needle - x + 0.06, 0.11]);
          p.line(lerpColor(ink, pale, night ? 0.75 : 0.66), 0.022, [i * needle - x, 0], [i * needle - x, 0.08]);
        }
        p.flat(withAlpha(ink, 0.3), -half - 0.05, -0.05, half * 2 + 0.16, 0.13, 0.03);
        p.box(wood, -half - 0.08, -0.12, half * 2 + 0.16, 0.13, 0.03);
        p.line(light(look, wood, 0.4), 0.014, [-half - 0.02, -0.09], [half + 0.02, -0.09]);
        for (const s of [-0.5, 0.1, 0.55]) p.line(deep(look, wood, 0.25), 0.009, [s, -0.05], [s + 0.3, -0.04]);
        p.limb(wood, [[0, -0.1], [0, -0.42]], [0.05, 0.065], 0.012);
        p.disc(deep(look, wood, 0.5), 0, -0.4, 0.02);
      });
    }
    ctx.restore();
  },
};
